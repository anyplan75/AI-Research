/**
 * 최종 지시문을 프로젝트 작업 폴더에 직접 반영합니다.
 * GitHub PR, 작업 브랜치 push, 스쿼시 병합은 하지 않습니다.
 * 미저장 파일이 있으면 덮어쓰지 않고 멈춥니다.
 */

import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  createRun,
  getLatestRun,
  getProject,
  getRun,
  getSession,
  listRuns,
  updateRun,
  updateSession,
  type Run,
  type Session,
} from "@/lib/db";
import { maskSecrets } from "@/lib/git-sync";
import {
  hasGrokBuildCmd,
  resolveGrokBuildParts,
} from "@/lib/grok-runner";
import {
  assertWorkDirMatchesProject,
  resolveSafeWorkDir,
} from "@/lib/merge-sync";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 60_000;
const LOG_LIMIT = 80_000;
const runningJobs = new Set<number>();

export const DIRTY_APPLY_MESSAGE =
  "작업 폴더에 저장되지 않은 수정 파일이 있어 반영을 멈췄습니다. 먼저 저장하거나 정리한 뒤 다시 눌러 주세요.";

export const LOCAL_APPLY_SAFETY_RULES = `
## 반드시 지킬 안전 규칙
- 기존 DB 데이터와 NAS 파일을 삭제하거나 덮어쓰지 않습니다.
- 스키마를 바꿔야 하면 반영 전에 DB 파일을 백업합니다.
- 비밀 키, 비밀번호, 토큰 값은 코드에 넣지 않습니다.
- 다른 프로젝트 폴더와 회의실 기록은 수정하지 않습니다.
- GitHub Pull Request를 만들거나 원격 저장소에 올리지 않습니다.
`.trim();

export type LocalApplyView = {
  run: Run | null;
  session: Session;
  canApply: boolean;
  canRollback: boolean;
  safetyTag: string | null;
  report: string | null;
  missingCommand: boolean;
};

type SafetyRecord = {
  sessionId: number;
  projectId: number;
  workDir: string;
  sha: string;
  tag: string;
  createdAt: string;
};

function clipLog(text: string): string {
  const masked = maskSecrets(text);
  if (masked.length <= LOG_LIMIT) return masked;
  return `${masked.slice(masked.length - LOG_LIMIT)}\n...(로그가 길어 뒷부분만 남깁니다.)`;
}

function safetyDir(): string {
  const dir = path.join(process.cwd(), "data", "local-apply");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safetyPath(sessionId: number): string {
  return path.join(safetyDir(), `session-${sessionId}.json`);
}

function readSafety(sessionId: number): SafetyRecord | null {
  const file = safetyPath(sessionId);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as SafetyRecord;
  } catch {
    return null;
  }
}

function writeSafety(record: SafetyRecord): void {
  fs.writeFileSync(safetyPath(record.sessionId), JSON.stringify(record, null, 2));
}

