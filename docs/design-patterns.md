# Design patterns and component boundaries

## Selected pattern: resilient provider + cache-aside

`AnalysisService` owns request orchestration. It checks `MemoryCache` before
calling the `GitHubProvider`; successful analyses refresh the cache and add a
bounded process-local observation. On failure it asks the cache for the last
successful value and marks that copy stale. If no value exists, it uses the
clearly labeled demo provider. This keeps outage policy in one place rather
than scattering fallback behavior throughout the UI.

## Dependency boundaries

* `server/lib/github.js` is the network adapter for GitHub and OSV. It owns
  HTTP timeouts, response limits, authentication headers and upstream status
  errors.
* `server/lib/analyzer.js` contains pure input parsing, health calculations,
  alert derivation, and analysis assembly. It does not own HTTP transport.
* `server/lib/cache.js` is a bounded TTL/LRU in-memory cache and snapshot
  history. It stores analysis responses, never credentials.
* `server/lib/mock.js` supplies a deterministic offline sample and marks it as
  mock. The demo data is presentation/development data, not a claim about an
  arbitrary repository.
* `server/index.js` is the HTTP composition root: validates requests, wires
  services, serves the SPA and maps errors to HTTP responses.
* `frontend/src/api.js` is the browser's same-origin API adapter; components
  render response data and do not call upstream providers.

## Patterns applied

* **Adapter:** GitHub and OSV REST APIs are normalized to the application's
  analysis model.
* **Cache-aside / stale-if-error:** analysis checks cache first and preserves
  stale results on upstream errors.
* **Strategy:** live, offline-cache and mock paths are distinct, visible
  response sources rather than hidden defaults.
* **Pure functions:** manifest parsing, validation, scores, grades, and alert
  rules are deterministic and directly testable.
* **Composition root:** dependencies are constructed once and injected into
  the HTTP handler, making upstream calls replaceable in tests.

## Operational limits and security

There is deliberately no database or distributed cache. Each process owns its
own TTL cache and at most 50 observed snapshots per repository; restart or
horizontal scaling loses or partitions these values. The maximum response
size, commit sample, number of dependencies sent to OSV, comparison size and
network timeout are bounded. Upstream text and JSON are parsed as data only.
Tokens are request-scoped, are not part of cache keys, and are not written to
logs or browser storage. A publicly reachable deployment needs HTTPS and an
access-control boundary; this demo does not authenticate users or encrypt
client-submitted tokens in transit/storage.

## Deliberate non-goals

Option B's SLOs, metrics and readiness endpoints are not implemented. Option
C is not the selected architecture, although the product's required health
score includes explicit unknown handling and its methodology is documented in
the README. HATEOAS, a persistent trend database and private repository
permissions beyond the configured token are also not claimed.
