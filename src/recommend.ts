import type { Catalog, RankedTool, Recommendation, Tool } from "./types.js";
import { estimateTokens, tokenize } from "./text.js";

function requiredInputs(tool: Tool): string[] {
  return tool.inputSchema?.required?.map(String) ?? [];
}

function inferKnownInputs(task: string, tool: Tool): string[] {
  const tokens = tokenize(task);
  const properties = Object.keys(tool.inputSchema?.properties ?? {});
  return properties.filter(property => tokens.some(token => property.toLowerCase().includes(token)));
}

function rank(catalog: Catalog, task: string): RankedTool[] {
  const taskTerms = tokenize(task);
  const documents = catalog.servers.flatMap(server => server.tools.map(tool => ({ server, tool })));
  const toolTerms = documents.map(({ tool }) => tokenize([
    tool.name, tool.description, ...(tool.capabilities ?? []), ...Object.keys(tool.inputSchema?.properties ?? {})
  ].filter(Boolean).join(" ")));
  const documentTerms = documents.map(({ server }, index) => [
    ...new Set([...toolTerms[index], ...tokenize([server.name, server.description].filter(Boolean).join(" "))])
  ]);
  const documentFrequency = new Map<string, number>();
  for (const terms of documentTerms) {
    for (const term of new Set(terms)) documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
  }

  return documents.map(({ server, tool }, index) => {
    const terms = documentTerms[index];
    const matchedTerms = taskTerms.filter(taskTerm => toolTerms[index].some(term => term === taskTerm));
    const score = matchedTerms.reduce((total, term) => {
      const frequency = documentFrequency.get(term) ?? 0;
      return total + Math.log(1 + documents.length / (1 + frequency));
    }, 0) + (tool.capabilities?.filter(capability => task.toLowerCase().includes(capability.toLowerCase())).length ?? 0) * 2;
    const required = requiredInputs(tool);
    const known = inferKnownInputs(task, tool);
    return {
      id: `${server.name}/${tool.name}`,
      server,
      tool,
      score: Number(score.toFixed(3)),
      matchedTerms,
      capabilities: [...new Set([...(tool.capabilities ?? []), ...matchedTerms])],
      requiredInputs: required,
      missingInputs: required.filter(input => !known.includes(input)),
      estimatedTokens: estimateTokens({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })
    };
  }).sort((left, right) => right.score - left.score);
}

export function recommend(catalog: Catalog, task: string, maxTools = 5): Recommendation {
  const taskTerms = tokenize(task);
  const ranked = rank(catalog, task).filter(item => item.score > 0);
  const uncovered = new Set(taskTerms);
  const selected: RankedTool[] = [];
  const remaining = [...ranked];

  while (remaining.length > 0 && selected.length < maxTools && uncovered.size > 0) {
    const candidate = remaining
      .map(item => ({ item, gain: item.matchedTerms.filter(term => uncovered.has(term)).length }))
      .sort((left, right) => right.gain - left.gain || right.item.score - left.item.score)[0];
    if (!candidate || candidate.gain === 0) break;
    selected.push(candidate.item);
    candidate.item.matchedTerms.forEach(term => uncovered.delete(term));
    remaining.splice(remaining.indexOf(candidate.item), 1);
  }

  if (selected.length === 0 && ranked[0]) selected.push(ranked[0]);
  const capabilityOwners = new Map<string, string[]>();
  for (const item of selected) {
    for (const capability of item.capabilities) {
      capabilityOwners.set(capability, [...(capabilityOwners.get(capability) ?? []), item.id]);
    }
  }
  const overlaps = [...capabilityOwners.entries()]
    .filter(([, tools]) => tools.length > 1)
    .map(([capability, tools]) => ({ capability, tools }));
  const warnings = selected.flatMap(item => [
    ...(item.tool.risk === "high" ? [`${item.id} is marked high risk; require confirmation before execution.`] : []),
    ...(item.missingInputs.length ? [`${item.id} still needs: ${item.missingInputs.join(", ")}.`] : [])
  ]);
  if (uncovered.size > 0) warnings.push(`No confident tool match for: ${[...uncovered].join(", ")}.`);

  return {
    task,
    selected,
    alternatives: ranked.filter(item => !selected.includes(item)).slice(0, 5),
    uncoveredTerms: [...uncovered],
    overlaps,
    estimatedContextTokens: selected.reduce((sum, item) => sum + item.estimatedTokens, 0),
    warnings
  };
}
