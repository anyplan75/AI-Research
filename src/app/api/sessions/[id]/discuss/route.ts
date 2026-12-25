/**
 * 회의 진행 통로입니다.
 * - round1: 안건과 코드 컨텍스트로 3모델을 동시에 부릅니다.
 * - user_feedback: 사용자가 방향 수정·추가 조건을 넣습니다.
 * - round2: Claude가 최종 그록빌드 실행 지시문 1개를 만듭니다.
 * 모델 이름은 ai-config.ts만 사용하고, 키 값은 응답에 넣지 않습니다.
 */

import { callAllProvidersRound1 } from "@/lib/ai-discuss";
import { finalizeSessionPrompt } from "@/lib/finalize-prompt";
import {
  createMessage,
  getSession,
  listMessages,
  updateSession,
  type Message,
  type Session,
} from "@/lib/db";
import {
  CHATGPT_ROUND1_SYSTEM,
  CLAUDE_ROUND1_SYSTEM,
  GEMINI_ROUND1_SYSTEM,
  buildRound1UserPrompt,
} from "@/lib/prompts";
import { mergeDiscussCodeContext } from "@/lib/project-context";

export const dynamic = "force-dynamic";
// 세 모델을 기다리므로 기본보다 길게 기다립니다.
export const maxDuration = 120;

type DiscussAction = "round1" | "user_feedback" | "round2";

type DiscussBody = {
  action?: DiscussAction;
  agenda?: string;
  codeContext?: string;
  feedback?: string;
};

function parseSessionId(id: string): number | null {
  const sessionId = Number(id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) return null;
  return sessionId;
}

function sessionPayload(session: Session, extra?: Record<string, unknown>) {
  return {
    session,
    messages: listMessages(session.id),
    ...extra,
  };
}

/** 모델이 실패하면 안내 문구를 메시지 내용으로 남깁니다. */
function resultContent(ok: boolean, text: string, error?: string): string {
  if (ok && text.trim()) return text.trim();
  return error?.trim() || "모델 호출에 실패했습니다.";
}

async function handleRound1(
  session: Session,
  agenda: string,
  codeContext: string,
) {
  if (!agenda.trim()) {
    return Response.json({ error: "안건을 입력해 주세요." }, { status: 400 });
  }

  // 파일을 체크하지 않아도 프로젝트 구조와 핵심 문서를 넣습니다.
  const mergedContext = mergeDiscussCodeContext(session.project_id, codeContext);

  // 안건과 코드 컨텍스트를 먼저 남겨, 나중에 화면에서 다시 볼 수 있게 합니다.
  createMessage({
    session_id: session.id,
    stage: "round1",
    role: "user",
    content: agenda.trim(),
  });
  createMessage({
    session_id: session.id,
    stage: "round1",
    role: "system",
    content:
      mergedContext.trim().length > 0
        ? mergedContext.trim()
        : "(이번 회의에서는 코드 컨텍스트가 비어 있습니다.)",
  });

  const userPrompt = buildRound1UserPrompt({ agenda, codeContext: mergedContext });
  const results = await callAllProvidersRound1({
    geminiSystem: GEMINI_ROUND1_SYSTEM,
    chatgptSystem: CHATGPT_ROUND1_SYSTEM,
    claudeSystem: CLAUDE_ROUND1_SYSTEM,
    userPrompt,
  });

  const saved: Message[] = [];
  for (const result of results) {
    saved.push(
      createMessage({
        session_id: session.id,
        stage: "round1",
        role: result.provider,
        content: resultContent(result.ok, result.text, result.error),
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
      }),
    );
  }

  const updated = updateSession(session.id, { status: "discussing" });
  const failed = results.filter((item) => !item.ok);

  return Response.json(
    sessionPayload(updated, {
      results: results.map((item) => ({
        provider: item.provider,
        ok: item.ok,
        model: item.model,
        error: item.error,
        input_tokens: item.inputTokens,
        output_tokens: item.outputTokens,
      })),
      error:
        failed.length > 0
          ? "일부 또는 모든 모델 호출에 실패했습니다. 키와 연결 상태를 확인해 주세요."
          : undefined,
    }),
    { status: failed.length === results.length ? 502 : 200 },
  );
}

async function handleUserFeedback(session: Session, feedback: string) {
  if (!feedback.trim()) {
    return Response.json(
      { error: "방향 수정이나 추가 조건을 입력해 주세요." },
      { status: 400 },
    );
  }

  createMessage({
    session_id: session.id,
    stage: "user_feedback",
    role: "user",
    content: feedback.trim(),
  });

  const updated = updateSession(session.id, { status: "discussing" });
  return Response.json(sessionPayload(updated));
}

async function handleRound2(session: Session) {
  return finalizeSessionPrompt(session);
}

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/sessions/[id]/discuss">,
) {
  try {
    const { id } = await ctx.params;
    const sessionId = parseSessionId(id);
    if (!sessionId) {
      return Response.json(
        { error: "회의 번호가 올바르지 않습니다." },
        { status: 400 },
      );
    }

    const session = getSession(sessionId);
    if (!session) {
      return Response.json({ error: "회의를 찾을 수 없습니다." }, { status: 404 });
    }

    const body = (await request.json()) as DiscussBody;
    const action = body.action;

    if (action === "round1") {
      return handleRound1(session, body.agenda ?? "", body.codeContext ?? "");
    }
    if (action === "user_feedback") {
      return handleUserFeedback(session, body.feedback ?? "");
    }
    if (action === "round2") {
      return handleRound2(session);
    }

    return Response.json(
      {
        error:
          "action은 round1, user_feedback, round2 중 하나여야 합니다.",
      },
      { status: 400 },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "회의를 진행하지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}
