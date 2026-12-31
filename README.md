# RepoPulse — GitHub Repository Analyzer

RepoPulse is a full-stack repository-analysis service. Enter a public GitHub
repository to see repository metadata, activity, contributors, languages,
dependency manifests, OSV.dev advisories, diagnostic alerts, and a transparent
health score. Repositories can also be compared side-by-side and their
observed health/activity snapshots plotted over time.

## Architecture decision: Option A — Resilience & Offline Mode

Of the three mutually exclusive architecture options in the assignment, this
project implements **Option A**:

* A bounded in-memory cache with a configurable TTL and least-recently-used
  eviction.
* Offline mode returns a cached result immediately, even when its TTL has
  elapsed.
* On live upstream failures, RepoPulse serves the last successful result as
  stale data when available. If there is no prior result, it returns an
  explicitly labeled mock sample instead of disguising invented values as
  live GitHub data.
* The response's `meta.source`, `meta.degraded`, `meta.warnings`,
  `meta.fetchedAt`, and `meta.cacheAgeSeconds` make that degradation visible.
* Network calls have timeouts, optional integrations can fail independently,
  and only a successful GitHub analysis refreshes the cache.

This is the best fit because GitHub rate limits, temporary connectivity issues,
and offline use are explicit project requirements. Option B (a separate
structured-logging/metrics/SLO and health/readiness feature set) is not
implemented as the selected architecture. Option C is not selected as the
architecture either: its score formula and missing-data handling are still
provided because those are explicitly required product features, not a second
architecture option. The score is a heuristic, not a claim about code
correctness or security.

## Features

* Analyze `owner/repository` using GitHub's REST API with an optional
  `GITHUB_TOKEN` environment variable or an in-memory token supplied with an
  individual request.
* Report stars, forks, watchers, open issues, description, license, default
  branch, latest commit, recent commit cadence, top contributors, and language
  byte distribution.
* Detect test-related paths and parse `package.json` and `requirements.txt`
  (including dependency ranges). Scan dependencies with declared exact versions
  in batches against OSV.dev when that service is reachable.
* Display the required conditional alerts for an old latest commit, more than
  50 open issues, missing test signals, and multiple critical advisories.
* Compare up to four repositories, inspect commit velocity, and view observed
  health-score snapshots. Snapshots are process-local and are lost on restart;
  they are not fabricated when historical observations do not exist.
* Switch the UI to offline mode. It asks for cached data only and shows the
  mock sample with a clear label when the repository has no cache entry.
* Use the API directly with Postman or any HTTP client.

## Stack and boundaries

* **Frontend:** React, Vite, accessible HTML controls, and plain CSS. The
  charts are small native SVG/CSS visualizations (no charting dependency).
* **Backend:** Node.js built-in HTTP, fetch, filesystem, and crypto APIs. There
  is no Express/database requirement and no third-party library in backend
  analysis, caching, parsing, or score logic.
* **Tests:** Jest for the service and deterministic core logic.
* **Delivery:** Docker multi-stage image, Docker Compose, and GitHub Actions
  CI/deploy workflow for AWS EC2.

The browser never calls GitHub or OSV directly. It sends its optional
`X-GitHub-Token` header to the same-origin service; the server uses that value
only for upstream GitHub requests and does not persist or log it. Prefer
`GITHUB_TOKEN` on the server for shared deployments. Do not expose a server
token to an untrusted public frontend; use HTTPS and an authenticated or
trusted deployment boundary if exposing this service beyond a local/demo
environment.

## Requirements

* Node.js 20.19 or newer (or 22.12+) and npm.
* For live analysis, network access to `api.github.com` and optionally
  `api.osv.dev`. No token is required for public repositories, though a token
  raises GitHub's authenticated rate limit.
* A token should be a fine-grained, read-only token with access only to the
  repositories the service is intended to analyze. Public repository access
  can use a token with no repository permissions.

## Run locally

```sh
npm install
# Optional: export a read-only token in your shell; never commit a real token.
export GITHUB_TOKEN=your_read_only_token
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The development command
starts the API on port 8080 and Vite on port 5173; Vite proxies `/api` to the
service. For a production-like local run, use:

```sh
npm run build
npm start
```

The Node service serves the compiled UI and API on port **8080** by default.
Set `HOST`, `PORT`, `CACHE_TTL_SECONDS`, `CACHE_MAX_ENTRIES`, and `GITHUB_TOKEN`
in the environment to configure it. It binds to localhost by default; set
`HOST=0.0.0.0` only when intentionally exposing it from a container. No `.env`
loader is included in the Node service; Docker Compose reads `.env` to
configure the container. Export variables in your shell or use your
deployment platform's secret management.

## Docker and Compose

For local testing, Compose builds the image and publishes the app on
`127.0.0.1:8080` only:

```sh
cp .env.example .env
# Optionally edit .env and set GITHUB_TOKEN for authenticated GitHub requests.
docker compose up --build -d
docker compose logs -f repopulse
# Stop and remove the container:
docker compose down
```

The host bind address is loopback by default. Change `APP_BIND_ADDRESS` in
`.env` only when intentionally exposing the service. The image builds the
frontend in a Node build stage and copies only production assets and source
into the runtime stage. The container listens on port 8080.

## AWS EC2 deployment

The GitHub Actions workflow runs verification for pushes and pull requests.
It deploys automatically after a successful push to the repository's default
branch; `workflow_dispatch` can deploy the trusted `develop` branch to testing.
Deployment uses a repository-scoped GitHub Actions self-hosted runner on EC2;
the runner builds and starts the Compose project locally. The deployment job
does not call AWS APIs, use ECR, or require inbound SSH. The runner setup,
security restrictions, and EC2 prerequisites are in
[`docs/aws-ec2-deployment.md`](./docs/aws-ec2-deployment.md).

The Compose mapping binds port 8080 to EC2 loopback by default, so the first
deployment is not exposed directly to the internet. Use an HTTPS reverse
proxy/load balancer with authentication or other access controls before
making this unauthenticated analyzer public. Put a read-only `GITHUB_TOKEN`
in the EC2 deployment directory's `.env` file if desired; the workflow
preserves that file across deployments.

## API usage

The OpenAPI 3.1 contract is in [`openapi.yaml`](./openapi.yaml).

Analyze (same response shape for GET and POST):

```sh
curl 'http://localhost:8080/api/repositories/expressjs/express'
curl -X POST http://localhost:8080/api/analyze \
  -H 'Content-Type: application/json' \
  -d '{"repository":"expressjs/express","offline":false}'
