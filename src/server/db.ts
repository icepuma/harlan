import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type AccountKind = "acp" | "api";

export type Account = {
  id: string;
  kind: AccountKind;
  provider: string | null;
  label: string;
  config: Record<string, unknown>;
  createdAt: number;
};

export type Thread = {
  id: string;
  accountId: string;
  title: string;
  acpSessionId: string | null;
  createdAt: number;
  updatedAt: number;
};

export type AttachmentKind = "image" | "audio" | "video" | "file";

export type AttachmentPart = {
  type: "attachment";
  attachmentId: string;
  name: string;
  mimeType: string;
  size: number;
  kind: AttachmentKind;
};

export type LinkPart = {
  type: "link";
  uri: string;
  name: string;
  mimeType?: string | null;
  description?: string | null;
  size?: number | null;
};

export type ToolContentPart =
  | { type: "text"; text: string }
  | AttachmentPart
  | LinkPart
  | { type: "diff"; path: string; oldText?: string | null; newText: string }
  | { type: "terminal"; terminalId: string }
  | { type: "session"; sessionId: string };

export type MessagePart =
  | { type: "text"; text: string }
  | { type: "thought"; text: string }
  | AttachmentPart
  | LinkPart
  | {
      type: "tool_call";
      toolCallId: string;
      title: string;
      name?: string;
      kind?: string;
      status?: string;
      input?: unknown;
      output?: unknown;
      content?: ToolContentPart[];
    }
  | { type: "error"; message: string }
  | { type: "stopped" }
  | {
      type: "compaction";
      text: string;
      fromAccountId?: string;
      fromLabel?: string;
      toAccountId?: string;
      toLabel?: string;
    };

export type Attachment = {
  id: string;
  threadId: string;
  messageId: string | null;
  name: string;
  mimeType: string;
  size: number;
  createdAt: number;
};

export type Message = {
  id: string;
  threadId: string;
  role: "user" | "assistant";
  parts: MessagePart[];
  createdAt: number;
};

type AccountRow = {
  id: string;
  kind: AccountKind;
  provider: string | null;
  label: string;
  config: string;
  created_at: number;
};

type ThreadRow = {
  id: string;
  account_id: string;
  title: string;
  acp_session_id: string | null;
  created_at: number;
  updated_at: number;
};

type MessageRow = {
  id: string;
  thread_id: string;
  role: "user" | "assistant";
  parts: string;
  created_at: number;
};

type AttachmentRow = {
  id: string;
  thread_id: string;
  message_id: string | null;
  name: string;
  mime_type: string;
  size: number;
  created_at: number;
};

function toAccount(row: AccountRow): Account {
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    config = {};
  }
  return {
    id: row.id,
    kind: row.kind,
    provider: row.provider,
    label: row.label,
    config,
    createdAt: row.created_at,
  };
}

