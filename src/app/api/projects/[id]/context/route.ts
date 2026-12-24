/**
 * 프로젝트 구조와 핵심 문서 개요를 읽습니다.
 * 프로젝트를 고르거나 미리보기를 열 때 화면이 이 통로를 부릅니다.
 * 비밀 파일 내용은 넣지 않습니다.
 */

import { getProject } from "@/lib/db";
import { collectProjectContext } from "@/lib/project-context";

export const dynamic = "force-dynamic";

function parseProjectId(id: string): number | null {
  const projectId = Number(id);
  if (!Number.isInteger(projectId) || projectId <= 0) return null;
  return projectId;
}

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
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
    if (!getProject(projectId)) {
      return Response.json({ error: "프로젝트를 찾을 수 없습니다." }, { status: 404 });
    }

    const context = collectProjectContext(projectId);
    return Response.json({ context });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "프로젝트 구조를 읽지 못했습니다.";
    return Response.json({ error: message }, { status: 400 });
  }
}
