import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLocalReview, normalizeReview, recordLearning } from '../dist/learning.js';
import { createHandler } from '../dist/index.js';

const globalBank = 'coding-agent::global';
const user = text => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } });
const call = (callId, name, args) => ({ type: 'tool/call', data: { callId, name, arguments: JSON.stringify(args) } });
const result = (callId, extra = {}) => ({ type: 'tool/result', data: { message: { toolCallId: callId, content: [{ type: 'text', text: extra.text || 'ok' }] }, meta: extra.meta } });

async function workspace(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'hbm-review-'));
  const home = path.join(directory, 'home');
  process.env.DSH_HOME = home;
  t.after(() => { delete process.env.DSH_HOME; return rm(directory, { recursive: true, force: true }); });
  return { directory, home, journals: path.join(home, 'storages', 'dsh-hindsight-workbench', 'learning') };
}

test('local review separates verified facts, inferences and missing evidence', async t => {
  const { journals } = await workspace(t);
  const bank = 'coding-agent::review';
  const remember = (session, text) => recordLearning({ directory: journals, bank, globalBank, session, events: [user(text)] });
  for (const session of ['s1', 's2', 's3']) await remember(session, '以后提交信息统一用中文');
  await remember('s4', '统一验收用清单：逐项列出检查结果');
  await recordLearning({
    directory: journals, bank, globalBank, session: 's5',
    events: [user('帮我把构建修好'), call('c1', 'read_file', { file: 'a.js' }), result('c1'),
      call('c2', 'edit_file', { file: 'a.js' }), result('c2'),
      call('c3', 'bash', { command: 'npm run build' }), result('c3', { text: 'exit code: 1', meta: { exitCode: 1 } })],
  });
  const review = await buildLocalReview({ bank, globalBank });
  assert.equal(review.source, 'local-journal');
  assert.ok(review.buckets.facts.some(row => row.text.includes('提交信息')));
  assert.ok(review.buckets.inferences.some(row => row.text.includes('验收用清单')));
  assert.ok(review.buckets.gaps.some(row => row.text.includes('失败')));
  assert.ok(review.buckets.facts.every(row => row.source && row.source.ref));
  assert.ok(review.counts.gaps >= 1);
});

test('review handler stays project-scoped and never reflects unless configured', async t => {
  const { journals } = await workspace(t);
  const bank = 'coding-agent::handler-review';
  await recordLearning({ directory: journals, bank, globalBank, session: 's1', events: [user('以后提交信息统一用中文')] });
  const handler = createHandler(async () => { throw new Error('后端不应被调用'); });
  const ok = await handler(new Request('http://local/api?op=review&scope=project&bank=' + encodeURIComponent(bank)));
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.data.source, 'local-journal');
  assert.equal(body.data.reflected, undefined);
  const denied = await handler(new Request('http://local/api?op=review&scope=global&bank=' + encodeURIComponent(bank)));
  assert.equal(denied.status, 400);
});

test('legacy review records stay readable with an explicit limitation', () => {
  const normalized = normalizeReview({ id: 'a', date: '2026-01-01T00:00:00.000Z', steps: ['edit', 'test'], verified: true, failed: 0 });
  assert.equal(normalized.schema, 1);
  assert.equal(normalized.evidence.length, 1);
  assert.equal(normalized.evidence[0].outcome, 'passed');
  assert.match(normalized.limits.scope, /旧记录/);
});
