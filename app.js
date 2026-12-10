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
const views = ["notice-view", "login-view", "denied-view", "list-view", "room-view"];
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

// ---- 주소(#/ 또는 #/b/이름) 따라 화면 ----
function route() {
  stopView();
  const m = location.hash.match(/^#\/b\/([^/?#]+)$/);
  if (m) {
    let name = "";
    try { name = decodeURIComponent(m[1]); } catch (_) { name = ""; }
    if (BOARD_NAME.test(name)) { openRoom(name); return; }
  }
  openList();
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
    [`shiori/rooms/${key}`]: null,         // 시오리 답(replies)·칠판 내용(content)
    [`shiori/boards/${key}`]: null,        // 목록 칸(제목·시각)
    [`k_boards/${key}`]: null,             // 이름·고정·휴지통 표시
  };
}
// ---- 목록 로직 끝 ----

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

function openRoom(board) {
  currentBoard = board;
  show("room-view");
  $("room-title").textContent = board;
  $("board-ts").textContent = "";
  $("chat-error").hidden = true;
  $("room-view").classList.remove("read-only");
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
        ts: typeof v.ts === "number" ? v.ts : Date.now(),
      });
    });
    render();
  }, onReadError);
  viewUnsubs.push(listen(`k_msgs/${board}`, "k"));
  viewUnsubs.push(listen(`shiori/rooms/${board}/replies`, "s"));

  viewUnsubs.push(() => { currentBoard = null; document.title = "栞(Shiori) board"; });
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
// 칠판 → 바깥: sb-fill 에 키(w:단어 / s:문장) 를 붙일 수 있음 · sb-want(문답 다시 보내 줘)
const SB_BRIDGE =
  "<script>(function(){var P=window.parent,O='https://siwandoctor24-sys.github.io',h=null,ha=null,hk=null,last=null;" +
  "window.sb={buttons:function(l){P.postMessage({t:'sb-buttons',buttons:l},'*')}," +
  "onPress:function(f){h=f},fill:function(x,k){P.postMessage({t:'sb-fill',text:String(x),key:k?String(k):''},'*')}," +
  "onAnswers:function(f){ha=f;if(last)f(last)},onKey:function(f){hk=f}};" +
  "window.addEventListener('message',function(e){if(e.source!==P||e.origin!==O)return;var d=e.data;if(!d)return;" +
  "if(d.t==='sb-press'&&typeof d.id==='string'&&h)h(d.id);" +
  "else if(d.t==='sb-answers'&&Array.isArray(d.items)){last=d.items;if(ha)ha(d.items)}" +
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
function setBoardHtml(html) {
  const frame = $("board-frame");
  const inner = (typeof html === "string" && html.length > 0)
    ? html
    : '<p class="empty">칠판이 아직 비어 있어요.</p>';
  pendingBoard = BOARD_HEAD + inner + BOARD_TAIL;
  setTools([]);
  frame.src = FRAME_URL + "&n=" + Date.now();   // 매번 새로 띄워 옛 칠판 스크립트를 지움(# 만 바꾸면 안 새로 뜸)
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

window.addEventListener("message", (e) => {
  const frame = $("board-frame");
  if (!frame || e.source !== frame.contentWindow) return;   // 칠판 칸이 보낸 것만
  const d = e.data;
  if (!d || typeof d.t !== "string") return;
  if (d.t === "sb-ready") {
    if (pendingBoard !== null) frame.contentWindow.postMessage({ t: "sb-load", html: pendingBoard }, "*");
  } else if (d.t === "sb-want") {
    const now = Date.now();
    if (now - lastWant < 1000) return;   // 1초에 1번 (지안 6687 작은 것)
    lastWant = now;
    sendQA();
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

$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!currentUser || !currentBoard) return;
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
  push(ref(db, `k_msgs/${currentBoard}`), { text, ts: serverTimestamp(), uid: currentUser.uid })
    .then(() => { input.value = ""; lastFill = null; $("fill-note").hidden = true; growInput(); const log = $("chat-log"); log.scrollTop = log.scrollHeight; })
    .catch((e2) => {
      err.textContent = isDenied(e2) ? "이 계정으로는 보낼 수 없어요." : "보내지 못했어요. 다시 눌러 주세요.";
      err.hidden = false;
    })
    .finally(() => { btn.disabled = false; input.focus(); });
});
