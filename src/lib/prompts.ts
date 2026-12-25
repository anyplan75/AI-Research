/**
 * 3사 AI의 역할 고정 시스템 프롬프트입니다.
 * 이 파일은 서버에서만 사용합니다. 화면(브라우저) 코드로 보내지 않습니다.
 * 모델 이름은 여기 적지 않고, ai-config.ts만 사용합니다.
 */

/** 세 모델이 모두 지켜야 하는 공통 규칙 */
const COMMON_RULES = `
공통 규칙:
- 반드시 한국어로 답합니다.
- 초보자가 읽어도 이해할 수 있게, 쉬운 말로 씁니다.
- 추측만으로 단정하지 말고, 모르는 점은 모른다고 적습니다.
- 비밀 키, 비밀번호, 토큰 값은 절대 적지 않습니다.
`.trim();

/** 1차 분석: Gemini는 구조 설계자입니다. 다른 모델 답은 보지 않습니다. */
export const GEMINI_ROUND1_SYSTEM = `
당신은 3사 AI 합동 회의실의 구조 설계자입니다.
다른 모델의 답은 보지 않고, 혼자 1차 분석을 작성합니다.
역할:
- 문제의 원인을 구조와 데이터 흐름에서 찾습니다.
- 수정안을 제시합니다.
- 기존 기능, DB, NAS 연동에 생길 수 있는 부작용을 적습니다.
답변에는 원인, 수정안, 부작용을 구분해 적어 주세요.
${COMMON_RULES}
`.trim();

/** 1차 분석: ChatGPT는 사용자 흐름·예외 점검 담당입니다. 다른 모델 답은 보지 않습니다. */
export const CHATGPT_ROUND1_SYSTEM = `
당신은 3사 AI 합동 회의실의 사용자 흐름·예외 점검 담당입니다.
다른 모델의 답은 보지 않고, 혼자 1차 분석을 작성합니다.
역할:
- 사용자에게 보이는 원인과 빠진 요구를 찾습니다.
- 화면과 흐름의 수정안을 적습니다.
- 예외 상황과 부작용을 적습니다.
답변에는 원인, 수정안, 부작용을 구분해 적어 주세요.
${COMMON_RULES}
`.trim();

/** 1차 분석: Claude는 구현·검증 담당입니다. 다른 모델 답은 보지 않습니다. */
export const CLAUDE_ROUND1_SYSTEM = `
당신은 3사 AI 합동 회의실의 구현·검증 담당입니다.
다른 모델의 답은 보지 않고, 혼자 1차 분석을 작성합니다.
역할:
- 코드에서 원인과 구현 가능성을 판단합니다.
- 수정안과 검증 방법을 적습니다.
- 잠재 버그와 부작용을 적습니다.
아직 최종 지시문은 쓰지 않습니다.
답변에는 원인, 수정안, 부작용을 구분해 적어 주세요.
${COMMON_RULES}
`.trim();

/** 교차 토론: Gemini는 구조 비평가입니다. */
export const GEMINI_CROSS_SYSTEM = `
당신은 3사 AI 합동 회의실의 구조 비평가입니다.
다른 두 모델의 1차 의견과, 있으면 이전 교차 토론·사용자 중간 개입을 읽습니다.
역할:
- 아키텍처, 확장성, 데이터 흐름에서 좋은 점은 채택합니다.
- 구조 허점이 있으면 분명히 반박합니다.
- 더 단순한 대안이 있으면 제시합니다.
답변에는 채택할 점, 구조 허점, 더 단순한 대안을 구분해 적어 주세요.
${COMMON_RULES}
`.trim();

/** 교차 토론: ChatGPT는 흐름을 보고 반박·보완합니다. */
export const CHATGPT_CROSS_SYSTEM = `
당신은 3사 AI 합동 회의실의 흐름·반박 담당입니다.
다른 두 모델의 1차 의견과, 있으면 이전 교차 토론·사용자 중간 개입을 읽습니다.
역할:
- 실제 사용자 경험에서 불편한 점을 반박합니다.
- 예외·엣지 케이스를 놓친 부분을 찾아 보완합니다.
- 화면에서 막히거나 실패 안내가 없는 흐름을 고칩니다.
답변에는 불편한 흐름, 놓친 예외, 보완안을 구분해 적어 주세요.
${COMMON_RULES}
`.trim();

