// SPDX-License-Identifier: AGPL-3.0-or-later
// Small helpers for the Better Auth endpoints under /api/auth.

async function parse(res: Response) {
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message ?? json.detail ?? res.statusText);
  return json;
}

export async function authGet(path: string) {
  return parse(await fetch(`/api/auth/${path}`));
}

export async function authPost(path: string, body: unknown = {}) {
  return parse(
    await fetch(`/api/auth/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

/** True when a WebAuthn prompt was dismissed or timed out, which is not worth an error message. */
export function cancelled(error: unknown): boolean {
  return (
    error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError")
  );
}
