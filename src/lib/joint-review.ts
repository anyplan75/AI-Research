/**
 * 최종 지시문, Diff, 실행 로그를 3사에 보내 합동 검토합니다.
 */

import type { AiProvider } from "@/lib/ai-config";
import {
  callAiProvider,
  callAllProvidersReview,
  type AiCallResult,
  type AiImageAttachment,
} from "@/lib/ai-discuss";
import { saveAiResultMessage } from "@/lib/discuss-save";
import {
  endDiscussRun,
  setProviderStatus,
  tryBeginDiscussRun,
  wasDiscussStopped,
} from "@/lib/discuss-runner";
import {
  createMessage,
  listMessages,
  updateSession,
  type Message,
  type Session,
} from "@/lib/db";
import {
  isUsableAiOpinion,
  parseAiMessageContent,
} from "@/lib/message-meta";
import {
  CHATGPT_REVIEW_SYSTEM,
  CLAUDE_REVIEW_NEXT_SYSTEM,
  CLAUDE_REVIEW_SYSTEM,
  GEMINI_REVIEW_SYSTEM,
  buildReviewNextPrompt,
  buildReviewUserPrompt,
} from "@/lib/prompts";

const PROVIDERS: AiProvider[] = ["gemini", "chatgpt", "claude"];

export type JointReviewResult = {
  session: Session;
  results: AiCallResult[];
  nextPrompt: string | null;
  error: string | null;
  stopped?: boolean;
  saveError?: string | null;
};

function latestReviewOpinion(messages: Message[], provider: AiProvider): Message | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (item.stage === "review" && item.role === provider) return item;
  }
  return null;
}

function providersNeedingReviewRetry(messages: Message[]): AiProvider[] {
  const need: AiProvider[] = [];
  for (const provider of PROVIDERS) {
    const latest = latestReviewOpinion(messages, provider);
    if (!latest) {
      need.push(provider);
      continue;
    }
    const { meta } = parseAiMessageContent(latest.content);
    if (!isUsableAiOpinion(latest.content, meta)) {
      need.push(provider);
    }
  }
  return need;
}

function opinionText(message: Message | null): string {
  if (!message) return "";
  const { meta, visible } = parseAiMessageContent(message.content);
  if (!isUsableAiOpinion(message.content, meta)) return "";
  return visible.trim();
}

/** 합동 검토를 실행하고 회의 기록에 남깁니다. */
export async function runJointReview(input: {
  session: Session;
  diffSummary: string;
  errorLog: string;
  codeContext?: string;
  images?: AiImageAttachment[];
  retryOnly?: boolean;
}): Promise<JointReviewResult> {
  const images = input.images ?? [];
  const codeContext = (input.codeContext ?? "").trim();
  const errorLog = input.errorLog.trim();
  const diffSummary = input.diffSummary.trim() || "(Diff가 없습니다.)";

  const kind = input.retryOnly ? "retry_review" : "review";
  const lock = tryBeginDiscussRun(input.session.id, kind);
  if (!lock.ok) {
    return {
      session: input.session,
      results: [],
      nextPrompt: null,
      error: lock.reason,
    };
  }

  try {
    const existing = listMessages(input.session.id);
    let providers = PROVIDERS;
    if (input.retryOnly) {
      providers = providersNeedingReviewRetry(existing);
      if (providers.length === 0) {
        return {
          session: input.session,
          results: [],
          nextPrompt: null,
          error: "재시도할 검토 AI가 없습니다.",
        };
      }
    } else {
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

    for (const provider of providers) {
      setProviderStatus(input.session.id, provider, "queued");
    }

    const results = await callAllProvidersReview({
      geminiSystem: GEMINI_REVIEW_SYSTEM,
      chatgptSystem: CHATGPT_REVIEW_SYSTEM,
      claudeSystem: CLAUDE_REVIEW_SYSTEM,
      userPrompt,
      images,
      providers,
      options: { signal: lock.signal },
    });

    let saveError: string | null = null;
    for (const result of results) {
      setProviderStatus(
        input.session.id,
        result.provider,
        result.cancelled ? "stopped" : result.ok ? "done" : "failed",
      );
      const outcome = saveAiResultMessage({
        session_id: input.session.id,
        stage: "review",
        role: result.provider,
        result,
      });
      if (!outcome.ok) {
        saveError = outcome.error;
        break;
      }
    }

    if (wasDiscussStopped(input.session.id)) {
      return {
        session: updateSession(input.session.id, { status: input.session.status }),
        results,
        nextPrompt: null,
        error: "검토를 중지했습니다.",
        stopped: true,
        saveError,
      };
    }

    if (saveError) {
      return {
        session: input.session,
        results,
        nextPrompt: null,
        error: null,
        saveError: `검토 답을 받았지만 DB에 모두 저장하지 못했습니다. ${saveError} 화면에 보이는 내용을 확인한 뒤 다시 시도해 주세요.`,
      };
    }

    const allMessages = listMessages(input.session.id);
    const geminiMsg = latestReviewOpinion(allMessages, "gemini");
    const chatgptMsg = latestReviewOpinion(allMessages, "chatgpt");
    const claudeMsg = latestReviewOpinion(allMessages, "claude");

  const usableReviews = [geminiMsg, chatgptMsg, claudeMsg].filter((item) => {
    if (!item) return false;
    const { meta } = parseAiMessageContent(item.content);
    return isUsableAiOpinion(item.content, meta);
  });

    if (usableReviews.length === 0) {
      return {
        session: updateSession(input.session.id, { status: input.session.status }),
        results,
        nextPrompt: null,
        error: "검토에 실패했습니다. AI 키와 연결 상태를 확인해 주세요.",
      };
    }

    const nextPromptInput = buildReviewNextPrompt({
      finalPrompt: input.session.final_prompt ?? "",
      diffSummary,
      errorLog,
      geminiReview: opinionText(geminiMsg),
      chatgptReview: opinionText(chatgptMsg),
      claudeReview: opinionText(claudeMsg),
    });

    setProviderStatus(input.session.id, "claude", "running");
    const nextResult = await callAiProvider(
      "claude",
      CLAUDE_REVIEW_NEXT_SYSTEM,
      nextPromptInput,
      [],
      { signal: lock.signal },
    );
    setProviderStatus(
      input.session.id,
      "claude",
      nextResult.cancelled ? "stopped" : nextResult.ok ? "done" : "failed",
    );

    if (nextResult.cancelled || wasDiscussStopped(input.session.id)) {
      return {
        session: input.session,
        results,
        nextPrompt: null,
        error: "다음 수정 지시문 작성을 중지했습니다.",
        stopped: true,
      };
    }

    const nextOutcome = saveAiResultMessage({
      session_id: input.session.id,
      stage: "review",
      role: "claude",
      result: nextResult.ok
        ? {
            ...nextResult,
            text: `## 다음 수정 지시문\n\n${nextResult.text}`,
          }
        : nextResult,
    });

    if (!nextOutcome.ok) {
      return {
        session: input.session,
        results,
        nextPrompt: nextResult.ok ? nextResult.text : null,
        error: null,
        saveError: `다음 지시문은 받았지만 저장하지 못했습니다. ${nextOutcome.error} 화면의 미리보기를 복사해 두었다가 다시 시도해 주세요.`,
      };
    }

    if (!nextResult.ok) {
      return {
        session: updateSession(input.session.id, { status: input.session.status }),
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
  } finally {
    endDiscussRun(input.session.id);
  }
}