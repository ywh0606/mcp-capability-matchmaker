import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult, Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import type { Catalog, Server, TransportConfig } from "./types.js";

const CLIENT_NAME = "mcp-capability-gateway";
const CLIENT_VERSION = "0.4.0";
const INITIALIZE_TIMEOUT_MS = 10_000;
const RECONNECT_INITIAL_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 30_000;
const ENV_REFERENCE = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
const BUILTIN_NAMES = new Set(["gateway__recommend_tools", "gateway__inspect_catalog"]);

type RequestOptions = { timeout?: number; signal?: AbortSignal };

export interface UpstreamClient {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  connect(transport: Transport, options?: RequestOptions): Promise<void>;
  listTools(
    params?: { cursor?: string },
    options?: RequestOptions
  ): Promise<{ tools: McpTool[]; nextCursor?: string }>;
  callTool(
    params: { name: string; arguments?: Record<string, unknown> },
    resultSchema?: undefined,
    options?: RequestOptions
  ): Promise<CallToolResult | { toolResult: unknown }>;
  close(): Promise<void>;
}

export type UpstreamState = "connected" | "degraded" | "reconnecting" | "failed" | "closed";

export type UpstreamStatus = {
  server: string;
  state: UpstreamState;
  transport?: "stdio" | "streamable-http";
  tools: number;
  error?: string;
  reconnectAttempt?: number;
  reconnectInMs?: number;
};

export type GatewayTool = {
  gatewayName: string;
  server: Server;
  upstreamName: string;
  definition: McpTool;
};

export type GatewayOptions = {
  clientFactory?: (server: Server, onToolsChanged: (error: Error | null, tools: McpTool[] | null) => void) => UpstreamClient;
  transportFactory?: (server: Server, secrets: string[]) => Transport;
  initializeTimeoutMs?: number;
  reconnect?: boolean;
  reconnectInitialDelayMs?: number;
  reconnectMaxDelayMs?: number;
};

type Connection = {
  server: Server;
  client: UpstreamClient;
  tools: McpTool[];
};

export function transportType(config: TransportConfig): "stdio" | "streamable-http" {
  return config.command !== undefined ? "stdio" : "streamable-http";
}

function resolveEnvironmentReference(value: string, secrets: string[]): string {
  const match = ENV_REFERENCE.exec(value);
  if (!match) throw new Error("Credential values must use a complete ${ENV_VAR} reference");
  const variable = match[1];
  const resolved = process.env[variable];
  if (resolved === undefined) throw new Error(`Required environment variable ${variable} is not set`);
  if (resolved) secrets.push(resolved);
  return resolved;
}

function resolveCredentialMap(values: Record<string, string> | undefined, secrets: string[]) {
  return values
    ? Object.fromEntries(Object.entries(values).map(([key, value]) => [key, resolveEnvironmentReference(value, secrets)]))
    : undefined;
}

export function createUpstreamTransport(server: Server, secrets: string[]): Transport {
  const config = server.transport;
  if (!config) throw new Error("No transport configured");
  if (config.command !== undefined) {
    return new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: { ...getDefaultEnvironment(), ...resolveCredentialMap(config.env, secrets) },
      stderr: "inherit"
    });
  }
  const url = new URL(config.url);
  if (url.username || url.password) throw new Error("Credentials in transport URLs are not allowed; use headers");
  return new StreamableHTTPClientTransport(url, {
    requestInit: { headers: resolveCredentialMap(config.headers, secrets) }
  });
}

function sanitizeSegment(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9._-]/g, "_");
  return sanitized || "unnamed";
}

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 10);
}

function candidateName(server: string, tool: string, forceHash: boolean): string {
  const identity = `${server}\0${tool}`;
  const base = `${sanitizeSegment(server)}__${sanitizeSegment(tool)}`;
  if (!forceHash && base.length <= 128 && !BUILTIN_NAMES.has(base)) return base;
  const suffix = `__${shortHash(identity)}`;
  return `${base.slice(0, 128 - suffix.length)}${suffix}`;
}

function redact(error: unknown, secrets: string[]): string {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of [...new Set(secrets)].filter(Boolean)) message = message.split(secret).join("[REDACTED]");
  return message.replace(/([?&](?:token|key|secret|password)=)[^&\s]+/gi, "$1[REDACTED]");
}

async function discoverTools(client: UpstreamClient, options: RequestOptions): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined, options);
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

function supportedTools(tools: McpTool[]): McpTool[] {
  return tools.filter(tool => tool.execution?.taskSupport !== "required");
}

export class GatewayRuntime {
  private readonly connections = new Map<Server, Connection>();
  private toolMap = new Map<string, GatewayTool>();
  private readonly statusMap = new Map<Server, UpstreamStatus>();
  private readonly secrets: string[] = [];
  private readonly refreshGenerations = new Map<Server, number>();
  private readonly reconnectAttempts = new Map<Server, number>();
  private readonly reconnectTimers = new Map<Server, ReturnType<typeof setTimeout>>();
  private readonly pendingClients = new Set<UpstreamClient>();
  private readonly closedClients = new WeakSet<UpstreamClient>();
  private changeHandler?: () => void;
  private closing = false;
  private closePromise?: Promise<void>;

