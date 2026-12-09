import { parentPort } from 'node:worker_threads';
import { openSync, readSync, closeSync } from 'node:fs';
import { scanCompactBuffer, countsToPlain } from '../core/compact-scan.js';

// 双核汇总 worker：读取自己负责的字节区间（边界已按换行对齐，无重叠无遗漏）。
parentPort.on('message', (task) => {
  const { path, start, end } = task;
  const fd = openSync(path, 'r');
  try {
    const length = end - start;
    const buf = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      const n = readSync(fd, buf, offset, length - offset, start + offset);
      if (n <= 0) break;
      offset += n;
    }
    const counts = scanCompactBuffer(buf, 0, offset);
    parentPort.postMessage({ ok: true, counts: countsToPlain(counts), bytes: offset });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: err.message });
  } finally {
    closeSync(fd);
  }
});
