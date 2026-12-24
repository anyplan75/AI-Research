/**
 * 회의용으로 Gemini, ChatGPT, Claude를 호출합니다.
 * 모델 이름은 ai-config.ts에서만 가져옵니다.
 * API 키 값은 결과에도, 오류 문구에도 넣지 않습니다.
 */

import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import {
  AI_ENV_KEYS,
  AI_MODELS,
  DISCUSSION_MAX_OUTPUT_TOKENS,
  type AiProvider,
} from "@/lib/ai-config";
import { providerDisplayName } from "@/lib/discussion-compact";

/** 한 모델 호출의 결과. 실패해도 토큰은 비워 둘 수 있습니다. */
export type AiCallResult = {
  provider: AiProvider;
  ok: boolean;
  model: string;
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
  error?: string;
  /** 출력이 토큰 한도 때문에 잘렸을 때 true */
  truncated?: boolean;
  /** 사용자가 중지했을 때 true */
  cancelled?: boolean;
};

export type AiCallOptions = {
  maxOutputTokens?: number;
  signal?: AbortSignal;
};

/** 검토 때 함께 보내는 스크린샷입니다. */
export type AiImageAttachment = {
  mimeType: string;
  dataBase64: string;
};

/** 오류 문구에서 키처럼 보이는 글자를 가립니다. */
function safeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/sk-[A-Za-z0-9_-]+/g, "[숨김]")
    .replace(/AIza[A-Za-z0-9_-]+/g, "[숨김]")
    .slice(0, 300);
}

function isRateLimitError(message: string): boolean {
  return /429|rate.?limit|quota|resource_exhausted|too many requests|사용 한도/i.test(
    message,
  );
}

/** 화면과 DB에 남길 오류 문구입니다. 429는 자동 재시도 없이 한도 안내만 합니다. */
export function formatAiError(provider: AiProvider, error: unknown): string {
  const raw = safeErrorMessage(error);
  if (isRateLimitError(raw)) {
    return `${providerDisplayName(provider)} 사용 한도를 넘었습니다. 한도를 확인한 뒤 다시 시도해 주세요.`;
  }
  if (raw.trim().length === 0) {
    return `${providerDisplayName(provider)} 호출에 실패했습니다.`;
  }
  return raw;
}

function abortedResult(provider: AiProvider): AiCallResult {
  return {
    provider,
    ok: false,
    model: AI_MODELS[provider],
    text: "",
    inputTokens: null,
    outputTokens: null,
    error: "사용자가 중지했습니다.",
    cancelled: true,
  };
}

function readEnvKey(name: string): string | null {
  const value = process.env[name];
  if (!value || value.trim().length === 0) return null;
  return value.trim();
}

function missingKeyResult(provider: AiProvider): AiCallResult {
  return {
    provider,
    ok: false,
    model: AI_MODELS[provider],
    text: "",
    inputTokens: null,
    outputTokens: null,
    error: `${AI_ENV_KEYS[provider]} 키가 없습니다. .env.local에 넣어 주세요.`,
  };
}

async function callGemini(
  systemPrompt: string,
  userPrompt: string,
  images: AiImageAttachment[] = [],
  options: AiCallOptions = {},
): Promise<AiCallResult> {
  const apiKey = readEnvKey(AI_ENV_KEYS.gemini);
  if (!apiKey) return missingKeyResult("gemini");
  if (options.signal?.aborted) return abortedResult("gemini");

  try {
    const ai = new GoogleGenAI({ apiKey });
    // 글과 스크린샷을 함께 보냅니다. 이미지가 없으면 글만 보냅니다.
    const contents =
      images.length === 0
        ? userPrompt
        : [
            {
              role: "user",
              parts: [
                { text: userPrompt },
                ...images.map((image) => ({
                  inlineData: {
                    mimeType: image.mimeType,
                    data: image.dataBase64,
                  },
                })),
              ],
            },
          ];
    const maxTokens = options.maxOutputTokens ?? DISCUSSION_MAX_OUTPUT_TOKENS;
    const response = await ai.models.generateContent({
      model: AI_MODELS.gemini,
      contents,
      config: {
        systemInstruction: systemPrompt,
        maxOutputTokens: maxTokens,
      },
    });

    const text = (response.text ?? "").trim();
  const finish =
    response.candidates?.[0]?.finishReason ??
    (response as { finishReason?: string }).finishReason ??
    "";
    const truncated =
      String(finish).toUpperCase() === "MAX_TOKENS" ||
      String(finish).toUpperCase() === "LENGTH";
    if (!text) {
      return {
        provider: "gemini",
        ok: false,
        model: AI_MODELS.gemini,
        text: "",
        inputTokens: response.usageMetadata?.promptTokenCount ?? null,
        outputTokens: response.usageMetadata?.candidatesTokenCount ?? null,
        error: "Gemini가 빈 답을 돌려줬습니다.",
        truncated,
      };
    }

    return {
      provider: "gemini",
      ok: true,
      model: AI_MODELS.gemini,
      text,
      inputTokens: response.usageMetadata?.promptTokenCount ?? null,
      outputTokens: response.usageMetadata?.candidatesTokenCount ?? null,
      truncated,
    };
  } catch (error) {
    if (options.signal?.aborted) return abortedResult("gemini");
    return {
      provider: "gemini",
      ok: false,
      model: AI_MODELS.gemini,
      text: "",
      inputTokens: null,
      outputTokens: null,
      error: formatAiError("gemini", error),
    };
  }
}

