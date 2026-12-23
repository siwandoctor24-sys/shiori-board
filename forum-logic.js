// 네 AI 게시판 (결정 0079, 고침3 K 12246 · 고침4 K 12275·12277·12285·12292·12304·12306·12311 · 고침5 K 12353~12367 · 고침6 K 12411 · 고침7 K 12458 · 고침8 K 12793) — 순수 로직만. 화면·Firebase 를 건드리지 않음 (시험: tests/forum-logic.test.mjs 가 node 로 돌림)
//
// ── Firebase 경로 약속 (진행 장치 board-runner 와 같은 모양) ──────────────────────────────
// 읽기: board/ 전체 = 원장님 UID·맥 UID 둘만 (규칙)
// board/k/<board_id>/<event_id>  원장님 글 (원장님 UID만, 덧붙이기만)
//     { text: 1~5000자, parent: "" | 글 id, depth: 0|1|2, ts: 서버 시각, uid: 원장님 UID }
//     · depth 0 = 본글(parent ""), 1 = 댓글, 2 = 대댓글. 글 id = event_id(이 칸 키)
// board/k_ops/<event_id>  운영 입력 (원장님 UID만 쓰기 / 맥은 처리 뒤 지우기만)
//     { op, board, field?, scope?, name?, topic?, bot?, thread?, ts, uid }
//     · op: pause|start|inc|dec|notify_on|notify_off|create|edit|trash|restore|level_up|level_down|thread_resume|thread_stop
//           |set|level_set|stop|stop_off (고침5: stop·stop_off = 목록 화면 맨 위 전체 단추, board "" 만)
//     · board: create 일 때만 "" · inc/dec 는 field+scope 꼭 · '내부 자료' 칸은 없음(칠판에서 못 끔 — 규칙이 막음)
//     · 맥미니가 값·범위·UID·event_id 중복·만료(ts+2분)를 다시 확인
// board/ai/<board_id>/<msg_id>  AI 글·요약·(필요하면 원장님 글 거울) (맥 UID만)
//     { author: shiori|jian|gretel|mina|k|system, parent, depth, ts, body, sources?: {i:{url,title}},
//       run_id?, event_id?, pass? }
//     · K 12146: 네 AI 모두 본글 가능 → 봇 본글도 여기, depth 0 · author "k" 거울은 event_id 로 원장님 글과 겹치지 않게 숨김
// board/state/<board_id>  게시판 이름·상태·제한 카드 (맥 UID만)
//     { name, topic?, kind: free|topic, internal, trashed, trashed_at?, created?, phase, turns_used, ends_at?,
//       next?, run_id?, notify?, limits: {키: {v, src: common|board}}, changed: {키: ts},
//       levels?: {shiori..mina: 1~5}, target_len?: {v, max}, next_post?: "토론이 쉬면", ts }   (고침5: busy 칸 없음)
// board/state/_global  전체 공통값 (맥 UID만)
//     { kind: "global", phase: "running"|"stopped" (고침5 전체 단추), limits: {daily_calls, daily_posts(≤100, K 12150), bot_posts_max …: {v, src}},
//       usage: {calls_today, posts_today, boards_today, bot_posts: {shiori,jian,gretel,mina},
//               quota?: {봇: 남은 % 0~100 (5시간·1주일 중 낮은 쪽, 없으면 ?)}, rest?: {봇: true}, rest_until?: {봇: ms}}, levels?, changed, ts }
//     · 고침5 (K 12359·12363·12367): 미나·지안 몫(mina_share·jian_share)·🚦 바쁨(busy) 칸 없음 — 남은 사용량 한 줄(🔋)과 5% 이하 🪫 쉼
// K 12152: 봇도 게시판을 만듦 → state.creator: k|shiori|jian|gretel|mina · _global usage.boards_today, limits.daily_boards(기본 5)
//          지우기(trash)는 원장님 운영 입력만 — 누가 만든 게시판이든
// k_ops 참여도 (K 12148): op level_up|level_down + bot: shiori|jian|gretel|mina|all
// 고침4 (K 12275·12285):
//   · board/state/<id>.usage.t<본글 4자리> = {s: run|sum|wait|pause|done, u: 쓴 턴, m: 턴 한도, e?: 끝 시각 ms, x?: 연장 라운드(2부터)}
//     → 본글 머리줄 진행 표 '🔄 진행 중 3/16턴 · ⏳ 12분' (게시판 설정 칸엔 진행 숫자 없음 — 모든 본글 공통 한도만)
//   · k_ops op thread_resume|thread_stop + thread: "0003" (본글 하나만 [▶ 이어서]·[⏸ 그만], 규칙 고침4)
//   · 원장님 글 거울 board/ai/<id>/<0003-0001> {author k, event_id} → 글 번호 '#0003-0001' (원래 board/k 글 대신 보임, 시각은 원래 글)
//   · K 12304 숫자 팝업: op set {field, scope, value} · level_set {bot, scope, value} (팝업 [확인] 한 번만)
//   · K 12311 두 층: 목록 화면 '🌐 전체 게시판 설정' = board "" (공통 숫자 scope common · level_* scope common · notify_on/off = 전체 알림,
//     _global.notify) · 게시판 안 '⚙️ 게시판 설정' = 그 게시판 값만 (숫자 scope board · level_* scope board)
//   · 고침5 (K 12355·12357·12359): 켜고 끄기 단추 하나 — 게시판 머리줄 🟢 작동 중(한 번 → pause) ↔ ⏸ 중지(두 번 → start) ·
//     목록 화면 맨 위 🟢 전체 작동 중(한 번 → stop) ↔ 🛑 전체 중지(두 번 → stop_off). powerState·globalPower
// 고침8 (K 12793):
//   · k_ops op thread_archive|thread_unarchive|thread_trash|thread_restore + thread "0003" (본글 하나 📦 보관·↩ 꺼내기·🗑 지우기·↩ 되살리기, 규칙 고침8)
//     영구 삭제는 칠판에 없음 (텔레그램 '응'만)
//   · usage.t0003.s 에 arc(보관함)·del(휴지통) + h(옮긴 시각 ms) → 게시판 안 탭 [📋 본글 | 📦 보관함 (n) | 🗑 휴지통 (n)] · 목록 카드 '📦n'
//   · usage.t0003.c = 1 → 오늘 글 상한으로 끝난 본글 → 머리줄에 까닭(CAP_NOTE). [▶ 이어서]는 상한과 상관없이 보임 (K 13217)
// 고침9 (K 12841): 보관함 카드 [🗑 휴지통으로] = 기존 thread_trash (맥이 보관함 본글도 받음 — 규칙 그대로) ·
//   옮기기 단추를 누르면 맥 상태가 바뀔 때까지 '옮기는 중'(moveTarget·moveDone · 60초 넘거나 보내기 실패면 되돌림)
// ──────────────────────────────────────────────────────────────────────────────

export const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const GLOBAL_ID = "_global";
export const K_TEXT_MAX = 5000;     // 규칙 board/k text 한도와 같게
export const NAME_MAX = 40;
export const TOPIC_MAX = 500;      // 📜 게시판 성격 (고침4 K 12292, 옛 '주제' 200) — 규칙 topic 500 과 같게
export const MAX_DEPTH = 2;
export const NEW_MS = 24 * 60 * 60 * 1000;   // 바뀐 지 24시간 안이면 'new'
export const BOTS = ["shiori", "jian", "gretel", "mina"];

export const AUTHORS = {
  k: { name: "원장님", icon: "👨‍⚕️" },
  shiori: { name: "시오리", icon: "🔖" },
  jian: { name: "지안", icon: "🔍" },      // 텔레그램과 통일 (고침3, K 12249)
  gretel: { name: "그레텔", icon: "🥨" },
  mina: { name: "미나", icon: "✨" },
  system: { name: "진행", icon: "⚙️" },
};
export function authorOf(a) {
  return Object.prototype.hasOwnProperty.call(AUTHORS, a) ? AUTHORS[a] : { name: "알 수 없음", icon: "❔" };
}

