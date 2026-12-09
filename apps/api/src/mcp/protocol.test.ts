import { describe, expect, it } from "vitest";
import {
  decodeHeaderValue,
  handleMcpPost,
  JSONRPC,
  McpToolError,
  SUPPORTED_VERSIONS,
  type McpHttpRequest,
  type McpServerSpec,
} from "./protocol.js";

const ctx = {
  caller: { userId: "u1", keyId: "k1", walletAddress: "w1" },
  now: new Date("2026-12-09T00:00:00Z"),
};

const spec: McpServerSpec = {
  name: "test",
  title: "Test",
  version: "0.0.1",
  instructions: "Read-only test server.",
  tools: [
    {
      name: "echo",
      title: "Echo",
      description: "Echoes its input.",
      inputSchema: { type: "object", properties: { say: { type: "string" } } },
      call: async (args) => ({ said: (args as { say?: string }).say ?? null }),
    },
    {
      name: "refuse",
      title: "Refuse",
      description: "Always a tool error.",
      inputSchema: { type: "object" },
      call: async () => {
        throw new McpToolError("not today");
      },
    },
    {
      name: "explode",
      title: "Explode",
      description: "An unexpected failure.",
      inputSchema: { type: "object" },
      call: async () => {
        throw new Error("secret internals");
      },
    },
  ],
  resources: [
    {
      uri: "test://rules",
      name: "rules",
      title: "Rules",
      description: "The rules.",
      mimeType: "text/markdown",
      ttlMs: 1_000,
      read: async () => "# Rules",
    },
  ],
  resourceTemplates: [
    {
      uriTemplate: "test://item/{id}",
      name: "item",
      title: "Item",
      description: "One item.",
      mimeType: "application/json",
      ttlMs: 2_000,
      match: (uri) => {
        const m = /^test:\/\/item\/(\w+)$/.exec(uri);
        return m ? async () => JSON.stringify({ id: m[1] }) : null;
      },
    },
  ],
  prompts: [
    {
      name: "greet",
      title: "Greet",
      description: "Says hello.",
      arguments: [{ name: "who", description: "Name", required: true }],
      render: (a) => `Hello ${a.who}`,
    },
  ],
};

const legacy = (body: unknown, version?: string): McpHttpRequest => ({
  headers: version ? { "mcp-protocol-version": version } : {},
  body,
});

const MODERN = "2026-07-28";
const meta = {
  "io.modelcontextprotocol/protocolVersion": MODERN,
  "io.modelcontextprotocol/clientCapabilities": {},
};

function modern(
  method: string,
  params: Record<string, unknown> = {},
  extra: Record<string, string> = {},
): McpHttpRequest {
  const name = (params.name ?? params.uri) as string | undefined;
  return {
    headers: {
      "mcp-protocol-version": MODERN,
      "mcp-method": method,
      ...(name !== undefined ? { "mcp-name": name } : {}),
      ...extra,
    },
    body: { jsonrpc: "2.0", id: 7, method, params: { ...params, _meta: meta } },
  };
}

