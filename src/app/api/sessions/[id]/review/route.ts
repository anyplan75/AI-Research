/**
 * 결과 합동 검토 통로입니다.
 * 이전 최종 지시문, Diff, 오류 로그, 스크린샷을 3사에 보내고
 * 검토 의견과 다음 수정 지시문을 messages의 review 단계에 저장합니다.
 */

import { type AiImageAttachment } from "@/lib/ai-discuss";
import { getProject, getSession, listMessages, type Session } from "@/lib/db";
import { maskSecrets, readLatestDiff } from "@/lib/git-sync";
import { requestDiscussStop } from "@/lib/discuss-runner";
import { runJointReview } from "@/lib/joint-review";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const MAX_IMAGE_BASE64_CHARS = 2_000_000;

function parseSessionId(id: string): number | null {
  const sessionId = Number(id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) return null;
  return sessionId;
}

function sessionPayload(session: Session, extra?: Record<string, unknown>) {
  return {
    session,
    messages: listMessages(session.id),
    ...extra,
  };
}

function normalizeImages(raw: unknown): AiImageAttachment[] {
  if (!Array.isArray(raw)) return [];
  const images: AiImageAttachment[] = [];

  for (const item of raw.slice(0, 3)) {
    if (!item || typeof item !== "object") continue;
    const mimeType = String((item as { mimeType?: string }).mimeType ?? "");
    const dataBase64 = String((item as { dataBase64?: string }).dataBase64 ?? "");
    if (!ALLOWED_IMAGE_TYPES.has(mimeType)) continue;
    if (!dataBase64 || dataBase64.length > MAX_IMAGE_BASE64_CHARS) continue;
    images.push({ mimeType, dataBase64 });
  }
  return images;
}

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/sessions/[id]/review">,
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

    const body = (await request.json()) as {
      action?: "run" | "retry" | "stop";
      errorLog?: string;
      codeContext?: string;
      screenshots?: unknown;
    };

    if (body.action === "stop") {
      const stopped = requestDiscussStop(sessionId);
      return Response.json({
        stopped,
        message: stopped
          ? "검토 호출 중지를 요청했습니다."
          : "진행 중인 검토 호출이 없습니다.",
      });
    }

    const errorLog = (body.errorLog ?? "").trim();
    const codeContext = (body.codeContext ?? "").trim();
    const images = normalizeImages(body.screenshots);
    const project = getProject(session.project_id);

    let diffSummary =
      "(Diff가 없습니다. 먼저 최근 변경 내역을 불러오거나 코드를 동기화해 주세요.)";
    if (project) {
      try {
        diffSummary = await readLatestDiff(project.id);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Diff를 읽지 못했습니다.";
        diffSummary = `(Diff를 읽지 못했습니다: ${maskSecrets(message)})`;
      }
    }

    const review = await runJointReview({
      session,
      diffSummary,
      errorLog,
      codeContext,
      images,
      mode: body.action === "retry" ? "retry" : "full",
    });

    if (review.error) {
      return Response.json(
        sessionPayload(review.session, {
          results: review.results.map((item) => ({
            provider: item.provider,
            ok: item.ok,
            model: item.model,
            error: item.error,
            input_tokens: item.inputTokens,
            output_tokens: item.outputTokens,
          })),
          error: review.error,
        }),
        { status: 502 },
      );
    }

    return Response.json(
      sessionPayload(review.session, {
        results: review.results.map((item) => ({
          provider: item.provider,
          ok: item.ok,
          model: item.model,
          error: item.error,
          input_tokens: item.inputTokens,
          output_tokens: item.outputTokens,
        })),
      }),
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "합동 검토를 진행하지 못했습니다.";
    return Response.json({ error: maskSecrets(message) }, { status: 500 });
  }
}
