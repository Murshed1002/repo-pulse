import { useEffect, useMemo, useState } from "react";
import { analyzeRepository, compareRepositories } from "./api.js";

const INITIAL_REPOSITORY = "tiangolo/fastapi";
const INITIAL_COMPARISON = ["tiangolo/fastapi", "expressjs/express", "facebook/react"];
const formatNumber = (value) => Number.isFinite(value) ? new Intl.NumberFormat().format(value) : "—";
const percent = (value) => Number.isFinite(value) ? `${Math.round(value)}%` : "—";
const dateLabel = (value) => value ? new Date(value).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "Not available";

function currentView() {
  return new URLSearchParams(window.location.search).get("view") === "compare" ? "compare" : "analyzer";
}

function App() {
  const [view, setView] = useState(currentView);
  const [offline, setOffline] = useState(false);
  const [token, setToken] = useState("");
  const [slug, setSlug] = useState(INITIAL_REPOSITORY);
  const [analysis, setAnalysis] = useState(null);
  const [compareSlugs, setCompareSlugs] = useState(INITIAL_COMPARISON);
  const [comparison, setComparison] = useState(null);
  const [windowSize, setWindowSize] = useState("90d");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const handlePopState = () => setView(currentView());
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    analyze(slug, offline);
    // Load the initial dashboard once. Subsequent requests are user initiated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function navigate(nextView) {
    const target = nextView === "compare" ? "/?view=compare" : "/";
    window.history.pushState({}, "", target);
    setView(nextView);
    setError("");
    if (nextView === "compare" && !comparison) runComparison(offline);
  }

  async function analyze(repository = slug, offlineMode = offline) {
    setLoading(true);
    setError("");
    try {
      const result = await analyzeRepository(repository.trim(), { offline: offlineMode, token });
      setAnalysis(result);
      setSlug(repository.trim());
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }

  async function runComparison(offlineMode = offline, repos = compareSlugs) {
    setLoading(true);
    setError("");
    try {
      const result = await compareRepositories(repos.map((item) => item.trim()), {
        offline: offlineMode,
        window: windowSize,
        token,
      });
      setComparison(result);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }

  async function toggleOffline() {
    const next = !offline;
    setOffline(next);
    if (view === "analyzer") await analyze(slug, next);
    else await runComparison(next);
  }

  function updateComparison(index, value) {
    setCompareSlugs((items) => items.map((item, itemIndex) => itemIndex === index ? value : item));
  }

  const comparisonResults = comparison?.repositories || [];

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="/" onClick={(event) => { event.preventDefault(); navigate("analyzer"); }}>
            <span className="brand-mark" aria-hidden="true"><PulseIcon /></span>
            <span>Repo<span className="brand-light">Pulse</span></span>
          </a>
          <nav className="primary-nav" aria-label="Primary navigation">
            <button className={view === "analyzer" ? "nav-link active" : "nav-link"} onClick={() => navigate("analyzer")}>Analyzer</button>
            <button className={view === "compare" ? "nav-link active" : "nav-link"} onClick={() => navigate("compare")}>Compare &amp; trends</button>
          </nav>
          <div className="topbar-actions">
            <div className={`source-pill ${offline || analysis?.meta?.degraded ? "source-muted" : ""}`}>
              <span className="status-dot" />
              {offline ? "Offline mode" : "Resilient API"}
            </div>
            <label className="switch-label" htmlFor="offline-switch">
              <span>Offline</span>
              <button id="offline-switch" className={`switch ${offline ? "on" : ""}`} type="button" role="switch" aria-checked={offline} aria-label="Toggle offline mode" onClick={toggleOffline}>
                <span />
              </button>
            </label>
          </div>
        </div>
      </header>

      <main className="main-content">
        {view === "analyzer" ? (
          <AnalyzerPage
            analysis={analysis}
            slug={slug}
            setSlug={setSlug}
            token={token}
            setToken={setToken}
            onAnalyze={analyze}
            loading={loading}
            error={error}
            onCompare={() => navigate("compare")}
          />
        ) : (
          <ComparePage
            repositories={compareSlugs}
            updateRepository={updateComparison}
            addRepository={() => setCompareSlugs((items) => items.length < 4 ? [...items, ""] : items)}
            removeRepository={(index) => setCompareSlugs((items) => items.filter((_, itemIndex) => itemIndex !== index))}
            result={comparison}
            windowSize={windowSize}
            setWindowSize={setWindowSize}
            onCompare={() => runComparison(offline)}
            loading={loading}
            error={error}
          />
        )}
        <footer className="page-footer">
          <span>RepoPulse</span>
          <span>GitHub snapshots are indicators, not a security or quality certification.</span>
          <a href="/openapi.yaml">OpenAPI</a>
        </footer>
      </main>
    </div>
  );
}

