// Bottom-sheet modals: Repo Switcher, Settings & GitHub Token, Request Rework, More Actions, Confirm Delete.

import { apiState, verifyToken } from '../github.js';
import {
  buildAgentReworkPrompt,
  encodePathSegments,
  normalizePrefix,
  parseRepoInput,
  REVIEW_STATES,
  suggestBranchName,
} from '../parser.js';
import {
  clearCaches,
  getActiveRepo,
  getToken,
  loadPrefs,
  loadSavedRepos,
  removeRepo,
  repoId,
  setToken,
  upsertRepo,
} from '../storage.js';
import { closeSheet, copyToClipboard, escapeHtml, ICONS, openSheet, showToast } from './dom.js';

export function openRepoSwitcherSheet({ activeRepo, onSelectRepo, onReposChanged }) {
  const repos = loadSavedRepos();
  const activeKey = repoId(activeRepo).toLowerCase();

  const bodyHtml = `
    <div class="sheet-section">
      <div class="section-label">Saved Repositories</div>
      <div class="repo-list">
        ${repos.map((r) => {
          const id = repoId(r);
          const isActive = id.toLowerCase() === activeKey;
          return `
            <div class="repo-row ${isActive ? 'is-active' : ''}">
              <button type="button" class="repo-row-main" data-pick-repo="${escapeHtml(id)}">
                <span class="repo-row-name">${escapeHtml(id)}</span>
                <span class="repo-row-meta">
                  <code>${escapeHtml(r.refPrefix)}*</code>
                  ${r.baseBranch ? ` · base <code>${escapeHtml(r.baseBranch)}</code>` : ' · auto base'}
                </span>
              </button>
              ${repos.length > 1 ? `
                <button type="button" class="icon-btn subtle-danger" data-remove-repo="${escapeHtml(id)}" aria-label="Remove ${escapeHtml(id)}">
                  ${ICONS.trash}
                </button>
              ` : ''}
            </div>
          `;
        }).join('')}
      </div>
    </div>

    <form id="add-repo-form" class="sheet-section form-stack">
      <div class="section-label">Add or Update Repository</div>
      <label class="field-label">
        <span>GitHub repository</span>
        <input
          type="text"
          name="repoInput"
          class="text-input"
          placeholder="owner/repo or https://github.com/owner/repo"
          autocomplete="off"
          spellcheck="false"
          required
        >
      </label>

      <div class="field-row-2">
        <label class="field-label">
          <span>Ref prefix</span>
          <input
            type="text"
            name="refPrefix"
            class="text-input mono-input"
            value="refs/review/"
            placeholder="refs/review/"
            autocomplete="off"
            spellcheck="false"
          >
        </label>
        <label class="field-label">
          <span>Base branch (optional)</span>
          <input
            type="text"
            name="baseBranch"
            class="text-input mono-input"
            placeholder="auto-detect"
            autocomplete="off"
            spellcheck="false"
          >
        </label>
      </div>

      <p id="add-repo-error" class="field-error hidden"></p>

      <button type="submit" class="btn btn-primary btn-full">Save & Open Repository</button>
    </form>
  `;

  openSheet({
    title: 'Repositories',
    subtitle: 'Switch repos or customize ref prefix & base branch',
    bodyHtml,
    onMount(panel) {
      panel.querySelectorAll('[data-pick-repo]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pickedId = btn.getAttribute('data-pick-repo');
          const found = loadSavedRepos().find((r) => repoId(r).toLowerCase() === pickedId.toLowerCase());
          if (found) {
            closeSheet();
            onSelectRepo(found);
          }
        });
      });

      panel.querySelectorAll('[data-remove-repo]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.getAttribute('data-remove-repo');
          const [owner, repo] = target.split('/');
          removeRepo(owner, repo);
          onReposChanged();
          openRepoSwitcherSheet({ activeRepo: getActiveRepo(), onSelectRepo, onReposChanged });
        });
      });

      const form = panel.querySelector('#add-repo-form');
      const errEl = panel.querySelector('#add-repo-error');
      form?.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const parsed = parseRepoInput(fd.get('repoInput'));
        if (!parsed) {
          errEl.textContent = 'Enter a valid GitHub repo like "owner/repo" or a github.com URL.';
          errEl.classList.remove('hidden');
          return;
        }
        const saved = upsertRepo({
          owner: parsed.owner,
          repo: parsed.repo,
          refPrefix: normalizePrefix(fd.get('refPrefix') || 'refs/review/'),
          baseBranch: String(fd.get('baseBranch') || '').trim(),
        });
        closeSheet();
        onSelectRepo(saved);
      });
    },
  });
}

