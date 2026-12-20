import { mkdirSync } from "node:fs";
import {
  acpBaseEnv,
  acpSetupInfo,
  resolveAcpCommand,
  shellQuote,
  type AcpAccountConfig,
  type AcpPaths,
} from "./accounts";
import type { Account } from "./db";
import type { AcpAuthMethodInfo } from "./drivers/acp";

const MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_SESSION_MS = 10 * 60 * 1000;
const EXIT_RETENTION_MS = 2 * 60 * 1000;

export type TerminalAuthEvent =
  | { type: "data"; data: string }
  | { type: "exit"; code: number | null; signal: string | null };

export type TerminalAuthExit = { code: number | null; signal: string | null };

export type TerminalAuthSnapshot = {
  sessionId: string;
  accountId: string;
  methodId: string;
  methodName: string;
  cols: number;
  rows: number;
  data: string;
  exit: TerminalAuthExit | null;
};

export type TerminalAuthStartResult = {
  sessionId: string;
  method: AcpAuthMethodInfo;
  cols: number;
  rows: number;
  commandPreview: string;
};

type Listener = (event: TerminalAuthEvent) => void;

type Session = {
  id: string;
  accountId: string;
  methodId: string;
  methodName: string;
  cols: number;
  rows: number;
  terminal: Bun.Terminal;
  child: ReturnType<typeof Bun.spawn>;
  chunks: Buffer[];
  bytes: number;
  listeners: Set<Listener>;
  exit: TerminalAuthExit | null;
  killTimer: ReturnType<typeof setTimeout> | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
};

function clampCols(value: number | undefined): number {
  if (!Number.isFinite(value)) return 80;
  return Math.min(240, Math.max(20, Math.round(value ?? 80)));
}

function clampRows(value: number | undefined): number {
  if (!Number.isFinite(value)) return 24;
  return Math.min(100, Math.max(5, Math.round(value ?? 24)));
}

function unrefTimer(timer: ReturnType<typeof setTimeout> | null): void {
  if (!timer) return;
  const maybe = timer as unknown as { unref?: () => void };
  maybe.unref?.();
}

export class TerminalAuthManager {
  private readonly sessions = new Map<string, Session>();

  start(opts: {
    account: Account;
    method: AcpAuthMethodInfo;
    paths: AcpPaths;
    cols?: number;
    rows?: number;
  }): TerminalAuthStartResult {
    const { account, method, paths } = opts;
    if (method.type !== "terminal") {
      throw new Error("This sign-in method does not use a terminal.");
    }
    for (const existing of [...this.sessions.values()]) {
      if (existing.accountId !== account.id) continue;
      if (!existing.exit) {
        throw new Error(
          "A sign-in terminal is already running for this account.",
        );
      }
      this.remove(existing.id);
    }

    const config = account.config as AcpAccountConfig;
    const resolved = resolveAcpCommand(config);
    const setup = acpSetupInfo({ id: account.id, config }, paths);
    mkdirSync(setup.profileDir, { recursive: true, mode: 0o700 });
    mkdirSync(setup.cwd, { recursive: true });

    const cols = clampCols(opts.cols);
    const rows = clampRows(opts.rows);
    const cmd = [
      resolved.command,
      ...resolved.args,
      ...(method.args ?? []),
    ];
    const env: Record<string, string> = {
      ...acpBaseEnv(),
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      ...resolved.profileEnv(setup.profileDir),
      ...(config.env ?? {}),
      ...(method.env ?? {}),
    };

    const id = crypto.randomUUID();
    let session: Session;
    const terminal = new Bun.Terminal({
      cols,
      rows,
      name: "xterm-256color",
      data: (_terminal, chunk) => {
        this.onData(session, chunk);
      },
    });

    try {
      const child = Bun.spawn({
        cmd,
        cwd: setup.cwd,
        env,
        terminal,
      });
      session = {
        id,
        accountId: account.id,
        methodId: method.id,
        methodName: method.name,
        cols,
        rows,
        terminal,
        child,
        chunks: [],
        bytes: 0,
        listeners: new Set(),
        exit: null,
        killTimer: null,
        cleanupTimer: null,
      };
    } catch (err) {
      try {
        terminal.close();
      } catch {
        // ignore
      }
      throw err;
    }

    this.sessions.set(id, session);
    session.killTimer = setTimeout(() => {
      this.stop(id);
    }, MAX_SESSION_MS);
    unrefTimer(session.killTimer);

    void session.child.exited
      .then((code) => {
        this.onExit(session, typeof code === "number" ? code : null, null);
      })
      .catch(() => {
        this.onExit(session, 1, null);
      });

    return {
      sessionId: id,
      method,
      cols,
      rows,
      commandPreview: cmd.map(shellQuote).join(" "),
    };
  }

