// A usage-only trailer carries `choices: []` — OpenAI's stream_options shape,
// SubQ's Savant stream, vLLM. hasValuableContent() looks only at choices[0].delta,
// so the chunk was skipped entirely and the counts never reached extractUsage:
// SubQ streams logged IN 0 · OUT 0 and recorded a zero-token usage row.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
}));

const { createPassthroughStreamWithLogger } = await import("../../open-sse/utils/stream.js");

const LOG = { line: vi.fn(), errorLine: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function sseResponse(chunks) {
  return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function contentChunk(text) {
  return { id: "c1", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] };
}

function finishChunk() {
  return { id: "c1", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
}

// The shape SubQ actually sends after the content deltas.
function usageOnlyChunk() {
  return {
    id: "c1", object: "chat.completion.chunk", model: "m", choices: [],
    usage: { prompt_tokens: 106, completion_tokens: 19, total_tokens: 125, completion_tokens_details: { reasoning_tokens: 10 } },
  };
}

async function run(chunks) {
  const onStreamComplete = vi.fn();
  const stream = createPassthroughStreamWithLogger(
    "subq", null, "subq-savant-1.4", "conn-1",
    { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] },
    onStreamComplete, "key", null,
  );
  const out = await new Response(sseResponse(chunks).body.pipeThrough(stream)).text();
  return { out, onStreamComplete };
}

describe("usage-only trailer with empty choices", () => {
  it("records the counts and does not lose them to the valuable-content gate", async () => {
    const { onStreamComplete } = await run([contentChunk("OK"), finishChunk(), usageOnlyChunk()]);
    expect(onStreamComplete).toHaveBeenCalled();
    const usage = onStreamComplete.mock.calls[0][1];
    expect(usage).toMatchObject({ prompt_tokens: 106, completion_tokens: 19 });
    expect(usage.estimated).toBeUndefined();
  });

  it("still forwards the client's terminal events", async () => {
    const { out } = await run([contentChunk("OK"), finishChunk(), usageOnlyChunk()]);
    expect(out).toContain("OK");
    expect(out).toContain("[DONE]");
  });
});
