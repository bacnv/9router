/**
 * Misc usage handlers (iFlow, Ollama, GLM, Vercel AI Gateway, Qoder)
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { U } from "./shared.js";

export { getGlmUsage } from "./glm.js";


/**
 * iFlow Usage
 */
export async function getIflowUsage(accessToken) {
  try {
    // iFlow may have usage endpoint
    return { message: "iFlow connected. Usage tracked per request." };
  } catch (error) {
    return { message: "Unable to fetch iFlow usage." };
  }
}

const OLLAMA_LIMIT_WINDOWS = {
  session: "Session (5h)",
  weekly: "Weekly (7d)",
  monthly: "Monthly",
};

/**
 * Per-model request counts for one Ollama connection since `since`, busiest
 * first, capped so a wide model list cannot wall the quota card.
 * Returns [] on any failure — a missing breakdown must not sink the whole row.
 *
 * @param {string|undefined} connectionId
 * @param {string|undefined} since ISO timestamp from the API window
 */
async function ollamaModelsByRequests(connectionId, since) {
  if (!connectionId || !since) return [];
  try {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    const rows = db.all(
      `SELECT model, COUNT(*) AS n FROM usageHistory
        WHERE provider = 'ollama' AND connectionId = ? AND timestamp >= ?
        GROUP BY model ORDER BY n DESC LIMIT 8`,
      [connectionId, since]
    );
    return rows
      .map((r) => ({ name: r.model, requestCount: Number(r.n) }))
      .filter((r) => r.name && Number.isFinite(r.requestCount) && r.requestCount > 0);
  } catch {
    return [];
  }
}

function addUtcMonths(date, months) {
  const total = date.getUTCMonth() + months;
  const year = date.getUTCFullYear() + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(
    year, month, Math.min(date.getUTCDate(), lastDay),
    date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(),
  ));
}

// Free plan: "usage resets monthly from the date you signed up" (ollama.com/pricing).
function nextMonthlyResetFromSignup(createdAt, now = new Date()) {
  const anchor = new Date(createdAt);
  if (Number.isNaN(anchor.getTime())) return null;
  const elapsedMonths = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12
    + (now.getUTCMonth() - anchor.getUTCMonth());
  for (let i = Math.max(0, elapsedMonths); i <= elapsedMonths + 1; i++) {
    const candidate = addUtcMonths(anchor, i);
    if (candidate > now) return candidate.toISOString();
  }
  return null;
}

// Ollama Cloud migrated the active quota limits from /api/usage to /api/balance;
// /api/usage now only reports activity. Returns {} on any failure — a missing
// balance must not sink the usage row.
async function ollamaBalanceQuotas(apiKey, proxyOptions) {
  let balanceData = null;
  try {
    const res = await proxyAwareFetch(OLLAMA_BALANCE_URL, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
    }, proxyOptions);
    if (res?.ok) balanceData = await res.json();
  } catch {
    return {};
  }
  if (!balanceData) return {};

  const quotas = {};
  const inc = balanceData?.included;

  if (inc?.session) {
    const rem = Number(inc.session.remaining_percent);
    const remPct = Number.isFinite(rem) ? Math.max(0, Math.min(100, rem)) : 100;
    quotas["Session (5h)"] = {
      used: Math.round((100 - remPct) * 100) / 100,
      total: 100,
      remainingPercentage: remPct,
      resetAt: inc.session.resets_at || null,
      unlimited: false,
    };
  }
  if (inc?.weekly) {
    const rem = Number(inc.weekly.remaining_percent);
    const remPct = Number.isFinite(rem) ? Math.max(0, Math.min(100, rem)) : 100;
    quotas["Weekly (7d)"] = {
      used: Math.round((100 - remPct) * 100) / 100,
      total: 100,
      remainingPercentage: remPct,
      resetAt: inc.weekly.resets_at || null,
      unlimited: false,
    };
  }
  if (inc?.allowance_usd !== undefined && inc?.balance_usd !== undefined) {
    const allowance = Number(inc.allowance_usd) || 0;
    const balance = Number(inc.balance_usd) || 0;
    const used = Math.max(0, Math.round((allowance - balance) * 100) / 100);
    const remPct = allowance > 0 ? Math.round((balance / allowance) * 10000) / 100 : 0;
    quotas["Allowance ($)"] = {
      used,
      total: allowance,
      remainingPercentage: remPct,
      resetAt: inc.period?.until || null,
      unlimited: false,
      unit: "USD",
    };
  }
  if (Number(balanceData?.purchased?.balance_usd) > 0) {
    quotas["Purchased Credits"] = {
      used: 0,
      total: Number(balanceData.purchased.balance_usd),
      remainingPercentage: 100,
      isCreditBalance: true,
      currency: "$",
    };
  }
  return quotas;
}

