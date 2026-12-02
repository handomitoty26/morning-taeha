// 아침점호 → 온웨이에듀 벌점 자동 입력 — 설정·보낼 명단·보내기·결과(태하관·서현관 앱 공통, 두 저장소에 바이트까지 같게)
//
// 기본은 꺼짐: 꺼져 있으면 온웨이에듀를 부르지 않고 연동 저장도 하지 않는다(설정 칸만 기록/백업 관리 창 안에 보인다).
// 저장 칸은 rollcall_ 접두어 밖(onway_cfg_<앱>, onway_log_<앱>_<날짜>) — 기존 백업·복원·동기화에 들어가지 않아 비밀 코드가 백업·드라이브로 나가지 않고,
// 옛 백업을 복원해도 오늘 보낸 기록이 지워지지 않는다. 비밀 코드·토큰은 화면·기록·console 어디에도 그대로 남기지 않는다.
// 설계: ROSA reviews/DORM-MORNING-ONWAY/review-purpose.md, 불참 → 지각(변경)·보내기 직전 재확인: reviews/DORM-MORNING-LATEFIX/review-purpose.md
(function (root) {
  "use strict";

  const API_BASE = "https://hansung-hs.onwayedu.co.kr/rnf_api";
  const TEST_IDS = ["1166", "1177", "1199"]; // 온웨이에듀 실험용 학번(사용자 11-09) — 시험 보내기는 이 셋만
  const FETCH_TIMEOUT_MS = 15000;
  const LOG_KEEP_DAYS = 60;
  const SENDING_STALE_MS = 60 * 1000; // 이보다 오래된 "보내는 중"은 앱이 꺼진 것으로 보고 "확인 필요"로 본다
  const SAME_FAIL_STOP = 3; // 같은 사유의 실패가 이만큼 이어지면 멈춤(사감 이름·코드 문제)
  const REASON_MAX = 80;
  const MEMO = { A: "기숙사 앱 자동 입력(아침점호 지각)", B: "기숙사 앱 자동 입력(아침점호 불참)" };
  const TEST_MEMO = "기숙사 앱 연동 시험";
  const TYPE_NAME = { A: "지각", B: "불참" };
  const OK_STATES = ["ok", "ok_manual"];

  // ---------- 순수 함수 ----------
  const pad2 = (n) => String(n).padStart(2, "0");
  const cut = (s, n) => (Array.from(s).length > n ? Array.from(s).slice(0, n - 1).join("") + "…" : s);

  // 시각(시·분)을 5분 단위로 내린 "HH:MM" — 06:47 → 06:45
  function floor5(h, m) {
    const hh = Number(h), mm = Number(m);
    if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    const t = hh * 60 + mm - ((hh * 60 + mm) % 5);
    return `${pad2(Math.floor(t / 60))}:${pad2(t % 60)}`;
  }

  // 학번 규칙(사용자 11-09): 4자리 — 첫째 자리 학년 1~3, 둘째 자리 반 1~7, 뒤 두 자리 번호 01~99
  const STUDENT_RE = /^[1-3][1-7](0[1-9]|[1-9][0-9])$/;
  function validStudentId(id) {
    return typeof id === "string" && STUDENT_RE.test(id);
  }

  const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  // 보낼 명단 — 사전 부재·명단에 없는·실험용·학번 규칙 밖·정상 학생은 보내지 않는다(실험용 학번은 시험 보내기에서만).
  // 미입력 불참은 ① 세션 날짜가 오늘이고 지금이 불참 처리 시간 이후 ② 점호완료가 대상의 절반 이상일 때만 만든다(인원수 입력은 사용자 결정으로 뺌 — 마지막 확인 문구에 인원수 표시).
  // ②의 점호완료에는 미입력에서 지각(변경)한 학생(lateFixes 값 "미입력")을 넣지 않는다 — 입력한 증거가 아니다.
  // 실험용 학번은 대상·점호완료·미입력 숫자에 넣지 않고, 명단에 있으면(사전 부재 아님) 출석 상태와 관계없이 제외 이유로 보인다(감사실장 P2·2차 P3).
  // 기록 값이 세 상태(정상·점호지각·점호불참)가 아니면 미입력으로 본다 — 결과 화면과 같은 판단.
  const VALID_ST = ["정상", "점호지각", "점호불참"];
  function buildTargets(s) {
    const info = s.studentsInfo || {};
    const absent = new Set(s.absentList || []);
    const log = s.attendanceLog || {};
    const fixes = s.lateFixes || {};
    const fixedFromMissing = (id) => Object.prototype.hasOwnProperty.call(fixes, id) && fixes[id] === "미입력";
    const stOf = (id) => (Object.prototype.hasOwnProperty.call(log, id) && VALID_ST.includes(log[id]) ? log[id] : undefined);
    const late = [], absentEntered = [], absentMissing = [], excluded = [];
    let target = 0, done = 0;
    for (const id of Object.keys(info)) {
      if (absent.has(id)) continue;
      if (TEST_IDS.includes(id)) { excluded.push({ id, why: "실험용 학번" }); continue; }
      target++;
      const st = stOf(id);
      if (st !== undefined && !(st === "점호지각" && fixedFromMissing(id))) done++;
    }
    for (const id of Object.keys(log)) {
      const st = log[id];
      if (st !== "점호지각" && st !== "점호불참") continue;
      if (absent.has(id)) continue;
      if (!info[id]) { excluded.push({ id, why: "명단에 없음" }); continue; }
      if (TEST_IDS.includes(id)) continue;   // 제외 이유는 위 명단 돌기에서
      if (!validStudentId(id)) { excluded.push({ id, why: "학번 규칙 밖" }); continue; }
      (st === "점호지각" ? late : absentEntered).push(id);
    }
    const missingAll = Object.keys(info).filter((id) => !absent.has(id) && !TEST_IDS.includes(id) && stOf(id) === undefined);
    let missingBlocked = null;
    if (s.sessionDate !== s.today) missingBlocked = "not-today";
    else if (!(Number(s.nowMinutes) >= Number(s.endMinutes))) missingBlocked = "before-end";
    else if (done * 2 < target) missingBlocked = "too-few-done";
    if (!missingBlocked) {
      for (const id of missingAll) {
        if (validStudentId(id)) absentMissing.push(id);
        else excluded.push({ id, why: "학번 규칙 밖" });
      }
    }
    late.sort(byId); absentEntered.sort(byId); absentMissing.sort(byId);
    excluded.sort((a, b) => byId(a.id, b.id));
    return { late, absentEntered, absentMissing, missingCount: missingAll.length, missingBlocked, excluded, target, done };
  }

  function parseJson(text) {
    try {
      const j = JSON.parse(text);
      return j && typeof j === "object" && !Array.isArray(j) ? j : null;
    } catch (e) {
      return null;
    }
  }

  // 벌점 응답 판정 — ok는 HTTP 200·JSON·result "ok"만. fail(들어가지 않음)은 서버가 4xx·JSON·result "error"로 거절한 경우만.
  // 그 밖의 모든 것(5xx, 알 수 없는 result, JSON 아님)은 unknown — 들어갔는지 모르므로 사용자가 확인하기 전에는 다시 보내지 않는다.
  function judgeAct(status, text) {
    const j = parseJson(text);
    if (status === 200 && j && j.result === "ok") return { state: "ok", reason: "" };
    if (status >= 400 && status < 500 && j && j.result === "error") return { state: "fail", reason: String(j.message == null ? "거절됨" : j.message) };
    if (!j) return { state: "unknown", reason: `HTTP ${status} · 응답이 JSON이 아님` };
    return { state: "unknown", reason: `HTTP ${status} · ${j.result == null ? "결과 없음" : j.result}${j.message ? " · " + j.message : ""}` };
  }

  // 토큰 응답 판정 — HTTP 200·JSON·result "success"(또는 "ok")·16자 이상 token이어야 쓴다(짧은 토큰은 오류 문구에서 가리기 어려워 받지 않음 — 감사실장 P1)
  const TOKEN_MIN = 16;
  function judgeToken(status, text) {
    const j = parseJson(text);
    if (status === 200 && j && (j.result === "success" || j.result === "ok") && typeof j.token === "string" && j.token.length >= TOKEN_MIN) return { ok: true, token: j.token };
    return { ok: false, reason: j ? String(j.message == null ? (j.result == null ? "토큰 없음" : j.result) : j.message) : `HTTP ${status} · 응답이 JSON이 아님` };
  }

  const isTokenError = (reason) => /토큰|token/i.test(String(reason || ""));

  // 화면·기록에 남기는 사유 — 제어 문자를 지우고, 비밀 코드·토큰 문자열을 ***로 가리고, 80자로 줄인다
  function redact(text, secrets) {
    let s = String(text == null ? "" : text).replace(/[\u0000-\u001f\u007f]/g, " ");
    for (const sec of secrets || []) if (typeof sec === "string" && sec.length >= 4) s = s.split(sec).join("***");
    return cut(s, REASON_MAX);
  }

  const cfgKey = (appId) => `onway_cfg_${appId}`;
  const logKey = (appId, date) => `onway_log_${appId}_${date}`;

  // 설정 — 깨졌거나 없으면 꺼짐
  function parseCfg(raw) {
    const j = raw == null ? null : parseJson(raw);
    const code = j && typeof j.code === "string" ? j.code : "";
    const teacher = j && typeof j.teacher === "string" ? j.teacher : "";
    return { enabled: !!(j && j.enabled === true && canEnable({ code, teacher })), code, teacher };
  }
  function canEnable(cfg) {
    return !!(cfg && typeof cfg.code === "string" && cfg.code.length >= 4 && typeof cfg.teacher === "string" && cfg.teacher.trim().length > 0);
  }
  const maskCode = (code) => (code && code.length >= 2 ? `${code.slice(0, 2)}…` : "");

  // 보낸 기록 { "<학번>": { A: {state, reason, at}, B: {...} } } — 없으면 빈 기록. 깨졌거나 모양이 하나라도 틀리면 ok:false
  // (모양만 맞는 엉뚱한 기록을 "보낸 적 없음"으로 읽어 다시 보내지 않게 — 감사실장 P2)
  const LOG_STATES = ["sending", "ok", "ok_manual", "fail", "unknown"];
  function validLog(j) {
    for (const id of Object.keys(j)) {
      const rec = j[id];
      if (!/^\d{4}$/.test(id) || !rec || typeof rec !== "object" || Array.isArray(rec)) return false;
      for (const t of Object.keys(rec)) {
        const e = rec[t];
        if ((t !== "A" && t !== "B") || !e || typeof e !== "object" || !LOG_STATES.includes(e.state) || typeof e.at !== "number" || typeof e.reason !== "string") return false;
      }
    }
    return true;
  }
  function parseLog(raw) {
    if (raw == null) return { ok: true, log: {} };
    const j = parseJson(raw);
    return j && validLog(j) ? { ok: true, log: j } : { ok: false, log: null };
  }

  function effectiveState(entry, now) {
    if (!entry || typeof entry !== "object") return null;
    if (entry.state === "sending") return now - Number(entry.at || 0) > SENDING_STALE_MS ? "unknown" : "sending";
    return ["ok", "ok_manual", "fail", "unknown"].includes(entry.state) ? entry.state : "unknown";
  }

  // 확인 창에 보일 학생 줄의 모습 — kind: new(처음)·fail(전에 거절됨)·sent(보냄)·sending(보내는 중)·unknown(확인 필요)·other(다른 유형이 들어갔거나 확인 필요·보내는 중)
  // 하루 한 번 점호에서 지각·불참을 둘 다 받는 일은 없다 — 다른 유형이 들어갔거나 들어갔는지 모르면(확인 필요·보내는 중) 같은 유형의 어떤 상태보다 먼저 막고
  // 고를 수 없다(온웨이에듀에서 두 기록을 직접 대조 — 같은 유형을 보냈어도 경고가 가려지지 않게, 감사실장 P2). sameState·otherState는 그때의 두 유형 상태(보내기 직전 비교용)
  function rowStatus(log, id, type, now) {
    const other = type === "A" ? "B" : "A";
    const rec = (log && log[id]) || {};
    const same = effectiveState(rec[type], now);
    const oth = effectiveState(rec[other], now);
    const st = { otherType: other, otherState: oth, sameState: same };
    if (OK_STATES.includes(oth) || oth === "unknown" || oth === "sending") return Object.assign({ kind: "other", checked: false, selectable: false }, st);
    if (OK_STATES.includes(same)) return Object.assign({ kind: "sent", checked: false, selectable: false }, st);
    if (same === "sending") return Object.assign({ kind: "sending", checked: false, selectable: false }, st);
    if (same === "unknown") return Object.assign({ kind: "unknown", checked: false, selectable: true }, st);
    return Object.assign({ kind: same === "fail" ? "fail" : "new", checked: true, selectable: true }, st);
  }

  // 보내기 직전(다시 읽은 기록으로) — 지금 고를 수 없거나 확인 창에서 본 모습보다 더 막혀 있으면 건너뛴다(다른 창이 그새 보냈거나 보내는 중).
  // decidedOther(확인 창에서 본 반대 유형 상태 — 없음 null·fail)가 주어지면 지금 반대 유형 상태가 그와 다를 때도 건너뛴다(감사실장 P2)
  function mayStart(log, id, type, decidedKind, now, decidedOther) {
    const cur = rowStatus(log, id, type, now);
    if (!cur.selectable) return false;
    if (decidedOther !== undefined && cur.otherState !== decidedOther) return false;
    if (cur.kind === "new" || cur.kind === "fail") return true;
    if (cur.kind === "unknown") return decidedKind === "unknown";
    return false;
  }

  // 지각(변경)·되돌리기 전에 보는 보낸 기록 — 바꾸기("fix")는 그 학생의 불참(B), 되돌리기("undo")는 지각(A).
  // 들어갔거나(ok·ok_manual) 확인 필요(unknown)거나 보내는 중 흔적(sending — 바꾸기는 보내기 잠금을 잡은 채로만 하므로 남은 흔적이다)이면 경고 글을, 없음·거절(fail)이면 null.
  // 경고된 학생은 rowStatus가 다른 유형을 막으므로 앱이 반대 유형을 보내지 않는다.
  function lateFixCheck(log, id, dir) {
    const type = dir === "undo" ? "A" : "B";
    const rec = log && Object.prototype.hasOwnProperty.call(log, id) ? log[id] : null;
    const e = rec && typeof rec === "object" ? rec[type] : null;
    const st = e && typeof e === "object" ? e.state : null;
    if (!(OK_STATES.includes(st) || st === "unknown" || st === "sending")) return { type, warn: null };
    const other = type === "A" ? "B" : "A";
    return { type, warn: `⚠️ 이미 온웨이에듀에 ${TYPE_NAME[type]}으로 들어갔거나 확인이 필요합니다 — 온웨이에듀에서 직접 고쳐 주세요. 앱은 이 학생에게 ${TYPE_NAME[other]}을 보내지 않습니다.` };
  }

  function setEntry(log, id, type, state, reason, now) {
    const next = Object.assign({}, log);
    next[id] = Object.assign({}, next[id] || {});
    next[id][type] = { state, reason: reason || "", at: now };
    return next;
  }

  // 지울 보낸 기록 키 — 이 앱의 것, 날짜 형식이 맞고, 오늘·지금 세션 날짜가 아니고, 보관 일수가 지난 것만
  function pruneKeys(keys, appId, today, sessionDate, keepDays) {
    const prefix = `onway_log_${appId}_`;
    const dayNo = (d) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
      return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : null;
    };
    const t = dayNo(today);
    if (t == null) return [];
    return keys.filter((k) => {
      if (typeof k !== "string" || !k.startsWith(prefix)) return false;
      const d = k.slice(prefix.length);
      const n = dayNo(d);
      if (n == null || d === today || d === sessionDate) return false;
      return t - n > keepDays;
    });
  }

  const testIdAllowed = (id, studentsInfo) => TEST_IDS.includes(id) && !(studentsInfo && Object.prototype.hasOwnProperty.call(studentsInfo, id));

  // ---------- 저장·네트워크 ----------
  function defaultDeps() {
    return {
      storage: root.localStorage,
      fetchFn: root.fetch ? root.fetch.bind(root) : null,
      locks: root.navigator && root.navigator.locks ? root.navigator.locks : null,
      now: () => Date.now(),
    };
  }

  function readCfg(appId, deps) {
    try { return parseCfg(deps.storage.getItem(cfgKey(appId))); } catch (e) { return parseCfg(null); }
  }
  function writeCfg(appId, cfg, deps) {
    try { deps.storage.setItem(cfgKey(appId), JSON.stringify({ enabled: !!cfg.enabled, code: cfg.code || "", teacher: cfg.teacher || "" })); return true; } catch (e) { return false; }
  }
  function readLog(appId, date, deps) {
    try { return parseLog(deps.storage.getItem(logKey(appId, date))); } catch (e) { return { ok: false, log: null }; }
  }
  function writeLog(appId, date, log, deps) {
    try { deps.storage.setItem(logKey(appId, date), JSON.stringify(log)); return true; } catch (e) { return false; }
  }

  async function postForm(url, params, deps) {
    const body = new URLSearchParams(params).toString();
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
    try {
      const res = await deps.fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body,
        signal: ctrl ? ctrl.signal : undefined,
        cache: "no-store",
        credentials: "omit",
      });
      const text = await res.text();
      return { status: res.status, text };
    } catch (e) {
      return { error: e && e.name === "AbortError" ? "시간 초과" : "연결 끊김" };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function getToken(code, deps) {
    const r = await postForm(`${API_BASE}/request_token.php`, { company_code: code }, deps);
    if (r.error) return { ok: false, reason: r.error };
    return judgeToken(r.status, r.text);
  }

  async function sendAct(p, deps) {
    const r = await postForm(`${API_BASE}/request_act.php`, {
      company_code: p.code, token: p.token, student_info: p.id, in_date: p.date, in_time: p.time,
      teacher_name: p.teacher, place: p.place, memo: p.memo, type: p.type,
    }, deps);
    if (r.error) return { state: "unknown", reason: r.error };
    return judgeAct(r.status, r.text);
  }

  // 한 번에 한 곳에서만 — 이 창 안의 표시 + Web Locks(설치 앱과 크롬 탭이 동시에 열려도 하나만).
  // needLock: 온웨이에듀로 보내는 일은 Web Locks가 없는 브라우저에서 하지 않는다({ nolock: true }) — 창끼리 막을 수 없어서.
  // 지각(변경)도 같은 잠금 이름(index.html)을 쓴다 — 보내는 중에는 바꿀 수 없다.
  let running = false;
  async function exclusive(appId, deps, fn, needLock) {
    if (running) return { busy: true };
    const hasLocks = !!(deps.locks && typeof deps.locks.request === "function");
    if (needLock && !hasLocks) return { nolock: true };
    running = true;
    try {
      if (hasLocks) {
        let out = { busy: true };
        await deps.locks.request(`onway-send-${appId}`, { ifAvailable: true }, async (lock) => {
          if (!lock) return;
          out = await fn();
        });
        return out;
      }
      return await fn();
    } finally {
      running = false;
    }
  }

  // 점호 명단 보내기 — items: [{ id, type: "A"|"B", decided: 확인 창에서 본 kind, decidedOther: 그때 반대 유형 상태, missing: 미입력 불참인지, time: "HH:MM" }]
  // opts.verify(item): 학생마다 보내기 직전에 최신 점호 기록으로 다시 만든 명단에 그 학번·유형이 아직 있는지(없으면 건너뜀)
  async function runSend(opts, depsIn) {
    const deps = Object.assign(defaultDeps(), depsIn || {});
    return exclusive(opts.appId, deps, () => sendAll(opts, deps), true);
  }

  // 보내기 직전 확인 — 연동이 아직 켜져 있는지, 확인 창에서 본 날짜가 아직 오늘인지, 본 설정(코드·사감 이름)이 그대로인지(자정·다른 창 — 감사실장 P2)
  // opts.canSend: 점호 앱이 아직 보내기를 허락하는지(다른 창이 점호를 넘겨받음·그날 기록 저장 실패로 결과 화면이 닫힘이면 false — 감사실장 P2)
  function guardStop(opts, cfg) {
    if (!cfg.enabled) return "연동이 꺼져 멈췄습니다";
    if (typeof opts.canSend === "function") {
      let ok = false;
      try { ok = opts.canSend() === true; } catch (e) {}
      if (!ok) return "점호 앱이 보내기를 멈췄습니다(다른 창이 점호를 넘겨받았거나 기록을 저장하지 못함) — 확인 창을 다시 열어 주세요";
    }
    if (typeof opts.today === "function" && opts.today() !== opts.date) return "날짜가 바뀌어(자정이 지나) 멈췄습니다 — 확인 창을 다시 열어 주세요";
    if (opts.expect && (cfg.code !== opts.expect.code || cfg.teacher !== opts.expect.teacher)) return "설정(코드·사감 이름)이 바뀌어 멈췄습니다 — 확인 창을 다시 열어 주세요";
    return null;
  }

  // opts.ownerCheck(비동기): 벌점 요청 직전에 이 창이 아직 점호 창의 주인인지 브라우저 잠금 목록으로 묻는다 — true가 아니면(오류 포함) 보내지 않는다.
  // 물은 뒤에는 기다림 없이 바로 확인·기록·요청한다(창 인계 — 감사실장 2차 P1·P2)
  const OWNER_STOP = "다른 창이 점호를 넘겨받아 멈췄습니다 — 이 창은 닫아 주세요";
  async function ownerStop(opts) {
    if (typeof opts.ownerCheck !== "function") return null;
    let ok = false;
    try { ok = (await opts.ownerCheck()) === true; } catch (e) {}
    return ok ? null : OWNER_STOP;
  }

  async function sendAll(opts, deps) {
    const { appId, date, place, items, onProgress } = opts;
    const cfg = readCfg(appId, deps);
    const results = [];
    const notSent = (from, why) => { for (let k = from; k < items.length; k++) results.push({ id: items[k].id, type: items[k].type, state: "notsent", reason: why }); };
    if (!cfg.enabled) { notSent(0, "연동이 꺼져 있음"); return { results, stopped: "연동이 꺼져 있습니다" }; }
    const g0 = guardStop(opts, cfg);
    if (g0) { notSent(0, "멈춤"); return { results, stopped: g0 }; }
    const secrets = [cfg.code];
    let tk = await getToken(cfg.code, deps);
    if (!tk.ok) { notSent(0, "토큰을 받지 못함"); return { results, stopped: `토큰을 받지 못했습니다: ${redact(tk.reason, secrets)}` }; }
    let token = tk.token;
    secrets.push(token);
    // 기록은 쓸 때마다 최신을 다시 읽어 그 학생 칸만 바꾼다 — 기다리는 사이의 다른 변경을 옛 기록으로 덮지 않게(감사실장 P2)
    const commit = (id, type, state, reason) => {
      const r = readLog(appId, date, deps);
      return r.ok && writeLog(appId, date, setEntry(r.log, id, type, state, reason, deps.now()), deps);
    };
    const verifyOk = (it) => {
      if (typeof opts.verify !== "function") return true;
      try { return opts.verify(it) === true; } catch (e) { return false; }
    };
    const CHANGED = "점호 기록이 바뀌어 멈췄습니다 — 확인 창을 다시 열어 주세요";
    let lastFail = null, sameFail = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      let verdict = null, retried = false, halt = null, skip = null, unread = false;
      for (;;) {
        // 벌점 요청 직전 — 마지막 기다림(창 주인 확인)이 끝난 뒤에 보낸 기록, 최신 점호 기록(부수효과 없는 조회 — 알림 창을 띄우지 않음), 연동·자정·설정·
        // 점호 앱 멈춤(주인 표식 포함)을 차례로 기다림 없이 보고 곧바로 기록·요청한다. 토큰 재시도도 새 토큰을 받은 뒤 이 확인을 처음부터 다시 거친다
        // (감사실장 P2·2차 P1·P2·3차 P2). 재시도에서 막히면 첫 요청의 거절 결과만 남기고 멈춘다
        halt = await ownerStop(opts);
        if (halt) break;
        const read = readLog(appId, date, deps);
        if (!read.ok) { halt = "보낸 기록을 읽지 못해 멈췄습니다(저장 공간 확인)"; unread = true; break; }
        if (!verdict && !mayStart(read.log, it.id, it.type, it.decided, deps.now(), it.decidedOther)) { skip = "이미 보냈거나 다른 곳에서 보내는 중"; break; }
        if (!verifyOk(it)) { if (verdict) halt = CHANGED; else skip = "점호 기록이 바뀜 — 창을 다시 여세요"; break; }
        halt = guardStop(opts, readCfg(appId, deps));
        if (halt) break;
        if (!commit(it.id, it.type, "sending", "")) {
          if (verdict) { halt = "보낸 기록을 쓰지 못해 멈췄습니다(저장 공간 확인)"; break; }
          notSent(i, "보낸 기록을 쓰지 못함"); return { results, stopped: "보낸 기록을 쓰지 못해 보내지 않고 멈췄습니다(저장 공간 확인)" };
        }
        verdict = await sendAct({ code: cfg.code, token, id: it.id, date, time: it.time, teacher: cfg.teacher, place, memo: MEMO[it.type], type: it.type }, deps);
        if (verdict.state === "fail" && isTokenError(verdict.reason) && !retried) {
          retried = true;
          // 토큰을 새로 받기 전에도 한 번 본다(바뀌었으면 토큰도 받지 않음) — 받은 뒤에는 위 확인을 처음부터 다시
          halt = (verifyOk(it) ? null : CHANGED) || guardStop(opts, readCfg(appId, deps));
          if (halt) break;
          tk = await getToken(cfg.code, deps);
          if (tk.ok) { token = tk.token; secrets.push(token); continue; }
        }
        break;
      }
      if (skip) { results.push({ id: it.id, type: it.type, state: "skipped", reason: skip }); continue; }
      if (!verdict) { notSent(i, unread ? "보낸 기록을 읽지 못함" : "멈춤"); return { results, stopped: halt }; }
      const reason = redact(verdict.reason, secrets);
      const wrote = commit(it.id, it.type, verdict.state, reason);
      results.push({ id: it.id, type: it.type, state: verdict.state, reason });
      if (typeof onProgress === "function") { try { onProgress(i + 1, items.length); } catch (e) {} }
      if (!wrote) { notSent(i + 1, "멈춤"); return { results, stopped: "결과를 기록하지 못해 멈췄습니다(저장 공간 확인)" }; }
      if (halt) { notSent(i + 1, "멈춤"); return { results, stopped: halt }; }
      if (verdict.state === "unknown") { notSent(i + 1, "멈춤"); return { results, stopped: "응답을 확인하지 못해 멈췄습니다 — 온웨이에듀 화면에서 확인해 주세요" }; }
      if (verdict.state === "fail") {
        if (retried && isTokenError(verdict.reason)) { notSent(i + 1, "멈춤"); return { results, stopped: "토큰 오류가 이어져 멈췄습니다 — 비밀 코드를 확인해 주세요" }; }
        sameFail = reason === lastFail ? sameFail + 1 : 1;
        lastFail = reason;
        if (sameFail >= SAME_FAIL_STOP) { notSent(i + 1, "멈춤"); return { results, stopped: "같은 실패가 이어져 멈췄습니다 — 사감 이름·비밀 코드를 확인해 주세요" }; }
      } else {
        lastFail = null; sameFail = 0;
      }
    }
    return { results, stopped: null };
  }

  // 시험 보내기 — 실험용 학번(1166·1177·1199) 하나만, 점호 보낸 기록에는 남기지 않는다
  async function runTestSend(opts, depsIn) {
    const deps = Object.assign(defaultDeps(), depsIn || {});
    // 실험용 학번 자격은 최신 명단으로(다른 창이 그 학번이 있는 실제 명단을 불러왔을 수 있음, 감사실장 P2) — 부수효과 없는 조회(opts.peek, 다른 창 저장이
    // 아직 안 들어왔으면 null → 보내지 않음)를 쓴다. 최신 기록을 들이며 알림 창을 띄우는 opts.session은 확인 뒤 요청 사이에 쓰지 않는다(감사실장 3차 P2)
    const allowedNow = () => {
      const get = typeof opts.peek === "function" ? opts.peek : opts.session;
      if (typeof get !== "function") return testIdAllowed(opts.id, opts.studentsInfo);
      try { const s = get(); return !!s && testIdAllowed(opts.id, s.studentsInfo); } catch (e) { return false; }
    };
    return exclusive(opts.appId, deps, async () => {
      const cfg = readCfg(opts.appId, deps);
      if (!cfg.enabled) return { state: "notsent", reason: "연동이 꺼져 있음" };
      const g = guardStop(opts, cfg);
      if (g) return { state: "notsent", reason: g };
      if (!allowedNow()) return { state: "notsent", reason: "실험용 학번이 아니거나 실제 명단에 있음" };
      if (opts.type !== "A" && opts.type !== "B") return { state: "notsent", reason: "유형 오류" };
      const secrets = [cfg.code];
      const tk = await getToken(cfg.code, deps);
      if (!tk.ok) return { state: "notsent", reason: `토큰을 받지 못함: ${redact(tk.reason, secrets)}` };
      secrets.push(tk.token);
      // 토큰을 기다린 사이 다른 창이 점호를 넘겨받았거나 연동 꺼짐·자정·설정·명단이 바뀌었으면 보내지 않는다(감사실장 P2·2차 P2)
      // 순서: 창 주인(마지막 기다림) → 명단(부수효과 없는 조회) → 연동·날짜·설정·점호 앱 멈춤 → 곧바로 요청(감사실장 3차 P2)
      const os = await ownerStop(opts);
      if (os) return { state: "notsent", reason: os };
      if (!allowedNow()) return { state: "notsent", reason: "실험용 학번이 아니거나 실제 명단에 있음" };
      const g2 = guardStop(opts, readCfg(opts.appId, deps));
      if (g2) return { state: "notsent", reason: g2 };
      const v = await sendAct({ code: cfg.code, token: tk.token, id: opts.id, date: opts.date, time: opts.time, teacher: cfg.teacher, place: opts.place, memo: TEST_MEMO, type: opts.type }, deps);
      return { state: v.state, reason: redact(v.reason, secrets) };
    }, true);
  }

  // 사용자가 온웨이에듀 화면에서 들어간 것을 확인한 "확인 필요" 학생 — ok_manual로. 보내기와 같은 잠금 아래에서만(보내는 중이면 "busy")
  async function markManualOk(appId, date, id, type, depsIn) {
    const deps = Object.assign(defaultDeps(), depsIn || {});
    const out = await exclusive(appId, deps, async () => {
      const r = readLog(appId, date, deps);
      return { ok: r.ok && writeLog(appId, date, setEntry(r.log, id, type, "ok_manual", "온웨이에듀 화면에서 확인함", deps.now()), deps) };
    });
    return out.busy ? "busy" : out.ok === true;
  }

  function prune(ctx, depsIn) {
    const deps = Object.assign(defaultDeps(), depsIn || {});
    try {
      const keys = [];
      for (let i = 0; i < deps.storage.length; i++) keys.push(deps.storage.key(i));
      const sess = ctx.session ? ctx.session().currentDateStr : null;
      for (const k of pruneKeys(keys, ctx.appId, ctx.today(), sess, LOG_KEEP_DAYS)) deps.storage.removeItem(k);
    } catch (e) {}
  }

  // ---------- 화면(DOM은 글자로만 넣는다 — 학생 이름·서버 문자열을 HTML로 해석하지 않음) ----------
  function el(tag, attrs, ...kids) {
    const d = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "style") d.style.cssText = v;
      else if (k === "onclick" || k === "onchange" || k === "oninput") d[k] = v;
      else if (v !== false && v != null) d.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of kids) if (c != null) d.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    return d;
  }
  const BTN = "display:block; width:100%; padding:13px; border:none; border-radius:10px; font-size:15px; font-weight:bold; color:#fff; margin-bottom:8px; cursor:pointer;";
  const INPUT = "width:100%; padding:10px; border:1.5px solid #cbd5e0; border-radius:8px; margin:6px 0 12px; box-sizing:border-box; font-size:14px; -webkit-user-select:text; user-select:text; touch-action:auto;";
  const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const nowHHMM = () => { const d = new Date(); return floor5(d.getHours(), d.getMinutes()); };

  // 기록/백업 관리 창 안의 설정 칸
  function renderSettings(container, ctx) {
    if (!container) return;
    const deps = defaultDeps();
    container.textContent = "";
    const box = el("div", { style: "background:#f3f0ff; padding:15px; border-radius:10px; border:1px solid #c5b8f5; margin-bottom:15px;" });
    container.appendChild(box);
    const draw = (msg) => {
      box.textContent = "";
      const cfg = readCfg(ctx.appId, deps);
      box.appendChild(el("div", { style: "font-weight:900; color:#5f3dc4; margin-bottom:8px; font-size:16px; text-align:center;" }, "🔗 온웨이에듀 벌점 연동"));
      box.appendChild(el("div", { style: "font-size:12px; color:#5a6b7b; text-align:center; margin-bottom:10px; line-height:1.6;" },
        cfg.enabled ? `켜짐 · 사감 ${cfg.teacher} · 코드 저장됨(${maskCode(cfg.code)})` : "꺼짐 — 지금까지와 똑같이 동작합니다(온웨이에듀로 보내지 않음)"));
      if (msg) box.appendChild(el("div", { style: "font-size:13px; color:#c92a2a; text-align:center; margin-bottom:10px; font-weight:bold;" }, msg));
      const panel = el("div", { style: "display:none; margin-top:4px; background:#fff; border:1px solid #d0d8e0; border-radius:10px; padding:14px; text-align:left;" });
      box.appendChild(el("button", { style: BTN + "background:#74808d; margin-bottom:0;", onclick: () => { panel.style.display = panel.style.display === "none" ? "block" : "none"; } }, "⚙️ 연동 설정 열기 / 닫기"));
      box.appendChild(panel);
      panel.appendChild(el("div", { style: "font-size:12px; color:#5a6b7b; line-height:1.6; margin-bottom:10px;" },
        "점호 태블릿이 여러 대면 다른 태블릿 기록을 모두 합치는 한 대에서만 켜세요. 브라우저 데이터를 지우면 보낸 기록도 사라집니다 — 지우기 전에 온웨이에듀 화면을 확인하세요."));
      panel.appendChild(el("label", { style: "font-size:13px; font-weight:bold; color:#2c3e50;" }, "비밀 코드(업체에서 받은 코드)"));
      const code = el("input", { type: "password", autocomplete: "new-password", placeholder: cfg.code ? `저장됨(${maskCode(cfg.code)}) — 바꿀 때만 입력` : "업체에서 받은 코드", style: INPUT });
      panel.appendChild(code);
      panel.appendChild(el("label", { style: "font-size:13px; font-weight:bold; color:#2c3e50;" }, "사감 이름(온웨이에듀에 등록된 이름과 똑같이)"));
      const teacher = el("input", { type: "text", autocomplete: "off", value: cfg.teacher, style: INPUT });
      panel.appendChild(teacher);
      // 설정 저장·지우기도 점호 앱이 쓰기를 허락할 때만 — 확인 창 뒤 실제로 쓰기 직전에 본다(다른 창이 점호를 넘겨받았거나 복원 뒤 새로 불러오는 중이면
      // 그 창의 설정을 덮지 않게 — 감사실장 3차 P2)
      const canWriteCfg = () => { try { return typeof ctx.canWrite !== "function" || ctx.canWrite() === true; } catch (e) { return false; } };
      const STOPPED = "점호 앱이 멈춰(다른 창이 점호를 넘겨받음 등) 설정을 바꾸지 않았습니다";
      const save = (enable) => {
        if (!canWriteCfg()) return draw(STOPPED);
        const cur = readCfg(ctx.appId, deps);
        const next = { enabled: enable, code: code.value.trim() ? code.value.trim() : cur.code, teacher: teacher.value.trim() };
        if (enable && !canEnable(next)) return draw("켜려면 비밀 코드와 사감 이름이 모두 있어야 합니다");
        if (!writeCfg(ctx.appId, next, deps)) return draw("설정을 저장하지 못했습니다(저장 공간 확인)");
        draw(enable ? "연동을 켰습니다" : "저장했습니다(연동 꺼짐)");
      };
      panel.appendChild(el("button", { style: BTN + "background:#2b8a3e;", onclick: () => save(true) }, "✅ 저장하고 켜기"));
      panel.appendChild(el("button", { style: BTN + "background:#868e96;", onclick: () => save(false) }, "⏸ 저장하고 끄기"));
      panel.appendChild(el("button", { style: BTN + "background:#c92a2a;", onclick: () => {
        if (!confirm("온웨이에듀 연동 설정(비밀 코드·사감 이름)을 지울까요?\n보낸 기록은 남깁니다(같은 학생에게 다시 보내지 않도록).")) return;
        if (!canWriteCfg()) return draw(STOPPED);
        try { deps.storage.removeItem(cfgKey(ctx.appId)); draw("설정을 지웠습니다(연동 꺼짐)"); } catch (e) { draw("설정을 지우지 못했습니다"); }
      } }, "🗑 설정 지우기"));
      if (cfg.enabled) panel.appendChild(testSection(ctx, deps));
    };
    draw("");
  }

  function testSection(ctx, deps) {
    const wrap = el("div", { style: "border-top:2px dashed #c5b8f5; margin-top:10px; padding-top:12px;" });
    wrap.appendChild(el("div", { style: "font-weight:bold; color:#5f3dc4; margin-bottom:6px;" }, "🧪 시험 보내기(실험용 학번만)"));
    wrap.appendChild(el("div", { style: "font-size:12px; color:#5a6b7b; line-height:1.6; margin-bottom:8px;" }, `실험용 학번 ${TEST_IDS.join("·")}에만 벌점 한 건을 보냅니다. 보낸 뒤 온웨이에듀 화면에서 확인하세요.`));
    let pickId = TEST_IDS[0], pickType = "A";
    const idRow = el("div", { style: "display:flex; gap:6px; margin-bottom:8px;" });
    const typeRow = el("div", { style: "display:flex; gap:6px; margin-bottom:8px;" });
    const paint = () => {
      for (const b of idRow.children) b.style.background = b.dataset.v === pickId ? "#5f3dc4" : "#adb5bd";
      for (const b of typeRow.children) b.style.background = b.dataset.v === pickType ? "#5f3dc4" : "#adb5bd";
    };
    for (const id of TEST_IDS) idRow.appendChild(el("button", { "data-v": id, style: BTN + "flex:1; margin:0;", onclick: () => { pickId = id; paint(); } }, id));
    for (const t of ["A", "B"]) typeRow.appendChild(el("button", { "data-v": t, style: BTN + "flex:1; margin:0;", onclick: () => { pickType = t; paint(); } }, TYPE_NAME[t]));
    wrap.appendChild(idRow);
    wrap.appendChild(typeRow);
    paint();
    const out = el("div", { style: "font-size:13px; line-height:1.6; margin-top:6px; font-weight:bold;" });
    // 시험 보내기도 점호 앱이 허락할 때만(이 창이 점호를 쥐고 있고·복원 뒤 새로 불러오는 중이 아니고·저장 칸이 어긋나지 않음 — 결과 화면은 보지 않음, 감사실장 2차 P2)
    const canTest = () => { try { return typeof ctx.canTest !== "function" || ctx.canTest() === true; } catch (e) { return false; } };
    const go = el("button", { style: BTN + "background:#5f3dc4;", onclick: async () => {
      if (!canTest()) { out.textContent = "점호 앱이 보내기를 멈췄습니다(다른 창이 점호를 넘겨받음 등) — 보내지 않았습니다"; return; }
      const sess = ctx.session();
      if (!testIdAllowed(pickId, sess.studentsInfo)) { out.textContent = "이 학번은 실제 명단에 있어 시험 보내기를 할 수 없습니다"; return; }
      const cfg = readCfg(ctx.appId, deps);
      const date = ctx.today();
      const time = nowHHMM();
      if (!confirm(`시험 보내기\n\n실험용 학번 ${pickId} · ${TYPE_NAME[pickType]}\n사감 ${cfg.teacher} · 장소 ${ctx.place}\n${date} ${time}\n\n보낼까요?`)) return;
      // 확인 창을 띄워 둔 사이 5분 구간·날짜가 바뀌었으면 보낸 값이 본 값과 달라진다 — 다시 누르게(감사실장 P3)
      if (ctx.today() !== date || nowHHMM() !== time) { out.textContent = "시간이 바뀌었습니다 — [시험 보내기]를 다시 눌러 주세요"; return; }
      go.disabled = true; out.textContent = "보내는 중…";
      try {
        const r = await runTestSend({ appId: ctx.appId, id: pickId, type: pickType, date, time, place: ctx.place, studentsInfo: sess.studentsInfo, session: ctx.session, peek: ctx.peek, today: ctx.today, canSend: ctx.canTest, ownerCheck: ctx.ownerCheck, expect: { code: cfg.code, teacher: cfg.teacher } }, deps);
        out.textContent = r.busy ? "다른 곳에서 보내는 중입니다" : r.nolock ? NOLOCK_TEXT : r.state === "ok" ? `✅ 완료 — 온웨이에듀에서 ${pickId} 학생 기록을 확인하세요` : r.state === "fail" ? `❌ 거절됨: ${r.reason}` : r.state === "unknown" ? `⚠️ 확인 필요(${r.reason}) — 온웨이에듀 화면에서 들어갔는지 확인하세요` : `보내지 않음: ${r.reason}`;
      } catch (e) {
        out.textContent = "⚠️ 확인 필요 — 온웨이에듀 화면에서 들어갔는지 확인하세요";
      } finally { go.disabled = false; }
    } }, "🧪 시험 보내기");
    wrap.appendChild(go);
    wrap.appendChild(out);
    return wrap;
  }

  // 점호 종료 결과 화면 아래 단추 — 켜져 있을 때만
  function attachResultButton(container, ctx) {
    if (!container) return;
    const cfg = readCfg(ctx.appId, defaultDeps());
    if (!cfg.enabled) return;
    container.appendChild(el("div", { style: "border-top:2px solid #5f3dc4; padding-top:12px; margin-top:10px;" },
      el("button", { style: BTN + "background:#5f3dc4; margin:0;", onclick: () => openConfirm(ctx) }, "🔗 온웨이에듀로 보내기")));
  }

  const STATE_TEXT = { ok: "✅ 완료", ok_manual: "✅ 완료(확인)", fail: "❌ 거절됨", unknown: "⚠️ 확인 필요", notsent: "⏸ 미전송", skipped: "↷ 건너뜀" };
  const NOLOCK_TEXT = "이 브라우저는 여러 창이 함께 보내는 것을 막지 못해(Web Locks 없음) 보낼 수 없습니다 — 크롬을 최신으로 업데이트해 주세요";
  const SMALL_BTN = "flex:none; padding:6px 10px; border-radius:8px; font-size:13px; font-weight:bold; background:#fff; cursor:pointer;";

  // 보내기 확인 창 — [지각]·[불참] 두 묶음. 불참 줄 [지각(변경)], 지각(변경)한 학생 줄 [되돌리기](ctx.lateFix — index.html이 보내기 잠금 아래에서 확인 창·저장을 함).
  // 바꾸면 창을 다시 그리고 동기화 체크를 다시 받는다(명단·안전장치가 바뀔 수 있음). 그리다 오류가 나면 막을 치우고 결과 화면으로 돌아간다.
  function openConfirm(ctx) {
    const deps = defaultDeps();
    // 앱의 뒤로 가기 가드는 문서 앞쪽에서 처음 찾은 열린 .modal 하나만 닫는다 — 이 창을 .modal로 문서 맨 앞에 두어 가드가 이 창만 닫게 하고
    // (뒤의 결과 화면은 그대로), 가드 다음에 도는 아래 처리기가 보내는 중이면 다시 보이게·아니면 치운다(Gemini P3 → 감사실장 P3)
    const overlay = el("div", { class: "modal", style: "display:flex; position:fixed; inset:0; background:rgba(0,0,0,0.6); z-index:2000; justify-content:center; align-items:center;" });
    const card = el("div", { class: "scrollable-content", style: "background:#fff; border-radius:15px; width:92%; max-width:480px; max-height:88vh; overflow-y:auto; padding:20px; font-size:15px; line-height:1.5; touch-action:pan-y;" });
    overlay.appendChild(card);
    document.body.insertBefore(overlay, document.body.firstChild);
    let busy = false;
    const onPop = () => {
      if (!overlay.isConnected || overlay.style.display === "flex") return; // 가드가 이 창이 아닌 다른 창을 닫음
      if (busy) overlay.style.display = "flex";
      else close();
    };
    // 점호 앱이 점호 기록이 바뀌었다고 알리면(동기화 가져오기·다른 창 입력 — index.html notifyChanged) 보내는 중·결과 화면이 아닐 때 다시 그린다 — 동기화 확인은 다시 받는다(감사실장 2차 P2)
    const onChanged = () => {
      if (!overlay.isConnected) { window.removeEventListener("rollcall-changed", onChanged); return; }
      if (busy || finished) return;
      draw("점호 기록이 바뀌어 다시 그렸습니다 — 명단을 다시 확인하고 동기화 확인을 다시 체크해 주세요.");
    };
    const unlisten = () => { window.removeEventListener("popstate", onPop); window.removeEventListener("rollcall-changed", onChanged); clearInterval(tick); };
    const close = () => { if (busy) return; overlay.remove(); unlisten(); };
    const bail = () => { busy = false; try { overlay.remove(); } catch (e) {} unlisten(); };
    window.addEventListener("popstate", onPop);
    window.addEventListener("rollcall-changed", onChanged);
    const picks = new Map(); // "학번:유형" → 사용자가 바꾼 체크와 그때 줄 상태 — 다시 그려도 같은 학번·유형이고 줄 상태(보낸 상태·반대 유형)가 같을 때만 유지(감사실장 2차 P2)
    let first = null; // 처음 연 때의 점호 날짜·명단 번호 — 바뀌면 보내지 않는다
    let shown = null; // 그린 때의 [지각(변경)] 표시 여부·오늘 — 불참 처리 시간·자정이 지나면 다시 그린다(감사실장 P2, 누를 때도 index.html이 다시 검사)
    let finished = false; // 보내기 결과를 보이는 중 — 다시 그리지 않는다(결과를 확인 창으로 덮지 않게 — 감사실장 2차 P2)
    let tick = null;
    let rendering = false; // 그리는 도중 ctx.session()이 다른 창 변경을 들여 알림이 와도 겹쳐 그리지 않는다(그리는 쪽이 최신 기록을 씀)
    const draw = (note) => {
      if (rendering) return;
      rendering = true;
      try { render(note); } catch (e) { bail(); alert("온웨이에듀 보내기 창을 그리지 못했습니다 — 결과 화면에서 다시 열어 주세요"); } finally { rendering = false; }
    };
    draw("");
    tick = setInterval(() => {
      if (!overlay.isConnected || finished) { clearInterval(tick); return; }
      if (busy || !shown) return;
      try {
        const t2 = ctx.times();
        if ((nowMinutes() >= Number(t2.endH) * 60 + Number(t2.endM)) !== shown.canFix || ctx.today() !== shown.today) draw("");
      } catch (e) {}
    }, 30000);

    function render(note) {
      card.textContent = "";
      const closeBtn = () => el("button", { style: BTN + "background:#a0aec0; margin-top:12px;", onclick: close }, "닫기");
      const sess = ctx.session();
      const t = ctx.times();
      const today = ctx.today();
      if (!first) first = { date: sess.currentDateStr, sid: sess.sid };
      const date = first.date;
      const cfg = readCfg(ctx.appId, deps);
      const lateTime = floor5(t.lateH, t.lateM), endTime = floor5(t.endH, t.endM);
      const endMinutes = Number(t.endH) * 60 + Number(t.endM);
      shown = { canFix: nowMinutes() >= endMinutes, today };
      card.appendChild(el("h2", { style: "margin:0 0 10px; color:#5f3dc4; font-size:19px; text-align:center;" }, "🔗 온웨이에듀로 보내기"));
      const stop = (msg) => { card.appendChild(el("div", { style: "color:#c92a2a; font-weight:bold; margin:10px 0;" }, msg)); card.appendChild(closeBtn()); };
      if (!cfg.enabled) return stop("연동이 꺼져 있습니다.");
      if (!deps.locks || typeof deps.locks.request !== "function") return stop(NOLOCK_TEXT + ".");
      if (typeof ctx.canSend === "function" && ctx.canSend() !== true) return stop("점호 앱이 보내기를 멈췄습니다(다른 창이 점호를 넘겨받았거나 기록을 저장하지 못함) — 창을 닫고 결과 화면을 다시 열어 주세요.");
      if (sess.currentDateStr !== date || sess.sid !== first.sid) return stop("점호 명단이 바뀌었습니다(다른 창에서 새 명단을 불러옴) — 창을 닫고 다시 열어 주세요.");
      if (date !== today) return stop(`점호 날짜(${date})가 오늘(${today})이 아니라 보낼 수 없습니다.`);
      if (!lateTime || !endTime) return stop("기준 시간 설정을 확인해 주세요.");
      const read = readLog(ctx.appId, date, deps);
      if (!read.ok) return stop("보낸 기록을 읽지 못해 보낼 수 없습니다(저장 공간을 확인해 주세요).");
      const fixes = sess.lateFixes || {};
      const isFixed = (id) => Object.prototype.hasOwnProperty.call(fixes, id);
      const canFix = typeof ctx.lateFix === "function" && nowMinutes() >= endMinutes;
      const tg = buildTargets({ studentsInfo: sess.studentsInfo, absentList: sess.absentList, attendanceLog: sess.attendanceLog, lateFixes: fixes, sessionDate: date, today, nowMinutes: nowMinutes(), endMinutes });
      const info = sess.studentsInfo || {};
      const label = (id) => `${id} ${info[id] ? info[id].name : ""}${info[id] && info[id].room ? `(${info[id].room}호)` : ""}`;
      card.appendChild(el("div", { style: "background:#f8f9fa; border-radius:10px; padding:10px; font-size:14px; margin-bottom:10px;" },
        el("div", {}, `날짜 ${date} · 사감 ${cfg.teacher}`),
        el("div", {}, `장소 ${ctx.place} · 지각 ${lateTime} · 불참 ${endTime}`),
        el("div", { style: "font-weight:bold;" }, `점호완료 ${tg.done}명 / 대상 ${tg.target}명`)));
      if (note) card.appendChild(el("div", { style: "background:#ebfbee; border:1px solid #8ce99a; border-radius:8px; padding:10px; margin-bottom:10px; font-weight:bold; color:#2b8a3e;" }, note));
      const syncBox = el("input", { type: "checkbox", style: "width:20px; height:20px; flex:none;" });
      card.appendChild(el("label", { style: "display:flex; gap:8px; align-items:center; background:#fff4e6; border:1px solid #ffc078; border-radius:8px; padding:10px; margin-bottom:10px; font-weight:bold; color:#d9480f;" },
        syncBox, "다른 태블릿의 점호 기록을 동기화(가져오기)로 모두 합쳤습니다"));
      const rows = []; // { id, type, kind, box, missing }
      const lockBtns = []; // [들어갔음 확인]·[지각(변경)]·[되돌리기] — 보내는 동안 잠근다(감사실장 P2)
      const now = deps.now();
      const doFix = async (id, dir) => {
        if (busy) return;
        busy = true;
        let r;
        try { r = await ctx.lateFix(id, dir, { date, sid: first.sid }); } catch (e) { r = "error"; }   // 이 창을 연 명단이 아니면 index.html이 바꾸지 않음
        busy = false;
        if (r === "cancel") return;
        draw(r === "ok" ? `${label(id)} — ${dir === "fix" ? "지각(변경)했습니다" : "되돌렸습니다"}. 명단이 바뀌었으니 동기화 확인을 다시 체크해 주세요.` : "");
      };
      const section = (title, list, type) => {
        if (!list.length) return;
        card.appendChild(el("div", { style: `font-weight:900; margin:10px 0 4px; color:${type === "A" ? "#e67700" : "#c92a2a"};` }, `${title} ${list.length}명`));
        for (const { id, missing } of list) {
          const st = rowStatus(read.log, id, type, now);
          const key = `${id}:${type}`;
          const box = el("input", { type: "checkbox", style: "width:20px; height:20px; flex:none;" });
          const p = picks.get(key);
          box.checked = st.selectable && (p && p.kind === st.kind && p.oth === st.otherState ? p.checked : st.checked); box.disabled = !st.selectable;
          const fixedTag = type === "A" && isFixed(id) ? " · 지각(변경)" : "";
          const otherTag = st.kind === "other" ? ` · ⚠️ 이미 ${TYPE_NAME[st.otherType]} ${OK_STATES.includes(st.otherState) ? "들어감" : "확인 필요"} — 온웨이에듀에서 직접` : "";
          const tag = st.kind === "sent" ? " · 보냄" : st.kind === "sending" ? " · 보내는 중" : st.kind === "unknown" ? " · ⚠️ 확인 필요(온웨이에듀에서 들어갔는지 확인 후 다시 보내기)" : st.kind === "fail" ? " · 전에 거절됨" : (OK_STATES.includes(st.sameState) ? " · 보냄" : "") + otherTag;
          const line = el("label", { style: `flex:1; display:flex; gap:8px; align-items:center; ${st.selectable ? "" : "color:#adb5bd;"}` }, box, el("span", {}, label(id) + fixedTag + tag));
          const row = el("div", { style: "display:flex; gap:6px; align-items:center; padding:6px 0; border-bottom:1px solid #f1f3f5;" }, line);
          if (canFix && (type === "B" || isFixed(id))) {
            const dir = type === "B" ? "fix" : "undo";
            const fb = el("button", { type: "button", style: SMALL_BTN + (dir === "fix" ? "border:1px solid #e67700; color:#e67700;" : "border:1px solid #868e96; color:#495057;"), onclick: () => doFix(id, dir) }, dir === "fix" ? "지각(변경)" : "되돌리기");
            lockBtns.push(fb);
            row.appendChild(fb);
          }
          card.appendChild(row);
          if (st.kind === "unknown") {
            const mb = el("button", { style: "margin:2px 0 6px 28px; padding:6px 10px; border:1px solid #2b8a3e; background:#fff; color:#2b8a3e; border-radius:8px; font-size:13px;", onclick: async () => {
              if (busy) return;
              if (!confirm(`${label(id)} — 온웨이에듀 화면에서 ${TYPE_NAME[type]} 벌점이 들어간 것을 확인했나요?\n확인하면 다시 보내지 않습니다.`)) return;
              const r = await markManualOk(ctx.appId, date, id, type, deps);
              if (r === true) { picks.delete(key); box.checked = false; box.disabled = true; mb.textContent = "✅ 들어갔음으로 표시함"; mb.disabled = true; update(); }
              else alert(r === "busy" ? "다른 곳에서 보내는 중이라 지금은 표시할 수 없습니다" : "기록하지 못했습니다(저장 공간 확인)");
            } }, "들어갔음 확인");
            lockBtns.push(mb);
            card.appendChild(mb);
          }
          rows.push({ id, type, kind: st.kind, oth: st.otherState, box, missing });
          box.onchange = () => { picks.set(key, { checked: box.checked, kind: st.kind, oth: st.otherState }); update(); };
        }
      };
      section("[지각]", tg.late.map((id) => ({ id, missing: false })), "A");
      // 불참은 늦게 입력·미입력을 한 묶음으로(학번순) — 미입력 수는 마지막 확인 문구에서 따로 알린다
      section("[불참]", tg.absentEntered.map((id) => ({ id, missing: false })).concat(tg.absentMissing.map((id) => ({ id, missing: true }))).sort((a, b) => byId(a.id, b.id)), "B");
      if (tg.missingBlocked && tg.missingCount > 0) {
        const why = tg.missingBlocked === "not-today" ? "점호 날짜가 오늘이 아님" : tg.missingBlocked === "before-end" ? "아직 불참 처리 시간 전" : "점호완료가 대상의 절반 미만 — 기록이 비었거나 다른 태블릿 기록이 합쳐지지 않았을 수 있음";
        card.appendChild(el("div", { style: "margin:10px 0; color:#c92a2a; font-size:13px; font-weight:bold;" }, `미입력 ${tg.missingCount}명은 보내지 않습니다: ${why}`));
      }
      if (tg.excluded.length) card.appendChild(el("div", { style: "margin:10px 0; color:#868e96; font-size:13px;" }, `제외 ${tg.excluded.length}명: ${tg.excluded.map((x) => `${x.id}(${x.why})`).join(", ")}`));
      const sendBtn = el("button", { style: BTN + "background:#5f3dc4; margin-top:12px;" }, "보내기");
      card.appendChild(sendBtn);
      const progress = el("div", { style: "font-weight:bold; color:#5f3dc4; margin-top:6px;" });
      card.appendChild(progress);
      const closeB = closeBtn();
      card.appendChild(closeB);
      const chosen = () => rows.filter((r) => r.box.checked && !r.box.disabled);
      function update() {
        const sel = chosen();
        sendBtn.textContent = `${sel.length}명 보내기`;
        sendBtn.disabled = busy || !syncBox.checked || sel.length === 0;
        sendBtn.style.opacity = sendBtn.disabled ? "0.45" : "1";
      }
      syncBox.onchange = update;
      update();
      // 학생마다 보내기 직전 — 최신 점호 기록(다른 창·동기화·지각(변경) 반영)으로 다시 만든 명단에 아직 그 학번·유형·시각이 있어야 보낸다
      // 점호 기록은 부수효과 없는 조회(ctx.peek — 다른 창 저장이 아직 안 들어왔으면 null → 바뀐 것으로 봄)로 본다 — 요청 직전 확인 사이에 알림 창이 뜨지 않게(감사실장 3차 P2)
      const verify = (it) => {
        const s2 = typeof ctx.peek === "function" ? ctx.peek() : ctx.session(), t2 = ctx.times();
        if (!s2) return false;
        if (s2.currentDateStr !== date || s2.sid !== first.sid) return false;
        if (it.time !== (it.type === "A" ? floor5(t2.lateH, t2.lateM) : floor5(t2.endH, t2.endM))) return false;
        const tg2 = buildTargets({ studentsInfo: s2.studentsInfo, absentList: s2.absentList, attendanceLog: s2.attendanceLog, lateFixes: s2.lateFixes || {}, sessionDate: s2.currentDateStr, today: ctx.today(), nowMinutes: nowMinutes(), endMinutes: Number(t2.endH) * 60 + Number(t2.endM) });
        // 불참은 확인 창에서 본 종류(늦게 입력·미입력) 그대로여야 — 미입력 경고 없이 승인된 학생이 미입력으로 바뀌어 나가지 않게(감사실장 P2)
        return it.type === "A" ? tg2.late.includes(it.id) : (it.missing ? tg2.absentMissing : tg2.absentEntered).includes(it.id);
      };
      sendBtn.onclick = async () => {
        update();
        if (sendBtn.disabled) return;
        const sel = chosen();
        const again = sel.filter((r) => r.kind === "unknown").length;
        const missingN = sel.filter((r) => r.missing).length;
        if (!confirm(`${sel.length}명에게 벌점을 보냅니다.${missingN ? `\n(미입력 불참 ${missingN}명 포함 — 다른 태블릿 기록을 모두 합쳤는지 다시 확인하세요)` : ""}\n실제 학생 기록에 들어가고 되돌리는 기능이 없습니다.${again ? `\n(확인 필요였던 ${again}명 포함)` : ""}\n\n보낼까요?`)) return;
        if (ctx.today() !== date) { alert("날짜가 바뀌었습니다(자정이 지남) — 확인 창을 다시 열어 주세요"); return; }
        busy = true; update();
        closeB.disabled = true; closeB.style.opacity = "0.45";
        for (const r of rows) r.box.disabled = true;
        for (const b of lockBtns) b.disabled = true;
        syncBox.disabled = true;
        const items = sel.map((r) => ({ id: r.id, type: r.type, decided: r.kind, decidedOther: r.oth, missing: r.missing, time: r.type === "A" ? lateTime : endTime }));
        let out;
        try {
          out = await runSend({ appId: ctx.appId, date, place: ctx.place, items, today: ctx.today, verify, canSend: ctx.canSend, ownerCheck: ctx.ownerCheck, expect: { code: cfg.code, teacher: cfg.teacher }, onProgress: (k, n) => { progress.textContent = `보내는 중 ${k}/${n}…`; } });
        } catch (e) {
          out = { results: [], stopped: "보내는 중 오류가 나 멈췄습니다 — 온웨이에듀 화면에서 확인해 주세요" };
        }
        finished = true; clearInterval(tick);   // 결과를 보이는 동안 시간·기록 변경으로 다시 그리지 않는다
        busy = false;
        try { showResult(card, out, label, closeB); } catch (e) { bail(); alert("보내기 결과를 그리지 못했습니다 — 온웨이에듀 화면에서 확인해 주세요"); }
      };
    }
  }

  function showResult(card, out, label, closeB) {
    card.textContent = "";
    card.appendChild(el("h2", { style: "margin:0 0 10px; color:#5f3dc4; font-size:19px; text-align:center;" }, "🔗 보내기 결과"));
    if (out.busy || out.nolock) {
      card.appendChild(el("div", { style: "color:#c92a2a; font-weight:bold;" }, out.nolock ? NOLOCK_TEXT + "." : "다른 창에서 보내는 중이라 보내지 않았습니다."));
    } else {
      const res = out.results || [];
      const count = (s) => res.filter((r) => r.state === s).length;
      card.appendChild(el("div", { style: "background:#f8f9fa; border-radius:10px; padding:10px; margin-bottom:10px; font-weight:bold;" },
        `완료 ${count("ok")} · 거절됨 ${count("fail")} · 확인 필요 ${count("unknown")} · 미전송 ${count("notsent")} · 건너뜀 ${count("skipped")}`));
      if (out.stopped) card.appendChild(el("div", { style: "color:#c92a2a; font-weight:bold; margin-bottom:10px;" }, out.stopped));
      for (const r of res) {
        card.appendChild(el("div", { style: "padding:5px 0; border-bottom:1px solid #f1f3f5; font-size:14px;" },
          `${STATE_TEXT[r.state] || r.state} · ${TYPE_NAME[r.type] || ""} · ${label(r.id)}${r.reason ? ` — ${r.reason}` : ""}`));
      }
    }
    closeB.disabled = false; closeB.style.opacity = "1";
    card.appendChild(closeB);
  }

  const api = {
    API_BASE, TEST_IDS, MEMO, TEST_MEMO,
    floor5, validStudentId, buildTargets, judgeAct, judgeToken, isTokenError, redact, parseCfg, canEnable, maskCode, parseLog,
    effectiveState, rowStatus, mayStart, lateFixCheck, setEntry, pruneKeys, testIdAllowed, cfgKey, logKey,
    runSend, runTestSend, markManualOk, prune, readCfg, writeCfg, readLog,
    renderSettings, attachResultButton, openConfirm,
  };
  root.OnwayEdu = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
