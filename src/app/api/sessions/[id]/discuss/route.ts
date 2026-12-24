/**
 * 회의 진행 통로입니다.
 * - preflight: AI 호출 없이 단계·자료·추정 사용량 안내
 * - round1 / retry_round1: 3사 1차 의견 (재시도는 실패한 모델만)
 * - stop: 진행 중인 호출 중지
 * - user_feedback, simple_summary, round2
 */

import type { AiProvider } from "@/lib/ai-config";
import { SIMPLE_SUMMARY_MAX_OUTPUT_TOKENS } from "@/lib/ai-config";
import {
  callAiProvider,
  callProvidersRound1,
  type AiCallResult,
} from "@/lib/ai-discuss";
import {
  buildDiscussPreflight,
  compactOpinionsForPrompt,
  DISCUSSION_SUMMARY_HEADER,
  findStoredDiscussionSummary,
} from "@/lib/discussion-compact";
import {
  endDiscussRun,
  requestDiscussStop,
  setProviderStatus,
  tryBeginDiscussRun,
  wasDiscussStopped,
} from "@/lib/discuss-runner";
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
  CHATGPT_ROUND1_SYSTEM,
  CLAUDE_ROUND1_SYSTEM,
  CLAUDE_ROUND2_SYSTEM,
  CLAUDE_SIMPLE_SUMMARY_SYSTEM,
  GEMINI_ROUND1_SYSTEM,
  buildRound1UserPrompt,
  buildRound2UserPrompt,
  buildSimpleSummaryUserPrompt,
} from "@/lib/prompts";
import {
  extractCheckedFilesContext,
  mergeDiscussCodeContext,
  trimCheckedFilesContext,
} from "@/lib/project-context";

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
  includeOverview?: boolean;
  meetingMode?: "simple" | "deep";
  checkedPaths?: string[];
};

const ALL_PROVIDERS: AiProvider[] = ["gemini", "chatgpt", "claude"];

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

function resultContent(result: AiCallResult): string {
  if (result.ok && result.text.trim()) return result.text.trim();
  return result.error?.trim() || "모델 호출에 실패했습니다.";
}

/** 1차 의견이 실제 모델 답인지 봅니다. 실패 문구는 다음 AI에 넘기지 않습니다. */
function isFailedOpinion(content: string): boolean {
  return (
    content.includes("키가 없습니다") ||
    content.includes("호출에 실패") ||
    content.includes("빈 답을 돌려줬습니다") ||
    content.includes("사용자가 중지했습니다") ||
    content.includes("사용 한도를 넘었습니다")
  );
}

function mapResults(results: AiCallResult[]) {
  return results.map((item) => ({
    provider: item.provider,
    ok: item.ok,
    model: item.model,
    error: item.error,
    input_tokens: item.inputTokens,
    output_tokens: item.outputTokens,
    truncated: item.truncated ?? false,
    cancelled: item.cancelled ?? false,
  }));
}

function providersNeedingRetry(messages: Message[]): AiProvider[] {
  const needs: AiProvider[] = [];
  for (const provider of ALL_PROVIDERS) {
    const latest = findLatestMessage(messages, "round1", provider);
    if (!latest || isFailedOpinion(latest.content)) {
      needs.push(provider);
    }
  }
  return needs;
}

