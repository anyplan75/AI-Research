/**
 * 프로젝트 하나를 지웁니다.
 * 그 프로젝트의 회의·메시지·실행 기록도 함께 지우고, 표 구조는 바꾸지 않습니다.
 */

import { deleteProject, getProject } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function DELETE(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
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

    deleteProject(projectId);
    return Response.json({ ok: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "프로젝트를 지우지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}
