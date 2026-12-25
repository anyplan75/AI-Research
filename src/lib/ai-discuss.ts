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

/** 한 모델 호출의 결과. 실패해도 토큰은 비워 둘 수 있습니다. */
export type AiCallResult = {
  provider: AiProvider;
  ok: boolean;
  model: string;
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
  error?: string;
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
): Promise<AiCallResult> {
  const apiKey = readEnvKey(AI_ENV_KEYS.gemini);
  if (!apiKey) return missingKeyResult("gemini");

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
    const response = await ai.models.generateContent({
      model: AI_MODELS.gemini,
      contents,
      config: {
        systemInstruction: systemPrompt,
        maxOutputTokens: DISCUSSION_MAX_OUTPUT_TOKENS,
      },
    });

    const text = (response.text ?? "").trim();
    if (!text) {
      return {
        provider: "gemini",
        ok: false,
        model: AI_MODELS.gemini,
        text: "",
        inputTokens: response.usageMetadata?.promptTokenCount ?? null,
        outputTokens: response.usageMetadata?.candidatesTokenCount ?? null,
        error: "Gemini가 빈 답을 돌려줬습니다.",
      };
    }

    return {
      provider: "gemini",
      ok: true,
      model: AI_MODELS.gemini,
      text,
      inputTokens: response.usageMetadata?.promptTokenCount ?? null,
      outputTokens: response.usageMetadata?.candidatesTokenCount ?? null,
    };
  } catch (error) {
    return {
      provider: "gemini",
      ok: false,
      model: AI_MODELS.gemini,
      text: "",
      inputTokens: null,
      outputTokens: null,
      error: safeErrorMessage(error),
    };
  }
}

async function callChatgpt(
  systemPrompt: string,
  userPrompt: string,
  images: AiImageAttachment[] = [],
): Promise<AiCallResult> {
  const apiKey = readEnvKey(AI_ENV_KEYS.chatgpt);
  if (!apiKey) return missingKeyResult("chatgpt");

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
    const response = await client.responses.create({
      model: AI_MODELS.chatgpt,
      instructions: systemPrompt,
      input,
      max_output_tokens: DISCUSSION_MAX_OUTPUT_TOKENS,
    });

    const text = (response.output_text ?? "").trim();
    if (!text) {
      return {
        provider: "chatgpt",
        ok: false,
        model: AI_MODELS.chatgpt,
        text: "",
        inputTokens: response.usage?.input_tokens ?? null,
        outputTokens: response.usage?.output_tokens ?? null,
        error: "ChatGPT가 빈 답을 돌려줬습니다.",
      };
    }

    return {
      provider: "chatgpt",
      ok: true,
      model: AI_MODELS.chatgpt,
      text,
      inputTokens: response.usage?.input_tokens ?? null,
      outputTokens: response.usage?.output_tokens ?? null,
    };
  } catch (error) {
    return {
      provider: "chatgpt",
      ok: false,
      model: AI_MODELS.chatgpt,
      text: "",
      inputTokens: null,
      outputTokens: null,
      error: safeErrorMessage(error),
    };
  }
}

async function callClaude(
  systemPrompt: string,
  userPrompt: string,
  images: AiImageAttachment[] = [],
): Promise<AiCallResult> {
  const apiKey = readEnvKey(AI_ENV_KEYS.claude);
  if (!apiKey) return missingKeyResult("claude");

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
    const response = await client.messages.create({
      model: AI_MODELS.claude,
      max_tokens: DISCUSSION_MAX_OUTPUT_TOKENS,
      system: systemPrompt,
      messages: [{ role: "user", content }],
    });

    const text = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();

    if (!text) {
      return {
        provider: "claude",
        ok: false,
        model: AI_MODELS.claude,
        text: "",
        inputTokens: response.usage.input_tokens ?? null,
        outputTokens: response.usage.output_tokens ?? null,
        error: "Claude가 빈 답을 돌려줬습니다.",
      };
    }

    return {
      provider: "claude",
      ok: true,
      model: AI_MODELS.claude,
      text,
      inputTokens: response.usage.input_tokens ?? null,
      outputTokens: response.usage.output_tokens ?? null,
    };
  } catch (error) {
    return {
      provider: "claude",
      ok: false,
      model: AI_MODELS.claude,
      text: "",
      inputTokens: null,
      outputTokens: null,
      error: safeErrorMessage(error),
    };
  }
}

/** 지정한 한 모델만 호출합니다. 2차 회의는 Claude만 부릅니다. */
export async function callAiProvider(
  provider: AiProvider,
  systemPrompt: string,
  userPrompt: string,
  images: AiImageAttachment[] = [],
): Promise<AiCallResult> {
  if (provider === "gemini") return callGemini(systemPrompt, userPrompt, images);
  if (provider === "chatgpt") return callChatgpt(systemPrompt, userPrompt, images);
  return callClaude(systemPrompt, userPrompt, images);
}

/** 1차 회의: 세 모델을 동시에 호출합니다. */
export async function callAllProvidersRound1(input: {
  geminiSystem: string;
  chatgptSystem: string;
  claudeSystem: string;
  userPrompt: string;
}): Promise<AiCallResult[]> {
  return Promise.all([
    callGemini(input.geminiSystem, input.userPrompt),
    callChatgpt(input.chatgptSystem, input.userPrompt),
    callClaude(input.claudeSystem, input.userPrompt),
  ]);
}

/** 합동 검토: 세 모델에 글과 스크린샷을 동시에 보냅니다. */
export async function callAllProvidersReview(input: {
  geminiSystem: string;
  chatgptSystem: string;
  claudeSystem: string;
  userPrompt: string;
  images?: AiImageAttachment[];
}): Promise<AiCallResult[]> {
  const images = input.images ?? [];
  return Promise.all([
    callGemini(input.geminiSystem, input.userPrompt, images),
    callChatgpt(input.chatgptSystem, input.userPrompt, images),
    callClaude(input.claudeSystem, input.userPrompt, images),
  ]);
}
