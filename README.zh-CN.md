# MCP Capability Matchmaker

MCP Capability Matchmaker 现在是一个 MCP 网关，同时保留离线目录 CLI。
网关读取可信的目录文件，启动或连接其中配置的上游 MCP Server，动态发现
实时工具，并通过一个 stdio MCP 入口代理这些工具。CLI 仍可在不连接上游的
情况下导入、检查和推荐目录中的工具。

## 快速启动网关

```bash
npm install
npm run build
```

在 MCP 客户端中配置网关：

```json
{
  "mcpServers": {
    "capability-gateway": {
      "command": "node",
      "args": [
        "/项目绝对路径/mcp-capability-matchmaker/dist/mcp-server.js",
        "--catalog",
        "/目录绝对路径/catalog.json"
      ]
    }
  }
}
```

安装包同时提供 `mcp-capability-gateway` 可执行别名，历史别名
`mcp-capability-matchmaker` 继续保留。本地开发可运行：

```bash
npm run dev:mcp -- --catalog examples/catalog.json
```

网关会并行连接目录中的所有上游。某个上游失败时，其他健康上游仍可用。
实时发现的工具以 `server__tool` 形式暴露；非法字符会被规范化，重名时会
追加稳定后缀。调用会转发到原始上游，并保留 JSON Schema、annotations、
output schema 以及文本、图片、音频、嵌入资源和结构化结果等内容。

已连接的上游断开后，网关会立即撤下失效路由，并以指数退避自动重连（初始
1 秒，上限 30 秒）。重连成功后会重新发布实时工具并通知下游客户端；当前
重试次数和下次等待时间可通过 `gateway__inspect_catalog` 查看。

网关还提供两个只读内置工具：

| MCP 工具 | 用途 |
| --- | --- |
| `gateway__recommend_tools` | 根据当前已连接且可调用的实时工具进行推荐 |
| `gateway__inspect_catalog` | 返回配置上游、连接状态、实时工具数量和元数据缺口 |

网关下游入口使用 stdio；上游支持 stdio 和 Streamable HTTP。HTTP 认证应放在
`headers` 中。每个 `env` 或 `headers` 值都必须是完整的 `${ENV_VAR}` 占位符，
由网关进程环境解析。变量缺失时只禁用受影响的上游，诊断和错误消息不会
返回密钥值。

## 目录格式

目录使用 `version: 1`。网关场景中 `tools` 可以省略，默认为空数组；运行时
的 `tools/list` 结果是权威工具定义。静态工具信息仍可供离线 CLI 做排序和
元数据检查。

```json
{
  "version": 1,
  "servers": [
    {
      "name": "linear",
      "description": "读取和更新 Linear issue。",
      "transport": {
        "command": "npx",
        "args": ["-y", "@example/linear-mcp"],
        "env": { "LINEAR_API_KEY": "${LINEAR_API_KEY}" }
      },
      "tools": []
    },
    {
      "name": "slack",
      "transport": {
        "url": "https://mcp.example.com/slack",
        "headers": { "Authorization": "${SLACK_AUTHORIZATION}" }
      },
      "tools": []
    }
  ]
}
```

每个 transport 必须是二选一：stdio（`command`，可选 `args`、`env`）或
Streamable HTTP（`url`，可选 `headers`）。目录属于可执行配置：启动网关
可能执行本地命令，也可能访问远程网络服务。

## 离线 CLI

`mcp-match` CLI 不会启动、连接或执行 MCP Server。它用于规范化 Registry
导出文件、检查元数据质量和生成可解释的工具推荐：

```bash
node dist/cli.js index examples/registry-export.json --output catalog.json
node dist/cli.js inspect --catalog catalog.json
node dist/cli.js recommend \
  "读取 Linear issue ENG-42，修改 GitHub 仓库，然后通知 Slack" \
  --catalog catalog.json
```

| 命令 | 用途 |
| --- | --- |
| `mcp-match index <input>` | 从文件或 URL 规范化 JSON/YAML 目录 |
| `mcp-match inspect -c <catalog>` | 报告目录规模和元数据质量 |
| `mcp-match recommend <task> -c <catalog>` | 选择并解释尽量少的工具组合 |

输出格式支持 `markdown`、`json`、`claude`、`cursor` 和 `codex`。

## 当前边界

- 本版本只代理 Tools；不代理 Resources、Prompts、Sampling、Elicitation 和
  task-based execution。
- 网关会自动重连已断开的上游。首次启动即失败的上游仍保持隔离；修复配置或
  凭据后需要重启网关。
- 网关下游只支持 stdio；HTTP 网关入口、生产级鉴权、审计和限流不在本轮范围内。
- 单个上游失败会被隔离并显示在检查结果中；刷新失败时保留上一份工具快照，
  直到连接关闭。

## 开发

```bash
npm install
npm run check
```

项目采用 MIT License，详见 [SECURITY.md](SECURITY.md)。
