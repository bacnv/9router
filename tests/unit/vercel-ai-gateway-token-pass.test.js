// Vercel Token Pass (vercel.com/docs/ai-gateway/token-pass): a monthly allowance
// on nine featured open-weight models. This pins the fork's integration points:
// credits parsing, quota UI flags, model capabilities/pricing, error
// classification, retry veto, scoped-key validation fallback and param strip.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));
vi.mock("@/models", () => ({ getProviderNodeById: vi.fn() }));
vi.mock("next/server", () => ({
  NextResponse: { json: (body, init = {}) => Response.json(body, init) },
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";
import { PROVIDER_MODELS } from "../../open-sse/config/providerModels.js";
import { checkFallbackError } from "../../open-sse/services/accountFallback.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { stripUnsupportedParams } from "../../open-sse/translator/concerns/paramSupport.js";
import { POST } from "../../src/app/api/providers/validate/route.js";

const CREDITS_URL = "https://ai-gateway.vercel.sh/v1/credits";
const SCOPED_CREDITS_URL = "https://ai-gateway.vercel.sh/coding-agent/v1/credits";
const VALIDATE_URL = "https://ai-gateway.vercel.sh/v1/models";
const SCOPED_MODELS_URL = "https://ai-gateway.vercel.sh/coding-agent/v1/models";

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const usage = (apiKey = "vck_test") =>
  getUsageForProvider({ provider: "vercel-ai-gateway", apiKey });

describe("getUsageForProvider(vercel-ai-gateway) — Token Pass credits", () => {
  beforeEach(() => vi.clearAllMocks());

  it("GETs /v1/credits with the API key as Bearer", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ balance: "0", total_used: "0", token_pass: null }));
    await usage();
    expect(proxyAwareFetch.mock.calls[0][0]).toBe(CREDITS_URL);
    expect(proxyAwareFetch.mock.calls[0][1].headers.Authorization).toBe("Bearer vck_test");
  });

  it("maps an active pass with a 5-hour window to monthly + window rows", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({
      balance: "12.50",
      total_used: "40.00",
      token_pass: {
        granted: "5.00",
        remaining: "3.75",
        resets_at: "2027-01-01T00:00:00Z",
        window: { limit: "1.00", used: "0.40", started_at: "2026-12-30T10:00:00Z", resets_at: "2026-12-30T15:00:00Z" },
      },
    }));
    const result = await usage();
    expect(result.plan).toBe("Token Pass");
    expect(result.quotas["Token Pass"]).toMatchObject({
      used: 1.25, total: 5, remainingPercentage: 75, resetAt: "2027-01-01T00:00:00Z", unit: "USD", unlimited: false,
    });
    expect(result.quotas["Token Pass (5h)"]).toMatchObject({
      used: 0.4, total: 1, remainingPercentage: 60, resetAt: "2026-12-30T15:00:00Z", unit: "USD", unlimited: false,
    });
    expect(result.quotas["Credit balance"]).toMatchObject({ total: 12.5, isCreditBalance: true, currency: "USD" });
    expect(result.quotas["Used (USD)"]).toMatchObject({ used: 40, unlimited: true });
  });

  it("shows only the monthly row when the pass has no 5-hour window (Plus)", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({
      balance: "0", total_used: "0",
      token_pass: { granted: "40.00", remaining: "40.00", resets_at: "2027-01-31T00:00:00Z", window: null },
    }));
    const result = await usage();
    expect(Object.keys(result.quotas)).toEqual(["Token Pass"]);
    expect(result.quotas["Token Pass"].remainingPercentage).toBe(100);
  });

  it("infers the monthly grant as 5× the window limit when `granted` is omitted", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({
      balance: "0", total_used: "0",
      token_pass: { remaining: "4.00", resets_at: "2027-01-01T00:00:00Z", window: { limit: "1.00", used: "0", resets_at: "2026-12-30T15:00:00Z" } },
    }));
    const result = await usage();
    expect(result.quotas["Token Pass"]).toMatchObject({ used: 1, total: 5, remainingPercentage: 80 });
  });

  it("reports an unreadable remaining balance instead of guessing", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({
      balance: "0", total_used: "0",
      token_pass: { remaining: null, resets_at: "2027-01-01T00:00:00Z", window: null },
    }));
    const result = await usage();
    expect(result.quotas).toEqual({});
    expect(result.message).toBe("Token Pass balance is temporarily unavailable.");
  });

  it("falls back to the pay-as-you-go balance when there is no pass", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ balance: "7.25", total_used: "0", token_pass: null }));
    const result = await usage();
    expect(result.plan).toBe("Pay-as-you-go");
    expect(result.quotas["Credit balance"]).toMatchObject({ total: 7.25, isCreditBalance: true, currency: "USD" });
    expect(result.quotas["Token Pass"]).toBeUndefined();
  });

  it("says so when there is neither a pass nor a balance", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ balance: "0", total_used: "0", token_pass: null }));
    const result = await usage();
    expect(result.quotas).toEqual({});
    expect(result.message).toContain("No credit allocation found");
  });

  it("retries the coding-agent credits route for a Token Pass-scoped key (403 on /v1/credits)", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({ error: "forbidden" }, 403))
      .mockResolvedValueOnce(jsonResponse({
        balance: "0", total_used: "0",
        token_pass: { granted: "5.00", remaining: "5.00", resets_at: "2027-01-01T00:00:00Z", window: null },
      }));
    const result = await usage();
    expect(proxyAwareFetch.mock.calls.map((c) => c[0])).toEqual([CREDITS_URL, SCOPED_CREDITS_URL]);
    expect(proxyAwareFetch.mock.calls[1][1].headers.Authorization).toBe("Bearer vck_test");
    expect(result.plan).toBe("Token Pass");
  });

  it("maps 401 to an invalid-key message", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401));
    expect(await usage()).toEqual({ message: "Vercel AI Gateway API key invalid or expired." });
  });

  it("requires a key", async () => {
    expect(await usage("")).toEqual({ message: "Vercel AI Gateway API key not available." });
  });
});