function AnalyzerPage({ analysis, slug, setSlug, token, setToken, onAnalyze, loading, error, onCompare }) {
  const weekly = analysis?.activity?.weeklyCommits || [];
  const maxCommits = Math.max(1, ...weekly.map((item) => item.count));
  const languageTotal = analysis?.languages?.reduce((sum, language) => sum + language.percentage, 0) || 0;
  return (
    <>
      <section className="page-heading">
        <div>
          <div className="eyebrow">REPOSITORY INTELLIGENCE</div>
          <h1>Understand the health behind the stars.</h1>
          <p>Activity, maintainability signals, dependencies, and security advisories in one place.</p>
        </div>
        <a className="text-link" href="https://docs.github.com/en/rest" target="_blank" rel="noreferrer">Data from GitHub REST API <span aria-hidden="true">↗</span></a>
      </section>

      <section className="search-panel panel" aria-label="Repository lookup">
        <form className="search-form" onSubmit={(event) => { event.preventDefault(); onAnalyze(); }}>
          <label className="field repo-field">
            <span>GitHub repository</span>
            <div className="input-wrap">
              <span className="input-prefix" aria-hidden="true">⌕</span>
              <input value={slug} onChange={(event) => setSlug(event.target.value)} placeholder="owner/repository" autoComplete="off" aria-describedby="repo-hint" />
            </div>
            <small id="repo-hint">Use the owner/repository format, for example expressjs/express.</small>
          </label>
          <label className="field token-field">
            <span>GitHub token <em>optional</em></span>
            <input type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Request-only, never saved" autoComplete="off" />
            <small>Prefer a server-side GITHUB_TOKEN for deployments.</small>
          </label>
          <button className="button primary analyze-button" type="submit" disabled={loading}>
            {loading ? <span className="spinner" /> : <SearchIcon />}
            {loading ? "Analyzing…" : "Analyze repository"}
          </button>
        </form>
        <div className="search-bottom">
          <div className="preset-list">
            <span>Try a repository</span>
            {["tiangolo/fastapi", "expressjs/express", "facebook/react"].map((preset) => (
              <button key={preset} type="button" className="chip" onClick={() => { setSlug(preset); onAnalyze(preset); }}>{preset}</button>
            ))}
          </div>
          <button type="button" className="button subtle compare-shortcut" onClick={onCompare}>Compare repositories <span aria-hidden="true">→</span></button>
        </div>
      </section>

      {error && <div className="inline-alert error-alert" role="alert"><strong>Request failed</strong><span>{error}</span></div>}
      {analysis && (
        <>
          <SourceBanner meta={analysis.meta} />
          {analysis.alerts.length > 0 && (
            <section className="alerts-stack" aria-label="Repository alerts">
              {analysis.alerts.map((alert) => <Alert key={alert.code} alert={alert} />)}
            </section>
          )}
          <section className="overview-grid">
            <article className="panel repository-card">
              <div className="repo-heading">
                <div className="repo-monogram">{(analysis.repository.owner || "R").slice(0, 1).toUpperCase()}</div>
                <div className="repo-title-block">
                  <div className="repo-title-row">
                    <h2>{analysis.repository.fullName}</h2>
                    <span className={`tag ${analysis.repository.private ? "tag-warning" : ""}`}>{analysis.repository.private === null ? "Sample" : analysis.repository.private ? "Private" : "Public"}</span>
                    {analysis.repository.license && <span className="tag">{analysis.repository.license}</span>}
                  </div>
                  <p>{analysis.repository.description || "No repository description provided."}</p>
                </div>
              </div>
              <div className="stat-grid">
                <StatCard label="Stars" value={formatNumber(analysis.stats.stars)} icon={<StarIcon />} />
                <StatCard label="Forks" value={formatNumber(analysis.stats.forks)} icon={<ForkIcon />} />
                <StatCard label="Watchers" value={formatNumber(analysis.stats.watchers)} hint="GitHub stargazers" icon={<EyeIcon />} />
                <StatCard label="Open issues" value={formatNumber(analysis.stats.openIssues)} hint="Includes open PRs" icon={<IssueIcon />} warning={analysis.stats.openIssues > 50} />
              </div>
              <div className="repo-footnote">
                <span>Default branch <strong>{analysis.repository.defaultBranch || "—"}</strong></span>
                <span>Updated <strong>{dateLabel(analysis.repository.updatedAt)}</strong></span>
                {safeExternalUrl(analysis.repository.htmlUrl) && <a href={safeExternalUrl(analysis.repository.htmlUrl)} target="_blank" rel="noreferrer">View on GitHub ↗</a>}
              </div>
            </article>

            <article className="panel health-card">
              <div className="card-title-row">
                <div><div className="eyebrow">COMPOSITE INDICATOR</div><h2>Repository health</h2></div>
                {analysis.health.grade && <span className={`grade grade-${analysis.health.grade}`}>Grade {analysis.health.grade}</span>}
              </div>
              <div className="score-display">
                <div className="score-ring" style={{ "--score": analysis.health.score ?? 0 }}>
                  <div><strong>{analysis.health.score ?? "—"}</strong><span>/ 100</span></div>
                </div>
                <div className="score-caption"><strong>{analysis.health.score === null ? "Insufficient data" : analysis.health.score >= 80 ? "Healthy signals" : analysis.health.score >= 60 ? "Room to improve" : "Needs attention"}</strong><span>Heuristic; not a certification</span></div>
              </div>
              <div className="component-list">
                <ScoreRow label="Commit activity" value={analysis.health.components.activity} detail={analysis.activity.daysSinceLastCommit === null ? "No latest commit data" : `${analysis.activity.daysSinceLastCommit} days since latest commit`} />
                <ScoreRow label="Test infrastructure" value={analysis.health.components.tests} detail={analysis.artifacts.testsDetected === null ? "Detection incomplete" : analysis.artifacts.testsDetected ? "Signals detected" : "No known test signals"} />
                <ScoreRow label="Issue backlog" value={analysis.health.components.backlog} detail={analysis.stats.openIssues === null ? "Unavailable" : `${formatNumber(analysis.stats.openIssues)} open`} />
                <ScoreRow label="Dependency hygiene" value={analysis.health.components.dependencyHygiene} detail={analysis.dependencies.scanStatus === "complete" ? `${analysis.dependencies.vulnerabilities.length} advisories found` : "Scan incomplete or unavailable"} />
              </div>
            </article>
          </section>

          <section className="detail-grid">
            <article className="panel activity-card">
              <div className="section-heading">
                <div><div className="eyebrow">MAINTAINER SIGNALS</div><h2>Contributor activity</h2><p>Recent commits and top contributors from GitHub.</p></div>
                <div className="activity-total">{analysis.activity.commits90d === null ? "—" : formatNumber(analysis.activity.commits90d)}<small>commits / 90 days{analysis.activity.commitsSampled ? " · sample capped" : ""}</small></div>
              </div>
              <div className="bar-chart" role="img" aria-label="Weekly commits over the last 13 weeks">
                {weekly.map((week, index) => (
                  <div className="bar-column" key={`${week.weekStart}-${index}`} title={`${formatNumber(week.count)} commits`}>
                    <span className="bar-value">{week.count || ""}</span>
                    <div className={`bar ${index === weekly.length - 1 ? "bar-current" : ""}`} style={{ height: `${Math.max(3, week.count / maxCommits * 100)}%` }} />
                  </div>
                ))}
              </div>
              <div className="chart-axis"><span>13 weeks ago</span><span>Latest week</span></div>
              <div className="subsection-title">Top contributors <span>Contribution counts are lifetime totals.</span></div>
              {analysis.activity.contributors.length ? (
                <div className="contributor-list">
                  {analysis.activity.contributors.slice(0, 5).map((contributor, index) => (
                    <div className="contributor-row" key={`${contributor.login}-${index}`}>
                      <span className="contributor-avatar">{contributor.login.slice(0, 1).toUpperCase()}</span>
                      <span className="contributor-name">{contributor.login}</span>
                      <span className="contributor-count">{formatNumber(contributor.contributions)} commits</span>
                    </div>
                  ))}
                </div>
              ) : <EmptyState>No contributor totals are available for this response.</EmptyState>}
            </article>

            <article className="panel language-card">
              <div className="section-heading">
                <div><div className="eyebrow">CODE COMPOSITION</div><h2>Languages &amp; structure</h2><p>Language byte counts from GitHub.</p></div>
              </div>
              {analysis.languages.length ? (
                <>
                  <div className="language-bar" aria-label={`Language distribution, total ${percent(languageTotal)}`}>
                    {analysis.languages.slice(0, 8).map((language, index) => <span key={language.name} style={{ width: `${language.percentage}%` }} className={`language-segment color-${index % 6}`} title={`${language.name}: ${percent(language.percentage)}`} />)}
                  </div>
                  <div className="language-list">
                    {analysis.languages.slice(0, 8).map((language, index) => (
                      <div className="language-row" key={language.name}>
                        <span className={`language-dot color-${index % 6}`} />
                        <span>{language.name}</span><strong>{percent(language.percentage)}</strong>
                      </div>
                    ))}
                  </div>
                </>
              ) : <EmptyState>Language information is unavailable.</EmptyState>}
              <div className="subsection-title artifacts-title">Repository signals</div>
              <div className="artifact-pills">
                <span className={`artifact-pill ${analysis.artifacts.testsDetected ? "positive" : analysis.artifacts.testsDetected === false ? "caution" : ""}`}>
                  {analysis.artifacts.testsDetected === null ? "Test detection unknown" : analysis.artifacts.testsDetected ? "Tests detected" : "No tests detected"}
                </span>
                {analysis.artifacts.manifests.map((manifest) => <span className="artifact-pill" key={manifest}>{manifest}</span>)}
                {!analysis.artifacts.manifests.length && <span className="artifact-pill muted">No supported manifest found</span>}
              </div>
              {!!analysis.artifacts.testSignals?.length && <div className="signal-note">Signals: {analysis.artifacts.testSignals.slice(0, 4).join(", ")}</div>}
            </article>
          </section>

          <section className="panel dependencies-panel">
            <div className="section-heading">
              <div><div className="eyebrow">OSV.DEV · VERSION-BASED LOOKUP</div><h2>Dependency security indicators</h2><p>Only dependencies with supported exact versions can be queried; unavailable scans are shown as unknown.</p></div>
              <span className={`scan-status ${analysis.dependencies.scanStatus === "complete" ? "positive" : ""}`}>{analysis.dependencies.scanStatus}</span>
            </div>
            {analysis.dependencies.packages.length ? (
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Package</th><th>Declared version</th><th>Manifest</th><th>Advisories</th><th>Severity</th></tr></thead>
                  <tbody>
                    {analysis.dependencies.packages.slice(0, 50).map((pkg) => {
                      const highest = highestSeverity(pkg.advisories || []);
                      return <tr key={`${pkg.ecosystem}:${pkg.name}`}>
                        <td><span className="package-name">{pkg.name}</span><small>{pkg.ecosystem}</small></td>
                        <td className="mono">{pkg.version}</td>
                        <td className="mono muted-text">{pkg.manifest}</td>
                        <td>{pkg.advisories?.length ? pkg.advisories.map((item) => safeExternalUrl(item.url) ? <a className="advisory-link" key={item.id} href={safeExternalUrl(item.url)} target="_blank" rel="noreferrer">{item.id} ↗</a> : <span className="mono" key={item.id}>{item.id}</span>) : pkg.scanStatus === "scanned" ? <span className="clean-text">No known advisories</span> : <span className="muted-text">Not scanned</span>}</td>
                        <td>{highest ? <span className={`severity severity-${highest.toLowerCase()}`}>{highest}</span> : pkg.scanStatus === "scanned" ? <span className="severity severity-clean">Clean</span> : <span className="muted-text">Unknown</span>}</td>
                      </tr>;
                    })}
                  </tbody>
                </table>
              </div>
            ) : <EmptyState>{analysis.dependencies.scanStatus === "no-manifest" ? "No supported package.json or requirements.txt manifest detected." : "No parsed dependencies are available."}</EmptyState>}
            {analysis.dependencies.packages.length > 50 && <p className="table-note">Showing the first 50 parsed packages.</p>}
            <div className="security-disclaimer">Advisory absence is not proof of safety. OSV coverage depends on the declared package version, ecosystem mapping, and advisory database availability.</div>
          </section>
        </>
      )}
    </>
  );
}

