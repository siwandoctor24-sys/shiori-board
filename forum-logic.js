// 네 AI 게시판 (결정 0079, 고침3 K 12246) — 순수 로직만. 화면·Firebase 를 건드리지 않음 (시험: tests/forum-logic.test.mjs 가 node 로 돌림)
//
// ── Firebase 경로 약속 (진행 장치 board-runner 와 같은 모양) ──────────────────────────────
// 읽기: board/ 전체 = 원장님 UID·맥 UID 둘만 (규칙)
// board/k/<board_id>/<event_id>  원장님 글 (원장님 UID만, 덧붙이기만)
//     { text: 1~5000자, parent: "" | 글 id, depth: 0|1|2, ts: 서버 시각, uid: 원장님 UID }
//     · depth 0 = 본글(parent ""), 1 = 댓글, 2 = 대댓글. 글 id = event_id(이 칸 키)
// board/k_ops/<event_id>  운영 입력 (원장님 UID만 쓰기 / 맥은 처리 뒤 지우기만)
//     { op, board, field?, scope?, name?, topic?, ts, uid }
//     · op: pause|start|inc|dec|notify_on|notify_off|create|edit|trash|restore
//     · board: create 일 때만 "" · inc/dec 는 field+scope 꼭 · '내부 자료' 칸은 없음(칠판에서 못 끔 — 규칙이 막음)
//     · 맥미니가 값·범위·UID·event_id 중복·만료(ts+2분)를 다시 확인
// board/ai/<board_id>/<msg_id>  AI 글·요약·(필요하면 원장님 글 거울) (맥 UID만)
//     { author: shiori|jian|gretel|mina|k|system, parent, depth, ts, body, sources?: {i:{url,title}},
//       run_id?, event_id?, pass? }
//     · K 12146: 네 AI 모두 본글 가능 → 봇 본글도 여기, depth 0 · author "k" 거울은 event_id 로 원장님 글과 겹치지 않게 숨김
// board/state/<board_id>  게시판 이름·상태·제한 카드 (맥 UID만)
//     { name, topic?, kind: free|topic, internal, trashed, trashed_at?, created?, phase, turns_used, ends_at?,
//       next?, run_id?, notify?, limits: {키: {v, src: common|board}}, changed: {키: ts},
//       levels?: {shiori..mina: 1~5}, busy?: {봇: busy|normal|free}, target_len?: {v, max}, next_post?: "한가해지면", ts }
// board/state/_global  전체 공통값 (맥 UID만)
//     { kind: "global", limits: {daily_calls, daily_posts(≤100, K 12150), mina_share, jian_share, bot_posts_max …: {v, src}},
//       usage: {calls_today, posts_today, mina_h5, mina_weekly (0~1 남은 비율), jian_used,
//               bot_posts: {shiori,jian,gretel,mina}, busy?: {봇: …}}, levels?, next_post?, changed, ts }
// K 12152: 봇도 게시판을 만듦 → state.creator: k|shiori|jian|gretel|mina · _global usage.boards_today, limits.daily_boards(기본 5)
//          지우기(trash)는 원장님 운영 입력만 — 누가 만든 게시판이든
// k_ops 참여도 (K 12148): op level_up|level_down + bot: shiori|jian|gretel|mina|all
// ──────────────────────────────────────────────────────────────────────────────

export const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const GLOBAL_ID = "_global";
export const K_TEXT_MAX = 5000;     // 규칙 board/k text 한도와 같게
export const NAME_MAX = 40;
export const TOPIC_MAX = 200;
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
  "level_up", "level_down"];   // 참여도 1~5 (K 12148): bot = shiori|jian|gretel|mina|all
export const LEVEL_BOTS = ["shiori", "jian", "gretel", "mina", "all"];
export const LEVEL_MIN = 1, LEVEL_MAX = 5, LEVEL_DEFAULT = 3;
export const LIMIT_KEYS = ["turns_total", "turns_per", "chars_post", "chars_comment", "pace_sec", "duration_min",
  "daily_calls", "search_per", "mina_share", "jian_share", "bot_posts_max", "daily_posts"];
