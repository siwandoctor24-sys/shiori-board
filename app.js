// 栞(Shiori) board — 1차 (로그인 + 대화칸 + 읽기 칠판)
// 안전 약속: 화면에 글을 넣을 때는 textContent 만 쓴다. 칠판 내용은 칸막이 창(iframe sandbox)의 srcdoc 로만 넣는다.
// Firebase JS SDK 버전: 조사 파일 기준 13.4.0 (공식 문서 예시 버전, 2026-12-08 조사). 실제 최신 판은 확인 필요.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getDatabase, ref, onValue, push, serverTimestamp, query, limitToLast, limitToFirst, get, update,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { firebaseConfig } from "./config.js";
import { createForum } from "./forum.js?v=20261223-2";   // 네 AI 게시판 (결정 0079) — 칠판과 따로

// ---- 정해 둔 값 ----
const BOARD_NAME = /^[A-Za-z0-9_-]{1,40}$/;   // database.rules.json 과 같은 모양
const MAX_TEXT = 20000;                       // 규칙의 글 길이 한도와 같게
const CHAT_LIMIT = 200;                       // 방마다 최근 몇 개만 받기(사용량 아끼기)
const STALE_MS = 15 * 60 * 1000;              // 상태 신호가 이보다 오래되면 '오래된 신호'로 표시

const STATUS_TEXT = {
  idle: "시오리 쉬는 중",
  thinking: "시오리 생각 중…",
  busy: "시오리 다른 일 중 — 곧 답해요",
  off: "시오리 연결 꺼짐 — 급하면 텔레그램으로",
};

// ---- 화면 요소 ----
const $ = (id) => document.getElementById(id);
const views = ["notice-view", "login-view", "denied-view", "home-view", "list-view", "room-view", "forum-list-view", "forum-board-view"];
const COARSE = window.matchMedia("(pointer: coarse)");   // 손가락 화면(폰·태블릿) (K 6721·6724)
function show(viewId) {
  for (const v of views) $(v).hidden = (v !== viewId);
  document.body.classList.toggle("in-room", viewId === "room-view");
  placeStatus();
}
// 폰에서 방 안이면 위 막대를 숨기므로 상태 표시를 칠판 머리줄로 옮김 (머리줄 한 줄)
function placeStatus() {
  const el = $("status");
  const inRoom = document.body.classList.contains("in-room");
  if (COARSE.matches && inRoom) {
    const head = document.querySelector(".board-pane .pane-head");
    if (el.parentElement !== head) head.appendChild(el);
  } else if (el.parentElement !== document.querySelector(".topbar")) {
    $("logout").before(el);
  }
}
COARSE.addEventListener("change", placeStatus);
if (COARSE.matches) $("chat-input").placeholder = "시오리에게";
function notice(text) {
  $("notice-text").textContent = text;
  show("notice-view");
}

// ---- 1) 남의 사이트가 감싸 띄우면 멈춤 (meta CSP 로는 frame-ancestors 를 못 넣어서) ----
let framed = true;
try { framed = window.top !== window.self; } catch (_) { framed = true; }
if (framed) {
  notice("이 칠판은 다른 사이트 안에서 열 수 없어요. 주소창에 직접 주소를 넣어 열어 주세요.");
  throw new Error("framed");
}

// ---- 2) 설정값이 아직 자리표시자면 멈춤 ----
if (String(firebaseConfig.apiKey).startsWith("FILL_") || String(firebaseConfig.projectId) === "PROJECT_ID") {
  notice("아직 설정값(config.js)이 채워지지 않았어요.");
  throw new Error("config placeholder");
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });
// 게시판 화면은 function 선언(show·isDenied·onReadError)과 viewUnsubs 를 함께 씀 — 칠판 동작은 그대로
const forum = createForum({
  db, $, show, isDenied,
  getUser: () => currentUser,
  addUnsub: (u) => { viewUnsubs.push(u); },
  onReadError: (e) => onReadError(e),
});

let currentUser = null;
let statusUnsub = null;
let viewUnsubs = [];   // 지금 화면(목록·방)에서 듣는 것들

function stopView() {
  for (const u of viewUnsubs) { try { u(); } catch (_) { /* 무시 */ } }
  viewUnsubs = [];
}
function stopAll() {
  stopView();
  if (statusUnsub) { try { statusUnsub(); } catch (_) { /* 무시 */ } statusUnsub = null; }
}

function isDenied(err) {
  const code = String((err && err.code) || "").toLowerCase();
  const msg = String((err && err.message) || "").toLowerCase();
  return code.includes("permission") || msg.includes("permission");
}
function onReadError(err) {
  if (isDenied(err)) {
    stopAll();
    show("denied-view");
  } else {
    notice("데이터를 읽지 못했어요. 잠시 뒤 새로고침해 주세요.");
  }
}