export function openSettingsSheet({ canInstallPwa, onTriggerInstall, onTokenChanged, onThemeChanged, onClearCache }) {
  const token = getToken();
  const prefs = loadPrefs();
  const rl = apiState.rateLimit;
  const user = apiState.authenticatedUser;

  const rateText = rl
    ? `${rl.remaining.toLocaleString()} / ${rl.limit.toLocaleString()} API requests remaining`
    : token
      ? 'Token configured (up to 5,000 req/hr)'
      : 'Unauthenticated (60 req/hr on public repos)';

  const bodyHtml = `
    <div class="sheet-section form-stack">
      <div class="section-label">GitHub Access Token</div>
      <p class="sheet-help">
        Optional for reading public repos. Required for private repos, 5,000 req/hr rate limits, and review actions (Approve, Request Rework, Promote, Delete).
      </p>

      <div id="token-status-box" class="token-status-box ${token ? 'is-connected' : ''}">
        <div class="token-status-line">
          <span class="token-dot ${token ? 'is-on' : ''}"></span>
          <strong id="token-user-label">${user ? `Signed in as @${escapeHtml(user.login)}` : token ? 'Token saved in this browser' : 'Read-only mode (no token)'}</strong>
        </div>
        <span class="token-rate-label" id="token-rate-label">${escapeHtml(rateText)}</span>
      </div>

      <label class="field-label">
        <span>Fine-grained Personal Access Token</span>
        <div class="input-with-btn">
          <input
            type="password"
            id="pat-input"
            class="text-input mono-input"
            value="${escapeHtml(token)}"
            placeholder="github_pat_..."
            autocomplete="off"
            spellcheck="false"
          >
          <button type="button" class="mini-btn" id="btn-toggle-pat-vis">Show</button>
        </div>
      </label>

      <p id="pat-feedback" class="field-error hidden"></p>

      <div class="btn-row">
        <button type="button" class="btn btn-primary" id="btn-save-pat">Save & Verify</button>
        ${token ? `<button type="button" class="btn btn-danger-outline" id="btn-clear-pat">Remove Token</button>` : ''}
      </div>

      <details class="setup-guide">
        <summary>How to create a minimal GitHub token (30 sec)</summary>
        <ol class="guide-steps">
          <li>Open <a class="inline-link" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">GitHub Fine-grained Tokens ${ICONS.external}</a>.</li>
          <li>Under <strong>Repository access</strong>, pick <em>Only select repositories</em> (e.g. <code>Alchitry-Labs-V2</code>).</li>
          <li>Under <strong>Repository permissions</strong>, set <strong>Contents</strong> to <strong>Read and write</strong>.</li>
          <li>Generate the token and paste it above. It is saved only in this device's <code>localStorage</code> and sent directly to <code>api.github.com</code>.</li>
        </ol>
      </details>
    </div>

    <div class="sheet-section">
      <div class="section-label">Appearance</div>
      <div class="segmented-control" role="radiogroup" aria-label="Color theme">
        ${['system', 'dark', 'light'].map((mode) => `
          <button type="button" class="seg-btn ${prefs.theme === mode ? 'is-active' : ''}" data-theme-choice="${mode}">
            ${mode[0].toUpperCase() + mode.slice(1)}
          </button>
        `).join('')}
      </div>
    </div>

    <div class="sheet-section">
      <div class="section-label">Android Home Screen App</div>
      ${canInstallPwa ? `
        <button type="button" class="btn btn-secondary btn-full" id="btn-sheet-install-pwa">
          Install App on This Device
        </button>
      ` : `
        <p class="sheet-help">
          In Chrome on Android, open the <strong>⋮</strong> browser menu and tap <strong>Add to Home screen</strong> → <strong>Install</strong> to run full-screen like a native app.
        </p>
      `}
    </div>

    <div class="sheet-section">
      <button type="button" class="btn btn-secondary btn-full" id="btn-clear-cache">
        Clear Local Commit Cache
      </button>
    </div>
  `;

  let verifyAbort = null;

  openSheet({
    title: 'Settings',
    subtitle: 'GitHub token, theme & cache',
    bodyHtml,
    onClose() {
      if (verifyAbort) {
        verifyAbort.abort();
        verifyAbort = null;
      }
    },
    onMount(panel) {
      const patInput = panel.querySelector('#pat-input');
      const toggleBtn = panel.querySelector('#btn-toggle-pat-vis');
      const saveBtn = panel.querySelector('#btn-save-pat');
      const clearBtn = panel.querySelector('#btn-clear-pat');
      const feedback = panel.querySelector('#pat-feedback');
      const userLabel = panel.querySelector('#token-user-label');
      const rateLabel = panel.querySelector('#token-rate-label');

      toggleBtn?.addEventListener('click', () => {
        const showing = patInput.type === 'text';
        patInput.type = showing ? 'password' : 'text';
        toggleBtn.textContent = showing ? 'Show' : 'Hide';
      });

      saveBtn?.addEventListener('click', async () => {
        const val = patInput.value.trim();
        feedback.classList.add('hidden');

        if (!val) {
          setToken('');
          clearCaches();
          apiState.authenticatedUser = null;
          showToast('Token cleared (read-only mode)', 'info');
          onTokenChanged();
          closeSheet();
          return;
        }

        if (verifyAbort) verifyAbort.abort();
        verifyAbort = new AbortController();
        const { signal } = verifyAbort;

        saveBtn.disabled = true;
        saveBtn.textContent = 'Verifying…';
        try {
          const verified = await verifyToken(val, signal);
          if (signal.aborted || !panel.isConnected) return;
          // Only persist the token after GitHub accepts it; clear caches if switching credentials
          setToken(val);
          clearCaches();
          if (verified) {
            userLabel.textContent = `Signed in as @${verified.login}`;
          }
          if (apiState.rateLimit) {
            rateLabel.textContent = `${apiState.rateLimit.remaining.toLocaleString()} / ${apiState.rateLimit.limit.toLocaleString()} API requests remaining`;
          }
          showToast(`Verified as @${verified?.login || 'GitHub user'}`, 'success');
          onTokenChanged();
          closeSheet();
        } catch (err) {
          if (signal.aborted || err?.name === 'AbortError' || !panel.isConnected) return;
          feedback.textContent = err.message || 'Token verification failed.';
          feedback.classList.remove('hidden');
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save & Verify';
        }
      });

      clearBtn?.addEventListener('click', () => {
        setToken('');
        clearCaches();
        apiState.authenticatedUser = null;
        showToast('GitHub token removed', 'info');
        onTokenChanged();
        closeSheet();
      });

      panel.querySelectorAll('[data-theme-choice]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const theme = btn.getAttribute('data-theme-choice');
          panel.querySelectorAll('[data-theme-choice]').forEach((b) => b.classList.toggle('is-active', b === btn));
          onThemeChanged(theme);
        });
      });

      panel.querySelector('#btn-sheet-install-pwa')?.addEventListener('click', () => {
        closeSheet();
        onTriggerInstall();
      });

      panel.querySelector('#btn-clear-cache')?.addEventListener('click', () => {
        clearCaches();
        onClearCache();
        showToast('Local cache cleared', 'success');
      });
    },
  });
}

