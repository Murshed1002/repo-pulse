const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createGitHubProvider } = require("./lib/github");
const { MemoryCache } = require("./lib/cache");
const { createAnalysisService } = require("./lib/service");
const { isRepositorySlug, normalizeRepositorySlug } = require("./lib/analyzer");

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || "127.0.0.1";
const DIST_DIR = path.resolve(__dirname, "../frontend/dist");
const OPENAPI_FILE = path.resolve(__dirname, "../openapi.yaml");
const MAX_BODY_BYTES = 32 * 1024;

function sendJson(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("Request body exceeds 32 KB."), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
  }
}

function serveFile(response, filePath) {
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
  fs.readFile(filePath, (error, content) => {
    if (error) return sendJson(response, 404, { error: "Not found." });
    response.writeHead(200, {
      "Content-Type": types[path.extname(filePath)] || "application/octet-stream",
      "Content-Length": content.length,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'",
    });
    response.end(content);
  });
}

function createServer({ provider = createGitHubProvider(), cache = new MemoryCache({
  ttlMs: Math.max(1, Number(process.env.CACHE_TTL_SECONDS) || 900) * 1000,
  maxEntries: Math.max(1, Number(process.env.CACHE_MAX_ENTRIES) || 100),
}), service = createAnalysisService({ provider, cache }), distDir = DIST_DIR } = {}) {
  const staticDir = path.resolve(distDir);
  return http.createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    try {
      if (url.pathname === "/api/analyze" && request.method === "POST") {
        const body = await readJson(request);
        if (!body || !isRepositorySlug(body.repository)) return sendJson(response, 400, { error: "repository must be in owner/repository format." });
        const result = await service.analyze(body.repository, {
          offline: body.offline === true,
          token: request.headers["x-github-token"] || process.env.GITHUB_TOKEN,
        });
        return sendJson(response, 200, result);
      }
      if (url.pathname === "/api/compare" && request.method === "POST") {
        const body = await readJson(request);
        if (!body || !Array.isArray(body.repositories) || body.repositories.length < 2 || body.repositories.length > 4 ||
            !body.repositories.every(isRepositorySlug) ||
            (body.window !== undefined && !["30d", "90d", "1y"].includes(body.window))) {
          return sendJson(response, 400, { error: "repositories must contain 2–4 owner/repository values and window must be 30d, 90d, or 1y." });
        }
        const token = request.headers["x-github-token"] || process.env.GITHUB_TOKEN;
        const repositories = await Promise.all(body.repositories.map((repo) => service.analyze(repo, { offline: body.offline === true, token })));
        return sendJson(response, 200, { window: body.window || "90d", repositories });
      }
      const repoMatch = url.pathname.match(/^\/api\/repositories\/([^/]+)\/([^/]+)$/);
      if (repoMatch && request.method === "GET") {
        let slug;
        try {
          slug = `${decodeURIComponent(repoMatch[1])}/${decodeURIComponent(repoMatch[2])}`;
          normalizeRepositorySlug(slug);
        } catch (error) {
          return sendJson(response, 400, { error: error.message });
        }
        const result = await service.analyze(slug, {
          offline: url.searchParams.get("offline") === "true",
          token: request.headers["x-github-token"] || process.env.GITHUB_TOKEN,
        });
        return sendJson(response, 200, result);
      }
      if (url.pathname === "/openapi.yaml" && request.method === "GET") {
        response.writeHead(200, { "Content-Type": "application/yaml; charset=utf-8", "X-Content-Type-Options": "nosniff" });
        return fs.createReadStream(OPENAPI_FILE).pipe(response);
      }
      if (url.pathname.startsWith("/api/")) return sendJson(response, 404, { error: "API route not found." });
      if (request.method !== "GET" && request.method !== "HEAD") return sendJson(response, 405, { error: "Method not allowed." });
      const requestedPath = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
      const filePath = path.resolve(staticDir, `.${requestedPath}`);
      if (!filePath.startsWith(`${staticDir}${path.sep}`) && filePath !== path.join(staticDir, "index.html")) {
        return sendJson(response, 400, { error: "Invalid path." });
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        return serveFile(response, path.join(staticDir, "index.html"));
      }
      return serveFile(response, filePath);
    } catch (error) {
      return sendJson(response, error.status || 500, { error: error.message || "Internal server error." });
    }
  });
}

if (require.main === module) {
  createServer().listen(PORT, HOST, () => {
    process.stdout.write(`RepoPulse listening on port ${PORT}\n`);
  });
}

module.exports = { createServer, readJson };
