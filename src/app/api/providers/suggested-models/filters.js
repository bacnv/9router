import { normalizeNousFreeModels } from "open-sse/services/nous.js";
import { getModelsByProviderId } from "open-sse/config/providerModels.js";

// Free OpenCode models that don't use the "-free" id suffix
const KNOWN_FREE_OPENCODE_MODELS = ["big-pickle"];

// Upstream returns "Model is unavailable" for this id (2026-09-02) — re-enable when fixed
const DEAD_FREE_OPENCODE_MODELS = new Set(["deepseek-v4-flash-free"]);

export const FILTERS = {
  // Standard OpenAI-shaped /v1/models catalog ({data:[{id,...}]}) — the default
  // for providers that publish their whole catalogue unauthenticated. Keeps
  // every entry with a usable id. Field names are not uniform across upstreams:
  // charm sends display_name + context_window, vercel-ai-gateway sends name +
  // context_window, venice sends context_length and neither name field. Each is
  // optional, so read both spellings rather than dropping the data.
  openai: (models) =>
    (Array.isArray(models) ? models : [])
      .filter((m) => typeof m?.id === "string" && m.id.trim() !== "")
      .map((m) => ({
        id: m.id,
        name: m.display_name || m.name || m.id,
        contextLength: Number(m.context_window ?? m.context_length) || undefined,
      }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id))),

  // Vercel Token Pass: only the featured models the pass pays for. The
  // coding-agent catalog marks a team's Token Pass models (`token_pass: true`);
  // the public catalog carries no marks, so fall back to the registry's
  // featured list (the nine Token Pass ids).
  "vercel-token-pass": (models) => {
    const rows = (Array.isArray(models) ? models : [])
      .filter((m) => typeof m?.id === "string" && m.id.trim() !== "");
    const featured = new Map(getModelsByProviderId("vercel-ai-gateway").map((m) => [m.id, m]));
    const marked = rows.filter((m) => m.token_pass === true);
    const source = marked.length ? marked : rows.filter((m) => featured.has(m.id));
    const picked = source.length ? source : [...featured.values()];
    return picked
      .map((m) => ({
        id: m.id,
        name: m.display_name || m.name || featured.get(m.id)?.name || m.id,
        contextLength: Number(m.context_window ?? m.context_length) || undefined,
      }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  },

  "openrouter-free": (models) =>
    models
      .filter(
        (m) =>
          m.pricing?.prompt === "0" &&
          m.pricing?.completion === "0" &&
          m.context_length >= 200000
      )
      .map((m) => ({ id: m.id, name: m.name, contextLength: m.context_length }))
      .sort((a, b) => b.contextLength - a.contextLength),

  "opencode-free": (models) =>
    models
      .filter((m) => (m.id?.endsWith("-free") || KNOWN_FREE_OPENCODE_MODELS.includes(m.id)) && !DEAD_FREE_OPENCODE_MODELS.has(m.id))
      .map((m) => ({ id: m.id, name: m.id })),

  // Go subscription catalogue — every /models id is selectable; the endpoint lane
  // per model is resolved by the family regex (see open-sse/providers/models/helpers.js)
  "opencode-go": (models) =>
    (Array.isArray(models) ? models : [])
      .filter((m) => typeof m?.id === "string")
      .map((m) => ({ id: m.id, name: m.id })),

  // models.dev returns a large catalog; keep only mimo models
  "mimo-free": (models) =>
    (Array.isArray(models) ? models : [])
      .filter((m) => m.id?.startsWith("mimo") || m.name?.toLowerCase().includes("mimo"))
      .map((m) => ({ id: m.id, name: m.name || m.id })),

  // MiniMax Code (mcode) live catalog: {providers:[{providerId:"minimax",
  // config:{models:{<id>:{name, limit, modalities, thinking_config}}}}]} —
  // arrives wrapped in a single-element array (see route normalization).
  "minimax-code": (raw) => {
    const env = Array.isArray(raw) ? raw[0] : raw;
    const p = (Array.isArray(env?.providers) ? env.providers : []).find((x) => x?.providerId === "minimax");
    const ms = p?.config?.models;
    if (!ms || typeof ms !== "object") return [];
    return Object.entries(ms)
      .filter(([id, m]) => typeof id === "string" && id.trim() !== "" && m && typeof m === "object")
      .map(([id, m]) => ({ id, name: m?.name || id, contextLength: Number(m?.limit?.context) || undefined }))
      .sort((a, b) => (b.contextLength || 0) - (a.contextLength || 0));
  },

  "airforce-free": (models) =>
    (Array.isArray(models) ? models : [])
      .filter((m) => (m.tier === "free" || m.id?.endsWith(":free")) && m.supports_chat === true && (!m.media_type || m.media_type === "chat" || m.media_type === "text"))
      .map((m) => ({ id: m.id, name: m.name || m.id, contextLength: m.context_length }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id))),

  "nous-free": normalizeNousFreeModels,
};
