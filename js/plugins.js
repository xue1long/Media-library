// 插件界面：一部分是核心的「插件」面板（列表 / 安装 / 卸载），一部分是给插件用的注册表——
// 服务端把每个插件的 ui.js 注入 index.html，插件调 AtlasPlugins.register() 在设置里挂一个面板。
// 面板懒挂载：第一次点开那个 tab 才渲染，避免每次开页面都替插件发一轮请求。
(function () {
  var modal = document.getElementById('settingsModal');
  var nav = modal && modal.querySelector('.settings-nav');
  var main = modal && modal.querySelector('.settings-main');
  var mounts = {}; // 面板 key → mount 函数，挂载后置空

  if (!nav || !main) {
    window.AtlasPlugins = { register: function () {} };
    return;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function show(key) {
    modal.querySelectorAll('[data-settings-tab]').forEach(function (tab) {
      tab.classList.toggle('is-active', tab.getAttribute('data-settings-tab') === key);
    });
    modal.querySelectorAll('[data-settings-pane]').forEach(function (pane) {
      pane.hidden = pane.getAttribute('data-settings-pane') !== key;
    });
  }

  function addPanel(key, title, mount) {
    if (modal.querySelector('[data-settings-pane="' + key + '"]')) return;
    var tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'settings-tab';
    tab.setAttribute('data-settings-tab', key);
    tab.textContent = title;
    var anchor = nav.querySelector('[data-settings-tab="about"]') || nav.querySelector('.rail-grow');
    if (anchor) nav.insertBefore(tab, anchor); else nav.appendChild(tab);
    var pane = document.createElement('div');
    pane.className = 'settings-pane';
    pane.setAttribute('data-settings-pane', key);
    pane.hidden = true;
    main.appendChild(pane);
    tab.addEventListener('click', function () {
      show(key);
      var fn = mounts[key];
      mounts[key] = null;
      if (!fn) return;
      try {
        fn(pane);
      } catch (err) {
        pane.textContent = '面板渲染失败：' + ((err && err.message) || err);
      }
    });
    mounts[key] = mount;
  }

  /* ── 核心的「插件」面板：plugins/<id>/ 就是插件，装完重启服务生效 ──────────── */

  var picker = document.createElement('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.hidden = true;
  picker.setAttribute('webkitdirectory', ''); // 选文件夹：上传前就能把文件清单给用户看
  document.body.appendChild(picker);

  addPanel('plugins', '插件', function (el) {
    el.innerHTML =
      '<header class="settings-head"><div><h2>插件</h2>' +
      '<p>插件是 <code>plugins/&lt;id&gt;/</code> 里的代码，能给库加自己的接口和这个设置里的面板。' +
      '装卸之后要重启服务才生效。</p></div>' +
      '<button class="btn btn-primary btn-sm" type="button" data-install>安装插件…</button></header>' +
      '<div data-staged></div><div data-list></div>';
    var staged = el.querySelector('[data-staged]');
    var list = el.querySelector('[data-list]');
    var pending = null;

    function load() {
      list.innerHTML = '<p class="note">读取中…</p>';
      fetch('/api/plugins').then(function (r) { return r.json(); }).then(function (data) {
        var html = '';
        if (!data.plugins.length && !data.errors.length) {
          html = '<p class="note">还没有插件。把插件文件夹拷进 plugins/ 再重启服务，或者点上面的「安装插件…」。</p>';
        }
        data.plugins.forEach(function (p) {
          html += '<div class="plugin-row"><div>' +
            '<strong>' + esc(p.name) + '</strong> <span class="note">' + esc(p.id) + ' ' + esc(p.version) + '</span>' +
            '<div class="note">' + esc(p.dir) + ' · ' + p.routes.length + ' 条路由</div></div>' +
            '<button class="btn btn-ghost btn-sm" type="button" data-remove="' + esc(p.id) + '">卸载</button></div>';
        });
        data.errors.forEach(function (e) {
          html += '<div class="plugin-row is-error"><div><strong>' + esc(e.id) + '</strong> ' +
            '<span class="note">加载失败</span><div class="note">' + esc(e.error) + '</div></div></div>';
        });
        list.innerHTML = html;
      }).catch(function (err) {
        list.innerHTML = '<p class="note">读取失败：' + esc(err.message) + '</p>';
      });
    }

    el.addEventListener('click', function (ev) {
      if (ev.target.closest('[data-install]')) {
        picker.value = '';
        picker.click();
        return;
      }
      var remove = ev.target.closest('[data-remove]');
      if (remove) {
        var id = remove.getAttribute('data-remove');
        if (!window.confirm('卸载 ' + id + '？只删插件代码，数据留在 .local/plugins/' + id + '。重启服务后生效。')) return;
        fetch('/api/plugins/' + encodeURIComponent(id), { method: 'DELETE' })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data.error) { staged.innerHTML = '<p class="note">卸载失败：' + esc(data.error) + '</p>'; return; }
            staged.innerHTML = '<p class="note">已卸载 ' + esc(data.removed) + '，重启服务后生效。</p>';
          });
        return;
      }
      if (ev.target.closest('[data-cancel]')) {
        pending = null;
        staged.innerHTML = '';
        return;
      }
      if (ev.target.closest('[data-ok]') && pending) {
        ev.target.closest('[data-ok]').disabled = true;
        fetch('/api/plugins/install', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(pending)
        }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, d: d }; }); }).then(function (res) {
          if (!res.ok) {
            staged.innerHTML = '<p class="note">安装失败：' + esc(res.d.error || 'HTTP ' + res.status) + '</p>';
            return;
          }
          pending = null;
          staged.innerHTML = '<p class="note">已安装 ' + esc(res.d.installed) + '，重启服务后生效。</p>';
        });
      }
    });

    picker.onchange = function () {
      var files = Array.prototype.slice.call(picker.files || []);
      if (!files.length) return;
      var rels = files.map(function (f) { return String(f.webkitRelativePath || f.name).replace(/\\/g, '/'); });
      var id = rels[0].split('/')[0];
      if (rels.some(function (r) { return r.split('/')[0] !== id; })) {
        staged.innerHTML = '<p class="note">一次只能装一个文件夹里的插件。</p>';
        return;
      }
      if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) {
        staged.innerHTML = '<p class="note">文件夹名就是插件 id，只能用 a-z 0-9 -，且不超过 40 字。</p>';
        return;
      }
      Promise.all(files.map(function (f) { return f.text(); })).then(function (texts) {
        var entries = files.map(function (f, i) {
          return { path: rels[i].split('/').slice(1).join('/'), content: texts[i] };
        });
        pending = { id: id, files: entries };
        var previews = entries.map(function (e) {
          return '<details class="plugin-file" open>' +
            '<summary>' + esc(e.path) + '（' + e.content.length + ' 字）</summary>' +
            '<pre class="text-block mono" style="margin:8px 0 10px;padding:8px 10px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--fg)">' +
            esc(e.content) + '</pre></details>';
        });
        staged.innerHTML = '<div class="plugin-stage">' +
          '<p><strong>将安装 ' + esc(id) + '</strong>：' + entries.length + ' 个文件</p>' +
          '<p class="note">插件代码会在服务进程里以你的权限运行，装之前请看一遍这些文件的完整内容：</p>' +
          '<div class="plugin-previews">' + previews.join('') + '</div>' +
          '<p><button class="btn btn-primary btn-sm" type="button" data-ok>确认安装</button> ' +
          '<button class="btn btn-ghost btn-sm" type="button" data-cancel>取消</button></p></div>';
      });
    };

    load();
  });

  window.AtlasPlugins = {
    register: function (def) {
      if (!def || !def.id || typeof def.mount !== 'function') return;
      addPanel('plugin-' + def.id, def.title || def.id, def.mount);
    }
  };
})();