export function openRequestReworkSheet({ activeRepo, ref, onSubmit }) {
  const bodyHtml = `
    <form id="rework-form" class="form-stack">
      <p class="sheet-help">
        Moves <code>${escapeHtml(ref.relativePath)}</code> to <code>rework/${escapeHtml(ref.slug)}</code>.
        When notes are provided, an empty <code>Rework requested:</code> commit with a <code>Rework-Reason:</code> trailer is attached at the tip—identical to the RustRover plugin.
      </p>

      <label class="field-label">
        <span>Rework notes (optional, recommended)</span>
        <textarea
          name="feedback"
          id="rework-feedback-input"
          class="text-area"
          rows="5"
          placeholder="Describe what needs to be fixed or changed…"
        ></textarea>
      </label>

      <label class="checkbox-row">
        <input type="checkbox" name="copyPrompt" checked>
        <span>Copy ready-to-paste Agent Rework Prompt after pushing</span>
      </label>

      <p id="rework-error" class="field-error hidden"></p>

      <div class="btn-row">
        <button type="button" class="btn btn-secondary" data-sheet-dismiss="true">Cancel</button>
        <button type="submit" class="btn btn-amber" id="btn-submit-rework">Send to Rework</button>
      </div>
    </form>
  `;

  openSheet({
    title: 'Request Rework',
    subtitle: ref.slug,
    bodyHtml,
    onMount(panel) {
      const form = panel.querySelector('#rework-form');
      const submitBtn = panel.querySelector('#btn-submit-rework');
      const errEl = panel.querySelector('#rework-error');
      const input = panel.querySelector('#rework-feedback-input');
      input?.focus();

      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const feedback = String(fd.get('feedback') || '').trim();
        const shouldCopy = fd.get('copyPrompt') === 'on';

        errEl.classList.add('hidden');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Updating ref…';

        try {
          await onSubmit(feedback);
          if (shouldCopy) {
            const prompt = buildAgentReworkPrompt({
              remoteName: 'origin',
              remotePrefix: activeRepo.refPrefix,
              slug: ref.slug,
              feedback,
            });
            await copyToClipboard(prompt);
          }
          closeSheet();
          showToast(
            shouldCopy ? 'Moved to rework/ & copied agent prompt' : 'Moved ref to rework/',
            'success'
          );
        } catch (err) {
          errEl.textContent = err.message || 'Failed to update ref.';
          errEl.classList.remove('hidden');
          submitBtn.disabled = false;
          submitBtn.textContent = 'Send to Rework';
        }
      });
    },
  });
}

