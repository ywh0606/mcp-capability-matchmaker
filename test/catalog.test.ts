import { mkdtemp, readFile } from "node:fs/promises";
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
});
