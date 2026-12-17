# meta-capi-worker

Send server-side conversions to Meta's Conversions API from one Cloudflare Worker. About 100 lines, no SDK, no database.

Why: browser pixels miss events (ad blockers, iOS, closed tabs). Sending the same event from your server, with a shared `event_id`, gives Meta a fuller signal and it de-duplicates the overlap.

## What it does
- Accepts a small JSON POST from your form, checkout, CRM webhook or Zapier/Make step
- Normalizes and SHA-256 hashes email, phone, name and address fields the way Meta asks (raw PII never leaves the Worker)
- Passes `fbc` / `fbp` click IDs through, adds IP and user agent
- Rejects any call without your shared secret
- Batch mode: send `{"events":[...]}` with up to 1,000 events in one call (handy for back-filling from a CRM export)
- Catches events older than 7 days before Meta silently drops them
- `GET` returns a health check (configured yes/no, test mode yes/no) without exposing secrets
- Optional `TEST_EVENT_CODE` so you can watch events land in Events Manager before going live

## Setup
```bash
npm i -g wrangler
wrangler secret put CAPI_TOKEN      # from Events Manager > Settings > Conversions API
wrangler secret put SHARED_SECRET   # any long random string
# put PIXEL_ID in wrangler.toml [vars], check API_VERSION against Meta's changelog
wrangler deploy
```

## Send an event
```bash
curl -X POST https://meta-capi-worker.<you>.workers.dev \
  -H "x-capi-key: $SHARED_SECRET" -H "content-type: application/json" \
  -d '{"event_name":"Lead","email":"jane@example.com","phone":"(417) 555-0134",
       "event_id":"lead_8812","fbc":"fb.1.1700000000.AbC","value":0}'
```

Fields: `event_name` (required), `email`, `phone`, `first_name`, `last_name`, `city`, `state`, `zip`, `country`, `external_id`, `fbc`, `fbp`, `event_id`, `event_source_url`, `value`, `currency`, `action_source`.

## Tests
```bash
npm test
```

MIT license. Not affiliated with Meta.
