// meta-capi-worker: send server-side conversions to Meta's Conversions API
// from a single Cloudflare Worker. No database, no SDK.
//
// Env vars (set as Worker secrets / vars):
//   PIXEL_ID          your dataset / pixel id
//   CAPI_TOKEN        Conversions API access token (secret)
//   API_VERSION       Graph API version, e.g. "v21.0" (check Meta's changelog)
//   SHARED_SECRET     callers must send this in the x-capi-key header (secret)
//   TEST_EVENT_CODE   optional; routes events to Events Manager > Test events

const enc = new TextEncoder();

export async function sha256(value) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(value));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Meta's normalization rules: trim + lowercase; phone = digits only with country code.
export const norm = {
  em: (v) => v.trim().toLowerCase(),
  ph: (v) => {
    let d = v.replace(/\D/g, "");
    if (d.length === 10) d = "1" + d; // assume US/CA when no country code
    return d;
  },
  fn: (v) => v.trim().toLowerCase(),
  ln: (v) => v.trim().toLowerCase(),
  ct: (v) => v.trim().toLowerCase().replace(/\s+/g, ""),
  st: (v) => v.trim().toLowerCase().slice(0, 2),
  zp: (v) => v.trim().toLowerCase().replace(/\s+/g, "").slice(0, 5),
  country: (v) => v.trim().toLowerCase().slice(0, 2),
  external_id: (v) => v.trim(),
};

const HASHED = { email: "em", phone: "ph", first_name: "fn", last_name: "ln", city: "ct", state: "st", zip: "zp", country: "country", external_id: "external_id" };

export async function buildEvent(body, req) {
  if (!body.event_name) throw new Error("event_name is required");
  const user_data = {};
  for (const [field, key] of Object.entries(HASHED)) {
    const raw = body[field];
    if (raw == null || raw === "") continue;
    const n = norm[key](String(raw));
    if (n) user_data[key] = [await sha256(n)];
  }
  // These are sent unhashed, per Meta's spec.
  if (body.fbc) user_data.fbc = body.fbc;
  if (body.fbp) user_data.fbp = body.fbp;
  const ip = req?.headers.get("cf-connecting-ip");
  const ua = body.user_agent || req?.headers.get("user-agent");
  if (ip) user_data.client_ip_address = ip;
  if (ua) user_data.client_user_agent = ua;

  const now = Math.floor(Date.now() / 1000);
  const event_time = Number(body.event_time) || now;
  // Meta rejects events older than 7 days or in the future.
  if (event_time < now - 7 * 86400) throw new Error("event_time is older than 7 days; Meta will reject it");
  if (event_time > now + 60) throw new Error("event_time is in the future");
  const event = {
    event_name: body.event_name,
    event_time,
    action_source: body.action_source || "website",
    user_data,
  };
  // event_id lets Meta de-duplicate against the same event from the browser pixel.
  if (body.event_id) event.event_id = String(body.event_id);
  if (body.event_source_url) event.event_source_url = body.event_source_url;
  if (body.value != null) event.custom_data = { value: Number(body.value), currency: (body.currency || "USD").toUpperCase() };
  return event;
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(req, env) {
    if (req.method !== "POST") return json({ ok: true, configured: Boolean(env.PIXEL_ID && env.CAPI_TOKEN && env.SHARED_SECRET), test_mode: Boolean(env.TEST_EVENT_CODE) });
    if (!env.SHARED_SECRET || req.headers.get("x-capi-key") !== env.SHARED_SECRET) return json({ error: "unauthorized" }, 401);
    let body;
    try { body = await req.json(); } catch { return json({ error: "body must be JSON" }, 400); }
    // One event, or { events: [...] } for up to 1,000 at once (Meta's per-request limit).
    const list = Array.isArray(body.events) ? body.events : [body];
    if (list.length === 0 || list.length > 1000) return json({ error: "send 1 to 1000 events" }, 400);
    const data = [];
    for (const [i, item] of list.entries()) {
      try { data.push(await buildEvent(item, req)); }
      catch (e) { return json({ error: list.length > 1 ? `event ${i}: ${e.message}` : e.message }, 400); }
    }

    const payload = { data };
    if (env.TEST_EVENT_CODE) payload.test_event_code = env.TEST_EVENT_CODE;
    const url = `https://graph.facebook.com/${env.API_VERSION || "v21.0"}/${env.PIXEL_ID}/events?access_token=${encodeURIComponent(env.CAPI_TOKEN)}`;
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const out = await res.json().catch(() => ({}));
    return json({ sent: res.ok, meta: out }, res.ok ? 200 : 502);
  },
};
