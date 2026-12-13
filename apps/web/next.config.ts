import type { NextConfig } from "next";

// Production is a static export served by Express on the same origin as the API
// (docs/deployment.md). In development, `next dev` proxies /api to the API server.
const isDev = process.env.NODE_ENV === "development";
const apiOrigin = process.env.DEV_API_ORIGIN ?? "http://localhost:8080";

const config: NextConfig = {
  reactStrictMode: true,
  trailingSlash: true,
  transpilePackages: ["@app/shared"],
  images: { unoptimized: true },
  ...(isDev
    ? { rewrites: () => Promise.resolve([{ source: "/api/:path*", destination: `${apiOrigin}/api/:path*` }]) }
    : { output: "export" }),
};

export default config;
