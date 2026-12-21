const DEFAULT_BASE_URL = 'https://sonarcloud.io';

async function defaultFetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Sonar API error ${response.status} for ${url}`);
  return response.json();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scopeQuery({ pullRequest, branch } = {}) {
  const parts = [];
  if (pullRequest !== undefined && pullRequest !== null) parts.push(`pullRequest=${encodeURIComponent(pullRequest)}`);
  if (branch !== undefined && branch !== null) parts.push(`branch=${encodeURIComponent(branch)}`);
  return parts.length > 0 ? `&${parts.join('&')}` : '';
}

function filePathOf(component) {
  if (typeof component !== 'string') return '';
  const index = component.indexOf(':');
  return index === -1 ? component : component.slice(index + 1);
}

export function createSonar({ baseUrl = DEFAULT_BASE_URL, fetchJson } = {}) {
  const getJson = fetchJson ?? defaultFetchJson;

  async function listIssues(projectKey, options = {}) {
    const url = `${baseUrl}/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=500${scopeQuery(options)}`;
    const payload = await getJson(url);
    const issues = Array.isArray(payload?.issues) ? payload.issues : [];
    return issues.map((issue) => ({
      key: issue.key,
      rule: issue.rule,
      severity: issue.severity,
      type: issue.type,
      file: filePathOf(issue.component),
      line: issue.textRange?.startLine ?? null,
      message: issue.message,
    }));
  }

  async function gate(projectKey, options = {}) {
    const url = `${baseUrl}/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}${scopeQuery(options)}`;
    const payload = await getJson(url);
    const projectStatus = payload?.projectStatus ?? {};
    const conditions = Array.isArray(projectStatus.conditions) ? projectStatus.conditions : [];
    return {
      status: projectStatus.status ?? null,
      conditions: conditions.map((condition) => ({
        metric: condition.metricKey,
        status: condition.status,
        actual: condition.actualValue,
        threshold: condition.threshold,
      })),
    };
  }

  async function analysedCommit(projectKey, options = {}) {
    // project_analyses/search ignores pullRequest and answers for the main branch, so a pull request's
    // analysed commit has to come from project_pull_requests/list (verified against SonarQube Cloud).
    if (options.pullRequest !== undefined && options.pullRequest !== null) {
      const payload = await getJson(`${baseUrl}/api/project_pull_requests/list?project=${encodeURIComponent(projectKey)}`);
      const list = Array.isArray(payload?.pullRequests) ? payload.pullRequests : [];
      const match = list.find((pr) => String(pr.key) === String(options.pullRequest));
      return match?.commit?.sha ?? null;
    }
    const url = `${baseUrl}/api/project_analyses/search?project=${encodeURIComponent(projectKey)}${scopeQuery(options)}`;
    const payload = await getJson(url);
    const analyses = Array.isArray(payload?.analyses) ? payload.analyses : [];
    return analyses[0]?.revision ?? null;
  }

  async function waitForCommit(projectKey, sha, { pullRequest, branch, timeoutMs = 600000, intervalMs = 15000, sleep: sleepFn = sleep } = {}) {
    let waited = 0;
    for (;;) {
      // A network blip must not cost the job: treat it as "not analysed yet" and keep polling.
      const revision = await analysedCommit(projectKey, { pullRequest, branch }).catch(() => null);
      if (revision === sha) return true;
      if (waited >= timeoutMs) return false;
      await sleepFn(intervalMs);
      waited += intervalMs;
    }
  }

  return { listIssues, gate, analysedCommit, waitForCommit };
}