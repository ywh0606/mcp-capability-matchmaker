# Security

MCP Capability Matchmaker has two deliberately different modes:

- The offline `mcp-match` CLI reads metadata and writes candidate
  configuration. It does not install, connect to, or execute MCP servers.
- The stdio gateway is an execution boundary. It starts configured stdio
  commands and connects to configured Streamable HTTP URLs, then forwards tool
  calls to those upstreams.

Treat every gateway catalog as trusted executable configuration. Before
starting it, review command names, package arguments, URLs, HTTP headers,
environment-variable references, and the permissions of
each upstream. Pin package versions where practical and use a dedicated process
environment with only the credentials the selected upstreams need.

Secrets must be supplied through the gateway process environment and referenced
as complete `${ENV_VAR}` placeholders in `env` or `headers` (for example, put a
complete `Authorization` value in `MCP_AUTHORIZATION`). Do not put tokens
directly in catalog files or URL user-info. The gateway redacts resolved secret
values from connection errors and diagnostics, but logs emitted by an upstream
process are outside the gateway's control.

The gateway currently exposes only Tools and uses stdio downstream. It does not
provide OAuth, gateway-level authentication, auditing, rate limiting, or
automatic reconnect. Run it with the least privileges needed, isolate risky
upstreams, and inspect `gateway__inspect_catalog` before relying on a degraded
configuration.

To report a vulnerability, use a private GitHub security advisory rather than a
public issue. Include reproduction steps, affected versions, and whether the
issue involves catalog parsing, process execution, transport handling, or
secret disclosure. Do not include live credentials in the report.
