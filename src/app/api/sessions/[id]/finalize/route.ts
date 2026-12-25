/**
 * 최종 지시문 통로입니다.
 * 1차 의견뿐 아니라 교차 토론과 합의안, 중간 개입까지 반영합니다.
 */

import { getSession } from "@/lib/db";
import { finalizeSessionPrompt } from "@/lib/finalize-prompt";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function parseSessionId(id: string): number | null {
  const sessionId = Number(id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) return null;
  return sessionId;
}

export async function POST(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await ctx.params;
    const sessionId = parseSessionId(id);
    if (!sessionId) {
      return Response.json(
        { error: "회의 번호가 올바르지 않습니다." },
        { status: 400 },
      );
    }

    const session = getSession(sessionId);
    if (!session) {
      return Response.json({ error: "회의를 찾을 수 없습니다." }, { status: 404 });
    }

    return finalizeSessionPrompt(session);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "최종 지시문을 만들지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}
