// Run by tests/test_shop_checkout.py: the Shop checkout through the real worker, with a fake catalogue (the Shopify feed)
// and a fake Stripe, and a fake KV store. WORKER_MODULE is a copy of the worker that node can load.
const mod = await import(process.env.WORKER_MODULE);
const worker = mod.default;
const kv = new Map();
const uploaded = [];
const CATALOGUE = {
  products: [
    { handle: 'black-mt3uk-tee-red-underline-super-soft', title: 'Black MT3UK TEE - Red underline', images: ['images/shop/tee-1.png'], variants: [{ id: 1001, title: 'M', price: '24.99', available: true }] },
    { handle: 'mt3uk-fire-red-hoodie-yellow-line', title: 'MT3UK Fire Red Hoodie', variants: [{ id: 2001, title: 'M', price: '29.99', available: true }] },
    { handle: 'mt3uk-official-stickers-white-red-line-3-pack', title: 'MT3UK Stickers', variants: [{ id: 3001, title: 'Default Title', price: '8.50', available: false }] }
  ]
};
let stripeReply = { url: 'https://checkout.stripe.test/c/pay/abc' };
let stripeStatus = 200;
const sent = [];
globalThis.fetch = async (url, init) => {
  if (String(url).includes('shop-catalogue.json')) return new Response(JSON.stringify(CATALOGUE), { status: 200 });
  if (String(url).includes('api.stripe.com')) {
    sent.push(new URLSearchParams(init.body));
    if (String(url).includes('/coupons')) return new Response(JSON.stringify({ id: 'coupon_test' }), { status: 200 });
    return new Response(JSON.stringify(stripeReply), { status: stripeStatus });
  }
  return new Response('{}', { status: 200 });
};
const env = {
  ADMIN_KEY: 'secret',
  STRIPE_SECRET_KEY: 'sk_test_fake',
  VOTES: { get: async k => kv.has(k) ? kv.get(k) : null, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); } },
  SEND_EMAIL: { send: async () => {} },
  GALLERY_BUCKET: { put: async (k, v) => { uploaded.push(k); } }
};
const ctx = { waitUntil() {}, passThroughOnException() {} };
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const checkout = async (body, e = env) => {
  const r = await worker.fetch(new Request('https://worker.test/shop/checkout', { method: 'POST', body: JSON.stringify(body) }), e, ctx);
  return { status: r.status, body: await r.json() };
};
const lastStripe = () => sent[sent.length - 1];

let r = await checkout({ country: 'GB', items: [] });
ok(r.status === 400, 'an empty basket is refused');
r = await checkout({ country: 'US', items: [{ variantId: 1001, qty: 1 }] });
ok(r.status === 400, 'a country we do not ship to is refused');
r = await checkout({ country: 'GB', items: [{ variantId: 3001, qty: 1 }] });
ok(r.status === 400 && /sold out/.test(r.body.message), 'a sold-out item is refused');
r = await checkout({ country: 'GB', items: [{ variantId: 9999, qty: 1 }] });
ok(r.status === 400, 'an unknown item is refused');

r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 2 }] });
ok(r.status === 200 && r.body.url === stripeReply.url, 'a UK basket returns the Stripe checkout address');
ok(r.body.summary.subtotal === 4998 && r.body.summary.shipping.amount === 499 && r.body.summary.total === 5497, 'UK: £49.98 plus £4.99 standard shipping');
let s = lastStripe();
ok(s.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]') === '499', 'the shipping option sent to Stripe is £4.99');
ok(s.get('shipping_address_collection[allowed_countries][0]') === 'GB', 'the address is collected for the UK only');
ok(s.get('line_items[0][price_data][unit_amount]') === '2499' && s.get('line_items[0][quantity]') === '2', 'the line goes to Stripe at the pence price and quantity');

r = await checkout({ country: 'GB', items: [{ variantId: 2001, qty: 4 }] });
ok(r.body.summary.shipping.amount === 0, 'UK orders of £78.98 or more ship free');

r = await checkout({ country: 'IE', items: [{ variantId: 1001, qty: 1 }] });
ok(r.body.summary.shipping.amount === 1200 && r.body.summary.weight === 0.75, 'Ireland: one tee (0.75 lb packed, with SellShirts packaging) is in the £12 band');
ok(lastStripe().get('shipping_address_collection[allowed_countries][0]') === 'IE', 'the address is collected for Ireland only');
ok(/Customs/.test(lastStripe().get('custom_text[shipping_address][message]') || ''), 'the Irish checkout says customs may be payable on delivery');

