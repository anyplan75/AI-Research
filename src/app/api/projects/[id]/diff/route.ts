/**
 * 최근 변경 내역(git diff HEAD~1 HEAD) 요약을 읽습니다.
 * 토큰 값은 응답에 넣지 않습니다.
 */

import { getProject } from "@/lib/db";
import { maskSecrets, readLatestDiff } from "@/lib/git-sync";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  ctx: RouteContext<"/api/projects/[id]/diff">,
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

    const diff = await readLatestDiff(projectId);
    return Response.json({ diff });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "변경 내역을 읽지 못했습니다.";
    const safe = maskSecrets(message);
    return Response.json({ error: safe }, { status: 400 });
  }
}
