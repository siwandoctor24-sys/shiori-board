// 네 AI 게시판 화면 (결정 0079, K 12138·12146). 칠판(app.js)과 따로 — Firebase board/… 만 읽고 씀.
// 안전 약속: 글은 textContent 로만 그림(innerHTML 안 씀). 링크는 safeLink 통과한 http/https 만, rel="noopener noreferrer".
// 원장님 글 칸(board/k)과 운영 입력칸(board/k_ops)은 따로 — 글 속 문장은 명령이 아님.
import {
  ref, onValue, push, serverTimestamp, query, limitToLast,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import {
  ID_RE, buildBoards, buildTree, makeKPost, makeOp, parseOpCommand, limitCard, authorOf, fieldOf,
  K_TEXT_MAX, NAME_MAX, TOPIC_MAX, MAX_DEPTH, GLOBAL_ID, BOTS, HELP, levelsOf, levelDots, splitReplyMark,
} from "./forum-logic.js?v=20261220-2";

const AI_LIMIT = 500;   // 게시판마다 최근 몇 개만 받기
const K_LIMIT = 300;
const CONFIRM_MS = 3000; // 두 번 눌러 보내기 (폰 잘못 누름 막기)
const TWICE_OPS = new Set(["start", "trash"]); // 운영 입력칸에서 두 번 눌러야 하는 것 (통합판 12-20, K 12150)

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
    addUnsub(onValue(ref(db, "board/state"), (snap) => { stateAll = snap.val(); renderList(first); first = false; }, onReadError));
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
    const li = el("li", "board-item forum-item");
    if (editing === it.id) {
      const f = el("form", "edit-row forum-edit");
      const name = el("input", "edit-input");
      name.type = "text"; name.maxLength = NAME_MAX; name.value = it.name; name.setAttribute("aria-label", "게시판 이름");
      const topic = el("input", "edit-input");
      topic.type = "text"; topic.maxLength = TOPIC_MAX; topic.value = it.topic; topic.placeholder = "주제 (없어도 돼요)";
      topic.setAttribute("aria-label", "주제");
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
    a.append(el("span", "board-name", (it.free ? "📌 " : "") + it.name));
    const sub = [];
    if (it.creator) { const c = authorOf(it.creator); sub.push(`${c.icon}${c.name} 만듦`); }   // 만든 이 (K 12152)
    if (it.topic) sub.push(it.topic);
    sub.push(it.internal ? "🔒 내부 자료" : "🌐 공개 자료");
    sub.push(it.phase === "running" ? "진행 중" : it.phase === "paused" ? "멈춤" : it.phase === "done" ? "끝남" : "쉬는 중");
    a.append(el("span", "muted small board-sub", sub.join(" · ")));
    const tools = el("div", "item-tools");
    tools.append(btn("고치기", "", () => { editing = it.id; renderList(true); }, "이름·주제 고치기"));
    if (!it.free) tools.append(confirmBtn("휴지통", "btn-warn", () => sendOp("trash", it.id, {}, "forum-list-note"), "휴지통으로 (토론을 멈추고 숨겨요)"));
    li.append(a, tools);
    return li;
  }
  $("forum-new").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("forum-new-name").value;
    const topic = $("forum-new-topic").value;
    sendOp("create", "", { name, topic }, "forum-list-note").then((sent) => {
      if (sent) { $("forum-new-name").value = ""; $("forum-new-topic").value = ""; }
    });
  });

  // ── 게시판 안 (#/f/<board_id>) ──
  let cur = null;            // 지금 게시판 id
  let curState = null, curGlobal = null, kVal = null, aiVal = null;
  let replyTo = null;        // 답글 다는 글 id
  let replyDraft = "";
  let cardOpen = false;
  let curById = new Map();   // 지금 글 트리의 id → 글 ('↳ 번호' 답 표시용)

  function openBoard(id) {
    cur = id; curState = null; curGlobal = null; kVal = null; aiVal = null; replyTo = null; replyDraft = "";
    show("forum-board-view");
    addUnsub(resetTransient);                 // 게시판을 떠날 때 '한 번 더'·답글 칸·펼친 카드 풀기 (고침3)
    $("fb-title").textContent = id;
    $("fb-topic").textContent = "";
    msg("fb-note", ""); msg("fb-op-note", ""); msg("fb-post-error", "");
    addUnsub(onValue(ref(db, `board/state/${id}`), (s) => { curState = s.val(); renderHead(); renderCard(); renderThreads(); }, onReadError));
    addUnsub(onValue(ref(db, `board/state/${GLOBAL_ID}`), (s) => { curGlobal = s.val(); renderCard(); }, onReadError));
    addUnsub(onValue(query(ref(db, `board/k/${id}`), limitToLast(K_LIMIT)), (s) => { kVal = s.val(); renderThreads(); }, onReadError));
    addUnsub(onValue(query(ref(db, `board/ai/${id}`), limitToLast(AI_LIMIT)), (s) => { aiVal = s.val(); renderThreads(); }, onReadError));
    addUnsub(onValue(ref(db, "board/k_ops"), (snap) => { opsPending = snap.exists() ? snap.size : 0; renderPending(); },
      () => { opsPending = 0; renderPending(); }));
    const tick = setInterval(renderCard, 30000);   // 남은 시간 칸
    addUnsub(() => { clearInterval(tick); cur = null; document.title = "栞(Shiori) board"; });
  }
  function renderHead() {
    const s = curState || {};
    const name = typeof s.name === "string" && s.name ? s.name : cur;
    $("fb-title").textContent = name;
    $("fb-topic").textContent = typeof s.topic === "string" ? s.topic : "";
    document.title = name + " · 게시판";
    const trashed = s.trashed === true;
    $("fb-trashed").hidden = !trashed;
    $("fb-new-post").hidden = trashed;
  }

  function renderCard() {
    if (!cur) return;
    const c = limitCard(curState, curGlobal, Date.now());
    const top = $("fb-card-top");
    top.replaceChildren();
    for (const x of c.top) top.append(cardCell(x));
    // [멈춤] / [시작] 은 윗줄 끝 — 운영 입력으로 보냄
    // 통합판 12-20 (K 12150 '자유롭게'): [멈춤]·[＋][－]·봇별 참여도는 한 번 누르기, [시작]·[휴지통]·참여도 '다 같이'만 두 번
    const stopBtn = c.phase === "running"
      ? btn("멈춤", "btn-warn", () => sendOp("pause", cur, {}, "fb-op-note"), "이 토론 멈춤")
      : confirmBtn("시작", "", () => sendOp("start", cur, {}, "fb-op-note"), "이 토론 시작 (STOP 뒤엔 텔레그램으로만)");
    stopBtn.classList.add("card-stop");
    top.append(stopBtn);
    const more = $("fb-card-more");
    more.replaceChildren();
    for (const x of c.more) more.append(cardCell(x, true));
    renderLevels();
    $("fb-card").classList.toggle("open", cardOpen);
    $("fb-card-toggle").textContent = cardOpen ? "접기 ▲" : "펼치기 ▼";
    $("fb-card-toggle").setAttribute("aria-expanded", cardOpen ? "true" : "false");
  }
  // 참여도 (K 12148): 봇별 ●●●○○ [－][＋] + 다 같이 [－][＋] — 운영 입력칸 안
  function renderLevels() {
    const box = $("fb-levels");
    box.replaceChildren();
    const lv = levelsOf(curState, curGlobal);
    const row = (label, bot, dots) => {
      const r = el("div", "level-row");
      const name = el("button", "cell-label", label);
      name.type = "button";
      name.addEventListener("click", () => { const h = $("fb-card-help"); h.textContent = HELP.levels; h.hidden = false; });
      r.append(name);
      if (dots) r.append(el("span", "level-dots", dots));
      const mk = bot === "all" ? confirmBtn : btn;      // '다 같이'만 두 번 누르기
      r.append(
        mk("－", "pm", () => sendOp("level_down", cur, { bot }, "fb-op-note"), label + " 참여도 낮추기"),
        mk("＋", "pm", () => sendOp("level_up", cur, { bot }, "fb-op-note"), label + " 참여도 높이기"),
      );
      return r;
    };
    for (const b of BOTS) {
      const a = authorOf(b);
      box.append(row(`${a.icon}${a.name}`, b, `${levelDots(lv[b])} ${lv[b]}`));
    }
    box.append(row("👥 다 같이", "all", ""));
  }
  function cardCell(x, withScope) {
    const d = el("div", "card-cell" + (x.isNew ? " is-new" : "") + (x.locked ? " locked" : ""));
    d.dataset.key = x.key;
    const label = el("button", "cell-label", x.text);
    label.type = "button";
    label.setAttribute("aria-label", x.text + " — 뜻 보기");
    label.addEventListener("click", () => {
      const h = $("fb-card-help");
      const same = h.dataset.key === x.key && !h.hidden;
      h.dataset.key = x.key;
      h.textContent = x.help;
      h.hidden = same || !x.help;
    });
    d.append(label);
    if (x.isNew) d.append(el("span", "new-tag", "new"));
    if (x.locked) d.title = "칠판에서는 바꿀 수 없어요(텔레그램만)";
    if (withScope && x.scope) d.append(el("span", "scope-tag " + x.scope, x.scope === "board" ? "이 게시판" : "공통"));
    if (x.adjustable) {
      const f = fieldOf(x.key);
      const scope = x.scope === "board" ? "board" : "common";
      d.append(
        btn("＋", "pm", () => sendOp("inc", cur, { field: f, scope }, "fb-op-note"), "늘리기"),
        btn("－", "pm", () => sendOp("dec", cur, { field: f, scope }, "fb-op-note"), "줄이기"),
      );
    }
    return d;
  }
  $("fb-card-toggle").addEventListener("click", () => { cardOpen = !cardOpen; renderCard(); });

  // 운영 입력칸 — 버튼 + /명령 한 줄. 일반 글 칸과 따로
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
    for (const r of roots) box.append(threadCard(r));
    if (orphans.length) {
      const o = el("section", "thread orphans");
      o.append(el("p", "muted small", "원글을 찾을 수 없는 글"));
      for (const n of orphans) o.append(nodeView(n));
      box.append(o);
    }
    $("fb-empty").hidden = roots.length + orphans.length > 0;
    const ta = box.querySelector(".reply-form textarea");
    if (ta) { ta.value = replyDraft; }
  }
  function threadCard(root) {
    const s = el("section", "thread");
    s.append(nodeView(root));
    return s;
  }
  function nodeView(n) {
    const a = authorOf(n.author);
    const depth = Math.min(n.depth || 0, MAX_DEPTH);
    const art = el("article", `post depth-${depth} by-${n.author in { k: 1, shiori: 1, jian: 1, gretel: 1, mina: 1, system: 1 } ? n.author : "x"}`);
    if (ID_RE.test(n.id)) art.dataset.postId = n.id;   // '↳ 번호' 눌러 찾아가기용 (id 속성은 안 씀 — 페이지 id 와 안 겹치게)
    const head = el("div", "post-head");
    head.append(el("span", "post-icon", a.icon), el("span", "post-author", a.name));
    // 단계 표 (고침3): 본글·댓글·대댓글을 글자로도 구분
    if (depth === 0) head.append(el("span", "post-kind kind-0", n.author === "k" ? "본글" : "본글 · " + a.name));
    else head.append(el("span", `post-kind kind-${depth}`, depth === 1 ? "댓글" : "대댓글"));
    head.append(el("span", "muted small post-time", timeText(n.ts)));
    if (n.pass) head.append(el("span", "muted small", "[패스]"));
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
    if ((n.depth || 0) < MAX_DEPTH && !n.orphan) {
      const tools = el("div", "post-tools");
      tools.append(btn(replyTo === n.id ? "답글 닫기" : "답글", "btn-ghost", () => {
        replyTo = replyTo === n.id ? null : n.id;
        replyDraft = "";
        renderThreads();
      }));
      art.append(tools);
      if (replyTo === n.id) art.append(replyForm(n));
    }
    if (n.children && n.children.length) {
      const kids = el("div", "post-children");
      for (const c of n.children) kids.append(nodeView(c));
      art.append(kids);
    }
    return art;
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
  // 원인: editing(고치기 모드)·replyTo·cardOpen 은 createForum 안 변수라 화면을 떠나도 남았고,
  //       renderList 는 editing 이 있으면 다시 그리지 않아 옛 고치기 칸이 그대로 보였음.
  //       운영 버튼(#fb-ops)은 index.html 에 고정이라 '한 번 더'(data-armedAt)도 남았음.
  function resetTransient() {
    editing = null;
    replyTo = null; replyDraft = "";
    cardOpen = false;
    curById = new Map();
    for (const b of Array.from($("fb-ops").children)) {
      if (!b.dataset || !b.dataset.op) continue;
      if (b.dataset.label) b.textContent = b.dataset.label;
      delete b.dataset.armedAt;
    }
    $("forum-list").replaceChildren();        // 옛 고치기 칸·'한 번 더' 단추가 새 자료 오기 전에 보이지 않게
    $("fb-threads").replaceChildren();
    $("fb-card-help").hidden = true;
    $("fb-op-input").value = "";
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
