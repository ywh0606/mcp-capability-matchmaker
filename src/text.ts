const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into",
  "is", "it", "of", "on", "or", "the", "to", "with", "using", "then", "please"
]);

const CONCEPTS: Record<string, string[]> = {
  read: ["read", "get", "fetch", "读取", "查询"],
  modify: ["modify", "update", "edit", "write", "change", "修改", "更新"],
  send: ["send", "post", "notify", "notification", "message", "发送", "通知"],
  issue: ["issue", "ticket", "jira", "bug", "工单"],
  repository: ["repository", "repo", "code", "仓库", "代码库"],
  search: ["search", "find", "query", "lookup", "搜索", "查找"],
  file: ["file", "document", "content", "文件", "文档"]
};

const ALIASES = new Map(
  Object.entries(CONCEPTS).flatMap(([concept, aliases]) => aliases.map(alias => [alias, concept]))
);

export function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const latin = lower.match(/[a-z0-9_./-]{2,}/g) ?? [];
  const concepts = Object.entries(CONCEPTS)
    .filter(([, aliases]) => aliases.some(alias => lower.includes(alias)))
    .map(([concept]) => concept);
  const normalizedLatin = latin
    .filter(term => !STOPWORDS.has(term))
    .filter(term => !/\d/.test(term))
    .map(term => ALIASES.get(term) ?? term);
  return [...new Set([...normalizedLatin, ...concepts])];
}

export function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4);
}
