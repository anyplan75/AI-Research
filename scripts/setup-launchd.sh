#!/bin/bash
# 맥미니에서 회의실을 로그인 뒤에도 켜 두기 위한 launchd 등록 스크립트입니다.
# 사용법: ./scripts/setup-launchd.sh
# 포트 3456이 이미 쓰이면 Docker를 끄지 않고, 그 사실만 알린 뒤 멈춥니다.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PLIST_NAME="com.meetingroom.app.plist"
PLIST_PATH="${HOME}/Library/LaunchAgents/${PLIST_NAME}"
LOG_DIR="${ROOT_DIR}/data/logs"
LABEL="com.meetingroom.app"

mkdir -p "${LOG_DIR}"
mkdir -p "${HOME}/Library/LaunchAgents"

# 3456을 누가 쓰는지 확인합니다. 값은 출력하지 않습니다.
if command -v lsof >/dev/null 2>&1; then
  if lsof -nP -iTCP:3456 -sTCP:LISTEN >/dev/null 2>&1; then
    echo "포트 3456이 이미 사용 중입니다. Docker 등이 켜져 있을 수 있습니다."
    echo "사용자 확인 없이 Docker를 끄지 않습니다. launchd 등록을 멈춥니다."
    exit 2
  fi
fi

cd "${ROOT_DIR}"
npm run build

NPM_BIN="$(command -v npm)"
NODE_BIN="$(command -v node)"
PATH_VALUE="$(dirname "${NODE_BIN}"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"

cat > "${PLIST_PATH}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>WorkingDirectory</key>
  <string>${ROOT_DIR}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NPM_BIN}</string>
    <string>run</string>
    <string>start</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/meeting-room.out.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/meeting-room.err.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${PATH_VALUE}</string>
    <key>NODE_ENV</key>
    <string>production</string>
    <key>PORT</key>
    <string>3456</string>
    <key>HOSTNAME</key>
    <string>0.0.0.0</string>
  </dict>
</dict>
</plist>
EOF

# 이미 올라가 있으면 먼저 내린 뒤 다시 올립니다. 비밀 키는 plist에 넣지 않습니다.
launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$(id -u)" "${PLIST_PATH}"
launchctl enable "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true

echo "launchd 등록 완료: ${LABEL}"
echo "로그 폴더: data/logs/"
