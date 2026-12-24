/**
 * 최종 지시문, Diff, 실행 로그를 3사에 보내 합동 검토합니다.
 * 화면 코드에서 부르지 않습니다. 키 값은 다루지 않습니다.
 */

import {
  callAiProvider,
  callAllProvidersReview,
  type AiCallResult,
  type AiImageAttachment,
} from "@/lib/ai-discuss";
import {
  createMessage,
  updateSession,
  type Session,
} from "@/lib/db";
import {
  CHATGPT_REVIEW_SYSTEM,
  CLAUDE_REVIEW_NEXT_SYSTEM,
  CLAUDE_REVIEW_SYSTEM,
  GEMINI_REVIEW_SYSTEM,
  buildReviewNextPrompt,
  buildReviewUserPrompt,
} from "@/lib/prompts";

function resultContent(ok: boolean, text: string, error?: string): string {
  if (ok && text.trim()) return text.trim();
  return error?.trim() || "모델 호출에 실패했습니다.";
}

export type JointReviewResult = {
  session: Session;
  results: AiCallResult[];
  nextPrompt: string | null;
  error: string | null;
};

/** 합동 검토를 실행하고 회의 기록에 남깁니다. */
export async function runJointReview(input: {
  session: Session;
  diffSummary: string;
  errorLog: string;
  codeContext?: string;
  images?: AiImageAttachment[];
}): Promise<JointReviewResult> {
  const images = input.images ?? [];
  const codeContext = (input.codeContext ?? "").trim();
  const errorLog = input.errorLog.trim();
  const diffSummary = input.diffSummary.trim() || "(Diff가 없습니다.)";

  createMessage({
    session_id: input.session.id,
    stage: "review",
    role: "user",
    content: errorLog || "(오류 로그 없이 검토를 시작했습니다.)",
  });
  createMessage({
    session_id: input.session.id,
    stage: "review",
    role: "system",
    content: [
      `Diff 요약 길이: ${diffSummary.length}자`,
      `스크린샷: ${images.length}장`,
      codeContext ? "참고 코드가 포함되었습니다." : "참고 코드 없음",
    ].join("\n"),
  });

  const userPrompt = buildReviewUserPrompt({
    finalPrompt: input.session.final_prompt ?? "",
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
      session_id: input.session.id,
      stage: "review",
      role: result.provider,
      content: resultContent(result.ok, result.text, result.error),
      input_tokens: result.inputTokens,
      output_tokens: result.outputTokens,
    });
  }

  const failed = results.filter((item) => !item.ok);
  if (failed.length === results.length) {
    const updated = updateSession(input.session.id, {
      status: input.session.status,
    });
    return {
      session: updated,
      results,
      nextPrompt: null,
      error: "검토에 실패했습니다. AI 키와 연결 상태를 확인해 주세요.",
    };
  }

  const gemini = results.find((item) => item.provider === "gemini");
  const chatgpt = results.find((item) => item.provider === "chatgpt");
  const claude = results.find((item) => item.provider === "claude");

  const nextPromptInput = buildReviewNextPrompt({
    finalPrompt: input.session.final_prompt ?? "",
    diffSummary,
    errorLog,
    geminiReview: gemini?.ok ? gemini.text : gemini?.error ?? "",
    chatgptReview: chatgpt?.ok ? chatgpt.text : chatgpt?.error ?? "",
    claudeReview: claude?.ok ? claude.text : claude?.error ?? "",
  });

  const nextResult = await callAiProvider(
    "claude",
    CLAUDE_REVIEW_NEXT_SYSTEM,
    nextPromptInput,
  );

  createMessage({
    session_id: input.session.id,
    stage: "review",
    role: "claude",
    content: nextResult.ok
      ? `## 다음 수정 지시문\n\n${nextResult.text}`
      : resultContent(false, "", nextResult.error),
    input_tokens: nextResult.inputTokens,
    output_tokens: nextResult.outputTokens,
  });

  if (!nextResult.ok) {
    const updated = updateSession(input.session.id, {
      status: input.session.status,
    });
    return {
      session: updated,
      results,
      nextPrompt: null,
      error:
        nextResult.error ||
        "다음 수정 지시문을 만들지 못했습니다. Claude 키를 확인해 주세요.",
    };
  }

  const updated = updateSession(input.session.id, {
    status: "reviewed",
    final_prompt: nextResult.text,
  });

  return {
    session: updated,
    results,
    nextPrompt: nextResult.text,
    error: null,
  };
}
