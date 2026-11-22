#!/bin/bash
# Sync save files to S3 every 30 min and before stop. A save of the same name is overwritten.
# No --delete: saves removed in game stay in S3.
export PATH=$PATH:/snap/bin
. /etc/satisfactory.env
SAVES=/home/ubuntu/.config/Epic/FactoryGame/Saved/SaveGames
[ -d "$SAVES" ] && aws s3 sync "$SAVES" "s3://$SAVE_BUCKET/saves/" --only-show-errors
