/**
 * Manual smoke test: one real, tiny streamed reply through the app's own provider code.
 * Run with keys in the root .env: `pnpm --filter @app/api smoke:chat`. Prints the model,
 * time to first token, total time and the reply; never prints config or keys.
 */
import { loadConfig } from "../src/config";
import { createProviders } from "../src/providers";

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const { chat } = createProviders(config);
  const started = performance.now();
  let firstAt: number | undefined;
  let chunks = 0;
  let reply = "";
  for await (const text of chat.streamAnswer({
    system: "Reply in one short sentence.",
    messages: [{ role: "user", content: "Say hello and name one prime number." }],
    maxTokens: 2000,
  })) {
    firstAt ??= performance.now();
    chunks += 1;
    reply += text;
  }
  const done = performance.now();
  console.log(
    JSON.stringify({
      provider: chat.name,
      model: chat.model,
      firstTokenMs: firstAt === undefined ? null : Math.round(firstAt - started),
      totalMs: Math.round(done - started),
      deltas: chunks,
      reply,
    }),
  );
}

main().catch((err: unknown) => {
  const e = err as { name?: string; code?: string; message?: string };
  console.error(JSON.stringify({ error: e.name, code: e.code, message: e.message }));
  process.exit(1);
});
