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
  /** 실제 작업 폴더. 예: /Users/anyplan/Dev/Smart-Clip. 없으면 로컬 반영을 건너뜁니다. */
  work_dir: string | null;
  created_at: string;
  context_overview: string | null;
  context_tree: string | null;
  context_file_count: number | null;
  context_total_bytes: number | null;
  context_collected_at: string | null;
};

/** 회의(세션) 상태. running은 그록빌드 실행 중, halted는 연속 실패로 멈춘 상태입니다. */
export type SessionStatus =
  | "discussing"
  | "prompt_ready"
  | "reviewed"
  | "running"
  | "halted";

/** 그록빌드 실행 한 번의 상태 */
export type RunStatus = "queued" | "running" | "success" | "failed" | "halted";

/** 메시지 단계 */
export type MessageStage =
  | "round1"
  | "user_feedback"
  | "cross_discuss"
  | "round2"
  | "review";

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
  /** 재시도를 다시 세기 시작한 시각. 이보다 앞선 실패는 연속 실패로 세지 않습니다. */
  retry_reset_at: string | null;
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
  work_dir?: string | null;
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

export type Run = {
  id: number;
  session_id: number;
  branch_name: string | null;
  retry_count: number;
  status: RunStatus;
  stdout_log: string | null;
  stderr_log: string | null;
  diff_summary: string | null;
  started_at: string | null;
  finished_at: string | null;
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
      work_dir TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      round_number INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK (status IN ('discussing', 'prompt_ready', 'reviewed', 'running', 'halted')),
      final_prompt TEXT,
      created_at TEXT NOT NULL,
      retry_reset_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      stage TEXT NOT NULL CHECK (stage IN ('round1', 'user_feedback', 'cross_discuss', 'round2', 'review')),
      role TEXT NOT NULL CHECK (role IN ('user', 'gemini', 'chatgpt', 'claude', 'system')),
      content TEXT NOT NULL,
      input_tokens INTEGER,
      output_tokens INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    );

    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      branch_name TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'success', 'failed', 'halted')),
      stdout_log TEXT,
      stderr_log TEXT,
      diff_summary TEXT,
      started_at TEXT,
      finished_at TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    );
  `);

  migrateSessionsStatusCheck(db);
  migrateProjectContextColumns(db);
  migrateProjectWorkDirColumn(db);
  migrateSessionRetryResetColumn(db);
  migrateMessagesStageCheck(db);
}

/**
 * 재시도 초기화 시각 컬럼만 더합니다.
 * 기존 회의·실행 기록은 지우지 않습니다.
 */
function migrateSessionRetryResetColumn(db: Database.Database): void {
  const columns = db.prepare(`PRAGMA table_info(sessions)`).all() as Array<{
    name: string;
  }>;
  const names = new Set(columns.map((column) => column.name));
  if (!names.has("retry_reset_at")) {
    db.exec(`ALTER TABLE sessions ADD COLUMN retry_reset_at TEXT`);
  }
}

/**
 * 실제 작업 폴더 컬럼만 더합니다.
 * 기존 프로젝트·회의 줄은 지우지 않습니다.
 */
function migrateProjectWorkDirColumn(db: Database.Database): void {
  const columns = db.prepare(`PRAGMA table_info(projects)`).all() as Array<{
    name: string;
  }>;
  const names = new Set(columns.map((column) => column.name));
  if (!names.has("work_dir")) {
    db.exec(`ALTER TABLE projects ADD COLUMN work_dir TEXT`);
  }
}

/**
 * 프로젝트 개요 컬럼만 더합니다.
 * 기존 projects 줄은 지우지 않습니다.
 */
function migrateProjectContextColumns(db: Database.Database): void {
  const columns = db.prepare(`PRAGMA table_info(projects)`).all() as Array<{
    name: string;
  }>;
  const names = new Set(columns.map((column) => column.name));
  const additions: Array<[string, string]> = [
    ["context_overview", "TEXT"],
    ["context_tree", "TEXT"],
    ["context_file_count", "INTEGER"],
    ["context_total_bytes", "INTEGER"],
    ["context_collected_at", "TEXT"],
  ];
  for (const [name, type] of additions) {
    if (!names.has(name)) {
      db.exec(`ALTER TABLE projects ADD COLUMN ${name} ${type}`);
    }
  }
}

/**
 * 교차 토론 단계를 메시지 표에 더합니다.
 * 기존 회의 메시지는 지우지 않고 그대로 옮깁니다.
 */
function migrateMessagesStageCheck(db: Database.Database): void {
  const row = db
    .prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'`,
    )
    .get() as { sql: string } | undefined;
  if (!row?.sql || row.sql.includes("'cross_discuss'")) return;

  db.pragma("foreign_keys = OFF");
  const migrate = db.transaction(() => {
    db.exec(`
      CREATE TABLE messages_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL,
        stage TEXT NOT NULL CHECK (stage IN ('round1', 'user_feedback', 'cross_discuss', 'round2', 'review')),
        role TEXT NOT NULL CHECK (role IN ('user', 'gemini', 'chatgpt', 'claude', 'system')),
        content TEXT NOT NULL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id)
      );
      INSERT INTO messages_migrated
        (id, session_id, stage, role, content, input_tokens, output_tokens, created_at)
      SELECT id, session_id, stage, role, content, input_tokens, output_tokens, created_at
      FROM messages;
      DROP TABLE messages;
      ALTER TABLE messages_migrated RENAME TO messages;
    `);
  });
  migrate();
  db.pragma("foreign_keys = ON");
}

