// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

const Health = z.object({ status: z.literal("ok"), version: z.string() });

export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    "/healthz",
    {
      config: { public: true },
      schema: {
        tags: ["system"],
        summary: "Liveness probe",
        response: { 200: Health },
      },
    },
    async () => ({ status: "ok" as const, version: process.env.npm_package_version ?? "dev" }),
  );
};