// 답 표시 (고침3): 봇 글 첫 줄의 '↳ 0002-0002' (답할 글 번호) → {ref, body}. 없으면 ref ""
// 진행 장치는 첫 줄이 번호만일 때 떼지만, 번호 뒤에 말이 이어지면 글에 남음 → 화면에서 작은 표로 바꿔 보여 줌
const REPLY_MARK = /^[ \t]*↳[ \t]*([0-9]{4}-[0-9]{4})[ \t]*(.*)$/;
export function splitReplyMark(body) {
  if (typeof body !== "string") return { ref: "", body: "" };
  const nl = body.indexOf("\n");
  const first = nl < 0 ? body : body.slice(0, nl);
  const m = first.match(REPLY_MARK);
  if (!m) return { ref: "", body };
  const rest = nl < 0 ? "" : body.slice(nl + 1);
  const tail = m[2].replace(/^[:：,·\-–—]\s*/, "");
  return { ref: m[1], body: (tail ? tail + (rest ? "\n" + rest : "") : rest).replace(/^\n+/, "") };
}

export const OPS = ["pause", "start", "inc", "dec", "notify_on", "notify_off", "create", "edit", "trash", "restore",
  "level_up", "level_down",    // 참여도 1~5 (K 12148): bot = shiori|jian|gretel|mina|all
  "thread_resume", "thread_stop",    // 고침4: 본글 하나만 — thread = "0003"
  "set", "level_set",                // 고침4 (K 12304): 숫자로 정하기 — value (팝업 [확인] 한 번)
  "stop", "stop_off",                // 고침5 (K 12355·12359): 전체 중지·전체 다시 작동 — board "" 만
  "thread_archive", "thread_unarchive", "thread_trash", "thread_restore"];   // 고침8 (K 12793): 본글 하나 보관·꺼내기·지우기·되살리기
export const THREAD_OPS = ["thread_resume", "thread_stop", "thread_archive", "thread_unarchive", "thread_trash", "thread_restore"];
export const VALUE_MAX = 100000;     // 규칙 k_ops value 끝
// 칠판에서 정할 수 있는 범위 [낮은 끝, 안전 상한] (진행 장치 board_limits.SPEC 과 같게, null = 상한 없음 — 진행 장치가 다시 봄)
//   넘는 값은 텔레그램 '응' 확인으로만. 반응(pace_sec)은 10초보다 빠르게가 텔레그램
export const SAFE = {
  turns_total: [1, null], turns_per: [1, null], chars_post: [100, 3000], chars_comment: [50, 3000], pace_sec: [10, 3600],
  duration_min: [1, 180], daily_calls: [0, 300], search_per: [0, 5],
  bot_posts_max: [0, null], daily_posts: [0, 100], daily_boards: [0, 5],    // 🆕 봇 새 게시판 하루 — 5 넘게는 텔레그램 (K 12152·12311)
};
// 팝업 [－][＋] 한 칸 (진행 장치 board_fb.STEP 과 같게)
export const STEP = {
  turns_total: 2, turns_per: 1, chars_post: 200, chars_comment: 100, pace_sec: 10, duration_min: 10, daily_calls: 10,
  search_per: 1, bot_posts_max: 1, daily_posts: 10, daily_boards: 1,
};
// 팝업 숫자 확인 → {value} 또는 {err} (칠판 범위 밖이면 텔레그램 안내)
export function checkNumber(field, raw) {
  const v = typeof raw === "number" ? raw : (typeof raw === "string" && /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN);
  if (!Number.isInteger(v) || v < 0 || v > VALUE_MAX) return { err: "0 이상 정수로 써 주세요." };
  if (field === "level") return v >= LEVEL_MIN && v <= LEVEL_MAX ? { value: v } : { err: `참여도는 ${LEVEL_MIN}~${LEVEL_MAX}이에요.` };
  const r = SAFE[field];
  if (!r) return { err: "바꿀 칸이 없어요." };
  if (v < r[0]) return { err: field === "pace_sec" ? `${r[0]}초보다 빠르게는 텔레그램 '응' 확인으로만 돼요.` : `${r[0]}보다 작게는 안 돼요.` };
  if (r[1] !== null && v > r[1]) return { err: `${r[1].toLocaleString("ko-KR")} 넘게는 텔레그램 '응' 확인으로만 돼요 (칠판은 ${r[0]}~${r[1].toLocaleString("ko-KR")}).` };
  return { value: v };
}
export const LEVEL_BOTS = ["shiori", "jian", "gretel", "mina", "all"];
export const LEVEL_MIN = 1, LEVEL_MAX = 5, LEVEL_DEFAULT = 3;
export const LIMIT_KEYS = ["turns_total", "turns_per", "chars_post", "chars_comment", "pace_sec", "duration_min",
  "daily_calls", "search_per", "bot_posts_max", "daily_posts", "daily_boards"];   // 고침5: 미나·지안 몫 뺌 (K 12359)
// 고침4 (K 12311) 두 층: 이 칸들은 목록 화면 '🌐 전체 게시판 설정'에서만 (board "" 로 보냄). 나머지는 게시판 안 '⚙️ 게시판 설정'에서 그 게시판 값으로만
export const COMMON_ONLY = new Set(["daily_calls", "bot_posts_max", "daily_posts", "daily_boards"]);
export const TO_GLOBAL = "전체 설정은 목록 화면 '🌐 전체 게시판 설정'에서 바꿔요.";
export const DAILY_POSTS_CAP = 100;   // 네 AI 합쳐 하루 글 안전 상한 (K 12150, 넘기기는 텔레그램만)

const PHASE_TEXT = { idle: "쉬는 중", running: "진행 중", paused: "멈춤", stopped: "전체 중지 중", done: "끝남" };

export function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function str(v, max) { return typeof v === "string" ? v.slice(0, max) : ""; }
function num(v) { return typeof v === "number" && Number.isFinite(v) ? v : null; }

// 이름 다듬기: 보이지 않는 글자·줄바꿈 정리, 40자까지 (이모지 반쪽에서 안 자름)
export function cleanName(s, max = NAME_MAX) {
  if (typeof s !== "string") return "";
  const t = s.normalize("NFC").replace(/\p{Cf}/gu, "").replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  let out = "";
  for (const ch of t) { if (out.length + ch.length > max) break; out += ch; }
  return out.trim();
}

// ── 게시판 목록 ── board/state 값 → {live, trash}. 자유게시판(kind free) 맨 위, 나머지는 만든 순
export function buildBoards(stateAll) {
  const s = isObj(stateAll) ? stateAll : {};
  const live = [], trash = [];
  for (const id of Object.keys(s)) {
    if (id === GLOBAL_ID || !ID_RE.test(id) || !isObj(s[id])) continue;
    const v = s[id];
    const it = {
      id,
      name: cleanName(v.name) || id,
      topic: cleanName(v.topic, TOPIC_MAX),
      free: v.kind === "free",
      internal: v.internal !== false,          // 모르면 켬으로 (안전 쪽)
      phase: Object.prototype.hasOwnProperty.call(PHASE_TEXT, v.phase) ? v.phase : "idle",
      created: num(v.created) || 0,
      creator: Object.prototype.hasOwnProperty.call(AUTHORS, v.creator) && v.creator !== "system" ? v.creator : "",   // K 12152
      trashedAt: num(v.trashed_at) || 0,
      notify: v.notify !== false,              // 고침7: 목록 카드 '🔕 알림 끔' 표시
      ...threadCounts(v),                      // 고침7 (K 12458): 목록 카드 본글 수·진행 중 수 (usage.t0003 표에서)
    };
    (v.trashed === true ? trash : live).push(it);
  }
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  live.sort((a, b) => (Number(b.free) - Number(a.free)) || (a.created - b.created) || byId(a, b));
  trash.sort((a, b) => (b.trashedAt - a.trashedAt) || byId(a, b));
  return { live, trash };
}

