// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@swar/ui";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { CopyButton } from "./api-keys";

const snippets = (base: string) => ({
  curl: `curl ${base}/audio/speech \\
  -H "Authorization: Bearer $SWAR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "tts-1", "voice": "af_heart", "input": "Hello from OpenSwar."}' \\
  -o hello.mp3`,
  python: `import os

from openai import OpenAI

client = OpenAI(base_url="${base}", api_key=os.environ["SWAR_API_KEY"])

with client.audio.speech.with_streaming_response.create(
    model="tts-1", voice="af_heart", input="Hello from OpenSwar."
) as response:
    response.stream_to_file("hello.mp3")

with open("hello.mp3", "rb") as audio:
    print(client.audio.transcriptions.create(model="whisper-1", file=audio).text)`,
  node: `import OpenAI from "openai";
import fs from "node:fs";

const client = new OpenAI({ baseURL: "${base}", apiKey: process.env.SWAR_API_KEY });

const speech = await client.audio.speech.create({
  model: "tts-1", voice: "af_heart", input: "Hello from OpenSwar.",
});
fs.writeFileSync("hello.mp3", Buffer.from(await speech.arrayBuffer()));

const { text } = await client.audio.transcriptions.create({
  model: "whisper-1", file: fs.createReadStream("hello.mp3"),
});
console.log(text);`,
});

export function Quickstart() {
  const t = useTranslations("developersPage");
  const [base, setBase] = useState("http://localhost:3000/v1");
  useEffect(() => setBase(`${window.location.origin}/v1`), []);
  const code = snippets(base);
  return (
    <section aria-labelledby="quickstart" className="flex flex-col gap-3">
      <div>
        <h2 id="quickstart" className="text-base font-semibold">
          {t("quickstart")}
        </h2>
        <p className="text-sm text-fg-muted">{t("quickstartHint")}</p>
      </div>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-surface px-3 py-2 font-mono text-xs">
          {base}
        </code>
        <CopyButton value={base} />
      </div>
      <Tabs defaultValue="curl">
        <TabsList>
          <TabsTrigger value="curl">cURL</TabsTrigger>
          <TabsTrigger value="python">Python</TabsTrigger>
          <TabsTrigger value="node">Node.js</TabsTrigger>
        </TabsList>
        {(Object.keys(code) as (keyof typeof code)[]).map((lang) => (
          <TabsContent key={lang} value={lang} className="relative">
            <pre className="overflow-x-auto rounded-lg border border-border bg-surface-2 p-4 pr-24 font-mono text-xs leading-relaxed">
              <code>{code[lang]}</code>
            </pre>
            <div className="absolute top-2 right-2">
              <CopyButton value={code[lang]} />
            </div>
          </TabsContent>
        ))}
      </Tabs>
    </section>
  );
}
