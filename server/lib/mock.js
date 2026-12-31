const { buildAnalysis } = require("./analyzer");

function createMockAnalysis(slug, warning, snapshots = []) {
  const [owner, name] = slug.split("/");
  const daysAgo = 42;
  const latestCommitAt = new Date(Date.now() - daysAgo * 86400000).toISOString();
  const weeklyCommits = Array.from({ length: 12 }, (_, index) => ({
    weekStart: new Date(Date.now() - (11 - index) * 7 * 86400000).toISOString(),
    count: [8, 12, 9, 15, 11, 6, 14, 10, 8, 13, 16, 11][index],
  }));
  return buildAnalysis({
    repository: {
      fullName: slug,
      owner,
      name,
      description: "Demonstration sample — live repository data is unavailable.",
      htmlUrl: `https://github.com/${slug}`,
      private: null,
      license: null,
      defaultBranch: null,
      createdAt: null,
      updatedAt: null,
    },
    stats: { stars: null, forks: null, watchers: null, subscribers: null, openIssues: null },
    latestCommitAt,
    commits90d: null,
    commitsSampled: false,
    weeklyCommits,
    contributors: [],
    languages: [],
    artifacts: { testsDetected: null, testSignals: [], manifests: [] },
    dependencies: { packages: [], vulnerabilities: [], criticalCount: 0, scanStatus: "unknown", scannedCount: 0 },
    snapshots,
    meta: {
      source: "mock",
      degraded: true,
      warnings: [warning || "No cached analysis exists; displaying an explicitly marked sample.", "Mock values are not live GitHub repository data."],
      fetchedAt: new Date().toISOString(),
      cacheAgeSeconds: null,
    },
  });
}

module.exports = { createMockAnalysis };
