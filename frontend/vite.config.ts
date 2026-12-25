import { defineConfig } from "vite";

export default defineConfig({
  server: {
    proxy: {
      "/health": "http://127.0.0.1:3002",
      "/auth": "http://127.0.0.1:3002",
      "/api": "http://127.0.0.1:3002",
    },
  },
});
