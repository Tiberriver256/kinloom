#!/usr/bin/env bash
set -euo pipefail

# Opt-in Linux kernel netem loopback smoke harness for Kinloom record clients.
# Dry-run by default: requires explicit --apply and CAP_NET_ADMIN (or root).
# Always registers an unconditional EXIT trap before modifying dev lo so
# loopback networking is never left impaired.

APPLY=0
DELAY="50ms"
JITTER="10ms"
LOSS="2%"
SMOKE_CMD=""

usage() {
  cat <<'EOF'
Usage: scripts/netem-loopback-smoke.sh [--apply] [--delay 50ms] [--jitter 10ms] [--loss 2%] [--cmd "..."]

Safe opt-in Linux `tc qdisc ... netem` loopback smoke harness.
Without --apply, prints the planned commands and exits 0 without touching dev lo.

Options:
  --apply          Apply netem qdisc to dev lo (requires Linux + tc + CAP_NET_ADMIN)
  --delay VALUE    Base latency added to lo (default: 50ms)
  --jitter VALUE   Latency jitter added to lo (default: 10ms)
  --loss VALUE     Packet loss percentage on lo (default: 2%)
  --cmd COMMAND    Smoke command to execute while netem is active
                   (default: npx vitest run packages/cli/src/commands/records/testing/netem.test.ts)
  -h, --help       Show this help text
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply)
      APPLY=1
      shift
      ;;
    --delay)
      DELAY="${2:-}"
      shift 2
      ;;
    --jitter)
      JITTER="${2:-}"
      shift 2
      ;;
    --loss)
      LOSS="${2:-}"
      shift 2
      ;;
    --cmd)
      SMOKE_CMD="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ -z "$SMOKE_CMD" ]]; then
  SMOKE_CMD="npx vitest run packages/cli/src/commands/records/testing/netem.test.ts"
fi

TC_ARGS=(qdisc replace dev lo root netem delay "$DELAY" "$JITTER" loss "$LOSS")

if [[ "$APPLY" -ne 1 ]]; then
  echo "[dry-run] Would require Linux + tc + CAP_NET_ADMIN and execute:"
  echo "  trap 'tc qdisc del dev lo root 2>/dev/null || true' EXIT INT TERM"
  echo "  tc ${TC_ARGS[*]}"
  echo "  $SMOKE_CMD"
  echo "Re-run with --apply to modify loopback qdisc."
  exit 0
fi

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "Error: netem loopback smoke harness requires Linux (detected: $(uname -s))." >&2
  exit 1
fi

if ! command -v tc >/dev/null 2>&1; then
  echo "Error: 'tc' (iproute2) was not found on PATH." >&2
  exit 1
fi

has_cap_net_admin() {
  if [[ "$(id -u)" -eq 0 ]]; then
    return 0
  fi
  if [[ -r /proc/self/status ]]; then
    local cap_eff
    cap_eff="$(awk '/^CapEff:/ { print $2 }' /proc/self/status 2>/dev/null || true)"
    if [[ -n "$cap_eff" ]]; then
      # CAP_NET_ADMIN is bit 12 (0x1000).
      if (( (16#$cap_eff & 0x1000) != 0 )); then
        return 0
      fi
    fi
  fi
  return 1
}

if ! has_cap_net_admin; then
  echo "Error: CAP_NET_ADMIN (or root) is required to run 'tc qdisc ... dev lo root netem'." >&2
  exit 1
fi

cleanup() {
  tc qdisc del dev lo root 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "[netem] Applying: tc ${TC_ARGS[*]}"
tc "${TC_ARGS[@]}"
tc qdisc show dev lo

echo "[netem] Running smoke command: $SMOKE_CMD"
bash -lc "$SMOKE_CMD"
echo "[netem] Smoke command finished; EXIT trap will restore dev lo."
