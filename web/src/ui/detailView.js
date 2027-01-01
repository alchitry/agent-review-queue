// Ref Detail View: Overview, Changes (unified diffs), Commits, and Full Tree/File Explorer.

import { detectLanguage, languageDisplayName } from '../highlight.js';
import { encodePathSegments, getTrailer } from '../parser.js';
import { getToken } from '../storage.js';
import { renderFileViewerHtml, renderPatchHtml } from './diffRenderer.js';
import { copyToClipboard, escapeHtml, formatBytes, formatRelativeTime, ICONS, safeExternalUrl, showToast } from './dom.js';

const TRAILER_ORDER = ['Agent', 'Reviewed-By', 'Checks-Passed', 'Manual-Test', 'Rework-Reason'];

export function renderDetailView(container, state, callbacks) {
  const {
    activeRepo,
    repoInfo,
    selectedRef: ref,
    detailTab,
    compare,
    compareLoading,
    compareError,
    expandedFiles,
    fileFilterQuery,
    diffWrap,
    expandedCommits,
    commitDetails,
    tree,
    treeLoading,
    treeError,
    treePath,
    treeSearch,
    viewingFilePath,
    fileData,
    fileLoading,
    fileError,
    actionBusy,
  } = state;

  if (!ref) {
    container.innerHTML = `<div class="state-card"><p class="state-card-msg">Review ref not found.</p></div>`;
    return;
  }

  const baseBranch = activeRepo.baseBranch || repoInfo?.defaultBranch || 'main';
  const filesCount = compare ? compare.files.length : null;
  const commitsCount = compare ? compare.commits.length : null;

  // If inspecting a full file, render the dedicated mobile File Viewer view
  if (viewingFilePath) {
    renderFullFileScreen(container, {
      activeRepo,
      ref,
      viewingFilePath,
      fileData,
      fileLoading,
      fileError,
      diffWrap,
      callbacks,
    });
    return;
  }

  const isMergedDetected = Boolean(compare && compare.isMergedIntoBase && ref.state.key !== 'merged');
  const hasToken = Boolean(getToken());

  container.innerHTML = `
    <div class="detail-view">
      <div class="detail-tabs" role="tablist" aria-label="Review sections">
        <button type="button" role="tab" aria-selected="${detailTab === 'overview'}" class="detail-tab ${detailTab === 'overview' ? 'is-active' : ''}" data-detail-tab="overview">
          Overview
        </button>
        <button type="button" role="tab" aria-selected="${detailTab === 'changes'}" class="detail-tab ${detailTab === 'changes' ? 'is-active' : ''}" data-detail-tab="changes">
          Changes${filesCount !== null ? ` <span class="tab-badge">${filesCount}</span>` : ''}
        </button>
        <button type="button" role="tab" aria-selected="${detailTab === 'commits'}" class="detail-tab ${detailTab === 'commits' ? 'is-active' : ''}" data-detail-tab="commits">
          Commits${commitsCount !== null ? ` <span class="tab-badge">${commitsCount}</span>` : ''}
        </button>
        <button type="button" role="tab" aria-selected="${detailTab === 'files'}" class="detail-tab ${detailTab === 'files' ? 'is-active' : ''}" data-detail-tab="files">
          Files
        </button>
      </div>

      <div class="detail-tab-body" id="detail-tab-body">
        ${detailTab === 'overview' ? renderOverviewTab({ activeRepo, ref, baseBranch, compare, compareLoading, compareError, isMergedDetected }) : ''}
        ${detailTab === 'changes' ? renderChangesTab({ activeRepo, ref, baseBranch, compare, compareLoading, compareError, expandedFiles, fileFilterQuery, diffWrap }) : ''}
        ${detailTab === 'commits' ? renderCommitsTab({ activeRepo, ref, compare, compareLoading, compareError, expandedCommits, commitDetails, diffWrap }) : ''}
        ${detailTab === 'files' ? renderFilesTab({ tree, treeLoading, treeError, treePath, treeSearch }) : ''}
      </div>

      <div class="action-dock" role="toolbar" aria-label="Review actions">
        <button
          type="button"
          id="btn-action-approve"
          class="dock-btn dock-btn-approve ${ref.state.key === 'approved' ? 'is-current' : ''}"
          ${actionBusy || ref.state.key === 'approved' ? 'disabled' : ''}
        >
          ${ICONS.check}
          <span>${ref.state.key === 'approved' ? 'Approved' : 'Approve'}</span>
          ${!hasToken && ref.state.key !== 'approved' ? `<span class="dock-lock">${ICONS.lock}</span>` : ''}
        </button>

        <button
          type="button"
          id="btn-action-rework"
          class="dock-btn dock-btn-rework"
          ${actionBusy ? 'disabled' : ''}
        >
          ${ICONS.rework}
          <span>Rework</span>
          ${!hasToken ? `<span class="dock-lock">${ICONS.lock}</span>` : ''}
        </button>

        <button
          type="button"
          id="btn-action-more"
          class="dock-btn dock-btn-more"
          aria-label="More actions"
          ${actionBusy ? 'disabled' : ''}
        >
          ${ICONS.more}
          <span>More</span>
        </button>
      </div>
    </div>
  `;

  // Tab switchers
  container.querySelectorAll('[data-detail-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onTabChange(btn.getAttribute('data-detail-tab'));
    });
  });

  // Action dock
  container.querySelector('#btn-action-approve')?.addEventListener('click', () => callbacks.onApprove(ref));
  container.querySelector('#btn-action-rework')?.addEventListener('click', () => callbacks.onRequestRework(ref));
  container.querySelector('#btn-action-more')?.addEventListener('click', () => callbacks.onOpenMoreActions(ref, compare));

  // Bind tab-specific handlers
  if (detailTab === 'overview') {
    bindOverviewEvents(container, ref, baseBranch, callbacks);
  } else if (detailTab === 'changes') {
    bindChangesEvents(container, compare, callbacks);
  } else if (detailTab === 'commits') {
    bindCommitsEvents(container, callbacks);
  } else if (detailTab === 'files') {
    bindFilesEvents(container, callbacks);
  }
}