/**
 * 예전 DB의 sessions.status 제한을 넓힙니다.
 * 표와 기존 줄은 지우지 않고, 새 표를 만든 뒤 내용을 그대로 옮깁니다.
 */
function migrateSessionsStatusCheck(db: Database.Database): void {
  const row = db
    .prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sessions'`,
    )
    .get() as { sql: string } | undefined;
  if (!row?.sql || row.sql.includes("'halted'")) return;

  db.pragma("foreign_keys = OFF");
  const migrate = db.transaction(() => {
    db.exec(`
      CREATE TABLE sessions_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        round_number INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL CHECK (status IN ('discussing', 'prompt_ready', 'reviewed', 'running', 'halted')),
        final_prompt TEXT,
        created_at TEXT NOT NULL,
        retry_reset_at TEXT,
        FOREIGN KEY (project_id) REFERENCES projects(id)
      );
      INSERT INTO sessions_migrated
        (id, project_id, title, round_number, status, final_prompt, created_at)
      SELECT id, project_id, title, round_number, status, final_prompt, created_at
      FROM sessions;
      DROP TABLE sessions;
      ALTER TABLE sessions_migrated RENAME TO sessions;
    `);
  });
  migrate();
  db.pragma("foreign_keys = ON");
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
  // 서버가 다시 켜지면 멈춘 회의의 재시도만 초기화합니다. 기록은 남깁니다.
  resetHaltedSessionRetries();
  return dbInstance;
}

