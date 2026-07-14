# Contributing

Issues and pull requests are welcome. Keep the recommendation path local,
deterministic, and explainable. Gateway changes must preserve upstream failure
isolation and must not expose resolved credentials in MCP results. New catalog
adapters should include a small fixture and a normalization test. New proxy
features should use in-memory MCP servers rather than live production endpoints.
New ranking features should include an example showing why selection changes.

```bash
npm install
npm run check
```

Do not add credentials, private registry exports, or live production endpoints
to fixtures.
