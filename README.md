# MCP Capability Matchmaker

Find the smallest explainable MCP tool set for a natural-language workflow.

This package is both a standard MCP server and a command-line tool. The MCP
server uses stdio and can be added directly to Codex, Claude Desktop, Cursor,
or another MCP client.

## Use as an MCP server

Install dependencies and build once:

```bash
npm install
npm run build
```

Add the server to a client, passing the catalog it should analyze:

```json
{
  "mcpServers": {
    "capability-matchmaker": {
      "command": "node",
      "args": [
        "/absolute/path/to/mcp-capability-matchmaker/dist/mcp-server.js",
        "--catalog",
        "/absolute/path/to/catalog.json"
      ]
    }
  }
}
```

Codex `config.toml` equivalent:

```toml
[mcp_servers.capability-matchmaker]
command = "node"
args = ["/absolute/path/to/mcp-capability-matchmaker/dist/mcp-server.js", "--catalog", "/absolute/path/to/catalog.json"]
```

The default catalog can alternatively be set with `MCP_MATCH_CATALOG`. Each
tool call can override it with `catalogPath`.

The server exposes two local, read-only tools:

| MCP tool | Purpose |
| --- | --- |
| `recommend_tools` | Recommend an explainable, size-limited tool set for a workflow |
| `inspect_catalog` | Report catalog size, risk counts, and metadata gaps |

For local development, run `npm run dev:mcp -- --catalog examples/catalog.json`.

MCP Capability Matchmaker indexes a local registry snapshot or MCP manifest,
ranks tools by task relevance, checks required JSON Schema inputs, removes
redundant capabilities, estimates tool-context cost, and generates candidate
configuration for Claude, Cursor, or Codex.

It is deliberately read-only: the CLI never installs, connects to, or executes
an MCP server.

## Why this exists

MCP registries answer “what servers exist?” They do not yet answer:

- Which tools cover this workflow?
- What is the smallest useful combination?
- Which required inputs are still missing?
- Are multiple tools exposing the same capability?
- How much tool-schema context will the selection consume?

## Quick start

```bash
npm install
npm run build

node dist/cli.js inspect --catalog examples/catalog.json

node dist/cli.js recommend \
  "Read Linear issue ENG-42, modify the GitHub repository, then send a Slack notification" \
  --catalog examples/catalog.json
```

Generate a candidate client configuration:

```bash
node dist/cli.js recommend "Read a Linear issue" \
  --catalog examples/catalog.json \
  --format codex
```

Normalize a registry export or local MCP catalog:

```bash
node dist/cli.js index examples/registry-export.json --output catalog.json
```

HTTP(S) JSON exports are accepted by `index` as well. Registry formats are
still evolving, so the MVP normalizer accepts common `servers`, `data`, and
`results` arrays. A normalized catalog always has this shape:

```json
{
  "version": 1,
  "servers": [
    {
      "name": "example",
      "transport": { "command": "npx", "args": ["example-mcp"] },
      "tools": [
        {
          "name": "search",
          "description": "Search records",
          "capabilities": ["search"],
          "inputSchema": {
            "type": "object",
            "properties": { "query": { "type": "string" } },
            "required": ["query"]
          }
        }
      ]
    }
  ]
}
```

## Commands

| Command | Purpose |
| --- | --- |
| `mcp-match index <input>` | Normalize JSON/YAML catalog data from a file or URL |
| `mcp-match inspect -c <catalog>` | Report catalog size and metadata quality |
| `mcp-match recommend <task> -c <catalog>` | Select and explain a minimal tool set |

Output formats: `markdown`, `json`, `claude`, `cursor`, and `codex`.

## How selection works

1. Tokenize the task and expand a small transparent synonym list.
2. Rank tool and server descriptions with an IDF-weighted text score.
3. Prefer tools that cover currently uncovered task terms.
4. Stop at the configured tool limit.
5. Report required JSON Schema inputs, overlap, risk, and context estimate.

No embedding API, LLM, telemetry service, or account is required.

## Current limitations

- Registry metadata and tool descriptions can be incomplete.
- The matcher does not prove that a multi-tool workflow is executable.
- Input availability is inferred from task text; it is intentionally
  conservative.
- Generated configuration is a reviewable candidate, not an installation
  instruction or safety endorsement.

## Roadmap

- Official MCP Registry adapter with versioned fixtures.
- Optional local embedding reranker.
- Tool-to-tool input/output compatibility graph.
- Context-budget optimization and policy filters.
- Signed catalog snapshots and provenance display.

## Development

```bash
npm install
npm run check
```

MIT licensed. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
