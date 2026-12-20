# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Bun + TypeScript everywhere; Hono API and SSE; `bun:sqlite`; Vue 3 SFCs compiled by Vize (`@vizejs/unplugin`) for Bun's full-stack dev server HMR and `Bun.build`; PandaCSS via `@pandacss/bun`; AI SDK and `@opencode/ai-sdk-provider` for API-key accounts; `@agentclientprotocol/sdk` for ACP harnesses; Lightpanda for `web_search`.

## Users

A single technical owner operating a personal agent gateway on a Mac mini, reaching it from a laptop or phone over Tailscale. They juggle several coding-agent harnesses (Claude Code, Codex, omp) and API providers (Anthropic, OpenAI, OpenCode) with separate accounts.

## Product Purpose

Harlan puts multiple agent accounts behind one private chat interface: ACP harness profiles and encrypted API-key accounts, with streamed replies, tool traces, and persistent local history. Success means picking an account, chatting, and seeing tools work without leaving the tailnet or exposing keys.

## Positioning

A local-first, multi-account agent console: every account is isolated (per-harness profile directory or vault-encrypted API key), all exposed only through Tailscale, with the same chat surface for ACP subprocesses and raw API models.

## Operating Context

- Runs on a Mac mini, bound to `127.0.0.1`, published via `tailscale serve`.
- Long chat sessions on desktop and phone; dark ambient environment.
- ACP accounts spawn local CLI adapters per thread; API accounts stream through AI SDK.
- `web_search` runs through Lightpanda and is attached to ACP sessions via MCP.
- API keys live in an app-level AES-256-GCM/scrypt vault unlocked by a master passphrase.

## Capabilities and Constraints

- Account CRUD for ACP presets (Claude Code, Codex, omp, custom) and API providers (Anthropic, OpenAI, OpenCode, OpenCode Go).
- Model auto-detection from provider APIs and a header model switcher for API accounts.
- Threaded chats with SSE streaming, markdown, reasoning blocks, tool-call traces, and errors.
- No multi-user auth; tailnet boundary plus optional `Tailscale-User-Login` check.
- Tool permissions for ACP sessions are auto-approved in this iteration.

## Product Principles

1. The account is the unit of trust: every key and harness profile stays isolated.
2. The chat is the product; chrome and side panels should stay quiet and scannable.
3. Technical state (models, sessions, vault, tools) should be legible without being noisy.
4. Local-first and tailnet-only by default.

## Accessibility & Inclusion

Body text and controls should keep readable contrast, visible keyboard focus, and respect `prefers-reduced-motion`.
