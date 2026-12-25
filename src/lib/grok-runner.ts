/**
 * 그록빌드를 백그라운드에서 실행하고, 끝나면 Diff 저장·작업 브랜치 push·합동 검토를 합니다.
 * 실행 명령은 .env.local의 GROKBUILD_CMD만 사용합니다. 명령을 추측해 만들지 않습니다.
 * 키 값과 명령 문자열은 로그·화면에 넣지 않습니다.
 */

import { spawn } from "node:child_process";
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
import {
  buildPullRequestUrl,
  checkoutRunBranch,
  commitRunChanges,
  makeRunBranchName,
  maskSecrets,
  pushRunBranch,
  readRunDiff,
} from "@/lib/git-sync";
import { runJointReview } from "@/lib/joint-review";

const LOG_LIMIT = 80_000;
const runningJobs = new Set<number>();

export type GrokRunView = {
  run: Run | null;
  session: Session;
  prUrl: string | null;
  canRetry: boolean;
  haltSummary: string | null;
  missingCommand: boolean;
};

/** .env.local에 GROKBUILD_CMD가 있는지만 봅니다. 값은 돌려주지 않습니다. */
export function hasGrokBuildCmd(): boolean {
  const value = process.env.GROKBUILD_CMD;
  return Boolean(value && value.trim().length > 0);
}

/** 자동 재시도 한도입니다. 없거나 이상하면 2입니다. */
export function getMaxAutoRetries(): number {
  const raw = process.env.MAX_AUTO_RETRIES?.trim();
  if (!raw) return 2;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return 2;
  return parsed;
}

function clipLog(text: string): string {
  // maskSecrets는 짧은 오류용이라 400자로 자릅니다. 실행 로그는 따로 가립니다.
  const masked = text
    .replace(/https:\/\/[^/\s]+@github\.com/gi, "https://[숨김]@github.com")
    .replace(/ghp_[A-Za-z0-9]+/g, "[숨김]")
    .replace(/github_pat_[A-Za-z0-9_]+/g, "[숨김]")
    .replace(/x-access-token:[^@\s]+/gi, "x-access-token:[숨김]")
    .replace(/AUTHORIZATION:\s*(?:bearer|basic)\s+\S+/gi, "AUTHORIZATION: [숨김]")
    .replace(/sk-[A-Za-z0-9_-]+/g, "[숨김]")
    .replace(/AIza[A-Za-z0-9_-]+/g, "[숨김]");
  if (masked.length <= LOG_LIMIT) return masked;
  return `${masked.slice(masked.length - LOG_LIMIT)}\n...(로그가 길어 뒷부분만 남깁니다.)`;
}

/** 따옴표를 지키며 명령 한 줄을 파일과 인자로 나눕니다. 셸은 쓰지 않습니다. */
export function splitCommand(command: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        parts.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) parts.push(current);
  return parts;
}

