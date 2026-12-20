import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  acpSetupInfo,
  commandExists,
  expandHomePath,
  resolveAcpCwd,
  shellQuote,
} from "../src/server/accounts";

const paths = { accounts: "/data/accounts", workspaces: "/data/workspaces" };

test("ACP setup info includes profile, cwd, login command and env keys", () => {
  const claude = acpSetupInfo(
    {
      id: "a1",
      config: {
        preset: "claude",
        cwd: "~/project",
        env: { B: "2", A: "1" },
      },
    },
    paths,
  );
  expect(claude.presetLabel).toBe("Claude Code");
  expect(claude.profileDir).toBe(join("/data/accounts", "claude", "a1"));
  expect(claude.cwd).toBe(join(homedir(), "project"));
  expect(claude.loginCommand).toContain("CLAUDE_CONFIG_DIR=");
  expect(claude.loginCommand).toContain("claude auth login");
  expect(claude.envKeys).toEqual(["A", "B"]);

  const codex = acpSetupInfo(
    { id: "a2", config: { preset: "codex" } },
    paths,
  );
  expect(codex.cwd).toBe(join("/data/workspaces", "a2"));
  expect(codex.loginCommand).toContain("codex login --device-auth");
  expect(codex.loginCommand).toContain("CODEX_HOME=");

  const omp = acpSetupInfo({ id: "a3", config: { preset: "omp" } }, paths);
  expect(omp.loginCommand).toContain("HOME=");
  expect(omp.loginCommand).toContain("omp login");

  const custom = acpSetupInfo(
    { id: "a4", config: { preset: "custom", command: "agent" } },
    paths,
  );
  expect(custom.loginCommand).toBeNull();
  expect(custom.presetLabel).toBe("Custom ACP");
});

test("ACP path and command helpers normalize values", () => {
  expect(expandHomePath("~")).toBe(homedir());
  expect(expandHomePath("~/bin/agent")).toBe(join(homedir(), "bin/agent"));
  expect(resolveAcpCwd(undefined, "/data/workspaces/a")).toBe(
    "/data/workspaces/a",
  );
  expect(resolveAcpCwd("work", "/data/workspaces/a")).toBe(
    join(homedir(), "work"),
  );
  expect(resolveAcpCwd("/tmp/harlan-cwd-test", "/data/workspaces/a")).toBe(
    "/tmp/harlan-cwd-test",
  );
  expect(shellQuote("a b")).toBe("'a b'");
  expect(shellQuote("/simple/path")).toBe("/simple/path");
  expect(commandExists("bun")).toBe(true);
  expect(commandExists("definitely-not-a-real-binary-xyz")).toBe(false);
});