function renderOverviewTab({ activeRepo, ref, baseBranch, compare, compareLoading, compareError, isMergedDetected }) {
  const relTime = formatRelativeTime(ref.committerEpochSeconds || ref.committerDate);
  const encodedBase = encodePathSegments(baseBranch);
  const compareUrl = `https://github.com/${encodeURIComponent(activeRepo.owner)}/${encodeURIComponent(activeRepo.repo)}/compare/${encodedBase}...${encodeURIComponent(ref.commitHash)}`;
  const treeUrl = `https://github.com/${encodeURIComponent(activeRepo.owner)}/${encodeURIComponent(activeRepo.repo)}/tree/${encodeURIComponent(ref.commitHash)}`;

  // If the tip is a `Rework requested:` empty commit and we have the underlying work commit, display its prose & trailers
  const primaryWork = compare?.workCommit || null;
  const displaySubject = ref.isReworkNoteTip && primaryWork ? primaryWork.subject : ref.subject;
  const displayProse = ref.isReworkNoteTip && primaryWork ? primaryWork.proseBody : ref.proseBody;
  const displayTrailers = ref.isReworkNoteTip && primaryWork
    ? { ...primaryWork.trailers, ...ref.trailers }
    : ref.trailers;

  const trailerEntries = orderedTrailers(displayTrailers);
  const sensitiveFiles = compare?.sensitiveFiles || [];
  const reworkNotes = compare?.reworkNotes || [];

  let compareSummaryHtml = '';
  if (compareLoading && !compare) {
    compareSummaryHtml = `<div class="compare-strip is-loading"><span class="mini-spinner"></span> Comparing against <code>${escapeHtml(baseBranch)}</code>…</div>`;
  } else if (compareError) {
    compareSummaryHtml = `
      <div class="inline-banner banner-danger">
        <span>Could not compare against <code>${escapeHtml(baseBranch)}</code>: ${escapeHtml(compareError)}</span>
        <button type="button" class="text-btn" id="btn-retry-compare">Retry</button>
      </div>
    `;
  } else if (compare) {
    compareSummaryHtml = `
      <div class="compare-strip">
        <div class="compare-stat-group">
          ${compare.isMergedIntoBase
            ? `<span class="merged-pill">Merged into ${escapeHtml(baseBranch)}</span>`
            : `<span class="stat-pill">+${compare.aheadBy} commit${compare.aheadBy === 1 ? '' : 's'}</span>`
          }
          ${compare.behindBy > 0 ? `<span class="stat-pill stat-muted">−${compare.behindBy} behind</span>` : ''}
          <span class="stat-pill">${compare.files.length} file${compare.files.length === 1 ? '' : 's'}</span>
          <span class="stat-add">+${compare.totalAdditions}</span>
          <span class="stat-del">−${compare.totalDeletions}</span>
        </div>
        ${compare.files.length > 0 ? `<button type="button" class="text-btn" id="btn-jump-changes">View Diff ${ICONS.chevronRight}</button>` : ''}
      </div>
    `;
  }

  return `
    <div class="overview-stack">
      <section class="card hero-card">
        <div class="hero-badges">
          <span class="state-badge state-${escapeHtml(ref.state.key)}">${escapeHtml(ref.state.displayName)}</span>
          ${isMergedDetected ? `<span class="state-badge state-merged">In ${escapeHtml(baseBranch)}</span>` : ''}
          <button type="button" class="copy-chip" data-copy-text="${escapeHtml(ref.commitHash)}" data-copy-label="Commit SHA">
            <code>${escapeHtml(ref.shortHash)}</code> ${ICONS.copy}
          </button>
          <span class="hero-date">${escapeHtml(relTime)}</span>
        </div>

        <h1 class="detail-heading">${escapeHtml(displaySubject)}</h1>

        <div class="hero-meta">
          <button type="button" class="ref-path-btn" data-copy-text="${escapeHtml(ref.remoteRefName)}" data-copy-label="Ref path">
            <code>${escapeHtml(ref.remoteRefName)}</code>
            ${ICONS.copy}
          </button>
          <span class="hero-author">by ${escapeHtml(ref.authorName)}</span>
        </div>

        ${compareSummaryHtml}
      </section>

      ${sensitiveFiles.length > 0 ? `
        <section class="alert-card alert-warning" role="alert">
          <div class="alert-head">
            ${ICONS.shieldAlert}
            <strong>Build / Script Changes (${sensitiveFiles.length})</strong>
          </div>
          <p class="alert-desc">Review these build, CI, or script files carefully before running agent code locally:</p>
          <ul class="sensitive-file-list">
            ${sensitiveFiles.map((f) => `
              <li>
                <button type="button" class="sensitive-file-link" data-jump-file="${escapeHtml(f.filename)}">
                  <code>${escapeHtml(f.displayPath)}</code>
                </button>
              </li>
            `).join('')}
          </ul>
        </section>
      ` : ''}

      ${reworkNotes.length > 0 ? `
        <section class="alert-card alert-rework">
          <div class="alert-head">
            ${ICONS.rework}
            <strong>Rework Feedback (${reworkNotes.length})</strong>
          </div>
          ${reworkNotes.map((note) => {
            const noteText = note.proseBody || getTrailer(note.trailers, 'Rework-Reason') || note.subject;
            return `
              <div class="rework-note-item">
                <div class="rework-note-meta">
                  <span>${escapeHtml(note.authorName)}</span>
                  <span>·</span>
                  <span>${escapeHtml(formatRelativeTime(note.date))}</span>
                  <code>${escapeHtml(note.shortHash)}</code>
                </div>
                <p class="rework-note-text">${escapeHtml(noteText)}</p>
              </div>
            `;
          }).join('')}
        </section>
      ` : ''}

      ${displayProse ? `
        <section class="card">
          <h2 class="section-label">Summary</h2>
          <div class="prose-body">${escapeHtml(displayProse)}</div>
        </section>
      ` : ''}

      ${trailerEntries.length > 0 ? `
        <section class="card">
          <h2 class="section-label">Review Trailers</h2>
          <dl class="trailer-list">
            ${trailerEntries.map(([key, val]) => `
              <div class="trailer-item">
                <dt class="trailer-key">${escapeHtml(key)}</dt>
                <dd class="trailer-val ${key.toLowerCase() === 'checks-passed' ? 'is-mono' : ''}">${escapeHtml(val)}</dd>
              </div>
            `).join('')}
          </dl>
        </section>
      ` : ''}

      <section class="card">
        <h2 class="section-label">Shortcuts</h2>
        <div class="shortcut-grid">
          <a class="shortcut-btn" href="${escapeHtml(compareUrl)}" target="_blank" rel="noopener noreferrer">
            ${ICONS.external} <span>Compare on GitHub</span>
          </a>
          <a class="shortcut-btn" href="${escapeHtml(treeUrl)}" target="_blank" rel="noopener noreferrer">
            ${ICONS.folder} <span>Browse on GitHub</span>
          </a>
          <button
            type="button"
            class="shortcut-btn"
            data-copy-text="git fetch origin ${escapeHtml(ref.remoteRefName)} && git checkout --detach FETCH_HEAD"
            data-copy-label="git fetch command"
          >
            ${ICONS.copy} <span>Copy Fetch Cmd</span>
          </button>
          <button type="button" class="shortcut-btn" id="btn-jump-files">
            ${ICONS.file} <span>Explore Files</span>
          </button>
        </div>
      </section>
    </div>
  `;
}

