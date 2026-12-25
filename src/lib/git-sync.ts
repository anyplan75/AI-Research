/**
 * GitHub 저장소를 맥미니 안에 미러링하고, 그록빌드 작업 브랜치를 다룹니다.
 * git 명령은 execFile만 쓰고, 셸 문자열로 이어 붙이지 않습니다.
 * 토큰 값은 로그·화면·오류 문구에 넣지 않습니다.
 * main/master로는 직접 push하지 않습니다.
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
import { getProject, type Project } from "@/lib/db";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 60_000;
const MAX_TREE_FILES = 4000;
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

/** GitHub Git HTTPS가 받는 Basic 인증 값을 만듭니다. 토큰 원문은 넣지 않습니다. */
function makeBasicAuth(token: string): string {
  return Buffer.from(`x-access-token:${token}`).toString("base64");
}

/** 오류 문구에서 토큰과 토큰이 들어간 주소를 가립니다. */
export function maskSecrets(text: string, token?: string | null): string {
  let masked = text;
  if (token && token.length > 0) {
    masked = masked.split(token).join("[숨김]");
    const basicAuth = makeBasicAuth(token);
    if (basicAuth.length > 0) {
      masked = masked.split(basicAuth).join("[숨김]");
    }
  }
  return masked
    .replace(/https:\/\/[^/\s]+@github\.com/gi, "https://[숨김]@github.com")
    .replace(/ghp_[A-Za-z0-9]+/g, "[숨김]")
    .replace(/github_pat_[A-Za-z0-9_]+/g, "[숨김]")
    .replace(/x-access-token:[^@\s]+/gi, "x-access-token:[숨김]")
    .replace(/AUTHORIZATION:\s*(?:bearer|basic)\s+\S+/gi, "AUTHORIZATION: [숨김]")
    .slice(0, 400);
}

export function readGithubToken(): string | null {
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

/** 로컬 폴더 연결의 동기화 기록은 사용자 폴더가 아니라 data/ 아래에 둡니다. */
function localMetaPath(projectId: number): string {
  const dir = path.join(process.cwd(), "data", "local-sync");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `project-${projectId}.json`);
}

