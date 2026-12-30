#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HOST="traillog-server-production.up.railway.app"
PROXY="railway"
LISTEN="127.0.0.1:18443"

cleanup() {
  if [[ -n "${TOXI_PID:-}" ]]; then
    kill "$TOXI_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

toxiproxy-server >/tmp/toxiproxy.log 2>&1 &
TOXI_PID=$!
sleep 0.5
toxiproxy-cli delete "$PROXY" >/dev/null 2>&1 || true
toxiproxy-cli create --listen "$LISTEN" --upstream "${HOST}:443" "$PROXY"

reset_toxics() {
  toxiproxy-cli toxic remove -n bw_up "$PROXY" >/dev/null 2>&1 || true
  toxiproxy-cli toxic remove -n bw_down "$PROXY" >/dev/null 2>&1 || true
  toxiproxy-cli toxic remove -n lat_up "$PROXY" >/dev/null 2>&1 || true
  toxiproxy-cli toxic remove -n lat_down "$PROXY" >/dev/null 2>&1 || true
  toxiproxy-cli toxic remove -n loss_up "$PROXY" >/dev/null 2>&1 || true
  toxiproxy-cli toxic remove -n loss_down "$PROXY" >/dev/null 2>&1 || true
}

cd "$ROOT"
mkdir -p docs/results

echo "normal"
node tools/netsim/one.mjs normal "https://${HOST}"

echo "low-bandwidth"
reset_toxics
toxiproxy-cli toxic add -n bw_up -t bandwidth -a rate=12 --upstream "$PROXY"
toxiproxy-cli toxic add -n bw_down -t bandwidth -a rate=12 "$PROXY"
node tools/netsim/one.mjs low-bandwidth "https://127.0.0.1:18443"

echo "high-latency"
reset_toxics
toxiproxy-cli toxic add -n lat_up -t latency -a latency=400 -a jitter=50 --upstream "$PROXY"
toxiproxy-cli toxic add -n lat_down -t latency -a latency=400 -a jitter=50 "$PROXY"
node tools/netsim/one.mjs high-latency "https://127.0.0.1:18443"

echo "packet-loss"
reset_toxics
if ! toxiproxy-cli toxic add -n loss_up -t packet_loss -a loss_rate=0.10 --upstream "$PROXY"; then
  toxiproxy-cli toxic add -n loss_up -t slicer -a average_size=512 -a size_variation=128 -a delay=2000 --upstream "$PROXY"
fi
node tools/netsim/one.mjs packet-loss "https://127.0.0.1:18443"

echo "mid-upload-cut"
reset_toxics
node tools/netsim/one.mjs mid-upload-cut "https://${HOST}" --cut

node tools/netsim/merge.mjs
echo "wrote docs/results/netsim.json"
