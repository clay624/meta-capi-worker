import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { sha256, norm, buildEvent } from "../src/worker.js";

test("sha256 matches a known vector", async () => {
  assert.equal(await sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("email and phone normalize per Meta rules", () => {
  assert.equal(norm.em("  Jane.Doe@Example.COM "), "jane.doe@example.com");
  assert.equal(norm.ph("(417) 555-0134"), "14175550134");
  assert.equal(norm.ph("+44 20 7946 0958"), "442079460958");
  assert.equal(norm.zp("10001-1234"), "10001");
});

test("buildEvent hashes PII and keeps fbc/fbp raw", async () => {
  const e = await buildEvent({ event_name: "Lead", email: "A@b.co", fbc: "fb.1.123.abc", value: 49, event_id: 7 });
  assert.equal(e.user_data.em[0], await sha256("a@b.co"));
  assert.equal(e.user_data.fbc, "fb.1.123.abc");
  assert.deepEqual(e.custom_data, { value: 49, currency: "USD" });
  assert.equal(e.event_id, "7");
  assert.ok(!JSON.stringify(e).includes("A@b.co"));
});

test("rejects calls without the shared secret", async () => {
  const req = new Request("https://x", { method: "POST", body: "{}" });
  const res = await worker.fetch(req, { SHARED_SECRET: "s" });
  assert.equal(res.status, 401);
});

test("sends the right payload to the Graph API", async () => {
  let sent;
  globalThis.fetch = async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return new Response('{"events_received":1}'); };
  const req = new Request("https://x", { method: "POST", headers: { "x-capi-key": "s" }, body: JSON.stringify({ event_name: "Purchase", phone: "4175550134", value: 99 }) });
  const res = await worker.fetch(req, { SHARED_SECRET: "s", PIXEL_ID: "123", CAPI_TOKEN: "tok", API_VERSION: "v21.0", TEST_EVENT_CODE: "TEST1" });
  assert.equal(res.status, 200);
  assert.match(sent.url, /graph\.facebook\.com\/v21\.0\/123\/events/);
  assert.equal(sent.body.test_event_code, "TEST1");
  assert.equal(sent.body.data[0].user_data.ph[0], await sha256("14175550134"));
});

test("rejects events older than 7 days", async () => {
  await assert.rejects(buildEvent({ event_name: "Lead", event_time: Math.floor(Date.now() / 1000) - 8 * 86400 }), /older than 7 days/);
});

test("batches many events into one request", async () => {
  let sent;
  globalThis.fetch = async (url, init) => { sent = JSON.parse(init.body); return new Response('{"events_received":3}'); };
  const events = [1, 2, 3].map((i) => ({ event_name: "Lead", email: `p${i}@x.co`, event_id: `l${i}` }));
  const req = new Request("https://x", { method: "POST", headers: { "x-capi-key": "s" }, body: JSON.stringify({ events }) });
  const res = await worker.fetch(req, { SHARED_SECRET: "s", PIXEL_ID: "1", CAPI_TOKEN: "t" });
  assert.equal(res.status, 200);
  assert.equal(sent.data.length, 3);
  assert.equal(sent.data[2].event_id, "l3");
});

test("health check never leaks secrets", async () => {
  const res = await worker.fetch(new Request("https://x"), { SHARED_SECRET: "s", PIXEL_ID: "1", CAPI_TOKEN: "secret-token" });
  const txt = await res.text();
  assert.ok(!txt.includes("secret-token"));
  assert.equal(JSON.parse(txt).configured, true);
});
