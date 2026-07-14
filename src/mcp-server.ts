#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { inspectCatalog, loadCatalog } from "./catalog.js";
import { recommend } from "./recommend.js";
import type { RankedTool, Recommendation, Server } from "./types.js";

const SERVER_NAME = "mcp-capability-matchmaker";
const SERVER_VERSION = "0.2.0";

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

function summarizeTool(item: RankedTool) {
  return {
    id: item.id,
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
  const { env, ...transport } = server.transport;
  return {
    name: server.name,
    description: server.description,
    homepage: server.homepage,
    transport: {
      ...transport,
      ...(env ? { environmentVariables: Object.keys(env) } : {})
    }
  };
}

function summarizeRecommendation(result: Recommendation) {
  const selectedServers = new Map(result.selected.map(item => [item.server.name, item.server]));
  return {
    task: result.task,
    selected: result.selected.map(summarizeTool),
    alternatives: result.alternatives.map(summarizeTool),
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
  const server = createMatchmakerServer(defaultCatalogPath);
  await server.connect(new StdioServerTransport());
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
