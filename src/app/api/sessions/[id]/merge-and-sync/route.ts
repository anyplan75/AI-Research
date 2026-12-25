/**
 * 성공한 작업 브랜치의 Pull Request를 기준 브랜치에 합치고,
 * 작업 폴더가 깨끗할 때만 로컬에 반영합니다.
 * PR이 없으면 GitHub에서 만든 뒤 합칩니다.
 * main/master에는 직접 push하지 않습니다. 토큰 값은 응답에 넣지 않습니다.
 */

import { getSession } from "@/lib/db";
import { maskSecrets } from "@/lib/git-sync";
import { mergeAndSyncSession } from "@/lib/merge-sync";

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
    if (!getSession(sessionId)) {
      return Response.json({ error: "회의를 찾을 수 없습니다." }, { status: 404 });
    }

    const result = await mergeAndSyncSession(sessionId);
    if (!result.ok) {
      const status = result.error?.includes("찾을 수 없습니다")
        ? 404
        : result.error?.includes("성공한 실행")
          ? 409
          : 400;
      return Response.json(result, { status });
    }
    return Response.json(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "승인과 자동 반영을 진행하지 못했습니다.";
    return Response.json({ error: maskSecrets(message) }, { status: 500 });
  }
}
