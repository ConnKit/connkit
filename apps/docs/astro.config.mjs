import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { canIndex } from "./search.mjs";
import { sidebar } from "./sidebar.mjs";

export default defineConfig({
  site: "https://connkit.dev",
  integrations: [
    starlight({
      title: "ConnKit",
      description: "Connect phones, screens and other devices in a few lines of code.",
      logo: { src: "./src/assets/logo.svg", alt: "" },
      favicon: "/logo.svg",
      components: { SiteTitle: "./src/components/SiteTitle.astro" },
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/ConnKit/connkit" }],
      editLink: { baseUrl: "https://github.com/ConnKit/connkit/edit/main/apps/docs/" },
      lastUpdated: true,
      customCss: ["./src/styles/tokens.css", "./src/styles/docs.css"],
      disable404Route: true,
      expressiveCode: {
        themes: ["github-dark-dimmed", "github-light"],
        styleOverrides: {
          borderRadius: "6px",
          codeFontFamily: "var(--font-mono)",
          uiFontFamily: "var(--font-body)",
          codeBackground: "var(--sl-color-gray-7)",
          borderColor: "var(--sl-color-gray-5)",
          frames: {
            shadowColor: "transparent",
            editorBackground: "var(--sl-color-gray-7)",
            terminalBackground: "var(--sl-color-gray-7)",
            terminalTitlebarBackground: "var(--sl-color-gray-6)",
            editorTabBarBackground: "var(--sl-color-gray-6)",
            editorActiveTabBackground: "var(--sl-color-gray-7)",
            editorActiveTabIndicatorTopColor: "var(--cord)",
          },
        },
      },
      head: [{ tag: "meta", attrs: { name: "theme-color", content: "#FF7A14" } }],
      pagefind: await canIndex(),
      sidebar,
    }),
  ],
});