function ComparePage({ repositories, updateRepository, addRepository, removeRepository, result, windowSize, setWindowSize, onCompare, loading, error }) {
  const results = result?.repositories || [];
  const histories = useMemo(() => {
    const spanMs = windowSize === "30d" ? 30 * 86400000 : windowSize === "90d" ? 90 * 86400000 : 365 * 86400000;
    const cutoff = Date.now() - spanMs;
    return results.map((item) => (item.activity.snapshots || []).filter((snapshot) => new Date(snapshot.capturedAt).getTime() >= cutoff));
  }, [results, windowSize]);
  return (
    <>
      <section className="page-heading compare-heading">
        <div><div className="eyebrow">PORTFOLIO VIEW</div><h1>Compare repository signals.</h1><p>Side-by-side health indicators and observed activity across projects.</p></div>
        <div className="window-control" role="group" aria-label="Trend window">
          {["30d", "90d", "1y"].map((item) => <button key={item} className={windowSize === item ? "window-button selected" : "window-button"} onClick={() => setWindowSize(item)}>{item}</button>)}
        </div>
      </section>
      <section className="panel compare-control">
        <div className="comparison-inputs">
          {repositories.map((repository, index) => (
            <label className="field" key={`comparison-${index}`}>
              <span>Repository {index + 1}</span>
              <div className="comparison-input-line">
                <input value={repository} onChange={(event) => updateRepository(index, event.target.value)} placeholder="owner/repository" />
                {repositories.length > 2 && <button className="remove-button" type="button" aria-label={`Remove repository ${index + 1}`} onClick={() => removeRepository(index)}>×</button>}
              </div>
            </label>
          ))}
        </div>
        <div className="comparison-actions">
          <button className="button subtle" type="button" onClick={addRepository} disabled={repositories.length >= 4}>＋ Add repository</button>
          <button className="button primary" type="button" onClick={onCompare} disabled={loading || repositories.length < 2}>{loading ? <span className="spinner" /> : <CompareIcon />}{loading ? "Comparing…" : "Compare repositories"}</button>
        </div>
      </section>
      {error && <div className="inline-alert error-alert" role="alert"><strong>Request failed</strong><span>{error}</span></div>}
      {results.length > 0 && (
        <>
          {results.some((item) => item.meta.degraded) && <div className="inline-alert info-alert"><strong>Degraded data</strong><span>Some values are cached, stale, or mock. See the source labels for each repository.</span></div>}
          <section className="panel table-panel">
            <div className="section-heading"><div><div className="eyebrow">DIAGNOSTIC MATRIX</div><h2>Repository comparison</h2></div><span className="muted-text">{results.length} repositories · {windowSize}</span></div>
            <div className="table-scroll">
              <table className="comparison-table">
                <thead><tr><th>Metric</th>{results.map((item) => <th key={item.repository.fullName}><span className="repo-col-name">{item.repository.fullName}</span><SourceTag source={item.meta.source} /></th>)}</tr></thead>
                <tbody>
                  <CompareRow label="Health score">{results.map((item) => <td key={item.repository.fullName}><span className={`table-score ${item.health.score !== null && item.health.score < 60 ? "negative" : ""}`}>{item.health.score === null ? "—" : `${item.health.score} / 100`}</span></td>)}</CompareRow>
                  <CompareRow label="Stars / forks">{results.map((item) => <td className="mono" key={item.repository.fullName}>{formatNumber(item.stats.stars)} / {formatNumber(item.stats.forks)}</td>)}</CompareRow>
                  <CompareRow label="Open issues">{results.map((item) => <td className={item.stats.openIssues > 50 ? "warning-text mono" : "mono"} key={item.repository.fullName}>{formatNumber(item.stats.openIssues)}</td>)}</CompareRow>
                  <CompareRow label="Commits / 90 days">{results.map((item) => <td className="mono" key={item.repository.fullName}>{formatNumber(item.activity.commits90d)}{item.activity.commitsSampled ? " · sampled" : ""}</td>)}</CompareRow>
                  <CompareRow label="Latest commit">{results.map((item) => <td key={item.repository.fullName}>{item.activity.latestCommitAt ? `${item.activity.daysSinceLastCommit} days ago` : "Unavailable"}</td>)}</CompareRow>
                  <CompareRow label="Tests">{results.map((item) => <td key={item.repository.fullName}>{item.artifacts.testsDetected === null ? <span className="muted-text">Unknown</span> : <span className={item.artifacts.testsDetected ? "clean-text" : "warning-text"}>{item.artifacts.testsDetected ? "Detected" : "Not found"}</span>}</td>)}</CompareRow>
                  <CompareRow label="Critical advisories">{results.map((item) => <td key={item.repository.fullName}>{item.dependencies.scanStatus === "complete" ? item.dependencies.criticalCount : <span className="muted-text">Unknown</span>}</td>)}</CompareRow>
                </tbody>
              </table>
            </div>
          </section>
          <section className="trend-grid">
            <article className="panel trend-card">
              <div className="section-heading"><div><div className="eyebrow">OBSERVED SNAPSHOTS</div><h2>Health score trend</h2><p>Snapshots are recorded on successful live refreshes; no history is invented.</p></div></div>
              <div className="trend-legend">{results.map((item, index) => <span key={item.repository.fullName}><i className={`legend-dot color-${index % 4}`} />{shortName(item.repository.fullName)}</span>)}</div>
              <TrendChart repositories={results} histories={histories} />
            </article>
            <article className="panel trend-card velocity-card">
              <div className="section-heading"><div><div className="eyebrow">MAINTENANCE PRESSURE</div><h2>Commit velocity &amp; backlog</h2><p>Commit activity and open issue signals (not a causal measure).</p></div></div>
              <div className="velocity-list">
                {results.map((item, index) => {
                  const commits = item.activity.commits90d;
                  const ratio = commits === null ? 0 : Math.min(100, commits / Math.max(1, ...results.map((repo) => repo.activity.commits90d || 0)) * 100);
                  return <div className="velocity-item" key={item.repository.fullName}>
                    <div className="velocity-meta"><span>{shortName(item.repository.fullName)}</span><strong>{formatNumber(commits)} commits · {formatNumber(item.stats.openIssues)} issues</strong></div>
                    <div className="velocity-track"><span className={`color-${index % 4}`} style={{ width: `${ratio}%` }} /></div>
                  </div>;
                })}
              </div>
              <div className="recommendation">Highest available score <strong>{bestRepository(results)}</strong></div>
            </article>
          </section>
        </>
      )}
    </>
  );
}

