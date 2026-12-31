const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("./index");
const { MemoryCache } = require("./lib/cache");

describe("HTTP API", () => {
  let server;
  let baseUrl;
  let distDir;

  beforeEach(async () => {
    distDir = fs.mkdtempSync(path.join(os.tmpdir(), "repopulse-test-"));
    fs.writeFileSync(path.join(distDir, "index.html"), '<!doctype html><div id="root"></div>');
    server = createServer({
      provider: { fetchAnalysis: jest.fn(async () => { throw new Error("not used"); }) },
      cache: new MemoryCache(),
      distDir,
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(distDir, { recursive: true, force: true });
  });

  test("rejects malformed repository identifiers before any upstream call", async () => {
    const response = await fetch(`${baseUrl}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository: "not-a-slug" }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("owner/repository") });
  });

  test("returns explicit mock fallback when no live or cached result exists", async () => {
    const response = await fetch(`${baseUrl}/api/repositories/owner/repo?offline=true`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      repository: { fullName: "owner/repo" },
      meta: { source: "mock", degraded: true },
    });
  });

  test("compares multiple repositories using offline fallback and serves the SPA", async () => {
    const response = await fetch(`${baseUrl}/api/compare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repositories: ["owner/one", "owner/two"], offline: true, window: "30d" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      window: "30d",
      repositories: [
        { repository: { fullName: "owner/one" }, meta: { source: "mock" } },
        { repository: { fullName: "owner/two" }, meta: { source: "mock" } },
      ],
    });

    const page = await fetch(`${baseUrl}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(await page.text()).toContain('<div id="root"></div>');
  });

  test("enforces comparison size and exposes OpenAPI", async () => {
    const invalid = await fetch(`${baseUrl}/api/compare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repositories: ["owner/repo"] }),
    });
    expect(invalid.status).toBe(400);
    const spec = await fetch(`${baseUrl}/openapi.yaml`);
    expect(spec.status).toBe(200);
    expect(await spec.text()).toContain("openapi: 3.1.0");
  });
});
