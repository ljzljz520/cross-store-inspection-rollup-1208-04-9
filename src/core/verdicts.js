// 判定值归一化：兼容布尔、数字、中英文常见写法。
// 抽检语境下只有“合格 / 不合格”两类结论；无法识别的值直接报错，避免污染对账。

const PASS_TOKENS = new Set([
  'true', '1', 'yes', 'y', 'ok', 'pass', 'passed', 'p', 'good', 'qualified',
  '合格', '通过', '抽检合格', '判定合格', '一致', '正常',
]);

const FAIL_TOKENS = new Set([
  'false', '0', 'no', 'n', 'ng', 'nok', 'fail', 'failed', 'f', 'bad', 'reject', 'rejected',
  '不合格', '不通过', '未通过', '判定不合格', '不一致', '异常', '不良',
]);

export function normalizeVerdict(value, context = {}) {
  if (value === null || value === undefined || value === '') {
    throw new Error(`缺少判定值${context.recordIndex !== undefined ? `（第 ${context.recordIndex + 1} 条）` : ''}`);
  }
  if (typeof value === 'boolean') return value ? 'pass' : 'fail';
  if (typeof value === 'number') {
    if (value === 1) return 'pass';
    if (value === 0) return 'fail';
    throw new Error(`无法识别的判定数值 ${value}${where(context)}`);
  }
  const token = String(value).trim().toLowerCase();
  if (PASS_TOKENS.has(token)) return 'pass';
  if (FAIL_TOKENS.has(token)) return 'fail';
  // 兼容 “合格(√)” “不合格-3” 这类带后缀的写法
  if (token.includes('不合格') || token.includes('不通过') || token.startsWith('fail') || token.includes('ng')) {
    return 'fail';
  }
  if (token.includes('合格') || token.includes('通过') || token.startsWith('pass') || token.includes('ok')) {
    return 'pass';
  }
  throw new Error(`无法识别的判定值 ${JSON.stringify(value)}${where(context)}`);
}

function where(context) {
  return context.recordIndex !== undefined ? `（第 ${context.recordIndex + 1} 条）` : '';
}

export function verdictLabel(verdict) {
  return verdict === 'pass' ? '合格' : '不合格';
}

// 从一条原始记录中按常见字段别名取出判定原值。
const VERDICT_KEYS = [
  'verdict', 'result', 'conclusion', 'judgment', 'judgement', 'decision',
  'passed', 'isPass', 'is_pass', 'pass', 'ok', 'qualified', 'status', 'state',
  '判定', '结论', '结果', '是否合格', '合格',
];

export function pickVerdict(raw) {
  for (const key of VERDICT_KEYS) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '') return raw[key];
  }
  return undefined;
}
