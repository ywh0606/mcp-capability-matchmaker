import type { Recommendation, Server } from "./types.js";

export function renderMarkdown(result: Recommendation): string {
  const lines = [
    `# MCP capability recommendation`,
    "",
    `**Task:** ${result.task}`,
    `**Estimated tool context:** ~${result.estimatedContextTokens} tokens`,
    "",
    "## Selected tools",
    ""
  ];
  if (!result.selected.length) lines.push("No matching tools found.");
  result.selected.forEach((item, index) => {
    lines.push(
      `${index + 1}. **${item.id}** — score ${item.score}`,
      `   - Why: ${item.matchedTerms.join(", ") || "best available semantic match"}`,
      `   - Required inputs: ${item.requiredInputs.join(", ") || "none"}`,
      `   - Missing inputs: ${item.missingInputs.join(", ") || "none"}`
    );
  });
  if (result.overlaps.length) {
    lines.push("", "## Capability overlap", "");
    result.overlaps.forEach(overlap => lines.push(`- ${overlap.capability}: ${overlap.tools.join(", ")}`));
  }
  if (result.warnings.length) {
    lines.push("", "## Warnings", "", ...result.warnings.map(warning => `- ${warning}`));
  }
  return `${lines.join("\n")}\n`;
}

function serverConfig(server: Server) {
  if (!server.transport) return null;
  const value: Record<string, unknown> = {};
  if (server.transport.command !== undefined) {
    value.command = server.transport.command;
    if (server.transport.args) value.args = server.transport.args;
    if (server.transport.env) value.env = server.transport.env;
  } else {
    value.url = server.transport.url;
    if (server.transport.headers) value.headers = server.transport.headers;
  }
  return value;
}

export function renderConfig(result: Recommendation, target: "claude" | "cursor" | "codex") {
  const entries = [...new Map(result.selected.map(item => [item.server.name, item.server])).values()]
    .map(server => [server.name, serverConfig(server)] as const)
    .filter((entry): entry is [string, NonNullable<ReturnType<typeof serverConfig>>] => entry[1] !== null);
  const servers = Object.fromEntries(entries);
  if (target === "codex") {
    return Object.entries(servers).map(([name, config]) => {
      const lines = [`[mcp_servers.${JSON.stringify(name)}]`];
      for (const [key, value] of Object.entries(config)) lines.push(`${key} = ${JSON.stringify(value)}`);
      return lines.join("\n");
    }).join("\n\n") + "\n";
  }
  return `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`;
}
