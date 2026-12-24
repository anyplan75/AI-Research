/**
 * 프로젝트 저장소를 맥미니에 읽기 전용으로 미러링합니다.
 * 토큰이 없으면 실패 안내만 돌려주고, 토큰 값은 응답에 넣지 않습니다.
 */

import { getProject, updateProjectLocalPath } from "@/lib/db";
import { maskSecrets, readSyncMeta, syncProjectRepo } from "@/lib/git-sync";
import { collectProjectContext } from "@/lib/project-context";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function parseProjectId(id: string): number | null {
  const projectId = Number(id);
  if (!Number.isInteger(projectId) || projectId <= 0) return null;
  return projectId;
}

export async function GET(
  _request: Request,
  ctx: RouteContext<"/api/projects/[id]/sync">,
) {
  try {
    const { id } = await ctx.params;
    const projectId = parseProjectId(id);
    if (!projectId) {
      return Response.json(
        { error: "프로젝트 번호가 올바르지 않습니다." },
        { status: 400 },
      );
    }
    const project = getProject(projectId);
    if (!project) {
      return Response.json({ error: "프로젝트를 찾을 수 없습니다." }, { status: 404 });
    }
    const meta = readSyncMeta(projectId);
    return Response.json({
      syncedAt: meta?.syncedAt ?? null,
      branch: meta?.branch ?? project.default_branch,
      localPath: project.local_path,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "동기화 상태를 읽지 못했습니다.";
    return Response.json({ error: maskSecrets(message) }, { status: 500 });
  }
}

export async function POST(
  _request: Request,
  ctx: RouteContext<"/api/projects/[id]/sync">,
) {
  try {
    const { id } = await ctx.params;
    const projectId = parseProjectId(id);
    if (!projectId) {
      return Response.json(
        { error: "프로젝트 번호가 올바르지 않습니다." },
        { status: 400 },
      );
    }

    const project = getProject(projectId);
    if (!project) {
      return Response.json({ error: "프로젝트를 찾을 수 없습니다." }, { status: 404 });
    }

    const result = await syncProjectRepo(project);
    const updated = updateProjectLocalPath(project.id, result.localPath);
    // 최신 코드를 받은 뒤 구조와 핵심 문서를 다시 모읍니다.
    const context = collectProjectContext(project.id);
    return Response.json({
      project: updated,
      syncedAt: result.syncedAt,
      branch: result.branch,
      notice: result.notice,
      context,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "코드를 불러오지 못했습니다.";
    const safe = maskSecrets(message);
    const status = safe.includes("GITHUB_TOKEN이 없습니다") ? 400 : 502;
    return Response.json({ error: safe }, { status });
  }
}
