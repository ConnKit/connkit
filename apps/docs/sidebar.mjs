/** Every page of the documentation has an entry here. The build fails for an entry without a page, and `pnpm test` for the opposite. */
const pages = (folder, names) => names.map((name) => `docs/${folder}/${name}`);
export const sidebar = [
  { label: "Start", items: ["docs", "docs/quickstart", "docs/installation", "docs/examples"] },
  { label: "Tutorials", items: pages("tutorials", ["remote-control", "screens-in-sync", "shared-list", "buzzer"]) },
  { label: "Concepts", items: pages("concepts", [
    "architecture", "rooms", "hosts-and-participants", "messages", "state", "reconnection", "collections", "time",
    "identity", "refusals", "relay-processes", "compatibility",
  ]) },
  { label: "Guides", items: pages("guides", [
    "validate-data", "handle-disconnects", "groups", "polls-and-answers", "take-over-a-room", "fair-timing", "react", "security", "troubleshooting",
  ]) },
  { label: "SDK reference", items: pages("reference", ["client", "host-room", "participant", "collections", "clock", "errors", "react"]) },
  { label: "Run a relay", items: [...pages("self-hosting", ["relay", "cli", "local-network", "https", "restarts", "limits"]), "docs/managed-service"] },
  { label: "Protocol", collapsed: true, items: pages("protocol", ["overview", "http", "connection", "frames", "limits", "write-a-client"]) },
  { label: "Project", items: pages("project", ["status", "roadmap", "licence", "glossary", "faq"]) },
];
