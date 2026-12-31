const {
  buildAnalysis,
  calculateHealth,
  deriveAlerts,
  exactVersion,
  isRepositorySlug,
  parseManifests,
} = require("./analyzer");

describe("repository validation", () => {
  test("accepts a simple owner/repository identifier", () => {
    expect(isRepositorySlug("expressjs/express")).toBe(true);
    expect(isRepositorySlug("team.name/my_repo.js")).toBe(true);
  });

  test.each(["", "owner", "/repo", "owner/", "../repo/name", "owner/repo/name", "owner/re po"])(
    "rejects invalid identifier %s",
    (value) => expect(isRepositorySlug(value)).toBe(false),
  );
});

describe("manifest parsing", () => {
  test("parses package.json dependencies and preserves non-exact ranges", () => {
    const parsed = parseManifests([{
      path: "package.json",
      content: JSON.stringify({
        dependencies: { react: "18.3.1", express: "^4.21.0" },
        devDependencies: { jest: "~29.7.0" },
      }),
    }]);
    expect(parsed.packages).toHaveLength(3);
    expect(parsed.packages.find((pkg) => pkg.name === "react")).toMatchObject({
      ecosystem: "npm",
      version: "18.3.1",
      versionForScan: "18.3.1",
    });
    expect(parsed.packages.find((pkg) => pkg.name === "express").versionForScan).toBeNull();
    expect(parsed.warnings).toEqual([]);
  });

  test("parses pinned and unpinned requirements while ignoring comments/options", () => {
    const parsed = parseManifests([{
      path: "requirements.txt",
      content: "# comment\nrequests[security]==2.32.3\nflask>=3.0\n-e ./local-package\n",
    }]);
    expect(parsed.packages).toEqual([
      expect.objectContaining({ name: "requests", version: "==2.32.3", versionForScan: "2.32.3", ecosystem: "PyPI" }),
      expect.objectContaining({ name: "flask", version: ">=3.0", versionForScan: null }),
    ]);
  });

  test("reports invalid package JSON instead of treating it as dependency-free", () => {
    expect(parseManifests([{ path: "package.json", content: "{" }])).toMatchObject({
      packages: [],
      warnings: ["package.json is not valid JSON."],
    });
  });

  test.each(["1.2.3", "^1.2.3", "~1.2.3", ">=1.2.3", "latest"])(
    "only considers exact versions safe to query: %s",
    (version) => expect(exactVersion(version)).toBe(version === "1.2.3" ? "1.2.3" : null),
  );
});

describe("health score and alerts", () => {
  test("scores complete healthy input to 100 and returns a grade", () => {
    expect(calculateHealth({
      daysSinceLastCommit: 30,
      testsDetected: true,
      openIssues: 10,
      vulnerabilities: [],
      dependenciesKnown: true,
    })).toMatchObject({
      score: 100,
      grade: "A",
      components: { activity: 100, tests: 100, backlog: 100, dependencyHygiene: 100 },
    });
  });

  test("renormalizes available weights and leaves a wholly unknown score null", () => {
    expect(calculateHealth({
      daysSinceLastCommit: null,
      testsDetected: null,
      openIssues: 20,
      vulnerabilities: [],
      dependenciesKnown: false,
    })).toMatchObject({ score: 89, availableWeightPercent: 20 });
    expect(calculateHealth({
      daysSinceLastCommit: null,
      testsDetected: null,
      openIssues: null,
      vulnerabilities: null,
      dependenciesKnown: false,
    })).toMatchObject({ score: null, grade: null, availableWeightPercent: 0 });
  });

  test("raises all required alerts at their thresholds", () => {
    const alerts = deriveAlerts({
      daysSinceLastCommit: 91,
      latestCommitKnown: true,
      stats: { openIssues: 51 },
      artifacts: { testsDetected: false },
      dependencies: { criticalCount: 2 },
    });
    expect(alerts.map((alert) => alert.code)).toEqual([
      "inactive", "issue-backlog", "no-tests", "critical-vulnerabilities",
    ]);
  });

  test("treats a known empty commit history as inactive", () => {
    const result = buildAnalysis({
      repository: { fullName: "owner/repo", owner: "owner", name: "repo" },
      latestCommitKnown: true,
      latestCommitAt: null,
      stats: { openIssues: 0 },
      artifacts: { testsDetected: true, manifests: [] },
      dependencies: { vulnerabilities: [], criticalCount: 0, scanStatus: "complete" },
    });
    expect(result.alerts[0].code).toBe("inactive");
    expect(result.health.components.activity).toBe(0);
  });
});
