// The cost a customer sees (owner's rule 2026-12-22): only what the owner types for a case, on the case and in one summary of
// all cases. Never worked out from the books, never for a KTV or QC, never another customer's.
import { B, PW, ok, done, signin, uniq } from "./lib.mjs";
const key = (p, body, method) => fetch(B + p, { method: method || (body ? "POST" : "GET"), headers: { "X-Upload-Key": PW, "X-D8": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then(async (x) => ({ status: x.status, data: await x.json().catch(() => ({})) }));
const day = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10), code = uniq("CT").toUpperCase().slice(0, 12);
const K = uniq("ck") + "@team.example", Q = uniq("cq") + "@team.example", L = uniq("cl") + "@team.example";
for (const [email, role] of [[K, "designer"], [Q, "qc"]]) await key("/api/staff", { email, role, name: role });
await key("/api/staff", { email: L, role: "qc", name: "viewer", perms: ["orders.view", "orders.edit", "billing.view", "customers.view"] });
await key("/api/products", { items: [{ code, name: "Mão", name_en: "Crown", unit: "unit", price_usd: 77.77 }] });
const mk = async (name) => { const c = (await key("/api/customers", { name, kind: "clinic", currency: "USD" })).data.customer; const m = uniq("cc") + "@x.example"; await key(`/api/customers/${c.id}/logins`, { email: m }); return { c, s: await signin(m, name) }; };
const A = await mk("Cost Clinic A"), Z = await mk("Cost Clinic Z");
const ord = async (c, ref) => (await key("/api/orders", { customer_id: c.id, received: day, ref, designer: K, qc: Q, items: [{ product: code, qty: 1 }] })).data.order;
const o1 = await ord(A.c, "C-1"), o2 = await ord(A.c, "C-2"), o3 = await ord(A.c, "C-3"), oz = await ord(Z.c, "Z-1");
const ktv = await signin(K, "k"), qc = await signin(Q, "q"), viewer = await signin(L, "v");
const allA = async () => (await Promise.all(["/api/my/orders", "/api/my/orders/costs", ...[o1, o2, o3].map((o) => "/api/my/orders/" + o.id)].map(async (p) => await (await fetch(B + p, { headers: A.s.headers })).text()))).join("\n");

ok(o1.total === 77.77 && o1.cust_cost === null, "a new order has its price in the book and nothing for the customer");
ok(!/77[.,]77/.test(await allA()), "not filled in: the customer sees no amount at all");
let r = await A.s("/api/my/orders/costs");
ok(r.status === 200 && !r.data.items.length && !r.data.sums.length, "the summary is empty");

// ---------- the owner types it
for (const [who, l] of [[ktv, "the KTV"], [qc, "the QC"], [viewer, "someone who only views money"], [A.s, "the customer"]]) { r = await who(`/api/orders/${o1.id}/cost`, { method: "POST", body: { fee: 1 } }); ok(r.status === 403, l + " cannot set the cost (" + r.status + ")"); }
r = await key(`/api/orders/${o1.id}/cost`, { fee: "123.45", paid: "23.45", note: "2 units, rush included" });
ok(r.status === 200 && r.data.order.cust_cost.due === 100 && r.data.order.total === 77.77, "123.45 with 23.45 paid: 100 left; the order book keeps its own 77.77");
for (const [b, l] of [[{ fee: -1 }, "negative"], [{ fee: "abc" }, "not a number"], [{ fee: 10, paid: 11 }, "more paid than the cost"], [{ fee: 10, paid: -1 }, "negative paid"]]) { r = await key(`/api/orders/${o1.id}/cost`, b); ok(r.status === 400, "refused: " + l); }
await key(`/api/orders/${o2.id}/cost`, { fee: 50.1, paid: 50.1 });
await key(`/api/orders/${oz.id}/cost`, { fee: 987.65 });

// ---------- the customer
r = await A.s("/api/my/orders/" + o1.id);
ok(r.data.order.cost.fee === 123.45 && r.data.order.cost.paid === 23.45 && r.data.order.cost.due === 100 && r.data.order.cost.note === "2 units, rush included", "the case shows cost, paid, left and the note");
r = await A.s("/api/my/orders/" + o3.id); ok(r.data.order.cost === null, "a case not filled in shows none");
r = await A.s("/api/my/orders/costs");
ok(r.data.items.length === 2 && r.data.items.some((x) => x.code === o1.code && x.title === "C-1" && x.due === 100) && r.data.sums.length === 1 && r.data.sums[0].fee === 173.55 && r.data.sums[0].paid === 73.55 && r.data.sums[0].due === 100 && r.data.sums[0].n === 2, "the summary: each case, and the totals 173.55 / 73.55 / 100 " + JSON.stringify(r.data.sums));
r = await A.s("/api/my/orders"); ok(r.data.costs[0].due === 100, "the list page carries the same totals");
const t = await allA();
ok(!/77[.,]77/.test(t) && !/987[.,]65/.test(t), "never the order book's own price, never another customer's cost");
r = await Z.s("/api/my/orders/costs"); ok(r.data.items.length === 1 && r.data.sums[0].fee === 987.65, "the other customer sees only their own");
r = await key("/api/my/preview/" + A.c.id + "/orders/costs"); ok(r.status === 200 && r.data.items.length === 2, "'Xem như khách' shows the same summary");

// ---------- KTV and QC: nothing of it
for (const [who, l] of [[ktv, "KTV"], [qc, "QC"]]) {
  const bad = [];
  for (const p of ["/api/orders", "/api/orders/" + o1.id, "/api/orders/dash", `/api/orders/${o1.id}/chat?after=0&read=0`, `/api/orders/${o1.id}/notes`, "/api/admin/jobs", "/api/todo", "/api/my/orders/costs", "/api/my/preview/" + A.c.id + "/orders/costs"]) {
    const x = await (await fetch(B + p, { headers: who.headers })).text(); if (/123[.,]45|23[.,]45|cust_cost|rush included/.test(x)) bad.push(p);
  }
  ok(!bad.length, l + ": the cost for the customer is nowhere " + bad.join(", "));
}
// ---------- changes
r = await key(`/api/orders/${o2.id}/cost`, { fee: "" });
ok(r.status === 200 && r.data.order.cust_cost === null && (await A.s("/api/my/orders/costs")).data.items.length === 1, "emptied: taken off the customer's side again");
await key(`/api/orders/${o2.id}/cost`, { fee: 0 });
ok((await A.s("/api/my/orders/" + o2.id)).data.order.cost.fee === 0, "0 is a cost too (a free case)");
await key("/api/orders/" + o1.id, { currency: "VND" });
ok((await A.s("/api/my/orders/" + o1.id)).data.order.cost === null, "another currency on the order: the old amount is not shown in it");
await key(`/api/orders/${o1.id}/cost`, { fee: 1500000, paid: 0 });
ok((await A.s("/api/my/orders/costs")).data.sums.length === 2, "two currencies are totalled apart");
// a case sent from the portal
const job = (await A.s("/api/my/jobs", { method: "POST", body: { title: "Portal cost", service: "Crown & bridge" } })).data.job;
const oid = (await key("/api/jobs/" + job.id)).data.job.orderId;
await key(`/api/orders/${oid}/cost`, { fee: 42.5 });
r = await A.s("/api/jobs/" + job.id); ok(r.data.job.cost.fee === 42.5, "a portal case shows its cost");
r = await A.s("/api/my/orders/costs"); ok(r.data.items.some((x) => x.case === job.id), "and the summary links to that case");
done();
