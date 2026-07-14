import { readFile, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import type { Catalog, Server, Tool } from "./types.js";

const environmentReferenceSchema = z.string().regex(
  /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/,
  "credential values must be a complete ${ENV_VAR} reference"
);

const toolSchema = z.object({
  name: z.string().min(1),
  description: z.string().default(""),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  capabilities: z.array(z.string()).optional(),
  risk: z.enum(["low", "medium", "high"]).optional()
});

const transportSchema = z.union([
  z.object({
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), environmentReferenceSchema).optional()
  }).strict(),
  z.object({
    url: z.string().url(),
    headers: z.record(z.string(), environmentReferenceSchema).optional()
  }).strict()
]);

const serverSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  homepage: z.string().optional(),
  transport: transportSchema.optional(),
  tools: z.array(toolSchema).default([])
});

const catalogSchema = z.object({
  version: z.literal(1),
  generatedAt: z.string().optional(),
  servers: z.array(serverSchema)
}).superRefine((catalog, context) => {
  const seen = new Set<string>();
  catalog.servers.forEach((server, index) => {
    if (seen.has(server.name)) {
      context.addIssue({
        code: "custom",
        path: ["servers", index, "name"],
        message: `duplicate server name: ${server.name}`
      });
    }
    seen.add(server.name);
  });
});

function normalizeTool(raw: Record<string, unknown>): Tool {
  const annotations = raw.annotations as Record<string, unknown> | undefined;
  return {
    name: String(raw.name ?? "unnamed-tool"),
    description: String(raw.description ?? ""),
    inputSchema: (raw.inputSchema ?? raw.input_schema) as Tool["inputSchema"],
    capabilities: Array.isArray(raw.capabilities)
      ? raw.capabilities.map(String)
      : undefined,
    risk: annotations?.destructiveHint === true ? "high" : undefined
  };
}

function normalizeServer(raw: Record<string, unknown>, index: number): Server {
  const nested = raw.server as Record<string, unknown> | undefined;
  const source = nested ?? raw;
  const tools = (source.tools ?? raw.tools ?? []) as Array<Record<string, unknown>>;
  const transport = transportSchema.safeParse(source.transport ?? raw.transport);
  return {
    name: String(source.name ?? raw.name ?? `server-${index + 1}`),
    description: String(source.description ?? raw.description ?? ""),
    homepage: typeof source.homepage === "string" ? source.homepage : undefined,
    transport: transport.success ? transport.data : undefined,
    tools: tools.map(normalizeTool)
  };
}

export async function loadCatalog(path: string): Promise<Catalog> {
  const body = await readFile(path, "utf8");
  const parsed = extname(path).match(/ya?ml/i) ? YAML.parse(body) : JSON.parse(body);
  return catalogSchema.parse(parsed) as Catalog;
}

export async function importCatalog(input: string, output: string): Promise<Catalog> {
  const body = input.startsWith("http://") || input.startsWith("https://")
    ? await fetch(input).then(async response => {
        if (!response.ok) throw new Error(`Registry request failed: ${response.status}`);
        return response.text();
      })
    : await readFile(input, "utf8");
  const parsed = input.match(/ya?ml(?:\?|$)/i) ? YAML.parse(body) : JSON.parse(body);
  const rows = Array.isArray(parsed) ? parsed : parsed.servers ?? parsed.data ?? parsed.results ?? [parsed];
  const catalog: Catalog = {
    version: 1,
    generatedAt: new Date().toISOString(),
    servers: rows.map(normalizeServer).filter((server: Server) => server.tools.length > 0 || Boolean(server.transport))
  };
  await writeFile(output, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
  return catalog;
}

export function inspectCatalog(catalog: Catalog) {
  const tools = catalog.servers.flatMap(server => server.tools);
  return {
    servers: catalog.servers.length,
    tools: tools.length,
    highRiskTools: tools.filter(tool => tool.risk === "high").length,
    toolsWithoutDescriptions: tools.filter(tool => !tool.description.trim()).length,
    toolsWithoutSchemas: tools.filter(tool => !tool.inputSchema).length
  };
}
