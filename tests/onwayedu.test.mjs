// 온웨이에듀 연동 모듈(onwayedu.js)의 명단·판정·보낸 기록 규칙과 보내기 흐름을 가짜 네트워크·가짜 저장 공간으로 node에서 확인하는 시험
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const OE = require("../onwayedu.js");

const APP = "morning-taeha";
const DATE = "2026-11-10";
const CODE = "SECRETCODE12345";

// ---------- 가짜 저장 공간·네트워크·잠금 ----------
function fakeStorage(init = {}, opts = {}) {
  const m = new Map(Object.entries(init));
  let writes = 0;
  return {
    m,
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => { if (opts.readThrows) throw new Error("읽기 실패"); return m.has(k) ? m.get(k) : null; },
    setItem: (k, v) => { writes++; if (opts.failWrite && opts.failWrite(k, v, writes)) throw new Error("QuotaExceededError"); m.set(k, String(v)); },
    removeItem: (k) => m.delete(k),
  };
}
const cfgOn = (extra = {}) => ({ [OE.cfgKey(APP)]: JSON.stringify({ enabled: true, code: CODE, teacher: "김사감", ...extra }) });
const res = (status, body) => ({ status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
const TOKEN_OK = res(200, { result: "success", token: "T".repeat(64), expires_in: 3600 });
// script: 차례대로 돌려줄 응답(함수면 호출, Error면 던짐). calls에 요청을 남긴다.
function fakeFetch(script) {
  const calls = [];
  const fn = async (url, init) => {
    const params = Object.fromEntries(new URLSearchParams(init.body));
    calls.push({ url, params, headers: init.headers });
    const next = script.shift();
    if (next === undefined) throw new Error("예상하지 못한 호출: " + url);
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(url, params) : next;
  };
  return { fn, calls };
}
const abortErr = () => Object.assign(new Error("aborted"), { name: "AbortError" });
let clock = 1_000_000;
const deps = (storage, fetchFn, extra = {}) => ({ storage, fetchFn, locks: null, now: () => clock, ...extra });
const logOf = (st, date = DATE) => JSON.parse(st.getItem(OE.logKey(APP, date)) || "{}");
const item = (id, type = "A", decided = "new") => ({ id, type, decided, time: type === "A" ? "06:45" : "07:00" });
const isAct = (c) => c.url.endsWith("/request_act.php");

// ---------- 순수 함수 ----------
test("floor5 — 5분 단위로 내린다, 잘못된 값은 null", () => {
  assert.equal(OE.floor5(6, 47), "06:45");
  assert.equal(OE.floor5(7, 0), "07:00");
  assert.equal(OE.floor5(23, 59), "23:55");
  assert.equal(OE.floor5(0, 4), "00:00");
  for (const [h, m] of [[24, 0], [-1, 0], [6, 60], ["a", 1], [6.5, 1]]) assert.equal(OE.floor5(h, m), null);
});

test("validStudentId — 학년 1~3·반 1~7·번호 01~99인 4자리만", () => {
  for (const ok of ["1101", "1306", "3799", "2710", "1166", "1177", "1199"]) assert.equal(OE.validStudentId(ok), true, ok);
  for (const bad of ["4101", "0101", "1801", "1001", "1100", "130", "13066", " 1306", "13a6", 1306, null]) assert.equal(OE.validStudentId(bad), false, String(bad));
});

const ROSTER = {
  "1101": { name: "가", room: "201" }, "1102": { name: "나", room: "201" }, "1103": { name: "다", room: "202" },
  "1104": { name: "라", room: "202" }, "1105": { name: "마", room: "203" }, "1801": { name: "반밖", room: "204" },
  "1106": { name: "부재", room: "205" }, "1107": { name: "바", room: "206" },
};
const base = (over = {}) => ({ studentsInfo: ROSTER, absentList: ["1106"], attendanceLog: {}, sessionDate: DATE, today: DATE, nowMinutes: 7 * 60 + 5, endMinutes: 7 * 60, ...over });

test("buildTargets — 지각·늦게 입력한 불참·미입력, 사전 부재·명단 밖·학번 규칙 밖·정상은 보내지 않는다", () => {
  const t = OE.buildTargets(base({ attendanceLog: { "1101": "점호지각", "1102": "점호불참", "1103": "정상", "1104": "정상", "1106": "점호지각", "9999": "점호지각", "1801": "점호지각" } }));
  assert.deepEqual(t.late, ["1101"]);
  assert.deepEqual(t.absentEntered, ["1102"]);
  assert.deepEqual(t.absentMissing, ["1105", "1107"]);
  assert.equal(t.target, 7);
  assert.equal(t.done, 5);
  assert.equal(t.missingBlocked, null);
  assert.deepEqual(t.excluded.map((x) => `${x.id}:${x.why}`).sort(), ["1801:학번 규칙 밖", "9999:명단에 없음"]);
  assert.ok(!t.late.includes("1106") && !t.absentMissing.includes("1106"), "사전 부재는 지각 기록이 있어도 보내지 않음");
});

test("buildTargets — 미입력 불참 안전장치: 오늘이 아님·불참 처리 시간 전·점호완료가 대상 절반 미만이면 미입력을 만들지 않는다", () => {
  const log = { "1101": "정상", "1102": "정상", "1103": "정상", "1104": "점호지각" }; // 대상 7명 중 4명 완료
  assert.equal(OE.buildTargets(base({ attendanceLog: log })).missingBlocked, null);
  const notToday = OE.buildTargets(base({ attendanceLog: log, sessionDate: "2026-11-09" }));
  assert.equal(notToday.missingBlocked, "not-today");
  assert.deepEqual(notToday.absentMissing, []);
  assert.equal(notToday.missingCount, 3, "1105·1107·1801(학번 규칙 밖도 미입력 수에는 셈)");
  assert.equal(OE.buildTargets(base({ attendanceLog: log, nowMinutes: 6 * 60 + 59 })).missingBlocked, "before-end");
  assert.equal(OE.buildTargets(base({ attendanceLog: log, nowMinutes: 7 * 60 })).missingBlocked, null, "불참 처리 시각 정각부터");
  const few = OE.buildTargets(base({ attendanceLog: { "1101": "정상", "1102": "정상", "1103": "정상" } })); // 3/7
  assert.equal(few.missingBlocked, "too-few-done");
  assert.deepEqual(few.absentMissing, []);
  const empty = OE.buildTargets(base({ attendanceLog: {} })); // 복원 실패로 기록이 빈 경우
  assert.equal(empty.missingBlocked, "too-few-done");
  assert.deepEqual(empty.absentMissing, []);
  assert.deepEqual(empty.late, []);
});

test("judgeAct — ok는 200+JSON ok만, fail은 4xx+JSON error만, 나머지는 모두 확인 필요", () => {
  assert.deepEqual(OE.judgeAct(200, '{"result":"ok"}'), { state: "ok", reason: "" });
  assert.deepEqual(OE.judgeAct(401, '{"result":"error","message":"유효하지 않은 회사키입니다."}'), { state: "fail", reason: "유효하지 않은 회사키입니다." });
  assert.equal(OE.judgeAct(400, '{"result":"error","message":"학생 없음"}').state, "fail");
  for (const [s, b] of [[200, '{"result":"error","message":"x"}'], [500, '{"result":"error"}'], [200, "ok"], [200, "<html>"], [400, "Bad"], [200, '{"result":"dup"}'], [201, '{"result":"ok"}'], [200, "[1]"], [404, '{"result":"fail"}']]) {
    assert.equal(OE.judgeAct(s, b).state, "unknown", `${s} ${b}`);
  }
});

test("judgeToken — 200+JSON success(또는 ok)+16자 이상 token만(짧은 토큰은 가리기 어려워 받지 않음)", () => {
  const T16 = "a".repeat(16);
  assert.deepEqual(OE.judgeToken(200, JSON.stringify({ result: "success", token: T16 })), { ok: true, token: T16 });
  assert.equal(OE.judgeToken(200, JSON.stringify({ result: "ok", token: T16 })).ok, true);
  assert.equal(OE.judgeToken(200, '{"result":"success","token":"abc"}').ok, false);
  assert.equal(OE.judgeToken(200, JSON.stringify({ result: "success", token: "a".repeat(15) })).ok, false);
  assert.equal(OE.judgeToken(200, '{"result":"success","token":""}').ok, false);
  assert.equal(OE.judgeToken(401, '{"result":"error","message":"유효하지 않은 회사키입니다."}').reason, "유효하지 않은 회사키입니다.");
  assert.equal(OE.judgeToken(200, "nope").ok, false);
});

test("redact — 비밀 코드·토큰을 가리고 제어 문자를 지우고 80자로 줄인다", () => {
  assert.equal(OE.redact(`company_code ${CODE} 오류`, [CODE]), "company_code *** 오류");
  assert.equal(OE.redact("줄\n바꿈\t", []), "줄 바꿈 ");
  assert.equal(Array.from(OE.redact("가".repeat(200), [])).length, 80);
  assert.equal(OE.redact("짧은 abc", ["abc"]), "짧은 abc", "4자 미만 문자열은 가리지 않음(우연히 같은 글자)");
});

test("설정 — 깨졌거나 코드·이름이 없으면 꺼짐, 키는 앱마다 따로", () => {
  assert.equal(OE.parseCfg(null).enabled, false);
  assert.equal(OE.parseCfg("{깨짐").enabled, false);
  assert.equal(OE.parseCfg(JSON.stringify({ enabled: true, code: "", teacher: "김" })).enabled, false);
  assert.equal(OE.parseCfg(JSON.stringify({ enabled: true, code: CODE, teacher: "김사감" })).enabled, true);
  assert.equal(OE.canEnable({ code: "abc", teacher: "김" }), false);
  assert.equal(OE.maskCode(CODE), "SE…");
  assert.notEqual(OE.cfgKey("morning-taeha"), OE.cfgKey("morning-seo"));
  assert.ok(!OE.cfgKey(APP).startsWith("rollcall_") && !OE.logKey(APP, DATE).startsWith("rollcall_"), "기존 백업·복원(rollcall_)에 들어가지 않음");
});

test("보낸 기록 — 없으면 빈 기록, 깨졌거나 모양이 하나라도 틀리면 읽기 실패(빈 기록으로 보지 않음)", () => {
  assert.deepEqual(OE.parseLog(null), { ok: true, log: {} });
  assert.equal(OE.parseLog("{깨짐").ok, false);
  assert.equal(OE.parseLog("[]").ok, false);
  assert.equal(OE.parseLog('"x"').ok, false);
  const good = { "1101": { A: { state: "ok", reason: "", at: 1 }, B: { state: "unknown", reason: "시간 초과", at: 2 } } };
  assert.equal(OE.parseLog(JSON.stringify(good)).ok, true);
  for (const bad of [
    { "1101": { type: "A", state: "ok" } },              // 옛 모양(학생당 한 칸)
    { "1101": { A: "ok" } },                              // 상태가 글자
    { "1101": { A: { state: "done", reason: "", at: 1 } } },
    { "1101": { A: { state: "ok", reason: "", at: "1" } } },
    { "1101": { A: { state: "ok", at: 1 } } },
    { "1101": { C: { state: "ok", reason: "", at: 1 } } },
    { "11011": { A: { state: "ok", reason: "", at: 1 } } },
    { "1101": null }, { "1101": [] },
  ]) assert.equal(OE.parseLog(JSON.stringify(bad)).ok, false, JSON.stringify(bad));
});

test("rowStatus·mayStart — 보냄·보내는 중·확인 필요·다른 유형, 오래된 보내는 중은 확인 필요", () => {
  const now = 10_000_000;
  let log = {};
  assert.deepEqual(OE.rowStatus(log, "1101", "A", now), { kind: "new", checked: true, selectable: true });
  log = OE.setEntry(log, "1101", "A", "ok", "", now);
  assert.equal(OE.rowStatus(log, "1101", "A", now).kind, "sent");
  assert.equal(OE.mayStart(log, "1101", "A", "new", now), false);
  const other = OE.rowStatus(log, "1101", "B", now);
  assert.equal(other.kind, "other");
  assert.equal(other.checked, false);
  assert.equal(OE.mayStart(log, "1101", "B", "new", now), false, "다른 유형을 보냈는데 확인 창에서 못 본 경우");
  assert.equal(OE.mayStart(log, "1101", "B", "other", now), true, "경고를 보고 사용자가 고른 경우");
  log = OE.setEntry(log, "1102", "B", "sending", "", now - 1000);
  assert.equal(OE.rowStatus(log, "1102", "B", now).kind, "sending");
  assert.equal(OE.mayStart(log, "1102", "B", "unknown", now), false);
  assert.equal(OE.rowStatus(log, "1102", "B", now + 61_000).kind, "unknown", "1분 넘은 보내는 중 = 앱이 꺼진 것");
  log = OE.setEntry(log, "1103", "A", "unknown", "시간 초과", now);
  assert.equal(OE.rowStatus(log, "1103", "A", now).checked, false);
  assert.equal(OE.mayStart(log, "1103", "A", "new", now), false, "확인 창 뒤에 다른 창이 보내다 확인 필요가 된 경우");
  assert.equal(OE.mayStart(log, "1103", "A", "unknown", now), true);
  log = OE.setEntry(log, "1104", "A", "fail", "거절", now);
  assert.equal(OE.rowStatus(log, "1104", "A", now).kind, "fail");
  assert.equal(OE.mayStart(log, "1104", "A", "fail", now), true);
  log = OE.setEntry(log, "1105", "A", "ok_manual", "", now);
  assert.equal(OE.rowStatus(log, "1105", "A", now).kind, "sent");
  log = OE.setEntry(log, "1106", "A", "sending", "", now);
  assert.equal(OE.rowStatus(log, "1106", "B", now).selectable, false, "다른 유형을 지금 보내는 중이면 고를 수 없음");
});

test("pruneKeys — 이 앱·날짜 형식·오늘과 세션 날짜 제외·보관 일수 지난 것만", () => {
  const keys = ["onway_log_morning-taeha_2026-08-01", "onway_log_morning-taeha_2026-09-11", "onway_log_morning-taeha_2026-09-10",
    "onway_log_morning-taeha_2026-11-10", "onway_log_morning-seo_2026-01-01", "onway_log_morning-taeha_엉터리", "rollcall_history_2026-01-01",
    "onway_cfg_morning-taeha", null, "onway_log_abcdefghijklm_2026-01-01" /* 이 앱 이름과 길이가 같은 다른 앱 */];
  assert.deepEqual(OE.pruneKeys(keys, APP, "2026-11-10", "2026-08-01", 60).sort(), ["onway_log_morning-taeha_2026-09-10"]);
  assert.deepEqual(OE.pruneKeys(keys, APP, "엉터리", null, 60), []);
});

test("testIdAllowed — 실험용 세 학번만, 실제 명단에 있으면 막음", () => {
  assert.deepEqual(OE.TEST_IDS, ["1166", "1177", "1199"]);
  assert.equal(OE.testIdAllowed("1166", {}), true);
  assert.equal(OE.testIdAllowed("1160", {}), false);
  assert.equal(OE.testIdAllowed("1177", { "1177": { name: "실제" } }), false);
});

// ---------- 보내기 흐름 ----------
test("runSend — 모두 완료: 요청 값(학번·날짜·시간·사감·장소·메모·유형·코드·토큰)과 보낸 기록", async () => {
  const st = fakeStorage(cfgOn());
  const f = fakeFetch([TOKEN_OK, res(200, { result: "ok" }), res(200, { result: "ok" })]);
  const out = await OE.runSend({ appId: APP, date: DATE, place: "태하관 아침점호", items: [item("1101", "A"), item("1102", "B")] }, deps(st, f.fn));
  assert.equal(out.stopped, null);
  assert.deepEqual(out.results.map((r) => r.state), ["ok", "ok"]);
  assert.deepEqual(f.calls[0].params, { company_code: CODE });
  assert.ok(f.calls[0].url.startsWith("https://"));
  assert.deepEqual(f.calls[1].params, { company_code: CODE, token: "T".repeat(64), student_info: "1101", in_date: DATE, in_time: "06:45", teacher_name: "김사감", place: "태하관 아침점호", memo: "기숙사 앱 자동 입력(아침점호 지각)", type: "A" });
  assert.equal(f.calls[2].params.memo, "기숙사 앱 자동 입력(아침점호 불참)");
  assert.equal(f.calls[2].params.in_time, "07:00");
  assert.match(f.calls[1].headers["Content-Type"], /^application\/x-www-form-urlencoded/);
  const log = logOf(st);
  assert.equal(log["1101"].A.state, "ok");
  assert.equal(log["1102"].B.state, "ok");
});

test("runSend — 꺼져 있으면 아무것도 부르지 않는다", async () => {
  const st = fakeStorage(cfgOn({ enabled: false }));
  const f = fakeFetch([]);
  const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101")] }, deps(st, f.fn));
  assert.equal(f.calls.length, 0);
  assert.equal(out.results[0].state, "notsent");
  assert.equal(st.getItem(OE.logKey(APP, DATE)), null, "꺼져 있으면 연동 저장도 없음");
});

test("runSend — 토큰을 못 받으면 벌점을 하나도 보내지 않는다(사유에 코드가 나오지 않음)", async () => {
  const st = fakeStorage(cfgOn());
  const f = fakeFetch([res(401, { result: "error", message: `회사키 ${CODE} 오류` })]);
  const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101"), item("1102")] }, deps(st, f.fn));
  assert.equal(f.calls.filter(isAct).length, 0);
  assert.ok(out.stopped.includes("***") && !out.stopped.includes(CODE));
  assert.deepEqual(out.results.map((r) => r.state), ["notsent", "notsent"]);
});

test("runSend — 응답을 못 받으면(시간 초과·연결 끊김·5xx·모르는 응답) 그 자리에서 멈추고 나머지는 미전송", async () => {
  for (const bad of [abortErr(), new TypeError("Failed to fetch"), res(500, { result: "error" }), res(200, { result: "dup" }), res(200, "<html>")]) {
    const st = fakeStorage(cfgOn());
    const f = fakeFetch([TOKEN_OK, res(200, { result: "ok" }), bad]);
    const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101"), item("1102"), item("1103")] }, deps(st, f.fn));
    assert.deepEqual(out.results.map((r) => r.state), ["ok", "unknown", "notsent"], String(bad && bad.status || bad.name));
    assert.ok(out.stopped.includes("멈췄"));
    assert.equal(f.calls.filter(isAct).length, 2, "세 번째 학생은 부르지 않음");
    assert.equal(logOf(st)["1102"].A.state, "unknown");
    assert.equal(logOf(st)["1103"], undefined);
  }
});

test("runSend — 거절(4xx error)은 다음 학생으로 가고, 같은 사유가 세 번 이어지면 멈춘다", async () => {
  const st = fakeStorage(cfgOn());
  const rej = () => res(400, { result: "error", message: "교사 없음" });
  const f = fakeFetch([TOKEN_OK, rej(), res(400, { result: "error", message: "학생 없음" }), rej(), rej(), rej(), res(200, { result: "ok" })]);
  const items = ["1101", "1102", "1103", "1104", "1105", "1107"].map((id) => item(id));
  const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items }, deps(st, f.fn));
  assert.deepEqual(out.results.map((r) => r.state), ["fail", "fail", "fail", "fail", "fail", "notsent"]);
  assert.ok(out.stopped.includes("같은 실패"));
  assert.equal(logOf(st)["1101"].A.reason, "교사 없음");
});