function fmtTime(ts) {
  if (typeof ts !== "number") return "";
  return new Date(ts).toLocaleString("ko-KR", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

// 목록용 짧은 시각 (K 7383): 연도 포함·칸 적게 — 26.12.10 12:53 (24시간)
function shortTime(ts, withClock = true) {
  if (typeof ts !== "number" || !ts) return "";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  const day = `${p(d.getFullYear() % 100)}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
  return withClock ? `${day} ${p(d.getHours())}:${p(d.getMinutes())}` : day;
}

// ---- 로그인 ----
// 팝업 차단을 피하려고 클릭 처리 안에서 다른 await 없이 바로 부른다.
$("login").addEventListener("click", () => {
  $("login-error").hidden = true;
  signInWithPopup(auth, provider).catch((err) => {
    const code = String((err && err.code) || "");
    let text = "로그인하지 못했어요. 다시 눌러 주세요.";
    if (code.includes("popup-blocked")) text = "팝업이 막혔어요. 이 주소의 팝업을 허용한 뒤 다시 눌러 주세요.";
    else if (code.includes("popup-closed") || code.includes("cancelled-popup")) text = "로그인 창이 닫혔어요.";
    else if (code.includes("unauthorized-domain")) text = "이 주소가 Firebase 승인 도메인에 없어요.";
    $("login-error").textContent = text;
    $("login-error").hidden = false;
  });
});

$("logout").addEventListener("click", () => {
  stopAll();
  signOut(auth).catch(() => { /* 화면은 onAuthStateChanged 가 바꿈 */ });
});

onAuthStateChanged(auth, (user) => {
  currentUser = user;
  stopAll();
  const on = Boolean(user);
  $("logout").hidden = !on;
  $("status").hidden = !on;
  if (!on) {
    show("login-view");
    return;
  }
  watchStatus();
  route();
});

window.addEventListener("hashchange", () => { if (currentUser) route(); });

// ---- 시오리 상태 ----
function watchStatus() {
  const el = $("status");
  statusUnsub = onValue(ref(db, "shiori/status"), (snap) => {
    const v = snap.val() || {};
    const state = Object.prototype.hasOwnProperty.call(STATUS_TEXT, v.state) ? v.state : "unknown";
    let text = state === "unknown" ? "시오리 상태 모름" : STATUS_TEXT[state];
    if (typeof v.ts === "number" && state !== "off" && Date.now() - v.ts > STALE_MS) {
      // 쉬는 중은 오래돼도 이상한 게 아님 → 몇 분 전 신호인지만. 생각 중·다른 일 중이 오래되면 멈춘 것일 수 있어 경고 (K 6721)
      if (state === "idle") {
        const min = Math.round((Date.now() - v.ts) / 60000);
        text += min < 120 ? ` (${min}분 전)` : ` (${Math.round(min / 60)}시간 전)`;
      } else {
        text += " (오래된 신호)";
      }
    }
    el.dataset.state = state;
    el.textContent = text;
  }, onReadError);
}

// ---- 주소 따라 화면 (K 12138) ----
// #/ = 고르기 [📖 칠판] [💬 게시판] · #/c = 칠판 목록 · #/b/이름 = 칠판 방 · #/f = 게시판 목록 · #/f/번호 = 게시판
function route() {
  stopView();
  const h = location.hash;
  const m = h.match(/^#\/b\/([^/?#]+)$/);
  if (m) {
    let name = "";
    try { name = decodeURIComponent(m[1]); } catch (_) { name = ""; }
    if (BOARD_NAME.test(name)) { openRoom(name); return; }
    openList();
    return;
  }
  if (h === "#/c") { openList(); return; }
  if (forum.route(h)) return;
  show("home-view");
}

// ---- 칠판 목록 ----
// Firebase push 키 앞 8글자 = 만든 시각(밀리초). 원장님 첫 글 키로 '만든 날'을 안다 (K 6651)
// (비밀값 검사의 '긴 덩어리'에 안 걸리게 나눠 씀)
const PUSH_CHARS = "-0123456789" + "ABCDEFGHIJKLMNOPQRSTUVWXYZ" + "_" + "abcdefghijklmnopqrstuvwxyz";
function pushKeyTime(k) {
  if (typeof k !== "string" || k.length < 8) return null;
  let t = 0;
  for (let i = 0; i < 8; i++) {
    const n = PUSH_CHARS.indexOf(k[i]);
    if (n < 0) return null;
    t = t * 64 + n;
  }
  return t;
}
async function lastTs(path) {
  const s = await get(query(ref(db, path), limitToLast(1)));
  let t = 0;
  s.forEach((c) => { const v = c.val(); if (v && typeof v.ts === "number") t = v.ts; });
  return t;
}
// 만든 날 = 원장님 첫 글 시각 / 최근 = 원장님 글·시오리 답·칠판 내용·제목 중 가장 늦은 시각
async function boardTimes(key, titleTs) {
  let created = null;
  let updated = typeof titleTs === "number" ? titleTs : 0;
  try {
    const first = await get(query(ref(db, `k_msgs/${key}`), limitToFirst(1)));
    first.forEach((c) => { created = pushKeyTime(c.key); });
  } catch (_) { /* 읽기 실패 → 빈칸 */ }
  // 시오리가 만든 칠판(원장님 글 없음)은 시오리 첫 답, 그것도 없으면 목록 칸을 만든 시각 (K 6872)
  if (created === null) {
    try {
      const r = await get(query(ref(db, `shiori/rooms/${key}/replies`), limitToFirst(1)));
      r.forEach((c) => { created = pushKeyTime(c.key); });
    } catch (_) { /* 무시 */ }
  }
  if (created === null && typeof titleTs === "number" && titleTs > 0) created = titleTs;
  for (const p of [`k_msgs/${key}`, `shiori/rooms/${key}/replies`]) {
    try { updated = Math.max(updated, await lastTs(p)); } catch (_) { /* 무시 */ }
  }
  try {
    const c = await get(ref(db, `shiori/rooms/${key}/content/ts`));
    if (typeof c.val() === "number") updated = Math.max(updated, c.val());
  } catch (_) { /* 무시 */ }
  return { created, updated: updated || null };
}

// ---- 목록 로직 (순수 함수 — 화면·Firebase 안 건드림. 시험 t/list-test 가 이 구역만 떼어 돌림) ----
// 원장님 칸 k_boards/{board} = {name?, pinned?, trashed?, ts} (K 7347·7352): 이름·고정·휴지통은 원장님 계정만 씀.
// 보이는 이름 = 원장님이 붙인 이름 > 시오리 목록 제목 > 속 이름. 휴지통 = 목록에서 숨김(데이터는 그대로).
const NAME_MAX = 40;                          // 새 칠판 이름 한도와 같게 (규칙 k_boards name 40자)
function cleanName(s) {
  if (typeof s !== "string") return "";
  const t = s.normalize("NFC").replace(/\p{Cf}/gu, "").replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ").trim();
  let out = "";
  for (const ch of t) {                       // 글자 중간(이모지 반쪽)에서 자르지 않게
    if (out.length + ch.length > NAME_MAX) break;
    out += ch;
  }
  return out.trim();
}
function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function buildBoardList(boards, meta, keyRe) {
  const b = isObj(boards) ? boards : {};
  const m = isObj(meta) ? meta : {};
  const live = [], trash = [];
  for (const key of new Set([...Object.keys(b), ...Object.keys(m)])) {
    if (!keyRe.test(key)) continue;
    const bv = isObj(b[key]) ? b[key] : null;
    const mv = isObj(m[key]) ? m[key] : {};
    const sTitle = bv && typeof bv.title === "string" ? bv.title : "";
    const it = {
      key,
      name: cleanName(mv.name) || sTitle || key,
      ts: bv && typeof bv.ts === "number" ? bv.ts : (typeof mv.ts === "number" ? mv.ts : 0),
      pinned: mv.pinned === true,
      trashed: typeof mv.trashed === "number" ? mv.trashed : null,
    };
    (it.trashed !== null ? trash : live).push(it);
  }
  const byKey = (x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0);
  // 고정이 위, 고정끼리·일반끼리는 예전처럼 목록 시각(ts) 새것부터 (K 7347)
  live.sort((x, y) => (Number(y.pinned) - Number(x.pinned)) || (y.ts - x.ts) || byKey(x, y));
  trash.sort((x, y) => (y.trashed - x.trashed) || byKey(x, y));
  return { live, trash };
}
// 영구 삭제 확인: 칠판 이름을 똑같이 쳐야 함 (앞뒤 빈칸·겹 빈칸은 봐줌)
function nameMatches(typed, name) {
  const a = cleanName(typed);
  return a.length > 0 && a === cleanName(name);
}
// 영구 삭제 때 한 번에(원자적으로) 지우는 곳 — 이 칠판의 데이터 전부 (rules: 휴지통에 있는 칠판만 원장님이 지울 수 있음)
function purgePaths(key, keyRe) {
  if (!keyRe.test(key)) return null;
  return {
    [`k_msgs/${key}`]: null,               // 원장님 글
    [`k_imgs/${key}`]: null,               // 원장님 그림 (펜 그림판 v2)
    [`shiori/rooms/${key}`]: null,         // 시오리 답(replies)·칠판 내용(content)
    [`shiori/boards/${key}`]: null,        // 목록 칸(제목·시각)
    [`k_boards/${key}`]: null,             // 이름·고정·휴지통 표시
  };
}
// ---- 목록 로직 끝 ----

// ---- 그림판 로직 (순수 함수 — 화면·Firebase 안 건드림. 시험 t/pad-cases.mjs.txt 가 이 구역만 떼어 돌림, K 7637) ----
const IMG_PREFIX = "data:image/png;base64,";  // 규칙 img beginsWith·듣는 장치와 같게
const MAX_IMG = 300000;                       // data URL 전체 글자 수 (규칙 img 길이 한도와 같게)
const IMG_SIDES = [1200, 900, 700, 500];      // 보낼 그림 긴 변 — 한도를 넘으면 차례로 줄여 다시
const PAD_EMPTY_TEXT = "🎨 그림";             // 그림만 보낼 때 글 칸 (규칙: 글은 1자 이상)
// 긴 변이 maxSide 를 넘으면 비율 그대로 줄임 (키우지는 않음)
function fitSize(w, h, maxSide) {
  const W = Math.max(1, Math.round(Number(w) || 0));
  const H = Math.max(1, Math.round(Number(h) || 0));
  const s = Math.min(1, maxSide / Math.max(W, H));
  return { w: Math.max(1, Math.round(W * s)), h: Math.max(1, Math.round(H * s)) };
}
function imgOk(s) {
  return typeof s === "string" && s.startsWith(IMG_PREFIX) && s.length > IMG_PREFIX.length && s.length <= MAX_IMG;
}
// 큰 것부터 만들어 보고 한도 안에 드는 첫 판을 고름 (encode(side) → data URL). 다 넘치면 null
function pickFirstFit(sides, encode) {
  for (const side of sides) {
    const url = encode(side);
    if (imgOk(url)) return { url, side };
  }
  return null;
}
// 손바닥 거르기: 펜(pen)이 한 번 들어오면 그 뒤 손가락(touch)은 무시. 그림판을 열 때마다 새로 만듦
function makePenFilter() {
  let penSeen = false;
  return {
    accept(type) {
      if (type === "pen") { penSeen = true; return true; }
      if (type === "touch") return !penSeen;
      return true;                            // 마우스 등
    },
    penSeen: () => penSeen,
  };
}
// 선 굵기: 펜은 필압(0~1)으로, 손가락·마우스는 그대로
function strokeWidth(type, pressure, base) {
  if (type === "pen" && typeof pressure === "number" && pressure > 0) {
    return Math.max(base * 0.3, Math.min(base * 2, base * (0.3 + 1.7 * pressure)));
  }
  return base;
}
// 그린 것 목록: 줄 {color, erase, pts:[[x,y,굵기]…]} 과 전체 지우기 표시 {clear:true}. 되돌리기 = 맨 끝 하나 빼기
// (전체 지우기도 되돌릴 수 있음). 보이는 줄 = 마지막 전체 지우기 뒤의 줄들
function visibleStrokes(items) {
  let start = 0;
  for (let i = 0; i < items.length; i++) if (items[i] && items[i].clear) start = i + 1;
  return items.slice(start).filter((s) => s && !s.clear);
}
function undoItems(items) { return items.slice(0, -1); }
function hasInk(items) { return visibleStrokes(items).length > 0; }
// 종이(v3, 지안 2): 첫 줄을 그을 때(또는 빈 그림판을 열 때)의 캔버스 크기 W×H 를 '종이'로 정해 두고, 줄은 종이 좌표로 저장.
// 자판이 올라오거나 폰을 돌려 캔버스가 바뀌면 종이를 비율 그대로 줄이거나 키워 가운데 맞춰 보여 줌 → 잘리거나 어긋나지 않음.
// 보낼 때도 종이 W×H 그대로 내보냄
function fitPaper(cw, ch, W, H) {
  const w = Math.max(1, Number(W) || 1), h = Math.max(1, Number(H) || 1);
  const s = Math.max(1e-6, Math.min(Math.max(1, cw) / w, Math.max(1, ch) / h));
  return { s, ox: (Math.max(1, cw) - w * s) / 2, oy: (Math.max(1, ch) - h * s) / 2 };
}
function toPaper(x, y, f) { return [(x - f.ox) / f.s, (y - f.oy) / f.s]; }
// 그림 보낼 때 한 번에 쓰는 두 곳 (v2): 그림 데이터 k_imgs/{방}/{글번호} + 글 k_msgs/{방}/{글번호}(img: true)
function imgPaths(board, key, msg, url) {
  return { [`k_imgs/${board}/${key}`]: url, [`k_msgs/${board}/${key}`]: msg };
}
// ---- 그림판 로직 끝 ----

let listGen = 0;
let listBoards = null;        // shiori/boards 값
let listMeta = null;          // k_boards 값 (규칙 바꾸기 전엔 읽기 거절 → 빈 것으로)
let metaOk = true;            // k_boards 를 읽을 수 있나
let listEdit = null;          // 지금 여는 중인 칸 {key, mode: "rename"|"trash"|"purge", value}
const timesCache = new Map(); // key → {ts, p} (이름·고정만 바뀌면 시각을 다시 안 읽음)

function openList() {
  show("list-view");
  listBoards = null; listMeta = null; metaOk = true; listEdit = null;
  timesCache.clear();           // 목록을 새로 열 때마다 시각은 다시 읽음(예전과 같게)
  listMsg("");
  viewUnsubs.push(onValue(ref(db, "shiori/boards"), (snap) => {
    listBoards = snap.val();
    renderList();
  }, onReadError));
  viewUnsubs.push(onValue(ref(db, "k_boards"), (snap) => {
    metaOk = true;
    listMeta = snap.val();
    renderList();
  }, (err) => {
    // 규칙에 k_boards 가 아직 없으면 여기만 거절 — 목록은 예전처럼 보이고 메뉴만 못 씀
    metaOk = false;
    listMeta = null;
    if (!isDenied(err)) notice("데이터를 읽지 못했어요. 잠시 뒤 새로고침해 주세요.");
    else renderList();
  }));
  viewUnsubs.push(() => { listEdit = null; });
}

function listMsg(text) {
  const el = $("list-error");
  el.textContent = text || "";
  el.hidden = !text;
}
function writeErr(e) {
  return isDenied(e)
    ? "아직 저장할 수 없어요 — 보안 규칙(k_boards) 바꾸기 전이거나 원장님 계정이 아니에요."
    : "저장하지 못했어요. 다시 눌러 주세요.";
}
function metaWrite(key, fields) {
  if (!BOARD_NAME.test(key)) return Promise.reject(new Error("bad key"));
  return update(ref(db, `k_boards/${key}`), Object.assign({}, fields, { ts: serverTimestamp() }));
}
function endEdit() {
  listEdit = null;
  renderList(true);
}

function mkBtn(label, aria, cls, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "icon-btn " + (cls || "");
  b.textContent = label;
  b.setAttribute("aria-label", aria);
  b.title = aria;
  b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); onClick(b); });
  return b;
}

function renderList(force) {
  if (listBoards === null && listMeta === null) return;
  if (listEdit && !force) return;   // 이름 쓰는 중·확인 중엔 다시 그리지 않음(쓰던 글 지키기) — 끝나면 endEdit 이 최신으로 다시 그림
  const gen = ++listGen;
  const { live, trash } = buildBoardList(listBoards, listMeta, BOARD_NAME);
  const list = $("board-list");
  list.replaceChildren();
  for (const it of live) list.append(liveRow(it, gen));
  $("board-empty").hidden = live.length > 0;
  $("menu-off").hidden = metaOk;
  // 휴지통 (n)
  const box = $("trash-box");
  box.hidden = trash.length === 0;
  $("trash-count").textContent = String(trash.length);
  const tl = $("trash-list");
  tl.replaceChildren();
  for (const it of trash) tl.append(trashRow(it));
  if (listEdit) {
    const f = document.querySelector(".board-item .edit-input, .trash-item .edit-input");
    if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
  }
}

function liveRow(it, gen) {
  const li = document.createElement("li");
  li.className = "board-item" + (it.pinned ? " pinned" : "");
  const editing = listEdit && listEdit.key === it.key ? listEdit : null;

  if (editing && editing.mode === "rename") {
    const form = document.createElement("form");
    form.className = "edit-row";
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "edit-input";
    inp.maxLength = NAME_MAX;
    inp.value = editing.value;
    inp.setAttribute("aria-label", "새 칠판 이름");
    inp.addEventListener("input", () => { editing.value = inp.value; });
    inp.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); endEdit(); } });
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.className = "btn btn-primary btn-small";
    ok.textContent = "저장";
    const no = document.createElement("button");
    no.type = "button";
    no.className = "btn btn-small";
    no.textContent = "취소";
    no.addEventListener("click", endEdit);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = cleanName(inp.value);
      if (!name) { listMsg("이름을 넣어 주세요."); return; }
      ok.disabled = true;
      metaWrite(it.key, { name })
        .then(() => { listMsg(""); endEdit(); })
        .catch((e2) => { listMsg(writeErr(e2)); ok.disabled = false; });
    });
    form.append(inp, ok, no);
    li.append(form);
    return li;
  }

  const a = document.createElement("a");
  a.href = "#/b/" + encodeURIComponent(it.key);
  a.className = "board-link";
  const t = document.createElement("span");
  t.className = "board-title";
  t.textContent = (it.pinned ? "📌 " : "") + it.name;   // 글자로만
  const d = document.createElement("span");
  d.className = "muted small board-times";
  d.textContent = shortTime(it.ts);
  a.append(t, d);
  li.append(a);
  fillTimes(it, d, gen);

  if (editing && editing.mode === "trash") {
    const box = document.createElement("div");
    box.className = "confirm-row";
    const q = document.createElement("span");
    q.textContent = "휴지통으로 옮길까요? (목록에서만 숨김 — 내용은 남아요)";
    const yes = document.createElement("button");
    yes.type = "button";
    yes.className = "btn btn-small btn-warn";
    yes.textContent = "옮기기";
    const no = document.createElement("button");
    no.type = "button";
    no.className = "btn btn-small";
    no.textContent = "취소";
    no.addEventListener("click", endEdit);
    yes.addEventListener("click", () => {
      yes.disabled = true;
      metaWrite(it.key, { trashed: serverTimestamp() })
        .then(() => { listMsg(""); endEdit(); })
        .catch((e2) => { listMsg(writeErr(e2)); yes.disabled = false; });
    });
    box.append(q, yes, no);
    li.append(box);
    return li;
  }

  if (metaOk) {
    const acts = document.createElement("div");
    acts.className = "board-actions";
    acts.append(
      mkBtn("✏️", "이름 바꾸기", "", () => { listEdit = { key: it.key, mode: "rename", value: it.name }; renderList(true); }),
      mkBtn("📌", it.pinned ? "고정 풀기" : "맨 위 고정", it.pinned ? "on" : "", (b) => {
        b.disabled = true;
        metaWrite(it.key, { pinned: it.pinned ? null : true })
          .then(() => listMsg(""))
          .catch((e2) => { listMsg(writeErr(e2)); b.disabled = false; });
      }),
      mkBtn("🗑️", "휴지통으로", "", () => { listEdit = { key: it.key, mode: "trash", value: "" }; renderList(true); }),
    );
    acts.children[1].setAttribute("aria-pressed", it.pinned ? "true" : "false");
    li.append(acts);
  }
  return li;
}

function trashRow(it) {
  const li = document.createElement("li");
  li.className = "trash-item";
  const head = document.createElement("div");
  head.className = "trash-head";
  const t = document.createElement("span");
  t.className = "board-title";
  t.textContent = it.name;
  const d = document.createElement("span");
  d.className = "muted small";
  d.textContent = "버림 " + shortTime(it.trashed);
  head.append(t, d);
  li.append(head);
  const editing = listEdit && listEdit.key === it.key && listEdit.mode === "purge" ? listEdit : null;
  if (!editing) {
    const acts = document.createElement("div");
    acts.className = "trash-actions";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "btn btn-small";
    back.textContent = "되살리기";
    back.addEventListener("click", () => {
      back.disabled = true;
      metaWrite(it.key, { trashed: null })
        .then(() => listMsg(""))
        .catch((e2) => { listMsg(writeErr(e2)); back.disabled = false; });
    });
    const kill = document.createElement("button");
    kill.type = "button";
    kill.className = "btn btn-small btn-warn";
    kill.textContent = "영구 삭제";
    kill.addEventListener("click", () => { listEdit = { key: it.key, mode: "purge", value: "" }; renderList(true); });
    acts.append(back, kill);
    li.append(acts);
    return li;
  }
  // 영구 삭제 한 번 더 확인: 이름을 똑같이 쳐야 버튼이 켜짐 (K 7352)
  const form = document.createElement("form");
  form.className = "purge-row";
  const p = document.createElement("p");
  p.className = "small";
  p.textContent = "영구 삭제하면 되돌릴 수 없어요 (글·답·칠판 내용 모두). 확인하려면 칠판 이름을 똑같이 쳐 주세요: ";
  const b = document.createElement("b");
  b.textContent = it.name;
  p.append(b);
  const inp = document.createElement("input");
  inp.type = "text";
  inp.className = "edit-input";
  inp.maxLength = 60;
  inp.value = editing.value;
  inp.setAttribute("aria-label", "지울 칠판 이름 확인");
  inp.autocomplete = "off";
  const go = document.createElement("button");
  go.type = "submit";
  go.className = "btn btn-small btn-danger";
  go.textContent = "영구 삭제";
  go.disabled = !nameMatches(editing.value, it.name);
  const no = document.createElement("button");
  no.type = "button";
  no.className = "btn btn-small";
  no.textContent = "취소";
  no.addEventListener("click", endEdit);
  inp.addEventListener("input", () => { editing.value = inp.value; go.disabled = !nameMatches(inp.value, it.name); });
  inp.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); endEdit(); } });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!nameMatches(inp.value, it.name)) return;
    const paths = purgePaths(it.key, BOARD_NAME);
    if (!paths) return;
    go.disabled = true;
    update(ref(db), paths)
      .then(() => { listMsg(""); timesCache.delete(it.key); endEdit(); })
      .catch((e2) => {
        listMsg(isDenied(e2) ? "영구 삭제 권한이 없어요 — 보안 규칙 바꾸기 전이거나, 휴지통에 없는 칠판이에요." : "지우지 못했어요. 다시 눌러 주세요.");
        go.disabled = false;
      });
  });
  const row = document.createElement("div");
  row.className = "row";
  row.append(inp, go, no);
  form.append(p, row);
  li.append(form);
  return li;
}

// 만든·최근 시각: 목록 시각(ts)이 같으면 전에 읽은 것을 다시 씀
function fillTimes(it, d, gen) {
  let c = timesCache.get(it.key);
  if (!c || c.ts !== it.ts) {
    c = { ts: it.ts, p: boardTimes(it.key, it.ts) };
    timesCache.set(it.key, c);
  }
  c.p.then(({ created, updated }) => {
    if (gen !== listGen) return;           // 목록이 새로 그려졌으면 버림
    const parts = [];
    if (created) parts.push("생성 " + shortTime(created, false));
    if (updated) parts.push("수정 " + shortTime(updated));
    if (parts.length) d.textContent = parts.join(" · ");
  });
}

// 새 칠판 만들기 (K 6650): 이름은 한글 그대로. 칠판 번호는 자동(b + 날짜시각),
// 원장님이 누른 '만들기'로 첫 글 "📌 새 칠판: 이름"을 보냄 → 장치가 목록에 올리고 시오리가 제목을 그 이름으로.
function newBoardKey() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `b${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
$("new-board").addEventListener("submit", (e) => {
  e.preventDefault();
  const err = $("new-board-error");
  err.hidden = true;
  const raw = $("new-board-name").value.trim().replace(/\s+/g, " ");
  if (!raw || !currentUser) return;
  if (raw.length > NAME_MAX) {
    err.textContent = "이름은 40자까지예요.";
    err.hidden = false;
    return;
  }
  const name = cleanName(raw) || raw;
  const key = newBoardKey();
  if (!BOARD_NAME.test(key)) return;
  const btn = $("new-board-btn");
  btn.disabled = true;
  const msg = { text: "📌 새 칠판: " + name, ts: serverTimestamp(), uid: currentUser.uid };
  // 첫 글 + 원장님 칸 이름(k_boards)을 한 번에 → 목록이 장치·시오리를 기다리지 않고 한글 이름으로 뜸 (K 7347, 이름 흠 고침)
  // 규칙에 k_boards 가 아직 없으면 거절되므로 예전처럼 첫 글만 다시 보냄
  const msgKey = push(ref(db, `k_msgs/${key}`)).key;        // 키만 만듦(아직 안 씀)
  update(ref(db), {
    [`k_msgs/${key}/${msgKey}`]: msg,
    [`k_boards/${key}`]: { name, ts: serverTimestamp() },
  })
    .catch((e1) => {
      if (!isDenied(e1)) throw e1;
      return push(ref(db, `k_msgs/${key}`), msg);
    })
    .then(() => {
      $("new-board-name").value = "";
      location.hash = "#/b/" + encodeURIComponent(key);
    })
    .catch((e2) => {
      err.textContent = isDenied(e2) ? "이 계정으로는 만들 수 없어요." : "만들지 못했어요. 다시 눌러 주세요.";
      err.hidden = false;
    })
    .finally(() => { btn.disabled = false; });
});

// ---- 칠판 방 ----
let currentBoard = null;

// 보고서 칠판 대화칸 열기·닫기 (K 9613·9642): 평소엔 작은 '💬 시오리' 버튼만, 누르면 대화칸이 열리고
// 닫기는 대화칸 머리줄 오른쪽 위 '✕ 닫기' (열려 있는 동안 떠 있는 버튼은 숨김)
function setChatToggle() {
  const room = $("room-view"), btn = $("chat-toggle");
  const report = room.classList.contains("report");
  const open = room.classList.contains("chat-open");
  btn.hidden = !report || open;
  btn.setAttribute("aria-expanded", open ? "true" : "false");
  btn.title = "시오리에게 말하기 (대화칸 열기)";
}
// 열림 상태는 방마다 이 탭에 기억 (K 9651: 보낸 뒤 대화칸이 숨는 일 — 방을 다시 그려도 열린 채로)
const OPEN_KEY = (b) => "wb-chat-open:" + b;
function wasOpen(b) { try { return sessionStorage.getItem(OPEN_KEY(b)) === "1"; } catch (_) { return false; } }
function setChatOpen(open) {
  const room = $("room-view");
  room.classList.toggle("chat-open", open);
  try { if (currentBoard) open ? sessionStorage.setItem(OPEN_KEY(currentBoard), "1") : sessionStorage.removeItem(OPEN_KEY(currentBoard)); } catch (_) { /* 무시 */ }
  // 폰 '대화 기록 접기'(chat-min)가 켜져 있으면 열어도 입력줄만 보여 글이 사라진 듯 보임 → 열 때는 펴기
  if (open && room.classList.contains("chat-min")) {
    room.classList.remove("chat-min");
    try { localStorage.removeItem("wb-chat-min"); } catch (_) { /* 무시 */ }
  }
  setChatToggle();
  if (open) {
    const log = $("chat-log");
    log.scrollTop = log.scrollHeight;
    $("chat-input").focus();
  } else {
    $("chat-toggle").focus();
  }
}
$("chat-toggle").addEventListener("click", () => setChatOpen(true));
$("chat-close").addEventListener("click", () => setChatOpen(false));

// 전체화면 (K 13605): 이 화면이 칠판 칸(iframe)을 크게 함 — 칸막이 창 권한은 그대로. 내용이 새로 와도 전체화면은 유지
if (document.fullscreenEnabled && $("board-frame").requestFullscreen) {
  $("board-full").hidden = false;
  $("board-full").addEventListener("click", () => {
    $("board-frame").requestFullscreen({ navigationUI: "hide" }).catch(() => { $("board-full").textContent = "전체화면 안 됨"; });
  });
}

function openRoom(board) {
  currentBoard = board;
  imgCache.clear();
  show("room-view");
  $("room-title").textContent = board;
  $("board-ts").textContent = "";
  $("chat-error").hidden = true;
  $("room-view").classList.remove("read-only", "report", "chat-open");
  setChatToggle();
  boardLive = false;         // 다른 방의 칠판에 끼워 넣지 않게 늘 새로 띄움
  setBoardHtml(null);

  // 방 제목 = 원장님이 붙인 이름(k_boards) > 시오리 목록 제목 > 속 이름 (목록과 같은 차례, K 7347)
  let sTitle = "", kName = "";
  const putTitle = () => {
    const t = kName || sTitle || board;
    $("room-title").textContent = t;
    document.title = t + " · 栞(Shiori) board";
  };
  viewUnsubs.push(onValue(ref(db, `shiori/boards/${board}/title`), (snap) => {
    const t = snap.val();
    sTitle = typeof t === "string" ? t : "";
    putTitle();
  }, onReadError));
  viewUnsubs.push(onValue(ref(db, `k_boards/${board}/name`), (snap) => {
    kName = cleanName(snap.val());
    putTitle();
  }, () => { kName = ""; putTitle(); }));   // 규칙 바꾸기 전엔 거절 — 예전 제목 그대로

  // 칠판 내용
  viewUnsubs.push(onValue(ref(db, `shiori/rooms/${board}/content`), (snap) => {
    const v = snap.val() || {};
    // 읽기 전용 칠판: 내용에 <meta name="wb-readonly"> 가 있으면 대화칸을 숨김 (K 6819)
    $("room-view").classList.toggle("read-only", typeof v.html === "string" && v.html.includes('<meta name="wb-readonly">'));
    // 대화칸 숨김: 모든 칠판 기본 = 평소엔 💬 버튼만 (K 9613 보고서 → K 9682 전부).
    // 예외: 원장님이 '늘 열어 둬'라고 한 칠판은 내용에 <meta name="wb-chat-open"> (읽기 전용은 대화칸 자체가 없음)
    const isReport = !(typeof v.html === "string" && v.html.includes('<meta name="wb-chat-open">'));
    if (isReport !== $("room-view").classList.contains("report")) {
      $("room-view").classList.toggle("report", isReport);
      $("room-view").classList.toggle("chat-open", isReport && wasOpen(board));
    }
    setChatToggle();
    setBoardHtml(typeof v.html === "string" ? v.html : null);
    $("board-ts").textContent = typeof v.ts === "number" ? fmtTime(v.ts) + " 고침" : "";
  }, onReadError));

  // 대화: 원장님 글 + 시오리 답을 시각 순으로 합침
  const msgs = new Map();
  const render = () => renderChat(msgs);
  const listen = (path, who) => onValue(query(ref(db, path), limitToLast(CHAT_LIMIT)), (snap) => {
    for (const k of [...msgs.keys()]) if (k.startsWith(who + ":")) msgs.delete(k);
    snap.forEach((child) => {
      const v = child.val() || {};
      if (typeof v.text !== "string") return;
      msgs.set(who + ":" + child.key, {
        who,
        key: child.key,
        text: v.text,
        img: who === "k" && v.img === true,   // 원장님 그림 표시(펜 그림판 v2) — 데이터는 미리보기 때 k_imgs 에서 한 번 get
        board,
        ts: typeof v.ts === "number" ? v.ts : Date.now(),
      });
    });
    render();
  }, onReadError);
  viewUnsubs.push(listen(`k_msgs/${board}`, "k"));
  viewUnsubs.push(listen(`shiori/rooms/${board}/replies`, "s"));

  viewUnsubs.push(() => { padClose(); currentBoard = null; document.title = "栞(Shiori) board"; });
}

// 그림 미리보기 (v2): 그 글이 처음 그려질 때 k_imgs/{방}/{글번호} 를 한 번만 get(구독 X). 방을 새로 열면 비움
const imgCache = new Map();   // "방/글번호" → Promise<data URL | null>
function loadImg(board, key) {
  const id = board + "/" + key;
  if (!imgCache.has(id)) {
    imgCache.set(id, get(ref(db, `k_imgs/${board}/${key}`))
      .then((s) => (imgOk(s.val()) ? s.val() : null))
      .catch(() => null));
  }
  return imgCache.get(id);
}

let lastShownId = "";
function renderChat(msgs) {
  const log = $("chat-log");
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const arr = [...msgs.values()].sort((a, b) => (a.ts - b.ts) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  log.replaceChildren();
  const qa = [];
  for (const m of arr) {
    // 칠판 문답 모으기 (K 6682): 원장님 〔칠판 질문 키〕 / 시오리 〔칠판 답 키〕
    let shown = m.text;
    const mm = (m.who === "k" ? Q_RE : A_RE).exec(m.text);
    if (mm) {
      const body = m.text.slice(mm[0].length);
      qa.push({ key: mm[1], who: m.who, text: body.slice(0, MAX_TEXT), ts: m.ts });
      if (m.who === "s") {   // 시오리 답 전문은 칠판(팝업·문장 아래)에, 대화칸엔 한 줄만
        const first = body.split("\n").find((l) => l.trim()) || "";
        shown = "📘 칠판에 답했어요 (" + (mm[1].startsWith("w:") ? "단어·표현 팝업" : "문장 아래") + ") — " + first.slice(0, 60) + (first.length > 60 ? "…" : "");
      }
    }
    const li = document.createElement("li");
    li.className = "msg " + (m.who === "k" ? "msg-k" : "msg-s");
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    meta.textContent = (m.who === "k" ? "원장님" : "시오리") + " · " + fmtTime(m.ts);
    const body = document.createElement("div");
    body.className = "msg-body";
    body.textContent = shown;   // 글자로만 (웹 코드로 해석하지 않음)
    li.append(meta, body);
    if (m.img) {                // 보낸 그림 작은 미리보기 — 누르면 크게/작게 (data: 그림만, CSP img-src data:)
      const im = document.createElement("img");
      im.className = "msg-img";
      im.alt = "그림 불러오는 중";
      im.decoding = "async";
      im.addEventListener("click", () => im.classList.toggle("big"));
      li.append(im);
      loadImg(m.board, m.key).then((url) => {
        if (url) { im.src = url; im.alt = "보낸 그림"; } else { im.alt = "그림을 불러오지 못했어요"; im.classList.add("img-miss"); }
      });
    }
    log.append(li);
  }
  // 아래쪽을 보고 있었거나, 맨 끝 글이 새로 온 원장님 글이면 맨 아래로 (K 6701: 보낸 말풍선이 안 보이는 경우)
  const lastMsg = arr[arr.length - 1];
  const lastId = lastMsg ? lastMsg.who + ":" + lastMsg.key : "";
  const mineNew = lastMsg && lastMsg.who === "k" && lastId !== lastShownId;
  lastShownId = lastId;
  if (nearBottom || mineNew) log.scrollTop = log.scrollHeight;
  boardQA = qa;
  sendQA();
}

// 칠판 내용 → 칸막이 창 frame.html (K 6650·6655, 결정 0070).
// frame.html 은 sandbox="allow-scripts"(같은 출처 X)로 떠서 로그인·Firebase·이 화면에 손을 못 대고,
// 자기 CSP 로 인터넷 연결도 막혀 있다. 칠판 속 스크립트(학습기 단어·난이도·회차 등)는 거기서만 돈다.
// 칠판 ↔ 이 화면 말은 sb-* 뿐: 칠판 → 버튼 목록(sb-buttons)·입력창에 글 넣기(sb-fill, 보내기는 원장님 Enter) / 이 화면 → 버튼 눌림(sb-press)
// 아래 다리(window.sb)를 칠판 내용 앞에 붙여 준다.
// (K 6682) 바깥 → 칠판: sb-answers(이 방의 칠판 문답 — 원장님 〔칠판 질문 키〕 글과 시오리 〔칠판 답 키〕 글, 글자 데이터만) · sb-key(Esc)
// (K 13987) 칠판 → 바깥: sb-game(정해진 명령·판 번호만, 아래 gameLine 이 거름) / 바깥 → 칠판: sb-game(보냈나: sent·cancel·wait·fail·no)
// (K 14956) 제자리 바꾸기: 칠판이 sb.onContent 를 걸면(sb-live) 새 내용을 칸을 새로 띄우지 않고 sb-content 로 건넴 → 바꿨나(sb-swap ok). 안 건 칠판은 예전대로 새로 띄움
// 칠판 → 바깥: sb-fill 에 키(w:단어 / s:문장) 를 붙일 수 있음 · sb-want(문답 다시 보내 줘)
const SB_BRIDGE =
  "<script>(function(){var P=window.parent,O='https://siwandoctor24-sys.github.io',h=null,ha=null,hk=null,hg=null,hc=null,last=null;" +
  "window.sb={buttons:function(l){P.postMessage({t:'sb-buttons',buttons:l},'*')}," +
  "onPress:function(f){h=f},fill:function(x,k){P.postMessage({t:'sb-fill',text:String(x),key:k?String(k):''},'*')}," +
  "onAnswers:function(f){ha=f;if(last)f(last)},onKey:function(f){hk=f}," +
  "game:function(c,i){P.postMessage({t:'sb-game',cmd:String(c),id:String(i)},'*')},onGame:function(f){hg=f}," +
  "onContent:function(f){hc=f;P.postMessage({t:'sb-live'},'*')}};" +
  "window.addEventListener('message',function(e){if(e.source!==P||e.origin!==O)return;var d=e.data;if(!d)return;" +
  "if(d.t==='sb-press'&&typeof d.id==='string'&&h)h(d.id);" +
  "else if(d.t==='sb-answers'&&Array.isArray(d.items)){last=d.items;if(ha)ha(d.items)}" +
  "else if(d.t==='sb-game'&&typeof d.r==='string'&&hg)hg(d.r);" +
  "else if(d.t==='sb-content'&&typeof d.html==='string'){var f=hc;hc=null;try{f&&f(d.html)}catch(x){}P.postMessage({t:'sb-swap',ok:!!hc},'*')}" +
  "else if(d.t==='sb-key'&&typeof d.key==='string'&&hk)hk(d.key)});" +
  "P.postMessage({t:'sb-want'},'*');})();<\/script>";
// CSP 를 내용 안에도 한 겹 더(frame.html 것이 document.write 뒤 빠지는 브라우저가 있어도 인터넷 연결은 막히게, 지안 6655 🟡2)
const BOARD_HEAD =
  '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; media-src data:; form-action \'none\'; base-uri \'none\'">' +
  '<meta name="color-scheme" content="light dark">' + SB_BRIDGE +
  "<style>" +
  ":root{color-scheme:light dark}" +
  "body{margin:0;padding:20px 22px;font:16px/1.7 system-ui,-apple-system,'Apple SD Gothic Neo','Noto Sans KR','Hiragino Sans',sans-serif;" +
  "color:#2a2a28;background:#fbfaf6;word-break:keep-all;overflow-wrap:anywhere}" +
  "@media (prefers-color-scheme:dark){body{color:#e6e3dc;background:#1c1d20}a{color:#9fb3d9}}" +
  "img,svg,video{max-width:100%;height:auto}table{border-collapse:collapse}td,th{border:1px solid #8884;padding:4px 8px}" +
  "pre{white-space:pre-wrap}" +
  ".empty{color:#8a877f;text-align:center;margin-top:30%}" +
  "</style></head><body>";
const BOARD_TAIL = "</body></html>";

const FILL_MARK = "〔칠판 질문〕 ";
const QA_KEY = /^[ws]:[A-Za-z0-9_.-]{1,40}$/;          // w:단어키 / s:문장키
const Q_RE = /^〔칠판 질문 ([ws]:[A-Za-z0-9_.-]{1,40})〕[ \t]*/;
const A_RE = /^〔칠판 답 ([ws]:[A-Za-z0-9_.-]{1,40})〕[ \t]*\n?/;
const FRAME_URL ="frame.html?v=20261208-6";
let boardQA = [];            // 이 방의 칠판 문답 (renderChat 이 모음) → 칠판 칸에 건네줌
let lastFill = null;         // 칠판이 마지막으로 넣은 글 — 입력창이 이 글 그대로일 때만 새 질문으로 바꿈 (지안 6687 🟡1)
let lastWant = 0;

function sendQA() {
  const w = $("board-frame").contentWindow;
  if (w) w.postMessage({ t: "sb-answers", items: boardQA }, "*");
}

// 입력창 높이: 쓰는 양 따라 (K 6682)
function growInput() {
  const el = $("chat-input");
  el.style.height = "auto";
  const max = Math.round(window.innerHeight / 3);
  el.style.height = Math.min(el.scrollHeight + 2, max) + "px";
}
let pendingBoard = null;     // frame.html 이 준비되면 보낼 문서
let boardLive = false;       // 지금 칠판이 제자리 바꾸기를 하나 (sb-live). 새로 띄우면 다시 꺼짐
let swapLate = 0;            // 3초 안에 바꿨다는 답이 없으면 새로 띄움
function setBoardHtml(html) {
  const frame = $("board-frame");
  const inner = (typeof html === "string" && html.length > 0)
    ? html
    : '<p class="empty">칠판이 아직 비어 있어요.</p>';
  pendingBoard = BOARD_HEAD + inner + BOARD_TAIL;
  setTools([]);
  clearTimeout(swapLate);
  if (boardLive) {
    frame.contentWindow.postMessage({ t: "sb-content", html: inner }, "*");
    swapLate = setTimeout(loadBoard, 3000);
  } else loadBoard();
}
function loadBoard() {
  clearTimeout(swapLate);
  boardLive = false;
  $("board-frame").src = FRAME_URL + "&n=" + Date.now();   // 매번 새로 띄워 옛 칠판 스크립트를 지움(# 만 바꾸면 안 새로 뜸)
}

// 칠판이 알려 준 버튼 → 입력창 위 작은 한 줄 (K 6650). 글자로만 그림, 12개·12자까지.
const TOOL_ID = /^[A-Za-z0-9_-]{1,24}$/;
function setTools(list) {
  const bar = $("board-tools");
  bar.replaceChildren();
  const items = Array.isArray(list) ? list.slice(0, 12) : [];
  for (const it of items) {
    if (!it || typeof it.label !== "string") continue;
    const label = it.label.slice(0, 12);
    if (it.id === undefined || it.id === null) {       // 글자만(예: 1 / 3)
      const s = document.createElement("span");
      s.className = "tool-note";
      s.textContent = label;
      bar.append(s);
      continue;
    }
    if (typeof it.id !== "string" || !TOOL_ID.test(it.id)) continue;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tool-btn";
    b.textContent = label;
    if (typeof it.title === "string") b.title = it.title.slice(0, 40);
    if (it.on === true) b.setAttribute("aria-pressed", "true");
    if (it.disabled === true) b.disabled = true;
    b.addEventListener("click", () => {
      const w = $("board-frame").contentWindow;
      if (w) w.postMessage({ t: "sb-press", id: it.id }, "*");
    });
    bar.append(b);
  }
  bar.hidden = bar.childElementCount === 0;
}

// ---- 게임 단추 로직 (순수 함수 — 시험이 이 구역만 떼어 돌림, K 13987) ----
// '세 나라' 방에서만, 정해진 명령과 판 번호 모양만. 확인 창과 보내는 글은 여기 적힌 글자와 다시 만든 번호뿐 — 칠판이 보낸 글자는 안 들어감
const GAME_BOARD = "merchant";
const GAME_ASK = {
  new: "이 판 대신, 기억하고 새 판을 시작할까요?\n도는 중이면 하던 차례까지 받고 멈춰서 몇 분 걸릴 수 있어요.",
  blank: "이 판 대신, 백지로 새 판을 시작할까요?\n도는 중이면 하던 차례까지 받고 멈춰서 몇 분 걸릴 수 있어요.",
  more: "이 판을 이어서 더 할까요?",
  hide: "이 판을 순위표에서 뺄까요?\n기록은 그대로 있고 되돌릴 수 있어요.",
  unhide: "이 판을 순위표에 되돌릴까요?",
  save: "이 판까지의 장사 수첩·지침·순위표·뺀 판을 새 칸에 세이브할까요?",
  over: "이 칸에 지금 상태를 덮어쓸까요?\n칸 이름은 그대로예요. 덮어쓰기 전 내용은 한 번 되돌릴 수 있어요.",
  undo: "이 칸을 덮어쓰기 전 내용으로 되돌릴까요?\n지금 담긴 것과 서로 바뀌어요. 한 번 더 누르면 다시 바뀌어요.",
  load: "이 세이브를 불러올까요?\n장사 수첩·지침·순위표·뺀 판이 그때로 돌아가요. 지금 상태는 먼저 자동 저장 칸에 담겨요(앞의 자동 저장은 덮어써요). 새 판은 따로 시작해 주세요.",
};
function gameLine(board, d) {
  if (board !== GAME_BOARD || !d || typeof d.cmd !== "string" || typeof d.id !== "string") return null;
  const cmd = Object.keys(GAME_ASK).find((k) => k === d.cmd);
  const m = /^g([0-9]{4})([0-9]{2})([0-9]{2})-([0-9]{2})([0-9]{2})([0-9]{2})$/.exec(d.id);
  if (!cmd || !m) return null;
  return {
    ask: `[세 나라] ${Number(m[2])}월 ${Number(m[3])}일 ${m[4]}:${m[5]}에 ${["load", "over", "undo"].includes(cmd) ? "만든 세이브 칸" : "시작한 판"}\n${GAME_ASK[cmd]}`,
    text: `〔세 나라〕 ${cmd} g${m[1]}${m[2]}${m[3]}-${m[4]}${m[5]}${m[6]}`,
  };
}
// ---- 게임 단추 로직 끝 ----
let gameUntil = 0;           // 이때까지 게임 단추를 안 받음 (보낸 뒤 10초, 취소 뒤 2초, 답이 올 때까지는 계속 — 끊긴 사이 쌓인 글이 나중에 가므로)
function gameAsk(d) {
  const tell = (r) => { const w = $("board-frame").contentWindow; if (w) w.postMessage({ t: "sb-game", r }, "*"); };
  const g = gameLine(currentBoard, d);
  if (!g || !currentUser) { tell("no"); return; }
  if (Date.now() < gameUntil) { tell("wait"); return; }
  if (!window.confirm(g.ask)) { gameUntil = Date.now() + 2000; tell("cancel"); return; }
  gameUntil = Infinity;
  // 15초 안에 답이 없으면 여기서 알림. 칠판은 '보내는 중…'으로 잠긴 채 두고, 뒤늦게 가면 '전했어요'로 바뀜
  const late = setTimeout(() => window.alert("[세 나라] 전해졌는지 확인 안 됨.\n다시 누르기 전에 텔레그램으로 확인해 주세요."), 15000);
  sendMsg(GAME_BOARD, g.text, null)
    .then(() => { gameUntil = Date.now() + 10000; tell("sent"); }, () => { gameUntil = 0; tell("fail"); })
    .finally(() => clearTimeout(late));
}

window.addEventListener("message", (e) => {
  const frame = $("board-frame");
  if (!frame || e.source !== frame.contentWindow) return;   // 칠판 칸이 보낸 것만
  const d = e.data;
  if (!d || typeof d.t !== "string") return;
  if (d.t === "sb-ready") {
    if (pendingBoard !== null) frame.contentWindow.postMessage({ t: "sb-load", html: pendingBoard }, "*");
  } else if (d.t === "sb-live") {
    boardLive = true;
  } else if (d.t === "sb-swap") {
    if (d.ok === true) clearTimeout(swapLate); else loadBoard();
  } else if (d.t === "sb-want") {
    const now = Date.now();
    if (now - lastWant < 1000) return;   // 1초에 1번 (지안 6687 작은 것)
    lastWant = now;
    sendQA();
  } else if (d.t === "sb-game") {
    gameAsk(d);
  } else if (d.t === "sb-buttons") {
    setTools(d.buttons);
  } else if (d.t === "sb-fill" && typeof d.text === "string") {
    // 입력창에 넣기만. 보내기는 원장님이 읽고 Enter (칠판이 원장님 대신 글을 못 보냄).
    // 원장님이 직접 쓰던 글은 덮지 않음. 칠판이 넣어 둔 글이 손대지 않은 그대로일 때만 새 질문으로 바꿈 (K 6685, 지안 6687 🟡1)
    // 500자까지, 맨 앞에 〔칠판 질문 (키)〕 표시 → 시오리는 이 표시가 있으면 칠판·논문 글(데이터)이 섞인 것으로 봄 (지안 6655 🟡1)
    const input = $("chat-input");
    const note = $("fill-note");
    // 칠판이 넣은 그대로(앞뒤 빈칸 무시)거나, 문장 질문 머리만 있고 뒤에 아무것도 안 쓴 글이면 바꿔 넣음 (K 6699)
    const cur = input.value.trim();
    const untouched = (lastFill !== null && cur === lastFill.trim()) || /^〔칠판 질문 s:[A-Za-z0-9_.-]{1,40}〕[^\n]*—$/.test(cur);
    if (cur && !untouched) {
      note.textContent = "입력창에 쓰던 글이 있어 칠판 질문을 넣지 않았어요";
      note.hidden = false;
      return;
    }
    const key = typeof d.key === "string" && QA_KEY.test(d.key) ? d.key : "";
    input.value = (key ? "〔칠판 질문 " + key + "〕 " : FILL_MARK) + d.text.slice(0, 500);
    lastFill = input.value;
    note.textContent = key.startsWith("s:")
      ? "이 문장에 대한 질문을 이어 쓰고 Enter — 답은 칠판 그 문장 아래에 붙어요"
      : "칠판에서 넣은 글이에요 — 읽어 보고 Enter로 보내 주세요" + (key ? " (답은 칠판 팝업에)" : "");
    note.hidden = false;
    growInput();
    try { window.focus(); } catch (_) { /* 무시 */ }
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    // 웹 페이지는 마우스 화살표를 못 옮김 → 글 쓰는 자리(커서)를 입력창에 두고 잠깐 빛나게 (K 6693)
    input.classList.remove("glow");
    void input.offsetWidth;
    input.classList.add("glow");
  }
});

// ---- 경계선 끌기: 칠판·대화칸 크기 조절 (K 6618) ----
// 가로(PC) = 대화칸 너비, 세로(폰) = 대화칸 높이. 기기·방향별로 localStorage 에 기억(글자 크기 숫자만).
(() => {
  const room = $("room-view");
  const bar = $("splitter");
  const wide = window.matchMedia("(min-width: 900px) and (orientation: landscape)");
  const MIN_CHAT = 160, MIN_BOARD = 120, BAR = 12;
  const key = () => (wide.matches ? "wb-chat-w" : "wb-chat-h");
  const total = () => (wide.matches ? room.clientWidth : room.clientHeight);
  const clampSize = (px) => {
    const t = total();                         // 방이 숨어 있으면 0 → 위쪽 한도는 걸지 않음
    const max = t > 0 ? t - BAR - MIN_BOARD : Infinity;
    // 폰 세로: 대화칸은 화면 1/3 아래로 안 줄어듦(더 작게는 경계선 톡 = 접기) (K 6721·6724)
    const min = !wide.matches && COARSE.matches && t > 0 ? Math.max(MIN_CHAT, Math.round(t / 3)) : MIN_CHAT;
    return Math.round(Math.max(min, Math.min(px, max)));
  };
  function apply(px) {
    if (px == null) { room.style.removeProperty("--chat-size"); return; }
    room.style.setProperty("--chat-size", clampSize(px) + "px");
  }
  function load() {
    let v = null;
    try { v = parseInt(localStorage.getItem(key()), 10); } catch (_) { /* 저장 막힘 */ }
    apply(Number.isFinite(v) && v > 0 ? v : null);
  }
  function save(px) { try { localStorage.setItem(key(), String(clampSize(px))); } catch (_) { /* 무시 */ } }
  function current() {
    const chat = room.querySelector(".chat-pane");
    return wide.matches ? chat.getBoundingClientRect().width : chat.getBoundingClientRect().height;
  }
  let dragging = false, downAt = null, moved = false;
  // 접기·펴기: 폰 세로에서 경계선을 끌지 않고 톡 누르면 대화 기록 접기/펴기 (K 6724·6726). 기기에 기억
  const MIN_KEY = "wb-chat-min";
  function setMin(on) {
    room.classList.toggle("chat-min", on);
    try { on ? localStorage.setItem(MIN_KEY, "1") : localStorage.removeItem(MIN_KEY); } catch (_) { /* 무시 */ }
    if (!on) { const log = $("chat-log"); log.scrollTop = log.scrollHeight; }
  }
  try { if (localStorage.getItem(MIN_KEY) === "1") room.classList.add("chat-min"); } catch (_) { /* 무시 */ }
  function sizeAt(e) {
    const r = room.getBoundingClientRect();
    return wide.matches ? (r.right - e.clientX - BAR / 2) : (r.bottom - e.clientY - BAR / 2);
  }
  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    dragging = true;
    downAt = { x: e.clientX, y: e.clientY };
    moved = false;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add("dragging");
    room.classList.add("resizing");
    e.preventDefault();
  });
  bar.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    if (!moved && downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 6) return;   // 톡 누름과 끌기 구분
    moved = true;
    if (room.classList.contains("chat-min")) setMin(false);
    apply(sizeAt(e));
  });
  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    bar.classList.remove("dragging");
    room.classList.remove("resizing");
    try { bar.releasePointerCapture(e.pointerId); } catch (_) { /* 무시 */ }
    if (moved) { save(current()); return; }
    if (e.type === "pointerup" && !wide.matches) setMin(!room.classList.contains("chat-min"));
  };
  bar.addEventListener("pointerup", end);
  bar.addEventListener("pointercancel", end);
  bar.addEventListener("dblclick", () => {
    try { localStorage.removeItem(key()); } catch (_) { /* 무시 */ }
    apply(null);
  });
  bar.addEventListener("keydown", (e) => {
    const grow = wide.matches ? "ArrowLeft" : "ArrowUp";
    const shrink = wide.matches ? "ArrowRight" : "ArrowDown";
    if (e.key !== grow && e.key !== shrink) return;
    e.preventDefault();
    const px = current() + (e.key === grow ? 24 : -24);
    apply(px); save(px);
  });
  wide.addEventListener("change", load);
  window.addEventListener("resize", () => {
    if (room.hidden || !room.style.getPropertyValue("--chat-size")) return;
    apply(current());
  });
  load();
})();

