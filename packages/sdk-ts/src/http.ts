// SPDX-License-Identifier: Apache-2.0
import { SwarError } from "./errors.js";

export interface ClientOptions {
  /** API key (`swar_sk_…`). Defaults to the SWAR_API_KEY environment variable in Node. */
  apiKey?: string;
  /**
   * Single-use token (`swar_st_…`) for one realtime session, for browsers that must not hold
   * an API key. Mint it on your server with `swar.singleUseToken(…)`.
   */
  token?: string;
  /** Base URL of the server, without `/v1`. Defaults to SWAR_BASE_URL or http://localhost:8080. */
  baseUrl?: string;
  /**
   * Base URL for realtime transcription WebSockets, if served separately (the Rust gateway).
   * Defaults to `baseUrl`, which works behind a reverse proxy that routes both.
   */
  realtimeUrl?: string;
  /** Request timeout in milliseconds (default 120 000). Streaming bodies are not limited. */
  timeoutMs?: number;
  /** Extra headers sent with every request. */
  headers?: Record<string, string>;
  /** Custom fetch, for tests or proxies. */
  fetch?: typeof fetch;
  /** Custom WebSocket constructor (default: the global WebSocket). */
  WebSocket?: WebSocketConstructor;
}

export type WebSocketConstructor = new (url: string) => WebSocketLike;

/** The subset of the WHATWG WebSocket the SDK uses. */
export interface WebSocketLike {
  readonly readyState: number;
  binaryType: string;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (event: never) => void,
  ): void;
}

type QueryValue = string | number | boolean | undefined | null;

export interface RequestOptions {
  query?: Record<string, QueryValue> | undefined;
  json?: unknown;
  body?: BodyInit;
  headers?: Record<string, string>;
  signal?: AbortSignal | undefined;
  /** Disable the timeout (streaming responses). */
  stream?: boolean;
}

/** Environment variable in Node, Deno and Bun; undefined in browsers. */
const env = (name: string): string | undefined =>
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];

export class Transport {
  readonly baseUrl: string;
  readonly realtimeUrl: string;
  readonly apiKey: string | undefined;
  readonly token: string | undefined;
  private readonly timeoutMs: number;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  readonly WebSocket: WebSocketConstructor | undefined;

  constructor(opts: ClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? env("SWAR_BASE_URL") ?? "http://localhost:8080").replace(
      /\/+$/,
      "",
    );
    this.realtimeUrl = (opts.realtimeUrl ?? env("SWAR_REALTIME_URL") ?? this.baseUrl).replace(
      /\/+$/,
      "",
    );
    this.token = opts.token;
    this.apiKey = opts.apiKey ?? (opts.token ? undefined : env("SWAR_API_KEY"));
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.headers = opts.headers ?? {};
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.WebSocket =
      opts.WebSocket ?? (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket;
  }

  url(path: string, query?: Record<string, QueryValue>): string {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  /** WebSocket URL for `path` on `base`, with the key in the query (browsers cannot set headers). */
  wsUrl(base: string, path: string): string {
    const url = new URL(`${base}${path}`);
    url.protocol =
      url.protocol === "https:" ? "wss:" : url.protocol === "http:" ? "ws:" : url.protocol;
    if (this.token) url.searchParams.set("token", this.token);
    else if (this.apiKey) url.searchParams.set("api_key", this.apiKey);
    return url.toString();
  }

  async request(method: string, path: string, opts: RequestOptions = {}): Promise<Response> {
    const headers: Record<string, string> = { ...this.headers, ...opts.headers };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    let body = opts.body;
    if (opts.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.json);
    }
    const signals = [
      opts.signal,
      opts.stream ? undefined : AbortSignal.timeout(this.timeoutMs),
    ].filter((s): s is AbortSignal => s !== undefined);
    let res: Response;
    try {
      res = await this.fetchImpl(this.url(path, opts.query), {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
      });
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === "TimeoutError";
      throw new SwarError(
        0,
        timedOut ? "Request timed out" : "Network error",
        String(error),
        undefined,
        undefined,
        {
          cause: error,
        },
      );
    }
    if (!res.ok) throw await SwarError.fromResponse(res);
    return res;
  }

  async json<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.request(method, path, opts);
    return (await res.json()) as T;
  }
}
