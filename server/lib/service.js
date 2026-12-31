const { buildAnalysis, normalizeRepositorySlug } = require("./analyzer");
const { createMockAnalysis } = require("./mock");
const { UpstreamError } = require("./github");

function createAnalysisService({ provider, cache }) {
  async function analyze(repository, { offline = false, token } = {}) {
    const slug = normalizeRepositorySlug(repository).toLowerCase();
    const key = slug.toLowerCase();
    const snapshots = (window) => cache.getSnapshots(key, window);
    if (offline) {
      const cached = cache.getStale(key);
      if (cached) {
        return withMeta(cached.value, "cache", false, [], cached.ageMs, snapshots("1y"));
      }
      return createMockAnalysis(slug, "Offline mode is enabled and there is no cached analysis for this repository.");
    }

    const fresh = cache.get(key);
    if (fresh) return withMeta(fresh.value, "cache", false, [], fresh.ageMs, snapshots("1y"));

    try {
      const result = await provider.fetchAnalysis(slug, token);
      const fetchedAt = new Date().toISOString();
      const analysis = buildAnalysis({
        ...result,
        snapshots: snapshots("1y"),
        meta: { source: "live", degraded: false, warnings: result.warnings || [], fetchedAt, cacheAgeSeconds: 0 },
      });
      cache.recordSnapshot(key, {
        capturedAt: fetchedAt,
        healthScore: analysis.health.score,
        commits90d: analysis.activity.commits90d,
        openIssues: analysis.stats.openIssues,
      });
      const withHistory = {
        ...analysis,
        activity: { ...analysis.activity, snapshots: snapshots("1y") },
      };
      cache.set(key, withHistory);
      return withHistory;
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      const warning = `GitHub analysis unavailable: ${error.message}`;
      const stale = cache.getStale(key);
      if (stale) return withMeta(stale.value, "stale", true, [warning], stale.ageMs, snapshots("1y"));
      return createMockAnalysis(slug, warning);
    }
  }

  return { analyze };
}

function withMeta(cached, source, degraded, warnings, ageMs, history) {
  return {
    ...cached,
    activity: { ...cached.activity, snapshots: history },
    meta: {
      ...cached.meta,
      source,
      degraded,
      warnings,
      cacheAgeSeconds: Math.floor(ageMs / 1000),
    },
  };
}

module.exports = { createAnalysisService };
