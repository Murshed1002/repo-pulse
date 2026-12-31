const { createGitHubProvider } = require("./github");

function jsonResponse(data) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("GitHub provider adapter", () => {
  afterEach(() => jest.restoreAllMocks());

  test("normalizes repository data, checks exact dependencies and records missing optional coverage", async () => {
    const calls = [];
    jest.spyOn(global, "fetch").mockImplementation(async (input, options = {}) => {
      const url = new URL(input);
      calls.push({ url, options });
      if (url.hostname === "api.osv.dev") {
        return jsonResponse({
          results: [
            { vulns: [{ id: "OSV-1", summary: "Critical issue", database_specific: { severity: "CRITICAL" } }] },
            { vulns: [{ id: "OSV-2", summary: "Critical issue", database_specific: { severity: "CRITICAL" } }] },
          ],
        });
      }
      if (url.pathname === "/repos/acme/demo") {
        return jsonResponse({
          full_name: "acme/demo",
          owner: { login: "acme" },
          name: "demo",
          description: "Test fixture",
          html_url: "https://github.com/acme/demo",
          private: false,
          stargazers_count: 70,
          forks_count: 8,
          subscribers_count: 12,
          open_issues_count: 75,
          default_branch: "main",
          created_at: "2020-01-01T00:00:00Z",
          updated_at: "2025-01-01T00:00:00Z",
        });
      }
      if (url.pathname === "/repos/acme/demo/commits" && url.searchParams.get("per_page") === "1") {
        return jsonResponse([{ commit: { author: { date: new Date(Date.now() - 100 * 86400000).toISOString() } } }]);
      }
      if (url.pathname === "/repos/acme/demo/commits") return jsonResponse([]);
      if (url.pathname === "/repos/acme/demo/contents") {
        return jsonResponse([{ type: "file", path: "package.json" }]);
      }
      if (url.pathname === "/repos/acme/demo/contents/package.json") {
        return jsonResponse({
          encoding: "base64",
          content: Buffer.from(JSON.stringify({ dependencies: { "safe-one": "1.2.3", "safe-two": "2.3.4" } })).toString("base64"),
        });
      }
      if (url.pathname === "/repos/acme/demo/languages") return jsonResponse({ JavaScript: 700, CSS: 300 });
      if (url.pathname === "/repos/acme/demo/contributors") {
        return jsonResponse([{ login: "maintainer", contributions: 18, avatar_url: "https://avatars.githubusercontent.com/u/1" }]);
      }
      if (url.pathname === "/repos/acme/demo/git/trees/main") {
        return jsonResponse({ truncated: false, tree: [{ type: "blob", path: "package.json" }, { type: "blob", path: "tests/demo.test.js" }] });
      }
      return new Response("Not found", { status: 404 });
    });

    const result = await createGitHubProvider().fetchAnalysis("acme/demo", "read-only-token");
    expect(result.repository.fullName).toBe("acme/demo");
    expect(result.stats).toMatchObject({ stars: 70, watchers: 70, forks: 8, subscribers: 12, openIssues: 75 });
    expect(result.languages).toEqual([
      { name: "JavaScript", bytes: 700, percentage: 70 },
      { name: "CSS", bytes: 300, percentage: 30 },
    ]);
    expect(result.artifacts).toMatchObject({ testsDetected: true, manifests: ["package.json"] });
    expect(result.dependencies).toMatchObject({ scanStatus: "complete", scannedCount: 2, criticalCount: 2 });
    expect(result.warnings).toEqual([]);
    expect(calls.find((call) => call.url.hostname === "api.github.com").options.headers.Authorization).toBe("Bearer read-only-token");
    expect(calls.find((call) => call.url.hostname === "api.osv.dev").options.headers.Authorization).toBeUndefined();
  });

  test("keeps tree-based test detection unknown when GitHub truncates the tree", async () => {
    jest.spyOn(global, "fetch").mockImplementation(async (input) => {
      const url = new URL(input);
      if (url.pathname === "/repos/acme/empty") {
        return jsonResponse({ full_name: "acme/empty", owner: { login: "acme" }, name: "empty", stargazers_count: 0, forks_count: 0, open_issues_count: 0, default_branch: "main" });
      }
      if (url.pathname === "/repos/acme/empty/commits") return jsonResponse([]);
      if (url.pathname === "/repos/acme/empty/contents") return jsonResponse([]);
      if (url.pathname === "/repos/acme/empty/languages") return jsonResponse({});
      if (url.pathname === "/repos/acme/empty/contributors") return jsonResponse([]);
      if (url.pathname === "/repos/acme/empty/git/trees/main") return jsonResponse({ truncated: true, tree: [] });
      return new Response("Not found", { status: 404 });
    });
    const result = await createGitHubProvider().fetchAnalysis("acme/empty");
    expect(result.artifacts.testsDetected).toBeNull();
    expect(result.warnings).toContain("GitHub file tree was truncated; test and manifest detection may be incomplete.");
  });
});
