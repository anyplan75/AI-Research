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
