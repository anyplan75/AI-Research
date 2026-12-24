/**
 * GET 또는 POST /api/health-ai
 * .env.local의 키로 Gemini, ChatGPT, Claude 연결을 병렬로 확인합니다.
 * 키가 없으면 그 모델만 실패로 표시하고, 키 값은 응답에 넣지 않습니다.
 */

import { checkAllAiProviders } from "@/lib/ai-health";

async function handleHealthCheck() {
  const report = await checkAllAiProviders();
  return Response.json(report);
}

export async function GET() {
  return handleHealthCheck();
}

export async function POST() {
  return handleHealthCheck();
}