function SourceBanner({ meta }) {
  const title = meta.source === "live" ? "Live analysis complete" : meta.source === "cache" ? "Cached result" : meta.source === "stale" ? "Showing stale cached data" : "Showing a mock sample";
  return (
    <div className={`source-banner source-${meta.source}`} role={meta.degraded ? "alert" : "status"}>
      <div className="source-banner-icon">{meta.source === "live" ? "✓" : meta.source === "cache" ? "◷" : "!"}</div>
      <div className="source-banner-copy"><strong>{title}</strong><span>{meta.fetchedAt ? `Last successful analysis ${dateLabel(meta.fetchedAt)}${meta.cacheAgeSeconds ? ` · cached ${formatNumber(meta.cacheAgeSeconds)}s ago` : ""}` : "No live source is available."}</span>
        {!!meta.warnings?.length && <span>{meta.warnings.join(" ")}</span>}
      </div>
      <SourceTag source={meta.source} />
    </div>
  );
}

function SourceTag({ source }) {
  return <span className={`source-tag source-tag-${source}`}>{source}</span>;
}

function Alert({ alert }) {
  return <div className={`diagnostic-alert alert-${alert.severity}`} role="alert"><span className="alert-icon">{alert.severity === "critical" ? "!" : "↗"}</span><div><strong>{alert.message}</strong><span>{alert.detail}</span></div></div>;
}

