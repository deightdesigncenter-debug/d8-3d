// The whole way of a case (owner's request 2026-12-22): files in → a KTV by itself → notes → quality check → 3D approval or change
// request → final files → delivered, with the customer and the KTV kept apart, and the scans cleaned up some time later.
// Needs a server of its own started with R2=1 AUTO=1 (cases assigned by themselves, as on the real site).
import { B, PW, ok, done, signin, uniq } from "./lib.mjs";
const key = (p, o = {}) => fetch(B + p, { ...o, headers: { "X-Upload-Key": PW, "X-D8": "1", "Content-Type": "application/json", ...(o.headers || {}) }, body: o.body ? JSON.stringify(o.body) : undefined }).then(async (x) => ({ status: x.status, data: await x.json().catch(() => ({})) }));
const post = (who, p, body = {}) => who(p, { method: "POST", body });
const exec = (sql, params = []) => fetch(B + "/__test/exec", { method: "POST", body: JSON.stringify({ sql, params }) }).then((x) => x.json());
const bucket = () => fetch(B + "/__test/r2").then((x) => x.json());
const rid = () => ("F" + Math.random().toString(36).slice(2) + "xxxxxxxxx").slice(0, 10);
const file = (name, fid) => ({ fid, name, size: 19, stored: 19, parts: 1, gz: 0 });
async function put(who, base, name, extra = {}) {
  const fid = rid(), body = "solid a\nendsolid a\n";
  const hd = who === key ? { "X-Upload-Key": PW, "X-D8": "1" } : who.headers;
  const a = await fetch(`${B}${base}/files/${fid}/0`, { method: "PUT", headers: { ...hd, "Content-Type": "application/octet-stream" }, body });
  if (a.status !== 200) return { status: a.status, fid, data: await a.json().catch(() => ({})) };
  return { ...(await post(who, base + "/files", { files: [file(name, fid)], ...extra })), fid };
}
const link = async (who) => (await (await fetch(B + "/api/upload", { method: "POST", headers: { ...who.headers, "Content-Type": "text/html", "X-Case-Label": encodeURIComponent("3D") }, body: "<!doctype html><html><body>scene</body></html>" })).json()).id;

const A = uniq("fa") + "@team.example", K = uniq("fb") + "@team.example", QC = uniq("fq") + "@team.example";
let r = await key("/api/settings");
ok(r.data.settings.autoAssign === true && r.data.settings.noteReview === false && r.data.settings.cleanDays === 0, "defaults: cases go to a KTV by themselves, notes go out at once, nothing is ever deleted by itself");
for (const [email, role, name] of [[A, "designer", "Anh Thietke"], [K, "designer", "Binh Thietke"], [QC, "qc", "Quyen Kiemtra"]]) await post(key, "/api/staff", { email, role, name });
const ka = await signin(A, "Anh Thietke"), kb = await signin(K, "Binh Thietke"), qc = await signin(QC, "Quyen Kiemtra");
const mail = uniq("lab") + "@harborsmiles.example", mail2 = uniq("lab") + "@harborsmiles.example";
const C = await signin(mail, "Marcus Oleander"), C2 = await signin(mail2, "Priscilla Wexford"), X = await signin(uniq("x") + "@other.example", "Other Clinic");
await post(C, "/api/my/profile", { practice: "Harbor Smiles Dental", country: "US", phone: "+1 555 010 7788" });
const NAMES = /Harbor|harborsmiles|Oleander|Marcus|555 010 7788|@harbor/i, TEAM = /Thietke|Kiemtra|team\.example/;
const raw = async (who, p) => (await fetch(B + p, { headers: who.headers })).text();
const newCase = async (who, body) => (await post(who, "/api/my/jobs", { service: "Crown & bridge", teeth: "11, 21", ...body })).data.job;

