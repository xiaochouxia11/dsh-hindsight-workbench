import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const digest = value => createHash('sha256').update(value).digest('hex');
const journal = () => path.join(process.env.DSH_HOME || path.join(homedir(), '.dsh'), 'storages', 'dsh-hindsight-workbench', 'learning');
const fileFor = (directory, bank) => path.join(directory, digest(bank) + '.json');
const pendingWrites = new Map();
const normalized = text => text.normalize('NFKC').toLowerCase().replace(/[\s，。！？、,.!?]+/gu, '');
const threshold = 3;
let configuredGlobalBank = 'coding-agent::global';
export function setLearningGlobalBank(bank) { configuredGlobalBank = bank; }

const excluded = /(?:这次|本次|今天|临时|这份|本份|就这|当前(?:任务|步骤|操作)|这(?:一个|一)?轮|一次性|只(?:用于|改|修改|在|针对)|仅(?:用于|本次|在|限|修改)|(?:这个|该|当前|这一)文件|这个例子|举个例子|^请问|假设|假如|如果|会怎样|怎么办|不要(?:记忆|记录|保存|记住)|别(?:记住|记录)|敏感信息|验证码|密码|凭据|私钥|令牌|密钥|api[_ -]?key|access[_ -]?token|password|bearer\s|sk-[a-z0-9-]{12,}|gh[pousr]_[a-z0-9]{10,}|\b(?:just this once|for this (?:file|example|run)|hypothetical|what if|suppose|do not remember|don't remember)\b|[\w-]+\.(?:[cm]?[jt]sx?|py|md|json|ya?ml|txt|sql|css)\b)/iu;
const projectScope = /^(?:在)?(?:这个|本|当前)(?:项目|仓库|工作区)(?:里|中)?/u;
const globalScope = /^(?:全局|所有项目(?:里|中)?|任何项目(?:里|中)?|我一贯|我一直)/u;
const correction = /^(?:我说过|不对[，,：:]?\s*(?:应该(?:是)?|要)?|应该是这样[，,：:]?|别再这样[，,：:]?|你怎么老是|我更想要|纠正一下)[，,：: ]*/u;
const preference = /^(?:请(?:你)?记住|记住|我(?:更)?喜欢(?:你)?|我的(?:风格|偏好)是|(?:请)?(?:从今往后|以后|今后|始终|统一)(?:默认|都)?|千万别|不要再)[：:，, ]*/u;
const repeatedInstruction = /^(?:请|务必|必须|先|每次|总是|优先|避免|不要)(?:\s|[\u4e00-\u9fff])/u;

export function classifyInstruction(input) {
  const original = typeof input === 'string' ? input.trim() : '';
  if (original.length < 4 || original.length > 280 || /[\n`<>\u0000-\u001f]|^\s*[“"'‘>•-]|[？?]|[。！!；;].+/.test(original) || excluded.test(original)) return null;
  const change = original.match(correction);
  const wording = original.replace(correction, '');
  const opening = wording.match(preference);
  const scopedText = wording.slice(opening?.[0].length || 0);
  const scoped = scopedText.match(globalScope) || scopedText.match(projectScope);
  const scope = scoped && globalScope.test(scoped[0]) ? 'global' : 'project';
  const afterScope = scopedText.slice(scoped?.[0].length || 0).replace(/^[：:，, ]+/u, '');
  const durable = afterScope.match(preference);
  const scopedRule = scoped && /^(?:都|用|采用|统一|保持|禁止|不要|别|必须|务必|默认|以后|喜欢|偏好)/u.test(afterScope);
  const switched = switchTerms(afterScope);
  const explicit = opening || durable || scopedRule || switched.avoid.length > 0 || switched.use.length > 0;
  if (!explicit && (change || !repeatedInstruction.test(afterScope))) return null;
  const rule = afterScope.slice(durable?.[0].length || 0);
  if (normalized(rule).length < 3 || /^(?:(?:就|也)?(?:这样|那样)(?:做|处理)?|照(?:这个|那个)做)[。！!]*$/u.test(rule)) return null;
  const named = rule.match(/^(?:(?:统一|默认|以后|都|请)?(?:设置|记住|使用)?[：:，, ]*)?([\p{L}\p{N} ]{2,28})[：:]\s*(.{2,})$/u);
  return {
    kind: change ? 'correction' : explicit ? 'preference' : 'instruction',
    scope, text: original, key: normalized(named ? named[1] : change ? wording : original),
  };
}

const commandKinds = [
  [/^(?:npm|pnpm|yarn)(?: run)? (?:test(?::[\w-]+)?)(?:\s|$)|^(?:python -m )?pytest(?:\s|$)|^(?:cargo|go|dotnet) test(?:\s|$)/i, 'test'],
  [/^(?:npm|pnpm|yarn)(?: run)? build(?:\s|$)|^(?:cargo|go|dotnet) build(?:\s|$)/i, 'build'],
  [/^(?:npm|pnpm|yarn)(?: run)? (?:lint|typecheck)(?:\s|$)/i, 'check'],
  [/^(?:dsh\s+plugin|(?:npm|pnpm|yarn)\s+(?:add|install|i)\b|winget\b|msiexec\b|choco\s+install\b)/i, 'install'],
  [/^(?:git (?:diff|status|log|show)|rg|Get-Content)(?:\s|$)/i, 'inspect'],
];
const fileTools = { read_file: 'inspect', apply_patch: 'edit', edit_file: 'edit', write_file: 'edit' };
export const stepNames = { inspect: '检查现有状态', edit: '实施修改', build: '构建', test: '运行测试', check: '运行静态检查', install: '安装到本机' };
export const evidenceNames = { test: '自动测试', check: '静态检查', build: '构建', install: '本机安装', inspect: '读取现状', edit: '修改文件' };
const verificationOf = { test: 'automatic-test', check: 'static-check', build: 'build', install: 'desktop-install' };
const secretPattern = /(?:--?(?:token|password|passwd|api[-_]?key|secret)\s*[=:]?\s*\S+|\bsk-[A-Za-z0-9-]{12,}|\bgh[pousr]_[A-Za-z0-9]{10,}|\bBearer\s+\S+)/giu;
const sanitizeSource = value => String(value || '').replace(secretPattern, '<已隐藏>').slice(0, 160);
const reviewTime = () => new Date().toISOString();

function actionKind(call) {
  if (Object.hasOwn(fileTools, call.name)) return fileTools[call.name];
  if (call.name !== 'bash' && call.name !== 'pwsh') return null;
  let command;
  try { command = JSON.parse(call.arguments).command; } catch { return null; }
  if (typeof command !== 'string' || /[\n;&|<>`]/.test(command)) return null;
  return commandKinds.find(([pattern]) => pattern.test(command.trim()))?.[1];
}

const verificationKinds = new Set(['test', 'check', 'build', 'install']);
const deliveryKinds = new Set(['automatic-test', 'static-check', 'build', 'desktop-install']);

export function reviewActions(events) {
  const calls = new Map();
  const steps = [];
  const evidence = [];
  const failedKinds = new Set();
  let failed = 0;
  for (const { type, data } of events) {
    if (type === 'tool/call' && data?.callId) {
      const kind = actionKind(data);
      if (kind) {
        let source = '';
        if (kind !== 'edit' && kind !== 'inspect') {
          try { source = sanitizeSource(JSON.parse(data.arguments).command); } catch { source = sanitizeSource(data.name); }
        }
        calls.set(data.callId, { kind, source });
      }
    }
    if (type !== 'tool/result') continue;
    const result = data?.message;
    const id = result?.toolCallId ?? result?.source?.callId;
    const call = calls.get(id);
    if (!call) continue;
    calls.delete(id);
    const kind = call.kind;
    const output = (result.content || []).filter(block => block.type === 'text').map(block => block.text).join('\n');
    const exit = data.meta?.exitCode ?? data.meta?.exit_code;
    const isFailure = Boolean(data.error || result.isError || (typeof exit === 'number' && exit !== 0) ||
      /(?:exit code[: ]+[1-9]\d*|\b[1-9]\d* (?:failed|failing)\b|(?:^|\n)(?:FAIL |not ok )|(?:^|\n)[#ℹ]\s*fail\s+[1-9])/im.test(output));
    if (isFailure) {
      failed++;
      failedKinds.add(kind);
      if (verificationKinds.has(kind)) {
        evidence.push({
          type: verificationOf[kind], label: evidenceNames[kind], source: call.source,
          outcome: 'failed', at: reviewTime(),
        });
      }
      continue;
    }
    const confirmed = exit === 0 || /(?:exit code[: ]+0\b|\b[1-9]\d* (?:passed|passing)\b|(?:^|\n)[#ℹ]\s*pass\s+[1-9]|(?:^|\n)ok\s+\S)/im.test(output);
    if (!verificationKinds.has(kind) || confirmed) {
      if (steps.at(-1) !== kind) steps.push(kind);
    }
    if (verificationKinds.has(kind) && confirmed) {
      evidence.push({
        type: verificationOf[kind], label: evidenceNames[kind], source: call.source,
        outcome: 'passed', at: reviewTime(),
      });
    }
  }
  if (new Set(steps).size < 2) return null;
  const verified = ['test', 'check', 'build', 'install'].includes(steps.at(-1)) && failed === 0;
  const verifiedKinds = [...new Set(evidence.filter(item => item.outcome === 'passed').map(item => item.type))]
    .filter(type => deliveryKinds.has(type));
  const missing = ['automatic-test', 'desktop-install'].filter(type => !verifiedKinds.includes(type));
  return {
    schema: 2,
    steps: steps.slice(-8),
    failed,
    verified,
    evidence: evidence.slice(-12),
    limits: {
      verifiedKinds,
      unverified: missing,
      scope: verifiedKinds.length
        ? '仅覆盖本次记录到的' + verifiedKinds.map(type => ({ 'automatic-test': '自动测试', 'static-check': '静态检查', build: '构建', 'desktop-install': '本机安装' })[type]).join('、') + '；不等于整次交付通过'
        : '没有记录到通过的自动验证，不能据此认定交付通过',
    },
  };
}

export function normalizeReview(review) {
  if (!review || typeof review !== 'object') return null;
  if (Array.isArray(review.evidence) && review.limits && typeof review.limits === 'object') {
    return {
      ...review,
      schema: 2,
      evidence: review.evidence.filter(item => item && typeof item.type === 'string' && ['passed', 'failed', 'unknown'].includes(item.outcome)).slice(0, 12),
    };
  }
  // Records written before schema 2 only kept the step names.
  const steps = Array.isArray(review.steps) ? review.steps.filter(step => typeof step === 'string' && stepNames[step]) : [];
  const evidence = steps.filter(step => verificationOf[step]).map(step => ({
    type: verificationOf[step], label: evidenceNames[step], source: '', outcome: review.verified ? 'passed' : 'unknown', at: review.date || null,
  }));
  return {
    ...review,
    schema: 1,
    steps,
    evidence,
    limits: {
      verifiedKinds: [...new Set(evidence.filter(item => item.outcome === 'passed').map(item => item.type))],
      unverified: [],
      scope: review.verified ? '旧记录：只保存了步骤顺序，没有逐条命令与时间' : '旧记录：缺少可核对的验证证据',
    },
  };
}

async function readState(directory, bank) {
  try {
    const state = JSON.parse(await readFile(fileFor(directory, bank), 'utf8'));
    if (state.bank !== bank || !Array.isArray(state.entries) || !Array.isArray(state.reviews) || !Array.isArray(state.processed)) {
      throw new Error('Invalid learning journal');
    }
    if (!Array.isArray(state.history)) state.history = [];
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return { bank, entries: [], reviews: [], processed: [], history: [] };
    throw error;
  }
}

function updateState(directory, bank, change) {
  const file = fileFor(directory, bank);
  const operation = (pendingWrites.get(file) || Promise.resolve()).then(async () => {
    const state = await readState(directory, bank);
    if (!(await change(state))) return state;
    await mkdir(directory, { recursive: true });
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    return state;
  });
  const settled = operation.catch(() => {});
  pendingWrites.set(file, settled);
  void settled.then(() => { if (pendingWrites.get(file) === settled) pendingWrites.delete(file); });
  return operation;
}

function recordEntry(state, item, source) {
  const id = digest(item.key).slice(0, 24);
  const existing = state.entries.find(row => row.id === id);
  if (existing?.archived) return;
  const evidence = existing?.sources || [];
  const sources = evidence.some(row => row.session === source.session) ? evidence : [...evidence, source].slice(-12);
  const kind = item.kind === 'correction' || existing?.kind !== 'correction' ? item.kind : existing.kind;
  let status = kind !== 'instruction' || sources.length >= threshold ? 'durable' : 'candidate';
  if (kind === 'workflow') status = existing?.status === 'adopted' ? 'adopted' : (sources.length >= threshold ? 'ready' : 'candidate');
  const entry = { id, kind, status, sources, text: item.text, steps: item.steps };
  if (existing?.previous) entry.previous = existing.previous;
  if (existing && item.kind === 'correction' && existing.text !== item.text) entry.previous = existing.text;
  // A correction retires rules it explicitly replaces, so recall never returns both.
  let retired = [];
  if (item.kind === 'correction') {
    const { avoid } = switchTerms(item.text);
    const target = signature(item.text);
    retired = state.entries.filter(row => row.id !== id && !row.archived && (
      avoid.some(term => row.text.includes(term)) || similarity(signature(row.text), target) >= 0.6
    ));
  }
  if (retired.length) {
    if (!entry.previous) entry.previous = retired[0].text;
    state.history = [
      ...retired.map(row => ({ ...row, archived: true, supersededBy: id, supersededAt: source.date })),
      ...(Array.isArray(state.history) ? state.history : []),
    ].slice(0, 100);
  }
  state.entries = [entry, ...state.entries.filter(row => row.id !== id && !retired.includes(row))];
  if (state.entries.length > 200) {
    const oldestCandidate = state.entries.findLastIndex(row => row.status === 'candidate' && !row.archived);
    state.entries.splice(oldestCandidate < 0 ? 0 : oldestCandidate, 1);
  }
}

export async function recordLearning({ session, events, bank, globalBank = configuredGlobalBank, directory = journal() }) {
  if (!session || !Array.isArray(events)) return;
  let index = events.length - 1;
  while (index >= 0 && !(events[index]?.type === 'user/message' && events[index].data?.source?.kind === 'user')) index--;
  if (index < 0) return;
  const event = events[index];
  const user = (event.data.content || []).filter(block => block?.type === 'text').map(block => block.text).join('\n');
  const instruction = classifyInstruction(user);
  const review = reviewActions(events.slice(index + 1).filter(Boolean));
  const id = digest(JSON.stringify([session, event.data.id ?? event.seq ?? index])).slice(0, 24);
  const source = { id, session: digest(session).slice(0, 16), date: new Date().toISOString() };
  const scopeBank = instruction?.scope === 'global' ? globalBank : bank;
  async function record(target, observe, reflect) {
    return updateState(directory, target, state => {
      if (state.processed.includes(id)) return false;
      state.processed = [id, ...state.processed].slice(0, 500);
      if (observe) recordEntry(state, observe, source);
      if (reflect) {
        state.reviews = [{ ...reflect, id, date: source.date }, ...state.reviews].slice(0, 50);
        if (reflect.verified && reflect.failed === 0) {
          const key = 'workflow:' + reflect.steps.join(',');
          recordEntry(state, { kind: 'workflow', key, text: reflect.steps.map(step => stepNames[step]).join(' → '), steps: reflect.steps }, source);
        }
      }
      return true;
    });
  }
  if (instruction && scopeBank !== bank) await record(scopeBank, instruction, null);
  if (review || (instruction && scopeBank === bank)) await record(bank, instruction && scopeBank === bank ? instruction : null, review);
}

export async function listLearningBanks(directory = journal()) {
  const files = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const banks = await Promise.all(files.filter(file => /^[a-f0-9]{64}\.json$/.test(file)).map(async file => {
    try {
      const { bank } = JSON.parse(await readFile(path.join(directory, file), 'utf8'));
      if (typeof bank === 'string' && file === digest(bank) + '.json') return bank;
    } catch { /* A damaged file remains available for repair. */ }
  }));
  return banks.filter(Boolean);
}

export async function getLearning(bank, directory = journal()) {
  const { entries, reviews, history } = await readState(directory, bank);
  return { entries, reviews: reviews.map(normalizeReview).filter(Boolean), history: history || [] };
}

export async function updateLearning(bank, id, action, directory = journal()) {
  let updated = false;
  await updateState(directory, bank, state => {
    const item = state.entries.find(row => row.id === id);
    if (!item) return false;
    if (action === 'adopt') {
      if (item.archived || !['ready', 'adopted'].includes(item.status)) return false;
      item.status = 'adopted';
    } else item.archived = action === 'archive';
    updated = true;
    return true;
  });
  return updated;
}

function tokens(text) {
  const words = text.normalize('NFKC').toLowerCase().match(/[a-z][a-z0-9-]{1,}|[\p{Script=Han}]+/gu) || [];
  return new Set(words.flatMap(word => /^[a-z]/.test(word) ? [word]
    : Array.from({ length: Math.max(0, word.length - 1) }, (_, index) => word.slice(index, index + 2))));
}

// Small, deterministic synonym table: recall must survive light paraphrase without calling another model.
const concepts = [
  ['验收', '交付检查', '交付验收', '验收检查', '验收标准', '交付标准'],
  ['清单', '检查项', '检查列表', '核对表', '核对项', '核对清单', 'checklist'],
  ['检查', '核对', '核查', '校验', '复查'],
  ['测试', '自测', '验证', '回归测试'],
  ['构建', '编译', '打包'],
  ['安装', '部署', '装到本机'],
  ['依赖', '包管理', '包管理器'],
  ['提交', 'commit'],
  ['格式', '排版', '样式', '版式'],
  ['规则', '规范', '约定', '标准'],
  ['文档', '手册', '说明', '指南'],
  ['报告', '总结', '汇报'],
  ['接口', 'api'],
  ['错误', '异常', '报错'],
  ['目录', '文件夹'],
  ['端口', 'port'],
  ['命令', '指令'],
  ['记忆', '记住', '保存'],
];
function conceptSet(text) {
  const lower = String(text || '').toLowerCase();
  const set = new Set();
  concepts.forEach((group, index) => { if (group.some(term => lower.includes(term.toLowerCase()))) set.add(index); });
  return set;
}

const filler = /^(?:以后|今后|统一|默认|请记住|这个项目|所有项目|我一贯|我一直|我喜欢|不对|我说过|应该|不要|千万别)[，,：: ]*/u;
const stripFiller = text => String(text || '').replace(filler, '');

function signature(text) {
  const set = new Set([...tokens(stripFiller(text))]);
  for (const index of conceptSet(text)) set.add('c' + index);
  return set;
}
function similarity(a, b) {
  let shared = 0;
  for (const value of a) if (b.has(value)) shared++;
  return shared / Math.max(1, new Set([...a, ...b]).size);
}
function switchTerms(text) {
  const avoid = [];
  const use = [];
  const avoidMatch = /(?:别|不要|不再|停止)(?:再)?(?:用|使用)\s*([\p{L}\p{N}_.@/-]{1,40})/u.exec(text);
  if (avoidMatch) avoid.push(avoidMatch[1]);
  const useMatch = /(?:改|换|统一)(?:成|为|用)\s*([\p{L}\p{N}_.@/-]{1,40})/u.exec(text);
  if (useMatch) use.push(useMatch[1]);
  return { avoid, use };
}

export async function recallLearning({ bank, globalBank = configuredGlobalBank, prompt, directory = journal() }) {
  const text = String(prompt || '');
  const terms = tokens(text);
  if (terms.size < 2) return '';
  const wantedConcepts = conceptSet(text);
  const banks = [...new Set([bank, globalBank])];
  const states = await Promise.all(banks.map(value => getLearning(value, directory).catch(() => ({ entries: [] }))));
  const activeProject = new Set(states[0].entries.filter(entry => entry.status === 'durable' && !entry.archived).map(entry => entry.id));
  const rows = states.flatMap(({ entries }, index) => entries.filter(entry => entry.status === 'durable' && !entry.archived
    && (index === 0 || !activeProject.has(entry.id)))
    .map(entry => {
      // A superseded rule still describes the context, so the replacement can be found by the old wording.
      const matchText = entry.text + (entry.previous ? ' ' + entry.previous : '');
      const full = tokens(matchText);
      const stripped = tokens(stripFiller(matchText));
      const shared = key => [...key].filter(token => terms.has(token)).length;
      const raw = Math.max(shared(full), shared(stripped));
      const entryConcepts = conceptSet(matchText);
      let conceptHits = 0;
      for (const concept of wantedConcepts) if (entryConcepts.has(concept)) conceptHits++;
      const score = raw + conceptHits * 2;
      return { entry, raw, conceptHits, score, label: banks[index] === globalBank ? '全局' : '项目' };
    }));
  const ranked = rows.filter(row => row.raw >= 2 || row.conceptHits >= 2 || (row.conceptHits >= 1 && row.raw >= 2)
    || (row.raw === 1 && /[a-z]{4,}/i.test(row.entry.text)))
    .sort((a, b) => b.score - a.score || b.entry.sources.length - a.entry.sources.length);
  const result = [];
  let remaining = 1000;
  for (const { entry, label } of ranked) {
    const line = '- [' + label + '] ' + entry.text;
    if (line.length + 1 > remaining) continue;
    result.push(line);
    remaining -= line.length + 1;
    if (result.length === 5) break;
  }
  return result.join('\n');
}

const bucketNames = { facts: '可验证事实', inferences: '推测', gaps: '证据不足' };

export async function buildLocalReview({ bank, globalBank = configuredGlobalBank, prompt = '', directory = journal() }) {
  const banks = [...new Set([bank, globalBank])];
  const states = await Promise.all(banks.map(value => getLearning(value, directory).catch(error => ({ error }))));
  const facts = [];
  const inferences = [];
  const gaps = [];
  const sourceOf = (entry, label) => ({
    type: 'learning-entry', id: entry.id, label,
    date: entry.sources?.[0]?.date || null,
    ref: 'learning:' + entry.id,
  });
  states.forEach((state, index) => {
    const label = banks[index] === globalBank ? '全局库' : '当前项目库';
    if (state.error) {
      gaps.push({ text: '读取' + label + '的本机进化日志失败，本次复盘不包含该来源。', source: { type: 'journal', ref: 'learning:' + banks[index] }, conditions: '本机日志不可读' });
      return;
    }
    for (const entry of state.entries) {
      if (entry.archived) continue;
      const source = sourceOf(entry, label);
      const evidenceCount = Array.isArray(entry.sources) ? entry.sources.length : 0;
      const verifiedWorkflow = entry.kind === 'workflow' && entry.status === 'ready';
      if (entry.status === 'durable' && evidenceCount >= 2) {
        facts.push({
          text: entry.text, source,
          conditions: entry.kind === 'workflow' ? '流程类记录：只在该流程步骤全部执行时适用' : '在' + label + '范围内生效',
        });
      } else if (entry.status === 'candidate' || evidenceCount === 1) {
        inferences.push({
          text: entry.text, source,
          reason: evidenceCount <= 1 ? '只有 ' + evidenceCount + ' 个会话记录，还没有独立复现' : '仍在积累，未达到可长期采用的阈值',
        });
      } else if (verifiedWorkflow) {
        inferences.push({ text: entry.text, source, reason: '流程已可提炼，但还没有被用户采用' });
      }
    }
    for (const review of state.reviews || []) {
      const evidence = Array.isArray(review.evidence) ? review.evidence : [];
      const passed = evidence.filter(item => item.outcome === 'passed');
      const failed = evidence.filter(item => item.outcome === 'failed');
      const base = { source: { type: 'review', id: review.id, label, date: review.date || null, ref: 'review:' + review.id } };
      if (failed.length) {
        gaps.push({ ...base, text: '有一次任务复盘记录了失败的' + failed.map(item => item.label).join('、') + '，不能按通过处理。', conditions: review.limits?.scope || '验证不完整' });
      } else if (passed.length) {
        const scope = review.limits?.scope || '只覆盖记录到的验证类型';
        (review.verified ? facts : gaps).push({
          ...base,
          text: '任务复盘：' + (review.steps || []).map(step => stepNames[step] || step).join(' → ') + '；' + passed.map(item => item.label + (item.source ? '（' + item.source + '）' : '')).join('、') + '。',
          conditions: scope,
        });
      } else {
        gaps.push({ ...base, text: '有一次任务复盘没有可核对的验证证据。', conditions: '缺少证据' });
      }
    }
  });
  const trim = (list, size = 20) => list.slice(0, size);
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    prompt: String(prompt || '').slice(0, 200),
    banks: { project: bank, global: globalBank },
    counts: { facts: facts.length, inferences: inferences.length, gaps: gaps.length, reviews: states.reduce((sum, state) => sum + (state.reviews?.length || 0), 0) },
    buckets: {
      facts: trim(facts), inferences: trim(inferences), gaps: trim(gaps),
    },
    offline: false,
    source: 'local-journal',
    note: '这份复盘只使用本机学习日志与任务复盘记录；不包含 Hindsight 语义召回，也不调用额外模型。',
  };
}

export { bucketNames };