  snapshot(sessionId: string): TerminalAuthSnapshot | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return this.buildSnapshot(session);
  }

  subscribe(sessionId: string, listener: Listener): () => void {
    const session = this.sessions.get(sessionId);
    if (!session) return () => {};
    session.listeners.add(listener);
    return () => {
      session.listeners.delete(listener);
    };
  }

  snapshotAndSubscribe(
    sessionId: string,
    listener: Listener,
  ): { snapshot: TerminalAuthSnapshot; unsubscribe: () => void } | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    session.listeners.add(listener);
    const snapshot = this.buildSnapshot(session);
    return {
      snapshot,
      unsubscribe: () => {
        session.listeners.delete(listener);
      },
    };
  }

  private buildSnapshot(session: Session): TerminalAuthSnapshot {
    return {
      sessionId: session.id,
      accountId: session.accountId,
      methodId: session.methodId,
      methodName: session.methodName,
      cols: session.cols,
      rows: session.rows,
      data: Buffer.concat(session.chunks).toString("base64"),
      exit: session.exit ? { ...session.exit } : null,
    };
  }

  hasActive(accountId: string): boolean {
    for (const session of this.sessions.values()) {
      if (session.accountId === accountId && !session.exit) return true;
    }
    return false;
  }

  owns(sessionId: string, accountId: string): boolean {
    const session = this.sessions.get(sessionId);
    return Boolean(session && session.accountId === accountId);
  }

  write(sessionId: string, data: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session || session.exit || session.terminal.closed) return false;
    session.terminal.write(data);
    return true;
  }

  resize(sessionId: string, cols: number, rows: number): boolean {
    const session = this.sessions.get(sessionId);
    if (!session || session.exit || session.terminal.closed) return false;
    const nextCols = clampCols(cols);
    const nextRows = clampRows(rows);
    session.cols = nextCols;
    session.rows = nextRows;
    session.terminal.resize(nextCols, nextRows);
    return true;
  }

  stop(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.remove(sessionId);
    if (!session.exit) {
      try {
        session.child.kill();
      } catch {
        // ignore
      }
      this.onExit(session, session.child.exitCode ?? null, null);
    }
    try {
      session.terminal.close();
    } catch {
      // ignore
    }
    return true;
  }

  closeAccount(accountId: string): void {
    for (const session of [...this.sessions.values()]) {
      if (session.accountId === accountId) this.stop(session.id);
    }
  }

  closeAll(): void {
    for (const sessionId of [...this.sessions.keys()]) {
      this.stop(sessionId);
    }
  }

  private remove(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    if (session.killTimer) clearTimeout(session.killTimer);
    if (session.cleanupTimer) clearTimeout(session.cleanupTimer);
    session.killTimer = null;
    session.cleanupTimer = null;
    session.listeners.clear();
  }

  private onData(session: Session, chunk: Uint8Array): void {
    if (session.exit) return;
    const buffer = Buffer.from(chunk);
    if (buffer.length === 0) return;
    if (buffer.length >= MAX_BUFFER_BYTES) {
      session.chunks = [buffer.subarray(buffer.length - MAX_BUFFER_BYTES)];
      session.bytes = MAX_BUFFER_BYTES;
    } else {
      session.chunks.push(buffer);
      session.bytes += buffer.length;
      while (session.bytes > MAX_BUFFER_BYTES && session.chunks.length > 1) {
        const oldest = session.chunks.shift();
        if (oldest) session.bytes -= oldest.length;
      }
    }
    const event: TerminalAuthEvent = {
      type: "data",
      data: buffer.toString("base64"),
    };
    for (const listener of [...session.listeners]) {
      try {
        listener(event);
      } catch {
        // ignore listener errors
      }
    }
  }

  private onExit(
    session: Session,
    code: number | null,
    signal: string | null,
  ): void {
    if (session.exit) return;
    session.exit = { code, signal };
    if (session.killTimer) clearTimeout(session.killTimer);
    session.killTimer = null;
    const event: TerminalAuthEvent = { type: "exit", code, signal };
    for (const listener of [...session.listeners]) {
      try {
        listener(event);
      } catch {
        // ignore listener errors
      }
    }
    try {
      session.terminal.close();
    } catch {
      // ignore
    }
    if (this.sessions.get(session.id) === session) {
      session.cleanupTimer = setTimeout(() => {
        this.remove(session.id);
      }, EXIT_RETENTION_MS);
      unrefTimer(session.cleanupTimer);
    }
  }
}