test("runSend — 토큰 오류면 토큰을 새로 받아 한 번만 다시, 또 토큰 오류면 멈춘다", async () => {
  let st = fakeStorage(cfgOn());
  let f = fakeFetch([TOKEN_OK, res(401, { result: "error", message: "토큰 만료" }), res(200, { result: "success", token: "U".repeat(64) }), res(200, { result: "ok" })]);
  let out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101")] }, deps(st, f.fn));
  assert.equal(out.results[0].state, "ok");
  assert.equal(f.calls[3].params.token, "U".repeat(64));
  st = fakeStorage(cfgOn());
  f = fakeFetch([TOKEN_OK, res(401, { result: "error", message: "토큰 만료" }), TOKEN_OK, res(401, { result: "error", message: "토큰 만료" })]);
  out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101"), item("1102")] }, deps(st, f.fn));
  assert.deepEqual(out.results.map((r) => r.state), ["fail", "notsent"]);
  assert.ok(out.stopped.includes("토큰"));
  // 다시 시도가 시간 초과면 거절이 아니라 확인 필요
  st = fakeStorage(cfgOn());
  f = fakeFetch([TOKEN_OK, res(401, { result: "error", message: "token expired" }), TOKEN_OK, abortErr()]);
  out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101")] }, deps(st, f.fn));
  assert.equal(out.results[0].state, "unknown");
  assert.equal(logOf(st)["1101"].A.state, "unknown");
});

