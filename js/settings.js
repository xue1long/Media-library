// 设置弹层：左栏菜单（LLM 提供商 / 关于），右栏内容。
// 提供商预设只读下发；用户选预设 → 只填 key → 拉取模型选择。
// 只通过 /api/settings/llm 读写；接口不回传明文 key，保存时留空表示沿用旧 key。
(function () {
  var modal = document.getElementById('settingsModal');
  if (!modal) return;
  var els = {
    list: document.getElementById('llmList'),
    form: document.getElementById('llmForm'),
    id: document.getElementById('llmId'),
    api: document.getElementById('llmApi'),
    chatPath: document.getElementById('llmChatPath'),
    modelsUrl: document.getElementById('llmModelsUrl'),
    preset: document.getElementById('llmPreset'),
    name: document.getElementById('llmName'),
    base: document.getElementById('llmBase'),
    key: document.getElementById('llmKey'),
    model: document.getElementById('llmModel'),
    modelOptions: document.getElementById('llmModelOptions'),
    pull: document.getElementById('llmPull'),
    vision: document.getElementById('llmVision'),
    isDefault: document.getElementById('llmDefault'),
    status: document.getElementById('llmStatus'),
    add: document.getElementById('llmAdd'),
    test: document.getElementById('llmTest'),
    del: document.getElementById('llmDelete'),
    close: document.getElementById('settingsClose'),
    skillList: document.getElementById('skillList'),
    skillBind: document.getElementById('skillBind'),
    skillStatus: document.getElementById('skillStatus')
  };
  var providers = [];
  var presets = [];
  var currentId = null;
  // 技能只读：文件在 skill/ 里手写，这里只做发现 + 按集合绑定（见 docs/body-tidy.md）。
  var skills = [];
  var skillErrors = [];
  var skillCollections = [];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function api(path, opts) {
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
        return data;
      });
    });
  }

  function setStatus(msg, kind) {
    els.status.textContent = msg || '';
    els.status.className = 'llm-status' + (kind ? ' is-' + kind : '');
  }

  function presetById(id) {
    return presets.find(function (p) { return p.id === id; }) || null;
  }

  function presetForBase(base) {
    var hit = presets.find(function (p) { return p.base_url && p.base_url === base; });
    return hit || presetById('custom');
  }

  function renderPresets() {
    els.preset.innerHTML = presets.map(function (p) {
      return '<option value="' + esc(p.id) + '">' + esc(p.label) + '</option>';
    }).join('');
    els.preset.value = 'custom';
  }

  function renderList() {
    if (!providers.length) {
      els.list.innerHTML = '<p class="side-empty">还没有提供商。选一个预设、填 key、拉取模型即可。</p>';
      return;
    }
    els.list.innerHTML = providers.map(function (p) {
      return '<button type="button" class="llm-item' + (p.id === currentId ? ' is-active' : '') + '" data-llm="' + esc(p.id) + '">' +
        '<b>' + esc(p.name) + (p.is_default ? ' · 默认' : '') + '</b>' +
        '<span>' + esc(p.model || '未填模型') + ' · ' + (p.has_key ? 'key 末 ' + esc(p.key_hint) : '未设 key') + '</span>' +
        '</button>';
    }).join('');
  }

  function fillForm(p) {
    els.id.value = p ? p.id : '';
    els.name.value = p ? p.name || '' : '';
    els.base.value = p ? p.base_url || '' : '';
    els.api.value = p ? p.api || 'openai-completions' : 'openai-completions';
    els.chatPath.value = p ? p.chat_path || '' : '';
    els.modelsUrl.value = p ? p.models_url || '' : '';
    els.key.value = '';
    els.key.placeholder = p && p.has_key ? '已保存（末 ' + p.key_hint + '），留空不修改' : '粘贴 API Key';
    els.model.value = p ? p.model || '' : '';
    els.vision.checked = !!(p && p.supports_vision);
    els.isDefault.checked = !!(p && p.is_default);
    els.del.disabled = !p;
    els.modelOptions.innerHTML = '';
    var preset = p ? presetForBase(p.base_url) : presetById('custom');
    els.preset.value = preset ? preset.id : 'custom';
    if (preset && preset.models) fillModelOptions(preset.models);
    applyHint();
  }

  function fillModelOptions(models) {
    els.modelOptions.innerHTML = (models || []).map(function (m) { return '<option value="' + esc(m) + '"></option>'; }).join('');
  }

  /** 预设只补空字段；用户已改过的名称/地址不覆盖。 */
  function applyPreset(force) {
    var p = presetById(els.preset.value);
    if (!p) return;
    if (force || !els.name.value.trim() || presets.some(function (x) { return x.label === els.name.value.trim(); })) {
      els.name.value = p.label === '自定义' ? '' : p.label;
    }
    if (force || !els.base.value.trim()) els.base.value = p.base_url;
    els.api.value = p.api || 'openai-completions';
    els.chatPath.value = p.chat_path || '';
    els.modelsUrl.value = p.models_url || '';
    els.model.value = '';
    els.modelOptions.innerHTML = '';
    if (p.models && p.models.length) fillModelOptions(p.models);
    els.vision.checked = !!p.supports_vision;
    applyHint();
    if (p.models && p.models.length) setStatus('该提供商预置 ' + p.models.length + ' 个模型，从下拉里选', 'ok');
  }

  function applyHint() {
    var p = presetById(els.preset.value);
    var needsKey = !p || p.needs_key !== false;
    els.key.placeholder = needsKey
      ? (els.id.value ? '已保存的密钥不回传，留空不修改' : '粘贴 API Key')
      : '本地服务通常不需要 key';
    els.model.placeholder = p && p.model_hint ? '例如 ' + p.model_hint + '，或点「拉取模型」' : '点「拉取模型」后选择，或直接手填';
  }

  function select(id) {
    var p = providers.find(function (x) { return x.id === id; }) || null;
    currentId = p ? p.id : null;
    fillForm(p);
    setStatus('');
    renderList();
  }

  function setSkillStatus(msg, kind) {
    els.skillStatus.textContent = msg || '';
    els.skillStatus.className = 'llm-status' + (kind ? ' is-' + kind : '');
  }

  var SKILL_KINDS = [
    { id: 'tidy', label: '整理技能（正文）', empty: '基础规则' },
    { id: 'decompose', label: '拆解技能（提示词）', empty: '未绑定（不能拆解）' }
  ];

  /** 一类技能的一行绑定：选项只列同类技能，绑定指向的缺失文件做成 disabled 标记。 */
  function skillRow(name, kind, current, emptyLabel) {
    var list = skills.filter(function (s) { return s.kind === kind; });
    var known = list.some(function (s) { return s.id === current; });
    return '<label class="skill-bind-row"><span title="' + esc(name) + '">' + esc(name) + '</span>' +
      '<select data-skill-bind="' + esc(name) + '" data-skill-kind="' + esc(kind) + '">' +
      '<option value=""' + (current ? '' : ' selected') + '>' + esc(emptyLabel) + '</option>' +
      list.map(function (s) {
        return '<option value="' + esc(s.id) + '"' + (s.id === current ? ' selected' : '') + '>' + esc(s.name) + '</option>';
      }).join('') +
      (current && !known ? '<option value="' + esc(current) + '" disabled>' + esc(current) + '（缺失）</option>' : '') +
      '</select></label>';
  }

  function renderSkills() {
    els.skillList.innerHTML = (skills.length ? skills.map(function (s) {
      return '<div class="llm-item"><b>' + esc(s.name) +
        ' <span class="skill-kind">' + (s.kind === 'decompose' ? '拆解' : '整理') + '</span></b>' +
        '<span>' + esc(s.description || s.id) + '</span>' +
        '<pre class="skill-rule">' + esc(String(s.rules || '').slice(0, 160)) + '</pre></div>';
    }).join('') : '<p class="side-empty">skill/ 里还没有技能。放一个 .md 文件进去，front matter 写 name 与 description。</p>') +
      skillErrors.map(function (e) {
        return '<p class="llm-status is-error">' + esc(e.file) + '：' + esc(e.error) + '</p>';
      }).join('');

    els.skillBind.innerHTML = skillCollections.length ? SKILL_KINDS.map(function (k) {
      return '<p class="skill-group">' + esc(k.label) + '</p>' + skillCollections.map(function (c) {
        return skillRow(c.name, k.id, k.id === 'decompose' ? c.decomposeSkill : c.tidySkill, k.empty);
      }).join('');
    }).join('') : '<p class="side-empty">还没有集合。</p>';
  }

  function saveSkillBinding(select) {
    var collection = select.getAttribute('data-skill-bind');
    var kind = select.getAttribute('data-skill-kind') || 'tidy';
    var skill = select.value;
    setSkillStatus('保存中…');
    api('/api/skills', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collection: collection, skill: skill, kind: kind })
    }).then(function (data) {
      skillCollections = data.collections || skillCollections;
      renderSkills();
      setSkillStatus('已保存：' + collection + ' · ' + (kind === 'decompose' ? '拆解' : '整理') + ' → ' + (skill || '未绑定'), 'ok');
      // 详情面板的技能下拉读的是 store 里那份缓存，绑完就地刷新，不用整页重载。
      if (window.AtlasStore && window.AtlasStore.loadSkills) window.AtlasStore.loadSkills();
    }).catch(function (err) {
      setSkillStatus('保存失败：' + err.message, 'error');
    });
  }

  function load() {
    return Promise.all([
      api('/api/settings/llm').catch(function (err) {
        setStatus('读取失败：' + err.message, 'error');
        return { providers: [] };
      }),
      api('/api/settings/llm/presets').catch(function () { return { presets: [] }; }),
      // 技能读的是磁盘上的 skill/ 目录，每次打开都重扫：改完 markdown 立刻见。
      api('/api/skills').catch(function (err) {
        setSkillStatus('技能读取失败：' + err.message, 'error');
        return { skills: [], errors: [], collections: [] };
      })
    ]).then(function (out) {
      providers = out[0].providers || [];
      presets = out[1].presets || [];
      skills = out[2].skills || [];
      skillErrors = out[2].errors || [];
      skillCollections = out[2].collections || [];
      renderPresets();
      renderSkills();
      var def = providers.find(function (p) { return p.is_default; }) || providers[0] || null;
      select(currentId && providers.some(function (p) { return p.id === currentId; }) ? currentId : (def && def.id));
      applyHint();
    });
  }

  function formValue() {
    return {
      id: els.id.value || undefined,
      name: els.name.value.trim(),
      base_url: els.base.value.trim(),
      api_key: els.key.value.trim(),
      model: els.model.value.trim(),
      api: els.api.value || 'openai-completions',
      chat_path: els.chatPath.value || '',
      models_url: els.modelsUrl.value || '',
      supports_vision: els.vision.checked,
      is_default: els.isDefault.checked
    };
  }

  function persist(next, okMsg) {
    return api('/api/settings/llm', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providers: next })
    }).then(function (data) {
      providers = data.providers || [];
      var def = providers.find(function (p) { return p.is_default; }) || providers[0] || null;
      select(def ? def.id : null);
      setStatus(okMsg || '已保存', 'ok');
    }).catch(function (err) {
      setStatus('保存失败：' + err.message, 'error');
    });
  }

  els.preset.addEventListener('change', function () { applyPreset(true); });

  els.form.addEventListener('submit', function (e) {
    e.preventDefault();
    var v = formValue();
    if (!v.name) { setStatus('名称不能为空（选预设会自动填）', 'error'); return; }
    if (!v.base_url) { setStatus('Base URL 不能为空', 'error'); return; }
    if (!v.model) { setStatus('模型不能为空：可先「拉取模型」再选', 'error'); return; }
    var next = providers.map(function (p) { return Object.assign({}, p); });
    var i = next.findIndex(function (p) { return p.id === v.id; });
    if (i >= 0) next[i] = Object.assign(next[i], v);
    else next.push(v);
    // 只带当前表单的 api_key；其它条目不带 key，服务端按 id 沿用旧值。
    next = next.map(function (p) { return p.id === v.id ? p : Object.assign({}, p, { api_key: '' }); });
    persist(next, '已保存');
  });

  els.add.addEventListener('click', function () {
    currentId = null;
    fillForm(null);
    els.preset.value = 'custom';
    applyHint();
    renderList();
    els.preset.focus();
  });

  els.del.addEventListener('click', function () {
    if (!currentId) return;
    persist(providers.filter(function (p) { return p.id !== currentId; }), '已删除');
  });

  function pullModels() {
    var v = formValue();
    if (!v.base_url) { setStatus('先选提供商或填 Base URL', 'error'); return; }
    els.pull.disabled = true;
    setStatus('拉取模型中…');
    api('/api/settings/llm/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: v.id, base_url: v.base_url, api_key: v.api_key, api: v.api, models_url: v.models_url })
    }).then(function (r) {
      if (!r.ok) { setStatus('拉取失败：' + (r.error || '未知错误') + '（可继续手填模型）', 'error'); return; }
      var models = r.models || [];
      if (!models.length) { setStatus('该地址没有返回模型列表，可手填模型名', 'error'); return; }
      els.modelOptions.innerHTML = models.map(function (m) { return '<option value="' + esc(m) + '"></option>'; }).join('');
      if (models.length === 1) els.model.value = models[0];
      setStatus('已拉取 ' + models.length + ' 个模型，从下拉里选择', 'ok');
    }).catch(function (err) {
      setStatus('拉取失败：' + err.message, 'error');
    }).then(function () { els.pull.disabled = false; });
  }

  els.pull.addEventListener('click', pullModels);

  els.test.addEventListener('click', function () {
    var v = formValue();
    setStatus('测试中…');
    api('/api/settings/llm/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: v.id, base_url: v.base_url, api_key: v.api_key, api: v.api, model: v.model, chat_path: v.chat_path })
    }).then(function (r) {
      if (r.ok) setStatus('连接成功（HTTP ' + r.status + '）', 'ok');
      else setStatus('连接失败：' + (r.error || ('HTTP ' + r.status)), 'error');
    }).catch(function (err) {
      setStatus('测试失败：' + err.message, 'error');
    });
  });

  els.list.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-llm]');
    if (btn) select(btn.getAttribute('data-llm'));
  });

  els.skillBind.addEventListener('change', function (e) {
    var sel = e.target.closest('[data-skill-bind]');
    if (sel) saveSkillBinding(sel);
  });

  els.close.addEventListener('click', close);

  modal.querySelectorAll('[data-settings-tab]').forEach(function (tab) {
    tab.addEventListener('click', function () {
      var key = tab.getAttribute('data-settings-tab');
      modal.querySelectorAll('[data-settings-tab]').forEach(function (t) {
        t.classList.toggle('is-active', t === tab);
      });
      modal.querySelectorAll('[data-settings-pane]').forEach(function (pane) {
        pane.hidden = pane.getAttribute('data-settings-pane') !== key;
      });
    });
  });

  function open() {
    modal.inert = false;
    modal.classList.add('is-open');
    modal.setAttribute('aria-hidden', 'false');
    document.getElementById('modalScrim').classList.add('is-open');
    load();
    els.preset.focus();
  }

  function close() {
    modal.classList.remove('is-open');
    modal.setAttribute('aria-hidden', 'true');
    modal.inert = true;
    var others = document.getElementById('collectionModal').classList.contains('is-open') ||
      document.getElementById('uploadModal').classList.contains('is-open');
    if (!others) document.getElementById('modalScrim').classList.remove('is-open');
  }

  window.AtlasSettings = { open: open, close: close, refresh: load };
})();
