import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import { createUpstreamTransport, GatewayRuntime } from "../src/gateway.js";
import { createGatewayServer } from "../src/mcp-server.js";
import type { Catalog } from "../src/types.js";

async function catalogFile(catalog: Catalog): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "mcp-gateway-"));
  const path = join(directory, "catalog.json");
  await writeFile(path, JSON.stringify(catalog), "utf8");
  return path;
}

function configuredCatalog(): Catalog {
  return {
    version: 1,
    servers: [
      {
        name: "alpha",
        description: "Send alpha messages",
        transport: { command: "unused" },
        tools: [{ name: "echo", description: "Send an alpha message", capabilities: ["send", "message"] }]
      },
      {
        name: "beta",
        transport: { url: "https://example.invalid/mcp" },
        tools: [{ name: "echo", description: "Echo through beta" }]
      },
      {
        name: "offline",
        transport: {
          url: "https://example.invalid/mcp",
          headers: { Authorization: "${GATEWAY_TEST_TOKEN}" }
        },
        tools: []
      }
    ]
  };
}

describe("MCP gateway", () => {
  const cleanup: Array<() => Promise<unknown>> = [];

  afterEach(async () => {
    await Promise.allSettled(cleanup.splice(0).map(close => close()));
    delete process.env.GATEWAY_TEST_TOKEN;
    delete process.env.GATEWAY_TEST_ENV;
    delete process.env.GATEWAY_TEST_AUTHORIZATION;
  });

  it("resolves complete stdio and HTTP credential references without retaining placeholders", () => {
    process.env.GATEWAY_TEST_ENV = "stdio-secret";
    process.env.GATEWAY_TEST_AUTHORIZATION = "Bearer http-secret";
    const secrets: string[] = [];
    const stdio = createUpstreamTransport({
      name: "stdio",
      transport: { command: "unused", env: { API_KEY: "${GATEWAY_TEST_ENV}" } },
      tools: []
    }, secrets) as unknown as { _serverParams: { env: Record<string, string> } };
    const http = createUpstreamTransport({
      name: "http",
      transport: {
        url: "https://mcp.example.com",
        headers: { Authorization: "${GATEWAY_TEST_AUTHORIZATION}" }
      },
      tools: []
    }, secrets) as unknown as { _requestInit: { headers: Record<string, string> } };

    expect(stdio._serverParams.env.API_KEY).toBe("stdio-secret");
    expect(http._requestInit.headers.Authorization).toBe("Bearer http-secret");
    expect(secrets).toEqual(["stdio-secret", "Bearer http-secret"]);
  });

  it("degrades only an upstream whose required environment variable is missing", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [
        { name: "healthy", transport: { command: "unused" }, tools: [] },
        {
          name: "missing-secret",
          transport: { command: "unused", env: { TOKEN: "${GATEWAY_TEST_ENV}" } },
          tools: []
        }
      ]
    };
    const runtime = await GatewayRuntime.connect(catalog, {
      clientFactory: () => ({
        async connect() {},
        async listTools() { return { tools: [] }; },
        async callTool() { return { content: [] }; },
        async close() {}
      })
    });
    expect(runtime.statuses().map(status => status.state)).toEqual(["connected", "failed"]);
    expect(runtime.statuses()[1].error).toContain("GATEWAY_TEST_ENV");
    await runtime.close();
  });

  it("discovers, namespaces, and transparently proxies upstream tools", async () => {
    const received: Array<{ server: string; value: string }> = [];
    const upstreamTransports = new Map<string, Transport>();

    for (const serverName of ["alpha", "beta"]) {
      const upstream = new McpServer({ name: serverName, version: "1.0.0" });
      upstream.registerTool("echo", {
        description: `Echo from ${serverName}`,
        inputSchema: { value: z.string() },
        outputSchema: { echoed: z.string() },
        annotations: { readOnlyHint: true, idempotentHint: true }
      }, async ({ value }) => {
        received.push({ server: serverName, value });
        return {
          content: [
            { type: "text", text: `${serverName}:${value}` },
            { type: "image", data: "aW1hZ2U=", mimeType: "image/png" }
          ],
          structuredContent: { echoed: value }
        };
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await upstream.connect(serverTransport);
      upstreamTransports.set(serverName, clientTransport);
      cleanup.push(() => upstream.close());
    }

    process.env.GATEWAY_TEST_TOKEN = "super-secret-token";
    const path = await catalogFile(configuredCatalog());
    const gateway = await createGatewayServer(path, {
      transportFactory(server, secrets) {
        if (server.name === "offline") {
          secrets.push(process.env.GATEWAY_TEST_TOKEN!);
          throw new Error(`connection rejected for ${process.env.GATEWAY_TEST_TOKEN}`);
        }
        return upstreamTransports.get(server.name)!;
      }
    });
    cleanup.push(() => gateway.close());

    const downstream = new Client({ name: "gateway-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await gateway.connect(serverTransport);
    await downstream.connect(clientTransport);
    cleanup.push(() => downstream.close());

    const listed = await downstream.listTools();
    expect(listed.tools.map(tool => tool.name)).toEqual([
      "gateway__recommend_tools", "gateway__inspect_catalog", "alpha__echo", "beta__echo"
    ]);
    const alpha = listed.tools.find(tool => tool.name === "alpha__echo");
    expect(alpha?.description).toBe("Echo from alpha");
    expect(alpha?.annotations?.readOnlyHint).toBe(true);
    expect(alpha?.outputSchema?.properties).toHaveProperty("echoed");

    const result = await downstream.callTool({ name: "alpha__echo", arguments: { value: "hello" } });
    expect(result.content).toEqual([
      { type: "text", text: "alpha:hello" },
      { type: "image", data: "aW1hZ2U=", mimeType: "image/png" }
    ]);
    expect(result.structuredContent).toEqual({ echoed: "hello" });
    expect(received).toEqual([{ server: "alpha", value: "hello" }]);

    const inspection = await downstream.callTool({ name: "gateway__inspect_catalog", arguments: {} });
    const inspectionContent = (inspection as CallToolResult).content;
    const body = JSON.parse(
      inspectionContent[0].type === "text" ? inspectionContent[0].text : "{}"
    );
    expect(body.connectedServers).toBe(2);
    expect(body.upstreams.find((item: { server: string }) => item.server === "offline").error)
      .toContain("[REDACTED]");
    expect(JSON.stringify(body)).not.toContain("super-secret-token");

    const recommendation = await downstream.callTool({
      name: "gateway__recommend_tools", arguments: { task: "Send an alpha message" }
    });
    const recommendationContent = (recommendation as CallToolResult).content;
    const recommendationBody = JSON.parse(recommendationContent[0].type === "text"
      ? recommendationContent[0].text
      : "{}");
    expect(recommendationBody.selected[0].gatewayTool).toBe("alpha__echo");
  });

  it("isolates connection failures and closes every connected client once", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [
        { name: "ok", transport: { command: "unused" }, tools: [] },
        { name: "bad", transport: { command: "unused" }, tools: [] }
      ]
    };
    let closes = 0;
    const runtime = await GatewayRuntime.connect(catalog, {
      transportFactory: () => ({} as Transport),
      clientFactory: server => ({
        async connect() {
          if (server.name === "bad") throw new Error("unavailable");
        },
        async listTools() { return { tools: [] }; },
        async callTool() { return { content: [] }; },
        async close() { closes += 1; }
      })
    });

    expect(runtime.statuses().map(status => status.state)).toEqual(["connected", "failed"]);
    await runtime.close();
    await runtime.close();
    expect(closes).toBe(2);
  });

  it("makes concurrent closes wait for the same upstream cleanup", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [{ name: "slow-close", transport: { command: "unused" }, tools: [] }]
    };
    let finishClose: (() => void) | undefined;
    const runtime = await GatewayRuntime.connect(catalog, {
      transportFactory: () => ({} as Transport),
      clientFactory: () => ({
        async connect() {},
        async listTools() { return { tools: [] }; },
        async callTool() { return { content: [] }; },
        close: () => new Promise<void>(resolve => { finishClose = resolve; })
      })
    });
    let firstFinished = false;
    let secondFinished = false;
    const first = runtime.close().then(() => { firstFinished = true; });
    const second = runtime.close().then(() => { secondFinished = true; });
    await Promise.resolve();
    expect([firstFinished, secondFinished]).toEqual([false, false]);
    finishClose?.();
    await Promise.all([first, second]);
    expect([firstFinished, secondFinished]).toEqual([true, true]);
  });

  it("refreshes tools atomically and removes routes when an upstream closes", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [{ name: "dynamic", transport: { command: "unused" }, tools: [] }]
    };
    let notify: ((error: Error | null, tools: import("@modelcontextprotocol/sdk/types.js").Tool[] | null) => void) | undefined;
    let closeUpstream: (() => void) | undefined;
    let currentTools: import("@modelcontextprotocol/sdk/types.js").Tool[] = [
      { name: "first", inputSchema: { type: "object" } }
    ];
    const runtime = await GatewayRuntime.connect(catalog, {
      transportFactory: () => ({} as Transport),
      clientFactory: (_server, onChanged) => {
        notify = onChanged;
        return {
          async connect() {},
          async listTools() {
            return { tools: currentTools };
          },
          async callTool() { return { content: [] }; },
          async close() {},
          set onclose(handler: (() => void) | undefined) { closeUpstream = handler; }
        };
      }
    });
    let changes = 0;
    runtime.onToolsChanged(() => { changes += 1; });

    currentTools = [{ name: "second", inputSchema: { type: "object" } }];
    notify?.(null, null);
    await expect.poll(() => runtime.tools().map(tool => tool.gatewayName)).toEqual(["dynamic__second"]);
    expect(runtime.tools().map(tool => tool.gatewayName)).toEqual(["dynamic__second"]);
    expect(runtime.statuses()[0].state).toBe("connected");
    expect(changes).toBe(1);

    notify?.(new Error("refresh failed"), null);
    expect(runtime.tools().map(tool => tool.gatewayName)).toEqual(["dynamic__second"]);
    expect(runtime.statuses()[0].state).toBe("degraded");

    closeUpstream?.();
    expect(runtime.tools()).toEqual([]);
    expect(runtime.statuses()[0].state).toBe("reconnecting");
    expect(changes).toBe(2);
    await runtime.close();
  });

  it("reconnects a closed upstream with exponential backoff and restores its routes", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [{ name: "recovering", transport: { command: "unused" }, tools: [] }]
    };
    let closeUpstream: (() => void) | undefined;
    let connects = 0;
    let failSecond: (() => void) | undefined;
    const runtime = await GatewayRuntime.connect(catalog, {
      reconnectInitialDelayMs: 100,
      reconnectMaxDelayMs: 200,
      transportFactory: () => ({} as Transport),
      clientFactory: () => ({
        async connect() {
          connects += 1;
          if (connects === 2) {
            await new Promise<void>((_resolve, reject) => {
              failSecond = () => reject(new Error("still unavailable"));
            });
          }
        },
        async listTools() {
          return { tools: [{ name: `tool-${connects}`, inputSchema: { type: "object" } }] };
        },
        async callTool() { return { content: [] }; },
        async close() {},
        set onclose(handler: (() => void) | undefined) { closeUpstream = handler; }
      })
    });

    expect(runtime.tools()[0].gatewayName).toBe("recovering__tool-1");
    closeUpstream?.();
    expect(runtime.tools()).toEqual([]);
    expect(runtime.statuses()[0]).toMatchObject({
      state: "reconnecting", reconnectAttempt: 1, reconnectInMs: 100
    });
    await expect.poll(() => connects).toBe(2);
    failSecond?.();
    await expect.poll(() => runtime.statuses()[0].reconnectAttempt).toBe(2);
    expect(runtime.statuses()[0].reconnectInMs).toBe(200);
    await expect.poll(() => connects).toBe(3);
    await expect.poll(() => runtime.tools()[0]?.gatewayName).toBe("recovering__tool-3");
    expect(runtime.statuses()[0]).toMatchObject({ state: "connected", tools: 1 });
    expect(runtime.statuses()[0].reconnectAttempt).toBeUndefined();
    await runtime.close();
  });

  it("can disable reconnect for embedders that manage recovery themselves", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [{ name: "optional", transport: { command: "unused" }, tools: [] }]
    };
    let closeUpstream: (() => void) | undefined;
    let connects = 0;
    const runtime = await GatewayRuntime.connect(catalog, {
      reconnect: false,
      transportFactory: () => ({} as Transport),
      clientFactory: () => ({
        async connect() { connects += 1; },
        async listTools() { return { tools: [] }; },
        async callTool() { return { content: [] }; },
        async close() {},
        set onclose(handler: (() => void) | undefined) { closeUpstream = handler; }
      })
    });
    closeUpstream?.();
    expect(runtime.statuses()[0].state).toBe("closed");
    await new Promise(resolve => setTimeout(resolve, 15));
    expect(connects).toBe(1);
    await runtime.close();
  });

  it("ignores a stale close event after a replacement connection is healthy", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [{ name: "identity", transport: { command: "unused" }, tools: [] }]
    };
    const closeHandlers: Array<(() => void) | undefined> = [];
    let clients = 0;
    const runtime = await GatewayRuntime.connect(catalog, {
      reconnectInitialDelayMs: 0,
      reconnectMaxDelayMs: 0,
      transportFactory: () => ({} as Transport),
      clientFactory: () => {
        const index = clients++;
        return {
          async connect() {},
          async listTools() {
            return { tools: [{ name: `tool-${index}`, inputSchema: { type: "object" } }] };
          },
          async callTool() { return { content: [] }; },
          async close() {},
          set onclose(handler: (() => void) | undefined) { closeHandlers[index] = handler; }
        };
      }
    });

    closeHandlers[0]?.();
    await expect.poll(() => runtime.tools()[0]?.gatewayName).toBe("identity__tool-1");
    closeHandlers[0]?.();
    expect(runtime.tools()[0]?.gatewayName).toBe("identity__tool-1");
    expect(runtime.statuses()[0].state).toBe("connected");
    await runtime.close();
  });

  it("notifies downstream clients after an upstream tool-list refresh", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [{ name: "dynamic", transport: { command: "unused" }, tools: [] }]
    };
    const path = await catalogFile(catalog);
    let notify: ((error: Error | null, tools: import("@modelcontextprotocol/sdk/types.js").Tool[] | null) => void) | undefined;
    let tools = [{ name: "first", inputSchema: { type: "object" as const } }];
    const gateway = await createGatewayServer(path, {
      transportFactory: () => ({} as Transport),
      clientFactory: (_server, onChanged) => {
        notify = onChanged;
        return {
          async connect() {},
          async listTools() { return { tools }; },
          async callTool() { return { content: [] }; },
          async close() {}
        };
      }
    });
    cleanup.push(() => gateway.close());

    let refreshed: import("@modelcontextprotocol/sdk/types.js").Tool[] | null = null;
    const downstream = new Client(
      { name: "list-changed-test", version: "1.0.0" },
      { listChanged: { tools: { autoRefresh: true, onChanged: (_error, next) => { refreshed = next; } } } }
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await gateway.connect(serverTransport);
    await downstream.connect(clientTransport);
    cleanup.push(() => downstream.close());

    tools = [{ name: "second", inputSchema: { type: "object" } }];
    notify?.(null, null);
    await expect.poll(() => refreshed?.map(tool => tool.name)).toContain("dynamic__second");
  });

  it("keeps the newest snapshot when upstream refreshes overlap", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [{ name: "racing", transport: { command: "unused" }, tools: [] }]
    };
    let notify: ((error: Error | null, tools: import("@modelcontextprotocol/sdk/types.js").Tool[] | null) => void) | undefined;
    const refreshes: Array<{
      resolve: (tools: import("@modelcontextprotocol/sdk/types.js").Tool[]) => void;
      reject: (error: Error) => void;
    }> = [];
    let calls = 0;
    const runtime = await GatewayRuntime.connect(catalog, {
      transportFactory: () => ({} as Transport),
      clientFactory: (_server, onChanged) => {
        notify = onChanged;
        return {
          async connect() {},
          async listTools() {
            if (calls++ === 0) return { tools: [{ name: "initial", inputSchema: { type: "object" } }] };
            return new Promise((resolve, reject) => refreshes.push({
              resolve: tools => resolve({ tools }),
              reject
            }));
          },
          async callTool() { return { content: [] }; },
          async close() {}
        };
      }
    });

    notify?.(null, null);
    notify?.(null, null);
    await expect.poll(() => refreshes.length).toBe(2);
    refreshes[1].resolve([{ name: "newest", inputSchema: { type: "object" } }]);
    await expect.poll(() => runtime.tools()[0].gatewayName).toBe("racing__newest");
    refreshes[0].reject(new Error("stale refresh failed"));
    await Promise.resolve();
    expect(runtime.tools()[0].gatewayName).toBe("racing__newest");
    expect(runtime.statuses()[0].state).toBe("connected");
    expect(runtime.statuses()[0].error).toBeUndefined();
    await runtime.close();
  });

  it("does not revive a closed upstream when an in-flight refresh fails", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [{ name: "closing", transport: { command: "unused" }, tools: [] }]
    };
    let notify: ((error: Error | null, tools: import("@modelcontextprotocol/sdk/types.js").Tool[] | null) => void) | undefined;
    let closeUpstream: (() => void) | undefined;
    let rejectRefresh: ((error: Error) => void) | undefined;
    let calls = 0;
    const runtime = await GatewayRuntime.connect(catalog, {
      transportFactory: () => ({} as Transport),
      clientFactory: (_server, onChanged) => {
        notify = onChanged;
        return {
          async connect() {},
          async listTools() {
            if (calls++ === 0) return { tools: [{ name: "initial", inputSchema: { type: "object" } }] };
            return new Promise((_resolve, reject) => { rejectRefresh = reject; });
          },
          async callTool() { return { content: [] }; },
          async close() {},
          set onclose(handler: (() => void) | undefined) { closeUpstream = handler; }
        };
      }
    });

    notify?.(null, null);
    await expect.poll(() => rejectRefresh).toBeTypeOf("function");
    closeUpstream?.();
    expect(runtime.statuses()[0].state).toBe("reconnecting");
    rejectRefresh?.(new Error("refresh failed after close"));
    await Promise.resolve();
    expect(runtime.statuses()[0].state).toBe("reconnecting");
    expect(runtime.tools()).toEqual([]);
    await runtime.close();
  });

  it("closes upstreams when the downstream connection closes", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [{ name: "upstream", transport: { command: "unused" }, tools: [] }]
    };
    const path = await catalogFile(catalog);
    let upstreamClosed = false;
    const gateway = await createGatewayServer(path, {
      transportFactory: () => ({} as Transport),
      clientFactory: () => ({
        async connect() {},
        async listTools() { return { tools: [] }; },
        async callTool() { return { content: [] }; },
        async close() { upstreamClosed = true; }
      })
    });
    const downstream = new Client({ name: "disconnect-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await gateway.connect(serverTransport);
    await downstream.connect(clientTransport);
    await downstream.close();
    await expect.poll(() => upstreamClosed).toBe(true);
    expect(gateway.status()[0].state).toBe("closed");
    await gateway.close();
  });

  it("publishes stable valid names for collisions, reserved names, and long names", async () => {
    const long = "x".repeat(140);
    const catalog: Catalog = {
      version: 1,
      servers: [
        { name: "a/b", transport: { command: "unused" }, tools: [] },
        { name: "a?b", transport: { command: "unused" }, tools: [] },
        { name: "gateway", transport: { command: "unused" }, tools: [] },
        { name: long, transport: { command: "unused" }, tools: [] }
      ]
    };
    const runtime = await GatewayRuntime.connect(catalog, {
      transportFactory: () => ({} as Transport),
      clientFactory: server => ({
        async connect() {},
        async listTools() {
          return {
            tools: [{
              name: server.name === "gateway" ? "recommend_tools" : "read file",
              inputSchema: { type: "object" }
            }]
          };
        },
        async callTool() { return { content: [] }; },
        async close() {}
      })
    });
    const names = runtime.tools().map(tool => tool.gatewayName);
    expect(new Set(names).size).toBe(4);
    expect(names.every(name => /^[A-Za-z0-9._-]{1,128}$/.test(name))).toBe(true);
    expect(names).not.toContain("gateway__recommend_tools");
    await runtime.close();
  });

  it("filters required task tools, strips optional task declarations, and preserves call results", async () => {
    const catalog: Catalog = {
      version: 1,
      servers: [{ name: "tasks", transport: { command: "unused" }, tools: [] }]
    };
    let receivedSignal: AbortSignal | undefined;
    const businessError = {
      isError: true,
      content: [{ type: "text" as const, text: "upstream validation failed" }],
      structuredContent: { code: "INVALID" },
      _meta: { traceId: "safe-trace" }
    };
    const runtime = await GatewayRuntime.connect(catalog, {
      transportFactory: () => ({} as Transport),
      clientFactory: () => ({
        async connect() {},
        async listTools() {
          return {
            tools: [
              {
                name: "required-task",
                inputSchema: { type: "object" },
                execution: { taskSupport: "required" as const }
              },
              {
                name: "optional-task",
                inputSchema: {
                  type: "object",
                  oneOf: [{ required: ["value"] }, { required: ["fallback"] }],
                  $defs: { identifier: { type: "string", pattern: "^[a-z]+$" } }
                },
                execution: { taskSupport: "optional" as const }
              }
            ]
          };
        },
        async callTool(_params, _schema, options) {
          receivedSignal = options?.signal;
          return businessError;
        },
        async close() {}
      })
    });

    expect(runtime.tools()).toHaveLength(1);
    expect(runtime.tools()[0].definition.execution).toBeUndefined();
    expect(runtime.tools()[0].definition.inputSchema).toEqual({
      type: "object",
      oneOf: [{ required: ["value"] }, { required: ["fallback"] }],
      $defs: { identifier: { type: "string", pattern: "^[a-z]+$" } }
    });
    const controller = new AbortController();
    await expect(runtime.call("tasks__optional-task", {}, controller.signal)).resolves.toEqual(businessError);
    expect(receivedSignal).toBe(controller.signal);
    await runtime.close();
  });
});
