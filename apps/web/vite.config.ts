import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The API is proxied so the browser sees one origin and the session cookie
// needs no cross-site handling in development.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 4301,
    strictPort: true,
    // Customer portals are served on <workspace>.help.localhost in development.
    allowedHosts: [".localhost"],
    proxy: {
      "/v1": { target: "http://127.0.0.1:4300", changeOrigin: false },
    },
  },
});
