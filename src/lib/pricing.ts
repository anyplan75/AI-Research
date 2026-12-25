/**
 * 3사 모델의 종량제 단가입니다.
 * 100만 토큰당 미국 달러(USD) 기준이며, 단가는 이 파일에서만 고칩니다.
 * 모델 이름은 ai-config.ts의 AI_MODELS와 맞춥니다.
 */

import { AI_MODELS, type AiProvider } from "@/lib/ai-config";

/** 100만 토큰당 입력·출력 단가 (USD) */
export type ModelPrice = {
  model: string;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
};

/**
 * 2026년 12월 기준 공개 종량제 단가입니다.
 * 실제 청구액과 다를 수 있으니, 단가가 바뀌면 여기만 수정합니다.
 */
export const MODEL_PRICES: Record<AiProvider, ModelPrice> = {
  gemini: {
    model: AI_MODELS.gemini,
    inputUsdPerMillion: 3,
    outputUsdPerMillion: 15,
  },
  chatgpt: {
    model: AI_MODELS.chatgpt,
    inputUsdPerMillion: 0.1,
    outputUsdPerMillion: 0.5,
  },
  claude: {
    model: AI_MODELS.claude,
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 10,
  },
};

export type ProviderUsage = {
  provider: AiProvider;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number;
};

/** 토큰 수로 예상 비용(USD)을 계산합니다. */
export function estimateCostUsd(
  provider: AiProvider,
  inputTokens: number,
  outputTokens: number,
): number {
  const price = MODEL_PRICES[provider];
  const inputCost = (inputTokens / 1_000_000) * price.inputUsdPerMillion;
  const outputCost = (outputTokens / 1_000_000) * price.outputUsdPerMillion;
  return inputCost + outputCost;
}

/** 모델별 사용량 줄을 만듭니다. 토큰이 없으면 0으로 둡니다. */
export function buildProviderUsage(
  provider: AiProvider,
  inputTokens: number,
  outputTokens: number,
): ProviderUsage {
  return {
    provider,
    model: MODEL_PRICES[provider].model,
    inputTokens,
    outputTokens,
    estimatedUsd: estimateCostUsd(provider, inputTokens, outputTokens),
  };
}