/**
 * Ollama Cloud Usage
 *
 * GET https://ollama.com/api/usage — request counts only. Ollama removed the
 *   `limits.<window>.usage` ratios this used to read, so there is no
 *   percentage left to draw a limit bar from: the response is now
 *   {range, granularity, totals:{request_count}, buckets:[…]} and nothing else.
 *   What is reported instead is the request_count total for the window, marked
 *   unlimited so the UI shows a count rather than a bogus "0% used" bar.
 * POST https://ollama.com/api/me — plan label (fail-open).
 * Auth: Authorization: Bearer <apiKey>
 *
 * Ollama meters usage in tokens/credits against a monthly allowance (Pro $60,
 * Max $300, resetting on the subscription date), but exposes no endpoint that
 * reports the consumed share — /api/me carries Plan and CreatedAt only. The
 * signup-date reset is still derived and shown, since the allowance does reset
 * then even though the amount spent is not knowable from here.
 */
const OLLAMA_ME_URL = "https://ollama.com/api/me";
const OLLAMA_BALANCE_URL = "https://ollama.com/api/balance";

export async function getOllamaUsage(apiKey, providerSpecificData, proxyOptions = null, connectionId = null) {
  if (!apiKey) {
    return { message: "Ollama Cloud API key not available." };
  }

  try {
    const response = await proxyAwareFetch("https://ollama.com/api/usage?range=30d", {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
    }, proxyOptions);

    if (response?.status === 401 || response?.status === 403) {
      return { message: "Ollama Cloud API key invalid or expired." };
    }

    if (response && !response.ok) {
      return { message: `Ollama Cloud usage API error (${response.status}).` };
    }

    let data;
    try {
      data = response ? await response.json() : null;
    } catch {
      return { message: "Ollama Cloud usage response was not JSON." };
    }

    // Best-effort plan label from /api/me
    const me = await proxyAwareFetch(OLLAMA_ME_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
        "Content-Length": "0",
      },
    }, proxyOptions).then((r) => (r && r.ok ? r.json() : null)).catch(() => null);

    const planRaw = typeof me?.Plan === "string" ? me.Plan : "";
    const plan = planRaw
      ? planRaw.charAt(0).toUpperCase() + planRaw.slice(1).toLowerCase()
      : "Ollama Cloud";

    const monthlyResetAt = me?.CreatedAt ? nextMonthlyResetFromSignup(me.CreatedAt) : null;

    const label = data?.range === "24h"
      ? OLLAMA_LIMIT_WINDOWS.session
      : data?.range === "7d"
        ? OLLAMA_LIMIT_WINDOWS.weekly
        : OLLAMA_LIMIT_WINDOWS.monthly;

    // /api/usage only reports activity counts now; the live quota limits moved
    // to /api/balance, so a response without totals is the tell to go there.
    const requestCount = Number(data?.totals?.request_count);
    if (!Number.isFinite(requestCount)) {
      const balanceQuotas = await ollamaBalanceQuotas(apiKey, proxyOptions);
      if (Object.keys(balanceQuotas).length > 0) {
        return { plan, quotas: balanceQuotas };
      }
      return {
        plan,
        message: "Ollama Cloud did not report quota data for this connection.",
        quotas: {},
      };
    }

    // Ollama reports a count, not a ceiling — there is no denominator left to
    // draw a percentage against, so mark it unlimited and let the table show
    // the raw count instead of a meaningless 0% bar.
    //
    // The breakdown is per model rather than per day: /api/usage only buckets by
    // time (group_by=model is rejected with a 400), and a month of daily rows is
    // unreadable. usageHistory records the model on every request, so count from
    // there. It drifts a few percent below the API total — calls that never
    // reached this gateway, plus rows older than retention — so the API figure
    // stays the headline and only the split comes from local history.
    const quotas = {
      [label]: {
        used: requestCount,
        total: 0,
        resetAt: monthlyResetAt,
        unlimited: true,
        models: await ollamaModelsByRequests(connectionId, data?.from),
      },
    };

    return { plan, quotas };
  } catch (error) {
    return { message: `Ollama Cloud error: ${error.message}` };
  }
}



