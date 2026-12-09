// 性能验收：随机切换门店，端到端（HTTP + 内存索引 + JSON 序列化）测量正确结果延迟，P95 < 70ms。
import { startServer, createReporter, percentile } from './lib/verify-utils.mjs';

const rep = createReporter('性能 · 随机切换门店 P95 < 70ms');
const N = 400;
const WARMUP = 40;
const LIMIT = 50; // 与界面默认分页一致

let exitCode = 0;
const server = await startServer();
try {
  const base = server.baseUrl;
  const demo = await (await fetch(`${base}/api/demo/load`, { method: 'POST' })).json();
  const stores = demo.overview.stores;
  const ids = stores.map(s => s.id);
  const pieceCount = Object.fromEntries(stores.map(s => [s.id, s.pieces]));
  rep.check('示例数据已载入', demo.ok === true && demo.overview.total.pieces === 1000,
    stores.map(s => `${s.id}=${s.pieces}`).join(' '));

  // 可复现的伪随机序列
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  async function switchStore(id) {
    const t0 = performance.now();
    const res = await fetch(`${base}/api/stores/${encodeURIComponent(id)}/items?limit=${LIMIT}&offset=0`);
    const data = await res.json();
    const dt = performance.now() - t0;
    if (!res.ok) throw new Error(`切换 ${id} 失败 HTTP ${res.status}: ${data.error}`);
    if (data.store.id !== id) throw new Error(`返回门店错误：${data.store.id} != ${id}`);
    if (data.total !== pieceCount[id]) throw new Error(`门店 ${id} 件数错误：${data.total} != ${pieceCount[id]}`);
    if (data.items.some(p => p.storeId !== id)) throw new Error(`门店 ${id} 清单混入其他门店实物`);
    if (data.items.length > LIMIT) throw new Error('分页大小异常');
    return dt;
  }

  for (let i = 0; i < WARMUP; i++) await switchStore(ids[Math.floor(rand() * ids.length)]);

  const latencies = [];
  let correctnessOk = true;
  let correctnessDetail = '';
  const switchTrace = [];
  for (let i = 0; i < N; i++) {
    const id = ids[Math.floor(rand() * ids.length)];
    try {
      const dt = await switchStore(id);
      latencies.push(dt);
      switchTrace.push({ i, id, dt });
    } catch (err) {
      correctnessOk = false;
      correctnessDetail = err.message;
      break;
    }
  }

  rep.check('400 次随机切换全部返回正确门店结果', correctnessOk && latencies.length === N, correctnessDetail || `${latencies.length}/${N}`);

  const sorted = [...latencies].sort((a, b) => a - b);
  const p50 = percentile(sorted, 50);
  const p95 = percentile(sorted, 95);
  const p99 = percentile(sorted, 99);
  const max = sorted[sorted.length - 1];
  const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;
  rep.info(`样本 ${N} 次随机切换（门店池 ${ids.join('/')}，每页 ${LIMIT} 条）`);
  rep.info(`延迟 ms：avg=${avg.toFixed(2)} p50=${p50.toFixed(2)} p95=${p95.toFixed(2)} p99=${p99.toFixed(2)} max=${max.toFixed(2)}`);
  rep.check('P95 延迟低于 70ms', p95 < 70, `p95=${p95.toFixed(2)}ms`);

  // 附带：整店全量清单（S3=982 件）一次性查询的延迟与正确性
  const fullLat = [];
  for (let i = 0; i < 100; i++) {
    const id = ids[Math.floor(rand() * ids.length)];
    const t0 = performance.now();
    const res = await fetch(`${base}/api/stores/${encodeURIComponent(id)}/items?limit=1000&offset=0`);
    const data = await res.json();
    fullLat.push(performance.now() - t0);
    if (data.total !== pieceCount[id] || data.items.length !== pieceCount[id]) {
      throw new Error(`全量清单核对失败 ${id}: ${data.items.length}/${data.total}`);
    }
  }
  const fullSorted = [...fullLat].sort((a, b) => a - b);
  rep.info(`全量清单（最多 982 件）100 次：p95=${percentile(fullSorted, 95).toFixed(2)}ms max=${fullSorted[99].toFixed(2)}ms，件数全部正确`);

  const ok = rep.summary();
  console.log(ok ? '\n切店性能结论：P95 达标 ✅' : '\n切店性能结论：未达标 ❌');
  if (!ok) exitCode = 1;
} catch (err) {
  console.error('\n切店性能脚本异常：', err);
  exitCode = 1;
} finally {
  await server.stop();
}
process.exit(exitCode);
