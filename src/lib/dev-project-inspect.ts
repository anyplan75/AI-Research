/**
 * Dev 안의 프로젝트 폴더를 한 번에 읽기만 해서 점검합니다.
 * 기존 한 프로젝트 점검과 같이 폴더 확인, 보안 필터, 구조 개요,
 * 마지막 동기화 기록, 최근 변경 요약을 봅니다.
 * 코드 수정, 브랜치 변경, 미러 받기, 승인 반영은 하지 않습니다.
 * 비밀 파일 내용과 토큰 값은 결과에 넣지 않습니다.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { listProjects, type Project } from "@/lib/db";
import {
  getProjectMirrorDir,
  isDirectLocalProject,
  isGitRepo,
  mapStoredProjectPath,
  maskSecrets,
} from "@/lib/git-sync";
import {
  formatByteSize,
  inspectFolderContext,
} from "@/lib/project-context";
import {
  inspectRelativePath,
  isBlockedDirectoryName,
} from "@/lib/security-filter";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 20_000;
const MAX_SCAN_FILES = 4000;

/** Dev 루트에서 들어가지 않는 이름입니다. 숨김 폴더와 빌드·배포 폴더를 뺍니다. */
const DEV_ROOT_SKIP_NAMES = new Set([
  "node_modules",
  "EXE",
  "dist",
  ".next",
  "build",
  "out",
  "coverage",
]);

export type DevProjectInspectItem = {
  name: string;
  ok: boolean;
  summary: string;
  details: string[];
  error: string | null;
};

export type DevProjectInspectReport = {
  checkedAt: string;
  total: number;
  okCount: number;
  failCount: number;
  results: DevProjectInspectItem[];
};

function devRoot(): string {
  return path.resolve(os.homedir(), "Dev");
}

