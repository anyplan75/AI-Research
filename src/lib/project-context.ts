/**
 * 프로젝트 폴더에서 구조와 핵심 문서를 모아 회의 컨텍스트로 만듭니다.
 * 비밀 파일은 security-filter로 빼고, 기존 프로젝트 줄은 지우지 않습니다.
 * 이 파일은 서버에서만 사용합니다.
 */

import fs from "node:fs";
import path from "node:path";
import { CHECKED_CONTEXT_TOTAL_MAX_BYTES } from "@/lib/ai-config";
import { getProject, saveProjectContext, type Project } from "@/lib/db";
import { getProjectWorkDir } from "@/lib/git-sync";
import {
  inspectRelativePath,
  isBlockedDirectoryName,
  looksBinary,
  resolveInsideRoot,
} from "@/lib/security-filter";

/** 미리보기 파일 트리의 최대 깊이입니다. 루트 바로 아래가 1입니다. */
export const PROJECT_TREE_MAX_DEPTH = 4;

/** 핵심 문서 하나를 넣을 때 최대 크기입니다. */
export const CORE_DOC_MAX_BYTES = 5 * 1024;

/** 파일 개수·용량을 셀 때 너무 많은 파일은 여기서 멈춥니다. */
const MAX_SCAN_FILES = 4000;

/** 1차·2차 회의에 붙이는 프로젝트 개요 머리말입니다. */
export const PROJECT_CONTEXT_HEADER = "===== 프로젝트 구조와 핵심 문서 =====";

/** 체크한 참고 파일 본문 앞에 붙이는 머리말입니다. */
export const CHECKED_FILES_HEADER = "===== 체크한 파일 =====";

const EMPTY_CODE_PLACEHOLDER =
  "(이번 회의에서는 코드 컨텍스트가 비어 있습니다.)";

/** 루트에서 먼저 찾는 핵심 문서 이름입니다. */
const CORE_DOC_NAMES = [
  "README.md",
  "README",
  "package.json",
  "tsconfig.json",
  "jsconfig.json",
  "next.config.ts",
  "next.config.js",
  "next.config.mjs",
  "Dockerfile",
  "docker-compose.yml",
  "AGENTS.md",
  "pyproject.toml",
  "requirements.txt",
  "Cargo.toml",
  "go.mod",
];

export type ProjectContextSnapshot = {
  ready: boolean;
  reason: string | null;
  fileCount: number;
  totalBytes: number;
  treePreview: string;
  overview: string;
  collectedAt: string | null;
};

type ScanResult = {
  fileCount: number;
  totalBytes: number;
  treeLines: string[];
};

function emptySnapshot(reason: string): ProjectContextSnapshot {
  return {
    ready: false,
    reason,
    fileCount: 0,
    totalBytes: 0,
    treePreview: "",
    overview: "",
    collectedAt: null,
  };
}

function snapshotFromProject(project: Project): ProjectContextSnapshot | null {
  if (!project.context_overview || !project.context_collected_at) return null;
  return {
    ready: true,
    reason: null,
    fileCount: project.context_file_count ?? 0,
    totalBytes: project.context_total_bytes ?? 0,
    treePreview: project.context_tree ?? "",
    overview: project.context_overview,
    collectedAt: project.context_collected_at,
  };
}

/** 바이트 수를 사람이 읽기 쉬운 용량으로 바꿉니다. */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function shouldSkipName(name: string): boolean {
  return name === ".meeting-sync.json" || name === "." || name === "..";
}

/**
 * 폴더를 돌며 파일 수·용량을 세고, 깊이 4까지의 트리를 만듭니다.
 * 차단 폴더는 이름만 남기고 안으로 들어가지 않습니다.
 */
