// 双核并行汇总：把判定事件文件按换行对齐切成 N 个字节区间，
// 每个区间交给一个 worker 扫描计数，最后合并各店计数。
import { Worker } from 'node:worker_threads';
import { statSync, openSync, readSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = join(here, '..', 'workers', 'aggregate-worker.js');

function findNextNewlineOffset(fd, approximate) {
  const probeSize = 64 * 1024;
  const buf = Buffer.allocUnsafe(probeSize);
  let pos = approximate;
  while (true) {
    const n = readSync(fd, buf, 0, probeSize, pos);
    if (n <= 0) return null;
    for (let i = 0; i < n; i++) {
      if (buf[i] === 10) return pos + i + 1; // 下一区间起点（换行之后）
    }
    pos += n;
  }
}

// 返回 [0, b1, ..., size]，每个内部边界都对齐到某条换行之后。
export function planBoundaries(filePath, workers) {
  const size = statSync(filePath).size;
  const fd = openSync(filePath, 'r');
  const boundaries = [0];
  try {
    for (let k = 1; k < workers; k++) {
      const approx = Math.floor((size * k) / workers);
      const aligned = findNextNewlineOffset(fd, approx);
      boundaries.push(aligned ?? size);
    }
  } finally {
    closeSync(fd);
  }
  boundaries.push(size);
  return boundaries;
}

function runWorker(task) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_PATH);
    worker.once('message', (msg) => {
      worker.terminate();
      if (msg.ok) resolve(msg.counts);
      else reject(new Error(msg.error));
    });
    worker.once('error', (err) => {
      worker.terminate();
      reject(err);
    });
    worker.postMessage(task);
  });
}

// 汇总一个紧凑 JSONL 判定文件。返回按门店序号的计数与耗时。
export async function aggregateFileParallel(filePath, { workers = 2 } = {}) {
  const boundaries = planBoundaries(filePath, workers);
  const ranges = boundaries.slice(0, -1).map((start, i) => ({
    path: filePath,
    start,
    end: boundaries[i + 1],
  }));

  const t0 = performance.now();
  const partials = await Promise.all(ranges.map(r => runWorker(r)));
  const elapsedMs = performance.now() - t0;

  const merged = new Map();
  let rows = 0;
  let pass = 0;
  for (const partial of partials) {
    for (const [key, c] of Object.entries(partial)) {
      const idx = Number(key);
      const cur = merged.get(idx) ?? { t: 0, p: 0 };
      cur.t += c.t;
      cur.p += c.p;
      merged.set(idx, cur);
      rows += c.t;
      pass += c.p;
    }
  }
  return { counts: merged, rows, pass, fail: rows - pass, elapsedMs, workers: ranges.length };
}
