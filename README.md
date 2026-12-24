# 3사 AI 합동 회의실

맥미니 Tailscale 사설망에서 Gemini, ChatGPT, Claude와 함께 회의하기 위한 웹 앱입니다. 지금은 4단계로, 사용량·예상 비용을 보고 Docker로 회의실을 유지할 수 있습니다.

## 실행

1. `.env.example`을 복사해 `.env.local`을 만들고 키 값을 넣습니다. 키 값은 깃허브에 올리지 않습니다.
2. `npm install`
3. `npm run dev` — 브라우저에서 `http://localhost:3456` 을 엽니다.

개발 서버와 운영 서버는 호스트 `0.0.0.0`, 포트 `3456`에서 열립니다.

맥미니를 다시 켠 뒤에도 회의실을 유지하려면 `docker compose up -d --build`를 실행합니다. `.env.local`은 이미지에 넣지 않고 실행할 때만 넘깁니다. DB 백업은 `./scripts/backup-db.sh`입니다.

자세한 구조는 `전체구조안내서.md`를 보세요.
