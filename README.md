<div align="center">

# opencode-cloudflare-images

**Free, high-quality AI image generation for OpenCode, powered by Cloudflare Workers AI.**

A tiny OpenAI-compatible bridge Worker + a CLI that spreads the daily free quota across as many Cloudflare accounts as you want.

![license](https://img.shields.io/badge/license-MIT-blue)
![node](https://img.shields.io/badge/node-%3E%3D18-brightgreen)
![Cloudflare Workers AI](https://img.shields.io/badge/Cloudflare-Workers%20AI-orange)

</div>

---

## Why this exists

OpenCode's `generate_image` tool speaks the **OpenAI images API** (`POST /v1/images/generations`). But Cloudflare Workers AI:

- has **no** OpenAI-compatible images endpoint (calling `/ai/v1/images/generations` returns `No route for that URI`), and
- has **no** built-in OpenCode provider for its image models.

On top of that, OpenCode's chat-only provider package (`@opencode/ai/providers/openai-compatible`) has **no image API**, so pointing a provider at Cloudflare fails with `has no image API opencode can call`.

This project fills both gaps:

1. A **Cloudflare Worker** that exposes the exact OpenAI images shape and forwards to Workers AI.
2. A **CLI** (`cfaccounts`) that registers Cloudflare accounts and **rotates** over them, so the free 10,000 Neurons/day of every account is used before you ever pay.

Result: ask **any** model in OpenCode to generate an image, and it lands on Cloudflare for free.

## How it works

```
┌──────────────────────┐    OpenAI images API          ┌─────────────────────────┐
│  OpenCode            │  POST /v1/images/generations  │  Cloudflare Worker      │
│  generate_image      │ ────────────────────────────► │  "cf-image-bridge"      │
│  model: cfimages/…   │ ◄──────────────────────────── │  rotates over accounts  │
└──────────────────────┘     { b64_json }              └────────────┬────────────┘
                                                                     │ Bearer <token>
                                                        ┌────────────▼────────────┐
                                                        │  Cloudflare Workers AI   │
                                                        │  account #1 … account #N │
                                                        └──────────────────────────┘
```

When one account runs out of its daily Neurons, the Worker **falls through to the next** automatically — no client changes, ever.

## Features

| | |
|---|---|
| 💸 **Free** | 10,000 Neurons/day per Cloudflare account, no credit card |
| 🔁 **Multi-account rotation** | Add accounts; they are used round-robin with automatic failover |
| 🧩 **Zero OpenCode friction** | Any agent/model uses images automatically via one config line |
| 🛠️ **CLI managed** | `cfaccounts add` verifies a token, stores it and redeploys in one step |
| 🎨 **6 models** | FLUX.2 klein 9B/4B, FLUX.2 dev, FLUX.1 schnell, Leonardo Phoenix/Lucid |

## Models & daily limits

Free quota is **10,000 Neurons per account per day**, shared by all models. Estimates at 1024×1024 (official Cloudflare rates):

| Model id | Neurons | ≈ images / day / account | Notes |
|---|---|---|---|
| `@cf/black-forest-labs/flux-1-schnell` | 4.80/tile + 9.60/step | **~170** | fastest, lower fidelity |
| `@cf/black-forest-labs/flux-2-klein-4b` | 5.37 in + 26.05 out /tile | **~95** | best balance (recommended default) |
| `@cf/black-forest-labs/flux-2-klein-9b` | 1363.64 / first MP | **~7** | highest quality |
| `@cf/black-forest-labs/flux-2-dev` | 18.75 in + 37.50 out /tile/step | varies | strong, step-priced |
| `@cf/leonardo/phoenix-1.0` | 530/tile + 10/step | ~4 | Leonardo |
| `@cf/leonardo/lucid-origin` | 636/tile + 12/step | ~4 | Leonardo |

> Add **N** accounts and multiply these numbers by N. Stock images are never the bottleneck again.

## Quick start

### 1. Get Cloudflare credentials

In the Cloudflare dashboard → **My Profile → API Tokens → Create Token → Custom token**, create:

| Purpose | Permission | Used for |
|---|---|---|
| **Deploy** | Account · _Workers Scripts_ · **Edit** | uploading the Worker |
| **Generate** (per account) | Account · _Workers AI_ · **Read** | calling image models |

Note the **Account ID** (right sidebar of the dashboard). On the *hosting* account one token can carry both permissions.

### 2. Clone into your OpenCode config folder

```bash
git clone https://github.com/MohammedDev69/opencode-cloudflare-images \
  ~/.config/opencode/cf-bridge
```

### 3. Configure the deploy account

```bash
cd ~/.config/opencode/cf-bridge
cp examples/bridge.config.json bridge.config.json
# edit bridge.config.json: deployAccount, deployToken, authToken
```

`authToken` is any random string your OpenCode client will send. If you leave it empty, `deploy.mjs` generates one and prints it.

### 4. Install the CLI

```bash
cd cli
npm link        # exposes the global `cfaccounts` command
```

### 5. Add a Cloudflare account (verifies + deploys)

```bash
cfaccounts add <ACCOUNT_ID>            # prompts for the Workers AI:Read token
```

That single command **verifies the token against Workers AI, writes `accounts.json`, and redeploys the bridge**. Add more accounts the same way; the quota stacks.

### 6. Save the client key

```bash
# value = the authToken from bridge.config.json
echo "cfb_xxxxxxxxxxxxxxxxxxxxxxxx" > ~/.config/opencode/cf-bridge.key
```

### 7. Point OpenCode at the bridge

Merge [`examples/opencode.jsonc`](examples/opencode.jsonc) into your `~/.config/opencode/opencode.jsonc`. The two essential parts:

```jsonc
{
  "providers": {
    "cfimages": {
      "name": "Cloudflare Images",
      // /images is REQUIRED — the plain openai-compatible package has no image API
      "package": "@opencode/ai/providers/openai-compatible/images",
      "settings": {
        "baseURL": "https://cf-image-bridge.YOUR-SUBDOMAIN.workers.dev/v1",
        "apiKey": "{file:~/.config/opencode/cf-bridge.key}"
      },
      "models": {
        "flux-2-klein-4b": {
          "modelID": "@cf/black-forest-labs/flux-2-klein-4b",
          "type": "image",
          "capabilities": { "input": ["text"], "output": ["image"] }
        }
      }
    }
  },

  // Makes EVERY model/agent use Cloudflare for image generation.
  "experimental": {
    "image_generate": { "model": "cfimages/flux-2-klein-4b" }
  }
}
```

Restart OpenCode, then just ask any model to *"generate an image of …"*. To change the model or the daily budget, edit the single `experimental.image_generate.model` line.

## CLI reference — `cfaccounts`

```
cfaccounts <command> [account-id] [token] [options]
```

| Command | Description |
|---|---|
| `list` / `ls` | Accounts in use, masked token, total free Neurons/day |
| `add <account-id> [token]` | Verify token → append → redeploy the bridge |
| `remove <ref>` / `rm` | Remove by number or id, then redeploy |
| `test [ref]` | Verify one account token (or `--all`) |
| `deploy` | Redeploy the bridge with the current accounts |
| `path` | Print the `accounts.json` path |
| `help [command]` | Help |

**Options:** `-l/--label <name>` · `--no-deploy` · `--force` · `-y/--yes` · `-j/--json` · `-h/--help` · `-v/--version`

```bash
cfaccounts list
cfaccounts add 1a2b3c4d5e6f...                     # hidden prompt for the token
echo cfat_xxx | cfaccounts add 9f8e7d... --label second
cfaccounts test --all
cfaccounts remove 2 --yes
cfaccounts deploy
```

`add`/`test` call Cloudflare's model search endpoint, which spends **no** Neurons.

## Repository layout

```
opencode-cloudflare-images/
├─ worker.js               # the bridge (OpenAI images API -> Workers AI)
├─ deploy.mjs              # uploads worker.js + its bindings
├─ cli/                    # the `cfaccounts` package
│  ├─ bin/cfaccounts.js
│  ├─ lib/accounts.js      # accounts.json + token verification
│  └─ test/selfcheck.js
├─ examples/
│  ├─ bridge.config.json   # deploy account, deploy token, client authToken
│  ├─ accounts.json        # generation accounts (managed by the CLI)
│  └─ opencode.jsonc       # provider + image_generate config
├─ bridge.config.json      # (gitignored) your real deploy config
└─ accounts.json           # (gitignored) your real accounts
```

## Security

- **No secrets are committed.** `bridge.config.json`, `accounts.json`, `*.key` and `.env*` are all gitignored. Only `examples/` contain placeholders.
- Tokens are stored in plain text on **your** machine (`bridge.config.json`, `accounts.json`). Treat those files as secrets.
- The public Worker is protected by the `authToken` bearer check — requests without it get `401`.
- The bridge only forwards to a fixed allow-list of models.

## Notes & caveats

- **Multiple accounts:** creating accounts to multiply a free tier may conflict with Cloudflare's terms of service. Use at your own discretion.
- **Paid alternative:** the Workers Paid plan ($5/mo) removes the cap entirely at $0.011 / 1,000 Neurons (≈ 950 klein-4b images per dollar).
- FLUX.2 models take `multipart/form-data`; the others take JSON — the Worker handles this automatically.
- The free allocation resets daily at **00:00 UTC**.

## License

[MIT](LICENSE) © MohammedDev69
