#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Server as ProtocolServer } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { inspectCatalog, loadCatalog } from "./catalog.js";
import { GatewayRuntime, type GatewayOptions } from "./gateway.js";
import { recommend } from "./recommend.js";
import type { Catalog, RankedTool, Recommendation, Server, Tool } from "./types.js";

const SERVER_NAME = "mcp-capability-matchmaker";
const SERVER_VERSION = "0.3.0";

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const;

function toolResult(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }]
  };
}

function toolError(error: unknown) {
  return {
    isError: true,
    content: [{
      type: "text" as const,
      text: error instanceof Error ? error.message : String(error)
    }]
  };
}

function summarizeTool(item: RankedTool, runtime?: GatewayRuntime) {
  return {
    id: item.id,
    gatewayTool: runtime?.gatewayName(item.server.name, item.tool.name),
    server: item.server.name,
    tool: {
      name: item.tool.name,
      description: item.tool.description,
      capabilities: item.tool.capabilities,
      risk: item.tool.risk
    },
    score: item.score,
    matchedTerms: item.matchedTerms,
    requiredInputs: item.requiredInputs,
    missingInputs: item.missingInputs,
    estimatedTokens: item.estimatedTokens
  };
}

function summarizeServer(server: Server) {
  if (!server.transport) {
    return { name: server.name, description: server.description, homepage: server.homepage };
  }
  return {
    name: server.name,
    description: server.description,
    homepage: server.homepage,
    transport: server.transport.command !== undefined
      ? {
          command: server.transport.command,
          args: server.transport.args,
          ...(server.transport.env ? { environmentVariables: Object.keys(server.transport.env) } : {})
        }
      : {
          url: "[configured]",
          ...(server.transport.headers ? { headerNames: Object.keys(server.transport.headers) } : {})
        }
  };
}

function summarizeRecommendation(result: Recommendation, runtime?: GatewayRuntime) {
  const selectedServers = new Map(result.selected.map(item => [item.server.name, item.server]));
  return {
    task: result.task,
    selected: result.selected.map(item => summarizeTool(item, runtime)),
    alternatives: result.alternatives.map(item => summarizeTool(item, runtime)),
    servers: [...selectedServers.values()].map(summarizeServer),
    uncoveredTerms: result.uncoveredTerms,
    overlaps: result.overlaps,
    estimatedContextTokens: result.estimatedContextTokens,
    warnings: result.warnings
  };
}

function resolveCatalogPath(override: string | undefined, defaultCatalogPath: string | undefined): string {
  const path = override ?? defaultCatalogPath;
  if (!path) {
    throw new Error(
      "No catalog configured. Pass catalogPath to the tool, start the server with --catalog <path>, " +
      "or set MCP_MATCH_CATALOG."
    );
  }
  return path;
}

/** Create a server instance without connecting it, so hosts and tests can supply their own transport. */
export function createMatchmakerServer(defaultCatalogPath = process.env.MCP_MATCH_CATALOG): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool("recommend_tools", {
    title: "Recommend MCP tools",
    description: "Recommend a small, explainable set of MCP tools for a natural-language workflow.",
    annotations: readOnlyAnnotations,
    inputSchema: {
      task: z.string().min(1).describe("Natural-language workflow to match against the catalog."),
      catalogPath: z.string().min(1).optional()
        .describe("Catalog JSON/YAML path. Overrides the server's configured default."),
      maxTools: z.number().int().min(1).max(50).default(5)
        .describe("Maximum number of tools to select.")
    }
  }, async ({ task, catalogPath, maxTools }) => {
    try {
      const catalog = await loadCatalog(resolveCatalogPath(catalogPath, defaultCatalogPath));
      return toolResult(summarizeRecommendation(recommend(catalog, task, maxTools)));
    } catch (error) {
      return toolError(error);
    }
  });

  server.registerTool("inspect_catalog", {
    title: "Inspect MCP catalog",
    description: "Report catalog size, risk metadata, and missing descriptions or input schemas.",
    annotations: readOnlyAnnotations,
    inputSchema: {
      catalogPath: z.string().min(1).optional()
        .describe("Catalog JSON/YAML path. Overrides the server's configured default.")
    }
  }, async ({ catalogPath }) => {
    try {
      const catalog = await loadCatalog(resolveCatalogPath(catalogPath, defaultCatalogPath));
      return toolResult(inspectCatalog(catalog));
    } catch (error) {
      return toolError(error);
    }
  });

  return server;
}

function liveCatalog(catalog: Catalog, runtime: GatewayRuntime): Catalog {
  return {
    ...catalog,
    servers: catalog.servers.map(server => {
      const discovered = runtime.tools().filter(item => item.server === server);
      const metadata = new Map(server.tools.map(tool => [tool.name, tool]));
      return {
        ...server,
        tools: discovered.map(item => {
          const existing = metadata.get(item.upstreamName);
          return {
            name: item.upstreamName,
            description: item.definition.description ?? existing?.description ?? "",
            inputSchema: item.definition.inputSchema as Tool["inputSchema"],
            capabilities: existing?.capabilities,
            risk: existing?.risk ?? (item.definition.annotations?.destructiveHint ? "high" : undefined)
          };
        })
      };
    })
  };
}

