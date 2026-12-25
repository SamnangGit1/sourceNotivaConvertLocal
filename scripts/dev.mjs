import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const viteEntrypoint = resolve(rootDir, "frontend/node_modules/vite/bin/vite.js");
const backendEntrypoint = resolve(rootDir, "backend/dist/server.js");
const backendPort = await findBackendPort();
const children = [
  spawn(process.execPath, [backendEntrypoint], {
    env: { ...process.env, PORT: String(backendPort), CORS_ORIGIN: "http://localhost:3000" },
    cwd: resolve(rootDir, "backend"),
    stdio: "inherit",
  }),
  spawn(process.execPath, [viteEntrypoint, "--host", "0.0.0.0", "--port", "3000", "--strictPort"], {
    cwd: resolve(rootDir, "frontend"),
    env: { ...process.env, API_PORT: String(backendPort) },
    stdio: "inherit",
  }),
];

async function findBackendPort() {
  for (let port = 3001; port <= 3010; port += 1) {
    const available = await new Promise((resolvePort) => {
      const server = createServer();
      server.once("error", () => resolvePort(false));
      server.listen(port, "127.0.0.1", () => {
        server.close(() => resolvePort(true));
      });
    });
    if (available) return port;
  }
  throw new Error("No free backend port found in range 3001-3010");
}

let stopping = false;
function stopAll(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.pid && process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
      } catch {
        // The process may already have exited.
      }
    } else if (!child.killed) {
      child.kill();
    }
  }
  process.exit(code);
}

for (const child of children) {
  child.on("error", (error) => {
    console.error("Unable to start development process:", error);
    stopAll(1);
  });
  child.on("exit", (code) => {
    if (!stopping) stopAll(code ?? 1);
  });
}

process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));
process.on("exit", () => {
  for (const child of children) if (!child.killed) child.kill();
});