describe("MCP protocol, legacy era", () => {
  it("answers initialize with the requested legacy version and no session", async () => {
    const res = await handleMcpPost(
      spec,
      legacy({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {} },
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    const result = (res.body as { result: Record<string, unknown> }).result;
    expect(result.protocolVersion).toBe("2025-06-18");
    expect(result.serverInfo).toEqual({ name: "test", title: "Test", version: "0.0.1" });
    expect(result.instructions).toBe("Read-only test server.");
    expect(result.capabilities).toMatchObject({ tools: {}, resources: {}, prompts: {} });
  });

  it("offers its newest legacy version to an unknown one", async () => {
    const res = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }),
      ctx,
    );
    expect((res.body as { result: { protocolVersion: string } }).result.protocolVersion).toBe("2025-11-25");
  });

  it("accepts notifications with 202 and no body", async () => {
    const res = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", method: "notifications/initialized" }),
      ctx,
    );
    expect(res).toEqual({ status: 202 });
  });

  it("lists tools as read-only, without modern-only fields", async () => {
    const res = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 2, method: "tools/list" }, "2025-11-25"),
      ctx,
    );
    const result = (
      res.body as { result: { tools: { name: string; annotations: Record<string, unknown> }[] } }
    ).result;
    expect(result.tools.map((t) => t.name)).toEqual(["echo", "refuse", "explode"]);
    expect(result.tools[0]?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(result).not.toHaveProperty("resultType");
    expect(result).not.toHaveProperty("ttlMs");
  });

  it("returns structured content and the same JSON as text", async () => {
    const res = await handleMcpPost(
      spec,
      legacy({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "echo", arguments: { say: "hi" } },
      }),
      ctx,
    );
    expect((res.body as { result: unknown }).result).toEqual({
      content: [{ type: "text", text: '{"said":"hi"}' }],
      structuredContent: { said: "hi" },
      isError: false,
    });
  });

  it("reports a tool's own refusal as isError, and hides an unexpected failure", async () => {
    const refused = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "refuse" } }),
      ctx,
    );
    expect((refused.body as { result: unknown }).result).toEqual({
      content: [{ type: "text", text: "not today" }],
      isError: true,
    });
    const errors: string[] = [];
    const exploded = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "explode" } }),
      ctx,
      (err, method) => errors.push(`${method}: ${String(err)}`),
    );
    expect(exploded.status).toBe(200);
    expect((exploded.body as { error: { code: number; message: string } }).error).toEqual({
      code: JSONRPC.INTERNAL_ERROR,
      message: "Internal error",
    });
    expect(JSON.stringify(exploded.body)).not.toContain("secret internals");
    expect(errors).toEqual(["tools/call: Error: secret internals"]);
  });

  it("answers an unknown tool, method or resource with a JSON-RPC error on a 200", async () => {
    const tool = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "nope" } }),
      ctx,
    );
    expect((tool.body as { error: { code: number } }).error.code).toBe(JSONRPC.INVALID_PARAMS);
    const method = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 7, method: "sampling/createMessage" }),
      ctx,
    );
    expect(method.status).toBe(200);
    expect((method.body as { error: { code: number } }).error.code).toBe(JSONRPC.METHOD_NOT_FOUND);
    const resource = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 8, method: "resources/read", params: { uri: "test://nothing" } }),
      ctx,
    );
    expect((resource.body as { error: { code: number } }).error.code).toBe(JSONRPC.INVALID_PARAMS);
  });

  it("reads fixed and templated resources, and renders prompts", async () => {
    const fixed = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 9, method: "resources/read", params: { uri: "test://rules" } }),
      ctx,
    );
    expect((fixed.body as { result: unknown }).result).toEqual({
      contents: [{ uri: "test://rules", mimeType: "text/markdown", text: "# Rules" }],
    });
    const templated = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 10, method: "resources/read", params: { uri: "test://item/abc" } }),
      ctx,
    );
    expect((templated.body as { result: { contents: { text: string }[] } }).result.contents[0]?.text).toBe(
      '{"id":"abc"}',
    );
    const prompt = await handleMcpPost(
      spec,
      legacy({
        jsonrpc: "2.0",
        id: 11,
        method: "prompts/get",
        params: { name: "greet", arguments: { who: "Ana" } },
      }),
      ctx,
    );
    expect((prompt.body as { result: unknown }).result).toEqual({
      description: "Says hello.",
      messages: [{ role: "user", content: { type: "text", text: "Hello Ana" } }],
    });
    const missing = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 12, method: "prompts/get", params: { name: "greet" } }),
      ctx,
    );
    expect((missing.body as { error: { code: number } }).error.code).toBe(JSONRPC.INVALID_PARAMS);
  });

  it("refuses batches, malformed bodies and a version it doesn't speak", async () => {
    expect((await handleMcpPost(spec, legacy([{ jsonrpc: "2.0", id: 1, method: "ping" }]), ctx)).status).toBe(
      400,
    );
    expect((await handleMcpPost(spec, legacy({ id: 1, method: "ping" }), ctx)).status).toBe(400);
    expect((await handleMcpPost(spec, legacy("ping"), ctx)).status).toBe(400);
    const future = await handleMcpPost(
      spec,
      legacy({ jsonrpc: "2.0", id: 1, method: "ping" }, "2099-01-01"),
      ctx,
    );
    expect(future.status).toBe(400);
    expect((future.body as { error: { code: number; data: unknown } }).error).toMatchObject({
      code: JSONRPC.UNSUPPORTED_PROTOCOL_VERSION,
      data: { supported: SUPPORTED_VERSIONS, requested: "2099-01-01" },
    });
  });
});