test("runSend — '보내는 중' 기록을 못 쓰면 그 학생을 보내지 않고 멈춘다", async () => {
  const st = fakeStorage(cfgOn(), { failWrite: (k, v) => k.startsWith("onway_log_") && v.includes('"sending"') });
  const f = fakeFetch([TOKEN_OK]);
  const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101"), item("1102")] }, deps(st, f.fn));
  assert.equal(f.calls.filter(isAct).length, 0);
  assert.deepEqual(out.results.map((r) => r.state), ["notsent", "notsent"]);
});

test("runSend — 결과를 못 쓰면 그 자리에서 멈춘다", async () => {
  const st = fakeStorage(cfgOn(), { failWrite: (k, v) => k.startsWith("onway_log_") && v.includes('"ok"') });
  const f = fakeFetch([TOKEN_OK, res(200, { result: "ok" })]);
  const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101"), item("1102")] }, deps(st, f.fn));
  assert.equal(f.calls.filter(isAct).length, 1);
  assert.deepEqual(out.results.map((r) => r.state), ["ok", "notsent"]);
  assert.ok(out.stopped.includes("기록하지 못해"));
});

test("runSend — 보낸 기록이 깨졌거나 읽히지 않으면 아무에게도 보내지 않는다", async () => {
  for (const st of [fakeStorage({ ...cfgOn(), [OE.logKey(APP, DATE)]: "{깨짐" })]) {
    const f = fakeFetch([TOKEN_OK]);
    const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101")] }, deps(st, f.fn));
    assert.equal(f.calls.filter(isAct).length, 0);
    assert.ok(out.stopped.includes("읽지 못해"));
  }
});

