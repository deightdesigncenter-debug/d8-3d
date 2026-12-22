// An open case page asks every few seconds whether the case changed (/state). No chat and no "is typing" any more (owner's
// request 2026-12-22): the old addresses answer 410. Runs in the main block of run.sh (D1 on).
import { ok, done, signin, uniq } from "./lib.mjs";

const owner = await signin("d.eightdesigncenter@gmail.com", "Danny Do");
const KTV = uniq("live") + "@d8.example";
await owner("/api/staff", { method: "POST", body: { email: KTV, role: "designer" } });
const ktv = await signin(KTV, "Live KTV");
const cust = await signin(uniq("lv") + "@lab.example", "Lab Live");
const other = await signin(uniq("lv2") + "@lab.example", "Other Lab");

let r = await cust("/api/my/jobs", { method: "POST", body: { title: "", service: "Crown & bridge", teeth: "14" } });
ok(r.status === 201 && /^D8-/.test(r.data.job.id), "customer sends a case; the system gives the code");
const id = r.data.job.id;
r = await owner(`/api/jobs/${id}/assign`, { method: "POST", body: { designer: KTV } });
ok(r.status === 200, "admin assigns the case to a designer");

r = await cust(`/api/jobs/${id}`);
ok(r.data.job.assigned === true && !("designer" in r.data.job), "customer sees that the case is assigned, not who");

r = await cust(`/api/jobs/${id}/state`);
ok(r.status === 200 && Object.keys(r.data.state).join() === "updated" && typeof r.data.state.updated === "number", "customer's state poll: the version, nothing about the team");
const v0 = r.data.state.updated;
r = await other(`/api/jobs/${id}/state`);
ok(r.status === 404, "another customer cannot poll this case");
r = await ktv(`/api/jobs/${id}/state`);
ok(r.status === 200 && r.data.state.updated === v0, "the assigned designer can poll the case");

for (const [who, l] of [[cust, "customer"], [ktv, "KTV"], [owner, "owner"]]) for (const p of ["messages", "typing", "suggest"]) {
  r = await who(`/api/jobs/${id}/${p}`, { method: "POST", body: { text: "hello", on: true } });
  ok(r.status === 410 && r.data.error, `${l}: /${p} is closed`);
}
r = await cust(`/api/jobs/${id}/state`);
ok(r.data.state.updated === v0, "none of these changed the case");

const oid = (await owner(`/api/jobs/${id}`)).data.job.orderId;
r = await ktv(`/api/orders/${oid}/notes`, { method: "POST", body: { vi: "Đã nhận đủ file", en: "All files received", kind: "info" } });
r = await cust(`/api/jobs/${id}/state`);
ok(r.data.state.updated > v0, "a note moves the version: the customer's open page redraws");
r = await cust(`/api/jobs/${id}`);
ok(r.data.job.updates.some((n) => n.en === "All files received"), "and the note is on the case");

done();
