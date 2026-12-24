/**
 * 결과 합동 검토 통로입니다.
 * 이전 최종 지시문, Diff, 오류 로그, 스크린샷을 3사에 보내고
 * 검토 의견과 다음 수정 지시문을 messages의 review 단계에 저장합니다.
 */

import {
  callAiProvider,
  callAllProvidersReview,
  type AiImageAttachment,
} from "@/lib/ai-discuss";
import {
  createMessage,
  getProject,
  getSession,
  listMessages,
  updateSession,
  type Session,
} from "@/lib/db";
import { maskSecrets, readLatestDiff } from "@/lib/git-sync";
import {
  CHATGPT_REVIEW_SYSTEM,
  CLAUDE_REVIEW_NEXT_SYSTEM,
  CLAUDE_REVIEW_SYSTEM,
  GEMINI_REVIEW_SYSTEM,
  buildReviewNextPrompt,
  buildReviewUserPrompt,
} from "@/lib/prompts";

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

function resultContent(ok: boolean, text: string, error?: string): string {
  if (ok && text.trim()) return text.trim();
  return error?.trim() || "모델 호출에 실패했습니다.";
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
      errorLog?: string;
      codeContext?: string;
      screenshots?: unknown;
    };

    const errorLog = (body.errorLog ?? "").trim();
    const codeContext = (body.codeContext ?? "").trim();
    const images = normalizeImages(body.screenshots);
    const project = getProject(session.project_id);

    let diffSummary = "(Diff가 없습니다. 먼저 최근 변경 내역을 불러오거나 코드를 동기화해 주세요.)";
    if (project) {
      try {
        diffSummary = await readLatestDiff(project.id);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Diff를 읽지 못했습니다.";
        diffSummary = `(Diff를 읽지 못했습니다: ${maskSecrets(message)})`;
      }
    }

    // 검토에 쓴 자료를 먼저 남겨 나중에 다시 볼 수 있게 합니다.
    createMessage({
      session_id: session.id,
      stage: "review",
      role: "user",
      content: errorLog || "(오류 로그 없이 검토를 시작했습니다.)",
    });
    createMessage({
      session_id: session.id,
      stage: "review",
      role: "system",
      content: [
        `Diff 요약 길이: ${diffSummary.length}자`,
        `스크린샷: ${images.length}장`,
        codeContext ? "참고 코드가 포함되었습니다." : "참고 코드 없음",
      ].join("\n"),
    });

    const userPrompt = buildReviewUserPrompt({
      finalPrompt: session.final_prompt ?? "",
      diffSummary,
      errorLog,
      codeContext,
      screenshotCount: images.length,
    });

    const results = await callAllProvidersReview({
      geminiSystem: GEMINI_REVIEW_SYSTEM,
      chatgptSystem: CHATGPT_REVIEW_SYSTEM,
      claudeSystem: CLAUDE_REVIEW_SYSTEM,
      userPrompt,
      images,
    });

    for (const result of results) {
      createMessage({
        session_id: session.id,
        stage: "review",
        role: result.provider,
        content: resultContent(result.ok, result.text, result.error),
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
      });
    }

    const failed = results.filter((item) => !item.ok);
    if (failed.length === results.length) {
      const updated = updateSession(session.id, { status: session.status });
      return Response.json(
        sessionPayload(updated, {
          results: results.map((item) => ({
            provider: item.provider,
            ok: item.ok,
            model: item.model,
            error: item.error,
            input_tokens: item.inputTokens,
            output_tokens: item.outputTokens,
          })),
          error:
            "검토에 실패했습니다. AI 키와 연결 상태를 확인해 주세요.",
        }),
        { status: 502 },
      );
    }

    const gemini = results.find((item) => item.provider === "gemini");
    const chatgpt = results.find((item) => item.provider === "chatgpt");
    const claude = results.find((item) => item.provider === "claude");

    const nextPrompt = buildReviewNextPrompt({
      finalPrompt: session.final_prompt ?? "",
      diffSummary,
      errorLog,
      geminiReview: gemini?.ok ? gemini.text : gemini?.error ?? "",
      chatgptReview: chatgpt?.ok ? chatgpt.text : chatgpt?.error ?? "",
      claudeReview: claude?.ok ? claude.text : claude?.error ?? "",
    });

    // 다음 수정 지시문은 Claude가 한 번 더 정리합니다.
    const nextResult = await callAiProvider(
      "claude",
      CLAUDE_REVIEW_NEXT_SYSTEM,
      nextPrompt,
    );

    createMessage({
      session_id: session.id,
      stage: "review",
      role: "claude",
      content: nextResult.ok
        ? `## 다음 수정 지시문\n\n${nextResult.text}`
        : resultContent(false, "", nextResult.error),
      input_tokens: nextResult.inputTokens,
      output_tokens: nextResult.outputTokens,
    });

    if (!nextResult.ok) {
      const updated = updateSession(session.id, { status: session.status });
      return Response.json(
        sessionPayload(updated, {
          error:
            nextResult.error ||
            "다음 수정 지시문을 만들지 못했습니다. Claude 키를 확인해 주세요.",
        }),
        { status: 502 },
      );
    }

    const updated = updateSession(session.id, {
      status: "reviewed",
      final_prompt: nextResult.text,
    });

    return Response.json(
      sessionPayload(updated, {
        results: results.map((item) => ({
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