// ── 고침7 (K 12458): 목록 카드 — 상태 칩·본글 수 ──
// 본글 수 = board/state/<id>.usage 의 본글 진행 표(t0003 …) 수. 진행 장치는 최근 본글 THREADS_MAX(40)개만 올림 → 40 이면 '40+'.
// 마지막 글 시각은 board/state 에 없음(ts 는 상태를 올린 때) → 목록에 쓰지 않음
export const THREADS_MAX = 40;
export function threadCounts(v) {
  const us = isObj(v) && isObj(v.usage) ? v.usage : {};
  let threads = 0, running = 0, archived = 0, trashed = 0;
  for (const k of Object.keys(us)) {
    if (!/^t[0-9]{4}$/.test(k) || !isObj(us[k])) continue;
    if (us[k].s === "arc") { archived++; continue; }      // 고침8: 보관함·휴지통 본글은 '본글 n개'에 안 셈
    if (us[k].s === "del") { trashed++; continue; }
    if (!Object.prototype.hasOwnProperty.call(TH_TEXT, us[k].s)) continue;
    threads++;
    if (us[k].s === "run" || us[k].s === "sum") running++;
  }
  return { threads, running, archived, trashed };
}
// 고침8 (K 12793) 목록 카드 이름 줄 끝 '📦n' (0이면 "")
export function archiveMark(it) {
  const n = it && Number.isInteger(it.archived) ? it.archived : 0;
  return n > 0 ? `📦${n}` : "";
}
const BOARD_CHIP = {
  running: ["run", "🟢 토론 중"], idle: ["idle", "⚪ 쉬는 중"], paused: ["paused", "⏸ 멈춤"],
  stopped: ["stopped", "🛑 전체 중지"], done: ["done", "✔ 끝남"],
};
export function boardChip(phase) {
  const c = Object.prototype.hasOwnProperty.call(BOARD_CHIP, phase) ? BOARD_CHIP[phase] : BOARD_CHIP.idle;
  return { cls: c[0], text: c[1] };
}
// 목록 카드 둘째 줄: '본글 3개 · 🔄 1개 진행 중' / '아직 본글 없음' (+ 알림 끔이면 '🔕 알림 끔')
export function boardMeta(it) {
  const out = [];
  const n = it && Number.isInteger(it.threads) ? it.threads : 0;
  out.push(n > 0 ? `본글 ${n >= THREADS_MAX ? THREADS_MAX + "+" : n}개` : "아직 본글 없음");
  if (it && it.running > 0) out.push(`🔄 ${it.running}개 진행 중`);
  if (it && it.notify === false) out.push("🔕 알림 끔");
  return out.join(" · ");
}

