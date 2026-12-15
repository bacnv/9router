import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {})
}));

const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { translateNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");

const ollamaBody = {
  model: "deepseek-v4.1-flash:1214-cloud",
  message: { role: "assistant", content: "hi", thinking: "hmm" },
  done: true,
  done_reason: "stop",
  prompt_eval_count: 10,
  eval_count: 2
};

describe("non-stream Ollama upstream for a Claude client", () => {
  it("returns a Claude Message, not an OpenAI chat.completion", () => {
    const out = translateNonStreamingResponse(ollamaBody, FORMATS.OLLAMA, FORMATS.CLAUDE);
    expect(out.type).toBe("message");
    expect(out.role).toBe("assistant");
    expect(out.object).toBeUndefined();
    expect(out.choices).toBeUndefined();
    expect(out.content).toEqual([
      { type: "thinking", thinking: "hmm" },
      { type: "text", text: "hi" }
    ]);
    expect(out.stop_reason).toBe("end_turn");
    expect(out.usage).toEqual({ input_tokens: 10, output_tokens: 2 });
  });

  it("maps Ollama tool_calls to Claude tool_use blocks", () => {
    const out = translateNonStreamingResponse({
      ...ollamaBody,
      message: { role: "assistant", content: "", tool_calls: [{ function: { name: "lookup", arguments: { code: "A" } } }] }
    }, FORMATS.OLLAMA, FORMATS.CLAUDE);
    expect(out.stop_reason).toBe("tool_use");
    expect(out.content[0]).toMatchObject({ type: "tool_use", name: "lookup", input: { code: "A" } });
  });

  it("keeps the OpenAI body for OpenAI clients", () => {
    const out = translateNonStreamingResponse(ollamaBody, FORMATS.OLLAMA, FORMATS.OPENAI);
    expect(out.object).toBe("chat.completion");
    expect(out.choices[0].message.content).toBe("hi");
  });
});
