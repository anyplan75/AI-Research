# 맥미니 Apple Silicon(arm64)에서 회의실을 돌리기 위한 이미지입니다.
# 비밀 키는 이미지에 넣지 않고, 실행할 때 환경 변수로만 전달합니다.

FROM node:22-bookworm-slim

# git·ca-certificates: 저장소 미러링, python3/make/g++: better-sqlite3 빌드에 필요합니다.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 의존성만 먼저 설치해 이후 빌드를 빠르게 합니다.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# 이미지 빌드 때는 키가 없어도 됩니다.
RUN npm run build

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=43800

EXPOSE 43800

# 컨테이너 안에서도 0.0.0.0:43800으로 엽니다.
CMD ["npm", "run", "start"]
