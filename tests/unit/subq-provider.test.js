// SubQ AI (docs.subq.ai) — one bearer key over two lanes: Savant on Chat
// Completions, Snap on System One. Everything here was verified live against
// api.subq.ai on 2026-12-08 with a real key: GET /v1/models is public, the
// Snap reply carries usage.input_tokens/output_tokens, and temperature !== 1
// is a 400 unsupported_value (handled by the paramSupport strip rule).
import { afterEach, describe, expect, it, vi } from "vitest";
import REGISTRY from "../../open-sse/providers/registry/index.js";
import { PROVIDER_MEDIA, PROVIDER_MODELS, PROVIDERS } from "../../open-sse/providers/index.js";
import { buildSystemoneUrl, handleSystemoneCore } from "../../open-sse/handlers/systemoneCore.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getPricingForModel, ZERO_PRICING } from "../../open-sse/providers/pricing.js";
import { stripUnsupportedParams } from "../../open-sse/translator/concerns/paramSupport.js";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";
import { getProvidersByKind } from "@/shared/constants/providers";

const SUBQ_SYSTEMONE_URL = "https://api.subq.ai/v1/systemone";
const cfg = PROVIDER_MEDIA["subq"]?.systemoneConfig;

describe("SubQ registry entry", () => {
  const entry = REGISTRY.find((e) => e.id === "subq");

  it("is a freeTier apikey provider on the OpenAI chat wire", () => {
    expect(entry).toBeDefined();
    expect(entry.category).toBe("freeTier");
    expect(entry.authType).toBe("apikey");
    expect(PROVIDERS.subq.baseUrl).toBe("https://api.subq.ai/v1/chat/completions");
    expect(PROVIDERS.subq.format || "openai").toBe("openai");
    expect(PROVIDERS.subq.validateUrl).toBe("https://api.subq.ai/v1/models");
  });

  it("exposes Savant as chat and Snap as System One", () => {
    const kinds = Object.fromEntries(entry.models.map((m) => [m.id, m.kind || "llm"]));
    expect(kinds).toMatchObject({
      "subq-savant-1.4": "llm",
      "subq-savant-latest": "llm",
      "subq-snap-1.3": "systemone",
      "subq-snap-latest": "systemone",
    });
    expect(entry.serviceKinds).toEqual(["llm", "systemone"]);
  });

  it("is listed for both model kinds in the dashboard", () => {
    expect(getProvidersByKind("llm").some((p) => p.id === "subq")).toBe(true);
    expect(getProvidersByKind("systemone").some((p) => p.id === "subq")).toBe(true);
  });

  it("resolves the provider alias", () => {
    expect(PROVIDER_MODELS.subq).toBeDefined();
  });
});

describe("SubQ capabilities and pricing", () => {
  it("pins Savant's 4M window and always-on reasoning at the three documented levels", () => {
    expect(getCapabilitiesForModel("subq", "subq-savant-1.4")).toMatchObject({
      reasoning: true,
      thinkingCanDisable: false,
      contextWindow: 4194304,
    });
    expect(getThinkingLevels("subq", "subq-savant-1.4")).toEqual(["low", "high", "max"]);
    expect(getThinkingLevels("subq", "subq-savant-latest")).toEqual(["low", "high", "max"]);
  });

  it("bills every SubQ model at zero — the launch pricing is Free", () => {
    for (const id of ["subq-savant-1.4", "subq-savant-latest", "subq-snap-1.3", "subq-snap-latest"]) {
      expect(getPricingForModel("subq", id)).toEqual(ZERO_PRICING);
    }
  });
});

describe("SubQ request shaping", () => {
  it("drops temperature (upstream pins it to 1) and logprobs", () => {
    const body = stripUnsupportedParams("subq", "subq-savant-1.4", {
      model: "subq-savant-1.4", temperature: 0.7, logprobs: true, top_logprobs: 3, max_tokens: 100,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(body.temperature).toBeUndefined();
    expect(body.logprobs).toBeUndefined();
    expect(body.top_logprobs).toBeUndefined();
    expect(body.max_tokens).toBe(100);
  });

  it("leaves other providers' temperature alone", () => {
    const body = stripUnsupportedParams("openrouter", "x", { temperature: 0.7 });
    expect(body.temperature).toBe(0.7);
  });
});

describe("SubQ Snap on System One", () => {
  afterEach(() => vi.unstubAllGlobals());

  const body = {
    state: "The sky is blue during the day.",
    questions: { q1: { type: "noul", instructions: "The statement is true." } },
  };

  // Shape captured live 2026-12-08: Snap answers with probabilities and counts
  // usage as input/output rather than chat's prompt/completion.
  const upstreamReply = {
    model: "subq-snap-1.3",
    answers: { q1: { type: "noul", noul: 0.9995206594467163 } },
    usage: { input_tokens: 89, output_tokens: 0 },
  };

  it("joins the registry path with a saved host", () => {
    expect(buildSystemoneUrl(undefined, cfg)).toBe(SUBQ_SYSTEMONE_URL);
    expect(buildSystemoneUrl("https://api.subq.ai/v1", cfg)).toBe(SUBQ_SYSTEMONE_URL);
    expect(buildSystemoneUrl("https://api.subq.ai/v1/systemone", cfg)).toBe(SUBQ_SYSTEMONE_URL);
  });

  it("posts the state and questions with Bearer auth, no session header", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(upstreamReply), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await handleSystemoneCore({ body, modelInfo: { provider: "subq", model: "subq-snap-1.3" }, credentials: { apiKey: "sk-proj-test" } });

    expect(result.success).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(SUBQ_SYSTEMONE_URL);
    expect(init.headers.Authorization).toBe("Bearer sk-proj-test");
    expect(init.headers["x-opencode-session"]).toBeUndefined();
    expect(JSON.parse(init.body)).toEqual({ ...body, model: "subq-snap-1.3" });
    expect(await result.response.json()).toEqual(upstreamReply);
    expect(result.usage).toEqual({ prompt_tokens: 89, completion_tokens: 0 });
  });

  it("rejects a body with no questions before calling upstream", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await handleSystemoneCore({ body: { state: "x" }, modelInfo: { provider: "subq", model: "subq-snap-1.3" }, credentials: { apiKey: "k" } });
    expect(result.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