describe("parseQuotaData forwards Vercel row flags to QuotaTable", () => {
  it("keeps unit/unlimited/isCreditBalance/currency and explicit remainingPercentage", () => {
    const rows = parseQuotaData("vercel-ai-gateway", {
      quotas: {
        "Token Pass": { used: 1.25, total: 5, remainingPercentage: 75, unit: "USD", unlimited: false },
        "Credit balance": { used: 0, total: 12.5, remainingPercentage: 100, isCreditBalance: true, currency: "USD" },
        "Used (USD)": { used: 40, total: 0, remainingPercentage: 100, unlimited: true },
      },
    });
    expect(rows).toEqual([
      { name: "Token Pass", used: 1.25, total: 5, resetAt: null, remainingPercentage: 75, unlimited: false, isCreditBalance: undefined, currency: undefined, unit: "USD" },
      { name: "Credit balance", used: 0, total: 12.5, resetAt: null, remainingPercentage: 100, unlimited: undefined, isCreditBalance: true, currency: "USD", unit: undefined },
      { name: "Used (USD)", used: 40, total: 0, resetAt: null, remainingPercentage: 100, unlimited: true, isCreditBalance: undefined, currency: undefined, unit: undefined },
    ]);
  });
});

describe("Token Pass featured model metadata", () => {
  const FEATURED = [
    "deepseek/deepseek-v4.1-flash",
    "deepseek/deepseek-v4.1-flash-1017",
    "deepseek/deepseek-v4.1-flash-1214",
    "zai/glm-5.3",
    "zai/glm-5.3-flash",
    "zai/glm-5.4",
    "moonshotai/kimi-k3",
    "moonshotai/kimi-k3.1-pro",
    "amazon/ergo-1.0",
  ];

  it("lists all nine featured models in the registry", () => {
    const ids = PROVIDER_MODELS["vercel-ai-gateway"].map((m) => m.id || m);
    expect(new Set(ids)).toEqual(new Set(FEATURED));
  });

  it("resolves per-model capabilities and thinking levels", () => {
    expect(getCapabilitiesForModel("vercel-ai-gateway", "deepseek/deepseek-v4.1-flash")).toMatchObject({
      vision: true, pdf: true, reasoning: true, contextWindow: 1048576, maxOutput: 32768,
    });
    expect(getThinkingLevels("vercel-ai-gateway", "deepseek/deepseek-v4.1-flash")).toEqual(["none", "low", "high", "max"]);

    // Always-on thinking: "none" is dropped for models that cannot disable it.
    expect(getCapabilitiesForModel("vercel-ai-gateway", "zai/glm-5.3")).toMatchObject({
      reasoning: true, thinkingCanDisable: false, contextWindow: 1000000, maxOutput: 131072,
    });
    expect(getThinkingLevels("vercel-ai-gateway", "zai/glm-5.3")).toEqual(["low", "high", "max"]);

    expect(getThinkingLevels("vercel-ai-gateway", "amazon/ergo-1.0")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(getCapabilitiesForModel("vercel-ai-gateway", "moonshotai/kimi-k3")).toMatchObject({
      vision: true, videoInput: true, pdf: true, maxOutput: 131072,
    });
  });

  it("prices the featured models at Token Pass list rates", () => {
    expect(getPricingForModel("vercel-ai-gateway", "moonshotai/kimi-k3")).toMatchObject({ input: 3, output: 15, cached: 0.3 });
    expect(getPricingForModel("vercel-ai-gateway", "zai/glm-5.3-flash")).toMatchObject({ input: 0.15, output: 0.5, cached: 0.03 });
    expect(getPricingForModel("vercel-ai-gateway", "deepseek/deepseek-v4.1-flash-1214")).toMatchObject({ input: 0.15, output: 0.6, cached: 0.003 });
    expect(getPricingForModel("vercel-ai-gateway", "amazon/ergo-1.0")).toMatchObject({ input: 1, output: 3, cached: 0.03, cache_creation: 1.25 });
  });
});

describe("Token Pass error classification", () => {
  const scoped = "This API key is scoped to Vercel Token Pass and can only be used with Token Pass models.";
  const usedUp = "Your Vercel Token Pass credits are used up until your next billing cycle.";

  it("treats a scoped-key refusal on a non-featured model as request-scoped", () => {
    expect(checkFallbackError(403, scoped, 0, "vercel-ai-gateway")).toEqual({
      shouldFallback: false, cooldownMs: 0, requestScoped: true,
    });
  });

  it("parks a key whose monthly allowance is spent for the 30m cap", () => {
    expect(checkFallbackError(403, usedUp, 0, "vercel-ai-gateway")).toMatchObject({
      shouldFallback: true, cooldownMs: 30 * 60 * 1000,
    });
  });

  it("does not apply the Vercel text rules to other providers", () => {
    expect(checkFallbackError(403, scoped, 0, "openai")).toMatchObject({
      shouldFallback: true, cooldownMs: 2 * 60 * 1000,
    });
  });
});

describe("DefaultExecutor(vercel-ai-gateway) — Token Pass 5h window 429", () => {
  const executor = new DefaultExecutor("vercel-ai-gateway");
  const body = JSON.stringify({
    error: {
      message: "Your Vercel Token Pass 5-hour limit is used up. It resets in 3 hours.",
      type: "rate_limit_exceeded",
    },
  });
  const response429 = (headers = {}) => new Response(body, {
    status: 429,
    headers: { "Content-Type": "application/json", ...headers },
  });

  it("reads Retry-After into resetsAtMs", () => {
    const before = Date.now();
    const parsed = executor.parseError(response429({ "retry-after": "10800" }), body);
    expect(parsed.resetsAtMs).toBeGreaterThanOrEqual(before + 10800 * 1000);
    expect(parsed.resetsAtMs).toBeLessThan(before + 10801 * 1000);
  });

  it("vetoes the 2×429 retry for the 5-hour window limit", async () => {
    expect(await executor.computeRetryDelay(response429(), 1)).toBe(false);
  });

  it("keeps the configured retry for other Vercel 429s", async () => {
    const other = new Response(JSON.stringify({ error: { message: "Rate limit exceeded" } }), { status: 429 });
    expect(await executor.computeRetryDelay(other, 1)).toBeNull();
  });

  it("is a no-op for other providers", async () => {
    expect(await new DefaultExecutor("openai").computeRetryDelay(response429(), 1)).toBeNull();
  });
});

describe("stripUnsupportedParams — Kimi K3 fixed sampling", () => {
  it("drops temperature for moonshotai/kimi-k3 only", () => {
    expect(stripUnsupportedParams("vercel-ai-gateway", "moonshotai/kimi-k3", { temperature: 0.5, max_tokens: 10 }))
      .toEqual({ max_tokens: 10 });
    expect(stripUnsupportedParams("vercel-ai-gateway", "moonshotai/kimi-k3.1-pro", { temperature: 0.5 }))
      .toEqual({ temperature: 0.5 });
  });
});

describe("POST /api/providers/validate — Vercel Token Pass-scoped key", () => {
  const request = (apiKey = "vck_test") => new Request("http://localhost/api/providers/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "vercel-ai-gateway", apiKey }),
  });

  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => vi.unstubAllGlobals());

  it("accepts a standard key on the first /v1/models probe", async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ data: [] }));
    const res = await POST(request());
    expect(await res.json()).toEqual({ valid: true, error: null });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(VALIDATE_URL);
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer vck_test");
  });

  it("falls back to /coding-agent/v1/models when /v1/models refuses the scoped key", async () => {
    fetch
      .mockResolvedValueOnce(jsonResponse({ error: "forbidden" }, 403))
      .mockResolvedValueOnce(jsonResponse({ data: [] }));
    const res = await POST(request());
    expect(await res.json()).toEqual({ valid: true, error: null });
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([VALIDATE_URL, SCOPED_MODELS_URL]);
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer vck_test");
  });

  it("rejects when both probes fail", async () => {
    fetch
      .mockResolvedValueOnce(jsonResponse({ error: "forbidden" }, 403))
      .mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401));
    const res = await POST(request());
    expect(await res.json()).toEqual({ valid: false, error: "Invalid API key" });
  });
});