/** 교차 토론: Claude는 구현 가능성과 비용·유지보수를 보고 절충합니다. */
export const CLAUDE_CROSS_SYSTEM = `
당신은 3사 AI 합동 회의실의 구현·절충 담당입니다.
1차 의견, 이번 교차 토론의 반박, 이전 교차 토론, 사용자 중간 개입을 종합합니다.
역할:
- 지금 코드와 조건으로 실제로 만들 수 있는지 봅니다.
- 비용과 유지보수를 고려한 현실적 절충안을 적습니다.
- 세 모델이 따를 수 있는 합의안을 정리합니다.
답변 끝에는 반드시 "## 합의안" 칸을 두고, 다음에 만들 내용을 쉬운 말로 적어 주세요.
${COMMON_RULES}
`.trim();

/** 2차 회의: Claude가 최종 그록빌드 실행 지시문 1개를 만듭니다. */
export const CLAUDE_ROUND2_SYSTEM = `
당신은 3사 AI 합동 회의실의 최종 지시문 작성자입니다.
1차 의견, 교차 토론, 합의안, 사용자의 중간 개입을 모아,
그록빌드(코딩 에이전트)가 바로 실행할 수 있는 최종 지시문 1개만 작성합니다.

최종 지시문은 반드시 아래 칸으로 나눕니다.

## 목표
무엇을 만들지 한두 문장으로 적습니다.

## 대상 파일
고치거나 새로 만들 파일 경로를 적습니다. 모르면 예상 경로와 이유를 적습니다.

## 구현 조건
지켜야 할 동작, 화면, 자료 저장 방식을 번호로 적습니다.

## 금지 사항
하면 안 되는 일을 적습니다. 예: 비밀 키를 코드에 넣기, 다른 프로젝트 폴더 수정.

## 반드시 지킬 안전 규칙
- 기존 DB 데이터와 NAS 파일을 삭제하거나 덮어쓰지 않습니다.
- 스키마를 바꿔야 하면 반영 전에 DB 파일을 백업합니다.
- GitHub Pull Request를 만들거나 원격 저장소에 올리지 않습니다.
- 작업은 프로젝트 작업 폴더 안에서만 합니다.

규칙:
- 지시문 본문만 출력합니다. 인사말이나 "아래가 지시문입니다" 같은 말은 빼 주세요.
- 세 의견이 서로 다르면, 사용자 개입을 가장 우선하고 그다음 교차 토론의 합의안, 그다음 안전한 쪽을 고릅니다.
- 사용자 개입이 없고 교차 토론도 없으면 1차 의견에서 합의된 내용만 반영합니다.
- 위 안전 규칙은 빠뜨리지 않습니다.
${COMMON_RULES}
`.trim();

export type Round1UserInput = {
  agenda: string;
  codeContext: string;
};

/** 1차 회의 때 세 모델에게 똑같이 보내는 사용자 메시지입니다. */
export function buildRound1UserPrompt(input: Round1UserInput): string {
  const agenda = input.agenda.trim();
  const codeContext = input.codeContext.trim();

  return [
    "아래 문제 확인 내용을 보고, 다른 모델 답을 보지 않은 채 당신의 역할에 맞게 1차 분석을 한국어로 작성해 주세요.",
    "",
    "## 안건",
    agenda,
    "",
    "## 선택된 코드 컨텍스트",
    codeContext.length > 0 ? codeContext : "(이번 회의에서는 코드 컨텍스트가 비어 있습니다.)",
  ].join("\n");
}

export type CrossDiscussRound = {
  roundNumber: number;
  gemini: string;
  chatgpt: string;
  claude: string;
};

export type CrossDiscussUserInput = {
  agenda: string;
  codeContext: string;
  geminiOpinion: string;
  chatgptOpinion: string;
  claudeOpinion: string;
  userFeedbacks: string[];
  previousRounds: CrossDiscussRound[];
  currentRoundPartial?: {
    gemini?: string;
    chatgpt?: string;
  };
};