// ---------- 1. files in → a KTV
r = await key("/api/settings");
ok(r.data.techs.length === 2 && r.data.techs.every((t) => t.open === 0) && r.data.files.maxMB === 1024 && r.data.storage && r.data.storage.files === 0, "Settings: the two KTVs with their open work, 1 GB a case, storage counted");
const c1 = await newCase(C, { notes: "Please call Marcus Oleander at +1 555 010 7788 or marcus@harborsmiles.example. Harbor Smiles wants light contacts, gap 0.05 mm on 11 and 21. See https://drive.google.com/x" });
r = await C("/api/jobs/" + c1.id);
ok(r.data.job.step === "received" && r.data.job.log.length === 1 && r.data.job.log[0].st === "received", "a case without files yet: received, nobody assigned");
r = await put(C, "/api/jobs/" + c1.id, "HarborSmiles_Oleander_upper.stl");
ok(r.status === 200 && r.data.job.status === "in_design" && r.data.job.assigned === true && !TEAM.test(JSON.stringify(r.data)), "the scan arrives: in design at once, the customer is not told who");
let j1 = (await key("/api/jobs/" + c1.id)).data.job;
const first = j1.designer, second = first === A ? K : A, k1 = first === A ? ka : kb, k2 = first === A ? kb : ka;
ok([A, K].includes(first) && j1.stage === "design" && j1.team.some((n) => n.kind === "assign" && n.name === "Tự phân ca"), "assigned by itself, with a line in the case history");
r = await key(`/api/orders/${j1.orderId}`);
ok(r.data.order.designer === first && r.data.order.status === "design", "the order book has the KTV too");
const c2 = await newCase(C, {}); await put(C, "/api/jobs/" + c2.id, "lower.stl");
ok((await key("/api/jobs/" + c2.id)).data.job.designer === second, "the next case goes to the other KTV (less open work)");
// routing: services, limit, off
await post(key, "/api/settings", { routing: { [A]: { services: ["Surgical guides"], max: 0 }, [K]: { max: 1 } } });
r = await key("/api/settings");
ok(r.data.settings.routing[A].services[0] === "Surgical guides" && r.data.settings.routing[K].max === 1, "routing saved per KTV");
const c3 = await newCase(C, {}); await put(C, "/api/jobs/" + c3.id, "scan.stl");
let j3 = (await key("/api/jobs/" + c3.id)).data.job;
ok(j3.designer === "" && j3.status === "received", "nobody fits (one takes guides only, the other is full): the case waits for the owner");
const c4 = await newCase(C, { service: "Surgical guides" }); await put(C, "/api/jobs/" + c4.id, "cbct.stl");
ok((await key("/api/jobs/" + c4.id)).data.job.designer === A, "a surgical guide goes to the KTV who takes guides");
r = await post(key, `/api/jobs/${c3.id}/assign`, { auto: true }); ok(r.status === 409, "asked to choose by itself with nobody free: says so");
await post(key, "/api/settings", { routing: { [A]: { off: true } } });
r = await post(key, `/api/jobs/${c3.id}/assign`, { auto: true });
ok(r.status === 200 && r.data.job.designer === K, "the owner lets the site choose: the KTV who is not switched off");
await post(key, "/api/settings", { routing: {} });
// a link instead of files: waits for the owner, who puts the files in
const c5 = await newCase(C, { links: ["https://drive.google.com/drive/folders/marcus"] });
j3 = (await key("/api/jobs/" + c5.id)).data.job;
ok(!j3.designer, "a case with only a link is not handed to a KTV");
r = await key("/api/todo");
ok((r.data.items.find((t) => t.key === "links") || {}).n === 1, "the owner's to-do says files have to be put in");
r = await key("/api/orders?flag=links"); ok(r.data.items.length === 1 && r.data.items[0].job_id === c5.id, "…and opens that case");
r = await put(ka, "/api/jobs/" + c5.id, "x.stl", { kind: "input" }); ok(r.status === 404, "a KTV cannot open the case that is not theirs");
r = await put(key, "/api/jobs/" + c5.id, "from-link.stl", { kind: "input" });
ok(r.status === 200 && [A, K].includes(r.data.job.designer) && r.data.job.files[0].kind === "input", "the owner puts the files in: the case goes to a KTV");
const k5 = r.data.job.designer === A ? ka : kb;
r = await k5("/api/jobs/" + c5.id);
ok(r.data.job.links.length === 0 && r.data.job.linkCount === 1 && !/drive\.google/.test(JSON.stringify(r.data)), "the KTV is told a link exists, never the link (a shared folder shows its owner)");

