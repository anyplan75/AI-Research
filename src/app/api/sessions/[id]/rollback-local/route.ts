/**
 * 로컬 반영 직전 안전 지점으로 되돌리는 통로입니다.
 * 회의 기록은 지우지 않습니다.
 */

import { getSession } from "@/lib/db";
import { maskSecrets } from "@/lib/git-sync";
import { rollbackLocalApply } from "@/lib/local-apply";

export const dynamic = "force-dynamic";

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
    if (!getSession(sessionId)) {
      return Response.json({ error: "회의를 찾을 수 없습니다." }, { status: 404 });
    }
    const result = await rollbackLocalApply(sessionId);
    return Response.json(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "직전 상태로 되돌리지 못했습니다.";
    return Response.json({ error: maskSecrets(message) }, { status: 400 });
  }
}
