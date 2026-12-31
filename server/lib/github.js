const { parseManifests } = require("./analyzer");

const GITHUB_API = "https://api.github.com";
const OSV_API = "https://api.osv.dev/v1/querybatch";
const REQUEST_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_RECENT_COMMITS = 300;
const MAX_OSV_PACKAGES = 50;

class UpstreamError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
  }
}

async function requestJson(url, { token, method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    throw new UpstreamError(error.name === "TimeoutError" || error.name === "AbortError"
      ? "Upstream request timed out."
      : "Could not reach an upstream API.");
  }
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > MAX_RESPONSE_BYTES) throw new UpstreamError("Upstream response exceeded the size limit.", response.status);
  let text;
  try {
    text = await response.text();
  } catch {
    throw new UpstreamError("Could not read the upstream response.", response.status);
  }
  if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) throw new UpstreamError("Upstream response exceeded the size limit.", response.status);
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new UpstreamError("Upstream returned invalid JSON.", response.status);
  }
  if (!response.ok) {
    const message = response.status === 403 || response.status === 429
      ? "GitHub rate limit or access restriction reached."
      : response.status === 404
        ? "Repository or requested GitHub resource was not found."
        : `Upstream request failed with status ${response.status}.`;
    throw new UpstreamError(message, response.status);
  }
  return data;
}

function repoUrl(slug, suffix = "") {
  const [owner, repo] = slug.split("/");
  return `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${suffix}`;
}

function contentUrl(slug, path) {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return repoUrl(slug, `/contents/${encoded}`);
}

function asDate(commit) {
  return commit?.commit?.author?.date || commit?.commit?.committer?.date || null;
}

function makeWeeklyCounts(commits, now = Date.now()) {
  const weeks = Array.from({ length: 13 }, (_, index) => {
    const start = new Date(now - (12 - index) * 7 * 86400000);
    start.setUTCHours(0, 0, 0, 0);
    return { weekStart: start.toISOString(), count: 0 };
  });
  for (const commit of commits) {
    const date = asDate(commit);
    if (!date) continue;
    const ageWeeks = Math.floor((now - new Date(date).getTime()) / (7 * 86400000));
    const index = 12 - ageWeeks;
    if (index >= 0 && index < weeks.length) weeks[index].count += 1;
  }
  return weeks;
}

function mapSeverity(advisory) {
  const text = [
    advisory.database_specific?.severity,
    ...(advisory.severity || []).map((item) => item.score),
  ].filter(Boolean).join(" ").toUpperCase();
  if (text.includes("CRITICAL") || /(?:^|[^0-9])(?:9|10)(?:\.[0-9]+)?(?:$|[^0-9])/.test(text)) return "CRITICAL";
  if (text.includes("HIGH") || /(?:^|[^0-9])(?:7|8)(?:\.[0-9]+)?(?:$|[^0-9])/.test(text)) return "HIGH";
  if (text.includes("MODERATE") || text.includes("MEDIUM") || /(?:^|[^0-9])(?:4|5|6)(?:\.[0-9]+)?(?:$|[^0-9])/.test(text)) return "MODERATE";
  if (text.includes("LOW") || /(?:^|[^0-9])(?:0|1|2|3)(?:\.[0-9]+)?(?:$|[^0-9])/.test(text)) return "LOW";
  return "UNKNOWN";
}

function normalizeTree(tree, rootContents) {
  const paths = Array.isArray(tree) ? tree.filter((entry) => entry.type === "blob").map((entry) => entry.path) : [];
  const merged = new Set(paths);
  for (const entry of rootContents || []) if (entry.type === "file") merged.add(entry.path);
  return [...merged];
}

function detectArtifacts(paths, manifests) {
  const signals = paths.filter((path) =>
    /(^|\/)(test|tests|spec|specs)(\/|$)/i.test(path) ||
    /(^|\/)(jest|vitest|mocha|pytest|tox|playwright)\.config\./i.test(path) ||
    /(^|\/)package\.json$/i.test(path),
  ).slice(0, 20);
  return {
    testsDetected: signals.some((path) =>
      /(^|\/)(test|tests|spec|specs)(\/|$)/i.test(path) ||
      /(^|\/)(jest|vitest|mocha|pytest|tox|playwright)\.config\./i.test(path),
    ),
    testSignals: signals.filter((path) => !/(^|\/)package\.json$/i.test(path)),
    manifests: manifests.map((manifest) => manifest.path),
    treeComplete: true,
  };
}