test("runSend — 보내기 직전에 다시 읽어, 그새 보냈거나 보내는 중인 학생은 건너뛴다", async () => {
  const st = fakeStorage(cfgOn());
  let log = OE.setEntry({}, "1101", "A", "ok", "", clock);
  log = OE.setEntry(log, "1102", "A", "sending", "", clock);
  st.setItem(OE.logKey(APP, DATE), JSON.stringify(log));
  const f = fakeFetch([TOKEN_OK, res(200, { result: "ok" })]);
  const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101"), item("1102"), item("1103")] }, deps(st, f.fn));
  assert.deepEqual(out.results.map((r) => r.state), ["skipped", "skipped", "ok"]);
  assert.deepEqual(f.calls.filter(isAct).map((c) => c.params.student_info), ["1103"]);
});

test("runSend — 두 번 눌러도(이 창) 한 번만, 다른 창이 잠금을 쥐고 있으면 보내지 않는다", async () => {
  const st = fakeStorage(cfgOn());
  let release;
  const gate = new Promise((r) => { release = r; });
  const f = fakeFetch([async () => { await gate; return TOKEN_OK; }, res(200, { result: "ok" })]);
  const first = OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101")] }, deps(st, f.fn));
  const second = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101")] }, deps(st, f.fn));
  assert.equal(second.busy, true);
  release();
  assert.equal((await first).results[0].state, "ok");
  assert.equal(f.calls.filter(isAct).length, 1);
  // Web Locks — 다른 창이 쥐고 있으면 ifAvailable로 null을 받는다
  const held = { request: async (name, opts, cb) => { assert.equal(name, `onway-send-${APP}`); assert.equal(opts.ifAvailable, true); return cb(null); } };
  const f2 = fakeFetch([]);
  const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101")] }, deps(fakeStorage(cfgOn()), f2.fn, { locks: held }));
  assert.equal(out.busy, true);
  assert.equal(f2.calls.length, 0);
});

