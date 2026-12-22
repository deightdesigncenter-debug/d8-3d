"""Notes and costs for the customer, in the browser (owner's requests 2026-12-22). KTV: writes a note in the "Note cho khách" box
(Vietnamese, checks the English copy, sends), marks it done; no name of the customer, no cost anywhere. Owner: types the cost of
the case. Customer: the note on the case and in the list and bell, in English and Vietnamese, from D.EIGHT; the cost on the case
and the summary of all cases. Desktop and phone, screenshots in the folder given, light or dark as the second argument.
Run against: PAY=1 node dev/server.mjs public 8788 mat-khau-thu"""
import sys, os, time, json
from playwright.sync_api import sync_playwright
B = os.environ.get("D8_BASE", "http://localhost:8788"); PW = os.environ.get("D8_PASSWORD", "mat-khau-thu")
OUT = sys.argv[1] if len(sys.argv) > 1 else "shots-notes"; THEME = sys.argv[2] if len(sys.argv) > 2 else "light"
os.makedirs(OUT, exist_ok=True)
FAILS, errors = [], []
def ok(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: FAILS.append(m)
def block(route):
    u = route.request.url
    return route.abort() if any(x in u for x in ("fonts.g", "accounts.google", "cdnjs")) else route.continue_()
SIGNIN = """async ([email,name]) => { const tok = await (await fetch('/__test/idtoken?email='+encodeURIComponent(email)+'&name='+encodeURIComponent(name))).text();
  const r = await fetch('/api/auth/google', {method:'POST', headers:{'Content-Type':'application/json','X-D8':'1'}, body: JSON.stringify({credential: tok})}); return r.status; }"""
FITS = "() => document.documentElement.scrollWidth <= window.innerWidth + 1"
stamp = str(int(time.time()))[-6:] + THEME[0]
KTV, EM = f"nktv{stamp}@team.example", f"ncust{stamp}@lab.example"
day = time.strftime("%Y-%m-%d", time.gmtime(time.time() + 7 * 3600))
with sync_playwright() as p:
    b = p.chromium.launch(); rq = p.request.new_context(base_url=B)
    def key(path, body=None):
        r = rq.fetch(path, method="POST" if body is not None else "GET", headers={"Content-Type": "application/json", "X-D8": "1", "X-Upload-Key": PW}, data=json.dumps(body) if body is not None else None)
        return r.json()
    def ctx(vp=None, mobile=False, admin=False):
        c = b.new_context(viewport=vp or {"width": 1366, "height": 900}, is_mobile=mobile, has_touch=mobile, reduced_motion="reduce")
        c.route("**/*", block); c.add_init_script(f"try{{localStorage.setItem('d8-theme','{THEME}')}}catch(e){{}}")
        if admin: c.add_init_script(f"try{{sessionStorage.setItem('d8-upload-key',{json.dumps(PW)})}}catch(e){{}}")
        return c
    def page(c, email=None, name=None, start="/admin"):
        pg = c.new_page()
        pg.on("pageerror", lambda e: errors.append("PAGEERROR " + str(e)))
        pg.on("console", lambda m: errors.append("CONSOLE " + m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
        pg.goto(B + start)
        if email: pg.evaluate(SIGNIN, [email, name]); pg.reload()
        pg.wait_for_timeout(1000); return pg
    T = lambda pg, sel: (pg.text_content(sel) or "") if pg.query_selector(sel) else ""
    key("/api/staff", {"email": KTV, "role": "designer", "name": "Bí Mật KTV"})
    cid = key("/api/customers", {"name": "Tên Phòng Khám " + stamp, "kind": "clinic", "currency": "USD"})["customer"]["id"]
    key(f"/api/customers/{cid}/logins", {"email": EM})
    mk = lambda ref: key("/api/orders", {"customer_id": cid, "received": day, "ref": ref, "patient": "P " + ref, "service": "Crown & bridge", "clinic": "Phòng Khám Ẩn", "designer": KTV, "items": []})["order"]
    o1, o2 = mk("NT-1"), mk("NT-2"); OID = o1["id"]

    # ---------- the KTV writes
    kc = ctx(); kp = page(kc, KTV, "Bí Mật KTV")
    kp.goto(B + f"/admin#orders/{OID}"); kp.wait_for_selector("#oNotes form", timeout=15000)
    body = T(kp, "body")
    ok("Tên Phòng Khám" not in body and "Phòng Khám Ẩn" not in body and o1["customer_code"] in body, "KTV: the customer's code, not the name or clinic")
    ok(kp.query_selector("#oFee") is None, "KTV: no cost box")
    kp.click("#oNotes label:has(input[value=ask])"); kp.fill("#oNotes textarea", "Răng 36 thiếu scan khớp cắn, cần khách gửi lại")
    ok(T(kp, "#oNotes [type=submit]") == "Dịch và xem trước" and not kp.is_visible("#oNotes .cn-en"), "first the English copy is made")
    kp.click("#oNotes [type=submit]"); kp.wait_for_selector("#oNotes .cn-en:not([hidden])", timeout=10000); kp.wait_for_timeout(300)
    ok(len(kp.input_value("#oNotes .cn-en textarea")) > 2 and T(kp, "#oNotes [type=submit]") == "Gửi cho khách" and "NT-1" in T(kp, "body") and not kp.query_selector("#oNotes .cn-list"), "the copy shows for checking, nothing is sent yet")
    kp.fill("#oNotes .cn-en textarea", "Tooth 36: the bite scan is missing. Please send it again."); kp.screenshot(path=f"{OUT}/ktv-note-draft.png", full_page=True)
    kp.click("#oNotes [type=submit]"); kp.wait_for_selector("#oNotes .cn-list li.ask", timeout=10000)
    ok("bite scan is missing" in T(kp, "#oNotes .cn-list") and "1 chờ khách trả lời" in T(kp, "#oNotes"), "the note is sent and waits for the customer")
    kp.fill("#oNotes textarea", "Gọi zalo 0979 379 247"); kp.click("#oNotes [type=submit]"); kp.wait_for_selector("#oNotes .cn-en:not([hidden])"); kp.wait_for_timeout(500)
    kp.click("#oNotes [type=submit]"); kp.wait_for_timeout(700)
    ok("không được có" in T(kp, "#oNotes .error") and len(kp.query_selector_all("#oNotes .cn-list li")) == 1, "a phone number is refused, the text stays in the box")
    kp.screenshot(path=f"{OUT}/ktv-note.png", full_page=True)

    # ---------- the owner types the cost
    ac = ctx(admin=True); ap = page(ac)
    ap.goto(B + f"/admin#orders/{OID}"); ap.wait_for_selector("#oFee form", timeout=15000)
    ok("Chưa điền" in T(ap, "#oFee"), "owner: the cost for the customer is not filled in yet")
    ap.fill(f"#feeAmt-{OID}", "225"); ap.fill(f"#feePaid-{OID}", "100"); ap.fill(f"#feeNote-{OID}", "3 units, rush included"); ap.click("#oFee [type=submit]"); ap.wait_for_timeout(900)
    ok("Khách đang thấy" in T(ap, "#oFee") and "US$125" in T(ap, "#oFee"), "owner: saved, 125 left")
    ok("Tên Phòng Khám" in T(ap, "body"), "owner: still sees the customer's name")
    ap.screenshot(path=f"{OUT}/owner-order.png", full_page=True)
    key(f"/api/orders/{o2['id']}/cost", {"fee": 80, "paid": 80})

    # ---------- the customer
    cc = ctx(); cp = page(cc, EM, "Front", "/portal"); cp.wait_for_selector(".pt-list", timeout=15000)
    row = T(cp, f'.pt-list a[href="#/order/{OID}"]')
    ok("Your input needed" in row, "customer list: the case says an answer is needed")
    ok("US$305.00" in T(cp, ".pt-costs") and "US$125.00" in T(cp, ".pt-costs"), "customer list: total cost and what is left")
    cp.screenshot(path=f"{OUT}/cust-list.png", full_page=True)
    cp.goto(B + f"/portal#/order/{OID}"); cp.wait_for_selector("#caseNotes", timeout=15000); cp.wait_for_timeout(500)
    t = T(cp, "body")
    ok("bite scan is missing" in T(cp, "#caseNotes") and "D.EIGHT" in T(cp, "#caseNotes") and "Bí Mật" not in t and KTV not in t, "customer case: the note, from D.EIGHT, no KTV name")
    ok("US$225.00" in T(cp, ".pt-cost") and "3 units" in T(cp, ".pt-cost"), "customer case: its cost")
    ok(cp.query_selector("#caseNotes form[data-reply] textarea") is not None and cp.query_selector(".pt-steps small") is not None and cp.query_selector(".pt-log li") is not None, "a box to answer in, the date under a step, the history of the case")
    cp.screenshot(path=f"{OUT}/cust-case.png", full_page=True)
    cp.evaluate("D8.setLang ? D8.setLang('vi') : localStorage.setItem('d8-lang','vi')"); cp.reload(); cp.wait_for_selector("#caseNotes", timeout=15000); cp.wait_for_timeout(500)
    ok("thiếu scan khớp cắn" in T(cp, "#caseNotes") and "Chi phí" in T(cp, ".pt-cost"), "in Vietnamese: the Vietnamese text")
    cp.goto(B + "/portal#/costs"); cp.wait_for_selector(".pt-costtbl", timeout=15000); cp.wait_for_timeout(400)
    ok(len(cp.query_selector_all(".pt-costtbl tbody tr")) == 2 and "US$305.00" in T(cp, ".pt-costtbl tfoot") and "US$180.00" in T(cp, ".pt-costtbl tfoot"), "summary table: both cases and the totals")
    ok(cp.evaluate(FITS), "summary: no sideways scroll"); cp.screenshot(path=f"{OUT}/cust-costs.png", full_page=True)
    m = ctx({"width": 390, "height": 844}, True); mp = page(m, EM, "Front", "/portal")
    for h, sel, n in [("#/", ".pt-costs", "list"), (f"#/order/{OID}", "#caseNotes", "case"), ("#/costs", ".pt-costtbl", "costs")]:
        mp.goto(B + "/portal" + h); mp.wait_for_selector(sel, timeout=15000); mp.wait_for_timeout(500)
        ok(mp.evaluate(FITS), f"phone, {n}: fits the screen"); mp.screenshot(path=f"{OUT}/cust-{n}-phone.png", full_page=True)

    # ---------- a case sent from the portal: the note on the case page, the answer under it
    j = cp.evaluate("""async () => (await (await fetch('/api/my/jobs', {method:'POST', headers:{'Content-Type':'application/json','X-D8':'1'}, body: JSON.stringify({title:'Portal NT', service:'Crown & bridge', teeth:'21'})})).json()).job""")
    key(f"/api/jobs/{j['id']}/assign", {"designer": KTV})
    kp.goto(B + f"/admin#jobs/{j['id']}"); kp.wait_for_selector("#jobNotes form", timeout=15000)
    ok(kp.query_selector("#jobFee:not([hidden])") is None and "Front" not in T(kp, ".adm-cust"), "KTV, case page: the note box, no cost, no customer name")
    kp.click("#jobNotes label:has(input[value=ask])"); kp.fill("#jobNotes textarea", "Cần xác nhận màu răng")
    kp.wait_for_timeout(7000)
    ok(kp.input_value("#jobNotes textarea") == "Cần xác nhận màu răng", "a live update of the case does not wipe the note being written")
    kp.click("#jobNotes [type=submit]"); kp.wait_for_selector("#jobNotes .cn-en:not([hidden])"); kp.wait_for_timeout(300)
    kp.fill("#jobNotes .cn-en textarea", "Please confirm the shade"); kp.click("#jobNotes [type=submit]"); kp.wait_for_selector("#jobNotes .cn-list li", timeout=10000)
    kp.screenshot(path=f"{OUT}/ktv-case.png", full_page=True)
    cp.evaluate("localStorage.setItem('d8-lang','en')"); cp.goto(B + f"/portal#/case/{j['id']}"); cp.reload(); cp.wait_for_selector("#caseNotes form[data-reply]", timeout=15000)
    ok("confirm the shade" in T(cp, "#caseNotes"), "customer: the note on the portal case")
    cp.fill("#caseNotes form[data-reply] textarea", "A2, thank you. Front Desk +1 303 555 0199"); cp.click("#caseNotes form[data-reply] [type=submit]"); cp.wait_for_selector("#caseNotes .mine", timeout=15000)
    ok("A2, thank you" in T(cp, "#caseNotes .mine") and "Answered" in T(cp, "#caseNotes"), "the customer answers on the case")
    kp.wait_for_selector("#jobNotes .cn-cust", timeout=20000)
    ok("A2, thank you" in T(kp, "#jobNotes .cn-cust") and "555 0199" not in T(kp, "body"), "the KTV's open page shows the answer, the phone number blanked")
    kp.screenshot(path=f"{OUT}/ktv-case-answer.png", full_page=True)
    cp.screenshot(path=f"{OUT}/cust-portal-case.png", full_page=True)
    kp.click("#jobNotes [data-done]"); kp.wait_for_selector("#jobNotes li.done", timeout=10000)
    cp.wait_for_timeout(8000); ok(cp.query_selector("#caseNotes form[data-reply]") is None and "Resolved" in T(cp, "#caseNotes"), "marked done: the open page of the customer follows by itself")
    b.close()
errs = [e for e in errors if "favicon" not in e]
ok(not errs, "no page errors " + str(errs[:3]))
print(f"{len(FAILS)} FAILED" if FAILS else "ALL PASSED"); sys.exit(1 if FAILS else 0)
