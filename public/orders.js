/* D.EIGHT workspace — order book: order list and search, entry form (new, redo R, next stage C), order page with
   workflow, items and money, team chat by order code, and the dashboard. Uses the D1 API (/api/orders…).
   What each person sees follows their permissions; the server strips money for anyone without billing.view. */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => D8.esc(s);
  const api = (p, o) => D8.api(p, o);
  const can = (p) => D8.can(p);
  const ws = () => D8.ws;
  D8.wsRoutes = D8.wsRoutes || [];

  /* ------------------------------------------------------------ labels and formatting */
  const OST = { new: "Mới nhận", design: "Đang thiết kế", qc: "Chờ QC", fix: "QC trả sửa", ready: "Đã qua QC", review: "Chờ khách duyệt",
    revise: "Khách yêu cầu sửa", approved: "Khách đã duyệt", delivered: "Đã giao", hold: "Tạm dừng", cancelled: "Đã hủy" };
  const OST_ORDER = ["new", "design", "qc", "fix", "ready", "review", "revise", "approved", "delivered", "hold", "cancelled"];
  const KIND = { new: "Đơn mới", redo: "Làm lại", continue: "Làm tiếp" };
  const CHARGE = { charge: "Tính tiền", free: "Miễn phí", warranty: "Bảo hành (miễn phí)" };
  const UNIT = { unit: "răng / đơn vị", arch: "hàm", bridge: "cầu", set: "bộ", case: "ca", hour: "giờ" };
  D8.OST = OST; D8.OST_ORDER = OST_ORDER; D8.UNIT_LABEL = UNIT;
  D8.ostChip = (s) => `<span class="ost ost-${esc(s)}">${esc(OST[s] || s)}</span>`;
  // code 26102101R1C2: stage 1 is the plain code, C2 = stage 2, R1 = first redo
  const lastSeg = (code) => { const m = /([RC])(\d+)$/.exec(String(code || "")); return m ? { k: m[1], n: +m[2] } : null; };
  const codeSteps = (code) => (String(code || "").match(/[RC]\d+/g) || []).map((x) => (x[0] === "R" ? "làm lại " + x.slice(1) : "giai đoạn " + x.slice(1))).join(" → ");
  const kindText = (o) => { const l = lastSeg(o.code); return !l ? (o.kind === "new" || !o.kind ? "Đơn mới · giai đoạn 1" : KIND[o.kind]) : l.k === "R" ? "Làm lại lần " + l.n : "Làm tiếp · giai đoạn " + l.n; };
  const kindChip = (o) => { const l = lastSeg(o.code); return l ? `<span class="okind okind-${l.k === "R" ? "redo" : "continue"}">${esc(l.k === "R" ? "Làm lại " + l.n : "Giai đoạn " + l.n)}</span>` : ""; };
  D8.codeSteps = codeSteps;
  D8.fmtMoney = (v, cur) => {
    if (v === null || v === undefined || v === "" || isNaN(v)) return "—";
    if (cur === "VND") return Math.round(v).toLocaleString("vi-VN") + " ₫";
    return "US$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: Number(v) % 1 ? 2 : 0, maximumFractionDigits: 2 });
  };
  const money = D8.fmtMoney;
  const fmtDay = (d) => (d ? d.slice(8, 10) + "/" + d.slice(5, 7) + "/" + d.slice(0, 4) : "");
  const vnToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const vnDayOf = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
  const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const toLocalInput = (ms) => (ms ? new Date(ms + 7 * 3600000).toISOString().slice(0, 16) : "");
  const name = (e) => (e ? ws().teamName(e) : "");
  const money_ = () => can("billing.view");
  const ICON = {
    plus: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>',
    x: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
    img: '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2.5" y="4" width="15" height="12" rx="2"/><circle cx="7" cy="8.5" r="1.5"/><path d="M3 14l4.5-4 3.5 3 2.5-2 4 3.5"/></svg>',
    xl: '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M5 2.5h7l4 4V17a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 5 17z"/><path d="M12 2.5v4h4M8 10l4 5M12 10l-4 5"/></svg>',
    redo: '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 10a6 6 0 1 0 2-4.5M4 3v3.5h3.5"/></svg>',
    next: '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 10h11M11 5l5 5-5 5"/></svg>',
    edit: '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M13.5 3.5l3 3L7 16H4v-3z"/></svg>',
    chat: '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M3 5h14v9H8l-4 3v-3H3z"/></svg>',
    clip: '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M15.5 9.5 10 15a3.5 3.5 0 0 1-5-5l6-6a2.3 2.3 0 0 1 3.3 3.3l-6 6a1.2 1.2 0 0 1-1.7-1.7L12 6.2"/></svg>',
    warn: '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M10 3 18 17H2z"/><path d="M10 8.5v4M10 14.6v.1"/></svg>',
    send: '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 2.5 9 11M17.5 2.5 12 17.5l-3-6.5-6.5-3z"/></svg>',
    sent: '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10.5l4 4 8-9"/></svg>',
    up: '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M10 15V5M6 9l4-4 4 4M4 16.5h12"/></svg>',
  };
  D8.ORDER_ICON = ICON;
  const parseHash = () => {
    const h = location.hash.replace(/^#/, ""), i = h.indexOf("?");
    return { path: i < 0 ? h : h.slice(0, i), q: new URLSearchParams(i < 0 ? "" : h.slice(i + 1)) };
  };
  // Teeth typed as "11, 21", "14-16" or Universal "3-5": how many units
  const FDI = [[18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28], [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38]];
  function teethCount(s) {
    const set = new Set();
    for (const tok of String(s || "").replace(/[–—]/g, "-").split(/[,;\s]+/).filter(Boolean)) {
      const r = /^(\d{1,2})-(\d{1,2})$/.exec(tok);
      if (r) {
        const a = +r[1], b = +r[2];
        const row = FDI.find((x) => x.includes(a) && x.includes(b));
        if (row) { const i = row.indexOf(a), k = row.indexOf(b); row.slice(Math.min(i, k), Math.max(i, k) + 1).forEach((n) => set.add(n)); }
        else if (a >= 1 && b <= 32 && a <= 32) for (let n = Math.min(a, b); n <= Math.max(a, b); n++) set.add("u" + n);
      } else if (/^\d{1,2}$/.test(tok)) set.add(+tok);
    }
    return set.size;
  }
  D8.teethCount = teethCount;

  /* ------------------------------------------------------------ shared lists */
  let products = null, customers = null, productsAt = 0, customersAt = 0;
  D8.book = {
    async products(force) {
      if (force || !products || Date.now() - productsAt > 120000) { products = (await api("/api/products")).products || []; productsAt = Date.now(); }
      return products;
    },
    async customers(force) {
      if (force || !customers || Date.now() - customersAt > 60000) { customers = (await api("/api/customers")).customers || []; customersAt = Date.now(); }
      return customers;
    },
    drop() { products = null; customers = null; },
    custLabel: (c) => (c ? c.code + " — " + c.name : ""),
  };
  const noDbPanel = (err) => `<div class="pt-empty"><img src="/brand/symbol.svg" alt=""><h2 class="h-caps">Chưa kết nối cơ sở dữ liệu</h2>
    <p>${esc(err && err.message ? err.message : "")}</p><p class="muted">Xem hướng dẫn trong mục <a href="#settings">Cài đặt</a>.</p></div>`;
  D8.noDbPanel = noDbPanel;

  /* ------------------------------------------------------------ order list */
  const FLAGS = { answered: "Khách đã trả lời note", pending: "Note chờ duyệt", links: "Ca chỉ có link, chưa có file" };
  const L = { q: "", flag: "", status: "open", customer: "", designer: "", preset: "all", from: "", to: "", pay: "", kind: "", offset: 0, sort: "" };
  let listData = null, listBusy = 0;
  const PRESETS = [["all", "Mọi lúc"], ["today", "Hôm nay"], ["7d", "7 ngày qua"], ["month", "Tháng này"], ["lastmonth", "Tháng trước"], ["year", "Năm nay"], ["custom", "Chọn ngày…"]];
  function presetRange(p) {
    const t = vnToday();
    if (p === "today") return [t, t];
    if (p === "7d") return [addDays(t, -6), t];
    if (p === "month") return [t.slice(0, 8) + "01", t];
    if (p === "lastmonth") { const first = t.slice(0, 8) + "01", end = addDays(first, -1); return [end.slice(0, 8) + "01", end]; }
    if (p === "year") return [t.slice(0, 4) + "-01-01", t];
    return ["", ""];
  }
  const STATUS_TABS = [["open", "Đang làm"], ["work", "Đang thiết kế"], ["qc", "Chờ QC"], ["review", "Chờ duyệt"], ["delivered", "Đã giao"], ["hold", "Tạm dừng"], ["cancelled", "Đã hủy"], ["", "Tất cả"]];
  function tabCount(counts, k) {
    const sum = (list) => list.reduce((t, s) => t + (counts[s] || 0), 0);
    if (k === "open") return sum(OST_ORDER.filter((s) => s !== "delivered" && s !== "cancelled"));
    if (k === "work") return sum(["new", "design", "fix", "revise"]);
    if (k === "review") return sum(["review", "approved", "ready"]);
    if (!k) return sum(OST_ORDER);
    return counts[k] || 0;
  }
  function listQuery(extra = {}) {
    const p = new URLSearchParams();
    const st = { review: "review,approved,ready" }[L.status] || L.status;
    const vals = { q: L.q, status: st, customer: L.customer, designer: L.designer, from: L.from, to: L.to, pay: L.pay, kind: L.kind, sort: L.sort, flag: L.flag, limit: 50, offset: L.offset, ...extra };
    for (const [k, v] of Object.entries(vals)) if (v !== "" && v !== null && v !== undefined) p.set(k, v);
    return p.toString();
  }
  async function drawOrders(q) {
    if (q) {
      const flag = FLAGS[q.get("flag")] ? q.get("flag") : "";
      if (flag) Object.assign(L, { q: "", status: "", customer: "", designer: "", kind: "", pay: "", preset: "all", from: "", to: "", offset: 0 });
      else if (L.flag) L.status = "open";
      L.flag = flag;
      for (const k of ["customer", "designer", "status", "pay", "kind", "q"]) if (q.has(k)) L[k] = q.get(k);
      if (q.has("from") || q.has("to")) { L.preset = "custom"; L.from = q.get("from") || ""; L.to = q.get("to") || ""; }
    }
    const W = ws();
    W.setBand("Đơn hàng", "", {
      right: `<div class="band-btns">${can("orders.edit") ? `<a class="btn btn-cream small" href="#orders/new">${ICON.plus}Đơn mới</a><a class="btn btn-light small" href="#import/orders">Nhập Excel</a>` : ""}${can("export.csv") ? `<button class="btn btn-light small" type="button" id="oExport">${ICON.xl}Xuất Excel</button>` : ""}</div>` });
    W.show("p-orders", true);
    const host = $("p-orders");
    if (!host.dataset.built) {
      host.dataset.built = "1";
      host.innerHTML = `<div class="o-tools">
          <div class="o-search"><input class="input pt-search" type="search" id="oQ" placeholder="Tìm đơn nào?" aria-label="Tìm đơn hàng" autocomplete="off"></div>
          <div class="o-filt">
            <select class="input" id="oPreset" aria-label="Thời gian">${PRESETS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
            <span class="o-range" id="oRange" hidden><input class="input" type="date" id="oFrom" aria-label="Từ ngày"><span>–</span><input class="input" type="date" id="oTo" aria-label="Đến ngày"></span>
            <select class="input" id="oCust" aria-label="Khách hàng"><option value="">Mọi khách hàng</option></select>
            <select class="input" id="oDes" aria-label="KTV"><option value="">Mọi KTV</option><option value="me">Đơn của tôi</option></select>
            <select class="input" id="oKind" aria-label="Loại đơn"><option value="">Mọi loại đơn</option><option value="new">Đơn mới</option><option value="redo">Làm lại (R)</option><option value="continue">Làm tiếp (C)</option></select>
            ${money_() ? `<select class="input" id="oPay" aria-label="Thanh toán"><option value="">Mọi thanh toán</option><option value="due">Còn nợ</option><option value="paid">Đã thu đủ</option></select>` : ""}
          </div></div>
        <div class="pt-filters o-tabs" id="oTabs" role="group" aria-label="Trạng thái"></div>
        <div class="o-sum" id="oSum" aria-live="polite"></div>
        <div id="oList"></div>
        <div class="o-more" id="oMore" hidden><button class="btn small" type="button" id="oMoreBtn">Xem thêm</button></div>
        <p class="error" id="oErr" hidden></p>`;
      let t;
      $("oQ").addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { L.q = $("oQ").value.trim(); L.offset = 0; loadList(); }, 250); });
      $("oPreset").addEventListener("change", () => {
        L.preset = $("oPreset").value; $("oRange").hidden = L.preset !== "custom";
        if (L.preset !== "custom") { [L.from, L.to] = presetRange(L.preset); } else { L.from = $("oFrom").value; L.to = $("oTo").value; }
        L.offset = 0; loadList();
      });
      for (const id of ["oFrom", "oTo"]) $(id).addEventListener("change", () => { L.from = $("oFrom").value; L.to = $("oTo").value; L.offset = 0; loadList(); });
      const sel = { oCust: "customer", oDes: "designer", oKind: "kind", oPay: "pay" };
      for (const [id, k] of Object.entries(sel)) if ($(id)) $(id).addEventListener("change", () => { L[k] = $(id).value; L.offset = 0; loadList(); });
      $("oMoreBtn").addEventListener("click", () => { L.offset = (listData ? listData.items.length : 0); loadList(true); });
    }
    $("oQ").value = L.q; $("oPreset").value = L.preset; $("oRange").hidden = L.preset !== "custom"; $("oFrom").value = L.from; $("oTo").value = L.to;
    if ($("oKind")) $("oKind").value = L.kind; if ($("oPay")) $("oPay").value = L.pay;
    const ex = $("oExport"); if (ex) ex.addEventListener("click", () => exportOrders(ex));
    // filters that need lists
    D8.book.customers().then((cs) => {
      const s = $("oCust"); if (!s) return;
      s.innerHTML = '<option value="">Mọi khách hàng</option>' + cs.map((c) => `<option value="${c.id}">${esc(c.code + " — " + c.name)}</option>`).join("");
      s.value = L.customer;
    }).catch(() => { const s = $("oCust"); if (s) s.hidden = true; });
    const ds = $("oDes");
    const team = W.team().filter((x) => x.design);
    ds.innerHTML = '<option value="">Mọi KTV</option><option value="me">Đơn của tôi</option>' + (can("orders.view") || can("cases.assign") ? '<option value="none">Chưa giao KTV</option>' + team.map((x) => `<option value="${esc(x.email)}">${esc(x.name || x.email)}</option>`).join("") : "");
    ds.value = L.designer;
    W.show("p-orders");
    loadList();
  }
  async function loadList(append) {
    const my = ++listBusy;
    const list = $("oList");
    if (!append && !listData) list.innerHTML = D8.skel.rows(5);
    else if (!append) list.classList.add("is-stale");
    try {
      const d = await api("/api/orders?" + listQuery());
      if (my !== listBusy) return;
      if (append && listData) d.items = [...listData.items, ...d.items];
      listData = d;
      $("oErr").hidden = true;
      drawList();
    } catch (err) {
      if (my !== listBusy) return;
      if (err.data && err.data.code === "no_db") { list.innerHTML = noDbPanel(err); return; }
      $("oErr").textContent = err.message; $("oErr").hidden = false;
    } finally { list.classList.remove("is-stale"); }
  }
  function drawList() {
    const d = listData, counts = d.statusCounts || {};
    $("oTabs").innerHTML = STATUS_TABS.map(([k, l]) => `<button type="button" data-st="${k}" aria-pressed="${L.status === k}">${esc(l)}<b>${tabCount(counts, k)}</b></button>`).join("");
    $("oTabs").querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", () => { L.status = b.dataset.st; L.offset = 0; loadList(); }));
    const sums = (d.sums || []).map((s) => `<span><b>${money(s.total, s.currency)}</b> thành tiền</span><span>đã thu <b>${money(s.paid, s.currency)}</b></span><span class="${s.due > 0 ? "due" : ""}">còn nợ <b>${money(s.due, s.currency)}</b></span>`).join('<i class="sep"></i>');
    $("oSum").innerHTML = `${L.flag ? `<a class="chip warn o-flag" href="#orders" title="Bỏ lọc này">${esc(FLAGS[L.flag])} ${ICON.x}</a>` : ""}<span><b>${d.count}</b> đơn</span><span><b>${(+d.units || 0).toLocaleString("vi-VN")}</b> đơn vị</span>${sums ? '<i class="sep"></i>' + sums : ""}`;
    const m = money_();
    if (!d.items.length) {
      $("oList").innerHTML = `<div class="pt-empty"><img src="/brand/symbol.svg" alt=""><h2 class="h-caps">${d.count || L.q || L.flag || L.status !== "open" ? "Không có đơn nào khớp" : "Chưa có đơn hàng"}</h2>
        <p>${L.q || L.customer || L.designer ? "Thử bộ lọc khác hoặc xóa ô tìm kiếm." : can("orders.edit") ? "Bấm Đơn mới để nhập đơn, hoặc nhập các đơn cũ từ Excel." : "Các đơn được giao cho bạn sẽ hiện ở đây."}</p>
        ${can("orders.edit") && !L.q ? '<p><a class="btn btn-primary small" href="#orders/new">Đơn mới</a> <a class="btn small" href="#import/orders">Nhập Excel</a></p>' : ""}</div>`;
      $("oMore").hidden = true; return;
    }
    $("oList").innerHTML = `<div class="tbl-wrap o-tbl-wrap"><table class="tbl o-tbl"><thead><tr><th>Mã đơn</th><th>Ngày nhận</th><th>Khách hàng</th><th>Bệnh nhân</th><th>Hạng mục</th><th>KTV · QC</th><th>Trạng thái</th>${m ? '<th class="num">Thành tiền</th><th class="num">Còn nợ</th>' : ""}</tr></thead>
      <tbody>${d.items.map((o) => `<tr data-href="#orders/${o.id}" tabindex="0">
        <td class="o-code"><a href="#orders/${o.id}">${esc(o.code)}</a>${o.unread ? '<span class="o-dot" title="Tin nhắn nội bộ chưa đọc"></span>' : ""}${kindChip(o)}${o.source === "portal" ? '<span class="okind okind-portal">Cổng khách</span>' : ""}</td>
        <td data-l="Ngày nhận">${esc(fmtDay(o.day))}${o.due_at && !["delivered", "cancelled"].includes(o.status) ? `<small class="${o.due_at < Date.now() ? "late" : ""}">hạn ${esc(D8.fmtDate(o.due_at, true))}</small>` : ""}</td>
        <td data-l="Khách hàng"><b>${esc(o.customer_code)}</b> <span class="muted">${esc(o.customer_name)}</span>${o.clinic || o.doctor ? `<small>${esc([o.clinic, o.doctor].filter(Boolean).join(" · "))}</small>` : ""}</td>
        <td data-l="Bệnh nhân">${esc(o.patient || "—")}${o.ref ? `<small>Mã khách: ${esc(o.ref)}</small>` : ""}</td>
        <td data-l="Hạng mục">${esc(o.items_text || "—")}</td>
        <td data-l="KTV · QC">${esc(name(o.designer) || "—")}${o.qc ? `<small>QC ${esc(name(o.qc))}</small>` : ""}</td>
        <td data-l="Trạng thái">${D8.ostChip(o.status)}${o.charge && o.charge !== "charge" ? `<small>${esc(CHARGE[o.charge])}</small>` : ""}</td>
        ${m ? `<td class="num" data-l="Thành tiền">${esc(money(o.total, o.currency))}</td><td class="num ${o.due > 0 && o.status !== "cancelled" ? "due" : ""}" data-l="Còn nợ">${o.status === "cancelled" ? "—" : esc(money(o.due, o.currency))}</td>` : ""}</tr>`).join("")}</tbody></table></div>`;
    $("oList").querySelectorAll("tr[data-href]").forEach((tr) => {
      tr.addEventListener("click", (e) => { if (!e.target.closest("a")) location.hash = tr.dataset.href; });
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") location.hash = tr.dataset.href; });
    });
    $("oMore").hidden = d.items.length >= d.count;
    $("oMoreBtn").textContent = "Xem thêm (" + (d.count - d.items.length) + " đơn)";
  }
  async function exportOrders(btn) {
    D8.busy(btn, true);
    try {
      const [from, to] = L.from || L.to ? [L.from || "2000-01-01", L.to || vnToday()] : [addDays(vnToday(), -365 * 5), vnToday()];
      await D8.exportBook({ from, to, title: "Don-hang" });
    } catch (err) { D8.toast(err.message); }
    D8.busy(btn, false);
  }

  /* ------------------------------------------------------------ the order form (new, edit, redo, next stage) */
  async function drawForm(id, q) {
    const W = ws();
    const kind = q.get("redo") ? "redo" : q.get("continue") ? "continue" : "new";
    const parentId = +(q.get("redo") || q.get("continue") || 0);
    W.setBand(id ? "Sửa đơn" : kind === "redo" ? "Đơn làm lại" : kind === "continue" ? "Đơn làm tiếp giai đoạn" : "Đơn mới", "", { back: true, backHref: id ? "#orders/" + id : parentId ? "#orders/" + parentId : "#orders", backText: id ? "Đơn hàng" : "Đơn hàng" });
    W.show("p-order-edit", true);
    const host = $("p-order-edit");
    host.innerHTML = D8.skel.form();
    let order = null, items = [], parent = null, prods, custs;
    try {
      [prods, custs] = await Promise.all([D8.book.products(), D8.book.customers()]);
      if (id) { const d = await api("/api/orders/" + id); order = d.order; items = d.items; }
      if (parentId) { const d = await api("/api/orders/" + parentId); parent = d.order; items = d.items.map(({ id: _i, price: _p, amount: _a, ...x }) => x); }
    } catch (err) { host.innerHTML = err.data && err.data.code === "no_db" ? noDbPanel(err) : `<p class="error">${esc(err.message)}</p>`; return; }
    if (!prods.length) {
      host.innerHTML = `<div class="pt-empty"><img src="/brand/symbol.svg" alt=""><h2 class="h-caps">Chưa có mã hàng</h2><p>Đơn hàng dùng chung danh mục mã hàng. Tạo danh mục trước (có sẵn danh mục mẫu 20 mã để sửa lại).</p>
        <p>${can("pricing.manage") ? '<a class="btn btn-primary small" href="#catalog">Mở Mã hàng &amp; bảng giá</a>' : "Nhờ quản trị tạo danh mục mã hàng."}</p></div>`;
      W.show("p-order-edit"); return;
    }
    const src = order || parent || {};
    const portal = !!(order && order.job_id);
    const canPrice = can("billing.edit"), canAssign = can("cases.assign") && !portal, canStatus = can("cases.status") && !portal;
    const cust0 = custs.find((c) => c.id === (src.customer_id || +q.get("customer") || 0));
    const today = vnToday();
    const st = { cust: cust0 || null, prices: null, codeEdit: false, items: items.length ? items.map((x) => ({ ...x, auto: false })) : [{ product: "", teeth: "", qty: 1, note: "", auto: true }] };
    const designers = W.team().filter((t) => t.design), qcs = W.team().filter((t) => t.qc);
    const opt = (list, sel, none) => `<option value="">${none}</option>` + list.map((t) => `<option value="${esc(t.email)}"${t.email === sel ? " selected" : ""}>${esc((t.name || t.email) + " · " + t.label)}</option>`).join("") +
      (sel && !list.some((t) => t.email === sel) ? `<option value="${esc(sel)}" selected>${esc(name(sel))}</option>` : "");
    const svc = (v) => ["", ...D8.SERVICES].map((s) => `<option value="${esc(s)}"${s === (v || "") ? " selected" : ""}>${esc(s ? D8.svcLabel(s) : "— Chọn —")}</option>`).join("");
    const charge0 = order ? order.charge || "charge" : kind === "redo" ? "warranty" : "charge";
    host.innerHTML = `<form id="ofForm" class="of" novalidate>
      <div class="of-main">
        ${parent ? `<div class="pt-alert info">${ICON.redo}<div>${kind === "redo" ? "Làm lại" : "Làm tiếp giai đoạn sau"} từ đơn <a href="#orders/${parent.id}"><b>${esc(parent.code)}</b></a> → mã đơn mới <b id="ofKidCode">…</b>. ${kind === "redo" ? "Làm lại thêm R + số lần làm lại (R1, R2…)." : "Giai đoạn 1 là mã gốc, làm tiếp thêm C + số giai đoạn (C2, C3…)."}</div></div>` : ""}
        ${portal ? `<div class="pt-alert info">${ICON.chat}<div>Đơn này khách gửi qua cổng khách hàng. Khách hàng, ngày nhận, phân công và trạng thái theo trang ca; ở đây sửa hạng mục, thông tin và tiền.</div></div>` : ""}
        <section class="card"><h2 class="h-caps">Thông tin đơn</h2>
          <div class="of-grid3">
            <div><label class="field-label" for="ofDay">Ngày nhận</label><input class="input" type="date" id="ofDay" value="${esc(src.day && order ? src.day : today)}"${portal || parent ? " disabled" : ""} required></div>
            <div><label class="field-label" for="ofCode">Mã đơn</label>
              <div class="of-code"><output id="ofCodeOut">${esc(order ? order.code : "…")}</output>${!parent && !portal && (!order || order.kind === "new") ? '<button class="linkbtn" type="button" id="ofCodeEdit">Sửa mã</button>' : ""}</div>
              <input class="input" id="ofCode" hidden placeholder="Mã đơn cũ là gì?" value="${esc(order ? order.code : "")}" autocomplete="off" style="text-transform:uppercase">
              <p class="hint" id="ofCodeHint"></p></div>
            <div><label class="field-label" for="ofDue">Hạn giao</label><input class="input" type="datetime-local" id="ofDue" value="${esc(toLocalInput(src.due_at && order ? src.due_at : 0))}"></div>
          </div>
          <div class="of-grid2">
            <div><label class="field-label" for="ofCust">Khách hàng (labo / phòng khám / bác sĩ trả tiền)</label>
              <input class="input" id="ofCust" list="ofCustList" autocomplete="off" placeholder="Khách nào?" value="${esc(D8.book.custLabel(cust0))}"${portal || parent ? " disabled" : ""} required>
              <datalist id="ofCustList">${custs.filter((c) => c.active).map((c) => `<option value="${esc(D8.book.custLabel(c))}"></option>`).join("")}</datalist>
              <p class="hint" id="ofCustHint">${cust0 ? esc(cust0.kind === "lab" ? "Labo" : "Khách") + " · tiền " + esc(cust0.currency) : can("customers.edit") ? '<a href="#customers/new">+ Thêm khách mới</a>' : ""}</p></div>
            <div><label class="field-label" for="ofRef">Mã của khách</label><input class="input" id="ofRef" maxlength="80" value="${esc(src.ref || "")}" placeholder="Mã ca bên khách là gì?"></div>
            <div><label class="field-label" for="ofClinic">Nha khoa / phòng khám</label><input class="input" id="ofClinic" maxlength="120" list="ofClinicList" value="${esc(src.clinic || "")}" placeholder="Nha khoa nào?"><datalist id="ofClinicList"></datalist></div>
            <div><label class="field-label" for="ofDoctor">Bác sĩ</label><input class="input" id="ofDoctor" maxlength="120" list="ofDoctorList" value="${esc(src.doctor || "")}" placeholder="Bác sĩ nào?"><datalist id="ofDoctorList"></datalist></div>
            <div class="span2"><label class="field-label" for="ofPatient">Bệnh nhân</label><input class="input" id="ofPatient" maxlength="120" value="${esc(src.patient || "")}" placeholder="Bệnh nhân là ai?"></div>
          </div>
          <div id="ofDupes" class="of-dupes" aria-live="polite" hidden></div></section>
        <section class="card"><div class="card-head-row"><h2 class="h-caps">Hạng mục</h2></div>
          <div class="of-items" id="ofItems"></div>
          <datalist id="ofProdList">${prods.filter((p) => p.active).map((p) => `<option value="${esc(p.code)}">${esc(p.name)}</option>`).join("")}</datalist>
          <div class="wf-actions"><button class="btn small" type="button" id="ofAdd">${ICON.plus}Thêm hạng mục</button></div>
        </section>
        <section class="card"><h2 class="h-caps">Thiết kế</h2>
          <div class="of-grid3">
            <div><label class="field-label" for="ofSvc">Dịch vụ</label><select class="input" id="ofSvc">${svc(src.service)}</select></div>
            <div><label class="field-label" for="ofMat">Vật liệu</label><input class="input" id="ofMat" maxlength="120" value="${esc(src.material || "")}"></div>
            <div><label class="field-label" for="ofShade">Màu răng</label><input class="input" id="ofShade" maxlength="40" value="${esc(src.shade || "")}"></div>
          </div>
          <label class="field-label" for="ofNotes" style="margin-top:14px">Yêu cầu của bác sĩ</label>
          <textarea class="input" id="ofNotes" rows="3" maxlength="4000" placeholder="Bác sĩ yêu cầu gì?">${esc(src.notes || "")}</textarea>
          ${!order ? `<label class="field-label" for="ofChat" style="margin-top:14px">Nhắn cho KTV / QC <span class="opt">(vào chat nội bộ của đơn)</span></label><textarea class="input" id="ofChat" rows="2" maxlength="4000"></textarea>` : ""}
        </section>
        ${canAssign || canStatus ? `<section class="card"><h2 class="h-caps">Phân công &amp; trạng thái</h2><div class="of-grid3">
          ${canAssign ? `<div><label class="field-label" for="ofDes">KTV thiết kế</label><select class="input" id="ofDes">${opt(designers, src.designer && order ? src.designer : parent ? parent.designer : "", "— Chưa giao —")}</select></div>
            <div><label class="field-label" for="ofQc">QC</label><select class="input" id="ofQc">${opt(qcs, src.qc && order ? src.qc : parent ? parent.qc : "", "— Chưa giao —")}</select></div>` : ""}
          ${canStatus ? `<div><label class="field-label" for="ofSt">Trạng thái</label><select class="input" id="ofSt"><option value="">${order ? "— Giữ nguyên —" : "Tự động (mới / đang thiết kế)"}</option>${OST_ORDER.map((s) => `<option value="${s}"${order && order.status === s ? " selected" : ""}>${esc(OST[s])}</option>`).join("")}</select>
            </div>
            <div id="ofDelWrap" hidden><label class="field-label" for="ofDel">Ngày giao</label><input class="input" type="date" id="ofDel" value="${esc(order && order.dday ? order.dday : today)}"></div>` : ""}
        </div></section>` : ""}
      </div>
      <aside class="of-side">
        <section class="card of-sum">
          <span class="eyebrow">${order ? "Sửa đơn" : KIND[kind]}</span>
          <b class="of-sum-code" id="ofSumCode">${esc(order ? order.code : "…")}</b>
          <p class="muted" id="ofSumCust">${esc(cust0 ? cust0.name : "Chưa chọn khách")}</p>
          ${money_() ? `<div class="of-money" id="ofMoney"></div>` : ""}
          ${canPrice ? `<div class="of-adj">
            <span class="field-label">Tính phí</span>
            <div class="seg seg-sm" role="radiogroup" aria-label="Tính phí">${Object.entries(CHARGE).map(([k, l]) => `<label><input type="radio" name="ofCharge" value="${k}"${k === charge0 ? " checked" : ""}><span>${esc(k === "warranty" ? "Bảo hành" : l)}</span></label>`).join("")}</div>
            <div class="of-grid2 tight">
              <div><label class="field-label" for="ofPct">Phụ phí %</label><input class="input" type="number" id="ofPct" step="1" min="-100" max="1000" value="${order ? order.adj_pct || "" : ""}" placeholder="0"></div>
              <div><label class="field-label" for="ofAmt">Cộng / trừ</label><input class="input" type="number" id="ofAmt" step="0.01" value="${order ? order.adj_amount || "" : ""}" placeholder="0"></div>
            </div>
            <div class="chips-row"><button class="chipbtn" type="button" data-pct="50">+50% làm gấp trong ngày</button><button class="chipbtn" type="button" data-pct="0">Bỏ phụ phí</button></div>
            <div><label class="field-label" for="ofCur">Tiền tệ</label><select class="input" id="ofCur">${["USD", "VND"].map((c) => `<option${(order ? order.currency : cust0 ? cust0.currency : "USD") === c ? " selected" : ""}>${c}</option>`).join("")}</select></div>
          </div>` : ""}
          <button class="btn btn-primary of-save" type="submit" id="ofSave">${order ? "Lưu thay đổi" : "Tạo đơn"}</button>
          <p class="error" id="ofErr" hidden></p>
        </section>
      </aside></form>`;
    W.show("p-order-edit");
    const err0 = (m) => { $("ofErr").textContent = m; $("ofErr").hidden = !m; };

    const prodOf = (code) => prods.find((p) => p.code === String(code || "").trim().toUpperCase());
    const priceFor = (code) => {
      if (!st.prices) return null;
      const cur = $("ofCur") ? $("ofCur").value : st.cust ? st.cust.currency : "USD";
      const own = st.prices.own.find((p) => p.product === code && p.currency === cur), def = st.prices.defaults.find((p) => p.product === code && p.currency === cur);
      return own ? own.price : def ? def.price : null;
    };
    const drawItems = () => {
      const m = money_();
      $("ofItems").classList.toggle("m", m);
      $("ofItems").innerHTML = `<div class="of-item of-item-h"><span>Mã hàng</span><span>Răng</span><span>SL</span>${m ? "<span>Đơn giá</span><span>Thành tiền</span>" : ""}<span>Ghi chú</span><span></span></div>` +
        st.items.map((x, i) => {
          const p = prodOf(x.product), lp = priceFor(p ? p.code : "");
          const price = x.price !== undefined && x.price !== null && x.price !== "" ? +x.price : lp;
          return `<div class="of-item" data-i="${i}">
            <div><input class="input" data-k="product" list="ofProdList" value="${esc(x.product || "")}" placeholder="Mã hàng?" aria-label="Mã hàng" autocomplete="off"><small class="${x.product && !p ? "bad" : ""}">${esc(p ? p.name + " · /" + (UNIT[p.unit] || p.unit) : x.product ? "Không có mã này" : "")}</small></div>
            <div><input class="input" data-k="teeth" value="${esc(x.teeth || "")}" placeholder="Răng số mấy?" aria-label="Răng"></div>
            <div><input class="input" data-k="qty" type="number" min="0.01" step="any" value="${esc(x.qty ?? 1)}" aria-label="Số lượng"></div>
            ${m ? `<div><input class="input" data-k="price" type="number" min="0" step="any" value="${x.price !== undefined && x.price !== null ? esc(x.price) : ""}" placeholder="${lp !== null ? esc(lp) : "—"}" aria-label="Đơn giá"${canPrice ? "" : " disabled"}></div>
              <div class="of-amt">${price !== null && price !== undefined ? esc(money(price * (+x.qty || 0), $("ofCur") ? $("ofCur").value : "USD")) : "—"}</div>` : ""}
            <div><input class="input" data-k="note" value="${esc(x.note || "")}" maxlength="300" aria-label="Ghi chú"></div>
            <button class="iconbtn del" type="button" data-rm="${i}" aria-label="Bỏ hạng mục">${ICON.x}</button></div>`;
        }).join("");
      $("ofItems").querySelectorAll("[data-k]").forEach((el) => {
        el.addEventListener("input", () => {
          const i = +el.closest("[data-i]").dataset.i, x = st.items[i], k = el.dataset.k;
          x[k] = el.value;
          if (k === "qty") x.auto = false;
          if (k === "teeth" && x.auto !== false) { const p = prodOf(x.product), n = teethCount(el.value); if (n && (!p || p.unit === "unit")) { x.qty = n; const q2 = el.closest("[data-i]").querySelector('[data-k="qty"]'); q2.value = n; } }
          if (k === "product" || k === "price" || k === "qty" || k === "teeth") { clearTimeout(drawItems.t); drawItems.t = setTimeout(() => { const f = document.activeElement; const key = f && f.dataset && f.dataset.k, row = f && f.closest && f.closest("[data-i]"); drawItems(); if (key && row) { const el2 = $("ofItems").querySelector(`[data-i="${row.dataset.i}"] [data-k="${key}"]`); if (el2) { el2.focus(); try { el2.setSelectionRange(el2.value.length, el2.value.length); } catch {} } } }, k === "product" ? 350 : 500); }
          sum();
        });
      });
      $("ofItems").querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { st.items.splice(+b.dataset.rm, 1); if (!st.items.length) st.items.push({ product: "", teeth: "", qty: 1, note: "", auto: true }); drawItems(); sum(); }));
    };
    const sum = () => {
      const box = $("ofMoney"); if (!box) return;
      const cur = $("ofCur") ? $("ofCur").value : st.cust ? st.cust.currency : "USD";
      let sub = 0, missing = 0;
      for (const x of st.items) {
        const p = prodOf(x.product); if (!p) continue;
        const price = x.price !== undefined && x.price !== null && x.price !== "" ? +x.price : priceFor(p.code);
        if (price === null || price === undefined) missing++;
        sub += (price || 0) * (+x.qty || 0);
      }
      const pct = +(($("ofPct") || {}).value || 0), amt = +(($("ofAmt") || {}).value || 0);
      const charge = (document.querySelector('input[name="ofCharge"]:checked') || {}).value || charge0;
      const total = charge === "charge" ? Math.max(0, sub * (1 + pct / 100) + amt) : 0;
      box.innerHTML = `<div><span>Tạm tính</span><b>${esc(money(sub, cur))}</b></div>${pct ? `<div><span>Phụ phí ${pct}%</span><b>${esc(money(sub * pct / 100, cur))}</b></div>` : ""}${amt ? `<div><span>Cộng / trừ</span><b>${esc(money(amt, cur))}</b></div>` : ""}
        <div class="tot"><span>Tổng</span><b>${esc(money(total, cur))}</b></div>${charge !== "charge" ? `<p class="hint">${esc(CHARGE[charge])}: không tính tiền đơn này.</p>` : ""}${missing ? `<p class="hint warn">${missing} hạng mục chưa có giá trong bảng giá (tính 0).</p>` : ""}`;
    };
    const loadPrices = async () => {
      st.prices = null;
      if (money_() && st.cust) { try { st.prices = await api("/api/prices?customer=" + st.cust.id); } catch { st.prices = { own: [], defaults: [] }; } }
      drawItems(); sum();
    };
    const setCust = () => {
      const v = $("ofCust").value.trim(), code = v.split(" — ")[0].trim().toUpperCase();
      const c = custs.find((x) => x.code === code) || custs.find((x) => D8.book.custLabel(x) === v);
      st.cust = c || null;
      $("ofCustHint").innerHTML = c ? esc((c.kind === "lab" ? "Labo" : "Khách") + " · tiền " + c.currency) : v ? '<span class="bad">Không có khách này.</span>' + (can("customers.edit") ? ' <a href="#customers/new">+ Thêm khách mới</a>' : "") : "";
      $("ofSumCust").textContent = c ? c.name : "Chưa chọn khách";
      if (c && $("ofCur") && !order) $("ofCur").value = c.currency;
      loadPrices();
      if (c) api("/api/orders?limit=100&customer=" + c.id + "&status=").then((d) => {
        const uniq = (k) => [...new Set(d.items.map((o) => o[k]).filter(Boolean))].slice(0, 40);
        $("ofClinicList").innerHTML = uniq("clinic").map((x) => `<option value="${esc(x)}"></option>`).join("");
        $("ofDoctorList").innerHTML = uniq("doctor").map((x) => `<option value="${esc(x)}"></option>`).join("");
      }).catch(() => {});
    };
    const codePreview = async () => {
      if (order || parent) return;
      const d = $("ofDay").value;
      if (!d) return;
      try { const r = await api("/api/orders/next-code?day=" + d); if (!st.codeEdit) { $("ofCodeOut").textContent = r.code; $("ofSumCode").textContent = r.code; } } catch {}
    };
    // redo / next stage: show the code it will get (and say so at once if that stage already exists)
    if (parent && !order) api(`/api/orders/${parent.id}/next?kind=${kind}`).then((r) => { $("ofKidCode").textContent = r.code; $("ofCodeOut").textContent = r.code; $("ofSumCode").textContent = r.code; })
      .catch((ex) => { $("ofKidCode").textContent = "—"; err0(ex.message); if (ex.data && ex.data.id) $("ofErr").innerHTML = esc(ex.message) + ` <a href="#orders/${ex.data.id}">Mở đơn đó</a>`; });
    // "is this order already in the book?" while a new order is typed in (an admin or another KTV may have entered it)
    const dupBox = $("ofDupes");
    let dupList = [], dupT = 0, dupSeq = 0;
    const drawDupes = () => {
      if (!dupList.length) { dupBox.hidden = true; dupBox.innerHTML = ""; return; }
      const ok0 = $("ofDupOk") && $("ofDupOk").checked;
      dupBox.hidden = false;
      dupBox.innerHTML = `<div class="pt-alert warn">${ICON.warn}<div><b>Đơn này có thể đã có trong sổ</b> — ${dupList.length > 1 ? "các case này đã có mã đơn hàng" : "case này đã có mã đơn hàng"}:
        <ul>${dupList.map((x) => `<li>${x.canOpen ? `<a href="#orders/${x.id}"><b>${esc(x.code)}</b></a>` : `<b>${esc(x.code)}</b>`} · ${esc(x.patient || x.ref || "—")} · ${esc(x.customer_code)} · nhận ${esc(fmtDay(x.day))} · ${esc(OST[x.status] || x.status)}
          · ${x.source === "portal" ? "khách gửi qua cổng khách" : "nhập bởi " + esc(name(x.created_by) || x.created_by)}${x.designer ? " · KTV " + esc(name(x.designer)) : ""}
          <small>${x.match === "ref" ? "trùng mã của khách" : "trùng tên bệnh nhân"}${x.canOpen ? "" : " · đơn chưa giao cho bạn, hỏi quản trị nếu cần nhận làm"}</small></li>`).join("")}</ul>
        <label class="check"><input type="checkbox" id="ofDupOk"${ok0 ? " checked" : ""}> Đây là đơn khác, vẫn tạo đơn mới</label></div></div>`;
    };
    const checkDupes = () => {
      if (order || parent) return;
      clearTimeout(dupT);
      dupT = setTimeout(async () => {
        const pt = $("ofPatient").value.trim(), ref = $("ofRef").value.trim();
        if (pt.length < 3 && !(ref && st.cust)) { dupList = []; drawDupes(); return; }
        const n = ++dupSeq;
        try {
          const r = await api(`/api/orders/dupes?patient=${encodeURIComponent(pt)}&ref=${encodeURIComponent(ref)}&customer=${st.cust ? st.cust.id : ""}`);
          if (n === dupSeq) { dupList = r.dupes || []; drawDupes(); }
        } catch {}
      }, 450);
    };
    ["ofPatient", "ofRef"].forEach((k) => $(k).addEventListener("input", checkDupes));
    $("ofCust").addEventListener("change", setCust);
    $("ofCust").addEventListener("change", checkDupes);
    $("ofCust").addEventListener("input", () => { if (custs.some((c) => D8.book.custLabel(c) === $("ofCust").value)) { setCust(); checkDupes(); } });
    $("ofDay").addEventListener("change", codePreview);
    const ce = $("ofCodeEdit");
    if (ce) ce.addEventListener("click", () => {
      st.codeEdit = !st.codeEdit; $("ofCode").hidden = !st.codeEdit;
      ce.textContent = st.codeEdit ? "Dùng mã tự động" : "Sửa mã";
      $("ofCodeHint").textContent = "";
      if (st.codeEdit) { if (!$("ofCode").value) $("ofCode").value = $("ofCodeOut").textContent; $("ofCode").focus(); }
    });
    $("ofAdd").addEventListener("click", () => { st.items.push({ product: "", teeth: "", qty: 1, note: "", auto: true }); drawItems(); $("ofItems").querySelector(`[data-i="${st.items.length - 1}"] [data-k="product"]`).focus(); });
    host.querySelectorAll('input[name="ofCharge"], #ofPct, #ofAmt').forEach((el) => el.addEventListener("input", sum));
    host.querySelectorAll("[data-pct]").forEach((b) => b.addEventListener("click", () => { $("ofPct").value = b.dataset.pct === "0" ? "" : b.dataset.pct; sum(); }));
    if ($("ofCur")) $("ofCur").addEventListener("change", () => { drawItems(); sum(); });
    const stSel = $("ofSt");
    const delVis = () => { if ($("ofDelWrap")) $("ofDelWrap").hidden = !(stSel && stSel.value === "delivered"); };
    if (stSel) { stSel.addEventListener("change", delVis); delVis(); }
    drawItems(); sum();
    if (st.cust) setCust(); else loadPrices();
    codePreview();

    $("ofForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = $("ofErr"); err.hidden = true;
      const fail = (m, el) => { err.textContent = m; err.hidden = false; if (el) el.focus(); };
      if (dupList.length && !($("ofDupOk") && $("ofDupOk").checked)) { dupBox.scrollIntoView({ block: "center", behavior: "smooth" }); return fail("Đơn này có thể đã có (xem khung đỏ ở trên). Mở đơn đã có, hoặc tick \"Đây là đơn khác\" để vẫn tạo đơn mới."); }
      if (!st.cust && !portal && !parent) return fail("Chọn khách hàng có trong danh sách.", $("ofCust"));
      const its = st.items.filter((x) => String(x.product || "").trim());
      const bad = its.find((x) => !prodOf(x.product));
      if (bad) return fail("Mã hàng \"" + bad.product + "\" chưa có trong danh mục.");
      const body = {
        clinic: $("ofClinic").value.trim(), doctor: $("ofDoctor").value.trim(), patient: $("ofPatient").value.trim(), ref: $("ofRef").value.trim(),
        service: $("ofSvc").value, material: $("ofMat").value.trim(), shade: $("ofShade").value.trim(), notes: $("ofNotes").value.trim(),
        due: $("ofDue").value || "",
        teeth: its.map((x) => String(x.teeth || "").trim()).filter(Boolean).join("; "),
        items: its.map((x) => ({ ...(x.id ? { id: x.id } : {}), product: String(x.product).trim().toUpperCase(), teeth: String(x.teeth || "").trim(), qty: +x.qty || 1, note: String(x.note || "").trim(),
          ...(canPrice ? { price: x.price === undefined || x.price === null || String(x.price).trim() === "" ? "" : +x.price } : {}) })),
      };
      if (!portal && !parent) { body.received = $("ofDay").value; body.customer_id = st.cust.id; }
      if (st.codeEdit && $("ofCode").value.trim()) body.code = $("ofCode").value.trim();
      if (canPrice) {
        body.charge = (document.querySelector('input[name="ofCharge"]:checked') || {}).value || "charge";
        body.adj_pct = +($("ofPct").value || 0); body.adj_amount = +($("ofAmt").value || 0); body.currency = $("ofCur").value;
      }
      if ($("ofDes")) { body.designer = $("ofDes").value; body.qc = $("ofQc").value; }
      if (stSel && stSel.value) { body.status = stSel.value; if (stSel.value === "delivered") body.delivered = $("ofDel").value; }
      if ($("ofChat") && $("ofChat").value.trim()) body.chat = $("ofChat").value.trim();
      if (parent) { body.kind = kind; body.parent_id = parent.id; }
      if (!order && !parent && !($("ofDupOk") && $("ofDupOk").checked)) body.check_dupes = true;
      const btn = $("ofSave"); D8.busy(btn, true);
      try {
        const r = order ? await api("/api/orders/" + order.id, { method: "POST", body }) : await api("/api/orders", { method: "POST", body });
        D8.toast(order ? "Đã lưu đơn " + r.order.code + "." : "Đã tạo đơn " + r.order.code + ".");
        listData = null;
        location.hash = "#orders/" + r.order.id;
      } catch (ex) {
        D8.busy(btn, false);
        if (ex.data && ex.data.code === "dupe") { dupList = ex.data.dupes || []; drawDupes(); dupBox.scrollIntoView({ block: "center", behavior: "smooth" }); }
        fail(ex.message);
      }
    });
  }

  /* ------------------------------------------------------------ the order page */
  const STEPS = [["new", "Mới nhận"], ["design", "Thiết kế"], ["qc", "QC"], ["review", "Khách duyệt"], ["approved", "Đã duyệt"], ["delivered", "Đã giao"]];
  const stepOf = (s) => ({ new: 0, design: 1, fix: 1, revise: 1, qc: 2, ready: 3, review: 3, approved: 4, delivered: 5 }[s] ?? -1);
  let cur = null;
  async function drawOrder(id) {
    const W = ws();
    W.setBand("Đơn hàng", "", { back: true, backHref: "#orders", backText: "Đơn hàng" });
    if (!cur || cur.order.id !== id) { W.show("p-order", true); $("p-order").innerHTML = D8.skel.page(); }
    let d;
    try { d = await api("/api/orders/" + id); }
    catch (err) { $("p-order").innerHTML = err.data && err.data.code === "no_db" ? noDbPanel(err) : `<div class="pt-empty"><h2 class="h-caps">Không mở được đơn</h2><p>${esc(err.message)}</p><a class="btn" href="#orders">Về danh sách đơn</a></div>`; W.show("p-order"); return; }
    cur = d;
    renderOrder(d);
  }
  function renderOrder(d) {
    const W = ws(), o = d.order, m = money_(), me = (D8.user && D8.user.email) || "", any = can("orders.view") || W.mode() === "key";
    const portal = !!o.job_id;
    W.setBand(o.code, [o.customer_name || o.customer_code, o.patient].filter(Boolean).join(" · "), { back: true, backHref: "#orders", backText: "Đơn hàng", right: D8.ostChip(o.status) + kindChip(o) });
    const si = stepOf(o.status);
    const steps = STEPS.map(([k, l], i) => {
      const cls = o.status === "cancelled" || o.status === "hold" ? "" : i < si || (i === si && k === "delivered") ? "done" : i === si ? "cur" : "";
      return `<li class="${cls}"><span class="dot">${cls === "done" ? '<svg width="12" height="12" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M3 9.5l4 4 8-9"/></svg>' : ""}</span><span class="lbl">${esc(l)}</span></li>`;
    }).join("");
    // workflow actions (orders entered in the workspace)
    const acts = [];
    if (!portal) {
      const mine = o.designer === me || any;
      if (["new", "design", "fix", "revise"].includes(o.status) && can("cases.design") && mine) acts.push(["submit", "Gửi QC", "btn-primary"]);
      if (o.status === "new" && can("cases.design") && o.designer === me) acts.push(["start", "Bắt đầu thiết kế", ""]);
      if (o.status === "qc" && can("cases.qc") && (o.qc === me || !o.qc || any)) acts.push(["pass", "QC đạt", "btn-ok"], ["fail", "Không đạt, trả KTV", "btn-danger"]);
      if (["ready", "revise"].includes(o.status) && can("cases.deliver")) acts.push(["review", "Đã gửi khách duyệt", ""]);
      if (o.status === "review" && (can("cases.status") || can("cases.deliver"))) acts.push(["approve", "Khách đã duyệt", "btn-ok"], ["revise", "Khách yêu cầu sửa", ""]);
      if (["ready", "review", "approved"].includes(o.status) && can("cases.deliver")) acts.push(["deliver", "Đã giao file", "btn-primary"]);
      // the KTV of the order hands it over once a final file is out (the last file sent after the approval does it by itself)
      else if (!can("cases.deliver") && d.portal && d.portal.canSend && (d.sent || []).length && !["delivered", "cancelled", "hold"].includes(o.status)) acts.push(["deliver", "Bàn giao xong", "btn-primary"]);
      if (!["delivered", "cancelled", "hold"].includes(o.status) && can("cases.status")) acts.push(["hold", "Tạm dừng", ""], ["cancel", "Hủy đơn", "btn-danger"]);
      if (["delivered", "cancelled", "hold"].includes(o.status) && (can("cases.status") || can("cases.qc"))) acts.push(["reopen", "Mở lại", ""]);
    }
    const needNote = acts.some((a) => a[0] === "fail" || a[0] === "cancel");
    const fam = (d.related || []).length > 1 ? `<nav class="o-fam" aria-label="Đơn cùng ca">${d.related.map((x) => `<a href="#orders/${x.id}"${x.id === o.id ? ' aria-current="page"' : ""}><b>${esc(x.code)}</b><small>${esc(lastSeg(x.code) ? codeSteps(x.code) : "giai đoạn 1")} · ${esc(OST[x.status] || x.status)}</small></a>`).join("")}</nav>` : "";
    const det = [["Khách hàng", [o.customer_code, o.customer_name].filter(Boolean).join(" — ")], ["Nha khoa", o.clinic], ["Bác sĩ", o.doctor], ["Bệnh nhân", o.patient], ["Mã của khách", o.ref],
      ["Ngày nhận", fmtDay(o.day)], ["Hạn giao", o.due_at ? D8.fmtDate(o.due_at, true) : ""], ["Ngày giao", o.dday ? fmtDay(o.dday) : ""],
      ["Dịch vụ", D8.svcLabel(o.service)], ["Vật liệu", o.material], ["Màu", o.shade], ["Loại đơn", kindText(o) + (codeSteps(o.code) ? " (" + codeSteps(o.code) + ")" : "")], ["Nguồn", o.source === "portal" ? "Cổng khách hàng" : o.source === "import" ? "Nhập từ Excel" : "Nhập tay"]]
      .filter((r) => r[1]).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("");
    const items = d.items || [];
    const itemsHtml = items.length ? `<div class="tbl-wrap"><table class="grid-tbl o-items"><thead><tr><th>Mã hàng</th><th>Răng</th><th class="num">SL</th>${m ? '<th class="num">Đơn giá</th><th class="num">Thành tiền</th>' : ""}</tr></thead>
      <tbody>${items.map((x) => `<tr><td><b>${esc(x.product)}</b><small>${esc(x.name)}${x.note ? " · " + esc(x.note) : ""}</small></td><td data-l="Răng">${esc(x.teeth || "—")}</td><td class="num" data-l="SL">${esc(x.qty)}</td>${m ? `<td class="num" data-l="Đơn giá">${esc(money(x.price, o.currency))}</td><td class="num amt">${esc(money(x.amount, o.currency))}</td>` : ""}</tr>`).join("")}</tbody></table></div>` : '<p class="muted" style="margin:0">Chưa có hạng mục.</p>';
    const moneyHtml = m ? `<dl class="o-money">
        <div><dt>Tạm tính</dt><dd>${esc(money(o.subtotal, o.currency))}</dd></div>
        ${o.adj_pct ? `<div><dt>Phụ phí ${esc(o.adj_pct)}%</dt><dd>${esc(money(o.subtotal * o.adj_pct / 100, o.currency))}</dd></div>` : ""}
        ${o.adj_amount ? `<div><dt>Cộng / trừ</dt><dd>${esc(money(o.adj_amount, o.currency))}</dd></div>` : ""}
        <div class="tot"><dt>Tổng${o.charge !== "charge" ? " · " + esc(CHARGE[o.charge]) : ""}</dt><dd>${esc(money(o.total, o.currency))}</dd></div>
        <div><dt>Đã thu</dt><dd>${esc(money(o.paid, o.currency))}</dd></div>
        <div class="${o.due > 0 && o.status !== "cancelled" ? "due" : ""}"><dt>Còn nợ</dt><dd>${o.status === "cancelled" ? "—" : esc(money(o.due, o.currency))}</dd></div>
        ${"tech_cost" in o ? `<div class="tech"><dt>Công KTV</dt><dd>${o.tech_cost ? esc(money(o.tech_cost, o.tech_currency || "VND")) : "—"}</dd></div>` : ""}</dl>`
      : o.charge && o.charge !== "charge" ? `<p class="hint">${esc(CHARGE[o.charge])}</p>` : ("tech_cost" in o ? `<p class="hint">Công của bạn: <b>${o.tech_cost ? esc(money(o.tech_cost, o.tech_currency || "VND")) : "—"}</b></p>` : "");
    const pays = d.payments || [];
    const payCard = m ? `<section class="card"><div class="card-head-row"><h2 class="h-caps">Thanh toán</h2>${can("billing.edit") && o.status !== "cancelled" ? `<button class="btn small" type="button" id="opAddBtn">${ICON.plus}Ghi nhận tiền</button>` : ""}</div>
      ${pays.length ? `<ul class="o-pays">${pays.map((p) => `<li><b>${esc(money(p.amount, p.currency))}</b><span>${esc(fmtDay(p.day))} · ${esc(D8.PAY_METHOD[p.method] || p.method)}${p.ref ? " · " + esc(p.ref) : ""}${p.note ? " · " + esc(p.note) : ""}</span></li>`).join("")}</ul>` : '<p class="muted" style="margin:0">Chưa có khoản trả riêng cho đơn này.</p>'}
      <form id="opForm" hidden class="o-payform"><div class="of-grid3 tight"><div><label class="field-label" for="opDay">Ngày nhận tiền</label><input class="input" type="date" id="opDay" value="${vnToday()}"></div>
        <div><label class="field-label" for="opAmt">Số tiền (${esc(o.currency)})</label><input class="input" type="number" step="any" id="opAmt" value="${o.due > 0 ? o.due : ""}"></div>
        <div><label class="field-label" for="opMethod">Hình thức</label><select class="input" id="opMethod">${Object.entries(D8.PAY_METHOD).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select></div></div>
        <label class="field-label" for="opRef">Mã giao dịch / ghi chú</label><input class="input" id="opRef" maxlength="120">
        <div class="wf-actions"><button class="btn btn-primary small" type="submit">Lưu khoản thu</button></div></form>
      <a class="hint" href="#cust/${o.customer_id}">Sổ thanh toán của khách ›</a></section>` : "";
    const linkCard = can("links.manage") || can("cases.deliver") ? `<section class="card"><div class="card-head-row"><h2 class="h-caps">Link xem 3D</h2></div>
      <div id="oLinks">${(o.previews || []).map(pvRow).join("")}</div>
      <div class="o-lp" id="oLinkPanel" hidden></div>
      ${portal ? `<p class="hint"><a href="#jobs/${esc(o.job_id)}">Mở trang ca ›</a></p>` : `<div id="oLinkNew"></div>`}</section>` : "";
    const chatCard = can("cases.notes") ? `<section class="card o-chat-card"><div class="card-head-row"><h2 class="h-caps">Chat nội bộ · ${esc(o.code)}</h2></div>
      <div id="oChat"></div></section>` : "";
    // files the customer downloads from the portal (owner's rule 2026-11-25)
    const sentCard = d.portal && (can("cases.notes") || d.portal.canSend) ? `<section class="card o-sent" id="oSent"></section>` : "";
    // the KTV's notes for the customer, shown on this case in the portal (owner's request 2026-12-22)
    const noteCard = can("cases.notes") || can("cases.chat") ? `<section class="card o-notes" id="oNotes"></section>` : "";
    // the cost the customer sees for this case, typed by the owner (2026-12-22)
    const feeCard = m && "cust_cost" in o ? `<section class="card o-fee" id="oFee"></section>` : "";
    W.show("p-order");
    $("p-order").innerHTML = `
      ${fam}
      <div class="o-actbar">
        ${can("orders.edit") ? `<a class="btn small" href="#orders/${o.id}/edit">${ICON.edit}Sửa đơn</a>${o.status !== "cancelled" ? `<a class="btn small" href="#orders/new?redo=${o.id}" title="Tạo đơn ${esc(o.code.replace(/R\d+$/, ""))}R…">${ICON.redo}Làm lại (R)</a><a class="btn small" href="#orders/new?continue=${o.id}">${ICON.next}Làm tiếp giai đoạn (C)</a>` : ""}` : ""}
        ${portal ? `<a class="btn small btn-primary" href="#jobs/${esc(o.job_id)}">Mở ca cổng khách</a>` : ""}
        ${can("orders.delete") && !portal ? `<button class="btn small btn-danger" type="button" id="oDel">Xóa đơn</button>` : ""}
      </div>
      <ol class="pt-steps o-steps" aria-label="Tiến độ">${steps}</ol>
      ${o.status === "hold" ? '<div class="pt-alert warn"><div>Đơn đang tạm dừng (chờ bổ sung).</div></div>' : ""}${o.status === "cancelled" ? '<div class="pt-alert mute"><div>Đơn đã hủy, không tính tiền.</div></div>' : ""}
      <div class="pt-grid o-grid">
        <div>
          <section class="card" id="oWf"><div class="card-head-row"><h2 class="h-caps">Quy trình</h2>${D8.ostChip(o.status)}</div>
            ${portal ? `<p class="hint"><a href="#jobs/${esc(o.job_id)}">Mở trang ca ›</a></p>` : ""}
            <p class="o-who">KTV: <b>${esc(name(o.designer) || "chưa giao")}</b> · QC: <b>${esc(name(o.qc) || "chưa giao")}</b>${o.qc_fails ? ` · <span class="muted">QC trả về ${o.qc_fails} lần</span>` : ""}</p>
            ${can("cases.assign") && !portal ? `<form class="o-assign" id="oAssign"><select class="input" id="oaD" aria-label="KTV">${['<option value="">— KTV —</option>', ...W.team().filter((t) => t.design).map((t) => `<option value="${esc(t.email)}"${t.email === o.designer ? " selected" : ""}>${esc(t.name || t.email)}</option>`)].join("")}</select>
              <select class="input" id="oaQ" aria-label="QC">${['<option value="">— QC —</option>', ...W.team().filter((t) => t.qc).map((t) => `<option value="${esc(t.email)}"${t.email === o.qc ? " selected" : ""}>${esc(t.name || t.email)}</option>`)].join("")}</select>
              <button class="btn small" type="submit">Lưu phân công</button>${["delivered", "cancelled"].includes(o.status) ? "" : '<button class="btn small" type="button" id="oaAuto" title="KTV đang ít việc nhất và nhận loại đơn này">Tự chọn KTV</button>'}</form>` : ""}
            ${acts.length ? `<div class="o-acts">${needNote ? '<label class="field-label" for="oNote">Ghi chú (bắt buộc khi QC không đạt hoặc hủy)</label><textarea class="input" id="oNote" rows="2" maxlength="2000"></textarea>' : '<label class="field-label" for="oNote">Ghi chú kèm theo (không bắt buộc)</label><textarea class="input" id="oNote" rows="2" maxlength="2000"></textarea>'}
              <div class="wf-actions">${acts.map(([a, l, c]) => `<button class="btn small ${c}" type="button" data-act="${a}">${esc(l)}</button>`).join("")}</div></div>` : ""}
          </section>
          ${noteCard}${sentCard}
          <section class="card o3d" id="o3d" hidden></section>
          <section class="card"><div class="card-head-row"><h2 class="h-caps">Hạng mục</h2><span class="chip">${esc(o.units)} đơn vị</span></div>${itemsHtml}${moneyHtml}</section>
          ${feeCard}
          <section class="card"><h2 class="h-caps" style="margin-bottom:14px">Thông tin</h2><dl class="dl">${det}</dl>
            ${o.notes ? `<p class="grp" style="margin-top:18px">Yêu cầu thiết kế</p><p class="notes">${esc(o.notes)}</p>` : ""}</section>
          ${linkCard}${payCard}
        </div>
        <aside>${chatCard}</aside>
      </div>`;
    // wiring
    const post = (path, body) => api("/api/orders/" + o.id + path, { method: "POST", body });
    const again = (r) => { cur = { ...cur, order: r.order }; drawOrder(o.id); };
    const as = $("oAssign");
    if (as) as.addEventListener("submit", async (e) => {
      e.preventDefault(); const b = as.querySelector("[type=submit]"); D8.busy(b, true);
      try { const r = await post("", { designer: $("oaD").value, qc: $("oaQ").value }); D8.toast("Đã lưu phân công."); again(r); } catch (err) { D8.busy(b, false); D8.toast(err.message); }
    });
    if ($("oaAuto")) $("oaAuto").addEventListener("click", async () => {
      const b = $("oaAuto"); D8.busy(b, true);
      try { const r = await post("/act", { action: "route" }); D8.toast("Đã giao cho " + name(r.order.designer) + "."); again(r); } catch (err) { D8.busy(b, false); D8.toast(err.message); }
    });
    $("p-order").querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
      const note = ($("oNote") || {}).value ? $("oNote").value.trim() : "";
      if ((b.dataset.act === "fail" || b.dataset.act === "cancel") && note.length < 3) { D8.toast(b.dataset.act === "fail" ? "Ghi rõ lỗi cần sửa để KTV biết." : "Ghi lý do hủy."); return $("oNote").focus(); }
      D8.busy(b, true);
      try { const r = await post("/act", { action: b.dataset.act, note }); D8.toast(OST[r.order.status] + "."); again(r); } catch (err) { D8.busy(b, false); D8.toast(err.message); }
    }));
    const del = $("oDel");
    if (del) W.armed(del, async () => { await api("/api/orders/" + o.id, { method: "DELETE" }); D8.toast("Đã xóa đơn " + o.code + "."); listData = null; location.hash = "#orders"; });
    const pa = $("opAddBtn");
    if (pa) pa.addEventListener("click", () => { $("opForm").hidden = !$("opForm").hidden; if (!$("opForm").hidden) $("opAmt").focus(); });
    const pf = $("opForm");
    if (pf) pf.addEventListener("submit", async (e) => {
      e.preventDefault(); const b = pf.querySelector("[type=submit]"); D8.busy(b, true);
      try {
        await api("/api/payments", { method: "POST", body: { order_id: o.id, customer_id: o.customer_id, day: $("opDay").value, amount: +$("opAmt").value, method: $("opMethod").value, ref: $("opRef").value.trim() } });
        D8.toast("Đã ghi nhận khoản thu."); drawOrder(o.id);
      } catch (err) { D8.busy(b, false); D8.toast(err.message); }
    });
    // the 3D links of this order: the same panel as the 3D links page (message to the doctor, QR, preview picture and its angle)
    let oLP = null, linkInfo = null;
    const linkPanel = () => (oLP = oLP || ($("oLinkPanel") && D8.linkPanel ? D8.linkPanel($("oLinkPanel"), "o-") : null));
    const openLink = async (pid, btn) => {
      const p = linkPanel(); if (!p) return;
      D8.busy(btn, true);
      try {
        linkInfo = linkInfo || (await api("/api/orders/" + o.id + "/previews")).items || [];
        const it = linkInfo.find((x) => x.id === pid);
        if (!it) throw new Error("Link này đã hết hạn hoặc đã bị xóa.");
        D8.busy(btn, false); p.show(it, null);
      } catch (err) { D8.busy(btn, false); D8.toast(err.message); }
    };
    const wirePv = (root) => root.querySelectorAll("[data-lp]").forEach((b) => b.addEventListener("click", () => openLink(b.dataset.lp, b)));
    if ($("oLinks")) wirePv($("oLinks"));
    $("p-order").querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => { try { await navigator.clipboard.writeText(location.origin + "/v/" + b.dataset.copy); D8.done(b, "Đã chép"); } catch { D8.toast(location.origin + "/v/" + b.dataset.copy); } }));
    if ($("oLinkNew") && D8.linkMaker) D8.linkMaker($("oLinkNew"), { order: o, previews: o.previews || [], onDone: async (link, file) => {
      const p = linkPanel();
      if (p) p.show(link, file); // the picture is taken while the link is being attached
      if (linkInfo) linkInfo.push(link);
      const r = await post("/previews", { linkId: link.id });
      cur = { ...cur, order: r.order };
      const box = document.createElement("div"); box.innerHTML = pvRow(link.id);
      const row = box.firstElementChild; $("oLinks").appendChild(row); wirePv(row);
      row.querySelector("[data-copy]").addEventListener("click", async (e) => { try { await navigator.clipboard.writeText(link.url); D8.done(e.currentTarget, "Đã chép"); } catch { D8.toast(link.url); } });
    } });
    if ($("oNotes")) D8.custNotes($("oNotes"), o.id);
    if ($("oFee")) D8.custCost($("oFee"), o);
    if ($("oSent")) drawSent(o, d);
    if ($("oChat")) {
      $("oChat").addEventListener("d8:models", (e) => { if ($("o3d") && D8.view3d) D8.view3d.gallery($("o3d"), e.detail); });
      $("oChat").addEventListener("d8:sent", (e) => (e.detail && e.detail.delivered ? drawOrder(o.id) : refreshSent(o.id)));
      D8.orderChat($("oChat"), o.id, { canSend: !!(d.portal && d.portal.canSend) });
    }
  }

  // one 3D link of an order: open, copy, and the panel with the message to the doctor and the preview picture
  const pvRow = (pid) => `<div class="pv" data-pv="${esc(pid)}"><span class="ic">${D8.ORDER_ICON.next}</span><div class="tx"><b>${esc(location.origin + "/v/" + pid)}</b></div>
    <a class="btn small" href="/v/${esc(pid)}" target="_blank" rel="noopener">Mở</a><button class="btn small" type="button" data-copy="${esc(pid)}">Sao chép</button><button class="btn small" type="button" data-lp="${esc(pid)}">Tin nhắn &amp; ảnh</button></div>`;

  /* ------------------------------------------------------------ files sent to the customer */
  // The customer sees and downloads them in the portal at once; the KTV of the order (or whoever may deliver) sends them,
  // here or from a file in the team chat, and can take one back.
  async function refreshSent(id) {
    if (!$("oSent")) return;
    try { const d = await api("/api/orders/" + id); if (cur && cur.order && cur.order.id === id) cur = { ...cur, sent: d.sent, portal: d.portal }; drawSent(d.order, d); } catch {}
  }
  function drawSent(o, d) {
    const host = $("oSent"); if (!host) return;
    const sent = d.sent || [], p = d.portal || {}, send = !!p.canSend, base = `/api/orders/${o.id}/files`;
    const where = o.job_id ? "Khách thấy các file này trong trang ca trên cổng khách ngay khi gửi."
      : p.accounts ? `Khách thấy và tải các file này trên cổng khách ngay khi gửi (${p.accounts} tài khoản).` : "";
    const noAcc = !o.job_id && !p.accounts ? `<div class="pt-alert info o-sent-alert">${ICON.warn}<div>Khách này chưa có tài khoản cổng khách nên chưa tải được file. ${can("customers.view") ? `<a href="#cust/${o.customer_id}">Gắn tài khoản trong hồ sơ khách ›</a>` : "Báo quản lý gắn tài khoản cho khách."}</div></div>` : "";
    const lock = "payFirst" in p && p.payFirst ? (p.locked ? `<div class="pt-alert info o-sent-alert">${ICON.warn}<div>Khách này phải thanh toán trước khi tải. Đơn còn nợ nên khách chỉ thấy tên file, chưa tải được.</div></div>`
      : `<p class="hint o-sent-pay">Khách phải thanh toán trước khi tải: đơn đã trả đủ, khách tải được.</p>`) : "";
    host.innerHTML = `<div class="card-head-row"><h2 class="h-caps">File gửi khách</h2><span class="chip">${sent.length} file</span></div>
      ${where ? `<p class="hint o-sent-where">${esc(where)}</p>` : ""}${noAcc}${lock}
      ${sent.length ? `<ul class="o-sent-list">${sent.map((f) => `<li><span class="ic">${ICON.sent}</span><span class="tx"><a class="fn" href="${base}/${esc(f.fid)}" download="${esc(f.name)}" title="Tải ${esc(f.name)}">${esc(f.name)}</a><small>${esc(D8.size(f.size))} · ${esc(D8.fmtDate(f.at, true))}${f.by ? " · " + esc(name(f.by)) : ""}</small></span>${send ? `<button class="btn small" type="button" data-recall="${esc(f.fid)}" data-name="${esc(f.name)}">Thu hồi</button>` : ""}</li>`).join("")}</ul>`
        : `<p class="muted o-sent-none">Chưa gửi file nào cho khách.${send ? " Tải file thiết kế xong lên đây, hoặc bấm nút gửi trên một file trong chat nội bộ." : ""}</p>`}
      ${send ? `<div class="o-sent-up"><label class="btn small btn-primary">${ICON.up}<span>Tải lên và gửi khách</span><input type="file" multiple hidden id="osFile"></label><p class="hint o-sent-prog" hidden></p></div>` : ""}`;
    host.querySelectorAll("[data-recall]").forEach((b) => ws().armed(b, async () => {
      await api(`${base}/${b.dataset.recall}/send`, { method: "POST", body: { on: false } });
      D8.toast("Đã thu hồi " + b.dataset.name + " khỏi cổng khách.");
      await refreshSent(o.id);
      const ch = $("oChat"); if (ch) ch.dispatchEvent(new CustomEvent("d8:reload"));
    }));
    const inp = $("osFile");
    if (inp) inp.addEventListener("change", async () => {
      const files = [...inp.files].filter((f) => { if (f.size > D8.maxFile()) { D8.toast("File " + f.name + " quá lớn (tối đa " + D8.maxText(Math.floor(D8.maxFile() / 1048576)) + ")."); return false; } return true; }).slice(0, 10);
      inp.value = "";
      if (!files.length) return;
      const lab = inp.closest("label"), prog = host.querySelector(".o-sent-prog");
      lab.classList.add("is-busy"); inp.disabled = true; prog.hidden = false;
      try {
        const metas = await D8.uploadParts(base, files, { onProgress: (x) => { prog.textContent = x.text; } });
        const res = await api(base, { method: "POST", body: { files: metas, text: "", final: true } });
        // the picture of a 3D file, drawn here from the file we have (as the chat does)
        files.forEach((f, i) => {
          const mt = metas[i];
          if (!mt || !D8.view3d || !D8.view3d.is(f.name) || f.size > 120 * 1048576) return;
          const u = `${base}/${mt.fid}`;
          D8.view3d.thumb(u, { file: f, name: f.name, save: (blob) => api(u + "/thumb", { method: "POST", body: blob, headers: { "Content-Type": "image/jpeg" } }) }).catch(() => {});
        });
        D8.toast((files.length > 1 ? `Đã gửi ${files.length} file cho khách.` : "Đã gửi " + files[0].name + " cho khách.") + (res.delivered ? " Đơn đã chuyển sang Đã giao." : ""));
        if (res.delivered && cur && cur.order.id === o.id) return drawOrder(o.id);
        await refreshSent(o.id);
        const ch = $("oChat"); if (ch) ch.dispatchEvent(new CustomEvent("d8:reload"));
      } catch (err) { lab.classList.remove("is-busy"); inp.disabled = false; prog.textContent = err.message; }
    });
  }

  /* ------------------------------------------------------------ the cost the customer sees */
  // Typed by hand for each case; empty = the customer sees nothing for it. The order book's own total is only offered as a
  // shortcut. Never for a KTV or QC (the server sends cust_cost to billing.view only).
  D8.custCost = function (host, o) {
    const c = o.cust_cost, edit = can("billing.edit"), k = o.id, ccy = o.currency || "USD";
    const book = { fee: o.total || 0, paid: o.paid || 0 };
    const same = c && Math.abs(c.fee - book.fee) < 0.005 && Math.abs(c.paid - book.paid) < 0.005;
    host.innerHTML = `<div class="card-head-row"><h2 class="h-caps">Chi phí khách xem</h2><span class="chip${c ? "" : " warn"}">${c ? "Khách đang thấy" : "Chưa điền"}</span></div>
      <p class="hint">${c ? `Khách thấy: chi phí <b>${esc(money(c.fee, ccy))}</b>, đã trả <b>${esc(money(c.paid, ccy))}</b>, còn lại <b>${esc(money(c.due, ccy))}</b>. Ca này cũng nằm trong bảng tổng hợp của khách.` : "Khách chưa thấy chi phí của ca này. Điền vào đây thì khách thấy trong case và trong bảng tổng hợp."}</p>
      ${edit ? `<form class="fee-form" novalidate><div class="fee-row">
          <div><label class="field-label" for="feeAmt-${k}">Chi phí (${esc(ccy)})</label><input class="input" id="feeAmt-${k}" type="number" min="0" step="any" inputmode="decimal" value="${c ? c.fee : ""}" placeholder="Bỏ trống: không hiện"></div>
          <div><label class="field-label" for="feePaid-${k}">Đã trả (${esc(ccy)})</label><input class="input" id="feePaid-${k}" type="number" min="0" step="any" inputmode="decimal" value="${c && c.paid ? c.paid : ""}" placeholder="0"></div></div>
        <label class="field-label" for="feeNote-${k}">Ghi chú cho khách, bằng tiếng Anh (không bắt buộc)</label><input class="input" id="feeNote-${k}" maxlength="200" value="${esc(c ? c.note : "")}" placeholder="Ví dụ: 5 units, rush included">
        <p class="error" role="alert" hidden></p>
        <div class="wf-actions"><button class="btn btn-primary small" type="submit">Lưu cho khách xem</button>${book.fee && !same ? `<button class="btn small" type="button" data-fee="book" title="Điền tổng và số đã thu của đơn này">Lấy theo sổ đơn (${esc(money(book.fee, ccy))}, đã thu ${esc(money(book.paid, ccy))})</button>` : ""}</div></form>` : ""}`;
    const f = host.querySelector("form"); if (!f) return;
    const amt = $("feeAmt-" + k), paid = $("feePaid-" + k), note = $("feeNote-" + k), err = f.querySelector(".error"), b = f.querySelector('[data-fee="book"]');
    if (b) b.addEventListener("click", () => { amt.value = book.fee; paid.value = book.paid || ""; amt.focus(); });
    f.addEventListener("submit", async (e) => {
      e.preventDefault(); const go = f.querySelector("[type=submit]"); err.hidden = true; D8.busy(go, true);
      try {
        const r = await api(`/api/orders/${k}/cost`, { method: "POST", body: { fee: amt.value, paid: paid.value, note: note.value } });
        D8.toast(r.order.cust_cost ? "Khách đã thấy chi phí của ca này." : "Đã ẩn chi phí của ca này với khách.");
        if (cur && cur.order && cur.order.id === k) cur = { ...cur, order: r.order };
        D8.custCost(host, r.order);
      } catch (ex) { D8.busy(go, false); err.textContent = ex.message; err.hidden = false; }
    });
  };

  /* ------------------------------------------------------------ notes for the customer */
  // A box of its own for what the customer should know about this case, with the customer's answers and change requests under it. The KTV writes in Vietnamese, checks the English copy,
  // and it shows on that case in the portal, signed D.EIGHT (never the KTV's name). Used on the order page and the case page.
  D8.custNotes = function (host, orderId) {
    const base = `/api/orders/${orderId}/notes`;
    let d = null, edit = null, trFor = ""; // edit = the note being changed; trFor = the Vietnamese text the English copy was made from
    const draw = () => {
      const mine = d.notes.filter((n) => n.side !== "client"), wait = mine.filter((n) => n.kind === "ask" && !n.done && n.ok && !n.answered).length, got = mine.filter((n) => !n.done && n.answered).length, pend = mine.filter((n) => !n.ok).length;
      const chips = [[got, "khách đã trả lời", " ok"], [wait, "chờ khách trả lời", " warn"], [pend, "chờ duyệt", " warn"]].filter((x) => x[0]).map(([n, l, c]) => `<span class="chip${c}">${n} ${l}</span>`).join(" ");
      const said = (n) => `<div class="cn-cust"><p class="cn-top"><span class="chip ok">${n.kind === "change" ? "Khách yêu cầu sửa" : "Khách trả lời"}</span><small>${n.name ? esc(n.name) + " · " : ""}${esc(D8.fmtDate(n.at, true))}</small></p><p class="cn-vi">${esc(n.vi)}</p>${n.en && n.en !== n.vi ? `<p class="cn-tr" lang="en">${esc(n.en)}</p>` : ""}</div>`;
      const kindOf = (n) => (n.kind !== "ask" ? "Thông tin" : n.done ? "Đã xử lý" : n.answered ? "Khách đã trả lời" : "Cần trao đổi");
      const note = (n) => `<li class="${!n.ok ? "wait" : n.kind === "ask" ? (n.done ? "done" : "ask") : ""}" data-n="${n.id}">
          <p class="cn-top"><span class="chip${n.kind === "ask" && !n.done ? (n.answered ? " ok" : " warn") : ""}">${kindOf(n)}</span>${n.ok ? "" : '<span class="chip warn">Chờ duyệt, khách chưa thấy</span>'}<small>${esc(n.name || name(n.by))} · ${esc(D8.fmtDate(n.at, true))}</small></p>
          <p class="cn-vi">${esc(n.vi)}</p><p class="cn-tr" lang="en">${esc(n.en)}</p>
          ${d.notes.filter((r) => r.side === "client" && r.reply_to === n.id).sort((a, b) => a.id - b.id).map(said).join("")}
          ${n.edit ? `<p class="cn-acts">${!n.ok && d.canRelease ? `<button class="btn small btn-primary" type="button" data-rel="${n.id}">Duyệt, gửi khách</button>` : ""}${n.kind === "ask" && n.ok ? `<button class="btn small" type="button" data-done="${n.id}">${n.done ? "Mở lại" : "Đã xử lý xong"}</button>` : ""}<button class="btn small" type="button" data-edit="${n.id}">Sửa</button><button class="btn small" type="button" data-del="${n.id}">Xóa</button></p>` : ""}</li>`;
      const top = d.notes.filter((n) => !(n.side === "client" && n.reply_to));
      host.innerHTML = `<div class="card-head-row"><h2 class="h-caps">Note cho khách</h2><span>${chips || `<span class="chip">${mine.length} note</span>`}</span></div>
        <p class="hint cn-where">${d.accounts ? "Khách thấy note này ngay trong case trên cổng khách, đứng tên D.EIGHT, không hiện tên KTV." + (d.review ? " Note của bạn chờ quản lý duyệt rồi khách mới thấy." : "") : "Khách này chưa có tài khoản cổng khách nên chưa xem được note. " + (can("customers.view") ? "Gắn tài khoản trong hồ sơ khách." : "Báo quản lý gắn tài khoản cho khách.")}</p>
        ${d.canWrite ? `<form class="cn-form" novalidate>
          <div class="seg seg-sm" role="radiogroup" aria-label="Loại note"><label><input type="radio" name="cnKind-${orderId}" value="ask"><span>Cần trao đổi</span></label><label><input type="radio" name="cnKind-${orderId}" value="info" checked><span>Thông tin</span></label></div>
          <label class="field-label" for="cnVi-${orderId}">Nội dung (tiếng Việt)</label>
          <textarea class="input" id="cnVi-${orderId}" rows="3" maxlength="1200" placeholder="Ví dụ: răng 36 thiếu scan khớp cắn, cần khách gửi lại"></textarea>
          <div class="cn-en" hidden><label class="field-label" for="cnEn-${orderId}">Bản tiếng Anh khách đọc (sửa được)</label>
            <textarea class="input" id="cnEn-${orderId}" rows="3" maxlength="2400"></textarea></div>
          <p class="error" role="alert" hidden></p>
          <div class="wf-actions"><button class="btn btn-primary small" type="submit"></button><button class="btn small" type="button" data-cn="redo" hidden>Dịch lại</button><button class="btn small" type="button" data-cn="cancel" hidden>Hủy sửa</button></div></form>` : ""}
        ${top.length ? `<ul class="cn-list">${top.map((n) => (n.side === "client" ? `<li class="cust" data-n="${n.id}">${said(n)}</li>` : note(n))).join("")}</ul>` : '<p class="muted cn-none">Chưa có note nào cho khách.</p>'}`;
      wire();
    };
    const put = (r) => { d = r; edit = null; trFor = ""; draw(); const ch = $("oChat") || $("jobChat"); if (ch) ch.dispatchEvent(new CustomEvent("d8:reload")); };
    const wire = () => {
      host.querySelectorAll("[data-done]").forEach((b) => b.addEventListener("click", async () => {
        const n = d.notes.find((x) => x.id === +b.dataset.done); D8.busy(b, true);
        try { put(await api(base + "/" + n.id, { method: "POST", body: { done: !n.done } })); } catch (err) { D8.busy(b, false); D8.toast(err.message); }
      }));
      host.querySelectorAll("[data-rel]").forEach((b) => b.addEventListener("click", async () => {
        D8.busy(b, true);
        try { put(await api(base + "/" + b.dataset.rel, { method: "POST", body: { release: true } })); D8.toast("Đã duyệt, khách thấy note này."); } catch (err) { D8.busy(b, false); D8.toast(err.message); }
      }));
      host.querySelectorAll("[data-del]").forEach((b) => ws().armed(b, async () => { put(await api(base + "/" + b.dataset.del, { method: "DELETE" })); D8.toast("Đã xóa note, khách không còn thấy."); }));
      const f = host.querySelector(".cn-form"); if (!f) return;
      const vi = f.querySelector("textarea"), enBox = f.querySelector(".cn-en"), en = enBox.querySelector("textarea"), err = f.querySelector(".error"),
        go = f.querySelector("[type=submit]"), redo = f.querySelector('[data-cn="redo"]'), cancel = f.querySelector('[data-cn="cancel"]');
      const kind = () => (f.querySelector('input[type="radio"]:checked') || {}).value || "info";
      const fail = (m, el) => { err.textContent = m; err.hidden = !m; if (el) el.focus(); };
      const ready = () => !enBox.hidden && !!en.value.trim() && trFor === vi.value.trim();
      const label = () => { go.textContent = ready() || (!enBox.hidden && !vi.value.trim()) ? (edit ? "Lưu note" : d.review ? "Gửi quản lý duyệt" : "Gửi cho khách") : enBox.hidden ? "Dịch và xem trước" : "Dịch lại bản tiếng Anh"; redo.hidden = !ready(); cancel.hidden = !edit; };
      const translate = async (b) => {
        const text = vi.value.trim();
        fail(""); D8.busy(b, true);
        try { en.value = (await api(base + "/translate", { method: "POST", body: { text } })).en; fail(""); }
        catch (ex) { fail(ex.message + " Bạn có thể tự viết bản tiếng Anh ở ô dưới."); }
        D8.busy(b, false); enBox.hidden = false; trFor = text; label(); en.focus();
      };
      vi.addEventListener("input", label);
      // whoever writes the English copy by hand has checked it against the text above
      en.addEventListener("input", () => { trFor = vi.value.trim(); label(); });
      redo.addEventListener("click", () => translate(redo));
      cancel.addEventListener("click", () => { edit = null; trFor = ""; draw(); });
      host.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => {
        edit = d.notes.find((x) => x.id === +b.dataset.edit);
        vi.value = edit.vi; en.value = edit.en; enBox.hidden = false; trFor = edit.vi.trim(); fail("");
        f.querySelector(`input[value="${edit.kind}"]`).checked = true;
        label(); f.scrollIntoView({ block: "center", behavior: "smooth" }); vi.focus({ preventScroll: true });
      }));
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (vi.value.trim().length < 3) return fail("Viết nội dung note trước.", vi);
        if (!ready()) return translate(go);
        fail(""); D8.busy(go, true);
        try {
          const was = edit;
          put(await api(base + (edit ? "/" + edit.id : ""), { method: "POST", body: { vi: vi.value.trim(), en: en.value.trim(), kind: kind() } }));
          D8.toast(was ? "Đã lưu note." : d.review ? "Đã gửi note cho quản lý duyệt." : "Đã gửi note cho khách.");
        } catch (ex) { D8.busy(go, false); fail(ex.message); }
      });
      label();
    };
    host.innerHTML = '<h2 class="h-caps">Note cho khách</h2><p class="muted">Đang tải…</p>';
    return api(base).then((r) => { d = r; draw(); }).catch((err) => { host.innerHTML = `<h2 class="h-caps">Note cho khách</h2><p class="hint">${esc(err.message)}</p>`; });
  };

  /* ------------------------------------------------------------ team chat by order code */
  const imgCache = new Map();
  async function imgUrl(orderId, mid) {
    const k = orderId + ":" + mid;
    if (!imgCache.has(k)) imgCache.set(k, fetch(`/api/orders/${orderId}/chat/${mid}/img`, { headers: D8.authHeaders(), credentials: "same-origin" }).then((r) => (r.ok ? r.blob() : null)).then((b) => (b ? URL.createObjectURL(b) : "")));
    return imgCache.get(k);
  }
  async function toJpeg(file) {
    const url = URL.createObjectURL(file);
    try {
      const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const s = Math.min(1, 1600 / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement("canvas"); c.width = Math.round(im.naturalWidth * s); c.height = Math.round(im.naturalHeight * s);
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.82);
    } finally { URL.revokeObjectURL(url); }
  }
  D8.orderChat = function (host, orderId, opts = {}) {
    host.innerHTML = `<div class="ochat"><div class="ochat-list" id="ocList-${orderId}" role="log" aria-live="polite">${D8.skel.rows(2)}</div>
      <form class="ochat-form"><label class="sr-only" for="ocText-${orderId}">Tin nhắn nội bộ</label>
        <textarea class="input" id="ocText-${orderId}" rows="2" maxlength="4000" placeholder="Nhắn gì cho KTV / QC?"></textarea>
        <div class="ochat-img" hidden><img alt=""><button class="iconbtn" type="button" aria-label="Bỏ ảnh">${ICON.x}</button></div>
        <ul class="ochat-files" hidden></ul>
        <div class="ochat-foot"><label class="btn small ochat-pick" title="Gửi ảnh">${ICON.img}<span>Ảnh</span><input type="file" accept="image/*" hidden data-ochat="img"></label>
          <label class="btn small ochat-pick" title="Gửi file (STL, PLY, HTML exocad, PDF, ZIP…)">${ICON.clip}<span>File</span><input type="file" multiple hidden data-ochat="file"></label>
          <button class="btn btn-primary small" type="submit">Gửi</button></div>
        <p class="hint ochat-prog" hidden></p>
        <p class="error" hidden></p></form></div>`;
    const list = host.querySelector(".ochat-list"), form = host.querySelector("form"), box = form.querySelector("textarea"), err = form.querySelector(".error");
    const prevBox = form.querySelector(".ochat-img"), prevImg = prevBox.querySelector("img"), fileBox = form.querySelector(".ochat-files"), prog = form.querySelector(".ochat-prog");
    let msgs = [], last = 0, img = "", files = [], timer = null, loading = false, finals = new Set();
    // a file sent to the customer is marked for everyone; the KTV of the order (or whoever may deliver) sends or takes it back
    const canSend = !!opts.canSend;
    const sendCtl = (f, cls) => {
      if (f.cust) return ""; // the customer's own file
      const on = finals.has(f.fid);
      if (!canSend) return on ? `<span class="${cls} is-sent" title="Đã gửi khách">${ICON.sent}${cls === "of-send" ? "<span>Đã gửi khách</span>" : ""}</span>` : "";
      const t = on ? `Đã gửi khách. Bấm 2 lần để thu hồi ${f.name}` : `Gửi ${f.name} cho khách (bấm 2 lần)`;
      return `<button type="button" class="${cls}${on ? " is-sent" : ""}" data-send="${esc(f.fid)}" data-name="${esc(f.name)}" aria-pressed="${on}" title="${esc(t)}" aria-label="${esc(t)}">${on ? ICON.sent : ICON.send}${cls === "of-send" ? `<span>${on ? "Đã gửi khách" : "Gửi khách"}</span>` : ""}</button>`;
    };
    const drawFiles = () => {
      fileBox.hidden = !files.length;
      fileBox.innerHTML = files.map((f, i) => `<li>${ICON.clip}<span>${esc(f.name)}</span><small>${esc(D8.size(f.size))}</small><button class="iconbtn" type="button" data-rmf="${i}" aria-label="Bỏ ${esc(f.name)}">${ICON.x}</button></li>`).join("");
      fileBox.querySelectorAll("[data-rmf]").forEach((b) => b.addEventListener("click", () => { files.splice(+b.dataset.rmf, 1); drawFiles(); }));
    };
    const addFiles = (list) => {
      for (const f of list) {
        if (f.size > D8.maxFile()) { D8.toast("File " + f.name + " quá lớn (tối đa " + D8.maxText(Math.floor(D8.maxFile() / 1048576)) + ")."); continue; }
        if (!files.some((x) => x.name === f.name && x.size === f.size)) files.push(f);
      }
      files = files.slice(0, 10); drawFiles();
    };
    const me = (D8.user && D8.user.email) || "";
    // 3D files in a message: a picture each (drawn once by whoever has the model, saved on the server for everyone).
    // A picture turns its file on and off in the message's 3D view, which opens only when asked (big files are not
    // downloaded by themselves) and stays as it is while new messages come in.
    const galId = (x) => "ochat-gal-" + String(x.id).replace(/[^\w-]/g, "");
    const fileUrl = (f) => `/api/orders/${orderId}/files/${f.fid}`;
    const is3d = (f) => !f.gone && !!(D8.view3d && D8.view3d.is(f.name));
    const models3d = (x) => (x.kind === "sys" ? [] : (x.files || []).filter(is3d));
    const PIC_AUTO = 40 * 1048576;     // a file from before this visit without a picture: drawn here up to this size
    const PIC_LOCAL = 120 * 1048576;   // the sender draws pictures of files up to this size
    const CUBE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>';
    const DL = '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M10 3v10M6 9l4 4 4-4M4 16.5h12"/></svg>';
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const opened = new Set();   // ids of messages whose 3D view is open
    const firstIds = new Set(); // messages of the first load (files from before this visit)
    const srcs = new Map();     // file url → Promise<picture URL | null>
    const putPic = (url) => (blob) => api(url + "/thumb", { method: "POST", body: blob, headers: { "Content-Type": "image/jpeg" } });
    // a picture comes in when its tile is on screen (not for every old file at once)
    const waiting = new Map();
    const io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver((es) => es.forEach((e) => {
      if (!e.isIntersecting) return;
      const r = waiting.get(e.target.dataset.url);
      if (r) { waiting.delete(e.target.dataset.url); r(); }
      io.unobserve(e.target);
    }), { root: list, rootMargin: "240px" }) : null;
    const onScreen = (url) => new Promise((res) => { if (!io) return res(); waiting.set(url, res); list.querySelectorAll(`.ot-pic[data-url="${url}"]`).forEach((b) => io.observe(b)); });
    const srcFor = (f, x) => {
      const url = fileUrl(f);
      if (!srcs.has(url)) srcs.set(url, (async () => {
        if (f.th) return D8.view3d.thumb(url, { server: url + "/thumb" });
        if (D8.view3d.thumb.has(url)) return D8.view3d.thumb(url, {});   // drawn on this page (sent from here)
        if (!firstIds.has(x.id)) {   // just came in: the sender's browser is drawing it, the server will have it soon
          for (let i = 0; i < 10; i++) {
            await sleep(i ? 6000 : 2500);
            if (!host.isConnected) return null;
            const r = await api(url + "/thumb?q=1").catch(() => null);
            if (r && r.th) return D8.view3d.thumb(url, { server: url + "/thumb" });
          }
        }
        if (f.size > PIC_AUTO) return null;
        await onScreen(url);
        return D8.view3d.thumb(url, { name: f.name, want: () => host.isConnected, save: putPic(url) });
      })().catch(() => null));
      return srcs.get(url);
    };
    const applyPic = (url, src) => {
      list.querySelectorAll(`.ot-pic[data-url="${url}"]`).forEach((b) => {
        if (!src) { b.classList.add("nopic"); return; }
        if (b.querySelector("img")) return;
        b.innerHTML = `<img alt="" src="${src}" width="320" height="240" decoding="async">`;
        b.classList.add("has");
      });
    };
    const tile = (x, f) => `<figure class="ochat-thumb${finals.has(f.fid) ? " sent" : ""}" data-url="${esc(fileUrl(f))}"><button type="button" class="ot-pic" data-mid="${esc(String(x.id))}" data-url="${esc(fileUrl(f))}" aria-pressed="false" title="Xem 3D ${esc(f.name)}" aria-label="Xem 3D ${esc(f.name)}"><span class="ot-ph">${CUBE}</span></button>${finals.has(f.fid) ? '<span class="ot-badge">Đã gửi khách</span>' : ""}<figcaption><span class="fn" title="${esc(f.name)}">${esc(f.name)}</span><span class="fs">${esc(D8.size(f.size))}</span>${sendCtl(f, "ot-send")}<a class="ot-dl" href="${esc(fileUrl(f))}" download="${esc(f.name)}" title="Tải ${esc(f.name)}" aria-label="Tải ${esc(f.name)}">${DL}</a></figcaption></figure>`;
    const viewText = (x) => (opened.has(x.id) ? "Đóng khung 3D" : `Xem ${Math.min(models3d(x).length, D8.view3d.MAX_SHOWN)} file cùng lúc`);
    const block3d = (x) => {
      const m3 = models3d(x);
      if (!m3.length) return "";
      return `<div class="ochat-thumbs">${m3.map((f) => tile(x, f)).join("")}</div><button type="button" class="ochat-3dall" data-mid="${esc(String(x.id))}"${m3.length < 2 && !opened.has(x.id) ? " hidden" : ""}>${esc(viewText(x))}</button><div class="ochat-gal" id="${galId(x)}"${opened.has(x.id) ? "" : " hidden"}></div>`;
    };
    // which pictures are on in the view, and the button under them
    const markOn = (x, sel) => {
      list.querySelectorAll(`.ot-pic[data-mid="${String(x.id)}"]`).forEach((b) => {
        const on = sel.includes(b.dataset.url);
        b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false");
        b.closest(".ochat-thumb").classList.toggle("on", on);
      });
      const bar = list.querySelector(`.ochat-3dall[data-mid="${String(x.id)}"]`);
      if (bar) { bar.textContent = viewText(x); bar.hidden = models3d(x).length < 2 && !opened.has(x.id); }
    };
    const closeView = (x) => {
      opened.delete(x.id);
      const gh = list.querySelector("#" + galId(x));
      if (gh) D8.view3d.close(gh);
      markOn(x, []);
    };
    const openView = (x, o) => {
      const gh = list.querySelector("#" + galId(x));
      if (!gh) return null;
      opened.add(x.id);
      const v = D8.view3d.gallery(gh, models3d(x).map((f) => ({ url: fileUrl(f), name: f.name, size: f.size })),
        { ...(o || {}), onChange: (sel) => { if (!sel.length) closeView(x); else markOn(x, sel); } });
      if (v) markOn(x, v.sel());
      return v;
    };
    // send a file to the customer, or take it back: two clicks (the first only arms the button for 4 s)
    list.addEventListener("click", async (e) => {
      const s = e.target.closest("button[data-send]");
      if (!s || s.disabled) return;
      e.preventDefault();
      const fid = s.dataset.send, on = !finals.has(fid);
      if (!s.classList.contains("armed")) {
        list.querySelectorAll("button[data-send].armed").forEach((b) => b.classList.remove("armed"));
        s.classList.add("armed");
        setTimeout(() => s.classList.remove("armed"), 4000);
        D8.toast(on ? `Bấm lần nữa để gửi ${s.dataset.name} cho khách.` : `Bấm lần nữa để thu hồi ${s.dataset.name} khỏi cổng khách.`);
        return;
      }
      s.disabled = true;
      try {
        const res = await api(`/api/orders/${orderId}/files/${fid}/send`, { method: "POST", body: { on } });
        if (on) finals.add(fid); else finals.delete(fid);
        D8.toast(on ? `Đã gửi ${s.dataset.name} cho khách.` + (res.delivered ? " Đơn đã chuyển sang Đã giao." : "") : `Đã thu hồi ${s.dataset.name}.`);
        draw();
        host.dispatchEvent(new CustomEvent("d8:sent", { detail: { delivered: !!res.delivered } }));
        load();
      } catch (err) { s.disabled = false; s.classList.remove("armed"); D8.toast(err.message); }
    });
    list.addEventListener("click", (e) => {
      const pic = e.target.closest(".ot-pic"), all = e.target.closest(".ochat-3dall");
      if (!pic && !all) return;
      const x = msgs.find((m) => String(m.id) === (pic || all).dataset.mid);
      if (!x || !D8.view3d) return;
      if (all) { if (opened.has(x.id)) closeView(x); else openView(x, { all: true, go: true }); return; }
      if (!opened.has(x.id)) { openView(x, { pick: pic.dataset.url, go: true }); return; }
      const v = openView(x);
      if (v && v.toggle(pic.dataset.url) === "full") D8.toast(`Khung xem đã có ${D8.view3d.MAX_SHOWN} file. Bấm một ảnh đang bật để bỏ bớt.`);
    });
    const draw = () => {
      if (!msgs.length) { list.innerHTML = '<p class="muted ochat-empty">Chưa có tin nhắn.</p>'; return; }
      if (!draw.done) msgs.forEach((x) => firstIds.add(x.id));
      const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
      list.innerHTML = msgs.map((x) => x.kind === "sys" ? `<div class="sys">${esc(D8.fmtDate(x.at, true))} · ${esc(x.name || name(x.by) || "")}: ${esc(x.text)}</div>`
        : `<div class="bub ${x.by === me ? "me" : "them"}">${x.by === me ? "" : `<b>${esc(x.name || name(x.by))}</b>`}${x.text ? `<div class="bub-text">${esc(x.text)}</div>` : ""}${x.img ? `<a class="ochat-photo" data-mid="${x.id}" href="#" aria-label="Mở ảnh"><img alt="Ảnh" data-mid="${x.id}"></a>` : ""}${(x.files || []).filter((f) => !is3d(f)).map((f) => { if (f.gone) return `<span class="ochat-file gone">${ICON.clip}<span class="fn">${esc(f.name)}</span><span class="fs">đã dọn sau khi giao</span></span>`; const a = `<a class="ochat-file" href="/api/orders/${orderId}/files/${esc(f.fid)}" download="${esc(f.name)}">${ICON.clip}<span class="fn">${esc(f.name)}</span><span class="fs">${esc(D8.size(f.size))}</span></a>`, c = sendCtl(f, "of-send"); return c ? `<div class="ochat-frow">${a}${c}</div>` : a; }).join("")}${block3d(x)}<small>${esc(D8.fmtDate(x.at, true))}</small></div>`).join("");
      if (D8.view3d) {
        msgs.forEach((x) => { if (opened.has(x.id)) openView(x); });   // a view that was open is taken over, as it was
        msgs.forEach((x) => models3d(x).forEach((f) => srcFor(f, x).then((src) => applyPic(fileUrl(f), src))));
        if (io) list.querySelectorAll(".ot-pic").forEach((b) => { if (waiting.has(b.dataset.url)) io.observe(b); });
      }
      list.querySelectorAll("img[data-mid]").forEach(async (im) => { const u = await imgUrl(orderId, im.dataset.mid); if (u) im.src = u; else im.alt = "Ảnh đã hết hạn"; });
      list.querySelectorAll("a.ochat-photo").forEach((a) => a.addEventListener("click", async (e) => { e.preventDefault(); const u = await imgUrl(orderId, a.dataset.mid); if (u) window.open(u, "_blank", "noopener"); }));
      if (atBottom || !draw.done) list.scrollTop = list.scrollHeight;
      draw.done = true;
      // 3D files sent in the chat (newest first) for the preview on the order page
      const models = msgs.flatMap((x) => (x.files || []).map((f) => ({ url: fileUrl(f), name: f.name, size: f.size, at: x.at }))).filter(is3d).reverse();
      host.dispatchEvent(new CustomEvent("d8:models", { detail: models }));
    };
    const load = async () => {
      if (loading || !host.isConnected) return;
      loading = true;
      try {
        const r = await api(`/api/orders/${orderId}/chat?after=${last}`);
        if (r.msgs.length) { msgs = [...msgs, ...r.msgs].slice(-400); last = msgs[msgs.length - 1].id; }
        // files sent to the customer, also from another screen or by someone else
        const fin = r.finals || [], changed = fin.length !== finals.size || fin.some((f) => !finals.has(f)), first = !draw.done;
        if (changed) finals = new Set(fin);
        if (r.msgs.length || first || changed) draw();
        if (changed && !first) host.dispatchEvent(new CustomEvent("d8:sent"));
        document.dispatchEvent(new CustomEvent("d8:chat-read", { detail: orderId }));
      } catch (e) { if (!msgs.length) list.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
      loading = false;
    };
    const tick = () => { if (!host.isConnected) { clearInterval(timer); return; } if (!document.hidden) load(); };
    timer = setInterval(tick, 15000);
    host.addEventListener("d8:reload", () => load());
    load();
    const setImg = async (file) => {
      if (!file || !/^image\//.test(file.type)) return;
      try { img = await toJpeg(file); prevImg.src = img; prevBox.hidden = false; } catch { D8.toast("Không đọc được ảnh này."); }
    };
    form.querySelector('[data-ochat="img"]').addEventListener("change", (e) => { setImg(e.target.files[0]); e.target.value = ""; });
    form.querySelector('[data-ochat="file"]').addEventListener("change", (e) => { addFiles([...e.target.files]); e.target.value = ""; });
    form.addEventListener("dragover", (e) => { if ([...(e.dataTransfer ? e.dataTransfer.types : [])].includes("Files")) { e.preventDefault(); form.classList.add("drop"); } });
    form.addEventListener("dragleave", (e) => { if (!form.contains(e.relatedTarget)) form.classList.remove("drop"); });
    form.addEventListener("drop", (e) => { e.preventDefault(); form.classList.remove("drop"); addFiles([...(e.dataTransfer ? e.dataTransfer.files : [])]); });
    prevBox.querySelector("button").addEventListener("click", () => { img = ""; prevBox.hidden = true; prevImg.removeAttribute("src"); });
    box.addEventListener("paste", (e) => { const f = [...(e.clipboardData ? e.clipboardData.files : [])].find((x) => /^image\//.test(x.type)); if (f) { e.preventDefault(); setImg(f); } });
    box.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = box.value.trim();
      if (!text && !img && !files.length) return box.focus();
      const b = form.querySelector("[type=submit]"); D8.busy(b, true); err.hidden = true;
      try {
        if (img || (text && !files.length)) await api(`/api/orders/${orderId}/chat`, { method: "POST", body: { text: files.length ? "" : text, ...(img ? { img } : {}) } });
        img = ""; prevBox.hidden = true;
        if (files.length) {
          const base = `/api/orders/${orderId}/files`;
          prog.hidden = false;
          const metas = await D8.uploadParts(base, files, { onProgress: (p) => { prog.textContent = p.text; } });
          await api(base, { method: "POST", body: { files: metas, text } });
          files.forEach((f, i) => {
            const mt = metas[i];
            if (!mt || !is3d(f) || f.size > PIC_LOCAL) return;
            const u = `${base}/${mt.fid}`;
            D8.view3d.thumb(u, { file: f, name: f.name, save: putPic(u) }).catch(() => {});
          });
          files = []; drawFiles(); prog.hidden = true;
        }
        box.value = ""; D8.busy(b, false);
        await load();
        list.scrollTop = list.scrollHeight;
      } catch (ex) { D8.busy(b, false); prog.hidden = true; err.textContent = ex.message; err.hidden = false; }
    });
  };

  /* ------------------------------------------------------------ dashboard */
  const PAY_METHOD = { paypal: "PayPal", payoneer: "Payoneer", remitly: "Remitly", bank: "Chuyển khoản ngân hàng", cash: "Tiền mặt", deposit: "Tiền ứng trước", other: "Khác" };
  D8.PAY_METHOD = PAY_METHOD;
  const orderHref = (o) => "#orders/" + o.id;
  D8.ordersDash = async function (host, extraCards, head) {
    let d;
    try { d = await api("/api/orders/dash"); }
    catch (err) { if (err.data && err.data.code === "no_db") return false; throw err; }
    const row = (o) => `<li><a href="${orderHref(o)}"><span class="t">${esc(o.code)}${o.patient ? " · " + esc(o.patient) : ""}</span><span class="i">${esc(o.customer_code)}${o.items_text ? " · " + esc(o.items_text) : ""}${o.designer ? " · " + esc(name(o.designer)) : ""}</span><span class="a">${o.due_at ? (o.due_at < Date.now() ? '<b class="late">trễ</b> ' : "hạn ") + esc(D8.fmtDate(o.due_at, true)) : esc(fmtDay(o.day))}</span></a></li>`;
    const card = (title, list, empty, link) => `<section class="card"><div class="dash-h"><h2 class="h-caps">${esc(title)}</h2><b>${list.length}${list.length >= 12 ? "+" : ""}</b></div>
      ${list.length ? `<ul>${list.slice(0, 6).map(row).join("")}</ul>${link ? `<p class="hint"><a href="${link}">Xem tất cả</a></p>` : ""}` : `<p class="none">${esc(empty)}</p>`}</section>`;
    const cards = [];
    if (d.money) {
      const by = (list, c) => list.find((x) => x.currency === c) || {};
      const curs = [...new Set([...d.money.map((x) => x.currency), ...(d.debt || []).map((x) => x.currency)])];
      if (!curs.length) curs.push("USD");
      cards.push(`<section class="card dash-money"><div class="dash-h"><h2 class="h-caps">Tháng này</h2><a class="hint" href="#reports">Báo cáo ›</a></div>
        ${curs.map((c) => { const mo = by(d.money, c), db = by(d.debt || [], c); return (curs.length > 1 ? `<span class="dm-cur">${esc(c)}</span>` : "") + `<div class="dm-row"><div><span>Doanh thu</span><b>${esc(money(mo.total || 0, c))}</b><small>${mo.n || 0} đơn</small></div><div><span>Đã thu</span><b>${esc(money(mo.paid || 0, c))}</b></div><div class="${db.due > 0 ? "due" : ""}"><span>Tổng công nợ</span><b>${esc(money(db.due || 0, c))}</b><small>${db.n || 0} đơn còn nợ</small></div></div>`; }).join("")}</section>`);
    }
    if (d.mine) cards.push(card("Việc thiết kế của tôi", d.mine, "Không có đơn nào đang chờ bạn thiết kế.", "#orders?designer=me&status=work"));
    if (d.qc) cards.push(card("Chờ QC", d.qc, "Không có đơn nào chờ QC.", "#orders?status=qc"));
    if (d.unread) cards.push(card("Chat nội bộ chưa đọc", d.unread, "Không có tin nhắn nội bộ mới.", "#orders?status="));
    if (d.ready) cards.push(card("Đã qua QC / đã duyệt, chờ giao", d.ready, "Không có đơn nào chờ giao.", "#orders?status=review"));
    if (d.unassigned) cards.push(card("Chưa giao KTV", d.unassigned, "Đơn nào cũng đã có người làm.", "#orders?designer=none"));
    cards.push(card("Sắp đến hạn (24 giờ)", d.due || [], "Không có đơn nào sắp đến hạn."));
    host.innerHTML = (head || "") + cards.join("") + (extraCards || "");
    return true;
  };
  // sidebar badge: unread team chats
  let unreadAt = 0;
  D8.refreshOrderBadge = async function (force) {
    if (!force && Date.now() - unreadAt < 30000) return;
    unreadAt = Date.now();
    try { const r = await api("/api/orders/unread"); ws().setNavCount("/admin#orders", r.count || 0); } catch {}
  };
  document.addEventListener("d8:chat-read", () => { unreadAt = 0; setTimeout(() => D8.refreshOrderBadge(true), 300); });

  /* ------------------------------------------------------------ routes */
  D8.wsRoutes.push(
    { re: /^orders$/, fn: (m, q) => drawOrders(q) },
    { re: /^orders\/new$/, fn: (m, q) => (can("orders.edit") ? drawForm(0, q) : ws().denied()) },
    { re: /^orders\/(\d+)\/edit$/, fn: (m, q) => (can("orders.edit") || can("billing.edit") ? drawForm(+m[1], q) : ws().denied()) },
    { re: /^orders\/(\d+)$/, fn: (m) => drawOrder(+m[1]) },
  );
  D8.orderParseHash = parseHash;
})();