test("runSend — 서버 사유에 비밀 코드·토큰이 섞여도 결과·기록에는 가려서 남긴다", async () => {
  const st = fakeStorage(cfgOn());
  const f = fakeFetch([TOKEN_OK, res(400, { result: "error", message: `코드 ${CODE} 토큰 ${"T".repeat(64)} 학생 없음` })]);
  const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101")] }, deps(st, f.fn));
  const all = JSON.stringify(out) + JSON.stringify([...st.m.entries()].filter(([k]) => k.startsWith("onway_log_")));
  assert.ok(!all.includes(CODE) && !all.includes("T".repeat(64)));
  assert.ok(out.results[0].reason.includes("***"));
});

test("runTestSend — 실험용 학번만, 꺼져 있거나 실제 명단에 있으면 안 보냄, 보낸 기록에는 남기지 않음", async () => {
  let f = fakeFetch([]);
  let r = await OE.runTestSend({ appId: APP, id: "1166", type: "A", date: DATE, time: "21:30", place: "p", studentsInfo: {} }, deps(fakeStorage(cfgOn({ enabled: false })), f.fn));
  assert.equal(r.state, "notsent");
  r = await OE.runTestSend({ appId: APP, id: "1306", type: "A", date: DATE, time: "21:30", place: "p", studentsInfo: {} }, deps(fakeStorage(cfgOn()), f.fn));
  assert.equal(r.state, "notsent");
  r = await OE.runTestSend({ appId: APP, id: "1177", type: "B", date: DATE, time: "21:30", place: "p", studentsInfo: { "1177": {} } }, deps(fakeStorage(cfgOn()), f.fn));
  assert.equal(r.state, "notsent");
  assert.equal(f.calls.length, 0);
  const st = fakeStorage(cfgOn());
  f = fakeFetch([TOKEN_OK, res(200, { result: "ok" })]);
  r = await OE.runTestSend({ appId: APP, id: "1199", type: "B", date: DATE, time: "21:30", place: "태하관 아침점호", studentsInfo: {} }, deps(st, f.fn));
  assert.equal(r.state, "ok");
  assert.equal(f.calls[1].params.memo, OE.TEST_MEMO);
  assert.equal(f.calls[1].params.student_info, "1199");
  assert.equal([...st.m.keys()].filter((k) => k.startsWith("onway_log_")).length, 0);
});

