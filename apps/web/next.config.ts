import type { NextConfig } from "next";

function apiOrigin(): string | undefined {
  const value = process.env.DOCULENS_API_ORIGIN?.trim();
  if (!value) return undefined;
  return value.replace(/\/$/, "");
}

const origin = apiOrigin();

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  async rewrites() {
    if (!origin) return [];
    return [{ source: "/api/:path*", destination: `${origin}/api/:path*` }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