/** 저장된 프로젝트 목록을 새것부터 읽습니다. */
export function listProjects(): Project[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT ${PROJECT_COLUMNS}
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
      `INSERT INTO projects (name, repo_url, default_branch, local_path, work_dir, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      name,
      emptyToNull(input.repo_url),
      emptyToNull(input.default_branch),
      emptyToNull(input.local_path),
      emptyToNull(input.work_dir),
      nowIso(),
    );

  const created = db
    .prepare(
      `SELECT ${PROJECT_COLUMNS}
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
  "id, name, repo_url, default_branch, local_path, work_dir, created_at, context_overview, context_tree, context_file_count, context_total_bytes, context_collected_at";
const SESSION_COLUMNS =
  "id, project_id, title, round_number, status, final_prompt, created_at, retry_reset_at";
const MESSAGE_COLUMNS =
  "id, session_id, stage, role, content, input_tokens, output_tokens, created_at";
const RUN_COLUMNS =
  "id, session_id, branch_name, retry_count, status, stdout_log, stderr_log, diff_summary, started_at, finished_at";

/** 실제 작업 폴더 경로를 저장합니다. 빈 값이면 비웁니다. */
export function updateProjectWorkDir(id: number, workDir: string | null): Project {
  const db = getDb();
  db.prepare(`UPDATE projects SET work_dir = ? WHERE id = ?`).run(
    emptyToNull(workDir),
    id,
  );
  const updated = getProject(id);
  if (!updated) {
    throw new Error("작업 폴더를 저장한 뒤 다시 읽지 못했습니다.");
  }
  return updated;
}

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

/** 수집한 프로젝트 구조 개요를 기존 줄에 덮어 저장합니다. */
export function saveProjectContext(
  id: number,
  input: {
    overview: string;
    tree: string;
    fileCount: number;
    totalBytes: number;
    collectedAt: string;
  },
): Project {
  const db = getDb();
  db.prepare(
    `UPDATE projects
     SET context_overview = ?, context_tree = ?, context_file_count = ?,
         context_total_bytes = ?, context_collected_at = ?
     WHERE id = ?`,
  ).run(
    input.overview,
    input.tree,
    input.fileCount,
    input.totalBytes,
    input.collectedAt,
    id,
  );
  const updated = getProject(id);
  if (!updated) {
    throw new Error("프로젝트 개요를 저장한 뒤 다시 읽지 못했습니다.");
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
  patch: {
    status?: SessionStatus;
    final_prompt?: string | null;
    retry_reset_at?: string | null;
  },
): Session {
  const current = getSession(id);
  if (!current) {
    throw new Error("회의를 찾을 수 없습니다.");
  }

  const db = getDb();
  db.prepare(
    `UPDATE sessions
     SET status = ?, final_prompt = ?, retry_reset_at = ?
     WHERE id = ?`,
  ).run(
    patch.status ?? current.status,
    patch.final_prompt === undefined ? current.final_prompt : patch.final_prompt,
    patch.retry_reset_at === undefined
      ? current.retry_reset_at
      : patch.retry_reset_at,
    id,
  );

  const updated = getSession(id);
  if (!updated) {
    throw new Error("회의를 고친 뒤 다시 읽지 못했습니다.");
  }
  return updated;
}

/**
 * 연속 실패로 멈춘 회의를 다시 실행할 수 있게 합니다.
 * 메시지와 실행 기록은 그대로 두고, 재시도만 지금부터 다시 셉니다.
 */
export function resetSessionRetries(id: number): Session {
  const current = getSession(id);
  if (!current) {
    throw new Error("회의를 찾을 수 없습니다.");
  }

  const nextStatus =
    current.status === "halted"
      ? current.final_prompt?.trim()
        ? "prompt_ready"
        : "discussing"
      : current.status;

  return updateSession(id, {
    status: nextStatus,
    retry_reset_at: new Date().toISOString(),
  });
}

/** 지금 멈춰 있는 회의만 재시도를 초기화합니다. 기록은 지우지 않습니다. */
export function resetHaltedSessionRetries(): number[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT id FROM sessions WHERE status = 'halted' ORDER BY id ASC`)
    .all() as Array<{ id: number }>;
  const resetIds: number[] = [];
  for (const row of rows) {
    resetSessionRetries(row.id);
    resetIds.push(row.id);
  }
  return resetIds;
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

/** 그록빌드 실행 기록을 만듭니다. */
export function createRun(input: {
  session_id: number;
  branch_name: string;
  retry_count: number;
}): Run {
  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO runs
        (session_id, branch_name, retry_count, status, stdout_log, stderr_log, diff_summary, started_at, finished_at)
       VALUES (?, ?, ?, 'queued', '', '', '', ?, NULL)`,
    )
    .run(input.session_id, input.branch_name, input.retry_count, nowIso());

  const created = getRun(Number(result.lastInsertRowid));
  if (!created) {
    throw new Error("실행 기록을 저장한 뒤 다시 읽지 못했습니다.");
  }
  return created;
}

/** 실행 기록 하나를 읽습니다. */
export function getRun(id: number): Run | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE id = ?`)
    .get(id) as Run | undefined;
  return row ?? null;
}

/** 한 회의의 가장 최근 실행 기록을 읽습니다. */
export function getLatestRun(sessionId: number): Run | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT ${RUN_COLUMNS} FROM runs
       WHERE session_id = ?
       ORDER BY id DESC
       LIMIT 1`,
    )
    .get(sessionId) as Run | undefined;
  return row ?? null;
}