async function runRound1Like(input: {
  session: Session;
  agenda: string;
  codeContext: string;
  includeOverview: boolean;
  providers: AiProvider[];
  kind: "round1" | "retry_round1";
  writeUserMessages: boolean;
}) {
  if (!input.agenda.trim()) {
    return Response.json({ error: "안건을 입력해 주세요." }, { status: 400 });
  }

  const begin = tryBeginDiscussRun({
    sessionId: input.session.id,
    kind: input.kind,
    targetProviders: input.providers,
  });
  if (!begin.ok) {
    return Response.json({ error: begin.reason }, { status: 409 });
  }

  const mergedContext = mergeDiscussCodeContext(
    input.session.project_id,
    input.codeContext,
    { includeOverview: input.includeOverview },
  );

  if (input.writeUserMessages) {
    createMessage({
      session_id: input.session.id,
      stage: "round1",
      role: "user",
      content: input.agenda.trim(),
    });
    createMessage({
      session_id: input.session.id,
      stage: "round1",
      role: "system",
      content:
        mergedContext.trim().length > 0
          ? mergedContext.trim()
          : "(이번 회의에서는 코드 컨텍스트가 비어 있습니다.)",
    });
  }

  const userPrompt = buildRound1UserPrompt({ agenda: input.agenda, codeContext: mergedContext });

  try {
    const results = await callProvidersRound1({
      geminiSystem: GEMINI_ROUND1_SYSTEM,
      chatgptSystem: CHATGPT_ROUND1_SYSTEM,
      claudeSystem: CLAUDE_ROUND1_SYSTEM,
      userPrompt,
      providers: input.providers,
      options: { signal: begin.signal },
      onProviderStart: (provider) => {
        setProviderStatus(input.session.id, provider, "running");
      },
      onProviderEnd: (provider, result) => {
        setProviderStatus(
          input.session.id,
          provider,
          result.ok ? "done" : "failed",
        );
      },
    });

    const stopped = wasDiscussStopped(input.session.id);
    const saved: Message[] = [];
    for (const result of results) {
      if (result.cancelled && stopped) continue;
      saved.push(
        createMessage({
          session_id: input.session.id,
          stage: "round1",
          role: result.provider,
          content: resultContent(result),
          input_tokens: result.inputTokens,
          output_tokens: result.outputTokens,
        }),
      );
    }

    const updated = updateSession(input.session.id, { status: "discussing" });
    const failed = results.filter((item) => !item.ok && !item.cancelled);
    const allFailed =
      results.filter((item) => !item.cancelled).length > 0 &&
      results.filter((item) => !item.cancelled).every((item) => !item.ok);

    return Response.json(
      sessionPayload(updated, {
        results: mapResults(results),
        stopped,
        error: stopped
          ? "회의 호출을 중지했습니다. 성공한 답변은 그대로 남습니다."
          : failed.length > 0
            ? "일부 모델이 실패했습니다. 실패한 AI만 다시 시도할 수 있습니다."
            : undefined,
      }),
      { status: allFailed && !stopped ? 502 : 200 },
    );
  } finally {
    endDiscussRun(input.session.id);
  }
}

async function handlePreflight(
  session: Session,
  body: DiscussBody,
) {
  const agenda = body.agenda ?? "";
  const includeOverview = body.includeOverview !== false;
  const checkedPaths = Array.isArray(body.checkedPaths) ? body.checkedPaths : [];
  const mergedContext = mergeDiscussCodeContext(
    session.project_id,
    body.codeContext ?? "",
    { includeOverview },
  );
  const preflight = buildDiscussPreflight({
    agenda,
    mergedContext,
    checkedPaths,
    includeOverview,
    mode: body.meetingMode === "deep" ? "deep" : "simple",
    runReview: false,
  });

  const trim = trimCheckedFilesContext(
    extractCheckedFilesContext(body.codeContext ?? ""),
  );

  return Response.json({
    preflight,
    contextNotice: trim.truncated
      ? "체크한 파일 합계가 상한을 넘어 AI에는 앞부분만 보냅니다."
      : null,
    includeOverview,
  });
}

