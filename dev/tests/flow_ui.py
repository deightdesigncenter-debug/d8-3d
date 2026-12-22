"""The way of a case in the browser, without a chat (owner's request 2026-12-22): the customer sends a case, it goes to a KTV by
itself, the KTV works on it (note, 3D design, final files), the customer answers, asks for changes, approves and downloads, and
follows every step; the owner sets who takes which cases, notes to release and the cleaning of old scans.
Needs a server of its own: R2=1 AUTO=1 node dev/server.mjs public 8788 mat-khau-thu. Arguments: screenshot folder, light | dark."""
import sys, os, time, json
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fixtures import make_all
B = os.environ.get("D8_BASE", "http://localhost:8788"); PW = os.environ.get("D8_PASSWORD", "mat-khau-thu")
OUT = sys.argv[1] if len(sys.argv) > 1 else "shots-flow"; THEME = sys.argv[2] if len(sys.argv) > 2 else "light"
os.makedirs(OUT, exist_ok=True); F = make_all(os.path.join(OUT, "fixtures"))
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
KTV, EM = f"fktv{stamp}@team.example", f"fcust{stamp}@lab.example"
SECRET = ("Bảo Khang KTV", "Rosalind", "Pemberton")
with sync_playwright() as p:
    b = p.chromium.launch(); rq = p.request.new_context(base_url=B)
    def key(path, body=None):
        return rq.fetch(path, method="POST" if body is not None else "GET", headers={"Content-Type": "application/json", "X-D8": "1", "X-Upload-Key": PW}, data=json.dumps(body) if body is not None else None).json()
    def page(email=None, name=None, start="/admin", vp=None, mobile=False, admin=False):
        c = b.new_context(viewport=vp or {"width": 1366, "height": 900}, is_mobile=mobile, has_touch=mobile, reduced_motion="reduce", accept_downloads=True)
        c.route("**/*", block); c.add_init_script(f"try{{localStorage.setItem('d8-theme','{THEME}')}}catch(e){{}}")
        if admin: c.add_init_script(f"try{{sessionStorage.setItem('d8-upload-key',{json.dumps(PW)})}}catch(e){{}}")
        pg = c.new_page()
        pg.on("pageerror", lambda e: errors.append("PAGEERROR " + str(e)))
        pg.on("console", lambda m: errors.append("CONSOLE " + m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
        pg.goto(B + start)
        if email: pg.evaluate(SIGNIN, [email, name]); pg.reload()
        pg.wait_for_timeout(900); return pg
    T = lambda pg, sel: (pg.text_content(sel) or "") if pg.query_selector(sel) else ""
    def shot(pg, n):
        pg.evaluate("window.scrollTo(0, 0)"); pg.wait_for_timeout(150); pg.screenshot(path=f"{OUT}/{n}.png", full_page=True)
    key("/api/settings", {"routing": {}, "noteReview": False, "cleanDays": 0})
    for s in key("/api/staff")["staff"]: # only this run's KTV takes cases
        if s["role"] == "designer": key("/api/staff", {"email": s["email"], "role": "designer", "active": False})
    key("/api/staff", {"email": KTV, "role": "designer", "name": SECRET[0]})

    # ---------- the customer sends a case with a scan
    cp = page(EM, "Rosalind Pemberton", "/portal"); cp.goto(B + "/portal#/new"); cp.wait_for_selector("#newForm")
    ok("up to 1 GB per case" in T(cp, "#nFilesZone"), "the form says how much a case holds: 1 GB")
    cp.select_option("#nService", "Crown & bridge"); cp.fill("#nTeeth", "11, 21"); cp.fill("#nMat", "e.max")
    cp.fill("#nNotes", "Light contacts. Questions: Rosalind Pemberton, +1 303 555 0144"); cp.set_input_files("#nFiles", [F["stl"], F["ply"]]); cp.wait_for_timeout(500)
    cp.click("#nSubmit"); cp.wait_for_timeout(1200)
    if cp.is_visible("#wSend"): cp.click("#wSend")
    cp.wait_for_function("location.hash.startsWith('#/case/')", timeout=60000); cp.wait_for_selector("#caseNotes"); cp.wait_for_timeout(600)
    JID = cp.evaluate("location.hash.split('/')[2]")
    ok("In design" in T(cp, ".pt-band") and [x.strip() for x in cp.eval_on_selector_all(".pt-log b", "e => e.map((x) => x.textContent)")] == ["Received", "In design"], "the case is with a KTV by itself; the history shows both steps")
    ok(cp.locator("#chatBub, #composer").count() == 0 and SECRET[0] not in T(cp, "body"), "no chat, no name of the KTV")
    job = key("/api/jobs/" + JID)["job"]; ok(job["designer"] == KTV, "assigned to the only KTV")

    # ---------- the KTV: what they see, a question, the 3D design
    kp = page(KTV, SECRET[0]); kp.goto(B + "/admin#jobs/" + JID); kp.wait_for_selector("#jobNotes form", timeout=15000); kp.wait_for_timeout(500)
    t = T(kp, "body")
    ok("Light contacts" in t and "Rosalind" not in t and "Pemberton" not in t and "555 0144" not in t and EM not in t, "KTV: the instructions, never who the customer is")
    kp.click("#jobNotes label:has(input[value=ask])"); kp.fill("#jobNotes textarea", "Cần xác nhận màu răng"); kp.click("#jobNotes [type=submit]")
    kp.wait_for_selector("#jobNotes .cn-en:not([hidden])"); kp.wait_for_timeout(300); kp.fill("#jobNotes .cn-en textarea", "Which shade do you want?"); kp.click("#jobNotes [type=submit]"); kp.wait_for_selector("#jobNotes .cn-list li", timeout=10000)
    cp.wait_for_selector("#caseNotes form[data-reply]", timeout=20000)
    ok("Which shade" in T(cp, "#caseNotes"), "the customer's open page shows the question by itself")
    shot(cp, "cust-1-question")
    cp.fill("#caseNotes form[data-reply] textarea", "A2 please, Rosalind"); cp.click("#caseNotes form[data-reply] [type=submit]"); cp.wait_for_selector("#caseNotes .mine")
    kp.wait_for_selector("#jobNotes .cn-cust", timeout=20000); ok("A2 please" in T(kp, "#jobNotes .cn-cust") and "Rosalind" not in T(kp, "body"), "KTV: the answer, without the name")
    kp.set_input_files("#pvFile", F["html"]); kp.fill("#pvLabel", "Crowns v1"); kp.click("#pvCreate"); kp.wait_for_selector("#p-case .pv", timeout=20000); kp.wait_for_timeout(400)
    ok("chờ duyệt" in kp.inner_text(".pt-steps .cur").lower(), "KTV puts the 3D design up for approval")
    shot(kp, "ktv-1-review")

    # ---------- changes, then approval, then the final files
    cp.wait_for_selector("#approve", timeout=20000); ok("We're working on this case" not in cp.inner_text("#view"), "a design waiting for the customer is not announced as being worked on"); cp.click('[data-opens="chForm"]'); cp.fill("#chText", "Make 11 longer by 0.5 mm"); shot(cp, "cust-2-review"); cp.click("#chForm [type=submit]")
    cp.wait_for_function("!document.getElementById('approve')", timeout=15000); cp.wait_for_timeout(300)
    ok("Changes requested" in T(cp, ".pt-log") and "Make 11 longer" in T(cp, "#caseNotes"), "change request sent, in the notes and the history")
    kp.wait_for_function("document.querySelector('#p-case .pt-alert') && document.querySelector('#p-case').textContent.includes('Khách yêu cầu chỉnh sửa')", timeout=20000)
    kp.goto(B + "/admin#jobs?who=need"); kp.wait_for_timeout(1500)
    ok("khách yêu cầu sửa" in kp.inner_text(f'#jobList a[href="#jobs/{JID}"]').lower(), "KTV's list: the customer asked for changes")
    kp.goto(B + "/admin#jobs/" + JID); kp.wait_for_selector("#pvCreate", timeout=15000); kp.wait_for_timeout(500)
    kp.set_input_files("#pvFile", F["html"]); kp.fill("#pvLabel", "Crowns v2"); kp.click("#pvCreate"); kp.wait_for_function("document.querySelectorAll('#p-case .pv').length >= 2", timeout=20000)
    cp.wait_for_selector("#approve", timeout=20000); cp.click("#approve"); cp.wait_for_timeout(150); cp.click("#approve"); cp.wait_for_function("document.querySelector('.pt-band .st').textContent.includes('Approved')", timeout=15000)
    kp.wait_for_function("document.querySelector('#outDeliver') && document.querySelector('#outDeliver').checked", timeout=20000)
    kp.set_input_files("#outFiles", F["stl"]); kp.wait_for_timeout(300); kp.click("#outBtn"); kp.wait_for_function("document.querySelector('#bandRight .st').textContent.includes('Đã giao')", timeout=20000)
    ok(True, "the KTV sends the final file: delivered"); shot(kp, "ktv-2-delivered")
    cp.wait_for_function("document.querySelector('.pt-band .st').textContent.includes('Delivered')", timeout=20000); cp.wait_for_timeout(300)
    ok([x.strip() for x in cp.eval_on_selector_all(".pt-log b", "e => e.map((x) => x.textContent)")][-1] == "Delivered" and cp.query_selector(".files .out a.iconbtn") is not None, "customer: delivered, the file is there")
    shot(cp, "cust-3-delivered")
    cp.goto(B + "/portal#/"); cp.wait_for_selector(".pt-list a"); cp.wait_for_timeout(400); shot(cp, "cust-list")

    # ---------- an order entered by hand: the same page for the customer
    o0 = key("/api/orders/" + str(job["orderId"]))["order"]
    o = key("/api/orders", {"customer_id": o0["customer_id"], "patient": "Hand Case", "service": "Surgical guides", "designer": KTV})["order"]
    n = key(f"/api/orders/{o['id']}/notes", {"vi": "Cần file CBCT", "en": "Please send the CBCT", "kind": "ask"})["notes"][0]
    cp.goto(B + f"/portal#/order/{o['id']}"); cp.wait_for_selector("#oMine", timeout=15000); cp.wait_for_timeout(300)
    cp.fill(f"#rp{n['id']}", "Here it is"); cp.set_input_files("#addFiles", F["ply"]); cp.wait_for_timeout(300); cp.click("#addBtn"); cp.wait_for_selector("#oMine .files li", timeout=20000); cp.wait_for_timeout(300)
    ok(cp.input_value(f"#rp{n['id']}") == "Here it is", "adding a file keeps the answer that is being written")
    cp.click(f"#rf{n['id']} [type=submit]"); cp.wait_for_selector("#caseNotes .mine", timeout=15000); ok("Here it is" in T(cp, "#caseNotes"), "order page: file added, note answered")
    kp.goto(B + f"/admin#orders/{o['id']}"); kp.wait_for_selector("#oNotes .cn-cust", timeout=15000); kp.wait_for_timeout(500)
    ok(kp.query_selector("#oaAuto") is None and "Rosalind" not in T(kp, "body"), "KTV's order page: no assigning, no name")
    lid = rq.post("/api/upload", headers={"X-Upload-Key": PW, "X-D8": "1", "Content-Type": "text/html"}, data=open(F["html"], "rb").read()).json()["id"]
    key(f"/api/orders/{o['id']}/previews", {"linkId": lid})
    cp.wait_for_selector("#approve", timeout=30000); ok(True, "the open order page of the customer follows by itself: a 3D design to approve"); shot(cp, "cust-4-order")
    kp.reload(); kp.wait_for_selector("#oNotes .cn-cust", timeout=15000); kp.wait_for_timeout(600); shot(kp, "ktv-3-order")

    # ---------- the owner: settings
    ap = page(admin=True); ap.goto(B + "/admin#settings"); ap.wait_for_selector("#routeCard", timeout=15000); ap.wait_for_timeout(400)
    ok(ap.is_checked("#setRoute") and not ap.is_checked("#setReview") and SECRET[0] in T(ap, "#routeCard"), "settings: automatic assigning on, note release off, the KTV listed")
    row = f'[data-tech="{KTV}"]'; ap.click(row + " summary"); ap.uncheck(row + ' [value="Surgical guides"]'); ap.fill(row + " [data-max]", "7"); shot(ap, "owner-settings"); ap.click("#routeSave"); ap.wait_for_timeout(1200)
    r = key("/api/settings")["settings"]["routing"][KTV]
    ok(r["max"] == 7 and "Surgical guides" not in r["services"] and len(r["services"]) > 5 and not r["off"], "settings: services and limit of a KTV saved")
    ok("đang dùng" in T(ap, "#storeCard") and ap.input_value("#cleanSel") == "0", "settings: storage used, cleaning off")
    ap.select_option("#cleanSel", "90"); ap.click("#cleanSave"); ap.wait_for_timeout(400)
    ok(key("/api/settings")["settings"]["cleanDays"] == 0, "cleaning is not switched on without the tick")
    ap.check("#cleanOk"); ap.click("#cleanSave"); ap.wait_for_timeout(1200)
    ok(key("/api/settings")["settings"]["cleanDays"] == 90, "cleaning after 90 days switched on")
    pv = page(start="/privacy"); ok("90 days after the case is delivered" in " ".join(T(pv, "main").split()), "the privacy policy says so")
    key("/api/settings", {"cleanDays": 0, "routing": {}}); pv.reload(); ok("90 days after the case" not in " ".join(T(pv, "main").split()), "…and no longer says so when it is off")
    ap.click("label.switch:has(#setReview)"); ap.wait_for_timeout(600); ok(key("/api/settings")["settings"]["noteReview"] is True, "notes wait for the owner")
    kp.fill("#oNotes textarea", "Đã nhận file CBCT"); kp.click("#oNotes [type=submit]"); kp.wait_for_selector("#oNotes .cn-en:not([hidden])"); kp.wait_for_timeout(300); kp.fill("#oNotes .cn-en textarea", "CBCT received"); kp.click("#oNotes [type=submit]"); kp.wait_for_timeout(900)
    ap.goto(B + "/admin#orders?flag=pending"); ap.wait_for_selector(".o-flag", timeout=15000); ap.wait_for_timeout(600)
    ok(o["code"] in T(ap, "#oList") and "Note chờ duyệt" in T(ap, "#oSum"), "owner: the list of orders with a note to release")
    ap.goto(B + f"/admin#orders/{o['id']}"); ap.wait_for_selector("#oNotes [data-rel]", timeout=15000); shot(ap, "owner-order"); ap.click("#oNotes [data-rel]"); ap.wait_for_timeout(900)
    ok(ap.query_selector("#oNotes [data-rel]") is None, "owner releases it"); key("/api/settings", {"noteReview": False})
    cp.wait_for_function("document.querySelector('#caseNotes').textContent.includes('CBCT received')", timeout=30000); ok(True, "then the customer has it")

    # ---------- phone
    mp = page(EM, "Rosalind Pemberton", "/portal", {"width": 390, "height": 844}, True)
    for h, sel, nm in [("#/case/" + JID, ".pt-log", "case"), (f"#/order/{o['id']}", "#approve", "order")]:
        mp.goto(B + "/portal" + h); mp.wait_for_selector(sel, timeout=15000); mp.wait_for_timeout(400); ok(mp.evaluate(FITS), f"phone, {nm}: fits the screen"); shot(mp, f"phone-cust-{nm}")
    ma = page(vp={"width": 390, "height": 844}, mobile=True, admin=True)
    for h, sel, nm in [("#settings", "#routeCard", "settings"), ("#jobs/" + JID, "#jobNotes .cn-list", "job")]:
        ma.goto(B + "/admin" + h); ma.wait_for_selector(sel, timeout=15000); ma.wait_for_timeout(500); ok(ma.evaluate(FITS), f"phone, workspace {nm}: fits the screen"); shot(ma, f"phone-owner-{nm}")
    b.close()
errs = [e for e in errors if "favicon" not in e]
ok(not errs, "no page errors " + str(errs[:3]))
print(f"{len(FAILS)} FAILED" if FAILS else "ALL PASSED"); sys.exit(1 if FAILS else 0)
