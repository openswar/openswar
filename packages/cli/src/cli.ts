// SPDX-License-Identifier: Apache-2.0
// `swar`: command-line client for the OpenSwar API. Credentials come from SWAR_API_KEY.
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { type ParseArgsConfig, parseArgs } from "node:util";
import {
  type AudioFormat,
  type ClientOptions,
  Swar,
  SwarError,
  type TranscriptFormat,
} from "@swar/sdk";

export interface Io {
  stdout: { write(chunk: string | Uint8Array): unknown; isTTY?: boolean };
  stderr: { write(chunk: string): unknown };
  stdin: AsyncIterable<Uint8Array | string>;
  env: Record<string, string | undefined>;
}

const VERSION = "0.1.0-rc.1";

const HELP = `swar ${VERSION}: command-line client for the OpenSwar API

Usage: swar <command> [options]

Commands:
  speak <text>             Text to speech ("-" reads text from stdin)
      -v, --voice <id>         Voice (default af_heart)
      -m, --model <id>         Model or engine (default tts-1)
      -f, --format <fmt>       mp3 wav opus flac aac m4a pcm ulaw (default mp3)
      -o, --output <file>      Output file (default: stdout when piped, else speech.<fmt>)
          --speed <n>          0.25 to 4
          --language <tag>     BCP-47 language
          --no-store           Do not save to history
  transcribe <file>        Speech to text
      -m, --model <id>         Model or engine (default whisper-1)
      -l, --language <tag>     Language (default: detect)
      -f, --format <fmt>       text srt vtt json verbose_json (default text)
      -k, --keyterm <word>     Bias recognition toward a word (repeatable)
      -o, --output <file>      Write to a file instead of stdout
  voices                   List voices (--language <prefix>, --engine <id>)
  models                   List models
  history                  List saved generations (--limit <n>)
  history get <id>         Show one generation
  history download <id>    Save its audio (-o <file>)
  history delete <id>      Delete it
  usage                    Usage totals (--days <n>, default 30)
  usage requests           Recent requests (--limit <n>)
  whoami                   Show the current credential

Global options:
      --base-url <url>     Server URL (default SWAR_BASE_URL or http://localhost:8080)
      --json               Print raw JSON
  -h, --help               Show help
      --version            Show version

Environment: SWAR_API_KEY (API key), SWAR_BASE_URL, SWAR_REALTIME_URL.
`;

const OPTIONS = {
  voice: { type: "string", short: "v" },
  model: { type: "string", short: "m" },
  format: { type: "string", short: "f" },
  output: { type: "string", short: "o" },
  speed: { type: "string" },
  language: { type: "string", short: "l" },
  "no-store": { type: "boolean" },
  keyterm: { type: "string", short: "k", multiple: true },
  engine: { type: "string" },
  limit: { type: "string" },
  days: { type: "string" },
  "base-url": { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
} satisfies ParseArgsConfig["options"];

const SPEECH_FORMATS = ["mp3", "wav", "opus", "flac", "aac", "m4a", "pcm", "ulaw"] as const;
const TRANSCRIPT_FORMATS = ["text", "srt", "vtt", "json", "verbose_json"] as const;

class UsageError extends Error {}

function int(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`--${name} must be a positive integer`);
  return n;
}

/** Plain-text table with left-aligned columns. */
export function table(rows: string[][]): string {
  if (rows.length === 0) return "";
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length))) ?? [];
  return `${rows
    .map((r) =>
      r
        .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
        .join("  ")
        .trimEnd(),
    )
    .join("\n")}\n`;
}

async function readStdin(stdin: Io["stdin"]): Promise<string> {
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of stdin)
    text += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
}