// Vercel credits replies carry USD decimal strings (or a number); null stays null
// (token_pass.remaining is null when the gateway cannot read it right now).
function parseUsd(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function remainingPercent(left, total) {
  if (!(total > 0)) return 0;
  return Math.max(0, Math.min(100, Math.round((left / total) * 100)));
}

/**
 * Vercel AI Gateway usage — AI Gateway credit balance + Token Pass state
 *
 * GET /v1/credits returns:
 *   { balance, total_used,
 *     token_pass: null | { granted?, remaining, resets_at,
 *       window: null | { limit, used, started_at, resets_at } } }  (USD strings)
 *
 * Rows: "Token Pass" (monthly allowance, when a pass is active), "Token Pass (5h)"
 * (the $5 plan's fixed 5-hour window), "Credit balance" (AI Gateway credits) and
 * "Used (USD)" (lifetime AI Gateway spend, uncapped).
 * A Token Pass-scoped key is refused /v1/credits; the coding-agent credits route
 * (scopedUrl) returns the same payload to it.
 *
 * Docs: https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api#check-credit-balance
 */
export async function getVercelAiGatewayUsage(apiKey, proxyOptions = null) {
  if (!apiKey) {
    return { message: "Vercel AI Gateway API key not available." };
  }

  const { url: creditsUrl, scopedUrl } = U("vercel-ai-gateway");
  const fetchCredits = (url) => proxyAwareFetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
  }, proxyOptions);

  try {
    let response = await fetchCredits(creditsUrl);
    // A Token Pass-scoped key gets a 403 on every non-Token-Pass endpoint; its
    // pass state is still readable on the coding-agent credits route.
    if (response.status === 403 && scopedUrl) {
      const scoped = await fetchCredits(scopedUrl);
      if (scoped.ok) response = scoped;
    }

    if (response.status === 401) {
      return { message: "Vercel AI Gateway API key invalid or expired." };
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      const trimmed = errorText ? `: ${errorText.slice(0, 200)}` : "";
      return { message: `Vercel AI Gateway credits API error (${response.status})${trimmed}` };
    }

    const data = await response.json();

    // Vercel returns numeric strings; coerce safely.
    const balance = parseUsd(data?.balance) ?? 0;
    const totalUsed = parseUsd(data?.total_used) ?? 0;
    const pass = data?.token_pass && typeof data.token_pass === "object" ? data.token_pass : null;

    const quotas = {};
    let plan = "Pay-as-you-go";
    let message = null;

    if (pass) {
      plan = "Token Pass";
      const remaining = parseUsd(pass.remaining);
      const win = pass.window && typeof pass.window === "object" ? pass.window : null;
      const winLimit = win ? parseUsd(win.limit) : null;
      // Gateway replies include the monthly grant; docs samples omit it, and a
      // $5-plan 5-hour window limit is 20% of the grant (5 × limit).
      const granted = parseUsd(pass.granted) ?? (winLimit > 0 ? winLimit * 5 : null);

      if (remaining === null) {
        message = "Token Pass balance is temporarily unavailable.";
      } else if (granted > 0) {
        quotas["Token Pass"] = {
          used: Math.max(0, granted - remaining),
          total: granted,
          remainingPercentage: remainingPercent(remaining, granted),
          resetAt: pass.resets_at || null,
          unlimited: false,
          unit: "USD",
        };
      } else {
        // No grant to measure against: show what is left without inventing a total.
        quotas["Token Pass"] = {
          used: 0,
          total: remaining,
          remainingPercentage: 100,
          resetAt: pass.resets_at || null,
          isCreditBalance: true,
          currency: "USD",
        };
      }

      if (win && winLimit > 0) {
        const winUsed = parseUsd(win.used) ?? 0;
        quotas["Token Pass (5h)"] = {
          used: winUsed,
          total: winLimit,
          remainingPercentage: remainingPercent(winLimit - winUsed, winLimit),
          resetAt: win.resets_at || null,
          unlimited: false,
          unit: "USD",
        };
      }
    }

    if (balance > 0) {
      quotas["Credit balance"] = {
        used: 0,
        total: balance,
        remainingPercentage: 100,
        isCreditBalance: true,
        currency: "USD",
      };
    }

    if (totalUsed > 0) {
      quotas["Used (USD)"] = {
        used: totalUsed,
        total: 0,
        remaining: 0,
        remainingPercentage: 100,
        unlimited: true,
      };
    }

    if (Object.keys(quotas).length === 0) {
      return {
        plan,
        message: message || "Vercel AI Gateway connected. No credit allocation found (BYOK or unfunded account).",
        quotas: {},
      };
    }

    return { plan, ...(message ? { message } : {}), quotas };
  } catch (error) {
    return { message: `Vercel AI Gateway error: ${error.message}` };
  }
}