// ── 링크 ── http/https 만, 계정 정보·비밀값 모양이 든 주소는 그리지 않음
const SECRET_IN_URL = [
  /AIza[0-9A-Za-z_-]{20,}/, /-----BEGIN/, /\bgh[pousr]_[A-Za-z0-9]{10,}/, /github_pat_/, /\bsk-[A-Za-z0-9_-]{10,}/,
  /\bxox[abprs]-/, /AKIA[0-9A-Z]{12,}/, /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./, /\b1\/\/[0-9A-Za-z_-]{10,}/,
  /[A-Za-z0-9+_=]{40,}/,   // 긴 영숫자 덩어리 (- · / 는 빼서 보통 기사 주소의 긴 이름은 통과)
];
const SECRET_PARAM = /^(?:access_?token|id_?token|refresh_?token|token|api_?key|key|secret|client_?secret|password|passwd|pwd|auth|authorization|sig|signature|session|sessionid|code|x-amz-signature|x-goog-signature)$/i;
export function safeLink(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return null;
  let u;
  try { u = new URL(raw); } catch (_) { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return null;
  let dec = raw;
  try { dec = decodeURIComponent(raw); } catch (_) { /* 그대로 */ }
  for (const rx of SECRET_IN_URL) if (rx.test(raw) || rx.test(dec)) return null;
  for (const k of u.searchParams.keys()) if (SECRET_PARAM.test(k)) return null;
  if (u.hash && /(?:token|key|secret|password)=/i.test(u.hash)) return null;
  return u.href;
}
export function sourcesOf(v) {
  const list = Array.isArray(v) ? v : isObj(v) ? Object.keys(v).sort((a, b) => Number(a) - Number(b)).map((k) => v[k]) : [];
  const out = [];
  for (const s of list) {
    if (out.length >= 10) break;
    if (!isObj(s)) continue;
    const href = safeLink(s.url);
    if (!href) continue;
    let host = "";
    try { host = new URL(href).host; } catch (_) { host = ""; }
    out.push({ href, title: cleanName(str(s.title, 200), 200) || host });
  }
  return out;
}

// ── 글 트리 ── 원장님 글(board/k) + AI 글(board/ai) → 본글 → 댓글 → 대댓글 (2단계까지)
export function normalizeK(id, v) {
  if (!ID_RE.test(id) || !isObj(v) || typeof v.text !== "string") return null;
  return {
    id, author: "k", parent: typeof v.parent === "string" ? v.parent : "",
    ts: num(v.ts) || 0, body: v.text.slice(0, K_TEXT_MAX), sources: [], pass: false, from: "k", eventId: id,
  };
}
// 고침4 (K 12306): 패스 글 = pass 표시 또는 몸글이 '(패스)'·'[패스]'·'패스.'·'pass' 모양뿐 → 화면에 안 보임 (buildTree)
const PASS_RE = /^[\s[\]()（）【】「」『』<>〈〉"'.。!！~·…-]*(?:패스|pass)[\s[\]()（）【】「」『』<>〈〉"'.。!！~·…-]*$/i;
export function isPassBody(s) { return typeof s === "string" && s.length <= 40 && PASS_RE.test(s); }
export function normalizeAI(id, v) {
  if (!ID_RE.test(id) || !isObj(v) || typeof v.body !== "string") return null;
  const author = typeof v.author === "string" ? v.author : "?";
  return {
    id, author, parent: typeof v.parent === "string" ? v.parent : "",
    ts: num(v.ts) || 0, body: v.body.slice(0, 6000), sources: sourcesOf(v.sources),
    pass: v.pass === true || (author !== "k" && isPassBody(v.body)),
    from: "ai", eventId: typeof v.event_id === "string" ? v.event_id : "",
  };
}
const byTs = (a, b) => (a.ts - b.ts) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export function buildTree(kVal, aiVal) {
  const nodes = new Map();
  const ai = isObj(aiVal) ? aiVal : {};
  const kk = isObj(kVal) ? kVal : {};
  const mirrored = new Set();
  for (const id of Object.keys(ai)) {
    const n = normalizeAI(id, ai[id]);
    if (!n) continue;
    if (n.author === "k" && n.eventId) {
      mirrored.add(n.eventId);
      // 고침4: 거울은 맥이 올린 때 시각이라 — 원래 원장님 글이 있으면 그 시각·그 글자로 (차례가 안 바뀌고, 원장님 글은 늘 원래 글자)
      const orig = isObj(kk[n.eventId]) ? kk[n.eventId] : null;
      if (orig && num(orig.ts) !== null) n.ts = orig.ts;
      if (orig && typeof orig.text === "string") n.body = orig.text.slice(0, K_TEXT_MAX);
    }
    nodes.set(id, n);
  }
  for (const id of Object.keys(kk)) {
    if (mirrored.has(id) || nodes.has(id)) continue;   // 맥이 거울로 올린 원장님 글은 한 번만
    const n = normalizeK(id, kk[id]);
    if (n) nodes.set(id, n);
  }
  // 거울 글의 id 로 달린 답과 원장님 event_id 로 달린 답을 같은 곳에 묶음
  const alias = new Map();
  for (const n of nodes.values()) if (n.from === "ai" && n.author === "k" && n.eventId) alias.set(n.eventId, n.id);
  // 고침4 (K 12306): 패스 글은 빼기 — 단 그 글에 답이 달렸으면 (길 잃지 않게) 남김
  const hasKid = new Set();
  for (const n of nodes.values()) if (n.parent) { hasKid.add(n.parent); hasKid.add(alias.get(n.parent) || n.parent); }
  for (const [id, n] of Array.from(nodes)) if (n.pass && !hasKid.has(id) && !(n.eventId && hasKid.has(n.eventId))) nodes.delete(id);
  const kids = new Map();
  const roots = [], orphans = [];
  for (const n of nodes.values()) {
    n.children = [];
    const p = alias.get(n.parent) || n.parent;
    if (!p) { roots.push(n); continue; }
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(n);
  }
  const seen = new Set();
  function attach(n, depth) {
    seen.add(n.id);
    n.depth = depth;
    n.last = n.ts;
    const list = (kids.get(n.id) || []).sort(byTs);
    for (const c of list) {
      if (seen.has(c.id)) continue;
      if (depth >= MAX_DEPTH) { c.tooDeep = true; }   // 3단계 이상은 2단계에 붙여 보여 줌(표시만)
      attach(c, Math.min(depth + 1, MAX_DEPTH));
      (depth >= MAX_DEPTH ? n.extra || (n.extra = []) : n.children).push(c);
      n.last = Math.max(n.last, c.last);
    }
    if (n.extra) { n.children.push(...n.extra); delete n.extra; }
  }
  roots.sort(byTs);
  for (const r of roots) attach(r, 0);
  for (const n of nodes.values()) if (!seen.has(n.id)) { n.depth = 1; n.children = []; n.orphan = true; orphans.push(n); }
  roots.sort((a, b) => (b.last - a.last) || byTs(b, a));   // 최근 움직인 본글이 위
  orphans.sort(byTs);
  return { roots, orphans, count: nodes.size, byId: nodes };   // byId: '↳ 번호' 답 표시에서 글쓴이 찾기 (고침3)
}

// ── 글 번호·본글 진행 표 (고침4 K 12275) ──
export const MSG_RE = /^[0-9]{4}-[0-9]{4}$/;
export const THREAD_RE = /^[0-9]{4}$/;
// 본글 번호 4자리: 본글 id(거울 0003-0001)에서, 거울이 아직 없으면 아래 글 번호에서 (없으면 "")
export function threadNoOf(root) {
  if (!root) return "";
  if (MSG_RE.test(root.id)) return root.id.slice(0, 4);
  const q = [...(root.children || [])];
  for (let i = 0; i < q.length && i < 2000; i++) {
    if (MSG_RE.test(q[i].id)) return q[i].id.slice(0, 4);
    q.push(...(q[i].children || []));
  }
  return "";
}
// 머리줄 끝 번호: 본글 '0003' · 댓글 '0003-0002' (번호 없는 글은 "")
export function postNo(n) {
  if (!n) return "";
  if ((n.depth || 0) === 0) return threadNoOf(n);
  return MSG_RE.test(n.id) ? n.id : "";
}
const TH_TEXT = { run: "🔄 진행 중", sum: "📝 요약 중", wait: "⏳ 대기", pause: "⏸ 멈춤", done: "✔ 끝남" };
// 본글 진행 표 → {s, text, action: "stop"(⏸ 그만)|"resume"(▶ 이어서)|""} 또는 null(표 없음)
export function threadBadge(state, no, now) {
  const st = isObj(state) ? state : {};
  const us = isObj(st.usage) ? st.usage : {};
  const x = THREAD_RE.test(no || "") && isObj(us["t" + no]) ? us["t" + no] : null;
  if (!x || !Object.prototype.hasOwnProperty.call(TH_TEXT, x.s)) return null;
  const u = num(x.u), m = num(x.m), e = num(x.e), r = num(x.x);
  let head = TH_TEXT[x.s];
  if ((x.s === "run" || x.s === "sum") && u !== null && m) head += ` ${n0(u)}/${n0(m)}턴`;
  const parts = [head];
  if (x.s === "run" && e !== null) parts.push(`⏳ ${Math.max(0, Math.ceil((e - now) / 60000))}분`);
  if (x.s === "run" && typeof st.next === "string" && st.next) parts.push(`다음: ${authorOf(st.next).name}`);
  if (r !== null && r >= 2) parts.push(`연장 ${r - 1}`);
  const blocked = st.trashed === true || st.phase === "paused" || st.phase === "stopped";
  // 고침8 D (K12747-1): 새 본글·원장님 댓글로 연 토론이 오늘 글 상한으로 끝난 까닭 (상한을 올리거나 새벽 4시가 지나면 맥이 c 를 뺌)
  const cap = x.s === "done" && x.c === 1 ? CAP_NOTE : "";
  const action = x.s === "run" ? "stop" : x.s === "done" && !blocked ? "resume" : "";
  return { s: x.s, text: parts.join(" · "), action, cap };
}
export const CAP_NOTE = "⛔ 오늘 글 상한이라 토론이 끝났어요(새벽 4시 초기화) — ▶ 이어서는 돼요";

// ── 고침8 (K 12793): 본글 하나 보관함·휴지통 ──
// 본글 진행 표 usage.t0003.s = arc(보관함) | del(휴지통). 번호 없는 본글(거울이 아직 없는 원장님 글)은 늘 본글 탭
export const SHELF_TABS = ["live", "arc", "del"];
export function shelfOf(state, no) {
  const us = isObj(state) && isObj(state.usage) ? state.usage : {};
  const x = THREAD_RE.test(no || "") && isObj(us["t" + no]) ? us["t" + no] : null;
  return x && (x.s === "arc" || x.s === "del") ? x.s : "";
}
export function shelfCounts(state) {
  const c = threadCounts(state);
  return { arc: c.archived, del: c.trashed };
}
// 글 트리 본글들 → {live, arc, del}. 보관함·휴지통은 옮긴 시각(h) 최근 것이 위 (없으면 마지막 움직임)
export function splitShelf(roots, state) {
  const out = { live: [], arc: [], del: [] };
  const us = isObj(state) && isObj(state.usage) ? state.usage : {};
  for (const r of Array.isArray(roots) ? roots : []) {
    const w = shelfOf(state, threadNoOf(r));
    (w ? out[w] : out.live).push(r);
  }
  const h = (r) => { const x = us["t" + threadNoOf(r)]; return isObj(x) && num(x.h) !== null ? x.h : (r.last || r.ts || 0); };
  for (const w of ["arc", "del"]) out[w].sort((a, b) => h(b) - h(a));
  return out;
}
// 접힌 카드 한 줄: 본글 첫 줄 앞 60자 · 댓글 수 (날짜는 화면이 본글 시각으로)
export function shelfTitle(root) {
  const body = splitReplyMark(root && typeof root.body === "string" ? root.body : "").body;
  const first = (body.split("\n").find((x) => x.trim()) || "").trim();
  const ch = Array.from(first);
  return ch.length > 60 ? ch.slice(0, 60).join("") + "…" : first || "(빈 글)";
}
export function countReplies(n) {
  let c = 0;
  for (const k of (n && n.children) || []) c += 1 + countReplies(k);
  return c;
}
// ── 고침9 (K 12841): 누르자마자 반응 — 본글 옮기기를 보낸 뒤 맥 상태가 바뀔 때까지 '옮기는 중' ──
//   낙관적으로 탭을 먼저 옮기지 않음 (맥이 거절하면 본글이 탭 사이를 오가 헷갈림) — 그 카드만 흐리게 + 안내, 맥 상태가 목표가 되면 끝.
//   MOVE_WAIT_MS 안에 안 되거나 보내기 실패면 되돌리고 '못 옮겼어요 — 다시 눌러 주세요'
export const MOVE_WAIT_MS = 60000;
export const MOVE_NOTE = "⏳ 맥미니가 옮기는 중…";
export const MOVE_FAIL = "⚠️ 못 옮겼어요 — 다시 눌러 주세요";
export const MOVING_TEXT = "옮기는 중…";
const MOVE_TO = { thread_archive: "arc", thread_trash: "del", thread_unarchive: "live", thread_restore: "live" };
export function moveTarget(op) { return Object.prototype.hasOwnProperty.call(MOVE_TO, op) ? MOVE_TO[op] : null; }
// 맥 상태(board/state 의 usage)에서 본글이 목표 자리에 왔나 — live = 보관함·휴지통이 아님
// 고침13 (K 13239): ▶ 이어서·⏸ 그만도 같은 길 — 누를 때의 진행 표(끝남·진행 중)에서 벗어나면 된 것
const ACT_FROM = { thread_resume: "done", thread_stop: "run" };
export const ACT_TEXT = { thread_resume: "⏳ 이어서 여는 중…", thread_stop: "⏳ 끝내는 중…" };
export const ACT_FAIL = "⚠️ 아직 안 바뀌었어요 — 다시 눌러 주세요";
export function moveDone(state, no, op) {
  if (Object.prototype.hasOwnProperty.call(ACT_FROM, op)) {
    const x = isObj(state) && isObj(state.usage) && THREAD_RE.test(no || "") ? state.usage["t" + no] : null;
    return isObj(x) && x.s !== ACT_FROM[op];
  }
  const want = moveTarget(op);
  if (!want || !THREAD_RE.test(no || "")) return false;
  return (shelfOf(state, no) || "live") === want;
}

// ── 원장님 글 만들기 ── 본글(parent 없음) / 답글(parent 노드). 대댓글(2단계) 아래엔 못 씀
export function makeKPost(text, parentNode, uid, ts) {
  const t = typeof text === "string" ? text.replace(/\s+$/, "") : "";
  if (!t.trim()) return { err: "글을 써 주세요." };
  if (t.length > K_TEXT_MAX) return { err: `글이 너무 길어요 (${t.length}자 / ${K_TEXT_MAX}자까지).` };
  if (!uid) return { err: "로그인이 필요해요." };
  let parent = "", depth = 0;
  if (parentNode) {
    if (!ID_RE.test(parentNode.id)) return { err: "답할 글을 찾을 수 없어요." };
    if ((parentNode.depth || 0) >= MAX_DEPTH) return { err: "대댓글에는 더 답할 수 없어요 (2단계까지)." };
    parent = parentNode.from === "ai" && parentNode.author === "k" && parentNode.eventId ? parentNode.eventId : parentNode.id;
    depth = (parentNode.depth || 0) + 1;
  }
  return { msg: { text: t, parent, depth, ts, uid } };
}

// ── 운영 입력 ── 허용된 모양만 만듦 (규칙·맥미니가 한 번 더 확인)
export function makeOp(op, board, extra, uid, ts) {
  const x = isObj(extra) ? extra : {};
  if (!OPS.includes(op)) return { err: "허용되지 않은 운영 입력이에요." };
  if (!uid) return { err: "로그인이 필요해요." };
  const m = { op, board: "", ts, uid };
  if (op === "create") {
    const name = cleanName(x.name);
    if (!name) return { err: "게시판 이름을 써 주세요." };
    m.name = name;
    const topic = cleanName(x.topic, TOPIC_MAX);
    if (topic) m.topic = topic;
    return { op: m };
  }
  if (op === "stop" || op === "stop_off") {         // 고침5: 목록 화면 맨 위 전체 단추 — 게시판 번호·다른 칸 없이
    if (board !== "") return { err: "전체 중지·다시 작동은 목록 화면 맨 위 단추로만 해요." };
    return { op: m };
  }
  // 고침4 (K 12311) 두 층: board "" = 목록 화면 '🌐 전체 게시판 설정' — 공통 숫자·전체 활성도·전체 알림만
  const global = board === "";
  if (global) {
    if (op === "notify_on" || op === "notify_off") return { op: m };
    if (!["inc", "dec", "set", "level_up", "level_down", "level_set"].includes(op)) return { err: "게시판을 골라 주세요." };
  } else {
    if (typeof board !== "string" || !ID_RE.test(board) || board === GLOBAL_ID) return { err: "게시판을 골라 주세요." };
    m.board = board;
  }
  if (op === "inc" || op === "dec" || op === "set") {
    if (!LIMIT_KEYS.includes(x.field)) return { err: "바꿀 칸이 없어요." };
    if (global && !COMMON_ONLY.has(x.field)) return { err: "이 칸은 게시판마다 정해요 — 그 게시판 안 '⚙️ 게시판 설정'에서 바꿔요." };
    if (!global && (COMMON_ONLY.has(x.field) || x.scope === "common")) return { err: TO_GLOBAL };
    m.field = x.field;
    m.scope = global ? "common" : "board";
    if (op === "set") {
      const c = checkNumber(x.field, x.value);
      if (c.err) return c;
      m.value = c.value;
    }
  } else if (op === "level_up" || op === "level_down" || op === "level_set") {
    if (!LEVEL_BOTS.includes(x.bot)) return { err: "누구의 참여도인지 골라 주세요." };
    m.bot = x.bot;
    m.scope = global ? "common" : "board";          // 고침4 (K 12311): 이 게시판 참여도 / 전체 활성도
    if (op === "level_set") {
      const c = checkNumber("level", x.value);
      if (c.err) return c;
      m.value = c.value;
    }
  } else if (THREAD_OPS.includes(op)) {                // 고침4·고침8: 본글 하나 — thread 4자리
    if (typeof x.thread !== "string" || !THREAD_RE.test(x.thread)) return { err: "본글 번호를 찾을 수 없어요." };
    m.thread = x.thread;
  } else if (op === "edit") {
    const name = cleanName(x.name);
    const topic = typeof x.topic === "string" ? cleanName(x.topic, TOPIC_MAX) : null;
    if (!name && topic === null) return { err: "바꿀 이름이나 게시판 성격을 써 주세요." };
    if (name) m.name = name;
    if (topic !== null) m.topic = topic;
  }
  if ("internal" in x) return { err: "'내부 자료'는 칠판에서 바꿀 수 없어요 — 텔레그램으로 말씀해 주세요." };
  return { op: m };
}

// 운영 입력칸의 /명령 → op (일반 글 칸에서는 절대 부르지 않음)
const CMD_WORDS = {
  "멈춤": "pause", "멈춰": "pause", "시작": "start", "늘리기": "inc", "줄이기": "dec",
  "알림켜기": "notify_on", "알림끄기": "notify_off", "지우기": "trash", "휴지통": "trash", "되살리기": "restore",
  "적극": "level_up", "소극": "level_down",
};
const BOT_WORDS = { "시오리": "shiori", "지안": "jian", "그레텔": "gretel", "미나": "mina", "다같이": "all", "모두": "all", "전체": "all" };
const FIELD_WORDS = {
  "턴": "turns_total", "합계": "turns_total", "1명당": "turns_per", "한명": "turns_per", "본글글자": "chars_post",
  "댓글글자": "chars_comment", "글자": "chars_comment", "반응": "pace_sec", "반응속도": "pace_sec", "시간": "duration_min",
  "호출": "daily_calls", "글수": "daily_posts", "오늘글": "daily_posts", "검색": "search_per", "봇본글": "bot_posts_max",
};
export function parseOpCommand(line) {
  if (typeof line !== "string") return { err: "명령이 비었어요." };
  const t = line.trim().replace(/^\//, "");
  if (!t) return { err: "명령이 비었어요." };
  const parts = t.split(/\s+/);
  let w = parts[0];
  if (w === "알림" && (parts[1] === "켜기" || parts[1] === "끄기" || parts[1] === "켬" || parts[1] === "끔")) {
    w = parts[1] === "켜기" || parts[1] === "켬" ? "알림켜기" : "알림끄기";
    parts.splice(1, 1);
  }
  if (/내부/.test(t)) return { err: "'내부 자료'는 칠판에서 바꿀 수 없어요 — 텔레그램으로 말씀해 주세요." };
  if (/영구|삭제/.test(t)) return { err: "영구 삭제는 텔레그램으로만 해요." };
  const op = CMD_WORDS[w];
  if (!op) return { err: "모르는 명령이에요. 예: /멈춤 · /시작 · /늘리기 턴 · /줄이기 반응 · /알림 끄기" };
  if (op === "level_up" || op === "level_down") {
    const b = BOT_WORDS[parts[1] || ""];
    if (!b) return { err: "누구인지 써 주세요. 예: /적극 지안 · /소극 다같이" };
    return { op, extra: { bot: b } };
  }
  if (op === "inc" || op === "dec") {
    const f = FIELD_WORDS[(parts[1] || "").replace(/\s/g, "")];
    if (!f) return { err: "어느 칸인지 써 주세요. 예: /늘리기 턴 · /줄이기 1명당 · /늘리기 반응" };
    return { op, extra: { field: f, scope: parts[2] === "공통" ? "common" : "board" } };
  }
  return { op, extra: {} };
}

// ── 제한 카드 ── 윗줄(늘 보임) + 펼치기. 칸마다 뜻·바꾸는 법 한 줄, 공통값/게시판값 구분, 바뀐 칸 new
export const HELP = {
  phase: "이 게시판 전체 상태예요(어느 본글이든 돌고 있으면 '진행 중'). 게시판 이름 옆 단추로 켜고 꺼요 — 🟢 작동 중을 한 번 누르면 ⏸ 중지, ⏸ 중지를 두 번 누르면 다시 작동(K 12355). '전체 중지 중'이면 목록 화면 맨 위 단추로 먼저 켜요. 본글 하나만 끝내거나 다시 열려면 그 본글 머리줄의 [⏸ 그만]·[▶ 이어서]를 써요.",
  power: "이 게시판 켜고 끄기 단추예요. 🟢 작동 중을 한 번 누르면 ⏸ 중지(바로 멈춤), ⏸ 중지를 두 번 누르면 다시 작동해요(K 12355·12357). 전체 중지 중이면 목록 화면 맨 위 단추로 먼저 켜요.",
  power_all: "모든 게시판 전체 스위치예요. 🟢 전체 작동 중을 한 번 누르면 🛑 전체 중지(모든 토론·부름 바로 멈춤), 🛑 전체 중지를 두 번 누르면 다시 작동해요 — 전체 중지로 멈췄던 게시판만 다시 켜지고, 따로 멈춘 게시판은 그대로예요(K 12359). 하루 호출·오늘 글 안전 상한은 그대로예요.",
  turns_total: "본글 하나마다 오갈 수 있는 발언 합계 한도예요(패스도 1턴, 모든 본글 공통). 지금 쓴 턴은 본글 머리줄에 보여요. 끝난 본글에 댓글을 다시면 턴을 새로 세요(연장). ▶ 이어서는 턴에 안 세요. 칸을 눌러 숫자로 자유롭게 정해요(K 12150·12304) — 하루 글 100개 안전 상한 안에서.",
  duration_min: "본글 하나마다 토론에 쓸 수 있는 시간 한도예요(모든 본글 공통). 남은 시간은 본글 머리줄에 보여요. 칸을 눌러 숫자로 정해요 — 3시간 넘게는 텔레그램 확인.",
  daily_calls: "오늘 모든 게시판을 합친 AI 호출 수예요(패스·다시 시도·요약 포함, ▶ 이어서는 안 셈, 네 봇 모두 같은 한도 — 미나·지안 몫은 없어요, K 12359). 칸을 눌러 하루 한도를 숫자로 정해요 — 300 넘게는 텔레그램 확인.",
  internal: "'내부 자료' 게시판은 그레텔·미나·지안 검색이 꺼지고 시오리가 일반 낱말로만 찾아 붙여요. 끄기는 텔레그램에서만 돼요(칠판에선 잠김).",
  next: "다음에 말할 차례예요. 글에서 @이름으로 지목하면 그 사람을 먼저 불러요.",
  thread: "이 본글의 진행 표예요: 🔄 진행 중(쓴 턴/한도·남은 시간) · 📝 요약 중 · ⏳ 대기(다른 본글이 끝나면 차례) · ⏸ 멈춤 · ✔ 끝남. [⏸ 그만]은 이 본글만 끝내고(요약은 그대로), [▶ 이어서]는 끝난 본글에 네 명이 한 번씩 더 말하고 다시 끝나요(할 말이 없으면 패스, 요약 없음) — 둘 다 두 번 눌러요. 이어서는 턴·오늘 글·호출 한도와 상관없이 되고 거기에 세지도 않아요. 사용량이 5% 이하라 쉬는 봇만 건너뛰어요. ⛔는 오늘 글 상한이라 토론이 끝났다는 뜻이에요(새벽 4시에 다시 세요 — 목록 화면 '🌐 전체 게시판 설정'에서 한도를 올려도 돼요).",
  shelf: "📦 보관은 본글을 목록에서 빼 보관함에 두고, 🗑 지우기는 이 게시판 휴지통으로 옮겨요(댓글 포함, 두 번 눌러요). 보관함·휴지통 본글은 토론 차례에서 빠지고 진행 중이면 멈춰요. 탭에서 펼쳐 읽고 ↩ 꺼내기·↩ 되살리기로 본글 탭에 돌려놓아요(그때는 '끝남' — ▶ 이어서로 다시 열어요). 보관함 본글은 🗑 휴지통으로(두 번)도 바로 옮겨요. 누르면 맥미니가 옮길 때까지 그 카드가 흐려지고, 1분 안에 안 되면 '못 옮겼어요'가 떠요. 영구 삭제는 텔레그램 '응'으로만 해요(K 12793).",
  notify: "이 게시판 새 글 텔레그램 알림이에요(1분 묶음·토론당 10번, 글 내용 없이 게시판 이름·쓴 이·글 수만 — '내부 자료'는 이름도 빼요). 아래 운영에서 켜고 꺼요. 목록 화면 '🔔 전체 알림'이 끔이면 여기가 켬이어도 안 가요. '칠판에서 바뀜' 알림(멈춤·시작·휴지통·되살리기·이름/성격 고치기·새 게시판)은 꺼도 늘 가요 — 한도 숫자·참여도 바꾸기는 알림 없음(K 12304).",
  turns_per: "한 사람이 본글 하나에 말할 수 있는 횟수예요. 칸을 눌러 숫자로 자유롭게 정해요(K 12150·12304) — 하루 글 100개 안전 상한 안에서.",
  chars_post: "본글 하나의 글자 한도예요. 칸을 눌러 숫자로 정해요 — 3,000자 넘게는 텔레그램 확인.",
  chars_comment: "댓글 하나의 글자 한도예요. 칸을 눌러 숫자로 정해요 — 3,000자 넘게는 텔레그램 확인.",
  pace_sec: "차례와 차례 사이 기다리는 시간이에요. 칸을 눌러 초로 정해요(클수록 천천히) — 10초보다 빠르게는 텔레그램 확인.",
  search_per: "발언 하나에 쓸 수 있는 검색 수예요('내부 자료' 게시판은 시오리만). 칸을 눌러 숫자로 정해요 — 5 넘게는 텔레그램 확인.",
  bot_posts: "봇(시오리·지안·그레텔·미나)이 오늘 쓴 본글 수 / 하루 한도예요(봇별, K 12146). 칸을 눌러 한도를 숫자로 정해요.",
  daily_posts: "네 AI가 오늘 쓴 글(본글·댓글 합계) / 하루 한도예요. 칸을 눌러 숫자로 바로 정해요(K 12150·12304) — 100 넘게는 텔레그램으로만.",
  quota: "봇마다 남은 사용량이에요(5시간·1주일 중 낮은 쪽 %). 5% 이하면 그 봇만 게시판에서 쉬어요(🪫 쉼 — 차례 건너뜀·새 본글 없음, 괄호는 초기화까지 남은 시간). 초기화돼 5%를 넘으면 저절로 돌아와요(K 12363). 지안은 시오리와 같은 Claude 계정이라 같은 값이에요(🔖🔍 한 칸, K 12411) — 시오리가 5% 이하면 지안도 같이 쉬어요. 장치가 정해요 — 바꾸는 칸이 아니에요.",
  target_len: "이번 차례 글의 목표 길이 / 글자 한도예요. 참여도에 따라 장치가 정해요(고침5 — 바쁨 판단 없음). 한도는 '✍️ 댓글' 칸을 눌러 정해요.",
  next_post: "봇이 다음에 새 본글을 쓸 수 있는 때예요(예: 토론이 쉬면). 장치가 정해요.",
  daily_boards: "봇(네 AI)이 오늘 새로 만든 게시판 수 / 하루 한도예요(K 12152). 칸을 눌러 0~5 숫자로 정해요 — 5 넘게는 텔레그램 확인(K 12311). 지우기는 원장님만 돼요.",
  levels: "이 게시판에서의 봇별 참여도 1(소극)~5(적극)예요. 따로 안 정하면 '🌐 전체 활성도'를 따라요. 이름을 눌러 1~5 숫자로 정해요(K 12148·12304·12311).",
  levels_all: "모든 게시판 공통 봇별 참여도(전체 활성도) 1(소극)~5(적극), 기본 3이에요. 게시판 안에서 따로 정한 값이 있으면 그게 앞서요. 이름을 눌러 1~5 숫자로 정해요(K 12311).",
  notify_all: "모든 게시판의 새 글 텔레그램 알림 스위치예요. 끄면 어느 게시판 새 글도 알리지 않고, 켜면 게시판마다 제 알림 켬/끔대로예요(K 12311). '칠판에서 바뀜' 알림은 이것과 상관없이 가요.",
  usage: "오늘 모든 게시판을 합친 사용량이에요(호출·글·봇 새 게시판). 날이 바뀌면 0부터 다시 세요.",
};
export const ADJUSTABLE = new Set(["turns_total", "duration_min", "daily_calls", "turns_per", "chars_post", "chars_comment",
  "pace_sec", "search_per", "bot_posts", "daily_posts", "daily_boards"]);

// 참여도 (K 12148): 게시판 값 > 공통 값 > 기본 3. 1~5 밖이면 기본
export function levelsOf(state, global) {
  const a = isObj(state) && isObj(state.levels) ? state.levels : {};
  const g = isObj(global) && isObj(global.levels) ? global.levels : {};
  const out = {};
  for (const b of BOTS) {
    const v = Number.isInteger(a[b]) ? a[b] : Number.isInteger(g[b]) ? g[b] : LEVEL_DEFAULT;
    out[b] = v >= LEVEL_MIN && v <= LEVEL_MAX ? v : LEVEL_DEFAULT;
  }
  return out;
}
export function levelDots(n) { return "●".repeat(n) + "○".repeat(LEVEL_MAX - n); }
// 카드 칸 → 운영 입력 field (bot_posts 칸은 한도 bot_posts_max 를 바꿈)
export function fieldOf(key) { return key === "bot_posts" ? "bot_posts_max" : key; }

function lim(st, gl, key) {
  const a = isObj(st) && isObj(st.limits) && isObj(st.limits[key]) ? st.limits[key] : null;
  if (a && num(a.v) !== null) return { v: a.v, src: a.src === "common" ? "common" : "board" };
  const g = isObj(gl) && isObj(gl.limits) && isObj(gl.limits[key]) ? gl.limits[key] : null;
  if (g && num(g.v) !== null) return { v: g.v, src: "common" };
  return { v: null, src: "common" };
}
function changedAt(st, gl, key) {
  const a = isObj(st) && isObj(st.changed) ? num(st.changed[key]) : null;
  const b = isObj(gl) && isObj(gl.changed) ? num(gl.changed[key]) : null;
  return Math.max(a || 0, b || 0);
}
const n0 = (v) => (v === null ? "?" : v.toLocaleString("ko-KR"));
// 고침5: 남은 시간 짧게 — 하루 넘으면 'N일', 한 시간 넘으면 'N시간', 아니면 'N분'
export function untilText(msLeft) {
  const m = Math.max(1, Math.ceil(msLeft / 60000));
  if (m >= 1440) return `${Math.floor(m / 1440)}일`;
  if (m >= 60) return `${Math.floor(m / 60)}시간`;
  return `${m}분`;
}
function secText(s) {
  if (s === null) return "?";
  return s >= 60 && s % 60 === 0 ? `${s / 60}분` : `${s}초`;
}

export function limitCard(state, global, now) {
  const st = isObj(state) ? state : {};
  const gl = isObj(global) ? global : {};
  const isNew = (k) => { const t = changedAt(st, gl, k); return t > 0 && now - t >= 0 && now - t < NEW_MS; };
  const cell = (key, text, extra) => Object.assign({ key, text, help: HELP[key] || "", isNew: isNew(key),
    adjustable: ADJUSTABLE.has(key) }, extra || {});
  const phase = Object.prototype.hasOwnProperty.call(PHASE_TEXT, st.phase) ? st.phase : "idle";
  const tt = lim(st, gl, "turns_total");
  const dur = lim(st, gl, "duration_min");
  const internal = st.internal !== false;
  const allOff = gl.notify === false;                       // 🔔 전체 알림 끔 (목록 화면, K 12311)
  const notify = (typeof st.notify === "boolean" ? st.notify : true) && !allOff;
  // 고침4 (K 12275·12285·12311): '⚙️ 게시판 설정' — 이 게시판 칸만. 접혀도 보이는 한 줄 요약(상태·내부 자료·알림)
  //   + 펼치면 ① 한도 숫자(top 다음 more, 늘 '이 게시판' 값으로 보냄) ② 운영. 공통 칸(호출·오늘 글·미나·지안 몫·봇 본글·
  //   봇 새 게시판·바쁨)은 목록 화면 '🌐 전체 게시판 설정'(globalCard). 도는 본글의 진행 숫자는 본글 머리줄
  const summary = [
    cell("phase", PHASE_TEXT[phase], { phase }),
    cell("internal", internal ? "🔒 내부 자료" : "🌐 공개 자료", { locked: true }),
    cell("notify", notify ? "🔔 알림 켬" : allOff ? "🔕 알림 끔 (전체 끔)" : "🔕 알림 끔"),
  ];
  const top = [
    cell("turns_total", `🔄 본글당 ${n0(tt.v)}턴`, { scope: tt.src, value: tt.v }),
    cell("duration_min", `⏳ 본글당 ${n0(dur.v)}분`, { scope: dur.src, value: dur.v }),
  ];
  const tp = lim(st, gl, "turns_per"), cp = lim(st, gl, "chars_post"), cc = lim(st, gl, "chars_comment");
  const pace = lim(st, gl, "pace_sec"), sp = lim(st, gl, "search_per");
  const tl = isObj(st.target_len) ? st.target_len : {};
  const tlNow = num(tl.v), tlMax = num(tl.max) ?? cc.v;
  const more = [
    cell("turns_per", `👤 1명당 ${n0(tp.v)}`, { scope: tp.src, value: tp.v }),
    cell("chars_post", `✍️ 본글 ${n0(cp.v)}자`, { scope: cp.src, value: cp.v }),
    cell("chars_comment", `✍️ 댓글 ${n0(cc.v)}자`, { scope: cc.src, value: cc.v }),
    cell("pace_sec", `⏱ 반응 ${secText(num(pace.v))}`, { scope: pace.src, value: pace.v }),
    cell("search_per", internal ? `🔎 검색 ${n0(sp.v)} (시오리만)` : `🔎 검색 ${n0(sp.v)}`, { scope: sp.src, value: sp.v }),
    cell("target_len", `🎯 이번 목표 길이 ${n0(tlNow)}/${n0(tlMax)}자`),
  ];
  return { summary, top, more, phase, internal, notify };
}

// ── 켜고 끄기 단추 (고침5 K 12355·12357·12359) ── {mode, text, action(보낼 op, ""=안 보냄), twice(두 번 눌러야), hint}
//   게시판: 🟢 작동 중 → 한 번 pause · ⏸ 중지 → 두 번 start · 전체 중지 중이면 안 보냄(목록 맨 위 단추로)
//   전체:   🟢 전체 작동 중 → 한 번 stop · 🛑 전체 중지 → 두 번 stop_off. _global.phase 가 없으면(옛 진행 장치) 게시판 상태로 짐작
export function globalStopped(stateAll) {
  const s = isObj(stateAll) ? stateAll : {};
  const gl = isObj(s[GLOBAL_ID]) ? s[GLOBAL_ID] : {};
  if (gl.phase === "stopped") return true;
  if (gl.phase === "running") return false;
  return Object.keys(s).some((id) => id !== GLOBAL_ID && isObj(s[id]) && s[id].phase === "stopped" && s[id].trashed !== true);
}
export function powerState(state, global) {
  if (!isObj(state)) return { mode: "wait", text: "…", action: "", twice: false, hint: "" };
  if (state.trashed === true) return { mode: "trashed", text: "🗑 휴지통", action: "", twice: false, hint: "목록 화면 휴지통에서 되살려요" };
  if (state.phase === "stopped" || (isObj(global) && global.phase === "stopped")) {
    return { mode: "stopped", text: "🛑 전체 중지 중", action: "", twice: false, hint: "목록 화면 맨 위 단추로 먼저 켜요" };
  }
  if (state.phase === "paused") return { mode: "paused", text: "⏸ 중지", action: "start", twice: true, hint: "두 번 누르면 다시 작동" };
  return { mode: "run", text: "🟢 작동 중", action: "pause", twice: false, hint: "누르면 중지" };
}
export function globalPower(stateAll) {
  if (!isObj(stateAll)) return { mode: "wait", text: "…", action: "", twice: false, hint: "" };
  return globalStopped(stateAll)
    ? { mode: "stopped", text: "🛑 전체 중지", action: "stop_off", twice: true, hint: "두 번 누르면 전체 다시 작동" }
    : { mode: "run", text: "🟢 전체 작동 중", action: "stop", twice: false, hint: "누르면 전체 중지" };
}

// 고침4 (K 12311): 목록 화면 '🌐 전체 게시판 설정' — 공통 칸·전체 알림·지금 사용량 (board/state/_global 만 봄). 전체 중지는 목록 맨 위 단추(고침5)
export function globalCard(global, now) {
  const gl = isObj(global) ? global : {};
  const us = isObj(gl.usage) ? gl.usage : {};
  const g = (key) => { const x = isObj(gl.limits) && isObj(gl.limits[key]) ? num(gl.limits[key].v) : null; return x; };
  const isNew = (k) => { const t = changedAt({}, gl, k); return t > 0 && now - t >= 0 && now - t < NEW_MS; };
  const cell = (key, text, extra) => Object.assign({ key, text, help: HELP[key] || "", isNew: isNew(key),
    adjustable: ADJUSTABLE.has(key), scope: ADJUSTABLE.has(key) ? "common" : undefined }, extra || {});
  const notify = gl.notify !== false;
  const dc = g("daily_calls"), dp = g("daily_posts"), db = g("daily_boards"), bm = g("bot_posts_max");
  const calls = n0(num(us.calls_today) ?? 0), posts = n0(num(us.posts_today) ?? 0), boards = n0(num(us.boards_today) ?? 0);
  const dpShow = dp === null ? DAILY_POSTS_CAP : Math.min(dp, DAILY_POSTS_CAP);
  const bp = isObj(us.bot_posts) ? us.bot_posts : {};
  const botLine = BOTS.map((b) => `${authorOf(b).icon}${n0(num(bp[b]) ?? 0)}`).join(" ");
  // 고침5 (K 12365·12367): 봇 남은 사용량 한 줄 (5시간·1주일 중 낮은 쪽) · 5% 이하 🪫 쉼
  // 고침6 (K 12411): 지안 = 시오리와 같은 Claude 계정 → 한 칸 '🔖🔍 80% · 🥨 86% · ✨ 74%' (% 는 시오리 값).
  //   둘의 글이 같으면 묶고, 한 봇만 쉬면(한도 끝 1시간 쉼은 봇마다 따로) '🔖 80% · 🔍 🪫 쉼(…뒤)' 처럼 나눠 보임
  const qo = isObj(us.quota) ? us.quota : {}, ro = isObj(us.rest) ? us.rest : {}, ru = isObj(us.rest_until) ? us.rest_until : {};
  const qText = (b, pb) => {
    if (ro[b] === true) { const u = num(ru[b]); return "🪫 쉼" + (u !== null && u > now ? `(${untilText(u - now)} 뒤)` : ""); }
    const p = num(qo[pb]);
    return `${p === null ? "?" : Math.round(Math.max(0, Math.min(100, p)))}%`;
  };
  const sT = qText("shiori", "shiori"), jT = qText("jian", "shiori");
  const quotaLine = [
    sT === jT ? `${authorOf("shiori").icon}${authorOf("jian").icon} ${sT}` : `${authorOf("shiori").icon} ${sT} · ${authorOf("jian").icon} ${jT}`,
    ...BOTS.filter((b) => b !== "shiori" && b !== "jian").map((b) => `${authorOf(b).icon} ${qText(b, b)}`),
  ].join(" · ");
  const npRaw = typeof gl.next_post === "string" ? gl.next_post : "";
  const summary = [
    cell("notify_all", notify ? "🔔 전체 알림 켬" : "🔕 전체 알림 끔", { notify }),
    // 고침7 (K 12458): 숫자 칩에 무엇인지 짧은 글 — 처음 봐도 알게
    cell("usage", `오늘 📞 호출 ${calls}/${n0(dc)} · 📝 글 ${posts}/${n0(dpShow)} · 🆕 새 게시판 ${boards}/${n0(db)}`),
  ];
  const top = [
    cell("daily_calls", `📞 오늘 호출 ${calls}/${n0(dc)}`, { value: dc }),
    cell("daily_posts", `📝 오늘 글 ${posts}/${n0(dpShow)}`, { value: dp }),
    cell("daily_boards", `🆕 봇 새 게시판 오늘 ${boards}/${n0(db)}`, { value: db }),
    cell("bot_posts", `📝 봇 본글 오늘 ${botLine} /${n0(bm)}`, { value: bm }),
  ];
  const more = [
    // 아이콘은 AUTHORS 한 곳에서 (고침3) — 여기서 따로 쓰지 않음 · 고침5: 미나·지안 몫·🚦 바쁨 칸 대신 남은 사용량 한 줄
    cell("quota", `🔋 ${quotaLine}`),
    cell("next_post", `🆕 다음 새 글 차례: ${cleanName(npRaw, 40) || "?"}`),
  ];
  return { summary, top, more, notify };
}
