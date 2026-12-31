#!/usr/bin/env bash
# Run every automated test this computer can run. Steps with missing tools are skipped.
#
#     tests/all.sh                  # finds your private address
#     tests/all.sh 192.168.1.20     # or give it
#
# Logs go to target/test-logs/. Stop any running Mira server first.
set -u
cd "$(dirname "$0")/.."

ip="${1:-$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++)if($i=="src"){print $(i+1);exit}}')}"
if [ -z "$ip" ]; then
  echo "No network address found. Run: tests/all.sh <your private IP>" >&2
  exit 2
fi
logs=target/test-logs
mkdir -p "$logs"
passed=0 failed=0 skipped=0

run() {
  local name="$1" log
  shift
  log="$logs/$(echo "$name" | tr -c 'a-zA-Z0-9' '-').log"
  printf '%-34s ' "$name"
  if timeout 600 "$@" >"$log" 2>&1; then
    echo PASS
    passed=$((passed + 1))
  else
    echo "FAIL  (see $log)"
    failed=$((failed + 1))
  fi
}
skip() {
  printf '%-34s SKIP  %s\n' "$1" "$2"
  skipped=$((skipped + 1))
}
has() { command -v "$1" >/dev/null 2>&1; }

echo "Testing with address $ip"
run "Rust format" cargo fmt --all --check
run "Rust tests" cargo test --workspace --locked
run "Release build" cargo build --release --locked
if has node; then
  run "Adaptation and predictor" node --test tests/quality.test.js tests/features.test.js
else
  skip "Adaptation and predictor" "install Node.js"
fi

# Browser tests use a private virtual environment.
if [ ! -x .venv/bin/python ]; then python3 -m venv .venv; fi
if ! .venv/bin/python -c 'import playwright' 2>/dev/null; then
  run "Install Playwright" .venv/bin/pip install playwright==1.56.0
fi
export PATH="$PWD/.venv/bin:$PATH"

# Use an installed Chrome or Chromium. Download Playwright's only when there is none.
chrome="${CHROME:-}"
for name in google-chrome google-chrome-stable chromium; do
  [ -n "$chrome" ] && break
  path="$(command -v "$name" || true)"
  case "$path" in "" | /snap/*) ;; *) chrome="$path" ;; esac
done
if [ -n "$chrome" ]; then
  export CHROME="$chrome"
  echo "Using browser $chrome"
else
  run "Install test browser" .venv/bin/playwright install chromium
fi

run "Cast with pairing code" python tests/cast.py "$ip"
run "Cast without code, two viewers" python tests/cast.py "$ip" --no-pin
run "Internet gateway" python tests/cast.py --gateway

run "Test-all-settings mode" env CHROME="$chrome" python tests/sweep.py "$ip"

if has turnserver; then
  run "TURN relay" tests/relay.sh "$ip"
else
  skip "TURN relay" "install coturn"
fi

gst_python="${GST_PYTHON:-/usr/bin/python3}"
if "$gst_python" -c 'import gi, cryptography; gi.require_version("GstWebRTC", "1.0")' 2>/dev/null &&
  has gst-inspect-1.0 && gst-inspect-1.0 webrtcbin >/dev/null 2>&1; then
  # H.264 needs a browser that can decode it; VP8 works everywhere.
  run "Linux sender, VP8" env CHROME="$chrome" python tests/native.py "$ip" --source test --codec vp8
  if [ -n "$chrome" ]; then
    run "Linux sender, H.264" env CHROME="$chrome" python tests/native.py "$ip" --source test --encoder x264enc
  else
    skip "Linux sender, H.264" "install Google Chrome, or set CHROME"
  fi
  if has Xvfb; then
    Xvfb :99 -screen 0 1280x720x24 >/dev/null 2>&1 &
    xvfb=$!
    sleep 2
    run "Linux sender, X11 capture" env DISPLAY=:99 CHROME="$chrome" \
      python tests/native.py "$ip" --source x11 --codec vp8
    kill "$xvfb"
  else
    skip "Linux sender, X11 capture" "install Xvfb"
  fi
else
  skip "Linux sender" "install the GStreamer packages in TESTING.md"
fi

if [ -n "${ANDROID_HOME:-}" ] || [ -f local.properties ]; then
  run "Android build and lint" ./gradlew :apps:android:assembleDebug :apps:android:lintDebug
  run "Android and phone signalling" tests/bridge.sh "$ip"
else
  skip "Android build and signalling" "no Android SDK (GitHub CI runs these)"
fi

echo
echo "$passed passed, $failed failed, $skipped skipped"
[ "$failed" -eq 0 ]
