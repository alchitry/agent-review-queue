// Core ref, trailer, diff, and prompt parsing utilities.
// Kept 1:1 with com.alchitry.agentreview.git.ReviewRefParser so mobile and desktop stay interoperable.

export const REVIEW_STATES = Object.freeze({
  ready: { key: 'ready', segment: 'ready', displayName: 'Ready', sortOrder: 0 },
  approved: { key: 'approved', segment: 'approved', displayName: 'Approved', sortOrder: 1 },
  rework: { key: 'rework', segment: 'rework', displayName: 'Rework', sortOrder: 2 },
  wip: { key: 'wip', segment: 'wip', displayName: 'WIP', sortOrder: 3 },
  merged: { key: 'merged', segment: 'merged', displayName: 'Merged', sortOrder: 4 },
  other: { key: 'other', segment: '', displayName: 'Other', sortOrder: 5 },
});

export const STATE_ORDER = ['ready', 'approved', 'rework', 'wip', 'merged', 'other'];

const TRAILER_LINE_REGEX = /^([A-Za-z][A-Za-z0-9-]*)\s*:\s*(.+)$/;

const SENSITIVE_EXACT_NAMES = new Set([
  'cargo.toml',
  'build.rs',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'package.json',
  'makefile',
  'gnumakefile',
  'cmakelists.txt',
  'justfile',
  'dockerfile',
  'flake.nix',
  'shell.nix',
  'default.nix',
  'pyproject.toml',
  'setup.py',
  'rakefile',
  'gemfile',
]);

const SENSITIVE_EXTENSIONS = [
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.ps1',
  '.bat',
  '.cmd',
  '.mk',
];

export function stateFromSegment(segment) {
  const lower = String(segment || '').toLowerCase();
  if (lower && REVIEW_STATES[lower] && REVIEW_STATES[lower].segment) {
    return REVIEW_STATES[lower];
  }
  return REVIEW_STATES.other;
}

export function normalizePrefix(raw) {
  const trimmed = String(raw || '').trim() || 'refs/review/';
  const withRefs = trimmed.startsWith('refs/')
    ? trimmed
    : `refs/${trimmed.replace(/^\/+/, '')}`;
  return withRefs.endsWith('/') ? withRefs : `${withRefs}/`;
}

export function matchingRefQueryPath(remotePrefix) {
  const normalized = normalizePrefix(remotePrefix);
  return normalized.replace(/^refs\//, '').replace(/\/+$/, '');
}

export function parseStateAndSlug(relativePath) {
  const clean = String(relativePath || '').replace(/^\/+|\/+$/g, '');
  const slashIdx = clean.indexOf('/');
  if (slashIdx <= 0) {
    return { state: REVIEW_STATES.other, slug: clean };
  }
  const firstSegment = clean.slice(0, slashIdx);
  const remainder = clean.slice(slashIdx + 1);
  const state = stateFromSegment(firstSegment);
  if (state.key !== 'other' && remainder.length > 0) {
    return { state, slug: remainder };
  }
  return { state: REVIEW_STATES.other, slug: clean };
}

export function parseTrailers(body) {
  if (!body || !body.trim()) return {};
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && !lines[lines.length - 1].trim()) {
    lines.pop();
  }
  if (lines.length === 0) return {};

  let blockStart = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) {
      blockStart = i + 1;
      break;
    }
  }
  const paragraph = lines.slice(blockStart);
  const trailers = {};
  let lastKey = null;

  for (const line of paragraph) {
    if (lastKey !== null && (line.startsWith(' ') || line.startsWith('\t'))) {
      trailers[lastKey] = `${trailers[lastKey]} ${line.trim()}`;
      continue;
    }
    const match = TRAILER_LINE_REGEX.exec(line.trim());
    if (match) {
      const key = match[1];
      const value = match[2].trim();
      trailers[key] = value;
      lastKey = key;
    } else {
      return {};
    }
  }

  return trailers;
}

export function splitCommitMessage(fullMessage) {
  const normalized = String(fullMessage || '').replace(/\r\n/g, '\n');
  const firstNl = normalized.indexOf('\n');
  const subject = (firstNl === -1 ? normalized : normalized.slice(0, firstNl)).trim();
  const body = (firstNl === -1 ? '' : normalized.slice(firstNl + 1)).trim();
  const trailers = parseTrailers(body);

  let proseBody = body;
  if (Object.keys(trailers).length > 0) {
    const lines = body.split('\n');
    while (lines.length > 0 && !lines[lines.length - 1].trim()) {
      lines.pop();
    }
    let blockStart = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) {
        blockStart = i + 1;
        break;
      }
    }
    proseBody = lines.slice(0, blockStart).join('\n').trim();
  }

  return { subject, body, proseBody, trailers };
}