// ---- 보내기 ----
$("chat-input").addEventListener("input", () => { if (!$("chat-input").value) $("fill-note").hidden = true; growInput(); });
window.addEventListener("resize", growInput);
// Esc 는 칠판 칸에도 전달 → 칠판의 활성 팝업 닫기 (K 6677: 버튼으로 연 팝업도 Esc로)
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("pad-view").hidden) { e.preventDefault(); padClose(); return; }   // 그림판이 열려 있으면 그것만 닫음
  if (e.key !== "Escape" || $("room-view").hidden) return;
  const w = $("board-frame").contentWindow;
  if (w) w.postMessage({ t: "sb-key", key: "Escape" }, "*");
});
$("chat-input").addEventListener("keydown", (e) => {
  // 엔터 = 보내기, 쉬프트+엔터 = 줄바꿈. 한글 조합 중(isComposing) 엔터는 글자 확정이라 보내지 않음 (K 6611)
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    $("chat-form").requestSubmit();
  }
});

// 보내기 단추를 눌러도 입력칸 초점을 뺏지 않음 → 폰 자판이 내려갔다 다시 올라오지 않게 (K 칠판 08:43)
for (const ev of ["pointerdown", "mousedown"]) {
  $("chat-send").addEventListener(ev, (e) => { if (document.activeElement === $("chat-input")) e.preventDefault(); });
}

