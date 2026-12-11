// SPDX-License-Identifier: AGPL-3.0-or-later
import * as grpc from "@grpc/grpc-js";
import {
  type DenoiseInput,
  type InferenceClient,
  InferenceError,
  type MaskAudioInput,
  type SynthesizeInput,
  type TranscribeInput,
  type TranscribeResult,
} from "../src/inference/client.js";

/** In-memory stand-in for the gRPC worker, recording calls for assertions. */
export class FakeInference implements InferenceClient {
  synthCalls: SynthesizeInput[] = [];
  transcribeCalls: TranscribeInput[] = [];
  maskCalls: MaskAudioInput[] = [];
  denoiseCalls: DenoiseInput[] = [];
  failWith: InferenceError | null = null;
  /** Whether the fake worker has an entity model; it knows a few names and addresses. */
  nerAvailable = true;
  nerCalls = 0;
  /** Overrides the canned transcript. */
  transcript: TranscribeResult | null = null;

  async listEngines() {
    return [
      {
        id: "kokoro-82m",
        name: "Kokoro 82M",
        capabilities: ["tts"],
        features: [],
        languages: ["en-US"],
        codeLicense: "MIT",
        weightsLicense: "Apache-2.0",
        commerciallyUsable: true,
        loaded: false,
        settingsSchema: { type: "object", properties: {} },
      },
    ];
  }

  async listVoices(engineId?: string) {
    const voices = [
      {
        id: "af_heart",
        engineId: "kokoro-82m",
        name: "Heart",
        language: "en-US",
        gender: "female",
      },
      { id: "hf_alpha", engineId: "kokoro-82m", name: "Alpha", language: "hi", gender: "female" },
      {
        id: "bm_george",
        engineId: "kokoro-82m",
        name: "George",
        language: "en-GB",
        gender: "male",
      },
    ];
    return engineId ? voices.filter((v) => v.engineId === engineId) : voices;
  }

  async synthesize(input: SynthesizeInput) {
    this.synthCalls.push(input);
    if (this.failWith) throw this.failWith;
    async function* chunks() {
      yield Buffer.from("RIFF");
      yield Buffer.from("fake-audio");
    }
    return {
      sampleRate: input.sampleRate ?? 24_000,
      mimeType: "audio/wav",
      watermarked: false,
      durationS: 0.5,
      // Spoken words spread evenly over the clip.
      words: input.text
        .split(/\s+/)
        .filter(Boolean)
        .map((word, i, all) => ({
          word,
          start: (0.5 * i) / all.length,
          end: (0.5 * (i + 1)) / all.length,
        })),
      chunks: chunks(),
    };
  }

  async transcribe(input: TranscribeInput) {
    this.transcribeCalls.push(input);
    if (this.failWith) throw this.failWith;
    if (this.transcript) return this.transcript;
    return {
      text: "Hello world. Second sentence.",
      language: "en",
      duration: 3.2,
      words: [
        { word: "Hello", start: 0.1, end: 0.4, confidence: 0.9 },
        { word: "world.", start: 0.45, end: 0.9, confidence: 0.9 },
        { word: "Second", start: 2.0, end: 2.4, confidence: 0.9 },
        { word: "sentence.", start: 2.45, end: 3.0, confidence: 0.9 },
      ],
    };
  }

  async maskAudio(input: MaskAudioInput) {
    this.maskCalls.push(input);
    if (this.failWith) throw this.failWith;
    return {
      audio: Buffer.from(`MASKED:${input.format}`),
      mimeType: input.format === "wav" ? "audio/wav" : "audio/mpeg",
      sampleRate: 16_000,
      duration: 3.2,
    };
  }

  async denoise(input: DenoiseInput) {
    this.denoiseCalls.push(input);
    if (this.failWith) throw this.failWith;
    return {
      audio: Buffer.from(`CLEAN:${input.format}`),
      mimeType: input.format === "wav" ? "audio/wav" : "audio/mpeg",
      sampleRate: 48_000,
      duration: 3.2,
      engineId: input.engineId ?? "sherpa-denoise",
    };
  }

  /** Audio that starts with "WM" counts as watermarked. */
  /** Bytes received by prepareAudio, to check what was streamed. */
  prepared: Buffer[] = [];

  async prepareAudio(source: AsyncIterable<Buffer>) {
    const parts: Buffer[] = [];
    for await (const piece of source) parts.push(piece);
    const all = Buffer.concat(parts);
    if (this.failWith) throw this.failWith;
    this.prepared.push(all);
    return {
      audio: Buffer.from(`OGG:${all.length}`),
      mimeType: "audio/ogg; codecs=opus",
      duration: 120,
    };
  }

  async recognizeEntities(text: string, labels: string[]) {
    if (this.failWith) throw this.failWith;
    this.nerCalls++;
    if (!this.nerAvailable) return { available: false, entities: [] };
    const known: [string, string][] = [
      ["person", "Asha Rao"],
      ["person", "Ravi"],
      ["address", "12 MG Road, Bengaluru"],
    ];
    const entities = [];
    for (const [label, phrase] of known) {
      if (!labels.includes(label)) continue;
      const at = text.indexOf(phrase);
      if (at < 0) continue;
      // Code point offsets, as the worker reports them.
      const start = [...text.slice(0, at)].length;
      entities.push({ label, start, end: start + [...phrase].length, score: 0.9 });
    }
    return { available: true, entities };
  }

  async detectWatermark(audio: Buffer) {
    if (this.failWith) throw this.failWith;
    const marked = audio.subarray(0, 2).toString() === "WM";
    return {
      available: true,
      probability: marked ? 0.97 : 0.01,
      detected: marked,
      message: marked ? "5357" : "",
      ownMessage: marked,
      duration: 2.5,
    };
  }

  close() {}
}

export const invalidArgument = (msg: string) =>
  new InferenceError(msg, grpc.status.INVALID_ARGUMENT);
export const unavailable = (msg: string) => new InferenceError(msg, grpc.status.UNAVAILABLE);
