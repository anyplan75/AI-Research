/**
 * 2차 교차 토론 통로입니다.
 * 1차 의견 3개와 중간 개입을 세 모델에게 보내고,
 * 기존 1차 의견은 덮어쓰지 않고 새 메시지로 시간순 저장합니다.
 */

import { callAiProvider } from "@/lib/ai-discuss";
import {
  crossRoundsForPrompt,
  groupCrossDiscussRounds,
  listUserFeedbacks,
} from "@/lib/cross-rounds";
import {
  createMessage,
  findLatestMessage,
  getSession,
  listMessages,
  updateSession,
  type Message,
  type Session,
} from "@/lib/db";
import {
  extractCheckedFilesContext,
  mergeDiscussCodeContext,
} from "@/lib/project-context";
import {
  CHATGPT_CROSS_SYSTEM,
  CLAUDE_CROSS_SYSTEM,
  GEMINI_CROSS_SYSTEM,
  buildCrossDiscussUserPrompt,
} from "@/lib/prompts";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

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

function resultContent(ok: boolean, text: string, error?: string): string {
  if (ok && text.trim()) return text.trim();
  return error?.trim() || "모델 호출에 실패했습니다.";
}

function isFailedOpinion(content: string): boolean {
  return (
    content.includes("키가 없습니다") ||
    content.includes("호출에 실패") ||
    content.includes("빈 답을 돌려줬습니다")
  );
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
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

    const body = (await request.json().catch(() => ({}))) as {
      feedback?: string;
      extra?: boolean;
    };
    if (body.feedback?.trim()) {
      createMessage({
        session_id: session.id,
        stage: "user_feedback",
        role: "user",
        content: body.feedback.trim(),
      });
    }

    const messages = listMessages(session.id);
    const previousCount = groupCrossDiscussRounds(messages).filter(
      (round) => round.gemini && round.chatgpt && round.claude,
    ).length;
    if (previousCount >= 2) {
      return Response.json(
        {
          error:
            "교차분석은 기본 1회, 추가 1회까지만 합니다. 비용과 호출 한도를 지키기 위해서입니다.",
        },
        { status: 400 },
      );
    }
    if (previousCount >= 1) {
      const lastCross = [...messages]
        .reverse()
        .find((item) => item.stage === "cross_discuss");
      const newFeedback = messages.some(
        (item) =>
          item.stage === "user_feedback" &&
          item.role === "user" &&
          (!lastCross || item.id > lastCross.id),
      );
      if (!body.extra && !newFeedback) {
        return Response.json(
          {
            error:
              "추가 토론은 중간 의견을 넣거나 [추가 토론]을 눌렀을 때만 1회 더 합니다.",
          },
          { status: 400 },
        );
      }
    }
    const agenda = findLatestMessage(messages, "round1", "user")?.content ?? "";
    const codeContext =
      findLatestMessage(messages, "round1", "system")?.content ?? "";
    const gemini = findLatestMessage(messages, "round1", "gemini");
    const chatgpt = findLatestMessage(messages, "round1", "chatgpt");
    const claude = findLatestMessage(messages, "round1", "claude");

    if (!agenda || !gemini || !chatgpt || !claude) {
      return Response.json(
        { error: "먼저 1차 회의를 진행해 주세요." },
        { status: 400 },
      );
    }
    if (
      isFailedOpinion(gemini.content) ||
      isFailedOpinion(chatgpt.content) ||
      isFailedOpinion(claude.content)
    ) {
      return Response.json(
        {
          error:
            "1차 회의가 성공한 뒤에 교차 토론을 시작할 수 있습니다. 키와 연결 상태를 확인해 주세요.",
        },
        { status: 400 },
      );
    }

    const previousRounds = crossRoundsForPrompt(groupCrossDiscussRounds(messages));
    const mergedContext = mergeDiscussCodeContext(
      session.project_id,
      extractCheckedFilesContext(codeContext),
    );
    const sharedInput = {
      agenda,
      codeContext: mergedContext,
      geminiOpinion: gemini.content,
      chatgptOpinion: chatgpt.content,
      claudeOpinion: claude.content,
      userFeedbacks: listUserFeedbacks(listMessages(session.id)),
      previousRounds,
    };

    // Gemini와 ChatGPT가 먼저 서로의 1차 의견을 읽고 반박·보완합니다.
    const firstWavePrompt = buildCrossDiscussUserPrompt(sharedInput);
    const [geminiResult, chatgptResult] = await Promise.all([
      callAiProvider("gemini", GEMINI_CROSS_SYSTEM, firstWavePrompt),
      callAiProvider("chatgpt", CHATGPT_CROSS_SYSTEM, firstWavePrompt),
    ]);

    // Claude는 앞선 반박까지 보고 절충안과 합의안을 정리합니다.
    const claudePrompt = buildCrossDiscussUserPrompt({
      ...sharedInput,
      currentRoundPartial: {
        gemini: resultContent(geminiResult.ok, geminiResult.text, geminiResult.error),
        chatgpt: resultContent(
          chatgptResult.ok,
          chatgptResult.text,
          chatgptResult.error,
        ),
      },
    });
    const claudeResult = await callAiProvider(
      "claude",
      CLAUDE_CROSS_SYSTEM,
      claudePrompt,
    );

    const saved: Message[] = [];
    for (const result of [geminiResult, chatgptResult, claudeResult]) {
      saved.push(
        createMessage({
          session_id: session.id,
          stage: "cross_discuss",
          role: result.provider,
          content: resultContent(result.ok, result.text, result.error),
          input_tokens: result.inputTokens,
          output_tokens: result.outputTokens,
        }),
      );
    }

    const updated = updateSession(session.id, { status: "discussing" });
    const failed = [geminiResult, chatgptResult, claudeResult].filter(
      (item) => !item.ok,
    );

    return Response.json(
      sessionPayload(updated, {
        results: [geminiResult, chatgptResult, claudeResult].map((item) => ({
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
      { status: failed.length === 3 ? 502 : 200 },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "교차 토론을 진행하지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}
