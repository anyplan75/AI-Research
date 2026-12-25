/**
 * Gemini, ChatGPT, Claude에 "연결 확인"을 보내 연결 상태를 점검합니다.
 * 모델 이름은 ai-config.ts에서만 가져옵니다.
 * API 키 값은 결과에도, 오류 문구에도 넣지 않습니다.
 */

import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import {
  AI_ENV_KEYS,
  AI_MODELS,
  HEALTH_CHECK_MAX_OUTPUT_TOKENS,
  HEALTH_CHECK_PROMPT,
  type AiProvider,
} from "@/lib/ai-config";

export type AiHealthResult = {
  provider: AiProvider;
  ok: boolean;
  model: string;
  durationMs: number;
  error?: string;
};

export type AiHealthReport = {
  checkedAt: string;
  results: AiHealthResult[];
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

async function checkGemini(): Promise<AiHealthResult> {
  const model = AI_MODELS.gemini;
  const started = Date.now();
  const apiKey = readEnvKey(AI_ENV_KEYS.gemini);

  if (!apiKey) {
    return {
      provider: "gemini",
      ok: false,
      model,
      durationMs: Date.now() - started,
      error: `${AI_ENV_KEYS.gemini} 키가 없습니다. .env.local에 넣어 주세요.`,
    };
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    await ai.models.generateContent({
      model,
      contents: HEALTH_CHECK_PROMPT,
      config: { maxOutputTokens: HEALTH_CHECK_MAX_OUTPUT_TOKENS },
    });
    return {
      provider: "gemini",
      ok: true,
      model,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      provider: "gemini",
      ok: false,
      model,
      durationMs: Date.now() - started,
      error: safeErrorMessage(error),
    };
  }
}

async function checkChatgpt(): Promise<AiHealthResult> {
  const model = AI_MODELS.chatgpt;
  const started = Date.now();
  const apiKey = readEnvKey(AI_ENV_KEYS.chatgpt);

  if (!apiKey) {
    return {
      provider: "chatgpt",
      ok: false,
      model,
      durationMs: Date.now() - started,
      error: `${AI_ENV_KEYS.chatgpt} 키가 없습니다. .env.local에 넣어 주세요.`,
    };
  }

  try {
    const client = new OpenAI({ apiKey });
    await client.responses.create({
      model,
      input: HEALTH_CHECK_PROMPT,
      max_output_tokens: HEALTH_CHECK_MAX_OUTPUT_TOKENS,
    });
    return {
      provider: "chatgpt",
      ok: true,
      model,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      provider: "chatgpt",
      ok: false,
      model,
      durationMs: Date.now() - started,
      error: safeErrorMessage(error),
    };
  }
}

async function checkClaude(): Promise<AiHealthResult> {
  const model = AI_MODELS.claude;
  const started = Date.now();
  const apiKey = readEnvKey(AI_ENV_KEYS.claude);

  if (!apiKey) {
    return {
      provider: "claude",
      ok: false,
      model,
      durationMs: Date.now() - started,
      error: `${AI_ENV_KEYS.claude} 키가 없습니다. .env.local에 넣어 주세요.`,
    };
  }

  try {
    const client = new Anthropic({ apiKey });
    await client.messages.create({
      model,
      max_tokens: HEALTH_CHECK_MAX_OUTPUT_TOKENS,
      messages: [{ role: "user", content: HEALTH_CHECK_PROMPT }],
    });
    return {
      provider: "claude",
      ok: true,
      model,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      provider: "claude",
      ok: false,
      model,
      durationMs: Date.now() - started,
      error: safeErrorMessage(error),
    };
  }
}

/** 세 회사에 동시에 연결 확인을 요청합니다. */
export async function checkAllAiProviders(): Promise<AiHealthReport> {
  const results = await Promise.all([
    checkGemini(),
    checkChatgpt(),
    checkClaude(),
  ]);

  return {
    checkedAt: new Date().toISOString(),
    results,
  };
}
