/**
 * 성공한 그록빌드 작업 브랜치의 Pull Request를 기준 브랜치에 합치고,
 * 프로젝트 작업 폴더가 깨끗할 때만 그 기준 브랜치를 받아 옵니다.
 * PR이 없으면 GitHub에서 만든 뒤 합칩니다.
 * main/master에는 직접 push하지 않습니다. 토큰 값은 로그·화면에 넣지 않습니다.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  getLatestRun,
  getProject,
  getSession,
  type Project,
} from "@/lib/db";
import {
  assertSafePushBranch,
  getReposBaseDir,
  isGitRepo,
  maskSecrets,
  normalizeBranch,
  normalizeGithubUrl,
  readGithubToken,
  readSyncMeta,
} from "@/lib/git-sync";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 60_000;

/** 미저장 파일이 있을 때 화면에 보여 줄 안내입니다. */
export const DIRTY_WORK_DIR_MESSAGE =
  "그록빌드에 저장되지 않은 수정 파일이 있어 자동 반영을 건너뛰었습니다.";

export type MergeSyncResult = {
  ok: boolean;
  merged: boolean;
  alreadyMerged: boolean;
  pullAttempted: boolean;
  pulled: boolean;
  pullSkipped: boolean;
  skipReason: "dirty" | "no_work_dir" | "unsafe" | "merge_failed" | null;
  branchName: string | null;
  defaultBranch: string | null;
  baseBranch: string | null;
  prUrl: string | null;
  messages: string[];
  error?: string;
};

type GithubPull = {
  number: number;
  html_url: string;
  state: string;
  merged_at: string | null;
  base?: { ref?: string };
  head?: { ref?: string };
};

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "echo",
  };
}

function makeBasicAuth(token: string): string {
  return Buffer.from(`x-access-token:${token}`).toString("base64");
}

function authPrefix(token: string): string[] {
  return ["-c", `http.extraHeader=AUTHORIZATION: basic ${makeBasicAuth(token)}`];
}

