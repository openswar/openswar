// SPDX-License-Identifier: AGPL-3.0-or-later
import "server-only";
import { cookies } from "next/headers";

export type SessionState =
  | { kind: "signed-in"; workspace: { id: string; name: string; role: string | null } }
  | { kind: "local" } // API runs without accounts (single-user mode)
  | { kind: "signed-out" }
  | { kind: "unreachable" };

/** Ask the API who the current visitor is, forwarding their session cookie. */
export async function getSession(): Promise<SessionState> {
  const base = (process.env.SWAR_API_URL ?? "http://localhost:8080").replace(/\/$/, "");
  const cookie = (await cookies()).toString();
  try {
    const res = await fetch(`${base}/v1/workspace`, {
      headers: cookie ? { cookie } : {},
      cache: "no-store",
    });
    if (res.ok) return { kind: "signed-in", workspace: await res.json() };
    if (res.status === 404) return { kind: "local" };
    return { kind: "signed-out" };
  } catch {
    return { kind: "unreachable" };
  }
}