function orderedTrailers(trailers) {
  if (!trailers) return [];
  const entries = Object.entries(trailers);
  if (entries.length === 0) return [];
  const rank = (k) => {
    const idx = TRAILER_ORDER.findIndex((t) => t.toLowerCase() === k.toLowerCase());
    return idx === -1 ? 999 : idx;
  };
  return entries.sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
}

function bindOverviewEvents(container, ref, baseBranch, callbacks) {
  container.querySelectorAll('[data-copy-text]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy-text');
      const label = btn.getAttribute('data-copy-label') || 'Text';
      const ok = await copyToClipboard(text);
      showToast(ok ? `Copied ${label}` : 'Copy failed', ok ? 'success' : 'error');
    });
  });

  container.querySelector('#btn-retry-compare')?.addEventListener('click', () => callbacks.onRetryCompare());
  container.querySelector('#btn-jump-changes')?.addEventListener('click', () => callbacks.onTabChange('changes'));
  container.querySelector('#btn-jump-files')?.addEventListener('click', () => callbacks.onTabChange('files'));

  container.querySelectorAll('[data-jump-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const file = btn.getAttribute('data-jump-file');
      callbacks.onJumpToFileDiff(file);
    });
  });
}

function renderChangesTab({ activeRepo, ref, baseBranch, compare, compareLoading, compareError, expandedFiles, fileFilterQuery, diffWrap }) {
  if (compareLoading && !compare) {
    return `<div class="loading-inline"><div class="spinner" aria-hidden="true"></div><p>Loading diff against <code>${escapeHtml(baseBranch)}</code>…</p></div>`;
  }
  if (compareError) {
    return `
      <div class="state-card state-card-error">
        <h2 class="state-card-title">Diff unavailable</h2>
        <p class="state-card-msg">${escapeHtml(compareError)}</p>
        <div class="state-card-actions">
          <button type="button" class="btn btn-primary" id="btn-retry-compare">Retry</button>
        </div>
      </div>
    `;
  }
  if (!compare || compare.files.length === 0) {
    return `
      <div class="state-card">
        <h2 class="state-card-title">No file differences</h2>
        <p class="state-card-msg">
          ${compare?.isMergedIntoBase
            ? `This ref has no unmerged changes relative to ${escapeHtml(baseBranch)}.`
            : `No changed files were reported against ${escapeHtml(baseBranch)}.`}
        </p>
      </div>
    `;
  }

  const q = String(fileFilterQuery || '').trim().toLowerCase();
  const visibleFiles = q
    ? compare.files.filter((f) => f.filename.toLowerCase().includes(q) || (f.previousFilename && f.previousFilename.toLowerCase().includes(q)))
    : compare.files;

  const allExpanded = visibleFiles.length > 0 && visibleFiles.every((f) => expandedFiles.has(f.filename));

  return `
    <div class="changes-view">
      <div class="changes-toolbar">
        <label class="search-field compact" for="diff-file-filter">
          <span class="search-icon">${ICONS.search}</span>
          <input
            type="search"
            id="diff-file-filter"
            class="search-input"
            placeholder="Filter ${compare.files.length} changed files…"
            value="${escapeHtml(fileFilterQuery)}"
            autocomplete="off"
            spellcheck="false"
          >
        </label>
        <button type="button" class="tool-chip ${diffWrap ? 'is-active' : ''}" id="btn-toggle-wrap" title="Toggle line wrapping">
          ${ICONS.wrap} <span>Wrap</span>
        </button>
        <button type="button" class="tool-chip" id="btn-toggle-expand-all">
          ${allExpanded ? 'Collapse' : 'Expand All'}
        </button>
      </div>

      <div class="changes-stats-bar">
        <span>${visibleFiles.length}${visibleFiles.length !== compare.files.length ? ` of ${compare.files.length}` : ''} files vs <code>${escapeHtml(baseBranch)}</code></span>
        <span class="changes-totals">
          <span class="stat-add">+${compare.totalAdditions}</span>
          <span class="stat-del">−${compare.totalDeletions}</span>
        </span>
      </div>

      ${visibleFiles.length === 0 ? `<div class="state-card"><p class="state-card-msg">No changed files match "${escapeHtml(fileFilterQuery)}".</p></div>` : ''}

      <div class="file-diff-list">
        ${visibleFiles.map((f) => {
          const isOpen = expandedFiles.has(f.filename);
          const dirPart = f.filename.includes('/') ? f.filename.slice(0, f.filename.lastIndexOf('/') + 1) : '';
          const baseName = f.filename.includes('/') ? f.filename.slice(f.filename.lastIndexOf('/') + 1) : f.filename;
          const fallbackBlobUrl = `https://github.com/${encodeURIComponent(activeRepo.owner)}/${encodeURIComponent(activeRepo.repo)}/blob/${encodeURIComponent(ref.commitHash)}/${encodePathSegments(f.filename)}`;
          const fileBlobUrl = safeExternalUrl(f.blobUrl) || fallbackBlobUrl;

          return `
            <article class="file-diff-card ${isOpen ? 'is-open' : ''}" data-file-card="${escapeHtml(f.filename)}">
              <button type="button" class="file-diff-head" data-toggle-file="${escapeHtml(f.filename)}" aria-expanded="${isOpen}">
                <span class="file-status file-status-${escapeHtml(f.status.css)}" title="${escapeHtml(f.status.label)}">${escapeHtml(f.status.code)}</span>
                <span class="file-path-col">
                  <span class="file-name-line">
                    <span class="file-basename">${escapeHtml(baseName)}</span>
                    ${f.isSensitiveBuildFile ? `<span class="build-risk-pill" title="Build or script file">Build</span>` : ''}
                  </span>
                  ${dirPart ? `<span class="file-dir">${escapeHtml(dirPart)}</span>` : ''}
                  ${f.previousFilename && f.previousFilename !== f.filename ? `<span class="file-dir">from ${escapeHtml(f.previousFilename)}</span>` : ''}
                </span>
                <span class="file-diff-nums">
                  ${f.additions > 0 ? `<span class="stat-add">+${f.additions}</span>` : ''}
                  ${f.deletions > 0 ? `<span class="stat-del">−${f.deletions}</span>` : ''}
                </span>
                <span class="file-chevron">${isOpen ? ICONS.chevronDown : ICONS.chevronRight}</span>
              </button>

              ${isOpen ? `
                <div class="file-diff-body">
                  <div class="file-diff-subbar">
                    <code class="subbar-path">${escapeHtml(f.filename)}</code>
                    <div class="subbar-actions">
                      ${f.status.code !== 'D' ? `<button type="button" class="mini-btn" data-open-full-file="${escapeHtml(f.filename)}">Full File</button>` : ''}
                      <a class="mini-btn" href="${escapeHtml(fileBlobUrl)}" target="_blank" rel="noopener noreferrer">GitHub ${ICONS.external}</a>
                    </div>
                  </div>
                  ${renderPatchHtml(f.patch, { filePath: f.filename, wrap: diffWrap, blobUrl: fileBlobUrl })}
                </div>
              ` : ''}
            </article>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function bindChangesEvents(container, compare, callbacks) {
  container.querySelector('#btn-retry-compare')?.addEventListener('click', () => callbacks.onRetryCompare());

  container.querySelector('#diff-file-filter')?.addEventListener('input', (e) => {
    callbacks.onFileFilterChange(e.target.value);
  });

  container.querySelector('#btn-toggle-wrap')?.addEventListener('click', () => {
    callbacks.onToggleDiffWrap();
  });

  container.querySelector('#btn-toggle-expand-all')?.addEventListener('click', () => {
    if (!compare) return;
    callbacks.onToggleExpandAllFiles(compare.files.map((f) => f.filename));
  });

  container.querySelectorAll('[data-toggle-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onToggleFileDiff(btn.getAttribute('data-toggle-file'));
    });
  });

  container.querySelectorAll('[data-open-full-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onOpenFullFile(btn.getAttribute('data-open-full-file'));
    });
  });
}

function renderCommitsTab({ activeRepo, ref, compare, compareLoading, compareError, expandedCommits, commitDetails, diffWrap }) {
  if (compareLoading && !compare) {
    return `<div class="loading-inline"><div class="spinner" aria-hidden="true"></div><p>Loading commit history…</p></div>`;
  }
  if (compareError) {
    return `
      <div class="state-card state-card-error">
        <h2 class="state-card-title">Commits unavailable</h2>
        <p class="state-card-msg">${escapeHtml(compareError)}</p>
        <div class="state-card-actions">
          <button type="button" class="btn btn-primary" id="btn-retry-compare">Retry</button>
        </div>
      </div>
    `;
  }

  // Fallback to showing tip commit if ref is merged/identical to base
  const commits = compare && compare.commits.length > 0
    ? [...compare.commits].reverse()
    : [
        {
          sha: ref.commitHash,
          shortHash: ref.shortHash,
          authorName: ref.authorName,
          date: ref.committerDate,
          subject: ref.subject,
          proseBody: ref.proseBody,
          trailers: ref.trailers,
          isReworkNote: ref.isReworkNoteTip,
          htmlUrl: `https://github.com/${encodeURIComponent(activeRepo.owner)}/${encodeURIComponent(activeRepo.repo)}/commit/${encodeURIComponent(ref.commitHash)}`,
        },
      ];

  return `
    <div class="commits-list">
      ${commits.map((c) => {
        const isOpen = expandedCommits.has(c.sha);
        const detail = commitDetails.get(c.sha);
        return `
          <article class="commit-card ${isOpen ? 'is-open' : ''}">
            <button type="button" class="commit-card-head" data-toggle-commit="${escapeHtml(c.sha)}" aria-expanded="${isOpen}">
              <span class="commit-icon">${ICONS.gitCommit}</span>
              <span class="commit-info">
                <span class="commit-subject-row">
                  <span class="commit-subject">${escapeHtml(c.subject)}</span>
                  ${c.isReworkNote ? `<span class="rework-note-pill">Rework Note</span>` : ''}
                </span>
                <span class="commit-meta-line">
                  <code>${escapeHtml(c.shortHash)}</code>
                  <span>·</span>
                  <span>${escapeHtml(c.authorName)}</span>
                  <span>·</span>
                  <span>${escapeHtml(formatRelativeTime(c.date))}</span>
                </span>
              </span>
              <span class="file-chevron">${isOpen ? ICONS.chevronDown : ICONS.chevronRight}</span>
            </button>

            ${isOpen ? `
              <div class="commit-card-body">
                ${c.proseBody ? `<div class="prose-body commit-prose">${escapeHtml(c.proseBody)}</div>` : ''}
                ${renderCommitDetailBody(detail, diffWrap)}
              </div>
            ` : ''}
          </article>
        `;
      }).join('')}
    </div>
  `;
}

