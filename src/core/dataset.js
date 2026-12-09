// 跨门店抽检总览的内存数据集：
// - 逐件保存候选实物清单（每店独立可查）
// - 维护分店/总览计数与合格率
// - 支持“整单导入”与“分门店导入后合并”两条路径得到同一结果

export const NO_CONCLUSION = 'no-conclusion';
export const CONCLUDED = 'concluded';

export class OverviewDataset {
  constructor() {
    /** @type {Map<string, StoreBucket>} */
    this.stores = new Map();
    this.source = 'empty';
    this.createdAt = new Date().toISOString();
  }

  ensureStore(storeId, storeName) {
    const id = String(storeId);
    let store = this.stores.get(id);
    if (!store) {
      store = { id, name: String(storeName || id), pieces: [], pass: 0, fail: 0 };
      this.stores.set(id, store);
    } else if (storeName && (!store.name || store.name === id)) {
      store.name = String(storeName);
    }
    return store;
  }

  registerEmptyStore({ storeId, storeName }) {
    return this.ensureStore(storeId, storeName);
  }

  addRecords(records) {
    for (const rec of records) {
      const store = this.ensureStore(rec.storeId, rec.storeName);
      store.pieces.push(rec);
      if (rec.verdict === 'pass') store.pass += 1;
      else store.fail += 1;
    }
    return this;
  }

  // 合并另一个数据集（分门店批次合并用）。零件门店的“尚无结论”状态也一并保留。
  mergeFrom(other) {
    for (const otherStore of other.stores.values()) {
      const target = this.ensureStore(otherStore.id, otherStore.name);
      for (const piece of otherStore.pieces) {
        target.pieces.push(piece);
        if (piece.verdict === 'pass') target.pass += 1;
        else target.fail += 1;
      }
    }
    return this;
  }

  getStore(storeId) {
    return this.stores.get(String(storeId)) ?? null;
  }

  storeSummary(store) {
    const pieces = store.pieces.length;
    return {
      id: store.id,
      name: store.name,
      pieces,
      pass: store.pass,
      fail: store.fail,
      passRate: pieces > 0 ? store.pass / pieces : null,
      status: pieces > 0 ? CONCLUDED : NO_CONCLUSION,
    };
  }

  overview() {
    const storeList = [...this.stores.values()].map(s => this.storeSummary(s));
    const pieces = storeList.reduce((n, s) => n + s.pieces, 0);
    const pass = storeList.reduce((n, s) => n + s.pass, 0);
    const fail = storeList.reduce((n, s) => n + s.fail, 0);
    return {
      source: this.source,
      createdAt: this.createdAt,
      total: {
        pieces,
        pass,
        fail,
        passRate: pieces > 0 ? pass / pieces : null,
        storeCount: storeList.length,
        concludedStoreCount: storeList.filter(s => s.status === CONCLUDED).length,
        noConclusionStoreCount: storeList.filter(s => s.status === NO_CONCLUSION).length,
      },
      stores: storeList,
    };
  }

  // 某店候选实物独立查询：关键词 + 判定过滤 + 分页。
  queryItems(storeId, { q = '', verdict = 'all', limit = 50, offset = 0 } = {}) {
    const store = this.getStore(storeId);
    if (!store) return null;
    const keyword = String(q || '').trim().toLowerCase();
    let items = store.pieces;
    if (verdict === 'pass' || verdict === 'fail') {
      items = items.filter(p => p.verdict === verdict);
    }
    if (keyword) {
      items = items.filter(p =>
        p.pieceId.toLowerCase().includes(keyword) ||
        p.orderId.toLowerCase().includes(keyword) ||
        p.itemName.toLowerCase().includes(keyword) ||
        p.inspector.toLowerCase().includes(keyword) ||
        p.storeName.toLowerCase().includes(keyword),
      );
    }
    const total = items.length;
    const pageLimit = Math.max(1, Math.min(1000, Number(limit) || 50));
    const pageOffset = Math.max(0, Number(offset) || 0);
    const page = items.slice(pageOffset, pageOffset + pageLimit);
    return {
      store: this.storeSummary(store),
      total,
      limit: pageLimit,
      offset: pageOffset,
      items: page,
    };
  }

  allItems(storeId) {
    const store = this.getStore(storeId);
    return store ? store.pieces.slice() : null;
  }
}

export function createDatasetFromRecords(records, { source = 'bulk' } = {}) {
  const ds = new OverviewDataset();
  ds.source = source;
  ds.addRecords(records);
  return ds;
}