async function callChatgpt(
  systemPrompt: string,
  userPrompt: string,
  images: AiImageAttachment[] = [],
  options: AiCallOptions = {},
): Promise<AiCallResult> {
  const apiKey = readEnvKey(AI_ENV_KEYS.chatgpt);
  if (!apiKey) return missingKeyResult("chatgpt");
  if (options.signal?.aborted) return abortedResult("chatgpt");

  try {
    const client = new OpenAI({ apiKey });
    const input =
      images.length === 0
        ? userPrompt
        : [
            {
              role: "user" as const,
              content: [
                { type: "input_text" as const, text: userPrompt },
                ...images.map((image) => ({
                  type: "input_image" as const,
                  image_url: `data:${image.mimeType};base64,${image.dataBase64}`,
                  detail: "auto" as const,
                })),
              ],
            },
          ];
    const maxTokens = options.maxOutputTokens ?? DISCUSSION_MAX_OUTPUT_TOKENS;
    const response = await client.responses.create(
      {
        model: AI_MODELS.chatgpt,
        instructions: systemPrompt,
        input,
        max_output_tokens: maxTokens,
      },
      { signal: options.signal },
    );

    const text = (response.output_text ?? "").trim();
    const truncated = response.status === "incomplete";
    if (!text) {
      return {
        provider: "chatgpt",
        ok: false,
        model: AI_MODELS.chatgpt,
        text: "",
        inputTokens: response.usage?.input_tokens ?? null,
        outputTokens: response.usage?.output_tokens ?? null,
        error: "ChatGPT가 빈 답을 돌려줬습니다.",
        truncated,
      };
    }

    return {
      provider: "chatgpt",
      ok: true,
      model: AI_MODELS.chatgpt,
      text,
      inputTokens: response.usage?.input_tokens ?? null,
      outputTokens: response.usage?.output_tokens ?? null,
      truncated,
    };
  } catch (error) {
    if (options.signal?.aborted) return abortedResult("chatgpt");
    return {
      provider: "chatgpt",
      ok: false,
      model: AI_MODELS.chatgpt,
      text: "",
      inputTokens: null,
      outputTokens: null,
      error: formatAiError("chatgpt", error),
    };
  }
}

async function callClaude(
  systemPrompt: string,
  userPrompt: string,
  images: AiImageAttachment[] = [],
  options: AiCallOptions = {},
): Promise<AiCallResult> {
  const apiKey = readEnvKey(AI_ENV_KEYS.claude);
  if (!apiKey) return missingKeyResult("claude");
  if (options.signal?.aborted) return abortedResult("claude");

  try {
    const client = new Anthropic({ apiKey });
    const content =
      images.length === 0
        ? userPrompt
        : [
            { type: "text" as const, text: userPrompt },
            ...images.map((image) => ({
              type: "image" as const,
              source: {
                type: "base64" as const,
                media_type: image.mimeType as
                  | "image/jpeg"
                  | "image/png"
                  | "image/gif"
                  | "image/webp",
                data: image.dataBase64,
              },
            })),
          ];
    const maxTokens = options.maxOutputTokens ?? DISCUSSION_MAX_OUTPUT_TOKENS;
    const response = await client.messages.create(
      {
        model: AI_MODELS.claude,
        max_tokens: maxTokens,
        system: systemPrompt,
        messages: [{ role: "user", content }],
      },
      { signal: options.signal },
    );

    const text = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();

    const truncated = response.stop_reason === "max_tokens";
    if (!text) {
      return {
        provider: "claude",
        ok: false,
        model: AI_MODELS.claude,
        text: "",
        inputTokens: response.usage.input_tokens ?? null,
        outputTokens: response.usage.output_tokens ?? null,
        error: "Claude가 빈 답을 돌려줬습니다.",
        truncated,
      };
    }

    return {
      provider: "claude",
      ok: true,
      model: AI_MODELS.claude,
      text,
      inputTokens: response.usage.input_tokens ?? null,
      outputTokens: response.usage.output_tokens ?? null,
      truncated,
    };
  } catch (error) {
    if (options.signal?.aborted) return abortedResult("claude");
    return {
      provider: "claude",
      ok: false,
      model: AI_MODELS.claude,
      text: "",
      inputTokens: null,
      outputTokens: null,
      error: formatAiError("claude", error),
    };
  }
}

