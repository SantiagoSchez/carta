import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// En desarrollo (npm run dev:web) la API va al servicio local: MAIL_DEV_API=http://127.0.0.1:8787
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: {
    port: 5173,
    proxy: { "/api": process.env.MAIL_DEV_API ?? "http://127.0.0.1:8787" },
  },
});
