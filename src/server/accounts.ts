import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";

export type AcpPresetId = "claude" | "codex" | "omp" | "custom";

export type AcpAccountConfig = {
  preset: AcpPresetId;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
};

export type ApiProvider =
  | "anthropic"
  | "openai"
  | "opencode"
  | "opencode-go";

export type ApiAccountConfig = {
  provider: ApiProvider;
  model: string;
  baseUrl?: string;
};

export type AcpPreset = {
  id: AcpPresetId;
  label: string;
  command: string;
  args: string[];
  /** Environment variables that point the CLI at an isolated per-account profile. */
  profileEnv: (profileDir: string) => Record<string, string>;
};

export const acpPresets: Record<AcpPresetId, AcpPreset> = {
  claude: {
    id: "claude",
    label: "Claude Code",
    command: "bunx",
    args: ["@agentclientprotocol/claude-agent-acp"],
    profileEnv: (dir) => ({ CLAUDE_CONFIG_DIR: dir }),
  },
  codex: {
    id: "codex",
    label: "Codex",
    command: "bunx",
    args: ["@agentclientprotocol/codex-acp"],
    profileEnv: (dir) => ({ CODEX_HOME: dir }),
  },
  omp: {
    id: "omp",
    label: "omp",
    command: "omp",
    args: ["acp"],
    // omp stores its config under $HOME/.omp, so isolating HOME gives each
    // account its own profile.
    profileEnv: (dir) => ({ HOME: dir }),
  },
  custom: {
    id: "custom",
    label: "Custom ACP",
    command: "",
    args: [],
    profileEnv: () => ({}),
  },
};

export const acpConfigSchema = z.object({
  preset: z.enum(["claude", "codex", "omp", "custom"]),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().min(1).optional(),
});

export const apiConfigSchema = z.object({
  provider: z.enum(["anthropic", "openai", "opencode", "opencode-go"]),
  model: z.string().min(1),
  baseUrl: z.string().url().optional(),
});

export const createAccountSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("acp"),
    label: z.string().min(1).max(80),
    config: acpConfigSchema,
  }),
  z.object({
    kind: z.literal("api"),
    label: z.string().min(1).max(80),
    config: apiConfigSchema,
    apiKey: z.string().min(1),
  }),
]);

export type CreateAccountInput = z.infer<typeof createAccountSchema>;

export function resolveAcpCommand(config: AcpAccountConfig): {
  command: string;
  args: string[];
  profileEnv: (profileDir: string) => Record<string, string>;
} {
  if (config.preset === "custom") {
    if (!config.command) {
      throw new Error("Custom ACP accounts require a command");
    }
    return {
      command: expandHomePath(config.command),
      args: config.args ?? [],
      profileEnv: () => ({}),
    };
  }
  const preset = acpPresets[config.preset];
  return {
    command: expandHomePath(config.command ?? preset.command),
    args: config.args ?? preset.args,
    profileEnv: preset.profileEnv,
  };
}

export function expandHomePath(input: string): string {
  const trimmed = input.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return trimmed;
}

export function resolveAcpCwd(
  cwd: string | undefined,
  defaultCwd: string,
): string {
  const raw = cwd?.trim();
  if (!raw) return resolve(defaultCwd);
  const expanded = expandHomePath(raw);
  return isAbsolute(expanded) ? resolve(expanded) : resolve(homedir(), expanded);
}

export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export type AcpSetupInfo = {
  presetLabel: string;
  profileDir: string;
  cwd: string;
  defaultCwd: string;
  loginCommand: string | null;
  loginHint: string | null;
  envKeys: string[];
};

export type AcpPaths = {
  accounts: string;
  workspaces: string;
};

export function acpLoginDetails(
  config: AcpAccountConfig,
  profileDir: string,
): { command: string; hint: string } | null {
  switch (config.preset) {
    case "claude":
      return {
        command: `CLAUDE_CONFIG_DIR=${shellQuote(profileDir)} claude auth login`,
        hint: "Sign in with your Claude subscription or Anthropic Console account. If the browser cannot open on this machine, open the printed link on another device.",
      };
    case "codex":
      return {
        command: `CODEX_HOME=${shellQuote(profileDir)} codex login --device-auth`,
        hint: "Codex prints a device code and URL. Open the link on any device to finish signing in.",
      };
    case "omp":
      return {
        command: `HOME=${shellQuote(profileDir)} omp login`,
        hint: "Choose a provider when prompted, for example anthropic or openai-codex.",
      };
    default:
      return null;
  }
}

export function acpSetupInfo(
  account: { id: string; config: AcpAccountConfig },
  paths: AcpPaths,
): AcpSetupInfo {
  const config = account.config;
  const defaultCwd = resolve(join(paths.workspaces, account.id));
  const profileDir = join(paths.accounts, config.preset, account.id);
  const login = acpLoginDetails(config, profileDir);
  return {
    presetLabel: acpPresets[config.preset]?.label ?? "Custom ACP",
    profileDir,
    cwd: resolveAcpCwd(config.cwd, defaultCwd),
    defaultCwd,
    loginCommand: login?.command ?? null,
    loginHint: login?.hint ?? null,
    envKeys: Object.keys(config.env ?? {}).sort(),
  };
}

const PROVIDER_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "OPENROUTER_API_KEY",
  "MISTRAL_API_KEY",
  "GROQ_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
];

export function hasProviderEnvKey(
  env: Record<string, string> | undefined,
): boolean {
  if (!env) return false;
  return PROVIDER_ENV_KEYS.some((key) => Boolean(env[key]?.trim()));
}

export function hasCodexApiKeyEnv(
  env: Record<string, string> | undefined,
): boolean {
  if (!env) return false;
  return Boolean(env.CODEX_API_KEY?.trim() || env.OPENAI_API_KEY?.trim());
}

/** Shared scrubbed environment for ACP agent and login processes. */
export function acpBaseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  const keys = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "TZ",
  ];
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export function commandExists(
  command: string,
  pathEnv = process.env.PATH ?? "",
): boolean {
  const expanded = expandHomePath(command);
  if (!expanded) return false;
  const executable = (candidate: string) => {
    try {
      accessSync(candidate, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (expanded.includes("/")) return executable(expanded);
  for (const dir of pathEnv.split(":")) {
    if (!dir) continue;
    const candidate = join(dir, expanded);
    if (existsSync(candidate) && executable(candidate)) return true;
  }
  return false;
}
