const { MemoryCache } = require("./cache");
const { createAnalysisService } = require("./service");
const { UpstreamError } = require("./github");

function providerResult() {
  return {
    repository: { fullName: "owner/repo", owner: "owner", name: "repo", htmlUrl: "https://github.com/owner/repo" },
    stats: { stars: 10, forks: 2, watchers: 10, subscribers: 1, openIssues: 3 },
    latestCommitAt: new Date().toISOString(),
    latestCommitKnown: true,
    commits90d: 2,
    weeklyCommits: [],
    contributors: [],
    languages: [],
    artifacts: { testsDetected: true, testSignals: ["tests/"], manifests: [] },
    dependencies: { packages: [], vulnerabilities: [], criticalCount: 0, scanStatus: "complete" },
    warnings: [],
  };
}

describe("analysis degradation strategy", () => {
  test("serves live data, then fresh cache, then stale cache after upstream failure", async () => {
    let now = 1_000;
    let fail = false;
    const cache = new MemoryCache({ ttlMs: 10, now: () => now });
    const provider = { fetchAnalysis: jest.fn(async () => {
      if (fail) throw new UpstreamError("rate limit reached");
      return providerResult();
    }) };
    const service = createAnalysisService({ provider, cache });

    const live = await service.analyze("Owner/Repo");
    expect(live.meta.source).toBe("live");
    expect(live.activity.snapshots).toHaveLength(1);

    const fresh = await service.analyze("owner/repo");
    expect(fresh.meta.source).toBe("cache");
    expect(provider.fetchAnalysis).toHaveBeenCalledTimes(1);

    now += 11;
    fail = true;
    const stale = await service.analyze("owner/repo");
    expect(stale.meta).toMatchObject({ source: "stale", degraded: true });
    expect(stale.meta.warnings[0]).toContain("rate limit reached");
  });

  test("offline mode never calls upstream and clearly labels cache/mock data", async () => {
    const provider = { fetchAnalysis: jest.fn() };
    const service = createAnalysisService({ provider, cache: new MemoryCache() });
    const mock = await service.analyze("owner/repo", { offline: true });
    expect(mock.meta).toMatchObject({ source: "mock", degraded: true });
    expect(mock.meta.warnings.join(" ")).toContain("Mock values");
    expect(provider.fetchAnalysis).not.toHaveBeenCalled();
  });

  test("does not convert an unexpected internal error into a successful mock response", async () => {
    const service = createAnalysisService({
      provider: { fetchAnalysis: jest.fn(async () => { throw new TypeError("bug in analyzer"); }) },
      cache: new MemoryCache(),
    });
    await expect(service.analyze("owner/repo")).rejects.toThrow("bug in analyzer");
  });

  test("uses a cache entry while offline even after its TTL expires", async () => {
    let now = 0;
    const cache = new MemoryCache({ ttlMs: 1, now: () => now });
    const provider = { fetchAnalysis: jest.fn(async () => providerResult()) };
    const service = createAnalysisService({ provider, cache });
    await service.analyze("owner/repo");
    now = 100;
    const result = await service.analyze("owner/repo", { offline: true });
    expect(result.meta.source).toBe("cache");
    expect(result.meta.cacheAgeSeconds).toBe(0);
    expect(provider.fetchAnalysis).toHaveBeenCalledTimes(1);
  });
});
