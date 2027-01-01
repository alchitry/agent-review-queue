// GitHub REST & Git Data API client for custom refs (refs/review/*).

import {
  buildRemoteRefPath,
  buildReworkCommitMessage,
  encodePathSegments,
  encodeRefPath,
  getTrailer,
  isReworkNoteCommit,
  isSensitiveBuildFile,
  mapGitHubFileStatus,
  matchingRefQueryPath,
  normalizePrefix,
  parseStateAndSlug,
  splitCommitMessage,
} from './parser.js';
import { getCachedCommit, getToken, putCachedCommit } from './storage.js';

const API_BASE = 'https://api.github.com';
const MAX_INLINE_FILE_BYTES = 1_500_000;

export class GitHubApiError extends Error {
  constructor(message, { status = 0, code = '', rateLimit = null } = {}) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.code = code;
    this.rateLimit = rateLimit;
  }
}

export const apiState = {
  rateLimit: null,
  authenticatedUser: null,
};

const repoInfoCache = new Map();
const treeCache = new Map();
const compareCache = new Map();

function buildHeaders(url, extra = {}, tokenOverride = undefined) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra,
  };
  const token = tokenOverride !== undefined ? String(tokenOverride || '').trim() : getToken();
  if (token) {
    try {
      if (new URL(url).origin === new URL(API_BASE).origin) {
        headers.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Never attach credentials to malformed URLs
    }
  }
  return headers;
}

function captureRateLimit(res) {
  const limit = Number(res.headers.get('x-ratelimit-limit'));
  const remaining = Number(res.headers.get('x-ratelimit-remaining'));
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (!Number.isNaN(limit) && limit > 0) {
    apiState.rateLimit = { limit, remaining, reset };
  }
}

function parseNextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const m = /<([^>]+)>;\s*rel="next"/.exec(part.trim());
    if (m) return m[1];
  }
  return null;
}

async function ghRequest(pathOrUrl, { method = 'GET', body = undefined, signal = undefined, tokenOverride = undefined } = {}) {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${API_BASE}${pathOrUrl}`;
  const headers = buildHeaders(url, body !== undefined ? { 'Content-Type': 'application/json' } : {}, tokenOverride);
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
    cache: 'no-store',
  });

  captureRateLimit(res);

  if (res.status === 204) {
    return { data: null, res };
  }

  let data = null;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await res.json().catch(() => null);
  } else {
    data = await res.text().catch(() => '');
  }

  if (!res.ok) {
    const apiMsg = data && typeof data === 'object' && data.message ? data.message : `GitHub API error (${res.status})`;
    const isRateLimit = res.status === 403 && apiState.rateLimit && apiState.rateLimit.remaining === 0;
    const friendly = isRateLimit
      ? 'GitHub API rate limit reached. Add a GitHub token in Settings for 5,000 requests/hour.'
      : res.status === 401
        ? 'GitHub token was rejected (401 Unauthorized). Check or update your token in Settings.'
        : res.status === 404
          ? `${apiMsg} (If this repository is private, add a GitHub token with Contents access in Settings.)`
          : apiMsg;
    throw new GitHubApiError(friendly, {
      status: res.status,
      code: isRateLimit ? 'RATE_LIMIT' : '',
      rateLimit: apiState.rateLimit,
    });
  }

  return { data, res };
}

export function clearMemoryCaches() {
  repoInfoCache.clear();
  treeCache.clear();
  compareCache.clear();
}

export async function verifyToken(candidateToken = undefined, signal = undefined) {
  const token = candidateToken !== undefined ? String(candidateToken || '').trim() : getToken();
  if (!token) {
    if (candidateToken === undefined) {
      apiState.authenticatedUser = null;
    }
    return null;
  }
  const { data } = await ghRequest('/user', { signal, tokenOverride: token });
  const user = {
    login: data.login,
    name: data.name || data.login,
    avatarUrl: data.avatar_url || '',
  };
  apiState.authenticatedUser = user;
  return user;
}

export async function fetchRepoInfo(owner, repo, { force = false, signal } = {}) {
  const key = `${owner}/${repo}`.toLowerCase();
  if (!force && repoInfoCache.has(key)) {
    return repoInfoCache.get(key);
  }
  const { data } = await ghRequest(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { signal });
  const info = {
    owner: data.owner?.login || owner,
    repo: data.name || repo,
    fullName: data.full_name || `${owner}/${repo}`,
    defaultBranch: data.default_branch || 'main',
    isPrivate: Boolean(data.private),
    description: data.description || '',
    htmlUrl: data.html_url || `https://github.com/${owner}/${repo}`,
    canPush: Boolean(data.permissions?.push),
  };
  repoInfoCache.set(key, info);
  return info;
}