async function runGit(args: string[], cwd: string): Promise<string> {
  try {
    const result = await execFileAsync("git", args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return (result.stdout ?? "").toString();
  } catch (error) {
    const err = error as { stderr?: string; message?: string };
    throw new Error(maskSecrets(`${err.stderr ?? ""} ${err.message ?? ""}`.trim() || "git 명령을 실행하지 못했습니다."));
  }
}

async function runCmd(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

export function ensureSafetyRules(prompt: string): string {
  const text = prompt.trim();
  if (text.includes("기존 DB 데이터와 NAS 파일")) return text;
  return `${text}\n\n${LOCAL_APPLY_SAFETY_RULES}`;
}

/** 안전 규칙 문구의 '스키마'는 빼고, 실제 스키마 변경만 봅니다. */
function looksLikeSchemaChange(prompt: string): boolean {
  const stripped = prompt
    .split(LOCAL_APPLY_SAFETY_RULES)
    .join("")
    .replace(/스키마를 바꿔야 하면 반영 전에 DB 파일을 백업합니다\.?/g, "");
  return /스키마|schema|ALTER TABLE|CREATE TABLE|마이그레이션|migration/i.test(stripped);
}

type ApplyPorts = {
  backendPort: number;
  frontendPort: number;
};

/** 기본은 8000·3000입니다. 시험 폴더만 .meeting-apply.json으로 다른 번호를 쓸 수 있습니다. */
function readApplyPorts(workDir: string): ApplyPorts {
  const defaults = { backendPort: 8000, frontendPort: 3000 };
  const file = path.join(workDir, ".meeting-apply.json");
  if (!fs.existsSync(file)) return defaults;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as {
      backendPort?: unknown;
      frontendPort?: unknown;
    };
    const backendPort = Number(raw.backendPort);
    const frontendPort = Number(raw.frontendPort);
    return {
      backendPort:
        Number.isInteger(backendPort) && backendPort > 0 && backendPort < 65536
          ? backendPort
          : defaults.backendPort,
      frontendPort:
        Number.isInteger(frontendPort) && frontendPort > 0 && frontendPort < 65536
          ? frontendPort
          : defaults.frontendPort,
    };
  } catch {
    return defaults;
  }
}

function collectDbFiles(root: string): string[] {
  const found: string[] = [];
  const skip = new Set(["node_modules", ".git", ".next", "dist", ".venv", "venv"]);

  function walk(current: string, depth: number) {
    if (depth > 5 || found.length >= 20) return;
    let items: fs.Dirent[] = [];
    try {
      items = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (skip.has(item.name)) continue;
      const full = path.join(current, item.name);
      if (item.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (/\.(db|sqlite|sqlite3)$/i.test(item.name)) found.push(full);
    }
  }

  walk(root, 0);
  return found;
}

function backupDbFiles(workDir: string, sessionId: number): string[] {
  const files = collectDbFiles(workDir);
  if (files.length === 0) return [];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const destDir = path.join(process.cwd(), "data", "db-backups", `session-${sessionId}-${stamp}`);
  fs.mkdirSync(destDir, { recursive: true });
  const copied: string[] = [];
  for (const file of files) {
    const rel = path.relative(workDir, file).replaceAll(path.sep, "__");
    fs.copyFileSync(file, path.join(destDir, rel));
    copied.push(rel);
  }
  return copied;
}

async function porcelain(workDir: string): Promise<string> {
  return (await runGit(["status", "--porcelain"], workDir)).trim();
}

async function currentSha(workDir: string): Promise<string> {
  return (await runGit(["rev-parse", "HEAD"], workDir)).trim();
}

async function makeSafetyPoint(sessionId: number, projectId: number, workDir: string): Promise<SafetyRecord> {
  const sha = await currentSha(workDir);
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\..+$/, "")
    .replace("T", "-");
  const tag = `meeting-safety-s${sessionId}-${stamp}`;
  await runGit(["tag", "-f", tag, sha], workDir);
  const record: SafetyRecord = {
    sessionId,
    projectId,
    workDir,
    sha,
    tag,
    createdAt: new Date().toISOString(),
  };
  writeSafety(record);
  return record;
}

async function rollbackToSafety(sessionId: number): Promise<SafetyRecord> {
  const record = readSafety(sessionId);
  if (!record) {
    throw new Error("되돌릴 직전 안전 지점이 없습니다.");
  }
  if (!fs.existsSync(record.workDir)) {
    throw new Error("작업 폴더를 찾을 수 없어 되돌리지 못했습니다.");
  }
  await runGit(["reset", "--hard", record.sha], record.workDir);
  await runGit(["clean", "-fd"], record.workDir);
  return record;
}

function listPidsOnPort(port: number): number[] {
  try {
    const result = execFileSync(
      "lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { encoding: "utf8" },
    );
    return result
      .split(/\s+/)
      .map((item) => Number(item))
      .filter((item) => Number.isInteger(item) && item > 0);
  } catch {
    return [];
  }
}

function pidCwd(pid: number): string | null {
  try {
    const result = execFileSync(
      "lsof",
      ["-a", "-p", String(pid), "-d", "cwd", "-Fn"],
      { encoding: "utf8" },
    );
    const line = result.split("\n").find((item) => item.startsWith("n"));
    return line ? line.slice(1) : null;
  } catch {
    return null;
  }
}

function isInside(parent: string, target: string): boolean {
  const root = path.resolve(parent);
  const value = path.resolve(target);
  return value === root || value.startsWith(`${root}${path.sep}`);
}

async function stopProjectPort(port: number, workDir: string): Promise<number[]> {
  const stopped: number[] = [];
  for (const pid of listPidsOnPort(port)) {
    const cwd = pidCwd(pid);
    if (!cwd || !isInside(workDir, cwd)) continue;
    try {
      process.kill(pid, "SIGTERM");
      stopped.push(pid);
    } catch {
      // 이미 꺼진 프로세스는 건너뜁니다.
    }
  }
  if (stopped.length > 0) {
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
  return stopped;
}

function startDetached(command: string, args: string[], cwd: string, extraEnv?: NodeJS.ProcessEnv): void {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...extraEnv },
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

function portOwnedByWorkDir(port: number, workDir: string): boolean {
  return listPidsOnPort(port).some((pid) => {
    const cwd = pidCwd(pid);
    return Boolean(cwd && isInside(workDir, cwd));
  });
}

/** 이 작업 폴더 서버가 2xx로 답할 때만 정상으로 봅니다. 다른 프로젝트 응답은 쓰지 않습니다. */
async function waitForOwnedUrl(
  url: string,
  port: number,
  workDir: string,
  timeoutMs: number,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (portOwnedByWorkDir(port, workDir)) {
      try {
        const response = await fetch(url, { cache: "no-store" });
        if (response.ok) return true;
      } catch {
        // 아직 안 켜졌으면 다시 봅니다.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  return false;
}

async function verifyAndRestart(workDir: string, log: string[]): Promise<void> {
  const backendDir = path.join(workDir, "backend");
  const frontendDir = path.join(workDir, "frontend");
  const hasBackend = fs.existsSync(path.join(backendDir, "app", "main.py"));
  const hasFrontend = fs.existsSync(path.join(frontendDir, "package.json"));
  const ports = readApplyPorts(workDir);

  if (hasFrontend) {
    log.push("화면 쪽 빌드를 확인합니다.");
    const built = await runCmd("npm", ["run", "build"], frontendDir, 180_000);
    if (built.code !== 0) {
      throw new Error(
        `화면 빌드에 실패했습니다. ${(built.stderr || built.stdout).trim().slice(-800)}`,
      );
    }
    log.push("화면 빌드를 마쳤습니다.");
  }

  if (hasBackend) {
    log.push(`백엔드 ${ports.backendPort}번을 다시 켭니다.`);
    await stopProjectPort(ports.backendPort, workDir);
    const venvPython = path.join(backendDir, ".venv", "bin", "python");
    const python = fs.existsSync(venvPython) ? venvPython : "python3";
    startDetached(
      python,
      [
        "-m",
        "uvicorn",
        "app.main:app",
        "--host",
        "0.0.0.0",
        "--port",
        String(ports.backendPort),
      ],
      backendDir,
      { ...process.env, PYTHONPATH: backendDir },
    );
    const backendOk = await waitForOwnedUrl(
      `http://127.0.0.1:${ports.backendPort}/api/health`,
      ports.backendPort,
      workDir,
      25_000,
    );
    if (!backendOk) {
      throw new Error(
        `백엔드 ${ports.backendPort}번이 이 작업 폴더 서버로 정상 응답하지 않습니다.`,
      );
    }
    log.push(`백엔드 ${ports.backendPort}번이 응답합니다.`);
  }

  if (hasFrontend) {
    log.push(`화면 ${ports.frontendPort}번을 다시 켭니다.`);
    await stopProjectPort(ports.frontendPort, workDir);
    startDetached("npm", ["run", "dev"], frontendDir, {
      ...process.env,
      PORT: String(ports.frontendPort),
    });
    const frontOk = await waitForOwnedUrl(
      `http://127.0.0.1:${ports.frontendPort}/`,
      ports.frontendPort,
      workDir,
      35_000,
    );
    if (!frontOk) {
      throw new Error(
        `화면 ${ports.frontendPort}번이 이 작업 폴더 서버로 정상 응답하지 않습니다.`,
      );
    }
    log.push(`화면 ${ports.frontendPort}번이 응답합니다.`);
  }
}

async function runAgent(workDir: string, prompt: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const parts = resolveGrokBuildParts();
  if (parts.length === 0) {
    throw new Error(
      "실행할 agent를 찾지 못했습니다. /Users/anyplan/.local/bin/agent 경로를 확인해 주세요.",
    );
  }
  return new Promise((resolve, reject) => {
    const child = spawn(parts[0], parts.slice(1), {
      cwd: workDir,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

function publicRun(run: Run | null): Run | null {
  if (!run) return null;
  return {
    ...run,
    stdout_log: clipLog(run.stdout_log ?? ""),
    stderr_log: clipLog(run.stderr_log ?? ""),
    diff_summary: maskSecrets(run.diff_summary ?? ""),
  };
}

export function getLocalApplyView(sessionId: number): LocalApplyView {
  const session = getSession(sessionId);
  if (!session) throw new Error("회의를 찾을 수 없습니다.");
  const latest = getLatestRun(sessionId);
  const run = publicRun(latest?.branch_name === "local-apply" ? latest : null);
  const safety = readSafety(sessionId);
  return {
    run,
    session,
    canApply: Boolean(session.final_prompt?.trim()) && session.status !== "running",
    canRollback: Boolean(safety),
    safetyTag: safety?.tag ?? null,
    report: run?.stderr_log || run?.stdout_log || null,
    missingCommand: !hasGrokBuildCmd(),
  };
}

export async function assertWorkDirClean(sessionId: number): Promise<string> {
  const session = getSession(sessionId);
  if (!session) throw new Error("회의를 찾을 수 없습니다.");
  const project = getProject(session.project_id);
  if (!project) throw new Error("프로젝트를 찾을 수 없습니다.");
  const raw = project.work_dir?.trim() ?? "";
  if (!raw) {
    throw new Error("작업 폴더가 없습니다. 왼쪽에서 실제 작업 폴더를 저장해 주세요.");
  }
  const workDir = resolveSafeWorkDir(project, raw);
  await assertWorkDirMatchesProject(project, workDir);
  const dirty = await porcelain(workDir);
  if (dirty) {
    throw new Error(DIRTY_APPLY_MESSAGE);
  }
  return workDir;
}

export async function startLocalApply(sessionId: number): Promise<{ runId: number }> {
  if (!hasGrokBuildCmd()) {
    throw new Error(
      "실행할 agent를 찾지 못했습니다. /Users/anyplan/.local/bin/agent 경로를 확인해 주세요.",
    );
  }
  const session = getSession(sessionId);
  if (!session) throw new Error("회의를 찾을 수 없습니다.");
  if (!session.final_prompt?.trim()) {
    throw new Error("최종 지시문이 없습니다. 먼저 교차분석과 합의를 진행해 주세요.");
  }
  if (session.status === "running" || runningJobs.has(sessionId)) {
    throw new Error("이미 로컬 반영이 진행 중입니다.");
  }

  await assertWorkDirClean(sessionId);

  const run = createRun({
    session_id: sessionId,
    branch_name: "local-apply",
    retry_count: listRuns(sessionId).length,
  });
  updateSession(sessionId, { status: "running" });
  runningJobs.add(sessionId);
  void executeLocalApply(run.id).finally(() => {
    runningJobs.delete(sessionId);
  });
  return { runId: run.id };
}

async function executeLocalApply(runId: number): Promise<void> {
  const run = getRun(runId);
  if (!run) return;
  const session = getSession(run.session_id);
  if (!session) return;
  const project = getProject(session.project_id);
  const logs: string[] = [];
  const flush = (stderr = "") => {
    updateRun(runId, {
      stdout_log: clipLog(logs.join("\n")),
      stderr_log: clipLog(stderr),
    });
  };

  updateRun(runId, { status: "running", started_at: new Date().toISOString() });

  try {
    if (!project) throw new Error("프로젝트를 찾을 수 없습니다.");
    const raw = project.work_dir?.trim() ?? "";
    if (!raw) {
      throw new Error("작업 폴더가 없습니다. 왼쪽에서 실제 작업 폴더를 저장해 주세요.");
    }
    const workDir = resolveSafeWorkDir(project, raw);
    await assertWorkDirMatchesProject(project, workDir);

    const dirty = await porcelain(workDir);
    if (dirty) {
      throw new Error(DIRTY_APPLY_MESSAGE);
    }
    logs.push("작업 폴더가 깨끗해서 반영을 시작합니다.");

    const safety = await makeSafetyPoint(session.id, project.id, workDir);
    logs.push(`직전 안전 지점을 만들었습니다. 태그 ${safety.tag}`);

    const originalPrompt = session.final_prompt ?? "";
    const prompt = ensureSafetyRules(originalPrompt);
    if (looksLikeSchemaChange(originalPrompt)) {
      const copied = backupDbFiles(workDir, session.id);
      logs.push(
        copied.length > 0
          ? `스키마 변경이 보여 DB 파일 ${copied.length}개를 백업했습니다.`
          : "스키마 변경이 보이지만 백업할 DB 파일은 찾지 못했습니다.",
      );
    }

    logs.push("최종 지시문을 작업 폴더에 적용합니다.");
    flush();
    const agent = await runAgent(workDir, prompt);
    logs.push(agent.stdout.trim() || "(적용 로그가 비어 있습니다.)");
    if (agent.code !== 0) {
      throw new Error(
        `지시문 적용에 실패했습니다. ${(agent.stderr || agent.stdout).trim().slice(-800) || `종료 코드 ${agent.code}`}`,
      );
    }

    const diff = await runGit(["diff", "--stat", safety.sha], workDir);
    updateRun(runId, { diff_summary: clipLog(diff || "(변경 요약이 없습니다.)") });

    await verifyAndRestart(workDir, logs);

    updateRun(runId, {
      status: "success",
      stdout_log: clipLog(logs.join("\n")),
      stderr_log: "",
      finished_at: new Date().toISOString(),
    });
    updateSession(session.id, { status: "reviewed" });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "로컬 반영에 실패했습니다.";
    logs.push(`실패: ${message}`);
    let rollbackNote = "";
    if (readSafety(session.id) && message !== DIRTY_APPLY_MESSAGE) {
      try {
        const record = await rollbackToSafety(session.id);
        rollbackNote = `직전 안전 지점(${record.tag})으로 되돌렸습니다.`;
        logs.push(rollbackNote);
        try {
          await verifyAndRestart(record.workDir, logs);
          logs.push("되돌린 뒤 서버를 다시 확인했습니다.");
        } catch (restartError) {
          const restartMessage =
            restartError instanceof Error
              ? restartError.message
              : "서버를 다시 켜지 못했습니다.";
          logs.push(`파일은 되돌렸지만 서버 확인은 다시 하지 못했습니다. ${restartMessage}`);
        }
      } catch (rollbackError) {
        const rollbackMessage =
          rollbackError instanceof Error
            ? rollbackError.message
            : "되돌리기에 실패했습니다.";
        rollbackNote = `되돌리기도 실패했습니다. ${rollbackMessage}`;
        logs.push(rollbackNote);
      }
    }
    const report = [message, rollbackNote].filter(Boolean).join(" ");
    updateRun(runId, {
      status: "failed",
      stdout_log: clipLog(logs.join("\n")),
      stderr_log: clipLog(report),
      finished_at: new Date().toISOString(),
    });
    updateSession(session.id, { status: "prompt_ready" });
    flush(report);
  }
}

export async function rollbackLocalApply(sessionId: number): Promise<{
  ok: boolean;
  message: string;
}> {
  const session = getSession(sessionId);
  if (!session) throw new Error("회의를 찾을 수 없습니다.");
  if (session.status === "running" || runningJobs.has(sessionId)) {
    throw new Error("반영이 진행 중일 때는 되돌릴 수 없습니다.");
  }
  const record = await rollbackToSafety(sessionId);
  const logs: string[] = [];
  try {
    await verifyAndRestart(record.workDir, logs);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "서버를 다시 켜지 못했습니다.";
    updateSession(sessionId, { status: "prompt_ready" });
    throw new Error(
      `파일은 직전 상태(${record.tag})로 되돌렸지만, 서버를 다시 켜지 못했습니다. ${message}`,
    );
  }
  updateSession(sessionId, { status: "prompt_ready" });
  return {
    ok: true,
    message: `직전 상태(${record.tag})로 되돌렸습니다.`,
  };
}
