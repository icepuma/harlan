# Harlan

Personal multi-harness agent gateway for a Mac mini behind Tailscale.

- **ACP accounts** — Claude Code, Codex, omp, or any custom ACP agent, each with an isolated profile directory and in-Harlan sign-in (embedded terminal login, device-code URL prompts, and API-key forms).
- **API-key accounts** — Anthropic or OpenAI keys, encrypted at rest in Harlan's own vault (AES-256-GCM + scrypt), independent of the OS keychain.
- **Chat UI** — Vue 3 + PandaCSS, served by Bun. Pick an account, open a chat, stream replies and tool calls, attach files, view rich outputs (images, audio, video, files, links, and diffs), and watch ACP context usage and quota windows.
- **Tools** — `web_search` backed by [Lightpanda](https://lightpanda.io), the low-memory headless browser for agents. Available to API accounts through AI SDK tool calling and to ACP accounts through an MCP server (`src/server/mcp/harlan-tools.ts`).

Everything runs on Bun + TypeScript: server, SQLite (`bun:sqlite`), vault, tests, and the web bundle (`Bun.build` + `@pandacss/bun` + Vize via `@vizejs/unplugin`). Web server state (accounts, chats, messages, ACP models and metrics) is managed with `@tanstack/vue-query` v5: keyed caches per account/thread, `skipToken` dependent queries, mutations with targeted invalidation, and consistent loading/error/retry states. In dev, Vize gives Vue SFC hot module replacement inside Bun's full-stack dev server: template and component edits rerender in place with state preserved, script edits reload the component without a full page reload, and server edits hot-reload via `bun --hot`.

## Quick start

```bash
bun install
bun run vault:init          # choose a master passphrase (not stored on disk)
HARLAN_VAULT_PASSPHRASE='your-passphrase' bun run dev
```

Open http://127.0.0.1:8787. For a vault-less trial (ACP accounts only), just run `bun run dev`.

`bun run dev` uses Bun's full-stack dev server with Vize (`@vizejs/unplugin`) for Vue HMR. That tooling is dev-only: `bun run build` compiles the web app into `./dist`, and `bun run start` serves those static files with no Vize/Panda plugin loading or HMR at runtime.

Data lives in `~/.harlan` (override with `HARLAN_HOME`):

```
~/.harlan/
  vault.json                 # encrypted API keys
  harlan.db                  # accounts, threads, messages
  accounts/<preset>/<id>/    # per-account CLI profile dirs
  workspaces/<id>/           # default cwd for ACP sessions
  uploads/<attachment-id>    # uploaded files and model-generated outputs
```

## Accounts

### ACP profiles

| Preset | Command | Profile isolation |
| --- | --- | --- |
| Claude Code | `bunx @agentclientprotocol/claude-agent-acp` | `CLAUDE_CONFIG_DIR` |
| Codex | `bunx @agentclientprotocol/codex-acp` | `CODEX_HOME` |
| omp | `omp acp` | `HOME` (omp stores config in `~/.omp`) |
| Custom | your command | none (set Environment variables in the dialog if needed) |

Adding an ACP account opens a setup dialog that starts the harness, checks its
sign-in status, and lists the sign-in methods the agent advertises over ACP.
You can finish sign-in inside Harlan; reopen the dialog any time from the
terminal icon on the account row in Settings.

Harlan advertises ACP client capabilities for `auth.terminal`, URL
`elicitation`, and the legacy `_meta["terminal-auth"]` flag, then uses the
agent's own methods:

- **Terminal methods** (Claude Code's Claude Subscription / Anthropic Console
  login, omp's setup TUI, and custom agents) run the agent's configured command
  with the method's extra args and environment in an embedded PTY terminal
  inside the dialog. Type or paste codes there; the process exits when sign-in
  completes. Escape reaches the terminal (so TUIs work) while the dialog stays
  open. Cancelling or closing the dialog stops the login process.
- **Agent methods** call ACP `authenticate`. Codex's ChatGPT (device code)
  login surfaces its verification link and one-time code in the dialog via URL
  elicitation; the dialog waits for sign-in to finish. Codex's local-browser
  `chat-gpt` method is hidden in favor of device code because Harlan usually
  runs on a remote Mac mini.
- **API key methods** (Codex `api-key`, for example) open a password field in
  the dialog and pass the key to the agent's `authenticate` call. Credentials
  stay in the harness's isolated profile, not in Harlan's database or vault.
- **Sign out** appears when the agent advertises ACP `logout`.

For manual or SSH access, the same commands are still available as a
copyable fallback in the dialog:

```bash
CLAUDE_CONFIG_DIR=~/.harlan/accounts/claude/<account-id> claude auth login
CODEX_HOME=~/.harlan/accounts/codex/<account-id> codex login --device-auth
HOME=~/.harlan/accounts/omp/<account-id> omp login
```

You can also supply provider API keys as `KEY=VALUE` lines under
**Environment variables** when creating the account (for example
`ANTHROPIC_API_KEY` for Claude Code or omp, `OPENAI_API_KEY` for Codex). Values
are stored in Harlan's local SQLite database and never returned by the API.
Claude Code and Codex report sign-in status through ACP; omp is checked through
its exported credentials. Custom ACP commands are validated for existence when
the account is created, arguments support shell-style quotes, and `~` in the
working directory is expanded.

List account ids and their profile directories with:

```bash
bun src/server/cli.ts accounts list
```

Each thread runs one ACP agent subprocess; permissions are auto-approved in this iteration and tool calls are shown in the chat. ACP agents also receive Harlan's `web_search` tool through the `harlan-tools` MCP server (`src/server/mcp/harlan-tools.ts`).

**Model selection** — ACP threads expose the agent's own model picker in the header. Harlan reads the `category: "model"` select option from the session's `configOptions` (falling back to the legacy `models` list), initializes the session when a thread is opened so the picker is available before the first message, and applies changes with `session/set_config_option` (or legacy `session/set_model`). Live `config_option_update` notifications from the agent keep the picker in sync, including model changes made mid-session. The selector is disabled while a response is streaming, and each thread keeps its own selected model for the lifetime of its ACP session.

### API-key accounts

Add an Anthropic or OpenAI account from the UI. The key is sent once over HTTPS/tailnet, encrypted into `vault.json`, and never returned by the API.

- **Model auto-detection** — as soon as a key is entered (or via the Detect button), Harlan queries the provider's models endpoint and fills the model picker with every model the key can access. Anthropic uses paginated `GET /v1/models`; OpenAI and OpenAI-compatible endpoints use `GET /models` with `Authorization: Bearer`. Optional custom base URLs are supported; detection errors (bad key, network) are shown inline and you can still type a model id manually.
- **Model switching** — API account chats have a model selector in the header that loads the detected models using the stored vault key and updates the account via `PATCH /api/accounts/:id`.
- **OpenCode** — pick provider **OpenCode (Console / Zen)** for pay-as-you-go OpenCode Models or **OpenCode Go** for Go subscription models. Uses the official `@opencode/ai-sdk-provider`, which routes each model to its native API (Claude → Messages, GPT → Responses, Gemini → generateContent, others → Chat Completions) so any detected model works. Model detection reads `https://opencode.ai/inference/v1/models` (or `/inference/go/v1/models`). Free-tier models are only usable from inside OpenCode; paid models or Go are required from other clients. The chat thread id is sent as the OpenCode session id (required for Go and improves prompt caching).
- API accounts can call `web_search` (AI SDK tool loop, up to 6 steps).

### Switching accounts mid-chat

Use the account control in the chat header to move an existing thread to another account. Harlan warns you before switching and runs exactly one compaction pass with the **current** account first:

1. The current account reads the conversation transcript (or the previous handoff summary plus messages since the last switch) and returns a plain-text handoff summary. No tools are used.
2. The summary is saved as a "Conversation compacted" card in the thread, showing the old and new account labels. Earlier messages stay visible in the UI.
3. The thread moves to the new account. Its ACP session is closed and cleared; the next turn starts a fresh session.
4. From then on, the new account only receives the handoff summary plus messages sent after the switch: API accounts get the summary prepended as a user message in their history, and a fresh ACP session gets the summary wrapped in a `<handoff_summary>` block on its first prompt.

Empty threads move without a compaction run. If compaction fails or returns an empty summary, the thread stays on the current account and the dialog shows the error. Switching is refused while a response is streaming, and a new message is refused while a switch is compacting (`POST /api/threads/:id/switch-account`).

## Usage and quota (ACP)

For ACP threads, Harlan reads the agent's ACP metrics and shows them in the inspector (and in the composer's context summary button, which opens a Usage & quota dialog on smaller screens):

- **Context window** — `usage_update` notifications give tokens currently in context and the context window size; the UI shows the percentage used, tokens left, a progress bar, the reporting model, and cumulative session cost when the agent provides it. Prompt responses (`usage` and `_meta.quota`) add token breakdowns (total, input, cache read/write, output, reasoning) and per-model totals in a collapsible "Last turn tokens" block.
- **Quota and reset windows** — agents that advertise the ACP `quota` capability are queried with `quota/status` when a thread opens, and `quota/status_update` notifications replace the snapshot live during turns. Harlan renders each pool and meter with its label, percentage used/left, amount used/limit/remaining and unit (currency, credits, tokens), window duration, status (warning/exceeded), relative reset countdown with the absolute reset time in the tooltip, pool description, and a safe usage-page link. A refresh button requests a fresh `quota/status` snapshot on demand.
- **Graceful fallback** — harnesses without the `quota` capability show "This harness does not report quota"; quota errors are shown inline without affecting chat or context metrics. Metrics are per ACP session and live in the runtime; API accounts do not show the ACP usage UI.

The `quota/status` method and `quota/status_update` notification are currently part of ACP's unstable schema (supported by `claude-agent-acp` and `codex-acp`); Harlan calls them through the stable connection with defensive normalization.

## Files and rich output

Attach files from the composer with the paperclip button, drag-and-drop onto the composer, or paste from the clipboard. Up to 10 files per message are allowed, each up to 20 MB. Files are stored under `~/.harlan/uploads/` and served through `/api/attachments/:id`; messages persist only attachment references, so history and reloads keep previews and downloads working.

- **ACP accounts** — Harlan reads the agent's `promptCapabilities`. Raster images (PNG, JPEG, GIF, WebP) are sent as ACP image blocks when the agent supports images, audio as audio blocks when supported, and other files as embedded text/blob resources when the agent supports embedded context. SVG and other non-raster image formats are sent as text/resources, since model APIs cannot decode them as images. Agents without those capabilities receive a `resource_link` to the stored file (or inline text fallback). On the way back, ACP message chunks and tool-call content are rendered as images, audio, files, links, and diffs.
- **API accounts** — text-like files are inlined as text in the model input; images, PDFs, and other binaries are sent as AI SDK file parts (for example OpenAI Responses `input_image`/`input_file`). Generated files, source links, and content-style tool results are persisted and shown in the transcript.
- **Rendering** — images open full-size in a new tab, audio and video have inline players, files have download cards, links open externally, and tool diffs show removed/added text. Model outputs are saved as attachments just like uploads, so they survive reloads and remain downloadable.

## Tailscale (Mac mini)

The server binds to `127.0.0.1:8787` only. Expose it to your tailnet with Tailscale Serve:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:8787
tailscale serve status
```

Optional extra gate: set `HARLAN_ALLOWED_LOGIN=you@example.com` to require Tailscale's injected `Tailscale-User-Login` header on `/api/*` requests.

For always-on runs, build the web assets first (`bun run build`), then start the production server under tmux or a launchd agent with `bun run start` and `HARLAN_VAULT_PASSPHRASE` provided by a `0600` env file (the passphrase must be available at boot; it is never stored in `vault.json`). Production serves the static `./dist` bundle and does not load Vize/Panda plugins or HMR.

## Scripts

```bash
bun run dev          # dev server with Vue HMR (Vize) and server hot reload
bun run build        # bundle web app to ./dist
bun run start        # production server (serves ./dist, no dev tooling at runtime)
bun test             # vault, db, compaction, ACP driver, and route tests (mock ACP agent)
bun run check        # panda codegen + bun check
bun run vault:init
bun run vault:status
```

## Environment

| Variable | Purpose |
| --- | --- |
| `HARLAN_HOME` | Data directory (default `~/.harlan`) |
| `HARLAN_PORT` / `HARLAN_HOST` | Bind address (default `127.0.0.1:8787`) |
| `HARLAN_VAULT_PASSPHRASE` | Unlock the vault non-interactively |
| `HARLAN_ALLOWED_LOGIN` | Require `Tailscale-User-Login` on `/api/*` |
| `BRAVE_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`, `PARALLEL_API_KEY`, `KEENABLE_API_KEY` | Optional Lightpanda search providers (falls back to Keenable's public endpoint) |