async function fetchGitCommit(owner, repo, sha, signal) {
  const cached = getCachedCommit(owner, repo, sha);
  if (cached) return cached;

  const { data } = await ghRequest(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${encodeURIComponent(sha)}`,
    { signal }
  );
  const parsed = {
    sha: data.sha,
    treeSha: data.tree?.sha || '',
    parents: Array.isArray(data.parents) ? data.parents.map((p) => p.sha) : [],
    authorName: data.author?.name || data.committer?.name || 'Unknown',
    authorDate: data.author?.date || data.committer?.date || '',
    committerDate: data.committer?.date || data.author?.date || '',
    message: data.message || '',
  };
  putCachedCommit(owner, repo, sha, parsed);
  return parsed;
}

async function resolveCommitSha(owner, repo, refObj, signal) {
  let current = refObj;
  let depth = 0;
  while (current && current.type === 'tag' && depth < 5) {
    depth++;
    const { data } = await ghRequest(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/tags/${encodeURIComponent(current.sha)}`,
      { signal }
    );
    current = data.object || null;
  }
  if (!current || current.type !== 'commit' || !current.sha) {
    return null;
  }
  return current.sha;
}

async function mapConcurrent(items, limit, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export async function listReviewRefs({ owner, repo, refPrefix = 'refs/review/', signal } = {}) {
  const normalizedPrefix = normalizePrefix(refPrefix);
  const queryPath = matchingRefQueryPath(normalizedPrefix);
  const encodedQuery = encodePathSegments(queryPath);

  let nextUrl = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/matching-refs/${encodedQuery}?per_page=100`;
  const rawRefs = [];
  let pages = 0;

  while (nextUrl && pages < 10) {
    pages++;
    const { data, res } = await ghRequest(nextUrl, { signal });
    if (Array.isArray(data)) {
      rawRefs.push(...data);
    }
    nextUrl = parseNextLink(res.headers.get('link'));
  }

  const filtered = rawRefs.filter((item) => item && typeof item.ref === 'string' && item.ref.startsWith(normalizedPrefix));

  const enriched = await mapConcurrent(filtered, 6, async (item) => {
    const relativePath = item.ref.slice(normalizedPrefix.length).replace(/^\/+|\/+$/g, '');
    if (!relativePath) return null;

    const { state, slug } = parseStateAndSlug(relativePath);
    try {
      const commitSha = await resolveCommitSha(owner, repo, item.object, signal);
      if (!commitSha) return null;
      const commit = await fetchGitCommit(owner, repo, commitSha, signal);
      const { subject, body, proseBody, trailers } = splitCommitMessage(commit.message);
      const committerEpoch = commit.committerDate ? Math.floor(Date.parse(commit.committerDate) / 1000) : 0;

      return {
        remoteRefName: item.ref,
        relativePath,
        slug,
        state,
        commitHash: commitSha,
        shortHash: commitSha.slice(0, 7),
        treeSha: commit.treeSha,
        parents: commit.parents,
        authorName: commit.authorName,
        committerDate: commit.committerDate,
        committerEpochSeconds: Number.isNaN(committerEpoch) ? 0 : committerEpoch,
        subject: subject || '(no commit message)',
        body,
        proseBody,
        fullMessage: commit.message,
        trailers,
        isReworkNoteTip: isReworkNoteCommit(commit.message),
        agentName: getTrailer(trailers, 'Agent'),
        checksPassed: getTrailer(trailers, 'Checks-Passed'),
        manualTest: getTrailer(trailers, 'Manual-Test'),
        reviewedBy: getTrailer(trailers, 'Reviewed-By'),
        reworkReason: getTrailer(trailers, 'Rework-Reason'),
        isMergedIntoBase: false,
      };
    } catch (err) {
      // Abort and auth/rate-limit errors must propagate; skip single vanished/non-commit refs
      if (err?.name === 'AbortError') throw err;
      if (err instanceof GitHubApiError && (err.status === 401 || err.code === 'RATE_LIMIT')) throw err;
      if (err instanceof GitHubApiError && (err.status === 404 || err.status === 422)) return null;
      throw err;
    }
  });

  return enriched.filter(Boolean);
}

export async function compareRef({ owner, repo, baseBranch, headSha, force = false, signal } = {}) {
  const key = `${owner}/${repo}:${baseBranch}...${headSha}`.toLowerCase();
  if (!force && compareCache.has(key)) {
    return compareCache.get(key);
  }

  const encodedBase = encodePathSegments(baseBranch);
  const encodedHead = encodeURIComponent(headSha);
  const { data } = await ghRequest(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodedBase}...${encodedHead}`,
    { signal }
  );

  const rawFiles = Array.isArray(data.files) ? data.files : [];
  const files = rawFiles.map((f) => {
    const statusInfo = mapGitHubFileStatus(f.status);
    const sensitive = isSensitiveBuildFile(f.filename) || (f.previous_filename ? isSensitiveBuildFile(f.previous_filename) : false);
    return {
      filename: f.filename,
      previousFilename: f.previous_filename || null,
      displayPath: f.previous_filename && f.previous_filename !== f.filename
        ? `${f.previous_filename} → ${f.filename}`
        : f.filename,
      status: statusInfo,
      additions: f.additions || 0,
      deletions: f.deletions || 0,
      changes: f.changes || 0,
      patch: typeof f.patch === 'string' ? f.patch : null,
      blobUrl: f.blob_url || '',
      sha: f.sha || '',
      isSensitiveBuildFile: sensitive,
    };
  });

  const rawCommits = Array.isArray(data.commits) ? data.commits : [];
  const commits = rawCommits.map((c) => {
    const message = c.commit?.message || '';
    const parsed = splitCommitMessage(message);
    return {
      sha: c.sha,
      shortHash: (c.sha || '').slice(0, 7),
      authorName: c.commit?.author?.name || c.author?.login || 'Unknown',
      authorLogin: c.author?.login || '',
      date: c.commit?.committer?.date || c.commit?.author?.date || '',
      subject: parsed.subject || '(no commit message)',
      body: parsed.body,
      proseBody: parsed.proseBody,
      trailers: parsed.trailers,
      fullMessage: message,
      isReworkNote: isReworkNoteCommit(message),
      htmlUrl: c.html_url || '',
    };
  });

  // Extract consecutive tip Rework-requested note commits and find the underlying work commit
  const reworkNotes = [];
  let workCommit = null;
  for (let i = commits.length - 1; i >= 0; i--) {
    if (commits[i].isReworkNote) {
      reworkNotes.push(commits[i]);
    } else {
      workCommit = commits[i];
      break;
    }
  }

  const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0);
  const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0);
  const aheadBy = typeof data.ahead_by === 'number' ? data.ahead_by : commits.length;
  const behindBy = typeof data.behind_by === 'number' ? data.behind_by : 0;
  const isMergedIntoBase = data.status === 'identical' || data.status === 'behind' || aheadBy === 0;

  const result = {
    status: data.status || 'ahead',
    aheadBy,
    behindBy,
    totalCommits: data.total_commits ?? commits.length,
    isMergedIntoBase,
    mergeBaseSha: data.merge_base_commit?.sha || null,
    htmlUrl: data.html_url || `https://github.com/${owner}/${repo}/compare/${encodedBase}...${encodedHead}`,
    files,
    sensitiveFiles: files.filter((f) => f.isSensitiveBuildFile),
    commits,
    reworkNotes,
    workCommit,
    totalAdditions,
    totalDeletions,
  };

  compareCache.set(key, result);
  return result;
}

