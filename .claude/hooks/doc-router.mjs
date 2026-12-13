#!/usr/bin/env node
// UserPromptSubmit hook: points Claude at the doc for the area a prompt is about.
// Whatever this prints is added to Claude's context. It prints nothing when no keyword matches.
// Keep ROUTES in sync with "Where detail lives" in CLAUDE.md and docs/README.md.

const ROUTES = [
  { doc: 'docs/table-extraction.md', keywords: ['table', 'ingest', 'upload', 'pdf', 'chunk', 'page', 'scan', 'ocr', 'vision', 'embedding'] },
  { doc: 'docs/answers-and-citations.md', keywords: ['answer', 'citation', 'cite', 'refus', 'retriev', 'search', 'prompt', 'hallucin', 'ground', 'injection', 'stream'] },
  { doc: 'docs/data-lifecycle.md', keywords: ['privacy', 'private', 'isolation', 'user_id', 'version', 'delete', 'cascade', 'auth', 'session', 'login'] },
  { doc: 'docs/model-providers.md', keywords: ['provider', 'adapter', 'anthropic', 'claude', 'openai', 'gemini', 'model'] },
  { doc: 'docs/deployment.md', keywords: ['deploy', 'docker', 'compose', 'render', 'env', 'migration', 'hosting'] },
  { doc: 'docs/evals.md', keywords: ['eval', 'test', 'threshold', 'cutoff', 'accuracy'] },
];

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let prompt = '';
  try { prompt = String(JSON.parse(raw).prompt ?? '').toLowerCase(); } catch { return; }
  const docs = ROUTES.filter((r) => r.keywords.some((k) => prompt.includes(k))).map((r) => r.doc);
  if (docs.length === 0) return;
  process.stdout.write(
    `Docs for this area (read before changing related code, and update in the same commit): ${docs.join(', ')}. ` +
    'Why things are the way they are: docs/decisions.md.\n',
  );
});
