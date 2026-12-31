const DAY_MS = 24 * 60 * 60 * 1000;

function isRepositorySlug(value) {
  return typeof value === "string" &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value) &&
    !value.includes("..") &&
    value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

function normalizeRepositorySlug(value) {
  if (!isRepositorySlug(value)) {
    throw new TypeError("Repository must use the owner/repository format.");
  }
  return value.trim();
}

function parsePackageJson(text, manifest) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { packages: [], warning: `${manifest} is not valid JSON.` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { packages: [], warning: `${manifest} must contain a JSON object.` };
  }
  const dependencies = parsed.dependencies && typeof parsed.dependencies === "object" && !Array.isArray(parsed.dependencies)
    ? parsed.dependencies
    : {};
  const devDependencies = parsed.devDependencies && typeof parsed.devDependencies === "object" && !Array.isArray(parsed.devDependencies)
    ? parsed.devDependencies
    : {};
  const all = { ...dependencies, ...devDependencies };
  return {
    packages: Object.entries(all).map(([name, version]) => ({
      name,
      version: String(version),
      ecosystem: "npm",
      manifest,
      versionForScan: exactVersion(String(version)),
    })),
  };
}

function exactVersion(value) {
  const match = value.trim().match(/^[=v\s]*([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/);
  return match
    ? match[1]
    : null;
}

function parseRequirements(text, manifest) {
  const packages = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("-") || line.includes("://")) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*(===|==|~=|!=|<=|>=|<|>)?\s*([^\s;,[\]]+)?/);
    if (!match) continue;
    const name = match[1];
    const operator = match[2] || "";
    const version = match[3] || "un-pinned";
    if (operator && version === "un-pinned") continue;
    packages.push({
      name,
      version: operator ? `${operator}${version}` : version,
      ecosystem: "PyPI",
      manifest,
      versionForScan: operator === "==" || operator === "===" ? exactVersion(version) : null,
    });
  }
  return { packages };
}

function parseManifests(manifests) {
  const packages = [];
  const warnings = [];
  for (const manifest of manifests) {
    const parsed = manifest.path.endsWith("package.json")
      ? parsePackageJson(manifest.content, manifest.path)
      : manifest.path.endsWith("requirements.txt")
        ? parseRequirements(manifest.content, manifest.path)
        : { packages: [] };
    packages.push(...parsed.packages);
    if (parsed.warning) warnings.push(parsed.warning);
  }
  const unique = new Map();
  for (const pkg of packages) unique.set(`${pkg.ecosystem}:${pkg.name.toLowerCase()}`, pkg);
  return { packages: [...unique.values()], warnings };
}

function scoreActivity(daysSinceLastCommit) {
  if (!Number.isFinite(daysSinceLastCommit)) return null;
  return Math.round(Math.max(0, Math.min(100, (180 - Math.max(0, daysSinceLastCommit)) / 150 * 100)));
}

function scoreBacklog(openIssues) {
  if (!Number.isFinite(openIssues)) return null;
  return Math.round(Math.max(0, Math.min(100, (100 - Math.max(0, openIssues)) / 90 * 100)));
}

function scoreDependencies(vulnerabilities) {
  if (!Array.isArray(vulnerabilities)) return null;
  const penalties = { CRITICAL: 25, HIGH: 12, MODERATE: 5, LOW: 2, UNKNOWN: 2 };
  const total = vulnerabilities.reduce((sum, item) => sum + (penalties[item.severity] || 2), 0);
  return Math.max(0, 100 - total);
}

