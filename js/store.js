(function () {
  var D = window.AtlasData;
  var KEY = 'atlas:library:v1';

  function readLibrary() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function pad4(n) {
    var s = String(n);
    while (s.length < 4) s = '0' + s;
    return s;
  }

  function indexOfId(list, id) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return i;
    }
    return -1;
  }

  var saved = readLibrary();
  var removed = Array.isArray(saved.removed) ? saved.removed.slice() : [];
  var tagOverrides = saved.tags && typeof saved.tags === 'object' ? saved.tags : {};
  var patchOverrides = saved.patches && typeof saved.patches === 'object' ? saved.patches : {};
  var trash = Array.isArray(saved.trash) ? saved.trash.slice() : [];
  var uploads = Array.isArray(saved.uploads) ? saved.uploads.slice() : [];
  var favorites = D.loadFavorites();

  var seen = {};
  uploads = uploads.filter(function (a) {
    if (!a || !a.id || seen[a.id] || indexOfId(trash, a.id) !== -1) return false;
    seen[a.id] = true;
    return true;
  });
  seen = {};
  trash = trash.filter(function (a) {
    if (!a || !a.id || seen[a.id]) return false;
    seen[a.id] = true;
    return true;
  });

  var assets = uploads.concat(D.ASSETS.filter(function (a) {
    return removed.indexOf(a.id) === -1 && indexOfId(trash, a.id) === -1;
  }));

  function applyTags(a) {
    if (tagOverrides[a.id]) a.tags = tagOverrides[a.id].slice();
    return a;
  }

  function applyOverrides(a) {
    applyTags(a);
    var p = patchOverrides[a.id];
    if (p) {
      for (var k in p) {
        if (Object.prototype.hasOwnProperty.call(p, k)) a[k] = p[k];
      }
    }
    return a;
  }
  assets.forEach(applyOverrides);
  trash.forEach(applyOverrides);

  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        v: 1,
        removed: removed,
        uploads: uploads,
        trash: trash,
        tags: tagOverrides,
        patches: patchOverrides
      }));
    } catch (e) {}
  }

  function byId(id) {
    var i = indexOfId(assets, id);
    if (i !== -1) return assets[i];
    i = indexOfId(trash, id);
    return i !== -1 ? trash[i] : null;
  }

  function isTrash(id) {
    return indexOfId(trash, id) !== -1;
  }

  function isUpload(id) {
    return indexOfId(uploads, id) !== -1;
  }

  function nextId() {
    var max = 0;
    assets.concat(trash).forEach(function (a) {
      var n = parseInt(String(a.id).replace(/[^0-9]/g, ''), 10);
      if (n > max) max = n;
    });
    return 'AW-' + pad4(Math.max(9200, max + 1));
  }

  function addUpload(asset) {
    if (!asset.id) asset.id = nextId();
    if (byId(asset.id)) return false;
    asset.simulated = true;
    assets.unshift(asset);
    uploads.unshift(asset);
    tagOverrides[asset.id] = asset.tags.slice();
    persist();
    return true;
  }

  function moveToTrash(ids) {
    ids.forEach(function (id) {
      var i = indexOfId(assets, id);
      if (i === -1) return;
      var a = assets.splice(i, 1)[0];
      trash.unshift(a);
      if (isUpload(id)) {
        var u = indexOfId(uploads, id);
        if (u !== -1) uploads.splice(u, 1);
      } else if (removed.indexOf(id) === -1) {
        removed.push(id);
      }
    });
    persist();
  }

  function restore(ids) {
    ids.forEach(function (id) {
      var i = indexOfId(trash, id);
      if (i === -1) return;
      var a = trash.splice(i, 1)[0];
      assets.unshift(a);
      if (a.simulated) {
        if (indexOfId(uploads, id) === -1) uploads.unshift(a);
      } else {
        removed = removed.filter(function (x) { return x !== id; });
      }
    });
    persist();
  }

  function removePermanently(ids) {
    ids.forEach(function (id) {
      var i = indexOfId(trash, id);
      if (i === -1) return;
      var a = trash.splice(i, 1)[0];
      if (a.simulated) {
        var u = indexOfId(uploads, id);
        if (u !== -1) uploads.splice(u, 1);
      } else if (removed.indexOf(id) === -1) {
        removed.push(id);
      }
    });
    persist();
  }

  function setTags(id, tags) {
    var a = byId(id);
    if (!a) return false;
    a.tags = tags.slice();
    tagOverrides[id] = tags.slice();
    persist();
    return true;
  }

  function addTag(id, tag) {
    var a = byId(id);
    if (!a || !tag || a.tags.indexOf(tag) !== -1) return false;
    return setTags(id, a.tags.concat([tag]));
  }

  function removeTag(id, tag) {
    var a = byId(id);
    if (!a) return false;
    return setTags(id, a.tags.filter(function (t) { return t !== tag; }));
  }

  function update(id, patch) {
    var a = byId(id);
    if (!a || !patch || typeof patch !== 'object') return false;
    var over = patchOverrides[id] || (patchOverrides[id] = {});
    for (var k in patch) {
      if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
      a[k] = patch[k];
      over[k] = patch[k];
    }
    persist();
    return true;
  }

  function toggleFavorite(id) {
    if (favorites[id]) delete favorites[id];
    else favorites[id] = true;
    D.saveFavorites(favorites);
    return !!favorites[id];
  }

  function isFavorite(id) {
    return !!favorites[id];
  }

  function getFavorites() {
    return favorites;
  }

  function collectionCount(name) {
    return assets.filter(function (a) { return a.collection === name; }).length;
  }

  function totalBytes(includeTrash) {
    var list = includeTrash ? assets.concat(trash) : assets;
    return list.reduce(function (sum, a) { return sum + a.bytes; }, 0);
  }

  window.AtlasStore = {
    assets: function () { return assets; },
    trash: function () { return trash; },
    uploads: function () { return uploads; },
    byId: byId,
    isTrash: isTrash,
    isUpload: isUpload,
    nextId: nextId,
    addUpload: addUpload,
    moveToTrash: moveToTrash,
    restore: restore,
    removePermanently: removePermanently,
    addTag: addTag,
    removeTag: removeTag,
    setTags: setTags,
    update: update,
    toggleFavorite: toggleFavorite,
    isFavorite: isFavorite,
    getFavorites: getFavorites,
    collectionCount: collectionCount,
    totalBytes: totalBytes
  };
})();