test("markManualOk — 확인 필요 학생을 '들어갔음'으로 바꾸면 다시 보낼 대상이 아니다, 보내는 중에는 busy", async () => {
  const st = fakeStorage(cfgOn());
  st.setItem(OE.logKey(APP, DATE), JSON.stringify(OE.setEntry({}, "1101", "A", "unknown", "시간 초과", clock)));
  assert.equal(await OE.markManualOk(APP, DATE, "1101", "A", deps(st, null)), true);
  assert.equal(logOf(st)["1101"].A.state, "ok_manual");
  assert.equal(OE.rowStatus(logOf(st), "1101", "A", clock).kind, "sent");
  // 보내기가 도는 중(같은 창) — 기다리지 않고 busy
  let release;
  const gate = new Promise((r) => { release = r; });
  const f = fakeFetch([async () => { await gate; return TOKEN_OK; }, res(200, { result: "ok" })]);
  const running = OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1102")] }, deps(st, f.fn));
  assert.equal(await OE.markManualOk(APP, DATE, "1101", "B", deps(st, null)), "busy");
  release();
  await running;
  // 다른 창이 잠금을 쥐고 있으면 busy
  const held = { request: async (n, o, cb) => cb(null) };
  assert.equal(await OE.markManualOk(APP, DATE, "1101", "B", deps(st, null, { locks: held })), "busy");
});

