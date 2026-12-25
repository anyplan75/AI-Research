"use client";

/**
 * 메인 화면의 버튼과 입력 폼입니다.
 * 프로젝트 목록의 첫 화면은 서버가 DB에서 읽어 넘겨 줍니다.
 */

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import type { Project } from "@/lib/db";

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

const PROVIDER_LABEL: Record<AiHealthResult["provider"], string> = {
  gemini: "Gemini",
  chatgpt: "ChatGPT",
  claude: "Claude",
};

export default function MeetingRoomClient({
  initialProjects,
}: {
  initialProjects: Project[];
}) {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>(initialProjects);
  const [listError, setListError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [localPath, setLocalPath] = useState("");

  const [checking, setChecking] = useState(false);
  const [health, setHealth] = useState<AiHealthReport | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  /** DB에서 프로젝트 목록을 다시 읽어 화면에 보여 줍니다. */
  async function loadProjects() {
    setListError(null);
    try {
      const response = await fetch("/api/projects");
      const data = (await response.json()) as {
        projects?: Project[];
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error || "프로젝트 목록을 읽지 못했습니다.");
      }
      setProjects(data.projects ?? []);
    } catch (error) {
      setListError(
        error instanceof Error ? error.message : "프로젝트 목록을 읽지 못했습니다.",
      );
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSaving(true);

    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          repo_url: repoUrl,
          default_branch: defaultBranch,
          local_path: localPath,
        }),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(data.error || "프로젝트를 저장하지 못했습니다.");
      }

      setName("");
      setRepoUrl("");
      setDefaultBranch("main");
      setLocalPath("");
      // 저장이 끝나면 DB 목록을 다시 읽습니다.
      await loadProjects();
      router.refresh();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "프로젝트를 저장하지 못했습니다.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleHealthCheck() {
    setChecking(true);
    setHealthError(null);

    try {
      const response = await fetch("/api/health-ai", { method: "POST" });
      const data = (await response.json()) as AiHealthReport & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || "연결 상태를 확인하지 못했습니다.");
      }
      setHealth(data);
    } catch (error) {
      setHealthError(
        error instanceof Error ? error.message : "연결 상태를 확인하지 못했습니다.",
      );
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="min-h-full bg-zinc-50 text-zinc-900">
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-10">
        <header className="space-y-2">
          <p className="text-sm font-medium text-zinc-500">맥미니 사설망용 1단계</p>
          <h1 className="text-3xl font-semibold tracking-tight">
            3사 AI 합동 회의실
          </h1>
          <p className="text-zinc-600">
            Gemini, ChatGPT, Claude 연결을 점검하고, 회의할 프로젝트를 저장합니다.
          </p>
        </header>

        <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold">3사 AI 연결 상태</h2>
          <p className="mt-1 text-sm text-zinc-600">
            버튼을 누르면 세 모델에 동시에 &quot;연결 확인&quot;을 보냅니다.
          </p>
          <button
            type="button"
            onClick={() => void handleHealthCheck()}
            disabled={checking}
            className="mt-4 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
          >
            {checking ? "점검 중..." : "3사 AI 연결 상태 점검"}
          </button>

          {healthError ? (
            <p className="mt-3 text-sm text-red-600">{healthError}</p>
          ) : null}

          {health ? (
            <ul className="mt-4 space-y-3">
              {health.results.map((item) => (
                <li
                  key={item.provider}
                  className="rounded-xl border border-zinc-200 px-4 py-3"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium">
                      {PROVIDER_LABEL[item.provider]}
                    </span>
                    <span
                      className={
                        item.ok
                          ? "text-sm font-medium text-emerald-700"
                          : "text-sm font-medium text-red-600"
                      }
                    >
                      {item.ok ? "성공" : "실패"}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-zinc-600">
                    모델: {item.model} · 응답 시간: {item.durationMs}ms
                  </p>
                  {item.error ? (
                    <p className="mt-1 text-sm text-red-600">{item.error}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold">프로젝트 만들기</h2>
          <form
            className="mt-4 grid gap-3"
            onSubmit={(event) => void handleCreate(event)}
          >
            <label className="grid gap-1 text-sm">
              프로젝트 이름
              <input
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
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
                placeholder="https://github.com/example/repo"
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
            <label className="grid gap-1 text-sm">
              맥미니 로컬 경로
              <input
                value={localPath}
                onChange={(event) => setLocalPath(event.target.value)}
                className="rounded-lg border border-zinc-300 px-3 py-2"
                placeholder="/Users/you/projects/example"
              />
            </label>
            {formError ? <p className="text-sm text-red-600">{formError}</p> : null}
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
            >
              {saving ? "저장 중..." : "프로젝트 저장"}
            </button>
          </form>
        </section>

        <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">저장된 프로젝트</h2>
            <button
              type="button"
              onClick={() => void loadProjects()}
              className="text-sm text-zinc-600 underline"
            >
              목록 다시 읽기
            </button>
          </div>
          {listError ? (
            <p className="mt-3 text-sm text-red-600">{listError}</p>
          ) : null}
          {projects.length === 0 ? (
            <p className="mt-3 text-sm text-zinc-500">
              아직 저장된 프로젝트가 없습니다.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {projects.map((project) => (
                <li
                  key={project.id}
                  className="rounded-xl border border-zinc-200 px-4 py-3"
                >
                  <p className="font-medium">{project.name}</p>
                  <p className="mt-1 text-sm text-zinc-600">
                    저장소: {project.repo_url || "없음"}
                  </p>
                  <p className="text-sm text-zinc-600">
                    기본 브랜치: {project.default_branch || "없음"}
                  </p>
                  <p className="text-sm text-zinc-600">
                    로컬 경로: {project.local_path || "없음"}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
