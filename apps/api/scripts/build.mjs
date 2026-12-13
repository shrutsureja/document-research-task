// Bundles the API into dist/index.js. Workspace packages (@app/shared, TypeScript source)
// are bundled in; every npm dependency stays external and is installed in the image.
import { cp, readFile, rm } from "node:fs/promises";
import { build } from "esbuild";

const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const external = Object.keys(pkg.dependencies).filter((d) => !d.startsWith("@app/"));

await rm("dist", { recursive: true, force: true });
await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  external: external.flatMap((d) => [d, `${d}/*`]),
});
await cp("src/db/migrations", "dist/db/migrations", { recursive: true });
console.log("built dist/index.js");