// ---------- 2. what the KTV reads
let t = await raw(k1, "/api/jobs/" + c1.id);
r = JSON.parse(t).job;
ok(!NAMES.test(t), "KTV, case page: no name, clinic, phone, email or link of the customer");
ok(/light contacts, gap 0\.05 mm on 11 and 21/.test(r.notes) && /_upper\.stl$/.test(r.files[0].name), "…while the instructions and the file name stay readable: " + r.files[0].name + " · " + r.notes);
for (const p of ["/api/orders/" + j1.orderId, "/api/orders", "/api/admin/jobs", "/api/orders/dash", "/api/tech/" + encodeURIComponent(first), `/api/orders/${j1.orderId}/chat`, `/api/orders/${j1.orderId}/notes`]) ok(!NAMES.test(await raw(k1, p)), "KTV: nothing about the customer in " + p.replace(encodeURIComponent(first), "<self>"));
let dl = await fetch(`${B}/api/jobs/${c1.id}/files/${r.files[0].fid}`, { headers: k1.headers });
ok(dl.status === 200 && !NAMES.test(decodeURIComponent(dl.headers.get("content-disposition"))), "KTV: the downloaded scan's name is clean too");
r = await key("/api/jobs/" + c1.id);
ok(NAMES.test(r.data.job.notes) && /HarborSmiles/.test(r.data.job.files[0].name), "the owner reads everything as the customer wrote it");
r = await k2("/api/jobs/" + c1.id); ok(r.status === 404, "the other KTV cannot open this case");
r = await k1("/api/orders?q=harbor"); ok(!r.data.items.length, "KTV: a search for the customer's name finds nothing");

