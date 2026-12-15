import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // CSV uploads (sales data, bulk import) can be up to 10 MB; the default server action limit is 1 MB.
  experimental: { serverActions: { bodySizeLimit: "11mb" } },
  partialPrefetching: true,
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