  private constructor(
    readonly catalog: Catalog,
    private readonly options: GatewayOptions
  ) {}

  static async connect(catalog: Catalog, options: GatewayOptions = {}): Promise<GatewayRuntime> {
    const runtime = new GatewayRuntime(catalog, options);
    await Promise.allSettled(catalog.servers.map(server => runtime.connectServer(server)));
    runtime.rebuildRoutes();
    return runtime;
  }

  onToolsChanged(handler: () => void): void {
    this.changeHandler = handler;
  }

  private emitToolsChanged(): void {
    this.changeHandler?.();
  }

  private async connectServer(server: Server, reconnecting = false): Promise<void> {
    if (this.closing) return;
    if (!server.transport) {
      this.statusMap.set(server, { server: server.name, state: "failed", tools: 0, error: "No transport configured" });
      return;
    }
    let client: UpstreamClient | undefined;
    try {
      const onChanged = (error: Error | null, tools: McpTool[] | null) => {
        if (client) void this.refreshServer(server, client, error, tools);
      };
      client = this.options.clientFactory?.(server, onChanged) ?? new Client(
        { name: CLIENT_NAME, version: CLIENT_VERSION },
        { listChanged: { tools: { autoRefresh: false, onChanged } } }
      );
      this.pendingClients.add(client);
      client.onclose = () => this.handleClose(server, client!);
      client.onerror = error => this.handleError(server, client!, error);
      const transport = this.options.transportFactory?.(server, this.secrets)
        ?? createUpstreamTransport(server, this.secrets);
      const timeout = this.options.initializeTimeoutMs ?? INITIALIZE_TIMEOUT_MS;
      await client.connect(transport, { timeout });
      const tools = supportedTools(await discoverTools(client, { timeout }));
      if (this.closing) {
        await this.closeClient(client);
        this.pendingClients.delete(client);
        return;
      }
      this.pendingClients.delete(client);
      this.connections.set(server, { server, client, tools });
      this.statusMap.set(server, {
        server: server.name,
        state: "connected",
        transport: transportType(server.transport),
        tools: tools.length
      });
      this.reconnectAttempts.delete(server);
      if (reconnecting) {
        this.rebuildRoutes();
        this.emitToolsChanged();
      }
    } catch (error) {
      if (client) {
        await this.closeClient(client);
        this.pendingClients.delete(client);
      }
      if (this.closing) return;
      this.statusMap.set(server, {
        server: server.name,
        state: reconnecting ? "reconnecting" : "failed",
        transport: transportType(server.transport),
        tools: 0,
        error: redact(error, this.secrets)
      });
      if (reconnecting) this.scheduleReconnect(server);
    }
  }

  private async refreshServer(
    server: Server,
    client: UpstreamClient,
    error: Error | null,
    tools: McpTool[] | null
  ): Promise<void> {
    if (this.closing) return;
    const connection = this.connections.get(server);
    if (!connection || connection.client !== client) return;
    const generation = (this.refreshGenerations.get(server) ?? 0) + 1;
    this.refreshGenerations.set(server, generation);
    const isCurrentRefresh = () =>
      !this.closing
      && this.connections.get(server) === connection
      && this.refreshGenerations.get(server) === generation;
    if (error) {
      if (!isCurrentRefresh()) return;
      this.statusMap.set(server, {
        ...this.statusMap.get(server)!,
        state: "degraded",
        error: redact(error, this.secrets)
      });
      return;
    }
    let discovered = tools;
    if (!discovered) {
      try {
        discovered = await discoverTools(connection.client, {});
      } catch (refreshError) {
        if (!isCurrentRefresh()) return;
        this.statusMap.set(server, {
          ...this.statusMap.get(server)!,
          state: "degraded",
          error: redact(refreshError, this.secrets)
        });
        return;
      }
    }
    if (!isCurrentRefresh()) return;
    connection.tools = supportedTools(discovered);
    this.statusMap.set(server, {
      server: server.name,
      state: "connected",
      transport: server.transport ? transportType(server.transport) : undefined,
      tools: connection.tools.length
    });
    this.rebuildRoutes();
    this.emitToolsChanged();
  }

  private handleError(server: Server, client: UpstreamClient, error: Error): void {
    if (this.closing || this.connections.get(server)?.client !== client) return;
    this.statusMap.set(server, {
      ...this.statusMap.get(server)!,
      state: "degraded",
      error: redact(error, this.secrets)
    });
  }

