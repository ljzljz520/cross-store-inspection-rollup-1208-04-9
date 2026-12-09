// 导入文件解析：JSON 数组 / 包裹对象 / JSONL / CSV，统一归一化为逐件判定记录。
import { normalizeVerdict, pickVerdict } from './verdicts.js';

const STORE_ID_KEYS = [
  'storeId', 'store_id', 'storeid', 'shopId', 'shop_id', 'shopCode', 'storeCode',
  'store', 'shop', 'branchId', 'branch_id', 'branch', 'siteId', 'site',
  '门店ID', '门店编号', '门店代码', '门店', '店铺ID', '店铺', '分店', '门店id',
];

const STORE_NAME_KEYS = [
  'storeName', 'store_name', 'shopName', 'shop_name', 'branchName',
  '门店名称', '店铺名称', '分店名称', '门店名',
];

const PIECE_ID_KEYS = [
  'pieceId', 'piece_id', 'pieceNo', 'piece_no', 'itemId', 'item_id', 'itemNo',
  'id', 'serialNo', 'serial_no', 'sn', 'barcode', 'qrCode', 'token',
  '件号', '零件号', '实物ID', '实物编号', '实物码', '序列号', '编号',
];

const ORDER_ID_KEYS = [
  'orderId', 'order_id', 'orderNo', 'order_no', 'poNo', 'po_no', 'purchaseOrder',
  '订单号', '订单编号', '单号', '采购订单',
];

const ITEM_NAME_KEYS = [
  'itemName', 'item_name', 'productName', 'product_name', 'skuName', 'name', 'title',
  'goodsName', 'materialName',
  '实物名称', '品名', '商品名称', '产品名称', '物料名称', '零件名称', '抽检物',
];

const TIME_KEYS = ['checkedAt', 'checked_at', 'checkTime', 'check_time', 'inspectedAt', 'time', 'timestamp', 'date', 'judgedAt', '检验时间', '抽检时间', '判定时间', '日期', '时间'];
const INSPECTOR_KEYS = ['inspector', 'inspectorName', 'checker', 'operator', 'reviewer', '检验员', '抽检员', '检测员', '操作员'];

function pickField(raw, keys) {
  for (const key of keys) {
    const v = raw[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return undefined;
}

export function storeIdFromFilename(filename) {
  const base = String(filename || '').split(/[\\/]/).pop();
  return base.replace(/\.[^.]+$/, '').trim();
}

// 把任意原始行归一化为标准逐件记录。
// fallbackStore 用于分门店导入时文件名兜底；records 内显式门店字段优先。
export function normalizeRecord(raw, index, fallbackStore = {}) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`第 ${index + 1} 条记录不是对象`);
  }
  const verdictRaw = pickVerdict(raw);
  const verdict = normalizeVerdict(verdictRaw, { recordIndex: index });

  let storeId = pickField(raw, STORE_ID_KEYS);
  let storeName = pickField(raw, STORE_NAME_KEYS);
  if (storeId === undefined) {
    if (fallbackStore.storeId) storeId = fallbackStore.storeId;
    else throw new Error(`第 ${index + 1} 条记录缺少门店字段（如 storeId / 门店）`);
  }
  storeId = String(storeId).trim();
  if (storeName === undefined) storeName = fallbackStore.storeName || storeId;
  storeName = String(storeName).trim();

  const pieceId = pickField(raw, PIECE_ID_KEYS);
  return {
    pieceId: pieceId === undefined ? `${storeId}-#${index + 1}` : String(pieceId).trim(),
    storeId,
    storeName,
    orderId: String(pickField(raw, ORDER_ID_KEYS) ?? '').trim(),
    itemName: String(pickField(raw, ITEM_NAME_KEYS) ?? '').trim(),
    verdict,
    pass: verdict === 'pass',
    checkedAt: String(pickField(raw, TIME_KEYS) ?? '').trim(),
    inspector: String(pickField(raw, INSPECTOR_KEYS) ?? '').trim(),
    sourceIndex: index,
  };
}

// ---- CSV（RFC 4180 子集，支持引号内逗号/换行/双引号转义）----
export function parseCsv(text) {
  const rows = [];
  let field = '';
  let row = [];
  let inQuotes = false;
  const pushField = () => { row.push(field); field = ''; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      pushField();
    } else if (c === '\n') {
      pushRow();
    } else if (c === '\r') {
      if (text[i + 1] === '\n') i++;
      pushRow();
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length > 0) pushRow();
  const nonEmpty = rows.filter(r => r.length > 1 || (r.length === 1 && r[0].trim() !== ''));
  if (nonEmpty.length === 0) return [];
  const header = nonEmpty[0].map(h => h.trim());
  return nonEmpty.slice(1).map((cells, i) => {
    const obj = {};
    header.forEach((h, idx) => { obj[h] = cells[idx] ?? ''; });
    obj.__row = i + 2;
    return obj;
  });
}

function parseJsonl(text) {
  const records = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const t = line.trim();
    if (!t) return;
    try {
      records.push(JSON.parse(t));
    } catch (err) {
      throw new Error(`第 ${i + 1} 行 JSON 解析失败：${err.message}`);
    }
  });
  return records;
}

function unwrapJson(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (const key of ['records', 'items', 'data', 'rows', 'judgments', 'list', 'pieces']) {
      if (Array.isArray(value[key])) return value[key];
    }
  }
  throw new Error('JSON 内容应为判定记录数组，或包含 records/items/data 数组的对象');
}

// 解析导入文本，返回原始记录数组（尚未归一化）。
export function parseImportText(content, filename = '') {
  const text = typeof content === 'string' ? content : Buffer.from(content).toString('utf8');
  const ext = String(filename).split('.').pop()?.toLowerCase() || '';
  const trimmed = text.trimStart();
  const firstLine = text.split(/\r?\n/)[0] || '';

  if (ext === 'csv') {
    return { format: 'csv', rawRecords: parseCsv(text) };
  }
  if (ext === 'jsonl' || ext === 'ndjson') {
    return { format: 'jsonl', rawRecords: parseJsonl(text) };
  }
  if (ext === 'json') {
    return { format: 'json', rawRecords: unwrapJson(JSON.parse(text)) };
  }

  // 未知扩展名：按内容探测
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      return { format: 'json', rawRecords: unwrapJson(JSON.parse(text)) };
    } catch {
      return { format: 'jsonl', rawRecords: parseJsonl(text) };
    }
  }
  if (firstLine.includes(',') || firstLine.includes('\t')) {
    return { format: 'csv', rawRecords: parseCsv(text) };
  }
  return { format: 'jsonl', rawRecords: parseJsonl(text) };
}

// 便捷入口：解析 + 归一化。fallbackStore 见 normalizeRecord。
export function parseJudgmentText(content, filename, fallbackStore = {}) {
  const { format, rawRecords } = parseImportText(content, filename);
  const records = rawRecords.map((raw, i) => normalizeRecord(raw, i, fallbackStore));
  return { format, records };
}
