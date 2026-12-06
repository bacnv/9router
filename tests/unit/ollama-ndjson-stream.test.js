// Ollama Cloud streams NDJSON — raw JSON objects, one per line, with
// `content-type: application/x-ndjson` and no `data:` prefix. The non-SSE guard in
// handleStreamingResponse exists to catch HTML error pages from Cloudflare-style
// proxies, but it also rejected this case: the request burned 22s generating a full
// answer, then the gateway threw it away and locked the account for 30s.
//
// parseSSELine already understands the shape when the target format is OLLAMA, so
// the only thing missing was letting the stream through.

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { handleStreamingResponse } = await import("../../open-sse/handlers/chatCore/streamingHandler.js");

const ndjson = (obj) => `${JSON.stringify(obj)}\n`;

function args({ contentType, targetFormat, raw, provider = "ollama" }) {
  const calls = [];
  return {
    calls,
    value: {
      providerResponse: new Response(raw, { status: 200, headers: { "content-type": contentType } }),
      provider,
      model: "deepseek-v4.1-flash:1017-cloud",
      sourceFormat: FORMATS.CLAUDE,
      targetFormat,
      userAgent: null,
      body: { model: "x", stream: true, messages: [] },
      stream: true,
      translatedBody: null,
      finalBody: null,
      requestStartTime: Date.now(),
      connectionId: "c1",
      apiKey: null,
      clientRawRequest: { endpoint: "/v1/messages" },
      onRequestSuccess: null,
      reqLogger: null,
      toolNameMap: null,
      customToolNames: [],
      streamController: { handleError: (e) => calls.push(e) },
      onStreamComplete: null,
      streamDetailId: "d1",
      pxpipe: null,
      reqTag: "t",
      log: { errorLine: () => {}, debug: () => {} },
      credentials: null,
    },
  };
}

describe("handleStreamingResponse — content-type gate", () => {
  it("lets an Ollama NDJSON stream through instead of blocking it", async () => {
    const { value, calls } = args({
      contentType: "application/x-ndjson",
      targetFormat: FORMATS.OLLAMA,
      raw: ndjson({ model: "m", message: { role: "assistant", content: "hi" }, done: false }),
    });

    const result = await handleStreamingResponse(value);

    expect(result.success).toBe(true);
    expect(calls).toEqual([]); // no streamController.handleError
  });

  it("still blocks an HTML error page from an Ollama-shaped request", async () => {
    const { value } = args({
      contentType: "text/html",
      targetFormat: FORMATS.OLLAMA,
      raw: "<html><title>502 Bad Gateway</title></html>",
    });

    const result = await handleStreamingResponse(value);

    expect(result.success).toBe(false);
    expect(await result.response.text()).toContain("502 Bad Gateway");
  });

  it("still blocks NDJSON from a provider that does not speak it", async () => {
    // The exemption is provider-scoped (registry format "ollama"); any other
    // upstream returning ndjson stays an anomaly, same as an HTML error page.
    const { value } = args({
      contentType: "application/x-ndjson",
      targetFormat: FORMATS.CLAUDE,
      provider: "openai",
      raw: ndjson({ model: "m", message: { content: "hi" } }),
    });

    const result = await handleStreamingResponse(value);

    expect(result.success).toBe(false);
  });
});
