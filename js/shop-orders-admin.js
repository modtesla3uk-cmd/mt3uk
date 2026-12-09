/*
  admin.html, Shop orders panel: every paid order from the Shop (GET /shop/orders/admin, admin key), newest first, with what to
  post and where, and a Posted switch (POST, { id, sent }; the buyer is emailed the first time). Orders not passed on are counted on the bell (admin.html).
*/
(function () {
  var API = 'https://late-darkness-ebc8.modtesla3uk.workers.dev';
  var wrap = document.getElementById('shop-orders-wrap');
  if (!wrap) return;
  var listEl = document.getElementById('shop-orders-list'), noteEl = document.getElementById('shop-orders-note'), countEl = document.getElementById('shop-orders-count');
  var orders = [], loadOrder = [], openIds = {};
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
  function isTest(o) { return String(o.id).indexOf('cs_test_') === 0; }
  // Everything the order holds, shown when Details is pressed: the full address, what was paid for line by line, and where it came from.
  function details(o) {
    var a = o.address || {};
    var addrLines = [o.name, a.line1, a.line2, a.city, a.state, a.postal_code, a.country].filter(Boolean).map(esc).join('<br>');
    var rows = o.lines.map(function (l) { return '<tr><td>' + esc(l.qty) + ' \u00d7 ' + esc(l.title) + '</td><td>' + money(l.unit) + ' each</td><td>' + money(l.unit * l.qty) + '</td></tr>'; }).join('');
    var utm = o.utm || {};
    return '<div class="so-detail">' +
      '<div class="so-cols"><div><h4>Post to</h4><p>' + addrLines + '</p></div><div><h4>Buyer</h4><p>' + esc(o.email) + '</p><p>' + (o.country === 'IE' ? 'Ireland' : o.country === 'GB' ? 'United Kingdom' : esc(o.country || '')) + '</p></div></div>' +
      '<h4>Paid for</h4><table class="so-table">' + rows +
      '<tr><td>Items</td><td></td><td>' + money(o.subtotal) + '</td></tr><tr><td>Postage</td><td></td><td>' + (o.shipping ? money(o.shipping) : 'Free') + '</td></tr>' +
      '<tr class="so-sum"><td>Total paid</td><td></td><td>' + money(o.total) + '</td></tr></table>' +
      '<p class="so-meta">Ordered ' + esc(when(o.at)) + (o.sentAt ? '. Posted ' + esc(when(o.sentAt)) + (o.postedEmailed ? ', buyer emailed' : '') : '') +
      '. From ' + esc(utm.utm_source || utm.source || 'the shop') + (utm.utm_campaign ? ' (' + esc(utm.utm_campaign) + ')' : '') + '. Stripe session ' + esc(o.id) + '.</p></div>';
  }
  function card(o) {
    var a = o.address || {};
    var addr = [o.name, a.line1, a.line2, a.city, a.postal_code, a.country].filter(Boolean).map(esc).join(', ');
    return '<article class="so-order' + (o.sent ? ' is-sent' : '') + '" data-id="' + esc(o.id) + '">' +
      '<header><b>' + esc(o.ref) + '</b><span>' + esc(when(o.at)) + '</span>' +
      (o.sent ? '<em class="so-pill is-done">Completed, posted' + (o.sentAt ? ' ' + esc(when(o.sentAt)) : '') + '</em>' : '<em class="so-pill">To post</em>') +
      (isTest(o) ? '<em class="so-pill is-test">Test</em>' : '') +
      '<span class="so-total">' + money(o.total) + '</span></header>' +
      '<ul>' + o.lines.map(function (l) { return '<li>' + esc(l.qty) + ' \u00d7 ' + esc(l.title) + '</li>'; }).join('') + '</ul>' +
      '<p class="so-addr">' + addr + '</p><p class="so-addr">' + esc(o.email) + '</p>' +
      (openIds[o.id] ? details(o) : '') +
      '<div class="so-actions">' +
      '<button type="button" class="so-btn" data-details aria-expanded="' + (openIds[o.id] ? 'true' : 'false') + '">' + (openIds[o.id] ? 'Hide details' : 'Details') + '</button>' +
      (o.archived ? '' : '<button type="button" class="tk-switch" role="switch" aria-checked="' + (o.sent ? 'true' : 'false') + '" data-sent><span class="tk-track"></span><span>Posted</span></button>') +
      (o.archived ? '<button type="button" class="so-btn" data-archive="0">Restore</button>' : '<button type="button" class="so-btn" data-archive="1">Archive</button>') +
      '<button type="button" class="so-btn so-danger" data-delete>Delete</button>' +
      '</div></article>';
  }
  function draw() {
    var live = orders.filter(function (o) { return !o.archived; }), filed = orders.filter(function (o) { return o.archived; });
    var waiting = live.filter(function (o) { return !o.sent; }).length, tests = orders.filter(isTest).length;
    countEl.textContent = orders.length ? '(' + waiting + ' to post of ' + live.length + ')' : '';
    if (!orders.length) { listEl.innerHTML = '<p class="iv-note">No orders yet.</p>'; return; }
    // Archived ones go in a fold at the end.
    // The order is worked out when the list loads, so switching Posted on does not move a card while you are on it.
    var rank = function (o) { var i = loadOrder.indexOf(o.id); return i < 0 ? -1 : i; };
    var shown = live.slice().sort(function (a, b) { return rank(a) - rank(b); });
    listEl.innerHTML = (tests ? '<p class="so-tools"><button type="button" class="so-btn so-danger" data-delete-tests>Delete all ' + tests + ' test order' + (tests === 1 ? '' : 's') + '</button></p>' : '') +
      (shown.length ? shown.map(card).join('') : '<p class="iv-note">Nothing waiting. Completed orders can be archived to keep this list short.</p>') +
      (filed.length ? '<details class="so-filed"><summary>Archived (' + filed.length + ')</summary>' + filed.map(card).join('') + '</details>' : '');
  }
  function load() {
    if (!key()) return Promise.resolve();
    return call('GET').then(function (d) {
      if (!d.ok || !d.success) { noteEl.textContent = d.message || 'Could not load the orders.'; return; }
      noteEl.textContent = '';
      orders = d.orders || [];
      // Still to post first, then completed, each newest first: fixed here, on load, not on every change.
      loadOrder = orders.filter(function (o) { return !o.archived && !o.sent; }).concat(orders.filter(function (o) { return !o.archived && o.sent; })).map(function (o) { return o.id; });
      draw();
    });
  }
  function saved(msg) { noteEl.textContent = msg || ''; draw(); document.dispatchEvent(new CustomEvent('mt3uk-bell-refresh')); }
  function fail(d) { noteEl.textContent = (d && d.message) || 'Could not save that.'; }
  listEl.addEventListener('click', function (e) {
    var t = e.target;
    if (t.closest('[data-delete-tests]')) {
      var n = orders.filter(isTest).length;
      if (!window.confirm('Delete all ' + n + ' test orders for good? Real orders are not touched.')) return;
      call('POST', { deleteTests: true }).then(function (d) {
        if (!d.ok || !d.success) return fail(d);
        orders = orders.filter(function (o) { return !isTest(o); });
        saved('Deleted ' + d.deleted + ' test order' + (d.deleted === 1 ? '' : 's') + '.');
      });
      return;
    }
    var box = t.closest('[data-id]');
    if (!box) return;
    var id = box.getAttribute('data-id');
    if (t.closest('[data-delete]')) {
      var o = orders.filter(function (x) { return x.id === id; })[0];
      if (!window.confirm('Delete order ' + (o ? o.ref : '') + ' for good? This cannot be undone.')) return;
      call('POST', { id: id, delete: true }).then(function (d) {
        if (!d.ok || !d.success) return fail(d);
        orders = orders.filter(function (x) { return x.id !== id; });
        saved('Order deleted.');
      });
      return;
    }
    if (t.closest('[data-details]')) {
      if (openIds[id]) delete openIds[id]; else openIds[id] = true;
      draw();
      return;
    }
    var arch = t.closest('[data-archive]');
    if (arch) {
      var on = arch.getAttribute('data-archive') === '1';
      call('POST', { id: id, archived: on }).then(function (d) {
        if (!d.ok || !d.success) return fail(d);
        orders.forEach(function (x) { if (x.id === id) x.archived = on; });
        saved(on ? 'Order archived.' : 'Order restored.');
      });
      return;
    }
    var b = t.closest('[data-sent]');
    if (!b) return;
    var sentOn = b.getAttribute('aria-checked') !== 'true';
    call('POST', { id: id, sent: sentOn }).then(function (d) {
      if (!d.ok || !d.success) return fail(d);
      orders.forEach(function (x) { if (x.id === id) { x.sent = sentOn; x.sentAt = d.order && d.order.sentAt || ''; } });
      saved(sentOn && d.emailed ? 'Marked as posted. The buyer has been emailed.' : '');
    });
  });
  document.addEventListener('mt3uk-admin-refresh', load);
  document.addEventListener('mt3uk-admin-changed', load);
  load();
})();
