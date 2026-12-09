/*
  admin.html, Shop stock panel: every product and size from data/shop-catalogue.json with an In stock / Sold out button
  (GET /shop/stock/admin, POST { variantId, available } or { handle, available }, admin key). A sold out size cannot be bought.
*/
(function () {
  var API = 'https://late-darkness-ebc8.modtesla3uk.workers.dev';
  var wrap = document.getElementById('shop-stock-wrap');
  if (!wrap) return;
  var listEl = document.getElementById('shop-stock-list'), noteEl = document.getElementById('shop-stock-note');
  function key() {
    var input = document.getElementById('admin-key');
    return (input && input.value.trim()) || sessionStorage.getItem('mt3ukAdminKey') || '';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function call(method, body) {
    var opts = { method: method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(API + '/shop/stock/admin?key=' + encodeURIComponent(key()), opts)
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { d.ok = r.ok; return d; }); });
  }
  function draw(products) {
    listEl.innerHTML = products.map(function (p) {
      var allOn = p.variants.every(function (v) { return v.available; });
      return '<div class="so-order"><div class="so-actions"><strong>' + esc(p.title) + '</strong>' +
        '<button type="button" class="so-btn" data-handle="' + esc(p.handle) + '" data-on="' + (allOn ? '0' : '1') + '">' + (allOn ? 'Mark all sold out' : 'Mark all in stock') + '</button></div>' +
        '<div class="so-actions">' + p.variants.map(function (v) {
          return '<button type="button" class="so-btn' + (v.available ? '' : ' so-danger') + '" data-variant="' + esc(v.id) + '" data-on="' + (v.available ? '0' : '1') + '" aria-pressed="' + (v.available ? 'true' : 'false') + '">' +
            esc(v.title) + ': ' + (v.available ? 'In stock' : 'Sold out') + '</button>';
        }).join('') + '</div></div>';
    }).join('');
  }
  function show(d) {
    if (d.ok && d.products) { noteEl.textContent = ''; draw(d.products); return; }
    noteEl.textContent = d.ok === false && !d.products ? (d.message || 'Could not load the stock. Check the admin key.') : '';
  }
  function load() { if (key()) call('GET').then(show); }
  listEl.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-on]');
    if (!b) return;
    var body = { available: b.getAttribute('data-on') === '1' };
    if (b.hasAttribute('data-variant')) body.variantId = b.getAttribute('data-variant'); else body.handle = b.getAttribute('data-handle');
    call('POST', body).then(show);
  });
  document.addEventListener('mt3uk-admin-refresh', load);
  load();
})();
