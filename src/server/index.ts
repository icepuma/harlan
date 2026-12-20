import { existsSync, mkdirSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { createApp } from "./app";
import { harlanPaths, serverConfig } from "./config";
import { Store } from "./db";
import { AcpPool } from "./drivers/acp";
import { promptSecret } from "./prompt";
import { closeWebSearchBrowser } from "./tools/web-search";
import { Vault } from "./vault";

const cfg = serverConfig();
const paths = harlanPaths();
mkdirSync(paths.home, { recursive: true, mode: 0o700 });

const distDir = resolve(import.meta.dir, "../../dist");
const indexHtmlPath = join(distDir, "index.html");

let devHtml: Bun.HTMLBundle | undefined;
if (cfg.isDev) {
  const htmlModule = await import("../index.html");
  devHtml = htmlModule.default;
} else if (!existsSync(indexHtmlPath)) {
  console.error(
    `Missing web build at ${indexHtmlPath}. Run "bun run build" before starting Harlan.`,
  );
  process.exit(1);
}

function staticAsset(request: Request): Response | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const pathname = new URL(request.url).pathname;
  if (pathname.startsWith("/api/")) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const filePath =
    decoded === "/" || decoded === "/index.html"
      ? indexHtmlPath
      : resolve(distDir, decoded.replace(/^\/+/, ""));
  if (filePath !== distDir && !filePath.startsWith(distDir + sep)) return null;

  try {
    if (!statSync(filePath).isFile()) return null;
  } catch {
    return null;
  }

  const isIndex = filePath === indexHtmlPath;
  return new Response(Bun.file(filePath), {
    headers: isIndex
      ? { "cache-control": "no-cache" }
      : { "cache-control": "public, max-age=31536000, immutable" },
  });
}

const store = new Store(paths.db);
const acpPool = new AcpPool({
  accounts: paths.accounts,
  workspaces: paths.workspaces,
});

async function loadVault(): Promise<Vault | null> {
  if (!(await Vault.exists(paths.vault))) {
    console.warn(
      `No vault at ${paths.vault}. API-key accounts are disabled until you run "bun run vault:init".`,
    );
    return null;
  }
  const fromEnv = process.env.HARLAN_VAULT_PASSPHRASE;
  const passphrase = fromEnv ?? (await promptSecret("Vault passphrase: "));
  return Vault.open(paths.vault, passphrase);
}

let vault: Vault | null = null;
try {
  vault = await loadVault();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const app = createApp({
  store,
  vault,
  acpPool,
  acpPaths: { accounts: paths.accounts, workspaces: paths.workspaces },
  vaultPath: paths.vault,
  uploadsDir: paths.uploads,
  allowedLogin: cfg.allowedLogin || undefined,
});

const server = Bun.serve({
  port: cfg.port,
  hostname: cfg.host,
  routes: cfg.isDev && devHtml ? { "/": devHtml } : undefined,
  fetch: async (request) => {
    if (!cfg.isDev) {
      const asset = staticAsset(request);
      if (asset) return asset;
    }
    return app.fetch(request);
  },
  development: cfg.isDev ? { hmr: true, console: true } : false,
  idleTimeout: 255,
});

console.log(`Harlan listening on http://${cfg.host}:${server.port}`);
if (cfg.isDev) console.log("Dev mode: Vize Vue HMR enabled");
if (!vault) console.log("Vault status: locked");

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await acpPool.closeAll();
  await closeWebSearchBrowser();
  store.close();
  server.stop();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