export async function fetchCommitDetail({ owner, repo, sha, signal } = {}) {
  const { data } = await ghRequest(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}`,
    { signal }
  );
  const parsed = splitCommitMessage(data.commit?.message || '');
  const files = (Array.isArray(data.files) ? data.files : []).map((f) => ({
    filename: f.filename,
    previousFilename: f.previous_filename || null,
    displayPath: f.previous_filename && f.previous_filename !== f.filename
      ? `${f.previous_filename} → ${f.filename}`
      : f.filename,
    status: mapGitHubFileStatus(f.status),
    additions: f.additions || 0,
    deletions: f.deletions || 0,
    changes: f.changes || 0,
    patch: typeof f.patch === 'string' ? f.patch : null,
    isSensitiveBuildFile: isSensitiveBuildFile(f.filename) || (f.previous_filename ? isSensitiveBuildFile(f.previous_filename) : false),
  }));

  return {
    sha: data.sha,
    shortHash: (data.sha || '').slice(0, 7),
    authorName: data.commit?.author?.name || data.author?.login || 'Unknown',
    date: data.commit?.committer?.date || data.commit?.author?.date || '',
    subject: parsed.subject,
    proseBody: parsed.proseBody,
    trailers: parsed.trailers,
    stats: data.stats || { additions: 0, deletions: 0, total: 0 },
    files,
    htmlUrl: data.html_url || '',
  };
}

export async function fetchTree({ owner, repo, treeSha, signal } = {}) {
  const key = `${owner}/${repo}:${treeSha}`.toLowerCase();
  if (treeCache.has(key)) {
    return treeCache.get(key);
  }
  const { data } = await ghRequest(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`,
    { signal }
  );
  const result = {
    sha: data.sha,
    truncated: Boolean(data.truncated),
    entries: Array.isArray(data.tree) ? data.tree : [],
  };
  treeCache.set(key, result);
  return result;
}

