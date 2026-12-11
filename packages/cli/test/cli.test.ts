// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Io, run, table } from "../src/cli.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "swar-cli-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface Captured {
  io: Io;
  stdout: () => string;
  stdoutBytes: () => Uint8Array;
  stderr: () => string;
}

function capture(
  opts: { stdin?: string; tty?: boolean; env?: Record<string, string> } = {},
): Captured {
  const out: Uint8Array[] = [];
  let err = "";
  const encoder = new TextEncoder();
  return {
    io: {
      stdout: {
        write: (c: string | Uint8Array) => out.push(typeof c === "string" ? encoder.encode(c) : c),
        isTTY: opts.tty ?? false,
      },
      stderr: { write: (c: string) => (err += c) },
      stdin: (async function* () {
        if (opts.stdin) yield encoder.encode(opts.stdin);
      })(),
      env: { SWAR_API_KEY: "swar_sk_cli", ...opts.env },
    },
    stdoutBytes: () => Buffer.concat(out),
    stdout: () => Buffer.concat(out).toString(),
    stderr: () => err,
  };
}

type Handler = (req: {
  url: URL;
  method: string;
  body: BodyInit | null | undefined;
  headers: Headers;
}) => Response;

function server(handler: Handler) {
  const requests: Parameters<Handler>[0][] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      body: init?.body,
      headers: new Headers(init?.headers),
    };
    requests.push(req);
    return handler(req);
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

