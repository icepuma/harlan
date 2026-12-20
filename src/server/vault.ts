import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { chmodSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";

const AAD = Buffer.from("harlan-vault-v1");

const KDF_DEFAULTS = {
  name: "scrypt" as const,
  N: 65536,
  r: 8,
  p: 1,
};

export type VaultFile = {
  version: 1;
  kdf: { name: "scrypt"; N: number; r: number; p: number; salt: string };
  nonce: string;
  ciphertext: string;
  tag: string;
};

function deriveKey(
  passphrase: string,
  salt: Buffer,
  kdf: { N: number; r: number; p: number },
): Buffer {
  return scryptSync(passphrase.normalize("NFKC"), salt, 32, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem: 256 * 1024 * 1024,
  });
}

async function encryptVault(
  secrets: Record<string, string>,
  passphrase: string,
): Promise<VaultFile> {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const key = deriveKey(passphrase, salt, KDF_DEFAULTS);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(AAD);
  const plaintext = Buffer.from(JSON.stringify(secrets), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    version: 1,
    kdf: { ...KDF_DEFAULTS, salt: salt.toString("base64") },
    nonce: nonce.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    tag: tag.toString("base64"),
  };
}

async function decryptVault(
  file: VaultFile,
  passphrase: string,
): Promise<Record<string, string>> {
  if (file.version !== 1 || file.kdf?.name !== "scrypt") {
    throw new Error("Unsupported vault format");
  }

  const salt = Buffer.from(file.kdf.salt, "base64");
  const nonce = Buffer.from(file.nonce, "base64");
  const tag = Buffer.from(file.tag, "base64");
  const ciphertext = Buffer.from(file.ciphertext, "base64");

  if (salt.length !== 16 || nonce.length !== 12 || tag.length !== 16) {
    throw new Error("Corrupt vault file");
  }

  const key = deriveKey(passphrase, salt, file.kdf);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);

  try {
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    const parsed: unknown = JSON.parse(plaintext.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid vault payload");
    }
    return parsed as Record<string, string>;
  } catch {
    throw new Error("Invalid passphrase or corrupt vault");
  }
}

async function writeEncrypted(
  path: string,
  secrets: Record<string, string>,
  passphrase: string,
): Promise<void> {
  const file = await encryptVault(secrets, passphrase);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp-${randomBytes(6).toString("hex")}`;
  await Bun.write(tmp, `${JSON.stringify(file, null, 2)}\n`);
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  chmodSync(path, 0o600);
}

/**
 * App-level encrypted secret store, independent of the OS keychain.
 * Secrets are encrypted at rest with AES-256-GCM using a key derived from a
 * master passphrase via scrypt. The passphrase is never written to disk.
 */
export class Vault {
  private constructor(
    private readonly path: string,
    private readonly passphrase: string,
    private secrets: Record<string, string>,
  ) {}

  static async exists(path: string): Promise<boolean> {
    return Bun.file(path).exists();
  }

  static async init(path: string, passphrase: string): Promise<void> {
    if (passphrase.length < 8) {
      throw new Error("Passphrase must be at least 8 characters");
    }
    if (await Vault.exists(path)) {
      throw new Error(`Vault already exists at ${path}`);
    }
    await writeEncrypted(path, {}, passphrase);
  }

  static async open(path: string, passphrase: string): Promise<Vault> {
    if (!(await Vault.exists(path))) {
      throw new Error(
        `Vault does not exist at ${path}. Run "bun run vault:init" first.`,
      );
    }
    const file = (await Bun.file(path).json()) as VaultFile;
    const secrets = await decryptVault(file, passphrase);
    return new Vault(path, passphrase, secrets);
  }

  get(id: string): string | undefined {
    return this.secrets[id];
  }

  has(id: string): boolean {
    return typeof this.secrets[id] === "string";
  }

  keys(): string[] {
    return Object.keys(this.secrets);
  }

  async set(id: string, secret: string): Promise<void> {
    this.secrets = { ...this.secrets, [id]: secret };
    await writeEncrypted(this.path, this.secrets, this.passphrase);
  }

  async delete(id: string): Promise<void> {
    if (!(id in this.secrets)) return;
    const next = { ...this.secrets };
    delete next[id];
    this.secrets = next;
    await writeEncrypted(this.path, this.secrets, this.passphrase);
  }
}
