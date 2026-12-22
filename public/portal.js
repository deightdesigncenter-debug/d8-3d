/* D.EIGHT customer portal: sign in with Google, send cases (scans, Rx), follow every step from received to delivered, read and
   answer D.EIGHT's notes on each case, approve or ask for changes, download, and look up what each case costs. No chat (owner's
   request 2026-12-22): the customer writes only where the case asks for it. The costs are the amounts the owner typed for this customer; there
   is no payment on this page (owner's rule 2026-12-22). */
(() => {
  "use strict";
  const view = document.getElementById("view");
  const T = (k) => D8.t(k);
  const esc = (s) => D8.esc(s);
  const ID_RE = /^D8-[0-9]{6}-[A-Z2-9]{4}$/;
  const STEPS = ["received", "in_design", "quality", "review", "approved", "delivered"];
  const stOf = (x) => x.step || x.status; // the step the customer follows (the quality check is one of its own)
  const SERVICES = D8.SERVICES;
  const CLIENT_UPLOAD = ["received", "needs_info", "in_design", "review"];
  const CLIENT_DELETE = ["received", "needs_info"];
  const ICON = {
    check: '<svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 9.5l4 4 8-9"/></svg>',
    back: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M10 3 5 8l5 5"/></svg>',
    plus: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>',
    cube: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M12 2.5 20.5 7v10L12 21.5 3.5 17V7L12 2.5Z"/><path d="M3.5 7 12 11.5 20.5 7M12 11.5v10"/></svg>',
    dl: '<svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M9 2.5v9M5 8l4 4 4-4M3 15.5h12"/></svg>',
    trash: '<svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 5h12M7 5V3.5h4V5M5 5l.8 10h6.4L13 5"/></svg>',
    up: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg>',
    warn: '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M10 2.5 18 17H2L10 2.5Z"/><path d="M10 8v4M10 14.5v.5"/></svg>',
    spark: '<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M10 2.5l1.6 4.4 4.4 1.6-4.4 1.6L10 14.5l-1.6-4.4L4 8.5l4.4-1.6L10 2.5Z"/><path d="M15.5 13.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z"/></svg>',
    cam: '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 6.5h3l1.5-2h5l1.5 2h3v9.5H3z"/><circle cx="10" cy="11" r="3"/></svg>',
    info: '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10" cy="10" r="8"/><path d="M10 9v5M10 6v.5"/></svg>',
    lock: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>',
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const svcLabel = D8.svcLabel;
  const stChip = (s) => `<span class="st st-${esc(s)}">${esc(D8.statusLabel(s))}</span>`;

  let user = null;
  let filter = "all", query = "";
  // "View as customer" (owner's request 2026-11-25): /portal?as=<customer id> opens the portal exactly as that customer
  // record's accounts see it, for staff who see customers and money. Read only: nothing can be sent or approved.
  const PV = (() => { const m = /[?&]as=(\d{1,9})(?:&|$)/.exec(location.search); return m ? +m[1] : 0; })();
  let pvInfo = null;
  // the customer's API paths, or the same pages through the preview
  const ap = (path) => !PV ? path : path.replace(/^\/api\/my\/(orders|jobs)/, "/api/my/preview/" + PV + "/$1").replace(/^\/api\/jobs\/([^/?]+)$/, "/api/my/preview/" + PV + "/jobs/$1");
  if (PV) document.body.classList.add("is-preview");
  let caseCount = null;        // number of cases this customer has sent (for the free-trial banner)
  const GIFT = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2.5" y="7" width="13" height="8.5" rx="1"/><path d="M1.5 4.5h15V7h-15zM9 4.5v11M9 4.5C8 2 5.5 1.8 5.3 3.3 5.1 4.6 7.4 4.5 9 4.5Zm0 0c1-2.5 3.5-2.7 3.7-1.2.2 1.3-2.1 1.2-3.7 1.2Z"/></svg>';
  const trialBanner = () => `<div class="pt-trial">${GIFT}<div>${T("p.trial")}</div></div>`;
  let current = null;          // case currently shown
  let draft = freshDraft();    // new-case form state (survives language switches)
  let busy = false;
  const recent = new Map();    // cases created in this tab (the KV list can lag by up to a minute)

  function freshDraft() { return { title: "", service: "", teeth: "", numbering: "FDI", material: "", shade: "", neededBy: "", notes: "", links: [""], files: [], rx: {} }; }

  /* ------------------------------------------------------------ chrome */
  function band(inner) { return `<section class="pt-band"><div class="wrap">${inner}</div></section>`; }
  let animKey = null; // fade new screens in once per route, not on every refresh
  const pvBar = () => !PV ? "" : `<div class="pv-bar" role="status"><div class="wrap"><b>XEM THỬ</b><span>Bạn đang xem cổng khách đúng như khách <b>${esc(pvInfo ? pvInfo.code + " · " + pvInfo.name : "#" + PV)}</b> thấy${pvInfo ? ` (${pvInfo.accounts ? pvInfo.accounts + " tài khoản gắn" : "chưa gắn tài khoản nào"})` : ""}. Chỉ xem: các nút gửi, duyệt đã tắt. Bấm EN / VI ở đầu trang để xem bản tiếng Anh khách thấy.</span><a href="/admin#cust/${PV}">Thoát xem thử</a></div></div>`;
  function page(bandHtml, body, isLoading) {
    view.innerHTML = pvBar() + bandHtml + `<div class="pt-main"><div class="wrap">${body}</div></div>`;
    D8.markSub && D8.markSub();
    const key = location.hash || "#/";
    if (!isLoading && key !== animKey) { animKey = key; D8.animIn(view.querySelector(".pt-main")); }
  }
  function loading(kind) {
    const body = kind === "case" ? D8.skel.page() : kind === "form" ? D8.skel.form() : D8.skel.rows(3);
    page(band(`<div><span class="eyebrow">${esc(T("p.eyebrow"))}</span><span class="sk sk-line h28" style="margin:14px 0 0;width:min(420px,70vw);height:40px"></span><span class="sk sk-line" style="margin:12px 0 0;width:min(300px,55vw);height:30px"></span></div>`), body, true);
  }
  function failed(msg) {
    page(band(`<div><span class="eyebrow">${esc(T("p.eyebrow"))}</span><h1>${esc(T("p.list.h"))}</h1></div>`),
      `<div class="pt-empty"><h2 class="h-caps">${esc(msg || T("p.err.load"))}</h2><p></p><button class="btn btn-primary" type="button" id="retry">${esc(T("p.retry"))}</button></div>`);
    document.getElementById("retry").onclick = route;
  }

  /* ------------------------------------------------------------ router */
  function route() {
    if (busy) return;
    if (!user) return renderSignIn();
    const h = location.hash || "#/";
    let m;
    window.scrollTo(0, 0);
    if (PV && !pvInfo) return startPreview();
    if (PV && (h === "#/new" || h === "#/profile")) return pvBlocked();
    if (h === "#/new") return renderNew();
    if (h === "#/profile") return renderProfile();
    if (h === "#/costs") return renderCosts();
    const fm = h.match(/^#\/\?f=(all|active|review|done)$/);
    if (fm) filter = fm[1];
    if ((m = h.match(/^#\/case\/([^/]+)$/)) && ID_RE.test(m[1])) return renderCase(m[1]);
    if ((m = h.match(/^#\/order\/(\d{1,9})$/))) return renderOrder(+m[1]);
    return renderList();
  }
  window.addEventListener("hashchange", () => { stopPoll(); route(); });
  document.addEventListener("d8:lang", () => { if (!busy) rerender(); });
  let booted = false;
  D8.ready.then((u) => { booted = true; user = u; route(); });
  document.addEventListener("d8:user", (e) => { if (!booted) return; const was = user; user = e.detail; if (!!was !== !!user) route(); });

  async function startPreview() {
    loading();
    try { const r = await D8.api("/api/my/preview/" + PV); pvInfo = { ...r.customer, accounts: r.accounts }; route(); }
    catch (err) { page("", `<div class="pt-empty"><h2 class="h-caps">${esc(err.status === 403 ? "Bạn không có quyền xem thử cổng khách." : err.message)}</h2><p><a href="/admin">Về khu làm việc</a></p></div>`); }
  }
  function pvBlocked() {
    page(band(`<div><a class="pt-back" href="#/">${ICON.back}${esc(T("p.back"))}</a><h1>${esc(T("p.list.h"))}</h1></div>`),
      `<div class="pt-empty"><h2 class="h-caps">Chế độ xem thử không gửi ca mới hay sửa hồ sơ của khách.</h2><p><a href="#/">Về danh sách đơn</a></p></div>`);
  }
  function rerender() {
    const h = location.hash || "#/";
    if (current && h === "#/case/" + current.id) return drawCase(current);
    if (curOrder && h === "#/order/" + curOrder.id) return drawOrder(curOrder);
    if (costs && h === "#/costs") return drawCosts(costs);
    route();
  }

  /* ------------------------------------------------------------ sign in */
  function renderSignIn() {
    page(band(`<div><span class="eyebrow">${esc(T("p.eyebrow"))}</span><h1>${esc(T("p.si.title"))}</h1></div>`), `
      <section class="pt-signin">
        <div class="pt-signin-art">
          <span class="eyebrow" style="color:var(--steel)">${esc(T("p.eyebrow"))}</span>
          <h1>${esc(T("p.si.h"))}</h1>
          <p class="serif" lang="en">${esc(T("p.si.serif"))}</p>
          <ul>${["p.si.l1", "p.si.l2", "p.si.l3", "p.si.l4"].map((k) => `<li>${ICON.check}<span>${esc(T(k))}</span></li>`).join("")}</ul>
          <img class="mark" src="/brand/symbol-reversed.svg" alt="">
        </div>
        <div class="pt-signin-card">
          <h2 class="h-caps">${esc(T("p.si.title"))}</h2>
          <p class="muted" style="margin:10px 0 0;line-height:1.7">${esc(T("p.si.p"))}</p>
          <div class="pt-gbtn" id="gbtn"></div>
          <p class="hint">${esc(T("p.si.new"))}</p>
          <p class="pt-fine">${T("p.si.fine")}</p>
          <div class="pt-or">${esc(T("p.si.or"))}</div>
          <p style="margin:14px 0 0;display:flex;gap:10px;flex-wrap:wrap"><a class="btn small" href="/#contact">${esc(T("p.si.contact"))}</a>
            <a class="btn small" href="${esc(D8.waLink())}" target="_blank" rel="noopener">${D8.ICON_CHAT.replace("<svg ", '<svg width="16" height="16" ')}WhatsApp · Danny Do</a></p>
          <div class="pt-trial" style="margin:22px 0 0">${GIFT}<div>${T("p.trial")}</div></div>
        </div>
      </section>`);
    const el = document.getElementById("gbtn");
    D8.renderGoogleButton(el, null, { width: Math.min(320, el.clientWidth || 320), text: "continue_with" });
  }

  /* ------------------------------------------------------------ list */
  // orders the team entered for this customer (WhatsApp, email…): every account linked to the lab or clinic sees them
  // and downloads the files the designer sent (owner's rule 2026-11-25). Orders from a portal case show as that case.
  let orders = [];
  const oSeen = () => store.get("d8-oseen", {});
  const newsAt = (o) => Math.max(o.files > 0 ? o.filesAt || 0 : 0, o.notesAt || 0); // the last files or note
  const orderFresh = (o, seen) => (seen[o.id] || 0) < newsAt(o);
  const orderTitle = (o) => o.title || svcLabel(o.service) || T("p.o.untitled");
  // D.EIGHT's notes on a case or an order (owner's request 2026-12-22): what the customer should know, or has to answer.
  // Always shown, newest first, open questions on top; signed D.EIGHT. en / vi: the copy in the language of the page.
  const noteText = (n) => (D8.lang === "vi" ? n.vi : n.en) || n.vi;
  const openAsk = (n) => n.side !== "client" && n.kind === "ask" && !n.done && !n.answered;
  const drafts = () => [...view.querySelectorAll("textarea[data-w]")].filter((t) => t.value.trim()).map((t) => [t.id, t.value]);
  // text not sent yet, or files picked: the page must not be redrawn under the customer
  const unsent = () => drafts().length > 0 || !!view.querySelector("#addList li");
  const putBack = (list) => list.forEach(([id, v]) => { const t = document.getElementById(id); if (!t) return; t.value = v; const f = t.closest("form"); if (f && f.hidden) openForm(f); });
  const openForm = (f) => { f.hidden = false; const b = view.querySelector(`[data-opens="${f.id}"]`); if (b) b.hidden = true; };
  const replyForm = (n, shown) => `${shown ? "" : `<button class="btn small nt-more" type="button" data-opens="rf${n.id}"${PV ? " disabled" : ""}>${esc(T("p.nt.more"))}</button>`}<form class="nt-form" id="rf${n.id}" data-reply="${n.id}"${shown ? "" : " hidden"}>
      <label class="sr-only" for="rp${n.id}">${esc(T("p.nt.replyph"))}</label><textarea class="input" id="rp${n.id}" data-w maxlength="2000" placeholder="${esc(T("p.nt.replyph"))}"${PV ? " disabled" : ""}></textarea>
      <div class="compose-foot"><p class="hint">${esc(T("p.nt.hint"))}</p><button class="btn btn-primary small" type="submit"${PV ? " disabled" : ""}>${esc(T("p.nt.send"))}</button></div><p class="error" hidden></p></form>`;
  const notesCard = (list, closed) => { // closed: delivered or cancelled, only an open question can still be answered
    const all = list || [], n = all.filter(openAsk).length;
    const top = all.filter((x) => !(x.side === "client" && x.to)).sort((a, b) => openAsk(b) - openAsk(a) || b.id - a.id);
    const mine = (x) => `<div class="mine"><p class="top"><b>${esc(T("p.nt.you"))}</b><span>${esc(D8.fmtDate(x.at, true))}</span>${x.kind === "change" ? `<span class="tag">${esc(D8.statusLabel("changes"))}</span>` : ""}</p><p class="tx">${esc(x.en || x.vi)}</p></div>`;
    const tag = (x) => (x.kind !== "ask" ? "" : `<span class="tag${x.done ? " ok" : x.answered ? " sent" : ""}">${esc(T(x.done ? "p.nt.done" : x.answered ? "p.nt.answered" : "p.nt.ask"))}</span>`);
    return `<section class="card pt-notes${n ? " has-ask" : ""}" aria-labelledby="ntH" id="caseNotes"><div class="card-head-row"><h2 class="h-caps" id="ntH">${esc(T("p.nt.h"))}</h2></div>
      ${top.length ? `<ul>${top.map((x) => (x.side === "client" ? `<li>${mine(x)}</li>` : `<li class="${openAsk(x) ? "ask" : ""}"><p class="top"><b>D.EIGHT</b><span>${esc(D8.fmtDate(x.at, true))}</span>${tag(x)}</p>
        <p class="tx">${esc(noteText(x))}</p>${all.filter((r) => r.side === "client" && r.to === x.id).sort((a, b) => a.id - b.id).map(mine).join("")}${openAsk(x) || (x.kind === "ask" && !x.done && !closed) ? replyForm(x, openAsk(x)) : ""}</li>`)).join("")}</ul>` : `<p class="sub">${esc(T("p.nt.none"))}</p>`}</section>`;
  };
  // the whole way of the case with the time of every step, rounds of changes included
  const historyCard = (log, dayOnly) => (!(log || []).length ? "" : `<section class="card pt-log" aria-labelledby="lgH"><h2 class="h-caps" id="lgH">${esc(T("p.lg.h"))}</h2>
    <ol>${log.map((x, i) => `<li class="${i === log.length - 1 ? "now" : ""}${x.st === "changes" ? " chg" : ""}"><b>${esc(D8.statusLabel(x.st))}</b><time>${esc(D8.fmtDate(x.at, !(dayOnly && x.st === "received")))}</time></li>`).join("")}</ol></section>`);
  // the 3D design waiting for the customer: approve it, or say what to change
  const approveBox = (rev) => `<div class="approve"><p>${T("p.ap.p")}</p>${rev}<div class="btns">
      <button class="btn small" type="button" data-opens="chForm"${PV ? " disabled" : ""}>${esc(T("p.ap.change"))}</button>
      <button class="btn btn-ok small" type="button" id="approve"${PV ? " disabled" : ""}>${ICON.check}${esc(T("p.ap.ok"))}</button></div>
      <form class="nt-form" id="chForm" hidden><label class="field-label" for="chText">${esc(T("p.ch.l"))}</label><textarea class="input" id="chText" data-w maxlength="2000" placeholder="${esc(T("p.ch.ph"))}"></textarea>
        <div class="compose-foot"><p class="hint">${esc(T("p.nt.hint"))}</p><button class="btn btn-primary small" type="submit">${esc(T("p.ch.send"))}</button></div><p class="error" hidden></p></form></div>`;
  // newest first, and only the newest opens on the page: an old version is never the one looked at by mistake
  const previewRows = (list, title) => [...(list || [])].reverse().map((p, i) => `<div class="pv"><span class="ic">${ICON.cube}</span><div class="tx"><b>${esc(p.label || title)}</b>
      <small>${esc(T("p.pv.exp").replace("{d}", D8.fmtDate(p.expires)))}</small></div>
      <a class="btn btn-primary small" href="${esc(p.url)}" target="_blank" rel="noopener">${esc(T("p.pv.open"))}</a></div>${i ? "" : `
      <iframe class="case-frame" src="${esc(p.url)}" title="${esc(p.label || title)}" loading="lazy" referrerpolicy="no-referrer"></iframe>`}`).join("");
  const addZone = () => `<div style="margin-top:16px">${dropZone("addFiles")}<ul class="picked" id="addList"></ul>
      <div class="progress block" id="addProg" hidden><div class="progress-bar"><i></i></div><p></p></div>
      <p class="error" id="addErr" hidden></p>
      <div style="margin-top:12px" id="addBtnWrap" hidden><button class="btn btn-primary small" type="button" id="addBtn"></button></div></div>`;
  // Everything the customer can do on a case or an order: answer a note, approve, ask for changes, add files. base = its API path;
  // after(answer) redraws it; upload(files, options) sends the picked files. Not wired in a staff preview.
  function wireActions(base, after, upload) {
    const post = (path, body) => D8.api(base + path, { method: "POST", ...(body ? { body } : {}) });
    view.querySelectorAll("[data-opens]").forEach((b) => b.addEventListener("click", () => { const f = document.getElementById(b.dataset.opens); openForm(f); f.querySelector("textarea").focus(); }));
    const writes = (f, path, done) => f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const box = f.querySelector("textarea"), btn = f.querySelector("[type=submit]"), er = f.querySelector(".error"), text = box.value.trim();
      if (text.length < 2) return box.focus();
      er.hidden = true; D8.busy(btn, true);
      try { const r = await post(path, { text }); box.value = ""; await after(r); D8.toast(T(done)); }
      catch (err) { D8.busy(btn, false); er.textContent = err.message; er.hidden = false; }
    });
    view.querySelectorAll("form[data-reply]").forEach((f) => writes(f, `/notes/${f.dataset.reply}/reply`, "p.nt.sent"));
    const ch = document.getElementById("chForm");
    if (ch) writes(ch, "/changes", "p.ch.sent");
    // approve (two-step, no browser dialog)
    const ap = document.getElementById("approve");
    if (ap) {
      let armed = false, t;
      ap.addEventListener("click", async () => {
        if (!armed) { armed = true; ap.textContent = T("p.ap.sure"); t = setTimeout(() => { armed = false; ap.innerHTML = ICON.check + esc(T("p.ap.ok")); }, 4000); return; }
        clearTimeout(t); D8.busy(ap, true);
        try { await after(await post("/approve")); D8.toast(T("p.ap.done")); }
        catch (err) { D8.busy(ap, false); D8.toast(err.message); }
      });
    }
    let adding = [];
    const list = document.getElementById("addList"), wrap = document.getElementById("addBtnWrap"), btn = document.getElementById("addBtn");
    if (!btn) return;
    const redraw = () => {
      pickedList(list, adding, (i) => { adding.splice(i, 1); redraw(); });
      wrap.hidden = !adding.length;
      btn.textContent = T("p.fl.upload").replace("{n}", adding.length);
    };
    wireDrop("addFiles", (fs) => { fs.forEach((f) => { if (!adding.some((x) => sameFile(x, f))) adding.push(f); }); redraw(); });
    btn.addEventListener("click", async () => {
      const prog = document.getElementById("addProg"), err = document.getElementById("addErr");
      err.hidden = true; prog.hidden = false; D8.busy(btn, true); busy = true;
      try {
        const out = await upload(adding, { onProgress: (p) => { prog.querySelector("i").style.width = p.pct + "%"; prog.querySelector("p").textContent = p.text; } });
        busy = false; list.innerHTML = ""; await after(out);
      } catch (e) { busy = false; D8.busy(btn, false); prog.hidden = true; err.textContent = e.message; err.hidden = false; }
    });
  }
  const askChip = (x) => (x.asks ? `<span class="pt-ask">${esc(T("p.nt.ask"))}</span>` : "");
  // what a case costs, as typed by the owner; nothing shows until it is filled in. All cases together: #/costs
  const amt = (n, c) => (c === "VND" ? Math.round(n).toLocaleString("vi-VN") + " ₫" : (c === "USD" || !c ? "US$" : c + " ") + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const figures = (c, total) => `<dl class="pt-fig"><div><dt>${esc(T(total ? "p.k.total" : "p.k.cost"))}</dt><dd>${esc(amt(c.fee, c.currency))}</dd></div><div><dt>${esc(T("p.k.paid"))}</dt><dd>${esc(amt(c.paid, c.currency))}</dd></div><div class="${c.due > 0 ? "due" : ""}"><dt>${esc(T("p.k.due"))}</dt><dd>${esc(amt(c.due, c.currency))}</dd></div></dl>`;
  const costCard = (c) => (!c ? "" : `<section class="card pt-cost" aria-labelledby="ksH"><h2 class="h-caps" id="ksH">${esc(T("p.k.h"))}</h2>${figures(c)}${c.note ? `<p class="hint">${esc(c.note)}</p>` : ""}<p class="hint"><a href="#/costs">${esc(T("p.k.all"))}</a></p></section>`);
  const costsBand = (sums) => (!(sums || []).length ? "" : `<section class="card pt-cost pt-costs" aria-labelledby="ksH"><div class="card-head-row"><h2 class="h-caps" id="ksH">${esc(T("p.k.sum"))}</h2><a class="btn small" href="#/costs">${esc(T("p.k.open"))}</a></div>${sums.map((c) => figures(c, true)).join("")}</section>`);
  async function renderCosts() {
    current = null; curOrder = null; loading();
    let d;
    try { d = await D8.api(ap("/api/my/orders/costs")); }
    catch (err) { if (err.status === 401) { user = null; return renderSignIn(); } return failed(err.message); }
    if ((location.hash || "#/") === "#/costs") { costs = d; drawCosts(d); }
  }
  function drawCosts(d) {
    const list = d.items || [], sums = d.sums || [], cell = (l, v, c) => `<td data-l="${esc(l)}" class="${c || ""}">${v}</td>`;
    page(band(`<div><a class="pt-back" href="#/">${ICON.back}${esc(T("p.back"))}</a><h1>${esc(T("p.k.sum"))}</h1><p class="muted" style="margin:8px 0 0;color:var(--on-brand-2)">${esc(T("p.k.sub"))}</p></div>`), !list.length
      ? `<div class="pt-empty"><h2 class="h-caps">${esc(T("p.k.none"))}</h2><p>${esc(T("p.k.nonep"))}</p></div>`
      : `<section class="card pt-costtbl"><table><thead><tr><th scope="col">${esc(T("p.k.order"))}</th><th scope="col">${esc(T("p.k.case"))}</th><th scope="col">${esc(T("p.o.received"))}</th><th scope="col">${esc(T("p.k.status"))}</th><th scope="col" class="num">${esc(T("p.k.cost"))}</th><th scope="col" class="num">${esc(T("p.k.paid"))}</th><th scope="col" class="num">${esc(T("p.k.due"))}</th></tr></thead>
        <tbody>${list.map((x) => `<tr>${cell(T("p.k.order"), `<a href="${x.case ? "#/case/" + esc(x.case) : "#/order/" + esc(String(x.id))}">${esc(x.code)}</a>`)}${cell(T("p.k.case"), `<span>${esc(orderTitle(x))}${x.note ? `<small>${esc(x.note)}</small>` : ""}</span>`)}${cell(T("p.o.received"), esc(D8.fmtDate(x.received)))}${cell(T("p.k.status"), stChip(x.status))}${cell(T("p.k.cost"), esc(amt(x.fee, x.currency)), "num")}${cell(T("p.k.paid"), esc(amt(x.paid, x.currency)), "num")}${cell(T("p.k.due"), esc(amt(x.due, x.currency)), "num" + (x.due > 0 ? " due" : ""))}</tr>`).join("")}</tbody>
        <tfoot>${sums.map((c) => `<tr><th scope="row" colspan="4">${esc(T("p.k.tot").replace("{n}", c.n))}</th>${cell(T("p.k.cost"), esc(amt(c.fee, c.currency)), "num")}${cell(T("p.k.paid"), esc(amt(c.paid, c.currency)), "num")}${cell(T("p.k.due"), esc(amt(c.due, c.currency)), "num" + (c.due > 0 ? " due" : ""))}</tr>`).join("")}</tfoot></table></section>
        <p class="hint">${esc(T("p.k.how"))} <a href="${esc(D8.waLink(T("p.k.wamsg")))}" target="_blank" rel="noopener">WhatsApp · Danny Do</a></p>`);
  }
  let costs = null, costSum = [];
  // when each step was reached, under its name
  const stepsHtml = (st, times, dayOnly) => { // dayOnly: an order typed in by the team has a day of receipt, no hour
    const idx = st === "needs_info" ? 0 : STEPS.indexOf(st);
    return STEPS.map((s, i) => {
      if (s === "quality" && i < idx && !times.quality) return ""; // put up for approval without that step: it is not claimed
      const cls = st === "cancelled" ? "" : i < idx || (i === idx && s === "delivered") ? "done" : i === idx ? "cur" : "", at = cls && times[s];
      return `<li class="${cls}"><span class="dot">${cls === "done" ? ICON.check.replace('width="16" height="16"', 'width="12" height="12"') : ""}</span><span class="lbl">${esc(D8.statusLabel(s))}${at ? `<small>${esc(D8.fmtDate(at, !(dayOnly && s === "received")))}</small>` : ""}</span></li>`;
    }).join("");
  };
  // the bell: orders with files the customer has not opened yet (its own source, so the order page can clear it)
  const bellOrders = (os) => D8.notify.set("orders", [{ key: "files", n: orders.filter((o) => orderFresh(o, os)).length, text: T("nt.files"), href: "#/?f=all" }]);
  async function renderList() {
    current = null; curOrder = null;
    loading();
    let items;
    try {
      const [a, b] = await Promise.all([D8.api(ap("/api/my/jobs")), D8.api(ap("/api/my/orders")).catch(() => ({ items: [] }))]);
      items = a.items || []; orders = b.items || []; costSum = b.costs || [];
    }
    catch (err) { if (err.status === 401) { user = null; return renderSignIn(); } return failed(err.message); }
    caseCount = items.length;
    const known = new Set(items.map((x) => x.id));
    for (const [id, j] of recent) if (!known.has(id)) items.unshift(j); else recent.delete(id);
    drawList(items);
  }

  function drawList(items) {
    const seen = store.get("d8-seen", {}), os = oSeen();
    const first = String(PV && pvInfo ? pvInfo.name : user.greet || user.name || user.email).slice(0, 48); // a preview greets the customer
    const ACTIVE = ["received", "needs_info", "in_design", "quality", "approved"];
    const both = [...items, ...orders];
    const counts = {
      all: both.length,
      active: both.filter((x) => ACTIVE.includes(x.status)).length,
      review: both.filter((x) => x.status === "review").length,
      done: both.filter((x) => x.status === "delivered").length,
    };
    const inFilter = (x) => filter === "all" || (filter === "active" && ACTIVE.includes(x.status)) || (filter === "review" && x.status === "review") || (filter === "done" && x.status === "delivered");
    const match = (x) => inFilter(x) && (!query || (x.id + " " + x.title).toLowerCase().includes(query.toLowerCase()));
    const matchOrder = (o) => inFilter(o) && (!query || [o.code, o.title, o.ref, o.patient].join(" ").toLowerCase().includes(query.toLowerCase()));
    const shown = items.filter(match), shownOrders = orders.filter(matchOrder);
    // what needs the customer (the bell, and a red dot on the case)
    const needs = (x) => x.status === "review" || x.status === "needs_info" || x.asks > 0 || (x.lastBy === "admin" && (seen[x.id] || 0) < x.updated);
    const nCount = (f) => items.filter(f).length;
    D8.notify.set("cases", [
      { key: "review", n: nCount((x) => x.status === "review"), text: T("nt.review"), href: "#/?f=review" },
      { key: "info", n: nCount((x) => x.status === "needs_info"), text: T("nt.info"), href: "#/?f=active" },
      { key: "ask", n: both.filter((x) => x.asks > 0).length, text: T("nt.ask"), href: "#/?f=all" },
      { key: "reply", n: nCount((x) => x.lastBy === "admin" && (seen[x.id] || 0) < x.updated), text: T("nt.reply"), href: "#/?f=all" },
    ]);
    bellOrders(os);
    const orderRow = (o) => {
      const fresh = orderFresh(o, os);
      return `<a class="pt-row pt-orow${fresh || o.asks ? " need" : ""}" href="#/order/${esc(String(o.id))}">
        <div>${fresh || o.asks ? '<span class="attn-dot" aria-hidden="true"></span>' : ""}<span class="id">${esc(o.code)}</span><span class="ttl">${esc(orderTitle(o))}</span></div>
        <span class="meta">${esc(T("p.o.recv").replace("{d}", D8.fmtDate(o.received)))} · ${esc(o.files ? T("p.o.nfiles").replace("{n}", o.files) : T("p.o.nofiles"))}</span>
        <span class="right">${stChip(o.status)}${o.files ? `<span class="pt-fchip">${ICON.dl}${esc(T("p.o.ready"))}</span>` : ""}${askChip(o)}${fresh ? `<span class="new">${esc(T(o.files && o.filesAt >= (o.notesAt || 0) ? "p.o.newfiles" : "p.newreply"))}</span>` : ""}</span></a>`;
    };
    const caseRow = (x) => {
      const fresh = x.lastBy === "admin" && (seen[x.id] || 0) < x.updated;
      return `<a class="pt-row${needs(x) ? " need" : ""}" href="#/case/${esc(x.id)}">
        <div>${needs(x) ? '<span class="attn-dot" aria-hidden="true"></span>' : ""}<span class="id">${esc(x.order || x.id)}</span><span class="ttl">${esc(x.title)}</span></div>
        <span class="meta">${esc(T("p.sent").replace("{d}", D8.fmtDate(x.created)))} · ${esc(T("p.updated").replace("{t}", D8.ago(x.updated)))}</span>
        <span class="right">${stChip(stOf(x))}${x.trial ? `<span class="badge-trial">${esc(T("bill.trial"))}</span>` : ""}${askChip(x)}${fresh ? `<span class="new">${esc(T("p.newreply"))}</span>` : ""}</span></a>`;
    };
    // cases and orders together, newest first (without orders the list stays exactly as the server sent it)
    const rows = shownOrders.length
      ? [...shown.map((x) => [x.created || 0, caseRow(x)]), ...shownOrders.map((o) => [o.received || 0, orderRow(o)])].sort((a, b) => b[0] - a[0]).map((r) => r[1]).join("")
      : shown.map(caseRow).join("");
    const empty = !both.length
      ? `<div class="pt-empty"><img src="/brand/symbol.svg" alt=""><h2 class="h-caps">${esc(T("p.empty.h"))}</h2><p>${esc(T("p.empty.p"))}</p>
         <a class="btn btn-primary cta-shine" href="#/new">${ICON.plus}${esc(T("p.new"))}</a></div>`
      : `<div class="pt-empty"><p style="margin:0">${esc(T("p.nomatch"))}</p></div>`;
    page(band(`<div><span class="eyebrow">${esc(T("p.eyebrow"))}</span><h1>${esc(T("p.list.h"))}</h1><p class="serif">${esc(T("p.list.hi").replace("{name}", first))}</p></div>
      ${PV ? "" : `<a class="btn btn-cream" href="#/new">${ICON.plus}${esc(T("p.new"))}</a>`}`), `
      ${both.length < 2 ? trialBanner() : ""}
      ${costsBand(costSum)}
      ${both.length ? `<div class="pt-tools"><div class="pt-filters" role="group" aria-label="Filter">${["all", "active", "review", "done"].map((f) =>
        `<button type="button" data-f="${f}" aria-pressed="${filter === f}">${esc(T("p.f." + f))}<b>${counts[f]}</b></button>`).join("")}</div>
        <input class="input pt-search" type="search" id="q" value="${esc(query)}" placeholder="${esc(T("p.search"))}" aria-label="${esc(T("p.search"))}"></div>` : ""}
      <div class="pt-list">${shown.length || shownOrders.length ? rows : empty}</div>`);
    view.querySelectorAll("[data-f]").forEach((b) => b.addEventListener("click", () => { filter = b.dataset.f; drawList(items); }));
    const q = document.getElementById("q");
    if (q) q.addEventListener("input", () => { query = q.value; const pos = q.selectionStart; drawList(items); const n = document.getElementById("q"); n.focus(); n.setSelectionRange(pos, pos); });
  }

  /* ------------------------------------------------------------ case */
  let live = null, orderT = null;
  // leaving a case or an order: stop asking for changes
  function stopPoll() { if (live) live.stop(); live = null; clearInterval(orderT); orderT = null; }
  async function renderCase(id) {
    stopPoll(); curOrder = null;
    if (!current || current.id !== id) { current = null; loading("case"); }
    try { current = (await D8.api(ap("/api/jobs/" + id))).job; }
    catch (err) {
      if (err.status === 401) { user = null; return renderSignIn(); }
      return failed(err.status === 404 ? T("p.err.nf") : err.message);
    }
    drawCase(current);
    if (PV) return; // a preview reads only: no live poll
    startLive(id);
  }
  // every few seconds: has the case changed? The page is redrawn only when it can be without losing what the customer is
  // writing or picking.
  function startLive(id) {
    if (live) live.stop();
    live = D8.liveCase({
      jobId: id, version: current && current.updated,
      onJob: (j) => {
        if (!current || current.id !== id || busy || unsent()) return false;
        current = j; drawCase(j); return true;
      },
    });
  }

  function markSeen(j) { const s = store.get("d8-seen", {}); s[j.id] = j.updated; const keys = Object.keys(s); if (keys.length > 300) delete s[keys[0]]; store.set("d8-seen", s); }

  function drawCase(j) {
    markSeen(j);
    const st = j.status;
    const kept = drafts(), times = j.times || {};
    if (!j.times) { times.received = j.created; for (const m of j.thread || []) if (m.by === "system" && /^status:/.test(m.text)) times[m.text.slice(7)] = m.at; }
    const steps = stepsHtml(stOf(j), times);
    const alerts = [];
    if (st === "needs_info") alerts.push(`<div class="pt-alert warn">${ICON.warn}<div>${esc(T("p.c.needs"))}</div></div>`);
    if (st === "cancelled") alerts.push(`<div class="pt-alert mute">${ICON.info}<div>${esc(T("p.c.cancelled"))}</div></div>`);
    if (st === "delivered") alerts.push(`<div class="pt-alert ok">${ICON.check}<div>${esc(T("p.c.delivered"))}</div></div>`);
    if (j.assigned && ["in_design", "review", "approved"].includes(st)) alerts.push(`<div class="pt-alert">${ICON.info}<div>${esc(T("p.c.assigned"))}</div></div>`);
    if (st === "approved") alerts.push(`<div class="pt-alert ok">${ICON.check}<div>${esc(T("p.c.approvedOn").replace("{d}", D8.fmtDate(j.approvedAt || j.updated, true)))}</div></div>`);

    // the 3D preview is shown inside the case as well as a link to open it on its own
    const previews = previewRows(j.previews, j.title);
    const rv = j.rev || { free: 2, used: 0 }, revLeft = Math.max(0, rv.free - rv.used);
    const revLine = `<p class="rev-left">${esc(rv.open ? T("p.ap.revopen") : revLeft ? T("p.ap.rev").replace("{l}", revLeft).replace("{n}", rv.free) : T("p.ap.rev0"))}</p>`;

    const files = j.files || [];
    const outs = files.filter((f) => f.kind === "output"), ins = files.filter((f) => f.kind !== "output");
    // HTML results open inside the case (no download needed); the file list keeps the download link
    const htmlOuts = outs.filter((f) => /\.html?$/i.test(f.name));
    const keptFor = (f) => (f.exp ? T("p.fl.exp").replace("{d}", D8.fmtDate(f.exp)) : D8.keepDays && f.kind !== "output" ? T("p.fl.keepn").replace("{n}", D8.keepDays) : T("p.fl.keep"));
    const fileRow = (f) => {
      const ext = (f.name.split(".").pop() || "").slice(0, 4);
      if (f.st === "gone") return `<li class="gone"><span class="ext">${esc(ext)}</span><div class="nm"><b title="${esc(f.name)}">${esc(f.name)}</b><small>${esc(D8.size(f.size))} · ${esc(T("p.fl.gone"))}</small></div></li>`;
      const canDel = !PV && f.kind !== "output" && CLIENT_DELETE.includes(st);
      return `<li class="${f.kind === "output" ? "out" : ""}"><span class="ext">${esc(ext)}</span><div class="nm"><b title="${esc(f.name)}">${esc(f.name)}</b>
        <small>${esc(D8.size(f.size))} · ${esc(D8.fmtDate(f.at))} · ${esc(keptFor(f))}</small></div>
        <a class="iconbtn" href="/api/jobs/${esc(j.id)}/files/${esc(f.fid)}" download="${esc(f.name)}" aria-label="${esc(T("p.fl.dl"))} ${esc(f.name)}" title="${esc(T("p.fl.dl"))}">${ICON.dl}</a>
        ${canDel ? `<button class="iconbtn del" type="button" data-del="${esc(f.fid)}" aria-label="${esc(T("p.fl.del"))} ${esc(f.name)}" title="${esc(T("p.fl.del"))}">${ICON.trash}</button>` : ""}</li>`;
    };
    // final files the designer sent from the team's order (owner's rule 2026-11-25); with "pay first" they wait until D.EIGHT releases them
    const sent = j.sent || [], sentLocked = !!j.sentLocked;
    const sentRow = (f) => {
      const ext = (f.name.split(".").pop() || "").slice(0, 4);
      return `<li class="out"><span class="ext${f.thumb ? " pic" : ""}">${f.thumb ? `<img src="${esc(f.thumb)}" alt="" width="64" height="48" loading="lazy" decoding="async">` : esc(ext)}</span>
        <div class="nm"><b title="${esc(f.name)}">${esc(f.name)}</b><small>${esc(D8.size(f.size))} · ${esc(D8.fmtDate(f.at))} · ${esc(T("p.fl.keep"))}</small></div>
        ${sentLocked ? `<span class="iconbtn is-locked" title="${esc(T("p.o.lockshort"))}" aria-label="${esc(T("p.o.lockshort"))}">${ICON.lock}</span>`
          : `<a class="iconbtn" href="${esc(f.url)}" download="${esc(f.name)}" aria-label="${esc(T("p.fl.dl"))} ${esc(f.name)}" title="${esc(T("p.fl.dl"))}">${ICON.dl}</a>`}</li>`;
    };
    const nZip = files.filter((f) => f.st !== "gone").length + (sentLocked ? 0 : sent.length);
    const canUpload = !PV && CLIENT_UPLOAD.includes(st);

    // what was written before the chat was closed (2026-12-22) stays readable
    const readLang = D8.lang === "vi" ? "vi" : "en", talk = { ...j, thread: (j.thread || []).filter((m) => m.by !== "system") };

    const det = [
      ["p.dt.service", svcLabel(j.service)], ["p.dt.teeth", j.teeth ? j.teeth + " (" + (j.numbering === "UNS" ? "Universal" : "FDI") + ")" : ""],
      ["p.dt.material", j.material], ["p.dt.shade", j.shade], ["p.dt.needed", j.neededBy ? D8.fmtDate(Date.parse(j.neededBy + "T12:00:00")) : ""],
      ...(j.order ? [["p.dt.order", j.order]] : []),
      ["p.dt.sent", D8.fmtDate(j.created, true)],
      ["p.dt.rev", rv.open ? T("p.dt.revopen") : T("p.dt.revv").replace("{u}", rv.used).replace("{n}", rv.free)],
    ].filter((r) => r[1]).map(([k, v]) => [T(k), v]).concat(D8.rxRows(j.rx))
      .map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("");
    page(band(`<div><a class="pt-back" href="#/">${ICON.back}${esc(T("p.back"))}</a>
        <h1>${esc(j.title)}</h1><p class="muted" style="margin:8px 0 0;color:var(--on-brand-2)">${esc(j.order ? T("p.order").replace("{c}", j.order) : j.id)} · ${esc(T("p.c.sent").replace("{d}", D8.fmtDate(j.created)))}</p></div>
        <div>${stChip(stOf(j))}</div>`), `
      <ol class="pt-steps" aria-label="Progress">${steps}</ol>
      ${alerts.join("")}
      <div class="pt-grid">
        <div>
          ${notesCard(j.updates, ["delivered", "cancelled"].includes(st))}
          <section class="card" aria-labelledby="pvH">
            <h2 class="h-caps" id="pvH">${esc(T("p.pv.h"))}</h2>
            ${previews ? "" : `<p class="sub">${esc(T("p.pv.none"))}</p>`}
            ${previews}${st === "review" ? approveBox(revLine) : ""}
          </section>
          <section class="card" aria-labelledby="flH">
            <div class="card-head-row"><h2 class="h-caps" id="flH">${esc(T("p.fl.h"))}</h2>
              ${nZip > 1 ? `<button class="btn small" type="button" id="zipAll">${ICON.dl}${esc(T("zip.btn"))}</button>` : ""}</div>
            ${htmlOuts.map((f) => `<iframe class="case-frame" src="/api/jobs/${esc(j.id)}/files/${esc(f.fid)}?view=1" title="${esc(f.name)}" loading="lazy"></iframe>`).join("")}
            ${outs.length || sent.length ? `<p class="grp">${esc(T("p.fl.out"))}</p><ul class="files">${outs.map(fileRow).join("")}${sent.map(sentRow).join("")}</ul>` : ""}
            ${sent.length && sentLocked ? `<p class="hint pt-lockline">${ICON.lock}<span>${esc(T("p.o.lockcase"))}</span></p>` : ""}
            <p class="grp">${esc(T("p.fl.in"))}</p>
            ${ins.length ? `<ul class="files">${ins.map(fileRow).join("")}</ul>` : `<p class="muted" style="margin:0 0 6px">${esc(T("p.fl.none"))}</p>`}
            ${canUpload ? addZone() : `<p class="hint">${esc(T("p.fl.closed"))}</p>`}
          </section>
          ${talk.thread.length ? `<section class="card pt-old"><details${j.order ? "" : " open"}><summary class="h-caps">${esc(T("p.old.h"))}</summary><p class="sub">${esc(T("p.old.p"))}</p>
            <div class="thread-tools"><button type="button" data-tr-all hidden>${esc(T("tr.all"))}</button></div><div class="thread" id="thread">${D8.threadHtml(talk, "client", readLang)}</div></details></section>` : ""}
        </div>
        <aside>
          <section class="card" aria-labelledby="dtH">
            <h2 class="h-caps" id="dtH" style="margin-bottom:16px">${esc(T("p.dt.h"))}</h2>
            <dl class="dl">${det}</dl>
            ${j.notes ? `<p class="grp" style="margin-top:20px">${esc(T("p.dt.notes"))}</p><p class="notes">${esc(j.notes)}</p>` : ""}
            ${(j.links || []).length ? `<p class="grp" style="margin-top:20px">${esc(T("p.dt.links"))}</p><div class="links">${j.links.map((l) => `<a href="${esc(l)}" target="_blank" rel="noopener noreferrer">${esc(l)}</a>`).join("")}</div>` : ""}
          </section>
          ${historyCard(j.log)}
          ${costCard(j.cost)}
          <section class="card"><h2 class="h-caps">${esc(T("p.o.ask.h"))}</h2><p class="sub" style="margin:10px 0 14px">${esc(T("p.c.ask.p"))}</p>
            <a class="btn small" href="${esc(D8.waLink(T("p.ms.wamsg").replace("{id}", j.order || j.id)))}" target="_blank" rel="noopener">${D8.ICON_CHAT.replace("<svg ", '<svg width="16" height="16" ')}WhatsApp · Danny Do</a></section>
        </aside>
      </div>`);

    const th = document.getElementById("thread");
    if (th && !PV) D8.wireThread(th, talk, readLang); // (a translation is saved on the case: not from a preview)
    wireCase(j);
    putBack(kept);
  }

  function dropZone(id) {
    return `<label class="drop compact" id="${id}Zone">${ICON.up}<strong>${esc(T("p.drop.t"))}</strong><span>${esc(T("p.drop.s")).replace("{max}", `<span class="f-max">${esc(D8.maxText())}</span>`)}</span><span>${esc(T("p.drop.dicom"))}</span>
      <input type="file" id="${id}" multiple></label>`;
  }
  function wireDrop(id, onFiles) {
    const zone = document.getElementById(id + "Zone"), input = document.getElementById(id);
    if (!zone) return;
    input.addEventListener("change", () => { onFiles([...input.files]); input.value = ""; });
    ["dragenter", "dragover"].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove("over"); }));
    zone.addEventListener("drop", (e) => onFiles([...(e.dataTransfer.files || [])]));
  }
  function pickedList(el, files, onRemove) {
    return D8.renderPicked(el, files, onRemove, { removeLabel: T("p.fl.del") });
  }
  const sameFile = (a, b) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

  function wireCase(j) {
    const zip = document.getElementById("zipAll");
    if (zip) zip.addEventListener("click", async () => {
      zip.disabled = true;
      try {
        await D8.downloadZip([...(j.files || []).filter((f) => f.st !== "gone").map((f) => ({ name: f.name, url: `/api/jobs/${j.id}/files/${f.fid}` })),
          ...(j.sentLocked ? [] : (j.sent || []).map((f) => ({ name: f.name, url: f.url })))], j.id + ".zip",
          (i, n) => { zip.textContent = T("zip.busy").replace("{i}", i).replace("{n}", n); });
      } catch (err) { D8.toast(err.message); }
      zip.disabled = false; zip.innerHTML = ICON.dl + esc(T("zip.btn"));
    });
    if (PV) return; // a preview: downloads only (no approval, file change or answer)
    wireActions(`/api/jobs/${j.id}`, (r) => { current = r.job; if (live) live.sync(current); drawCase(current); }, (files, opts) => D8.uploadJobFiles(j.id, files, opts));
    // delete own files (two-step)
    view.querySelectorAll("[data-del]").forEach((b) => {
      let armed = false;
      b.addEventListener("click", async () => {
        if (!armed) { armed = true; b.classList.add("armed"); b.title = T("p.fl.delsure"); setTimeout(() => { armed = false; b.classList.remove("armed"); b.title = T("p.fl.del"); }, 4000); return; }
        b.disabled = true;
        try { current = (await D8.api(`/api/jobs/${j.id}/files/${b.dataset.del}`, { method: "DELETE" })).job; drawCase(current); }
        catch (err) { b.disabled = false; D8.toast(err.message); }
      });
    });
  }

  /* ------------------------------------------------------------ order (entered by the team) */
  // The same page as a portal case: every step, the notes, the 3D design to approve, files both ways and the cost as the owner typed
  // it. Never a name of the team. With "pay first" on the customer record the files download once D.EIGHT releases them (the names and pictures still show).
  let curOrder = null, v3dP = null;
  const loadViewer = () => v3dP || (v3dP = D8.view3d ? Promise.resolve(D8.view3d) : new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = "/viewer3d.js?v=2026-11-25.1"; s.async = true;
    s.onload = () => (D8.view3d ? res(D8.view3d) : rej(new Error("3D viewer"))); s.onerror = () => { v3dP = null; rej(new Error(T("p.err.load"))); };
    document.head.appendChild(s);
  }));
  const is3dName = (n) => /\.(stl|ply|obj)$/i.test(n || "");
  // "Questions?" on an order goes to the owner's own WhatsApp (owner's request 2026-11-25; 0979 379 247 in Vietnam)
  const ORDER_WA = "84979379247";
  const orderWa = (text) => "https://wa.me/" + ORDER_WA + "?text=" + encodeURIComponent(text);
  async function renderOrder(id) {
    current = null;
    if (!curOrder || curOrder.id !== id) { curOrder = null; loading("case"); }
    try { curOrder = (await D8.api(ap("/api/my/orders/" + id))).order; }
    catch (err) {
      if (err.status === 401) { user = null; return renderSignIn(); }
      return failed(err.status === 404 ? T("p.o.nf") : err.message);
    }
    if (curOrder.case && ID_RE.test(curOrder.case)) { location.replace("#/case/" + curOrder.case); return; }
    drawOrder(curOrder);
    if (PV) return;
    clearInterval(orderT);
    orderT = setInterval(async () => { // the order page follows the team's work too, every 15 s
      if (document.hidden || busy || !curOrder || curOrder.id !== id) return;
      try {
        const o = (await D8.api("/api/my/orders/" + id)).order;
        if (curOrder && curOrder.id === id && !unsent() && !view.querySelector("#o3dHost:not([hidden])") && JSON.stringify(o) !== JSON.stringify(curOrder)) { curOrder = o; drawOrder(o); }
      } catch (err) { if (err.status === 401 || err.status === 404) clearInterval(orderT); }
    }, 15000);
  }
  function drawOrder(o) {
    const s = oSeen(); s[o.id] = Math.max(o.filesAt || 0, ...(o.updates || []).map((n) => n.updated)); const ks = Object.keys(s); if (ks.length > 300) delete s[ks[0]]; store.set("d8-oseen", s);
    if (orders.length) bellOrders(s);
    const kept = drafts(), st = o.status, base = ap(`/api/my/orders/${o.id}`) + "/files/", mine = o.mine || [], open = !["approved", "delivered", "cancelled"].includes(st);
    const steps = stepsHtml(st, o.times || {}, true);
    const files = o.files || [], locked = !!o.locked, n3d = files.filter((f) => is3dName(f.name)).length;
    const alerts = [];
    if (locked) alerts.push(`<div class="pt-alert info">${ICON.lock.replace('width="14" height="14"', 'width="20" height="20"')}<div>${esc(T("p.o.locked"))}
      <br><a href="${esc(D8.waLink(T("p.o.wamsg").replace("{c}", o.code)))}" target="_blank" rel="noopener">${esc(T("p.o.lockask"))}</a></div></div>`);
    else if (files.length) alerts.push(`<div class="pt-alert ok">${ICON.check}<div>${esc(T("p.o.ready.p"))}</div></div>`);
    if (st === "needs_info") alerts.push(`<div class="pt-alert warn">${ICON.warn}<div>${esc(T("p.o.hold"))}</div></div>`);
    const row = (f) => {
      const ext = (f.name.split(".").pop() || "").slice(0, 4);
      return `<li class="out"><span class="ext${f.th ? " pic" : ""}">${f.th ? `<img src="${esc(base + f.fid)}/thumb" alt="" width="64" height="48" loading="lazy" decoding="async">` : esc(ext)}</span>
        <div class="nm"><b title="${esc(f.name)}">${esc(f.name)}</b><small>${esc(D8.size(f.size))} · ${esc(D8.fmtDate(f.at, true))}</small></div>
        ${locked ? `<span class="iconbtn is-locked" title="${esc(T("p.o.lockshort"))}" aria-label="${esc(T("p.o.lockshort"))}">${ICON.lock}</span>`
          : `<a class="iconbtn" href="${esc(base + f.fid)}" download="${esc(f.name)}" aria-label="${esc(T("p.fl.dl"))} ${esc(f.name)}" title="${esc(T("p.fl.dl"))}">${ICON.dl}</a>`}</li>`;
    };
    const det = [["p.dt.order", o.code], ["p.dt.service", svcLabel(o.service)], ["p.o.ref", o.ref], ["p.o.patient", o.patient], ["p.o.doctor", o.doctor], ["p.o.clinic", o.clinic],
      ["p.dt.teeth", o.teeth], ["p.dt.material", o.material], ["p.dt.shade", o.shade], ["p.o.received", o.received ? D8.fmtDate(o.received) : ""], ["p.o.delivered", o.delivered ? D8.fmtDate(o.delivered, true) : ""]]
      .filter((r) => r[1]).map(([k, v]) => `<div><dt>${esc(T(k))}</dt><dd>${esc(v)}</dd></div>`).join("");
    const mineRow = (f) => { const ext = (f.name.split(".").pop() || "").slice(0, 4);
      return `<li class="${f.gone ? "gone" : ""}"><span class="ext">${esc(ext)}</span><div class="nm"><b title="${esc(f.name)}">${esc(f.name)}</b><small>${esc(D8.size(f.size))} · ${esc(f.gone ? T("p.fl.gone") : D8.fmtDate(f.at, true))}</small></div>
        ${f.gone ? "" : `<a class="iconbtn" href="${esc(base + f.fid)}" download="${esc(f.name)}" aria-label="${esc(T("p.fl.dl"))} ${esc(f.name)}" title="${esc(T("p.fl.dl"))}">${ICON.dl}</a>`}</li>`; };
    page(band(`<div><a class="pt-back" href="#/">${ICON.back}${esc(T("p.back"))}</a>
        <h1>${esc(orderTitle(o))}</h1><p class="muted" style="margin:8px 0 0;color:var(--on-brand-2)">${esc(T("p.order").replace("{c}", o.code))}${o.received ? " · " + esc(T("p.o.recv").replace("{d}", D8.fmtDate(o.received))) : ""}</p></div>
        <div>${stChip(st)}</div>`), `
      ${st === "cancelled" ? "" : `<ol class="pt-steps" aria-label="Progress">${steps}</ol>`}
      ${alerts.join("")}
      <div class="pt-grid">
        <div>
          ${notesCard(o.updates, ["delivered", "cancelled"].includes(st))}
          ${(o.previews || []).length || st === "review" ? `<section class="card" aria-labelledby="pvH"><h2 class="h-caps" id="pvH">${esc(T("p.pv.h"))}</h2>${previewRows(o.previews, orderTitle(o)) || `<p class="sub">${esc(T("p.pv.sent"))}</p>`}${st === "review" ? approveBox("") : ""}</section>` : ""}
          <section class="card" aria-labelledby="ofH" id="oFiles">
            <div class="card-head-row"><h2 class="h-caps" id="ofH">${esc(T("p.fl.out"))}</h2>
              ${files.length > 1 && !locked ? `<button class="btn small" type="button" id="oZip">${ICON.dl}${esc(T("zip.btn"))}</button>` : ""}</div>
            ${files.length ? `<ul class="files">${files.map(row).join("")}</ul>` : `<p class="sub">${esc(T("p.o.nofiles.p"))}</p>`}
            ${n3d && !locked ? `<div class="po-3d"><button class="btn small" type="button" id="o3dBtn" aria-expanded="false">${ICON.cube.replace('width="22" height="22"', 'width="16" height="16"')}${esc(T(n3d > 1 ? "p.o.v3dn" : "p.o.v3d").replace("{n}", Math.min(n3d, 4)))}</button><div id="o3dHost" hidden></div></div>` : ""}
          </section>
          ${mine.length || (open && !PV) ? `<section class="card" aria-labelledby="omH" id="oMine"><h2 class="h-caps" id="omH">${esc(T("p.fl.in"))}</h2>${mine.length ? `<ul class="files">${mine.map(mineRow).join("")}</ul>` : `<p class="sub">${esc(T("p.o.addp"))}</p>`}
            ${open && !PV ? addZone() : ""}</section>` : ""}
        </div>
        <aside>
          <section class="card" aria-labelledby="odH"><h2 class="h-caps" id="odH" style="margin-bottom:16px">${esc(T("p.o.dt"))}</h2><dl class="dl">${det}</dl></section>
          ${historyCard(o.log, true)}
          ${costCard(o.cost)}
          <section class="card"><h2 class="h-caps">${esc(T("p.o.ask.h"))}</h2><p class="sub" style="margin:10px 0 14px">${esc(T("p.o.ask.p"))}</p>
            <a class="btn small" id="oAskWa" href="${esc(orderWa(T("p.o.wamsg").replace("{c}", o.code)))}" target="_blank" rel="noopener">${D8.ICON_CHAT.replace("<svg ", '<svg width="16" height="16" ')}WhatsApp · D.EIGHT</a></section>
        </aside>
      </div>`);
    if (!PV) wireActions("/api/my/orders/" + o.id, async () => { curOrder = (await D8.api("/api/my/orders/" + o.id)).order; drawOrder(curOrder); },
      async (files, opts) => { const at = `/api/my/orders/${o.id}/files`; return D8.api(at, { method: "POST", body: { files: await D8.uploadParts(at, files, opts) } }); });
    putBack(kept);
    const zip = document.getElementById("oZip");
    if (zip) zip.addEventListener("click", async () => {
      zip.disabled = true;
      try { await D8.downloadZip(files.map((f) => ({ name: f.name, url: base + f.fid })), o.code + ".zip", (i, n) => { zip.textContent = T("zip.busy").replace("{i}", i).replace("{n}", n); }); }
      catch (err) { D8.toast(err.message); }
      zip.disabled = false; zip.innerHTML = ICON.dl + esc(T("zip.btn"));
    });
    const vb = document.getElementById("o3dBtn"), vh = document.getElementById("o3dHost");
    if (vb) vb.addEventListener("click", async () => {
      const label = (open) => { vb.innerHTML = ICON.cube.replace('width="22" height="22"', 'width="16" height="16"') + esc(open ? T("p.o.v3dclose") : T(n3d > 1 ? "p.o.v3dn" : "p.o.v3d").replace("{n}", Math.min(n3d, 4))); };
      if (!vh.hidden) { if (D8.view3d) D8.view3d.close(vh); vh.hidden = true; vb.setAttribute("aria-expanded", "false"); label(false); return; }
      D8.busy(vb, true);
      try {
        const v = await loadViewer();
        D8.busy(vb, false);
        vh.hidden = false; vb.setAttribute("aria-expanded", "true"); label(true);
        v.gallery(vh, files.filter((f) => is3dName(f.name)).map((f) => ({ url: base + f.fid, name: f.name, size: f.size })), { all: true, go: true });
      } catch (err) { D8.busy(vb, false); D8.toast(err.message); }
    });
  }

  /* ------------------------------------------------------------ new case */
  function renderNew() {
    current = null;
    const d = draft;
    const opt = (v) => `<option value="${esc(v)}"${d.service === v ? " selected" : ""}>${esc(svcLabel(v))}</option>`;
    page(band(`<div><a class="pt-back" href="#/">${ICON.back}${esc(T("p.back"))}</a><h1>${esc(T("p.nf.h"))}</h1><p class="serif">${esc(T("p.nf.serif"))}</p></div>`), `
      <div id="trialSlot">${caseCount !== null && caseCount < 2 ? trialBanner() : ""}</div>
      <form class="form-grid" id="newForm" novalidate>
        <div class="card">
          <details class="ai-box" id="aiBox" hidden${d.aiOpen ? " open" : ""}>
            <summary>${ICON.spark}<span>${esc(T("ai.rx.h"))}</span><span class="tag">AI</span></summary>
            <div class="in">
              <p class="hint" style="margin:0">${esc(T("ai.rx.p"))}</p>
              <label class="sr-only" for="aiText">${esc(T("ai.rx.h"))}</label>
              <textarea class="input" id="aiText" maxlength="4000" placeholder="${esc(T("ai.rx.ph"))}">${esc(d.aiText || "")}</textarea>
              <div class="ai-row">
                <label class="btn small" for="aiPhoto">${ICON.cam}${esc(T("ai.rx.photo"))}</label>
                <input type="file" id="aiPhoto" accept="image/*" capture="environment" hidden>
                <span class="nm" id="aiPhotoName">${esc(d.aiPhoto ? d.aiPhoto.name : "")}</span>
                <button class="btn btn-primary small" type="button" id="aiRead">${esc(T("ai.rx.read"))}</button>
              </div>
              ${d.aiDone ? `<p class="ai-ok">${esc(T("ai.rx.done").replace("{n}", d.aiDone))}</p>` : ""}
              <p class="error" id="aiErr" hidden></p>
            </div>
          </details>
          <fieldset class="fs"><legend><span class="n">1</span><span class="h-caps">${T("p.nf.s1")}</span></legend>
            <div class="row2">
              <div class="full"><label class="field-label" for="nService">${esc(T("p.nf.service"))}</label>
                <select class="input" id="nService" data-k="service"><option value="">${esc(T("p.nf.choose"))}</option>${SERVICES.map(opt).join("")}</select></div>
              <div class="full row2" id="rxBox" style="gap:18px 16px"></div>
              <div><label class="field-label" for="nTeeth">${esc(T("p.nf.teeth"))}</label>
                <input class="input" id="nTeeth" data-k="teeth" maxlength="120" value="${esc(d.teeth)}" placeholder="${esc(T("p.nf.teethph"))}"></div>
              <div><span class="field-label" id="numL">${esc(T("p.nf.num"))}</span>
                <div class="seg" role="radiogroup" aria-labelledby="numL">
                  <label><input type="radio" name="numbering" value="FDI"${d.numbering !== "UNS" ? " checked" : ""}><span>FDI</span></label>
                  <label><input type="radio" name="numbering" value="UNS"${d.numbering === "UNS" ? " checked" : ""}><span>Universal</span></label></div></div>
              <div><label class="field-label" for="nMat">${esc(T("p.nf.material"))}</label>
                <input class="input" id="nMat" data-k="material" maxlength="120" value="${esc(d.material)}" placeholder="${esc(T("p.nf.materialph"))}"></div>
              <div><label class="field-label" for="nShade">${esc(T("p.nf.shade"))}</label>
                <input class="input" id="nShade" data-k="shade" maxlength="40" value="${esc(d.shade)}" placeholder="${esc(T("p.nf.shadeph"))}"></div>
              <div><label class="field-label" for="nNeed">${esc(T("p.nf.needed"))}</label>
                <input class="input" id="nNeed" data-k="neededBy" type="date" value="${esc(d.neededBy)}"></div>
            </div>
          </fieldset>
          <fieldset class="fs"><legend><span class="n">2</span><span class="h-caps">${T("p.nf.s2")}</span></legend>
            ${dropZone("nFiles")}<ul class="picked" id="nList"></ul>
            <p class="field-label" style="margin-top:22px">${esc(T("p.nf.links"))}</p>
            <div id="nLinks"></div>
            <p class="hint">${esc(T("p.nf.linksh"))}</p>
          </fieldset>
          <fieldset class="fs"><legend><span class="n">3</span><span class="h-caps">${T("p.nf.s3")}</span></legend>
            <label class="field-label" for="nNotes">${esc(T("p.nf.notes"))}</label>
            <textarea class="input" id="nNotes" data-k="notes" maxlength="4000" placeholder="${esc(T("p.nf.notesph"))}">${esc(d.notes)}</textarea>
          </fieldset>
          <div class="progress block" id="nProg" hidden><div class="progress-bar"><i></i></div><p></p></div>
          <p class="error" id="nErr" role="alert" hidden></p>
          <div class="warnbox" id="nWarn" hidden></div>
          <div class="submit-row"><p class="hint" style="margin:0;max-width:420px">${esc(T("p.nf.agree"))}</p>
            <button class="btn btn-primary" type="submit" id="nSubmit">${esc(T("p.nf.submit"))}</button></div>
        </div>
        <aside class="card tips"><h2 class="h-caps">${esc(T("p.tips.h"))}</h2>
          <ul>${[1, 2, 3, 4, 5].map((i) => `<li>${esc(T("p.tips." + i))}</li>`).join("")}</ul></aside>
      </form>`);

    const form = document.getElementById("newForm");
    form.querySelectorAll("[data-k]").forEach((el) => el.addEventListener("input", () => { d[el.dataset.k] = el.value; el.classList.remove("ai-filled"); }));
    // AI: fill the form from a photo or text of the prescription
    const aiBox = document.getElementById("aiBox");
    const showAi = () => { aiBox.hidden = !D8.aiOn; };
    showAi(); document.addEventListener("d8:config", showAi, { once: true });
    aiBox.addEventListener("toggle", () => { d.aiOpen = aiBox.open; });
    document.getElementById("aiText").addEventListener("input", (e) => { d.aiText = e.target.value; });
    document.getElementById("aiPhoto").addEventListener("change", (e) => { d.aiPhoto = e.target.files[0] || null; document.getElementById("aiPhotoName").textContent = d.aiPhoto ? d.aiPhoto.name : ""; });
    document.getElementById("aiRead").addEventListener("click", async () => {
      const b = document.getElementById("aiRead"), er = document.getElementById("aiErr");
      er.hidden = true;
      if (!(d.aiText || "").trim() && !d.aiPhoto) { er.textContent = T("ai.rx.need"); er.hidden = false; return; }
      b.disabled = true; b.textContent = T("ai.rx.busy");
      try {
        const image = d.aiPhoto ? await shrinkImage(d.aiPhoto) : "";
        const f = (await D8.api("/api/ai/rx", { method: "POST", body: { text: (d.aiText || "").trim(), image } })).fields;
        const filled = [];
        for (const k of ["service", "teeth", "material", "shade", "neededBy"]) if (f[k]) { d[k] = f[k]; filled.push(k); }
        if (f.numbering) d.numbering = f.numbering;
        if (f.notes) { d.notes = d.notes && !d.notes.includes(f.notes) ? d.notes.trim() + "\n" + f.notes : f.notes; filled.push("notes"); }
        for (const [k, v] of Object.entries(f.rx || {})) { d.rx[k] = v; filled.push("rx_" + k); }
        d.aiFilled = filled; d.aiDone = filled.length; d.aiOpen = true;
        renderNew();
        return;
      } catch (ex) { er.textContent = ex.message; er.hidden = false; }
      b.disabled = false; b.textContent = T("ai.rx.read");
    });
    const rxBox = document.getElementById("rxBox");
    const drawRx = () => {
      rxBox.innerHTML = D8.rxFields(d.service, d.rx);
      rxBox.style.display = rxBox.innerHTML ? "" : "none";
      rxBox.querySelectorAll("[data-rx]").forEach((el) => el.addEventListener("input", () => { d.rx[el.dataset.rx] = el.value; }));
    };
    document.getElementById("nService").addEventListener("change", drawRx);
    drawRx();
    const KEY_ID = { service: "nService", teeth: "nTeeth", material: "nMat", shade: "nShade", neededBy: "nNeed", notes: "nNotes" };
    (d.aiFilled || []).forEach((k) => { const el = document.getElementById(KEY_ID[k] || k); if (el) el.classList.add("ai-filled"); });
    if (caseCount === null) D8.api("/api/my/jobs").then((r) => {
      caseCount = (r.items || []).length;
      const slot = document.getElementById("trialSlot");
      if (slot && caseCount < 2) slot.innerHTML = trialBanner();
    }).catch(() => {});
    form.querySelectorAll('input[name="numbering"]').forEach((r) => r.addEventListener("change", () => { d.numbering = r.value; }));
    const list = document.getElementById("nList");
    const redraw = () => pickedList(list, d.files, (i) => { d.files.splice(i, 1); redraw(); });
    wireDrop("nFiles", (fs) => { fs.forEach((f) => { if (!d.files.some((x) => sameFile(x, f))) d.files.push(f); }); redraw(); });
    redraw();
    const links = document.getElementById("nLinks");
    const drawLinks = () => {
      links.innerHTML = d.links.map((l, i) => `<div class="linkrow"><input class="input" type="url" inputmode="url" data-l="${i}" value="${esc(l)}" placeholder="https://" aria-label="${esc(T("p.nf.links"))} ${i + 1}">
        ${i === d.links.length - 1 && d.links.length < 5 ? `<button class="btn small" type="button" id="addLink" style="height:48px">${ICON.plus}<span class="sr-only">${esc(T("p.nf.addlink"))}</span></button>` : ""}</div>`).join("");
      links.querySelectorAll("[data-l]").forEach((el) => el.addEventListener("input", () => { d.links[+el.dataset.l] = el.value; }));
      const add = document.getElementById("addLink");
      if (add) add.addEventListener("click", () => { d.links.push(""); drawLinks(); links.querySelector(`[data-l="${d.links.length - 1}"]`).focus(); });
    };
    drawLinks();

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = document.getElementById("nErr"), prog = document.getElementById("nProg"), btn = document.getElementById("nSubmit");
      const fail = (m, el) => { err.textContent = m; err.hidden = false; if (el) el.focus(); };
      err.hidden = true;
      d.title = d.title.trim();
      const linkList = d.links.map((l) => l.trim()).filter(Boolean);
      if (linkList.some((l) => !/^https?:\/\/\S+$/i.test(l))) return fail(T("p.nf.badlink"));
      if (!d.files.length && !linkList.length) return fail(T("p.nf.needfile"));
      if (!d.checked) {
        btn.disabled = true; btn.textContent = T("chk.checking");
        const warns = await preCheck(d, linkList);
        btn.disabled = false; btn.textContent = T("p.nf.submit");
        if (warns.length) return showWarns(warns);
      }
      document.getElementById("nWarn").hidden = true;
      D8.busy(btn, true); busy = true; prog.hidden = false;
      const bar = prog.querySelector("i"), txt = prog.querySelector("p");
      bar.style.width = "2%"; txt.textContent = T("p.nf.creating");
      let job;
      try {
        job = (await D8.api("/api/my/jobs", { method: "POST", body: { title: d.title, service: d.service, teeth: d.teeth, numbering: d.numbering,
          material: d.material, shade: d.shade, neededBy: d.neededBy, notes: d.notes, links: linkList,
          rx: Object.fromEntries((D8.RX[d.service] || []).map(([k]) => [k, (d.rx[k] || "").trim()]).filter(([, v]) => v)) } })).job;
      caseCount = (caseCount || 0) + 1;
      } catch (ex) { busy = false; D8.busy(btn, false); prog.hidden = true; return fail(ex.message); }
      recent.set(job.id, { id: job.id, title: job.title, status: job.status, created: job.created, updated: job.updated, lastBy: "client" });
      let upErr = "";
      if (d.files.length) {
        try { job = (await D8.uploadJobFiles(job.id, d.files, { onProgress: (p) => { bar.style.width = Math.max(4, p.pct) + "%"; txt.textContent = p.text; } })).job; }
        catch (ex) { upErr = ex.message; }
      }
      busy = false;
      draft = freshDraft();
      current = job;
      d.checked = false;
      if (upErr) D8.toast(T("p.nf.partial").replace("{e}", upErr)); else D8.toast(T("p.nf.done"));
      location.hash = "#/case/" + job.id;
    });
  }

  // Things worth a second look before a case is sent: missing details for the service, possible patient names, damaged files.
  async function preCheck(d, linkList) {
    const w = [], rx = d.rx || {}, svc = d.service;
    const names = d.files.map((f) => f.name.toLowerCase());
    const scans = names.filter((n) => /\.(stl|ply|obj|dcm)$/.test(n)).length;
    const implant = svc === "Implant restorations" || svc === "All-on-X & bars";
    if (implant && !(rx.implant_system || "").trim()) w.push(T("chk.implant_system"));
    if (svc === "Implant restorations" && !(rx.scan_body || "").trim()) w.push(T("chk.scan_body"));
    if (svc === "Surgical guides") {
      if (!names.some((n) => /\.(zip|dcm|7z|rar)$/.test(n)) && !linkList.length) w.push(T("chk.dicom"));
      if (!(rx.implant_system || "").trim() || !(rx.sleeve || "").trim()) w.push(T("chk.sleeve"));
    }
    if (["Crown & bridge", "Implant restorations", "All-on-X & bars", "Wax-up & smile design"].includes(svc) && scans < 2 && !linkList.length && !names.some((n) => n.endsWith(".zip"))) w.push(T("chk.bite"));
    if (["Crown & bridge", "Implant restorations"].includes(svc) && !d.teeth.trim()) w.push(T("chk.teeth"));
    if (["Crown & bridge", "Implant restorations", "All-on-X & bars"].includes(svc) && !d.material.trim()) w.push(T("chk.material"));
    if (svc === "Wax-up & smile design" && !names.some((n) => /\.(jpe?g|png|heic|webp)$/.test(n))) w.push(T("chk.photo"));
    for (const f of d.files) {
      const r = await D8.meshResult(f, false);
      if (r && r.level !== "ok") w.push(f.name + ": " + r.warn.join(" "));
    }
    if (D8.aiOn) {
      try {
        const r = await Promise.race([D8.api("/api/ai/check", { method: "POST", body: { title: d.title, notes: d.notes, files: d.files.map((f) => f.name) } }),
          new Promise((res) => setTimeout(() => res(null), 8000))]);
        if (r && r.patient) w.push(T("chk.patient").replace("{found}", r.found || ""));
      } catch {}
    }
    return w;
  }
  function showWarns(warns) {
    const box = document.getElementById("nWarn");
    box.innerHTML = `<h3 class="h-caps">${esc(T("chk.title"))}</h3><ul>${warns.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <div class="btns"><button class="btn small" type="button" id="wFix">${esc(T("chk.fix"))}</button><button class="btn btn-primary small" type="button" id="wSend">${esc(T("chk.send"))}</button></div>`;
    box.hidden = false;
    box.scrollIntoView({ behavior: "smooth", block: "center" });
    document.getElementById("wFix").onclick = () => { box.hidden = true; window.scrollTo({ top: 0, behavior: "smooth" }); };
    document.getElementById("wSend").onclick = () => { draft.checked = true; document.getElementById("newForm").requestSubmit(); };
  }
  // Downscale a photo to keep the upload small (max 1400 px, JPEG).
  async function shrinkImage(file) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.82);
  }

  /* ------------------------------------------------------------ profile */
  async function renderProfile() {
    current = null;
    loading("form");
    let p;
    try { p = (await D8.api("/api/my/profile")).profile || {}; }
    catch (err) { if (err.status === 401) { user = null; return renderSignIn(); } return failed(err.message); }
    const avatar = user.picture ? `<img src="${esc(user.picture)}" alt="" referrerpolicy="no-referrer" style="width:56px;height:56px;border-radius:50%">` : "";
    page(band(`<div><span class="eyebrow">${esc(T("p.eyebrow"))}</span><h1>${esc(T("p.pf.h"))}</h1><p class="serif">${esc(T("p.pf.serif"))}</p></div>`), `
      <div class="form-grid">
        <form class="card" id="pfForm" novalidate>
          <div style="display:flex;align-items:center;gap:16px;margin-bottom:24px">${avatar}<div><span class="field-label" style="margin:0 0 4px">${esc(T("p.pf.google"))}</span>
            <b style="color:var(--navy)">${esc(user.name || "")}</b><div class="muted" style="word-break:break-all">${esc(user.email)}</div></div></div>
          <div class="row2">
            <div class="full"><label class="field-label" for="pfPractice">${esc(T("p.pf.practice"))}</label><input class="input" id="pfPractice" maxlength="120" autocomplete="organization" value="${esc(p.practice || "")}"></div>
            <div><label class="field-label" for="pfCountry">${esc(T("p.pf.country"))}</label><input class="input" id="pfCountry" maxlength="60" autocomplete="country-name" value="${esc(p.country || "")}"></div>
            <div><label class="field-label" for="pfPhone">${esc(T("p.pf.phone"))}</label><input class="input" id="pfPhone" maxlength="40" type="tel" autocomplete="tel" value="${esc(p.phone || "")}"></div>
          </div>
          <p class="hint">${esc(T("p.pf.note"))}</p>
          <p class="error" id="pfErr" hidden></p>
          <div class="submit-row"><button class="btn btn-danger small" type="button" id="pfOut">${esc(T("p.pf.out"))}</button>
            <button class="btn btn-primary" type="submit" id="pfSave">${esc(T("p.pf.save"))}</button></div>
        </form>
      </div>`);
    document.getElementById("pfOut").addEventListener("click", D8.signOut);
    document.getElementById("pfForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = document.getElementById("pfSave"), err = document.getElementById("pfErr");
      D8.busy(btn, true); err.hidden = true;
      try {
        await D8.api("/api/my/profile", { method: "POST", body: { practice: document.getElementById("pfPractice").value, country: document.getElementById("pfCountry").value, phone: document.getElementById("pfPhone").value } });
        D8.done(btn, T("p.pf.ok"));
      } catch (ex) { D8.busy(btn, false); err.textContent = ex.message; err.hidden = false; }
    });
  }
})();
