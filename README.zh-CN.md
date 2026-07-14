# MCP Capability Matchmaker

根据自然语言工作流，推荐尽量少、可解释的 MCP 工具组合。

项目可以导入本地 Registry 快照或 MCP manifest，完成工具相关度排序、
JSON Schema 必填参数检查、能力重叠分析、工具上下文成本估算，并生成
Claude、Cursor 或 Codex 的候选配置。

CLI 默认只读：不会安装、连接或执行任何 MCP Server。

## 快速开始

```bash
npm install
npm run build

node dist/cli.js recommend \
  "读取 Linear issue ENG-42，修改 GitHub repository，然后发送 Slack 通知" \
  --catalog examples/catalog.json
```

生成 Codex 候选配置：

```bash
node dist/cli.js recommend "读取 Linear issue" \
  --catalog examples/catalog.json \
  --format codex
```

导入 Registry 导出文件：

```bash
node dist/cli.js index examples/registry-export.json --output catalog.json
node dist/cli.js inspect --catalog catalog.json
```

## MVP 能力

- 从 JSON、YAML、本地文件或 HTTP URL 导入目录数据。
- 按任务语义和能力标签排序工具。
- 使用贪心覆盖算法控制工具数量。
- 显示必填参数、缺失参数、能力重叠和高风险工具。
- 估算注入模型上下文的工具 Schema token 数。
- 输出 Markdown、JSON、Claude、Cursor 和 Codex 格式。

## 边界

推荐结果不能证明工作流一定可执行，也不代表第三方 MCP Server 安全。
生成配置前后都应人工检查包名、命令、URL、环境变量和权限。

## 开发

```bash
npm install
npm run check
```

项目采用 MIT License。
