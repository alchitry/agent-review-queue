import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildAgentReworkPrompt,
  buildBatchIntegratorPrompt,
  buildParallelReworkPrompt,
  buildRemoteRefPath,
  buildReworkCommitMessage,
  encodePathSegments,
  encodeRefPath,
  getTrailer,
  isReworkNoteCommit,
  isSensitiveBuildFile,
  matchingRefQueryPath,
  normalizePrefix,
  parseRepoInput,
  parseStateAndSlug,
  parseTrailers,
  parseUnifiedPatch,
  splitCommitMessage,
  suggestBranchName,
} from '../src/parser.js';
import { detectLanguage, highlightLine } from '../src/highlight.js';

test('normalizePrefix and matchingRefQueryPath handle edge inputs', () => {
  assert.equal(normalizePrefix(''), 'refs/review/');
  assert.equal(normalizePrefix('review'), 'refs/review/');
  assert.equal(normalizePrefix('refs/review'), 'refs/review/');
  assert.equal(normalizePrefix('refs/review/'), 'refs/review/');
  assert.equal(matchingRefQueryPath('refs/review/'), 'review');
  assert.equal(matchingRefQueryPath('custom/queue'), 'custom/queue');
});

test('parseStateAndSlug classifies known states and nested slugs', () => {
  assert.deepEqual(
    { state: parseStateAndSlug('ready/fix-bug').state.key, slug: parseStateAndSlug('ready/fix-bug').slug },
    { state: 'ready', slug: 'fix-bug' }
  );
  assert.deepEqual(
    { state: parseStateAndSlug('wip/team/sub-task').state.key, slug: parseStateAndSlug('wip/team/sub-task').slug },
    { state: 'wip', slug: 'team/sub-task' }
  );
  assert.deepEqual(
    { state: parseStateAndSlug('REWORK/retry-me').state.key, slug: parseStateAndSlug('REWORK/retry-me').slug },
    { state: 'rework', slug: 'retry-me' }
  );
  assert.deepEqual(
    { state: parseStateAndSlug('misc-task').state.key, slug: parseStateAndSlug('misc-task').slug },
    { state: 'other', slug: 'misc-task' }
  );
});

test('splitCommitMessage and parseTrailers separate prose from trailing Git trailers', () => {
  const msg = [
    'Add 2D fling momentum',
    '',
    'Extend drag pan interaction across waveform canvases.',
    '',
    'Agent: Antigravity',
    'Checks-Passed: cargo fmt --check;',
    '  cargo test --workspace',
    'Manual-Test: Drag and fling on waveform view.',
    'Reviewed-By: fresh-reviewer (pro) - APPROVE',
  ].join('\n');

  const parsed = splitCommitMessage(msg);
  assert.equal(parsed.subject, 'Add 2D fling momentum');
  assert.equal(parsed.proseBody, 'Extend drag pan interaction across waveform canvases.');
  assert.equal(getTrailer(parsed.trailers, 'agent'), 'Antigravity');
  assert.equal(getTrailer(parsed.trailers, 'Checks-Passed'), 'cargo fmt --check; cargo test --workspace');
  assert.equal(getTrailer(parsed.trailers, 'Reviewed-By'), 'fresh-reviewer (pro) - APPROVE');

  assert.deepEqual(parseTrailers('Not a trailer paragraph\nJust plain text'), {});
});

test('isSensitiveBuildFile matches Kotlin ReviewRefParser rules', () => {
  assert.equal(isSensitiveBuildFile('Cargo.toml'), true);
  assert.equal(isSensitiveBuildFile('crates/foo/build.rs'), true);
  assert.equal(isSensitiveBuildFile('.github/workflows/ci.yml'), true);
  assert.equal(isSensitiveBuildFile('.cargo/config.toml'), true);
  assert.equal(isSensitiveBuildFile('scripts/deploy.sh'), true);
  assert.equal(isSensitiveBuildFile('build.gradle.kts'), true);
  assert.equal(isSensitiveBuildFile('crates/gui/src/main.rs'), false);
  assert.equal(isSensitiveBuildFile('README.md'), false);
});

