/**
 * AI 호출 결과를 messages에 저장할 때 쓰는 공통 도우미입니다.
 */

import type { AiCallResult } from "@/lib/ai-discuss";
import { createMessage, type Message, type MessageRole, type MessageStage } from "@/lib/db";
import { encodeAiMessageContent } from "@/lib/message-meta";

export type SaveMessageOutcome =
  | { ok: true; message: Message }
  | { ok: false; error: string; result: AiCallResult };

function visibleFromResult(result: AiCallResult): string {
  if (result.cancelled) {
    return result.error?.trim() || "호출이 중지되었습니다.";
  }
  if (result.ok && result.text.trim()) {
    let text = result.text.trim();
    if (result.truncated) {
      text += "\n\n(답이 길어 출력이 끊겼습니다. 필요하면 심층 지시문 단계를 이용해 주세요.)";
    }
    return text;
  }
  return result.error?.trim() || "모델 호출에 실패했습니다.";
}

export function saveAiResultMessage(input: {
  session_id: number;
  stage: MessageStage;
  role: MessageRole;
  result: AiCallResult;
}): SaveMessageOutcome {
  try {
    const message = createMessage({
      session_id: input.session_id,
      stage: input.stage,
      role: input.role,
      content: encodeAiMessageContent(
        {
          ok: input.result.ok,
          cancelled: input.result.cancelled,
          truncated: input.result.truncated,
        },
        visibleFromResult(input.result),
      ),
      input_tokens: input.result.inputTokens,
      output_tokens: input.result.outputTokens,
    });
    return { ok: true, message };
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "메시지를 저장하지 못했습니다.";
    return { ok: false, error: msg, result: input.result };
  }
}