// Queue view: state filters, search, sort, ref list cards, and batch prompt/cleanup tools.

import {
  buildBatchIntegratorPrompt,
  buildParallelReworkPrompt,
  REVIEW_STATES,
  STATE_ORDER,
} from '../parser.js';
import { getToken } from '../storage.js';
import { copyToClipboard, escapeHtml, formatRelativeTime, ICONS, showToast } from './dom.js';

function sortRefs(refs, sortBy) {
  const copy = [...refs];
  if (sortBy === 'updated') {
    copy.sort((a, b) => b.committerEpochSeconds - a.committerEpochSeconds || a.slug.localeCompare(b.slug));
  } else if (sortBy === 'ref') {
    copy.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  } else {
    copy.sort(
      (a, b) =>
        a.state.sortOrder - b.state.sortOrder ||
        b.committerEpochSeconds - a.committerEpochSeconds ||
        a.slug.localeCompare(b.slug)
    );
  }
  return copy;
}

function matchesSearch(ref, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    ref.slug.toLowerCase().includes(q) ||
    ref.relativePath.toLowerCase().includes(q) ||
    ref.subject.toLowerCase().includes(q) ||
    ref.authorName.toLowerCase().includes(q) ||
    ref.shortHash.toLowerCase().includes(q) ||
    (ref.agentName && ref.agentName.toLowerCase().includes(q)) ||
    (ref.reworkReason && ref.reworkReason.toLowerCase().includes(q))
  );
}

