/**
 * 최종 지시문, Diff, 실행 로그를 3사에 보내 합동 검토합니다.
 * 화면 코드에서 부르지 않습니다. 키 값은 다루지 않습니다.
 */

import type { AiProvider } from "@/lib/ai-config";
import {
  callAiProvider,
  callAllProvidersReview,
  type AiCallResult,
  type AiImageAttachment,
} from "@/lib/ai-discuss";
import {
  endDiscussRun,
  setProviderStatus,
  tryBeginDiscussRun,
  wasDiscussStopped,
} from "@/lib/discuss-runner";
import {
  createMessage,
  findLatestMessage,
  listMessages,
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

function isFailedReviewContent(content: string): boolean {
  return (
    content.includes("키가 없습니다") ||
    content.includes("호출에 실패") ||
    content.includes("사용 한도를 넘었습니다") ||
    content.includes("사용자가 중지했습니다")
  );
}

function providersNeedingReviewRetry(sessionId: number): AiProvider[] {
  const messages = listMessages(sessionId);
  const needs: AiProvider[] = [];
  for (const provider of ["gemini", "chatgpt", "claude"] as AiProvider[]) {
    const latest = findLatestMessage(messages, "review", provider);
    if (!latest || isFailedReviewContent(latest.content)) {
      needs.push(provider);
    }
  }
  return needs;
}

export type JointReviewResult = {
  session: Session;
  results: AiCallResult[];
  nextPrompt: string | null;
  error: string | null;
  stopped?: boolean;
};

/** 합동 검토를 실행하고 회의 기록에 남깁니다. */
export async function runJointReview(input: {
  session: Session;
  diffSummary: string;
  errorLog: string;
  codeContext?: string;
  images?: AiImageAttachment[];
  mode?: "full" | "retry";
}): Promise<JointReviewResult> {
  const images = input.images ?? [];
  const codeContext = (input.codeContext ?? "").trim();
  const errorLog = input.errorLog.trim();
  const diffSummary = input.diffSummary.trim() || "(Diff가 없습니다.)";
  const mode = input.mode ?? "full";

  const targetProviders =
    mode === "retry"
      ? providersNeedingReviewRetry(input.session.id)
      : (["gemini", "chatgpt", "claude"] as AiProvider[]);

  if (mode === "retry" && targetProviders.length === 0) {
    return {
      session: input.session,
      results: [],
      nextPrompt: null,
      error: "재시도할 검토 실패가 없습니다.",
    };
  }

  const begin = tryBeginDiscussRun({
    sessionId: input.session.id,
    kind: mode === "retry" ? "retry_review" : "review",
    targetProviders,
  });
  if (!begin.ok) {
    return {
      session: input.session,
      results: [],
      nextPrompt: null,
      error: begin.reason,
    };
  }

  if (mode === "full") {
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
  }

  const userPrompt = buildReviewUserPrompt({
    finalPrompt: input.session.final_prompt ?? "",
    diffSummary,
    errorLog,
    codeContext,
    screenshotCount: images.length,
  });

  try {
    const results = await callAllProvidersReview({
      geminiSystem: GEMINI_REVIEW_SYSTEM,
      chatgptSystem: CHATGPT_REVIEW_SYSTEM,
      claudeSystem: CLAUDE_REVIEW_SYSTEM,
      userPrompt,
      images,
      providers: targetProviders,
      options: { signal: begin.signal },
      onProviderStart: (provider) => {
        setProviderStatus(input.session.id, provider, "running");
      },
      onProviderEnd: (provider, result) => {
        setProviderStatus(
          input.session.id,
          provider,
          result.ok ? "done" : "failed",
        );
      },
    });

    const stopped = wasDiscussStopped(input.session.id);

    for (const result of results) {
      if (result.cancelled && stopped) continue;
      createMessage({
        session_id: input.session.id,
        stage: "review",
        role: result.provider,
        content: resultContent(result.ok, result.text, result.error),
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
      });
    }

    const messages = listMessages(input.session.id);
    const geminiMsg = findLatestMessage(messages, "review", "gemini");
    const chatgptMsg = findLatestMessage(messages, "review", "chatgpt");
    const claudeMsg = findLatestMessage(messages, "review", "claude");

    const geminiOk = geminiMsg && !isFailedReviewContent(geminiMsg.content);
    const chatgptOk = chatgptMsg && !isFailedReviewContent(chatgptMsg.content);
    const claudeOk = claudeMsg && !isFailedReviewContent(claudeMsg.content);

    if (!geminiOk && !chatgptOk && !claudeOk) {
      const updated = updateSession(input.session.id, {
        status: input.session.status,
      });
      return {
        session: updated,
        results,
        nextPrompt: null,
        error: stopped
          ? "검토를 중지했습니다."
          : "검토에 실패했습니다. AI 키와 연결 상태를 확인해 주세요.",
        stopped,
      };
    }

    const nextPromptInput = buildReviewNextPrompt({
      finalPrompt: input.session.final_prompt ?? "",
      diffSummary,
      errorLog,
      geminiReview: geminiOk ? geminiMsg!.content : "(Gemini 검토 없음)",
      chatgptReview: chatgptOk ? chatgptMsg!.content : "(ChatGPT 검토 없음)",
      claudeReview: claudeOk ? claudeMsg!.content : "(Claude 검토 없음)",
    });

    setProviderStatus(input.session.id, "claude", "running");
    const nextResult = await callAiProvider(
      "claude",
      CLAUDE_REVIEW_NEXT_SYSTEM,
      nextPromptInput,
      [],
      { signal: begin.signal },
    );
    setProviderStatus(input.session.id, "claude", nextResult.ok ? "done" : "failed");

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
        stopped,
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
      stopped,
    };
  } finally {
    endDiscussRun(input.session.id);
  }
}