export async function getCharmUsage(apiKey, proxyOptions = null) {
  if (!apiKey) return { message: "Charm API key not available." };

  try {
    const response = await proxyAwareFetch(U("charm").url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
    }, proxyOptions);

    if (response.status === 401 || response.status === 403) {
      return { message: "Charm API key invalid or expired." };
    }
    if (!response.ok) {
      return { message: `Charm credits API error (${response.status}).` };
    }

    const data = await response.json().catch(() => null);
    const balance = Number(data?.balance);
    if (!Number.isFinite(balance) || balance < 0) {
      return { message: "Charm credits response did not contain a valid balance." };
    }

    // Credit-balance shape, matching getDeepseekUsage: `total` IS the balance
    // (QuotaTable renders it), and isCreditBalance switches the row to currency
    // display rather than a percentage bar.
    return {
      plan: "Charm",
      quotas: {
        "Balance (Hypercredits)": {
          used: 0,
          total: balance,
          remaining: balance,
          remainingPercentage: balance > 0 ? 100 : 0,
          resetAt: null,
          isCreditBalance: true,
          currency: "Hypercredits",
        },
      },
    };
  } catch (error) {
    return { message: `Charm error: ${error.message}` };
  }
}

export async function getQoderUsage(accessToken, proxyOptions = null, providerId = "qoder") {
  if (!accessToken) {
    return { message: "Qoder usage unavailable: no access token" };
  }
  try {
    const response = await proxyAwareFetch(
      U(providerId).url,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
      },
      proxyOptions,
    );
    if (!response.ok) {
      return { message: `Qoder connected. Usage fetch returned ${response.status}.` };
    }
    const body = await response.json().catch(() => null);
    if (!body) {
      return { message: "Qoder connected. Usage response was not JSON." };
    }
    // Quota records live under `quotas`; scalar metadata
    // (totalUsagePercentage, isQuotaExceeded, expiresAt) are surfaced as
    // siblings so the dashboard parser doesn't try to render them as rows.
    const userQuota = body.userQuota || {};
    const orgQuota = body.orgResourcePackage || {};
    // Add-on credits (free grants / promos). Qoder emits this block only when
    // the account actually holds a grant — an account that never redeemed one,
    // or consumed it, omits the key entirely. Verified against both regions:
    // qoder CN returns it (e.g. 2200 total) after redeeming the free-credit
    // promo, while an intl account without a grant has no such key. Gating on
    // total > 0 keeps the intl/no-grant shape byte-identical to before.
    const addOnQuota = body.addOnQuota || {};
    const addOnTotal = Number(addOnQuota.total) || 0;
    // Qoder publishes a single absolute reset timestamp (`expiresAt` in ms);
    // surface it on every quota record as ISO so the table can render
    // "resets at" alongside used/total. 253402214400000 (9999-12-31T00:00:00Z)
    // is Qoder's "never expires" sentinel, returned by both regions for
    // open-ended plans — rendering a reset date in the year 9999 is noise, so
    // flag it instead and let the tracker word it as "Never expires".
    const expiresAtMs = Number.isFinite(Number(body.expiresAt)) && Number(body.expiresAt) > 0
      ? Number(body.expiresAt)
      : null;
    const NO_RESET_SENTINEL_MS = 253402214400000;
    const neverExpires = expiresAtMs === NO_RESET_SENTINEL_MS;
    const resetAt = expiresAtMs && !neverExpires ? new Date(expiresAtMs).toISOString() : null;
    const quotas = {
      user: {
        total: Number(userQuota.total) || 0,
        used: Number(userQuota.used) || 0,
        remaining: Number(userQuota.remaining) || 0,
        unit: userQuota.unit || "credits",
        resetAt,
        neverExpires,
      },
      organization: {
        total: Number(orgQuota.total) || 0,
        used: Number(orgQuota.used) || 0,
        remaining: Number(orgQuota.remaining) || 0,
        unit: orgQuota.unit || "credits",
        resetAt,
        neverExpires,
      },
    };
    if (addOnTotal > 0) {
      quotas.addOn = {
        total: addOnTotal,
        used: Number(addOnQuota.used) || 0,
        remaining: Number(addOnQuota.remaining) || 0,
        unit: addOnQuota.unit || "credits",
        // The add-on block carries no expiry of its own in this API. Qoder's
        // web console lists every redeemed resource package with its own
        // deadline (check-in bonuses do expire, typically ~30 days), but
        // openapi only exposes the account-level `expiresAt` sentinel above,
        // which describes the plan, not the grants — reusing it here would
        // advertise "never expires" for credits that actually expire. So
        // leave the reset date unset and let the row link to Qoder's own
        // usage page (detailUrl) where the per-package dates live.
        resetAt: null,
        neverExpires: false,
        detailUrl: addOnQuota.detailUrl || null,
      };
    }
    return {
      quotas,
      totalUsagePercentage: Number(body.totalUsagePercentage) || 0,
      isQuotaExceeded: !!body.isQuotaExceeded,
      expiresAt: expiresAtMs,
    };
  } catch (error) {
    return { message: `Qoder connected. Unable to fetch usage: ${error.message}` };
  }
}
