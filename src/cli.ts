#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { Command } from "commander";
import { importCatalog, inspectCatalog, loadCatalog } from "./catalog.js";
import { recommend } from "./recommend.js";
import { renderConfig, renderMarkdown } from "./render.js";

const program = new Command()
  .name("mcp-match")
  .description("Recommend the smallest explainable MCP tool set for a workflow.")
  .version("0.3.0");

program.command("index")
  .description("Normalize a registry export, URL, or local manifest into a catalog.")
  .argument("<input>", "JSON/YAML path or HTTP(S) URL")
  .option("-o, --output <path>", "catalog output", "catalog.json")
  .action(async (input, options) => {
    const catalog = await importCatalog(input, options.output);
    console.log(`Indexed ${catalog.servers.length} servers into ${options.output}.`);
  });

program.command("inspect")
  .description("Show catalog quality and coverage statistics.")
  .requiredOption("-c, --catalog <path>", "normalized catalog")
  .action(async options => console.log(JSON.stringify(inspectCatalog(await loadCatalog(options.catalog)), null, 2)));

program.command("recommend")
  .description("Recommend a minimal set of MCP tools for a task.")
  .argument("<task>", "natural-language workflow")
  .requiredOption("-c, --catalog <path>", "normalized catalog")
  .option("--max-tools <number>", "maximum selected tools", "5")
  .option("-f, --format <format>", "markdown, json, claude, cursor, or codex", "markdown")
  .option("-o, --output <path>", "write output to a file")
  .action(async (task, options) => {
    const result = recommend(await loadCatalog(options.catalog), task, Number(options.maxTools));
    const content = options.format === "json"
      ? `${JSON.stringify(result, null, 2)}\n`
      : ["claude", "cursor", "codex"].includes(options.format)
        ? renderConfig(result, options.format)
        : renderMarkdown(result);
    if (options.output) await writeFile(options.output, content, "utf8");
    else process.stdout.write(content);
  });

program.parseAsync().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
