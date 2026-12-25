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
  | "skipped"
  | "stopped";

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
};

const PROVIDERS: AiProvider[] = ["gemini", "chatgpt", "claude"];

let active: ActiveRun | null = null;

function idleProviders(): Record<AiProvider, ProviderRunStatus> {
  return { gemini: "idle", chatgpt: "idle", claude: "idle" };
}

function snapshotFrom(run: ActiveRun): DiscussRunSnapshot {
  return {
    sessionId: run.sessionId,
    kind: run.kind,
    running: true,
    stopped: run.stopped,
    providers: { ...run.providers },
    startedAt: run.startedAt,
    updatedAt: new Date().toISOString(),
  };
}

/** 이미 실행 중이면 false를 돌려줍니다. */
export function tryBeginDiscussRun(
  sessionId: number,
  kind: DiscussRunKind,
): { ok: true; signal: AbortSignal } | { ok: false; reason: string } {
  if (active && active.sessionId === sessionId) {
    return { ok: false, reason: "이미 회의 AI가 실행 중입니다." };
  }
  if (active) {
    return { ok: false, reason: "다른 회차에서 AI가 실행 중입니다. 잠시 후 다시 시도해 주세요." };
  }
  active = {
    sessionId,
    kind,
    stopped: false,
    controller: new AbortController(),
    providers: idleProviders(),
    startedAt: new Date().toISOString(),
  };
  return { ok: true, signal: active.controller.signal };
}

export function endDiscussRun(sessionId: number): void {
  if (active && active.sessionId === sessionId) {
    active = null;
  }
}

export function requestDiscussStop(sessionId: number): boolean {
  if (!active || active.sessionId !== sessionId) return false;
  active.stopped = true;
  active.controller.abort();
  return true;
}

export function wasDiscussStopped(sessionId: number): boolean {
  return Boolean(active && active.sessionId === sessionId && active.stopped);
}

export function setProviderStatus(
  sessionId: number,
  provider: AiProvider,
  status: ProviderRunStatus,
): void {
  if (!active || active.sessionId !== sessionId) return;
  active.providers[provider] = status;
}

export function getDiscussRunSnapshot(sessionId: number): DiscussRunSnapshot | null {
  if (!active || active.sessionId !== sessionId) return null;
  return snapshotFrom(active);
}

export function getDiscussAbortSignal(sessionId: number): AbortSignal | null {
  if (!active || active.sessionId !== sessionId) return null;
  return active.controller.signal;
}

/** 시험용: 메모리 상태를 비웁니다. */
export function resetDiscussRunnerForTests(): void {
  active = null;
}