  private handleClose(server: Server, client: UpstreamClient): void {
    if (this.closing) return;
    const connection = this.connections.get(server);
    if (!connection || connection.client !== client) return;
    this.connections.delete(server);
    this.refreshGenerations.delete(server);
    const reconnect = this.options.reconnect !== false;
    this.statusMap.set(server, {
      server: server.name,
      state: reconnect ? "reconnecting" : "closed",
      transport: server.transport ? transportType(server.transport) : undefined,
      tools: 0,
      error: "Upstream connection closed"
    });
    this.rebuildRoutes();
    this.emitToolsChanged();
    if (reconnect) this.scheduleReconnect(server);
  }

  private scheduleReconnect(server: Server): void {
    if (this.closing || this.reconnectTimers.has(server)) return;
    const attempt = (this.reconnectAttempts.get(server) ?? 0) + 1;
    this.reconnectAttempts.set(server, attempt);
    const initial = Math.max(0, this.options.reconnectInitialDelayMs ?? RECONNECT_INITIAL_DELAY_MS);
    const maximum = Math.max(initial, this.options.reconnectMaxDelayMs ?? RECONNECT_MAX_DELAY_MS);
    const delay = Math.min(maximum, initial * (2 ** Math.min(attempt - 1, 30)));
    const current = this.statusMap.get(server);
    this.statusMap.set(server, {
      server: server.name,
      state: "reconnecting",
      transport: server.transport ? transportType(server.transport) : undefined,
      tools: 0,
      error: current?.error,
      reconnectAttempt: attempt,
      reconnectInMs: delay
    });
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(server);
      void this.connectServer(server, true);
    }, delay);
    timer.unref?.();
    this.reconnectTimers.set(server, timer);
  }

  private async closeClient(client: UpstreamClient): Promise<void> {
    if (this.closedClients.has(client)) return;
    this.closedClients.add(client);
    await client.close().catch(() => undefined);
  }

  private rebuildRoutes(): void {
    const identities = [...this.connections.values()].flatMap(connection =>
      connection.tools.map(definition => ({ connection, definition }))
    );
    const baseCounts = new Map<string, number>();
    for (const { connection, definition } of identities) {
      const base = candidateName(connection.server.name, definition.name, false);
      baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    }
    const next = new Map<string, GatewayTool>();
    for (const { connection, definition } of identities) {
      const base = candidateName(connection.server.name, definition.name, false);
      let gatewayName = candidateName(connection.server.name, definition.name, (baseCounts.get(base) ?? 0) > 1);
      let counter = 2;
      while (next.has(gatewayName)) {
        gatewayName = candidateName(connection.server.name, `${definition.name}\0${counter++}`, true);
      }
      next.set(gatewayName, {
        gatewayName,
        server: connection.server,
        upstreamName: definition.name,
        definition: {
          ...definition,
          execution: definition.execution?.taskSupport === "optional" ? undefined : definition.execution
        }
      });
    }
    this.toolMap = next;
  }

  tools(): GatewayTool[] {
    return [...this.toolMap.values()];
  }

  statuses(): UpstreamStatus[] {
    return this.catalog.servers.map(server => this.statusMap.get(server) ?? {
      server: server.name,
      state: "failed",
      tools: 0,
      error: "Connection was not attempted"
    });
  }

  gatewayName(serverName: string, upstreamName: string): string | undefined {
    return this.tools().find(tool => tool.server.name === serverName && tool.upstreamName === upstreamName)?.gatewayName;
  }

  async call(gatewayName: string, args: Record<string, unknown> | undefined, signal?: AbortSignal): Promise<CallToolResult> {
    if (this.closing) throw new Error("Gateway is shutting down");
    const tool = this.toolMap.get(gatewayName);
    if (!tool) throw new Error(`Unknown gateway tool: ${gatewayName}`);
    const connection = this.connections.get(tool.server);
    if (!connection) throw new Error(`Upstream server is unavailable: ${tool.server.name}`);
    const result = await connection.client.callTool(
      { name: tool.upstreamName, arguments: args },
      undefined,
      { signal }
    );
    if (!("content" in result)) {
      throw new Error(`Task-based result from ${gatewayName} is not supported by this gateway version`);
    }
    return result;
  }

  errorMessage(error: unknown): string {
    return redact(error, this.secrets);
  }

  async close(): Promise<void> {
    if (!this.closePromise) {
      this.closing = true;
      const connections = [...this.connections.values()];
      const pendingClients = [...this.pendingClients];
      this.connections.clear();
      this.pendingClients.clear();
      this.refreshGenerations.clear();
      for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
      this.reconnectTimers.clear();
      this.reconnectAttempts.clear();
      for (const server of this.catalog.servers) {
        const current = this.statusMap.get(server);
        if (current && current.state !== "failed") {
          this.statusMap.set(server, { ...current, state: "closed", tools: 0 });
        }
      }
      this.toolMap = new Map();
      this.closePromise = Promise.allSettled(
        [...connections.map(connection => connection.client), ...pendingClients].map(client => this.closeClient(client))
      ).then(() => undefined);
    }
    await this.closePromise;
  }
}
