import { EmailMessage } from 'cloudflare:email';

const OWNER = 'modtesla3uk-cmd';
const REPO = 'mt3uk';
const BASE_BRANCH = 'main';
const FEATURED_PATH = 'data/featured.json';
const REVIEWS_PATH = 'data/reviews.json';
const EVENTS_PATH = 'events-data/events-manifest.json';
const INTERVIEWS_PATH = 'data/interviews.json';
const EVENT_PAGES_PATH = 'data/event-pages.json';
const GALLERY_PUBLIC_BASE_URL = 'https://pub-818c4c87bd6e40b7afe697d8b72fe4e3.r2.dev';
const MAX_GALLERY_PHOTOS = 3;
const GALLERY_SUBMIT_COOLDOWN_SECONDS = 60 * 60 * 24;
// Votes run for a week (Build of the Week), so they are kept a little longer.
const VOTE_TTL_SECONDS = 60 * 60 * 24 * 10;
const REVIEW_PRODUCTS = ['tee', 'tee-yellow', 'stickers', 'brace', 'pads-street', 'pads-carbotech'];
const REVIEW_PHOTOS_PATH = 'images/reviews';
const MAX_REVIEW_PHOTOS = 3;
const MAX_REVIEW_PHOTO_BYTES = 5 * 1024 * 1024;
const SHOP_PRODUCTS_CACHE_SECONDS = 60 * 2;
// A real address on a domain that receives mail (Cloudflare Email Routing
// forwards hello@mt3uk.com to the MT3UK Gmail), so replies arrive and
// Outlook doesn't see a no-reply sender on a domain with no inbox.
const MY_BUILDS_FROM_EMAIL = 'hello@mt3uk.com';
const MY_BUILDS_LINK_TTL_SECONDS = 15 * 60;
const BUILD_ASSIGNED_LINK_TTL_SECONDS = 7 * 24 * 60 * 60;
const MY_BUILDS_SITE_URL = 'https://mt3uk.com';
// The Laps pages (track.html, leaderboards.html) have their own address; links to them in emails use it.
const LAPS_SITE_URL = 'https://laps.mt3uk.com';
const SUBSCRIBERS_DIGEST_EMAIL = 'modtesla3uk@gmail.com';
const MAX_COMMENT_LENGTH = 500;
const MAX_COMMENTS_PER_FILE = 500;
const COMMENT_REPORT_HIDE_THRESHOLD = 3;
const PHOTO_REPORT_HIDE_THRESHOLD = 3;
const COMMENT_PROFANITY_WORDS = [
  'fuck', 'shit', 'bitch', 'cunt', 'bastard', 'asshole', 'dick', 'wanker',
  'twat', 'nigger', 'nigga', 'faggot', 'retard', 'whore', 'slut'
];
// Kill switch: flip to true once the duplicate-send issue is confirmed fixed.
const SUBSCRIBERS_DIGEST_ENABLED = true;

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Voter-Id, X-Session-Token, X-Admin-Viewer'
    }
  });
}

function arrayBufferToBase64(buffer) {
  var binary = '';
  var bytes = new Uint8Array(buffer);
  var chunkSize = 0x8000;
  for (var i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function parseImageDataUrl(dataUrl) {
  var match = /^data:(image\/(jpeg|png|webp));base64,([a-zA-Z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) return null;
  var ext = match[2] === 'jpeg' ? '.jpg' : '.' + match[2];
  return { mime: match[1], ext: ext, base64: match[3] };
}

function base64ByteLength(base64) {
  var padding = (base64.match(/=+$/) || [''])[0].length;
  return Math.floor(base64.length * 0.75) - padding;
}

function slugify(caption) {
  var slug = caption.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'photo';
}

function ukDateString(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(date);
}

function addDaysToDateString(dateStr, days) {
  var d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Build of the Week voting runs Monday to Sunday, UK time. Vote keys are
// named after the Monday the week starts on (e.g. votes:2026-09-28:<file>),
// and the winner is picked just after midnight on the next Monday.
function voteWeekString(date) {
  var todayStr = ukDateString(date);
  var weekday = new Date(todayStr + 'T00:00:00Z').getUTCDay(); // 0 = Sunday
  return addDaysToDateString(todayStr, -((weekday + 6) % 7));
}

// Mirrors the caption/name derivation in scripts/build_gallery_manifest.py,
// so entries built from a live R2 listing (see listGalleryEntriesFromR2)
// match what that script would eventually commit to manifest.json.
function captionFromFilenameStem(stem) {
  stem = stem.replace(/^\d+[-_]/, '');
  stem = stem.replace(/[-_]\d{8,}$/, '');
  var words = stem.split(/[-_]+/).filter(Boolean);
  var isRealCaption = words.some(function (w) { return !(/^\d{8,}$/.test(w)); });
  if (!isRealCaption) return '';
  // A blank caption makes the upload name the file "photo" (see slugify): not a caption.
  if (words.length === 1 && words[0].toLowerCase() === 'photo') return '';
  return words.map(function (w) { return w.toUpperCase(); }).join(' ');
}

function splitSubmitterName(stem) {
  var m = /--by-([a-z0-9-]+)$/.exec(stem);
  if (!m) return { stem: stem, name: null };
  var nameSlug = m[1].replace(/-\d+$/, '');
  var words = nameSlug.split(/[-_]+/).filter(Boolean);
  var name = words.map(function (w) { return w.toUpperCase(); }).join(' ');
  return { stem: stem.slice(0, m.index), name: name || null };
}

// Builds the same shape of entry as manifest.json, but straight from the R2
// bucket instead of the GitHub-committed manifest, so a photo uploaded (or
// edited) seconds ago is immediately eligible for voting/liking instead of
// waiting on the sync-manifests Action to run and be published.
async function listGalleryEntriesFromR2(env) {
  var objects = [];
  var cursor;
  do {
    var page = await env.GALLERY_BUCKET.list({ prefix: 'gallery/', cursor: cursor });
    objects = objects.concat(page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  var sidecarKeys = {};
  objects.forEach(function (o) { if (o.key.slice(-5) === '.json') sidecarKeys[o.key] = true; });

  var photoObjects = objects.filter(function (o) { return /\.(jpe?g|png|webp)$/i.test(o.key); });

  return Promise.all(photoObjects.map(async function (o) {
    var filename = o.key.slice('gallery/'.length);
    var stem = filename.replace(/\.[a-zA-Z0-9]+$/, '');
    var split = splitSubmitterName(stem);
    var caption = captionFromFilenameStem(split.stem);

    var mods = [];
    var votable = true;
    var gallery = true;
    var reel = true;
    var carId = null;
    var votableSince = null;
    var color = null;
    var sidecarEmail = null;
    var sidecarOwner = null;
    var sidecarName = null;
    var voteBlocked = false;
    var sidecarKey = o.key + '.json';
    if (sidecarKeys[sidecarKey]) {
      try {
        var sidecarObj = await env.GALLERY_BUCKET.get(sidecarKey);
        if (sidecarObj) {
          var sidecar = await sidecarObj.json();
          if (Array.isArray(sidecar.mods)) {
            mods = sidecar.mods.map(function (m) { return String(m).trim(); }).filter(Boolean).slice(0, 50);
          }
          if (typeof sidecar.votable === 'boolean') votable = sidecar.votable;
          if (typeof sidecar.gallery === 'boolean') gallery = sidecar.gallery;
          if (typeof sidecar.reel === 'boolean') reel = sidecar.reel;
          if (typeof sidecar.carId === 'string' && sidecar.carId) carId = sidecar.carId;
          if (typeof sidecar.votableSince === 'string' && sidecar.votableSince) votableSince = sidecar.votableSince;
          if (typeof sidecar.color === 'string' && sidecar.color) color = sidecar.color;
          if (typeof sidecar.email === 'string' && sidecar.email) sidecarEmail = sidecar.email;
          if (typeof sidecar.owner === 'string' && sidecar.owner) sidecarOwner = sidecar.owner;
          if (sidecar.voteBlocked === true) voteBlocked = true;
          // As the member wrote it: nicknames keep their own capitals.
          if (typeof sidecar.name === 'string' && sidecar.name.trim()) sidecarName = sidecar.name.trim();
        }
      } catch (e) {}
    }

    var entry = { file: filename, mods: mods, votable: votable, gallery: gallery, reel: reel, added: ukDateString(o.uploaded), uploadedAt: o.uploaded.getTime() };
    if (caption) entry.caption = caption;
    if (sidecarName || split.name) entry.name = sidecarName || split.name;
    if (carId) entry.carId = carId;
    if (color) entry.color = color;
    // Non-sensitive: lets the site show a "Claim this build" control on
    // legacy photos uploaded before My Garage accounts existed, without
    // exposing the actual owner email to public callers.
    if (!sidecarEmail && !sidecarOwner) entry.unclaimed = true;
    // Who the photo belongs to, as a one-way key rather than the email, so
    // the vote can allow one entry per member and stop members voting for
    // their own build.
    if (sidecarOwner) entry.owner = sidecarOwner;
    else if (sidecarEmail) entry.owner = await ownerKey(sidecarEmail);
    // votableSince lets a photo that's re-enabled for voting after being opted
    // out become eligible again immediately, instead of being stuck outside the
    // today/yesterday eligibility window keyed off its original upload date.
    if (votableSince) entry.votableSince = votableSince;
    // Taken out of voting from the Admin page; the owner can't re-enter it.
    if (voteBlocked) entry.voteBlocked = true;
    return entry;
  }));
}

var GALLERY_LIVE_CACHE_SECONDS = 15;

// Live R2 listing is heavier than the vote/like count reads, so it's cached
// at the edge for a short window (same Cache API pattern as getVoteCounts),
// trading a few seconds of freshness for far fewer R2 list/get calls.
async function getLiveGalleryEntries(env, ctx) {
  var cacheKey = new Request('https://mt3uk-cache.internal/gallery-live-entries');
  var cache = caches.default;
  var cached = await cache.match(cacheKey);
  if (cached) return cached.json();

  var entries = await listGalleryEntriesFromR2(env);

  var response = new Response(JSON.stringify(entries), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=' + GALLERY_LIVE_CACHE_SECONDS }
  });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return entries;
}

// The live photo list for the site, so a new upload shows in the reel and
// gallery within seconds, before the published manifest catches up. Only the
// fields the manifest has: never emails or owner keys. Same edge cache as
// the rest (GALLERY_LIVE_CACHE_SECONDS).
async function handleGalleryLive(request, env, ctx) {
  var entries = (await getLiveGalleryEntries(env, ctx)).slice()
    .sort(function (a, b) { return (b.uploadedAt || 0) - (a.uploadedAt || 0); });
  var groups = {};
  var photos = entries.map(function (e) {
    var p = { file: e.file, added: e.added };
    if (e.caption) p.caption = e.caption;
    if (e.name) p.name = e.name;
    if (e.mods && e.mods.length) p.mods = e.mods;
    if (e.votable === false) p.votable = false;
    if (e.gallery === false) p.gallery = false;
    if (e.reel === false) p.reel = false;
    if (e.color) p.color = e.color;
    if (e.unclaimed) p.unclaimed = true;
    // Same-day photos from one owner share a post in the reel, as in the
    // manifest (scripts/build_gallery_manifest.py).
    var key = (e.owner || e.file) + '|' + e.added;
    p.group = groups[key] || (groups[key] = e.file);
    return p;
  });
  return new Response(JSON.stringify({ success: true, photos: photos }), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=' + GALLERY_LIVE_CACHE_SECONDS,
      'Access-Control-Allow-Origin': '*'
    }
  });
}

function titleCaseWords(value) {
  return String(value || '').toLowerCase().replace(/(^|[\s-])([a-z])/g, function (m, sep, c) { return sep + c.toUpperCase(); });
}

async function ownerKey(email) {
  var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mt3uk-owner:' + String(email).toLowerCase()));
  return Array.prototype.map.call(new Uint8Array(digest).slice(0, 8), function (b) {
    return b.toString(16).padStart(2, '0');
  }).join('');
}

// A photo is open for a week's vote if it was added (or entered into the
// vote) this week or last week and voting is on for it.
function isOpenForVote(p, weekStr) {
  var refDate = p.votableSince || p.added;
  return !!refDate && refDate >= addDaysToDateString(weekStr, -7) && p.votable !== false && !p.voteBlocked;
}

// Every entry in a week's vote, one per member. My Garage switches voting
// off on a member's other photos when they enter one, so normally there is
// only one; if there are more, the one entered first stays in.
function voteEntries(manifest, weekStr) {
  var seen = {};
  return manifest.filter(function (p) { return isOpenForVote(p, weekStr); })
    .sort(function (a, b) {
      var ra = a.votableSince || a.added;
      var rb = b.votableSince || b.added;
      if (ra !== rb) return ra < rb ? -1 : 1;
      return (a.uploadedAt || 0) - (b.uploadedAt || 0);
    })
    .filter(function (p) {
      if (!p.owner) return true;
      if (seen[p.owner]) return false;
      seen[p.owner] = true;
      return true;
    });
}

// Builds shown for this week's vote, newest first. Every entry is shown:
// the homepage lays them out as a grid with Load more.
function votingCandidates(manifest, weekStr) {
  return voteEntries(manifest, weekStr).sort(function (a, b) {
    return (b.uploadedAt || 0) - (a.uploadedAt || 0);
  });
}

// A member's entry in this week's vote, if they have one.
function memberVoteEntry(manifest, weekStr, owner) {
  return voteEntries(manifest, weekStr).filter(function (p) { return p.owner === owner; })[0] || null;
}

function getVoterId(request) {
  var id = request.headers.get('X-Voter-Id');
  if (id && /^[a-zA-Z0-9-]{8,64}$/.test(id)) return id;
  return crypto.randomUUID();
}

function ipv6Prefix64(ip) {
  var halves = ip.split('::');
  var head = halves[0] ? halves[0].split(':') : [];
  var tail = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
  var missing = 8 - head.length - tail.length;
  var groups = head.concat(new Array(Math.max(missing, 0)).fill('0')).concat(tail);
  return groups.slice(0, 4).join(':') + '::/64';
}

function getClientIp(request) {
  var ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  // IPv6 addresses rotate their host portion (privacy extensions) while
  // keeping the same /64 network prefix, so dedup on the prefix instead of
  // the full address to treat one household/connection as one voter.
  if (ip.indexOf(':') !== -1) {
    return ipv6Prefix64(ip);
  }
  return ip;
}

// The shop's products live in data/shop-catalogue.json on the site (edited in the repo), with the admin's sold-out switches on top
// (KV 'shop-stock', { variantId: false } for a size that is sold out; read with get()). The shape is the one the old Shopify feed had, so the callers did not change.
var SHOP_STOCK_KEY = 'shop-stock';
var SHOP_CATALOGUE_KEY = 'shop-catalogue';
async function loadShopCatalogue(env) {
  // The admin's edits (prices, names, photos) are kept in KV as the whole list; until the first save the file is used.
  var data = env ? await getJsonKey(env, SHOP_CATALOGUE_KEY, null) : null;
  if (!data || !Array.isArray(data.products)) {
    var res = await fetch(MY_BUILDS_SITE_URL + '/data/shop-catalogue.json', { cf: { cacheTtl: 120, cacheEverything: true } });
    if (!res.ok) throw new Error('Could not read the shop catalogue');
    data = await res.json();
  }
  var stock = env ? await getJsonKey(env, SHOP_STOCK_KEY, {}) : {};
  return (data.products || []).map(function (p) {
    return {
      handle: p.handle, title: p.title, images: (p.images || []).map(function (i) { return /^https?:/.test(i) ? i : MY_BUILDS_SITE_URL + '/' + i; }),
      variants: (p.variants || []).map(function (v) { return { id: v.id, title: v.title, price: v.price, available: v.available !== false && stock[String(v.id)] !== false }; })
    };
  });
}
async function handleShopProducts(request, ctx, env) {
  var cacheKey = new Request('https://mt3uk-shop-products.internal/cache', request);
  var cache = caches.default;
  var cached = await cache.match(cacheKey);
  if (cached) return cached;

  var data;
  try { data = { products: await loadShopCatalogue(env) }; } catch (e) { return json({ success: false, message: 'Could not read the shop' }, 502); }
  var products = (data.products || []).map(function (p) {
    var images = (p.images || []).map(function (img) { return typeof img === 'string' ? img : img.src; });
    var variants = (p.variants || []).map(function (v) {
      return {
        id: v.id,
        title: v.title,
        price: v.price,
        available: v.available
      };
    });
    var prices = variants.map(function (v) { return parseFloat(v.price); }).filter(function (n) { return !isNaN(n); });
    return {
      handle: p.handle,
      title: p.title,
      images: images,
      minPrice: prices.length ? Math.min.apply(null, prices) : null,
      maxPrice: prices.length ? Math.max.apply(null, prices) : null,
      available: variants.some(function (v) { return v.available; }),
      variants: variants,
      url: MY_BUILDS_SITE_URL + '/shop.html'
    };
  });

  var response = json({ success: true, products: products });
  response.headers.set('Cache-Control', 'public, max-age=' + SHOP_PRODUCTS_CACHE_SECONDS);
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}

// ---------- Events admin ----------
// events-admin.html edits events-data/events-manifest.json in the repo, the
// same file the homepage reads and the Add or Update Event workflow writes.
// Ids are sequential and padded to 3 digits (001, 002, ...), never reused, to
// match scripts/event-utils.js.

function eventsGithubHeaders(env) {
  return {
    'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'mt3uk-gallery-worker',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}

async function readEventsManifest(env) {
  var res = await fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + EVENTS_PATH + '?ref=' + BASE_BRANCH,
    { headers: eventsGithubHeaders(env), cf: { cacheTtl: 0 } }
  );
  if (!res.ok) throw new Error('Could not read the events file (' + res.status + ')');
  var data = await res.json();
  var text = decodeURIComponent(escape(atob(data.content.replace(/\n/g, ''))));
  var manifest = JSON.parse(text);
  if (!Array.isArray(manifest.events)) manifest.events = [];
  return { manifest: manifest, sha: data.sha };
}

function formatEventId(n) {
  return String(n).padStart(3, '0');
}

// lastId remembers the highest id ever given out, so deleting the newest
// event does not free its number for reuse.
function highestEventId(manifest) {
  var max = manifest.lastId || 0;
  manifest.events.forEach(function (ev) {
    var n = parseInt(ev.id, 10);
    if (n > max) max = n;
  });
  return max;
}

function nextEventId(manifest) {
  manifest.lastId = highestEventId(manifest) + 1;
  return formatEventId(manifest.lastId);
}

// Reads the latest file, applies `change` to it and commits the result. If
// something else committed the file in between (a 409), it tries once more
// on the newer copy so that change is not lost.
async function updateEventsManifest(env, message, change) {
  for (var attempt = 0; attempt < 2; attempt++) {
    var current = await readEventsManifest(env);
    var manifest = current.manifest;
    var result = change(manifest);
    manifest.totalEvents = manifest.events.length;
    manifest.generated = new Date().toISOString();
    var content = btoa(unescape(encodeURIComponent(JSON.stringify(manifest, null, 2) + '\n')));
    var putRes = await fetch(
      'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + EVENTS_PATH,
      {
        method: 'PUT',
        headers: eventsGithubHeaders(env),
        body: JSON.stringify({ message: message(result), content: content, sha: current.sha, branch: BASE_BRANCH })
      }
    );
    if (putRes.ok) return { manifest: manifest, result: result };
    if (putRes.status !== 409 && putRes.status !== 422) {
      throw new Error('Could not save the events file (' + putRes.status + ')');
    }
  }
  throw new Error('The events file was changed by something else at the same time, please try again');
}

function eventsAdminAuthorised(request, env) {
  var key = new URL(request.url).searchParams.get('key');
  return !!env.ADMIN_KEY && key === env.ADMIN_KEY;
}

function eventSlug(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// Checks the form fields and turns them into the stored event shape, or
// returns { error } explaining what is wrong.
function buildEventFromInput(input) {
  var str = function (v) { return typeof v === 'string' ? v.trim() : ''; };
  var name = str(input.name);
  var startDate = str(input.startDate);
  var startTime = str(input.startTime);
  var endDate = str(input.endDate) || startDate;
  var endTime = str(input.endTime) || startTime;
  var location = str(input.location);
  var facebookUrl = str(input.facebookUrl);
  var dateRe = /^\d{4}-\d{2}-\d{2}$/;
  var timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;

  if (!name) return { error: 'Event name is required' };
  if (!dateRe.test(startDate)) return { error: 'Start date is required' };
  if (!timeRe.test(startTime)) return { error: 'Start time is required' };
  if (!dateRe.test(endDate) || !timeRe.test(endTime)) return { error: 'End date or time is not valid' };
  if (endDate + endTime < startDate + startTime) return { error: 'The end is before the start, check the end date and time' };
  if (!location) return { error: 'Location is required' };
  if (!/^https?:\/\/\S+\.\S+/.test(facebookUrl)) return { error: 'Event link must be a full web address starting with https://' };

  var count = function (v) {
    var n = parseInt(v, 10);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  };

  return {
    event: {
      name: name,
      description: str(input.description),
      startTime: startDate + 'T' + startTime + ':00+0000',
      endTime: endDate + 'T' + endTime + ':00+0000',
      location: { name: location },
      facebookUrl: facebookUrl,
      attendingCount: count(input.attendingCount),
      interestedCount: count(input.interestedCount)
    }
  };
}

async function handleEventsAdminList(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  try {
    var current = await readEventsManifest(env);
    return json({ success: true, events: current.manifest.events });
  } catch (err) {
    return json({ success: false, message: err.message }, 500);
  }
}

async function handleEventsAdminSave(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var built = buildEventFromInput(body || {});
  if (built.error) return json({ success: false, message: built.error }, 400);
  var id = typeof body.id === 'string' ? body.id.trim() : '';

  try {
    var saved = await updateEventsManifest(env,
      function (r) { return (id ? 'Edit event ' : 'Add event ') + r.id + ': ' + built.event.name + ' (events admin)'; },
      function (manifest) {
        var idx = -1;
        if (id) {
          idx = manifest.events.findIndex(function (ev) { return ev.id === id; });
          if (idx < 0) throw new Error('Event ' + id + ' no longer exists, reload the page');
        }
        // Two events with the same name and start date would confuse the
        // Add or Update Event workflow, which matches on those.
        var slug = eventSlug(built.event.name);
        var day = built.event.startTime.slice(0, 10);
        var clash = manifest.events.find(function (ev, i) {
          return i !== idx && eventSlug(ev.name) === slug && ev.startTime.slice(0, 10) === day;
        });
        if (clash) throw new Error('Event ' + clash.id + ' already has that name and start date');

        var record = Object.assign({ id: id || nextEventId(manifest) }, built.event);
        if (idx >= 0) manifest.events[idx] = record;
        else manifest.events.push(record);
        return record;
      });
    return json({ success: true, event: saved.result, events: saved.manifest.events });
  } catch (err) {
    return json({ success: false, message: err.message }, 400);
  }
}

async function handleEventsAdminDelete(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var id = (new URL(request.url).searchParams.get('id') || '').trim();
  if (!id) return json({ success: false, message: 'Missing event id' }, 400);

  try {
    var saved = await updateEventsManifest(env,
      function (r) { return 'Delete event ' + r.id + ': ' + r.name + ' (events admin)'; },
      function (manifest) {
        var idx = manifest.events.findIndex(function (ev) { return ev.id === id; });
        if (idx < 0) throw new Error('Event ' + id + ' no longer exists, reload the page');
        manifest.lastId = highestEventId(manifest);
        return manifest.events.splice(idx, 1)[0];
      });
    return json({ success: true, events: saved.manifest.events });
  } catch (err) {
    return json({ success: false, message: err.message }, 400);
  }
}

// ---------- Interviews admin ----------
// admin.html edits each Owner Interview's publish date, name, title and excerpt in
// data/interviews.json, the file the homepage, blog.html and the interview
// comment threads read. Each save is one commit to main, which redeploys the
// site. Every change carries the value the admin saw ("from"), so a save is
// refused if the file changed in the meantime rather than overwriting it.

var INTERVIEW_TEXT_LIMITS = { name: 60, title: 200, excerpt: 400 };

async function readInterviewsFile(env) {
  var res = await fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + INTERVIEWS_PATH + '?ref=' + BASE_BRANCH,
    { headers: eventsGithubHeaders(env), cf: { cacheTtl: 0 } }
  );
  if (!res.ok) throw new Error('Could not read the interviews file (' + res.status + ')');
  var data = await res.json();
  var text = decodeURIComponent(escape(atob(data.content.replace(/\n/g, ''))));
  var file = JSON.parse(text);
  if (!Array.isArray(file.interviews)) file.interviews = [];
  return { file: file, sha: data.sha };
}

function isValidIsoDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  var d = new Date(value + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === value;
}

// Applies the changes to the file and returns one line per changed field,
// or throws with a message the admin page can show.
function applyInterviewChanges(file, changes) {
  var lines = [];
  changes.forEach(function (change) {
    var iv = file.interviews.find(function (i) { return i.url === change.url; });
    if (!iv) throw new Error('No interview with the page ' + change.url + ', reload the page');
    var from = change.from || {};
    var to = change.to || {};
    Object.keys(to).forEach(function (field) {
      if (field !== 'publish' && !INTERVIEW_TEXT_LIMITS[field]) throw new Error('The ' + field + ' field cannot be edited here');
      var value = typeof to[field] === 'string' ? to[field].trim() : '';
      if (field === 'publish') {
        if (!isValidIsoDay(value)) throw new Error(iv.name + ': the publish date is not a valid date');
      } else {
        if (!value) throw new Error(iv.name + ': the ' + field + ' cannot be empty');
        if (value.length > INTERVIEW_TEXT_LIMITS[field]) throw new Error(iv.name + ': the ' + field + ' is too long');
      }
      if ((iv[field] || '') !== (from[field] || '')) {
        throw new Error(iv.name + ': the ' + (field === 'publish' ? 'publish date' : field) + ' was changed somewhere else since you loaded the page, reload and try again');
      }
      if (iv[field] === value) return;
      if (field === 'publish') lines.push(iv.name + ' publish ' + (iv.publish || 'none') + ' to ' + value);
      else if (field === 'name') lines.push(iv.name + ' renamed to ' + value);
      else lines.push(iv.name + ' ' + field + ' edited');
      iv[field] = value;
    });
  });
  if (!lines.length) throw new Error('Nothing has changed');
  file.interviews.sort(function (a, b) { return (a.publish || '9999') < (b.publish || '9999') ? -1 : (a.publish || '9999') > (b.publish || '9999') ? 1 : 0; });
  return lines;
}

async function handleInterviewsAdminList(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  try {
    var current = await readInterviewsFile(env);
    return json({ success: true, interviews: current.file.interviews });
  } catch (err) {
    return json({ success: false, message: err.message }, 500);
  }
}

async function handleInterviewsAdminSave(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var changes = body && body.changes;
  if (!Array.isArray(changes) || !changes.length || changes.length > 50) {
    return json({ success: false, message: 'No changes to save' }, 400);
  }

  try {
    // One retry on a 409, in case something else committed the file in between.
    for (var attempt = 0; attempt < 2; attempt++) {
      var current = await readInterviewsFile(env);
      var lines = applyInterviewChanges(current.file, changes);
      var content = btoa(unescape(encodeURIComponent(JSON.stringify(current.file, null, 2) + '\n')));
      var message = 'Update Owner Interviews (admin): ' + lines.join(', ');
      if (message.length > 200) message = 'Update Owner Interviews (admin): ' + lines.length + ' changes\n\n' + lines.join('\n');
      var putRes = await fetch(
        'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + INTERVIEWS_PATH,
        {
          method: 'PUT',
          headers: eventsGithubHeaders(env),
          body: JSON.stringify({ message: message, content: content, sha: current.sha, branch: BASE_BRANCH })
        }
      );
      if (putRes.ok) return json({ success: true, interviews: current.file.interviews, changes: lines });
      if (putRes.status !== 409 && putRes.status !== 422) {
        throw new Error('Could not save the interviews file (' + putRes.status + ')');
      }
    }
    throw new Error('The interviews file was changed by something else at the same time, please try again');
  } catch (err) {
    return json({ success: false, message: err.message }, 400);
  }
}

// ---------- Member profile, friends and messages ----------
// profile.html. A member's own things are each one JSON key read with get():
// profile:<email> (names, nickname, emailsOff, dmBlocked, broadcastsSeenAt),
// friends:<email> (friends and requests) and dm-index:<email> (their message
// threads). Nicknames are unique, with one index key (nickname -> email).
// Other members are only ever shown by nickname or name and an opaque id
// (ownerKey), never by email.

var NICKNAMES_KEY = 'nicknames';
var BROADCASTS_KEY = 'broadcasts';
var DM_REPORTS_KEY = 'dm-reports';
var MAX_FRIENDS = 100;
var MAX_FRIEND_REQUESTS = 50;
var MAX_DM_PER_THREAD = 200;
var MAX_DM_LENGTH = 1000;
var DM_SEND_LIMIT_PER_HOUR = 60;
// Photos in messages: shrunk on the phone first, kept for 90 days (an R2
// lifecycle rule on dm/ deletes them; the worker stops serving them too).
var MAX_DM_PHOTO_BYTES = 2 * 1024 * 1024;
var DM_PHOTO_DAYS = 90;
var MAX_DM_LINKS = 5;
var MAX_BROADCASTS = 50;
var BROADCAST_EMAIL_BATCH = 40;
var PROFILE_URL = MY_BUILDS_SITE_URL + '/profile.html';
// Kept short with no links: Outlook put member emails with a two-link
// footer in Junk, while the same text with no footer reached the inbox.
// The one-click Unsubscribe header (listUnsubscribeHeaders) stays.
var EMAIL_FOOTER = '\n\n--\nYou can turn these emails off in your MT3UK Profile, under Email alerts.';

async function getProfileRecord(env, email) {
  if (!email) return {};
  try {
    var raw = await env.VOTES.get('profile:' + email);
    var parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

async function putProfileRecord(env, email, profile) {
  profile.updatedAt = new Date().toISOString();
  await env.VOTES.put('profile:' + email, JSON.stringify(profile));
}

// The name other members see: the nickname if there is one, otherwise
// first and last name. A member can choose to show their full name instead
// (Visibility in Profile, showName 'name').
function publicName(profile) {
  if (!profile) return '';
  var full = profile.firstName && profile.lastName ? profile.firstName + ' ' + profile.lastName : '';
  if (profile.showName === 'name' && full) return full;
  return profile.nickname || full;
}

async function publicNameFor(env, email) {
  return publicName(await getProfileRecord(env, email)) || displayNameFromEmail(email);
}

// Stop emails: comment, friend and message alerts and messages to
// subscribers. Sign-in codes and links always send.
async function wantsEmails(env, email) {
  return !(await getProfileRecord(env, email)).emailsOff;
}

async function sendMemberEmail(env, toEmail, subject, body) {
  if (!(await wantsEmails(env, toEmail))) return false;
  try {
    await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, toEmail, rawEmail(MY_BUILDS_FROM_EMAIL, toEmail, subject, body + EMAIL_FOOTER, await memberEmailHeaders(env, toEmail))));
    return true;
  } catch (err) {
    console.log('Member email failed:', err.message);
    return false;
  }
}

function cleanNickname(value) {
  var nick = String(value == null ? '' : value).trim();
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{2,19}$/.test(nick) ? nick : null;
}

async function getJsonKey(env, key, fallback) {
  try {
    var raw = await env.VOTES.get(key);
    var parsed = raw ? JSON.parse(raw) : null;
    return parsed == null ? fallback : parsed;
  } catch (e) {
    return fallback;
  }
}

// Friend search by real name: one key, nickname (lower case) -> the
// member's "first last" in lower case, or '' when they've chosen not to be
// found by it. Kept up to date on profile saves and filled in by the search
// for anyone missing.
var MEMBER_NAMES_KEY = 'member-names';

async function getMemberNames(env) {
  var map = await getJsonKey(env, MEMBER_NAMES_KEY, {});
  return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
}

function searchableName(profile) {
  if (!profile || profile.hideRealName || !profile.firstName || !profile.lastName) return '';
  return (profile.firstName + ' ' + profile.lastName).toLowerCase();
}

// Updates the member's entry, and drops the one for an old nickname.
async function syncMemberName(env, email, oldNickname) {
  var profile = await getProfileRecord(env, email);
  var map = await getMemberNames(env);
  var changed = false;
  if (oldNickname && oldNickname.toLowerCase() !== (profile.nickname || '').toLowerCase() && oldNickname.toLowerCase() in map) {
    delete map[oldNickname.toLowerCase()];
    changed = true;
  }
  if (profile.nickname) {
    var nick = profile.nickname.toLowerCase();
    var name = searchableName(profile);
    if (map[nick] !== name) { map[nick] = name; changed = true; }
  }
  if (changed) await env.VOTES.put(MEMBER_NAMES_KEY, JSON.stringify(map));
}

async function getNicknames(env) {
  var map = await getJsonKey(env, NICKNAMES_KEY, {});
  return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
}

// Sets (or clears, with '') a member's nickname. Returns an error message,
// or '' when saved.
async function setNickname(env, email, nickname) {
  var profile = await getProfileRecord(env, email);
  var map = await getNicknames(env);
  if (nickname) {
    var owner = map[nickname.toLowerCase()];
    if (owner && owner !== email) return 'That nickname is taken. Try another.';
  }
  if (profile.nickname && map[profile.nickname.toLowerCase()] === email) delete map[profile.nickname.toLowerCase()];
  if (nickname) map[nickname.toLowerCase()] = email;
  await env.VOTES.put(NICKNAMES_KEY, JSON.stringify(map));
  var oldNickname = profile.nickname || '';
  if (nickname) { profile.nickname = nickname; delete profile.nicknameCleared; }
  else { delete profile.nickname; profile.nicknameCleared = true; }
  await putProfileRecord(env, email, profile);
  await syncMemberName(env, email, oldNickname);
  return '';
}

// Which kinds of device the member has the app on (reported by the app),
// so the homepage in Safari stops offering to install it. One read.
async function handleProfileApps(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var profile = await getProfileRecord(env, email);
  return json({ success: true, apps: profile.apps && typeof profile.apps === 'object' ? profile.apps : {} });
}

// Profile's nickname box checks as you type: GET /profile/nickname?nick=
async function handleNicknameCheck(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var raw = String(new URL(request.url).searchParams.get('nick') || '').trim();
  var nick = cleanNickname(raw);
  if (!nick) return json({ success: true, available: false, message: '3 to 20 letters or numbers (you can use _ . -), starting with a letter or number.' });
  var owner = (await getNicknames(env))[nick.toLowerCase()];
  if (owner && owner !== email) return json({ success: true, available: false, message: nick + ' is taken. Try another.' });
  return json({ success: true, available: true, message: owner === email ? 'That\u2019s your nickname.' : nick + ' is available.' });
}

function friendsKey(email) {
  return 'friends:' + email;
}

async function getFriends(env, email) {
  var rec = await getJsonKey(env, friendsKey(email), {});
  return {
    friends: Array.isArray(rec.friends) ? rec.friends : [],
    incoming: Array.isArray(rec.incoming) ? rec.incoming : [],
    outgoing: Array.isArray(rec.outgoing) ? rec.outgoing : []
  };
}

async function putFriends(env, email, rec) {
  await env.VOTES.put(friendsKey(email), JSON.stringify(rec));
}

function withoutEmail(list, email) {
  return list.filter(function (item) { return (item.email || item) !== email; });
}

// Another member as others see them: id, nickname and public name.
async function memberCard(env, email, withBuilds) {
  var profile = await getProfileRecord(env, email);
  var card = { id: await ownerKey(email), nickname: profile.nickname || '', name: publicName(profile) || 'MT3UK member' };
  if (withBuilds) card.builds = await getSubscriberFiles(env, email);
  return card;
}

// Finds which of `emails` has this opaque id.
async function emailForId(emails, id) {
  for (var i = 0; i < emails.length; i++) {
    if ((await ownerKey(emails[i])) === id) return emails[i];
  }
  return null;
}

function dmIndexKey(email) {
  return 'dm-index:' + email;
}

async function getDmIndex(env, email) {
  var rec = await getJsonKey(env, dmIndexKey(email), {});
  return rec && typeof rec === 'object' && !Array.isArray(rec) ? rec : {};
}

async function dmThreadKey(a, b) {
  var ids = [await ownerKey(a), await ownerKey(b)].sort();
  return 'dm:' + ids[0] + ':' + ids[1];
}

// Where a conversation's photos live in R2. Never under gallery/, so they
// stay out of the gallery, and only ever served through the worker.
async function dmPhotoPrefix(a, b) {
  var ids = [await ownerKey(a), await ownerKey(b)].sort();
  return 'dm/' + ids[0] + '-' + ids[1] + '/';
}

function dmPhotoExpired(msg) {
  return Date.now() - new Date(msg.at).getTime() > DM_PHOTO_DAYS * 86400000;
}

async function deleteDmPhotos(env, a, b) {
  if (!env.GALLERY_BUCKET) return;
  var prefix = await dmPhotoPrefix(a, b);
  var cursor;
  do {
    // R2 (not KV), and only when a member leaves.
    var page = await env.GALLERY_BUCKET.list({ prefix: prefix, cursor: cursor });
    var keys = page.objects.map(function (o) { return o.key; });
    if (keys.length) await env.GALLERY_BUCKET.delete(keys);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

// Messages between friends: the comment rules, but links are welcome.
function moderateDmText(text) {
  var links = (text.match(/https?:\/\/|www\./gi) || []).length;
  if (links > MAX_DM_LINKS) return { ok: false, message: 'That\u2019s a lot of links for one message. Please send ' + MAX_DM_LINKS + ' or fewer.' };
  var check = moderateCommentText(text.replace(/https?:\/\/\S+|www\.\S+/gi, 'link'));
  if (!check.ok) return { ok: false, message: check.message.replace(/comments/i, 'messages').replace(/Comment/, 'Message') };
  return { ok: true };
}

async function getBroadcasts(env) {
  var list = await getJsonKey(env, BROADCASTS_KEY, []);
  return Array.isArray(list) ? list : [];
}

async function unreadCounts(env, email, profile) {
  var seen = (profile || await getProfileRecord(env, email)).broadcastsSeenAt || '';
  var broadcasts = (await getBroadcasts(env)).filter(function (b) { return b.at > seen; }).length;
  var index = await getDmIndex(env, email);
  var direct = Object.keys(index).reduce(function (n, k) { return n + (index[k].unread || 0); }, 0);
  var fr = await getFriends(env, email);
  return { broadcasts: broadcasts, direct: direct, requests: fr.incoming.length };
}

// Admin, one-off: give every member who has a first and last name but no nickname (and did not clear it) the
// automatic one, first initial and last name, as new members get. Lists the profile records, fine for an admin route.
async function handleProfileAdminNicknames(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var out = { given: 0, had: 0, noName: 0, cleared: 0, total: 0, examples: [] }, cursor;
  do {
    var page = await env.VOTES.list({ prefix: 'profile:', limit: 1000, cursor: cursor });
    for (var i = 0; i < page.keys.length; i++) {
      var email = page.keys[i].name.slice('profile:'.length);
      var profile = await getProfileRecord(env, email);
      out.total++;
      if (profile.nickname) { out.had++; continue; }
      if (profile.nicknameCleared) { out.cleared++; continue; }
      if (!profile.firstName || !profile.lastName) { out.noName++; continue; }
      var auto = await initialNickname(env, profile.firstName, profile.lastName);
      if (!auto) { out.noName++; continue; }
      await setNickname(env, email, auto);
      out.given++;
      if (out.examples.length < 10) out.examples.push(auto);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return json(Object.assign({ success: true }, out));
}

async function handleProfileGet(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var profile = await getProfileRecord(env, email);
  // A member from before nicknames were given automatically (first initial and last name, as for new members)
  // gets one the first time their profile is opened, unless they cleared it themselves.
  if (!profile.nickname && !profile.nicknameCleared && profile.firstName && profile.lastName) {
    var auto = await initialNickname(env, profile.firstName, profile.lastName);
    if (auto) { await setNickname(env, email, auto); profile = await getProfileRecord(env, email); }
  }
  var files = await getSubscriberFiles(env, email);
  var fr = await getFriends(env, email);
  var friends = await Promise.all(fr.friends.map(function (e) { return memberCard(env, e, true); }));
  var incoming = await Promise.all(fr.incoming.map(function (r) { return memberCard(env, r.email, false); }));
  var outgoing = await Promise.all(fr.outgoing.map(function (r) { return memberCard(env, r.email, false); }));
  return json({
    success: true,
    email: email,
    id: await ownerKey(email),
    firstName: profile.firstName || '',
    lastName: profile.lastName || '',
    nickname: profile.nickname || '',
    showName: profile.showName === 'name' ? 'name' : 'nickname',
    modQuestionsOff: !!profile.modQuestionsOff,
    hideRealName: !!profile.hideRealName,
    apps: profile.apps && typeof profile.apps === 'object' ? profile.apps : {},
    emailsOff: !!profile.emailsOff,
    racebox: !!profile.racebox,
    member: (await env.VOTES.get('subscriber:' + email)) !== null,
    since: (await env.VOTES.get('subscriber-since:' + email)) || '',
    lapsOnly: await isLapsOnlyAccount(env, email),
    builds: files,
    friends: friends,
    incoming: incoming,
    outgoing: outgoing,
    unread: await unreadCounts(env, email, profile)
  });
}

async function handleProfileUpdate(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  body = body || {};
  var nameChanged = false;

  if ('nickname' in body) {
    // A nickname is optional (since October 2026): an empty one clears it and the member goes by their full name.
    // Anything else must be a valid nickname.
    var nickname = cleanNickname(body.nickname);
    if (!nickname && String(body.nickname || '').trim()) return json({ success: false, message: 'Nicknames are 3 to 20 letters or numbers (you can use _ . -), starting with a letter or number.' }, 400);
    var current = (await getProfileRecord(env, email)).nickname || '';
    if (nickname !== current) {
      var err = await setNickname(env, email, nickname);
      if (err) return json({ success: false, message: err }, 409);
      nameChanged = true;
    }
  }
  if ('firstName' in body || 'lastName' in body) {
    var firstName = cleanNamePart(body.firstName);
    var lastName = cleanNamePart(body.lastName);
    if (!firstName || !lastName) return json({ success: false, message: 'Please enter your first and last name' }, 400);
    await saveProfile(env, email, firstName, lastName);
    nameChanged = true;
  }
  if ('emailsOff' in body) {
    var profile = await getProfileRecord(env, email);
    profile.emailsOff = !!body.emailsOff;
    await putProfileRecord(env, email, profile);
  }
  // "I have a RaceBox" (Profile): shows the RaceBox on Navigate for this member only.
  if ('racebox' in body) {
    var rbProfile = await getProfileRecord(env, email);
    rbProfile.racebox = !!body.racebox;
    await putProfileRecord(env, email, rbProfile);
  }
  // Visibility: show the nickname or the full name, and whether members can
  // find them by their real name.
  if ('showName' in body || 'hideRealName' in body || 'modQuestionsOff' in body) {
    var vis = await getProfileRecord(env, email);
    // Questions about their mods from members who aren't friends.
    if ('modQuestionsOff' in body) {
      if (body.modQuestionsOff) vis.modQuestionsOff = true;
      else delete vis.modQuestionsOff;
    }
    var before = publicName(vis);
    if ('showName' in body) {
      if (body.showName === 'name') vis.showName = 'name';
      else delete vis.showName;
    }
    if ('hideRealName' in body) {
      if (body.hideRealName) vis.hideRealName = true;
      else delete vis.hideRealName;
    }
    await putProfileRecord(env, email, vis);
    if (publicName(vis) !== before) nameChanged = true;
  }
  // The installed app reports itself once per device, so the website can
  // stop offering to install it on that kind of device (Safari can't see
  // apps on the phone).
  if (body.appInstalled === 'ios' || body.appInstalled === 'android' || body.appInstalled === 'desktop') {
    var withApp = await getProfileRecord(env, email);
    var apps = withApp.apps && typeof withApp.apps === 'object' ? withApp.apps : {};
    // Refreshed at most daily: Safari counts the app as installed only if
    // it has been opened in the last 30 days (deleting an app can't be seen).
    var last = Date.parse(apps[body.appInstalled] || '') || 0;
    if (Date.now() - last > 20 * 60 * 60 * 1000) {
      apps[body.appInstalled] = new Date().toISOString();
      withApp.apps = apps;
      await putProfileRecord(env, email, withApp);
    }
  }
  // The browser says the app isn't installed any more (or they deleted it).
  if (body.appRemoved === 'ios' || body.appRemoved === 'android' || body.appRemoved === 'desktop') {
    var noApp = await getProfileRecord(env, email);
    if (noApp.apps && noApp.apps[body.appRemoved]) {
      delete noApp.apps[body.appRemoved];
      await putProfileRecord(env, email, noApp);
    }
  }
  if (nameChanged) await refreshPublicNameEverywhere(env, email);
  await syncMemberName(env, email);
  var saved = await getProfileRecord(env, email);
  return json({ success: true, firstName: saved.firstName || '', lastName: saved.lastName || '', nickname: saved.nickname || '',
    showName: saved.showName === 'name' ? 'name' : 'nickname', hideRealName: !!saved.hideRealName, emailsOff: !!saved.emailsOff, modQuestionsOff: !!saved.modQuestionsOff });
}

// A person who leaves or is removed comes off the early access list (approved and waiting) and the New Laps sign-ups
// list, so neither panel on track-admin.html, nor the bell, keeps counting them.
async function removeFromLapsLists(env, email) {
  var em = accessEmail(email), changed = false;
  var acc = await getTrackAccess(env);
  var allowed = acc.allowed.filter(function (x) { return x.email !== em; });
  var pending = acc.pending.filter(function (x) { return x.email !== em; });
  if (allowed.length !== acc.allowed.length || pending.length !== acc.pending.length) {
    acc.allowed = allowed; acc.pending = pending;
    await putTrackAccess(env, acc);
    changed = true;
  }
  var signups = await getJsonKey(env, LAPS_SIGNUPS_KEY, []);
  var kept = signups.filter(function (x) { return x.email !== em; });
  if (kept.length !== signups.length) { await env.VOTES.put(LAPS_SIGNUPS_KEY, JSON.stringify(kept)); changed = true; }
  if (changed) await bumpAdminStamp(env);
}

// Told when a member is unsubscribed (they leave, or MT3UK removes them): what happened, and a link to subscribe
// again. A Laps-only account (KV laps-account:) gets the Laps by MT3UK version and its own sign-up page; everyone
// else the MT3UK one, which also names Laps. Whether to send is worked out before anything is deleted (the member
// must have existed and not have switched emails off), then the email goes once they are gone. Never sent to an
// address that was not a member.
async function unsubscribeNoticePlan(env, email) {
  var isMember = (await env.VOTES.get('subscriber:' + email)) !== null;
  var lapsOnly = !isMember && (await env.VOTES.get(lapsAccountKey(email))) !== null;
  if (!isMember && !lapsOnly) return null;
  if (!(await wantsEmails(env, email))) return null;
  return { lapsOnly: lapsOnly };
}

async function sendUnsubscribedEmail(env, email, plan, byAdmin, wiped) {
  if (!plan) return false;
  var who = byAdmin ? 'MT3UK has ended your' : 'As you asked, we have ended your';
  var subject, from, body;
  if (plan.lapsOnly) {
    subject = 'You have been unsubscribed from Laps by MT3UK';
    from = 'Laps by MT3UK <' + MY_BUILDS_FROM_EMAIL + '>';
    body = 'Hello,\n\n' + who + ' Laps by MT3UK account and signed you out.' + (wiped ? ' Your cars, track sessions and settings have been removed.' : '') +
      '\n\nChanged your mind? You can subscribe again, it is free:\n\n' + LAPS_SITE_URL + '/laps-signin.html#si-join' +
      '\n\nIf this was not what you expected, please get in touch: ' + MY_BUILDS_SITE_URL + '/contact.html';
  } else {
    subject = 'You have been unsubscribed from MT3UK';
    from = MY_BUILDS_FROM_EMAIL;
    body = 'Hello,\n\n' + who + ' MT3UK membership and signed you out.' + (wiped ? ' Your builds, track sessions and settings have been removed.' : '') +
      '\n\nChanged your mind? You can subscribe again, it is free:\n\n' + MY_BUILDS_SITE_URL + '/signin.html#si-join' +
      '\n\nYou can join Laps by MT3UK again here:\n\n' + LAPS_SITE_URL + '/laps-signin.html#si-join' +
      '\n\nIf this was not what you expected, please get in touch: ' + MY_BUILDS_SITE_URL + '/contact.html';
  }
  try {
    await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, email, rawEmail(from, email, subject, body)));
    return true;
  } catch (err) {
    console.log('Unsubscribed email failed:', err.message);
    return false;
  }
}

// Leave MT3UK: deletes the member's builds and everything kept about them.
// Comments stay, under the name they were posted with.
async function deleteMemberAccount(env, email) {
  var files = await getSubscriberFiles(env, email);
  await deleteMemberTrackData(env, email);
  for (var i = 0; i < files.length; i++) await deleteMemberPhoto(env, email, files[i]);
  var noPhotoCars = await getMemberCars(env, email);
  for (var c = 0; c < noPhotoCars.length; c++) await deleteCarRecord(env, noPhotoCars[c]);
  await env.VOTES.delete(memberCarsKey(email));
  await env.VOTES.delete(lapsAccountKey(email));
  await env.VOTES.delete(lapsProTrialKey(email));
  await cancelLapsProSubscription(env, email).catch(function () { /* the record is removed either way */ });
  await env.VOTES.delete(lapsProSubKey(email));
  await removeFromLapsLists(env, email);

  var fr = await getFriends(env, email);
  var others = fr.friends.concat(fr.incoming.map(function (r) { return r.email; }), fr.outgoing.map(function (r) { return r.email; }));
  for (var j = 0; j < others.length; j++) {
    var theirs = await getFriends(env, others[j]);
    await putFriends(env, others[j], {
      friends: withoutEmail(theirs.friends, email),
      incoming: withoutEmail(theirs.incoming, email),
      outgoing: withoutEmail(theirs.outgoing, email)
    });
  }
  var profile = await getProfileRecord(env, email);
  if (profile.nickname) {
    var map = await getNicknames(env);
    if (map[profile.nickname.toLowerCase()] === email) {
      delete map[profile.nickname.toLowerCase()];
      await env.VOTES.put(NICKNAMES_KEY, JSON.stringify(map));
    }
    var names = await getMemberNames(env);
    if (profile.nickname.toLowerCase() in names) {
      delete names[profile.nickname.toLowerCase()];
      await env.VOTES.put(MEMBER_NAMES_KEY, JSON.stringify(names));
    }
  }
  var index = await getDmIndex(env, email);
  for (var k in index) {
    var otherIndex = await getDmIndex(env, index[k].email);
    var mine = await ownerKey(email);
    if (otherIndex[mine]) {
      delete otherIndex[mine];
      await env.VOTES.put(dmIndexKey(index[k].email), JSON.stringify(otherIndex));
    }
    await env.VOTES.delete(await dmThreadKey(email, index[k].email));
    await deleteDmPhotos(env, email, index[k].email);
  }
  var passkeys = await getPasskeys(env, email);
  for (var pk = 0; pk < passkeys.length; pk++) await env.VOTES.delete(passkeyCredKey(passkeys[pk].id));
  // End every sign-in. Kept only as long as an old sign-in could last.
  await env.VOTES.put(sessionVersionKey(email), String((await getSessionVersion(env, email)) + 1), { expirationTtl: 181 * 24 * 60 * 60 });
  await Promise.all(['subscriber:', 'laps-files:', 'profile:', 'subscriber-since:', 'friends:', 'dm-index:', 'notifications:', 'push:', 'passkeys:'].map(function (prefix) {
    return env.VOTES.delete(prefix + email);
  }));
  if (files.length) await triggerManifestRebuild(env);
}

async function handleProfileLeave(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { body = {}; }
  if (!body || body.confirm !== 'LEAVE') return json({ success: false, message: 'Type LEAVE to confirm' }, 400);
  var plan = await unsubscribeNoticePlan(env, email);
  await deleteMemberAccount(env, email);
  await sendUnsubscribedEmail(env, email, plan, false, true);
  return json({ success: true });
}

async function handleProfileSearch(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var q = String(new URL(request.url).searchParams.get('q') || '').trim().toLowerCase();
  if (q.length < 2) return json({ success: true, results: [] });
  var map = await getNicknames(env);
  // Fill in real names for members not in the search list yet (a few per
  // search, so the list catches up without a slow first search).
  var names = await getMemberNames(env);
  var missing = Object.keys(map).filter(function (n) { return !(n in names); }).slice(0, 50);
  if (missing.length) {
    await Promise.all(missing.map(async function (n) { names[n] = searchableName(await getProfileRecord(env, map[n])); }));
    await env.VOTES.put(MEMBER_NAMES_KEY, JSON.stringify(names));
  }
  // Nickname, or first, last or full name. Best match first: a nickname or
  // name that starts with what they typed.
  var rank = function (n) {
    var name = names[n] || '';
    if (n.indexOf(q) === 0) return 0;
    if (name && (name.indexOf(q) === 0 || name.indexOf(' ' + q) !== -1)) return 1;
    if (n.indexOf(q) !== -1) return 2;
    if (name && name.indexOf(q) !== -1) return 3;
    return -1;
  };
  var matches = Object.keys(map).filter(function (n) { return map[n] !== email && rank(n) !== -1; })
    .sort(function (a, b) { return (rank(a) - rank(b)) || a.localeCompare(b); })
    .slice(0, 10);
  var fr = await getFriends(env, email);
  var results = await Promise.all(matches.map(async function (n) {
    var other = map[n];
    var card = await memberCard(env, other, false);
    card.status = fr.friends.indexOf(other) !== -1 ? 'friend'
      : withoutEmail(fr.outgoing, other).length !== fr.outgoing.length ? 'requested'
      : withoutEmail(fr.incoming, other).length !== fr.incoming.length ? 'incoming' : '';
    return card;
  }));
  return json({ success: true, results: results });
}

// Friend requests: request (by nickname), accept, decline, cancel, remove.
async function handleProfileFriends(request, env, ctx) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var action = body && body.action;
  var mine = await getFriends(env, email);
  var other = null;

  if (action === 'request') {
    var myProfile = await getProfileRecord(env, email);
    if (!publicName(myProfile)) return json({ success: false, message: 'Add your name or a nickname to your profile first, so friends can see who you are.' }, 400);
    var nick = cleanNickname(body.nickname);
    other = nick ? (await getNicknames(env))[nick.toLowerCase()] : null;
    if (!other || other === email) return json({ success: false, message: 'No member has that nickname.' }, 404);
    if (mine.friends.indexOf(other) !== -1) return json({ success: false, message: 'You are already friends.' }, 400);
    if (mine.friends.length >= MAX_FRIENDS) return json({ success: false, message: 'You have reached the friends limit.' }, 400);
    var theirs = await getFriends(env, other);
    // They already asked you: that makes you friends.
    if (withoutEmail(mine.incoming, other).length !== mine.incoming.length) {
      action = 'accept';
    } else {
      if (withoutEmail(mine.outgoing, other).length !== mine.outgoing.length) return json({ success: false, message: 'Request already sent.' }, 400);
      if (theirs.incoming.length >= MAX_FRIEND_REQUESTS || mine.outgoing.length >= MAX_FRIEND_REQUESTS) {
        return json({ success: false, message: 'Too many open friend requests. Try again later.' }, 400);
      }
      var at = new Date().toISOString();
      mine.outgoing.push({ email: other, at: at });
      theirs.incoming.push({ email: email, at: at });
      await putFriends(env, email, mine);
      await putFriends(env, other, theirs);
      var fromName = publicName(myProfile);
      await addNotification(env, other, { type: 'friend', link: 'profile.html#friends', fromName: fromName, text: 'sent you a friend request', createdAt: at });
      var pushed = await sendPushToMember(env, other, { title: 'New friend request', body: fromName + ' wants to be friends on MT3UK.', url: '/profile.html#friends' });
      if (!pushed) await sendMemberEmail(env, other, fromName + ' sent you a friend request on MT3UK', fromName + ' would like to be friends on MT3UK. Accept or decline in your Profile:\n\n' + PROFILE_URL + '#friends');
      return json({ success: true, status: 'requested' });
    }
  }

  var pool = action === 'accept' || action === 'decline' ? mine.incoming.map(function (r) { return r.email; })
    : action === 'cancel' ? mine.outgoing.map(function (r) { return r.email; })
    : action === 'remove' ? mine.friends : null;
  if (!pool) return json({ success: false, message: 'Unknown action' }, 400);
  if (!other) other = await emailForId(pool, String(body.id || ''));
  if (!other) return json({ success: false, message: 'That member is no longer in your list.' }, 404);
  var theirRec = await getFriends(env, other);
  mine.incoming = withoutEmail(mine.incoming, other);
  mine.outgoing = withoutEmail(mine.outgoing, other);
  theirRec.incoming = withoutEmail(theirRec.incoming, email);
  theirRec.outgoing = withoutEmail(theirRec.outgoing, email);
  if (action === 'accept') {
    if (mine.friends.indexOf(other) === -1) mine.friends.push(other);
    if (theirRec.friends.indexOf(email) === -1) theirRec.friends.push(email);
  }
  if (action === 'remove') {
    mine.friends = withoutEmail(mine.friends, other);
    theirRec.friends = withoutEmail(theirRec.friends, email);
  }
  await putFriends(env, email, mine);
  await putFriends(env, other, theirRec);
  if (action === 'accept') {
    var name = await publicNameFor(env, email);
    await addNotification(env, other, { type: 'friend', link: 'profile.html#friends', fromName: name, text: 'accepted your friend request', createdAt: new Date().toISOString() });
    await sendPushToMember(env, other, { title: 'Friend request accepted', body: name + ' is now your friend on MT3UK.', url: '/profile.html#friends' });
  }
  return json({ success: true });
}

// Friends hear when a friend adds a new build.
async function notifyFriendsOfBuild(env, email, file, caption) {
  var fr = await getFriends(env, email);
  if (!fr.friends.length) return;
  var name = await publicNameFor(env, email);
  var title = String(caption || '').toLowerCase().replace(/(^|\s)([a-z])/g, function (m, sp, c) { return sp + c.toUpperCase(); });
  await Promise.all(fr.friends.map(async function (friend) {
    await addNotification(env, friend, { type: 'friend-build', link: 'index.html?photo=' + encodeURIComponent(file) + '#build-feed', file: file, fromName: name, text: 'added a new build' + (title ? ': ' + title : ''), createdAt: new Date().toISOString() });
    await sendPushToMember(env, friend, { title: name + ' added a new build', body: title || 'Take a look on MT3UK.', url: '/?photo=' + encodeURIComponent(file) + '#build-feed' });
  }));
}

// Messages: from MT3UK (to every member) and between friends.
async function handleProfileMessages(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var profile = await getProfileRecord(env, email);
  var seen = profile.broadcastsSeenAt || '';
  var since = (await env.VOTES.get('subscriber-since:' + email)) || '';
  var broadcasts = (await getBroadcasts(env)).map(function (b) { return { id: b.id, title: b.title, text: b.text, at: b.at, unread: b.at > seen }; });
  var index = await getDmIndex(env, email);
  var fr = await getFriends(env, email);
  var threads = await Promise.all(Object.keys(index).map(async function (id) {
    var t = index[id];
    var card = await memberCard(env, t.email, false);
    card.lastText = t.lastText || '';
    card.lastAt = t.lastAt || '';
    card.lastFromMe = !!t.lastFromMe;
    card.unread = t.unread || 0;
    card.friend = fr.friends.indexOf(t.email) !== -1;
    return card;
  }));
  threads.sort(function (a, b) { return a.lastAt < b.lastAt ? 1 : -1; });
  return json({ success: true, broadcasts: broadcasts, threads: threads, since: since, dmBlocked: !!profile.dmBlocked });
}

async function handleProfileMessagesRead(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var profile = await getProfileRecord(env, email);
  profile.broadcastsSeenAt = new Date().toISOString();
  await putProfileRecord(env, email, profile);
  return json({ success: true });
}

async function handleProfileThread(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var id = String(new URL(request.url).searchParams.get('with') || '');
  var index = await getDmIndex(env, email);
  var fr = await getFriends(env, email);
  var other = index[id] ? index[id].email : await emailForId(fr.friends, id);
  if (!other) return json({ success: false, message: 'Conversation not found' }, 404);
  var myId = await ownerKey(email);
  var messages = await getJsonKey(env, await dmThreadKey(email, other), []);
  if (index[id] && index[id].unread) {
    index[id].unread = 0;
    await env.VOTES.put(dmIndexKey(email), JSON.stringify(index));
  }
  return json({
    success: true,
    with: await memberCard(env, other, false),
    friend: fr.friends.indexOf(other) !== -1,
    // Friends, or someone who asked about one of your mods (or you theirs).
    canReply: fr.friends.indexOf(other) !== -1 || !!index[id],
    messages: dmMessagesForPage(Array.isArray(messages) ? messages : [], myId)
  });
}

// Messages as the page sees them: no R2 keys or sender emails, plus each
// person's reaction and a short quote of the message it replies to.
function dmMessagesForPage(messages, myId) {
  var byId = {};
  messages.forEach(function (m) { byId[m.id] = m; });
  return messages.filter(function (m) { return !m.removed; }).map(function (m) {
    var out = { id: m.id, text: m.text, at: m.at, mine: m.from === myId };
    if (m.editedAt) out.edited = true;
    if (m.about) out.about = { mod: m.about.mod, file: m.about.file };
    if (m.photo) {
      if (dmPhotoExpired(m)) out.photoGone = true;
      else out.photo = true;
    }
    var reactions = m.reactions && typeof m.reactions === 'object' ? m.reactions : {};
    Object.keys(reactions).forEach(function (id) {
      if (id === myId) out.myReaction = reactions[id];
      else out.theirReaction = reactions[id];
    });
    if (m.replyTo) {
      var q = byId[m.replyTo];
      out.replyTo = q && !q.removed
        ? { id: q.id, mine: q.from === myId, text: String(q.text || '').slice(0, 120), photo: !!q.photo }
        : { id: m.replyTo, gone: true };
    }
    return out;
  });
}

// Reactions to a message: one each, from this set. Sending your current
// one again (or none) takes it off.
var DM_REACTIONS = ['\u2764\ufe0f', '\ud83d\ude06', '\ud83d\ude2e', '\ud83d\ude22', '\ud83d\ude21', '\ud83d\udc4d'];

// Edits the text of a message the signed-in member sent. Only the sender can change it, and it keeps its place in the
// conversation. The message is marked edited (editedAt), so both sides can see it has changed.
async function handleProfileMessageEdit(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var id = String((body && body.with) || '');
  var index = await getDmIndex(env, email);
  var fr = await getFriends(env, email);
  var other = index[id] ? index[id].email : await emailForId(fr.friends, id);
  if (!other) return json({ success: false, message: 'Conversation not found' }, 404);
  var myId = await ownerKey(email);
  var threadKey = await dmThreadKey(email, other);
  var messages = await getJsonKey(env, threadKey, []);
  if (!Array.isArray(messages)) messages = [];
  var msg = messages.filter(function (m) { return m.id === (body && body.messageId) && !m.removed; })[0];
  if (!msg) return json({ success: false, message: 'Message not found' }, 404);
  if (msg.from !== myId) return json({ success: false, message: 'Only the sender can edit a message' }, 403);
  var text = String((body && body.text) || '').trim();
  if (!text) return json({ success: false, message: 'Type the new message, or cancel.' }, 400);
  if (text.length > MAX_DM_LENGTH) return json({ success: false, message: 'That message is too long.' }, 400);
  if (msg.text !== text) {
    msg.text = text;
    msg.editedAt = new Date().toISOString();
    await env.VOTES.put(threadKey, JSON.stringify(messages));
  }
  return json({ success: true, message: dmMessagesForPage(messages, myId).filter(function (m) { return m.id === msg.id; })[0] });
}

async function handleProfileMessageReact(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var id = String((body && body.with) || '');
  var index = await getDmIndex(env, email);
  var fr = await getFriends(env, email);
  var other = index[id] ? index[id].email : await emailForId(fr.friends, id);
  if (!other) return json({ success: false, message: 'Conversation not found' }, 404);
  var myId = await ownerKey(email);
  var threadKey = await dmThreadKey(email, other);
  var messages = await getJsonKey(env, threadKey, []);
  if (!Array.isArray(messages)) messages = [];
  var msg = messages.filter(function (m) { return m.id === (body && body.messageId) && !m.removed; })[0];
  if (!msg) return json({ success: false, message: 'Message not found' }, 404);
  var emoji = String((body && body.emoji) || '');
  if (emoji && DM_REACTIONS.indexOf(emoji) === -1) return json({ success: false, message: 'Unknown reaction' }, 400);
  var reactions = msg.reactions && typeof msg.reactions === 'object' ? msg.reactions : {};
  if (!emoji || reactions[myId] === emoji) delete reactions[myId];
  else reactions[myId] = emoji;
  if (Object.keys(reactions).length) msg.reactions = reactions;
  else delete msg.reactions;
  await env.VOTES.put(threadKey, JSON.stringify(messages));
  return json({ success: true, reaction: reactions[myId] || null, message: dmMessagesForPage(messages, myId).filter(function (m) { return m.id === msg.id; })[0] });
}

// A photo from a conversation, only for the two people in it.
async function handleProfileMessagePhoto(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var params = new URL(request.url).searchParams;
  var id = String(params.get('with') || '');
  var index = await getDmIndex(env, email);
  var fr = await getFriends(env, email);
  var other = index[id] ? index[id].email : await emailForId(fr.friends, id);
  if (!other) return json({ success: false, message: 'Conversation not found' }, 404);
  var messages = await getJsonKey(env, await dmThreadKey(email, other), []);
  var msg = (Array.isArray(messages) ? messages : []).filter(function (m) { return m.id === params.get('m'); })[0];
  if (!msg || !msg.photo || msg.removed) return json({ success: false, message: 'Photo not found' }, 404);
  if (dmPhotoExpired(msg)) return json({ success: false, message: 'Photo no longer available' }, 410);
  return servePrivatePhoto(env, msg.photo);
}

async function servePrivatePhoto(env, key) {
  var obj = await env.GALLERY_BUCKET.get(key);
  if (!obj) return json({ success: false, message: 'Photo no longer available' }, 410);
  return new Response(obj.body, {
    headers: {
      'Content-Type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/jpeg',
      'Cache-Control': 'private, max-age=3600',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, X-Voter-Id, X-Session-Token'
    }
  });
}

async function handleProfileMessageSend(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  // JSON for text, or form data when a photo is attached.
  var body;
  var photo = null;
  if ((request.headers.get('Content-Type') || '').indexOf('multipart/form-data') === 0) {
    var form;
    try { form = await request.formData(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
    body = { with: form.get('with'), text: form.get('text'), replyTo: form.get('replyTo') };
    photo = form.get('photo');
    if (photo && typeof photo !== 'string') {
      if (!photo.type || !/^image\/(jpeg|png|webp|gif)$/.test(photo.type)) return json({ success: false, message: 'Photos need to be JPEG, PNG, WebP or GIF.' }, 400);
      if (photo.size > MAX_DM_PHOTO_BYTES) return json({ success: false, message: 'That photo is too big. Please choose a smaller one.' }, 400);
    } else {
      photo = null;
    }
  } else {
    try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  }
  var profile = await getProfileRecord(env, email);
  if (profile.dmBlocked) return json({ success: false, message: 'Messaging is turned off for your account. Please get in touch through the Contact page.' }, 403);
  var fr = await getFriends(env, email);
  var other = null;
  // A question about a mod on someone's build (the Gallery's Full mods
  // list): any member can ask the photo's owner, unless they've turned mod
  // questions off.
  var about = null;
  if (body && body.about && typeof body.about === 'object' && !body.with) {
    var aboutFile = String(body.about.file || '').slice(0, 200);
    var aboutMod = cleanModText(String(body.about.mod || ''), 150);
    if (!aboutFile || aboutFile.indexOf('/') !== -1 || !aboutMod) return json({ success: false, message: 'Choose a mod to ask about.' }, 400);
    var aboutSidecar = null;
    try {
      var aboutObj = await env.GALLERY_BUCKET.get('gallery/' + aboutFile + '.json');
      if (aboutObj) aboutSidecar = await aboutObj.json();
    } catch (e) {}
    other = aboutSidecar ? await sidecarOwnerEmail(env, aboutFile, aboutSidecar) : null;
    if (!other) return json({ success: false, message: 'This build has no owner to ask yet.' }, 404);
    if (other === email) return json({ success: false, message: 'That\u2019s your own build.' }, 400);
    var ownerRecord = await getProfileRecord(env, other);
    if (ownerRecord.modQuestionsOff || ownerRecord.dmBlocked) return json({ success: false, message: 'This member isn\u2019t taking questions about their mods.' }, 403);
    about = { mod: aboutMod, file: aboutFile };
  } else {
    // Friends, or anyone you already have a conversation with (such as a
    // member who asked about one of your mods).
    var wantId = String((body && body.with) || '');
    var myIndex = await getDmIndex(env, email);
    other = myIndex[wantId] ? myIndex[wantId].email : await emailForId(fr.friends, wantId);
  }
  if (!other) return json({ success: false, message: 'You can only message your friends.' }, 403);
  var text = String((body && body.text) || '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_DM_LENGTH);
  if (!text && !photo) return json({ success: false, message: 'Write a message first.' }, 400);
  if (text) {
    var check = moderateDmText(text);
    if (!check.ok) return json({ success: false, message: check.message }, 400);
  }

  var rateKey = 'dm-rate:' + email;
  var sent = parseInt(await env.VOTES.get(rateKey), 10) || 0;
  if (sent >= DM_SEND_LIMIT_PER_HOUR) return json({ success: false, message: 'You have sent a lot of messages. Please try again in an hour.' }, 429);
  await env.VOTES.put(rateKey, String(sent + 1), { expirationTtl: 3600 });

  var myId = await ownerKey(email);
  var otherId = await ownerKey(other);
  var threadKey = await dmThreadKey(email, other);
  var messages = await getJsonKey(env, threadKey, []);
  if (!Array.isArray(messages)) messages = [];
  var msg = { id: crypto.randomUUID(), from: myId, text: text, at: new Date().toISOString() };
  if (about) msg.about = about;
  // A reply quotes a message in the same conversation.
  var replyTo = String((body && body.replyTo) || '');
  if (replyTo && messages.some(function (m) { return m.id === replyTo && !m.removed; })) msg.replyTo = replyTo;
  if (photo) {
    var ext = { 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[photo.type] || '.jpg';
    msg.photo = (await dmPhotoPrefix(email, other)) + msg.id + ext;
    await env.GALLERY_BUCKET.put(msg.photo, await photo.arrayBuffer(), { httpMetadata: { contentType: photo.type } });
  }
  messages.push(msg);
  // Photos of messages that drop off the end of a long conversation go too.
  var kept = messages.slice(-MAX_DM_PER_THREAD);
  var dropped = messages.slice(0, messages.length - kept.length).filter(function (m) { return m.photo; });
  if (dropped.length) await env.GALLERY_BUCKET.delete(dropped.map(function (m) { return m.photo; }));
  await env.VOTES.put(threadKey, JSON.stringify(kept));
  var preview = text ? text.slice(0, 120) : 'Photo';

  var mine = await getDmIndex(env, email);
  mine[otherId] = { email: other, lastText: preview, lastAt: msg.at, lastFromMe: true, unread: 0 };
  await env.VOTES.put(dmIndexKey(email), JSON.stringify(mine));
  var theirs = await getDmIndex(env, other);
  var was = theirs[myId] || {};
  theirs[myId] = { email: email, lastText: preview, lastAt: msg.at, lastFromMe: false, unread: (was.unread || 0) + 1 };
  await env.VOTES.put(dmIndexKey(other), JSON.stringify(theirs));

  // One alert per quiet spell, not one per message.
  if (!was.unread) {
    var name = publicName(profile) || (about ? 'A member' : 'A friend');
    var title = about ? name + ' asked about your ' + about.mod : 'Message from ' + name;
    var pushed = await sendPushToMember(env, other, { title: title.slice(0, 120), body: text ? text.slice(0, 140) : 'Sent you a photo', url: '/profile.html?with=' + myId + '#messages' });
    if (!pushed) {
      var said = text ? ':\n\n"' + text.slice(0, 500) + '"' + (photo ? '\n\n(and a photo)' : '') : ' a photo.';
      if (about) {
        await sendMemberEmail(env, other, name + ' asked about your ' + about.mod.slice(0, 80) + ' on MT3UK', name + ' asked about your ' + about.mod + ':\n\n"' + text.slice(0, 500) + '"\n\nRead and reply in your Profile:\n\n' + PROFILE_URL + '#messages');
      } else await sendMemberEmail(env, other, name + ' sent you a ' + (text ? 'message' : 'photo') + ' on MT3UK', name + ' sent you' + (text ? ' a message on MT3UK' : '') + said + '\n\nRead and reply in your Profile:\n\n' + PROFILE_URL + '#messages');
    }
  }
  var sentMsg = dmMessagesForPage(kept, myId).filter(function (m) { return m.id === msg.id; })[0];
  return json({ success: true, message: sentMsg });
}

async function handleProfileMessageReport(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var index = await getDmIndex(env, email);
  var id = String((body && body.with) || '');
  var other = index[id] && index[id].email;
  if (!other) return json({ success: false, message: 'Conversation not found' }, 404);
  var messages = await getJsonKey(env, await dmThreadKey(email, other), []);
  var msg = (Array.isArray(messages) ? messages : []).filter(function (m) { return m.id === body.messageId && m.from === id; })[0];
  if (!msg) return json({ success: false, message: 'You can report messages sent to you.' }, 404);
  var reports = await getJsonKey(env, DM_REPORTS_KEY, []);
  if (!Array.isArray(reports)) reports = [];
  if (!reports.some(function (r) { return r.messageId === msg.id; })) {
    reports.unshift({
      id: crypto.randomUUID(), messageId: msg.id, text: msg.text, at: msg.at, photo: !!msg.photo,
      fromEmail: other, fromName: await publicNameFor(env, other),
      toEmail: email, toName: await publicNameFor(env, email),
      reason: String((body && body.reason) || '').trim().slice(0, 300),
      reportedAt: new Date().toISOString()
    });
    await env.VOTES.put(DM_REPORTS_KEY, JSON.stringify(reports.slice(0, 200)));
  }
  return json({ success: true });
}

// ---------- Admin: messages to subscribers and reported messages ----------

// Who each message has been emailed to: one key per message (a list of
// emails), so repeat sends skip them and the admin page can show them.
function broadcastEmailedKey(id) {
  return 'broadcast-emailed:' + id;
}

async function getBroadcastEmailed(env, id) {
  var list = await getJsonKey(env, broadcastEmailedKey(id), []);
  return Array.isArray(list) ? list : [];
}

async function handleAdminBroadcastsGet(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var reports = await getJsonKey(env, DM_REPORTS_KEY, []);
  var broadcasts = await getBroadcasts(env);
  var withCounts = await Promise.all(broadcasts.map(async function (b) {
    return Object.assign({}, b, { emailed: await getBroadcastEmailed(env, b.id) });
  }));
  return json({ success: true, broadcasts: withCounts, reports: Array.isArray(reports) ? reports : [] });
}

// Just the message: no extra link (see EMAIL_FOOTER).
function broadcastEmailText(msg) {
  return msg.text;
}

// Emails one message to one member (1c), unless they've had it already
// (force sends it again).
async function handleAdminBroadcastEmailOne(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var msg = (await getBroadcasts(env)).filter(function (b) { return b.id === (body && body.id); })[0];
  if (!msg) return json({ success: false, message: 'Message not found' }, 404);
  var email = previewEmail(body && body.email);
  if (!email) return json({ success: false, message: 'Enter a valid email' }, 400);
  if ((await env.VOTES.get('subscriber:' + email)) === null) return json({ success: false, message: 'No member with that email' }, 404);
  var emailed = await getBroadcastEmailed(env, msg.id);
  if (emailed.indexOf(email) !== -1 && !body.force) {
    return json({ success: false, already: true, message: email + ' has already been emailed this message. Send again?' }, 409);
  }
  if (!(await wantsEmails(env, email))) return json({ success: false, message: email + ' has turned emails off, so it is only in their Profile inbox.' }, 400);
  var ok = await sendMemberEmail(env, email, msg.title, broadcastEmailText(msg));
  if (!ok) return json({ success: false, message: 'The email could not be sent, please try again.' }, 500);
  if (emailed.indexOf(email) === -1) emailed.push(email);
  await env.VOTES.put(broadcastEmailedKey(msg.id), JSON.stringify(emailed));
  return json({ success: true, emailed: emailed });
}

// Admin: send the message being written to one address as a test, exactly
// as members would get it (footer and one-click unsubscribe included).
// Not saved, not put in inboxes and not recorded as emailed; sent even to
// non-members and whatever their email setting.
async function handleAdminBroadcastTest(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var title = String((body && body.title) || '').trim().slice(0, 120);
  var text = String((body && body.text) || '').trim().slice(0, 4000);
  if (!title || !text) return json({ success: false, message: 'Write a title and message first' }, 400);
  var email = previewEmail(body && body.email);
  if (!email) return json({ success: false, message: 'Enter a valid email' }, 400);
  // Send as (to find what a mail filter objects to):
  //   full        - as members get it (memberEmailHeaders)
  //   withheader  - with the one-click unsubscribe headers
  //   plain       - just the title and message, like a sign-in email
  var variant = body && (body.variant === 'withheader' || body.variant === 'plain') ? body.variant : 'full';
  var emailText = variant === 'plain' ? text : broadcastEmailText({ title: title, text: text }) + EMAIL_FOOTER;
  var headers = variant === 'withheader' ? await listUnsubscribeHeaders(env, email)
    : variant === 'full' ? await memberEmailHeaders(env, email) : [];
  try {
    await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, email, rawEmail(MY_BUILDS_FROM_EMAIL, email,
      '[Test] ' + title, emailText, headers)));
  } catch (err) {
    console.log('Test email failed:', err.message);
    return json({ success: false, message: 'The email could not be sent: ' + err.message }, 500);
  }
  return json({ success: true, email: email, variant: variant });
}

async function handleAdminBroadcastSave(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var list = await getBroadcasts(env);
  if (body && body.action === 'delete') {
    list = list.filter(function (b) { return b.id !== body.id; });
    await env.VOTES.delete(broadcastEmailedKey(body.id));
  } else {
    var title = String((body && body.title) || '').trim().slice(0, 120);
    var text = String((body && body.text) || '').replace(/\r\n?/g, '\n').trim().slice(0, 5000);
    if (!title || !text) return json({ success: false, message: 'Add a title and a message.' }, 400);
    list.unshift({ id: crypto.randomUUID(), title: title, text: text, at: new Date().toISOString() });
    list = list.slice(0, MAX_BROADCASTS);
  }
  await env.VOTES.put(BROADCASTS_KEY, JSON.stringify(list));
  return json({ success: true, broadcasts: list });
}

// Emails a message to members, a batch per call so it stays within the
// worker's limits; the admin page calls again with `cursor` until done.
// Admin only and rarely used, so list() is fine here.
async function handleAdminBroadcastEmail(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var msg = (await getBroadcasts(env)).filter(function (b) { return b.id === (body && body.id); })[0];
  if (!msg) return json({ success: false, message: 'Message not found' }, 404);
  var page = await env.VOTES.list({ prefix: 'subscriber:', cursor: (body && body.cursor) || undefined, limit: BROADCAST_EMAIL_BATCH });
  var emailed = await getBroadcastEmailed(env, msg.id);
  var sent = 0;
  var skipped = 0;
  var already = 0;
  for (var i = 0; i < page.keys.length; i++) {
    var to = page.keys[i].name.slice('subscriber:'.length);
    // Anyone who has had this message already is skipped.
    if (emailed.indexOf(to) !== -1) { already++; continue; }
    var ok = await sendMemberEmail(env, to, msg.title, broadcastEmailText(msg));
    if (ok) { sent++; emailed.push(to); } else skipped++;
  }
  if (sent) await env.VOTES.put(broadcastEmailedKey(msg.id), JSON.stringify(emailed));
  return json({ success: true, sent: sent, skipped: skipped, already: already, emailedTotal: emailed.length, cursor: page.list_complete ? null : page.cursor });
}

// Passkey reminders: "Set up a passkey" to every member who has none, a
// batch per call (the admin page calls again with `cursor` until done),
// each member once (one KV key, PASSKEY_NUDGED_KEY, get()). It goes on
// their bell (link to the Set up a passkey card in Profile) and as a push
// to their devices; with `email: true` an email too (members with emails
// off are skipped). `dry: true` only counts. Admin only and rarely used, so
// list() is fine here.
var PASSKEY_NUDGED_KEY = 'passkey-nudged';
var PASSKEY_NUDGE_LINK = 'profile.html#passkey-setup';
var PASSKEY_NUDGE_TEXT = 'Set up a passkey and sign in with your face, fingerprint or screen lock, with no email code to wait for.';
async function handleAdminPasskeyNudge(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { body = {}; }
  body = body || {};
  var dry = !!body.dry;
  var page = await env.VOTES.list({ prefix: 'subscriber:', cursor: body.cursor || undefined, limit: BROADCAST_EMAIL_BATCH });
  var nudged = await getJsonKey(env, PASSKEY_NUDGED_KEY, []);
  if (!Array.isArray(nudged)) nudged = [];
  var sent = 0, already = 0, havePasskey = 0, emailed = 0, changed = false;
  for (var i = 0; i < page.keys.length; i++) {
    var to = page.keys[i].name.slice('subscriber:'.length);
    if ((await getPasskeys(env, to)).length) { havePasskey++; continue; }
    if (nudged.indexOf(to) !== -1) { already++; continue; }
    if (dry) { sent++; continue; }
    await addNotification(env, to, { type: 'passkey', link: PASSKEY_NUDGE_LINK, fromName: 'MT3UK', text: PASSKEY_NUDGE_TEXT, createdAt: new Date().toISOString() });
    await sendPushToMember(env, to, { title: 'Set up a passkey', body: 'Sign in to MT3UK with your face, fingerprint or screen lock. Set it up in your Profile.', url: '/' + PASSKEY_NUDGE_LINK });
    if (body.email) {
      var ok = await sendMemberEmail(env, to, 'Set up a passkey for MT3UK',
        'You can now sign in to MT3UK and Laps with a passkey: your face, fingerprint or the screen lock on your phone or computer, with no email code to wait for.\n\n' +
        'Set one up in your Profile (Set up a passkey, beside your name):\n\n' + PROFILE_URL + '#passkey-setup\n\n' +
        'Only a public key is stored, never your face or fingerprint. Add one on each phone or computer you use.');
      if (ok) emailed++;
    }
    nudged.push(to);
    changed = true;
    sent++;
  }
  if (changed) await env.VOTES.put(PASSKEY_NUDGED_KEY, JSON.stringify(nudged));
  return json({ success: true, dry: dry, sent: sent, already: already, havePasskey: havePasskey, emailed: emailed, nudgedTotal: nudged.length, cursor: page.list_complete ? null : page.cursor });
}

// The photo in a reported message, for the admin page.
async function handleAdminDmPhoto(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var reports = await getJsonKey(env, DM_REPORTS_KEY, []);
  var report = (Array.isArray(reports) ? reports : []).filter(function (r) { return r.id === new URL(request.url).searchParams.get('id'); })[0];
  if (!report) return json({ success: false, message: 'Report not found' }, 404);
  var messages = await getJsonKey(env, await dmThreadKey(report.fromEmail, report.toEmail), []);
  var msg = (Array.isArray(messages) ? messages : []).filter(function (m) { return m.id === report.messageId; })[0];
  if (!msg || !msg.photo) return json({ success: false, message: 'Photo no longer available' }, 410);
  return servePrivatePhoto(env, msg.photo);
}

async function handleAdminDmReports(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var reports = await getJsonKey(env, DM_REPORTS_KEY, []);
  if (!Array.isArray(reports)) reports = [];
  var report = reports.filter(function (r) { return r.id === (body && body.id); })[0];
  if (!report) return json({ success: false, message: 'Report not found' }, 404);
  var action = body.action;
  if (action === 'remove' || action === 'block') {
    var threadKey = await dmThreadKey(report.fromEmail, report.toEmail);
    var messages = await getJsonKey(env, threadKey, []);
    if (Array.isArray(messages)) {
      var removedPhotos = [];
      messages.forEach(function (m) {
        if (m.id !== report.messageId) return;
        m.removed = true;
        m.text = '';
        if (m.photo) { removedPhotos.push(m.photo); delete m.photo; }
      });
      await env.VOTES.put(threadKey, JSON.stringify(messages));
      if (removedPhotos.length) await env.GALLERY_BUCKET.delete(removedPhotos);
    }
  }
  if (action === 'block') {
    var sender = await getProfileRecord(env, report.fromEmail);
    sender.dmBlocked = true;
    await putProfileRecord(env, report.fromEmail, sender);
  }
  if (action === 'unblock') {
    var unblocked = await getProfileRecord(env, report.fromEmail);
    delete unblocked.dmBlocked;
    await putProfileRecord(env, report.fromEmail, unblocked);
    return json({ success: true, reports: reports });
  }
  if (['dismiss', 'remove', 'block'].indexOf(action) === -1) return json({ success: false, message: 'Unknown action' }, 400);
  reports = reports.filter(function (r) { return r.id !== report.id; });
  await env.VOTES.put(DM_REPORTS_KEY, JSON.stringify(reports));
  return json({ success: true, reports: reports });
}

// ---------- Interview previews ----------
// Until an interview's publish date, its page asks for a one-time code
// (js/interview-gate.js). Anyone can have a code emailed, like Sign In. A
// correct code opens that interview in that browser for 4 hours, signs them
// in, and makes them an MT3UK member if they weren't already (the code email
// says so). Each opening is logged for the admin page, which can revoke an
// email's access to an interview ("*" for all of them): that ends any open
// preview and stops new codes. The log and the revoked list are one JSON key
// each, read with get() only.

var PREVIEW_LOG_KEY = 'interview-preview-log';
var PREVIEW_REVOKED_KEY = 'interview-preview-revoked';
var PREVIEW_LOG_MAX = 500;
var PREVIEW_CODE_TTL_SECONDS = 15 * 60;
var PREVIEW_ACCESS_TTL_SECONDS = 4 * 60 * 60;
var PREVIEW_REQUESTS_PER_IP_PER_HOUR = 10;

function previewSlug(value, allowAll) {
  var slug = String(value || '').trim().toLowerCase();
  if (allowAll && slug === '*') return slug;
  return /^[a-z0-9][a-z0-9-]{0,59}$/.test(slug) ? slug : '';
}

function previewEmail(value) {
  var email = String(value || '').trim().toLowerCase().slice(0, 200);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

async function getPreviewList(env, key) {
  var raw = await env.VOTES.get(key);
  var list = [];
  try { list = raw ? JSON.parse(raw) : []; } catch (e) { list = []; }
  return Array.isArray(list) ? list : [];
}

async function previewRevoked(env, email, slug) {
  var revoked = await getPreviewList(env, PREVIEW_REVOKED_KEY);
  return revoked.some(function (entry) { return entry.email === email && (entry.slug === '*' || entry.slug === slug); });
}

// One row per email and interview: when first and last opened, how often.
async function logPreviewOpen(env, email, slug, joined) {
  var log = await getPreviewList(env, PREVIEW_LOG_KEY);
  var now = new Date().toISOString();
  var row = null;
  log.forEach(function (entry) { if (entry.email === email && entry.slug === slug) row = entry; });
  if (row) {
    row.lastOpened = now;
    row.opens = (row.opens || 1) + 1;
  } else {
    log.push({ email: email, slug: slug, firstOpened: now, lastOpened: now, opens: 1, joined: !!joined });
  }
  log.sort(function (a, b) { return a.lastOpened < b.lastOpened ? 1 : -1; });
  await env.VOTES.put(PREVIEW_LOG_KEY, JSON.stringify(log.slice(0, PREVIEW_LOG_MAX)));
}

function previewCodeKey(email, slug) {
  return 'interview-preview-code:' + slug + ':' + email;
}

async function handleInterviewPreviewRequest(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  // Admin override: the link and code go to the MT3UK admin inbox only,
  // so anyone can press it without it reaching anyone else.
  var forAdmin = !!(body && body.admin === true);
  var email = forAdmin ? SUBSCRIBERS_DIGEST_EMAIL : previewEmail(body && body.email);
  var slug = previewSlug(body && body.slug, false);
  if (!email) return json({ success: false, message: 'Please enter a valid email' }, 400);
  if (!slug) return json({ success: false, message: 'Invalid interview' }, 400);
  var reply = json({ success: true, admin: forAdmin, message: forAdmin
    ? "We've emailed a one-time link and code to the MT3UK admin inbox. They last 15 minutes."
    : "We've sent a 6-digit code to " + email + ". It lasts 15 minutes. Check your junk folder if it hasn't arrived." });

  var ipKey = 'interview-preview-ip:' + getClientIp(request);
  var ipCount = parseInt(await env.VOTES.get(ipKey), 10) || 0;
  if (ipCount >= PREVIEW_REQUESTS_PER_IP_PER_HOUR) {
    return json({ success: false, message: 'Too many attempts, please try again in an hour.' }, 429);
  }
  await env.VOTES.put(ipKey, String(ipCount + 1), { expirationTtl: 3600 });

  if (await previewRevoked(env, email, slug)) {
    return json({ success: false, message: "This email can't preview this interview. It will be here on its publish date." }, 403);
  }
  var cooldownKey = 'interview-preview-cooldown:' + slug + ':' + email;
  if ((await env.VOTES.get(cooldownKey)) !== null) return reply;
  await env.VOTES.put(cooldownKey, '1', { expirationTtl: 60 });

  var code = signInCode();
  var expires = Math.floor(Date.now() / 1000) + PREVIEW_CODE_TTL_SECONDS;
  // The email's link carries a one-time token instead of the code, so
  // tapping it opens the interview straight away.
  var linkToken = randomToken();
  await env.VOTES.put(previewCodeKey(email, slug), JSON.stringify({ code: code, tries: 0, link: linkToken }), { expiration: expires, metadata: { expires: expires } });
  await env.VOTES.put('interview-preview-link:' + linkToken, JSON.stringify({ email: email, slug: slug }), { expiration: expires });
  try {
    var isMember = (await env.VOTES.get('subscriber:' + email)) !== null;
    var subject = 'MT3UK interview preview: your code is ' + code;
    var text = 'Here is your code to preview the MT3UK Owner Interview before it is published:\n\n' + code +
      '\n\nOr tap this link to open the interview straight away:\n\n' + MY_BUILDS_SITE_URL + '/blog-' + slug + '.html?preview=' + linkToken +
      '\n\nThe code and link expire in 15 minutes and work once. The interview then stays open in that browser for 4 hours.' +
      (isMember ? '' :
        '\n\nUsing this code also subscribes you to MT3UK (it\'s free) with this email address. You\'ll be signed in, so you can like and comment on member builds and Owner Interviews, and add your own car in My Garage whenever you like. You can stop emails or unsubscribe any time from your Profile: ' + PROFILE_URL + '#unsubscribe') +
      '\n\nPlease don\'t share the interview until it is published. If you did not ask for this code, you can ignore this email.';
    await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, email, rawEmail(MY_BUILDS_FROM_EMAIL, email, subject, text)));
  } catch (err) {
    console.log('Interview preview email failed:', err.message);
  }
  return reply;
}

async function handleInterviewPreviewVerify(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var email = previewEmail(body && body.email);
  var slug = previewSlug(body && body.slug, false);
  var code = String((body && body.code) || '').replace(/\D/g, '');
  var failed = json({ success: false, message: 'That code is not right or has expired. Check the latest email, or send a new code.' }, 400);
  if (!email || !slug || code.length !== 6) return failed;

  var key = previewCodeKey(email, slug);
  var meta = await env.VOTES.getWithMetadata(key);
  var record = null;
  try { record = meta.value ? JSON.parse(meta.value) : null; } catch (e) { record = null; }
  if (!record) return failed;
  if (record.code !== code) {
    record.tries = (record.tries || 0) + 1;
    var expires = (meta.metadata && meta.metadata.expires) || 0;
    if (record.tries >= MAX_SIGN_IN_CODE_TRIES || expires < Math.floor(Date.now() / 1000) + 60) {
      await env.VOTES.delete(key);
    } else {
      await env.VOTES.put(key, JSON.stringify(record), { expiration: expires, metadata: { expires: expires } });
    }
    return failed;
  }
  await env.VOTES.delete(key);
  if (record.link) await env.VOTES.delete('interview-preview-link:' + record.link);
  return grantPreview(env, email, slug, failed);
}

// The link in the code email: a one-time token for that email and interview.
async function handleInterviewPreviewLink(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var slug = previewSlug(body && body.slug, false);
  var linkToken = String((body && body.token) || '');
  var failed = json({ success: false, message: 'That link has expired or has already been used. Enter your email for a new code.' }, 400);
  if (!slug || !/^[A-Za-z0-9_-]{16,128}$/.test(linkToken)) return failed;
  var raw = await env.VOTES.get('interview-preview-link:' + linkToken);
  var link = null;
  try { link = raw ? JSON.parse(raw) : null; } catch (e) { link = null; }
  if (!link || link.slug !== slug) return failed;
  // One use: the link and its matching code are both used up.
  await env.VOTES.delete('interview-preview-link:' + linkToken);
  await env.VOTES.delete(previewCodeKey(link.email, slug));
  return grantPreview(env, link.email, slug, failed);
}

// Opens the interview for 4 hours, joins and signs in the email.
async function grantPreview(env, email, slug, failed) {
  // Revoked since the code was sent: no access.
  if (await previewRevoked(env, email, slug)) return failed;

  var token = randomToken();
  var accessExpires = Date.now() + PREVIEW_ACCESS_TTL_SECONDS * 1000;
  await env.VOTES.put('interview-preview-access:' + token, JSON.stringify({ email: email, slug: slug, expires: accessExpires }), { expirationTtl: PREVIEW_ACCESS_TTL_SECONDS });
  // The code proves the email is theirs, so they join (if new) and are signed in.
  var joined = false;
  if ((await env.VOTES.get('subscriber:' + email)) === null) {
    await env.VOTES.put('subscriber:' + email, JSON.stringify([]));
    await markSubscriberSince(env, email);
    joined = true;
  }
  await logPreviewOpen(env, email, slug, joined);
  var session = await createSession(env, email);
  return json({ success: true, token: token, expires: accessExpires, joined: joined, session: session, email: email });
}

async function handleInterviewPreviewCheck(request, env) {
  var params = new URL(request.url).searchParams;
  var token = String(params.get('token') || '');
  var slug = previewSlug(params.get('slug'), false);
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token) || !slug) return json({ success: false }, 401);
  var raw = await env.VOTES.get('interview-preview-access:' + token);
  var record = null;
  try { record = raw ? JSON.parse(raw) : null; } catch (e) { record = null; }
  if (!record || record.slug !== slug || !(record.expires > Date.now())) return json({ success: false }, 401);
  if (await previewRevoked(env, record.email, slug)) {
    await env.VOTES.delete('interview-preview-access:' + token);
    return json({ success: false }, 401);
  }
  return json({ success: true, expires: record.expires });
}

async function handleInterviewPreviewAdminList(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  return json({ success: true, opened: await getPreviewList(env, PREVIEW_LOG_KEY), revoked: await getPreviewList(env, PREVIEW_REVOKED_KEY) });
}

// Revokes an email's access to an interview ("*" for all), or restores it.
async function handleInterviewPreviewAdminSave(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var email = previewEmail(body && body.email);
  var slug = previewSlug(body && body.slug, true);
  if (!email) return json({ success: false, message: 'Please enter a valid email' }, 400);
  if (!slug) return json({ success: false, message: 'Choose an interview' }, 400);
  var revoked = await getPreviewList(env, PREVIEW_REVOKED_KEY);
  var rest = revoked.filter(function (entry) { return !(entry.email === email && entry.slug === slug); });
  if (body.action === 'revoke') {
    if (rest.length >= 500) return json({ success: false, message: 'The list is full' }, 400);
    rest.push({ email: email, slug: slug, revoked: new Date().toISOString() });
  } else if (body.action !== 'restore') {
    return json({ success: false, message: 'Unknown action' }, 400);
  }
  await env.VOTES.put(PREVIEW_REVOKED_KEY, JSON.stringify(rest));
  return json({ success: true, opened: await getPreviewList(env, PREVIEW_LOG_KEY), revoked: rest });
}

// Draft, Publish now, or schedule a draft: one commit to data/interviews.json.
// A draft has no publish date ("draft": true), which frees its slot and
// keeps its page behind the preview code (js/interview-gate.js).
async function handleInterviewsAdminAction(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var action = body && body.action;
  if (['draft', 'publish-now', 'schedule'].indexOf(action) === -1) return json({ success: false, message: 'Unknown action' }, 400);
  if (action === 'schedule' && !isValidIsoDay(body.date)) return json({ success: false, message: 'Choose a valid date' }, 400);
  var today = ukDateString(new Date());
  try {
    for (var attempt = 0; attempt < 2; attempt++) {
      var current = await readInterviewsFile(env);
      var iv = current.file.interviews.find(function (i) { return i.url === body.url; });
      if (!iv) throw new Error('No interview with the page ' + body.url + ', reload the page');
      if ((iv.publish || '') !== ((body.from && body.from.publish) || '')) {
        throw new Error(iv.name + ' was changed somewhere else since you loaded the page, reload and try again');
      }
      var line;
      if (action === 'draft') {
        if (!iv.publish) throw new Error(iv.name + ' is already a draft');
        if (iv.publish <= today) throw new Error(iv.name + ' is already published');
        line = iv.name + ' set to draft (was ' + iv.publish + ')';
        delete iv.publish;
        iv.draft = true;
      } else {
        var date = action === 'publish-now' ? today : body.date;
        line = iv.name + (action === 'publish-now' ? ' published now (' + date + ')' : ' scheduled for ' + date);
        iv.publish = date;
        delete iv.draft;
      }
      current.file.interviews.sort(function (a, b) { return (a.publish || '9999') < (b.publish || '9999') ? -1 : (a.publish || '9999') > (b.publish || '9999') ? 1 : 0; });
      var content = btoa(unescape(encodeURIComponent(JSON.stringify(current.file, null, 2) + '\n')));
      var putRes = await fetch(
        'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + INTERVIEWS_PATH,
        {
          method: 'PUT',
          headers: eventsGithubHeaders(env),
          body: JSON.stringify({ message: 'Owner Interviews (admin): ' + line, content: content, sha: current.sha, branch: BASE_BRANCH })
        }
      );
      if (putRes.ok) return json({ success: true, interviews: current.file.interviews, change: line });
      if (putRes.status !== 409 && putRes.status !== 422) throw new Error('Could not save the interviews file (' + putRes.status + ')');
    }
    throw new Error('The interviews file was changed by something else at the same time, please try again');
  } catch (err) {
    return json({ success: false, message: err.message }, 400);
  }
}

// ---------- Event pages ----------
// Every event is an entry in data/event-pages.json, shown at
// event.html?e=<slug> (js/event-page.js). Like Owner Interviews, an entry is a
// draft or has a publish date (UK time), and until it is published its page
// shows only a Coming soon card (js/event-gate.js). Only the admin can open it
// early: Preview on events-admin.html mints a one-time link here (admin key),
// and the page swaps it for a long-lived access token in that browser.
// People the admin shares the link with can ask for a one-time code by email,
// as on Owner Interviews (the code email says it subscribes them). A code
// opens the draft in that browser for 7 days, signs them in, and every
// opening is logged for the admin page, which can revoke an email.
//
// The admin page saves an event's details here. A save is one commit to
// data/event-pages.json (the source of truth, which redeploys the site) and a
// copy in one KV key, so a Preview shows the change straight away instead of
// after the redeploy. Images go to the R2 bucket under events/<slug>/.
// Everything is read with get() only.

var EVENT_PREVIEW_LINK_TTL_SECONDS = 5 * 60;
var EVENT_PREVIEW_ACCESS_TTL_SECONDS = 30 * 24 * 60 * 60;
var EVENT_DRAFT_TTL_SECONDS = 30 * 24 * 60 * 60;
var EVENT_IMAGE_MAX_BYTES = 6 * 1024 * 1024;
var EVENT_VIEWER_ACCESS_TTL_SECONDS = 7 * 24 * 60 * 60;
var EVENT_PREVIEW_LOG_KEY = 'event-preview-log';
var EVENT_PREVIEW_REVOKED_KEY = 'event-preview-revoked';

async function readEventPagesFile(env) {
  var res = await fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + EVENT_PAGES_PATH + '?ref=' + BASE_BRANCH,
    { headers: eventsGithubHeaders(env), cf: { cacheTtl: 0 } }
  );
  if (!res.ok) throw new Error('Could not read the event pages file (' + res.status + ')');
  var data = await res.json();
  var text = decodeURIComponent(escape(atob(data.content.replace(/\n/g, ''))));
  var file = JSON.parse(text);
  if (!Array.isArray(file.events)) file.events = [];
  return { file: file, sha: data.sha };
}

async function writeEventPagesFile(env, current, message) {
  var content = btoa(unescape(encodeURIComponent(JSON.stringify(current.file, null, 2) + '\n')));
  return fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + EVENT_PAGES_PATH,
    {
      method: 'PUT',
      headers: eventsGithubHeaders(env),
      body: JSON.stringify({ message: message, content: content, sha: current.sha, branch: BASE_BRANCH })
    }
  );
}

function eventPageState(ev, today) {
  if (ev.draft || !ev.publish) return 'draft';
  return ev.publish <= today ? 'live' : 'scheduled';
}

function eventSlugOk(value) {
  var slug = String(value || '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,59}$/.test(slug) ? slug : '';
}

async function putEventDraftCopy(env, entry) {
  await env.VOTES.put('event-page-draft:' + entry.slug, JSON.stringify(entry), { expirationTtl: EVENT_DRAFT_TTL_SECONDS });
}

// The admin page reads the list from here rather than the site's copy, which
// lags a minute or two behind a save while the site redeploys.
async function handleEventPagesAdminList(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  try {
    var current = await readEventPagesFile(env);
    return json({ success: true, events: current.file.events });
  } catch (err) {
    return json({ success: false, message: err.message }, 500);
  }
}

// ---- Checking what the admin form sends ----
function evStr(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function evList(value, max) {
  return Array.isArray(value) ? value.slice(0, max) : [];
}
function evImage(value) {
  var v = evStr(value, 400);
  return /^https:\/\/[^\s"'<>]+$/i.test(v) || /^images\/[A-Za-z0-9_\-./]+$/.test(v) ? v : '';
}
function evLink(value) {
  var v = evStr(value, 400);
  return /^https:\/\/[^\s"'<>]+$/i.test(v) ? v : '';
}
function evDay(value) {
  var v = evStr(value, 10);
  return v && isValidIsoDay(v) ? v : '';
}
function evTime(value) {
  var v = evStr(value, 5);
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : '';
}

// Turns the form's fields into the stored shape, or returns { error }.
function cleanEventEntry(input) {
  var slug = eventSlugOk(input && input.slug);
  if (!slug) return { error: 'The web address name can only use letters, numbers and hyphens' };
  var name = evStr(input.name, 100);
  var title = evStr(input.title, 120);
  if (!name) return { error: 'Give the event a name' };
  if (!title) return { error: 'Give the event a title' };
  var startDate = evDay(input.startDate);
  var endDate = evDay(input.endDate);
  if (endDate && startDate && endDate < startDate) return { error: 'The end date is before the start date' };
  var startTime = evTime(input.startTime);
  var endTime = evTime(input.endTime);
  var venue = evStr(input.venue, 120);
  var town = evStr(input.town, 80);
  var w3w = evStr(input.what3words, 80).replace(/^\/*/, '');
  if (w3w && !/^[a-zA-Z]+\.[a-zA-Z]+\.[a-zA-Z]+$/.test(w3w)) return { error: 'what3words needs three words with dots, like starter.minivans.doted' };

  var tickets = input.tickets || {};
  var entry = {
    slug: slug,
    name: name,
    title: title,
    tagline: evStr(input.tagline, 200),
    organisers: evStr(input.organisers, 200),
    kind: evStr(input.kind, 30),
    // The older Facebook-style event (events-manifest.json) this page belongs to, if any.
    manifestId: /^[A-Za-z0-9_-]{1,20}$/.test(evStr(input.manifestId, 20)) ? evStr(input.manifestId, 20) : '',
    startDate: startDate,
    endDate: endDate,
    startTime: startTime,
    endTime: endTime,
    timeNote: evStr(input.timeNote, 120),
    venue: venue,
    town: town,
    address: evStr(input.address, 250),
    what3words: w3w ? '///' + w3w.toLowerCase() : '',
    location: evStr(input.location, 120) || [venue, town].filter(Boolean).join(', '),
    directions: evStr(input.directions, 600),
    venueNotes: evList(input.venueNotes, 8).map(function (n) { return { label: evStr(n && n.label, 30), value: evStr(n && n.value, 150) }; }).filter(function (n) { return n.label && n.value; }),
    image: evImage(input.image),
    heroImage: evImage(input.heroImage),
    poster: evImage(input.poster),
    galleryTitle: evStr(input.galleryTitle, 60),
    gallery: evList(input.gallery, 8).map(function (g) { return { src: evImage(g && g.src), caption: evStr(g && g.caption, 120) }; }).filter(function (g) { return g.src; }),
    description: evList(input.description, 12).map(function (p) { return evStr(p, 1500); }).filter(Boolean),
    highlights: evList(input.highlights, 10).map(function (h) { return evStr(h, 120); }).filter(Boolean),
    steps: evList(input.steps, 8).map(function (s) { return { title: evStr(s && s.title, 200), text: evStr(s && s.text, 500) }; }).filter(function (s) { return s.title || s.text; }),
    entry: evStr(input.entry, 80),
    entryNote: evStr(input.entryNote, 120),
    tickets: {
      intro: evStr(tickets.intro, 300),
      tiers: evList(tickets.tiers, 6).map(function (t) {
        t = t || {};
        return {
          name: evStr(t.name, 60), price: evStr(t.price, 20), per: evStr(t.per, 40), tag: evStr(t.tag, 30),
          includes: evList(t.includes, 10).map(function (i) { return evStr(i, 100); }).filter(Boolean),
          url: evLink(t.url), buttonLabel: evStr(t.buttonLabel, 30), featured: !!t.featured, soldOut: !!t.soldOut, addOn: !!t.addOn
        };
      }).filter(function (t) { return t.name; }),
      notes: evList(tickets.notes, 6).map(function (n) { return { label: evStr(n && n.label, 30), value: evStr(n && n.value, 150) }; }).filter(function (n) { return n.label && n.value; })
    },
    schedule: evList(input.schedule, 20).map(function (s) { return { time: evStr(s && s.time, 20), title: evStr(s && s.title, 100), text: evStr(s && s.text, 300) }; }).filter(function (s) { return s.title; }),
    faq: evList(input.faq, 15).map(function (f) { return { q: evStr(f && f.q, 150), a: evStr(f && f.a, 800) }; }).filter(function (f) { return f.q && f.a; }),
    ctaUrl: evLink(input.ctaUrl),
    ctaLabel: evStr(input.ctaLabel, 40),
    closing: evStr(input.closing, 200)
  };
  // Empty things are left out of the file to keep it readable.
  Object.keys(entry).forEach(function (k) {
    var v = entry[k];
    if (v === '' || (Array.isArray(v) && !v.length)) delete entry[k];
  });
  if (!entry.tickets.tiers.length && !entry.tickets.notes.length && !entry.tickets.intro) delete entry.tickets;
  else Object.keys(entry.tickets).forEach(function (k) { var v = entry.tickets[k]; if (v === '' || (Array.isArray(v) && !v.length)) delete entry.tickets[k]; });
  return { entry: entry };
}

// Save: adds a new event (as a draft) or updates one. The publish state is
// never changed here, only by the actions below.
async function handleEventPagesAdminSave(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var cleaned = cleanEventEntry(body && body.entry);
  if (cleaned.error) return json({ success: false, message: cleaned.error }, 400);
  var entry = cleaned.entry;
  var today = ukDateString(new Date());
  try {
    for (var attempt = 0; attempt < 2; attempt++) {
      var current = await readEventPagesFile(env);
      var idx = current.file.events.findIndex(function (e) { return e.slug === entry.slug; });
      var line;
      if (idx >= 0) {
        var old = current.file.events[idx];
        if (body.isNew) throw new Error('There is already an event called ' + entry.slug + ', choose another web address name');
        if (old.publish) entry.publish = old.publish;
        if (old.draft) entry.draft = true;
        if (old.created) entry.created = old.created;
        current.file.events[idx] = entry;
        line = entry.name + ' saved';
      } else {
        if (!body.isNew) throw new Error('That event no longer exists, reload the page');
        entry.draft = true;
        entry.created = today;
        current.file.events.push(entry);
        line = entry.name + ' created as a draft';
      }
      var putRes = await writeEventPagesFile(env, current, 'Event pages (admin): ' + line);
      if (putRes.ok) {
        await putEventDraftCopy(env, entry);
        return json({ success: true, events: current.file.events, entry: entry, change: line });
      }
      if (putRes.status !== 409 && putRes.status !== 422) throw new Error('Could not save the event pages file (' + putRes.status + ')');
    }
    throw new Error('The event pages file was changed by something else at the same time, please try again');
  } catch (err) {
    return json({ success: false, message: err.message }, 400);
  }
}

async function handleEventPagesAdminAction(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var action = body && body.action;
  var slug = eventSlugOk(body && body.slug);
  if (!slug) return json({ success: false, message: 'Invalid event' }, 400);
  if (['draft', 'publish-now', 'schedule', 'delete'].indexOf(action) === -1) return json({ success: false, message: 'Unknown action' }, 400);
  if (action === 'schedule' && !isValidIsoDay(body.date)) return json({ success: false, message: 'Choose a valid date' }, 400);
  var today = ukDateString(new Date());
  if (action === 'schedule' && body.date <= today) return json({ success: false, message: 'Choose a date after today, or use Publish now' }, 400);
  try {
    for (var attempt = 0; attempt < 2; attempt++) {
      var current = await readEventPagesFile(env);
      var idx = current.file.events.findIndex(function (e) { return e.slug === slug; });
      if (idx < 0) throw new Error('No event ' + slug + ', reload the page');
      var ev = current.file.events[idx];
      var from = body.from || {};
      if ((ev.publish || '') !== (from.publish || '') || !!ev.draft !== !!from.draft) {
        throw new Error(ev.name + ' was changed somewhere else since you loaded the page, reload and try again');
      }
      var state = eventPageState(ev, today);
      var line;
      if (action === 'delete') {
        if (state === 'live') throw new Error(ev.name + ' is live. Move it to draft before deleting it');
        line = ev.name + ' deleted';
        current.file.events.splice(idx, 1);
      } else if (action === 'draft') {
        if (state === 'draft') throw new Error(ev.name + ' is already a draft');
        line = ev.name + ' set to draft (was ' + ev.publish + ')';
        delete ev.publish;
        ev.draft = true;
      } else if (action === 'publish-now') {
        if (state === 'live') throw new Error(ev.name + ' is already live');
        line = ev.name + ' published now (' + today + ')';
        ev.publish = today;
        delete ev.draft;
      } else {
        line = ev.name + ' scheduled for ' + body.date;
        ev.publish = body.date;
        delete ev.draft;
      }
      var putRes = await writeEventPagesFile(env, current, 'Event pages (admin): ' + line);
      if (putRes.ok) {
        if (action === 'delete') await env.VOTES.delete('event-page-draft:' + slug);
        else await putEventDraftCopy(env, ev);
        return json({ success: true, events: current.file.events, change: line });
      }
      if (putRes.status !== 409 && putRes.status !== 422) throw new Error('Could not save the event pages file (' + putRes.status + ')');
    }
    throw new Error('The event pages file was changed by something else at the same time, please try again');
  } catch (err) {
    return json({ success: false, message: err.message }, 400);
  }
}

// Image upload from the admin form: the body is the image itself. It goes to
// the R2 bucket at events/<slug>/<random>.<ext> and the public address comes
// back. The admin page shrinks photos first, so this is a safety limit.
async function handleEventPagesImage(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var slug = eventSlugOk(new URL(request.url).searchParams.get('slug'));
  if (!slug) return json({ success: false, message: 'Save the event name and web address first' }, 400);
  var bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) return json({ success: false, message: 'No image received' }, 400);
  if (bytes.length > EVENT_IMAGE_MAX_BYTES) return json({ success: false, message: 'That image is over 6MB, please use a smaller one' }, 400);
  var type = '';
  var ext = '';
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) { type = 'image/jpeg'; ext = 'jpg'; }
  else if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) { type = 'image/png'; ext = 'png'; }
  else if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) { type = 'image/webp'; ext = 'webp'; }
  if (!type) return json({ success: false, message: 'Images need to be JPEG, PNG or WebP' }, 400);
  var name = 'events/' + slug + '/' + randomToken().slice(0, 16) + '.' + ext;
  await env.GALLERY_BUCKET.put(name, bytes, { httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' } });
  return json({ success: true, url: GALLERY_PUBLIC_BASE_URL + '/' + name });
}

// Admin page's Preview button: a one-time link token for one event.
async function handleEventPreviewMint(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var slug = eventSlugOk(body && body.slug);
  if (!slug) return json({ success: false, message: 'Invalid event' }, 400);
  var token = randomToken();
  await env.VOTES.put('event-preview-link:' + token, JSON.stringify({ slug: slug }), { expirationTtl: EVENT_PREVIEW_LINK_TTL_SECONDS });
  return json({ success: true, token: token });
}

function eventPreviewCodeKey(email, slug) {
  return 'event-preview-code:' + slug + ':' + email;
}

async function eventPreviewRevoked(env, email, slug) {
  var revoked = await getPreviewList(env, EVENT_PREVIEW_REVOKED_KEY);
  return revoked.some(function (entry) { return entry.email === email && (entry.slug === '*' || entry.slug === slug); });
}

// One row per email and event: when first and last opened, how often.
async function logEventPreviewOpen(env, email, slug, joined) {
  var log = await getPreviewList(env, EVENT_PREVIEW_LOG_KEY);
  var now = new Date().toISOString();
  var row = null;
  log.forEach(function (entry) { if (entry.email === email && entry.slug === slug) row = entry; });
  if (row) {
    row.lastOpened = now;
    row.opens = (row.opens || 1) + 1;
  } else {
    log.push({ email: email, slug: slug, firstOpened: now, lastOpened: now, opens: 1, joined: !!joined });
  }
  log.sort(function (a, b) { return a.lastOpened < b.lastOpened ? 1 : -1; });
  await env.VOTES.put(EVENT_PREVIEW_LOG_KEY, JSON.stringify(log.slice(0, PREVIEW_LOG_MAX)));
}

// A real event: the saved copy, or failing that the file in the repo.
async function eventExists(env, slug) {
  if ((await env.VOTES.get('event-page-draft:' + slug)) !== null) return true;
  try {
    var current = await readEventPagesFile(env);
    return current.file.events.some(function (e) { return e.slug === slug; });
  } catch (err) {
    return false;
  }
}

var EVENT_LINK_FAILED = 'That link has expired or has already been used. Enter your email for a new code.';

// Someone the admin shared the link with asks for a code by email.
async function handleEventPreviewRequest(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var email = previewEmail(body && body.email);
  var slug = eventSlugOk(body && body.slug);
  if (!email) return json({ success: false, message: 'Please enter a valid email' }, 400);
  if (!slug) return json({ success: false, message: 'Invalid event' }, 400);
  var reply = json({ success: true, message: "We've sent a 6-digit code to " + email + ". It lasts 15 minutes. Check your junk folder if it hasn't arrived." });

  var ipKey = 'event-preview-ip:' + getClientIp(request);
  var ipCount = parseInt(await env.VOTES.get(ipKey), 10) || 0;
  if (ipCount >= PREVIEW_REQUESTS_PER_IP_PER_HOUR) {
    return json({ success: false, message: 'Too many attempts, please try again in an hour.' }, 429);
  }
  await env.VOTES.put(ipKey, String(ipCount + 1), { expirationTtl: 3600 });

  if (await eventPreviewRevoked(env, email, slug)) {
    return json({ success: false, message: "This email can't preview this event. It will be here once it is published." }, 403);
  }
  var cooldownKey = 'event-preview-cooldown:' + slug + ':' + email;
  if ((await env.VOTES.get(cooldownKey)) !== null) return reply;
  await env.VOTES.put(cooldownKey, '1', { expirationTtl: 60 });
  // Nothing is sent for an event that does not exist.
  if (!(await eventExists(env, slug))) return reply;

  var code = signInCode();
  var expires = Math.floor(Date.now() / 1000) + PREVIEW_CODE_TTL_SECONDS;
  var linkToken = randomToken();
  await env.VOTES.put(eventPreviewCodeKey(email, slug), JSON.stringify({ code: code, tries: 0, link: linkToken }), { expiration: expires, metadata: { expires: expires } });
  await env.VOTES.put('event-preview-link:' + linkToken, JSON.stringify({ email: email, slug: slug }), { expiration: expires });
  try {
    var isMember = (await env.VOTES.get('subscriber:' + email)) !== null;
    var subject = 'MT3UK event preview: your code is ' + code;
    var text = 'Here is your code to preview an MT3UK event page before it is published:\n\n' + code +
      '\n\nOr tap this link to open it straight away:\n\n' + MY_BUILDS_SITE_URL + '/event.html?e=' + slug + '&preview=' + linkToken +
      '\n\nThe code and link expire in 15 minutes and work once. The event page then stays open in that browser for 7 days.' +
      (isMember ? '' :
        '\n\nUsing this code also subscribes you to MT3UK (it\'s free) with this email address. You\'ll be signed in, so you can like and comment on member builds and Owner Interviews, and add your own car in My Garage whenever you like. You can stop emails or unsubscribe any time from your Profile: ' + PROFILE_URL + '#unsubscribe') +
      '\n\nPlease don\'t share the event page until it is published. If you did not ask for this code, you can ignore this email.';
    await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, email, rawEmail(MY_BUILDS_FROM_EMAIL, email, subject, text)));
  } catch (err) {
    console.log('Event preview email failed:', err.message);
  }
  return reply;
}

async function handleEventPreviewVerify(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var email = previewEmail(body && body.email);
  var slug = eventSlugOk(body && body.slug);
  var code = String((body && body.code) || '').replace(/\D/g, '');
  var failed = json({ success: false, message: 'That code is not right or has expired. Check the latest email, or send a new code.' }, 400);
  if (!email || !slug || code.length !== 6) return failed;

  var key = eventPreviewCodeKey(email, slug);
  var meta = await env.VOTES.getWithMetadata(key);
  var record = null;
  try { record = meta.value ? JSON.parse(meta.value) : null; } catch (e) { record = null; }
  if (!record) return failed;
  if (record.code !== code) {
    record.tries = (record.tries || 0) + 1;
    var expires = (meta.metadata && meta.metadata.expires) || 0;
    if (record.tries >= MAX_SIGN_IN_CODE_TRIES || expires < Math.floor(Date.now() / 1000) + 60) {
      await env.VOTES.delete(key);
    } else {
      await env.VOTES.put(key, JSON.stringify(record), { expiration: expires, metadata: { expires: expires } });
    }
    return failed;
  }
  await env.VOTES.delete(key);
  if (record.link) await env.VOTES.delete('event-preview-link:' + record.link);
  return grantEventViewer(env, email, slug, failed);
}

// Opens the event for 7 days, joins and signs in the email, and logs it.
async function grantEventViewer(env, email, slug, failed) {
  if (await eventPreviewRevoked(env, email, slug)) return failed;
  var token = randomToken();
  var expires = Date.now() + EVENT_VIEWER_ACCESS_TTL_SECONDS * 1000;
  await env.VOTES.put('event-preview-access:' + token, JSON.stringify({ slug: slug, email: email, expires: expires }), { expirationTtl: EVENT_VIEWER_ACCESS_TTL_SECONDS });
  var joined = false;
  if ((await env.VOTES.get('subscriber:' + email)) === null) {
    await env.VOTES.put('subscriber:' + email, JSON.stringify([]));
    await markSubscriberSince(env, email);
    joined = true;
  }
  await logEventPreviewOpen(env, email, slug, joined);
  var session = await createSession(env, email);
  return json({ success: true, token: token, expires: expires, joined: joined, session: session, email: email });
}

// The event page swaps a one-time link for a long-lived access token. The
// link is either the admin's (from Preview) or a shared viewer's (from the
// code email, which carries their email).
async function handleEventPreviewLink(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var slug = eventSlugOk(body && body.slug);
  var linkToken = String((body && body.token) || '');
  var failed = json({ success: false, message: EVENT_LINK_FAILED }, 400);
  if (!slug || !/^[A-Za-z0-9_-]{16,128}$/.test(linkToken)) return failed;
  var raw = await env.VOTES.get('event-preview-link:' + linkToken);
  var link = null;
  try { link = raw ? JSON.parse(raw) : null; } catch (e) { link = null; }
  if (!link || link.slug !== slug) return failed;
  await env.VOTES.delete('event-preview-link:' + linkToken);
  if (link.email) {
    await env.VOTES.delete(eventPreviewCodeKey(link.email, slug));
    return grantEventViewer(env, link.email, slug, failed);
  }
  var token = randomToken();
  var expires = Date.now() + EVENT_PREVIEW_ACCESS_TTL_SECONDS * 1000;
  await env.VOTES.put('event-preview-access:' + token, JSON.stringify({ slug: slug, expires: expires }), { expirationTtl: EVENT_PREVIEW_ACCESS_TTL_SECONDS });
  return json({ success: true, token: token, expires: expires });
}

async function eventPreviewRecord(env, token, slug) {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token) || !slug) return null;
  var raw = await env.VOTES.get('event-preview-access:' + token);
  var record = null;
  try { record = raw ? JSON.parse(raw) : null; } catch (e) { record = null; }
  if (!record || record.slug !== slug || !(record.expires > Date.now())) return null;
  // A revoked email loses its preview straight away.
  if (record.email && (await eventPreviewRevoked(env, record.email, slug))) {
    await env.VOTES.delete('event-preview-access:' + token);
    return null;
  }
  return record;
}

async function handleEventPreviewCheck(request, env) {
  var params = new URL(request.url).searchParams;
  var record = await eventPreviewRecord(env, String(params.get('token') || ''), eventSlugOk(params.get('slug')));
  if (!record) return json({ success: false }, 401);
  return json({ success: true, expires: record.expires, admin: !record.email });
}

// Admin page: who has opened an event with a code, and Revoke or Restore.
async function handleEventPreviewAdminList(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  return json({ success: true, opened: await getPreviewList(env, EVENT_PREVIEW_LOG_KEY), revoked: await getPreviewList(env, EVENT_PREVIEW_REVOKED_KEY) });
}

async function handleEventPreviewAdminSave(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var email = previewEmail(body && body.email);
  var slug = previewSlug(body && body.slug, true);
  if (!email) return json({ success: false, message: 'Please enter a valid email' }, 400);
  if (!slug) return json({ success: false, message: 'Choose an event' }, 400);
  var revoked = await getPreviewList(env, EVENT_PREVIEW_REVOKED_KEY);
  var rest = revoked.filter(function (entry) { return !(entry.email === email && entry.slug === slug); });
  if (body.action === 'revoke') {
    if (rest.length >= 500) return json({ success: false, message: 'The list is full' }, 400);
    rest.push({ email: email, slug: slug, revoked: new Date().toISOString() });
  } else if (body.action !== 'restore') {
    return json({ success: false, message: 'Unknown action' }, 400);
  }
  await env.VOTES.put(EVENT_PREVIEW_REVOKED_KEY, JSON.stringify(rest));
  return json({ success: true, opened: await getPreviewList(env, EVENT_PREVIEW_LOG_KEY), revoked: rest });
}

// The newest saved copy of an event, for the admin's preview only.
async function handleEventPreviewContent(request, env) {
  var params = new URL(request.url).searchParams;
  var slug = eventSlugOk(params.get('slug'));
  var record = await eventPreviewRecord(env, String(params.get('token') || ''), slug);
  if (!record) return json({ success: false }, 401);
  var raw = await env.VOTES.get('event-page-draft:' + slug);
  var entry = null;
  try { entry = raw ? JSON.parse(raw) : null; } catch (e) { entry = null; }
  return json({ success: true, entry: entry });
}

// ---------- Admin viewer and member sessions for previews ----------
// The admin pages leave a long-lived "admin viewer" token in the admin's
// browser (minted with the admin key), so the event and interview gates open
// for the admin without waiting for a Preview or an emailed link. The token
// is tied to the current admin key, so changing the key ends every one.
// Anyone else uses an emailed code, or a passkey (or an existing sign-in),
// which proves they are an MT3UK member just as a code proves their email.

var ADMIN_VIEWER_TTL_SECONDS = 30 * 24 * 60 * 60;

async function adminKeyStamp(env) {
  var hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('admin-viewer:' + env.ADMIN_KEY));
  return Array.from(new Uint8Array(hash)).slice(0, 8).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}

async function handleAdminViewerToken(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var token = randomToken();
  var expires = Date.now() + ADMIN_VIEWER_TTL_SECONDS * 1000;
  await env.VOTES.put('admin-viewer:' + token, JSON.stringify({ k: await adminKeyStamp(env), expires: expires }), { expirationTtl: ADMIN_VIEWER_TTL_SECONDS });
  return json({ success: true, token: token, expires: expires });
}

async function handleAdminViewerCheck(request, env) {
  var token = String(new URL(request.url).searchParams.get('token') || '');
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token) || !env.ADMIN_KEY) return json({ success: false }, 401);
  var raw = await env.VOTES.get('admin-viewer:' + token);
  var record = null;
  try { record = raw ? JSON.parse(raw) : null; } catch (e) { record = null; }
  if (!record || !(record.expires > Date.now()) || record.k !== (await adminKeyStamp(env))) return json({ success: false }, 401);
  return json({ success: true, expires: record.expires });
}

// A signed-in member (for example just signed in with a passkey) opens an
// event preview. The sign-in proves the email, like a code does.
async function handleEventPreviewSession(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var slug = eventSlugOk(body && body.slug);
  if (!slug) return json({ success: false, message: 'Invalid event' }, 400);
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  if (!(await eventExists(env, slug))) return json({ success: false, message: 'That event page is not available' }, 404);
  return grantEventViewer(env, email, slug, json({ success: false, message: "This email can't preview this event. It will be here once it is published." }, 403));
}

async function handleInterviewPreviewSession(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var slug = previewSlug(body && body.slug, false);
  if (!slug) return json({ success: false, message: 'Invalid interview' }, 400);
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  return grantPreview(env, email, slug, json({ success: false, message: "This email can't preview this interview. It will be here on its publish date." }, 403));
}

var DIGEST_MANUAL_COOLDOWN_SECONDS = 120;

async function handleAdminSendDigest(request, env) {
  var key = new URL(request.url).searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }
  if (!SUBSCRIBERS_DIGEST_ENABLED) {
    return json({ success: false, message: 'Digest is currently disabled (kill switch).' }, 503);
  }

  // Guards against repeated/duplicate calls (e.g. a client retrying or a
  // double-tap) firing more than one email in quick succession.
  var cooldownKey = 'subscribers-digest-manual-cooldown';
  if (await env.VOTES.get(cooldownKey)) {
    return json({ success: false, message: 'Already sent in the last ' + DIGEST_MANUAL_COOLDOWN_SECONDS + 's, skipped to avoid a duplicate.' }, 429);
  }
  await env.VOTES.put(cooldownKey, '1', { expirationTtl: DIGEST_MANUAL_COOLDOWN_SECONDS });

  await sendSubscribersDigest(env);
  return json({ success: true });
}

async function handleVotesAll(request, env) {
  var key = new URL(request.url).searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var todayStr = voteWeekString(new Date());
  var prefix = 'votes:' + todayStr + ':';
  var list = await env.VOTES.list({ prefix: prefix });

  var results = await Promise.all(list.keys.map(async function (k) {
    var count = parseInt((await env.VOTES.get(k.name)) || '0', 10);
    return { file: k.name.slice(prefix.length), votes: count };
  }));

  results.sort(function (a, b) { return b.votes - a.votes; });

  return json({ success: true, date: todayStr, results: results });
}

async function handleVoteDelete(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var file = url.searchParams.get('file');
  if (!file) {
    return json({ success: false, message: 'file is required' }, 400);
  }

  var todayStr = voteWeekString(new Date());
  await env.VOTES.delete('votes:' + todayStr + ':' + file);

  return json({ success: true, date: todayStr, deleted: file });
}

async function handleVoteSet(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var file = url.searchParams.get('file');
  if (!file) {
    return json({ success: false, message: 'file is required' }, 400);
  }

  var count = parseInt(url.searchParams.get('count'), 10);
  if (isNaN(count) || count < 0) {
    return json({ success: false, message: 'count must be a non-negative integer' }, 400);
  }

  var todayStr = voteWeekString(new Date());
  await env.VOTES.put('votes:' + todayStr + ':' + file, String(count), { expirationTtl: VOTE_TTL_SECONDS });

  return json({ success: true, date: todayStr, file: file, votes: count });
}

async function handleVotersList(request, env) {
  var key = new URL(request.url).searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var todayStr = voteWeekString(new Date());
  var prefix = 'voter-meta:' + todayStr + ':';
  var list = await env.VOTES.list({ prefix: prefix });

  var results = await Promise.all(list.keys.map(async function (k) {
    var raw = await env.VOTES.get(k.name);
    var meta = null;
    try { meta = JSON.parse(raw); } catch (e) {}
    return {
      ip: k.name.slice(prefix.length).split('#')[0],
      file: meta && meta.file,
      asn: meta && meta.asn,
      isp: meta && meta.isp,
      country: meta && meta.country,
      votedAt: meta && meta.ts ? new Date(meta.ts).toISOString() : null
    };
  }));

  results.sort(function (a, b) { return (a.votedAt || '').localeCompare(b.votedAt || ''); });

  return json({ success: true, date: todayStr, voters: results });
}

var VOTES_CACHE_SECONDS = 20;
var LIKES_CACHE_SECONDS = 30;

// Vote/like counts are the same for every visitor, so they're cached at the
// edge (Cache API, not KV) for a short window. This is what actually reads
// KV; everything else in this file just serves the cached JSON. Keeping the
// window short (seconds) means counts still feel live while cutting the KV
// read/list volume roughly in proportion to (window / time-between-requests),
// which is what was pushing the account toward the Workers KV free tier cap.
async function getVoteCounts(env, ctx, todayStr, files) {
  var cacheKey = new Request('https://mt3uk-cache.internal/votes-agg/' + todayStr);
  var cache = caches.default;
  var cached = await cache.match(cacheKey);
  if (cached) return cached.json();

  var counts = {};
  await Promise.all(files.map(async function (f) {
    var c = await env.VOTES.get('votes:' + todayStr + ':' + f);
    counts[f] = c ? parseInt(c, 10) : 0;
  }));

  var response = new Response(JSON.stringify(counts), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=' + VOTES_CACHE_SECONDS }
  });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return counts;
}

// Which build a member has voted for this week.
function memberVoteKey(weekStr, email) {
  return 'voter-member:' + weekStr + ':' + String(email).toLowerCase();
}

async function handleVotesGet(request, env, ctx) {
  var manifest = await getLiveGalleryEntries(env, ctx);
  var todayStr = voteWeekString(new Date());
  var candidates = votingCandidates(manifest, todayStr);
  var voterId = getVoterId(request);

  // Voting is for signed-in members, one vote each a week.
  var sessionEmail = await resolveSession(request, env);
  var votedFile = sessionEmail ? await env.VOTES.get(memberVoteKey(todayStr, sessionEmail)) : null;

  var counts = await getVoteCounts(env, ctx, todayStr, candidates.map(function (p) { return p.file; }));
  var viewer = sessionEmail ? await ownerKey(sessionEmail) : null;
  var results = candidates.map(function (p) {
    var result = {
      file: p.file,
      caption: p.caption || '',
      votes: counts[p.file] || 0,
      mods: p.mods || []
    };
    if (viewer && p.owner === viewer) result.mine = true;
    return result;
  });

  return json({
    success: true,
    voterId: voterId,
    voted: votedFile || null,
    candidates: results
  });
}

async function handleVotePost(request, env, ctx) {
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var file = ((body && body.file) || '').toString();
  if (!file) {
    return json({ success: false, message: 'file is required' }, 400);
  }

  var manifest = await getLiveGalleryEntries(env, ctx);
  var todayStr = voteWeekString(new Date());
  var candidates = votingCandidates(manifest, todayStr);
  var candidate = candidates.filter(function (p) { return p.file === file; })[0];
  if (!candidate) {
    return json({ success: false, message: 'That photo is not open for voting' }, 400);
  }
  // Voting is for signed-in members, one vote each a week (like likes and
  // comments).
  var sessionEmail = await resolveSession(request, env);
  if (!sessionEmail) return signInRequired('Sign in to vote.');
  var viewer = await ownerKey(sessionEmail);
  if (candidate.owner === viewer) {
    return json({ success: false, message: 'You can only vote for other members\u2019 builds.' }, 403);
  }

  var voterId = getVoterId(request);
  var ip = getClientIp(request);
  var memberKey = memberVoteKey(todayStr, sessionEmail);
  var previousVote = await env.VOTES.get(memberKey);
  // A vote this device made before voting needed a sign-in moves rather
  // than counting twice. It's used once, then forgotten, so a second member
  // on the same phone doesn't move it again.
  var deviceKey = 'voter:' + todayStr + ':' + voterId;
  var anonymousVote = previousVote ? null : await env.VOTES.get(deviceKey);
  if (anonymousVote) previousVote = anonymousVote;

  if (previousVote !== file) {
    if (previousVote) {
      var prevCountKey = 'votes:' + todayStr + ':' + previousVote;
      var prevCount = parseInt((await env.VOTES.get(prevCountKey)) || '0', 10);
      await env.VOTES.put(prevCountKey, String(Math.max(0, prevCount - 1)), { expirationTtl: VOTE_TTL_SECONDS });
    }
    var countKey = 'votes:' + todayStr + ':' + file;
    var count = parseInt((await env.VOTES.get(countKey)) || '0', 10);
    await env.VOTES.put(countKey, String(count + 1), { expirationTtl: VOTE_TTL_SECONDS });
    await env.VOTES.put(memberKey, file, { expirationTtl: VOTE_TTL_SECONDS });

    var cf = request.cf || {};
    var meta = {
      file: file,
      asn: cf.asn || null,
      isp: cf.asOrganization || null,
      country: cf.country || null,
      ts: Date.now()
    };
    // One record per member (a household can share an IP address).
    await env.VOTES.put('voter-meta:' + todayStr + ':' + ip + '#' + viewer, JSON.stringify(meta), { expirationTtl: VOTE_TTL_SECONDS });
  }

  if (anonymousVote) {
    // Now kept as this member's vote.
    if (anonymousVote === file) await env.VOTES.put(memberKey, file, { expirationTtl: VOTE_TTL_SECONDS });
    await env.VOTES.delete(deviceKey);
  }

  var results = await Promise.all(candidates.map(async function (p) {
    var c = await env.VOTES.get('votes:' + todayStr + ':' + p.file);
    var result = { file: p.file, caption: p.caption || '', votes: c ? parseInt(c, 10) : 0, mods: p.mods || [] };
    if (viewer && p.owner === viewer) result.mine = true;
    return result;
  }));

  return json({ success: true, voterId: voterId, voted: file, candidates: results });
}

async function getLikesAggregate(env, ctx) {
  var cacheKey = new Request('https://mt3uk-cache.internal/likes-agg');
  var cache = caches.default;
  var cached = await cache.match(cacheKey);
  if (cached) return cached.json();

  var likesList = await env.VOTES.list({ prefix: 'likes:' });
  var likes = {};
  await Promise.all(likesList.keys.map(async function (k) {
    var count = await env.VOTES.get(k.name);
    likes[k.name.slice('likes:'.length)] = count ? parseInt(count, 10) : 0;
  }));

  var response = new Response(JSON.stringify(likes), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=' + LIKES_CACHE_SECONDS }
  });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return likes;
}

async function getCommentCountsAggregate(env, ctx) {
  var cacheKey = new Request('https://mt3uk-cache.internal/comment-counts-agg');
  var cache = caches.default;
  var cached = await cache.match(cacheKey);
  if (cached) return cached.json();

  var commentsList = await env.VOTES.list({ prefix: 'comments:' });
  var counts = {};
  await Promise.all(commentsList.keys.map(async function (k) {
    var file = k.name.slice('comments:'.length);
    var comments = await getComments(env, file);
    var visible = comments.filter(function (c) { return !c.hidden; });
    if (visible.length) counts[file] = visible.length;
  }));

  var response = new Response(JSON.stringify(counts), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=' + LIKES_CACHE_SECONDS }
  });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return counts;
}

async function handleCommentCountsGet(request, env, ctx) {
  var counts = await getCommentCountsAggregate(env, ctx);
  return json({ success: true, counts: counts });
}

// Photo likes, comment likes and comment reports need a signed-in member.
// They are recorded against "m:<email>" in the same keys anonymous voter
// ids used before, so older anonymous likes still count.
function memberActorId(email) {
  return 'm:' + email;
}

function signInRequired(message) {
  return json({ success: false, signIn: true, message: message }, 401);
}

async function getLikerFiles(env, voterId) {
  var raw = await env.VOTES.get('liker-files:' + voterId);
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

async function handleLikesGet(request, env, ctx) {
  var voterId = getVoterId(request);
  var likes = await getLikesAggregate(env, ctx);

  // A single JSON-array key per member (one KV get) rather than a list()
  // call, since this runs on every homepage visit and Workers KV's free tier
  // caps list operations far lower than reads. Signed-out visitors have
  // liked nothing.
  var memberEmail = await resolveSession(request, env);
  var liked = memberEmail ? await getLikerFiles(env, memberActorId(memberEmail)) : [];

  return json({ success: true, voterId: voterId, likes: likes, liked: liked });
}

async function handleLikePost(request, env, ctx) {
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var file = ((body && body.file) || '').toString();
  if (!file) {
    return json({ success: false, message: 'file is required' }, 400);
  }

  var likerEmail = await resolveSession(request, env);
  if (!likerEmail) return signInRequired('Sign in to like photos.');

  var manifest = await getLiveGalleryEntries(env, ctx);
  var isKnown = manifest.some(function (p) { return p.file === file; });
  if (!isKnown) {
    return json({ success: false, message: 'Unknown photo' }, 400);
  }

  var voterId = memberActorId(likerEmail);
  var countKey = 'likes:' + file;
  var likerFiles = await getLikerFiles(env, voterId);
  var idx = likerFiles.indexOf(file);
  var count = parseInt((await env.VOTES.get(countKey)) || '0', 10);

  var liked;
  if (idx !== -1) {
    likerFiles.splice(idx, 1);
    count = Math.max(0, count - 1);
    liked = false;
  } else {
    likerFiles.push(file);
    count = count + 1;
    liked = true;
  }
  await env.VOTES.put('liker-files:' + voterId, JSON.stringify(likerFiles));
  await env.VOTES.put(countKey, String(count));
  await updatePhotoLikers(env, file, likerEmail, liked);

  if (liked && ctx && ctx.waitUntil) {
    var likedEntry = manifest.filter(function (p) { return p.file === file; })[0];
    ctx.waitUntil(sendLikeAlert(env, file, voterId, likedEntry && likedEntry.caption, likerEmail).catch(function (err) {
      console.log('Like alert failed:', err.message);
    }));
  }

  return json({ success: true, file: file, liked: liked, count: count });
}

// Who liked each photo, newest first, for the "Liked by" sheet on the reel:
// one JSON key per photo (likers:<file>) holding each member's email, the
// name they had when they liked it, and when. Emails never leave the
// worker. Likes from before sign-in was needed aren't in it, so the sheet
// shows those as a count.
var MAX_LIKERS_PER_PHOTO = 500;

async function getPhotoLikers(env, file) {
  var raw = await env.VOTES.get('likers:' + file);
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

async function updatePhotoLikers(env, file, email, liked) {
  var likers = (await getPhotoLikers(env, file)).filter(function (l) { return l.email !== email; });
  if (liked) {
    likers.unshift({ email: email, name: await publicNameFor(env, email), at: new Date().toISOString() });
    likers = likers.slice(0, MAX_LIKERS_PER_PHOTO);
  }
  await env.VOTES.put('likers:' + file, JSON.stringify(likers));
}

async function handleLikersGet(request, env) {
  var file = (new URL(request.url).searchParams.get('file') || '').toString();
  if (!file) return json({ success: false, message: 'file is required' }, 400);
  var likers = await getPhotoLikers(env, file);
  var count = parseInt((await env.VOTES.get('likes:' + file)) || '0', 10) || 0;
  return json({
    success: true,
    count: Math.max(count, likers.length),
    likers: likers.map(function (l) { return { name: l.name, at: l.at }; }),
    earlier: Math.max(0, count - likers.length)
  });
}

// Tells a photo's owner their build was liked: an entry in their My Garage
// notifications, and a push alert if they have push notifications on. A
// signed-in liker is named, anyone else shows as "Someone". Each visitor
// triggers at most one alert per photo in LIKE_ALERT_TTL_SECONDS, so liking
// and unliking can't spam it, and liking your own photo sends nothing.
var LIKE_ALERT_TTL_SECONDS = 30 * 24 * 60 * 60;

async function sendLikeAlert(env, file, voterId, caption, likerEmail) {
  var sidecar = null;
  try {
    var obj = await env.GALLERY_BUCKET.get('gallery/' + file + '.json');
    if (obj) sidecar = await obj.json();
  } catch (e) {}
  var ownerEmail = await sidecarOwnerEmail(env, file, sidecar);
  if (!ownerEmail || ownerEmail === likerEmail) return;
  var onceKey = 'like-alert:' + file + ':' + voterId;
  if (await env.VOTES.get(onceKey)) return;
  await env.VOTES.put(onceKey, '1', { expirationTtl: LIKE_ALERT_TTL_SECONDS });
  var likerName = likerEmail ? publicName(await getProfileRecord(env, likerEmail)) : '';
  var name = String(caption || '').toLowerCase().replace(/(^|\s)([a-z])/g, function (m, sp, c) { return sp + c.toUpperCase(); });
  await addNotification(env, ownerEmail, {
    type: 'like',
    file: file,
    fromName: likerName || 'Someone',
    text: 'Liked your photo' + (name ? ' of ' + name : '') + '.',
    createdAt: new Date().toISOString()
  });
  await sendPushToMember(env, ownerEmail, {
    title: (likerName || 'Someone') + ' liked your build',
    body: name ? name + ' got a new like.' : 'Your build got a new like.',
    url: commentAlertUrl(file, null)
  });
}

function displayNameFromEmail(email) {
  var local = email.split('@')[0] || 'guest';
  local = local.replace(/[._+-]+/g, ' ').replace(/[^a-zA-Z0-9 ]/g, '').trim();
  if (!local) return 'Guest';
  return local.split(' ').filter(Boolean).map(function (part) {
    return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
  }).join(' ').slice(0, 40);
}

function moderateCommentText(text) {
  var lower = text.toLowerCase();
  for (var i = 0; i < COMMENT_PROFANITY_WORDS.length; i++) {
    var word = COMMENT_PROFANITY_WORDS[i];
    if (new RegExp('\\b' + word + '\\b', 'i').test(lower)) {
      return { ok: false, message: 'Please keep comments free of inappropriate language.' };
    }
  }

  var urlCount = (text.match(/https?:\/\//gi) || []).length;
  if (urlCount > 1) {
    return { ok: false, message: 'Comment looks like spam (too many links).' };
  }
  if (/(.)\1{6,}/.test(text)) {
    return { ok: false, message: 'Comment looks like spam.' };
  }
  var letters = text.replace(/[^a-zA-Z]/g, '');
  if (letters.length > 15) {
    var upper = letters.replace(/[^A-Z]/g, '');
    if (upper.length / letters.length > 0.8) {
      return { ok: false, message: 'Please avoid writing in all caps.' };
    }
  }

  return { ok: true };
}

async function getComments(env, file) {
  var raw = await env.VOTES.get('comments:' + file);
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

async function saveComments(env, file, comments) {
  await env.VOTES.put('comments:' + file, JSON.stringify(comments));
}

// Owner Interviews: comment threads are keyed "interview:<slug>" (e.g.
// interview:richard for blog-richard.html). A thread only accepts comments
// once that interview is listed in the site's data/interviews.json and its
// publish date (UK) has arrived, so nobody can open arbitrary threads.
var INTERVIEWS_URL = MY_BUILDS_SITE_URL + '/data/interviews.json';

function isInterviewThread(file) {
  return /^interview:[a-z0-9-]{1,40}$/.test(file);
}

async function getPublishedInterview(file) {
  var slug = file.slice('interview:'.length);
  try {
    var res = await fetch(INTERVIEWS_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!res.ok) return null;
    var data = await res.json();
    var list = (data && data.interviews) || [];
    var today = ukDateString(new Date());
    return list.find(function (i) {
      return i && i.url === 'blog-' + slug + '.html' && i.publish && i.publish <= today;
    }) || null;
  } catch (e) {
    return null;
  }
}

function publicComment(c, likedIds, viewerEmail) {
  return {
    id: c.id,
    parentId: c.parentId || null,
    name: c.name,
    text: c.text,
    createdAt: c.createdAt,
    likes: c.likes || 0,
    liked: likedIds.indexOf(c.id) !== -1,
    mine: !!viewerEmail && c.email === viewerEmail
  };
}

async function getCommentLikerIds(env, voterId) {
  var raw = await env.VOTES.get('comment-likes:' + voterId);
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

async function handleCommentsGet(request, env, ctx) {
  var url = new URL(request.url);
  var file = (url.searchParams.get('file') || '').toString();
  if (!file) {
    return json({ success: false, message: 'file is required' }, 400);
  }

  var voterId = getVoterId(request);
  var comments = await getComments(env, file);
  var viewerEmail = await resolveSession(request, env);
  var likedIds = viewerEmail ? await getCommentLikerIds(env, memberActorId(viewerEmail)) : [];
  var visible = comments.filter(function (c) { return !c.hidden; }).map(function (c) {
    return publicComment(c, likedIds, viewerEmail);
  });

  return json({ success: true, file: file, voterId: voterId, comments: visible });
}

// Admin notifications: the switches at the top of admin.html and track-admin.html (js/admin-alerts.js). One KV key,
// read with get(): { bell, email }, both on unless switched off. Every email to MT3UK about something that needs an
// admin action goes through sendAdminEmail, so the Email switch covers them all; the bell is hidden in the browser.
var ADMIN_ALERTS_KEY = 'admin-alerts';
// sessions: whether a member's newly saved Track session goes to the admin (the New sessions panel of
// track-admin.html, its bell and an email), its own switch on that page so it can be quietened on its own.
async function adminAlerts(env) {
  var v = await getJsonKey(env, ADMIN_ALERTS_KEY, {});
  return { bell: !(v && v.bell === false), email: !(v && v.email === false), sessions: !(v && v.sessions === false) };
}
// Something new waits for the admin: a stamp (one small KV key) that the admin pages check every few seconds, so
// the bell updates straight away instead of on its next full reload.
var ADMIN_STAMP_KEY = 'admin-alert-stamp';
async function bumpAdminStamp(env) {
  try { await env.VOTES.put(ADMIN_STAMP_KEY, String(Date.now())); } catch (e) { /* the bell catches up on its next full reload */ }
}
// Push notifications for the admin: the devices where Push is switched on (js/admin-alerts.js) are kept as the push
// subscriptions of a pretend member, ADMIN_PUSH_ID (no @, so never a real email), so the members' push code sends them.
var ADMIN_PUSH_ID = 'mt3uk-admin';
async function sendAdminEmail(env, raw, subject, page) {
  await bumpAdminStamp(env);
  await sendPushToMember(env, ADMIN_PUSH_ID, { title: 'MT3UK Admin', body: String(subject || 'Something needs your attention'), url: page || '/admin.html' });
  if (!(await adminAlerts(env)).email) return;
  await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, raw));
}
// The daily changes email (.github/workflows/daily-changes-email.yml, written by scripts/daily_changes.py): what was
// pushed to the site that day, to MT3UK. Admin key only. It is a report Richard asked for, not an admin action, so it
// does not push or move the bell, but the Email switch still stops it.
async function handleAdminDailySummary(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var subject = trackText(body && body.subject, 150), text = String((body && body.text) || '').slice(0, 20000);
  if (!subject || !text.trim()) return json({ success: false, message: 'Nothing to send' }, 400);
  if (!(await adminAlerts(env)).email) return json({ success: true, sent: false, message: 'The Email switch is off' });
  await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text)));
  return json({ success: true, sent: true });
}
// Approved testers for the test copy only (mt3uk-test sets TEST_EMAIL_TO). One KV key, read with get().
var TEST_TESTERS_KEY = 'test-testers';
async function testTesters(env) {
  var list = await env.VOTES.get(TEST_TESTERS_KEY, 'json');
  return Array.isArray(list) ? list : [];
}

async function handleTestTesters(request, env) {
  if (!env.TEST_EMAIL_TO) return json({ success: false, message: 'Not found' }, 404);
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var list = await testTesters(env);
  if (request.method === 'GET') return json({ success: true, testers: list });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var email = String((body && (body.add || body.remove)) || '').trim().toLowerCase();
  if (body && body.add) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ success: false, message: 'Enter a full email address' }, 400);
    if (list.indexOf(email) === -1) list.push(email);
  } else if (body && body.remove) {
    list = list.filter(function (e) { return e !== email; });
  } else {
    return json({ success: false, message: 'Nothing to change' }, 400);
  }
  list.sort();
  await env.VOTES.put(TEST_TESTERS_KEY, JSON.stringify(list));
  return json({ success: true, testers: list });
}

async function handleAdminAlerts(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var now = await adminAlerts(env);
  var devices = (await getPushSubscriptions(env, ADMIN_PUSH_ID)).map(function (s) { return s.endpoint; });
  if (request.method === 'GET') return json({ success: true, alerts: now, stamp: (await env.VOTES.get(ADMIN_STAMP_KEY)) || '', pushDevices: devices });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  // Push is per device: this device's subscription goes on or comes off the admin's list.
  if (body && (body.subscribe || body.unsubscribe)) {
    var subs = await getPushSubscriptions(env, ADMIN_PUSH_ID);
    if (body.subscribe) {
      if (!validPushSubscription(body.subscribe)) return json({ success: false, message: 'Invalid subscription' }, 400);
      var sub = body.subscribe;
      subs = subs.filter(function (s) { return s.endpoint !== sub.endpoint; });
      subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, addedAt: new Date().toISOString() });
    } else {
      subs = subs.filter(function (s) { return s.endpoint !== String(body.unsubscribe); });
    }
    subs = subs.slice(-MAX_PUSH_SUBSCRIPTIONS);
    await env.VOTES.put('push:' + ADMIN_PUSH_ID, JSON.stringify(subs));
    if (body.subscribe && body.test) await sendPushToMember(env, ADMIN_PUSH_ID, { title: 'MT3UK Admin', body: 'Push notifications are on for this device.', url: '/admin.html' });
    return json({ success: true, alerts: now, pushDevices: subs.map(function (s) { return s.endpoint; }) });
  }
  if (body && typeof body.bell === 'boolean') now.bell = body.bell;
  if (body && typeof body.email === 'boolean') now.email = body.email;
  if (body && typeof body.sessions === 'boolean') now.sessions = body.sessions;
  await env.VOTES.put(ADMIN_ALERTS_KEY, JSON.stringify(now));
  return json({ success: true, alerts: now });
}

async function handleCommentsPost(request, env, ctx) {
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var file = ((body && body.file) || '').toString();
  var text = ((body && body.text) || '').toString().trim().slice(0, MAX_COMMENT_LENGTH);
  var parentId = ((body && body.parentId) || '').toString() || null;

  if (!file) return json({ success: false, message: 'file is required' }, 400);
  if (!text) return json({ success: false, message: 'Comment cannot be empty' }, 400);

  // Comments are members-only: the commenter's email comes from their
  // signed-in session, never from the request body.
  var email = await resolveSession(request, env);
  if (!email) return signInRequired('Please sign in to comment.');

  if (isInterviewThread(file)) {
    var interview = await getPublishedInterview(file);
    if (!interview) {
      return json({ success: false, message: 'Comments are not open on this interview yet' }, 400);
    }
  } else {
    var manifest = await getLiveGalleryEntries(env, ctx);
    var isKnown = manifest.some(function (p) { return p.file === file; });
    if (!isKnown) {
      return json({ success: false, message: 'Unknown photo' }, 400);
    }
  }

  var moderation = moderateCommentText(text);
  if (!moderation.ok) {
    return json({ success: false, message: moderation.message }, 400);
  }

  var comments = await getComments(env, file);
  var parentComment = parentId ? comments.find(function (c) { return c.id === parentId; }) : null;
  if (parentId && !parentComment) {
    return json({ success: false, message: 'Comment being replied to no longer exists' }, 400);
  }

  var comment = {
    id: crypto.randomUUID(),
    parentId: parentId,
    name: await publicNameFor(env, email),
    email: email,
    text: text,
    createdAt: new Date().toISOString(),
    reports: [],
    hidden: false,
    likes: 0
  };
  comments.push(comment);
  if (comments.length > MAX_COMMENTS_PER_FILE) {
    comments = comments.slice(comments.length - MAX_COMMENTS_PER_FILE);
  }
  await saveComments(env, file, comments);

  await notifyCommentRecipients(env, ctx, file, email, comment.name, text, parentComment && parentComment.email, comment.id);

  return json({ success: true, comment: publicComment(comment, [], email) });
}

// A note to the admin about a report (best effort: the report is kept either way). The Admin bell only fills when
// admin.html is open, so these would otherwise wait unseen.
async function sendReportEmail(env, subject, text) {
  try {
    await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text + '\n\nReview it on the Reports panel: ' + MY_BUILDS_SITE_URL + '/admin.html#grp-reports'), subject, '/admin.html#grp-reports');
  } catch (e) { /* the report is saved */ }
}

async function handleCommentReport(request, env, ctx) {
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var file = ((body && body.file) || '').toString();
  var id = ((body && body.id) || '').toString();
  if (!file || !id) {
    return json({ success: false, message: 'file and id are required' }, 400);
  }

  var reporterEmail = await resolveSession(request, env);
  if (!reporterEmail) return signInRequired('Sign in to report comments.');
  var voterId = memberActorId(reporterEmail);
  var comments = await getComments(env, file);
  var comment = comments.find(function (c) { return c.id === id; });
  if (!comment) {
    return json({ success: false, message: 'Comment not found' }, 404);
  }

  if (!Array.isArray(comment.reports)) comment.reports = [];
  if (comment.reports.indexOf(voterId) === -1) {
    comment.reports.push(voterId);
    if (comment.reports.length >= COMMENT_REPORT_HIDE_THRESHOLD) {
      comment.hidden = true;
    }
    await saveComments(env, file, comments);
    var n = comment.reports.length;
    await sendReportEmail(env, 'Reported comment on ' + file + (n > 1 ? ' (' + n + ' reports)' : ''),
      subscriberLabel(await publicNameFor(env, reporterEmail), reporterEmail) + ' reported a comment by ' + (comment.name || 'a member') + ' on ' + file + '.\n\n' +
      '"' + String(comment.text || '').slice(0, 500) + '"' + (comment.hidden ? '\n\nIt has had ' + n + ' reports and is now hidden.' : ''));
  }

  return json({ success: true, reported: true });
}

async function getPhotoReports(env, file) {
  var raw = await env.VOTES.get('photo-reports:' + file);
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

async function savePhotoReports(env, file, reports) {
  await env.VOTES.put('photo-reports:' + file, JSON.stringify(reports));
}

async function handlePhotoReport(request, env) {
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var file = ((body && body.file) || '').toString();
  if (!file) {
    return json({ success: false, message: 'file is required' }, 400);
  }

  var voterId = getVoterId(request);
  var reports = await getPhotoReports(env, file);
  if (reports.indexOf(voterId) === -1) {
    reports.push(voterId);
    await savePhotoReports(env, file, reports);
    await sendReportEmail(env, 'Reported photo: ' + file + (reports.length > 1 ? ' (' + reports.length + ' reports)' : ''),
      'A visitor reported the gallery photo ' + file + '.' + (reports.length >= PHOTO_REPORT_HIDE_THRESHOLD ? '\n\nIt has had ' + reports.length + ' reports and is now off the gallery, reel and voting.' : '') + '\n\n' + MY_BUILDS_SITE_URL + '/gallery.html?photo=' + encodeURIComponent(file));

    if (reports.length >= PHOTO_REPORT_HIDE_THRESHOLD) {
      var sidecarKey = 'gallery/' + file + '.json';
      var sidecar = {};
      try {
        var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
        if (existingObj) sidecar = await existingObj.json();
      } catch (e) {}
      sidecar.gallery = false;
      sidecar.reel = false;
      sidecar.votable = false;
      await putSidecar(env, sidecarKey, sidecar);
      await triggerManifestRebuild(env);
    }
  }

  return json({ success: true, reported: true });
}

async function handlePhotoReportsAdminList(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  // Admin-only aggregate scan across all files, not a per-visitor path, so a
  // one-time list() call here is fine per the KV list-vs-get rule.
  var list = await env.VOTES.list({ prefix: 'photo-reports:' });
  var reported = [];
  await Promise.all(list.keys.map(async function (k) {
    var reports = await getPhotoReports(env, k.name.slice('photo-reports:'.length));
    if (reports.length > 0) {
      reported.push({ file: k.name.slice('photo-reports:'.length), reports: reports.length });
    }
  }));

  return json({ success: true, reported: reported });
}

async function handlePhotoReportsAdminDismiss(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  var file = ((body && body.file) || '').toString();
  if (!file) return json({ success: false, message: 'file is required' }, 400);

  await env.VOTES.delete('photo-reports:' + file);

  // Dismissing means the report was unfounded, so undo the auto-hide (if
  // the report threshold had been hit) rather than leaving the photo
  // suppressed with no report record left to explain why.
  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = null;
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  // A photo of a car kept in the garage was never shown, so it stays hidden.
  if (sidecar && sidecar.garageOnly !== true && (sidecar.gallery === false || sidecar.reel === false || sidecar.votable === false)) {
    sidecar.gallery = true;
    sidecar.reel = true;
    sidecar.votable = true;
    await putSidecar(env, sidecarKey, sidecar);
    await triggerManifestRebuild(env);
  }

  return json({ success: true });
}

async function handleGalleryAdminPhotoDelete(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var file = url.searchParams.get('file') || '';
  if (!file) return json({ success: false, message: 'file is required' }, 400);

  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = null;
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}

  await env.GALLERY_BUCKET.delete('gallery/' + file);
  await env.GALLERY_BUCKET.delete(sidecarKey);
  await env.VOTES.delete('photo-reports:' + file);
  await env.VOTES.delete('likes:' + file);
  await env.VOTES.delete(claimKey(file));

  var deletedOwner = await sidecarOwnerEmail(env, file, sidecar);
  if (deletedOwner) {
    await removeSubscriberFile(env, deletedOwner, file);
    await env.VOTES.delete(photoOwnerKey(file));
  }
  if (sidecar && sidecar.carId) {
    var carRecordForDelete = await getCarRecord(env, sidecar.carId);
    if (carRecordForDelete) {
      var remainingPhotos = (carRecordForDelete.photos || []).filter(function (f) { return f !== file; });
      if (remainingPhotos.length) {
        carRecordForDelete.photos = remainingPhotos;
        await saveCarRecord(env, carRecordForDelete);
      } else {
        await deleteCarRecord(env, sidecar.carId);
      }
    }
  }

  await triggerManifestRebuild(env);

  return json({ success: true, deleted: file });
}

function claimKey(file) {
  return 'claim:' + file;
}

async function getClaim(env, file) {
  var raw = await env.VOTES.get(claimKey(file));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

async function saveClaim(env, file, claim) {
  await env.VOTES.put(claimKey(file), JSON.stringify(claim));
}

async function sendClaimRequestEmail(env, file, email, note, name, guest) {
  var subject = 'Build claim request: ' + file;
  var body = subscriberLabel(name, email) + (guest ? ' (not signed in, email not yet confirmed)' : '') +
    ' has requested to claim the unclaimed build photo "' + file + '".\n\n' +
    (note ? 'Their note:\n' + note + '\n\n' : '') +
    'Photo: ' + GALLERY_PUBLIC_BASE_URL + '/gallery/' + file + '\n\n' +
    'Review and approve/reject: ' + MY_BUILDS_SITE_URL + '/gallery-claims-admin.html';
  await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, body), subject, '/admin.html');
}

// A photo is claimed either from a signed-in My Garage account, or by
// someone who isn't a member yet giving their first name, last name and
// email. Either way an admin approves it, and a guest's email is only
// proven when they use the sign-in link sent to it on approval, so the
// build can't be taken over by typing someone else's address.
async function handleGalleryClaim(request, env) {
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var email = await resolveSession(request, env);
  var guest = !email;
  var firstName = '';
  var lastName = '';
  if (guest) {
    email = ((body && body.email) || '').toString().trim().toLowerCase().slice(0, 200);
    firstName = cleanNamePart(body && body.firstName);
    lastName = cleanNamePart(body && body.lastName);
    if (!firstName || !lastName) {
      return json({ success: false, message: 'Please enter your first and last name' }, 400);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ success: false, message: 'Please enter a valid email' }, 400);
    }
  }

  var file = ((body && body.file) || '').toString();
  if (!file) return json({ success: false, message: 'file is required' }, 400);
  var note = ((body && body.note) || '').toString().trim().slice(0, 500);

  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  if (sidecar.email || sidecar.owner) {
    return json({ success: false, message: 'This build has already been claimed.' }, 400);
  }

  var existingClaim = await getClaim(env, file);
  if (existingClaim && existingClaim.status === 'pending') {
    if (existingClaim.email === email) {
      return json({ success: true, status: 'pending' });
    }
    return json({ success: false, message: 'This build already has a claim under review.' }, 409);
  }

  var claim = { file: file, email: email, note: note, requestedAt: new Date().toISOString(), status: 'pending' };
  if (guest) {
    claim.guest = true;
    claim.firstName = firstName;
    claim.lastName = lastName;
  }
  await saveClaim(env, file, claim);

  var claimantName = guest ? firstName + ' ' + lastName : profileFullName(await getProfile(env, email));
  try {
    await sendClaimRequestEmail(env, file, email, note, claimantName, guest);
  } catch (err) {
    console.log('Claim request email failed:', err.message);
  }

  return json({ success: true, status: 'pending' });
}

// Admin: removes a claim record, e.g. to tidy up decided claims. The
// photo's owner is not changed.
async function handleGalleryClaimsAdminRemove(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }
  var file = (url.searchParams.get('file') || '').toString();
  if (!file) return json({ success: false, message: 'file is required' }, 400);
  if (!(await getClaim(env, file))) return json({ success: false, message: 'No claim for that file' }, 404);
  await env.VOTES.delete(claimKey(file));
  return json({ success: true });
}

// Admin: emails a member a fresh one-time My Garage sign-in link, valid for
// as long as the links sent when an admin assigns them a build. The link is
// returned too, so it can be passed on another way if the email goes astray.
async function handleGalleryAdminSubscriberLink(request, env) {
  var key = new URL(request.url).searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var email = ((body && body.email) || '').toString().trim().toLowerCase();
  if (!email) return json({ success: false, message: 'email is required' }, 400);
  if ((await env.VOTES.get('subscriber:' + email)) === null) {
    return json({ success: false, message: 'Subscriber not found' }, 404);
  }
  var token = randomToken();
  await env.VOTES.put('my-builds-link:' + token, email, { expirationTtl: BUILD_ASSIGNED_LINK_TTL_SECONDS });
  var link = MY_BUILDS_SITE_URL + '/my-builds.html?token=' + token;
  var emailed = true;
  try {
    await sendMyBuildsLinkEmail(env, email, link, '7 days');
  } catch (err) {
    emailed = false;
    console.log('Admin sign-in link email failed:', err.message);
  }
  return json({ success: true, emailed: emailed, link: link });
}

async function handleGalleryClaimsAdminList(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  // Admin-only aggregate scan across all files, not a per-visitor path, so a
  // one-time list() call here is fine per the KV list-vs-get rule.
  var list = await env.VOTES.list({ prefix: 'claim:' });
  var claims = await Promise.all(list.keys.map(function (k) { return env.VOTES.get(k.name); }));
  var parsed = claims.map(function (raw) {
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }).filter(Boolean);
  parsed.sort(function (a, b) { return (b.requestedAt || '').localeCompare(a.requestedAt || ''); });
  await Promise.all(parsed.map(async function (c) {
    c.name = profileFullName(await getProfile(env, c.email)) ||
      (c.firstName && c.lastName ? c.firstName + ' ' + c.lastName : '');
  }));

  return json({ success: true, claims: parsed });
}

async function handleGalleryClaimsAdminDecide(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var file = ((body && body.file) || '').toString();
  var decision = ((body && body.decision) || '').toString();
  if (!file || (decision !== 'approve' && decision !== 'reject')) {
    return json({ success: false, message: 'file and a valid decision are required' }, 400);
  }

  var claim = await getClaim(env, file);
  if (!claim || claim.status !== 'pending') {
    return json({ success: false, message: 'No pending claim for that file' }, 404);
  }

  if (decision === 'approve') {
    var sidecarKey = 'gallery/' + file + '.json';
    var sidecar = {};
    try {
      var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
      if (existingObj) sidecar = await existingObj.json();
    } catch (e) {}
    sidecar.email = claim.email;
    if (claim.guest && claim.firstName && claim.lastName && !(await getProfile(env, claim.email))) {
      await saveProfile(env, claim.email, claim.firstName, claim.lastName);
    }
    var claimName = profileFullName(await getProfile(env, claim.email));
    if (claimName) sidecar.name = claimName;
    await putSidecar(env, sidecarKey, sidecar);
    await addSubscriberFiles(env, claim.email, [file]);
    claim.status = 'approved';
    await triggerManifestRebuild(env);
    await sendPushToMember(env, claim.email, {
      title: 'Your build claim was approved',
      body: 'The build is now in your My Garage.',
      url: '/my-builds.html'
    });
    // Someone who claimed without signing in needs a way into My Garage.
    if (claim.guest) {
      try {
        await sendMyGarageAccessEmail(env, claim.email, 'Your MT3UK build claim was approved',
          'Your claim for a build on MT3UK has been approved, and it is now in your My Garage.');
      } catch (err) {
        console.log('Claim approved email failed:', err.message);
      }
    }
  } else {
    claim.status = 'rejected';
  }
  claim.decidedAt = new Date().toISOString();
  await saveClaim(env, file, claim);

  return json({ success: true, status: claim.status });
}

// Reverts a decided (approved/rejected) claim back to pending so the admin
// can re-decide it — e.g. an approval was a mistake, or a rejection should
// be reconsidered after more evidence came in.
async function handleGalleryClaimsAdminUndo(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  var file = ((body && body.file) || '').toString();
  if (!file) return json({ success: false, message: 'file is required' }, 400);

  var claim = await getClaim(env, file);
  if (!claim || claim.status === 'pending') {
    return json({ success: false, message: 'No decided claim for that file' }, 404);
  }

  if (claim.status === 'approved') {
    var sidecarKey = 'gallery/' + file + '.json';
    var sidecar = {};
    try {
      var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
      if (existingObj) sidecar = await existingObj.json();
    } catch (e) {}
    await clearPhotoOwner(env, file, sidecar);
    await putSidecar(env, sidecarKey, sidecar);
    await removeSubscriberFile(env, claim.email, file);
    if (sidecar.carId) await clearSidecarCarId(env, file);
    await triggerManifestRebuild(env);
  }

  claim.status = 'pending';
  delete claim.decidedAt;
  await saveClaim(env, file, claim);

  return json({ success: true, status: 'pending' });
}

// Lets the admin directly assign ownership of an unclaimed legacy photo to a
// subscriber's email, bypassing the request/approve flow — for cases where
// the admin already knows who the build belongs to.
// Reuses the same one-time sign-in link as the My Garage sign-in flow
// (rather than a plain "go sign in" message) since that email template is
// the one that reliably lands in the inbox instead of junk.
async function sendMyGarageAccessEmail(env, toEmail, subject, introText) {
  var token = randomToken();
  await env.VOTES.put('my-builds-link:' + token, toEmail, { expirationTtl: BUILD_ASSIGNED_LINK_TTL_SECONDS });
  var link = MY_BUILDS_SITE_URL + '/my-builds.html?token=' + token;
  var body = introText + ' Use this one-time link to sign in to My Garage:\n\n' + link +
    '\n\nThis link expires in 7 days and can only be used once. ' +
    'If you did not expect this, you can ignore this email.';
  var message = mailMessage(MY_BUILDS_FROM_EMAIL, toEmail, rawEmail(MY_BUILDS_FROM_EMAIL, toEmail, subject, body));
  await env.SEND_EMAIL.send(message);
}

async function sendBuildAssignedEmail(env, toEmail, file) {
  await sendMyGarageAccessEmail(env, toEmail, 'A build was linked to your account', 'An image was assigned to you.');
}

async function sendSubscriberAddedEmail(env, toEmail) {
  await sendMyGarageAccessEmail(env, toEmail, "You've been added to MT3UK My Garage", "An MT3UK admin has set up My Garage access for your account.");
}

async function handleGalleryClaimsAdminAssign(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  var file = ((body && body.file) || '').toString();
  var email = ((body && body.email) || '').toString().trim().toLowerCase();
  if (!file || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ success: false, message: 'file and a valid email are required' }, 400);
  }

  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  sidecar.email = email;
  var assignName = profileFullName(await getProfile(env, email));
  if (assignName) sidecar.name = assignName;
  else delete sidecar.name;
  await putSidecar(env, sidecarKey, sidecar);
  await addSubscriberFiles(env, email, [file]);
  await triggerManifestRebuild(env);

  var existingClaim = await getClaim(env, file);
  if (existingClaim && existingClaim.status === 'pending') {
    existingClaim.status = 'approved';
    existingClaim.decidedAt = new Date().toISOString();
    await saveClaim(env, file, existingClaim);
  }

  try {
    await sendBuildAssignedEmail(env, email, file);
  } catch (err) {
    console.log('Build assigned email failed:', err.message);
  }

  return json({ success: true });
}

// Admin: this week's Build of the Week entries, and photos taken out of
// voting, with who they belong to.
async function handleAdminVoteEntries(request, env) {
  var key = new URL(request.url).searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }
  var week = voteWeekString(new Date());
  var manifest = await listGalleryEntriesFromR2(env);
  function row(p) {
    return { file: p.file, caption: p.caption || '', name: p.name || '', email: '', added: p.votableSince || p.added || '' };
  }
  var entries = await Promise.all(votingCandidates(manifest, week).map(async function (p) {
    var r = row(p);
    // Emails live in KV, not the public sidecars (putSidecar).
    if (p.owner) r.email = (await env.VOTES.get(photoOwnerKey(p.file))) || '';
    r.votes = parseInt((await env.VOTES.get('votes:' + week + ':' + p.file)) || '0', 10) || 0;
    return r;
  }));
  var removed = manifest.filter(function (p) { return p.voteBlocked; })
    .sort(function (a, b) { return (b.uploadedAt || 0) - (a.uploadedAt || 0); })
    .map(row);
  return json({ success: true, week: week, entries: entries, removed: removed });
}

// Admin: take a photo out of voting (the photo itself stays in the gallery
// and reel), or put it back.
async function handleAdminVoteEntryUpdate(request, env) {
  var key = new URL(request.url).searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  var file = ((body && body.file) || '').toString();
  var action = body && body.action;
  if (!file || (action !== 'remove' && action !== 'restore')) {
    return json({ success: false, message: 'file and action (remove or restore) are required' }, 400);
  }
  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var obj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (obj) sidecar = await obj.json();
  } catch (e) {}
  var week = voteWeekString(new Date());
  var message;
  if (action === 'remove') {
    sidecar.votable = false;
    sidecar.voteBlocked = true;
    await env.VOTES.delete('votes:' + week + ':' + file);
    message = 'Removed from voting.';
  } else {
    delete sidecar.voteBlocked;
    // Back into this week's vote, unless the owner has entered another
    // photo since, in which case they can now re-enter this one themselves.
    var manifest = await listGalleryEntriesFromR2(env);
    var owner = sidecar.owner || (sidecar.email ? await ownerKey(sidecar.email) : null);
    var otherEntry = owner ? memberVoteEntry(manifest, week, owner) : null;
    if (otherEntry && otherEntry.file !== file) {
      message = 'Unblocked. The owner has entered another photo this week, so this one stays out until they switch.';
    } else {
      delete sidecar.votable;
      var photo = manifest.filter(function (p) { return p.file === file; })[0];
      if (!photo || !isOpenForVote(Object.assign({}, photo, { votable: true, voteBlocked: false }), week)) {
        sidecar.votableSince = ukDateString(new Date());
      }
      message = 'Back in this week\u2019s vote.';
    }
  }
  await putSidecar(env, sidecarKey, sidecar);
  return json({ success: true, file: file, message: message });
}

async function handleGalleryAdminUnclaimedList(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var entries = await listGalleryEntriesFromR2(env);
  var unclaimed = entries.filter(function (e) { return e.unclaimed; });

  var list = await env.VOTES.list({ prefix: 'claim:' });
  var claims = await Promise.all(list.keys.map(function (k) { return env.VOTES.get(k.name); }));
  var claimStatusByFile = {};
  claims.forEach(function (raw) {
    try {
      var parsed = JSON.parse(raw);
      if (parsed && parsed.file) claimStatusByFile[parsed.file] = parsed.status;
    } catch (e) {}
  });

  unclaimed.forEach(function (e) {
    e.claimStatus = claimStatusByFile[e.file] || null;
  });
  unclaimed.sort(function (a, b) { return (b.uploadedAt || 0) - (a.uploadedAt || 0); });

  return json({ success: true, unclaimed: unclaimed });
}

// Lets the admin pick an existing subscriber from a list rather than typing
// their email from memory when assigning an unclaimed photo.
async function handleGalleryAdminSubscribersList(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var list = await env.VOTES.list({ prefix: 'subscriber:' });
  var emails = list.keys.map(function (k) { return k.name.slice('subscriber:'.length); });
  emails.sort();

  // Upload times from R2, for members added before their join date was
  // recorded.
  var uploadedAt = {};
  try {
    (await listGalleryEntriesFromR2(env)).forEach(function (p) { uploadedAt[p.file] = p.uploadedAt; });
  } catch (e) {}

  var details = await Promise.all(emails.map(async function (email) {
    var profile = await getProfile(env, email);
    var files = await getSubscriberFiles(env, email);
    var added = await env.VOTES.get('subscriber-since:' + email);
    if (!added) {
      var times = files.map(function (f) { return uploadedAt[f]; }).filter(Boolean);
      added = times.length ? new Date(Math.min.apply(null, times)).toISOString() : '';
    }
    return {
      email: email,
      firstName: profile ? profile.firstName : '',
      lastName: profile ? profile.lastName : '',
      nickname: (await getProfileRecord(env, email)).nickname || '',
      added: added,
      files: files
    };
  }));

  return json({ success: true, subscribers: emails, details: details });
}

// Pre-registers a subscriber with no photos yet, e.g. so an admin can
// assign builds to someone before their first upload exists.
async function handleGalleryAdminSubscriberCreate(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  var email = ((body && body.email) || '').toString().trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ success: false, message: 'A valid email is required' }, 400);
  }

  var existing = await env.VOTES.get('subscriber:' + email);
  if (existing !== null) {
    return json({ success: false, message: 'That subscriber already exists' }, 409);
  }

  await env.VOTES.put('subscriber:' + email, JSON.stringify([]));
  await markSubscriberSince(env, email);
  var newFirst = cleanNamePart(body && body.firstName);
  var newLast = cleanNamePart(body && body.lastName);
  if (newFirst && newLast) await saveProfile(env, email, newFirst, newLast);

  try {
    await sendSubscriberAddedEmail(env, email);
  } catch (err) {
    console.log('Subscriber added email failed:', err.message);
  }

  return json({ success: true });
}

// Renames a subscriber's email, moving their KV record and restamping
// every one of their photos' sidecars so the site stays consistent.
async function handleGalleryAdminSubscriberRename(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  var oldEmail = ((body && body.oldEmail) || '').toString().trim().toLowerCase();
  var newEmail = ((body && body.newEmail) || '').toString().trim().toLowerCase();
  if (!oldEmail || !newEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
    return json({ success: false, message: 'oldEmail and a valid newEmail are required' }, 400);
  }
  if (oldEmail === newEmail) return json({ success: true });

  var oldRaw = await env.VOTES.get('subscriber:' + oldEmail);
  if (oldRaw === null) return json({ success: false, message: 'Subscriber not found' }, 404);
  var oldFiles = [];
  try {
    var parsed = JSON.parse(oldRaw);
    oldFiles = Array.isArray(parsed) ? parsed : [];
  } catch (e) {}

  var newFiles = await getSubscriberFiles(env, newEmail);
  oldFiles.forEach(function (f) {
    if (newFiles.indexOf(f) === -1) newFiles.push(f);
  });
  await env.VOTES.put('subscriber:' + newEmail, JSON.stringify(newFiles));
  await env.VOTES.delete('subscriber:' + oldEmail);
  var movedProfile = await getProfile(env, oldEmail);
  if (movedProfile && !(await getProfile(env, newEmail))) {
    await saveProfile(env, newEmail, movedProfile.firstName, movedProfile.lastName);
  }
  await env.VOTES.delete('profile:' + oldEmail);
  var movedSince = await env.VOTES.get('subscriber-since:' + oldEmail);
  if (movedSince && !(await env.VOTES.get('subscriber-since:' + newEmail))) {
    await env.VOTES.put('subscriber-since:' + newEmail, movedSince);
  }
  await env.VOTES.delete('subscriber-since:' + oldEmail);

  for (var i = 0; i < oldFiles.length; i++) {
    var file = oldFiles[i];
    var sidecarKey = 'gallery/' + file + '.json';
    var sidecar = {};
    try {
      var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
      if (existingObj) sidecar = await existingObj.json();
    } catch (e) {}
    if ((await sidecarOwnerEmail(env, file, sidecar)) === oldEmail) {
      sidecar.email = newEmail;
      await putSidecar(env, sidecarKey, sidecar);
    }
  }
  if (oldFiles.length) await triggerManifestRebuild(env);

  return json({ success: true });
}

// Unassigns a single photo from a subscriber, clearing its sidecar email so
// it goes back to being unclaimed, without touching the subscriber's other
// photos.
async function handleGalleryAdminSubscriberUnassign(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  var email = ((body && body.email) || '').toString().trim().toLowerCase();
  var file = ((body && body.file) || '').toString();
  if (!email || !file) return json({ success: false, message: 'email and file are required' }, 400);

  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  if ((await sidecarOwnerEmail(env, file, sidecar)) === email) {
    await clearPhotoOwner(env, file, sidecar);
    delete sidecar.name;
    await putSidecar(env, sidecarKey, sidecar);
    if (sidecar.carId) await clearSidecarCarId(env, file);
  }
  await removeSubscriberFile(env, email, file);
  await triggerManifestRebuild(env);

  return json({ success: true });
}

// Fully removes a subscriber: clears every one of their photos back to
// unclaimed and deletes their KV record.
async function handleGalleryAdminSubscriberDelete(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var email = (url.searchParams.get('email') || '').toString().trim().toLowerCase();
  if (!email) return json({ success: false, message: 'email is required' }, 400);

  var files = await getSubscriberFiles(env, email);
  for (var i = 0; i < files.length; i++) {
    var file = files[i];
    var sidecarKey = 'gallery/' + file + '.json';
    var sidecar = {};
    try {
      var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
      if (existingObj) sidecar = await existingObj.json();
    } catch (e) {}
    if ((await sidecarOwnerEmail(env, file, sidecar)) === email) {
      await clearPhotoOwner(env, file, sidecar);
      delete sidecar.name;
      await putSidecar(env, sidecarKey, sidecar);
      if (sidecar.carId) await clearSidecarCarId(env, file);
    }
  }
  var plan = await unsubscribeNoticePlan(env, email);
  await env.VOTES.delete('subscriber:' + email);
  await env.VOTES.delete('profile:' + email);
  await env.VOTES.delete('subscriber-since:' + email);
  await env.VOTES.delete(lapsAccountKey(email));
  // End every sign-in on every device: a removed member is signed out at their next request, not left signed in.
  await env.VOTES.put(sessionVersionKey(email), String((await getSessionVersion(env, email)) + 1), { expirationTtl: 181 * 24 * 60 * 60 });
  if (files.length) await triggerManifestRebuild(env);
  var emailed = url.searchParams.get('notify') === '0' ? false : await sendUnsubscribedEmail(env, email, plan, true, false);
  await removeFromLapsLists(env, email);

  return json({ success: true, emailed: emailed });
}

async function handleCommentLike(request, env, ctx) {
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var file = ((body && body.file) || '').toString();
  var id = ((body && body.id) || '').toString();
  if (!file || !id) {
    return json({ success: false, message: 'file and id are required' }, 400);
  }

  var comments = await getComments(env, file);
  var comment = comments.find(function (c) { return c.id === id; });
  if (!comment) {
    return json({ success: false, message: 'Comment not found' }, 404);
  }

  var likerEmail = await resolveSession(request, env);
  if (!likerEmail) return signInRequired('Sign in to like comments.');
  var voterId = memberActorId(likerEmail);
  var likerIds = await getCommentLikerIds(env, voterId);
  var idx = likerIds.indexOf(id);
  var liked;
  if (idx !== -1) {
    likerIds.splice(idx, 1);
    comment.likes = Math.max(0, (comment.likes || 0) - 1);
    liked = false;
  } else {
    likerIds.push(id);
    comment.likes = (comment.likes || 0) + 1;
    liked = true;
  }

  await env.VOTES.put('comment-likes:' + voterId, JSON.stringify(likerIds));
  await saveComments(env, file, comments);

  return json({ success: true, id: id, liked: liked, likes: comment.likes });
}

async function handleCommentsAdminList(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var file = (url.searchParams.get('file') || '').toString();
  if (file) {
    var comments = await getComments(env, file);
    return json({ success: true, file: file, comments: comments });
  }

  // Admin-only aggregate scan across all files, not a per-visitor path, so a
  // one-time list() call here is fine per the KV list-vs-get rule.
  var list = await env.VOTES.list({ prefix: 'comments:' });
  var reported = [];
  await Promise.all(list.keys.map(async function (k) {
    var fileComments = await getComments(env, k.name.slice('comments:'.length));
    fileComments.forEach(function (c) {
      if (c.reports && c.reports.length > 0) {
        reported.push(Object.assign({ file: k.name.slice('comments:'.length) }, c));
      }
    });
  }));

  return json({ success: true, reported: reported });
}

async function handleCommentsSelfDelete(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);

  var url = new URL(request.url);
  var file = (url.searchParams.get('file') || '').toString();
  var id = (url.searchParams.get('id') || '').toString();
  if (!file || !id) {
    return json({ success: false, message: 'file and id are required' }, 400);
  }

  var comments = await getComments(env, file);
  var comment = comments.find(function (c) { return c.id === id; });
  if (!comment) {
    return json({ success: false, message: 'Comment not found' }, 404);
  }
  if (comment.email !== email) {
    return json({ success: false, message: 'You can only delete your own comments' }, 403);
  }

  var next = comments.filter(function (c) { return c.id !== id; });
  await saveComments(env, file, next);

  return json({ success: true, deleted: id });
}

async function handleCommentsAdminDelete(request, env) {
  var url = new URL(request.url);
  var key = url.searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }

  var file = (url.searchParams.get('file') || '').toString();
  var id = (url.searchParams.get('id') || '').toString();
  if (!file || !id) {
    return json({ success: false, message: 'file and id are required' }, 400);
  }

  var comments = await getComments(env, file);
  var next = comments.filter(function (c) { return c.id !== id; });
  if (next.length === comments.length) {
    return json({ success: false, message: 'Comment not found' }, 404);
  }
  await saveComments(env, file, next);

  return json({ success: true, deleted: id });
}

function randomToken() {
  return crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
}

// Non-ASCII header text (names, quotes, the • in masked emails) is
// encoded, as unencoded 8-bit headers count against an email in spam checks.
function encodeHeaderText(value) {
  value = String(value == null ? '' : value).replace(/[\r\n]+/g, ' ');
  return /[^\x20-\x7e]/.test(value) ? '=?UTF-8?B?' + btoa(unescape(encodeURIComponent(value))) + '?=' : value;
}

// The full set of headers mail providers expect, so emails don't land in
// Junk: Date, Message-ID, the text encoding and, for member emails,
// List-Unsubscribe (extraHeaders). No Reply-To: a reply address on another
// domain (gmail.com) than the sender is flagged by Outlook as a phishing
// sign, and no MT3UK email asks people to reply.
function rawEmail(from, to, subject, bodyText, extraHeaders) {
  var lines = [
    'From: ' + (/</.test(from) ? from : 'MT3UK <' + from + '>'),
    'To: ' + to,
    'Subject: ' + encodeHeaderText(subject),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomUUID() + '@mt3uk.com>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit'
  ].concat(extraHeaders || []);
  lines.push('', String(bodyText).replace(/\r?\n/g, '\r\n'));
  return lines.join('\r\n');
}

// An email with a plain text version, an HTML version and inline pictures (images: [{ cid, type, name, bytes }]),
// as multipart/related. Mail apps that cannot show HTML or pictures fall back to the text.
function bytesToBase64(bytes) {
  var out = '', chunk = 0x8000;
  for (var i = 0; i < bytes.length; i += chunk) out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(out);
}
function rawEmailWithImages(from, to, subject, bodyText, bodyHtml, images) {
  var id = crypto.randomUUID().replace(/-/g, ''), rel = 'rel-' + id, alt = 'alt-' + id;
  var pictures = images || [];
  var head = [
    'From: ' + (/</.test(from) ? from : 'MT3UK <' + from + '>'), 'To: ' + to, 'Subject: ' + encodeHeaderText(subject), 'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomUUID() + '@mt3uk.com>', 'MIME-Version: 1.0'
  ];
  // The text and HTML versions, as one multipart/alternative section.
  var versions = [
    '--' + alt, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', String(bodyText).replace(/\r?\n/g, '\r\n'),
    '--' + alt, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', String(bodyHtml).replace(/\r?\n/g, '\r\n'),
    '--' + alt + '--'
  ];
  var lines;
  if (!pictures.length) {
    // No pictures: the text and HTML versions are the whole message, the usual shape for a mail with an HTML version.
    lines = head.concat(['Content-Type: multipart/alternative; boundary="' + alt + '"', ''], versions, ['']);
  } else {
    // Pictures are inline parts of a multipart/related message, with the text and HTML versions first.
    lines = head.concat(['Content-Type: multipart/related; boundary="' + rel + '"', '', '--' + rel,
      'Content-Type: multipart/alternative; boundary="' + alt + '"', ''], versions);
    pictures.forEach(function (im) {
      var b64 = bytesToBase64(im.bytes).replace(/(.{76})/g, '$1\r\n');
      lines.push('--' + rel, 'Content-Type: ' + im.type + '; name="' + im.name + '"', 'Content-Transfer-Encoding: base64', 'Content-ID: <' + im.cid + '>',
        'Content-Disposition: inline; filename="' + im.name + '"', '', b64);
    });
    lines.push('--' + rel + '--', '');
  }
  return lines.join('\r\n');
}
function htmlEscape(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

// For emails members can turn off (alerts and messages from MT3UK).
// One-click unsubscribe (RFC 8058): Gmail and Outlook show their own
// Unsubscribe button and POST to the signed link, which turns off that
// member's email alerts. Opening the link in a browser asks first, so link
// scanners can't unsubscribe anyone.
var WORKER_PUBLIC_URL = 'https://late-darkness-ebc8.modtesla3uk.workers.dev';
var unsubscribeKeyPromise = null;

function unsubscribeKey(env) {
  if (!unsubscribeKeyPromise) {
    unsubscribeKeyPromise = crypto.subtle.digest('SHA-256', new TextEncoder().encode('mt3uk-unsubscribe-v1:' + (env.ADMIN_KEY || '')))
      .then(function (raw) {
        return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      });
  }
  return unsubscribeKeyPromise;
}

async function unsubscribeToken(env, email) {
  var sig = await crypto.subtle.sign('HMAC', await unsubscribeKey(env), new TextEncoder().encode(String(email).toLowerCase()));
  return base64UrlFromBytes(new Uint8Array(sig)).slice(0, 32);
}

async function unsubscribeUrl(env, email) {
  return WORKER_PUBLIC_URL + '/email/unsubscribe?e=' + base64UrlFromBytes(new TextEncoder().encode(String(email).toLowerCase())) +
    '&t=' + (await unsubscribeToken(env, email));
}

// Member emails go without the unsubscribe headers: admin tests to
// Outlook with the same text reached the inbox without them and went to
// Junk with them. Members turn emails off in Profile (the footer says
// where), and the one-click link still works if the headers come back
// (UNSUBSCRIBE_HEADERS, or Send as "With unsubscribe header" in Admin).
var UNSUBSCRIBE_HEADERS = false;

async function memberEmailHeaders(env, email) {
  return UNSUBSCRIBE_HEADERS ? listUnsubscribeHeaders(env, email) : [];
}

async function listUnsubscribeHeaders(env, email) {
  return [
    'List-Unsubscribe: <' + (await unsubscribeUrl(env, email)) + '>, <mailto:' + SUBSCRIBERS_DIGEST_EMAIL + '?subject=Unsubscribe%20from%20MT3UK%20emails>',
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click'
  ];
}

function escapeHtmlText(v) {
  return String(v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
}

function unsubscribePage(title, bodyHtml, status) {
  var html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + title + ' | MT3UK</title><style>' +
    'body{margin:0;background:#f3f1ea;color:#16233d;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}' +
    'main{max-width:460px;margin:12vh 16px 0;padding:28px 24px;background:#fff;border-top:4px solid #e8542a;box-shadow:0 10px 30px rgba(0,0,0,.08)}' +
    '@media (min-width:500px){main{margin:12vh auto 0}}' +
    'h1{font-size:1.3rem;margin:0 0 12px}p{margin:0 0 16px;color:#4a5568}a{color:#e8542a}' +
    'button{min-height:46px;padding:10px 20px;border:0;background:#e8542a;color:#fff;font:inherit;font-weight:600;cursor:pointer;width:100%}' +
    '.logo{font-weight:800;letter-spacing:.02em;margin-bottom:18px}' +
    '</style></head><body><main><div class="logo">MT3UK</div><h1>' + title + '</h1>' + bodyHtml + '</main></body></html>';
  return new Response(html, { status: status || 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// GET /email/unsubscribe?e=&t= asks first; POST turns off email alerts (the
// one-click POST from Gmail and Outlook, or the button on the page).
async function handleEmailUnsubscribe(request, env) {
  var url = new URL(request.url);
  var email = '';
  try { email = new TextDecoder().decode(bytesFromBase64Url(url.searchParams.get('e') || '')).toLowerCase(); } catch (e) {}
  var token = url.searchParams.get('t') || '';
  var valid = email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && token && token === (await unsubscribeToken(env, email));
  if (!valid) {
    return unsubscribePage('This link doesn’t work',
      '<p>The unsubscribe link isn’t complete. You can turn off MT3UK emails in your <a href="' + PROFILE_URL + '#email-alerts">Profile</a>.</p>', 400);
  }
  if (request.method === 'POST') {
    var profile = await getProfileRecord(env, email);
    if (!profile.emailsOff) {
      profile.emailsOff = true;
      await putProfileRecord(env, email, profile);
    }
    return unsubscribePage('You’re unsubscribed',
      '<p>MT3UK won’t email you alerts or messages any more. One-time sign-in codes are still emailed when you ask for one, and you’ll still see everything in the bell when you’re signed in.</p>' +
      '<p>Changed your mind? Turn emails back on in your <a href="' + PROFILE_URL + '#email-alerts">Profile</a>.</p>');
  }
  return unsubscribePage('Unsubscribe from MT3UK emails?',
    '<p>This stops MT3UK emailing <strong>' + escapeHtmlText(email) + '</strong> alerts and messages. Sign-in codes are still emailed when you ask for one.</p>' +
    '<form method="post"><button type="submit">Unsubscribe</button></form>' +
    '<p style="margin-top:16px">Or manage your emails in your <a href="' + PROFILE_URL + '#email-alerts">Profile</a>.</p>');
}

async function sendMyBuildsLinkEmail(env, toEmail, link, expiresIn, code) {
  var subject = code ? 'Your MT3UK sign-in code: ' + code : 'Your MT3UK sign-in link';
  var body = 'Click the link below to sign in to MT3UK, where you can like and comment, manage your builds in My Garage and see your notifications:\n\n' + link +
    (code
      ? '\n\nOr enter this code on the Sign Up / Sign In page (in the MT3UK app from your Home Screen, use the code):\n\n' + code
      : '') +
    '\n\nThis ' + (code ? 'link and code expire' : 'link expires') + ' in ' + (expiresIn || '15 minutes') + ' and can only be used once. ' +
    'If you did not request this, you can ignore this email.';
  var message = mailMessage(MY_BUILDS_FROM_EMAIL, toEmail, rawEmail(MY_BUILDS_FROM_EMAIL, toEmail, subject, body));
  await env.SEND_EMAIL.send(message);
}

var MAX_NOTIFICATIONS_PER_USER = 40;

function notificationsKey(email) {
  return 'notifications:' + email;
}

async function getNotifications(env, email) {
  var raw = await env.VOTES.get(notificationsKey(email));
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

async function addNotification(env, toEmail, notif) {
  var list = await getNotifications(env, toEmail);
  list.unshift(Object.assign({ id: crypto.randomUUID(), read: false }, notif));
  if (list.length > MAX_NOTIFICATIONS_PER_USER) {
    list = list.slice(0, MAX_NOTIFICATIONS_PER_USER);
  }
  await env.VOTES.put(notificationsKey(toEmail), JSON.stringify(list));
}

async function sendCommentNotificationEmail(env, toEmail, fromName, text, file, commentId, isReply) {
  // The link opens the photo with this comment highlighted (see my-builds.html)
  var link = MY_BUILDS_SITE_URL + '/my-builds.html?file=' + encodeURIComponent(file) +
    (commentId ? '&comment=' + encodeURIComponent(commentId) : '');
  var subject = fromName + (isReply ? ' replied to your comment' : ' commented on your build');
  var body = fromName + (isReply ? ' replied to your comment on an MT3UK build photo:' : ' left a comment on one of your MT3UK build photos:') +
    '\n\n"' + text + '"' +
    '\n\nView and reply: ' + link;
  if (isInterviewThread(file)) {
    link = MY_BUILDS_SITE_URL + '/blog-' + file.slice('interview:'.length) + '.html#comments';
    subject = fromName + ' commented on an Owner Interview';
    body = fromName + ' left a comment on an MT3UK Owner Interview:\n\n"' + text + '"' +
      '\n\nView and reply: ' + link;
  }
  var message = mailMessage(MY_BUILDS_FROM_EMAIL, toEmail, rawEmail(MY_BUILDS_FROM_EMAIL, toEmail, subject, body + EMAIL_FOOTER, await memberEmailHeaders(env, toEmail)));
  await env.SEND_EMAIL.send(message);
}

// Notifies the photo's owner (read from the sidecar's stamped `email`
// field - set at upload time) and, on a reply, the author of the comment
// being replied to - both as an in-Garage notification and an email.
// Commenting on your own photo/reply, or a photo whose owner hasn't been
// stamped yet (e.g. an un-migrated legacy photo with no sidecar email), is
// a silent no-op for that recipient.
// ---------- Web Push (phone and desktop notifications) ----------
// Members turn notifications on in My Garage; each browser's push
// subscription is kept under push:<email> (one key per member, read with a
// single get). Messages are encrypted to the browser (RFC 8291, aes128gcm)
// and signed with this worker's VAPID key (RFC 8292). The VAPID key pair is
// made on first use and kept in KV, so there is no secret to set up.

var PUSH_KEYS_KV = 'push-vapid-keys';
var MAX_PUSH_SUBSCRIPTIONS = 10;
var PUSH_CONTACT = 'mailto:' + SUBSCRIBERS_DIGEST_EMAIL;

function b64urlEncode(bytes) {
  var bin = '';
  var arr = new Uint8Array(bytes);
  for (var i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  var s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  var bin = atob(s);
  var out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes() {
  var total = 0;
  for (var i = 0; i < arguments.length; i++) total += arguments[i].length;
  var out = new Uint8Array(total);
  var offset = 0;
  for (var j = 0; j < arguments.length; j++) {
    out.set(arguments[j], offset);
    offset += arguments[j].length;
  }
  return out;
}

// Returns { publicKey: base64url raw P-256 point, privateJwk }.
async function getVapidKeys(env) {
  var raw = await env.VOTES.get(PUSH_KEYS_KV);
  if (raw) {
    try { return JSON.parse(raw); } catch (e) {}
  }
  var pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  var keys = {
    publicKey: b64urlEncode(await crypto.subtle.exportKey('raw', pair.publicKey)),
    privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey)
  };
  await env.VOTES.put(PUSH_KEYS_KV, JSON.stringify(keys));
  return keys;
}

async function vapidAuthHeader(keys, endpoint) {
  var enc = new TextEncoder();
  var header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  var claims = b64urlEncode(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: PUSH_CONTACT
  })));
  var signingKey = await crypto.subtle.importKey('jwk', keys.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  // WebCrypto returns the raw r||s signature ES256 expects.
  var signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signingKey, enc.encode(header + '.' + claims));
  return 'vapid t=' + header + '.' + claims + '.' + b64urlEncode(signature) + ', k=' + keys.publicKey;
}

async function hkdf(salt, ikm, info, length) {
  var key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  var bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: salt, info: info }, key, length * 8);
  return new Uint8Array(bits);
}

// RFC 8291 message encryption, as a single aes128gcm record.
async function encryptPushPayload(subscription, payloadText) {
  var enc = new TextEncoder();
  var uaPublic = b64urlDecode(subscription.keys.p256dh);
  var authSecret = b64urlDecode(subscription.keys.auth);

  var local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  var asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  var uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  var ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));

  var ikm = await hkdf(authSecret, ecdhSecret, concatBytes(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  var salt = crypto.getRandomValues(new Uint8Array(16));
  var cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  var nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  var plaintext = concatBytes(enc.encode(payloadText), new Uint8Array([2]));
  var aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  var ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plaintext));

  var recordSize = new Uint8Array([0, 0, 16, 0]); // 4096
  return concatBytes(salt, recordSize, new Uint8Array([asPublic.length]), asPublic, ciphertext);
}

async function getPushSubscriptions(env, email) {
  try {
    var parsed = JSON.parse((await env.VOTES.get('push:' + email)) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

// Sends { title, body, url } to every browser the member turned
// notifications on in. Subscriptions the push service says have gone
// (404/410) are dropped. Never throws, so a failed push can't break the
// action that triggered it.
async function sendPushToMember(env, email, message) {
  try {
    var subs = await getPushSubscriptions(env, email);
    if (!subs.length) return 0;
    var keys = await getVapidKeys(env);
    var payload = JSON.stringify(message);
    var gone = [];
    var sent = 0;
    await Promise.all(subs.map(async function (sub) {
      if (sub.fcm) {
        try {
          var fcmResult = await sendFcm(env, sub.fcm, message);
          if (fcmResult === 'gone') gone.push(sub.endpoint);
          else if (fcmResult) sent++;
        } catch (err) { console.log('FCM push failed:', err.message); }
        return;
      }
      try {
        var res = await fetch(sub.endpoint, {
          method: 'POST',
          headers: {
            'Authorization': await vapidAuthHeader(keys, sub.endpoint),
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            'TTL': '86400',
            'Urgency': 'normal'
          },
          body: await encryptPushPayload(sub, payload)
        });
        if (res.status === 404 || res.status === 410) gone.push(sub.endpoint);
        else if (res.ok) sent++;
        else console.log('Push failed:', res.status, await res.text());
      } catch (err) {
        console.log('Push failed:', err.message);
      }
    }));
    if (gone.length) {
      await env.VOTES.put('push:' + email, JSON.stringify(subs.filter(function (s) { return gone.indexOf(s.endpoint) === -1; })));
    }
    return sent;
  } catch (err) {
    console.log('Push failed:', err.message);
    return 0;
  }
}

// ---------- Android app push (Firebase Cloud Messaging, HTTP v1) ----------
// The Laps Android app registers its Firebase token with POST /push/fcm. It is kept with the member's other push
// devices (endpoint 'fcm:<token>') and sent through FCM with a Google access token made from the service account in
// the FCM_SERVICE_ACCOUNT secret (set in the Cloudflare dashboard, never in the repo).
var FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
var fcmAccess = null;
function b64urlBytes(bytes) {
  var s = '';
  for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlText(text) { return b64urlBytes(new TextEncoder().encode(text)); }
function pemToDer(pem) {
  var body = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  var bin = atob(body), out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}
async function fcmAccessToken(env) {
  if (fcmAccess && fcmAccess.exp > Date.now() + 60000) return fcmAccess.token;
  var sa = JSON.parse(env.FCM_SERVICE_ACCOUNT);
  var now = Math.floor(Date.now() / 1000);
  var input = b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' +
    b64urlText(JSON.stringify({ iss: sa.client_email, scope: FCM_SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  var key = await crypto.subtle.importKey('pkcs8', pemToDer(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  var sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input));
  var res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + input + '.' + b64urlBytes(new Uint8Array(sig))
  });
  var data = await res.json();
  if (!data.access_token) throw new Error('FCM access: ' + (data.error_description || data.error || res.status));
  fcmAccess = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  return fcmAccess.token;
}
// Sends one notification to an app device. Resolves true when sent, 'gone' when the token is no longer valid.
async function sendFcm(env, token, message) {
  var sa = JSON.parse(env.FCM_SERVICE_ACCOUNT);
  var access = await fcmAccessToken(env);
  var res = await fetch('https://fcm.googleapis.com/v1/projects/' + sa.project_id + '/messages:send', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: {
      token: token,
      notification: { title: String(message.title || 'Laps by MT3UK'), body: String(message.body || '') },
      data: { url: String(message.url || '/') },
      android: { priority: 'HIGH' }
    } })
  });
  if (res.ok) return true;
  var text = await res.text();
  if (res.status === 404 || /UNREGISTERED/.test(text)) return 'gone';
  console.log('FCM push failed:', res.status, text.slice(0, 200));
  return false;
}
async function handlePushFcmSubscribe(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var token = body && typeof body.token === 'string' ? body.token.trim() : '';
  if (token.length < 100 || token.length > 4096 || /\s/.test(token)) return json({ success: false, message: 'Invalid token' }, 400);
  var endpoint = 'fcm:' + token;
  var subs = (await getPushSubscriptions(env, email)).filter(function (s) { return s.endpoint !== endpoint; });
  subs.push({ endpoint: endpoint, fcm: token, addedAt: new Date().toISOString() });
  await env.VOTES.put('push:' + email, JSON.stringify(subs.slice(-MAX_PUSH_SUBSCRIPTIONS)));
  return json({ success: true });
}
function validPushSubscription(sub) {
  return sub && typeof sub.endpoint === 'string' && /^https:\/\//.test(sub.endpoint) &&
    sub.keys && typeof sub.keys.p256dh === 'string' && typeof sub.keys.auth === 'string';
}

async function handlePushKey(request, env) {
  var keys = await getVapidKeys(env);
  return json({ success: true, publicKey: keys.publicKey });
}

async function handlePushSubscribe(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var sub = body && body.subscription;
  if (!validPushSubscription(sub)) return json({ success: false, message: 'Invalid subscription' }, 400);
  var subs = (await getPushSubscriptions(env, email)).filter(function (s) { return s.endpoint !== sub.endpoint; });
  subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, addedAt: new Date().toISOString() });
  await env.VOTES.put('push:' + email, JSON.stringify(subs.slice(-MAX_PUSH_SUBSCRIPTIONS)));
  return json({ success: true });
}

async function handlePushUnsubscribe(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var endpoint = ((body && body.endpoint) || '').toString();
  var subs = await getPushSubscriptions(env, email);
  await env.VOTES.put('push:' + email, JSON.stringify(subs.filter(function (s) { return s.endpoint !== endpoint; })));
  return json({ success: true });
}

async function handlePushTest(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var sent = await sendPushToMember(env, email, {
    title: 'MT3UK notifications are on',
    body: 'You will get alerts here for likes and comments on your builds, and replies to your comments.',
    url: '/my-builds.html'
  });
  return json({ success: true, sent: sent });
}

// Where a comment alert should open: the reel at the photo and comment, or
// an interview's comments.
function commentAlertUrl(file, commentId) {
  if (isInterviewThread(file)) return '/blog-' + file.slice('interview:'.length) + '.html#comments';
  return '/?photo=' + encodeURIComponent(file) + (commentId ? '&comment=' + encodeURIComponent(commentId) : '') + '#build-feed';
}

async function notifyCommentRecipients(env, ctx, file, commenterEmail, commenterName, text, parentAuthorEmail, commentId) {
  var ownerEmail = null;
  if (isInterviewThread(file)) {
    // Interviews have no photo owner: new comments go to the site owner.
    ownerEmail = SUBSCRIBERS_DIGEST_EMAIL;
  } else {
    var sidecarKey = 'gallery/' + file + '.json';
    var sidecar = null;
    try {
      var obj = await env.GALLERY_BUCKET.get(sidecarKey);
      if (obj) sidecar = await obj.json();
    } catch (e) {}
    ownerEmail = await sidecarOwnerEmail(env, file, sidecar);
  }

  var recipients = {};
  if (ownerEmail && ownerEmail !== commenterEmail) recipients[ownerEmail] = true;
  if (parentAuthorEmail && parentAuthorEmail !== commenterEmail) recipients[parentAuthorEmail] = true;
  var toEmails = Object.keys(recipients);
  if (!toEmails.length) return;

  var notify = async function () {
    await Promise.all(toEmails.map(async function (toEmail) {
      await addNotification(env, toEmail, {
        type: 'comment',
        file: file,
        commentId: commentId,
        fromName: commenterName,
        text: text,
        createdAt: new Date().toISOString()
      });
      // Members with push notifications on get those instead of emails.
      // The email still goes if no device could be reached.
      var pushed = await sendPushToMember(env, toEmail, {
        title: toEmail === ownerEmail ? 'New comment on your build' : 'New reply to your comment',
        body: commenterName + ': ' + text.slice(0, 140),
        url: commentAlertUrl(file, commentId)
      });
      if (!pushed && await wantsEmails(env, toEmail)) {
        try {
          await sendCommentNotificationEmail(env, toEmail, commenterName, text, file, commentId, toEmail !== ownerEmail);
        } catch (err) {
          console.log('Comment notification email failed:', err.message);
        }
      }
    }));
  };

  if (ctx && ctx.waitUntil) {
    ctx.waitUntil(notify());
  } else {
    await notify();
  }
}

async function sendSubscribersDigestIfUk8pm(env) {
  var now = new Date();
  var parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  var ukHour = parts.find(function (p) { return p.type === 'hour'; }).value;
  var ukMinute = parts.find(function (p) { return p.type === 'minute'; }).value;
  // Narrowed to the top of the 20:00 hour (not the whole hour) so that on a
  // busy site, far fewer concurrent requests are racing to claim the send
  // below - KV writes take up to ~60s to propagate globally, so a wide
  // window let a burst of simultaneous requests from different edge
  // locations all read "not sent yet" and each send a duplicate email. The
  // window is a few minutes wide (rather than exactly :00) so the */5 cron
  // trigger below - which can land a little after the scheduled tick - still
  // has a chance to catch it even without any site traffic to piggyback on.
  if (ukHour !== '20' || Number(ukMinute) >= 5) return;

  var todayStr = ukDateString(now);

  // Cache API is colo-local and consistent within a colo immediately, so it
  // catches most of the burst (same region) before falling through to the
  // slower, eventually-consistent KV check below as a cross-region backstop.
  var cache = caches.default;
  var cacheKey = new Request('https://mt3uk-cache.internal/subscribers-digest-lock/' + todayStr);
  if (await cache.match(cacheKey)) return;
  await cache.put(cacheKey, new Response('1', { headers: { 'Cache-Control': 'max-age=120' } }));

  var dedupKey = 'subscribers-digest-sent:' + todayStr;
  if (await env.VOTES.get(dedupKey)) return;
  // Claim the slot immediately so concurrent requests in the same minute don't double-send.
  await env.VOTES.put(dedupKey, '1', { expirationTtl: 60 * 60 * 24 * 3 });

  await sendSubscribersDigest(env);
}

async function sendSubscribersDigest(env) {
  if (!SUBSCRIBERS_DIGEST_ENABLED) return;
  var todayStr = ukDateString(new Date());
  var list = await env.VOTES.list({ prefix: 'subscriber:' });
  var subscribers = await Promise.all(list.keys.map(async function (k) {
    var raw = await env.VOTES.get(k.name);
    var files = [];
    try { files = JSON.parse(raw) || []; } catch (e) {}
    return { email: k.name.slice('subscriber:'.length), buildCount: files.length };
  }));
  subscribers.sort(function (a, b) { return a.email.localeCompare(b.email); });

  var lines = subscribers.length
    ? subscribers.map(function (s) {
        return s.email + ' — ' + s.buildCount + ' build' + (s.buildCount === 1 ? '' : 's');
      }).join('\n')
    : 'No subscribers yet.';

  var subject = 'My Builds subscribers, ' + todayStr + ' (' + subscribers.length + ' total)';
  var body = 'Daily My Builds subscriber list for ' + todayStr + '.\n\n' +
    'Total subscribers: ' + subscribers.length + '\n\n' + lines;

  var message = mailMessage(
    MY_BUILDS_FROM_EMAIL,
    SUBSCRIBERS_DIGEST_EMAIL,
    rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, body)
  );
  await env.SEND_EMAIL.send(message);
}

// The photo list a member's garage reads. A Laps-only account keeps its own (laps-files:), so adding a photo does not
// make it a subscriber. Its list from before that is read from its subscriber record until it moves.
async function subscriberFilesKey(env, email) {
  return (await isLapsOnlyAccount(env, email)) ? 'laps-files:' + email : 'subscriber:' + email;
}

async function getSubscriberFiles(env, email) {
  var key = await subscriberFilesKey(env, email);
  var raw = await env.VOTES.get(key);
  if (!raw && key !== 'subscriber:' + email) raw = await env.VOTES.get('subscriber:' + email);
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

async function addSubscriberFiles(env, email, files) {
  var key = await subscriberFilesKey(env, email);
  var isNew = (await env.VOTES.get(key)) === null;
  var existing = await getSubscriberFiles(env, email);
  files.forEach(function (f) {
    if (existing.indexOf(f) === -1) existing.push(f);
  });
  await env.VOTES.put(key, JSON.stringify(existing));
  // A Laps-only account is not a subscriber, so it is not marked as one.
  if (isNew && key.indexOf('subscriber:') === 0) await markSubscriberSince(env, email);
}

// When a member was added, for the admin page. Recorded when a member's
// record is first created; members from before this existed fall back to
// their earliest photo's upload date there.
async function markSubscriberSince(env, email) {
  await env.VOTES.put('subscriber-since:' + email, new Date().toISOString());
}

async function removeSubscriberFile(env, email, file) {
  var existing = await getSubscriberFiles(env, email);
  var idx = existing.indexOf(file);
  if (idx === -1) return;
  existing.splice(idx, 1);
  await env.VOTES.put(await subscriberFilesKey(env, email), JSON.stringify(existing));
}

// My Garage sessions are signed tokens (email and expiry, with an HMAC), so
// checking one needs no KV read. A session saved to KV could be missing for
// up to a minute at other Cloudflare locations, which signed members straight
// back out when they reopened the iPhone Home Screen app. Changing ADMIN_KEY
// signs everyone out. Older random tokens in KV still work until they expire.
var sessionHmacKeyPromise = null;

function sessionHmacKey(env) {
  if (!sessionHmacKeyPromise) {
    sessionHmacKeyPromise = crypto.subtle.digest('SHA-256', new TextEncoder().encode('mt3uk-session-v1:' + (env.ADMIN_KEY || '')))
      .then(function (raw) {
        return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
      });
  }
  return sessionHmacKeyPromise;
}

function base64UrlFromBytes(bytes) {
  var bin = '';
  for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function bytesFromBase64Url(str) {
  var s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  var bin = atob(s);
  var out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------- Passkeys (WebAuthn) ----------
// Members can sign in with Face ID, a fingerprint or their device's screen
// lock instead of an emailed code. Only the public key is stored:
// passkeys:<email> (a list), and passkey-cred:<credential id> -> email to
// find the member at sign-in. Challenges are one-use keys that expire in
// 5 minutes. Signatures are checked here with WebCrypto (ES256 or RS256).
var PASSKEY_RP_ID = 'mt3uk.com';
var PASSKEY_ORIGINS = ['https://mt3uk.com', 'https://www.mt3uk.com', 'https://laps.mt3uk.com'];
var PASSKEY_CHALLENGE_TTL = 300;
var MAX_PASSKEYS = 10;

function passkeysKey(email) { return 'passkeys:' + email; }
function passkeyCredKey(id) { return 'passkey-cred:' + id; }

async function getPasskeys(env, email) {
  var list = await getJsonKey(env, passkeysKey(email), []);
  return Array.isArray(list) ? list : [];
}

function randomBase64Url(bytes) {
  var b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return base64UrlFromBytes(b);
}

// A small CBOR reader: enough for WebAuthn attestation objects and COSE keys.
function cborDecode(bytes, start) {
  var pos = start || 0;
  function read() {
    var first = bytes[pos++];
    var major = first >> 5;
    var info = first & 31;
    var len = info;
    if (info === 24) { len = bytes[pos]; pos += 1; }
    else if (info === 25) { len = (bytes[pos] << 8) | bytes[pos + 1]; pos += 2; }
    else if (info === 26) { len = ((bytes[pos] << 24) >>> 0) + (bytes[pos + 1] << 16) + (bytes[pos + 2] << 8) + bytes[pos + 3]; pos += 4; }
    else if (info === 27) {
      len = 0;
      for (var k = 0; k < 8; k++) len = len * 256 + bytes[pos + k];
      pos += 8;
    } else if (info > 27) throw new Error('Unsupported CBOR');
    if (major === 0) return len;
    if (major === 1) return -1 - len;
    if (major === 2) { var b = bytes.slice(pos, pos + len); pos += len; return b; }
    if (major === 3) { var t = new TextDecoder().decode(bytes.slice(pos, pos + len)); pos += len; return t; }
    if (major === 4) { var arr = []; for (var i = 0; i < len; i++) arr.push(read()); return arr; }
    if (major === 5) { var map = new Map(); for (var j = 0; j < len; j++) { var key = read(); map.set(key, read()); } return map; }
    if (major === 7) { if (info === 20) return false; if (info === 21) return true; if (info === 22) return null; }
    throw new Error('Unsupported CBOR');
  }
  var value = read();
  return { value: value, end: pos };
}

function parseAuthData(authData) {
  if (!authData || authData.length < 37) throw new Error('Bad authenticator data');
  var out = {
    rpIdHash: authData.slice(0, 32),
    flags: authData[32],
    signCount: ((authData[33] << 24) >>> 0) + (authData[34] << 16) + (authData[35] << 8) + authData[36]
  };
  if (out.flags & 0x40) {
    var idLen = (authData[53] << 8) | authData[54];
    out.credentialId = authData.slice(55, 55 + idLen);
    out.coseKey = cborDecode(authData, 55 + idLen).value;
  }
  return out;
}

// COSE public key -> { alg, jwk } for crypto.subtle.importKey('jwk', ...).
function coseToJwk(cose) {
  if (!(cose instanceof Map)) throw new Error('Bad key');
  var kty = cose.get(1);
  var alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    return { alg: -7, jwk: { kty: 'EC', crv: 'P-256', x: base64UrlFromBytes(cose.get(-2)), y: base64UrlFromBytes(cose.get(-3)), ext: true } };
  }
  if (kty === 3 && alg === -257) {
    return { alg: -257, jwk: { kty: 'RSA', n: base64UrlFromBytes(cose.get(-1)), e: base64UrlFromBytes(cose.get(-2)), alg: 'RS256', ext: true } };
  }
  throw new Error('Unsupported passkey type');
}

// WebAuthn ECDSA signatures are DER; WebCrypto wants r and s side by side.
function derToRawEcdsa(der) {
  var pos = 2;
  if (der[1] & 0x80) pos = 2 + (der[1] & 0x7f);
  function int() {
    if (der[pos] !== 0x02) throw new Error('Bad signature');
    var len = der[pos + 1];
    var v = der.slice(pos + 2, pos + 2 + len);
    pos += 2 + len;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    var out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  }
  var r = int();
  var sBytes = int();
  var raw = new Uint8Array(64);
  raw.set(r, 0);
  raw.set(sBytes, 32);
  return raw;
}

async function verifyPasskeySignature(stored, data, signature) {
  if (stored.alg === -7) {
    var ecKey = await crypto.subtle.importKey('jwk', stored.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, ecKey, derToRawEcdsa(signature), data);
  }
  if (stored.alg === -257) {
    var rsaKey = await crypto.subtle.importKey('jwk', stored.jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5', rsaKey, signature, data);
  }
  return false;
}

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Checks clientDataJSON and uses up its challenge. Returns the challenge
// record, or null.
async function checkClientData(env, clientDataBytes, type) {
  var clientData;
  try { clientData = JSON.parse(new TextDecoder().decode(clientDataBytes)); } catch (e) { return null; }
  if (!clientData || clientData.type !== type || clientData.crossOrigin === true) return null;
  if (PASSKEY_ORIGINS.indexOf(clientData.origin) === -1) return null;
  var challenge = String(clientData.challenge || '');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(challenge)) return null;
  var key = 'passkey-challenge:' + challenge;
  var record = await getJsonKey(env, key, null);
  if (!record) return null;
  await env.VOTES.delete(key);
  return record;
}

async function rpIdHash() {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(PASSKEY_RP_ID)));
}

function passkeySummary(list) {
  return list.map(function (k) { return { id: k.id, name: k.name || 'Passkey', created: k.created || '', lastUsed: k.lastUsed || '' }; });
}

async function handlePasskeyRegisterOptions(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var list = await getPasskeys(env, email);
  if (list.length >= MAX_PASSKEYS) return json({ success: false, message: 'You have the most passkeys allowed. Remove one in Profile first.' }, 400);
  var challenge = randomBase64Url(32);
  await env.VOTES.put('passkey-challenge:' + challenge, JSON.stringify({ type: 'register', email: email }), { expirationTtl: PASSKEY_CHALLENGE_TTL });
  var profile = await getProfileRecord(env, email);
  return json({
    success: true,
    publicKey: {
      challenge: challenge,
      rp: { id: PASSKEY_RP_ID, name: 'MT3UK' },
      user: { id: base64UrlFromBytes(new TextEncoder().encode(await ownerKey(email))), name: email, displayName: publicName(profile) || email },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
      excludeCredentials: list.map(function (k) { return { type: 'public-key', id: k.id }; }),
      attestation: 'none',
      timeout: 120000
    }
  });
}

async function handlePasskeyRegisterVerify(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var failed = json({ success: false, message: 'The passkey could not be set up. Please try again.' }, 400);
  try {
    var response = (body && body.response) || {};
    var record = await checkClientData(env, bytesFromBase64Url(response.clientDataJSON || ''), 'webauthn.create');
    if (!record || record.type !== 'register' || record.email !== email) return failed;
    var attestation = cborDecode(bytesFromBase64Url(response.attestationObject || '')).value;
    var auth = parseAuthData(attestation.get('authData'));
    if (!sameBytes(auth.rpIdHash, await rpIdHash()) || !(auth.flags & 0x01) || !auth.credentialId) return failed;
    var id = base64UrlFromBytes(auth.credentialId);
    if (body.id && body.id !== id) return failed;
    var key = coseToJwk(auth.coseKey);
    var owner = await env.VOTES.get(passkeyCredKey(id));
    if (owner && owner !== email) return failed;
    var list = (await getPasskeys(env, email)).filter(function (k) { return k.id !== id; });
    list.push({
      id: id, alg: key.alg, jwk: key.jwk, counter: auth.signCount,
      name: String((body && body.name) || 'Passkey').replace(/[^\w .()'-]/g, '').slice(0, 40) || 'Passkey',
      created: new Date().toISOString()
    });
    await env.VOTES.put(passkeysKey(email), JSON.stringify(list.slice(-MAX_PASSKEYS)));
    await env.VOTES.put(passkeyCredKey(id), email);
    return json({ success: true, passkeys: passkeySummary(list) });
  } catch (err) {
    console.log('Passkey register failed:', err.message);
    return failed;
  }
}

async function handlePasskeyLoginOptions(request, env) {
  var challenge = randomBase64Url(32);
  await env.VOTES.put('passkey-challenge:' + challenge, JSON.stringify({ type: 'login' }), { expirationTtl: PASSKEY_CHALLENGE_TTL });
  return json({ success: true, publicKey: { challenge: challenge, rpId: PASSKEY_RP_ID, userVerification: 'preferred', allowCredentials: [], timeout: 120000 } });
}

async function handlePasskeyLoginVerify(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var failed = json({ success: false, message: 'That passkey didn’t work. Sign in with an email code instead, then set up the passkey again in Profile.' }, 400);
  try {
    var response = (body && body.response) || {};
    var clientDataBytes = bytesFromBase64Url(response.clientDataJSON || '');
    var record = await checkClientData(env, clientDataBytes, 'webauthn.get');
    if (!record || record.type !== 'login') return failed;
    var id = String((body && body.id) || '');
    var email = id ? await env.VOTES.get(passkeyCredKey(id)) : null;
    if (!email) return failed;
    var list = await getPasskeys(env, email);
    var stored = list.filter(function (k) { return k.id === id; })[0];
    if (!stored) return failed;
    var authData = bytesFromBase64Url(response.authenticatorData || '');
    var auth = parseAuthData(authData);
    if (!sameBytes(auth.rpIdHash, await rpIdHash()) || !(auth.flags & 0x01)) return failed;
    var clientHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
    var signed = new Uint8Array(authData.length + clientHash.length);
    signed.set(authData, 0);
    signed.set(clientHash, authData.length);
    if (!(await verifyPasskeySignature(stored, signed, bytesFromBase64Url(response.signature || '')))) return failed;
    // A counter that goes backwards means a copied key.
    if (stored.counter && auth.signCount && auth.signCount <= stored.counter) return failed;
    stored.counter = auth.signCount;
    stored.lastUsed = new Date().toISOString();
    await env.VOTES.put(passkeysKey(email), JSON.stringify(list));
    var session = await createSession(env, email);
    return json({ success: true, session: session, email: email });
  } catch (err) {
    console.log('Passkey sign-in failed:', err.message);
    return failed;
  }
}

async function handlePasskeyList(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  return json({ success: true, passkeys: passkeySummary(await getPasskeys(env, email)) });
}

async function handlePasskeyDelete(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { body = {}; }
  var id = String((body && body.id) || '');
  var list = await getPasskeys(env, email);
  var kept = list.filter(function (k) { return k.id !== id; });
  if (kept.length !== list.length) {
    await env.VOTES.put(passkeysKey(email), JSON.stringify(kept));
    if ((await env.VOTES.get(passkeyCredKey(id))) === email) await env.VOTES.delete(passkeyCredKey(id));
  }
  return json({ success: true, passkeys: passkeySummary(kept) });
}

// Sign-ins (sessions). A sign-in lasts 30 days from when it was last used:
// js/account-bar.js asks /session/refresh once a day for a renewed one, so
// active members stay signed in and an unused device is signed out.
// s2.<email>.<expires>.<version>.<signature>. The version is the member's
// session-version: "Sign out of all devices" in Profile raises it, which
// ends every existing sign-in. Older s1 sign-ins (no version) and the old
// stored ones count as version 0.
var SESSION_IDLE_SECONDS = 30 * 24 * 60 * 60;
var SESSION_RENEW_AFTER_SECONDS = 24 * 60 * 60;

function sessionVersionKey(email) { return 'session-version:' + email; }

async function getSessionVersion(env, email) {
  return Number(await env.VOTES.get(sessionVersionKey(email))) || 0;
}

async function createSession(env, email) {
  var expires = Math.floor(Date.now() / 1000) + SESSION_IDLE_SECONDS;
  var version = await getSessionVersion(env, email);
  var payload = 's2.' + base64UrlFromBytes(new TextEncoder().encode(email)) + '.' + expires + '.' + version;
  var sig = await crypto.subtle.sign('HMAC', await sessionHmacKey(env), new TextEncoder().encode(payload));
  return payload + '.' + base64UrlFromBytes(new Uint8Array(sig));
}

// Details of a valid sign-in token, or null: { email, expires, version }.
async function readSession(env, token) {
  if (!token) return null;
  var parts = token.split('.');
  var signed = null;
  if (parts.length === 5 && parts[0] === 's2') signed = { email: parts[1], expires: Number(parts[2]), version: Number(parts[3]) || 0, sig: parts[4], payload: parts.slice(0, 4).join('.') };
  else if (parts.length === 4 && parts[0] === 's1') signed = { email: parts[1], expires: Number(parts[2]), version: 0, sig: parts[3], payload: parts.slice(0, 3).join('.') };
  var email;
  var info;
  if (signed) {
    if (!env.ADMIN_KEY || !(signed.expires > Date.now() / 1000)) return null;
    try {
      var ok = await crypto.subtle.verify('HMAC', await sessionHmacKey(env), bytesFromBase64Url(signed.sig), new TextEncoder().encode(signed.payload));
      if (!ok) return null;
      email = new TextDecoder().decode(bytesFromBase64Url(signed.email));
    } catch (e) {
      return null;
    }
    info = { email: email, expires: signed.expires, version: signed.version };
  } else {
    email = await env.VOTES.get('my-builds-session:' + token);
    if (!email) return null;
    info = { email: email, expires: 0, version: 0 };
  }
  if (info.version !== (await getSessionVersion(env, info.email))) return null;
  return info;
}

async function resolveSession(request, env) {
  var info = await readSession(env, request.headers.get('X-Session-Token'));
  return info ? info.email : null;
}

// Sign-in handover between mt3uk.com and laps.mt3uk.com. A sign-in is kept in the browser per address, so a member
// signed in on one would land signed out on the other. js/account-bar.js asks for a one-time code when a signed-in
// member follows a link to the other address (POST /session/handover), puts it in the link's #, and the page there
// swaps it for a sign-in of its own (POST /session/handover/redeem). A code is random, works once and lasts 2 minutes.
// The admin viewer token (X-Admin-Viewer, kept per address too) is carried the same way, with or without a sign-in,
// so the admin can open a private session on any address (mt3uk.com, laps.mt3uk.com, admin.mt3uk.com) once the key
// has been entered on one; the code gives the same token back after checking it is still good.
var HANDOVER_TTL_SECONDS = 120;
async function handleSessionHandover(request, env) {
  var email = await resolveSession(request, env);
  var viewer = String(request.headers.get('X-Admin-Viewer') || '');
  var adminViewer = viewer && (await isAdminViewerToken(env, viewer)) ? viewer : '';
  if (!email && !adminViewer) return json({ success: false, message: 'Please sign in again' }, 401);
  var body = {};
  try { body = await request.json(); } catch (e) { body = {}; }
  var code = randomToken();
  var firstName = String((body && body.firstName) || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
  await env.VOTES.put('session-handover:' + code, JSON.stringify({ email: email || '', firstName: firstName, adminViewer: adminViewer }), { expirationTtl: HANDOVER_TTL_SECONDS });
  return json({ success: true, code: code });
}
async function handleSessionHandoverRedeem(request, env) {
  var body = {};
  try { body = await request.json(); } catch (e) { body = {}; }
  var code = String((body && body.code) || '');
  if (!/^[a-f0-9]{64}$/.test(code)) return json({ success: false, message: 'That link has run out. Please sign in.' }, 400);
  var key = 'session-handover:' + code;
  var raw = await env.VOTES.get(key);
  if (!raw) return json({ success: false, message: 'That link has run out. Please sign in.' }, 404);
  await env.VOTES.delete(key);
  var held = {};
  try { held = JSON.parse(raw) || {}; } catch (e) { held = {}; }
  if (!held.email && !held.adminViewer) return json({ success: false, message: 'That link has run out. Please sign in.' }, 404);
  var out = { success: true };
  if (held.email) { out.session = await createSession(env, held.email); out.email = held.email; out.firstName = held.firstName || ''; }
  if (held.adminViewer && (await isAdminViewerToken(env, held.adminViewer))) {
    var av = {};
    try { av = JSON.parse(await env.VOTES.get('admin-viewer:' + held.adminViewer)) || {}; } catch (e) { av = {}; }
    out.adminViewer = { token: held.adminViewer, expires: av.expires || 0 };
  }
  if (!out.session && !out.adminViewer) return json({ success: false, message: 'That link has run out. Please sign in.' }, 404);
  return json(out);
}

// GET /session/refresh: a renewed sign-in (30 more days) once the current
// one is a day old; 401 when it has run out or been signed out.
async function handleSessionRefresh(request, env) {
  var info = await readSession(env, request.headers.get('X-Session-Token'));
  if (!info) return json({ success: false, message: 'Please sign in again' }, 401);
  var now = Math.floor(Date.now() / 1000);
  var renew = !info.expires || info.expires - now < SESSION_IDLE_SECONDS - SESSION_RENEW_AFTER_SECONDS;
  return json({ success: true, session: renew ? await createSession(env, info.email) : null });
}

// POST /session/sign-out-all: ends every sign-in for this member, on every
// device, including this one.
async function handleSessionSignOutAll(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  await env.VOTES.put(sessionVersionKey(email), String((await getSessionVersion(env, email)) + 1));
  return json({ success: true });
}

function carRecordKey(carId) {
  return 'gallery/cars/' + carId + '.json';
}

async function getCarRecord(env, carId) {
  try {
    var obj = await env.GALLERY_BUCKET.get(carRecordKey(carId));
    if (!obj) return null;
    return await obj.json();
  } catch (e) {
    return null;
  }
}

// Car records sit in the public photo bucket, so they never hold the
// owner's email (older ones lose it in moveSidecarEmails).
async function saveCarRecord(env, car) {
  car = Object.assign({}, car);
  delete car.email;
  await env.GALLERY_BUCKET.put(carRecordKey(car.id), JSON.stringify(car, null, 2) + '\n', {
    httpMetadata: { contentType: 'application/json' }
  });
}

async function deleteCarRecord(env, carId) {
  await env.GALLERY_BUCKET.delete(carRecordKey(carId));
  await env.VOTES.delete(carDetailsKey(carId));
  await env.VOTES.delete(carOwnerKey(carId));
  await deleteCarTrackData(env, carId);
}

// Cars added without a photo (Laps: "Add your car"). A car is otherwise found from its photos, so a member's
// photoless cars are listed in one KV key (memberCarsKey, read with get()), and each car's owner is kept in KV
// (carOwnerKey), never in the public car record. Such a car keeps both even once it has photos, so deleting its
// last photo leaves the car (and its Track sessions) in place.
var MEMBER_CARS_MAX = 20;
function memberCarsKey(email) { return 'member-cars:' + email; }
function carOwnerKey(carId) { return 'car-owner:' + carId; }
async function getMemberCars(env, email) {
  var list = await getJsonKey(env, memberCarsKey(email), []);
  return Array.isArray(list) ? list.filter(function (id) { return typeof id === 'string'; }) : [];
}

// POST /my-builds/car/new { make, model, year, vehicleType, name }: a car with no photo. A car of another make is
// kept in the garage (garageOnly), as from My Garage; a Tesla's photos, once added, go in the Gallery as usual.
async function handleMyBuildsCarNew(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var make = cleanModText(body && body.make, 40);
  if (!make) return json({ success: false, message: 'Choose or type the make.' }, 400);
  var details = cleanCarModel(Object.assign({}, body, { make: make }), make);
  if (!details.model) return json({ success: false, message: 'Type the model.' }, 400);
  details.make = make;
  details.vehicleType = details.vehicleType || 'car';
  var mine = await getMemberCars(env, email);
  if (mine.length >= MEMBER_CARS_MAX) return json({ success: false, message: 'You have added the most cars we keep without a photo. Add a photo to one in My Garage, or remove one you no longer have.' }, 400);
  var title = details.model.toLowerCase().indexOf(make.toLowerCase()) === 0 ? details.model : make + ' ' + details.model;
  var name = cleanModText(body && body.name, 150) || title;
  var tesla = make.toLowerCase() === 'tesla' && !NON_TESLA_MODELS[details.model];
  if (tesla) details.make = 'Tesla';
  var id = randomToken();
  var color = CAR_COLORS.indexOf(body.color) !== -1 ? body.color : '';
  var record = { id: id, name: name, photos: [], mods: [], color: color, createdAt: new Date().toISOString(), noPhoto: true };
  var lapsOnly = await isLapsOnlyAccount(env, email);
  if (!tesla || lapsOnly) record.garageOnly = true;
  await saveCarRecord(env, record);
  await saveCarDetails(env, id, details);
  await env.VOTES.put(carOwnerKey(id), email);
  mine.push(id);
  await env.VOTES.put(memberCarsKey(email), JSON.stringify(mine));
  return json({ success: true, car: { id: id, name: name, make: details.make, model: details.model, year: details.year || '', vehicleType: details.vehicleType, garageOnly: !tesla || lapsOnly, photos: [] } });
}

// POST /my-builds/car/remove { carId }: removes a car added without a photo, while it has none, with its Track
// sessions. A car with photos goes when its last photo is deleted, as before.
async function handleMyBuildsCarRemove(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var carId = String((body && body.carId) || '');
  var mine = await getMemberCars(env, email);
  if (mine.indexOf(carId) === -1) return json({ success: false, message: 'That car is not linked to your account' }, 403);
  var record = await getCarRecord(env, carId);
  if (record && (record.photos || []).length) return json({ success: false, message: 'This car has photos: delete them in My Garage first.' }, 400);
  await deleteCarRecord(env, carId);
  await env.VOTES.put(memberCarsKey(email), JSON.stringify(mine.filter(function (id) { return id !== carId; })));
  return json({ success: true });
}

// A car's model and its mods list, as built in My Garage. Kept in KV, not
// with the car record in the photo bucket, because it holds things only the
// owner sees (fitted dates, who fitted it, cost, plans). Everyone else sees
// the flat mods list made from it by specsToMods().
function carDetailsKey(carId) {
  return 'car-details:' + carId;
}

async function getCarDetails(env, carId) {
  try {
    var raw = await env.VOTES.get(carDetailsKey(carId));
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

async function saveCarDetails(env, carId, details) {
  await env.VOTES.put(carDetailsKey(carId), JSON.stringify(details));
}

var CAR_MODELS = ['Model 3', 'Model Y', 'Model S', 'Model X', 'Hyundai Ioniq 5 N', 'Hyundai Ioniq 6 N', 'Porsche Taycan'];
// A car (or bike) can also have a make and a vehicle type. Cars saved before these existed have neither, and count as cars.
var VEHICLE_TYPES = ['car', 'bike'];

// Which wheels are driven: 'FWD', 'RWD' or 'AWD', from the make, model and version, or '' when it cannot be told
// (and for bikes). The version settles it where it says (Long Range AWD, Rear-Wheel Drive, 4S, xDrive, Dual Motor);
// a model built one way only is known from its name. Kept the same in js/vehicle-data.js and the worker (a test
// checks they agree).
var DRIVES = ['FWD', 'RWD', 'AWD'];
var FIXED_DRIVE = {
  'tesla|model x': 'AWD', 'tesla|cybertruck': 'AWD', 'tesla|roadster': 'RWD',
  'hyundai|ioniq 5 n': 'AWD', 'hyundai|ioniq 6 n': 'AWD', 'hyundai|ioniq 5': 'RWD', 'hyundai|ioniq 6': 'RWD', 'hyundai|ioniq 9': 'RWD', 'hyundai|kona n': 'FWD',
  'hyundai|kona electric': 'FWD', 'hyundai|i20 n': 'FWD', 'hyundai|i30 n': 'FWD', 'hyundai|i30 fastback n': 'FWD', 'hyundai|inster': 'FWD',
  'kia|ev6 gt': 'AWD', 'kia|ev6': 'RWD', 'kia|ev9': 'RWD',
  'porsche|718 cayman': 'RWD', 'porsche|718 boxster': 'RWD',
  'polestar|3': 'AWD', 'polestar|4': 'AWD',
  'bmw|i4 m50': 'AWD', 'bmw|ix m60': 'AWD', 'bmw|i5 m60': 'AWD', 'bmw|m2': 'RWD', 'bmw|m3': 'RWD', 'bmw|m4': 'RWD',
  'audi|rs e-tron gt': 'AWD', 'audi|e-tron gt': 'AWD', 'audi|rs3': 'AWD', 'audi|rs6': 'AWD',
  'mercedes-benz|eqe amg': 'AWD', 'mercedes-benz|eqs amg': 'AWD', 'mercedes-benz|amg gt': 'RWD',
  'lotus|eletre': 'AWD', 'lotus|emeya': 'AWD', 'lotus|emira': 'RWD', 'lotus|elise': 'RWD', 'lotus|exige': 'RWD', 'lotus|evora': 'RWD',
  'lucid|air': 'AWD', 'rimac|nevera': 'AWD', 'mg|cyberster': 'RWD', 'mg|mg4 xpower': 'AWD',
  'ford|mustang mach-e': 'RWD', 'ford|mustang mach-e gt': 'AWD', 'ford|focus st': 'FWD', 'ford|fiesta st': 'FWD',
  'volkswagen|id.3': 'RWD', 'volkswagen|id.4 gtx': 'AWD', 'volkswagen|id. buzz': 'RWD', 'volkswagen|golf r': 'AWD', 'volkswagen|golf gti': 'FWD',
  'cupra|born': 'RWD', 'cupra|leon': 'FWD', 'mini|cooper se': 'FWD', 'mini|john cooper works': 'FWD',
  'renault|megane e-tech': 'FWD', 'renault|clio': 'FWD', 'alpine|a110': 'RWD', 'alpine|a290': 'FWD',
  'nissan|ariya': 'FWD', 'nissan|leaf': 'FWD', 'nissan|gt-r': 'AWD',
  'honda|civic type r': 'FWD', 'honda|s2000': 'RWD', 'toyota|gr86': 'RWD', 'toyota|gr yaris': 'AWD', 'toyota|supra': 'RWD',
  'subaru|brz': 'RWD', 'subaru|wrx sti': 'AWD', 'mazda|mx-5': 'RWD'
};
// The make, model and version a vehicle's wheels are judged by, lowercased: older cars carry the make inside the
// model (Hyundai Ioniq 5 N) or have none (a Tesla), and a model typed with its trim (911 GT3, Taycan 4S, Model 3
// Performance) is a model and a version.
function driveParts(v) {
  v = v || {};
  var make = String(v.make || '').trim().toLowerCase(), model = String(v.model || '').trim().toLowerCase(), ver = String(v.version || '').trim().toLowerCase();
  if (make && model.indexOf(make + ' ') === 0) model = model.slice(make.length + 1);
  if (!make) {
    var m = /^(hyundai|porsche|kia)\s+/.exec(model);
    if (m) { make = m[1]; model = model.slice(m[0].length); } else if (/^(model [3sxy]|cybertruck|roadster)\b/.test(model)) make = 'tesla';
  }
  var m2 = /^(model [3sxy]|taycan|911|macan electric|cybertruck|ev6|ioniq [56])\s+(.+)$/.exec(model);
  if (m2 && !/^(gt|n)$/.test(m2[2])) { model = m2[1]; ver = (m2[2] + ' ' + ver).trim(); }
  return { make: make, model: model, ver: ver, year: Number(v.year) || 0, bike: v.vehicleType === 'bike' };
}
// A model's key in the admin's defaults by model ('tesla|model 3').
function driveModelKey(v) { var p = driveParts(v); return p.make + '|' + p.model; }
// What the version (or the year) says about the wheels, or '' when it says nothing: the words in it (Long Range
// AWD, Rear-Wheel Drive, xDrive, Dual Motor), a Tesla's or a Taycan's trim, a Polestar 2's or an NSX's year.
function driveSaid(p) {
  var make = p.make, model = p.model, ver = p.ver, text = model + ' ' + ver;
  if (/\b(awd|4wd|xdrive|4matic|4motion|quattro|dual[ -]motor|all-wheel|e-4orce|4drive|all4|4x4)\b/.test(text)) return 'AWD';
  if (/\b(rwd|rear[ -]wheel)\b/.test(text)) return 'RWD';
  if (/\b(fwd|front[ -]wheel)\b/.test(text)) return 'FWD';
  if (make === 'tesla') {
    if (model === 'model 3' || model === 'model y') return /performance|long range/.test(ver) ? 'AWD' : /standard|mid range/.test(ver) ? 'RWD' : '';
    if (model === 'model s') return /^p?\d+d$|plaid|long range|performance|raven/.test(ver) ? 'AWD' : /^p?\d+\+?$/.test(ver) ? 'RWD' : '';
  }
  if (make === 'porsche') {
    if (model === 'taycan') return /^(4|4s|gts|turbo)\b|cross turismo|sport turismo/.test(ver) ? 'AWD' : '';
    if (model === 'macan electric') return /^(4|turbo)\b/.test(ver) ? 'AWD' : '';
    if (model === '911') return /carrera 4|targa 4|turbo|dakar/.test(ver) ? 'AWD' : '';
  }
  if (make === 'polestar') {
    if (/single|standard range/.test(ver)) return model === '2' && p.year && p.year < 2024 ? 'FWD' : 'RWD';
    if (model === '2') return /dual|performance/.test(ver) ? 'AWD' : '';
  }
  if (make === 'lucid' && /pure/.test(ver)) return 'RWD';
  if (make === 'mg' && model === 'cyberster' && /\bgt\b/.test(ver)) return 'AWD';
  if (make === 'mercedes-benz' && model === 'amg gt' && /4[ -]door/.test(ver)) return 'AWD';
  if (make === 'volkswagen' && model === 'id. buzz' && /gtx/.test(ver)) return 'AWD';
  if (make === 'honda' && model === 'nsx') return p.year ? (p.year >= 2016 ? 'AWD' : 'RWD') : '';
  return '';
}
// What the model alone says: one built one way, or the usual one (a Taycan, Macan or 911 is RWD unless its trim says).
function driveModel(p) {
  if (p.make === 'porsche' && (p.model === 'taycan' || p.model === 'macan electric' || p.model === '911')) return 'RWD';
  return FIXED_DRIVE[p.make + '|' + p.model] || '';
}
function driveFor(v) {
  var p = driveParts(v);
  if (p.bike) return '';
  return driveSaid(p) || driveModel(p);
}
// The rule with the admin's defaults by model (set on the Vehicles panel, kept in the vehicle library as
// { 'kia|ev6': 'RWD' }) laid on: what the version says still wins, else the model's default, else the model alone.
function driveWith(v, defaults) {
  var p = driveParts(v);
  if (p.bike) return '';
  // A variant of its own (make|model|version) set on the Vehicles panel comes first, then what the version says,
  // then the model's default, then the model alone.
  var dv = defaults && p.ver ? defaults[p.make + '|' + p.model + '|' + p.ver] : '';
  if (dv && DRIVES.indexOf(dv) !== -1) return dv;
  var d = defaults ? defaults[p.make + '|' + p.model] : '';
  return driveSaid(p) || (d && DRIVES.indexOf(d) !== -1 ? d : '') || driveModel(p);
}

// A car's driven wheels: what its owner (or the admin) set on the car, else what its make, model and version say,
// with the admin's defaults by model (getVehicleDrives) laid on.
function carDrive(details, defaults) {
  if (details && DRIVES.indexOf(details.drive) !== -1) return details.drive;
  return driveWith(details || {}, defaults);
}
// The admin's driven wheels by model, from the vehicle library (one key, get()).
async function getVehicleDrives(env) {
  var lib = await getJsonKey(env, VEHICLE_LIBRARY_KEY, {});
  return lib && lib.drives && typeof lib.drives === 'object' ? lib.drives : {};
}

// The listed models that are not Teslas, with their make. Since October 2026 only Teslas go straight into the
// Gallery: these, like any other make, are kept in the owner's garage unless MT3UK shows them.
var NON_TESLA_MODELS = { 'Hyundai Ioniq 5 N': 'Hyundai', 'Hyundai Ioniq 6 N': 'Hyundai', 'Porsche Taycan': 'Porsche' };

// The areas of the mods builder (js/mods-builder.js has the labels and
// choices). fields: text answers. kinds: bodywork's separate jobs.
// picks: things to tick. items: free text lines.
var COILOVER_SETTINGS = ['road', 'track'].reduce(function (all, use) {
  return all.concat([use + 'ReboundFront', use + 'ReboundRear', use + 'CompressionFront', use + 'CompressionRear']);
}, []);
var MOD_AREAS = {
  wheels: { label: 'Wheels', fields: ['make', 'model', 'sizeFront', 'sizeRear', 'width', 'offset', 'finish', 'type'] },
  tyres: { label: 'Tyres', fields: ['make', 'model', 'size'] },
  // Coilovers also have rebound and compression settings for road and
  // track, front and rear, shown on the build (notes stay owner only).
  suspension: { label: 'Suspension', fields: ['type', 'make', 'model', 'drop', 'notes'].concat(COILOVER_SETTINGS) },
  // Front and rear (calipers, discs, pads are older saves, shown as Brakes).
  brakes: { label: 'Brakes', fields: ['frontCalipers', 'frontDiscs', 'frontPads', 'rearCalipers', 'rearDiscs', 'rearPads', 'fluid', 'calipers', 'discs', 'pads'],
    moreFields: ['part', 'makeModel'] },
  bodywork: { label: 'Bodywork', kinds: {
    wrap: ['make', 'colour'], ppf: ['make', 'model', 'coverage'], tint: ['front', 'rear'],
    aero: ['parts', 'make', 'material'], dechrome: ['what'], lights: ['what']
  }, moreFields: ['part', 'makeModel'] },
  interior: { label: 'Interior', picks: ['Seats', 'Wheel or yoke', 'Carbon trim', 'Mats', 'Screens', 'Wraps'], fields: ['makeModel', 'details'] },
  performance: { label: 'Performance', picks: ['Acceleration Boost', 'Cooling', 'Other'], fields: ['makeModel', 'details'] },
  audio: { label: 'Audio and tech', picks: ['Speakers', 'Amp', 'Sub', 'Dashcam', 'Chargers'], fields: ['makeModel', 'details'] },
  other: { label: 'Anything else', items: true }
};
var MOD_KIND_LABELS = { wrap: 'Wrap', ppf: 'PPF', tint: 'Tint', aero: 'Aero', dechrome: 'De-chrome', lights: 'Lights' };

function cleanModText(v, max) {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max || 80) : '';
}

function cleanModFields(input, names) {
  var out = {};
  if (!input || typeof input !== 'object') return out;
  names.forEach(function (n) {
    var v = cleanModText(input[n]);
    if (v) out[n] = v;
  });
  return out;
}

function cleanFitted(input) {
  var out = {};
  if (!input || typeof input !== 'object') return out;
  var month = parseInt(input.month, 10);
  if (month >= 1 && month <= 12) out.month = month;
  var year = parseInt(input.year, 10);
  if (year >= 1990 && year <= new Date().getUTCFullYear() + 1) out.year = year;
  var by = cleanModText(input.by);
  if (by) out.by = by;
  var cost = cleanModText(input.cost, 20);
  if (cost) out.cost = cost;
  return out;
}

// Keeps only the known areas and answers, trimmed. An area with no status is
// still to do.
function cleanSpecs(input) {
  var out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  Object.keys(MOD_AREAS).forEach(function (id) {
    var area = MOD_AREAS[id];
    var src = input[id];
    if (!src || typeof src !== 'object') return;
    if (src.status !== 'stock' && src.status !== 'up') return;
    var a = { status: src.status };
    if (src.status === 'up') {
      if (area.fields) a.fields = cleanModFields(src.fields, area.fields);
      if (area.kinds) {
        a.kinds = {};
        Object.keys(area.kinds).forEach(function (k) {
          if (src.kinds && src.kinds[k] && typeof src.kinds[k] === 'object') {
            a.kinds[k] = cleanModFields(src.kinds[k], area.kinds[k]);
            var kindFitted = cleanFitted(src.kinds[k].fitted);
            if (Object.keys(kindFitted).length) a.kinds[k].fitted = kindFitted;
          }
        });
      }
      if (area.picks) {
        a.picks = Array.isArray(src.picks) ? area.picks.filter(function (p) { return src.picks.indexOf(p) !== -1; }) : [];
      }
      // "+ More": further parts in the same area, such as links as well as
      // coilovers.
      var moreFields = area.moreFields || area.fields;
      if (moreFields && Array.isArray(src.more)) {
        // Each part has its own when and where.
        var more = src.more.map(function (m) {
          var part = cleanModFields(m, moreFields);
          var partFitted = cleanFitted(m && m.fitted);
          if (Object.keys(part).length && Object.keys(partFitted).length) part.fitted = partFitted;
          return part;
        }).filter(function (m) { return Object.keys(m).length; }).slice(0, 10);
        if (more.length) a.more = more;
      }
      // Extra parts, one per line: any area can have them ("Also fitted"),
      // and Anything else is only these.
      var items = Array.isArray(src.items) ? src.items.map(function (i) { return cleanModText(i, 150); }).filter(Boolean).slice(0, 30) : [];
      if (items.length || area.items) a.items = items;
      if (id === 'wheels' && src.spacers && typeof src.spacers === 'object' && src.spacers.on) {
        a.spacers = cleanModFields(src.spacers, ['make', 'front', 'rear']);
        a.spacers.on = true;
        if (src.spacers.hub) a.spacers.hub = true;
      }
      var fitted = cleanFitted(src.fitted);
      if (Object.keys(fitted).length) a.fitted = fitted;
    }
    out[id] = a;
  });
  return out;
}

function cleanPlans(input) {
  if (!Array.isArray(input)) return [];
  return input.map(function (p) {
    if (!p || typeof p !== 'object') return null;
    var what = cleanModText(p.what, 150);
    if (!what) return null;
    var plan = { what: what };
    var area = cleanModText(p.area, 40);
    if (area) plan.area = area;
    var when = cleanModText(p.when, 40);
    if (when) plan.when = when;
    return plan;
  }).filter(Boolean).slice(0, 10);
}

// The model is one of the listed ones, or, for a vehicle with a make (sent now, or the make it already has),
// any text typed in. With no make only the listed ones are kept, as before.
// The fuel types the car pick gives each variant (js/car-pick.js, data/car-list/).
var CAR_FUELS = ['Petrol', 'Diesel', 'Electric', 'Hybrid', 'Plug-in hybrid', 'Mild hybrid', 'Mild hybrid diesel', 'Hybrid diesel'];

function cleanCarModel(body, knownMake) {
  var out = {};
  if (!body || typeof body !== 'object') return out;
  var make = 'make' in body ? cleanModText(body.make, 40) : cleanModText(knownMake, 40);
  if (make && 'make' in body) out.make = make;
  if (VEHICLE_TYPES.indexOf(body.vehicleType) !== -1) out.vehicleType = body.vehicleType;
  if (CAR_MODELS.indexOf(body.model) !== -1) out.model = body.model;
  else if (make) { var typed = cleanModText(body.model, 50); if (typed) out.model = typed; }
  // A variant from the car pick (js/car-pick.js) can be a long engine name, so a version keeps up to 120 characters.
  var version = cleanModText(body.version, 120);
  if (version) out.version = version;
  if (CAR_FUELS.indexOf(body.fuel) !== -1) out.fuel = body.fuel;
  // The driven wheels, set by the owner; an empty one goes back to what the car's make, model and version say.
  if (DRIVES.indexOf(body.drive) !== -1) out.drive = body.drive;
  var year = parseInt(body.year, 10);
  if (year >= 1950 && year <= new Date().getUTCFullYear() + 1) out.year = year;
  // The kerb weight in kg, set by the owner (a stripped car) or the admin; an empty one goes back to the vehicle
  // list's figure for the model and version.
  var weight = trackNum(body.weight, 300, 4000);
  if (weight !== null) out.weight = Math.round(weight);
  return out;
}

// The pads a car has fitted, from the Brakes section of its mods in My Garage: "Pagid RSL29" when the same both ends,
// else "Front: X, rear: Y" (shown on the car's page and the Members' cars panel).
function carPadsText(details) {
  var f = details && details.specs && details.specs.brakes && details.specs.brakes.fields;
  if (!f) return '';
  var front = cleanModText(f.frontPads || f.pads, 60), rear = cleanModText(f.rearPads, 60);
  if (!front && !rear) return '';
  if (!rear || front === rear) return front;
  if (!front) return 'Rear: ' + rear;
  return 'Front: ' + front + ', rear: ' + rear;
}

function joinParts(parts, sep) {
  return parts.filter(Boolean).join(sep || ', ');
}

// The public mods list: one readable line per upgrade. Never includes fitted
// dates, who fitted it, cost, notes or coilover settings, which only the
// owner sees.
function modLine(id, f, isMore) {
  f = f || {};
  if (id === 'wheels') {
    var size = f.sizeFront && f.sizeRear && f.sizeFront !== f.sizeRear
      ? f.sizeFront + ' front, ' + f.sizeRear + ' rear' : (f.sizeFront || f.sizeRear || '');
    return [['Wheels', joinParts([joinParts([f.make, f.model], ' '), size, f.width, f.offset, f.finish, f.type])]];
  }
  if (id === 'tyres') return [['Tyres', joinParts([joinParts([f.make, f.model], ' '), f.size])]];
  if (id === 'suspension') {
    var lines = [['Suspension', joinParts([joinParts([f.make, f.model, f.type ? f.type.toLowerCase() : ''], ' '), f.drop ? f.drop + ' drop' : ''])]];
    // Coilover settings, for road and track.
    ['road', 'track'].forEach(function (use) {
      function pair(kind) {
        var fr = f[use + kind + 'Front'], re = f[use + kind + 'Rear'];
        if (!fr && !re) return '';
        return kind.toLowerCase() + ' ' + joinParts([fr ? fr + ' front' : '', re ? re + ' rear' : '']);
      }
      lines.push(['Coilover settings (' + use + ')', joinParts([pair('Rebound'), pair('Compression')], '; ')]);
    });
    return lines;
  }
  if (id === 'brakes' && !isMore) {
    function set(c, d, p) {
      return joinParts([c ? c + ' calipers' : '', d ? d + ' discs' : '', p ? p + ' pads' : '']);
    }
    return [
      ['Brakes', set(f.calipers, f.discs, f.pads)],
      ['Front brakes', set(f.frontCalipers, f.frontDiscs, f.frontPads)],
      ['Rear brakes', set(f.rearCalipers, f.rearDiscs, f.rearPads)],
      ['Brake fluid and lines', f.fluid || '']
    ].filter(function (l) { return l[1]; });
  }
  if (id === 'brakes' || id === 'bodywork') return [[MOD_AREAS[id].label, joinParts([f.part, f.makeModel])]];
  return [[MOD_AREAS[id].label, joinParts([f.makeModel, f.details])]];
}

function specsToMods(specs) {
  var lines = [];
  var s = specs || {};
  function up(id) { return s[id] && s[id].status === 'up' ? s[id] : null; }
  function push(pairs) {
    pairs.forEach(function (l) { if (l[1]) lines.push(l[0] + ': ' + l[1]); });
    return pairs.some(function (l) { return l[1]; });
  }
  Object.keys(MOD_AREAS).forEach(function (id) {
    var a = up(id);
    if (!a) return;
    if (id === 'other') {
      (a.items || []).forEach(function (i) { lines.push(i); });
      return;
    }
    var said = false;
    if (id === 'bodywork') {
      var kinds = a.kinds || {};
      Object.keys(MOD_AREAS.bodywork.kinds).forEach(function (k) {
        if (!kinds[k]) return;
        said = true;
        var kf = kinds[k];
        var text;
        if (k === 'tint') text = joinParts([kf.front ? kf.front + ' front' : '', kf.rear ? kf.rear + ' rear' : '']);
        else if (k === 'wrap') text = joinParts([kf.make, kf.colour], ' ');
        else if (k === 'ppf') text = joinParts([joinParts([kf.make, kf.model], ' '), kf.coverage ? kf.coverage.toLowerCase() : '']);
        else if (k === 'aero') text = joinParts([kf.parts, joinParts([kf.make, kf.material ? kf.material.toLowerCase() : ''], ' ')]);
        else text = kf.what || '';
        lines.push(MOD_KIND_LABELS[k] + prefixed(text));
      });
    } else {
      var main = modLine(id, a.fields);
      if (MOD_AREAS[id].picks && (a.picks || []).length) {
        main = [[MOD_AREAS[id].label, joinParts([a.picks.join(', '), main[0][1]])]];
      }
      said = push(main);
    }
    if (id === 'wheels' && a.spacers && a.spacers.on) {
      var sp = a.spacers;
      lines.push('Spacers: ' + joinParts([sp.make, sp.front ? sp.front + ' front' : '', sp.rear ? sp.rear + ' rear' : '', sp.hub ? 'hub-centric' : '']));
      said = true;
    }
    (a.more || []).forEach(function (m) { if (push(modLine(id, m, true))) said = true; });
    (a.items || []).forEach(function (i) { lines.push(i); said = true; });
    // Upgraded with nothing filled in yet: just the area.
    if (!said) lines.push(MOD_AREAS[id].label);
  });
  return lines.map(function (l) { return l.slice(0, 150); }).slice(0, 50);
}

// A car's mods for display (My Garage and the Gallery's Full mods list):
// each area with its parts, worded as the public list. meta (when it was
// fitted, by whom, cost) only when owner is true.
var MOD_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fittedMeta(f) {
  if (!f) return '';
  var when = f.year ? 'Fitted ' + (f.month ? MOD_MONTHS[f.month - 1] + ' ' : '') + f.year : '';
  var cost = f.cost ? (/^[£$€]/.test(f.cost) ? f.cost : '£' + f.cost) : '';
  return joinParts([when, f.by, cost], ' · ');
}

function coilSettings(f) {
  var out = null;
  ['road', 'track'].forEach(function (use) {
    var row = {};
    ['ReboundFront', 'ReboundRear', 'CompressionFront', 'CompressionRear'].forEach(function (k) {
      if (f[use + k]) row[k.charAt(0).toLowerCase() + k.slice(1)] = f[use + k];
    });
    if (Object.keys(row).length) { out = out || {}; out[use] = row; }
  });
  return out;
}

function specsToView(specs, owner, flatMods) {
  var s = specs || {};
  if (!specs) {
    // Older cars with a plain list of mods.
    var lines = (flatMods || []).filter(Boolean);
    return lines.length ? [{ id: 'mods', label: 'Mods', status: 'up', parts: lines.map(function (l) { return { what: l }; }) }] : [];
  }
  var KIND_OF = { 'Front brakes': 'Front', 'Rear brakes': 'Rear', 'Brake fluid and lines': 'Fluid and lines' };
  return Object.keys(MOD_AREAS).map(function (id) {
    var a = s[id];
    var status = a && (a.status === 'up' || a.status === 'stock') ? a.status : 'todo';
    var area = { id: id, label: MOD_AREAS[id].label, status: status, parts: [] };
    if (status !== 'up') return area;
    function add(part, fitted) {
      if (owner) { var m = fittedMeta(fitted); if (m) part.meta = m; }
      area.parts.push(part);
    }
    if (id === 'bodywork') {
      var kinds = a.kinds || {};
      Object.keys(MOD_AREAS.bodywork.kinds).forEach(function (k) {
        if (!kinds[k]) return;
        var line = specsToMods({ bodywork: { status: 'up', kinds: (function () { var o = {}; o[k] = kinds[k]; return o; })() } })[0] || '';
        var text = line.indexOf(': ') !== -1 ? line.slice(line.indexOf(': ') + 2) : '';
        if (!text && !owner) return;
        var part = { kind: MOD_KIND_LABELS[k], what: text };
        if (!text) part.empty = true;
        add(part, kinds[k].fitted);
      });
    } else if (id !== 'other') {
      var main = modLine(id, a.fields);
      if (MOD_AREAS[id].picks && (a.picks || []).length) main = [[MOD_AREAS[id].label, joinParts([a.picks.join(', '), main[0][1]])]];
      var first = true;
      main.forEach(function (l) {
        // Coilover settings go in the part's table instead.
        if (!l[1] || /^Coilover settings/.test(l[0])) return;
        var part = { what: l[1] };
        if (KIND_OF[l[0]]) part.kind = KIND_OF[l[0]];
        if (id === 'suspension') { var cs = coilSettings(a.fields || {}); if (cs) part.settings = cs; }
        add(part, first ? a.fitted : null);
        first = false;
      });
      if (id === 'wheels' && a.spacers && a.spacers.on) {
        var sp = a.spacers;
        add({ kind: 'Spacers', what: joinParts([sp.make, sp.front ? sp.front + ' front' : '', sp.rear ? sp.rear + ' rear' : '', sp.hub ? 'hub-centric' : '']) });
      }
    }
    (a.more || []).forEach(function (m) {
      var l = modLine(id, m, true)[0];
      if (!l || !l[1]) return;
      var part = { what: l[1] };
      if (id === 'suspension') { var cs = coilSettings(m); if (cs) part.settings = cs; }
      add(part, m.fitted);
    });
    (a.items || []).forEach(function (i) { add({ what: i }); });
    return area;
  });
}

function prefixed(text) {
  return text ? ': ' + text : '';
}

async function setSidecarCarId(env, file, carId, ownerEmail) {
  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  sidecar.carId = carId;
  // Backfills the owner email onto legacy sidecars that predate comment
  // notifications, so this photo starts receiving them from here on.
  if (!sidecar.email && !sidecar.owner && ownerEmail) sidecar.email = ownerEmail;
  await putSidecar(env, sidecarKey, sidecar);
}

// Un-stamps a photo's carId so it drops back into the shared "legacy"
// virtual grouping instead of belonging to any real car record.
async function clearSidecarCarId(env, file) {
  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  delete sidecar.carId;
  await putSidecar(env, sidecarKey, sidecar);
}

// A photo's owner. Each photo has a small settings file (its "sidecar",
// gallery/<photo>.json) in the photo bucket, which is served publicly, so the
// owner's email is kept in KV instead and the sidecar holds only the one-way
// ownerKey() as `owner`. Older sidecars still carry `email` until
// moveSidecarEmails() has been through them.
function photoOwnerKey(file) {
  return 'photo-owner:' + file;
}

// The only way a sidecar is written: moves any email into KV first.
async function putSidecar(env, sidecarKey, sidecar) {
  var out = Object.assign({}, sidecar);
  if (typeof out.email === 'string' && out.email) {
    var file = sidecarKey.replace(/^gallery\//, '').replace(/\.json$/, '');
    var email = out.email.trim().toLowerCase();
    await env.VOTES.put(photoOwnerKey(file), email);
    out.owner = await ownerKey(email);
  }
  delete out.email;
  await env.GALLERY_BUCKET.put(sidecarKey, JSON.stringify(out, null, 2) + '\n', {
    httpMetadata: { contentType: 'application/json' }
  });
}

async function sidecarOwnerEmail(env, file, sidecar) {
  if (sidecar && typeof sidecar.email === 'string' && sidecar.email) return sidecar.email;
  if (sidecar && !sidecar.owner) return null;
  return (await env.VOTES.get(photoOwnerKey(file))) || null;
}

async function clearPhotoOwner(env, file, sidecar) {
  delete sidecar.email;
  delete sidecar.owner;
  await env.VOTES.delete(photoOwnerKey(file));
}

// One-off: takes the emails out of every existing sidecar and car record.
// Runs from scheduled() a batch at a time until done (a KV flag), so it
// never runs on a visitor's request.
var SIDECAR_EMAIL_MOVE_FLAG = 'migrated:sidecar-emails-v1';
var SIDECAR_EMAIL_MOVE_BATCH = 200;
async function moveSidecarEmails(env) {
  if (await env.VOTES.get(SIDECAR_EMAIL_MOVE_FLAG)) return { done: true, moved: 0 };
  var cursor = (await env.VOTES.get(SIDECAR_EMAIL_MOVE_FLAG + ':cursor')) || undefined;
  var listing = await env.GALLERY_BUCKET.list({ prefix: 'gallery/', cursor: cursor, limit: SIDECAR_EMAIL_MOVE_BATCH });
  var moved = 0;
  for (var i = 0; i < listing.objects.length; i++) {
    var key = listing.objects[i].key;
    if (!/\.json$/.test(key)) continue;
    var data;
    try {
      var obj = await env.GALLERY_BUCKET.get(key);
      if (!obj) continue;
      data = await obj.json();
    } catch (e) { continue; }
    if (!data || typeof data !== 'object' || !('email' in data)) continue;
    if (key.indexOf('gallery/cars/') === 0) await saveCarRecord(env, data);
    else await putSidecar(env, key, data);
    moved++;
  }
  if (listing.truncated && listing.cursor) {
    await env.VOTES.put(SIDECAR_EMAIL_MOVE_FLAG + ':cursor', listing.cursor);
    return { done: false, moved: moved };
  }
  await env.VOTES.put(SIDECAR_EMAIL_MOVE_FLAG, new Date().toISOString());
  await env.VOTES.delete(SIDECAR_EMAIL_MOVE_FLAG + ':cursor');
  if (moved) await triggerManifestRebuild(env);
  return { done: true, moved: moved };
}

async function setSidecarMods(env, file, mods) {
  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  if (mods.length) {
    sidecar.mods = mods;
  } else {
    delete sidecar.mods;
  }
  await putSidecar(env, sidecarKey, sidecar);
}

// Members' first and last names, one KV key per member (read with a single
// get, never list()). Set from the first-build form when the member has no
// name yet, and changed only from a signed-in My Garage session, so a
// public form can't rename someone else.
function cleanNamePart(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 50);
}

async function getProfile(env, email) {
  if (!email) return null;
  try {
    var raw = await env.VOTES.get('profile:' + email);
    var parsed = raw ? JSON.parse(raw) : null;
    return parsed && parsed.firstName && parsed.lastName ? parsed : null;
  } catch (e) {
    return null;
  }
}

function profileFullName(profile) {
  return profile ? profile.firstName + ' ' + profile.lastName : '';
}

// Keeps the rest of the record (nickname, email choice and so on).
async function saveProfile(env, email, firstName, lastName) {
  var profile = await getProfileRecord(env, email);
  profile.firstName = firstName;
  profile.lastName = lastName;
  await putProfileRecord(env, email, profile);
  if (profile.nickname) await syncMemberName(env, email);
  return profile;
}

// "ri•••@gmail.com": the repo and its issues are public, so emails there
// are masked.
function maskEmail(email) {
  var at = String(email || '').indexOf('@');
  if (at < 1) return '';
  return email.slice(0, Math.min(2, at)) + '\u2022\u2022\u2022' + email.slice(at);
}

// "First Last (ri•••@gmail.com)" for GitHub issues, which are public.
function publicLabel(name, email) {
  var masked = maskEmail(email);
  if (name && masked) return name + ' (' + masked + ')';
  return name || masked || 'Anonymous';
}

// "First Last (email)" for admin-only emails and records.
function subscriberLabel(name, email) {
  if (name && email) return name + ' (' + email + ')';
  return name || email || 'Anonymous';
}

async function setSidecarName(env, file, name) {
  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  if (sidecar.name === name) return;
  sidecar.name = name;
  await putSidecar(env, sidecarKey, sidecar);
}

// Saves the signed-in member's name and puts it on all their photos, so
// the gallery, reel and share pages show "By First Last".
async function handleMyBuildsProfileUpdate(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var firstName = cleanNamePart(body && body.firstName);
  var lastName = cleanNamePart(body && body.lastName);
  if (!firstName || !lastName) {
    return json({ success: false, message: 'Please enter your first and last name' }, 400);
  }
  await saveProfileEverywhere(env, email, firstName, lastName);
  return json({ success: true, firstName: firstName, lastName: lastName });
}

// Saves a member's name and puts it on all their photos, then rebuilds the
// gallery manifest so the site shows it.
async function saveProfileEverywhere(env, email, firstName, lastName) {
  var profile = await saveProfile(env, email, firstName, lastName);
  await refreshPublicNameEverywhere(env, email, profile);
  return profile;
}

// Puts the member's public name (nickname, or first and last name) on all
// their photos and rebuilds the gallery manifest.
async function refreshPublicNameEverywhere(env, email, profile) {
  var name = publicName(profile || await getProfileRecord(env, email));
  if (!name) return;
  // Every photo the member owns: their saved list, plus any whose sidecar
  // names them but that dropped out of it (only when their name changes).
  var files = await getSubscriberFiles(env, email);
  var owned = await listGalleryEntriesFromR2(env).catch(function () { return []; });
  var myOwner = await ownerKey(email);
  owned.forEach(function (p) { if (p.owner === myOwner && files.indexOf(p.file) === -1) files.push(p.file); });
  await Promise.all(files.map(function (f) { return setSidecarName(env, f, name); }));
  if (files.length) await triggerManifestRebuild(env);
}

// Admin: set or change a member's name, e.g. for members from before names
// were collected.
async function handleGalleryAdminSubscriberName(request, env) {
  var key = new URL(request.url).searchParams.get('key');
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) {
    return json({ success: false, message: 'Unauthorized' }, 401);
  }
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var email = ((body && body.email) || '').toString().trim().toLowerCase();
  var firstName = cleanNamePart(body && body.firstName);
  var lastName = cleanNamePart(body && body.lastName);
  if (!email) return json({ success: false, message: 'email is required' }, 400);
  if (!firstName || !lastName) return json({ success: false, message: 'Please enter a first and last name' }, 400);
  if ((await env.VOTES.get('subscriber:' + email)) === null) {
    return json({ success: false, message: 'Subscriber not found' }, 404);
  }
  await saveProfileEverywhere(env, email, firstName, lastName);
  return json({ success: true, firstName: firstName, lastName: lastName });
}

var CAR_COLORS = ['Red', 'White', 'Black', 'Grey', 'Silver', 'Pink', 'Green', 'Other'];

async function setSidecarColor(env, file, color) {
  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  if (color) {
    sidecar.color = color;
  } else {
    delete sidecar.color;
  }
  await putSidecar(env, sidecarKey, sidecar);
}

// Virtual car id used to group all of a subscriber's legacy (pre-carId)
// photos into a single car, since they predate the carId field entirely.
var LEGACY_VIRTUAL_CAR_ID = 'virtual:legacy';

// Groups a subscriber's live gallery entries into cars. Entries with an
// explicit carId are grouped by it (real cars); every other entry belongs
// to one shared "virtual" car that doesn't exist in R2 yet - the first
// PUT /my-builds/car against it persists a real record and stamps carId
// onto each of its photos.
function groupEntriesIntoCars(entries) {
  var byRealCarId = {};
  var virtualGroup = null;
  var order = [];

  entries.forEach(function (entry) {
    if (entry.carId) {
      if (!byRealCarId[entry.carId]) {
        byRealCarId[entry.carId] = { id: entry.carId, virtual: false, entries: [] };
        order.push(byRealCarId[entry.carId]);
      }
      byRealCarId[entry.carId].entries.push(entry);
    } else {
      if (!virtualGroup) {
        virtualGroup = { id: LEGACY_VIRTUAL_CAR_ID, virtual: true, entries: [] };
        order.push(virtualGroup);
      }
      virtualGroup.entries.push(entry);
    }
  });

  return order;
}

// Starts the device checks on GitHub from the Device Checks page
// (device-checklist.html). Admin only. Only known devices, checks and pages
// are passed on, and the "Run Playwright tests" workflow does the rest.
var RUN_TEST_DEVICES = ['site', 'iphone', 'ipad', 'android', 'desktop-chrome', 'desktop-firefox'];
var RUN_TEST_CHECKS = ['pages', 'likes', 'gallery', 'garage'];
var RUN_TEST_PAGES = ['index', 'gallery', 'my-builds', 'shop', 'reviews', 'contact', 'track-day-on-the-day',
  'track-day-prep', 'track-day-venues', 'blog', 'blog-aaron', 'blog-mark', 'blog-myk-track-day', 'blog-myk',
  'blog-richard', 'blog-richie'];
var RUN_TEST_NAMES = { site: 'Site checks', iphone: 'iPhone', ipad: 'iPad', android: 'Android',
  'desktop-chrome': 'Desktop Chrome', 'desktop-firefox': 'Desktop Firefox' };

async function handleRunTests(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorized' }, 401);
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  function pick(list, allowed) {
    return (Array.isArray(list) ? list : []).filter(function (v, i, arr) {
      return allowed.indexOf(v) !== -1 && arr.indexOf(v) === i;
    });
  }
  var devices = pick(body && body.devices, RUN_TEST_DEVICES);
  var checks = pick(body && body.checks, RUN_TEST_CHECKS);
  var pages = pick(body && body.pages, RUN_TEST_PAGES);
  if (!devices.length) return json({ success: false, message: 'Choose at least one device.' }, 400);
  var label = devices.map(function (d) { return RUN_TEST_NAMES[d]; }).join(', ') +
    (checks.length ? ' | ' + checks.join(', ') : '') + (pages.length ? ' | ' + pages.join(', ') : '');
  var res = await fetch('https://api.github.com/repos/' + OWNER + '/' + REPO + '/dispatches', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'mt3uk-gallery-worker',
      'X-GitHub-Api-Version': '2022-11-28'
    },
    body: JSON.stringify({ event_type: 'device-tests', client_payload: { devices: devices, checks: checks, pages: pages, label: label } })
  });
  if (!res.ok) {
    return json({ success: false, message: 'GitHub did not accept the request (' + res.status + ').' }, 502);
  }
  return json({ success: true, label: label, requestedAt: new Date().toISOString() });
}

async function triggerManifestRebuild(env, eventType) {
  var ghHeaders = {
    'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'mt3uk-gallery-worker',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  try {
    await fetch(
      'https://api.github.com/repos/' + OWNER + '/' + REPO + '/dispatches',
      {
        method: 'POST',
        headers: ghHeaders,
        body: JSON.stringify({ event_type: eventType || 'gallery-submission' })
      }
    );
  } catch (dispatchErr) {
    console.log('Manifest rebuild dispatch failed (non-critical):', dispatchErr.message);
  }
}

async function handleMyBuildsRequestLink(request, env) {
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var email = ((body && body.email) || '').toString().trim().toLowerCase().slice(0, 200);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ success: false, message: 'Please enter a valid email' }, 400);
  }

  var from = signInSite(body);
  if (await hasMemberAccess(env, email, from.site)) {
    await issueSignInLink(env, email, 'my-builds.html', false, from);
  }

  // Always return the same message, whether or not that email is a member,
  // so this endpoint can't be used to check who has joined.
  return json({ success: true, message: from.site === 'laps'
    ? "If that email has a Laps or MT3UK account, we've sent a sign-in link and code. New here? Join free instead."
    : "If that email belongs to an MT3UK member, we've sent a sign-in link and code. New here? Join free instead." });
}

// ---------- Laps sign-in (laps.mt3uk.com) ----------
// A sign-in is kept per address, so the emailed link must bring the member back to the address they asked from.
// laps-signin.html (and the Laps pages' links to it) sends site: 'laps' and the Laps page to return to (next). The
// admin's settings, one KV key (laps-signin, get()), set on the Sign-in and sign-up panel of track-admin.html:
//   separate   (default on)  Laps has its own sign-in page and emails; off, the shared MT3UK page and emails, though
//                            the link still comes back to laps.mt3uk.com.
//   mt3ukToo   (default on)  someone joining on Laps becomes an MT3UK member too; off, a Laps-only account
//                            (laps-account:<email>), which signs in on Laps but not on mt3uk.com until they join there.
//   signinIntro, joinIntro   the opening line of the Laps sign-in and welcome emails; blank keeps the built-in words.
var LAPS_SIGNIN_KEY = 'laps-signin';
var LAPS_NEXT_RE = /^\/(track|leaderboards|laps)\.html([?#][^\s]*)?$/;
async function getLapsSignin(env) {
  var c = await getJsonKey(env, LAPS_SIGNIN_KEY, {});
  return { separate: c.separate !== false, mt3ukToo: c.mt3ukToo !== false, signinIntro: c.signinIntro || '', joinIntro: c.joinIntro || '' };
}
// Where a sign-in or join request came from: { site: 'laps' | 'main', next: a Laps page or '' }.
function signInSite(body) {
  var site = body && body.site === 'laps' ? 'laps' : 'main';
  var next = String((body && body.next) || '').slice(0, 300);
  return { site: site, next: site === 'laps' && LAPS_NEXT_RE.test(next) ? next : '' };
}
function lapsAccountKey(email) { return 'laps-account:' + email; }

// A Laps-only account: it joined on Laps and has not joined MT3UK. Its cars and photos are kept in its garage, so
// Gallery, Reel and Voting are never on for it (My Garage hides them, and the worker keeps them off). The laps-account
// record is what marks it (the admin's Laps members list reads it the same way, and joining MT3UK removes it). A
// subscriber record is not used: adding a photo writes one, which would make a Laps-only account look like a member.
async function isLapsOnlyAccount(env, email) {
  return (await env.VOTES.get(lapsAccountKey(email))) !== null;
}
function cleanLapsIntro(v) { return String(v || '').replace(/[\u0000-\u0009\u000b-\u001f<>]/g, ' ').trim().slice(0, 400); }

async function handleLapsSigninPublic(request, env) {
  var c = await getLapsSignin(env);
  var res = json({ success: true, separate: c.separate, preview: !(await getTrackAccess(env)).open });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}
// The Laps members list on the Sign-in and sign-up panel of track-admin.html: everyone on Laps (the Laps-only accounts,
// KV laps-account:, joined on Laps while MT3UK membership was switched off, and the MT3UK members on the early access
// or New Laps sign-ups lists), with Remove for the Laps-only ones. list() is fine, this is an
// admin route. Remove does what leaving does (their cars, sessions, sign-ins, early access and New Laps sign-ups
// entry), and emails them that they are unsubscribed, with a link to subscribe again, unless notify is false. A full
// MT3UK member is refused: they are removed on the Subscribers panel of admin.html.
async function lapsMembersList(env) {
  // Everyone on Laps in one list: the Laps-only accounts, plus every MT3UK member who is on the early access lists
  // (approved or waiting) or the New Laps sign-ups list. Session lists are keyed by a hash of the email, so people
  // with sessions who are on none of those lists cannot be named: they are counted (unlisted).
  var rows = {}, cursor;
  function row(email) { return rows[email] || (rows[email] = { email: email, name: '', since: '', account: '', early: '', sessions: 0 }); }
  do {
    var page = await env.VOTES.list({ prefix: 'laps-account:', cursor: cursor, limit: 1000 });
    for (var i = 0; i < page.keys.length && Object.keys(rows).length < 2000; i++) {
      var email = page.keys[i].name.slice('laps-account:'.length);
      var rec = await getJsonKey(env, page.keys[i].name, {});
      var r = row(email); r.account = 'laps'; r.since = rec.since || '';
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor && Object.keys(rows).length < 2000);
  var acc = await getTrackAccess(env);
  var signups = await getJsonKey(env, LAPS_SIGNUPS_KEY, []);
  acc.allowed.forEach(function (x) { var r = row(accessEmail(x.email)); r.early = 'approved'; r.name = r.name || x.name || ''; r.since = r.since || x.at || ''; });
  acc.pending.forEach(function (x) { var r = row(accessEmail(x.email)); r.early = 'waiting'; r.name = r.name || x.name || ''; r.since = r.since || x.at || ''; });
  signups.forEach(function (x) { var r = row(accessEmail(x.email)); r.name = r.name || x.name || ''; r.since = r.since || x.at || ''; });
  var known = {}, out = [], emails = Object.keys(rows);
  for (var j = 0; j < emails.length && out.length < 2000; j++) {
    var e = emails[j], m = rows[e];
    if (m.account !== 'laps') {
      if ((await env.VOTES.get('subscriber:' + e)) === null) continue; // gone since: not a member any more
      m.account = 'mt3uk';
    }
    var profile = await getProfileRecord(env, e);
    m.name = [profile.firstName, profile.lastName].filter(Boolean).join(' ') || m.name;
    var hash = await ownerKey(e);
    known[hash] = true;
    m.sessions = (await getJsonKey(env, 'track-index:' + hash, [])).length;
    out.push(m);
  }
  out.sort(function (x, y) { return String(y.since).localeCompare(String(x.since)); });
  var unlisted = 0, c2;
  do {
    var p2 = await env.VOTES.list({ prefix: 'track-index:', cursor: c2, limit: 1000 });
    p2.keys.forEach(function (k) { if (!known[k.name.slice('track-index:'.length)]) unlisted++; });
    c2 = p2.list_complete ? null : p2.cursor;
  } while (c2);
  return { members: out, unlisted: unlisted };
}
async function handleLapsMembersAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'POST') {
    var body;
    try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
    var email = accessEmail(body && body.remove);
    if (!email) return json({ success: false, message: 'Say which account to remove.' }, 400);
    if ((await env.VOTES.get('subscriber:' + email)) !== null) return json({ success: false, message: 'That person is an MT3UK member. Remove them on the Subscribers panel of admin.html.' }, 400);
    if ((await env.VOTES.get(lapsAccountKey(email))) === null) return json({ success: false, message: 'That is not a Laps-only account.' }, 404);
    var plan = await unsubscribeNoticePlan(env, email);
    await deleteMemberAccount(env, email);
    var emailed = body.notify === false ? false : await sendUnsubscribedEmail(env, email, plan, true, true);
    await bumpAdminStamp(env);
    var left = await lapsMembersList(env);
    return json({ success: true, emailed: emailed, members: left.members, unlisted: left.unlisted });
  }
  var all = await lapsMembersList(env);
  return json({ success: true, members: all.members, unlisted: all.unlisted });
}

async function handleLapsSigninAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'POST') {
    var body;
    try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
    await env.VOTES.put(LAPS_SIGNIN_KEY, JSON.stringify({
      separate: !!body && body.separate !== false,
      mt3ukToo: !!body && body.mt3ukToo !== false,
      signinIntro: cleanLapsIntro(body && body.signinIntro),
      joinIntro: cleanLapsIntro(body && body.joinIntro)
    }));
  }
  // How many Laps-only accounts there are: list() is fine, this is an admin route.
  var count = 0, cursor;
  do {
    var page = await env.VOTES.list({ prefix: 'laps-account:', cursor: cursor, limit: 1000 });
    count += page.keys.length;
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return json({ success: true, settings: await getLapsSignin(env), lapsAccounts: count });
}

// Members are anyone with a subscriber record (with or without builds, as
// people can join just to like and comment), plus anyone who has commented
// and had a reply, so they have somewhere to read that notification.
// On Laps a Laps-only account (joined on Laps while MT3UK membership was switched off) can sign in too.
async function hasMemberAccess(env, email, site) {
  if ((await env.VOTES.get('subscriber:' + email)) !== null) return true;
  if (site === 'laps' && (await env.VOTES.get(lapsAccountKey(email))) !== null) return true;
  var notifications = await getNotifications(env, email);
  return notifications.length > 0;
}

// Emails a one-time sign-in link to `page`, plus a 6-digit code for the
// Home Screen app on iPhone: it keeps its own sign-in, separate from
// Safari, and links in emails always open in Safari, so the code is typed
// into the app instead.
// From Laps (from.site 'laps') the link comes back to laps.mt3uk.com: to the Laps sign-in page, or to the shared one
// there when the admin has switched the separate Laps sign-in off, with the Laps page to go on to.
async function issueSignInLink(env, email, page, joining, from) {
  from = from || { site: 'main', next: '' };
  var token = randomToken();
  await env.VOTES.put('my-builds-link:' + token, email, { expirationTtl: MY_BUILDS_LINK_TTL_SECONDS });
  var laps = from.site === 'laps' ? await getLapsSignin(env) : null;
  if (laps) laps.preview = !(await getTrackAccess(env)).open;
  var link = laps
    ? LAPS_SITE_URL + '/' + (laps.separate ? 'laps-signin.html' : 'signin.html') + '?token=' + token + (from.next ? '&next=' + encodeURIComponent(from.next) : '')
    : MY_BUILDS_SITE_URL + '/' + page + '?token=' + token;
  var code = signInCode();
  var codeExpires = Math.floor(Date.now() / 1000) + MY_BUILDS_LINK_TTL_SECONDS;
  await env.VOTES.put(signInCodeKey(email), JSON.stringify({ code: code, token: token, tries: 0 }), {
    expiration: codeExpires,
    metadata: { expires: codeExpires }
  });
  try {
    if (laps && laps.separate) await sendLapsSignInEmail(env, email, link, code, joining, laps);
    else if (joining) await sendJoinEmail(env, email, link, code);
    else await sendMyBuildsLinkEmail(env, email, link, null, code);
  } catch (err) {
    console.log('Sign-in link email failed:', err.message);
    return String(err && err.message || err);
  }
  return '';
}

// The Laps sign-in and welcome emails, from "Laps by MT3UK". The admin can change the opening line of each.
var LAPS_SIGNIN_INTRO = 'Click the link below to sign in to Laps by MT3UK, where you can add your track sessions and see the leaderboards:';
var LAPS_JOIN_INTRO = 'Thanks for joining Laps by MT3UK. Click the link below to finish joining, then add your car and your first track session:';
async function sendLapsSignInEmail(env, toEmail, link, code, joining, laps) {
  var subject = joining ? 'Welcome to Laps by MT3UK: your code is ' + code : 'Your Laps sign-in code: ' + code;
  var intro = joining ? (laps.joinIntro || LAPS_JOIN_INTRO) : (laps.signinIntro || LAPS_SIGNIN_INTRO);
  var body = intro + '\n\n' + link +
    '\n\nOr enter this code on the Laps sign-in page (in the Laps app from your Home Screen, use the code):\n\n' + code +
    (joining && laps.preview ? '\n\nLaps is in early preview. Once you have joined we will put you on the early access list, and email you as soon as you are in.' : '') +
    (joining && laps.mt3ukToo ? '\n\nYour account works on MT3UK too, where you can like and comment on member builds and owner interviews.' : '') +
    '\n\nThis link and code expire in 15 minutes and can only be used once. If you did not ' + (joining ? 'ask to join' : 'request this') + ', you can ignore this email.';
  // A plain text version and an HTML one (the code and the link as a button), so mail apps show the nicer one and
  // filters see a normal message rather than a bare link.
  var html = '<!doctype html><html><body style="margin:0;background:#f3f1ea;font-family:Arial,Helvetica,sans-serif;color:#16233d">' +
    '<div style="max-width:560px;margin:0 auto;padding:24px 16px">' +
    '<p style="margin:0 0 6px;font-size:14px;color:#5b6578">Laps by MT3UK</p>' +
    '<h1 style="margin:0 0 16px;font-size:22px">' + htmlEscape(joining ? 'Welcome to Laps by MT3UK' : 'Your Laps sign-in code') + '</h1>' +
    '<p style="margin:0 0 16px;font-size:16px;line-height:1.5">' + htmlEscape(intro) + '</p>' +
    '<p style="margin:0 0 6px;font-size:14px;color:#5b6578">Your code</p>' +
    '<p style="margin:0 0 20px;font-size:28px;font-weight:bold;letter-spacing:4px">' + htmlEscape(code) + '</p>' +
    '<p style="margin:0 0 24px"><a href="' + htmlEscape(link) + '" style="display:inline-block;background:#e8542a;color:#ffffff;text-decoration:none;font-weight:bold;padding:14px 22px;border-radius:999px">' + (joining ? 'Finish joining' : 'Sign in to Laps') + '</a></p>' +
    '<p style="margin:0 0 12px;font-size:14px;line-height:1.5;color:#5b6578">Or enter the code on the Laps sign-in page.</p>' +
    (joining && laps.preview ? '<p style="margin:0 0 12px;font-size:14px;line-height:1.5;color:#5b6578">Laps is in early preview. Once you have joined we will put you on the early access list, and email you as soon as you are in.</p>' : '') +
    '<p style="margin:24px 0 0;font-size:13px;line-height:1.5;color:#5b6578">This link and code expire in 15 minutes and can only be used once. If you did not ' + (joining ? 'ask to join' : 'request this') + ', you can ignore this email.</p>' +
    '</div></body></html>';
  var message = mailMessage(MY_BUILDS_FROM_EMAIL, toEmail, rawEmailWithImages('Laps by MT3UK <' + MY_BUILDS_FROM_EMAIL + '>', toEmail, subject, body, html, []));
  await env.SEND_EMAIL.send(message);
}

// ---------- Join (no photos needed) ----------
// signin.html lets anyone join free with their name and email, so they can
// like and comment without adding a car. The account is only created once
// they use the emailed link or code (completePendingJoin), so nothing is
// kept for addresses nobody confirms. A hidden bot field, a one-minute wait
// per email and a per-connection hourly limit stop it being used to send
// lots of emails.

var PENDING_JOIN_TTL_SECONDS = 24 * 60 * 60;
var JOIN_LIMIT_PER_IP_PER_HOUR = 10;

async function handleMyBuildsJoin(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var reply = json({ success: true, message: "Check your email for a link and a 6-digit code to finish joining. If you're already a member, we've sent a sign-in link instead." });
  if (body && body.botcheck) return reply;

  var email = ((body && body.email) || '').toString().trim().toLowerCase().slice(0, 200);
  var firstName = cleanNamePart(body && body.firstName);
  var lastName = cleanNamePart(body && body.lastName);
  if (!firstName || !lastName) return json({ success: false, message: 'Please enter your first and last name' }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ success: false, message: 'Please enter a valid email' }, 400);

  var ipKey = 'join-ip:' + getClientIp(request);
  var ipCount = parseInt(await env.VOTES.get(ipKey), 10) || 0;
  if (ipCount >= JOIN_LIMIT_PER_IP_PER_HOUR) {
    return json({ success: false, message: 'Too many attempts, please try again in an hour.' }, 429);
  }
  var cooldownKey = 'join-cooldown:' + email;
  if ((await env.VOTES.get(cooldownKey)) !== null) return reply;
  await env.VOTES.put(ipKey, String(ipCount + 1), { expirationTtl: 3600 });
  await env.VOTES.put(cooldownKey, '1', { expirationTtl: 60 });

  var from = signInSite(body);
  if (await hasMemberAccess(env, email, from.site)) {
    await issueSignInLink(env, email, 'my-builds.html', false, from);
    return reply;
  }
  var lapsOnly = from.site === 'laps' && !(await getLapsSignin(env)).mt3ukToo;
  await env.VOTES.put('pending-join:' + email, JSON.stringify({ firstName: firstName, lastName: lastName, site: from.site, lapsOnly: lapsOnly }), { expirationTtl: PENDING_JOIN_TTL_SECONDS });
  var mailError = await issueSignInLink(env, email, 'signin.html', true, from);
  // Test copy only: say why the email was not sent, so it can be seen without the dashboard logs.
  if (env.TEST_EMAIL_TO && mailError) return json({ success: true, message: 'Test copy: the email was not sent.', testMailError: mailError });
  return reply;
}

// Turns a confirmed join into a member (no builds yet) with their name, or, for a Laps sign-up while the admin has
// MT3UK membership switched off, a Laps-only account. Says which it made: 'mt3uk', 'laps', or '' when nothing new.
async function completePendingJoin(env, email) {
  var raw = await env.VOTES.get('pending-join:' + email);
  if (!raw) return '';
  await env.VOTES.delete('pending-join:' + email);
  if ((await env.VOTES.get('subscriber:' + email)) !== null) return '';
  var pending = {};
  try { pending = JSON.parse(raw) || {}; } catch (e) {}
  var first = cleanNamePart(pending.firstName);
  var last = cleanNamePart(pending.lastName);
  var made = 'mt3uk';
  if (pending.lapsOnly) {
    if ((await env.VOTES.get(lapsAccountKey(email))) !== null) return '';
    await env.VOTES.put(lapsAccountKey(email), JSON.stringify({ since: new Date().toISOString() }));
    made = 'laps';
  } else {
    // Joining MT3UK makes a Laps-only account a full member: its photo list moves into its subscriber record.
    var lapsFiles = await env.VOTES.get('laps-files:' + email);
    await env.VOTES.put('subscriber:' + email, lapsFiles || JSON.stringify([]));
    await env.VOTES.delete('laps-files:' + email);
    await markSubscriberSince(env, email);
    // Joining MT3UK makes a Laps-only account a full member.
    await env.VOTES.delete(lapsAccountKey(email));
  }
  if (first && last && !(await getProfile(env, email))) await saveProfile(env, email, first, last);
  // Every new member's nickname is their first initial and last name (RHughes-Chen, with a number after it if that
  // is taken), so they are not asked for one; they can change it in their Profile.
  try {
    if (first && last && !(await getProfileRecord(env, email)).nickname) {
      var nick = await initialNickname(env, first, last);
      if (nick) await setNickname(env, email, nick);
    }
  } catch (e) { /* they can choose one in their Profile */ }
  // Someone joining on Laps while it is an early preview is put on the early access list (the admin is told) rather
  // than having to ask on Sessions. Joining on mt3uk.com asks for nothing.
  if (pending.site === 'laps') {
    var waiting = false;
    try { waiting = (await addTrackAccessRequest(env, email, '', '', true)) === 'pending'; } catch (e) { /* they can ask on Sessions */ }
    await noteLapsSignup(env, email, first, last, made, waiting);
  }
  return made;
}

// Everyone who joins on Laps, for the admin: the New Laps sign-ups list on the Sign-in and sign-up panel of
// track-admin.html (one KV key, the latest 100, read with get(); the admin clears them). One waiting for early access
// already has its bell item and email from that request, so it is only listed; any other (Early access open to all)
// is counted on the bell and emailed here. Best effort: the account is made either way.
var LAPS_SIGNUPS_KEY = 'laps-signups';
async function noteLapsSignup(env, email, first, last, made, waiting) {
  try {
    var e = accessEmail(email);
    var entry = { email: e, name: [first, last].filter(Boolean).join(' ').slice(0, 80), at: new Date().toISOString(), account: made, waiting: !!waiting };
    var list = await getJsonKey(env, LAPS_SIGNUPS_KEY, []);
    list = [entry].concat(list.filter(function (x) { return x.email !== e; })).slice(0, 100);
    await env.VOTES.put(LAPS_SIGNUPS_KEY, JSON.stringify(list));
    if (waiting) { await bumpAdminStamp(env); return; }
    var subject = 'New Laps sign-up: ' + (entry.name || e);
    var text = subscriberLabel(entry.name, e) + ' has just joined Laps.\n\n' +
      'Account: ' + (made === 'laps' ? 'Laps only (signs in on Laps, not on mt3uk.com)' : 'MT3UK member (signs in on Laps and mt3uk.com)') + '\n\n' +
      'New Laps sign-ups on Track admin:\n' + MY_BUILDS_SITE_URL + '/track-admin.html#signin-wrap';
    await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text), subject, '/track-admin.html#signin-wrap');
  } catch (err) { /* the account is made either way */ }
}
// Feedback from members (the menu's Give feedback form): a short message, a nickname, an optional email address and an
// optional screenshot. The latest FEEDBACK_MAX are kept in one KV key; a screenshot is kept in the gallery bucket under
// feedback/ and is only ever read through the admin route. Each one emails MT3UK and shows on the Reports group of admin.html.
var FEEDBACK_KEY = 'feedback-list', FEEDBACK_MAX = 100, FEEDBACK_SHOT_MAX = 1500000;
var FEEDBACK_SHOT_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
async function handleFeedbackSubmit(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var message = String((body && body.message) || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim();
  var nickname = String((body && body.nickname) || '').replace(/[\u0000-\u001f<>]/g, ' ').trim();
  var email = accessEmail((body && body.email) || '');
  var page = String((body && body.page) || '').slice(0, 300);
  if (message.length < 5) return json({ success: false, message: 'Tell us what happened (a few words at least).' }, 400);
  if (message.length > 1000) return json({ success: false, message: 'Please keep it under 1,000 characters.' }, 400);
  if (!nickname || nickname.length > 40) return json({ success: false, message: 'Add a nickname (up to 40 characters).' }, 400);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ success: false, message: 'That email address does not look right.' }, 400);
  var id = crypto.randomUUID().replace(/-/g, '').slice(0, 16), at = new Date().toISOString();
  var shotKey = '';
  var shot = String((body && body.shot) || '');
  if (shot) {
    var m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(shot);
    if (!m) return json({ success: false, message: 'The screenshot must be a PNG, JPEG or WebP picture.' }, 400);
    var bytes = Uint8Array.from(atob(m[2]), function (c) { return c.charCodeAt(0); });
    if (bytes.length > FEEDBACK_SHOT_MAX) return json({ success: false, message: 'The screenshot is too big. Try a smaller picture.' }, 400);
    shotKey = 'feedback/' + id + '.' + FEEDBACK_SHOT_TYPES[m[1]];
    await env.GALLERY_BUCKET.put(shotKey, bytes, { httpMetadata: { contentType: m[1] } });
  }
  var entry = { id: id, at: at, nickname: nickname, email: email, message: message, page: page, shotKey: shotKey };
  var list = await getJsonKey(env, FEEDBACK_KEY, []);
  list = [entry].concat(list).slice(0, FEEDBACK_MAX);
  await env.VOTES.put(FEEDBACK_KEY, JSON.stringify(list));
  var subject = 'Feedback from ' + nickname;
  var text = nickname + (email ? ' (' + email + ')' : ' (no email given)') + ' sent feedback' + (page ? ' from ' + page : '') + ':\n\n' + message +
    (shotKey ? '\n\nA screenshot is attached on the Feedback panel.' : '') +
    '\n\nFeedback on admin.html:\n' + MY_BUILDS_SITE_URL + '/admin.html#feedback-wrap';
  await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text), subject, '/admin.html#feedback-wrap');
  return json({ success: true, message: 'Thanks. We have your feedback and will look at it.' });
}
async function handleFeedbackAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var url = new URL(request.url);
  var list = await getJsonKey(env, FEEDBACK_KEY, []);
  if (request.method === 'GET' && url.searchParams.get('shot')) {
    var want = list.filter(function (x) { return x.id === url.searchParams.get('shot') && x.shotKey; })[0];
    var obj = want ? await env.GALLERY_BUCKET.get(want.shotKey) : null;
    if (!obj) return new Response('Not found', { status: 404 });
    return new Response(obj.body, { headers: { 'Content-Type': obj.httpMetadata && obj.httpMetadata.contentType || 'image/png', 'Cache-Control': 'private, no-store' } });
  }
  if (request.method === 'GET') return json({ success: true, feedback: list.map(function (x) { return { id: x.id, at: x.at, nickname: x.nickname, email: x.email, message: x.message, page: x.page, hasShot: !!x.shotKey }; }) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var c = String((body && body.clear) || '');
  if (!c) return json({ success: false, message: 'Say which feedback to clear.' }, 400);
  var kept = [];
  for (var i = 0; i < list.length; i++) {
    var x = list[i];
    if (c === 'all' || x.id === c) { if (x.shotKey) await env.GALLERY_BUCKET.delete(x.shotKey); }
    else kept.push(x);
  }
  await env.VOTES.put(FEEDBACK_KEY, JSON.stringify(kept));
  await bumpAdminStamp(env);
  return json({ success: true, feedback: kept.length });
}
async function handleLapsSignupsAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var list = await getJsonKey(env, LAPS_SIGNUPS_KEY, []);
  if (request.method === 'GET') return json({ success: true, signups: list });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var c = String((body && body.clear) || '');
  if (c === 'all') list = [];
  else if (c) list = list.filter(function (x) { return x.email !== accessEmail(c); });
  else return json({ success: false, message: 'Say which sign-up to clear.' }, 400);
  await env.VOTES.put(LAPS_SIGNUPS_KEY, JSON.stringify(list));
  await bumpAdminStamp(env);
  return json({ success: true, signups: list });
}
// "R" + "Hughes-Chen" = "RHughes-Chen": only the characters a nickname may have, at least 3 and at most 20, and a
// number after it (2, 3 ...) when another member has it.
async function initialNickname(env, first, last) {
  var base = (String(first).trim().charAt(0) + String(last).trim()).replace(/[^A-Za-z0-9_.-]/g, '').replace(/^[^A-Za-z0-9]+/, '').slice(0, 20);
  if (!base) return '';
  if (base.length < 3) base = (base + '123').slice(0, 3);
  var map = await getNicknames(env);
  for (var n = 1; n < 100; n++) {
    var suffix = n === 1 ? '' : String(n);
    var nick = base.slice(0, 20 - suffix.length) + suffix;
    if (cleanNickname(nick) && !map[nick.toLowerCase()]) return nick;
  }
  return '';
}

async function sendJoinEmail(env, toEmail, link, code) {
  var subject = 'Welcome to MT3UK: your code is ' + code;
  var body = 'Thanks for joining MT3UK. Click the link below to finish joining, and you can like and comment on member builds and owner interviews:\n\n' + link +
    '\n\nOr enter this code on the Sign Up / Sign In page:\n\n' + code +
    '\n\nWant to show off your car too? Add it any time in My Garage, it\'s optional.' +
    '\n\nThis link and code expire in 15 minutes and can only be used once. If you did not ask to join, you can ignore this email.';
  var message = mailMessage(MY_BUILDS_FROM_EMAIL, toEmail, rawEmail(MY_BUILDS_FROM_EMAIL, toEmail, subject, body));
  await env.SEND_EMAIL.send(message);
}

var MAX_SIGN_IN_CODE_TRIES = 5;

function signInCodeKey(email) {
  return 'my-builds-code:' + email;
}

function signInCode() {
  var n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return ('00000' + n).slice(-6);
}

// Signs in with the 6-digit code from the sign-in email. Each code allows a
// few wrong guesses before it is thrown away, and using it also uses up the
// matching link.
async function handleMyBuildsVerifyCode(request, env) {
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  var email = ((body && body.email) || '').toString().trim().toLowerCase().slice(0, 200);
  var code = ((body && body.code) || '').toString().replace(/\D/g, '');
  var failed = json({ success: false, message: 'That code is not right or has expired. Check the latest email, or send a new code.' }, 400);
  if (!email || code.length !== 6) return failed;

  var key = signInCodeKey(email);
  var meta = await env.VOTES.getWithMetadata(key);
  var record = null;
  try { record = meta.value ? JSON.parse(meta.value) : null; } catch (e) { record = null; }
  if (!record) return failed;

  if (record.code !== code) {
    record.tries = (record.tries || 0) + 1;
    if (record.tries >= MAX_SIGN_IN_CODE_TRIES) {
      await env.VOTES.delete(key);
    } else {
      // Keep the code's original expiry, rather than restarting it.
      var expires = (meta.metadata && meta.metadata.expires) || 0;
      var now = Math.floor(Date.now() / 1000);
      if (expires < now + 60) {
        await env.VOTES.delete(key);
      } else {
        await env.VOTES.put(key, JSON.stringify(record), { expiration: expires, metadata: { expires: expires } });
      }
    }
    return failed;
  }

  await env.VOTES.delete(key);
  if (record.token) await env.VOTES.delete('my-builds-link:' + record.token);
  var joined = await completePendingJoin(env, email);
  var session = await createSession(env, email);
  return json({ success: true, session: session, email: email, joined: joined, access: joined ? await trackAccessStatus(env, email) : undefined });
}

async function handleMyBuildsSession(request, env) {
  var token = new URL(request.url).searchParams.get('token') || '';
  var email = token ? await env.VOTES.get('my-builds-link:' + token) : null;
  if (!email) {
    return json({ success: false, message: 'That link is invalid or has expired.' }, 400);
  }
  await env.VOTES.delete('my-builds-link:' + token);
  // The link has been used, so its matching code can't be.
  await env.VOTES.delete(signInCodeKey(email));
  var joined = await completePendingJoin(env, email);

  var session = await createSession(env, email);

  return json({ success: true, session: session, email: email, joined: joined, access: joined ? await trackAccessStatus(env, email) : undefined });
}

// A signed-in Laps-only account joins MT3UK from My Garage: it becomes a member with the same email and keeps its photo
// list. Its Laps record is removed, as it is when someone joins MT3UK from the sign-up page.
async function handleMyBuildsJoinMt3uk(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  if (!(await isLapsOnlyAccount(env, email))) return json({ success: true, joined: false });
  var lapsFiles = await env.VOTES.get('laps-files:' + email);
  await env.VOTES.put('subscriber:' + email, lapsFiles || (await env.VOTES.get('subscriber:' + email)) || JSON.stringify([]));
  await env.VOTES.delete('laps-files:' + email);
  await markSubscriberSince(env, email);
  await env.VOTES.delete(lapsAccountKey(email));
  return json({ success: true, joined: true });
}

async function handleMyBuildsGet(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);

  var files = await getSubscriberFiles(env, email);
  // Read straight from an uncached live R2 listing (caption/name derived
  // from the filename, mods/gallery/reel/votable from each photo's
  // sidecar) so a build the owner just uploaded or edited shows up right
  // away, not just after the (cached, for /votes and /likes) window or the
  // manifest rebuild pipeline catches up.
  var manifestOk = true;
  var manifest = [];
  if (files.length) {
    try {
      manifest = await listGalleryEntriesFromR2(env);
    } catch (e) {
      manifestOk = false;
    }
  }
  var byFile = {};
  manifest.forEach(function (p) { byFile[p.file] = p; });

  // R2's list() (used by listGalleryEntriesFromR2) is only eventually
  // consistent, unlike get/put by key - a photo just uploaded (e.g. via
  // "Add Another Car", which reloads this page immediately after) can
  // briefly be missing from it. Self-heal by re-adding any live photo
  // whose sidecar names this subscriber as the owner but that dropped out
  // of their saved file list, so a lagging listing can never look like a
  // deleted build and get pruned away below.
  var filesChanged = false;
  var garageOwner = await ownerKey(email);
  if (manifestOk) {
    var fileSet = {};
    files.forEach(function (f) { fileSet[f] = true; });
    manifest.forEach(function (p) {
      if (p.owner && p.owner === garageOwner && !fileSet[p.file]) {
        files.push(p.file);
        fileSet[p.file] = true;
        filesChanged = true;
      }
    });
  }

  // If the live listing failed, fall back to a bare-bones entry built from
  // each filename (no mods/colour/carId - those only live in sidecars) so
  // a transient R2 error degrades to a temporarily ungrouped view instead
  // of making the subscriber's builds vanish or signing them out.
  if (!manifestOk) {
    files.forEach(function (f) {
      var stem = f.replace(/\.[a-zA-Z0-9]+$/, '');
      var split = splitSubmitterName(stem);
      var caption = captionFromFilenameStem(split.stem);
      var entry = { file: f, mods: [], votable: true, gallery: true, reel: true, uploadedAt: 0 };
      if (caption) entry.caption = caption;
      if (split.name) entry.name = split.name;
      byFile[f] = entry;
    });
  }

  // A file can be missing from the live listing if it was deleted straight
  // from R2 (e.g. via the Delete Photo GitHub Action) rather than through
  // this API, which wouldn't have had a chance to prune it from the
  // subscriber's saved file list. Drop it here, and persist the cleanup so
  // it doesn't keep resurfacing as an empty placeholder on every load.
  // Only trust this when the listing actually succeeded - a transient R2
  // error must never be allowed to look like "every photo was deleted" and
  // wipe out the subscriber's saved file list.
  var liveFiles = files.filter(function (f) { return byFile[f]; });
  if (manifestOk && (filesChanged || liveFiles.length !== files.length)) {
    await env.VOTES.put(await subscriberFilesKey(env, email), JSON.stringify(liveFiles));
  }

  var entries = liveFiles.map(function (f) { return byFile[f]; });
  var groups = groupEntriesIntoCars(entries);
  // Cars added without a photo (or whose photos have all been deleted) are listed too.
  var noPhotoCars = await getMemberCars(env, email);
  noPhotoCars.forEach(function (id) {
    if (!groups.some(function (g) { return g.id === id; })) groups.push({ id: id, virtual: false, entries: [], noPhoto: true });
  });

  // Photos showing an old name (from before a nickname or Visibility
  // change reached them) get the member's current name. Only happens when
  // something is out of date, then the gallery is rebuilt.
  var shownAs = publicName(await getProfileRecord(env, email));
  if (manifestOk && shownAs) {
    var stale = entries.filter(function (entry) { return entry.name !== shownAs; });
    if (stale.length) {
      await Promise.all(stale.map(function (entry) {
        entry.name = shownAs;
        return setSidecarName(env, entry.file, shownAs);
      }));
      await triggerManifestRebuild(env).catch(function () {});
    }
  }

  // The member's one entry in this week's Build of the Week vote, and its
  // votes so far, for the warning shown before they switch entry.
  var voteWeek = voteWeekString(new Date());
  var entryPhoto = manifestOk ? memberVoteEntry(manifest, voteWeek, await ownerKey(email)) : null;
  var voteEntry = null;
  if (entryPhoto) {
    voteEntry = {
      file: entryPhoto.file,
      caption: entryPhoto.caption || '',
      votes: parseInt((await env.VOTES.get('votes:' + voteWeek + ':' + entryPhoto.file)) || '0', 10) || 0
    };
  }
  var records = {};
  await Promise.all(groups.map(async function (g) {
    if (!g.virtual) records[g.id] = await getCarRecord(env, g.id);
  }));
  // A listed car whose record has gone (removed elsewhere) is left out.
  groups = groups.filter(function (g) { return !g.noPhoto || records[g.id]; });
  groups.forEach(function (g) {
    var record = records[g.id];
    if (record && Array.isArray(record.photos) && record.photos.length) {
      // Respect the owner's saved/drag-reordered order; any photo not yet
      // in the saved order (e.g. just uploaded) goes first, newest first.
      var byFileMap = {};
      g.entries.forEach(function (entry) { byFileMap[entry.file] = entry; });
      var seen = {};
      var ordered = record.photos.map(function (f) { return byFileMap[f]; }).filter(Boolean);
      ordered.forEach(function (entry) { seen[entry.file] = true; });
      var rest = g.entries.filter(function (entry) { return !seen[entry.file]; })
        .sort(function (a, b) { return (b.uploadedAt || 0) - (a.uploadedAt || 0); });
      g.entries = rest.concat(ordered);
    } else {
      // Newest photo first within a car, so a photo just added is at the
      // top of its list.
      g.entries.sort(function (a, b) { return (b.uploadedAt || 0) - (a.uploadedAt || 0); });
    }
  });
  // Cars stay in the order they were first added (by their oldest photo),
  // so adding a photo doesn't reshuffle the garage.
  function firstAdded(g) {
    var made = records[g.id] && records[g.id].createdAt ? Date.parse(records[g.id].createdAt) || Infinity : Infinity;
    return g.entries.reduce(function (min, e) { return Math.min(min, e.uploadedAt || 0); }, g.entries.length ? Infinity : made);
  }
  groups.sort(function (a, b) { return firstAdded(a) - firstAdded(b); });

  // Cars kept in the garage (another make), and whether one has asked to be shown in the Gallery (one key).
  var galleryAsks = groups.some(function (g) { return records[g.id] && records[g.id].garageOnly === true; })
    ? (await getJsonKey(env, GARAGE_GALLERY_KEY, { pending: [] })).pending || [] : [];

  var drives = await getVehicleDrives(env);
  var cars = await Promise.all(groups.map(async function (g) {
    var record = records[g.id];
    var photos = await Promise.all(g.entries.map(async function (entry) {
      var comments = await getComments(env, entry.file);
      var visibleComments = comments.filter(function (c) { return !c.hidden; });
      var likeCount = parseInt((await env.VOTES.get('likes:' + entry.file)) || '0', 10) || 0;
      return {
        file: entry.file,
        caption: entry.caption || '',
        mods: entry.mods || [],
        gallery: entry.gallery !== false,
        reel: entry.reel !== false,
        votable: entry.votable !== false,
        inVote: !!(voteEntry && voteEntry.file === entry.file),
        added: entry.added || '',
        voteBlocked: !!entry.voteBlocked,
        commentCount: visibleComments.length,
        likeCount: likeCount
      };
    }));
    // A car without a saved record takes its details from its first photo.
    var first = g.entries.reduce(function (o, e) { return (e.uploadedAt || 0) < (o.uploadedAt || 0) ? e : o; }, g.entries[0]) || {};
    var mods = record && Array.isArray(record.mods) ? record.mods : (first.mods || []);
    var color = record && record.color ? record.color : (first.color || '');
    var name = record ? record.name : (first.caption || 'MT3UK member build');
    var createdAt = record ? record.createdAt : new Date(first.uploadedAt || Date.now()).toISOString();
    // The model and mods list (with its owner-only dates and costs) come
    // back only here, to the owner.
    var details = g.virtual ? null : await getCarDetails(env, g.id);
    return {
      id: g.id,
      virtual: !!g.virtual,
      name: name,
      mods: mods,
      color: color,
      make: (details && details.make) || '',
      vehicleType: (details && details.vehicleType) || '',
      drive: carDrive(details, drives),
      driveSet: !!(details && DRIVES.indexOf(details.drive) !== -1),
      garageOnly: !!(record && record.garageOnly === true),
      otherMake: !!((details && ((details.make && details.make !== 'Tesla') || NON_TESLA_MODELS[details.model])) || (record && (record.garageOnly === true || record.galleryApproved))),
      galleryAsked: !!(record && record.garageOnly === true && galleryAsks.some(function (r) { return r.carId === g.id; })),
      model: (details && details.model) || '',
      version: (details && details.version) || '',
      year: (details && details.year) || '',
      weight: (details && details.weight) || '',
      specs: (details && details.specs) || null,
      plans: (details && details.plans) || [],
      view: specsToView(details && details.specs, true, mods),
      createdAt: createdAt,
      commentCount: photos.reduce(function (sum, p) { return sum + p.commentCount; }, 0),
      likeCount: photos.reduce(function (sum, p) { return sum + p.likeCount; }, 0),
      photos: photos
    };
  }));

  var profile = await getProfile(env, email);
  return json({
    success: true,
    email: email,
    firstName: profile ? profile.firstName : '',
    lastName: profile ? profile.lastName : '',
    // The name on their builds, comments and likes (nickname, or full name
    // if they chose that in Profile, Visibility).
    shownAs: shownAs || '',
    cars: cars,
    voteEntry: voteEntry,
    lapsOnly: await isLapsOnlyAccount(env, email)
  });
}

// Takes a member's photo out of this week's vote: voting off, and its votes
// this week removed so it can't still win the tally.
async function withdrawVoteEntry(env, file, weekStr) {
  var key = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var obj = await env.GALLERY_BUCKET.get(key);
    if (obj) sidecar = await obj.json();
  } catch (e) {}
  sidecar.votable = false;
  await putSidecar(env, key, sidecar);
  await env.VOTES.delete('votes:' + weekStr + ':' + file);
}

async function handleMyBuildsUpdate(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var file = ((body && body.file) || '').toString();
  var files = await getSubscriberFiles(env, email);
  if (files.indexOf(file) === -1) {
    return json({ success: false, message: 'That build is not linked to your account' }, 403);
  }

  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  // Backfills the owner email onto legacy sidecars that predate comment
  // notifications, so this photo starts receiving them from here on.
  if (!sidecar.email) sidecar.email = email;

  // A photo of a car kept in the garage (another make) stays out of the Gallery, the Reel and the vote
  // until MT3UK approves the car (POST /my-builds/car/gallery-request); its other details can still change.
  var garageOnly = sidecar.garageOnly === true || (await isLapsOnlyAccount(env, email));
  if (garageOnly && body && (body.gallery === true || body.reel === true || body.votable === true || body.vote === 'enter')) {
    return json({ success: false, garageOnly: true, message: GARAGE_ONLY_MESSAGE }, 403);
  }

  // Voting on means "this is my entry in this week's Build of the Week
  // vote". Each member has one entry: entering a photo takes their other
  // entry out (losing its votes this week, which My Garage warns about
  // first). A photo entered from outside this week's window is stamped
  // with today's date so it counts as entered this week.
  var voteWeek = voteWeekString(new Date());
  var wasVotable = sidecar.votable !== false;
  var withdraw = [];
  var clearVotes = false;
  // My Garage's Voting tick sends vote: 'enter' or 'leave' (after warning
  // the member about lost votes). A plain votable true/false, as the Edit
  // Build pop-up used to send, only sets the flag and never switches the
  // member's entry, so saving other changes can't cost them their votes.
  var voteAction = body && (body.vote === 'enter' || body.vote === 'leave') ? body.vote : null;
  if (!voteAction && body && body.votable === false && wasVotable) voteAction = 'leave';
  if (voteAction === 'enter' && sidecar.voteBlocked === true) {
    return json({ success: false, message: 'This photo was taken out of voting by MT3UK. You can enter a different photo instead.' }, 403);
  }
  if (voteAction === 'enter') {
    var voteManifest = await listGalleryEntriesFromR2(env);
    var owner = await ownerKey(email);
    var thisPhoto = voteManifest.filter(function (p) { return p.file === file; })[0];
    withdraw = voteManifest.filter(function (p) {
      return p.owner === owner && p.file !== file && isOpenForVote(p, voteWeek);
    }).map(function (p) { return p.file; });
    if (!thisPhoto || !isOpenForVote(thisPhoto, voteWeek)) sidecar.votableSince = ukDateString(new Date());
    delete sidecar.votable;
  } else if (voteAction === 'leave') {
    sidecar.votable = false;
    clearVotes = true;
  }
  ['gallery', 'reel'].forEach(function (flag) {
    if (typeof (body && body[flag]) === 'boolean') {
      if (body[flag] === false) {
        sidecar[flag] = false;
      } else {
        delete sidecar[flag];
      }
    }
  });
  // A plain votable: true only turns the flag back on (no entry switching).
  if (!voteAction && body && body.votable === true && !wasVotable && sidecar.voteBlocked !== true) {
    delete sidecar.votable;
  }

  if (!garageOnly && sidecar.gallery === false && sidecar.reel === false && sidecar.votable === false) {
    return json({ success: false, message: 'At least one of Gallery, Reel or Voting must stay on, otherwise the photo won’t be visible anywhere.' }, 400);
  }

  if (body && Array.isArray(body.mods)) {
    var mods = body.mods.map(function (m) { return String(m).trim(); }).filter(Boolean).slice(0, 50);
    if (mods.length) {
      sidecar.mods = mods;
    } else {
      delete sidecar.mods;
    }
  }

  await putSidecar(env, sidecarKey, sidecar);
  await Promise.all(withdraw.map(function (f) { return withdrawVoteEntry(env, f, voteWeek); }));
  if (clearVotes) await env.VOTES.delete('votes:' + voteWeek + ':' + file);

  await triggerManifestRebuild(env);

  return json({ success: true, file: file, withdrawn: withdraw });
}

// A car's mods for other members (the Gallery's Full mods list): found from
// one of its photos. Public parts only, never dates, fitters or costs.
async function handleCarPublic(request, env) {
  var url = new URL(request.url);
  var file = String(url.searchParams.get('file') || '');
  if (!file || file.indexOf('/') !== -1 || file.length > 200) return json({ success: false, message: 'file is required' }, 400);
  var sidecar = null;
  try {
    var obj = await env.GALLERY_BUCKET.get('gallery/' + file + '.json');
    if (obj) sidecar = await obj.json();
  } catch (e) {}
  if (!sidecar) return json({ success: false, message: 'Not found' }, 404);
  var ownerEmail = await sidecarOwnerEmail(env, file, sidecar);
  var ownerProfile = ownerEmail ? await getProfileRecord(env, ownerEmail) : null;
  var out = { success: true, file: file, name: '', make: '', vehicleType: '', model: '', version: '', year: '', ownerName: '', ownerId: '', canAsk: false, view: [] };
  var record = sidecar.carId ? await getCarRecord(env, sidecar.carId) : null;
  var details = sidecar.carId ? await getCarDetails(env, sidecar.carId) : null;
  out.name = (record && record.name) || '';
  if (details) {
    out.make = details.make || '';
    out.vehicleType = details.vehicleType || '';
    out.model = details.model || '';
    out.version = details.version || '';
    out.year = details.year || '';
  }
  var flat = (record && record.mods) || (Array.isArray(sidecar.mods) ? sidecar.mods : []);
  out.view = specsToView(details && details.specs, false, flat);
  if (sidecar.carId) {
    out.carId = sidecar.carId;
    out.track = await trackBestsForCar(env, sidecar.carId);
  }
  if (ownerEmail) {
    out.ownerName = publicName(ownerProfile) || 'MT3UK member';
    out.ownerId = await ownerKey(ownerEmail);
    out.canAsk = !ownerProfile.modQuestionsOff && !ownerProfile.dmBlocked;
    // Signed in: whether it's their own car (no asking yourself).
    var viewer = request.headers.get('X-Session-Token') ? await resolveSession(request, env) : null;
    if (viewer && viewer === ownerEmail) out.mine = true;
  }
  var res = json(out);
  res.headers.set('Cache-Control', 'private, max-age=60');
  return res;
}

// ---------- Track sessions (track.html, js/track-parse.js) ----------
// A member's track days and drag runs. The file is read in the browser and
// only the laps, summary and a trimmed trace come here. Everything is in KV
// under single keys read with get(), never list():
//   track-session:<id>          one session (private unless shared), gzipped
//   track-source:<id>           that session's readings, gzipped, for the owner only (changing its type)
//   track-index:<ownerKey>      that member's session summaries
//   track-public:<carId>        the car's shared session summaries
//   track-board:<venue>:<layout> / drag-board:<venue>   best per car
//   track-library               the admin's tracks, over data/tracks.json
//   track-requests              "new track" requests for the admin
var TRACKS_URL = MY_BUILDS_SITE_URL + '/data/tracks.json';
var TRACK_SESSION_MAX_BYTES = 1500000;
// Sessions are stored gzipped (about 60% smaller). The page sends them
// gzipped too; TRACK_SESSION_MAX_BYTES is the most it may send or that may be
// stored, and a session may be at most this big once unzipped.
var TRACK_UNZIPPED_MAX_BYTES = 6000000;
// The readings kept with a session so its type can be changed later.
var TRACK_SOURCE_MAX_BYTES = 6000000;
var TRACK_SOURCE_UNZIPPED_MAX_BYTES = 22000000;

async function gzipText(text) {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}

// Unzips, stopping (and throwing) once past max bytes.
async function gunzipText(data, max) {
  var reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  var chunks = [], n = 0;
  for (;;) {
    var r = await reader.read();
    if (r.done) break;
    n += r.value.length;
    if (n > max) { await reader.cancel(); throw new Error('too big'); }
    chunks.push(r.value);
  }
  var out = new Uint8Array(n), o = 0;
  chunks.forEach(function (c) { out.set(c, o); o += c.length; });
  return new TextDecoder().decode(out);
}

function isGzip(buf) {
  var b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  return b.length === 2 && b[0] === 0x1f && b[1] === 0x8b;
}

// Sessions saved before compression are plain JSON; newer ones gzipped.
async function getTrackSession(env, id) {
  try {
    var buf = await env.VOTES.get('track-session:' + id, 'arrayBuffer');
    if (!buf) return null;
    return JSON.parse(isGzip(buf) ? await gunzipText(buf, TRACK_UNZIPPED_MAX_BYTES) : new TextDecoder().decode(buf));
  } catch (e) {
    return null;
  }
}

async function putTrackSession(env, rec) {
  var gz = await gzipText(JSON.stringify(rec));
  if (gz.byteLength > TRACK_SESSION_MAX_BYTES) return false;
  await env.VOTES.put('track-session:' + rec.id, gz);
  return true;
}
var TRACK_PRIVACY = ['private', 'build', 'board'];
var TRACK_CONDITIONS = ['Dry', 'Damp', 'Wet'];
var TRACK_BOARD_MAX = 1000;

function trackText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 80);
}
function trackNum(v, lo, hi) {
  // Left blank is blank, not 0.
  if (v == null || (typeof v === 'string' && v.trim() === '')) return null;
  var n = Number(v);
  return isFinite(n) && n >= lo && n <= hi ? n : null;
}
function trackId(v) {
  var s = String(v || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s;
}
function trackDist(a, b) {
  var R = 6371000, d1 = (b[0] - a[0]) * Math.PI / 180, d2 = (b[1] - a[1]) * Math.PI / 180;
  var h = Math.sin(d1 / 2) * Math.sin(d1 / 2) + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.sin(d2 / 2) * Math.sin(d2 / 2);
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
function trackLine(v) {
  if (!Array.isArray(v) || v.length !== 2) return null;
  var out = v.map(function (p) { return Array.isArray(p) ? [trackNum(p[0], -90, 90), trackNum(p[1], -180, 180)] : [null, null]; });
  return out.every(function (p) { return p[0] !== null && p[1] !== null; }) ? out : null;
}

// The site's track list with the admin's changes on top.
async function getTrackLibrary(env) {
  var base = { venues: [] };
  try {
    var res = await fetch(TRACKS_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (res.ok) base = await res.json();
  } catch (e) {}
  var extra = await getJsonKey(env, 'track-library', { venues: [] });
  var list = (base.venues || []).slice();
  (extra.venues || []).forEach(function (v) {
    var i = list.findIndex(function (x) { return x.id === v.id; });
    if (v.removed) { if (i !== -1) list.splice(i, 1); return; }
    if (i === -1) list.push(v); else list[i] = v;
  });
  return { venues: list };
}

function cleanTrackVenue(v) {
  if (!v || typeof v !== 'object') return null;
  var id = trackId(v.id || v.name);
  var name = trackText(v.name, 60);
  var lat = trackNum(v.lat, -90, 90), lng = trackNum(v.lng, -180, 180);
  if (!id || !name || lat === null || lng === null) return null;
  var out = { id: id, name: name, type: ['drag', 'sprint'].indexOf(v.type) !== -1 ? v.type : 'circuit', lat: lat, lng: lng, radius: trackNum(v.radius, 200, 10000) || 2000 };
  if (v.check) out.check = true;
  // The label the admin types for this entry on the Tracks list (blank keeps the built-in words).
  var kindLabel = trackText(v.kindLabel, 40);
  if (kindLabel) out.kindLabel = kindLabel;
  // Added by a member from the Add a session page, live straight away and waiting for the admin's review.
  if (v.review) out.review = true;
  // A sprint-type venue that is a hill climb: the leaderboards list those on their own.
  if (out.type === 'sprint' && v.hill) out.hill = true;
  // Circuits have layouts; sprints and hill climbs have courses, each with
  // a separate finish line.
  if (out.type === 'circuit' || out.type === 'sprint') {
    out.layouts = (Array.isArray(v.layouts) ? v.layouts : []).slice(0, 12).map(function (l) {
      var lid = trackId(l && (l.id || l.name));
      if (!lid) return null;
      var lo = { id: lid, name: trackText(l.name, 60) || lid, length: trackNum(l.length, 300, 30000) || 0 };
      var sl = trackLine(l.startLine);
      if (sl) lo.startLine = sl;
      var fl = out.type === 'sprint' ? trackLine(l.finishLine) : null;
      if (fl) lo.finishLine = fl;
      var lorg = out.type === 'sprint' ? trackText(l.organizer, 40) : '';
      if (lorg) lo.organizer = lorg;
      lo.sectors = (Array.isArray(l.sectors) ? l.sectors : []).map(trackLine).filter(Boolean).slice(0, 8);
      lo.corners = (Array.isArray(l.corners) ? l.corners : []).slice(0, 40).map(function (c) {
        var cn = trackText(c && c.name, 40), clat = trackNum(c && c.lat, -90, 90), clng = trackNum(c && c.lng, -180, 180);
        return cn && clat !== null && clng !== null ? { name: cn, lat: clat, lng: clng } : null;
      }).filter(Boolean);
      if (l.check) lo.check = true;
      return lo;
    }).filter(Boolean);
  }
  return out;
}

// Only finite numbers in nested arrays: the laps' traces.
function cleanNumArrays(v, depth) {
  if (!Array.isArray(v)) return [];
  return v.map(function (x) {
    if (depth > 1) return cleanNumArrays(x, depth - 1);
    var n = Number(x);
    return isFinite(n) ? n : 0;
  });
}

function cleanTrackLaps(laps) {
  return (Array.isArray(laps) ? laps : []).slice(0, 300).map(function (l) {
    var t = trackNum(l && l.time, 1, 36000);
    if (t === null) return null;
    // The car's own figures for this one lap (Track Mode files).
    var lc = l.carData && typeof l.carData === 'object' ? cleanCarData(Object.assign({}, l.carData, { run: 1 }), true) : null;
    if (lc) delete lc.run;
    var out = {
      n: trackNum(l.n, 1, 1000) || 0, start: trackNum(l.start, 0, 864000) || 0, time: t,
      dist: trackNum(l.dist, 0, 100000) || 0, vmax: trackNum(l.vmax, 0, 500) || 0,
      kind: ['timed', 'in', 'out', 'slow', 'short'].indexOf(l.kind) !== -1 ? l.kind : 'timed',
      sectors: cleanNumArrays(l.sectors, 1).slice(0, 10),
      // Which file of the day the lap came from (several files make one session).
      run: trackNum(l.run, 1, 50) || undefined
    };
    if (lc && Object.keys(lc).length) out.carData = lc;
    return out;
  }).filter(Boolean);
}

function cleanTrackRuns(runs) {
  var keys = ['start', 'lat', 'lng', 'ft60', 'ft60Speed', 'eighth', 'eighthSpeed', 'quarter', 'quarterSpeed', 's30', 's60', 's100', 'k100', 's60to100', 'vmax'];
  return (Array.isArray(runs) ? runs : []).slice(0, 50).map(function (r) {
    var o = {};
    keys.forEach(function (k) { var n = Number(r && r[k]); if (r && r[k] != null && isFinite(n)) o[k] = n; });
    o.curve = cleanNumArrays(r && r.curve, 2).slice(0, 400);
    return o.s60 || o.s30 ? o : null;
  }).filter(Boolean);
}

// The parsed session from the browser, checked against the track list.
// Venue and layout names come from the list, not the browser.
// The car's own channels summarised by the page (js/track-parse.js carData):
// only known keys, as numbers within sensible limits.
function cleanCarData(c, inner) {
  if (!c || typeof c !== 'object') return null;
  var out = {};
  function grp(key, fields, lo, hi) {
    var g = c[key];
    if (!g || typeof g !== 'object') return;
    var o = {}, any = false;
    fields.forEach(function (f) { var n = trackNum(g[f], lo, hi); if (n !== null) { o[f] = n; any = true; } });
    if (any) out[key] = o;
  }
  grp('soc', ['start', 'end'], 0, 100);
  grp('power', ['max', 'regen', 'early', 'late'], 0, 5000);
  grp('throttle', ['full'], 0, 1);
  grp('brakePressure', ['max'], 0, 1000);
  grp('batteryTemp', ['start', 'max'], -100, 1000);
  grp('brakeTemp', ['max'], -100, 5000);
  grp('inverterTemp', ['max'], -100, 1000);
  grp('tyrePressure', ['start', 'end', 'max'], 0, 20);
  grp('slip', ['max'], 0, 100);
  // One set per file when a day was made from several (inner: one of those).
  if (inner) {
    var r = trackNum(c.run, 1, 50);
    if (r === null || Object.keys(out).length === 0) return null;
    out.run = Math.round(r);
    return out;
  }
  if (Array.isArray(c.runs)) {
    var runs = c.runs.slice(0, 20).map(function (x) { return cleanCarData(x, true); }).filter(Boolean);
    if (runs.length > 1) out.runs = runs;
  }
  function names(list) { return (Array.isArray(list) ? list : []).slice(0, 12).map(function (x) { return trackText(x, 30); }).filter(Boolean); }
  out.found = names(c.found);
  out.empty = names(c.empty);
  return out.found.length || out.empty.length ? out : null;
}

function cleanTrackSession(s, library) {
  if (!s || typeof s !== 'object') return { error: 'No session sent' };
  // Track day (laps), drag run, sprint or hill climb (start to finish), or
  // other (autotests, road drives: mapped but never on a leaderboard).
  var out = { type: ['drag', 'sprint', 'other'].indexOf(s.type) !== -1 ? s.type : 'track' };
  out.format = ['VBO', 'CSV', 'GPX'].indexOf(s.format) !== -1 ? s.format : 'CSV';
  out.hz = trackNum(s.hz, 0, 1000) || 0;
  out.sats = trackNum(s.sats, 0, 64);
  out.quality = ['good', 'fair', 'rough'].indexOf(s.quality) !== -1 ? s.quality : 'rough';
  out.date = /^\d{4}-\d{2}-\d{2}$/.test(s.date || '') ? s.date : ukDateString(new Date());
  out.time = /^\d{2}:\d{2}$/.test(s.time || '') ? s.time : '';
  ['duration', 'distance', 'vmax', 'latMax', 'brakeMax', 'accMax', 'bestTime', 'possible'].forEach(function (k) { var n = trackNum(s[k], -100, 1e7); if (n !== null) out[k] = n; });
  var fname = trackText(s.fileName, 200);
  if (fname) out.fileName = fname;
  // A lap timer file joined with a Track Mode file: the car file's name and how well they lined up.
  if (s.carSource && typeof s.carSource === 'object') {
    var cs = { name: trackText(s.carSource.name, 120) }, csShift = trackNum(s.carSource.shift, -86400, 86400), csMatch = trackNum(s.carSource.match, 0, 1);
    if (csShift !== null) cs.shift = csShift;
    if (csMatch !== null) cs.match = csMatch;
    if (s.carSource.speed) cs.speed = true;
    if (s.carSource.g) cs.g = true;
    out.carSource = cs;
  }
  // Which version of the timing code worked this out (see MT3UKTrack.ANALYSIS_VERSION); none means the first.
  var av = trackNum(s.analysisVersion, 1, 1000);
  if (av) out.analysisVersion = Math.round(av);
  // Saved without times because its course is not listed yet: the admin has been told.
  var pending = trackText(s.pendingCourse, 60);
  if (pending) out.pendingCourse = pending;
  out.speedDerived = !!s.speedDerived;
  out.gDerived = !!s.gDerived;
  var venue = (library.venues || []).find(function (v) { return v.id === s.venueId; }) || null;
  if (venue) { out.venueId = venue.id; out.venue = venue.name; }
  else out.venue = trackText(s.venueName || s.venue, 60) || (out.type === 'drag' ? 'Drag run' : out.type === 'sprint' ? 'Sprint' : out.type === 'other' ? 'Drive' : 'Unknown track');
  out.origin = cleanNumArrays(s.origin, 1).slice(0, 2);
  var carData = cleanCarData(s.carData);
  if (carData) out.carData = carData;
  if (out.type === 'drag') {
    out.runs = cleanTrackRuns(s.runs);
    if (s.rollout) out.rollout = true;
    if (!out.runs.length) return { error: 'No drag run found in this file' };
    // At a venue only if the first run starts inside a drag venue.
    var r0 = out.runs[0];
    var dv = (library.venues || []).find(function (v) { return v.type === 'drag' && trackDist([v.lat, v.lng], [r0.lat, r0.lng]) <= v.radius; });
    out.atVenue = !!dv;
    if (dv) { out.venueId = dv.id; out.venue = dv.name; } else { delete out.venueId; }
    // The path is kept for street runs only (the save handlers drop it from every other drag run).
    var dol = s.trace && Array.isArray(s.trace.outline) ? s.trace.outline : [];
    out.outline = cleanNumArrays(dol, 2).slice(0, 2000).map(function (p) { return p.slice(0, 3); });
    return out;
  }
  var wantVenue = out.type === 'sprint' ? 'sprint' : 'circuit';
  if (venue && venue.type !== wantVenue) { delete out.venueId; venue = null; }
  var layout = venue && venue.layouts ? venue.layouts.find(function (l) { return l.id === s.layoutId; }) : null;
  if (layout) { out.layoutId = layout.id; out.layout = layout.name; }
  out.laps = cleanTrackLaps(s.laps);
  if (!out.laps.length && out.type !== 'other') return { error: out.type === 'sprint' ? 'No timed runs found in this file' : 'No laps found in this file' };
  if (out.type === 'other') {
    var ol = s.trace && Array.isArray(s.trace.outline) ? s.trace.outline : [];
    out.outline = cleanNumArrays(ol, 2).slice(0, 2000).map(function (p) { return p.slice(0, 3); });
  }
  out.best = trackNum(s.best, 1, 1000);
  var runs = trackNum(s.runs, 2, 50);
  if (runs) out.runs = Math.round(runs);
  out.bestSectors = cleanNumArrays(s.bestSectors, 1).slice(0, 10);
  out.sectorsByThirds = !!s.sectorsByThirds;
  out.startLine = trackLine(s.startLine);
  if (out.type === 'sprint') {
    out.finishLine = trackLine(s.finishLine);
    // Who ran it (B19, say): courses at one venue can have different lines.
    var org = trackText(s.organizer, 40);
    if (org) out.organizer = org;
    if (s.ignoreFinish === false) out.ignoreFinish = false;
    // A hill climb rather than a sprint (the member's pick, or the track list's): both are timed start to finish.
    if (s.hill) out.hill = true;
    // A faster pass crosses the lines the other way round: the page warns that they may be the wrong way round.
    // Which signal started the clock on a standing start: the accelerometer (g) or the speed, and the lead in seconds.
    if (s.launch && typeof s.launch === 'object' && (s.launch.from === 'g' || s.launch.from === 'speed')) {
      var ld = trackNum(s.launch.lead, 0, 10);
      out.launch = { from: s.launch.from, lead: ld == null ? 0 : ld };
    }
    if (s.reverseRun && typeof s.reverseRun === 'object') {
      var rr = { peak: trackNum(s.reverseRun.peak, 0, 500), time: trackNum(s.reverseRun.time, 0, 100000), fwdPeak: trackNum(s.reverseRun.fwdPeak, 0, 500) };
      if (rr.peak && rr.time && rr.fwdPeak) out.reverseRun = rr;
    }
  }
  out.startLineFromMember = !!s.startLineFromMember;
  // Tesla dashcam telemetry: timed from frame numbers, and on the leaderboards like any other session.
  if (s.dashcam) out.dashcam = true;
  // The admin accepted the member's own lines for this session: a re-time keeps them, whatever the course's are.
  if (s.linesAccepted) out.linesAccepted = true;
  // On its layout by the path of the drive: the file has no lap from the start line back to itself, so the laps were timed from a point on the trace.
  if (s.lapsFromTrace) out.lapsFromTrace = true;
  // The member picked this layout themselves: only they change it (the admin's re-time and repairs leave it).
  if (s.layoutPicked && out.layoutId) out.layoutPicked = true;
  // MT3UK changed the layout at the member's request: when, who asked, and what it was before.
  if (s.layoutByAdmin && typeof s.layoutByAdmin === 'object' && s.layoutByAdmin.at && out.layoutId) {
    out.layoutByAdmin = { at: trackText(s.layoutByAdmin.at, 40), note: trackText(s.layoutByAdmin.note, 200), from: trackText(s.layoutByAdmin.from, 60) };
  }
  // A course with official lines only takes sessions timed on them (within
  // 25 m): lines a member moved never reach its leaderboard.
  if (layout && layout.startLine) {
    var near = function (a, b) { return a && b && trackDist([(a[0][0] + a[1][0]) / 2, (a[0][1] + a[1][1]) / 2], [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2]) <= 25; };
    var onOfficial = near(out.startLine, layout.startLine) && (out.type !== 'sprint' || !layout.finishLine || near(out.finishLine, layout.finishLine));
    if (!onOfficial) { delete out.layoutId; delete out.layout; layout = null; }
  }
  out.corners = (Array.isArray(s.corners) ? s.corners : []).slice(0, 40).map(function (c) {
    return { n: trackNum(c.n, 1, 100) || 0, d: trackNum(c.d, 0, 100000) || 0, x: trackNum(c.x, -1e6, 1e6) || 0, y: trackNum(c.y, -1e6, 1e6) || 0, v: trackNum(c.v, 0, 500) || 0, lat: trackNum(c.lat, -90, 90), lng: trackNum(c.lng, -180, 180), name: trackText(c.name, 40) };
  });
  var tr = s.trace && s.trace.laps && typeof s.trace.laps === 'object' ? s.trace.laps : {};
  var laps = {};
  Object.keys(tr).slice(0, 300).forEach(function (k) { if (/^\d{1,4}$/.test(k)) laps[k] = cleanNumArrays(tr[k], 2).slice(0, 20000); });
  out.trace = { hz: trackNum(s.trace && s.trace.hz, 0.1, 50) || 5, laps: laps };
  // A best lap faster than the layout allows (over about 300 km/h average) is refused.
  if (layout && layout.length && out.bestTime && out.bestTime < layout.length / 85) return { error: out.type === 'sprint' ? 'That run time is not possible here' : 'That lap time is not possible here' };
  return out;
}

function trackSummary(rec) {
  var o = {
    id: rec.id, carId: rec.carId, type: rec.type, venueId: rec.venueId || '', venue: rec.venue, layoutId: rec.layoutId || '', layout: rec.layout || '',
    date: rec.date, time: rec.time || '', privacy: rec.privacy, conditions: rec.conditions || '', tyres: rec.tyres || '', temp: rec.temp, tempSource: rec.tempSource || '', weather: rec.weather || null,
    vmax: rec.vmax || 0, quality: rec.quality
  };
  if (rec.organizer) o.organizer = rec.organizer;
  if (rec.logger) o.logger = rec.logger;
  // Where it was, to about 100 m: sessions at a track we do not list yet are matched to each other by place.
  if (rec.origin && rec.origin.length === 2 && isFinite(rec.origin[0]) && isFinite(rec.origin[1])) o.origin = [Math.round(rec.origin[0] * 1000) / 1000, Math.round(rec.origin[1] * 1000) / 1000];
  // Battery at the start and end (Track Mode files), so a day's group can add up the charge used.
  if (rec.carData && rec.carData.soc && isFinite(rec.carData.soc.start) && isFinite(rec.carData.soc.end)) o.soc = [rec.carData.soc.start, rec.carData.soc.end];
  // The car's own Track Mode figures are in the session, so a board can show which runs have them.
  if (rec.carData && Object.keys(rec.carData).length) o.trackMode = true;
  if (rec.tyreMake) o.tyreMake = rec.tyreMake;
  if (rec.tyreModel) o.tyreModel = rec.tyreModel;
  if (rec.drive) o.drive = rec.drive;
  // Brake pads and how hard and hot the brakes worked, for Compare pads.
  if (rec.pads) o.pads = rec.pads;
  ['padFrontMake', 'padFrontCompound', 'padRearMake', 'padRearCompound'].forEach(function (k) { if (rec[k]) o[k] = rec[k]; });
  if (isFinite(rec.brakeMax) && rec.brakeMax > 0) o.brakeG = rec.brakeMax;
  if (rec.carData && rec.carData.brakeTemp && isFinite(rec.carData.brakeTemp.max)) o.brakeTemp = rec.carData.brakeTemp.max;
  if (rec.street) o.street = true;
  if (rec.unlisted) o.unlisted = true;
  if (rec.offBoard) o.offBoard = true;
  if (rec.dashcam) o.dashcam = true;
  var mode = trackModeFigures(rec.carData, rec.laps);
  if (mode) o.mode = mode;
  if (rec.type === 'drag') {
    var runs = rec.runs || [];
    var bq = runs.filter(function (r) { return r.quarter; }).sort(function (a, b) { return a.quarter - b.quarter; })[0];
    var b60 = runs.filter(function (r) { return r.s60; }).sort(function (a, b) { return a.s60 - b.s60; })[0];
    o.runs = runs.length;
    if (bq) { o.quarter = bq.quarter; o.quarterSpeed = bq.quarterSpeed; }
    if (b60) o.s60 = b60.s60;
    o.atVenue = !!rec.atVenue;
  } else {
    o.bestTime = rec.bestTime || null;
    o.laps = (rec.laps || []).length;
  }
  return o;
}

// Parts that matter on a track: wheels, tyres, suspension, brakes,
// performance, aero, and anything that says it saves weight. The same rule as
// isTrackPart in js/track-parse.js (a test keeps the two together).
var TRACK_AREAS = { wheels: 1, tyres: 1, suspension: 1, brakes: 1, performance: 1 };
var TRACK_WORDS = /\b(tyres?|tires?|coilovers?|springs?|dampers?|shocks?|anti[- ]?roll|sway|brakes?|pads?|discs?|rotors?|calipers?|wheels?|rims?|spacers?|aero|wing|splitter|diffuser|canards?|lowering|geometry|alignment|camber|toe|tune|tuned|boost|cooling|cooler)\b/i;
var WEIGHT_WORDS = /\b\d+(?:\.\d+)?\s?kg\b|weight[- ]?(?:saving|saved|reduction|loss)|lightweight|lightened/i;
function isTrackPart(areaId, part) {
  part = part || {};
  var text = (part.kind ? part.kind + ' ' : '') + (part.what || '');
  if (WEIGHT_WORDS.test(text)) return true;
  if (TRACK_AREAS[areaId]) return true;
  if (areaId === 'bodywork') return part.kind === 'Aero';
  if (areaId === 'mods' || areaId === 'other') return TRACK_WORDS.test(text);
  return false;
}

// The track-relevant parts of a build, as short lines for a leaderboard row.
// The Tesla model a car's name gives away ("DEVIANT MODEL S" is a Model S), for a car whose details have
// no make or model, so its board row still matches the model chip. Kept the same as js/vehicle-data.js.
function modelInName(name) {
  var m = /\bmodel\s*([3sxy])\b/i.exec(String(name || ''));
  return m ? 'Model ' + m[1].toUpperCase() : '';
}

function trackBoardMods(record, details) {
  var out = [];
  specsToView(details && details.specs, false, (record && record.mods) || []).forEach(function (a) {
    (a.parts || []).forEach(function (p) {
      if (p.empty || !p.what || !isTrackPart(a.id, p)) return;
      var tag = p.kind || (a.id === 'mods' ? '' : a.label);
      out.push(trackText((tag ? tag + ': ' : '') + p.what, 90));
    });
  });
  return out.slice(0, 30);
}

// Each car's fastest here for every mix of conditions and tyres, so a board
// can be filtered ("Dry, Michelin") and still rank each car fairly.
var TRACK_BESTS_MAX = 16;
function trackBests(list) {
  var by = {};
  list.forEach(function (s) {
    var k = (s.conditions || '') + '|' + String(s.tyres || '').toLowerCase() + '|' + String(s.pads || '').toLowerCase();
    if (!by[k] || trackScore(s) < trackScore(by[k])) by[k] = s;
  });
  return Object.keys(by).map(function (k) { return by[k]; })
    .sort(function (a, b) { return trackScore(a) - trackScore(b); }).slice(0, TRACK_BESTS_MAX)
    .map(function (s) {
      var b = { sessionId: s.id, date: s.date, conditions: s.conditions || '', tyres: s.tyres || '' };
      if (s.tyreMake) b.tyreMake = s.tyreMake;
      if (s.tyreModel) b.tyreModel = s.tyreModel;
      if (s.drive) b.drive = s.drive;
      if (typeof s.temp === 'number' && isFinite(s.temp)) b.temp = s.temp;
      if (s.pads) b.pads = s.pads;
      if (s.padFrontMake) b.padMake = s.padFrontMake;
      if (s.padFrontCompound) b.padCompound = s.padFrontCompound;
      if (s.brakeG) b.brakeG = s.brakeG;
      if (s.brakeTemp) b.brakeTemp = s.brakeTemp;
      if (s.type === 'drag') { b.quarter = s.quarter; b.quarterSpeed = s.quarterSpeed; b.s60 = s.s60; } else b.time = s.bestTime;
      return b;
    });
}

function trackBoardKey(rec) {
  if (rec.type === 'drag') return rec.venueId && rec.atVenue && !rec.street ? 'drag-board:' + rec.venueId : '';
  if (rec.type === 'other') return '';
  var kind = rec.type === 'sprint' ? 'sprint-board:' : 'track-board:';
  return rec.venueId && rec.layoutId ? kind + rec.venueId + ':' + rec.layoutId : '';
}
function trackScore(s) { return s.type === 'drag' ? s.quarter : s.bestTime; }

// Whether the signed-in member owns this car (one of their photos is in it).
async function carBelongsTo(env, email, carId) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(carId || ''))) return null;
  var record = await getCarRecord(env, carId);
  if (!record) return null;
  var files = await getSubscriberFiles(env, email);
  var mine = (record.photos || []).some(function (f) { return files.indexOf(f) !== -1; });
  // Or a car the member added without a photo.
  if (!mine) mine = (await getMemberCars(env, email)).indexOf(carId) !== -1;
  return mine ? record : null;
}

async function isAdminViewerToken(env, token) {
  token = String(token || '');
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token) || !env.ADMIN_KEY) return false;
  var raw = await env.VOTES.get('admin-viewer:' + token);
  var record = null;
  try { record = raw ? JSON.parse(raw) : null; } catch (e) { record = null; }
  return !!(record && record.expires > Date.now() && record.k === (await adminKeyStamp(env)));
}

// A board shows each member once: their fastest place on it, whichever of their cars or sessions it came from. The board
// keeps every car's places (so a session can be taken off and the member's next fastest shows), and only this view is
// cut down. Entries from before the member key was kept are grouped by their owner's name.
function oneRowPerMember(entries) {
  var best = {}, order = [];
  (Array.isArray(entries) ? entries : []).forEach(function (e) {
    var who = e.member || 'name:' + (e.owner || e.carId || '');
    var t = e.time || e.quarter || Infinity;
    if (!best[who]) { best[who] = e; order.push(who); return; }
    var cur = best[who];
    if (t < (cur.time || cur.quarter || Infinity)) best[who] = e;
  });
  return order.map(function (k) { return best[k]; }).sort(function (a, b) { return (a.time || a.quarter || Infinity) - (b.time || b.quarter || Infinity); });
}

// Rebuilds this car's place on one board from its shared sessions.
async function refreshTrackBoard(env, boardKey, carId) {
  if (!boardKey) return;
  // Every shared session here that places ("Shared" covers both older "On my build" and "Leaderboard"), unless the
  // admin took it off: one row per session, so a car can have more than one place on the board. Each row also
  // counts the car's shared sessions here, for the track list.
  var shared = await getJsonKey(env, 'track-public:' + carId, []);
  var here = shared.filter(function (s) { return (s.privacy === 'board' || s.privacy === 'build') && !s.street && trackBoardKey(s) === boardKey && trackScore(s); });
  var shown = here.filter(function (s) { return !s.offBoard; });
  var board = await getJsonKey(env, boardKey, []);
  board = board.filter(function (e) { return e.carId !== carId; });
  if (shown.length) {
    var record = await getCarRecord(env, carId);
    var details = await getCarDetails(env, carId);
    var ownerEmail = record ? await carOwnerEmail(env, record) : null;
    for (var mi = 0; mi < shown.length; mi++) {
    var mine = shown[mi];
    var entry = {
      carId: carId, sessionId: mine.id, date: mine.date, conditions: mine.conditions || '', tyres: mine.tyres || '', sessions: here.length,
      car: (record && record.name) || 'MT3UK member build', make: (details && details.make) || '', vehicleType: (details && details.vehicleType) || '', model: (details && details.model) || (details && details.make ? '' : modelInName(record && record.name)), version: (details && details.version) || '', year: (details && details.year) || '',
      owner: ownerEmail ? (publicName(await getProfileRecord(env, ownerEmail)) || 'MT3UK member') : 'MT3UK member',
      member: ownerEmail ? await ownerKey(ownerEmail) : '',
      photo: record && record.photos && record.photos[0] ? record.photos[0] : '',
      drive: mine.drive || carDrive(details, await getVehicleDrives(env)),
      mods: trackBoardMods(record, details),
      bests: trackBests(here.filter(function (s) { return !s.offBoard; }))
    };
    if (mine.tyreMake) entry.tyreMake = mine.tyreMake;
    if (mine.tyreModel) entry.tyreModel = mine.tyreModel;
    if (mine.trackMode) entry.trackMode = true;
    // The owner's or the admin's kerb weight; the leaderboard falls back to the vehicle list's.
    if (details && details.weight) entry.weight = details.weight;
    if (mine.type === 'drag') { entry.quarter = mine.quarter; entry.quarterSpeed = mine.quarterSpeed; entry.s60 = mine.s60; }
    else entry.time = mine.bestTime;
    board.push(entry);
    }
  }
  board.sort(function (a, b) { return (a.time || a.quarter) - (b.time || b.quarter); });
  board = board.slice(0, TRACK_BOARD_MAX);
  await env.VOTES.put(boardKey, JSON.stringify(board));
  // The sessions on each board, for the list of tracks (one key): one for each row, which is one session that places.
  var counts = await getJsonKey(env, 'track-board-counts', {});
  var rows = oneRowPerMember(board);
  var total = rows.length;
  if (total) counts[boardKey] = total; else delete counts[boardKey];
  await env.VOTES.put('track-board-counts', JSON.stringify(counts));
  // The top five on each board, so the track list can show them (one key). Places past five are on the board itself.
  var leaders = await getJsonKey(env, 'track-board-leaders', {});
  if (rows.length) {
    leaders[boardKey] = rows.slice(0, 5).map(function (e) {
      var l = { car: e.car, owner: e.owner, model: e.model || '', date: e.date };
      if (e.make) l.make = e.make;
      // The session behind the place, so the track list's top three can open it.
      if (e.sessionId) l.sessionId = e.sessionId;
      if (e.time) l.time = e.time; else { l.quarter = e.quarter; l.quarterSpeed = e.quarterSpeed; }
      return l;
    });
  } else delete leaders[boardKey];
  await env.VOTES.put('track-board-leaders', JSON.stringify(leaders));
}

// The owner of a car record, from its first photo's owner.
async function carOwnerEmail(env, record) {
  var file = record && record.photos && record.photos[0];
  // A car added without a photo has its owner kept in KV.
  if (!file) return record && record.id ? (await env.VOTES.get(carOwnerKey(record.id))) || null : null;
  try {
    var obj = await env.GALLERY_BUCKET.get('gallery/' + file + '.json');
    var sidecar = obj ? await obj.json() : null;
    return sidecar ? await sidecarOwnerEmail(env, file, sidecar) : null;
  } catch (e) {
    return null;
  }
}

// The car's own figures for the Track Mode page: charge used, power, regen, the hottest brake and battery, tyre pressure and
// slip. Null when the session has none of them.
// Each lap's own figures (charge, temperatures, throttle, tyre pressure and its time), for the Track Mode analysis.
function trackModeLaps(laps) {
  var out = [];
  (Array.isArray(laps) ? laps : []).forEach(function (l) {
    var c = l && l.carData && typeof l.carData === 'object' ? l.carData : null;
    if (!c) return;
    var o = {};
    if (c.soc && isFinite(c.soc.start) && isFinite(c.soc.end)) o.used = Math.round((c.soc.start - c.soc.end) * 100) / 100;
    if (c.batteryTemp && isFinite(c.batteryTemp.max)) o.bt = c.batteryTemp.max;
    if (c.brakeTemp && isFinite(c.brakeTemp.max)) o.br = c.brakeTemp.max;
    if (c.throttle && isFinite(c.throttle.full)) o.th = c.throttle.full;
    if (c.tyrePressure && isFinite(c.tyrePressure.max)) o.tp = c.tyrePressure.max;
    if (isFinite(l.time)) o.t = l.time;
    if (Object.keys(o).length > 1) out.push(o);
  });
  return out.slice(0, 60);
}
function trackModeFigures(cd, laps) {
  if (!cd || typeof cd !== 'object') return null;
  var m = {};
  if (cd.soc && isFinite(cd.soc.start) && isFinite(cd.soc.end)) m.soc = [cd.soc.start, cd.soc.end];
  if (cd.power && isFinite(cd.power.max)) m.power = cd.power.max;
  if (cd.power && isFinite(cd.power.regen)) m.regen = cd.power.regen;
  if (cd.brakeTemp && isFinite(cd.brakeTemp.max)) m.brakeTemp = cd.brakeTemp.max;
  if (cd.batteryTemp && isFinite(cd.batteryTemp.max)) m.batteryTemp = cd.batteryTemp.max;
  if (cd.tyrePressure && isFinite(cd.tyrePressure.max)) m.tyrePressure = cd.tyrePressure.max;
  if (cd.tyrePressure && isFinite(cd.tyrePressure.start) && isFinite(cd.tyrePressure.end)) { m.tyreStart = cd.tyrePressure.start; m.tyreEnd = cd.tyrePressure.end; }
  if (cd.brakePressure && isFinite(cd.brakePressure.max)) m.brakePressure = cd.brakePressure.max;
  if (cd.inverterTemp && isFinite(cd.inverterTemp.max)) m.inverterTemp = cd.inverterTemp.max;
  if (cd.slip && isFinite(cd.slip.max)) m.slip = cd.slip.max;
  if (cd.throttle && isFinite(cd.throttle.full)) m.throttle = cd.throttle.full;
  var lapList = trackModeLaps(laps);
  if (lapList.length) m.laps = lapList;
  return Object.keys(m).length ? m : null;
}
// Every shared session with Track Mode figures, in one key (track-mode-runs, get() only), for the Track Mode page. Each car's
// part is replaced whenever its shared list changes, so a session made private or removed drops off.
var TRACK_MODE_RUNS_KEY = 'track-mode-runs', TRACK_MODE_RUNS_MAX = 1000;
async function refreshTrackModeRuns(env, carId, shared) {
  var all = await getJsonKey(env, TRACK_MODE_RUNS_KEY, []);
  var mine = (shared || []).filter(function (s) { return s.mode; });
  var car = '', owner = '';
  if (mine.length) {
    var record = await getCarRecord(env, carId);
    var ownerEmail = record ? await carOwnerEmail(env, record) : null;
    owner = ownerEmail ? (publicName(await getProfileRecord(env, ownerEmail)) || 'MT3UK member') : 'MT3UK member';
    car = (record && record.name) || 'MT3UK member build';
  }
  var kept = all.filter(function (r) { return r.carId !== carId; });
  mine.forEach(function (s) {
    kept.push({ id: s.id, carId: carId, car: car, owner: owner, date: s.date || '', time: s.time || '', venue: s.venue || '', layout: s.layout || '', type: s.type || '', bestTime: s.bestTime || null, conditions: s.conditions || '', tyres: s.tyres || '', pads: s.pads || '', drive: s.drive || '', logger: s.logger || '', mode: s.mode });
  });
  kept.sort(function (a, b) { return (b.date + b.time) < (a.date + a.time) ? -1 : 1; });
  await env.VOTES.put(TRACK_MODE_RUNS_KEY, JSON.stringify(kept.slice(0, TRACK_MODE_RUNS_MAX)));
}
async function handleTrackModeRuns(request, env) {
  var res = json({ runs: await getJsonKey(env, TRACK_MODE_RUNS_KEY, []) });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}

async function putTrackIndexes(env, email, rec, removed) {
  return putTrackIndexesFor(env, await ownerKey(email), rec, removed);
}
async function putTrackIndexesFor(env, owner, rec, removed) {
  var oKey = 'track-index:' + owner;
  var index = (await getJsonKey(env, oKey, [])).filter(function (s) { return s.id !== rec.id; });
  if (!removed) index.unshift(trackSummary(rec));
  index.sort(function (a, b) { return (b.date + b.time) < (a.date + a.time) ? -1 : 1; });
  await env.VOTES.put(oKey, JSON.stringify(index));
  var pKey = 'track-public:' + rec.carId;
  var shared = await getJsonKey(env, pKey, []);
  var had = shared.some(function (s) { return s.id === rec.id; });
  shared = shared.filter(function (s) { return s.id !== rec.id; });
  var share = !removed && rec.privacy !== 'private' && !rec.street;
  if (share) shared.unshift(trackSummary(rec));
  if (share || had) {
    shared.sort(function (a, b) { return (b.date + b.time) < (a.date + a.time) ? -1 : 1; });
    await env.VOTES.put(pKey, JSON.stringify(shared));
  }
  await refreshTrackModeRuns(env, rec.carId, shared);
  await refreshTrackBoard(env, trackBoardKey(rec), rec.carId);
}

// ---- Track sessions: early preview access ----------------------------------
// The tool is an early preview. A member can use it when they are on the
// approved list, when the admin has opened it to everyone, or when they
// already had track sessions before the preview began. Everything is one KV
// key (track-access), read with get(). Shared sessions, leaderboards and the
// track list stay public.
var TRACK_ACCESS_KEY = 'track-access';
async function getTrackAccess(env) {
  var a = await getJsonKey(env, TRACK_ACCESS_KEY, {});
  return { open: !!a.open, imported: typeof a.imported === 'string' ? a.imported : '', allowed: Array.isArray(a.allowed) ? a.allowed : [], pending: Array.isArray(a.pending) ? a.pending : [] };
}
function putTrackAccess(env, a) { return env.VOTES.put(TRACK_ACCESS_KEY, JSON.stringify(a)); }
function accessEmail(e) { return String(e || '').trim().toLowerCase().slice(0, 200); }
async function trackAccessStatus(env, email) {
  var a = await getTrackAccess(env);
  var e = accessEmail(email);
  if (a.open || a.allowed.some(function (x) { return x.email === e; })) return 'approved';
  // Members who already had sessions keep using it, until the admin has put
  // them on the approved list (after that the list decides, so Revoke works).
  if (!a.imported) {
    var had = await getJsonKey(env, 'track-index:' + (await ownerKey(email)), []);
    if (had && had.length) return 'approved';
  }
  return a.pending.some(function (x) { return x.email === e; }) ? 'pending' : 'none';
}
// Null when the member may use the tool (or isn't signed in, which the
// handler itself answers); otherwise the refusal.
async function trackAccessGate(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return null;
  if ((await trackAccessStatus(env, email)) === 'approved') return null;
  return json({ success: false, needsAccess: true, message: 'Track Sessions is an early preview. Request access to use it.' }, 403);
}
async function handleTrackAccess(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  return json({ success: true, access: await trackAccessStatus(env, email) });
}
async function handleTrackAccessRequest(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body = {};
  try { body = await request.json(); } catch (e) { body = {}; }
  var status = await addTrackAccessRequest(env, email, trackText(body.use, 40), trackText(body.note, 300), false);
  return json({ success: true, access: status });
}
// Puts a member on the early access waiting list and tells the admin (a bell item on the Early access panel and an
// email through sendAdminEmail). Used by the Sessions request form and, with signedUp, by joining on Laps, which asks
// for access for them. Says where they now stand: 'approved', or 'pending'.
async function addTrackAccessRequest(env, email, use, note, signedUp) {
  var status = await trackAccessStatus(env, email);
  if (status === 'approved' || status === 'pending') return status;
  var a = await getTrackAccess(env);
  var profile = await getProfileRecord(env, email);
  var name = (publicName(profile) || '').slice(0, 60);
  a.pending.unshift({ email: accessEmail(email), name: name, use: use || '', note: note || '', at: new Date().toISOString(), signedUp: !!signedUp });
  a.pending = a.pending.slice(0, 300);
  await putTrackAccess(env, a);
  // A note to the admin (best effort: the request is kept either way).
  try {
    var subject = signedUp ? 'New Laps sign-up waiting for early access' : 'Track Sessions early access request';
    var text = subscriberLabel(name, email) + (signedUp ? ' has just joined Laps, and has been put on the early access list.\n\n' : ' has asked for early access to Track Sessions.\n\n') +
      (use ? 'Using: ' + use + '\n' : '') + (note ? 'Their note:\n' + note + '\n\n' : '\n') +
      'Approve or decline: ' + MY_BUILDS_SITE_URL + '/track-admin.html#grp-access';
    await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text), subject, '/track-admin.html#access-wrap');
  } catch (e) { /* the request is saved */ }
  return 'pending';
}
async function handleTrackAccessAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var a = await getTrackAccess(env);
  if (request.method === 'GET') return json({ success: true, open: a.open, imported: a.imported, allowed: a.allowed, pending: a.pending });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var action = String(body.action || ''), e = accessEmail(body.email);
  if (action === 'open') {
    a.open = !!body.open;
  } else if (action === 'import') {
    // Once only: running it again would put back anyone who had been revoked.
    if (a.imported) return json({ success: false, message: 'The current testers were already added on ' + a.imported.slice(0, 10) + '.' }, 409);
    // Admin only, rarely used, so list() is fine: put everyone who already has
    // track sessions on the approved list, so they can be revoked like anyone else.
    var hashes = {}, idx = await env.VOTES.list({ prefix: 'track-index:', limit: 1000 }), found = [];
    for (var i = 0; i < idx.keys.length && i < 500; i++) {
      var h = idx.keys[i].name.slice('track-index:'.length), arr = await getJsonKey(env, idx.keys[i].name, []);
      if (arr && arr.length) hashes[h] = arr.length;
    }
    var cursor, pages = 0;
    do {
      var page = await env.VOTES.list({ prefix: 'subscriber:', limit: 1000, cursor: cursor });
      for (var k = 0; k < page.keys.length; k++) {
        var em = accessEmail(page.keys[k].name.slice('subscriber:'.length));
        if (hashes[await ownerKey(em)] && !found.some(function (f) { return f.email === em; })) found.push({ email: em, sessions: hashes[await ownerKey(em)] });
      }
      cursor = page.list_complete ? undefined : page.cursor; pages++;
    } while (cursor && pages < 20);
    var added = [];
    for (var m = 0; m < found.length; m++) {
      if (a.allowed.some(function (x) { return x.email === found[m].email; })) continue;
      var nm = '';
      try { nm = (publicName(await getProfileRecord(env, found[m].email)) || '').slice(0, 60); } catch (er) { nm = ''; }
      a.allowed.push({ email: found[m].email, name: nm, at: new Date().toISOString(), existing: true });
      a.pending = a.pending.filter(function (x) { return x.email !== found[m].email; });
      added.push({ email: found[m].email, name: nm });
    }
    a.imported = new Date().toISOString();
    await putTrackAccess(env, a);
    return json({ success: true, open: a.open, imported: a.imported, allowed: a.allowed, pending: a.pending, added: added, found: found.length });
  } else {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return json({ success: false, message: 'That does not look like an email address.' }, 400);
    var wasPending = a.pending.filter(function (x) { return x.email === e; })[0];
    a.pending = a.pending.filter(function (x) { return x.email !== e; });
    if (action === 'approve' || action === 'add') {
      if (!a.allowed.some(function (x) { return x.email === e; })) a.allowed.push({ email: e, name: (wasPending && wasPending.name) || '', at: new Date().toISOString() });
      if (action === 'approve' && body.notify !== false) {
        try {
          var text = 'Hello,\n\nYou now have early access to Track Sessions on MT3UK. Sign in and open Track Sessions to add your first session: ' + LAPS_SITE_URL + '/track.html\n\nIt is an early preview, so please tell us what works and what does not.';
          await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, e, rawEmail('Laps by MT3UK <' + MY_BUILDS_FROM_EMAIL + '>', e, 'You have early access to Track Sessions', text)));
        } catch (err) { /* approved either way */ }
      }
    } else if (action === 'revoke') {
      a.allowed = a.allowed.filter(function (x) { return x.email !== e; });
    } else if (action !== 'deny') {
      return json({ success: false, message: 'Unknown action' }, 400);
    }
  }
  await putTrackAccess(env, a);
  return json({ success: true, open: a.open, imported: a.imported, allowed: a.allowed, pending: a.pending });
}

// ---- Laps offline mode: who is offered it ----------------------------------
// Offline mode is being tried out, so the header icon, the one-time offer, the footer link and the Profile switch only
// show for members the admin has approved, until Open to all members is switched on (Access group of track-admin.html,
// js/laps-offline-admin.js). One KV key (laps-offline-access), read with get(): the page asks once per load.
var LAPS_OFFLINE_KEY = 'laps-offline-access';
async function getLapsOfflineAccess(env) {
  var a = await getJsonKey(env, LAPS_OFFLINE_KEY, {});
  return { open: !!a.open, allowed: Array.isArray(a.allowed) ? a.allowed : [] };
}
async function handleLapsOfflineAccess(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var a = await getLapsOfflineAccess(env), e = accessEmail(email);
  return json({ success: true, access: a.open || a.allowed.some(function (x) { return x.email === e; }), open: a.open });
}
// Everyone who can sign in to Laps, for the Offline mode panel's lookup: the MT3UK members (subscriber:) and the Laps-only
// accounts (laps-account:), with whether each is offered Offline mode now. Names come from the Laps sign-ups list and the
// approved lists where known. Admin only and asked for on demand, so list() is fine.
async function lapsOfflineMembers(env, a) {
  var names = {}, out = {}, i;
  (await getJsonKey(env, LAPS_SIGNUPS_KEY, [])).forEach(function (x) { if (x && x.email && x.name) names[x.email] = x.name; });
  var ta = await getTrackAccess(env);
  ta.allowed.concat(ta.pending).forEach(function (x) { if (x && x.email && x.name && !names[x.email]) names[x.email] = x.name; });
  a.allowed.forEach(function (x) { if (x && x.email && x.name && !names[x.email]) names[x.email] = x.name; });
  async function scan(prefix, kind) {
    var cursor, pages = 0;
    do {
      var page = await env.VOTES.list({ prefix: prefix, limit: 1000, cursor: cursor });
      for (i = 0; i < page.keys.length; i++) {
        var em = accessEmail(page.keys[i].name.slice(prefix.length));
        if (em && !out[em]) out[em] = { email: em, name: names[em] || '', account: kind };
      }
      cursor = page.list_complete ? undefined : page.cursor; pages++;
    } while (cursor && pages < 20);
  }
  await scan('subscriber:', 'mt3uk');
  await scan('laps-account:', 'laps');
  // The nickname comes from each member's profile (admin route, so one read per member is fine).
  var list = await Promise.all(Object.keys(out).map(async function (k) {
    var m = out[k];
    m.access = a.open || a.allowed.some(function (x) { return x.email === m.email; });
    m.nickname = (await getProfileRecord(env, m.email)).nickname || '';
    return m;
  }));
  list.sort(function (x, y) { return (x.name || x.email).toLowerCase() < (y.name || y.email).toLowerCase() ? -1 : 1; });
  return list.slice(0, 3000);
}
// RaceBox test in the Laps app: who sees the panel on the Laps front page. Like Offline mode: an approved list of
// members (by email) and Open to all members. One KV key (laps-racebox), read with getJsonKey. Managed on the RaceBox
// test panel of track-admin.html (js/racebox-admin.js, /laps/racebox/admin).
var LAPS_RACEBOX_KEY = 'laps-racebox';
// Navigate: a driving route from OpenRouteService, for approved members only. The key is a worker secret (ORS_API_KEY),
// never sent to the page. The reply is trimmed to what the page draws: the line, the distance and time, and the steps.
// Navigate's 0 to 60 mph runs, kept on the member's profile (profile.launchRuns, newest first, up to 20) so they follow the
// member to any device. Only members approved for Navigate.
var LAUNCH_RUNS_MAX = 20;
async function handleNavigateRuns(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var a = await getLapsRaceboxAccess(env), e = accessEmail(email);
  if (!(a.open || a.allowed.some(function (x) { return x.email === e; }))) return json({ success: false, message: 'Navigate is not open to this account yet' }, 403);
  var profile = await getProfileRecord(env, email);
  var runs = Array.isArray(profile.launchRuns) ? profile.launchRuns : [];
  if (request.method === 'GET') return json({ success: true, runs: runs });
  var body;
  try { body = await request.json(); } catch (er) { return json({ success: false, message: 'Invalid request body' }, 400); }
  // Clear the member's saved runs (the Clear button on the times card).
  if (body && body.clear === true) {
    profile.launchRuns = [];
    await putProfileRecord(env, email, profile);
    return json({ success: true, runs: [] });
  }
  var t = Number(body && body.t);
  if (!isFinite(t) || t < 2 || t > 60) return json({ success: false, message: 'That is not a 0 to 60 mph time' }, 400);
  // The 0 to 30 mph split is optional: it must be under the 0 to 60 time.
  var t30 = body.t30 === null || body.t30 === undefined ? null : Number(body.t30);
  if (t30 !== null && (!isFinite(t30) || t30 < 0.3 || t30 >= t)) t30 = null;
  runs.unshift({ t: Math.round(t * 100) / 100, t30: t30 === null ? null : Math.round(t30 * 100) / 100, at: new Date().toISOString() });
  profile.launchRuns = runs.slice(0, LAUNCH_RUNS_MAX);
  await putProfileRecord(env, email, profile);
  return json({ success: true, runs: profile.launchRuns });
}
async function handleNavigateRoute(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var a = await getLapsRaceboxAccess(env), e = accessEmail(email);
  if (!(a.open || a.allowed.some(function (x) { return x.email === e; }))) return json({ success: false, message: 'Navigate is not open to this account yet' }, 403);
  if (!env.ORS_API_KEY) return json({ success: false, message: 'Routing is not set up yet' }, 503);
  var body;
  try { body = await request.json(); } catch (er) { return json({ success: false, message: 'Invalid request body' }, 400); }
  function point(p) {
    return Array.isArray(p) && p.length === 2 && isFinite(p[0]) && isFinite(p[1]) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180 ? p : null;
  }
  var from = point(body.from), to = point(body.to);
  if (!from || !to) return json({ success: false, message: 'Give a start and a destination' }, 400);
  // Stops in between (up to five), in the order they are to be visited.
  var via = Array.isArray(body.via) ? body.via.slice(0, 5).map(point) : [];
  if (via.some(function (p) { return !p; })) return json({ success: false, message: 'One of the stops is not a place' }, 400);
  var points = [from].concat(via, [to]);
  var r;
  try {
    r = await fetch('https://api.openrouteservice.org/v2/directions/driving-car/geojson', {
      method: 'POST',
      headers: { 'Authorization': env.ORS_API_KEY, 'Content-Type': 'application/json', 'Accept': 'application/geo+json, application/json' },
      body: JSON.stringify({ coordinates: points.map(function (p) { return [p[1], p[0]]; }), instructions: true, units: 'm' })
    });
  } catch (er) { return json({ success: false, message: 'The route could not be worked out. Try again.' }, 502); }
  if (!r.ok) return json({ success: false, message: 'The route could not be worked out. Try again.' }, 502);
  var d = await r.json().catch(function () { return null; });
  var f = d && d.features && d.features[0];
  if (!f || !f.geometry || !f.geometry.coordinates) return json({ success: false, message: 'No driving route was found there.' }, 404);
  // One leg per pair of points: the distance and time are the whole trip, and the turns run through every leg.
  var segs = (f.properties && f.properties.segments) || [];
  var dist = 0, dur = 0, steps = [], stopAfter = [];
  segs.forEach(function (seg, k) {
    dist += seg.distance || 0;
    dur += seg.duration || 0;
    (seg.steps || []).forEach(function (s) { steps.push({ text: String(s.instruction || ''), distanceM: Math.round(s.distance || 0) }); });
    // Where each stop on the way falls in the steps: after this leg's steps, the next leg starts.
    if (k < segs.length - 1) stopAfter.push(steps.length);
  });
  return json({
    success: true,
    distanceM: Math.round(dist),
    durationS: Math.round(dur),
    line: f.geometry.coordinates.map(function (c) { return [c[1], c[0]]; }),
    steps: steps,
    stopAfter: stopAfter
  });
}
// Addresses Navigate finds alongside the map's own data, for houses the map does not have yet. One KV key, kept by
// the admin on track-admin.html (Navigate addresses).
var NAV_PLACES_KEY = 'navigate-places';
async function getNavigatePlaces(env) {
  var a = await getJsonKey(env, NAV_PLACES_KEY, []);
  return Array.isArray(a) ? a : [];
}
async function handleNavigatePlaces(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var a = await getLapsRaceboxAccess(env), e = accessEmail(email);
  if (!(a.open || a.allowed.some(function (x) { return x.email === e; }))) return json({ success: false, message: 'Navigate is not open to this account yet' }, 403);
  return json({ success: true, places: await getNavigatePlaces(env) });
}
async function handleNavigatePlacesAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var list = await getNavigatePlaces(env);
  if (request.method === 'POST') {
    var body;
    try { body = await request.json(); } catch (er) { return json({ success: false, message: 'Invalid request body' }, 400); }
    if (body.action === 'remove') {
      var id = String(body.id || '');
      list = list.filter(function (p) { return p.id !== id; });
    } else if (body.action === 'add' || body.action === 'update') {
      var pl = body.place || {}, name = String(pl.name || '').trim().slice(0, 120), lat = +pl.lat, lng = +pl.lng;
      if (!name || !isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return json({ success: false, message: 'Give a name and a position (latitude and longitude)' }, 400);
      // The house box is for a house number, such as 17, and the postcode for a postcode: anything longer is refused,
      // not cut short, so a name typed into the wrong box is not saved half-written.
      var houseIn = String(pl.house || '').trim(), postIn = String(pl.postcode || '').trim().toUpperCase();
      if (houseIn.length > 10) return json({ success: false, message: 'The House box is for a house number, such as 17. Put the street or place name in the Street or place name box.' }, 400);
      if (postIn.length > 10) return json({ success: false, message: 'That does not look like a postcode. Check the Postcode box.' }, 400);
      var fields = {
        name: name,
        house: houseIn,
        street: String(pl.street || '').trim().slice(0, 80),
        town: String(pl.town || '').trim().slice(0, 60),
        postcode: postIn,
        lat: lat,
        lng: lng
      };
      if (body.action === 'add') {
        list.unshift(Object.assign({ id: 'p' + Date.now().toString(36) }, fields));
        list = list.slice(0, 500);
      } else {
        var uid = String(body.id || ''), at = -1;
        list.forEach(function (x, j) { if (x.id === uid) at = j; });
        if (at < 0) return json({ success: false, message: 'That address is no longer on the list' }, 404);
        list[at] = Object.assign({ id: uid }, fields);
      }
    } else {
      return json({ success: false, message: 'Unknown action' }, 400);
    }
    await env.VOTES.put(NAV_PLACES_KEY, JSON.stringify(list));
  }
  return json({ success: true, places: list });
}
// Address search for Navigate, through Geoapify (the free plan; its key is the GEOAPIFY_KEY secret). A search is kept for a
// day, so a repeated search does not use the daily credits again. Only members who can use Navigate may search.
async function handleNavigateSearch(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var a = await getLapsRaceboxAccess(env), e = accessEmail(email);
  if (!(a.open || a.allowed.some(function (x) { return x.email === e; }))) return json({ success: false, message: 'Navigate is not open to this account yet' }, 403);
  if (!env.GEOAPIFY_KEY) return json({ success: false, message: 'Address search is not set up yet' }, 503);
  var u = new URL(request.url);
  var q = String(u.searchParams.get('q') || '').trim().slice(0, 120);
  if (q.length < 3) return json({ success: true, places: [] });
  var lat = parseFloat(u.searchParams.get('lat')), lng = parseFloat(u.searchParams.get('lng'));
  var near = isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  // The same address is the same search, whatever the capitals, punctuation or spacing. Results are kept in the
  // Cloudflare cache (not KV, whose free writes are limited) for 30 days, and near the phone to about 10 km.
  var norm = q.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  var cacheUrl = 'https://navigate-cache.mt3uk.internal/geo/' + encodeURIComponent(norm + (near ? '|' + lat.toFixed(1) + ',' + lng.toFixed(1) : ''));
  var store = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  if (store) {
    try {
      var hit = await store.match(cacheUrl);
      if (hit) return json({ success: true, places: await hit.json() });
    } catch (er) { /* no cache here: ask Geoapify */ }
  }
  var url = 'https://api.geoapify.com/v1/geocode/autocomplete?text=' + encodeURIComponent(q) + '&filter=countrycode:gb&limit=8&lang=en&apiKey=' + encodeURIComponent(env.GEOAPIFY_KEY);
  if (near) url += '&bias=proximity:' + lng + ',' + lat;
  var r;
  try { r = await fetch(url, { headers: { 'Accept': 'application/json' } }); } catch (er) { return json({ success: false, message: 'The address search did not answer.' }, 502); }
  if (!r.ok) return json({ success: false, message: 'The address search did not answer.' }, 502);
  var d = await r.json().catch(function () { return null; });
  var places = ((d && d.features) || []).map(function (f) {
    var p = f.properties || {}, c = f.geometry && f.geometry.coordinates;
    if (!c || !p.formatted) return null;
    return { name: String(p.formatted), at: [+c[1], +c[0]], house: p.housenumber ? String(p.housenumber) : '', street: String(p.street || ''), town: String(p.city || p.county || ''), postcode: String(p.postcode || '') };
  }).filter(Boolean);
  if (store) {
    try {
      await store.put(cacheUrl, new Response(JSON.stringify(places), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=2592000' } }));
    } catch (er) { /* the next search asks Geoapify again */ }
  }
  return json({ success: true, places: places });
}
async function getLapsRaceboxAccess(env) {
  var a = await getJsonKey(env, LAPS_RACEBOX_KEY, {});
  return { open: !!a.open, allowed: Array.isArray(a.allowed) ? a.allowed : [] };
}
async function handleLapsRaceboxAccess(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var a = await getLapsRaceboxAccess(env), e = accessEmail(email);
  // racebox: the member has said they have a RaceBox (Profile), so Navigate shows its toggle.
  var rbOwner = await getProfileRecord(env, email);
  return json({ success: true, access: a.open || a.allowed.some(function (x) { return x.email === e; }), open: a.open, racebox: !!rbOwner.racebox });
}
async function handleLapsRaceboxAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var a = await getLapsRaceboxAccess(env);
  if (request.method === 'GET') {
    var reply = { success: true, open: a.open, allowed: a.allowed };
    if (new URL(request.url).searchParams.get('members')) reply.members = await lapsOfflineMembers(env, a);
    return json(reply);
  }
  var body;
  try { body = await request.json(); } catch (er) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var action = String(body.action || ''), e = accessEmail(body.email);
  if (action === 'open') {
    a.open = !!body.open;
  } else if (action === 'add' || action === 'revoke') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return json({ success: false, message: 'That does not look like an email address.' }, 400);
    if (action === 'add') {
      if (!a.allowed.some(function (x) { return x.email === e; })) {
        var nm = '';
        try { nm = (publicName(await getProfileRecord(env, e)) || '').slice(0, 60); } catch (er) { nm = ''; }
        a.allowed.push({ email: e, name: nm, at: new Date().toISOString() });
        a.allowed = a.allowed.slice(-500);
      }
    } else a.allowed = a.allowed.filter(function (x) { return x.email !== e; });
  } else return json({ success: false, message: 'Unknown action' }, 400);
  await env.VOTES.put(LAPS_RACEBOX_KEY, JSON.stringify(a));
  return json({ success: true, open: a.open, allowed: a.allowed });
}

async function handleLapsOfflineAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var a = await getLapsOfflineAccess(env);
  if (request.method === 'GET') {
    var reply = { success: true, open: a.open, allowed: a.allowed };
    if (new URL(request.url).searchParams.get('members')) reply.members = await lapsOfflineMembers(env, a);
    return json(reply);
  }
  var body;
  try { body = await request.json(); } catch (er) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var action = String(body.action || ''), e = accessEmail(body.email);
  if (action === 'open') {
    a.open = !!body.open;
  } else if (action === 'add' || action === 'revoke') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return json({ success: false, message: 'That does not look like an email address.' }, 400);
    if (action === 'add') {
      if (!a.allowed.some(function (x) { return x.email === e; })) {
        var nm = '';
        try { nm = (publicName(await getProfileRecord(env, e)) || '').slice(0, 60); } catch (er) { nm = ''; }
        a.allowed.push({ email: e, name: nm, at: new Date().toISOString() });
        a.allowed = a.allowed.slice(-500);
      }
    } else a.allowed = a.allowed.filter(function (x) { return x.email !== e; });
  } else return json({ success: false, message: 'Unknown action' }, 400);
  await env.VOTES.put(LAPS_OFFLINE_KEY, JSON.stringify(a));
  return json({ success: true, open: a.open, allowed: a.allowed });
}

// ---- Sessions tree: who sees the admin's kind-by-kind Sessions list ---------------------------
// A separate invite list from Offline mode, so the two can be changed on their own. One KV key (sessions-tree-access),
// read with get(). Approved members (and everyone once Open to all members is on) see the tree that splits each place
// by kind. Managed on the Sessions tree panel of track-admin.html (js/sessions-tree-admin.js, /sessions-tree/admin).
var SESSIONS_TREE_KEY = 'sessions-tree-access';
async function getSessionsTreeAccess(env) {
  var a = await getJsonKey(env, SESSIONS_TREE_KEY, {});
  return { open: !!a.open, allowed: Array.isArray(a.allowed) ? a.allowed : [] };
}
async function handleSessionsTreeAccess(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var a = await getSessionsTreeAccess(env), e = accessEmail(email);
  return json({ success: true, access: a.open || a.allowed.some(function (x) { return x.email === e; }), open: a.open });
}
async function handleSessionsTreeAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var a = await getSessionsTreeAccess(env);
  if (request.method === 'GET') {
    var reply = { success: true, open: a.open, allowed: a.allowed };
    if (new URL(request.url).searchParams.get('members')) reply.members = await lapsOfflineMembers(env, a);
    return json(reply);
  }
  var body;
  try { body = await request.json(); } catch (er) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var action = String(body.action || ''), e = accessEmail(body.email);
  if (action === 'open') {
    a.open = !!body.open;
  } else if (action === 'add' || action === 'revoke') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return json({ success: false, message: 'That does not look like an email address.' }, 400);
    if (action === 'add') {
      if (!a.allowed.some(function (x) { return x.email === e; })) {
        var nm = '';
        try { nm = (publicName(await getProfileRecord(env, e)) || '').slice(0, 60); } catch (er) { nm = ''; }
        a.allowed.push({ email: e, name: nm, at: new Date().toISOString() });
        a.allowed = a.allowed.slice(-500);
      }
    } else a.allowed = a.allowed.filter(function (x) { return x.email !== e; });
  } else return json({ success: false, message: 'Unknown action' }, 400);
  await env.VOTES.put(SESSIONS_TREE_KEY, JSON.stringify(a));
  return json({ success: true, open: a.open, allowed: a.allowed });
}

// Sprints and hill climbs are gated while they are being tested: one KV key (track-kinds) with the switch (off,
// testers only, or everyone) and the testers. Off hides them from everyone; a tester can save, view and see them.
// Managed on the Sprints and hill climbs panel of track-admin.html (js/kinds-admin.js, /track/kinds/admin).
var TRACK_KINDS_KEY = 'track-kinds';
var TRACK_KIND_MODES = ['off', 'testers', 'all'];
async function getTrackKinds(env) {
  var t = await getJsonKey(env, TRACK_KINDS_KEY, {});
  return {
    mode: TRACK_KIND_MODES.indexOf(t.mode) !== -1 ? t.mode : 'off',
    testers: Array.isArray(t.testers) ? t.testers.filter(function (x) { return x && x.email; }) : []
  };
}
// Whether this viewer may use sprints and hill climbs (saving, viewing and seeing them).
async function sprintsOpenFor(env, email) {
  if (!email) return false;
  var t = await getTrackKinds(env), e = accessEmail(email);
  return t.mode === 'all' || (t.mode === 'testers' && t.testers.some(function (x) { return x.email === e; }));
}
async function sprintsOpenForRequest(request, env) {
  var email = request.headers.get('X-Session-Token') ? await resolveSession(request, env) : '';
  return sprintsOpenFor(env, email || '');
}
function isSprintRec(rec) { return !!rec && rec.type === 'sprint'; }
async function handleTrackKindsAccess(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  return json({ success: true, open: await sprintsOpenFor(env, email) });
}
async function handleTrackKindsAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var t = await getTrackKinds(env);
  if (request.method === 'GET') {
    var reply = { success: true, mode: t.mode, testers: t.testers };
    if (new URL(request.url).searchParams.get('members')) reply.members = await lapsOfflineMembers(env, { open: false, allowed: t.testers });
    return json(reply);
  }
  var body;
  try { body = await request.json(); } catch (er) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var action = String(body.action || '');
  if (action === 'mode') {
    if (TRACK_KIND_MODES.indexOf(body.mode) === -1) return json({ success: false, message: 'Unknown mode' }, 400);
    t.mode = body.mode;
  } else if (action === 'add' || action === 'revoke') {
    var e = accessEmail(body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return json({ success: false, message: 'That does not look like an email address.' }, 400);
    if (action === 'add') {
      if (!t.testers.some(function (x) { return x.email === e; })) {
        var nm = '';
        try { nm = (publicName(await getProfileRecord(env, e)) || '').slice(0, 60); } catch (er) { nm = ''; }
        t.testers.push({ email: e, name: nm, at: new Date().toISOString() });
        t.testers = t.testers.slice(-200);
      }
    } else t.testers = t.testers.filter(function (x) { return x.email !== e; });
  } else return json({ success: false, message: 'Unknown action' }, 400);
  await env.VOTES.put(TRACK_KINDS_KEY, JSON.stringify(t));
  return json({ success: true, mode: t.mode, testers: t.testers });
}

// Track sessions tiers. One KV key (track-tiers): the switch (off, testers only, or everyone), the testers (members
// who see the free tier while it is on for testers only), the members with Full access (not held to the limit), and
// the allowance: a new free member starts with `start` sessions, gets `monthly` more on the 1st of each month, and can
// hold at most `cap`. Deleted sessions still count; an admin delete gives one back. Managed on the Full access and
// free limit panel of track-admin.html (js/tiers-admin.js, /track/tiers/admin). Nothing shows to members or enforces
// anything while the switch is off.
var TRACK_TIERS_KEY = 'track-tiers';
var TRACK_TIER_MODES = ['off', 'testers', 'all'];
// Laps Pro subscriptions (Subscribe and Unlock send members to PayPal): off, for the testers list only, or for everyone.
var SUBSCRIPTION_MODES = ['off', 'testers', 'all'];
var TRACK_ALLOWANCE = { start: 3, monthly: 3, cap: 6 };
function cleanTierList(x) { return Array.isArray(x) ? x.filter(function (y) { return y && y.email; }) : []; }
function tierNumber(v, d) { var n = parseInt(v, 10); return n >= 0 && n <= 1000 ? n : d; }
async function getTrackTiers(env) {
  var t = await getJsonKey(env, TRACK_TIERS_KEY, {});
  var al = t.allowance || {};
  return {
    mode: TRACK_TIER_MODES.indexOf(t.mode) !== -1 ? t.mode : 'off',
    allowance: { start: tierNumber(al.start, TRACK_ALLOWANCE.start), monthly: tierNumber(al.monthly, TRACK_ALLOWANCE.monthly), cap: tierNumber(al.cap, TRACK_ALLOWANCE.cap) },
    testers: cleanTierList(t.testers),
    full: cleanTierList(t.full),
    paid: cleanTierList(t.paid),
    trialOpen: t.trialOpen === true,
    subscriptions: SUBSCRIPTION_MODES.indexOf(t.subscriptions) !== -1 ? t.subscriptions : 'off',
    proTrial: { on: !!(t.proTrial && t.proTrial.on === true), until: cleanProTrialDate(t.proTrial && t.proTrial.until) },
    trialDays: (parseInt(t.trialDays, 10) >= 1 && parseInt(t.trialDays, 10) <= 60) ? parseInt(t.trialDays, 10) : LAPS_PRO_TRIAL_DAYS,
    price: String(t.price || '').slice(0, 40)
  };
}
// What one member sees. Paid members and Full access members are not held to the free tier (no limit, nothing locked);
// everyone else is on the free tier, which applies while the switch is on for them. `full` is true for either, so every
// check that asks "is this member unlimited" reads the same flag; `paid` says which one they are, for the label.
async function trackTierFor(env, email) {
  var t = await getTrackTiers(env), e = accessEmail(email);
  var tester = t.testers.some(function (x) { return x.email === e; });
  var subscribed = (await lapsProSubscriptionStatus(env, e)) === 'ACTIVE';
  var paid = subscribed || t.paid.some(function (x) { return x.email === e; });
  var fullAccess = t.full.some(function (x) { return x.email === e; });
  var unlimited = paid || fullAccess;
  var onFree = !unlimited && (t.mode === 'all' || (t.mode === 'testers' && tester));
  // A free member on a Laps Pro trial is unlimited for the seven days, then back on the free tier.
  var trial = onFree ? await lapsProTrialState(env, e) : { state: 'none', choice: '' };
  var inTrial = trial.state === 'active';
  return { mode: t.mode, applies: onFree && !inTrial, tester: tester, full: unlimited || inTrial, paid: paid, subscribed: subscribed, allowance: t.allowance, trial: trial, proFeatures: proTrialActive(t) };
}
// The Laps Pro trial: one record per member (laps-pro-trial:<email>, read with get()). A free member can start it once,
// for seven days. When it ends they are back on the free tier, and are asked to subscribe or to stay on the free tier.
var LAPS_PRO_TRIAL_DAYS = 7;
function lapsProTrialKey(email) { return 'laps-pro-trial:' + accessEmail(email); }
async function lapsProTrialState(env, email) {
  var r = await getJsonKey(env, lapsProTrialKey(email), null);
  if (!r || !r.start || !r.end) return { state: 'none', choice: '' };
  var ended = new Date(r.end).getTime() <= Date.now();
  return { state: ended ? 'ended' : 'active', endsAt: r.end, choice: r.choice === 'free' ? 'free' : '' };
}
// Admin: every trial, newest first, with how many are running, have ended, and chose the free tier. Admin route only, so
// the list() over the trial keys is fine here (the member routes read one key with get()).
async function lapsProTrialList(env) {
  var rows = [], cursor;
  do {
    var page = await env.VOTES.list({ prefix: 'laps-pro-trial:', cursor: cursor });
    for (var i = 0; i < page.keys.length && rows.length < 1000; i++) {
      var r = await getJsonKey(env, page.keys[i].name, null);
      if (!r || !r.start || !r.end) continue;
      var ended = new Date(r.end).getTime() <= Date.now();
      rows.push({ email: page.keys[i].name.slice('laps-pro-trial:'.length), start: r.start, end: r.end, ended: ended, choice: r.choice === 'free' ? 'free' : '' });
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor && rows.length < 1000);
  rows.sort(function (a, b) { return a.start < b.start ? 1 : a.start > b.start ? -1 : 0; });
  var summary = {
    running: rows.filter(function (x) { return !x.ended; }).length,
    ended: rows.filter(function (x) { return x.ended; }).length,
    stayedFree: rows.filter(function (x) { return x.ended && x.choice === 'free'; }).length
  };
  summary.awaiting = summary.ended - summary.stayedFree;
  return { summary: summary, rows: rows };
}
// Laps Pro subscriptions through PayPal. The sandbox is the default: PAYPAL_API is the PayPal address to use (set it to
// https://api-m.paypal.com for live). Worker secrets: PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_PLAN_ID (the monthly
// plan) and PAYPAL_WEBHOOK_ID (the webhook PayPal posts to /laps/pro/webhook). One KV record per member (laps-pro-sub:<email>):
// the subscription ID and its status (APPROVAL_PENDING, ACTIVE, SUSPENDED, CANCELLED or EXPIRED).
var PAYPAL_DEFAULT_API = 'https://api-m.sandbox.paypal.com';
var PAYPAL_STATUS_EVENTS = { 'BILLING.SUBSCRIPTION.ACTIVATED': 'ACTIVE', 'BILLING.SUBSCRIPTION.SUSPENDED': 'SUSPENDED', 'BILLING.SUBSCRIPTION.CANCELLED': 'CANCELLED', 'BILLING.SUBSCRIPTION.EXPIRED': 'EXPIRED' };
// The PayPal settings. The client ID, plan ID and webhook ID can be set on the Laps Pro panel of track-admin.html (KV,
// paypal-settings) and fall back to the worker's own settings of the same name. The client secret is only ever a worker secret.
var PAYPAL_SETTINGS_KEY = 'paypal-settings';
async function paypalSettings(env) {
  var kv = await getJsonKey(env, PAYPAL_SETTINGS_KEY, {});
  return {
    clientId: kv.clientId || env.PAYPAL_CLIENT_ID || '',
    clientSecret: env.PAYPAL_CLIENT_SECRET || '',
    planId: kv.planId || env.PAYPAL_PLAN_ID || '',
    webhookId: kv.webhookId || env.PAYPAL_WEBHOOK_ID || '',
    base: env.PAYPAL_API || PAYPAL_DEFAULT_API
  };
}
async function paypalConfigured(env) {
  var s = await paypalSettings(env);
  return !!(s.clientId && s.clientSecret && s.planId);
}
function lapsProSubKey(email) { return 'laps-pro-sub:' + accessEmail(email); }
// Whether this member may subscribe: everyone, the testers list only, or nobody.
// The Laps Pro trial for everyone: the analysis features are open to every member while it is on (the day limit still
// applies), until the end date if one is set (YYYY-MM-DD, UK), or until the admin switches it off.
function cleanProTrialDate(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : ''; }
function proTrialActive(t) {
  if (!t.proTrial || !t.proTrial.on) return false;
  if (!t.proTrial.until) return true;
  return Date.now() < new Date(t.proTrial.until + 'T23:59:59Z').getTime();
}
function subscriptionsOpenFor(t, email) {
  if (t.subscriptions === 'all') return true;
  return t.subscriptions === 'testers' && t.testers.some(function (x) { return x.email === accessEmail(email); });
}
async function lapsProSubscriptionStatus(env, email) {
  var r = await getJsonKey(env, lapsProSubKey(email), null);
  return r && r.status ? r.status : '';
}
async function paypalApi(env, method, path, body) {
  var s = await paypalSettings(env);
  var basic = btoa(s.clientId + ':' + s.clientSecret);
  var auth = await fetch(s.base + '/v1/oauth2/token', { method: 'POST', headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
  var token = await auth.json().catch(function () { return {}; });
  if (!auth.ok || !token.access_token) throw new Error('PayPal sign-in failed (' + auth.status + ')');
  var r = await fetch(s.base + path, { method: method, headers: { Authorization: 'Bearer ' + token.access_token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  var text = await r.text();
  var d = {};
  try { d = text ? JSON.parse(text) : {}; } catch (er) { d = {}; }
  if (!r.ok) throw new Error('PayPal ' + r.status + (d.message ? ': ' + d.message : ''));
  return d;
}
// A member asks to subscribe: PayPal makes the subscription and gives the address where they approve it.
async function handleLapsProSubscribe(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  if (!(await paypalConfigured(env))) return json({ success: false, message: 'Subscriptions are not open yet.' }, 400);
  if (!subscriptionsOpenFor(await getTrackTiers(env), email)) return json({ success: false, message: 'Subscriptions are not open yet.' }, 400);
  var e = accessEmail(email);
  if ((await lapsProSubscriptionStatus(env, e)) === 'ACTIVE') return json({ success: false, message: 'You already have Laps Pro.' }, 400);
  var sub = await paypalApi(env, 'POST', '/v1/billing/subscriptions', {
    plan_id: (await paypalSettings(env)).planId,
    custom_id: e.slice(0, 127),
    application_context: { brand_name: 'Laps by MT3UK', user_action: 'SUBSCRIBE_NOW', return_url: LAPS_SITE_URL + '/track.html?pro=return', cancel_url: LAPS_SITE_URL + '/track.html?pro=cancel' }
  });
  var approve = (sub.links || []).filter(function (l) { return l.rel === 'approve'; })[0];
  if (!sub.id || !approve) return json({ success: false, message: 'PayPal did not give a way to approve the subscription.' }, 502);
  await env.VOTES.put(lapsProSubKey(e), JSON.stringify({ id: sub.id, status: sub.status || 'APPROVAL_PENDING', at: new Date().toISOString() }));
  return json({ success: true, approveUrl: approve.href });
}
// The member comes back from approving: the status is checked with PayPal (the webhook is the other way it is set).
async function handleLapsProReturn(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  if (!(await paypalConfigured(env))) return json({ success: false, message: 'Subscriptions are not open yet.' }, 400);
  var rec = await getJsonKey(env, lapsProSubKey(email), null);
  if (!rec || !rec.id) return json({ success: false, message: 'There is no subscription to check.' }, 400);
  var sub = await paypalApi(env, 'GET', '/v1/billing/subscriptions/' + encodeURIComponent(rec.id));
  rec.status = sub.status || rec.status;
  await env.VOTES.put(lapsProSubKey(email), JSON.stringify(rec));
  return json({ success: true, status: rec.status, subscribed: rec.status === 'ACTIVE' });
}
// Cancels with PayPal and marks the member off. Used by the member's Cancel and when a member leaves.
async function cancelLapsProSubscription(env, email) {
  var rec = await getJsonKey(env, lapsProSubKey(email), null);
  if (!rec || !rec.id || rec.status === 'CANCELLED') return false;
  if (await paypalConfigured(env)) await paypalApi(env, 'POST', '/v1/billing/subscriptions/' + encodeURIComponent(rec.id) + '/cancel', { reason: 'Cancelled by the member on Laps' });
  rec.status = 'CANCELLED';
  await env.VOTES.put(lapsProSubKey(email), JSON.stringify(rec));
  return true;
}
async function handleLapsProCancel(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  try {
    var done = await cancelLapsProSubscription(env, email);
  } catch (er) {
    return json({ success: false, message: 'Could not cancel just now. Try again, or cancel in your PayPal account.' }, 502);
  }
  return json({ success: true, message: done ? 'Your Laps Pro subscription is cancelled.' : 'You have no subscription to cancel.' });
}
// PayPal's events. Each one is checked with PayPal's signature check before it is believed; the member is the custom_id.
async function handleLapsProWebhook(request, env) {
  var wps = await paypalSettings(env);
  if (!(await paypalConfigured(env)) || !wps.webhookId) return json({ success: false, message: 'Not set up' }, 404);
  var event;
  try { event = JSON.parse(await request.text()); } catch (er) { return json({ success: false, message: 'Invalid body' }, 400); }
  var check = await paypalApi(env, 'POST', '/v1/notifications/verify-webhook-signature', {
    auth_algo: request.headers.get('paypal-auth-algo'),
    cert_url: request.headers.get('paypal-cert-url'),
    transmission_id: request.headers.get('paypal-transmission-id'),
    transmission_sig: request.headers.get('paypal-transmission-sig'),
    transmission_time: request.headers.get('paypal-transmission-time'),
    webhook_id: wps.webhookId,
    webhook_event: event
  });
  if (check.verification_status !== 'SUCCESS') return json({ success: false, message: 'Signature not verified' }, 400);
  var status = PAYPAL_STATUS_EVENTS[event.event_type];
  var res = event.resource || {};
  if (status && res.custom_id) {
    var rec = await getJsonKey(env, lapsProSubKey(res.custom_id), null);
    if (rec && rec.id === res.id) {
      rec.status = status;
      await env.VOTES.put(lapsProSubKey(res.custom_id), JSON.stringify(rec));
    }
  }
  return json({ success: true });
}

// Admin: the PayPal IDs on the Laps Pro panel. Read shows the values in use and whether the secret is set (never the secret).
// Save keeps the client ID, plan ID and webhook ID in KV; they are ID-like values only.
async function handleLapsProPaypalAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') {
    var now = await paypalSettings(env);
    return json({ success: true, clientId: now.clientId, planId: now.planId, webhookId: now.webhookId, secretSet: !!now.clientSecret, configured: await paypalConfigured(env) });
  }
  var body;
  try { body = await request.json(); } catch (er) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var next = { clientId: String(body.clientId || '').trim(), planId: String(body.planId || '').trim(), webhookId: String(body.webhookId || '').trim() };
  for (var k of Object.keys(next)) {
    if (next[k].length > 100 || (next[k] && !/^[A-Za-z0-9_-]+$/.test(next[k]))) return json({ success: false, message: 'Check the ' + k + ': letters, numbers, dashes and underscores only.' }, 400);
  }
  await env.VOTES.put(PAYPAL_SETTINGS_KEY, JSON.stringify(next));
  return json({ success: true, message: 'PayPal settings saved.' });
}
async function handleLapsProTrialStart(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var tier = await trackTierFor(env, email);
  if (!tier.applies) return json({ success: false, message: 'The trial is for members on the free tier.' }, 400);
  if (!(await getTrackTiers(env)).trialOpen) return json({ success: false, message: 'The Laps Pro trial is not open yet.' }, 400);
  var existing = await lapsProTrialState(env, email);
  if (existing.state !== 'none') return json({ success: false, message: 'You have already had your Laps Pro trial.' }, 400);
  var now = new Date();
  var trialDaysNow = (await getTrackTiers(env)).trialDays;
  var end = new Date(now.getTime() + trialDaysNow * 86400000);
  await env.VOTES.put(lapsProTrialKey(email), JSON.stringify({ start: now.toISOString(), end: end.toISOString(), choice: '' }));
  return json({ success: true, message: 'Your ' + trialDaysNow + '-day Laps Pro trial has started.', trial: { state: 'active', endsAt: end.toISOString(), choice: '' } });
}
// The member's choice when the trial has ended: stay on the free tier. (Subscribing is not open yet.)
async function handleLapsProTrialFree(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var r = await getJsonKey(env, lapsProTrialKey(email), null);
  if (!r || !r.start) return json({ success: false, message: 'There is no trial to end.' }, 400);
  r.choice = 'free';
  await env.VOTES.put(lapsProTrialKey(email), JSON.stringify(r));
  return json({ success: true, message: 'You are on the free tier.' });
}
// The allowance a free member has left. Each member has one balance (track-quota:<owner>): it starts at `start`, gets
// `monthly` more on the 1st of each month up to `cap`, goes down by one for each new session, and goes up by one when an
// admin deletes a session (up to the cap). A member's own delete does not give one back, and a re-upload of a session
// that is already saved is a duplicate and does not count.
function trackMonthIndex(d) { return d.getUTCFullYear() * 12 + d.getUTCMonth(); }
function trackNextTopUp(d) { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString(); }
// Days, not sessions: a driving date costs one day the first time a member saves a session on it. Further sessions
// (or files) on a date already counted are free. The record: { balance (days left), month, days: { 'YYYY-MM-DD': sessions
// on that date } }. A record from before days (no days field) keeps its balance, up to the cap.
// The total is the cap plus the days an admin has granted (extra): a granted day raises the total as well as the balance.
async function trackQuotaState(env, owner, allowance, now) {
  var q = await getJsonKey(env, 'track-quota:' + owner, null);
  var m = trackMonthIndex(now);
  if (!q || typeof q.balance !== 'number') return { balance: allowance.start, month: m, days: {}, extra: 0, total: allowance.cap, fresh: true };
  var extra = typeof q.extra === 'number' ? q.extra : 0, total = allowance.cap + extra;
  var balance = q.days === undefined ? Math.min(total, q.balance) : q.balance;
  if (q.month < m) balance = Math.min(total, balance + (m - q.month) * allowance.monthly);
  return { balance: balance, month: m, days: q.days && typeof q.days === 'object' ? q.days : {}, extra: extra, total: total, fresh: false };
}
async function trackUploadGate(env, email, owner, day) {
  var t = await getTrackTiers(env), tier = await trackTierFor(env, email);
  if (!tier.applies || tier.full) return { counted: false, ok: true };
  var now = new Date(), q = await trackQuotaState(env, owner, t.allowance, now);
  if (q.days[day]) return { counted: true, ok: true, state: q, day: day, newDay: false };
  if (q.balance > 0) return { counted: true, ok: true, state: q, day: day, newDay: true };
  return { counted: false, ok: false, message: 'You have used your free days for now. You can still open all your sessions. New days come back on the 1st of next month, or ask MT3UK for more.', nextTopUp: trackNextTopUp(now) };
}
async function trackQuotaWrite(env, owner, q, day, newDay) {
  var days = Object.assign({}, q.days);
  if (day) days[day] = (days[day] || 0) + 1;
  await env.VOTES.put('track-quota:' + owner, JSON.stringify({ balance: Math.max(0, q.balance - (newDay ? 1 : 0)), month: q.month, days: days, extra: q.extra }));
}
// A session on a day goes. When the last session on that day goes, the day comes back (up to the cap). Applies to a
// member's own delete and an admin's delete alike.
async function trackQuotaRefund(env, owner, day) {
  var t = await getTrackTiers(env), q = await trackQuotaState(env, owner, t.allowance, new Date());
  if (q.fresh || !day || !q.days[day]) return;
  var days = Object.assign({}, q.days);
  var balance = q.balance;
  days[day] -= 1;
  if (days[day] <= 0) { delete days[day]; balance = Math.min(q.total, balance + 1); }
  await env.VOTES.put('track-quota:' + owner, JSON.stringify({ balance: balance, month: q.month, days: days, extra: q.extra }));
}
// The admin grants days: they go into the balance and raise the total by the same amount.
async function trackAddDays(env, owner, q, n) {
  await env.VOTES.put('track-quota:' + owner, JSON.stringify({ balance: q.balance + n, month: q.month, days: q.days, extra: q.extra + n }));
}
// A free member asks MT3UK for more sessions. One open request per member; the admin is emailed and sees it on the bell.
var TRACK_QUOTA_REQUESTS_KEY = 'track-quota-requests';
async function handleTrackQuotaRequest(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var e = accessEmail(email);
  var list = await getJsonKey(env, TRACK_QUOTA_REQUESTS_KEY, []);
  if (list.some(function (x) { return x.email === e && !x.done; })) return json({ success: true, already: true, message: 'You have already asked. MT3UK will be in touch.' });
  var name = '';
  try { name = (publicName(await getProfileRecord(env, e)) || '').slice(0, 60); } catch (er) { name = ''; }
  var at = new Date().toISOString();
  list.push({ id: randomToken().slice(0, 12), email: e, name: name, at: at, done: false });
  await env.VOTES.put(TRACK_QUOTA_REQUESTS_KEY, JSON.stringify(list.slice(-100)));
  var subject = 'More Track days asked for' + (name ? ': ' + name : '');
  var text = (name || e) + ' has used their free Track days and asked for more. Top them up on the Free tier and Full access panel of track-admin.html: ' + MY_BUILDS_SITE_URL + '/track-admin.html#tiers-wrap';
  try { await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text), subject, '/track-admin.html#tiers-wrap'); } catch (er) { /* the request is kept even if the email fails */ }
  return json({ success: true, message: 'Thanks. MT3UK has been asked for more days and will be in touch.' });
}
// Whether the free tier applies to everyone (the switch is on for Everyone): a visitor who is not signed in is on it too, so
// the pages lock the Laps Pro tiles for them (Sign in to unlock) instead of showing them in full. Public, nothing personal.
async function handleTrackTiersPublic(env) {
  var t = await getTrackTiers(env);
  var res = json({ success: true, applies: t.mode === 'all' });
  res.headers.set('Cache-Control', 'no-cache');
  return res;
}
async function handleTrackTiersAccess(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var r = await trackTierFor(env, email), now = new Date();
  var tiersNow = await getTrackTiers(env), trialOpen = tiersNow.trialOpen;
  var owner = await ownerKey(email);
  var q = await trackQuotaState(env, owner, r.allowance, now);
  var trial = { state: r.trial.state, endsAt: r.trial.endsAt || '', choice: r.trial.choice || '', canStart: r.applies && r.trial.state === 'none' && trialOpen, days: tiersNow.trialDays };
  return json({ success: true, applies: r.applies, full: r.full, paid: r.paid, allowance: r.allowance, total: q.total, balance: q.balance, counted: Object.keys(q.days), nextTopUp: trackNextTopUp(now), trial: trial, subscribe: (await paypalConfigured(env)) && subscriptionsOpenFor(tiersNow, email), subscribed: r.subscribed === true, proFeatures: r.proFeatures === true, proTrialUntil: tiersNow.proTrial.until, price: tiersNow.price });
}
async function handleTrackTiersAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var t = await getTrackTiers(env);
  if (request.method === 'GET') {
    var reply = { success: true, mode: t.mode, allowance: t.allowance, testers: t.testers, full: t.full, paid: t.paid, trialOpen: t.trialOpen, subscriptions: t.subscriptions, proTrial: t.proTrial, trialDays: t.trialDays, price: t.price };
    reply.requests = (await getJsonKey(env, TRACK_QUOTA_REQUESTS_KEY, [])).filter(function (x) { return !x.done; });
    reply.trials = await lapsProTrialList(env);
    if (new URL(request.url).searchParams.get('members')) reply.members = await lapsOfflineMembers(env, { open: false, allowed: t.testers });
    return json(reply);
  }
  var body;
  try { body = await request.json(); } catch (er) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var action = String(body.action || '');
  if (action === 'mode') {
    if (TRACK_TIER_MODES.indexOf(body.mode) === -1) return json({ success: false, message: 'Unknown mode' }, 400);
    t.mode = body.mode;
  } else if (action === 'trial') {
    // The Laps Pro trial offer: off until the admin switches it on.
    t.trialOpen = body.on === true;
  } else if (action === 'trial-settings') {
    // The Laps Pro trial length (1 to 60 days) and the price shown to members (text, for example £3.99 a month).
    var tsDays = parseInt(body.days, 10);
    if (!(tsDays >= 1 && tsDays <= 60)) return json({ success: false, message: 'The trial length must be from 1 to 60 days.' }, 400);
    t.trialDays = tsDays;
    t.price = String(body.price || '').trim().slice(0, 40);
  } else if (action === 'pro-trial') {
    // Laps Pro for everyone: on or off, and an optional end date (blank keeps it on until switched off).
    var until = String(body.until || '').trim();
    if (until && !cleanProTrialDate(until)) return json({ success: false, message: 'Use the end date as YYYY-MM-DD, or leave it blank.' }, 400);
    t.proTrial = { on: body.on === true, until: until };
  } else if (action === 'subscriptions') {
    // Laps Pro subscriptions: off, the testers list only, or everyone.
    if (SUBSCRIPTION_MODES.indexOf(body.mode) === -1) return json({ success: false, message: 'Unknown mode' }, 400);
    t.subscriptions = body.mode;
  } else if (action === 'trial-add') {
    // Starts a member's trial now, for testers. A member who has had a trial already is refused until it is removed.
    var tae = accessEmail(body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(tae)) return json({ success: false, message: 'That does not look like an email address.' }, 400);
    if ((await lapsProTrialState(env, tae)).state !== 'none') return json({ success: false, message: 'That member has had a Laps Pro trial. Remove it first, then add them again.' }, 400);
    var taeNow = new Date(), taeEnd = new Date(taeNow.getTime() + t.trialDays * 86400000);
    await env.VOTES.put(lapsProTrialKey(tae), JSON.stringify({ start: taeNow.toISOString(), end: taeEnd.toISOString(), choice: '' }));
    return json({ success: true, message: 'Added ' + tae + ' as a tester for ' + t.trialDays + ' days.' });
  } else if (action === 'trial-end') {
    // Ends a running trial now (for testing the subscribe step): the record stays, so the member sees the trial-ended card.
    var tee = accessEmail(body.email);
    var teeRec = await getJsonKey(env, lapsProTrialKey(tee), null);
    if (!teeRec || !teeRec.start) return json({ success: false, message: 'That member has no trial.' }, 400);
    teeRec.end = new Date().toISOString();
    await env.VOTES.put(lapsProTrialKey(tee), JSON.stringify(teeRec));
    return json({ success: true, message: 'The trial for ' + tee + ' has ended.' });
  } else if (action === 'trial-remove') {
    // Takes a member's trial record away, so they can start the trial again while the offer is on (for testing).
    var rte = accessEmail(body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rte)) return json({ success: false, message: 'That does not look like an email address.' }, 400);
    await env.VOTES.delete(lapsProTrialKey(rte));
    return json({ success: true, message: 'The trial has been removed.' });
  } else if (action === 'allowance') {
    var a = { start: parseInt(body.start, 10), monthly: parseInt(body.monthly, 10), cap: parseInt(body.cap, 10) };
    if (!(a.start >= 0 && a.monthly >= 0 && a.cap >= 0 && a.start <= 1000 && a.monthly <= 1000 && a.cap <= 1000)) return json({ success: false, message: 'Each allowance must be a whole number from 0 to 1,000.' }, 400);
    if (a.cap < a.start) return json({ success: false, message: 'The cap cannot be less than the starting allowance.' }, 400);
    t.allowance = a;
  } else if (action === 'add' || action === 'revoke') {
    var list = body.list === 'full' ? 'full' : body.list === 'testers' ? 'testers' : body.list === 'paid' ? 'paid' : '';
    if (!list) return json({ success: false, message: 'Choose the testers or Full access list.' }, 400);
    var e = accessEmail(body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return json({ success: false, message: 'That does not look like an email address.' }, 400);
    if (action === 'add') {
      if (!t[list].some(function (x) { return x.email === e; })) {
        var nm = '';
        try { nm = (publicName(await getProfileRecord(env, e)) || '').slice(0, 60); } catch (er) { nm = ''; }
        t[list].push({ email: e, name: nm, at: new Date().toISOString() });
        t[list] = t[list].slice(-500);
      }
    } else t[list] = t[list].filter(function (x) { return x.email !== e; });
  } else if (action === 'topup') {
    // The admin adds sessions to a member's balance (a request is marked done).
    var te = accessEmail(body.email), n = parseInt(body.days != null ? body.days : body.sessions, 10);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(te)) return json({ success: false, message: 'That does not look like an email address.' }, 400);
    if (!(n >= 1 && n <= 1000)) return json({ success: false, message: 'Add between 1 and 1,000 days.' }, 400);
    var towner = await ownerKey(te), tq = await trackQuotaState(env, towner, t.allowance, new Date());
    await trackAddDays(env, towner, tq, n);
    // Tell the member: a bell notification, a push where they have one, and an email (sent unless their emails are off).
    var nowLeft = tq.balance + n, dayWord = n === 1 ? 'day' : 'days';
    await addNotification(env, towner, { type: 'track-days', link: 'track.html', text: 'added ' + n + ' free ' + dayWord + ' to your Laps account. You have ' + nowLeft + ' left.', createdAt: new Date().toISOString() });
    await sendPushToMember(env, towner, { title: 'Free ' + dayWord + ' added', body: 'MT3UK has added ' + n + ' free ' + dayWord + ' to your Laps account.', url: '/track.html' });
    await sendMemberEmail(env, towner, 'MT3UK has added free days to your Laps account', 'MT3UK has added ' + n + ' free ' + dayWord + ' to your Laps account. You have ' + nowLeft + ' left.\n\nSee them on Laps:\n\n' + LAPS_SITE_URL + '/track.html');
    var reqs = await getJsonKey(env, TRACK_QUOTA_REQUESTS_KEY, []);
    reqs.forEach(function (x) { if (x.email === te) x.done = true; });
    await env.VOTES.put(TRACK_QUOTA_REQUESTS_KEY, JSON.stringify(reqs));
  } else if (action === 'requestdone') {
    var rid = String(body.id || '');
    var rl = await getJsonKey(env, TRACK_QUOTA_REQUESTS_KEY, []);
    rl.forEach(function (x) { if (x.id === rid) x.done = true; });
    await env.VOTES.put(TRACK_QUOTA_REQUESTS_KEY, JSON.stringify(rl));
    return json({ success: true });
  } else return json({ success: false, message: 'Unknown action' }, 400);
  await env.VOTES.put(TRACK_TIERS_KEY, JSON.stringify(t));
  return json({ success: true, mode: t.mode, allowance: t.allowance, testers: t.testers, full: t.full, paid: t.paid, trialOpen: t.trialOpen, subscriptions: t.subscriptions, proTrial: t.proTrial, trialDays: t.trialDays, price: t.price });
}

async function handleTrackSessionsList(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var mine = await getJsonKey(env, 'track-index:' + (await ownerKey(email)), []);
  // A member who may not use sprints and hill climbs does not see their own, until the gate is opened to them.
  if (!(await sprintsOpenFor(env, email))) mine = mine.filter(function (s) { return s.type !== 'sprint'; });
  return json({ success: true, sessions: mine });
}

// A hill climb saved at a track the list has as a plain sprint: the track is marked as a hill climb, which moves its
// board to the Hill climb tab (the tab follows the track, not the session). Returns the track's name when it changed.
// The admin is emailed, so a wrong choice by a member can be put back on the Tracks panel.
async function markHillTrack(env, rec, library, who) {
  if (!rec || rec.type !== 'sprint' || !rec.hill || !rec.venueId) return '';
  var v = ((library && library.venues) || []).find(function (x) { return x.id === rec.venueId; });
  if (!v || v.type !== 'sprint' || v.hill || /\bhill\s*-?\s*climb\b|\bhillclimb\b/i.test(v.name || '')) return '';
  var upd = cleanTrackVenue(Object.assign(JSON.parse(JSON.stringify(v)), { hill: true }));
  if (!upd) return '';
  var extra = await getJsonKey(env, 'track-library', { venues: [] });
  var list = (extra.venues || []).filter(function (x) { return x.id !== upd.id; });
  list.push(upd);
  await env.VOTES.put('track-library', JSON.stringify({ venues: list }));
  v.hill = true;
  if (who !== 'admin') await emailAdminAboutLines(env, 'Track marked as a hill climb: ' + v.name, v.name + ' was listed as a sprint. A session saved there as a hill climb has marked it as a hill climb, so its leaderboard is now on the Hill climb tab.\n\nIf that is wrong, set its Type back to Sprint on the Tracks panel: https://mt3uk.com/track-admin.html#grp-tracks');
  return v.name;
}

async function handleTrackSessionSave(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var tooBig = json({ success: false, message: 'This session is too big to save. Try a shorter file.' }, 413);
  var buf = await request.arrayBuffer();
  var gzipped = isGzip(buf);
  if (buf.byteLength > (gzipped ? TRACK_SESSION_MAX_BYTES : TRACK_UNZIPPED_MAX_BYTES)) return tooBig;
  var body;
  try {
    body = JSON.parse(gzipped ? await gunzipText(buf, TRACK_UNZIPPED_MAX_BYTES) : new TextDecoder().decode(buf));
  } catch (e) {
    return e && e.message === 'too big' ? tooBig : json({ success: false, message: 'Invalid request body' }, 400);
  }
  var record = await carBelongsTo(env, email, body.carId);
  if (!record) return json({ success: false, message: 'That car is not linked to your account' }, 403);
  var library = await getTrackLibrary(env);
  var rec = cleanTrackSession(body.session, library);
  if (rec.error) return json({ success: false, message: rec.error }, 400);
  // The driven wheels, kept with the session as they were that day: the Add page's choice, else the car's.
  rec.drive = DRIVES.indexOf(body.drive) !== -1 ? body.drive : carDrive(await getCarDetails(env, record.id), await getVehicleDrives(env));
  if (!rec.drive) delete rec.drive;
  // A track day or sprint at a venue we do not list needs its name: it is what the member's list, the admin's view
  // and the request to add the track call it. Mapped drives keep their own words.
  if (!rec.venueId && (rec.type === 'track' || rec.type === 'sprint') && !trackText(body.venueName, 60) && !trackText(body.session.venueName || body.session.venue, 60)) return json({ success: false, message: 'Enter the track name.' }, 400);
  rec.street = false;
  if (rec.type === 'drag' && !rec.atVenue) {
    // Street runs: admins only, and always private. Anyone else's run at a strip we don't list is
    // kept private and off every leaderboard until the strip is added.
    if (body.street && (await isAdminViewerToken(env, body.adminViewer))) rec.street = true;
    else rec.unlisted = true;
  }
  if (rec.type === 'drag' && !rec.street) delete rec.outline;
  rec.id = randomToken().slice(0, 20);
  rec.owner = await ownerKey(email);
  await env.VOTES.put('track-owner-email:' + rec.id, String(email).toLowerCase());
  rec.carId = String(body.carId);
  rec.createdAt = new Date().toISOString();
  applyTrackEdits(rec, body);
  if (rec.street || rec.unlisted) rec.privacy = 'private';
  // A street run is listed under one place, "Street run", not the name the file header gives (that was the member's name).
  if (rec.street) { rec.venue = 'Street run'; delete rec.venueId; }
  // The same file saved twice (an upload repeated) makes a duplicate: same car, day, start time and result. The
  // member's own list is one key, read with get(). Only a page upload carries a file name, so other saves are not
  // held up by this.
  if (rec.fileName) {
    var mine = await getJsonKey(env, 'track-index:' + rec.owner, []);
    var twin = mine.filter(function (s) { return s.carId === rec.carId && s.type === rec.type && s.date === rec.date && (s.time || '') === (rec.time || '') && sameTrackResult(s, rec); })[0];
    if (twin) return json({ success: false, duplicate: true, session: twin, message: 'You already have this session: ' + (twin.venue || 'the same place') + ', ' + twin.date + (twin.time ? ' at ' + twin.time : '') + '. Open it from your list instead.' }, 409);
  }
  if (isSprintRec(rec) && !(await sprintsOpenFor(env, email))) return json({ success: false, message: 'Sprints and hill climbs are not open yet.' }, 403);
  var gate = await trackUploadGate(env, email, rec.owner, String(rec.date || ''));
  if (!gate.ok) return json({ success: false, limited: true, message: gate.message, nextTopUp: gate.nextTopUp }, 403);
  if (!(await putTrackSession(env, rec))) return tooBig;
  if (gate.counted) await trackQuotaWrite(env, rec.owner, gate.state, gate.day, gate.newDay);
  await putTrackIndexes(env, email, rec);
  await markHillTrack(env, rec, library);
  await noteNewTrackSession(env, email, rec, record);
  return json({ success: true, session: trackSummary(rec) });
}

// A member's newly saved session, for the admin: kept on the New sessions panel of track-admin.html (one KV key,
// the latest 100, read with get(); the admin clears them) and emailed with the details and a link, unless the
// New sessions switch on that page is off. Best effort: the session is saved either way.
var TRACK_NEW_SESSIONS_KEY = 'track-new-sessions';
function trackSessionResultText(rec) {
  if (rec.type === 'drag') {
    var runs = rec.runs || [];
    var bq = runs.filter(function (r) { return r.quarter; }).sort(function (a, b) { return a.quarter - b.quarter; })[0];
    var b60 = runs.filter(function (r) { return r.s60; }).sort(function (a, b) { return a.s60 - b.s60; })[0];
    return runs.length + ' run' + (runs.length === 1 ? '' : 's') + (b60 ? ', best 0 to 60 ' + b60.s60.toFixed(2) + ' s' : '') + (bq ? ', best quarter ' + bq.quarter.toFixed(2) + ' s' : '');
  }
  var laps = (rec.laps || []).length;
  if (rec.type === 'other') return 'mapped drive' + (laps ? ', ' + laps + ' lap' + (laps === 1 ? '' : 's') : '');
  return laps + (rec.type === 'sprint' ? ' run' : ' lap') + (laps === 1 ? '' : 's') + (rec.bestTime ? ', best ' + trackTimeText(rec.bestTime) : ', no time');
}
function trackSessionKindText(rec) {
  return rec.type === 'drag' ? 'Drag' : rec.type === 'sprint' ? (rec.hill ? 'Hill climb' : 'Sprint') : rec.type === 'track' ? 'Track day' : 'Drive';
}
async function noteNewTrackSession(env, email, rec, car) {
  try {
    if (!(await adminAlerts(env)).sessions) return;
    var name = (publicName(await getProfileRecord(env, email)) || '').slice(0, 60);
    var where = (rec.venue || 'No track named') + (rec.layout && rec.layout !== rec.venue ? ', ' + rec.layout : '');
    var entry = {
      id: rec.id, at: rec.createdAt, email: accessEmail(email), name: name, car: (car && car.name) || '', carId: rec.carId,
      type: rec.type, kind: trackSessionKindText(rec), venue: where, date: rec.date, time: rec.time || '', privacy: rec.privacy,
      result: trackSessionResultText(rec), unlisted: !rec.venueId && rec.type !== 'other'
    };
    var list = await getJsonKey(env, TRACK_NEW_SESSIONS_KEY, []);
    list = [entry].concat(list.filter(function (x) { return x.id !== rec.id; })).slice(0, 100);
    await env.VOTES.put(TRACK_NEW_SESSIONS_KEY, JSON.stringify(list));
    var subject = 'New session: ' + where + ', ' + (name || 'a member');
    var text = subscriberLabel(name, email) + ' has saved a new session.\n\n' +
      'Track: ' + where + (entry.unlisted ? ' (not on the track list)' : '') + '\n' +
      'Type: ' + entry.kind + '\n' +
      'Car: ' + (entry.car || 'unknown') + '\n' +
      'Date: ' + (rec.date || '') + (rec.time ? ' at ' + rec.time : '') + '\n' +
      'Result: ' + entry.result + '\n' +
      'Sharing: ' + (rec.privacy || 'private') + (rec.conditions ? '\nConditions: ' + rec.conditions : '') + (rec.tyres ? '\nTyres: ' + rec.tyres : '') + '\n\n' +
      'The session:\n' + LAPS_SITE_URL + '/track.html?s=' + rec.id + '\n\n' +
      'New sessions on Track admin:\n' + MY_BUILDS_SITE_URL + '/track-admin.html#new-sessions-wrap';
    await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text), subject, '/track-admin.html#new-sessions-wrap');
    // A later note that goes through clears the report of an earlier failure.
    await env.VOTES.delete(TRACK_NEW_SESSIONS_ERROR_KEY);
  } catch (e) {
    // The session is saved either way. The admin panel shows why it could not be noted, so a failure is not silent.
    await noteNewSessionFailure(env, rec, e);
  }
}
// The last failure to note a new session (one key, replaced each time), shown on the New sessions panel.
var TRACK_NEW_SESSIONS_ERROR_KEY = 'track-new-sessions-error';
async function noteNewSessionFailure(env, rec, e) {
  try {
    var message = String((e && e.message) || e || 'Unknown error').slice(0, 300);
    await env.VOTES.put(TRACK_NEW_SESSIONS_ERROR_KEY, JSON.stringify({ at: new Date().toISOString(), id: rec.id, message: message }));
  } catch (x) { /* nothing more can be done: the session itself is saved */ }
}
// Admin: the list of new sessions, and clearing one (or all) once seen. Clearing bumps the stamp so the bell on an
// open admin page catches up.
async function handleTrackAdminNewSessions(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var list = await getJsonKey(env, TRACK_NEW_SESSIONS_KEY, []);
  if (request.method === 'GET') return json({ success: true, sessions: list, failure: await getJsonKey(env, TRACK_NEW_SESSIONS_ERROR_KEY, null) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  if (body && body.clear === 'all') list = [];
  else if (body && /^[a-f0-9]{8,40}$/.test(String(body.clear || ''))) list = list.filter(function (x) { return x.id !== body.clear; });
  else return json({ success: false, message: 'Say which session to clear.' }, 400);
  await env.VOTES.put(TRACK_NEW_SESSIONS_KEY, JSON.stringify(list));
  await bumpAdminStamp(env);
  return json({ success: true, sessions: list });
}
// Whether a listed session and a new one have the same result: the same laps and best time, or runs and 60 ft time.
function sameTrackResult(s, rec) {
  if (rec.type === 'drag') {
    var runs = rec.runs || [], b60 = runs.filter(function (r) { return r.s60; }).sort(function (a, b) { return a.s60 - b.s60; })[0];
    return s.runs === runs.length && (!b60 || !isFinite(s.s60) || Math.abs(s.s60 - b60.s60) < 0.0005);
  }
  return s.laps === (rec.laps || []).length && ((s.bestTime == null && rec.bestTime == null) || (isFinite(s.bestTime) && isFinite(rec.bestTime) && Math.abs(s.bestTime - rec.bestTime) < 0.0005));
}

function composeTrackPads(rec) {
  function one(make, compound) {
    if (!make && !compound) return '';
    if (make === 'Original equipment') return 'Original equipment pads';
    return [make, compound].filter(Boolean).join(' ');
  }
  var f = one(rec.padFrontMake, rec.padFrontCompound), r = one(rec.padRearMake, rec.padRearCompound);
  if (!f && !r) return '';
  if (f === r || !r) return trackText(f, 80);
  if (!f) return trackText('Rear: ' + r, 80);
  return trackText('Front: ' + f + ', rear: ' + r, 80);
}
function composeTrackTyres(rec) {
  var name = [rec.tyreMake, rec.tyreModel].filter(Boolean).join(' ');
  var size = rec.tyreWidth && rec.tyreProfile && rec.tyreRim ? rec.tyreWidth + '/' + rec.tyreProfile + ' R' + rec.tyreRim : '';
  return trackText([name, size].filter(Boolean).join(', '), 80);
}

function applyTrackEdits(rec, body) {
  if (TRACK_PRIVACY.indexOf(body.privacy) !== -1) rec.privacy = body.privacy;
  if (!rec.privacy) rec.privacy = 'private';
  // Leaderboards need a known track and layout (or drag strip).
  if (rec.privacy === 'board' && !trackBoardKey(rec)) rec.privacy = 'build';
  if ('conditions' in body) rec.conditions = TRACK_CONDITIONS.indexOf(body.conditions) !== -1 ? body.conditions : '';
  // Tyres: make, model and size (width, profile, diameter) as separate parts;
  // the description is built from them. Older free-text entries still work.
  if ('tyreMake' in body || 'tyreModel' in body || 'tyreWidth' in body || 'tyreProfile' in body || 'tyreRim' in body) {
    var tw = trackNum(body.tyreWidth, 125, 395), tp = trackNum(body.tyreProfile, 20, 90), td = trackNum(body.tyreRim, 12, 26);
    rec.tyreMake = trackText(body.tyreMake, 40);
    rec.tyreModel = trackText(body.tyreModel, 50);
    ['tyreWidth', 'tyreProfile', 'tyreRim'].forEach(function (k) { delete rec[k]; });
    if (tw && tp && td) { rec.tyreWidth = Math.round(tw); rec.tyreProfile = Math.round(tp); rec.tyreRim = Math.round(td); }
    rec.tyres = composeTrackTyres(rec);
  } else if ('tyres' in body) rec.tyres = trackText(body.tyres, 80);
  // Brake pads, front and rear (make and compound from the pad list, or the car's original pads), saved with the
  // session so a later change of pads does not rewrite it. The description is built from them.
  if ('padFrontMake' in body || 'padFrontCompound' in body || 'padRearMake' in body || 'padRearCompound' in body) {
    ['padFrontMake', 'padFrontCompound', 'padRearMake', 'padRearCompound'].forEach(function (k) {
      var v = trackText(body[k], 40);
      if (v) rec[k] = v; else delete rec[k];
    });
    rec.pads = composeTrackPads(rec);
    if (!rec.pads) delete rec.pads;
  }
  if ('temp' in body) rec.temp = trackNum(body.temp, -30, 50);
  // Where the temperature came from: the logger's file, Open-Meteo weather
  // (shown with credit to Open-Meteo), or typed by the member.
  if ('temp' in body || 'tempSource' in body) {
    rec.tempSource = rec.temp == null ? '' : (['weather', 'file'].indexOf(body.tempSource) !== -1 ? body.tempSource : 'member');
    var w = body.weather;
    if (rec.tempSource === 'weather' && w && typeof w === 'object') {
      rec.weather = { temp: trackNum(w.temp, -30, 50), rain: trackNum(w.rain, 0, 500), wind: trackNum(w.wind, 0, 300), hour: /^\d{2}:00$/.test(w.hour || '') ? w.hour : '', source: 'Open-Meteo' };
    } else {
      delete rec.weather;
    }
  }
  if ('hill' in body && rec.type === 'sprint') { if (body.hill) rec.hill = true; else delete rec.hill; }
  if ('notes' in body) rec.notes = trackText(body.notes, 500);
  // A second note, one sentence, everyone who can open the session sees at the top (the private notes stay the owner's).
  if ('publicNote' in body) { var pn = trackText(body.publicNote, 140); if (pn) rec.publicNote = pn; else delete rec.publicNote; }
  // The logger or app that recorded it (shown to everyone).
  if ('logger' in body) { var lg = trackText(body.logger, 40); if (lg) rec.logger = lg; else delete rec.logger; }
  if ('venueName' in body && !rec.venueId) rec.venue = trackText(body.venueName, 60) || rec.venue;
}

async function getOwnTrackSession(request, env, id) {
  var email = await resolveSession(request, env);
  if (!email) return { error: json({ success: false, message: 'Please sign in again' }, 401) };
  var rec = await getTrackSession(env, id);
  if (!rec || rec.owner !== (await ownerKey(email))) return { error: json({ success: false, message: 'Session not found' }, 404) };
  return { email: email, rec: rec };
}

async function handleTrackSessionGet(request, env) {
  var id = String(new URL(request.url).searchParams.get('id') || '');
  if (!/^[a-f0-9]{8,40}$/.test(id)) return json({ success: false, message: 'Session not found' }, 404);
  var rec = await getTrackSession(env, id);
  if (!rec) return json({ success: false, message: 'Session not found' }, 404);
  var viewer = request.headers.get('X-Session-Token') ? await resolveSession(request, env) : null;
  var mine = !!viewer && rec.owner === (await ownerKey(viewer));
  if (isSprintRec(rec) && !(await sprintsOpenFor(env, viewer)) && !(await isAdminViewerToken(env, request.headers.get('X-Admin-Viewer')))) {
    return json({ success: false, message: 'Session not found' }, 404);
  }
  // The admin can open a private session, read only and without the member's
  // notes. Every such view is logged (see logTrackAdminView).
  var adminView = false;
  if (!mine && (rec.privacy === 'private' || rec.street)) {
    if (await isAdminViewerToken(env, request.headers.get('X-Admin-Viewer'))) adminView = true;
    else return json({ success: false, message: 'Session not found' }, 404);
  }
  var out = Object.assign({}, rec);
  delete out.owner;
  if (!mine) delete out.notes;
  if (!mine && !adminView) { delete out.fileName; delete out.readingsRefused; }
  out.mine = mine;
  if (adminView) out.adminView = true;
  var car = await getCarRecord(env, rec.carId);
  out.car = car ? car.name : '';
  // A bike's session says bike, not car, on its page.
  var carDetails = car ? await getCarDetails(env, rec.carId) : null;
  if (carDetails && carDetails.vehicleType === 'bike') out.vehicleType = 'bike';
  // A session saved before the driven wheels were kept shows the car's.
  if (!out.drive) { var dr = carDrive(carDetails, await getVehicleDrives(env)); if (dr) out.drive = dr; }
  // Whose it is, as other members see them (nickname or name), so a session opened from a leaderboard says who ran it.
  var ownerEmail = car ? await carOwnerEmail(env, car) : null;
  out.ownerName = ownerEmail ? (publicName(await getProfileRecord(env, ownerEmail)) || 'MT3UK member') : 'MT3UK member';
  if (adminView) await logTrackAdminView(env, rec, out.car);
  return json({ success: true, session: out });
}

// Favourites: the Track sessions a member has starred, kept as ids (newest first, at most TRACK_FAVS_MAX) under one
// KV key per member (track-favs:<owner key>). A session is only listed while the member can still open it (their own,
// or a shared one), so a session made private or removed drops out the next time the list is read.
var TRACK_FAVS_MAX = 100;
function favViewable(rec, ownerValue) {
  if (!rec) return false;
  if (rec.owner === ownerValue) return true;
  return rec.privacy !== 'private' && !rec.street;
}
async function handleTrackFavourites(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var who = await ownerKey(email);
  var key = 'track-favs:' + who;
  var list = await getJsonKey(env, key, []);
  if (!Array.isArray(list)) list = [];
  if (request.method === 'POST') {
    var body;
    try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
    var id = String((body && body.id) || '');
    if (!/^[a-f0-9]{8,40}$/.test(id)) return json({ success: false, message: 'Session not found' }, 404);
    var on = !!(body && body.on);
    if (on && !favViewable(await getTrackSession(env, id), who)) return json({ success: false, message: 'Session not found' }, 404);
    list = list.filter(function (f) { return f && f.id !== id; });
    if (on) list.unshift({ id: id, at: Date.now() });
    list = list.slice(0, TRACK_FAVS_MAX);
    await env.VOTES.put(key, JSON.stringify(list));
    // Starring says where the session is on its leaderboard, or why it is not on one.
    var rank = on ? await memberBoardPlace(env, await getTrackSession(env, id), await getTrackLibrary(env)) : null;
    return json({ success: true, favourite: on, count: list.length, rank: rank });
  }
  // ?ids=1 gives only the ids (a session page asks which of its sessions are starred).
  if (new URL(request.url).searchParams.get('ids')) return json({ success: true, ids: list.map(function (f) { return f.id; }) });
  var out = [], kept = [];
  for (var i = 0; i < list.length; i++) {
    var rec = await getTrackSession(env, list[i].id);
    if (!favViewable(rec, who)) continue;
    kept.push(list[i]);
    var car = await getCarRecord(env, rec.carId);
    out.push({ id: list[i].id, venue: rec.venue || '', venueId: rec.venueId || '', layout: rec.layout || '', layoutId: rec.layoutId || '', organizer: rec.organizer || '', type: rec.type || '', hill: !!rec.hill, date: rec.date || '', time: rec.time || '', bestTime: rec.bestTime || 0, laps: rec.laps || 0, runs: rec.runs || 0, quarter: rec.quarter || 0, s60: rec.s60 || 0, vmax: rec.vmax || 0, privacy: rec.privacy || '', street: !!rec.street, car: car ? car.name : '', mine: rec.owner === who, at: list[i].at });
  }
  if (kept.length !== list.length) await env.VOTES.put(key, JSON.stringify(kept));
  return json({ success: true, sessions: out });
}

// Likes on a shared Track session: one KV key per session (track-likes:<id>) holding who liked it (email, name, when,
// newest first) and who has already been told, so each member is told once per session. Signed-in members only,
// on shared sessions only, and not on their own. Names show to signed-in viewers; signed-out viewers see the count.
var TRACK_LIKES_MAX = 500;
function trackSharedForLikes(rec) { return !!rec && rec.privacy !== 'private' && !rec.street; }
async function handleTrackLikes(request, env) {
  var viewer = await resolveSession(request, env);
  var viewerEmail = viewer ? String(viewer).toLowerCase() : '';
  if (request.method === 'GET') {
    var id = String(new URL(request.url).searchParams.get('id') || '');
    if (!/^[a-f0-9]{8,40}$/.test(id)) return json({ success: false, message: 'Session not found' }, 404);
    var rec = await getTrackSession(env, id);
    var mine = !!rec && !!viewerEmail && rec.owner === (await ownerKey(viewerEmail));
    if (!rec || (!mine && !trackSharedForLikes(rec))) return json({ success: false, message: 'Session not found' }, 404);
    var store = await getJsonKey(env, 'track-likes:' + id, { likers: [], told: [] });
    var likers = Array.isArray(store.likers) ? store.likers : [];
    var out = {
      success: true, count: likers.length, mine: mine,
      liked: !!viewerEmail && likers.some(function (l) { return l.email === viewerEmail; }),
      canLike: !!viewerEmail && !mine && trackSharedForLikes(rec)
    };
    if (viewerEmail) out.likers = likers.slice(0, 200).map(function (l) { return { name: l.name, at: l.at, mine: l.email === viewerEmail }; });
    return json(out);
  }
  if (!viewerEmail) return json({ success: false, message: 'Sign in to like sessions' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var pid = String((body && body.id) || '');
  if (!/^[a-f0-9]{8,40}$/.test(pid)) return json({ success: false, message: 'Session not found' }, 404);
  var prec = await getTrackSession(env, pid);
  if (!prec || !trackSharedForLikes(prec)) return json({ success: false, message: 'Session not found' }, 404);
  if (prec.owner === (await ownerKey(viewerEmail))) return json({ success: false, message: 'You cannot like your own session' }, 400);
  var on = !!(body && body.on);
  var key = 'track-likes:' + pid;
  var stored = await getJsonKey(env, key, { likers: [], told: [] });
  var list = (Array.isArray(stored.likers) ? stored.likers : []).filter(function (l) { return l.email !== viewerEmail; });
  var told = Array.isArray(stored.told) ? stored.told : [];
  var name = publicName(await getProfileRecord(env, viewerEmail)) || displayNameFromEmail(viewerEmail);
  if (on) list.unshift({ email: viewerEmail, name: name, at: new Date().toISOString() });
  list = list.slice(0, TRACK_LIKES_MAX);
  var firstTime = on && told.indexOf(viewerEmail) === -1;
  if (firstTime) told = told.concat([viewerEmail]).slice(-TRACK_LIKES_MAX);
  await env.VOTES.put(key, JSON.stringify({ likers: list, told: told }));
  if (firstTime) await tellSessionOwnerOfLike(env, pid, prec, name);
  return json({ success: true, liked: on, count: list.length });
}
// The owner is told by bell, push and email (the email follows their emails setting, as every member email does).
// The owner's email is kept apart from the session, under track-owner-email:<id>, because the session only holds a hash.
async function tellSessionOwnerOfLike(env, id, rec, name) {
  try {
    var ownerEmail = await env.VOTES.get('track-owner-email:' + id);
    if (!ownerEmail) return;
    var what = (rec.venue || 'your session') + (rec.date ? ', ' + rec.date : '');
    var link = 'track.html?s=' + id;
    await addNotification(env, ownerEmail, { type: 'track-like', id: id, link: link, fromName: name, text: 'liked your session at ' + what + '.', createdAt: new Date().toISOString() });
    await sendMemberEmail(env, ownerEmail, 'Someone liked your Laps session',
      'Hi,\n\n' + name + ' liked your session at ' + what + ' on Laps by MT3UK.\n\n' + LAPS_SITE_URL + '/' + link + '\n\nLaps by MT3UK');
    await sendPushToMember(env, ownerEmail, { title: name + ' liked your session', body: rec.venue ? 'At ' + rec.venue : 'Your session got a new like.', url: LAPS_SITE_URL + '/' + link });
  } catch (e) { console.log('Like alert failed:', e.message); }
}

// Each time the admin opens a private session: when, which one, whose car.
// One key, newest first, the last 300.
var TRACK_ADMIN_VIEWS_KEY = 'track-admin-views';
async function logTrackAdminView(env, rec, car) {
  var list = await getJsonKey(env, TRACK_ADMIN_VIEWS_KEY, []);
  var last = list[0];
  // Reloading the same session within a minute is one view.
  if (last && last.id === rec.id && Date.now() - Date.parse(last.at) < 60000) return;
  list.unshift({ at: new Date().toISOString(), id: rec.id, car: car || '', venue: rec.venue || '', type: rec.type, date: rec.date, privacy: rec.privacy });
  await env.VOTES.put(TRACK_ADMIN_VIEWS_KEY, JSON.stringify(list.slice(0, 300)));
}
// Where a session stands on its leaderboard, for its owner: its place out of the cars on that board, or the plain reason
// it is not on one. It uses the admin's board check (trackBoardWhy) and says it in members' words.
async function memberBoardPlace(env, rec, lib) {
  var key = trackBoardKey(rec);
  var entries = key ? await getJsonKey(env, key, []) : [];
  var why = trackBoardWhy(rec, lib, key ? entries : null);
  var board = why.venue ? why.venue.name + (why.layout && why.layout.name !== why.venue.name ? ', ' + why.layout.name : '') : (rec.venue || '');
  var idx = entries.findIndex(function (e) { return e.sessionId === rec.id; });
  if (idx !== -1) return { onBoard: true, place: idx + 1, of: entries.length, board: board, tab: why.tab };
  return { onBoard: false, of: entries.length, board: board, tab: why.tab, reason: memberBoardReason(rec, why, entries) };
}
function memberBoardReason(rec, why, entries) {
  if (rec.type === 'other') return 'Drives are not on a leaderboard.';
  if (rec.street) return 'Street runs are not on a leaderboard.';
  if (rec.privacy === 'private') return 'It is not shared, so it is not on the leaderboard. Turn on Shared in Session settings to put it there.';
  if (rec.offBoard) return 'MT3UK took it off the leaderboard.';
  if (!why.key) return rec.type === 'drag' ? 'Its drag strip is not on the list yet. A request is waiting for MT3UK to add it.' : 'Its track or layout is not on the list yet. A request is waiting for MT3UK to add it.';
  if (!(rec.type === 'drag' ? rec.quarter : rec.bestTime)) return 'It has no timed ' + (rec.type === 'drag' ? 'quarter mile' : rec.type === 'sprint' ? 'run' : 'lap') + ', so there is nothing to rank.';
  return 'It is not on this board yet. Save the session again, or ask MT3UK to refresh the leaderboards.';
}
// The place of each of the member's sessions on its board, for the Sessions list: one read of each board, and the
// library read once.
async function handleTrackRanks(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var who = await ownerKey(email);
  var ids = String(new URL(request.url).searchParams.get('ids') || '').split(',').filter(function (x) { return /^[a-f0-9]{8,40}$/.test(x); }).slice(0, 200);
  var lib = await getTrackLibrary(env), ranks = {};
  for (var i = 0; i < ids.length; i++) {
    var rec = await getTrackSession(env, ids[i]);
    if (!favViewable(rec, who)) continue;
    ranks[ids[i]] = await memberBoardPlace(env, rec, lib);
  }
  return json({ success: true, ranks: ranks });
}

// Admin: a member's sessions by email, and the log of admin views.
async function handleTrackAdminSessions(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var params = new URL(request.url).searchParams, email = accessEmail(params.get('email'));
  // Every member the admin can see, with their names, so the panel can find a member by name.
  if (params.get('members')) return json({ success: true, members: await lapsOfflineMembers(env, { open: false, allowed: [] }) });
  if (!email) return json({ success: true, views: await getJsonKey(env, TRACK_ADMIN_VIEWS_KEY, []) });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ success: false, message: 'That does not look like an email address.' }, 400);
  var list = await getJsonKey(env, 'track-index:' + (await ownerKey(email)), []);
  return json({ success: true, sessions: list.map(function (s) { return { id: s.id, type: s.type, venue: s.venue, venueId: s.venueId || '', layout: s.layout || '', date: s.date, time: s.time || '', privacy: s.privacy, car: '', bestTime: s.bestTime || null, quarter: s.quarter || null, street: !!s.street }; }) });
}

// The admin renames a session at a track we do not list (a typo, or a name the member left vague). A session at a
// listed track takes its name from the library, so that is renamed on the Tracks panel instead. The member's own
// list and the car's shared list are rewritten with the new name.
async function handleTrackAdminSessionRename(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var id = String((body && body.id) || '');
  if (!/^[a-f0-9]{8,40}$/.test(id)) return json({ success: false, message: 'Session not found' }, 404);
  var rec = await getTrackSession(env, id);
  if (!rec) return json({ success: false, message: 'Session not found' }, 404);
  // The admin deletes a session for a member: it leaves the member's list, the car's shared list and the boards.
  if (body.action === 'delete') {
    await env.VOTES.delete('track-session:' + rec.id);
    await env.VOTES.delete('track-source:' + rec.id);
    await putTrackIndexesFor(env, rec.owner, rec, true);
    await trackQuotaRefund(env, rec.owner, String(rec.date || ''));
    return json({ success: true, deleted: rec.id });
  }
  if (rec.venueId) return json({ success: false, message: 'This session is at a listed track, so its name comes from the track list. Rename the track on the Tracks panel.' }, 400);
  var name = trackText(body.venue, 60);
  if (!name) return json({ success: false, message: 'Enter the track name.' }, 400);
  rec.venue = name;
  if (!(await putTrackSession(env, rec))) return json({ success: false, message: 'Could not save the session.' }, 413);
  await putTrackIndexesFor(env, rec.owner, rec);
  return json({ success: true, session: trackSummary(rec) });
}

async function handleTrackSessionUpdate(request, env) {
  var body;
  try {
    var buf = await request.arrayBuffer();
    var gzipped = isGzip(buf);
    if (buf.byteLength > (gzipped ? TRACK_SESSION_MAX_BYTES : TRACK_UNZIPPED_MAX_BYTES)) return json({ success: false, message: 'This session is too big to save. Try a shorter file.' }, 413);
    body = JSON.parse(gzipped ? await gunzipText(buf, TRACK_UNZIPPED_MAX_BYTES) : new TextDecoder().decode(buf));
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  if (!body || typeof body !== 'object') return json({ success: false, message: 'Invalid request body' }, 400);
  var got = await getOwnTrackSession(request, env, String(body.id || ''));
  if (got.error) return got.error;
  var rec = got.rec;
  var oldBoard = trackBoardKey(rec);
  if (body.session && typeof body.session === 'object') {
    // A new type: the readings read again as that type. The member's own
    // details (privacy, conditions, tyres, temperature, notes) carry over.
    if (rec.street) return json({ success: false, message: 'Street runs can\'t change type.' }, 400);
    var next = cleanTrackSession(body.session, await getTrackLibrary(env));
    if (next.error) return json({ success: false, message: next.error }, 400);
    // A member never saves moved start or finish lines themselves: they send them for MT3UK to accept (a change of
    // type does not move the lines).
    // A change of layout puts the session on that layout's own official line, which is not a line the member moved.
    var toLayout = next.layoutId && next.layoutId !== rec.layoutId && sessionOnOfficialLayout(next, await getTrackLibrary(env));
    if (next.type === rec.type && !toLayout && trackLinesMoved(rec, next)) return json({ success: false, needsLineAccess: true, message: 'Moved lines are sent to MT3UK to approve. Use Edit the map on this session\'s page.' }, 403);
    if (next.type === 'drag' && !next.atVenue) next.unlisted = true;
    next.street = false;
    if (next.type === 'drag') delete next.outline;
    next.id = rec.id;
    next.owner = rec.owner;
    next.carId = rec.carId;
    next.createdAt = rec.createdAt;
    ['privacy', 'conditions', 'tyres', 'tyreMake', 'tyreModel', 'tyreWidth', 'tyreProfile', 'tyreRim', 'drive', 'temp', 'tempSource', 'weather', 'notes', 'publicNote', 'logger', 'hasSource', 'sourceBytes', 'readingsRefused', 'pads', 'padFrontMake', 'padFrontCompound', 'padRearMake', 'padRearCompound'].forEach(function (k) { if (rec[k] !== undefined) next[k] = rec[k]; });
    rec = next;
    delete body.privacy;
  }
  applyTrackEdits(rec, body);
  if (rec.street || rec.unlisted) rec.privacy = 'private';
  if (!(await putTrackSession(env, rec))) return json({ success: false, message: 'This session is too big to save. Try a shorter file.' }, 413);
  await putTrackIndexes(env, got.email, rec);
  if (oldBoard && oldBoard !== trackBoardKey(rec)) await refreshTrackBoard(env, oldBoard, rec.carId);
  await markHillTrack(env, rec, await getTrackLibrary(env));
  return json({ success: true, session: trackSummary(rec) });
}

// A session timed on the official start line (within 25 m) of the layout it is on.
function sessionOnOfficialLayout(s, library) {
  var v = (library.venues || []).find(function (x) { return x.id === s.venueId; });
  var l = v && (v.layouts || []).find(function (x) { return x.id === s.layoutId; });
  if (!l || !l.startLine || !s.startLine || s.startLine.length !== 2 || l.startLine.length !== 2) return false;
  var mid = function (a) { return [(a[0][0] + a[1][0]) / 2, (a[0][1] + a[1][1]) / 2]; };
  return trackDist(mid(s.startLine), mid(l.startLine)) <= 25;
}

// ---- Moving a saved session's start and finish lines ----
// A member never saves moved lines themselves. They press Request Edit Map on their session, the admin allows it
// for that one session (Line editing panel of admin.html), the member moves the lines on the map and sends the
// change, and nothing on the session changes until the admin accepts it (Undo throws it away). The admin then
// revokes the access. One KV key, read with get(): track-line-access = [{ id (session), email, name, note, at,
// status 'pending' | 'granted', grantedAt, proposal: { at, from: { startLine, finishLine, time }, to: { ... } } }].
// Accepting is done by the admin's browser: it works the time out again from the saved readings with the new
// lines (so a made-up time cannot be approved) and saves it through /track/admin/retime.
async function getLineAccess(env) {
  var list = await getJsonKey(env, 'track-line-access', []);
  return Array.isArray(list) ? list : [];
}
function trackSessionLabel(rec) {
  return (rec.venue || (rec.type === 'sprint' ? 'Sprint' : 'Track session')) + (rec.layout && rec.layout !== rec.venue ? ', ' + rec.layout : '');
}
function trackLinesMoved(a, b) {
  function moved(x, y) { return !!(x && y && x.length === 2 && y.length === 2 && (trackDist(x[0], y[0]) > 1 || trackDist(x[1], y[1]) > 1)); }
  return moved(a.startLine, b.startLine) || moved(a.finishLine, b.finishLine);
}
function trackLineText(l) { return l && l.length === 2 ? [l[0][0], l[0][1], l[1][0], l[1][1]].map(function (v) { return Math.round(v * 1e7) / 1e7; }).join(', ') : 'not set'; }
function trackTimeText(t) {
  if (!t) return 'no time';
  var cs = Math.floor(t * 100 + 1e-7), m = Math.floor(cs / 6000), r = (cs - m * 6000) / 100;
  return m + ':' + (r < 10 ? '0' : '') + r.toFixed(2);
}
async function emailAdminAboutLines(env, subject, text) {
  try { await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text), subject, '/track-admin.html'); } catch (e) { /* the request is kept either way */ }
}
async function emailMemberAboutLines(env, entry, subject, text) {
  if (!entry || !entry.email) return;
  try { await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, entry.email, rawEmail(MY_BUILDS_FROM_EMAIL, entry.email, subject, text))); } catch (e) { /* done either way */ }
}
async function handleTrackLinesStatus(request, env) {
  var got = await getOwnTrackSession(request, env, String(new URL(request.url).searchParams.get('id') || ''));
  if (got.error) return got.error;
  var entry = (await getLineAccess(env)).filter(function (x) { return x.id === got.rec.id; })[0];
  return json({ success: true, state: entry ? entry.status : 'none', proposal: entry && entry.proposal ? entry.proposal : null });
}
async function handleTrackLinesRequest(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body = {};
  try { body = await request.json(); } catch (e) { body = {}; }
  var got = await getOwnTrackSession(request, env, String(body.id || ''));
  if (got.error) return got.error;
  var rec = got.rec;
  if (rec.type !== 'sprint' && rec.type !== 'track') return json({ success: false, message: 'Only a sprint, hill climb or track day has start and finish lines.' }, 400);
  var list = await getLineAccess(env);
  var have = list.filter(function (x) { return x.id === rec.id; })[0];
  if (have) return json({ success: true, state: have.status });
  if (list.filter(function (x) { return x.email === accessEmail(email) && x.status === 'pending'; }).length >= 5) return json({ success: false, message: 'You already have requests waiting. We\'ll get to them soon.' }, 429);
  var name = (publicName(await getProfileRecord(env, email)) || '').slice(0, 60);
  list.unshift({ id: rec.id, email: accessEmail(email), name: name, note: trackText(body.note, 300), at: new Date().toISOString(), status: 'pending' });
  await env.VOTES.put('track-line-access', JSON.stringify(list.slice(0, 300)));
  await emailAdminAboutLines(env, 'Request to edit a map', subscriberLabel(name, email) + ' has asked to edit the start and finish lines on a session: ' + trackSessionLabel(rec) + ', ' + (rec.date || '') + '.\n\n' +
    (body.note ? 'Their note:\n' + trackText(body.note, 300) + '\n\n' : '') + 'Allow it, and revoke it when they are done, on the Line editing panel:\n' + MY_BUILDS_SITE_URL + '/track-admin.html#lines-' + rec.id + '\n\nThe session:\n' + LAPS_SITE_URL + '/track.html?s=' + rec.id);
  return json({ success: true, state: 'pending' });
}
// The member sends the lines they have moved. Nothing on the session changes: the admin accepts it or undoes it.
async function handleTrackLinesPropose(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var got = await getOwnTrackSession(request, env, String(body.id || ''));
  if (got.error) return got.error;
  var rec = got.rec, list = await getLineAccess(env);
  var entry = list.filter(function (x) { return x.id === rec.id && x.status === 'granted'; })[0];
  if (!entry) return json({ success: false, message: 'Ask MT3UK to let you edit this map first.' }, 403);
  var sprint = rec.type === 'sprint';
  var to = { startLine: trackLine(body.startLine), finishLine: sprint ? trackLine(body.finishLine) : null, time: trackNum(body.time, 0, 100000) };
  if (!to.startLine || (sprint && !to.finishLine)) return json({ success: false, message: sprint ? 'Both the start and the finish line are needed.' : 'The start line is needed.' }, 400);
  if (!trackLinesMoved({ startLine: rec.startLine, finishLine: rec.finishLine }, to) && rec.startLine) return json({ success: false, message: 'The lines have not moved.' }, 400);
  var from = { startLine: rec.startLine || null, finishLine: rec.finishLine || null, time: rec.bestTime || null };
  // The pictures the member's browser drew, if they arrived: the old lines and the new ones.
  var pics = [];
  for (var w = 0; w < 2; w++) {
    var which = w ? 'after' : 'before', bytes = await env.VOTES.get(lineImageKey(rec.id, which), 'arrayBuffer');
    if (bytes) { var u8 = new Uint8Array(bytes), type = lineImageType(u8); if (type) pics.push({ which: which, cid: which + '-' + rec.id.slice(0, 8) + '@mt3uk.com', type: type, name: which + (type === 'image/png' ? '.png' : '.jpg'), bytes: u8 }); }
  }
  entry.proposal = { at: new Date().toISOString(), from: from, to: to, images: { before: pics.some(function (x) { return x.which === 'before'; }), after: pics.some(function (x) { return x.which === 'after'; }) } };
  var label = trackSessionLabel(rec) + ', ' + (rec.date || ''), who = subscriberLabel(entry.name, email);
  var requestUrl = MY_BUILDS_SITE_URL + '/track-admin.html#lines-' + rec.id, sessionUrl = LAPS_SITE_URL + '/track.html?s=' + rec.id;
  var text = 'AWAITING YOUR APPROVAL\n\n' + who + ' has moved the lines on ' + label + '. Nothing has changed yet: accept it or deny it.\n\n' +
    'Start line\n  from: ' + trackLineText(from.startLine) + '\n  to:   ' + trackLineText(to.startLine) + '\n' + (sprint ? 'Finish line\n  from: ' + trackLineText(from.finishLine) + '\n  to:   ' + trackLineText(to.finishLine) + '\n' : '') +
    'Time\n  from: ' + trackTimeText(from.time) + '\n  to:   ' + trackTimeText(to.time) + ' (their figure, worked out again when you accept)\n\n' +
    (pics.length ? 'The old and new lines are pictured in the HTML version of this email, and on the panel.\n\n' : '') +
    'Accept it or undo it on the Line editing panel:\n' + requestUrl + '\n\nThe session:\n' + sessionUrl;
  var subject = 'Map edit awaiting your approval: ' + label;
  var sent = false;
  try {
    var td = 'style="padding:4px 10px;border-bottom:1px solid #e3e6ec;font-family:Arial,sans-serif;font-size:14px"';
    var row = function (name, a2, b2) { return '<tr><td ' + td + '><b>' + name + '</b></td><td ' + td + '>' + htmlEscape(a2) + '</td><td ' + td + '>' + htmlEscape(b2) + '</td></tr>'; };
    var html = '<div style="font-family:Arial,sans-serif;font-size:15px;color:#16233d;max-width:640px">' +
      '<p style="margin:0 0 4px;font-size:12px;letter-spacing:.04em;color:#b8421f"><b>AWAITING YOUR APPROVAL</b></p>' +
      '<h2 style="margin:0 0 8px;font-size:18px">' + htmlEscape(label) + '</h2>' +
      '<p>' + htmlEscape(who) + ' has moved the ' + (sprint ? 'start and finish lines' : 'start line') + '. <b>Nothing has changed yet</b>: accept it or undo it.</p>' +
      '<table cellspacing="0" style="border-collapse:collapse;margin:8px 0"><tr><td ' + td + '></td><td ' + td + '><b>From</b></td><td ' + td + '><b>To</b></td></tr>' +
      row('Start line', trackLineText(from.startLine), trackLineText(to.startLine)) + (sprint ? row('Finish line', trackLineText(from.finishLine), trackLineText(to.finishLine)) : '') +
      row('Time', trackTimeText(from.time), trackTimeText(to.time) + ' (their figure)') + '</table>' +
      pics.map(function (x) { return '<p style="margin:12px 0 4px"><b>' + (x.which === 'before' ? 'Old lines' : 'New lines') + '</b></p><img src="cid:' + x.cid + '" alt="' + (x.which === 'before' ? 'The old lines on the map' : 'The new lines on the map') + '" style="max-width:100%;border:1px solid #e3e6ec;border-radius:6px">'; }).join('') +
      '<p style="margin:16px 0"><a href="' + requestUrl + '" style="background:#e8562a;color:#ffffff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:bold">Accept or undo</a></p>' +
      '<p style="font-size:13px;color:#6b7385">The time is worked out again from the saved readings when you accept. <a href="' + sessionUrl + '">Open the session</a></p></div>';
    await sendAdminEmail(env, rawEmailWithImages(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text, html, pics), subject, '/track-admin.html');
    sent = true;
  } catch (e) { /* the change is kept either way; the panel says if the email did not go */ }
  if (!sent) entry.proposal.emailFailed = true;
  await env.VOTES.put('track-line-access', JSON.stringify(list));
  return json({ success: true, state: 'granted', proposal: entry.proposal });
}
// ---- Renaming the track on a saved session ----
// A session at a track we do not list carries the name its member typed. The member cannot change it themselves:
// suggest a new name straight from their session (Send for approval, no permission step: the entry is made then, with
// status 'granted'), the admin is told (bell and email) and accepts or denies it on the Line editing panel, and either way
// the member is emailed and the entry is removed. (Older entries still waiting at 'pending' are allowed by sending a
// name, and the admin's Allow still works.) The request route below is no longer used by the page. One KV key,
// read with get(): track-rename-access = [{ id (session), email, name, note, at, status 'pending' | 'granted',
// grantedAt, proposal: { at, from, to } }]. A session at a listed track takes its name from the track list, so there
// the member asks to rename its layout (entry.target 'layout', with venueId and layoutId): accepting it renames the
// layout in the track list and on every saved session at it (names only, nothing is re-timed), a page of sessions at a
// time from the admin's browser ('apply'), because there can be many.
function findListedLayout(lib, venueId, layoutId) {
  var venue = ((lib && lib.venues) || []).filter(function (v) { return v.id === venueId; })[0];
  var layout = venue && (venue.layouts || []).filter(function (l) { return l.id === layoutId; })[0];
  return layout ? { venue: venue, layout: layout } : null;
}
async function getRenameAccess(env) {
  var list = await getJsonKey(env, 'track-rename-access', []);
  return Array.isArray(list) ? list : [];
}
async function handleTrackRenameStatus(request, env) {
  var got = await getOwnTrackSession(request, env, String(new URL(request.url).searchParams.get('id') || ''));
  if (got.error) return got.error;
  var entry = (await getRenameAccess(env)).filter(function (x) { return x.id === got.rec.id; })[0];
  return json({ success: true, state: entry ? entry.status : 'none', target: entry && entry.target ? entry.target : '', proposal: entry && entry.proposal ? entry.proposal : null });
}
async function handleTrackRenameRequest(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body = {};
  try { body = await request.json(); } catch (e) { body = {}; }
  var got = await getOwnTrackSession(request, env, String(body.id || ''));
  if (got.error) return got.error;
  var rec = got.rec;
  if (rec.street) return json({ success: false, message: 'Street runs cannot be renamed.' }, 400);
  var listed = null;
  if (rec.venueId) {
    listed = findListedLayout(await getTrackLibrary(env), rec.venueId, rec.layoutId);
    if (!listed) return json({ success: false, message: 'This session is at a listed track but not on a listed layout, so there is no layout name to change.' }, 400);
  }
  var list = await getRenameAccess(env);
  var have = list.filter(function (x) { return x.id === rec.id; })[0];
  if (have) return json({ success: true, state: have.status });
  if (list.filter(function (x) { return x.email === accessEmail(email) && x.status === 'pending'; }).length >= 5) return json({ success: false, message: 'You already have requests waiting. We\'ll get to them soon.' }, 429);
  var name = (publicName(await getProfileRecord(env, email)) || '').slice(0, 60);
  var fresh = { id: rec.id, email: accessEmail(email), name: name, note: trackText(body.note, 300), at: new Date().toISOString(), status: 'pending' };
  if (listed) { fresh.target = 'layout'; fresh.venueId = rec.venueId; fresh.layoutId = rec.layoutId; }
  list.unshift(fresh);
  await env.VOTES.put('track-rename-access', JSON.stringify(list.slice(0, 300)));
  await emailAdminAboutLines(env, listed ? 'Request to rename a layout' : 'Request to rename a track', subscriberLabel(name, email) + ' has asked to rename ' + (listed ? 'the layout "' + listed.layout.name + '" at ' + listed.venue.name + ' (it would change for everyone with a session there)' : 'the track') + ' from a session: ' + trackSessionLabel(rec) + ', ' + (rec.date || '') + '.\n\n' +
    (body.note ? 'Their note:\n' + trackText(body.note, 300) + '\n\n' : '') + 'Allow it on the Line editing panel:\n' + MY_BUILDS_SITE_URL + '/track-admin.html#lines-' + rec.id + '\n\nThe session:\n' + LAPS_SITE_URL + '/track.html?s=' + rec.id);
  return json({ success: true, state: 'pending', target: listed ? 'layout' : '' });
}
// The member sends the new name. Nothing on the session changes: the admin accepts it or undoes it.
async function handleTrackRenamePropose(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var got = await getOwnTrackSession(request, env, String(body.id || ''));
  if (got.error) return got.error;
  var rec = got.rec, list = await getRenameAccess(env);
  var entry = list.filter(function (x) { return x.id === rec.id; })[0];
  if (!entry) {
    // A new suggestion needs no permission: the entry is made now, for the layout when the session is at a listed track.
    if (rec.street) return json({ success: false, message: 'Street runs cannot be renamed.' }, 400);
    var listedNow = null;
    if (rec.venueId) {
      listedNow = findListedLayout(await getTrackLibrary(env), rec.venueId, rec.layoutId);
      if (!listedNow) return json({ success: false, message: 'This session is at a listed track but not on a listed layout, so there is no layout name to change.' }, 400);
    }
    if (list.filter(function (x) { return x.email === accessEmail(email) && x.proposal; }).length >= 5) return json({ success: false, message: 'You already have names waiting for approval. We\'ll get to them soon.' }, 429);
    var nowIso = new Date().toISOString();
    entry = { id: rec.id, email: accessEmail(email), name: (publicName(await getProfileRecord(env, email)) || '').slice(0, 60), note: '', at: nowIso, status: 'granted', grantedAt: nowIso };
    if (listedNow) { entry.target = 'layout'; entry.venueId = rec.venueId; entry.layoutId = rec.layoutId; }
    list.unshift(entry);
  } else if (entry.status !== 'granted') {
    entry.status = 'granted'; entry.grantedAt = new Date().toISOString();
  }
  var to = trackText(body.name, 60);
  if (entry.target === 'layout') {
    var cur = findListedLayout(await getTrackLibrary(env), entry.venueId, entry.layoutId);
    if (!cur) return json({ success: false, message: 'That layout is no longer in the track list. Ask MT3UK.' }, 400);
    if (!to) return json({ success: false, message: 'Enter the layout name.' }, 400);
    if (to === cur.layout.name) return json({ success: false, message: 'That is the name it already has.' }, 400);
    if ((cur.venue.layouts || []).some(function (l) { return l.id !== cur.layout.id && String(l.name || '').toLowerCase() === to.toLowerCase(); })) return json({ success: false, message: 'Another layout at ' + cur.venue.name + ' already has that name.' }, 400);
    entry.proposal = { at: new Date().toISOString(), from: cur.layout.name, to: to, target: 'layout' };
    var llabel = trackSessionLabel(rec) + ', ' + (rec.date || ''), lurl = MY_BUILDS_SITE_URL + '/track-admin.html#lines-' + rec.id;
    await emailAdminAboutLines(env, 'Layout rename awaiting your approval: ' + cur.venue.name, 'AWAITING YOUR APPROVAL\n\n' + subscriberLabel(entry.name, email) + ' wants to rename a layout at ' + cur.venue.name + ' (from the session ' + llabel + '). Nothing has changed yet. If you accept it, the layout is renamed in the track list and on every saved session at it, for everyone.\n\n' +
      'Layout name\n  from: ' + cur.layout.name + '\n  to:   ' + to + '\n\nAccept it or deny it on the Line editing panel:\n' + lurl + '\n\nThe session:\n' + LAPS_SITE_URL + '/track.html?s=' + rec.id);
    await env.VOTES.put('track-rename-access', JSON.stringify(list.slice(0, 300)));
    return json({ success: true, state: 'granted', proposal: entry.proposal });
  }
  if (rec.venueId) return json({ success: false, message: 'This session is at a listed track, so its name comes from the track list.' }, 400);
  if (!to) return json({ success: false, message: 'Enter the track name.' }, 400);
  if (to === (rec.venue || '')) return json({ success: false, message: 'That is the name it already has.' }, 400);
  entry.proposal = { at: new Date().toISOString(), from: rec.venue || '', to: to };
  var label = trackSessionLabel(rec) + ', ' + (rec.date || ''), requestUrl = MY_BUILDS_SITE_URL + '/track-admin.html#lines-' + rec.id;
  await emailAdminAboutLines(env, 'Track rename awaiting your approval: ' + label, 'AWAITING YOUR APPROVAL\n\n' + subscriberLabel(entry.name, email) + ' wants to rename the track on ' + label + '. Nothing has changed yet: accept it or undo it.\n\n' +
    'Track name\n  from: ' + (rec.venue || 'none') + '\n  to:   ' + to + '\n\nAccept it or deny it on the Line editing panel:\n' + requestUrl + '\n\nThe session:\n' + LAPS_SITE_URL + '/track.html?s=' + rec.id);
  await env.VOTES.put('track-rename-access', JSON.stringify(list.slice(0, 300)));
  return json({ success: true, state: 'granted', proposal: entry.proposal });
}
// A layout renamed: the name on a session's summary in its owner's list and in its car's shared list. Board entries do
// not carry a layout name, so no board is rebuilt.
async function renameLayoutInIndexes(env, rec) {
  var keys = ['track-index:' + rec.owner, 'track-public:' + rec.carId];
  for (var i = 0; i < keys.length; i++) {
    var list = await getJsonKey(env, keys[i], []), changed = false;
    list.forEach(function (x) { if (x.id === rec.id && x.layout !== rec.layout) { x.layout = rec.layout; changed = true; } });
    if (changed) await env.VOTES.put(keys[i], JSON.stringify(list));
  }
}
// The admin's side of a rename (the same route as the line edits, with kind 'rename'). Accepting changes the session.
async function handleTrackRenameAdmin(request, env, body) {
  var list = await getRenameAccess(env);
  var entry = list.filter(function (x) { return x.id === String(body.id || ''); })[0];
  if (!entry) return json({ success: false, message: 'Request not found' }, 404);
  var action = String(body.action || ''), url = LAPS_SITE_URL + '/track.html?s=' + entry.id;
  if (action === 'grant') {
    if (entry.status === 'granted') return json({ success: true });
    entry.status = 'granted'; entry.grantedAt = new Date().toISOString();
    if (body.notify !== false) {
      if (entry.target === 'layout') await emailMemberAboutLines(env, entry, 'You can rename the layout on your session', 'Hello,\n\nYou can now suggest a new name for the layout your session is on. Open it, press "Request rename" under Layout name, enter the name and send it. The name only changes once MT3UK has approved it, and then it changes for everyone with a session on that layout.\n\n' + url);
      else await emailMemberAboutLines(env, entry, 'You can rename the track on your session', 'Hello,\n\nYou can now rename the track on your session. Open it, press "Rename the track", enter the name and send it. The name only changes once MT3UK has approved it.\n\n' + url);
    }
  } else if (action === 'undo') {
    if (!entry.proposal) return json({ success: false, message: 'There is no change waiting.' }, 400);
    // Denied: the member is told and the entry goes, so they can suggest another name.
    var thing = entry.target === 'layout' ? 'layout' : 'track';
    await emailMemberAboutLines(env, entry, 'Your ' + thing + ' name was not used', 'Hello,\n\nMT3UK did not use the ' + thing + ' name you suggested, so ' + (thing === 'layout' ? 'the layout is' : 'your session is') + ' as it was. You can suggest another name if you like:\n\n' + url);
    list = list.filter(function (x) { return x !== entry; });
  } else if (action === 'accepted' && entry.target === 'layout') {
    // Step one: the layout is renamed in the track list. The saved sessions follow in pages ('apply').
    if (!entry.proposal) return json({ success: false, message: 'There is no change waiting.' }, 400);
    var lib = await getTrackLibrary(env), cur = findListedLayout(lib, entry.venueId, entry.layoutId);
    if (!cur) return json({ success: false, message: 'That layout is no longer in the track list. Undo it.' }, 400);
    if (cur.layout.name !== entry.proposal.to) {
      if ((cur.venue.layouts || []).some(function (l) { return l.id !== cur.layout.id && String(l.name || '').toLowerCase() === entry.proposal.to.toLowerCase(); })) return json({ success: false, message: 'Another layout at ' + cur.venue.name + ' now has that name. Undo it.' }, 400);
      var renamed = cleanTrackVenue(Object.assign({}, cur.venue, { layouts: (cur.venue.layouts || []).map(function (l) { return l.id === cur.layout.id ? Object.assign({}, l, { name: entry.proposal.to }) : l; }) }));
      if (!renamed) return json({ success: false, message: 'Could not rename the layout.' }, 400);
      var extra = await getJsonKey(env, 'track-library', { venues: [] });
      var venuesNow = (extra.venues || []).filter(function (x) { return x.id !== renamed.id; });
      venuesNow.push(renamed);
      await env.VOTES.put('track-library', JSON.stringify({ venues: venuesNow }));
    }
    entry.proposal.applying = true;
    await env.VOTES.put('track-rename-access', JSON.stringify(list));
    return json({ success: true, more: true, cursor: '' });
  } else if (action === 'apply' && entry.target === 'layout') {
    // Step two, repeated by the admin's browser: one page of saved sessions at a time gets the new layout name.
    if (!entry.proposal || !entry.proposal.applying) return json({ success: false, message: 'Accept the rename first.' }, 400);
    var prefix = 'track-session:', page = await env.VOTES.list({ prefix: prefix, limit: 20, cursor: body.cursor || undefined }), changedNow = 0;
    for (var ki = 0; ki < page.keys.length; ki++) {
      var srec = await getTrackSession(env, page.keys[ki].name.slice(prefix.length));
      if (!srec || srec.venueId !== entry.venueId || srec.layoutId !== entry.layoutId || srec.layout === entry.proposal.to) continue;
      srec.layout = entry.proposal.to;
      if (!(await putTrackSession(env, srec))) continue;
      await renameLayoutInIndexes(env, srec);
      changedNow++;
    }
    if (!page.list_complete) return json({ success: true, done: false, cursor: page.cursor, changed: changedNow });
    list = list.filter(function (x) { return x !== entry; });
    await emailMemberAboutLines(env, entry, 'Your layout name was accepted', 'Hello,\n\nMT3UK accepted the layout name you suggested. It is changed in the track list and on every session at that layout:\n\n' + url);
    await env.VOTES.put('track-rename-access', JSON.stringify(list));
    return json({ success: true, done: true, changed: changedNow });
  } else if (action === 'accepted') {
    if (!entry.proposal) return json({ success: false, message: 'There is no change waiting.' }, 400);
    var rec = await getTrackSession(env, entry.id);
    if (!rec) return json({ success: false, message: 'That session has gone.' }, 404);
    if (rec.venueId) return json({ success: false, message: 'This session is now at a listed track, so its name comes from the track list. Undo it.' }, 400);
    rec.venue = entry.proposal.to;
    if (!(await putTrackSession(env, rec))) return json({ success: false, message: 'Could not save the session.' }, 413);
    await putTrackIndexesFor(env, rec.owner, rec);
    list = list.filter(function (x) { return x !== entry; });
    await emailMemberAboutLines(env, entry, 'Your track name was accepted', 'Hello,\n\nMT3UK accepted the track name you suggested. It is on your session now:\n\n' + url);
  } else if (action === 'revoke' || action === 'dismiss') {
    list = list.filter(function (x) { return x !== entry; });
  } else {
    return json({ success: false, message: 'Unknown action' }, 400);
  }
  await env.VOTES.put('track-rename-access', JSON.stringify(list));
  return json({ success: true });
}

// The before and after pictures of a change (drawn in the member's browser), kept in KV for a month at most and
// removed when the change is dealt with. JPEG or PNG, up to 1.5 MB.
var LINE_IMAGE_MAX = 1500000;
function lineImageKey(id, which) { return 'track-line-image:' + id + ':' + which; }
function lineImageType(bytes) {
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  return '';
}
async function dropLineImages(env, id) {
  await env.VOTES.delete(lineImageKey(id, 'before'));
  await env.VOTES.delete(lineImageKey(id, 'after'));
}
async function handleTrackLinesImage(request, env) {
  var params = new URL(request.url).searchParams, which = params.get('which');
  if (which !== 'before' && which !== 'after') return json({ success: false, message: 'Unknown picture' }, 400);
  var id = String(params.get('id') || '');
  if (request.method === 'GET') {
    // The admin looks at them on the Line editing panel.
    if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
    var stored = /^[a-f0-9]{8,40}$/.test(id) ? await env.VOTES.get(lineImageKey(id, which), 'arrayBuffer') : null;
    if (!stored) return json({ success: false, message: 'No picture' }, 404);
    return new Response(stored, { status: 200, headers: { 'Content-Type': lineImageType(new Uint8Array(stored)) || 'application/octet-stream', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
  }
  var got = await getOwnTrackSession(request, env, id);
  if (got.error) return got.error;
  var entry = (await getLineAccess(env)).filter(function (x) { return x.id === got.rec.id && x.status === 'granted'; })[0];
  if (!entry) return json({ success: false, message: 'Ask MT3UK to let you edit this map first.' }, 403);
  var buf = await request.arrayBuffer();
  if (buf.byteLength > LINE_IMAGE_MAX) return json({ success: false, message: 'That picture is too big.' }, 413);
  if (!lineImageType(new Uint8Array(buf))) return json({ success: false, message: 'That is not a picture.' }, 400);
  await env.VOTES.put(lineImageKey(got.rec.id, which), buf, { expirationTtl: 60 * 60 * 24 * 30 });
  return json({ success: true });
}
async function handleTrackLinesAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var list = await getLineAccess(env);
  if (request.method === 'GET') {
    // A few entries at most, each one get(): no list().
    var rows = await Promise.all(list.map(async function (x) {
      var rec = await getTrackSession(env, x.id);
      return { id: x.id, name: x.name || '', email: maskEmailForAdmin(x.email), note: x.note || '', at: x.at, status: x.status, grantedAt: x.grantedAt || '', proposal: x.proposal || null,
        what: rec ? trackSessionLabel(rec) + ', ' + (rec.date || '') : 'a session that has gone', type: rec ? rec.type : '', best: rec && rec.bestTime ? rec.bestTime : null };
    }));
    var renames = await Promise.all((await getRenameAccess(env)).map(async function (x) {
      var rec = await getTrackSession(env, x.id);
      return { kind: 'rename', target: x.target || '', id: x.id, name: x.name || '', email: maskEmailForAdmin(x.email), note: x.note || '', at: x.at, status: x.status, grantedAt: x.grantedAt || '', proposal: x.proposal || null,
        what: rec ? trackSessionLabel(rec) + ', ' + (rec.date || '') : 'a session that has gone', type: rec ? rec.type : '', current: rec ? (x.target === 'layout' ? rec.layout || '' : rec.venue || '') : '' };
    }));
    return json({ success: true, requests: rows.concat(renames) });
  }
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  if (body && body.kind === 'rename') return handleTrackRenameAdmin(request, env, body);
  var entry = list.filter(function (x) { return x.id === String(body.id || ''); })[0];
  if (!entry) return json({ success: false, message: 'Request not found' }, 404);
  var action = String(body.action || ''), url = LAPS_SITE_URL + '/track.html?s=' + entry.id;
  if (action === 'grant') {
    if (entry.status === 'granted') return json({ success: true });
    entry.status = 'granted'; entry.grantedAt = new Date().toISOString();
    if (body.notify !== false) await emailMemberAboutLines(env, entry, 'You can edit the map on your session', 'Hello,\n\nYou can now edit the start and finish lines on your session. Open it, press "Edit the map", move the lines, check the time and send the change. The map only changes once MT3UK has approved it.\n\n' + url);
  } else if (action === 'undo') {
    if (!entry.proposal) return json({ success: false, message: 'There is no change waiting.' }, 400);
    entry.proposal = null;
    await dropLineImages(env, entry.id);
    await emailMemberAboutLines(env, entry, 'Your map change was not used', 'Hello,\n\nMT3UK did not use the change you sent to the lines on your session, so it is as it was. You can send another if you like:\n\n' + url);
  } else if (action === 'accepted') {
    // The admin's browser has already saved the new timing through /track/admin/retime: this clears the change.
    if (!entry.proposal) return json({ success: false, message: 'There is no change waiting.' }, 400);
    entry.proposal = null;
    await dropLineImages(env, entry.id);
    await emailMemberAboutLines(env, entry, 'Your map change was accepted', 'Hello,\n\nMT3UK accepted the change you sent to the lines on your session. The new time is on it now:\n\n' + url);
  } else if (action === 'revoke' || action === 'dismiss') {
    list = list.filter(function (x) { return x !== entry; });
    await dropLineImages(env, entry.id);
  } else {
    return json({ success: false, message: 'Unknown action' }, 400);
  }
  await env.VOTES.put('track-line-access', JSON.stringify(list));
  return json({ success: true });
}

// The readings behind a session, kept (gzipped, owner only) so the member can
// change its type later. The page sends them just after saving; a session
// without them simply can't change type.
async function handleTrackSourceSave(request, env) {
  var got = await getOwnTrackSession(request, env, String(new URL(request.url).searchParams.get('id') || ''));
  if (got.error) return got.error;
  var buf = await request.arrayBuffer();
  if (!isGzip(buf)) return json({ success: false, message: 'Send the readings gzipped.' }, 400);
  if (buf.byteLength > TRACK_SOURCE_MAX_BYTES) return await refuseTrackSource(env, got, buf.byteLength, 'Those readings are too big to keep (' + (buf.byteLength / 1e6).toFixed(1) + ' MB zipped, the limit is ' + (TRACK_SOURCE_MAX_BYTES / 1e6) + ' MB).');
  var src;
  try { src = JSON.parse(await gunzipText(buf, TRACK_SOURCE_UNZIPPED_MAX_BYTES)); } catch (e) {
    if (e && e.message === 'too big') return await refuseTrackSource(env, got, buf.byteLength, 'Those readings are too big to keep (over ' + (TRACK_SOURCE_UNZIPPED_MAX_BYTES / 1e6) + ' MB once unzipped).');
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  var rows = src && src.v === 1 && src.rd && typeof src.rd === 'object' && Array.isArray(src.p) ? src.p : null;
  if (rows && rows.length > TRACK_SOURCE_MAX_ROWS) return await refuseTrackSource(env, got, buf.byteLength, 'Those readings are too long to keep (' + rows.length + ' readings, the limit is ' + TRACK_SOURCE_MAX_ROWS + ').');
  if (!rows || rows.length < 10) return json({ success: false, message: 'Invalid readings' }, 400);
  var ends = [rows[0], rows[rows.length - 1]];
  if (!ends.every(function (r) { return Array.isArray(r) && r.length >= 3 && r.length <= 12 && isFinite(r[0]) && isFinite(r[1]) && isFinite(r[2]); })) return json({ success: false, message: 'Invalid readings' }, 400);
  await env.VOTES.put('track-source:' + got.rec.id, buf);
  // The size is kept on the session so the Usage panel can add up storage without reading the readings.
  if (!got.rec.hasSource || got.rec.readingsRefused || got.rec.sourceBytes !== buf.byteLength) { got.rec.hasSource = true; got.rec.sourceBytes = buf.byteLength; delete got.rec.readingsRefused; await putTrackSession(env, got.rec); }
  return json({ success: true });
}

// Readings that are over a limit are refused, and the session keeps a note of it (so the member is still told
// after a refresh) and the admin is emailed who tried it, with the size, so the limit can be looked at. The
// emails stop after three tries on one session.
var TRACK_SOURCE_MAX_ROWS = 400000;
async function refuseTrackSource(env, got, zippedBytes, message) {
  var rec = got.rec, tries = ((rec.readingsRefused && rec.readingsRefused.tries) || 0) + 1;
  rec.readingsRefused = { at: new Date().toISOString(), message: message, zippedMB: Math.round(zippedBytes / 1e5) / 10, tries: tries };
  await putTrackSession(env, rec);
  if (tries <= 3) {
    var name = (publicName(await getProfileRecord(env, got.email)) || '').slice(0, 60);
    await emailAdminAboutLines(env, 'Readings too big to keep', subscriberLabel(name, got.email) + ' tried to keep the readings of a session and they were refused.\n\n' +
      'Session: ' + trackSessionLabel(rec) + ', ' + (rec.date || '') + ' (' + (rec.type || '') + ')\n' +
      (rec.fileName ? 'File: ' + rec.fileName + '\n' : '') +
      'Why: ' + message + '\n' +
      'Attempt: ' + tries + (tries === 3 ? ' (no more emails about this session)' : '') + '\n\n' +
      'The limits are ' + (TRACK_SOURCE_MAX_BYTES / 1e6) + ' MB zipped, ' + (TRACK_SOURCE_UNZIPPED_MAX_BYTES / 1e6) + ' MB unzipped and ' + TRACK_SOURCE_MAX_ROWS + ' readings.\n\n' +
      'The session:\n' + LAPS_SITE_URL + '/track.html?s=' + rec.id);
  }
  return json({ success: false, message: message }, 413);
}

// Refresh a saved session's Track Mode figures from the car file again (the member picks the same files; the page
// reads them and sends only the summary). Replaces the session's carData and carSource, and each lap's own figures
// by lap number and file, and changes nothing else.
async function handleTrackCarUpdate(request, env) {
  var got = await getOwnTrackSession(request, env, String(new URL(request.url).searchParams.get('id') || ''));
  if (got.error) return got.error;
  var text = await request.text(), body;
  if (text.length > 400000) return json({ success: false, message: 'That is too big.' }, 413);
  try { body = JSON.parse(text); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var car = body && cleanCarData(body.carData);
  if (!car) return json({ success: false, message: 'There are no Track Mode figures in those files.' }, 400);
  var rec = got.rec;
  rec.carData = car;
  if (body.carSource && typeof body.carSource === 'object') {
    var cs = { name: trackText(body.carSource.name, 120) }, shift = trackNum(body.carSource.shift, -86400, 86400), match = trackNum(body.carSource.match, 0, 1);
    if (shift !== null) cs.shift = shift;
    if (match !== null) cs.match = match;
    if (body.carSource.speed) cs.speed = true;
    if (body.carSource.g) cs.g = true;
    rec.carSource = cs;
  } else delete rec.carSource;
  var byLap = {};
  (Array.isArray(body.laps) ? body.laps : []).slice(0, 300).forEach(function (l) {
    var lc = l && l.carData && typeof l.carData === 'object' ? cleanCarData(Object.assign({}, l.carData, { run: 1 }), true) : null;
    if (lc) { delete lc.run; if (Object.keys(lc).length) byLap[(trackNum(l.run, 1, 50) || 1) + ':' + trackNum(l.n, 1, 1000)] = lc; }
  });
  (rec.laps || []).forEach(function (l) {
    var lc = byLap[(l.run || 1) + ':' + l.n];
    if (lc) l.carData = lc; else delete l.carData;
  });
  if (!(await putTrackSession(env, rec))) return json({ success: false, message: 'This session is too big to save.' }, 413);
  // The shared lists carry the Track Mode figures for the boards and the Track Mode page, so they are written again.
  await putTrackIndexesFor(env, rec.owner, rec);
  return json({ success: true });
}

// Back out as the stored gzip, which the browser unzips (Content-Encoding).
async function handleTrackSourceGet(request, env) {
  var got = await getOwnTrackSession(request, env, String(new URL(request.url).searchParams.get('id') || ''));
  if (got.error) return got.error;
  var buf = await env.VOTES.get('track-source:' + got.rec.id, 'arrayBuffer');
  if (!buf) return json({ success: false, message: 'No readings were kept for this session.' }, 404);
  return new Response(buf, { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
}

async function handleTrackSessionDelete(request, env) {
  var got = await getOwnTrackSession(request, env, String(new URL(request.url).searchParams.get('id') || ''));
  if (got.error) return got.error;
  await env.VOTES.delete('track-session:' + got.rec.id);
  await env.VOTES.delete('track-source:' + got.rec.id);
  await putTrackIndexes(env, got.email, got.rec, true);
  await trackQuotaRefund(env, got.rec.owner, String(got.rec.date || ''));
  return json({ success: true });
}

async function handleTrackPublic(request, env) {
  var kindsOpen = await sprintsOpenForRequest(request, env);
  var carId = String(new URL(request.url).searchParams.get('car') || '');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(carId)) return json({ success: false, message: 'car is required' }, 400);
  var record = await getCarRecord(env, carId);
  if (!record) return json({ success: false, message: 'Not found' }, 404);
  var details = await getCarDetails(env, carId);
  var ownerEmail = await carOwnerEmail(env, record);
  var viewer = request.headers.get('X-Session-Token') ? await resolveSession(request, env) : null;
  var res = json({
    success: true,
    car: { id: carId, name: record.name || '', make: (details && details.make) || '', vehicleType: (details && details.vehicleType) || '', drive: carDrive(details, await getVehicleDrives(env)), model: (details && details.model) || '', version: (details && details.version) || '', year: (details && details.year) || '', weight: (details && details.weight) || '', pads: carPadsText(details), photo: (record.photos || [])[0] || '', owner: ownerEmail ? (publicName(await getProfileRecord(env, ownerEmail)) || 'MT3UK member') : '' },
    mine: !!viewer && viewer === ownerEmail,
    sessions: kindsOpen ? await getJsonKey(env, 'track-public:' + carId, []) : (await getJsonKey(env, 'track-public:' + carId, [])).filter(function (s) { return s.type !== 'sprint'; })
  });
  res.headers.set('Cache-Control', 'private, max-age=60');
  return res;
}

// A member's public profile, found from one of their cars: the name other members see, the cars they have shared Track
// sessions on, and those sessions, newest first. Only what is shared is sent (the track-public lists hold the shared
// sessions only): no email, no notes, no private sessions. A member who has chosen to hide their real name shows
// their nickname, or MT3UK member.
async function handleProfilePublic(request, env) {
  var carId = String(new URL(request.url).searchParams.get('car') || '');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(carId)) return json({ success: false, message: 'car is required' }, 400);
  var record = await getCarRecord(env, carId);
  if (!record) return json({ success: false, message: 'Not found' }, 404);
  var email = await carOwnerEmail(env, record);
  if (!email) return json({ success: false, message: 'Not found' }, 404);
  var profile = (await getProfileRecord(env, email)) || {};
  var name = (profile.hideRealName ? profile.nickname || '' : publicName(profile)) || 'MT3UK member';
  var index = await getJsonKey(env, 'track-index:' + (await ownerKey(email)), []);
  var carIds = [];
  index.forEach(function (s) { if (s.carId && carIds.indexOf(s.carId) === -1) carIds.push(s.carId); });
  var lists = await Promise.all(carIds.slice(0, 30).map(function (id) { return getJsonKey(env, 'track-public:' + id, []); }));
  var sessions = [], shownCars = [];
  lists.forEach(function (list, i) {
    if (!list.length) return;
    shownCars.push(carIds[i]);
    sessions = sessions.concat(list);
  });
  sessions.sort(function (a, b) { return (b.date + b.time) < (a.date + a.time) ? -1 : 1; });
  var cars = await Promise.all(shownCars.map(async function (id) {
    var r = await getCarRecord(env, id), d = await getCarDetails(env, id);
    return { id: id, name: (r && r.name) || '', make: (d && d.make) || '', model: (d && d.model) || '', year: (d && d.year) || '' };
  }));
  var res = json({
    success: true,
    member: { name: name },
    cars: cars,
    sessions: sessions.slice(0, 60).map(function (s) {
      return { id: s.id, carId: s.carId, type: s.type || '', venue: s.venue || '', layout: s.layout || '', organizer: s.organizer || '', date: s.date || '', time: s.time || '', bestTime: s.bestTime || 0, quarter: s.quarter || 0, s60: s.s60 || 0, runs: s.runs || 0, laps: s.laps || 0, conditions: s.conditions || '', tyres: s.tyres || '' };
    })
  });
  res.headers.set('Cache-Control', 'private, max-age=60');
  return res;
}

// Best shared lap per track for a car (Gallery and My Garage), one get.
async function trackBestsForCar(env, carId) {
  if (!carId) return [];
  var shared = await getJsonKey(env, 'track-public:' + carId, []);
  var best = {};
  shared.forEach(function (s) {
    var k = s.type === 'drag' ? 'drag:' + (s.venueId || s.venue) : s.type + ':' + (s.venueId || s.venue) + ':' + (s.layoutId || '');
    var score = trackScore(s);
    if (!score) return;
    if (!best[k] || score < trackScore(best[k])) best[k] = s;
  });
  return Object.keys(best).map(function (k) {
    var s = best[k];
    return { type: s.type, venue: s.venue, layout: s.layout || '', venueId: s.venueId, layoutId: s.layoutId, date: s.date, bestTime: s.bestTime, quarter: s.quarter, quarterSpeed: s.quarterSpeed, id: s.id };
  });
}

async function handleTrackBoard(request, env, drag) {
  if (drag === 'sprint' && !(await sprintsOpenForRequest(request, env))) return json({ success: false, message: 'Not found' }, 404);
  var params = new URL(request.url).searchParams;
  var venue = trackId(params.get('venue')), layout = trackId(params.get('layout'));
  if (!venue || (drag !== true && !layout)) return json({ success: false, message: 'venue is required' }, 400);
  var key = drag === 'sprint' ? 'sprint-board:' + venue + ':' + layout : drag ? 'drag-board:' + venue : 'track-board:' + venue + ':' + layout;
  var res = json({ success: true, entries: oneRowPerMember(await getJsonKey(env, key, [])) });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}

// The tyre makes and models: data/tyres.json is the starting list and the
// admin's changes (the Tyres panel on admin.html) sit on top of it in one KV key.
// Everything is read with get() only.
var TYRE_LIBRARY_KEY = 'tyre-library';
var TYRE_CATEGORIES = ['Road', 'Performance road', 'Track day', 'Semi-slick', 'R-compound', 'All-season', 'Winter'];

function cleanTyreSizes(list, lo, hi) {
  var out = [];
  (Array.isArray(list) ? list : []).slice(0, 80).forEach(function (v) {
    var n = trackNum(v, lo, hi);
    if (n !== null && out.indexOf(Math.round(n)) === -1) out.push(Math.round(n));
  });
  return out.sort(function (a, b) { return a - b; });
}

function cleanTyreLibrary(input) {
  input = input && typeof input === 'object' ? input : {};
  var seen = {}, makes = [];
  (Array.isArray(input.makes) ? input.makes : []).slice(0, 300).forEach(function (m) {
    var name = trackText(m && m.name, 40);
    if (!name || seen[name.toLowerCase()]) return;
    seen[name.toLowerCase()] = true;
    if (m.removed) { makes.push({ name: name, removed: true }); return; }
    var models = [], have = {};
    (Array.isArray(m.models) ? m.models : []).slice(0, 400).forEach(function (md) {
      var t = trackText(md, 60);
      if (t && !have[t.toLowerCase()]) { have[t.toLowerCase()] = true; models.push(t); }
    });
    makes.push({ name: name, models: models });
  });
  var out = { makes: makes };
  // What the maker publishes about each model, by "Make|Model": category, the UK/EU label's wet grip and rolling
  // resistance (A to E) and noise (dB), EV rated, and notes.
  var info = {}, n = 0;
  Object.keys(input.info && typeof input.info === 'object' ? input.info : {}).forEach(function (k) {
    if (n >= 3000) return;
    var key = trackText(k, 110), v = input.info[k];
    if (!key || key.indexOf('|') < 1 || !v || typeof v !== 'object') return;
    var o = {};
    if (TYRE_CATEGORIES.indexOf(v.category) !== -1) o.category = v.category;
    if (/^[A-E]$/.test(v.wetGrip || '')) o.wetGrip = v.wetGrip;
    if (/^[A-E]$/.test(v.rolling || '')) o.rolling = v.rolling;
    var dB = trackNum(v.noise, 50, 90);
    if (dB !== null) o.noise = Math.round(dB);
    if (v.ev === true) o.ev = true;
    var notes = trackText(v.notes, 200);
    if (notes) o.notes = notes;
    if (Object.keys(o).length) { info[key] = o; n++; }
  });
  if (n) out.info = info;
  var w = cleanTyreSizes(input.widths, 100, 500), p = cleanTyreSizes(input.profiles, 15, 100), r = cleanTyreSizes(input.rims, 10, 30);
  if (w.length) out.widths = w;
  if (p.length) out.profiles = p;
  if (r.length) out.rims = r;
  return out;
}

async function handleTyresPublic(request, env) {
  var res = json({ success: true, extra: await getJsonKey(env, TYRE_LIBRARY_KEY, {}) });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}

async function handleTyresAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, extra: await getJsonKey(env, TYRE_LIBRARY_KEY, {}) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var library = cleanTyreLibrary(body && body.library);
  await env.VOTES.put(TYRE_LIBRARY_KEY, JSON.stringify(library));
  return json({ success: true, extra: library });
}

// Brake pads: data/pads.json is the starting list (makes and their compounds, with what each maker publishes) and
// the admin's changes (the Brake pads panel of track-admin.html) sit on top of it in one KV key, as for tyres.
// Everything is read with get() only.
var PAD_LIBRARY_KEY = 'pad-library';
var PAD_USES = ['Road', 'Fast road', 'Track day', 'Endurance', 'Race'];
function cleanPadCompound(c) {
  var name = trackText(c && c.name, 40);
  if (!name) return null;
  var o = { name: name };
  if (PAD_USES.indexOf(c.use) !== -1) o.use = c.use;
  var mu = trackText(c.mu, 20);
  if (mu) o.mu = mu;
  var lo = trackNum(c.tempMin, 0, 1500), hi = trackNum(c.tempMax, 0, 1500);
  if (lo !== null) o.tempMin = Math.round(lo);
  if (hi !== null) o.tempMax = Math.round(hi);
  var notes = trackText(c.notes, 200);
  if (notes) o.notes = notes;
  return o;
}
function cleanPadLibrary(input) {
  input = input && typeof input === 'object' ? input : {};
  var seen = {}, makes = [];
  (Array.isArray(input.makes) ? input.makes : []).slice(0, 200).forEach(function (m) {
    var name = trackText(m && m.name, 40);
    if (!name || seen[name.toLowerCase()]) return;
    seen[name.toLowerCase()] = true;
    if (m.removed) { makes.push({ name: name, removed: true }); return; }
    var compounds = [], have = {};
    (Array.isArray(m.compounds) ? m.compounds : []).slice(0, 100).forEach(function (c) {
      var o = cleanPadCompound(c);
      if (o && !have[o.name.toLowerCase()]) { have[o.name.toLowerCase()] = true; compounds.push(o); }
    });
    makes.push({ name: name, compounds: compounds });
  });
  return { makes: makes };
}
async function handlePadsPublic(request, env) {
  var res = json({ success: true, extra: await getJsonKey(env, PAD_LIBRARY_KEY, {}) });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}
async function handlePadsAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, extra: await getJsonKey(env, PAD_LIBRARY_KEY, {}) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var library = cleanPadLibrary(body && body.library);
  await env.VOTES.put(PAD_LIBRARY_KEY, JSON.stringify(library));
  return json({ success: true, extra: library });
}

// The vehicle makes and models: data/vehicles.json is the starting list and the admin's changes (the Vehicles
// panel on admin.html) sit on top of it in one KV key, as for tyres. Everything is read with get() only.
// A make has a type, car or bike (BMW and Honda are both), and its models.
var VEHICLE_LIBRARY_KEY = 'vehicle-library';

function cleanVehicleLibrary(input) {
  input = input && typeof input === 'object' ? input : {};
  var seen = {}, makes = [];
  (Array.isArray(input.makes) ? input.makes : []).slice(0, 600).forEach(function (m) {
    var name = trackText(m && m.name, 40);
    var type = m && VEHICLE_TYPES.indexOf(m.type) !== -1 ? m.type : 'car';
    if (!name || seen[type + '|' + name.toLowerCase()]) return;
    seen[type + '|' + name.toLowerCase()] = true;
    if (m.removed) { makes.push({ name: name, type: type, removed: true }); return; }
    var models = [], have = {};
    (Array.isArray(m.models) ? m.models : []).slice(0, 400).forEach(function (md) {
      var t = trackText(md, 60);
      if (t && !have[t.toLowerCase()]) { have[t.toLowerCase()] = true; models.push(t); }
    });
    // Each model's variants (versions), offered in My Garage's Version box.
    var versions = {}, vsrc = m.versions && typeof m.versions === 'object' ? m.versions : {};
    Object.keys(vsrc).slice(0, 400).forEach(function (md) {
      var mk = trackText(md, 60), list = [], seenV = {};
      if (!mk || !have[mk.toLowerCase()]) return;
      (Array.isArray(vsrc[md]) ? vsrc[md] : []).slice(0, 60).forEach(function (v) {
        var t = trackText(v, 60);
        if (t && !seenV[t.toLowerCase()]) { seenV[t.toLowerCase()] = true; list.push(t); }
      });
      if (list.length) versions[mk] = list;
    });
    // Each model's Version box rule: required (must be picked) and free (anything can be typed). Only a model
    // with a rule set is kept.
    var versionRules = {}, rsrc = m.versionRules && typeof m.versionRules === 'object' ? m.versionRules : {};
    Object.keys(rsrc).slice(0, 400).forEach(function (md) {
      var mk = trackText(md, 60), rule = rsrc[md] && typeof rsrc[md] === 'object' ? rsrc[md] : {};
      if (!mk || !have[mk.toLowerCase()]) return;
      var out = {};
      if (rule.required === true) out.required = true;
      if (rule.free === true) out.free = true;
      if (Object.keys(out).length) versionRules[mk] = out;
    });
    var entry = { name: name, type: type, models: models, versions: versions };
    if (m.versionRules && typeof m.versionRules === 'object') entry.versionRules = versionRules;
    makes.push(entry);
  });
  // The driven wheels by model ('kia|ev6': 'RWD'), set on the Vehicles panel through /track/admin/drive.
  var drives = {}, src = input.drives && typeof input.drives === 'object' ? input.drives : {};
  Object.keys(src).slice(0, 600).forEach(function (k) {
    var kk = String(k).trim().toLowerCase().slice(0, 100);
    // 'make|model' is a model's default, 'make|model|version' one variant's own.
    if (/^[^|]+\|[^|]+(\|[^|]+)?$/.test(kk) && DRIVES.indexOf(src[k]) !== -1) drives[kk] = src[k];
  });
  // Makes hidden from members (still on the Vehicles panel, with their models and variants): { name, type } each.
  var hiddenMakes = [], hseen = {};
  (Array.isArray(input.hiddenMakes) ? input.hiddenMakes : []).slice(0, 600).forEach(function (h) {
    var hn = trackText(h && h.name, 40), ht = h && VEHICLE_TYPES.indexOf(h.type) !== -1 ? h.type : 'car';
    if (!hn || hseen[ht + '|' + hn.toLowerCase()]) return;
    hseen[ht + '|' + hn.toLowerCase()] = true;
    hiddenMakes.push({ name: hn, type: ht });
  });
  // Kerb weights in kg (the maker's figure), set in a make's Edit form: 'make|model' for a model, 'make|model|version'
  // for a variant that differs. Compare tyres and Compare pads group cars by them.
  var weights = {}, wsrc = input.weights && typeof input.weights === 'object' ? input.weights : {};
  Object.keys(wsrc).slice(0, 3000).forEach(function (k) {
    var kk = String(k).trim().toLowerCase().slice(0, 100), n = trackNum(wsrc[k], 300, 4000);
    if (/^[^|]+\|[^|]+(\|[^|]+)?$/.test(kk) && n !== null) weights[kk] = Math.round(n);
  });
  return { makes: makes, drives: drives, weights: weights, hiddenMakes: hiddenMakes };
}

async function handleVehiclesPublic(request, env) {
  var res = json({ success: true, extra: await getJsonKey(env, VEHICLE_LIBRARY_KEY, {}) });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}

async function handleVehiclesAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, extra: await getJsonKey(env, VEHICLE_LIBRARY_KEY, {}) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var library = cleanVehicleLibrary(body && body.library);
  var existing = cleanVehicleLibrary(await getJsonKey(env, VEHICLE_LIBRARY_KEY, {})), before = existing.drives;
  // A page that does not know the driven wheels by model, or the hidden makes, must not wipe them.
  if (!(body && body.library && body.library.drives)) library.drives = before;
  if (!(body && body.library && body.library.hiddenMakes)) library.hiddenMakes = existing.hiddenMakes;
  if (!(body && body.library && body.library.weights)) library.weights = existing.weights;
  await env.VOTES.put(VEHICLE_LIBRARY_KEY, JSON.stringify(library));
  // A driven-wheels value that changed (a variant's, set in the make's Edit form) re-stamps the vehicles it
  // reaches: their sessions and leaderboard rows (admin route, so the full listing is fine).
  var changed = {}, any = false;
  Object.keys(library.drives).concat(Object.keys(before)).forEach(function (k) { if (library.drives[k] !== before[k]) { changed[k] = true; any = true; } });
  var restamped = any ? await restampDriveKeys(env, changed) : { vehicles: 0, stamped: 0, boards: 0 };
  return json({ success: true, extra: library, restamped: restamped });
}
// Re-stamps the vehicles with sessions whose model or variant key is in `changed` (and whose wheels were not
// set by hand): their sessions' driven wheels and their leaderboard rows.
async function restampDriveKeys(env, changed) {
  var all = await trackDriveVehicles(env), out = { vehicles: 0, stamped: 0, boards: 0 };
  for (var a = 0; a < all.length; a++) {
    var d0 = all[a].details;
    if (d0.vehicleType === 'bike' || DRIVES.indexOf(d0.drive) !== -1) continue;
    var p = driveParts(d0), k2 = p.make + '|' + p.model;
    if (!changed[k2] && !(p.ver && changed[k2 + '|' + p.ver])) continue;
    out.vehicles++;
    out.stamped += await stampCarDrive(env, all[a].carId, true);
    out.boards += await refreshCarBoards(env, all[a].carId);
  }
  return out;
}

// ---------- Track Sessions welcome text ----------
// The card a visitor who is not signed in sees on track.html (heading, intro and tick list), editable on the
// Welcome text panel of admin.html. One KV key (track-copy), read with get(); empty means the page's built-in text.
var TRACK_COPY_KEY = 'track-copy';
function cleanTrackCopy(body) {
  var out = {}, heading = trackText(body && body.heading, 80), intro = trackText(body && body.intro, 600);
  if (heading) out.heading = heading;
  if (intro) out.intro = intro;
  var bullets = Array.isArray(body && body.bullets) ? body.bullets : String((body && body.bullets) || '').split(/\r?\n/);
  bullets = bullets.map(function (b) { return trackText(b, 120); }).filter(Boolean).slice(0, 8);
  if (bullets.length) out.bullets = bullets;
  // The tip on Sessions and the Leaderboard (js/laps-tip.js): its heading and text, or hidden.
  var tipHeading = trackText(body && body.tipHeading, 80), tipText = trackText(body && body.tipText, 400);
  if (tipHeading) out.tipHeading = tipHeading;
  if (tipText) out.tipText = tipText;
  if (body && body.tipOff === true) out.tipOff = true;
  // The early preview note on the Laps strips and the Leaderboard (js/laps-strip.js): one for a visitor who is
  // signed out, one for a member who has not asked, one for a member waiting.
  ['previewOut', 'previewNone', 'previewPending'].forEach(function (k) {
    var v = trackText(body && body[k], 300);
    if (v) out[k] = v;
  });
  return out;
}
async function handleTrackCopyPublic(request, env) {
  var res = json({ success: true, copy: await getJsonKey(env, TRACK_COPY_KEY, {}) });
  res.headers.set('Cache-Control', 'public, max-age=120');
  return res;
}
async function handleTrackCopyAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, copy: await getJsonKey(env, TRACK_COPY_KEY, {}) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var copy = body && body.reset ? {} : cleanTrackCopy(body);
  if (Object.keys(copy).length) await env.VOTES.put(TRACK_COPY_KEY, JSON.stringify(copy));
  else await env.VOTES.delete(TRACK_COPY_KEY);
  return json({ success: true, copy: copy });
}

// ---------- Laps announcement ----------
// One line the admin writes on the Announcement panel of track-admin.html, shown at the top of a member's Sessions
// until they close it (a new announcement shows again). One KV key (laps-news), read with get(): { id, text, link,
// linkText, on }. The id changes when the words or the link change, so members who closed the last one see it.
var LAPS_NEWS_KEY = 'laps-news';
function cleanLapsNews(body, old) {
  var text = trackText(body && body.text, 200), linkText = trackText(body && body.linkText, 40);
  var link = String((body && body.link) || '').trim().slice(0, 300);
  if (link && !/^(https:\/\/|[a-z0-9][a-z0-9._-]*\.html([?#][^\s<>"]*)?$)/i.test(link)) link = '';
  var out = { text: text, link: link, linkText: link ? (linkText || 'Find out more') : '', on: !!(body && body.on) && !!text };
  var same = old && old.text === out.text && old.link === out.link && old.linkText === out.linkText;
  out.id = same && old.id ? old.id : (text ? String(Date.now()) : '');
  return out;
}
// The Shop list and the homepage's Offers and Shop cards (admin.html, Shop panel). One KV key for the product list the admin
// keeps (the file data/shop-products.json is the starting list), and one for the cards: the highlights, the offer and the
// placeholder shown while there is no offer. An offer keeps a copy of the items it lists, so the card never looks them up.
var SHOP_PRODUCTS_KEY = 'shop-products';
var SHOP_HOME_KEY = 'shop-home';
function shopUrl(u) {
  var s = String(u || '').trim();
  return /^(https:\/\/|shop\.html)/.test(s) ? s.slice(0, 300) : '';
}
function shopDate(v) {
  var s = String(v || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}
function shopId(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}
function cleanShopProducts(list) {
  return (Array.isArray(list) ? list : []).map(function (p) {
    var id = shopId((p && (p.id || p.name)) || ''), name = String((p && p.name) || '').trim().slice(0, 120);
    if (!id || !name) return null;
    return { id: id, name: name, url: shopUrl(p.url), line: String(p.line || '').trim().slice(0, 160) };
  }).filter(Boolean).slice(0, 300);
}
function cleanShopOffer(o) {
  if (!o || typeof o !== 'object') return null;
  var items = (Array.isArray(o.items) ? o.items : []).map(function (it) {
    var id = shopId(it && (it.id || it.name)), name = String((it && it.name) || '').trim().slice(0, 120);
    return id && name ? { id: id, name: name, url: shopUrl(it.url) } : null;
  }).filter(Boolean).slice(0, 20);
  return {
    on: !!o.on,
    heading: String(o.heading || '').trim().slice(0, 80),
    percent: Math.max(0, Math.min(100, parseInt(o.percent, 10) || 0)),
    text: String(o.text || '').trim().slice(0, 240),
    start: shopDate(o.start),
    end: shopDate(o.end),
    items: items
  };
}
// The price of each product, from the same catalogue the Shop reads (shown on the homepage offer): '£125', '£29.99'.
async function shopPrices(env) {
  try {
    var out = {};
    (await loadShopCatalogue(env)).forEach(function (p) {
      var prices = (p.variants || []).map(function (v) { return parseFloat(v.price); }).filter(function (n) { return !isNaN(n); });
      if (prices.length) out[p.handle] = '£' + (Math.min.apply(null, prices) % 1 === 0 ? String(Math.min.apply(null, prices)) : Math.min.apply(null, prices).toFixed(2));
    });
    return out;
  } catch (e) { return {}; }
}
function cleanShopHome(h, old) {
  var src = h && typeof h === 'object' ? h : {};
  var base = old && typeof old === 'object' ? old : {};
  return {
    highlights: Array.isArray(src.highlights) ? src.highlights.map(function (x) { return String(x || '').trim().slice(0, 140); }).filter(Boolean).slice(0, 12) : (base.highlights || []),
    placeholder: 'placeholder' in src ? String(src.placeholder || '').trim().slice(0, 240) : (base.placeholder || ''),
    // An offer line shown beside the Shop pill on the homepage card; blank shows the pill alone.
    tag: 'tag' in src ? String(src.tag || '').trim().slice(0, 60) : (base.tag || ''),
    offer: 'offer' in src ? cleanShopOffer(src.offer) : (base.offer || null)
  };
}
// The offer is live only while it is switched on and today is inside its dates (UK date, read as the day in ISO form).
function shopOfferLive(offer, today) {
  return !!offer && offer.on && (!offer.start || today >= offer.start) && (!offer.end || today <= offer.end);
}
// The homepage hero's layout on desktop, placed by hand in the editor (index.html?layout=edit). One KV key: the frame's
// height and each card's left, top, width and text size (zoom), in pixels and as a number. Phone keeps its own layout.
var HOME_LAYOUT_KEY = 'home-layout';
var HOME_LAYOUT_ITEMS = ['latest', 'laps', 'next', 'join', 'offer', 'shop', 'note', 'stats'];
function cleanHomeLayout(l) {
  var out = { desk: null };
  var d = l && l.desk;
  if (!d || typeof d !== 'object') return out;
  var H = Math.max(200, Math.min(2000, Math.round(Number(d.H) || 0)));
  var items = {};
  HOME_LAYOUT_ITEMS.forEach(function (id) {
    var p = d.items && d.items[id];
    if (!p || typeof p !== 'object') return;
    items[id] = {
      x: Math.max(-200, Math.min(2000, Math.round(Number(p.x) || 0))),
      y: Math.max(-60, Math.min(2000, Math.round(Number(p.y) || 0))),
      w: Math.max(120, Math.min(1200, Math.round(Number(p.w) || 300))),
      z: Math.max(0.5, Math.min(2, Math.round((Number(p.z) || 1) * 100) / 100))
    };
  });
  if (H) out.desk = { H: H, items: items };
  return out;
}
async function handleHomeLayoutPublic(env) {
  var l = await getJsonKey(env, HOME_LAYOUT_KEY, {});
  var res = json({ success: true, layout: l && l.desk ? l : { desk: null } });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}
async function handleHomeLayoutAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, layout: await getJsonKey(env, HOME_LAYOUT_KEY, { desk: null }) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var layout = cleanHomeLayout(body && body.layout);
  if (!layout.desk) { await env.VOTES.delete(HOME_LAYOUT_KEY); return json({ success: true, layout: { desk: null } }); }
  await env.VOTES.put(HOME_LAYOUT_KEY, JSON.stringify(layout));
  return json({ success: true, layout: layout });
}
// The Members figure on the homepage and the other pages is typed in, not counted: it is data/community.json in the repo,
// so it is read and written there (a commit, like the event pages). The other figures on the homepage come from the site.
var COMMUNITY_PATH = 'data/community.json';
async function handleHomeMembersAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var res = await fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + COMMUNITY_PATH + '?ref=' + BASE_BRANCH,
    { headers: eventsGithubHeaders(env), cf: { cacheTtl: 0 } }
  );
  if (!res.ok) return json({ success: false, message: 'Could not read the members figure (' + res.status + ')' }, 502);
  var data = await res.json();
  var current = JSON.parse(decodeURIComponent(escape(atob(data.content.replace(/\n/g, '')))));
  if (request.method === 'GET') return json({ success: true, members: current.members || '' });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var value = String((body && body.members) || '').trim().replace(/\s+/g, '');
  if (!/^\d[\d.,]*[KkMm]?\+?$/.test(value) || value.length > 20) {
    return json({ success: false, message: 'Use a figure such as 3.1K+ or 3,100.' }, 400);
  }
  var content = btoa(unescape(encodeURIComponent(JSON.stringify(Object.assign({}, current, { members: value }), null, 2) + '\n')));
  var put = await fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + COMMUNITY_PATH,
    { method: 'PUT', headers: eventsGithubHeaders(env), body: JSON.stringify({ message: 'Set the members figure to ' + value, content: content, sha: data.sha, branch: BASE_BRANCH }) }
  );
  if (!put.ok) return json({ success: false, message: 'Could not save the members figure (' + put.status + ')' }, 502);
  return json({ success: true, members: value });
}
// Asks GitHub to redraw the homepage card pictures now (card-previews.yml listens for this event). It commits the pictures,
// so the share links pick up the offer, the Shop card and the next interview without waiting for the morning run.
async function handleCardSharesRebuild(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var res = await fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/dispatches',
    { method: 'POST', headers: Object.assign({}, eventsGithubHeaders(env), { 'Content-Type': 'application/json' }), body: JSON.stringify({ event_type: 'card-previews' }) }
  );
  if (!res.ok) return json({ success: false, message: 'GitHub did not accept the request (' + res.status + ').' }, 502);
  return json({ success: true, requestedAt: new Date().toISOString() });
}

// The colour theme of each site (mt3uk.com and laps.mt3uk.com), one KV key. Current is the colours the pages were built with.
var SITE_THEME_KEY = 'site-theme';
var SITE_THEMES = ['current', 'jade', 'gold'];
async function siteThemes(env) {
  var t = await getJsonKey(env, SITE_THEME_KEY, {});
  return {
    main: SITE_THEMES.indexOf(t.main) > -1 ? t.main : 'current',
    laps: SITE_THEMES.indexOf(t.laps) > -1 ? t.laps : 'current'
  };
}
// Light or dark on the Laps pages, kept in the same KV key: the default for a visitor who has not picked one (light, dark,
// or system, which follows the visitor's device), and Dark for everyone (darkAll), which opens every Laps page dark for
// everyone, an earlier choice of light included (darkAllAt is when it was switched on; a visitor who picks light after
// that keeps light). Read by js/colour-mode.js through js/site-theme.js.
var SITE_MODES = ['light', 'dark', 'system'];
async function siteMode(env, t) {
  t = t || await getJsonKey(env, SITE_THEME_KEY, {});
  return { laps: SITE_MODES.indexOf(t.lapsMode) > -1 ? t.lapsMode : 'light', darkAll: t.darkAll === true, darkAllAt: Number(t.darkAllAt) || 0 };
}
async function handleSiteThemePublic(env) {
  var t = await getJsonKey(env, SITE_THEME_KEY, {});
  var res = json({ success: true, themes: await siteThemes(env), mode: await siteMode(env, t) });
  res.headers.set('Cache-Control', 'no-cache');
  return res;
}
async function handleSiteThemeAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, themes: await siteThemes(env), mode: await siteMode(env) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  // Light or dark on the Laps pages: { mode: 'light' | 'dark' | 'system' } and/or { darkAll: true | false }.
  if (body && (body.mode !== undefined || body.darkAll !== undefined)) {
    var stored = await getJsonKey(env, SITE_THEME_KEY, {});
    if (body.mode !== undefined) {
      if (SITE_MODES.indexOf(body.mode) === -1) return json({ success: false, message: 'Choose light, dark or follow the device.' }, 400);
      stored.lapsMode = body.mode;
    }
    if (body.darkAll !== undefined) {
      var on = body.darkAll === true;
      if (on && stored.darkAll !== true) stored.darkAllAt = Date.now();
      stored.darkAll = on;
    }
    await env.VOTES.put(SITE_THEME_KEY, JSON.stringify(stored));
    return json({ success: true, themes: await siteThemes(env), mode: await siteMode(env, stored) });
  }
  var site = body && body.site, theme = body && body.theme;
  if (site !== 'main' && site !== 'laps') return json({ success: false, message: 'Choose mt3uk.com or laps.mt3uk.com.' }, 400);
  if (SITE_THEMES.indexOf(theme) === -1) return json({ success: false, message: 'Choose a theme the site has.' }, 400);
  var themes = await siteThemes(env);
  themes[site] = theme;
  // The light or dark settings share the key, so they are kept when a theme is saved.
  var kept = await getJsonKey(env, SITE_THEME_KEY, {});
  await env.VOTES.put(SITE_THEME_KEY, JSON.stringify(Object.assign({}, kept, themes)));
  return json({ success: true, themes: themes, mode: await siteMode(env, kept) });
}

// ---------- Units sold (GET /shop/sales), typed in on the Shop panel of admin.html ----------
// The units sold per product, as a figure for each product handle. A product with no figure here shows the figure in
// data/merch-sales.json for its key instead, as before.
var SHOP_SALES_KEY = 'shop-sales-manual';

// Units sold on real orders (never test ones), one counter per product, added to when an order is paid (kept when an order is deleted).
// The shop shows the typed-in figure (what sold before the new shop) plus these.
var SHOP_SOLD_KEY = 'shop-sold';
async function handleShopSales(env) {
  var res = json({ success: true, byHandle: await getJsonKey(env, SHOP_SALES_KEY, {}), real: await getJsonKey(env, SHOP_SOLD_KEY, {}) });
  res.headers.set('Cache-Control', 'public, max-age=120');
  return res;
}

// GET or POST /shop/sales/admin?key=...: the units sold per product. A blank figure is left out, so the file's applies.
async function handleShopSalesAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, byHandle: await getJsonKey(env, SHOP_SALES_KEY, {}), real: await getJsonKey(env, SHOP_SOLD_KEY, {}) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var src = body && body.byHandle && typeof body.byHandle === 'object' ? body.byHandle : {};
  var byHandle = {};
  Object.keys(src).slice(0, 300).forEach(function (handle) {
    var h = String(handle).slice(0, 120), n = Math.floor(Number(src[handle]));
    if (h && n >= 0 && n <= 100000) byHandle[h] = n;
  });
  await env.VOTES.put(SHOP_SALES_KEY, JSON.stringify(byHandle));
  return json({ success: true, byHandle: byHandle });
}

// ---------- Shop checkout with Stripe (POST /shop/checkout) ----------
// The cart is priced here, from the shop catalogue, the discount per product and the weights below. The buyer picks a
// country first, so the shipping charge is known before Stripe Checkout opens: UK (£4.99, free from £78.98) or Ireland
// (by package weight: £12.00 up to 0.85 lb, £17.00 up to 30 lb). Stripe takes the card. The secret key is the worker secret
// STRIPE_SECRET_KEY, never sent to the page. Weights are assumptions until weighed (see the Shop panel).
// Packed weights in pounds, used for Irish postage. These are assumptions until checked. Clothing is printed and packed by
// SellShirts, so each tee and hoodie includes an allowance of 0.2 lb for its packaging (a tee 0.55 lb, a hoodie 1.3 lb).
var SHOP_WEIGHTS_LB = {
  'black-mt3uk-tee-red-underline-super-soft': 0.75,
  'black-mt3uk-tee-yellow-underline': 0.75,
  'mt3uk-official-stickers-white-red-line-3-pack': 0.07,
  'mt3uk-fire-red-hoodie-yellow-line': 1.5,
  'mt3uk-grey-hoodie-red-line': 1.5,
  'model-3-brake-master-cylinder-bracket-for-rhd-models-only': 0.45
};
// A basket of stickers alone goes as a letter: UK £2.50, Ireland £5. Anything else (clothing, the brace) keeps the rates below.
var SHOP_LETTER_HANDLES = ['mt3uk-official-stickers-white-red-line-3-pack'];
var SHIPPING_LETTER = { GB: { amount: 250, label: 'UK letter post, 3 to 5 business days' }, IE: { amount: 500, label: 'Ireland letter post, 5 to 8 business days' } };
var SHIPPING = {
  GB: { standard: 499, freeOver: 7898, label: 'UK standard, 3 to 5 business days' },
  IE: { bands: [{ upTo: 0.85, amount: 1200 }, { upTo: 30, amount: 1700 }], label: 'Ireland, 5 to 8 business days' }
};
async function shopCatalogue(env) {
  var byVariant = {};
  (await loadShopCatalogue(env)).forEach(function (p) {
    (p.variants || []).forEach(function (v) {
      byVariant[String(v.id)] = { handle: p.handle, title: p.title, variant: v.title, price: parseFloat(v.price), available: v.available };
    });
  });
  return byVariant;
}
// Prices a cart and works out the shipping for a country. Returns { error } or the lines, the totals and the shipping.
async function priceCart(env, items, country) {
  if (!SHIPPING[country]) return { error: 'We ship to the UK and Ireland for now.' };
  if (!Array.isArray(items) || !items.length || items.length > 20) return { error: 'Your basket is empty.' };
  var catalogue = await shopCatalogue(env);
  var discounts = await getJsonKey(env, SHOP_DISCOUNTS_KEY, {});
  // The homepage offer's percentage counts for an item in a live offer that has no discount of its own, as it does on the shop page.
  var homeOffer = (await getJsonKey(env, SHOP_HOME_KEY, {})).offer || null;
  var today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  var offerLive = !!(homeOffer && homeOffer.on && (!homeOffer.start || today >= homeOffer.start) && (!homeOffer.end || today <= homeOffer.end));
  var lines = [], subtotal = 0, weight = 0;
  for (var i = 0; i < items.length; i++) {
    var it = items[i], qty = Math.floor(Number(it && it.qty));
    var item = catalogue[String(it && it.variantId)];
    if (!item) return { error: 'One of the items is no longer on sale.' };
    if (!item.available) return { error: item.title + ' is sold out.' };
    if (!(qty >= 1 && qty <= 10)) return { error: 'Choose between 1 and 10 of each item.' };
    var w = SHOP_WEIGHTS_LB[item.handle];
    if (w === undefined) return { error: 'We have no weight for ' + item.title + ', so we cannot price the postage yet.' };
    var pct = Math.floor(Number(discounts[item.handle]) || 0);
    if (!(pct > 0) && offerLive && (homeOffer.items || []).some(function (x) { return x && x.id === item.handle; })) pct = Math.floor(Number(homeOffer.percent) || 0);
    pct = Math.max(0, Math.min(100, pct));
    var unit = Math.round(Math.round(item.price * 100) * (100 - pct) / 100);
    subtotal += unit * qty;
    weight += w * qty;
    lines.push({ handle: item.handle, title: item.title + (item.variant && item.variant !== 'Default Title' ? ' (' + item.variant + ')' : ''), variantId: String(it.variantId), qty: qty, unit: unit, full: Math.round(item.price * 100), percent: pct });
  }
  var ship;
  if (lines.every(function (l) { return SHOP_LETTER_HANDLES.indexOf(l.handle) !== -1; })) {
    ship = { amount: SHIPPING_LETTER[country].amount, label: SHIPPING_LETTER[country].label };
  } else if (country === 'GB') {
    ship = subtotal >= SHIPPING.GB.freeOver ? 0 : SHIPPING.GB.standard;
    ship = { amount: ship, label: ship ? SHIPPING.GB.label : 'UK, free over £78.98' };
  } else {
    var band = SHIPPING.IE.bands.filter(function (b) { return weight <= b.upTo; })[0];
    if (!band) return { error: 'This basket is too heavy to post to Ireland. Please contact us.' };
    ship = { amount: band.amount, label: SHIPPING.IE.label };
  }
  return { lines: lines, subtotal: subtotal, weight: Math.round(weight * 100) / 100, shipping: ship, total: subtotal + ship.amount };
}
// The price and the shipping for a basket and country, before the buyer pays. Nothing is sent to Stripe.
async function handleShopQuote(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var country = String((body && body.country) || '').toUpperCase();
  var priced = await priceCart(env, body && body.items, country).catch(function (e) { return { error: e.message }; });
  if (priced.error) return json({ success: false, message: priced.error }, 400);
  return json({ success: true, summary: { lines: priced.lines, subtotal: priced.subtotal, shipping: priced.shipping, total: priced.total, weight: priced.weight } });
}
async function handleShopCheckout(request, env) {
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  var country = String((body && body.country) || '').toUpperCase();
  var priced = await priceCart(env, body && body.items, country).catch(function (e) { return { error: e.message }; });
  if (priced.error) return json({ success: false, message: priced.error }, 400);
  if (!env.STRIPE_SECRET_KEY) return json({ success: false, message: 'Payments are not set up yet.' }, 503);
  // The UTM tags of the Buy button carry through to the thank-you and back-to-shop addresses, and are kept with the Stripe session.
  var utm = body && body.utm ? body.utm : {};
  var utmParts = { utm_source: 'mt3uk_shop', utm_medium: 'internal', utm_campaign: 'live_merch' };
  ['utm_source', 'utm_medium', 'utm_campaign'].forEach(function (k) {
    var v = String(utm[k.replace('utm_', '')] || '');
    if (/^[a-z0-9_]{1,60}$/.test(v)) utmParts[k] = v;
  });
  var utmQuery = new URLSearchParams(utmParts).toString();
  var form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('success_url', 'https://mt3uk.com/shop.html?order=thanks&' + utmQuery);
  form.set('cancel_url', 'https://mt3uk.com/shop.html?' + utmQuery + '#merch');
  Object.keys(utmParts).forEach(function (k) { form.set('metadata[' + k + ']', utmParts[k]); });
  form.set('shipping_address_collection[allowed_countries][0]', country);
  form.set('shipping_options[0][shipping_rate_data][type]', 'fixed_amount');
  form.set('shipping_options[0][shipping_rate_data][display_name]', priced.shipping.label);
  form.set('shipping_options[0][shipping_rate_data][fixed_amount][amount]', String(priced.shipping.amount));
  form.set('shipping_options[0][shipping_rate_data][fixed_amount][currency]', 'gbp');
  // The items go to Stripe at their full price, and the saving is one Stripe coupon for the whole basket (Checkout takes one),
  // so the Stripe page and the receipt show a Discount line.
  var saving = 0;
  priced.lines.forEach(function (l, n) {
    form.set('line_items[' + n + '][quantity]', String(l.qty));
    form.set('line_items[' + n + '][price_data][currency]', 'gbp');
    form.set('line_items[' + n + '][price_data][unit_amount]', String(l.full));
    form.set('line_items[' + n + '][price_data][product_data][name]', l.title);
    saving += (l.full - l.unit) * l.qty;
  });
  if (saving > 0) {
    var coupon = new URLSearchParams({ amount_off: String(saving), currency: 'gbp', duration: 'once', max_redemptions: '1', name: 'Shop discount' });
    var cres = await fetch('https://api.stripe.com/v1/coupons', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: coupon.toString()
    });
    var cdata = await cres.json().catch(function () { return {}; });
    if (!cres.ok || !cdata.id) return json({ success: false, message: 'Could not start payment (' + cres.status + ').' }, 502);
    form.set('discounts[0][coupon]', cdata.id);
  }
  if (country === 'IE') form.set('custom_text[shipping_address][message]', 'Customs and handling charges may be payable to the courier on delivery in Ireland.');
  var res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString()
  });
  var data = await res.json().catch(function () { return {}; });
  if (!res.ok || !data.url) return json({ success: false, message: 'Could not start payment (' + res.status + ').' }, 502);
  // The basket is kept for the webhook, which turns the paid session into an order (shop-pending:<session id>, a few days).
  if (data.id) await env.VOTES.put('shop-pending:' + data.id, JSON.stringify({ lines: priced.lines, shipping: priced.shipping, subtotal: priced.subtotal, total: priced.total, country: country, utm: utmParts }), { expirationTtl: 60 * 60 * 24 * 5 });
  return json({ success: true, url: data.url, summary: { lines: priced.lines, subtotal: priced.subtotal, shipping: priced.shipping, total: priced.total, weight: priced.weight } });
}

// ---------- Stripe webhook (POST /shop/stripe-webhook) and the order list ----------
// Stripe posts checkout.session.completed here once a card is charged. The signature (Stripe-Signature, signed with the worker
// secret STRIPE_WEBHOOK_SECRET) is checked before anything is read. A paid session becomes an order in one KV key (shop-orders,
// the latest 300, newest first, read with get()), is emailed to MT3UK through sendAdminEmail and to the buyer as a receipt.
// The same session twice (Stripe retries) makes one order. Admin routes: GET /shop/orders/admin lists them, POST marks one sent.
var SHOP_ORDERS_KEY = 'shop-orders';
async function stripeSignatureOk(secret, header, payload) {
  var parts = {};
  String(header || '').split(',').forEach(function (p) { var i = p.indexOf('='); if (i > 0) { var k = p.slice(0, i).trim(); (parts[k] = parts[k] || []).push(p.slice(i + 1).trim()); } });
  var t = parts.t && parts.t[0];
  if (!t || !parts.v1 || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  var key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  var sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(t + '.' + payload));
  var hex = Array.from(new Uint8Array(sig)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  return parts.v1.indexOf(hex) !== -1;
}
function shopMoney(pence) { return '£' + (Math.round(Number(pence) || 0) / 100).toFixed(2); }
function shopOrderText(o) {
  var out = ['Order ' + o.ref, 'Paid ' + shopMoney(o.total) + ' (items ' + shopMoney(o.subtotal) + ', postage ' + shopMoney(o.shipping) + ')', ''];
  o.lines.forEach(function (l) { out.push(l.qty + ' x ' + l.title + ' at ' + shopMoney(l.unit)); });
  var a = o.address || {};
  out.push('', 'Post to:', [o.name, a.line1, a.line2, a.city, a.postal_code, a.country].filter(Boolean).join('\n'), '', 'Email: ' + o.email);
  return out.join('\n');
}
async function handleStripeWebhook(request, env) {
  if (!env.STRIPE_WEBHOOK_SECRET) return json({ success: false, message: 'Not set up' }, 503);
  var payload = await request.text();
  if (!(await stripeSignatureOk(env.STRIPE_WEBHOOK_SECRET, request.headers.get('Stripe-Signature'), payload))) return json({ success: false, message: 'Bad signature' }, 400);
  var event;
  try { event = JSON.parse(payload); } catch (e) { return json({ success: false, message: 'Invalid request' }, 400); }
  if (!event || event.type !== 'checkout.session.completed') return json({ success: true, ignored: true });
  var s = event.data && event.data.object;
  if (!s || !s.id || s.payment_status !== 'paid') return json({ success: true, ignored: true });
  var orders = await getJsonKey(env, SHOP_ORDERS_KEY, []);
  if (orders.some(function (o) { return o.id === s.id; })) return json({ success: true, duplicate: true });
  var pending = await getJsonKey(env, 'shop-pending:' + s.id, null);
  var cust = s.customer_details || {};
  var ship = (s.shipping_details || s.collected_information && s.collected_information.shipping_details || {});
  var order = {
    id: s.id, ref: 'MT3-' + s.id.slice(-8).toUpperCase(), at: new Date().toISOString(),
    name: String(ship.name || cust.name || '').slice(0, 120), email: String(cust.email || '').slice(0, 200),
    address: ship.address || cust.address || {}, country: pending ? pending.country : ((ship.address || {}).country || ''),
    lines: pending ? pending.lines.map(function (l) { return { handle: l.handle, title: l.title, variantId: l.variantId, qty: l.qty, unit: l.unit }; }) : [],
    subtotal: pending ? pending.subtotal : (s.amount_subtotal || 0), shipping: pending ? pending.shipping.amount : (s.total_details && s.total_details.amount_shipping) || 0,
    total: s.amount_total || 0, utm: pending ? pending.utm : (s.metadata || {}), sent: false
  };
  orders.unshift(order);
  await env.VOTES.put(SHOP_ORDERS_KEY, JSON.stringify(orders.slice(0, 300)));
  if (String(s.id).indexOf('cs_test_') !== 0) {
    var sold = await getJsonKey(env, SHOP_SOLD_KEY, {});
    order.lines.forEach(function (l) { if (l.handle) sold[l.handle] = (Number(sold[l.handle]) || 0) + (Number(l.qty) || 0); });
    await env.VOTES.put(SHOP_SOLD_KEY, JSON.stringify(sold));
  }
  var text = shopOrderText(order);
  try {
    await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, 'New shop order ' + order.ref + ' ' + shopMoney(order.total), text + '\n\nOpen the order list on admin.html (Shop).'), 'New shop order ' + order.ref, '/admin.html#shop-orders');
  } catch (e) { console.log('Order admin email failed:', e.message); }
  if (order.email) {
    try {
      await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, order.email, rawEmail(MY_BUILDS_FROM_EMAIL, order.email, 'Your MT3UK order ' + order.ref, 'Thanks for your order. Here is what you bought:\n\n' + text + '\n\nWe will post it as soon as we can. Reply to this email if anything looks wrong.\n\nMT3UK')));
    } catch (e) { console.log('Order receipt failed:', e.message); }
  }
  return json({ success: true, ref: order.ref });
}
// GET /shop/orders/admin lists the orders; POST { id, sent } marks one as posted (or not) and emails the buyer the first time,
// { id, archived } files it away or brings it back, { id, delete: true } removes it, { deleteTests: true } removes every test order. Admin key.
// GET /shop/catalogue/admin lists the products; POST { handle, title, prices: { <variantId>: '24.99' }, images: [address, ...] } saves one
// (the first save copies the file's list into KV, so the file stays the starting point). POST /shop/catalogue/admin/image?handle= uploads a photo.
function shopImageOk(u) {
  return typeof u === 'string' && (u.indexOf(GALLERY_PUBLIC_BASE_URL + '/shop/') === 0 || u.indexOf(MY_BUILDS_SITE_URL + '/images/shop/') === 0 || /^images\/shop\/[A-Za-z0-9._-]+$/.test(u));
}
async function handleShopCatalogueAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var urlObj = new URL(request.url);
  if (urlObj.pathname === '/shop/catalogue/admin/image' && request.method === 'POST') {
    var handle = urlObj.searchParams.get('handle') || '';
    var known = (await loadShopCatalogue(env)).some(function (p) { return p.handle === handle; });
    if (!known) return json({ success: false, message: 'No such product' }, 404);
    var bytes = new Uint8Array(await request.arrayBuffer());
    if (!bytes.length) return json({ success: false, message: 'No image received' }, 400);
    if (bytes.length > EVENT_IMAGE_MAX_BYTES) return json({ success: false, message: 'That image is over 6MB, please use a smaller one' }, 400);
    var type = '', ext = '';
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) { type = 'image/jpeg'; ext = 'jpg'; }
    else if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) { type = 'image/png'; ext = 'png'; }
    else if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) { type = 'image/webp'; ext = 'webp'; }
    if (!type) return json({ success: false, message: 'Images need to be JPEG, PNG or WebP' }, 400);
    var name = 'shop/' + handle + '/' + randomToken().slice(0, 16) + '.' + ext;
    await env.GALLERY_BUCKET.put(name, bytes, { httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' } });
    return json({ success: true, url: GALLERY_PUBLIC_BASE_URL + '/' + name });
  }
  if (request.method === 'GET') return json({ success: true, products: await loadShopCatalogue(env) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var stored = await getJsonKey(env, SHOP_CATALOGUE_KEY, null);
  var list = stored && Array.isArray(stored.products) ? stored.products : (await loadShopCatalogue(null));
  var prod = list.filter(function (p) { return p.handle === (body && body.handle); })[0];
  if (!prod) return json({ success: false, message: 'No such product' }, 404);
  if ('title' in body) {
    var title = String(body.title || '').trim().slice(0, 120);
    if (title.length < 3) return json({ success: false, message: 'Give the product a name' }, 400);
    prod.title = title;
  }
  if (body.prices && typeof body.prices === 'object') {
    for (var i = 0; i < prod.variants.length; i++) {
      var v = prod.variants[i];
      if (!(String(v.id) in body.prices)) continue;
      var n = Number(body.prices[String(v.id)]);
      if (!(n >= 0.5 && n <= 5000)) return json({ success: false, message: 'Prices must be between 50p and 5,000 pounds' }, 400);
      v.price = n.toFixed(2);
    }
  }
  if ('images' in body) {
    var imgs = Array.isArray(body.images) ? body.images : [];
    if (!imgs.length || imgs.length > 8 || !imgs.every(shopImageOk)) return json({ success: false, message: 'A product needs 1 to 8 photos' }, 400);
    prod.images = imgs;
  }
  await env.VOTES.put(SHOP_CATALOGUE_KEY, JSON.stringify({ products: list }));
  return json({ success: true, products: await loadShopCatalogue(env) });
}
// GET /shop/stock/admin lists every product with each size's in-stock state; POST { variantId, available } or { handle, available } switches a size (or a whole product) sold out or back.
async function handleShopStockAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'POST') {
    var body;
    try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
    var all = await loadShopCatalogue(null);
    var stock = await getJsonKey(env, SHOP_STOCK_KEY, {});
    var ids = [];
    all.forEach(function (pr) { pr.variants.forEach(function (v) { if (String(v.id) === String(body && body.variantId) || (body && body.handle && pr.handle === body.handle)) ids.push(String(v.id)); }); });
    if (!ids.length) return json({ success: false, message: 'No such product' }, 404);
    ids.forEach(function (id) { if (body.available) delete stock[id]; else stock[id] = false; });
    await env.VOTES.put(SHOP_STOCK_KEY, JSON.stringify(stock));
  }
  return json({ success: true, products: await loadShopCatalogue(env) });
}
async function handleShopOrdersAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var orders = await getJsonKey(env, SHOP_ORDERS_KEY, []);
  if (request.method === 'GET') return json({ success: true, orders: orders });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  // Test orders are the ones made with a Stripe test key: their session id starts cs_test_.
  if (body && body.deleteTests) {
    var kept = orders.filter(function (x) { return String(x.id).indexOf('cs_test_') !== 0; });
    await env.VOTES.put(SHOP_ORDERS_KEY, JSON.stringify(kept));
    return json({ success: true, deleted: orders.length - kept.length });
  }
  var o = orders.filter(function (x) { return x.id === (body && body.id); })[0];
  if (!o) return json({ success: false, message: 'No such order' }, 404);
  if (body.delete) {
    await env.VOTES.put(SHOP_ORDERS_KEY, JSON.stringify(orders.filter(function (x) { return x !== o; })));
    return json({ success: true, deleted: 1 });
  }
  if (body.archived !== undefined) {
    o.archived = !!body.archived;
    await env.VOTES.put(SHOP_ORDERS_KEY, JSON.stringify(orders));
    return json({ success: true, order: o });
  }
  o.sent = !!body.sent;
  o.sentAt = o.sent ? (o.sentAt || new Date().toISOString()) : '';
  // The buyer is emailed once, the first time the order is marked posted (ticking it off and on again sends nothing more).
  var emailed = false;
  if (o.sent && o.email && !o.postedEmailed) {
    try {
      await env.SEND_EMAIL.send(mailMessage(MY_BUILDS_FROM_EMAIL, o.email, rawEmail(MY_BUILDS_FROM_EMAIL, o.email, 'Your MT3UK order ' + o.ref + ' has been posted',
        'Good news: your order has been posted.\n\n' + o.lines.map(function (l) { return l.qty + ' x ' + l.title; }).join('\n') + '\n\nPosted to:\n' +
        [o.name, (o.address || {}).line1, (o.address || {}).line2, (o.address || {}).city, (o.address || {}).postal_code, (o.address || {}).country].filter(Boolean).join('\n') +
        '\n\nReply to this email if anything looks wrong when it arrives.\n\nMT3UK')));
      o.postedEmailed = true; emailed = true;
    } catch (e) { console.log('Posted email failed:', e.message); }
  }
  await env.VOTES.put(SHOP_ORDERS_KEY, JSON.stringify(orders));
  return json({ success: true, order: o, emailed: emailed });
}

// ---------- Member discount per product (GET /shop/discounts), set on the Shop panel of admin.html ----------
// One KV key holds the percentage off for each product (1 to 100). A product with none set has no discount on the Shop page.
var SHOP_DISCOUNTS_KEY = 'shop-discounts';

async function handleShopDiscounts(env) {
  var res = json({ success: true, byHandle: await getJsonKey(env, SHOP_DISCOUNTS_KEY, {}) });
  res.headers.set('Cache-Control', 'no-cache');
  return res;
}

// GET or POST /shop/discounts/admin?key=...: the discount per product. A blank or 0 figure is left out, so there is no discount.
async function handleShopDiscountsAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, byHandle: await getJsonKey(env, SHOP_DISCOUNTS_KEY, {}) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var src = body && body.byHandle && typeof body.byHandle === 'object' ? body.byHandle : {};
  var byHandle = {};
  Object.keys(src).slice(0, 300).forEach(function (handle) {
    var h = String(handle).slice(0, 120), n = Math.floor(Number(src[handle]));
    if (h && n >= 1 && n <= 100) byHandle[h] = n;
  });
  await env.VOTES.put(SHOP_DISCOUNTS_KEY, JSON.stringify(byHandle));
  return json({ success: true, byHandle: byHandle });
}

async function handleShopHomePublic(env) {
  var home = await getJsonKey(env, SHOP_HOME_KEY, {});
  // The dates are checked in the browser against the viewer's own date (js/shop-home-cards.js), not the server's.
  var live = home.offer && home.offer.on ? home.offer : null;
  var offer = null;
  if (live) {
    // Each item's price is the shop's price now, not one typed in.
    var prices = await shopPrices(env);
    offer = {
      heading: live.heading, percent: live.percent, text: live.text, code: live.code || '', start: live.start, end: live.end,
      items: (live.items || []).map(function (it) { return { id: it.id, name: it.name, url: it.url, price: prices[it.id] || '' }; })
    };
  }
  var res = json({
    success: true,
    highlights: home.highlights || [],
    placeholder: home.placeholder || '',
    tag: home.tag || '',
    offer: offer
  });
  res.headers.set('Cache-Control', 'public, max-age=120');
  return res;
}
async function handleShopHomeAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var products = await getJsonKey(env, SHOP_PRODUCTS_KEY, null);
  var home = await getJsonKey(env, SHOP_HOME_KEY, {});
  if (request.method === 'GET') return json({ success: true, products: products, home: home });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  if (body && Array.isArray(body.products)) {
    products = cleanShopProducts(body.products);
    await env.VOTES.put(SHOP_PRODUCTS_KEY, JSON.stringify(products));
  }
  if (body && body.home && typeof body.home === 'object') {
    home = cleanShopHome(body.home, home);
    await env.VOTES.put(SHOP_HOME_KEY, JSON.stringify(home));
  }
  return json({ success: true, products: products, home: home });
}

async function handleLapsNewsPublic(request, env) {
  var n = await getJsonKey(env, LAPS_NEWS_KEY, {});
  var res = json({ success: true, news: n && n.on && n.text ? { id: n.id, text: n.text, link: n.link, linkText: n.linkText } : null });
  res.headers.set('Cache-Control', 'public, max-age=120');
  return res;
}
async function handleLapsNewsAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var old = await getJsonKey(env, LAPS_NEWS_KEY, {});
  if (request.method === 'GET') return json({ success: true, news: old });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  if (body && body.clear) { await env.VOTES.delete(LAPS_NEWS_KEY); return json({ success: true, news: {} }); }
  var news = cleanLapsNews(body, old);
  if (!news.text) { await env.VOTES.delete(LAPS_NEWS_KEY); return json({ success: true, news: {} }); }
  await env.VOTES.put(LAPS_NEWS_KEY, JSON.stringify(news));
  return json({ success: true, news: news });
}

// ---------- Laps video (the explainer on laps.html) ----------
// The settings for the animated explainer on the Laps front page, changed on the Laps video panel of track-admin.html.
// One KV key (laps-explainer), read with get(). Only what the admin changed is stored: the circuit (one of three made-up
// ones), mph or km/h, sound on or off, the volume, and the words for each scene (blank keeps the built-in words in
// js/laps-explainer.js). Everyone reads it from /laps/explainer; the admin reads and writes /laps/explainer/admin.
var LAPS_EXPLAINER_KEY = 'laps-explainer';
var LAPS_EXPLAINER_MAPS = ['club', 'sweeper', 'hairpin'];
var LAPS_EXPLAINER_SCENES = ['upload', 'map', 'delta', 'compare', 'car', 'end'];
var LAPS_EXPLAINER_SOUNDS = ['pad', 'pulse', 'engine', 'chime', 'stopwatch', 'whoosh', 'silent', 'custom'];
var LAPS_EXPLAINER_AUDIO_MAX = 5 * 1024 * 1024;
var LAPS_EXPLAINER_PACES = ['slowest', 'slow', 'normal', 'quick'];
function cleanLapsExplainer(body) {
  var out = {}, src = body || {};
  if (LAPS_EXPLAINER_MAPS.indexOf(String(src.map || '')) !== -1) out.map = String(src.map);
  if (src.units === 'kph' || src.units === 'mph') out.units = src.units;
  if (typeof src.sound === 'boolean') out.sound = src.sound;
  if (LAPS_EXPLAINER_SOUNDS.indexOf(String(src.soundStyle || '')) !== -1) out.soundStyle = String(src.soundStyle);
  if (LAPS_EXPLAINER_PACES.indexOf(String(src.pace || '')) !== -1) out.pace = String(src.pace);
  if (typeof src.loop === 'boolean') out.loop = src.loop;
  if (typeof src.audioLoop === 'boolean') out.audioLoop = src.audioLoop;
  var delay = Number(src.soundDelay);
  if (src.soundDelay !== undefined && src.soundDelay !== null && src.soundDelay !== '' && isFinite(delay)) out.soundDelay = Math.max(0, Math.min(10, delay));
  if (typeof src.previewLabel === 'boolean') out.previewLabel = src.previewLabel;
  var vol = parseInt(src.volume, 10);
  if (!isNaN(vol)) out.volume = Math.max(0, Math.min(100, vol));
  var texts = {}, words = src.texts || {};
  LAPS_EXPLAINER_SCENES.forEach(function (id) {
    var t = words[id] || {}, title = trackText(t.title, 60), caption = trackText(t.caption, 140);
    if (title || caption) {
      texts[id] = {};
      if (title) texts[id].title = title;
      if (caption) texts[id].caption = caption;
    }
  });
  if (Object.keys(texts).length) out.texts = texts;
  return out;
}
async function handleLapsExplainerPublic(request, env) {
  var settings = await getJsonKey(env, LAPS_EXPLAINER_KEY, {});
  var res = json({ success: true, settings: settings || {} });
  res.headers.set('Cache-Control', 'public, max-age=120');
  return res;
}
async function handleLapsExplainerAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var old = (await getJsonKey(env, LAPS_EXPLAINER_KEY, {})) || {};
  if (request.method === 'GET') return json({ success: true, settings: old });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  if (body && body.reset) {
    if (old.audio && old.audio.key) await env.GALLERY_BUCKET.delete(old.audio.key);
    await env.VOTES.delete(LAPS_EXPLAINER_KEY);
    return json({ success: true, settings: {} });
  }
  // The uploaded file is changed only by the audio route, so a save keeps it.
  var settings = cleanLapsExplainer(body);
  if (old.audio) settings.audio = old.audio;
  if (settings.soundStyle === 'custom' && !settings.audio) delete settings.soundStyle;
  await env.VOTES.put(LAPS_EXPLAINER_KEY, JSON.stringify(settings));
  return json({ success: true, settings: settings });
}

// The sound the admin uploads for the Laps video: an MP3 or OGG up to 5 MB, kept in the bucket under laps/explainer/
// and named in the settings (audio: { url, key, name, size, at }). POST uploads (the body is the file, ?name= its name),
// DELETE removes it and goes back to a built-in sound.
// What a file that is not an MP3 or OGG really is, from its first bytes, so the admin can see why it was refused.
function describeAudioBytes(bytes) {
  var ascii = '';
  for (var i = 0; i < Math.min(12, bytes.length); i++) ascii += bytes[i] >= 32 && bytes[i] < 127 ? String.fromCharCode(bytes[i]) : '.';
  if (bytes[0] === 0x50 && bytes[1] === 0x4B) return 'It is a zip or Word or Office file, not sound.';
  if (ascii.slice(4, 8) === 'ftyp') return 'It is an MP4 or M4A (AAC) file. Convert it to MP3 and try again.';
  if (ascii.slice(0, 4) === 'RIFF') return 'It is a WAV file. Convert it to MP3 and try again.';
  if (ascii.slice(0, 1) === '<') return 'It is a web page or text file, so the download probably did not save the sound.';
  if (ascii.slice(0, 4) === 'fLaC') return 'It is a FLAC file. Convert it to MP3 and try again.';
  return 'It starts with ' + Array.prototype.map.call(bytes.slice(0, 4), function (b) { return b.toString(16).padStart(2, '0'); }).join(' ') + ' (' + ascii.replace(/\./g, '') + '), which is not MP3 or OGG data.';
}
async function handleLapsExplainerAudio(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var old = (await getJsonKey(env, LAPS_EXPLAINER_KEY, {})) || {};
  if (request.method === 'DELETE') {
    if (old.audio && old.audio.key) await env.GALLERY_BUCKET.delete(old.audio.key);
    delete old.audio;
    if (old.soundStyle === 'custom') old.soundStyle = 'pad';
    await env.VOTES.put(LAPS_EXPLAINER_KEY, JSON.stringify(old));
    return json({ success: true, settings: old });
  }
  var bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) return json({ success: false, message: 'No file received' }, 400);
  if (bytes.length > LAPS_EXPLAINER_AUDIO_MAX) return json({ success: false, message: 'That file is over 5 MB, please use a shorter or smaller one' }, 400);
  var type = '', ext = '';
  // Some files start with a UTF-8 byte-order mark (EF BB BF) before the MP3 data, which is still an MP3.
  var at = bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ? 3 : 0;
  if ((bytes[at] === 0x49 && bytes[at + 1] === 0x44 && bytes[at + 2] === 0x33) || (bytes[at] === 0xFF && (bytes[at + 1] & 0xE0) === 0xE0)) { type = 'audio/mpeg'; ext = 'mp3'; }
  else if (bytes[0] === 0x4F && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) { type = 'audio/ogg'; ext = 'ogg'; }
  if (!type) return json({ success: false, message: 'The sound needs to be an MP3 or OGG file. ' + describeAudioBytes(bytes) }, 400);
  var name = trackText(new URL(request.url).searchParams.get('name') || 'sound', 60) || 'sound';
  var key = 'laps/explainer/sound-' + randomToken().slice(0, 16) + '.' + ext;
  if (old.audio && old.audio.key) await env.GALLERY_BUCKET.delete(old.audio.key);
  await env.GALLERY_BUCKET.put(key, bytes, { httpMetadata: { contentType: type, cacheControl: 'public, max-age=86400' } });
  old.audio = { url: GALLERY_PUBLIC_BASE_URL + '/' + key, key: key, name: name, size: bytes.length, at: Date.now() };
  await env.VOTES.put(LAPS_EXPLAINER_KEY, JSON.stringify(old));
  return json({ success: true, settings: old });
}

// ---------- Motor sound (the Sound panel of track-admin.html) ----------
// The settings for the electric motor sound made in js/ev-sound.js. One KV key (ev-sound), read with get(). The ranges
// here match LIMITS in js/ev-sound.js. The public route is read by any page that plays the sound; the admin reads and writes.
var EV_SOUND_KEY = 'ev-sound';
var EV_SOUND_LIMITS = {
  f0: [40, 400], fPeak: [60, 1200], fEnd: [40, 800], rise: [0.5, 4], hold: [0, 3], length: [2, 6],
  sub: [0, 1], whine: [0, 0.3], texture: [0, 0.2], cut: [400, 4000], volume: [0, 100]
};
var EV_SOUND_HARM = [0, 1];
function cleanEvSound(body) {
  var src = body || {}, out = {};
  Object.keys(EV_SOUND_LIMITS).forEach(function (k) {
    var n = Number(src[k]), lim = EV_SOUND_LIMITS[k];
    if (src[k] !== undefined && src[k] !== null && src[k] !== '' && isFinite(n)) out[k] = Math.max(lim[0], Math.min(lim[1], n));
  });
  var harm = Array.isArray(src.harm) ? src.harm : [];
  if (harm.length) {
    out.harm = [0, 1, 2, 3].map(function (i) {
      var n = Number(harm[i]);
      return isFinite(n) ? Math.max(EV_SOUND_HARM[0], Math.min(EV_SOUND_HARM[1], n)) : 0;
    });
  }
  return out;
}
async function handleEvSoundPublic(request, env) {
  var settings = await getJsonKey(env, EV_SOUND_KEY, {});
  var res = json({ success: true, settings: settings || {} });
  res.headers.set('Cache-Control', 'public, max-age=120');
  return res;
}
async function handleEvSoundAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, settings: (await getJsonKey(env, EV_SOUND_KEY, {})) || {} });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  if (body && body.reset) { await env.VOTES.delete(EV_SOUND_KEY); return json({ success: true, settings: {} }); }
  var settings = cleanEvSound(body);
  await env.VOTES.put(EV_SOUND_KEY, JSON.stringify(settings));
  return json({ success: true, settings: settings });
}

// ---------- Session playback sound (the Session playback sound section of the Sound panel) ----------
// The settings for the motor sound on a session's playback (js/motor-sound.js), kept apart from the shaping settings above
// so the two can differ. One KV key (session-sound), read with get(). The ranges match DEFAULTS and LIMITS in js/motor-sound.js.
var SESSION_SOUND_KEY = 'session-sound';
var SESSION_SOUND_LIMITS = { pitch: [0.25, 1.5], bassDrive: [0, 10], growl: [0, 2.5], growlDrive: [0, 12], rasp: [0, 0.3], wobble: [0, 1], volume: [0, 100] };
function cleanSessionSound(body) {
  var src = body || {}, out = {};
  Object.keys(SESSION_SOUND_LIMITS).forEach(function (k) {
    var n = Number(src[k]), lim = SESSION_SOUND_LIMITS[k];
    if (src[k] !== undefined && src[k] !== null && src[k] !== '' && isFinite(n)) out[k] = Math.max(lim[0], Math.min(lim[1], n));
  });
  return out;
}
async function handleSessionSoundPublic(request, env) {
  var settings = await getJsonKey(env, SESSION_SOUND_KEY, {});
  var res = json({ success: true, settings: settings || {} });
  res.headers.set('Cache-Control', 'public, max-age=120');
  return res;
}
async function handleSessionSoundAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, settings: (await getJsonKey(env, SESSION_SOUND_KEY, {})) || {} });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  if (body && body.reset) { await env.VOTES.delete(SESSION_SOUND_KEY); return json({ success: true, settings: {} }); }
  var settings = cleanSessionSound(body);
  await env.VOTES.put(SESSION_SOUND_KEY, JSON.stringify(settings));
  return json({ success: true, settings: settings });
}

// ---------- Laps logo ----------
// Which mark the Laps header, footer, favicon and sharing card use: one of four, chosen on the Laps logo panel of
// track-admin.html (js/laps-logo.js holds the marks). One KV key, read with get().
var LAPS_LOGO_KEY = 'laps-logo', LAPS_LOGO_IDS = ['timer', 'loop', 'ramp', 'chevron'];
function cleanLapsLogo(body) {
  var id = String((body && (body.logo || body.id)) || '').trim();
  return LAPS_LOGO_IDS.indexOf(id) !== -1 ? id : 'timer';
}
async function handleLapsLogoPublic(request, env) {
  var d = await getJsonKey(env, LAPS_LOGO_KEY, {});
  var res = json({ success: true, logo: cleanLapsLogo(d), choices: LAPS_LOGO_IDS });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}
async function handleLapsLogoAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, logo: cleanLapsLogo(await getJsonKey(env, LAPS_LOGO_KEY, {})), choices: LAPS_LOGO_IDS });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var id = String((body && (body.logo || body.id)) || '').trim();
  if (LAPS_LOGO_IDS.indexOf(id) === -1) return json({ success: false, message: 'Choose one of the four logos.' }, 400);
  if (id === 'timer') await env.VOTES.delete(LAPS_LOGO_KEY); else await env.VOTES.put(LAPS_LOGO_KEY, JSON.stringify({ logo: id, at: Date.now() }));
  return json({ success: true, logo: id, choices: LAPS_LOGO_IDS });
}

// ---------- Laps front page panels ----------
// The sections of laps.html (Fastest right now, What Laps does, Every kind of day, Works with your lap timer, EVs any
// make), editable on the Laps panels panel of track-admin.html: each one's heading, intro line, cards (title and text)
// or chips, and where it shows (the front page, and for signed-in members Sessions and the Leaderboard). One KV key
// (laps-panels), read with get(); a field left blank keeps the page's own words (laps.html is the built-in copy).
var LAPS_PANELS_KEY = 'laps-panels';
var LAPS_PANEL_IDS = ['fastest', 'what', 'days', 'timers'];
var LAPS_PANEL_PLACES = { front: true, sessions: false, leaderboard: false };
function cleanLapsPanels(body) {
  var src = (body && body.panels) || {}, out = {};
  LAPS_PANEL_IDS.forEach(function (id) {
    var p = src[id];
    if (!p || typeof p !== 'object') return;
    var o = {}, heading = trackText(p.heading, 80), lead = trackText(p.lead, 400);
    if (heading) o.heading = heading;
    if (lead) o.lead = lead;
    if (Array.isArray(p.cards)) {
      var cards = p.cards.slice(0, 6).map(function (c) { return { title: trackText(c && c.title, 60), text: trackText(c && c.text, 300) }; });
      if (cards.some(function (c) { return c.title || c.text; })) o.cards = cards;
    }
    var items = Array.isArray(p.items) ? p.items : String(p.items || '').split(/\r?\n/);
    items = items.map(function (x) { return trackText(x, 40); }).filter(Boolean).slice(0, 12);
    if (items.length) o.items = items;
    var show = {};
    Object.keys(LAPS_PANEL_PLACES).forEach(function (k) {
      if (p.show && typeof p.show[k] === 'boolean' && p.show[k] !== LAPS_PANEL_PLACES[k]) show[k] = p.show[k];
    });
    if (Object.keys(show).length) o.show = show;
    if (Object.keys(o).length) out[id] = o;
  });
  return out;
}
async function handleLapsPanelsPublic(request, env) {
  var res = json({ success: true, panels: await getJsonKey(env, LAPS_PANELS_KEY, {}) });
  res.headers.set('Cache-Control', 'public, max-age=120');
  return res;
}
async function handleLapsPanelsAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, panels: await getJsonKey(env, LAPS_PANELS_KEY, {}) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var panels = body && body.reset ? {} : cleanLapsPanels(body);
  if (Object.keys(panels).length) await env.VOTES.put(LAPS_PANELS_KEY, JSON.stringify(panels));
  else await env.VOTES.delete(LAPS_PANELS_KEY);
  return json({ success: true, panels: panels });
}

// ---------- Heading layout (the Laps heading pages, desktop) ----------
// The positions the layout editor (?layout=edit on the four Laps heading pages) saves for the shared heading. One KV
// key, read with get(): { desk: { H, items }, phone: { H, items } } where items hold { title, back, s1, s2, s3, intro }
// and each item is { x, y, w, h, fs, hide } in px from the top left of the heading box. Every page applies its frame
// (js/laps-heading-layout.js), so what the editor shows is what members see. Saved from the editor with the admin key.
var LAPS_HEADING_KEY = 'laps-heading-layout';
var LAPS_HEADING_FRAMES = ['desk', 'phone'];
var LAPS_HEADING_ROLES = ['title', 'back', 's1', 's2', 's3', 'intro'];
function cleanLapsHeading(body) {
  var src = (body && body.items) || {}, items = {};
  var num = function (v, lo, hi) { v = Number(v); return isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : null; };
  LAPS_HEADING_ROLES.forEach(function (r) {
    var p = src[r];
    if (!p || typeof p !== 'object') return;
    var x = num(p.x, 0, 3000), y = num(p.y, -100, 3000), w = num(p.w, 0, 3000), h = num(p.h, 0, 3000), fs = num(p.fs, 6, 120);
    if (x === null || y === null || w === null || h === null || fs === null) return;
    items[r] = { x: x, y: y, w: w, h: h, fs: fs, hide: !!p.hide };
  });
  var H = num(body && body.H, 40, 2000);
  return { H: H, items: items };
}
function layoutHasAny(f) {
  return !!(f && (f.H || (f.items && Object.keys(f.items).length)));
}
async function handleLapsHeadingPublic(request, env) {
  var res = json({ success: true, layout: await getJsonKey(env, LAPS_HEADING_KEY, {}) });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}
async function handleLapsHeadingAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, layout: await getJsonKey(env, LAPS_HEADING_KEY, {}) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var frame = body && body.frame;
  if (LAPS_HEADING_FRAMES.indexOf(frame) === -1) return json({ success: false, message: 'Unknown frame' }, 400);
  var all = await getJsonKey(env, LAPS_HEADING_KEY, {});
  var f = body.reset ? null : cleanLapsHeading(body);
  if (layoutHasAny(f)) all[frame] = f; else delete all[frame];
  if (layoutHasAny(all.desk) || layoutHasAny(all.phone)) await env.VOTES.put(LAPS_HEADING_KEY, JSON.stringify(all));
  else await env.VOTES.delete(LAPS_HEADING_KEY);
  return json({ success: true, layout: all });
}

// ---------- Site look (colours and header and button colours) ----------
// One KV key, read with get(): { vars: { '--ink': '#16233d', ... } }, the colour overrides every public page applies
// (js/site-look.js sets them on the root element, so they beat the page's own colour tokens). Only the names listed
// here are kept, each a six-figure hex colour. Saved from the look editor (?look=edit) with the admin key.
var SITE_LOOK_KEY = 'site-look';
var SITE_LOOK_VARS = ['--ink', '--orange', '--steel', '--paper', '--white', '--charcoal', '--hdr-bg',
  '--btn-primary', '--btn-primary-text', '--btn-accent', '--btn-accent-text', '--btn-secondary', '--btn-secondary-text'];
function cleanSiteLook(body) {
  var src = (body && body.vars) || {}, vars = {};
  SITE_LOOK_VARS.forEach(function (name) {
    var v = String(src[name] || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) vars[name] = v.toLowerCase();
  });
  return { vars: vars };
}
async function handleSiteLookPublic(request, env) {
  var res = json({ success: true, look: await getJsonKey(env, SITE_LOOK_KEY, {}) });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}
async function handleSiteLookAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, look: await getJsonKey(env, SITE_LOOK_KEY, {}) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var look = body && body.reset ? { vars: {} } : cleanSiteLook(body);
  if (Object.keys(look.vars).length) await env.VOTES.put(SITE_LOOK_KEY, JSON.stringify(look));
  else await env.VOTES.delete(SITE_LOOK_KEY);
  return json({ success: true, look: look });
}

// ---------- Button look (one button's colours, by its name) ----------
// One KV key, read with get(): { buttons: { 'leaderboards': { bg: '#...', text: '#...' } } }. A button on a page carries
// data-btn="<name>" (the same name on every page for the same destination), and js/site-look.js gives it these colours.
// Saved from the look editor with the admin key: { key, bg, text } sets one, { key, reset: true } takes one off,
// { reset: true } takes all off.
var SITE_BUTTONS_KEY = 'site-buttons';
function cleanSiteButtons(src) {
  var out = {};
  Object.keys(src || {}).slice(0, 80).forEach(function (name) {
    if (!/^[a-z0-9-]{1,40}$/.test(name)) return;
    var v = src[name] || {}, o = {};
    ['bg', 'text'].forEach(function (k) {
      var c = String(v[k] || '').trim();
      if (/^#[0-9a-fA-F]{6}$/.test(c)) o[k] = c.toLowerCase();
    });
    if (o.bg || o.text) out[name] = o;
  });
  return out;
}
async function handleSiteButtonsPublic(request, env) {
  var res = json({ success: true, buttons: await getJsonKey(env, SITE_BUTTONS_KEY, {}) });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}
async function handleSiteButtonsAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') return json({ success: true, buttons: await getJsonKey(env, SITE_BUTTONS_KEY, {}) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var all = await getJsonKey(env, SITE_BUTTONS_KEY, {});
  if (body && body.reset && !body.key) all = {};
  else if (body && body.key) {
    var name = String(body.key);
    if (!/^[a-z0-9-]{1,40}$/.test(name)) return json({ success: false, message: 'Unknown button' }, 400);
    if (body.reset) delete all[name];
    else all[name] = cleanSiteButtons({ x: { bg: body.bg, text: body.text } }).x || {};
    if (all[name] && !all[name].bg && !all[name].text) delete all[name];
  } else return json({ success: false, message: 'Nothing to save' }, 400);
  var clean = cleanSiteButtons(all);
  if (Object.keys(clean).length) await env.VOTES.put(SITE_BUTTONS_KEY, JSON.stringify(clean));
  else await env.VOTES.delete(SITE_BUTTONS_KEY);
  return json({ success: true, buttons: clean });
}

// ---------- Link preview pictures ----------
// The picture a shared link previews with, for the Track Sessions page (slot track) and the homepage (slot home).
// The admin saves pictures (a card drawn from a session, or a photo) to the bucket under share/<slot>/, each with
// a caption, in one KV key per slot read with get(): { rotate, current, version, items: [{ id, kind, file, caption,
// label, sessionId, at }] }. With rotation on, the week's picture is taken in turn; off, it is the chosen one. The
// share page build reads /share/<slot> and stamps the week into the picture's address; the share button puts the
// version (every change counts one) in the link, so chat apps fetch a fresh preview card.
var SHARE_SLOTS = { track: { key: 'track-share', prefix: 'share/track/' }, home: { key: 'home-share', prefix: 'share/home/' } };
var TRACK_SHARE_MAX_BYTES = 400000;
var TRACK_SHARE_MAX_ITEMS = 30;
function trackShareWeek(d) {
  // ISO week: the Thursday of the week decides the year.
  var t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  var day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  var y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  var wk = Math.ceil(((t - y0) / 86400000 + 1) / 7);
  return { label: t.getUTCFullYear() + '-W' + (wk < 10 ? '0' : '') + wk, n: Math.floor(t.getTime() / (7 * 86400000)) };
}
function trackSharePick(state, now) {
  var items = state.items || [];
  if (!items.length) return null;
  if (!state.rotate) return items.filter(function (i) { return i.id === state.current; })[0] || items[0];
  return items[trackShareWeek(now).n % items.length];
}
// The public view (the share page build and the share buttons) carries each picture's address and caption only;
// the admin's view adds the label and which session a card was drawn from.
function trackShareView(state, admin) {
  var now = new Date(), pick = trackSharePick(state, now);
  function pub(i) {
    var o = { id: i.id, kind: i.kind, caption: i.caption || '', at: i.at, url: GALLERY_PUBLIC_BASE_URL + '/' + i.file };
    if (admin) { o.label = i.label || ''; o.sessionId = i.sessionId || ''; }
    return o;
  }
  return { rotate: !!state.rotate, current: state.current || '', version: state.version || 0, week: trackShareWeek(now).label, items: (state.items || []).map(pub), pick: pick ? pub(pick) : null };
}
async function getSharePictures(env, slot) {
  var state = await getJsonKey(env, SHARE_SLOTS[slot].key, {});
  if (!state || typeof state !== 'object') state = {};
  if (!Array.isArray(state.items)) state.items = [];
  return state;
}
async function putSharePictures(env, slot, state) {
  state.version = (state.version || 0) + 1;
  await env.VOTES.put(SHARE_SLOTS[slot].key, JSON.stringify(state));
  await triggerManifestRebuild(env, 'track-share');
}
// The link a member shares to add a session on a computer. Link previews read the page's own HTML, so the car's name
// is written into this page's title and description here, then the page sends the visitor on to the Add page for that car.
async function handleShareAdd(request, env) {
  var url = new URL(request.url);
  var carId = String(url.searchParams.get('car') || '');
  var validId = /^[A-Za-z0-9_-]{1,120}$/.test(carId);
  var car = validId ? await getCarRecord(env, carId) : null;
  var name = car && car.name ? String(car.name).slice(0, 80) : '';
  var target = '/track.html?add=1' + (validId && car ? '&car=' + encodeURIComponent(carId) : '');
  var title = name ? 'Add a session: ' + name + ' | Laps by MT3UK' : 'Add a session | Laps by MT3UK';
  var desc = name ? 'Add your session for ' + name + ' from a computer on Laps by MT3UK.' : 'Add your session from a computer on Laps by MT3UK.';
  var esc = function (x) { return String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); };
  var page = 'https://laps.mt3uk.com' + target;
  // A fixed picture for this link, so the Track sessions picture the admin sets does not change it.
  var image = 'https://laps.mt3uk.com/images/track-preview/add-session.jpg';
  var html = '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + esc(title) + '</title>' +
    '<meta name="description" content="' + esc(desc) + '">' +
    '<meta property="og:type" content="website"><meta property="og:site_name" content="Laps by MT3UK">' +
    '<meta property="og:title" content="' + esc(title) + '"><meta property="og:description" content="' + esc(desc) + '">' +
    '<meta property="og:url" content="' + esc(page) + '">' +
    '<meta property="og:image" content="' + esc(image) + '">' +
    '<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="' + esc(title) + '">' +
    '<meta name="twitter:description" content="' + esc(desc) + '">' +
    '<meta name="twitter:image" content="' + esc(image) + '">' +
    '<meta http-equiv="refresh" content="0;url=' + esc(target) + '">' +
    '<link rel="canonical" href="' + esc(page) + '"></head><body>' +
    '<p>Opening Laps: <a href="' + esc(target) + '">add a session</a></p>' +
    '<script>location.replace(' + JSON.stringify(target) + ');</script></body></html>';
  var res = new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  res.headers.set('Cache-Control', 'public, max-age=300');
  return res;
}
async function handleSharePublic(request, env, slot) {
  var res = json(Object.assign({ success: true, slot: slot }, trackShareView(await getSharePictures(env, slot))));
  res.headers.set('Cache-Control', 'public, max-age=300');
  return res;
}
// Every slot's version in one answer, for the share buttons (two keys, both read with get()).
async function handleShareVersions(request, env) {
  var out = {}, slots = Object.keys(SHARE_SLOTS);
  for (var i = 0; i < slots.length; i++) out[slots[i]] = (await getSharePictures(env, slots[i])).version || 0;
  var res = json({ success: true, versions: out });
  res.headers.set('Cache-Control', 'public, max-age=300');
  return res;
}
async function handleShareAdmin(request, env, slot) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var state = await getSharePictures(env, slot);
  if (request.method === 'GET') return json(Object.assign({ success: true, slot: slot }, trackShareView(state, true)));
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var action = String((body && body.action) || ''), item = state.items.filter(function (i) { return i.id === body.id; })[0];
  if (action === 'rotate') state.rotate = !!body.on;
  else if (action === 'use' && item) { state.current = item.id; state.rotate = false; }
  else if (action === 'caption' && item) item.caption = trackText(body.caption, 200);
  else if (action === 'delete' && item) {
    state.items = state.items.filter(function (i) { return i !== item; });
    if (state.current === item.id) state.current = '';
    try { await env.GALLERY_BUCKET.delete(item.file); } catch (e) { /* the record is what matters */ }
  } else return json({ success: false, message: 'Unknown action' }, 400);
  await putSharePictures(env, slot, state);
  return json(Object.assign({ success: true, slot: slot }, trackShareView(state, true)));
}
async function handleShareImage(request, env, slot) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var form;
  try { form = await request.formData(); } catch (e) { return json({ success: false, message: 'Send the picture as a form upload' }, 400); }
  var file = form.get('file');
  if (!file || typeof file === 'string' || !file.arrayBuffer) return json({ success: false, message: 'No picture was sent' }, 400);
  if (!/^image\/(jpeg|png|webp)$/.test(file.type || '')) return json({ success: false, message: 'The picture must be a JPEG, PNG or WebP' }, 400);
  var bytes = await file.arrayBuffer();
  if (bytes.byteLength > TRACK_SHARE_MAX_BYTES) return json({ success: false, message: 'The picture must be under 400 KB: chat apps drop bigger previews' }, 413);
  var state = await getSharePictures(env, slot);
  if (state.items.length >= TRACK_SHARE_MAX_ITEMS) return json({ success: false, message: 'There are already ' + TRACK_SHARE_MAX_ITEMS + ' pictures. Delete one first.' }, 400);
  var id = randomToken().slice(0, 12), ext = file.type === 'image/png' ? '.png' : file.type === 'image/webp' ? '.webp' : '.jpg';
  var shareKey = SHARE_SLOTS[slot].prefix + id + ext;
  await env.GALLERY_BUCKET.put(shareKey, bytes, { httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=31536000, immutable' } });
  var item = { id: id, kind: form.get('kind') === 'photo' ? 'photo' : 'session', file: shareKey, caption: trackText(form.get('caption'), 200), label: trackText(form.get('label'), 80), at: new Date().toISOString() };
  var sid = trackId(form.get('sessionId'));
  if (sid) item.sessionId = sid;
  state.items.push(item);
  await putSharePictures(env, slot, state);
  return json(Object.assign({ success: true, slot: slot, id: id }, trackShareView(state, true)));
}

// The admin picking a build gallery photo for a preview picture: the page draws it onto a canvas, so it comes through
// here with open CORS headers rather than straight from the public bucket. One object read, admin only.
async function handleShareGalleryPhoto(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var file = new URL(request.url).searchParams.get('file') || '';
  if (!/^[^\/\\]+\.(jpe?g|png|webp)$/i.test(file)) return json({ success: false, message: 'Not a gallery photo' }, 400);
  var obj = await env.GALLERY_BUCKET.get('gallery/' + file);
  if (!obj) return json({ success: false, message: 'That photo is not in the gallery' }, 404);
  return new Response(obj.body, { headers: { 'Content-Type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/jpeg', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'private, max-age=300' } });
}

async function handleTrackTracks(request, env) {
  var res = json({ success: true, extra: await getJsonKey(env, 'track-library', { venues: [] }) });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}

async function handleTrackRequest(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var list = await getJsonKey(env, 'track-requests', []);
  var mineRecent = list.filter(function (r) { return r.from === email && !r.done; }).length;
  if (mineRecent >= 10) return json({ success: false, message: 'You already have requests waiting. We\'ll get to them soon.' }, 429);
  var outline = cleanNumArrays(body.outline, 2).slice(0, 400).map(function (p) { return p.slice(0, 2); });
  var req = {
    id: randomToken().slice(0, 12), at: new Date().toISOString(), from: email,
    kind: ['drag', 'sprint'].indexOf(body.kind) !== -1 ? body.kind : 'circuit', hill: body.kind === 'sprint' && !!body.hill,
    organizer: ['drag', 'sprint'].indexOf(body.kind) === 1 ? trackText(body.organizer, 40) : '',
    name: trackText(body.name, 60), note: trackText(body.note, 300),
    venueId: trackId(body.venueId), layoutId: trackId(body.layoutId), startLine: trackLine(body.startLine), finishLine: trackLine(body.finishLine), lapLength: trackNum(body.lapLength, 0, 30000),
    lat: trackNum(body.lat, -90, 90), lng: trackNum(body.lng, -180, 180), outline: outline
  };
  if (req.lat === null && outline.length) { req.lat = outline[0][0]; req.lng = outline[0][1]; }
  if (req.lat === null) return json({ success: false, message: 'Where is it? The request needs a position.' }, 400);
  // A member who has just added a course themselves (live now) is not asked about it a second time.
  if (req.venueId && list.some(function (r) { return r.from === email && r.added && r.venueId === req.venueId && Date.now() - Date.parse(r.at) < 6 * 3600 * 1000; })) return json({ success: true });
  // One waiting request per course is enough.
  if (req.venueId && list.some(function (r) { return !r.done && r.venueId === req.venueId && (r.layoutId || '') === (req.layoutId || '') && (r.organizer || '') === (req.organizer || ''); })) return json({ success: true });
  list.unshift(req);
  await env.VOTES.put('track-requests', JSON.stringify(list.slice(0, 200)));
  // A note to the admin, as for early access (best effort: the request is kept either way).
  try {
    var what = req.kind === 'drag' ? 'drag strip' : req.kind === 'sprint' ? 'sprint or hill climb course' : 'track';
    var subject = 'New ' + what + ' request: ' + (req.name || 'unnamed');
    var text = subscriberLabel(await publicNameFor(env, email), email) + ' has uploaded a session at a ' + what + ' MT3UK does not have yet.\n\n' +
      'Name: ' + (req.name || 'not given') + '\n' + (req.organizer ? 'Organiser: ' + req.organizer + '\n' : '') + (req.note ? 'Note: ' + req.note + '\n' : '') +
      (req.lat !== null ? 'Position: ' + req.lat.toFixed(4) + ', ' + req.lng.toFixed(4) + '\n' : '') +
      '\nApprove and add it, or dismiss it, on the Tracks panel: ' + MY_BUILDS_SITE_URL + '/track-admin.html#grp-tracks';
    await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text), subject, '/track-admin.html#tracks-wrap');
  } catch (e) { /* the request is saved */ }
  return json({ success: true });
}

// A member adds the track, course or layout themselves from the Add a session page, instead of waiting for the
// admin: the same course "Approve and add track" would build from their lines, live at once and flagged for the
// admin's review (the request stays in the Admin bell, marked as added). Behind the early preview gate like saves.
async function handleTrackCourseAdd(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var sprint = body.kind === 'sprint';
  var outline = cleanNumArrays(body.outline, 2).slice(0, 400).map(function (p) { return p.slice(0, 2); });
  var req = {
    id: randomToken().slice(0, 12), at: new Date().toISOString(), from: email, added: true,
    kind: sprint ? 'sprint' : 'circuit', hill: sprint && !!body.hill, organizer: sprint ? trackText(body.organizer, 40) : '',
    name: trackText(body.name, 60), layoutName: sprint ? '' : trackText(body.layoutName, 40), note: 'Added by the member: check the lines',
    venueId: trackId(body.venueId), layoutId: '', startLine: trackLine(body.startLine), finishLine: sprint ? trackLine(body.finishLine) : null, lapLength: trackNum(body.lapLength, 0, 30000),
    lat: trackNum(body.lat, -90, 90), lng: trackNum(body.lng, -180, 180), outline: outline
  };
  if (req.lat === null && outline.length) { req.lat = outline[0][0]; req.lng = outline[0][1]; }
  if (!req.name && !req.venueId) return json({ success: false, message: 'Enter the track name.' }, 400);
  if (!req.startLine || (sprint && !req.finishLine)) return json({ success: false, message: sprint ? 'The course needs a start and a finish line first.' : 'The track needs a start line first.' }, 400);
  if (req.lat === null) return json({ success: false, message: 'Where is it? The track needs a position.' }, 400);
  var list = await getJsonKey(env, 'track-requests', []);
  if (list.filter(function (r) { return r.from === email && !r.done; }).length >= 10) return json({ success: false, message: 'You already have tracks waiting for review. We\'ll get to them soon.' }, 429);
  var added = await addTrackFromRequest(env, req, { review: true });
  if (added.error) return json({ success: false, message: added.error }, 400);
  req.venueId = added.venueId; req.layoutId = added.layoutId;
  list.unshift(req);
  await env.VOTES.put('track-requests', JSON.stringify(list.slice(0, 200)));
  try {
    var what = sprint ? 'sprint or hill climb course' : 'track';
    var subject = 'New ' + what + ' added by a member: ' + req.name;
    var text = subscriberLabel(await publicNameFor(env, email), email) + ' has added a ' + what + ' to the list from their session, so it is live and timing sessions now.\n\n' +
      'Name: ' + req.name + '\n' + (req.organizer ? 'Organiser: ' + req.organizer + '\n' : '') + 'Position: ' + req.lat.toFixed(4) + ', ' + req.lng.toFixed(4) + '\n' +
      '\nCheck its lines on the Tracks panel and mark it reviewed: ' + MY_BUILDS_SITE_URL + '/track-admin.html#grp-tracks';
    await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text), subject, '/track-admin.html#tracks-wrap');
  } catch (e) { /* the track is added */ }
  return json({ success: true, venueId: added.venueId, layoutId: added.layoutId, relinked: added.relinked, library: await getTrackLibrary(env) });
}
// The admin has looked at a member-added track: it is an ordinary listed track from here.
async function clearTrackReview(env, venueId) {
  var extra = await getJsonKey(env, 'track-library', { venues: [] });
  var v = (extra.venues || []).find(function (x) { return x.id === venueId; });
  if (!v || !v.review) return;
  delete v.review;
  await env.VOTES.put('track-library', JSON.stringify({ venues: extra.venues }));
}

async function handleTrackAdminTracks(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var extra = await getJsonKey(env, 'track-library', { venues: [] });
  if (request.method === 'GET') return json({ success: true, extra: extra, library: await getTrackLibrary(env) });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var venues = (extra.venues || []).slice();
  if (body.remove) {
    var rid = trackId(body.remove);
    venues = venues.filter(function (v) { return v.id !== rid; });
    venues.push({ id: rid, removed: true });
  } else {
    var bv = body.venue;
    // A new entry whose name is already listed (the same place as a sprint, hill climb or track day) gets its own id
    // instead of overwriting the other one.
    if (bv && typeof bv === 'object' && !bv.id) {
      var lib = await getTrackLibrary(env), baseId = trackId(bv.name);
      if (baseId && lib.venues.some(function (x) { return x.id === baseId; })) {
        var kindId = bv.type === 'sprint' ? (bv.hill ? 'hill-climb' : 'sprint') : bv.type === 'drag' ? 'drag' : 'circuit', nid = baseId + '-' + kindId, n = 2;
        while (lib.venues.some(function (x) { return x.id === nid; })) nid = baseId + '-' + kindId + '-' + (n++);
        bv = Object.assign({}, bv, { id: nid });
      }
    }
    var v = cleanTrackVenue(bv);
    if (!v) return json({ success: false, message: 'A track needs a name and a centre (latitude and longitude).' }, 400);
    venues = venues.filter(function (x) { return x.id !== v.id; });
    venues.push(v);
  }
  await env.VOTES.put('track-library', JSON.stringify({ venues: venues }));
  var relinkedHand = 0;
  if (!body.remove) { try { relinkedHand = await relinkRequestsToVenue(env, v); } catch (err) { /* the course is saved either way */ } }
  return json({ success: true, relinked: relinkedHand, library: await getTrackLibrary(env) });
}

// The admin, from the Add a session page: makes the lines they just set the
// official ones for that course, straight away (no request to wait on). The
// admin viewer token proves who they are; the new course is linked to their
// own saved sessions the same way "Approve and add track" does it.
async function handleTrackAdminCourse(request, env) {
  if (!(await trackAdminOrViewer(request, env))) return json({ success: false, message: 'Unauthorised' }, 401);
  var email = await resolveSession(request, env);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var kind = ['sprint'].indexOf(body.kind) !== -1 ? 'sprint' : 'circuit';
  var req = {
    kind: kind, hill: kind === 'sprint' && !!body.hill, name: trackText(body.name, 60), organizer: kind === 'sprint' ? trackText(body.organizer, 40) : '',
    // A layout given without replace is only filled in when it has no line yet (addTrackFromRequest refuses one that has).
    venueId: trackId(body.venueId), layoutId: body.layoutId ? trackId(body.layoutId) : '', replace: !!body.replace && !!body.layoutId,
    startLine: trackLine(body.startLine), finishLine: kind === 'sprint' ? trackLine(body.finishLine) : null,
    lapLength: trackNum(body.lapLength, 0, 30000), lat: trackNum(body.lat, -90, 90), lng: trackNum(body.lng, -180, 180), from: email || ''
  };
  if (req.lat === null || req.lng === null) return json({ success: false, message: 'Where is it? The course needs a position.' }, 400);
  var added = await addTrackFromRequest(env, req);
  if (added.error) return json({ success: false, message: added.error }, 400);
  return json({ success: true, relinked: added.relinked, venueId: added.venueId, layoutId: added.layoutId, library: await getTrackLibrary(env) });
}

async function handleTrackAdminRequests(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var list = await getJsonKey(env, 'track-requests', []);
  if (request.method === 'GET') {
    return json({ success: true, requests: list.map(function (r) { var o = Object.assign({}, r); o.from = maskEmailForAdmin(r.from); return o; }) });
  }
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var req = list.find(function (r) { return r.id === body.id; });
  if (!req) return json({ success: false, message: 'Request not found' }, 404);
  var relinked = 0, filled = false;
  if (body.action === 'add') {
    if (req.done) return json({ success: false, message: 'This request is already done.' }, 400);
    var added = await addTrackFromRequest(env, req);
    if (added.error) return json({ success: false, message: added.error }, 400);
    relinked = added.relinked; filled = !!added.filled;
    req.venueId = added.venueId; req.layoutId = added.layoutId;
  }
  req.done = body.action === 'approve' || body.action === 'add' ? 'approved' : 'dismissed';
  req.doneAt = new Date().toISOString();
  await env.VOTES.put('track-requests', JSON.stringify(list));
  if (req.added && req.venueId) await clearTrackReview(env, req.venueId);
  return json({ success: true, relinked: relinked, filled: filled, library: body.action === 'add' ? await getTrackLibrary(env) : undefined });
}

// Links a member's own saved sessions to a course: same kind, not on a course
// yet, and either the same venue name or a start line within 60 m of the
// request's. Returns how many were linked. Admin routes only.
async function linkMemberSessions(env, req, venue, layout) {
  var sprint = req.kind === 'sprint', relinked = 0, email = req.from;
  if (!email || !layout) return 0;
  var line = req.startLine || layout.startLine || null;
  var lib = await getTrackLibrary(env);
  // On a course that still exists. A session pointing at a course that was renamed or removed counts as unlinked.
  function onCourse(x) {
    if (!x.layoutId) return false;
    var v = (lib.venues || []).find(function (vv) { return vv.id === x.venueId; });
    return !!(v && (v.layouts || []).some(function (l) { return l.id === x.layoutId; }));
  }
  var index = await getJsonKey(env, 'track-index:' + (await ownerKey(email)), []);
  for (var i = 0; i < index.length; i++) {
    var e = index[i];
    if (e.type !== (sprint ? 'sprint' : 'track') || onCourse(e)) continue;
    var rec = await getTrackSession(env, e.id);
    if (!rec || onCourse(rec) || rec.street) continue;
    var oldBoard = trackBoardKey(rec);
    var near = line && rec.startLine && trackDist(rec.startLine[0], line[0]) <= 60 && trackDist(rec.startLine[1], line[1]) <= 60;
    var same = trackText(rec.venue, 60).toLowerCase() === String(venue.name || '').toLowerCase();
    // A renamed track still matches by place: the session started inside the venue's radius.
    var inside = !!(rec.origin && rec.origin.length === 2 && venue.lat != null && trackDist([venue.lat, venue.lng], rec.origin) <= (venue.radius || 1500));
    if (!near && !same && !inside) continue;
    if (req.organizer && rec.organizer && rec.organizer.toLowerCase() !== req.organizer.toLowerCase()) continue;
    rec.venueId = venue.id; rec.venue = venue.name; rec.layoutId = layout.id;
    rec.layout = layout.name;
    if (!(await putTrackSession(env, rec))) continue;
    await putTrackIndexes(env, email, rec);
    if (oldBoard && oldBoard !== trackBoardKey(rec)) await refreshTrackBoard(env, oldBoard, rec.carId);
    relinked++;
  }
  return relinked;
}

// The layout of a circuit that a lap of this length belongs to (within 12%), or its only layout (within 35%). Null when none.
function layoutByLength(layouts, length) {
  layouts = layouts || [];
  var best = null;
  if (length > 0) layouts.forEach(function (l) {
    var e = l.length ? Math.abs(length - l.length) / l.length : 1;
    if (e < 0.12 && (!best || e < best.e)) best = { l: l, e: e };
  });
  if (best) return best.l;
  // The only layout, unless the lap is clearly another length (over 35% out).
  var only = layouts.length === 1 ? layouts[0] : null;
  return only && (!(length > 0) || !only.length || Math.abs(length - only.length) / only.length <= 0.35) ? only : null;
}

// After the admin saves a course by hand: links the waiting or approved
// requests' members' sessions to it (the course for a sprint request is the
// one with the same organiser; for a circuit, the request's own layout).
async function relinkRequestsToVenue(env, venue) {
  var list = await getJsonKey(env, 'track-requests', []);
  var total = 0;
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    if (r.kind === 'drag' || !r.from || (r.venueId && r.venueId !== venue.id)) continue;
    if (!r.venueId && trackText(r.name, 60).toLowerCase() !== String(venue.name || '').toLowerCase() &&
      !(r.lat != null && r.lng != null && venue.lat != null && trackDist([venue.lat, venue.lng], [r.lat, r.lng]) <= (venue.radius || 1500))) continue;
    if ((r.kind === 'sprint') !== (venue.type === 'sprint')) continue;
    var layout = (venue.layouts || []).find(function (l) {
      return r.kind === 'sprint' ? !!r.organizer && String(l.organizer || l.name).toLowerCase() === r.organizer.toLowerCase() : l.id === r.layoutId;
    });
    // A track day at a place that was not listed has no layout of its own to name: the circuit just added by hand takes
    // it by lap length (within 12%), or as its only layout.
    if (!layout && r.kind !== 'sprint') layout = layoutByLength(venue.layouts, r.lapLength);
    // A sprint course renamed by hand (just "Course", no organiser): when it is the only one with no organiser, it is the one.
    if (!layout && r.kind === 'sprint') {
      var open = (venue.layouts || []).filter(function (l) { return !l.organizer; });
      if (open.length === 1) layout = open[0];
    }
    if (layout) total += await linkMemberSessions(env, r, venue, layout);
  }
  return total;
}

// "Approve and add track": makes the circuit or sprint course from what the
// member marked (the start and finish lines, the length and the position),
// then links that member's saved sessions for it to the new course so they
// reach the leaderboard. Admin only, so the list() free reads here are fine.
async function addTrackFromRequest(env, req, opts) {
  if (req.kind === 'drag') return { error: 'Drag strips are added by hand: they need a venue radius.' };
  if (!req.startLine) return { error: 'This request has no start line to build a course from.' };
  var sprint = req.kind === 'sprint';
  if (sprint && !req.finishLine) return { error: 'A sprint or hill climb needs a finish line, and this request has none.' };
  var extra = await getJsonKey(env, 'track-library', { venues: [] });
  var library = await getTrackLibrary(env);
  var venues = (extra.venues || []).slice();
  // A listed layout with no official line yet: the request fills it in.
  if (req.layoutId && req.venueId) {
    var lv = (library.venues || []).find(function (v) { return v.id === req.venueId; });
    var ll = lv && (lv.layouts || []).find(function (l) { return l.id === req.layoutId; });
    if (ll) {
      // req.replace: the admin moving a course's official lines on the map. A request never does.
      if (ll.startLine && !req.replace) return { error: 'That course already has official lines. Dismiss this request.' };
      var upd = JSON.parse(JSON.stringify(lv));
      var ul = upd.layouts.find(function (l) { return l.id === req.layoutId; });
      ul.startLine = req.startLine;
      if (sprint) ul.finishLine = req.finishLine;
      if (!ul.length && req.lapLength) ul.length = Math.round(req.lapLength);
      if (sprint && req.organizer && !ul.organizer) ul.organizer = req.organizer;
      var cleanV = cleanTrackVenue(upd);
      if (!cleanV) return { error: 'Could not update that course.' };
      venues = venues.filter(function (x) { return x.id !== cleanV.id; });
      venues.push(cleanV);
      await env.VOTES.put('track-library', JSON.stringify({ venues: venues }));
      var filledLayout = cleanV.layouts.find(function (l) { return l.id === req.layoutId; });
      return { venueId: cleanV.id, layoutId: req.layoutId, relinked: await linkMemberSessions(env, req, cleanV, filledLayout), filled: true };
    }
  }
  var existing = req.venueId ? (library.venues || []).find(function (v) { return v.id === req.venueId; }) : null;
  var wantType = sprint ? 'sprint' : 'circuit';
  if (existing && existing.type !== wantType) existing = null;
  // A request with no track picked (it was made before the track was listed) joins the listed one of the same kind
  // with its name, or that its position falls inside: a track day at a place that is also listed as a sprint joins
  // the circuit, not the sprint.
  if (!existing && !req.venueId && !(opts && opts.review)) {
    var rname = trackText(req.name, 60).toLowerCase();
    existing = (library.venues || []).find(function (v) {
      return v.type === wantType && rname && String(v.name || '').toLowerCase() === rname &&
        !(req.lat != null && req.lng != null && v.lat != null && trackDist([v.lat, v.lng], [req.lat, req.lng]) > Math.max(v.radius || 1500, 5000));
    }) ||
      (req.lat != null && req.lng != null ? (library.venues || []).find(function (v) { return v.type === wantType && v.lat != null && trackDist([v.lat, v.lng], [req.lat, req.lng]) <= (v.radius || 1500); }) : null) || null;
  }
  // A layout added to a listed track by a member is named by them (Abingdon, "Short Circuit"), not for the track.
  var layout = { name: (sprint && req.organizer) || (!sprint && trackText(req.layoutName, 40)) || trackText(req.name, 60) || (sprint ? 'Course' : 'Layout'), length: req.lapLength || 0, startLine: req.startLine, sectors: [], corners: [] };
  if (sprint) { layout.finishLine = req.finishLine; if (req.organizer) layout.organizer = req.organizer; }
  var venue;
  if (existing) {
    venue = JSON.parse(JSON.stringify(existing));
    venue.layouts = (venue.layouts || []).slice();
    // A layout listed by hand with no line yet (and the same length, or the only one) is filled in, not copied.
    // A member who named the layout (a different layout at a listed track) never fills one in by length: only a layout
    // with no line and that very name is filled, otherwise theirs is a new layout beside the others.
    var wantName = !sprint ? trackText(req.layoutName, 40).toLowerCase() : '';
    // A layout of that name that already has a line is not added again: the member picks it instead.
    var sameName = wantName ? venue.layouts.find(function (l) { return l.startLine && String(l.name || '').toLowerCase() === wantName; }) : null;
    if (sameName) return { error: 'A layout called "' + sameName.name + '" is already listed at ' + venue.name + '. Pick it in the Layout row instead, or give this one a different name.' };
    var fill = sprint ? (req.organizer ? venue.layouts.find(function (l) { return !l.startLine && String(l.organizer || l.name).toLowerCase() === req.organizer.toLowerCase(); }) : null)
      : wantName ? venue.layouts.find(function (l) { return !l.startLine && String(l.name || '').toLowerCase() === wantName; }) || null
      : layoutByLength(venue.layouts.filter(function (l) { return !l.startLine; }), req.lapLength);
    if (fill) {
      fill.startLine = req.startLine;
      if (sprint) fill.finishLine = req.finishLine;
      if (!fill.length && req.lapLength) fill.length = Math.round(req.lapLength);
      layout = fill;
    } else {
      var base = trackId(layout.name) || 'course', lid = base, n = 2;
      while (venue.layouts.some(function (l) { return l.id === lid; })) lid = base + '-' + (n++);
      layout.id = lid;
      venue.layouts.push(layout);
    }
  } else {
    layout.id = (sprint && trackId(req.organizer)) || 'course';
    venue = { id: trackId(req.name), name: trackText(req.name, 60), type: wantType, lat: req.lat, lng: req.lng, radius: sprint ? 1500 : 2000, layouts: [layout] };
    // A sprint-type place named for a hill climb is listed as one (the admin can change it on the Tracks panel).
    if (sprint && (req.hill || /hill\s*-?\s*climb/i.test(req.name || ''))) venue.hill = true;
    if (!venue.id || !venue.name) return { error: 'The request needs a name to make a track.' };
    // The same place listed as another kind (a sprint and a track day) gets its own id, as when added by hand.
    var taken = (library.venues || []).find(function (v) { return v.id === venue.id; });
    if (taken && taken.type === wantType) return { error: 'A track called "' + taken.name + '" is already listed. Pick that track in the request or rename this one.' };
    var kindId = sprint ? 'sprint' : 'circuit', baseId = venue.id, nid = baseId, k = 1;
    while ((library.venues || []).some(function (v) { return v.id === nid; })) { nid = baseId + '-' + kindId + (k > 1 ? '-' + k : ''); k++; }
    venue.id = nid;
  }
  if (opts && opts.review) venue.review = true;
  var clean = cleanTrackVenue(venue);
  if (!clean) return { error: 'Could not build a track from this request.' };
  venues = venues.filter(function (x) { return x.id !== clean.id; });
  venues.push(clean);
  await env.VOTES.put('track-library', JSON.stringify({ venues: venues }));
  var made = clean.layouts.find(function (l) { return l.id === layout.id; }) || clean.layouts[clean.layouts.length - 1];
  var relinked = await linkMemberSessions(env, req, clean, made);
  return { venueId: clean.id, layoutId: made.id, relinked: relinked };
}

function maskEmailForAdmin(email) {
  var m = String(email || '').match(/^(.)(.*)(@.*)$/);
  return m ? m[1] + '***' + m[3] : '';
}

// "Why is this session not on a leaderboard?" The reasons, in plain words, for a session (a full record, or a
// summary from the member's list), given the track list and the board's entries (an array, or null when it has no
// board). Used for one session (the admin pastes a link) and for the list of every problem.
// A session whose track (or layout) is no longer in the track list: the listed track it most likely belongs to, and its
// layout, by name (ignoring words like hill climb or circuit) or by where it was, and the layout by length or as
// the only one. Null when there is no clear match.
function trackRelinkCandidate(lib, rec) {
  if (rec.type !== 'track' && rec.type !== 'sprint') return null;
  var want = rec.type === 'sprint' ? 'sprint' : 'circuit';
  function plain(n) { return String(n || '').toLowerCase().replace(/\bhill\s*-?\s*climb\b|\bhillclimb\b|\bhill\b|\bsprint\b|\bcircuit\b|\bairfield\b|\btrack day\b/g, '').replace(/[^a-z0-9]/g, ''); }
  var name = plain(rec.venue), origin = rec.origin && rec.origin.length === 2 ? rec.origin : null;
  var venues = (lib.venues || []).filter(function (v) { return v.type === want && (v.layouts || []).length; });
  var venue = venues.find(function (v) { return name && plain(v.name) === name; }) ||
    (origin ? venues.find(function (v) { return v.lat != null && trackDist([v.lat, v.lng], origin) <= Math.min(v.radius || 1500, 3000); }) : null);
  if (!venue) return null;
  var layouts = venue.layouts || [], layout = null;
  if (rec.layoutId) layout = layouts.find(function (l) { return l.id === rec.layoutId; });
  if (!layout && rec.organizer) layout = layouts.find(function (l) { return String(l.organizer || l.name).toLowerCase() === String(rec.organizer).toLowerCase(); });
  if (!layout) layout = layoutByLength(layouts, rec.type === 'sprint' ? (rec.distance || 0) : 0);
  return layout ? { venue: venue, layout: layout } : null;
}

function trackBoardWhy(rec, lib, entries) {
  var venue = rec.venueId ? (lib.venues || []).find(function (v) { return v.id === rec.venueId; }) : null;
  var layout = venue ? (venue.layouts || []).find(function (l) { return l.id === rec.layoutId; }) : null;
  var key = trackBoardKey(rec), reasons = [], fixable = false;
  function bad(t) { reasons.push(t); fixable = true; }
  if (rec.type === 'other') reasons.push('Its type is Other, which is never on a leaderboard. The member can change the type in Session settings.');
  if (rec.street) reasons.push('It is an admin street run, which is never on a leaderboard.');
  if (rec.pendingCourse) bad('It was saved without times because its course ("' + rec.pendingCourse + '") is not listed yet. Approve the request on the Tracks panel.');
  if (rec.type === 'drag') {
    if (!rec.venueId) bad('No drag strip was matched.');
    else if (!rec.atVenue) reasons.push('The run was not at the strip, so it is not on its board.');
    if (rec.unlisted) bad('The strip is not listed yet (a request is waiting on the Tracks panel).');
  } else if (rec.type !== 'other') {
    if (!rec.venueId) bad('No track was matched (it says "' + (rec.venue || 'no name') + '"). Its track is not listed, so a request is waiting on the Tracks panel: Approve and add track links it.');
    else if (!venue) {
      var cand = trackRelinkCandidate(lib, rec);
      bad('Its track (' + rec.venueId + ') is no longer in the track list.' + (cand ? ' It looks like ' + cand.venue.name + ', ' + cand.layout.name + ': Repair links the session to it.' : ' No listed track matches its name or place, so it needs a track adding on the Tracks panel.'));
    }
    if (rec.venueId && venue && !rec.layoutId) bad('No layout or course was matched at ' + venue.name + ' (the lap length or start line did not fit a listed one). A layout request is waiting on the Tracks panel.');
    else if (rec.layoutId && venue && !layout) {
      var cand2 = trackRelinkCandidate(lib, rec);
      bad('Its layout (' + rec.layoutId + ') is no longer listed at ' + venue.name + '.' + (cand2 ? ' It looks like ' + cand2.layout.name + ': Repair links the session to it.' : ''));
    }
    if (venue && rec.type === 'track' && venue.type !== 'circuit') bad(venue.name + ' is listed as a ' + (venue.type === 'sprint' ? (venue.hill ? 'hill climb' : 'sprint') : venue.type) + ', not a circuit, so a track day there belongs to a circuit entry of its own.');
    if (venue && rec.type === 'sprint' && venue.type !== 'sprint') bad(venue.name + ' is listed as a circuit, so a sprint there belongs to a sprint entry of its own.');
    // The member called it a hill climb, but the track is listed as a sprint, so it is on the Sprint leaderboard.
    if (venue && rec.type === 'sprint' && venue.type === 'sprint' && rec.hill && !venue.hill && !/\bhill\s*-?\s*climb\b|\bhillclimb\b/i.test(venue.name || '')) bad('This session is a hill climb, but ' + venue.name + ' is listed as a sprint, so it is on the Sprint leaderboard. Repair marks the track as a hill climb.');
  }
  if (rec.privacy === 'private') reasons.push('Its sharing is "Only me", so it is not on any board. The member turns Shared on in Session settings.');
  if (rec.offBoard) reasons.push('It was taken off the leaderboard by the admin.');
  var score = rec.type === 'drag' ? rec.quarter : rec.bestTime;
  if (!score && rec.type !== 'other') bad('It has no timed ' + (rec.type === 'drag' ? 'quarter mile' : rec.type === 'sprint' ? 'run' : 'lap') + ', so there is nothing to rank.');
  var mine = entries ? entries.find(function (e) { return e.sessionId === rec.id; }) : null;
  var tab = rec.type === 'drag' ? 'Drag' : rec.type === 'sprint' ? (venue ? (venue.hill || /hill\s*-?\s*climb|hillclimb/i.test(venue.name || '')) : (rec.hill || /hill\s*-?\s*climb|hillclimb/i.test(rec.venue || ''))) ? 'Hill climb' : 'Sprint' : 'Track days';
  var onBoard = !!mine;
  var shared = rec.privacy !== 'private' && !rec.street && !rec.offBoard;
  if (key && shared && !onBoard && !fixable && score) { bad('Everything looks right, but the board has no entry for this car yet. Rebuild all leaderboards on the Tracks panel (or save the session again) to refresh it.'); }
  return { key: key, tab: tab, reasons: reasons, onBoard: onBoard, fixable: fixable && shared, venue: venue, layout: layout, mine: mine || null };
}

async function handleTrackAdminBoardCheck(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var raw = String(new URL(request.url).searchParams.get('id') || '');
  var m = raw.match(/[?&]s=([a-f0-9]{8,40})/) || raw.match(/\b([a-f0-9]{8,40})\b/);
  var rec = m ? await getTrackSession(env, m[1]) : null;
  if (!rec) return json({ success: false, message: 'No session with that link or id.' }, 404);
  var lib = await getTrackLibrary(env), key = trackBoardKey(rec);
  var entries = key ? await getJsonKey(env, key, []) : null;
  var why = trackBoardWhy(rec, lib, entries);
  var reasons = why.reasons.slice(), repairable = false;
  // The lists the board is built from: the member's list, and the car's shared list (what a board reads).
  if (key && rec.privacy !== 'private' && !rec.street && !rec.offBoard) {
    var shared = await getJsonKey(env, 'track-public:' + rec.carId, []);
    var inShared = shared.find(function (x) { return x.id === rec.id; });
    if (!inShared) { reasons.push('The car\'s shared list does not have this session, so a board cannot include it. Repair rebuilds the lists from the session.'); repairable = true; }
    else if (trackBoardKey(inShared) !== key) { reasons.push('The car\'s shared list has this session under another board (' + (trackBoardKey(inShared) || 'none') + '). Repair rebuilds the lists from the session.'); repairable = true; }
    var counts = await getJsonKey(env, 'track-board-counts', {});
    if (entries && entries.length && !(counts[key] > 0)) { reasons.push('The board has cars but the track list is not counting it, so the venue shows as having no sessions. Repair puts the count back.'); repairable = true; }
    if (why.fixable) repairable = true;
  }
  return json({
    success: true,
    session: { id: rec.id, type: rec.type, hill: !!rec.hill, venue: rec.venue || '', venueId: rec.venueId || '', layout: rec.layout || '', layoutId: rec.layoutId || '', privacy: rec.privacy || '', date: rec.date || '', bestTime: rec.bestTime || null, car: rec.carId },
    board: why.key || '', tab: why.tab, onBoard: why.onBoard, entries: entries ? entries.length : 0, reasons: reasons, repairable: repairable
  });
}

// Every session that was shared but is not on a leaderboard for a reason that can be fixed, with the reason, and every
// board whose list entry is missing from the track list's counts. Admin only, so the list() over members is fine
// (it reads each member's session list and each board once).
async function handleTrackAdminBoardProblems(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var lib = await getTrackLibrary(env);
  var idx = await env.VOTES.list({ prefix: 'track-index:', limit: 700 });
  var boards = {}, counts = await getJsonKey(env, 'track-board-counts', {});
  var total = 0, privateN = 0, onBoardN = 0, other = 0, problems = [], carNames = {}, sharedByCar = {};
  for (var i = 0; i < idx.keys.length; i++) {
    var sessions = await getJsonKey(env, idx.keys[i].name, []);
    for (var j = 0; j < sessions.length; j++) {
      var s = sessions[j];
      total++;
      if (s.privacy === 'private' || s.street) { privateN++; continue; }
      if (s.type === 'other') { other++; continue; }
      var key = trackBoardKey(s);
      if (key && !(key in boards)) boards[key] = await getJsonKey(env, key, []);
      var why = trackBoardWhy(s, lib, key ? boards[key] : null);
      // On a board whose track is no longer listed still counts as a problem: the leaderboard cannot show it.
      if (!why.fixable && (why.onBoard || why.mine)) { onBoardN++; continue; }
      if (!why.fixable) continue;
      if (!(s.carId in carNames)) { var cr = await getCarRecord(env, s.carId); carNames[s.carId] = (cr && cr.name) || 'a build'; }
      // A session the car's shared list does not have cannot be on a board: say so (Repair rebuilds it).
      if (key && !(s.carId in sharedByCar)) sharedByCar[s.carId] = await getJsonKey(env, 'track-public:' + s.carId, []);
      if (key && !sharedByCar[s.carId].some(function (x) { return x.id === s.id; })) why.reasons.push('The car\'s shared list does not have this session, so a board cannot include it. Repair rebuilds the lists from the session.');
      problems.push({ id: s.id, carId: s.carId, board: why.key, car: carNames[s.carId], type: s.type === 'sprint' && why.tab === 'Hill climb' ? 'hill climb' : s.type, venue: s.venue || '', layout: s.layout || '', date: s.date || '', bestTime: s.bestTime || s.quarter || null, tab: why.tab, reasons: why.reasons.filter(function (t) { return !/Only me/.test(t); }) });
    }
  }
  problems.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
  // A board with entries that the track list does not count: its venue shows as "No sessions yet", hidden by default.
  var hidden = Object.keys(boards).filter(function (k) { return boards[k].length && !(counts[k] > 0); }).map(function (k) { return k; });
  return json({ success: true, members: idx.keys.length, more: !idx.list_complete, sessions: total, privateOrStreet: privateN, other: other, onBoard: onBoardN, problems: problems.slice(0, 200), hiddenBoards: hidden });
}

// Brings one board (and the track list's count and top three for it) up to date: for one car, or for every car on it.
async function handleTrackAdminBoardRepair(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var board = String((body && body.board) || '');
  // From a session: its own record is the truth, so the member's list, the car's shared list and the board are all
  // written again from it (the board then follows what the record says it belongs on).
  var sid = String((body && body.sessionId) || '');
  if (/^[a-f0-9]{8,40}$/.test(sid)) {
    var rec = await getTrackSession(env, sid);
    if (!rec) return json({ success: false, message: 'No session with that id.' }, 404);
    // Its track or layout is gone from the list: join the one it looks like.
    var libR = await getTrackLibrary(env), vR = rec.venueId ? (libR.venues || []).find(function (v) { return v.id === rec.venueId; }) : null;
    var relinked = '', relinkedMore = 0, madeHill = '';
    if ((rec.type === 'track' || rec.type === 'sprint') && rec.venueId && (!vR || (rec.layoutId && !(vR.layouts || []).some(function (l) { return l.id === rec.layoutId; })))) {
      var c = trackRelinkCandidate(libR, rec), goneVenueId = rec.venueId;
      if (c) {
        var oldBoard = trackBoardKey(rec);
        rec.venueId = c.venue.id; rec.venue = c.venue.name; rec.layoutId = c.layout.id; rec.layout = c.layout.name;
        if (!(await putTrackSession(env, rec))) return json({ success: false, message: 'Could not save the session.' }, 413);
        relinked = c.venue.name + ', ' + c.layout.name;
        if (oldBoard && oldBoard !== trackBoardKey(rec)) await refreshTrackBoard(env, oldBoard, rec.carId);
        // The member's other sessions at that same gone track belong to the same place.
        var others = (await getJsonKey(env, 'track-index:' + rec.owner, [])).filter(function (x) { return x.id !== rec.id && x.venueId === goneVenueId; }).slice(0, 100);
        for (var oi = 0; oi < others.length; oi++) {
          var r2 = await getTrackSession(env, others[oi].id);
          var c2 = r2 ? trackRelinkCandidate(libR, r2) : null;
          if (!r2 || !c2 || r2.venueId !== goneVenueId) continue;
          var ob2 = trackBoardKey(r2);
          r2.venueId = c2.venue.id; r2.venue = c2.venue.name; r2.layoutId = c2.layout.id; r2.layout = c2.layout.name;
          if (!(await putTrackSession(env, r2))) continue;
          await putTrackIndexesFor(env, r2.owner, r2);
          if (ob2 && ob2 !== trackBoardKey(r2)) await refreshTrackBoard(env, ob2, r2.carId);
          relinkedMore++;
        }
      } else return json({ success: false, message: 'Its track is not in the list and none matches by name or place. Add the track on the Tracks panel first.' }, 400);
    }
    // A hill climb at a track listed as a sprint: the track is marked as a hill climb, which moves its board to that tab.
    madeHill = await markHillTrack(env, rec, libR, 'admin');
    await putTrackIndexesFor(env, rec.owner, rec);
    var key = trackBoardKey(rec);
    if (key) board = key;
  }
  if (!/^((track|sprint)-board:[a-z0-9-]+:[a-z0-9-]+|drag-board:[a-z0-9-]+)$/.test(board)) return json({ success: false, message: sid ? 'That session does not belong on a board.' : 'Unknown board' }, 400);
  var cars = [];
  if (body.carId && /^[A-Za-z0-9_-]{1,80}$/.test(String(body.carId))) cars.push(String(body.carId));
  else (await getJsonKey(env, board, [])).forEach(function (e) { if (e.carId && cars.indexOf(e.carId) === -1) cars.push(e.carId); });
  cars = cars.slice(0, 60);
  for (var i = 0; i < cars.length; i++) await refreshTrackBoard(env, board, cars[i]);
  var counts = await getJsonKey(env, 'track-board-counts', {});
  return json({ success: true, refreshed: cars.length, count: counts[board] || 0, relinked: relinked || undefined, alsoRelinked: relinkedMore || undefined, madeHill: madeHill || undefined });
}

async function handleTrackAdminBoardEntry(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var params = new URL(request.url).searchParams;
  var board = String(params.get('board') || ''), sessionId = String(params.get('session') || '');
  if (!/^((track|sprint)-board:[a-z0-9-]+:[a-z0-9-]+|drag-board:[a-z0-9-]+)$/.test(board)) return json({ success: false, message: 'Unknown board' }, 400);
  var entries = await getJsonKey(env, board, []);
  var entry = entries.find(function (e) { return e.sessionId === sessionId; });
  if (!entry) return json({ success: false, message: 'Not on this leaderboard' }, 404);
  // Kept off the leaderboard; the session stays on the build.
  var rec = await getTrackSession(env, sessionId);
  if (rec) {
    rec.offBoard = true;
    await putTrackSession(env, rec);
  }
  var shared = await getJsonKey(env, 'track-public:' + entry.carId, []);
  shared.forEach(function (s) { if (s.id === sessionId) s.offBoard = true; });
  await env.VOTES.put('track-public:' + entry.carId, JSON.stringify(shared));
  await refreshTrackBoard(env, board, entry.carId);
  return json({ success: true });
}

async function handleTrackCounts(request, env) {
  var res = json({ success: true, counts: await getJsonKey(env, 'track-board-counts', {}), leaders: await getJsonKey(env, 'track-board-leaders', {}) });
  res.headers.set('Cache-Control', 'public, max-age=60');
  return res;
}

// Admin: rebuilds every leaderboard entry from the shared lists, a few cars at
// a time (call again with the cursor until it says done). Used after the board
// entries gained tyres and track parts. list() is fine here: admin only, and
// rarely used.
var TRACK_REBUILD_CARS = 2;
// Admin: bring saved sessions up to date after the timing code changes. The
// timing runs in the browser, so the admin page reads each session and its
// readings here, works it out again and posts it back. Admin only, so
// list() is fine here.
//   GET  /track/admin/retime?cursor=   a page of sessions: id, type, analysis version, readings kept
//   GET  /track/admin/retime?id=       one saved session
//   GET  /track/admin/retime/source?id=  its readings (gzipped)
//   POST /track/admin/retime           { id, session } replaces the timing, keeps the member's details
var TRACK_RETIME_PAGE = 20;
// The admin key, or the admin viewer token the session page holds (the admin moving one session's lines on the map).
async function trackAdminOrViewer(request, env) {
  return eventsAdminAuthorised(request, env) || await isAdminViewerToken(env, request.headers.get('X-Admin-Viewer'));
}

async function handleTrackAdminRetime(request, env) {
  if (!(await trackAdminOrViewer(request, env))) return json({ success: false, message: 'Unauthorised' }, 401);
  var params = new URL(request.url).searchParams;
  if (request.method === 'GET') {
    var one = params.get('id');
    // The list of every session uses KV list(), so it stays on the admin key.
    if (!one && !eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
    if (one) {
      if (!/^[a-f0-9]{8,40}$/.test(one)) return json({ success: false, message: 'Session not found' }, 404);
      var found = await getTrackSession(env, one);
      return found ? json({ success: true, session: found }) : json({ success: false, message: 'Session not found' }, 404);
    }
    var page = await env.VOTES.list({ prefix: 'track-session:', limit: TRACK_RETIME_PAGE, cursor: params.get('cursor') || undefined });
    var recs = (await Promise.all(page.keys.map(function (k) { return getTrackSession(env, k.name.slice('track-session:'.length)); }))).filter(Boolean);
    // Whose each is, as members see them, so the admin's pickers can say: one lookup per car, all at once, and a
    // lookup that fails leaves the name blank rather than failing the page.
    var owners = {};
    await Promise.all(recs.map(function (r) { return r.carId; }).filter(function (c, i, a) { return c && a.indexOf(c) === i; }).map(async function (carId) {
      try {
        var car = await getCarRecord(env, carId), email = car ? await carOwnerEmail(env, car) : null;
        owners[carId] = email ? (publicName(await getProfileRecord(env, email)) || 'MT3UK member') : 'MT3UK member';
      } catch (e) { owners[carId] = ''; }
    }));
    var rows = recs.map(function (rec) {
      return { id: rec.id, type: rec.type, venue: rec.venue || '', date: rec.date || '', best: rec.bestTime || null, version: rec.analysisVersion || 1, hasSource: !!rec.hasSource, street: !!rec.street, privacy: rec.privacy || 'private', owner: owners[rec.carId] || '', venueId: rec.venueId || '', layoutId: rec.layoutId || '' };
    });
    return json({ success: true, sessions: rows, done: !!page.list_complete, cursor: page.list_complete ? '' : page.cursor });
  }
  var body;
  try {
    var buf = await request.arrayBuffer();
    var gzipped = isGzip(buf);
    if (buf.byteLength > (gzipped ? TRACK_SESSION_MAX_BYTES : TRACK_UNZIPPED_MAX_BYTES)) return json({ success: false, message: 'This session is too big to save.' }, 413);
    body = JSON.parse(gzipped ? await gunzipText(buf, TRACK_UNZIPPED_MAX_BYTES) : new TextDecoder().decode(buf));
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }
  if (!body || typeof body !== 'object' || !/^[a-f0-9]{8,40}$/.test(String(body.id || ''))) return json({ success: false, message: 'Invalid request body' }, 400);
  var old = await getTrackSession(env, String(body.id));
  if (!old) return json({ success: false, message: 'Session not found' }, 404);
  var next = cleanTrackSession(body.session, await getTrackLibrary(env));
  if (next.error) return json({ success: false, message: next.error }, 400);
  next.id = old.id;
  next.owner = old.owner;
  next.carId = old.carId;
  next.createdAt = old.createdAt;
  // Street runs and runs at an unlisted strip stay private and off every board.
  next.street = !!old.street;
  // A layout the member picked is theirs to change: an admin re-time never moves the session to another one. The one
  // way through is the Layout (admin) box on the session page, which says who asked (memberAsked): the move is then
  // recorded on the session, counts as the member's own pick from here on, and the member is emailed.
  var asked = trackText(body.memberAsked, 200), movedLayout = (next.layoutId || '') !== (old.layoutId || '');
  if (movedLayout && asked) {
    next.layoutPicked = true;
    next.layoutByAdmin = { at: new Date().toISOString(), note: asked, from: old.layout || '' };
  } else if (old.layoutPicked) {
    if (movedLayout) return json({ success: false, message: 'The member chose this layout (' + (old.layout || old.layoutId) + '), so only they can change it. If they have asked you to, use the Layout (admin) box on the session page.' }, 409);
    next.layoutPicked = true;
    if (old.layoutByAdmin) next.layoutByAdmin = old.layoutByAdmin;
  } else { delete next.layoutPicked; if (old.layoutByAdmin) next.layoutByAdmin = old.layoutByAdmin; }
  if (next.type === 'drag') {
    if (old.unlisted || (!next.atVenue && !old.street)) next.unlisted = true;
    if (!old.street) delete next.outline;
  }
  ['privacy', 'conditions', 'tyres', 'tyreMake', 'tyreModel', 'tyreWidth', 'tyreProfile', 'tyreRim', 'drive', 'temp', 'tempSource', 'weather', 'notes', 'publicNote', 'logger', 'hasSource', 'sourceBytes', 'readingsRefused', 'fileName', 'pads', 'padFrontMake', 'padFrontCompound', 'padRearMake', 'padRearCompound'].forEach(function (k) { if (old[k] !== undefined) next[k] = old[k]; });
  // The saved readings carry no car channels, so a re-time cannot work the Track Mode figures out again: keep the ones the upload made.
  if (old.carData && !next.carData) next.carData = old.carData;
  if (old.carSource && !next.carSource) next.carSource = old.carSource;
  if (next.street || next.unlisted) next.privacy = 'private';
  if (next.privacy === 'board' && !trackBoardKey(next)) next.privacy = 'build';
  var oldBoard = trackBoardKey(old);
  if (!(await putTrackSession(env, next))) return json({ success: false, message: 'This session is too big to save.' }, 413);
  await putTrackIndexesFor(env, old.owner, next);
  if (oldBoard && oldBoard !== trackBoardKey(next)) await refreshTrackBoard(env, oldBoard, next.carId);
  if (movedLayout && asked) await emailLayoutChanged(env, old, next, asked);
  return json({ success: true, session: trackSummary(next) });
}

// Tells the member that MT3UK moved their session to another layout, as they asked. Best effort.
async function emailLayoutChanged(env, old, next, asked) {
  try {
    var car = await getCarRecord(env, next.carId), email = car ? await carOwnerEmail(env, car) : null;
    if (!email) return;
    var when = next.date ? ' on ' + next.date : '';
    await sendMemberEmail(env, email, 'Your Laps session is now on ' + (next.layout || 'another layout'),
      'Hi,\n\nAs you asked (' + asked + '), MT3UK has changed your session at ' + (next.venue || 'the track') + when + ' from ' + (old.layout || 'no layout') + ' to ' + (next.layout || next.layoutId) + '. Its laps were timed again on that layout\'s start line' + (next.bestTime ? ', and its best lap is now ' + trackTimeText(next.bestTime) : '') + '.\n\nThe layout is now yours: nothing MT3UK does will move it again. You can change it yourself in Session settings.\n\n' + LAPS_SITE_URL + '/track.html?s=' + next.id + '\n\nLaps by MT3UK');
  } catch (e) { console.log('Layout email failed:', e.message); }
}

async function handleTrackAdminRetimeSource(request, env) {
  if (!(await trackAdminOrViewer(request, env))) return json({ success: false, message: 'Unauthorised' }, 401);
  var id = String(new URL(request.url).searchParams.get('id') || '');
  if (!/^[a-f0-9]{8,40}$/.test(id)) return json({ success: false, message: 'Session not found' }, 404);
  var buf = await env.VOTES.get('track-source:' + id, 'arrayBuffer');
  if (!buf) return json({ success: false, message: 'No readings were kept for this session.' }, 404);
  // As a plain file of the stored gzip bytes, not Content-Encoding: nothing on the way can re-encode a large one
  // and leave the browser unable to read it. The admin page unzips it itself.
  return new Response(buf, { status: 200, headers: { 'Content-Type': 'application/gzip', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
}

// Driven wheels on a car's saved sessions: the car's current ones (carDrive) go on every session of the car that
// has none, in its record, the owner's list and the car's shared list; with force, on every session (the admin set
// them). Admin only: the rebuild and the Driven wheels panel call it.
async function stampCarDrive(env, carId, force) {
  var record = await getCarRecord(env, carId);
  if (!record) return 0;
  var drive = carDrive(await getCarDetails(env, carId), await getVehicleDrives(env));
  if (!drive) return 0;
  var owner = await carOwnerEmail(env, record);
  var oKey = owner ? 'track-index:' + (await ownerKey(owner)) : '';
  var index = oKey ? await getJsonKey(env, oKey, []) : [];
  var changed = 0, touched = false;
  for (var i = 0; i < index.length; i++) {
    var s = index[i];
    if (s.carId !== carId || s.drive === drive || (s.drive && !force)) continue;
    var rec = await getTrackSession(env, s.id);
    if (rec) { rec.drive = drive; await putTrackSession(env, rec); }
    s.drive = drive; touched = true; changed++;
  }
  if (touched) await env.VOTES.put(oKey, JSON.stringify(index));
  var pKey = 'track-public:' + carId, shared = await getJsonKey(env, pKey, []), pt = false;
  shared.forEach(function (s) { if (s.drive !== drive && (!s.drive || force)) { s.drive = drive; pt = true; } });
  if (pt) await env.VOTES.put(pKey, JSON.stringify(shared));
  return changed;
}

// Admin: every vehicle with sessions and the wheels it drives (GET), setting them on one (POST with carId), or
// setting a model's default (POST with make and model, from the Vehicles panel), which every vehicle of that model
// not set by hand then takes. Either way the sessions are stamped and the board rows refreshed. list() over the
// members' session lists is fine here: admin only.
var TRACK_DRIVE_MAX_INDEXES = 700;
// Every vehicle that has sessions, with its record, details, owner and how many.
async function trackDriveVehicles(env) {
  var counts = {}, cursor, seen = 0;
  do {
    var page = await env.VOTES.list({ prefix: 'track-index:', cursor: cursor, limit: 100 });
    for (var i = 0; i < page.keys.length; i++) {
      var index = await getJsonKey(env, page.keys[i].name, []);
      index.forEach(function (s) { if (s.carId) counts[s.carId] = (counts[s.carId] || 0) + 1; });
      seen++;
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor && seen < TRACK_DRIVE_MAX_INDEXES);
  var out = [], ids = Object.keys(counts);
  for (var c = 0; c < ids.length; c++) {
    var rec = await getCarRecord(env, ids[c]);
    if (!rec) continue;
    out.push({ carId: ids[c], record: rec, details: (await getCarDetails(env, ids[c])) || {}, email: await carOwnerEmail(env, rec), sessions: counts[ids[c]] });
  }
  return out;
}
// Refreshes every board a car's shared sessions are on; how many.
async function refreshCarBoards(env, carId) {
  var shared = await getJsonKey(env, 'track-public:' + carId, []), boards = {};
  shared.forEach(function (s) { var k = trackBoardKey(s); if (k) boards[k] = true; });
  var bk = Object.keys(boards);
  for (var b = 0; b < bk.length; b++) await refreshTrackBoard(env, bk[b], carId);
  return bk.length;
}
// Admin: every car in My Garage with its settings (the Members' cars panel of track-admin.html). The records are
// listed from the bucket (gallery/cars/) and the sessions counted from the members' session lists, fine for an
// admin route. A change sets the car's make, model, version, year, type and driven wheels (any typed model is
// allowed here), stamps the car's sessions and refreshes its leaderboard rows.
var TRACK_ADMIN_CARS_MAX = 2000;
async function trackSessionCounts(env) {
  var counts = {}, cursor, seen = 0;
  do {
    var page = await env.VOTES.list({ prefix: 'track-index:', cursor: cursor, limit: 100 });
    for (var i = 0; i < page.keys.length; i++) {
      var index = await getJsonKey(env, page.keys[i].name, []);
      index.forEach(function (s) { if (s.carId) counts[s.carId] = (counts[s.carId] || 0) + 1; });
      seen++;
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor && seen < TRACK_DRIVE_MAX_INDEXES);
  return counts;
}
// A record is stale when nothing holds it any more: no owner can be found (its photos are gone or now belong to
// another car), no live photo names it and it has no sessions. The admin can remove those.
function carRecordStale(email, livePhotos, sessions) { return !email && !livePhotos && !sessions; }
function adminCarRow(carId, record, details, drives, owner, email, sessions, livePhotos) {
  details = details || {};
  return { carId: carId, car: record.name || '', owner: owner, email: email || '', sessions: sessions || 0, photos: (record.photos || []).length,
    livePhotos: livePhotos || 0, stale: carRecordStale(email, livePhotos, sessions),
    garageOnly: record.garageOnly === true, make: details.make || '', model: details.model || '', version: details.version || '', year: details.year || '',
    vehicleType: details.vehicleType || 'car', drive: carDrive(details, drives), set: DRIVES.indexOf(details.drive) !== -1,
    weight: details.weight || '', pads: carPadsText(details) };
}
// Every Gallery photo's car's best shared time at each track, keyed by photo file, for the photo share pages
// (scripts/build_share_pages.py, run by the sync workflow with the admin key): { "09-model-3.jpg": [bests] }.
// Admin only, so its list() over the cars' shared lists is fine.
async function handleTrackAdminPhotoBests(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var out = {}, cars = 0, cursor;
  do {
    var page = await env.VOTES.list({ prefix: 'track-public:', limit: 1000, cursor: cursor });
    for (var i = 0; i < page.keys.length; i++) {
      var carId = page.keys[i].name.slice('track-public:'.length);
      var bests = await trackBestsForCar(env, carId);
      if (!bests.length) continue;
      var record = await getCarRecord(env, carId);
      if (!record || record.garageOnly) continue;
      cars++;
      (record.photos || []).forEach(function (f) { if (f) out[f] = bests; });
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return json({ success: true, cars: cars, bests: out });
}
async function handleTrackAdminCars(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var drives = await getVehicleDrives(env);
  if (request.method === 'POST') {
    var body;
    try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
    var carId = String((body && body.carId) || '');
    var record = /^[A-Za-z0-9_-]{1,80}$/.test(carId) ? await getCarRecord(env, carId) : null;
    if (!record) return json({ success: false, message: 'That car was not found.' }, 404);
    if (body.action === 'remove') {
      var own = await carOwnerEmail(env, record), live = 0;
      (await listGalleryEntriesFromR2(env).catch(function () { return []; })).forEach(function (p) { if (p.carId === carId) live++; });
      var cnt = (await trackSessionCounts(env))[carId] || 0;
      if (!carRecordStale(own, live, cnt)) return json({ success: false, message: 'That car is not stale: it has an owner, live photos or sessions.' }, 400);
      await deleteCarRecord(env, carId);
      return json({ success: true, removed: carId });
    }
    var details = (await getCarDetails(env, carId)) || {};
    var clean = cleanCarModel(body, details.make);
    // The admin can type any model, with or without a make.
    if ('model' in body && clean.model === undefined) { var typed = cleanModText(body.model, 50); if (typed) clean.model = typed; }
    ['make', 'model', 'version', 'year', 'vehicleType', 'drive', 'weight'].forEach(function (k) {
      if (!(k in body)) return;
      if (clean[k] !== undefined) details[k] = clean[k]; else delete details[k];
    });
    details.updatedAt = new Date().toISOString();
    await saveCarDetails(env, carId, details);
    var stamped = await stampCarDrive(env, carId, true);
    var boards = await refreshCarBoards(env, carId);
    var ownerEmail = await carOwnerEmail(env, record);
    var row = adminCarRow(carId, record, details, drives, ownerEmail ? (publicName(await getProfileRecord(env, ownerEmail)) || '') : '', ownerEmail, 0, 1);
    return json({ success: true, car: row, stamped: stamped, boards: boards });
  }
  var counts = await trackSessionCounts(env), rows = [], cursor, seen = 0;
  // The live photos naming each car, to tell a stale record from a live one.
  var liveByCar = {};
  (await listGalleryEntriesFromR2(env).catch(function () { return []; })).forEach(function (p) { if (p.carId) liveByCar[p.carId] = (liveByCar[p.carId] || 0) + 1; });
  do {
    var page = await env.GALLERY_BUCKET.list({ prefix: 'gallery/cars/', cursor: cursor });
    for (var i = 0; i < page.objects.length && seen < TRACK_ADMIN_CARS_MAX; i++) {
      var key = page.objects[i].key, id = key.slice('gallery/cars/'.length).replace(/\.json$/, '');
      if (key.slice(-5) !== '.json' || !id) continue;
      var rec = await getCarRecord(env, id);
      if (!rec) continue;
      seen++;
      var em = await carOwnerEmail(env, rec);
      rows.push(adminCarRow(id, rec, await getCarDetails(env, id), drives, em ? (publicName(await getProfileRecord(env, em)) || '') : '', em, counts[id] || 0, liveByCar[id] || 0));
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && seen < TRACK_ADMIN_CARS_MAX);
  rows.sort(function (a, b) { return String(a.owner || a.email || '~').localeCompare(String(b.owner || b.email || '~')) || String(a.car).localeCompare(String(b.car)); });
  return json({ success: true, cars: rows });
}

async function handleTrackAdminDrive(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'POST') {
    var body;
    try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
    if (body && !body.carId && (body.make !== undefined || body.model !== undefined)) {
      var mk = driveModelKey({ make: body.make, model: body.model });
      if (!/^[^|]+\|[^|]+$/.test(mk) || mk.length > 100) return json({ success: false, message: 'A make and a model are needed.' }, 400);
      var library = cleanVehicleLibrary(await getJsonKey(env, VEHICLE_LIBRARY_KEY, {}));
      if (DRIVES.indexOf(body.drive) !== -1) library.drives[mk] = body.drive; else delete library.drives[mk];
      await env.VOTES.put(VEHICLE_LIBRARY_KEY, JSON.stringify(library));
      var all = await trackDriveVehicles(env), vehicles = 0, stampedAll = 0, boardsAll = 0;
      for (var a = 0; a < all.length; a++) {
        var d0 = all[a].details;
        if (d0.vehicleType === 'bike' || DRIVES.indexOf(d0.drive) !== -1 || driveModelKey(d0) !== mk) continue;
        vehicles++;
        stampedAll += await stampCarDrive(env, all[a].carId, true);
        boardsAll += await refreshCarBoards(env, all[a].carId);
      }
      return json({ success: true, key: mk, drive: library.drives[mk] || '', vehicles: vehicles, stamped: stampedAll, boards: boardsAll });
    }
    var carId = String((body && body.carId) || '');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(carId) || !(await getCarRecord(env, carId))) return json({ success: false, message: 'That vehicle was not found.' }, 404);
    var details = (await getCarDetails(env, carId)) || {};
    if (DRIVES.indexOf(body.drive) !== -1) details.drive = body.drive; else delete details.drive;
    await saveCarDetails(env, carId, details);
    var stamped = await stampCarDrive(env, carId, true);
    var boards = await refreshCarBoards(env, carId);
    return json({ success: true, drive: carDrive(details, await getVehicleDrives(env)), set: DRIVES.indexOf(details.drive) !== -1, stamped: stamped, boards: boards });
  }
  var drives = await getVehicleDrives(env), rows = [], list = await trackDriveVehicles(env);
  for (var c = 0; c < list.length; c++) {
    var v = list[c], d = v.details, email = v.email;
    rows.push({ carId: v.carId, car: v.record.name || '', owner: email ? (publicName(await getProfileRecord(env, email)) || '') : '', email: email || '',
      make: d.make || '', model: d.model || '', version: d.version || '', year: d.year || '', vehicleType: d.vehicleType || 'car',
      drive: carDrive(d, drives), set: DRIVES.indexOf(d.drive) !== -1, sessions: v.sessions });
  }
  rows.sort(function (a, b) { return (a.drive ? 1 : 0) - (b.drive ? 1 : 0) || String(a.owner || a.email).localeCompare(String(b.owner || b.email)) || String(a.car).localeCompare(String(b.car)); });
  return json({ success: true, vehicles: rows });
}

// Admin: how Laps is being used, for deciding on a paid tier. Members with sessions, who is active and who
// comes back, sessions saved per week, how many are shared and keep readings, and the storage they take, from
// the members' session lists (list(), fine for an admin route) and each session's record (createdAt, hasSource,
// sourceBytes). Dates are when a session was saved, not driven.
var TRACK_USAGE_MAX_SESSIONS = 3000;
function isoWeekStart(d) {
  var x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x;
}
async function handleTrackAdminUsage(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var access = await getTrackAccess(env);
  var now = new Date(), day = 86400000;
  var members = [], sessions = [], cursor, seen = 0;
  do {
    var page = await env.VOTES.list({ prefix: 'track-index:', cursor: cursor, limit: 100 });
    for (var i = 0; i < page.keys.length; i++) {
      var index = await getJsonKey(env, page.keys[i].name, []);
      var m = { sessions: 0, first: null, last: null, months: {} };
      for (var j = 0; j < index.length && sessions.length < TRACK_USAGE_MAX_SESSIONS; j++) {
        var rec = index[j] && index[j].id ? await getTrackSession(env, index[j].id) : null;
        if (!rec) continue;
        var at = Date.parse(rec.createdAt || '') || Date.parse(rec.date || '') || 0;
        sessions.push({ at: at, type: rec.type || 'other', privacy: rec.privacy || 'private', carId: rec.carId || '', hasSource: !!rec.hasSource, bytes: rec.sourceBytes || 0 });
        m.sessions++;
        if (at) {
          if (!m.first || at < m.first) m.first = at;
          if (!m.last || at > m.last) m.last = at;
          m.months[new Date(at).toISOString().slice(0, 7)] = true;
        }
      }
      if (m.sessions) members.push(m);
      seen++;
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor && seen < TRACK_DRIVE_MAX_INDEXES);
  var since = function (days) { return now.getTime() - days * day; };
  var weeks = [], w0 = isoWeekStart(now);
  for (var k = 11; k >= 0; k--) {
    var start = new Date(w0.getTime() - k * 7 * day);
    weeks.push({ week: start.toISOString().slice(0, 10), start: start.getTime(), sessions: 0, members: {} });
  }
  var types = {}, shared = 0, withReadings = 0, bytes = 0, sized = 0, cars = {};
  sessions.forEach(function (s) {
    types[s.type] = (types[s.type] || 0) + 1;
    if (s.privacy === 'board' || s.privacy === 'build') shared++;
    if (s.hasSource) { withReadings++; if (s.bytes) { bytes += s.bytes; sized++; } }
    if (s.carId) cars[s.carId] = (cars[s.carId] || 0) + 1;
    for (var w = weeks.length - 1; w >= 0; w--) { if (s.at >= weeks[w].start) { weeks[w].sessions++; if (s.carId) weeks[w].members[s.carId] = true; break; } }
  });
  weeks.forEach(function (w) { w.cars = Object.keys(w.members).length; delete w.members; delete w.start; });
  var makes = {}, bikes = 0, ids = Object.keys(cars);
  for (var c = 0; c < ids.length; c++) {
    var d = (await getCarDetails(env, ids[c])) || {};
    if (d.vehicleType === 'bike') bikes++;
    var mk = d.make || (/^(hyundai|porsche|kia)\s/i.test(d.model || '') ? String(d.model).split(' ')[0] : d.model ? 'Tesla' : 'Not set');
    makes[mk] = (makes[mk] || 0) + 1;
  }
  var counts = await getJsonKey(env, 'track-board-counts', {});
  return json({ success: true, at: now.toISOString(),
    access: { open: !!access.open, approved: access.allowed.length, waiting: access.pending.length },
    members: {
      withSessions: members.length,
      active30: members.filter(function (m) { return m.last >= since(30); }).length,
      active90: members.filter(function (m) { return m.last >= since(90); }).length,
      new30: members.filter(function (m) { return m.first >= since(30); }).length,
      returning: members.filter(function (m) { return Object.keys(m.months).length >= 2; }).length,
      oneSession: members.filter(function (m) { return m.sessions === 1; }).length
    },
    sessions: {
      total: sessions.length, last30: sessions.filter(function (s) { return s.at >= since(30); }).length, last90: sessions.filter(function (s) { return s.at >= since(90); }).length,
      shared: shared, withReadings: withReadings, readingsBytes: bytes, readingsSized: sized, byType: types, capped: sessions.length >= TRACK_USAGE_MAX_SESSIONS
    },
    weeks: weeks,
    vehicles: { cars: ids.length, bikes: bikes, byMake: Object.keys(makes).sort(function (a, b) { return makes[b] - makes[a] || a.localeCompare(b); }).map(function (n) { return { make: n, cars: makes[n] }; }) },
    boards: Object.keys(counts).filter(function (k) { return counts[k] > 0; }).length
  });
}

// Gives each session saved before likes its owner's email (track-owner-email:<id>), so a like can reach the owner. It
// walks the members (subscriber: keys, a page at a time), works out each one's owner key, and writes the email for every
// session in their index that has none. Admin only; running it again changes nothing already filled in.
async function handleTrackOwnerEmails(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var cursor = new URL(request.url).searchParams.get('cursor') || undefined;
  var page = await env.VOTES.list({ prefix: 'subscriber:', limit: 100, cursor: cursor });
  var filled = 0;
  for (var i = 0; i < page.keys.length; i++) {
    var email = page.keys[i].name.slice('subscriber:'.length).toLowerCase();
    if (!email) continue;
    var index = await getJsonKey(env, 'track-index:' + (await ownerKey(email)), []);
    for (var j = 0; j < index.length; j++) {
      var sid = index[j] && index[j].id;
      if (!sid || (await env.VOTES.get('track-owner-email:' + sid))) continue;
      await env.VOTES.put('track-owner-email:' + sid, email);
      filled++;
    }
  }
  return json({ success: true, filled: filled, done: !!page.list_complete, cursor: page.cursor || null });
}

async function handleTrackBoardsRebuild(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var params = new URL(request.url).searchParams;
  var cursor = params.get('cursor') || undefined;
  var page = await env.VOTES.list({ prefix: 'track-public:', limit: TRACK_REBUILD_CARS, cursor: cursor });
  var done = 0;
  for (var i = 0; i < page.keys.length; i++) {
    var carId = page.keys[i].name.slice('track-public:'.length);
    // The car's driven wheels go on any of its sessions that have none, so the rows below carry them.
    await stampCarDrive(env, carId, false);
    // Each shared summary is written again from its session, so older entries pick up what newer ones carry (the Track Mode figures).
    var saved = await getJsonKey(env, page.keys[i].name, []);
    var shared = [];
    for (var si = 0; si < saved.length; si++) {
      var srec = await getTrackSession(env, saved[si].id);
      if (srec && srec.privacy !== 'private' && !srec.street) shared.push(trackSummary(srec));
    }
    shared.sort(function (x, y) { return (y.date + y.time) < (x.date + x.time) ? -1 : 1; });
    await env.VOTES.put(page.keys[i].name, JSON.stringify(shared));
    await refreshTrackModeRuns(env, carId, shared);
    var boards = {};
    shared.forEach(function (s) { var k = trackBoardKey(s); if (k) boards[k] = true; });
    var keys = Object.keys(boards);
    for (var b = 0; b < keys.length; b++) await refreshTrackBoard(env, keys[b], carId);
    done++;
  }
  return json({ success: true, cars: done, done: !!page.list_complete, cursor: page.list_complete ? '' : page.cursor });
}

// The dashcam logger's name changed from "Tesla Dashcam (Beta)" to "Tesla Dashcam". Sessions saved under the old name keep
// it in three places: the session record, the member's index and the car's shared list. This renames it in all three,
// a few members at a time (the index keys are listed, fine for an admin route). Dry run only counts.
var DASHCAM_OLD_LOGGER = 'Tesla Dashcam (Beta)', DASHCAM_NEW_LOGGER = 'Tesla Dashcam';
async function handleTrackAdminLoggerRename(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var params = new URL(request.url).searchParams;
  var dry = params.get('dry') === '1';
  var cursor = params.get('cursor') || undefined;
  var page = await env.VOTES.list({ prefix: 'track-index:', limit: 50, cursor: cursor });
  var sessions = 0, cars = {};
  for (var i = 0; i < page.keys.length; i++) {
    var idx = await getJsonKey(env, page.keys[i].name, []);
    var changed = false;
    for (var j = 0; j < idx.length; j++) {
      if (idx[j].logger !== DASHCAM_OLD_LOGGER) continue;
      sessions++;
      cars[idx[j].carId] = true;
      if (dry) continue;
      idx[j].logger = DASHCAM_NEW_LOGGER;
      changed = true;
      var rec = await getTrackSession(env, idx[j].id);
      if (rec && rec.logger === DASHCAM_OLD_LOGGER) { rec.logger = DASHCAM_NEW_LOGGER; await putTrackSession(env, rec); }
    }
    if (changed) await env.VOTES.put(page.keys[i].name, JSON.stringify(idx));
  }
  // The car's shared lists carry the same summaries (only the cars this page touched).
  if (!dry) {
    var carIds = Object.keys(cars);
    for (var c = 0; c < carIds.length; c++) {
      var pKey = 'track-public:' + carIds[c], shared = await getJsonKey(env, pKey, []), touched = false;
      shared.forEach(function (s) { if (s.logger === DASHCAM_OLD_LOGGER) { s.logger = DASHCAM_NEW_LOGGER; touched = true; } });
      if (touched) await env.VOTES.put(pKey, JSON.stringify(shared));
    }
  }
  return json({ success: true, sessions: sessions, dry: dry, done: !!page.list_complete, cursor: page.list_complete ? '' : page.cursor });
}

// Whether the member search matches: the start of the email, or of the first name, last name, nickname or any word of the
// full name. The owner's profile is read once per member.
function memberStartsWith(c, q) {
  if (String(c.email || '').toLowerCase().indexOf(q) === 0) return true;
  var words = [c.first, c.last, c.nick].concat(String(c.full || '').split(' '));
  return words.some(function (w) { return String(w || '').toLowerCase().indexOf(q) === 0; });
}
// Every Track session from every member, read-only, for the All sessions panel on track-admin.html. Owners are read a page
// at a time (the index keys are listed, so this is admin only), and each page's sessions are filtered by the member, track,
// logger and type given. The page says whether there are more to read (cursor).
async function handleTrackAdminAllSessions(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var params = new URL(request.url).searchParams;
  var cursor = params.get('cursor') || undefined;
  var member = String(params.get('member') || '').trim().toLowerCase();
  var track = String(params.get('track') || '').trim().toLowerCase();
  var logger = String(params.get('logger') || '').trim().toLowerCase();
  var type = String(params.get('type') || '').trim().toLowerCase();
  var page = await env.VOTES.list({ prefix: 'track-index:', limit: 20, cursor: cursor });
  var cars = {}, rows = [];
  for (var i = 0; i < page.keys.length; i++) {
    var idx = await getJsonKey(env, page.keys[i].name, []);
    for (var j = 0; j < idx.length; j++) {
      var s = idx[j];
      if (type && String(s.type || '').toLowerCase() !== type) continue;
      if (logger && String(s.logger || '').toLowerCase().indexOf(logger) === -1) continue;
      if (track && String(s.venue || '').toLowerCase().indexOf(track) === -1 && String(s.layout || '').toLowerCase().indexOf(track) === -1) continue;
      if (!cars[s.carId]) {
        var rec = await getCarRecord(env, s.carId);
        var email = rec ? await carOwnerEmail(env, rec) : null;
        var prof = email ? await getProfileRecord(env, email) : {};
        var full = prof && prof.firstName && prof.lastName ? prof.firstName + ' ' + prof.lastName : '';
        cars[s.carId] = { car: (rec && rec.name) || '', email: email || '', first: (prof && prof.firstName) || '', last: (prof && prof.lastName) || '', nick: (prof && prof.nickname) || '', full: full };
      }
      var c = cars[s.carId];
      if (member && !memberStartsWith(c, member)) continue;
      rows.push({ id: s.id, carId: s.carId, car: c.car, email: c.email, type: s.type || '', venue: s.venue || '', layout: s.layout || '', date: s.date || '', time: s.time || '', logger: s.logger || '', privacy: s.privacy || '', conditions: s.conditions || '', tyres: s.tyres || '', bestTime: s.bestTime || null, dashcam: !!s.dashcam, unlisted: !!s.unlisted });
    }
  }
  rows.sort(function (a, b) { return (b.date + b.time) < (a.date + a.time) ? -1 : 1; });
  return json({ success: true, sessions: rows, done: !!page.list_complete, cursor: page.list_complete ? '' : page.cursor });
}

// A member leaving: their sessions, index, shared lists and board places.
async function deleteMemberTrackData(env, email) {
  // Off the early preview lists too.
  var acc = await getTrackAccess(env), em = accessEmail(email);
  if (acc.allowed.some(function (x) { return x.email === em; }) || acc.pending.some(function (x) { return x.email === em; })) {
    acc.allowed = acc.allowed.filter(function (x) { return x.email !== em; });
    acc.pending = acc.pending.filter(function (x) { return x.email !== em; });
    await putTrackAccess(env, acc);
  }
  var oKey = 'track-index:' + (await ownerKey(email));
  var index = await getJsonKey(env, oKey, []);
  var cars = {};
  for (var i = 0; i < index.length; i++) {
    await env.VOTES.delete('track-session:' + index[i].id);
    await env.VOTES.delete('track-source:' + index[i].id);
    cars[index[i].carId] = true;
  }
  await env.VOTES.delete(oKey);
  var carIds = Object.keys(cars);
  for (var c = 0; c < carIds.length; c++) await deleteCarTrackData(env, carIds[c]);
}

// A car going: its shared list and board places (the sessions stay with
// the member).
async function deleteCarTrackData(env, carId) {
  var shared = await getJsonKey(env, 'track-public:' + carId, null);
  if (!shared) return;
  await env.VOTES.delete('track-public:' + carId);
  var boards = {};
  shared.forEach(function (s) { var k = trackBoardKey(s); if (k) boards[k] = true; });
  var keys = Object.keys(boards);
  for (var i = 0; i < keys.length; i++) await refreshTrackBoard(env, keys[i], carId);
}

// ---------- Cars kept in the garage (another make) ----------
// A car of a make other than those the Gallery takes (My Garage's Add a car, "Another make") is kept in the
// garage: its record and photos carry garageOnly, so the photos have Gallery, Reel and Voting off and cannot
// be switched on. The member can ask for it to be shown; the request waits in one KV key (read with get())
// for MT3UK to approve or decline on admin.html (Other makes panel).
var GARAGE_GALLERY_KEY = 'garage-gallery-requests';
var GARAGE_ONLY_MESSAGE = 'This car is kept in your garage, so its photos are not shown in the Gallery, the Reel or Build of the Week. You can ask MT3UK to show it, from the car’s page.';

async function garageCarTitle(env, carId, record) {
  var details = await getCarDetails(env, carId);
  var make = (details && details.make) || '', model = (details && details.model) || '';
  var title = make && model && model.toLowerCase().indexOf(make.toLowerCase()) !== 0 ? make + ' ' + model : (model || make);
  return { title: title, type: (details && details.vehicleType) || 'car', name: (record && record.name) || '' };
}

// A car's photos as My Garage sees them: the member's own photos whose sidecar names this car. The car record
// keeps its own list too, which can fall behind (an older car, or one changed before its list was), so ownership
// and every action that hides or shows a car's photos go by both.
async function memberCarPhotos(env, email, carId, withFiles) {
  var files = await getSubscriberFiles(env, email), out = [];
  for (var i = 0; i < files.length && i < 300; i++) {
    try {
      var obj = await env.GALLERY_BUCKET.get('gallery/' + files[i] + '.json');
      var sc = obj ? await obj.json() : null;
      if (sc && sc.carId === carId) out.push(files[i]);
    } catch (e) { /* a missing or unreadable sidecar is not this car's */ }
  }
  return withFiles ? { photos: out, files: files } : out;
}

// Every photo of a car, for the admin actions: the record's list and any photo whose sidecar names the car.
// Admin only, so the live listing (list()) is fine here.
async function allCarPhotos(env, carId, record) {
  var files = ((record && record.photos) || []).slice();
  var listed = await listGalleryEntriesFromR2(env).catch(function () { return []; });
  // A name the record still lists but whose photo is gone (deleted before) is dropped, when the listing worked.
  if (listed.length) {
    var live = {};
    listed.forEach(function (p) { live[p.file] = true; });
    files = files.filter(function (f) { return live[f]; });
  }
  listed.forEach(function (p) { if (p.carId === carId && files.indexOf(p.file) === -1) files.push(p.file); });
  return files;
}

async function handleGarageGalleryRequest(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body = {};
  try { body = await request.json(); } catch (e) { body = {}; }
  var carId = String((body && body.carId) || '');
  var record = /^[A-Za-z0-9_-]{1,80}$/.test(carId) ? await getCarRecord(env, carId) : null;
  // Mine if My Garage shows it as mine (its photos name it), or its record lists one of my photos.
  var mineNow = record ? await memberCarPhotos(env, email, carId, true) : { photos: [], files: [] };
  var carPhotos = mineNow.photos;
  if (!record || (!carPhotos.length && !(await carBelongsTo(env, email, carId)))) {
    return json({ success: false, message: 'That car is not linked to your account' }, 403);
  }
  // Undo: the member changed their mind, so the request comes off the admin's list (nothing else changes).
  if (body.cancel === true) {
    var held = await getJsonKey(env, GARAGE_GALLERY_KEY, { pending: [] });
    var before = (held.pending || []).length;
    held.pending = (held.pending || []).filter(function (r) { return r.carId !== carId; });
    if (held.pending.length !== before) {
      await env.VOTES.put(GARAGE_GALLERY_KEY, JSON.stringify(held));
      await bumpAdminStamp(env);
    }
    return json({ success: true, asked: false });
  }
  // A Laps-only account cannot ask for the Gallery: it has to join MT3UK first (the page offers that).
  if (await isLapsOnlyAccount(env, email)) return json({ success: false, lapsOnly: true, message: 'Join MT3UK to ask for a car to be shown in the Gallery.' }, 403);
  if (record.garageOnly !== true) return json({ success: false, message: 'That car is already shown in the Gallery.' }, 400);
  // Bring the record's list of photos up to date, so approving it shows every one: the car's photos as My Garage
  // sees them, then any others it lists that are still the member's (a name for a photo that has gone is dropped).
  var upToDate = carPhotos.concat((record.photos || []).filter(function (f) { return carPhotos.indexOf(f) === -1 && mineNow.files.indexOf(f) !== -1; }));
  if (JSON.stringify(upToDate) !== JSON.stringify(record.photos || [])) {
    record.photos = upToDate;
    await saveCarRecord(env, record);
  }
  var list = await getJsonKey(env, GARAGE_GALLERY_KEY, { pending: [] });
  list.pending = list.pending || [];
  if (list.pending.some(function (r) { return r.carId === carId; })) return json({ success: true, asked: true });
  var t = await garageCarTitle(env, carId, record);
  var name = (publicName(await getProfileRecord(env, email)) || '').slice(0, 60);
  var note = trackText(body.note, 300);
  list.pending.unshift({ carId: carId, email: accessEmail(email), name: name, car: t.name, title: t.title, type: t.type, photos: (record.photos || []).slice(0, 3), note: note, at: new Date().toISOString() });
  list.pending = list.pending.slice(0, 300);
  await env.VOTES.put(GARAGE_GALLERY_KEY, JSON.stringify(list));
  // A note to the admin (best effort: the request is kept either way).
  try {
    var subject = 'Gallery request for a car of another make';
    var text = subscriberLabel(name, email) + ' has asked for their car "' + (t.name || 'their car') + '"' + (t.title ? ' (' + t.title + ')' : '') +
      ' to be shown in the Gallery, the Reel and Build of the Week. It is kept in their garage until then.\n\n' +
      (note ? 'Their note:\n' + note + '\n\n' : '') + 'Approve or decline: ' + MY_BUILDS_SITE_URL + '/admin.html#garage-asks-wrap';
    await sendAdminEmail(env, rawEmail(MY_BUILDS_FROM_EMAIL, SUBSCRIBERS_DIGEST_EMAIL, subject, text), subject, '/admin.html#garage-asks-wrap');
  } catch (e) { /* the request is saved */ }
  return json({ success: true, asked: true });
}

// GET /my-builds/admin/photo-rename-plan?key=...: a plan for numbering the gallery's photo files. Nothing is changed.
// A photo whose name has no number yet (N- at its start, N up to 999) is given the next one after the highest in use,
// in upload order, so the files read in the order they were added. Each photo reports what is kept under its name: its
// sidecar, the keys built from it (likes, likers, like alerts, comments, reports, owner, claim) and the cars whose
// records list it. The files in the repo (share pages, data/featured.json, the gallery manifest) are not read here.
var PHOTO_NUMBER_RE = /^(\d{1,3})-/;
var PHOTO_KEY_FAMILIES = ['likes:', 'likers:', 'like-alert:', 'comments:', 'photo-reports:', 'photo-owner:', 'claim:'];

async function handlePhotoRenamePlan(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var objects = [], cursor;
  do {
    var page = await env.GALLERY_BUCKET.list({ prefix: 'gallery/', cursor: cursor });
    objects = objects.concat(page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  var names = {};
  objects.forEach(function (o) { names[o.key] = true; });
  var photos = objects.filter(function (o) { return /^gallery\/[^/]+\.(jpe?g|png|webp)$/i.test(o.key); }).map(function (o) {
    return { file: o.key.slice('gallery/'.length), uploaded: o.uploaded ? new Date(o.uploaded).toISOString() : '' };
  });

  // The cars' records: which photos each one lists.
  var carsByPhoto = {};
  await Promise.all(objects.filter(function (o) { return /^gallery\/cars\/[^/]+\.json$/.test(o.key); }).map(async function (o) {
    var obj = await env.GALLERY_BUCKET.get(o.key);
    var rec = obj ? await obj.json().catch(function () { return null; }) : null;
    if (!rec || !Array.isArray(rec.photos)) return;
    var carId = o.key.slice('gallery/cars/'.length, -'.json'.length);
    rec.photos.forEach(function (f) { (carsByPhoto[f] = carsByPhoto[f] || []).push(carId); });
  }));

  // The keys built from a file name, counted per family.
  var keysByPhoto = {};
  for (var fi = 0; fi < PHOTO_KEY_FAMILIES.length; fi++) {
    var family = PHOTO_KEY_FAMILIES[fi], kcursor;
    do {
      var kpage = await env.VOTES.list({ prefix: family, limit: 1000, cursor: kcursor });
      kpage.keys.forEach(function (k) {
        var rest = k.name.slice(family.length);
        // A like alert is named for the file and the voter: like-alert:<file>:<voter>.
        var file = family === 'like-alert:' ? rest.slice(0, rest.lastIndexOf(':')) : rest;
        var refs = keysByPhoto[file] = keysByPhoto[file] || {};
        refs[family] = (refs[family] || 0) + 1;
      });
      kcursor = kpage.list_complete ? undefined : kpage.cursor;
    } while (kcursor);
  }

  // The numbers: the files already numbered keep theirs; the rest follow the highest in use, oldest first.
  var used = 0;
  photos.forEach(function (p) { var m = PHOTO_NUMBER_RE.exec(p.file); if (m) used = Math.max(used, parseInt(m[1], 10)); });
  var unnumbered = photos.filter(function (p) { return !PHOTO_NUMBER_RE.test(p.file); })
    .sort(function (a, b) { return a.uploaded < b.uploaded ? -1 : a.uploaded > b.uploaded ? 1 : a.file < b.file ? -1 : 1; });
  var next = used;
  unnumbered.forEach(function (p) { next++; p.to = next + '-' + p.file; });

  var plan = unnumbered.map(function (p) {
    return {
      from: p.file,
      to: p.to,
      uploaded: p.uploaded,
      sidecar: !!names['gallery/' + p.file + '.json'],
      keys: keysByPhoto[p.file] || {},
      cars: carsByPhoto[p.file] || []
    };
  });
  return json({
    success: true,
    dryRun: true,
    changed: 0,
    photos: photos.length,
    numbered: photos.length - unnumbered.length,
    toNumber: unnumbered.length,
    highestNumberInUse: used,
    plan: plan
  });
}

async function handleGarageGalleryAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  var list = await getJsonKey(env, GARAGE_GALLERY_KEY, { pending: [] });
  list.pending = list.pending || [];
  if (request.method === 'GET') return json({ success: true, pending: list.pending });
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var carId = String((body && body.carId) || ''), action = String((body && body.action) || '');
  var ask = list.pending.filter(function (r) { return r.carId === carId; })[0];
  if (!ask) return json({ success: false, message: 'That request is not waiting any more.' }, 404);
  if (action !== 'approve' && action !== 'decline') return json({ success: false, message: 'Unknown action' }, 400);
  list.pending = list.pending.filter(function (r) { return r.carId !== carId; });
  var record = await getCarRecord(env, carId);
  if (action === 'approve' && record) {
    // Shown from now on: the car and its photos lose garageOnly, and the photos go in the Gallery and the Reel.
    // Voting stays off; the member can enter a photo in Build of the Week themselves, as for any car.
    delete record.garageOnly;
    record.galleryApproved = new Date().toISOString();
    var shown = await allCarPhotos(env, carId, record);
    record.photos = shown;
    await saveCarRecord(env, record);
    for (var i = 0; i < shown.length; i++) {
      var key = 'gallery/' + shown[i] + '.json';
      var obj = await env.GALLERY_BUCKET.get(key);
      if (!obj) continue;
      var sidecar = await obj.json();
      delete sidecar.garageOnly;
      delete sidecar.gallery;
      delete sidecar.reel;
      sidecar.votable = false;
      await putSidecar(env, key, sidecar);
    }
    await triggerManifestRebuild(env);
  }
  await env.VOTES.put(GARAGE_GALLERY_KEY, JSON.stringify(list));
  var carName = ask.car || 'your car';
  await sendMemberEmail(env, ask.email, action === 'approve' ? 'Your car is in the MT3UK Gallery' : 'About your MT3UK Gallery request',
    action === 'approve'
      ? 'Good news: ' + carName + ' is now shown in the MT3UK Gallery and the Reel. You can enter a photo in Build of the Week from My Garage whenever you like.\n\n' + MY_BUILDS_SITE_URL + '/my-builds.html'
      : 'Thanks for asking to show ' + carName + ' in the MT3UK Gallery. The Gallery is for modified Teslas, so it stays in your garage, where you can still keep its mods list and use it in Track sessions.\n\n' + MY_BUILDS_SITE_URL + '/my-builds.html').catch(function () {});
  return json({ success: true, pending: list.pending });
}

// Cars of another make that are still in the Gallery (added before only Teslas went in, for example an Ioniq
// or a Taycan): GET lists them, POST { carId, action: 'garage' } keeps one in its owner's garage, as if it had
// been added that way: out of the Gallery, the Reel and this week's vote, and the owner is emailed when email is
// true (the panel's Email the owner switch). Admin only
// and rarely used, so list() over the car details is fine here.
// Makes a car private again: kept in its owner's garage, as if it had been added as another make. Its photos
// leave the Gallery, the Reel and this week's vote (their votes this week are cleared). Used by MT3UK (Remove from
// public view) and by the owner (Make it private again).
async function makeCarPrivate(env, id, rec, photos) {
  rec.garageOnly = true;
  delete rec.galleryApproved;
  rec.photos = photos;
  await saveCarRecord(env, rec);
  // Its make and type, for a car saved before makes existed (an Ioniq or a Taycan).
  var det = (await getCarDetails(env, id)) || {};
  if (!det.make && NON_TESLA_MODELS[det.model]) { det.make = NON_TESLA_MODELS[det.model]; det.vehicleType = det.vehicleType || 'car'; await saveCarDetails(env, id, det); }
  var week = voteWeekString(new Date());
  for (var p = 0; p < photos.length; p++) {
    var key = 'gallery/' + photos[p] + '.json';
    var obj = await env.GALLERY_BUCKET.get(key);
    if (!obj) continue;
    var sidecar = await obj.json();
    sidecar.gallery = false;
    sidecar.reel = false;
    sidecar.votable = false;
    sidecar.garageOnly = true;
    await putSidecar(env, key, sidecar);
    await env.VOTES.delete('votes:' + week + ':' + photos[p]);
  }
  await triggerManifestRebuild(env);
}

// The owner makes a public car of another make private again (My Garage's Make it private again). No approval is
// needed to go private; to be public again they ask, as for any car kept in the garage.
async function handleGarageMakePrivate(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);
  var body = {};
  try { body = await request.json(); } catch (e) { body = {}; }
  var carId = String((body && body.carId) || '');
  var record = /^[A-Za-z0-9_-]{1,80}$/.test(carId) ? await getCarRecord(env, carId) : null;
  var mine = record ? await memberCarPhotos(env, email, carId, true) : { photos: [], files: [] };
  if (!record || (!mine.photos.length && !(await carBelongsTo(env, email, carId)))) {
    return json({ success: false, message: 'That car is not linked to your account' }, 403);
  }
  if (record.garageOnly === true) return json({ success: true });
  var det = (await getCarDetails(env, carId)) || {};
  if (!((det.make && det.make !== 'Tesla') || NON_TESLA_MODELS[det.model] || record.galleryApproved)) {
    return json({ success: false, message: 'Only a car of another make can be kept private in your garage.' }, 400);
  }
  var photos = mine.photos.concat((record.photos || []).filter(function (f) { return mine.photos.indexOf(f) === -1 && mine.files.indexOf(f) !== -1; }));
  await makeCarPrivate(env, carId, record, photos);
  return json({ success: true });
}

async function handleOtherMakesAdmin(request, env) {
  if (!eventsAdminAuthorised(request, env)) return json({ success: false, message: 'Unauthorised' }, 401);
  if (request.method === 'GET') {
    // Each car's photos, from the live listing as well as its record (see allCarPhotos).
    var byCar = {};
    (await listGalleryEntriesFromR2(env).catch(function () { return []; })).forEach(function (p) {
      if (p.carId) (byCar[p.carId] = byCar[p.carId] || []).push(p.file);
    });
    var found = [], cursor, pages = 0;
    do {
      var page = await env.VOTES.list({ prefix: 'car-details:', limit: 1000, cursor: cursor });
      for (var i = 0; i < page.keys.length; i++) {
        var carId = page.keys[i].name.slice('car-details:'.length);
        var details = await getJsonKey(env, page.keys[i].name, null);
        if (!details) continue;
        var make = details.make || NON_TESLA_MODELS[details.model] || '';
        if (!make || make === 'Tesla') continue;
        var record = await getCarRecord(env, carId);
        if (!record || record.garageOnly === true) continue;
        var carFiles = (record.photos || []).slice();
        (byCar[carId] || []).forEach(function (f) { if (carFiles.indexOf(f) === -1) carFiles.push(f); });
        if (!carFiles.length) continue;
        var owner = await carOwnerEmail(env, { photos: carFiles });
        var t = await garageCarTitle(env, carId, record);
        found.push({ carId: carId, car: record.name || '', title: t.title || make, photos: carFiles.slice(0, 3), approvedAt: record.galleryApproved || '', owner: owner ? (publicName(await getProfileRecord(env, owner)) || '') : '', email: owner || '' });
      }
      cursor = page.list_complete ? undefined : page.cursor; pages++;
    } while (cursor && pages < 10);
    return json({ success: true, cars: found });
  }
  var body;
  try { body = await request.json(); } catch (e) { return json({ success: false, message: 'Invalid request body' }, 400); }
  var id = String((body && body.carId) || '');
  if (!body || body.action !== 'garage') return json({ success: false, message: 'Unknown action' }, 400);
  var rec = id ? await getCarRecord(env, id) : null;
  if (!rec) return json({ success: false, message: 'That car could not be found.' }, 404);
  if (rec.garageOnly === true) return json({ success: true });
  var wasApproved = !!rec.galleryApproved;
  await makeCarPrivate(env, id, rec, await allCarPhotos(env, id, rec));
  var ownerEmail = body.email === true ? await carOwnerEmail(env, rec) : null;
  // (rec.photos is every photo of the car by now, so the owner is found from any of them.)
  if (ownerEmail) {
    await sendMemberEmail(env, ownerEmail, 'Your car is now kept in your MT3UK garage',
      (wasApproved
        ? 'We have taken ' + (rec.name || 'your car') + ' out of the MT3UK Gallery, the Reel and Build of the Week, so it is kept in your garage again. '
        : 'The MT3UK Gallery, Reel and Build of the Week are now for Teslas, so ' + (rec.name || 'your car') + ' is kept in your garage instead. ') +
      'Nothing is lost: its photos and mods list are still there, it still works in Track sessions, and you can ask us to show it in the Gallery from the car\'s page.\n\n' +
      MY_BUILDS_SITE_URL + '/my-builds.html').catch(function () {});
  }
  return json({ success: true });
}

async function handleMyBuildsCarUpdate(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var carId = ((body && body.carId) || '').toString();
  if (!carId) return json({ success: false, message: 'carId is required' }, 400);

  var files = await getSubscriberFiles(env, email);
  var manifest = await listGalleryEntriesFromR2(env).catch(function () { return []; });
  var byFile = {};
  manifest.forEach(function (p) { byFile[p.file] = p; });

  var isVirtual = carId.indexOf('virtual:') === 0;
  var currentPhotos;
  if (isVirtual) {
    currentPhotos = files.filter(function (f) {
      return byFile[f] && !byFile[f].carId;
    });
  } else {
    currentPhotos = files.filter(function (f) { return byFile[f] && byFile[f].carId === carId; });
  }

  if (!currentPhotos.length && (isVirtual || (await getMemberCars(env, email)).indexOf(carId) === -1)) {
    return json({ success: false, message: 'That car is not linked to your account' }, 403);
  }

  // Reordering also doubles as the definitive photo set for this car.
  var photos = currentPhotos;
  if (body && Array.isArray(body.photos)) {
    var requested = body.photos.map(function (f) { return String(f); });
    var sameSet = requested.length === currentPhotos.length &&
      requested.every(function (f) { return currentPhotos.indexOf(f) !== -1; });
    if (!sameSet) {
      return json({ success: false, message: 'Photo list does not match this car' }, 400);
    }
    photos = requested;
  }

  var realCarId = carId;
  var record = isVirtual ? null : await getCarRecord(env, carId);
  var isNewRecord = isVirtual || !record;

  if (isNewRecord) {
    realCarId = isVirtual ? randomToken() : carId;
    record = {
      id: realCarId,
      email: email,
      name: (body && body.name) || byFile[photos[0]].caption || 'MT3UK member build',
      photos: photos,
      mods: byFile[photos[0]].mods || [],
      color: byFile[photos[0]].color || '',
      createdAt: new Date().toISOString()
    };
    // Stamp every photo in this car with the (possibly newly-generated) carId
    // so it stops being grouped by the filename heuristic from now on.
    await Promise.all(photos.map(function (f) { return setSidecarCarId(env, f, realCarId, email); }));
  }

  if (body && typeof body.name === 'string' && body.name.trim()) {
    record.name = body.name.trim().slice(0, 150);
  }
  record.photos = photos;

  if (body && Array.isArray(body.mods)) {
    var mods = body.mods.map(function (m) { return String(m).trim(); }).filter(Boolean).slice(0, 50);
    record.mods = mods;
    await Promise.all(photos.map(function (f) { return setSidecarMods(env, f, mods); }));
  }

  if (body && typeof body.color === 'string' && CAR_COLORS.indexOf(body.color) !== -1) {
    record.color = body.color;
    await Promise.all(photos.map(function (f) { return setSidecarColor(env, f, body.color); }));
  }

  // Model and the mods list from the builder (js/mods-builder.js). The
  // public mods list on every photo is made from the specs.
  var details = null;
  var hasModel = body && ('model' in body || 'version' in body || 'year' in body || 'make' in body || 'vehicleType' in body || 'drive' in body || 'weight' in body);
  var hasSpecs = body && body.specs && typeof body.specs === 'object';
  if (hasModel || hasSpecs || (body && Array.isArray(body.plans))) {
    details = (await getCarDetails(env, realCarId)) || {};
    if (hasModel) {
      // Only the ones sent change; an empty one clears it.
      var model = cleanCarModel(body, details.make);
      ['make', 'model', 'version', 'year', 'vehicleType', 'drive', 'weight'].forEach(function (k) {
        if (!(k in body)) return;
        if (model[k] !== undefined) details[k] = model[k];
        else delete details[k];
      });
    }
    if (hasSpecs) {
      details.specs = cleanSpecs(body.specs);
      var specMods = specsToMods(details.specs);
      record.mods = specMods;
      await Promise.all(photos.map(function (f) { return setSidecarMods(env, f, specMods); }));
    }
    if (body && Array.isArray(body.plans)) details.plans = cleanPlans(body.plans);
    details.updatedAt = new Date().toISOString();
    await saveCarDetails(env, realCarId, details);
  }

  await saveCarRecord(env, record);
  // The board rows carry the car's name, make and model, so the car's rows on each board are rebuilt when they change.
  if (body && (typeof body.name === 'string' || hasModel)) await refreshCarBoards(env, realCarId);
  await triggerManifestRebuild(env);

  var carOut = Object.assign({}, record);
  if (details) {
    ['make', 'vehicleType', 'model', 'version', 'year', 'weight', 'specs', 'plans'].forEach(function (k) { if (details[k] !== undefined) carOut[k] = details[k]; });
  }
  var viewDetails = details || (await getCarDetails(env, realCarId));
  carOut.view = specsToView(viewDetails && viewDetails.specs, true, record.mods);
  return json({ success: true, car: carOut });
}

// Moves a single photo from whichever car (real or the shared virtual/
// legacy grouping) it currently belongs to into another one - used both as
// a general "tidy up my garage" tool and to fix a freshly-claimed legacy
// photo (which has no carId, so it defaults into its own virtual group)
// landing as a separate car instead of joining an existing one.
async function handleMyBuildsPhotoMove(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var file = ((body && body.file) || '').toString();
  var targetCarId = ((body && body.targetCarId) || '').toString();
  var newCarName = ((body && body.newCarName) || '').toString().trim().slice(0, 150);
  if (!file || !targetCarId) {
    return json({ success: false, message: 'file and targetCarId are required' }, 400);
  }

  var files = await getSubscriberFiles(env, email);
  if (files.indexOf(file) === -1) {
    return json({ success: false, message: 'That build is not linked to your account' }, 403);
  }

  var sidecarKey = 'gallery/' + file + '.json';
  var sidecar = {};
  try {
    var existingObj = await env.GALLERY_BUCKET.get(sidecarKey);
    if (existingObj) sidecar = await existingObj.json();
  } catch (e) {}
  var currentCarId = sidecar.carId || null;

  if (targetCarId === (currentCarId || LEGACY_VIRTUAL_CAR_ID)) {
    return json({ success: false, message: 'That photo is already in that build' }, 400);
  }

  // Check the target build is the member's before changing anything. Car
  // records no longer hold an email (saveCarRecord strips it), so ownership
  // comes from the member's own photos, as in carBelongsTo.
  var targetRecord = null;
  if (targetCarId !== 'new' && targetCarId !== LEGACY_VIRTUAL_CAR_ID) {
    targetRecord = await carBelongsTo(env, email, targetCarId);
    if (!targetRecord) {
      return json({ success: false, message: 'That build is not linked to your account' }, 403);
    }
  }

  // A photo of a car kept in the garage only moves to another such car (or a new one, which is kept in the
  // garage too), and a Gallery photo never moves into one, so a move never shows a private photo by surprise.
  var lapsOnly = await isLapsOnlyAccount(env, email);
  var photoPrivate = sidecar.garageOnly === true || lapsOnly;
  var targetPrivate = targetCarId === 'new' ? photoPrivate : (lapsOnly || !!(targetRecord && targetRecord.garageOnly === true));
  if (photoPrivate !== targetPrivate) {
    return json({ success: false, message: photoPrivate
      ? 'This photo is of a car kept in your garage, so it can only move to another car kept in your garage.'
      : 'That car is kept in your garage, so a Gallery photo cannot move into it.' }, 400);
  }

  // Detach from its current real car (if any) before attaching elsewhere.
  if (currentCarId) {
    var currentRecord = await getCarRecord(env, currentCarId);
    if (currentRecord) {
      var remaining = (currentRecord.photos || []).filter(function (f) { return f !== file; });
      if (remaining.length) {
        currentRecord.photos = remaining;
        await saveCarRecord(env, currentRecord);
      } else {
        await deleteCarRecord(env, currentCarId);
      }
    }
  }

  var resultCarId;
  if (targetCarId === 'new') {
    resultCarId = randomToken();
    var newRecord = {
      id: resultCarId,
      email: email,
      name: newCarName || 'New build',
      photos: [file],
      mods: [],
      color: '',
      createdAt: new Date().toISOString()
    };
    if (photoPrivate) newRecord.garageOnly = true;
    await saveCarRecord(env, newRecord);
    await setSidecarCarId(env, file, resultCarId, email);
  } else if (targetCarId === LEGACY_VIRTUAL_CAR_ID) {
    resultCarId = LEGACY_VIRTUAL_CAR_ID;
    await clearSidecarCarId(env, file);
  } else {
    resultCarId = targetCarId;
    if ((targetRecord.photos || []).indexOf(file) === -1) {
      targetRecord.photos = (targetRecord.photos || []).concat([file]);
    }
    await saveCarRecord(env, targetRecord);
    await setSidecarCarId(env, file, targetCarId, email);
    // Shared mods/colour apply to every photo in a car, so a moved-in photo
    // should pick up its new car's, the same as one added via upload.
    await setSidecarMods(env, file, targetRecord.mods || []);
    if (targetRecord.color) await setSidecarColor(env, file, targetRecord.color);
  }

  await triggerManifestRebuild(env);

  return json({ success: true, carId: resultCarId });
}

async function handleMyBuildsUpload(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);

  var formData;
  try {
    formData = await request.formData();
  } catch (e) {
    return json({ success: false, message: 'Invalid form submission' }, 400);
  }

  var caption = (formData.get('caption') || '').toString().trim().slice(0, 150);
  var modsRaw = (formData.get('mods') || '').toString().trim().slice(0, 1000);
  var mods = modsRaw
    ? modsRaw.split(/[,\n]/).map(function (m) { return m.trim(); }).filter(Boolean).slice(0, 20)
    : [];
  var file = formData.get('photo');
  var gallery = formData.get('gallery') === '1';
  var reel = formData.get('reel') === '1';
  var votable = formData.get('votable') === '1';
  var carId = (formData.get('carId') || '').toString();
  // A car kept in the garage (another make) keeps its photos out of the Gallery, the Reel and the vote.
  var uploadRecord = carId && carId.indexOf('virtual:') !== 0 ? await getCarRecord(env, carId) : null;
  var garageOnlyCar = !!(uploadRecord && uploadRecord.garageOnly === true) || (await isLapsOnlyAccount(env, email));
  if (garageOnlyCar) { gallery = false; reel = false; votable = false; }

  if (!file || typeof file === 'string') {
    return json({ success: false, message: 'Photo is required' }, 400);
  }
  if (file.size > 10 * 1024 * 1024) {
    return json({ success: false, message: 'Photo must be under 10MB' }, 400);
  }
  if (!file.type || file.type.indexOf('image/') !== 0) {
    return json({ success: false, message: 'File must be an image' }, 400);
  }
  // One entry per member in the weekly vote: if they already have one, it
  // stays and the new photo isn't entered (they can switch in My Garage).
  var keptEntry = null;
  if (votable) {
    var entryManifest = await listGalleryEntriesFromR2(env).catch(function () { return []; });
    keptEntry = memberVoteEntry(entryManifest, voteWeekString(new Date()), await ownerKey(email));
    if (keptEntry) {
      if (!gallery && !reel) {
        return json({ success: false, message: 'You already have a build in this week’s vote. Turn on Gallery or Reel for this photo, or switch your vote entry in My Garage.' }, 400);
      }
      votable = false;
    }
  }
  if (!garageOnlyCar && !gallery && !reel && !votable) {
    return json({ success: false, message: 'At least one of Gallery, Reel or Voting must stay on, otherwise the photo won’t be visible anywhere.' }, 400);
  }

  try {
    var slug = slugify(caption);
    var listed = await env.GALLERY_BUCKET.list({ prefix: 'gallery/' });
    var existingNames = listed.objects.map(function (obj) { return obj.key.slice('gallery/'.length); });

    var extMatch = (file.name || '').match(/\.[a-zA-Z0-9]+$/);
    var ext = extMatch ? extMatch[0].toLowerCase() : '.jpg';
    var filename = slug + ext;
    var suffix = 2;
    while (existingNames.indexOf(filename) !== -1 && suffix < 100) {
      filename = slug + '-' + suffix + ext;
      suffix++;
    }

    var arrayBuffer = await file.arrayBuffer();
    await env.GALLERY_BUCKET.put('gallery/' + filename, arrayBuffer, {
      httpMetadata: { contentType: file.type }
    });

    var uploaderName = profileFullName(await getProfile(env, email));
    var uploaderPublicName = publicName(await getProfileRecord(env, email));
    var sidecar = { email: email };
    if (uploaderPublicName) sidecar.name = uploaderPublicName;
    if (mods.length) sidecar.mods = mods;
    if (!gallery) sidecar.gallery = false;
    if (!reel) sidecar.reel = false;
    if (!votable) sidecar.votable = false;
    if (garageOnlyCar) sidecar.garageOnly = true;
    await putSidecar(env, 'gallery/' + filename + '.json', sidecar);

    await addSubscriberFiles(env, email, [filename]);

    if (carId) {
      var subscriberFiles = await getSubscriberFiles(env, email);
      var carManifest = await listGalleryEntriesFromR2(env).catch(function () { return []; });
      var byFileForCar = {};
      carManifest.forEach(function (p) { byFileForCar[p.file] = p; });

      var isVirtualCar = carId.indexOf('virtual:') === 0;
      var siblingPhotos = subscriberFiles.filter(function (f) {
        if (f === filename) return false;
        var entry = byFileForCar[f];
        if (!entry) return false;
        return isVirtualCar
          ? !entry.carId
          : entry.carId === carId;
      });

      if (isVirtualCar ? siblingPhotos.length > 0 : true) {
        var carRecordForUpload = isVirtualCar ? null : await getCarRecord(env, carId);
        var realCarIdForUpload = carId;
        if (isVirtualCar || !carRecordForUpload) {
          realCarIdForUpload = isVirtualCar ? randomToken() : carId;
          carRecordForUpload = {
            id: realCarIdForUpload,
            email: email,
            name: caption || 'MT3UK member build',
            photos: siblingPhotos.concat([filename]),
            mods: mods.length ? mods : (siblingPhotos.length ? (byFileForCar[siblingPhotos[0]].mods || []) : []),
            color: siblingPhotos.length ? (byFileForCar[siblingPhotos[0]].color || '') : '',
            createdAt: new Date().toISOString()
          };
          await Promise.all(siblingPhotos.map(function (f) { return setSidecarCarId(env, f, realCarIdForUpload, email); }));
        } else {
          carRecordForUpload.photos = (carRecordForUpload.photos || []).concat([filename]);
        }
        await setSidecarCarId(env, filename, realCarIdForUpload, email);
        await saveCarRecord(env, carRecordForUpload);
        if (carRecordForUpload.color) {
          await setSidecarColor(env, filename, carRecordForUpload.color);
        }
      }
    }

    try {
      var ghHeaders = {
        'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'mt3uk-gallery-worker',
        'X-GitHub-Api-Version': '2022-11-28'
      };
      await fetch(
        'https://api.github.com/repos/' + OWNER + '/' + REPO + '/issues',
        {
          method: 'POST',
          headers: ghHeaders,
          body: JSON.stringify({
            title: 'My Builds upload: ' + (caption || filename),
            body: '**Caption:** ' + (caption || '(none)') + '\n**Submitted by (account):** ' + publicLabel(uploaderName, email) +
              (mods.length ? '\n**Mods:** ' + mods.join(', ') : '') +
              '\n**Flags:** gallery=' + gallery + ', reel=' + reel + ', votable=' + votable +
              '\n\n![photo](' + GALLERY_PUBLIC_BASE_URL + '/gallery/' + filename + ')' +
              '\n\nThis photo is already live in the gallery. Close this issue once reviewed.'
          })
        }
      );
    } catch (issueErr) {
      console.log('Issue creation failed (non-critical):', issueErr.message);
    }

    await triggerManifestRebuild(env);
    try {
      await notifyFriendsOfBuild(env, email, filename, caption);
    } catch (friendErr) {
      console.log('Friend build alerts failed (non-critical):', friendErr.message);
    }

    var result = { success: true, file: filename };
    if (keptEntry) {
      result.voteNote = (keptEntry.caption ? titleCaseWords(keptEntry.caption) : 'Your other build') +
        ' stays as your entry in this week’s vote. You can switch to this photo in My Garage.';
    }
    return json(result);
  } catch (err) {
    return json({ success: false, message: err.message }, 500);
  }
}

async function clearFeaturedIfMatches(env, file) {
  var ghHeaders = {
    'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'mt3uk-gallery-worker',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  var getRes = await fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + FEATURED_PATH + '?ref=' + BASE_BRANCH,
    { headers: ghHeaders }
  );
  if (!getRes.ok) return;
  var getData = await getRes.json();
  var current = null;
  try { current = JSON.parse(atob(getData.content.replace(/\n/g, ''))); } catch (e) {}
  if (!current || current.file !== file) return;

  var newContent = btoa(JSON.stringify({ file: '', votes: 0, date: '' }, null, 2) + '\n');
  await fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + FEATURED_PATH,
    {
      method: 'PUT',
      headers: ghHeaders,
      body: JSON.stringify({
        message: 'Clear featured build (deleted from My Builds: ' + file + ')',
        content: newContent,
        sha: getData.sha,
        branch: BASE_BRANCH
      })
    }
  );
}

async function handleMyBuildsDelete(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);

  var file = new URL(request.url).searchParams.get('file') || '';
  var files = await getSubscriberFiles(env, email);
  if (files.indexOf(file) === -1) {
    return json({ success: false, message: 'That build is not linked to your account' }, 403);
  }

  await deleteMemberPhoto(env, email, file);
  await triggerManifestRebuild(env);

  return json({ success: true, deleted: file });
}

// Deletes one of a member's photos and everything kept about it. The caller
// rebuilds the gallery manifest.
async function deleteMemberPhoto(env, email, file) {
  var carId = null;
  try {
    var sidecarObjForDelete = await env.GALLERY_BUCKET.get('gallery/' + file + '.json');
    if (sidecarObjForDelete) {
      var sidecarForDelete = await sidecarObjForDelete.json();
      if (sidecarForDelete && sidecarForDelete.carId) carId = sidecarForDelete.carId;
    }
  } catch (e) {}

  await env.GALLERY_BUCKET.delete('gallery/' + file);
  await env.GALLERY_BUCKET.delete('gallery/' + file + '.json');
  await removeSubscriberFile(env, email, file);

  if (carId) {
    var carRecordForDelete = await getCarRecord(env, carId);
    if (carRecordForDelete) {
      var remainingPhotos = (carRecordForDelete.photos || []).filter(function (f) { return f !== file; });
      if (remainingPhotos.length || (await getMemberCars(env, email)).indexOf(carId) !== -1) {
        // A car added without a photo stays, with its Track sessions, when its last photo goes.
        carRecordForDelete.photos = remainingPhotos;
        await saveCarRecord(env, carRecordForDelete);
      } else {
        await deleteCarRecord(env, carId);
      }
    }
  }

  var todayStr = voteWeekString(new Date());
  await env.VOTES.delete('votes:' + todayStr + ':' + file);
  await env.VOTES.delete('likes:' + file);

  try {
    await clearFeaturedIfMatches(env, file);
  } catch (e) {
    console.log('Clearing featured build failed (non-critical):', e.message);
  }
}

async function handleMyBuildsNotificationsGet(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);

  var list = await getNotifications(env, email);
  var unread = list.reduce(function (n, item) { return item.read ? n : n + 1; }, 0);
  // Unread messages (from MT3UK and friends) are counted in Profile.
  var counts = await unreadCounts(env, email);
  return json({ success: true, notifications: list, unread: unread, messagesUnread: counts.broadcasts + counts.direct });
}

async function handleMyBuildsNotificationsRead(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);

  var list = await getNotifications(env, email);
  list.forEach(function (item) { item.read = true; });
  await env.VOTES.put(notificationsKey(email), JSON.stringify(list));

  return json({ success: true });
}

// Clears notifications from the member's list: one ({ id }) or all
// ({ all: true }). A single key get/put, like the rest of notifications.
async function handleMyBuildsNotificationsClear(request, env) {
  var email = await resolveSession(request, env);
  if (!email) return json({ success: false, message: 'Please sign in again' }, 401);

  var body = {};
  try { body = await request.json(); } catch (e) {}
  var list = await getNotifications(env, email);
  if (body && body.all === true) {
    list = [];
  } else if (body && typeof body.id === 'string' && body.id) {
    list = list.filter(function (item) { return item.id !== body.id; });
  } else {
    return json({ success: false, message: 'id or all is required' }, 400);
  }
  await env.VOTES.put(notificationsKey(email), JSON.stringify(list));
  var unread = list.reduce(function (n, item) { return item.read ? n : n + 1; }, 0);
  return json({ success: true, unread: unread, remaining: list.length });
}

async function handleReviewPost(request, env) {
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ success: false, message: 'Invalid request body' }, 400);
  }

  var botcheck = ((body && body.botcheck) || '').toString();
  if (botcheck) {
    return json({ success: false, message: 'Rejected' }, 400);
  }

  var name = ((body && body.name) || '').toString().trim().slice(0, 100);
  var product = ((body && body.product) || '').toString().trim();
  var date = ((body && body.date) || '').toString().trim();
  var rating = parseInt((body && body.rating), 10);
  var comment = ((body && body.comment) || '').toString().trim().slice(0, 500);

  if (!name) return json({ success: false, message: 'Name is required' }, 400);
  if (REVIEW_PRODUCTS.indexOf(product) === -1) return json({ success: false, message: 'Please pick what you purchased' }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ success: false, message: 'Please pick a valid date' }, 400);
  if (isNaN(rating) || rating < 1 || rating > 5) return json({ success: false, message: 'Rating must be between 1 and 5' }, 400);
  if (!comment) return json({ success: false, message: 'Please add a short comment' }, 400);

  var rawPhotos = Array.isArray(body && body.photos) ? body.photos.slice(0, MAX_REVIEW_PHOTOS) : [];
  var photos = [];
  for (var i = 0; i < rawPhotos.length; i++) {
    var parsed = parseImageDataUrl(rawPhotos[i]);
    if (!parsed) return json({ success: false, message: 'One of the photos could not be read' }, 400);
    if (base64ByteLength(parsed.base64) > MAX_REVIEW_PHOTO_BYTES) {
      return json({ success: false, message: 'Photos must be under 5MB each' }, 400);
    }
    photos.push(parsed);
  }

  var ghHeaders = {
    'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'mt3uk-gallery-worker',
    'X-GitHub-Api-Version': '2022-11-28'
  };

  try {
    var getRes = await fetch(
      'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + REVIEWS_PATH + '?ref=' + BASE_BRANCH,
      { headers: ghHeaders }
    );

    var reviews = [];
    var baseSha = null;
    if (getRes.ok) {
      var getData = await getRes.json();
      baseSha = getData.sha;
      try { reviews = JSON.parse(atob(getData.content.replace(/\n/g, ''))); } catch (e) {}
      if (!Array.isArray(reviews)) reviews = [];
    } else if (getRes.status !== 404) {
      throw new Error('Could not read reviews.json (' + getRes.status + ')');
    }

    var timestamp = Date.now();
    var branchName = 'review/' + timestamp + '-' + product;

    var refRes = await fetch(
      'https://api.github.com/repos/' + OWNER + '/' + REPO + '/git/ref/heads/' + BASE_BRANCH,
      { headers: ghHeaders }
    );
    if (!refRes.ok) throw new Error('Could not read base branch (' + refRes.status + ')');
    var refData = await refRes.json();
    var baseBranchSha = refData.object.sha;

    var createRefRes = await fetch(
      'https://api.github.com/repos/' + OWNER + '/' + REPO + '/git/refs',
      {
        method: 'POST',
        headers: ghHeaders,
        body: JSON.stringify({ ref: 'refs/heads/' + branchName, sha: baseBranchSha })
      }
    );
    if (!createRefRes.ok) throw new Error('Could not create branch (' + createRefRes.status + ')');

    var photoPaths = [];
    for (var p = 0; p < photos.length; p++) {
      var photoPath = REVIEW_PHOTOS_PATH + '/' + timestamp + '-' + slugify(product) + '-' + (p + 1) + photos[p].ext;
      var photoPutRes = await fetch(
        'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + photoPath,
        {
          method: 'PUT',
          headers: ghHeaders,
          body: JSON.stringify({
            message: 'Add review photo for ' + product + ' from ' + name,
            content: photos[p].base64,
            branch: branchName
          })
        }
      );
      if (!photoPutRes.ok) throw new Error('Could not commit review photo (' + photoPutRes.status + ')');
      photoPaths.push(photoPath);
    }

    reviews.push({ product: product, name: name, date: date, rating: rating, comment: comment, photos: photoPaths });

    var newContent = btoa(unescape(encodeURIComponent(JSON.stringify(reviews, null, 2) + '\n')));

    var putBody = {
      message: 'Add review for ' + product + ' from ' + name,
      content: newContent,
      branch: branchName
    };
    if (baseSha) putBody.sha = baseSha;

    var putRes = await fetch(
      'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + REVIEWS_PATH,
      {
        method: 'PUT',
        headers: ghHeaders,
        body: JSON.stringify(putBody)
      }
    );
    if (!putRes.ok) throw new Error('Could not commit review (' + putRes.status + ')');

    var prBody = '**Product:** ' + product + '\n**Rating:** ' + rating + '/5\n**Submitted by:** ' + name +
      '\n**Comment:** ' + comment + '\n**Photos:** ' + photoPaths.length +
      '\n\nMerge this PR to publish the review on the site, or close it to reject the submission.';

    var prRes = await fetch(
      'https://api.github.com/repos/' + OWNER + '/' + REPO + '/pulls',
      {
        method: 'POST',
        headers: ghHeaders,
        body: JSON.stringify({
          title: 'Review submission: ' + product + ' (' + rating + '/5 by ' + name + ')',
          head: branchName,
          base: BASE_BRANCH,
          body: prBody
        })
      }
    );
    if (!prRes.ok) throw new Error('Could not open pull request (' + prRes.status + ')');
    var prData = await prRes.json();

    try {
      await fetch(
        'https://api.github.com/repos/' + OWNER + '/' + REPO + '/issues/' + prData.number + '/comments',
        {
          method: 'POST',
          headers: ghHeaders,
          body: JSON.stringify({
            body: '@' + OWNER + ' New review submission for review!'
          })
        }
      );
    } catch (commentErr) {
      console.log('Comment creation failed (non-critical):', commentErr.message);
    }

    return json({ success: true, pr_url: prData.html_url });
  } catch (err) {
    return json({ success: false, message: err.message }, 500);
  }
}

async function tallyVotesIfUkMidnight(env) {
  var now = new Date();
  var ukHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).format(now);
  if (ukHour !== '00') return;

  // Build of the Week: the week's vote closes at midnight going into Monday.
  var todayStr = ukDateString(now);
  if (voteWeekString(now) !== todayStr) return;
  var closedDay = addDaysToDateString(todayStr, -7);
  var prefix = 'votes:' + closedDay + ':';

  var list = await env.VOTES.list({ prefix: prefix });
  if (!list.keys.length) return;

  var counts = [];
  var winnerVotes = 0;
  for (var i = 0; i < list.keys.length; i++) {
    var key = list.keys[i];
    var count = parseInt((await env.VOTES.get(key.name)) || '0', 10);
    counts.push({ file: key.name.slice(prefix.length), votes: count });
  }
  // Only members' current entries count (one per member), in case a
  // member had more than one photo open for the vote.
  try {
    var entryFiles = {};
    voteEntries(await listGalleryEntriesFromR2(env), closedDay).forEach(function (p) { entryFiles[p.file] = true; });
    counts = counts.filter(function (c) { return entryFiles[c.file]; });
  } catch (e) {}
  counts.forEach(function (c) { if (c.votes > winnerVotes) winnerVotes = c.votes; });
  if (winnerVotes < 1) return;

  var tied = counts.filter(function (c) { return c.votes === winnerVotes; });
  var winnerFile = tied[0].file;

  if (tied.length > 1) {
    // Tie-break: the candidate whose most recent counted vote came in
    // earliest is treated as the first to reach the tied vote count.
    var metaPrefix = 'voter-meta:' + closedDay + ':';
    var metaList = await env.VOTES.list({ prefix: metaPrefix });
    var latestVoteAt = {};
    await Promise.all(metaList.keys.map(async function (k) {
      var raw = await env.VOTES.get(k.name);
      var meta = null;
      try { meta = JSON.parse(raw); } catch (e) {}
      if (!meta || !meta.file || !meta.ts) return;
      if (!latestVoteAt[meta.file] || meta.ts > latestVoteAt[meta.file]) {
        latestVoteAt[meta.file] = meta.ts;
      }
    }));

    var earliest = tied[0];
    var earliestTs = latestVoteAt[earliest.file] || Infinity;
    for (var t = 1; t < tied.length; t++) {
      var ts = latestVoteAt[tied[t].file] || Infinity;
      if (ts < earliestTs) {
        earliestTs = ts;
        earliest = tied[t];
      }
    }
    winnerFile = earliest.file;
  }

  var ghHeaders = {
    'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'mt3uk-gallery-worker',
    'X-GitHub-Api-Version': '2022-11-28'
  };

  var getRes = await fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + FEATURED_PATH + '?ref=' + BASE_BRANCH,
    { headers: ghHeaders }
  );
  if (!getRes.ok) throw new Error('Could not read featured.json (' + getRes.status + ')');
  var getData = await getRes.json();

  var currentDecoded = null;
  try { currentDecoded = JSON.parse(atob(getData.content.replace(/\n/g, ''))); } catch (e) {}
  if (currentDecoded && currentDecoded.file === winnerFile && currentDecoded.date === closedDay) return;

  var newContent = btoa(JSON.stringify({ file: winnerFile, votes: winnerVotes, date: closedDay }, null, 2) + '\n');

  var putRes = await fetch(
    'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + FEATURED_PATH,
    {
      method: 'PUT',
      headers: ghHeaders,
      body: JSON.stringify({
        message: 'Feature ' + winnerFile + ' as Build of the Week (week of ' + closedDay + ')',
        content: newContent,
        sha: getData.sha,
        branch: BASE_BRANCH
      })
    }
  );
  if (!putRes.ok) throw new Error('Could not update featured.json (' + putRes.status + ')');
}

// Every email goes through here. On the test copy (mt3uk-test) TEST_EMAIL_TO is set, and every email goes to that
// address instead, with the real recipient in the subject. On live it is not set, so mail is unchanged.
var mailRedirectTo = null;
// Approved testers on the test copy: mail to them goes to them directly (kept in KV as test-testers, see handleTestTesters).
var mailTesters = [];
function mailMessage(from, to, raw) {
  if (!mailRedirectTo) return new EmailMessage(from, to, raw);
  if (mailTesters.indexOf(String(to).toLowerCase()) !== -1) return new EmailMessage(from, to, raw);
  var redirected = raw.replace(/^To: .*$/m, 'To: ' + mailRedirectTo).replace(/^Subject: (.*)$/m, 'Subject: [test, for ' + to + '] $1');
  return new EmailMessage(from, mailRedirectTo, redirected);
}

export default {
  async fetch(request, env, ctx) {
    mailRedirectTo = env.TEST_EMAIL_TO || null;
    mailTesters = mailRedirectTo ? await testTesters(env) : [];
    var url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return json({ ok: true });
    }

    // Piggyback the 8pm subscribers digest on any request, same reasoning
    // as the vote tally below: cron triggers aren't reliably firing on this account.
    ctx.waitUntil(sendSubscribersDigestIfUk8pm(env).catch(function (e) {
      console.log('Subscribers digest failed:', e.message);
    }));

    if (url.pathname === '/votes' || url.pathname === '/vote') {
      // Cron triggers aren't reliably invoking `scheduled` on this account, so
      // piggyback the midnight tally on normal vote traffic as a safety net.
      ctx.waitUntil(tallyVotesIfUkMidnight(env).catch(function (e) {
        console.log('Tally failed:', e.message);
      }));
    }

    if (url.pathname === '/admin/send-digest' && request.method === 'POST') {
      return handleAdminSendDigest(request, env);
    }

    if (url.pathname === '/votes/all' && request.method === 'GET') {
      return handleVotesAll(request, env);
    }
    if (url.pathname === '/votes/all' && request.method === 'DELETE') {
      return handleVoteDelete(request, env);
    }
    if (url.pathname === '/votes/all' && request.method === 'PUT') {
      return handleVoteSet(request, env);
    }
    if (url.pathname === '/votes/voters' && request.method === 'GET') {
      return handleVotersList(request, env);
    }
    if (url.pathname === '/votes' && request.method === 'GET') {
      return handleVotesGet(request, env, ctx);
    }
    if (url.pathname === '/vote' && request.method === 'POST') {
      return handleVotePost(request, env, ctx);
    }
    if (url.pathname === '/review' && request.method === 'POST') {
      return handleReviewPost(request, env);
    }
    if (url.pathname === '/likes' && request.method === 'GET') {
      return handleLikesGet(request, env, ctx);
    }
    if (url.pathname === '/likes/who' && request.method === 'GET') {
      return handleLikersGet(request, env);
    }
    if (url.pathname === '/likes' && request.method === 'POST') {
      return handleLikePost(request, env, ctx);
    }
    if (url.pathname === '/events/admin' && request.method === 'GET') {
      return handleEventsAdminList(request, env);
    }
    if (url.pathname === '/events/admin' && request.method === 'POST') {
      return handleEventsAdminSave(request, env);
    }
    if (url.pathname === '/events/admin' && request.method === 'DELETE') {
      return handleEventsAdminDelete(request, env);
    }
    if (url.pathname === '/events/pages/admin' && request.method === 'GET') {
      return handleEventPagesAdminList(request, env);
    }
    if (url.pathname === '/events/pages/admin/save' && request.method === 'POST') {
      return handleEventPagesAdminSave(request, env);
    }
    if (url.pathname === '/events/pages/admin/action' && request.method === 'POST') {
      return handleEventPagesAdminAction(request, env);
    }
    if (url.pathname === '/events/pages/admin/image' && request.method === 'POST') {
      return handleEventPagesImage(request, env);
    }
    if (url.pathname === '/events/pages/admin/preview-link' && request.method === 'POST') {
      return handleEventPreviewMint(request, env);
    }
    if (url.pathname === '/admin/viewer-token' && request.method === 'POST') {
      return handleAdminViewerToken(request, env);
    }
    if (url.pathname === '/admin/viewer-check' && request.method === 'GET') {
      return handleAdminViewerCheck(request, env);
    }
    if (url.pathname === '/events/pages/preview/session' && request.method === 'POST') {
      return handleEventPreviewSession(request, env);
    }
    if (url.pathname === '/interviews/preview/session' && request.method === 'POST') {
      return handleInterviewPreviewSession(request, env);
    }
    if (url.pathname === '/events/pages/preview/request' && request.method === 'POST') {
      return handleEventPreviewRequest(request, env);
    }
    if (url.pathname === '/events/pages/preview/verify' && request.method === 'POST') {
      return handleEventPreviewVerify(request, env);
    }
    if (url.pathname === '/events/pages/admin/preview' && request.method === 'GET') {
      return handleEventPreviewAdminList(request, env);
    }
    if (url.pathname === '/events/pages/admin/preview' && request.method === 'POST') {
      return handleEventPreviewAdminSave(request, env);
    }
    if (url.pathname === '/events/pages/preview/link' && request.method === 'POST') {
      return handleEventPreviewLink(request, env);
    }
    if (url.pathname === '/events/pages/preview/check' && request.method === 'GET') {
      return handleEventPreviewCheck(request, env);
    }
    if (url.pathname === '/events/pages/preview/content' && request.method === 'GET') {
      return handleEventPreviewContent(request, env);
    }
    if (url.pathname === '/interviews/admin' && request.method === 'GET') {
      return handleInterviewsAdminList(request, env);
    }
    if (url.pathname === '/interviews/admin/action' && request.method === 'POST') {
      return handleInterviewsAdminAction(request, env);
    }
    if (url.pathname === '/interviews/admin' && request.method === 'POST') {
      return handleInterviewsAdminSave(request, env);
    }
    if (url.pathname === '/profile' && request.method === 'GET') {
      return handleProfileGet(request, env);
    }
    if (url.pathname === '/profile' && request.method === 'POST') {
      return handleProfileUpdate(request, env);
    }
    if (url.pathname === '/profile/leave' && request.method === 'POST') {
      return handleProfileLeave(request, env);
    }
    if (url.pathname === '/email/unsubscribe' && (request.method === 'GET' || request.method === 'POST')) {
      return handleEmailUnsubscribe(request, env);
    }
    if (url.pathname === '/profile/apps' && request.method === 'GET') {
      return handleProfileApps(request, env);
    }
    if (url.pathname === '/profile/nickname' && request.method === 'GET') {
      return handleNicknameCheck(request, env);
    }
    if (url.pathname === '/profile/search' && request.method === 'GET') {
      return handleProfileSearch(request, env);
    }
    if (url.pathname === '/profile/admin/nicknames' && request.method === 'POST') return handleProfileAdminNicknames(request, env);
    if (url.pathname === '/profile/friends' && request.method === 'POST') {
      return handleProfileFriends(request, env, ctx);
    }
    if (url.pathname === '/profile/messages' && request.method === 'GET') {
      return handleProfileMessages(request, env);
    }
    if (url.pathname === '/profile/messages/read' && request.method === 'POST') {
      return handleProfileMessagesRead(request, env);
    }
    if (url.pathname === '/profile/messages/thread' && request.method === 'GET') {
      return handleProfileThread(request, env);
    }
    if (url.pathname === '/profile/messages/send' && request.method === 'POST') {
      return handleProfileMessageSend(request, env);
    }
    if (url.pathname === '/profile/messages/edit' && request.method === 'POST') return handleProfileMessageEdit(request, env);
    if (url.pathname === '/profile/messages/react' && request.method === 'POST') {
      return handleProfileMessageReact(request, env);
    }
    if (url.pathname === '/profile/messages/photo' && request.method === 'GET') {
      return handleProfileMessagePhoto(request, env);
    }
    if (url.pathname === '/admin/dm-photo' && request.method === 'GET') {
      return handleAdminDmPhoto(request, env);
    }
    if (url.pathname === '/profile/messages/report' && request.method === 'POST') {
      return handleProfileMessageReport(request, env);
    }
    if (url.pathname === '/admin/broadcasts' && request.method === 'GET') {
      return handleAdminBroadcastsGet(request, env);
    }
    if (url.pathname === '/admin/broadcasts' && request.method === 'POST') {
      return handleAdminBroadcastSave(request, env);
    }
    if (url.pathname === '/admin/broadcasts/test' && request.method === 'POST') {
      return handleAdminBroadcastTest(request, env);
    }
    if (url.pathname === '/admin/broadcasts/email-one' && request.method === 'POST') {
      return handleAdminBroadcastEmailOne(request, env);
    }
    if (url.pathname === '/admin/broadcasts/email' && request.method === 'POST') {
      return handleAdminBroadcastEmail(request, env);
    }
    if (url.pathname === '/admin/passkeys/nudge' && request.method === 'POST') {
      return handleAdminPasskeyNudge(request, env);
    }
    if (url.pathname === '/admin/dm-reports' && request.method === 'POST') {
      return handleAdminDmReports(request, env);
    }
    if (url.pathname === '/interviews/preview/request' && request.method === 'POST') {
      return handleInterviewPreviewRequest(request, env);
    }
    if (url.pathname === '/interviews/preview/verify' && request.method === 'POST') {
      return handleInterviewPreviewVerify(request, env);
    }
    if (url.pathname === '/interviews/preview/link' && request.method === 'POST') {
      return handleInterviewPreviewLink(request, env);
    }
    if (url.pathname === '/interviews/preview/check' && request.method === 'GET') {
      return handleInterviewPreviewCheck(request, env);
    }
    if (url.pathname === '/interviews/admin/preview' && request.method === 'GET') {
      return handleInterviewPreviewAdminList(request, env);
    }
    if (url.pathname === '/interviews/admin/preview' && request.method === 'POST') {
      return handleInterviewPreviewAdminSave(request, env);
    }
    if (url.pathname === '/comments/admin' && request.method === 'GET') {
      return handleCommentsAdminList(request, env);
    }
    if (url.pathname === '/comments/admin' && request.method === 'DELETE') {
      return handleCommentsAdminDelete(request, env);
    }
    if (url.pathname === '/comments/report' && request.method === 'POST') {
      return handleCommentReport(request, env, ctx);
    }
    if (url.pathname === '/gallery/report' && request.method === 'POST') {
      return handlePhotoReport(request, env);
    }
    if (url.pathname === '/gallery/live' && request.method === 'GET') {
      return handleGalleryLive(request, env, ctx);
    }
    if (url.pathname === '/gallery/admin/reports' && request.method === 'GET') {
      return handlePhotoReportsAdminList(request, env);
    }
    if (url.pathname === '/gallery/admin/reports/dismiss' && request.method === 'POST') {
      return handlePhotoReportsAdminDismiss(request, env);
    }
    if (url.pathname === '/admin/vote-entries' && request.method === 'GET') {
      return handleAdminVoteEntries(request, env);
    }
    if (url.pathname === '/admin/vote-entries' && request.method === 'POST') {
      return handleAdminVoteEntryUpdate(request, env);
    }
    if (url.pathname === '/gallery/admin/photo' && request.method === 'DELETE') {
      return handleGalleryAdminPhotoDelete(request, env);
    }
    if (url.pathname === '/gallery/claim' && request.method === 'POST') {
      return handleGalleryClaim(request, env);
    }
    if (url.pathname === '/admin/run-tests' && request.method === 'POST') {
      return handleRunTests(request, env);
    }
    if (url.pathname === '/gallery/admin/claims' && request.method === 'GET') {
      return handleGalleryClaimsAdminList(request, env);
    }
    if (url.pathname === '/gallery/admin/claims' && request.method === 'DELETE') {
      return handleGalleryClaimsAdminRemove(request, env);
    }
    if (url.pathname === '/gallery/admin/claims/decide' && request.method === 'POST') {
      return handleGalleryClaimsAdminDecide(request, env);
    }
    if (url.pathname === '/gallery/admin/claims/undo' && request.method === 'POST') {
      return handleGalleryClaimsAdminUndo(request, env);
    }
    if (url.pathname === '/gallery/admin/claims/assign' && request.method === 'POST') {
      return handleGalleryClaimsAdminAssign(request, env);
    }
    if (url.pathname === '/gallery/admin/unclaimed' && request.method === 'GET') {
      return handleGalleryAdminUnclaimedList(request, env);
    }
    if (url.pathname === '/gallery/admin/subscribers' && request.method === 'GET') {
      return handleGalleryAdminSubscribersList(request, env);
    }
    if (url.pathname === '/gallery/admin/subscribers' && request.method === 'POST') {
      return handleGalleryAdminSubscriberCreate(request, env);
    }
    if (url.pathname === '/gallery/admin/subscribers/link' && request.method === 'POST') {
      return handleGalleryAdminSubscriberLink(request, env);
    }
    if (url.pathname === '/gallery/admin/subscribers/name' && request.method === 'POST') {
      return handleGalleryAdminSubscriberName(request, env);
    }
    if (url.pathname === '/gallery/admin/subscribers/rename' && request.method === 'POST') {
      return handleGalleryAdminSubscriberRename(request, env);
    }
    if (url.pathname === '/gallery/admin/subscribers/unassign' && request.method === 'POST') {
      return handleGalleryAdminSubscriberUnassign(request, env);
    }
    if (url.pathname === '/gallery/admin/subscribers' && request.method === 'DELETE') {
      return handleGalleryAdminSubscriberDelete(request, env);
    }
    if (url.pathname === '/comments/like' && request.method === 'POST') {
      return handleCommentLike(request, env, ctx);
    }
    if (url.pathname === '/comments' && request.method === 'GET') {
      return handleCommentsGet(request, env, ctx);
    }
    if (url.pathname === '/comment-counts' && request.method === 'GET') {
      return handleCommentCountsGet(request, env, ctx);
    }
    if (url.pathname === '/comments' && request.method === 'POST') {
      return handleCommentsPost(request, env, ctx);
    }
    if (url.pathname === '/comments/mine' && request.method === 'DELETE') {
      return handleCommentsSelfDelete(request, env);
    }
    if (url.pathname === '/shop-products' && request.method === 'GET') {
      return handleShopProducts(request, ctx, env);
    }
    if (url.pathname === '/my-builds/request-link' && request.method === 'POST') {
      return handleMyBuildsRequestLink(request, env);
    }
    if (url.pathname === '/laps/signin' && request.method === 'GET') {
      return handleLapsSigninPublic(request, env);
    }
    if (url.pathname === '/feedback' && request.method === 'POST') return handleFeedbackSubmit(request, env);
    if (url.pathname === '/feedback/admin' && (request.method === 'GET' || request.method === 'POST')) return handleFeedbackAdmin(request, env);
    if (url.pathname === '/laps/signups/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsSignupsAdmin(request, env);
    }
    if (url.pathname === '/laps/members/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsMembersAdmin(request, env);
    }
    if (url.pathname === '/laps/signin/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsSigninAdmin(request, env);
    }
    if (url.pathname === '/my-builds/join' && request.method === 'POST') {
      return handleMyBuildsJoin(request, env);
    }
    if (url.pathname === '/my-builds/join-mt3uk' && request.method === 'POST') {
      return handleMyBuildsJoinMt3uk(request, env);
    }
    if (url.pathname === '/session/handover' && request.method === 'POST') {
      return handleSessionHandover(request, env);
    }
    if (url.pathname === '/session/handover/redeem' && request.method === 'POST') {
      return handleSessionHandoverRedeem(request, env);
    }
    if (url.pathname === '/session/refresh' && request.method === 'GET') {
      return handleSessionRefresh(request, env);
    }
    if (url.pathname === '/session/sign-out-all' && request.method === 'POST') {
      return handleSessionSignOutAll(request, env);
    }
    if (url.pathname === '/passkey/register/options' && request.method === 'POST') {
      return handlePasskeyRegisterOptions(request, env);
    }
    if (url.pathname === '/passkey/register/verify' && request.method === 'POST') {
      return handlePasskeyRegisterVerify(request, env);
    }
    if (url.pathname === '/passkey/login/options' && request.method === 'POST') {
      return handlePasskeyLoginOptions(request, env);
    }
    if (url.pathname === '/passkey/login/verify' && request.method === 'POST') {
      return handlePasskeyLoginVerify(request, env);
    }
    if (url.pathname === '/passkey/list' && request.method === 'GET') {
      return handlePasskeyList(request, env);
    }
    if (url.pathname === '/passkey/delete' && request.method === 'POST') {
      return handlePasskeyDelete(request, env);
    }
    if (url.pathname === '/my-builds/verify-code' && request.method === 'POST') {
      return handleMyBuildsVerifyCode(request, env);
    }
    if (url.pathname === '/my-builds/session' && request.method === 'GET') {
      return handleMyBuildsSession(request, env);
    }
    if (url.pathname === '/my-builds' && request.method === 'GET') {
      return handleMyBuildsGet(request, env);
    }
    if (url.pathname === '/my-builds/upload' && request.method === 'POST') {
      return handleMyBuildsUpload(request, env);
    }
    if (url.pathname === '/my-builds' && request.method === 'PUT') {
      return handleMyBuildsUpdate(request, env);
    }
    if (url.pathname === '/cars/public' && request.method === 'GET') {
      return handleCarPublic(request, env);
    }
    if (url.pathname === '/navigate/route' && request.method === 'POST') {
      return handleNavigateRoute(request, env);
    }
    if (url.pathname === '/navigate/runs' && (request.method === 'GET' || request.method === 'POST')) {
      return handleNavigateRuns(request, env);
    }
    if (url.pathname === '/navigate/search' && request.method === 'GET') {
      return handleNavigateSearch(request, env);
    }
    if (url.pathname === '/navigate/places' && request.method === 'GET') {
      return handleNavigatePlaces(request, env);
    }
    if (url.pathname === '/navigate/places/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleNavigatePlacesAdmin(request, env);
    }
    if (url.pathname === '/laps/racebox/access' && request.method === 'GET') {
      return handleLapsRaceboxAccess(request, env);
    }
    if (url.pathname === '/laps/racebox/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsRaceboxAdmin(request, env);
    }
    if (url.pathname === '/laps/offline/access' && request.method === 'GET') {
      return handleLapsOfflineAccess(request, env);
    }
    if (url.pathname === '/laps/offline/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsOfflineAdmin(request, env);
    }
    if (url.pathname === '/sessions-tree/access' && request.method === 'GET') {
      return handleSessionsTreeAccess(request, env);
    }
    if (url.pathname === '/sessions-tree/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleSessionsTreeAdmin(request, env);
    }
    if (url.pathname === '/track/access' && request.method === 'GET') {
      return handleTrackAccess(request, env);
    }
    if (url.pathname === '/track/access/request' && request.method === 'POST') {
      return handleTrackAccessRequest(request, env);
    }
    if (url.pathname === '/track/access/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackAccessAdmin(request, env);
    }
    if (url.pathname === '/track/admin/course' && request.method === 'POST') {
      return handleTrackAdminCourse(request, env);
    }
    if (url.pathname === '/track/admin/boardcheck' && request.method === 'GET') {
      return handleTrackAdminBoardCheck(request, env);
    }
    if (url.pathname === '/track/admin/boardrepair' && request.method === 'POST') {
      return handleTrackAdminBoardRepair(request, env);
    }
    if (url.pathname === '/track/admin/boardproblems' && request.method === 'GET') {
      return handleTrackAdminBoardProblems(request, env);
    }
    if (url.pathname === '/track/admin/sessions' && request.method === 'GET') {
      return handleTrackAdminSessions(request, env);
    }
    if (url.pathname === '/track/admin/new-sessions' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackAdminNewSessions(request, env);
    }
    if (url.pathname === '/track/tiers/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackTiersAdmin(request, env);
    }
    if (url.pathname === '/track/kinds/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackKindsAdmin(request, env);
    }
    if (url.pathname === '/track/kinds/access' && request.method === 'GET') {
      return handleTrackKindsAccess(request, env);
    }
    if (url.pathname === '/track/tiers/request' && request.method === 'POST') {
      return handleTrackQuotaRequest(request, env);
    }
    if (url.pathname === '/track/tiers/access' && request.method === 'GET') {
      return handleTrackTiersAccess(request, env);
    }
    if (url.pathname === '/track/tiers/public' && request.method === 'GET') {
      return handleTrackTiersPublic(env);
    }
    if (url.pathname === '/laps/pro/trial/start' && request.method === 'POST') {
      return handleLapsProTrialStart(request, env);
    }
    if (url.pathname === '/laps/pro/trial/free' && request.method === 'POST') {
      return handleLapsProTrialFree(request, env);
    }
    if (url.pathname === '/laps/pro/subscribe' && request.method === 'POST') {
      return handleLapsProSubscribe(request, env);
    }
    if (url.pathname === '/laps/pro/return' && request.method === 'POST') {
      return handleLapsProReturn(request, env);
    }
    if (url.pathname === '/laps/pro/cancel' && request.method === 'POST') {
      return handleLapsProCancel(request, env);
    }
    if (url.pathname === '/laps/pro/paypal/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsProPaypalAdmin(request, env);
    }
    if (url.pathname === '/laps/pro/webhook' && request.method === 'POST') {
      return handleLapsProWebhook(request, env);
    }
    if (url.pathname === '/track/admin/session' && request.method === 'POST') {
      return handleTrackAdminSessionRename(request, env);
    }
    if (url.pathname === '/track/admin/retime' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackAdminRetime(request, env);
    }
    if (url.pathname === '/track/admin/retime/source' && request.method === 'GET') {
      return handleTrackAdminRetimeSource(request, env);
    }
    // The member's own sessions need access (early preview): lists, saves,
    // changes, readings and deletes. Shared sessions and boards stay public.
    if ((url.pathname === '/track/sessions' || url.pathname === '/track/session/source' || url.pathname === '/track/session/car' || url.pathname === '/track/courses' ||
        url.pathname === '/track/favourites' || (url.pathname === '/track/likes' && request.method === 'POST') || url.pathname === '/track/ranks' || url.pathname === '/track/lines/status' || url.pathname === '/track/lines/request' || url.pathname === '/track/lines/propose' || url.pathname === '/track/rename/status' || url.pathname === '/track/rename/request' || url.pathname === '/track/rename/propose' || (url.pathname === '/track/lines/image' && request.method === 'POST') ||
        (url.pathname === '/track/session' && request.method !== 'GET')) && request.method !== 'OPTIONS') {
      var noAccess = await trackAccessGate(request, env);
      if (noAccess) return noAccess;
    }
    if (url.pathname === '/track/ranks' && request.method === 'GET') return handleTrackRanks(request, env);
    if (url.pathname === '/track/favourites' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackFavourites(request, env);
    }
    if (url.pathname === '/track/likes' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackLikes(request, env);
    }
    if (url.pathname === '/track/sessions' && request.method === 'GET') {
      return handleTrackSessionsList(request, env);
    }
    if (url.pathname === '/track/sessions' && request.method === 'POST') {
      return handleTrackSessionSave(request, env);
    }
    if (url.pathname === '/track/session' && request.method === 'GET') {
      return handleTrackSessionGet(request, env);
    }
    if (url.pathname === '/track/session' && request.method === 'PUT') {
      return handleTrackSessionUpdate(request, env);
    }
    if (url.pathname === '/track/rename/status' && request.method === 'GET') return handleTrackRenameStatus(request, env);
    if (url.pathname === '/track/rename/request' && request.method === 'POST') return handleTrackRenameRequest(request, env);
    if (url.pathname === '/track/rename/propose' && request.method === 'POST') return handleTrackRenamePropose(request, env);
    if (url.pathname === '/track/lines/status' && request.method === 'GET') {
      return handleTrackLinesStatus(request, env);
    }
    if (url.pathname === '/track/lines/request' && request.method === 'POST') {
      return handleTrackLinesRequest(request, env);
    }
    if (url.pathname === '/track/lines/image' && (request.method === 'POST' || request.method === 'GET')) {
      return handleTrackLinesImage(request, env);
    }
    if (url.pathname === '/track/lines/propose' && request.method === 'POST') {
      return handleTrackLinesPropose(request, env);
    }
    if (url.pathname === '/track/lines/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackLinesAdmin(request, env);
    }
    if (url.pathname === '/pads' && request.method === 'GET') {
      return handlePadsPublic(request, env);
    }
    if (url.pathname === '/pads/admin' && (request.method === 'GET' || request.method === 'PUT')) {
      return handlePadsAdmin(request, env);
    }
    if (url.pathname === '/tyres' && request.method === 'GET') {
      return handleTyresPublic(request, env);
    }
    if (url.pathname === '/tyres/admin' && (request.method === 'GET' || request.method === 'PUT')) {
      return handleTyresAdmin(request, env);
    }
    if (url.pathname === '/vehicles' && request.method === 'GET') {
      return handleVehiclesPublic(request, env);
    }
    if (url.pathname === '/vehicles/admin' && (request.method === 'GET' || request.method === 'PUT')) {
      return handleVehiclesAdmin(request, env);
    }
    if (url.pathname === '/track/session/source' && request.method === 'POST') {
      return handleTrackSourceSave(request, env);
    }
    if (url.pathname === '/track/session/source' && request.method === 'GET') {
      return handleTrackSourceGet(request, env);
    }
    if (url.pathname === '/track/session/car' && request.method === 'POST') {
      return handleTrackCarUpdate(request, env);
    }
    if (url.pathname === '/track/session' && request.method === 'DELETE') {
      return handleTrackSessionDelete(request, env);
    }
    if (url.pathname === '/profile/public' && request.method === 'GET') return handleProfilePublic(request, env);
    if (url.pathname === '/track/public' && request.method === 'GET') {
      return handleTrackPublic(request, env);
    }
    if (url.pathname === '/track/board' && request.method === 'GET') {
      return handleTrackBoard(request, env, false);
    }
    if (url.pathname === '/drag/board' && request.method === 'GET') {
      return handleTrackBoard(request, env, true);
    }
    if (url.pathname === '/sprint/board' && request.method === 'GET') {
      return handleTrackBoard(request, env, 'sprint');
    }
    if (url.pathname === '/track/admin/usage' && request.method === 'GET') {
      return handleTrackAdminUsage(request, env);
    }
    if (url.pathname === '/track/admin/cars' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackAdminCars(request, env);
    }
    if (url.pathname === '/track/admin/photo-bests' && request.method === 'GET') {
      return handleTrackAdminPhotoBests(request, env);
    }
    if (url.pathname === '/track/admin/drive' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackAdminDrive(request, env);
    }
    if (url.pathname === '/track/boards/rebuild' && request.method === 'POST') {
      return handleTrackBoardsRebuild(request, env);
    }
    if (url.pathname === '/track/admin/owner-emails' && request.method === 'POST') {
      return handleTrackOwnerEmails(request, env);
    }
    if (url.pathname === '/track/admin/all-sessions' && request.method === 'GET') {
      return handleTrackAdminAllSessions(request, env);
    }
    if (url.pathname === '/track/admin/logger-rename' && request.method === 'POST') {
      return handleTrackAdminLoggerRename(request, env);
    }
    if (url.pathname === '/track/counts' && request.method === 'GET') {
      return handleTrackCounts(request, env);
    }
    if (url.pathname === '/track/mode-runs' && request.method === 'GET') {
      return handleTrackModeRuns(request, env);
    }
    if (url.pathname === '/admin/daily-summary' && request.method === 'POST') {
      return handleAdminDailySummary(request, env);
    }
    if (url.pathname === '/shop/sales' && request.method === 'GET') return handleShopSales(env);
    if (url.pathname === '/shop/sales/admin' && (request.method === 'GET' || request.method === 'POST')) return handleShopSalesAdmin(request, env);
    if (url.pathname === '/shop/discounts' && request.method === 'GET') return handleShopDiscounts(env);
    if (url.pathname === '/shop/discounts/admin' && (request.method === 'GET' || request.method === 'POST')) return handleShopDiscountsAdmin(request, env)
    if (url.pathname === '/shop/checkout' && request.method === 'POST') return handleShopCheckout(request, env);
    if (url.pathname === '/shop/quote' && request.method === 'POST') return handleShopQuote(request, env);;
    if (url.pathname === '/shop/stripe-webhook' && request.method === 'POST') return handleStripeWebhook(request, env);
    if ((url.pathname === '/shop/catalogue/admin' || url.pathname === '/shop/catalogue/admin/image') && (request.method === 'GET' || request.method === 'POST')) return handleShopCatalogueAdmin(request, env);
    if (url.pathname === '/shop/stock/admin' && (request.method === 'GET' || request.method === 'POST')) return handleShopStockAdmin(request, env);
    if (url.pathname === '/shop/orders/admin' && (request.method === 'GET' || request.method === 'POST')) return handleShopOrdersAdmin(request, env);
    if (url.pathname === '/shop/home' && request.method === 'GET') return handleShopHomePublic(env);
    if (url.pathname === '/home/layout' && request.method === 'GET') return handleHomeLayoutPublic(env);
    if (url.pathname === '/home/layout/admin' && (request.method === 'GET' || request.method === 'POST')) return handleHomeLayoutAdmin(request, env);
    if (url.pathname === '/home/members/admin' && (request.method === 'GET' || request.method === 'POST')) return handleHomeMembersAdmin(request, env);
    if (url.pathname === '/home/cards/rebuild' && request.method === 'POST') return handleCardSharesRebuild(request, env);
    if (url.pathname === '/site/theme' && request.method === 'GET') return handleSiteThemePublic(env);
    if (url.pathname === '/site/theme/admin' && (request.method === 'GET' || request.method === 'POST')) return handleSiteThemeAdmin(request, env);
    if (url.pathname === '/shop/home/admin' && (request.method === 'GET' || request.method === 'POST')) return handleShopHomeAdmin(request, env);
    if (url.pathname === '/laps/news' && request.method === 'GET') {
      return handleLapsNewsPublic(request, env);
    }
    if (url.pathname === '/laps/news/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsNewsAdmin(request, env);
    }
    if (url.pathname === '/laps/explainer' && request.method === 'GET') {
      return handleLapsExplainerPublic(request, env);
    }
    if (url.pathname === '/laps/explainer/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsExplainerAdmin(request, env);
    }
    if (url.pathname === '/laps/explainer/admin/audio' && (request.method === 'POST' || request.method === 'DELETE')) {
      return handleLapsExplainerAudio(request, env);
    }
    if (url.pathname === '/sound/ev' && request.method === 'GET') {
      return handleEvSoundPublic(request, env);
    }
    if (url.pathname === '/sound/ev/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleEvSoundAdmin(request, env);
    }
    if (url.pathname === '/sound/session' && request.method === 'GET') {
      return handleSessionSoundPublic(request, env);
    }
    if (url.pathname === '/sound/session/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleSessionSoundAdmin(request, env);
    }
    if (url.pathname === '/laps/logo' && request.method === 'GET') {
      return handleLapsLogoPublic(request, env);
    }
    if (url.pathname === '/laps/logo/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsLogoAdmin(request, env);
    }
    if (url.pathname === '/laps/panels' && request.method === 'GET') {
      return handleLapsPanelsPublic(request, env);
    }
    if (url.pathname === '/laps/panels/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsPanelsAdmin(request, env);
    }
    if (url.pathname === '/site/buttons' && request.method === 'GET') {
      return handleSiteButtonsPublic(request, env);
    }
    if (url.pathname === '/site/buttons/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleSiteButtonsAdmin(request, env);
    }
    if (url.pathname === '/site/look' && request.method === 'GET') {
      return handleSiteLookPublic(request, env);
    }
    if (url.pathname === '/site/look/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleSiteLookAdmin(request, env);
    }
    if (url.pathname === '/laps/heading-layout' && request.method === 'GET') {
      return handleLapsHeadingPublic(request, env);
    }
    if (url.pathname === '/laps/heading-layout/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleLapsHeadingAdmin(request, env);
    }
    if (url.pathname === '/track/copy' && request.method === 'GET') {
      return handleTrackCopyPublic(request, env);
    }
    if (url.pathname === '/track/copy/admin' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackCopyAdmin(request, env);
    }
    if (url.pathname === '/share/versions' && request.method === 'GET') {
      return handleShareVersions(request, env);
    }
    if (url.pathname === '/share/add' && request.method === 'GET') {
      return handleShareAdd(request, env);
    }
    var shareRoute = /^\/share\/(track|home)(\/admin(\/image|\/photo)?)?$/.exec(url.pathname);
    if (shareRoute) {
      if (shareRoute[3] === '/photo' && request.method === 'GET') return handleShareGalleryPhoto(request, env);
      if (shareRoute[3] && request.method === 'POST') return handleShareImage(request, env, shareRoute[1]);
      if (shareRoute[2] && !shareRoute[3] && (request.method === 'GET' || request.method === 'POST')) return handleShareAdmin(request, env, shareRoute[1]);
      if (!shareRoute[2] && request.method === 'GET') return handleSharePublic(request, env, shareRoute[1]);
    }
    if (url.pathname === '/track/tracks' && request.method === 'GET') {
      return handleTrackTracks(request, env);
    }
    if (url.pathname === '/track/requests' && request.method === 'POST') {
      return handleTrackRequest(request, env);
    }
    if (url.pathname === '/track/courses' && request.method === 'POST') {
      return handleTrackCourseAdd(request, env);
    }
    if (url.pathname === '/track/admin/tracks' && (request.method === 'GET' || request.method === 'PUT')) {
      return handleTrackAdminTracks(request, env);
    }
    if (url.pathname === '/track/admin/requests' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTrackAdminRequests(request, env);
    }
    if (url.pathname === '/track/admin/board-entry' && request.method === 'DELETE') {
      return handleTrackAdminBoardEntry(request, env);
    }
    if (url.pathname === '/my-builds/car/make-private' && request.method === 'POST') {
      return handleGarageMakePrivate(request, env);
    }
    if (url.pathname === '/test/testers' && (request.method === 'GET' || request.method === 'POST')) {
      return handleTestTesters(request, env);
    }
    if (url.pathname === '/admin/alerts' && (request.method === 'GET' || request.method === 'POST')) {
      return handleAdminAlerts(request, env);
    }
    if (url.pathname === '/my-builds/car/gallery-request' && request.method === 'POST') {
      return handleGarageGalleryRequest(request, env);
    }
    if (url.pathname === '/my-builds/admin/other-makes' && (request.method === 'GET' || request.method === 'POST')) {
      return handleOtherMakesAdmin(request, env);
    }
    if (url.pathname === '/my-builds/admin/photo-rename-plan' && request.method === 'GET') {
      return handlePhotoRenamePlan(request, env);
    }
    if (url.pathname === '/my-builds/admin/garage-gallery' && (request.method === 'GET' || request.method === 'POST')) {
      return handleGarageGalleryAdmin(request, env);
    }
    if (url.pathname === '/my-builds/car/new' && request.method === 'POST') {
      return handleMyBuildsCarNew(request, env);
    }
    if (url.pathname === '/my-builds/car/remove' && request.method === 'POST') {
      return handleMyBuildsCarRemove(request, env);
    }
    if (url.pathname === '/my-builds/car' && request.method === 'PUT') {
      return handleMyBuildsCarUpdate(request, env);
    }
    if (url.pathname === '/my-builds/photo/move' && request.method === 'PUT') {
      return handleMyBuildsPhotoMove(request, env);
    }
    if (url.pathname === '/my-builds' && request.method === 'DELETE') {
      return handleMyBuildsDelete(request, env);
    }
    if (url.pathname === '/push/fcm' && request.method === 'POST') return handlePushFcmSubscribe(request, env);
    if (url.pathname === '/push/key' && request.method === 'GET') {
      return handlePushKey(request, env);
    }
    if (url.pathname === '/push/subscribe' && request.method === 'POST') {
      return handlePushSubscribe(request, env);
    }
    if (url.pathname === '/push/unsubscribe' && request.method === 'POST') {
      return handlePushUnsubscribe(request, env);
    }
    if (url.pathname === '/push/test' && request.method === 'POST') {
      return handlePushTest(request, env);
    }
    if (url.pathname === '/my-builds/profile' && request.method === 'POST') {
      return handleMyBuildsProfileUpdate(request, env);
    }
    if (url.pathname === '/my-builds/notifications' && request.method === 'GET') {
      return handleMyBuildsNotificationsGet(request, env);
    }
    if (url.pathname === '/my-builds/notifications/read' && request.method === 'POST') {
      return handleMyBuildsNotificationsRead(request, env);
    }
    if (url.pathname === '/my-builds/notifications/clear' && request.method === 'POST') {
      return handleMyBuildsNotificationsClear(request, env);
    }

    if (request.method !== 'POST') {
      return json({ success: false, message: 'Method not allowed' }, 405);
    }

    let formData;
    try {
      formData = await request.formData();
    } catch (e) {
      return json({ success: false, message: 'Invalid form submission' }, 400);
    }

    var botcheck = (formData.get('botcheck') || '').toString();
    if (botcheck) {
      return json({ success: false, message: 'Rejected' }, 400);
    }

    var submitIp = getClientIp(request);
    var cooldownKey = 'gallery-submit-ip:' + submitIp;
    // Temporarily disabled for testing - re-enable once My Builds/upload
    // flow testing is done.
    // var onCooldown = await env.VOTES.get(cooldownKey);
    // if (onCooldown) {
    //   return json({ success: false, message: "You've already submitted a build in the last 24 hours. Please try again tomorrow." }, 429);
    // }

    var name = (formData.get('name') || '').toString().trim().slice(0, 100);
    var email = (formData.get('email') || '').toString().trim().toLowerCase().slice(0, 200);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ success: false, message: 'Please enter a valid email' }, 400);
    }
    // A member's saved name wins; otherwise the first and last name from the
    // form become their saved name. Only an email with no name yet can be
    // named here, as this form doesn't need a sign-in.
    var submitProfile = await getProfile(env, email);
    var submitFirst = cleanNamePart(formData.get('firstName'));
    var submitLast = cleanNamePart(formData.get('lastName'));
    if (!submitProfile && submitFirst && submitLast) {
      submitProfile = await saveProfile(env, email, submitFirst, submitLast);
    }
    if (submitProfile) name = profileFullName(submitProfile);
    var caption = (formData.get('caption') || '').toString().trim().slice(0, 150);
    var carName = (formData.get('carName') || '').toString().trim().slice(0, 150);
    var modsRaw = (formData.get('mods') || '').toString().trim().slice(0, 1000);
    var mods = modsRaw
      ? modsRaw.split(/[,\n]/).map(function (m) { return m.trim(); }).filter(Boolean).slice(0, 20)
      : [];
    var color = (formData.get('color') || '').toString().trim().slice(0, 20);
    if (color && CAR_COLORS.indexOf(color) === -1) color = '';
    // A car of another make (My Garage's Add a car, "Another make") is kept in the garage: its photos are not
    // shown in the Gallery, the Reel or Build of the Week until MT3UK approves it. It needs a make and a model.
    // The Ioniq 5 N, Ioniq 6 N and Taycan are other makes too, whichever form sent them.
    var postedModel = (formData.get('model') || '').toString();
    var knownOtherMake = Object.prototype.hasOwnProperty.call(NON_TESLA_MODELS, postedModel) ? NON_TESLA_MODELS[postedModel] : '';
    var otherMake = !!carName && (formData.get('otherMake') === '1' || !!knownOtherMake);
    var otherModel = otherMake ? cleanCarModel({
      make: (formData.get('make') || '').toString() || knownOtherMake,
      model: postedModel,
      vehicleType: (formData.get('vehicleType') || '').toString() || 'car',
      version: (formData.get('version') || '').toString(),
      fuel: (formData.get('fuel') || '').toString(),
      year: (formData.get('year') || '').toString(),
      drive: (formData.get('drive') || '').toString()
    }) : null;
    if (otherMake && (!otherModel.make || !otherModel.model)) {
      return json({ success: false, message: 'Please give the make and the model of your car.' }, 400);
    }
    var files = formData.getAll('photo').filter(function (f) { return f && typeof f !== 'string'; });

    if (!files.length) {
      return json({ success: false, message: 'Photo is required' }, 400);
    }
    if (files.length > MAX_GALLERY_PHOTOS) {
      return json({ success: false, message: 'You can upload up to ' + MAX_GALLERY_PHOTOS + ' photos at once' }, 400);
    }
    for (var fi = 0; fi < files.length; fi++) {
      if (files[fi].size > 10 * 1024 * 1024) {
        return json({ success: false, message: 'Each photo must be under 10MB' }, 400);
      }
      if (!files[fi].type || files[fi].type.indexOf('image/') !== 0) {
        return json({ success: false, message: 'Files must be images' }, 400);
      }
    }

    var ghHeaders = {
      'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'mt3uk-gallery-worker',
      'X-GitHub-Api-Version': '2022-11-28'
    };

    try {
      var slug = slugify(caption);
      var nameSlug = name ? slugify(name) : '';
      var baseSlug = nameSlug ? slug + '--by-' + nameSlug : slug;

      var listed = await env.GALLERY_BUCKET.list({ prefix: 'gallery/' });
      var existingNames = listed.objects.map(function (obj) { return obj.key.slice('gallery/'.length); });

      // One entry per member in the weekly vote: a member who already has
      // one keeps it, and this submission isn't entered.
      var entryManifest = await listGalleryEntriesFromR2(env).catch(function () { return []; });
      var hasVoteEntry = !!memberVoteEntry(entryManifest, voteWeekString(new Date()), await ownerKey(email));

      var photoUrls = [];
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        var extMatch = (file.name || '').match(/\.[a-zA-Z0-9]+$/);
        var ext = extMatch ? extMatch[0].toLowerCase() : '.jpg';

        var filename = baseSlug + ext;
        var suffix = 2;
        while (existingNames.indexOf(filename) !== -1 && suffix < 100) {
          filename = baseSlug + '-' + suffix + ext;
          suffix++;
        }
        existingNames.push(filename);

        var arrayBuffer = await file.arrayBuffer();
        await env.GALLERY_BUCKET.put('gallery/' + filename, arrayBuffer, {
          httpMetadata: { contentType: file.type }
        });

        // The first photo is the primary: it carries the mods list and is
        // the one eligible to appear in the voting gallery. Extra photos
        // in the same submission are marked non-votable so only the
        // primary shot shows up for votes.
        var isPrimary = i === 0;
        var sidecar = { email: email };
        if (name) sidecar.name = name;
        if (isPrimary && mods.length) sidecar.mods = mods;
        // Colour is a whole-car attribute (used for gallery filtering), so
        // every photo in the submission carries it, unlike mods which are
        // only credited against the primary/voting shot.
        if (color) sidecar.color = color;
        if (!isPrimary || hasVoteEntry) sidecar.votable = false;
        if (otherMake) { sidecar.gallery = false; sidecar.reel = false; sidecar.votable = false; sidecar.garageOnly = true; }
        await putSidecar(env, 'gallery/' + filename + '.json', sidecar);

        photoUrls.push(GALLERY_PUBLIC_BASE_URL + '/gallery/' + filename);
      }

      // A car name means this submission came from My Garage's "add a car"
      // flow - create a real car record right away instead of relying on
      // the filename-based heuristic grouping used for legacy/public
      // submissions.
      if (carName) {
        var submittedFilenames = existingNames.slice(existingNames.length - photoUrls.length);
        var newCarId = randomToken();
        await Promise.all(submittedFilenames.map(function (f) { return setSidecarCarId(env, f, newCarId, email); }));
        var newCarRecord = {
          id: newCarId,
          email: email,
          name: carName,
          photos: submittedFilenames,
          mods: mods,
          color: color,
          createdAt: new Date().toISOString()
        };
        if (otherMake) newCarRecord.garageOnly = true;
        await saveCarRecord(env, newCarRecord);
        var submitModel = otherMake ? otherModel : cleanCarModel({
          make: (formData.get('make') || '').toString(),
          model: (formData.get('model') || '').toString(),
          version: (formData.get('version') || '').toString(),
          fuel: (formData.get('fuel') || '').toString(),
          year: (formData.get('year') || '').toString(),
          drive: (formData.get('drive') || '').toString()
        });
        if (Object.keys(submitModel).length) {
          submitModel.updatedAt = new Date().toISOString();
          await saveCarDetails(env, newCarId, submitModel);
        }
      }

      // No PR/review gate now the photos land straight in R2 - open an
      // issue instead so there's still a notification to act on if a
      // submission needs pulling.
      try {
        var issueRes = await fetch(
          'https://api.github.com/repos/' + OWNER + '/' + REPO + '/issues',
          {
            method: 'POST',
            headers: ghHeaders,
            body: JSON.stringify({
              title: (otherMake ? 'Garage only (another make): ' : 'Gallery submission: ') + (caption || carName || 'new build'),
              body: '**Caption:** ' + (caption || '(none)') + '\n**Submitted by:** ' + publicLabel(name, email) +
                (mods.length ? '\n**Mods (on primary photo):** ' + mods.join(', ') : '') +
                '\n\n' + photoUrls.map(function (u, idx) { return '![photo ' + (idx + 1) + '](' + u + ')'; }).join('\n\n') +
                (otherMake ? '\n**Make and model:** ' + otherModel.make + ' ' + otherModel.model + '\n\nThis car is another make, so it is kept in the member\'s garage and is not shown in the gallery, the reel or the vote. They can ask for it to be shown from My Garage. Close this issue once reviewed, ' :
                '\n\nThese photos are already live in the gallery' + (photoUrls.length > 1 ? ' (first one is the primary/voting entry)' : '') + '. Close this issue once reviewed, ') +
                'or say the word to have any of them pulled from R2 and the manifest regenerated.'
            })
          }
        );
        if (!issueRes.ok) console.log('Issue creation failed (non-critical):', issueRes.status);
      } catch (issueErr) {
        console.log('Issue creation failed (non-critical):', issueErr.message);
      }

      // Kick off the manifest/sitemap rebuild now the bucket has new photos.
      try {
        await fetch(
          'https://api.github.com/repos/' + OWNER + '/' + REPO + '/dispatches',
          {
            method: 'POST',
            headers: ghHeaders,
            body: JSON.stringify({ event_type: 'gallery-submission' })
          }
        );
      } catch (dispatchErr) {
        console.log('Manifest rebuild dispatch failed (non-critical):', dispatchErr.message);
      }

      await env.VOTES.put(cooldownKey, '1', { expirationTtl: GALLERY_SUBMIT_COOLDOWN_SECONDS });

      if (email) {
        var submittedFiles = existingNames.slice(existingNames.length - photoUrls.length);
        await addSubscriberFiles(env, email, submittedFiles);

        try {
          var signinToken = randomToken();
          await env.VOTES.put('my-builds-link:' + signinToken, email, { expirationTtl: MY_BUILDS_LINK_TTL_SECONDS });
          var signinLink = MY_BUILDS_SITE_URL + '/my-builds.html?token=' + signinToken;
          await sendMyBuildsLinkEmail(env, email, signinLink);
        } catch (linkErr) {
          console.log('My Builds link email failed:', linkErr.message);
        }
      }

      var submitResult = { success: true, photo_url: photoUrls[0], photo_urls: photoUrls };
      if (newCarId) submitResult.carId = newCarId;
      if (hasVoteEntry && !otherMake) submitResult.voteNote = 'You already have a build in this week’s vote, so this one isn’t entered. You can switch your entry in My Garage.';
      return json(submitResult);
    } catch (err) {
      return json({ success: false, message: err.message }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    mailRedirectTo = env.TEST_EMAIL_TO || null;
    ctx.waitUntil(tallyVotesIfUkMidnight(env));
    ctx.waitUntil(sendSubscribersDigestIfUk8pm(env).catch(function (e) {
      console.log('Subscribers digest failed:', e.message);
    }));
    ctx.waitUntil(moveSidecarEmails(env).catch(function (e) {
      console.log('Moving sidecar emails failed:', e.message);
    }));
  }
};