export function renderQueueView(container, state, callbacks) {
  const {
    activeRepo,
    repoInfo,
    refs,
    loading,
    error,
    lastSyncedAt,
    stateFilter,
    searchQuery,
    sortBy,
  } = state;

  const baseBranch = activeRepo.baseBranch || repoInfo?.defaultBranch || 'main';

  // Count by state
  const counts = { all: refs.length };
  for (const key of STATE_ORDER) counts[key] = 0;
  for (const ref of refs) {
    counts[ref.state.key] = (counts[ref.state.key] || 0) + 1;
  }

  const filterKeys = ['all', 'ready', 'approved', 'rework', 'wip', 'merged'];
  if (counts.other > 0) filterKeys.push('other');

  const filtered = sortRefs(
    refs.filter((r) => (stateFilter === 'all' || r.state.key === stateFilter) && matchesSearch(r, searchQuery)),
    sortBy
  );

  const reworkRefs = refs.filter((r) => r.state.key === 'rework');
  const approvedRefs = refs.filter((r) => r.state.key === 'approved');
  const mergedRefs = refs.filter((r) => r.state.key === 'merged');
  const hasBatchTools = reworkRefs.length > 0 || approvedRefs.length > 0 || mergedRefs.length > 0;
  const hasToken = Boolean(getToken());

  const syncedLabel = lastSyncedAt ? `Synced ${formatRelativeTime(lastSyncedAt)}` : '';

  container.innerHTML = `
    <div class="queue-view">
      <div class="queue-heading-row">
        <div class="queue-heading-text">
          <h1 class="page-title">Review Queue</h1>
          <p class="page-meta">
            <span>base <code class="inline-code">${escapeHtml(baseBranch)}</code></span>
            ${repoInfo?.isPrivate ? `<span class="meta-sep">·</span><span>Private</span>` : ''}
            ${syncedLabel ? `<span class="meta-sep">·</span><span>${escapeHtml(syncedLabel)}</span>` : ''}
          </p>
        </div>
        ${!hasToken ? `
          <button type="button" class="read-only-badge" id="btn-readonly-pill" title="Configure GitHub token">
            ${ICONS.lock} Read-only
          </button>
        ` : ''}
      </div>

      <div class="filter-rail" role="tablist" aria-label="Filter by review state">
        ${filterKeys
          .map((key) => {
            const label = key === 'all' ? 'All' : REVIEW_STATES[key].displayName;
            const active = stateFilter === key;
            const count = counts[key] || 0;
            return `
              <button
                type="button"
                role="tab"
                aria-selected="${active ? 'true' : 'false'}"
                class="filter-chip ${active ? 'is-active' : ''} ${key !== 'all' ? `state-chip-${key}` : ''}"
                data-filter-state="${key}"
              >
                <span>${escapeHtml(label)}</span>
                <span class="chip-count">${count}</span>
              </button>
            `;
          })
          .join('')}
      </div>

      <div class="search-sort-row">
        <label class="search-field" for="queue-search-input">
          <span class="search-icon">${ICONS.search}</span>
          <input
            type="search"
            id="queue-search-input"
            class="search-input"
            placeholder="Filter slug, message, agent, SHA…"
            value="${escapeHtml(searchQuery)}"
            autocomplete="off"
            spellcheck="false"
          >
          ${searchQuery ? `<button type="button" class="search-clear" id="btn-clear-search" aria-label="Clear filter">×</button>` : ''}
        </label>

        <label class="sort-wrap" for="queue-sort-select" aria-label="Sort review refs">
          <select id="queue-sort-select" class="sort-select">
            <option value="state" ${sortBy === 'state' ? 'selected' : ''}>State</option>
            <option value="updated" ${sortBy === 'updated' ? 'selected' : ''}>Newest</option>
            <option value="ref" ${sortBy === 'ref' ? 'selected' : ''}>Name</option>
          </select>
        </label>
      </div>

      ${hasBatchTools ? `
        <div class="batch-strip" aria-label="Queue batch actions">
          ${reworkRefs.length > 0 ? `
            <button type="button" class="batch-btn" id="btn-copy-rework-all">
              ${ICONS.copy} Rework All Prompt (${reworkRefs.length})
            </button>
          ` : ''}
          ${approvedRefs.length > 0 ? `
            <button type="button" class="batch-btn" id="btn-copy-batch-integrate">
              ${ICONS.copy} Integrate Approved (${approvedRefs.length})
            </button>
          ` : ''}
          ${mergedRefs.length > 0 ? `
            <button type="button" class="batch-btn batch-btn-danger" id="btn-clean-merged">
              ${ICONS.trash} Clean Merged (${mergedRefs.length})
            </button>
          ` : ''}
        </div>
      ` : ''}

      <div id="queue-list-area" class="queue-list-area">
        ${renderListContent({ loading, error, refs, filtered, stateFilter, searchQuery, activeRepo })}
      </div>
    </div>
  `;

  // Bind events
  const readonlyPill = container.querySelector('#btn-readonly-pill');
  if (readonlyPill) {
    readonlyPill.addEventListener('click', () => callbacks.onOpenSettings());
  }

  container.querySelectorAll('[data-filter-state]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onFilterChange(btn.getAttribute('data-filter-state'));
    });
  });

  const searchInput = container.querySelector('#queue-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      callbacks.onSearchChange(e.target.value);
    });
  }

  const clearBtn = container.querySelector('#btn-clear-search');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      callbacks.onSearchChange('');
      container.querySelector('#queue-search-input')?.focus();
    });
  }

  const sortSelect = container.querySelector('#queue-sort-select');
  if (sortSelect) {
    sortSelect.addEventListener('change', (e) => {
      callbacks.onSortChange(e.target.value);
    });
  }

  const reworkAllBtn = container.querySelector('#btn-copy-rework-all');
  if (reworkAllBtn) {
    reworkAllBtn.addEventListener('click', async () => {
      const prompt = buildParallelReworkPrompt({
        remoteName: 'origin',
        remotePrefix: activeRepo.refPrefix,
        baseRef: `origin/${baseBranch}`,
        refs: reworkRefs,
      });
      const ok = await copyToClipboard(prompt);
      showToast(ok ? `Copied Rework All prompt (${reworkRefs.length} refs)` : 'Failed to copy prompt', ok ? 'success' : 'error');
    });
  }

  const batchIntBtn = container.querySelector('#btn-copy-batch-integrate');
  if (batchIntBtn) {
    batchIntBtn.addEventListener('click', async () => {
      const slug = `batch-${new Date().toISOString().slice(0, 10)}`;
      const prompt = buildBatchIntegratorPrompt({
        remoteName: 'origin',
        remotePrefix: activeRepo.refPrefix,
        baseRef: `origin/${baseBranch}`,
        batchSlug: slug,
        refs: approvedRefs,
      });
      const ok = await copyToClipboard(prompt);
      showToast(ok ? `Copied Batch Integrator prompt (${approvedRefs.length} refs)` : 'Failed to copy prompt', ok ? 'success' : 'error');
    });
  }

  const cleanMergedBtn = container.querySelector('#btn-clean-merged');
  if (cleanMergedBtn) {
    cleanMergedBtn.addEventListener('click', () => {
      callbacks.onCleanMerged(mergedRefs);
    });
  }

  container.querySelectorAll('[data-open-ref]').forEach((card) => {
    card.addEventListener('click', () => {
      const rel = card.getAttribute('data-open-ref');
      const ref = refs.find((r) => r.relativePath === rel);
      if (ref) callbacks.onSelectRef(ref);
    });
  });

  const retryBtn = container.querySelector('#btn-error-retry');
  if (retryBtn) {
    retryBtn.addEventListener('click', () => callbacks.onRefresh());
  }

  const openTokenBtn = container.querySelector('#btn-error-token');
  if (openTokenBtn) {
    openTokenBtn.addEventListener('click', () => callbacks.onOpenSettings());
  }
}

