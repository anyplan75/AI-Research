/**
 * 미러 저장소의 파일 트리를 읽습니다.
 * 차단된 파일은 이름과 차단 이유만 보여 주고 내용은 주지 않습니다.
 */

import { getProject } from "@/lib/db";
import { listProjectTree } from "@/lib/git-sync";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  ctx: RouteContext<"/api/projects/[id]/tree">,
) {
  try {
    const { id } = await ctx.params;
    const projectId = Number(id);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return Response.json(
        { error: "프로젝트 번호가 올바르지 않습니다." },
        { status: 400 },
      );
    }
    if (!getProject(projectId)) {
      return Response.json({ error: "프로젝트를 찾을 수 없습니다." }, { status: 404 });
    }

    const tree = listProjectTree(projectId);
    return Response.json(tree);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "파일 트리를 읽지 못했습니다.";
    return Response.json({ error: message }, { status: 400 });
  }
}