async function handleSimpleSummary(session: Session) {
  const messages = listMessages(session.id);
  const agenda = findLatestMessage(messages, "round1", "user")?.content ?? "";
  const codeContext =
    findLatestMessage(messages, "round1", "system")?.content ?? "";
  const gemini = findLatestMessage(messages, "round1", "gemini");
  const chatgpt = findLatestMessage(messages, "round1", "chatgpt");
  const claude = findLatestMessage(messages, "round1", "claude");
  const feedback =
    findLatestMessage(messages, "user_feedback", "user")?.content ?? "";

  if (!agenda || !gemini || !chatgpt || !claude) {
    return Response.json({ error: "먼저 1차 회의를 진행해 주세요." }, { status: 400 });
  }

  const compact = compactOpinionsForPrompt({
    agenda,
    gemini: isFailedOpinion(gemini.content) ? "" : gemini.content,
    chatgpt: isFailedOpinion(chatgpt.content) ? "" : chatgpt.content,
    claude: isFailedOpinion(claude.content) ? "" : claude.content,
    userFeedback: feedback,
  });

  if (!compact.gemini && !compact.chatgpt && !compact.claude) {
    return Response.json(
      { error: "성공한 1차 의견이 없어 종합할 수 없습니다. 실패한 AI만 재시도해 주세요." },
      { status: 400 },
    );
  }

  const begin = tryBeginDiscussRun({
    sessionId: session.id,
    kind: "simple_summary",
    targetProviders: ["claude"],
  });
  if (!begin.ok) {
    return Response.json({ error: begin.reason }, { status: 409 });
  }

  const priorSummary = findStoredDiscussionSummary(messages) ?? undefined;
  const userPrompt = buildSimpleSummaryUserPrompt({
    agenda: compact.agenda,
    codeContext: extractCheckedFilesContext(codeContext) || codeContext.slice(0, 4000),
    geminiOpinion: compact.gemini,
    chatgptOpinion: compact.chatgpt,
    claudeOpinion: compact.claude,
    userFeedback: compact.userFeedback,
    priorSummary,
    fileMentions: compact.fileMentions,
  });

  try {
    setProviderStatus(session.id, "claude", "running");
    const result = await callAiProvider(
      "claude",
      CLAUDE_SIMPLE_SUMMARY_SYSTEM,
      userPrompt,
      [],
      { maxOutputTokens: SIMPLE_SUMMARY_MAX_OUTPUT_TOKENS, signal: begin.signal },
    );
    setProviderStatus(session.id, "claude", result.ok ? "done" : "failed");

    createMessage({
      session_id: session.id,
      stage: "round2",
      role: "system",
      content: `${DISCUSSION_SUMMARY_HEADER}\n${result.ok ? result.text : resultContent(result)}`,
    });
    createMessage({
      session_id: session.id,
      stage: "round2",
      role: "claude",
      content: resultContent(result),
      input_tokens: result.inputTokens,
      output_tokens: result.outputTokens,
    });

    if (!result.ok) {
      const updated = updateSession(session.id, { status: "discussing" });
      return Response.json(
        sessionPayload(updated, {
          error: result.error || "짧은 종합에 실패했습니다.",
          result: mapResults([result])[0],
        }),
        { status: 502 },
      );
    }

    const updated = updateSession(session.id, {
      status: "prompt_ready",
      final_prompt: result.text,
    });
    return Response.json(
      sessionPayload(updated, {
        result: mapResults([result])[0],
        truncated: result.truncated ?? false,
      }),
    );
  } finally {
    endDiscussRun(session.id);
  }
}

