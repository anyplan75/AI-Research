/**
 * 회의 하나와 그 회의의 메시지를 읽습니다.
 * 가운데 회의실과 오른쪽 검토실이 이 통로로 이전 내용을 다시 불러옵니다.
 */

import { getProject, getSession, listMessages } from "@/lib/db";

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
