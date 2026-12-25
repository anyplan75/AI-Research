/**
 * 최종 지시문을 작업 폴더에 직접 반영하는 통로입니다.
 * GitHub PR은 만들지 않습니다. 키 값은 응답에 넣지 않습니다.
 */

import { getSession } from "@/lib/db";
import { maskSecrets } from "@/lib/git-sync";
import {
  DIRTY_APPLY_MESSAGE,
  getLocalApplyView,
  startLocalApply,
} from "@/lib/local-apply";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function parseSessionId(id: string): number | null {
  const sessionId = Number(id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) return null;
  return sessionId;
}

export async function GET(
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
    return Response.json(getLocalApplyView(sessionId));
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "반영 상태를 읽지 못했습니다.";
    return Response.json({ error: maskSecrets(message) }, { status: 500 });
  }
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
    const started = await startLocalApply(sessionId);
    return Response.json({
      run_id: started.runId,
      ...getLocalApplyView(sessionId),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "로컬 반영을 시작하지 못했습니다.";
    const status = message === DIRTY_APPLY_MESSAGE ? 409 : 400;
    return Response.json({ error: maskSecrets(message) }, { status });
  }
}