export function openMoreActionsSheet({
  activeRepo,
  baseBranch,
  ref,
  onMoveState,
  onPromote,
  onDelete,
  onRequireToken,
}) {
  const hasToken = Boolean(getToken());
  const states = ['ready', 'approved', 'rework', 'wip', 'merged'];
  const suggestedBranch = suggestBranchName(ref.slug);
  const encodedBase = encodePathSegments(baseBranch);
  const compareUrl = `https://github.com/${encodeURIComponent(activeRepo.owner)}/${encodeURIComponent(activeRepo.repo)}/compare/${encodedBase}...${encodeURIComponent(ref.commitHash)}`;
  const treeUrl = `https://github.com/${encodeURIComponent(activeRepo.owner)}/${encodeURIComponent(activeRepo.repo)}/tree/${encodeURIComponent(ref.commitHash)}`;

  const bodyHtml = `
    <div class="sheet-section">
      <div class="section-label">Move Review State ${!hasToken ? '(Requires Token)' : ''}</div>
      <div class="state-move-grid">
        ${states.map((key) => {
          const st = REVIEW_STATES[key];
          const isCurrent = ref.state.key === key;
          return `
            <button
              type="button"
              class="state-move-btn ${isCurrent ? 'is-current' : ''}"
              data-move-state="${key}"
              ${isCurrent ? 'disabled' : ''}
            >
              <span class="state-dot state-dot-${key}"></span>
              <span>${escapeHtml(st.displayName)}</span>
            </button>
          `;
        }).join('')}
      </div>
    </div>

    <form id="promote-form" class="sheet-section form-stack">
      <div class="section-label">Promote to Standard Branch</div>
      <label class="field-label">
        <span>Target branch (<code>refs/heads/…</code>)</span>
        <input
          type="text"
          name="branchName"
          class="text-input mono-input"
          value="${escapeHtml(suggestedBranch)}"
          autocomplete="off"
          spellcheck="false"
          required
        >
      </label>
      <label class="checkbox-row">
        <input type="checkbox" name="deleteAfter">
        <span>Delete <code>${escapeHtml(ref.relativePath)}</code> after promoting</span>
      </label>
      <p id="promote-error" class="field-error hidden"></p>
      <button type="submit" class="btn btn-secondary btn-full" id="btn-promote-submit">
        ${ICONS.gitBranch} Promote to Branch
      </button>
    </form>

    <div class="sheet-section action-list">
      <div class="section-label">Copy & Links</div>
      <button type="button" class="list-action-btn" id="btn-copy-rework-prompt">
        ${ICONS.copy} <span>Copy Agent Rework Prompt</span>
      </button>
      <button type="button" class="list-action-btn" id="btn-copy-fetch-cmd">
        ${ICONS.copy} <span>Copy git fetch & checkout command</span>
      </button>
      <a class="list-action-btn" href="${escapeHtml(compareUrl)}" target="_blank" rel="noopener noreferrer">
        ${ICONS.external} <span>Compare against ${escapeHtml(baseBranch)} on GitHub</span>
      </a>
      <a class="list-action-btn" href="${escapeHtml(treeUrl)}" target="_blank" rel="noopener noreferrer">
        ${ICONS.folder} <span>Browse commit tree on GitHub</span>
      </a>
    </div>

    <div class="sheet-section">
      <button type="button" class="btn btn-danger btn-full" id="btn-delete-ref">
        ${ICONS.trash} Delete Remote Review Ref
      </button>
    </div>
  `;

  openSheet({
    title: 'Review Actions',
    subtitle: ref.remoteRefName,
    bodyHtml,
    onMount(panel) {
      panel.querySelectorAll('[data-move-state]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetState = btn.getAttribute('data-move-state');
          closeSheet();
          if (!getToken()) {
            onRequireToken();
            return;
          }
          onMoveState(targetState);
        });
      });

      panel.querySelector('#promote-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!getToken()) {
          closeSheet();
          onRequireToken();
          return;
        }
        const form = e.currentTarget;
        const fd = new FormData(form);
        const branchName = String(fd.get('branchName') || '').trim();
        const deleteAfter = fd.get('deleteAfter') === 'on';
        const submitBtn = panel.querySelector('#btn-promote-submit');
        const errEl = panel.querySelector('#promote-error');

        errEl?.classList.add('hidden');
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Promoting…';
        }
        try {
          await onPromote(branchName, deleteAfter);
          if (panel.isConnected) closeSheet();
        } catch (err) {
          if (!panel.isConnected) return;
          if (errEl) {
            errEl.textContent = err.message || 'Failed to promote ref.';
            errEl.classList.remove('hidden');
          }
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = `${ICONS.gitBranch} Promote to Branch`;
          }
        }
      });

      panel.querySelector('#btn-copy-rework-prompt')?.addEventListener('click', async () => {
        const prompt = buildAgentReworkPrompt({
          remoteName: 'origin',
          remotePrefix: activeRepo.refPrefix,
          slug: ref.slug,
          feedback: ref.reworkReason || '',
        });
        const ok = await copyToClipboard(prompt);
        closeSheet();
        showToast(ok ? 'Copied Agent Rework Prompt' : 'Copy failed', ok ? 'success' : 'error');
      });

      panel.querySelector('#btn-copy-fetch-cmd')?.addEventListener('click', async () => {
        const cmd = `git fetch origin ${ref.remoteRefName} && git checkout --detach FETCH_HEAD`;
        const ok = await copyToClipboard(cmd);
        closeSheet();
        showToast(ok ? 'Copied git fetch command' : 'Copy failed', ok ? 'success' : 'error');
      });

      panel.querySelector('#btn-delete-ref')?.addEventListener('click', () => {
        if (!getToken()) {
          closeSheet();
          onRequireToken();
          return;
        }
        openConfirmDeleteSheet({
          title: 'Delete Review Ref?',
          message: `Permanently delete ${ref.remoteRefName} (${ref.shortHash}) from GitHub?`,
          confirmLabel: 'Delete Ref',
          onConfirm: onDelete,
        });
      });
    },
  });
}

