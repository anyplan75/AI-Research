/**
 * 그록빌드 실행 통로입니다.
 * POST는 바로 run_id를 돌려주고, GET은 최근 실행 로그를 읽습니다.
 * GROKBUILD_CMD 값은 응답에 넣지 않습니다.
 */

import { getSession } from "@/lib/db";
import { maskSecrets } from "@/lib/git-sync";
import { getGrokRunView, startGrokRun } from "@/lib/grok-runner";

export const dynamic = "force-dynamic";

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
    return Response.json(getGrokRunView(sessionId));
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "실행 상태를 읽지 못했습니다.";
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

    const started = startGrokRun(sessionId);
    return Response.json({
      run_id: started.runId,
      ...getGrokRunView(sessionId),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "그록빌드를 시작하지 못했습니다.";
    const status = message.includes("GROKBUILD_CMD가 없습니다") ? 400 : 400;
    return Response.json({ error: maskSecrets(message) }, { status });
  }
}
