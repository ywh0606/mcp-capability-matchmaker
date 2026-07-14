import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { recommend } from "../src/recommend.js";
import { renderConfig, renderMarkdown } from "../src/render.js";
import type { Catalog } from "../src/types.js";

const catalog = JSON.parse(
  await readFile(new URL("../examples/catalog.json", import.meta.url), "utf8")
) as Catalog;

describe("recommend", () => {
  it("selects tools spanning a multi-service workflow", () => {
    const result = recommend(
      catalog,
      "Read Linear issue ENG-42, modify the GitHub repository, then send a Slack notification",
      5
    );
    const ids = result.selected.map(item => item.id);
    expect(ids).toContain("linear/get_issue");
    expect(ids).toContain("github/create_pull_request");
    expect(ids).toContain("slack/post_message");
    expect(result.estimatedContextTokens).toBeGreaterThan(0);
  });

  it("keeps the same minimal workflow for Chinese input", () => {
    const result = recommend(
      catalog,
      "读取 Linear issue ENG-42，修改 GitHub repository，然后发送 Slack 通知",
      5
    );
    expect(result.selected.map(item => item.id)).toEqual([
      "linear/get_issue",
      "github/create_pull_request",
      "slack/post_message"
    ]);
    expect(result.uncoveredTerms).not.toContain("eng-42");
  });

  it("surfaces required inputs and high-risk tools", () => {
    const result = recommend(catalog, "Modify a GitHub repository and open a pull request");
    const pullRequest = result.selected.find(item => item.id === "github/create_pull_request");
    expect(pullRequest?.missingInputs).toContain("branch");
    expect(result.warnings.some(warning => warning.includes("high risk"))).toBe(true);
  });

  it("limits the selected set", () => {
    const result = recommend(catalog, "Read Linear issue and notify Slack", 1);
    expect(result.selected).toHaveLength(1);
  });
});

describe("rendering", () => {
  it("renders an explainable report", () => {
    const report = renderMarkdown(recommend(catalog, "Send a Slack message"));
    expect(report).toContain("slack/post_message");
    expect(report).toContain("Estimated tool context");
  });

  it("generates candidate client configuration", () => {
    const result = recommend(catalog, "Read a Linear issue");
    expect(renderConfig(result, "claude")).toContain("mcpServers");
    expect(renderConfig(result, "codex")).toContain("[mcp_servers.");
  });
});
