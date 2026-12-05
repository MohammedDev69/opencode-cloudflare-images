// OpenAI-compatible image bridge -> Cloudflare Workers AI.
//
//   POST /v1/images/generations  { model?, prompt, steps? }
//     -> { created, data: [ { b64_json } ] }
//
// Auth: Authorization: Bearer <AUTH_TOKEN>   (env secret, set at deploy time)
//
// Multiple Cloudflare accounts: env.CF_ACCOUNTS = JSON [{ account_id, token }, ...].
// Each request walks the list; a quota / rate-limit / auth error on one account
// falls through to the next, so the free 10,000 Neurons/day of every account add up.
const ALLOWED = new Set([
  "@cf/black-forest-labs/flux-2-klein-9b",
  "@cf/black-forest-labs/flux-2-klein-4b",
  "@cf/black-forest-labs/flux-1-schnell",
  "@cf/black-forest-labs/flux-2-dev",
  "@cf/leonardo/phoenix-1.0",
  "@cf/leonardo/lucid-origin",
]);
const DEFAULT_MODEL = "@cf/black-forest-labs/flux-2-klein-9b";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "POST" || !url.pathname.endsWith("/images/generations")) {
      return json({ error: { message: "not found" } }, 404);
    }
    const key = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!env.AUTH_TOKEN || key !== env.AUTH_TOKEN) {
      return json({ error: { message: "unauthorized" } }, 401);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: { message: "invalid json body" } }, 400);
    }
    const prompt = typeof body.prompt === "string" ? body.prompt : "";
    if (!prompt) return json({ error: { message: "prompt is required" } }, 400);

    const model = ALLOWED.has(body.model) ? body.model : DEFAULT_MODEL;
    const steps = clamp(Number(body.steps ?? body.n_steps ?? body.num_inference_steps ?? 25), 1, 50);

    const accounts = parseAccounts(env);
    if (!accounts.length) return json({ error: { message: "no Cloudflare accounts configured" } }, 500);

    let lastError = "all accounts failed";
    let tried = 0;
    for (const account of accounts) {
      tried++;
      const r = await generate(account, model, prompt, steps);
      if (r.b64) {
        return json({ created: Math.floor(Date.now() / 1000), data: [{ b64_json: r.b64 }] });
      }
      lastError = r.error;
      if (!r.retryable) break; // a real request error: don't burn the other accounts
    }
    return json({ error: { message: `[tried ${tried}/${accounts.length}] ${lastError}` } }, 502);
  },
};

async function generate(account, model, prompt, steps) {
  const target = `https://api.cloudflare.com/client/v4/accounts/${account.account_id}/ai/run/${model}`;
  const auth = { Authorization: `Bearer ${account.token}` };
  let res;
  try {
    if (model.includes("flux-2")) {
      // FLUX.2 takes multipart/form-data; the other models take JSON.
      const form = new FormData();
      form.set("prompt", prompt);
      form.set("steps", String(steps));
      res = await fetch(target, { method: "POST", headers: auth, body: form });
    } else {
      res = await fetch(target, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, steps }),
      });
    }
  } catch (e) {
    return { retryable: true, error: "network: " + String(e).slice(0, 140) };
  }

  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  const b64 = data?.result?.image;
  if (res.ok && b64) return { b64 };

  const message = data?.errors?.[0]?.message || text.slice(0, 200);
  const retryable =
    res.status === 429 ||
    res.status === 401 ||
    res.status === 403 ||
    res.status >= 500 ||
    /free allocation|neuron|rate.?limit|too many/i.test(message);
  return { retryable, error: `(${res.status}) ${message}` };
}

function parseAccounts(env) {
  if (env.CF_ACCOUNTS) {
    try {
      const arr = JSON.parse(env.CF_ACCOUNTS);
      const norm = arr
        .map((a) => ({
          account_id: a.account_id || a.accountId || a.id,
          token: a.token || a.api_token || a.apiToken,
        }))
        .filter((a) => a.account_id && a.token);
      if (norm.length) return norm;
    } catch {}
  }
  if (env.CF_ACCOUNT_ID && env.CF_API_TOKEN) {
    return [{ account_id: env.CF_ACCOUNT_ID, token: env.CF_API_TOKEN }];
  }
  return [];
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

function clamp(n, lo, hi) {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : lo;
}
