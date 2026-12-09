/**
 * The TrenchScanner MCP server's protocol layer (owner decisions 2026-12-09, "Agentic Trading
 * over MCP": read-only, included in the subscription, poll and push). Pure: no database, no
 * Fastify. The route (routes/mcp.ts) authenticates, then hands each POST body here.
 *
 * Dual-era Streamable HTTP, stateless:
 *   - Modern (2026-07-28): every request carries its version and client capabilities in
 *     `params._meta`. No handshake, no session. The MCP-Protocol-Version, Mcp-Method and Mcp-Name
 *     headers must match the body (400, HeaderMismatch -32020), an unknown version is a 400 with
 *     UnsupportedProtocolVersion (-32022), an unknown method a 404 with -32601.
 *   - Legacy (2025-03-26 to 2025-11-25): an `initialize` handshake, answered without a session id
 *     (stateless servers may omit Mcp-Session-Id), then plain requests. Errors ride a 200.
 *
 * Every answer is a single application/json body: no SSE stream, no GET stream (405 at the
 * route), no server-initiated requests. Nothing here keeps state between requests.
 */

export const MODERN_VERSIONS = ["2026-07-28"] as const;
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export const SUPPORTED_VERSIONS: readonly string[] = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

export const JSONRPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  HEADER_MISMATCH: -32020,
  UNSUPPORTED_PROTOCOL_VERSION: -32022,
} as const;

/** A JSON object, as tools and resources return them. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Who is calling, as the route authenticated them. */
export interface McpCaller {
  userId: string;
  keyId: string;
  walletAddress: string;
}

export interface McpContext {
  caller: McpCaller;
  now: Date;
}

/** An error a tool reports to the model as a failed call (isError), not as a protocol error. */
export class McpToolError extends Error {}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Returns the structured result; throws McpToolError for an answer the model should read. */
  call(args: unknown, ctx: McpContext): Promise<Json>;
}

export interface McpResource {
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
  /** How long a client may keep the answer (2026-07-28 caching), in ms. */
  ttlMs: number;
  read(ctx: McpContext): Promise<string>;
}

export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
  ttlMs: number;
  /** Null when the URI is not this template's. */
  match(uri: string): ((ctx: McpContext) => Promise<string>) | null;
}

export interface McpPromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface McpPrompt {
  name: string;
  title: string;
  description: string;
  arguments: McpPromptArgument[];
  /** The prompt's text for these arguments. */
  render(args: Record<string, string>): string;
}

export interface McpServerSpec {
  name: string;
  title: string;
  version: string;
  instructions: string;
  tools: readonly McpTool[];
  resources: readonly McpResource[];
  resourceTemplates: readonly McpResourceTemplate[];
  prompts: readonly McpPrompt[];
}

export interface McpHttpRequest {
  /** Lower-cased header names. */
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

export interface McpHttpResponse {
  status: number;
  /** Absent for 202. */
  body?: Record<string, unknown>;
}

type Id = string | number;

interface Era {
  kind: "modern" | "legacy";
  version: string;
}

/** Static lists change only with a deploy; an hour is the spec's own example. */
const LIST_TTL_MS = 3_600_000;

function header(req: McpHttpRequest, name: string): string | undefined {
  const value = req.headers[name];
  if (Array.isArray(value)) return value.length === 1 ? value[0] : undefined;
  return value;
}

/** Decodes the `=?base64?...?=` sentinel the 2026-07-28 transport allows in Mcp-Name. */
export function decodeHeaderValue(value: string): string | null {
  const sentinel = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(value);
  if (!sentinel) return value;
  try {
    return Buffer.from(sentinel[1] ?? "", "base64").toString("utf8");
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorBody(id: Id | null, code: number, message: string, data?: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } };
}

function resultBody(id: Id, result: Record<string, unknown>): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

class ProtocolError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

function serverInfo(spec: McpServerSpec) {
  return { name: spec.name, title: spec.title, version: spec.version };
}

function capabilities(era: Era): Record<string, unknown> {
  if (era.kind === "modern") return { tools: {}, resources: {}, prompts: {} };
  return {
    tools: { listChanged: false },
    resources: { subscribe: false, listChanged: false },
    prompts: { listChanged: false },
  };
}

/**
 * The modern era's additions to every result: resultType, the server's identity and, for
 * cacheable results, how long the client may keep it and whether a shared cache may.
 */
function finish(
  spec: McpServerSpec,
  era: Era,
  result: Record<string, unknown>,
  cache?: { ttlMs: number; scope: "public" | "private" },
): Record<string, unknown> {
  if (era.kind === "legacy") return result;
  return {
    resultType: "complete",
    ...result,
    ...(cache ? { ttlMs: cache.ttlMs, cacheScope: cache.scope } : {}),
    _meta: { [META_SERVER_INFO]: serverInfo(spec) },
  };
}

function toolListing(tool: McpTool) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      title: tool.title,
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  };
}

