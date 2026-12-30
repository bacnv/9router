// Vercel AI Gateway — OpenAI-compatible front door to 90+ upstreams.
// Token Pass (vercel.com/docs/ai-gateway/token-pass): a monthly allowance on
// featured open-weight models served via the `token-pass` provider. Standard
// keys spend Token Pass credit first and fall back to AI Gateway credits;
// Token Pass-scoped keys only work with the featured models below.
// Featured model metadata (2026-12-30, GET /v1/models + Token Pass docs):
// context/output limits, input modalities and effort sets mirror the catalog.
export default {
  id: "vercel-ai-gateway",
  priority: 160,
  alias: "vercel-ai-gateway",
  aliases: [
    "vercel",
  ],
  uiAlias: "vercel",
  display: {
    name: "Vercel AI Gateway",
    icon: "deployed_code",
    color: "#111827",
    textIcon: "VG",
    website: "https://vercel.com/ai-gateway",
    notice: {
      text: "Unified OpenAI-compatible endpoint from Vercel. Use your AI Gateway API key (standard or Token Pass-scoped); Token Pass models spend the monthly allowance first and fall back to AI Gateway credits. Pick models with provider/model IDs like zai/glm-5.3, deepseek/deepseek-v4.1-flash, or anthropic/claude-sonnet-4.6.",
      apiKeyUrl: "https://vercel.com/dashboard/~/ai-gateway",
    },
  },
  category: "apikey",
  transport: {
    baseUrl: "https://ai-gateway.vercel.sh/v1/chat/completions",
    thinkingFormat: "openai",
    quirks: {
      // AI Gateway streams chat-lane thinking under the OpenRouter-style alias
      // `delta.reasoning` (+ `reasoning_details[]`), not `reasoning_content`.
      // stream.js lifts it for OpenAI-shaped clients; additive and a no-op when
      // the upstream already sends reasoning_content.
      reasoningAliasFields: true,
    },
    retry: {
      "429": 2,
    },
    usage: {
      url: "https://ai-gateway.vercel.sh/v1/credits",
      // A Token Pass-scoped key is refused /v1/credits; the coding-agent alias of
      // the same endpoint answers it with the team's Token Pass state.
      scopedUrl: "https://ai-gateway.vercel.sh/coding-agent/v1/credits",
    },
  },
  // Token Pass featured models (the only ids a Token Pass-scoped key accepts).
  // `thinkingLevels` are the catalog's own reasoning_options effort values; the
  // gateway also accepts reasoning_effort for every other model via /v1/models.
  models: [
    // Same as ollama's deepseek-v4.1-flash:cloud — the picker keeps all levels,
    // the wire always sends reasoning_effort "max".
    { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", thinkingLevels: ["none", "low", "high", "max"], reasoningEffortPin: "max" },
    { id: "deepseek/deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash 1017", thinkingLevels: ["none", "low", "high", "max"] },
    { id: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214", thinkingLevels: ["none", "low", "high", "max"] },
    { id: "zai/glm-5.3", name: "GLM 5.3", thinkingLevels: ["low", "high", "max"] },
    { id: "zai/glm-5.3-flash", name: "GLM 5.3 Flash", thinkingLevels: ["low", "high", "max"] },
    { id: "zai/glm-5.4", name: "GLM 5.4", thinkingLevels: ["low", "high", "max"] },
    { id: "moonshotai/kimi-k3", name: "Kimi K3", thinkingLevels: ["low", "high", "max"] },
    { id: "moonshotai/kimi-k3.1-pro", name: "Kimi K3.1 Pro", thinkingLevels: ["low", "high", "max"] },
    { id: "amazon/ergo-1.0", name: "Amazon Ergo 1.0", thinkingLevels: ["low", "medium", "high", "xhigh", "max"] },
  ],
  serviceKinds: ["llm","embedding","image","imageToText","webSearch"],
  embeddingConfig: { baseUrl: "https://ai-gateway.vercel.sh/v1/embeddings" },
  imageConfig: { baseUrl: "https://ai-gateway.vercel.sh/v1/images/generations" },
  searchViaChat: { defaultModel: "openai/gpt-4o-mini", pricingUrl: "https://vercel.com/docs/ai-gateway/pricing" },
  modelsFetcher: { url: "https://ai-gateway.vercel.sh/coding-agent/v1/models", type: "vercel-token-pass" },
  passthroughModels: true,
  features: {
    usage: true,
    usageApikey: true,
  },
};
