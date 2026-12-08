// SubQ AI (docs.subq.ai) — two product lines over one bearer key:
//   Savant  → OpenAI Chat Completions at api.subq.ai/v1 (4M context, always-on reasoning)
//   Snap    → decision models on the System One protocol (/v1/systemone, calibrated probabilities)
// Both are free at launch (docs: "Free" on every rate line), so the provider sits in freeTier.
// Wire deviations verified live 2026-12-08 with a real key:
//   - temperature must be 1 or omitted (400 unsupported_value otherwise)
//   - reasoning_effort: low | high | max ("none"/"medium"/"xhigh" are mapped by the gateway;
//     turning reasoning off is a hard 400, so thinkingCanDisable stays false)
//   - streaming is plain SSE; reasoning arrives as an opaque `delta.reasoning` token blob,
//     not prose — forwarded as-is, and the translator treats it as reasoning content.
//   - snap answers {answers:{q:{type,noul|choice|score}}} with usage.input_tokens/output_tokens,
//     which systemOneCore flattens into the shared prompt/completion shape.
// GET /v1/models is open (no auth); the 4.1 context window is 4M and output is not documented,
// so maxOutput stays at the system-one/OpenAI default until a ceiling is published.
export default {
  id: "subq",
  priority: 45,
  alias: "subq",
  aliases: ["subq-ai"],
  uiAlias: "subq",
  display: {
    name: "SubQ AI",
    icon: "psychology_alt",
    color: "#0B1020",
    textIcon: "SQ",
    website: "https://subq.ai",
    notice: {
      text: "Free at launch. Savant runs on Chat Completions (4M context, reasoning always on); Snap answers noul/choice/score questions on the System One endpoint. Paste a console.subq.ai API key; the /v1/models list is public.",
      apiKeyUrl: "https://console.subq.ai/api-keys",
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  transport: {
    baseUrl: "https://api.subq.ai/v1/chat/completions",
    validateUrl: "https://api.subq.ai/v1/models",
  },
  models: [
    { id: "subq-savant-1.4", name: "SubQ Savant 1.4", thinkingLevels: ["low", "high", "max"] },
    { id: "subq-savant-latest", name: "SubQ Savant (latest)", thinkingLevels: ["low", "high", "max"] },
    { id: "subq-snap-1.3", name: "SubQ Snap 1.3", kind: "systemone" },
    { id: "subq-snap-latest", name: "SubQ Snap (latest)", kind: "systemone" },
  ],
  passthroughModels: true,
  serviceKinds: ["llm", "systemone"],
  systemoneConfig: {
    baseUrl: "https://api.subq.ai/v1/systemone",
    path: "/v1/systemone",
    authType: "apikey",
    authHeader: "bearer",
  },
};
