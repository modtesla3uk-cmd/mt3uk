/*
  admin.html, Shop orders panel: every paid order from the Shop (GET /shop/orders/admin, admin key), newest first, with what to
  post and where, and a Posted switch (POST, { id, sent }; the buyer is emailed the first time). Orders not passed on are counted on the bell (admin.html).
*/
(function () {
  var API = 'https://late-darkness-ebc8.modtesla3uk.workers.dev';
  var wrap = document.getElementById('shop-orders-wrap');
  if (!wrap) return;
  var listEl = document.getElementById('shop-orders-list'), noteEl = document.getElementById('shop-orders-note'), countEl = document.getElementById('shop-orders-count');
  var orders = [];
  function key() {
    var input = document.getElementById('admin-key');
    return (input && input.value.trim()) || sessionStorage.getItem('mt3ukAdminKey') || '';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(p) { return '£' + ((Number(p) || 0) / 100).toFixed(2); }
  function call(method, body) {
    var opts = { method: method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(API + '/shop/orders/admin?key=' + encodeURIComponent(key()), opts)
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { d.ok = r.ok; return d; }); });
  }
  function when(iso) {
    var d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }
  function draw() {
    var waiting = orders.filter(function (o) { return !o.sent; }).length;
    countEl.textContent = orders.length ? '(' + waiting + ' to post of ' + orders.length + ')' : '';
    if (!orders.length) { listEl.innerHTML = '<p class="iv-note">No orders yet.</p>'; return; }
    // Orders still to post first, completed ones below.
    var shown = orders.filter(function (o) { return !o.sent; }).concat(orders.filter(function (o) { return o.sent; }));
    listEl.innerHTML = shown.map(function (o) {
      var a = o.address || {};
      var addr = [o.name, a.line1, a.line2, a.city, a.postal_code, a.country].filter(Boolean).map(esc).join(', ');
      return '<article class="so-order' + (o.sent ? ' is-sent' : '') + '" data-id="' + esc(o.id) + '">' +
        '<header><b>' + esc(o.ref) + '</b><span>' + esc(when(o.at)) + '</span>' +
          (o.sent ? '<em class="so-pill is-done">Completed, posted' + (o.sentAt ? ' ' + esc(when(o.sentAt)) : '') + '</em>' : '<em class="so-pill">To post</em>') +
          '<span class="so-total">' + money(o.total) + '</span></header>' +
        '<ul>' + o.lines.map(function (l) { return '<li>' + esc(l.qty) + ' × ' + esc(l.title) + '</li>'; }).join('') + '</ul>' +
        '<p class="so-addr">' + addr + '</p><p class="so-addr">' + esc(o.email) + '</p>' +
        '<button type="button" class="tk-switch" role="switch" aria-checked="' + (o.sent ? 'true' : 'false') + '" data-sent><span class="tk-track"></span><span>Posted</span></button>' +
        '</article>';
    }).join('');
  }
  function load() {
    if (!key()) return Promise.resolve();
    return call('GET').then(function (d) {
      if (!d.ok || !d.success) { noteEl.textContent = d.message || 'Could not load the orders.'; return; }
      noteEl.textContent = '';
      orders = d.orders || [];
      draw();
    });
  }
  listEl.addEventListener('click', function (e) {
    var b = e.target.closest('[data-sent]');
    if (!b) return;
    var id = b.closest('[data-id]').getAttribute('data-id'), on = b.getAttribute('aria-checked') !== 'true';
    call('POST', { id: id, sent: on }).then(function (d) {
      if (!d.ok || !d.success) { noteEl.textContent = d.message || 'Could not save that.'; return; }
      orders.forEach(function (o) { if (o.id === id) { o.sent = on; o.sentAt = d.order && d.order.sentAt || ''; } });
      noteEl.textContent = on && d.emailed ? 'Marked as posted. The buyer has been emailed.' : '';
      draw();
      document.dispatchEvent(new CustomEvent('mt3uk-bell-refresh'));
    });
  });
  document.addEventListener('mt3uk-admin-refresh', load);
  document.addEventListener('mt3uk-admin-changed', load);
  load();
})();
