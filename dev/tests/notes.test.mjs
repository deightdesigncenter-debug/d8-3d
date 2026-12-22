// Notes for the customer (owner's request 2026-12-22): the KTV writes them on the order, the customer reads them on that case.
// The two sides stay apart: no name of the KTV for the customer, no customer name or contact for the KTV, no contact in a note.
import { B, PW, ok, done, signin, uniq } from "./lib.mjs";
const key = (p, o = {}) => fetch(B + p, { ...o, headers: { "X-Upload-Key": PW, "X-D8": "1", "Content-Type": "application/json" }, body: o.body ? JSON.stringify(o.body) : undefined }).then(async (x) => ({ status: x.status, data: await x.json().catch(() => ({})) }));
const day = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const K1 = uniq("nk") + "@team.example", K2 = uniq("nl") + "@team.example", QC = uniq("nq") + "@team.example";
for (const [email, role, name] of [[K1, "designer", "Khoa Secretname"], [K2, "designer", "Other Ktv"], [QC, "qc", "Quyen Qc"]]) await key("/api/staff", { method: "POST", body: { email, role, name } });
const cust = (await key("/api/customers", { method: "POST", body: { name: "Hidden Smile Dental", kind: "clinic", currency: "USD", email: "front@hiddensmile.example", phone: "+1 555 0177" } })).data.customer;
const mail = uniq("nc") + "@hiddensmile.example";
await key(`/api/customers/${cust.id}/logins`, { method: "POST", body: { email: mail } });
const o = (await key("/api/orders", { method: "POST", body: { customer_id: cust.id, received: day, patient: "Note Patient", doctor: "Dr Note", clinic: "Hidden Smile Dental", designer: K1, qc: QC } })).data.order;
const ktv = await signin(K1, "Khoa Secretname"), ktv2 = await signin(K2, "Other Ktv"), qc = await signin(QC, "Quyen Qc"), C = await signin(mail, "Front Desk"), S = await signin(uniq("st") + "@x.example", "Stranger");
const N = `/api/orders/${o.id}/notes`, post = (who, p, body) => who(p, { method: "POST", body });

// ---------- writing
let r = await ktv(N);
ok(r.status === 200 && r.data.canWrite === true && r.data.accounts === 1 && !r.data.notes.length, "the KTV of the order may write notes");
r = await post(ktv, N + "/translate", { text: "Thiếu scan khớp cắn" });
ok(r.status === 200 && r.data.en.length > 1, "the Vietnamese text gets an English copy");
r = await post(ktv, N, { vi: "Thiếu scan khớp cắn răng 36, 37", kind: "ask" });
ok(r.status === 400, "no note without its English copy");
r = await post(ktv, N, { vi: "Thiếu scan khớp cắn răng 36, 37", en: "The bite scan for 36, 37 is missing", kind: "ask" });
ok(r.status === 200 && r.data.notes.length === 1 && r.data.notes[0].kind === "ask" && r.data.notes[0].edit === true, "the KTV posts a note that needs an answer");
const n1 = r.data.notes[0].id;
r = await post(ktv, N, { vi: "Dùng thư viện Neodent GM, khoảng hở 0.05 mm. Răng 11 12 13 14 15 16 17 21 22 23 24 25 26 27.", en: "Neodent GM library, gap 0.05 mm. Teeth 11 12 13 14 15 16 17 21 22 23 24 25 26 27.", kind: "info" });
ok(r.status === 200 && r.data.notes.length === 2, "tooth lists and measurements are fine");
for (const [t, why] of [["Gọi mình 0979 379 247 nhé", "phone"], ["Call +84 979 379 247", "phone +84"], ["Nhắn zalo cho mình", "Zalo"], ["write to me at khoa@gmail.com", "email"], ["xem facebook.com/khoa", "link"], ["số 84979379247", "long number"]]) {
  r = await post(ktv, N, { vi: t, en: "ok text", kind: "info" });
  const r2 = await post(ktv, N, { vi: "Nội dung bình thường", en: t, kind: "info" });
  ok(r.status === 400 && r2.status === 400, "a KTV's note cannot carry a contact: " + why);
}
r = await post(key, N, { body: 1 }).catch(() => 0);
// ---------- who else
r = await ktv2(N); ok(r.status === 404, "another KTV does not see the order's notes (" + r.status + ")");
r = await qc(N); ok(r.status === 200 && r.data.canWrite === false && r.data.notes.every((x) => !x.edit), "QC reads the notes, does not write");
r = await post(qc, N, { vi: "abc def", en: "abc def" }); ok(r.status === 403, "QC cannot post a note");
for (const [who, l] of [[C, "the customer"], [S, "a stranger"]]) { r = await who(N); ok(r.status === 403, l + " has no way into the staff notes (" + r.status + ")"); }

// ---------- the customer reads them on the order
r = await C("/api/my/orders/" + o.id);
let u = r.data.order.updates, text = JSON.stringify(r.data);
ok(r.status === 200 && u.length === 2 && u.some((x) => x.id === n1 && x.kind === "ask" && !x.done && x.en.includes("bite scan") && x.vi.includes("khớp cắn")), "the customer sees both notes, in English and Vietnamese");
ok(!text.includes("Secretname") && !text.includes(K1) && !text.includes(QC) && u.every((x) => !("by" in x) && !("name" in x)), "never the KTV's or QC's name or email");
ok(r.data.order.times.received > 0 && r.data.order.times.in_design === undefined || r.data.order.times.in_design > 0, "the order says when it reached a step");
r = await C("/api/my/orders");
let row = r.data.items.find((x) => x.id === o.id);
ok(row.asks === 1 && row.notes === 2 && row.notesAt > 0 && !("oid" in row), "the list says one note waits for an answer");
r = await S("/api/my/orders/" + o.id); ok(r.status === 404, "another customer sees nothing");