// ---------- 3. notes and answers
const N = `/api/orders/${j1.orderId}/notes`;
r = await post(k1, N, { vi: "Anh Thietke cần thêm scan khớp cắn", en: "A bite scan is missing", kind: "ask" });
ok(r.status === 400 && /tên KTV/.test(r.data.error), "a note with the KTV's own name is refused");
r = await post(k1, N, { vi: "Thiếu scan khớp cắn", en: "The bite scan is missing", kind: "ask" });
const n1 = r.data.notes[0].id;
r = await C("/api/my/jobs"); ok(r.data.items.find((x) => x.id === c1.id).asks === 1, "customer's list: one note waits for an answer");
r = await post(C, `/api/jobs/${c1.id}/notes/${n1}/reply`, { text: "" }); ok(r.status === 400, "an empty answer is refused");
r = await post(X, `/api/jobs/${c1.id}/notes/${n1}/reply`, { text: "hi there" }); ok(r.status === 404, "another customer cannot answer on this case");
r = await post(k1, `/api/jobs/${c1.id}/notes/${n1}/reply`, { text: "hi there" }); ok(r.status === 403, "nobody answers in the customer's place");
r = await post(C, `/api/jobs/${c1.id}/notes/${n1}/reply`, { text: "Just sent it. Marcus Oleander, +1 555 010 7788" });
ok(r.status === 200 && r.data.job.updates.length === 2 && r.data.job.updates.some((n) => n.side === "client" && n.to === n1 && /Marcus/.test(n.en)), "the customer answers the note on the case");
await put(C, "/api/jobs/" + c1.id, "bite.stl");
r = await C("/api/my/jobs"); ok(r.data.items.find((x) => x.id === c1.id).asks === 0, "nothing waits for the customer any more");
t = await raw(k1, N);
ok(!NAMES.test(t) && JSON.parse(t).notes.some((n) => n.side === "client" && /^\[vi\] Just sent it/.test(n.vi) && !n.edit), "the KTV reads the answer in Vietnamese, without name or number");
ok(NAMES.test(JSON.stringify((await key(N)).data)), "the owner reads it as written");
ok(!NAMES.test(await raw(k1, `/api/orders/${j1.orderId}/chat`)), "the team chat's own line about it is clean for everybody");
r = await k1("/api/todo"); ok((r.data.items.find((x) => x.key === "answered") || {}).n === 1, "KTV's to-do: a note was answered");
r = await k1("/api/orders?flag=answered"); ok(r.data.items.length === 1 && r.data.items[0].id === j1.orderId, "…and leads to that order");
r = await post(k1, `${N}/${JSON.parse(t).notes.find((n) => n.side === "client").id}`, { vi: "abc abc", en: "abc abc" }); ok(r.status === 403, "nobody changes the customer's words");
await post(k1, `${N}/${n1}`, { done: true });
r = await k1("/api/todo"); ok(!r.data.items.some((x) => x.key === "answered"), "closed: the to-do is empty");
r = await post(C, `/api/jobs/${c1.id}/notes/${n1}/reply`, { text: "one more thing" }); ok(r.status === 409, "a closed note takes no more answers");
// notes that wait for the owner (setting off by default)
await post(key, "/api/settings", { noteReview: true });
r = await post(k1, N, { vi: "Khách xem giúp màu răng", en: "Please confirm the shade", kind: "ask" });
const n2 = r.data.notes[0].id;
ok(r.data.review === true && r.data.notes[0].ok === false, "noteReview on: the KTV's note waits");
ok(!(await C("/api/jobs/" + c1.id)).data.job.updates.some((n) => n.id === n2) && (await C("/api/my/jobs")).data.items.find((x) => x.id === c1.id).asks === 0, "the customer sees nothing of it yet");
r = await post(C, `/api/jobs/${c1.id}/notes/${n2}/reply`, { text: "A2" }); ok(r.status === 404, "…and cannot answer it");
r = await key("/api/todo"); ok((r.data.items.find((x) => x.key === "pending") || {}).n === 1, "the owner's to-do shows it");
r = await post(k1, `${N}/${n2}`, { release: true }); ok(r.status === 403, "a KTV cannot release a note");
r = await post(key, `${N}/${n2}`, { release: true }); ok(r.status === 200 && r.data.notes.find((n) => n.id === n2).ok === true, "the owner releases it");
ok((await C("/api/jobs/" + c1.id)).data.job.updates.some((n) => n.id === n2), "now the customer has it");
await post(key, "/api/settings", { noteReview: false });
await post(k1, `${N}/${n2}`, { done: true });

