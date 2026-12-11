// SPDX-License-Identifier: AGPL-3.0-or-later
// Resumable uploads over the tus 1.0 protocol (https://tus.io), so any tus client (tus-js-client,
// Uppy, tus-py-client) can send multi-GB recordings in pieces and pick up where a dropped
// connection left off. A finished upload is used by id: `upload_id` on transcriptions.

import type { Readable } from "node:stream";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Principal } from "../auth/principal.js";
import {
  encodeMetadata,
  parseMetadata,
  type Upload,
  UploadError,
  type UploadStore,
} from "../uploads/store.js";

const TUS_VERSION = "1.0.0";
const OCTETS = "application/offset+octet-stream";

/** Who an upload belongs to: the user or key that created it. */
/**
 * Who may see an upload or transcription job. A person's are tied to the workspace they
 * made them in, so leaving it (or being removed) also takes away access to them; API keys
 * already belong to one workspace.
 */
export function uploadOwner(p: Principal): string {
  if (p.kind === "user") return `user:${p.userId}:${p.workspaceId ?? "-"}`;
  if (p.kind === "api_key") return `key:${p.keyId}`;
  return "local";
}

const Status = z.object({
  id: z.string(),
  size: z.number().int().describe("Declared total size in bytes"),
  offset: z.number().int().describe("Bytes received so far"),
  complete: z.boolean(),
  filename: z.string().nullable(),
  content_type: z.string().nullable(),
  created_at: z.string(),
  expires_at: z.string(),
});

const statusOf = (u: Upload): z.infer<typeof Status> => ({
  id: u.id,
  size: u.length,
  offset: u.offset,
  complete: u.offset >= u.length,
  filename: u.metadata.filename ?? null,
  content_type: u.metadata.filetype ?? null,
  created_at: u.createdAt,
  expires_at: u.expiresAt,
});

