// 性能验收：双核（2 个 worker 字节区间并行）汇总 10,000,000 次判定，单次 < 2 秒，且计数与生成端基准一致。
import { mkdtempSync, openSync, writeSync, closeSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createReporter } from './lib/verify-utils.mjs';
import { compactLine } from '../src/core/compact-scan.js';
import { aggregateFileParallel } from '../src/core/aggregate-fast.js';

const rep = createReporter('性能 · 双核汇总 1000 万次判定 < 2s');

const ROWS = 10_000_000;
const STORE_COUNT = 12;
const ROUNDS = 3;
const LIMIT_MS = 2000;

const dir = mkdtempSync(join(tmpdir(), 'cross-store-bench-'));
const file = join(dir, 'judgments-10m.jsonl');
let exitCode = 0;

try {
  // ---------- 生成确定性紧凑事件流，同时维护逐店基准计数 ----------
  const expected = Array.from({ length: STORE_COUNT }, () => ({ t: 0, p: 0 }));
  const fd = openSync(file, 'w');
  let buffer = '';
  const FLUSH_AT = 8 * 1024 * 1024;
  const genStart = performance.now();
  for (let i = 0; i < ROWS; i++) {
    const s = i % STORE_COUNT;
    // 确定性 95% 合格率（与数据生成同序，作为原始基准）
    const pass = (Math.imul(i + 1, 2654435761) >>> 0) % 100 < 95;
    expected[s].t += 1;
    if (pass) expected[s].p += 1;
    buffer += compactLine(s, pass);
    if (buffer.length >= FLUSH_AT) {
      writeSync(fd, buffer);
      buffer = '';
    }
  }
  if (buffer) writeSync(fd, buffer);
  closeSync(fd);
  const genMs = performance.now() - genStart;
  const fileMb = statSync(file).size / 1024 / 1024;
  rep.info(`已生成 ${ROWS.toLocaleString('zh-CN')} 条紧凑判定事件：${fileMb.toFixed(1)} MB，生成耗时 ${genMs.toFixed(0)}ms`);
  const expTotal = expected.reduce((n, c) => n + c.t, 0);
  const expPass = expected.reduce((n, c) => n + c.p, 0);
  rep.check('生成端基准为 1000 万条', expTotal === ROWS, `pass=${expPass}`);

  // ---------- 双核并行汇总（每轮都重新拉起 2 个 worker，含启动开销） ----------
  let allCorrect = true;
  const timings = [];
  for (let round = 1; round <= ROUNDS; round++) {
    const result = await aggregateFileParallel(file, { workers: 2 });
    timings.push(result.elapsedMs);

    let correct = result.rows === ROWS && result.workers === 2;
    let detail = `rows=${result.rows} workers=${result.workers} elapsed=${result.elapsedMs.toFixed(0)}ms`;
    for (let s = 0; s < STORE_COUNT; s++) {
      const got = result.counts.get(s);
      const exp = expected[s];
      if (!got || got.t !== exp.t || got.p !== exp.p) {
        correct = false;
        detail += `；店 ${s} 不符 got=${JSON.stringify(got)} exp=${JSON.stringify(exp)}`;
        break;
      }
    }
    if (result.pass !== expPass) { correct = false; detail += `；总合格 ${result.pass} != ${expPass}`; }
    allCorrect = allCorrect && correct;

    rep.check(`第 ${round} 轮：双核汇总计数与基准一致`, correct, detail);
    rep.check(`第 ${round} 轮：汇总耗时 < 2000ms`, result.elapsedMs < LIMIT_MS,
      `${result.elapsedMs.toFixed(1)}ms（${(ROWS / result.elapsedMs / 1000).toFixed(1)} 百万行/秒）`);
  }

  rep.check('三轮计数全部正确', allCorrect);
  rep.info(`各轮耗时 ms：${timings.map(t => t.toFixed(1)).join(' / ')}；最佳 ${Math.min(...timings).toFixed(1)}ms`);

  const ok = rep.summary();
  console.log(ok ? '\n千万级汇总结论：双核 2 秒内达标 ✅' : '\n千万级汇总结论：未达标 ❌');
  if (!ok) exitCode = 1;
} catch (err) {
  console.error('\n千万级基准脚本异常：', err);
  exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(exitCode);
