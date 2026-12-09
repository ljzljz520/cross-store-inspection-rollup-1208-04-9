/* 跨门店抽检总览前端（零依赖经典脚本，便于静态托管与冒烟测试） */
(function () {
  'use strict';

  var PAGE_SIZE = 50;

  var state = {
    overview: null,
    batches: [],
    selectedId: null,
    page: 0,
    search: '',
    verdict: 'all',
    itemSeq: 0,
    searchTimer: null,
  };

  function $(id) { return document.getElementById(id); }

  var els = {
    connState: $('connState'), connText: $('connText'),
    btnReset: $('btnReset'),
    tabs: document.querySelectorAll('.tab'),
    panes: document.querySelectorAll('.tab-pane'),
    bulkFile: $('bulkFile'), bulkDrop: $('bulkDrop'), bulkStatus: $('bulkStatus'),
    splitFiles: $('splitFiles'), splitDrop: $('splitDrop'), splitStatus: $('splitStatus'),
    batchList: $('batchList'), btnMerge: $('btnMerge'),
    btnDemo: $('btnDemo'), demoMeta: $('demoMeta'),
    kpiPieces: $('kpiPieces'), kpiPass: $('kpiPass'), kpiFail: $('kpiFail'),
    kpiRate: $('kpiRate'), kpiPassRate: $('kpiPassRate'), kpiFailRate: $('kpiFailRate'),
    kpiRateBar: $('kpiRateBar'),
    sourceBadge: $('sourceBadge'), storeGrid: $('storeGrid'),
    detailTitle: $('detailTitle'), detailSub: $('detailSub'),
    detailToolbar: $('detailToolbar'), detailBody: $('detailBody'),
    pager: $('pager'), pagePrev: $('pagePrev'), pageNext: $('pageNext'), pageInfo: $('pageInfo'),
    itemSearch: $('itemSearch'), verdictFilter: $('verdictFilter'),
    toast: $('toast'),
  };

  function fmtInt(n) { return Number(n || 0).toLocaleString('zh-CN'); }
  function pct(rate, digits) {
    if (rate === null || rate === undefined) return '尚无结论';
    return (rate * 100).toFixed(digits === undefined ? 1 : digits) + '%';
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtTime(t) {
    if (!t) return '—';
    var d = new Date(t);
    if (isNaN(d.getTime())) return escapeHtml(t);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  var toastTimer = null;
  function toast(message, kind) {
    els.toast.textContent = message;
    els.toast.className = 'toast' + (kind ? ' ' + kind : '');
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.hidden = true; }, 3600);
  }
  function setStatus(el, message, kind) {
    el.textContent = message || '';
    el.className = 'import-status' + (kind ? ' ' + kind : '');
  }

  async function api(path, options) {
    var res = await fetch(path, options || {});
    var data = null;
    try { data = await res.json(); } catch (e) { /* 非 JSON */ }
    if (!res.ok) throw new Error((data && data.error) || ('请求失败（HTTP ' + res.status + '）'));
    return data;
  }

  function setConn(ok, text) {
    els.connState.className = 'conn ' + (ok ? 'ok' : 'bad');
    els.connText.textContent = text;
  }

  async function checkHealth() {
    try {
      await api('/api/health');
      setConn(true, '服务已连接');
    } catch (e) {
      setConn(false, '服务未连接');
    }
  }

  function renderSourceBadge(source) {
    var map = {
      bulk: ['source-bulk', '整单导入'],
      'split-merged': ['source-split', '分门店合并'],
      'demo-sample': ['source-demo', '示例订单'],
    };
    var m = map[source];
    if (m) {
      els.sourceBadge.className = 'badge ' + m[0];
      els.sourceBadge.textContent = m[1];
    } else {
      els.sourceBadge.className = 'badge';
      els.sourceBadge.textContent = '未导入';
    }
  }

  function renderKpis(o) {
    var t = o.total;
    els.kpiPieces.textContent = fmtInt(t.pieces);
    els.kpiPass.textContent = fmtInt(t.pass);
    els.kpiFail.textContent = fmtInt(t.fail);
    els.kpiRate.textContent = t.passRate === null ? '—' : pct(t.passRate, 1);
    els.kpiPassRate.textContent = '合格率 ' + pct(t.passRate, 1);
    els.kpiFailRate.textContent = t.pieces ? '不良率 ' + pct(t.fail / t.pieces, 1) : '不良率 —';
    els.kpiRateBar.style.width = (t.passRate === null ? 0 : (t.passRate * 100).toFixed(2)) + '%';
    renderSourceBadge(o.source);
  }

  function renderStores(o) {
    if (!o.stores.length) {
      els.storeGrid.innerHTML = '<div class="empty-state wide">尚未导入数据。请从左侧选择一种导入方式，或载入示例订单。</div>';
      return;
    }
    els.storeGrid.innerHTML = o.stores.map(function (s) {
      var active = s.id === state.selectedId ? ' active' : '';
      var noData = s.status === 'no-conclusion' ? ' no-data' : '';
      var bar = s.pieces ?
        '<div class="store-bar"><i class="pass" style="width:' + (s.pass / s.pieces * 100).toFixed(2) + '%"></i><i class="fail" style="width:' + (s.fail / s.pieces * 100).toFixed(2) + '%"></i></div>' :
        '<div class="store-bar"></div>';
      var rateHtml = s.passRate === null
        ? '<span class="store-rate none">尚无结论</span>'
        : '<span class="store-rate">' + pct(s.passRate, 1) + '</span>';
      var tag = s.status === 'no-conclusion'
        ? '<span class="status-tag none">尚无结论</span>'
        : '<span class="status-tag ok">已判定</span>';
      return '' +
        '<button type="button" class="store-card' + active + noData + '" data-store="' + escapeHtml(s.id) + '">' +
          '<div class="store-top">' +
            '<div><div class="store-name">' + escapeHtml(s.name) + '</div>' +
            '<div class="store-id">' + escapeHtml(s.id) + '</div></div>' +
            tag +
          '</div>' +
          '<div class="store-nums">' +
            '<span class="store-total">' + fmtInt(s.pieces) + '</span><span class="store-total-label">件</span>' +
            rateHtml +
          '</div>' +
          bar +
          '<div class="store-split"><span class="p">合格 ' + fmtInt(s.pass) + '</span><span class="f">不合格 ' + fmtInt(s.fail) + '</span></div>' +
        '</button>';
    }).join('');

    Array.prototype.forEach.call(els.storeGrid.querySelectorAll('.store-card'), function (card) {
      card.addEventListener('click', function () { selectStore(card.getAttribute('data-store')); });
    });
  }

  function renderBatches() {
    if (!state.batches.length) {
      els.batchList.innerHTML = '';
      els.btnMerge.disabled = true;
      return;
    }
    els.btnMerge.disabled = false;
    els.batchList.innerHTML = state.batches.map(function (b) {
      var storeText;
      if (b.count === 0 && b.emptyStore) {
        storeText = '空门店 · ' + escapeHtml(b.emptyStore.id) + '（尚无结论）';
      } else {
        storeText = (b.stores || []).map(function (st) {
          return escapeHtml(st.name || st.id) + '（' + escapeHtml(st.id) + '）';
        }).join('、');
      }
      return '<li class="batch-item" data-batch="' + escapeHtml(b.id) + '">' +
        '<div class="batch-icon">📄</div>' +
        '<div class="batch-main"><div class="batch-name" title="' + escapeHtml(b.fileName) + '">' + escapeHtml(b.fileName) + '</div>' +
        '<div class="batch-meta">' + storeText + ' · ' + (b.format || '') + '</div></div>' +
        '<div class="batch-count">' + fmtInt(b.count) + ' 件</div>' +
        '<button type="button" class="btn-link" data-remove="' + escapeHtml(b.id) + '">移除</button>' +
      '</li>';
    }).join('');
    Array.prototype.forEach.call(els.batchList.querySelectorAll('[data-remove]'), function (btn) {
      btn.addEventListener('click', async function () {
        var id = btn.getAttribute('data-remove');
        try {
          var data = await api('/api/batches/' + encodeURIComponent(id), { method: 'DELETE' });
          state.batches = data.batches;
          renderBatches();
          toast('已移除批次 ' + id);
        } catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  function renderAll() {
    if (!state.overview) return;
    renderKpis(state.overview);
    renderStores(state.overview);
    renderBatches();
    if (state.selectedId && !state.overview.stores.some(function (s) { return s.id === state.selectedId; })) {
      state.selectedId = null;
      renderEmptyDetail();
    }
  }

  function renderEmptyDetail() {
    els.detailTitle.textContent = '门店候选实物清单';
    els.detailSub.textContent = '点击上方门店卡片，独立查询该店逐件实物与判定';
    els.detailToolbar.hidden = true;
    els.pager.hidden = true;
    els.detailBody.innerHTML = '<div class="empty-state">尚未选择门店</div>';
  }

  function renderLoading() {
    els.detailToolbar.hidden = false;
    els.pager.hidden = true;
    els.detailBody.innerHTML = '<div class="row-loading"><span class="spinner"></span>正在查询该店实物清单…</div>';
  }

  function renderItems(result) {
    var s = result.store;
    els.detailTitle.textContent = s.name + ' · 实物清单';
    els.detailSub.textContent = s.id + ' · 共 ' + fmtInt(s.pieces) + ' 件 · 合格率 ' + pct(s.passRate, 1) +
      (s.status === 'no-conclusion' ? '（尚无结论）' : '');
    els.detailToolbar.hidden = false;

    if (!result.items.length) {
      els.detailBody.innerHTML = '<div class="empty-state">当前筛选条件下没有实物记录。</div>';
      els.pager.hidden = true;
      return;
    }

    var rows = result.items.map(function (p, idx) {
      var verdict = p.verdict === 'pass'
        ? '<span class="verdict-pill pass">合格</span>'
        : '<span class="verdict-pill fail">不合格</span>';
      return '<tr>' +
        '<td class="cell-sub">' + (result.offset + idx + 1) + '</td>' +
        '<td class="cell-mono">' + escapeHtml(p.pieceId) + '</td>' +
        '<td class="cell-mono">' + escapeHtml(p.orderId || '—') + '</td>' +
        '<td>' + escapeHtml(p.itemName || '—') + '</td>' +
        '<td>' + verdict + '</td>' +
        '<td class="cell-sub">' + fmtTime(p.checkedAt) + '</td>' +
        '<td class="cell-sub">' + escapeHtml(p.inspector || '—') + '</td>' +
      '</tr>';
    }).join('');

    els.detailBody.innerHTML = '<table class="items"><thead><tr>' +
      '<th>#</th><th>件号</th><th>订单号</th><th>实物名称</th><th>判定</th><th>检验时间</th><th>检验员</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table>';

    var start = result.total === 0 ? 0 : result.offset + 1;
    var end = Math.min(result.offset + result.limit, result.total);
    var totalPages = Math.max(1, Math.ceil(result.total / result.limit));
    var currentPage = Math.floor(result.offset / result.limit) + 1;
    els.pageInfo.textContent = '第 ' + start + '–' + end + ' 条 / 共 ' + fmtInt(result.total) + ' 条（第 ' + currentPage + '/' + totalPages + ' 页）';
    els.pagePrev.disabled = result.offset === 0;
    els.pageNext.disabled = result.offset + result.limit >= result.total;
    els.pager.hidden = false;
  }

  async function loadItems() {
    if (!state.selectedId) { renderEmptyDetail(); return; }
    var seq = ++state.itemSeq;
    renderLoading();
    try {
      var params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(state.page * PAGE_SIZE),
        q: state.search,
        verdict: state.verdict,
      });
      var data = await api('/api/stores/' + encodeURIComponent(state.selectedId) + '/items?' + params.toString());
      if (seq !== state.itemSeq) return; // 快速切换时只采纳最新一次结果
      renderItems(data);
    } catch (e) {
      if (seq !== state.itemSeq) return;
      els.detailBody.innerHTML = '<div class="empty-state" style="color:var(--fail)">查询失败：' + escapeHtml(e.message) + '</div>';
      els.pager.hidden = true;
    }
  }

  function selectStore(id) {
    state.selectedId = id;
    state.page = 0;
    renderStores(state.overview);
    loadItems();
  }

  function bindDropzone(dropEl, inputEl, onFiles) {
    inputEl.addEventListener('change', function () {
      if (inputEl.files && inputEl.files.length) onFiles(Array.prototype.slice.call(inputEl.files));
      inputEl.value = '';
    });
    ['dragenter', 'dragover'].forEach(function (ev) {
      dropEl.addEventListener(ev, function (e) { e.preventDefault(); dropEl.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dropEl.addEventListener(ev, function (e) { e.preventDefault(); dropEl.classList.remove('drag'); });
    });
    dropEl.addEventListener('drop', function (e) {
      var files = e.dataTransfer && e.dataTransfer.files ? Array.prototype.slice.call(e.dataTransfer.files) : [];
      if (files.length) onFiles(files);
    });
  }

  async function uploadBulk(files) {
    var file = files[0];
    setStatus(els.bulkStatus, '正在导入 ' + file.name + ' …', 'info');
    try {
      var fd = new FormData();
      fd.append('file', file, file.name);
      var data = await api('/api/import/bulk', { method: 'POST', body: fd });
      state.overview = data.overview;
      state.batches = [];
      state.selectedId = null;
      renderAll();
      setStatus(els.bulkStatus, '导入成功：' + data.import.count + ' 件判定，总合格率 ' + pct(data.overview.total.passRate, 1), 'ok');
      toast('整单导入完成：' + data.import.count + ' 件');
      var first = data.overview.stores[0];
      if (first) selectStore(first.id);
    } catch (e) {
      setStatus(els.bulkStatus, '导入失败：' + e.message, 'err');
      toast(e.message, 'err');
    }
  }

  async function uploadSplit(files) {
    setStatus(els.splitStatus, '正在上传 ' + files.length + ' 个门店文件 …', 'info');
    try {
      var fd = new FormData();
      files.forEach(function (f) { fd.append('files', f, f.name); });
      var data = await api('/api/batches', { method: 'POST', body: fd });
      state.batches = data.batches;
      renderBatches();
      var total = data.batches.reduce(function (n, b) { return n + b.count; }, 0);
      setStatus(els.splitStatus, '已暂存 ' + data.batches.length + ' 个文件，合计 ' + total + ' 件；点击“合并并生成总览”。', 'ok');
      toast('已暂存 ' + files.length + ' 个门店文件');
    } catch (e) {
      setStatus(els.splitStatus, '上传失败：' + e.message, 'err');
      toast(e.message, 'err');
    }
  }

  async function mergeBatches() {
    els.btnMerge.disabled = true;
    setStatus(els.splitStatus, '正在合并各门店数据 …', 'info');
    try {
      var data = await api('/api/merge', { method: 'POST' });
      state.overview = data.overview;
      state.batches = data.batches;
      state.selectedId = null;
      renderAll();
      setStatus(els.splitStatus, '合并完成：' + data.overview.total.pieces + ' 件，总合格率 ' + pct(data.overview.total.passRate, 1), 'ok');
      toast('分门店数据已合并，总览已更新');
      var biggest = data.overview.stores.slice().sort(function (a, b) { return b.pieces - a.pieces; })[0];
      if (biggest) selectStore(biggest.id);
    } catch (e) {
      setStatus(els.splitStatus, '合并失败：' + e.message, 'err');
      toast(e.message, 'err');
      els.btnMerge.disabled = false;
    }
  }

  async function loadDemo() {
    els.btnDemo.disabled = true;
    try {
      var data = await api('/api/demo/load', { method: 'POST' });
      state.overview = data.overview;
      state.batches = [];
      state.selectedId = null;
      renderAll();
      var t = data.overview.total;
      els.demoMeta.textContent = '已载入：' + data.overview.stores.length + ' 个门店 / ' +
        fmtInt(t.pieces) + ' 件（1 + 17 + 982），总合格率 ' + pct(t.passRate, 1) +
        '；0 件门店显示“尚无结论”。';
      toast('示例订单已载入：1 / 17 / 982 件');
      var biggest = data.overview.stores.slice().sort(function (a, b) { return b.pieces - a.pieces; })[0];
      if (biggest) selectStore(biggest.id);
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      els.btnDemo.disabled = false;
    }
  }

  async function resetAll() {
    try {
      var data = await api('/api/reset', { method: 'POST' });
      state.overview = data.overview;
      state.batches = [];
      state.selectedId = null;
      state.page = 0;
      state.search = '';
      state.verdict = 'all';
      els.itemSearch.value = '';
      els.verdictFilter.value = 'all';
      renderAll();
      renderEmptyDetail();
      els.bulkStatus.textContent = '';
      els.splitStatus.textContent = '';
      els.demoMeta.textContent = '数据由固定种子确定性生成，可反复验收。';
      toast('已清空全部数据');
    } catch (e) { toast(e.message, 'err'); }
  }

  // ---------- 事件绑定 ----------
  els.tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      var name = tab.getAttribute('data-tab');
      els.tabs.forEach(function (t) { t.classList.toggle('active', t === tab); });
      els.panes.forEach(function (p) { p.hidden = p.getAttribute('data-pane') !== name; });
    });
  });

  bindDropzone(els.bulkDrop, els.bulkFile, uploadBulk);
  bindDropzone(els.splitDrop, els.splitFiles, uploadSplit);
  els.btnMerge.addEventListener('click', mergeBatches);
  els.btnDemo.addEventListener('click', loadDemo);
  els.btnReset.addEventListener('click', resetAll);

  els.pagePrev.addEventListener('click', function () {
    if (state.page > 0) { state.page--; loadItems(); }
  });
  els.pageNext.addEventListener('click', function () {
    state.page++;
    loadItems();
  });
  els.itemSearch.addEventListener('input', function () {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(function () {
      state.search = els.itemSearch.value.trim();
      state.page = 0;
      loadItems();
    }, 220);
  });
  els.verdictFilter.addEventListener('change', function () {
    state.verdict = els.verdictFilter.value;
    state.page = 0;
    loadItems();
  });

  // ---------- 启动 ----------
  async function boot() {
    await checkHealth();
    try {
      var s = await api('/api/state');
      state.overview = s.overview;
      state.batches = s.batches || [];
      renderAll();
      if (state.overview && state.overview.total.pieces > 0) {
        var biggest = state.overview.stores.slice().sort(function (a, b) { return b.pieces - a.pieces; })[0];
        if (biggest) selectStore(biggest.id);
      } else {
        renderEmptyDetail();
      }
    } catch (e) {
      renderEmptyDetail();
    }
  }

  boot();
})();