/** 한 회의의 실행 기록을 새것부터 읽습니다. */
export function listRuns(sessionId: number): Run[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT ${RUN_COLUMNS} FROM runs
       WHERE session_id = ?
       ORDER BY id DESC`,
    )
    .all(sessionId) as Run[];
}

/** 실행 기록의 상태와 로그를 고칩니다. */
export function updateRun(
  id: number,
  patch: Partial<
    Pick<
      Run,
      | "branch_name"
      | "retry_count"
      | "status"
      | "stdout_log"
      | "stderr_log"
      | "diff_summary"
      | "started_at"
      | "finished_at"
    >
  >,
): Run {
  const current = getRun(id);
  if (!current) {
    throw new Error("실행 기록을 찾을 수 없습니다.");
  }

  const db = getDb();
  db.prepare(
    `UPDATE runs
     SET branch_name = ?, retry_count = ?, status = ?, stdout_log = ?, stderr_log = ?,
         diff_summary = ?, started_at = ?, finished_at = ?
     WHERE id = ?`,
  ).run(
    patch.branch_name === undefined ? current.branch_name : patch.branch_name,
    patch.retry_count ?? current.retry_count,
    patch.status ?? current.status,
    patch.stdout_log === undefined ? current.stdout_log : patch.stdout_log,
    patch.stderr_log === undefined ? current.stderr_log : patch.stderr_log,
    patch.diff_summary === undefined ? current.diff_summary : patch.diff_summary,
    patch.started_at === undefined ? current.started_at : patch.started_at,
    patch.finished_at === undefined ? current.finished_at : patch.finished_at,
    id,
  );

  const updated = getRun(id);
  if (!updated) {
    throw new Error("실행 기록을 고친 뒤 다시 읽지 못했습니다.");
  }
  return updated;
}

/** 회의 하나와 그 메시지·실행 기록을 지웁니다. 표 구조는 그대로 둡니다. */
export function deleteSession(id: number): void {
  const session = getSession(id);
  if (!session) {
    throw new Error("회의를 찾을 수 없습니다.");
  }

  const db = getDb();
  const remove = db.transaction(() => {
    db.prepare(`DELETE FROM runs WHERE session_id = ?`).run(id);
    db.prepare(`DELETE FROM messages WHERE session_id = ?`).run(id);
    db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
  });
  remove();
}

/** 프로젝트와 그 안의 회의를 모두 지웁니다. 표 구조는 그대로 둡니다. */
export function deleteProject(id: number): void {
  const project = getProject(id);
  if (!project) {
    throw new Error("프로젝트를 찾을 수 없습니다.");
  }

  const db = getDb();
  const sessions = listSessions(id);
  const remove = db.transaction(() => {
    for (const session of sessions) {
      db.prepare(`DELETE FROM runs WHERE session_id = ?`).run(session.id);
      db.prepare(`DELETE FROM messages WHERE session_id = ?`).run(session.id);
    }
    db.prepare(`DELETE FROM sessions WHERE project_id = ?`).run(id);
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(id);
  });
  remove();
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