export function getTrailer(trailers, name) {
  if (!trailers) return null;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(trailers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

export function isReworkNoteCommit(message) {
  return String(message || '').trimStart().startsWith('Rework requested:');
}

export function isSensitiveBuildFile(filePath) {
  const normalized = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  const lastSlash = normalized.lastIndexOf('/');
  const fileName = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);

  if (SENSITIVE_EXACT_NAMES.has(fileName)) return true;
  if (SENSITIVE_EXTENSIONS.some((ext) => fileName.endsWith(ext))) return true;
  if (normalized === '.cargo/config' || normalized === '.cargo/config.toml') return true;
  if (normalized.endsWith('/.cargo/config') || normalized.endsWith('/.cargo/config.toml')) return true;
  if (normalized.startsWith('.github/workflows/')) return true;

  return false;
}

export function buildRemoteRefPath(remotePrefix, stateKey, slug) {
  const normalized = normalizePrefix(remotePrefix);
  const cleanSlug = String(slug || '').replace(/^\/+|\/+$/g, '');
  const state = REVIEW_STATES[stateKey] || REVIEW_STATES.other;
  if (state.key === 'other' || !state.segment) {
    return `${normalized}${cleanSlug}`;
  }
  return `${normalized}${state.segment}/${cleanSlug}`;
}

export function suggestBranchName(slug) {
  const cleaned = String(slug || '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/[^A-Za-z0-9._/-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/\/+/g, '/')
    .replace(/^[-/.]+|[-/.]+$/g, '');
  return cleaned || 'agent-review';
}

export function buildReworkCommitMessage(slug, feedback) {
  const trimmed = String(feedback || '').trim();
  const singleLineSummary = trimmed
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, 240);

  return `Rework requested: ${slug}\n\n${trimmed}\n\nRework-Reason: ${singleLineSummary}`;
}

export function buildAgentReworkPrompt({
  remoteName = 'origin',
  remotePrefix = 'refs/review/',
  slug,
  feedback = '',
}) {
  const reworkRef = buildRemoteRefPath(remotePrefix, 'rework', slug);
  const readyRef = buildRemoteRefPath(remotePrefix, 'ready', slug);
  const cleanRemote = String(remoteName || '').trim() || 'origin';
  const lines = [
    `Please rework \`${reworkRef}\`.`,
    'Fetch it first with:',
    `\`git fetch ${cleanRemote} ${reworkRef} && git checkout --detach FETCH_HEAD\``,
  ];
  const trimmedFeedback = String(feedback || '').trim();
  if (trimmedFeedback) {
    lines.push('', 'Feedback:', trimmedFeedback);
  }
  lines.push(
    '',
    `When updated and verified, push back with: \`git push -f ${cleanRemote} HEAD:${readyRef} :${reworkRef}\``
  );
  return lines.join('\n');
}

export function buildBatchIntegratorPrompt({
  remoteName = 'origin',
  remotePrefix = 'refs/review/',
  baseRef = 'origin/main',
  batchSlug = 'batch',
  refs = [],
}) {
  const cleanRemote = String(remoteName || '').trim() || 'origin';
  const cleanSlug = suggestBranchName(batchSlug) || 'batch';
  const targetReadyRef = buildRemoteRefPath(remotePrefix, 'ready', cleanSlug);
  const cleanBase = String(baseRef || '').trim() || `${cleanRemote}/main`;
  const fetchRefs = refs.map((r) => r.remoteRefName).join(' ');

  const lines = [
    `Please integrate the following ${refs.length} approved review ref(s) onto \`${cleanBase}\` into a single verified batch:`,
    '',
  ];

  for (const ref of refs) {
    lines.push(`- \`${ref.remoteRefName}\` (\`${ref.shortHash}\`) — ${ref.subject}`);
  }

  lines.push(
    '',
    'Steps:',
    '1. Fetch base and all approved refs:',
    `   \`git fetch ${cleanRemote} && git fetch ${cleanRemote} ${fetchRefs}\``,
    `2. Create a clean integration checkout starting from \`${cleanBase}\`:`,
    `   \`git checkout --detach ${cleanBase}\``,
    '3. Merge (or cherry-pick) each approved commit in order, resolving any conflicts cleanly:'
  );

  for (const ref of refs) {
    const safeSubject = String(ref.subject || '').replace(/"/g, "'");
    lines.push(`   - \`git merge --no-ff ${ref.commitHash} -m "Merge ${ref.slug}: ${safeSubject}"\``);
  }

  lines.push(
    '4. Run all formatting, lint, and test checks for the repository.',
    '5. Push the integrated batch for final desktop smoke testing and move the integrated refs to `merged/` (clearing them from `Approved` for easy cleanup):'
  );

  const moveSpecs = refs
    .map((ref) => {
      const mergedRef = buildRemoteRefPath(remotePrefix, 'merged', ref.slug);
      if (ref.remoteRefName === mergedRef) return null;
      return `${ref.commitHash}:${mergedRef} :${ref.remoteRefName}`;
    })
    .filter(Boolean);

  if (moveSpecs.length === 0) {
    lines.push(`   \`git push -f ${cleanRemote} HEAD:${targetReadyRef}\``);
  } else {
    lines.push('   ```bash');
    lines.push(`   git push -f ${cleanRemote} \\`);
    lines.push(`     HEAD:${targetReadyRef} \\`);
    moveSpecs.forEach((spec, idx) => {
      const cont = idx < moveSpecs.length - 1 ? ' \\' : '';
      lines.push(`     ${spec}${cont}`);
    });
    lines.push('   ```');
  }

  return lines.join('\n');
}

export function buildParallelReworkPrompt({
  remoteName = 'origin',
  remotePrefix = 'refs/review/',
  baseRef = 'origin/main',
  refs = [],
}) {
  const cleanRemote = String(remoteName || '').trim() || 'origin';
  const cleanBase = String(baseRef || '').trim() || `${cleanRemote}/main`;
  const fetchRefs = refs.map((r) => r.remoteRefName).join(' ');
  const claimSpecs = refs.map((ref) => {
    const wipRef = buildRemoteRefPath(remotePrefix, 'wip', ref.slug);
    return `${ref.commitHash}:${wipRef} :${ref.remoteRefName}`;
  });

  const lines = [
    `Process the following ${refs.length} pending rework review ref(s) on \`${cleanRemote}\` (base \`${cleanBase}\`) in parallel using isolated Git worktrees and a shared \`CARGO_TARGET_DIR\`:`,
    '',
  ];

  for (const ref of refs) {
    const reason = getTrailer(ref.trailers, 'Rework-Reason');
    const suffix = reason ? ` — Notes: ${reason}` : '';
    lines.push(`- \`${ref.remoteRefName}\` (\`${ref.shortHash}\`) — ${ref.subject}${suffix}`);
  }

  lines.push(
    '',
    'Steps:',
    `1. Fetch \`${cleanBase}\` and all pending rework refs in one command:`,
    `   \`git fetch ${cleanRemote} && git fetch ${cleanRemote} ${fetchRefs}\``,
    '2. Atomically claim all pending refs to `wip/` in one push (recording each original SHA so a blocked worker can restore `rework/`):',
    '   ```bash',
    `   git push -f ${cleanRemote} \\`
  );

  claimSpecs.forEach((spec, idx) => {
    const cont = idx < claimSpecs.length - 1 ? ' \\' : '';
    lines.push(`     ${spec}${cont}`);
  });

  lines.push(
    '   ```',
    '3. Reuse the warm local Cargo cache and create one isolated detached Git worktree per ref under `/tmp/rework-worktrees/<safe-slug>`:',
    '   ```bash',
    '   SHARED_TARGET="$(git rev-parse --show-toplevel)/target"',
    '   git worktree prune && mkdir -p /tmp/rework-worktrees'
  );

  for (const ref of refs) {
    const safeDir = suggestBranchName(ref.slug).replace(/\//g, '-');
    lines.push(`   git worktree add --force --detach "/tmp/rework-worktrees/${safeDir}" "${ref.commitHash}"`);
  }

  const readyTemplate = buildRemoteRefPath(remotePrefix, 'ready', '<slug>');
  const wipTemplate = buildRemoteRefPath(remotePrefix, 'wip', '<slug>');
  const reworkTemplate = buildRemoteRefPath(remotePrefix, 'rework', '<slug>');

  lines.push(
    '   ```',
    '4. Launch ALL pending refs concurrently in a single parallel batch of `self` subagents (`Model: "inherit"`), passing each worker its `<slug>`, original `<sha>`, worktree path `/tmp/rework-worktrees/<safe-slug>`, and `CARGO_TARGET_DIR="$SHARED_TARGET"` with these rules:',
    '   - Perform ALL file edits, git commands, and Cargo builds strictly inside `/tmp/rework-worktrees/<safe-slug>` (never touch the main repo working tree or other worktrees).',
    '   - Always pass `CARGO_TARGET_DIR="$SHARED_TARGET"` on every `cargo` command so all workers share compiled dependencies cleanly.',
    `   - Base branch is \`${cleanBase}\`. Never push to \`refs/heads/*\`, never open PRs, and never touch \`refs/review/approved/*\` or \`refs/review/merged/*\`.`,
    '   - Read every consecutive `Rework requested:` commit at the tip (`git log -n 5 --stat`), drop those empty note commits (`git reset --soft HEAD~1` each), implement the requested revisions following `AGENTS.md`, and run local verification checks.',
    `   - Commit with structured trailers (\`Agent:\`, \`Checks-Passed:\`, \`Manual-Test:\`) and push back: \`git push -f ${cleanRemote} HEAD:${readyTemplate} :${wipTemplate}\`.`,
    `   - If blocked, restore \`<original-sha>:${reworkTemplate} :${wipTemplate}\` and report why.`,
    '   - Do not remove the worktree yourself.',
    '5. After all workers finish, remove the temporary `/tmp/rework-worktrees/*` worktrees (`git worktree remove --force ... && git worktree prune`) without touching `"$SHARED_TARGET"`, and summarize each ref (fixes made, checks passed, new SHA, or blockers).'
  );

  return lines.join('\n');
}

export function parseUnifiedPatch(patch) {
  if (!patch) return [];
  const normalized = String(patch).replace(/\r\n/g, '\n').replace(/\n$/, '');
  if (!normalized) return [];
  const rawLines = normalized.split('\n');
  const rows = [];
  let oldNum = 0;
  let newNum = 0;

  for (const line of rawLines) {
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
      if (m) {
        oldNum = Number(m[1]);
        newNum = Number(m[2]);
      }
      rows.push({ type: 'hunk', oldLine: null, newLine: null, text: line });
    } else if (line.startsWith('+')) {
      rows.push({ type: 'add', oldLine: null, newLine: newNum++, text: line.slice(1) });
    } else if (line.startsWith('-')) {
      rows.push({ type: 'del', oldLine: oldNum++, newLine: null, text: line.slice(1) });
    } else if (line.startsWith('\\')) {
      rows.push({ type: 'meta', oldLine: null, newLine: null, text: line });
    } else {
      const text = line.startsWith(' ') ? line.slice(1) : line;
      rows.push({ type: 'ctx', oldLine: oldNum++, newLine: newNum++, text });
    }
  }
  return rows;
}

export function parseRepoInput(raw) {
  const input = String(raw || '').trim();
  if (!input) return null;

  // Accept full GitHub URLs or owner/repo shorthand
  const urlMatch = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i.exec(input);
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2] };
  }

  const shortMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(input.replace(/^\/+|\/+$/g, ''));
  if (shortMatch) {
    return { owner: shortMatch[1], repo: shortMatch[2] };
  }

  return null;
}

export function mapGitHubFileStatus(status) {
  switch (String(status || '').toLowerCase()) {
    case 'added':
      return { code: 'A', label: 'Added', css: 'added' };
    case 'modified':
      return { code: 'M', label: 'Modified', css: 'modified' };
    case 'removed':
      return { code: 'D', label: 'Deleted', css: 'deleted' };
    case 'renamed':
      return { code: 'R', label: 'Renamed', css: 'renamed' };
    case 'copied':
      return { code: 'C', label: 'Copied', css: 'renamed' };
    case 'changed':
      return { code: 'T', label: 'Changed', css: 'modified' };
    default:
      return { code: 'M', label: 'Changed', css: 'modified' };
  }
}

export function encodeRefPath(refName) {
  const withoutRefs = String(refName || '').replace(/^refs\//, '');
  return withoutRefs
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function encodePathSegments(filePath) {
  return String(filePath || '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}
