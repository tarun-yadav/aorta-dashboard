import { defineConfig } from "vite";
import { resolve } from "node:path";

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
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: { input: { dashboard: resolve(process.cwd(), "index.html"), workbench: resolve(process.cwd(), "workbench.html") } }
  }
});
