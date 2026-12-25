/**
 * 프로젝트 하나를 읽거나 설정을 고치거나 지웁니다.
 * PATCH는 실제 작업 폴더(work_dir)만 바꿉니다.
 * DELETE는 그 프로젝트의 회의·메시지·실행 기록도 함께 지우고, 표 구조는 바꾸지 않습니다.
 */

import { deleteProject, getProject, updateProjectWorkDir } from "@/lib/db";
import {
  assertWorkDirMatchesProject,
  resolveSafeWorkDir,
} from "@/lib/merge-sync";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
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

    const project = getProject(projectId);
    if (!project) {
      return Response.json({ error: "프로젝트를 찾을 수 없습니다." }, { status: 404 });
    }

    const body = (await request.json()) as { work_dir?: string | null };
    const raw = typeof body.work_dir === "string" ? body.work_dir.trim() : "";
    if (!raw) {
      const updated = updateProjectWorkDir(projectId, null);
      return Response.json({ project: updated });
    }

    const workDir = resolveSafeWorkDir(project, raw);
    await assertWorkDirMatchesProject(project, workDir);
    const updated = updateProjectWorkDir(projectId, workDir);
    return Response.json({ project: updated });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "작업 폴더를 저장하지 못했습니다.";
    const status =
      message.includes("작업 폴더") ||
      message.includes("절대 경로") ||
      message.includes("~/Dev") ||
      message.includes("origin") ||
      message.includes("저장소")
        ? 400
        : 500;
    return Response.json({ error: message }, { status });
  }
}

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