function isInsideDir(parentDir: string, targetDir: string): boolean {
  const parent = path.resolve(parentDir);
  const target = path.resolve(targetDir);
  const prefix = parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`;
  return target === parent || target.startsWith(prefix);
}

/**
 * Docker가 적어 둔 /app 경로를, 지금 서버가 볼 수 있는 폴더로 바꿉니다.
 * 맥미니에서 서버를 직접 켤 때 필요합니다.
 */
export function mapStoredProjectPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  const dockerMirror = "/app/.mirror-repos";
  if (
    (trimmed === dockerMirror || trimmed.startsWith(`${dockerMirror}/`)) &&
    !fs.existsSync(trimmed)
  ) {
    const rest = trimmed.slice(dockerMirror.length).replace(/^\/+/, "");
    return rest
      ? path.join(process.cwd(), ".mirror-repos", rest)
      : path.join(process.cwd(), ".mirror-repos");
  }
  return trimmed;
}

/** 사용자가 직접 연결한 로컬 폴더인지 봅니다. 미러 폴더는 여기에 해당하지 않습니다. */
export function isDirectLocalProject(project: Project): boolean {
  if (!project.local_path || project.local_path.trim().length === 0) return false;
  const resolved = path.resolve(mapStoredProjectPath(project.local_path));
  if (isInsideDir(getReposBaseDir(), resolved)) return false;
  try {
    if (resolved === getProjectMirrorDir(project.id)) return false;
  } catch {
    // 프로젝트 번호가 이상하면 미러 경로와 비교하지 않습니다.
  }
  return true;
}

/** 로컬 폴더 경로를 확인하고, 서버가 실제로 볼 수 있는 절대 경로를 돌려줍니다. */
export function resolveLocalProjectPath(rawPath: string): string {
  const trimmed = mapStoredProjectPath(rawPath);
  if (!trimmed) {
    throw new Error("로컬 폴더 경로를 입력해 주세요.");
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error("로컬 폴더는 절대 경로로 입력해 주세요.");
  }

  const resolved = path.resolve(trimmed);
  let real = resolved;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    throw new Error(
      "로컬 폴더를 찾을 수 없습니다. 회의실 서버가 볼 수 있는 경로인지 확인해 주세요.",
    );
  }

  if (!fs.existsSync(real) || !fs.statSync(real).isDirectory()) {
    throw new Error("로컬 경로는 폴더여야 합니다.");
  }
  return real;
}

/** 파일 트리와 Diff를 읽을 실제 작업 폴더입니다. */
export function getProjectWorkDir(projectId: number): string {
  const project = getProject(projectId);
  if (project && isDirectLocalProject(project) && project.local_path) {
    return resolveLocalProjectPath(project.local_path);
  }
  return getProjectMirrorDir(projectId);
}

function metaFileForProject(projectId: number): string {
  const project = getProject(projectId);
  if (project && isDirectLocalProject(project)) {
    return localMetaPath(projectId);
  }
  return metaPath(getProjectMirrorDir(projectId));
}

export function readSyncMeta(projectId: number): SyncMeta | null {
  const file = metaFileForProject(projectId);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as SyncMeta;
    if (!parsed.syncedAt || !parsed.branch) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSyncMeta(file: string, meta: SyncMeta): void {
  fs.writeFileSync(file, JSON.stringify(meta), "utf8");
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

export function normalizeBranch(branch: string | null | undefined): string {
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

/** 토큰은 Basic 값으로만 바꾸고, 명령 인자 배열로 넘깁니다. 원격 주소와 셸 문자열에는 넣지 않습니다. */
function authPrefix(token: string): string[] {
  const basicAuth = makeBasicAuth(token);
  return ["-c", `http.extraHeader=AUTHORIZATION: basic ${basicAuth}`];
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

export function isGitRepo(dir: string): boolean {
  return fs.existsSync(path.join(dir, ".git"));
}

/** README만 있는 기본 브랜치와 구분하려고, 실제 소스 파일이 있는지 셉니다. */
function countSourceFiles(rootDir: string): number {
  let count = 0;

  function walk(currentDir: string): void {
    if (count >= 8) return;
    let items: fs.Dirent[] = [];
    try {
      items = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (count >= 8) return;
      if (item.name === ".git" || item.name === ".meeting-sync.json") continue;
      const fullPath = path.join(currentDir, item.name);
      if (item.isDirectory()) {
        if (isBlockedDirectoryName(item.name)) continue;
        walk(fullPath);
        continue;
      }
      if (!item.isFile()) continue;
      const relative = path.relative(rootDir, fullPath).replace(/\\/g, "/");
      if (inspectRelativePath(relative).blocked) continue;
      const base = item.name.toLowerCase();
      if (base === "readme.md" || base === "readme") continue;
      count += 1;
    }
  }

  walk(rootDir);
  return count;
}

async function remoteBranchExists(
  mirrorDir: string,
  branch: string,
  token: string,
): Promise<boolean> {
  try {
    await runGitLocal(["rev-parse", "--verify", `origin/${branch}`], mirrorDir, token);
    return true;
  } catch {
    return false;
  }
}

async function fetchAllRemoteBranches(mirrorDir: string, token: string): Promise<void> {
  await runGit(["remote", "set-branches", "origin", "*"], { cwd: mirrorDir, token });
  await runGit(
    ["fetch", "--depth=50", "origin", "+refs/heads/*:refs/remotes/origin/*"],
    { cwd: mirrorDir, token },
  );
}

async function listRemoteBranches(
  mirrorDir: string,
  token: string,
): Promise<Array<{ name: string; committedAt: number }>> {
  const raw = await runGitLocal(
    [
      "for-each-ref",
      "--format=%(refname:short) %(committerdate:unix)",
      "refs/remotes/origin",
    ],
    mirrorDir,
    token,
  );
  const branches: Array<{ name: string; committedAt: number }> = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const space = trimmed.lastIndexOf(" ");
    if (space <= 0) continue;
    const shortName = trimmed.slice(0, space);
    const committedAt = Number(trimmed.slice(space + 1));
    if (!shortName.startsWith("origin/") || shortName === "origin/HEAD") continue;
    const name = shortName.slice("origin/".length);
    if (!name || name.includes("..")) continue;
    branches.push({
      name,
      committedAt: Number.isFinite(committedAt) ? committedAt : 0,
    });
  }
  return branches.sort((a, b) => b.committedAt - a.committedAt);
}

async function branchHasSourceFiles(
  mirrorDir: string,
  branch: string,
  token: string,
): Promise<boolean> {
  try {
    const raw = await runGitLocal(
      ["ls-tree", "-r", "--name-only", `origin/${branch}`],
      mirrorDir,
      token,
    );
    return raw
      .split("\n")
      .map((line) => line.trim())
      .some((file) => {
        if (!file) return false;
        const base = file.split("/").pop()?.toLowerCase() ?? "";
        if (base === "readme.md" || base === "readme") return false;
        return !inspectRelativePath(file).blocked;
      });
  } catch {
    return false;
  }
}

async function checkoutRemoteBranch(
  mirrorDir: string,
  branch: string,
  token: string,
): Promise<void> {
  await runGitLocal(["checkout", "-B", branch, `origin/${branch}`], mirrorDir, token);
  await runGit(["reset", "--hard", `origin/${branch}`], {
    cwd: mirrorDir,
    token,
  });
}

/**
 * 기본 브랜치가 main/master 중 무엇인지, 그리고 실제 코드가 있는 브랜치를 고릅니다.
 * PR을 main에 합치지 않은 저장소는 기본 브랜치에 README만 있을 수 있습니다.
 */
async function chooseSyncBranch(
  mirrorDir: string,
  preferred: string,
  token: string,
): Promise<{ branch: string; notice: string | null }> {
  const candidates = [preferred];
  if (preferred !== "main") candidates.push("main");
  if (preferred !== "master") candidates.push("master");

  let defaultBranch: string | null = null;
  for (const name of candidates) {
    if (await remoteBranchExists(mirrorDir, name, token)) {
      defaultBranch = name;
      break;
    }
  }
  if (!defaultBranch) {
    throw new Error(
      `기본 브랜치 ${preferred}를 찾지 못했습니다. main 또는 master가 있는지 확인해 주세요.`,
    );
  }

  if (await branchHasSourceFiles(mirrorDir, defaultBranch, token)) {
    return { branch: defaultBranch, notice: null };
  }

  const remotes = await listRemoteBranches(mirrorDir, token);
  for (const remote of remotes) {
    if (remote.name === defaultBranch) continue;
    if (remote.name.startsWith("ai-run/")) continue;
    if (await branchHasSourceFiles(mirrorDir, remote.name, token)) {
      return {
        branch: remote.name,
        notice: `기본 브랜치 ${defaultBranch}에는 README만 있어, 코드가 있는 ${remote.name} 브랜치를 불러왔습니다.`,
      };
    }
  }

  return {
    branch: defaultBranch,
    notice: `기본 브랜치 ${defaultBranch}에 README 말고는 보여 줄 소스 파일이 없습니다.`,
  };
}

/**
 * 처음이면 clone --depth=50,
 * 이미 있으면 모든 브랜치를 받은 뒤 코드가 있는 브랜치로 맞춥니다.
 */
export async function syncProjectRepo(project: Project): Promise<{
  localPath: string;
  syncedAt: string;
  branch: string;
  notice: string | null;
}> {
  if (isDirectLocalProject(project) && project.local_path) {
    const workDir = resolveLocalProjectPath(project.local_path);
    let branch = normalizeBranch(project.default_branch);
    if (isGitRepo(workDir)) {
      try {
        const current = (await runGitLocal(["rev-parse", "--abbrev-ref", "HEAD"], workDir)).trim();
        if (current && current !== "HEAD") branch = current;
      } catch {
        // 브랜치를 못 읽어도 폴더 연결은 유지합니다.
      }
    }
    const syncedAt = new Date().toISOString();
    writeSyncMeta(localMetaPath(project.id), { syncedAt, branch });
    const notice =
      countSourceFiles(workDir) === 0
        ? "연결한 폴더에 README 말고는 보여 줄 소스 파일이 없습니다."
        : null;
    return { localPath: workDir, syncedAt, branch, notice };
  }

  const token = readGithubToken();
  if (!token) {
    throw new Error("GITHUB_TOKEN이 없습니다. .env.local에 넣어 주세요.");
  }
  if (!project.repo_url) {
    throw new Error("프로젝트에 저장소 주소가 없습니다. 주소를 넣고 다시 만들어 주세요.");
  }

  const remoteUrl = normalizeGithubUrl(project.repo_url);
  const preferred = normalizeBranch(project.default_branch);
  const baseDir = getReposBaseDir();
  const mirrorDir = getProjectMirrorDir(project.id);

  fs.mkdirSync(baseDir, { recursive: true });

  if (!isGitRepo(mirrorDir)) {
    if (fs.existsSync(mirrorDir)) {
      fs.rmSync(mirrorDir, { recursive: true, force: true });
    }
    // --depth는 기본적으로 한 브랜치만 받으므로, 다른 작업 브랜치도 같이 받습니다.
    await runGit(
      ["clone", "--depth=50", "--no-single-branch", remoteUrl, mirrorDir],
      { token },
    );
  }

  await fetchAllRemoteBranches(mirrorDir, token);
  const chosen = await chooseSyncBranch(mirrorDir, preferred, token);
  await checkoutRemoteBranch(mirrorDir, chosen.branch, token);

  const syncedAt = new Date().toISOString();
  writeSyncMeta(metaPath(mirrorDir), { syncedAt, branch: chosen.branch });
  return {
    localPath: mirrorDir,
    syncedAt,
    branch: chosen.branch,
    notice: chosen.notice,
  };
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
  const project = getProject(projectId);
  const workDir = getProjectWorkDir(projectId);
  const local = Boolean(project && isDirectLocalProject(project));
  if (!local && !isGitRepo(workDir)) {
    throw new Error("아직 코드를 불러오지 않았습니다. 먼저 최신 코드 불러오기를 눌러 주세요.");
  }
  if (!fs.existsSync(workDir)) {
    throw new Error("아직 코드를 불러오지 않았습니다. 먼저 최신 코드 불러오기를 눌러 주세요.");
  }

  const files: TreeEntry[] = [];
  walkTree(workDir, workDir, files);
  files.sort((a, b) => a.path.localeCompare(b.path, "ko"));
  return { files, syncedAt: readSyncMeta(projectId)?.syncedAt ?? null };
}

/** 선택한 파일 내용을 읽습니다. 차단·큰 파일·바이너리는 AI용 본문을 주지 않습니다. */
export function readProjectFiles(
  projectId: number,
  relativePaths: string[],
): FileReadResult[] {
  const project = getProject(projectId);
  const workDir = getProjectWorkDir(projectId);
  const local = Boolean(project && isDirectLocalProject(project));
  if (!local && !isGitRepo(workDir)) {
    throw new Error("아직 코드를 불러오지 않았습니다.");
  }
  if (!fs.existsSync(workDir)) {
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

    const fullPath = resolveInsideRoot(workDir, relativePath);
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
  const project = getProject(projectId);
  const workDir = getProjectWorkDir(projectId);
  const local = Boolean(project && isDirectLocalProject(project));
  if (!local) {
    const token = readGithubToken();
    if (!token) {
      throw new Error("GITHUB_TOKEN이 없습니다. .env.local에 넣어 주세요.");
    }
  }

  if (!isGitRepo(workDir)) {
    throw new Error(
      local
        ? "이 로컬 폴더는 git 저장소가 아니라 Diff를 읽을 수 없습니다."
        : "아직 코드를 불러오지 않았습니다. 먼저 최신 코드 불러오기를 눌러 주세요.",
    );
  }

  try {
    const stat = await runGitLocal(["diff", "--stat", "HEAD~1", "HEAD"], workDir);
    const patch = await runGitLocal(["diff", "HEAD~1", "HEAD"], workDir);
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
    throw new Error(maskSecrets(message));
  }
}

/** 작업 브랜치 이름입니다. 예: ai-run/session-3-try-1 */
export function makeRunBranchName(sessionId: number, tryNumber: number): string {
  if (!Number.isInteger(sessionId) || sessionId <= 0) {
    throw new Error("회의 번호가 올바르지 않습니다.");
  }
  if (!Number.isInteger(tryNumber) || tryNumber <= 0) {
    throw new Error("재시도 번호가 올바르지 않습니다.");
  }
  return `ai-run/session-${sessionId}-try-${tryNumber}`;
}

/** main 또는 master로는 직접 올리지 못하게 막습니다. */
export function assertSafePushBranch(branchName: string): void {
  const normalized = branchName.trim().toLowerCase();
  if (normalized === "main" || normalized === "master") {
    throw new Error("main 또는 master 브랜치로는 직접 push할 수 없습니다.");
  }
  if (!/^ai-run\/session-\d+-try-\d+$/.test(branchName)) {
    throw new Error("작업 브랜치 이름이 올바르지 않습니다.");
  }
}

async function runGitLocal(
  args: string[],
  cwd: string,
  token?: string | null,
): Promise<string> {
  try {
    const result = await execFileAsync("git", args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 10 * 1024 * 1024,
      env: gitEnv(),
    });
    return (result.stdout ?? "").toString();
  } catch (error) {
    const err = error as { stderr?: string; message?: string };
    const raw = `${err.stderr ?? ""} ${err.message ?? ""}`.trim();
    throw new Error(maskSecrets(raw || "git 명령을 실행하지 못했습니다.", token));
  }
}

/** 미러가 없으면 먼저 받아 오고, 작업 브랜치를 만들어 체크아웃합니다. */
export async function checkoutRunBranch(
  project: Project,
  sessionId: number,
  tryNumber: number,
): Promise<{ branchName: string; mirrorDir: string; baseBranch: string }> {
  if (isDirectLocalProject(project)) {
    const workDir = getProjectWorkDir(project.id);
    if (!isGitRepo(workDir)) {
      throw new Error("로컬 폴더가 git 저장소가 아니라 작업 브랜치를 만들 수 없습니다.");
    }
    const baseBranch = normalizeBranch(project.default_branch);
    const branchName = makeRunBranchName(sessionId, tryNumber);
    assertSafePushBranch(branchName);
    await runGitLocal(["checkout", "-B", branchName], workDir);
    return { branchName, mirrorDir: workDir, baseBranch };
  }

  const token = readGithubToken();
  if (!token) {
    throw new Error("GITHUB_TOKEN이 없습니다. .env.local에 넣어 주세요.");
  }

  const mirrorDir = getProjectMirrorDir(project.id);
  if (!isGitRepo(mirrorDir)) {
    await syncProjectRepo(project);
  }

  const baseBranch =
    readSyncMeta(project.id)?.branch || normalizeBranch(project.default_branch);
  const branchName = makeRunBranchName(sessionId, tryNumber);
  assertSafePushBranch(branchName);

  // 마지막으로 불러온 코드 브랜치에서 작업 브랜치를 만듭니다.
  await runGit(["fetch", "origin", baseBranch], { cwd: mirrorDir, token });
  await runGitLocal(["checkout", "-B", baseBranch, `origin/${baseBranch}`], mirrorDir, token);
  await runGitLocal(["checkout", "-B", branchName], mirrorDir, token);

  return { branchName, mirrorDir, baseBranch };
}

/** 작업 브랜치의 바뀐 내용을 커밋합니다. 변경이 없으면 그대로 둡니다. */
export async function commitRunChanges(
  mirrorDir: string,
  branchName: string,
): Promise<boolean> {
  assertSafePushBranch(branchName);
  const status = await runGitLocal(["status", "--porcelain"], mirrorDir);
  if (!status.trim()) return false;

  await runGitLocal(["add", "-A"], mirrorDir);
  await runGitLocal(
    [
      "-c",
      "user.name=meeting-room",
      "-c",
      "user.email=meeting-room@local",
      "commit",
      "-m",
      `회의실 자동 실행: ${branchName}`,
    ],
    mirrorDir,
  );
  return true;
}

/** 기본 브랜치와 작업 브랜치의 차이 요약을 읽습니다. */
export async function readRunDiff(
  mirrorDir: string,
  baseBranch: string,
): Promise<string> {
  try {
    const stat = await runGitLocal(["diff", "--stat", `${baseBranch}...HEAD`], mirrorDir);
    const patch = await runGitLocal(["diff", `${baseBranch}...HEAD`], mirrorDir);
    const summary = `${stat.trim()}\n\n${patch.trim()}`.trim();
    if (!summary) return "(작업 브랜치에 변경 내역이 없습니다.)";
    if (summary.length > MAX_DIFF_CHARS) {
      return `${summary.slice(0, MAX_DIFF_CHARS)}\n\n...(내용이 길어 앞부분만 보여 줍니다.)`;
    }
    return summary;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `(Diff를 읽지 못했습니다: ${maskSecrets(message)})`;
  }
}

/** 작업 브랜치만 GitHub에 올립니다. main/master는 코드에서 막습니다. */
export async function pushRunBranch(
  project: Project,
  branchName: string,
): Promise<void> {
  const token = readGithubToken();
  if (!token) {
    throw new Error("GITHUB_TOKEN이 없습니다. .env.local에 넣어 주세요.");
  }
  assertSafePushBranch(branchName);

  const workDir = getProjectWorkDir(project.id);
  if (!isGitRepo(workDir)) {
    throw new Error("아직 코드를 불러오지 않았습니다.");
  }

  await runGit(["push", "-u", "origin", branchName], {
    cwd: workDir,
    token,
  });
}

/** GitHub에서 작업 브랜치로 PR을 열 수 있는 확인 주소입니다. */
export function buildPullRequestUrl(
  repoUrl: string | null | undefined,
  baseBranch: string | null | undefined,
  branchName: string | null | undefined,
): string | null {
  if (!repoUrl || !branchName) return null;
  try {
    const clean = normalizeGithubUrl(repoUrl).replace(/\.git$/, "");
    const base = normalizeBranch(baseBranch);
    return `${clean}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branchName)}?expand=1`;
  } catch {
    return null;
  }
}
