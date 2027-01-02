#!/bin/bash
# 맥미니에서 회의실을 로그인 뒤에도 켜 두기 위한 launchd 등록 스크립트입니다.
# 사용법: ./scripts/setup-launchd.sh
# 재부팅·로그인 뒤 자동으로 켜지고, 서버가 죽으면 launchd가 다시 켭니다(KeepAlive).
# 이 폴더에서 손으로 켠 서버는 새 서버를 올리기 직전에 끕니다.
# 포트 43800을 Docker 등 다른 프로그램이 쓰면 끄지 않고, 그 사실만 알린 뒤 멈춥니다.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PLIST_NAME="com.meetingroom.app.plist"
PLIST_PATH="${HOME}/Library/LaunchAgents/${PLIST_NAME}"
LOG_DIR="${ROOT_DIR}/data/logs"
LABEL="com.meetingroom.app"

mkdir -p "${LOG_DIR}"
mkdir -p "${HOME}/Library/LaunchAgents"

cd "${ROOT_DIR}"
npm run build

# 이미 올라가 있으면 먼저 내립니다. KeepAlive가 다시 켜지 않게 등록부터 뺍니다.
launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
sleep 1

# 43800을 누가 쓰는지 확인합니다.
# 이 폴더에서 손으로 켠 회의실 서버(npm start)만 끄고, Docker 등 다른 프로그램이면 멈춥니다.
for PID in $(lsof -nP -tiTCP:43800 -sTCP:LISTEN 2>/dev/null || true); do
  PID_CWD="$(lsof -a -p "${PID}" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)"
  if [ "${PID_CWD}" != "${ROOT_DIR}" ]; then
    echo "포트 43800을 이 폴더 밖의 프로그램(pid ${PID})이 쓰고 있습니다. Docker 등이 켜져 있을 수 있습니다."
    echo "사용자 확인 없이 Docker를 끄지 않습니다. launchd 등록을 멈춥니다."
    exit 2
  fi
  PARENT_PID="$(ps -o ppid= -p "${PID}" 2>/dev/null | tr -d ' ' || true)"
  echo "손으로 켠 회의실 서버(pid ${PID})를 끕니다."
  kill "${PID}" 2>/dev/null || true
  if [ -n "${PARENT_PID}" ] && [ "${PARENT_PID}" != "1" ] && ps -o command= -p "${PARENT_PID}" | grep -q "npm"; then
    kill "${PARENT_PID}" 2>/dev/null || true
  fi
done

for _ in $(seq 1 20); do
  lsof -nP -iTCP:43800 -sTCP:LISTEN >/dev/null 2>&1 || break
  sleep 0.5
done
if lsof -nP -iTCP:43800 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "포트 43800이 비지 않습니다. launchd 등록을 멈춥니다."
  exit 2
fi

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
  <key>ThrottleInterval</key>
  <integer>10</integer>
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
    <string>43800</string>
    <key>HOSTNAME</key>
    <string>0.0.0.0</string>
  </dict>
</dict>
</plist>
EOF

# 비밀 키는 plist에 넣지 않습니다. 서버가 .env.local을 직접 읽습니다.
launchctl bootstrap "gui/$(id -u)" "${PLIST_PATH}"
launchctl enable "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true

echo "launchd 등록 완료: ${LABEL}"
echo "로그 폴더: data/logs/"