export async function run(
  argv: string[],
  io: Io,
  clientOptions: ClientOptions = {},
): Promise<number> {
  let parsed: ReturnType<
    typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true; args: string[] }>
  >;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    io.stderr.write(`swar: ${(error as Error).message}\nRun 'swar --help' for usage.\n`);
    return 2;
  }
  const { values: o, positionals } = parsed;
  if (o.version) {
    io.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const [command, ...args] = positionals;
  if (o.help || !command) {
    io.stdout.write(HELP);
    return command || o.help ? 0 : 2;
  }

  const baseUrl = o["base-url"] ?? io.env.SWAR_BASE_URL;
  const apiKey = io.env.SWAR_API_KEY;
  const realtimeUrl = io.env.SWAR_REALTIME_URL;
  const swar = new Swar({
    ...(baseUrl ? { baseUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(realtimeUrl ? { realtimeUrl } : {}),
    ...clientOptions,
  });
  const out = (text: string) => io.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  const printJson = (value: unknown) => {
    out(JSON.stringify(value, null, 2));
    return 0;
  };

  try {
    switch (command) {
      case "speak": {
        const format = (o.format ?? "mp3") as AudioFormat;
        if (!SPEECH_FORMATS.includes(format))
          throw new UsageError(`--format must be one of ${SPEECH_FORMATS.join(", ")}`);
        const text =
          args[0] === "-" || args.length === 0 ? await readStdin(io.stdin) : args.join(" ");
        if (!text.trim()) throw new UsageError("nothing to speak: pass text or pipe it with '-'");
        const speed = o.speed === undefined ? undefined : Number(o.speed);
        if (speed !== undefined && !(speed >= 0.25 && speed <= 4))
          throw new UsageError("--speed must be between 0.25 and 4");
        const speech = await swar.speech.create({
          model: o.model ?? "tts-1",
          voice: o.voice ?? "af_heart",
          input: text,
          response_format: format,
          ...(speed !== undefined ? { speed } : {}),
          ...(o.language ? { language: o.language } : {}),
          ...(o["no-store"] ? { store: false } : {}),
        });
        const audio = await speech.bytes();
        const target =
          o.output ??
          (io.stdout.isTTY
            ? `speech.${format === "pcm" || format === "ulaw" ? "raw" : format}`
            : "-");
        if (target === "-") {
          io.stdout.write(audio);
        } else {
          await writeFile(target, audio);
          io.stderr.write(
            `wrote ${target} (${audio.byteLength} bytes)${speech.historyItemId ? `, history ${speech.historyItemId}` : ""}\n`,
          );
        }
        return 0;
      }

      case "transcribe": {
        const path = args[0];
        if (!path) throw new UsageError("usage: swar transcribe <file>");
        const format = (o.format ?? "text") as TranscriptFormat;
        if (!TRANSCRIPT_FORMATS.includes(format))
          throw new UsageError(`--format must be one of ${TRANSCRIPT_FORMATS.join(", ")}`);
        const params = {
          file: path === "-" ? await readBinaryStdin(io.stdin) : await readFile(path),
          filename: path === "-" ? "audio" : basename(path),
          ...(o.model ? { model: o.model } : {}),
          ...(o.language ? { language: o.language } : {}),
          ...(o.keyterm?.length ? { keyterms: o.keyterm } : {}),
        };
        let result: string;
        if (format === "json")
          result = JSON.stringify(await swar.transcriptions.create(params), null, 2);
        else if (format === "verbose_json")
          result = JSON.stringify(await swar.transcriptions.verbose(params), null, 2);
        else result = await swar.transcriptions.text(params, format);
        if (o.output) {
          await writeFile(o.output, result.endsWith("\n") ? result : `${result}\n`);
          io.stderr.write(`wrote ${o.output}\n`);
        } else out(result);
        return 0;
      }

      case "voices": {
        const res = await swar.voices.list({
          ...(o.language ? { language: o.language } : {}),
          ...(o.engine ? { engine_id: o.engine } : {}),
        });
        if (o.json) return printJson(res);
        out(
          table([
            ["VOICE", "NAME", "LANGUAGE", "GENDER", "ENGINE"],
            ...res.voices.map((v) => [
              v.voice_id,
              v.name,
              v.language ?? "",
              v.gender ?? "",
              v.engine_id,
            ]),
          ]),
        );
        return 0;
      }

      case "models": {
        const res = await swar.models.list();
        if (o.json) return printJson(res);
        out(
          table([
            ["MODEL", "CAPABILITIES", "LANGUAGES", "LICENSE", "LOADED"],
            ...res.data.map((m) => [
              m.id,
              m.capabilities.join(","),
              String(m.languages.length),
              `${m.license.code}/${m.license.weights}`,
              m.loaded ? "yes" : "no",
            ]),
          ]),
        );
        return 0;
      }

      case "history": {
        const [sub, id] = args;
        if (!sub || sub === "list") {
          const res = await swar.history.list({ limit: int(o.limit, "limit", 20) });
          if (o.json) return printJson(res);
          out(
            table([
              ["ID", "CREATED", "VOICE", "FORMAT", "TEXT"],
              ...res.data.map((h) => [
                h.id,
                h.created_at.slice(0, 19).replace("T", " "),
                h.voice_id ?? h.model,
                h.format,
                h.text.length > 50 ? `${h.text.slice(0, 49)}…` : h.text,
              ]),
            ]),
          );
          return 0;
        }
        if (!id) throw new UsageError(`usage: swar history ${sub} <id>`);
        if (sub === "get") return printJson(await swar.history.get(id));
        if (sub === "delete") {
          await swar.history.delete(id);
          io.stderr.write(`deleted ${id}\n`);
          return 0;
        }
        if (sub === "download") {
          const [item, audio] = await Promise.all([swar.history.get(id), swar.history.audio(id)]);
          const target = o.output ?? `${id}.${item.format === "opus" ? "ogg" : item.format}`;
          const bytes = await audio.bytes();
          if (target === "-") io.stdout.write(bytes);
          else {
            await writeFile(target, bytes);
            io.stderr.write(`wrote ${target} (${bytes.byteLength} bytes)\n`);
          }
          return 0;
        }
        throw new UsageError(`unknown history command '${sub}'`);
      }

      case "usage": {
        if (args[0] === "requests") {
          const res = await swar.usage.requests({ limit: int(o.limit, "limit", 20) });
          if (o.json) return printJson(res);
          out(
            table([
              ["TIME", "KIND", "MODEL", "STATUS", "CHARS", "AUDIO_S", "LATENCY_MS"],
              ...res.data.map((r) => [
                r.created_at.slice(0, 19).replace("T", " "),
                r.kind,
                r.engine_id ?? r.model,
                String(r.status),
                String(r.characters),
                r.audio_seconds.toFixed(1),
                String(r.latency_ms),
              ]),
            ]),
          );
          return 0;
        }
        if (args[0]) throw new UsageError(`unknown usage command '${args[0]}'`);
        const days = int(o.days, "days", 30);
        const to = new Date();
        const res = await swar.usage.summary({
          from: new Date(to.getTime() - days * 86_400_000).toISOString(),
          to: to.toISOString(),
        });
        if (o.json) return printJson(res);
        const t = res.totals;
        out(
          `Last ${days} days: ${t.requests} requests (${t.errors} failed), ${t.characters} characters, ${(t.audio_seconds / 60).toFixed(1)} min of audio`,
        );
        const byKind = new Map<string, { requests: number; characters: number; audio: number }>();
        for (const b of res.data) {
          const k = byKind.get(b.kind) ?? { requests: 0, characters: 0, audio: 0 };
          k.requests += b.requests;
          k.characters += b.characters;
          k.audio += b.audio_seconds;
          byKind.set(b.kind, k);
        }
        if (byKind.size)
          out(
            table([
              ["KIND", "REQUESTS", "CHARS", "AUDIO_MIN"],
              ...[...byKind].map(([k, v]) => [
                k,
                String(v.requests),
                String(v.characters),
                (v.audio / 60).toFixed(1),
              ]),
            ]),
          );
        return 0;
      }

      case "whoami": {
        const me = await swar.whoami();
        if (o.json) return printJson(me);
        out(
          `${me.kind}${me.workspace_id ? ` in workspace ${me.workspace_id}` : ""}\nscopes: ${me.scopes.join(", ")}\nserver: ${swar.http.baseUrl}`,
        );
        return 0;
      }

      default:
        throw new UsageError(`unknown command '${command}'`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr.write(`swar: ${error.message}\n`);
      return 2;
    }
    if (error instanceof SwarError) {
      const hint =
        error.status === 401
          ? " (set SWAR_API_KEY)"
          : error.status === 0
            ? ` (is the server at ${swar.http.baseUrl} running?)`
            : "";
      io.stderr.write(`swar: ${error.message}${hint}\n`);
      return 1;
    }
    io.stderr.write(`swar: ${(error as Error).message ?? String(error)}\n`);
    return 1;
  }
}

async function readBinaryStdin(stdin: Io["stdin"]): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stdin)
    chunks.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk);
  return Buffer.concat(chunks);
}