describe("MCP protocol, 2026-07-28", () => {
  it("answers server/discover with versions, capabilities, identity and cache hints", async () => {
    const res = await handleMcpPost(spec, modern("server/discover"), ctx);
    expect(res.status).toBe(200);
    expect((res.body as { result: unknown }).result).toMatchObject({
      resultType: "complete",
      supportedVersions: SUPPORTED_VERSIONS,
      capabilities: { tools: {}, resources: {}, prompts: {} },
      instructions: "Read-only test server.",
      ttlMs: 3_600_000,
      cacheScope: "public",
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "test", title: "Test", version: "0.0.1" } },
    });
  });

  it("calls a tool statelessly when the headers match the body", async () => {
    const res = await handleMcpPost(
      spec,
      modern("tools/call", { name: "echo", arguments: { say: "gm" } }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect((res.body as { result: unknown }).result).toMatchObject({
      resultType: "complete",
      structuredContent: { said: "gm" },
      isError: false,
    });
  });

  it("marks resource reads private with the resource's own ttl", async () => {
    const res = await handleMcpPost(spec, modern("resources/read", { uri: "test://item/x1" }), ctx);
    expect((res.body as { result: unknown }).result).toMatchObject({ ttlMs: 2_000, cacheScope: "private" });
  });

  it("decodes a base64 Mcp-Name before comparing it", async () => {
    const encoded = `=?base64?${Buffer.from("echo").toString("base64")}?=`;
    const res = await handleMcpPost(
      spec,
      modern("tools/call", { name: "echo", arguments: {} }, { "mcp-name": encoded }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(decodeHeaderValue("plain")).toBe("plain");
  });

  it("refuses mismatched or missing headers with HeaderMismatch", async () => {
    const mismatches: Record<string, string>[] = [
      { "mcp-protocol-version": "2025-11-25" },
      { "mcp-method": "tools/list" },
      { "mcp-name": "refuse" },
    ];
    for (const extra of mismatches) {
      const res = await handleMcpPost(spec, modern("tools/call", { name: "echo" }, extra), ctx);
      expect(res.status).toBe(400);
      expect((res.body as { error: { code: number } }).error.code).toBe(JSONRPC.HEADER_MISMATCH);
    }
    const noName = modern("tools/call", { name: "echo" });
    delete noName.headers["mcp-name"];
    expect((await handleMcpPost(spec, noName, ctx)).status).toBe(400);
  });

  it("refuses an unknown version with the supported list, and an unknown method with a 404", async () => {
    const req = modern("tools/list");
    (req.body as { params: { _meta: Record<string, unknown> } }).params._meta = {
      "io.modelcontextprotocol/protocolVersion": "1900-01-01",
    };
    const version = await handleMcpPost(spec, req, ctx);
    expect(version.status).toBe(400);
    expect((version.body as { error: unknown }).error).toEqual({
      code: JSONRPC.UNSUPPORTED_PROTOCOL_VERSION,
      message: "Unsupported protocol version",
      data: { supported: SUPPORTED_VERSIONS, requested: "1900-01-01" },
    });
    const unknown = await handleMcpPost(spec, modern("subscriptions/listen"), ctx);
    expect(unknown.status).toBe(404);
    expect((unknown.body as { error: { code: number } }).error.code).toBe(JSONRPC.METHOD_NOT_FOUND);
  });

  it("refuses initialize under the modern era", async () => {
    const res = await handleMcpPost(spec, modern("initialize"), ctx);
    expect(res.status).toBe(400);
  });
});
