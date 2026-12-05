#!/usr/bin/env node
"use strict";

const { spawnSync } = require("child_process");
const { bridgeDir, accountsPath, deployPath, loadAccounts, saveAccounts, mask, resolveRef, probeAccount } = require("../lib/accounts");
const ui = require("../lib/ui");
const { color } = ui;

const pkg = require("../package.json");
const NEURONS_PER_DAY = 10000;

const HELP = `
${color.bold("cfaccounts")} — manage the Cloudflare accounts behind the OpenCode image bridge

${color.bold("USAGE")}
  cfaccounts <command> [account-id] [token] [options]

${color.bold("COMMANDS")}
  ${color.cyan("list")}, ls                  Accounts in use, masked token, total daily neurons
  ${color.cyan("add")} <account-id> [token]  Add an account, verify it, then redeploy the bridge
  ${color.cyan("remove")}, rm <ref>          Remove an account by number or id (then redeploy)
  ${color.cyan("test")} [ref]                Verify one (or --all) account token(s)
  ${color.cyan("deploy")}                    Redeploy the bridge with the current accounts
  ${color.cyan("path")}                      Print the accounts.json path
  ${color.cyan("help")} [command]            Show help

${color.bold("OPTIONS")}
  -l, --label <name>    Label for an account (add)
      --no-deploy       Do not redeploy after a change
      --force           Add even if the token fails verification
  -y, --yes             Skip confirmations (remove)
  -j, --json            Machine-readable output
  -h, --help            Show this help
  -v, --version         Show version

${color.bold("EXAMPLES")}
  cfaccounts list
  cfaccounts add 1a2b3c4d5e6f708192a3b4c5d6e7f809
  echo cfat_xxx | cfaccounts add 1a2b3c... --label second
  cfaccounts test --all
  cfaccounts remove 2 --yes

${ui.note("Each account adds its own free 10,000 Neurons/day. The bridge rotates over")}
${ui.note("them automatically, so one failing account falls through to the next.")}
`;

function fail(msg, code = 1) {
  console.error(ui.fail(msg));
  return code;
}

function parseArgs(argv) {
  const opts = { label: null, deploy: true, force: false, yes: false, json: false };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "-v" || a === "--version") opts.version = true;
    else if (a === "-j" || a === "--json") opts.json = true;
    else if (a === "-y" || a === "--yes") opts.yes = true;
    else if (a === "--force") opts.force = true;
    else if (a === "--no-deploy") opts.deploy = false;
    else if (a === "-l" || a === "--label") opts.label = argv[++i];
    else if (a.startsWith("--label=")) opts.label = a.slice("--label=".length);
    else if (a.startsWith("-") && a !== "-") throw new Error(`Unknown option: ${a}`);
    else positional.push(a);
  }
  return { opts, positional };
}

function totalLine(count) {
  return ui.note(`${count} account(s) · ${(count * NEURONS_PER_DAY).toLocaleString("en-US")} free Neurons/day`);
}

function deploy() {
  const result = spawnSync(process.execPath, [deployPath()], { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`deploy.mjs exited with code ${result.status}`);
}

/* ------------------------------------------------------------------ commands */

function commandList(opts) {
  const accounts = loadAccounts();
  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          file: accountsPath(),
          accounts: accounts.map((a, i) => ({ index: i + 1, account_id: a.account_id, label: a.label ?? null, token: mask(a.token) })),
          neuronsPerDay: accounts.length * NEURONS_PER_DAY,
        },
        null,
        2
      )
    );
    return 0;
  }

  if (!accounts.length) {
    console.log(ui.warn("No accounts configured."));
    console.log(ui.note(`Add one:  cfaccounts add <account-id>   (file: ${accountsPath()})`));
    return 0;
  }

  const rows = accounts.map((a, i) => [String(i + 1), a.account_id, a.label ?? "", color.gray(mask(a.token))]);
  console.log(ui.table(["#", "ACCOUNT ID", "LABEL", "TOKEN"], rows));
  console.log("");
  console.log(totalLine(accounts.length));
  console.log(ui.note(`File: ${accountsPath()}`));
  return 0;
}

