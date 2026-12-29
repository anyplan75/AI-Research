"use client";

/**
 * 어두운 4단계 회의 작업 공간입니다.
 * 왼쪽은 프로젝트·회차, 가운데는 진행 단계, 오른쪽은 코드·실행·비용입니다.
 * 모바일에서는 하단 탭으로 구역을 바꿉니다.
 */

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import type { Message, Project, Session } from "@/lib/db";
import { groupCrossDiscussRounds } from "@/lib/cross-rounds";

type MobileTab = "list" | "meet" | "tools";
type OpinionTab = "gemini" | "chatgpt" | "claude";
type RightTab = "code" | "runs" | "logs";
type WorkspaceStep = 1 | 2 | 3 | 4;
type ProjectModalTab = "github" | "local";
type PendingDelete =
  | { kind: "project"; project: Project }
  | { kind: "session"; session: Session };
type WorkStatusKind = "working" | "done" | "failed";

type GithubRepoItem = {
  fullName: string;
  name: string;
  htmlUrl: string;
  defaultBranch: string;
  private: boolean;
};

type AiHealthResult = {
  provider: "gemini" | "chatgpt" | "claude";
  ok: boolean;
  model: string;
  durationMs: number;
  error?: string;
};

type AiHealthReport = {
  checkedAt: string;
  results: AiHealthResult[];
};

type SessionDetail = {
  session: Session;
  project: Project | null;
  messages: Message[];
};

type TreeEntry = {
  path: string;
  blocked: boolean;
  reason: string | null;
  size: number | null;
};

type ProjectContextView = {
  ready: boolean;
  reason: string | null;
  fileCount: number;
  totalBytes: number;
  treePreview: string;
  overview: string;
  collectedAt: string | null;
};

type DevInspectItem = {
  name: string;
  ok: boolean;
  summary: string;
  details: string[];
  error: string | null;
};

type DevInspectReport = {
  checkedAt: string;
  total: number;
  okCount: number;
  failCount: number;
  results: DevInspectItem[];
};

type ScreenshotItem = {
  name: string;
  mimeType: string;
  dataBase64: string;
};

type ProviderUsage = {
  provider: "gemini" | "chatgpt" | "claude";
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number;
};

type UsageReport = {
  session: { items: ProviderUsage[]; totalUsd: number };
  month: { items: ProviderUsage[]; totalUsd: number };
};

const PROVIDER_SHORT: Record<ProviderUsage["provider"], string> = {
  gemini: "Gemini",
  chatgpt: "ChatGPT",
  claude: "Claude",
};

function formatUsd(value: number): string {
  return `$${value.toFixed(4)}`;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

const PROJECT_CONTEXT_HEADER = "===== 프로젝트 구조와 핵심 문서 =====";
const CHECKED_FILES_HEADER = "===== 체크한 파일 =====";

/** 저장된 회의 컨텍스트에서 체크한 파일 본문만 화면에 남깁니다. */
function visibleCheckedFilesContext(saved: string): string {
  const text = saved.trim();
  if (!text) return "";
  const checkedAt = text.indexOf(CHECKED_FILES_HEADER);
  if (checkedAt >= 0) {
    return text.slice(checkedAt + CHECKED_FILES_HEADER.length).trim();
  }
  if (text.includes(PROJECT_CONTEXT_HEADER)) return "";
  return text;
}

const PROVIDER_LABEL: Record<OpinionTab, string> = {
  gemini: "Gemini · 구조 설계",
  chatgpt: "ChatGPT · 흐름·예외",
  claude: "Claude · 구현·검증",
};

const CROSS_PROVIDER_LABEL: Record<OpinionTab, string> = {
  gemini: "Gemini · 구조 비평",
  chatgpt: "ChatGPT · 흐름·반박",
  claude: "Claude · 구현·절충",
};

const STATUS_LABEL: Record<Session["status"], string> = {
  discussing: "토론 중",
  prompt_ready: "지시문 준비됨",
  reviewed: "검토 끝",
  running: "실행 중",
  halted: "중단됨",
};

const STEP_LABEL: Record<WorkspaceStep, string> = {
  1: "문제 확인",
  2: "1차 분석",
  3: "교차분석·합의",
  4: "로컬 반영·검증",
};

type LocalApplyView = {
  run: GrokRunInfo | null;
  session?: Session;
  canApply: boolean;
  canRollback: boolean;
  safetyTag: string | null;
  report: string | null;
  missingCommand: boolean;
};

type GrokRunInfo = {
  id: number;
  branch_name: string | null;
  retry_count: number;
  status: "queued" | "running" | "success" | "failed" | "halted";
  stdout_log: string | null;
  stderr_log: string | null;
  diff_summary: string | null;
};

type GrokRunView = {
  run: GrokRunInfo | null;
  session?: Session;
  prUrl: string | null;
  canRetry: boolean;
  haltSummary: string | null;
  missingCommand: boolean;
};

const EMPTY_CODE_PLACEHOLDER =
  "(이번 회의에서는 코드 컨텍스트가 비어 있습니다.)";

const CARD = "rounded-2xl border border-[#2A313C] bg-[#161B22]";
const INPUT =
  "w-full rounded-xl border border-[#2A313C] bg-[#0F1117] px-3 py-2 text-sm text-[#E6EDF3] outline-none placeholder:text-[#8B949E]";
const BTN_PRIMARY =
  "rounded-xl bg-emerald-500 px-4 py-2 text-sm font-medium text-[#0F1117] disabled:opacity-50";
const BTN_BLUE =
  "rounded-xl bg-blue-500 px-4 py-2 text-sm font-medium text-white disabled:opacity-50";
const BTN_GHOST =
  "rounded-xl border border-[#2A313C] px-4 py-2 text-sm font-medium text-[#E6EDF3] disabled:opacity-50";

/** 같은 단계·역할의 가장 최근 메시지를 찾습니다. */
function latestMessage(
  messages: Message[],
  stage: Message["stage"],
  role: Message["role"],
): Message | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (item.stage === stage && item.role === role) return item;
  }
  return null;
}

/** 저장된 회의 내용으로 지금 보여 줄 단계를 고릅니다. */
function inferStep(session: Session | null, messages: Message[]): WorkspaceStep {
  if (!session) return 1;
  const hasReview = messages.some(
    (item) =>
      item.stage === "review" &&
      (item.role === "gemini" || item.role === "chatgpt" || item.role === "claude"),
  );
  if (session.status === "reviewed" || hasReview) return 4;
  if (session.final_prompt) return 4;
  const hasRound1 = messages.some(
    (item) =>
      item.stage === "round1" &&
      (item.role === "gemini" || item.role === "chatgpt" || item.role === "claude"),
  );
  if (hasRound1) return 2;
  return 1;
}

