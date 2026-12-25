/**
 * SQLite 데이터베이스를 열고, 필요한 표(테이블)를 준비하는 파일입니다.
 * DB 파일 위치: ./data/meeting-room.db
 * 이 파일은 서버에서만 사용합니다. 화면(브라우저) 코드에서 부르면 안 됩니다.
 */

import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

/** DB 파일이 들어갈 폴더와 파일 경로 */
const DATA_DIR = path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "meeting-room.db");

/** 프로젝트 한 줄의 모양 */
export type Project = {
  id: number;
  name: string;
  repo_url: string | null;
  default_branch: string | null;
  local_path: string | null;
  created_at: string;
};

/** 회의(세션) 상태. 나중에 회의 진행 기능에서 사용합니다. */
export type SessionStatus = "discussing" | "prompt_ready" | "reviewed";

/** 메시지 단계 */
export type MessageStage = "round1" | "user_feedback" | "round2" | "review";

/** 메시지를 쓴 사람(또는 AI) */
export type MessageRole = "user" | "gemini" | "chatgpt" | "claude" | "system";

export type Session = {
  id: number;
  project_id: number;
  title: string;
  round_number: number;
  status: SessionStatus;
  final_prompt: string | null;
  created_at: string;
};

export type Message = {
  id: number;
  session_id: number;
  stage: MessageStage;
  role: MessageRole;
  content: string;
  input_tokens: number | null;
  output_tokens: number | null;
  created_at: string;
};

export type NewProjectInput = {
  name: string;
  repo_url?: string | null;
  default_branch?: string | null;
  local_path?: string | null;
};

export type NewSessionInput = {
  project_id: number;
  title: string;
};

export type NewMessageInput = {
  session_id: number;
  stage: MessageStage;
  role: MessageRole;
  content: string;
  input_tokens?: number | null;
  output_tokens?: number | null;
};

/** 서버가 켜져 있는 동안 DB 연결을 한 번만 만들어 재사용합니다. */
let dbInstance: Database.Database | null = null;

function nowIso(): string {
  return new Date().toISOString();
}

/** 빈 문자열은 저장하지 않고 null로 바꿉니다. */
function emptyToNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** 표가 없으면 새로 만듭니다. 이미 있으면 그대로 둡니다. */
function ensureSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      repo_url TEXT,
      default_branch TEXT,
      local_path TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      round_number INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK (status IN ('discussing', 'prompt_ready', 'reviewed')),
      final_prompt TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      stage TEXT NOT NULL CHECK (stage IN ('round1', 'user_feedback', 'round2', 'review')),
      role TEXT NOT NULL CHECK (role IN ('user', 'gemini', 'chatgpt', 'claude', 'system')),
      content TEXT NOT NULL,
      input_tokens INTEGER,
      output_tokens INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    );
  `);
}

/** DB를 열고 스키마를 맞춘 뒤 연결을 돌려줍니다. */
export function getDb(): Database.Database {
  if (dbInstance) return dbInstance;

  // data 폴더가 없으면 만듭니다. 이 폴더는 깃허브에 올리지 않습니다.
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  ensureSchema(db);

  dbInstance = db;
  return dbInstance;
}

/** 저장된 프로젝트 목록을 새것부터 읽습니다. */
export function listProjects(): Project[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT id, name, repo_url, default_branch, local_path, created_at
       FROM projects
       ORDER BY id DESC`,
    )
    .all() as Project[];
}

/** 프로젝트 하나를 저장하고, 저장된 줄을 다시 읽어 돌려줍니다. */
export function createProject(input: NewProjectInput): Project {
  const name = input.name.trim();
  if (!name) {
    throw new Error("프로젝트 이름은 꼭 필요합니다.");
  }

  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO projects (name, repo_url, default_branch, local_path, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      name,
      emptyToNull(input.repo_url),
      emptyToNull(input.default_branch),
      emptyToNull(input.local_path),
      nowIso(),
    );

  const created = db
    .prepare(
      `SELECT id, name, repo_url, default_branch, local_path, created_at
       FROM projects
       WHERE id = ?`,
    )
    .get(result.lastInsertRowid) as Project | undefined;

  if (!created) {
    throw new Error("프로젝트를 저장한 뒤 다시 읽지 못했습니다.");
  }

  return created;
}

const PROJECT_COLUMNS =
  "id, name, repo_url, default_branch, local_path, created_at";
const SESSION_COLUMNS =
  "id, project_id, title, round_number, status, final_prompt, created_at";
const MESSAGE_COLUMNS =
  "id, session_id, stage, role, content, input_tokens, output_tokens, created_at";

/** 미러링이 끝난 뒤 맥미니 안의 로컬 경로를 적어 둡니다. */
export function updateProjectLocalPath(id: number, localPath: string): Project {
  const db = getDb();
  db.prepare(`UPDATE projects SET local_path = ? WHERE id = ?`).run(localPath, id);
  const updated = getProject(id);
  if (!updated) {
    throw new Error("프로젝트 경로를 저장한 뒤 다시 읽지 못했습니다.");
  }
  return updated;
}

