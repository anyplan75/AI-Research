import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // better-sqlite3는 네이티브 모듈이라 서버에서 그대로 불러옵니다.
  serverExternalPackages: ["better-sqlite3"],
  // 개발 서버를 127.0.0.1이나 사설망 주소로 열 때도 화면 동작이 막히지 않게 합니다.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