export default function MeetingRoomClient({
  initialProjects,
  initialSessions,
}: {
  initialProjects: Project[];
  initialSessions: Session[];
}) {
  const [projects, setProjects] = useState<Project[]>(initialProjects);
  const [sessions, setSessions] = useState<Session[]>(initialSessions);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(
    initialProjects[0]?.id ?? null,
  );
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(
    initialSessions[0]?.id ?? null,
  );
  const [messages, setMessages] = useState<Message[]>([]);
  const [currentSession, setCurrentSession] = useState<Session | null>(
    initialSessions[0] ?? null,
  );

  const [mobileTab, setMobileTab] = useState<MobileTab>("list");
  const [opinionTab, setOpinionTab] = useState<OpinionTab>("gemini");
  const [workspaceStep, setWorkspaceStep] = useState<WorkspaceStep>(1);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightTab, setRightTab] = useState<RightTab>("code");
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [sessionModalOpen, setSessionModalOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [projectModalTab, setProjectModalTab] = useState<ProjectModalTab>("github");
  const [githubRepos, setGithubRepos] = useState<GithubRepoItem[]>([]);
  const [githubReposError, setGithubReposError] = useState<string | null>(null);
  const [githubReposLoading, setGithubReposLoading] = useState(false);
  const [repoQuery, setRepoQuery] = useState("");
  const [localPath, setLocalPath] = useState("");

  const [projectName, setProjectName] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [sessionTitle, setSessionTitle] = useState("");
  const [agenda, setAgenda] = useState("");
  const [keepFeatures, setKeepFeatures] = useState("");
  const [keepDb, setKeepDb] = useState("");
  const [keepNas, setKeepNas] = useState("");
  const [applyView, setApplyView] = useState<LocalApplyView | null>(null);
  const [codeContext, setCodeContext] = useState("");
  const [feedback, setFeedback] = useState("");
  const [tree, setTree] = useState<TreeEntry[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [syncedBranch, setSyncedBranch] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [projectContext, setProjectContext] = useState<ProjectContextView | null>(
    null,
  );
  const [structurePreviewOpen, setStructurePreviewOpen] = useState(false);
  const [diffSummary, setDiffSummary] = useState("");
  const [errorLog, setErrorLog] = useState("");
  const [screenshots, setScreenshots] = useState<ScreenshotItem[]>([]);
  const [usage, setUsage] = useState<UsageReport | null>(null);
  const [grokView, setGrokView] = useState<GrokRunView | null>(null);
  const [grokNotice, setGrokNotice] = useState<string | null>(null);
  const [mergeNotice, setMergeNotice] = useState<string | null>(null);
  const [workDirDraft, setWorkDirDraft] = useState(
    initialProjects[0]?.work_dir ?? "",
  );
  const [workDirNotice, setWorkDirNotice] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [inspectingDev, setInspectingDev] = useState(false);
  const [devInspect, setDevInspect] = useState<DevInspectReport | null>(null);
  const [devInspectOpen, setDevInspectOpen] = useState(false);
  const [grokStarting, setGrokStarting] = useState(false);
  const [health, setHealth] = useState<AiHealthReport | null>(null);
  const [workStatus, setWorkStatus] = useState<{
    kind: WorkStatusKind;
    text: string;
  } | null>(null);
  const loadSeq = useRef(0);
  const workStatusTimer = useRef<number | null>(null);
  const grokWasRunning = useRef(false);

  const filteredGithubRepos = useMemo(() => {
    const query = repoQuery.trim().toLowerCase();
    if (!query) return githubRepos;
    return githubRepos.filter((item) => item.fullName.toLowerCase().includes(query));
  }, [githubRepos, repoQuery]);
  const canOpenFollowUp =
    Boolean(selectedProjectId) &&
    Boolean(
      currentSession &&
        (currentSession.status === "prompt_ready" ||
          currentSession.status === "reviewed" ||
          currentSession.final_prompt),
    );

  const round1Opinions = {
    gemini: latestMessage(messages, "round1", "gemini"),
    chatgpt: latestMessage(messages, "round1", "chatgpt"),
    claude: latestMessage(messages, "round1", "claude"),
  };
  const hasRound1Opinions = Boolean(
    round1Opinions.gemini && round1Opinions.chatgpt && round1Opinions.claude,
  );
  const crossRounds = groupCrossDiscussRounds(messages);
  const savedFeedbacks = messages.filter(
    (item) => item.stage === "user_feedback" && item.role === "user",
  );
  const savedFeedback = latestMessage(messages, "user_feedback", "user");
  const round2Message = latestMessage(messages, "round2", "claude");
  const finalPrompt = currentSession?.final_prompt || "";
  const reviewOpinions = {
    gemini: latestMessage(messages, "review", "gemini"),
    chatgpt: latestMessage(messages, "review", "chatgpt"),
    claude: messages.filter(
      (item) => item.stage === "review" && item.role === "claude",
    ),
  };
  const selectedProject =
    projects.find((item) => item.id === selectedProjectId) ?? null;
  const canLocalApply = Boolean(finalPrompt) && currentSession?.status !== "running";
  const reviewFinished =
    currentSession?.status === "reviewed" ||
    Boolean(reviewOpinions.gemini || reviewOpinions.chatgpt || reviewOpinions.claude.length);
  const canRetryNow = Boolean(grokView?.canRetry || (reviewFinished && finalPrompt));
  const reviewDiff =
    grokView?.run?.diff_summary || diffSummary || "(아직 Diff 요약이 없습니다.)";

  useEffect(() => {
    void loadUsage(initialSessions[0]?.id ?? null).catch(() => {
      // 사용량 표시는 실패해도 회의 화면은 그대로 둡니다.
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selectedProjectId) return;
    void loadTree(selectedProjectId);
    void loadProjectContext(selectedProjectId);
  }, [selectedProjectId]);

  useEffect(() => {
    if (!selectedSessionId) return;
    const running =
      currentSession?.status === "running" ||
      grokView?.run?.status === "queued" ||
      grokView?.run?.status === "running";
    if (!running) return;

    const timer = window.setInterval(() => {
      void Promise.all([loadGrok(selectedSessionId), loadApply(selectedSessionId)])
        .then(() => loadSession(selectedSessionId))
        .catch(() => {
          // 폴링 실패는 다음 주기에 다시 시도합니다.
        });
    }, 2000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSessionId, currentSession?.status, grokView?.run?.status]);

  useEffect(() => {
    const running =
      currentSession?.status === "running" ||
      grokView?.run?.status === "queued" ||
      grokView?.run?.status === "running";
    if (running) {
      grokWasRunning.current = true;
      showWorking("승인 및 반영 중");
      return;
    }
    if (!grokWasRunning.current) return;
    grokWasRunning.current = false;
    const status = applyView?.run?.status || grokView?.run?.status;
    if (status === "success") {
      showDone("로컬 반영과 검증을 마쳤습니다.");
      return;
    }
    if (status === "failed" || status === "halted") {
      showFailed(applyView?.report || grokView?.haltSummary || grokNotice || "로컬 반영에 실패했습니다.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSession?.status, grokView?.run?.status, applyView?.run?.status, applyView?.report, grokView?.haltSummary, grokNotice]);

  useEffect(() => {
    if (!initialSessions[0]) return;
    void loadSession(initialSessions[0].id).catch((caught: unknown) => {
      setError(
        caught instanceof Error ? caught.message : "회의를 읽지 못했습니다.",
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function showToast(text: string) {
    setToast(text);
    window.setTimeout(() => setToast(null), 2200);
  }

  function clearWorkStatusTimer() {
    if (workStatusTimer.current !== null) {
      window.clearTimeout(workStatusTimer.current);
      workStatusTimer.current = null;
    }
  }

  function showWorking(text: string) {
    clearWorkStatusTimer();
    setWorkStatus({ kind: "working", text });
  }

  function showDone(text: string) {
    clearWorkStatusTimer();
    setWorkStatus({ kind: "done", text });
    workStatusTimer.current = window.setTimeout(() => {
      setWorkStatus(null);
      workStatusTimer.current = null;
    }, 2800);
  }

  function showFailed(text: string) {
    clearWorkStatusTimer();
    setWorkStatus({ kind: "failed", text });
  }

  async function loadUsage(sessionId: number | null) {
    const query = sessionId ? `?sessionId=${sessionId}` : "";
    const response = await fetch(`/api/usage${query}`);
    const data = (await response.json()) as UsageReport & { error?: string };
    if (!response.ok) {
      throw new Error(data.error || "사용량을 읽지 못했습니다.");
    }
    setUsage({ session: data.session, month: data.month });
  }

  async function refreshLists() {
    const [projectRes, sessionRes] = await Promise.all([
      fetch("/api/projects"),
      fetch("/api/sessions"),
    ]);
    const projectData = (await projectRes.json()) as {
      projects?: Project[];
      error?: string;
    };
    const sessionData = (await sessionRes.json()) as {
      sessions?: Session[];
      error?: string;
    };
    if (!projectRes.ok) {
      throw new Error(projectData.error || "프로젝트 목록을 읽지 못했습니다.");
    }
    if (!sessionRes.ok) {
      throw new Error(sessionData.error || "회의 목록을 읽지 못했습니다.");
    }
    setProjects(projectData.projects ?? []);
    setSessions(sessionData.sessions ?? []);
    const refreshed = (projectData.projects ?? []).find(
      (item) => item.id === selectedProjectId,
    );
    if (refreshed) {
      setWorkDirDraft(refreshed.work_dir ?? "");
    }
  }

  async function loadSession(sessionId: number) {
    const seq = loadSeq.current + 1;
    loadSeq.current = seq;
    const response = await fetch(`/api/sessions/${sessionId}`);
    const data = (await response.json()) as SessionDetail & { error?: string };
    if (!response.ok) {
      throw new Error(data.error || "회의를 읽지 못했습니다.");
    }
    if (seq !== loadSeq.current) return;

    setSelectedSessionId(data.session.id);
    setSelectedProjectId(data.session.project_id);
    setCurrentSession(data.session);
    setMessages(data.messages);
    setWorkspaceStep(inferStep(data.session, data.messages));

    const savedAgenda = latestMessage(data.messages, "round1", "user");
    const savedCode = latestMessage(data.messages, "round1", "system");
    const savedNote = latestMessage(data.messages, "user_feedback", "user");
    setAgenda(savedAgenda?.content ?? "");
    setCodeContext(
      savedCode && savedCode.content !== EMPTY_CODE_PLACEHOLDER
        ? visibleCheckedFilesContext(savedCode.content)
        : "",
    );
    setFeedback(savedNote?.content ?? "");
    await loadUsage(data.session.id);
    await loadGrok(data.session.id);
    await loadApply(data.session.id);
  }

  async function loadGrok(sessionId: number) {
    const response = await fetch(`/api/sessions/${sessionId}/run-grok`);
    const data = (await response.json()) as GrokRunView & { error?: string };
    if (!response.ok) {
      throw new Error(data.error || "실행 상태를 읽지 못했습니다.");
    }
    setGrokView({
      run: data.run,
      prUrl: data.prUrl,
      canRetry: data.canRetry,
      haltSummary: data.haltSummary,
      missingCommand: data.missingCommand,
    });
    if (data.session) {
      setCurrentSession(data.session);
    }
  }

  async function loadApply(sessionId: number) {
    const response = await fetch(`/api/sessions/${sessionId}/apply-local`);
    const data = (await response.json()) as LocalApplyView & { error?: string };
    if (!response.ok) {
      throw new Error(data.error || "반영 상태를 읽지 못했습니다.");
    }
    setApplyView({
      run: data.run,
      canApply: data.canApply,
      canRollback: data.canRollback,
      safetyTag: data.safetyTag,
      report: data.report,
      missingCommand: data.missingCommand,
    });
    if (data.session) {
      setCurrentSession(data.session);
    }
  }

  function buildProblemAgenda(): string {
    return [
      "## 오류·요구사항",
      agenda.trim() || "(적지 않음)",
      "",
      "## 깨지면 안 되는 기능",
      keepFeatures.trim() || "(따로 적지 않음)",
      "",
      "## DB 기준",
      keepDb.trim() || "기존 DB 데이터는 삭제하거나 덮어쓰지 않습니다.",
      "",
      "## NAS 연동 기준",
      keepNas.trim() || "기존 NAS 파일은 삭제하거나 덮어쓰지 않습니다.",
    ].join("\n");
  }

  async function handleRunGrok() {
    if (!selectedSessionId) {
      setError("먼저 왼쪽에서 회의를 만들거나 골라 주세요.");
      return;
    }
    setError(null);
    setGrokNotice(null);
    setMergeNotice(null);
    setGrokStarting(true);
    showWorking("그록빌드 실행 중");
    try {
      const response = await fetch(`/api/sessions/${selectedSessionId}/run-grok`, {
        method: "POST",
      });
      const data = (await response.json()) as GrokRunView & {
        error?: string;
        run_id?: number;
      };
      if (!response.ok) {
        const message = data.error || "그록빌드를 시작하지 못했습니다.";
        setGrokNotice(message);
        showFailed(message);
        throw new Error(message);
      }
      setGrokView({
        run: data.run,
        prUrl: data.prUrl,
        canRetry: data.canRetry,
        haltSummary: data.haltSummary,
        missingCommand: data.missingCommand,
      });
      setRightTab("runs");
      await refreshLists();
      await loadSession(selectedSessionId);
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "그록빌드를 시작하지 못했습니다.";
      setError(message);
      showFailed(message);
    } finally {
      setGrokStarting(false);
    }
  }

  async function handleLocalApply() {
    if (!selectedSessionId) {
      setError("먼저 왼쪽에서 회의를 만들거나 골라 주세요.");
      return;
    }
    if (!finalPrompt) {
      setMergeNotice("최종 지시문이 있을 때만 승인하고 반영할 수 있습니다.");
      return;
    }
    setError(null);
    setMergeNotice(null);
    setBusy(true);
    showWorking("승인 및 반영 중");
    try {
      const response = await fetch(
        `/api/sessions/${selectedSessionId}/apply-local`,
        { method: "POST" },
      );
      const data = (await response.json()) as LocalApplyView & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || "승인과 반영을 시작하지 못했습니다.");
      }
      setApplyView({
        run: data.run,
        canApply: data.canApply,
        canRollback: data.canRollback,
        safetyTag: data.safetyTag,
        report: data.report,
        missingCommand: data.missingCommand,
      });
      await refreshLists();
      await loadSession(selectedSessionId);
    } catch (caught) {
      const message =
        caught instanceof Error
          ? caught.message
          : "승인과 반영을 진행하지 못했습니다.";
      setError(message);
      setMergeNotice(message);
      showFailed(message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRollbackLocal() {
    if (!selectedSessionId) {
      setError("먼저 왼쪽에서 회의를 만들거나 골라 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    showWorking("직전 상태로 되돌리는 중");
    try {
      const response = await fetch(
        `/api/sessions/${selectedSessionId}/rollback-local`,
        { method: "POST" },
      );
      const data = (await response.json()) as { error?: string; message?: string };
      if (!response.ok) {
        throw new Error(data.error || "직전 상태로 되돌리지 못했습니다.");
      }
      setMergeNotice(data.message || "직전 상태로 되돌렸습니다.");
      showDone(data.message || "직전 상태로 되돌렸습니다.");
      await loadApply(selectedSessionId);
      await loadSession(selectedSessionId);
    } catch (caught) {
      const message =
        caught instanceof Error
          ? caught.message
          : "직전 상태로 되돌리지 못했습니다.";
      setError(message);
      showFailed(message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveWorkDir() {
    if (!selectedProjectId) {
      setError("먼저 프로젝트를 골라 주세요.");
      return;
    }
    setError(null);
    setWorkDirNotice(null);
    setBusy(true);
    try {
      const response = await fetch(`/api/projects/${selectedProjectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ work_dir: workDirDraft }),
      });
      const data = (await response.json()) as { project?: Project; error?: string };
      if (!response.ok || !data.project) {
        throw new Error(data.error || "작업 폴더를 저장하지 못했습니다.");
      }
      await refreshLists();
      setWorkDirDraft(data.project.work_dir ?? "");
      setWorkDirNotice(
        data.project.work_dir
          ? "작업 폴더를 저장했습니다."
          : "작업 폴더를 비웠습니다. 로컬 반영은 건너뜁니다.",
      );
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "작업 폴더를 저장하지 못했습니다.";
      setWorkDirNotice(message);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function loadGithubRepos() {
    setGithubReposLoading(true);
    setGithubReposError(null);
    try {
      const response = await fetch("/api/github/repos");
      const data = (await response.json()) as {
        repos?: GithubRepoItem[];
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error || "저장소 목록을 읽지 못했습니다.");
      }
      setGithubRepos(data.repos ?? []);
    } catch (caught) {
      setGithubRepos([]);
      setGithubReposError(
        caught instanceof Error ? caught.message : "저장소 목록을 읽지 못했습니다.",
      );
    } finally {
      setGithubReposLoading(false);
    }
  }

  async function openProjectModal() {
    setProjectModalOpen(true);
    setProjectModalTab("github");
    setRepoQuery("");
    await loadGithubRepos();
  }

  async function registerProject(input: {
    name: string;
    repo_url?: string;
    default_branch?: string;
    local_path?: string;
  }) {
    setError(null);
    setBusy(true);
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await response.json()) as { project?: Project; error?: string };
      if (!response.ok || !data.project) {
        throw new Error(data.error || "프로젝트를 저장하지 못했습니다.");
      }
      setProjectName("");
      setDefaultBranch("main");
      setLocalPath("");
      setProjectModalOpen(false);
      await refreshLists();
      setSelectedProjectId(data.project.id);
      setWorkDirDraft(data.project.work_dir ?? "");
      setWorkDirNotice(null);
      setSelectedSessionId(null);
      setCurrentSession(null);
      setMessages([]);
      setTree([]);
      setSelectedPaths([]);
      setSyncedAt(null);
      setSyncedBranch(null);
      setSyncNotice(null);
      setDiffSummary("");
      if (input.local_path) {
        const syncRes = await fetch(`/api/projects/${data.project.id}/sync`, {
          method: "POST",
        });
        if (syncRes.ok) {
          await loadTree(data.project.id);
        }
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "프로젝트를 저장하지 못했습니다.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRegisterGithubRepo(repo: GithubRepoItem) {
    await registerProject({
      name: repo.fullName,
      repo_url: repo.htmlUrl,
      default_branch: repo.defaultBranch,
    });
  }

  async function handleCreateLocalProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await registerProject({
      name: projectName,
      local_path: localPath,
      default_branch: defaultBranch,
    });
  }

  async function handleCreateSession(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProjectId) {
      setError("먼저 프로젝트를 골라 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project_id: selectedProjectId,
          title: sessionTitle.trim() || "새 회의",
        }),
      });
      const data = (await response.json()) as {
        session?: Session;
        error?: string;
      };
      if (!response.ok || !data.session) {
        throw new Error(data.error || "회의를 만들지 못했습니다.");
      }
      setSessionTitle("");
      setSessionModalOpen(false);
      await refreshLists();
      await loadSession(data.session.id);
      setWorkspaceStep(1);
      setMobileTab("meet");
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "회의를 만들지 못했습니다.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirmPendingDelete() {
    if (!pendingDelete) return;
    setError(null);
    setBusy(true);
    try {
      if (pendingDelete.kind === "project") {
        const project = pendingDelete.project;
        const response = await fetch(`/api/projects/${project.id}`, { method: "DELETE" });
        const data = (await response.json()) as { error?: string };
        if (!response.ok) {
          throw new Error(data.error || "프로젝트를 지우지 못했습니다.");
        }
        await refreshLists();
        if (selectedProjectId === project.id) {
          setSelectedProjectId(null);
          setSelectedSessionId(null);
          setCurrentSession(null);
          setMessages([]);
          setProjectContext(null);
        }
      } else {
        const session = pendingDelete.session;
        const response = await fetch(`/api/sessions/${session.id}`, { method: "DELETE" });
        const data = (await response.json()) as { error?: string };
        if (!response.ok) {
          throw new Error(data.error || "회의를 지우지 못했습니다.");
        }
        await refreshLists();
        if (selectedSessionId === session.id) {
          setSelectedSessionId(null);
          setCurrentSession(null);
          setMessages([]);
        }
      }
      setPendingDelete(null);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "항목을 지우지 못했습니다.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function runCrossDiscuss(extra = false) {
    if (!selectedSessionId) {
      setError("먼저 왼쪽에서 회의를 만들거나 골라 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    showWorking("교차분석 중");
    try {
      const response = await fetch(
        `/api/sessions/${selectedSessionId}/cross-discuss`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ feedback, extra }),
        },
      );
      const data = (await response.json()) as SessionDetail & {
        error?: string;
        results?: Array<{ provider: string; ok: boolean; error?: string }>;
      };
      if (data.session) {
        setCurrentSession(data.session);
        setMessages(data.messages ?? []);
        setFeedback("");
        await refreshLists();
        await loadUsage(data.session.id);
      }
      if (!response.ok) {
        const detail =
          data.results
            ?.filter((item) => !item.ok && item.error)
            .map((item) => `${item.provider}: ${item.error}`)
            .join(" / ") || data.error;
        throw new Error(detail || "교차 토론을 진행하지 못했습니다.");
      }
      setWorkspaceStep(3);
      if (data.error) {
        setError(data.error);
        showFailed(data.error);
      } else {
        showWorking("최종 지시문 작성 중");
        const finalized = await fetch(`/api/sessions/${selectedSessionId}/finalize`, {
          method: "POST",
        });
        const finalizedData = (await finalized.json()) as SessionDetail & {
          error?: string;
        };
        if (finalizedData.session) {
          setCurrentSession(finalizedData.session);
          setMessages(finalizedData.messages ?? []);
        }
        if (!finalized.ok) {
          throw new Error(finalizedData.error || "최종 지시문을 만들지 못했습니다.");
        }
        setWorkspaceStep(4);
        showDone("교차분석과 합의를 마쳤습니다.");
      }
    } catch (caught) {
      const message =
        caught instanceof Error
          ? caught.message
          : "교차 토론을 진행하지 못했습니다.";
      setError(message);
      showFailed(message);
    } finally {
      setBusy(false);
    }
  }

  async function runFinalize() {
    if (!selectedSessionId) {
      setError("먼저 왼쪽에서 회의를 만들거나 골라 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    showWorking("최종 지시문 작성 중");
    try {
      if (feedback.trim()) {
        const saved = await fetch(`/api/sessions/${selectedSessionId}/discuss`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "user_feedback", feedback }),
        });
        if (!saved.ok) {
          const savedData = (await saved.json()) as { error?: string };
          throw new Error(savedData.error || "중간 개입을 저장하지 못했습니다.");
        }
      }
      const response = await fetch(`/api/sessions/${selectedSessionId}/finalize`, {
        method: "POST",
      });
      const data = (await response.json()) as SessionDetail & { error?: string };
      if (data.session) {
        setCurrentSession(data.session);
        setMessages(data.messages ?? []);
        setFeedback("");
        await refreshLists();
        await loadUsage(data.session.id);
      }
      if (!response.ok) {
        throw new Error(data.error || "최종 지시문을 만들지 못했습니다.");
      }
      setWorkspaceStep(3);
      showDone("최종 지시문 작성을 마쳤습니다.");
    } catch (caught) {
      const message =
        caught instanceof Error
          ? caught.message
          : "최종 지시문을 만들지 못했습니다.";
      setError(message);
      showFailed(message);
    } finally {
      setBusy(false);
    }
  }

  async function runDiscuss(action: "round1" | "user_feedback" | "round2") {
    if (!selectedSessionId) {
      setError("먼저 왼쪽에서 회의를 만들거나 골라 주세요.");
      return;
    }
    if (action === "round1" && !agenda.trim()) {
      setError("오류나 요구사항을 적어 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    showWorking(
      action === "round1"
        ? "1차 분석 중"
        : action === "user_feedback"
          ? "중간 개입 저장 중"
          : "최종 지시문 작성 중",
    );
    try {
      const response = await fetch(`/api/sessions/${selectedSessionId}/discuss`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          agenda: action === "round1" ? buildProblemAgenda() : agenda,
          codeContext,
          feedback,
        }),
      });
      const data = (await response.json()) as SessionDetail & {
        error?: string;
        results?: Array<{ provider: string; ok: boolean; error?: string }>;
      };

      if (data.session) {
        setCurrentSession(data.session);
        setMessages(data.messages ?? []);
        await refreshLists();
        await loadUsage(data.session.id);
      }

      if (!response.ok) {
        const detail =
          data.results
            ?.filter((item) => !item.ok && item.error)
            .map((item) => `${item.provider}: ${item.error}`)
            .join(" / ") || data.error;
        throw new Error(detail || "회의를 진행하지 못했습니다.");
      }

      if (action === "round1") setWorkspaceStep(2);
      if (action === "round2") setWorkspaceStep(4);

      if (data.error) {
        setError(data.error);
        showFailed(data.error);
      } else if (action === "round1") {
        showDone("1차 분석을 마쳤습니다.");
      } else if (action === "user_feedback") {
        showDone("중간 개입을 저장했습니다.");
      } else {
        showDone("최종 지시문 작성을 마쳤습니다.");
      }
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "회의를 진행하지 못했습니다.";
      setError(message);
      showFailed(message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyPrompt() {
    if (!finalPrompt) return;
    try {
      await navigator.clipboard.writeText(finalPrompt);
      showToast("복사 완료");
    } catch {
      setError("복사하지 못했습니다. 지시문을 직접 선택해 복사해 주세요.");
    }
  }

  async function loadTree(projectId: number) {
    const [treeRes, syncRes] = await Promise.all([
      fetch(`/api/projects/${projectId}/tree`),
      fetch(`/api/projects/${projectId}/sync`),
    ]);
    const syncData = (await syncRes.json()) as {
      syncedAt?: string | null;
      branch?: string | null;
      error?: string;
    };
    if (syncRes.ok) {
      setSyncedAt(syncData.syncedAt ?? null);
      setSyncedBranch(syncData.branch ?? null);
    }

    const treeData = (await treeRes.json()) as {
      files?: TreeEntry[];
      syncedAt?: string | null;
      error?: string;
    };
    if (!treeRes.ok) {
      setTree([]);
      // 아직 한 번도 불러오지 않은 경우는 안내 문구만 두고, 불러온 뒤 실패는 바로 보여 줍니다.
      if (syncData.syncedAt) {
        const message = treeData.error || "파일 목록을 읽지 못했습니다.";
        setError(message);
        showToast(message);
      }
      return;
    }
    setTree(treeData.files ?? []);
    if (treeData.syncedAt) setSyncedAt(treeData.syncedAt);
  }

  async function loadProjectContext(projectId: number) {
    try {
      const response = await fetch(`/api/projects/${projectId}/context`);
      const data = (await response.json()) as {
        context?: ProjectContextView;
        error?: string;
      };
      if (!response.ok || !data.context) {
        setProjectContext(null);
        return;
      }
      setProjectContext(data.context);
    } catch {
      setProjectContext(null);
    }
  }

  async function handleSyncCode() {
    if (!selectedProjectId) {
      setError("먼저 프로젝트를 골라 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    showWorking("코드 불러오는 중");
    try {
      const response = await fetch(`/api/projects/${selectedProjectId}/sync`, {
        method: "POST",
      });
      const data = (await response.json()) as {
        syncedAt?: string;
        branch?: string;
        notice?: string | null;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error || "코드를 불러오지 못했습니다.");
      }
      setSyncedAt(data.syncedAt ?? new Date().toISOString());
      setSyncedBranch(data.branch ?? null);
      setSyncNotice(data.notice ?? null);
      await loadTree(selectedProjectId);
      await loadProjectContext(selectedProjectId);
      await refreshLists();
      const treeRes = await fetch(`/api/projects/${selectedProjectId}/tree`);
      const treeData = (await treeRes.json()) as {
        files?: TreeEntry[];
        error?: string;
      };
      if (!treeRes.ok) {
        throw new Error(treeData.error || "파일 목록을 읽지 못했습니다.");
      }
      const visibleFiles = (treeData.files ?? []).filter(
        (file) => !file.blocked && !file.path.endsWith("/"),
      );
      if (visibleFiles.length === 0) {
        throw new Error(
          data.notice ||
            "코드는 불러왔지만 보여 줄 파일이 없습니다. 민감 파일만 있거나 저장소가 비어 있습니다.",
        );
      }
      showDone(
        data.notice ||
          `코드 ${visibleFiles.length}개 파일을 불러왔습니다.`,
      );
      showToast(
        data.notice ||
          `코드 ${visibleFiles.length}개 파일을 불러왔습니다.`,
      );
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "코드를 불러오지 못했습니다.";
      setError(message);
      showFailed(message);
      showToast(message);
    } finally {
      setBusy(false);
    }
  }

  async function applySelectedFiles(paths: string[]) {
    setSelectedPaths(paths);
    if (!selectedProjectId || paths.length === 0) {
      return;
    }
    try {
      const response = await fetch(`/api/projects/${selectedProjectId}/files`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths }),
      });
      const data = (await response.json()) as {
        files?: Array<{
          path: string;
          blocked: boolean;
          reason: string | null;
          content: string | null;
        }>;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error || "파일 내용을 읽지 못했습니다.");
      }
      const chunks = (data.files ?? []).map((file) => {
        if (file.blocked || !file.content) {
          return `## ${file.path}\n(차단됨: ${file.reason ?? "내용 없음"})`;
        }
        return `## ${file.path}\n${file.content}`;
      });
      setCodeContext(chunks.join("\n\n"));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "파일 내용을 읽지 못했습니다.",
      );
    }
  }

  async function handleLoadDiff() {
    if (!selectedProjectId) {
      setError("먼저 프로젝트를 골라 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const response = await fetch(`/api/projects/${selectedProjectId}/diff`);
      const data = (await response.json()) as { diff?: string; error?: string };
      if (!response.ok) {
        throw new Error(data.error || "변경 내역을 읽지 못했습니다.");
      }
      setDiffSummary(data.diff ?? "");
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "변경 내역을 읽지 못했습니다.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleScreenshotChange(files: FileList | null) {
    if (!files || files.length === 0) return;
    const next: ScreenshotItem[] = [];
    for (const file of Array.from(files).slice(0, 3)) {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result ?? "");
          const comma = result.indexOf(",");
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(new Error("이미지를 읽지 못했습니다."));
        reader.readAsDataURL(file);
      });
      next.push({
        name: file.name,
        mimeType: file.type || "image/png",
        dataBase64,
      });
    }
    setScreenshots(next);
  }

  async function handleReview() {
    if (!selectedSessionId) {
      setError("먼저 왼쪽에서 회의를 만들거나 골라 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    showWorking("합동 검토 중");
    try {
      const response = await fetch(`/api/sessions/${selectedSessionId}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          errorLog,
          codeContext,
          screenshots: screenshots.map((item) => ({
            mimeType: item.mimeType,
            dataBase64: item.dataBase64,
          })),
        }),
      });
      const data = (await response.json()) as SessionDetail & {
        error?: string;
        results?: Array<{ provider: string; ok: boolean; error?: string }>;
      };
      if (data.session) {
        setCurrentSession(data.session);
        setMessages(data.messages ?? []);
        await refreshLists();
        await loadUsage(data.session.id);
        setWorkspaceStep(4);
      }
      if (!response.ok) {
        const detail =
          data.results
            ?.filter((item) => !item.ok && item.error)
            .map((item) => `${item.provider}: ${item.error}`)
            .join(" / ") || data.error;
        throw new Error(detail || "합동 검토에 실패했습니다.");
      }
      showDone("합동 검토를 마쳤습니다.");
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "합동 검토에 실패했습니다.";
      setError(message);
      showFailed(message);
    } finally {
      setBusy(false);
    }
  }

  async function handleHealthCheck() {
    setChecking(true);
    setError(null);
    showWorking("연결 점검 중");
    try {
      const response = await fetch("/api/health-ai", { method: "POST" });
      const data = (await response.json()) as AiHealthReport & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || "연결 상태를 확인하지 못했습니다.");
      }
      setHealth(data);
      const failed = data.results.filter((item) => !item.ok);
      if (failed.length > 0) {
        showFailed(
          `연결 점검 실패: ${failed
            .map((item) => `${item.provider}${item.error ? ` · ${item.error}` : ""}`)
            .join(" / ")}`,
        );
      } else {
        showDone("연결 점검을 마쳤습니다.");
      }
    } catch (caught) {
      const message =
        caught instanceof Error
          ? caught.message
          : "연결 상태를 확인하지 못했습니다.";
      setError(message);
      showFailed(message);
    } finally {
      setChecking(false);
    }
  }

  /** Dev 안의 프로젝트를 읽기만 해서 한 번에 점검합니다. */
  async function handleDevInspect() {
    setInspectingDev(true);
    setError(null);
    showWorking("Dev 프로젝트 점검 중");
    try {
      const response = await fetch("/api/dev-projects/inspect", { method: "POST" });
      const data = (await response.json()) as DevInspectReport & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || "Dev 프로젝트를 점검하지 못했습니다.");
      }
      setDevInspect(data);
      setDevInspectOpen(true);
      if (data.failCount > 0) {
        showFailed(
          `Dev 프로젝트 ${data.total}개 중 ${data.failCount}개를 점검하지 못했습니다. 나머지 결과는 화면에 있습니다.`,
        );
      } else {
        showDone(`Dev 프로젝트 ${data.okCount}개 점검을 마쳤습니다.`);
      }
    } catch (caught) {
      const message =
        caught instanceof Error
          ? caught.message
          : "Dev 프로젝트를 점검하지 못했습니다.";
      setError(message);
      showFailed(message);
    } finally {
      setInspectingDev(false);
    }
  }

  const listPanel = (
    <section className="flex h-full min-h-0 flex-col gap-5 overflow-y-auto p-5">
      <div>
        <h2 className="text-lg font-semibold">프로젝트와 회차</h2>
        <p className="mt-1 text-sm text-[#8B949E]">회의할 저장소와 회차를 고릅니다.</p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => void openProjectModal()}
          className={BTN_PRIMARY}
        >
          + 새 프로젝트
        </button>
        <button
          type="button"
          disabled={!selectedProjectId}
          onClick={() => setSessionModalOpen(true)}
          className={BTN_GHOST}
        >
          + 새 회차
        </button>
      </div>

      <ul className="space-y-3">
        {projects.length === 0 ? (
          <li className="text-sm text-[#8B949E]">아직 프로젝트가 없습니다.</li>
        ) : (
          projects.map((project) => {
            const sessionsForProject = sessions.filter(
              (item) => item.project_id === project.id,
            );
            const selected = selectedProjectId === project.id;
            return (
              <li key={project.id} className="space-y-2">
                <div className="group relative">
                  <button
                    type="button"
                    onClick={() => {
                      loadSeq.current += 1;
                      setSelectedProjectId(project.id);
                      setWorkDirDraft(project.work_dir ?? "");
                      setWorkDirNotice(null);
                      setSelectedSessionId(null);
                      setCurrentSession(null);
                      setMessages([]);
                      setWorkspaceStep(1);
                    }}
                    className={`w-full rounded-xl border px-3 py-3 pr-12 text-left text-sm leading-5 ${
                      selected
                        ? "border-emerald-500 bg-emerald-500/10"
                        : "border-[#2A313C] bg-[#161B22]"
                    }`}
                  >
                    <span className="block whitespace-normal break-words">{project.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`${project.name} 삭제`}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setPendingDelete({ kind: "project", project });
                    }}
                    className="absolute right-2 top-2 z-10 rounded-lg px-2 py-1 text-xs text-[#8B949E] opacity-100 hover:bg-red-500/20 hover:text-red-300 lg:opacity-0 lg:group-hover:opacity-100"
                  >
                    삭제
                  </button>
                </div>
                {selected ? (
                  <div className={`${CARD} grid gap-2 p-3`}>
                    <label className="grid gap-1 text-xs text-[#8B949E]">
                      작업 폴더
                      <input
                        value={workDirDraft}
                        onChange={(event) => setWorkDirDraft(event.target.value)}
                        className={INPUT}
                        placeholder="~/Dev/Smart-Clip"
                      />
                    </label>
                    <p className="text-xs leading-5 text-[#8B949E]">
                      승인 뒤 이 폴더가 깨끗할 때만 기본 브랜치를 받아 옵니다.
                    </p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveWorkDir()}
                      className={BTN_GHOST}
                    >
                      작업 폴더 저장
                    </button>
                    {workDirNotice ? (
                      <p className="text-xs text-[#C9D1D9]">{workDirNotice}</p>
                    ) : null}
                  </div>
                ) : null}
                {selected ? (
                  <ul className="ml-2 space-y-2 border-l border-[#2A313C] pl-3">
                    {sessionsForProject.length === 0 ? (
                      <li className="text-sm text-[#8B949E]">이 프로젝트의 회차가 없습니다.</li>
                    ) : (
                      sessionsForProject.map((session) => (
                        <li key={session.id} className="group relative">
                          <button
                            type="button"
                            onClick={() => {
                              void loadSession(session.id)
                                .then(() => setMobileTab("meet"))
                                .catch((caught: unknown) => {
                                  setError(
                                    caught instanceof Error
                                      ? caught.message
                                      : "회의를 읽지 못했습니다.",
                                  );
                                });
                            }}
                            className={`w-full rounded-xl border px-3 py-3 pr-12 text-left text-sm ${
                              selectedSessionId === session.id
                                ? "border-blue-500 bg-blue-500/10"
                                : "border-[#2A313C] bg-[#161B22]"
                            }`}
                          >
                            <span className="block whitespace-normal break-words font-medium">
                              {session.round_number}회 · {session.title}
                            </span>
                            <span
                              className={`mt-2 inline-block rounded-full px-2 py-0.5 text-xs ${
                                session.status === "running"
                                  ? "bg-amber-500/20 text-amber-300"
                                  : session.status === "halted"
                                    ? "bg-red-500/20 text-red-300"
                                    : "bg-[#0F1117] text-[#8B949E]"
                              }`}
                            >
                              {STATUS_LABEL[session.status]}
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label={`${session.title} 삭제`}
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              setPendingDelete({ kind: "session", session });
                            }}
                            className="absolute right-2 top-2 z-10 rounded-lg px-2 py-1 text-xs text-[#8B949E] opacity-100 hover:bg-red-500/20 hover:text-red-300 lg:opacity-0 lg:group-hover:opacity-100"
                          >
                            삭제
                          </button>
                        </li>
                      ))
                    )}
                    <li>
                      <button
                        type="button"
                        onClick={() => setSessionModalOpen(true)}
                        className={`w-full ${BTN_GHOST}`}
                      >
                        + 새 회차
                      </button>
                    </li>
                  </ul>
                ) : null}
              </li>
            );
          })
        )}
      </ul>

      <div className={`mt-auto ${CARD} p-4`}>
        <button
          type="button"
          onClick={() => void handleDevInspect()}
          disabled={inspectingDev || checking}
          className="mb-3 block text-sm text-blue-300 underline disabled:opacity-60"
        >
          {inspectingDev ? "Dev 프로젝트 점검 중" : "Dev 프로젝트 한 번에 점검"}
        </button>
        {devInspect ? (
          <button
            type="button"
            onClick={() => setDevInspectOpen(true)}
            className="mb-3 block text-left text-xs text-[#8B949E] underline"
          >
            최근 점검: 성공 {devInspect.okCount} · 실패 {devInspect.failCount}
          </button>
        ) : (
          <p className="mb-3 text-xs text-[#8B949E]">
            Dev 안의 폴더를 읽기만 해서 구조, 보안 필터, 동기화 기록을 봅니다.
          </p>
        )}
        <button
          type="button"
          onClick={() => void handleHealthCheck()}
          disabled={checking || inspectingDev}
          className="text-sm text-blue-300 underline disabled:opacity-60"
        >
          {checking ? "연결 점검 중" : "3사 AI 연결 상태 점검"}
        </button>
        {health ? (
          <ul className="mt-2 space-y-1 text-xs text-[#8B949E]">
            {health.results.map((item) => (
              <li key={item.provider}>
                {item.provider}: {item.ok ? "성공" : `실패 · ${item.error ?? ""}`}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );

  const progressBar = (
    <div className="grid grid-cols-4 gap-2">
      {([1, 2, 3, 4] as WorkspaceStep[]).map((step) => {
        const active = workspaceStep === step;
        return (
          <button
            key={step}
            type="button"
            onClick={() => setWorkspaceStep(step)}
            className={`rounded-2xl border px-3 py-3 text-left ${
              active
                ? "border-emerald-500 bg-emerald-500/10"
                : "border-[#2A313C] bg-[#161B22]"
            }`}
          >
            <span className="block text-xs text-[#8B949E]">{step}단계</span>
            <span className={`mt-1 block ${active ? "text-base font-semibold" : "text-sm text-[#8B949E]"}`}>
              {STEP_LABEL[step]}
            </span>
          </button>
        );
      })}
    </div>
  );

  const meetPanel = (
    <section className="flex h-full min-h-0 flex-col gap-5 overflow-y-auto p-5 md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">
            {currentSession
              ? `${currentSession.round_number}회 · ${currentSession.title}`
              : "회의를 골라 주세요"}
          </h2>
          <p className="mt-1 text-sm text-[#8B949E]">
            {selectedProject?.name || "왼쪽에서 프로젝트를 고르세요."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setRightOpen((open) => !open)}
          className="hidden rounded-xl border border-[#2A313C] px-3 py-2 text-xs lg:inline-flex"
        >
          {rightOpen ? "오른쪽 접기" : "오른쪽 펼치기"}
        </button>
      </div>

      {progressBar}

      {canOpenFollowUp ? (
        <div className={`${CARD} flex flex-wrap items-center justify-between gap-3 p-4`}>
          <p className="text-sm text-[#8B949E]">
            이 회차는 다시 볼 수 있습니다. 이어서 새 회의를 열려면 새 회차를 만드세요.
          </p>
          <button
            type="button"
            onClick={() => setSessionModalOpen(true)}
            className={BTN_PRIMARY}
          >
            + 새 회차
          </button>
        </div>
      ) : null}

      {workspaceStep === 1 ? (
        <div className={`${CARD} grid gap-4 p-5`}>
          <h3 className="text-lg font-semibold">1. 문제 확인</h3>
          <p className="text-sm text-[#8B949E]">
            먼저 고칠 문제와, 깨지면 안 되는 기준을 정리합니다. 그다음 세 모델이 따로 1차 분석을 합니다.
          </p>
          <span className="w-fit rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-xs text-emerald-300">
            자동 포함됨: 프로젝트 구조 + README/설정 파일
          </span>
          <label className="grid gap-2 text-sm">
            오류·요구사항
            <textarea
              value={agenda}
              onChange={(event) => setAgenda(event.target.value)}
              rows={8}
              className={`${INPUT} min-h-40`}
              placeholder="어떤 오류가 났는지, 무엇을 고치고 싶은지 적어 주세요."
            />
          </label>
          <label className="grid gap-2 text-sm">
            깨지면 안 되는 기능
            <textarea
              value={keepFeatures}
              onChange={(event) => setKeepFeatures(event.target.value)}
              rows={3}
              className={INPUT}
              placeholder="예: 기존 로그인, 목록 보기, 저장 기능은 그대로 둡니다."
            />
          </label>
          <label className="grid gap-2 text-sm">
            DB 기준
            <textarea
              value={keepDb}
              onChange={(event) => setKeepDb(event.target.value)}
              rows={3}
              className={INPUT}
              placeholder="예: 기존 회원·작업 기록은 지우지 않습니다."
            />
          </label>
          <label className="grid gap-2 text-sm">
            NAS 연동 기준
            <textarea
              value={keepNas}
              onChange={(event) => setKeepNas(event.target.value)}
              rows={3}
              className={INPUT}
              placeholder="예: NAS에 있는 영상과 결과 파일은 삭제하거나 덮어쓰지 않습니다."
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {selectedPaths.length === 0 ? (
              <span className="text-sm text-[#8B949E]">선택한 참고 파일이 없습니다.</span>
            ) : (
              selectedPaths.map((path) => (
                <span
                  key={path}
                  className="rounded-full border border-[#2A313C] bg-[#0F1117] px-3 py-1 text-xs"
                >
                  {path}
                </span>
              ))
            )}
          </div>
          <button
            type="button"
            disabled={busy || !selectedSessionId}
            onClick={() => void runDiscuss("round1")}
            className={BTN_PRIMARY}
          >
            {busy ? "1차 분석 중" : "1차 분석 시작"}
          </button>
        </div>
      ) : null}

      {workspaceStep === 2 ? (
        <div className="grid gap-4">
          <div className="lg:hidden">
            <div className="flex gap-2">
              {(["gemini", "chatgpt", "claude"] as OpinionTab[]).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setOpinionTab(tab)}
                  className={`rounded-full px-3 py-1 text-xs ${
                    opinionTab === tab
                      ? "bg-blue-500 text-white"
                      : "bg-[#161B22] text-[#8B949E]"
                  }`}
                >
                  {PROVIDER_SHORT[tab]}
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-3 lg:grid-cols-3">
            {(["gemini", "chatgpt", "claude"] as OpinionTab[]).map((provider) => {
              const opinion = round1Opinions[provider];
              return (
                <article
                  key={provider}
                  className={`${CARD} p-4 ${
                    opinionTab === provider ? "block" : "hidden lg:block"
                  }`}
                >
                  <h3 className="text-sm font-semibold">{PROVIDER_LABEL[provider]}</h3>
                  {opinion ? (
                    <>
                      <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-[#C9D1D9]">
                        {opinion.content}
                      </p>
                      <p className="mt-3 text-xs text-[#8B949E]">
                        입력 {opinion.input_tokens ?? "-"} · 출력 {opinion.output_tokens ?? "-"} 토큰
                      </p>
                    </>
                  ) : (
                    <p className="mt-3 text-sm text-[#8B949E]">아직 의견이 없습니다.</p>
                  )}
                </article>
              );
            })}
          </div>
          {hasRound1Opinions ? (
            <button
              type="button"
              disabled={busy || !selectedSessionId}
              onClick={() => setWorkspaceStep(3)}
              className={BTN_PRIMARY}
            >
              3. 교차분석·합의로 가기
            </button>
          ) : (
            <p className="text-sm text-[#8B949E]">아직 1차 분석이 없습니다. 1단계에서 시작해 주세요.</p>
          )}
        </div>
      ) : null}

      {workspaceStep === 3 ? (
        <div className="grid gap-4">
          <div className={`${CARD} grid gap-3 p-5`}>
            <h3 className="text-lg font-semibold">3. 교차분석·합의</h3>
            <p className="text-sm text-[#8B949E]">
              기본은 1회입니다. 서로의 1차 분석을 읽고 허점과 빠진 예외를 고친 뒤, 공동 결론과 최종 실행 지시문을 만듭니다.
              중간 의견을 넣거나 [추가 토론]을 눌렀을 때만 1회 더 합니다.
            </p>
            {hasRound1Opinions && crossRounds.length === 0 ? (
              <button
                type="button"
                disabled={busy || !selectedSessionId}
                onClick={() => void runCrossDiscuss(false)}
                className={BTN_PRIMARY}
              >
                {busy ? "교차분석 중" : "교차분석·합의 시작"}
              </button>
            ) : null}
          </div>
          {crossRounds.map((round) => (
            <div key={`cross-${round.roundNumber}`} className="grid gap-3">
              <h3 className="text-sm font-semibold text-emerald-300">
                {round.roundNumber}차 교차 토론
              </h3>
              <div className="grid gap-3 lg:grid-cols-3">
                {(["gemini", "chatgpt", "claude"] as OpinionTab[]).map((provider) => {
                  const opinion = round[provider];
                  return (
                    <article
                      key={`${round.roundNumber}-${provider}`}
                      className={`${CARD} border-emerald-500/30 p-4 ${
                        opinionTab === provider ? "block" : "hidden lg:block"
                      }`}
                    >
                      <h3 className="text-sm font-semibold">
                        {CROSS_PROVIDER_LABEL[provider]}
                      </h3>
                      {opinion ? (
                        <>
                          <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-[#C9D1D9]">
                            {opinion.content}
                          </p>
                          <p className="mt-3 text-xs text-[#8B949E]">
                            입력 {opinion.input_tokens ?? "-"} · 출력 {opinion.output_tokens ?? "-"} 토큰
                          </p>
                        </>
                      ) : (
                        <p className="mt-3 text-sm text-[#8B949E]">아직 의견이 없습니다.</p>
                      )}
                      <div className="mt-4 grid gap-2">
                        <label className="grid gap-1 text-xs text-[#8B949E]">
                          중간 개입
                          <textarea
                            value={feedback}
                            onChange={(event) => setFeedback(event.target.value)}
                            rows={3}
                            className={INPUT}
                            placeholder="이 의견을 보고 고칠 방향을 적어 주세요."
                          />
                        </label>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={busy || !selectedSessionId}
                            onClick={() => void runDiscuss("user_feedback")}
                            className={BTN_GHOST}
                          >
                            중간 개입
                          </button>
                          <button
                            type="button"
                            disabled={busy || !selectedSessionId}
                            onClick={() => void runCrossDiscuss(true)}
                            className={BTN_PRIMARY}
                          >
                            {busy ? "교차분석 중" : "추가 토론"}
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ))}
          <div className={`${CARD} grid gap-3 p-5`}>
            <label className="grid gap-2 text-sm">
              중간 개입
              <textarea
                value={feedback}
                onChange={(event) => setFeedback(event.target.value)}
                rows={4}
                className={INPUT}
                placeholder="1차 의견이나 교차 토론을 보고 고칠 방향을 적어 주세요."
              />
            </label>
            {savedFeedbacks.length > 0 ? (
              <div className="grid gap-1 text-xs text-[#8B949E]">
                {savedFeedbacks.map((item, index) => (
                  <p key={item.id}>
                    저장된 중간 개입 {index + 1}: {item.content}
                  </p>
                ))}
              </div>
            ) : savedFeedback ? (
              <p className="text-xs text-[#8B949E]">저장된 중간 개입: {savedFeedback.content}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !selectedSessionId}
                onClick={() => void runDiscuss("user_feedback")}
                className={BTN_GHOST}
              >
                중간 개입
              </button>
              {crossRounds.length === 1 ? (
                <button
                  type="button"
                  disabled={busy || !selectedSessionId}
                  onClick={() => void runCrossDiscuss(true)}
                  className={BTN_PRIMARY}
                >
                  {busy ? "교차분석 중" : "추가 토론"}
                </button>
              ) : null}
              {finalPrompt ? (
                <button
                  type="button"
                  onClick={() => setWorkspaceStep(4)}
                  className={BTN_BLUE}
                >
                  4. 로컬 반영·검증으로 가기
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {workspaceStep === 4 ? (
        <div className="grid gap-4">
          <div className={`${CARD} grid gap-4 p-5`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-lg font-semibold">4. 로컬 반영·검증</h3>
              <button
                type="button"
                disabled={!finalPrompt}
                onClick={() => void handleCopyPrompt()}
                className={BTN_GHOST}
              >
                원클릭 복사
              </button>
            </div>
            <p className="text-sm text-[#8B949E]">
              [승인 및 반영]을 누르면 프로젝트 작업 폴더에 최종 지시문을 직접 적용합니다.
              미저장 파일이 있으면 덮어쓰지 않고 멈춥니다.
            </p>
            {finalPrompt ? (
              <pre className="overflow-auto whitespace-pre-wrap rounded-xl border border-[#2A313C] bg-[#0F1117] p-4 font-mono text-sm leading-6 text-[#C9D1D9]">
                {finalPrompt}
              </pre>
            ) : round2Message ? (
              <p className="whitespace-pre-wrap text-sm text-red-300">{round2Message.content}</p>
            ) : (
              <p className="text-sm text-[#8B949E]">아직 최종 지시문이 없습니다. 3단계에서 교차분석·합의를 먼저 해 주세요.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !canLocalApply || currentSession?.status === "running"}
                onClick={() => void handleLocalApply()}
                className={BTN_PRIMARY}
              >
                {busy || currentSession?.status === "running" ? "승인 및 반영 중" : "승인 및 반영"}
              </button>
              <button
                type="button"
                disabled={busy || !applyView?.canRollback || currentSession?.status === "running"}
                onClick={() => void handleRollbackLocal()}
                className={BTN_GHOST}
              >
                {busy ? "직전 상태로 되돌리는 중" : "직전 상태로 되돌리기"}
              </button>
            </div>
            {applyView?.safetyTag ? (
              <p className="text-xs text-[#8B949E]">직전 안전 지점: {applyView.safetyTag}</p>
            ) : null}
            {mergeNotice ? (
              <p className="whitespace-pre-wrap text-sm text-[#C9D1D9]">{mergeNotice}</p>
            ) : null}
            {applyView?.report ? (
              <pre className="overflow-auto whitespace-pre-wrap rounded-xl bg-[#0F1117] p-3 text-xs leading-5 text-[#C9D1D9]">
                {applyView.report}
              </pre>
            ) : null}
            {applyView?.run?.diff_summary ? (
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-xl bg-[#0F1117] p-3 text-xs leading-5 text-[#C9D1D9]">
                {applyView.run.diff_summary}
              </pre>
            ) : null}
            {applyView?.missingCommand ? (
              <p className="text-sm text-[#8B949E]">
                실행할 agent를 찾지 못했습니다. /Users/anyplan/.local/bin/agent 경로를 확인해 주세요.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

    </section>
  );

  const reviewPanel = (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-[#2A313C] px-4 py-3">
        <div className="grid flex-1 grid-cols-3 gap-1">
          {(
            [
              ["code", "코드"],
              ["runs", "실행 기록"],
              ["logs", "오류·비용"],
            ] as Array<[RightTab, string]>
          ).map(([tab, label]) => (
            <button
              key={tab}
              type="button"
              onClick={() => setRightTab(tab)}
              className={`rounded-lg px-2 py-2 text-xs ${
                rightTab === tab ? "bg-blue-500 text-white" : "text-[#8B949E]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {rightTab === "code" ? (
          <div className="grid gap-4">
            <div className={`${CARD} grid gap-2 p-3`}>
              <p className="text-sm text-[#E6EDF3]">
                파일 {selectedProjectId && projectContext?.ready ? projectContext.fileCount : 0}개
                {" · "}
                총 용량{" "}
                {selectedProjectId && projectContext?.ready
                  ? formatByteSize(projectContext.totalBytes)
                  : "아직 없음"}
              </p>
              <button
                type="button"
                disabled={!selectedProjectId || !projectContext?.ready}
                onClick={() => setStructurePreviewOpen(true)}
                className={BTN_GHOST}
              >
                프로젝트 구조 미리보기
              </button>
            </div>
            <p className="break-words text-xs text-[#8B949E]">
              {selectedProject?.repo_url || "저장소 주소가 없습니다."}
            </p>
            <button
              type="button"
              disabled={busy || !selectedProjectId}
              onClick={() => void handleSyncCode()}
              className={BTN_PRIMARY}
            >
              {busy ? "코드 불러오는 중" : "최신 코드 불러오기"}
            </button>
            <p className="text-xs text-[#8B949E]">
              마지막 동기화 시각:{" "}
              {syncedAt
                ? new Date(syncedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })
                : "아직 없음"}
              {syncedBranch ? ` · 브랜치 ${syncedBranch}` : ""}
            </p>
            {syncNotice ? (
              <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                {syncNotice}
              </p>
            ) : null}
            <div className={`${CARD} p-3`}>
              <h3 className="text-sm font-semibold">참고 파일 선택</h3>
              {tree.length === 0 ? (
                <p className="mt-2 text-xs text-[#8B949E]">
                  최신 코드를 불러오면 파일 목록이 여기에 나옵니다.
                </p>
              ) : (
                <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto text-xs">
                  {tree.map((file) => (
                    <li key={file.path} className="flex items-start gap-2">
                      {file.blocked || file.path.endsWith("/") ? (
                        <span className="text-red-300">차단</span>
                      ) : (
                        <input
                          type="checkbox"
                          checked={selectedPaths.includes(file.path)}
                          onChange={(event) => {
                            const next = event.target.checked
                              ? [...selectedPaths, file.path]
                              : selectedPaths.filter((item) => item !== file.path);
                            void applySelectedFiles(next);
                          }}
                        />
                      )}
                      <span className={`break-all ${file.blocked ? "text-[#8B949E]" : ""}`}>
                        {file.path}
                        {file.blocked && file.reason ? ` · ${file.reason}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <label className="grid gap-2 text-sm">
              코드 컨텍스트
              <textarea
                value={codeContext}
                onChange={(event) => setCodeContext(event.target.value)}
                rows={8}
                className={`${INPUT} font-mono text-xs`}
                placeholder="관련 코드를 붙여 넣거나, 위에서 파일을 체크하세요."
              />
            </label>
          </div>
        ) : null}

        {rightTab === "runs" ? (
          <div className="grid gap-3 text-sm">
            {applyView?.run ? (
              <>
                <p>반영 방식: 작업 폴더에 직접 적용</p>
                <p>상태: {applyView.run.status}</p>
                <button
                  type="button"
                  disabled={busy || !canLocalApply}
                  onClick={() => void handleLocalApply()}
                  className={BTN_PRIMARY}
                >
                  {busy ? "승인 및 반영 중" : "승인 및 반영"}
                </button>
                <button
                  type="button"
                  disabled={busy || !applyView.canRollback}
                  onClick={() => void handleRollbackLocal()}
                  className={BTN_GHOST}
                >
                  직전 상태로 되돌리기
                </button>
                {mergeNotice ? (
                  <p className="whitespace-pre-wrap text-xs text-[#C9D1D9]">{mergeNotice}</p>
                ) : null}
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-[#0F1117] p-3 text-xs">
                  {applyView.run.stdout_log || "(표준 출력이 아직 없습니다.)"}
                </pre>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-xl bg-[#0F1117] p-3 text-xs">
                  {applyView.run.stderr_log || "(오류 출력이 아직 없습니다.)"}
                </pre>
              </>
            ) : (
              <p className="text-sm text-[#8B949E]">
                [승인 및 반영]을 누르면 작업 폴더 적용 기록이 여기에 보입니다.
              </p>
            )}
          </div>
        ) : null}

        {rightTab === "logs" ? (
          <div className="grid gap-4">
            <button
              type="button"
              disabled={busy || !selectedProjectId}
              onClick={() => void handleLoadDiff()}
              className={BTN_GHOST}
            >
              최근 변경 내역(Diff) 불러오기
            </button>
            {diffSummary ? (
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-xl border border-[#2A313C] bg-[#0F1117] p-3 text-xs">
                {diffSummary}
              </pre>
            ) : null}
            <label className="grid gap-2 text-sm">
              오류 로그 붙여넣기
              <textarea
                value={errorLog}
                onChange={(event) => setErrorLog(event.target.value)}
                rows={4}
                className={`${INPUT} font-mono text-xs`}
                placeholder="실행 중 나온 오류 문구를 붙여 넣으세요."
              />
            </label>
            <label className="grid gap-2 text-sm">
              스크린샷 이미지 첨부
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                onChange={(event) => void handleScreenshotChange(event.target.files)}
              />
            </label>
            {screenshots.length > 0 ? (
              <p className="text-xs text-[#8B949E]">
                첨부됨: {screenshots.map((item) => item.name).join(", ")}
              </p>
            ) : null}
            <button
              type="button"
              disabled={busy || !selectedSessionId}
              onClick={() => void handleReview()}
              className={BTN_BLUE}
            >
              {busy ? "합동 검토 중" : "결과 합동 검토 시작"}
            </button>
            <article className={`${CARD} p-3`}>
              <h3 className="text-sm font-semibold">이번 회의 사용량·예상 비용</h3>
              {usage ? (
                <ul className="mt-2 space-y-2 text-xs text-[#C9D1D9]">
                  {usage.session.items.map((item) => (
                    <li key={`session-${item.provider}`}>
                      <p>
                        {PROVIDER_SHORT[item.provider]} ({item.model})
                      </p>
                      <p>
                        입력 {item.inputTokens} · 출력 {item.outputTokens} ·{" "}
                        {formatUsd(item.estimatedUsd)}
                      </p>
                    </li>
                  ))}
                  <li className="font-medium">합계 {formatUsd(usage.session.totalUsd)}</li>
                </ul>
              ) : (
                <p className="mt-2 text-xs text-[#8B949E]">사용량을 아직 읽지 못했습니다.</p>
              )}
            </article>
            <article className={`${CARD} p-3`}>
              <h3 className="text-sm font-semibold">이번 달 누적 예상 비용</h3>
              {usage ? (
                <ul className="mt-2 space-y-2 text-xs text-[#C9D1D9]">
                  {usage.month.items.map((item) => (
                    <li key={`month-${item.provider}`}>
                      <p>
                        {PROVIDER_SHORT[item.provider]} ({item.model})
                      </p>
                      <p>
                        입력 {item.inputTokens} · 출력 {item.outputTokens} ·{" "}
                        {formatUsd(item.estimatedUsd)}
                      </p>
                    </li>
                  ))}
                  <li className="font-medium">합계 {formatUsd(usage.month.totalUsd)}</li>
                </ul>
              ) : (
                <p className="mt-2 text-xs text-[#8B949E]">이번 달 사용량을 아직 읽지 못했습니다.</p>
              )}
            </article>
          </div>
        ) : null}
      </div>
    </section>
  );

  return (
    <div className="flex h-dvh flex-col bg-[#0F1117] text-[#E6EDF3]">
      <header className="border-b border-[#2A313C] px-5 py-4">
        <h1 className="text-lg font-semibold">3사 AI 합동 회의실</h1>
        <p className="mt-1 text-xs text-[#8B949E]">
          Gemini는 구조, ChatGPT는 흐름, Claude는 구현과 최종 지시문을 맡습니다.
        </p>
      </header>

      {workStatus ? (
        <p
          role="status"
          className={`border-b px-5 py-2 text-sm ${
            workStatus.kind === "failed"
              ? "border-red-500/30 bg-red-500/10 text-red-300"
              : workStatus.kind === "done"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                : "border-amber-500/30 bg-amber-500/10 text-amber-100"
          }`}
        >
          {workStatus.text}
        </p>
      ) : null}

      {error ? (
        <p className="border-b border-red-500/30 bg-red-500/10 px-5 py-2 text-sm text-red-300">
          {error}
        </p>
      ) : null}

      <div
        className={`hidden min-h-0 flex-1 lg:grid ${
          rightOpen
            ? "lg:grid-cols-[280px_minmax(0,1fr)_340px]"
            : "lg:grid-cols-[280px_minmax(0,1fr)]"
        }`}
      >
        <aside className="min-h-0 border-r border-[#2A313C]">{listPanel}</aside>
        <main className="min-h-0">{meetPanel}</main>
        {rightOpen ? (
          <aside className="min-h-0 border-l border-[#2A313C] bg-[#161B22]">{reviewPanel}</aside>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 lg:hidden">
        {mobileTab === "list" ? listPanel : null}
        {mobileTab === "meet" ? meetPanel : null}
        {mobileTab === "tools" ? reviewPanel : null}
      </div>

      <nav className="grid grid-cols-3 border-t border-[#2A313C] bg-[#161B22] lg:hidden">
        {(
          [
            ["list", "목록"],
            ["meet", "회의"],
            ["tools", "도구"],
          ] as Array<[MobileTab, string]>
        ).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            onClick={() => setMobileTab(tab)}
            className={`py-3 text-sm ${
              mobileTab === tab ? "font-semibold text-emerald-300" : "text-[#8B949E]"
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {projectModalOpen ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/60 p-4">
          <div className={`${CARD} grid w-full max-w-lg gap-4 p-5`}>
            <h2 className="text-lg font-semibold">새 프로젝트</h2>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setProjectModalTab("github")}
                className={projectModalTab === "github" ? BTN_PRIMARY : BTN_GHOST}
              >
                GitHub 저장소 불러오기
              </button>
              <button
                type="button"
                onClick={() => setProjectModalTab("local")}
                className={projectModalTab === "local" ? BTN_PRIMARY : BTN_GHOST}
              >
                로컬 폴더 직접 연결
              </button>
            </div>

            {projectModalTab === "github" ? (
              <div className="grid gap-3">
                <input
                  value={repoQuery}
                  onChange={(event) => setRepoQuery(event.target.value)}
                  className={INPUT}
                  placeholder="저장소 이름 검색"
                />
                {githubReposLoading ? (
                  <p className="text-sm text-[#8B949E]">저장소 목록을 읽는 중...</p>
                ) : githubReposError ? (
                  <p className="text-sm text-red-300">{githubReposError}</p>
                ) : filteredGithubRepos.length === 0 ? (
                  <p className="text-sm text-[#8B949E]">보여 줄 저장소가 없습니다.</p>
                ) : (
                  <ul className="max-h-72 space-y-2 overflow-y-auto">
                    {filteredGithubRepos.map((repo) => (
                      <li key={repo.fullName}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRegisterGithubRepo(repo)}
                          className="w-full rounded-xl border border-[#2A313C] bg-[#0F1117] px-3 py-3 text-left text-sm hover:border-emerald-500"
                        >
                          <span className="block break-words font-medium">{repo.fullName}</span>
                          <span className="mt-1 block text-xs text-[#8B949E]">
                            {repo.private ? "비공개" : "공개"} · {repo.defaultBranch}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <form
                className="grid gap-3"
                onSubmit={(event) => void handleCreateLocalProject(event)}
              >
                <input
                  required
                  value={projectName}
                  onChange={(event) => setProjectName(event.target.value)}
                  className={INPUT}
                  placeholder="프로젝트 이름"
                />
                <input
                  required
                  value={localPath}
                  onChange={(event) => setLocalPath(event.target.value)}
                  className={INPUT}
                  placeholder="/Users/anyplan/Dev/프로젝트폴더"
                />
                <input
                  value={defaultBranch}
                  onChange={(event) => setDefaultBranch(event.target.value)}
                  className={INPUT}
                  placeholder="main"
                />
                <button type="submit" disabled={busy} className={BTN_PRIMARY}>
                  연결하기
                </button>
              </form>
            )}

            <div className="flex justify-end">
              <button type="button" className={BTN_GHOST} onClick={() => setProjectModalOpen(false)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {devInspectOpen && devInspect ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4">
          <div className={`${CARD} grid max-h-[85vh] w-full max-w-2xl gap-4 overflow-hidden p-5`}>
            <h2 className="text-lg font-semibold">Dev 프로젝트 점검 결과</h2>
            <p className="text-sm text-[#8B949E]">
              프로젝트 {devInspect.total}개 중 성공 {devInspect.okCount}개, 실패{" "}
              {devInspect.failCount}개입니다. 코드는 바꾸지 않았습니다.
            </p>
            <ul className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
              {devInspect.results.map((item) => (
                <li
                  key={item.name}
                  className={`rounded-xl border px-3 py-3 ${
                    item.ok
                      ? "border-[#2A313C] bg-[#0F1117]"
                      : "border-red-500/30 bg-red-500/10"
                  }`}
                >
                  <p className="text-sm font-medium">{item.name}</p>
                  <p className={`mt-1 text-xs ${item.ok ? "text-[#C9D1D9]" : "text-red-300"}`}>
                    {item.ok ? item.summary : item.error || item.summary}
                  </p>
                  {item.ok ? (
                    <ul className="mt-2 space-y-1 text-xs text-[#8B949E]">
                      {item.details.map((detail) => (
                        <li key={detail}>{detail}</li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
            <div className="flex justify-end">
              <button
                type="button"
                className={BTN_GHOST}
                onClick={() => setDevInspectOpen(false)}
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {structurePreviewOpen ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4">
          <div className={`${CARD} grid max-h-[80vh] w-full max-w-lg gap-4 overflow-hidden p-5`}>
            <h2 className="text-lg font-semibold">프로젝트 구조 미리보기</h2>
            <p className="text-xs text-[#8B949E]">
              최대 깊이 4까지 보여 줍니다. 비밀 파일과 차단 폴더는 이름만 표시합니다.
            </p>
            <pre className="max-h-[50vh] overflow-auto rounded-xl border border-[#2A313C] bg-[#0F1117] p-3 text-xs leading-5 text-[#C9D1D9]">
              {projectContext?.treePreview || "보여 줄 구조가 없습니다."}
            </pre>
            <div className="flex justify-end">
              <button
                type="button"
                className={BTN_GHOST}
                onClick={() => setStructurePreviewOpen(false)}
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {pendingDelete ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4">
          <div className={`${CARD} grid w-full max-w-md gap-4 p-5`}>
            <h2 className="text-lg font-semibold">삭제 확인</h2>
            <p className="text-sm leading-6 text-[#C9D1D9]">
              {pendingDelete.kind === "project"
                ? `프로젝트 "${pendingDelete.project.name}"을 지울까요? 안의 회차도 함께 지워집니다.`
                : `${pendingDelete.session.round_number}회 "${pendingDelete.session.title}"을 지울까요?`}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className={BTN_GHOST}
                disabled={busy}
                onClick={() => setPendingDelete(null)}
              >
                취소
              </button>
              <button
                type="button"
                className="rounded-xl bg-red-500 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                disabled={busy}
                onClick={() => void confirmPendingDelete()}
              >
                삭제
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {sessionModalOpen ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/60 p-4">
          <form
            className={`${CARD} grid w-full max-w-md gap-3 p-5`}
            onSubmit={(event) => void handleCreateSession(event)}
          >
            <h2 className="text-lg font-semibold">새 회차</h2>
            <input
              value={sessionTitle}
              onChange={(event) => setSessionTitle(event.target.value)}
              className={INPUT}
              placeholder="예: 로그인 화면 개선"
            />
            <div className="flex justify-end gap-2">
              <button type="button" className={BTN_GHOST} onClick={() => setSessionModalOpen(false)}>
                닫기
              </button>
              <button type="submit" disabled={busy || !selectedProjectId} className={BTN_PRIMARY}>
                만들기
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {toast ? (
        <div className="fixed bottom-16 left-1/2 z-20 -translate-x-1/2 rounded-full bg-emerald-500 px-4 py-2 text-sm text-[#0F1117] lg:bottom-6">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
