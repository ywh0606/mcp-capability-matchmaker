export type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  description?: string;
  enum?: unknown[];
  default?: unknown;
  [key: string]: unknown;
};

export type StdioTransportConfig = {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  url?: never;
  headers?: never;
};

export type StreamableHttpTransportConfig = {
  url: string;
  headers?: Record<string, string>;
  command?: never;
  args?: never;
  env?: never;
};

export type TransportConfig = StdioTransportConfig | StreamableHttpTransportConfig;

export type Tool = {
  name: string;
  description: string;
  inputSchema?: JsonSchema;
  capabilities?: string[];
  risk?: "low" | "medium" | "high";
};

export type Server = {
  name: string;
  description?: string;
  homepage?: string;
  transport?: TransportConfig;
  tools: Tool[];
};

export type Catalog = {
  version: 1;
  generatedAt?: string;
  servers: Server[];
};

export type RankedTool = {
  id: string;
  server: Server;
  tool: Tool;
  score: number;
  matchedTerms: string[];
  capabilities: string[];
  requiredInputs: string[];
  missingInputs: string[];
  estimatedTokens: number;
};

export type Recommendation = {
  task: string;
  selected: RankedTool[];
  alternatives: RankedTool[];
  uncoveredTerms: string[];
  overlaps: Array<{ capability: string; tools: string[] }>;
  estimatedContextTokens: number;
  warnings: string[];
};