r = await checkout({ country: 'IE', items: [{ variantId: 1001, qty: 2 }] });
ok(r.body.summary.shipping.amount === 1700 && r.body.summary.weight === 1.5, 'Ireland: two tees (1.5 lb) move up to the £17 band');

r = await checkout({ country: 'IE', items: [{ variantId: 2001, qty: 1 }, { variantId: 1001, qty: 1 }] });
ok(r.body.summary.shipping.amount === 1700 && r.body.summary.weight === 2.25, 'Ireland: a hoodie (1.5 lb packed) and a tee is £17');
r = await checkout({ country: 'IE', items: [{ variantId: 2001, qty: 1 }] });
ok(r.body.summary.weight === 1.5 && r.body.summary.shipping.amount === 1700, 'Ireland: one hoodie is 1.5 lb packed, so £17');
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }], utm: { source: 'mt3uk_shop', medium: 'internal', campaign: 'brace_order' } });
s = lastStripe();
ok(/utm_campaign=brace_order/.test(s.get('success_url')) && /utm_source=mt3uk_shop/.test(s.get('success_url')) && /order=thanks/.test(s.get('success_url')), 'the UTM tags reach the thank-you address sent to Stripe');
ok(/utm_campaign=brace_order/.test(s.get('cancel_url')) && /#merch$/.test(s.get('cancel_url')), 'the UTM tags reach the back-to-shop address too');
ok(s.get('metadata[utm_campaign]') === 'brace_order' && s.get('metadata[utm_medium]') === 'internal', 'the UTM tags are kept on the Stripe session as metadata');
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }], utm: { source: 'x', medium: 'y', campaign: 'bad value; drop' } });
ok(lastStripe().get('metadata[utm_campaign]') === 'live_merch', 'a campaign with spaces or symbols is replaced with the default, not sent on');

await worker.fetch(new Request('https://worker.test/shop/discounts/admin?key=secret', { method: 'POST', body: JSON.stringify({ byHandle: { 'black-mt3uk-tee-red-underline-super-soft': 20 } }) }), env, ctx);
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }] });
ok(r.body.summary.lines[0].unit === 1999 && r.body.summary.lines[0].percent === 20, 'a discount set on the Shop panel is taken off the price in the basket (£24.99 less 20% is £19.99)');
s = lastStripe();
ok(s.get('line_items[0][price_data][unit_amount]') === '2499' && s.get('discounts[0][coupon]') === 'coupon_test', 'Stripe gets the item at its full £24.99 with a discount, so the page shows the saving');
const coupon = sent.filter(p => p.get('amount_off') !== null).pop();
ok(coupon && coupon.get('amount_off') === '500' && coupon.get('currency') === 'gbp' && coupon.get('duration') === 'once', 'the saving is one £5.00 once-only coupon');
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }] });
s = lastStripe();
ok(s.get('discounts[0][coupon]') === 'coupon_test' && s.get('line_items[0][price_data][unit_amount]') === '2499', 'the same basket is sent again with its coupon');

// The homepage offer's percentage is charged for an item in a live offer with no discount of its own, and not outside its dates.
await worker.fetch(new Request('https://worker.test/shop/discounts/admin?key=secret', { method: 'POST', body: JSON.stringify({ byHandle: {} }) }), env, ctx);
const offerOn = (start, end) => kv.set('shop-home', JSON.stringify({ offer: { on: true, heading: 'Autumn', percent: 40, code: 'MT3UKMC40', start, end, items: [{ id: 'black-mt3uk-tee-red-underline-super-soft', name: 'MT3UK Tee' }] } }));
offerOn('2000-01-01', '2999-12-31');
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }] });
ok(r.body.summary.lines[0].unit === 1499 && r.body.summary.lines[0].percent === 40, 'a live homepage offer takes its percentage off an item in it (£24.99 less 40% is £14.99)');
s = lastStripe();
ok(s.get('line_items[0][price_data][unit_amount]') === '2499' && sent.filter(p => p.get('amount_off') !== null).pop().get('amount_off') === '1000', 'the offer saving (£10.00) is the coupon, the item is at £24.99');
offerOn('2000-01-01', '2000-01-02');
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }] });
ok(r.body.summary.lines[0].unit === 2499 && r.body.summary.lines[0].percent === 0, 'an offer that has ended is not charged');
kv.delete('shop-home');