export type GatewayServer = {
  server: ProtocolServer;
  runtime: GatewayRuntime;
  connect(transport: Transport): Promise<void>;
  status(): ReturnType<GatewayRuntime["statuses"]>;
  close(): Promise<void>;
};

/** Connect configured upstreams, discover their tools, and expose them through one MCP server. */
export async function createGatewayServer(catalogPath: string, options: GatewayOptions = {}): Promise<GatewayServer> {
  const catalog = await loadCatalog(catalogPath);
  const runtime = await GatewayRuntime.connect(catalog, options);
  const server = new ProtocolServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: { listChanged: true } } }
  );
  const recommendInput = z.object({
    task: z.string().min(1),
    maxTools: z.number().int().min(1).max(50).default(5)
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "gateway__recommend_tools",
        title: "Recommend gateway tools",
        description: "Recommend a small, explainable set of connected gateway tools for a workflow.",
        annotations: readOnlyAnnotations,
        inputSchema: {
          type: "object" as const,
          properties: {
            task: { type: "string", minLength: 1, description: "Natural-language workflow to match." },
            maxTools: { type: "integer", minimum: 1, maximum: 50, default: 5 }
          },
          required: ["task"]
        }
      },
      {
        name: "gateway__inspect_catalog",
        title: "Inspect MCP gateway",
        description: "Report upstream connection health and live catalog quality without exposing credentials.",
        annotations: readOnlyAnnotations,
        inputSchema: { type: "object" as const, properties: {} }
      },
      ...runtime.tools().map(item => ({
        ...item.definition,
        name: item.gatewayName,
        _meta: {
          ...item.definition._meta,
          "io.github.ywh0606.gateway/upstream": {
            server: item.server.name,
            tool: item.upstreamName
          }
        }
      }))
    ]
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    try {
      if (request.params.name === "gateway__recommend_tools") {
        const { task, maxTools } = recommendInput.parse(request.params.arguments ?? {});
        return toolResult(summarizeRecommendation(
          recommend(liveCatalog(catalog, runtime), task, maxTools), runtime
        ));
      }
      if (request.params.name === "gateway__inspect_catalog") {
        const discoveredCatalog = liveCatalog(catalog, runtime);
        return toolResult({
          ...inspectCatalog(discoveredCatalog),
          configuredServers: catalog.servers.length,
          connectedServers: runtime.statuses().filter(status =>
            status.state === "connected" || status.state === "degraded"
          ).length,
          upstreams: runtime.statuses()
        });
      }
      return await runtime.call(request.params.name, request.params.arguments, extra.signal);
    } catch (error) {
      return toolError(runtime.errorMessage(error));
    }
  });

  runtime.onToolsChanged(() => {
    if (server.transport) void server.sendToolListChanged().catch(() => undefined);
  });

  let closePromise: Promise<void> | undefined;
  let closeStarted = false;
  const gateway: GatewayServer = {
    server,
    runtime,
    connect: transport => server.connect(transport),
    status: () => runtime.statuses(),
    async close() {
      if (!closePromise) {
        closeStarted = true;
        const runtimeClose = runtime.close();
        closePromise = Promise.allSettled([runtimeClose, server.close()]).then(() => undefined);
      }
      await closePromise;
    }
  };
  server.onclose = () => {
    if (!closeStarted) void gateway.close();
  };
  return gateway;
}

function catalogArgument(args: string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--catalog") {
      const value = args[index + 1];
      if (!value || value.startsWith("-")) throw new Error("--catalog requires a path");
      return value;
    }
    if (argument.startsWith("--catalog=")) {
      const value = argument.slice("--catalog=".length);
      if (!value) throw new Error("--catalog requires a path");
      return value;
    }
  }
  return undefined;
}

export async function runStdioServer(args = process.argv.slice(2)): Promise<void> {
  const defaultCatalogPath = catalogArgument(args) ?? process.env.MCP_MATCH_CATALOG;
  const catalogPath = resolveCatalogPath(undefined, defaultCatalogPath);
  const gateway = await createGatewayServer(catalogPath);
  try {
    await gateway.connect(new StdioServerTransport());
  } catch (error) {
    await gateway.close();
    throw error;
  }
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await gateway.close();
    process.exitCode = 0;
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

export function isMainModule(moduleUrl: string, argvPath: string | undefined): boolean {
  if (!argvPath) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(argvPath);
  } catch {
    return false;
  }
}

const isEntrypoint = isMainModule(import.meta.url, process.argv[1]);
if (isEntrypoint) {
  runStdioServer().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