/** 지정한 한 모델만 호출합니다. 2차 회의는 Claude만 부릅니다. */
export async function callAiProvider(
  provider: AiProvider,
  systemPrompt: string,
  userPrompt: string,
  images: AiImageAttachment[] = [],
  options: AiCallOptions = {},
): Promise<AiCallResult> {
  if (provider === "gemini") {
    return callGemini(systemPrompt, userPrompt, images, options);
  }
  if (provider === "chatgpt") {
    return callChatgpt(systemPrompt, userPrompt, images, options);
  }
  return callClaude(systemPrompt, userPrompt, images, options);
}

function appendTruncationNotice(result: AiCallResult): AiCallResult {
  if (!result.ok || !result.truncated) return result;
  return {
    ...result,
    text: `${result.text}\n\n(답변이 출력 한도에 걸려 일부만 표시됩니다.)`,
  };
}

/** 지정한 모델만 1차 회의처럼 호출합니다. 진행 콜백은 선택 사항입니다. */
export async function callProvidersRound1(input: {
  geminiSystem: string;
  chatgptSystem: string;
  claudeSystem: string;
  userPrompt: string;
  providers: AiProvider[];
  options?: AiCallOptions;
  onProviderStart?: (provider: AiProvider) => void;
  onProviderEnd?: (provider: AiProvider, result: AiCallResult) => void;
}): Promise<AiCallResult[]> {
  const opts = input.options ?? {};
  const tasks = input.providers.map(async (provider) => {
    if (opts.signal?.aborted) return abortedResult(provider);
    input.onProviderStart?.(provider);
    let result: AiCallResult;
    if (provider === "gemini") {
      result = await callGemini(input.geminiSystem, input.userPrompt, [], opts);
    } else if (provider === "chatgpt") {
      result = await callChatgpt(input.chatgptSystem, input.userPrompt, [], opts);
    } else {
      result = await callClaude(input.claudeSystem, input.userPrompt, [], opts);
    }
    result = appendTruncationNotice(result);
    input.onProviderEnd?.(provider, result);
    return result;
  });
  return Promise.all(tasks);
}

/** 1차 회의: 세 모델을 동시에 호출합니다. */
export async function callAllProvidersRound1(
  input: {
    geminiSystem: string;
    chatgptSystem: string;
    claudeSystem: string;
    userPrompt: string;
  },
  options: AiCallOptions = {},
): Promise<AiCallResult[]> {
  return callProvidersRound1({
    ...input,
    providers: ["gemini", "chatgpt", "claude"],
    options,
  });
}

/** 합동 검토: 세 모델에 글과 스크린샷을 동시에 보냅니다. */
export async function callAllProvidersReview(input: {
  geminiSystem: string;
  chatgptSystem: string;
  claudeSystem: string;
  userPrompt: string;
  images?: AiImageAttachment[];
  providers?: AiProvider[];
  options?: AiCallOptions;
  onProviderStart?: (provider: AiProvider) => void;
  onProviderEnd?: (provider: AiProvider, result: AiCallResult) => void;
}): Promise<AiCallResult[]> {
  const images = input.images ?? [];
  const providers = input.providers ?? (["gemini", "chatgpt", "claude"] as AiProvider[]);
  const opts = input.options ?? {};
  const tasks = providers.map(async (provider) => {
    if (opts.signal?.aborted) return abortedResult(provider);
    input.onProviderStart?.(provider);
    let result: AiCallResult;
    if (provider === "gemini") {
      result = await callGemini(input.geminiSystem, input.userPrompt, images, opts);
    } else if (provider === "chatgpt") {
      result = await callChatgpt(input.chatgptSystem, input.userPrompt, images, opts);
    } else {
      result = await callClaude(input.claudeSystem, input.userPrompt, images, opts);
    }
    result = appendTruncationNotice(result);
    input.onProviderEnd?.(provider, result);
    return result;
  });
  return Promise.all(tasks);
}