export const uploadRoutes =
  (store: UploadStore): FastifyPluginAsyncZod =>
  async (app) => {
    // PATCH bodies are streamed to disk, never parsed or buffered (and not bound by bodyLimit).
    app.addContentTypeParser(OCTETS, (_request, payload, done) => done(null, payload));

    const tus = (reply: FastifyReply) =>
      reply.header("tus-resumable", TUS_VERSION).header("cache-control", "no-store");

    const fail = (reply: FastifyReply, error: unknown) => {
      if (!(error instanceof UploadError)) throw error;
      return tus(reply).status(error.statusCode).type("application/problem+json").send({
        type: "about:blank",
        title: error.message,
        status: error.statusCode,
        detail: error.message,
      });
    };

    /** tus requires its version header on every request but OPTIONS. */
    const versioned = (request: FastifyRequest, reply: FastifyReply) => {
      const version = request.headers["tus-resumable"];
      if (version !== TUS_VERSION) {
        tus(reply).header("tus-version", TUS_VERSION);
        throw new UploadError(412, `Send Tus-Resumable: ${TUS_VERSION}.`);
      }
    };

    const expires = (u: Upload) => new Date(u.expiresAt).toUTCString();
    const tags = ["uploads"];
    const scope = { scope: "audio" as const };

    app.options(
      "/v1/uploads",
      { config: scope, schema: { tags, summary: "tus capabilities", hide: true } },
      async (_request, reply) =>
        tus(reply)
          .status(204)
          .header("tus-version", TUS_VERSION)
          .header("tus-extension", "creation,termination,expiration")
          .header("tus-max-size", String(store.maxBytes))
          .send(),
    );

    app.post(
      "/v1/uploads",
      {
        config: scope,
        schema: {
          tags,
          summary: "Start a resumable upload (tus)",
          description:
            "tus 1.0 creation: send `Tus-Resumable: 1.0.0`, `Upload-Length` (bytes) and optionally " +
            "`Upload-Metadata` (`filename`, `filetype`). The upload's URL is in `Location`; send " +
            "the bytes to it with PATCH. Any tus client does this for you. Unfinished uploads " +
            "expire after `SWAR_UPLOAD_TTL_HOURS` without activity.",
          headers: z.object({
            "upload-length": z.string().optional(),
            "upload-metadata": z.string().optional(),
            "tus-resumable": z.string().optional(),
          }),
        },
      },
      async (request, reply) => {
        try {
          versioned(request, reply);
          if (request.headers["upload-defer-length"]) {
            throw new UploadError(400, "Upload-Defer-Length is not supported; send Upload-Length.");
          }
          const raw = request.headers["upload-length"];
          if (raw === undefined || !/^\d+$/.test(String(raw))) {
            throw new UploadError(400, "Upload-Length is required.");
          }
          const upload = await store.create(
            uploadOwner(request.principal),
            Number(raw),
            parseMetadata(request.headers["upload-metadata"] as string | undefined),
          );
          return tus(reply)
            .status(201)
            .header("location", `/v1/uploads/${upload.id}`)
            .header("upload-expires", expires(upload))
            .header("upload-offset", "0")
            .send();
        } catch (error) {
          return fail(reply, error);
        }
      },
    );

    const Params = z.object({ id: z.string() });

    app.head(
      "/v1/uploads/:id",
      {
        config: scope,
        schema: { tags, summary: "Where a resumable upload is up to", params: Params, hide: true },
      },
      async (request, reply) => {
        try {
          versioned(request, reply);
          const u = await store.get(request.params.id, uploadOwner(request.principal));
          tus(reply)
            .header("upload-offset", String(u.offset))
            .header("upload-length", String(u.length))
            .header("upload-expires", expires(u));
          if (Object.keys(u.metadata).length)
            reply.header("upload-metadata", encodeMetadata(u.metadata));
          return reply.status(200).send();
        } catch (error) {
          // HEAD responses carry no body.
          if (error instanceof UploadError) return tus(reply).status(error.statusCode).send();
          throw error;
        }
      },
    );

    app.patch(
      "/v1/uploads/:id",
      {
        config: scope,
        schema: {
          tags,
          summary: "Send the next piece of a resumable upload (tus)",
          description:
            "`Content-Type: application/offset+octet-stream`, `Upload-Offset` = bytes already " +
            "received (from HEAD). Responds 204 with the new `Upload-Offset`.",
          params: Params,
        },
      },
      async (request, reply) => {
        try {
          versioned(request, reply);
          if (!String(request.headers["content-type"] ?? "").startsWith(OCTETS)) {
            throw new UploadError(415, `Content-Type must be ${OCTETS}.`);
          }
          const offset = request.headers["upload-offset"];
          if (offset === undefined || !/^\d+$/.test(String(offset))) {
            throw new UploadError(400, "Upload-Offset is required.");
          }
          const u = await store.append(
            request.params.id,
            uploadOwner(request.principal),
            Number(offset),
            request.body as Readable,
          );
          return tus(reply)
            .status(204)
            .header("upload-offset", String(u.offset))
            .header("upload-expires", expires(u))
            .send();
        } catch (error) {
          return fail(reply, error);
        }
      },
    );

    app.delete(
      "/v1/uploads/:id",
      {
        config: scope,
        schema: { tags, summary: "Delete a resumable upload", params: Params },
      },
      async (request, reply) => {
        try {
          // Plain clients may delete without the tus header.
          await store.get(request.params.id, uploadOwner(request.principal));
          await store.remove(request.params.id);
          return tus(reply).status(204).send();
        } catch (error) {
          return fail(reply, error);
        }
      },
    );

    app.get(
      "/v1/uploads/:id",
      {
        config: scope,
        schema: {
          tags,
          summary: "Status of a resumable upload",
          params: Params,
          response: { 200: Status },
        },
      },
      async (request, reply) => {
        try {
          return statusOf(await store.get(request.params.id, uploadOwner(request.principal)));
        } catch (error) {
          return fail(reply, error);
        }
      },
    );
  };