function calculateHealth({ daysSinceLastCommit, latestCommitKnown, testsDetected, openIssues, vulnerabilities, dependenciesKnown }) {
  const components = {
    activity: daysSinceLastCommit === null && latestCommitKnown ? 0 : scoreActivity(daysSinceLastCommit),
    tests: typeof testsDetected === "boolean" ? (testsDetected ? 100 : 0) : null,
    backlog: scoreBacklog(openIssues),
    dependencyHygiene: dependenciesKnown ? scoreDependencies(vulnerabilities) : null,
  };
  const weights = { activity: 35, tests: 25, backlog: 20, dependencyHygiene: 20 };
  const available = Object.entries(components).filter(([, value]) => value !== null);
  const weightTotal = available.reduce((sum, [key]) => sum + weights[key], 0);
  const score = weightTotal === 0
    ? null
    : Math.round(available.reduce((sum, [key, value]) => sum + value * weights[key], 0) / weightTotal);
  const grade = score === null ? null : score >= 90 ? "A" : score >= 80 ? "B" : score >= 70 ? "C" : score >= 60 ? "D" : "F";
  return { score, grade, components, formulaVersion: "1.0", availableWeightPercent: weightTotal };
}

function deriveAlerts({ daysSinceLastCommit, latestCommitKnown, stats, artifacts, dependencies }) {
  const alerts = [];
  if ((Number.isFinite(daysSinceLastCommit) && daysSinceLastCommit > 90) ||
      (latestCommitKnown && daysSinceLastCommit === null)) {
    const detail = daysSinceLastCommit === null
      ? "No commits were found on the default branch."
      : `Latest commit was ${Math.floor(daysSinceLastCommit)} days ago.`;
    alerts.push({ code: "inactive", severity: "warning", message: "Repository appears inactive", detail });
  }
  if (Number.isFinite(stats.openIssues) && stats.openIssues > 50) {
    alerts.push({ code: "issue-backlog", severity: "warning", message: "High issue backlog - Maintenance concern", detail: `${stats.openIssues} open issues (GitHub count includes open pull requests).` });
  }
  if (artifacts.testsDetected === false) {
    alerts.push({ code: "no-tests", severity: "warning", message: "Testing infrastructure not found", detail: "No recognized test paths or test configuration detected." });
  }
  if (dependencies.criticalCount > 1) {
    alerts.push({ code: "critical-vulnerabilities", severity: "critical", message: "Security vulnerabilities detected - Review dependencies", detail: `${dependencies.criticalCount} critical advisories reported by OSV.dev.` });
  }
  return alerts;
}

function buildAnalysis(input) {
  const latestDate = input.latestCommitAt ? new Date(input.latestCommitAt) : null;
  const daysSinceLastCommit = latestDate && Number.isFinite(latestDate.getTime())
    ? Math.max(0, (Date.now() - latestDate.getTime()) / DAY_MS)
    : null;
  const artifacts = input.artifacts || { testsDetected: null, testSignals: [], manifests: [] };
  const stats = input.stats || {};
  const dependencies = input.dependencies || { packages: [], vulnerabilities: [], criticalCount: 0, scanStatus: "unknown" };
  const health = calculateHealth({
    daysSinceLastCommit,
    latestCommitKnown: input.latestCommitKnown === true,
    testsDetected: artifacts.testsDetected,
    openIssues: stats.openIssues,
    vulnerabilities: dependencies.vulnerabilities,
    dependenciesKnown: dependencies.scanStatus === "complete",
  });
  const alerts = deriveAlerts({ daysSinceLastCommit, latestCommitKnown: input.latestCommitKnown === true, stats, artifacts, dependencies });
  return {
    repository: input.repository,
    stats,
    activity: {
      latestCommitAt: input.latestCommitAt || null,
      daysSinceLastCommit: daysSinceLastCommit === null ? null : Math.floor(daysSinceLastCommit),
      commits90d: input.commits90d ?? null,
      commitsSampled: Boolean(input.commitsSampled),
      weeklyCommits: input.weeklyCommits || [],
      contributors: input.contributors || [],
      snapshots: input.snapshots || [],
    },
    languages: input.languages || [],
    artifacts,
    dependencies,
    health,
    alerts,
    meta: input.meta || { source: "live", degraded: false, warnings: [], fetchedAt: new Date().toISOString(), cacheAgeSeconds: 0 },
  };
}

module.exports = {
  DAY_MS,
  buildAnalysis,
  calculateHealth,
  deriveAlerts,
  exactVersion,
  isRepositorySlug,
  normalizeRepositorySlug,
  parseManifests,
  scoreActivity,
  scoreBacklog,
  scoreDependencies,
};