describe("swar CLI", () => {
  it("prints help and version, and rejects unknown commands", async () => {
    const help = capture();
    expect(await run(["--help"], help.io)).toBe(0);
    expect(help.stdout()).toContain("Usage: swar <command>");
    const version = capture();
    expect(await run(["--version"], version.io)).toBe(0);
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    expect(version.stdout()).toBe(`${pkg.version}\n`);
    const bad = capture();
    expect(await run(["frobnicate"], bad.io, { fetch: server(() => json({})).fetch })).toBe(2);
    expect(bad.stderr()).toBe("swar: unknown command 'frobnicate'\n");
    const flag = capture();
    expect(await run(["speak", "--bogus"], flag.io)).toBe(2);
  });

  it("speaks to a file, sending the key from the environment", async () => {
    const s = server(
      () => new Response("ID3audio", { headers: { "x-swar-history-item-id": "h1" } }),
    );
    const c = capture();
    const target = join(dir, "hello.mp3");
    const code = await run(
      ["speak", "Hello", "world", "-v", "bf_emma", "-o", target, "--no-store"],
      c.io,
      {
        fetch: s.fetch,
      },
    );
    expect(code).toBe(0);
    expect(await readFile(target, "utf8")).toBe("ID3audio");
    expect(c.stderr()).toBe(`wrote ${target} (8 bytes), history h1\n`);
    const req = s.requests[0];
    expect(req?.headers.get("authorization")).toBe("Bearer swar_sk_cli");
    expect(JSON.parse(String(req?.body))).toEqual({
      model: "tts-1",
      voice: "bf_emma",
      input: "Hello world",
      response_format: "mp3",
      store: false,
    });
  });

  it("speaks stdin to stdout when piped", async () => {
    const s = server(() => new Response(new Uint8Array([0, 1, 2])));
    const c = capture({ stdin: "From a pipe\n" });
    expect(await run(["speak", "-", "-f", "wav"], c.io, { fetch: s.fetch })).toBe(0);
    expect([...c.stdoutBytes()]).toEqual([0, 1, 2]);
    expect(JSON.parse(String(s.requests[0]?.body)).input).toBe("From a pipe\n");
  });

  it("validates speak options", async () => {
    const c = capture();
    expect(await run(["speak", "hi", "-f", "aiff"], c.io)).toBe(2);
    expect(c.stderr()).toContain("--format must be one of");
    const speed = capture();
    expect(await run(["speak", "hi", "--speed", "9"], speed.io)).toBe(2);
  });

  it("transcribes a file to subtitles with keyterms", async () => {
    const audio = join(dir, "clip.wav");
    await writeFile(audio, "RIFFdata");
    const s = server(() => new Response("1\n00:00:00,000 --> 00:00:01,000\nHello\n"));
    const c = capture();
    expect(
      await run(
        ["transcribe", audio, "-f", "srt", "-k", "Swar", "-k", "Bharat", "-l", "en"],
        c.io,
        { fetch: s.fetch },
      ),
    ).toBe(0);
    expect(c.stdout()).toBe("1\n00:00:00,000 --> 00:00:01,000\nHello\n");
    const form = s.requests[0]?.body as FormData;
    expect(form.get("response_format")).toBe("srt");
    expect(form.getAll("keyterms[]")).toEqual(["Swar", "Bharat"]);
    expect((form.get("file") as File).name).toBe("clip.wav");
  });

  it("lists voices as a table or JSON", async () => {
    const body = {
      voices: [
        {
          voice_id: "af_heart",
          engine_id: "kokoro-82m",
          name: "Heart",
          language: "en-US",
          gender: "female",
          category: "premade",
        },
        {
          voice_id: "hm_omega",
          engine_id: "kokoro-82m",
          name: "Omega",
          language: "hi",
          gender: "male",
          category: "premade",
        },
      ],
    };
    const s = server(() => json(body));
    const c = capture();
    expect(await run(["voices", "--language", "hi"], c.io, { fetch: s.fetch })).toBe(0);
    expect(s.requests[0]?.url.search).toBe("?language=hi");
    expect(c.stdout()).toBe(
      "VOICE     NAME   LANGUAGE  GENDER  ENGINE\naf_heart  Heart  en-US     female  kokoro-82m\nhm_omega  Omega  hi        male    kokoro-82m\n",
    );
    const j = capture();
    await run(["voices", "--json"], j.io, { fetch: s.fetch });
    expect(JSON.parse(j.stdout())).toEqual(body);
  });

  it("summarizes usage by kind", async () => {
    const s = server(() =>
      json({
        from: "x",
        to: "y",
        granularity: "day",
        data: [
          {
            period: "2026-12-01T00:00:00.000Z",
            kind: "tts",
            requests: 2,
            errors: 1,
            characters: 40,
            audio_seconds: 6,
          },
          {
            period: "2026-12-02T00:00:00.000Z",
            kind: "tts",
            requests: 1,
            errors: 0,
            characters: 10,
            audio_seconds: 3,
          },
          {
            period: "2026-12-02T00:00:00.000Z",
            kind: "stt",
            requests: 1,
            errors: 0,
            characters: 0,
            audio_seconds: 120,
          },
        ],
        totals: { requests: 4, errors: 1, characters: 50, audio_seconds: 129 },
      }),
    );
    const c = capture();
    expect(await run(["usage", "--days", "7"], c.io, { fetch: s.fetch })).toBe(0);
    expect(c.stdout()).toBe(
      "Last 7 days: 4 requests (1 failed), 50 characters, 2.1 min of audio\nKIND  REQUESTS  CHARS  AUDIO_MIN\ntts   3         50     0.1\nstt   1         0      2.0\n",
    );
  });

  it("explains authentication and connection failures", async () => {
    const s = server(() =>
      json({ title: "Unauthorized", status: 401, detail: "missing API key" }, 401),
    );
    const c = capture({ env: {} });
    expect(await run(["whoami"], c.io, { fetch: s.fetch })).toBe(1);
    expect(c.stderr()).toBe("swar: Unauthorized: missing API key (set SWAR_API_KEY)\n");
    const down = capture();
    const refused = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(
      await run(["models", "--base-url", "http://127.0.0.1:9"], down.io, { fetch: refused }),
    ).toBe(1);
    expect(down.stderr()).toContain("is the server at http://127.0.0.1:9 running?");
  });

  it("formats tables", () => {
    expect(
      table([
        ["A", "BB"],
        ["ccc", "d"],
      ]),
    ).toBe("A    BB\nccc  d\n");
    expect(table([])).toBe("");
  });
});
