# First boot only. /etc/satisfactory.env is written before this runs.
set -euxo pipefail
. /etc/satisfactory.env
export DEBIAN_FRONTEND=noninteractive
export PATH=$PATH:/snap/bin

# 4 GB swap: 8 GB of RAM is tight for a large factory.
if [ ! -f /swapfile ]; then
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
swapon -a || true

dpkg --add-architecture i386
add-apt-repository -y multiverse
apt-get update
echo steam steam/question select "I AGREE" | debconf-set-selections
echo steam steam/license note '' | debconf-set-selections
apt-get install -y steamcmd lib32gcc-s1 unzip curl jq
snap install aws-cli --classic || true

# Helper scripts (static files from the repo).
install -m 755 /dev/stdin /usr/local/bin/sat-idle   <<'IDLE_EOF'
@@IDLE@@
IDLE_EOF
install -m 755 /dev/stdin /usr/local/bin/sat-backup <<'BACKUP_EOF'
@@BACKUP@@
BACKUP_EOF
install -m 755 /dev/stdin /usr/local/bin/sat-dns    <<'DNS_EOF'
@@DNS@@
DNS_EOF

# Restore saves from S3 (empty on the very first deploy).
su - ubuntu -c "mkdir -p /home/ubuntu/.config/Epic/FactoryGame/Saved/SaveGames"
su - ubuntu -c "aws s3 sync s3://$SAVE_BUCKET/saves/ /home/ubuntu/.config/Epic/FactoryGame/Saved/SaveGames/ --only-show-errors" || true

# Install the game. Run as ubuntu: Valve advises against running steamcmd as root.
# The first steamcmd run only updates itself and then fails an install with
# "Missing configuration", so update first and retry. A failed install is not fatal:
# satisfactory.service runs the update again on every start.
su - ubuntu -c "/usr/games/steamcmd +quit" || true
for try in 1 2 3; do
  su - ubuntu -c "/usr/games/steamcmd +force_install_dir /home/ubuntu/satisfactory +login anonymous +app_update 1690800 $STEAM_BETA validate +quit" && break
  sleep 10
done

cat > /etc/systemd/system/satisfactory.service <<EOF2
[Unit]
Description=Satisfactory dedicated server
Wants=network-online.target
After=network-online.target sat-dns.service

[Service]
User=ubuntu
Environment=LD_LIBRARY_PATH=./linux64
WorkingDirectory=/home/ubuntu/satisfactory
# Update on every start: clients update themselves, the server must match.
ExecStartPre=-/usr/games/steamcmd +force_install_dir /home/ubuntu/satisfactory +login anonymous +app_update 1690800 $STEAM_BETA validate +quit
ExecStart=/home/ubuntu/satisfactory/FactoryServer.sh -unattended
ExecStopPost=-/usr/local/bin/sat-backup
TimeoutStartSec=900
Restart=on-failure
KillSignal=SIGINT

[Install]
WantedBy=multi-user.target
EOF2

cat > /etc/systemd/system/sat-dns.service <<'EOF2'
[Unit]
Description=Update game DNS record
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/sat-dns
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF2

for t in backup:30min:ubuntu idle:1min:root; do
  IFS=: read -r n every user <<<"$t"
  cat > /etc/systemd/system/sat-$n.service <<EOF2
[Service]
Type=oneshot
User=$user
ExecStart=/usr/local/bin/sat-$n
EOF2
  cat > /etc/systemd/system/sat-$n.timer <<EOF2
[Timer]
OnBootSec=$every
OnUnitActiveSec=$every
[Install]
WantedBy=timers.target
EOF2
done

systemctl daemon-reload
systemctl enable --now sat-dns.service satisfactory.service sat-backup.timer sat-idle.timer
