// SPDX-License-Identifier: AGPL-3.0-or-later
// Pronunciation dictionaries: alias and IPA rules applied to speech input, with PLS import/export.
import { and, asc, eq } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { pronunciationDictionary } from "../db/schema.js";
import { applyPronunciation, parsePls, toPls } from "../lib/pronunciation.js";
import {
  MAX_DICTIONARIES_PER_REQUEST,
  type PronunciationStore,
} from "../lib/pronunciation-store.js";
import { currentWorkspace, HttpError } from "../lib/workspace-access.js";

const MAX_RULES = 5000;

const Rule = z
  .object({
    grapheme: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe("Text to match (whole words when it starts/ends with a letter)"),
    alias: z.string().max(500).optional().describe("Say this instead"),
    phoneme: z.string().trim().min(1).max(500).optional().describe("IPA pronunciation"),
    case_sensitive: z.boolean().optional().describe("Match letter case exactly (default false)"),
  })
  .refine((r) => r.alias !== undefined || r.phoneme !== undefined, {
    message: "A rule needs an alias, a phoneme, or both.",
  });

const Summary = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  language: z.string().nullable(),
  version: z.number().int(),
  rule_count: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
const Dictionary = Summary.extend({ rules: z.array(Rule) });

const Create = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500).optional(),
  language: z.string().max(35).optional().describe("BCP-47 tag"),
  rules: z.array(Rule).max(MAX_RULES).default([]),
});
const Import = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500).optional(),
  pls: z.string().min(1).max(2_000_000).describe("A W3C PLS 1.0 lexicon (IPA phonemes or aliases)"),
});
const Update = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(500).nullable().optional(),
  language: z.string().max(35).nullable().optional(),
  rules: z
    .array(Rule)
    .max(MAX_RULES)
    .optional()
    .describe("Replaces all rules and bumps the version"),
});
const Preview = z.object({
  text: z.string().min(1).max(10_000),
  pronunciation_dictionaries: z.array(z.string()).min(1).max(MAX_DICTIONARIES_PER_REQUEST),
});
const IdParams = z.object({ id: z.string().min(1).max(64) });

type Row = typeof pronunciationDictionary.$inferSelect;

const summary = (r: Row) => ({
  id: r.id,
  name: r.name,
  description: r.description,
  language: r.language,
  version: r.version,
  rule_count: r.rules.length,
  created_at: r.createdAt.toISOString(),
  updated_at: r.updatedAt.toISOString(),
});
const full = (r: Row) => ({ ...summary(r), rules: r.rules });

const config = { scope: "pronunciation" as const };
const security = [{ apiKey: [] }];
const tags = ["pronunciation"];

