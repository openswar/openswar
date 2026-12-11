// SPDX-License-Identifier: AGPL-3.0-or-later
// Webhook signatures in the Standard Webhooks format (https://www.standardwebhooks.com):
// headers `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,<base64 HMAC-SHA256>`
// over `${id}.${timestamp}.${body}`, keyed with the base64 part of a `whsec_` secret.
// Signing secrets are stored encrypted (AES-256-GCM, key derived from the auth secret).
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export const SECRET_PREFIX = "whsec_";
/** Receivers should reject messages older (or newer) than this. */
export const TOLERANCE_S = 5 * 60;

export const generateSecret = () => SECRET_PREFIX + randomBytes(24).toString("base64");

const keyOf = (secret: string) =>
  Buffer.from(
    secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret,
    "base64",
  );

export function sign(secret: string, id: string, timestamp: number, body: string): string {
  const mac = createHmac("sha256", keyOf(secret))
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return `v1,${mac}`;
}

/** Checks a `webhook-signature` header (space-separated, possibly several during rotation). */
export function verify(
  secret: string,
  headers: { id: string; timestamp: string; signature: string },
  body: string,
  now = Date.now(),
): boolean {
  const ts = Number(headers.timestamp);
  if (!Number.isInteger(ts) || Math.abs(now / 1000 - ts) > TOLERANCE_S) return false;
  const expected = Buffer.from(sign(secret, headers.id, ts, body).slice(3));
  return headers.signature.split(" ").some((part) => {
    const [version, mac] = part.split(",");
    if (version !== "v1" || !mac) return false;
    const got = Buffer.from(mac);
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

/** Encrypts signing secrets at rest. */
export class SecretBox {
  private readonly key: Buffer;

  constructor(authSecret: string) {
    this.key = Buffer.from(hkdfSync("sha256", authSecret, "swar", "webhook-signing-secret", 32));
  }

  seal(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
  }

  open(sealed: string): string {
    const [iv, tag, data] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
    if (!iv || !tag || !data) throw new Error("malformed sealed secret");
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  }
}