export function openConfirmDeleteSheet({ title, message, items = [], confirmLabel = 'Delete', onConfirm }) {
  const bodyHtml = `
    <div class="form-stack">
      <p class="sheet-help">${escapeHtml(message)}</p>
      ${items.length > 0 ? `
        <ul class="confirm-ref-list">
          ${items.map((item) => `<li><code>${escapeHtml(item)}</code></li>`).join('')}
        </ul>
      ` : ''}
      <p id="confirm-delete-err" class="field-error hidden"></p>
      <div class="btn-row">
        <button type="button" class="btn btn-secondary" data-sheet-dismiss="true">Cancel</button>
        <button type="button" class="btn btn-danger" id="btn-confirm-delete">${escapeHtml(confirmLabel)}</button>
      </div>
    </div>
  `;

  openSheet({
    title,
    bodyHtml,
    onMount(panel) {
      const btn = panel.querySelector('#btn-confirm-delete');
      const errEl = panel.querySelector('#confirm-delete-err');
      btn?.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Deleting…';
        errEl.classList.add('hidden');
        try {
          await onConfirm();
          closeSheet();
        } catch (err) {
          errEl.textContent = err.message || 'Delete failed.';
          errEl.classList.remove('hidden');
          btn.disabled = false;
          btn.textContent = confirmLabel;
        }
      });
    },
  });
}