stripeStatus = 500; stripeReply = { error: 'boom' };
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }] });
ok(r.status === 502, 'a Stripe failure is reported, not sent on');
stripeStatus = 200; stripeReply = { url: 'https://checkout.stripe.test/c/pay/abc' };

r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }] }, { ...env, STRIPE_SECRET_KEY: '' });
ok(r.status === 503, 'without the Stripe secret the shop says payments are not set up, and sends nothing');

// ---- The Stripe webhook turns a paid session into an order ----
import { createHmac } from 'node:crypto';
stripeReply = { url: 'https://checkout.stripe.test/c/pay/abc', id: 'cs_test_ABCDEFGH12345678' };
const mails = [];
const wenv = { ...env, STRIPE_WEBHOOK_SECRET: 'whsec_test', SEND_EMAIL: { send: async m => { mails.push(m); } } };
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 2 }] }, wenv);
ok(r.status === 200 && kv.has('shop-pending:cs_test_ABCDEFGH12345678'), 'the basket is kept for the webhook against the Stripe session');
const event = { type: 'checkout.session.completed', data: { object: { id: 'cs_test_ABCDEFGH12345678', payment_status: 'paid', amount_total: 5497, amount_subtotal: 4998, customer_details: { name: 'Sam Driver', email: 'sam@example.com' }, shipping_details: { name: 'Sam Driver', address: { line1: '1 High St', city: 'Leeds', postal_code: 'LS1 1AA', country: 'GB' } } } } };
const hook = async (payload, secret = 'whsec_test', t = Math.floor(Date.now() / 1000)) => {
  const sig = createHmac('sha256', secret).update(t + '.' + payload).digest('hex');
  const res = await worker.fetch(new Request('https://worker.test/shop/stripe-webhook', { method: 'POST', body: payload, headers: { 'Stripe-Signature': 't=' + t + ',v1=' + sig } }), wenv, ctx);
  return { status: res.status, body: await res.json() };
};
let w = await hook(JSON.stringify(event), 'wrong_secret');
ok(w.status === 400 && !kv.has('shop-orders'), 'a webhook with the wrong signature is refused and makes no order');
w = await hook(JSON.stringify(event), 'whsec_test', Math.floor(Date.now() / 1000) - 3600);
ok(w.status === 400, 'an old signed webhook is refused');
w = await hook(JSON.stringify(event));
const orders1 = JSON.parse(kv.get('shop-orders') || '[]');
ok(w.status === 200 && orders1.length === 1 && orders1[0].ref === 'MT3-12345678', 'a paid session becomes an order');
ok(orders1[0].lines[0].qty === 2 && orders1[0].lines[0].variantId === '1001' && orders1[0].email === 'sam@example.com' && orders1[0].address.city === 'Leeds', 'the order keeps the items, the buyer and the address');
ok(mails.length === 2, 'MT3UK and the buyer are both emailed');
w = await hook(JSON.stringify(event));
ok(w.body.duplicate && JSON.parse(kv.get('shop-orders')).length === 1 && mails.length === 2, 'Stripe sending the same order again makes no second order or email');
w = await hook(JSON.stringify({ ...event, data: { object: { ...event.data.object, id: 'cs_unpaid', payment_status: 'unpaid' } } }));
ok(w.body.ignored && JSON.parse(kv.get('shop-orders')).length === 1, 'an unpaid session is ignored');
let list = await worker.fetch(new Request('https://worker.test/shop/orders/admin?key=secret'), wenv, ctx);
ok(list.status === 200 && (await list.json()).orders.length === 1, 'the admin can list the orders');
list = await worker.fetch(new Request('https://worker.test/shop/orders/admin'), wenv, ctx);
ok(list.status === 401, 'the order list needs the admin key');
list = await worker.fetch(new Request('https://worker.test/shop/orders/admin?key=secret', { method: 'POST', body: JSON.stringify({ id: 'cs_test_ABCDEFGH12345678', sent: true }) }), wenv, ctx);
ok((await list.json()).order.sent === true, 'an order can be marked as passed on for posting');