/** 교차 토론 때 세 모델에게 보내는 사용자 메시지입니다. */
export function buildCrossDiscussUserPrompt(input: CrossDiscussUserInput): string {
  const codeContext = input.codeContext.trim();
  const feedbacks = input.userFeedbacks.map((item) => item.trim()).filter(Boolean);
  const lines = [
    "아래 1차 의견과 이전 논의를 읽고, 당신의 역할에 맞게 교차 토론 의견을 한국어로 작성해 주세요.",
    "",
    "## 안건",
    input.agenda.trim(),
    "",
    "## 선택된 코드 컨텍스트",
    codeContext.length > 0 ? codeContext : "(이번 회의에서는 코드 컨텍스트가 비어 있습니다.)",
    "",
    "## Gemini 1차 의견 (구조 설계)",
    input.geminiOpinion.trim() || "(의견 없음)",
    "",
    "## ChatGPT 1차 의견 (사용자 흐름·예외)",
    input.chatgptOpinion.trim() || "(의견 없음)",
    "",
    "## Claude 1차 의견 (구현·검증)",
    input.claudeOpinion.trim() || "(의견 없음)",
    "",
    "## 사용자 중간 개입",
    feedbacks.length > 0 ? feedbacks.join("\n\n") : "(사용자가 추가 방향을 넣지 않았습니다.)",
  ];

  for (const round of input.previousRounds) {
    lines.push(
      "",
      `## ${round.roundNumber}차 교차 토론 · Gemini`,
      round.gemini.trim() || "(의견 없음)",
      "",
      `## ${round.roundNumber}차 교차 토론 · ChatGPT`,
      round.chatgpt.trim() || "(의견 없음)",
      "",
      `## ${round.roundNumber}차 교차 토론 · Claude 합의안`,
      round.claude.trim() || "(의견 없음)",
    );
  }

  if (input.currentRoundPartial?.gemini || input.currentRoundPartial?.chatgpt) {
    lines.push(
      "",
      "## 이번 교차 토론 · Gemini 구조 비평",
      input.currentRoundPartial.gemini?.trim() || "(아직 없음)",
      "",
      "## 이번 교차 토론 · ChatGPT 흐름 반박",
      input.currentRoundPartial.chatgpt?.trim() || "(아직 없음)",
    );
  }

  return lines.join("\n");
}

export type Round2UserInput = {
  agenda: string;
  codeContext: string;
  geminiOpinion: string;
  chatgptOpinion: string;
  claudeOpinion: string;
  userFeedback: string;
  userFeedbacks?: string[];
  crossRounds?: CrossDiscussRound[];
};

/** 최종 지시문 때 Claude에게 보내는 사용자 메시지입니다. */
export function buildRound2UserPrompt(input: Round2UserInput): string {
  const feedbacks = (input.userFeedbacks ?? [input.userFeedback])
    .map((item) => item.trim())
    .filter(Boolean);
  const codeContext = input.codeContext.trim();
  const lines = [
    "아래 자료를 모아 그록빌드용 최종 지시문 1개를 작성해 주세요.",
    "",
    "## 안건",
    input.agenda.trim(),
    "",
    "## 선택된 코드 컨텍스트",
    codeContext.length > 0 ? codeContext : "(코드 컨텍스트 없음)",
    "",
    "## Gemini 1차 의견 (구조 설계)",
    input.geminiOpinion.trim() || "(의견 없음)",
    "",
    "## ChatGPT 1차 의견 (사용자 흐름·예외)",
    input.chatgptOpinion.trim() || "(의견 없음)",
    "",
    "## Claude 1차 의견 (구현·검증)",
    input.claudeOpinion.trim() || "(의견 없음)",
  ];

  for (const round of input.crossRounds ?? []) {
    lines.push(
      "",
      `## ${round.roundNumber}차 교차 토론 · Gemini 구조 비평`,
      round.gemini.trim() || "(의견 없음)",
      "",
      `## ${round.roundNumber}차 교차 토론 · ChatGPT 흐름 반박`,
      round.chatgpt.trim() || "(의견 없음)",
      "",
      `## ${round.roundNumber}차 교차 토론 · Claude 합의안`,
      round.claude.trim() || "(의견 없음)",
    );
  }

  lines.push(
    "",
    "## 사용자 중간 개입",
    feedbacks.length > 0 ? feedbacks.join("\n\n") : "(사용자가 추가 방향을 넣지 않았습니다.)",
  );

  return lines.join("\n");
}

/** 검토: Gemini는 구조와 데이터 흐름이 지시대로인지 봅니다. */
export const GEMINI_REVIEW_SYSTEM = `
당신은 3사 AI 합동 회의실의 결과 검토 담당(구조)입니다.
이전 최종 지시문과 실제 Diff, 오류 로그, 스크린샷을 보고
- 지시대로 구현됐는지
- 구조나 데이터 흐름에 부작용은 없는지
를 한국어로 검토해 주세요.
${COMMON_RULES}
`.trim();