function scanProjectTree(rootDir: string): ScanResult {
  let fileCount = 0;
  let totalBytes = 0;
  let scanned = 0;
  const treeLines: string[] = [];

  function walk(currentDir: string, depth: number): void {
    if (scanned >= MAX_SCAN_FILES) return;

    let items: fs.Dirent[] = [];
    try {
      items = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => a.name.localeCompare(b.name, "ko"));

    for (const item of items) {
      if (scanned >= MAX_SCAN_FILES) return;
      if (shouldSkipName(item.name)) continue;

      const fullPath = path.join(currentDir, item.name);
      const relative = path.relative(rootDir, fullPath).replace(/\\/g, "/");
      const itemDepth = depth + 1;

      if (item.isDirectory()) {
        if (isBlockedDirectoryName(item.name)) {
          if (itemDepth <= PROJECT_TREE_MAX_DEPTH) {
            treeLines.push(`${"  ".repeat(itemDepth - 1)}${item.name}/ (차단)`);
          }
          continue;
        }
        if (itemDepth <= PROJECT_TREE_MAX_DEPTH) {
          treeLines.push(`${"  ".repeat(itemDepth - 1)}${item.name}/`);
        }
        if (itemDepth < PROJECT_TREE_MAX_DEPTH) {
          walk(fullPath, itemDepth);
        } else {
          // 깊이 4 아래는 미리보기에 펼치지 않고, 파일 수와 용량만 이어서 셉니다.
          countDeeper(fullPath);
        }
        continue;
      }

      if (!item.isFile()) continue;
      scanned += 1;

      const filter = inspectRelativePath(relative);
      let size = 0;
      try {
        size = fs.statSync(fullPath).size;
      } catch {
        size = 0;
      }

      if (!filter.blocked) {
        fileCount += 1;
        totalBytes += size;
      }

      if (itemDepth <= PROJECT_TREE_MAX_DEPTH) {
        const mark = filter.blocked ? " (차단)" : "";
        treeLines.push(`${"  ".repeat(itemDepth - 1)}${item.name}${mark}`);
      }
    }
  }

  function countDeeper(currentDir: string): void {
    if (scanned >= MAX_SCAN_FILES) return;
    let items: fs.Dirent[] = [];
    try {
      items = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (scanned >= MAX_SCAN_FILES) return;
      if (shouldSkipName(item.name)) continue;
      const fullPath = path.join(currentDir, item.name);
      const relative = path.relative(rootDir, fullPath).replace(/\\/g, "/");
      if (item.isDirectory()) {
        if (isBlockedDirectoryName(item.name)) continue;
        countDeeper(fullPath);
        continue;
      }
      if (!item.isFile()) continue;
      scanned += 1;
      if (inspectRelativePath(relative).blocked) continue;
      fileCount += 1;
      try {
        totalBytes += fs.statSync(fullPath).size;
      } catch {
        // 크기를 못 읽으면 개수만 올립니다.
      }
    }
  }

  walk(rootDir, 0);
  return { fileCount, totalBytes, treeLines };
}

/** 핵심 문서 하나를 읽고, 5KB가 넘으면 앞부분만 남깁니다. */
function readCoreDoc(rootDir: string, relativePath: string): string | null {
  const filter = inspectRelativePath(relativePath);
  if (filter.blocked) return null;

  let fullPath: string;
  try {
    fullPath = resolveInsideRoot(rootDir, relativePath);
  } catch {
    return null;
  }
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) return null;

  const buffer = fs.readFileSync(fullPath);
  if (looksBinary(buffer)) return null;

  const truncated = buffer.length > CORE_DOC_MAX_BYTES;
  const text = buffer.subarray(0, CORE_DOC_MAX_BYTES).toString("utf8").trim();
  if (!text) return null;
  return truncated ? `${text}\n\n(앞 5KB만 포함했습니다.)` : text;
}

function collectCoreDocs(rootDir: string): string[] {
  const chunks: string[] = [];
  const seen = new Set<string>();

  for (const name of CORE_DOC_NAMES) {
    const content = readCoreDoc(rootDir, name);
    if (!content) continue;
    seen.add(name.toLowerCase());
    chunks.push(`### ${name}\n${content}`);
  }

  // README.md가 없고 README만 있으면 위에서 이미 넣습니다. 둘 다 있으면 README.md만 둡니다.
  if (seen.has("readme.md") && seen.has("readme")) {
    return chunks.filter((chunk) => !chunk.startsWith("### README\n"));
  }
  return chunks;
}

function buildOverview(input: {
  projectName: string;
  fileCount: number;
  totalBytes: number;
  treePreview: string;
  coreDocs: string[];
}): string {
  const docs =
    input.coreDocs.length > 0
      ? input.coreDocs.join("\n\n")
      : "(핵심 문서 README.md, package.json, tsconfig.json 등을 찾지 못했습니다.)";

  return [
    `프로젝트: ${input.projectName}`,
    `파일 ${input.fileCount}개, 총 용량 ${formatByteSize(input.totalBytes)}`,
    "",
    "## 프로젝트 구조 (최대 깊이 4)",
    input.treePreview || "(보여 줄 파일이 없습니다.)",
    "",
    "## 핵심 문서 요약",
    docs,
  ].join("\n");
}

/**
 * local_path(또는 미러 폴더)에서 구조와 핵심 문서를 모아 DB에 저장합니다.
 * 폴더가 아직 없으면 빈 결과를 돌려주고, 기존 프로젝트 줄은 그대로 둡니다.
 */
