// 跨门店抽检总览 —— 零依赖 Node HTTP 服务。
// 启动：node src/server/server.js （默认 127.0.0.1:8787，可用 PORT 覆盖；PORT=0 由系统分配）
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname, resolve } from 'node:path';

import { OverviewDataset } from '../core/dataset.js';
import { parseJudgmentText, storeIdFromFilename, normalizeRecord } from '../core/parse-import.js';
import { buildSampleDataset } from '../core/sample.js';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(here, '..', '..', 'public');
// 注意 PORT=0 表示由系统分配临时端口，不能用 `|| 8787`（0 会被当成 falsy）。
const DEFAULT_PORT = process.env.PORT !== undefined && process.env.PORT !== ''
  ? Number(process.env.PORT)
  : 8787;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BODY_BYTES = 512 * 1024 * 1024;

// 启动即载入按件计数示例订单（1 / 17 / 982 + 0 件门店），便于开箱验收；
// 用户导入真实数据会整体替换，“清空数据”可回到空态。
const state = {
  dataset: buildSampleDataset(),
  batches: [], // 分门店导入的暂存批次
  batchSeq: 0,
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('上传内容超过 512MB 限制'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readForm(req) {
  const body = await readBody(req);
  const contentType = req.headers['content-type'] || '';
  if (!contentType.includes('multipart/form-data')) return null;
  const request = new Request('http://local' + req.url, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body,
  });
  return request.formData();
}

function batchSummary(batch) {
  return {
    id: batch.id,
    fileName: batch.fileName,
    format: batch.format,
    count: batch.records.length,
    pass: batch.pass,
    fail: batch.fail,
    stores: batch.stores,
    emptyStore: batch.emptyStore,
  };
}

function summarizeBatches() {
  return state.batches.map(batchSummary);
}

function parseUploadedFile(filename, content) {
  const fallbackStoreId = storeIdFromFilename(filename);
  const { format, records } = parseJudgmentText(content, filename, {
    storeId: fallbackStoreId,
    storeName: fallbackStoreId,
  });
  return { format, records, fallbackStoreId };
}

function makeBatch(filename, content) {
  const { format, records, fallbackStoreId } = parseUploadedFile(filename, content);
  const storeSet = new Set();
  for (const r of records) storeSet.add(r.storeId);
  const stores = [...storeSet].map((id) => {
    const rec = records.find(r => r.storeId === id);
    return { id, name: rec?.storeName || id, pieces: records.filter(r => r.storeId === id).length };
  });
  const batch = {
    id: `B${++state.batchSeq}`,
    fileName: filename || `batch-${state.batchSeq}`,
    format,
    records,
    pass: records.filter(r => r.verdict === 'pass').length,
    fail: records.filter(r => r.verdict === 'fail').length,
    stores,
    emptyStore: records.length === 0 ? { id: fallbackStoreId, name: fallbackStoreId } : null,
  };
  return batch;
}

async function serveStatic(res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';
  const filePath = normalize(join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + '/') && filePath !== PUBLIC_DIR) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  if (!existsSync(filePath) || !filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const data = await readFile(filePath);
  res.writeHead(200, {
    'content-type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'content-length': data.length,
    'cache-control': rel === '/index.html' ? 'no-cache' : 'public, max-age=60',
  });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://local');
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
    }

    if (req.method === 'GET' && pathname === '/api/overview') {
      return sendJson(res, 200, state.dataset.overview());
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      return sendJson(res, 200, { overview: state.dataset.overview(), batches: summarizeBatches() });
    }

    const itemsMatch = pathname.match(/^\/api\/stores\/([^/]+)\/items$/);
    if (req.method === 'GET' && itemsMatch) {
      const storeId = decodeURIComponent(itemsMatch[1]);
      const result = state.dataset.queryItems(storeId, {
        q: url.searchParams.get('q') || '',
        verdict: url.searchParams.get('verdict') || 'all',
        limit: url.searchParams.get('limit') || 50,
        offset: url.searchParams.get('offset') || 0,
      });
      if (!result) return sendJson(res, 404, { error: `门店 ${storeId} 不存在` });
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/reset') {
      state.dataset = new OverviewDataset();
      state.dataset.source = 'empty';
      state.batches = [];
      state.batchSeq = 0;
      return sendJson(res, 200, { ok: true, overview: state.dataset.overview(), batches: [] });
    }

    if (req.method === 'POST' && pathname === '/api/demo/load') {
      state.dataset = buildSampleDataset();
      state.batches = [];
      return sendJson(res, 200, { ok: true, overview: state.dataset.overview() });
    }

    if (req.method === 'POST' && pathname === '/api/import/bulk') {
      let filename = 'bulk-import.jsonl';
      let content;
      const form = await readForm(req);
      if (form) {
        const file = form.get('file');
        if (!file) return sendJson(res, 400, { error: '缺少 file 字段' });
        filename = file.name || filename;
        content = await file.text();
      } else {
        const raw = await readBody(req);
        let body;
        try { body = JSON.parse(raw.toString('utf8') || '{}'); }
        catch { return sendJson(res, 400, { error: '请求体需为 multipart 文件或 JSON' }); }
        if (Array.isArray(body.records)) {
          const records = body.records.map((r, i) => normalizeRecord(r, i, {}));
          state.dataset = new OverviewDataset();
          state.dataset.source = 'bulk';
          state.dataset.addRecords(records);
          state.batches = [];
          return sendJson(res, 200, {
            ok: true,
            import: { mode: 'bulk-json', filename: body.filename || filename, format: 'json', count: records.length },
            overview: state.dataset.overview(),
          });
        }
        content = body.content ?? body.text ?? '';
        filename = body.filename || filename;
      }
      const { format, records } = parseUploadedFile(filename, content);
      state.dataset = new OverviewDataset();
      state.dataset.source = 'bulk';
      state.dataset.addRecords(records);
      state.batches = [];
      return sendJson(res, 200, {
        ok: true,
        import: { mode: 'bulk', filename, format, count: records.length },
        overview: state.dataset.overview(),
      });
    }

    if (req.method === 'POST' && pathname === '/api/batches') {
      const added = [];
      const form = await readForm(req);
      if (form) {
        const files = form.getAll('files');
        if (files.length === 0) return sendJson(res, 400, { error: '缺少 files 字段（可多选）' });
        for (const file of files) {
          const batch = makeBatch(file.name, await file.text());
          state.batches.push(batch);
          added.push(batchSummary(batch));
        }
      } else {
        const raw = await readBody(req);
        const body = JSON.parse(raw.toString('utf8') || '{}');
        const files = Array.isArray(body.files) ? body.files : [];
        if (files.length === 0) return sendJson(res, 400, { error: 'JSON 需包含 files: [{filename, content}]' });
        for (const f of files) {
          const batch = makeBatch(f.filename || `batch-${state.batchSeq + 1}`, f.content ?? '');
          state.batches.push(batch);
          added.push(batchSummary(batch));
        }
      }
      return sendJson(res, 200, { ok: true, batches: summarizeBatches(), added });
    }

    const batchDelete = pathname.match(/^\/api\/batches\/([^/]+)$/);
    if (req.method === 'DELETE' && batchDelete) {
      const id = decodeURIComponent(batchDelete[1]);
      const before = state.batches.length;
      state.batches = state.batches.filter(b => b.id !== id);
      if (state.batches.length === before) return sendJson(res, 404, { error: '批次不存在' });
      return sendJson(res, 200, { ok: true, batches: summarizeBatches() });
    }

    if (req.method === 'GET' && pathname === '/api/batches') {
      return sendJson(res, 200, { batches: summarizeBatches() });
    }

    if (req.method === 'POST' && pathname === '/api/merge') {
      if (state.batches.length === 0) return sendJson(res, 400, { error: '暂存区没有分门店文件，请先上传各店判定文件' });
      const ds = new OverviewDataset();
      ds.source = 'split-merged';
      for (const batch of state.batches) {
        ds.addRecords(batch.records);
        if (batch.emptyStore) {
          ds.registerEmptyStore({ storeId: batch.emptyStore.id, storeName: batch.emptyStore.name });
        }
      }
      state.dataset = ds;
      return sendJson(res, 200, {
        ok: true,
        mergedBatches: state.batches.length,
        overview: state.dataset.overview(),
        batches: summarizeBatches(),
      });
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: `未知接口 ${req.method} ${pathname}` });
    }

    if (req.method === 'GET') return await serveStatic(res, pathname);
    res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
  } catch (err) {
    const status = err.statusCode || (err.message?.includes('JSON') || err.message?.includes('解析') ? 400 : 500);
    if (!res.headersSent) sendJson(res, status, { error: err.message || String(err) });
    else res.end();
  }
});

server.listen(DEFAULT_PORT, HOST, () => {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : DEFAULT_PORT;
  console.log(`LISTENING http://127.0.0.1:${port}`);
  console.log('跨门店抽检总览已启动');
});

server.on('error', (err) => {
  console.error('服务器启动失败：', err.message);
  process.exit(1);
});
