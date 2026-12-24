/**
 * 회의 AI 호출 진행 상태를 돌려줍니다. (폴링용)
 */

import { getDiscussRunSnapshot } from "@/lib/discuss-runner";
import { getSession } from "@/lib/db";

export const dynamic = "force-dynamic";

function parseSessionId(id: string): number | null {
  const sessionId = Number(id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) return null;
  return sessionId;
}

export async function GET(
  _request: Request,
  ctx: RouteContext<"/api/sessions/[id]/discuss/status">,
) {
  try {
    const { id } = await ctx.params;
    const sessionId = parseSessionId(id);
    if (!sessionId) {
      return Response.json({ error: "회의 번호가 올바르지 않습니다." }, { status: 400 });
    }
    if (!getSession(sessionId)) {
      return Response.json({ error: "회의를 찾을 수 없습니다." }, { status: 404 });
    }

    const run = getDiscussRunSnapshot(sessionId);
    return Response.json({
      running: Boolean(run),
      run,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "진행 상태를 읽지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}