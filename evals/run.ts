/**
 * Runs the eval set against a running app (docs/evals.md).
 *
 *   pnpm eval --provider anthropic            run, grade, print, save evals/results/<provider>-<date>.json
 *   pnpm eval --provider anthropic --sweep    the same, then the gate 1 cutoff sweep over this run
 *   pnpm eval --replay <results.json> [--cutoff 0.3]   regrade a saved run (no app, no model calls)
 *
 * Options: --url (default http://localhost:8080); --pace <seconds> waits between questions,
 * for free-tier keys with low per-minute limits (e.g. --pace 6 on a free Gemini key). The app's own config decides the models
 * and the cutoff; --provider only names the results file. For a sweep, run the app with
 * SIMILARITY_CUTOFF=0 so gate 1 refuses nothing and every question reaches the model.
 *
 * It signs up a fresh throwaway account, uploads evals/docs, asks every question, and
 * leaves the account in place (delete it from the app if you want it gone).
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  askEventSchema,
  chatResponseSchema,
  documentListSchema,
  documentResponseSchema,
  type DocumentSummary,
  type Message,
} from "@app/shared";
import { CASES, DOCUMENTS, type Case, type DocName, type Group } from "./cases";
import { atCutoff, grade, sweep, type Outcome, type SweepRow } from "./grade";

const here = dirname(fileURLToPath(import.meta.url));
const MIME: Record<string, string> = { ".pdf": "application/pdf", ".md": "text/markdown", ".txt": "text/plain" };
const READY_TIMEOUT_MS = 300_000;

const { values: args } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:8080" },
    pace: { type: "string", default: "0" },
    provider: { type: "string" },
    sweep: { type: "boolean", default: false },
    replay: { type: "string" },
    cutoff: { type: "string" },
  },
});

class Client {
  private cookie = "";
  constructor(private readonly base: string) {}

  async call(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(`${this.base}/api${path}`, {
      ...init,
      headers: {
        ...(init.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...init.headers,
      },
    });
    const set = res.headers.getSetCookie().find((c) => c.startsWith("sid="));
    if (set) this.cookie = set.split(";")[0] ?? "";
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${res.status} ${await res.text()}`);
    return res;
  }

  async json<T>(schema: z.ZodType<T>, path: string, init?: RequestInit): Promise<T> {
    return schema.parse(await (await this.call(path, init)).json());
  }
}

function upload(file: string): FormData {
  const ext = file.slice(file.lastIndexOf("."));
  const body = new FormData();
  body.append("file", new Blob([readFileSync(join(here, "docs", file))], { type: MIME[ext] ?? "application/octet-stream" }), file);
  return body;
}

async function waitUntil(client: Client, done: (docs: DocumentSummary[]) => boolean): Promise<DocumentSummary[]> {
  const start = Date.now();
  for (;;) {
    const { documents } = await client.json(documentListSchema, "/docs");
    const failed = documents.find((d) => d.latest?.status === "failed");
    if (failed) throw new Error(`${failed.title} failed to process: ${failed.latest?.error ?? "unknown"}`);
    if (done(documents)) return documents;
    if (Date.now() - start > READY_TIMEOUT_MS) throw new Error("documents not ready in time");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Asks one question and returns the final assistant message from the event stream. */
async function ask(client: Client, chatId: string, question: string): Promise<Message> {
  const res = await client.call(`/chats/${chatId}/messages`, {
    method: "POST",
    body: JSON.stringify({ question }),
    headers: { Accept: "text/event-stream" },
  });
  const text = await res.text();
  for (const block of text.split("\n\n").reverse()) {
    const data = block
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => l.slice(6))
      .join("\n");
    if (data === "") continue;
    const event = askEventSchema.parse(JSON.parse(data));
    if (event.type === "done" || event.type === "error") return event.message;
  }
  throw new Error("the answer stream ended without a final message");
}

const paceMs = z.coerce.number().min(0).max(120).parse(args.pace) * 1000;

async function run(): Promise<{ outcomes: Outcome[]; seconds: number }> {
  const started = Date.now();
  const client = new Client(args.url);
  const email = `eval-${Date.now()}@example.test`;
  await client.call("/auth/signup", {
    method: "POST",
    body: JSON.stringify({ email, password: randomBytes(18).toString("base64url") }),
  });
  log(`signed up ${email}; uploading ${Object.keys(DOCUMENTS).length} documents`);

  const ids = new Map<DocName, string>();
  for (const [name, file] of Object.entries(DOCUMENTS) as Array<[DocName, string]>) {
    const doc = await client.json(documentResponseSchema, "/docs", { method: "POST", body: upload(file) });
    ids.set(name, doc.document.id);
  }
  await waitUntil(client, (docs) => docs.every((d) => d.latest?.status === "ready"));
  const names = new Map([...ids].map(([name, id]) => [id, name]));
  const docOf = (id: string): DocName | "other" => names.get(id) ?? "other";
  log("all documents ready");

  const outcomes: Outcome[] = [];
  for (const c of CASES) {
    if (c.newVersion) await newVersion(client, ids, c.newVersion);
    const chat = await client.json(chatResponseSchema, "/chats", {
      method: "POST",
      body: JSON.stringify(scopeBody(c, ids)),
    });
    for (const turn of c.turns) {
      if (paceMs > 0) await new Promise((r) => setTimeout(r, paceMs));
      const message = await ask(client, chat.chat.id, turn.question);
      const outcome = grade(turn, message, docOf);
      outcomes.push(outcome);
      log(`${outcome.pass ? "pass" : "FAIL"}  ${turn.id.padEnd(11)} ${outcome.bestSimilarity.toFixed(3)}  ${outcome.reasons.join("; ")}`);
    }
  }
  return { outcomes, seconds: Math.round((Date.now() - started) / 1000) };
}

