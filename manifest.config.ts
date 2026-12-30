import { defineManifest } from "@crxjs/vite-plugin";

export default defineManifest({
  manifest_version: 3,
  name: "MarkVault X",
  description:
    "Local-first X (Twitter) bookmark organizer, archiver, and media vault.",
  version: "1.0.1",
  permissions: ["storage", "unlimitedStorage", "downloads", "tabs", "offscreen"],
  content_security_policy: {
    extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
  },
  host_permissions: [
    "https://x.com/*",
    "https://twitter.com/*",
    "https://pbs.twimg.com/*",
    "https://video.twimg.com/*",
  ],
  optional_host_permissions: [
    "http://localhost/*",
    "http://127.0.0.1/*",
    "https://*/*",
    "https://generativelanguage.googleapis.com/*",
  ],
  action: {
    default_title: "MarkVault X を開く",
    default_icon: {
      "16": "icons/icon-16.png",
      "48": "icons/icon-48.png",
      "128": "icons/icon-128.png",
    },
  },
  icons: {
    "16": "icons/icon-16.png",
    "48": "icons/icon-48.png",
    "128": "icons/icon-128.png",
  },
  background: {
    service_worker: "src/background/index.ts",
    type: "module",
  },
  content_scripts: [
    {
      matches: ["https://x.com/*", "https://twitter.com/*"],
      js: ["src/content/mainWorldHook.ts"],
      run_at: "document_start",
      world: "MAIN",
    } as unknown as {
      matches: string[];
      js: string[];
      run_at: "document_start";
    },
    {
      matches: ["https://x.com/*", "https://twitter.com/*"],
      js: ["src/content/bridge.ts"],
      run_at: "document_start",
    },
  ],
});
