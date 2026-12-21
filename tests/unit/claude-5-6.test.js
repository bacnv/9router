// Claude Opus 5.6 / Sonnet 5.6. Constraints probed against the live API: thinking
// "disabled" and "between_tools" are both 400, as is forced tool_choice.
// Prices and limits read from Claude Code 2.1.354.

import { describe, expect, it } from "vitest";
import { PROVIDER_MODELS } from "../../open-sse/config/providerModels.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const MODELS = [
  ["claude-opus-5-6", 4, 20],
  ["claude-sonnet-5-6", 2, 10],
];

describe.each(MODELS)("%s", (model, input, output) => {
  it.each(["cc", "anthropic"])("is listed on the %s registry", (alias) => {
    expect(PROVIDER_MODELS[alias].map((m) => m.id)).toContain(model);
  });

  it("is adaptive-only with no forced tool use", () => {
    const caps = getCapabilitiesForModel("claude", model);
    expect(caps).toMatchObject({ thinkingFormat: "claude-adaptive", thinkingCanDisable: false, forcedToolChoice: false, contextWindow: 1000000, maxOutput: 128000 });
    expect(caps.thinkingOffType).toBeFalsy();
  });

  it("is priced", () => {
    expect(getPricingForModel("cc", model)).toMatchObject({ input, output });
  });

  it("never forwards thinking-off or a forced tool_choice from an OpenAI client", () => {
    const out = translateRequest(FORMATS.OPENAI, FORMATS.CLAUDE, model, {
      messages: [{ role: "user", content: "hi" }],
      reasoning_effort: "none",
      tools: [{ type: "function", function: { name: "ping", parameters: { type: "object", properties: {} } } }],
      tool_choice: "required",
    }, false, null, "claude");
    expect(out.thinking?.type).not.toBe("disabled");
    expect(out.tool_choice?.type).toBe("auto");
  });
});
