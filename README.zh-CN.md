# MCP Capability Matchmaker

根据自然语言工作流，推荐尽量少、可解释的 MCP 工具组合。

本项目现在既是标准 MCP Server，也是命令行工具。MCP Server 使用 stdio，
可以直接接入 Codex、Claude Desktop、Cursor 或其他 MCP 客户端。

## 作为 MCP Server 使用

先安装依赖并构建：

```bash
npm install
npm run build
```

在客户端配置中传入要分析的目录文件：

```json
{
  "mcpServers": {
    "capability-matchmaker": {
      "command": "node",
      "args": [
        "/项目绝对路径/dist/mcp-server.js",
        "--catalog",
        "/目录绝对路径/catalog.json"
      ]
    }
  }
}
```

Codex `config.toml` 配置：

```toml
[mcp_servers.capability-matchmaker]
command = "node"
args = ["/项目绝对路径/dist/mcp-server.js", "--catalog", "/目录绝对路径/catalog.json"]
```

也可以通过环境变量 `MCP_MATCH_CATALOG` 设置默认目录；单次工具调用可用
`catalogPath` 覆盖。Server 暴露两个本地只读工具：

- `recommend_tools`：根据自然语言工作流推荐有限、可解释的工具组合。
- `inspect_catalog`：检查目录规模、风险标记和元数据缺口。

本地开发可运行：`npm run dev:mcp -- --catalog examples/catalog.json`。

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
