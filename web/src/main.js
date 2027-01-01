// Application entry point, URL hash router (Android Back-button friendly), theme manager, and state orchestration.

import {
  clearMemoryCaches,
  compareRef,
  deleteRef,
  deleteRefs,
  fetchCommitDetail,
  fetchFileContent,
  fetchRepoInfo,
  fetchTree,
  listReviewRefs,
  moveRefState,
  promoteToBranch,
  requestRework,
  verifyToken,
} from './github.js';
import { parseRepoInput } from './parser.js';
import {
  getActiveRepo,
  getToken,
  loadPrefs,
  loadSavedRepos,
  repoId,
  setActiveRepoId,
  updatePrefs,
  upsertRepo,
} from './storage.js';
import { renderDetailView } from './ui/detailView.js';
import { closeSheet, escapeHtml, isSheetOpen, showToast } from './ui/dom.js';
import {
  openConfirmDeleteSheet,
  openMoreActionsSheet,
  openRepoSwitcherSheet,
  openRequestReworkSheet,
  openSettingsSheet,
} from './ui/modals.js';
import { renderQueueView } from './ui/queueView.js';

const state = {
  activeRepo: getActiveRepo(),
  repoInfo: null,
  refs: [],
  loading: false,
  error: null,
  lastSyncedAt: 0,

  // Queue filters
  stateFilter: 'all',
  searchQuery: '',
  sortBy: loadPrefs().sortBy,

  // Detail route state
  selectedRefPath: null, // relativePath e.g. "ready/signal-graph-drag-momentum"
  detailTab: 'overview',
  compare: null,
  compareLoading: false,
  compareError: null,
  expandedFiles: new Set(),
  fileFilterQuery: '',
  diffWrap: loadPrefs().diffWrap,

  // Commits tab
  expandedCommits: new Set(),
  commitDetails: new Map(), // sha -> { loading, data, error }

  // Files tree & viewer
  tree: null,
  treeLoading: false,
  treeError: null,
  treePath: '',
  treeSearch: '',
  viewingFilePath: null,
  fileData: null,
  fileLoading: false,
  fileError: null,

  actionBusy: false,
  deferredInstallPrompt: null,
};

let queueAbort = null;
let detailAbort = null;
let treeAbort = null;
let fileAbort = null;
let detailRequestSeq = 0;
let treeRequestSeq = 0;
let fileRequestSeq = 0;

// --- Theme Management ---

const themeMedia = window.matchMedia('(prefers-color-scheme: light)');

function applyTheme(mode) {
  const effective = mode === 'system' ? (themeMedia.matches ? 'light' : 'dark') : mode;
  document.documentElement.setAttribute('data-theme', effective);
  const metaTheme = document.getElementById('meta-theme-color');
  if (metaTheme) {
    metaTheme.setAttribute('content', effective === 'light' ? '#f6f7f9' : '#0d1014');
  }
}

themeMedia.addEventListener('change', () => {
  if (loadPrefs().theme === 'system') applyTheme('system');
});

// --- URL Hash Routing (supports Android hardware/gesture Back navigation!) ---