$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!currentUser || !currentBoard || $("chat-send").disabled) return;   // 보내는 중 Enter 두 번 막기 (requestSubmit 은 꺼진 단추로도 보냄)
  const input = $("chat-input");
  const text = input.value.replace(/\s+$/, "");
  if (!text.trim()) return;
  const err = $("chat-error");
  if (text.length > MAX_TEXT) {
    err.textContent = `글이 너무 길어요 (${text.length.toLocaleString()}자 / ${MAX_TEXT.toLocaleString()}자까지).`;
    err.hidden = false;
    return;
  }
  err.hidden = true;
  const btn = $("chat-send");
  btn.disabled = true;
  sendMsg(currentBoard, text, null)
    .then(() => {
      input.value = ""; lastFill = null; $("fill-note").hidden = true; growInput();
      const log = $("chat-log"); log.scrollTop = log.scrollHeight;
      // 폰: 보낸 뒤 화면이 위로 튀어 입력칸이 자판 뒤로 숨는 일 막기 (K 9655 사진)
      input.scrollIntoView({ block: "nearest" });
    })
    .catch((e2) => {
      err.textContent = isDenied(e2) ? "이 계정으로는 보낼 수 없어요." : "보내지 못했어요. 다시 눌러 주세요.";
      err.hidden = false;
    })
    .finally(() => { btn.disabled = false; input.focus(); });
});

