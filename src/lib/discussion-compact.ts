/**
 * 회의 대화를 줄여 AI에게 보내고, 저장된 종합을 다시 씁니다.
 */

import type { AiProvider } from "@/lib/ai-config";
import { DISCUSSION_MAX_OUTPUT_TOKENS } from "@/lib/ai-config";
import type { Message } from "@/lib/db";
import {
  isUsableAiOpinion,
  parseAiMessageContent,
} from "@/lib/message-meta";
import {
  CHECKED_FILES_HEADER,
  formatByteSize,
  PROJECT_CONTEXT_HEADER,
} from "@/lib/project-context";
import { TRUNCATION_NOTICE } from "@/lib/meeting-ui-constants";

export { TRUNCATION_NOTICE };

export const DISCUSSION_SUMMARY_HEADER = "===== 1차 의견 간단 종합 =====";

/** 체크한 파일과 개요를 합친 뒤에도 넣을 수 있는 대략 한도입니다. */
export const MERGED_CONTEXT_CHAR_LIMIT = 12_000;

export function clipWithNotice(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n${TRUNCATION_NOTICE}`;
}

/** 가장 최근 안건(round1 user) 메시지 id. 없으면 0. */
export function findLatestAgendaMessageId(messages: Message[]): number {
  let last = 0;
  for (const item of messages) {
    if (item.stage === "round1" && item.role === "user") {
      last = item.id;
    }
  }
  return last;
}

export function messagesAfterAgenda(messages: Message[], agendaId: number): Message[] {
  if (agendaId <= 0) return messages;
  return messages.filter((item) => item.id > agendaId);
}

export function latestRound1Opinion(
  messages: Message[],
  provider: AiProvider,
): Message | null {
  const agendaId = findLatestAgendaMessageId(messages);
  const scoped = messagesAfterAgenda(messages, agendaId);
  for (let index = scoped.length - 1; index >= 0; index -= 1) {
    const item = scoped[index];
    if (item.stage === "round1" && item.role === provider) return item;
  }
  return null;
}

export function opinionTextForPrompt(message: Message | null): string {
  if (!message) return "(의견 없음)";
  const { meta, visible } = parseAiMessageContent(message.content);
  if (!isUsableAiOpinion(message.content, meta)) return "(의견 없음)";
  return visible.trim() || "(의견 없음)";
}

export function findStoredDiscussionSummary(messages: Message[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (item.stage !== "round2" || item.role !== "system") continue;
    const { visible } = parseAiMessageContent(item.content);
    if (!visible.includes(DISCUSSION_SUMMARY_HEADER)) continue;
    const { meta } = parseAiMessageContent(item.content);
    if (meta && !meta.ok) continue;
    return visible.trim();
  }
  return null;
}

export function compactOpinionsForPrompt(input: {
  agenda: string;
  gemini: string;
  chatgpt: string;
  claude: string;
  feedback: string;
  storedSummary?: string | null;
}): string {
  if (input.storedSummary?.trim()) {
    return [
      "## 안건",
      input.agenda.trim(),
      "",
      DISCUSSION_SUMMARY_HEADER,
      input.storedSummary.trim(),
      "",
      "## 사용자 중간 개입",
      input.feedback.trim() || "(없음)",
    ].join("\n");
  }

  const clip = (text: string, max = 2500) => clipWithNotice(text, max);
  return [
    "## 안건",
    input.agenda.trim(),
    "",
    "## Gemini",
    clip(input.gemini),
    "",
    "## ChatGPT",
    clip(input.chatgpt),
    "",
    "## Claude",
    clip(input.claude),
    "",
    "## 사용자 중간 개입",
    input.feedback.trim() || "(없음)",
  ].join("\n");
}

export function buildDiscussPreflight(input: {
  action: string;
  includeProjectOverview: boolean;
  mergedContext: string;
  agendaChars: number;
  providers: AiProvider[];
}): {
  action: string;
  steps: string[];
  providers: string[];
  contextPreview: string;
  contextChars: number;
  estimatedMaxOutputTokens: number;
  notes: string[];
} {
  const notes: string[] = [];
  if (!input.includeProjectOverview) {
    notes.push("프로젝트 개요는 이번 호출에 넣지 않습니다.");
  }
  if (input.mergedContext.includes(TRUNCATION_NOTICE)) {
    notes.push("자료 일부가 용량 제한으로 잘렸습니다. AI와 화면에 표시됩니다.");
  }

  const preview =
    input.mergedContext.length > 500
      ? `${input.mergedContext.slice(0, 500)}…\n\n${TRUNCATION_NOTICE} (미리보기만 표시)`
      : input.mergedContext;

  return {
    action: input.action,
    steps: [input.action],
    providers: input.providers,
    contextPreview: preview,
    contextChars: input.mergedContext.length + input.agendaChars,
    estimatedMaxOutputTokens: DISCUSSION_MAX_OUTPUT_TOKENS,
    notes,
  };
}

export function splitSavedDiscussContext(saved: string): {
  hasOverview: boolean;
  checkedPart: string;
} {
  const text = saved.trim();
  const hasOverview = text.includes(PROJECT_CONTEXT_HEADER);
  const checkedAt = text.indexOf(CHECKED_FILES_HEADER);
  const checkedPart =
    checkedAt >= 0 ? text.slice(checkedAt + CHECKED_FILES_HEADER.length).trim() : "";
  return { hasOverview, checkedPart };
}