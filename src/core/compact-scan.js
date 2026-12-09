// 千万级判定汇总的紧凑事件流扫描器。
// 规范行（固定键序，UTF-8/ASCII）：{"s":<门店序号>,"v":<1合格|0不合格>}\n
// 这是导入管线中“判定计数”内核的高速路径：逐字节扫描，不分配对象、不做 JSON.parse。

export function compactLine(storeIndex, pass) {
  return `{"s":${storeIndex},"v":${pass ? 1 : 0}}\n`;
}

// 扫描 [start, end) 字节区间内的完整规范行，返回 Map<storeIndex, {t, p}>。
export function scanCompactBuffer(buf, start = 0, end = buf.length) {
  /** @type {Map<number, {t:number, p:number}>} */
  const counts = new Map();
  let i = start;
  const NL = 10;
  const endBound = end;

  while (i < endBound) {
    // 快速定位行尾换行
    let nl = i;
    while (nl < endBound && buf[nl] !== NL) nl++;

    // 解析 "s":<数字> —— 行首固定为 {"s":
    let p = i + 5;
    let s = 0;
    while (p < nl && buf[p] >= 48 && buf[p] <= 57) {
      s = s * 10 + (buf[p] - 48);
      p++;
    }

    // 跳过 , " v " : 共 5 字节，到达判定位
    p += 5;
    const v = buf[p] - 48;

    let c = counts.get(s);
    if (!c) {
      c = { t: 0, p: 0 };
      counts.set(s, c);
    }
    c.t += 1;
    if (v === 1) c.p += 1;

    i = nl + 1;
  }
  return counts;
}

export function countsToPlain(counts) {
  const out = {};
  for (const [k, c] of counts) out[k] = { t: c.t, p: c.p };
  return out;
}

export function mergeCountMaps(maps) {
  /** @type {Map<number, {t:number, p:number}>} */
  const merged = new Map();
  for (const map of maps) {
    for (const [k, c] of map) {
      const cur = merged.get(k) ?? { t: 0, p: 0 };
      cur.t += c.t;
      cur.p += c.p;
      merged.set(k, cur);
    }
  }
  return merged;
}
