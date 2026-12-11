// SPDX-License-Identifier: Apache-2.0
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://docs.openswar.com",
  telemetry: false,
  integrations: [
    starlight({
      title: "OpenSwar",
      description: "Open-source voice AI: speech, voices, dubbing, agents and dictation.",
      logo: { src: "./src/assets/logo.svg", replacesTitle: false },
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/openswar/openswar" }],
      editLink: { baseUrl: "https://github.com/openswar/openswar/edit/main/apps/docs/" },
      customCss: ["./src/styles/theme.css"],
      locales: {
        root: { label: "English", lang: "en" },
      },
      sidebar: [
        { label: "Getting started", items: [{ autogenerate: { directory: "getting-started" } }] },
        { label: "API", items: [{ autogenerate: { directory: "api" } }] },
        { label: "Architecture", items: [{ autogenerate: { directory: "architecture" } }] },
        { label: "Guides", items: [{ autogenerate: { directory: "guides" } }] },
      ],
    }),
  ],
});
