import type { NextConfig } from "next";

const config: NextConfig = {
  // Our shared packages are TypeScript source; Next compiles them.
  transpilePackages: ["@dp/core", "@dp/baseball", "@dp/odds", "@dp/providers", "@dp/worker"],
  serverExternalPackages: ["pg"],
  poweredByHeader: false,
};
export default config;
