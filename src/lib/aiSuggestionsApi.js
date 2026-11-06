const ENDPOINT = "/api/ai-suggestions";

async function parse(response) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    // fall through with null body
  }
  if (response.ok && (body === null || typeof body !== "object")) {
    const error = new Error("The server returned an unreadable response.");
    error.status = "bad_response";
    error.httpStatus = response.status;
    throw error;
  }
  if (!response.ok || body?.success === false) {
    const error = new Error(body?.message || `Request failed (${response.status})`);
    error.status = body?.status || "";
    error.httpStatus = response.status;
    throw error;
  }
  return body || {};
}

export async function fetchSuggestions(moduleId, projectId) {
  const query = new URLSearchParams({ action: "get", module: moduleId, projectId });
  return parse(await fetch(`${ENDPOINT}?${query}`));
}

async function post(payload) {
  return parse(
    await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })
  );
}

export function generateSuggestions(moduleId, project) {
  return post({
    action: "generate",
    module: moduleId,
    projectId: project.projectId,
    projectUrl: project.projectUrl,
    projectName: project.projectName,
  });
}

export function updateRecommendationStatus(analysisId, recommendationId, status) {
  return post({ action: "status", analysisId, recommendationId, status });
}
