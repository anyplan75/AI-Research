/**
 * 회의 AI 호출의 중복 실행 방지, 중지, 진행 상태를 관리합니다.
 * 서버 메모리에만 두며, 재시작하면 초기화됩니다.
 */

import type { AiProvider } from "@/lib/ai-config";

export type ProviderRunStatus =
  | "idle"
  | "queued"
  | "running"
  | "done"
  | "failed"
  | "skipped";

export type DiscussRunKind =
  | "round1"
  | "retry_round1"
  | "simple_summary"
  | "round2"
  | "review"
  | "retry_review";

export type DiscussRunSnapshot = {
  sessionId: number;
  kind: DiscussRunKind;
  running: boolean;
  stopped: boolean;
  providers: Record<AiProvider, ProviderRunStatus>;
  startedAt: string;
  updatedAt: string;
};

type ActiveRun = {
  sessionId: number;
  kind: DiscussRunKind;
  stopped: boolean;
  controller: AbortController;
  providers: Record<AiProvider, ProviderRunStatus>;
  startedAt: string;
  updatedAt: string;
};

const activeBySession = new Map<number, ActiveRun>();

function defaultProviders(): Record<AiProvider, ProviderRunStatus> {
  return { gemini: "idle", chatgpt: "idle", claude: "idle" };
}

function touch(run: ActiveRun): void {
  run.updatedAt = new Date().toISOString();
}

export function getDiscussRunSnapshot(sessionId: number): DiscussRunSnapshot | null {
  const run = activeBySession.get(sessionId);
  if (!run) return null;
  return {
    sessionId: run.sessionId,
    kind: run.kind,
    running: true,
    stopped: run.stopped,
    providers: { ...run.providers },
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
  };
}

export function isDiscussRunning(sessionId: number): boolean {
  return activeBySession.has(sessionId);
}

/** 이미 실행 중이면 false를 돌려주고, 아니면 새 실행을 시작합니다. */
export function tryBeginDiscussRun(input: {
  sessionId: number;
  kind: DiscussRunKind;
  targetProviders: AiProvider[];
}): { ok: true; signal: AbortSignal } | { ok: false; reason: string } {
  if (activeBySession.has(input.sessionId)) {
    return {
      ok: false,
      reason: "이미 회의 AI 호출이 진행 중입니다. 끝날 때까지 기다리거나 중지해 주세요.",
    };
  }

  const controller = new AbortController();
  const providers = defaultProviders();
  for (const provider of (["gemini", "chatgpt", "claude"] as AiProvider[])) {
    providers[provider] = input.targetProviders.includes(provider)
      ? "queued"
      : "idle";
  }

  const run: ActiveRun = {
    sessionId: input.sessionId,
    kind: input.kind,
    stopped: false,
    controller,
    providers,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  activeBySession.set(input.sessionId, run);
  return { ok: true, signal: controller.signal };
}

export function setProviderStatus(
  sessionId: number,
  provider: AiProvider,
  status: ProviderRunStatus,
): void {
  const run = activeBySession.get(sessionId);
  if (!run) return;
  run.providers[provider] = status;
  touch(run);
}

export function requestDiscussStop(sessionId: number): boolean {
  const run = activeBySession.get(sessionId);
  if (!run) return false;
  run.stopped = true;
  run.controller.abort();
  touch(run);
  return true;
}

export function wasDiscussStopped(sessionId: number): boolean {
  const run = activeBySession.get(sessionId);
  return Boolean(run?.stopped);
}

export function endDiscussRun(sessionId: number): void {
  activeBySession.delete(sessionId);
}