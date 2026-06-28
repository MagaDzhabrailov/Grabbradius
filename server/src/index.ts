import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { QUADRADIUS_VERSION } from "@quadradius/shared";
import { Hub } from "./lobby";
import { ProfileStore } from "./profiles";

const PORT = Number(process.env.PORT ?? 8080);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIST = path.resolve(HERE, "../../client/dist");
const PROFILES_DB = path.resolve(HERE, "../data/profiles.db");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".opus": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".glb": "model/gltf-binary",
  ".woff2": "font/woff2",
};

const server = http.createServer((req, res) => {
  // Production: serve the built client. In dev, Vite serves the client and only
  // proxies "/ws" here, so these static routes are unused during development.
  const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const filePath = path.resolve(CLIENT_DIST, rel);

  if (filePath !== CLIENT_DIST && !filePath.startsWith(CLIENT_DIST + path.sep)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      serveIndexFallback(res);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });
});

function serveIndexFallback(res: http.ServerResponse) {
  const indexPath = path.join(CLIENT_DIST, "index.html");
  fs.readFile(indexPath, (err, buf) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end('Client not built yet. Run "npm run build", then "npm start".');
    } else {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(buf);
    }
  });
}

// Realtime channel: every connection is handed to the Hub, which manages rooms,
// the authoritative game state, and the turn clock. Persistent profiles live in
// a single SQLite file (server/data/profiles.db).
const profiles = new ProfileStore(PROFILES_DB);
const hub = new Hub(profiles);
const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (ws) => {
  hub.onConnect(ws);
  ws.on("message", (data) => hub.onMessage(ws, data.toString()));
  ws.on("close", () => hub.onClose(ws));
  ws.on("error", () => hub.onClose(ws));
});

server.listen(PORT, () => printStartup(PORT));

function printStartup(port: number) {
  const lan = lanAddresses();
  console.log("");
  console.log(`  Quadradius v${QUADRADIUS_VERSION} — server listening on port ${port}`);
  console.log("");
  console.log("  Local:   http://localhost:" + port);
  for (const ip of lan) console.log(`  Network: http://${ip}:${port}`);
  console.log("");
  console.log(`  To play with friends over the internet: forward TCP port ${port}`);
  console.log(`  on your router to this machine, then share http://<your-public-ip>:${port}`);
  console.log("");
}

function lanAddresses(): string[] {
  const out: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] ?? []) {
      if (ni.family === "IPv4" && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}