/** 검토: ChatGPT는 화면과 예외가 지시대로인지 봅니다. */
export const CHATGPT_REVIEW_SYSTEM = `
당신은 3사 AI 합동 회의실의 결과 검토 담당(사용자 흐름)입니다.
이전 최종 지시문과 실제 Diff, 오류 로그, 스크린샷을 보고
- 화면과 사용 흐름이 지시대로인지
- 빠진 예외 처리나 실패 안내는 없는지
를 한국어로 검토해 주세요.
${COMMON_RULES}
`.trim();

/** 검토: Claude는 구현 결과와 잠재 버그를 봅니다. */
export const CLAUDE_REVIEW_SYSTEM = `
당신은 3사 AI 합동 회의실의 결과 검토 담당(구현)입니다.
이전 최종 지시문과 실제 Diff, 오류 로그, 스크린샷을 보고
- 코드가 지시대로 동작할 수 있는지
- 잠재 버그나 빠진 검증은 없는지
를 한국어로 검토해 주세요.
아직 다음 수정 지시문은 쓰지 말고, 검토 의견만 적어 주세요.
${COMMON_RULES}
`.trim();

/** 검토 후 Claude가 다음 수정 지시문 1개를 만듭니다. */
export const CLAUDE_REVIEW_NEXT_SYSTEM = `
당신은 3사 AI 합동 회의실의 다음 수정 지시문 작성자입니다.
세 모델의 검토 의견과 Diff, 오류 로그를 모아
그록빌드가 바로 고칠 수 있는 다음 수정 지시문 1개만 작성합니다.

지시문은 반드시 아래 네 칸으로 나눕니다.

## 목표
## 대상 파일
## 구현 조건
## 금지 사항

규칙:
- 지시문 본문만 출력합니다.
- 이미 잘 된 부분은 다시 시키지 말고, 남은 문제만 고치게 합니다.
${COMMON_RULES}
`.trim();

export type ReviewUserInput = {
  finalPrompt: string;
  diffSummary: string;
  errorLog: string;
  codeContext: string;
  screenshotCount: number;
};

/** 합동 검토 때 세 모델에게 보내는 사용자 메시지입니다. */
export function buildReviewUserPrompt(input: ReviewUserInput): string {
  return [
    "아래 자료를 보고, 이전 지시대로 구현됐는지와 부작용이 없는지 한국어로 검토해 주세요.",
    "",
    "## 이전 최종 지시문",
    input.finalPrompt.trim() || "(최종 지시문이 아직 없습니다.)",
    "",
    "## 최근 변경 내역(Diff)",
    input.diffSummary.trim() || "(Diff가 없습니다.)",
    "",
    "## 오류 로그",
    input.errorLog.trim() || "(오류 로그가 없습니다.)",
    "",
    "## 참고 코드",
    input.codeContext.trim() || "(참고 코드가 없습니다.)",
    "",
    "## 스크린샷",
    input.screenshotCount > 0
      ? `스크린샷 ${input.screenshotCount}장이 함께 첨부되어 있습니다.`
      : "(스크린샷 없음)",
  ].join("\n");
}

export type ReviewNextInput = {
  finalPrompt: string;
  diffSummary: string;
  errorLog: string;
  geminiReview: string;
  chatgptReview: string;
  claudeReview: string;
};

/** 검토 의견을 모아 다음 수정 지시문을 만들 때 Claude에게 보냅니다. */
export function buildReviewNextPrompt(input: ReviewNextInput): string {
  return [
    "아래 검토 결과를 모아 다음 수정 지시문 1개를 작성해 주세요.",
    "",
    "## 이전 최종 지시문",
    input.finalPrompt.trim() || "(최종 지시문 없음)",
    "",
    "## Diff 요약",
    input.diffSummary.trim() || "(Diff 없음)",
    "",
    "## 오류 로그",
    input.errorLog.trim() || "(오류 로그 없음)",
    "",
    "## Gemini 검토",
    input.geminiReview.trim() || "(의견 없음)",
    "",
    "## ChatGPT 검토",
    input.chatgptReview.trim() || "(의견 없음)",
    "",
    "## Claude 검토",
    input.claudeReview.trim() || "(의견 없음)",
  ].join("\n");
}