async function callTool(spec: McpServerSpec, params: Record<string, unknown>, ctx: McpContext) {
  const name = params.name;
  if (typeof name !== "string") throw new ProtocolError(JSONRPC.INVALID_PARAMS, "params.name is required");
  const tool = spec.tools.find((t) => t.name === name);
  if (!tool) throw new ProtocolError(JSONRPC.INVALID_PARAMS, `Unknown tool: ${name}`);
  const args = params.arguments === undefined ? {} : params.arguments;
  try {
    const structured = await tool.call(args, ctx);
    const text = JSON.stringify(structured);
    // structuredContent must be an object for clients that validate it as one.
    const structuredContent = isObject(structured) ? structured : { result: structured };
    return { content: [{ type: "text", text }], structuredContent, isError: false };
  } catch (err) {
    if (err instanceof McpToolError) {
      return { content: [{ type: "text", text: err.message }], isError: true };
    }
    throw err;
  }
}

async function readResource(spec: McpServerSpec, params: Record<string, unknown>, ctx: McpContext) {
  const uri = params.uri;
  if (typeof uri !== "string") throw new ProtocolError(JSONRPC.INVALID_PARAMS, "params.uri is required");
  const fixed = spec.resources.find((r) => r.uri === uri);
  if (fixed) {
    return {
      result: { contents: [{ uri, mimeType: fixed.mimeType, text: await fixed.read(ctx) }] },
      ttlMs: fixed.ttlMs,
    };
  }
  for (const template of spec.resourceTemplates) {
    const read = template.match(uri);
    if (read) {
      return {
        result: { contents: [{ uri, mimeType: template.mimeType, text: await read(ctx) }] },
        ttlMs: template.ttlMs,
      };
    }
  }
  throw new ProtocolError(JSONRPC.INVALID_PARAMS, `Resource not found: ${uri}`, { uri });
}

function getPrompt(spec: McpServerSpec, params: Record<string, unknown>) {
  const name = params.name;
  if (typeof name !== "string") throw new ProtocolError(JSONRPC.INVALID_PARAMS, "params.name is required");
  const prompt = spec.prompts.find((p) => p.name === name);
  if (!prompt) throw new ProtocolError(JSONRPC.INVALID_PARAMS, `Unknown prompt: ${name}`);
  const given = isObject(params.arguments) ? params.arguments : {};
  const args: Record<string, string> = {};
  for (const arg of prompt.arguments) {
    const value = given[arg.name];
    if (value === undefined || value === null || value === "") {
      if (arg.required) throw new ProtocolError(JSONRPC.INVALID_PARAMS, `Missing argument: ${arg.name}`);
      continue;
    }
    if (typeof value !== "string" || value.length > 500) {
      throw new ProtocolError(
        JSONRPC.INVALID_PARAMS,
        `Argument ${arg.name} must be a string of 500 characters or fewer`,
      );
    }
    args[arg.name] = value;
  }
  return {
    description: prompt.description,
    messages: [{ role: "user", content: { type: "text", text: prompt.render(args) } }],
  };
}