/** 프로젝트 하나를 번호로 읽습니다. 없으면 null입니다. */
export function getProject(id: number): Project | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`)
    .get(id) as Project | undefined;
  return row ?? null;
}

/** 회의(세션) 목록을 새것부터 읽습니다. 프로젝트 번호를 주면 그 프로젝트만 봅니다. */
export function listSessions(projectId?: number): Session[] {
  const db = getDb();
  if (typeof projectId === "number") {
    return db
      .prepare(
        `SELECT ${SESSION_COLUMNS} FROM sessions
         WHERE project_id = ?
         ORDER BY id DESC`,
      )
      .all(projectId) as Session[];
  }

  return db
    .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions ORDER BY id DESC`)
    .all() as Session[];
}

/** 회의 하나를 번호로 읽습니다. 없으면 null입니다. */
export function getSession(id: number): Session | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = ?`)
    .get(id) as Session | undefined;
  return row ?? null;
}

/** 새 회의(회차)를 만듭니다. 같은 프로젝트의 다음 회차 번호를 자동으로 붙입니다. */
export function createSession(input: NewSessionInput): Session {
  const title = input.title.trim();
  if (!title) {
    throw new Error("회의 제목은 꼭 필요합니다.");
  }

  const project = getProject(input.project_id);
  if (!project) {
    throw new Error("없는 프로젝트에는 회의를 만들 수 없습니다.");
  }

  const db = getDb();
  const last = db
    .prepare(
      `SELECT MAX(round_number) AS max_round
       FROM sessions
       WHERE project_id = ?`,
    )
    .get(input.project_id) as { max_round: number | null };
  const roundNumber = (last.max_round ?? 0) + 1;

  const result = db
    .prepare(
      `INSERT INTO sessions
        (project_id, title, round_number, status, final_prompt, created_at)
       VALUES (?, ?, ?, 'discussing', NULL, ?)`,
    )
    .run(input.project_id, title, roundNumber, nowIso());

  const created = getSession(Number(result.lastInsertRowid));
  if (!created) {
    throw new Error("회의를 저장한 뒤 다시 읽지 못했습니다.");
  }
  return created;
}

/** 회의 상태나 최종 지시문을 바꿉니다. */
export function updateSession(
  id: number,
  patch: { status?: SessionStatus; final_prompt?: string | null },
): Session {
  const current = getSession(id);
  if (!current) {
    throw new Error("회의를 찾을 수 없습니다.");
  }

  const db = getDb();
  db.prepare(
    `UPDATE sessions
     SET status = ?, final_prompt = ?
     WHERE id = ?`,
  ).run(
    patch.status ?? current.status,
    patch.final_prompt === undefined ? current.final_prompt : patch.final_prompt,
    id,
  );

  const updated = getSession(id);
  if (!updated) {
    throw new Error("회의를 고친 뒤 다시 읽지 못했습니다.");
  }
  return updated;
}

/** 한 회의의 메시지를 오래된 것부터 읽습니다. */
export function listMessages(sessionId: number): Message[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM messages
       WHERE session_id = ?
       ORDER BY id ASC`,
    )
    .all(sessionId) as Message[];
}

/** 회의 메시지 한 줄을 저장합니다. 토큰 수는 없으면 비워 둡니다. */
export function createMessage(input: NewMessageInput): Message {
  const content = input.content.trim();
  if (!content) {
    throw new Error("메시지 내용은 비워 둘 수 없습니다.");
  }

  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO messages
        (session_id, stage, role, content, input_tokens, output_tokens, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.session_id,
      input.stage,
      input.role,
      content,
      input.input_tokens ?? null,
      input.output_tokens ?? null,
      nowIso(),
    );

  const created = db
    .prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`)
    .get(result.lastInsertRowid) as Message | undefined;

  if (!created) {
    throw new Error("메시지를 저장한 뒤 다시 읽지 못했습니다.");
  }
  return created;
}

export type TokenUsageRow = {
  role: MessageRole;
  input_tokens: number;
  output_tokens: number;
};

/** AI 메시지의 토큰을 모델별로 합칩니다. sessionId가 있으면 그 회의만 봅니다. */
export function sumTokenUsage(options?: {
  sessionId?: number;
  fromIso?: string;
}): TokenUsageRow[] {
  const db = getDb();
  const clauses = [`role IN ('gemini', 'chatgpt', 'claude')`];
  const params: Array<string | number> = [];

  if (typeof options?.sessionId === "number") {
    clauses.push("session_id = ?");
    params.push(options.sessionId);
  }
  if (options?.fromIso) {
    clauses.push("created_at >= ?");
    params.push(options.fromIso);
  }

  return db
    .prepare(
      `SELECT role,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens
       FROM messages
       WHERE ${clauses.join(" AND ")}
       GROUP BY role`,
    )
    .all(...params) as TokenUsageRow[];
}

/** 같은 단계·같은 역할의 가장 최근 메시지를 찾습니다. */
export function findLatestMessage(
  messages: Message[],
  stage: MessageStage,
  role: MessageRole,
): Message | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (item.stage === stage && item.role === role) return item;
  }
  return null;
}
