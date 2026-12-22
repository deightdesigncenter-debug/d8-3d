"""Text a customer or a visitor types is shown as text, never run as code (security review 2026-12-12, before taking customers
through the site). A customer fills every field they can (profile, a portal case, an answer to a note, a change request) and a visitor sends the
contact and request forms with markup that would run script if it were put into a page as HTML; then the owner opens every
workspace page that shows that text, the customer opens their portal, and nothing may have run: window.__xss stays unset and
no injected element exists in the page."""
import sys, os, time, json
from playwright.sync_api import sync_playwright
B = os.environ.get("D8_BASE", "http://localhost:8788")
OUT = sys.argv[1] if len(sys.argv) > 1 else "shots-xss"
os.makedirs(OUT, exist_ok=True)
FAILS = []
def ok(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: FAILS.append(m)
def block(route):
    u = route.request.url
    if "fonts.g" in u or "accounts.google" in u or "cdnjs" in u or "challenges.cloudflare" in u: return route.abort()
    return route.continue_()
SIGNIN = """async ([email,name]) => { const tok = await (await fetch('/__test/idtoken?email='+encodeURIComponent(email)+'&name='+encodeURIComponent(name))).text();
  const r = await fetch('/api/auth/google', {method:'POST', headers:{'Content-Type':'application/json','X-D8':'1'}, body: JSON.stringify({credential: tok})}); return r.status; }"""
stamp = str(int(time.time()))[-6:]
# each one runs script if it ever reaches innerHTML / an attribute unescaped
X = lambda tag: f'{tag}<img src=x data-xss=1 onerror="window.__xss=(window.__xss||[]).concat(\'{tag}\')">"\'><svg data-xss=1 onload="window.__xss=1">'
PROBE = "() => ({ ran: window.__xss || null, nodes: document.querySelectorAll('[data-xss]').length })"
with sync_playwright() as p:
    b = p.chromium.launch()
    def ctx():
        c = b.new_context(viewport={"width": 1366, "height": 900}, reduced_motion="reduce", extra_http_headers={"CF-Connecting-IP": "198.51.100." + str(int(time.time()) % 200 + 1)})
        c.route("**/*", block)
        pg = c.new_page()
        pg.on("dialog", lambda d: (FAILS.append("a dialog opened: " + d.message), d.dismiss()))
        return c, pg
    # ---------- the customer types markup everywhere they can
    cc, cp = ctx()
    cust = "xss" + stamp + "@clinic.example"
    cp.goto(B + "/portal"); cp.evaluate(SIGNIN, [cust, "Dr " + X("name")])
    api = lambda path, body=None, method="POST": cp.evaluate("""async ([path, body, method]) => { const r = await fetch(path, {method, headers: {'Content-Type': 'application/json', 'X-D8': '1'}, body: body ? JSON.stringify(body) : undefined});
      let d = {}; try { d = await r.json(); } catch (e) {} return {status: r.status, data: d}; }""", [path, body, method])
    r = api("/api/my/profile", {"practice": X("practice"), "country": X("country"), "phone": "+1 303 555 0199"})
    ok(r["status"] == 200, "profile saved with markup in the lab and country (" + str(r["status"]) + ")")
    r = api("/api/my/jobs", {"title": X("title"), "service": "Crown & bridge", "teeth": "11 " + X("teeth"), "numbering": "FDI", "material": X("material"), "shade": X("shade"),
                             "notes": X("notes"), "links": [], "rx": {}})
    ok(r["status"] in (200, 201) and r["data"].get("job"), "a case with markup in every text field (" + str(r["status"]) + ")")
    jid = (r["data"].get("job") or {}).get("id", "")
    # their answer to a note, and a change request at the 3D review
    rq = p.request.new_context(base_url=B); H = {"X-Upload-Key": os.environ.get("D8_PASSWORD", "mat-khau-thu"), "X-D8": "1", "Content-Type": "application/json"}
    joid = rq.get("/api/jobs/" + jid, headers=H).json()["job"]["orderId"]
    nid = rq.post(f"/api/orders/{joid}/notes", headers=H, data=json.dumps({"vi": "Cần xác nhận màu", "en": "Please confirm the shade", "kind": "ask"})).json()["notes"][0]["id"]
    r = api(f"/api/jobs/{jid}/notes/{nid}/reply", {"text": X("answer")})
    ok(r["status"] == 200, "an answer to a note with markup (" + str(r["status"]) + ")")
    lid = rq.post("/api/upload", headers={**H, "Content-Type": "text/html"}, data="<!doctype html><html><body>x</body></html>").json()["id"]
    rq.post(f"/api/jobs/{jid}/previews", headers=H, data=json.dumps({"linkId": lid, "trust": True}))
    r = api(f"/api/jobs/{jid}/changes", {"text": X("change")})
    ok(r["status"] == 200, "a change request with markup (" + str(r["status"]) + ")")
    # ---------- a visitor: the contact form and the request form
    tok = cp.evaluate("async () => (await (await fetch('/api/contact/token')).json()).token")
    cp.wait_for_timeout(3200)
    for body in [{"name": X("cname"), "email": "v" + stamp + "@clinic.example", "practice": X("cpractice"), "country": X("ccountry"), "service": X("cservice"), "message": "Hello " + X("cmessage")},
                 {"kind": "request", "service": "Something else", "name": X("rname"), "email": "r" + stamp + "@clinic.example", "practice": X("rpractice"), "message": "Need " + X("rmessage"), "page": "/about"}]:
        r = api("/api/contact", {**body, "token": tok, "lang": "en"})
        ok(r["status"] == 201, "contact / request with markup is accepted as text (" + str(r["status"]) + ")")

    # ---------- the owner opens every page that shows it
    oc, op = ctx()
    op.goto(B + "/admin"); op.evaluate(SIGNIN, ["d.eightdesigncenter@gmail.com", "D.EIGHT"]); op.reload(); op.wait_for_timeout(1200)
    job = op.evaluate("async (id) => (await (await fetch('/api/jobs/' + id)).json()).job", jid)
    oid = job.get("orderId") or 0
    order = op.evaluate("async (id) => id ? (await (await fetch('/api/orders/' + id)).json()).order : null", oid) if oid else None
    cid = (order or {}).get("customer_id", 0)
    hashes = ["", "#jobs", "#jobs/" + jid, "#orders", "#customers", "#messages", "#team", "#reports"] + (["#orders/" + str(oid)] if oid else []) + (["#cust/" + str(cid)] if cid else [])
    hashes.append("#customers/" + cust)
    for h in hashes:
        op.goto(B + "/admin" + h); op.wait_for_timeout(1300)
        st = op.evaluate(PROBE)
        ok(not st["ran"] and st["nodes"] == 0, "workspace " + (h or "#home") + ": shown as text " + json.dumps(st))
    op.goto(B + "/admin#jobs/" + jid); op.wait_for_timeout(1300)
    op.screenshot(path=f"{OUT}/case-with-markup.png")
    if cid:
        op.goto(B + f"/portal?as={cid}"); op.wait_for_timeout(1500)
        st = op.evaluate(PROBE)
        ok(not st["ran"] and st["nodes"] == 0, "view as customer: shown as text " + json.dumps(st))
    # ---------- the customer's own portal
    for h in ["#/", "#/case/" + jid] + (["#/order/" + str(oid)] if oid else []):
        cp.goto(B + "/portal" + h); cp.wait_for_timeout(1400)
        st = cp.evaluate(PROBE)
        ok(not st["ran"] and st["nodes"] == 0, "portal " + h + ": shown as text " + json.dumps(st))
    b.close()
print("FAILED: " + str(len(FAILS)) if FAILS else "ALL PASSED")
sys.exit(1 if FAILS else 0)
