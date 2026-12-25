/**
 * 회의 진행 통로입니다.
 * - preflight: AI 호출 없이 단계·자료·추정 사용량 안내
 * - round1 / retry_round1: 3사 1차 의견 (재시도는 실패·중지한 모델만)
 * - stop: 진행 중인 호출 중지
 * - user_feedback, simple_summary, round2(심층 지시문)
 */

import type { AiProvider } from "@/lib/ai-config";
import { SIMPLE_SUMMARY_MAX_OUTPUT_TOKENS } from "@/lib/ai-config";
import {
  callAiProvider,
  callProvidersRound1,
  type AiCallResult,
} from "@/lib/ai-discuss";
import { saveAiResultMessage } from "@/lib/discuss-save";
import {
  endDiscussRun,
  requestDiscussStop,
  setProviderStatus,
  tryBeginDiscussRun,
  wasDiscussStopped,
} from "@/lib/discuss-runner";
import {
  buildDiscussPreflight,
  clipWithNotice,
  compactOpinionsForPrompt,
  DISCUSSION_SUMMARY_HEADER,
  findStoredDiscussionSummary,
  latestRound1Opinion,
  MERGED_CONTEXT_CHAR_LIMIT,
  messagesAfterAgenda,
  findLatestAgendaMessageId,
  opinionTextForPrompt,
} from "@/lib/discussion-compact";
import {
  createMessage,
  getSession,
  listMessages,
  updateSession,
  type Message,
  type Session,
} from "@/lib/db";
import {
  encodeAiMessageContent,
  isUsableAiOpinion,
  parseAiMessageContent,
} from "@/lib/message-meta";
import {
  extractCheckedFilesContext,
  mergeDiscussCodeContext,
} from "@/lib/project-context";
import {
  CHATGPT_ROUND1_SYSTEM,
  CLAUDE_ROUND1_SYSTEM,
  CLAUDE_ROUND2_SYSTEM,
  CLAUDE_SIMPLE_SUMMARY_SYSTEM,
  GEMINI_ROUND1_SYSTEM,
  buildRound1UserPrompt,
  buildRound2UserPrompt,
} from "@/lib/prompts";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type DiscussAction =
  | "preflight"
  | "round1"
  | "retry_round1"
  | "stop"
  | "user_feedback"
  | "simple_summary"
  | "round2";

type DiscussBody = {
  action?: DiscussAction;
  agenda?: string;
  codeContext?: string;
  feedback?: string;
  includeProjectOverview?: boolean;
  /** preflight·round1 등 어떤 단계를 볼지 */
  preflightAction?: string;
};

const PROVIDERS: AiProvider[] = ["gemini", "chatgpt", "claude"];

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

function mapResults(results: AiCallResult[]) {
  return results.map((item) => ({
    provider: item.provider,
    ok: item.ok,
    cancelled: item.cancelled,
    model: item.model,
    error: item.error,
    truncated: item.truncated,
    input_tokens: item.inputTokens,
    output_tokens: item.outputTokens,
  }));
}

function providersNeedingRetry(messages: Message[]): AiProvider[] {
  const need: AiProvider[] = [];
  for (const provider of PROVIDERS) {
    const latest = latestRound1Opinion(messages, provider);
    if (!latest) {
      need.push(provider);
      continue;
    }
    const { meta } = parseAiMessageContent(latest.content);
    if (!isUsableAiOpinion(latest.content, meta)) {
      need.push(provider);
    }
  }
  return need;
}

function mergedContextForSession(
  session: Session,
  codeContext: string,
  includeProjectOverview: boolean,
): string {
  const merged = mergeDiscussCodeContext(session.project_id, codeContext, {
    includeProjectOverview,
  });
  return clipWithNotice(merged, MERGED_CONTEXT_CHAR_LIMIT);
}

function readAgendaAndCode(messages: Message[]): {
  agenda: string;
  codeContext: string;
} {
  const agendaId = findLatestAgendaMessageId(messages);
  const scoped = messagesAfterAgenda(messages, agendaId);
  let agenda = "";
  let codeContext = "";
  for (const item of scoped) {
    if (item.stage === "round1" && item.role === "user" && !agenda) {
      agenda = item.content;
    }
    if (item.stage === "round1" && item.role === "system" && !codeContext) {
      const { visible } = parseAiMessageContent(item.content);
      codeContext = visible;
    }
  }
  return { agenda, codeContext };
}

