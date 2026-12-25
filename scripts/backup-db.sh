#!/bin/bash
# SQLite 회의 기록 파일을 날짜별로 복사하고, 최근 30일만 남깁니다.
# 사용법: ./scripts/backup-db.sh

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC_DB="${ROOT_DIR}/data/meeting-room.db"
BACKUP_DIR="${ROOT_DIR}/data/backups"
# 한국 날짜로 파일 이름을 붙입니다.
DAY_STAMP="$(TZ=Asia/Seoul date +%Y%m%d)"
DEST_DB="${BACKUP_DIR}/meeting-room-${DAY_STAMP}.db"

mkdir -p "${BACKUP_DIR}"

if [ ! -f "${SRC_DB}" ]; then
  echo "백업할 DB가 없습니다: data/meeting-room.db"
  exit 1
fi

cp "${SRC_DB}" "${DEST_DB}"
echo "백업 완료: data/backups/meeting-room-${DAY_STAMP}.db"

# 30일이 지난 백업 파일만 지웁니다.
find "${BACKUP_DIR}" -type f -name 'meeting-room-*.db' -mtime +30 -print -delete