function renderCommitDetailBody(detail, diffWrap) {
  if (!detail || detail.loading) {
    return `<div class="loading-inline compact"><span class="mini-spinner"></span><span>Loading commit patch…</span></div>`;
  }
  if (detail.error) {
    return `<div class="inline-banner banner-danger">${escapeHtml(detail.error)}</div>`;
  }
  if (!detail.data) return '';

  const d = detail.data;
  if (d.files.length === 0) {
    return `<p class="muted-caption">Empty commit (no file changes — metadata or rework note commit).</p>`;
  }

  const safeCommitUrl = safeExternalUrl(d.htmlUrl);
  return `
    <div class="commit-files-meta">
      <span>${d.files.length} file${d.files.length === 1 ? '' : 's'}</span>
      <span class="stat-add">+${d.stats.additions}</span>
      <span class="stat-del">−${d.stats.deletions}</span>
      ${safeCommitUrl ? `<a class="inline-link push-right" href="${escapeHtml(safeCommitUrl)}" target="_blank" rel="noopener noreferrer">GitHub ${ICONS.external}</a>` : ''}
    </div>
    <div class="commit-patches">
      ${d.files.slice(0, 20).map((f) => `
        <div class="commit-patch-item">
          <div class="commit-patch-head">
            <span class="file-status file-status-${escapeHtml(f.status.css)}">${escapeHtml(f.status.code)}</span>
            <code>${escapeHtml(f.displayPath)}</code>
          </div>
          ${renderPatchHtml(f.patch, { filePath: f.filename, wrap: diffWrap })}
        </div>
      `).join('')}
      ${d.files.length > 20 ? `<p class="muted-caption">Showing first 20 of ${d.files.length} files. Open on GitHub for the full commit.</p>` : ''}
    </div>
  `;
}