async function dispatch(
  spec: McpServerSpec,
  era: Era,
  method: string,
  params: Record<string, unknown>,
  ctx: McpContext,
): Promise<Record<string, unknown>> {
  switch (method) {
    case "initialize": {
      // Legacy only: a modern client never sends it, and the era check sent any _meta request away.
      const requested = params.protocolVersion;
      const version =
        typeof requested === "string" && (LEGACY_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : LEGACY_VERSIONS[0];
      return {
        protocolVersion: version,
        capabilities: capabilities({ kind: "legacy", version }),
        serverInfo: serverInfo(spec),
        instructions: spec.instructions,
      };
    }
    case "server/discover":
      return finish(
        spec,
        era,
        {
          supportedVersions: SUPPORTED_VERSIONS,
          capabilities: capabilities(era),
          serverInfo: serverInfo(spec),
          instructions: spec.instructions,
        },
        { ttlMs: LIST_TTL_MS, scope: "public" },
      );
    case "ping":
      return finish(spec, era, {});
    case "tools/list":
      return finish(
        spec,
        era,
        { tools: spec.tools.map(toolListing) },
        { ttlMs: LIST_TTL_MS, scope: "public" },
      );
    case "tools/call":
      return finish(spec, era, await callTool(spec, params, ctx));
    case "resources/list":
      return finish(
        spec,
        era,
        {
          resources: spec.resources.map((r) => ({
            uri: r.uri,
            name: r.name,
            title: r.title,
            description: r.description,
            mimeType: r.mimeType,
          })),
        },
        { ttlMs: LIST_TTL_MS, scope: "public" },
      );
    case "resources/templates/list":
      return finish(
        spec,
        era,
        {
          resourceTemplates: spec.resourceTemplates.map((t) => ({
            uriTemplate: t.uriTemplate,
            name: t.name,
            title: t.title,
            description: t.description,
            mimeType: t.mimeType,
          })),
        },
        { ttlMs: LIST_TTL_MS, scope: "public" },
      );
    case "resources/read": {
      const { result, ttlMs } = await readResource(spec, params, ctx);
      return finish(spec, era, result, { ttlMs, scope: "private" });
    }
    case "prompts/list":
      return finish(
        spec,
        era,
        {
          prompts: spec.prompts.map((p) => ({
            name: p.name,
            title: p.title,
            description: p.description,
            arguments: p.arguments,
          })),
        },
        { ttlMs: LIST_TTL_MS, scope: "public" },
      );
    case "prompts/get":
      return finish(spec, era, getPrompt(spec, params));
    default:
      throw new ProtocolError(JSONRPC.METHOD_NOT_FOUND, `Method not found: ${method}`);
  }
}

/** Methods whose Mcp-Name header mirrors params.name or params.uri (2026-07-28). */
const NAMED_METHODS: Record<string, "name" | "uri"> = {
  "tools/call": "name",
  "prompts/get": "name",
  "resources/read": "uri",
};

/**
 * Which era a request speaks, or the 400 that refuses it. A body with a `_meta` version is
 * modern and its headers must agree with it; anything else is legacy.
 */
function eraOf(
  req: McpHttpRequest,
  id: Id | null,
  method: string,
  params: Record<string, unknown>,
): { era: Era } | { refuse: McpHttpResponse } {
  const meta = isObject(params._meta) ? params._meta : null;
  const bodyVersion = meta?.[META_VERSION];
  const headerVersion = header(req, "mcp-protocol-version");
  if (bodyVersion !== undefined) {
    if (typeof bodyVersion !== "string" || !(MODERN_VERSIONS as readonly string[]).includes(bodyVersion)) {
      return {
        refuse: {
          status: 400,
          body: errorBody(id, JSONRPC.UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
            supported: SUPPORTED_VERSIONS,
            requested: bodyVersion,
          }),
        },
      };
    }
    const mismatch = (message: string) => ({
      refuse: { status: 400, body: errorBody(id, JSONRPC.HEADER_MISMATCH, `Header mismatch: ${message}`) },
    });
    if (headerVersion !== bodyVersion) return mismatch("MCP-Protocol-Version does not match the body");
    if (header(req, "mcp-method") !== method) return mismatch("Mcp-Method does not match the body");
    const named = NAMED_METHODS[method];
    if (named) {
      const raw = header(req, "mcp-name");
      const decoded = raw === undefined ? null : decodeHeaderValue(raw);
      if (decoded === null || decoded !== params[named]) return mismatch("Mcp-Name does not match the body");
    }
    return { era: { kind: "modern", version: bodyVersion } };
  }
  // A header naming a version we don't speak (a modern client probing without _meta, or a future one).
  if (headerVersion !== undefined && !(LEGACY_VERSIONS as readonly string[]).includes(headerVersion)) {
    return {
      refuse: {
        status: 400,
        body: errorBody(id, JSONRPC.UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
          supported: SUPPORTED_VERSIONS,
          requested: headerVersion,
        }),
      },
    };
  }
  // No header: a 2025-03-26 client, which the transport lets a server assume.
  return { era: { kind: "legacy", version: headerVersion ?? "2025-03-26" } };
}

