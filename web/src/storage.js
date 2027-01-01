// LocalStorage persistence for saved repositories, GitHub token, UI preferences, and immutable commit cache.

import { normalizePrefix } from './parser.js';

const KEYS = {
  REPOS: 'arq_saved_repos_v1',
  ACTIVE_REPO: 'arq_active_repo_v1',
  TOKEN: 'arq_github_token_v1',
  PREFS: 'arq_prefs_v1',
  COMMIT_CACHE: 'arq_commit_cache_v1',
};

const MAX_COMMIT_CACHE = 240;

export const DEFAULT_REPO = Object.freeze({
  owner: 'alchitry',
  repo: 'Alchitry-Labs-V2',
  refPrefix: 'refs/review/',
  baseBranch: '',
});

function safeGet(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeSet(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota / privacy mode errors
  }
}

export function repoId(cfg) {
  return `${cfg.owner}/${cfg.repo}`;
}

export function loadSavedRepos() {
  const list = safeGet(KEYS.REPOS, null);
  if (!Array.isArray(list) || list.length === 0) {
    return [{ ...DEFAULT_REPO }];
  }
  return list
    .filter((item) => item && item.owner && item.repo)
    .map((item) => ({
      owner: String(item.owner).trim(),
      repo: String(item.repo).trim(),
      refPrefix: normalizePrefix(item.refPrefix || 'refs/review/'),
      baseBranch: String(item.baseBranch || '').trim(),
    }));
}

export function saveRepos(repos) {
  safeSet(KEYS.REPOS, repos);
}

export function upsertRepo(config) {
  const normalized = {
    owner: String(config.owner).trim(),
    repo: String(config.repo).trim(),
    refPrefix: normalizePrefix(config.refPrefix || 'refs/review/'),
    baseBranch: String(config.baseBranch || '').trim(),
  };
  const repos = loadSavedRepos();
  const id = repoId(normalized).toLowerCase();
  const idx = repos.findIndex((r) => repoId(r).toLowerCase() === id);
  if (idx >= 0) {
    repos[idx] = normalized;
  } else {
    repos.unshift(normalized);
  }
  saveRepos(repos);
  setActiveRepoId(repoId(normalized));
  return normalized;
}

export function removeRepo(owner, repo) {
  const target = `${owner}/${repo}`.toLowerCase();
  const next = loadSavedRepos().filter((r) => repoId(r).toLowerCase() !== target);
  if (next.length === 0) {
    next.push({ ...DEFAULT_REPO });
  }
  saveRepos(next);
  const active = getActiveRepo();
  if (repoId(active).toLowerCase() === target) {
    setActiveRepoId(repoId(next[0]));
  }
  return next;
}

export function getActiveRepo() {
  const repos = loadSavedRepos();
  const activeId = safeGet(KEYS.ACTIVE_REPO, null);
  if (activeId) {
    const match = repos.find((r) => repoId(r).toLowerCase() === String(activeId).toLowerCase());
    if (match) return match;
  }
  return repos[0];
}

export function setActiveRepoId(id) {
  safeSet(KEYS.ACTIVE_REPO, id);
}

export function getToken() {
  try {
    return (localStorage.getItem(KEYS.TOKEN) || '').trim();
  } catch {
    return '';
  }
}

export function setToken(token) {
  const clean = String(token || '').trim();
  try {
    if (clean) {
      localStorage.setItem(KEYS.TOKEN, clean);
    } else {
      localStorage.removeItem(KEYS.TOKEN);
    }
  } catch {
    // Ignore storage errors
  }
}

export function loadPrefs() {
  const prefs = safeGet(KEYS.PREFS, {});
  return {
    theme: prefs.theme === 'dark' || prefs.theme === 'light' ? prefs.theme : 'system',
    diffWrap: Boolean(prefs.diffWrap),
    sortBy: ['state', 'updated', 'ref'].includes(prefs.sortBy) ? prefs.sortBy : 'state',
  };
}

export function updatePrefs(patch) {
  const next = { ...loadPrefs(), ...patch };
  safeSet(KEYS.PREFS, next);
  return next;
}

// Immutable commit metadata cache keyed by `${owner}/${repo}:${sha}`.
// Git commit objects never mutate for a given SHA, so caching dramatically cuts API calls.
let memoryCommitCache = null;

function ensureCommitCache() {
  if (!memoryCommitCache) {
    const stored = safeGet(KEYS.COMMIT_CACHE, {});
    memoryCommitCache = stored && typeof stored === 'object' ? stored : {};
  }
  return memoryCommitCache;
}

export function getCachedCommit(owner, repo, sha) {
  const cache = ensureCommitCache();
  const key = `${owner}/${repo}:${sha}`.toLowerCase();
  const entry = cache[key];
  if (!entry) return null;
  entry._ts = Date.now();
  return entry;
}

export function putCachedCommit(owner, repo, sha, data) {
  const cache = ensureCommitCache();
  const key = `${owner}/${repo}:${sha}`.toLowerCase();
  cache[key] = { ...data, _ts: Date.now() };
  const keys = Object.keys(cache);
  if (keys.length > MAX_COMMIT_CACHE) {
    keys
      .sort((a, b) => (cache[a]._ts || 0) - (cache[b]._ts || 0))
      .slice(0, keys.length - MAX_COMMIT_CACHE)
      .forEach((k) => delete cache[k]);
  }
  safeSet(KEYS.COMMIT_CACHE, cache);
}

export function clearCaches() {
  memoryCommitCache = {};
  try {
    localStorage.removeItem(KEYS.COMMIT_CACHE);
  } catch {
    // Ignore
  }
}