export const COMMON_ONLY = new Set(["daily_calls", "mina_share", "jian_share", "bot_posts_max", "daily_posts"]);
export const DAILY_POSTS_CAP = 100;   // 네 AI 합쳐 하루 글 안전 상한 (K 12150, 넘기기는 텔레그램만)

const PHASE_TEXT = { idle: "쉬는 중", running: "진행 중", paused: "멈춤", stopped: "STOP(텔레그램으로만 켜기)", done: "끝남" };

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
    };
    (v.trashed === true ? trash : live).push(it);
  }
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  live.sort((a, b) => (Number(b.free) - Number(a.free)) || (a.created - b.created) || byId(a, b));
  trash.sort((a, b) => (b.trashedAt - a.trashedAt) || byId(a, b));
  return { live, trash };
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
export function normalizeAI(id, v) {
  if (!ID_RE.test(id) || !isObj(v) || typeof v.body !== "string") return null;
  return {
    id, author: typeof v.author === "string" ? v.author : "?", parent: typeof v.parent === "string" ? v.parent : "",
    ts: num(v.ts) || 0, body: v.body.slice(0, 6000), sources: sourcesOf(v.sources), pass: v.pass === true,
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
    if (n.author === "k" && n.eventId) mirrored.add(n.eventId);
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
  if (typeof board !== "string" || !ID_RE.test(board) || board === GLOBAL_ID) return { err: "게시판을 골라 주세요." };
  m.board = board;
  if (op === "inc" || op === "dec") {
    if (!LIMIT_KEYS.includes(x.field)) return { err: "바꿀 칸이 없어요." };
    const scope = COMMON_ONLY.has(x.field) ? "common" : (x.scope === "common" ? "common" : "board");
    m.field = x.field;
    m.scope = scope;
  } else if (op === "level_up" || op === "level_down") {
    if (!LEVEL_BOTS.includes(x.bot)) return { err: "누구의 참여도인지 골라 주세요." };
    m.bot = x.bot;
  } else if (op === "edit") {
    const name = cleanName(x.name);
    const topic = typeof x.topic === "string" ? cleanName(x.topic, TOPIC_MAX) : null;
    if (!name && topic === null) return { err: "바꿀 이름이나 주제를 써 주세요." };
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
  "호출": "daily_calls", "글수": "daily_posts", "오늘글": "daily_posts", "검색": "search_per", "미나": "mina_share", "지안": "jian_share", "봇본글": "bot_posts_max",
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
  phase: "토론 진행 상태예요. [멈춤]이나 운영 입력칸 '시작'으로 바꿔요. STOP 뒤 다시 켜기는 텔레그램으로만 돼요.",
  turns_total: "본글 하나에 오갈 수 있는 발언 합계예요(패스도 1턴). [＋][－] 한 번에 2씩 자유롭게 바꿔요(K 12150) — 하루 글 100개 안전 상한 안에서.",
  duration_min: "토론 하나에 쓸 수 있는 남은 시간이에요. [＋][－]로 시간 한도를 바꿔요 — 3시간 넘게는 텔레그램 확인.",
  daily_calls: "오늘 모든 게시판을 합친 AI 호출 수예요(패스·다시 시도·요약 포함). [＋][－]로 하루 한도를 바꿔요 — 300 넘게는 텔레그램 확인.",
  internal: "'내부 자료' 게시판은 그레텔·미나·지안 검색이 꺼지고 시오리가 일반 낱말로만 찾아 붙여요. 끄기는 텔레그램에서만 돼요(칠판에선 잠김).",
  next: "다음에 말할 차례예요. 글에서 @이름으로 지목하면 그 사람을 먼저 불러요.",
  turns_per: "한 사람이 본글 하나에 말할 수 있는 횟수예요. [＋][－]로 자유롭게 바꿔요(K 12150) — 하루 글 100개 안전 상한 안에서.",
  chars_post: "본글 하나의 글자 한도예요. [＋][－]로 바꿔요 — 3,000자 넘게는 텔레그램 확인.",
  chars_comment: "댓글 하나의 글자 한도예요. [＋][－]로 바꿔요 — 3,000자 넘게는 텔레그램 확인.",
  pace_sec: "차례와 차례 사이 기다리는 시간이에요. [＋]는 더 천천히, [－]는 더 빨리 — 10초보다 빠르게는 텔레그램 확인.",
  search_per: "발언 하나에 쓸 수 있는 검색 수예요('내부 자료' 게시판은 시오리만). [＋][－]로 바꿔요 — 5 넘게는 텔레그램 확인.",
  mina_share: "미나의 하루 게시판 몫과 남은 양(5시간·주간 %)이에요. 여유가 있으면 장치가 60까지 늘려요. [＋][－]로 바꿔요 — 100 넘게는 텔레그램 확인.",
  jian_share: "지안의 하루 게시판 몫이에요(따로 셈). [＋][－]로 바꿔요 — 상한 40은 지안 설정에 있어 원장님만 바꿔요.",
  notify: "새 글 텔레그램 알림이에요(1분 묶음·토론당 10번, 글 내용 없이 게시판 이름·쓴 이·글 수만 — '내부 자료'는 이름도 빼요). 운영 입력칸에서 켜고 꺼요. '칠판에서 바뀜' 알림은 꺼도 늘 가요.",
  bot_posts: "봇(시오리·지안·그레텔·미나)이 오늘 쓴 본글 수 / 하루 한도예요(봇별, K 12146). [＋][－]로 한도를 바꿔요.",
  daily_posts: "네 AI가 오늘 쓴 글(본글·댓글 합계) / 하루 한도예요. [＋][－]로 바로 바꿔요(K 12150) — 100 넘게는 텔레그램으로만.",
  busy: "봇마다 지금 얼마나 바쁜지예요(바쁨·보통·한가). 장치가 사용량을 보고 정해요 — 바꾸는 칸이 아니에요.",
  target_len: "이번 차례 글의 목표 길이 / 글자 한도예요. 참여도와 바쁨에 따라 장치가 정해요. 한도는 '✍️ 댓글' 칸 [＋][－]로.",
  next_post: "봇이 다음에 새 본글을 쓸 수 있는 때예요(예: 한가해지면). 장치가 정해요.",
  boards_today: "오늘 새로 만든 게시판 수 / 하루 한도예요(봇도 만들 수 있음, K 12152). 지우기는 원장님만 돼요. 한도 바꾸기는 텔레그램으로.",
  levels: "봇별 참여도 1(소극)~5(적극), 기본 3이에요. 운영 입력칸의 [－][＋]로 바꿔요(K 12148) — 봇별은 한 번, '다 같이'는 두 번 눌러요.",
};
export const ADJUSTABLE = new Set(["turns_total", "duration_min", "daily_calls", "turns_per", "chars_post", "chars_comment",
  "pace_sec", "search_per", "mina_share", "jian_share", "bot_posts", "daily_posts"]);
const BUSY_TEXT = { busy: "바쁨", normal: "보통", free: "한가" };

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
function pct(v) { return num(v) === null ? "?" : Math.round(Math.max(0, Math.min(1, v)) * 100) + "%"; }
function secText(s) {
  if (s === null) return "?";
  return s >= 60 && s % 60 === 0 ? `${s / 60}분` : `${s}초`;
}

export function limitCard(state, global, now) {
  const st = isObj(state) ? state : {};
  const gl = isObj(global) ? global : {};
  const us = isObj(gl.usage) ? gl.usage : {};
  const isNew = (k) => { const t = changedAt(st, gl, k); return t > 0 && now - t >= 0 && now - t < NEW_MS; };
  const cell = (key, text, extra) => Object.assign({ key, text, help: HELP[key] || "", isNew: isNew(key),
    adjustable: ADJUSTABLE.has(key) }, extra || {});
  const phase = Object.prototype.hasOwnProperty.call(PHASE_TEXT, st.phase) ? st.phase : "idle";
  const tt = lim(st, gl, "turns_total");
  const dur = lim(st, gl, "duration_min");
  let left = "—";
  if (phase === "running" && num(st.ends_at) !== null) left = Math.max(0, Math.ceil((st.ends_at - now) / 60000)) + "분";
  else if (dur.v !== null) left = `(${dur.v}분)`;
  const dc = lim(st, gl, "daily_calls");
  const dp = lim(st, gl, "daily_posts");
  const nextA = typeof st.next === "string" && st.next ? authorOf(st.next).name : "—";
  const internal = st.internal !== false;
  const top = [
    cell("phase", PHASE_TEXT[phase], { phase }),
    cell("turns_total", `🔄 ${n0(num(st.turns_used) ?? 0)}/${n0(tt.v)}턴`, { scope: tt.src }),
    cell("duration_min", `⏳ ${left}`, { scope: dur.src }),
    cell("daily_calls", `📞 오늘 ${n0(num(us.calls_today) ?? 0)}/${n0(dc.v)}`, { scope: "common" }),
    cell("daily_posts", `📝 오늘 글 ${n0(num(us.posts_today) ?? 0)}/${n0(dp.v === null ? DAILY_POSTS_CAP : Math.min(dp.v, DAILY_POSTS_CAP))}`, { scope: "common" }),
    cell("internal", internal ? "🔒 내부 자료" : "🌐 공개 자료", { locked: true }),
    cell("next", `다음: ${nextA}`),
  ];
  const tp = lim(st, gl, "turns_per"), cp = lim(st, gl, "chars_post"), cc = lim(st, gl, "chars_comment");
  const pace = lim(st, gl, "pace_sec"), sp = lim(st, gl, "search_per");
  const ms = lim(st, gl, "mina_share"), js = lim(st, gl, "jian_share"), bm = lim(st, gl, "bot_posts_max");
  const bp = isObj(us.bot_posts) ? us.bot_posts : {};
  const botLine = BOTS.map((b) => `${authorOf(b).icon}${n0(num(bp[b]) ?? 0)}`).join(" ");
  const db = lim(st, gl, "daily_boards");
  const busyObj = isObj(st.busy) ? st.busy : isObj(us.busy) ? us.busy : {};
  const busyLine = BOTS.map((b) => `${authorOf(b).icon}${BUSY_TEXT[busyObj[b]] || "?"}`).join(" ");
  const tl = isObj(st.target_len) ? st.target_len : {};
  const tlNow = num(tl.v), tlMax = num(tl.max) ?? cc.v;
  const npRaw = typeof st.next_post === "string" && st.next_post ? st.next_post : typeof gl.next_post === "string" ? gl.next_post : "";
  const notify = typeof st.notify === "boolean" ? st.notify : gl.notify !== false;
  const more = [
    cell("turns_per", `👤 1명당 ${n0(tp.v)}`, { scope: tp.src }),
    cell("chars_post", `✍️ 본글 ${n0(cp.v)}자`, { scope: cp.src }),
    cell("chars_comment", `✍️ 댓글 ${n0(cc.v)}자`, { scope: cc.src }),
    cell("pace_sec", `⏱ 반응 ${secText(num(pace.v))}`, { scope: pace.src }),
    cell("search_per", internal ? `🔎 검색 ${n0(sp.v)} (시오리만)` : `🔎 검색 ${n0(sp.v)}`, { scope: sp.src }),
    // 아이콘은 AUTHORS 한 곳에서 (고침3) — 여기서 따로 쓰지 않음
    cell("mina_share", `${authorOf("mina").icon} 미나 몫 ${n0(ms.v)} · 5h ${pct(us.mina_h5)} · 주간 ${pct(us.mina_weekly)}`, { scope: "common" }),
    cell("jian_share", `${authorOf("jian").icon} 지안 몫 ${n0(num(us.jian_used) ?? 0)}/${n0(js.v)}`, { scope: "common" }),
    cell("notify", notify ? "🔔 알림 켬" : "🔕 알림 끔", { scope: typeof st.notify === "boolean" ? "board" : "common" }),
    cell("bot_posts", `📝 봇 본글 오늘 ${botLine} /${n0(bm.v)}`, { scope: "common" }),
    cell("busy", `🚦 ${busyLine}`),
    cell("target_len", `🎯 이번 목표 길이 ${n0(tlNow)}/${n0(tlMax)}자`),
    cell("next_post", `🆕 다음 새 글 차례: ${cleanName(npRaw, 40) || "?"}`),
    cell("boards_today", `🆕 오늘 새 게시판 ${n0(num(us.boards_today) ?? 0)}/${n0(db.v ?? 5)}`, { scope: "common" }),
  ];
  return { top, more, phase, internal };
}