async function fetchManifest(slug, path, token) {
  const data = await requestJson(contentUrl(slug, path), { token });
  if (data?.encoding !== "base64" || typeof data.content !== "string") {
    throw new UpstreamError(`Could not decode ${path} from GitHub.`);
  }
  return { path, content: Buffer.from(data.content.replace(/\s/g, ""), "base64").toString("utf8") };
}

async function scanDependencies(packages) {
  const candidates = packages.filter((pkg) => pkg.versionForScan).slice(0, MAX_OSV_PACKAGES);
  const skipped = packages.length - candidates.length;
  if (candidates.length === 0) {
    return {
      packages: packages.map((pkg) => ({ ...pkg, scanStatus: "not-scanned", advisories: [] })),
      vulnerabilities: [],
      criticalCount: 0,
      scannedCount: 0,
      scanStatus: packages.length === 0 ? "complete" : "partial",
    };
  }
  const queries = candidates.map((pkg) => ({
    package: { name: pkg.name, ecosystem: pkg.ecosystem },
    version: pkg.versionForScan,
  }));
  const result = await requestJson(OSV_API, { method: "POST", body: { queries } });
  if (!Array.isArray(result?.results)) throw new UpstreamError("OSV.dev returned an unexpected response.");
  const byKey = new Map();
  const vulnerabilities = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const pkg = candidates[index];
    const advisories = (result.results[index]?.vulns || []).map((advisory) => {
      const item = {
        id: advisory.id || advisory.aliases?.[0] || "Unknown advisory",
        summary: advisory.summary || "No advisory summary provided.",
        severity: mapSeverity(advisory),
        url: advisory.references?.find((reference) => reference.type === "WEB")?.url || null,
        package: pkg.name,
        version: pkg.version,
      };
      vulnerabilities.push(item);
      return item;
    });
    byKey.set(`${pkg.ecosystem}:${pkg.name.toLowerCase()}`, advisories);
  }
  const enriched = packages.map((pkg) => {
    const advisories = byKey.get(`${pkg.ecosystem}:${pkg.name.toLowerCase()}`);
    return {
      ...pkg,
      scanStatus: advisories ? "scanned" : "not-scanned",
      advisories: advisories || [],
    };
  });
  return {
    packages: enriched,
    vulnerabilities,
    criticalCount: vulnerabilities.filter((item) => item.severity === "CRITICAL").length,
    scannedCount: candidates.length,
    scanStatus: skipped === 0 ? "complete" : "partial",
  };
}

