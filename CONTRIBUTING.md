# Contributing

Issues and pull requests are welcome. Keep the core recommendation path local,
deterministic, and explainable. New catalog adapters should include a small
fixture and a normalization test. New ranking features should include an
example showing why the selected tool set changes.

```bash
npm install
npm run check
```

Do not add credentials, private registry exports, or live production endpoints
to fixtures.
