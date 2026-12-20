import { homedir } from "node:os";
import { join } from "node:path";

export function harlanHome(): string {
  return process.env.HARLAN_HOME ?? join(homedir(), ".harlan");
}

export function harlanPaths(home = harlanHome()) {
  return {
    home,
    vault: join(home, "vault.json"),
    db: join(home, "harlan.db"),
    accounts: join(home, "accounts"),
    workspaces: join(home, "workspaces"),
    uploads: join(home, "uploads"),
  };
}

export function serverConfig() {
  return {
    port: Number(process.env.HARLAN_PORT ?? 8787),
    host: process.env.HARLAN_HOST ?? "127.0.0.1",
    allowedLogin: process.env.HARLAN_ALLOWED_LOGIN ?? "",
    isDev: process.env.HARLAN_DEV === "1",
  };
}
