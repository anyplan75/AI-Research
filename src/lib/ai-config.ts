/**
 * 3사 AI 모델 이름을 모아 둔 파일입니다.
 * 모델을 바꾸고 싶을 때는 이 파일만 고치면 됩니다.
 * 다른 파일에 모델 이름을 직접 적지 마세요.
 */

/** 연결 점검 때 각 AI에게 보낼 짧은 문장 */
export const HEALTH_CHECK_PROMPT = "연결 확인";

/** Gemini, ChatGPT, Claude가 실제로 호출할 모델 이름 */
export const AI_MODELS = {
  gemini: "gemini-4-neon",
  chatgpt: "gpt-6-luna",
  claude: "claude-sonnet-5-6",
} as const;

/** 연결 점검에 쓰는 짧은 출력 한도 (토큰을 너무 많이 쓰지 않게) */
export const HEALTH_CHECK_MAX_OUTPUT_TOKENS = 256;

/** 회의 토론·최종 지시문 작성에 쓰는 출력 한도 */
export const DISCUSSION_MAX_OUTPUT_TOKENS = 4096;

/** 1차 의견 간단 종합(간단 검토) 출력 한도 */
export const SIMPLE_SUMMARY_MAX_OUTPUT_TOKENS = 1024;

/** 체크한 참고 파일을 합칠 때 총 용량 상한 (200KB) */
export const CHECKED_FILES_TOTAL_MAX_BYTES = 200 * 1024;

/** .env.local에 넣어야 하는 비밀 키 이름. 값은 코드에 적지 않습니다. */
export const AI_ENV_KEYS = {
  gemini: "GEMINI_API_KEY",
  chatgpt: "OPENAI_API_KEY",
  claude: "ANTHROPIC_API_KEY",
} as const;

export type AiProvider = keyof typeof AI_MODELS;