function toThread(row: ThreadRow): Thread {
  return {
    id: row.id,
    accountId: row.account_id,
    title: row.title,
    acpSessionId: row.acp_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toAttachment(row: AttachmentRow): Attachment {
  return {
    id: row.id,
    threadId: row.thread_id,
    messageId: row.message_id,
    name: row.name,
    mimeType: row.mime_type,
    size: row.size,
    createdAt: row.created_at,
  };
}

function toMessage(row: MessageRow): Message {
  let parts: MessagePart[] = [];
  try {
    parts = JSON.parse(row.parts) as MessagePart[];
  } catch {
    parts = [];
  }
  return {
    id: row.id,
    threadId: row.thread_id,
    role: row.role,
    parts,
    createdAt: row.created_at,
  };
}

export class Store {
  private readonly db: Database;

  constructor(path: string) {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    }
    this.db = new Database(path, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('acp', 'api')),
        provider TEXT,
        label TEXT NOT NULL,
        config TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        acp_session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        parts TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        message_id TEXT,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_threads_account ON threads(account_id);
      CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id);
      CREATE INDEX IF NOT EXISTS idx_attachments_thread ON attachments(thread_id);
      CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
    `);
  }

  close(): void {
    this.db.close();
  }

  createAccount(input: {
    kind: AccountKind;
    provider: string | null;
    label: string;
    config: Record<string, unknown>;
  }): Account {
    const account: Account = {
      id: crypto.randomUUID(),
      kind: input.kind,
      provider: input.provider,
      label: input.label,
      config: input.config,
      createdAt: Date.now(),
    };
    this.db
      .query(
        "INSERT INTO accounts (id, kind, provider, label, config, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        account.id,
        account.kind,
        account.provider,
        account.label,
        JSON.stringify(account.config),
        account.createdAt,
      );
    return account;
  }

  listAccounts(): Account[] {
    const rows = this.db
      .query<AccountRow, []>(
        "SELECT id, kind, provider, label, config, created_at FROM accounts ORDER BY created_at ASC",
      )
      .all();
    return rows.map(toAccount);
  }

  getAccount(id: string): Account | null {
    const row = this.db
      .query<AccountRow, [string]>(
        "SELECT id, kind, provider, label, config, created_at FROM accounts WHERE id = ?",
      )
      .get(id);
    return row ? toAccount(row) : null;
  }

  updateAccount(
    id: string,
    patch: { label?: string; config?: Record<string, unknown> },
  ): Account | null {
    const existing = this.getAccount(id);
    if (!existing) return null;
    const label = patch.label ?? existing.label;
    const config = patch.config ?? existing.config;
    this.db
      .query("UPDATE accounts SET label = ?, config = ? WHERE id = ?")
      .run(label, JSON.stringify(config), id);
    return this.getAccount(id);
  }

  deleteAccount(id: string): void {
    this.db.query("DELETE FROM accounts WHERE id = ?").run(id);
  }

  createThread(accountId: string, title = "New chat"): Thread {
    const now = Date.now();
    const thread: Thread = {
      id: crypto.randomUUID(),
      accountId,
      title,
      acpSessionId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .query(
        "INSERT INTO threads (id, account_id, title, acp_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        thread.id,
        thread.accountId,
        thread.title,
        thread.acpSessionId,
        thread.createdAt,
        thread.updatedAt,
      );
    return thread;
  }

  listThreads(accountId?: string): Thread[] {
    const rows = accountId
      ? this.db
          .query<ThreadRow, [string]>(
            "SELECT id, account_id, title, acp_session_id, created_at, updated_at FROM threads WHERE account_id = ? ORDER BY updated_at DESC",
          )
          .all(accountId)
      : this.db
          .query<ThreadRow, []>(
            "SELECT id, account_id, title, acp_session_id, created_at, updated_at FROM threads ORDER BY updated_at DESC",
          )
          .all();
    return rows.map(toThread);
  }

  getThread(id: string): Thread | null {
    const row = this.db
      .query<ThreadRow, [string]>(
        "SELECT id, account_id, title, acp_session_id, created_at, updated_at FROM threads WHERE id = ?",
      )
      .get(id);
    return row ? toThread(row) : null;
  }

  touchThread(id: string): void {
    this.db
      .query("UPDATE threads SET updated_at = ? WHERE id = ?")
      .run(Date.now(), id);
  }

  setThreadTitle(id: string, title: string): void {
    this.db
      .query("UPDATE threads SET title = ?, updated_at = ? WHERE id = ?")
      .run(title, Date.now(), id);
  }

  setAcpSessionId(threadId: string, sessionId: string): void {
    this.db
      .query("UPDATE threads SET acp_session_id = ? WHERE id = ?")
      .run(sessionId, threadId);
  }

  setThreadAccount(threadId: string, accountId: string): Thread | null {
    this.db
      .query(
        "UPDATE threads SET account_id = ?, acp_session_id = NULL, updated_at = ? WHERE id = ?",
      )
      .run(accountId, Date.now(), threadId);
    return this.getThread(threadId);
  }

  deleteThread(id: string): void {
    this.db.query("DELETE FROM threads WHERE id = ?").run(id);
  }

  addMessage(
    threadId: string,
    role: "user" | "assistant",
    parts: MessagePart[],
  ): Message {
    const message: Message = {
      id: crypto.randomUUID(),
      threadId,
      role,
      parts,
      createdAt: Date.now(),
    };
    this.db
      .query(
        "INSERT INTO messages (id, thread_id, role, parts, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        message.id,
        message.threadId,
        message.role,
        JSON.stringify(message.parts),
        message.createdAt,
      );
    return message;
  }

  listMessages(threadId: string): Message[] {
    const rows = this.db
      .query<MessageRow, [string]>(
        "SELECT id, thread_id, role, parts, created_at FROM messages WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(threadId);
    return rows.map(toMessage);
  }

  createAttachment(input: {
    id?: string;
    threadId: string;
    messageId?: string | null;
    name: string;
    mimeType: string;
    size: number;
  }): Attachment {
    const attachment: Attachment = {
      id: input.id ?? crypto.randomUUID(),
      threadId: input.threadId,
      messageId: input.messageId ?? null,
      name: input.name,
      mimeType: input.mimeType,
      size: input.size,
      createdAt: Date.now(),
    };
    this.db
      .query(
        "INSERT INTO attachments (id, thread_id, message_id, name, mime_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        attachment.id,
        attachment.threadId,
        attachment.messageId,
        attachment.name,
        attachment.mimeType,
        attachment.size,
        attachment.createdAt,
      );
    return attachment;
  }

  getAttachment(id: string): Attachment | null {
    const row = this.db
      .query<AttachmentRow, [string]>(
        "SELECT id, thread_id, message_id, name, mime_type, size, created_at FROM attachments WHERE id = ?",
      )
      .get(id);
    return row ? toAttachment(row) : null;
  }

  listAttachmentsForThread(threadId: string): Attachment[] {
    const rows = this.db
      .query<AttachmentRow, [string]>(
        "SELECT id, thread_id, message_id, name, mime_type, size, created_at FROM attachments WHERE thread_id = ? ORDER BY created_at ASC",
      )
      .all(threadId);
    return rows.map(toAttachment);
  }

  listAttachmentsForAccount(accountId: string): Attachment[] {
    const rows = this.db
      .query<AttachmentRow, [string]>(
        "SELECT a.id, a.thread_id, a.message_id, a.name, a.mime_type, a.size, a.created_at FROM attachments a JOIN threads t ON t.id = a.thread_id WHERE t.account_id = ?",
      )
      .all(accountId);
    return rows.map(toAttachment);
  }

  linkAttachmentsToMessage(ids: string[], messageId: string): void {
    const stmt = this.db.query(
      "UPDATE attachments SET message_id = ? WHERE id = ? AND message_id IS NULL",
    );
    for (const id of ids) stmt.run(messageId, id);
  }

  deleteAttachment(id: string): void {
    this.db.query("DELETE FROM attachments WHERE id = ?").run(id);
  }
}
