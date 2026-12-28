import { defineConfig } from "vite";
import { resolve } from "node:path";
import { generatePublicFixture } from "./scripts/generate-public-fixture.mjs";

export default defineConfig({
  publicDir: "public",
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: false,
    proxy: { "/api/workbench": { target: "http://127.0.0.1:8786", changeOrigin: false } }
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: false
  },
  // Git ignores do not limit what Vite copies from public/.
  plugins: [{
    name: "synthetic-demo",
    apply: "build",
    async writeBundle({ dir }) {
      await generatePublicFixture({ outDir: resolve(dir, "demo") });
    }
  }],
  build: {
    copyPublicDir: false,
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: { input: { dashboard: resolve(process.cwd(), "index.html"), workbench: resolve(process.cwd(), "workbench.html") } }
  }
});