// ---------- edit, done, delete
r = await post(ktv, `${N}/${n1}`, { vi: "Thiếu scan khớp cắn răng 36", en: "The bite scan for 36 is missing", kind: "ask" });
ok(r.status === 200 && r.data.notes.find((x) => x.id === n1).en.endsWith("36 is missing"), "the KTV corrects their note");
r = await post(ktv, `${N}/${n1}`, { done: true });
ok(r.data.notes.find((x) => x.id === n1).done === true, "marked done");
row = (await C("/api/my/orders")).data.items.find((x) => x.id === o.id);
ok(row.asks === 0, "nothing waits for the customer any more");
await post(async (p, x) => key(p, x), N, { vi: "Quản lý ghi", en: "From the manager, call +84 703 233 263", kind: "info" });
r = await ktv(N);
const nm = r.data.notes.find((x) => x.vi === "Quản lý ghi");
ok(nm && nm.edit === false, "whoever may message customers can give D.EIGHT's number; the KTV cannot change that note");
r = await post(ktv, `${N}/${nm.id}`, { done: true }); ok(r.status === 403, "…also not directly (" + r.status + ")");
r = await ktv(`${N}/${nm.id}`, { method: "DELETE" }); ok(r.status === 403, "…nor delete it");
r = await ktv(`${N}/${n1}`, { method: "DELETE" });
ok(r.status === 200 && !r.data.notes.some((x) => x.id === n1), "the KTV deletes their own note");
ok(!(await C("/api/my/orders/" + o.id)).data.order.updates.some((x) => x.id === n1), "the customer no longer sees it");
r = await key(`/api/orders/${o.id}/chat?after=0&read=0`);
ok(r.data.msgs.some((x) => /^Note cho khách \(cần trao đổi\)/.test(x.text)) && r.data.msgs.some((x) => /^Xóa note cho khách/.test(x.text)), "the team chat keeps a trace of every note, also a deleted one");

// ---------- a case the customer sends from the portal
const job = (await C("/api/my/jobs", { method: "POST", body: { title: "Portal note case", service: "Crown & bridge", teeth: "21", notes: "please keep contacts light" } })).data.job;
r = await C("/api/jobs/" + job.id);
ok(Array.isArray(r.data.job.updates) && !r.data.job.updates.length && r.data.job.notes === "please keep contacts light", "a new case: no notes from D.EIGHT, the customer's own instructions untouched");
await post(async (p, x) => key(p, x), `/api/jobs/${job.id}/assign`, { designer: K1 });
const jv = (await ktv("/api/jobs/" + job.id)).data.job;
ok(jv && jv.orderId > 0, "the KTV opens the case");
r = await post(ktv, `/api/orders/${jv.orderId}/notes`, { vi: "Cần xác nhận màu răng", en: "Please confirm the shade", kind: "ask" });
ok(r.status === 200, "the KTV notes on the case's order");
r = await C("/api/jobs/" + job.id);
ok(r.data.job.updates.length === 1 && r.data.job.updates[0].en === "Please confirm the shade" && r.data.job.lastBy === "admin" && !JSON.stringify(r.data).includes("Secretname"), "the case page shows it, from D.EIGHT");
row = (await C("/api/my/jobs")).data.items.find((x) => x.id === job.id);
ok(row.asks === 1 && !("oid" in row), "the case list says an answer is needed");

// ---------- the KTV works with the customer's code, not their name or contacts
await C(`/api/jobs/${job.id}/messages`, { method: "POST", body: { text: "A2 please" } });
for (const p of ["/api/orders", "/api/orders/" + o.id, "/api/orders/dash", "/api/admin/jobs", "/api/jobs/" + job.id, "/api/orders/" + jv.orderId, "/api/tech/" + encodeURIComponent(K1), "/api/todo"]) {
  const t = await (await fetch(B + p, { headers: ktv.headers })).text();
  ok(!/Hidden Smile|hiddensmile|555 0177|Front Desk/.test(t), "KTV: no customer name, clinic, email or phone in " + p.replace(K1, "<self>"));
}
r = await ktv("/api/orders/" + o.id);
ok(r.data.order.customer_code === cust.code && r.data.order.doctor === "Dr Note" && r.data.order.patient === "Note Patient", "KTV: the customer's code, doctor and patient are there for the work");
r = await ktv("/api/orders?q=" + cust.code.toLowerCase()); ok(r.data.items.some((x) => x.id === o.id), "KTV finds the orders by customer code");
r = await ktv("/api/orders?q=front@hiddensmile"); ok(!r.data.items.length, "KTV cannot look a customer up by email");
r = await key("/api/orders/" + o.id); ok(r.data.order.customer_name === "Hidden Smile Dental", "the owner still sees the name");
r = await key("/api/orders/" + o.id, { method: "DELETE" }); ok(r.status === 200, "an order with notes can be deleted");
done();
