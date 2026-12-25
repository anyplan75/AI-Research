/**
 * 회의실 효율·보안 관련 가짜 시험입니다. API 키와 실제 meeting-room.db는 쓰지 않습니다.
 * 실행: node scripts/test-meeting-efficiency.mjs
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ts = require("typescript");

function transpileLib(basename) {
  const file = path.join(root, "src/lib", basename);
  let source = fs.readFileSync(file, "utf8");
  source = source.replace(/from "@\/lib\/([^"]+)"/g, 'from "./$1.js"');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: file,
  });
  const out = path.join(os.tmpdir(), `meeting-test-${basename}.mjs`);
  fs.writeFileSync(out, outputText, "utf8");
  return out;
}

let passed = 0;
let failed = 0;

function assert(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  OK ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

console.log("=== message-meta ===");
const metaMod = await import(pathToFileURL(transpileLib("message-meta.ts")).href);
const encoded = metaMod.encodeAiMessageContent(
  { ok: false, cancelled: true },
  "호출이 중지되었습니다.",
);
const parsed = metaMod.parseAiMessageContent(encoded);
assert("메타 ok/cancelled", parsed.meta?.ok === false && parsed.meta?.cancelled === true);
assert(
  "문구만으로 실패 판단 안 함",
  metaMod.isUsableAiOpinion("호출에 실패했습니다.라는 예시 문장", { ok: true, cancelled: false }),
);

console.log("=== 안건 구분 (로컬) ===");
function latestAgendaId(messages) {
  let last = 0;
  for (const item of messages) {
    if (item.stage === "round1" && item.role === "user") last = item.id;
  }
  return last;
}
function latestGemini(messages) {
  const agendaId = latestAgendaId(messages);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const item = messages[i];
    if (item.id <= agendaId) continue;
    if (item.stage === "round1" && item.role === "gemini") return item;
  }
  return null;
}
const msgs = [
  { id: 1, stage: "round1", role: "user", content: "a1" },
  { id: 2, stage: "round1", role: "gemini", content: "old" },
  { id: 3, stage: "round1", role: "user", content: "a2" },
  { id: 4, stage: "round1", role: "gemini", content: metaMod.encodeAiMessageContent({ ok: true }, "new") },
];
assert("최근 안건 이후만", metaMod.parseAiMessageContent(latestGemini(msgs).content).visible === "new");

console.log("=== discuss-runner ===");
const runnerMod = await import(pathToFileURL(transpileLib("discuss-runner.ts")).href);
runnerMod.resetDiscussRunnerForTests();
assert("잠금 획득", runnerMod.tryBeginDiscussRun(1, "round1").ok);
assert("중복 차단", !runnerMod.tryBeginDiscussRun(1, "retry_round1").ok);
runnerMod.endDiscussRun(1);
assert("finally 해제", runnerMod.tryBeginDiscussRun(1, "round1").ok);
runnerMod.endDiscussRun(1);

console.log("=== security-filter ===");
const secMod = await import(pathToFileURL(transpileLib("security-filter.ts")).href);
const masked = secMod.maskSecretsInText("api_key=FAKE_TEST_KEY_abcdefghijklmnop");
assert("문서 속 가짜 비밀", masked.includes("[숨김]") && !masked.includes("FAKE_TEST_KEY"));

console.log("=== project-context 잘림 ===");
const pcSource = fs.readFileSync(path.join(root, "src/lib/project-context.ts"), "utf8");
assert("limitCheckedFilesContext 존재", pcSource.includes("limitCheckedFilesContext"));
assert("일부만 포함 안내", pcSource.includes("(일부만 포함됨)"));

const discussRoute = fs.readFileSync(
  path.join(root, "src/app/api/sessions/[id]/discuss/route.ts"),
  "utf8",
);
assert("discuss finally 잠금", discussRoute.includes("finally") && discussRoute.includes("endDiscussRun"));
assert(
  "실패 종합 미저장",
  discussRoute.includes("!result.ok") && discussRoute.includes("DISCUSSION_SUMMARY_HEADER"),
);

console.log("=== 임시 DB ===");
const tmpDb = path.join(os.tmpdir(), `meeting-efficiency-${Date.now()}.db`);
process.env.MEETING_ROOM_DB_PATH = tmpDb;
const dbMod = await import(pathToFileURL(transpileLib("db.ts")).href);
const project = dbMod.createProject({ name: "시험" });
const session = dbMod.createSession({ project_id: project.id, title: "회차" });
const row = dbMod.createMessage({
  session_id: session.id,
  stage: "round1",
  role: "gemini",
  content: encoded,
});
assert("임시 DB 저장", row.id > 0);
fs.unlinkSync(tmpDb);
delete process.env.MEETING_ROOM_DB_PATH;

console.log("=== .dockerignore ===");
const dockerIgnore = fs
  .readFileSync(path.join(root, ".dockerignore"), "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));
for (const need of [".env", "data/", ".mirror-repos/"]) {
  assert(`.dockerignore ${need}`, dockerIgnore.some((line) => line.includes(need)));
}

console.log("=== AI API 인증 (정적 점검) ===");
const routes = [];
function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full);
    else if (name === "route.ts") routes.push(full);
  }
}
walk(path.join(root, "src/app/api"));
const aiRoutes = routes.filter((file) => {
  const text = fs.readFileSync(file, "utf8");
  return /callAiProvider|callProvidersRound1|callAllProvidersReview|runJointReview/.test(text);
});
for (const file of aiRoutes) {
  const rel = path.relative(root, file);
  const text = fs.readFileSync(file, "utf8");
  const hasAppAuth = /requireAuth|getSessionUser|authorize\s*\(/.test(text);
  assert(`${rel}: 앱 로그인 없음`, !hasAppAuth);
}
console.log(
  `  → AI 호출 라우트 ${aiRoutes.length}개. middleware 없으면 같은 네트워크에서 호출 가능할 수 있음.`,
);

console.log(`\n합계: ${passed} 통과, ${failed} 실패`);
if (failed > 0) process.exit(1);