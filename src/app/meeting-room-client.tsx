"use client";

/**
 * 3구역 회의 화면입니다.
 * 왼쪽은 프로젝트·회차, 가운데는 3사 회의실, 오른쪽은 코드·결과 검토실입니다.
 * 모바일에서는 하단 탭으로 구역을 바꿉니다.
 */

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import type { Message, Project, Session } from "@/lib/db";

type MobileTab = "list" | "meet" | "review";
type OpinionTab = "gemini" | "chatgpt" | "claude";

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

const PROVIDER_LABEL: Record<OpinionTab, string> = {
  gemini: "Gemini · 구조 설계",
  chatgpt: "ChatGPT · 흐름·예외",
  claude: "Claude · 구현·검증",
};

const STATUS_LABEL: Record<Session["status"], string> = {
  discussing: "토론 중",
  prompt_ready: "지시문 준비됨",
  reviewed: "검토 끝",
  running: "실행 중",
  halted: "중단됨",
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

  const [projectName, setProjectName] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [sessionTitle, setSessionTitle] = useState("");
  const [agenda, setAgenda] = useState("");
  const [codeContext, setCodeContext] = useState("");
  const [feedback, setFeedback] = useState("");
  const [tree, setTree] = useState<TreeEntry[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [diffSummary, setDiffSummary] = useState("");
  const [errorLog, setErrorLog] = useState("");
  const [screenshots, setScreenshots] = useState<ScreenshotItem[]>([]);
  const [usage, setUsage] = useState<UsageReport | null>(null);
  const [grokView, setGrokView] = useState<GrokRunView | null>(null);
  const [grokNotice, setGrokNotice] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [health, setHealth] = useState<AiHealthReport | null>(null);
  // 늦게 도착한 이전 회의 읽기가 새 화면을 덮어쓰지 않게 번호를 붙입니다.
  const loadSeq = useRef(0);

  const projectSessions = useMemo(
    () =>
      sessions.filter((item) =>
        selectedProjectId ? item.project_id === selectedProjectId : true,
      ),
    [sessions, selectedProjectId],
  );

  const round1Opinions = {
    gemini: latestMessage(messages, "round1", "gemini"),
    chatgpt: latestMessage(messages, "round1", "chatgpt"),
    claude: latestMessage(messages, "round1", "claude"),
  };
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

  // 처음 열 때 이번 달 누적 비용을 읽습니다.
  useEffect(() => {
    void loadUsage(initialSessions[0]?.id ?? null).catch(() => {
      // 사용량 표시는 실패해도 회의 화면은 그대로 둡니다.
    });
    // 첫 화면에서 한 번만 읽습니다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 프로젝트를 고르면 마지막 동기화 시각과 파일 목록을 다시 읽습니다.
  useEffect(() => {
    if (!selectedProjectId) return;
    void loadTree(selectedProjectId);
    // 프로젝트 번호가 바뀔 때만 읽습니다.
  }, [selectedProjectId]);

  // 실행 중이면 검토실 로그를 주기적으로 다시 읽습니다.
  useEffect(() => {
    if (!selectedSessionId) return;
    const running =
      currentSession?.status === "running" ||
      grokView?.run?.status === "queued" ||
      grokView?.run?.status === "running";
    if (!running) return;

    const timer = window.setInterval(() => {
      void loadGrok(selectedSessionId)
        .then(() => loadSession(selectedSessionId))
        .catch(() => {
          // 폴링 실패는 다음 주기에 다시 시도합니다.
        });
    }, 2000);
    return () => window.clearInterval(timer);
    // 실행 상태가 바뀔 때만 폴링을 다시 켭니다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSessionId, currentSession?.status, grokView?.run?.status]);

  // 처음 열 때 이미 고른 회차가 있으면 저장된 회의 내용을 불러옵니다.
  useEffect(() => {
    if (!initialSessions[0]) return;
    void loadSession(initialSessions[0].id).catch((caught: unknown) => {
      setError(
        caught instanceof Error ? caught.message : "회의를 읽지 못했습니다.",
      );
    });
    // 첫 화면에서 한 번만 읽습니다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function showToast(text: string) {
    setToast(text);
    window.setTimeout(() => setToast(null), 2200);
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
  }

  async function loadSession(sessionId: number) {
    const seq = loadSeq.current + 1;
    loadSeq.current = seq;
    const response = await fetch(`/api/sessions/${sessionId}`);
    const data = (await response.json()) as SessionDetail & { error?: string };
    if (!response.ok) {
      throw new Error(data.error || "회의를 읽지 못했습니다.");
    }
    // 더 나중에 고른 회의가 있으면 이 결과는 버립니다.
    if (seq !== loadSeq.current) return;

    setSelectedSessionId(data.session.id);
    setSelectedProjectId(data.session.project_id);
    setCurrentSession(data.session);
    setMessages(data.messages);

    const savedAgenda = latestMessage(data.messages, "round1", "user");
    const savedCode = latestMessage(data.messages, "round1", "system");
    const savedNote = latestMessage(data.messages, "user_feedback", "user");
    setAgenda(savedAgenda?.content ?? "");
    setCodeContext(
      savedCode && savedCode.content !== EMPTY_CODE_PLACEHOLDER
        ? savedCode.content
        : "",
    );
    setFeedback(savedNote?.content ?? "");
    await loadUsage(data.session.id);
    await loadGrok(data.session.id);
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

  async function handleRunGrok() {
    if (!selectedSessionId) {
      setError("먼저 왼쪽에서 회의를 만들거나 골라 주세요.");
      return;
    }
    setError(null);
    setGrokNotice(null);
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
        throw new Error(message);
      }
      setGrokView({
        run: data.run,
        prUrl: data.prUrl,
        canRetry: data.canRetry,
        haltSummary: data.haltSummary,
        missingCommand: data.missingCommand,
      });
      await refreshLists();
      await loadSession(selectedSessionId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "그록빌드를 시작하지 못했습니다.",
      );
    }
  }

  async function handleCreateProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: projectName,
          repo_url: repoUrl,
          default_branch: defaultBranch,
        }),
      });
      const data = (await response.json()) as { project?: Project; error?: string };
      if (!response.ok || !data.project) {
        throw new Error(data.error || "프로젝트를 저장하지 못했습니다.");
      }
      setProjectName("");
      setRepoUrl("");
      setDefaultBranch("main");
      await refreshLists();
      setSelectedProjectId(data.project.id);
      setTree([]);
      setSelectedPaths([]);
      setSyncedAt(null);
      setDiffSummary("");
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "프로젝트를 저장하지 못했습니다.",
      );
    } finally {
      setBusy(false);
    }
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
      await refreshLists();
      await loadSession(data.session.id);
      setMobileTab("meet");
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "회의를 만들지 못했습니다.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function runDiscuss(action: "round1" | "user_feedback" | "round2") {
    if (!selectedSessionId) {
      setError("먼저 왼쪽에서 회의를 만들거나 골라 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const response = await fetch(`/api/sessions/${selectedSessionId}/discuss`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          agenda,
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

      if (data.error) {
        setError(data.error);
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "회의를 진행하지 못했습니다.",
      );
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
      error?: string;
    };
    if (syncRes.ok) setSyncedAt(syncData.syncedAt ?? null);

    const treeData = (await treeRes.json()) as {
      files?: TreeEntry[];
      syncedAt?: string | null;
      error?: string;
    };
    if (!treeRes.ok) {
      setTree([]);
      return;
    }
    setTree(treeData.files ?? []);
    if (treeData.syncedAt) setSyncedAt(treeData.syncedAt);
  }

  async function handleSyncCode() {
    if (!selectedProjectId) {
      setError("먼저 프로젝트를 골라 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const response = await fetch(`/api/projects/${selectedProjectId}/sync`, {
        method: "POST",
      });
      const data = (await response.json()) as {
        syncedAt?: string;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error || "코드를 불러오지 못했습니다.");
      }
      setSyncedAt(data.syncedAt ?? new Date().toISOString());
      await loadTree(selectedProjectId);
      await refreshLists();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "코드를 불러오지 못했습니다.",
      );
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
      }
      if (!response.ok) {
        const detail =
          data.results
            ?.filter((item) => !item.ok && item.error)
            .map((item) => `${item.provider}: ${item.error}`)
            .join(" / ") || data.error;
        throw new Error(detail || "합동 검토에 실패했습니다.");
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "합동 검토에 실패했습니다.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleHealthCheck() {
    setChecking(true);
    setError(null);
    try {
      const response = await fetch("/api/health-ai", { method: "POST" });
      const data = (await response.json()) as AiHealthReport & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || "연결 상태를 확인하지 못했습니다.");
      }
      setHealth(data);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "연결 상태를 확인하지 못했습니다.",
      );
    } finally {
      setChecking(false);
    }
  }

  const listPanel = (
    <section className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4">
      <div>
        <p className="text-xs font-medium text-zinc-500">왼쪽 · 목록</p>
        <h2 className="text-lg font-semibold">프로젝트와 회차</h2>
      </div>

      <form className="grid gap-2" onSubmit={(event) => void handleCreateProject(event)}>
        <label className="grid gap-1 text-sm">
          새 프로젝트
          <input
            required
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            className="rounded-lg border border-zinc-300 px-3 py-2"
            placeholder="예: 예배관리 앱"
          />
        </label>
        <label className="grid gap-1 text-sm">
          저장소 주소
          <input
            value={repoUrl}
            onChange={(event) => setRepoUrl(event.target.value)}
            className="rounded-lg border border-zinc-300 px-3 py-2"
            placeholder="https://github.com/owner/repo"
          />
        </label>
        <label className="grid gap-1 text-sm">
          기본 브랜치
          <input
            value={defaultBranch}
            onChange={(event) => setDefaultBranch(event.target.value)}
            className="rounded-lg border border-zinc-300 px-3 py-2"
            placeholder="main"
          />
        </label>
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
        >
          프로젝트 만들기
        </button>
      </form>

      <ul className="space-y-2">
        {projects.length === 0 ? (
          <li className="text-sm text-zinc-500">아직 프로젝트가 없습니다.</li>
        ) : (
          projects.map((project) => (
            <li key={project.id}>
              <button
                type="button"
                onClick={() => {
                  loadSeq.current += 1;
                  setSelectedProjectId(project.id);
                  setSelectedSessionId(null);
                  setCurrentSession(null);
                  setMessages([]);
                }}
                className={`w-full rounded-xl border px-3 py-2 text-left text-sm ${
                  selectedProjectId === project.id
                    ? "border-zinc-900 bg-zinc-900 text-white"
                    : "border-zinc-200 bg-white"
                }`}
              >
                {project.name}
              </button>
            </li>
          ))
        )}
      </ul>

      <form className="grid gap-2" onSubmit={(event) => void handleCreateSession(event)}>
        <label className="grid gap-1 text-sm">
          새 회차 제목
          <input
            value={sessionTitle}
            onChange={(event) => setSessionTitle(event.target.value)}
            className="rounded-lg border border-zinc-300 px-3 py-2"
            placeholder="예: 로그인 화면 개선"
          />
        </label>
        <button
          type="submit"
          disabled={busy || !selectedProjectId}
          className="rounded-lg border border-zinc-900 px-3 py-2 text-sm font-medium disabled:opacity-60"
        >
          회차 만들기
        </button>
      </form>

      <ul className="space-y-2">
        {projectSessions.length === 0 ? (
          <li className="text-sm text-zinc-500">이 프로젝트의 회차가 없습니다.</li>
        ) : (
          projectSessions.map((session) => (
            <li key={session.id}>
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
                className={`w-full rounded-xl border px-3 py-2 text-left text-sm ${
                  selectedSessionId === session.id
                    ? "border-emerald-700 bg-emerald-50"
                    : "border-zinc-200 bg-white"
                }`}
              >
                <span className="font-medium">
                  {session.round_number}회 · {session.title}
                </span>
                <span
                  className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs ${
                    session.status === "running"
                      ? "bg-amber-100 text-amber-800"
                      : session.status === "halted"
                        ? "bg-red-100 text-red-700"
                        : "bg-zinc-100 text-zinc-600"
                  }`}
                >
                  {STATUS_LABEL[session.status]}
                </span>
              </button>
            </li>
          ))
        )}
      </ul>

      <div className="mt-auto rounded-xl border border-zinc-200 bg-white p-3">
        <button
          type="button"
          onClick={() => void handleHealthCheck()}
          disabled={checking}
          className="text-sm underline disabled:opacity-60"
        >
          {checking ? "연결 점검 중..." : "3사 AI 연결 상태 점검"}
        </button>
        {health ? (
          <ul className="mt-2 space-y-1 text-xs text-zinc-600">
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

  const meetPanel = (
    <section className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4">
      <div>
        <p className="text-xs font-medium text-zinc-500">가운데 · 3사 회의실</p>
        <h2 className="text-lg font-semibold">
          {currentSession
            ? `${currentSession.round_number}회 · ${currentSession.title}`
            : "회의를 골라 주세요"}
        </h2>
      </div>

      <label className="grid gap-1 text-sm">
        안건
        <textarea
          value={agenda}
          onChange={(event) => setAgenda(event.target.value)}
          rows={4}
          className="rounded-lg border border-zinc-300 px-3 py-2"
          placeholder="이번에 논의할 목표와 조건을 적어 주세요."
        />
      </label>
      <button
        type="button"
        disabled={busy || !selectedSessionId}
        onClick={() => void runDiscuss("round1")}
        className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
      >
        {busy ? "진행 중..." : "1차 회의 시작"}
      </button>

      <div className="md:hidden">
        <div className="flex gap-2">
          {(["gemini", "chatgpt", "claude"] as OpinionTab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setOpinionTab(tab)}
              className={`rounded-full px-3 py-1 text-xs ${
                opinionTab === tab
                  ? "bg-zinc-900 text-white"
                  : "bg-zinc-200 text-zinc-700"
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {(["gemini", "chatgpt", "claude"] as OpinionTab[]).map((provider) => {
          const opinion = round1Opinions[provider];
          return (
            <article
              key={provider}
              className={`rounded-xl border border-zinc-200 bg-white p-3 ${
                opinionTab === provider ? "block" : "hidden md:block"
              }`}
            >
              <h3 className="text-sm font-semibold">{PROVIDER_LABEL[provider]}</h3>
              {opinion ? (
                <>
                  <p className="mt-2 whitespace-pre-wrap text-sm text-zinc-700">
                    {opinion.content}
                  </p>
                  <p className="mt-2 text-xs text-zinc-500">
                    입력 {opinion.input_tokens ?? "-"} · 출력{" "}
                    {opinion.output_tokens ?? "-"} 토큰
                  </p>
                </>
              ) : (
                <p className="mt-2 text-sm text-zinc-500">아직 의견이 없습니다.</p>
              )}
            </article>
          );
        })}
      </div>

      <label className="grid gap-1 text-sm">
        중간 개입 (방향 수정·추가 조건)
        <textarea
          value={feedback}
          onChange={(event) => setFeedback(event.target.value)}
          rows={3}
          className="rounded-lg border border-zinc-300 px-3 py-2"
          placeholder="1차 의견을 보고 고칠 방향을 적어 주세요."
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || !selectedSessionId}
          onClick={() => void runDiscuss("user_feedback")}
          className="rounded-lg border border-zinc-900 px-4 py-2 text-sm font-medium disabled:opacity-60"
        >
          중간 개입 저장
        </button>
        <button
          type="button"
          disabled={busy || !selectedSessionId}
          onClick={() => void runDiscuss("round2")}
          className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
        >
          최종 지시문 생성
        </button>
      </div>
      {savedFeedback ? (
        <p className="text-xs text-zinc-500">
          저장된 중간 개입: {savedFeedback.content}
        </p>
      ) : null}

      <article className="rounded-xl border border-zinc-200 bg-white p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">최종 지시문</h3>
          <button
            type="button"
            disabled={!finalPrompt}
            onClick={() => void handleCopyPrompt()}
            className="rounded-lg bg-zinc-900 px-3 py-1 text-xs font-medium text-white disabled:opacity-60"
          >
            원클릭 복사
          </button>
        </div>
        {finalPrompt ? (
          <pre className="mt-2 whitespace-pre-wrap text-sm text-zinc-700">
            {finalPrompt}
          </pre>
        ) : round2Message ? (
          <p className="mt-2 whitespace-pre-wrap text-sm text-red-600">
            {round2Message.content}
          </p>
        ) : (
          <p className="mt-2 text-sm text-zinc-500">
            아직 최종 지시문이 없습니다.
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!finalPrompt || currentSession?.status === "running" || currentSession?.status === "halted"}
            onClick={() => void handleRunGrok()}
            className="rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
          >
            그록빌드 실행
          </button>
          {grokView?.canRetry ? (
            <button
              type="button"
              disabled={currentSession?.status === "running"}
              onClick={() => void handleRunGrok()}
              className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
            >
              재수정 실행
            </button>
          ) : null}
        </div>
        {grokNotice ? (
          <p className="mt-2 text-xs text-red-600">{grokNotice}</p>
        ) : grokView?.missingCommand ? (
          <p className="mt-2 text-xs text-zinc-500">
            GROKBUILD_CMD가 없습니다. .env.local에 실행 명령을 넣어 주세요. 명령은 추측해서 만들지 않습니다.
          </p>
        ) : null}
      </article>
    </section>
  );

  const reviewPanel = (
    <section className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4">
      <div>
        <p className="text-xs font-medium text-zinc-500">오른쪽 · 검토실</p>
        <h2 className="text-lg font-semibold">코드와 결과</h2>
        <p className="mt-1 text-xs text-zinc-500">
          {selectedProject
            ? selectedProject.repo_url || "저장소 주소가 없습니다."
            : "프로젝트를 골라 주세요."}
        </p>
      </div>

      <div className="grid gap-2">
        <button
          type="button"
          disabled={busy || !selectedProjectId}
          onClick={() => void handleSyncCode()}
          className="rounded-lg bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
        >
          최신 코드 불러오기
        </button>
        <p className="text-xs text-zinc-500">
          마지막 동기화 시각:{" "}
          {syncedAt
            ? new Date(syncedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })
            : "아직 없음"}
        </p>
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-3">
        <h3 className="text-sm font-semibold">참고 파일 선택</h3>
        {tree.length === 0 ? (
          <p className="mt-2 text-xs text-zinc-500">
            최신 코드를 불러오면 파일 목록이 여기에 나옵니다.
          </p>
        ) : (
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs">
            {tree.map((file) => (
              <li key={file.path} className="flex items-start gap-2">
                {file.blocked || file.path.endsWith("/") ? (
                  <span className="text-red-600">차단</span>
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
                <span className={file.blocked ? "text-zinc-400" : ""}>
                  {file.path}
                  {file.blocked && file.reason ? ` · ${file.reason}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <label className="grid gap-1 text-sm">
        코드 컨텍스트 (고르거나 붙여 넣기)
        <textarea
          value={codeContext}
          onChange={(event) => setCodeContext(event.target.value)}
          rows={8}
          className="rounded-lg border border-zinc-300 px-3 py-2 font-mono text-xs"
          placeholder="관련 코드를 붙여 넣거나, 위에서 파일을 체크하세요."
        />
      </label>

      <button
        type="button"
        disabled={busy || !selectedProjectId}
        onClick={() => void handleLoadDiff()}
        className="rounded-lg border border-zinc-900 px-3 py-2 text-sm font-medium disabled:opacity-60"
      >
        최근 변경 내역(Diff) 불러오기
      </button>
      {diffSummary ? (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-xl border border-zinc-200 bg-white p-3 text-xs">
          {diffSummary}
        </pre>
      ) : null}

      <label className="grid gap-1 text-sm">
        오류 로그 붙여넣기
        <textarea
          value={errorLog}
          onChange={(event) => setErrorLog(event.target.value)}
          rows={4}
          className="rounded-lg border border-zinc-300 px-3 py-2 font-mono text-xs"
          placeholder="실행 중 나온 오류 문구를 붙여 넣으세요."
        />
      </label>

      <label className="grid gap-1 text-sm">
        스크린샷 이미지 첨부
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          onChange={(event) => void handleScreenshotChange(event.target.files)}
        />
      </label>
      {screenshots.length > 0 ? (
        <p className="text-xs text-zinc-500">
          첨부됨: {screenshots.map((item) => item.name).join(", ")}
        </p>
      ) : null}

      <button
        type="button"
        disabled={busy || !selectedSessionId}
        onClick={() => void handleReview()}
        className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
      >
        결과 합동 검토 시작
      </button>

      {reviewOpinions.gemini || reviewOpinions.chatgpt || reviewOpinions.claude.length > 0 ? (
        <div className="grid gap-2">
          {(["gemini", "chatgpt"] as const).map((provider) => {
            const opinion = reviewOpinions[provider];
            return opinion ? (
              <article
                key={provider}
                className="rounded-xl border border-zinc-200 bg-white p-3"
              >
                <h3 className="text-sm font-semibold">{PROVIDER_LABEL[provider]} 검토</h3>
                <p className="mt-2 whitespace-pre-wrap text-xs text-zinc-700">
                  {opinion.content}
                </p>
                <p className="mt-2 text-xs text-zinc-500">
                  입력 {opinion.input_tokens ?? "-"} · 출력 {opinion.output_tokens ?? "-"} 토큰
                </p>
              </article>
            ) : null;
          })}
          {reviewOpinions.claude.map((opinion) => (
            <article
              key={opinion.id}
              className="rounded-xl border border-zinc-200 bg-white p-3"
            >
              <h3 className="text-sm font-semibold">Claude 검토</h3>
              <p className="mt-2 whitespace-pre-wrap text-xs text-zinc-700">
                {opinion.content}
              </p>
              <p className="mt-2 text-xs text-zinc-500">
                입력 {opinion.input_tokens ?? "-"} · 출력 {opinion.output_tokens ?? "-"} 토큰
              </p>
            </article>
          ))}
        </div>
      ) : null}

      <article className="rounded-xl border border-zinc-200 bg-white p-3">
        <h3 className="text-sm font-semibold">그록빌드 실행 기록</h3>
        {grokView?.run ? (
          <div className="mt-2 space-y-2 text-xs text-zinc-700">
            <p>작업 브랜치: {grokView.run.branch_name || "-"}</p>
            <p>상태: {grokView.run.status}</p>
            {grokView.prUrl ? (
              <a
                href={grokView.prUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-block text-emerald-800 underline"
              >
                GitHub PR 확인
              </a>
            ) : null}
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-2">
              {grokView.run.stdout_log || "(표준 출력이 아직 없습니다.)"}
            </pre>
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-2">
              {grokView.run.stderr_log || "(오류 출력이 아직 없습니다.)"}
            </pre>
            {grokView.canRetry ? (
              <button
                type="button"
                onClick={() => void handleRunGrok()}
                className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white"
              >
                재수정 실행
              </button>
            ) : null}
            {grokView.haltSummary ? (
              <p className="text-red-600">{grokView.haltSummary}</p>
            ) : null}
          </div>
        ) : (
          <p className="mt-2 text-xs text-zinc-500">
            그록빌드를 실행하면 로그와 작업 브랜치가 여기에 보입니다.
          </p>
        )}
      </article>

      <article className="rounded-xl border border-zinc-200 bg-white p-3">
        <h3 className="text-sm font-semibold">최종 지시문 다시 보기</h3>
        {finalPrompt ? (
          <pre className="mt-2 whitespace-pre-wrap text-sm text-zinc-700">
            {finalPrompt}
          </pre>
        ) : round2Message ? (
          <p className="mt-2 whitespace-pre-wrap text-sm text-red-600">
            {round2Message.content}
          </p>
        ) : (
          <p className="mt-2 text-sm text-zinc-500">
            최종 지시문이 준비되면 여기에서 다시 볼 수 있습니다.
          </p>
        )}
      </article>

      <article className="rounded-xl border border-zinc-200 bg-white p-3">
        <h3 className="text-sm font-semibold">이번 회의 사용량·예상 비용</h3>
        {usage ? (
          <ul className="mt-2 space-y-1 text-xs text-zinc-700">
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
          <p className="mt-2 text-xs text-zinc-500">사용량을 아직 읽지 못했습니다.</p>
        )}
      </article>

      <article className="rounded-xl border border-zinc-200 bg-white p-3">
        <h3 className="text-sm font-semibold">이번 달 누적 예상 비용</h3>
        {usage ? (
          <ul className="mt-2 space-y-1 text-xs text-zinc-700">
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
          <p className="mt-2 text-xs text-zinc-500">이번 달 사용량을 아직 읽지 못했습니다.</p>
        )}
      </article>
    </section>
  );

  return (
    <div className="flex h-dvh flex-col bg-zinc-100 text-zinc-900">
      <header className="border-b border-zinc-200 bg-white px-4 py-3">
        <h1 className="text-lg font-semibold">3사 AI 합동 회의실</h1>
        <p className="text-xs text-zinc-500">
          Gemini는 구조, ChatGPT는 흐름, Claude는 구현과 최종 지시문을 맡습니다.
        </p>
      </header>

      {error ? (
        <p className="border-b border-red-100 bg-red-50 px-4 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <div className="hidden min-h-0 flex-1 md:grid md:grid-cols-[240px_minmax(0,1fr)_360px]">
        <aside className="min-h-0 border-r border-zinc-200 bg-zinc-50">
          {listPanel}
        </aside>
        <main className="min-h-0 bg-white">{meetPanel}</main>
        <aside className="min-h-0 border-l border-zinc-200 bg-zinc-50">
          {reviewPanel}
        </aside>
      </div>

      <div className="min-h-0 flex-1 md:hidden">
        {mobileTab === "list" ? listPanel : null}
        {mobileTab === "meet" ? meetPanel : null}
        {mobileTab === "review" ? reviewPanel : null}
      </div>

      <nav className="grid grid-cols-3 border-t border-zinc-200 bg-white md:hidden">
        {(
          [
            ["list", "목록"],
            ["meet", "회의"],
            ["review", "검토"],
          ] as Array<[MobileTab, string]>
        ).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            onClick={() => setMobileTab(tab)}
            className={`py-3 text-sm ${
              mobileTab === tab ? "font-semibold text-zinc-900" : "text-zinc-500"
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {toast ? (
        <div className="fixed bottom-16 left-1/2 z-20 -translate-x-1/2 rounded-full bg-zinc-900 px-4 py-2 text-sm text-white md:bottom-6">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
