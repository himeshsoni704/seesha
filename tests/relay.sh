#!/usr/bin/env bash
# Start a throwaway coturn and prove that video plays through the relay alone, using
# the short-lived credentials the gateway generates. Needs coturn and Playwright.
set -eu
ip="$1"
turnserver -n --listening-ip="$ip" --relay-ip="$ip" --listening-port=3478 \
  --use-auth-secret --static-auth-secret=test-only --realm=mira \
  --no-tls --no-dtls --no-cli --log-file=stdout >/tmp/mira-turn.log 2>&1 &
turn=$!
trap 'kill "$turn"' EXIT
sleep 2
MIRA_TURN_SECRET=test-only MIRA_TURN_URLS="turn:$ip:3478?transport=udp" \
  python3 tests/bench.py --relay --seconds 9 --profiles 720:30 --codecs VP8 --out /tmp/mira-relay.csv
grep -q ',True,' /tmp/mira-relay.csv
echo "TURN relay test passed"