describe("Vercel model discovery — Token Pass models only", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("fetches the coding-agent catalog and keeps only the team's token_pass models", async () => {
    const { discoverConnectionModels } = await import("../../src/lib/modelCatalog/discovery.js");
    const calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      calls.push([String(url), init?.headers?.Authorization]);
      return Response.json({ data: [
        { id: "zai/glm-5.3", name: "GLM 5.3", token_pass: true },
        { id: "moonshotai/kimi-k3", name: "Kimi K3", token_pass: true },
        { id: "openai/gpt-5.4", name: "GPT-5.4" },
        { id: "anthropic/claude-sonnet-4.6", name: "Claude Sonnet 4.6", token_pass: false },
      ] });
    }));
    const result = await discoverConnectionModels({ provider: "vercel-ai-gateway", apiKey: "vck_test" });
    expect(calls).toEqual([[SCOPED_MODELS_URL, "Bearer vck_test"]]);
    expect(result.models.map((m) => m.id)).toEqual(["moonshotai/kimi-k3", "zai/glm-5.3"]);
  });

  it("keeps the nine featured models when the catalog carries no token_pass marks (public catalog)", async () => {
    const { discoverConnectionModels } = await import("../../src/lib/modelCatalog/discovery.js");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [
      { id: "zai/glm-5.3", name: "GLM 5.3" },
      { id: "moonshotai/kimi-k3", name: "Kimi K3" },
      { id: "openai/gpt-5.4", name: "GPT-5.4" },
      { id: "anthropic/claude-sonnet-4.6", name: "Claude Sonnet 4.6" },
    ] })));
    const result = await discoverConnectionModels({ provider: "vercel-ai-gateway", apiKey: "vck_test" });
    expect(result.models.map((m) => m.id)).toEqual(["moonshotai/kimi-k3", "zai/glm-5.3"]);
  });

  it("falls back to /v1/models when /coding-agent/v1/models returns 403", async () => {
    const { discoverConnectionModels } = await import("../../src/lib/modelCatalog/discovery.js");
    const calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      calls.push([String(url), init?.headers?.Authorization]);
      if (String(url) === SCOPED_MODELS_URL) return new Response("{}", { status: 403 });
      return Response.json({ data: [{ id: "zai/glm-5.3", name: "GLM 5.3", token_pass: true }] });
    }));
    const result = await discoverConnectionModels({ provider: "vercel-ai-gateway", apiKey: "vck_test" });
    expect(calls).toEqual([
      [SCOPED_MODELS_URL, "Bearer vck_test"],
      [VALIDATE_URL, "Bearer vck_test"],
    ]);
    expect(result.models.map((m) => m.id)).toEqual(["zai/glm-5.3"]);
  });

  it("suggested-models filter keeps token_pass marks when present and falls back to featured ids", async () => {
    const { FILTERS } = await import("../../src/app/api/providers/suggested-models/filters.js");
    expect(FILTERS["vercel-token-pass"]([
      { id: "zai/glm-5.3", name: "GLM 5.3", token_pass: true },
      { id: "openai/gpt-5.4", name: "GPT-5.4" },
    ])).toEqual([{ id: "zai/glm-5.3", name: "GLM 5.3", contextLength: undefined }]);
    expect(FILTERS["vercel-token-pass"]([
      { id: "zai/glm-5.3", name: "GLM 5.3", context_window: 1000000 },
      { id: "openai/gpt-5.4", name: "GPT-5.4" },
    ])).toEqual([{ id: "zai/glm-5.3", name: "GLM 5.3", contextLength: 1000000 }]);
    expect(FILTERS["vercel-token-pass"]([]).map((m) => m.id)).toEqual([
      "amazon/ergo-1.0",
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash-1017",
      "deepseek/deepseek-v4.1-flash-1214",
      "moonshotai/kimi-k3",
      "moonshotai/kimi-k3.1-pro",
      "zai/glm-5.3",
      "zai/glm-5.3-flash",
      "zai/glm-5.4",
    ]);
  });
});