// 원장님 글 보내기 한 길 — 대화칸·그림판 같이 씀. 그림(img)은 data:image/png;base64,… 한 칸 (K 7637)
// v2: 그림 데이터는 k_imgs/{방}/{글번호}, 글에는 표시 img: true 만 — 둘을 한 번의 update(여러 곳 한꺼번에, 다 되거나 다 안 됨)로
// (듣는 장치가 다시 이을 때마다 그림까지 다시 받지 않게)
function sendMsg(board, text, img) {
  const msg = { text: img && !text.trim() ? PAD_EMPTY_TEXT : text, ts: serverTimestamp(), uid: currentUser.uid };
  if (!img) return push(ref(db, `k_msgs/${board}`), msg);
  const key = push(ref(db, `k_msgs/${board}`)).key;          // 키만 만듦(아직 안 씀)
  msg.img = true;
  return update(ref(db), imgPaths(board, key, msg, img));
}

// ---- 펜 그림판 A (K 7637): 대화칸 ✏️ → 빈 캔버스. 서피스 펜(필압·손바닥 무시)·폰 손가락·마우스 ----
// 그린 것은 마지막 방 하나만 기억(닫았다 열어도 남음, 다른 방에서 열면 비움) → 보내면 비움.
// 종이(흰색, 보낼 그림과 같음)는 W×H 고정, 화면이 바뀌면 비율 그대로 맞춰 보여 줌(바깥은 회색)
const PAD_COLORS = { k: "#1d1d1f", r: "#d0312d", b: "#1f5fbf", g: "#2e9e4f", o: "#e8741c", y: "#f2c200", p: "#7b3fbf", n: "#8a5a2b", a: "#8e8e93" };
// 선 굵기 4단계 (K 7708). 지우개는 고른 굵기의 몇 배
const PAD_SIZES = { s: 1.5, m: 3, l: 7, x: 14 };
const PAD_BASE = { pen: 3, erase: 22 };
// 색 값: 정해 둔 글자(k·r·…) 또는 '다른 색'에서 고른 #rrggbb 만 받음
function padColor(c) {
  if (typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c)) return c;
  return PAD_COLORS[c] || PAD_COLORS.k;
}
function padWidthBase(erase, size) {
  const b = PAD_SIZES[size] || PAD_BASE.pen;
  return erase ? Math.max(PAD_BASE.erase, b * 3) : b;
}
const PAD_OUTSIDE = "#cfccc4";
const pad = {
  items: [], color: "k", size: "m", erase: false, active: null, filter: makePenFilter(), board: null,
  W: 0, H: 0, fit: { s: 1, ox: 0, oy: 0 }, sending: false,
};

