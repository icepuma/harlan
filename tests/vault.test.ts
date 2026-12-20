import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "../src/server/vault";

const PASSPHRASE = "correct horse battery staple";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harlan-vault-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("vault encrypts secrets at rest and round-trips", async () => {
  const path = join(dir, "vault.json");
  await Vault.init(path, PASSPHRASE);

  const vault = await Vault.open(path, PASSPHRASE);
  await vault.set("account-1", "sk-ant-super-secret");

  const raw = readFileSync(path, "utf8");
  expect(raw).not.toContain("sk-ant-super-secret");
  expect(raw).not.toContain("account-1");
  expect(statSync(path).mode & 0o777).toBe(0o600);

  const reopened = await Vault.open(path, PASSPHRASE);
  expect(reopened.get("account-1")).toBe("sk-ant-super-secret");
  expect(reopened.has("account-1")).toBe(true);

  await reopened.delete("account-1");
  const afterDelete = await Vault.open(path, PASSPHRASE);
  expect(afterDelete.has("account-1")).toBe(false);
});

test("wrong passphrase is rejected", async () => {
  const path = join(dir, "vault.json");
  await Vault.init(path, PASSPHRASE);
  await expect(Vault.open(path, "wrong passphrase")).rejects.toThrow(
    "Invalid passphrase or corrupt vault",
  );
});

test("tampered ciphertext is rejected", async () => {
  const path = join(dir, "vault.json");
  await Vault.init(path, PASSPHRASE);
  const vault = await Vault.open(path, PASSPHRASE);
  await vault.set("a", "secret");

  const file = JSON.parse(readFileSync(path, "utf8")) as {
    ciphertext: string;
  };
  const bytes = Buffer.from(file.ciphertext, "base64");
  bytes[0] = (bytes[0] ?? 0) ^ 0xff;
  file.ciphertext = bytes.toString("base64");
  await Bun.write(path, JSON.stringify(file));

  await expect(Vault.open(path, PASSPHRASE)).rejects.toThrow(
    "Invalid passphrase or corrupt vault",
  );
});

test("short passphrases and duplicate init are rejected", async () => {
  const path = join(dir, "vault.json");
  await expect(Vault.init(path, "short")).rejects.toThrow(
    "at least 8 characters",
  );
  await Vault.init(path, PASSPHRASE);
  await expect(Vault.init(path, PASSPHRASE)).rejects.toThrow(
    "Vault already exists",
  );
});
