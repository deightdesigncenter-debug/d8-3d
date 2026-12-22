#!/usr/bin/env bash
# Full regression run. Starts the local emulator twice (with payment + AI mocks, then with neither),
# runs every API and browser test, and stops on nothing: the summary at the end lists what failed.
# Usage: dev/tests/run.sh [screenshot folder]      (needs node 18+, python3 + playwright with chromium)
set -u
export PYTHONUNBUFFERED=1  # a stuck browser test shows where it stopped, not a log cut short at the last buffer flush
cd "$(dirname "$0")/../.."
OUT="${1:-/tmp/d8-test-shots}"
PORT=8799
export D8_BASE="http://localhost:$PORT" D8_PASSWORD="test-pass-$$"
mkdir -p "$OUT"
FAILED=()

start() { # $@: extra env
  env "$@" node dev/server.mjs public "$PORT" "$D8_PASSWORD" > "$OUT/server.log" 2>&1 &
  SERVER=$!
  for _ in $(seq 1 50); do curl -s -o /dev/null "$D8_BASE/api/config" && return 0; sleep 0.2; done
  echo "server did not start"; cat "$OUT/server.log"; exit 1
}
stop() { kill "$SERVER" 2>/dev/null; wait "$SERVER" 2>/dev/null; }
run() { # name, command...
  local name="$1"; shift
  echo "=== $name"
  # 20 minutes at most per suite: a test that hangs fails and the run goes on (it once hung an hour on one browser step)
  if timeout 1200 "$@" > "$OUT/$name.log" 2>&1; then echo "    ok ($(grep -c '^PASS' "$OUT/$name.log") checks)"; grep '^WARN' "$OUT/$name.log" | sed 's/^/    /'; else echo "    FAILED"; grep -E '^(FAIL|ERR)|Error' "$OUT/$name.log" | head -20; FAILED+=("$name"); fi
}

start PAY=1
run rbac      node dev/tests/rbac.test.mjs
run orders    node dev/tests/orders.test.mjs
run privacy   node dev/tests/privacy.test.mjs
run live      node dev/tests/live.test.mjs
run presign-off node dev/tests/presign.test.mjs
run pay       node dev/tests/pay.test.mjs
run contact   node dev/tests/contact.test.mjs
run revisions node dev/tests/revisions.test.mjs
run traits    node dev/tests/traits.test.mjs
run notes     node dev/tests/notes.test.mjs
run costs     node dev/tests/costs.test.mjs
run sent      node dev/tests/sent.test.mjs
run prices    node dev/tests/prices.test.mjs
run traits-ui python3 dev/tests/traits_ui.py "$OUT/traits"
run contact-ui python3 dev/tests/contact_ui.py "$OUT/contact"
run domain    node dev/tests/domain.test.mjs
run domain-ui python3 dev/tests/domain_ui.py "$OUT/domain"
run workspace python3 dev/tests/workspace_ui.py "$OUT/workspace" light
run workspace-dark python3 dev/tests/workspace_ui.py "$OUT/workspace-dark" dark
run orders-ui python3 dev/tests/orders_ui.py "$OUT/orders" light
run orders-ui-dark python3 dev/tests/orders_ui.py "$OUT/orders-dark" dark
run sent-ui   python3 dev/tests/sent_ui.py "$OUT/sent" light
run sent-ui-dark python3 dev/tests/sent_ui.py "$OUT/sent-dark" dark
run notes-ui  python3 dev/tests/notes_ui.py "$OUT/notes" light
run notes-ui-dark python3 dev/tests/notes_ui.py "$OUT/notes-dark" dark
run access    python3 dev/tests/access_ui.py "$OUT/access"
run portal    python3 dev/tests/portal_ui.py "$OUT/portal"
run site      python3 dev/tests/site_ui.py "$OUT/site"
run about     python3 dev/tests/about_ui.py "$OUT/about"
run assist    node dev/tests/assist.test.mjs
run assist-ui python3 dev/tests/assist_ui.py "$OUT/assist" light
run assist-ui-dark python3 dev/tests/assist_ui.py "$OUT/assist-dark" dark
run speed     python3 dev/tests/perf.py
stop

# no payment keys, no Workers AI, no database: the site must still work
start NO_AI=1 NO_DB=1
run portal-plain python3 dev/tests/portal_ui.py "$OUT/portal-plain"
run site-plain   python3 dev/tests/site_ui.py "$OUT/site-plain"
run about-plain  python3 dev/tests/about_ui.py "$OUT/about-plain"
run nodb-ui      python3 dev/tests/nodb_ui.py "$OUT/nodb"
run access-plain python3 dev/tests/access_ui.py "$OUT/access-plain"
run assist-plain node dev/tests/assist.test.mjs
run assist-ui-plain python3 dev/tests/assist_ui.py "$OUT/assist-plain" light
stop

# cases saved in KV by the old site move into D1 (fresh server: nothing listed yet), then a team working at the
# same moment (4 KTVs + QC), with Cloudflare-like latency, per-location KV copies and the 1 write / s per key limit
start PAY=1 NET_MS=25 KV_EDGE_MS=60000 KV_RATE=1
run move      node dev/tests/move.test.mjs
run team      env KV_RATE=1 node dev/tests/team.test.mjs
stop

# Cloudflare Turnstile switched on (keys set; the check is answered by the emulator's mock)
start TS=1
run contact-ts    node dev/tests/contact.test.mjs
run contact-ui-ts python3 dev/tests/contact_ui.py "$OUT/contact-ts"
run request-ui-ts python3 dev/tests/request_ui.py "$OUT/request-ts" light
stop

# the "Request" form on every public page (a fresh server, so the day's message count starts at 0)
start PAY=1
run request-ui      python3 dev/tests/request_ui.py "$OUT/request" light
run request-ui-dark python3 dev/tests/request_ui.py "$OUT/request-dark" dark
# what customers and visitors type is shown as text everywhere (no script runs in the workspace or the portal)
run xss-ui          python3 dev/tests/xss_ui.py "$OUT/xss"
stop

# case files in an R2 bucket (FILES): kept with the case, legal pages say so
start R2=1
run revisions-r2 node dev/tests/revisions.test.mjs
run filecopy-r2 node dev/tests/filecopy.test.mjs
run sent-r2   node dev/tests/sent.test.mjs
run filecopy-ui python3 dev/tests/filecopy_ui.py "$OUT/filecopy"
stop

# the whole way of a case (owner's request 2026-12-22), with the site's own default: cases go to a KTV by themselves
start R2=1 AUTO=1
run flow      node dev/tests/flow.test.mjs
run flow-ui   python3 dev/tests/flow_ui.py "$OUT/flow" light
run flow-ui-dark python3 dev/tests/flow_ui.py "$OUT/flow-dark" dark
stop

# the R2 secrets are set: the Worker signs the upload URLs for the parts (the browser then PUTs to R2)
start R2=1 R2_KEYS=1
run presign-r2 env R2_KEYS=1 node dev/tests/presign.test.mjs
stop

# the database bound under another variable name still works
start DB_AS=d8_db
run db-name   node dev/tests/dbname.test.mjs
stop

# the About page chat box's limits (per address per hour, all visitors per day) are counted in the database
start PAY=1
run assist-cap node dev/tests/assist_cap.test.mjs
stop

echo
if [ ${#FAILED[@]} -eq 0 ]; then echo "ALL TEST SUITES PASSED (logs and screenshots in $OUT)"; else echo "FAILED: ${FAILED[*]} (logs in $OUT)"; exit 1; fi