function bindCommitsEvents(container, callbacks) {
  container.querySelector('#btn-retry-compare')?.addEventListener('click', () => callbacks.onRetryCompare());
  container.querySelectorAll('[data-toggle-commit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onToggleCommit(btn.getAttribute('data-toggle-commit'));
    });
  });
}

function renderFilesTab({ tree, treeLoading, treeError, treePath, treeSearch }) {
  if (treeLoading && !tree) {
    return `<div class="loading-inline"><div class="spinner" aria-hidden="true"></div><p>Loading repository file tree…</p></div>`;
  }
  if (treeError) {
    return `
      <div class="state-card state-card-error">
        <h2 class="state-card-title">File tree unavailable</h2>
        <p class="state-card-msg">${escapeHtml(treeError)}</p>
        <div class="state-card-actions">
          <button type="button" class="btn btn-primary" id="btn-retry-tree">Retry</button>
        </div>
      </div>
    `;
  }
  if (!tree) {
    return `<div class="loading-inline"><div class="spinner" aria-hidden="true"></div><p>Preparing file tree…</p></div>`;
  }

  const query = String(treeSearch || '').trim().toLowerCase();
  const segments = treePath ? treePath.split('/').filter(Boolean) : [];

  let rowsHtml = '';
  if (query) {
    const matches = tree.entries
      .filter((e) => e.type === 'blob' && e.path.toLowerCase().includes(query))
      .slice(0, 120);

    if (matches.length === 0) {
      rowsHtml = `<div class="state-card"><p class="state-card-msg">No files matching "${escapeHtml(treeSearch)}".</p></div>`;
    } else {
      rowsHtml = `
        <div class="tree-list">
          ${matches.map((e) => `
            <button type="button" class="tree-row" data-tree-file="${escapeHtml(e.path)}">
              <span class="tree-icon tree-icon-file">${ICONS.file}</span>
              <span class="tree-path-full">${escapeHtml(e.path)}</span>
              <span class="tree-size">${escapeHtml(formatBytes(e.size || 0))}</span>
            </button>
          `).join('')}
        </div>
      `;
    }
  } else {
    const prefix = treePath ? `${treePath}/` : '';
    const directDirs = new Map();
    const directFiles = [];

    for (const entry of tree.entries) {
      if (!entry.path.startsWith(prefix)) continue;
      const rest = entry.path.slice(prefix.length);
      if (!rest) continue;
      const slash = rest.indexOf('/');
      if (slash === -1) {
        if (entry.type === 'tree') {
          directDirs.set(rest, `${prefix}${rest}`);
        } else if (entry.type === 'blob') {
          directFiles.push({ name: rest, path: entry.path, size: entry.size || 0 });
        }
      } else {
        const dirName = rest.slice(0, slash);
        if (!directDirs.has(dirName)) {
          directDirs.set(dirName, `${prefix}${dirName}`);
        }
      }
    }

    const sortedDirs = [...directDirs.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    directFiles.sort((a, b) => a.name.localeCompare(b.name));

    const parentPath = segments.length > 1 ? segments.slice(0, -1).join('/') : '';

    rowsHtml = `
      <div class="tree-list">
        ${treePath ? `
          <button type="button" class="tree-row tree-row-up" data-tree-dir="${escapeHtml(parentPath)}">
            <span class="tree-icon">${ICONS.folder}</span>
            <span class="tree-name">..</span>
            <span class="tree-size">Up</span>
          </button>
        ` : ''}
        ${sortedDirs.map(([name, fullPath]) => `
          <button type="button" class="tree-row" data-tree-dir="${escapeHtml(fullPath)}">
            <span class="tree-icon tree-icon-dir">${ICONS.folder}</span>
            <span class="tree-name">${escapeHtml(name)}/</span>
            <span class="tree-chevron">${ICONS.chevronRight}</span>
          </button>
        `).join('')}
        ${directFiles.map((f) => `
          <button type="button" class="tree-row" data-tree-file="${escapeHtml(f.path)}">
            <span class="tree-icon tree-icon-file">${ICONS.file}</span>
            <span class="tree-name">${escapeHtml(f.name)}</span>
            <span class="tree-size">${escapeHtml(formatBytes(f.size))}</span>
          </button>
        `).join('')}
      </div>
    `;
  }

  return `
    <div class="files-view">
      <div class="files-search-bar">
        <label class="search-field compact" for="tree-search-input">
          <span class="search-icon">${ICONS.search}</span>
          <input
            type="search"
            id="tree-search-input"
            class="search-input"
            placeholder="Find file in repository…"
            value="${escapeHtml(treeSearch)}"
            autocomplete="off"
            spellcheck="false"
          >
          ${treeSearch ? `<button type="button" class="search-clear" id="btn-clear-tree-search" aria-label="Clear">×</button>` : ''}
        </label>
      </div>

      ${!query ? `
        <nav class="breadcrumbs" aria-label="Directory path">
          <button type="button" class="crumb-btn ${!treePath ? 'is-current' : ''}" data-tree-dir="">root</button>
          ${segments.map((seg, idx) => {
            const pathUpTo = segments.slice(0, idx + 1).join('/');
            const isLast = idx === segments.length - 1;
            return `<span class="crumb-sep">/</span><button type="button" class="crumb-btn ${isLast ? 'is-current' : ''}" data-tree-dir="${escapeHtml(pathUpTo)}">${escapeHtml(seg)}</button>`;
          }).join('')}
        </nav>
      ` : ''}

      ${tree.truncated ? `<div class="inline-banner">Large repository tree was truncated by GitHub API. Some deep files may require opening GitHub directly.</div>` : ''}

      ${rowsHtml}
    </div>
  `;
}

function bindFilesEvents(container, callbacks) {
  container.querySelector('#btn-retry-tree')?.addEventListener('click', () => callbacks.onRetryTree());

  container.querySelector('#tree-search-input')?.addEventListener('input', (e) => {
    callbacks.onTreeSearchChange(e.target.value);
  });

  container.querySelector('#btn-clear-tree-search')?.addEventListener('click', () => {
    callbacks.onTreeSearchChange('');
  });

  container.querySelectorAll('[data-tree-dir]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onNavigateTreeDir(btn.getAttribute('data-tree-dir'));
    });
  });

  container.querySelectorAll('[data-tree-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onOpenFullFile(btn.getAttribute('data-tree-file'));
    });
  });
}

