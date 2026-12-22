# D.EIGHT DESIGN CENTER site — notes for working on this repo

Cloudflare Pages project `d8-3d` (advanced mode: `public/_worker.js`, KV binding `CASES`, D1 binding `DB` = `d8-db`
for the order book; optional `AI`, `FILES` R2). Push to `main` deploys to https://d8-3d.pages.dev in 1–2 minutes. README.md (Vietnamese)
describes features and setup.

## Rule: test everything before every push
The owner wants the site to run without errors or jank, and every new feature checked for conflicts with the old ones.

1. Run `dev/tests/run.sh` (starts the local emulator with AI mocks, then without them). Every suite must pass.
2. New feature → add checks to the matching suite (API: `*.test.mjs`; browser: `*_ui.py`), including permission
   checks for the workspace roles and what customers must NOT see (price, staff, internal notes, design files).
3. Look at the screenshots it writes (light and dark, desktop and phone) for layout problems.
4. Keep `dev/tests/perf.py` green: no layout shift (CLS 0) and screens ready fast on a throttled phone.
5. Bump `?v=` in the HTML pages and `ASSET_VERSION` in `_worker.js` when CSS/JS changes.

## Layout of the code
- `public/shell.js`: shared header/footer, EN/VI dictionary, theme (light/dark), sign-in state, `D8.can(perm)`,
  uploads, live updates of a case (`D8.liveCase`), motion helpers (`D8.busy`, `D8.done`, `D8.skel`, `D8.animIn`).
- `public/portal.*`: customer portal. `public/admin.*`: staff workspace (sidebar, dashboard, orders, portal cases,
  customers, product codes & prices, reports, Excel import, staff & permissions, settings, 3D links, contact messages). `public/stl.html`: HTML → STL tool.
- `public/orders.js` (order list/form/page, order chat), `public/books.js` (customers, product codes & prices, reports,
  import, settings), `public/tech.js` (KTV pages `#team`, `#team/<email>`, `#me` "Công của tôi", monthly pay slips),
  `public/snap.js` (3D link preview snapshot; default picture `brand/og-3d.jpg` = the owner's Before/After picture from
  `site/fullco.png`, 1200×630, owner's choice 2026-10-31; every preview JPEG stays under 290 KB because WhatsApp shows no picture
  over ~300 KB; `ogImage` serves the new default to links that stored a copy of the old one; the picture is read from the WebGL canvas the
  frame made, never "the biggest canvas" (zoomed out, exocad's see-through overlay is bigger and was taken: an empty picture,
  2026-11-26), the frame reports devicePixelRatio ≥ 1, and a background-only picture is taken again (`D8.snap.take`), never saved), `public/xlsx.js` (Excel read/write in the browser; a cell `{v, t}` has its own format),
  `public/viewer3d.js` (own WebGL viewer for STL / PLY / OBJ: order page "Xem trước 3D" from chat files, case design files, any `[data-v3d]` button).
  One mode only (owner's rule 2026-11-01, no "Từng file / Xem cùng lúc" switch): each chip turns its file on or off, up to 4 files in
  one scene, in their own coordinates (upper, lower and bite scans line up), a colour per STL, "Mờ" (see-through), one file loaded at
  a time. `gallery(host, files, {all, pick, go, onChange})` returns `{sel(), toggle(url)}`; it is called again on page redraws: the same
  files must leave the view alone, a new file only adds a chip, a redrawn host with the same id takes over the old view; `close(host)` frees it.
  Team chat (owner's request 2026-11-01): a 3D file shows as a picture (`D8.view3d.thumb`, 320×240 JPEG on the viewer's navy, ≤ 64 KB).
  The sender's browser draws it from the File it has and POSTs it to `/api/orders/<id>/files/<fid>/thumb` (first one stays; D1
  `order_files.thumb`, schema v9; the chat list only carries `th: 1`). Others GET it; files from before (no picture) are drawn when on
  screen, one at a time, up to 40 MB, then saved. A picture turns its file on/off in the message's own view, which opens only when asked
  ("Xem n file cùng lúc" / "Đóng khung 3D"). The chat list is drawn again only when new messages come in (no flicker every 15 s).
  Tests: `orders_ui.py` (multi view, broken file, pictures, view kept when a message comes in), `presign.test.mjs` (picture API).
