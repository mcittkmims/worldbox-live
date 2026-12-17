import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { config } from "./config.js";

const PORT = 48123;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

function upsertEnv(key: string, value: string): void {
  const envPath = path.resolve(process.cwd(), ".env");
  let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
  const regex = new RegExp(`^${key}=.*$`, "m");
  if (regex.test(content)) {
    content = content.replace(regex, `${key}=${value}`);
  } else {
    content = `${content.trimEnd()}\n${key}=${value}\n`;
  }
  fs.writeFileSync(envPath, content.trimStart(), "utf8");
}

async function main() {
  if (!config.youtubeClientId || !config.youtubeClientSecret) {
    console.error("Missing YOUTUBE_CLIENT_ID or YOUTUBE_CLIENT_SECRET in .env.");
    console.error("1. Create a Desktop/Web OAuth 2.0 Client ID in Google Cloud Console (enable YouTube Data API v3).");
    console.error(`2. Add ${REDIRECT_URI} as an Authorized redirect URI.`);
    console.error("3. Put YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET into worldbox-live/.env and re-run.");
    process.exit(1);
  }

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", config.youtubeClientId);
  authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", SCOPE);
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
    if (url.pathname !== "/callback") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const code = url.searchParams.get("code");
    const err = url.searchParams.get("error");
    if (err || !code) {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end(`Authorization failed: ${err ?? "no code"}`);
      server.close();
      process.exit(1);
    }

    try {
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: config.youtubeClientId,
          client_secret: config.youtubeClientSecret,
          redirect_uri: REDIRECT_URI,
          grant_type: "authorization_code",
        }),
      });
      const data = (await tokenRes.json()) as { refresh_token?: string; error?: string };
      if (!tokenRes.ok || !data.refresh_token) {
        throw new Error(data.error || "No refresh_token returned — make sure prompt=consent was accepted.");
      }

      upsertEnv("YOUTUBE_REFRESH_TOKEN", data.refresh_token);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h2>✅ YouTube Chat Reply OAuth connected!</h2><p>Saved YOUTUBE_REFRESH_TOKEN to .env. You can close this tab.</p>");
      console.log("\n✅ Saved YOUTUBE_REFRESH_TOKEN to .env! Restart worldbox-live to enable in-chat !me replies.");
      server.close();
      process.exit(0);
    } catch (e) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(`Token exchange failed: ${e instanceof Error ? e.message : e}`);
      server.close();
      process.exit(1);
    }
  });

  server.listen(PORT, "127.0.0.1", () => {
    console.log("\nOpen this URL in your browser to authorize YouTube Live Chat replies:\n");
    console.log(authUrl.toString());
    console.log(`\nWaiting for callback on ${REDIRECT_URI}...`);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
