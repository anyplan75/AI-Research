/**
 * AI 메시지 성공·중지 상태를 DB 컬럼 없이 content 앞에 숨겨 둡니다.
 * 예전 기록에는 이 표시가 없을 수 있습니다.
 */

export type AiMessageMeta = {
  ok: boolean;
  cancelled?: boolean;
  truncated?: boolean;
};

const META_MARK = "\u2063AI_RESULT:";

export function encodeAiMessageContent(
  meta: AiMessageMeta,
  visible: string,
): string {
  return `${META_MARK}${JSON.stringify(meta)}\u2063\n${visible}`;
}

export function parseAiMessageContent(content: string): {
  meta: AiMessageMeta | null;
  visible: string;
} {
  if (!content.startsWith(META_MARK)) {
    return { meta: null, visible: content };
  }
  const end = content.indexOf("\u2063\n");
  if (end < 0) return { meta: null, visible: content };
  try {
    const meta = JSON.parse(content.slice(META_MARK.length, end)) as AiMessageMeta;
    if (typeof meta.ok !== "boolean") {
      return { meta: null, visible: content };
    }
    return { meta, visible: content.slice(end + 2) };
  } catch {
    return { meta: null, visible: content };
  }
}

/** 저장된 AI 답이 실제 의견으로 쓸 수 있는지 봅니다. 메타가 있으면 ok·cancelled만 믿습니다. */
export function isUsableAiOpinion(content: string, meta: AiMessageMeta | null): boolean {
  if (meta) {
    return meta.ok === true && !meta.cancelled;
  }
  // 예전 기록: 실패 문구만 있는 줄은 의견으로 쓰지 않습니다.
  const text = parseAiMessageContent(content).visible.trim();
  if (!text) return false;
  if (text.includes("키가 없습니다.") && text.length < 120) return false;
  return true;
}

export function opinionStatusLabel(meta: AiMessageMeta | null): string | null {
  if (!meta) return null;
  if (meta.cancelled) return "중지됨";
  if (!meta.ok) return "실패";
  if (meta.truncated) return "출력 일부만 저장됨";
  return null;
}