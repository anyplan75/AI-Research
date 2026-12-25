/**
 * GitHub 저장소를 맥미니 안에 읽기 전용으로 미러링합니다.
 * git 명령은 execFile만 쓰고, 셸 문자열로 이어 붙이지 않습니다.
 * 토큰 값은 로그·화면·오류 문구에 넣지 않습니다.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  canSendToAi,
  inspectRelativePath,
  isBlockedDirectoryName,
  resolveInsideRoot,
} from "@/lib/security-filter";
import type { Project } from "@/lib/db";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 60_000;
const MAX_TREE_FILES = 800;
const MAX_DIFF_CHARS = 20_000;

export type SyncMeta = {
  syncedAt: string;
  branch: string;
};

export type TreeEntry = {
  path: string;
  blocked: boolean;
  reason: string | null;
  size: number | null;
};

export type FileReadResult = {
  path: string;
  blocked: boolean;
  reason: string | null;
  content: string | null;
};

/** 오류 문구에서 토큰과 토큰이 들어간 주소를 가립니다. */
export function maskSecrets(text: string, token?: string | null): string {
  let masked = text;
  if (token && token.length > 0) {
    masked = masked.split(token).join("[숨김]");
  }
  return masked
    .replace(/https:\/\/[^/\s]+@github\.com/gi, "https://[숨김]@github.com")
    .replace(/ghp_[A-Za-z0-9]+/g, "[숨김]")
    .replace(/github_pat_[A-Za-z0-9_]+/g, "[숨김]")
    .replace(/x-access-token:[^@\s]+/gi, "x-access-token:[숨김]")
    .slice(0, 400);
}

function readGithubToken(): string | null {
  const value = process.env.GITHUB_TOKEN;
  if (!value || value.trim().length === 0) return null;
  return value.trim();
}

/** 미러 저장소가 모이는 기준 폴더입니다. 기본값은 .mirror-repos/ 입니다. */
export function getReposBaseDir(): string {
  const raw = process.env.REPOS_BASE_DIR?.trim() || ".mirror-repos";
  return path.resolve(process.cwd(), raw);
}

/** 프로젝트 하나의 미러 폴더입니다. 기준 폴더 밖으로 나가지 않게 막습니다. */
export function getProjectMirrorDir(projectId: number): string {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new Error("프로젝트 번호가 올바르지 않습니다.");
  }

  const base = getReposBaseDir();
  const target = path.resolve(base, `project-${projectId}`);
  const prefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`;
  if (target !== base && !target.startsWith(prefix)) {
    throw new Error("미러 폴더 경로가 기준 폴더를 벗어났습니다.");
  }
  return target;
}

function metaPath(mirrorDir: string): string {
  return path.join(mirrorDir, ".meeting-sync.json");
}

export function readSyncMeta(projectId: number): SyncMeta | null {
  const file = metaPath(getProjectMirrorDir(projectId));
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as SyncMeta;
    if (!parsed.syncedAt || !parsed.branch) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSyncMeta(mirrorDir: string, meta: SyncMeta): void {
  fs.writeFileSync(metaPath(mirrorDir), JSON.stringify(meta), "utf8");
}

/** GitHub 주소만 허용하고, 주소에 토큰을 넣지 않은 깨끗한 주소를 돌려줍니다. */
export function normalizeGithubUrl(repoUrl: string): string {
  const trimmed = repoUrl.trim();
  const httpsMatch = trimmed.match(
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
  );
  if (httpsMatch) {
    return `https://github.com/${httpsMatch[1]}/${httpsMatch[2]}.git`;
  }

  const sshMatch = trimmed.match(
    /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/,
  );
  if (sshMatch) {
    return `https://github.com/${sshMatch[1]}/${sshMatch[2]}.git`;
  }

  throw new Error("GitHub 저장소 주소만 사용할 수 있습니다.");
}

function normalizeBranch(branch: string | null | undefined): string {
  const value = (branch ?? "main").trim() || "main";
  if (!/^[A-Za-z0-9._/-]+$/.test(value) || value.includes("..")) {
    throw new Error("브랜치 이름이 올바르지 않습니다.");
  }
  return value;
}

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "echo",
  };
}

/** 토큰은 명령 인자 배열로만 넘기고, 원격 주소에는 넣지 않습니다. */
function authPrefix(token: string): string[] {
  return ["-c", `http.extraHeader=AUTHORIZATION: bearer ${token}`];
}

async function runGit(
  args: string[],
  options: { cwd?: string; token: string },
): Promise<string> {
  try {
    const result = await execFileAsync("git", [...authPrefix(options.token), ...args], {
      cwd: options.cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 10 * 1024 * 1024,
      env: gitEnv(),
    });
    return (result.stdout ?? "").toString();
  } catch (error) {
    const err = error as { stderr?: string; message?: string };
    const raw = `${err.stderr ?? ""} ${err.message ?? ""}`.trim();
    throw new Error(maskSecrets(raw || "git 명령을 실행하지 못했습니다.", options.token));
  }
}

function isGitRepo(dir: string): boolean {
  return fs.existsSync(path.join(dir, ".git"));
}

/**
 * 처음이면 clone --depth=50,
 * 이미 있으면 fetch 후 origin/<branch>로 맞춥니다.
 */