async function runRound1Like(
  session: Session,
  input: {
    agenda: string;
    codeContext: string;
    includeProjectOverview: boolean;
    providers: AiProvider[];
    kind: "round1" | "retry_round1";
    writeAgenda: boolean;
  },
) {
  const lock = tryBeginDiscussRun(session.id, input.kind);
  if (!lock.ok) {
    return Response.json({ error: lock.reason }, { status: 409 });
  }

  const saved: Message[] = [];
  let saveError: string | null = null;
  let results: AiCallResult[] = [];

  try {
    const mergedContext = mergedContextForSession(
      session,
      input.codeContext,
      input.includeProjectOverview,
    );

    if (input.writeAgenda) {
      try {
        createMessage({
          session_id: session.id,
          stage: "round1",
          role: "user",
          content: input.agenda.trim(),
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
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : "안건을 저장하지 못했습니다.";
        return Response.json(
          {
            error: `저장에 실패했습니다. ${msg} 화면에 적어 둔 안건은 그대로이니, 연결을 확인한 뒤 다시 시도해 주세요.`,
          },
          { status: 500 },
        );
      }
    }

    const userPrompt = buildRound1UserPrompt({
      agenda: input.agenda,
      codeContext: mergedContext,
    });

    for (const provider of input.providers) {
      setProviderStatus(session.id, provider, "queued");
    }

    results = await callProvidersRound1({
      geminiSystem: GEMINI_ROUND1_SYSTEM,
      chatgptSystem: CHATGPT_ROUND1_SYSTEM,
      claudeSystem: CLAUDE_ROUND1_SYSTEM,
      userPrompt,
      providers: input.providers,
      options: { signal: lock.signal },
    });

    for (const result of results) {
      const status = result.cancelled
        ? "stopped"
        : result.ok
          ? "done"
          : "failed";
      setProviderStatus(session.id, result.provider, status);

      if (wasDiscussStopped(session.id) && result.cancelled) {
        // 이미 중지된 호출입니다.
      }

      const outcome = saveAiResultMessage({
        session_id: session.id,
        stage: "round1",
        role: result.provider,
        result,
      });
      if (outcome.ok) {
        saved.push(outcome.message);
      } else {
        saveError = outcome.error;
        break;
      }
    }

    const updated = updateSession(session.id, { status: "discussing" });
    const stopped = wasDiscussStopped(session.id);
    const failed = results.filter((item) => !item.ok && !item.cancelled);

    return Response.json(
      sessionPayload(updated, {
        results: mapResults(results),
        saveError: saveError
          ? `일부 답은 받았지만 DB에 모두 저장하지 못했습니다. ${saveError} 받은 내용은 화면에 남아 있으니, 서버·디스크를 확인한 뒤 다시 저장해 주세요.`
          : undefined,
        stopped,
        error:
          stopped
            ? "호출을 중지했습니다. 실패하거나 중지된 AI만 재시도할 수 있습니다."
            : failed.length > 0
              ? "일부 모델 호출에 실패했습니다. 실패한 AI만 재시도할 수 있습니다."
              : undefined,
      }),
      {
        status:
          saveError || (!stopped && failed.length === results.length) ? 502 : 200,
      },
    );
  } finally {
    endDiscussRun(session.id);
  }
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
    const includeOverview = body.includeProjectOverview !== false;

    if (action === "stop") {
      const stopped = requestDiscussStop(sessionId);
      return Response.json({
        stopped,
        message: stopped
          ? "중지 요청을 보냈습니다. 진행 중인 호출이 끝나면 멈춥니다."
          : "지금 실행 중인 회의 AI 호출이 없습니다.",
      });
    }

    if (action === "preflight") {
      const merged = mergedContextForSession(
        session,
        body.codeContext ?? "",
        includeOverview,
      );
      const preflight = buildDiscussPreflight({
        action: body.preflightAction ?? "round1",
        includeProjectOverview: includeOverview,
        mergedContext: merged,
        agendaChars: (body.agenda ?? "").length,
        providers: PROVIDERS,
      });
      return Response.json({ preflight });
    }

    if (action === "round1") {
      const agenda = (body.agenda ?? "").trim();
      if (!agenda) {
        return Response.json({ error: "안건을 입력해 주세요." }, { status: 400 });
      }
      return runRound1Like(session, {
        agenda,
        codeContext: body.codeContext ?? "",
        includeProjectOverview: includeOverview,
        providers: PROVIDERS,
        kind: "round1",
        writeAgenda: true,
      });
    }

    if (action === "retry_round1") {
      const messages = listMessages(session.id);
      const { agenda, codeContext } = readAgendaAndCode(messages);
      if (!agenda) {
        return Response.json(
          { error: "안건이 없습니다. 1차 회의를 시작하거나 안건을 입력해 주세요." },
          { status: 400 },
        );
      }
      const retryProviders = providersNeedingRetry(messages);
      if (retryProviders.length === 0) {
        return Response.json(
          { error: "재시도할 AI가 없습니다. 세 모델 모두 성공했습니다." },
          { status: 400 },
        );
      }
      return runRound1Like(session, {
        agenda,
        codeContext: extractCheckedFilesContext(codeContext),
        includeProjectOverview: includeOverview,
        providers: retryProviders,
        kind: "retry_round1",
        writeAgenda: false,
      });
    }

    if (action === "user_feedback") {
      const feedback = (body.feedback ?? "").trim();
      if (!feedback) {
        return Response.json(
          { error: "방향 수정이나 추가 조건을 입력해 주세요." },
          { status: 400 },
        );
      }
      try {
        createMessage({
          session_id: session.id,
          stage: "user_feedback",
          role: "user",
          content: feedback,
        });
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : "메시지를 저장하지 못했습니다.";
        return Response.json(
          {
            error: `저장에 실패했습니다. ${msg} 입력한 글은 화면에 남아 있으니, 확인 후 다시 저장해 주세요.`,
          },
          { status: 500 },
        );
      }
      const updated = updateSession(session.id, { status: "discussing" });
      return Response.json(sessionPayload(updated));
    }

    if (action === "simple_summary") {
      const lock = tryBeginDiscussRun(session.id, "simple_summary");
      if (!lock.ok) {
        return Response.json({ error: lock.reason }, { status: 409 });
      }

      try {
        const messages = listMessages(session.id);
        const { agenda, codeContext } = readAgendaAndCode(messages);
        const gemini = latestRound1Opinion(messages, "gemini");
        const chatgpt = latestRound1Opinion(messages, "chatgpt");
        const claude = latestRound1Opinion(messages, "claude");

        if (!agenda) {
          return Response.json(
            { error: "먼저 1차 회의를 진행하거나 안건을 남겨 주세요." },
            { status: 400 },
          );
        }

        const usableCount = [gemini, chatgpt, claude].filter((item) => {
          if (!item) return false;
          const { meta } = parseAiMessageContent(item.content);
          return isUsableAiOpinion(item.content, meta);
        }).length;

        if (usableCount === 0) {
          return Response.json(
            {
              error:
                "성공한 1차 의견이 없습니다. 실패한 AI를 재시도한 뒤 간단 종합을 실행해 주세요.",
            },
            { status: 400 },
          );
        }

        const feedback =
          messages
            .filter((item) => item.stage === "user_feedback" && item.role === "user")
            .at(-1)?.content ?? "";

        const mergedContext = mergedContextForSession(
          session,
          codeContext,
          includeOverview,
        );

        const compact = compactOpinionsForPrompt({
          agenda,
          gemini: opinionTextForPrompt(gemini),
          chatgpt: opinionTextForPrompt(chatgpt),
          claude: opinionTextForPrompt(claude),
          feedback,
        });

        setProviderStatus(session.id, "claude", "running");
        const result = await callAiProvider(
          "claude",
          CLAUDE_SIMPLE_SUMMARY_SYSTEM,
          `${compact}\n\n## 참고 자료\n${mergedContext}`,
          [],
          {
            signal: lock.signal,
            maxOutputTokens: SIMPLE_SUMMARY_MAX_OUTPUT_TOKENS,
          },
        );
        setProviderStatus(
          session.id,
          "claude",
          result.cancelled ? "stopped" : result.ok ? "done" : "failed",
        );

        if (wasDiscussStopped(session.id) || result.cancelled) {
          return Response.json(
            sessionPayload(session, {
              stopped: true,
              error: "간단 종합을 중지했습니다.",
              result: mapResults([result])[0],
            }),
          );
        }

        if (!result.ok) {
          return Response.json(
            sessionPayload(session, {
              error: result.error || "간단 종합에 실패했습니다.",
              result: mapResults([result])[0],
            }),
            { status: 502 },
          );
        }

        const summaryBody = `${DISCUSSION_SUMMARY_HEADER}\n\n${result.text.trim()}`;
        try {
          createMessage({
            session_id: session.id,
            stage: "round2",
            role: "system",
            content: encodeAiMessageContent({ ok: true, truncated: result.truncated }, summaryBody),
          });
        } catch (error) {
          const msg =
            error instanceof Error ? error.message : "메시지를 저장하지 못했습니다.";
          return Response.json(
            sessionPayload(session, {
              saveError: `종합은 받았지만 저장하지 못했습니다. ${msg} 아래 종합 글을 복사해 두었다가, 다시 시도해 주세요.`,
              summaryPreview: summaryBody,
              result: mapResults([result])[0],
            }),
            { status: 500 },
          );
        }

        const updated = updateSession(session.id, { status: "discussing" });
        return Response.json(
          sessionPayload(updated, {
            result: mapResults([result])[0],
          }),
        );
      } finally {
        endDiscussRun(session.id);
      }
    }

    if (action === "round2") {
      const lock = tryBeginDiscussRun(session.id, "round2");
      if (!lock.ok) {
        return Response.json({ error: lock.reason }, { status: 409 });
      }

      try {
        const messages = listMessages(session.id);
        const { agenda, codeContext } = readAgendaAndCode(messages);
        const gemini = latestRound1Opinion(messages, "gemini");
        const chatgpt = latestRound1Opinion(messages, "chatgpt");
        const claude = latestRound1Opinion(messages, "claude");
        const feedback =
          messages
            .filter((item) => item.stage === "user_feedback" && item.role === "user")
            .at(-1)?.content ?? "";

        if (!agenda) {
          return Response.json(
            { error: "먼저 1차 회의를 진행해 주세요." },
            { status: 400 },
          );
        }

        const hasAnyRound1 = gemini || chatgpt || claude;
        if (!hasAnyRound1) {
          return Response.json(
            {
              error:
                "1차 의견이 없습니다. 1차 회의를 시작하거나 실패한 AI를 재시도해 주세요.",
            },
            { status: 400 },
          );
        }

        const usable = [gemini, chatgpt, claude].filter((item) => {
          if (!item) return false;
          const { meta } = parseAiMessageContent(item.content);
          return isUsableAiOpinion(item.content, meta);
        });
        if (usable.length === 0) {
          return Response.json(
            {
              error:
                "성공한 1차 의견이 없습니다. 실패·중지된 AI를 재시도한 뒤 지시문을 만들어 주세요.",
            },
            { status: 400 },
          );
        }

        const storedSummary = findStoredDiscussionSummary(messages);
        const mergedContext = mergedContextForSession(
          session,
          extractCheckedFilesContext(codeContext),
          includeOverview,
        );

        const compactInput = compactOpinionsForPrompt({
          agenda,
          gemini: opinionTextForPrompt(gemini),
          chatgpt: opinionTextForPrompt(chatgpt),
          claude: opinionTextForPrompt(claude),
          feedback,
          storedSummary,
        });

        const userPrompt = buildRound2UserPrompt({
          agenda,
          codeContext: mergedContext,
          geminiOpinion: opinionTextForPrompt(gemini),
          chatgptOpinion: opinionTextForPrompt(chatgpt),
          claudeOpinion: opinionTextForPrompt(claude),
          userFeedback: feedback,
        });

        const promptForClaude = storedSummary
          ? `${compactInput}\n\n## 참고 자료\n${mergedContext}`
          : userPrompt;

        setProviderStatus(session.id, "claude", "running");
        const result = await callAiProvider(
          "claude",
          CLAUDE_ROUND2_SYSTEM,
          promptForClaude,
          [],
          { signal: lock.signal },
        );
        setProviderStatus(
          session.id,
          "claude",
          result.cancelled ? "stopped" : result.ok ? "done" : "failed",
        );

        if (wasDiscussStopped(session.id) || result.cancelled) {
          return Response.json(
            sessionPayload(session, {
              stopped: true,
              error: "지시문 생성을 중지했습니다.",
              result: mapResults([result])[0],
            }),
          );
        }

        const outcome = saveAiResultMessage({
          session_id: session.id,
          stage: "round2",
          role: "claude",
          result,
        });

        if (!outcome.ok) {
          return Response.json(
            sessionPayload(session, {
              saveError: `지시문은 받았지만 저장하지 못했습니다. ${outcome.error} 아래 내용을 복사해 두었다가 다시 시도해 주세요.`,
              promptPreview: visibleFromCall(result),
              result: mapResults([result])[0],
            }),
            { status: 500 },
          );
        }

        if (!result.ok) {
          const updated = updateSession(session.id, { status: "discussing" });
          return Response.json(
            sessionPayload(updated, {
              error:
                result.error ||
                "최종 지시문을 만들지 못했습니다. Claude 키와 연결 상태를 확인해 주세요.",
              result: mapResults([result])[0],
            }),
            { status: 502 },
          );
        }

        const updated = updateSession(session.id, {
          status: "prompt_ready",
          final_prompt: result.text.trim(),
        });

        return Response.json(
          sessionPayload(updated, {
            result: mapResults([result])[0],
          }),
        );
      } finally {
        endDiscussRun(session.id);
      }
    }

    return Response.json(
      {
        error:
          "action은 preflight, round1, retry_round1, stop, user_feedback, simple_summary, round2 중 하나여야 합니다.",
      },
      { status: 400 },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "회의를 진행하지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}

function visibleFromCall(result: AiCallResult): string {
  if (result.ok && result.text.trim()) return result.text.trim();
  return result.error ?? "";
}