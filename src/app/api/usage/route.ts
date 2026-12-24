/**
 * 이번 회의와 이번 달의 토큰 사용량·예상 비용을 돌려줍니다.
 * 단가는 pricing.ts에서만 읽고, 키 값은 다루지 않습니다.
 */

import { sumTokenUsage, type MessageRole } from "@/lib/db";
import {
  MODEL_PRICES,
  buildProviderUsage,
  type ProviderUsage,
} from "@/lib/pricing";
import type { AiProvider } from "@/lib/ai-config";

export const dynamic = "force-dynamic";

const PROVIDERS: AiProvider[] = ["gemini", "chatgpt", "claude"];

function isProvider(role: MessageRole): role is AiProvider {
  return role === "gemini" || role === "chatgpt" || role === "claude";
}

/** 한국 시간 기준 이번 달 1일 0시를 UTC ISO로 바꿉니다. */
function monthStartIsoSeoul(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return new Date(`${year}-${month}-01T00:00:00+09:00`).toISOString();
}

function toUsageList(
  rows: Array<{ role: MessageRole; input_tokens: number; output_tokens: number }>,
): ProviderUsage[] {
  const map = new Map<AiProvider, { input: number; output: number }>();
  for (const provider of PROVIDERS) {
    map.set(provider, { input: 0, output: 0 });
  }
  for (const row of rows) {
    if (!isProvider(row.role)) continue;
    map.set(row.role, {
      input: Number(row.input_tokens) || 0,
      output: Number(row.output_tokens) || 0,
    });
  }
  return PROVIDERS.map((provider) => {
    const item = map.get(provider) ?? { input: 0, output: 0 };
    return buildProviderUsage(provider, item.input, item.output);
  });
}

function totalUsd(items: ProviderUsage[]): number {
  return items.reduce((sum, item) => sum + item.estimatedUsd, 0);
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const sessionIdRaw = url.searchParams.get("sessionId");
    const sessionId = sessionIdRaw ? Number(sessionIdRaw) : undefined;

    if (
      sessionIdRaw &&
      (!Number.isInteger(sessionId) || (sessionId ?? 0) <= 0)
    ) {
      return Response.json(
        { error: "회의 번호가 올바르지 않습니다." },
        { status: 400 },
      );
    }

    const sessionUsage = toUsageList(
      typeof sessionId === "number" ? sumTokenUsage({ sessionId }) : [],
    );
    const monthUsage = toUsageList(
      sumTokenUsage({ fromIso: monthStartIsoSeoul() }),
    );

    return Response.json({
      prices: MODEL_PRICES,
      session: {
        items: sessionUsage,
        totalUsd: totalUsd(sessionUsage),
      },
      month: {
        items: monthUsage,
        totalUsd: totalUsd(monthUsage),
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "사용량을 읽지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}
