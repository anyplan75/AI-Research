/**
 * 교차 토론 메시지를 시간순 회차로 묶습니다.
 * 1차 의견은 건드리지 않고, 2차·3차 카드만 여기서 나눕니다.
 */

import type { Message } from "@/lib/db";
import type { CrossDiscussRound } from "@/lib/prompts";

export type CrossDiscussRoundView = {
  roundNumber: number;
  gemini: Message | null;
  chatgpt: Message | null;
  claude: Message | null;
};

/** 교차 토론 메시지를 나온 순서대로 2차, 3차… 회차로 묶습니다. */
export function groupCrossDiscussRounds(
  messages: Message[],
): CrossDiscussRoundView[] {
  const items = messages.filter(
    (item) =>
      item.stage === "cross_discuss" &&
      (item.role === "gemini" || item.role === "chatgpt" || item.role === "claude"),
  );

  const rounds: CrossDiscussRoundView[] = [];
  let current: CrossDiscussRoundView = {
    roundNumber: 2,
    gemini: null,
    chatgpt: null,
    claude: null,
  };

  for (const item of items) {
    const role = item.role as "gemini" | "chatgpt" | "claude";
    if (current[role]) {
      rounds.push(current);
      current = {
        roundNumber: rounds.length + 2,
        gemini: null,
        chatgpt: null,
        claude: null,
      };
    }
    current[role] = item;
    if (current.gemini && current.chatgpt && current.claude) {
      rounds.push(current);
      current = {
        roundNumber: rounds.length + 2,
        gemini: null,
        chatgpt: null,
        claude: null,
      };
    }
  }

  if (current.gemini || current.chatgpt || current.claude) {
    rounds.push(current);
  }

  return rounds;
}

/** 최종 지시문·다음 교차 토론에 넣을 글만 뽑습니다. */
export function crossRoundsForPrompt(
  rounds: CrossDiscussRoundView[],
): CrossDiscussRound[] {
  return rounds
    .filter((round) => round.gemini && round.chatgpt && round.claude)
    .map((round) => ({
      roundNumber: round.roundNumber,
      gemini: round.gemini?.content ?? "",
      chatgpt: round.chatgpt?.content ?? "",
      claude: round.claude?.content ?? "",
    }));
}

/** 저장된 사용자 중간 개입을 시간순으로 모읍니다. */
export function listUserFeedbacks(messages: Message[]): string[] {
  return messages
    .filter((item) => item.stage === "user_feedback" && item.role === "user")
    .map((item) => item.content);
}
