// SQLite storage via node:sqlite. Migrations are numbered and tracked in
// PRAGMA user_version. Every user-owned table carries user_id, and every
// query in store.ts filters on it.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id             INTEGER PRIMARY KEY,
    email          TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name           TEXT NOT NULL,
    password_hash  TEXT NOT NULL,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at  TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE documents (
    id          INTEGER PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    filename    TEXT NOT NULL,
    mime        TEXT NOT NULL,
    size        INTEGER NOT NULL,
    sha256      TEXT NOT NULL,
    storage     TEXT NOT NULL,
    doc_type    TEXT NOT NULL DEFAULT 'other',
    issuer      TEXT,
    issued_on   TEXT,
    language    TEXT NOT NULL DEFAULT 'unknown',
    pages_json  TEXT NOT NULL DEFAULT '[]',
    fields_json TEXT NOT NULL DEFAULT '{}',
    summary     TEXT NOT NULL DEFAULT '',
    monthly_cost REAL,
    status      TEXT NOT NULL DEFAULT 'processing',
    error       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (user_id, sha256)
  );
  CREATE INDEX documents_user ON documents(user_id, created_at);

  CREATE TABLE chunks (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL,
    document_id  INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page         INTEGER NOT NULL,
    text         TEXT NOT NULL,
    length       INTEGER NOT NULL,
    vector       BLOB NOT NULL
  );
  CREATE INDEX chunks_user ON chunks(user_id);
  CREATE INDEX chunks_doc ON chunks(document_id);

  CREATE TABLE postings (
    user_id   INTEGER NOT NULL,
    term      TEXT NOT NULL,
    chunk_id  INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
    tf        INTEGER NOT NULL
  );
  CREATE INDEX postings_term ON postings(user_id, term);
  CREATE INDEX postings_chunk ON postings(chunk_id);

  CREATE TABLE deadlines (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id  INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL,
    title        TEXT NOT NULL,
    date         TEXT NOT NULL,
    amount       REAL,
    source_json  TEXT,
    status       TEXT NOT NULL DEFAULT 'open'
  );
  CREATE INDEX deadlines_user ON deadlines(user_id, date);

  CREATE TABLE reminders (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id  INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    title        TEXT NOT NULL,
    date         TEXT NOT NULL,
    note         TEXT NOT NULL DEFAULT '',
    done         INTEGER NOT NULL DEFAULT 0,
    created_by   TEXT NOT NULL DEFAULT 'user',
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX reminders_user ON reminders(user_id, date);

  CREATE TABLE letters (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id  INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    kind         TEXT NOT NULL,
    title        TEXT NOT NULL,
    recipient    TEXT NOT NULL DEFAULT '',
    body         TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'draft',
    created_by   TEXT NOT NULL DEFAULT 'user',
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX letters_user ON letters(user_id, created_at);

  CREATE TABLE agent_runs (
    id            INTEGER PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    goal          TEXT NOT NULL,
    status        TEXT NOT NULL,
    engine        TEXT NOT NULL,
    model         TEXT,
    answer        TEXT,
    citations_json TEXT NOT NULL DEFAULT '[]',
    -- Full model conversation (append-only), so a run paused for approval resumes exactly.
    state_json    TEXT NOT NULL DEFAULT '{}',
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX agent_runs_user ON agent_runs(user_id, created_at);

  CREATE TABLE agent_steps (
    id          INTEGER PRIMARY KEY,
    run_id      INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
    idx         INTEGER NOT NULL,
    type        TEXT NOT NULL,
    tool        TEXT,
    title       TEXT NOT NULL,
    input_json  TEXT,
    output_json TEXT,
    decision    TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX agent_steps_run ON agent_steps(run_id, idx);

  CREATE TABLE suggestions (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id  INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL,
    title        TEXT NOT NULL,
    detail       TEXT NOT NULL,
    tool         TEXT NOT NULL,
    input_json   TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending',
    dedupe_key   TEXT NOT NULL,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (user_id, dedupe_key)
  );

  -- What happened to whose data, for the activity feed and accountability.
  CREATE TABLE activity (
    id          INTEGER PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor       TEXT NOT NULL,
    action      TEXT NOT NULL,
    detail      TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX activity_user ON activity(user_id, id);
  `,
];

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;");
  const { user_version: current } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  for (let v = current; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return db;
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
