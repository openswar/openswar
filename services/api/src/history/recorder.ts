// SPDX-License-Identifier: AGPL-3.0-or-later
// Saves generated audio to history while it streams to the caller.
import type { FastifyBaseLogger } from "fastify";
import type { Principal } from "../auth/principal.js";
import type { Db } from "../db/client.js";
import { generation } from "../db/schema.js";
import type { PolicyStore } from "../policy/store.js";
import type { PrivacyStore } from "../privacy/store.js";
import type { BlobStore } from "../storage/blob-store.js";

/** Outputs larger than this stream normally but are not kept. */
export const MAX_HISTORY_BYTES = 64 * 1024 * 1024;

const EXTENSIONS: Record<string, string> = { opus: "ogg", pcm: "pcm", ulaw: "ulaw" };
export const extensionFor = (format: string) => EXTENSIONS[format] ?? format;

export interface GenerationInput {
  kind: "tts" | "stt";
  model: string;
  engineId: string | null;
  voiceId: string | null;
  text: string;
  settings: Record<string, unknown>;
  format: string;
  mimeType: string;
  sampleRate: number | null;
}

/** A history item that was just saved, for webhooks. */
export interface SavedGeneration {
  id: string;
  workspaceId: string;
  apiKeyId: string | null;
  createdBy: string | null;
  input: GenerationInput;
  sizeBytes: number;
  result?: Record<string, unknown>;
}

export class HistoryRecorder {
  constructor(
    private readonly db: Db,
    private readonly store: BlobStore,
    private readonly onSaved?: (item: SavedGeneration) => void,
    private readonly privacy?: PrivacyStore,
    private readonly policy?: PolicyStore,
  ) {}

  /** False when the workspace keeps no history (zero retention). */
  private async keeps(workspaceId: string): Promise<boolean> {
    if ((await this.privacy?.retentionDays(workspaceId)) === 0) return false;
    return (await this.policy?.get(workspaceId))?.cloud_history !== false;
  }

  /** Who the item belongs to, or null when the caller has no workspace (local/static). */
  static owner(p: Principal) {
    if (p.kind === "user" && p.workspaceId) {
      return { workspaceId: p.workspaceId, createdBy: p.userId, apiKeyId: null };
    }
    if (p.kind === "api_key")
      return { workspaceId: p.workspaceId, createdBy: null, apiKeyId: p.keyId };
    return null;
  }

  /**
   * Passes `chunks` through unchanged and, once the stream completes, stores the audio and
   * its metadata. Storage failures are logged, never surfaced: the caller already has the audio.
   */
  async *tee(
    id: string,
    owner: NonNullable<ReturnType<typeof HistoryRecorder.owner>>,
    input: GenerationInput,
    chunks: AsyncIterable<Buffer>,
    log: FastifyBaseLogger,
  ): AsyncGenerator<Buffer> {
    const parts: Buffer[] = [];
    let size = 0;
    if (!(await this.keeps(owner.workspaceId))) {
      yield* chunks;
      return;
    }
    for await (const chunk of chunks) {
      if (size <= MAX_HISTORY_BYTES) parts.push(chunk);
      size += chunk.length;
      yield chunk;
    }
    if (size > MAX_HISTORY_BYTES) {
      log.warn({ id, size }, "generation too large for history; not saved");
      return;
    }
    const storageKey = `workspaces/${owner.workspaceId}/generations/${id}.${extensionFor(input.format)}`;
    try {
      await this.store.put(storageKey, Buffer.concat(parts, size), input.mimeType);
      await this.db.insert(generation).values({
        id,
        ...owner,
        ...input,
        sizeBytes: size,
        storageKey,
      });
      this.onSaved?.({ id, ...owner, input, sizeBytes: size });
    } catch (error) {
      log.error({ err: error, id }, "could not save generation to history");
      await this.store.delete(storageKey).catch(() => {});
    }
  }

  /**
   * Saves a transcription: the uploaded media (so the editor can play it again) and the
   * verbose transcript. Failures are logged; the caller already has the transcript.
   * Returns whether it was kept.
   */
  async saveTranscript(
    id: string,
    owner: NonNullable<ReturnType<typeof HistoryRecorder.owner>>,
    input: GenerationInput,
    media: Buffer,
    result: Record<string, unknown>,
    log: FastifyBaseLogger,
  ): Promise<boolean> {
    if (!(await this.keeps(owner.workspaceId))) return false;
    const storageKey = `workspaces/${owner.workspaceId}/transcripts/${id}.${extensionFor(input.format)}`;
    try {
      await this.store.put(storageKey, media, input.mimeType);
      await this.db.insert(generation).values({
        id,
        ...owner,
        ...input,
        sizeBytes: media.length,
        storageKey,
        result,
      });
      this.onSaved?.({ id, ...owner, input, sizeBytes: media.length, result });
      return true;
    } catch (error) {
      log.error({ err: error, id }, "could not save transcript to history");
      await this.store.delete(storageKey).catch(() => {});
      return false;
    }
  }
}
