/**
 * 회의실 효율·보안 관련 가짜 시험입니다. API 키 없이 돌아갑니다.
 * 실행: node scripts/test-meeting-efficiency.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.join(import.meta.dirname, "..");

function loadSecurityFilter() {
  const ts = require("typescript");
  const file = path.join(root, "src/lib/security-filter.ts");
  const source = fs.readFileSync(file, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  });
  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", outputText);
  fn(mod.exports, require, mod);
  return mod.exports;
}

const security = loadSecurityFilter();

let passed = 0;
let failed = 0;

function ok(name) {
  passed += 1;
  console.log(`OK  ${name}`);
}

function bad(name, detail) {
  failed += 1;
  console.error(`FAIL ${name}: ${detail}`);
}

const envBlock = security.inspectRelativePath(".env.local");
if (envBlock.blocked && envBlock.reason) {
  ok("security-filter .env.local 차단");
} else {
  bad("security-filter .env.local 차단", JSON.stringify(envBlock));
}

const fakeKey = security.inspectRelativePath("config/api-key.pem");
if (fakeKey.blocked) {
  ok("security-filter .pem 차단");
} else {
  bad("security-filter .pem 차단", JSON.stringify(fakeKey));
}

const secretName = security.inspectRelativePath("credentials.json");
if (secretName.blocked) {
  ok("security-filter credential 이름 차단");
} else {
  bad("security-filter credential 이름 차단", JSON.stringify(secretName));
}

function clipMiddle(text, head, tail) {
  const trimmed = text.trim();
  if (trimmed.length <= head + tail + 40) return trimmed;
  return `${trimmed.slice(0, head)}\n\n…(중간 생략)…\n\n${trimmed.slice(-tail)}`;
}
const long = `${"가".repeat(2000)} src/app/page.tsx`;
const clipped = clipMiddle(long, 600, 400);
if (clipped.includes("중간 생략") && clipped.includes("page.tsx")) {
  ok("의견 줄이기 가짜 시험");
} else {
  bad("의견 줄이기", `len=${clipped.length}`);
}

const dockerIgnore = fs.readFileSync(path.join(root, ".dockerignore"), "utf8");
for (const token of ["data", ".mirror-repos", ".env"]) {
  if (dockerIgnore.includes(token)) {
    ok(`.dockerignore ${token} 제외`);
  } else {
    bad(".dockerignore", `${token} 없음`);
  }
}

console.log("\n[참고] 3456 포트 인증: middleware 없음 → 같은 네트워크면 로그인 없이 API 호출 가능(Tailscale·방화벽으로 제한 필요)");
console.log("[참고] .meeting-sync.json: 미러 폴더 자동 생성 메타, 깃에 넣지 않음(.mirror-repos/data 제외)");

console.log(`\n합계: 성공 ${passed}, 실패 ${failed}`);
process.exit(failed > 0 ? 1 : 0);