// ---------- 4. design → quality check → 3D → changes → approval → delivered
r = await put(k1, "/api/jobs/" + c1.id, "design.stl", { kind: "design" }); ok(r.status === 200, "the KTV uploads the design for QC");
r = await post(k1, `/api/jobs/${c1.id}/stage`, { action: "submit" });
r = await C("/api/jobs/" + c1.id);
ok(r.data.job.step === "quality" && r.data.job.log.map((l) => l.st).join() === "received,in_design,quality" && r.data.job.times.quality > 0, "the customer follows it: received, in design, quality check");
ok(!TEAM.test(JSON.stringify(r.data)), "…without a name of the team");
r = await C("/api/my/jobs"); ok(r.data.items.find((x) => x.id === c1.id).step === "quality", "the list says so too");
await post(qc, `/api/jobs/${c1.id}/stage`, { action: "fail", note: "Tiếp xúc quá chặt" });
r = await C("/api/jobs/" + c1.id);
ok(r.data.job.step === "in_design" && !/quá chặt/.test(JSON.stringify(r.data)), "returned by QC: back in design, the reason stays inside");
await post(k1, `/api/jobs/${c1.id}/stage`, { action: "submit" }); await post(qc, `/api/jobs/${c1.id}/stage`, { action: "pass" });
r = await post(C, `/api/jobs/${c1.id}/approve`); ok(r.status === 409, "nothing to approve yet");
r = await post(k2, `/api/jobs/${c1.id}/previews`, { linkId: await link(k2) }); ok(r.status === 404, "another KTV cannot put a design up");
r = await post(qc, `/api/jobs/${c1.id}/previews`, { linkId: await link(qc) }); ok(r.status === 403, "QC cannot put a design up");
r = await post(k1, `/api/jobs/${c1.id}/previews`, { linkId: await link(k1), trust: true });
ok(r.status === 200 && r.data.job.status === "review", "the KTV of the case puts the 3D design up for approval");
r = await C("/api/jobs/" + c1.id); ok(r.data.job.step === "review" && r.data.job.previews.length === 1, "the customer has a 3D design to approve");
r = await post(C, `/api/jobs/${c1.id}/changes`, { text: " " }); ok(r.status === 400, "a change request needs words");
r = await post(k1, `/api/jobs/${c1.id}/changes`, { text: "abc def" }); ok(r.status === 403, "the KTV cannot ask for changes as the customer");
r = await post(C, `/api/jobs/${c1.id}/changes`, { text: "Make 11 longer by 0.5 mm. Thanks, Marcus" });
ok(r.status === 200 && r.data.job.status === "in_design" && r.data.job.rev.used === 1 && r.data.job.updates[0].kind === "change", "the customer asks for changes: back in design, one revision used");
ok(r.data.job.log.slice(-2).map((l) => l.st).join() === "review,changes", "the history says changes requested");
r = await k1("/api/orders/" + j1.orderId); ok(r.data.order.status === "revise", "the order is with the KTV again (bác sĩ yêu cầu sửa)");
r = await k1("/api/todo"); ok((r.data.items.find((x) => x.key === "fix") || {}).n >= 1, "KTV's to-do shows it");
t = await raw(k1, N); ok(/longer by 0\.5 mm/.test(t) && !NAMES.test(t), "the KTV reads what to change, not who asks");
await post(k1, `/api/jobs/${c1.id}/previews`, { linkId: await link(k1), trust: true });
r = await Promise.all([post(C, `/api/jobs/${c1.id}/approve`), post(C, `/api/jobs/${c1.id}/changes`, { text: "two tabs at once" })]);
ok(r.map((x) => x.status).sort().join() === "200,409", "approve and change request at the same moment: only one counts");
if ((await C("/api/jobs/" + c1.id)).data.job.status !== "approved") { await post(k1, `/api/jobs/${c1.id}/previews`, { linkId: await link(k1), trust: true }); await post(C, `/api/jobs/${c1.id}/approve`); }
r = await C("/api/jobs/" + c1.id); ok(r.data.job.status === "approved" && r.data.job.log.slice(-1)[0].st === "approved", "approved");
r = await put(C, "/api/jobs/" + c1.id, "late.stl"); ok(r.status === 409, "no more files after the approval");
r = await k1("/api/todo"); ok((r.data.items.find((x) => x.key === "approved") || {}).n === 1, "KTV's to-do: approved, send the final files");
r = await post(k1, `/api/jobs/${c1.id}/promote`, { deliver: true }); ok(r.status === 409, "no hand-over without a final file");
r = await put(k2, "/api/orders/" + j1.orderId, "final.stl", { final: true }); ok(r.status === 404, "another KTV cannot send files on this order");
r = await put(k1, "/api/orders/" + j1.orderId, "final.stl", { final: true, text: "" });
ok(r.status === 200 && r.data.delivered === true, "the KTV sends the final file: the case is delivered by itself");
r = await C("/api/jobs/" + c1.id);
ok(r.data.job.step === "delivered" && r.data.job.sent.length === 1 && r.data.job.log.slice(-1)[0].st === "delivered" && !TEAM.test(JSON.stringify(r.data)), "the customer has the file and the whole history: " + r.data.job.log.map((l) => l.st).join(" → "));
dl = await fetch(B + r.data.job.sent[0].url, { headers: C.headers }); ok(dl.status === 200, "…and downloads it");
r = await key("/api/orders/" + j1.orderId); ok(r.data.order.status === "delivered" && r.data.order.delivered_at > 0, "the order book: delivered");
r = await post(k1, `/api/jobs/${c1.id}/messages`, { text: "hi" }); ok(r.status === 410, "no way to chat");

