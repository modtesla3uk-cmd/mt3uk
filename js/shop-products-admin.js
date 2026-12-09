/*
  admin.html, Shop products panel: change a product's name, price and photos (GET/POST /shop/catalogue/admin, photo upload at
  /shop/catalogue/admin/image?handle=, admin key). The first save copies data/shop-catalogue.json into the worker's store, so the
  file is only the starting list. A price applies to every size unless the sizes are priced differently.
*/
(function () {
  var API = 'https://late-darkness-ebc8.modtesla3uk.workers.dev';
  var wrap = document.getElementById('shop-products-wrap');
  if (!wrap) return;
  var listEl = document.getElementById('shop-products-list'), noteEl = document.getElementById('shop-products-note');
  var products = [], edits = {};
  function key() {
    var input = document.getElementById('admin-key');
    return (input && input.value.trim()) || sessionStorage.getItem('mt3ukAdminKey') || '';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function url(path) { return API + path + (path.indexOf('?') === -1 ? '?' : '&') + 'key=' + encodeURIComponent(key()); }
  function call(method, path, body) {
    var opts = { method: method, cache: 'no-store' };
    if (body !== undefined) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
    return fetch(url(path), opts).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { d.ok = r.ok; return d; }); });
  }
  function state(p) {
    if (!edits[p.handle]) edits[p.handle] = { title: p.title, images: p.images.slice(), prices: {} };
    return edits[p.handle];
  }
  function priceBox(p) {
    var st = state(p);
    function shown(v) { return st.prices[v.id] !== undefined && st.prices[v.id] !== '' ? st.prices[v.id] : Number(v.price).toFixed(2); }
    var same = p.variants.every(function (v) { return shown(v) === shown(p.variants[0]); });
    if (same) return '<label class="sp-field">Price (£, every size)<input type="number" min="0.5" step="0.01" data-price-all value="' + esc(shown(p.variants[0])) + '"></label>';
    return '<div class="sp-sizes">' + p.variants.map(function (v) {
      return '<label class="sp-field">' + esc(v.title) + ' (£)<input type="number" min="0.5" step="0.01" data-price="' + esc(v.id) + '" value="' + esc(shown(v)) + '"></label>';
    }).join('') + '</div>';
  }
  function card(p) {
    var st = state(p);
    var photos = st.images.map(function (u, i) {
      return '<figure class="sp-photo"><img src="' + esc(u) + '" alt="Photo ' + (i + 1) + ' of ' + esc(p.title) + '" loading="lazy">' +
        '<figcaption>' + (i === 0 ? '<em>Main photo</em>' : '<button type="button" class="so-btn" data-first="' + i + '">Make main</button>') +
        '<button type="button" class="so-btn so-danger" data-remove="' + i + '"' + (st.images.length < 2 ? ' disabled' : '') + '>Remove</button></figcaption></figure>';
    }).join('');
    return '<div class="so-order sp-card" data-handle="' + esc(p.handle) + '">' +
      '<label class="sp-field">Name<input type="text" maxlength="120" data-title value="' + esc(st.title) + '"></label>' +
      priceBox(p) +
      '<div class="sp-photos">' + photos + '</div>' +
      '<div class="so-actions"><label class="so-btn sp-add">Add a photo<input type="file" accept="image/jpeg,image/png,image/webp" data-file hidden></label>' +
      '<button type="button" class="so-btn sp-save" data-save>Save changes</button><span class="iv-note" data-msg role="status"></span></div></div>';
  }
  function draw() { listEl.innerHTML = products.map(card).join(''); }
  function load() {
    if (!key()) return;
    call('GET', '/shop/catalogue/admin').then(function (d) {
      if (d.ok && d.products) { noteEl.textContent = ''; products = d.products; edits = {}; draw(); }
      else noteEl.textContent = d.message || 'Could not load the products. Check the admin key.';
    });
  }
  // A big photo is shrunk first (the worker accepts up to 6MB): longest side 1600px, JPEG, or PNG where the file was a PNG.
  function shrink(file) {
    return new Promise(function (resolve) {
      if (file.size < 1500000 && file.type !== 'image/jpeg') return resolve(file);
      var img = new Image(), u = URL.createObjectURL(file);
      img.onload = function () {
        var scale = Math.min(1, 1600 / Math.max(img.width, img.height));
        if (scale === 1 && file.size < 1500000) { URL.revokeObjectURL(u); return resolve(file); }
        var c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(u);
        c.toBlob(function (b) { resolve(b || file); }, file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.9);
      };
      img.onerror = function () { resolve(file); };
      img.src = u;
    });
  }
  function find(el) { var c = el.closest('.sp-card'); return c ? { card: c, p: products.filter(function (x) { return x.handle === c.getAttribute('data-handle'); })[0] } : null; }
  function msg(c, t) { c.querySelector('[data-msg]').textContent = t; }
  function sync(c, p) {
    var st = state(p);
    st.title = c.querySelector('[data-title]').value;
    var all = c.querySelector('[data-price-all]');
    st.prices = {};
    if (all) p.variants.forEach(function (v) { st.prices[v.id] = all.value; });
    c.querySelectorAll('[data-price]').forEach(function (i) { st.prices[i.getAttribute('data-price')] = i.value; });
  }
  listEl.addEventListener('click', function (e) {
    var f = find(e.target); if (!f) return;
    var st = state(f.p), b;
    if ((b = e.target.closest('[data-remove]'))) { sync(f.card, f.p); st.images.splice(Number(b.getAttribute('data-remove')), 1); draw(); return; }
    if ((b = e.target.closest('[data-first]'))) { sync(f.card, f.p); var i = Number(b.getAttribute('data-first')); st.images.unshift(st.images.splice(i, 1)[0]); draw(); return; }
    if (e.target.closest('[data-save]')) {
      sync(f.card, f.p); msg(f.card, 'Saving…');
      call('POST', '/shop/catalogue/admin', { handle: f.p.handle, title: st.title, prices: st.prices, images: st.images }).then(function (d) {
        if (d.ok && d.products) { products = d.products; delete edits[f.p.handle]; draw(); var c = listEl.querySelector('[data-handle="' + f.p.handle + '"]'); if (c) msg(c, 'Saved. The shop shows it within a couple of minutes.'); }
        else msg(f.card, d.message || 'Could not save.');
      });
    }
  });
  listEl.addEventListener('change', function (e) {
    var inp = e.target.closest('[data-file]'); if (!inp || !inp.files[0]) return;
    var f = find(inp), file = inp.files[0]; sync(f.card, f.p); msg(f.card, 'Uploading…');
    shrink(file).then(function (blob) {
      return fetch(url('/shop/catalogue/admin/image?handle=' + encodeURIComponent(f.p.handle)), { method: 'POST', body: blob, cache: 'no-store' }).then(function (r) { return r.json().catch(function () { return {}; }); });
    }).then(function (d) {
      if (d.success && d.url) { var st = state(f.p); if (st.images.length < 8) st.images.push(d.url); draw(); var c = listEl.querySelector('[data-handle="' + f.p.handle + '"]'); if (c) msg(c, 'Photo added. Press Save changes to keep it.'); }
      else msg(f.card, d.message || 'Could not upload that photo.');
    });
  });
  document.addEventListener('mt3uk-admin-refresh', load);
  load();
})();
