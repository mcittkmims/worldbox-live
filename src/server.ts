import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { ChatCommandMessage, OverlayAlert, OverlayStateSnapshot } from "./types.js";

export interface OverlayServerHandlers {
  onChatCommand: (msg: ChatCommandMessage) => Promise<string | null>;
  onAction: (action: string, payload?: Record<string, unknown>) => Promise<unknown>;
  getYouTubeStatus?: () => unknown;
  getHealthStatus?: () => unknown;
  getTraitIconPng?: (traitId: string) => Promise<Buffer | null>;
  getUnitSpritePng?: (unitId: string) => Promise<Buffer | null>;
  getTtsClip?: (clipId: string) => { buf: Buffer; mime: string } | null;
}

export class OverlayServer {
  private server: http.Server;
  private wss: WebSocketServer;
  private clients = new Set<WebSocket>();
  private lastState: OverlayStateSnapshot | null = null;
  private overlayDir: string;

  constructor(handlers: OverlayServerHandlers) {
    this.overlayDir = path.resolve(process.cwd(), "overlay");

    this.server = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://localhost");

      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/overlay")) {
        return this.serveHtml(res, "index.html");
      }
      if (req.method === "GET" && url.pathname === "/mock") {
        return this.serveHtml(res, "mock-chat.html");
      }

      if (req.method === "POST" && url.pathname === "/api/chat") {
        try {
          const body = (await this.readJson(req)) as { username?: string; text?: string };
          const username = String(body.username || "Viewer").trim();
          const text = String(body.text || "").trim();
          const reply = await handlers.onChatCommand({
            userId: username.toLowerCase(),
            username,
            text,
          });
          return this.sendJson(res, 200, { ok: true, reply });
        } catch (err) {
          return this.sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : "Bad request",
          });
        }
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/icon/trait/")) {
        const traitId = decodeURIComponent(url.pathname.slice("/api/icon/trait/".length));
        const png = await handlers.getTraitIconPng?.(traitId).catch(() => null);
        if (!png) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" });
        res.end(png);
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/icon/unit/")) {
        const unitId = decodeURIComponent(url.pathname.slice("/api/icon/unit/".length));
        const png = await handlers.getUnitSpritePng?.(unitId).catch(() => null);
        if (!png) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
        res.end(png);
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/tts/")) {
        const clipId = decodeURIComponent(url.pathname.slice("/api/tts/".length));
        const clip = handlers.getTtsClip?.(clipId) ?? null;
        if (!clip) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": clip.mime, "Cache-Control": "no-store" });
        res.end(clip.buf);
        return;
      }

      if (
        req.method === "GET" &&
        (url.pathname.startsWith("/music/") || url.pathname.startsWith("/voice/") || url.pathname.startsWith("/sfx/"))
      ) {
        const subDir = url.pathname.startsWith("/voice/")
          ? "voice"
          : url.pathname.startsWith("/sfx/")
            ? "sfx"
            : "music";
        const prefixLen = `/${subDir}/`.length;
        const fileName = path.basename(decodeURIComponent(url.pathname.slice(prefixLen)));
        if (!fileName.endsWith(".mp3")) {
          res.writeHead(404);
          res.end();
          return;
        }
        const filePath = path.join(this.overlayDir, subDir, fileName);
        if (!fs.existsSync(filePath)) {
          res.writeHead(404);
          res.end();
          return;
        }
        const buf = fs.readFileSync(filePath);
        res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "public, max-age=86400" });
        res.end(buf);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/health") {
        return this.sendJson(res, 200, { ok: true, health: handlers.getHealthStatus?.() ?? null });
      }

      if (req.method === "GET" && url.pathname === "/api/youtube/status") {
        return this.sendJson(res, 200, { ok: true, status: handlers.getYouTubeStatus?.() ?? null });
      }

      if (req.method === "POST" && url.pathname === "/api/action") {
        try {
          const body = (await this.readJson(req)) as Record<string, unknown>;
          const result = await handlers.onAction(String(body.action || ""), body);
          return this.sendJson(res, 200, { ok: true, result });
        } catch (err) {
          return this.sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : "Action failed",
          });
        }
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
    });

    this.wss = new WebSocketServer({ server: this.server });
    this.wss.on("connection", (ws) => {
      this.clients.add(ws);
      if (this.lastState) {
        ws.send(JSON.stringify({ type: "state", data: this.lastState }));
      }
      ws.on("close", () => this.clients.delete(ws));
    });
  }

  listen(port: number): Promise<void> {
    return new Promise((resolve) => {
      this.server.listen(port, "127.0.0.1", () => resolve());
    });
  }

  close(): void {
    this.wss.close();
    this.server.close();
  }

  broadcastState(snapshot: OverlayStateSnapshot): void {
    this.lastState = snapshot;
    this.broadcast({ type: "state", data: snapshot });
  }

  broadcastAlert(alert: OverlayAlert): void {
    this.broadcast({ type: "alert", data: alert });
  }

  broadcastChatReply(username: string, text: string): void {
    this.broadcast({ type: "chat_reply", data: { username, text, timestamp: Date.now() } });
  }

  broadcastYouTubeStatus(status: unknown): void {
    this.broadcast({ type: "youtube_status", data: status });
  }

  broadcastTts(urls: string | string[]): void {
    const list = Array.isArray(urls) ? urls : [urls];
    this.broadcast({ type: "tts", data: { url: list[0], urls: list } });
  }

  private broadcast(payload: unknown): void {
    const raw = JSON.stringify(payload);
    for (const ws of this.clients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(raw);
      }
    }
  }

  private serveHtml(res: http.ServerResponse, filename: string): void {
    const filePath = path.join(this.overlayDir, filename);
    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end(`Missing ${filename}`);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(fs.readFileSync(filePath, "utf8"));
  }

  private readJson(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let data = "";
      req.on("data", (chunk) => {
        data += chunk;
        if (data.length > 64 * 1024) reject(new Error("Payload too large"));
      });
      req.on("end", () => {
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch {
          reject(new Error("Invalid JSON"));
        }
      });
      req.on("error", reject);
    });
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  }
}