function StatCard({ label, value, hint, icon, warning }) {
  return <div className="stat-card"><div className="stat-label"><span>{icon}</span>{label}</div><strong className={warning ? "warning-text" : ""}>{value}</strong>{hint && <small>{hint}</small>}</div>;
}

function ScoreRow({ label, value, detail }) {
  return <div className="score-row"><div className="score-row-label"><span>{label}</span><strong>{percent(value)}</strong></div><div className="score-track"><span style={{ width: `${value ?? 0}%` }} /></div><small>{detail}</small></div>;
}

function EmptyState({ children }) {
  return <div className="empty-state">{children}</div>;
}

function CompareRow({ label, children }) {
  return <tr><th scope="row">{label}</th>{children}</tr>;
}

function TrendChart({ repositories, histories }) {
  const allDates = histories.flat().map((item) => new Date(item.capturedAt).getTime());
  if (!allDates.length) return <div className="trend-empty"><span className="trend-empty-icon">⌁</span><strong>No observed score history yet</strong><p>Run a live analysis now and again later to begin a trend. Cached or mock values are not recorded as observations.</p></div>;
  const minDate = Math.min(...allDates);
  const maxDate = Math.max(...allDates);
  const width = 660;
  const height = 220;
  const colors = ["#087f70", "#dd8b3c", "#6976d7", "#b76572"];
  return <div className="trend-chart-wrap">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Observed repository health scores over time">
      {[0, 25, 50, 75, 100].map((score) => {
        const y = height - (score / 100 * (height - 24)) - 12;
        return <g key={score}><line x1="30" x2={width} y1={y} y2={y} className="chart-grid-line" /><text x="0" y={y + 4} className="chart-label">{score}</text></g>;
      })}
      {repositories.map((repository, repoIndex) => {
        const points = histories[repoIndex].filter((item) => Number.isFinite(item.healthScore)).map((item) => {
          const x = maxDate === minDate ? width / 2 : 30 + ((new Date(item.capturedAt).getTime() - minDate) / (maxDate - minDate)) * (width - 40);
          const y = height - ((item.healthScore / 100) * (height - 24)) - 12;
          return `${x},${y}`;
        });
        return points.length > 0 ? <polyline key={repository.repository.fullName} points={points.join(" ")} fill="none" stroke={colors[repoIndex % colors.length]} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /> : null;
      })}
    </svg>
    <div className="trend-dates"><span>{new Date(minDate).toLocaleDateString()}</span><span>{maxDate === minDate ? "One observation" : new Date(maxDate).toLocaleDateString()}</span></div>
  </div>;
}

function bestRepository(results) {
  const best = results.filter((item) => item.health.score !== null).sort((a, b) => b.health.score - a.health.score)[0];
  return best ? `${best.repository.fullName} (${best.health.score}/100)` : "insufficient data";
}

function highestSeverity(advisories) {
  const order = ["CRITICAL", "HIGH", "MODERATE", "LOW", "UNKNOWN"];
  return order.find((severity) => advisories.some((item) => item.severity === severity)) || null;
}

function shortName(fullName) {
  return fullName.split("/").at(-1) || fullName;
}

function safeExternalUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function PulseIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l3-7 4 14 3-7h4" /></svg>;
}
function SearchIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></svg>; }
function CompareIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16M4 12h16M4 19h16M8 3v4m8 3v4m-8 3v4" /></svg>; }
function StarIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" /></svg>; }
function ForkIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2" /><circle cx="18" cy="19" r="2" /><circle cx="18" cy="5" r="2" /><path d="M6 7v3a4 4 0 0 0 4 4h4a4 4 0 0 1 4 4m0-11v4a4 4 0 0 1-4 4h-1" /></svg>; }
function EyeIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg>; }
function IssueIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v6m0 4h.01" /></svg>; }

export default App;
