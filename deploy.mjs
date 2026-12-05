// Deploy the Cloudflare Worker image bridge and enable its workers.dev URL.
//
//   node deploy.mjs
//
// Reads, from this folder:
//   bridge.config.json  -> { "deployAccount", "deployToken", "authToken" }   (gitignored)
//   accounts.json       -> [ { "account_id", "token" }, ... ]                (gitignored)
//
// Environment variables override the file:
//   CF_DEPLOY_ACCOUNT, CF_DEPLOY_TOKEN, CF_BRIDGE_AUTH_TOKEN
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "cf-image-bridge";
const here = dirname(fileURLToPath(import.meta.url));

async function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  const raw = (await readFile(path, "utf8")).trim();
  return raw ? JSON.parse(raw) : fallback;
}

const cfg = await readJson(join(here, "bridge.config.json"), {});
const account = process.env.CF_DEPLOY_ACCOUNT || cfg.deployAccount;
const deployToken = process.env.CF_DEPLOY_TOKEN || cfg.deployToken;
const generated = !cfg.authToken && !process.env.CF_BRIDGE_AUTH_TOKEN;
const authToken = process.env.CF_BRIDGE_AUTH_TOKEN || cfg.authToken || `cfb_${randomBytes(24).toString("hex")}`;
const accounts = await readJson(join(here, "accounts.json"), []);

if (!account || !deployToken) {
  throw new Error(
    "Missing deploy account/token. Create bridge.config.json (see examples/bridge.config.json)\n" +
      "or set CF_DEPLOY_ACCOUNT and CF_DEPLOY_TOKEN."
  );
}
if (!accounts.length) {
  throw new Error("accounts.json is empty. Add one with:  cfaccounts add <account-id>");
}
if (generated) {
  console.log("No authToken configured — generated one. Save it in bridge.config.json and in the client key file:");
  console.log("  " + authToken);
}

const code = await readFile(join(here, "worker.js"), "utf8");
const metadata = {
  main_module: "worker.js",
  compatibility_date: "2026-01-01",
  bindings: [
    { type: "secret_text", name: "CF_ACCOUNTS", text: JSON.stringify(accounts) },
    { type: "secret_text", name: "AUTH_TOKEN", text: authToken },
  ],
};

const api = `https://api.cloudflare.com/client/v4/accounts/${account}/workers`;
const auth = { Authorization: `Bearer ${deployToken}` };

// 1) Upload the worker script
const form = new FormData();
form.set("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }), "metadata.json");
form.set("worker.js", new Blob([code], { type: "application/javascript+module" }), "worker.js");
const up = await fetch(`${api}/scripts/${NAME}`, { method: "PUT", headers: auth, body: form });
console.log("upload:", up.status, up.ok ? "" : (await up.text()).slice(0, 300));
if (!up.ok) process.exit(1);

// 2) Enable the *.workers.dev route
const sub = await fetch(`${api}/scripts/${NAME}/subdomain`, {
  method: "POST",
  headers: { ...auth, "Content-Type": "application/json" },
  body: JSON.stringify({ enabled: true, previews_enabled: false }),
});
console.log("subdomain:", sub.status);

// 3) Read the account's workers.dev subdomain
const who = await fetch(`${api}/subdomain`, { headers: auth });
const subdomain = (await who.json())?.result?.subdomain;
console.log("accounts:", accounts.length);
console.log("URL:", subdomain ? `https://${NAME}.${subdomain}.workers.dev` : "(subdomain unknown)");
