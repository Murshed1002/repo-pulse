const { MemoryCache } = require("./cache");

describe("MemoryCache", () => {
  test("returns fresh values within TTL and marks expired entries stale", () => {
    let now = 1000;
    const cache = new MemoryCache({ ttlMs: 100, now: () => now });
    cache.set("repo", { value: 1 });
    now += 80;
    expect(cache.get("repo")).toMatchObject({ value: { value: 1 }, ageMs: 80 });
    now += 30;
    expect(cache.get("repo")).toBeNull();
    expect(cache.getStale("repo")).toMatchObject({ value: { value: 1 }, ageMs: 110 });
  });

  test("evicts least recently used values and their bounded history", () => {
    const cache = new MemoryCache({ maxEntries: 2, now: () => 1000 });
    cache.set("a", 1);
    cache.recordSnapshot("a", { capturedAt: "2026-01-01T00:00:00.000Z" });
    cache.set("b", 2);
    cache.get("a");
    cache.set("c", 3);
    expect(cache.getStale("b")).toBeNull();
    expect(cache.getSnapshots("b")).toEqual([]);
    expect(cache.getStale("a").value).toBe(1);
    expect(cache.getStale("c").value).toBe(3);
  });

  test("keeps history bounded and filters it by the requested window", () => {
    const now = Date.parse("2026-12-26T00:00:00.000Z");
    const cache = new MemoryCache({ maxSnapshots: 2, now: () => now });
    cache.recordSnapshot("repo", { capturedAt: "2026-07-01T00:00:00.000Z" });
    cache.recordSnapshot("repo", { capturedAt: "2026-10-01T00:00:00.000Z" });
    cache.recordSnapshot("repo", { capturedAt: "2026-12-01T00:00:00.000Z" });
    expect(cache.getSnapshots("repo", "90d")).toHaveLength(2);
    expect(cache.getSnapshots("repo", "30d")).toHaveLength(1);
    expect(cache.getSnapshots("repo", "1y")).toHaveLength(2);
  });
});
