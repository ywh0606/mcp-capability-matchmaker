import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMatchmakerServer, isMainModule } from "../src/mcp-server.js";

const catalogPath = fileURLToPath(new URL("../examples/catalog.json", import.meta.url));

describe("MCP server", () => {
  const server = createMatchmakerServer(catalogPath);
  const client = new Client({ name: "matchmaker-test", version: "1.0.0" });

  beforeEach(async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterEach(async () => {
    await Promise.all([client.close(), server.close()]);
  });

  it("advertises its read-only tools", async () => {
    const result = await client.listTools();
    expect(result.tools.map(tool => tool.name)).toEqual(["recommend_tools", "inspect_catalog"]);
    expect(result.tools.every(tool => tool.annotations?.readOnlyHint)).toBe(true);
  });

  it("recommends tools through MCP", async () => {
    const result = await client.callTool({
      name: "recommend_tools",
      arguments: { task: "Read a Linear issue and notify Slack" }
    });
    expect(result.isError).not.toBe(true);
    const content = (result as CallToolResult).content;
    const body = JSON.parse(content[0].type === "text" ? content[0].text : "{}");
    expect(body.selected.map((item: { id: string }) => item.id)).toEqual([
      "linear/get_issue",
      "slack/post_message"
    ]);
    expect(body.servers.map((item: { name: string }) => item.name)).toEqual(["linear", "slack"]);
    expect(body.servers[0].transport.environmentVariables).toEqual(["LINEAR_API_KEY"]);
    expect(JSON.stringify(body)).not.toContain("${LINEAR_API_KEY}");
    expect(body.selected[0].server).toBe("linear");
    expect(body.selected[0].server).not.toHaveProperty("tools");
  });

  it("returns a tool error when no catalog is configured", async () => {
    const unconfiguredServer = createMatchmakerServer("");
    const unconfiguredClient = new Client({ name: "unconfigured-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      unconfiguredServer.connect(serverTransport),
      unconfiguredClient.connect(clientTransport)
    ]);
    const result = await unconfiguredClient.callTool({
      name: "inspect_catalog",
      arguments: {}
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("No catalog configured");
    await Promise.all([unconfiguredClient.close(), unconfiguredServer.close()]);
  });
});

describe("MCP executable", () => {
  it("recognizes an npm-style symlink as the main module", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mcp-match-entry-"));
    const modulePath = join(directory, "mcp-server.js");
    const binPath = join(directory, "mcp-capability-matchmaker");
    await writeFile(modulePath, "", "utf8");
    await symlink(modulePath, binPath);
    expect(isMainModule(new URL(`file://${modulePath}`).href, binPath)).toBe(true);
  });
});