async function runGit(
  args: string[],
  cwd: string,
  token?: string | null,
): Promise<string> {
  const gitArgs = token ? [...authPrefix(token), ...args] : args;
  try {
    const result = await execFileAsync("git", gitArgs, {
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

function isInsideDir(parentDir: string, targetDir: string): boolean {
  const parent = path.resolve(parentDir);
  const target = path.resolve(targetDir);
  const prefix = parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`;
  return target === parent || target.startsWith(prefix);
}

/** ~/Dev 처럼 물결표를 실제 홈 폴더로 바꿉니다. */
export function expandHomePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function allowedProjectRoot(): string {
  return path.resolve(os.homedir(), "Dev");
}

function githubRepoKey(repoUrl: string): string | null {
  try {
    const clean = normalizeGithubUrl(repoUrl).replace(/\.git$/, "");
    const match = clean.match(
      /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/,
    );
    if (!match) return null;
    return `${match[1].toLowerCase()}/${match[2].toLowerCase()}`;
  } catch {
    return null;
  }
}

export function parseGithubOwnerRepo(repoUrl: string): {
  owner: string;
  repo: string;
} {
  const clean = normalizeGithubUrl(repoUrl).replace(/\.git$/, "");
  const match = clean.match(
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/,
  );
  if (!match) {
    throw new Error("GitHub 저장소 주소를 읽지 못했습니다.");
  }
  return { owner: match[1], repo: match[2] };
}

/**
 * 작업 폴더가 실제 프로젝트 폴더인지 확인합니다.
 * Dev 폴더 밖, 미러 폴더, 시스템 폴더는 쓰지 않습니다.
 */
export function resolveSafeWorkDir(
  project: Project,
  rawPath: string,
): string {
  const expanded = expandHomePath(rawPath);
  if (!expanded) {
    throw new Error("작업 폴더 경로를 입력해 주세요.");
  }
  if (!path.isAbsolute(expanded)) {
    throw new Error("작업 폴더는 절대 경로로 입력해 주세요. 예: ~/Dev/Smart-Clip");
  }

  const resolved = path.resolve(expanded);
  let real = resolved;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    throw new Error(
      "작업 폴더를 찾을 수 없습니다. 회의실 서버가 볼 수 있는 경로인지 확인해 주세요.",
    );
  }

  if (!fs.existsSync(real) || !fs.statSync(real).isDirectory()) {
    throw new Error("작업 폴더 경로는 폴더여야 합니다.");
  }

  const root = allowedProjectRoot();
  if (real === root || !isInsideDir(root, real)) {
    throw new Error(
      "작업 폴더는 ~/Dev 안의 프로젝트 폴더여야 합니다. 그 밖이거나 위험한 경로는 쓰지 않습니다.",
    );
  }

  const home = os.homedir();
  const blocked = [
    "/",
    "/Users",
    home,
    root,
    path.join(process.cwd(), "data"),
    path.join(process.cwd(), ".mirror-repos"),
    getReposBaseDir(),
  ];
  if (blocked.some((item) => path.resolve(item) === real)) {
    throw new Error("이 경로는 작업 폴더로 쓸 수 없습니다.");
  }
  if (isInsideDir(getReposBaseDir(), real) || isInsideDir(path.join(process.cwd(), "data"), real)) {
    throw new Error("미러 폴더나 회의 기록 폴더는 작업 폴더로 쓸 수 없습니다.");
  }

  if (!isGitRepo(real)) {
    throw new Error("작업 폴더가 git 저장소가 아닙니다.");
  }

  return real;
}

/** 저장소 주소가 있으면, 작업 폴더 origin이 같은 GitHub 저장소인지 봅니다. */
export async function assertWorkDirMatchesProject(
  project: Project,
  workDir: string,
): Promise<void> {
  if (!project.repo_url) return;
  const expected = githubRepoKey(project.repo_url);
  if (!expected) return;

  let origin = "";
  try {
    origin = (await runGit(["remote", "get-url", "origin"], workDir)).trim();
  } catch {
    throw new Error("작업 폴더의 origin 주소를 읽지 못했습니다.");
  }

  const actual = githubRepoKey(origin.replace(/\.git$/, ""));
  if (!actual || actual !== expected) {
    throw new Error(
      "작업 폴더가 이 프로젝트의 GitHub 저장소와 다릅니다. 다른 폴더는 반영하지 않습니다.",
    );
  }
}

async function githubJson<T>(
  url: string,
  token: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; data: T | null; message: string }> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "User-Agent": "ai-research-meeting-room",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(init?.headers ?? {}),
      },
      cache: "no-store",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "GitHub에 연결하지 못했습니다.";
    return { ok: false, status: 502, data: null, message: maskSecrets(message, token) };
  }

  const text = await response.text();
  let data: T | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as T;
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const apiMessage =
      data && typeof data === "object" && data !== null && "message" in data
        ? String((data as { message?: string }).message ?? "")
        : "";
    return {
      ok: false,
      status: response.status,
      data,
      message: maskSecrets(apiMessage || `GitHub 요청이 실패했습니다. (${response.status})`, token),
    };
  }

  return { ok: true, status: response.status, data, message: "" };
}

/**
 * 프로젝트가 실제로 불러온 기준 브랜치를 고릅니다.
 * 동기화 기록이 있으면 그 브랜치를 쓰고, 없으면 설정된 기본 브랜치를 씁니다.
 * 예: Smart-Clip은 main이 아니라 cursor/smart-clip-app-3163일 수 있습니다.
 */
export function resolveMergeBaseBranch(project: Project): string {
  const synced = readSyncMeta(project.id)?.branch?.trim();
  if (synced) {
    return normalizeBranch(synced);
  }
  return normalizeBranch(project.default_branch);
}

async function findBranchPullRequest(
  owner: string,
  repo: string,
  branchName: string,
  baseBranch: string,
  token: string,
): Promise<GithubPull | null> {
  const url =
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls` +
    `?state=all&head=${encodeURIComponent(`${owner}:${branchName}`)}` +
    `&per_page=20`;
  const result = await githubJson<GithubPull[]>(url, token);
  if (!result.ok || !Array.isArray(result.data)) {
    throw new Error(result.message || "Pull Request 목록을 읽지 못했습니다.");
  }

  const matched = result.data.filter(
    (item) => item.head?.ref === branchName && item.base?.ref === baseBranch,
  );
  const open = matched.find((item) => item.state === "open");
  if (open) return open;
  const merged = matched.find((item) => Boolean(item.merged_at));
  if (merged) return merged;

  // 같은 작업 브랜치가 다른 기준으로 이미 열려 있으면, 잘못된 기준으로 합치지 않습니다.
  const otherOpen = result.data.find(
    (item) =>
      item.head?.ref === branchName &&
      item.state === "open" &&
      item.base?.ref &&
      item.base.ref !== baseBranch,
  );
  if (otherOpen) {
    throw new Error(
      `이 작업 브랜치 Pull Request는 ${otherOpen.base?.ref}를 대상으로 열려 있습니다. 기준 브랜치 ${baseBranch}와 달라서 합치지 않았습니다.`,
    );
  }

  return null;
}

async function createPullRequest(
  owner: string,
  repo: string,
  branchName: string,
  baseBranch: string,
  token: string,
): Promise<GithubPull> {
  const url =
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`;
  const result = await githubJson<GithubPull>(url, token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: `회의실 자동 반영: ${branchName}`,
      head: branchName,
      base: baseBranch,
      body: "회의실에서 성공한 작업 브랜치를 기준 브랜치에 합치기 위해 만든 Pull Request입니다.",
    }),
  });
  if (result.ok && result.data?.number) {
    return result.data;
  }

  // 이미 같은 브랜치 PR이 있으면 다시 찾아서 이어 갑니다.
  const existing = await findBranchPullRequest(
    owner,
    repo,
    branchName,
    baseBranch,
    token,
  );
  if (existing) return existing;

  if (result.status === 403) {
    throw new Error(
      "GitHub 토큰에 Pull Request를 만들 권한이 없습니다. 토큰에 Pull requests 쓰기 권한을 준 뒤 다시 눌러 주세요.",
    );
  }

  throw new Error(result.message || "Pull Request를 만들지 못했습니다.");
}

async function mergePullRequest(
  owner: string,
  repo: string,
  pullNumber: number,
  token: string,
): Promise<void> {
  const url =
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}` +
    `/pulls/${pullNumber}/merge`;
  const result = await githubJson<{ merged?: boolean; message?: string }>(url, token, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ merge_method: "merge" }),
  });
  if (!result.ok) {
    if (result.status === 403) {
      throw new Error(
        "GitHub 토큰에 Pull Request를 합칠 권한이 없습니다. 토큰 권한을 확인한 뒤 다시 눌러 주세요.",
      );
    }
    throw new Error(result.message || "Pull Request를 합치지 못했습니다.");
  }
}

/**
 * 작업 폴더가 깨끗할 때만 기본 브랜치를 받아 옵니다.
 * 미저장 파일이 있으면 덮어쓰지 않습니다.
 */
export async function pullWorkDirIfClean(
  workDir: string,
  defaultBranch: string,
): Promise<{
  pulled: boolean;
  skipped: boolean;
  dirty: boolean;
  message: string;
}> {
  const status = (await runGit(["status", "--porcelain"], workDir)).trim();
  if (status.length > 0) {
    return {
      pulled: false,
      skipped: true,
      dirty: true,
      message: DIRTY_WORK_DIR_MESSAGE,
    };
  }

  const token = readGithubToken();
  const current = (await runGit(["rev-parse", "--abbrev-ref", "HEAD"], workDir)).trim();
  if (current !== defaultBranch) {
    await runGit(["checkout", defaultBranch], workDir, token);
  }
  await runGit(["pull", "origin", defaultBranch], workDir, token);
  return {
    pulled: true,
    skipped: false,
    dirty: false,
    message: `작업 폴더에 ${defaultBranch} 최신 내용을 반영했습니다.`,
  };
}

function failResult(
  error: string,
  extra?: Partial<MergeSyncResult>,
): MergeSyncResult {
  return {
    ok: false,
    merged: false,
    alreadyMerged: false,
    pullAttempted: false,
    pulled: false,
    pullSkipped: false,
    skipReason: extra?.skipReason ?? "merge_failed",
    branchName: extra?.branchName ?? null,
    defaultBranch: extra?.defaultBranch ?? null,
    baseBranch: extra?.baseBranch ?? extra?.defaultBranch ?? null,
    prUrl: extra?.prUrl ?? null,
    messages: extra?.messages ?? [error],
    error,
  };
}

/**
 * 성공한 작업 브랜치 PR을 기준 브랜치에 합치고, 가능하면 작업 폴더를 갱신합니다.
 * PR이 없으면 먼저 만듭니다.
 */
export async function mergeAndSyncSession(sessionId: number): Promise<MergeSyncResult> {
  const session = getSession(sessionId);
  if (!session) {
    return failResult("회의를 찾을 수 없습니다.");
  }

  const project = getProject(session.project_id);
  if (!project) {
    return failResult("프로젝트를 찾을 수 없습니다.");
  }
  if (!project.repo_url) {
    return failResult("프로젝트에 GitHub 저장소 주소가 없습니다.");
  }

  const run = getLatestRun(sessionId);
  if (!run || run.status !== "success") {
    return failResult("성공한 실행 기록이 있을 때만 승인하고 반영할 수 있습니다.");
  }

  const branchName = run.branch_name?.trim() ?? "";
  try {
    assertSafePushBranch(branchName);
  } catch (error) {
    const message = error instanceof Error ? error.message : "작업 브랜치 이름이 올바르지 않습니다.";
    return failResult(message, { branchName });
  }
  if (!branchName.startsWith(`ai-run/session-${sessionId}-try-`)) {
    return failResult("이 회의의 작업 브랜치만 합칠 수 있습니다.", { branchName });
  }

  let defaultBranch: string;
  try {
    defaultBranch = normalizeBranch(project.default_branch);
  } catch (error) {
    const message = error instanceof Error ? error.message : "기본 브랜치 이름이 올바르지 않습니다.";
    return failResult(message, { branchName });
  }

  let baseBranch: string;
  try {
    baseBranch = resolveMergeBaseBranch(project);
  } catch (error) {
    const message = error instanceof Error ? error.message : "기준 브랜치 이름이 올바르지 않습니다.";
    return failResult(message, { branchName, defaultBranch });
  }

  if (baseBranch === branchName) {
    return failResult("작업 브랜치를 자기 자신에 합칠 수는 없습니다.", {
      branchName,
      defaultBranch,
      baseBranch,
    });
  }

  // 기준 브랜치 반영은 GitHub Pull Request 병합으로만 합니다. main/master에는 직접 push하지 않습니다.

  const token = readGithubToken();
  if (!token) {
    return failResult("GITHUB_TOKEN이 없습니다. .env.local에 넣어 주세요.", {
      branchName,
      defaultBranch,
      baseBranch,
    });
  }

  let ownerRepo: { owner: string; repo: string };
  try {
    ownerRepo = parseGithubOwnerRepo(project.repo_url);
  } catch (error) {
    const message = error instanceof Error ? error.message : "저장소 주소를 읽지 못했습니다.";
    return failResult(message, { branchName, defaultBranch, baseBranch });
  }

  let pull: GithubPull | null;
  try {
    pull = await findBranchPullRequest(
      ownerRepo.owner,
      ownerRepo.repo,
      branchName,
      baseBranch,
      token,
    );
    if (!pull) {
      pull = await createPullRequest(
        ownerRepo.owner,
        ownerRepo.repo,
        branchName,
        baseBranch,
        token,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Pull Request를 준비하지 못했습니다.";
    return failResult(maskSecrets(message, token), { branchName, defaultBranch, baseBranch });
  }

  const messages: string[] = [];
  if (!pull.merged_at && pull.state === "open") {
    messages.push(`기준 브랜치 ${baseBranch}로 Pull Request를 준비했습니다.`);
  }
  let merged = false;
  const alreadyMerged = Boolean(pull.merged_at);

  if (alreadyMerged) {
    messages.push(`이 Pull Request는 이미 ${baseBranch}에 합쳐져 있습니다.`);
    merged = true;
  } else if (pull.state !== "open") {
    return failResult(
      "열린 Pull Request가 아니라서 합치지 못했습니다.",
      { branchName, defaultBranch, baseBranch, prUrl: pull.html_url },
    );
  } else {
    try {
      await mergePullRequest(ownerRepo.owner, ownerRepo.repo, pull.number, token);
      merged = true;
      messages.push(`Pull Request를 ${baseBranch}에 합쳤습니다.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Pull Request를 합치지 못했습니다.";
      return failResult(maskSecrets(message, token), {
        branchName,
        defaultBranch,
        baseBranch,
        prUrl: pull.html_url,
      });
    }
  }

  const workDirRaw = project.work_dir?.trim() ?? "";
  if (!workDirRaw) {
    messages.push("작업 폴더(work_dir)가 없어 로컬 반영을 건너뛰었습니다. 프로젝트 설정에서 경로를 넣어 주세요.");
    return {
      ok: true,
      merged,
      alreadyMerged,
      pullAttempted: false,
      pulled: false,
      pullSkipped: true,
      skipReason: "no_work_dir",
      branchName,
      defaultBranch,
      baseBranch,
      prUrl: pull.html_url,
      messages,
    };
  }

  let workDir: string;
  try {
    workDir = resolveSafeWorkDir(project, workDirRaw);
    await assertWorkDirMatchesProject(project, workDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : "작업 폴더가 안전하지 않습니다.";
    messages.push(`병합은 처리됐지만, 작업 폴더가 위험하거나 프로젝트 폴더 밖이라 자동 반영을 실행하지 않았습니다. ${message}`);
    return {
      ok: true,
      merged,
      alreadyMerged,
      pullAttempted: false,
      pulled: false,
      pullSkipped: true,
      skipReason: "unsafe",
      branchName,
      defaultBranch,
      baseBranch,
      prUrl: pull.html_url,
      messages,
    };
  }

  try {
    const pullResult = await pullWorkDirIfClean(workDir, baseBranch);
    if (pullResult.skipped && pullResult.dirty) {
      messages.push(DIRTY_WORK_DIR_MESSAGE);
      return {
        ok: true,
        merged,
        alreadyMerged,
        pullAttempted: false,
        pulled: false,
        pullSkipped: true,
        skipReason: "dirty",
        branchName,
        defaultBranch,
        baseBranch,
        prUrl: pull.html_url,
        messages,
      };
    }

    messages.push(pullResult.message);
    return {
      ok: true,
      merged,
      alreadyMerged,
      pullAttempted: true,
      pulled: pullResult.pulled,
      pullSkipped: false,
      skipReason: null,
      branchName,
      defaultBranch,
      baseBranch,
      prUrl: pull.html_url,
      messages,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "작업 폴더를 갱신하지 못했습니다.";
    messages.push(`병합은 됐지만 로컬 반영에 실패했습니다. ${maskSecrets(message, token)}`);
    return {
      ok: true,
      merged,
      alreadyMerged,
      pullAttempted: true,
      pulled: false,
      pullSkipped: false,
      skipReason: null,
      branchName,
      defaultBranch,
      baseBranch,
      prUrl: pull.html_url,
      messages,
      error: maskSecrets(message, token),
    };
  }
}
