"use strict";

const os = require("os");
const fs = require("fs");
const path = require("path");

/** Folder holding the bridge Worker source, accounts.json and deploy.mjs. */
function bridgeDir() {
  return process.env.CF_BRIDGE_DIR || path.join(os.homedir(), ".config", "opencode", "cf-bridge");
}
function accountsPath() {
  return path.join(bridgeDir(), "accounts.json");
}
function deployPath() {
  return path.join(bridgeDir(), "deploy.mjs");
}

function loadAccounts() {
  const p = accountsPath();
  if (!fs.existsSync(p)) return [];
  const raw = fs.readFileSync(p, "utf8").trim();
  if (!raw) return [];
  const arr = JSON.parse(raw);
  if (!Array.isArray(arr)) throw new Error(`${p} is not a JSON array`);
  return arr;
}

function saveAccounts(list) {
  const p = accountsPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(list, null, 2) + "\n", "utf8");
}

function mask(secret) {
  const s = String(secret ?? "");
  if (s.length <= 12) return s ? "*".repeat(s.length) : "";
  return `${s.slice(0, 8)}…${s.slice(-4)}`;
}

/** Resolves a 1-based number, full account id, or unique id prefix to an index. */
function resolveRef(accounts, ref) {
  if (!ref) throw new Error("Missing account reference (number or id)");
  const n = Number(ref);
  if (Number.isInteger(n) && n >= 1 && n <= accounts.length) return n - 1;
  const exact = accounts.findIndex((a) => a.account_id === ref);
  if (exact !== -1) return exact;
  const prefix = accounts.findIndex((a) => String(a.account_id).startsWith(ref));
  if (prefix !== -1) return prefix;
  throw new Error(`No account matches "${ref}"`);
}

/** Verifies BOTH the account id and that the token can reach its Workers AI. */
async function probeAccount(accountId, token, timeoutMs = 15000) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/models/search?per_page=1`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(timeoutMs) || 15000);
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    const message = json?.errors?.[0]?.message || (json === null ? text.slice(0, 140) : "");
    return { ok: res.status === 200 && json?.success !== false, status: res.status, message: String(message || "").replace(/\s+/g, " ").slice(0, 140) };
  } catch (e) {
    return { ok: false, status: 0, message: e.name === "AbortError" ? `timed out after ${timeoutMs} ms` : e.message };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { bridgeDir, accountsPath, deployPath, loadAccounts, saveAccounts, mask, resolveRef, probeAccount };