export async function syncProjectRepo(project: Project): Promise<{
  localPath: string;
  syncedAt: string;
  branch: string;
}> {
  const token = readGithubToken();
  if (!token) {
    throw new Error("GITHUB_TOKEN이 없습니다. .env.local에 넣어 주세요.");
  }
  if (!project.repo_url) {
    throw new Error("프로젝트에 저장소 주소가 없습니다. 주소를 넣고 다시 만들어 주세요.");
  }

  const remoteUrl = normalizeGithubUrl(project.repo_url);
  const branch = normalizeBranch(project.default_branch);
  const baseDir = getReposBaseDir();
  const mirrorDir = getProjectMirrorDir(project.id);

  fs.mkdirSync(baseDir, { recursive: true });

  if (!isGitRepo(mirrorDir)) {
    if (fs.existsSync(mirrorDir)) {
      fs.rmSync(mirrorDir, { recursive: true, force: true });
    }
    await runGit(
      ["clone", "--depth=50", "--branch", branch, remoteUrl, mirrorDir],
      { token },
    );
  } else {
    await runGit(["fetch"], { cwd: mirrorDir, token });
    await runGit(["reset", "--hard", `origin/${branch}`], {
      cwd: mirrorDir,
      token,
    });
  }

  const syncedAt = new Date().toISOString();
  writeSyncMeta(mirrorDir, { syncedAt, branch });
  return { localPath: mirrorDir, syncedAt, branch };
}

function walkTree(rootDir: string, currentDir: string, entries: TreeEntry[]): void {
  if (entries.length >= MAX_TREE_FILES) return;

  const items = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const item of items) {
    if (entries.length >= MAX_TREE_FILES) return;
    if (item.name === ".meeting-sync.json") continue;

    const fullPath = path.join(currentDir, item.name);
    const relative = path.relative(rootDir, fullPath).replace(/\\/g, "/");

    if (item.isDirectory()) {
      if (isBlockedDirectoryName(item.name)) {
        entries.push({
          path: `${relative}/`,
          blocked: true,
          reason: "차단된 폴더",
          size: null,
        });
        continue;
      }
      walkTree(rootDir, fullPath, entries);
      continue;
    }

    if (!item.isFile()) continue;

    const filter = inspectRelativePath(relative);
    let size: number | null = null;
    try {
      size = fs.statSync(fullPath).size;
    } catch {
      size = null;
    }

    entries.push({
      path: relative,
      blocked: filter.blocked,
      reason: filter.reason,
      size,
    });
  }
}

/** 미러 저장소의 파일 트리를 읽습니다. 차단 파일도 표시만 하고 내용은 주지 않습니다. */
export function listProjectTree(projectId: number): {
  files: TreeEntry[];
  syncedAt: string | null;
} {
  const mirrorDir = getProjectMirrorDir(projectId);
  if (!isGitRepo(mirrorDir)) {
    throw new Error("아직 코드를 불러오지 않았습니다. 먼저 최신 코드 불러오기를 눌러 주세요.");
  }

  const files: TreeEntry[] = [];
  walkTree(mirrorDir, mirrorDir, files);
  files.sort((a, b) => a.path.localeCompare(b.path, "ko"));
  return { files, syncedAt: readSyncMeta(projectId)?.syncedAt ?? null };
}

/** 선택한 파일 내용을 읽습니다. 차단·큰 파일·바이너리는 AI용 본문을 주지 않습니다. */
export function readProjectFiles(
  projectId: number,
  relativePaths: string[],
): FileReadResult[] {
  const mirrorDir = getProjectMirrorDir(projectId);
  if (!isGitRepo(mirrorDir)) {
    throw new Error("아직 코드를 불러오지 않았습니다.");
  }

  return relativePaths.map((relativePath) => {
    const filter = inspectRelativePath(relativePath);
    if (filter.blocked) {
      return {
        path: relativePath,
        blocked: true,
        reason: filter.reason,
        content: null,
      };
    }

    const fullPath = resolveInsideRoot(mirrorDir, relativePath);
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      return {
        path: relativePath,
        blocked: true,
        reason: "파일을 찾을 수 없음",
        content: null,
      };
    }

    const buffer = fs.readFileSync(fullPath);
    const aiCheck = canSendToAi({
      relativePath,
      size: buffer.length,
      content: buffer,
    });
    if (aiCheck.blocked) {
      return {
        path: relativePath,
        blocked: true,
        reason: aiCheck.reason,
        content: null,
      };
    }

    return {
      path: relativePath,
      blocked: false,
      reason: null,
      content: buffer.toString("utf8"),
    };
  });
}

/** 최근 커밋의 변경 요약을 읽습니다. git diff HEAD~1 HEAD */
export async function readLatestDiff(projectId: number): Promise<string> {
  const token = readGithubToken();
  if (!token) {
    throw new Error("GITHUB_TOKEN이 없습니다. .env.local에 넣어 주세요.");
  }

  const mirrorDir = getProjectMirrorDir(projectId);
  if (!isGitRepo(mirrorDir)) {
    throw new Error("아직 코드를 불러오지 않았습니다. 먼저 최신 코드 불러오기를 눌러 주세요.");
  }

  try {
    const stat = await runGit(["diff", "--stat", "HEAD~1", "HEAD"], {
      cwd: mirrorDir,
      token,
    });
    const patch = await runGit(["diff", "HEAD~1", "HEAD"], {
      cwd: mirrorDir,
      token,
    });
    const summary = `${stat.trim()}\n\n${patch.trim()}`.trim();
    if (!summary) return "(최근 변경 내역이 비어 있습니다.)";
    if (summary.length > MAX_DIFF_CHARS) {
      return `${summary.slice(0, MAX_DIFF_CHARS)}\n\n...(내용이 길어 앞부분만 보여 줍니다.)`;
    }
    return summary;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("HEAD~1") || message.includes("unknown revision")) {
      return "(이전 커밋이 없어 Diff를 만들 수 없습니다.)";
    }
    throw new Error(maskSecrets(message, token));
  }
}