// ---------- 5. an order entered by hand has the same page
const cust = (await key("/api/customers")).data.customers.find((c) => /Harbor/.test(c.name) || c.email === mail);
await post(key, `/api/customers/${cust.id}/logins`, { email: mail2 });
const o = (await post(key, "/api/orders", { customer_id: cust.id, patient: "Hand Patient", doctor: "Dr Oleander", clinic: "Harbor Smiles Dental", notes: "Dr. Oleander wants A2", service: "Crown & bridge" })).data.order;
r = await post(key, `/api/orders/${o.id}/act`, { action: "route" });
ok(r.status === 200 && [A, K].includes(r.data.order.designer) && r.data.order.status === "design", "the owner lets the site choose the KTV for an order entered by hand");
const ko = r.data.order.designer === A ? ka : kb, P = "/api/my/orders/" + o.id;
r = await post(ko, `/api/orders/${o.id}/act`, { action: "route" }); ok(r.status === 403, "a KTV cannot reassign");
t = await raw(ko, "/api/orders/" + o.id); ok(!NAMES.test(t) && /wants A2/.test(t), "KTV: no doctor, clinic or name on the order either");
r = await put(C, P, "Harbor Smiles extra.stl");
ok(r.status === 200, "the customer adds a file to it");
r = await C(P); ok(r.data.order.mine.length === 1 && r.data.order.mine[0].name === "Harbor Smiles extra.stl", "and sees it on the page");
dl = await fetch(`${B}${P}/files/${r.data.order.mine[0].fid}`, { headers: C.headers }); ok(dl.status === 200, "…and can download it");
t = await raw(ko, `/api/orders/${o.id}/chat`); ok(!NAMES.test(t) && /extra\.stl/.test(t), "the KTV gets the file under a clean name");
dl = await fetch(`${B}/api/orders/${o.id}/files/${r.data.order.mine[0].fid}`, { headers: ko.headers }); ok(dl.status === 200 && !NAMES.test(decodeURIComponent(dl.headers.get("content-disposition"))), "…also when downloading it");
r = await post(C, P + "/approve"); ok(r.status === 409, "nothing to approve yet on the order");
r = await post(ko, `/api/orders/${o.id}/previews`, { linkId: await link(ko) });
r = await C(P); ok(r.data.order.status === "review" && r.data.order.previews.length === 1, "the 3D design shows on the order");
for (const [who, l] of [[X, "another customer"], [ko, "the KTV"]]) for (const [p, b] of [["/approve", {}], ["/changes", { text: "abc abc" }]]) { r = await post(who, P + p, b); ok(r.status === 404, `${l} cannot ${p.slice(1)} it (${r.status})`); }
r = await post(C2, P + "/changes", { text: "Please close the contact on 11. Priscilla" }); ok(r.status === 200, "another account of the same lab asks for changes");
t = await raw(ko, `/api/orders/${o.id}/notes`) + await raw(ko, `/api/orders/${o.id}/chat`); ok(/contact on 11/.test(t) && !/Priscilla|Wexford/.test(t), "the KTV never reads the name of the account that wrote, also when it is not on the customer record");
ok((await key(`/api/orders/${o.id}/notes`)).data.notes[0].name === "Priscilla Wexford", "the owner sees which account wrote it");
r = await key("/api/orders/" + o.id); ok(r.data.order.status === "revise", "the order goes back to the KTV");
r = await C(P); ok(r.data.order.status === "in_design" && r.data.order.log.slice(-1)[0].st === "changes" && r.data.order.updates[0].kind === "change", "the customer's page says so");
r = await post(ko, `/api/orders/${o.id}/notes`, { vi: "Xác nhận giúp màu A2", en: "Please confirm shade A2", kind: "ask" });
r = await post(C, `${P}/notes/${r.data.notes[0].id}/reply`, { text: "Yes, A2" }); ok(r.status === 200, "a note is answered on the order page");
await post(ko, `/api/orders/${o.id}/previews`, { linkId: await link(ko) });
r = await post(C, P + "/approve"); ok(r.status === 200 && (await C(P)).data.order.status === "approved", "approved on the order page");
r = await put(ko, "/api/orders/" + o.id, "final-o.stl", { final: true }); ok(r.data.delivered === true, "final file sent: delivered");
// "view as customer" writes nothing
r = await post(key, `/api/my/preview/${cust.id}/orders/${o.id}/approve`); ok(r.status === 405, "the owner's preview of the portal cannot act for the customer");