function renderFullFileScreen(container, { activeRepo, ref, viewingFilePath, fileData, fileLoading, fileError, diffWrap, callbacks }) {
  const githubUrl = `https://github.com/${encodeURIComponent(activeRepo.owner)}/${encodeURIComponent(activeRepo.repo)}/blob/${encodeURIComponent(ref.commitHash)}/${encodePathSegments(viewingFilePath)}`;
  const langLabel = languageDisplayName(detectLanguage(viewingFilePath));

  container.innerHTML = `
    <div class="file-viewer-screen">
      <div class="file-viewer-bar">
        <button type="button" class="tool-chip" id="btn-close-file-viewer">← Back</button>
        <div class="file-viewer-title-wrap">
          <h1 class="file-viewer-path">${escapeHtml(viewingFilePath)}</h1>
          <span class="file-viewer-sub">@ <code>${escapeHtml(ref.shortHash)}</code>${fileData ? ` · ${escapeHtml(formatBytes(fileData.size))}` : ''}${langLabel ? ` · ${escapeHtml(langLabel)}` : ''}</span>
        </div>
      </div>

      <div class="file-viewer-tools">
        <button type="button" class="tool-chip ${diffWrap ? 'is-active' : ''}" id="btn-file-wrap">
          ${ICONS.wrap} Wrap
        </button>
        <button type="button" class="tool-chip" id="btn-file-copy-path">
          ${ICONS.copy} Path
        </button>
        ${fileData?.text !== null && fileData?.text !== undefined ? `
          <button type="button" class="tool-chip" id="btn-file-copy-code">
            ${ICONS.copy} Copy Code
          </button>
        ` : ''}
        <a class="tool-chip" href="${escapeHtml(githubUrl)}" target="_blank" rel="noopener noreferrer">
          ${ICONS.external} GitHub
        </a>
      </div>

      <div class="file-viewer-content">
        ${fileLoading ? `<div class="loading-inline"><div class="spinner" aria-hidden="true"></div><p>Loading file…</p></div>` : ''}
        ${!fileLoading && fileError ? `
          <div class="state-card state-card-error">
            <h2 class="state-card-title">Unable to load file</h2>
            <p class="state-card-msg">${escapeHtml(fileError)}</p>
          </div>
        ` : ''}
        ${!fileLoading && !fileError && fileData ? renderFileViewerHtml(fileData, { wrap: diffWrap }) : ''}
      </div>
    </div>
  `;

  container.querySelector('#btn-close-file-viewer')?.addEventListener('click', () => callbacks.onCloseFullFile());
  container.querySelector('#btn-file-wrap')?.addEventListener('click', () => callbacks.onToggleDiffWrap());
  container.querySelector('#btn-file-copy-path')?.addEventListener('click', async () => {
    const ok = await copyToClipboard(viewingFilePath);
    showToast(ok ? 'Copied file path' : 'Copy failed', ok ? 'success' : 'error');
  });
  container.querySelector('#btn-file-copy-code')?.addEventListener('click', async () => {
    if (fileData?.text == null) return;
    const ok = await copyToClipboard(fileData.text);
    showToast(ok ? 'Copied file contents' : 'Copy failed', ok ? 'success' : 'error');
  });
}
