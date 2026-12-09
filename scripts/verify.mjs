// 一键验收：对账验收 → 切店 P95 → 千万级双核汇总。任一失败则整体失败。
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const steps = [
  ['对账与端到端验收', join(here, 'acceptance.mjs')],
  ['随机切店 P95', join(here, 'perf-switch.mjs')],
  ['千万判定双核汇总', join(here, 'bench-10m.mjs')],
];

let failed = 0;
for (const [title, script] of steps) {
  console.log(`\n########## ${title} ##########`);
  const r = spawnSync(process.execPath, [script], { stdio: 'inherit', cwd: join(here, '..') });
  if (r.status !== 0) {
    console.error(`\n[verify] 步骤失败：${title}（exit=${r.status}）`);
    failed += 1;
    break;
  }
}

if (failed) {
  console.error('\n========== 验收未全部通过 ==========');
  process.exit(1);
}
console.log('\n========== 全部验收通过：对账一致 · 切店 P95<70ms · 千万汇总<2s ==========');
