// SPDX-License-Identifier: AGPL-3.0-or-later
// Uploads arrive with a content type the client chose. Served back from the API's (and
// the web app's) origin, a type such as text/html or image/svg+xml would let one member
// run script in another's session, so only plain audio and video types are ever kept.

const MEDIA = /^(audio|video)\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

/** The declared type when it is a plain audio or video type, else octet-stream. */
export function safeMediaType(declared: string | null | undefined): string {
  const base = (declared ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return MEDIA.test(base) && !base.includes("xml") ? base : "application/octet-stream";
}