- `public/about.html` + `site/about.js` + `site/about-dict.js` ("Giới thiệu", `dev/tests/about_ui.py`): layout modelled on
  luminadental.com.au (centred heads, picture/text chequerboard, card rows, closing call to action). Featured full-mouth case,
  17 CAD screenshots with a filter, 3 screen recordings (MP4 + WebM, `preload="none"`, play only while on screen, never by
  themselves with reduced motion; no pause / play button — owner's rule 2026-10-26: they keep running, a clip paused any other
  way starts again, and only with reduced motion the browser's own controls appear), 6 more cases, one image viewer (`<dialog>`). Media in `public/site/about/` with neutral
  names. The owner has the doctors' and patients' consent for these cases; still never put patient or client-lab names,
  faces (exocad HTML "2D Images") or prices on the page — the test checks. Header "About" links here; the homepage About
  section is a short teaser that links to it. Order: case → recordings → CAD screens → more cases. No finished-product
  photos anywhere (owner's rule 2026-10-26: D.EIGHT only designs, it does not make the final product; the tests check).
- Type (owner's choice 2026-10-25): one family, Be Vietnam Pro (300–700). `--f-display` = Be Vietnam Pro; page headings
  (home, About, legal / portal bands) are bold, sentence case, slightly negative tracking; small labels, buttons, eyebrows
  stay in spaced caps. Lexend Exa is gone. Noto Serif Display stays only for the serif accent lines (slogans, English in VI).
- Homepage hero slide 1 (owner's picture, 2026-10-29): `site/hero-arch.webp` (1448×740) + `hero-arch-760.webp`, cut from the
  owner's image below its baked-in logo (the header already carries the logo); preloaded with `imagesrcset`, `fetchpriority=high`.
  `.slide-art.hero1` runs wider than the screen on tablet (112vw) and phone (132vw) so the arch fills the width (stage has
  overflow hidden). `hero-full-mouth.webp` stays: `snap.js` uses it as the 3D-link snapshot fallback.
- Homepage, Lumina-style: "Why D.EIGHT" is a 4×2 picture/text chequerboard of real CAD screens (2 columns on tablet,
  stacked on phone); a full-width strip of the 3 screen recordings (`#recordings`, same play-on-screen and no-button rules, logic in
  `site/home.js`; captions are `pointer-events: none`) links to `/about#screens` and `/about#clips`.
- Public promise (owner's rules 2026-11-11, after the market review): **single cases in 6–8 hours, full-arch in 8–12 hours, counted
  from a complete case, cases received 24/7; revisions free until the customer approves** (after approval, or a change to the
  original prescription: quoted by scope). The figures are written in `index.html` + `site/home-dict.js`, `terms.html`, the assistant
  (`TURNAROUND` in `_worker.js`) and the clock card (`HOURS` in `site/home.js`): change them in all four. Never put "24 hours" or a
  count of revisions back without the owner saying so; `revisions.test.mjs` and `site_ui.py` check the wording.
- Free revisions: Settings `revOpen` (default true = until approval) or the usual number `freeRevisions` (0–20), both staff.manage and
  public in `/api/config`. Pages carry the "until you approve" wording in `<!--rev:open-->…<!--/rev:open-->` and the fixed-number
  wording inside a comment `<!--rev:count … /rev:count-->`; `publicPage` keeps the one that matches and writes the number into
  `.rev-n` (so no `--` inside those blocks). Per case `job.revFree` / `job.revUsed` via `POST /api/jobs/<id>/revisions` (billing.edit
  only); review → in_design adds one used. `jobView` sends `rev: {free, used, custom, open}` (raw fields stay internal); the portal
  says "free until you approve" when `open`. Tests: `dev/tests/revisions.test.mjs` (also with `R2=1`), `domain_ui.py` (Settings cards).
- Homepage (2026-11-12): under the hero a turnaround band `#turnaround` with a clock card: "if you send a complete case now", the
  ready-by window for a single case and a full-arch case on the visitor's own clock and time zone (redrawn every 30 s and on
  `d8:lang`; without script it shows the hours; two text lines are reserved so nothing moves). Trial section: second offer
  `.offer2`, a new implant clinic pays its first full-arch case only after approving the 3D design (decided 2026-11-11, one case
  per clinic, handled by hand). `#proof` (cases designed + up to 3 customer quotes) is filled from Settings `proofCases` / `quotes`
  (staff.manage, in `/api/config`), shown as text only and hidden while empty: never write a quote or a number yourself.
  Not on the site yet, waiting for the owner: public starting prices, real quotes and case counts, three anonymised 3D samples.
- Case files: in R2 (`FILES`) they are kept with the case (`exp: 0`, shown "lưu cùng ca"); in KV they expire after 60 days.
  Files in an order's team chat go the same way: `POST /api/orders/<id>/files/presign` signs the parts (keys `ofp:<id>:<fid>:<n>`),
  the browser PUTs them to R2, then `POST /api/orders/<id>/files` attaches them. Tests: `presign.test.mjs` (both modes).
  privacy / terms carry both texts in `<!--store:r2-->` / `<!--store:kv-->` blocks; `publicPage` keeps the one that matches.
  Settings › Lưu trữ file ca › "Chép file cũ từ KV sang R2" (`POST /api/settings/files`, staff.manage, `copyKvFiles`): copies
  each part to R2 under the same key and sets the file record to `st: "r2"`, `exp: 0`; a file whose parts KV already dropped
  becomes `st: "kv-lost"` (not tried again). A call does ~36 subrequests' worth (Workers free limit 50); the page repeats it.
  Tests: `dev/tests/filecopy.test.mjs` + `filecopy_ui.py` (run.sh, R2 block; `/__test/exec` writes one row in the emulator only).
  Never add an R2 lifecycle rule for `jf:`.
- People on the site: Danny Do = client contact (WhatsApp, email, contact form); Nhut Hoa = design technician (About › team).
  Exception (owner's request 2026-11-25): the portal order page's "Questions?" card goes to the owner's own WhatsApp
  (`ORDER_WA` in `portal.js`, labelled "WhatsApp · D.EIGHT"); every other WhatsApp link stays `D8.waLink` (Danny Do).
- Customer traits "Đặc tính khách" (owner's rule 2026-11-01): a card of its own on the customer record (`#cust/<id>`), D1
  `customer_traits` (schema v8), `/api/customers/<id>/traits[/<tid>]` (read: customers.view, change: customers.edit, ≤ 60 per
  customer, deleted with the customer). Never copied into an order or a case, never shown to the customer. Tests: `traits.test.mjs`,
  `traits_ui.py`.
- Files sent to the customer (owner's rule 2026-11-25): `order_files.final` / `final_at` / `final_by` and `customers.pay_first`
  (schema v10). The KTV of the order, or `cases.deliver` (`canSendFiles`; never QC alone), sends a team-chat file
  (`POST /api/orders/<id>/files/<fid>/send {on}`, two clicks in the chat) or uploads with `final: true` from the order page's
  "File gửi khách" card; "Thu hồi" takes it back. It shows in the portal at once (no QC wait). Every account in
  `customer_logins` of that customer sees all its orders: `/api/my/orders` (list; an order from a portal case is left out
  only for the account that sent that case), `/api/my/orders/<id>` (status, details, sent files; no chat, staff, price),
  `/files/<fid>` (download, 402 while locked) and `/files/<fid>/thumb`. "Pay first" on the customer record (customers.edit
  or billing.edit): every order locks while total − paid > 0 in the order book (charge orders, `filesLocked`); the customer is asked
  to message us, no amount is shown. A portal case shows its order's sent files (`jobView` `sent`, `sentLocked`), and sending one marks
  the case updated by D.EIGHT. Order page `portal` = {accounts, canSend, payFirst/locked only for money viewers}.
  Portal page `#/order/<id>`; the 3D viewer is loaded there only when asked and speaks EN/VI (`L()` in `viewer3d.js`,
  the workspace stays Vietnamese). Tests: `sent.test.mjs` (also R2), `sent_ui.py` (light and dark).
- Notes for the customer (owner's request 2026-12-22): the KTV writes what the customer should know in a box of its own ("Note cho
  khách", `D8.custNotes` in `orders.js`, on the order page and the case page); the customer reads it on that case ("Case notes"), signed
  D.EIGHT, never a KTV name. D1 `order_notes` (schema v12): `kind` ask = "Cần trao đổi" (chip in the list, bell, open until `done`) or
  info; `vi` + `en` (the KTV checks the English copy from `/notes/translate` before sending). `/api/orders/<id>/notes[/<nid>]`:
  written by the KTV of the order, `cases.deliver` or `cases.chat` (`canNote`), not QC; a KTV changes only their own notes and
  `contactIn` refuses a phone, email, link or chat app in them (and the KTV's own full name). Each change leaves a line in the team chat. Customer side: `updates`
  on `/api/my/orders/<id>` and on the case; `asks` / `notesAt` in both lists. Tests: `notes.test.mjs`, `notes_ui.py`.
- Customer ↔ KTV workflow (owner's request 2026-12-22; "khoảng cách tuyệt đối", no chat box between them). Tests: `flow.test.mjs`,
  `flow_ui.py` (run.sh block `R2=1 AUTO=1`), `privacy`, `live`, `notes`.
  - No messages between customer and team: `/api/jobs/<id>/messages`, `/typing`, `/suggest` answer 410, old messages are read only.
    The customer writes only by answering a note (`/notes/<nid>/reply`), `/changes`, `/approve` or adding files; the same four exist for
    hand-entered orders under `/api/my/orders/<id>` (`myOrderWrite`). `clientReply` / `clientDecide` write them (`order_notes.side`, `reply_to`).
  - Routing: `routeJob` runs when the customer's files are attached (a case with only a link is never routed). `pickDesigner`: active KTVs who take
    that service (`settings.routing[email] = {off, max, services}`), least open work, then the longest without a new case. Settings
    `autoAssign` (default ON on the site; the emulator seeds it OFF unless `AUTO=1`), `noteReview` (default off: a KTV note goes out at once).
  - Masking: `seesCust(who)` (customers.view, cases.customer or orders.edit) decides who sees the customer. For a KTV / QC `mask()` with
    `jobTerms` / `custTerms` hides name, clinic, doctor, email, phone and links in instructions, file names, answers, the AI summary and
    search; they get the customer code and patient. Any new text field of a customer that a KTV can read must go through `mask`.
    `order_notes.name` keeps the replying account for the owner and is blanked for the KTV. Names inside a 3D / ZIP file cannot be hidden.
  - Steps the customer sees: `custStep` / `MY_ORDER_STATUS` (qc and ready → "quality", revise → "changes"), times from `order_log`
    (schema v13, `logSt`). The quality step is left out when the case never went through QC.
  - Hand-over: `jobOut` = the KTV of the case may put up the 3D design and send final files. Approved + a final file = delivered by itself
    (`autoDeliver`). `canAddInput`: staff put the customer's files (email, Drive) into the case, `kind: "input"`.
- Storage (decided 2026-12-22: R2, not Google Drive — a Drive link shows the customer's Google account to the KTV and needs its own
  sharing rights). With R2: 45 parts of 20 MB per file, 1 GB per case (`maxParts`, `caseMax`), 300 MB with KV; the pages take the figure from
  `/api/config` `fileMB`, never write it in the HTML. `settings.cleanDays` (0 = off, the default; ≥ 14): `cleanFiles` removes scans and
  working files of cases delivered that long ago, at most once a day (first dashboard load, `dailyClean`) or by the button; final files, notes,
  history stay, a family with an open redo / next stage is left alone, a removed file stays in the list as `st: "gone"`.
  privacy / terms switch their text with `<!--clean:on-->` / `<!--clean:off-->`.
- Money on the customer's side (owner's rule 2026-12-22): no payment on the site (PayPal / Stripe code, `onlinePay`, "show prices" are
  gone; never bring them back without the owner). The customer sees only the cost the OWNER TYPES per order: card "Chi phí khách xem"
  (`D8.custCost`, `POST /api/orders/<id>/cost {fee, paid, note}`, billing.edit), columns `orders.fee` (NULL = not filled in, nothing
  shows), `fee_paid`, `fee_note`. It shows on the case (`cost`), as totals on the list (`costs`) and in the summary table `#/costs`
  (`/api/my/orders/costs`). Never worked out from the order book (its total is only a "Lấy theo sổ đơn" shortcut); cleared when the
  order's currency changes. Tests: `costs.test.mjs`, `pay.test.mjs`, `notes_ui.py`.
- Price walls (owner's rule 2026-11-25): a KTV or QC never sees what a customer pays (own prices, list / MID / MIN, totals,
  payments, balances, the typed cost); a customer never sees what a KTV is paid, list or level prices, or the order book's own
  amounts. A KTV sees only their own pay. `dev/tests/prices.test.mjs` gives every price a number found nowhere else and reads ~38
  workspace pages as the KTV, the QC and another KTV, and the portal pages as the customer: keep it green and add new pages to its list.
- Link panel (owner's request 2026-12-17): `D8.linkPanel(root, prefix)` in `admin.js` draws the link, QR, case-total box, EN / VI
  message with copy, and the preview picture with its angle; ids are prefix + name ("" on the 3D links page, so its ids stay
  `msgEn`, `snapTake`…; "o-" on the order page). The order page's "Link xem 3D" card has "Tin nhắn & ảnh" per link (details from
  `GET /api/orders/<id>/previews`, links.manage or cases.deliver) and `D8.linkMaker` hands a new link + its file to the panel.
  A link made before has no file here: "Chọn file HTML exocad" opens the same file on this computer to pick the angle again.
  Tests: `orders_ui.py` (3D links page and order page, KTV without price, phone).
- 3D link message to the doctor (owner's request 2026-11-26): for staff with billing.view a "Tổng chi phí case" box above the
  EN / VI messages adds "Total for this case: US$…" (VI "Tổng chi phí ca này: …"; 0 = "no charge"; empty = no line). The amount
  comes from the link's order (`orderId`), else from orders whose patient or reference matches the case name (MichaelRomero =
  Michael Romero; several → a choice), else typed by hand; it is the order total at the customer's price, surcharge included.
  A KTV never gets the box or the line. Tests: `orders_ui.py` (3D link section).
- "View as customer" (owner's request 2026-11-25, to try the portal before showing a customer): customer record button
  "Xem như khách" (top of the record, next to "+ Đơn mới") opens `/portal?as=<customer id>`. Only staff with customers.view + billing.view (never a KTV or QC: prices).
  `/api/my/preview/<cid>[/orders…|/jobs[/<case>]]` (`previewAs`, GET only) gives exactly what that record's accounts see
  (`myOrders(…, pv)`: all accounts at once; portal cases of any of them), files and pictures through the preview. The portal
  in preview shows a yellow bar, greets the customer, and is read only: no new case or profile, buttons shown switched off,
  no live poll, approval, upload, answer or change request. Never link a staff account to a customer
  record to try the portal (linking moves that account's portal orders to the customer). Tests: `prices.test.mjs`, `sent_ui.py`.
- Customer codes (owner's rule): `DR` (doctor / clinic) or `LAB` + year + running number shared by both (DR202601, LAB202602), given by
  the server; the prefix follows the kind. Price levels: list price (MAX) = prices.customer_id 0, MID = -2, MIN = -3; `customers.tier`
  ('' / mid / min, schema v3). Lookup: customer's own price → their level → list price. `/api/pricelist` imports the owner's Excel layout
  (No. · SERVICE · DESCRIPTION · UNIT · UNIT PRICE, group heading rows) into one list (list / mid / min / customer / tech); new services get
  codes from group prefix + number (CB07). Never commit the owner's real price files; tests build made-up ones.
- Notifications: `D8.notify.set(source, items)` feeds the header bell (workspace and portal). Portal cases are counted from the list
  the page already loaded (KV list calls are limited to 1,000/day on the free plan); orders come from `/api/todo` (D1).
- `/api/tech` (team: staff.manage / techpay.manage / reports.view) and `/api/tech/<email>` (also the KTV themself with
  cases.design); pay fields only with techpay.manage, or techpay.own for one's own page (on in the default designer role).
- Order book (D1, schema auto-created and migrated: `SCHEMA_V1`, `SCHEMA_V2`): codes `yymmddxx` (26102101 = stage 1),
  next stage `C2`, `C3`…, redo `R1`, `R2`…, redo then next stage `R1C2` (owner's rules; old `26/10/21/01` is normalised). Free-plan D1
  limits: ≤50 queries per request, ≤100 bound params per query — bulk writes go through `json_each(?)`. The local D1
  mock (`dev/server.mjs`, node:sqlite) counts queries; `NO_DB=1` runs without it. `orderOut` strips money unless
  `billing.view`, tech cost unless `techpay.*`; KTVs never see prices.
- A D1 binding under another name than `DB` is picked up too (`withDb`, found by the methods on its prototype chain — never
  by reading properties, because service bindings like `ASSETS` answer any property as an RPC stub); `/api/book/status`
  lists the bindings (staff.manage only). Local: `DB_AS=name` binds the mock that way; the mock `ASSETS` behaves like an RPC stub.
- Security review before taking customers through the site (2026-12-12): a staff manager who is not an owner (`notMine`) can
  only grant permissions they hold, and cannot change or remove an account that has more (so nobody without billing.view
  hands out prices; staff.manage alone no longer means "can become admin"). Sign-in cookies and the contact token are signed
  with `SESSION_SECRET` (≥ 32 characters) when set, else with a key from `UPLOAD_PASSWORD` (keep it long and random: it is
  the admin password and, without SESSION_SECRET, the signing key). Every page carries `X-Frame-Options: SAMEORIGIN` and
  HSTS. Tests: `prices.test.mjs` (second customer on MID with its own imported list, a "lead" role with every non-money
  permission reading ~35 pages and writing orders, the escalation guard, customer-to-customer isolation, frame header) and
  `xss_ui.py` (markup typed by a customer / visitor in every field stays text on every workspace and portal page).
- KTV privacy (owner's rule, `dev/tests/privacy.test.mjs` with two KTVs): a KTV sees only what is assigned to them; `/api/staff/team`
  leaves out the other KTVs for a KTV who does not run the team; 3D links carry their maker (`u`) and are listed / deleted
  only by them unless `links.all`; `/api/settings` needs staff.manage or billing.edit.
- Settings KV `cfg:settings`: `autoTrial` is OFF by default (owner's choice); `spamWords` / `blockEmails` are the owner's
  own block lists (newline-joined, lower case).
- "Request" form on every public page (owner's request 2026-12-05): header button `.sh-req` (phone: `.sh-req-d` in the menu),
  footer link and any `[data-request="price|quote|trial|other"]` open one `<dialog id="rqDlg">` built by `shell.js` (not in the
  workspace); `?request=<type>` or `#request` opens it on load. It POSTs `/api/contact` with `kind: "request"`, `service` from
  `REQ_TYPES` (English), `page`, optional `phone`: same token / honeypot / Turnstile / filters / caps; details optional for a price
  list or a trial. Stored with `kind`, `page`, `phone`, the message led by "[Yêu cầu: <VI type> · gửi từ <page>]"; the inbox shows
  a "Yêu cầu" chip and a WhatsApp button. Tests: `request_ui.py` (light, dark, TS), `contact.test.mjs` (request part).
- Contact form anti-spam (`submitContact`, `dev/tests/contact.test.mjs` + `contact_ui.py`, also run with `TS=1`): honeypot `website`,
  signed time token from `/api/contact/token` (HMAC with the session key, ≥3 s, ≤24 h; the page fetches it on first focus and waits),
  optional Cloudflare Turnstile (`TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET`; `TURNSTILE_API` points at the mock locally), link / keyword /
  disposable-email filters, `CONTACT_PER_IP` per address per day (KV `msgip:`) and `MSG_DAILY_CAP`. Bots get a quiet ok; filtered people
  get a 400 with our email. Blocked messages go to D1 `spam_log` (schema v4, 30 days) for review / restore (`messages.view`).
- Main domain (`settings.siteHost`, `dev/tests/domain.test.mjs` + `domain_ui.py`): set from Settings only while the site is open at
  that host (server checks `url.hostname`, never `.pages.dev`). Then every other host 301s GET pages / `/v/` links there (not `/api/`,
  not branch previews `<x>.d8-3d.pages.dev`); `/admin?stay=1` sets cookie `d8stay` to stay on the old host for a day. Pages carry
  `https://d8-3d.pages.dev` in canonical / og tags; `publicPage` swaps in the right origin and, at the main domain only, drops noindex
  for `/`, `/about`, `/privacy`, `/terms`; `/robots.txt` opens and `/sitemap.xml` is served there.
- Team at work (`dev/tests/team.test.mjs`, owner's request 2026-10-26): 4 KTVs + 1 QC at the same moment on portal cases and the
  order book (receive files, design, send to QC / not done, QC pass / fail with note, fix, deliver, privacy, to-do counts, KV use).
  run.sh starts it with `NET_MS=25 KV_EDGE_MS=60000`: every KV / D1 / R2 call waits like a network call and KV keeps a copy per
  location (`x-test-colo` header, 60 s like Workers KV). Without NET_MS the emulator answers at once, requests never overlap and
  races stay hidden; `KV_RATE=1` adds the 1 write / s per key limit (429). New order codes (staff orders and portal cases) are taken
  inside the INSERT (`insertNextCode`: MAX(seq)+1 of the day in the same statement — no duplicates, no gaps); never go back to
  reading `nextSeq` first and inserting after. A new customer and its login are one batch and the login is never replaced there
  (no duplicate customers when a new customer's first cases arrive together). A case whose order could not be made gets
  `needsOrder` (internal, stripped in `jobView`) and `saveJob` tries again.
- Portal cases live in D1 (owner's choice 2026-10-26, after the team test showed KV losing customer messages / files when two
  people saved within a minute): table `jobs` (schema v5: id, owner, designer, qc_by, stage, status, created, updated, `ver`,
  `meta` = the old KV list metadata, `doc` = the whole case JSON). `saveJob` updates `WHERE ver = ?`; 0 rows → conflict error →
  `handleJobs` runs the whole case request again on the fresh case (up to 6 times, then 409). Work that must not run twice
  (AI calls) goes through `memo`. Outside case requests use `updateJob(env, id, fn)`. `__ver` is a non-enumerable
  property, never in JSON. Cases the old site saved in KV are copied by `kvJobsLeft` (100 per call, lists stay complete
  meanwhile; meta `jobs_kv` = when nothing was left; re-checked once a minute for 15 minutes, then never), or one by one when
  opened (`loadJob`). The KV `job:` / `own:` copies are left as a backup of the day of the move; never write cases to KV while
  D1 is bound. Without D1 (`NO_DB=1`) cases stay in KV as before. Never turn on D1 read replication for `jobs` without the
  Sessions API. Never roll the deployment back to before 2026-10-26: that code reads cases from KV only.
  Tests: `dev/tests/move.test.mjs` (old KV cases → D1, needs a fresh server) and the team test, both in run.sh with
  `KV_RATE=1`. Settings › file storage shows `cases` (store, count, left).
- Website assistant (chat box on the About page; `data-assist` on `<body>`, `public/site/assist.js` + `assist.css`): `POST /api/assist`
  answers from the facts in `assistSystem` (Workers AI); the fixed answers in `assistFallback` are used when AI is off or fails, and
  whenever a reply names a price (never a price in a reply; `ASSIST_PRICE` must not take "6 đến 8 giờ" for money). `POST /api/assist/lead` sends the visitor's details through
  `submitContact(…, "chat")` into the inbox (Messages), tagged "[Chat trên trang Giới thiệu]". Chat text is not stored. Limits: 40
  questions an hour per address, 400 a day (D1 `assist_hits`, schema v7, address hashed, kept 2 days). Tests: `assist.test.mjs` (also
  `NO_AI=1 NO_DB=1`), `assist_cap.test.mjs` (needs D1), `assist_ui.py` (light and dark).
- `public/_worker.js`: API. Staff/roles in KV `cfg:staff` and `cfg:roles`; owners = `ADMIN_EMAILS`.
  Every staff endpoint checks a permission (`can(...)`); `jobView` strips fields per viewer.
- Motion rules: 200–300 ms, ease-out curves, transform/opacity only, off under `prefers-reduced-motion`.
- The owner communicates in Vietnamese; English text shown to customers needs a Vietnamese copy for the owner.
