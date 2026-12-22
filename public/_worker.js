// D.EIGHT DESIGN CENTER — 3D preview links
// Cloudflare Pages "advanced mode" worker (single file, no build step).
//
// Bindings required (Pages project > Settings):
//   CASES            KV namespace that stores the uploaded exocad HTML files
//   UPLOAD_PASSWORD  Secret; password for the /admin page
//
// Routes:
//   /            landing page (static)
//   /admin       upload & manage page (static, password protected API)
//   /stl         exocad HTML -> STL converter (static; runs fully in the browser)
//   /v/<id>      viewer page sent to the doctor (branded header + 3D view)
//   /raw/<id>    the exocad HTML itself (sandboxed, opened inside /v/<id>)
//   /portal      customer portal (Sign in with Google): send cases, files, approvals, messages
//   /api/*       JSON API (admin: password or admin Google account; customers: Google session cookie)

const ID_RE = /^[A-Za-z0-9]{12}$/;
const ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"; // no 0/O/1/l/I
const MAX_BYTES = 25 * 1024 * 1024; // Workers KV value limit (25 MiB)
const QUOTA_BYTES = 1024 * 1024 * 1024; // KV free plan storage (1 GB)
const ALLOWED_DAYS = [7, 14, 30];
const DEFAULT_DAYS = 30;
const DAY_MS = 86400000;
const ASSET_VERSION = "2026-12-22.2"; // bump with brand.css changes
const MSG_DAILY_CAP = 30;      // contact messages stored per day (protects the 1,000 KV writes/day free quota)
const MSG_KEEP_DAYS = 180;     // contact messages are deleted automatically after this
const MSG_ID_RE = /^[0-9]{13}[A-Za-z0-9]{6}$/;

// Accounts (Sign in with Google) and customer jobs
const GOOGLE_CLIENT_ID = "647066906042-qvpp57jfba44799ooq2ajctomsffameu.apps.googleusercontent.com"; // public; env GOOGLE_CLIENT_ID overrides
const ADMIN_EMAILS = ["d.eightdesigncenter@gmail.com"]; // env ADMIN_EMAILS (comma separated) overrides
const SESSION_DAYS = 30;
const JOB_ID_RE = /^D8-[0-9]{6}-[A-Z2-9]{4}$/;
const FID_RE = /^[A-Za-z0-9]{10}$/;
const JOB_STATUSES = ["received", "needs_info", "in_design", "review", "approved", "delivered", "cancelled"];
const CHUNK_MAX = 20 * 1024 * 1024;                // bytes per stored file chunk (KV value limit is 25 MiB)
const FILE_MAX_PARTS = 15;                         // 300 MB per file after compression
const JOB_FILES_MAX = 300 * 1024 * 1024;           // stored bytes per job
const FILE_KEEP_DAYS = 60;                         // files in KV expire after this; files in R2 stay with the case
const TRIAL_CASES = 2;                             // a new customer's first cases are a free trial
const TRIAL_CREDIT_USD = 50;                       // ...worth up to this much in total
// "check": the customer paid (provider said so) or says they paid another way; D.EIGHT confirms it.
const PAY_STATES = ["", "trial", "due", "check", "paid"];
const JOB_STAGES = ["", "design", "qc", "fix", "ready", "done"]; // internal design workflow, never shown to customers
const AI_MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/meta/llama-3.1-8b-instruct-fp8"]; // chat translation, tried in order

// The site's addresses. Pages carry the Cloudflare address; it is swapped for the main domain (or the address in use) when served.
const PAGES_ORIGIN = "https://d8-3d.pages.dev";
const PREVIEW_HOST = /^[^.]+\.[^.]+\.pages\.dev$/; // <branch or deploy>.d8-3d.pages.dev
const PUBLIC_PAGES = new Set(["/", "/index.html", "/about", "/about.html", "/privacy", "/privacy.html", "/terms", "/terms.html"]);
// Every HTML page the site has. Any other address answers "not found": Pages would otherwise send the homepage back
// for it, so old addresses from the previous website (e.g. /gioithieu) would show the wrong page.
const SITE_PAGES = new Set([...PUBLIC_PAGES, "/admin", "/admin.html", "/portal", "/portal.html", "/stl", "/stl.html"]);
const isLocal = (h) => h === "localhost" || h === "127.0.0.1";
function siteOf(settings, url) {
  const main = settings.siteHost || "";
  const origin = !main ? url.origin : isLocal(main) ? `${url.protocol}//${main}${url.port ? ":" + url.port : ""}` : "https://" + main;
  return { main, here: !!main && url.hostname === main, origin, revOpen: settings.revOpen !== false, rev: settings.freeRevisions, clean: settings.cleanDays || 0 };
}
function robotsOpen(origin) {
  return ["# Search engines may read the homepage, the About page and the legal pages; the portal, the workspace and the tools stay private.",
    "User-agent: *", "Allow: /", "Disallow: /admin", "Disallow: /portal", "Disallow: /stl", "Disallow: /api/", "Disallow: /raw/", "", `Sitemap: ${origin}/sitemap.xml`, ""].join("\n");
}
function sitemap(origin) {
  const urls = ["/", "/about", "/privacy", "/terms"].map((p) => `  <url><loc>${escapeHtml(origin + p)}</loc></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
// Homepage, About and legal pages: the right address in canonical / share tags; open to search engines only at the main domain.
async function publicPage(res, site, env) {
  let html = await res.text();
  html = html.split(PAGES_ORIGIN).join(site.origin);
  // legal pages say how long files are kept: with the case in R2, 60 days in KV
  const keep = env && env.FILES ? "r2" : "kv";
  html = html.replace(/<!--store:(r2|kv)-->([\s\S]*?)<!--\/store:\1-->/g, (m, k, inner) => (k === keep ? inner : ""));
  // …or, when the owner switched the cleaning on, that scans are deleted some days after delivery
  html = html.replace(/<!--clean:(on|off)-->([\s\S]*?)<!--\/clean:\1-->/g, (m, k, inner) => (k === (site.clean ? "on" : "off") ? inner : ""))
    .replace(/(<span class="clean-n">)\d+(<\/span>)/g, "$1" + (site.clean || 90) + "$2");
  // revisions: "until you approve" (the page as written) or a fixed number. The fixed-number wording sits in comments
  // <!--rev:count ... /rev:count--> next to each <!--rev:open-->...<!--/rev:open--> block.
  html = site.revOpen
    ? html.replace(/<!--rev:count[\s\S]*?\/rev:count-->/g, "").replace(/<!--\/?rev:open-->/g, "")
    : html.replace(/<!--rev:open-->[\s\S]*?<!--\/rev:open-->/g, "").replace(/<!--rev:count\s?([\s\S]*?)\/rev:count-->/g, "$1")
      .replace(/(<span class="rev-n">)\d+(<\/span>)/g, "$1" + (Number.isInteger(site.rev) ? site.rev : 2) + "$2");
  if (site.here) html = html.replace(/<meta name="robots" content="noindex[^"]*">\n?/, "");
  const headers = new Headers(res.headers);
  headers.delete("Content-Length"); headers.delete("ETag");
  for (const [k, v] of Object.entries(PRIVATE_HEADERS)) if (!(site.here && k === "X-Robots-Tag")) headers.set(k, v);
  return new Response(html, { status: 200, headers });
}
const THUMB_MAX = 64 * 1024; // a 3D file's picture in the team chat (JPEG)
const PRIVATE_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  // Google sign-in needs the page origin; cross-site requests get the origin only, never the path.
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  // no other site may show these pages inside a frame (a hidden workspace or portal under a fake page: "clickjacking")
  "X-Frame-Options": "SAMEORIGIN",
  // browsers keep to https for this site for a year (ignored on plain http, so the local emulator is not affected)
  "Strict-Transport-Security": "max-age=31536000",
};
// The page for an address the site does not have: 404, never indexed, never the homepage.
function notFoundPage() {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>Page not found | D.EIGHT DESIGN CENTER</title><style>html,body{margin:0;min-height:100%;background:#05316E;color:#fff;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}main{min-height:100vh;display:grid;place-content:center;gap:14px;padding:16px;text-align:center;box-sizing:border-box}h1{margin:0;font-size:clamp(28px,6vw,40px);font-weight:700}p{margin:0;line-height:1.5;opacity:.9}a{color:#fff;font-weight:600}</style></head><body><main><h1>Page not found</h1><p>This address is not part of D.EIGHT DESIGN CENTER.</p><p>Trang này không tồn tại.</p><p><a href="/">Back to the homepage · Về trang chủ</a></p></main></body></html>`;
  return new Response(html, { status: 404, headers: { ...PRIVATE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
// 3D links for doctors send no referrer at all, so the link code never leaves the page.
const LINK_HEADERS = { ...PRIVATE_HEADERS, "Referrer-Policy": "no-referrer" };

// The order book needs a D1 binding named DB. One bound under another name (an easy typo in the dashboard) is used too.
// Bindings are recognised by the methods their prototypes really have: service bindings (ASSETS) answer ANY property
// with an RPC stub, so reading v.prepare there would "find" a database that is not one.
function bindingMethods(v) {
  const names = new Set();
  try {
    for (let o = v; o && o !== Object.prototype && names.size < 400; o = Object.getPrototypeOf(o)) for (const n of Object.getOwnPropertyNames(o)) names.add(n);
  } catch {}
  return names;
}
function bindingKind(v) {
  if (!v || typeof v !== "object") return "";
  const m = bindingMethods(v), has = (...ns) => ns.every((n) => m.has(n));
  return has("prepare", "batch", "exec") ? "D1" : has("head", "put") ? "R2" : has("getWithMetadata", "list") ? "KV" : has("run") ? "AI" : has("fetch") ? "Service" : "";
}
function withDb(env) {
  if (!env || env.DB) return env;
  try {
    for (const [k, v] of Object.entries(env)) if (bindingKind(v) === "D1") return { ...env, DB: v, DB_NAME: k };
  } catch {}
  return env;
}
// Names and kinds of the bindings this deployment has (no values), shown on the settings page.
function bindingList(env) {
  const out = [];
  try {
    for (const [k, v] of Object.entries(env || {})) {
      if (k === "DB" && env.DB_NAME) continue;
      const kind = bindingKind(v);
      if (kind) out.push({ name: k, kind });
    }
  } catch {}
  return out;
}

export default {
  async fetch(request, env) {
    env = withDb(env);
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path.startsWith("/api/")) return await handleApi(request, env, url);

      // the main domain (set from Settings while the site is open at it): every other address of the site sends
      // pages and links there; branch previews (<branch>.d8-3d.pages.dev) stay as they are
      let site = null;
      if ((request.method === "GET" || request.method === "HEAD") && env.CASES) {
        site = siteOf(await loadSettings(env), url);
        if (site.main && !site.here && !PREVIEW_HOST.test(url.hostname)) {
          // way back in if the main domain ever stops working: <this address>/admin?stay=1 keeps this browser here for a day
          if (url.searchParams.has("stay")) {
            url.searchParams.delete("stay");
            return new Response(null, { status: 302, headers: { Location: path + url.search, "Cache-Control": "no-store", "Set-Cookie": `d8stay=1; Path=/; Max-Age=86400; SameSite=Lax${url.protocol === "https:" ? "; Secure" : ""}` } });
          }
          if (!/(?:^|;\s*)d8stay=1(?:;|$)/.test(request.headers.get("Cookie") || "")) return new Response(null, { status: 301, headers: { Location: site.origin + path + url.search, "Cache-Control": "no-store" } });
        }
        if (path === "/robots.txt" && site.here) return new Response(robotsOpen(site.origin), { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
        if (path === "/sitemap.xml") return new Response(sitemap(site.origin), { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
      }

      let m = path.match(/^\/v\/([^/]+)\/?$/);
      if (m) return await viewerPage(env, m[1], url);

      m = path.match(/^\/raw\/([^/]+)\/?$/);
      if (m) return await rawFile(env, m[1]);

      m = path.match(/^\/og\/([^/]+)\.jpg$/);
      if (m) return await ogImage(request, env, m[1]);

      const res = await env.ASSETS.fetch(request);
      if (res.status === 200 && /text\/html/i.test(res.headers.get("Content-Type") || "") && !SITE_PAGES.has(path)) return notFoundPage();
      if (site && PUBLIC_PAGES.has(path) && request.method === "GET" && res.status === 200) return publicPage(res, site, env);
      return withHeaders(res, PRIVATE_HEADERS);
    } catch (err) {
      console.error(err && err.stack ? err.stack : err);
      if (path.startsWith("/api/")) return json({ error: "Lỗi máy chủ: " + String(err && err.message ? err.message : err) }, 500);
      return new Response("Server error", { status: 500 });
    }
  },
};

/* ------------------------------------------------------------------ API */

async function handleApi(request, env, url) {
  if (!env.CASES) return json({ error: "Chưa gắn KV namespace với tên biến CASES trong Settings > Bindings của dự án Pages." }, 500);
  if (!env.UPLOAD_PASSWORD) return json({ error: "Chưa đặt mật khẩu UPLOAD_PASSWORD trong Settings > Variables and Secrets của dự án Pages." }, 500);

  const path = url.pathname;
  const method = request.method;

  // Reject cross-site requests that change data (cookie sessions must not be usable from other sites).
  if (method !== "GET" && method !== "HEAD") {
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return json({ error: "Cross-site request blocked." }, 403);
  }

  /* ---- public ---- */
  if (path === "/api/contact/token" && method === "GET") return contactToken(env);
  if (path === "/api/contact") {
    if (method !== "POST") return json({ error: "Method not allowed." }, 405);
    return submitContact(request, env);
  }
  if (path === "/api/assist" || path === "/api/assist/lead") { // the chat box on the About page
    if (method !== "POST") return json({ error: "Method not allowed." }, 405);
    return path === "/api/assist" ? assistChat(request, env) : assistLead(request, env);
  }
  if (path === "/api/config" && method === "GET") {
    return json({ googleClientId: conf(env).clientId, trialCases: TRIAL_CASES, trialCredit: TRIAL_CREDIT_USD, translate: !!env.AI, fileStore: activeStore(env),
      fileMB: caseMax(env) / 1048576, keepDays: env.FILES ? (await loadSettings(env)).cleanDays : 0,
      freeRevisions: (await loadSettings(env)).freeRevisions, revOpen: (await loadSettings(env)).revOpen !== false,
      proof: { cases: (await loadSettings(env)).proofCases || 0, quotes: (await loadSettings(env)).quotes || [] },
      ...(turnstileOn(env) ? { turnstile: env.TURNSTILE_SITE_KEY } : {}),
      db: !!env.DB },
      200, { "Cache-Control": "public, max-age=300" });
  }
  if (path === "/api/auth/google" && method === "POST") return googleSignIn(request, env, url);
  if (path === "/api/auth/logout" && method === "POST") return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie(url) });

  const session = await readSession(request, env);
  const staff = session ? await staffFor(env, session.email) : null;
  if (path === "/api/me" && method === "GET") {
    // a customer whose sign-in email is on a customer record is greeted by the name the owner gave that customer
    let greet = "";
    if (session && env.DB) {
      try {
        const r = await (await bookDb(env)).prepare("SELECT c.name AS name FROM customer_logins l JOIN customers c ON c.id = l.customer_id WHERE l.email = ?")
          .bind(String(session.email).toLowerCase()).first();
        greet = r && r.name ? String(r.name).slice(0, 100) : "";
      } catch {}
    }
    return json({ user: session ? { ...publicUser(session, staff), greet } : null });
  }

  // A request authenticated only by the session cookie must carry X-D8 (blocks form-based CSRF).
  const keyOk = await isAuthorized(request, env);
  if (!keyOk && session && method !== "GET" && request.headers.get("X-D8") !== "1") {
    return json({ error: "Missing request header." }, 403);
  }
  // The admin password (X-Upload-Key) acts as an owner with every permission.
  const isStaff = keyOk || !!staff;
  const can = (p) => keyOk || !!(staff && staff.perms.has(p));

  /* ---- signed-in customers (and admin) ---- */
  if (path === "/api/ai/rx" && method === "POST") {
    if (!session && !keyOk) return json({ error: "Please sign in." }, 401);
    if (parseInt(request.headers.get("Content-Length") || "0", 10) > 3 * 1024 * 1024) return json({ error: "The photo is too large." }, 413);
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const text = clip(b.text, 4000), image = typeof b.image === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(b.image) ? b.image : "";
    if (!text && !image) return json({ error: "Add a photo or some text first." }, 400);
    const schema = Object.entries(RX_FIELDS).map(([s, f]) => "- " + s + ": " + Object.entries(f).map(([k, o]) => o ? k + " (one of: " + o.join(" | ") + ")" : k + " (free text)").join(", ")).join("\n");
    const system = "You read dental lab prescriptions (Rx) for D.EIGHT, a remote dental CAD design team, and turn them into form fields. " +
      "Return ONLY a JSON object with these keys: service (one of: " + SERVICE_NAMES.join(" | ") + ", or \"\"), teeth (tooth numbers as written, e.g. \"11, 21\" or \"14-24\"), " +
      "numbering (\"FDI\" or \"UNS\" for Universal 1-32; guess from the numbers), material, shade, neededBy (YYYY-MM-DD or \"\"), " +
      "notes (the remaining design instructions in clear English, concise), rx (object with the extra fields for the chosen service; use the listed option values exactly). " +
      "Extra fields per service:\n" + schema + "\nUse \"\" for anything not stated. Do not invent values. Do not include any patient name, date of birth or other patient identifier anywhere.";
    const content = image ? [{ type: "text", text: text || "Read this prescription." }, { type: "image_url", image_url: { url: image } }] : text;
    let out;
    try { out = parseJsonLoose(await aiChat(env, [{ role: "system", content: system }, { role: "user", content }], { maxTokens: 1200, vision: !!image })); }
    catch (err) { return json({ error: err.message, code: err.code || "" }, err.status || 502); }
    if (!out) return json({ error: "Couldn't read that. Try a clearer photo or paste the text." }, 422);
    const service = SERVICE_NAMES.includes(out.service) ? out.service : "";
    const rx = {};
    for (const [k, opts] of Object.entries(RX_FIELDS[service] || {})) {
      const v = clip(out.rx && out.rx[k], 160);
      if (v && (!opts || opts.includes(v))) rx[k] = v;
    }
    return json({ fields: { service, teeth: clip(out.teeth, 120), numbering: out.numbering === "UNS" ? "UNS" : out.numbering === "FDI" ? "FDI" : "",
      material: clip(out.material, 120), shade: clip(out.shade, 40), neededBy: /^\d{4}-\d{2}-\d{2}$/.test(out.neededBy || "") ? out.neededBy : "",
      notes: clip(out.notes, 4000), rx } });
  }

  if (path === "/api/ai/check" && method === "POST") {
    if (!session && !keyOk) return json({ error: "Please sign in." }, 401);
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const text = ["Case reference: " + clip(b.title, 80), "Instructions: " + clip(b.notes, 3000), "File names: " + clip((Array.isArray(b.files) ? b.files : []).join(", "), 1000)].join("\n");
    const system = "You check a dental case before it is sent to a design team. Patient privacy: the case reference, instructions and file names must not contain a patient's name, " +
      "date of birth, phone number or other personal identifier. Doctor names, lab names, tooth numbers, materials and brand names are fine. " +
      "Return ONLY JSON: {\"patient\": true|false, \"found\": \"the identifying text, or empty\"}.";
    try {
      const out = parseJsonLoose(await aiChat(env, [{ role: "system", content: system }, { role: "user", content: text }], { maxTokens: 200 }));
      return json({ patient: !!(out && out.patient === true), found: clip(out && out.found, 120) });
    } catch (err) { return json({ error: err.message, code: err.code || "" }, err.status || 502); }
  }

  if (path === "/api/translate" && method === "POST") {
    if (!session && !keyOk) return json({ error: "Please sign in." }, 401);
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const text = clip(b.text, 2000);
    if (!text) return json({ error: "Empty text." }, 400);
    try { return json({ text: await translateText(env, text, b.to === "vi" ? "vi" : "en") }); }
    catch (err) { return json({ error: err.message, code: err.code || "" }, err.status || 502); }
  }

  if (path.startsWith("/api/my/") || path.startsWith("/api/jobs/")) {
    if (!session && !keyOk) return json({ error: "Please sign in." }, 401);
    const who = staffWho(session, staff, keyOk, can);
    if (path === "/api/my/orders" || path.startsWith("/api/my/orders/")) {
      try { return await myOrders(request, env, url, who); }
      catch (err) { if (err && err.status) return json({ error: err.message }, err.status); throw err; }
    }
    // "view as customer" (owner's request 2026-11-25): staff see the portal exactly as one customer record's accounts see it
    if (path.startsWith("/api/my/preview/")) {
      try { return await previewAs(request, env, url, who); }
      catch (err) { if (err && err.status) return json({ error: err.message }, err.status); throw err; }
    }
    try { return await handleJobs(request, env, url, who); }
    catch (err) { if (err && err.status) return json({ error: err.message }, err.status); throw err; }
  }

  /* ---- workspace (staff) ---- */
  if (!isStaff) {
    if (!session) await sleep(400); // slow down password guessing
    return json({ error: session ? "Tài khoản này chưa được cấp quyền vào khu làm việc." : "Sai mật khẩu." }, session ? 403 : 401);
  }
  const who = staffWho(session, staff, keyOk, can);
  const deny = () => json({ error: "Bạn không có quyền dùng mục này." }, 403);

  if (path === "/api/ping" && method === "GET") return json({ ok: true, perms: keyOk ? PERM_KEYS : [...staff.perms] }); // no KV use for the password
  if (path === "/api/staff" || path.startsWith("/api/staff/") || path === "/api/roles") return handleStaff(request, env, url, who);
  if (path.startsWith("/api/prices/")) return handlePrices(request, env, url, who);
  if (/^\/api\/(orders|customers|products|prices|pricelist|payments|techrates|tech|todo|reports|export|import|settings|book)(\/|$)/.test(path)) {
    try { return await handleBook(request, env, url, who); }
    catch (err) { if (err && err.status) return json({ error: err.message, code: err.code || "", ...(err.dupes ? { dupes: err.dupes } : {}), ...(err.id ? { id: err.id } : {}) }, err.status); throw err; }
  }
  // 3D links: each person sees and removes the links they made; links.all (admins) sees and removes every link
  const og = path.match(/^\/api\/cases\/([^/]+)\/og$/);
  if (og && method === "PUT") return can("links.manage") || can("cases.deliver") ? putOgImage(request, env, og[1], who) : deny();

  if (path === "/api/list" && method === "GET") return can("links.manage") || can("cases.deliver") ? listCases(env, who) : deny();
  if (path === "/api/upload" && method === "POST") return can("links.manage") || can("cases.deliver") ? uploadCase(request, env, url, who) : deny();

  const del = path.match(/^\/api\/cases\/([^/]+)$/);
  if (del && method === "DELETE") return can("links.manage") ? deleteCase(env, del[1], who) : deny();

  if (path === "/api/messages" && method === "GET") return can("messages.view") ? listMessages(env) : deny();
  // blocked contact messages kept 30 days for review ("not spam" puts one back in the inbox)
  if (path === "/api/messages/spam" && method === "GET") return can("messages.view") ? listSpam(env) : deny();
  const spamOne = path.match(/^\/api\/messages\/spam\/(\d+)(\/restore)?$/);
  if (spamOne && (method === "DELETE" || (method === "POST" && spamOne[2]))) return can("messages.view") ? spamAction(env, +spamOne[1], !!spamOne[2]) : deny();
  const delMsg = path.match(/^\/api\/messages\/([^/]+)$/);
  if (delMsg && method === "DELETE") return can("messages.view") ? deleteMessage(env, delMsg[1]) : deny();

  if (path === "/api/admin/jobs" && method === "GET") return listJobs(env, null, who);
  // accounts that signed in with Google: customers.view for the customer pages, staff.manage to grant workspace access
  if (path === "/api/admin/users" && method === "GET") return can("customers.view") || can("staff.manage") ? listUsers(env) : deny();

  return json({ error: "Không tìm thấy." }, 404);
}

async function isAuthorized(request, env) {
  const given = request.headers.get("X-Upload-Key") || "";
  if (!given) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(String(env.UPLOAD_PASSWORD))]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const allLinks = (who) => !!(who && (who.viaKey || who.can("links.all")));
async function linkOwnerOk(env, id, who) {
  if (allLinks(who)) return true;
  const meta = await env.CASES.get("meta:" + id, "json");
  return !meta || (!!meta.u && meta.u === who.email); // a link made a moment ago may not be readable yet: its id cannot be guessed
}
async function uploadCase(request, env, url, who) {
  const h = (k) => request.headers.get(k) || "";

  const daysRaw = parseInt(h("X-Expire-Days"), 10);
  const days = ALLOWED_DAYS.includes(daysRaw) ? daysRaw : DEFAULT_DAYS;

  let label = "";
  try { label = decodeURIComponent(h("X-Case-Label")); } catch { label = ""; }
  label = cleanLabel(label);
  const dec = (k, n) => { try { return cleanLabel(decodeURIComponent(h(k))).slice(0, n); } catch { return ""; } };
  const ogTitle = dec("X-OG-Title", 120), ogDesc = dec("X-OG-Desc", 200), orderId = Math.max(0, parseInt(h("X-Order-Id"), 10) || 0);

  const gzip = h("X-Content-Encoding") === "gzip";
  const originalSize = Math.max(0, parseInt(h("X-Original-Size"), 10) || 0);

  const body = await request.arrayBuffer();
  const size = body.byteLength;
  if (!size) return json({ error: "File rỗng." }, 400);
  if (size > MAX_BYTES) {
    return json({ error: `File quá lớn (${mb(size)} sau khi nén). Giới hạn lưu trữ là 25 MB mỗi file.` }, 413);
  }

  const head = new Uint8Array(body, 0, Math.min(size, 4096));
  if (gzip) {
    if (!(head[0] === 0x1f && head[1] === 0x8b)) return json({ error: "Dữ liệu nén không hợp lệ. Hãy thử tải lên lại." }, 400);
  } else {
    const text = new TextDecoder().decode(head);
    if (!/<html|<!doctype|<!--/i.test(text)) return json({ error: "File này không phải file HTML." }, 400);
  }

  const id = newId();
  const now = Date.now();
  const meta = {
    l: label,                       // case label shown to the doctor
    c: now,                         // created (ms)
    e: now + days * DAY_MS,         // expires (ms)
    s: size,                        // stored bytes
    o: originalSize || (gzip ? 0 : size), // original HTML bytes
    z: gzip ? 1 : 0,                // stored gzip-compressed
    ...(who && who.email ? { u: who.email } : {}), // who made it (only they and links.all see it in the list)
  };
  const expiration = Math.floor(meta.e / 1000);

  await env.CASES.put("case:" + id, body, { expiration, metadata: meta });
  // title and description for link previews (Messenger, Zalo, WhatsApp…) live in the value, the list uses the short metadata
  const full = { ...meta, ...(ogTitle ? { t: ogTitle } : {}), ...(ogDesc ? { d: ogDesc } : {}), ...(orderId ? { oid: orderId } : {}) };
  await env.CASES.put("meta:" + id, JSON.stringify(full), { expiration, metadata: { ...meta, ...(orderId ? { oid: orderId } : {}) } });

  return json({ id, url: `${url.origin}/v/${id}`, ...publicMeta(full) }, 201);
}

async function listCases(env, who) {
  const now = Date.now(), all = allLinks(who);
  const items = [];
  let usedBytes = 0;
  let cursor;
  do {
    const page = await env.CASES.list({ prefix: "meta:", cursor });
    for (const k of page.keys) {
      const meta = k.metadata;
      if (!meta || meta.e <= now) continue;
      usedBytes += meta.s || 0; // the storage quota is shared
      if (!all && (!meta.u || meta.u !== who.email)) continue;
      items.push({ id: k.name.slice(5), ...publicMeta(meta), ...(all && meta.u ? { by: meta.u } : {}) });
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  items.sort((a, b) => b.created - a.created);
  return json({ items, usedBytes, quotaBytes: QUOTA_BYTES, all });
}

async function deleteCase(env, id, who) {
  if (!ID_RE.test(id)) return json({ error: "Mã link không hợp lệ." }, 400);
  if (!(await linkOwnerOk(env, id, who))) return json({ error: "Bạn chỉ xóa được link do mình tạo." }, 403);
  await Promise.all([env.CASES.delete("case:" + id), env.CASES.delete("meta:" + id), env.CASES.delete("og:" + id)]);
  return json({ ok: true });
}

function publicMeta(meta) {
  return {
    label: meta.l || "",
    title: meta.t || "",
    desc: meta.d || "",
    orderId: meta.oid || 0,
    created: meta.c,
    expires: meta.e,
    storedSize: meta.s,
    originalSize: meta.o,
  };
}

/* ------------------------------------------------- Accounts (Google sign-in) */

function conf(env) {
  const admins = (env.ADMIN_EMAILS ? String(env.ADMIN_EMAILS).split(",") : ADMIN_EMAILS).map((e) => e.trim().toLowerCase()).filter(Boolean);
  return {
    clientId: env.GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID,
    admins,
    jwksUrl: env.GOOGLE_JWKS_URL || "https://www.googleapis.com/oauth2/v3/certs",
  };
}

const te = new TextEncoder();
function b64urlEncode(bytes) {
  let bin = "";
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(str) {
  const s = String(str).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64urlJson = (str) => JSON.parse(new TextDecoder().decode(b64urlDecode(str)));

let JWKS_CACHE = { keys: null, until: 0, url: "" };
async function googleKeys(env, force) {
  const url = conf(env).jwksUrl;
  if (!force && JWKS_CACHE.keys && JWKS_CACHE.url === url && Date.now() < JWKS_CACHE.until) return JWKS_CACHE.keys;
  const res = await fetch(url, { cf: { cacheTtl: 3600, cacheEverything: true } });
  if (!res.ok) throw new Error("could not load Google keys (" + res.status + ")");
  const data = await res.json();
  const m = /max-age=(\d+)/.exec(res.headers.get("Cache-Control") || "");
  JWKS_CACHE = { keys: data.keys || [], until: Date.now() + Math.min(6 * 3600, m ? +m[1] : 3600) * 1000, url };
  return JWKS_CACHE.keys;
}

async function verifyGoogleIdToken(token, env) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const header = b64urlJson(parts[0]);
  const claims = b64urlJson(parts[1]);
  if (header.alg !== "RS256") throw new Error("unexpected token algorithm");
  let keys = await googleKeys(env, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) { keys = await googleKeys(env, true); jwk = keys.find((k) => k.kid === header.kid); }
  if (!jwk) throw new Error("unknown signing key");
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(parts[2]), te.encode(parts[0] + "." + parts[1]));
  if (!ok) throw new Error("bad token signature");
  const now = Math.floor(Date.now() / 1000);
  const c = conf(env);
  if (!["accounts.google.com", "https://accounts.google.com"].includes(claims.iss)) throw new Error("bad issuer");
  if (!c.clientId || claims.aud !== c.clientId) throw new Error("token is for another app");
  if (!(claims.exp > now - 60)) throw new Error("token expired");
  if (!claims.email || (claims.email_verified !== true && claims.email_verified !== "true")) throw new Error("email not verified");
  return claims;
}

// Sign-in cookies (and the contact-form token) are signed with SESSION_SECRET when it is set (a long random value of its
// own, so the admin password is not the signing key), else with a key made from UPLOAD_PASSWORD as before. Setting or
// changing SESSION_SECRET signs everyone out once.
let SESSION_KEY = { key: null, src: "" };
async function sessionKey(env) {
  const src = String(env.SESSION_SECRET && String(env.SESSION_SECRET).length >= 32 ? "s:" + env.SESSION_SECRET : env.UPLOAD_PASSWORD);
  if (SESSION_KEY.key && SESSION_KEY.src === src) return SESSION_KEY.key;
  const raw = await crypto.subtle.digest("SHA-256", te.encode("d8-session-v1:" + src));
  SESSION_KEY = { key: await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]), src };
  return SESSION_KEY.key;
}

function publicUser(s, staff) {
  return { email: s.email, name: s.name, picture: s.picture, role: staff ? staff.role : "client", staff: !!staff,
    roleLabel: staff ? staff.label : "", perms: staff ? [...staff.perms] : [] };
}
function staffWho(session, staff, keyOk, can) {
  return session ? { email: session.email, name: session.name, staff: keyOk || !!staff, viaKey: keyOk, owner: !!(staff && staff.owner), can }
    : { email: "", name: "D.EIGHT", staff: true, viaKey: true, can };
}

async function makeSessionCookie(env, url, user) {
  const payload = { e: user.email, n: user.name || "", p: user.picture || "", x: Date.now() + SESSION_DAYS * DAY_MS };
  const body = b64urlEncode(te.encode(JSON.stringify(payload)));
  const sig = b64urlEncode(await crypto.subtle.sign("HMAC", await sessionKey(env), te.encode(body)));
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `d8s=${body}.${sig}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}
function clearSessionCookie(url) {
  return `d8s=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${url.protocol === "https:" ? "; Secure" : ""}`;
}

async function readSession(request, env) {
  const m = /(?:^|;\s*)d8s=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)/.exec(request.headers.get("Cookie") || "");
  if (!m) return null;
  try {
    const sig = b64urlDecode(m[2]);
    if (b64urlEncode(sig) !== m[2]) return null; // only the canonical encoding is accepted
    const ok = await crypto.subtle.verify("HMAC", await sessionKey(env), sig, te.encode(m[1]));
    if (!ok) return null;
    const p = b64urlJson(m[1]);
    if (!p.e || !(p.x > Date.now())) return null;
    return { email: String(p.e).toLowerCase(), name: p.n, picture: p.p };
  } catch { return null; }
}

async function googleSignIn(request, env, url) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  let claims;
  try { claims = await verifyGoogleIdToken(body && body.credential, env); }
  catch (err) { return json({ error: "Google sign-in failed: " + err.message }, 401); }

  const email = String(claims.email).toLowerCase();
  const now = Date.now();
  const key = "user:" + email;
  const existing = await env.CASES.get(key, "json");
  const user = { practice: "", country: "", phone: "", ...(existing || {}), email, name: String(claims.name || email).slice(0, 100),
    picture: String(claims.picture || "").slice(0, 300), created: existing ? existing.created : now, last: now };
  if (!existing || now - (existing.last || 0) > 12 * 3600 * 1000 || existing.name !== user.name || existing.picture !== user.picture) {
    await env.CASES.put(key, JSON.stringify(user), { metadata: userMeta(user) });
  }
  const cookie = await makeSessionCookie(env, url, user);
  return json({ user: publicUser({ email, name: user.name, picture: user.picture }, await staffFor(env, email)) }, 200, { "Set-Cookie": cookie });
}

function userMeta(u) {
  return { n: String(u.name || "").slice(0, 80), c: u.created || 0, l: u.last || Date.now(), p: String(u.practice || "").slice(0, 120),
    co: String(u.country || "").slice(0, 60), ph: String(u.phone || "").slice(0, 40) };
}
async function listUsers(env) {
  const users = [];
  let cursor;
  do {
    const page = await env.CASES.list({ prefix: "user:", cursor });
    for (const k of page.keys) {
      const m = k.metadata || {};
      users.push({ email: k.name.slice(5), name: m.n || "", created: m.c || 0, last: m.l || 0, practice: m.p || "", country: m.co || "", phone: m.ph || "" });
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  users.sort((a, b) => b.last - a.last);
  return json({ users });
}

/* ------------------------------------------------- Money of a case (staff only) */
// Owner's rule 2026-12-22: no payment on the website. The staff keep these amounts for their own books (order book: payments;
// without the database: the case's own price and state). What a customer sees is the cost the owner types per order (myCost).
// What is asked for a case: the "due" amount if D.EIGHT set one, otherwise the case price.
function amountDue(job) {
  const a = typeof job.due === "number" ? job.due : job.price;
  return typeof a === "number" && a > 0 ? Math.round(a * 100) / 100 : 0;
}
// D.EIGHT has the money: confirm a reported payment, or record one received another way.
function payConfirm(job, by, amount) {
  const now = Date.now();
  if (!job.paid) job.paid = { via: "manual", ref: "", amount: Math.round(amount * 100) / 100, at: now };
  Object.assign(job.paid, { confirmed: true, confirmedAt: now, confirmedBy: String(by || "").slice(0, 160) });
  job.pay = "paid"; job.updated = now;
  job.thread.push({ by: "system", name: "", text: "pay:paid:" + job.paid.via, at: now });
}
// The money did not arrive: back to "due" (the attempt that reported it is not trusted again).
function payReject(job) {
  const now = Date.now();
  (job.payTries || []).forEach((t) => { if (t.state === "paid") t.state = "dead"; });
  delete job.paid;
  job.pay = "due"; job.updated = now;
  job.thread.push({ by: "system", name: "", text: "pay:rejected", at: now });
}

/* ------------------------------------------- Staff, roles and permissions */
// Everyone who signs in with Google is a customer unless D.EIGHT adds them as staff.
// Emails in ADMIN_EMAILS are owners: always admin with every permission (cannot be locked out).
// Roles (admin, designer, qc and any custom role) are permission sets kept in "cfg:roles";
// a staff member can also have their own permission list that replaces the role's.
const PERMS = [
  ["orders.view", "Xem tất cả đơn hàng (KTV vẫn chỉ thấy đơn của mình)", "Đơn hàng"],
  ["orders.edit", "Nhập / sửa đơn hàng, tạo đơn làm lại (R) và làm tiếp (C)", "Đơn hàng"],
  ["orders.delete", "Xóa đơn hàng", "Đơn hàng"],
  ["cases.all", "Xem tất cả ca từ cổng khách (KTV vẫn chỉ thấy ca của mình)", "Ca hàng"],
  ["cases.assign", "Giao ca cho KTV / QC", "Ca hàng"],
  ["cases.status", "Đổi trạng thái ca", "Ca hàng"],
  ["cases.customer", "Xem email và liên hệ của khách", "Ca hàng"],
  ["cases.files", "Tải file của khách", "Ca hàng"],
  ["cases.design", "Tải file thiết kế lên và gửi QC", "Thiết kế & QC"],
  ["cases.qc", "Kiểm tra QC (đạt / không đạt)", "Thiết kế & QC"],
  ["cases.notes", "Chat nội bộ theo mã đơn (KTV, QC, quản trị)", "Thiết kế & QC"],
  ["cases.deliver", "Gửi bản 3D và giao file cho khách", "Thiết kế & QC"],
  ["cases.delete", "Xóa file trong ca", "Thiết kế & QC"],
  ["cases.chat_read", "Đọc tin nhắn cũ với khách (KTV không đọc được)", "Trao đổi với khách"],
  ["cases.chat", "Viết và duyệt note cho khách trên mọi đơn", "Trao đổi với khách"],
  ["ai.use", "Công cụ AI (tóm tắt ca)", "Trao đổi với khách"],
  ["billing.view", "Xem giá, tiền của đơn, công nợ", "Tiền"],
  ["billing.edit", "Sửa giá đơn, ghi nhận tiền khách trả", "Tiền"],
  ["pricing.manage", "Mã hàng và bảng giá theo khách", "Tiền"],
  ["techpay.manage", "Tiền công KTV (bảng công từng KTV)", "Tiền"],
  ["techpay.own", "Xem tiền công của chính mình", "Tiền"],
  ["customers.view", "Danh sách và hồ sơ khách hàng", "Quản lý"],
  ["customers.edit", "Thêm / sửa khách hàng", "Quản lý"],
  ["reports.view", "Báo cáo, biểu đồ thống kê", "Quản lý"],
  ["messages.view", "Tin nhắn từ form liên hệ", "Quản lý"],
  ["links.manage", "Link xem 3D và công cụ HTML sang STL", "Quản lý"],
  ["links.all", "Xem và xóa mọi link xem 3D (không chỉ link mình tạo)", "Quản lý"],
  ["export.csv", "Xuất Excel / CSV", "Quản lý"],
  ["staff.manage", "Nhân sự và phân quyền", "Quản lý"],
];
const PERM_KEYS = PERMS.map((p) => p[0]);
const DEFAULT_ROLES = {
  admin: { label: "Quản trị", perms: PERM_KEYS },
  designer: { label: "Kỹ thuật viên thiết kế", perms: ["cases.files", "cases.design", "cases.notes", "cases.chat_read", "ai.use", "links.manage", "techpay.own"] },
  qc: { label: "QC – kiểm tra chất lượng", perms: ["cases.files", "cases.qc", "cases.notes", "cases.chat_read", "ai.use", "links.manage"] },
};
const ROLE_KEY_RE = /^[a-z][a-z0-9_]{1,23}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const staffCache = new Map(); // per isolate, a few seconds: role changes apply almost at once
const cacheGet = (k) => { const c = staffCache.get(k); return c && Date.now() - c.at < 15000 ? c : null; };
async function loadRoles(env) {
  const c = cacheGet("@roles");
  if (c) return c.v;
  const saved = (await env.CASES.get("cfg:roles", "json")) || {};
  const roles = {};
  for (const [k, r] of Object.entries({ ...DEFAULT_ROLES, ...saved })) {
    if (!ROLE_KEY_RE.test(k) || !r) continue;
    roles[k] = { label: clip(r.label, 60) || k, perms: (Array.isArray(r.perms) ? r.perms : []).filter((p) => PERM_KEYS.includes(p)) };
  }
  roles.admin = { label: (saved.admin && clip(saved.admin.label, 60)) || DEFAULT_ROLES.admin.label, perms: PERM_KEYS };
  staffCache.set("@roles", { at: Date.now(), v: roles });
  return roles;
}
async function staffFor(env, email) {
  email = String(email || "").toLowerCase();
  if (!email) return null;
  const roles = await loadRoles(env);
  if (conf(env).admins.includes(email)) return { email, role: "admin", label: roles.admin.label, perms: new Set(PERM_KEYS), owner: true };
  const rec = (await loadStaffMap(env))[email];
  if (!rec || rec.active === false || !roles[rec.role]) return null;
  const perms = Array.isArray(rec.perms) ? rec.perms.filter((p) => PERM_KEYS.includes(p)) : roles[rec.role].perms;
  return { email, role: rec.role, label: roles[rec.role].label, perms: new Set(perms), custom: Array.isArray(rec.perms) };
}
// A technician (KTV: can design) sees only the work assigned to them. The permissions that normally show more
// (orders.view, cases.all, cases.assign, reports.view, techpay.manage) never show another technician's cases or
// orders to a KTV. QC (cases.qc) and staff managers (staff.manage) keep the wider view.
const techOnly = (who) => !!who && !who.viaKey && who.can("cases.design") && !who.can("cases.qc") && !who.can("staff.manage");
// Who sees which customer the work is for (name, clinic): the KTV and QC work with the customer code only (owner's rule
// 2026-12-22: customers and KTVs are kept apart). Email and phone were never theirs (cases.customer / customers.view).
const seesCust = (who) => !!who && (who.viaKey || ["customers.view", "cases.customer", "orders.edit"].some((p) => who.can(p)));
// Who may see a case in the workspace (the customer who owns it is handled separately).
function staffSees(who, j) {
  if (!who || !who.staff) return false;
  if (techOnly(who)) return (!!j.designer && j.designer === who.email) || (!!j.qcBy && j.qcBy === who.email);
  if (who.viaKey || who.can("cases.all") || who.can("cases.assign")) return true;
  if (j.designer && j.designer === who.email) return true;
  if (j.qcBy && j.qcBy === who.email) return true;
  return who.can("cases.qc") && j.stage === "qc" && !j.qcBy;
}

// The permissions in `perms` that `who` does not hold (owners and the admin password hold every one).
const notMine = (who, perms) => (who.viaKey || who.owner) ? [] : [...new Set(perms || [])].filter((p) => PERM_KEYS.includes(p) && !who.can(p));
async function handleStaff(request, env, url, who) {
  const path = url.pathname, method = request.method;
  // names and roles of the team, for assignment lists (any staff member)
  if (path === "/api/staff/team" && method === "GET") {
    const roles = await loadRoles(env);
    const team = [];
    for (const email of conf(env).admins) team.push({ email, name: "", role: "admin", label: roles.admin.label, owner: true, design: true, qc: true });
    for (const r of await listStaffRecords(env)) {
      if (r.active === false || !roles[r.role] || team.some((t) => t.email === r.email)) continue;
      const perms = Array.isArray(r.perms) ? r.perms : roles[r.role].perms;
      team.push({ email: r.email, name: r.name || "", role: r.role, label: roles[r.role].label, design: perms.includes("cases.design"), qc: perms.includes("cases.qc") });
    }
    await fillNames(env, team);
    // a KTV who does not run the team sees themself, the owners and QC — never the other KTVs
    const runs = !techOnly(who) && (who.viaKey || ["staff.manage", "cases.assign", "orders.view", "reports.view", "techpay.manage"].some((p) => who.can(p)));
    if (!runs && who.can("cases.design")) return json({ team: team.filter((t) => t.email === who.email || t.owner || (t.qc && !t.design)) });
    return json({ team });
  }
  if (!who.can("staff.manage")) return json({ error: "Bạn không có quyền quản lý nhân sự." }, 403);

  if (path === "/api/staff" && method === "GET") {
    const roles = await loadRoles(env);
    const staff = (await listStaffRecords(env)).filter((r) => !conf(env).admins.includes(r.email));
    const owners = conf(env).admins.map((email) => ({ email, name: "", role: "admin", owner: true, active: true }));
    const all = [...owners, ...staff];
    await fillNames(env, all);
    return json({ staff: all, roles, perms: PERMS.map(([key, label, group]) => ({ key, label, group })) });
  }
  if (path === "/api/staff" && method === "POST") {
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const email = String(b.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 160) return json({ error: "Email không hợp lệ." }, 400);
    if (conf(env).admins.includes(email)) return json({ error: "Tài khoản chủ (ADMIN_EMAILS) luôn là Quản trị, không sửa được." }, 400);
    const roles = await loadRoles(env);
    if (!roles[b.role]) return json({ error: "Vai trò không tồn tại." }, 400);
    const perms = Array.isArray(b.perms) ? [...new Set(b.perms.filter((p) => PERM_KEYS.includes(p)))] : null;
    if (email === who.email && !(perms || roles[b.role].perms).includes("staff.manage")) return json({ error: "Bạn không thể tự bỏ quyền quản lý nhân sự của chính mình." }, 400);
    if (email === who.email && b.active === false) return json({ error: "Bạn không thể tự khóa tài khoản của mình." }, 400);
    const map = await loadStaffMap(env, true);
    const prev = map[email];
    // a staff manager who is not an owner gives only permissions they have themselves, and does not change an account
    // that has more than they do: nobody without "billing.view" can hand out prices, to others or to themself
    const over = notMine(who, perms || roles[b.role].perms);
    if (over.length) return json({ error: "Bạn không thể cấp quyền mà chính bạn không có: " + over.join(", ") + "." }, 403);
    if (prev && roles[prev.role] && notMine(who, Array.isArray(prev.perms) ? prev.perms : roles[prev.role].perms).length) return json({ error: "Tài khoản này có quyền cao hơn bạn, chỉ chủ tài khoản sửa được." }, 403);
    const rec = { email, role: b.role, perms, name: clip(b.name, 80) || (prev && prev.name) || "", active: b.active !== false,
      added: (prev && prev.added) || Date.now(), by: (prev && prev.by) || who.email || "password", updated: Date.now() };
    map[email] = rec;
    await saveStaffMap(env, map);
    return json({ staff: rec });
  }
  let m = path.match(/^\/api\/staff\/(.+)$/);
  if (m && method === "DELETE") {
    const email = decodeURIComponent(m[1]).toLowerCase();
    if (conf(env).admins.includes(email)) return json({ error: "Không xóa được tài khoản chủ." }, 400);
    if (email === who.email) return json({ error: "Bạn không thể tự xóa mình." }, 400);
    const map = await loadStaffMap(env, true), roles = await loadRoles(env), prev = map[email];
    if (prev && roles[prev.role] && notMine(who, Array.isArray(prev.perms) ? prev.perms : roles[prev.role].perms).length) return json({ error: "Tài khoản này có quyền cao hơn bạn, chỉ chủ tài khoản xóa được." }, 403);
    delete map[email];
    await saveStaffMap(env, map);
    return json({ ok: true });
  }
  if (path === "/api/roles" && method === "POST") {
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const input = b && typeof b.roles === "object" ? b.roles : null;
    if (!input) return json({ error: "Bad request." }, 400);
    const out = {};
    for (const [k, r] of Object.entries(input)) {
      if (!ROLE_KEY_RE.test(k) || !r) return json({ error: "Mã vai trò không hợp lệ: " + k }, 400);
      out[k] = { label: clip(r.label, 60) || k, perms: k === "admin" ? PERM_KEYS : [...new Set((Array.isArray(r.perms) ? r.perms : []).filter((p) => PERM_KEYS.includes(p)))] };
    }
    if (!out.admin) out.admin = { label: DEFAULT_ROLES.admin.label, perms: PERM_KEYS };
    const used = new Set((await listStaffRecords(env)).map((r) => r.role));
    const had = await loadRoles(env);
    for (const k of Object.keys(had)) {
      if (!out[k] && used.has(k)) return json({ error: "Vai trò \"" + k + "\" đang có người dùng, chuyển họ sang vai trò khác trước khi xóa." }, 400);
    }
    // a staff manager who is not an owner adds to a role only permissions they have themselves (the admin role stays all)
    for (const [k, r] of Object.entries(out)) {
      if (k === "admin") continue;
      const over = notMine(who, r.perms.filter((p) => !(had[k] && had[k].perms.includes(p))));
      if (over.length) return json({ error: "Bạn không thể thêm vào vai trò \"" + r.label + "\" quyền mà chính bạn không có: " + over.join(", ") + "." }, 403);
    }
    // the person saving must keep staff.manage through their role
    const me = await staffFor(env, who.email);
    if (me && !me.owner && !me.custom && out[me.role] && !out[me.role].perms.includes("staff.manage")) return json({ error: "Bạn không thể bỏ quyền quản lý nhân sự khỏi vai trò của chính mình." }, 400);
    await env.CASES.put("cfg:roles", JSON.stringify(out));
    staffCache.delete("@roles");
    return json({ roles: await loadRoles(env) });
  }
  return json({ error: "Không tìm thấy." }, 404);
}
// All staff records live in one KV value ("cfg:staff", email -> record): one read, no KV "list" requests.
async function loadStaffMap(env, fresh) {
  const c = !fresh && cacheGet("@staff");
  if (c) return c.v;
  const v = (await env.CASES.get("cfg:staff", "json")) || {};
  staffCache.set("@staff", { at: Date.now(), v });
  return v;
}
async function saveStaffMap(env, map) {
  await env.CASES.put("cfg:staff", JSON.stringify(map));
  staffCache.set("@staff", { at: Date.now(), v: map });
}
async function listStaffRecords(env) {
  return Object.values(await loadStaffMap(env)).filter((r) => r && r.email);
}
async function fillNames(env, list) {
  await Promise.all(list.map(async (t) => {
    const u = await env.CASES.get("user:" + t.email, "json");
    if (u) { t.name = t.name || u.name || ""; t.last = u.last || 0; t.picture = u.picture || ""; }
  }));
}

/* ---------------------------------------------------- Price lists (staff) */
// One list per customer ("price:<email>") and a default list ("price:default").
// Units: unit (per tooth / implant / unit), arch, case. Never shown to customers.
const PRICE_UNITS = ["unit", "arch", "case"];
async function handlePrices(request, env, url, who) {
  const m = url.pathname.match(/^\/api\/prices\/(.+)$/);
  const key = m ? decodeURIComponent(m[1]).toLowerCase() : "";
  if (!(key === "default" || EMAIL_RE.test(key))) return json({ error: "Không tìm thấy." }, 404);
  if (request.method === "GET") {
    if (!(who.can("pricing.manage") || who.can("billing.edit"))) return json({ error: "Không có quyền xem bảng giá." }, 403);
    const own = await env.CASES.get("price:" + key, "json");
    const def = key === "default" ? null : await env.CASES.get("price:default", "json");
    return json({ list: own || { items: [], note: "" }, fallback: def || { items: [], note: "" }, custom: !!own });
  }
  if (request.method === "POST") {
    if (!who.can("pricing.manage")) return json({ error: "Không có quyền sửa bảng giá." }, 403);
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    if (b.reset && key !== "default") { await env.CASES.delete("price:" + key); return json({ list: { items: [], note: "" }, custom: false }); }
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 60).map((x) => ({
      service: clip(x.service, 60), name: clip(x.name, 80), unit: PRICE_UNITS.includes(x.unit) ? x.unit : "unit",
      price: Math.round(Math.max(0, Math.min(100000, Number(x.price) || 0)) * 100) / 100,
    })).filter((x) => x.service || x.name);
    const list = { items, note: clip(b.note, 600), updated: Date.now(), by: who.email || "password" };
    await env.CASES.put("price:" + key, JSON.stringify(list));
    return json({ list, custom: key !== "default" });
  }
  return json({ error: "Method not allowed." }, 405);
}

/* --------------------------------------------------------- Customer jobs */

function cleanRx(rx) {
  const out = {};
  if (!rx || typeof rx !== "object" || Array.isArray(rx)) return out;
  for (const [k, v] of Object.entries(rx).slice(0, 16)) {
    if (!/^[a-z_]{1,24}$/.test(k)) continue;
    const s = clip(v, 160);
    if (s) out[k] = s;
  }
  return out;
}

/* ---------------------------------------------------------- AI helpers (Workers AI, binding "AI") */
const noAi = (vi) => Object.assign(new Error(vi ? "Chưa bật AI (Workers AI)." : "AI features are not switched on yet."), { status: 503, code: "no_ai" });
const aiText = (out) => String((out && out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content) || (out && out.response) || "")
  .replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
// Chat completion: tries each model in turn. With an image, only the vision model (the first) is used.
async function aiChat(env, messages, { maxTokens = 1500, vi = false, vision = false } = {}) {
  if (!env.AI) throw noAi(vi);
  const models = vision ? AI_MODELS.slice(0, 1) : AI_MODELS;
  for (const model of models) {
    try {
      const t = aiText(await env.AI.run(model, { messages, temperature: 0.2, max_completion_tokens: maxTokens, chat_template_kwargs: { enable_thinking: false } }));
      if (t) return t;
    } catch (err) { console.error("ai", model, err && err.message); }
  }
  throw Object.assign(new Error(vi ? "AI đang bận, thử lại sau ít phút." : "The AI assistant is busy. Please try again in a minute."), { status: 502 });
}
function parseJsonLoose(t) {
  const s = String(t || "").replace(/```(?:json)?/gi, "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}
const RX_FIELDS = {
  "Implant restorations": { retention: ["Screw-retained crown", "Cement-retained crown", "Custom abutment + crown", "Ti-base crown", "Implant bridge"], implant_system: 0, scan_body: 0 },
  "All-on-X & bars": { arch: ["Upper", "Lower", "Both"], prosthesis: ["Hybrid bridge", "Bar", "Bar + overlay", "Provisional (PMMA)"], implant_system: 0, mua: 0 },
  "Surgical guides": { support: ["Tooth-supported", "Tissue-supported", "Bone-supported"], implant_system: 0, sleeve: 0, sites: 0 },
  "Crown & bridge": { restoration: ["Full contour", "Cutback", "Coping / framework", "Veneer", "Inlay / onlay", "Post and core"], cement_gap: 0 },
  "Wax-up & smile design": { arch: ["Upper", "Lower", "Both"], photo: ["Photo attached", "No photo"] },
  "Dentures & partials": { arch: ["Upper", "Lower", "Both"], base: ["Hard acrylic", "Flexible", "Metal framework"], teeth_library: 0 },
  "Splints & trays": { appliance: ["Night guard", "Michigan splint", "Kois deprogrammer", "Sleep appliance", "Retainer", "Bleach tray", "Custom impression tray"], arch: ["Upper", "Lower", "Both"], thickness: 0 },
  "Aligner & ortho": { arch: ["Upper", "Lower", "Both"], goals: 0 },
  "Digital models": { model: ["Dies", "Articulated model", "Ortho model", "Implant model with gingiva"], arch: ["Upper", "Lower", "Both"] },
};
const SERVICE_NAMES = [...Object.keys(RX_FIELDS), "Trial case", "Something else"];
// The case as plain text for the AI (no file contents, only names).
function caseContext(job, notes = [], maxMsgs = 30) {
  const lines = [
    "Case " + job.id + ": " + job.title, "Service: " + (job.service || "-"),
    "Teeth: " + (job.teeth || "-") + " (" + (job.numbering === "UNS" ? "Universal" : "FDI") + " numbering)",
    "Material: " + (job.material || "-"), "Shade: " + (job.shade || "-"), "Needed by: " + (job.neededBy || "-"), "Status: " + job.status,
  ];
  for (const [k, v] of Object.entries(job.rx || {})) lines.push(k.replace(/_/g, " ") + ": " + v);
  if (job.notes) lines.push("Customer instructions: " + job.notes.slice(0, 3000));
  const files = (job.files || []).filter((f) => f.kind !== "output").map((f) => f.name);
  lines.push("Files from customer: " + (files.join(", ") || "none") + ((job.links || []).length ? " + " + job.links.length + " file link(s)" : ""));
  const outs = (job.files || []).filter((f) => f.kind === "output").map((f) => f.name);
  if (outs.length) lines.push("Files delivered: " + outs.join(", "));
  if ((job.previews || []).length) lines.push("3D previews shared: " + job.previews.length);
  const msgs = (job.thread || []).filter((m) => m.by !== "system").slice(-maxMsgs);
  if (msgs.length) {
    lines.push("", "Messages (oldest first):");
    for (const m of msgs) lines.push((m.by === "admin" ? "D.EIGHT" : "Customer") + ": " + String(m.text).slice(0, 1200));
  }
  if (notes.length) {
    lines.push("", "Notes on the case (oldest first):");
    for (const n of notes) lines.push((n.side === "client" ? (n.kind === "change" ? "Customer asks for changes" : "Customer answers") : "D.EIGHT") + ": " + String(n.vi || n.en).slice(0, 1200));
  }
  return lines.join("\n");
}

// Chat translation with Workers AI (binding "AI"). Returns the translated text.
async function translateText(env, text, to) {
  if (!env.AI) throw Object.assign(new Error(to === "vi" ? "Chưa bật dịch tự động (Workers AI)." : "Translation is not switched on yet."), { status: 503, code: "no_ai" });
  const target = to === "vi" ? "Vietnamese" : "English";
  const system = "You translate chat messages between a dental lab or dental clinic and D.EIGHT, a remote dental CAD design team. " +
    "Translate the user's message into " + target + ". Keep dental and CAD terms accurate (for example crown, bridge, abutment, margin, " +
    "emergence profile, multi-unit abutment (MUA), screw channel, scan body, occlusion, surgical guide, sleeve). Keep tooth numbers, " +
    "measurements, units, file names, links and people's names exactly as written. Reply with the translation only, without notes or quotes. " +
    "If the message is already in " + target + ", return it unchanged.";
  try { return (await aiChat(env, [{ role: "system", content: system }, { role: "user", content: text }], { maxTokens: 2048, vi: to === "vi" })).slice(0, 8000); }
  catch (err) { if (err.code === "no_ai") throw err; }
  const out = await env.AI.run("@cf/meta/m2m100-1.2b", { text, source_lang: to === "vi" ? "en" : "vi", target_lang: to });
  const t = String((out && (out.translated_text || (out.result && out.result.translated_text))) || "").trim();
  if (!t) throw Object.assign(new Error(to === "vi" ? "Dịch không thành công, thử lại sau." : "Translation failed. Please try again."), { status: 502 });
  return t;
}

// Case files are stored in 20 MB parts: in the R2 bucket bound as FILES when there is one, otherwise in KV.
const partKey = (job, fid, n) => "jf:" + job + ":" + fid + ":" + n;
// files sent in an order's team chat: the same parts, under their own prefix
const orderPartKey = (order, fid, n) => "ofp:" + order + ":" + fid + ":" + n;

// Direct upload to R2. The Worker signs one URL per part (AWS Signature Version 4, query form) and the browser PUTs the
// part straight to the bucket. Needs the secrets R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ACCOUNT_ID (and optionally
// R2_BUCKET, default d8-3d-files). Without them, parts go through the Worker as before.
const R2_BUCKET_DEFAULT = "d8-3d-files";
const PRESIGN_SECONDS = 3600;          // an hour: the browser sends three parts at a time, a slow phone can take a while
const encRfc = (v) => encodeURIComponent(String(v)).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const hexOf = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
async function hmacSha256(key, msg) {
  const raw = typeof key === "string" ? new TextEncoder().encode(key) : key;
  const k = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
}
let SIGN_KEY = { id: "", k: null };
// Presigned URL for one request. headers: lower-case names (host and whatever must match the request exactly).
export async function sigv4Presign({ method, host, path, headers, accessKey, secret, region, service, date, expires }) {
  const amz = date.toISOString().replace(/[:-]|\.\d{3}/g, "");        // 20130524T000000Z
  const day = amz.slice(0, 8);
  const scope = `${day}/${region}/${service}/aws4_request`;
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(";");
  const query = { "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": `${accessKey}/${scope}`, "X-Amz-Date": amz,
    "X-Amz-Expires": String(expires), "X-Amz-SignedHeaders": signedHeaders };
  const canonicalQuery = Object.keys(query).sort().map((k) => encRfc(k) + "=" + encRfc(query[k])).join("&");
  const canonicalHeaders = names.map((h) => h + ":" + String(headers[h]).trim() + "\n").join("");
  const canonicalRequest = [method, path, canonicalQuery, canonicalHeaders, signedHeaders, "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amz, scope, hexOf(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalRequest)))].join("\n");
  // the signing key is the same for a whole day: made once, not for each of up to 45 parts (the free plan allows 10 ms of CPU)
  const id = [secret, day, region, service].join("\n");
  if (SIGN_KEY.id !== id) {
    SIGN_KEY = { id, k: (async () => {
      let k = await hmacSha256("AWS4" + secret, day);
      for (const part of [region, service, "aws4_request"]) k = await hmacSha256(k, part);
      return k;
    })() };
  }
  const signature = hexOf(await hmacSha256(await SIGN_KEY.k, stringToSign));
  return `https://${host}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
function r2Direct(env) {
  if (!env.FILES || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY || !env.R2_ACCOUNT_ID) return null;
  return { accessKey: env.R2_ACCESS_KEY_ID, secret: env.R2_SECRET_ACCESS_KEY, account: env.R2_ACCOUNT_ID, bucket: env.R2_BUCKET || R2_BUCKET_DEFAULT };
}
const r2PresignParts = (cfg, keyOf, sizes) => { const now = new Date(); return Promise.all(sizes.map((s, n) => r2PresignPart(cfg, keyOf(n), s, now))); };
// one part of one file: the signature covers its exact size, so the bytes sent must be the size asked for
async function r2PresignPart(cfg, key, size, now = new Date()) {
  const host = `${cfg.account}.r2.cloudflarestorage.com`;
  const path = "/" + encRfc(cfg.bucket) + "/" + key.split("/").map(encRfc).join("/");
  return sigv4Presign({ method: "PUT", host, path, headers: { host, "content-length": String(size) }, accessKey: cfg.accessKey,
    secret: cfg.secret, region: "auto", service: "s3", date: now, expires: PRESIGN_SECONDS });
}
const activeStore = (env) => (env.FILES ? "r2" : "kv");
function partStore(env, kind) {
  if (kind === "r2" && env.FILES) {
    return {
      put: (k, data) => env.FILES.put(k, data),
      stream: async (k) => { const o = await env.FILES.get(k); return o ? o.body : null; },
      exists: async (k) => !!(await env.FILES.head(k)),
      del: (k) => env.FILES.delete(k),
    };
  }
  return {
    put: (k, data) => env.CASES.put(k, data, { expiration: Math.floor(Date.now() / 1000) + FILE_KEEP_DAYS * 86400, metadata: { s: data.byteLength } }),
    stream: (k) => env.CASES.get(k, { type: "stream" }),
    exists: async (k) => { const s = await env.CASES.get(k, { type: "stream" }); if (s && s.cancel) s.cancel(); return !!s; },
    del: (k) => env.CASES.delete(k),
  };
}

function newJobId() {
  const d = new Date();
  const ymd = String(d.getUTCFullYear() % 100).padStart(2, "0") + String(d.getUTCMonth() + 1).padStart(2, "0") + String(d.getUTCDate()).padStart(2, "0");
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const r = crypto.getRandomValues(new Uint8Array(4));
  return "D8-" + ymd + "-" + Array.from(r, (b) => A[b % 32]).join("");
}
const clip = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);

function jobMeta(job) {
  return { o: job.owner.slice(0, 120), t: job.title.slice(0, 60), s: job.status, c: job.created, u: job.updated, lb: job.lastBy || "client",
    sz: Math.round((job.files || []).reduce((t, f) => t + (f.stored || 0), 0) / 1048576),
    sv: String(job.service || "").slice(0, 40), on: String(job.ownerName || "").slice(0, 40), tr: job.trial ? 1 : 0,
    p: typeof job.price === "number" ? job.price : null, py: job.pay || "",
    d: String(job.designer || "").slice(0, 120), q: String(job.qcBy || "").slice(0, 120), g: job.stage || "", ...(job.revise ? { rv: 1 } : {}), oc: normCode(job.order), oi: job.orderId || 0 };
}
// ---- Where portal cases live: D1 (table jobs) when the database is bound, else Workers KV ("job:<id>").
// Owner's choice 2026-10-26, after the team test: in KV the last save wins and every Cloudflare location keeps its own
// copy for up to 60 s, so a KTV's save could wipe a message or file the customer had just sent. D1 has one primary copy
// and every save checks the version it read (ver): a save that lost the race throws a conflict and the request runs
// again on the fresh case (handleJobs). Cases saved in KV before the move are copied into D1 a batch at a time
// (kvJobsLeft); one not copied yet is copied the first time it is opened. The KV copies are left as they were.
// Never switch on D1 read replication for this table without the Sessions API: replicas can be behind.
const jobsInD1 = (env) => !!env.DB;
const JOB_DOC_MAX = 600000;            // characters; the D1 row limit is 2 MB (Vietnamese text can take 3 bytes a character)
const conflictErr = () => Object.assign(new Error("Ca vừa được người khác cập nhật, vui lòng thử lại. / This case was just updated by someone else, please try again."), { conflict: true });
const withVer = (job, v) => { Object.defineProperty(job, "__ver", { value: v, writable: true, configurable: true, enumerable: false }); return job; };
function jobDoc(job) {
  let doc = JSON.stringify(job);
  if (doc.length <= JOB_DOC_MAX) return doc;
  // only a case with years of chat can get here: the oldest messages and notes go first
  const j = { ...job, thread: [...(job.thread || [])], team: [...(job.team || [])] };
  while (doc.length > JOB_DOC_MAX && (j.thread.length > 40 || j.team.length > 40)) {
    if (j.thread.length > 40) j.thread.splice(0, Math.ceil(j.thread.length / 10));
    if (j.team.length > 40) j.team.splice(0, Math.ceil(j.team.length / 10));
    doc = JSON.stringify(j);
  }
  return doc;
}
const JOB_COLS = ["id", "owner", "designer", "qc_by", "stage", "status", "created", "updated", "meta", "doc"];
function jobRow(job, doc) {
  return { id: job.id, owner: String(job.owner || ""), designer: job.designer || "", qc_by: job.qcBy || "", stage: job.stage || "", status: job.status || "",
    created: job.created || 0, updated: job.updated || 0, meta: JSON.stringify(jobMeta(job)), doc: doc || jobDoc(job) };
}
const jobInsertSql = (ignore) => `INSERT ${ignore ? "OR IGNORE " : ""}INTO jobs (${JOB_COLS.join(", ")}, ver) SELECT ${JOB_COLS.map((c) => `json_extract(value, '$.${c}')`).join(", ")}, 1 FROM json_each(?)`;

async function saveJob(env, job, heal = true) {
  if (heal && job.needsOrder && !job.orderId && env.DB) await orderForNewJob(env, job);
  if (!jobsInD1(env)) return env.CASES.put("job:" + job.id, JSON.stringify(job), { metadata: jobMeta(job) });
  const DB = await bookDb(env), r = jobRow(job);
  if (job.__ver === undefined) { // a new case
    try { await DB.prepare(jobInsertSql(false)).bind(JSON.stringify([r])).run(); }
    catch (err) { if (/UNIQUE/i.test(String(err && err.message))) throw conflictErr(); throw err; }
    withVer(job, 1);
    return;
  }
  const res = await DB.prepare("UPDATE jobs SET owner = ?, designer = ?, qc_by = ?, stage = ?, status = ?, updated = ?, meta = ?, doc = ?, ver = ver + 1 WHERE id = ? AND ver = ?")
    .bind(r.owner, r.designer, r.qc_by, r.stage, r.status, r.updated, r.meta, r.doc, r.id, job.__ver).run();
  if (!(res && res.meta && res.meta.changes)) throw conflictErr(); // someone saved this case after it was read
  job.__ver++;
}
async function loadJob(env, id) {
  if (!JOB_ID_RE.test(id)) return null;
  if (!jobsInD1(env)) return env.CASES.get("job:" + id, "json");
  const DB = await bookDb(env), one = () => DB.prepare("SELECT ver, doc FROM jobs WHERE id = ?").bind(id).first();
  let r = await one();
  if (!r) { // saved in KV before the move and not copied yet
    const text = await env.CASES.get("job:" + id);
    if (!text) return null;
    let j; try { j = JSON.parse(text); } catch { return null; }
    if (!j || j.id !== id) return null;
    await DB.prepare(jobInsertSql(true)).bind(JSON.stringify([jobRow(j)])).run();
    r = await one();
    if (!r) return null;
  }
  return withVer(JSON.parse(r.doc), r.ver);
}
// Change one case outside a case request (e.g. the order book): read, change, save; again if someone saved in between.
// fn returns false when nothing needs saving.
async function updateJob(env, id, fn) {
  for (let i = 0; i < 6; i++) {
    const job = await loadJob(env, id);
    if (!job || fn(job) === false) return job;
    try { await saveJob(env, job); return job; }
    catch (err) { if (!err.conflict) throw err; await sleep(10 + Math.random() * 50 * (i + 1)); }
  }
  throw conflictErr();
}
// Cases still only in KV (saved before the move). Copies up to 100 of them into D1 on each call and returns the rest
// ({ id, m } with the KV metadata) so lists stay complete meanwhile. Once nothing is left, the time is written in
// meta 'jobs_kv'; for 15 minutes after that (old copies of the site may still be answering during a deploy) the check
// runs at most once a minute, then never again.
let JOBS_KV_DONE = false, JOBS_KV_AT = 0;
async function kvJobsLeft(env, DB) {
  if (JOBS_KV_DONE) return [];
  const now = Date.now();
  if (now - JOBS_KV_AT < 60000) return [];
  const flag = await DB.prepare("SELECT v FROM meta WHERE k = 'jobs_kv'").first();
  const doneAt = flag ? +flag.v || 0 : 0;
  if (doneAt && now - doneAt > 15 * 60000) { JOBS_KV_DONE = true; return []; }
  const keys = [];
  let cursor;
  do {
    const page = await env.CASES.list({ prefix: "job:", cursor });
    keys.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  const have = new Map();
  for (let i = 0; i < keys.length; i += 500) {
    const ids = keys.slice(i, i + 500).map((k) => k.name.slice(4));
    for (const x of await rows(DB.prepare("SELECT id, updated, ver FROM jobs WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)))) have.set(x.id, x);
  }
  // saved in KV by the old site after it was copied (a request still served by the old code during the deploy) and not
  // changed in D1 since the copy: the newer KV copy wins
  const newer = keys.filter((k) => { const h = have.get(k.name.slice(4)); return h && h.ver === 1 && ((k.metadata || {}).u || 0) > h.updated; }).slice(0, 20);
  for (const k of newer) {
    const text = await env.CASES.get(k.name);
    let j; try { j = JSON.parse(text); } catch { continue; }
    if (!j || j.id !== k.name.slice(4)) continue;
    const r = jobRow(j);
    await DB.prepare("UPDATE jobs SET owner = ?, designer = ?, qc_by = ?, stage = ?, status = ?, updated = ?, meta = ?, doc = ? WHERE id = ? AND ver = 1")
      .bind(r.owner, r.designer, r.qc_by, r.stage, r.status, r.updated, r.meta, r.doc, r.id).run();
  }
  const missing = keys.filter((k) => !have.has(k.name.slice(4)));
  const batch = missing.slice(0, 100), texts = await Promise.all(batch.map((k) => env.CASES.get(k.name)));
  const list = [];
  batch.forEach((k, i) => {
    if (!texts[i]) return;
    const m = k.metadata || {};
    if (m.o && texts[i].length <= JOB_DOC_MAX) list.push({ id: k.name.slice(4), owner: m.o, designer: m.d || "", qc_by: m.q || "", stage: m.g || "", status: m.s || "", created: m.c || 0, updated: m.u || 0, meta: JSON.stringify(m), doc: texts[i] });
    else { try { const j = JSON.parse(texts[i]); if (j && j.id === k.name.slice(4)) list.push(jobRow(j)); } catch {} } // jobRow trims a very long case
  });
  // in parts of at most JOB_DOC_MAX characters (one bound value must stay under D1's 2 MB)
  for (let i = 0, size = 0, part = []; i <= list.length; i++) {
    const x = list[i];
    if (part.length && (!x || size + x.doc.length > JOB_DOC_MAX)) {
      try { await DB.prepare(jobInsertSql(true)).bind(JSON.stringify(part)).run(); }
      catch (err) { console.error("copy cases to D1", err && err.message); }
      part = []; size = 0;
    }
    if (x) { part.push(x); size += x.doc.length; }
  }
  const left = missing.slice(batch.length).map((k) => ({ id: k.name.slice(4), m: k.metadata || {} }));
  if (!left.length && !doneAt) await DB.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('jobs_kv', ?)").bind(String(now)).run();
  if (!left.length) JOBS_KV_AT = now;
  return left;
}
// for Settings: where the cases are and how many (never fails the settings page)
async function caseStoreInfo(env) {
  if (!jobsInD1(env)) return { store: "kv" };
  try {
    const DB = await bookDb(env), left = (await kvJobsLeft(env, DB)).length;
    const r = await DB.prepare("SELECT COUNT(*) AS n FROM jobs").first();
    return { store: "d1", count: r ? r.n : 0, left, kvCases: await kvFileCount(DB) };
  } catch (err) { return { store: "d1", error: String(err && err.message || err).slice(0, 200) }; }
}
// Case files still in KV: a file record with st "kv" (not "kv-lost", which KV had already dropped). Counted per case.
const KV_FILE_LIKE = '%"st":"kv"%';
async function kvFileCount(DB) {
  const r = await DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE doc LIKE ?").bind(KV_FILE_LIKE).first();
  return r ? r.n : 0;
}
// "Chép file cũ sang R2": the files still in KV are copied into R2 under the same keys, the file record says "r2" with
// no expiry, so they are kept with the case. A call does a few cases and stops before the Workers limit of subrequests
// per request (each part is one KV read and one R2 write); the settings page calls it again until nothing is left.
// A file whose parts KV has already dropped (after 60 days) is marked "kv-lost" and not tried again.
const KV_COPY_OPS = 36; // of the 50 subrequests a request may make
async function copyKvFiles(env) {
  if (!env.FILES) throw Object.assign(new Error("Chưa gắn R2 (biến FILES) nên chưa chép được file."), { status: 409 });
  if (!jobsInD1(env)) throw Object.assign(new Error("Chưa nối cơ sở dữ liệu D1."), { status: 409 });
  const DB = await bookDb(env);
  const ids = (await DB.prepare("SELECT id FROM jobs WHERE doc LIKE ? LIMIT 50").bind(KV_FILE_LIKE).all()).results.map((x) => x.id);
  const out = { copied: 0, lost: [] }, ctx = { ops: 1 }; // ctx.ops counts the subrequests of this call
  let made = 0; // a call always makes progress, even when the first file is large
  for (const id of ids) {
    const job = await loadJob(env, id); ctx.ops++;
    for (const f of (job && job.files) || []) {
      if (f.st !== "kv") continue;
      if (made && ctx.ops + 2 * (f.parts || 1) + 2 > KV_COPY_OPS) return copyKvReport(DB, out);
      const r = await copyKvFile(env, id, f.fid, ctx);
      made++;
      if (r === "r2") out.copied++;
      else if (r === "lost") out.lost.push(f.name);
    }
  }
  return copyKvReport(DB, out);
}
async function copyKvReport(DB, out) {
  return { copied: out.copied, lost: out.lost, left: await kvFileCount(DB) };
}
async function copyKvFile(env, id, fid, ctx) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const job = await loadJob(env, id); ctx.ops++;
    const f = job && (job.files || []).find((x) => x.fid === fid);
    if (!f || f.st !== "kv") return "gone"; // changed since it was listed
    const to = partStore(env, "r2");
    let complete = true;
    for (let n = 0; n < (f.parts || 1); n++) {
      const data = await env.CASES.get(partKey(id, fid, n), "arrayBuffer"); ctx.ops++;
      if (!data) { complete = false; break; }
      await to.put(partKey(id, fid, n), data); ctx.ops++;
    }
    if (complete) { f.st = "r2"; f.exp = 0; } else f.st = "kv-lost";
    try { await saveJob(env, job, false); ctx.ops++; return complete ? "r2" : "lost"; }
    catch (err) { if (!err.conflict) throw err; await sleep(10 + Math.random() * 50 * (attempt + 1)); }
  }
  throw conflictErr();
}
const jobItem = (id, m) => ({ id, owner: m.o, title: m.t, status: m.s, created: m.c, updated: m.u, lastBy: m.lb, storedMB: m.sz || 0,
  service: m.sv || "", ownerName: m.on || "", trial: !!m.tr, price: m.p ?? null, pay: m.py || "",
  designer: m.d || "", qcBy: m.q || "", stage: m.g || "", ...(m.rv ? { revise: true } : {}), order: normCode(m.oc), orderId: m.oi || 0 });
// (the customer's own list: no price, no payment state)
// (step = the status as the customer follows it: the quality check is a step of its own, without who does it)
const custStep = (status, stage) => (status === "in_design" && (stage === "qc" || stage === "ready") ? "quality" : status);
const ownItem = (id, m) => ({ id, owner: m.o, title: m.t, status: m.s, step: custStep(m.s, m.g), created: m.c, updated: m.u, lastBy: m.lb, storedMB: m.sz || 0,
  service: m.sv || "", ownerName: m.on || "", trial: !!m.tr, order: normCode(m.oc), ...(m.oi ? { oid: m.oi } : {}) });
// how many of D.EIGHT's notes wait for the customer's answer, and when the last one was written (one query for a whole list)
async function withNoteCounts(DB, items) {
  const ids = items.map((x) => x.oid).filter(Boolean);
  if (ids.length) {
    const by = new Map((await rows(DB.prepare(`SELECT order_id, SUM(kind = 'ask' AND done = 0 AND answered = 0) AS ask, COUNT(*) AS n, MAX(at) AS at FROM order_notes
      WHERE order_id IN (SELECT value FROM json_each(?)) AND side = 'd8' AND ok = 1 GROUP BY order_id`).bind(JSON.stringify(ids)))).map((r) => [r.order_id, r]));
    for (const x of items) { const r = by.get(x.oid); if (r) Object.assign(x, { notes: r.n, asks: r.ask || 0, notesAt: r.at || 0 }); }
  }
  for (const x of items) delete x.oid;
  return items;
}

// KV only: each customer's case ids are kept in "own:<email>" so their list needs no KV "list" request
// (the free plan allows 1,000 list requests a day but 100,000 reads).
async function ownerIds(env, email, rebuild) {
  const ids = await env.CASES.get("own:" + email, "json");
  if (Array.isArray(ids) || !rebuild) return Array.isArray(ids) ? ids : [];
  const found = [];
  let cursor;
  do {
    const page = await env.CASES.list({ prefix: "job:", cursor });
    for (const k of page.keys) if ((k.metadata || {}).o === email) found.push({ id: k.name.slice(4), c: k.metadata.c || 0 });
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  const list = found.sort((a, b) => b.c - a.c).map((x) => x.id);
  await env.CASES.put("own:" + email, JSON.stringify(list)); // also stored when empty, so the scan runs once per customer
  return list;
}
// how many cases this customer has sent (for the free trial)
async function ownJobCount(env, email) {
  if (!jobsInD1(env)) return (await ownerIds(env, email, true)).length;
  const DB = await bookDb(env), left = (await kvJobsLeft(env, DB)).filter((k) => k.m.o === email).length;
  const r = await DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE owner = ?").bind(email).first();
  return (r ? r.n : 0) + left;
}
async function listOwnJobs(env, email) {
  let items = [];
  if (jobsInD1(env)) {
    const DB = await bookDb(env), left = (await kvJobsLeft(env, DB)).filter((k) => k.m.o === email);
    items = (await rows(DB.prepare("SELECT id, meta FROM jobs WHERE owner = ? ORDER BY updated DESC LIMIT 500").bind(email))).map((r) => ownItem(r.id, JSON.parse(r.meta)));
    for (const k of left) items.push(ownItem(k.id, k.m));
    await withNoteCounts(DB, items);
  } else {
    const ids = (await ownerIds(env, email, true)).slice(0, 500);
    const got = await Promise.all(ids.map((id) => env.CASES.getWithMetadata("job:" + id)));
    got.forEach((r, i) => { if (r && r.metadata) items.push(ownItem(ids[i], r.metadata)); });
  }
  items.sort((a, b) => b.updated - a.updated);
  return json({ items });
}

async function listJobs(env, owner, who) {
  let items = [];
  if (jobsInD1(env)) {
    // only the rows this person may see are read (a KTV: their own cases and, for QC, cases waiting for any QC)
    const DB = await bookDb(env), left = await kvJobsLeft(env, DB);
    const w = [], a = [];
    if (owner) { w.push("owner = ?"); a.push(owner); }
    if (who && (techOnly(who) || !(who.viaKey || who.can("cases.all") || who.can("cases.assign")))) {
      const me = who.email || "\u0000", or = ["designer = ?", "qc_by = ?"];
      a.push(me, me);
      if (who.can("cases.qc")) or.push("(stage = 'qc' AND qc_by = '')");
      w.push("(" + or.join(" OR ") + ")");
    }
    items = (await rows(DB.prepare(`SELECT id, meta FROM jobs ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY updated DESC LIMIT 5000`).bind(...a)))
      .map((r) => jobItem(r.id, JSON.parse(r.meta)));
    for (const k of left) if (!owner || k.m.o === owner) items.push(jobItem(k.id, k.m));
  } else {
    let cursor;
    do {
      const page = await env.CASES.list({ prefix: "job:", cursor });
      for (const k of page.keys) {
        const m = k.metadata || {};
        if (owner && m.o !== owner) continue;
        items.push(jobItem(k.name.slice(4), m));
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  }
  if (who) {
    // each staff member sees the cases their permissions allow, without fields they may not see
    items = items.filter((j) => staffSees(who, j)).map((j) => {
      if (!who.can("cases.customer")) j.owner = "";
      if (!seesCust(who)) { j.title = mask(j.title, custTerms({ customer_name: j.ownerName })); j.ownerName = ""; }
      if (!who.can("billing.view")) { j.price = null; j.pay = ""; }
      return j;
    });
  }
  items.sort((a, b) => b.updated - a.updated);
  return json({ items });
}

// The case as sent to the browser. Internal AI notes (job.ai), the price and payment
// attempts go only to D.EIGHT; the customer sees just the amount once it is due.
// who = the staff member looking (null for the customer who owns the case).
async function jobView(env, job, who = null) {
  const previews = [];
  for (const pid of job.previews || []) {
    const m = await env.CASES.get("meta:" + pid, "json");
    if (m && m.e > Date.now()) previews.push({ id: pid, label: m.l || "", expires: m.e, url: "/v/" + pid });
  }
  const { ai, payTries, price, due, team, designer, qcBy, stage, qc, revFree, revUsed, needsOrder, revise, ...rest } = job;
  if (rest.order) rest.order = normCode(rest.order);
  // free revisions: the number set for this case; else what Settings say: until the customer approves (open), or the usual
  // number. used = times sent back to design
  const custom = typeof revFree === "number", st = await loadSettings(env);
  rest.rev = { free: custom ? revFree : st.freeRevisions, used: revUsed || 0, custom, open: !custom && st.revOpen !== false };
  rest.files = (rest.files || []).map((f) => (f.st === "r2" && f.exp ? { ...f, exp: 0 } : f)); // R2 files are kept with the case
  const num = (v) => (typeof v === "number" ? v : null);
  if (who) {
    const v = { ...rest, designer: designer || "", qcBy: qcBy || "", stage: stage || "", qc: qc || null, previews, ...(revise ? { revise: 1 } : {}),
      team: who.can("cases.notes") ? team || [] : [] };
    if (who.can("billing.view")) Object.assign(v, { price: num(price), due: num(due), payTries: payTries || [] });
    else { delete v.pay; delete v.paid; }
    if (who.can("ai.use")) v.ai = ai || null;
    if (!who.can("cases.customer")) v.owner = "";
    if (!who.can("cases.chat_read")) v.thread = (v.thread || []).filter((m) => m.by === "system");
    if (!who.can("billing.view")) v.thread = (v.thread || []).filter((m) => !isPayLine(m));
    // what this person can do on the case: the KTV of the case puts up the 3D design and hands over the files (owner's request 2026-12-22)
    v.can = { deliver: jobOut(who, job), input: canAddInput(who) };
    if (!seesCust(who)) { // a KTV or QC: what the work needs, nothing that says who the customer is
      const terms = await jobTerms(env, job), m = (s) => mask(s, terms);
      v.ownerName = "";
      for (const k of ["title", "notes", "material", "shade", "teeth"]) if (v[k]) v[k] = m(v[k]);
      if (v.rx) v.rx = Object.fromEntries(Object.entries(v.rx).map(([k, x]) => [k, typeof x === "string" ? m(x) : x]));
      v.files = v.files.map((f) => (f.kind === "input" ? { ...f, name: m(f.name) } : f));
      v.linkCount = (v.links || []).length; v.links = []; // a shared folder shows its owner's name
      v.thread = (v.thread || []).filter((x) => x.by === "system");
      if (v.ai) v.ai = { ...v.ai, sum: m(v.ai.sum || "") };
    }
    return v;
  }
  // the customer: no internal files, notes or workflow; of the money only the cost the owner typed for them (cost, below)
  for (const k of ["pay", "paid"]) delete rest[k];
  rest.thread = (rest.thread || []).filter((m) => !isPayLine(m));
  rest.updates = [];
  rest.files = (rest.files || []).filter((f) => f.kind !== "design").map(({ by, ...f }) => f);
  // files the team sent from the order's team chat (owner's rule 2026-11-25), downloaded from the customer's order
  rest.sent = [];
  if (job.orderId && env.DB) try {
    const DB = await bookDb(env), base = "/api/my/orders/" + job.orderId + "/files/";
    const [fl, pf, nl, ll, sl] = await DB.batch([DB.prepare(MY_ORDER_FILES).bind(job.orderId),
      DB.prepare("SELECT o.*, c.pay_first AS pay_first FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ?").bind(job.orderId),
      DB.prepare(MY_NOTES).bind(job.orderId), DB.prepare(LOG_SQL).bind(job.orderId), DB.prepare(STEP_SQL).bind(job.orderId)]);
    const ord = (pf.results || [])[0];
    rest.sent = (fl.results || []).map((f) => ({ fid: f.fid, name: f.name, size: f.size, at: f.final_at, url: base + f.fid, ...(f.th ? { thumb: base + f.fid + "/thumb" } : {}) }));
    rest.sentLocked = !!ord && filesLocked(ord, !!ord.pay_first);
    rest.updates = (nl.results || []).map(myNote);
    if (ord) { rest.cost = myCost(ord); rest.log = custLog(ord, ll.results || [], jobLines(job).concat(sl.results || [])); rest.times = stepTimes(rest.log); }
  } catch (err) { console.error("sent files", err && err.message); }
  delete rest.orderId;
  return { ...rest, step: custStep(job.status, stage), previews, assigned: !!designer };
}
// the status lines a case kept in its own thread before the order log (2026-12-22), in the shape orderTimes reads
const jobLines = (job) => (job.thread || []).filter((m) => m.by === "system" && /^status:(?:in_design|review|approved)$/.test(m.text || "")).map((m) => ({ at: m.at, text: "Trạng thái: " + m.text.slice(7).replace("in_design", "design") }));
// who may put the 3D design up for approval and hand over the files of a case: whoever delivers, or the KTV of the case (never QC alone)
const jobOut = (who, job) => who.viaKey || who.can("cases.deliver") || (who.can("cases.design") && !!who.email && job.designer === who.email);
// who may put files into a case for the customer (sent by link or by email): people who see customers
const canAddInput = (who) => who.viaKey || (seesCust(who) && (who.can("orders.edit") || who.can("cases.assign") || who.can("cases.deliver")));
// has the customer got a final file of this case yet? (on the case itself, or sent from its order)
async function hasFinal(env, job) {
  if ((job.files || []).some((f) => f.kind === "output")) return true;
  return !!(env.DB && job.orderId && (await (await bookDb(env)).prepare("SELECT 1 AS x FROM order_files WHERE order_id = ? AND final = 1 LIMIT 1").bind(job.orderId).first()));
}
// the names to blank in this case (its customer record, clinic, doctor and the name of the account that sent it)
async function jobTerms(env, job) {
  let o = null;
  if (env.DB && job.orderId) try { o = await (await bookDb(env)).prepare("SELECT o.clinic, o.doctor, c.name AS customer_name, c.contact AS customer_contact FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ?").bind(job.orderId).first(); } catch {}
  return custTerms({ ...(o || {}), more: [job.ownerName] });
}
const isPayLine = (m) => m.by === "system" && /^pay:/.test(m.text || "");

async function handleJobs(request, env, url, who) {
  const path = url.pathname;
  const method = request.method;
  let m;

  if (path === "/api/my/jobs" && method === "GET") return who.email ? listOwnJobs(env, who.email) : json({ items: [] });

  if (path === "/api/my/jobs" && method === "POST") {
    if (!who.email) return json({ error: "Sign in with Google to send a case." }, 403);
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    // the case code is made by the system; no reference is typed by the customer (the service name stands in for it)
    const title = clip(b.title, 80) || clip(b.service, 60) || "Ca mới";
    const now = Date.now();
    const links = (Array.isArray(b.links) ? b.links : []).map((l) => clip(l, 500)).filter((l) => /^https?:\/\//i.test(l)).slice(0, 5);
    const job = {
      id: newJobId(), owner: who.email, ownerName: clip(who.name, 100),
      title, service: clip(b.service, 60), teeth: clip(b.teeth, 120), numbering: b.numbering === "UNS" ? "UNS" : "FDI",
      material: clip(b.material, 120), shade: clip(b.shade, 40), neededBy: clip(b.neededBy, 20), notes: clip(b.notes, 4000), links,
      rx: cleanRx(b.rx),
      status: "received", created: now, updated: now, lastBy: "client", approvedAt: 0,
      files: [], previews: [], thread: [], price: null, pay: "",
    };
    const taken = async (id) => (jobsInD1(env) && !!(await (await bookDb(env)).prepare("SELECT 1 AS x FROM jobs WHERE id = ?").bind(id).first())) || !!(await env.CASES.get("job:" + id));
    while (await taken(job.id)) job.id = newJobId();
    if ((await ownJobCount(env, who.email)) < TRIAL_CASES && (await loadSettings(env)).autoTrial) { job.trial = true; job.pay = "trial"; }
    await orderForNewJob(env, job);
    await saveJob(env, job, false);
    if (!jobsInD1(env)) { // KV only: the customer's list of case ids
      const own = await ownerIds(env, who.email, false);
      await env.CASES.put("own:" + who.email, JSON.stringify([job.id, ...own.filter((x) => x !== job.id)].slice(0, 2000)));
    }
    return json({ job: await jobView(env, job) }, 201);
  }

  if (path === "/api/my/profile") {
    if (!who.email) return json({ error: "Not signed in with Google." }, 403);
    const key = "user:" + who.email;
    const user = (await env.CASES.get(key, "json")) || { email: who.email, name: who.name, created: Date.now(), last: Date.now() };
    if (method === "GET") return json({ profile: user });
    if (method === "POST") {
      let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
      user.practice = clip(b.practice, 120); user.country = clip(b.country, 60); user.phone = clip(b.phone, 40);
      await env.CASES.put(key, JSON.stringify(user), { metadata: userMeta(user) });
      return json({ profile: user });
    }
  }

  // /api/jobs/<id>[/...]
  m = path.match(/^\/api\/jobs\/([^/]+)(\/.*)?$/);
  if (!m) return json({ error: "Not found." }, 404);
  // A save that lost the race with someone else's save of the same case (D1 version check) is done again on the
  // fresh case, so both changes are kept. Work that must not run twice (a payment page, an AI call) is kept in memo.
  if (method !== "POST" && method !== "DELETE") return caseRequest(request, env, url, who, m, {});
  const raw = method === "POST" ? await request.text() : undefined, memo = {};
  for (let attempt = 0; ; attempt++) {
    try { return await caseRequest(new Request(request.url, { method, headers: request.headers, body: raw }), env, url, who, m, memo); }
    catch (err) {
      if (!(err && err.conflict)) throw err;
      if (attempt >= 5) return json({ error: err.message }, 409);
      await sleep(10 + Math.random() * 50 * (attempt + 1));
    }
  }
}

// Has this case changed? Asked every few seconds while its page is open.
async function caseState(env, who, id) {
  let job;
  if (jobsInD1(env)) { // one small row
    if (!JOB_ID_RE.test(id)) return json({ error: "Case not found." }, 404);
    const r = await (await bookDb(env)).prepare("SELECT owner, designer, qc_by, stage, updated FROM jobs WHERE id = ?").bind(id).first();
    job = r ? { id, owner: r.owner, designer: r.designer, qcBy: r.qc_by, stage: r.stage, updated: r.updated } : null;
  } else job = await loadJob(env, id);
  if (!job) return json({ error: "Case not found." }, 404);
  const isOwner = !!(!who.viaKey && who.email && job.owner === who.email);
  if (!isOwner && !staffSees(who, job)) return json({ error: "Case not found." }, 404);
  return json({ state: { updated: job.updated } });
}

async function caseRequest(request, env, url, who, m, memo) {
  const method = request.method;
  if ((m[2] || "") === "/state" && method === "GET") return caseState(env, who, m[1]);
  const job = await loadJob(env, m[1]);
  // The owner always acts as the customer; staff act as D.EIGHT on the cases their permissions show them.
  // Requests from the admin tools (password header) always act as D.EIGHT.
  const isOwner = !!(job && !who.viaKey && who.email && job.owner === who.email);
  if (!job || !(isOwner || staffSees(who, job))) return json({ error: "Case not found." }, 404);
  const sub = m[2] || "";
  const by = isOwner ? "client" : "admin";
  const viewer = isOwner ? null : who;
  const need = (p) => !isOwner && who.can(p);
  const nope = () => json({ error: "Bạn không có quyền làm việc này." }, 403);
  const actor = who.email || "D.EIGHT";
  const teamNote = (text, kind) => {
    job.team = [...(job.team || []), { by: actor, name: clip(who.name, 80) || actor, text: clip(text, 2000), at: Date.now(), kind: kind || "" }].slice(-300);
  };

  if (sub === "" && method === "GET") return json({ job: await jobView(env, job, viewer) });

  // The chat between the customer and the team is closed (owner's request 2026-12-22): notes instead (order_notes), and what was
  // written before stays readable. The customer answers a note here, approves, or asks for changes (below).
  if ((sub === "/messages" || sub === "/typing" || sub === "/suggest") && method === "POST") return json({ error: isOwner ? "Messages are closed. Please answer the note on this case or contact D.EIGHT on WhatsApp." : "Đã bỏ khung chat với khách. Viết note cho khách trên ca này." }, 410);
  const orderRow = async () => (job.orderId && env.DB ? (await bookDb(env)).prepare(ORDER_SELECT + " WHERE o.id = ?").bind(job.orderId).first() : null);
  const answer = sub.match(/^\/notes\/(\d+)\/reply$/);
  if (answer && method === "POST") {
    if (!isOwner) return json({ error: "Only the customer can answer a note." }, 403);
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const o = await orderRow();
    if (!o) return json({ error: "Note not found." }, 404);
    await clientReply(env, await bookDb(env), o, +answer[1], b.text, who.name, memo);
    await touchJobForFiles(env, job.id, Date.now(), "client");
    return json({ job: await jobView(env, (await loadJob(env, job.id)) || job, viewer) });
  }

  // AI: Vietnamese work summary for the designer (kept on the case until regenerated)
  if (sub === "/summary" && method === "POST") {
    if (!need("ai.use")) return nope();
    const system = "Bạn là trưởng nhóm thiết kế CAD nha khoa của D.EIGHT. Đọc thông tin ca và tin nhắn (thường bằng tiếng Anh) rồi viết bản tóm tắt bằng tiếng Việt cho kỹ thuật viên. " +
      "Trình bày đúng 3 phần, mỗi ý một dòng bắt đầu bằng \"- \":\nTÓM TẮT: loại ca, răng, vật liệu, hạn giao.\nYÊU CẦU THIẾT KẾ: mọi yêu cầu cụ thể của bác sĩ (thông số, hệ implant, kênh vít, tiếp xúc, khớp cắn, thẩm mỹ), kể cả yêu cầu chỉnh sửa trong tin nhắn; ghi rõ yêu cầu mới nhất nếu có thay đổi.\n" +
      "CẦN HỎI LẠI: thông tin còn thiếu hoặc mâu thuẫn (ghi \"- Không có\" nếu đủ).\nGiữ nguyên số răng, số đo, tên hãng. Không bịa thông tin không có trong ca. Viết ngắn gọn.";
    let text;
    const notes = env.DB && job.orderId ? await rows((await bookDb(env)).prepare("SELECT side, kind, vi, en FROM order_notes WHERE order_id = ? ORDER BY id DESC LIMIT 30").bind(job.orderId)) : [];
    try { text = await (memo.ai ||= aiChat(env, [{ role: "system", content: system }, { role: "user", content: caseContext(job, notes.reverse()) }], { maxTokens: 1200, vi: true })); }
    catch (err) { return json({ error: err.message, code: err.code || "" }, err.status || 502); }
    job.ai = { ...(job.ai || {}), sum: text.slice(0, 6000), sumAt: Date.now(), sumUpd: job.updated };
    await saveJob(env, job);
    return json({ summary: seesCust(who) ? job.ai.sum : mask(job.ai.sum, await jobTerms(env, job)), at: job.ai.sumAt });
  }

  // translate one old message for the person viewing it; the result is kept on the message for everyone
  if (sub === "/translate" && method === "POST") {
    if (!isOwner && !(who.can("cases.chat_read") && seesCust(who))) return nope();
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const to = b.to === "vi" ? "vi" : "en";
    const msg = (job.thread || []).find((x) => x.at === b.at && x.by !== "system");
    if (!msg) return json({ error: "Message not found." }, 404);
    if (!(msg.tr && msg.tr[to])) {
      try { msg.tr = { ...(msg.tr || {}), [to]: await (memo.tr ||= translateText(env, msg.text, to)) }; }
      catch (err) { return json({ error: err.message, code: err.code || "" }, err.status || 502); }
      await saveJob(env, job);
    }
    return json({ at: msg.at, to, text: msg.tr[to] });
  }

  if (sub === "/billing" && method === "POST") {
    if (!need("billing.edit")) return nope();
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const price = b.price === null || b.price === "" || b.price === undefined ? null : Math.round(Number(b.price) * 100) / 100;
    if (price !== null && !(price >= 0 && price <= 100000)) return json({ error: "Giá không hợp lệ." }, 400);
    if (!PAY_STATES.includes(b.pay) || (b.pay === "check" && job.pay !== "check")) return json({ error: "Trạng thái thanh toán không hợp lệ." }, 400);
    const due = b.due === null || b.due === "" || b.due === undefined ? null : Math.round(Number(b.due) * 100) / 100;
    if (due !== null && !(due >= 0 && due <= 100000)) return json({ error: "Số tiền cần thu không hợp lệ." }, 400);
    job.price = price; job.due = due; job.trial = !!b.trial;
    if (b.pay === "paid" && job.pay !== "paid") {
      // D.EIGHT has the money: confirms a reported payment, or records one received another way
      payConfirm(job, actor, amountDue(job));
    } else if (b.pay === "due" && job.pay === "check") payReject(job);
    else if (b.pay !== "paid" && b.pay !== "check") { job.pay = b.pay; delete job.paid; }
    job.updated = Date.now(); // (money is not news for the customer: lastBy stays)
    await saveJob(env, job);
    return json({ job: await jobView(env, job, viewer) });
  }

  // D.EIGHT: the money of a payment reported before 2026-12-22 arrived (or did not); nothing new gets reported on the site
  if (sub === "/pay/confirm" && method === "POST") {
    if (!need("billing.edit")) return nope();
    let b; try { b = await request.json(); } catch { b = {}; }
    if (job.pay !== "check") return json({ error: "Ca này không có thanh toán chờ xác nhận." }, 409);
    if (b.ok) payConfirm(job, actor, amountDue(job)); else payReject(job);
    await saveJob(env, job);
    return json({ job: await jobView(env, job, viewer) });
  }

  // assign a designer and a QC reviewer
  if (sub === "/assign" && method === "POST") {
    if (!need("cases.assign")) return nope();
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const pick = async (v) => {
      const email = String(v || "").trim().toLowerCase();
      if (!email) return "";
      return (await staffFor(env, email)) ? email : null;
    };
    // auto: the KTV with the least open work who takes this service
    const d = b.auto ? (memo.d ||= await pickDesigner(env, await bookDb(env), job.service)) : await pick(b.designer), q = b.auto ? job.qcBy || "" : await pick(b.qcBy);
    if (b.auto && !d) return json({ error: "Chưa có KTV nào nhận được ca này. Xem lại Cài đặt › Phân ca tự động." }, 409);
    if (d === null || q === null) return json({ error: "Người được giao phải là nhân sự đang hoạt động." }, 400);
    if (d === (job.designer || "") && q === (job.qcBy || "")) return json({ job: await jobView(env, job, viewer) });
    const now = Date.now();
    job.designer = d; job.qcBy = q;
    if (d && !job.stage) job.stage = "design";
    if (d && job.status === "received") { job.status = "in_design"; job.thread.push({ by: "system", name: "", text: "status:in_design", at: now }); }
    teamNote("assign:" + (d || "-") + "|" + (q || "-"), "assign");
    job.updated = now;
    await saveJob(env, job);
    await syncJobOrder(env, job, { by: actor, name: who.name, text: "Phân công: KTV " + (d || "chưa giao") + " · QC " + (q || "chưa giao") });
    return json({ job: await jobView(env, job, viewer) });
  }

  // internal design workflow: designer sends to QC, QC passes or returns it
  if (sub === "/stage" && method === "POST") {
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const note = clip(b.note, 2000), mine = (e) => !!e && e === who.email;
    if (isOwner) return nope();
    if (b.action === "submit") {
      if (!who.can("cases.design") || !(mine(job.designer) || who.can("cases.all") || who.viaKey)) return nope();
      if (!(job.files || []).some((f) => f.kind === "design")) return json({ error: "Tải file thiết kế lên trước khi gửi QC." }, 409);
      job.stage = "qc"; job.qc = { state: "pending", at: Date.now(), by: "" }; delete job.revise;
      teamNote(note || "", "submit");
    } else if (b.action === "pass" || b.action === "fail") {
      if (!who.can("cases.qc") || !(mine(job.qcBy) || !job.qcBy || who.can("cases.all") || who.viaKey)) return nope();
      if (job.stage !== "qc") return json({ error: "Ca này không ở bước chờ QC." }, 409);
      if (b.action === "fail" && note.length < 3) return json({ error: "Ghi rõ lỗi cần sửa để KTV biết." }, 400);
      if (!job.qcBy && who.email) job.qcBy = who.email;
      job.stage = b.action === "pass" ? "ready" : "fix";
      job.qc = { state: b.action === "pass" ? "passed" : "failed", at: Date.now(), by: actor };
      teamNote(note, b.action === "pass" ? "qc_pass" : "qc_fail");
    } else if (b.action === "reopen") {
      if (!(who.can("cases.assign") || who.can("cases.qc"))) return nope();
      job.stage = job.designer ? "fix" : ""; job.qc = null;
      teamNote(note, "reopen");
    } else return json({ error: "Bad request." }, 400);
    job.updated = Date.now();
    await saveJob(env, job);
    await syncJobOrder(env, job, { by: actor, name: who.name, text: ({ submit: "Gửi QC", pass: "QC đạt", fail: "QC không đạt, trả KTV sửa", reopen: "Mở lại để sửa" })[b.action] + (note ? ": " + note : "") });
    return json({ job: await jobView(env, job, viewer) });
  }

  // internal team notes (never shown to the customer)
  if (sub === "/team" && method === "POST") {
    if (!need("cases.notes")) return nope();
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    if (!clip(b.text, 2000)) return json({ error: "Ghi chú trống." }, 400);
    teamNote(b.text, "note");
    job.updated = Date.now();
    await saveJob(env, job);
    await syncJobOrder(env, job, null);
    return json({ job: await jobView(env, job, viewer) });
  }

  // design files approved by QC become files the customer can download
  if (sub === "/promote" && method === "POST") {
    if (isOwner || !jobOut(who, job)) return nope();
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const fids = new Set(Array.isArray(b.fids) ? b.fids : []);
    let moved = 0;
    for (const f of job.files || []) if (f.kind === "design" && f.st !== "gone" && fids.has(f.fid)) { f.kind = "output"; moved++; }
    if (!moved && !b.deliver) return json({ error: "Chọn ít nhất một file thiết kế." }, 400);
    const now = Date.now(), end = b.deliver || (moved > 0 && job.status === "approved"); // approved + the final files out = delivered
    if (end && !who.can("cases.deliver") && !who.viaKey && !(await hasFinal(env, job))) return json({ error: "Gửi file hoàn chỉnh cho khách trước rồi mới bấm bàn giao." }, 409);
    if (end && job.status !== "delivered") jobDelivered(job, now);
    if (end) job.stage = "done";
    teamNote("deliver:" + moved, "deliver");
    job.updated = now; job.lastBy = "admin";
    await saveJob(env, job);
    await syncJobOrder(env, job, { by: actor, name: who.name, text: moved ? "Giao " + moved + " file thiết kế cho khách" : "Chuyển ca sang Đã giao" });
    return json({ job: await jobView(env, job, viewer) });
  }

  // the customer's decision on the 3D design: approve, or ask for changes {text} (back to the KTV, one revision used)
  if ((sub === "/approve" || sub === "/changes") && method === "POST") {
    if (by !== "client") return json({ error: "Only the customer can approve." }, 403);
    const what = sub.slice(1), text = what === "changes" ? clip((await request.json().catch(() => ({}))).text, CLIENT_NOTE_LEN) : "";
    if (what === "changes" && text.length < 3) return json({ error: "Please describe what to change." }, 400);
    if (job.status !== "review") return json({ error: "This design is not waiting for approval." }, 409);
    const o = await orderRow();
    if (o) await clientDecide(env, await bookDb(env), o, what, text, who.name);
    else { // no order book (KV only): the words stay on the case itself
      const now = Date.now();
      if (what === "changes") { jobAskChanges(job, now); job.thread.push({ by: "client", name: clip(who.name, 100), text, at: now }); } else jobApprove(job, now);
      await saveJob(env, job);
    }
    return json({ job: await jobView(env, (await loadJob(env, job.id)) || job, viewer) });
  }

  // free revisions for this case (the owner decides): { free: number | null (= the usual number), used: number }
  if (sub === "/revisions" && method === "POST") {
    if (!(who.viaKey || need("billing.edit"))) return nope();
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const ok = (n) => Number.isInteger(n) && n >= 0 && n <= REV_MAX;
    if (b.free !== undefined) {
      if (b.free === null || b.free === "") delete job.revFree;
      else if (ok(Number(b.free))) job.revFree = Number(b.free);
      else return json({ error: "Số lần sửa miễn phí phải từ 0 đến " + REV_MAX + "." }, 400);
    }
    if (b.used !== undefined) {
      if (!ok(Number(b.used))) return json({ error: "Số lần đã sửa phải từ 0 đến " + REV_MAX + "." }, 400);
      job.revUsed = Number(b.used);
    }
    teamNote("Sửa miễn phí: " + (typeof job.revFree === "number" ? job.revFree + " lần (riêng ca này)" : "theo mặc định") + ", đã dùng " + (job.revUsed || 0), "rev");
    job.updated = Date.now();
    await saveJob(env, job);
    return json({ job: await jobView(env, job, viewer) });
  }

  if (sub === "/status" && method === "POST") {
    if (!need("cases.status")) return nope();
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    if (!JOB_STATUSES.includes(b.status)) return json({ error: "Trạng thái không hợp lệ." }, 400);
    if (b.status !== job.status) {
      const now = Date.now();
      // sent back to design from review = the customer asked for changes (told us another way): one revision used
      if (job.status === "review" && b.status === "in_design") { job.revUsed = Math.min(REV_MAX, (job.revUsed || 0) + 1); if (job.designer) { job.stage = "fix"; job.revise = 1; job.qc = null; } }
      job.status = b.status; job.updated = now; job.lastBy = "admin";
      if (b.status === "approved" && !job.approvedAt) job.approvedAt = now;
      job.thread.push({ by: "system", name: "", text: "status:" + b.status, at: now });
      await saveJob(env, job);
      await syncJobOrder(env, job, { by: actor, name: who.name, text: "Trạng thái ca: " + b.status });
    }
    return json({ job: await jobView(env, job, viewer) });
  }

  if (sub === "/previews" && method === "POST") {
    if (isOwner || !jobOut(who, job)) return nope();
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    if (!ID_RE.test(b.linkId || "")) return json({ error: "Mã link không hợp lệ." }, 400);
    job.previews = (job.previews || []).filter((p) => p !== b.linkId);
    if (!b.remove) {
      const meta = await env.CASES.get("meta:" + b.linkId, "json");
      if (!meta && !b.trust) return json({ error: "Không tìm thấy link 3D này (link vừa tạo có thể cần khoảng 1 phút)." }, 404);
      job.previews.push(b.linkId);
      if (["received", "needs_info", "in_design"].includes(job.status)) {
        job.status = "review"; delete job.revise;
        job.thread.push({ by: "system", name: "", text: "status:review", at: Date.now() });
      }
      job.lastBy = "admin";
    }
    job.updated = Date.now();
    await saveJob(env, job);
    if (!b.remove) await syncJobOrder(env, job, { by: actor, name: who.name, text: "Gửi bản xem 3D cho khách duyệt" });
    return json({ job: await jobView(env, job, viewer) });
  }

  // direct upload: POST /api/jobs/<id>/files/presign {fid, sizes} → {urls} (one per part), or {urls: null} = send through the Worker
  if (sub === "/files/presign" && method === "POST") {
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const sizes = Array.isArray(b.sizes) ? b.sizes.map((x) => +x) : [];
    if (!FID_RE.test(b.fid || "") || !sizes.length || sizes.length > maxParts(env) || sizes.some((x) => !(x > 0 && x <= CHUNK_MAX))) return json({ error: "Bad request." }, 400);
    if (by === "client" && !["received", "needs_info", "in_design", "review"].includes(job.status)) return json({ error: "This case is closed for new files." }, 409);
    if (by === "admin" && !(who.can("cases.design") || who.can("cases.deliver") || canAddInput(who))) return nope();
    const used = (job.files || []).reduce((t, x) => t + (x.stored || 0), 0);
    if (used + sizes.reduce((t, x) => t + x, 0) > caseMax(env)) return json({ error: "This case has reached its storage limit (" + tooMuch(env) + ")." }, 413);
    const cfg = r2Direct(env);
    return json(cfg ? { urls: await r2PresignParts(cfg, (n) => partKey(job.id, b.fid, n), sizes), expires: PRESIGN_SECONDS } : { urls: null });
  }

  // file chunk upload: PUT /api/jobs/<id>/files/<fid>/<n>
  let f = sub.match(/^\/files\/([A-Za-z0-9]{10})\/(\d{1,2})$/);
  if (f && method === "PUT") {
    const n = +f[2];
    if (n >= maxParts(env)) return json({ error: "File too large." }, 413);
    const len = parseInt(request.headers.get("Content-Length") || "0", 10);
    if (!len) return json({ error: "Empty upload." }, 400);
    if (len > CHUNK_MAX + 1024) return json({ error: "Chunk too large." }, 413);
    if (by === "client" && !["received", "needs_info", "in_design", "review"].includes(job.status)) return json({ error: "This case is closed for new files." }, 409);
    if (by === "admin" && !(who.can("cases.design") || who.can("cases.deliver") || canAddInput(who))) return nope();
    const used = (job.files || []).reduce((t, x) => t + (x.stored || 0), 0);
    if (used + len > caseMax(env)) return json({ error: "This case has reached its storage limit (" + tooMuch(env) + ")." }, 413);
    const data = await request.arrayBuffer();
    await partStore(env, activeStore(env)).put(partKey(job.id, f[1], n), data);
    return json({ ok: true });
  }

  // attach uploaded files: POST /api/jobs/<id>/files  {files:[{fid,name,size,stored,parts,gz}], deliver}
  if (sub === "/files" && method === "POST") {
    let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
    const list = Array.isArray(b.files) ? b.files.slice(0, 30) : [];
    // staff upload internal design files (for QC), final files for the customer, or the customer's own files that came by link or email
    const kind = by === "client" || b.kind === "input" ? "input" : b.kind === "design" ? "design" : "output";
    if (by === "admin" && kind === "input" && !canAddInput(who)) return nope();
    if (kind === "design" && !who.can("cases.design")) return nope();
    if (by === "admin" && (kind === "output" || b.deliver) && !jobOut(who, job)) return nope();
    const now = Date.now(), had = (job.files || []).some((x) => x.kind === "input");
    let added = 0;
    for (const x of list) {
      if (!FID_RE.test(x.fid || "") || (job.files || []).some((y) => y.fid === x.fid)) continue;
      const parts = Math.max(1, Math.min(maxParts(env), parseInt(x.parts, 10) || 1));
      const st = activeStore(env);
      if (!(await partStore(env, st).exists(partKey(job.id, x.fid, parts - 1)))) continue;
      job.files.push({ fid: x.fid, name: clip(x.name, 160) || "file", size: Math.max(0, +x.size || 0), stored: Math.max(0, +x.stored || 0),
        parts, gz: x.gz ? 1 : 0, st, kind, at: now, exp: st === "r2" ? 0 : now + FILE_KEEP_DAYS * DAY_MS, ...(by === "admin" ? { by: actor } : {}) });
      added++;
    }
    if (added || (by === "admin" && b.deliver)) {
      job.updated = now; job.lastBy = by;
      if (kind === "design" && added) teamNote("upload:" + added, "upload");
      const end = by === "admin" && kind === "output" && (b.deliver || (added > 0 && job.status === "approved")); // approved + the final files out = delivered
      if (end && job.status !== "delivered") { const s = job.stage; jobDelivered(job, now); job.stage = s ? "done" : s; }
      // the customer's files are in: the case goes to a KTV by itself (Settings › Phân ca tự động)
      if (job.needsOrder && !job.orderId) await orderForNewJob(env, job);
      const routed = kind === "input" && added ? await routeJob(env, job) : null;
      await saveJob(env, job);
      const ev = routed || (end ? { by: actor, name: who.name, text: "Giao file cho khách" }
        : kind === "input" && added && (had || by === "admin") ? { by: by === "admin" ? actor : "", name: by === "admin" ? who.name : "Khách hàng", text: (by === "admin" ? "Đưa file của khách vào ca: " : "Khách gửi thêm file: ") + added } : null);
      if (by === "admin" || ev) await syncJobOrder(env, job, ev);
    }
    return json({ job: await jobView(env, job, viewer), added });
  }

  // download: GET /api/jobs/<id>/files/<fid>
  f = sub.match(/^\/files\/([A-Za-z0-9]{10})$/);
  if (f && method === "GET") {
    const file = (job.files || []).find((x) => x.fid === f[1]);
    if (!file || (isOwner && file.kind === "design")) return json({ error: "File not found." }, 404);
    if (!isOwner && file.kind === "input" && !who.can("cases.files")) return nope();
    if (file.st === "gone") return json({ error: "This file was removed after the case was delivered. / File này đã được dọn sau khi giao ca." }, 410);
    if (!isOwner && file.kind === "input" && !seesCust(who)) file.name = mask(file.name, await jobTerms(env, job)); // (the case is not saved here)
    const inline = !isOwner && url.searchParams.get("view") === "1" && /\.html?$/i.test(file.name);
    const store = partStore(env, file.st || "kv");
    const first = await store.stream(partKey(job.id, file.fid, 0));
    if (!first) return json({ error: "This file has expired." }, 410);
    const { readable, writable } = new TransformStream();
    (async () => {
      try {
        await first.pipeTo(writable, { preventClose: true });
        for (let i = 1; i < file.parts; i++) {
          const s = await store.stream(partKey(job.id, file.fid, i));
          if (!s) throw new Error("missing part " + i);
          await s.pipeTo(writable, { preventClose: true });
        }
        await writable.close();
      } catch (e) { try { await writable.abort(e); } catch {} }
    })();
    const headers = new Headers(inline ? {
      // exocad scene opened for review: isolated (opaque) origin, like the doctor links
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store",
      "Content-Security-Policy": "sandbox allow-scripts allow-downloads allow-popups allow-modals; frame-ancestors 'self'",
      ...LINK_HEADERS,
    } : {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(file.name),
      "Cache-Control": "private, no-store",
      ...PRIVATE_HEADERS,
    });
    if (file.gz) headers.set("Content-Encoding", "gzip");
    return new Response(readable, { headers, encodeBody: file.gz ? "manual" : "automatic" });
  }

  // delete a file: DELETE /api/jobs/<id>/files/<fid>
  if (f && method === "DELETE") {
    const file = (job.files || []).find((x) => x.fid === f[1]);
    if (!file) return json({ error: "File not found." }, 404);
    if (by === "client" && (file.kind !== "input" || !["received", "needs_info"].includes(job.status))) return json({ error: "Not allowed." }, 403);
    if (by === "admin" && !(who.can("cases.delete") || (["design", "output"].includes(file.kind) && file.by === actor && who.can("cases.design")))) return nope();
    const store = partStore(env, file.st || "kv");
    await Promise.all(Array.from({ length: file.parts }, (_, i) => store.del(partKey(job.id, file.fid, i))));
    job.files = job.files.filter((x) => x.fid !== file.fid);
    job.updated = Date.now();
    await saveJob(env, job);
    return json({ job: await jobView(env, job, viewer) });
  }

  return json({ error: "Not found." }, 404);
}

/* ============================================== Order book (Cloudflare D1 database, binding "DB") */
// The backbone of the workspace: customers (clinics, labs, doctors), product codes, price lists per customer,
// KTV pay rates, orders with their items, redo (R) / next-stage (C) orders, payments and the team chat per order.
// Order code: yymmddxx (date received, Vietnam time; xx = 01, 02… per day, e.g. 26102101). Stage 1 is the plain code;
// the next stage adds C2, then C3…; a redo adds R1, R2…; a redo then its next stage: 26102101R1C2; a redone stage: 26102101C2R1.
// The tables are created automatically the first time the database is used.
// Free plan limits kept in mind: 50 queries per request (bulk work uses json_each), 100 bound values per query.

const DB_VERSION = 13;
const VN_MS = 7 * 3600 * 1000;
const vnDay = (ms) => new Date(ms + VN_MS).toISOString().slice(0, 10);
const dayStart = (day) => Date.parse(day + "T00:00:00Z") - VN_MS;      // 00:00 in Vietnam, as ms
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (d) => DAY_RE.test(d || "") && !isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;
const CODE_RE = /^(\d{2})(\d{2})(\d{2})(\d{2,3})((?:[RC]\d{1,3})*)$/;
// typed codes may still carry the old separators (26/10/21/01, 26-10-21-01): drop them
const normCode = (v) => String(v == null ? "" : v).toUpperCase().replace(/[\s/._-]+/g, "").slice(0, 30);
const PCODE_RE = /^[A-Z0-9][A-Z0-9._-]{0,23}$/;   // product code
const CCODE_RE = /^[A-Z0-9][A-Z0-9._-]{0,15}$/;   // customer code
const ORDER_STATUS = ["new", "design", "qc", "fix", "ready", "review", "revise", "approved", "delivered", "hold", "cancelled"];
const OPEN_STATUS = ORDER_STATUS.filter((s) => s !== "delivered" && s !== "cancelled");
const ORDER_KINDS = ["new", "redo", "continue"];
const CHARGES = ["charge", "free", "warranty"];
const CURRENCIES = ["USD", "VND"];
const CUST_KINDS = ["clinic", "lab", "doctor", "platform", "other"];
const PAY_METHODS = ["paypal", "payoneer", "remitly", "bank", "cash", "deposit", "other"];
const UNIT_KINDS = ["unit", "arch", "case", "hour", "bridge", "set"];
// price levels: '' = list price (MAX, customer_id 0), mid (-2), min (-3)
const TIERS = { "": 0, max: 0, mid: -2, min: -3 };
const tierId = (t) => TIERS[t] || 0;
const cleanTier = (t) => (t === "mid" || t === "min" ? t : "");
const ITEMS_MAX = 40;
const IMG_MAX = 1600 * 1024;

const ucode = (v) => clip(v, 24).toUpperCase().replace(/\s+/g, "");
const numv = (v) => { const n = typeof v === "number" ? v : Number(String(v == null ? "" : v).replace(/[\s,]/g, "")); return Number.isFinite(n) ? n : NaN; };
const rnd = (v, cur) => (cur === "VND" ? Math.round(v) : Math.round(v * 100) / 100);
const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[đĐ]/g, "d").toLowerCase().replace(/\s+/g, " ").trim();
const bookErr = (msg, status = 400) => Object.assign(new Error(msg), { status });
const codeOf = (day, seq) => day.slice(2, 4) + day.slice(5, 7) + day.slice(8, 10) + String(seq).padStart(2, "0");
// stage = the last C number (1 when there is none); kind = what the last letter says
function parseCode(raw) {
  const code = normCode(raw);
  const m = CODE_RE.exec(code);
  if (!m) return null;
  const day = "20" + m[1] + "-" + m[2] + "-" + m[3];
  if (!validDay(day)) return null;
  const suf = m[5] || "";
  const cs = [...suf.matchAll(/C(\d+)/g)];
  if (cs.some((x) => +x[1] < 2) || /R0|C0/.test(suf)) return null;
  return { code, day, seq: +m[4], base: code, root: code.slice(0, code.length - suf.length), suf,
    kind: !suf ? "new" : /R\d+$/.test(suf) ? "redo" : "continue", stage: cs.length ? +cs[cs.length - 1][1] : 1,
    parent: suf ? code.replace(/[RC]\d+$/, "") : "" };
}

const SCHEMA_V1 = [
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'clinic', country TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT 'USD', contact TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', terms TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, auto INTEGER NOT NULL DEFAULT 0, search TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS customer_logins (email TEXT PRIMARY KEY, customer_id INTEGER NOT NULL, at INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS products (code TEXT PRIMARY KEY, name TEXT NOT NULL, name_en TEXT NOT NULL DEFAULT '', grp TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT 'unit', active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS prices (customer_id INTEGER NOT NULL, product TEXT NOT NULL, currency TEXT NOT NULL, price REAL NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (customer_id, product, currency))`,
  `CREATE TABLE IF NOT EXISTS tech_rates (email TEXT NOT NULL, product TEXT NOT NULL, rate REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'VND',
    updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (email, product))`,
  `CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, base TEXT NOT NULL, cday TEXT NOT NULL,
    seq INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'new', parent_id INTEGER, customer_id INTEGER NOT NULL,
    clinic TEXT NOT NULL DEFAULT '', doctor TEXT NOT NULL DEFAULT '', patient TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '',
    service TEXT NOT NULL DEFAULT '', teeth TEXT NOT NULL DEFAULT '', material TEXT NOT NULL DEFAULT '', shade TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'new', designer TEXT NOT NULL DEFAULT '', qc TEXT NOT NULL DEFAULT '',
    received_at INTEGER NOT NULL, day TEXT NOT NULL, due_at INTEGER NOT NULL DEFAULT 0, delivered_at INTEGER NOT NULL DEFAULT 0, dday TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'USD', units REAL NOT NULL DEFAULT 0, subtotal REAL NOT NULL DEFAULT 0, adj_pct REAL NOT NULL DEFAULT 0,
    adj_amount REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, charge TEXT NOT NULL DEFAULT 'charge', paid REAL NOT NULL DEFAULT 0,
    tech_cost REAL NOT NULL DEFAULT 0, tech_currency TEXT NOT NULL DEFAULT '', qc_fails INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'manual', job_id TEXT NOT NULL DEFAULT '', login TEXT NOT NULL DEFAULT '', previews TEXT NOT NULL DEFAULT '[]',
    last_msg_at INTEGER NOT NULL DEFAULT 0, last_msg_by TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, search TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS order_items (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, product TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '', teeth TEXT NOT NULL DEFAULT '', qty REAL NOT NULL DEFAULT 1, price REAL NOT NULL DEFAULT 0,
    amount REAL NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, order_id INTEGER, day TEXT NOT NULL,
    paid_at INTEGER NOT NULL, amount REAL NOT NULL, currency TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'other', ref TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS order_msgs (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'msg', text TEXT NOT NULL DEFAULT '', img TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS order_reads (email TEXT NOT NULL, order_id INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (email, order_id))`,
  `CREATE INDEX IF NOT EXISTS o_day ON orders (day)`,
  `CREATE INDEX IF NOT EXISTS o_dday ON orders (dday)`,
  `CREATE INDEX IF NOT EXISTS o_cust ON orders (customer_id, received_at)`,
  `CREATE INDEX IF NOT EXISTS o_designer ON orders (designer, status)`,
  `CREATE INDEX IF NOT EXISTS o_qc ON orders (qc, status)`,
  `CREATE INDEX IF NOT EXISTS o_status ON orders (status)`,
  `CREATE INDEX IF NOT EXISTS o_cday ON orders (cday, seq)`,
  `CREATE INDEX IF NOT EXISTS o_job ON orders (job_id)`,
  `CREATE INDEX IF NOT EXISTS o_parent ON orders (parent_id)`,
  `CREATE INDEX IF NOT EXISTS o_login ON orders (login)`,
  `CREATE INDEX IF NOT EXISTS i_order ON order_items (order_id)`,
  `CREATE INDEX IF NOT EXISTS pay_cust ON payments (customer_id)`,
  `CREATE INDEX IF NOT EXISTS pay_day ON payments (day)`,
  `CREATE INDEX IF NOT EXISTS msg_order ON order_msgs (order_id, id)`,
];

// v2: codes without "/", patient key + indexes for the "this order is already in the book" check, files in the team chat
const SCHEMA_V2 = [
  `ALTER TABLE orders ADD COLUMN pkey TEXT NOT NULL DEFAULT ''`,
  `CREATE INDEX IF NOT EXISTS o_pkey ON orders (pkey)`,
  `CREATE INDEX IF NOT EXISTS o_ref ON orders (customer_id, ref)`,
  `CREATE INDEX IF NOT EXISTS o_base ON orders (base)`,
  `CREATE TABLE IF NOT EXISTS order_files (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, msg_id INTEGER NOT NULL DEFAULT 0,
    fid TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, stored INTEGER NOT NULL DEFAULT 0, parts INTEGER NOT NULL DEFAULT 1,
    gz INTEGER NOT NULL DEFAULT 0, st TEXT NOT NULL DEFAULT 'kv', by TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS f_order ON order_files (order_id, fid)`,
];
// v3: each customer gets a price level ('' = list price / MAX, 'mid', 'min'); level prices live in prices under customer_id -2 / -3
const SCHEMA_V3 = [`ALTER TABLE customers ADD COLUMN tier TEXT NOT NULL DEFAULT ''`];
// v4: contact messages stopped by the spam checks, kept 30 days for review
const SCHEMA_V4 = [`CREATE TABLE IF NOT EXISTS spam_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, day TEXT NOT NULL, reason TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '', lang TEXT NOT NULL DEFAULT 'en', name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', practice TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '', service TEXT NOT NULL DEFAULT '', message TEXT NOT NULL DEFAULT '', ip_country TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS spam_day ON spam_log (day)`];
async function migrateV4(DB) { for (const sql of SCHEMA_V4) await DB.prepare(sql).run(); }
// v5: portal cases (the whole case as JSON in doc, the list fields in meta, ver = version checked on every save)
const SCHEMA_V5 = [`CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, owner TEXT NOT NULL, designer TEXT NOT NULL DEFAULT '', qc_by TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0,
  ver INTEGER NOT NULL DEFAULT 1, meta TEXT NOT NULL, doc TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS j_owner ON jobs (owner, updated)`,
  `CREATE INDEX IF NOT EXISTS j_designer ON jobs (designer)`,
  `CREATE INDEX IF NOT EXISTS j_qc ON jobs (qc_by)`,
  `CREATE INDEX IF NOT EXISTS j_updated ON jobs (updated)`];
async function migrateV5(DB) { await DB.batch(SCHEMA_V5.map((s) => DB.prepare(s))); }
// who is typing in a case chat: one row per case and side, refreshed while they type
const SCHEMA_V6 = [`CREATE TABLE IF NOT EXISTS typing (job TEXT NOT NULL, side TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (job, side))`];
async function migrateV6(DB) { await DB.batch(SCHEMA_V6.map((s) => DB.prepare(s))); }
// Website assistant: one row per question (address hashed, day), only to count the limits; no question text is kept.
const SCHEMA_V7 = [`CREATE TABLE IF NOT EXISTS assist_hits (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, day TEXT NOT NULL, ip TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS assist_hits_ip ON assist_hits (ip, at)`, `CREATE INDEX IF NOT EXISTS assist_hits_day ON assist_hits (day)`];
async function migrateV7(DB) { await DB.batch(SCHEMA_V7.map((s) => DB.prepare(s))); }
// Customer traits: what staff keep in mind about one customer. Their own table; never copied into an order or a case.
const SCHEMA_V8 = [`CREATE TABLE IF NOT EXISTS customer_traits (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL,
  text TEXT NOT NULL, by TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, updated INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS customer_traits_c ON customer_traits (customer_id, id)`];
async function migrateV8(DB) { await DB.batch(SCHEMA_V8.map((s) => DB.prepare(s))); }
// v9: a small picture (JPEG, base64url) of each 3D file in the team chat, made in the browser from the model
const SCHEMA_V9 = [`ALTER TABLE order_files ADD COLUMN thumb TEXT NOT NULL DEFAULT ''`];
async function migrateV9(DB) {
  for (const sql of SCHEMA_V9) {
    try { await DB.prepare(sql).run(); }
    catch (err) { if (!/duplicate column|already exists/i.test(String(err && err.message))) throw err; }
  }
}
// v10 (owner's rule 2026-11-25): files the team sends to the customer (final = 1) show in the customer portal at once;
// a customer record can say "pay first", then an order's files download only once it is paid
const SCHEMA_V10 = [`ALTER TABLE order_files ADD COLUMN final INTEGER NOT NULL DEFAULT 0`, `ALTER TABLE order_files ADD COLUMN final_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE order_files ADD COLUMN final_by TEXT NOT NULL DEFAULT ''`, `ALTER TABLE customers ADD COLUMN pay_first INTEGER NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS f_final ON order_files (order_id, final)`];
// v12 (owner's request 2026-12-22): notes the KTV writes for the customer about one order, shown on that case in the portal
const SCHEMA_V12 = [`CREATE TABLE IF NOT EXISTS order_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'info',
  vi TEXT NOT NULL, en TEXT NOT NULL DEFAULT '', by TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, updated INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0)`, `CREATE INDEX IF NOT EXISTS order_notes_o ON order_notes (order_id, id)`];
// …and what the owner lets the customer see of the cost of a case, typed by hand (2026-12-22): fee (NULL = not filled in, the
// customer sees nothing), fee_paid, a short line. Kept apart from the order book's own total and payments.
const SCHEMA_V12_FEE = ["fee REAL", "fee_paid REAL NOT NULL DEFAULT 0", "fee_note TEXT NOT NULL DEFAULT ''", "fee_at INTEGER NOT NULL DEFAULT 0"].map((c) => "ALTER TABLE orders ADD COLUMN " + c);
async function migrateV12(DB) {
  await DB.batch(SCHEMA_V12.map((s) => DB.prepare(s)));
  for (const sql of SCHEMA_V12_FEE) {
    try { await DB.prepare(sql).run(); }
    catch (err) { if (!/duplicate column|already exists/i.test(String(err && err.message))) throw err; }
  }
}
// v13 (owner's request 2026-12-22): the whole way of a case without a chat box. order_log = every step an order reached and
// when; order_notes also carries the customer's answers and change requests (side 'client', reply_to), whether a note is
// released to the customer (ok, Settings › noteReview) and when the customer answered it.
const SCHEMA_V13 = [`CREATE TABLE IF NOT EXISTS order_log (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, at INTEGER NOT NULL, st TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS order_log_o ON order_log (order_id, id)`];
const SCHEMA_V13_NOTES = ["side TEXT NOT NULL DEFAULT 'd8'", "reply_to INTEGER NOT NULL DEFAULT 0", "ok INTEGER NOT NULL DEFAULT 1", "answered INTEGER NOT NULL DEFAULT 0"].map((c) => "ALTER TABLE order_notes ADD COLUMN " + c);
async function migrateV13(DB) {
  await DB.batch(SCHEMA_V13.map((s) => DB.prepare(s)));
  for (const sql of SCHEMA_V13_NOTES) {
    try { await DB.prepare(sql).run(); }
    catch (err) { if (!/duplicate column|already exists/i.test(String(err && err.message))) throw err; }
  }
}
// v11 (2026-11-25): "show prices" on the customer record. Not used since 2026-12-22 (no money on the customer's side); the column stays.
const SCHEMA_V11 = [`ALTER TABLE customers ADD COLUMN show_prices INTEGER NOT NULL DEFAULT 0`];
async function migrateV11(DB) {
  for (const sql of SCHEMA_V11) {
    try { await DB.prepare(sql).run(); }
    catch (err) { if (!/duplicate column|already exists/i.test(String(err && err.message))) throw err; }
  }
}
async function migrateV10(DB) {
  for (const sql of SCHEMA_V10) {
    try { await DB.prepare(sql).run(); }
    catch (err) { if (!/duplicate column|already exists/i.test(String(err && err.message))) throw err; }
  }
}
async function migrateV3(DB) {
  for (const sql of SCHEMA_V3) {
    try { await DB.prepare(sql).run(); }
    catch (err) { if (!/duplicate column|already exists/i.test(String(err && err.message))) throw err; }
  }
}
async function migrateV2(DB) {
  for (const sql of SCHEMA_V2) {
    try { await DB.prepare(sql).run(); }
    catch (err) { if (!/duplicate column|already exists/i.test(String(err && err.message))) throw err; }
  }
  // old codes 26/10/21/01 → 26102101; base = the code of stage 1 (yymmddxx); patient key for the duplicate check
  const list = await rows(DB.prepare("SELECT id, code, patient, ref, doctor, clinic FROM orders WHERE code LIKE '%/%' OR pkey = '' AND patient != ''"));
  if (list.length) try {
    const fix = list.map((o) => { const code = normCode(o.code), pc = parseCode(code); return { id: o.id, code, base: pc ? pc.root : code, pkey: fold(o.patient), search: searchText({ ...o, code }) }; });
    for (let i = 0; i < fix.length; i += 500) {
      await DB.prepare(`UPDATE orders SET code = json_extract(j.value, '$.code'), base = json_extract(j.value, '$.base'), pkey = json_extract(j.value, '$.pkey'),
        search = json_extract(j.value, '$.search') FROM json_each(?) j WHERE orders.id = json_extract(j.value, '$.id')`).bind(JSON.stringify(fix.slice(i, i + 500))).run();
    }
  } catch (err) { console.error("order code migration", err && err.message); }
}
let DB_SCHEMA_OK = 0;
const noDb = () => bookErr("Chưa kết nối cơ sở dữ liệu. Trong Cloudflare: Workers & Pages › d8-3d › Settings › Production › Bindings, thêm D1 database (tên biến DB, chọn d8-db), rồi Retry deployment bản Production.", 503);
async function bookDb(env) {
  if (!env.DB) throw Object.assign(noDb(), { code: "no_db" });
  if (DB_SCHEMA_OK !== DB_VERSION) {
    let v = 0;
    try { const r = await env.DB.prepare("SELECT v FROM meta WHERE k = 'schema'").first(); v = r ? +r.v : 0; } catch { v = 0; }
    if (v < 1) await env.DB.batch(SCHEMA_V1.map((s) => env.DB.prepare(s)));
    if (v < 2) await migrateV2(env.DB);
    if (v < 3) await migrateV3(env.DB);
    if (v < 4) await migrateV4(env.DB);
    if (v < 5) await migrateV5(env.DB);
    if (v < 6) await migrateV6(env.DB);
    if (v < 7) await migrateV7(env.DB);
    if (v < 8) await migrateV8(env.DB);
    if (v < 9) await migrateV9(env.DB);
    if (v < 10) await migrateV10(env.DB);
    if (v < 11) await migrateV11(env.DB);
    if (v < 12) await migrateV12(env.DB);
    if (v < 13) await migrateV13(env.DB);
    if (v < DB_VERSION) await env.DB.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('schema', ?)").bind(String(DB_VERSION)).run();
    DB_SCHEMA_OK = DB_VERSION;
  }
  return env.DB;
}
const rows = async (stmt) => (await stmt.all()).results || [];

// INSERT … SELECT from a JSON array: many rows in one query (the free plan allows 50 queries per request).
function jsonInsert(DB, table, cols, list, tail = "") {
  const sel = cols.map((c) => `json_extract(value, '$.${c}')`).join(", ");
  return DB.prepare(`INSERT INTO ${table} (${cols.join(", ")}) SELECT ${sel} FROM json_each(?) ${tail}`).bind(JSON.stringify(list));
}
// One new order with the next number of its day (yymmdd + 01, 02…), worked out inside the INSERT itself: the database runs
// one write at a time, so orders saved at the same moment (several staff, portal cases arriving together) never get the
// same code and no number is skipped. o carries every column; code, base and seq are filled in here, o.search holds the
// searchable text without the code. Use "RETURNING id, code".
function insertNextCode(DB, cols, o, tail = "") {
  const pre = o.cday.slice(2, 4) + o.cday.slice(5, 7) + o.cday.slice(8, 10);
  const x = (c) => (c === "seq" ? "n.s" : c === "code" || c === "base" ? "n.code"
    : c === "search" ? "n.code || CASE WHEN json_extract(value, '$.search') = '' THEN '' ELSE ' ' || json_extract(value, '$.search') END"
    : `json_extract(value, '$.${c}')`);
  return DB.prepare(`INSERT INTO orders (${cols.join(", ")}) SELECT ${cols.map(x).join(", ")} FROM json_each(?)
    JOIN (SELECT s, ? || CASE WHEN s < 10 THEN '0' ELSE '' END || s AS code FROM (SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM orders WHERE cday = ? AND kind = 'new')) n ${tail}`)
    .bind(JSON.stringify([o]), pre, o.cday);
}

/* ---- settings (KV, work without the database) */
// revOpen (owner's rule 2026-11-11): revisions are free until the customer approves; off = the fixed number freeRevisions.
// proofCases / quotes: what the homepage may show as proof (cases designed, customers' own words); empty = that part stays hidden.
// autoAssign / routing (owner's request 2026-12-22): a portal case with its files goes to a KTV by itself; routing says per KTV
// (email) which services they take (none listed = all), how many open orders at most (0 = no limit), or off = not automatic.
// noteReview: a KTV's note waits for the owner before the customer sees it. cleanDays: scans and working files of an order are
// deleted that many days after delivery (0 = never; final files, notes and the prescription always stay).
const SETTINGS_DEFAULT = { autoAssign: true, routing: {}, noteReview: false, cleanDays: 0, autoTrial: false, spamWords: "", blockEmails: "", siteHost: "", freeRevisions: 2, revOpen: true, proofCases: 0, quotes: [] };
const QUOTES_MAX = 3;
// how long a design takes, counted from a complete case (owner's rule 2026-11-11; cases come in 24/7). The pages carry the same figures.
const TURNAROUND = { single: "6–8", arch: "8–12" };
const REV_MAX = 20; // free revisions: the owner sets the usual number (Settings) and can change it per case
async function loadSettings(env) {
  const c = cacheGet("@settings");
  if (c) return c.v;
  const s = { ...SETTINGS_DEFAULT, ...((await env.CASES.get("cfg:settings", "json")) || {}) };
  delete s.onlinePay; // saved by the site before 2026-12-22, when payment was taken off it
  staffCache.set("@settings", { at: Date.now(), v: s });
  return s;
}

/* ---- who may see what */
const canMoney = (who) => who.viaKey || who.can("billing.view");
function orderScope(who) {
  if (who.viaKey || (who.can("orders.view") && !techOnly(who))) return { sql: "1 = 1", args: [] };
  const parts = ["o.designer = ?", "o.qc = ?"], args = [who.email, who.email];
  if (who.can("cases.qc")) parts.push("(o.status = 'qc' AND o.qc = '')");
  return { sql: "(" + parts.join(" OR ") + ")", args };
}
function seesOrder(who, o) {
  if (who.viaKey || (who.can("orders.view") && !techOnly(who))) return true;
  if (!who.email) return false;
  return o.designer === who.email || o.qc === who.email || (who.can("cases.qc") && o.status === "qc" && !o.qc);
}
// Files for the customer (owner's rule 2026-11-25): the KTV of the order, or whoever may deliver, sends a team-chat file to the
// customer; it shows in the customer portal at once. The team chat, the staff and every other file stay internal.
const canSendFiles = (who, o) => who.viaKey || who.can("cases.deliver") || (who.can("cases.design") && !!who.email && o.designer === who.email);
// "Pay first" on the customer record: the files of an order download only once its total is covered in the order book
// (also for an order from a portal case: nothing is paid on the site since 2026-12-22).
const filesLocked = (o, payFirst) => !!payFirst && o.status !== "cancelled" && o.charge === "charge" && o.total - o.paid > 0.004;

/* ---- notes for the customer (owner's request 2026-12-22): the KTV writes what the customer should know about a case in a box
   of its own on the order; the customer reads it on that case in the portal, always from "D.EIGHT". kind: "ask" = we need
   the customer's answer (open until marked done), "info" = for their information. The KTV and the customer stay apart: the
   customer never gets a name, and a note from someone who may not message customers cannot carry a way to contact them. */
const NOTES_MAX = 40, NOTE_LEN = 1200;
const canNote = (who, o) => canSendFiles(who, o) || who.can("cases.chat");
const freeNote = (who) => who.viaKey || who.can("cases.chat") || who.can("cases.deliver");
const MY_NOTES = "SELECT id, side, kind, reply_to, vi, en, at, updated, done, answered FROM order_notes WHERE order_id = ? AND ok = 1 ORDER BY id DESC";
const myNote = (n) => ({ id: n.id, side: n.side, kind: n.kind, vi: n.vi, en: n.en || n.vi, at: n.at, updated: n.updated, done: !!n.done, answered: n.answered || 0, ...(n.reply_to ? { to: n.reply_to } : {}) });
// Without a chat box the customer has three controlled ways to write on a case: answer a note that asks something, ask for changes
// when the 3D design waits for approval, and add files. What they write reaches the KTV with contacts and names blanked (mask).
const REPLY_MAX = 6, CLIENT_NOTE_LEN = 2000;
const VI_LETTERS = /[ăâđêôơưĂÂĐÊÔƠƯạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/;
async function toVi(env, text) {
  if (VI_LETTERS.test(text)) return text;
  try { return clip(await translateText(env, text, "vi"), CLIENT_NOTE_LEN * 2) || text; } catch { return text; }
}
// kind 'answer' (to a note) or 'change' (asked for at the 3D review); o = the order with its customer (ORDER_SELECT)
// from = the name on the account that wrote it (kept with the note for the owner, blanked for the KTV)
function clientNoteStmts(DB, o, kind, text, vi, to, now, from = "") {
  const seen = mask(vi, custTerms({ ...o, more: [from] }));
  return [DB.prepare("INSERT INTO order_notes (order_id, kind, vi, en, by, name, at, updated, done, side, reply_to) VALUES (?, ?, ?, ?, 'client', ?, ?, ?, 0, 'client', ?)").bind(o.id, kind, vi, text, clip(from, 80), now, now, to || 0),
    ...(to ? [DB.prepare("UPDATE order_notes SET answered = ?, updated = ? WHERE id = ?").bind(now, now, to)] : []),
    ...chatSys(DB, o.id, "", "Khách hàng", (kind === "change" ? "Khách yêu cầu sửa: " : "Khách trả lời note: ") + seen, now)];
}
async function clientReply(env, DB, o, nid, text, from, memo = {}) {
  const t = clip(text, CLIENT_NOTE_LEN);
  if (t.length < 2) throw bookErr("Please write your answer.");
  const n = await DB.prepare("SELECT id, done, (SELECT COUNT(*) FROM order_notes r WHERE r.reply_to = n.id) AS c FROM order_notes n WHERE id = ? AND order_id = ? AND side = 'd8' AND kind = 'ask' AND ok = 1").bind(nid, o.id).first();
  if (!n) throw bookErr("Note not found.", 404);
  if (n.done) throw bookErr("This note is already resolved.", 409);
  if (n.c >= REPLY_MAX) throw bookErr("This note already has several answers. Please message D.EIGHT on WhatsApp.", 409);
  await DB.batch(clientNoteStmts(DB, o, "answer", t, await (memo.vi ||= toVi(env, t)), nid, Date.now(), from));
}
// the portal case behind an order: back to the KTV with one more revision used
function jobAskChanges(job, now) {
  job.revUsed = Math.min(REV_MAX, (job.revUsed || 0) + 1);
  job.status = "in_design"; job.stage = job.designer ? "fix" : ""; job.revise = 1; job.qc = null;
  job.thread.push({ by: "system", name: "", text: "status:in_design", at: now });
  job.updated = now; job.lastBy = "client";
}
function jobApprove(job, now) {
  job.status = "approved"; job.approvedAt = now; job.updated = now; job.lastBy = "client";
  job.thread.push({ by: "system", name: "", text: "status:approved", at: now });
}
const notWaiting = () => bookErr("This design is not waiting for approval.", 409);
// approve / ask for changes on the order page (orders entered by the team, or a portal case opened by another account of the lab)
async function clientDecide(env, DB, o, what, text, from) {
  const t = clip(text, CLIENT_NOTE_LEN), now = Date.now(), change = what === "changes";
  if (change && t.length < 3) throw bookErr("Please describe what to change.");
  const vi = change ? await toVi(env, t) : "";
  if (o.job_id) {
    let bad = false;
    const job = await updateJob(env, o.job_id, (j) => { bad = j.status !== "review"; if (bad) return false; if (change) jobAskChanges(j, now); else jobApprove(j, now); });
    if (!job || bad) throw notWaiting();
    await syncJobOrder(env, job, change ? null : { by: "", name: "Khách hàng", text: "Khách đã duyệt thiết kế" });
  } else {
    const st = change ? "revise" : "approved";
    const r = await DB.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND status = 'review'").bind(st, now, o.id).run();
    if (!r.meta || !r.meta.changes) throw notWaiting();
    await DB.batch([logSt(DB, o.id, st, now), ...(change ? [] : chatSys(DB, o.id, "", "Khách hàng", "Khách đã duyệt thiết kế", now))]);
  }
  if (change) await DB.batch(clientNoteStmts(DB, o, "change", t, vi, 0, now, from));
}
// The customer approved and the final files are out: the order is delivered, nobody has to press a button.
async function autoDeliver(env, DB, o, actor, actorName, now) {
  if (o.job_id) {
    let done = false;
    const job = await updateJob(env, o.job_id, (j) => { done = j.status === "approved"; if (!done) return false; jobDelivered(j, now); });
    if (job && done) await syncJobOrder(env, job, { by: actor, name: actorName, text: "Đã giao file" });
    return done;
  }
  const r = await DB.prepare("UPDATE orders SET status = 'delivered', delivered_at = ?, dday = ?, updated_at = ? WHERE id = ? AND status = 'approved'").bind(now, vnDay(now), now, o.id).run();
  const done = !!(r.meta && r.meta.changes);
  if (done) await DB.batch([logSt(DB, o.id, "delivered", now), ...chatSys(DB, o.id, actor, actorName, "Đã giao file", now + 2)]);
  return done;
}
function jobDelivered(job, now) {
  job.status = "delivered"; job.stage = "done"; delete job.revise;
  job.thread.push({ by: "system", name: "", text: "status:delivered", at: now });
  job.updated = now; job.lastBy = "admin";
}

/* ---- what a KTV or QC must not read (owner's rule 2026-12-22): the customer's name, clinic, doctor and contacts are taken out of
   everything the customer typed or named: instructions, references, answers, file names. Staff who may see customers read it as is. */
const TRADE = /^(?:dental|dentist|dentists|dentistry|clinic|clinics|lab|labs|labo|laboratory|studio|center|centre|office|group|smile|smiles|orthodontics|prosthodontics|nha|khoa|phòng|khám|viện|trung|tâm)$/iu;
const PLAIN_WORDS = new Set(("dental dentist dentistry dentists clinic clinics laboratory labo studio office center centre group family smile smiles design designs digital implant implants " +
  "crown crowns bridge bite upper lower shade molar tooth teeth arch scan scans model models guide zirconia ceramic ceramics emax titanium precision perfect white bright modern advanced care health " +
  "oral surgery doctor khoa phòng khám bệnh viện trung tâm nụ cười răng thẩm mỹ quốc tế with from main street point north south east west central valley park city hills spring best first total " +
  "complete premier elite quality contact natural creative front desk admin info team account support order orders case cases esthetic esthetics aesthetic aesthetics cosmetic professional general specialist orthodontics prosthodontics " +
  "nguyễn nguyen trần tran phạm pham hoàng hoang huỳnh huynh phan đặng dang dương duong trương truong đinh dinh trịnh trinh").split(" "));
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const flat = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
// The whole name in any writing (with or without accents, spaces, _ or -), and each word of it that is a name of its own.
// A word of a business name is only taken where it is written with a capital ("Harbor", not "harbor").
function custTerms(o) {
  const out = [], seen = new Set();
  const add = (words, x) => { const k = words.join(" ").toLowerCase() + "|" + (x.word || ""); if (!seen.has(k)) { seen.add(k); out.push({ re: new RegExp(words.map(reEsc).join("[\\s_.\\-]*"), "giu"), ...x }); } };
  for (const src of [o.customer_name, o.clinic, o.doctor, o.customer_contact, o.sender_name, ...(o.more || [])]) {
    const words = String(src || "").normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter(Boolean), trade = words.some((w) => TRADE.test(w));
    const own = words.filter((w) => !/^(?:dr|dds|dmd|bs|the|and|of|lab|labs|nha|inc|llc|ltd|co|pty)$/i.test(w));
    for (const list of [own, own.map(flat)]) {
      for (let n = list.length; n > 1; n--) if (list.slice(0, n).join("").length >= 6) add(list.slice(0, n), {}); // "Harbor Smiles Dental", "HarborSmiles"
      for (const w of list) if (w.length >= 4 && !/^\d+$/.test(w) && !PLAIN_WORDS.has(w.toLowerCase())) add([w], { word: trade ? "cap" : "any" });
    }
  }
  return out;
}
function mask(text, terms) {
  let t = String(text == null ? "" : text).normalize("NFC");
  if (!t) return t;
  t = t.replace(/[^\s@<>()"']+@[^\s@<>()"']+\.[a-z]{2,}/gi, "[đã ẩn]").replace(/https?:\/\/\S+|\bwww\.\S+/gi, "[link đã ẩn]")
    .replace(/\+\s?\d[\d\s().-]{7,}\d|(?<![\d.,])0\d{2,3}[\s.-]?\d{3}[\s.-]?\d{3,4}(?!\d)|(?<!\d)\(\d{3}\)\s?\d{3}[\s.-]?\d{4}(?!\d)|(?<!\d)\d{3}[.-]\d{3}[.-]\d{4}(?!\d)/g, "[số đã ẩn]");
  // one word: "Jake", "jake_upper", "JakeUpper", "DrJake"; never a piece of a longer word
  for (const { re, word } of terms) t = t.replace(re, (m, at, all) => {
    if (word) {
      const before = all.slice(Math.max(0, at - 3), at), cap = /^\p{Lu}/u.test(m);
      if (word === "cap" && !cap) return m;
      if (/^\p{Ll}/u.test(all.slice(at + m.length)) && !/\p{Lu}$/u.test(m)) return m;
      if (/\p{L}$/u.test(before) && !(cap && /\p{Ll}$/u.test(before)) && !/(?:^|\P{L})dr$/iu.test(before)) return m;
    }
    return "[khách]";
  });
  return t;
}
function contactIn(text) {
  const t = String(text || "");
  if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(t)) return "địa chỉ email";
  if (/https?:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|net|org|vn|io|me|co|app|link|info|biz|site|online)\b/i.test(t)) return "đường link";
  if (/\b(?:zalo|whats\s?app|telegram|viber|wechat|messenger|facebook|instagram|skype|line id)\b/i.test(t)) return "tên ứng dụng nhắn tin";
  // a phone number: +84 …, 0xxx xxx xxx, or 10 digits and more in one piece (tooth lists and measurements are left alone)
  if (/\+\s?\d[\d\s().-]{7,}\d/.test(t) || /(?:^|[^\d.,])0\d{2,3}[\s.-]?\d{3}[\s.-]?\d{3,4}(?!\d)/.test(t) || /\d{10,}/.test(t)) return "số điện thoại";
  return "";
}
// a file sent for an order that came from a portal case: the case shows it, so the case counts as updated by D.EIGHT
// (the customer's list says "New update" and an open case page redraws with the file)
async function touchJobForFiles(env, jobId, now, by = "admin") {
  if (!jobId) return;
  try { await updateJob(env, jobId, (j) => { j.updated = Math.max(now, (j.updated || 0) + 1); j.lastBy = by; }); }
  catch (err) { console.error("touch case", jobId, err && err.message); }
}
// a stored file (parts in KV or R2, maybe gzip) as one download
async function partsResponse(env, f, keyOf) {
  if (f.st === "gone") return json({ error: "File này đã được dọn sau khi giao ca. / This file was removed after the case was delivered." }, 410);
  const store = partStore(env, f.st || "kv");
  const first = await store.stream(keyOf(0));
  if (!first) return json({ error: "File đã hết hạn lưu." }, 410);
  const { readable, writable } = new TransformStream();
  (async () => {
    try {
      await first.pipeTo(writable, { preventClose: true });
      for (let i = 1; i < f.parts; i++) { const s2 = await store.stream(keyOf(i)); if (!s2) throw new Error("missing part " + i); await s2.pipeTo(writable, { preventClose: true }); }
      await writable.close();
    } catch (e) { try { await writable.abort(e); } catch {} }
  })();
  const headers = new Headers({ "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(f.name),
    "Cache-Control": "private, no-store", ...PRIVATE_HEADERS });
  if (f.gz) headers.set("Content-Encoding", "gzip");
  return new Response(readable, { headers, encodeBody: f.gz ? "manual" : "automatic" });
}

/* ---- the customer's orders (portal): every Google account linked to the customer record sees the orders of that lab or
   clinic and downloads the files the team sent. An order that came from a portal case shows as that case to the account
   that sent it, and as an order to the other accounts of the customer. */
// (ready = passed QC, not yet put to the doctor: still "quality check" for the customer)
// (owner's request 2026-12-22: the customer follows every step, the quality check included; who checks and what they said stays internal)
const MY_ORDER_STATUS = { new: "received", design: "in_design", fix: "in_design", revise: "in_design", qc: "quality", ready: "quality", review: "review",
  approved: "approved", delivered: "delivered", hold: "needs_info", cancelled: "cancelled" };
const myOrderRow = (o) => ({ id: o.id, code: o.code, title: o.ref || o.patient || "", patient: o.patient, ref: o.ref, service: o.service,
  status: MY_ORDER_STATUS[o.status] || "received", received: o.received_at, delivered: o.delivered_at || 0,
  updated: Math.max(o.updated_at || 0, o.files_at || 0), files: o.files || 0, filesAt: o.files_at || 0 });
const MY_ORDER_FILES = "SELECT fid, name, size, final_at, thumb != '' AS th FROM order_files WHERE order_id = ? AND final = 1 ORDER BY final_at, id";
// The cost of a case as the customer sees it (owner's rule 2026-12-22): only what the owner typed for that case, never worked
// out from the price lists or the order book; null until it is filled in.
const myCost = (o) => (o.fee === null || o.fee === undefined ? null : { fee: o.fee, paid: o.fee_paid || 0, due: rnd(Math.max(0, o.fee - (o.fee_paid || 0)), o.currency), currency: o.currency, note: o.fee_note || "" });
// all of them together, per currency
function costSums(list) {
  const by = new Map();
  for (const c of list) {
    const s = by.get(c.currency) || { currency: c.currency, n: 0, fee: 0, paid: 0, due: 0 };
    s.n++; for (const k of ["fee", "paid", "due"]) s[k] = rnd(s[k] + c[k], c.currency);
    by.set(c.currency, s);
  }
  return [...by.values()];
}
const COST_SQL = "SELECT id, code, status, patient, ref, service, received_at, currency, fee, fee_paid, fee_note, job_id, login FROM orders WHERE customer_id = ? AND fee IS NOT NULL AND status != 'cancelled' ORDER BY received_at DESC, id DESC LIMIT 1000";
// When an order reached each step the customer sees, from the order's own log (last time each one happened).
const STEP_LINES = [["in_design", /^(?:Bắt đầu thiết kế|Giao KTV: \S+@|Trạng thái: design)/], ["review", /^(?:Gửi bác sĩ duyệt|Gửi bản xem 3D cho bác sĩ|Trạng thái: review)/],
  ["approved", /^(?:Bác sĩ đã duyệt|Trạng thái: approved)/]];
function orderTimes(o, lines) {
  const out = { received: o.received_at };
  for (const l of lines) for (const [k, re] of STEP_LINES) if (re.test(l.text) && !(k === "in_design" && out[k])) out[k] = l.at;
  if (o.delivered_at) out.delivered = o.delivered_at;
  return out;
}
// one more step of an order (written only when it differs from the last one)
const logSt = (DB, id, st, now) => DB.prepare("INSERT INTO order_log (order_id, at, st) SELECT ?1, ?2, ?3 WHERE COALESCE((SELECT st FROM order_log WHERE order_id = ?1 ORDER BY id DESC LIMIT 1), '') != ?3").bind(id, now, st);
const LOG_SQL = "SELECT at, st FROM order_log WHERE order_id = ? ORDER BY id LIMIT 200";
// The order's way as the customer reads it: every step with its time, a round of changes included. Orders from before the log
// (2026-12-22) are filled in from the team chat's own lines.
function custLog(o, log, lines) {
  const out = [{ st: "received", at: o.received_at }], first = log.length ? log[0].at : Infinity, old = orderTimes(o, lines);
  for (const k of ["in_design", "review", "approved", "delivered"]) if (old[k] && old[k] < first) out.push({ st: k, at: old[k] });
  out.sort((a, b) => (a.st === "received" ? -1 : b.st === "received" ? 1 : a.at - b.at));
  for (const l of log) {
    const st = l.st === "revise" ? "changes" : MY_ORDER_STATUS[l.st];
    if (!st || st === "received" || out[out.length - 1].st === st) continue;
    out.push({ st, at: l.at });
  }
  const last = out[out.length - 1];
  if (last.st === "delivered" && o.delivered_at) last.at = o.delivered_at; // the delivery day may have been typed in
  return out;
}
const stepTimes = (log) => { const t = {}; for (const l of log) if (!(l.st === "in_design" && t.in_design)) t[l.st] = l.at; return t; };
const STEP_SQL = `SELECT at, text FROM order_msgs WHERE order_id = ? AND kind = 'sys' AND (text LIKE 'Bắt đầu%' OR text LIKE 'Giao KTV%' OR text LIKE 'Gửi b%' OR text LIKE 'Bác sĩ đã%' OR text LIKE 'Trạng thái%') ORDER BY id LIMIT 200`;
// What the customer can do on one of their orders: POST /<id>/approve, /changes {text}, /notes/<nid>/reply {text}, and add files
// (/files/presign, PUT /files/<fid>/<n>, /files {files}) while the design is not approved yet. Nothing else can be written.
async function myOrderWrite(request, env, email, sub, from) {
  const m = sub.match(/^\/(\d+)\/(?:(approve|changes)|notes\/(\d+)\/reply|files(?:\/(presign)|\/([A-Za-z0-9]{10})\/(\d{1,2}))?)$/);
  if (!m || !email || !env.DB) return json({ error: m ? "Order not found." : "Method not allowed." }, m ? 404 : 405);
  const put = !!m[5];
  if (request.method !== (put ? "PUT" : "POST")) return json({ error: "Method not allowed." }, 405);
  const DB = await bookDb(env), id = +m[1], now = Date.now();
  const o = await DB.prepare(ORDER_SELECT + " WHERE o.id = ? AND o.status != 'cancelled' AND (o.customer_id IN (SELECT customer_id FROM customer_logins WHERE email = ?) OR (o.login != '' AND o.login = ?))").bind(id, email, email).first();
  if (!o) return json({ error: "Order not found." }, 404);
  const body = async () => { try { return await request.json(); } catch { throw bookErr("Bad request."); } };
  if (m[2]) { await clientDecide(env, DB, o, m[2], m[2] === "changes" ? (await body()).text : "", from); return json({ ok: true }); }
  if (m[3]) { await clientReply(env, DB, o, +m[3], (await body()).text, from); await touchJobForFiles(env, o.job_id, now, "client"); return json({ ok: true }); }
  if (["approved", "delivered"].includes(o.status)) return json({ error: "This case is closed for new files." }, 409);
  if (put) return putOrderPart(request, env, DB, id, m[5], +m[6]);
  if (m[4]) return presignOrder(env, DB, id, await body());
  const files = await stagedFiles(env, id, (await body()).files, "client", now);
  if (!files.length) return json({ error: "Upload failed. Please try again." }, 400);
  await attachOrderFiles(DB, id, files, { by: "", name: "Khách hàng", text: "Khách gửi thêm " + files.length + " file", now });
  await touchJobForFiles(env, o.job_id, now, "client");
  return json({ ok: true, files: files.length });
}
// files of an order, the same steps for staff and customer: sign the parts, take a part, list what arrived, attach
async function orderRoom(env, DB, id, more) {
  const used = await DB.prepare("SELECT COALESCE(SUM(stored), 0) AS n FROM order_files WHERE order_id = ?").bind(id).first();
  return used.n + more <= caseMax(env);
}
const fullErr = (env) => json({ error: "Đơn này đã dùng hết " + tooMuch(env) + " cho file. / This order has reached its " + tooMuch(env) + " file limit." }, 413);
async function presignOrder(env, DB, id, b) {
  const sizes = Array.isArray(b.sizes) ? b.sizes.map((x) => +x) : [];
  if (!FID_RE.test(b.fid || "") || !sizes.length || sizes.length > maxParts(env) || sizes.some((x) => !(x > 0 && x <= CHUNK_MAX))) return json({ error: "Bad request." }, 400);
  if (!(await orderRoom(env, DB, id, sizes.reduce((t, x) => t + x, 0)))) return fullErr(env);
  const cfg = r2Direct(env);
  return json(cfg ? { urls: await r2PresignParts(cfg, (n) => orderPartKey(id, b.fid, n), sizes), expires: PRESIGN_SECONDS } : { urls: null });
}
async function putOrderPart(request, env, DB, id, fid, n) {
  const len = parseInt(request.headers.get("Content-Length") || "0", 10);
  if (n >= maxParts(env)) return json({ error: "File quá lớn (tối đa " + (maxParts(env) * 20) + " MB)." }, 413);
  if (!len) return json({ error: "File trống." }, 400);
  if (len > CHUNK_MAX + 1024) return json({ error: "Phần file quá lớn." }, 413);
  if (!(await orderRoom(env, DB, id, len))) return fullErr(env);
  await partStore(env, activeStore(env)).put(orderPartKey(id, fid, n), await request.arrayBuffer());
  return json({ ok: true });
}
async function stagedFiles(env, id, list, by, now) {
  const st = activeStore(env), store = partStore(env, st), files = [];
  for (const x of (Array.isArray(list) ? list : []).slice(0, 10)) {
    if (!FID_RE.test(x.fid || "") || files.some((y) => y.fid === x.fid)) continue;
    const parts = Math.max(1, Math.min(maxParts(env), parseInt(x.parts, 10) || 1));
    if (!(await store.exists(orderPartKey(id, x.fid, parts - 1)))) continue;
    files.push({ order_id: id, fid: x.fid, name: clip(x.name, 160) || "file", size: Math.max(0, Math.round(+x.size || 0)), stored: Math.max(0, Math.round(+x.stored || 0)), parts, gz: x.gz ? 1 : 0, st, by, at: now });
  }
  return files;
}
async function attachOrderFiles(DB, id, files, { by, name, text, now, final = false }) {
  const msg = await DB.prepare("INSERT INTO order_msgs (order_id, at, by, name, kind, text) VALUES (?, ?, ?, ?, 'msg', ?) RETURNING id").bind(id, now, by, name, text).first();
  await DB.batch([jsonInsert(DB, "order_files", ["order_id", "msg_id", "fid", "name", "size", "stored", "parts", "gz", "st", "by", "at", "final", "final_at", "final_by"],
      files.map((f) => ({ ...f, msg_id: msg.id, final: final ? 1 : 0, final_at: final ? now : 0, final_by: final ? by : "" }))),
    DB.prepare("UPDATE orders SET last_msg_at = ?, last_msg_by = ? WHERE id = ?").bind(now, by, id),
    ...(by ? [DB.prepare("INSERT OR REPLACE INTO order_reads (email, order_id, at) VALUES (?, ?, ?)").bind(by, id, now)] : []),
    ...(final ? chatSys(DB, id, by, name, "Đã gửi khách: " + files.map((f) => f.name).join(", "), now + 1) : [])]);
}
// pv: "view as customer" (staff preview of one customer record: every account of it at once, read only)
async function myOrders(request, env, url, who, pv = null) {
  const email = pv ? "" : String(who.email || "").toLowerCase();
  const base = pv ? pv.base + "/orders" : "/api/my/orders", sub = url.pathname.slice(base.length);
  if (request.method !== "GET") return pv ? json({ error: "Method not allowed." }, 405) : myOrderWrite(request, env, email, sub, who.name);
  if (!sub || sub === "/costs") {
    if ((!email && !pv) || !env.DB) return json({ items: [] });
    const DB = await bookDb(env);
    const cust = pv ? await DB.prepare("SELECT id FROM customers WHERE id = ?").bind(pv.cid).first()
      : await DB.prepare("SELECT c.id FROM customer_logins l JOIN customers c ON c.id = l.customer_id WHERE l.email = ?").bind(email).first();
    if (!cust) return json({ items: [] });
    const costs = await rows(DB.prepare(COST_SQL).bind(cust.id));
    if (sub) { // the summary table: every case with a cost (case = the portal case, for the account that sent it)
      const own = pv ? new Set((await rows(DB.prepare("SELECT email FROM customer_logins WHERE customer_id = ?").bind(cust.id))).map((x) => x.email)) : new Set([email]);
      return json({ items: costs.map((o) => ({ id: o.id, code: o.code, title: o.ref || o.patient || "", service: o.service, status: MY_ORDER_STATUS[o.status] || "received", received: o.received_at,
        case: o.job_id && own.has(o.login) ? o.job_id : "", ...myCost(o) })), sums: costSums(costs.map(myCost)) });
    }
    // an order from a portal case shows as that case to the account that sent it (in a preview: to every account of the record)
    const notMine = pv ? "o.login NOT IN (SELECT email FROM customer_logins WHERE customer_id = ?)" : "o.login != ?";
    const list = await rows(DB.prepare(`SELECT o.id, o.code, o.status, o.patient, o.ref, o.service, o.received_at, o.updated_at, o.delivered_at,
        (SELECT COUNT(*) FROM order_files f WHERE f.order_id = o.id AND f.final = 1) AS files,
        (SELECT COALESCE(MAX(f.final_at), 0) FROM order_files f WHERE f.order_id = o.id AND f.final = 1) AS files_at
      FROM orders o WHERE o.customer_id = ? AND (o.job_id = '' OR ${notMine}) AND o.status != 'cancelled'
      ORDER BY o.received_at DESC, o.id DESC LIMIT 300`).bind(cust.id, pv ? cust.id : email));
    return json({ items: await withNoteCounts(DB, list.map((o) => ({ ...myOrderRow(o), oid: o.id }))), costs: costSums(costs.map(myCost)) });
  }
  const m = sub.match(/^\/(\d+)(?:\/files\/([A-Za-z0-9]{10})(\/thumb)?)?$/);
  if (!m) return json({ error: "Not found." }, 404);
  const nf = () => json({ error: "Order not found." }, 404);
  if ((!email && !pv) || !env.DB) return nf();
  const DB = await bookDb(env), id = +m[1];
  // the order is theirs: their customer record (any linked account), or the account that sent it as a portal case;
  // mine = it came from a portal case sent by this account (a preview: by any account of the record)
  const o = pv ? await DB.prepare(`SELECT o.*, c.pay_first AS pay_first,
      (o.login != '' AND EXISTS (SELECT 1 FROM customer_logins l WHERE l.customer_id = o.customer_id AND l.email = o.login)) AS mine
      FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ? AND o.customer_id = ?`).bind(id, pv.cid).first()
    : await DB.prepare(`SELECT o.*, c.pay_first AS pay_first, (o.login != '' AND o.login = ?) AS mine FROM orders o JOIN customers c ON c.id = o.customer_id
      WHERE o.id = ? AND (o.customer_id IN (SELECT customer_id FROM customer_logins WHERE email = ?) OR (o.login != '' AND o.login = ?))`).bind(email, id, email, email).first();
  if (!o) return nf();
  if (!m[2]) {
    if (o.status === "cancelled" && !o.job_id) return nf();
    const [fl, nl, sl, ll, ml] = await DB.batch([DB.prepare(MY_ORDER_FILES).bind(id), DB.prepare(MY_NOTES).bind(id), DB.prepare(STEP_SQL).bind(id), DB.prepare(LOG_SQL).bind(id),
      DB.prepare("SELECT fid, name, size, at, st FROM order_files WHERE order_id = ? AND by = 'client' ORDER BY id").bind(id)]);
    const files = fl.results || [], locked = filesLocked(o, !!o.pay_first), log = custLog(o, ll.results || [], sl.results || []);
    // the 3D designs put to the customer, as on a portal case
    let pids = []; try { pids = JSON.parse(o.previews || "[]"); } catch {}
    const previews = [];
    for (const pid of pids.filter((x) => ID_RE.test(x)).slice(-5)) { const pm = await env.CASES.get("meta:" + pid, "json"); if (pm && pm.e > Date.now()) previews.push({ id: pid, label: "", expires: pm.e, url: "/v/" + pid }); }
    const row = myOrderRow({ ...o, files: files.length, files_at: files.reduce((t, f) => Math.max(t, f.final_at), 0) });
    // case: the portal case this order came from, when this account sent it (its page has the files, chat and approval)
    return json({ order: { ...row, doctor: o.doctor, clinic: o.clinic, teeth: o.teeth, material: o.material, shade: o.shade, case: o.job_id && o.mine ? o.job_id : "",
      files: files.map((f) => ({ fid: f.fid, name: f.name, size: f.size, at: f.final_at, ...(f.th ? { th: 1 } : {}) })), locked,
      updates: (nl.results || []).map(myNote), log, times: stepTimes(log), cost: myCost(o), previews,
      mine: (ml.results || []).map((f) => ({ fid: f.fid, name: f.name, size: f.size, at: f.at, ...(f.st === "gone" ? { gone: 1 } : {}) })) } });
  }
  const f = await DB.prepare("SELECT fid, name, parts, gz, st, thumb, final FROM order_files WHERE order_id = ? AND fid = ? AND (final = 1 OR by = 'client')").bind(id, m[2]).first();
  if (!f) return json({ error: "File not found." }, 404);
  if (!f.final && !m[3]) return partsResponse(env, f, (n) => orderPartKey(id, f.fid, n)); // their own upload is never locked
  if (m[3]) { // the picture of a 3D file: shown even while the files are locked
    if (!f.thumb) return json({ error: "No preview picture." }, 404);
    return new Response(b64urlDecode(f.thumb), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=604800", ...PRIVATE_HEADERS } });
  }
  if (filesLocked(o, !!o.pay_first)) return json({ error: "These files are not released yet. Please message D.EIGHT.", locked: true }, 402);
  return partsResponse(env, f, (n) => orderPartKey(id, f.fid, n));
}

/* ---- "view as customer" (owner's request 2026-11-25): /api/my/preview/<customer id>[/orders…|/jobs[/<case id>]].
   Staff who see customers and money see the portal exactly as that customer record's accounts see it, before showing it
   to the customer: the same lists, pages, charges and files, read only (GET). A KTV or QC never can (prices). */
async function previewAs(request, env, url, who) {
  const m = url.pathname.match(/^\/api\/my\/preview\/(\d{1,9})(\/.*)?$/);
  if (!m) return json({ error: "Not found." }, 404);
  if (!(who.viaKey || (who.can("customers.view") && who.can("billing.view")))) return json({ error: "Chỉ người xem được khách hàng và tiền mới xem thử cổng khách." }, 403);
  if (request.method !== "GET") return json({ error: "Chế độ xem thử chỉ để xem." }, 405);
  if (!env.DB) return json({ error: "Cần sổ đơn hàng (D1) để xem thử." }, 503);
  const DB = await bookDb(env), cid = +m[1], sub = m[2] || "", base = "/api/my/preview/" + cid;
  const c = await DB.prepare("SELECT id, code, name, pay_first FROM customers WHERE id = ?").bind(cid).first();
  if (!c) return json({ error: "Không tìm thấy khách hàng." }, 404);
  const logins = (await rows(DB.prepare("SELECT email FROM customer_logins WHERE customer_id = ?").bind(cid))).map((x) => x.email);
  if (!sub) return json({ customer: { id: c.id, code: c.code, name: c.name, pay_first: !!c.pay_first }, accounts: logins.length });
  if (sub === "/orders" || sub.startsWith("/orders/")) return myOrders(request, env, url, who, { cid, base });
  // the portal cases sent by the record's accounts: the list, and one case as its owner sees it (the order's files and
  // charges through the preview, so they open here too)
  if (sub === "/jobs") {
    if (!jobsInD1(env) || !logins.length) return json({ items: [] });
    const items = await withNoteCounts(DB, (await rows(DB.prepare("SELECT id, meta FROM jobs WHERE owner IN (SELECT value FROM json_each(?)) ORDER BY updated DESC LIMIT 500").bind(JSON.stringify(logins))))
      .map((r) => ownItem(r.id, JSON.parse(r.meta))));
    return json({ items });
  }
  const jm = sub.match(/^\/jobs\/([^/]+)$/);
  if (jm) {
    const job = JOB_ID_RE.test(jm[1]) ? await loadJob(env, jm[1]) : null;
    if (!job || !logins.includes(job.owner)) return json({ error: "Case not found." }, 404);
    const v = await jobView(env, job, null), from = "/api/my/orders/";
    v.sent = (v.sent || []).map((f) => ({ ...f, url: f.url.replace(from, base + "/orders/"), ...(f.thumb ? { thumb: f.thumb.replace(from, base + "/orders/") } : {}) }));
    return json({ job: v });
  }
  return json({ error: "Not found." }, 404);
}

function orderOut(o, who) {
  const out = {
    id: o.id, code: o.code, base: o.base, kind: o.kind, parent_id: o.parent_id || null, customer_id: o.customer_id, stage: (parseCode(o.code) || {}).stage || 1,
    customer_code: o.customer_code || "", customer_name: o.customer_name || "", clinic: o.clinic, doctor: o.doctor, patient: o.patient, ref: o.ref,
    service: o.service, teeth: o.teeth, material: o.material, shade: o.shade, notes: o.notes, status: o.status, designer: o.designer, qc: o.qc,
    received_at: o.received_at, day: o.day, due_at: o.due_at || 0, delivered_at: o.delivered_at || 0, dday: o.dday || "", units: o.units,
    source: o.source, job_id: o.job_id, qc_fails: o.qc_fails, created_by: o.created_by, created_at: o.created_at, updated_at: o.updated_at,
    last_msg_at: o.last_msg_at || 0, last_msg_by: o.last_msg_by || "", items_text: o.items_text || "",
  };
  if ("unread" in o) out.unread = !!o.unread;
  if (!seesCust(who)) {
    const terms = custTerms(o);
    for (const k of ["customer_name", "clinic", "doctor"]) out[k] = "";
    for (const k of ["ref", "notes", "material", "shade"]) out[k] = mask(out[k], terms);
    if (o.job_id) out.created_by = ""; // (a portal order is created by the customer's email)
  }
  try { out.previews = JSON.parse(o.previews || "[]"); } catch { out.previews = []; }
  if (canMoney(who)) Object.assign(out, { currency: o.currency, subtotal: o.subtotal, adj_pct: o.adj_pct, adj_amount: o.adj_amount, total: o.total,
    charge: o.charge, paid: o.paid, due: rnd(Math.max(0, o.total - o.paid), o.currency), cust_cost: myCost(o), cust_cost_at: o.fee_at || 0 });
  else out.charge = o.charge === "charge" ? "" : o.charge; // free / warranty is not a secret
  if (who.viaKey || who.can("techpay.manage") || (who.can("techpay.own") && o.designer && o.designer === who.email)) Object.assign(out, { tech_cost: o.tech_cost, tech_currency: o.tech_currency });
  return out;
}
const itemOut = (x, money) => ({ id: x.id, product: x.product, name: x.name, teeth: x.teeth, qty: x.qty, note: x.note, ...(money ? { price: x.price, amount: x.amount } : {}) });
const SENDER_NAME = "CASE WHEN o.job_id = '' THEN '' ELSE (SELECT json_extract(j.meta, '$.on') FROM jobs j WHERE j.id = o.job_id) END AS sender_name"; // the account that sent a portal case
const ORDER_SELECT = `SELECT o.*, c.code AS customer_code, c.name AS customer_name, c.contact AS customer_contact, ${SENDER_NAME},
  (SELECT group_concat(CASE WHEN i.qty = 1 THEN i.product WHEN i.qty = CAST(i.qty AS INTEGER) THEN (CAST(i.qty AS INTEGER) || '× ' || i.product) ELSE (i.qty || '× ' || i.product) END, ', ') FROM order_items i WHERE i.order_id = o.id) AS items_text
  FROM orders o JOIN customers c ON c.id = o.customer_id`;

/* ---- prices, KTV rates, totals */
// a customer's price: their own price, else their level's price (mid / min), else the list price
function priceLookup(list, customerId, tier) {
  const tid = tierId(tier), at = (cid, product, cur) => list.find((p) => p.customer_id === cid && p.product === product && p.currency === cur);
  return (product, cur) => {
    const own = customerId ? at(customerId, product, cur) : null, lvl = tid ? at(tid, product, cur) : null, def = at(0, product, cur);
    return own ? own.price : lvl ? lvl.price : def ? def.price : null;
  };
}
async function priceBook(DB, customerId) {
  const c = customerId ? await DB.prepare("SELECT tier FROM customers WHERE id = ?").bind(customerId).first() : null;
  const tid = tierId(c && c.tier);
  const list = await rows(DB.prepare("SELECT customer_id, product, currency, price FROM prices WHERE customer_id IN (0, ?, ?)").bind(customerId || 0, tid));
  return priceLookup(list, customerId, c && c.tier);
}
// KTV pay for orders (one query): qty x the designer's rate, or the rate for every KTV ("*").
const TECH_COST_SQL = `UPDATE orders SET
  tech_cost = COALESCE((SELECT SUM(i.qty * COALESCE((SELECT t.rate FROM tech_rates t WHERE t.email = orders.designer AND t.product = i.product),
    (SELECT t.rate FROM tech_rates t WHERE t.email = '*' AND t.product = i.product), 0)) FROM order_items i WHERE i.order_id = orders.id), 0),
  tech_currency = COALESCE((SELECT t.currency FROM tech_rates t WHERE t.email IN (orders.designer, '*') ORDER BY t.email = '*' LIMIT 1), '')
  WHERE `;
function totalsOf(items, adjPct, adjAmt, charge, cur) {
  const subtotal = rnd(items.reduce((t, x) => t + x.amount, 0), cur);
  const units = Math.round(items.reduce((t, x) => t + x.qty, 0) * 100) / 100;
  let total = rnd(subtotal * (1 + adjPct / 100) + adjAmt, cur);
  if (charge !== "charge" || total < 0) total = 0;
  return { subtotal, units, total };
}

// Payments are matched to orders: a payment made for one order goes to it first; the rest (deposits,
// lump sums) pays the oldest unpaid orders of that customer in the same currency. Whatever is left is credit.
async function reallocate(DB, customerIds) {
  const ids = [...new Set(customerIds.filter((x) => x))];
  if (!ids.length) return {};
  const j = JSON.stringify(ids);
  const [o, p] = await DB.batch([
    DB.prepare("SELECT id, customer_id, total, paid, currency, status FROM orders WHERE customer_id IN (SELECT value FROM json_each(?)) ORDER BY received_at, id").bind(j),
    DB.prepare("SELECT customer_id, order_id, amount, currency FROM payments WHERE customer_id IN (SELECT value FROM json_each(?))").bind(j),
  ]);
  const credit = {}, changes = [];
  for (const cid of ids) {
    const orders = (o.results || []).filter((x) => x.customer_id === cid);
    const live = new Map(orders.filter((x) => x.status !== "cancelled").map((x) => [x.id, x]));
    const pool = {}, direct = {}, paid = new Map();
    for (const x of (p.results || []).filter((y) => y.customer_id === cid)) {
      const ord = x.order_id && live.get(x.order_id);
      if (ord && ord.currency === x.currency) direct[x.order_id] = (direct[x.order_id] || 0) + x.amount;
      else pool[x.currency] = (pool[x.currency] || 0) + x.amount;
    }
    for (const x of live.values()) {
      const d = direct[x.id] || 0, take = Math.max(0, Math.min(Math.max(0, x.total), d));
      paid.set(x.id, take);
      if (d !== take) pool[x.currency] = (pool[x.currency] || 0) + (d - take);
    }
    for (const x of live.values()) {
      const need = Math.max(0, x.total) - paid.get(x.id), avail = pool[x.currency] || 0;
      if (need > 0 && avail > 0) { const take = Math.min(need, avail); paid.set(x.id, paid.get(x.id) + take); pool[x.currency] = avail - take; }
    }
    for (const x of orders) {
      const v = x.status === "cancelled" ? 0 : rnd(paid.get(x.id) || 0, x.currency);
      if (Math.abs(v - x.paid) > 0.0001) changes.push({ id: x.id, p: v });
    }
    credit[cid] = Object.fromEntries(Object.entries(pool).map(([k, v]) => [k, rnd(v, k)]).filter(([, v]) => Math.abs(v) > 0.004));
  }
  if (changes.length) {
    await DB.prepare(`UPDATE orders SET paid = (SELECT json_extract(j.value, '$.p') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = orders.id)
      WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`).bind(JSON.stringify(changes)).run();
  }
  return credit;
}

/* ---- order codes */
async function nextSeq(DB, day) {
  const r = await DB.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM orders WHERE cday = ? AND kind = 'new'").bind(day).first();
  return (r ? r.n : 0) + 1;
}
// Redo: 26102101 → R1, a redo of that (or of the original again) → R2; a stage: 26102101C2 → C2R1.
// Next stage: 26102101 → C2, then C3 (stage 1 is the plain code); after a redo: 26102101R1 → R1C2; R1C2 → R1C3.
async function childCode(DB, parent, kind) {
  const code = normCode(parent.code);
  if (kind === "redo") {
    const base = code.replace(/R\d+$/, "");
    const list = await rows(DB.prepare("SELECT code FROM orders WHERE code LIKE ?").bind(base + "R%"));
    let n = 0;
    for (const x of list) { const m = /^R(\d+)$/.exec(x.code.slice(base.length)); if (m) n = Math.max(n, +m[1]); }
    return base + "R" + (n + 1);
  }
  const pc = parseCode(code), stage = (pc ? pc.stage : 1) + 1;
  const next = /C\d+$/.test(code) ? code.replace(/C\d+$/, "C" + stage) : code + "C" + stage;
  const have = await DB.prepare("SELECT id FROM orders WHERE code = ?").bind(next).first();
  if (have) throw Object.assign(bookErr("Đã có đơn giai đoạn " + stage + ": " + next + ".", 409), { code: "exists", id: have.id });
  return next;
}
const searchText = (o) => fold([o.code, o.ref, o.patient, o.doctor, o.clinic].join(" "));
// "Is this order already in the book?": same customer and the customer's own case number, or the same patient
// (any customer when none is chosen) received within the last 45 days. Index o_ref / o_pkey keep this cheap.
async function findDupes(DB, who, q) {
  const pk = fold(q.patient), ref = clip(q.ref, 80), cid = +q.customer_id || 0, since = (q.now || Date.now()) - 45 * DAY_MS;
  const w = [], a = [];
  if (cid && ref) { w.push("(o.customer_id = ? AND o.ref = ?)"); a.push(cid, ref); }
  if (pk.length >= 3) { w.push("(o.pkey = ? AND o.received_at >= ?" + (cid ? " AND o.customer_id = ?" : "") + ")"); a.push(pk, since, ...(cid ? [cid] : [])); }
  if (!w.length) return [];
  const list = await rows(DB.prepare(`SELECT o.id, o.code, o.kind, o.patient, o.ref, o.clinic, o.doctor, o.day, o.status, o.designer, o.qc, o.created_by, o.created_at,
      o.source, o.job_id, o.customer_id, c.code AS customer_code, c.name AS customer_name,
      (SELECT group_concat(CASE WHEN qty = CAST(qty AS INTEGER) THEN CAST(qty AS INTEGER) ELSE qty END || '× ' || product, ', ') FROM order_items WHERE order_id = o.id) AS items_text
    FROM orders o JOIN customers c ON c.id = o.customer_id WHERE (${w.join(" OR ")}) AND o.status != 'cancelled' AND o.id != ? ORDER BY o.received_at DESC LIMIT 6`).bind(...a, +q.exclude || 0));
  return list.map((o) => {
    const match = cid && ref && o.customer_id === cid && o.ref === ref ? "ref" : "patient";
    // an order this person may not open: only its code, day and that a match exists, never the patient, doctor, clinic, customer or KTV
    if (!seesOrder(who, o)) return { id: 0, code: o.code, day: o.day, match, canOpen: false, patient: "", ref: "", doctor: "", clinic: "", customer_code: "", customer_name: "", designer: "", qc: "", items_text: "" };
    return { ...o, match, canOpen: true };
  });
}
const custSearch = (c) => fold([c.code, c.name, c.contact, c.email, c.country].join(" "));

/* ---- customers for portal sign-ins */
function codeFromName(name) {
  const words = fold(name).toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").split(" ").filter(Boolean);
  let c = words.length > 1 ? words.slice(0, 4).map((w) => w[0]).join("") : (words[0] || "KH").slice(0, 6);
  return c.length < 2 ? (c + "KH").slice(0, 3) : c;
}
async function freeCustomerCode(DB, want) {
  const base = (ucode(want).replace(/[^A-Z0-9]/g, "") || "KH").slice(0, 12);
  const taken = new Set((await rows(DB.prepare("SELECT code FROM customers WHERE code LIKE ?").bind(base + "%"))).map((x) => x.code));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 999; i++) if (!taken.has(base + i)) return base + i;
  return base + Date.now().toString(36).toUpperCase();
}
// Several first cases from new customers can arrive at the same moment. The customer and its login are written in one
// transaction and the login is never replaced here: when two requests race, one creates the customer and the other
// (its transaction rolled back by the UNIQUE email or code) picks up that customer, or tries the next free code.
async function customerForLogin(env, DB, email) {
  const find = async () => { const r = await DB.prepare("SELECT customer_id FROM customer_logins WHERE email = ?").bind(email).first(); return r ? r.customer_id : 0; };
  const have = await find();
  if (have) return have;
  const u = (await env.CASES.get("user:" + email, "json")) || {};
  const name = clip(u.practice || u.name || email.split("@")[0], 120);
  const now = Date.now(), year = vnDay(now).slice(0, 4);
  for (let tries = 0; tries < 4; tries++) {
    let code = autoCustomerCode("doctor", year, (await customerSeq(DB, year)) + 1);
    if (await DB.prepare("SELECT 1 FROM customers WHERE code = ?").bind(code).first()) code = await freeCustomerCode(DB, codeFromName(name));
    const c = { code, name, country: clip(u.country, 60), email, phone: clip(u.phone, 40), contact: clip(u.name, 100) };
    try {
      await DB.batch([
        DB.prepare(`INSERT INTO customers (code, name, kind, country, currency, contact, email, phone, auto, search, created_at, updated_at)
          VALUES (?, ?, 'doctor', ?, 'USD', ?, ?, ?, 1, ?, ?, ?)`).bind(c.code, c.name, c.country, c.contact, c.email, c.phone, custSearch(c), now, now),
        DB.prepare("INSERT INTO customer_logins (email, customer_id, at) SELECT ?, id, ? FROM customers WHERE code = ?").bind(email, now, c.code),
      ]);
    } catch (err) {
      if (!/UNIQUE/i.test(String(err && err.message))) throw err;
    }
    const got = await find();
    if (got) return got;
    await sleep(20 + Math.random() * 60);
  }
  throw new Error("no free customer code");
}

/* ---- which KTV gets a case (owner's request 2026-12-22): as soon as the customer's files are in, the case goes to the KTV who
   takes that service and has the least open work (then the one who has waited longest). Settings › routing narrows it per KTV;
   nobody fitting, or only a link instead of files = it stays "Chưa giao KTV" for the owner. */
async function techList(env) {
  const roles = await loadRoles(env), admins = conf(env).admins;
  return (await listStaffRecords(env)).filter((r) => {
    if (r.active === false || !roles[r.role] || admins.includes(r.email)) return false;
    const p = Array.isArray(r.perms) ? r.perms : roles[r.role].perms;
    return p.includes("cases.design") && !p.includes("cases.qc") && !p.includes("staff.manage");
  });
}
const OPEN_WORK = "SELECT designer, SUM(status IN ('new', 'design', 'qc', 'fix', 'revise')) AS n, MAX(created_at) AS last FROM orders WHERE designer IN (SELECT value FROM json_each(?)) GROUP BY designer";
async function routeTechs(env) {
  try {
    const list = await techList(env), open = env.DB && list.length ? await rows((await bookDb(env)).prepare(OPEN_WORK).bind(JSON.stringify(list.map((r) => r.email)))) : [];
    const out = list.map((r) => ({ email: r.email, name: r.name || "", open: (open.find((x) => x.designer === r.email) || {}).n || 0 }));
    await fillNames(env, out);
    return out.map(({ email, name, open: n }) => ({ email, name, open: n }));
  } catch (err) { console.error("techs", err && err.message); return []; }
}
async function pickDesigner(env, DB, service) {
  const map = (await loadSettings(env)).routing || {};
  const list = (await techList(env)).map((r) => ({ email: r.email, ...(map[r.email] || {}) }))
    .filter((r) => !r.off && (!(r.services || []).length || r.services.includes(service)));
  if (!list.length) return "";
  const work = await rows(DB.prepare(OPEN_WORK).bind(JSON.stringify(list.map((r) => r.email))));
  for (const r of list) { const w = work.find((x) => x.designer === r.email) || {}; r.n = w.n || 0; r.last = w.last || 0; }
  const free = list.filter((r) => !r.max || r.n < r.max).sort((a, b) => a.n - b.n || a.last - b.last || (a.email < b.email ? -1 : 1));
  return free.length ? free[0].email : "";
}
// Changes the case (not saved here); returns the line for the team chat, or null when nothing was assigned.
async function routeJob(env, job) {
  if (!env.DB || !job.orderId || job.designer || !["received", "needs_info"].includes(job.status) || !(job.files || []).some((f) => f.kind === "input")) return null;
  if (!(await loadSettings(env)).autoAssign) return null;
  const d = await pickDesigner(env, await bookDb(env), job.service);
  if (!d) return null;
  const now = Date.now();
  job.designer = d; job.stage = job.stage || "design";
  if (job.status === "received") { job.status = "in_design"; job.thread.push({ by: "system", name: "", text: "status:in_design", at: now }); }
  job.team = [...(job.team || []), { by: "auto", name: "Tự phân ca", text: "assign:" + d + "|" + (job.qcBy || "-"), at: now, kind: "assign" }].slice(-300);
  return { by: "", name: "Tự phân ca", text: "Giao KTV: " + d };
}

/* ---- file storage (R2): what is used, and cleaning up after delivery */
const CLEAN_MIN_DAYS = 14, CLEAN_ORDERS = 6;
const maxParts = (env) => (env.FILES ? 45 : FILE_MAX_PARTS);           // 20 MB parts: 900 MB a file in R2, 300 MB in KV
const caseMax = (env) => (env.FILES ? 1024 * 1024 * 1024 : JOB_FILES_MAX); // stored bytes per case or order
const tooMuch = (env) => (env.FILES ? "1 GB" : "300 MB");
async function storageInfo(env) {
  if (!env.DB || !env.FILES) return null;
  try {
    const DB = await bookDb(env), days = (await loadSettings(env)).cleanDays;
    const [a, b] = await DB.batch([DB.prepare("SELECT final AS fin, COUNT(*) AS n, SUM(stored) AS s FROM order_files WHERE st = 'r2' GROUP BY final"),
      DB.prepare("SELECT json_extract(f.value, '$.kind') AS k, COUNT(*) AS n, SUM(json_extract(f.value, '$.stored')) AS s FROM jobs, json_each(jobs.doc, '$.files') f WHERE json_extract(f.value, '$.st') = 'r2' GROUP BY k")]);
    const sum = { scans: 0, work: 0, final: 0, files: 0 };
    for (const x of a.results || []) { sum[x.fin ? "final" : "work"] += x.s || 0; sum.files += x.n; }
    for (const x of b.results || []) { sum[x.k === "output" ? "final" : x.k === "design" ? "work" : "scans"] += x.s || 0; sum.files += x.n; }
    const old = days ? (await rows(DB.prepare(CLEAN_SQL).bind(...cleanArgs(Date.now(), days), 200))).length : 0;
    return { ...sum, due: old };
  } catch (err) { console.error("storage", err && err.message); return null; }
}
// Orders delivered longer ago than cleanDays with files to clean. A redo or a next stage still open, or delivered lately, keeps the
// files of the whole family (same base code): the scans are needed again.
const CLEAN_SQL = `SELECT o.id, o.job_id FROM orders o WHERE o.status = 'delivered' AND o.delivered_at > 0 AND o.delivered_at < ?
  AND NOT EXISTS (SELECT 1 FROM orders x WHERE x.base = o.base AND x.id != o.id AND (x.status NOT IN ('delivered', 'cancelled') OR x.delivered_at >= ?))
  AND (EXISTS (SELECT 1 FROM order_files f WHERE f.order_id = o.id AND f.final = 0 AND f.st = 'r2')
    OR (o.job_id != '' AND EXISTS (SELECT 1 FROM jobs j, json_each(j.doc, '$.files') f WHERE j.id = o.job_id AND json_extract(f.value, '$.st') = 'r2' AND json_extract(f.value, '$.kind') != 'output')))
  ORDER BY o.delivered_at LIMIT ?`;
const cleanArgs = (now, days) => [now - days * DAY_MS, now - days * DAY_MS];
async function cleanFiles(env, now) {
  const out = { orders: 0, files: 0, bytes: 0, left: 0 }, days = (await loadSettings(env)).cleanDays;
  if (!env.DB || !env.FILES || !(days >= CLEAN_MIN_DAYS)) return out;
  const DB = await bookDb(env), list = await rows(DB.prepare(CLEAN_SQL).bind(...cleanArgs(now, days), CLEAN_ORDERS + 1));
  for (const o of list.slice(0, CLEAN_ORDERS)) {
    const keys = [], took = (f, keyOf) => { for (let n = 0; n < (f.parts || 1); n++) keys.push(keyOf(n)); out.files++; out.bytes += f.stored || 0; };
    const fl = await rows(DB.prepare("SELECT fid, parts, stored FROM order_files WHERE order_id = ? AND final = 0 AND st = 'r2'").bind(o.id));
    for (const f of fl) took(f, (n) => orderPartKey(o.id, f.fid, n));
    // the records first (a file marked gone is never offered again), then the bytes
    if (fl.length) await DB.prepare("UPDATE order_files SET st = 'gone', stored = 0 WHERE order_id = ? AND final = 0 AND st = 'r2'").bind(o.id).run();
    if (o.job_id) {
      let gone = [];
      await updateJob(env, o.job_id, (j) => {
        gone = (j.files || []).filter((f) => f.st === "r2" && f.kind !== "output").map((f) => ({ ...f }));
        if (!gone.length) return false;
        for (const f of j.files) if (f.st === "r2" && f.kind !== "output") { f.st = "gone"; f.stored = 0; }
      });
      for (const f of gone) took(f, (n) => partKey(o.job_id, f.fid, n));
    }
    if (keys.length) await env.FILES.delete(keys);
    out.orders++;
  }
  out.left = Math.max(0, list.length - CLEAN_ORDERS);
  return out;
}
// Pages has no timer: the first person who opens the dashboard on a day starts the cleaning, in small steps.
async function dailyClean(env, DB, now) {
  try {
    if (!env.FILES || !(await loadSettings(env)).cleanDays) return;
    const day = vnDay(now), r = await DB.prepare("INSERT INTO meta (k, v) VALUES ('clean_day', ?1) ON CONFLICT (k) DO UPDATE SET v = ?1 WHERE v != ?1").bind(day).run();
    if (r.meta && r.meta.changes) await cleanFiles(env, now);
  } catch (err) { console.error("clean", err && err.message); }
}

/* ---- portal cases become orders, and their workflow is copied into the order */
function jobOrderStatus(job) {
  if (job.status === "cancelled") return "cancelled";
  if (job.status === "delivered" || job.stage === "done") return "delivered";
  if (job.status === "approved") return "approved";
  if (job.status === "review") return "review";
  if (job.status === "needs_info") return "hold";
  if (job.revise && job.stage === "fix") return "revise"; // the customer asked for changes
  return { qc: "qc", fix: "fix", ready: "ready", design: "design" }[job.stage] || (job.designer ? "design" : "new");
}
// New portal case: create its order (before the case is first saved, so the case carries the order code).
// If that fails (database busy or down), the case is marked needsOrder and saveJob tries again on its next change.
async function orderForNewJob(env, job) {
  if (!env.DB) return;
  try {
    const DB = await bookDb(env);
    if (job.needsOrder) { // a later try: the first one may have gone through after all
      const had = await DB.prepare("SELECT id, code FROM orders WHERE job_id = ?").bind(job.id).first();
      if (had) { job.orderId = had.id; job.order = had.code; delete job.needsOrder; return; }
    }
    const cid = await customerForLogin(env, DB, job.owner);
    const cust = await DB.prepare("SELECT currency FROM customers WHERE id = ?").bind(cid).first();
    const day = vnDay(job.created);
    const o = { code: "", base: "", cday: day, seq: 0, kind: "new", customer_id: cid, ref: job.title, service: job.service, teeth: job.teeth,
      material: job.material, shade: job.shade, notes: job.notes, status: "new", received_at: job.created, day, currency: (cust && cust.currency) || "USD",
      charge: job.trial ? "free" : "charge", source: "portal", job_id: job.id, login: job.owner, created_by: job.owner, created_at: job.created, updated_at: job.created };
    o.search = searchText({ ...o, patient: "", doctor: "", clinic: "" });
    // the number is taken inside the INSERT (cases arriving together never share it); one more try only for a typed-in clash
    for (let tries = 0; tries < 2; tries++) {
      try {
        const r = await insertNextCode(DB, Object.keys(o), o, "RETURNING id, code").first();
        job.orderId = r.id; job.order = r.code; delete job.needsOrder;
        await logSt(DB, r.id, "new", job.created).run();
        return;
      } catch (err) { if (!/UNIQUE/i.test(String(err && err.message))) throw err; }
    }
  } catch (err) { console.error("order for job", err && err.message); }
  job.needsOrder = 1;
}
// After a portal case changes: copy status / assignment into the order; ev = a line for the team chat.
async function syncJobOrder(env, job, ev) {
  if (!env.DB || !job.orderId) return;
  try {
    const DB = await bookDb(env);
    const now = Date.now(), st = jobOrderStatus(job);
    const fails = (job.team || []).filter((n) => n.kind === "qc_fail").length;
    const del = st === "delivered" ? job.updated || now : 0;
    const q = [DB.prepare(`UPDATE orders SET status = ?, designer = ?, qc = ?, qc_fails = ?, delivered_at = CASE WHEN ? > 0 AND delivered_at = 0 THEN ? WHEN ? = 0 THEN 0 ELSE delivered_at END,
        dday = CASE WHEN ? > 0 AND dday = '' THEN ? WHEN ? = 0 THEN '' ELSE dday END, updated_at = ? WHERE id = ?`)
      .bind(st, job.designer || "", job.qcBy || "", fails, del, del, del, del, del ? vnDay(del) : "", del, now, job.orderId), logSt(DB, job.orderId, st, now)];
    if (ev && ev.text) {
      q.push(DB.prepare("INSERT INTO order_msgs (order_id, at, by, name, kind, text) VALUES (?, ?, ?, ?, 'sys', ?)").bind(job.orderId, now, ev.by || "", clip(ev.name, 80), clip(ev.text, 2000)));
      q.push(DB.prepare("UPDATE orders SET last_msg_at = ?, last_msg_by = ? WHERE id = ?").bind(now, ev.by || "", job.orderId));
    }
    await DB.batch(q);
  } catch (err) { console.error("order sync", err && err.message); }
}

/* ---- the API */
async function handleBook(request, env, url, who) {
  const path = url.pathname, method = request.method, P = url.searchParams;
  const deny = () => json({ error: "Bạn không có quyền dùng mục này." }, 403);
  const body = async () => { try { return await request.json(); } catch { throw bookErr("Bad request."); } };
  const actor = who.email || "D.EIGHT", actorName = clip(who.name, 80) || "D.EIGHT";

  // settings work without the database
  if (path === "/api/settings/files" && method === "POST") { // copy the case files still in KV into R2
    if (!who.can("staff.manage")) return deny();
    try { return json(await copyKvFiles(env)); }
    catch (err) { return json({ error: err.message || String(err) }, err.status || 500); }
  }
  if (path === "/api/settings/clean" && method === "POST") { // delete the scans and working files that are past cleanDays, a few orders per call
    if (!who.can("staff.manage")) return deny();
    return json(await cleanFiles(env, Date.now()));
  }
  if (path === "/api/settings") {
    if (method === "GET") return who.can("staff.manage") || who.can("billing.edit") ? json({ settings: await loadSettings(env), db: !!env.DB, turnstile: turnstileOn(env), spam: { minSec: CONTACT_MIN_MS / 1000, perIp: CONTACT_PER_IP, daily: MSG_DAILY_CAP }, host: url.hostname,
      files: { store: activeStore(env), keepDays: FILE_KEEP_DAYS, maxMB: caseMax(env) / 1048576 }, cases: await caseStoreInfo(env), services: SERVICE_NAMES, techs: await routeTechs(env), storage: await storageInfo(env) }) : deny();
    if (method === "POST") {
      if (!who.can("staff.manage")) return deny();
      const b = await body(), cur = await loadSettings(env);
      const next = { ...cur };
      for (const k of Object.keys(SETTINGS_DEFAULT)) if (typeof b[k] === "boolean" && typeof SETTINGS_DEFAULT[k] === "boolean") next[k] = b[k];
      if (typeof b.siteHost === "string") { // only the address the site is open at right now, so a typo cannot send everyone to a dead domain
        const h = b.siteHost.trim().toLowerCase();
        if (h && (h !== url.hostname || /\.pages\.dev$/.test(h))) return json({ error: "Chỉ đặt được tên miền đang mở trang này (không phải địa chỉ .pages.dev). Mở Cài đặt ngay tại tên miền mới rồi bấm lại." }, 400);
        next.siteHost = h;
      }
      if (b.freeRevisions !== undefined) {
        const n = Number(b.freeRevisions);
        if (!Number.isInteger(n) || n < 0 || n > REV_MAX) return json({ error: "Số lần sửa miễn phí phải từ 0 đến " + REV_MAX + "." }, 400);
        next.freeRevisions = n;
      }
      if (b.cleanDays !== undefined) {
        const n = Number(b.cleanDays);
        if (!Number.isInteger(n) || (n !== 0 && (n < CLEAN_MIN_DAYS || n > 3650))) return json({ error: "Số ngày giữ file phải từ " + CLEAN_MIN_DAYS + " trở lên, hoặc 0 để không tự dọn." }, 400);
        next.cleanDays = n;
      }
      if (b.routing !== undefined) {
        const r = {};
        for (const [email, x] of Object.entries(b.routing && typeof b.routing === "object" ? b.routing : {}).slice(0, 100)) {
          const e = String(email).trim().toLowerCase();
          if (!EMAIL_RE.test(e) || !x) continue;
          r[e] = { off: x.off === true, max: Math.max(0, Math.min(200, Math.round(Number(x.max) || 0))), services: (Array.isArray(x.services) ? x.services : []).filter((s) => SERVICE_NAMES.includes(s)) };
        }
        next.routing = r;
      }
      if (b.proofCases !== undefined) {
        const n = Number(b.proofCases);
        if (!Number.isInteger(n) || n < 0 || n > 1000000) return json({ error: "Số ca đã thiết kế phải là số nguyên từ 0 trở lên (0 = không hiện)." }, 400);
        next.proofCases = n;
      }
      if (b.quotes !== undefined) { // customers' own words, with their agreement (the owner's responsibility); a line without text or name is dropped
        if (!Array.isArray(b.quotes) || b.quotes.length > QUOTES_MAX) return json({ error: "Tối đa " + QUOTES_MAX + " lời nhận xét." }, 400);
        next.quotes = b.quotes.map((q) => ({ text: clip(q && q.text, 320), who: clip(q && q.who, 80), where: clip(q && q.where, 80) })).filter((q) => q.text && q.who);
      }
      for (const k of ["spamWords", "blockEmails"]) if (typeof b[k] === "string") next[k] = b[k].split(/[\n,;]+/).map((x) => x.trim().toLowerCase().slice(0, 80)).filter(Boolean).slice(0, 300).join("\n");
      await env.CASES.put("cfg:settings", JSON.stringify(next));
      staffCache.delete("@settings");
      return json({ settings: next });
    }
  }
  if (path === "/api/book/status") {
    const diag = who.can("staff.manage") ? { bindings: bindingList(env), dbName: env.DB_NAME || (env.DB ? "DB" : "") } : {};
    if (!env.DB) return json({ db: false, ...diag });
    const DB = await bookDb(env);
    const [a, b, c] = await DB.batch([DB.prepare("SELECT COUNT(*) AS n FROM orders"), DB.prepare("SELECT COUNT(*) AS n FROM customers"), DB.prepare("SELECT COUNT(*) AS n FROM products")]);
    return json({ db: true, orders: a.results[0].n, customers: b.results[0].n, products: c.results[0].n, ...diag });
  }

  const DB = await bookDb(env);
  const now = Date.now();
  let m;

  /* ---------------- products (the shared product codes) */
  if (path === "/api/products" && method === "GET") {
    const list = await rows(DB.prepare("SELECT * FROM products ORDER BY sort, code"));
    if (who.can("pricing.manage") || canMoney(who)) {
      const def = await rows(DB.prepare("SELECT product, currency, price FROM prices WHERE customer_id = 0"));
      for (const p of list) p.prices = Object.fromEntries(def.filter((d) => d.product === p.code).map((d) => [d.currency, d.price]));
    }
    return json({ products: list });
  }
  if (path === "/api/products" && method === "POST") {
    if (!who.can("pricing.manage")) return deny();
    const b = await body();
    const out = upsertProducts(DB, b.items, now);
    if (out.error) return json({ error: out.error }, 400);
    await DB.batch(out.stmts);
    return json({ ok: true, saved: out.count, products: await rows(DB.prepare("SELECT * FROM products ORDER BY sort, code")) });
  }
  if (path === "/api/products/sample" && method === "POST") {
    if (!who.can("pricing.manage")) return deny();
    const have = await DB.prepare("SELECT COUNT(*) AS n FROM products").first();
    if (have.n) return json({ error: "Danh mục đã có mã hàng." }, 409);
    const out = upsertProducts(DB, SAMPLE_PRODUCTS.map(([code, grp, unit, name, name_en], i) => ({ code, grp, unit, name, name_en, sort: (i + 1) * 10 })), now);
    await DB.batch(out.stmts);
    return json({ ok: true, products: await rows(DB.prepare("SELECT * FROM products ORDER BY sort, code")) });
  }
  if (path === "/api/products/rename" && method === "POST") {
    if (!who.can("pricing.manage")) return deny();
    const b = await body(), from = ucode(b.from), to = ucode(b.to);
    if (!PCODE_RE.test(to)) return json({ error: "Mã hàng mới không hợp lệ (chữ in hoa, số, dấu - . _, tối đa 24 ký tự)." }, 400);
    if (!(await DB.prepare("SELECT 1 AS x FROM products WHERE code = ?").bind(from).first())) return json({ error: "Không tìm thấy mã hàng." }, 404);
    if (from !== to && (await DB.prepare("SELECT 1 AS x FROM products WHERE code = ?").bind(to).first())) return json({ error: "Mã " + to + " đã có." }, 409);
    await DB.batch(["products SET code = ? WHERE code = ?", "prices SET product = ? WHERE product = ?", "tech_rates SET product = ? WHERE product = ?",
      "order_items SET product = ? WHERE product = ?"].map((s) => DB.prepare("UPDATE " + s).bind(to, from)));
    return json({ ok: true });
  }
  if ((m = path.match(/^\/api\/products\/([^/]+)$/)) && method === "DELETE") {
    if (!who.can("pricing.manage")) return deny();
    const code = ucode(decodeURIComponent(m[1]));
    const used = await DB.prepare("SELECT 1 AS x FROM order_items WHERE product = ? LIMIT 1").bind(code).first();
    if (used) { await DB.prepare("UPDATE products SET active = 0, updated_at = ? WHERE code = ?").bind(now, code).run(); return json({ ok: true, archived: true }); }
    await DB.batch([DB.prepare("DELETE FROM products WHERE code = ?").bind(code), DB.prepare("DELETE FROM prices WHERE product = ?").bind(code),
      DB.prepare("DELETE FROM tech_rates WHERE product = ?").bind(code)]);
    return json({ ok: true });
  }

  /* ---------------- price lists (customer 0 = default list) */
  if (path === "/api/prices" && method === "GET") {
    if (!(who.can("pricing.manage") || canMoney(who))) return deny();
    if (P.get("all") === "1") {
      if (!who.can("pricing.manage")) return deny();
      return json({ prices: await rows(DB.prepare("SELECT customer_id, product, currency, price FROM prices")) });
    }
    if (P.get("tier") !== null) {
      if (!who.can("pricing.manage")) return deny();
      return json({ tier: cleanTier(P.get("tier")), prices: await rows(DB.prepare("SELECT product, currency, price, updated_at FROM prices WHERE customer_id = ?").bind(tierId(cleanTier(P.get("tier"))))) });
    }
    const cid = Math.max(0, parseInt(P.get("customer") || "0", 10) || 0);
    const c = cid ? await DB.prepare("SELECT tier FROM customers WHERE id = ?").bind(cid).first() : null, tier = (c && c.tier) || "", tid = tierId(tier);
    const list = await rows(DB.prepare("SELECT customer_id, product, currency, price FROM prices WHERE customer_id IN (0, ?, ?)").bind(cid, tid));
    // defaults = what the customer pays without an own price: their level's price, else the list price
    const base = new Map();
    for (const x of list) if (x.customer_id === 0 || x.customer_id === tid) { const k = x.product + "|" + x.currency; if (!base.has(k) || x.customer_id === tid) base.set(k, { customer_id: 0, product: x.product, currency: x.currency, price: x.price }); }
    return json({ customer: cid, tier, own: list.filter((x) => x.customer_id === cid && cid), defaults: [...base.values()] });
  }
  if (path === "/api/pricelist" && method === "POST") {
    const b = await body();
    if (!(b.target === "tech" ? who.can("techpay.manage") : who.can("pricing.manage"))) return deny();
    return importPriceList(DB, b, now);
  }
  if (path === "/api/prices" && method === "POST") {
    if (!who.can("pricing.manage")) return deny();
    const b = await body();
    const out = await priceRows(DB, b.rows || (b.items || []).map((x) => ({ customer_id: b.customer, currency: b.currency, ...x })));
    if (out.errors.length) return json({ error: out.errors[0].msg, errors: out.errors }, 400);
    await DB.batch(priceStmts(DB, out.rows, now));
    return json({ ok: true, saved: out.rows.length });
  }

  /* ---------------- KTV pay rates (admin only) */
  if (path === "/api/techrates") {
    if (!who.can("techpay.manage")) return deny();
    if (method === "GET") return json({ rates: await rows(DB.prepare("SELECT email, product, rate, currency FROM tech_rates")) });
    if (method === "POST") {
      const b = await body();
      const email = b.email === "*" ? "*" : String(b.email || "").trim().toLowerCase();
      if (email !== "*" && !EMAIL_RE.test(email)) return json({ error: "Chọn KTV." }, 400);
      const cur = CURRENCIES.includes(b.currency) ? b.currency : "VND";
      const set = [], del = [];
      for (const x of (Array.isArray(b.items) ? b.items : []).slice(0, 400)) {
        const product = ucode(x.product);
        if (!PCODE_RE.test(product)) continue;
        const r = numv(x.rate);
        if (x.rate === null || x.rate === "" || x.rate === undefined) del.push(product); else if (r >= 0) set.push({ email, product, rate: r, currency: cur, updated_at: now });
      }
      const from = validDay(b.from) ? b.from : vnDay(now).slice(0, 8) + "01";
      const q = [];
      if (del.length) q.push(DB.prepare("DELETE FROM tech_rates WHERE email = ? AND product IN (SELECT value FROM json_each(?))").bind(email, JSON.stringify(del)));
      if (set.length) q.push(jsonInsert(DB, "tech_rates", ["email", "product", "rate", "currency", "updated_at"], set, "WHERE 1 ON CONFLICT (email, product) DO UPDATE SET rate = excluded.rate, currency = excluded.currency, updated_at = excluded.updated_at"));
      q.push(DB.prepare(TECH_COST_SQL + (email === "*" ? "day >= ?" : "designer = ? AND day >= ?")).bind(...(email === "*" ? [from] : [email, from])));
      await DB.batch(q);
      return json({ ok: true, from });
    }
  }

  /* ---------------- customers */
  if (path === "/api/customers" && method === "GET") {
    if (!(who.can("customers.view") || who.can("orders.edit") || who.can("orders.view"))) return deny();
    const list = await rows(DB.prepare(`SELECT c.*, COUNT(o.id) AS orders, COALESCE(SUM(o.total), 0) AS billed, COALESCE(SUM(o.paid), 0) AS paid_in,
      MAX(o.received_at) AS last_order FROM customers c LEFT JOIN orders o ON o.customer_id = c.id AND o.status != 'cancelled' GROUP BY c.id ORDER BY c.code`));
    const logins = who.can("customers.view") ? await rows(DB.prepare("SELECT email, customer_id FROM customer_logins")) : [];
    return json({ customers: list.map((c) => custOut(c, who, logins)) });
  }
  if (path === "/api/customers/next" && method === "GET") {
    if (!who.can("customers.edit")) return deny();
    const year = vnDay(now).slice(0, 4);
    return json({ code: autoCustomerCode(CUST_KINDS.includes(P.get("kind")) ? P.get("kind") : "doctor", year, (await customerSeq(DB, year)) + 1) });
  }
  // give customers with an old-style code (JAKE, VCAD…) a DR / LAB code, oldest first, numbered within their year
  if (path === "/api/customers/recode" && method === "POST") {
    if (!who.can("customers.edit")) return deny();
    const all = await rows(DB.prepare("SELECT id, code, name, kind, country, email, contact, phone, created_at FROM customers ORDER BY created_at, id"));
    const old = all.filter((c) => !AUTO_CCODE.test(c.code));
    if (!old.length) return json({ ok: true, changed: [] });
    const seqs = {}, taken = new Set(all.map((c) => c.code)), changed = [];
    for (const c of old) {
      const year = vnDay(c.created_at || now).slice(0, 4);
      if (!(year in seqs)) seqs[year] = await customerSeq(DB, year);
      let code; do { code = autoCustomerCode(c.kind, year, ++seqs[year]); } while (taken.has(code));
      taken.add(code); changed.push({ id: c.id, from: c.code, code, search: custSearch({ ...c, code }) });
    }
    for (let i = 0; i < changed.length; i += 300) await DB.prepare(`UPDATE customers SET code = json_extract(j.value, '$.code'), search = json_extract(j.value, '$.search'), updated_at = ?
      FROM json_each(?) j WHERE customers.id = json_extract(j.value, '$.id')`).bind(now, JSON.stringify(changed.slice(i, i + 300))).run();
    return json({ ok: true, changed: changed.map(({ id, from, code }) => ({ id, from, code })) });
  }
  // "pay first": the customer downloads an order's files only once it is paid (owner's choice per customer, 2026-11-25)
  if ((m = path.match(/^\/api\/customers\/(\d+)\/payfirst$/)) && method === "POST") {
    if (!(who.can("customers.edit") || who.can("billing.edit"))) return deny();
    const on = (await body()).on === true;
    const r = await DB.prepare("UPDATE customers SET pay_first = ?, updated_at = ? WHERE id = ?").bind(on ? 1 : 0, now, +m[1]).run();
    if (!r.meta || !r.meta.changes) return json({ error: "Không tìm thấy khách hàng." }, 404);
    return json({ ok: true, pay_first: on });
  }
  if ((m = path.match(/^\/api\/customers\/(\d+)\/tier$/)) && method === "POST") {
    if (!who.can("pricing.manage")) return deny();
    const b = await body();
    const r = await DB.prepare("UPDATE customers SET tier = ?, updated_at = ? WHERE id = ?").bind(cleanTier(b.tier), now, +m[1]).run();
    if (!r.meta || !r.meta.changes) return json({ error: "Không tìm thấy khách hàng." }, 404);
    return json({ ok: true, tier: cleanTier(b.tier) });
  }
  if (path === "/api/customers" && method === "POST") {
    if (!who.can("customers.edit")) return deny();
    const b = await body();
    const r = await saveCustomers(DB, [b], now, false, who.can("pricing.manage"));
    if (r.errors.length) return json({ error: r.errors[0].msg }, 400);
    const c = await DB.prepare("SELECT * FROM customers WHERE code = ?").bind(r.codes[0]).first();
    return json({ customer: custOut(c, who, []) });
  }
  // traits of one customer (staff only; the customer never sees them and orders and cases never copy them)
  if ((m = path.match(/^\/api\/customers\/(\d+)\/traits(?:\/(\d+))?$/))) {
    const cid = +m[1], tid = m[2] ? +m[2] : 0;
    if (method === "GET") {
      if (!who.can("customers.view")) return deny();
      return json({ traits: await rows(DB.prepare("SELECT id, text, by, at, updated FROM customer_traits WHERE customer_id = ? ORDER BY id").bind(cid)) });
    }
    if (!who.can("customers.edit")) return deny();
    if (!await DB.prepare("SELECT id FROM customers WHERE id = ?").bind(cid).first()) return json({ error: "Không tìm thấy khách hàng." }, 404);
    if (method === "POST" && !tid) {
      const text = clip((await body()).text, 300);
      if (!text) return json({ error: "Viết đặc tính cần nhớ về khách." }, 400);
      const cnt = await DB.prepare("SELECT COUNT(*) AS n FROM customer_traits WHERE customer_id = ?").bind(cid).first();
      if (cnt.n >= 60) return json({ error: "Khách này đã có 60 đặc tính. Xóa bớt trước khi thêm." }, 409);
      await DB.prepare("INSERT INTO customer_traits (customer_id, text, by, at, updated) VALUES (?, ?, ?, ?, 0)").bind(cid, text, who.email || "password", now).run();
      return json({ ok: true });
    }
    if (method === "POST" && tid) {
      const text = clip((await body()).text, 300);
      if (!text) return json({ error: "Viết đặc tính cần nhớ về khách." }, 400);
      const r = await DB.prepare("UPDATE customer_traits SET text = ?, updated = ? WHERE id = ? AND customer_id = ?").bind(text, now, tid, cid).run();
      if (!(r.meta && r.meta.changes)) return json({ error: "Không tìm thấy đặc tính này." }, 404);
      return json({ ok: true });
    }
    if (method === "DELETE" && tid) {
      await DB.prepare("DELETE FROM customer_traits WHERE id = ? AND customer_id = ?").bind(tid, cid).run();
      return json({ ok: true });
    }
  }
  if ((m = path.match(/^\/api\/customers\/(\d+)(\/logins)?$/))) {
    const id = +m[1];
    const c = await DB.prepare("SELECT * FROM customers WHERE id = ?").bind(id).first();
    if (!c) return json({ error: "Không tìm thấy khách hàng." }, 404);
    if (m[2] && method === "POST") {
      if (!who.can("customers.edit")) return deny();
      const b = await body(), email = String(b.email || "").trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return json({ error: "Email không hợp lệ." }, 400);
      if (b.remove) { await DB.prepare("DELETE FROM customer_logins WHERE email = ? AND customer_id = ?").bind(email, id).run(); return json({ ok: true }); }
      const prev = await DB.prepare("SELECT customer_id FROM customer_logins WHERE email = ?").bind(email).first();
      await DB.batch([DB.prepare("INSERT OR REPLACE INTO customer_logins (email, customer_id, at) VALUES (?, ?, ?)").bind(email, id, now),
        DB.prepare("UPDATE orders SET customer_id = ?, updated_at = ? WHERE login = ?").bind(id, now, email)]);
      await reallocate(DB, [id, prev && prev.customer_id]);
      return json({ ok: true, moved_from: prev ? prev.customer_id : null });
    }
    if (method === "GET") {
      if (!who.can("customers.view")) return deny();
      const [st, lg, pays] = await DB.batch([
        DB.prepare(`SELECT currency, COUNT(*) AS n, SUM(units) AS units, SUM(total) AS billed, SUM(paid) AS paid_in FROM orders WHERE customer_id = ? AND status != 'cancelled' GROUP BY currency`).bind(id),
        DB.prepare("SELECT email, at FROM customer_logins WHERE customer_id = ?").bind(id),
        DB.prepare("SELECT currency, SUM(amount) AS a FROM payments WHERE customer_id = ? GROUP BY currency").bind(id),
      ]);
      const stats = (st.results || []).map((s) => {
        const inn = ((pays.results || []).find((p) => p.currency === s.currency) || {}).a || 0;
        return { currency: s.currency, orders: s.n, units: s.units, ...(canMoney(who) ? { billed: s.billed, paid: s.paid_in, due: rnd(s.billed - s.paid_in, s.currency), credit: rnd(Math.max(0, inn - s.paid_in), s.currency) } : {}) };
      });
      for (const p of pays.results || []) if (canMoney(who) && !stats.some((s) => s.currency === p.currency)) stats.push({ currency: p.currency, orders: 0, units: 0, billed: 0, paid: 0, due: 0, credit: rnd(p.a, p.currency) });
      return json({ customer: { ...custOut(c, who, []), pay_first: !!c.pay_first }, logins: lg.results || [], stats });
    }
    if (method === "DELETE") {
      if (!who.can("customers.edit")) return deny();
      const used = await DB.prepare("SELECT (SELECT COUNT(*) FROM orders WHERE customer_id = ?1) + (SELECT COUNT(*) FROM payments WHERE customer_id = ?1) AS n").bind(id).first();
      if (used.n) return json({ error: "Khách đã có đơn hàng hoặc thanh toán, không xóa được. Bỏ chọn \"Đang hợp tác\" để ẩn khách." }, 409);
      await DB.batch([DB.prepare("DELETE FROM customers WHERE id = ?").bind(id), DB.prepare("DELETE FROM customer_logins WHERE customer_id = ?").bind(id),
        DB.prepare("DELETE FROM prices WHERE customer_id = ?").bind(id), DB.prepare("DELETE FROM customer_traits WHERE customer_id = ?").bind(id)]);
      return json({ ok: true });
    }
  }

  /* ---------------- payments */
  if (path === "/api/payments" && method === "GET") {
    if (!canMoney(who)) return deny();
    const w = [], a = [];
    if (P.get("customer")) { w.push("p.customer_id = ?"); a.push(+P.get("customer") || 0); }
    if (validDay(P.get("from"))) { w.push("p.day >= ?"); a.push(P.get("from")); }
    if (validDay(P.get("to"))) { w.push("p.day <= ?"); a.push(P.get("to")); }
    if (P.get("order")) { w.push("p.order_id = ?"); a.push(+P.get("order") || 0); }
    const list = await rows(DB.prepare(`SELECT p.*, c.code AS customer_code, c.name AS customer_name, o.code AS order_code FROM payments p
      JOIN customers c ON c.id = p.customer_id LEFT JOIN orders o ON o.id = p.order_id ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY p.day DESC, p.id DESC LIMIT 2000`).bind(...a));
    return json({ payments: list });
  }
  if (path === "/api/payments" && method === "POST") {
    if (!who.can("billing.edit")) return deny();
    const b = await body();
    const r = await savePayments(DB, [b], actor, now);
    if (r.errors.length) return json({ error: r.errors[0].msg }, 400);
    const credit = await reallocate(DB, r.customers);
    return json({ ok: true, credit });
  }
  if ((m = path.match(/^\/api\/payments\/(\d+)$/)) && method === "DELETE") {
    if (!who.can("billing.edit")) return deny();
    const p = await DB.prepare("SELECT customer_id FROM payments WHERE id = ?").bind(+m[1]).first();
    if (!p) return json({ error: "Không tìm thấy khoản thanh toán." }, 404);
    await DB.prepare("DELETE FROM payments WHERE id = ?").bind(+m[1]).run();
    await reallocate(DB, [p.customer_id]);
    return json({ ok: true });
  }

  /* ---------------- orders */
  if (path === "/api/orders/next-code" && method === "GET") {
    const day = validDay(P.get("day")) ? P.get("day") : vnDay(now);
    return json({ code: codeOf(day, await nextSeq(DB, day)), day });
  }
  if (path === "/api/orders/dash" && method === "GET") { await dailyClean(env, DB, now); return orderDash(DB, who, now); }
  // while an order is typed in: is it already in the book? (only what is needed to recognise it, never money)
  if (path === "/api/orders/dupes" && method === "GET") {
    if (!who.can("orders.edit")) return deny();
    return json({ dupes: await findDupes(DB, who, { customer_id: P.get("customer"), patient: P.get("patient"), ref: P.get("ref"), exclude: P.get("exclude"), now }) });
  }
  // what needs this person in the order book (the bell and the dashboard); portal cases are counted by the page from its list
  if (path === "/api/todo" && method === "GET") {
    const me = who.email || "", list = [], q = [];
    const add = (key, text, href, sql, ...args) => { list.push({ key, text, href }); q.push(DB.prepare(sql).bind(...args)); };
    const OPEN = "status NOT IN ('delivered', 'cancelled')";
    if (who.can("cases.design") && me) {
      add("design", "đơn cần thiết kế", "#orders?designer=me&status=new,design", "SELECT COUNT(*) AS n FROM orders WHERE designer = ? AND status IN ('new', 'design')", me);
      add("fix", "đơn bị trả sửa (QC / bác sĩ)", "#orders?designer=me&status=fix,revise", "SELECT COUNT(*) AS n FROM orders WHERE designer = ? AND status IN ('fix', 'revise')", me);
    }
    if (who.can("cases.qc")) add("qc", "đơn chờ QC", "#orders?status=qc", "SELECT COUNT(*) AS n FROM orders WHERE status = 'qc' AND (qc = ? OR qc = '')", me);
    if (who.can("cases.assign") && !techOnly(who)) add("free", "đơn chưa giao KTV", "#orders?designer=none&status=open", `SELECT COUNT(*) AS n FROM orders WHERE designer = '' AND ${OPEN}`);
    if ((who.can("cases.deliver") || who.can("cases.status")) && !techOnly(who)) add("ready","đơn đã qua QC / bác sĩ đã duyệt, chờ giao", "#orders?status=ready,approved", "SELECT COUNT(*) AS n FROM orders WHERE status IN ('ready', 'approved')");
    const sc = orderScope(who);
    // the notes: answers of the customer for the KTV (and whoever runs the cases), notes waiting to be released, cases with only a link
    if (who.can("cases.design") && me) add("approved", "đơn khách đã duyệt, cần gửi file hoàn chỉnh", "#orders?designer=me&status=approved", "SELECT COUNT(*) AS n FROM orders WHERE designer = ? AND status = 'approved'", me);
    if (who.can("cases.design") || freeNote(who)) add("answered", "đơn khách đã trả lời note", "#orders?flag=answered", `SELECT COUNT(*) AS n FROM orders o WHERE ${sc.sql} AND ${FLAG_SQL.answered}`, ...sc.args);
    if (freeNote(who)) add("pending", "đơn có note chờ duyệt", "#orders?flag=pending", `SELECT COUNT(*) AS n FROM orders o WHERE ${sc.sql} AND ${FLAG_SQL.pending}`, ...sc.args);
    if (who.can("cases.assign") && seesCust(who)) add("links", "ca chỉ có link, cần đưa file vào để giao KTV", "#orders?flag=links", `SELECT COUNT(*) AS n FROM orders o WHERE ${FLAG_SQL.links}`);
    add("late", "đơn quá hạn", "#orders?status=open&sort=due", `SELECT COUNT(*) AS n FROM orders o WHERE ${sc.sql} AND o.due_at > 0 AND o.due_at < ? AND o.${OPEN}`, ...sc.args, now);
    if (who.can("cases.notes") && me) add("chat", "đơn có tin nhắn nội bộ mới", "#orders?status=open", `SELECT COUNT(*) AS n FROM orders o LEFT JOIN order_reads r ON r.order_id = o.id AND r.email = ?
      WHERE ${sc.sql} AND o.last_msg_at > COALESCE(r.at, 0) AND o.last_msg_by != ? AND o.last_msg_at > ?`, me, ...sc.args, me, now - 60 * DAY_MS);
    const res = await DB.batch(q);
    return json({ items: list.map((x, i) => ({ ...x, n: ((res[i].results || [])[0] || {}).n || 0 })).filter((x) => x.n > 0) });
  }
  if (path === "/api/orders/unread" && method === "GET") {
    const sc = orderScope(who);
    if (!who.can("cases.notes")) return json({ count: 0 });
    const r = await DB.prepare(`SELECT COUNT(*) AS n FROM orders o LEFT JOIN order_reads r ON r.order_id = o.id AND r.email = ?
      WHERE ${sc.sql} AND o.last_msg_at > COALESCE(r.at, 0) AND o.last_msg_by != ? AND o.last_msg_at > ?`).bind(who.email, ...sc.args, who.email, now - 60 * DAY_MS).first();
    return json({ count: r ? r.n : 0 });
  }
  if (path === "/api/orders" && method === "GET") return listOrders(DB, who, P, now);
  if (path === "/api/orders" && method === "POST") {
    if (!who.can("orders.edit")) return deny();
    const b = await body();
    const o = await createOrder(env, DB, b, who, now);
    return json({ order: o }, 201);
  }
  // team chat files, direct upload: POST /files/presign {fid, sizes} → {urls} (one per part, straight to R2), or {urls: null}
  if ((m = path.match(/^\/api\/orders\/(\d+)\/files\/presign$/)) && method === "POST") {
    const id = +m[1];
    const o = await DB.prepare("SELECT id, designer, qc, status FROM orders WHERE id = ?").bind(id).first();
    if (!o || !seesOrder(who, o)) return json({ error: "Không tìm thấy đơn hàng." }, 404);
    if (!who.can("cases.notes")) return deny();
    return presignOrder(env, DB, id, await body());
  }
  // picture of a 3D file in the team chat: the browser that has the model draws it (JPEG, at most THUMB_MAX) and sends it
  // once; everyone in the chat then sees it without downloading the file. The first picture stays (never replaced).
  if ((m = path.match(/^\/api\/orders\/(\d+)\/files\/([A-Za-z0-9]{10})\/thumb$/))) {
    const id = +m[1];
    const o = await DB.prepare("SELECT id, designer, qc, status FROM orders WHERE id = ?").bind(id).first();
    if (!o || !seesOrder(who, o)) return json({ error: "Không tìm thấy đơn hàng." }, 404);
    if (!who.can("cases.notes")) return deny();
    const f = await DB.prepare("SELECT fid, thumb FROM order_files WHERE order_id = ? AND fid = ?").bind(id, m[2]).first();
    if (!f) return json({ error: "Không tìm thấy file." }, 404);
    if (method === "GET") {
      if (P.get("q")) return json({ th: !!f.thumb });   // has the sender's browser sent it yet? (no 404 in the console)
      if (!f.thumb) return json({ error: "File này chưa có ảnh xem trước." }, 404);
      return new Response(b64urlDecode(f.thumb), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=604800", ...PRIVATE_HEADERS } });
    }
    if (method === "POST") {
      if (parseInt(request.headers.get("Content-Length") || "0", 10) > THUMB_MAX) return json({ error: "Ảnh xem trước quá lớn." }, 413);
      const img = new Uint8Array(await request.arrayBuffer());
      if (img.length < 100 || img.length > THUMB_MAX || img[0] !== 0xff || img[1] !== 0xd8 || img[2] !== 0xff) return json({ error: "Ảnh xem trước không hợp lệ." }, 400);
      if (f.thumb) return json({ ok: true, saved: false });
      const r = await DB.prepare("UPDATE order_files SET thumb = ? WHERE order_id = ? AND fid = ? AND thumb = ''").bind(b64urlEncode(img), id, f.fid).run();
      return json({ ok: true, saved: !!(r.meta && r.meta.changes) });
    }
    return json({ error: "Method not allowed." }, 405);
  }
  // notes for the customer: GET list; POST {vi, en, kind} adds; POST /<nid> {vi, en, kind} edits or {done} marks; DELETE /<nid>;
  // POST /translate {text} → {en} (nothing is saved). The KTV of the order, whoever delivers, or whoever may message customers.
  // The customer's own answers and change requests are in the same list (side "client"): read by the team, changed by nobody.
  // With Settings › noteReview on, a KTV's note (ok 0) reaches the customer only after POST /<nid> {release: true}.
  if ((m = path.match(/^\/api\/orders\/(\d+)\/notes(?:\/(\d+|translate))?$/))) {
    const id = +m[1];
    const o = await DB.prepare(ORDER_SELECT + " WHERE o.id = ?").bind(id).first();
    if (!o || !seesOrder(who, o)) return json({ error: "Không tìm thấy đơn hàng." }, 404);
    const mayWrite = canNote(who, o);
    if (!who.can("cases.notes") && !mayWrite) return deny();
    const mine = (n) => n.side !== "client" && (freeNote(who) || (!!who.email && n.by === who.email));
    const review = !freeNote(who) && (await loadSettings(env)).noteReview === true;
    const list = async () => {
      const [nl, ac] = await DB.batch([DB.prepare("SELECT * FROM order_notes WHERE order_id = ? ORDER BY id DESC").bind(id),
        DB.prepare("SELECT COUNT(*) AS n FROM customer_logins WHERE customer_id = ?").bind(o.customer_id)]);
      const terms = seesCust(who) ? null : custTerms({ ...o, more: (nl.results || []).filter((n) => n.side === "client").map((n) => n.name) });
      return json({ notes: (nl.results || []).map((n) => ({ ...n, done: !!n.done, ok: !!n.ok, edit: mayWrite && mine(n), ...(n.side === "client" && terms ? { vi: mask(n.vi, terms), en: mask(n.en, terms), name: "" } : {}) })),
        canWrite: mayWrite, canRelease: freeNote(who), review, accounts: ((ac.results || [])[0] || {}).n || 0 });
    };
    if (method === "GET" && !m[2]) return list();
    if (!mayWrite) return json({ error: "Chỉ KTV của đơn hoặc người phụ trách khách mới viết note cho khách." }, 403);
    if (m[2] === "translate") {
      if (method !== "POST") return json({ error: "Method not allowed." }, 405);
      const text = clip((await body()).text, NOTE_LEN);
      if (text.length < 3) return json({ error: "Viết nội dung note trước." }, 400);
      return json({ en: clip(await translateText(env, text, "en"), NOTE_LEN * 2) });
    }
    const checked = (b) => {
      const vi = clip(b.vi, NOTE_LEN), en = clip(b.en, NOTE_LEN * 2);
      if (vi.length < 3) throw bookErr("Viết nội dung note.");
      if (en.length < 2) throw bookErr("Cần có bản tiếng Anh cho khách đọc.");
      const hit = freeNote(who) ? "" : contactIn(vi) || contactIn(en);
      if (hit) throw bookErr("Note cho khách không được có " + hit + ". Mọi liên hệ với khách đi qua D.EIGHT.");
      // the KTV's own name would tell the customer who designs their cases
      const own = freeNote(who) ? "" : String(who.name || "").trim();
      if (/\S\s+\S/.test(own) && [vi, en].some((t) => fold(t).includes(fold(own)))) throw bookErr("Note cho khách không ghi tên KTV. Khách chỉ thấy D.EIGHT.");
      return { vi, en, kind: b.kind === "ask" ? "ask" : "info" };
    };
    if (method === "POST" && !m[2]) {
      const n = checked(await body());
      const cnt = await DB.prepare("SELECT COUNT(*) AS n FROM order_notes WHERE order_id = ? AND side = 'd8'").bind(id).first();
      if (cnt.n >= NOTES_MAX) return json({ error: "Đơn này đã có " + NOTES_MAX + " note. Xóa bớt note cũ trước." }, 409);
      await DB.batch([DB.prepare("INSERT INTO order_notes (order_id, kind, vi, en, by, name, at, updated, done, ok) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)").bind(id, n.kind, n.vi, n.en, actor, actorName, now, now, review ? 0 : 1),
        ...chatSys(DB, id, actor, actorName, (review ? "Note chờ duyệt: " : n.kind === "ask" ? "Note cho khách (cần trao đổi): " : "Note cho khách: ") + n.vi, now)]);
      if (!review) await touchJobForFiles(env, o.job_id, now);
      return list();
    }
    const n = m[2] ? await DB.prepare("SELECT * FROM order_notes WHERE id = ? AND order_id = ?").bind(+m[2], id).first() : null;
    if (!n) return json({ error: "Không tìm thấy note này." }, 404);
    if (!mine(n)) return json({ error: n.side === "client" ? "Đây là lời của khách, không sửa được." : "Bạn chỉ sửa được note do mình viết." }, 403);
    if (method === "POST") {
      const b = await body();
      if (b.release === true) {
        if (!freeNote(who)) return json({ error: "Chỉ người phụ trách khách mới duyệt note." }, 403);
        if (n.ok) return list();
        await DB.batch([DB.prepare("UPDATE order_notes SET ok = 1, at = ?, updated = ? WHERE id = ?").bind(now, now, n.id),
          ...chatSys(DB, id, actor, actorName, "Đã duyệt note, gửi khách: " + n.vi, now)]);
      } else if (typeof b.done === "boolean" && b.vi === undefined) {
        if (!!n.done === b.done) return list();
        await DB.batch([DB.prepare("UPDATE order_notes SET done = ?, updated = ? WHERE id = ?").bind(b.done ? 1 : 0, now, n.id),
          ...chatSys(DB, id, actor, actorName, (b.done ? "Đã xử lý xong note cho khách: " : "Mở lại note cho khách: ") + n.vi, now)]);
      } else {
        const x = checked(b);
        // a question that is asked again waits for the customer again; with noteReview on, a changed note waits for the owner again
        await DB.batch([DB.prepare("UPDATE order_notes SET vi = ?, en = ?, kind = ?, updated = ?, answered = 0, ok = ? WHERE id = ?").bind(x.vi, x.en, x.kind, now, review ? 0 : n.ok, n.id),
          ...chatSys(DB, id, actor, actorName, "Sửa note cho khách: " + x.vi, now)]);
      }
      await touchJobForFiles(env, o.job_id, now);
      return list();
    }
    if (method === "DELETE") {
      await DB.batch([DB.prepare("DELETE FROM order_notes WHERE id = ? OR reply_to = ?").bind(n.id, n.id), ...chatSys(DB, id, actor, actorName, "Xóa note cho khách: " + n.vi, now)]);
      await touchJobForFiles(env, o.job_id, now);
      return list();
    }
    return json({ error: "Method not allowed." }, 405);
  }
  // send a team-chat file to the customer, or take it back: POST /files/<fid>/send {on}. The customer portal shows it at once.
  if ((m = path.match(/^\/api\/orders\/(\d+)\/files\/([A-Za-z0-9]{10})\/send$/)) && method === "POST") {
    const id = +m[1];
    const o = await DB.prepare("SELECT id, designer, qc, status, job_id FROM orders WHERE id = ?").bind(id).first();
    if (!o || !seesOrder(who, o)) return json({ error: "Không tìm thấy đơn hàng." }, 404);
    if (!who.can("cases.notes") || !canSendFiles(who, o)) return json({ error: "Chỉ KTV của đơn hoặc người có quyền giao file mới gửi file cho khách." }, 403);
    const f = await DB.prepare("SELECT fid, name, final, st FROM order_files WHERE order_id = ? AND fid = ?").bind(id, m[2]).first();
    if (!f || f.st === "gone") return json({ error: f ? "File này đã được dọn sau khi giao ca." : "Không tìm thấy file." }, f ? 410 : 404);
    const on = (await body()).on !== false;
    if (!!f.final === on) return json({ ok: true, final: on, changed: false });
    await DB.batch([DB.prepare("UPDATE order_files SET final = ?, final_at = ?, final_by = ? WHERE order_id = ? AND fid = ?").bind(on ? 1 : 0, on ? now : 0, on ? actor : "", id, f.fid),
      ...chatSys(DB, id, actor, actorName, (on ? "Đã gửi khách: " : "Đã thu hồi khỏi cổng khách: ") + f.name, now)]);
    const delivered = on && (await autoDeliver(env, DB, o, actor, actorName, now));
    await touchJobForFiles(env, o.job_id, now);
    return json({ ok: true, final: on, changed: true, ...(delivered ? { delivered } : {}) });
  }
  // files in the team chat: PUT parts /files/<fid>/<n>, then POST /files {files, text, final}; GET /files/<fid> downloads.
  // final: true = sent to the customer as well (the KTV of the order, or whoever may deliver)
  if ((m = path.match(/^\/api\/orders\/(\d+)\/files(?:\/([A-Za-z0-9]{10})(?:\/(\d{1,2}))?)?$/))) {
    const id = +m[1];
    const o = await DB.prepare("SELECT id, designer, qc, status, job_id FROM orders WHERE id = ?").bind(id).first();
    if (!o || !seesOrder(who, o)) return json({ error: "Không tìm thấy đơn hàng." }, 404);
    if (!who.can("cases.notes")) return deny();
    if (m[2] && m[3] && method === "PUT") return putOrderPart(request, env, DB, id, m[2], +m[3]);
    if (!m[2] && method === "POST") {
      const b = await body();
      const final = b.final === true;
      if (final && !canSendFiles(who, o)) return json({ error: "Chỉ KTV của đơn hoặc người có quyền giao file mới gửi file cho khách." }, 403);
      const files = await stagedFiles(env, id, b.files, actor, now);
      if (!files.length) return json({ error: "Không nhận được file. Thử gửi lại." }, 400);
      await attachOrderFiles(DB, id, files, { by: actor, name: actorName, text: clip(b.text, 4000), now, final });
      let delivered = false;
      if (final) { delivered = await autoDeliver(env, DB, o, actor, actorName, now); await touchJobForFiles(env, o.job_id, now); }
      return json({ ok: true, files: files.length, fids: files.map((f) => f.fid), ...(delivered ? { delivered } : {}) });
    }
    if (m[2] && !m[3] && method === "GET") {
      const f = await DB.prepare("SELECT fid, name, parts, gz, st, by FROM order_files WHERE order_id = ? AND fid = ?").bind(id, m[2]).first();
      if (!f) return json({ error: "Không tìm thấy file." }, 404);
      if (f.by === "client" && !seesCust(who)) f.name = mask(f.name, custTerms(await DB.prepare(ORDER_SELECT + " WHERE o.id = ?").bind(id).first()));
      return partsResponse(env, f, (n) => orderPartKey(id, f.fid, n));
    }
    return json({ error: "Method not allowed." }, 405);
  }
  if ((m = path.match(/^\/api\/orders\/(\d+)(\/[a-z]+)?(\/\d+)?(\/img)?$/))) {
    const id = +m[1], sub = m[2] || "";
    const o = await DB.prepare(ORDER_SELECT + " WHERE o.id = ?").bind(id).first();
    if (!o || !seesOrder(who, o)) return json({ error: "Không tìm thấy đơn hàng." }, 404);

    if (sub === "" && method === "GET") {
      const root = o.code.replace(/[RC].*$/, "");
      const [it, rel, rd, sf, pc] = await DB.batch([
        DB.prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY sort, id").bind(id),
        DB.prepare("SELECT id, code, kind, status, day, parent_id FROM orders WHERE code = ? OR code LIKE ? ORDER BY cday, seq, code").bind(root, root + "%"),
        DB.prepare("SELECT at FROM order_reads WHERE email = ? AND order_id = ?").bind(who.email, id),
        DB.prepare("SELECT fid, name, size, final_at, final_by, thumb != '' AS th FROM order_files WHERE order_id = ? AND final = 1 ORDER BY final_at, id").bind(id),
        DB.prepare("SELECT (SELECT COUNT(*) FROM customer_logins WHERE customer_id = ?1) AS accounts, (SELECT pay_first FROM customers WHERE id = ?1) AS pay_first").bind(o.customer_id),
      ]);
      const related = (rel.results || []).filter((x) => x.code === root || /^[RC]/.test(x.code.slice(root.length)));
      const out = { order: orderOut(o, who), items: (it.results || []).map((x) => itemOut(x, canMoney(who))), related, readAt: (rd.results[0] || {}).at || 0 };
      // what the customer gets: the files sent to them, whether they have a portal account to see them, and the "pay first" lock
      const p = (pc.results || [])[0] || {};
      out.sent = (sf.results || []).map((f) => ({ fid: f.fid, name: f.name, size: f.size, at: f.final_at, by: f.final_by, ...(f.th ? { th: 1 } : {}) }));
      // (whether it is paid is money: only for those who see money, never for a KTV)
      out.portal = { accounts: p.accounts || 0, canSend: !!(who.can("cases.notes") && canSendFiles(who, o)),
        ...(canMoney(who) ? { payFirst: !!p.pay_first, locked: filesLocked(o, !!p.pay_first) } : {}) };
      if (who.can("customers.view")) out.customer = await DB.prepare("SELECT id, code, name, kind, country, currency, contact, email, phone FROM customers WHERE id = ?").bind(o.customer_id).first();
      if (canMoney(who)) out.payments = await rows(DB.prepare("SELECT id, day, amount, currency, method, ref, note FROM payments WHERE order_id = ? ORDER BY day").bind(id));
      return json(out);
    }
    if (sub === "" && method === "POST") {
      if (!who.can("orders.edit") && !who.can("billing.edit") && !who.can("cases.assign") && !who.can("cases.status")) return deny();
      const b = await body();
      const out = await updateOrder(env, DB, o, b, who, now);
      return json({ order: out });
    }
    if (sub === "" && method === "DELETE") {
      if (!who.can("orders.delete")) return deny();
      if (o.job_id) return json({ error: "Đơn này khách gửi qua cổng khách hàng. Hãy hủy ca thay vì xóa." }, 409);
      const kids = await DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE parent_id = ?").bind(id).first();
      if (kids.n) return json({ error: "Đơn đã có đơn làm lại / làm tiếp. Xóa các đơn đó trước." }, 409);
      await DB.batch([DB.prepare("DELETE FROM order_items WHERE order_id = ?").bind(id), DB.prepare("DELETE FROM order_msgs WHERE order_id = ?").bind(id),
        DB.prepare("DELETE FROM order_files WHERE order_id = ?").bind(id), DB.prepare("DELETE FROM order_notes WHERE order_id = ?").bind(id), DB.prepare("DELETE FROM order_log WHERE order_id = ?").bind(id),
        DB.prepare("DELETE FROM order_reads WHERE order_id = ?").bind(id), DB.prepare("UPDATE payments SET order_id = NULL WHERE order_id = ?").bind(id),
        DB.prepare("DELETE FROM orders WHERE id = ?").bind(id)]);
      await reallocate(DB, [o.customer_id]);
      return json({ ok: true });
    }
    // the cost this customer sees for this case, typed by the owner: {fee, paid, note}; fee empty = take it off the portal
    if (sub === "/cost" && method === "POST") {
      if (!(who.viaKey || who.can("billing.edit"))) return deny();
      const b = await body(), empty = b.fee === null || b.fee === undefined || String(b.fee).trim() === "";
      const fee = empty ? null : rnd(numv(b.fee), o.currency), paid = empty || b.paid === null || b.paid === undefined || String(b.paid).trim() === "" ? 0 : rnd(numv(b.paid), o.currency);
      if (!empty && !(fee >= 0 && fee < 1e10)) return json({ error: "Chi phí không hợp lệ." }, 400);
      if (!(paid >= 0)) return json({ error: "Số tiền đã trả không hợp lệ." }, 400);
      if (paid > (fee || 0)) return json({ error: "Số đã trả đang lớn hơn chi phí." }, 400);
      await DB.prepare("UPDATE orders SET fee = ?, fee_paid = ?, fee_note = ?, fee_at = ? WHERE id = ?").bind(fee, paid, empty ? "" : clip(b.note, 200), empty ? 0 : now, id).run();
      return json({ order: orderOut(await DB.prepare(ORDER_SELECT + " WHERE o.id = ?").bind(id).first(), who) });
    }
    if (sub === "/act" && method === "POST") return orderAction(env, DB, o, await body(), who, now);
    if (sub === "/next" && method === "GET") {
      if (!who.can("orders.edit")) return deny();
      const kind = P.get("kind") === "continue" ? "continue" : "redo";
      return json({ code: await childCode(DB, o, kind), kind, stage: ((parseCode(o.code) || {}).stage || 1) + (kind === "continue" ? 1 : 0) });
    }
    // the order's 3D links with what the message to the doctor needs (title, description, until when): read only when asked
    if (sub === "/previews" && method === "GET") {
      if (!(who.can("links.manage") || who.can("cases.deliver"))) return deny();
      let list = []; try { list = JSON.parse(o.previews || "[]"); } catch {}
      const items = [];
      for (const pid of list.filter((x) => ID_RE.test(x)).slice(-20)) {
        let meta = null; try { meta = JSON.parse(await env.CASES.get("meta:" + pid) || "null"); } catch {}
        if (meta && meta.e > now) items.push({ id: pid, url: `${url.origin}/v/${pid}`, ...publicMeta(meta) });
      }
      return json({ items });
    }
    if (sub === "/previews" && method === "POST") {
      if (!(who.can("links.manage") || who.can("cases.deliver"))) return deny();
      const b = await body();
      if (!ID_RE.test(b.linkId || "")) return json({ error: "Mã link không hợp lệ." }, 400);
      let list = []; try { list = JSON.parse(o.previews || "[]"); } catch {}
      list = list.filter((x) => x !== b.linkId);
      if (!b.remove) list.push(b.linkId);
      const q = [DB.prepare("UPDATE orders SET previews = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(list.slice(-20)), now, id)];
      if (!b.remove && !o.job_id && ["new", "design", "ready", "revise"].includes(o.status)) q.push(DB.prepare("UPDATE orders SET status = 'review' WHERE id = ?").bind(id), logSt(DB, id, "review", now));
      if (!b.remove) q.push(...chatSys(DB, id, actor, actorName, "Gửi bản xem 3D cho bác sĩ", now));
      await DB.batch(q);
      return json({ order: orderOut(await DB.prepare(ORDER_SELECT + " WHERE o.id = ?").bind(id).first(), who) });
    }
    // team chat for this order (KTV, QC, admin; never the customer)
    if (sub === "/chat") {
      if (!who.can("cases.notes")) return deny();
      if (m[3] && m[4] && method === "GET") {
        const msg = await DB.prepare("SELECT img FROM order_msgs WHERE id = ? AND order_id = ?").bind(+m[3].slice(1), id).first();
        if (!msg || !msg.img) return json({ error: "Không tìm thấy ảnh." }, 404);
        const store = partStore(env, msg.img.startsWith("r2:") ? "r2" : "kv");
        const s = await store.stream(msg.img.replace(/^(r2|kv):/, ""));
        if (!s) return json({ error: "Ảnh đã hết hạn." }, 410);
        return new Response(s, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400", ...PRIVATE_HEADERS } });
      }
      if (method === "GET") {
        const after = parseInt(P.get("after") || "0", 10) || 0;
        const [ml, fl, sent] = await DB.batch([DB.prepare(`SELECT id, at, by, name, kind, text, img != '' AS img FROM order_msgs WHERE order_id = ? AND id > ? ORDER BY id DESC LIMIT 300`).bind(id, after),
          DB.prepare("SELECT msg_id, fid, name, size, thumb != '' AS th, final, by, st FROM order_files WHERE order_id = ? AND msg_id > ? ORDER BY id").bind(id, after),
          DB.prepare("SELECT fid FROM order_files WHERE order_id = ? AND final = 1").bind(id)]);
        const list = ml.results || [], byMsg = new Map(), terms = seesCust(who) ? null : custTerms(o);
        const nameOf = (f) => (terms && f.by === "client" ? mask(f.name, terms) : f.name); // a file the customer added: no name of theirs for the KTV
        for (const f of fl.results || []) { if (!byMsg.has(f.msg_id)) byMsg.set(f.msg_id, []); byMsg.get(f.msg_id).push({ fid: f.fid, name: nameOf(f), size: f.size, ...(f.th ? { th: 1 } : {}), ...(f.final ? { final: 1 } : {}), ...(f.by === "client" ? { cust: 1 } : {}), ...(f.st === "gone" ? { gone: 1 } : {}) }); }
        for (const x of list) if (byMsg.has(x.id)) x.files = byMsg.get(x.id);
        if (P.get("read") !== "0" && who.email) await DB.prepare("INSERT OR REPLACE INTO order_reads (email, order_id, at) VALUES (?, ?, ?)").bind(who.email, id, now).run();
        // finals: every file of the order sent to the customer, so a file sent from another screen shows as sent here too
        return json({ msgs: list.reverse(), finals: (sent.results || []).map((x) => x.fid) });
      }
      if (method === "POST") {
        const b = await body();
        const text = clip(b.text, 4000);
        let img = "";
        if (typeof b.img === "string" && b.img) {
          const mm = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(b.img);
          if (!mm) return json({ error: "Ảnh phải là JPEG." }, 400);
          const bin = Uint8Array.from(atob(mm[1]), (ch) => ch.charCodeAt(0));
          if (bin.length > IMG_MAX) return json({ error: "Ảnh quá lớn." }, 413);
          const key = "oimg:" + id + ":" + now.toString(36) + newId().slice(0, 4);
          if (env.FILES) { await env.FILES.put(key, bin); img = "r2:" + key; }
          else { await env.CASES.put(key, bin, { expiration: Math.floor(now / 1000) + 400 * 86400 }); img = "kv:" + key; }
        }
        if (!text && !img) return json({ error: "Tin nhắn trống." }, 400);
        await DB.batch([DB.prepare("INSERT INTO order_msgs (order_id, at, by, name, kind, text, img) VALUES (?, ?, ?, ?, 'msg', ?, ?)").bind(id, now, actor, actorName, text, img),
          DB.prepare("UPDATE orders SET last_msg_at = ?, last_msg_by = ? WHERE id = ?").bind(now, actor, id),
          DB.prepare("INSERT OR REPLACE INTO order_reads (email, order_id, at) VALUES (?, ?, ?)").bind(actor, id, now)]);
        return json({ ok: true });
      }
    }
  }

  /* ---------------- reports, export, import */
  if (path === "/api/reports" && method === "GET") {
    if (!who.can("reports.view")) return deny();
    return reportData(DB, who, P, now);
  }
  // KTV pages: the whole team (managers) and one KTV — month, work in hand, QC returns, redos, pay
  if (path === "/api/tech" && method === "GET") {
    if (!canTeam(who)) return deny();
    return techTeam(DB, who, P, now);
  }
  if ((m = path.match(/^\/api\/tech\/([^/]+)$/)) && method === "GET") {
    let email = "";
    try { email = decodeURIComponent(m[1]).trim().toLowerCase(); } catch { return json({ error: "Email không hợp lệ." }, 400); }
    if (!canTeam(who) && !(who.email && email === who.email && who.can("cases.design"))) return deny();
    return techOne(DB, who, email, P, now);
  }
  if (path === "/api/export" && method === "GET") {
    if (!who.can("export.csv")) return deny();
    return exportData(DB, who, P, now);
  }
  if ((m = path.match(/^\/api\/import\/(products|customers|prices|orders|payments)$/)) && method === "POST") {
    const b = await body();
    const list = Array.isArray(b.rows) ? b.rows.slice(0, 200) : [];
    const kind = m[1];
    if (kind === "products") {
      if (!who.can("pricing.manage")) return deny();
      const out = upsertProducts(DB, list, now, true);
      if (out.errors.length && !b.partial) return json({ errors: out.errors, done: 0 }, 400);
      if (out.stmts.length) await DB.batch(out.stmts);
      return json({ done: out.count, errors: out.errors });
    }
    if (kind === "customers") {
      if (!who.can("customers.edit")) return deny();
      const r = await saveCustomers(DB, list, now, b.partial);
      return json({ done: r.codes.length, errors: r.errors }, r.errors.length && !b.partial ? 400 : 200);
    }
    if (kind === "prices") {
      if (!who.can("pricing.manage")) return deny();
      const out = await priceRows(DB, list);
      if (out.errors.length && !b.partial) return json({ errors: out.errors, done: 0 }, 400);
      if (out.rows.length) await DB.batch(priceStmts(DB, out.rows, now));
      return json({ done: out.rows.length, errors: out.errors });
    }
    if (kind === "payments") {
      if (!who.can("billing.edit")) return deny();
      const r = await savePayments(DB, list, actor, now, b.partial);
      if (r.errors.length && !b.partial) return json({ errors: r.errors, done: 0 }, 400);
      await reallocate(DB, r.customers);
      return json({ done: r.count, errors: r.errors });
    }
    if (!who.can("orders.edit")) return deny();
    return importOrders(env, DB, list.slice(0, 100), who, now, !!b.partial, !!b.dry);
  }
  return json({ error: "Không tìm thấy." }, 404);
}

/* ---- products */
const SAMPLE_PRODUCTS = [
  ["CR", "Crown & bridge", "unit", "Mão răng (giải phẫu)", "Crown (full anatomy)"],
  ["CP", "Crown & bridge", "unit", "Sườn / mão cut-back", "Coping / cutback"],
  ["PT", "Crown & bridge", "unit", "Nhịp cầu", "Bridge pontic"],
  ["VN", "Crown & bridge", "unit", "Veneer", "Veneer"],
  ["IO", "Crown & bridge", "unit", "Inlay / onlay", "Inlay / onlay"],
  ["PC", "Crown & bridge", "unit", "Cùi giả có chốt", "Post and core"],
  ["IMC", "Implant restorations", "unit", "Mão trên implant (bắt vít / Ti-base)", "Implant crown (screw-retained / Ti-base)"],
  ["IMA", "Implant restorations", "unit", "Abutment cá nhân hóa", "Custom abutment"],
  ["IMAC", "Implant restorations", "unit", "Abutment cá nhân hóa + mão", "Custom abutment + crown"],
  ["AOX", "All-on-X & bars", "arch", "Cầu hybrid All-on-X", "All-on-X hybrid bridge"],
  ["BAR", "All-on-X & bars", "arch", "Thanh bar", "Bar"],
  ["PMMA", "All-on-X & bars", "arch", "Phục hình tạm PMMA", "Provisional (PMMA)"],
  ["SG", "Surgical guides", "arch", "Máng hướng dẫn phẫu thuật", "Surgical guide"],
  ["WX", "Wax-up & smile design", "unit", "Wax-up kỹ thuật số", "Digital wax-up"],
  ["SD", "Wax-up & smile design", "case", "Thiết kế nụ cười", "Smile design"],
  ["GUM", "Wax-up & smile design", "unit", "Nướu giả rời", "Separate pink gingiva"],
  ["DEN", "Dentures & partials", "arch", "Hàm tháo lắp toàn hàm", "Full denture"],
  ["RPD", "Dentures & partials", "arch", "Hàm khung / bán phần", "Partial denture / framework"],
  ["NG", "Splints & trays", "arch", "Máng nhai / chống nghiến", "Night guard / splint"],
  ["MD", "Digital models", "arch", "Mẫu hàm in 3D", "3D printed model"],
];
function upsertProducts(DB, input, now, importing) {
  const list = Array.isArray(input) ? input.slice(0, 400) : [];
  const errors = [], set = [], prices = [], drop = [];
  list.forEach((x, i) => {
    const code = ucode(x.code);
    if (!PCODE_RE.test(code)) return errors.push({ row: i, msg: "Dòng " + (i + 1) + ": mã hàng \"" + clip(x.code, 30) + "\" không hợp lệ (chữ in hoa, số, dấu - . _)." });
    const name = clip(x.name, 120);
    if (!name) return errors.push({ row: i, msg: "Dòng " + (i + 1) + " (" + code + "): thiếu tên hàng." });
    const unit = UNIT_KINDS.includes(x.unit) ? x.unit : "unit";
    set.push({ code, name, name_en: clip(x.name_en, 120), grp: clip(x.grp, 60), unit, active: x.active === false || x.active === 0 ? 0 : 1,
      sort: Number.isFinite(+x.sort) ? Math.round(+x.sort) : (i + 1) * 10, note: clip(x.note, 300), updated_at: now });
    for (const cur of CURRENCIES) {
      const k = "price_" + cur.toLowerCase();
      if (!(k in x)) continue;
      if (x[k] === null || x[k] === "") { if (!importing) drop.push({ product: code, currency: cur }); continue; }
      const v = numv(x[k]);
      if (!(v >= 0)) return errors.push({ row: i, msg: "Dòng " + (i + 1) + " (" + code + "): giá " + cur + " không hợp lệ." });
      prices.push({ customer_id: 0, product: code, currency: cur, price: v, updated_at: now });
    }
  });
  if (errors.length && !importing) return { error: errors[0].msg, errors, stmts: [], count: 0 };
  const stmts = [];
  if (set.length) stmts.push(jsonInsert(DB, "products", ["code", "name", "name_en", "grp", "unit", "active", "sort", "note", "updated_at"], set,
    "WHERE 1 ON CONFLICT (code) DO UPDATE SET name = excluded.name, name_en = excluded.name_en, grp = excluded.grp, unit = excluded.unit, active = excluded.active, sort = excluded.sort, note = excluded.note, updated_at = excluded.updated_at"));
  if (prices.length) stmts.push(...priceStmts(DB, prices, now));
  if (drop.length) stmts.push(DB.prepare(`DELETE FROM prices WHERE customer_id = 0 AND (product || '|' || currency) IN (SELECT json_extract(value, '$.product') || '|' || json_extract(value, '$.currency') FROM json_each(?))`).bind(JSON.stringify(drop)));
  return { stmts, count: set.length, errors };
}
/* ---- price lists in the owner's Excel layout (No. · SERVICE · DESCRIPTION · UNIT · UNIT PRICE), grouped by heading rows.
   One file = one list: the list price (MAX), level 2 (MID), level 3 (MIN), one customer's own prices, or one KTV's pay.
   Services are matched to product codes by code (if the file has one), English name, or Vietnamese name; new services get a
   code from their group and number (Full Contour, No. 7 in CROWN & BRIDGE → CB07). */
const PL_GROUPS = [[/model/i, "MD", "Digital models"], [/crown|bridge/i, "CB", "Crown & bridge"], [/wax/i, "WX", "Wax-up & smile design"],
  [/smile/i, "SD", "Wax-up & smile design"], [/implant/i, "IM", "Implant restorations"], [/guide|surgical/i, "SG", "Surgical guides"],
  [/ortho|align/i, "OR", "Aligner & ortho"], [/splint|tray/i, "ST", "Splints & trays"], [/denture|partial/i, "DN", "Dentures & partials"]];
const plGroup = (g) => PL_GROUPS.find(([re]) => re.test(g || "")) || [null, "SV", ""];
function plUnit(u) {
  const f = fold(u);
  return /^(tooth|teeth|unit|rang|don vi)/.test(f) ? "unit" : /^(jaw|arch|ham)/.test(f) ? "arch" : /^(bridge|cau)/.test(f) ? "bridge"
    : /^(set|bo|kit)/.test(f) ? "set" : /^(hour|gio)/.test(f) ? "hour" : /^(case|ca)/.test(f) ? "case" : "unit";
}
async function importPriceList(DB, b, now) {
  const target = ["list", "mid", "min", "customer", "tech"].includes(b.target) ? b.target : "";
  if (!target) return json({ error: "Chọn bảng giá cần nhập." }, 400);
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 600);
  if (!items.length) return json({ error: "File không có dòng giá nào." }, 400);
  const currency = CURRENCIES.includes(String(b.currency || "").toUpperCase()) ? String(b.currency).toUpperCase() : target === "tech" ? "VND" : "USD";
  let cust = null, email = "";
  if (target === "customer") {
    cust = await DB.prepare("SELECT id, code, currency FROM customers WHERE id = ?").bind(+b.customer_id || 0).first();
    if (!cust) return json({ error: "Chọn khách hàng." }, 400);
  }
  if (target === "tech") {
    email = b.email === "*" ? "*" : String(b.email || "").trim().toLowerCase();
    if (email !== "*" && !EMAIL_RE.test(email)) return json({ error: "Chọn KTV." }, 400);
  }
  const prods = await rows(DB.prepare("SELECT code, name, name_en, grp, unit, active, sort FROM products"));
  const byCode = new Map(prods.map((p) => [p.code, p])), byEn = new Map(), byVi = new Map();
  prods.forEach((p) => { if (p.name_en) byEn.set(fold(p.name_en), p); if (p.name) byVi.set(fold(p.name), p); });
  const taken = new Set(prods.map((p) => p.code)), seen = new Set(), out = [], errors = [];
  items.forEach((x, i) => {
    const en = clip(x.service || x.name_en, 120), vi = clip(x.desc || x.name, 120), no = Math.max(0, parseInt(x.no, 10) || 0);
    if (!en && !vi && !x.code) return;
    const [, prefix, grp] = plGroup(x.group);
    let p = (x.code && byCode.get(ucode(x.code))) || (en && byEn.get(fold(en))) || (vi && byVi.get(fold(vi))) || null, code = p ? p.code : "";
    if (!p) {
      code = ucode(x.code) || prefix + String(no || i + 1).padStart(2, "0");
      if (!PCODE_RE.test(code)) return errors.push("Dòng " + (x.row || i + 1) + ": mã \"" + clip(x.code, 20) + "\" không hợp lệ.");
      for (let k = 2; taken.has(code); k++) code = (ucode(x.code) || prefix + String(no || i + 1).padStart(2, "0")) + "-" + k;
      taken.add(code);
    }
    if (seen.has(code)) return;
    seen.add(code);
    const v = x.price === null || x.price === undefined || x.price === "" ? null : numv(x.price);
    out.push({ code, isNew: !p, name: vi || en, name_en: en, grp: grp || (p && p.grp) || "", unit: plUnit(x.unit), sort: (no || i + 1) * 10, price: v !== null && v >= 0 ? v : null, no });
  });
  const created = out.filter((x) => x.isNew), priced = out.filter((x) => x.price !== null);
  const summary = { target, currency, rows: out.length, created: created.length, priced: priced.length, noPrice: out.length - priced.length,
    items: out.map(({ code, isNew, name, name_en, unit, price, no }) => ({ code, isNew, name, name_en, unit, price, no })), errors };
  if (b.dry) return json(summary);
  const q = [];
  // the list price file is the master list: names, groups, units and order follow it; a level / customer / KTV file only adds missing codes
  const prodRows = (target === "list" ? out : created).map((x) => ({ code: x.code, name: x.name, name_en: x.name_en, grp: x.grp, unit: x.unit, active: 1, sort: x.sort, note: "", updated_at: now }));
  if (prodRows.length) q.push(jsonInsert(DB, "products", ["code", "name", "name_en", "grp", "unit", "active", "sort", "note", "updated_at"], prodRows,
    "WHERE 1 ON CONFLICT (code) DO UPDATE SET name = excluded.name, name_en = excluded.name_en, grp = excluded.grp, unit = excluded.unit, active = 1, sort = excluded.sort, updated_at = excluded.updated_at"));
  if (target === "list" && b.retire) q.push(DB.prepare("UPDATE products SET active = 0, updated_at = ? WHERE code NOT IN (SELECT value FROM json_each(?))").bind(now, JSON.stringify(out.map((x) => x.code))));
  if (target === "tech") {
    const set = priced.map((x) => ({ email, product: x.code, rate: x.price, currency, updated_at: now })), del = out.filter((x) => x.price === null).map((x) => x.code);
    if (set.length) q.push(jsonInsert(DB, "tech_rates", ["email", "product", "rate", "currency", "updated_at"], set, "WHERE 1 ON CONFLICT (email, product) DO UPDATE SET rate = excluded.rate, currency = excluded.currency, updated_at = excluded.updated_at"));
    if (del.length) q.push(DB.prepare("DELETE FROM tech_rates WHERE email = ? AND product IN (SELECT value FROM json_each(?))").bind(email, JSON.stringify(del)));
    const from = validDay(b.from) ? b.from : vnDay(now).slice(0, 8) + "01";
    q.push(DB.prepare(TECH_COST_SQL + (email === "*" ? "day >= ?" : "designer = ? AND day >= ?")).bind(...(email === "*" ? [from] : [email, from])));
  } else {
    const cid = target === "customer" ? cust.id : tierId(target === "list" ? "" : target);
    const list = out.map((x) => ({ customer_id: cid, product: x.code, currency, price: x.price }));
    q.push(...priceStmts(DB, list, now));
  }
  await DB.batch(q);
  return json({ ...summary, ok: true });
}
// rows: [{customer_id | customer (code), product, price (null = remove), currency}]
async function priceRows(DB, input) {
  const list = Array.isArray(input) ? input.slice(0, 2000) : [];
  const [cs, ps] = await DB.batch([DB.prepare("SELECT id, code, currency FROM customers"), DB.prepare("SELECT code FROM products")]);
  const byCode = new Map((cs.results || []).map((c) => [c.code, c])), byId = new Map((cs.results || []).map((c) => [c.id, c]));
  const prods = new Set((ps.results || []).map((p) => p.code));
  const errors = [], out = [];
  list.forEach((x, i) => {
    const where = "Dòng " + (x.row || i + 1);
    let cust = null;
    if (x.customer !== undefined && x.customer !== "" && x.customer !== null && String(x.customer).toUpperCase() !== "MAC-DINH" && String(x.customer) !== "0") {
      cust = byCode.get(ucode(x.customer));
      if (!cust) return errors.push({ row: i, msg: where + ": không có khách mã \"" + clip(x.customer, 20) + "\"." });
    } else if (x.customer_id) {
      cust = byId.get(+x.customer_id);
      if (!cust) return errors.push({ row: i, msg: where + ": không tìm thấy khách." });
    }
    const product = ucode(x.product);
    if (!prods.has(product)) return errors.push({ row: i, msg: where + ": mã hàng \"" + clip(x.product, 30) + "\" chưa có trong danh mục." });
    const currency = CURRENCIES.includes(String(x.currency || "").toUpperCase()) ? String(x.currency).toUpperCase() : cust ? cust.currency : "USD";
    if (x.price === null || x.price === "" || x.price === undefined) { out.push({ customer_id: cust ? cust.id : tierId(cleanTier(x.tier)), product, currency, price: null }); return; }
    const v = numv(x.price);
    if (!(v >= 0)) return errors.push({ row: i, msg: where + ": giá không hợp lệ." });
    out.push({ customer_id: cust ? cust.id : tierId(cleanTier(x.tier)), product, currency, price: v });
  });
  return { rows: out, errors };
}
function priceStmts(DB, list, now) {
  const set = list.filter((x) => x.price !== null).map((x) => ({ ...x, updated_at: now })), del = list.filter((x) => x.price === null);
  const q = [];
  if (set.length) q.push(jsonInsert(DB, "prices", ["customer_id", "product", "currency", "price", "updated_at"], set,
    "WHERE 1 ON CONFLICT (customer_id, product, currency) DO UPDATE SET price = excluded.price, updated_at = excluded.updated_at"));
  if (del.length) q.push(DB.prepare(`DELETE FROM prices WHERE (customer_id || '|' || product || '|' || currency) IN
    (SELECT json_extract(value, '$.customer_id') || '|' || json_extract(value, '$.product') || '|' || json_extract(value, '$.currency') FROM json_each(?))`).bind(JSON.stringify(del)));
  return q;
}

/* ---- customers */
function custOut(c, who, logins) {
  const out = { id: c.id, code: c.code, name: c.name, kind: c.kind, currency: c.currency, country: c.country, active: !!c.active, auto: !!c.auto };
  if (who.can("pricing.manage") || canMoney(who)) out.tier = c.tier || "";
  if (who.can("customers.view")) Object.assign(out, { contact: c.contact, email: c.email, phone: c.phone, address: c.address, terms: c.terms, note: c.note,
    created_at: c.created_at, updated_at: c.updated_at, logins: logins.filter((l) => l.customer_id === c.id).map((l) => l.email) });
  if ("orders" in c) { out.orders = c.orders; out.last_order = c.last_order || 0; }
  if ("billed" in c && canMoney(who)) Object.assign(out, { billed: c.billed, paid: c.paid_in, due: rnd(c.billed - c.paid_in, c.currency) });
  return out;
}
// Customer codes (owner's rule): DR for doctors and clinics, LAB for labs, then the year and a running number of that
// year shared by both — DR202601, LAB202602. Changing the kind changes the prefix; the number stays.
const custPrefix = (kind) => (kind === "lab" ? "LAB" : "DR");
const AUTO_CCODE = /^(DR|LAB)(\d{4})(\d{2,4})$/;
async function customerSeq(DB, year) {
  const list = await rows(DB.prepare("SELECT code FROM customers WHERE code LIKE ? OR code LIKE ?").bind("DR" + year + "%", "LAB" + year + "%"));
  let max = 0;
  for (const c of list) { const m = AUTO_CCODE.exec(c.code); if (m && m[2] === year) max = Math.max(max, +m[3]); }
  return max;
}
const autoCustomerCode = (kind, year, n) => custPrefix(kind) + year + String(n).padStart(2, "0");
async function saveCustomers(DB, list, now, partial, canTier) {
  const errors = [], set = [], codes = [];
  const existing = await rows(DB.prepare("SELECT id, code FROM customers"));
  const year = vnDay(now).slice(0, 4);
  let seq = await customerSeq(DB, year);
  const taken = new Set(existing.map((e) => e.code));
  list.forEach((x, i) => {
    const where = "Dòng " + (x.row || i + 1);
    const kind = CUST_KINDS.includes(x.kind) ? x.kind : "doctor";
    const old = x.id ? existing.find((e) => e.id === +x.id) : null;
    let code = ucode(x.code) || (old ? old.code : "");
    if (!code) { do { code = autoCustomerCode(kind, year, ++seq); } while (taken.has(code)); taken.add(code); }
    else { const am = AUTO_CCODE.exec(code); if (am && am[1] !== custPrefix(kind)) code = custPrefix(kind) + am[2] + am[3]; }
    if (!CCODE_RE.test(code)) return errors.push({ row: i, msg: where + ": mã khách \"" + clip(x.code, 20) + "\" không hợp lệ (chữ in hoa, số, dấu - . _, tối đa 16 ký tự)." });
    const name = clip(x.name, 120);
    if (!name) return errors.push({ row: i, msg: where + " (" + code + "): thiếu tên khách." });
    if (x.id) {
      const same = existing.find((e) => e.code === code);
      if (same && same.id !== +x.id) return errors.push({ row: i, msg: where + ": mã khách " + code + " đã dùng cho khách khác." });
    }
    const c = { code, name, kind, country: clip(x.country, 60), tier: canTier && x.tier !== undefined ? cleanTier(x.tier) : null,
      currency: CURRENCIES.includes(String(x.currency || "").toUpperCase()) ? String(x.currency).toUpperCase() : "USD",
      contact: clip(x.contact, 100), email: clip(x.email, 160), phone: clip(x.phone, 60), address: clip(x.address, 300), terms: clip(x.terms, 300),
      note: clip(x.note, 1000), active: x.active === false || x.active === 0 ? 0 : 1, created_at: now, updated_at: now };
    c.search = custSearch(c);
    if (x.id) c.id = +x.id;
    set.push(c); codes.push(code);
  });
  if (errors.length && !partial) return { errors, codes: [] };
  const stmts = [];
  const upd = set.filter((c) => c.id), ins = set.filter((c) => !c.id);
  const cols = ["code", "name", "kind", "country", "currency", "contact", "email", "phone", "address", "terms", "note", "active", "search", "created_at", "updated_at", "tier"];
  if (ins.length) stmts.push(jsonInsert(DB, "customers", cols, ins.map((c) => ({ ...c, tier: c.tier || "" })), "WHERE 1 ON CONFLICT (code) DO UPDATE SET name = excluded.name, kind = excluded.kind, country = excluded.country, currency = excluded.currency, contact = excluded.contact, email = excluded.email, phone = excluded.phone, address = excluded.address, terms = excluded.terms, note = excluded.note, active = excluded.active, search = excluded.search, auto = 0, updated_at = excluded.updated_at"));
  for (const c of upd.slice(0, 20)) stmts.push(DB.prepare(`UPDATE customers SET code = ?, name = ?, kind = ?, country = ?, currency = ?, contact = ?, email = ?, phone = ?, address = ?, terms = ?, note = ?, active = ?, search = ?, auto = 0, updated_at = ?, tier = COALESCE(?, tier) WHERE id = ?`)
    .bind(c.code, c.name, c.kind, c.country, c.currency, c.contact, c.email, c.phone, c.address, c.terms, c.note, c.active, c.search, now, c.tier, c.id));
  if (stmts.length) await DB.batch(stmts);
  return { errors, codes };
}

/* ---- payments */
async function savePayments(DB, list, actor, now, partial) {
  const errors = [], set = [];
  const custs = await rows(DB.prepare("SELECT id, code, currency FROM customers"));
  const orderCodes = list.map((x) => normCode(x.order_code)).filter(Boolean);
  const orders = orderCodes.length ? await rows(DB.prepare("SELECT id, code, customer_id, currency FROM orders WHERE code IN (SELECT value FROM json_each(?))").bind(JSON.stringify(orderCodes))) : [];
  const ids = list.map((x) => +x.order_id).filter(Boolean);
  const byId = ids.length ? await rows(DB.prepare("SELECT id, code, customer_id, currency FROM orders WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids))) : [];
  list.forEach((x, i) => {
    const where = "Dòng " + (x.row || i + 1);
    let ord = x.order_id ? byId.find((o) => o.id === +x.order_id) : x.order_code ? orders.find((o) => o.code === normCode(x.order_code)) : null;
    if ((x.order_id || x.order_code) && !ord) return errors.push({ row: i, msg: where + ": không tìm thấy đơn " + clip(x.order_code || x.order_id, 30) + "." });
    let cust = x.customer_id ? custs.find((c) => c.id === +x.customer_id) : x.customer ? custs.find((c) => c.code === ucode(x.customer)) : null;
    if (!cust && ord) cust = custs.find((c) => c.id === ord.customer_id);
    if (!cust) return errors.push({ row: i, msg: where + ": chọn khách hàng." });
    if (ord && ord.customer_id !== cust.id) return errors.push({ row: i, msg: where + ": đơn " + ord.code + " không thuộc khách " + cust.code + "." });
    const amount = numv(x.amount);
    if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1e12) return errors.push({ row: i, msg: where + ": số tiền không hợp lệ." });
    const day = validDay(x.day) ? x.day : null;
    if (!day) return errors.push({ row: i, msg: where + ": ngày không hợp lệ (dd/mm/yyyy)." });
    const currency = CURRENCIES.includes(String(x.currency || "").toUpperCase()) ? String(x.currency).toUpperCase() : ord ? ord.currency : cust.currency;
    set.push({ customer_id: cust.id, order_id: ord ? ord.id : null, day, paid_at: dayStart(day) + 12 * 3600000, amount: rnd(amount, currency), currency,
      method: PAY_METHODS.includes(x.method) ? x.method : "other", ref: clip(x.ref, 120), note: clip(x.note, 300), created_by: actor, created_at: now });
  });
  if (errors.length && !partial) return { errors, count: 0, customers: [] };
  if (set.length) await jsonInsert(DB, "payments", ["customer_id", "order_id", "day", "paid_at", "amount", "currency", "method", "ref", "note", "created_by", "created_at"], set).run();
  return { errors, count: set.length, customers: set.map((x) => x.customer_id) };
}

/* ---- orders */
function chatSys(DB, orderId, by, name, text, now) {
  return [DB.prepare("INSERT INTO order_msgs (order_id, at, by, name, kind, text) VALUES (?, ?, ?, ?, 'sys', ?)").bind(orderId, now, by, clip(name, 80), clip(text, 2000)),
    DB.prepare("UPDATE orders SET last_msg_at = ?, last_msg_by = ? WHERE id = ?").bind(now, by, orderId)];
}
async function staffEmail(env, v) {
  const e = String(v || "").trim().toLowerCase();
  if (!e) return "";
  if (await staffFor(env, e)) return e;
  return null;
}
// Items from the form. Without the money permissions, prices come from the price list (kept for existing rows).
function cleanItems(input, prev, prods, priceOf, cur, canPrice) {
  const out = [], errors = [];
  (Array.isArray(input) ? input : []).slice(0, ITEMS_MAX).forEach((x, i) => {
    const product = ucode(x.product);
    if (!product) return;
    const p = prods.get(product);
    if (!p) return errors.push("Hạng mục " + (i + 1) + ": mã hàng \"" + product + "\" chưa có trong danh mục.");
    const qty = numv(x.qty === undefined || x.qty === "" ? 1 : x.qty);
    if (!(qty > 0 && qty <= 1000)) return errors.push("Hạng mục " + (i + 1) + ": số lượng không hợp lệ.");
    let price;
    const old = x.id && prev.get(+x.id);
    if (canPrice && x.price !== undefined && x.price !== null && x.price !== "") {
      price = numv(x.price);
      if (!(price >= 0 && price < 1e12)) return errors.push("Hạng mục " + (i + 1) + ": đơn giá không hợp lệ.");
    } else if (old && old.product === product && !(canPrice && x.price === "")) price = old.price;
    else price = priceOf(product, cur) ?? 0;
    out.push({ product, name: p.name, teeth: clip(x.teeth, 120), qty: Math.round(qty * 100) / 100, price, amount: rnd(qty * price, cur), note: clip(x.note, 300), sort: out.length });
  });
  return { items: out, errors };
}
const ORDER_COLS = ["code", "base", "cday", "seq", "kind", "parent_id", "customer_id", "clinic", "doctor", "patient", "ref", "service", "teeth", "material", "shade",
  "notes", "status", "designer", "qc", "received_at", "day", "due_at", "delivered_at", "dday", "currency", "units", "subtotal", "adj_pct", "adj_amount", "total",
  "charge", "paid", "tech_cost", "tech_currency", "qc_fails", "source", "job_id", "login", "previews", "last_msg_at", "last_msg_by", "created_by", "created_at", "updated_at", "search", "pkey"];
const ITEM_COLS = ["order_id", "product", "name", "teeth", "qty", "price", "amount", "note", "sort"];
function parseWhen(v, fallback) {
  if (typeof v === "number" && v > 0) return v;
  if (validDay(v)) return dayStart(v) + 9 * 3600000; // a date without time: 09:00 Vietnam time
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) { const t = Date.parse(v.length === 16 ? v + ":00+07:00" : v); if (t) return t; }
  return fallback;
}
async function createOrder(env, DB, b, who, now) {
  const canPrice = who.viaKey || who.can("billing.edit");
  const kind = ORDER_KINDS.includes(b.kind) ? b.kind : "new";
  let parent = null;
  if (kind !== "new") {
    parent = await DB.prepare("SELECT * FROM orders WHERE id = ?").bind(+b.parent_id || 0).first();
    if (!parent) throw bookErr("Không tìm thấy đơn gốc để " + (kind === "redo" ? "làm lại" : "làm tiếp") + ".");
    if (!seesOrder(who, parent)) throw bookErr("Không tìm thấy đơn gốc.", 404);
  }
  const custId = +(b.customer_id || (parent && parent.customer_id) || 0);
  const cust = await DB.prepare("SELECT * FROM customers WHERE id = ?").bind(custId).first();
  if (!cust) throw bookErr("Chọn khách hàng.");
  const received = parseWhen(b.received, now);
  const day = vnDay(received);
  const designer = await staffEmail(env, b.designer), qc = await staffEmail(env, b.qc);
  if (designer === null || qc === null) throw bookErr("KTV / QC phải là nhân sự đang hoạt động.");
  if ((designer || qc) && !who.can("cases.assign") && !who.viaKey) throw bookErr("Bạn không có quyền giao KTV / QC.", 403);
  const cur = canPrice && CURRENCIES.includes(b.currency) ? b.currency : cust.currency;
  const prods = new Map((await rows(DB.prepare("SELECT code, name, unit FROM products"))).map((p) => [p.code, p]));
  const priceOf = await priceBook(DB, cust.id);
  const { items, errors } = cleanItems(b.items, new Map(), prods, priceOf, cur, canPrice);
  if (errors.length) throw bookErr(errors[0]);
  const charge = canPrice && CHARGES.includes(b.charge) ? b.charge : kind === "redo" ? "warranty" : "charge";
  const adjPct = canPrice ? Math.max(-100, Math.min(1000, numv(b.adj_pct) || 0)) : 0, adjAmt = canPrice ? rnd(numv(b.adj_amount) || 0, cur) : 0;
  const t = totalsOf(items, adjPct, adjAmt, charge, cur);
  let status = ORDER_STATUS.includes(b.status) && (who.can("cases.status") || who.viaKey) ? b.status : designer ? "design" : "new";
  const delivered = status === "delivered" ? parseWhen(b.delivered, now) : 0;
  const base = {
    kind, parent_id: parent ? parent.id : null, customer_id: cust.id, clinic: clip(b.clinic, 120), doctor: clip(b.doctor, 120), patient: clip(b.patient, 120), pkey: fold(clip(b.patient, 120)),
    ref: clip(b.ref, 80), service: clip(b.service, 60), teeth: clip(b.teeth, 160), material: clip(b.material, 120), shade: clip(b.shade, 40), notes: clip(b.notes, 4000),
    status, designer, qc, received_at: received, day, due_at: parseWhen(b.due, 0), delivered_at: delivered, dday: delivered ? vnDay(delivered) : "",
    currency: cur, units: t.units, subtotal: t.subtotal, adj_pct: adjPct, adj_amount: adjAmt, total: t.total, charge, paid: 0, tech_cost: 0, tech_currency: "",
    qc_fails: 0, source: "manual", job_id: "", login: "", previews: "[]", last_msg_at: 0, last_msg_by: "", created_by: who.email || "D.EIGHT", created_at: now, updated_at: now,
  };
  // the form asks first whether this order is already in the book (an admin may have entered it)
  if (b.check_dupes && kind === "new") {
    const dupes = await findDupes(DB, who, { customer_id: cust.id, patient: base.patient, ref: base.ref, now });
    if (dupes.length) throw Object.assign(bookErr("Đơn này có thể đã có: " + dupes.map((x) => x.code).join(", ") + ".", 409), { code: "dupe", dupes });
  }
  // the code: typed in (old orders), from the parent (R / C), or the next number of the day
  let codes;
  if (b.code && kind === "new") {
    const pc = parseCode(b.code);
    if (!pc || pc.kind !== "new") throw bookErr("Mã đơn không đúng dạng yymmddxx, ví dụ " + codeOf(day, 1) + ".");
    codes = [{ code: pc.code, base: pc.code, cday: pc.day, seq: pc.seq }];
  } else if (parent) {
    const code = await childCode(DB, parent, kind);
    codes = [{ code, base: (parseCode(code) || {}).root || parent.base, cday: parent.cday, seq: parent.seq }];
  } else codes = null; // the next number of the day, taken inside the INSERT (orders saved at the same moment never share it)
  for (let tries = 0; tries < (codes ? codes.length : 2); tries++) {
    const c = codes ? codes[tries] : { code: "", base: "", cday: day, seq: 0 };
    const o = { ...base, ...c };
    o.search = searchText(o);
    try {
      const ins = await (codes ? jsonInsert(DB, "orders", ORDER_COLS, [o], "RETURNING id") : insertNextCode(DB, ORDER_COLS, o, "RETURNING id")).first();
      const q = [];
      if (items.length) q.push(jsonInsert(DB, "order_items", ITEM_COLS, items.map((x) => ({ ...x, order_id: ins.id }))));
      q.push(DB.prepare(TECH_COST_SQL + "id = ?").bind(ins.id), logSt(DB, ins.id, status, now));
      q.push(...chatSys(DB, ins.id, who.email || "D.EIGHT", clip(who.name, 80) || "D.EIGHT", kind === "redo" ? "Tạo đơn làm lại từ " + parent.code : kind === "continue" ? "Tạo đơn làm tiếp từ " + parent.code : "Tạo đơn", now));
      if (b.chat) q.push(DB.prepare("INSERT INTO order_msgs (order_id, at, by, name, kind, text) VALUES (?, ?, ?, ?, 'msg', ?)").bind(ins.id, now + 1, who.email || "D.EIGHT", clip(who.name, 80) || "D.EIGHT", clip(b.chat, 4000)));
      await DB.batch(q);
      if (t.total > 0) await reallocate(DB, [cust.id]);
      return orderOut(await DB.prepare(ORDER_SELECT + " WHERE o.id = ?").bind(ins.id).first(), who);
    } catch (err) {
      if (!/UNIQUE/i.test(String(err && err.message))) throw err;
      if (codes && codes.length === 1) throw bookErr("Mã đơn " + c.code + " đã có.", 409);
    }
  }
  throw bookErr("Không tạo được mã đơn, thử lại.", 409);
}
async function updateOrder(env, DB, o, b, who, now) {
  const canEdit = who.viaKey || who.can("orders.edit"), canPrice = who.viaKey || who.can("billing.edit");
  const set = {}, msgs = [];
  if (canEdit) {
    for (const k of ["clinic", "doctor", "patient"]) if (k in b) set[k] = clip(b[k], 120);
    if ("patient" in set) set.pkey = fold(set.patient);
    for (const [k, n] of [["ref", 80], ["service", 60], ["teeth", 160], ["material", 120], ["shade", 40], ["notes", 4000]]) if (k in b) set[k] = clip(b[k], n);
    if ("due" in b) set.due_at = parseWhen(b.due, 0);
    if ("received" in b && !o.job_id) { set.received_at = parseWhen(b.received, o.received_at); set.day = vnDay(set.received_at); }
    if ("customer_id" in b && +b.customer_id !== o.customer_id && !o.job_id) {
      const c = await DB.prepare("SELECT id, currency FROM customers WHERE id = ?").bind(+b.customer_id).first();
      if (!c) throw bookErr("Không tìm thấy khách hàng.");
      set.customer_id = c.id;
    }
    if ("code" in b && b.code && normCode(b.code) !== o.code && o.kind === "new" && !o.job_id) {
      const pc = parseCode(b.code);
      if (!pc || pc.kind !== "new") throw bookErr("Mã đơn không đúng dạng yymmddxx, ví dụ 26102101.");
      const kids = await DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE parent_id = ?").bind(o.id).first();
      if (kids.n) throw bookErr("Đơn đã có đơn làm lại / làm tiếp nên không đổi mã được.", 409);
      if (await DB.prepare("SELECT 1 AS x FROM orders WHERE code = ?").bind(pc.base).first()) throw bookErr("Mã đơn " + pc.base + " đã có.", 409);
      Object.assign(set, { code: pc.base, base: pc.base, cday: pc.day, seq: pc.seq });
      msgs.push("Đổi mã đơn " + o.code + " → " + pc.base);
    }
  }
  if ((who.viaKey || who.can("cases.assign")) && !o.job_id) {
    for (const k of ["designer", "qc"]) if (k in b) {
      const e = await staffEmail(env, b[k]);
      if (e === null) throw bookErr("KTV / QC phải là nhân sự đang hoạt động.");
      if (e !== o[k]) { set[k] = e; msgs.push((k === "designer" ? "Giao KTV: " : "Giao QC: ") + (e || "bỏ trống")); }
    }
    if (set.designer && o.status === "new" && !o.job_id) set.status = "design";
  }
  if ((who.viaKey || who.can("cases.status")) && "status" in b && ORDER_STATUS.includes(b.status) && b.status !== o.status && !o.job_id) {
    set.status = b.status; msgs.push("Trạng thái: " + b.status);
  }
  const st = set.status || o.status;
  if (!o.job_id && (set.status || "delivered" in b)) {
    if (st === "delivered") { const d = parseWhen(b.delivered, o.delivered_at || now); set.delivered_at = d; set.dday = vnDay(d); }
    else if (set.status) { set.delivered_at = 0; set.dday = ""; }
  }
  // items and money
  let items = null;
  const cust = await DB.prepare("SELECT id, currency FROM customers WHERE id = ?").bind(set.customer_id || o.customer_id).first();
  let cur = o.currency;
  if (canPrice && CURRENCIES.includes(b.currency)) cur = b.currency;
  else if (set.customer_id) cur = cust.currency;
  set.currency = cur;
  const prev = await rows(DB.prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY sort, id").bind(o.id));
  if (cur !== o.currency && !Array.isArray(b.items)) b.items = prev.map((x) => ({ product: x.product, teeth: x.teeth, qty: x.qty, note: x.note }));
  if ((canEdit || canPrice || cur !== o.currency) && Array.isArray(b.items)) {
    const prods = new Map((await rows(DB.prepare("SELECT code, name, unit FROM products"))).map((p) => [p.code, p]));
    const priceOf = await priceBook(DB, cust.id);
    const r = cleanItems(b.items, new Map(prev.map((x) => [x.id, x])), prods, priceOf, cur, canPrice);
    if (r.errors.length) throw bookErr(r.errors[0]);
    items = r.items;
  }
  const useItems = items || prev.map((x) => ({ ...x, amount: rnd(x.qty * x.price, cur) }));
  const charge = canPrice && CHARGES.includes(b.charge) ? b.charge : o.charge;
  const adjPct = canPrice && "adj_pct" in b ? Math.max(-100, Math.min(1000, numv(b.adj_pct) || 0)) : o.adj_pct;
  const adjAmt = canPrice && "adj_amount" in b ? rnd(numv(b.adj_amount) || 0, cur) : o.adj_amount;
  const t = totalsOf(useItems, adjPct, adjAmt, charge, cur);
  // another currency: the cost typed for the customer no longer means the same amount, so it is taken off until typed again
  if (cur !== o.currency && o.fee !== null) Object.assign(set, { fee: null, fee_paid: 0, fee_at: 0 });
  Object.assign(set, { charge, adj_pct: adjPct, adj_amount: adjAmt, units: t.units, subtotal: t.subtotal, total: t.total, updated_at: now });
  const merged = { ...o, ...set };
  set.search = searchText(merged);
  const keys = Object.keys(set);
  const q = [DB.prepare(`UPDATE orders SET ${keys.map((k) => k + " = ?").join(", ")} WHERE id = ?`).bind(...keys.map((k) => set[k]), o.id)];
  if (items) {
    q.push(DB.prepare("DELETE FROM order_items WHERE order_id = ?").bind(o.id));
    if (items.length) q.push(jsonInsert(DB, "order_items", ITEM_COLS, items.map((x) => ({ ...x, order_id: o.id }))));
  }
  q.push(DB.prepare(TECH_COST_SQL + "id = ?").bind(o.id));
  if (set.status) q.push(logSt(DB, o.id, set.status, now));
  for (const t2 of msgs) q.push(...chatSys(DB, o.id, who.email || "D.EIGHT", clip(who.name, 80) || "D.EIGHT", t2, now));
  await DB.batch(q);
  await reallocate(DB, [merged.customer_id, o.customer_id]);
  // a portal case keeps its price in step (used only if online payment is switched back on)
  if (o.job_id && canPrice && cur === "USD") {
    await updateJob(env, o.job_id, (job) => { if (job.price === t.total) return false; job.price = t.total; });
  }
  return orderOut(await DB.prepare(ORDER_SELECT + " WHERE o.id = ?").bind(o.id).first(), who);
}
// Workflow of an order entered in the workspace (portal cases use their own case page).
async function orderAction(env, DB, o, b, who, now) {
  if (o.job_id) return json({ error: "Đơn từ cổng khách hàng: làm quy trình trên trang ca.", job: o.job_id }, 409);
  const note = clip(b.note, 2000), me = who.email, any = who.viaKey || (who.can("orders.view") && !techOnly(who));
  const go = async (status, text, extra = {}) => {
    const set = { status, updated_at: now, ...extra };
    if (status === "delivered") { set.delivered_at = now; set.dday = vnDay(now); }
    else if (o.status === "delivered") { set.delivered_at = 0; set.dday = ""; }
    const keys = Object.keys(set);
    await DB.batch([DB.prepare(`UPDATE orders SET ${keys.map((k) => k + " = ?").join(", ")} WHERE id = ?`).bind(...keys.map((k) => set[k]), o.id),
      logSt(DB, o.id, status, now), ...chatSys(DB, o.id, me || "D.EIGHT", clip(who.name, 80) || "D.EIGHT", text + (note ? ": " + note : ""), now)]);
    if (status === "cancelled" || o.status === "cancelled") await reallocate(DB, [o.customer_id]);
    return json({ order: orderOut(await DB.prepare(ORDER_SELECT + " WHERE o.id = ?").bind(o.id).first(), who) });
  };
  const nope = () => json({ error: "Bạn không có quyền làm việc này." }, 403);
  switch (b.action) {
    case "route": { // the KTV with the least open work who takes this service, as for the customers' own cases
      if (!(who.viaKey || who.can("cases.assign"))) return nope();
      const d = await pickDesigner(env, DB, o.service);
      if (!d) return json({ error: "Chưa có KTV nào nhận được đơn này. Xem lại Cài đặt › Phân ca tự động." }, 409);
      return go(o.status === "new" ? "design" : o.status, "Giao KTV: " + d, { designer: d });
    }
    case "start": if (!(who.can("cases.design") && (o.designer === me || any))) return nope(); return go("design", "Bắt đầu thiết kế");
    case "submit": if (!(who.can("cases.design") && (o.designer === me || any))) return nope();
      if (!["new", "design", "fix", "revise"].includes(o.status)) return json({ error: "Đơn không ở bước thiết kế." }, 409);
      return go("qc", "Gửi QC");
    case "pass": case "fail":
      if (!(who.can("cases.qc") && (o.qc === me || !o.qc || any))) return nope();
      if (o.status !== "qc") return json({ error: "Đơn không ở bước chờ QC." }, 409);
      if (b.action === "fail" && note.length < 3) return json({ error: "Ghi rõ lỗi cần sửa để KTV biết." }, 400);
      return go(b.action === "pass" ? "ready" : "fix", b.action === "pass" ? "QC đạt" : "QC không đạt, trả KTV sửa",
        { qc: o.qc || me || "", ...(b.action === "fail" ? { qc_fails: o.qc_fails + 1 } : {}) });
    case "review": if (!who.can("cases.deliver")) return nope(); return go("review", "Gửi bác sĩ duyệt");
    case "revise": if (!(who.can("cases.status") || who.can("cases.deliver"))) return nope(); return go("revise", "Bác sĩ yêu cầu chỉnh sửa");
    case "approve": if (!(who.can("cases.status") || who.can("cases.deliver"))) return nope(); return go("approved", "Bác sĩ đã duyệt");
    case "deliver": // the KTV of the order too, once a final file is out (owner's request 2026-12-22: the KTV hands the files over)
      if (!who.can("cases.deliver")) {
        if (!canSendFiles(who, o)) return nope();
        if (!(await DB.prepare("SELECT 1 AS x FROM order_files WHERE order_id = ? AND final = 1 LIMIT 1").bind(o.id).first())) return json({ error: "Gửi file hoàn chỉnh cho khách trước rồi mới bấm bàn giao." }, 409);
      }
      return go("delivered", "Đã giao file");
    case "hold": if (!who.can("cases.status")) return nope(); return go("hold", "Tạm dừng / chờ bổ sung");
    case "cancel": if (!who.can("cases.status")) return nope(); if (note.length < 3) return json({ error: "Ghi lý do hủy." }, 400);
      return go("cancelled", "Hủy đơn");
    case "reopen": if (!(who.can("cases.status") || who.can("cases.qc"))) return nope(); return go(o.designer ? "design" : "new", "Mở lại đơn");
  }
  return json({ error: "Bad request." }, 400);
}
const FLAG_SQL = {
  answered: "(o.status NOT IN ('delivered', 'cancelled') AND EXISTS (SELECT 1 FROM order_notes n WHERE n.order_id = o.id AND n.side = 'd8' AND n.done = 0 AND n.answered > 0))",
  pending: "(o.status NOT IN ('delivered', 'cancelled') AND EXISTS (SELECT 1 FROM order_notes n WHERE n.order_id = o.id AND n.side = 'd8' AND n.ok = 0))",
  links: `(o.designer = '' AND o.status = 'new' AND EXISTS (SELECT 1 FROM jobs j WHERE j.id = o.job_id AND json_array_length(j.doc, '$.links') > 0
    AND NOT EXISTS (SELECT 1 FROM json_each(j.doc, '$.files') f WHERE json_extract(f.value, '$.kind') = 'input')))`,
};
async function listOrders(DB, who, P, now) {
  const w = [], a = [];
  const sc = orderScope(who);
  w.push(sc.sql); a.push(...sc.args);
  const q = fold(P.get("q") || "").slice(0, 60);
  for (const term of q.split(" ").filter(Boolean).slice(0, 4)) {
    const t = (/^[\d/rc-]+$/.test(term) ? term.replace(/[/-]/g, "") : term).slice(0, 40).replace(/[%_]/g, "");
    if (!t) continue;
    // (the searchable text holds the customer's name, doctor, email and phone: a KTV searches by order code, patient and customer code)
    if (seesCust(who)) { w.push("(o.search LIKE ? OR c.search LIKE ?)"); a.push("%" + t + "%", "%" + t + "%"); }
    else { w.push("(lower(o.code) LIKE ? OR o.pkey LIKE ? OR lower(c.code) LIKE ?)"); a.push("%" + t + "%", "%" + t + "%", "%" + t + "%"); }
  }
  // answered: a note the customer answered and nobody closed yet; pending: a note waiting to be released; links: a case with a link instead of files
  const flag = P.get("flag");
  if (FLAG_SQL[flag]) w.push(FLAG_SQL[flag]);
  if (P.get("customer")) { w.push("o.customer_id = ?"); a.push(+P.get("customer") || 0); }
  if (P.get("designer")) { const d = P.get("designer"); if (d === "none") w.push("o.designer = ''"); else if (d === "me") { w.push("(o.designer = ? OR o.qc = ?)"); a.push(who.email, who.email); } else { w.push("o.designer = ?"); a.push(d); } }
  if (P.get("kind") && ORDER_KINDS.includes(P.get("kind"))) { w.push("o.kind = ?"); a.push(P.get("kind")); }
  if (P.get("source") === "portal") w.push("o.job_id != ''");
  const basis = P.get("basis") === "delivered" ? "o.dday" : "o.day";
  if (validDay(P.get("from"))) { w.push(basis + " >= ?"); a.push(P.get("from")); }
  if (validDay(P.get("to"))) { w.push(basis + " <= ?"); a.push(P.get("to")); if (basis === "o.dday") w.push("o.dday != ''"); }
  if (canMoney(who) && P.get("pay") === "due") w.push("o.total - o.paid > 0.004 AND o.status != 'cancelled'");
  if (canMoney(who) && P.get("pay") === "paid") w.push("o.total > 0 AND o.total - o.paid <= 0.004");
  if (canMoney(who) && CURRENCIES.includes(P.get("currency"))) { w.push("o.currency = ?"); a.push(P.get("currency")); }
  const where = "WHERE " + w.join(" AND ");
  const st = P.get("status") || "";
  const stW = [], stA = [];
  if (st === "open") stW.push("o.status NOT IN ('delivered', 'cancelled')");
  else if (st === "work") stW.push("o.status IN ('new', 'design', 'fix', 'revise')");
  else if (st) { const list = st.split(",").filter((s) => ORDER_STATUS.includes(s)); if (list.length) { stW.push("o.status IN (" + list.map(() => "?").join(", ") + ")"); stA.push(...list); } }
  if (P.get("unread") === "1") { stW.push("o.last_msg_at > COALESCE(r.at, 0) AND o.last_msg_by != ?"); stA.push(who.email); }
  const whereAll = where + (stW.length ? " AND " + stW.join(" AND ") : "");
  const limit = Math.max(1, Math.min(200, parseInt(P.get("limit") || "50", 10) || 50));
  const offset = Math.max(0, parseInt(P.get("offset") || "0", 10) || 0);
  const sort = { old: "o.received_at ASC, o.id ASC", due: "CASE WHEN o.due_at = 0 THEN 1 ELSE 0 END, o.due_at ASC", code: "o.cday DESC, o.seq DESC, o.code", updated: "o.updated_at DESC" }[P.get("sort")] || "o.received_at DESC, o.id DESC";
  const join = "FROM orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN order_reads r ON r.order_id = o.id AND r.email = ?";
  const [list, sums, counts] = await DB.batch([
    DB.prepare(`SELECT o.*, c.code AS customer_code, c.name AS customer_name, c.contact AS customer_contact, ${SENDER_NAME}, (o.last_msg_at > COALESCE(r.at, 0) AND o.last_msg_by != ?) AS unread,
      (SELECT group_concat(CASE WHEN i.qty = 1 THEN i.product WHEN i.qty = CAST(i.qty AS INTEGER) THEN (CAST(i.qty AS INTEGER) || '× ' || i.product) ELSE (i.qty || '× ' || i.product) END, ', ') FROM order_items i WHERE i.order_id = o.id) AS items_text
      ${join} ${whereAll} ORDER BY ${sort} LIMIT ? OFFSET ?`).bind(who.email, who.email, ...a, ...stA, limit, offset),
    DB.prepare(`SELECT o.currency AS currency, COUNT(*) AS n, SUM(o.units) AS units, SUM(CASE WHEN o.status != 'cancelled' THEN o.total ELSE 0 END) AS total,
      SUM(CASE WHEN o.status != 'cancelled' THEN o.paid ELSE 0 END) AS paid ${join} ${whereAll} GROUP BY o.currency`).bind(who.email, ...a, ...stA),
    DB.prepare(`SELECT o.status AS status, COUNT(*) AS n ${join} ${where} GROUP BY o.status`).bind(who.email, ...a),
  ]);
  const money = canMoney(who);
  const s = sums.results || [];
  return json({
    items: (list.results || []).map((o) => orderOut(o, who)),
    count: s.reduce((t, x) => t + x.n, 0), units: s.reduce((t, x) => t + (x.units || 0), 0),
    sums: money ? s.map((x) => ({ currency: x.currency, n: x.n, total: rnd(x.total || 0, x.currency), paid: rnd(x.paid || 0, x.currency), due: rnd((x.total || 0) - (x.paid || 0), x.currency) })) : [],
    statusCounts: Object.fromEntries((counts.results || []).map((x) => [x.status, x.n])), limit, offset,
  });
}
async function orderDash(DB, who, now) {
  const sc = orderScope(who), me = who.email;
  const pick = (cond, args, sort = "o.received_at DESC") => DB.prepare(`${ORDER_SELECT} WHERE ${sc.sql} AND ${cond} ORDER BY ${sort} LIMIT 12`).bind(...sc.args, ...args);
  const parts = [];
  const want = [];
  if (who.can("cases.design") && me) { want.push("mine"); parts.push(pick("o.designer = ? AND o.status IN ('new', 'design', 'fix', 'revise')", [me], "CASE WHEN o.due_at = 0 THEN 1 ELSE 0 END, o.due_at, o.received_at")); }
  if (who.can("cases.qc")) { want.push("qc"); parts.push(pick("o.status = 'qc' AND (o.qc = ? OR o.qc = '' OR ?)", [me, who.viaKey || who.can("orders.view") ? 1 : 0])); }
  if (who.can("cases.deliver")) { want.push("ready"); parts.push(pick("o.status IN ('ready', 'approved')", [])); }
  if (who.can("cases.assign")) { want.push("unassigned"); parts.push(pick("o.designer = '' AND o.status NOT IN ('delivered', 'cancelled')", [])); }
  want.push("due"); parts.push(pick("o.due_at > 0 AND o.due_at < ? AND o.status NOT IN ('delivered', 'cancelled')", [now + DAY_MS], "o.due_at"));
  if (who.can("cases.notes")) { want.push("unread"); parts.push(DB.prepare(`${ORDER_SELECT} LEFT JOIN order_reads r ON r.order_id = o.id AND r.email = ? WHERE ${sc.sql} AND o.last_msg_at > COALESCE(r.at, 0) AND o.last_msg_by != ? AND o.last_msg_at > ? ORDER BY o.last_msg_at DESC LIMIT 12`).bind(me, ...sc.args, me, now - 60 * DAY_MS)); }
  const month = vnDay(now).slice(0, 8) + "01";
  if (canMoney(who)) {
    want.push("money"); parts.push(DB.prepare(`SELECT currency, COUNT(*) AS n, SUM(total) AS total, SUM(paid) AS paid FROM orders WHERE day >= ? AND status != 'cancelled' GROUP BY currency`).bind(month));
    want.push("debt"); parts.push(DB.prepare(`SELECT currency, SUM(total - paid) AS due, COUNT(*) AS n FROM orders WHERE status != 'cancelled' AND total - paid > 0.004 GROUP BY currency`));
  }
  want.push("today"); parts.push(DB.prepare(`SELECT COUNT(*) AS n FROM orders o WHERE ${sc.sql} AND o.day = ?`).bind(...sc.args, vnDay(now)));
  const res = await DB.batch(parts);
  const out = {};
  want.forEach((k, i) => {
    const r = res[i].results || [];
    out[k] = ["money", "debt"].includes(k) ? r : k === "today" ? (r[0] || {}).n || 0 : r.map((o) => orderOut(o, who));
  });
  return json(out);
}
// Who sees every KTV's page; pay is shown to techpay.manage, or to a KTV for their own orders with techpay.own.
const canTeam = (who) => !techOnly(who) && (who.viaKey || who.can("staff.manage") || who.can("techpay.manage") || who.can("reports.view"));
const canPayOf = (who, email) => who.viaKey || who.can("techpay.manage") || (!!who.email && email === who.email && who.can("techpay.own"));
const ITEMS_TEXT = `(SELECT group_concat(CASE WHEN i.qty = 1 THEN i.product WHEN i.qty = CAST(i.qty AS INTEGER) THEN (CAST(i.qty AS INTEGER) || '× ' || i.product) ELSE (i.qty || '× ' || i.product) END, ', ') FROM order_items i WHERE i.order_id = o.id)`;
const REDONE = `EXISTS (SELECT 1 FROM orders c WHERE c.parent_id = o.id AND c.kind = 'redo')`;
// A month of work: by delivery day (default — what is paid) or by received day. Delivered orders without a delivery day
// (old imports) count on their received day.
function techPeriod(P, now) {
  const today = vnDay(now), q = P.get("month") || "";
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(q) ? q : today.slice(0, 7);
  const [y, mo] = month.split("-").map(Number), t = y * 12 + mo - 1 - 11;
  const del = P.get("basis") !== "received";
  return { month, from: month + "-01", to: month + "-31", first: Math.floor(t / 12) + "-" + String((t % 12) + 1).padStart(2, "0") + "-01", del,
    D: del ? "COALESCE(NULLIF(o.dday, ''), o.day)" : "o.day", W: del ? "o.status = 'delivered'" : "o.status != 'cancelled'" };
}
const TECH_SUM = `COUNT(*) AS n, SUM(o.units) AS u, SUM(o.qc_fails) AS f, SUM(o.qc_fails > 0) AS fo, SUM(o.kind = 'redo') AS r, SUM(${REDONE}) AS rd, SUM(o.tech_cost) AS k, MAX(o.tech_currency) AS kc`;
const noPay = ({ k, kc, tech_cost, tech_currency, ...x }) => x;
async function techTeam(DB, who, P, now) {
  const T = techPeriod(P, now), pay = canPayOf(who, "");
  const [mon, open, free] = await DB.batch([
    DB.prepare(`SELECT o.designer AS email, ${TECH_SUM} FROM orders o WHERE o.designer != '' AND ${T.W} AND ${T.D} >= ? AND ${T.D} <= ? GROUP BY o.designer`).bind(T.from, T.to),
    DB.prepare(`SELECT o.designer AS email, COUNT(*) AS n, SUM(o.units) AS u, SUM(o.due_at > 0 AND o.due_at < ?) AS late, SUM(o.status IN ('new', 'design', 'fix', 'revise')) AS mine
      FROM orders o WHERE o.designer != '' AND o.status NOT IN ('delivered', 'cancelled') GROUP BY o.designer`).bind(now),
    DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE designer = '' AND status NOT IN ('delivered', 'cancelled')`),
  ]);
  return json({ month: T.month, basis: T.del ? "delivered" : "received", pay, unassigned: ((free.results || [])[0] || {}).n || 0,
    rows: (mon.results || []).map((x) => (pay ? x : noPay(x))), open: open.results || [] });
}
async function techOne(DB, who, email, P, now) {
  const T = techPeriod(P, now), pay = canPayOf(who, email);
  const SEL = `o.id, o.code, o.kind, o.day, o.dday, o.doctor, o.patient, o.status, o.units, o.qc_fails, o.due_at, o.tech_cost, o.tech_currency, ${ITEMS_TEXT} AS items_text, ${REDONE} AS redone`;
  const [series, list, open, prods] = await DB.batch([
    DB.prepare(`SELECT substr(${T.D}, 1, 7) AS m, ${TECH_SUM} FROM orders o WHERE o.designer = ? AND ${T.W} AND ${T.D} >= ? AND ${T.D} <= ? GROUP BY m ORDER BY m`).bind(email, T.first, T.to),
    DB.prepare(`SELECT ${SEL}, ${T.D} AS at FROM orders o WHERE o.designer = ? AND ${T.W} AND ${T.D} >= ? AND ${T.D} <= ? ORDER BY at, o.code LIMIT 3000`).bind(email, T.from, T.to),
    DB.prepare(`SELECT ${SEL} FROM orders o WHERE o.designer = ? AND o.status NOT IN ('delivered', 'cancelled') ORDER BY o.due_at = 0, o.due_at, o.day, o.code LIMIT 500`).bind(email),
    DB.prepare(`SELECT i.product AS code, MAX(i.name) AS name, SUM(i.qty) AS q, COUNT(DISTINCT o.id) AS n FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.designer = ? AND ${T.W} AND ${T.D} >= ? AND ${T.D} <= ? GROUP BY i.product ORDER BY q DESC, i.product`).bind(email, T.from, T.to),
  ]);
  const clean = (x) => { const o = { ...x, redone: !!x.redone }; if ("doctor" in o && !seesCust(who)) o.doctor = ""; return pay ? o : noPay(o); };
  return json({ email, month: T.month, basis: T.del ? "delivered" : "received", pay, months: (series.results || []).map(clean),
    orders: (list.results || []).map(clean), open: (open.results || []).map(clean), products: prods.results || [], now });
}
async function reportData(DB, who, P, now) {
  const to = validDay(P.get("to")) ? P.get("to") : vnDay(now);
  const from = validDay(P.get("from")) ? P.get("from") : vnDay(now - 365 * DAY_MS);
  const d = P.get("basis") === "delivered" ? "dday" : "day";
  const Wa = (a) => `${a}status != 'cancelled' AND ${a}${d} >= ? AND ${a}${d} <= ?` + (d === "dday" ? ` AND ${a}dday != ''` : "");
  const W = Wa("");
  const money = canMoney(who), tech = who.viaKey || who.can("techpay.manage");
  const [byDay, pays, byCust, byDes, byProd, debt, credit, open] = await DB.batch([
    DB.prepare(`SELECT ${d} AS d, currency AS cur, COUNT(*) AS n, SUM(units) AS u, SUM(total) AS t, SUM(paid) AS p, SUM(tech_cost) AS k, SUM(kind = 'redo') AS r, SUM(kind = 'continue') AS c
      FROM orders WHERE ${W} GROUP BY ${d}, currency`).bind(from, to),
    DB.prepare(`SELECT day AS d, currency AS cur, SUM(amount) AS a FROM payments WHERE day >= ? AND day <= ? GROUP BY day, currency`).bind(from, to),
    DB.prepare(`SELECT o.customer_id AS id, c.code, c.name, o.currency AS cur, COUNT(*) AS n, SUM(o.units) AS u, SUM(o.total) AS t, SUM(o.paid) AS p, SUM(o.kind = 'redo') AS r
      FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${Wa("o.")} GROUP BY o.customer_id, o.currency ORDER BY n DESC`).bind(from, to),
    DB.prepare(`SELECT designer AS email, COUNT(*) AS n, SUM(units) AS u, SUM(qc_fails) AS f, SUM(kind = 'redo') AS r, SUM(tech_cost) AS k, MAX(tech_currency) AS kc,
      SUM(status = 'delivered') AS done FROM orders WHERE ${W} GROUP BY designer ORDER BY n DESC`).bind(from, to),
    DB.prepare(`SELECT i.product AS code, MAX(i.name) AS name, o.currency AS cur, SUM(i.qty) AS q, SUM(i.amount) AS a, COUNT(DISTINCT o.id) AS n
      FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${Wa("o.")} GROUP BY i.product, o.currency ORDER BY q DESC`).bind(from, to),
    DB.prepare(`SELECT c.id, c.code, c.name, o.currency AS cur, SUM(o.total - o.paid) AS due, COUNT(*) AS n, MIN(o.day) AS oldest
      FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.status != 'cancelled' AND o.total - o.paid > 0.004 GROUP BY c.id, o.currency ORDER BY due DESC`),
    DB.prepare(`SELECT c.id, c.code, c.name, x.cur, x.inn - COALESCE(y.used, 0) AS credit FROM
      (SELECT customer_id, currency AS cur, SUM(amount) AS inn FROM payments GROUP BY customer_id, currency) x JOIN customers c ON c.id = x.customer_id
      LEFT JOIN (SELECT customer_id, currency AS cur, SUM(paid) AS used FROM orders WHERE status != 'cancelled' GROUP BY customer_id, currency) y ON y.customer_id = x.customer_id AND y.cur = x.cur
      WHERE x.inn - COALESCE(y.used, 0) > 0.004 ORDER BY credit DESC`),
    DB.prepare(`SELECT status, COUNT(*) AS n FROM orders GROUP BY status`),
  ]);
  const strip = (list, keys) => list.map((r) => { const o = { ...r }; for (const k of keys) delete o[k]; return o; });
  const noMoney = money ? [] : ["t", "p", "a"], noTech = tech ? [] : ["k", "kc"];
  return json({
    from, to, basis: d === "dday" ? "delivered" : "received", money, tech,
    days: strip(byDay.results || [], [...noMoney, ...noTech]),
    payments: money ? pays.results || [] : [],
    customers: strip(byCust.results || [], noMoney),
    designers: strip(byDes.results || [], noTech),
    products: strip(byProd.results || [], noMoney),
    debt: money ? debt.results || [] : [], credit: money ? credit.results || [] : [],
    status: Object.fromEntries((open.results || []).map((x) => [x.status, x.n])),
  });
}
async function exportData(DB, who, P, now) {
  const to = validDay(P.get("to")) ? P.get("to") : vnDay(now);
  const from = validDay(P.get("from")) ? P.get("from") : vnDay(now - 31 * DAY_MS);
  const offset = Math.max(0, parseInt(P.get("offset") || "0", 10) || 0);
  const LIM = 800;
  const money = canMoney(who);
  const sc = orderScope(who);
  const [o, it, p] = await DB.batch([
    DB.prepare(`${ORDER_SELECT} WHERE ${sc.sql} AND o.day >= ? AND o.day <= ? ORDER BY o.received_at, o.id LIMIT ? OFFSET ?`).bind(...sc.args, from, to, LIM, offset),
    DB.prepare(`SELECT i.* FROM order_items i WHERE i.order_id IN (SELECT o.id FROM orders o WHERE ${sc.sql} AND o.day >= ? AND o.day <= ? ORDER BY o.received_at, o.id LIMIT ? OFFSET ?) ORDER BY i.order_id, i.sort`).bind(...sc.args, from, to, LIM, offset),
    DB.prepare(`SELECT p.*, c.code AS customer_code, c.name AS customer_name, o.code AS order_code FROM payments p JOIN customers c ON c.id = p.customer_id LEFT JOIN orders o ON o.id = p.order_id
      WHERE p.day >= ? AND p.day <= ? ORDER BY p.day, p.id`).bind(from, to),
  ]);
  const orders = (o.results || []).map((x) => orderOut(x, who));
  return json({ from, to, orders, items: (it.results || []).map((x) => ({ ...itemOut(x, money), order_id: x.order_id })),
    payments: money && offset === 0 ? p.results || [] : [], more: orders.length === LIM, next: offset + LIM });
}
// Old orders from Excel: rows are already grouped into orders by the browser ({key, code, day, customer, items: [...], ...}).
async function importOrders(env, DB, list, who, now, partial, dry) {
  const canPrice = who.viaKey || who.can("billing.edit");
  const [cs, ps, pr] = await DB.batch([DB.prepare("SELECT id, code, currency, tier FROM customers"), DB.prepare("SELECT code, name, unit FROM products"),
    DB.prepare("SELECT customer_id, product, currency, price FROM prices")]);
  const custs = new Map((cs.results || []).map((c) => [c.code, c]));
  const prods = new Map((ps.results || []).map((p) => [p.code, p]));
  const prices = pr.results || [];
  const tierOf = new Map([...custs.values()].map((c) => [c.id, c.tier || ""]));
  const priceFor = (cid) => priceLookup(prices, cid, tierOf.get(cid));
  const team = (await listStaffRecords(env)).map((t) => ({ ...t }));
  await fillNames(env, team);
  const admins = conf(env).admins;
  const staffByKey = (v) => {
    const s = fold(v);
    if (!s) return "";
    if (admins.includes(s)) return s;
    const r = team.find((t) => t.active !== false && (t.email === s || fold(t.name) === s || t.email.split("@")[0] === s));
    return r ? r.email : null;
  };
  const errors = [], ready = [];
  const typed = list.map((x) => parseCode(x.code)).filter(Boolean).map((pc) => pc.code);
  const taken = new Set(typed.length ? (await rows(DB.prepare("SELECT code FROM orders WHERE code IN (SELECT value FROM json_each(?))").bind(JSON.stringify(typed)))).map((x) => x.code) : []);
  list.forEach((x, i) => {
    const where = "Đơn " + (x.label || x.code || x.key || i + 1) + (x.row ? " (dòng " + x.row + ")" : "");
    const cust = custs.get(ucode(x.customer));
    if (!cust) return errors.push({ row: i, msg: where + ": không có khách mã \"" + clip(x.customer, 20) + "\". Thêm khách trước." });
    if (!validDay(x.day)) return errors.push({ row: i, msg: where + ": ngày nhận không hợp lệ." });
    const cur = canPrice && CURRENCIES.includes(String(x.currency || "").toUpperCase()) ? String(x.currency).toUpperCase() : cust.currency;
    const r = cleanItems(x.items, new Map(), prods, priceFor(cust.id), cur, canPrice);
    if (r.errors.length) return errors.push({ row: i, msg: where + ": " + r.errors[0] });
    const designer = staffByKey(x.designer), qc = staffByKey(x.qc);
    if (designer === null) return errors.push({ row: i, msg: where + ": KTV \"" + clip(x.designer, 40) + "\" chưa có trong Nhân sự." });
    if (qc === null) return errors.push({ row: i, msg: where + ": QC \"" + clip(x.qc, 40) + "\" chưa có trong Nhân sự." });
    // a typed code is kept (26102101, old style 26/10/21/01 too); R / C codes are linked to their parent code after the insert
    const pc = parseCode(x.code);
    let code = pc ? pc.code : "";
    if (pc && taken.has(code)) return errors.push({ row: i, msg: where + ": mã " + code + " đã có." });
    if (pc) taken.add(code);
    const status = ORDER_STATUS.includes(x.status) ? x.status : "delivered";
    const charge = CHARGES.includes(x.charge) ? x.charge : pc && pc.kind === "redo" ? "warranty" : "charge";
    const adjPct = canPrice ? Math.max(-100, Math.min(1000, numv(x.adj_pct) || 0)) : 0;
    const t = totalsOf(r.items, adjPct, 0, charge, cur);
    const received = dayStart(x.day) + 9 * 3600000;
    const dd = status === "delivered" ? (validDay(x.dday) ? x.dday : x.day) : "";
    ready.push({ i, where, cust, cur, items: r.items, code, pc, o: {
      kind: pc ? pc.kind : "new", parent_id: null, customer_id: cust.id, clinic: clip(x.clinic, 120), doctor: clip(x.doctor, 120), patient: clip(x.patient, 120), pkey: fold(clip(x.patient, 120)), ref: clip(x.ref, 80),
      service: clip(x.service, 60), teeth: clip(x.teeth, 160), material: clip(x.material, 120), shade: clip(x.shade, 40), notes: clip(x.notes, 4000), status, designer, qc,
      received_at: received, day: x.day, due_at: 0, delivered_at: dd ? dayStart(dd) + 17 * 3600000 : 0, dday: dd, currency: cur, units: t.units, subtotal: t.subtotal,
      adj_pct: adjPct, adj_amount: 0, total: t.total, charge, paid: 0, tech_cost: 0, tech_currency: "", qc_fails: 0, source: "import", job_id: "", login: "", previews: "[]",
      last_msg_at: 0, last_msg_by: "", created_by: who.email || "D.EIGHT", created_at: now, updated_at: now },
      paid: canPrice ? x.paid : undefined, payMethod: x.pay_method, payDay: x.pay_day });
  });
  if (errors.length && !partial) return json({ errors, done: 0 }, 400);
  // codes for rows without one: next numbers of each day, in the order of the file
  const days = [...new Set(ready.filter((r) => !r.code).map((r) => r.o.day))];
  const maxes = days.length ? await rows(DB.prepare("SELECT cday, MAX(seq) AS m FROM orders WHERE kind = 'new' AND cday IN (SELECT value FROM json_each(?)) GROUP BY cday").bind(JSON.stringify(days))) : [];
  const next = new Map(days.map((d) => [d, ((maxes.find((x) => x.cday === d) || {}).m || 0) + 1]));
  for (const r of ready) if (r.code) { const s = next.get(r.pc.day); if (s && s <= r.pc.seq) next.set(r.pc.day, r.pc.seq + 1); }
  for (const r of ready) {
    if (r.code) Object.assign(r.o, { code: r.code, base: r.pc.root, cday: r.pc.day, seq: r.pc.seq });
    else { const s = next.get(r.o.day); next.set(r.o.day, s + 1); Object.assign(r.o, { code: codeOf(r.o.day, s), base: codeOf(r.o.day, s), cday: r.o.day, seq: s }); }
    r.o.search = searchText(r.o);
  }
  if (dry) {
    // orders that may already be in the book (same customer, date and patient or customer reference)
    let ex = [];
    if (ready.length) ex = await rows(DB.prepare("SELECT customer_id, day, patient, ref FROM orders WHERE customer_id IN (SELECT value FROM json_each(?)) AND day IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify([...new Set(ready.map((r) => r.cust.id))]), JSON.stringify([...new Set(ready.map((r) => r.o.day))])));
    const dup = (r) => ex.some((e) => e.customer_id === r.cust.id && e.day === r.o.day && ((r.o.patient && fold(e.patient) === fold(r.o.patient)) || (r.o.ref && e.ref === r.o.ref)));
    return json({ done: 0, preview: ready.map((r) => ({ i: r.i, code: r.o.code, customer: r.cust.code, day: r.o.day, items: r.items.length, dup: dup(r), ...(canPrice ? { total: r.o.total, currency: r.cur } : {}) })), errors });
  }
  if (!ready.length) return json({ done: 0, errors });
  const inserted = await rows(jsonInsert(DB, "orders", ORDER_COLS, ready.map((r) => r.o), "RETURNING id, code"));
  const idOf = new Map(inserted.map((x) => [x.code, x.id]));
  const items = [], pays = [];
  for (const r of ready) {
    const id = idOf.get(r.o.code);
    if (!id) continue;
    items.push(...r.items.map((x) => ({ ...x, order_id: id })));
    // "paid" column: yes / x = paid in full, a number = that amount, empty = not paid
    let amt = 0;
    if (r.paid === true || /^(có|co|x|yes|y|paid|đã trả|da tra|1)$/i.test(String(r.paid ?? "").trim())) amt = r.o.total;
    else if (numv(r.paid) > 0) amt = rnd(numv(r.paid), r.cur);
    if (amt > 0) {
      const pd = validDay(r.payDay) ? r.payDay : r.o.dday || r.o.day;
      pays.push({ customer_id: r.cust.id, order_id: id, day: pd, paid_at: dayStart(pd) + 12 * 3600000, amount: amt, currency: r.cur,
        method: PAY_METHODS.includes(r.payMethod) ? r.payMethod : "other", ref: "", note: "Nhập từ Excel", created_by: who.email || "D.EIGHT", created_at: now });
    }
  }
  const q = [];
  if (items.length) q.push(jsonInsert(DB, "order_items", ITEM_COLS, items));
  const kids = ready.filter((r) => r.pc && r.pc.parent && idOf.get(r.o.code)).map((r) => ({ id: idOf.get(r.o.code), p: r.pc.parent }));
  if (kids.length) q.push(DB.prepare(`UPDATE orders SET parent_id = (SELECT p.id FROM orders p WHERE p.code = json_extract(j.value, '$.p'))
    FROM json_each(?) j WHERE orders.id = json_extract(j.value, '$.id')`).bind(JSON.stringify(kids)));
  if (pays.length) q.push(jsonInsert(DB, "payments", ["customer_id", "order_id", "day", "paid_at", "amount", "currency", "method", "ref", "note", "created_by", "created_at"], pays));
  q.push(DB.prepare(TECH_COST_SQL + "id IN (SELECT value FROM json_each(?))").bind(JSON.stringify([...idOf.values()])));
  await DB.batch(q);
  await reallocate(DB, ready.map((r) => r.cust.id));
  return json({ done: inserted.length, codes: inserted.map((x) => x.code), errors });
}

/* ------------------------------------------------------ Contact messages */

/* ---- contact form spam protection (the only form anyone can send without signing in), in layers like WPForms:
   1. honeypot: a hidden field people never fill; 2. a time token signed by the server when the form is first used — it must be
   at least 3 s and at most 24 h old (bots that post directly have none, and cannot fake the time); 3. optional Cloudflare Turnstile
   (TURNSTILE_SITE_KEY + TURNSTILE_SECRET); 4. link / keyword / email filters (built in + the owner's lists in Settings);
   5. at most CONTACT_PER_IP messages per address per day and MSG_DAILY_CAP in all. Bots get a quiet "ok"; a person caught by a
   filter is told to email instead. Everything stopped is kept 30 days in the database for review. */
const CONTACT_MIN_MS = 3000, CONTACT_TOKEN_MS = 24 * 3600 * 1000, CONTACT_PER_IP = 4, SPAM_LOG_DAILY = 200;
const SPAM_WORDS = ["casino", "viagra", "cialis", "porn", "escort", "betting", "bitcoin", "crypto", "forex", "binary option", "payday loan", "loan offer",
  "seo service", "seo package", "backlink", "guest post", "link building", "rank your website", "first page of google", "google ranking",
  "web design service", "website redesign", "increase your traffic", "traffic to your website", "lead generation", "marketing agency", "whatsapp marketing"];
const TEMP_MAIL = ["mailinator.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com", "10minutemail.com", "tempmail.com", "temp-mail.org", "yopmail.com",
  "trashmail.com", "getnada.com", "dispostable.com", "maildrop.cc", "throwawaymail.com", "fakeinbox.com", "mintemail.com", "emailondeck.com", "moakt.com",
  "mohmal.com", "tempail.com", "spamgourmet.com", "mailnesia.com", "mytemp.email", "tempmailo.com", "burnermail.io", "33mail.com"];
const turnstileOn = (env) => !!(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET);
async function contactSig(env, ts) { return b64urlEncode(await crypto.subtle.sign("HMAC", await sessionKey(env), te.encode("contact:" + ts))).slice(0, 32); }
async function contactToken(env) {
  const ts = Date.now();
  return json({ token: ts + "." + (await contactSig(env, ts)), minMs: CONTACT_MIN_MS }, 200, { "Cache-Control": "no-store" });
}
async function tokenAge(env, token) { // ms since the token was signed, or -1 when it is missing or forged
  const m = /^(\d{12,14})\.([A-Za-z0-9_-]{32})$/.exec(String(token || ""));
  if (!m || (await contactSig(env, +m[1])) !== m[2]) return -1;
  return Date.now() - +m[1];
}
function spamCheck(msg, settings) {
  const text = (msg.message + " " + msg.practice).toLowerCase(), links = (msg.message.match(/(?:https?:\/\/|\bwww\.)\S+/gi) || []).length;
  if (/https?:\/\/|www\.|<a\s|\[url/i.test(msg.name)) return ["links", "đường link trong ô họ tên"];
  if (/<a\s+href|\[url[=\]]|\[link[=\]]/i.test(msg.message)) return ["links", "mã HTML / BBCode chèn link"];
  if (links >= 3) return ["links", links + " đường link"];
  const own = String(settings.spamWords || "").split("\n").filter(Boolean);
  const word = [...SPAM_WORDS, ...own].find((w) => new RegExp("(^|[^a-z0-9])" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(text + " " + msg.name.toLowerCase()));
  if (word) return ["words", "từ khóa “" + word + "”"];
  const email = msg.email.toLowerCase(), domain = email.split("@")[1] || "";
  const blocked = String(settings.blockEmails || "").split("\n").filter(Boolean);
  const hit = blocked.find((b) => (b.includes("@") ? email === b : domain === b.replace(/^\*?\.?/, "") || domain.endsWith("." + b.replace(/^\*?\.?/, ""))));
  if (hit) return ["email", "email / tên miền bị chặn: " + hit];
  if (TEMP_MAIL.some((d) => domain === d || domain.endsWith("." + d))) return ["email", "email tạm thời (" + domain + ")"];
  return null;
}
async function logSpam(env, reason, detail, msg, request) {
  if (!env.DB) return;
  try {
    const DB = await bookDb(env), now = Date.now(), day = vnDay(now);
    const n = await DB.prepare("SELECT COUNT(*) AS n FROM spam_log WHERE day = ?").bind(day).first();
    if (n && n.n >= SPAM_LOG_DAILY) return;
    await DB.batch([
      DB.prepare(`INSERT INTO spam_log (at, day, reason, detail, lang, name, email, practice, country, service, message, ip_country) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(now, day, reason, clip(detail, 160), msg.lang || "en", msg.name || "", msg.email || "", msg.practice || "", msg.country || "", msg.service || "", msg.message || "", request.headers.get("CF-IPCountry") || ""),
      DB.prepare("DELETE FROM spam_log WHERE at < ?").bind(now - 30 * DAY_MS),
    ]);
  } catch (err) { console.error("spam log", err && err.message); }
}
async function turnstileOk(env, token, ip) {
  if (!token) return false;
  try {
    const r = await fetch(env.TURNSTILE_API || "https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: String(token).slice(0, 2048), ...(ip ? { remoteip: ip } : {}) }) });
    const d = await r.json();
    return !!(d && d.success);
  } catch { return false; }
}
// The "Request" form on every public page (owner's request 2026-12-05): same checks as the contact form, a type from this
// list, the page it was sent from and an optional WhatsApp number. Details are optional for a price list or a trial.
const REQ_TYPES = { "Price list": "Bảng giá", "Quote for a case": "Báo giá một ca", "Free trial case": "Ca dùng thử miễn phí", "Something else": "Việc khác" };
const REQ_NEED_TEXT = ["Quote for a case", "Something else"];
const REQ_PAGES = { "/": "Trang chủ", "/about": "Giới thiệu", "/privacy": "Chính sách bảo mật", "/terms": "Điều khoản dịch vụ", "/portal": "Cổng khách hàng" };
const reqPage = (p) => REQ_PAGES[p] || (p.startsWith("/v/") ? "Link xem 3D" : p || "trang web");
async function submitContact(request, env, source = "") { // source "chat": sent from the About page chat box
  const len = parseInt(request.headers.get("Content-Length") || "0", 10);
  if (len > 16384) return json({ error: "Your message is too long." }, 413);
  let body;
  try { body = JSON.parse(await request.text()); } catch { return json({ error: "Please check the form and try again." }, 400); }
  if (!body || typeof body !== "object") return json({ error: "Please check the form and try again." }, 400);

  const field = (k, max) => String(body[k] == null ? "" : body[k]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
  const vi = body.lang === "vi";
  const E = (en, v) => (vi ? v : en);
  const msg = {
    lang: vi ? "vi" : "en",
    name: field("name", 100).replace(/\s+/g, " "),
    email: field("email", 160).replace(/\s+/g, ""),
    practice: field("practice", 120).replace(/\s+/g, " "),
    country: field("country", 60).replace(/\s+/g, " "),
    service: field("service", 60).replace(/\s+/g, " "),
    message: field("message", 4000),
  };
  const isReq = !source && body.kind === "request";
  if (!msg.name) return json({ error: E("Please add your name.", "Vui lòng nhập họ tên.") }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(msg.email)) return json({ error: E("Please add a valid email address.", "Vui lòng nhập email hợp lệ.") }, 400);
  if (isReq) {
    if (!REQ_TYPES[msg.service]) return json({ error: E("Please choose what you need.", "Vui lòng chọn bạn cần gì.") }, 400);
    msg.kind = "request";
    msg.phone = field("phone", 40).replace(/\s+/g, " ");
    if (msg.phone && (!/^\+?[\d\s().-]{6,30}$/.test(msg.phone) || msg.phone.replace(/\D/g, "").length < 6)) return json({ error: E("Please check the WhatsApp number.", "Vui lòng kiểm tra lại số WhatsApp.") }, 400);
    const p = field("page", 200).split(/[?#]/)[0];
    msg.page = /^\/[A-Za-z0-9/_.-]*$/.test(p) ? p.slice(0, 80) : "";
    if (REQ_NEED_TEXT.includes(msg.service) && msg.message.length < 10) return json({ error: E("Please add a few words about the case.", "Vui lòng ghi vài dòng về ca.") }, 400);
  } else if (msg.message.length < 10) return json({ error: E("Please write a little more in your message.", "Vui lòng viết thêm nội dung.") }, 400);
  if (source) msg.message = (vi ? "[Chat trên trang Giới thiệu]" : "[Chat on the About page]") + "\n" + msg.message;
  // the owner reads the inbox in Vietnamese: what was asked, from which page, and the WhatsApp number come first
  if (isReq) msg.message = "[Yêu cầu: " + REQ_TYPES[msg.service] + " · gửi từ " + reqPage(msg.page) + "]" + (msg.phone ? "\nWhatsApp: " + msg.phone : "") + "\n" + (msg.message || "(Khách không ghi thêm.)");

  // bots: the hidden field filled in, no signed time token (or a forged / old one), or sent too fast. Pretend it worked.
  const quiet = () => json({ ok: true });
  if (String(body.website || "").trim()) { await logSpam(env, "honeypot", "ô ẩn bị điền", msg, request); return quiet(); }
  const age = await tokenAge(env, body.token);
  if (age < 0 || age > CONTACT_TOKEN_MS) { await logSpam(env, "token", age < 0 ? "không có mã chống bot" : "mã chống bot quá cũ", msg, request); return quiet(); }
  if (age < CONTACT_MIN_MS) { await logSpam(env, "fast", "gửi sau " + (age / 1000).toFixed(1) + " giây", msg, request); return quiet(); }
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const refuse = (code) => json({ error: E("We couldn't send this message. Please email us at d.eightdesigncenter@gmail.com.", "Không gửi được tin nhắn này. Vui lòng email cho chúng tôi: d.eightdesigncenter@gmail.com."), code }, 400);
  if (turnstileOn(env) && !(await turnstileOk(env, body.turnstile, ip === "local" ? "" : ip))) {
    await logSpam(env, "captcha", "không qua Cloudflare Turnstile", msg, request);
    return json({ error: E("Please complete the security check and send again, or email us at d.eightdesigncenter@gmail.com.", "Vui lòng hoàn tất bước kiểm tra an toàn rồi gửi lại, hoặc email cho chúng tôi: d.eightdesigncenter@gmail.com."), code: "captcha" }, 400);
  }
  const caught = spamCheck(msg, await loadSettings(env));
  if (caught) { await logSpam(env, caught[0], caught[1], msg, request); return refuse(caught[0]); }

  const now = Date.now();
  // one address can send a few messages a day (so a bot cannot use up the day's quota)
  const ipKey = "msgip:" + new Date(now).toISOString().slice(0, 10) + ":" + b64urlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode("d8-ip:" + ip)))).slice(0, 16);
  const ipCount = parseInt((await env.CASES.get(ipKey)) || "0", 10) || 0;
  if (ipCount >= CONTACT_PER_IP) {
    await logSpam(env, "ip", "quá " + CONTACT_PER_IP + " tin trong ngày từ một địa chỉ", msg, request);
    return json({ error: E("You've sent several messages today. We'll reply soon, or email us at d.eightdesigncenter@gmail.com.", "Hôm nay bạn đã gửi nhiều tin nhắn. Chúng tôi sẽ trả lời sớm, hoặc email: d.eightdesigncenter@gmail.com."), code: "ip" }, 429);
  }
  const day = new Date(now).toISOString().slice(0, 10);
  const countKey = "msgcount:" + day;
  const count = parseInt((await env.CASES.get(countKey)) || "0", 10) || 0;
  if (count >= MSG_DAILY_CAP) {
    return json({ error: E("We've received a lot of messages today. Please email us at d.eightdesigncenter@gmail.com.", "Hôm nay chúng tôi nhận rất nhiều tin nhắn. Vui lòng gửi email đến d.eightdesigncenter@gmail.com.") }, 429);
  }

  const id = String(now) + newId().slice(0, 6);
  msg.created = now;
  msg.country_hint = request.headers.get("CF-IPCountry") || "";
  const expiration = Math.floor(now / 1000) + MSG_KEEP_DAYS * 86400;
  const meta = { n: msg.name.slice(0, 60), s: msg.service.slice(0, 40), c: now };
  await env.CASES.put("msg:" + id, JSON.stringify(msg), { expiration, metadata: meta });
  await env.CASES.put(countKey, String(count + 1), { expiration: Math.floor(now / 1000) + 2 * 86400 });
  await env.CASES.put(ipKey, String(ipCount + 1), { expiration: Math.floor(now / 1000) + 2 * 86400 });
  return json({ ok: true }, 201);
}
async function listSpam(env) {
  if (!env.DB) return json({ items: [], db: false });
  const DB = await bookDb(env);
  const items = await rows(DB.prepare("SELECT * FROM spam_log WHERE at > ? ORDER BY at DESC LIMIT 300").bind(Date.now() - 30 * DAY_MS));
  return json({ items, db: true });
}
async function spamAction(env, id, restore) {
  if (!env.DB) return json({ error: "Không tìm thấy." }, 404);
  const DB = await bookDb(env);
  const x = await DB.prepare("SELECT * FROM spam_log WHERE id = ?").bind(id).first();
  if (!x) return json({ error: "Không tìm thấy." }, 404);
  if (restore) { // not spam: into the inbox like any message
    const now = Date.now(), mid = String(now) + newId().slice(0, 6);
    const msg = { lang: x.lang, name: x.name, email: x.email, practice: x.practice, country: x.country, service: x.service, message: x.message, created: x.at, country_hint: x.ip_country };
    await env.CASES.put("msg:" + mid, JSON.stringify(msg), { expiration: Math.floor(now / 1000) + MSG_KEEP_DAYS * 86400, metadata: { n: x.name.slice(0, 60), s: x.service.slice(0, 40), c: x.at } });
  }
  await DB.prepare("DELETE FROM spam_log WHERE id = ?").bind(id).run();
  return json({ ok: true, restored: restore });
}

async function listMessages(env) {
  const keys = [];
  let cursor;
  do {
    const page = await env.CASES.list({ prefix: "msg:", cursor });
    keys.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor && keys.length < 300);

  keys.sort((a, b) => (b.metadata?.c || 0) - (a.metadata?.c || 0));
  const recent = keys.slice(0, 100);
  const items = (await Promise.all(recent.map(async (k) => {
    const m = await env.CASES.get(k.name, "json");
    return m ? { id: k.name.slice(4), ...m } : null;
  }))).filter(Boolean);
  return json({ items, total: keys.length });
}

async function deleteMessage(env, id) {
  if (!MSG_ID_RE.test(id)) return json({ error: "Mã tin nhắn không hợp lệ." }, 400);
  await env.CASES.delete("msg:" + id);
  return json({ ok: true });
}

/* ------------------------------------------------------ Website assistant (chat box on the About page) */

// Workers AI answers visitors from the facts in assistSystem. When it is off, fails, or its reply names a price, the same
// questions get the fixed answers in assistFallback. Chat text is not stored. A visitor's details go to the inbox
// (Messages) through the contact checks. Only counts are kept, to cap the AI use: ASSIST_PER_HOUR questions an hour from
// one address (hashed) and ASSIST_DAILY for all visitors in a day (table assist_hits; without the database there is no cap).
const ASSIST_PER_HOUR = 40, ASSIST_DAILY = 400, ASSIST_TURNS = 12, ASSIST_CHARS = 500;
// a question about design, a quote or getting in touch also offers the details form
const ASSIST_LEAD = /design|thiết kế|quote|báo giá|bảng giá|price|pricing|\bgiá|cost|how much|bao nhiêu|order|consult|tư vấn|contact|liên hệ|whatsapp|human|người thật|nhân viên|interested|quan tâm|want you|muốn|send (a |my |the )?case|gửi ca/i;
// a reply that names a price is replaced: the team quotes after reading the case
// (a letter after "k" or "đ" means a word, not money: "6 đến 8 giờ" is a time)
const ASSIST_PRICE = /[$€£]|\b(usd|vnd|vnđ|đồng|dollars?|euros?)\b|\d[\d.,]*\s?(k|đ|vnd|usd)(?![a-z\u00C0-\u1EF9])/i;

const revOpen = (st) => st.revOpen !== false;
const assistSystem = (st) => [
  "You are the website assistant of D.EIGHT DESIGN CENTER, a remote dental CAD design team. You answer visitors on the About page and help them ask for our design work.",
  "Facts you may use:",
  "- D.EIGHT designs only. We create the digital design (CAD) from the scans or photos the dentist or lab sends, and deliver production-ready STL files. The customer's own lab or milling centre makes the final restoration. We do not mill, print or ship finished products.",
  "- Services: " + Object.keys(RX_FIELDS).join(", ") + ".",
  "- Turnaround, counted from a complete case (cases are received 24/7): single cases in " + TURNAROUND.single + " hours, full-arch cases in " + TURNAROUND.arch + " hours. Say that our team confirms the time for the case when it arrives.",
  revOpen(st) ? "- Revisions: free until the customer approves the design. Changes asked for after approval, or changes to the original prescription, are quoted by scope before work starts."
    : "- Free revisions: " + st.freeRevisions + " per case. More revisions are quoted separately.",
  "- How to send a case: sign in with Google at /portal, start a new case, upload the scan files, fill in the case details and send. The case page shows every step from received to delivered; our team writes notes there and the customer answers them, approves the 3D design or asks for changes.",
  "- Contact: Danny Do (client contact), WhatsApp +84 703 233 263, email d.eightdesigncenter@gmail.com.",
  "Rules:",
  "1. Answer in two to four short sentences, in plain text, with no headings. Reply in the language the visitor writes in, Vietnamese or English.",
  "2. Never state a price, fee, discount or payment term. Say that the team quotes after reading the case, and offer to take the visitor's details.",
  "3. Never give clinical advice. Treatment decisions belong to the dentist.",
  "4. Never mention or describe a patient or another client. Never share details about staff accounts, passwords or the system.",
  "5. If you do not know something, say so and offer to pass the question to the team.",
  "6. When a visitor asks for a design or a quote, ask for one or two of these at a time: what they need (service, teeth or arch, material), whether they have scan files, their name, their clinic or lab, and an email or phone number.",
  "7. Never promise that a case will be accepted or that a date is guaranteed.",
].join("\n");

// Fixed answers to the same questions: used when Workers AI is off or fails, and whenever its reply names a price.
function assistFallback(q, vi, st) {
  const rev = st.freeRevisions;
  const E = (en, v) => (vi ? v : en), t = String(q).toLowerCase(), has = (re) => re.test(t);
  if (has(/price|pricing|cost|fee|quote|how much|discount|payment|\bpay\b|bảng giá|báo giá|\bgiá|bao nhiêu|chi phí|chiết khấu|thanh toán|tiền/))
    return E("Prices depend on each case, so our team quotes after reading it. Leave your details below and we will reply with a quote.",
      "Giá phụ thuộc từng ca, nên đội ngũ báo giá sau khi xem ca. Bạn để lại thông tin bên dưới, chúng tôi sẽ trả lời kèm báo giá.");
  if (has(/how.*send|send.*case|upload|submit|gửi ca|gửi file|tải file|tải lên|cách gửi|quy trình/))
    return E("Sign in with Google at /portal, start a new case, upload your scan files, fill in the case details and send. You follow every step on the case page, where our team leaves notes for you.",
      "Đăng nhập Google tại /portal, tạo ca mới, tải file quét lên, điền thông tin ca rồi gửi. Bạn theo dõi từng bước ngay trên trang của ca, đội ngũ sẽ ghi chú cho bạn ở đó.");
  if (has(/how long|turnaround|how fast|deadline|when|time|bao lâu|mấy ngày|thời gian|khi nào|bao giờ|giao/))
    return E(`Single cases are delivered in ${TURNAROUND.single} hours and full-arch cases in ${TURNAROUND.arch} hours, counted from a complete case. We receive cases 24/7, and our team confirms the time for your case when it arrives.`,
      `Ca đơn giao trong ${TURNAROUND.single} giờ, ca full-arch trong ${TURNAROUND.arch} giờ, tính từ khi nhận đủ hồ sơ. Chúng tôi nhận ca 24/7, và đội ngũ xác nhận thời gian cho ca của bạn khi nhận được.`);
  if (has(/revision|revise|chỉnh sửa|sửa lại|sửa đổi/))
    return revOpen(st)
      ? E("Revisions are free until you approve the design. Changes after approval, or to the original prescription, are quoted by scope before we start.",
        "Chỉnh sửa miễn phí cho đến khi bạn duyệt thiết kế. Thay đổi sau khi đã duyệt, hoặc khác với phiếu chỉ định ban đầu, sẽ được báo giá theo mức độ trước khi làm.")
      : E(`Each case includes ${rev} free revision${rev === 1 ? "" : "s"}. More revisions are quoted separately.`,
        `Mỗi ca có ${rev} lần chỉnh sửa miễn phí. Chỉnh sửa thêm sẽ được báo giá riêng.`);
  if (has(/contact|reach|phone|email|whatsapp|human|person|liên hệ|người thật|nhân viên|số điện thoại/))
    return E("You can reach Danny Do on WhatsApp at +84 703 233 263, or by email at d.eightdesigncenter@gmail.com.",
      "Bạn có thể liên hệ Danny Do qua WhatsApp +84 703 233 263, hoặc email d.eightdesigncenter@gmail.com.");
  if (has(/service|dịch vụ|what do you|what .{0,15}design|offer|những gì|bên bạn (làm|thiết kế)/))
    return E("We design implant restorations, All-on-X and bars, surgical guides, crowns and bridges, wax-up and smile design, dentures and partials, splints and trays, aligners and ortho set-ups, and digital models. We deliver production-ready STL files.",
      "Chúng tôi thiết kế phục hình implant, All-on-X và thanh bar, máng phẫu thuật, mão và cầu răng, wax-up và thiết kế nụ cười, hàm giả và hàm khung, máng và khay, khí cụ chỉnh nha và mẫu hàm số. Chúng tôi giao file STL sẵn sàng để sản xuất.");
  if (has(/(want|need|would like|muốn|cần).{0,60}(design|thiết kế|make|làm)|design .{0,40}for me|thiết kế cho/))
    return E("Tell us which service and case you need, and leave your details below. Our team will reply with a quote and the next steps.",
      "Bạn cho biết cần dịch vụ và loại ca nào, rồi để lại thông tin bên dưới. Đội ngũ sẽ trả lời kèm báo giá và các bước tiếp theo.");
  if (/^(hi|hello|hey|xin chào|chào|alo)\b/.test(t))
    return E("Hello! Ask me about our services, how to send a case or how long a case takes.",
      "Xin chào! Bạn có thể hỏi về dịch vụ, cách gửi ca hoặc thời gian thực hiện.");
  return E("I'm not sure about that. Leave your details below and our team will reply to you.",
    "Tôi chưa chắc về câu này. Bạn để lại thông tin bên dưới, đội ngũ sẽ trả lời bạn.");
}

// Counts this question for the address and for the day. Returns "" when it may be answered, else "hour" or "day".
const assistKey = async (ip) => b64urlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode("d8-assist:" + ip)))).slice(0, 16);
async function assistGate(env, ip) {
  if (!env.DB) return "";
  const DB = await bookDb(env), now = Date.now(), day = vnDay(now), who = await assistKey(ip);
  const c = await DB.prepare("SELECT (SELECT COUNT(*) FROM assist_hits WHERE ip = ? AND at > ?) AS h, (SELECT COUNT(*) FROM assist_hits WHERE day = ?) AS d")
    .bind(who, now - 3600000, day).first();
  if (c.h >= ASSIST_PER_HOUR) return "hour";
  if (c.d >= ASSIST_DAILY) return "day";
  await DB.batch([DB.prepare("INSERT INTO assist_hits (at, day, ip) VALUES (?, ?, ?)").bind(now, day, who),
    DB.prepare("DELETE FROM assist_hits WHERE at < ?").bind(now - 2 * DAY_MS)]);
  return "";
}

// One question from the chat box. The whole conversation is sent each time (the last 12 turns, 500 characters each).
async function assistChat(request, env) {
  if (parseInt(request.headers.get("Content-Length") || "0", 10) > 16384) return json({ error: "Your message is too long." }, 413);
  let body;
  try { body = JSON.parse(await request.text()); } catch { return json({ error: "Please write your question and try again." }, 400); }
  const vi = !!body && body.lang === "vi";
  const turns = (Array.isArray(body && body.messages) ? body.messages : []).slice(-ASSIST_TURNS).map((m) => ({
    role: m && m.role === "assistant" ? "assistant" : "user",
    text: String(m && m.text != null ? m.text : "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, ASSIST_CHARS),
  })).filter((m) => m.text);
  const last = turns[turns.length - 1];
  if (!last || last.role !== "user") return json({ error: vi ? "Hãy nhập câu hỏi trước." : "Please write a question first." }, 400);

  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const gate = await assistGate(env, ip).catch(() => "");
  if (gate) {
    const reply = gate === "hour"
      ? (vi ? "Bạn đã hỏi khá nhiều trong giờ qua. Hãy để lại thông tin bên dưới, hoặc nhắn WhatsApp cho Danny Do, chúng tôi sẽ trả lời."
        : "You've asked a lot in the last hour. Please leave your details below or message Danny Do on WhatsApp, and we will reply.")
      : (vi ? "Hôm nay trợ lý đã trả lời rất nhiều câu hỏi. Hãy để lại thông tin bên dưới, đội ngũ sẽ trả lời."
        : "The assistant has answered a lot of questions today. Please leave your details below and our team will reply.");
    return json({ reply, ai: false, lead: true });
  }

  const settings = await loadSettings(env);
  let reply = "", ai = false;
  if (env.AI) {
    try {
      const out = await aiChat(env, [{ role: "system", content: assistSystem(settings) }, ...turns.map((m) => ({ role: m.role, content: m.text }))],
        { maxTokens: 320, vi });
      if (ASSIST_PRICE.test(out)) reply = assistFallback("price", vi, settings);
      else { reply = out.slice(0, 1200); ai = true; }
    } catch (err) { console.error("assist", err && err.message); }
  }
  if (!reply) reply = assistFallback(last.text, vi, settings);
  return json({ reply, ai, lead: ASSIST_LEAD.test(last.text) });
}

// The details form: stored in the inbox like a contact message, through the same checks, with the chat so far attached.
async function assistLead(request, env) {
  if (parseInt(request.headers.get("Content-Length") || "0", 10) > 16384) return json({ error: "Your message is too long." }, 413);
  let body;
  try { body = JSON.parse(await request.text()); } catch { return json({ error: "Please check the form and try again." }, 400); }
  if (!body || typeof body !== "object") return json({ error: "Please check the form and try again." }, 400);
  const clean = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
  const vi = body.lang === "vi";
  const chat = (Array.isArray(body.transcript) ? body.transcript : []).slice(-8).map((m) => {
    const text = clean(m && m.text, ASSIST_CHARS);
    return text ? (m && m.role === "assistant" ? "D.EIGHT: " : "Visitor: ") + text : "";
  }).filter(Boolean);
  const phone = clean(body.phone, 40), typed = clean(body.message, 3000);
  const parts = [];
  if (phone) parts.push((vi ? "WhatsApp / điện thoại: " : "WhatsApp / phone: ") + phone);
  if (typed) parts.push(typed);
  if (chat.length) parts.push((vi ? "Trao đổi với trợ lý:" : "Chat with the assistant:") + "\n" + chat.join("\n"));
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const h of ["CF-Connecting-IP", "CF-IPCountry"]) if (request.headers.get(h)) headers.set(h, request.headers.get(h));
  const contact = { lang: vi ? "vi" : "en", name: body.name, email: body.email, practice: body.practice, service: body.service,
    message: parts.join("\n\n"), website: body.website, token: body.token, turnstile: body.turnstile };
  return submitContact(new Request(request.url, { method: "POST", headers, body: JSON.stringify(contact) }), env, "chat");
}

/* --------------------------------------------------------- Doctor views */

// Preview image for a 3D link (shown by Messenger, Zalo, WhatsApp…): the snapshot made when the link was created,
// otherwise the D.EIGHT default picture (/brand/og-3d.jpg, the owner's picture since 2026-10-31; WhatsApp shows
// no picture over ~300 KB, keep it small). Links that stored a copy of the old default picture get the new one.
const OLD_OG = { bytes: 63868, sha: "8721be5e1bdad4c7b199ebfcc56825d923f9333d3f60831de63148f081c4ea52" };
async function ogImage(request, env, id) {
  if (ID_RE.test(id) && env.CASES) {
    const v = await env.CASES.get("og:" + id, { type: "arrayBuffer" });
    const old = v && v.byteLength === OLD_OG.bytes && hexOf(await crypto.subtle.digest("SHA-256", v)) === OLD_OG.sha;
    if (v && !old) return new Response(v, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" } });
  }
  const u = new URL(request.url);
  u.pathname = "/brand/og-3d.jpg"; u.search = "";
  const res = await env.ASSETS.fetch(new Request(u.toString(), { headers: request.headers }));
  return withHeaders(res, { "Cache-Control": "public, max-age=3600" });
}
async function putOgImage(request, env, id, who) {
  if (!ID_RE.test(id)) return json({ error: "Mã link không hợp lệ." }, 400);
  if (!(await linkOwnerOk(env, id, who))) return json({ error: "Bạn chỉ sửa được link do mình tạo." }, 403);
  const len = parseInt(request.headers.get("Content-Length") || "0", 10);
  if (len > 900 * 1024) return json({ error: "Ảnh xem trước quá lớn." }, 413);
  const body = await request.arrayBuffer();
  const u = new Uint8Array(body, 0, Math.min(3, body.byteLength));
  if (body.byteLength < 500 || body.byteLength > 900 * 1024 || !(u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff)) return json({ error: "Ảnh xem trước phải là JPEG dưới 900 KB." }, 400);
  const meta = await env.CASES.get("meta:" + id, "json"); // a link made a moment ago may not be readable yet: keep the image 31 days then
  if (meta && meta.e <= Date.now()) return json({ error: "Link đã hết hạn." }, 410);
  await env.CASES.put("og:" + id, body, { expiration: Math.floor((meta ? meta.e : Date.now() + 31 * DAY_MS) / 1000) });
  return json({ ok: true });
}

async function viewerPage(env, id, url) {
  if (!ID_RE.test(id) || !env.CASES) return unavailablePage();
  const meta = await env.CASES.get("meta:" + id, "json");
  if (!meta || meta.e <= Date.now()) return unavailablePage();

  const label = meta.t ? escapeHtml(meta.t) : meta.l ? escapeHtml(meta.l) : "3D design preview";
  const heading = meta.t || meta.l ? label : "Ready for your review";
  const desc = escapeHtml(meta.d || "Open the link to view and rotate the 3D design in your browser. No software needed.");
  // the version in the picture's address makes chat apps that keep pictures by address fetch a changed one
  const pageUrl = escapeHtml(url.origin + "/v/" + id), img = escapeHtml(url.origin + "/og/" + id + ".jpg?v=" + ASSET_VERSION);
  const until = new Date(meta.e).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const raw = `/raw/${id}`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#FCFDF6">
<title>${label} | D.EIGHT DESIGN CENTER</title>
<meta name="description" content="${desc}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="D.EIGHT DESIGN CENTER">
<meta property="og:title" content="${label}">
<meta property="og:description" content="${desc}">
<meta property="og:url" content="${pageUrl}">
<meta property="og:image" content="${img}">
<meta property="og:image:secure_url" content="${img}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="3D design view · D.EIGHT DESIGN CENTER">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${label}">
<meta name="twitter:description" content="${desc}">
<meta name="twitter:image" content="${img}">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon-180.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@500;600;700&display=swap" rel="stylesheet">
<style>
  :root { --navy:#05316E; --navy-600:#315686; --steel:#8FACCB; --steel-100:#EBF0EF; --cream:#FCFDF6; --ink:#0B1B33; --line:#E3E7E6;
          --display:"Be Vietnam Pro",system-ui,sans-serif; --bar:64px; }
  * { box-sizing:border-box; }
  html, body { margin:0; height:100%; background:var(--navy); }
  body { display:flex; flex-direction:column; height:100vh; height:100dvh; overflow:hidden; color:var(--ink);
         font-family:"Be Vietnam Pro", system-ui, -apple-system, "Segoe UI", sans-serif; -webkit-font-smoothing:antialiased; }
  img, svg { display:block; }
  header { flex:0 0 var(--bar); display:flex; align-items:center; gap:20px; background:var(--cream); border-bottom:1px solid var(--line);
           padding:0 max(24px, env(safe-area-inset-right)) 0 max(24px, env(safe-area-inset-left)); }
  .logo { flex:0 0 auto; display:flex; align-items:center; border-radius:4px; }
  .logo .full { height:34px; width:auto; }
  .logo .sym { display:none; height:28px; width:auto; }
  .case { flex:1; min-width:0; padding-left:20px; border-left:1px solid var(--line); }
  .eyebrow { display:block; font-family:var(--display); font-weight:600; font-size:10px; line-height:1.3; letter-spacing:.16em;
             text-transform:uppercase; color:var(--navy-600); white-space:nowrap; }
  .case h1 { margin:2px 0 0; font-size:15px; line-height:1.3; font-weight:600; color:var(--navy);
             overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .case .sub { margin:1px 0 0; font-size:12px; line-height:1.3; color:var(--navy-600); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .until { flex:0 0 auto; text-align:right; }
  .until b { display:block; margin-top:2px; font-size:14px; font-weight:500; color:var(--navy); white-space:nowrap; }
  .full-btn { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; gap:8px; height:38px; padding:0 18px;
              border:1.5px solid var(--navy); border-radius:999px; color:var(--navy); text-decoration:none; background:transparent;
              font-family:var(--display); font-weight:600; font-size:10.5px; letter-spacing:.14em; text-transform:uppercase; white-space:nowrap;
              transition:background .15s; }
  .full-btn:hover { background:var(--steel-100); }
  .full-btn:focus-visible, .logo:focus-visible { outline:2px solid var(--navy); outline-offset:3px; }
  .stage { position:relative; flex:1 1 auto; min-height:0; background:var(--navy); }
  .stage iframe { position:absolute; inset:0; width:100%; height:100%; border:0; background:transparent; }
  .loader { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:18px;
            color:var(--steel); text-align:center; padding:24px; }
  .loader img { width:64px; height:auto; animation:breathe 1.8s ease-in-out infinite; }
  .loader span { font-family:var(--display); font-weight:600; font-size:11px; letter-spacing:.16em; text-transform:uppercase; }
  @keyframes breathe { 50% { opacity:.45; transform:scale(.94); } }
  .ready .stage { background:#473A6D; }
  .ready .loader { display:none; }
  .stage:fullscreen { background:#473A6D; }
  @media (max-width: 820px) { .until { display:none; } }
  @media (max-width: 640px) {
    :root { --bar:56px; }
    header { gap:14px; padding:0 max(16px, env(safe-area-inset-right)) 0 max(16px, env(safe-area-inset-left)); }
    .logo .full { display:none; }
    .logo .sym { display:block; }
    .case { padding-left:14px; }
    .case h1 { font-size:14px; }
    .full-btn { width:38px; padding:0; }
    .full-btn .t { display:none; }
  }
  @media (prefers-reduced-motion: reduce) { .loader img { animation:none; } }
</style>
</head>
<body>
<header>
  <a class="logo" href="/" target="_blank" rel="noopener" aria-label="D.EIGHT DESIGN CENTER">
    <img class="full" src="/brand/logo-horizontal.svg" alt="D.EIGHT DESIGN CENTER" width="120" height="34">
    <img class="sym" src="/brand/symbol.svg" alt="" width="31" height="28">
  </a>
  <div class="case"><span class="eyebrow">3D design preview</span><h1>${heading}</h1>${meta.d ? `<p class="sub">${desc}</p>` : ""}</div>
  <div class="until"><span class="eyebrow">Available until</span><b>${until}</b></div>
  <a class="full-btn" id="fs" href="${raw}" title="Open the 3D view full screen">
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M1 5V1h4M9 1h4v4M13 9v4H9M5 13H1V9"/></svg>
    <span class="t">Full screen</span>
  </a>
</header>
<main class="stage" id="stage">
  <div class="loader" aria-hidden="true">
    <img src="/brand/symbol-reversed.svg" alt="" width="64" height="58">
    <span>Loading 3D design</span>
  </div>
  <iframe src="${raw}" title="3D design: ${label}" allow="fullscreen" onload="document.body.classList.add('ready')"></iframe>
</main>
<script>
  // Full screen inside this page where the browser allows it (desktop, Android); otherwise the link opens the 3D view alone.
  document.getElementById("fs").addEventListener("click", function (e) {
    var s = document.getElementById("stage");
    if (s.requestFullscreen && document.fullscreenEnabled) { e.preventDefault(); s.requestFullscreen().catch(function () { location.href = "${raw}"; }); }
  });
</script>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      ...LINK_HEADERS,
    },
  });
}

async function rawFile(env, id) {
  if (!ID_RE.test(id) || !env.CASES) return unavailablePage();
  const { value, metadata } = await env.CASES.getWithMetadata("case:" + id, { type: "stream" });
  if (!value || !metadata || metadata.e <= Date.now()) {
    if (value && value.cancel) value.cancel();
    return unavailablePage();
  }

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "private, max-age=600",
    // Run the exocad file in an isolated (opaque) origin so it cannot touch /admin or the API.
    "Content-Security-Policy": "sandbox allow-scripts allow-downloads allow-popups allow-modals; frame-ancestors 'self'",
    ...LINK_HEADERS,
  });
  if (metadata.z) headers.set("Content-Encoding", "gzip");

  return new Response(value, { headers, encodeBody: metadata.z ? "manual" : "automatic" });
}

function unavailablePage() {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Link not available | D.EIGHT DESIGN CENTER</title>
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon-180.png">
<meta name="theme-color" content="#05316E">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;500;600;700&family=Noto+Serif+Display:wdth,wght@75..85,300..400&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/brand.css?v=${ASSET_VERSION}">
<style>
  :root { --wrap: 680px; }
  .notice { margin-top: 64px; padding: 40px; }
  .notice h1 { margin-top: 22px; font-size: clamp(18px, 3vw, 22px); line-height: 1.4; }
  .notice .serif { margin: 10px 0 22px; font-size: clamp(26px, 4.4vw, 34px); line-height: 1.15; color: var(--steel); }
  .notice p { margin: 0 0 12px; font-size: 16px; line-height: 1.65; }
  .notice .btns { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 28px; }
  @media (max-width: 640px) { .notice { margin-top: 32px; padding: 26px 22px; } }
</style>
</head>
<body>
<header class="d8-header">
  <div class="wrap d8-header-in">
    <a class="d8-logo" href="/" aria-label="D.EIGHT DESIGN CENTER">
      <img class="full" src="/brand/logo-horizontal.svg" alt="D.EIGHT DESIGN CENTER" width="127" height="36">
      <img class="sym" src="/brand/symbol.svg" alt="" width="33" height="30">
    </a>
  </div>
</header>
<main>
  <div class="wrap">
    <section class="card notice">
      <span class="chip">Link unavailable</span>
      <h1 class="h-caps">This preview link is no longer available</h1>
      <p class="serif">A fresh link is one message away</p>
      <p>Design previews stay online for a limited time, and this one has expired or been removed.</p>
      <p>To see the design again, ask D.EIGHT DESIGN CENTER for a new link.</p>
      <div class="btns">
        <a class="btn btn-primary" href="/">Visit our website</a>
        <a class="btn" href="mailto:d.eightdesigncenter@gmail.com">Email us</a>
      </div>
    </section>
  </div>
</main>
<footer class="d8-footer">
  <div class="wrap d8-footer-in">
    <img class="logo-rev" src="/brand/logo-horizontal-reversed.svg" alt="D.EIGHT DESIGN CENTER" width="106" height="30">
    <div class="d8-footer-meta">
      <a class="caps" href="/">d8designcenter.com</a>
      <span class="caps">© 2026 D.EIGHT DESIGN CENTER</span>
    </div>
  </div>
</footer>
</body>
</html>`;
  return new Response(html, {
    status: 404,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...LINK_HEADERS },
  });
}

/* -------------------------------------------------------------- helpers */

function newId() {
  const out = [];
  const n = ID_ALPHABET.length; // 56
  const limit = 256 - (256 % n); // rejection sampling keeps it uniform
  while (out.length < 12) {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    for (const b of bytes) {
      if (b < limit && out.length < 12) out.push(ID_ALPHABET[b % n]);
    }
  }
  return out.join("");
}

function cleanLabel(s) {
  return String(s).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...PRIVATE_HEADERS, ...extra },
  });
}

function withHeaders(res, extra) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(extra)) r.headers.set(k, v);
  return r;
}

function mb(bytes) {
  return (bytes / 1048576).toFixed(1) + " MB";
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
