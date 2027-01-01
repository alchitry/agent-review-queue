import assert from 'node:assert/strict';
import test from 'node:test';

// Minimal localStorage stub for Node test runtime
const memStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => memStore.set(k, String(v)),
  removeItem: (k) => memStore.delete(k),
  clear: () => memStore.clear(),
};

const {
  clearMemoryCaches,
  fetchFileContent,
  listReviewRefs,
  moveRefState,
  promoteToBranch,
  requestRework,
} = await import('../src/github.js');
const { clearCaches, setToken } = await import('../src/storage.js');

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': '4999',
      ...headers,
    },
  });
}

test('listReviewRefs strictly filters prefix and decodes commits', async () => {
  memStore.clear();
  clearCaches();
  clearMemoryCaches();

  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    if (url.includes('/git/matching-refs/review')) {
      return jsonResponse([
        {
          ref: 'refs/review/ready/my-task',
          object: { sha: 'aaaaaaa111111122222223333333444444455555', type: 'commit' },
        },
        {
          // Sibling namespace must be ignored
          ref: 'refs/review-archive/ready/old-task',
          object: { sha: 'bbbbbbb111111122222223333333444444455555', type: 'commit' },
        },
      ]);
    }
    if (url.includes('/git/commits/aaaaaaa111111122222223333333444444455555')) {
      return jsonResponse({
        sha: 'aaaaaaa111111122222223333333444444455555',
        tree: { sha: 'ttttttt111111122222223333333444444455555' },
        parents: [{ sha: 'ppppppp111111122222223333333444444455555' }],
        author: { name: 'Justin Rajewski', date: '2026-12-31T21:50:29Z' },
        committer: { name: 'Justin Rajewski', date: '2026-12-31T21:50:29Z' },
        message: 'Add drag momentum\n\nDetails here.\n\nAgent: Antigravity\nReviewed-By: reviewer - APPROVE',
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const refs = await listReviewRefs({ owner: 'alchitry', repo: 'Alchitry-Labs-V2', refPrefix: 'refs/review/' });
  assert.equal(refs.length, 1);
  assert.equal(refs[0].slug, 'my-task');
  assert.equal(refs[0].state.key, 'ready');
  assert.equal(refs[0].agentName, 'Antigravity');
  assert.equal(refs[0].reviewedBy, 'reviewer - APPROVE');
});

test('moveRefState creates/updates target ref BEFORE deleting old ref', async () => {
  memStore.clear();
  setToken('ghp_test_token');
  const ops = [];

  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    ops.push({ method, url, body });

    if (method === 'POST' && url.endsWith('/git/refs')) {
      return jsonResponse({ message: 'Reference already exists' }, 422);
    }
    if (method === 'PATCH' && url.endsWith('/git/refs/review/approved/my-task')) {
      return jsonResponse({ ref: 'refs/review/approved/my-task' }, 200);
    }
    if (method === 'DELETE' && url.endsWith('/git/refs/review/ready/my-task')) {
      return jsonResponse(null, 204);
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  const result = await moveRefState({
    owner: 'alchitry',
    repo: 'Alchitry-Labs-V2',
    refPrefix: 'refs/review/',
    ref: {
      remoteRefName: 'refs/review/ready/my-task',
      slug: 'my-task',
      commitHash: 'abc1234',
    },
    newStateKey: 'approved',
  });

  assert.equal(result.targetRef, 'refs/review/approved/my-task');
  assert.deepEqual(
    ops.map((o) => `${o.method} ${o.url.split('/repos/alchitry/Alchitry-Labs-V2')[1]}`),
    [
      'POST /git/refs',
      'PATCH /git/refs/review/approved/my-task',
      'DELETE /git/refs/review/ready/my-task',
    ]
  );
  assert.deepEqual(ops[1].body, { sha: 'abc1234', force: true });
});

test('requestRework creates empty commit with same tree and Rework-Reason trailer', async () => {
  memStore.clear();
  clearCaches();
  setToken('ghp_test_token');
  const ops = [];

  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    ops.push({ method, url, body });

    if (method === 'GET' && url.endsWith('/git/commits/origsha')) {
      return jsonResponse({
        sha: 'origsha',
        tree: { sha: 'treesha999' },
        parents: [{ sha: 'parent000' }],
        author: { name: 'Dev', date: '2026-12-31T20:00:00Z' },
        committer: { name: 'Dev', date: '2026-12-31T20:00:00Z' },
        message: 'Feature',
      });
    }
    if (method === 'POST' && url.endsWith('/git/commits')) {
      return jsonResponse({ sha: 'reworkcommitsha' }, 201);
    }
    if (method === 'POST' && url.endsWith('/git/refs')) {
      return jsonResponse({ ref: 'refs/review/rework/fix-pan' }, 201);
    }
    if (method === 'DELETE' && url.endsWith('/git/refs/review/ready/fix-pan')) {
      return jsonResponse(null, 204);
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  const res = await requestRework({
    owner: 'alchitry',
    repo: 'Alchitry-Labs-V2',
    refPrefix: 'refs/review/',
    ref: {
      remoteRefName: 'refs/review/ready/fix-pan',
      slug: 'fix-pan',
      commitHash: 'origsha',
    },
    feedback: 'Stop fling on right-click too.',
  });

  assert.equal(res.targetRef, 'refs/review/rework/fix-pan');
  assert.equal(res.commitHash, 'reworkcommitsha');

  const commitCall = ops.find((o) => o.method === 'POST' && o.url.endsWith('/git/commits'));
  assert.equal(commitCall.body.tree, 'treesha999');
  assert.deepEqual(commitCall.body.parents, ['origsha']);
  assert.match(commitCall.body.message, /^Rework requested: fix-pan/);
  assert.match(commitCall.body.message, /Rework-Reason: Stop fling on right-click too\./);
});

test('promoteToBranch pushes refs/heads/<branch> and optionally deletes review ref', async () => {
  memStore.clear();
  setToken('ghp_test_token');
  const ops = [];

  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    ops.push({ method, url, body: init.body ? JSON.parse(init.body) : null });
    if (method === 'POST' && url.endsWith('/git/refs')) return jsonResponse({}, 201);
    if (method === 'DELETE') return jsonResponse(null, 204);
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  const res = await promoteToBranch({
    owner: 'alchitry',
    repo: 'Alchitry-Labs-V2',
    ref: { remoteRefName: 'refs/review/approved/my-feat', commitHash: 'deadbeef' },
    branchName: 'refs/heads/feat/clean',
    deleteReviewRef: true,
  });

  assert.equal(res.branchName, 'feat/clean');
  assert.equal(ops[0].body.ref, 'refs/heads/feat/clean');
  assert.equal(ops[0].body.sha, 'deadbeef');
  assert.equal(ops[1].method, 'DELETE');
});

test('fetchFileContent decodes UTF-8 multibyte text properly', async () => {
  memStore.clear();
  const sample = 'Arrow → em-dash — check ✓\n';
  const b64 = Buffer.from(sample, 'utf8').toString('base64');

  globalThis.fetch = async () =>
    jsonResponse({
      size: Buffer.byteLength(sample, 'utf8'),
      encoding: 'base64',
      content: `${b64.slice(0, 8)}\n${b64.slice(8)}`,
    });

  const file = await fetchFileContent({
    owner: 'alchitry',
    repo: 'Alchitry-Labs-V2',
    path: 'README.md',
    refSha: 'abc1234',
  });

  assert.equal(file.isBinary, false);
  assert.equal(file.text, sample);
});

test('promoteToBranch refuses to overwrite an existing branch (non-force)', async () => {
  memStore.clear();
  setToken('ghp_test_token');
  const ops = [];

  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    ops.push({ method, url });
    if (method === 'POST' && url.endsWith('/git/refs')) {
      return jsonResponse({ message: 'Reference already exists' }, 422);
    }
    throw new Error(`Unexpected request (must not PATCH/DELETE): ${method} ${url}`);
  };

  await assert.rejects(
    () =>
      promoteToBranch({
        owner: 'alchitry',
        repo: 'Alchitry-Labs-V2',
        ref: { remoteRefName: 'refs/review/approved/my-feat', commitHash: 'deadbeef' },
        branchName: 'main',
        deleteReviewRef: true,
      }),
    /already exists/i
  );
  assert.equal(ops.length, 1);
  assert.equal(ops[0].method, 'POST');
});

test('fetchFileContent handles empty 0-byte text files without blob fallback', async () => {
  memStore.clear();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return jsonResponse({ size: 0, encoding: 'base64', content: '' });
  };

  const file = await fetchFileContent({
    owner: 'alchitry',
    repo: 'Alchitry-Labs-V2',
    path: '.nojekyll',
    refSha: 'abc1234',
  });

  assert.equal(calls, 1);
  assert.equal(file.isBinary, false);
  assert.equal(file.text, '');
});

test('verifyToken tests a candidate token without mutating stored token on failure', async () => {
  memStore.clear();
  setToken('ghp_good_token');

  const { verifyToken } = await import('../src/github.js');
  const { getToken } = await import('../src/storage.js');

  let seenAuth = '';
  globalThis.fetch = async (url, init = {}) => {
    seenAuth = init.headers?.Authorization || '';
    return jsonResponse({ message: 'Bad credentials' }, 401);
  };

  await assert.rejects(() => verifyToken('ghp_bad_typo'), /401/);
  assert.equal(seenAuth, 'Bearer ghp_bad_typo');
  assert.equal(getToken(), 'ghp_good_token');
});