```

Compare:

```sh
curl -X POST http://localhost:8080/api/compare \
  -H 'Content-Type: application/json' \
  -d '{"repositories":["expressjs/express","facebook/react"],"window":"90d"}'
```

Use an optional request-only token with `-H 'X-GitHub-Token: …'`. The offline
flag is supported by both analysis routes and comparison entries. Invalid
repository identifiers receive `400`; network/upstream failure is represented
in the successful degraded analysis payload so clients can still render the
cached/mock result.

### Analysis response (summary)

`repository` contains GitHub identity and metadata; `stats` contains the
requested repository counters; `activity` has latest commit, recent weekly
counts, contributors, and retained observed snapshots; `languages`,
`artifacts`, and `dependencies` carry parsed source data. `health` contains a
0–100 score, grade, named component scores, and the formula version. `alerts`
is a list of `{code, severity, message, detail}` objects. `meta` describes
whether values came from live API, fresh cache, stale cache, or mock data.

Missing optional data stays `null`, empty, or explicitly marked unavailable;
it is never silently replaced with a reassuring value. GitHub's `watchers`
counter maps to `stargazers_count` (GitHub's watch subscriptions are not
returned as that field); `subscribers_count` is returned separately as
`subscribers`. Open issues uses GitHub's `open_issues_count`, which includes
open pull requests and is labeled as a GitHub-provided count.

## Health score

The deterministic score is a weighted heuristic:

| Component | Weight | Basis |
|---|---:|---|
| Activity | 35% | Time since latest default-branch commit; full credit through 30 days, then linearly declines to zero at 180 days |
| Test signals | 25% | 100 when conventional test paths or test configuration are detected; otherwise 0 |
| Issue backlog | 20% | 100 through 10 open issues, then declines linearly to 0 at 100 |
| Dependency hygiene | 20% | Starts at 100; subtracts 25 per critical, 12 per high, 5 per moderate and 2 per low advisory, floored at 0 |

Unavailable components are omitted and remaining weights are proportionally
renormalized. If no component can be computed, the score is `null`. The letter
grade is A (90+), B (80–89), C (70–79), D (60–69), or F (below 60).
Dependency hygiene is unknown if the manifest or OSV scan could not be
completed; it is not interpreted as "no vulnerabilities." These figures are
indicators for triage only. They are sensitive to repository size, ecosystem,
release model, and API coverage and must not be used as a security certification
or maintainer ranking.

## Resilience and data trust

The service's cache is process memory, bounded by `CACHE_MAX_ENTRIES`, and
expires after `CACHE_TTL_SECONDS` (default: 15 minutes). Cache entries are
keyed by normalized repository name, not by the supplied token. Secrets are
not stored with results. A live request refreshes the result only after
GitHub-backed analysis completes; optional OSV failure is represented as
unknown scan coverage. A failed live request uses stale data if present, or a
marked demo-shaped mock response otherwise. Offline mode does not attempt
upstream calls. Restarting or scaling to multiple instances starts with empty
caches; sticky sessions/shared cache are intentionally not claimed.

GitHub metadata, commit and contributor results are snapshots from separate
endpoints and can have different update times, pagination limits, or API
visibility. Recent commit counts are capped at 300 and are labeled as sampled
when the cap is reached. The language endpoint reports bytes by language, not
semantic quality. Repository content and dependency manifests are untrusted
input: the parser treats them as text/JSON, imposes response/dependency limits,
and does not execute repository code. OSV checks are version-specific and
depend on advisory database availability and ecosystem/package-name mapping;
no result is not proof of safety.

## Tests and checks

```sh
npm test
npm run build
```

Tests cover score math and unknown inputs, dependency manifest parsing,
repository-name validation, cache TTL/stale behavior, and fallback semantics.
The GitHub Actions workflow runs the dependency audit, tests, production
frontend build, and Docker image build on pull requests and pushes. On the
default branch it deploys the production Compose project using the
self-hosted runner. A manual run from `develop` deploys the isolated testing
project; arbitrary branches are intentionally excluded from the runner. The
branch restriction is documented in
[`docs/aws-ec2-deployment.md`](./docs/aws-ec2-deployment.md).

## Design and operational notes

See [`docs/design-patterns.md`](./docs/design-patterns.md) for the service
boundaries and patterns, and [`docs/sequence.drawio`](./docs/sequence.drawio)
for an editable diagrams.net sequence diagram. The service deliberately does
not implement HATEOAS links, a database, persistent historical analytics,
server-side user accounts, or Option B's metrics/SLO/health-readiness system;
these are outside the selected option and the no-database constraint.