function scopeBody(c: Case, ids: Map<DocName, string>): { scope: "all" | "selected"; documentIds: string[] } {
  if (c.scope === "all") return { scope: "all", documentIds: [] };
  return { scope: "selected", documentIds: c.scope.map((d) => ids.get(d) ?? "") };
}

async function newVersion(client: Client, ids: Map<DocName, string>, v: { doc: DocName; file: string }): Promise<void> {
  const id = ids.get(v.doc) ?? "";
  const { document } = await client.json(documentResponseSchema, `/docs/${id}/versions`, { method: "POST", body: upload(v.file) });
  const target = document.latest?.versionNo;
  await waitUntil(client, (docs) => docs.some((d) => d.id === id && d.current?.versionNo === target));
  log(`${v.doc} is now version ${target}`);
}

const GROUPS: Group[] = [
  "text",
  "table",
  "unanswerable",
  "off-topic",
  "follow-up (first turn)",
  "follow-up",
  "scope",
  "version",
  "planted instruction",
];

function summary(outcomes: Outcome[]): Array<{ group: string; passed: number; total: number }> {
  const rows: Array<{ group: string; passed: number; total: number }> = GROUPS.map((group) => {
    const all = outcomes.filter((o) => o.group === group);
    return { group, passed: all.filter((o) => o.pass).length, total: all.length };
  });
  rows.push({ group: "all", passed: outcomes.filter((o) => o.pass).length, total: outcomes.length });
  return rows;
}

function printSummary(outcomes: Outcome[], title: string): void {
  log(`\n${title}`);
  log("| Group | Passed |\n| --- | --- |");
  for (const r of summary(outcomes)) log(`| ${r.group} | ${r.passed} / ${r.total} |`);
  const unsupported = outcomes.filter((o) => o.unsupported > 0).length;
  log(`\nAnswers with an unsupported unit: ${unsupported}`);
  for (const o of outcomes.filter((x) => !x.pass)) log(`- ${o.id}: ${o.reasons.join("; ")}`);
}

function printSweep(rows: SweepRow[]): void {
  log("\n| Cutoff | Correct answers | Wrong answers | Wrong refusals | Correct refusals | Errors |");
  log("| --- | --- | --- | --- | --- | --- |");
  let prev = "";
  for (const r of rows) {
    const key = `${r.correctAnswers}/${r.wrongAnswers}/${r.wrongRefusals}/${r.correctRefusals}/${r.errors}`;
    // Every 0.05, plus every cutoff where a count changes.
    if (key !== prev || Math.round(r.cutoff * 100) % 5 === 0) {
      log(`| ${r.cutoff.toFixed(2)} | ${r.correctAnswers} | ${r.wrongAnswers} | ${r.wrongRefusals} | ${r.correctRefusals} | ${r.errors} |`);
    }
    prev = key;
  }
}

/** Rough token counts from text lengths (about 4 characters a token), for a cost estimate. */
function tokenEstimate(outcomes: Outcome[]): { input: number; output: number } {
  let input = 0;
  let output = 0;
  for (const o of outcomes) {
    if (o.status === "error") continue;
    // System prompt and wrapping (~600 tokens), the question, and the sources sent.
    input += 600 + o.question.length / 4 + o.sourceChars / 4;
    output += o.status === "complete" ? o.content.length / 4 : 60;
    if (o.searchQuery !== null) {
      input += 400;
      output += 30;
    }
  }
  return { input: Math.round(input), output: Math.round(output) };
}

function log(line: string): void {
  process.stdout.write(`${line}\n`);
}

const savedRunSchema = z.object({
  provider: z.string(),
  date: z.string(),
  outcomes: z.array(z.custom<Outcome>((v) => typeof v === "object" && v !== null)),
});

async function main(): Promise<void> {
  if (args.replay) {
    const saved = savedRunSchema.parse(JSON.parse(readFileSync(args.replay, "utf8")));
    const cutoff = args.cutoff === undefined ? undefined : z.coerce.number().min(0).max(1).parse(args.cutoff);
    const outcomes = cutoff === undefined ? saved.outcomes : saved.outcomes.map((o) => atCutoff(o, cutoff));
    printSummary(outcomes, `${saved.provider}, ${saved.date}${cutoff === undefined ? "" : `, replayed at cutoff ${cutoff}`}`);
    printSweep(sweep(saved.outcomes));
    return;
  }
  const provider = z.string().regex(/^[a-z0-9-]+$/, "--provider names the results file, e.g. anthropic").parse(args.provider);
  const { outcomes, seconds } = await run();
  printSummary(outcomes, `${provider}: ${seconds} s`);
  const tokens = tokenEstimate(outcomes);
  log(`\nEstimated tokens: ~${tokens.input} in, ~${tokens.output} out (from text lengths)`);
  const rows = args.sweep ? sweep(outcomes) : undefined;
  if (rows) printSweep(rows);
  const date = new Date().toISOString().slice(0, 10);
  const out = join(here, "results", `${provider}-${date}${args.sweep ? "-sweep" : ""}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify({ provider, date, seconds, tokens, summary: summary(outcomes), sweep: rows, outcomes }, null, 2)}\n`);
  log(`\nsaved ${out}`);
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
