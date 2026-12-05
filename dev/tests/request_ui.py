"""The "Request" form on every public page (owner's request 2026-12-05): the header button (desktop), the phone menu button and
the footer link open one dialog on the home, About, legal and portal pages (never in the workspace); a request goes through the
contact-form checks into the workspace inbox with its type, page and WhatsApp number, tagged in Vietnamese for the owner;
details are optional for a price list or a trial and needed for a quote; ?request=<type> opens it preset; Vietnamese texts;
a signed-in customer's details are filled in; a bot that fills the hidden field is dropped quietly; with Turnstile (TS=1) the
dialog renders its own check and sends its answer. Screenshots (light or dark: second argument, plus phone) go to the folder
given as the first argument."""
import sys, os, time, json
from playwright.sync_api import sync_playwright
B = os.environ.get("D8_BASE", "http://localhost:8788")
OUT = sys.argv[1] if len(sys.argv) > 1 else "shots-request"
THEME = sys.argv[2] if len(sys.argv) > 2 else "light"
os.makedirs(OUT, exist_ok=True)
FAILS, errors = [], []
def ok(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: FAILS.append(m)
def block(route):
    u = route.request.url
    if "fonts.g" in u or "accounts.google" in u or "cdnjs" in u or "challenges.cloudflare" in u: return route.abort()
    return route.continue_()
SIGNIN = """async ([email,name]) => { const tok = await (await fetch('/__test/idtoken?email='+encodeURIComponent(email)+'&name='+encodeURIComponent(name))).text();
  const r = await fetch('/api/auth/google', {method:'POST', headers:{'Content-Type':'application/json','X-D8':'1'}, body: JSON.stringify({credential: tok})}); return r.status; }"""
# stands in for Cloudflare's script (no network in tests): records the options, answers "ok-token"
STUB = """window.turnstile = { render(el, o) { window.__ts = o; el.innerHTML = '<div class="ts-stub" style="height:65px;width:300px;border:1px solid #8888;border-radius:6px"></div>'; return 7; },
  getResponse(id) { return id === 7 ? 'ok-token' : ''; }, reset() {} };"""
stamp = str(int(time.time()))[-6:]
ipn = [int(time.time()) % 200]
def next_ip():
    ipn[0] += 1
    return "203.0.113." + str(ipn[0] % 250 + 1)
OPEN = "() => !!document.querySelector('#rqDlg') && document.querySelector('#rqDlg').open"
with sync_playwright() as p:
    b = p.chromium.launch()
    rq = p.request.new_context(base_url=B)
    H = {"Content-Type": "application/json", "X-D8": "1"}
    tok = rq.get("/__test/idtoken?email=d.eightdesigncenter%40gmail.com&name=D.EIGHT").text()
    rq.post("/api/auth/google", data=json.dumps({"credential": tok}), headers=H)
    TS = "turnstile" in rq.get("/api/config").json()
    inbox = lambda: rq.get("/api/messages", headers=H).json().get("items", [])
    def ctx(vp=None, mobile=False, lang=None):
        c = b.new_context(viewport=vp or {"width": 1366, "height": 900}, is_mobile=mobile, has_touch=mobile, reduced_motion="reduce",
                          extra_http_headers={"CF-Connecting-IP": next_ip()})
        c.route("**/*", block)
        c.add_init_script(STUB)
        c.add_init_script(f"try{{localStorage.setItem('d8-theme','{THEME}')}}catch(e){{}}")
        if lang: c.add_init_script(f"try{{localStorage.setItem('d8-lang','{lang}')}}catch(e){{}}")
        pg = c.new_page()
        pg.on("pageerror", lambda e: errors.append("PAGEERROR " + str(e)))
        pg.on("console", lambda m: errors.append("console: " + m.text) if m.type == "error" and "ERR_FAILED" not in m.text and "400" not in m.text and "401" not in m.text else None)
        return c, pg
    def wait_open(pg, want=True, ms=3000):
        for _ in range(ms // 100):
            if pg.evaluate(OPEN) == want: return True
            pg.wait_for_timeout(100)
        return False
    def text(pg, sel): return pg.eval_on_selector(sel, "e => e.textContent.replace(/\\s+/g, ' ').trim()")
    def checked(pg): return pg.evaluate("() => (document.querySelector('#rqDlg input[name=rqType]:checked') || {}).value || ''")

    # ---------- every public page: the header button and the footer link open the form; never in the workspace
    c, pg = ctx()
    for path in ["/", "/about", "/privacy", "/terms", "/portal"]:
        pg.goto(B + path); pg.wait_for_timeout(600)
        btn = pg.locator(".sh-bar .sh-req")
        ok(btn.count() == 1 and btn.is_visible(), path + ": the header has a visible Request button")
        btn.click()
        ok(wait_open(pg), path + ": it opens the request form")
        ok(text(pg, "#rqTitle") == "Send a request" and pg.locator("#rqDlg .rq-type").count() == 4, path + ": title and the four kinds of request")
        pg.keyboard.press("Escape")
        ok(wait_open(pg, False), path + ": Escape closes it")
        foot = pg.locator("#d8-footer [data-request]")
        ok(foot.count() == 1, path + ": the footer has the request link")
        if path == "/terms":
            foot.click(); ok(wait_open(pg), "/terms: the footer link opens it too"); pg.keyboard.press("Escape"); wait_open(pg, False)
    pg.goto(B + "/admin"); pg.wait_for_timeout(600)
    ok(pg.locator("[data-request]").count() == 0 and pg.locator(".sh-req").count() == 0, "workspace: no Request button")

    # ---------- the homepage "Request the full price list" opens it with the price list chosen
    pg.goto(B + "/"); pg.wait_for_timeout(600)
    pg.evaluate("document.querySelector('.lineup-foot').scrollIntoView({block: 'center'})"); pg.wait_for_timeout(200)
    pg.click(".lineup-foot [data-request]")
    ok(wait_open(pg) and checked(pg) == "price", "homepage 'Request the full price list': the form opens with Price list chosen")
    pg.keyboard.press("Escape"); wait_open(pg, False)

    # ---------- ?request=<type> opens it preset, and the address is cleaned
    pg.goto(B + "/terms?request=trial"); pg.wait_for_timeout(700)
    ok(wait_open(pg) and checked(pg) == "trial", "?request=trial opens the form with Free trial chosen")
    ok("request=" not in pg.url, "the address no longer carries ?request (" + pg.url + ")")
    pg.keyboard.press("Escape"); wait_open(pg, False)

    # ---------- checks in the form
    pg.goto(B + "/about"); pg.wait_for_timeout(600)
    pg.click(".sh-bar .sh-req"); wait_open(pg)
    pg.fill("#rqName", "Dr Check " + stamp); pg.fill("#rqEmail", "dr.check@clinic.example")
    pg.click("#rqDlg .rq-send"); pg.wait_for_timeout(200)
    ok("what you need" in text(pg, ".rq-err"), "no kind chosen: asks what you need")
    pg.click("#rqDlg .rq-type:has(input[value=quote])"); pg.wait_for_timeout(100)
    ok(pg.eval_on_selector("#rqMsg", "e => e.placeholder").startswith("Case type") and pg.eval_on_selector(".rq-msg-opt", "e => e.hidden"), "a quote: details are needed (no 'optional'), the hint asks for the case")
    pg.click("#rqDlg .rq-send"); pg.wait_for_timeout(200)
    ok("a few words about the case" in text(pg, ".rq-err"), "a quote without details: asks for a few words")
    pg.fill("#rqWa", "call me"); pg.click("#rqDlg .rq-type:has(input[value=price])"); pg.click("#rqDlg .rq-send"); pg.wait_for_timeout(200)
    ok("WhatsApp" in text(pg, ".rq-err"), "a WhatsApp number that is not one: refused in the form")
    pg.keyboard.press("Escape"); wait_open(pg, False)
    # the server checks the same
    tk = rq.get("/api/contact/token").json()["token"]; time.sleep(3.1)
    base = {"kind": "request", "name": "Dr Api " + stamp, "email": "dr.api@clinic.example", "token": tk, "lang": "en", "page": "/about", **({"turnstile": "ok-token"} if TS else {})}
    post = lambda body: rq.post("/api/contact", data=json.dumps(body), headers={"Content-Type": "application/json", "CF-Connecting-IP": next_ip()})
    r = post({**base, "service": "Crown & bridge"})
    ok(r.status == 400 and "choose what you need" in r.json().get("error", ""), "server: an unknown kind of request is refused (" + str(r.status) + ")")
    r = post({**base, "service": "Quote for a case", "message": "hi"})
    ok(r.status == 400 and "few words" in r.json().get("error", ""), "server: a quote needs a few words (" + str(r.status) + ")")
    r = post({**base, "service": "Price list", "phone": "<b>x</b>"})
    ok(r.status == 400 and "WhatsApp" in r.json().get("error", ""), "server: a bad WhatsApp number is refused (" + str(r.status) + ")")
    r = post({**base, "service": "Free trial case", "page": "javascript:alert(1)", "name": "Dr Odd Page " + stamp})
    m = next((x for x in inbox() if x["name"] == "Dr Odd Page " + stamp), None)
    ok(r.status == 201 and m and m.get("page") == "" and "gửi từ trang web" in m["message"], "server: a page that is not a path is not kept (" + str(r.status) + ")")
    c.close()

    # ---------- a request from the About page reaches the inbox
    c, pg = ctx()
    pg.goto(B + "/about"); pg.wait_for_timeout(600)
    pg.click(".sh-bar .sh-req"); wait_open(pg)
    name = "Dr Request " + stamp
    pg.click("#rqDlg .rq-type:has(input[value=price])")
    pg.fill("#rqName", name); pg.fill("#rqEmail", "dr.request@clinic.example"); pg.fill("#rqOrg", "Smile Lab " + stamp); pg.fill("#rqWa", "+1 (720) 555-0142")
    if TS:
        pg.wait_for_timeout(300)
        ok(not pg.eval_on_selector(".rq-ts", "e => e.hidden") and pg.evaluate("window.__ts && window.__ts.action") == "request", "Turnstile on: the form renders its own check (action request)")
    pg.locator("#rqDlg").screenshot(path=f"{OUT}/request-form.png")
    t0 = time.time()
    pg.click("#rqDlg .rq-send")
    pg.wait_for_selector("#rqDlg .rq-done:not([hidden])", timeout=12000)
    ok(text(pg, "#rqDlg .rq-done .rq-h") == "Request sent" and "dr.request@clinic.example" in text(pg, ".rq-thanks"), "sent: thanks with the email we reply to (%.1f s, waits for the anti-bot minimum)" % (time.time() - t0))
    pg.locator("#rqDlg").screenshot(path=f"{OUT}/request-sent.png")
    m = next((x for x in inbox() if x["name"] == name), None)
    ok(m is not None, "the request is in the workspace inbox")
    if m:
        ok(m.get("kind") == "request" and m.get("service") == "Price list" and m.get("page") == "/about" and m.get("phone") == "+1 (720) 555-0142" and m.get("practice") == "Smile Lab " + stamp,
           "stored with its kind, page, WhatsApp and lab: " + json.dumps({k: m.get(k) for k in ("kind", "service", "page", "phone")}))
        ok(m["message"].startswith("[Yêu cầu: Bảng giá · gửi từ Giới thiệu]\nWhatsApp: +1 (720) 555-0142\n(Khách không ghi thêm.)"), "the message starts with the owner's Vietnamese tag: " + m["message"][:80].replace("\n", " | "))
    # opened again: a fresh request, the details kept
    pg.click("#rqDlg .rq-close"); wait_open(pg, False)
    pg.click(".sh-bar .sh-req"); wait_open(pg)
    ok(pg.eval_on_selector("#rqDlg form", "e => !e.hidden") and checked(pg) == "" and pg.input_value("#rqName") == name, "opened again: a new request, name kept, nothing chosen")
    # a bot filling the hidden field: looks sent, not stored
    bot = "Bot Request " + stamp
    pg.click("#rqDlg .rq-type:has(input[value=trial])"); pg.fill("#rqName", bot)
    pg.evaluate("document.getElementById('rqWebsite').value = 'http://spam.example'")
    pg.click("#rqDlg .rq-send")
    pg.wait_for_selector("#rqDlg .rq-done:not([hidden])", timeout=12000)
    ok(not any(x["name"] == bot for x in inbox()), "a bot that fills the hidden field: looks sent, nothing stored")
    c.close()

    # ---------- phone: the menu has the button, the menu closes and the form fits
    c, pg = ctx({"width": 390, "height": 844}, mobile=True)
    pg.goto(B + "/about"); pg.wait_for_timeout(600)
    ok(not pg.locator(".sh-bar .sh-req").is_visible(), "phone: no Request button in the crowded bar")
    pg.click(".sh-burger"); pg.wait_for_timeout(350)
    ok(pg.locator(".sh-req-d").is_visible(), "phone: the menu has 'Send a request'")
    pg.click(".sh-req-d"); wait_open(pg); pg.wait_for_timeout(350)
    ok(pg.evaluate("document.querySelector('.sh-burger').getAttribute('aria-expanded')") == "false", "phone: the menu closes behind the form")
    box = pg.eval_on_selector("#rqDlg", "e => { const r = e.getBoundingClientRect(); return [r.left, r.right, e.scrollWidth <= e.clientWidth + 1]; }")
    ok(box[0] >= 0 and box[1] <= 390 and box[2], "phone: the form fits the screen, no sideways scroll " + str(box))
    pg.screenshot(path=f"{OUT}/request-phone.png")
    c.close()

    # ---------- Vietnamese
    c, pg = ctx(lang="vi")
    pg.goto(B + "/"); pg.wait_for_timeout(600)
    ok(text(pg, ".sh-bar .sh-req") == "Gửi yêu cầu", "VI: the header button says Gửi yêu cầu")
    pg.click(".sh-bar .sh-req"); wait_open(pg)
    ok(text(pg, "#rqTitle") == "Gửi yêu cầu" and "Bảng giá" in text(pg, "#rqDlg .rq-types"), "VI: the form is in Vietnamese")
    pg.locator("#rqDlg").screenshot(path=f"{OUT}/request-form-vi.png")
    c.close()

    # ---------- a signed-in customer: name, email, lab and WhatsApp filled in from the account
    c, pg = ctx()
    pg.goto(B + "/portal"); cust = "dr.portal" + stamp + "@clinic.example"
    pg.evaluate(SIGNIN, [cust, "Dr Portal " + stamp])
    pg.evaluate("""() => fetch('/api/my/profile', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-D8': '1'}, body: JSON.stringify({practice: 'Portal Dental', country: 'US', phone: '+1 303 555 0100'})}).then(r => r.status)""")
    pg.reload(); pg.wait_for_timeout(1200)
    pg.click(".sh-bar .sh-req"); wait_open(pg); pg.wait_for_timeout(600)
    ok(pg.input_value("#rqName") == "Dr Portal " + stamp and pg.input_value("#rqEmail") == cust, "signed-in customer: name and email filled in")
    ok(pg.input_value("#rqOrg") == "Portal Dental" and pg.input_value("#rqWa") == "+1 303 555 0100", "signed-in customer: lab and WhatsApp from the profile")
    c.close()

    # ---------- the owner's inbox: tagged, in Vietnamese, with a WhatsApp button
    c, pg = ctx()
    pg.goto(B + "/admin"); pg.evaluate(SIGNIN, ["d.eightdesigncenter@gmail.com", "D.EIGHT"]); pg.reload(); pg.wait_for_timeout(1000)
    pg.goto(B + "/admin#messages"); pg.wait_for_timeout(1200)
    card = pg.locator("#msgList li.msg", has_text=name).first
    ok(card.count() == 1, "inbox: the request is listed")
    if card.count():
        ok("Yêu cầu" in card.locator(".chip.req").text_content() and card.locator(".chip", has_text="Bảng giá").count() == 1, "inbox: tagged 'Yêu cầu' with the kind in Vietnamese")
        wa = card.locator('[data-act="wa"]')
        ok(wa.count() == 1 and wa.get_attribute("href") == "https://wa.me/17205550142", "inbox: a WhatsApp button to the number given")
        card.evaluate("e => e.scrollIntoView({block: 'center'})"); pg.wait_for_timeout(150)
        card.screenshot(path=f"{OUT}/inbox-request.png")
    c.close()

    errs = [e for e in errors if "favicon" not in e]
    ok(not errs, "no page errors" + (": " + " | ".join(errs[:4]) if errs else ""))
    b.close()
print("FAILED: " + str(len(FAILS)) if FAILS else "ALL PASSED")
sys.exit(1 if FAILS else 0)
