import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { importCatalog, inspectCatalog, loadCatalog } from "../src/catalog.js";

describe("catalog", () => {
  it("normalizes a registry-style export", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mcp-match-"));
    const output = join(directory, "catalog.json");
    const input = fileURLToPath(new URL("../examples/registry-export.json", import.meta.url));
    const catalog = await importCatalog(input, output);
    expect(catalog.servers[0].tools[0].name).toBe("create_event");
    expect(JSON.parse(await readFile(output, "utf8")).version).toBe(1);
  });

  it("inspects catalog quality", async () => {
    const input = fileURLToPath(new URL("../examples/catalog.json", import.meta.url));
    const summary = inspectCatalog(await loadCatalog(input));
    expect(summary.servers).toBe(4);
    expect(summary.tools).toBe(6);
    expect(summary.highRiskTools).toBe(1);
  });

  it("defaults static tools and accepts only complete credential references", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mcp-match-"));
    const valid = join(directory, "valid.json");
    await writeFile(valid, JSON.stringify({
      version: 1,
      servers: [{
        name: "remote",
        transport: {
          url: "https://mcp.example.com",
          headers: { Authorization: "${REMOTE_AUTHORIZATION}" }
        }
      }]
    }), "utf8");
    expect((await loadCatalog(valid)).servers[0].tools).toEqual([]);

    const invalid = join(directory, "invalid.json");
    await writeFile(invalid, JSON.stringify({
      version: 1,
      servers: [{
        name: "remote",
        transport: {
          url: "https://mcp.example.com",
          headers: { Authorization: "Bearer ${REMOTE_TOKEN}" }
        }
      }]
    }), "utf8");
    await expect(loadCatalog(invalid)).rejects.toThrow("complete ${ENV_VAR} reference");
  });

  it("rejects ambiguous transports and duplicate server names", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mcp-match-"));
    const path = join(directory, "invalid.json");
    await writeFile(path, JSON.stringify({
      version: 1,
      servers: [
        { name: "duplicate", transport: { command: "one", url: "https://mcp.example.com" } },
        { name: "duplicate", transport: { command: "two" } }
      ]
    }), "utf8");
    await expect(loadCatalog(path)).rejects.toThrow();
  });
});
