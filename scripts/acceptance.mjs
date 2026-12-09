// 验收：按件计数示例订单（1 / 17 / 982 件 + 0 件门店）。
// 覆盖：核心两条导入路径对账、HTTP 端到端、逐件实物清单独立查询、空门店“尚无结论”、CSV/判定兼容。
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createReporter, startServer, uploadFiles } from './lib/verify-utils.mjs';
import { normalizeRecord, parseJudgmentText } from '../src/core/parse-import.js';
import { normalizeVerdict } from '../src/core/verdicts.js';
import { OverviewDataset, createDatasetFromRecords } from '../src/core/dataset.js';
import {
  buildSampleRawRecords,
  buildExpectedOverview,
  writeSampleArtifacts,
} from '../src/core/sample.js';

const rep = createReporter('验收 · 跨门店抽检总览（1 / 17 / 982 件）');
const tmpDir = mkdtempSync(join(tmpdir(), 'cross-store-accept-'));

try {
  // ---------- 0. 原始逐件清单（对账基准） ----------
  const rawRecords = buildSampleRawRecords();
  const expectedPieces = new Map();
  for (let i = 0; i < rawRecords.length; i++) {
    const n = normalizeRecord(rawRecords[i], i, {});
    if (!expectedPieces.has(n.storeId)) expectedPieces.set(n.storeId, new Map());
    expectedPieces.get(n.storeId).set(n.pieceId, n);
  }
  const expected = buildExpectedOverview();
  rep.check('原始逐件清单共 1000 件', rawRecords.length === 1000, `实际 ${rawRecords.length}`);
  rep.check('三店件数 1 / 17 / 982',
    ['S1', 'S2', 'S3'].map(id => expected.stores.find(s => s.id === id).pieces).join('/') === '1/17/982');
  rep.check('基准合格 949 / 不合格 51 / 合格率 94.9%',
    expected.total.pass === 949 && expected.total.fail === 51 && Math.abs(expected.total.passRate - 0.949) < 1e-12,
    `${expected.total.pass}/${expected.total.fail}`);

  const artifacts = writeSampleArtifacts(tmpDir);

  function checkOverview(ov, label, includeEmpty) {
    const expStores = includeEmpty ? expected.stores : expected.stores.filter(s => s.pieces > 0);
    const expTotal = includeEmpty ? expected.total : {
      pieces: 1000, pass: 949, fail: 51, passRate: 0.949,
    };
    rep.check(`${label}：总件数`, ov.total.pieces === expTotal.pieces, `got ${ov.total.pieces}`);
    rep.check(`${label}：总合格`, ov.total.pass === expTotal.pass, `got ${ov.total.pass}`);
    rep.check(`${label}：总不合格`, ov.total.fail === expTotal.fail, `got ${ov.total.fail}`);
    rep.check(`${label}：总合格率`,
      ov.total.passRate !== null && Math.abs(ov.total.passRate - expTotal.passRate) < 1e-12,
      `got ${(ov.total.passRate * 100).toFixed(3)}%`);
    rep.check(`${label}：门店数量`, ov.stores.length === expStores.length, `got ${ov.stores.length}`);
    for (const es of expStores) {
      const s = ov.stores.find(x => x.id === es.id);
      rep.check(`${label}：${es.id}（${es.name}）件数=${es.pieces}`,
        !!s && s.pieces === es.pieces, s ? `got ${s.pieces}` : '门店缺失');
      rep.check(`${label}：${es.id} 合格/不合格=${es.pass}/${es.fail}`,
        !!s && s.pass === es.pass && s.fail === es.fail,
        s ? `got ${s.pass}/${s.fail}` : '');
      rep.check(`${label}：${es.id} 合格率`,
        (es.passRate === null && s?.passRate === null && s.status === 'no-conclusion') ||
        (es.passRate !== null && s && Math.abs(s.passRate - es.passRate) < 1e-12 && s.status === 'concluded'),
        s ? `rate=${s.passRate} status=${s.status}` : '');
    }
  }

  function checkPieceList(items, storeId, label) {
    const want = expectedPieces.get(storeId);
    const byId = new Map(items.map(p => [p.pieceId, p]));
    let ok = items.length === want.size && byId.size === want.size;
    let detail = `got ${items.length} / expected ${want.size}`;
    if (ok) {
      for (const [pid, exp] of want) {
        const got = byId.get(pid);
        if (!got || got.verdict !== exp.verdict || got.storeId !== storeId) {
          ok = false;
          detail = `件 ${pid} 不一致：${JSON.stringify(got && { v: got.verdict, s: got.storeId })} vs ${JSON.stringify({ v: exp.verdict, s: exp.storeId })}`;
          break;
        }
      }
    }
    rep.check(`${label}：${storeId} 逐件清单与原始清单完全一致`, ok, detail);
  }

  // ---------- 1. 路径 A：一次导入全部判定（核心） ----------
  const bulkText = readFileSync(artifacts.bulkPath, 'utf8');
  const bulkParsed = parseJudgmentText(bulkText, 'all-judgments.jsonl');
  const dsA = createDatasetFromRecords(bulkParsed.records, { source: 'bulk' });
  const ovA = dsA.overview();
  rep.check('路径A 解析格式为 jsonl', bulkParsed.format === 'jsonl', bulkParsed.format);
  checkOverview(ovA, '路径A 整单导入', false);
  for (const id of ['S1', 'S2', 'S3']) checkPieceList(dsA.allItems(id), id, '路径A');

  // ---------- 2. 路径 B：按门店拆开再合并（核心） ----------
  const dsB = new OverviewDataset();
  dsB.source = 'split-merged';
  artifacts.splitPaths.forEach((path, idx) => {
    const spec = expected.stores[idx];
    const content = readFileSync(path, 'utf8');
    const { records } = parseJudgmentText(content, `${spec.id}.jsonl`, {
      storeId: spec.id, storeName: spec.name,
    });
    dsB.mergeFrom(createDatasetFromRecords(records, { source: 'split' }));
    if (records.length === 0) dsB.registerEmptyStore({ storeId: spec.id, storeName: spec.name });
  });
  const ovB = dsB.overview();
  checkOverview(ovB, '路径B 分门店合并', true);
  for (const id of ['S1', 'S2', 'S3']) checkPieceList(dsB.allItems(id), id, '路径B');
  rep.check('路径B：S4 零件门店存在且为 no-conclusion',
    ovB.stores.find(s => s.id === 'S4')?.status === 'no-conclusion' &&
    ovB.stores.find(s => s.id === 'S4')?.passRate === null);
  // 两条路径对三家在营店结果必须完全相同
  const a3 = JSON.stringify(ovA.stores.map(s => [s.id, s.pieces, s.pass, s.fail, s.passRate]));
  const b3 = JSON.stringify(ovB.stores.filter(s => s.pieces > 0).map(s => [s.id, s.pieces, s.pass, s.fail, s.passRate]));
  rep.check('两条导入路径的分店统计完全相同', a3 === b3);

  // ---------- 3. 格式与判定兼容性 ----------
  const csv = '门店ID,门店名称,件号,判定,备注\n' +
    'S9,测试店,"P-1, 带逗号",合格,"ok"\n' +
    'S9,测试店,P-2,不合格,\n';
  const csvParsed = parseJudgmentText(csv, 'sample.csv');
  rep.check('CSV 引号/逗号/空字段解析', csvParsed.records.length === 2 &&
    csvParsed.records[0].pieceId === 'P-1, 带逗号' && csvParsed.records[0].verdict === 'pass' &&
    csvParsed.records[1].pieceId === 'P-2' && csvParsed.records[1].verdict === 'fail',
    JSON.stringify(csvParsed.records.map(r => [r.pieceId, r.verdict])));
  rep.check('判定别名归一化',
    normalizeVerdict('OK') === 'pass' && normalizeVerdict('NG') === 'fail' &&
    normalizeVerdict(true) === 'pass' && normalizeVerdict('不合格') === 'fail');
  let threw = false;
  try { normalizeVerdict('待定'); } catch { threw = true; }
  rep.check('未知判定值显式报错（不静默污染对账）', threw);

  // ---------- 4. HTTP 端到端 ----------
  const server = await startServer();
  try {
    const base = server.baseUrl;

    const indexHtml = await (await fetch(`${base}/`)).text();
    rep.check('静态首页可访问且含标题', indexHtml.includes('跨门店抽检总览'));
    const appJs = await fetch(`${base}/app.js`);
    rep.check('前端 app.js 可访问', appJs.status === 200 && (await appJs.text()).includes('loadItems'));
    const css = await fetch(`${base}/styles.css`);
    rep.check('样式表可访问', css.status === 200);
    const health = await (await fetch(`${base}/api/health`)).json();
    rep.check('健康检查', health.ok === true);

    await fetch(`${base}/api/reset`, { method: 'POST' });

    // 4a. HTTP 路径 A：multipart 整单上传
    const bulkBuf = readFileSync(artifacts.bulkPath);
    const bulkFile = new File([bulkBuf], 'all-judgments.jsonl', { type: 'application/x-ndjson' });
    const bulkResp = await uploadFiles(base, '/api/import/bulk', 'file', [{ name: bulkFile.name, file: bulkFile }]);
    rep.check('HTTP 整单导入返回 ok', bulkResp.ok === true && bulkResp.import.count === 1000,
      `count=${bulkResp.import?.count}`);
    checkOverview(bulkResp.overview, 'HTTP 路径A', false);

    async function fetchAllItems(storeId) {
      const all = [];
      let offset = 0;
      const limit = 200;
      for (let guard = 0; guard < 20; guard++) {
        const r = await fetch(`${base}/api/stores/${encodeURIComponent(storeId)}/items?limit=${limit}&offset=${offset}`);
        if (!r.ok) throw new Error(`items HTTP ${r.status}`);
        const d = await r.json();
        all.push(...d.items);
        if (all.length >= d.total || d.items.length === 0) return { all, total: d.total };
        offset += d.items.length;
      }
      throw new Error('分页未结束');
    }
    for (const id of ['S1', 'S2', 'S3']) {
      const { all, total } = await fetchAllItems(id);
      rep.check(`HTTP 路径A ${id} 分页取全 ${total} 件`, total === expectedPieces.get(id).size && all.length === total);
      checkPieceList(all, id, 'HTTP 路径A');
      const failRes = await (await fetch(`${base}/api/stores/${id}/items?verdict=fail&limit=1000`)).json();
      const expFail = expected.stores.find(s => s.id === id).fail;
      rep.check(`HTTP ${id} 不合格筛选=${expFail}`, failRes.total === expFail &&
        failRes.items.every(p => p.verdict === 'fail'), `got ${failRes.total}`);
    }
    const missing = await fetch(`${base}/api/stores/NOPE/items`);
    rep.check('未知门店查询返回 404', missing.status === 404);

    // 4b. HTTP 路径 B：多文件分门店上传 -> 暂存 -> 合并
    await fetch(`${base}/api/reset`, { method: 'POST' });
    const splitFiles = artifacts.splitPaths.map((p, i) => {
      const spec = expected.stores[i];
      const buf = readFileSync(p);
      return { name: `${spec.id}.jsonl`, file: new File([buf], `${spec.id}.jsonl`, { type: 'application/x-ndjson' }) };
    });
    const batchResp = await uploadFiles(base, '/api/batches', 'files', splitFiles);
    rep.check('HTTP 分门店上传 4 个批次', batchResp.batches.length === 4,
      batchResp.batches.map(b => `${b.fileName}:${b.count}`).join(', '));
    rep.check('批次件数 1/17/982/0',
      batchResp.batches.map(b => b.count).join('/') === '1/17/982/0');
    const mergeResp = await (await fetch(`${base}/api/merge`, { method: 'POST' })).json();
    rep.check('HTTP 合并成功', mergeResp.ok === true && mergeResp.mergedBatches === 4);
    checkOverview(mergeResp.overview, 'HTTP 路径B', true);
    for (const id of ['S1', 'S2', 'S3', 'S4']) {
      const { all, total } = await fetchAllItems(id);
      const want = expectedPieces.get(id);
      if (id === 'S4') {
        rep.check('HTTP 路径B S4 清单为空且可独立查询', total === 0 && all.length === 0);
      } else {
        rep.check(`HTTP 路径B ${id} 分页取全 ${total} 件`, total === want.size && all.length === total);
        checkPieceList(all, id, 'HTTP 路径B');
      }
    }

    // 4c. 一键示例载入（界面同款接口）
    const demo = await (await fetch(`${base}/api/demo/load`, { method: 'POST' })).json();
    checkOverview(demo.overview, '示例载入', true);
    rep.check('示例载入来源标记 demo-sample', demo.overview.source === 'demo-sample');
  } finally {
    await server.stop();
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const ok = rep.summary();
  console.log(ok ? '\n验收结论：全部通过 ✅' : '\n验收结论：存在失败 ❌');
  process.exit(ok ? 0 : 1);
} catch (err) {
  console.error('\n验收脚本异常：', err);
  rmSync(tmpDir, { recursive: true, force: true });
  process.exit(1);
}
