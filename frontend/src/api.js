async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

export function analyzeRepository(repository, { offline, token }) {
  return request("/api/analyze", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { "X-GitHub-Token": token } : {}),
    },
    body: JSON.stringify({ repository, offline }),
  });
}

export function compareRepositories(repositories, { offline, window, token }) {
  return request("/api/compare", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { "X-GitHub-Token": token } : {}),
    },
    body: JSON.stringify({ repositories, offline, window }),
  });
}