test("runSend — 응답을 기다리는 사이 바뀐 다른 학생 기록(들어갔음 확인 등)을 옛 기록으로 덮지 않는다", async () => {
  const st = fakeStorage(cfgOn());
  st.setItem(OE.logKey(APP, DATE), JSON.stringify(OE.setEntry({}, "1102", "A", "unknown", "시간 초과", clock)));
  const f = fakeFetch([TOKEN_OK, async () => {
    // 1101 응답을 기다리는 사이 다른 곳에서 1102를 ok_manual로 바꾼다
    st.setItem(OE.logKey(APP, DATE), JSON.stringify(OE.setEntry(logOf(st), "1102", "A", "ok_manual", "확인함", clock)));
    return res(200, { result: "ok" });
  }]);
  const out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101"), item("1102", "A", "unknown")] }, deps(st, f.fn));
  assert.equal(logOf(st)["1102"].A.state, "ok_manual", "옛 기록(unknown)으로 되돌아가지 않음");
  assert.deepEqual(out.results.map((r) => r.state), ["ok", "skipped"], "그새 들어갔음으로 바뀐 1102는 다시 보내지 않음");
  assert.equal(f.calls.filter(isAct).length, 1);
});

test("runSend — 확인 창 뒤 날짜가 바뀌었거나(자정) 설정이 바뀌었으면 보내지 않거나 그 자리에서 멈춘다", async () => {
  // 시작 전에 이미 날짜가 바뀜
  let st = fakeStorage(cfgOn());
  let f = fakeFetch([]);
  let out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101")], today: () => "2026-11-11", expect: { code: CODE, teacher: "김사감" } }, deps(st, f.fn));
  assert.equal(f.calls.length, 0);
  assert.ok(out.stopped.includes("날짜"));
  // 보내는 도중 자정이 지남 — 다음 학생부터 멈춤
  st = fakeStorage(cfgOn());
  let day = DATE;
  f = fakeFetch([TOKEN_OK, async () => { day = "2026-11-11"; return res(200, { result: "ok" }); }]);
  out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101"), item("1102")], today: () => day, expect: { code: CODE, teacher: "김사감" } }, deps(st, f.fn));
  assert.deepEqual(out.results.map((r) => r.state), ["ok", "notsent"]);
  assert.ok(out.stopped.includes("날짜"));
  // 확인 창에서 본 사감 이름과 저장된 설정이 다름(다른 창에서 바꿈)
  st = fakeStorage(cfgOn({ teacher: "박사감" }));
  f = fakeFetch([]);
  out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101")], today: () => DATE, expect: { code: CODE, teacher: "김사감" } }, deps(st, f.fn));
  assert.equal(f.calls.length, 0);
  assert.ok(out.stopped.includes("설정"));
  // 보내는 도중 코드가 바뀜 — 다음 학생부터 멈춤
  st = fakeStorage(cfgOn());
  f = fakeFetch([TOKEN_OK, async () => { st.setItem(OE.cfgKey(APP), JSON.stringify({ enabled: true, code: "OTHERCODE999", teacher: "김사감" })); return res(200, { result: "ok" }); }]);
  out = await OE.runSend({ appId: APP, date: DATE, place: "p", items: [item("1101"), item("1102")], today: () => DATE, expect: { code: CODE, teacher: "김사감" } }, deps(st, f.fn));
  assert.deepEqual(out.results.map((r) => r.state), ["ok", "notsent"]);
  // 시험 보내기도 같은 확인
  f = fakeFetch([]);
  const r = await OE.runTestSend({ appId: APP, id: "1166", type: "A", date: DATE, time: "21:30", place: "p", studentsInfo: {}, today: () => DATE, expect: { code: CODE, teacher: "다른사감" } }, deps(fakeStorage(cfgOn()), f.fn));
  assert.equal(r.state, "notsent");
  assert.equal(f.calls.length, 0);
});

test("parseCfg — 코드가 4자 미만이면 켜져 있다고 적혀 있어도 꺼짐(가리기 기준과 같게)", () => {
  assert.equal(OE.parseCfg(JSON.stringify({ enabled: true, code: "abc", teacher: "김사감" })).enabled, false);
});

test("prune — 저장 공간에서 이 앱의 오래된 보낸 기록만 지운다", () => {
  const st = fakeStorage({ "onway_log_morning-taeha_2026-01-01": "{}", "onway_log_morning-taeha_2026-11-10": "{}", "rollcall_history_2026-01-01": "{}", "onway_cfg_morning-taeha": "{}" });
  OE.prune({ appId: APP, today: () => "2026-11-10", session: () => ({ currentDateStr: "2026-11-10" }) }, { storage: st });
  assert.deepEqual([...st.m.keys()].sort(), ["onway_cfg_morning-taeha", "onway_log_morning-taeha_2026-11-10", "rollcall_history_2026-01-01"]);
});