export const pronunciationRoutes =
  (db: Db, store: PronunciationStore): FastifyPluginAsyncZod =>
  async (app) => {
    async function find(workspaceId: string, id: string): Promise<Row> {
      const [row] = await db
        .select()
        .from(pronunciationDictionary)
        .where(
          and(
            eq(pronunciationDictionary.workspaceId, workspaceId),
            eq(pronunciationDictionary.id, id),
          ),
        )
        .limit(1);
      if (!row) throw new HttpError(404, "Pronunciation dictionary not found.");
      return row;
    }

    const creatorOf = (request: FastifyRequest) =>
      request.principal.kind === "user" ? request.principal.userId : null;

    app.get(
      "/v1/pronunciation-dictionaries",
      {
        config,
        schema: {
          tags,
          security,
          summary: "List the workspace's pronunciation dictionaries",
          response: { 200: z.object({ data: z.array(Summary) }) },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const rows = await db
          .select()
          .from(pronunciationDictionary)
          .where(eq(pronunciationDictionary.workspaceId, ws.id))
          .orderBy(asc(pronunciationDictionary.name), asc(pronunciationDictionary.id));
        return { data: rows.map(summary) };
      },
    );

    app.post(
      "/v1/pronunciation-dictionaries",
      {
        config,
        schema: {
          tags,
          security,
          summary: "Create a dictionary from rules",
          body: Create,
          response: { 201: Dictionary },
        },
      },
      async (request, reply) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const b = request.body;
        const [row] = await db
          .insert(pronunciationDictionary)
          .values({
            id: crypto.randomUUID(),
            workspaceId: ws.id,
            name: b.name,
            description: b.description ?? null,
            language: b.language ?? null,
            rules: b.rules,
            createdBy: creatorOf(request),
          })
          .returning();
        const created = row as Row;
        await request.audit("pronunciation_dictionary.created", {
          workspaceId: ws.id,
          target: { type: "pronunciation_dictionary", id: created.id },
          metadata: { name: created.name, rules: created.rules.length },
        });
        return reply.status(201).send(full(created));
      },
    );

    app.post(
      "/v1/pronunciation-dictionaries/import",
      {
        config,
        schema: {
          tags,
          security,
          summary: "Create a dictionary from a PLS lexicon",
          description:
            "Each grapheme of a lexeme becomes a rule. Phonemes must be IPA; lexemes whose phonemes use another alphabet are kept only if they also have an alias.",
          body: Import,
          response: { 201: Dictionary.extend({ skipped: z.number().int() }) },
        },
      },
      async (request, reply) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const parsed = parsePls(request.body.pls, MAX_RULES);
        const rules = z.array(Rule).safeParse(parsed.rules);
        if (!rules.success)
          throw new HttpError(400, `Invalid lexeme: ${rules.error.issues[0]?.message}`);
        const [row] = await db
          .insert(pronunciationDictionary)
          .values({
            id: crypto.randomUUID(),
            workspaceId: ws.id,
            name: request.body.name,
            description: request.body.description ?? null,
            language: parsed.language,
            rules: rules.data,
            createdBy: creatorOf(request),
          })
          .returning();
        const created = row as Row;
        await request.audit("pronunciation_dictionary.imported", {
          workspaceId: ws.id,
          target: { type: "pronunciation_dictionary", id: created.id },
          metadata: { name: created.name, rules: created.rules.length, skipped: parsed.skipped },
        });
        return reply.status(201).send({ ...full(created), skipped: parsed.skipped });
      },
    );

    app.post(
      "/v1/pronunciation-dictionaries/preview",
      {
        config,
        schema: {
          tags,
          security,
          summary: "Show how dictionaries change a text",
          body: Preview,
          response: {
            200: z.object({
              text: z.string().describe("The text with aliases applied"),
              segments: z.array(z.object({ text: z.string(), phonemes: z.string() })).nullable(),
              matches: z.number().int(),
            }),
          },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const rules = await store.rulesFor(ws.id, request.body.pronunciation_dictionaries);
        return applyPronunciation(request.body.text, rules);
      },
    );

    app.get(
      "/v1/pronunciation-dictionaries/:id",
      {
        config,
        schema: {
          tags,
          security,
          summary: "Get a dictionary with its rules",
          params: IdParams,
          response: { 200: Dictionary },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        return full(await find(ws.id, request.params.id));
      },
    );

    app.get(
      "/v1/pronunciation-dictionaries/:id/pls",
      {
        config,
        schema: { tags, security, summary: "Export a dictionary as PLS", params: IdParams },
      },
      async (request, reply) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const row = await find(ws.id, request.params.id);
        const filename = `${row.name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "dictionary"}.pls`;
        return reply
          .type("application/pls+xml; charset=utf-8")
          .header("content-disposition", `attachment; filename="${filename}"`)
          .send(toPls(row.rules, row.language));
      },
    );

    app.patch(
      "/v1/pronunciation-dictionaries/:id",
      {
        config,
        schema: {
          tags,
          security,
          summary: "Rename a dictionary or replace its rules",
          params: IdParams,
          body: Update,
          response: { 200: Dictionary },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const row = await find(ws.id, request.params.id);
        const b = request.body;
        const [updated] = await db
          .update(pronunciationDictionary)
          .set({
            ...(b.name !== undefined ? { name: b.name } : {}),
            ...(b.description !== undefined ? { description: b.description } : {}),
            ...(b.language !== undefined ? { language: b.language } : {}),
            ...(b.rules !== undefined ? { rules: b.rules, version: row.version + 1 } : {}),
            updatedAt: new Date(),
          })
          .where(eq(pronunciationDictionary.id, row.id))
          .returning();
        await request.audit("pronunciation_dictionary.updated", {
          workspaceId: ws.id,
          target: { type: "pronunciation_dictionary", id: row.id },
          metadata: { fields: Object.keys(b).sort() },
        });
        return full(updated as Row);
      },
    );

    app.delete(
      "/v1/pronunciation-dictionaries/:id",
      {
        config,
        schema: { tags, security, summary: "Delete a dictionary", params: IdParams },
      },
      async (request, reply) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const row = await find(ws.id, request.params.id);
        await db.delete(pronunciationDictionary).where(eq(pronunciationDictionary.id, row.id));
        await request.audit("pronunciation_dictionary.deleted", {
          workspaceId: ws.id,
          target: { type: "pronunciation_dictionary", id: row.id },
          metadata: { name: row.name },
        });
        return reply.status(204).send();
      },
    );
  };
