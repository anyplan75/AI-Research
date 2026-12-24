# 3사 AI 합동 회의실

맥미니 Tailscale 사설망에서 Gemini, ChatGPT, Claude와 함께 회의하기 위한 웹 앱입니다. 지금은 3단계로, GitHub 코드를 불러와 Diff 기반 합동 검토를 할 수 있습니다.

## 실행

1. `.env.example`을 복사해 `.env.local`을 만들고 키 값을 넣습니다. 키 값은 깃허브에 올리지 않습니다.
2. `npm install`
3. `npm run dev` — 브라우저에서 `http://localhost:3456` 을 엽니다.

개발 서버와 운영 서버는 호스트 `0.0.0.0`, 포트 `3456`에서 열립니다.

자세한 구조는 `전체구조안내서.md`를 보세요.
