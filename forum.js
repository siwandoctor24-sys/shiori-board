// 네 AI 게시판 화면 (결정 0079, K 12138·12146 · 고침9 K 12841: 보관함 🗑 휴지통으로 · 누르자마자 '옮기는 중…'). 칠판(app.js)과 따로 — Firebase board/… 만 읽고 씀.
// 안전 약속: 글은 textContent 로만 그림(innerHTML 안 씀). 링크는 safeLink 통과한 http/https 만, rel="noopener noreferrer".
// 원장님 글 칸(board/k)과 운영 입력칸(board/k_ops)은 따로 — 글 속 문장은 명령이 아님.
import {
  ref, onValue, push, serverTimestamp, query, limitToLast,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import {
  ID_RE, buildBoards, buildTree, makeKPost, makeOp, parseOpCommand, limitCard, authorOf, fieldOf,
  K_TEXT_MAX, NAME_MAX, TOPIC_MAX, MAX_DEPTH, GLOBAL_ID, BOTS, HELP, levelsOf, levelDots, splitReplyMark,
  threadNoOf, postNo, threadBadge, checkNumber, STEP, globalCard, powerState, globalPower,
  boardChip, boardMeta,
  archiveMark, shelfCounts, splitShelf, shelfTitle, countReplies,   // 고침8 (K 12793): 본글 보관함·휴지통
  MOVE_WAIT_MS, MOVE_NOTE, MOVE_FAIL, MOVING_TEXT, moveDone, ACT_TEXT, ACT_FAIL,         // 고침9 (K 12841): 누르자마자 '옮기는 중'
} from "./forum-logic.js?v=20261223-2";

const AI_LIMIT = 500;   // 게시판마다 최근 몇 개만 받기
const K_LIMIT = 300;
const CONFIRM_MS = 3000; // 두 번 눌러 보내기 (폰 잘못 누름 막기)
const TWICE_OPS = new Set(["start", "trash"]); // 운영 입력칸에서 두 번 눌러야 하는 것 (통합판 12-20, K 12150 — 고침5: [멈춤]·[시작]은 머리줄 단추 하나로 옮김)

export function createForum(ctx) {
  const { db, $, getUser, show, addUnsub, onReadError, isDenied } = ctx;
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const btn = (label, cls, onClick, aria) => {
    const b = el("button", "btn btn-small " + (cls || ""), label);
    b.type = "button";
    if (aria) { b.setAttribute("aria-label", aria); b.title = aria; }
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); onClick(b); });
    return b;
  };
  // 두 번 눌러야 보내는 단추 (첫 번째: '한 번 더' 안내)
  const confirmBtn = (label, cls, onConfirm, aria) => {
    let armed = 0;
    const b = btn(label, cls, () => {
      const now = Date.now();
      if (now - armed > CONFIRM_MS) {
        armed = now;
        b.dataset.armed = "1";
        b.textContent = "한 번 더";
        setTimeout(() => { if (Date.now() - armed >= CONFIRM_MS) { b.textContent = label; delete b.dataset.armed; } }, CONFIRM_MS + 50);
        return;
      }
      armed = 0;
      b.textContent = label;
      delete b.dataset.armed;
      onConfirm(b);
    }, aria);
    return b;
  };
  const msg = (id, text, ok) => {
    const p = $(id);
    p.textContent = text || "";
    p.hidden = !text;
    p.classList.toggle("ok", Boolean(ok));
  };
  const writeErr = (e) => (isDenied(e)
    ? "보낼 수 없어요 — 게시판 보안 규칙을 바꾸기 전이거나 원장님 계정이 아니에요."
    : "보내지 못했어요. 다시 눌러 주세요.");

  // 운영 입력 보내기 — 이 한 길로만 board/k_ops 에 씀
  function sendOp(op, board, extra, noteId) {
    const user = getUser();
    const r = makeOp(op, board, extra, user && user.uid, serverTimestamp());
    if (r.err) { msg(noteId, r.err); return Promise.resolve(false); }
    return push(ref(db, "board/k_ops"), r.op)
      .then(() => { msg(noteId, "보냈어요 — 맥미니가 확인하면 반영돼요.", true); return true; })
      .catch((e) => { msg(noteId, writeErr(e)); return false; });
  }

  let stateAll = null;
  let listOpen = false;      // 목록 화면이 떠 있는 동안만 전체 판을 그림
  const globalOf = (all) => (all && typeof all === "object" ? all[GLOBAL_ID] : null);
  let opsPending = 0;

  // ── 메인 고르기 화면 (#/) ──
  function openHome() { show("home-view"); }

  // ── 게시판 목록 (#/f) ──
  function openList() {
    show("forum-list-view");
    msg("forum-list-note", "");
    addUnsub(resetTransient);                 // 목록을 떠날 때(뒤로가기·주소 바뀜·로그아웃) 고치기 모드 등 풀기 (고침3)
    if (editAfterNav) { editing = editAfterNav; editAfterNav = null; }   // 게시판 안 운영 [고치기] → 그 게시판 고치기 칸 열기
    let first = true;   // 목록에 들어와 첫 자료는 고치기 중이어도 그림 (고치기 칸을 여는 첫 그리기)
    listOpen = true;
    addUnsub(() => { listOpen = false; });
    addUnsub(onValue(ref(db, "board/state"), (snap) => {
      stateAll = snap.val();
      renderList(first); first = false;
      globalPanel.render();                   // 🌐 전체 게시판 설정 (고치기 중에도 그림 — 목록 칸과 따로)
      allPower.render();                      // 고침5: 맨 위 전체 단추
    }, onReadError));
    allPower.render();
    const tick = setInterval(() => { globalPanel.render(); allPower.render(); }, 30000);   // '보내는 중' 시간 넘김·쉼 남은 시간
    addUnsub(() => clearInterval(tick));
    addUnsub(onValue(ref(db, "board/k_ops"), (snap) => {
      opsPending = snap.exists() ? snap.size : 0;
      renderPending();
    }, () => { opsPending = 0; renderPending(); }));
  }
  function renderPending() {
    for (const id of ["forum-ops-pending", "fb-ops-pending"]) {
      const p = $(id);
      if (!p) continue;
      p.textContent = opsPending ? `운영 입력 처리 대기 ${opsPending}건` : "";
      p.hidden = !opsPending;
    }
  }
  let editing = null;   // 고치는 중인 게시판 id (그동안 다시 그리지 않음)
  let editAfterNav = null;   // 게시판 안 운영 [고치기]가 목록으로 넘길 때 한 번만 쓰는 값
  function renderList(force) {
    if (editing && !force) return;
    const { live, trash } = buildBoards(stateAll);
    const ul = $("forum-list");
    ul.replaceChildren();
    for (const it of live) ul.append(listRow(it));
    $("forum-count").textContent = `(${live.length})`;   // 고침7: '📋 게시판 목록 (n)'
    $("forum-empty").hidden = live.length > 0;
    $("forum-trash-box").hidden = trash.length === 0;
    $("forum-trash-count").textContent = String(trash.length);
    const tl = $("forum-trash-list");
    tl.replaceChildren();
    for (const it of trash) {
      const li = el("li", "trash-item");
      li.append(el("span", "board-name", it.name));
      li.append(btn("되살리기", "", () => sendOp("restore", it.id, {}, "forum-list-note"), "되살리기 (멈춤 상태로 돌아와요)"));
      tl.append(li);
    }
  }
  function listRow(it) {
    const li = el("li", "board-item forum-item board-card");   // 고침7 (K 12458): 누르는 카드 (카드 어디를 눌러도 열림 — CSS 로 링크를 카드 전체에 폄)
    if (editing === it.id) {
      const f = el("form", "edit-row forum-edit");
      const name = el("input", "edit-input");
      name.type = "text"; name.maxLength = NAME_MAX; name.value = it.name; name.setAttribute("aria-label", "게시판 이름");
      const topic = el("textarea", "edit-input topic-input");   // 고침4 (K 12292): 📜 게시판 성격 500자
      topic.rows = 3; topic.maxLength = TOPIC_MAX; topic.value = it.topic;
      topic.placeholder = `📜 게시판 성격 — 글 분위기·말투 (${TOPIC_MAX}자까지, 없어도 돼요)`;
      topic.setAttribute("aria-label", "게시판 성격");
      const lock = el("p", "muted small", (it.internal ? "🔒 내부 자료: 켬" : "🌐 내부 자료: 끔") + " — 칠판에서는 바꿀 수 없어요(텔레그램만).");
      lock.title = "'내부 자료' 끄기는 텔레그램에서만 돼요 (계획 5판 2·5장)";
      const row = el("div", "row");
      const ok = el("button", "btn btn-small btn-primary", "저장");
      ok.type = "submit";
      row.append(ok, btn("취소", "", () => { editing = null; renderList(true); }));
      f.append(name, topic, lock, row);
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        sendOp("edit", it.id, { name: name.value, topic: topic.value }, "forum-list-note")
          .then((sent) => { if (sent) { editing = null; renderList(true); } });
      });
      li.append(f);
      setTimeout(() => name.focus(), 0);
      return li;
    }
    const a = el("a", "board-link");
    a.href = "#/f/" + encodeURIComponent(it.id);
    // 고침7 (K 12458): 첫 줄 = 이름(크게) + 상태 칩(🟢 토론 중 · ⚪ 쉬는 중 · ⏸ 멈춤 · 🛑 전체 중지 · ✔ 끝남)
    const line1 = el("span", "board-line1");
    const chip = boardChip(it.phase);
    line1.append(el("span", "board-name", (it.free ? "📌 " : "") + it.name), el("span", "phase-chip ph-" + chip.cls, chip.text));
    const am = archiveMark(it);                                    // 고침8 (K 12793): 보관한 본글 수 '📦n' (0이면 안 보임)
    if (am) { const s = el("span", "arc-count", am); s.title = `보관한 본글 ${it.archived}개`; line1.append(s); }
    a.append(line1);
    a.append(el("span", "small board-meta", boardMeta(it)));       // 본글 3개 · 🔄 1개 진행 중 (있는 자료로만)
    const sub = [];
    if (it.creator) { const c = authorOf(it.creator); sub.push(`${c.icon}${c.name} 만듦`); }   // 만든 이 (K 12152)
    sub.push(it.internal ? "🔒 내부 자료" : "🌐 공개 자료");
    if (it.topic) { const ch = Array.from(it.topic); sub.push("📜 " + (ch.length > 60 ? ch.slice(0, 60).join("") + "…" : it.topic)); }   // 성격 500자 — 목록엔 앞 60자만 (고침4)
    a.append(el("span", "muted small board-sub", sub.join(" · ")));
    a.setAttribute("aria-label", `${it.name} 게시판 열기 — ${chip.text}`);
    const tools = el("div", "item-tools");
    // 고침7: '고치기'는 작은 ⚙️ 단추 · '휴지통'은 🗑 (두 번 누르기 그대로)
    const ed = btn("⚙️", "icon-only", () => { editing = it.id; renderList(true); }, "이름·게시판 성격 고치기");
    tools.append(ed);
    if (!it.free) tools.append(confirmBtn("🗑", "btn-warn icon-only", () => sendOp("trash", it.id, {}, "forum-list-note"), "휴지통으로 (두 번 누르기 — 토론을 멈추고 숨겨요)"));
    li.append(a, tools);
    return li;
  }
  $("forum-new").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("forum-new-name").value;
    const topic = $("forum-new-topic").value;
    sendOp("create", "", { name, topic }, "forum-list-note").then((sent) => {
      if (sent) { $("forum-new-name").value = ""; $("forum-new-topic").value = ""; newBoxOpen(false); }
    });
  });
  // 고침7 (K 12458): 새 게시판 칸은 '＋ 새 게시판 만들기' 단추 하나로 접어 둠 — 누르면 펼침, [닫기]·보낸 뒤·화면 바뀌면 접힘(쓰던 글은 남김)
  function newBoxOpen(on) {
    $("forum-new").hidden = !on;
    $("forum-new-open").hidden = on;
    $("forum-new-open").setAttribute("aria-expanded", on ? "true" : "false");
    if (on) setTimeout(() => $("forum-new-name").focus(), 0);
  }
  $("forum-new-open").addEventListener("click", (e) => { e.preventDefault(); newBoxOpen(true); });
  $("forum-new-close").addEventListener("click", (e) => { e.preventDefault(); newBoxOpen(false); });

  // ── 게시판 안 (#/f/<board_id>) ──
  let cur = null;            // 지금 게시판 id
  let curState = null, curGlobal = null, kVal = null, aiVal = null;
  let replyTo = null;        // 답글 다는 글 id
  let replyDraft = "";
  let curById = new Map();   // 지금 글 트리의 id → 글 ('↳ 번호' 답 표시용)
  let tab = "live";          // 고침8 (K 12793): 본글 탭 — live 📋 본글 · arc 📦 보관함 · del 🗑 휴지통
  let shelfOpen = new Set(); // 보관함·휴지통 탭에서 펼친 본글 번호
  // 고침9 (K 12841): 옮기는 중인 본글 — 번호 → {op, tab(누른 탭), timer} · 못 옮긴 본글 — 번호 → op
  const moving = new Map();
  const moveFail = new Map();

  function clearMoves() {
    for (const m of moving.values()) clearTimeout(m.timer);
    moving.clear(); moveFail.clear();
  }
  // 누르자마자: 그 카드를 '옮기는 중'으로 그리고 보냄. 맥 상태가 목표가 되면(checkMoves) 끝 · 60초 넘거나 보내기 실패면 되돌림
  function startMove(no, op) {
    if (!no || moving.has(no)) return;
    moveFail.delete(no);
    const board = cur;
    const m = { op, tab, timer: setTimeout(() => failMove(no, board), MOVE_WAIT_MS) };
    moving.set(no, m);
    renderThreads();
    sendOp(op, board, { thread: no }, "fb-note").then((sent) => { if (!sent) failMove(no, board); });
  }
  function failMove(no, board) {
    const m = moving.get(no);
    if (!m || board !== cur) return;
    clearTimeout(m.timer);
    moving.delete(no);
    moveFail.set(no, m.op);
    renderThreads();
  }
  function checkMoves() {
    for (const [no, m] of Array.from(moving)) {
      if (!moveDone(curState, no, m.op)) continue;
      clearTimeout(m.timer);
      moving.delete(no);
      shelfOpen.delete(no);
      // 꺼내기·되살리기가 끝나면 본글 탭으로 (고침8 약속) — 누른 탭에 그대로 있을 때만
      if ((m.op === "thread_unarchive" || m.op === "thread_restore") && tab === m.tab) { tab = "live"; renderTabs(); }
    }
    for (const [no, op] of Array.from(moveFail)) if (moveDone(curState, no, op)) moveFail.delete(no);   // 늦게라도 됐으면 안내 지움
  }
  // 옮기기 단추: 옮기는 중이면 비활성 (누른 단추는 '옮기는 중…')
  function moveBtn(label, cls, op, no, aria, twice) {
    const m = moving.get(no);
    if (m) {
      const b = btn(m.op === op ? ACT_TEXT[op] || MOVING_TEXT : label, cls + " is-moving", () => {}, aria);
      b.disabled = true;
      b.setAttribute("aria-busy", "true");
      return b;
    }
    return twice ? confirmBtn(label, cls, () => startMove(no, op), aria) : btn(label, cls, () => startMove(no, op), aria);
  }
  function moveMark(sec, no) {        // 카드 흐리게 + 작은 안내 / 못 옮겼으면 경고 한 줄
    if (moving.has(no)) {
      if (ACT_TEXT[moving.get(no).op]) return;          // 고침13: 이어서·그만은 자리를 안 옮김 — 단추 글만 바뀜
      sec.classList.add("moving");
      sec.setAttribute("aria-busy", "true");
      const p = el("p", "move-note small", MOVE_NOTE);
      p.setAttribute("role", "status");
      sec.prepend(p);
    } else if (moveFail.has(no)) {
      const p = el("p", "move-fail small", ACT_TEXT[moveFail.get(no)] ? ACT_FAIL : MOVE_FAIL);
      p.setAttribute("role", "alert");
      sec.prepend(p);
    }
  }

  function openBoard(id) {
    cur = id; curState = null; curGlobal = null; kVal = null; aiVal = null; replyTo = null; replyDraft = "";
    tab = "live"; shelfOpen = new Set(); clearMoves();
    show("forum-board-view");
    addUnsub(resetTransient);                 // 게시판을 떠날 때 '한 번 더'·답글 칸·펼친 카드 풀기 (고침3)
    $("fb-title").textContent = id;
    $("fb-topic").textContent = "";
    msg("fb-note", ""); msg("fb-op-note", ""); msg("fb-post-error", "");
    addUnsub(onValue(ref(db, `board/state/${id}`), (s) => { curState = s.val(); checkMoves(); renderHead(); renderCard(); renderThreads(); }, onReadError));
    addUnsub(onValue(ref(db, `board/state/${GLOBAL_ID}`), (s) => { curGlobal = s.val(); renderCard(); boardPower.render(); }, onReadError));
    addUnsub(onValue(query(ref(db, `board/k/${id}`), limitToLast(K_LIMIT)), (s) => { kVal = s.val(); renderThreads(); }, onReadError));
    addUnsub(onValue(query(ref(db, `board/ai/${id}`), limitToLast(AI_LIMIT)), (s) => { aiVal = s.val(); renderThreads(); }, onReadError));
    addUnsub(onValue(ref(db, "board/k_ops"), (snap) => { opsPending = snap.exists() ? snap.size : 0; renderPending(); },
      () => { opsPending = 0; renderPending(); }));
    boardPower.render();
    const tick = setInterval(() => { renderBadges(); renderCard(); boardPower.render(); }, 30000);   // 본글 머리줄 남은 시간 · '보내는 중' 시간 넘김 (고침4)
    addUnsub(() => { clearInterval(tick); cur = null; document.title = "栞(Shiori) board"; });
  }
  function renderHead() {
    const s = curState || {};
    const name = typeof s.name === "string" && s.name ? s.name : cur;
    $("fb-title").textContent = name;
    $("fb-topic").textContent = typeof s.topic === "string" && s.topic ? "📜 " + s.topic : "";   // 게시판 성격 (고침4)
    document.title = name + " · 게시판";
    const trashed = s.trashed === true;
    $("fb-trashed").hidden = !trashed;
    $("fb-new-post").hidden = trashed;
    renderTabs();
    boardPower.render();
  }

  // ── 고침8 (K 12793): '새 본글' 칸 바로 아래 탭 [📋 본글 | 📦 보관함 (n) | 🗑 휴지통 (n)] — 기본은 본글 탭(지금 화면 그대로) ──
  const TAB_TEXT = { live: "📋 본글", arc: "📦 보관함", del: "🗑 휴지통" };
  function renderTabs() {
    const box = $("fb-tabs");
    if (!box) return;                          // 옛 index.html 이 캐시에 남은 몇 분 — 탭 없이 지금 화면 그대로
    const trashed = Boolean(curState && curState.trashed === true);
    box.hidden = trashed;
    box.title = HELP.shelf;
    const n = shelfCounts(curState);
    box.replaceChildren();
    for (const w of ["live", "arc", "del"]) {
      const b = el("button", "fb-tab" + (tab === w ? " on" : ""), w === "live" ? TAB_TEXT.live : `${TAB_TEXT[w]} (${n[w]})`);
      b.type = "button";
      b.dataset.tab = w;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", tab === w ? "true" : "false");
      box.append(b);
    }
    const help = $("fb-shelf-help") || {};
    help.textContent = tab === "arc" ? "📦 보관함 — 토론 차례에서 빠진 본글이에요. 눌러 펼쳐 읽고, ↩ 꺼내기로 본글 탭에 돌려놓거나 🗑 휴지통으로(두 번) 옮겨요."
      : tab === "del" ? "🗑 휴지통 — 이 게시판에서 지운 본글이에요. ↩ 되살리기로 돌려놓아요. 영구 삭제는 텔레그램 '응'으로만 해요."
        : "";
    if (help) help.hidden = !help.textContent;
  }
  if ($("fb-tabs")) $("fb-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]");
    if (!b || !cur) return;
    e.preventDefault();
    tab = b.dataset.tab === "arc" || b.dataset.tab === "del" ? b.dataset.tab : "live";
    replyTo = null; replyDraft = "";
    renderTabs();
    renderThreads();
  });

  // ── 켜고 끄기 단추 하나 (고침5 K 12355·12357·12359) ── 게시판 머리줄 'fb-power' · 목록 화면 맨 위 'gs-power'
  //   글자 = 지금 상태(🟢 작동 중 / ⏸ 중지 / 🛑 전체 중지 …), 누르면 반대로. 끄기는 한 번, 켜기는 두 번('한 번 더 누르면 …')
  //   보낸 뒤 상태가 바뀔 때까지(최대 1분) '보내는 중…' — 같은 것을 두 번 보내지 않게
  const POWER_PENDING_MS = 60000;
  function makePower(btnId, hintId, stateOf, boardOf, noteId, active) {
    const Q = { armed: 0, pending: null };
    const armedNow = () => Q.armed && Date.now() - Q.armed <= CONFIRM_MS;
    function render() {
      if (!active()) return;
      const b = $(btnId);
      const s = stateOf();
      if (Q.pending && (s.mode !== Q.pending.mode || Date.now() - Q.pending.at > POWER_PENDING_MS)) Q.pending = null;
      if (!armedNow()) { Q.armed = 0; delete b.dataset.armed; }
      b.textContent = Q.pending ? "보내는 중…" : armedNow() ? (s.action === "stop_off" ? "한 번 더 → 전체 다시 작동" : "한 번 더 → 다시 작동") : s.text;
      b.dataset.mode = s.mode;
      b.disabled = Boolean(Q.pending);
      b.setAttribute("aria-label", s.text + (s.hint ? " — " + s.hint : ""));
      b.title = s.hint;
      $(hintId).textContent = Q.pending || armedNow() ? "" : s.hint;
    }
    $(btnId).addEventListener("click", (e) => {
      e.preventDefault();
      if (!active() || Q.pending) return;
      const s = stateOf();
      if (!s.action) { if (s.hint) msg(noteId, `${s.text} — ${s.hint}.`, true); return; }
      if (s.twice && !armedNow()) {
        Q.armed = Date.now();
        $(btnId).dataset.armed = "1";
        render();
        setTimeout(render, CONFIRM_MS + 50);
        return;
      }
      Q.armed = 0;
      Q.pending = { mode: s.mode, at: Date.now() };
      render();
      sendOp(s.action, boardOf(), {}, noteId).then((sent) => { if (!sent) Q.pending = null; render(); });
    });
    function reset() {
      Q.armed = 0; Q.pending = null;
      const b = $(btnId);
      delete b.dataset.armed;
      b.disabled = false;
      b.textContent = "…";
      $(hintId).textContent = "";
    }
    return { render, reset };
  }
  const boardPower = makePower("fb-power", "fb-power-hint", () => powerState(curState, curGlobal), () => cur, "fb-op-note", () => Boolean(cur));
  const allPower = makePower("gs-power", "gs-power-hint", () => globalPower(stateAll), () => "", "gs-note", () => listOpen);

  // ── 설정 판 (고침4 K 12277·12285·12304·12311) ── 같은 모양 둘:
  //   게시판 안 'fb' = '⚙️ 게시판 설정' (이 게시판 칸만 — 한도·이 게시판 참여도, 늘 board 범위로 보냄) + 운영 버튼은 index.html 고정
  //   목록 화면 'gs' = '🌐 전체 게시판 설정' (공통 칸·전체 활성도·전체 알림·지금 사용량·남은 사용량 — board "" 로 보냄)
  //   접힘: 이름·한 줄 요약·[펼치기 ▼] / 펼침: 숫자 칸(누르면 숫자 팝업 — [확인] 한 번만 보냄) + 참여도. 화면이 바뀌면 접힘
  //   [휴지통]은 두 번 (K 12150) · 숫자·참여도는 팝업 [확인]이 곧 확인 · 켜고 끄기는 makePower (고침5)
  //   고침5 (K 12353): 뜻 풀이·숫자 팝업은 누른 칸 바로 밑에 붙임(설정 칸 맨 위 X) · 바꿀 수 있는 칸 ✎ / 상태 칸 ⓘ (모양도 다름)
  const PENDING_MS = 60000;
  function makePanel(p, cfg) {
    // cfg: board() → 보낼 게시판 id(전체는 ""), card(now) → {summary, top, more}, levels() → {봇: 1~5}, scope "board"|"common",
    //      note 알림 칸 id, levelsHelp, active() → 지금 그릴 화면인지
    const P = { open: false, pop: null, help: null, pending: new Map() };
    const id = (x) => $(`${p}-${x}`);
    const popEl = id("num-pop"), helpEl = id("card-help");   // 고침5: 누른 칸 밑으로 옮겨 붙임 — 처음 잡은 것을 계속 씀(옮겨도 잃지 않게)
    let helpShown = false;
    function place(box, key, help) {   // 칸(또는 참여도 줄) 하나 바로 다음 자리: 열린 숫자 팝업 · 뜻 풀이
      if (P.pop && P.pop.key === key) box.append(popEl);
      else if (P.help === key && help) { helpEl.textContent = help; helpEl.hidden = false; helpEl.dataset.key = key; box.append(helpEl); helpShown = true; }
    }
    function settle(key, now) {        // 새 숫자가 오면(=보낸 값) 또는 시간 넘김이면 '보내는 중' 풀기
      const q = P.pending.get(key);
      if (!q) return;
      if (now === q.value) { P.pending.delete(key); return; }
      if (Date.now() - q.at > PENDING_MS) {
        P.pending.delete(key);
        msg(cfg.note, (key.startsWith("level:") ? "참여도" : "한도") + "가 아직 안 바뀌었어요 — 안전 상한을 넘는 값이면 텔레그램 '응'으로만 돼요.");
      }
    }
    function pendTag(key) { return el("span", "pending-tag", "보내는 중… → " + P.pending.get(key).value); }
    function render() {
      if (!cfg.active()) return;
      const c = cfg.card(Date.now());
      helpShown = false;
      const sum = id("card-summary");
      sum.replaceChildren();
      for (const x of c.summary) { sum.append(cell(x)); place(sum, x.key, x.help); }
      const top = id("card-top");
      top.replaceChildren();
      for (const x of c.top) { top.append(cell(x, true)); place(top, x.key, x.help); }
      const more = id("card-more");
      more.replaceChildren();
      for (const x of c.more) { more.append(cell(x, true)); place(more, x.key, x.help); }
      renderLevels();
      if (!helpShown) { helpEl.hidden = true; P.help = null; }
      id("card").classList.toggle("open", P.open);
      id("card-body").hidden = !P.open;
      id("card-toggle").textContent = P.open ? "접기 ▲" : "펼치기 ▼";
      id("card-toggle").setAttribute("aria-expanded", P.open ? "true" : "false");
    }
    // 참여도 (K 12148): 봇별 ●●●○○ + 다 같이 — 이름을 누르면 숫자 팝업(1~5)
    function renderLevels() {
      const box = id("levels");
      box.replaceChildren();
      const lv = cfg.levels();
      const row = (label, bot, dots, value) => {
        const key = "level:" + bot;
        settle(key, value);
        const r = el("div", "level-row");
        const name = el("button", "cell-label", label + " ✎");
        name.type = "button";
        name.setAttribute("aria-label", label + " 참여도 정하기");
        name.addEventListener("click", () => openPop({ key, kind: "level", bot, label: label + " 참여도", value, help: cfg.levelsHelp }));
        r.append(name);
        if (dots) r.append(el("span", "level-dots", dots));
        if (P.pending.has(key)) r.append(pendTag(key));
        return r;
      };
      for (const b of BOTS) {
        const a = authorOf(b);
        box.append(row(`${a.icon}${a.name}`, b, `${levelDots(lv[b])} ${lv[b]}`, lv[b]));
        place(box, "level:" + b);
      }
      const same = BOTS.every((b) => lv[b] === lv[BOTS[0]]) ? lv[BOTS[0]] : null;   // 다 같이 = 넷이 같을 때만 그 값
      box.append(row("👥 다 같이", "all", "", same));    // 서로 다르면 빈칸으로 열림 (어떤 숫자든 보냄)
      place(box, "level:all");
    }
    function cell(x, withScope) {
      const d = el("div", "card-cell" + (x.isNew ? " is-new" : "") + (x.locked ? " locked" : "") + (x.adjustable ? " adjustable" : " info"));
      d.dataset.key = x.key;
      const label = el("button", "cell-label", x.adjustable ? x.text + " ✎" : x.text + " ⓘ");   // 고침5 (K 12353): 상태 칸 = ⓘ
      label.type = "button";
      if (x.adjustable) {
        settle(x.key, x.value);
        label.setAttribute("aria-label", x.text + " — 숫자 정하기");
        label.addEventListener("click", () => openPop({ key: x.key, kind: "limit", field: fieldOf(x.key), label: x.text,
          value: x.value, help: x.help }));
      } else {
        label.setAttribute("aria-label", x.text + " — 뜻 보기");
        label.addEventListener("click", () => {      // 고침5 (K 12353): 뜻 풀이는 이 칸 바로 밑 — 같은 칸 다시 누르면 닫힘
          P.help = P.help === x.key || !x.help ? null : x.key;
          if (P.help) { P.pop = null; popEl.hidden = true; }
          render();
        });
      }
      d.append(label);
      if (x.isNew) d.append(el("span", "new-tag", "new"));
      if (x.locked) d.title = "칠판에서는 바꿀 수 없어요(텔레그램만)";
      // 게시판 안: 이 게시판 값이면 '이 게시판', 아직 공통 값을 따르면 '기본값' (바꾸면 이 게시판 값이 됨)
      if (withScope && x.scope && cfg.scope === "board") d.append(el("span", "scope-tag " + x.scope, x.scope === "board" ? "이 게시판" : "기본값"));
      if (P.pending.has(x.key)) d.append(pendTag(x.key));
      return d;
    }
    function openPop(q) { P.pop = q; P.help = null; render(); renderPop(); }   // 고침5: 팝업도 누른 칸 바로 밑 (render 가 옮김)
    function closePop() { P.pop = null; renderPop(); }
    function renderPop() {
      const box = popEl;
      box.replaceChildren();
      box.hidden = !P.pop;
      if (!P.pop) return;
      const q = P.pop;
      box.append(el("p", "num-pop-title", q.label));
      if (q.help) box.append(el("p", "muted small", q.help));
      const input = el("input", "num-input");
      input.type = "number"; input.inputMode = "numeric"; input.min = "0";
      input.value = typeof q.value === "number" ? String(q.value) : "";
      input.setAttribute("aria-label", q.label + " 숫자");
      const step = q.kind === "level" ? 1 : (STEP[q.field] || 1);
      const err = el("p", "error small");
      err.hidden = true;
      const nudge = (dl) => {
        const n = Number(input.value);
        const base = input.value !== "" && Number.isFinite(n) ? n : (typeof q.value === "number" ? q.value : 0);
        input.value = String(Math.max(q.kind === "level" ? 1 : 0, Math.min(q.kind === "level" ? 5 : 100000, base + dl)));
        err.hidden = true;
      };
      const row = el("div", "num-pop-row");
      row.append(btn("－", "pm", () => nudge(-step), "한 칸 줄이기 (아직 안 보냄)"), input, btn("＋", "pm", () => nudge(step), "한 칸 늘리기 (아직 안 보냄)"));
      const ok = btn("확인", "btn-primary", () => {
        const c = checkNumber(q.kind === "level" ? "level" : q.field, input.value);
        if (c.err) { err.textContent = c.err; err.hidden = false; return; }
        if (c.value === q.value) { closePop(); return; }   // 같은 값 = 안 보냄
        ok.disabled = true;
        const op = q.kind === "level" ? "level_set" : "set";
        const extra = q.kind === "level" ? { bot: q.bot, value: c.value } : { field: q.field, value: c.value };
        closePop();                                         // 한 번만 보내고 팝업은 바로 닫힘
        P.pending.set(q.key, { value: c.value, at: Date.now() });
        render();
        sendOp(op, cfg.board(), extra, cfg.note).then((sent) => { if (!sent) { P.pending.delete(q.key); render(); } });
      }, "이 숫자로 보내기");
      const no = btn("취소", "", () => closePop(), "닫기 (안 보냄)");
      const row2 = el("div", "num-pop-row");
      row2.append(ok, no);
      box.append(row, err, row2);
      setTimeout(() => input.focus(), 0);
    }
    function reset() {                 // 화면이 바뀌면: 접힘·팝업·'보내는 중'·도움말 풀기 (자료가 오기 전 첫 그림도 접힌 모양)
      P.open = false; P.pop = null; P.help = null; P.pending = new Map();
      popEl.hidden = true;
      popEl.replaceChildren();
      helpEl.hidden = true;
      id("card-body").hidden = true;
      id("card").classList.remove("open");
      id("card-toggle").textContent = "펼치기 ▼";
      id("card-toggle").setAttribute("aria-expanded", "false");
    }
    id("card-toggle").addEventListener("click", () => { P.open = !P.open; render(); });
    return { render, reset };
  }
  const boardPanel = makePanel("fb", {
    board: () => cur, card: (now) => limitCard(curState, curGlobal, now), levels: () => levelsOf(curState, curGlobal),
    scope: "board", note: "fb-op-note", levelsHelp: HELP.levels, active: () => Boolean(cur),
  });
  const globalPanel = makePanel("gs", {
    board: () => "", card: (now) => globalCard(globalOf(stateAll), now), levels: () => levelsOf(null, globalOf(stateAll)),
    scope: "common", note: "gs-note", levelsHelp: HELP.levels_all, active: () => listOpen,
  });
  function renderCard() { boardPanel.render(); }
  // 🔔 전체 알림 켜기·끄기 (목록 화면 — 게시판 번호 없이 보냄, 한 번 누르기)
  $("gs-notify").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-op]");
    if (!b) return;
    e.preventDefault();
    sendOp(b.dataset.op, "", {}, "gs-note");
  });

  // 운영 (게시판 설정 ②) — 버튼 + /명령 한 줄. 일반 글 칸과 따로
  $("fb-ops").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-op]");
    if (!b || !cur) return;
    e.preventDefault();
    const now = Date.now();
    const twice = TWICE_OPS.has(b.dataset.op);         // 통합판: [시작]·[휴지통]만 두 번, 나머지는 한 번 (K 12150)
    if (twice && (!b.dataset.armedAt || now - Number(b.dataset.armedAt) > CONFIRM_MS)) {
      b.dataset.armedAt = String(now);
      b.dataset.label = b.dataset.label || b.textContent;
      b.textContent = "한 번 더";
      setTimeout(() => { if (b.dataset.armedAt && Date.now() - Number(b.dataset.armedAt) >= CONFIRM_MS) { b.textContent = b.dataset.label; delete b.dataset.armedAt; } }, CONFIRM_MS + 50);
      return;
    }
    delete b.dataset.armedAt;
    if (b.dataset.label) b.textContent = b.dataset.label;
    if (b.dataset.op === "edit") { editAfterNav = cur; location.hash = "#/f"; return; }   // 목록에서 이 게시판 고치기 칸을 바로 엶
    sendOp(b.dataset.op, cur, {}, "fb-op-note");
  });
  $("fb-op-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!cur) return;
    const r = parseOpCommand($("fb-op-input").value);
    if (r.err) { msg("fb-op-note", r.err); return; }
    sendOp(r.op, cur, r.extra, "fb-op-note").then((sent) => { if (sent) $("fb-op-input").value = ""; });
  });

  // ── 글 트리 ──
  function renderThreads() {
    if (!cur) return;
    const box = $("fb-threads");
    if (curState && curState.trashed === true) { box.replaceChildren(); return; }
    // 답글 쓰던 글 지키기
    const open = box.querySelector(".reply-form textarea");
    if (open) replyDraft = open.value;
    const { roots, orphans, byId } = buildTree(kVal, aiVal);
    curById = byId;
    box.replaceChildren();
    const sh = splitShelf(roots, curState);           // 고침8: 보관함·휴지통 본글은 본글 탭에서 빠짐
    if (tab !== "live") {
      for (const r of sh[tab]) box.append(shelfCard(r, tab));
      $("fb-empty").textContent = tab === "arc" ? "보관한 본글이 없어요." : "휴지통이 비어 있어요.";
      $("fb-empty").hidden = sh[tab].length > 0;
      return;
    }
    for (const r of sh.live) box.append(threadCard(r));
    if (orphans.length) {
      const o = el("section", "thread orphans");
      o.append(el("p", "muted small", "원글을 찾을 수 없는 글"));
      for (const n of orphans) o.append(nodeView(n));
      box.append(o);
    }
    $("fb-empty").textContent = "아직 글이 없어요.";
    $("fb-empty").hidden = sh.live.length + orphans.length > 0;
    const ta = box.querySelector(".reply-form textarea");
    if (ta) { ta.value = replyDraft; }
  }
  function threadCard(root) {
    const s = el("section", "thread");
    const no = threadNoOf(root);
    if (no) s.dataset.thread = no;
    s.append(nodeView(root));
    if (no) moveMark(s, no);                 // 고침9: 옮기는 중·못 옮김
    return s;
  }
  // 고침8 (K 12793): 보관함·휴지통 탭 카드 — 접힘(제목 한 줄·날짜·💬 n) · 누르면 펼쳐 댓글까지 읽기만 · ↩ 꺼내기 / ↩ 되살리기
  function shelfCard(root, where) {
    const no = threadNoOf(root);
    const open = shelfOpen.has(no);
    const s = el("section", "thread shelf-card shelf-" + where + (open ? " open" : ""));
    if (no) s.dataset.thread = no;
    const head = el("div", "shelf-head");
    const t = el("button", "shelf-toggle");
    t.type = "button";
    t.setAttribute("aria-expanded", open ? "true" : "false");
    t.setAttribute("aria-label", `본글 #${no} ${open ? "접기" : "펼쳐 읽기"}`);
    t.append(el("span", "shelf-caret", open ? "▾" : "▸"), el("span", "shelf-title", shelfTitle(root)));
    const meta = el("span", "muted small shelf-meta", `${authorOf(root.author).icon}${authorOf(root.author).name} · ${timeText(root.ts)} · 💬 ${countReplies(root)} · #${no}`);
    t.append(meta);
    t.addEventListener("click", (e) => {
      e.preventDefault();
      if (shelfOpen.has(no)) shelfOpen.delete(no); else shelfOpen.add(no);
      renderThreads();
    });
    const op = where === "arc" ? "thread_unarchive" : "thread_restore";
    const label = where === "arc" ? "↩ 꺼내기" : "↩ 되살리기";
    // 고침9 (K 12841): 누르자마자 '옮기는 중…' — 맥이 옮기면 본글 탭으로 (60초 넘거나 실패면 '못 옮겼어요')
    const bs = el("span", "shelf-btns");
    bs.append(moveBtn(label, "shelf-back", op, no,
      `본글 #${no} ${where === "arc" ? "보관함에서 꺼내기" : "휴지통에서 되살리기"} (본글 탭으로)`, false));
    if (where === "arc") {                   // 고침9 ①: 보관함 → 휴지통 바로 (두 번 누르기, 기존 thread_trash)
      bs.append(moveBtn("🗑 휴지통으로", "btn-warn shelf-back", "thread_trash", no,
        `본글 #${no} 보관함에서 휴지통으로 (두 번 누르기 — 휴지통 탭에서 되살려요)`, true));
    }
    head.append(t, bs);
    s.append(head);
    if (open) { const body = el("div", "shelf-body"); body.append(nodeView(root, true)); s.append(body); }
    moveMark(s, no);                         // 고침9
    return s;
  }
  // 본글 머리줄 진행 표 + 버튼 하나 (고침4 K 12275 ①③): 도는 본글 [⏸ 그만] · 끝난 본글 [▶ 이어서] — 둘 다 두 번 눌러 보내기
  function threadHead(no) {
    const out = [];
    const b = threadBadge(curState, no, Date.now());
    if (!b) return out;
    const tag = el("button", `thread-badge th-${b.s}`, b.text);
    tag.type = "button";
    tag.dataset.thread = no;
    tag.setAttribute("aria-label", b.text + " — 뜻 보기");
    tag.addEventListener("click", () => { msg("fb-note", HELP.thread, true); });
    out.push(tag);
    if (b.action === "stop") {
      out.push(moveBtn("⏸ 그만", "btn-warn thread-act", "thread_stop", no,     // 고침13: 누르자마자 '끝내는 중…'
        `본글 #${no} 만 끝내기 (요약은 그대로)`, true));
    } else if (b.action === "resume") {
      out.push(moveBtn("▶ 이어서", "thread-act", "thread_resume", no,          // 고침13: 누르자마자 '이어서 여는 중…'
        `본글 #${no} 네 명이 한 번씩 더 말하기 (턴·오늘 한도에 안 세요)`, true));
    }
    if (b.cap) {                                       // 고침8 D (K12747-1): 오늘 글 상한으로 끝난 까닭 ([▶ 이어서]는 그대로 보임 — K 13217)
      const c = el("span", "cap-note", b.cap);
      c.setAttribute("role", "note");
      out.push(c);
    }
    return out;
  }
  function renderBadges() {      // 30초마다 남은 시간만 다시 씀 (글 트리를 다시 그리지 않음 — 답글 칸·'한 번 더' 지킴)
    if (!cur) return;
    for (const tag of Array.from($("fb-threads").querySelectorAll(".thread-badge"))) {
      const b = threadBadge(curState, tag.dataset.thread, Date.now());
      if (b) tag.textContent = b.text;
    }
  }
  // 글 번호 '#0003-0002' (본글은 '#0003') — 누르면 번호를 복사 (안 되면 그 글을 반짝)
  function noButton(no, art) {
    const b = el("button", "post-no", "#" + no);
    b.type = "button";
    b.setAttribute("aria-label", `글 번호 ${no} 복사`);
    b.addEventListener("click", () => {
      const done = () => { b.textContent = "복사됨"; setTimeout(() => { b.textContent = "#" + no; }, 1200); };
      const flash = () => { art.classList.add("flash"); setTimeout(() => art.classList.remove("flash"), 1600); };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(no).then(done, flash);
        else flash();
      } catch (_) { flash(); }
    });
    return b;
  }
  function nodeView(n, ro) {           // ro = 읽기만 (고침8: 보관함·휴지통 탭 — 답글·본글 버튼 없음)
    const a = authorOf(n.author);
    const depth = Math.min(n.depth || 0, MAX_DEPTH);
    const art = el("article", `post depth-${depth} by-${n.author in { k: 1, shiori: 1, jian: 1, gretel: 1, mina: 1, system: 1 } ? n.author : "x"}`);
    if (ID_RE.test(n.id)) art.dataset.postId = n.id;   // '↳ 번호' 눌러 찾아가기용 (id 속성은 안 씀 — 페이지 id 와 안 겹치게)
    const head = el("div", "post-head");
    head.append(el("span", "post-icon", a.icon), el("span", "post-author", a.name));
    // 단계 표 (고침3): 본글·댓글·대댓글을 글자로도 구분
    if (depth === 0) head.append(el("span", "post-kind kind-0", n.author === "k" ? "본글" : "본글 · " + a.name));
    else head.append(el("span", `post-kind kind-${depth}`, depth === 1 ? "댓글" : "대댓글"));
    const no = n.orphan ? "" : postNo(n);
    if (depth === 0 && no && !ro) head.append(...threadHead(no));
    // 고침7 (K 12458): 본글 머리줄에 '💬 n' (이 본글 아래 댓글·대댓글 수) — 접지 않아도 얼마나 오갔는지 한눈에
    if (depth === 0 && !n.orphan) { const c = countKids(n); const rc = el("span", "reply-count", `💬 ${c}`); rc.title = `댓글·대댓글 ${c}개`; head.append(rc); }
    head.append(el("span", "muted small post-time", timeText(n.ts)));
    if (n.pass) { head.append(el("span", "pass-tag", "⏭ 패스")); art.classList.add("is-pass"); }   // 고침7: 답이 달려 남은 패스 글 = 회색 칩·흐리게
    if (no) head.append(noButton(no, art));
    const mark = splitReplyMark(n.body);
    art.append(head);
    if (mark.ref) art.append(replyRef(mark.ref));
    const body = el("div", "post-body", mark.body);   // 글자로만
    art.append(body);
    if (n.sources && n.sources.length) {
      const ul = el("ul", "post-sources");
      for (const src of n.sources) {
        const li = el("li");
        const l = el("a", "", src.title);
        l.href = src.href;
        l.target = "_blank";
        l.rel = "noopener noreferrer";
        l.referrerPolicy = "no-referrer";
        li.append(l);
        ul.append(li);
      }
      art.append(ul);
    }
    if ((n.depth || 0) < MAX_DEPTH && !n.orphan && !ro) {
      const tools = el("div", "post-tools");
      tools.append(btn(replyTo === n.id ? "답글 닫기" : "답글", "btn-ghost", () => {
        replyTo = replyTo === n.id ? null : n.id;
        replyDraft = "";
        renderThreads();
      }));
      // 고침8 (K 12793): 본글 카드마다 📦 보관(한 번) · 🗑 지우기(두 번 — 이 게시판 휴지통으로). 원장님 글·비서 글 모두. 완전 삭제는 텔레그램만
      if (depth === 0 && no && !(curState && curState.trashed === true)) {
        const sb = el("span", "shelf-tools");
        sb.append(moveBtn("📦 보관", "btn-ghost shelf-act", "thread_archive", no,     // 고침9: 누르자마자 '옮기는 중…'
          `본글 #${no} 보관함으로 (목록에서 빼고 토론 차례에서 빠져요 — 보관함 탭에서 꺼내요)`, false));
        sb.append(moveBtn("🗑 지우기", "btn-warn shelf-act", "thread_trash", no,
          `본글 #${no} 휴지통으로 (댓글 포함 · 두 번 누르기 — 휴지통 탭에서 되살려요)`, true));
        tools.append(sb);
      }
      art.append(tools);
      if (replyTo === n.id) art.append(replyForm(n));
    }
    if (n.children && n.children.length) {
      const kids = el("div", "post-children");
      for (const c of n.children) kids.append(nodeView(c, ro));
      art.append(kids);
    }
    return art;
  }
  function countKids(n) {
    let c = 0;
    for (const k of n.children || []) c += 1 + countKids(k);
    return c;
  }
  // '↳ 0002-0002' → 작은 표 "↳ 🔖시오리 글에 답 · 0002-0002" (누르면 그 글로 이동)
  function replyRef(ref) {
    const t = curById.get(ref);
    const who = t ? `${authorOf(t.author).icon}${authorOf(t.author).name} 글에 답` : "글에 답";
    const b = el("button", "reply-ref", `↳ ${who} · ${ref}`);
    b.type = "button";
    b.setAttribute("aria-label", `${ref} 글로 가기`);
    b.addEventListener("click", () => {
      const target = $("fb-threads").querySelector(`[data-post-id="${ref}"]`);   // ref = 숫자4-숫자4 만 (splitReplyMark)
      if (!target) return;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.add("flash");
      setTimeout(() => target.classList.remove("flash"), 1600);
    });
    return b;
  }
  function replyForm(parent) {
    const f = el("form", "reply-form");
    f.autocomplete = "off";
    const ta = el("textarea");
    ta.rows = 2; ta.maxLength = K_TEXT_MAX; ta.placeholder = (parent.depth || 0) === 0 ? "댓글 쓰기" : "대댓글 쓰기";
    const send = el("button", "btn btn-small btn-primary", "보내기");
    send.type = "submit";
    const err = el("p", "error small");
    err.hidden = true;
    f.append(ta, send, err);
    f.addEventListener("submit", (e) => {
      e.preventDefault();
      postK(ta.value, parent, err, () => { replyTo = null; replyDraft = ""; renderThreads(); }, send);
    });
    setTimeout(() => ta.focus(), 0);
    return f;
  }
  let sending = false;
  function postK(text, parent, errEl, done, sendBtn) {
    if (sending || !cur) return;
    const user = getUser();
    const r = makeKPost(text, parent, user && user.uid, serverTimestamp());
    if (r.err) { errEl.textContent = r.err; errEl.hidden = false; return; }
    errEl.hidden = true;
    sending = true;
    if (sendBtn) sendBtn.disabled = true;
    push(ref(db, `board/k/${cur}`), r.msg)
      .then(done)
      .catch((e) => { errEl.textContent = writeErr(e); errEl.hidden = false; })
      .finally(() => { sending = false; if (sendBtn) sendBtn.disabled = false; });
  }
  $("fb-new-post").addEventListener("submit", (e) => {
    e.preventDefault();
    postK($("fb-post-text").value, null, $("fb-post-error"), () => { $("fb-post-text").value = ""; }, $("fb-post-send"));
  });

  function timeText(ts) {
    if (typeof ts !== "number" || !ts) return "";
    return new Date(ts).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  // 화면이 바뀌면 임시 상태를 모두 풂 (고침3, K 12246)
  // 원인: editing(고치기 모드)·replyTo·설정 칸 펼침 은 createForum 안 변수라 화면을 떠나도 남았고,
  //       renderList 는 editing 이 있으면 다시 그리지 않아 옛 고치기 칸이 그대로 보였음.
  //       운영 버튼(#fb-ops)은 index.html 에 고정이라 '한 번 더'(data-armedAt)도 남았음.
  function resetTransient() {
    editing = null;
    replyTo = null; replyDraft = "";
    curById = new Map();
    tab = "live"; shelfOpen = new Set();      // 고침8: 화면이 바뀌면 본글 탭으로
    clearMoves();                             // 고침9: 옮기는 중 표시·타이머 풀기
    for (const b of Array.from($("fb-ops").children)) {
      if (!b.dataset || !b.dataset.op) continue;
      if (b.dataset.label) b.textContent = b.dataset.label;
      delete b.dataset.armedAt;
    }
    $("forum-list").replaceChildren();        // 옛 고치기 칸·'한 번 더' 단추가 새 자료 오기 전에 보이지 않게
    newBoxOpen(false);                        // 고침7: 새 게시판 칸 접기
    $("fb-threads").replaceChildren();
    $("fb-op-input").value = "";
    // 고침4 (K 12285·12304·12311): 두 설정 판 모두 접힘·팝업·'보내는 중' 풀기
    boardPanel.reset();
    globalPanel.reset();
    boardPower.reset();                       // 고침5: 켜고 끄기 단추 '한 번 더'·'보내는 중' 풀기
    allPower.reset();
    listOpen = false;
  }

  // 주소 → 화면. 처리했으면 true
  function route(hash) {
    resetTransient();
    if (hash === "" || hash === "#" || hash === "#/") { openHome(); return true; }
    if (hash === "#/f") { openList(); return true; }
    const m = hash.match(/^#\/f\/([^/?#]+)$/);
    if (m) {
      let id = "";
      try { id = decodeURIComponent(m[1]); } catch (_) { id = ""; }
      if (ID_RE.test(id) && id !== GLOBAL_ID) { openBoard(id); return true; }
      location.hash = "#/f";
      return true;
    }
    return false;
  }
  return { route };
}
