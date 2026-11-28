import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getLearning, recallLearning, recordLearning, updateLearning } from '../dist/learning.js';

const globalBank = 'coding-agent::global';
const user = text => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } });

async function workspace(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'hbm-recall-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const remember = (directory, bank, session, text) => recordLearning({ directory, bank, globalBank, session, events: [user(text)] });
const recall = (directory, bank, prompt) => recallLearning({ directory, bank, globalBank, prompt });

test('Chinese paraphrase reaches the same acceptance rule', async t => {
  const directory = await workspace(t);
  const bank = 'coding-agent::paraphrase';
  await remember(directory, bank, 's1', '统一验收用清单：逐项列出检查结果');
  const recalled = await recall(directory, bank, '交付时怎么列检查项');
  assert.match(recalled, /验收用清单/);
  assert.doesNotMatch(await recall(directory, bank, '今天中午吃什么'), /验收/);
});

test('an explicit switch retires the previous rule instead of recalling both', async t => {
  const directory = await workspace(t);
  const bank = 'coding-agent::switch';
  await remember(directory, bank, 's1', '以后安装依赖统一用 pnpm');
  await remember(directory, bank, 's2', '不对，别再用 pnpm，改用 npm');
  const entries = (await getLearning(bank, directory)).entries;
  assert.ok(entries.some(row => row.text.includes('npm')), 'new rule is stored');
  const recalled = await recall(directory, bank, '安装依赖用什么命令');
  assert.match(recalled, /改用 npm/);
  assert.doesNotMatch(recalled, /统一用 pnpm/);
  assert.equal(recalled.split('\n').filter(Boolean).length, 1);
});

test('two projects with the same short name never share learned rules', async t => {
  const directory = await workspace(t);
  const first = 'coding-agent::shared';
  const second = 'coding-agent::shared-2';
  await remember(directory, first, 's1', '这个项目统一端口：7001');
  await remember(directory, second, 's2', '这个项目统一端口：7002');
  assert.match(await recall(directory, first, '项目端口是多少'), /7001/);
  assert.doesNotMatch(await recall(directory, first, '项目端口是多少'), /7002/);
  assert.match(await recall(directory, second, '项目端口是多少'), /7002/);
});

test('archived rules are not injected and restoring them brings them back', async t => {
  const directory = await workspace(t);
  const bank = 'coding-agent::archive';
  await remember(directory, bank, 's1', '以后提交信息统一用中文');
  const [entry] = (await getLearning(bank, directory)).entries;
  assert.equal(await updateLearning(bank, entry.id, 'archive', directory), true);
  assert.equal(await recall(directory, bank, '提交信息怎么写'), '');
  assert.equal(await updateLearning(bank, entry.id, 'restore', directory), true);
  assert.match(await recall(directory, bank, '提交信息怎么写'), /中文/);
});

test('unrelated or overly short input never injects a rule', async t => {
  const directory = await workspace(t);
  const bank = 'coding-agent::irrelevant';
  await remember(directory, bank, 's1', '以后所有项目的提交信息都用中文');
  for (const prompt of ['', '好的', '继续', '明天天气如何', '帮我看一下这个函数']) {
    assert.equal(await recall(directory, bank, prompt), '', prompt);
  }
});
