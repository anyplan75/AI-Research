/**
 * AI에게 보낼 대화를 줄이고, 실행 전 예상 사용량을 계산합니다.
 * 요약용 AI 호출은 하지 않습니다.
 */

import type { AiProvider } from "@/lib/ai-config";
import { AI_MODELS, PREFLIGHT_CHARS_PER_TOKEN } from "@/lib/ai-config";
import { estimateCostUsd, MODEL_PRICES } from "@/lib/pricing";
import type { Message } from "@/lib/db";

export const DISCUSSION_SUMMARY_HEADER = "===== 회의 결론 요약 (재사용) =====";

const OPINION_HEAD_CHARS = 600;
const OPINION_TAIL_CHARS = 400;

function clipMiddle(text: string, head: number, tail: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= head + tail + 40) return trimmed;
  return [
    trimmed.slice(0, head).trimEnd(),
    "",
    "…(중간 생략)…",
    "",
    trimmed.slice(-tail).trimStart(),
  ].join("\n");
}

/** 파일 경로처럼 보이는 줄만 모읍니다. */
function extractFileMentions(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const paths = new Set<string>();
  for (const line of lines) {
    const match = line.match(
      /(?:^|\s)((?:src|app|lib|scripts|apple)\/[\w./-]+\.\w{1,8})/,
    );
    if (match?.[1]) paths.add(match[1]);
  }
  return [...paths].slice(0, 30);
}

/**
 * 2차·검토용으로 1차 의견을 짧게 만듭니다.
 * 원본 messages는 건드리지 않습니다.
 */
export function compactOpinionsForPrompt(input: {
  gemini: string;
  chatgpt: string;
  claude: string;
  userFeedback: string;
  agenda: string;
}): {
  gemini: string;
  chatgpt: string;
  claude: string;
  userFeedback: string;
  agenda: string;
  fileMentions: string[];
} {
  return {
    gemini: clipMiddle(input.gemini, OPINION_HEAD_CHARS, OPINION_TAIL_CHARS),
    chatgpt: clipMiddle(input.chatgpt, OPINION_HEAD_CHARS, OPINION_TAIL_CHARS),
    claude: clipMiddle(input.claude, OPINION_HEAD_CHARS, OPINION_TAIL_CHARS),
    userFeedback: input.userFeedback.trim(),
    agenda: input.agenda.trim(),
    fileMentions: [
      ...extractFileMentions(input.gemini),
      ...extractFileMentions(input.chatgpt),
      ...extractFileMentions(input.claude),
      ...extractFileMentions(input.agenda),
    ],
  };
}

/** 저장된 결론 요약 메시지를 찾습니다. */
export function findStoredDiscussionSummary(messages: Message[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (
      item.stage === "round2" &&
      item.role === "system" &&
      item.content.includes(DISCUSSION_SUMMARY_HEADER)
    ) {
      const withoutHeader = item.content
        .replace(DISCUSSION_SUMMARY_HEADER, "")
        .trim();
      return withoutHeader.length > 0 ? withoutHeader : null;
    }
  }
  return null;
}

export type PreflightStep = {
  id: string;
  label: string;
  providers: AiProvider[];
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
};

export type DiscussPreflight = {
  steps: PreflightStep[];
  totalEstimatedInputTokens: number;
  totalEstimatedOutputTokens: number;
  totalEstimatedUsd: number;
  contextChars: number;
  checkedFileCount: number;
  includeOverview: boolean;
};

function charsToTokens(chars: number): number {
  return Math.ceil(chars / PREFLIGHT_CHARS_PER_TOKEN);
}

/** AI 호출 없이 대략적인 토큰·비용을 추정합니다. */
export function buildDiscussPreflight(input: {
  agenda: string;
  mergedContext: string;
  checkedPaths: string[];
  includeOverview: boolean;
  mode: "simple" | "deep";
  runReview: boolean;
}): DiscussPreflight {
  const systemChars = 1200;
  const agendaChars = input.agenda.length;
  const contextChars = input.mergedContext.length;
  const userChars = agendaChars + contextChars + 400;
  const perCallInput = charsToTokens(systemChars + userChars);

  const steps: PreflightStep[] = [
    {
      id: "round1",
      label: "1차 의견 (3사 동시)",
      providers: ["gemini", "chatgpt", "claude"],
      estimatedInputTokens: perCallInput,
      estimatedOutputTokens: 900,
    },
  ];

  if (input.mode === "simple") {
    steps.push({
      id: "simple_summary",
      label: "짧은 종합 (Claude)",
      providers: ["claude"],
      estimatedInputTokens: perCallInput + 1200,
      estimatedOutputTokens: 450,
    });
  } else {
    steps.push({
      id: "round2",
      label: "심층 최종 지시문 (Claude)",
      providers: ["claude"],
      estimatedInputTokens: perCallInput + 2400,
      estimatedOutputTokens: 1200,
    });
  }

  if (input.runReview) {
    steps.push({
      id: "review",
      label: "결과 합동 검토 (3사 + 다음 지시문)",
      providers: ["gemini", "chatgpt", "claude"],
      estimatedInputTokens: perCallInput + 800,
      estimatedOutputTokens: 900,
    });
    steps.push({
      id: "review_next",
      label: "다음 수정 지시문 (Claude)",
      providers: ["claude"],
      estimatedInputTokens: 2000,
      estimatedOutputTokens: 900,
    });
  }

  let totalIn = 0;
  let totalOut = 0;
  for (const step of steps) {
    for (const provider of step.providers) {
      totalIn += step.estimatedInputTokens;
      totalOut += step.estimatedOutputTokens;
    }
  }

  let totalUsd = 0;
  for (const provider of ["gemini", "chatgpt", "claude"] as AiProvider[]) {
    const inTok = steps
      .filter((step) => step.providers.includes(provider))
      .reduce((sum, step) => sum + step.estimatedInputTokens, 0);
    const outTok = steps
      .filter((step) => step.providers.includes(provider))
      .reduce((sum, step) => sum + step.estimatedOutputTokens, 0);
    totalUsd += estimateCostUsd(provider, inTok, outTok);
  }

  return {
    steps,
    totalEstimatedInputTokens: totalIn,
    totalEstimatedOutputTokens: totalOut,
    totalEstimatedUsd: totalUsd,
    contextChars,
    checkedFileCount: input.checkedPaths.length,
    includeOverview: input.includeOverview,
  };
}

export function providerDisplayName(provider: AiProvider): string {
  if (provider === "gemini") return "Gemini";
  if (provider === "chatgpt") return "ChatGPT";
  return "Claude";
}

export function modelsForPreflight(): Record<AiProvider, string> {
  return { ...AI_MODELS };
}

export function priceTableForPreflight(): typeof MODEL_PRICES {
  return MODEL_PRICES;
}