function consecutiveFailures(sessionId: number, excludeRunId?: number): number {
  let count = 0;
  for (const run of listRuns(sessionId)) {
    if (excludeRunId && run.id === excludeRunId) continue;
    if (run.status === "queued" || run.status === "running") continue;
    if (run.status === "failed" || run.status === "halted") {
      count += 1;
      continue;
    }
    break;
  }
  return count;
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

/** 화면에 보여 줄 최근 실행 상태입니다. */
export function getGrokRunView(sessionId: number): GrokRunView {
  const session = getSession(sessionId);
  if (!session) {
    throw new Error("회의를 찾을 수 없습니다.");
  }
  const project = getProject(session.project_id);
  const run = publicRun(getLatestRun(sessionId));
  const maxRetries = getMaxAutoRetries();
  const failures = consecutiveFailures(sessionId);
  const canRetry =
    session.status !== "halted" &&
    session.status !== "running" &&
    Boolean(session.final_prompt) &&
    failures > 0 &&
    failures < maxRetries &&
    run?.status === "failed";

  return {
    run,
    session,
    prUrl: buildPullRequestUrl(
      project?.repo_url,
      project?.default_branch,
      run?.branch_name,
    ),
    canRetry,
    haltSummary:
      session.status === "halted"
        ? run?.stderr_log || "연속 실패로 자동 실행을 멈췄습니다."
        : null,
    missingCommand: !hasGrokBuildCmd(),
  };
}

/**
 * 실행을 대기열에 넣고 바로 run_id를 돌려줍니다.
 * 실제 그록빌드는 백그라운드에서 이어집니다.
 */
export function startGrokRun(sessionId: number): { runId: number; run: Run } {
  if (!hasGrokBuildCmd()) {
    throw new Error(
      "GROKBUILD_CMD가 없습니다. .env.local에 실행 명령을 넣어 주세요. 명령은 추측해서 만들지 않습니다.",
    );
  }

  const session = getSession(sessionId);
  if (!session) {
    throw new Error("회의를 찾을 수 없습니다.");
  }
  if (!session.final_prompt?.trim()) {
    throw new Error("최종 지시문이 없습니다. 먼저 최종 지시문을 만들어 주세요.");
  }
  if (session.status === "running" || runningJobs.has(sessionId)) {
    throw new Error("이미 그록빌드가 실행 중입니다.");
  }
  if (session.status === "halted") {
    throw new Error("연속 실패로 자동 실행이 멈춘 회의입니다.");
  }

  const project = getProject(session.project_id);
  if (!project?.repo_url) {
    throw new Error("프로젝트에 저장소 주소가 없습니다.");
  }

  const tryNumber = listRuns(sessionId).length + 1;
  const branchName = makeRunBranchName(sessionId, tryNumber);
  const run = createRun({
    session_id: sessionId,
    branch_name: branchName,
    retry_count: Math.max(0, tryNumber - 1),
  });

  updateSession(sessionId, { status: "running" });
  runningJobs.add(sessionId);
  void executeRun(run.id).finally(() => {
    runningJobs.delete(sessionId);
  });

  return { runId: run.id, run };
}

async function executeRun(runId: number): Promise<void> {
  const run = getRun(runId);
  if (!run) return;
  const session = getSession(run.session_id);
  if (!session) return;
  const project = getProject(session.project_id);
  if (!project) return;

  updateRun(runId, {
    status: "running",
    started_at: new Date().toISOString(),
  });

  let stdout = "";
  let stderr = "";
  const flush = () => {
    updateRun(runId, {
      stdout_log: clipLog(stdout),
      stderr_log: clipLog(stderr),
    });
  };
  const timer = setInterval(flush, 1500);

  try {
    const checked = await checkoutRunBranch(
      project,
      session.id,
      listRuns(session.id).find((item) => item.id === runId)
        ? run.retry_count + 1
        : 1,
    );

    const commandText = process.env.GROKBUILD_CMD?.trim() ?? "";
    const parts = splitCommand(commandText);
    if (parts.length === 0) {
      throw new Error(
        "GROKBUILD_CMD가 없습니다. .env.local에 실행 명령을 넣어 주세요. 명령은 추측해서 만들지 않습니다.",
      );
    }

    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(parts[0], parts.slice(1), {
        cwd: checked.mirrorDir,
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", (error) => {
        reject(error);
      });
      child.on("close", (code) => {
        resolve(code ?? 1);
      });

      // 최종 지시문은 표준 입력으로만 넘깁니다.
      child.stdin.write(session.final_prompt ?? "");
      child.stdin.end();
    });

    flush();

    await commitRunChanges(checked.mirrorDir, checked.branchName);
    const diffSummary = await readRunDiff(checked.mirrorDir, checked.baseBranch);
    updateRun(runId, { diff_summary: diffSummary });

    try {
      await pushRunBranch(project, checked.branchName);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "작업 브랜치를 올리지 못했습니다.";
      stderr += `\n${maskSecrets(message)}`;
      flush();
    }

    const latestSession = getSession(session.id) ?? session;
    const review = await runJointReview({
      session: latestSession,
      diffSummary,
      errorLog: [stdout, stderr].filter(Boolean).join("\n\n") || "(실행 로그가 없습니다.)",
    });

    const grokFailed = exitCode !== 0;
    if (!grokFailed) {
      updateRun(runId, {
        status: "success",
        stdout_log: clipLog(stdout),
        stderr_log: clipLog(stderr),
        diff_summary: diffSummary,
        finished_at: new Date().toISOString(),
      });
      if (review.session.status !== "reviewed") {
        updateSession(session.id, { status: "reviewed" });
      }
      return;
    }

    const failures = consecutiveFailures(session.id, runId) + 1;
    const maxRetries = getMaxAutoRetries();
    const halt = failures >= maxRetries;
    const summary = halt
      ? `연속 ${failures}회 실패로 자동 실행을 멈췄습니다. 종료 코드 ${exitCode}.`
      : `그록빌드가 실패했습니다. 종료 코드 ${exitCode}. 수정 지시문을 확인한 뒤 다시 실행할 수 있습니다.`;

    stderr += `\n${summary}`;
    updateRun(runId, {
      status: halt ? "halted" : "failed",
      stdout_log: clipLog(stdout),
      stderr_log: clipLog(stderr),
      diff_summary: diffSummary,
      finished_at: new Date().toISOString(),
    });
    updateSession(session.id, {
      status: halt ? "halted" : "prompt_ready",
      final_prompt: review.nextPrompt ?? session.final_prompt,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "그록빌드 실행에 실패했습니다.";
    stderr += `\n${maskSecrets(message)}`;
    const failures = consecutiveFailures(session.id, runId) + 1;
    const halt = failures >= getMaxAutoRetries();
    if (halt) {
      stderr += `\n연속 ${failures}회 실패로 자동 실행을 멈췄습니다.`;
    }
    updateRun(runId, {
      status: halt ? "halted" : "failed",
      stdout_log: clipLog(stdout),
      stderr_log: clipLog(stderr),
      finished_at: new Date().toISOString(),
    });
    updateSession(session.id, { status: halt ? "halted" : "prompt_ready" });
  } finally {
    clearInterval(timer);
    flush();
  }
}