function decodeBase64ToBytes(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isLikelyBinary(bytes) {
  const sampleLen = Math.min(bytes.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function imageMimeForPath(path) {
  const lower = String(path || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.ico')) return 'image/x-icon';
  return null;
}

export async function fetchFileContent({ owner, repo, path, refSha, signal } = {}) {
  const encodedPath = encodePathSegments(path);
  const { data } = await ghRequest(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(refSha)}`,
    { signal }
  );

  if (Array.isArray(data)) {
    throw new GitHubApiError('Selected path is a directory.');
  }

  const size = data.size || 0;
  const htmlUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${encodeURIComponent(refSha)}/${encodedPath}`;

  if (size === 0) {
    return {
      path,
      size: 0,
      tooLarge: false,
      isBinary: false,
      imageDataUrl: null,
      text: '',
      htmlUrl,
    };
  }

  let base64Content = data.encoding === 'base64' && typeof data.content === 'string' && data.content.length > 0
    ? data.content
    : null;

  if (base64Content === null && data.sha && size <= MAX_INLINE_FILE_BYTES) {
    const blobRes = await ghRequest(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(data.sha)}`,
      { signal }
    );
    if (blobRes.data?.encoding === 'base64' && typeof blobRes.data?.content === 'string') {
      base64Content = blobRes.data.content;
    }
  }

  if (base64Content === null) {
    return {
      path,
      size,
      tooLarge: size > MAX_INLINE_FILE_BYTES,
      isBinary: false,
      imageDataUrl: null,
      text: null,
      htmlUrl,
    };
  }

  const imgMime = imageMimeForPath(path);
  if (imgMime) {
    return {
      path,
      size,
      tooLarge: false,
      isBinary: true,
      imageDataUrl: `data:${imgMime};base64,${base64Content.replace(/\s+/g, '')}`,
      text: null,
      htmlUrl,
    };
  }

  const bytes = decodeBase64ToBytes(base64Content);
  if (isLikelyBinary(bytes)) {
    return {
      path,
      size,
      tooLarge: false,
      isBinary: true,
      imageDataUrl: null,
      text: null,
      htmlUrl,
    };
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return {
    path,
    size,
    tooLarge: false,
    isBinary: false,
    imageDataUrl: null,
    text,
    htmlUrl,
  };
}

// --- Write Operations (require GitHub PAT with Contents: Read & Write) ---

function requireToken() {
  if (!getToken()) {
    throw new GitHubApiError('Add a GitHub token with Contents (Read & Write) permission in Settings to perform review actions.', {
      status: 401,
      code: 'NO_TOKEN',
    });
  }
}

async function upsertGitRef(owner, repo, fullRefName, sha) {
  const encodedRepo = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  try {
    await ghRequest(`${encodedRepo}/git/refs`, {
      method: 'POST',
      body: { ref: fullRefName, sha },
    });
  } catch (err) {
    // Only fall back to force-updating review refs when the ref specifically already exists
    if (err instanceof GitHubApiError && err.status === 422 && /already exists/i.test(err.message)) {
      await ghRequest(`${encodedRepo}/git/refs/${encodeRefPath(fullRefName)}`, {
        method: 'PATCH',
        body: { sha, force: true },
      });
    } else {
      throw err;
    }
  }
}

async function safeDeleteGitRef(owner, repo, fullRefName) {
  const encodedRepo = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  try {
    await ghRequest(`${encodedRepo}/git/refs/${encodeRefPath(fullRefName)}`, {
      method: 'DELETE',
    });
  } catch (err) {
    if (
      err instanceof GitHubApiError &&
      (err.status === 404 || (err.status === 422 && /does not exist/i.test(err.message)))
    ) {
      return;
    }
    throw err;
  }
}

export async function moveRefState({ owner, repo, refPrefix, ref, newStateKey }) {
  requireToken();
  const targetRef = buildRemoteRefPath(refPrefix, newStateKey, ref.slug);
  if (targetRef === ref.remoteRefName) {
    return { targetRef, commitHash: ref.commitHash };
  }

  // Create/update target ref FIRST so the commit is never orphaned if the write fails.
  await upsertGitRef(owner, repo, targetRef, ref.commitHash);
  await safeDeleteGitRef(owner, repo, ref.remoteRefName);
  return { targetRef, commitHash: ref.commitHash };
}

export async function requestRework({ owner, repo, refPrefix, ref, feedback }) {
  requireToken();
  const targetRef = buildRemoteRefPath(refPrefix, 'rework', ref.slug);
  const trimmedFeedback = String(feedback || '').trim();
  let commitShaToPush = ref.commitHash;

  if (trimmedFeedback) {
    const commit = await fetchGitCommit(owner, repo, ref.commitHash);
    const message = buildReworkCommitMessage(ref.slug, trimmedFeedback);
    const { data: newCommit } = await ghRequest(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`,
      {
        method: 'POST',
        body: {
          message,
          tree: commit.treeSha,
          parents: [ref.commitHash],
        },
      }
    );
    commitShaToPush = newCommit.sha;
  }

  if (targetRef === ref.remoteRefName) {
    await ghRequest(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/${encodeRefPath(targetRef)}`,
      {
        method: 'PATCH',
        body: { sha: commitShaToPush, force: true },
      }
    );
  } else {
    await upsertGitRef(owner, repo, targetRef, commitShaToPush);
    await safeDeleteGitRef(owner, repo, ref.remoteRefName);
  }

  return { targetRef, commitHash: commitShaToPush };
}

export async function promoteToBranch({ owner, repo, ref, branchName, deleteReviewRef = false }) {
  requireToken();
  const cleanBranch = String(branchName || '').trim().replace(/^refs\/heads\//, '');
  if (!cleanBranch) {
    throw new GitHubApiError('Branch name cannot be empty.');
  }
  const targetRef = `refs/heads/${cleanBranch}`;
  const encodedRepo = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  // Non-force creation (matching ReviewRefService.promoteToBranch) so existing branches are never overwritten.
  try {
    await ghRequest(`${encodedRepo}/git/refs`, {
      method: 'POST',
      body: { ref: targetRef, sha: ref.commitHash },
    });
  } catch (err) {
    if (err instanceof GitHubApiError && err.status === 422 && /already exists/i.test(err.message)) {
      throw new GitHubApiError(`Branch "${cleanBranch}" already exists on GitHub. Choose a different branch name.`, {
        status: 422,
        code: 'BRANCH_EXISTS',
      });
    }
    throw err;
  }

  if (deleteReviewRef) {
    await safeDeleteGitRef(owner, repo, ref.remoteRefName);
  }
  return { branchName: cleanBranch, targetRef };
}

export async function deleteRef({ owner, repo, ref }) {
  requireToken();
  await safeDeleteGitRef(owner, repo, ref.remoteRefName);
}

export async function deleteRefs({ owner, repo, refs }) {
  requireToken();
  for (const ref of refs) {
    await safeDeleteGitRef(owner, repo, ref.remoteRefName);
  }
}