export function collectProjectContext(projectId: number): ProjectContextSnapshot {
  const project = getProject(projectId);
  if (!project) {
    throw new Error("프로젝트를 찾을 수 없습니다.");
  }

  let workDir: string;
  try {
    workDir = getProjectWorkDir(projectId);
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : "프로젝트 폴더를 찾지 못했습니다.";
    return snapshotFromProject(project) ?? emptySnapshot(reason);
  }

  if (!fs.existsSync(workDir) || !fs.statSync(workDir).isDirectory()) {
    return (
      snapshotFromProject(project) ??
      emptySnapshot("아직 코드를 불러오지 않았습니다. 먼저 최신 코드 불러오기를 눌러 주세요.")
    );
  }

  const scan = scanProjectTree(workDir);
  const treePreview = scan.treeLines.join("\n");
  const overview = buildOverview({
    projectName: project.name,
    fileCount: scan.fileCount,
    totalBytes: scan.totalBytes,
    treePreview,
    coreDocs: collectCoreDocs(workDir),
  });
  const collectedAt = new Date().toISOString();
  saveProjectContext(projectId, {
    overview,
    tree: treePreview,
    fileCount: scan.fileCount,
    totalBytes: scan.totalBytes,
    collectedAt,
  });

  return {
    ready: true,
    reason: null,
    fileCount: scan.fileCount,
    totalBytes: scan.totalBytes,
    treePreview,
    overview,
    collectedAt,
  };
}

/** 저장된 개요가 있으면 읽고, 없으면 바로 수집합니다. */
export function getOrCollectProjectContext(
  projectId: number,
  refresh = false,
): ProjectContextSnapshot {
  const project = getProject(projectId);
  if (!project) {
    throw new Error("프로젝트를 찾을 수 없습니다.");
  }
  if (!refresh) {
    const saved = snapshotFromProject(project);
    if (saved) return saved;
  }
  return collectProjectContext(projectId);
}

/** 예전에 저장된 코드 컨텍스트에서 체크한 파일 부분만 꺼냅니다. */
export function extractCheckedFilesContext(saved: string): string {
  const text = saved.trim();
  if (!text || text === EMPTY_CODE_PLACEHOLDER) return "";

  const checkedAt = text.indexOf(CHECKED_FILES_HEADER);
  if (checkedAt >= 0) {
    return text.slice(checkedAt + CHECKED_FILES_HEADER.length).trim();
  }
  if (text.includes(PROJECT_CONTEXT_HEADER)) return "";
  return text;
}

/**
 * 회의 때 모든 모델에게 보낼 코드 컨텍스트를 만듭니다.
 * 앞에 프로젝트 구조와 핵심 문서를 넣고, 체크한 파일 전체 내용은 그 뒤에 붙입니다.
 */
export type MergeDiscussContextOptions = {
  /** false면 프로젝트 구조·핵심 문서를 넣지 않습니다. */
  includeOverview?: boolean;
};

/**
 * 체크한 파일 본문이 전체 상한을 넘으면 뒤쪽부터 잘라 냅니다.
 * 화면과 AI에 같은 안내 문구를 붙일 때 씁니다.
 */
export function trimCheckedFilesContext(checked: string): {
  text: string;
  truncated: boolean;
} {
  const raw = checked.trim();
  if (!raw) return { text: "", truncated: false };
  const bytes = Buffer.byteLength(raw, "utf8");
  if (bytes <= CHECKED_CONTEXT_TOTAL_MAX_BYTES) {
    return { text: raw, truncated: false };
  }
  const slice = Buffer.from(raw, "utf8")
    .subarray(0, CHECKED_CONTEXT_TOTAL_MAX_BYTES)
    .toString("utf8");
  return {
    text: `${slice}\n\n(일부만 포함됨: 체크한 파일 합계가 ${formatByteSize(CHECKED_CONTEXT_TOTAL_MAX_BYTES)} 상한을 넘어 앞부분만 보냈습니다.)`,
    truncated: true,
  };
}

export function mergeDiscussCodeContext(
  projectId: number,
  checkedFilesContext: string,
  options: MergeDiscussContextOptions = {},
): string {
  const includeOverview = options.includeOverview !== false;
  let overview = "";
  if (includeOverview) {
    try {
      const snapshot = collectProjectContext(projectId);
      overview = snapshot.overview.trim();
      if (!overview && snapshot.reason) {
        overview = `(프로젝트 구조를 아직 넣지 못했습니다. ${snapshot.reason})`;
      }
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "프로젝트 구조를 읽지 못했습니다.";
      overview = `(프로젝트 구조를 아직 넣지 못했습니다. ${reason})`;
    }
  }

  const checkedRaw = extractCheckedFilesContext(checkedFilesContext);
  const checked = trimCheckedFilesContext(checkedRaw).text;
  const parts: string[] = [];
  if (overview) {
    parts.push(PROJECT_CONTEXT_HEADER, overview);
  }
  if (checked) {
    parts.push("", CHECKED_FILES_HEADER, checked);
  }
  if (!includeOverview && !checked) {
    parts.push("(자료 없이 안건만으로 회의합니다.)");
  }
  return parts.join("\n").trim();
}
