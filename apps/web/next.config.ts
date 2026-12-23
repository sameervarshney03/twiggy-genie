import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@twiggy/shared"],
  // ESLint runs from the workspace root via `pnpm lint` using flat config.
  eslint: {
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
