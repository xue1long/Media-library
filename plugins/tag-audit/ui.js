// 打标池体检的面板：拉插件自己的路由，渲染成一张表。
// 样式写在面板里（按 data-settings-pane 收窄），插件不碰核心 css/。
(function () {
  if (!window.AtlasPlugins) return;
  var ROUTE = '/api/plugins/tag-audit/p/audit';
  var SCOPE = '[data-settings-pane="plugin-tag-audit"]';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function pct(v) { return (v * 100).toFixed(1) + '%'; }

  function table(rows) {
    var head = '<tr><th>集合</th><th>池文件</th><th>池标签</th><th>素材</th><th>在用标签</th><th>池覆盖</th><th>池外(种/挂载)</th></tr>';
    var body = rows.map(function (r) {
      return '<tr><td>' + esc(r.collection) + '</td>' +
        '<td>' + esc(r.file) + '</td>' +
        '<td>' + r.poolTags + '</td>' +
        '<td>' + r.assets + '</td>' +
        '<td>' + r.distinctTags + '</td>' +
        '<td>' + pct(r.coverage) + '</td>' +
        '<td>' + r.outOfPool + ' / ' + r.outOfPoolMounts + '</td></tr>';
    }).join('');
    return '<table>' + head + body + '</table>';
  }

  AtlasPlugins.register({
    id: 'tag-audit',
    title: '打标池体检',
    mount: function (el) {
      el.insertAdjacentHTML('afterbegin',
        '<style>' +
        SCOPE + ' table { width: 100%; border-collapse: collapse; font-size: 12.5px; }' +
        SCOPE + ' th, ' + SCOPE + ' td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--border); }' +
        SCOPE + ' th { color: var(--muted); font-weight: 500; }' +
        SCOPE + ' .note { color: var(--muted); font-size: 12.5px; }' +
        '</style>');
      el.insertAdjacentHTML('beforeend',
        '<header class="settings-head"><div><h2>打标池体检</h2>' +
        '<p>每个集合的池覆盖率与池外标签。只读，不改库（口径见 docs/tagging-pools.md）。</p></div>' +
        '<button class="btn btn-secondary btn-sm" type="button" data-reload>刷新</button></header>' +
        '<div data-body></div>');
      var body = el.querySelector('[data-body]');

      function load() {
        body.innerHTML = '<p class="note">读取中…</p>';
        fetch(ROUTE).then(function (r) {
          return r.json().then(function (data) { return { ok: r.ok, data: data }; });
        }).then(function (res) {
          if (!res.ok || res.data.error) {
            body.innerHTML = '<p class="note">读取失败：' + esc(res.data.error || 'HTTP ' + res.status) + '</p>';
            return;
          }
          if (!res.data.rows.length) {
            body.innerHTML = '<p class="note">库里还没有素材。</p>';
            return;
          }
          body.innerHTML = table(res.data.rows);
        }).catch(function (err) {
          body.innerHTML = '<p class="note">读取失败：' + esc(err.message) + '</p>';
        });
      }

      el.querySelector('[data-reload]').addEventListener('click', load);
      load();
    }
  });
})();
