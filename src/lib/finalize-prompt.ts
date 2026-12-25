/**
 * 1차 의견, 교차 토론, 합의안, 중간 개입을 모아 최종 지시문을 만듭니다.
 * 1차 메시지는 덮어쓰지 않습니다.
 */

import { callAiProvider } from "@/lib/ai-discuss";
import {
  createMessage,
  findLatestMessage,
  listMessages,
  updateSession,
  type Session,
} from "@/lib/db";
import {
  extractCheckedFilesContext,
  mergeDiscussCodeContext,
} from "@/lib/project-context";
import { ensureSafetyRules } from "@/lib/local-apply";
import {
  CLAUDE_ROUND2_SYSTEM,
  buildRound2UserPrompt,
} from "@/lib/prompts";
import {
  crossRoundsForPrompt,
  groupCrossDiscussRounds,
  listUserFeedbacks,
} from "@/lib/cross-rounds";

function resultContent(ok: boolean, text: string, error?: string): string {
  if (ok && text.trim()) return text.trim();
  return error?.trim() || "모델 호출에 실패했습니다.";
}

function isFailedOpinion(content: string): boolean {
  return (
    content.includes("키가 없습니다") ||
    content.includes("호출에 실패") ||
    content.includes("빈 답을 돌려줬습니다")
  );
}

function sessionPayload(session: Session, extra?: Record<string, unknown>) {
  return {
    session,
    messages: listMessages(session.id),
    ...extra,
  };
}

/** Claude가 최종 그록빌드 지시문 1개를 만들게 합니다. */
export async function finalizeSessionPrompt(session: Session) {
  const messages = listMessages(session.id);
  const agenda = findLatestMessage(messages, "round1", "user")?.content ?? "";
  const codeContext =
    findLatestMessage(messages, "round1", "system")?.content ?? "";
  const gemini = findLatestMessage(messages, "round1", "gemini");
  const chatgpt = findLatestMessage(messages, "round1", "chatgpt");
  const claude = findLatestMessage(messages, "round1", "claude");
  const feedbacks = listUserFeedbacks(messages);
  const crossRounds = crossRoundsForPrompt(groupCrossDiscussRounds(messages));

  if (!agenda || !gemini || !chatgpt || !claude) {
    return Response.json(
      { error: "먼저 1차 회의를 진행해 주세요." },
      { status: 400 },
    );
  }

  if (
    isFailedOpinion(gemini.content) ||
    isFailedOpinion(chatgpt.content) ||
    isFailedOpinion(claude.content)
  ) {
    return Response.json(
      {
        error:
          "1차 회의가 성공한 뒤에 최종 지시문을 만들 수 있습니다. 키와 연결 상태를 확인해 주세요.",
      },
      { status: 400 },
    );
  }

  const mergedContext = mergeDiscussCodeContext(
    session.project_id,
    extractCheckedFilesContext(codeContext),
  );

  const userPrompt = buildRound2UserPrompt({
    agenda,
    codeContext: mergedContext,
    geminiOpinion: gemini.content,
    chatgptOpinion: chatgpt.content,
    claudeOpinion: claude.content,
    userFeedback: feedbacks[feedbacks.length - 1] ?? "",
    userFeedbacks: feedbacks,
    crossRounds,
  });

  const result = await callAiProvider("claude", CLAUDE_ROUND2_SYSTEM, userPrompt);

  createMessage({
    session_id: session.id,
    stage: "round2",
    role: "claude",
    content: result.ok
      ? ensureSafetyRules(resultContent(result.ok, result.text, result.error))
      : resultContent(result.ok, result.text, result.error),
    input_tokens: result.inputTokens,
    output_tokens: result.outputTokens,
  });

  if (!result.ok) {
    const updated = updateSession(session.id, { status: "discussing" });
    return Response.json(
      sessionPayload(updated, {
        error:
          result.error ||
          "최종 지시문을 만들지 못했습니다. Claude 키와 연결 상태를 확인해 주세요.",
        result: {
          provider: result.provider,
          ok: false,
          model: result.model,
          error: result.error,
          input_tokens: result.inputTokens,
          output_tokens: result.outputTokens,
        },
      }),
      { status: 502 },
    );
  }

  const updated = updateSession(session.id, {
    status: "prompt_ready",
    final_prompt: ensureSafetyRules(result.text),
  });

  return Response.json(
    sessionPayload(updated, {
      result: {
        provider: result.provider,
        ok: true,
        model: result.model,
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
      },
    }),
  );
}