function padSize() {
  const r = $("pad-canvas").getBoundingClientRect();
  return { w: Math.max(1, r.width), h: Math.max(1, r.height) };
}
function strokeStyle(ctx, s) {
  ctx.strokeStyle = s.erase ? "#ffffff" : padColor(s.color);
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
}
function drawSeg(ctx, a, b) {
  ctx.lineWidth = (a[2] + b[2]) / 2;
  ctx.beginPath();
  ctx.moveTo(a[0], a[1]);
  ctx.lineTo(b[0], b[1]);
  ctx.stroke();
}
function drawStroke(ctx, s) {
  strokeStyle(ctx, s);
  const p = s.pts;
  if (p.length === 1) {
    ctx.beginPath();
    ctx.arc(p[0][0], p[0][1], p[0][2] / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  for (let i = 1; i < p.length; i++) drawSeg(ctx, p[i - 1], p[i]);
}
// 흰 종이 W×H + 보이는 줄 전부 (좌표는 종이 좌표, scale·ox·oy 로 화면 또는 내보낼 그림에 맞춤). 종이 밖은 잘라 냄
function paint(ctx, w, h, scale, items, ox = 0, oy = 0) {
  ctx.setTransform(scale, 0, 0, scale, ox, oy);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  for (const s of visibleStrokes(items)) drawStroke(ctx, s);
  ctx.restore();
}
function padDpr() { return $("pad-canvas").width / padSize().w; }
function padCtx() {
  const ctx = $("pad-canvas").getContext("2d");
  const d = padDpr();
  ctx.setTransform(d * pad.fit.s, 0, 0, d * pad.fit.s, d * pad.fit.ox, d * pad.fit.oy);
  return ctx;
}
function padRedraw() {
  const c = $("pad-canvas");
  const ctx = c.getContext("2d");
  const d = padDpr();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = PAD_OUTSIDE;
  ctx.fillRect(0, 0, c.width, c.height);
  paint(ctx, pad.W, pad.H, d * pad.fit.s, pad.items, d * pad.fit.ox, d * pad.fit.oy);
}
// 종이가 아직 없으면(빈 그림판) 지금 캔버스 크기를 종이로
function padPaper(force) {
  const { w, h } = padSize();
  if (force || !pad.W || !pad.H) { pad.W = w; pad.H = h; }
}
function padFit() {
  const c = $("pad-canvas");
  const { w, h } = padSize();
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.max(1, Math.round(w * dpr));
  c.height = Math.max(1, Math.round(h * dpr));
  padPaper(false);
  pad.fit = fitPaper(w, h, pad.W, pad.H);
  padRedraw();
}
function padButtons() {
  const ink = hasInk(pad.items);
  $("pad-undo").disabled = pad.sending || pad.items.length === 0;
  $("pad-clear").disabled = pad.sending || !ink;
  $("pad-send").disabled = pad.sending || !ink;
  for (const b of document.querySelectorAll(".pad-color")) {
    b.setAttribute("aria-pressed", String(!pad.erase && b.dataset.color === pad.color));
  }
  $("pad-custom").parentElement.setAttribute("aria-pressed", String(!pad.erase && pad.color.startsWith("#")));
  for (const b of document.querySelectorAll(".pad-size")) {
    b.setAttribute("aria-pressed", String(b.dataset.size === pad.size));
  }
  $("pad-erase").setAttribute("aria-pressed", String(pad.erase));
}
function padPoint(e) {
  const r = $("pad-canvas").getBoundingClientRect();
  const [x, y] = toPaper(e.clientX - r.left, e.clientY - r.top, pad.fit);
  return [x, y, strokeWidth(e.pointerType, e.pressure, padWidthBase(pad.erase, pad.size))];
}

function padOpen() {
  if (!currentUser || !currentBoard || $("room-view").hidden) return;
  if (pad.board !== currentBoard) { pad.items = []; pad.board = currentBoard; }
  if (pad.items.length === 0) { pad.W = 0; pad.H = 0; }   // 빈 그림판이면 이번 화면 크기로 새 종이
  pad.filter = makePenFilter();
  pad.active = null;
  $("pad-text").value = $("chat-input").value;        // 쓰던 글을 그림판 글 칸으로 (닫으면 되돌려 놓음)
  $("pad-error").hidden = true;
  $("pad-view").hidden = false;
  document.body.classList.add("pad-open");             // 뒤 화면 스크롤 잠금 (캔버스는 touch-action: none)
  padFit();
  padButtons();
}
function padClose() {
  if ($("pad-view").hidden) return;
  pad.active = null;
  $("chat-input").value = $("pad-text").value;
  $("pad-view").hidden = true;
  document.body.classList.remove("pad-open");          // 스크롤 잠금 풂
  growInput();
  try { $("pad-open").focus(); } catch (_) { /* 무시 */ }
}

(() => {
  const c = $("pad-canvas");
  $("pad-open").addEventListener("click", padOpen);
  $("pad-close").addEventListener("click", padClose);
  for (const b of document.querySelectorAll(".pad-color")) {
    b.addEventListener("click", () => { pad.color = b.dataset.color in PAD_COLORS ? b.dataset.color : "k"; pad.erase = false; padButtons(); });
  }
  // 다른 색: 고르는 창에서 바꾸면 바로 그 색으로 (K 7708)
  const pickCustom = () => { pad.color = padColor($("pad-custom").value); if (!pad.color.startsWith("#")) pad.color = "k"; pad.erase = false; padButtons(); };
  $("pad-custom").addEventListener("input", pickCustom);
  $("pad-custom").addEventListener("change", pickCustom);
  $("pad-custom").addEventListener("click", pickCustom);   // 같은 색을 다시 고를 때도 그 색으로
  for (const b of document.querySelectorAll(".pad-size")) {
    b.addEventListener("click", () => { pad.size = b.dataset.size in PAD_SIZES ? b.dataset.size : "m"; padButtons(); });
  }
  $("pad-erase").addEventListener("click", () => { pad.erase = !pad.erase; padButtons(); });
  $("pad-undo").addEventListener("click", () => {
    if (pad.active || pad.sending) return;
    pad.items = undoItems(pad.items);
    padRedraw();
    padButtons();
  });
  $("pad-clear").addEventListener("click", () => {
    if (pad.active || pad.sending || !hasInk(pad.items)) return;
    pad.items.push({ clear: true });                   // 되돌리기로 살릴 수 있음
    padRedraw();
    padButtons();
  });

  c.addEventListener("pointerdown", (e) => {
    if (pad.sending) { e.preventDefault(); return; }   // 보내는 동안은 못 그림 (보낸 뒤 비울 때 새 줄이 같이 지워지지 않게, 지안 3)
    if (!pad.filter.accept(e.pointerType)) return;     // 펜을 쓰기 시작했으면 손바닥(touch) 무시
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (pad.active) {
      // 손바닥이 먼저 닿아 그리던 줄이 있는데 펜이 오면 그 줄은 버림
      if (pad.active.type === "touch" && e.pointerType === "pen") {
        pad.items = pad.items.filter((s) => s !== pad.active.s);
        pad.active = null;
        padRedraw();
      } else {
        return;                                        // 한 번에 한 줄만
      }
    }
    e.preventDefault();
    if (pad.items.length === 0) {                      // 첫 줄: 지금 화면 크기를 종이로 (지안 2)
      padPaper(true);
      pad.fit = fitPaper(padSize().w, padSize().h, pad.W, pad.H);
      padRedraw();
    }
    try { c.setPointerCapture(e.pointerId); } catch (_) { /* 무시 */ }
    const s = { color: pad.color, erase: pad.erase, pts: [padPoint(e)] };
    pad.items.push(s);
    pad.active = { id: e.pointerId, type: e.pointerType, s };
    drawStroke(padCtx(), s);
    padButtons();
  });
  c.addEventListener("pointermove", (e) => {
    if (!pad.active || e.pointerId !== pad.active.id) return;
    e.preventDefault();
    const list = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    const ctx = padCtx();
    strokeStyle(ctx, pad.active.s);
    for (const ev of (list.length ? list : [e])) {
      const pts = pad.active.s.pts;
      const p = padPoint(ev);
      const last = pts[pts.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.75) continue;
      pts.push(p);
      drawSeg(ctx, last, p);
    }
  });
  const end = (e) => {
    if (!pad.active || e.pointerId !== pad.active.id) return;
    try { c.releasePointerCapture(e.pointerId); } catch (_) { /* 무시 */ }
    pad.active = null;
    padButtons();
  };
  c.addEventListener("pointerup", end);
  c.addEventListener("pointercancel", end);
  c.addEventListener("contextmenu", (e) => e.preventDefault());   // 길게 누름 메뉴 막기
  window.addEventListener("resize", () => { if (!$("pad-view").hidden) padFit(); });

  // 보낼 그림: 종이 W×H 그대로(자판·회전으로 화면이 줄어도 안 잘림), 흰 바탕 PNG, 긴 변 1200 → 한도를 넘으면 900·700·500
  function padExport() {
    const W = pad.W, H = pad.H;
    const dpr = window.devicePixelRatio || 1;
    return pickFirstFit(IMG_SIDES, (side) => {
      const sz = fitSize(W * dpr, H * dpr, side);
      const oc = document.createElement("canvas");
      oc.width = sz.w;
      oc.height = sz.h;
      paint(oc.getContext("2d"), W, H, sz.w / W, pad.items);
      return oc.toDataURL("image/png");
    });
  }

  $("pad-text").addEventListener("keydown", (e) => {
    // 대화칸과 같게: Enter 보내기 · Shift+Enter 줄바꿈 · 한글 조합 중 Enter 는 보내지 않음
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      $("pad-form").requestSubmit();
    }
  });
  $("pad-form").addEventListener("submit", (e) => {
    e.preventDefault();
    // 보내는 중이면 무시: requestSubmit 은 꺼진 단추로도 보내므로 Enter 두 번 → 같은 그림 두 번을 여기서 막음 (지안 3)
    if (pad.sending || !currentUser || !currentBoard || pad.active || !hasInk(pad.items)) return;
    const err = $("pad-error");
    const text = $("pad-text").value.replace(/\s+$/, "");
    if (text.length > MAX_TEXT) {
      err.textContent = `글이 너무 길어요 (${text.length.toLocaleString()}자 / ${MAX_TEXT.toLocaleString()}자까지).`;
      err.hidden = false;
      return;
    }
    const out = padExport();
    if (!out) {
      err.textContent = "그림이 너무 커서 보낼 수 없어요 — 조금 덜어 내거나 나눠서 보내 주세요.";
      err.hidden = false;
      return;
    }
    err.hidden = true;
    pad.sending = true;
    padButtons();
    sendMsg(currentBoard, text, out.url)
      .then(() => {
        pad.items = [];
        pad.W = 0;
        pad.H = 0;
        $("pad-text").value = "";
        lastFill = null;
        $("fill-note").hidden = true;
        padClose();
        const log = $("chat-log");
        log.scrollTop = log.scrollHeight;
      })
      .catch((e2) => {
        err.textContent = isDenied(e2)
          ? "그림을 보낼 수 없어요 — 보안 규칙(그림 칸)을 바꾸기 전이거나 원장님 계정이 아니에요."
          : "보내지 못했어요. 다시 눌러 주세요.";
        err.hidden = false;
      })
      .finally(() => { pad.sending = false; padButtons(); });
  });
})();