/** One POST to the MCP endpoint, already authenticated. */
export async function handleMcpPost(
  spec: McpServerSpec,
  req: McpHttpRequest,
  ctx: McpContext,
  onError: (err: unknown, method: string) => void = () => {},
): Promise<McpHttpResponse> {
  const body = req.body;
  if (Array.isArray(body)) {
    return {
      status: 400,
      body: errorBody(null, JSONRPC.INVALID_REQUEST, "Batched requests are not supported"),
    };
  }
  if (!isObject(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return { status: 400, body: errorBody(null, JSONRPC.INVALID_REQUEST, "Invalid JSON-RPC request") };
  }
  const method = body.method;
  const hasId = "id" in body && body.id !== undefined;
  if (hasId && typeof body.id !== "string" && typeof body.id !== "number") {
    return { status: 400, body: errorBody(null, JSONRPC.INVALID_REQUEST, "Invalid request id") };
  }
  // A JSON-RPC response sent to the server, or a notification: nothing to answer.
  if (!hasId) {
    return method.startsWith("notifications/")
      ? { status: 202 }
      : { status: 400, body: errorBody(null, JSONRPC.INVALID_REQUEST, "Requests need an id") };
  }
  const id = body.id as Id;
  if (body.params !== undefined && !isObject(body.params)) {
    return { status: 400, body: errorBody(id, JSONRPC.INVALID_PARAMS, "params must be an object") };
  }
  const params = (body.params as Record<string, unknown> | undefined) ?? {};

  const decided = eraOf(req, id, method, params);
  if ("refuse" in decided) return decided.refuse;
  const era = decided.era;
  if (era.kind === "modern" && method === "initialize") {
    return {
      status: 400,
      body: errorBody(id, JSONRPC.INVALID_REQUEST, "initialize is not part of protocol version 2026-07-28"),
    };
  }

  try {
    return { status: 200, body: resultBody(id, await dispatch(spec, era, method, params, ctx)) };
  } catch (err) {
    if (err instanceof ProtocolError) {
      // A modern server answers an unknown method with a 404 so clients can tell it from a legacy one.
      const status = err.code === JSONRPC.METHOD_NOT_FOUND && era.kind === "modern" ? 404 : 200;
      return { status, body: errorBody(id, err.code, err.message, err.data) };
    }
    onError(err, method);
    return { status: 200, body: errorBody(id, JSONRPC.INTERNAL_ERROR, "Internal error") };
  }
}