// ---------- 6. storage
r = await post(C, `/api/jobs/${c2.id}/files/presign`, { fid: rid(), sizes: Array(45).fill(20 * 1024 * 1024) }); ok(r.status === 200, "a 900 MB file is accepted");
r = await post(C, `/api/jobs/${c2.id}/files/presign`, { fid: rid(), sizes: Array(46).fill(20 * 1024 * 1024) }); ok(r.status === 400, "a bigger one is not");
await exec("UPDATE jobs SET doc = json_set(doc, '$.files[0].stored', 700000000) WHERE id = ?", [c2.id]);
r = await post(C, `/api/jobs/${c2.id}/files/presign`, { fid: rid(), sizes: Array(20).fill(20 * 1024 * 1024) }); ok(r.status === 413 && /1 GB/.test(r.data.error), "a case holds 1 GB at most");
r = await post(key, "/api/settings", { cleanDays: 5 }); ok(r.status === 400, "scans are kept two weeks at least");
r = await post(key, "/api/settings/clean"); ok(r.data.files === 0, "cleaning is off: nothing happens");
await post(key, "/api/settings", { cleanDays: 90 });
r = await post(key, "/api/settings/clean"); ok(r.data.files === 0, "delivered today: nothing to clean");
const old = Date.now() - 100 * 86400000;
await exec("UPDATE orders SET delivered_at = ? WHERE id IN (?, ?)", [old, j1.orderId, o.id]);
// a redo of the hand-entered order is open: its scans are needed again
const redo = (await post(key, "/api/orders", { kind: "redo", parent_id: o.id })).data.order;
r = await key("/api/settings"); ok(r.data.storage.due === 1, "Settings says how many orders are due");
r = await post(ka, "/api/settings/clean"); ok(r.status === 403, "a KTV cannot clean");
const before = await bucket();
r = await post(key, "/api/settings/clean");
ok(r.data.orders === 1 && r.data.files === 3, "after 90 days the scans and working files of the case go (" + JSON.stringify(r.data) + ")");
const after = await bucket();
ok(before.length - after.length === 3 && after.some((k) => k.startsWith("ofp:" + j1.orderId + ":")) && after.filter((k) => k.startsWith("ofp:" + o.id + ":")).length === 2, "the final file stays, and everything of the order with an open redo");
r = await C("/api/jobs/" + c1.id);
ok(r.data.job.files.every((f) => f.st === "gone") && r.data.job.sent.length === 1 && r.data.job.updates.length > 2, "the case keeps its notes, history and final file");
dl = await fetch(`${B}/api/jobs/${c1.id}/files/${r.data.job.files[0].fid}`, { headers: C.headers }); ok(dl.status === 410, "a cleaned scan says it is gone");
dl = await fetch(B + r.data.job.sent[0].url, { headers: C.headers }); ok(dl.status === 200, "the final file still downloads");
await post(key, `/api/orders/${redo.id}/act`, { action: "cancel", note: "không cần nữa" });
await exec("UPDATE meta SET v = '2000-01-01' WHERE k = 'clean_day'");
await key("/api/orders/dash");
ok((await bucket()).filter((k) => k.startsWith("ofp:" + o.id + ":")).length === 1, "the first dashboard of the day cleans by itself; the final file stays");
await post(key, "/api/settings", { cleanDays: 0 });
done();
