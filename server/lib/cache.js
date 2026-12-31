class MemoryCache {
  constructor({ ttlMs = 15 * 60 * 1000, maxEntries = 100, maxSnapshots = 50, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.maxSnapshots = maxSnapshots;
    this.now = now;
    this.entries = new Map();
    this.histories = new Map();
  }

  set(key, value) {
    this.entries.delete(key);
    this.entries.set(key, { value, storedAt: this.now() });
    while (this.entries.size > this.maxEntries) {
      const evictedKey = this.entries.keys().next().value;
      this.entries.delete(evictedKey);
      this.histories.delete(evictedKey);
    }
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry || this.now() - entry.storedAt > this.ttlMs) return null;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { value: entry.value, ageMs: Math.max(0, this.now() - entry.storedAt) };
  }

  getStale(key) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    return { value: entry.value, ageMs: Math.max(0, this.now() - entry.storedAt) };
  }

  recordSnapshot(key, snapshot) {
    const history = this.histories.get(key) || [];
    if (history.at(-1)?.capturedAt !== snapshot.capturedAt) history.push(snapshot);
    while (history.length > this.maxSnapshots) history.shift();
    this.histories.delete(key);
    this.histories.set(key, history);
    while (this.histories.size > this.maxEntries) {
      this.histories.delete(this.histories.keys().next().value);
    }
  }

  getSnapshots(key, window = "1y") {
    const history = this.histories.get(key) || [];
    const spanMs = window === "30d" ? 30 * 86400000 : window === "90d" ? 90 * 86400000 : 365 * 86400000;
    const cutoff = this.now() - spanMs;
    return history.filter((item) => new Date(item.capturedAt).getTime() >= cutoff);
  }
}

module.exports = { MemoryCache };