function isInsideDir(parentDir: string, targetDir: string): boolean {
  const parent = path.resolve(parentDir);
  const target = path.resolve(targetDir);
  const prefix = parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`;
  return target === parent || target.startsWith(prefix);
}

function shouldSkipDevRootName(name: string): boolean {
  if (!name || name.startsWith(".")) return true;
  if (DEV_ROOT_SKIP_NAMES.has(name)) return true;
  return isBlockedDirectoryName(name);
}

function shouldSkipProjectEntry(name: string): boolean {
  if (name === ".meeting-sync.json" || name === "." || name === "..") return true;
  if (name === "EXE") return true;
  return false;
}

/** 오류 문구에서 비밀처럼 보이는 글자를 가립니다. */
function safeMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return maskSecrets(raw)
    .replace(/sk-[A-Za-z0-9_-]+/g, "[숨김]")
    .replace(/AIza[A-Za-z0-9_-]+/g, "[숨김]")
    .replace(/ghp_[A-Za-z0-9]+/g, "[숨김]")
    .slice(0, 300);
}

function resolveProjectDir(root: string, name: string): string {
  const joined = path.join(root, name);
  let real = joined;
  try {
    real = fs.realpathSync(joined);
  } catch {
    throw new Error("폴더를 찾을 수 없습니다.");
  }
  if (!isInsideDir(root, real) || real === root) {
    throw new Error("Dev 폴더 밖의 경로는 점검하지 않습니다.");
  }
  if (!fs.existsSync(real) || !fs.statSync(real).isDirectory()) {
    throw new Error("프로젝트 경로가 폴더가 아닙니다.");
  }
  return real;
}

/** Dev 바로 아래의 프로젝트 폴더 이름만 모읍니다. 숨김·비밀 파일은 읽지 않습니다. */
export function listDevProjectFolders(): string[] {
  const root = devRoot();
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error("Dev 폴더를 찾을 수 없습니다.");
  }

  const names: string[] = [];
  const items = fs.readdirSync(root, { withFileTypes: true });
  for (const item of items) {
    if (shouldSkipDevRootName(item.name)) continue;
    const fullPath = path.join(root, item.name);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isDirectory()) continue;
    } catch {
      continue;
    }
    names.push(item.name);
  }
  names.sort((a, b) => a.localeCompare(b, "ko"));
  return names;
}

function readRegisteredProjects(): Project[] {
  try {
    return listProjects();
  } catch {
    // 회의 기록을 읽지 못해도 Dev 폴더 점검은 계속합니다.
    return [];
  }
}

function realPathOrNull(rawPath: string | null | undefined): string | null {
  if (!rawPath || rawPath.trim().length === 0) return null;
  try {
    return fs.realpathSync(path.resolve(mapStoredProjectPath(rawPath)));
  } catch {
    return null;
  }
}

function findRegisteredProject(
  folderRealPath: string,
  projects: Project[],
): Project | null {
  for (const project of projects) {
    const local = realPathOrNull(project.local_path);
    const work = realPathOrNull(project.work_dir);
    if (local === folderRealPath || work === folderRealPath) return project;
  }
  return null;
}

/** 동기화 기록 파일만 읽습니다. 폴더를 새로 만들거나 내용을 쓰지 않습니다. */
function readSavedSyncMeta(project: Project): { syncedAt: string; branch: string } | null {
  const candidates: string[] = [];
  if (isDirectLocalProject(project)) {
    candidates.push(
      path.join(process.cwd(), "data", "local-sync", `project-${project.id}.json`),
    );
  } else {
    try {
      candidates.push(path.join(getProjectMirrorDir(project.id), ".meeting-sync.json"));
    } catch {
      // 미러 경로를 못 만들면 기록 없음으로 둡니다.
    }
  }

  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
        syncedAt?: string;
        branch?: string;
      };
      if (parsed.syncedAt && parsed.branch) {
        return { syncedAt: parsed.syncedAt, branch: parsed.branch };
      }
    } catch {
      // 깨진 기록은 없는 것으로 봅니다.
    }
  }
  return null;
}

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "echo",
    // git status가 인덱스 파일을 고치지 않게 합니다.
    GIT_OPTIONAL_LOCKS: "0",
  };
}

async function runGitReadOnly(args: string[], cwd: string): Promise<string> {
  const result = await execFileAsync("git", ["--no-optional-locks", ...args], {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 2 * 1024 * 1024,
    env: gitEnv(),
  });
  return (result.stdout ?? "").toString();
}

async function readGitSummary(folder: string): Promise<{
  isRepo: boolean;
  branch: string | null;
  dirtyCount: number;
  diffReady: boolean;
}> {
  if (!isGitRepo(folder)) {
    return { isRepo: false, branch: null, dirtyCount: 0, diffReady: false };
  }

  let branch: string | null = null;
  try {
    const current = (await runGitReadOnly(["rev-parse", "--abbrev-ref", "HEAD"], folder)).trim();
    if (current && current !== "HEAD") branch = current;
  } catch {
    branch = null;
  }

  let dirtyCount = 0;
  try {
    const porcelain = await runGitReadOnly(["status", "--porcelain"], folder);
    for (const line of porcelain.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const relative = trimmed.slice(3).replace(/\\/g, "/");
      // 비밀 파일 이름은 개수에만 넣고, 결과 목록에는 적지 않습니다.
      if (inspectRelativePath(relative).blocked) {
        dirtyCount += 1;
        continue;
      }
      dirtyCount += 1;
    }
  } catch {
    dirtyCount = 0;
  }

  let diffReady = false;
  try {
    await runGitReadOnly(["diff", "--stat", "HEAD~1", "HEAD"], folder);
    diffReady = true;
  } catch {
    diffReady = false;
  }

  return { isRepo: true, branch, dirtyCount, diffReady };
}

/**
 * 보안 필터를 적용해 차단된 파일·폴더 개수만 셉니다.
 * 차단된 파일의 내용은 읽지 않습니다.
 */
function countBlockedEntries(rootDir: string): number {
  let blocked = 0;
  let scanned = 0;

  function walk(currentDir: string): void {
    if (scanned >= MAX_SCAN_FILES) return;
    let items: fs.Dirent[] = [];
    try {
      items = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (scanned >= MAX_SCAN_FILES) return;
      if (shouldSkipProjectEntry(item.name)) continue;
      const fullPath = path.join(currentDir, item.name);
      const relative = path.relative(rootDir, fullPath).replace(/\\/g, "/");

      if (item.isDirectory()) {
        if (item.name === "EXE" || isBlockedDirectoryName(item.name)) {
          blocked += 1;
          continue;
        }
        walk(fullPath);
        continue;
      }
      if (!item.isFile()) continue;
      scanned += 1;
      if (inspectRelativePath(relative).blocked) blocked += 1;
    }
  }

  walk(rootDir);
  return blocked;
}

function mirrorStatus(project: Project | null): string {
  if (!project) return "회의실에 아직 연결되지 않았습니다.";
  if (isDirectLocalProject(project)) {
    return "로컬 폴더로 연결되어 있습니다. GitHub 미러는 쓰지 않습니다.";
  }
  try {
    const mirrorDir = getProjectMirrorDir(project.id);
    if (isGitRepo(mirrorDir)) {
      return "GitHub 미러가 맥미니에 있습니다.";
    }
    return "GitHub 미러가 아직 없습니다. 오른쪽에서 최신 코드 불러오기를 누르면 받습니다.";
  } catch {
    return "GitHub 미러 상태를 읽지 못했습니다.";
  }
}

function formatSyncTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
}

async function inspectOneFolder(
  name: string,
  projects: Project[],
): Promise<DevProjectInspectItem> {
  const root = devRoot();
  const folder = resolveProjectDir(root, name);
  const context = inspectFolderContext(folder);
  const blockedCount = countBlockedEntries(folder);
  const git = await readGitSummary(folder);
  const registered = findRegisteredProject(folder, projects);
  const syncMeta = registered ? readSavedSyncMeta(registered) : null;

  const details: string[] = [];
  details.push(`파일 ${context.fileCount}개, 총 용량 ${formatByteSize(context.totalBytes)}`);
  details.push(
    blockedCount > 0
      ? `보안 필터로 비밀·차단 항목 ${blockedCount}개를 건너뛰었습니다. 내용은 읽지 않았습니다.`
      : "보안 필터에 걸린 비밀 파일은 없었습니다.",
  );
  details.push(
    context.coreDocNames.length > 0
      ? `핵심 문서: ${context.coreDocNames.join(", ")}`
      : "README나 설정 파일 같은 핵심 문서를 찾지 못했습니다.",
  );

  if (git.isRepo) {
    details.push(
      git.branch
        ? `지금 브랜치: ${git.branch} (바꾸지 않았습니다)`
        : "브랜치 이름을 읽지 못했습니다.",
    );
    details.push(
      git.dirtyCount > 0
        ? `저장하지 않은 수정 ${git.dirtyCount}개가 있습니다.`
        : "저장하지 않은 수정은 없습니다.",
    );
    details.push(
      git.diffReady
        ? "최근 변경 요약을 읽을 수 있습니다."
        : "최근 변경 요약은 이전 커밋이 없어 읽지 못했습니다.",
    );
  } else {
    details.push("git 저장소가 아니라 브랜치와 변경 요약은 보지 않았습니다.");
  }

  details.push(mirrorStatus(registered));
  if (syncMeta) {
    details.push(
      `마지막 동기화: ${formatSyncTime(syncMeta.syncedAt)} · 기록된 브랜치 ${syncMeta.branch}`,
    );
  } else if (registered) {
    details.push("마지막 동기화 기록은 아직 없습니다.");
  }

  return {
    name,
    ok: true,
    summary: `${name} 점검을 마쳤습니다. 파일 ${context.fileCount}개.`,
    details,
    error: null,
  };
}

/**
 * Dev 안의 프로젝트를 하나씩 점검합니다.
 * 하나가 실패해도 나머지는 계속합니다.
 */
export async function inspectAllDevProjects(): Promise<DevProjectInspectReport> {
  const names = listDevProjectFolders();
  const projects = readRegisteredProjects();
  const results: DevProjectInspectItem[] = [];

  for (const name of names) {
    try {
      results.push(await inspectOneFolder(name, projects));
    } catch (error) {
      results.push({
        name,
        ok: false,
        summary: `${name} 점검에 실패했습니다.`,
        details: [],
        error: safeMessage(error) || "이 프로젝트를 점검하지 못했습니다.",
      });
    }
  }

  const okCount = results.filter((item) => item.ok).length;
  return {
    checkedAt: new Date().toISOString(),
    total: results.length,
    okCount,
    failCount: results.length - okCount,
    results,
  };
}
