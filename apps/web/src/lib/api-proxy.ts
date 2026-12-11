// SPDX-License-Identifier: AGPL-3.0-or-later
// Same-origin proxy to the OpenSwar API so the browser can use session cookies without
// CORS. The target is read at request time, so one built image works anywhere.
import type { NextRequest } from "next/server";
import { Agent, fetch as undiciFetch } from "undici";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "host",
  "content-length",
  // curl and tus clients send "Expect: 100-continue" with large bodies; fetch rejects it.
  "expect",
]);

// Long transcriptions can run well past fetch's default five-minute wait for response
// headers; the API enforces its own deadlines, so the proxy waits as long as it does.
const agent = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

function apiBase(): string {
  return (process.env.SWAR_API_URL ?? "http://localhost:8080").replace(/\/$/, "");
}

export async function proxy(request: NextRequest): Promise<Response> {
  const incoming = new URL(request.url);
  const target = `${apiBase()}${incoming.pathname}${incoming.search}`;
  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase())) headers.set(key, value);
  });
  headers.set("x-forwarded-host", incoming.host);
  headers.set("x-forwarded-proto", incoming.protocol.replace(":", ""));

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  let upstream: Awaited<ReturnType<typeof undiciFetch>>;
  try {
    upstream = await undiciFetch(target, {
      method: request.method,
      headers: Object.fromEntries(headers),
      redirect: "manual",
      dispatcher: agent,
      ...(hasBody ? { body: request.body, duplex: "half" } : {}),
    } as unknown as Parameters<typeof undiciFetch>[1]);
  } catch {
    return Response.json(
      {
        type: "about:blank",
        title: "Bad Gateway",
        status: 502,
        detail: "The OpenSwar API is unreachable.",
      },
      { status: 502, headers: { "content-type": "application/problem+json" } },
    );
  }
  const out = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase()) && key.toLowerCase() !== "set-cookie")
      out.set(key, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) out.append("set-cookie", cookie);
  return new Response(upstream.body as ReadableStream | null, {
    status: upstream.status,
    headers: out,
  });
}
