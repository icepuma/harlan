import { harlanPaths } from "./config";
import { Store } from "./db";
import { promptSecret } from "./prompt";
import { Vault } from "./vault";

const [command, subcommand] = process.argv.slice(2);
const paths = harlanPaths();

if (command === "vault" && subcommand === "init") {
  let passphrase = process.env.HARLAN_VAULT_PASSPHRASE;
  if (!passphrase) {
    passphrase = await promptSecret("New vault passphrase: ");
    const confirm = await promptSecret("Confirm passphrase: ");
    if (confirm !== passphrase) {
      console.error("Passphrases do not match.");
      process.exit(1);
    }
  }
  try {
    await Vault.init(paths.vault, passphrase);
    console.log(`Vault created at ${paths.vault}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
} else if (command === "vault" && subcommand === "status") {
  const exists = await Vault.exists(paths.vault);
  console.log(exists ? `Vault exists at ${paths.vault}` : "No vault yet");
} else if (command === "accounts" && subcommand === "list") {
  const store = new Store(paths.db);
  const accounts = store.listAccounts();
  store.close();
  if (accounts.length === 0) {
    console.log("No accounts yet");
  }
  for (const account of accounts) {
    const preset = String(account.config.preset ?? "");
    const profile = preset ? `  profile: ${paths.accounts}/${preset}/${account.id}` : "";
    console.log(
      `${account.id}  ${account.kind.padEnd(3)}  ${account.label}${profile}`,
    );
  }
} else {
  console.log(
    "Usage: bun src/server/cli.ts vault <init|status> | accounts list",
  );
  process.exit(1);
}
