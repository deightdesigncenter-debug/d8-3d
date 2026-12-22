// No money on the customer's side (owner's rule 2026-12-22): no payment on the site, no price, balance or payment state in any
// customer answer, even for a case with a price, a payment asked for, or one paid. The staff keep their own books.
//   PAY=1 node dev/server.mjs public 8788 mat-khau-thu
import { B, ok, done, signin } from "./lib.mjs";

const cust = await signin("payer" + Date.now() + "@lab.example", "Pay Lab");
const admin = await signin("d.eightdesigncenter@gmail.com", "D.EIGHT");
const cfgText = await (await fetch(B + "/api/config")).text();
ok(!/paypal|stripe|"pay"/i.test(cfgText), "config names no payment provider");
let r = await admin("/api/settings", { method: "POST", body: { onlinePay: true, autoTrial: true } });
ok(r.status === 200 && !("onlinePay" in r.data.settings) && r.data.settings.autoTrial === true, "online payment cannot be switched on any more; the other setting is saved");

const mk = async (t) => (await cust("/api/my/jobs", { method: "POST", body: { title: t, service: "Crown & bridge" } })).data.job;
const j1 = await mk("Case A"), j2 = await mk("Case B"), j3 = await mk("Case C");
ok(j1.trial && j2.trial && !j3.trial, "first two cases are trial");
const MONEY = ["price", "due", "pay", "paid", "amount", "payTries", "payOpen", "payHeld", "charges"];
const clean = (o) => MONEY.filter((k) => k in o);
ok(!clean(j3).length, "a new case carries no money field for the customer " + clean(j3));

// a staff member prices the case and records what is due, then paid
r = await admin(`/api/jobs/${j3.id}/billing`, { method: "POST", body: { price: 61.37, due: 45.19, pay: "due", trial: false } });
ok(r.status === 200 && r.data.job.price === 61.37 && r.data.job.due === 45.19 && r.data.job.pay === "due", "staff keep the price and what is due");
for (const [label, body] of [["due", null], ["paid", { price: 61.37, due: 45.19, pay: "paid", trial: false }]]) {
  if (body) { r = await admin(`/api/jobs/${j3.id}/billing`, { method: "POST", body }); ok(r.data.job.pay === "paid" && r.data.job.paid.via === "manual" && r.data.job.thread.some((m) => /^pay:/.test(m.text)), "staff record the money by hand"); }
  r = await cust(`/api/jobs/${j3.id}`);
  const t = JSON.stringify(r.data);
  ok(r.status === 200 && !clean(r.data.job).length && !/61\.37|45\.19|pay:/.test(t), label + ": the customer's case shows no amount, state or payment line " + clean(r.data.job));
  r = await cust("/api/my/jobs");
  const row = r.data.items.find((x) => x.id === j3.id);
  ok(row && !clean(row).length && row.lastBy === "client", label + ": nothing in the customer's list, and money is not 'news' for them");
}
// the old addresses for paying are gone, for everyone
for (const p of ["/pay", "/pay/check", "/pay/claim"]) for (const [who, l] of [[cust, "customer"], [admin, "staff"]]) {
  r = await who(`/api/jobs/${j3.id}${p}`, { method: "POST", body: { via: "paypal", note: "bank transfer 123" } });
  ok(r.status === 404 && !r.data.url, `${l}: ${p} no longer exists (${r.status})`);
}
r = await admin(`/api/jobs/${j3.id}/billing`, { method: "POST", body: { price: 30, pay: "due", trial: false } });
ok(r.data.job.pay === "due" && !r.data.job.paid, "back to due clears the paid record");
// the page itself
const html = await (await fetch(B + "/portal")).text(), js = await (await fetch(B + "/portal.js")).text();
ok(!/paypal|stripe|data-pay|pt-balance|pt-charges/i.test(html + js), "the portal page has no payment, balance or charges code");
for (const p of ["/terms", "/privacy"]) ok(!/PayPal|Stripe/.test(await (await fetch(B + p)).text()), p + " names no payment provider");
await admin("/api/settings", { method: "POST", body: { autoTrial: false } });
done();