function renderListContent({ loading, error, refs, filtered, stateFilter, searchQuery, activeRepo }) {
  if (loading && refs.length === 0) {
    return `
      <div class="skeleton-list" aria-busy="true">
        <div class="skeleton-card"></div>
        <div class="skeleton-card"></div>
        <div class="skeleton-card"></div>
      </div>
    `;
  }

  if (error && refs.length === 0) {
    return `
      <div class="state-card state-card-error">
        <h2 class="state-card-title">Unable to load review refs</h2>
        <p class="state-card-msg">${escapeHtml(error)}</p>
        <div class="state-card-actions">
          <button type="button" class="btn btn-primary" id="btn-error-retry">Try Again</button>
          <button type="button" class="btn btn-secondary" id="btn-error-token">Token & Settings</button>
        </div>
      </div>
    `;
  }

  if (refs.length === 0) {
    return `
      <div class="state-card">
        <h2 class="state-card-title">No review refs found</h2>
        <p class="state-card-msg">
          <code class="inline-code">${escapeHtml(activeRepo.owner)}/${escapeHtml(activeRepo.repo)}</code> has no refs under
          <code class="inline-code">${escapeHtml(activeRepo.refPrefix)}*</code> yet.
        </p>
        <pre class="code-snippet">git push -f origin HEAD:${escapeHtml(activeRepo.refPrefix)}ready/my-task</pre>
      </div>
    `;
  }

  if (filtered.length === 0) {
    return `
      <div class="state-card">
        <h2 class="state-card-title">No matching refs</h2>
        <p class="state-card-msg">
          Nothing matched ${stateFilter !== 'all' ? `state "${escapeHtml(REVIEW_STATES[stateFilter]?.displayName || stateFilter)}"` : 'your queue'}${searchQuery ? ` with "${escapeHtml(searchQuery)}"` : ''}.
        </p>
      </div>
    `;
  }

  const errorBanner = error
    ? `<div class="inline-banner banner-danger">${escapeHtml(error)}</div>`
    : '';

  return (
    errorBanner +
    `<div class="ref-list">` +
    filtered
      .map((ref) => {
        const relTime = formatRelativeTime(ref.committerEpochSeconds || ref.committerDate);
        const badges = [];
        if (ref.agentName) {
          badges.push(`<span class="meta-tag">Agent: ${escapeHtml(ref.agentName)}</span>`);
        }
        if (ref.reviewedBy) {
          badges.push(`<span class="meta-tag meta-tag-ok">Reviewed</span>`);
        }
        if (ref.checksPassed) {
          badges.push(`<span class="meta-tag">Checks listed</span>`);
        }

        return `
          <button
            type="button"
            class="ref-card"
            data-open-ref="${escapeHtml(ref.relativePath)}"
          >
            <div class="ref-card-top">
              <span class="state-badge state-${escapeHtml(ref.state.key)}">${escapeHtml(ref.state.displayName)}</span>
              <span class="ref-slug">${escapeHtml(ref.slug)}</span>
              <span class="ref-time">${escapeHtml(relTime)}</span>
            </div>
            <div class="ref-subject">${escapeHtml(ref.subject)}</div>
            ${ref.reworkReason ? `<div class="ref-rework-preview">Rework: ${escapeHtml(ref.reworkReason)}</div>` : ''}
            <div class="ref-card-bottom">
              <span class="ref-sha">${escapeHtml(ref.shortHash)}</span>
              <span class="ref-author">${escapeHtml(ref.authorName)}</span>
              ${badges.length > 0 ? `<div class="ref-tags">${badges.join('')}</div>` : ''}
            </div>
          </button>
        `;
      })
      .join('') +
    `</div>`
  );
}
