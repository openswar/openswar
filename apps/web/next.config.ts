// SPDX-License-Identifier: AGPL-3.0-or-later
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const config: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@swar/ui", "@swar/i18n"],
  // Trace workspace packages from the monorepo root for standalone output.
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname,
};

export default withNextIntl(config);
