<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

# 에이전트 안내

## 포트

- 원본은 `/Users/anyplan/Dev/포트배정.md` 입니다.
- 이 앱 대역은 **43800–43899** 입니다. 여는 번호: 회의실 43800.
- 다른 앱 번호를 쓰지 않습니다.
- 3000·5173·8080·9000처럼 다른 회사 앱이 흔히 쓰는 번호와, 다른 우리 앱 번호는 쓰지 않습니다.

시작 시 이 파일과 `작업인계.md`를 읽고, `작업일지.md`는 맨 위 2~3개만 본다. `전체구조안내서.md`는 필요한 절만 본다.

- 설명과 주석은 쉬운 한국어로 쓴다.
- 비밀 키는 코드에 넣지 않는다. `.env.local`만 사용하고, 키 값을 출력하지 않는다.
- 모델 이름은 `src/lib/ai-config.ts`에서만 바꾼다.
- DB 파일은 `./data/meeting-room.db`이다. `data/`, `.env*`, `.mirror-repos/`는 깃허브에 올리지 않는다.
- 개발·운영 서버는 `0.0.0.0:43800`이다.
- 아이폰·아이패드·맥 앱은 `apple/MeetingRoom.xcodeproj`이다. 기존 회의실 웹을 감싸고, 서버 주소만 앱에서 바꾼다.
- 단가는 `src/lib/pricing.ts`에서만 바꾼다. 모델 이름과 맞춘다.
- Docker 이미지에 `.env.local`과 키를 넣지 않는다. 실행 때 환경으로만 전달한다.
- DB 백업은 `scripts/backup-db.sh`를 쓴다.
- 그록빌드 명령은 `.env.local`의 `GROKBUILD_CMD`를 읽고, 없거나 실행 파일이 없으면 `/Users/anyplan/.local/bin/agent`를 쓴다. 키 값은 코드에 넣지 않는다.
- 작업 브랜치만 push하고 main/master 직접 push는 막는다.
- 프로젝트마다 실제 작업 폴더 `work_dir`를 둘 수 있다. `[승인 및 반영]`은 GitHub PR을 만들지 않고 그 작업 폴더에 최종 지시문을 직접 적용한다. 미저장 파일이 있으면 덮어쓰지 않고 멈춘다.
- launchd 등록 전에 포트 43800이 쓰이면 Docker를 끄지 않는다.
- 역할 지시문은 `src/lib/prompts.ts`에만 두고, 화면 코드로 내보내지 않는다.
- 1차 분석은 덮어쓰지 않는다. 교차분석은 `cross_discuss` 단계로 시간순 저장한다. 기본 1회, 추가 1회까지만 한다.
- 오래 걸리는 작업은 화면 위에 쉬운 한국어 상태를 보여 준다. 끝나면 완료로 바꾸고, 실패하면 실패 문구를 남긴다.
- GitHub 토큰은 `.env.local`의 `GITHUB_TOKEN`만 사용하고, 로그와 화면에 값을 남기지 않는다.
- 로컬 반영은 GitHub PR을 만들지 않는다. 최종 지시문에는 기존 DB 데이터와 NAS 파일 삭제·덮어쓰기 금지를 항상 넣는다.
- 미러 저장소는 `REPOS_BASE_DIR` 아래(기본 `.mirror-repos/`)에만 둔다.
- `node_modules`, 빌드 산출물, 긴 로그 전체는 읽지 않는다.

## 비밀 열쇠 위치와 제미나이 키 교체

- API 키는 맥미니 Dev 폴더의 `/Users/anyplan/Dev/.pass` 파일에 들어 있습니다.
- 키 값은 코드·문서·채팅·로그·깃허브에 적지 않습니다. 필요할 때만 그 파일에서 읽어 이 프로젝트의 비밀 파일(`.env`, `.env.local`, 비밀암호 파일 등)에 넣습니다.
- 기존 제미나이(Gemini) API 키가 바뀌었습니다. 이 프로젝트가 `GEMINI_API_KEY` 또는 제미나이를 쓰면, 예전 키를 그대로 두지 말고 `.pass`의 새 제미나이 키로 교체합니다.
- 클라우드 비밀 저장소(Firebase Secret 등)에 제미나이 키가 있으면 거기도 새 키로 바꿉니다.
