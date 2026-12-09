// 验收脚本共用的轻量检查器与服务器启停助手。
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export function createReporter(title) {
  const failures = [];
  let passed = 0;
  console.log(`\n===== ${title} =====`);
  return {
    check(name, cond, detail = '') {
      if (cond) {
        passed += 1;
        console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
      } else {
        failures.push({ name, detail });
        console.log(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
      }
      return Boolean(cond);
    },
    info(msg) { console.log(`  [INFO] ${msg}`); },
    get failures() { return failures; },
    get passed() { return passed; },
    summary() {
      console.log(`----- ${title}: ${passed} 通过 / ${failures.length} 失败 -----`);
      if (failures.length) {
        for (const f of failures) console.log(`  ✗ ${f.name}${f.detail ? `：${f.detail}` : ''}`);
        return false;
      }
      return true;
    },
  };
}

const here = dirname(fileURLToPath(import.meta.url)); // /workspace/scripts/lib
export const ROOT = join(here, '..', '..');
export const SERVER_PATH = join(ROOT, 'src', 'server', 'server.js');

export async function startServer(env = {}) {
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  const baseUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('服务器启动超时（15s）')), 15000);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      const m = output.match(/LISTENING http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve(`http://127.0.0.1:${m[1]}`); }
    });
    child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`服务器进程提前退出，code=${code}\n${output}`));
    });
  });

  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) break;
    } catch { /* 等待 */ }
    await new Promise((r) => setTimeout(r, 50));
  }

  return {
    baseUrl,
    child,
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const killer = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
        }, 2000);
        child.on('exit', () => { clearTimeout(killer); resolve(); });
        setTimeout(resolve, 4000); // 兜底，绝不挂住验收流程
      });
    },
  };
}

export async function uploadFiles(baseUrl, endpoint, field, files) {
  const form = new FormData();
  for (const f of files) form.append(field, f.file, f.name);
  const res = await fetch(`${baseUrl}${endpoint}`, { method: 'POST', body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${endpoint} 上传失败 HTTP ${res.status}: ${data.error || res.statusText}`);
  return data;
}

export function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.ceil((p / 100) * sortedAsc.length) - 1);
  return sortedAsc[idx];
}
