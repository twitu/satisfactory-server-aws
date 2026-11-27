#!/bin/bash
# Runs every minute (sat-idle.timer). Stops the instance after IDLE_MINUTES with no players.
# Player count comes from the local HTTPS API. If the API fails, fall back to the packet rate.
set -u
export PATH=$PATH:/snap/bin
. /etc/satisfactory.env
STATE=/var/lib/sat-idle
mkdir -p "$STATE"
now=$(date +%s)
[ -f "$STATE/last_active" ] || echo "$now" > "$STATE/last_active"

players() {
  local tok
  tok=$(curl -sk --max-time 5 -X POST https://127.0.0.1:7777/api/v1 \
    -H 'Content-Type: application/json' \
    -d '{"function":"PasswordlessLogin","data":{"minimumPrivilegeLevel":"Client"}}' \
    | jq -r '.data.authenticationToken // empty') || return 1
  [ -n "$tok" ] || return 1
  curl -sk --max-time 5 -X POST https://127.0.0.1:7777/api/v1 \
    -H "Authorization: Bearer $tok" -H 'Content-Type: application/json' \
    -d '{"function":"QueryServerState"}' \
    | jq -r '.data.serverGameState.numConnectedPlayers // empty'
}

active=0
n=$(players 2>/dev/null || true)
# Packet rate is read on every run. A player count of 0 only counts as idle if traffic is also low.
iface=$(ip -o route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}')
pk=$(cat "/sys/class/net/$iface/statistics/rx_packets")
prev=$(cat "$STATE/rx" 2>/dev/null || echo "$pk")
echo "$pk" > "$STATE/rx"
pps=$(( (pk - prev) / 60 ))
[[ "$n" =~ ^[0-9]+$ ]] && [ "$n" -gt 0 ] && active=1
[ "$pps" -ge 10 ] && active=1
echo "players=${n:-api-failed} pps=$pps active=$active"

if [ "$active" = 1 ]; then echo "$now" > "$STATE/last_active"; exit 0; fi

idle=$(( now - $(cat "$STATE/last_active") ))
# last_active survives a stop. Count idle time from this boot, not from the last run.
up=$(cut -d. -f1 /proc/uptime)
[ "$idle" -gt "$up" ] && idle=$up
if [ "$idle" -ge $(( IDLE_MINUTES * 60 )) ]; then
  echo "Idle for $idle s. Final backup, then stop."
  /usr/local/bin/sat-backup || true
  TOKEN=$(curl -s -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')
  ID=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/instance-id)
  aws ec2 stop-instances --region "$AWS_REGION" --instance-ids "$ID"
fi
