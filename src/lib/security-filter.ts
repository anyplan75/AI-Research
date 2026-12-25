/**
 * 파일 트리와 AI 전송 전에 비밀·큰 파일·바이너리를 걸러 냅니다.
 * 이 파일은 서버에서만 사용합니다.
 */

import path from "node:path";

/** AI에게 보낼 수 있는 텍스트 파일의 최대 크기 (100KB) */
export const AI_FILE_MAX_BYTES = 100 * 1024;

/** 트리에서 아예 들어가지 않는 폴더 이름 */
const BLOCKED_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  "dist",
  ".next",
  ".mirror-repos",
  "data",
  ".derivedData",
  "build",
]);

export type FileFilterResult = {
  blocked: boolean;
  reason: string | null;
};

/** 경로의 각 칸을 보고 비밀 파일·폴더인지 판단합니다. */
export function inspectRelativePath(relativePath: string): FileFilterResult {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("..")) {
    return { blocked: true, reason: "잘못된 경로" };
  }

  const parts = normalized.split("/").filter(Boolean);
  for (const part of parts) {
    if (BLOCKED_DIR_NAMES.has(part)) {
      return { blocked: true, reason: "차단된 폴더" };
    }
  }

  const base = parts[parts.length - 1] ?? "";
  const lower = base.toLowerCase();

  if (lower.startsWith(".env")) {
    return { blocked: true, reason: "비밀 설정 파일" };
  }
  if (
    lower.endsWith(".pem") ||
    lower.endsWith(".key") ||
    lower.endsWith(".p12")
  ) {
    return { blocked: true, reason: "인증서·키 파일" };
  }
  if (lower.includes("secret") || lower.includes("credential")) {
    return { blocked: true, reason: "비밀 이름 파일" };
  }
  if (lower.startsWith("id_rsa")) {
    return { blocked: true, reason: "SSH 키 파일" };
  }

  return { blocked: false, reason: null };
}

/** 폴더 안으로 들어가도 되는지 봅니다. 차단 폴더는 건너뜁니다. */
export function isBlockedDirectoryName(name: string): boolean {
  return BLOCKED_DIR_NAMES.has(name);
}

/** 파일 앞부분을 보고 바이너리인지 대충 판단합니다. */
export function looksBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8000));
  if (sample.includes(0)) return true;

  let odd = 0;
  for (const byte of sample) {
    // 탭·줄바꿈·일반 글자가 아니면 이상한 바이트로 셉니다.
    if (byte < 9 || (byte > 13 && byte < 32)) odd += 1;
  }
  return sample.length > 0 && odd / sample.length > 0.3;
}

/** AI에게 보내도 되는 텍스트인지 확인합니다. */
export function canSendToAi(input: {
  relativePath: string;
  size: number;
  content: Buffer;
}): FileFilterResult {
  const pathCheck = inspectRelativePath(input.relativePath);
  if (pathCheck.blocked) return pathCheck;

  if (input.size > AI_FILE_MAX_BYTES) {
    return { blocked: true, reason: "100KB 초과" };
  }
  if (looksBinary(input.content)) {
    return { blocked: true, reason: "바이너리 파일" };
  }
  return { blocked: false, reason: null };
}

/** 문서 안에 들어 있는 토큰·키처럼 보이는 글자를 가립니다. */
export function maskSecretsInText(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[숨김]")
    .replace(/AIza[A-Za-z0-9_-]{8,}/g, "[숨김]")
    .replace(/ghp_[A-Za-z0-9]{20,}/g, "[숨김]")
    .replace(/gho_[A-Za-z0-9]{20,}/g, "[숨김]")
    .replace(
      /(api[_-]?key\s*[=:]\s*)(["']?)[A-Za-z0-9_\-]{16,}\2/gi,
      "$1[숨김]",
    )
    .replace(
      /(password\s*[=:]\s*)(["']?)[^\s"']{4,}\2/gi,
      "$1[숨김]",
    );
}

/** 파일 내용을 AI에 보내기 전에 비밀 패턴을 치환합니다. */
export function sanitizeTextForAi(text: string): string {
  return maskSecretsInText(text);
}

/** 저장소 루트 밖으로 나가지 않는 실제 경로를 만듭니다. */
export function resolveInsideRoot(rootDir: string, relativePath: string): string {
  const root = path.resolve(rootDir);
  const target = path.resolve(root, relativePath);
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (target !== root && !target.startsWith(prefix)) {
    throw new Error("저장소 밖의 경로는 열 수 없습니다.");
  }
  return target;
}
