/**
 * 회의 하나와 그 회의의 메시지를 읽습니다.
 * 가운데 작업 화면이 이 통로로 이전 내용을 다시 불러옵니다.
 * DELETE는 그 회의의 메시지와 실행 기록만 지우고, 표 구조는 바꾸지 않습니다.
 */

import { deleteSession, getProject, getSession, listMessages } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  ctx: RouteContext<"/api/sessions/[id]">,
) {
  try {
    const { id } = await ctx.params;
    const sessionId = Number(id);
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      return Response.json(
        { error: "회의 번호가 올바르지 않습니다." },
        { status: 400 },
      );
    }

    const session = getSession(sessionId);
    if (!session) {
      return Response.json({ error: "회의를 찾을 수 없습니다." }, { status: 404 });
    }

    const project = getProject(session.project_id);
    const messages = listMessages(session.id);
    return Response.json({ session, project, messages });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "회의를 읽지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  ctx: RouteContext<"/api/sessions/[id]">,
) {
  try {
    const { id } = await ctx.params;
    const sessionId = Number(id);
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      return Response.json(
        { error: "회의 번호가 올바르지 않습니다." },
        { status: 400 },
      );
    }

    if (!getSession(sessionId)) {
      return Response.json({ error: "회의를 찾을 수 없습니다." }, { status: 404 });
    }

    deleteSession(sessionId);
    return Response.json({ ok: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "회의를 지우지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}