// ---- Marking an order posted emails the buyer, once ----
const ev2 = { type: 'checkout.session.completed', data: { object: { ...event.data.object, id: 'cs_test_SECOND0000000002' } } };
await hook(JSON.stringify(ev2));
mails.length = 0;
let post = async (sent) => { const res = await worker.fetch(new Request('https://worker.test/shop/orders/admin?key=secret', { method: 'POST', body: JSON.stringify({ id: 'cs_test_SECOND0000000002', sent }) }), wenv, ctx); return res.json(); };
let pr = await post(false);
ok(!pr.emailed && mails.length === 0, 'marking an order not posted emails nobody');
pr = await post(true);
ok(pr.emailed && mails.length === 1 && pr.order.sentAt, 'marking an order posted emails the buyer and stamps when');
await post(false);
pr = await post(true);
ok(!pr.emailed && mails.length === 1, 'switching it off and on again does not email the buyer twice');

// ---- Archive, delete and clearing the test orders ----
const adm = async (body) => (await worker.fetch(new Request('https://worker.test/shop/orders/admin?key=secret', { method: 'POST', body: JSON.stringify(body) }), wenv, ctx)).json();
await hook(JSON.stringify({ type: 'checkout.session.completed', data: { object: { ...event.data.object, id: 'cs_live_REALORDER0000003' } } }));
let a = await adm({ id: 'cs_live_REALORDER0000003', archived: true });
ok(a.order.archived === true, 'an order can be archived');
a = await adm({ id: 'cs_live_REALORDER0000003', archived: false });
ok(a.order.archived === false, 'an archived order can be restored');
a = await adm({ deleteTests: true });
const left = JSON.parse(kv.get('shop-orders'));
ok(a.deleted >= 2 && left.length === 1 && left[0].id === 'cs_live_REALORDER0000003', 'deleting the test orders removes only the cs_test_ ones');
a = await adm({ id: 'cs_live_REALORDER0000003', delete: true });
ok(a.deleted === 1 && JSON.parse(kv.get('shop-orders')).length === 0, 'an order can be deleted for good');
a = await worker.fetch(new Request('https://worker.test/shop/orders/admin', { method: 'POST', body: JSON.stringify({ deleteTests: true }) }), wenv, ctx);
ok(a.status === 401, 'deleting needs the admin key');

// Stock: the admin switches a size sold out, checkout then refuses it, and switching it back sells it again.
const stockCall = (method, body, key = 'secret') => worker.fetch(new Request('https://worker.test/shop/stock/admin?key=' + key, { method, body: body ? JSON.stringify(body) : undefined }), env, ctx).then(async x => ({ status: x.status, body: await x.json() }));
let st = await stockCall('GET', null, 'wrong');
ok(st.status === 401, 'stock admin needs the admin key');
st = await stockCall('POST', { variantId: 1001, available: false });
ok(st.body.products[0].variants[0].available === false, 'a size can be switched sold out');
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }] });
ok(r.status === 400 && /sold out/.test(r.body.message || ''), 'a sold out size cannot be bought');
st = await stockCall('POST', { handle: 'black-mt3uk-tee-red-underline-super-soft', available: true });
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }] });
ok(r.status === 200, 'switching the product back on sells it again');

// Stickers alone go as a letter: UK £2.50, Ireland £5. With clothing in the basket the usual rates apply.
CATALOGUE.products[2].variants[0].available = true;
r = await worker.fetch(new Request('https://worker.test/shop/quote', { method: 'POST', body: JSON.stringify({ country: 'GB', items: [{ variantId: 3001, qty: 1 }] }) }), env, ctx).then(async x => x.json());
ok(r.summary && r.summary.shipping.amount === 250, 'stickers alone ship UK for £2.50');
r = await worker.fetch(new Request('https://worker.test/shop/quote', { method: 'POST', body: JSON.stringify({ country: 'IE', items: [{ variantId: 3001, qty: 2 }] }) }), env, ctx).then(async x => x.json());
ok(r.summary && r.summary.shipping.amount === 500, 'stickers alone ship to Ireland for £5');
r = await worker.fetch(new Request('https://worker.test/shop/quote', { method: 'POST', body: JSON.stringify({ country: 'GB', items: [{ variantId: 3001, qty: 1 }, { variantId: 1001, qty: 1 }] }) }), env, ctx).then(async x => x.json());
ok(r.summary && r.summary.shipping.amount === 499, 'stickers with a tee keep the usual £4.99');

