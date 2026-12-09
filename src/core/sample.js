// 按件计数的示例订单（确定性生成，供验收与界面一键载入）。
// 三家在营门店分别提供 1、17、982 件；另有一家 0 件新门店，用于呈现“尚无结论”。
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { OverviewDataset } from './dataset.js';
import { parseJudgmentText } from './parse-import.js';

export const SAMPLE_SEED = 20261209;

export const SAMPLE_STORE_SPECS = [
  { id: 'S1', name: '一号门店·城东', count: 1, failCount: 0, orderId: 'PO-2026-1201' },
  { id: 'S2', name: '二号门店·城西', count: 17, failCount: 2, orderId: 'PO-2026-1202' },
  { id: 'S3', name: '三号门店·城南', count: 982, failCount: 49, orderId: 'PO-2026-1203' },
  { id: 'S4', name: '四号门店·新开', count: 0, failCount: 0, orderId: null },
];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 生成原始逐件清单（中文表头、中文判定值，模拟真实导出文件）。
export function buildSampleRawRecords() {
  const rng = mulberry32(SAMPLE_SEED);
  const inspectors = ['王检', '李检', '赵检'];
  const records = [];
  const baseTime = Date.UTC(2026, 11, 8, 1, 0, 0); // 2026-12-08 09:00 +08:00

  for (const spec of SAMPLE_STORE_SPECS) {
    if (spec.count === 0) continue;
    const positions = Array.from({ length: spec.count }, (_, i) => i);
    for (let i = positions.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [positions[i], positions[j]] = [positions[j], positions[i]];
    }
    const failSet = new Set(positions.slice(0, spec.failCount));

    for (let i = 0; i < spec.count; i++) {
      const seq = String(i + 1).padStart(4, '0');
      const isFail = failSet.has(i);
      records.push({
        件号: `${spec.id}-P${seq}`,
        门店ID: spec.id,
        门店名称: spec.name,
        订单号: spec.orderId,
        实物名称: `按件抽检实物 ${seq}`,
        判定: isFail ? '不合格' : '合格',
        检验时间: new Date(baseTime + i * 47000).toISOString(),
        检验员: inspectors[i % inspectors.length],
      });
    }
  }
  return records;
}

export function recordsToJsonl(records) {
  return records.map(r => JSON.stringify(r)).join('\n') + '\n';
}

// 两种导入方式的文件产物。
export function buildSampleArtifacts() {
  const all = buildSampleRawRecords();
  const bulkJsonl = recordsToJsonl(all);
  const splitFiles = SAMPLE_STORE_SPECS.map(spec => {
    const rows = all.filter(r => r['门店ID'] === spec.id);
    return {
      filename: `${spec.id}.jsonl`,
      storeId: spec.id,
      storeName: spec.name,
      content: rows.length ? recordsToJsonl(rows) : '',
      pieces: rows.length,
    };
  });
  return { bulkJsonl, splitFiles, records: all };
}

// 期望值（对账基准）：总数 1000 = 1 + 17 + 982。
export function buildExpectedOverview() {
  const stores = SAMPLE_STORE_SPECS.map(spec => {
    const pass = spec.count - spec.failCount;
    return {
      id: spec.id,
      name: spec.name,
      pieces: spec.count,
      pass,
      fail: spec.failCount,
      passRate: spec.count > 0 ? pass / spec.count : null,
      status: spec.count > 0 ? 'concluded' : 'no-conclusion',
    };
  });
  const pieces = stores.reduce((n, s) => n + s.pieces, 0);
  const pass = stores.reduce((n, s) => n + s.pass, 0);
  const fail = stores.reduce((n, s) => n + s.fail, 0);
  return {
    total: { pieces, pass, fail, passRate: pieces ? pass / pieces : null },
    stores,
  };
}

export function writeSampleArtifacts(dir) {
  const artifacts = buildSampleArtifacts();
  mkdirSync(join(dir, 'bulk'), { recursive: true });
  mkdirSync(join(dir, 'split'), { recursive: true });
  writeFileSync(join(dir, 'bulk', 'all-judgments.jsonl'), artifacts.bulkJsonl, 'utf8');
  for (const f of artifacts.splitFiles) {
    writeFileSync(join(dir, 'split', f.filename), f.content, 'utf8');
  }
  return {
    bulkPath: join(dir, 'bulk', 'all-judgments.jsonl'),
    splitDir: join(dir, 'split'),
    splitPaths: artifacts.splitFiles.map(f => join(dir, 'split', f.filename)),
  };
}

// 界面“载入示例订单”使用：走与文件导入完全相同的解析归一化管线。
export function buildSampleDataset() {
  const { bulkJsonl } = buildSampleArtifacts();
  const { records } = parseJudgmentText(bulkJsonl, 'all-judgments.jsonl');
  const ds = new OverviewDataset();
  ds.source = 'demo-sample';
  ds.addRecords(records);
  const empty = SAMPLE_STORE_SPECS.find(s => s.count === 0);
  if (empty) ds.registerEmptyStore({ storeId: empty.id, storeName: empty.name });
  return ds;
}