function parseHash() {
  const raw = window.location.hash.replace(/^#/, '');
  const params = new URLSearchParams(raw);
  return {
    repo: params.get('repo') || '',
    ref: params.get('ref') || '',
    tab: params.get('tab') || 'overview',
    file: params.get('file') || '',
  };
}

function buildHash({ repo, ref, tab, file }) {
  const params = new URLSearchParams();
  if (repo) params.set('repo', repo);
  if (ref) params.set('ref', ref);
  if (ref && tab && tab !== 'overview') params.set('tab', tab);
  if (ref && file) params.set('file', file);
  const str = params.toString();
  return str ? `#${str}` : '';
}

let lastSyncedHash = null;

function pushRoute(next, { replace = false } = {}) {
  const targetHash = buildHash({
    repo: repoId(state.activeRepo),
    ref: next.ref ?? state.selectedRefPath ?? '',
    tab: next.tab ?? state.detailTab ?? 'overview',
    file: next.file ?? '',
  });
  lastSyncedHash = targetHash;
  if (window.location.hash === targetHash) return;
  if (replace) {
    history.replaceState(null, '', targetHash || window.location.pathname + window.location.search);
  } else {
    history.pushState(null, '', targetHash || window.location.pathname + window.location.search);
  }
}

function getSelectedRef() {
  if (!state.selectedRefPath) return null;
  return state.refs.find((r) => r.relativePath === state.selectedRefPath) || null;
}

// --- Data Loading ---

async function loadQueue({ forceRepoInfo = false, silent = false } = {}) {
  if (queueAbort) queueAbort.abort();
  queueAbort = new AbortController();
  const { signal } = queueAbort;

  const { owner, repo, refPrefix } = state.activeRepo;
  if (!silent) {
    state.loading = true;
    state.error = null;
    updateTopBar();
    render();
  }
  setRefreshSpinning(true);

  try {
    const [info, refs] = await Promise.all([
      fetchRepoInfo(owner, repo, { force: forceRepoInfo, signal }),
      listReviewRefs({ owner, repo, refPrefix, signal }),
    ]);

    if (signal.aborted) return;

    state.repoInfo = info;
    state.refs = refs;
    state.loading = false;
    state.error = null;
    state.lastSyncedAt = Date.now();

    // If we were deep-linked to a ref, hydrate detail view now
    if (state.selectedRefPath) {
      const ref = getSelectedRef();
      if (ref) {
        loadDetailData(ref, { forceCompare: forceRepoInfo });
      }
    }
  } catch (err) {
    if (signal.aborted || err.name === 'AbortError') return;
    state.loading = false;
    state.error = err.message || 'Failed to load review refs.';
  } finally {
    if (!signal.aborted) {
      setRefreshSpinning(false);
      updateTopBar();
      render();
    }
  }
}

async function loadDetailData(ref, { forceCompare = false } = {}) {
  if (detailAbort) detailAbort.abort();
  if (treeAbort) treeAbort.abort();
  if (fileAbort) fileAbort.abort();
  detailAbort = new AbortController();
  const { signal } = detailAbort;
  const seq = ++detailRequestSeq;
  treeRequestSeq++;
  fileRequestSeq++;

  const baseBranch = state.activeRepo.baseBranch || state.repoInfo?.defaultBranch || 'main';
  state.compare = null;
  state.compareLoading = true;
  state.compareError = null;
  state.expandedFiles = new Set();
  state.fileFilterQuery = '';
  state.expandedCommits = new Set();
  state.commitDetails = new Map();
  state.tree = null;
  state.treeLoading = false;
  state.treeError = null;
  state.treePath = '';
  state.treeSearch = '';
  state.fileData = null;
  state.fileLoading = false;
  state.fileError = null;
  render();

  // Tree and file fetches depend only on ref.treeSha / ref.commitHash — launch them
  // independently so compareRef failures never strand the Files tab or full-file viewer.
  if (state.detailTab === 'files') {
    loadTreeForRef(ref);
  }
  if (state.viewingFilePath) {
    loadFileAtRef(ref, state.viewingFilePath);
  }

  try {
    const result = await compareRef({
      owner: state.activeRepo.owner,
      repo: state.activeRepo.repo,
      baseBranch,
      headSha: ref.commitHash,
      force: forceCompare,
      signal,
    });
    if (signal.aborted || seq !== detailRequestSeq) return;
    state.compare = result;
    state.compareLoading = false;
    state.compareError = null;

    // Auto-expand small diffs for immediate glanceability
    if (result.files.length > 0 && result.files.length <= 3) {
      result.files.forEach((f) => state.expandedFiles.add(f.filename));
    } else if (result.files.length > 0) {
      state.expandedFiles.add(result.files[0].filename);
    }
  } catch (err) {
    if (signal.aborted || err.name === 'AbortError' || seq !== detailRequestSeq) return;
    state.compareLoading = false;
    state.compareError = err.message || 'Compare failed.';
  } finally {
    if (seq === detailRequestSeq) {
      state.compareLoading = false;
      if (!signal.aborted) render();
    }
  }
}

async function loadTreeForRef(ref) {
  if (!ref || !ref.treeSha) return;
  if (state.tree && state.tree.sha === ref.treeSha) return;
  if (state.treeLoading) return;

  if (treeAbort) treeAbort.abort();
  treeAbort = new AbortController();
  const { signal } = treeAbort;
  const seq = ++treeRequestSeq;

  state.treeLoading = true;
  state.treeError = null;
  render();

  try {
    const tree = await fetchTree({
      owner: state.activeRepo.owner,
      repo: state.activeRepo.repo,
      treeSha: ref.treeSha,
      signal,
    });
    if (signal.aborted || seq !== treeRequestSeq) return;
    state.tree = tree;
  } catch (err) {
    if (signal.aborted || err.name === 'AbortError' || seq !== treeRequestSeq) return;
    state.treeError = err.message || 'Failed to load file tree.';
  } finally {
    if (seq === treeRequestSeq) {
      state.treeLoading = false;
      if (!signal.aborted) render();
    }
  }
}

async function loadFileAtRef(ref, filePath) {
  if (!ref || !filePath) return;
  if (fileAbort) fileAbort.abort();
  fileAbort = new AbortController();
  const { signal } = fileAbort;
  const seq = ++fileRequestSeq;

  state.viewingFilePath = filePath;
  state.fileData = null;
  state.fileLoading = true;
  state.fileError = null;
  updateTopBar();
  render();

  try {
    const data = await fetchFileContent({
      owner: state.activeRepo.owner,
      repo: state.activeRepo.repo,
      path: filePath,
      refSha: ref.commitHash,
      signal,
    });
    if (signal.aborted || seq !== fileRequestSeq) return;
    state.fileData = data;
  } catch (err) {
    if (signal.aborted || err.name === 'AbortError' || seq !== fileRequestSeq) return;
    state.fileError = err.message || 'Failed to load file.';
  } finally {
    if (seq === fileRequestSeq) {
      state.fileLoading = false;
      if (!signal.aborted) render();
    }
  }
}

async function toggleCommitDetail(sha) {
  if (state.expandedCommits.has(sha)) {
    state.expandedCommits.delete(sha);
    render();
    return;
  }
  state.expandedCommits.add(sha);
  if (state.commitDetails.has(sha)) {
    render();
    return;
  }

  const seq = detailRequestSeq;
  const signal = detailAbort?.signal;
  state.commitDetails.set(sha, { loading: true, data: null, error: null });
  render();

  try {
    const data = await fetchCommitDetail({
      owner: state.activeRepo.owner,
      repo: state.activeRepo.repo,
      sha,
      signal,
    });
    if (signal?.aborted || seq !== detailRequestSeq) return;
    state.commitDetails.set(sha, { loading: false, data, error: null });
  } catch (err) {
    if (signal?.aborted || err.name === 'AbortError' || seq !== detailRequestSeq) return;
    state.commitDetails.set(sha, { loading: false, data: null, error: err.message || 'Failed to load commit.' });
  }
  if (seq === detailRequestSeq) render();
}

// --- Review Actions ---

function ensureTokenOrPrompt() {
  if (getToken()) return true;
  showToast('Add a GitHub token in Settings to enable write actions', 'info', 3400);
  openSettingsModal();
  return false;
}

async function handleMoveRefState(ref, targetStateKey) {
  if (!ensureTokenOrPrompt()) return;
  state.actionBusy = true;
  render();

  try {
    const { targetRef } = await moveRefState({
      owner: state.activeRepo.owner,
      repo: state.activeRepo.repo,
      refPrefix: state.activeRepo.refPrefix,
      ref,
      newStateKey: targetStateKey,
    });
    const nextRelative = targetRef.slice(state.activeRepo.refPrefix.length);
    state.selectedRefPath = nextRelative;
    pushRoute({ ref: nextRelative, tab: state.detailTab, file: '' }, { replace: true });
    showToast(`Moved to ${nextRelative}`, 'success');
    clearMemoryCaches();
    await loadQueue({ forceRepoInfo: false, silent: true });
  } catch (err) {
    showToast(err.message || 'Action failed', 'error', 4200);
  } finally {
    state.actionBusy = false;
    updateTopBar();
    render();
  }
}

function handleOpenReworkModal(ref) {
  if (!ensureTokenOrPrompt()) return;
  openRequestReworkSheet({
    activeRepo: state.activeRepo,
    ref,
    onSubmit: async (feedback) => {
      state.actionBusy = true;
      try {
        const { targetRef } = await requestRework({
          owner: state.activeRepo.owner,
          repo: state.activeRepo.repo,
          refPrefix: state.activeRepo.refPrefix,
          ref,
          feedback,
        });
        const nextRelative = targetRef.slice(state.activeRepo.refPrefix.length);
        state.selectedRefPath = nextRelative;
        state.detailTab = 'overview';
        pushRoute({ ref: nextRelative, tab: 'overview', file: '' }, { replace: true });
        clearMemoryCaches();
        await loadQueue({ forceRepoInfo: false, silent: true });
      } finally {
        state.actionBusy = false;
        updateTopBar();
        render();
      }
    },
  });
}

async function handlePromoteRef(ref, branchName, deleteReviewRef) {
  if (!ensureTokenOrPrompt()) return;
  state.actionBusy = true;
  render();

  try {
    const result = await promoteToBranch({
      owner: state.activeRepo.owner,
      repo: state.activeRepo.repo,
      ref,
      branchName,
      deleteReviewRef,
    });
    showToast(`Promoted to branch "${result.branchName}"`, 'success', 3500);
    if (deleteReviewRef) {
      navigateToQueue();
    }
    clearMemoryCaches();
    await loadQueue({ forceRepoInfo: false, silent: true });
  } finally {
    state.actionBusy = false;
    render();
  }
}

async function handleDeleteSingleRef(ref) {
  await deleteRef({
    owner: state.activeRepo.owner,
    repo: state.activeRepo.repo,
    ref,
  });
  showToast(`Deleted ${ref.relativePath}`, 'success');
  navigateToQueue();
  clearMemoryCaches();
  await loadQueue({ forceRepoInfo: false, silent: true });
}

function handleCleanMerged(mergedRefs) {
  if (!ensureTokenOrPrompt()) return;
  openConfirmDeleteSheet({
    title: `Clean Up ${mergedRefs.length} Merged Ref${mergedRefs.length === 1 ? '' : 's'}?`,
    message: 'This deletes the remote refs under merged/ on GitHub:',
    items: mergedRefs.map((r) => r.remoteRefName),
    confirmLabel: `Delete ${mergedRefs.length} Ref${mergedRefs.length === 1 ? '' : 's'}`,
    onConfirm: async () => {
      await deleteRefs({
        owner: state.activeRepo.owner,
        repo: state.activeRepo.repo,
        refs: mergedRefs,
      });
      showToast(`Deleted ${mergedRefs.length} merged ref${mergedRefs.length === 1 ? '' : 's'}`, 'success');
      clearMemoryCaches();
      await loadQueue({ forceRepoInfo: false, silent: true });
    },
  });
}

// --- Navigation & Modals ---

function resetDetailState() {
  if (detailAbort) detailAbort.abort();
  if (treeAbort) treeAbort.abort();
  if (fileAbort) fileAbort.abort();
  detailRequestSeq++;
  treeRequestSeq++;
  fileRequestSeq++;
  state.compare = null;
  state.compareLoading = false;
  state.compareError = null;
  state.expandedFiles = new Set();
  state.fileFilterQuery = '';
  state.expandedCommits = new Set();
  state.commitDetails = new Map();
  state.tree = null;
  state.treeLoading = false;
  state.treeError = null;
  state.treePath = '';
  state.treeSearch = '';
  state.viewingFilePath = null;
  state.fileData = null;
  state.fileLoading = false;
  state.fileError = null;
}

function closeFileViewerState() {
  if (fileAbort) fileAbort.abort();
  fileRequestSeq++;
  state.viewingFilePath = null;
  state.fileData = null;
  state.fileLoading = false;
  state.fileError = null;
}

function navigateToQueue({ fromHash = false } = {}) {
  resetDetailState();
  state.selectedRefPath = null;
  if (!fromHash) {
    pushRoute({ ref: '', tab: 'overview', file: '' });
  }
  updateTopBar();
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function openRefDetail(ref, { tab = 'overview', file = '', fromHash = false } = {}) {
  const isSameRef = state.selectedRefPath === ref.relativePath;
  state.selectedRefPath = ref.relativePath;
  state.detailTab = ['overview', 'changes', 'commits', 'files'].includes(tab) ? tab : 'overview';
  state.viewingFilePath = file || null;
  if (!fromHash) {
    pushRoute({ ref: ref.relativePath, tab: state.detailTab, file: file || '' });
  }
  updateTopBar();
  if (!isSameRef || !state.compare) {
    loadDetailData(ref);
  } else {
    if (state.detailTab === 'files') loadTreeForRef(ref);
    if (state.viewingFilePath) loadFileAtRef(ref, state.viewingFilePath);
    render();
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function openSettingsModal() {
  openSettingsSheet({
    canInstallPwa: Boolean(state.deferredInstallPrompt),
    onTriggerInstall: triggerPwaInstall,
    onTokenChanged: () => {
      updateTokenIndicator();
      clearMemoryCaches();
      loadQueue({ forceRepoInfo: true });
    },
    onThemeChanged: (theme) => {
      updatePrefs({ theme });
      applyTheme(theme);
    },
    onClearCache: () => {
      clearMemoryCaches();
      loadQueue({ forceRepoInfo: true });
    },
  });
}

function openRepoModal() {
  openRepoSwitcherSheet({
    activeRepo: state.activeRepo,
    onSelectRepo: (repoCfg) => {
      state.activeRepo = repoCfg;
      setActiveRepoId(repoId(repoCfg));
      state.refs = [];
      state.repoInfo = null;
      state.stateFilter = 'all';
      state.searchQuery = '';
      navigateToQueue();
      loadQueue({ forceRepoInfo: true });
    },
    onReposChanged: () => {
      const prevId = repoId(state.activeRepo).toLowerCase();
      const nextRepo = getActiveRepo();
      const nextId = repoId(nextRepo).toLowerCase();
      state.activeRepo = nextRepo;
      if (prevId !== nextId) {
        state.refs = [];
        state.repoInfo = null;
        state.stateFilter = 'all';
        state.searchQuery = '';
        navigateToQueue();
        loadQueue({ forceRepoInfo: true });
      } else {
        updateTopBar();
      }
    },
  });
}

function switchToRepoFromHash(repoStr) {
  const parsed = parseRepoInput(repoStr);
  if (!parsed) return false;
  if (
    parsed.owner.toLowerCase() === state.activeRepo.owner.toLowerCase() &&
    parsed.repo.toLowerCase() === state.activeRepo.repo.toLowerCase()
  ) {
    return false;
  }
  const saved = loadSavedRepos().find(
    (r) =>
      r.owner.toLowerCase() === parsed.owner.toLowerCase() &&
      r.repo.toLowerCase() === parsed.repo.toLowerCase()
  );
  if (saved) {
    state.activeRepo = saved;
    setActiveRepoId(repoId(saved));
  } else {
    state.activeRepo = upsertRepo({
      owner: parsed.owner,
      repo: parsed.repo,
      refPrefix: 'refs/review/',
      baseBranch: '',
    });
  }
  return true;
}

function syncFromHash() {
  const currentHash = window.location.hash;
  if (currentHash === lastSyncedHash) return;
  lastSyncedHash = currentHash;

  if (isSheetOpen()) {
    closeSheet();
  }

  const route = parseHash();
  const repoChanged = route.repo ? switchToRepoFromHash(route.repo) : false;

  if (repoChanged) {
    resetDetailState();
    state.refs = [];
    state.repoInfo = null;
    state.selectedRefPath = route.ref || null;
    state.detailTab = ['overview', 'changes', 'commits', 'files'].includes(route.tab) ? route.tab : 'overview';
    state.viewingFilePath = route.file || null;
    loadQueue({ forceRepoInfo: true });
    return;
  }

  if (!route.ref) {
    if (state.selectedRefPath || state.viewingFilePath) {
      navigateToQueue({ fromHash: true });
    }
    return;
  }

  const refChanged = state.selectedRefPath !== route.ref;
  state.selectedRefPath = route.ref;
  state.detailTab = ['overview', 'changes', 'commits', 'files'].includes(route.tab) ? route.tab : 'overview';
  const ref = getSelectedRef();

  if (!ref) {
    resetDetailState();
    state.viewingFilePath = route.file || null;
    updateTopBar();
    render();
    return;
  }

  if (refChanged) {
    state.viewingFilePath = route.file || null;
    updateTopBar();
    loadDetailData(ref);
    return;
  }

  if (route.file) {
    if (state.viewingFilePath !== route.file || !state.fileData) {
      loadFileAtRef(ref, route.file);
    }
  } else {
    closeFileViewerState();
    if (!state.compare) {
      loadDetailData(ref);
    } else {
      if (state.detailTab === 'files') loadTreeForRef(ref);
      updateTopBar();
      render();
    }
  }
}

// --- Top Bar & Main Render ---

function setRefreshSpinning(spinning) {
  const btn = document.getElementById('btn-refresh');
  if (btn) btn.classList.toggle('is-spinning', spinning);
}

function updateTokenIndicator() {
  const dot = document.getElementById('token-status-dot');
  if (dot) dot.classList.toggle('hidden', !getToken());
}

function updateTopBar() {
  const backBtn = document.getElementById('btn-back');
  const repoBtn = document.getElementById('btn-repo-picker');
  const repoName = document.getElementById('repo-pill-name');
  const repoSub = document.getElementById('repo-pill-sub');
  const detailTitle = document.getElementById('detail-topbar-title');
  const detailSlug = document.getElementById('detail-topbar-slug');
  const detailSub = document.getElementById('detail-topbar-sub');

  const inDetail = Boolean(state.selectedRefPath);
  backBtn?.classList.toggle('hidden', !inDetail);
  repoBtn?.classList.toggle('hidden', inDetail);
  detailTitle?.classList.toggle('hidden', !inDetail);

  if (repoName) repoName.textContent = repoId(state.activeRepo);
  if (repoSub) repoSub.textContent = `${state.activeRepo.refPrefix}*`;

  if (inDetail) {
    const ref = getSelectedRef();
    if (detailSlug) detailSlug.textContent = ref ? ref.slug : state.selectedRefPath;
    if (detailSub) {
      detailSub.textContent = state.viewingFilePath
        ? state.viewingFilePath.split('/').pop()
        : ref
          ? `${ref.state.displayName} · ${ref.shortHash}`
          : repoId(state.activeRepo);
    }
  }

  updateTokenIndicator();
}

function render() {
  const main = document.getElementById('main-content');
  if (!main) return;

  const selectedRef = getSelectedRef();

  if (state.selectedRefPath && !selectedRef) {
    if (state.loading) {
      main.innerHTML = `<div class="loading-shell"><div class="spinner" aria-hidden="true"></div><p>Loading ref…</p></div>`;
      return;
    }
    main.innerHTML = `
      <div class="state-card">
        <h1 class="state-card-title">Review ref not found</h1>
        <p class="state-card-msg">
          <code class="inline-code">${escapeHtml(state.selectedRefPath)}</code>
          no longer exists (it may have changed state or been deleted).
        </p>
        <div class="state-card-actions">
          <button type="button" class="btn btn-primary" id="btn-missing-back">Back to Queue</button>
        </div>
      </div>
    `;
    main.querySelector('#btn-missing-back')?.addEventListener('click', () => navigateToQueue());
    return;
  }

  if (state.selectedRefPath && selectedRef) {
    renderDetailView(
      main,
      { ...state, selectedRef },
      {
        onTabChange: (tab) => {
          state.detailTab = tab;
          closeFileViewerState();
          pushRoute({ ref: selectedRef.relativePath, tab, file: '' }, { replace: true });
          if (tab === 'files') loadTreeForRef(selectedRef);
          updateTopBar();
          render();
        },
        onRetryCompare: () => loadDetailData(selectedRef, { forceCompare: true }),
        onJumpToFileDiff: (filename) => {
          state.detailTab = 'changes';
          state.expandedFiles.add(filename);
          pushRoute({ ref: selectedRef.relativePath, tab: 'changes', file: '' }, { replace: true });
          render();
          requestAnimationFrame(() => {
            const card = main.querySelector(`[data-file-card="${CSS.escape(filename)}"]`);
            card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
        },
        onFileFilterChange: (val) => {
          const prev = main.querySelector('#diff-file-filter');
          const selStart = prev?.selectionStart ?? val.length;
          const selEnd = prev?.selectionEnd ?? val.length;
          state.fileFilterQuery = val;
          render();
          const input = main.querySelector('#diff-file-filter');
          if (input) {
            input.focus();
            input.setSelectionRange(selStart, selEnd);
          }
        },
        onToggleDiffWrap: () => {
          state.diffWrap = !state.diffWrap;
          updatePrefs({ diffWrap: state.diffWrap });
          render();
        },
        onToggleFileDiff: (filename) => {
          if (state.expandedFiles.has(filename)) {
            state.expandedFiles.delete(filename);
          } else {
            state.expandedFiles.add(filename);
          }
          render();
        },
        onToggleExpandAllFiles: (allFilenames) => {
          const allOpen = allFilenames.every((f) => state.expandedFiles.has(f));
          if (allOpen) {
            state.expandedFiles.clear();
          } else {
            allFilenames.forEach((f) => state.expandedFiles.add(f));
          }
          render();
        },
        onToggleCommit: (sha) => toggleCommitDetail(sha),
        onRetryTree: () => {
          state.tree = null;
          loadTreeForRef(selectedRef);
        },
        onTreeSearchChange: (val) => {
          const prev = main.querySelector('#tree-search-input');
          const selStart = prev?.selectionStart ?? val.length;
          const selEnd = prev?.selectionEnd ?? val.length;
          state.treeSearch = val;
          render();
          const input = main.querySelector('#tree-search-input');
          if (input) {
            input.focus();
            input.setSelectionRange(selStart, selEnd);
          }
        },
        onNavigateTreeDir: (dirPath) => {
          state.treePath = dirPath;
          render();
        },
        onOpenFullFile: (filePath) => {
          pushRoute({ ref: selectedRef.relativePath, tab: state.detailTab, file: filePath });
          loadFileAtRef(selectedRef, filePath);
        },
        onCloseFullFile: () => {
          closeFileViewerState();
          pushRoute({ ref: selectedRef.relativePath, tab: state.detailTab, file: '' }, { replace: true });
          updateTopBar();
          render();
        },
        onApprove: (ref) => handleMoveRefState(ref, 'approved'),
        onRequestRework: (ref) => handleOpenReworkModal(ref),
        onOpenMoreActions: (ref) => {
          const baseBranch = state.activeRepo.baseBranch || state.repoInfo?.defaultBranch || 'main';
          openMoreActionsSheet({
            activeRepo: state.activeRepo,
            baseBranch,
            ref,
            onMoveState: (targetState) => handleMoveRefState(ref, targetState),
            onPromote: (branchName, deleteAfter) => handlePromoteRef(ref, branchName, deleteAfter),
            onDelete: () => handleDeleteSingleRef(ref),
            onRequireToken: () => ensureTokenOrPrompt(),
          });
        },
      }
    );
    return;
  }

  renderQueueView(main, state, {
    onFilterChange: (nextFilter) => {
      state.stateFilter = nextFilter;
      render();
    },
    onSearchChange: (val) => {
      const prev = main.querySelector('#queue-search-input');
      const selStart = prev?.selectionStart ?? val.length;
      const selEnd = prev?.selectionEnd ?? val.length;
      state.searchQuery = val;
      render();
      const input = main.querySelector('#queue-search-input');
      if (input) {
        input.focus();
        input.setSelectionRange(selStart, selEnd);
      }
    },
    onSortChange: (sortBy) => {
      state.sortBy = sortBy;
      updatePrefs({ sortBy });
      render();
    },
    onSelectRef: (ref) => openRefDetail(ref),
    onRefresh: () => {
      clearMemoryCaches();
      loadQueue({ forceRepoInfo: true });
    },
    onOpenSettings: () => openSettingsModal(),
    onCleanMerged: (mergedRefs) => handleCleanMerged(mergedRefs),
  });
}

// --- PWA Install & Service Worker ---

async function triggerPwaInstall() {
  const promptEvt = state.deferredInstallPrompt;
  if (!promptEvt) return;
  promptEvt.prompt();
  const choice = await promptEvt.userChoice.catch(() => null);
  state.deferredInstallPrompt = null;
  document.getElementById('btn-install-pwa')?.classList.add('hidden');
  if (choice?.outcome === 'accepted') {
    showToast('Installing Agent Review Queue…', 'success');
  }
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredInstallPrompt = e;
  document.getElementById('btn-install-pwa')?.classList.remove('hidden');
});

window.addEventListener('appinstalled', () => {
  state.deferredInstallPrompt = null;
  document.getElementById('btn-install-pwa')?.classList.add('hidden');
  showToast('Installed to home screen', 'success');
});

function registerServiceWorker() {
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Non-fatal in dev / private browsing
    });
  }
}

// --- Bootstrap ---

function init() {
  applyTheme(loadPrefs().theme);
  registerServiceWorker();

  // Top-bar listeners
  document.getElementById('btn-back')?.addEventListener('click', () => {
    if (state.viewingFilePath) {
      const ref = getSelectedRef();
      closeFileViewerState();
      pushRoute({ ref: ref?.relativePath || '', tab: state.detailTab, file: '' }, { replace: true });
      updateTopBar();
      render();
    } else {
      navigateToQueue();
    }
  });

  document.getElementById('btn-repo-picker')?.addEventListener('click', () => openRepoModal());
  document.getElementById('btn-settings')?.addEventListener('click', () => openSettingsModal());
  document.getElementById('btn-install-pwa')?.addEventListener('click', () => triggerPwaInstall());
  document.getElementById('btn-refresh')?.addEventListener('click', () => {
    clearMemoryCaches();
    loadQueue({ forceRepoInfo: true });
  });

  window.addEventListener('hashchange', syncFromHash);
  window.addEventListener('popstate', syncFromHash);

  // Hydrate initial route from hash if deep-linked
  const initial = parseHash();
  if (initial.repo) {
    switchToRepoFromHash(initial.repo);
  }
  if (initial.ref) {
    state.selectedRefPath = initial.ref;
    state.detailTab = ['overview', 'changes', 'commits', 'files'].includes(initial.tab) ? initial.tab : 'overview';
    state.viewingFilePath = initial.file || null;
  }

  updateTopBar();
  loadQueue({ forceRepoInfo: true });

  // Quietly verify existing token in background to display user handle in Settings
  if (getToken()) {
    verifyToken().catch(() => {
      // Errors will surface on actual API calls
    });
  }
}

init();