// The product feed the Shop page reads carries each photo as a full address on the site.
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const feed = await worker.fetch(new Request('https://worker.test/shop-products'), env, ctx).then(async x => x.json());
ok(feed.products[0].images[0] === 'https://mt3uk.com/images/shop/tee-1.png', 'the product feed gives each photo as a full address');

// Product editor: price, name and photo changes are kept, bad ones refused, and the checkout and the feed use them.
const cat = (method, body, path = '/shop/catalogue/admin', key = 'secret') => worker.fetch(new Request('https://worker.test' + path + (path.includes('?') ? '&' : '?') + 'key=' + key, { method, body: body === undefined ? undefined : (body instanceof Uint8Array ? body : JSON.stringify(body)) }), env, ctx).then(async x => ({ status: x.status, body: await x.json() }));
let c = await cat('GET', undefined, '/shop/catalogue/admin', 'wrong');
ok(c.status === 401, 'the product editor needs the admin key');
c = await cat('POST', { handle: 'black-mt3uk-tee-red-underline-super-soft', title: 'Black MT3UK Tee', prices: { 1001: '26.50' }, images: ['https://mt3uk.com/images/shop/tee-1.png', 'https://pub-818c4c87bd6e40b7afe697d8b72fe4e3.r2.dev/shop/tee/x.jpg'] });
ok(c.status === 200 && c.body.products[0].variants[0].price === '26.50' && c.body.products[0].title === 'Black MT3UK Tee', 'a price, name and photos can be changed');
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 1 }] });
ok(r.status === 200 && lastStripe().get('line_items[0][price_data][unit_amount]') === '2650', 'checkout charges the edited price');
c = await cat('POST', { handle: 'black-mt3uk-tee-red-underline-super-soft', images: ['https://evil.example/x.png'] });
ok(c.status === 400, 'a photo from anywhere else is refused');
c = await cat('POST', { handle: 'black-mt3uk-tee-red-underline-super-soft', prices: { 1001: '0' } });
ok(c.status === 400, 'a nonsense price is refused');
c = await cat('POST', { handle: 'nope', title: 'xxxx' });
ok(c.status === 404, 'an unknown product is refused');
const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 1, 2, 3, 4]);
c = await cat('POST', png, '/shop/catalogue/admin/image?handle=black-mt3uk-tee-red-underline-super-soft');
ok(c.status === 200 && /\/shop\/black-mt3uk-tee-red-underline-super-soft\/.+\.png$/.test(c.body.url) && uploaded.length === 1, 'a photo upload goes to the shop folder and gives its address');
c = await cat('POST', new Uint8Array([1, 2, 3, 4]), '/shop/catalogue/admin/image?handle=black-mt3uk-tee-red-underline-super-soft');
ok(c.status === 400, 'a file that is not an image is refused');

// Sold counts: a real order adds its quantities, a test order never does, and the public figure carries them.
ok(!JSON.parse(kv.get('shop-sold') || '{}')['black-mt3uk-tee-red-underline-super-soft'], 'test orders are not counted as sold');
stripeReply = { url: 'https://checkout.stripe.test/c/pay/abc', id: 'cs_live_SOLDCOUNT00000004' };
r = await checkout({ country: 'GB', items: [{ variantId: 1001, qty: 3 }] }, wenv);
const liveEvent = { type: 'checkout.session.completed', data: { object: { ...event.data.object, id: 'cs_live_SOLDCOUNT00000004' } } };
w = await hook(JSON.stringify(liveEvent));
ok(JSON.parse(kv.get('shop-sold'))['black-mt3uk-tee-red-underline-super-soft'] === 3, 'a real order adds its quantity to the sold count');
await hook(JSON.stringify(liveEvent));
ok(JSON.parse(kv.get('shop-sold'))['black-mt3uk-tee-red-underline-super-soft'] === 3, 'the same order sent again is not counted twice');
const sales = await worker.fetch(new Request('https://worker.test/shop/sales'), wenv, ctx).then(x => x.json());
ok(sales.real['black-mt3uk-tee-red-underline-super-soft'] === 3, 'the public sales answer carries the real count');