test('buildReworkCommitMessage and prompts match desktop plugin conventions', () => {
  const msg = buildReworkCommitMessage('fix-pan', 'Line one\n  Line two');
  assert.equal(isReworkNoteCommit(msg), true);
  assert.match(msg, /^Rework requested: fix-pan\n\nLine one\n  Line two\n\nRework-Reason: Line one Line two$/);

  const reworkPrompt = buildAgentReworkPrompt({
    remotePrefix: 'refs/review/',
    slug: 'fix-pan',
    feedback: 'Handle reduced motion.',
  });
  assert.match(reworkPrompt, /refs\/review\/rework\/fix-pan/);
  assert.match(reworkPrompt, /HEAD:refs\/review\/ready\/fix-pan :refs\/review\/rework\/fix-pan/);

  const sampleRefs = [
    {
      remoteRefName: 'refs/review/rework/task-a',
      slug: 'task-a',
      commitHash: '1111111222222233333334444444555555566666',
      shortHash: '1111111',
      subject: 'Fix A',
      trailers: { 'Rework-Reason': 'Check edge case' },
    },
  ];
  const parallelPrompt = buildParallelReworkPrompt({
    remotePrefix: 'refs/review/',
    baseRef: 'origin/master',
    refs: sampleRefs,
  });
  assert.match(parallelPrompt, /refs\/review\/wip\/task-a :refs\/review\/rework\/task-a/);
  assert.match(parallelPrompt, /Notes: Check edge case/);

  const batchPrompt = buildBatchIntegratorPrompt({
    remotePrefix: 'refs/review/',
    baseRef: 'origin/master',
    batchSlug: 'batch-1',
    refs: [{ ...sampleRefs[0], remoteRefName: 'refs/review/approved/task-a' }],
  });
  assert.match(batchPrompt, /HEAD:refs\/review\/ready\/batch-1/);
  assert.match(batchPrompt, /refs\/review\/merged\/task-a :refs\/review\/approved\/task-a/);
});

test('parseUnifiedPatch tracks old and new line numbers accurately', () => {
  const patch = [
    '@@ -10,3 +10,4 @@ fn demo() {',
    ' let a = 1;',
    '-let b = 2;',
    '+let b = 3;',
    '+let c = 4;',
    ' println!("{a}");',
  ].join('\n');

  const rows = parseUnifiedPatch(patch);
  assert.equal(rows.length, 6);
  assert.equal(rows[0].type, 'hunk');
  assert.deepEqual(rows[1], { type: 'ctx', oldLine: 10, newLine: 10, text: 'let a = 1;' });
  assert.deepEqual(rows[2], { type: 'del', oldLine: 11, newLine: null, text: 'let b = 2;' });
  assert.deepEqual(rows[3], { type: 'add', oldLine: null, newLine: 11, text: 'let b = 3;' });
  assert.deepEqual(rows[4], { type: 'add', oldLine: null, newLine: 12, text: 'let c = 4;' });
  assert.deepEqual(rows[5], { type: 'ctx', oldLine: 12, newLine: 13, text: 'println!("{a}");' });

  const withTrailingNl = parseUnifiedPatch(`${patch}\n`);
  assert.equal(withTrailingNl.length, 6);
});

test('parseRepoInput, suggestBranchName, and ref URL encoding work cleanly', () => {
  assert.deepEqual(parseRepoInput('alchitry/Alchitry-Labs-V2'), { owner: 'alchitry', repo: 'Alchitry-Labs-V2' });
  assert.deepEqual(parseRepoInput('https://github.com/alchitry/Alchitry-Labs-V2.git'), { owner: 'alchitry', repo: 'Alchitry-Labs-V2' });
  assert.deepEqual(parseRepoInput('github.com/alchitry/agent-review-queue/tree/main'), { owner: 'alchitry', repo: 'agent-review-queue' });
  assert.equal(parseRepoInput('not valid repo'), null);

  assert.equal(suggestBranchName('feat/my weird slug!!'), 'feat/my-weird-slug');
  assert.equal(buildRemoteRefPath('refs/review/', 'approved', 'my-slug'), 'refs/review/approved/my-slug');
  assert.equal(encodeRefPath('refs/review/ready/feat/a b'), 'review/ready/feat/a%20b');
  assert.equal(encodePathSegments('src/foo bar/baz.rs'), 'src/foo%20bar/baz.rs');
});

test('syntax highlighter safely escapes HTML special chars', () => {
  assert.equal(detectLanguage('crates/gui/src/lib.rs'), 'rust');
  assert.equal(detectLanguage('hdl/top.luc'), 'lucid');
  const html = highlightLine('let x = "<script>alert(1)</script>"; // ok', 'rust');
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('&lt;script&gt;'), true);
  assert.equal(html.includes('tok-kw'), true);
  assert.equal(html.includes('tok-comment'), true);
});
