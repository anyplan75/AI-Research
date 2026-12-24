/**
 * 체크한 참고 파일의 내용을 읽습니다.
 * 비밀 파일, 100KB 초과, 바이너리는 내용을 주지 않습니다.
 */

import { getProject } from "@/lib/db";
import { readProjectFiles } from "@/lib/git-sync";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/projects/[id]/files">,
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

    const body = (await request.json()) as { paths?: string[] };
    const paths = Array.isArray(body.paths) ? body.paths.slice(0, 40) : [];
    if (paths.length === 0) {
      return Response.json({ files: [] });
    }

    const files = readProjectFiles(projectId, paths);
    return Response.json({ files });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "파일 내용을 읽지 못했습니다.";
    return Response.json({ error: message }, { status: 400 });
  }
}