async function commandAdd(accountId, inlineToken, opts) {
  if (!accountId) return fail("Missing <account-id>. Run 'cfaccounts help add'.");

  let token = inlineToken;
  if (token === undefined) token = await ui.promptHidden(`Workers AI:Read token for ${color.bold(accountId)}: `);
  if (!token) return fail("No token provided.");

  const check = await probeAccount(accountId, token);
  if (!check.ok && !opts.force) {
    return fail(
      `Token/account verification failed (HTTP ${check.status})${check.message ? ": " + check.message : ""}.\n` +
        `  Expected a token with the "Workers AI: Read" permission for that account.\n` +
        `  Use --force to add it anyway.`
    );
  }

  const accounts = loadAccounts();
  const existing = accounts.findIndex((a) => a.account_id === accountId);
  const entry = { account_id: accountId, token };
  if (opts.label) entry.label = opts.label;

  const updated = existing !== -1;
  if (updated) accounts[existing] = { ...accounts[existing], ...entry };
  else accounts.push(entry);
  saveAccounts(accounts);

  if (opts.json) {
    console.log(JSON.stringify({ added: !updated, account_id: accountId, token: mask(token), verified: check.ok, accounts: accounts.length, neuronsPerDay: accounts.length * NEURONS_PER_DAY, deployed: opts.deploy }, null, 2));
  } else {
    console.log(ui.ok(`${updated ? "Updated" : "Added"} account ${color.bold(accountId)} ${color.gray(mask(token))}${opts.label ? color.dim(` (${opts.label})`) : ""}`));
    console.log(check.ok ? ui.note("Token verified against Workers AI.") : ui.warn("Token NOT verified (added with --force)."));
    console.log(totalLine(accounts.length));
  }

  if (opts.deploy) {
    if (!opts.json) console.log(ui.info("Redeploying the bridge…"));
    deploy();
  } else if (!opts.json) {
    console.log(ui.warn("Skipped deploy (--no-deploy). Run 'cfaccounts deploy' to apply."));
  }
  return 0;
}

async function commandRemove(ref, opts) {
  const accounts = loadAccounts();
  if (!accounts.length) return fail("No accounts configured.");
  const idx = resolveRef(accounts, ref);
  const target = accounts[idx];

  if (!opts.yes) {
    const confirmed = await ui.confirm(`Remove account ${color.bold(target.account_id)}${target.label ? color.dim(` (${target.label})`) : ""}?`, false);
    if (!confirmed) {
      console.log(ui.warn("Cancelled."));
      return 1;
    }
  }

  accounts.splice(idx, 1);
  saveAccounts(accounts);

  if (opts.json) {
    console.log(JSON.stringify({ removed: target.account_id, accounts: accounts.length }, null, 2));
  } else {
    console.log(ui.ok(`Removed ${color.bold(target.account_id)}`));
    console.log(totalLine(accounts.length));
  }

  if (opts.deploy && accounts.length) {
    if (!opts.json) console.log(ui.info("Redeploying the bridge…"));
    deploy();
  } else if (opts.deploy && !accounts.length) {
    console.log(ui.warn("No accounts left — bridge not redeployed."));
  }
  return 0;
}

async function commandTest(ref, opts) {
  const accounts = loadAccounts();
  if (!accounts.length) return fail("No accounts configured.");

  const targets = opts.all ? accounts.map((_, i) => i) : [resolveRef(accounts, ref ?? "1")];
  const results = [];
  for (const i of targets) {
    const a = accounts[i];
    const r = await probeAccount(a.account_id, a.token);
    results.push({ a, r });
  }

  if (opts.json) {
    console.log(JSON.stringify({ results: results.map(({ a, r }) => ({ account_id: a.account_id, label: a.label ?? null, ok: r.ok, status: r.status, message: r.message })) }, null, 2));
    return results.every(({ r }) => r.ok) ? 0 : 1;
  }

  for (const { a, r } of results) {
    const mark = r.ok ? color.green("✓") : color.red("✗");
    const detail = r.ok ? "HTTP 200, Workers AI reachable" : `HTTP ${r.status}${r.message ? ": " + r.message : ""}`;
    console.log(`${mark} ${color.bold(a.account_id)} ${color.gray(mask(a.token))} ${color.dim(a.label ?? "")} — ${detail}`);
  }
  return results.every(({ r }) => r.ok) ? 0 : 1;
}

/* main */
async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (e) {
    return fail(e.message + "\nRun 'cfaccounts --help' for usage.", 2);
  }
  const { opts, positional } = parsed;

  if (opts.version) {
    console.log(pkg.version);
    return 0;
  }
  const command = positional[0];
  if (opts.help || !command || command === "help" || command === "h") {
    console.log(HELP.trimEnd());
    return 0;
  }

  switch (command) {
    case "list":
    case "ls":
      return commandList(opts);
    case "add":
      return commandAdd(positional[1], positional[2], opts);
    case "remove":
    case "rm":
      return commandRemove(positional[1], opts);
    case "test":
    case "check":
      return commandTest(positional[1], opts);
    case "deploy":
      deploy();
      return 0;
    case "path":
      console.log(opts.json ? JSON.stringify({ file: accountsPath(), dir: bridgeDir() }, null, 2) : accountsPath());
      return 0;
    default:
      return fail(`Unknown command: ${command}\nRun 'cfaccounts --help' for usage.`, 2);
  }
}

main()
  .then((code) => {
    process.exitCode = code ?? 0;
  })
  .catch((e) => {
    if (e.message === "cancelled") {
      console.error(ui.warn("Cancelled."));
      process.exitCode = 130;
      return;
    }
    console.error(ui.fail(e.message));
    process.exitCode = 1;
  });
