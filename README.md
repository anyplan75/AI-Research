# 3사 AI 합동 회의실

맥미니 Tailscale 사설망에서 Gemini, ChatGPT, Claude와 함께 회의하기 위한 웹 앱입니다. 화면은 어두운 4단계 작업 공간이고, GitHub 저장소 목록 또는 로컬 폴더로 프로젝트를 연결할 수 있습니다.

## 실행

1. `.env.example`을 복사해 `.env.local`을 만들고 키 값을 넣습니다. 키 값은 깃허브에 올리지 않습니다.
2. `npm install`
3. `npm run dev` — 브라우저에서 `http://localhost:43800` 을 엽니다.

개발 서버와 운영 서버는 호스트 `0.0.0.0`, 포트 `43800`에서 열립니다.

맥미니를 다시 켠 뒤에도 회의실을 유지하려면 `docker compose up -d --build`를 실행합니다. `.env.local`은 이미지에 넣지 않고 실행할 때만 넘깁니다. DB 백업은 `./scripts/backup-db.sh`입니다.

Docker 없이 맥미니에서 직접 켜 두려면 `./scripts/setup-launchd.sh`를 실행합니다. 포트 43800이 이미 쓰이면 Docker를 끄지 않고 등록을 멈춥니다. 그록빌드 실행 명령은 `.env.local`의 `GROKBUILD_CMD`에만 넣습니다.

아이폰·아이패드·맥에서는 `apple/MeetingRoom.xcodeproj`를 열어 실행합니다. 앱은 기존 회의실 웹을 그대로 보여 주고, 기본 주소는 맥미니 Tailscale 이름 `http://juns-macmini.tail894959.ts.net:43800`입니다. 오른쪽 위 톱니에서 주소를 바꿀 수 있습니다.

자세한 구조는 `전체구조안내서.md`를 보세요.
