#!/usr/bin/env bash
set -euo pipefail

EC2_USER="admin"
EC2_HOST="56.69.211.171"
SSH_KEY="/Users/marcus/Documents/cronserver.pem"
REMOTE_DIR="/home/admin/life_journey"

echo "1/4 Syncing life_journey to AWS EC2 ($EC2_USER@$EC2_HOST:$REMOTE_DIR)..."
ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" "mkdir -p $REMOTE_DIR"
rsync -az --delete \
  --exclude=".git" \
  --exclude="scratch" \
  --exclude=".DS_Store" \
  --exclude="*.orig" \
  --exclude="*.patch" \
  --exclude=".venv_analytics" \
  --exclude="analytics_data" \
  --exclude="__pycache__" \
  --exclude="*.pt" \
  --exclude="node_modules" \
  --exclude="market_insights_src/dist" \
  -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
  ./ "$EC2_USER@$EC2_HOST:$REMOTE_DIR/"

if [ -f .env ]; then
  echo "2/4 Uploading .env to AWS EC2..."
  scp -i "$SSH_KEY" -o StrictHostKeyChecking=no .env "$EC2_USER@$EC2_HOST:$REMOTE_DIR/.env"
  ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" "chmod 600 $REMOTE_DIR/.env"
fi

echo "3/4 Syncing Python analytics venv on AWS EC2..."
ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" "
  set -e
  cd $REMOTE_DIR
  VENV_DIR=\"$REMOTE_DIR/.venv_analytics\"
  REQ_FILE=\"$REMOTE_DIR/analytics_engine/requirements.txt\"
  STAMP_FILE=\"\$VENV_DIR/.req_sha256\"

  if [ ! -x \"\$VENV_DIR/bin/python3\" ]; then
    echo 'Creating .venv_analytics...'
    python3 -m venv \"\$VENV_DIR\"
  fi

  REQ_HASH=\$(sha256sum \"\$REQ_FILE\" | awk '{print \$1}')
  CUR_HASH=\$(cat \"\$STAMP_FILE\" 2>/dev/null || true)

  if [ \"\$REQ_HASH\" != \"\$CUR_HASH\" ]; then
    echo 'Installing analytics_engine/requirements.txt...'
    \"\$VENV_DIR/bin/python3\" -m pip install --no-cache-dir --upgrade pip
    \"\$VENV_DIR/bin/python3\" -m pip install --no-cache-dir -r \"\$REQ_FILE\"
    echo \"\$REQ_HASH\" > \"\$STAMP_FILE\"
  else
    echo 'Analytics venv requirements up to date (hash matched).'
  fi

  \"\$VENV_DIR/bin/python3\" -c \"import numpy, onnxruntime, cv2, imageio_ffmpeg; print('Analytics runtime OK:', onnxruntime.__version__, imageio_ffmpeg.get_ffmpeg_exe())\"
"

echo "4/4 Starting/restarting PM2 service life_journey (Port 8082)..."
ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" "
  export PATH=\$PATH:/usr/local/bin:~/.nvm/versions/node/\$(ls ~/.nvm/versions/node 2>/dev/null | tail -n 1)/bin
  cd $REMOTE_DIR
  PORT=8082 NODE_ENV=production pm2 describe life_journey >/dev/null 2>&1 \
    && PORT=8082 NODE_ENV=production pm2 restart life_journey --update-env \
    || PORT=8082 NODE_ENV=production pm2 start server.js --name life_journey
  pm2 save
"

echo "✅ Deployed life_journey (Port 8082) to AWS EC2 ($EC2_HOST)!"
