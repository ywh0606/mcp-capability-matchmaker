# Changelog

## 0.4.0 - 2026-07-15

- Automatically reconnect upstreams that close after a successful connection.
- Remove stale routes during outages and republish live tools after recovery.
- Use bounded exponential backoff and expose retry status through gateway
  inspection.
- Guard refresh and close callbacks by client identity so stale events cannot
  replace or remove a newer connection.
- Cancel pending retries and close in-flight clients during gateway shutdown.

## 0.3.0 - 2026-07-14

- Upgrade the static recommendation server into a runtime MCP gateway.
- Connect configured stdio and Streamable HTTP upstreams in parallel and
  dynamically discover their tools.
- Proxy live tools as `server__tool`, preserving upstream schemas, annotations,
  output schemas, and result content.
- Isolate failed upstreams and expose connection health and live tool counts
  through the gateway inspection tool.
- Add environment-variable placeholder resolution with secret redaction for
  stdio environments and HTTP headers.
- Add the `mcp-capability-gateway` executable alias while retaining existing
  package entry points.
- Keep the offline catalog import, inspect, recommend, and render workflows.

## 0.2.0 - 2026-07-14

- Add a standards-based MCP server over stdio.
- Expose read-only tools for workflow recommendation and catalog inspection.
- Support a default catalog through a command-line argument or environment variable.

## 0.1.0 - 2026-07-14

- Add JSON/YAML/URL catalog normalization.
- Add explainable minimal MCP tool-set recommendation.
- Report missing inputs, capability overlap, risk, and context estimates.
- Generate candidate Claude, Cursor, and Codex configurations.
- Add English and Chinese workflow matching examples.
