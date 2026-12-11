// SPDX-License-Identifier: Apache-2.0
export { SpeechResponse, Swar } from "./client.js";
export { SwarError } from "./errors.js";
export type { paths } from "./generated/openapi.js";
export type { ClientOptions, WebSocketConstructor, WebSocketLike } from "./http.js";
export {
  base64ToBytes,
  type RealtimeError,
  type SpeechServerEvent,
  type SpeechSessionOptions,
  SpeechStream,
  type TranscriptionServerEvent,
  type TranscriptionSessionOptions,
  TranscriptionStream,
} from "./realtime.js";
export type * from "./types.js";
export {
  type VerifyWebhookOptions,
  verifyWebhook,
  WEBHOOK_TOLERANCE_SECONDS,
  type WebhookEvent,
  WebhookVerificationError,
} from "./webhooks.js";