function createGitHubProvider() {
  async function fetchAnalysis(slug, token) {
    const warnings = [];
    const since = new Date(Date.now() - 90 * 86400000).toISOString();
    const [metadataResult, latestResult, recentResult, contentsResult, languagesResult, contributorsResult] = await Promise.allSettled([
      requestJson(repoUrl(slug), { token }),
      requestJson(repoUrl(slug, "/commits?per_page=1"), { token }),
      requestRecentCommits(slug, token, since),
      requestJson(repoUrl(slug, "/contents"), { token }),
      requestJson(repoUrl(slug, "/languages"), { token }),
      requestJson(repoUrl(slug, "/contributors?per_page=10"), { token }),
    ]);

    if (metadataResult.status === "rejected") throw metadataResult.reason;
    const metadata = metadataResult.value;
    const treeResult = await Promise.resolve()
      .then(() => requestJson(repoUrl(slug, `/git/trees/${encodeURIComponent(metadata.default_branch || "HEAD")}?recursive=1`), { token }))
      .then((value) => ({ status: "fulfilled", value }), (reason) => ({ status: "rejected", reason }));
    const optional = (result, label, fallback) => {
      if (result.status === "fulfilled") return result.value;
      if (!(result.reason instanceof UpstreamError)) throw result.reason;
      warnings.push(`${label} data unavailable: ${result.reason.message}`);
      return fallback;
    };
    if (treeResult.status === "rejected" && !(treeResult.reason instanceof UpstreamError)) throw treeResult.reason;
    const latestData = optional(latestResult, "Latest commit", []);
    const recentData = optional(recentResult, "Recent commits", { commits: [], sampled: false });
    const rootContents = optional(contentsResult, "Repository contents", []);
    const languagesData = optional(languagesResult, "Languages", {});
    const contributorsData = optional(contributorsResult, "Contributors", []);
    const treeData = optional(treeResult, "Repository file tree", { tree: [], truncated: true });
    const paths = normalizeTree(treeData.tree, rootContents);
    const manifestPaths = paths.filter((path) => {
      const base = path.split("/").at(-1);
      return base === "package.json" || base === "requirements.txt";
    }).sort((a, b) => a.split("/").length - b.split("/").length).slice(0, 5);
    const manifestResults = await Promise.allSettled(manifestPaths.map((path) => fetchManifest(slug, path, token)));
    const manifests = [];
    for (let index = 0; index < manifestResults.length; index += 1) {
      const result = manifestResults[index];
      if (result.status === "fulfilled") manifests.push(result.value);
      else {
        if (!(result.reason instanceof UpstreamError)) throw result.reason;
        warnings.push(`Manifest ${manifestPaths[index]} unavailable: ${result.reason.message}`);
      }
    }

    const parsed = parseManifests(manifests);
    warnings.push(...parsed.warnings);
    let dependencyScan = {
      packages: parsed.packages.map((pkg) => ({ ...pkg, scanStatus: "not-scanned", advisories: [] })),
      vulnerabilities: [],
      criticalCount: 0,
      scannedCount: 0,
      scanStatus: manifestPaths.length === 0 ? "no-manifest" : manifests.length === 0 ? "unavailable" : "pending",
    };
    if (manifests.length > 0) {
      try {
        dependencyScan = await scanDependencies(parsed.packages);
        if (dependencyScan.scanStatus !== "complete") warnings.push("Some dependencies lack an exact version or exceeded the OSV scan limit.");
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        dependencyScan = { ...dependencyScan, scanStatus: "unavailable" };
        warnings.push(`OSV.dev scan unavailable: ${error.message}`);
      }
    }

    const commitList = recentData.commits;
    const latestCommitAt = Array.isArray(latestData) && latestData.length ? asDate(latestData[0]) : null;
    const stars = Number.isFinite(metadata.stargazers_count) ? metadata.stargazers_count : null;
    const openIssues = Number.isFinite(metadata.open_issues_count) ? metadata.open_issues_count : null;
    const contributors = Array.isArray(contributorsData)
      ? contributorsData.map((item) => ({ login: item.login || item.name || "unknown", avatarUrl: item.avatar_url || null, contributions: item.contributions || 0 }))
      : [];
    const totalBytes = Object.values(languagesData).reduce((sum, bytes) => sum + (Number(bytes) || 0), 0);
    const languages = Object.entries(languagesData)
      .map(([name, bytes]) => ({ name, bytes, percentage: totalBytes ? Math.round(bytes / totalBytes * 1000) / 10 : 0 }))
      .sort((a, b) => b.bytes - a.bytes);
    const artifacts = detectArtifacts(paths, manifestPaths.map((manifestPath) => ({ path: manifestPath })));
    if (treeData.truncated) {
      artifacts.treeComplete = false;
      if (artifacts.testsDetected === false) artifacts.testsDetected = null;
      warnings.push("GitHub file tree was truncated; test and manifest detection may be incomplete.");
    }
    return {
      repository: {
        fullName: metadata.full_name || slug,
        owner: metadata.owner?.login || slug.split("/")[0],
        name: metadata.name || slug.split("/")[1],
        description: metadata.description || null,
        htmlUrl: metadata.html_url || `https://github.com/${slug}`,
        private: Boolean(metadata.private),
        license: metadata.license?.spdx_id || metadata.license?.name || null,
        defaultBranch: metadata.default_branch || null,
        createdAt: metadata.created_at || null,
        updatedAt: metadata.updated_at || null,
      },
      stats: {
        stars,
        forks: Number.isFinite(metadata.forks_count) ? metadata.forks_count : null,
        watchers: stars,
        subscribers: Number.isFinite(metadata.subscribers_count) ? metadata.subscribers_count : null,
        openIssues,
      },
      latestCommitAt,
      latestCommitKnown: latestResult.status === "fulfilled",
      commits90d: commitList.length,
      commitsSampled: recentData.sampled,
      weeklyCommits: makeWeeklyCounts(commitList),
      contributors,
      languages,
      artifacts,
      dependencies: dependencyScan,
      warnings,
    };
  }

  async function requestRecentCommits(slug, token, since) {
    const commits = [];
    for (let page = 1; page <= 3; page += 1) {
      const query = new URLSearchParams({ since, per_page: "100", page: String(page) });
      const result = await requestJson(repoUrl(slug, `/commits?${query}`), { token });
      if (!Array.isArray(result)) throw new UpstreamError("GitHub returned an unexpected commits response.");
      commits.push(...result);
      if (result.length < 100) return { commits, sampled: false };
    }
    return { commits: commits.slice(0, MAX_RECENT_COMMITS), sampled: true };
  }

  return { fetchAnalysis };
}

module.exports = {
  createGitHubProvider,
  detectArtifacts,
  mapSeverity,
  makeWeeklyCounts,
  requestJson,
  scanDependencies,
  UpstreamError,
};