async function handleRound2(session: Session) {
  const messages = listMessages(session.id);
  const agenda = findLatestMessage(messages, "round1", "user")?.content ?? "";
  const codeContext =
    findLatestMessage(messages, "round1", "system")?.content ?? "";
  const gemini = findLatestMessage(messages, "round1", "gemini");
  const chatgpt = findLatestMessage(messages, "round1", "chatgpt");
  const claude = findLatestMessage(messages, "round1", "claude");
  const feedback =
    findLatestMessage(messages, "user_feedback", "user")?.content ?? "";

  if (!agenda || !gemini || !chatgpt || !claude) {
    return Response.json({ error: "먼저 1차 회의를 진행해 주세요." }, { status: 400 });
  }

  const compact = compactOpinionsForPrompt({
    agenda,
    gemini: isFailedOpinion(gemini.content) ? "" : gemini.content,
    chatgpt: isFailedOpinion(chatgpt.content) ? "" : chatgpt.content,
    claude: isFailedOpinion(claude.content) ? "" : claude.content,
    userFeedback: feedback,
  });

  if (!compact.gemini || !compact.chatgpt || !compact.claude) {
    return Response.json(
      {
        error:
          "세 모델 모두 성공한 1차 의견이 있어야 심층 지시문을 만들 수 있습니다. 실패한 AI를 재시도해 주세요.",
      },
      { status: 400 },
    );
  }

  const begin = tryBeginDiscussRun({
    sessionId: session.id,
    kind: "round2",
    targetProviders: ["claude"],
  });
  if (!begin.ok) {
    return Response.json({ error: begin.reason }, { status: 409 });
  }

  const mergedContext = mergeDiscussCodeContext(
    session.project_id,
    extractCheckedFilesContext(codeContext),
  );

  const priorSummary = findStoredDiscussionSummary(messages) ?? undefined;
  const userPrompt = buildRound2UserPrompt({
    agenda: compact.agenda,
    codeContext: mergedContext,
    geminiOpinion: compact.gemini,
    chatgptOpinion: compact.chatgpt,
    claudeOpinion: compact.claude,
    userFeedback: compact.userFeedback,
    priorSummary,
    fileMentions: compact.fileMentions,
  });

  try {
    setProviderStatus(session.id, "claude", "running");
    const result = await callAiProvider(
      "claude",
      CLAUDE_ROUND2_SYSTEM,
      userPrompt,
      [],
      { signal: begin.signal },
    );
    setProviderStatus(session.id, "claude", result.ok ? "done" : "failed");

    createMessage({
      session_id: session.id,
      stage: "round2",
      role: "claude",
      content: resultContent(result),
      input_tokens: result.inputTokens,
      output_tokens: result.outputTokens,
    });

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

    createMessage({
      session_id: session.id,
      stage: "round2",
      role: "system",
      content: `${DISCUSSION_SUMMARY_HEADER}\n${result.text.slice(0, 1200)}`,
    });

    const updated = updateSession(session.id, {
      status: "prompt_ready",
      final_prompt: result.text,
    });

    return Response.json(
      sessionPayload(updated, {
        result: mapResults([result])[0],
        truncated: result.truncated ?? false,
      }),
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
      return Response.json({ error: "회의 번호가 올바르지 않습니다." }, { status: 400 });
    }

    const session = getSession(sessionId);
    if (!session) {
      return Response.json({ error: "회의를 찾을 수 없습니다." }, { status: 404 });
    }

    const body = (await request.json()) as DiscussBody;
    const action = body.action;
    const includeOverview = body.includeOverview !== false;

    if (action === "preflight") {
      return handlePreflight(session, body);
    }
    if (action === "stop") {
      const stopped = requestDiscussStop(sessionId);
      return Response.json({
        stopped,
        message: stopped
          ? "중지 요청을 보냈습니다. 진행 중인 AI 호출이 끝나면 멈춥니다."
          : "진행 중인 회의 호출이 없습니다.",
      });
    }
    if (action === "round1") {
      return runRound1Like({
        session,
        agenda: body.agenda ?? "",
        codeContext: body.codeContext ?? "",
        includeOverview,
        providers: ALL_PROVIDERS,
        kind: "round1",
        writeUserMessages: true,
      });
    }
    if (action === "retry_round1") {
      const messages = listMessages(session.id);
      const agenda = findLatestMessage(messages, "round1", "user")?.content ?? body.agenda ?? "";
      const codeContext =
        findLatestMessage(messages, "round1", "system")?.content ?? body.codeContext ?? "";
      const needs = providersNeedingRetry(messages);
      if (needs.length === 0) {
        return Response.json(
          { error: "재시도할 실패한 AI가 없습니다." },
          { status: 400 },
        );
      }
      return runRound1Like({
        session,
        agenda,
        codeContext,
        includeOverview,
        providers: needs,
        kind: "retry_round1",
        writeUserMessages: false,
      });
    }
    if (action === "user_feedback") {
      const feedback = body.feedback ?? "";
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
    if (action === "simple_summary") {
      return handleSimpleSummary(session);
    }
    if (action === "round2") {
      return handleRound2(session);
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