// Incognito shop: the item inlay (a quick look at one suit, opened in place) and the item page.
//
// Any link to Item.dc.html?item=<handle> (or the older Shop.dc.html?item=<handle>) opens the inlay
// over the page you're on instead of leaving it. Cmd/Ctrl-click, a middle click or a page without
// this script still go to the suit's own page. The address bar gets ?item=<handle> while it is
// open, so the link can be shared and the back button closes it.
//
//   IncognitoInlay.open(handle)          open the inlay
//   IncognitoInlay.mount(el, handle)     draw the same thing into a page (the item page uses it)
//
// The size picker is the same in both: pick the jacket's chest size, then its length; the
// trousers come paired with it. "Help me find it" suggests a size from height and chest.
// The last size picked is remembered in this browser and offered on the next suit.
(function () {
  if (window.IncognitoInlay) return;
  var here = document.currentScript;
  var BASE = here ? new URL('.', here.src).href : new URL('../shop/', location.href).href;
  var SIZE_KEY = 'incognito.size';
  var LENGTHS = [['S', 'Short', 'Under 5′8″'], ['R', 'Regular', '5′8″ to 6′0″'], ['L', 'Long', '6′1″ and up']];

  // ---------- commerce ----------
  var commerceP = null;
  function commerce() {
    if (window.IncognitoCommerce) return Promise.resolve(window.IncognitoCommerce);
    if (!commerceP) {
      commerceP = new Promise(function (ok, fail) {
        var s = document.createElement('script');
        s.src = BASE + 'commerce.js';
        s.onload = function () { window.IncognitoCommerce ? ok(window.IncognitoCommerce) : fail(new Error('The shop couldn’t load.')); };
        s.onerror = function () { commerceP = null; fail(new Error('The shop couldn’t load. Check your connection and try again.')); };
        document.head.appendChild(s);
      });
    }
    return commerceP;
  }
  function product(handle) {
    return commerce().then(function (C) { return C.getCatalog(); }).then(function (cat) {
      var p = cat.products.filter(function (x) { return x.handle === handle; })[0];
      if (!p) throw new Error('We couldn’t find that piece. It may have sold out.');
      return { p: p, catalog: cat };
    });
  }

  // ---------- helpers ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return '$' + Number(n).toFixed(2).replace(/\.00$/, ''); }
  function img(src) { return new URL(String(src).replace(/^\.?\/?/, ''), BASE).href; }
  function title(p) { return p.title.replace(/ Wedding Suit$/, ''); }
  function kindOf(p) { return p.type === 'suit' ? 'Suit' : 'Dinner jacket'; }
  function savedSize() { try { return JSON.parse(localStorage.getItem(SIZE_KEY)) || null; } catch (e) { return null; } }
  function saveSize(chest, len) { try { localStorage.setItem(SIZE_KEY, JSON.stringify({ chest: chest, len: len })); } catch (e) { /* fine */ } }
  function colorsOf(p) { return ((p.options || []).filter(function (o) { return o.name === 'Color'; })[0] || { values: [] }).values; }
  function firstSentences(t, n) { var m = String(t || '').match(/[^.!?]+[.!?]+/g) || [t]; return m.slice(0, n).join(' ').trim(); }

  // ---------- one item view (inlay or page) ----------
  function View(root, p, mode, onClose) {
    this.root = root; this.p = p; this.mode = mode; this.onClose = onClose;
    var cols = colorsOf(p);
    this.s = { img: 0, color: cols[0] || '', chest: 0, len: '', tab: 'know', note: '', noteOk: true, added: false, h: '', c: '', busy: false };
    var mine = savedSize();
    if (mine && this.variant(mine.chest, mine.len)) { this.s.chest = mine.chest; this.s.len = mine.len; this.s.fromLast = true; }
    var self = this;
    root.addEventListener('click', function (e) { self.click(e); });
    root.addEventListener('change', function (e) { self.input(e); });
    root.addEventListener('input', function (e) { self.input(e); });
    this.draw();
  }
  View.prototype.vs = function () { var c = this.s.color || ''; return this.p.variants.filter(function (v) { return (v.color || '') === c; }); };
  View.prototype.variant = function (chest, len) { return this.vs().filter(function (v) { return v.chest === chest && v.length === len; })[0] || null; };
  View.prototype.set = function (o) { for (var k in o) this.s[k] = o[k]; this.draw(); };
  View.prototype.pickChest = function (chest) {
    var s = this.s, self = this;
    var ok = function (l) { var v = self.variant(chest, l); return v && v.available; };
    var len = ok(s.len) ? s.len : ok('R') ? 'R' : (LENGTHS.map(function (x) { return x[0]; }).filter(ok)[0] || '');
    this.set({ chest: chest, len: len, note: '', added: false, fromLast: false });
  };
  View.prototype.suggest = function () {
    var h = Number(this.s.h), c = Number(this.s.c);
    if (!h || !c || c < 30 || c > 66) return null;
    var chest = Math.ceil(c / 2) * 2; // a 41″ chest wears a 42 jacket
    chest = Math.max(36, Math.min(60, chest));
    var len = h < 68 ? 'S' : h <= 72 ? 'R' : 'L';
    return { chest: chest, len: len };
  };
  View.prototype.click = function (e) {
    var b = e.target.closest('[data-do]'); if (!b || !this.root.contains(b)) return;
    var d = b.getAttribute('data-do'), v = b.getAttribute('data-v');
    if (d === 'close') { e.preventDefault(); this.onClose && this.onClose(); return; }
    if (d === 'img') return this.set({ img: Number(v) });
    if (d === 'color') return this.set({ color: v, chest: 0, len: '', added: false, note: '' });
    if (d === 'tab') return this.set({ tab: v });
    if (d === 'chest') return this.pickChest(Number(v));
    if (d === 'len') return this.set({ len: v, note: '', added: false, fromLast: false });
    if (d === 'use') { var g = this.suggest(); if (g) { var vv = this.variant(g.chest, g.len); this.set({ tab: 'know', chest: g.chest, len: vv && vv.available ? g.len : '', note: vv && vv.available ? '' : 'That length is sold out in ' + g.chest + '. Pick another length, or call us.', noteOk: !!(vv && vv.available) }); } return; }
    if (d === 'add') return this.add();
    if (d === 'more') { this.set({ added: false }); return; }
  };
  View.prototype.input = function (e) {
    var k = e.target.getAttribute('data-in'); if (!k) return;
    this.s[k] = e.target.value;
    if (e.type === 'change' || k === 'c') this.drawGuess();
  };
  View.prototype.add = function () {
    var s = this.s, self = this, v = this.variant(s.chest, s.len);
    if (!v) { this.set({ note: s.chest ? 'Pick a jacket length.' : 'Pick a jacket size first.', noteOk: false }); return; }
    if (!v.available) { this.set({ note: 'That size is sold out.', noteOk: false }); return; }
    this.set({ busy: true });
    commerce().then(function (C) { return C.addToCart(v.id, 1); }).then(function () {
      saveSize(s.chest, s.len);
      self.set({ busy: false, added: true, note: '' });
    }).catch(function (err) { self.set({ busy: false, note: err.message, noteOk: false }); });
  };

  View.prototype.sizeHtml = function () {
    var s = this.s, self = this, vs = this.vs();
    var chests = []; vs.forEach(function (v) { if (chests.indexOf(v.chest) < 0) chests.push(v.chest); }); chests.sort(function (a, b) { return a - b; });
    var anyAt = function (c) { return vs.some(function (v) { return v.chest === c && v.available; }); };
    var cur = s.chest && s.len ? this.variant(s.chest, s.len) : null;
    var h = '';
    h += '<div class="iq-size" role="group" aria-labelledby="iq-size-h">';
    h += '<div class="iq-size-top"><span id="iq-size-h" class="iq-label">Your size</span>';
    h += '<span class="iq-tabs" role="tablist"><button type="button" role="tab" data-do="tab" data-v="know" aria-selected="' + (s.tab === 'know') + '">I know my size</button><button type="button" role="tab" data-do="tab" data-v="find" aria-selected="' + (s.tab === 'find') + '">Help me find it</button></span></div>';
    if (s.tab === 'find') {
      var hs = ''; for (var i = 62; i <= 80; i++) hs += '<option value="' + i + '"' + (String(i) === String(s.h) ? ' selected' : '') + '>' + Math.floor(i / 12) + '′' + (i % 12) + '″</option>';
      h += '<div class="iq-find">';
      h += '<label class="iq-field"><span>Your height</span><select data-in="h"><option value="">Choose</option>' + hs + '</select></label>';
      h += '<label class="iq-field"><span>Chest, in inches</span><input data-in="c" inputmode="decimal" placeholder="e.g. 41" value="' + esc(s.c) + '"></label>';
      h += '<p class="iq-help">Measure around the fullest part of your chest, under your arms, with the tape level and snug over a shirt.</p>';
      h += '<div class="iq-guess" data-guess>' + this.guessHtml() + '</div>';
      h += '<p class="iq-help">Rather be sure? <a href="WedMeasure.dc.html">Measure at home with our guide</a> or <a href="Visit.dc.html?type=fitting">come in and we’ll measure you</a>.</p>';
      h += '</div></div>';
      return h;
    }
    h += '<div class="iq-step"><span class="iq-step-n">1</span><span class="iq-step-t">Jacket size <i>your chest, in inches</i></span></div>';
    h += '<div class="iq-chests">' + chests.map(function (c) {
      var on = s.chest === c, out = !anyAt(c);
      return '<button type="button" class="iq-chip' + (on ? ' is-on' : '') + (out ? ' is-out' : '') + '" data-do="chest" data-v="' + c + '"' + (out ? ' disabled' : '') + ' aria-pressed="' + on + '" aria-label="' + c + ' jacket' + (out ? ', sold out' : '') + '">' + c + '</button>';
    }).join('') + '</div>';
    h += '<div class="iq-step' + (s.chest ? '' : ' is-wait') + '"><span class="iq-step-n">2</span><span class="iq-step-t">Length <i>by your height</i></span></div>';
    h += '<div class="iq-lens">' + LENGTHS.map(function (l) {
      var v = s.chest ? self.variant(s.chest, l[0]) : null, ok = !!(v && v.available), on = s.len === l[0] && !!s.chest;
      var why = !s.chest ? '' : !v ? 'Not made in ' + s.chest : !v.available ? 'Sold out' : (v.stock && v.stock <= 2 ? 'Only ' + v.stock + ' left' : '');
      return '<button type="button" class="iq-len' + (on ? ' is-on' : '') + '" data-do="len" data-v="' + l[0] + '"' + (ok ? '' : ' disabled') + ' aria-pressed="' + on + '"><b>' + l[1] + '</b><span>' + l[2] + '</span>' + (why ? '<em>' + why + '</em>' : '') + '</button>';
    }).join('') + '</div>';
    if (cur) {
      h += '<div class="iq-pair"><div><span class="iq-label">You’re getting</span><b>' + cur.chest + cur.length + ' jacket</b>';
      h += '<span>with ' + cur.waist + '″ waist trousers. Our tailor takes in or lets out the waist and hems the trousers at your fitting.</span></div>';
      if (s.fromLast) h += '<span class="iq-tag">Your size from last time</span>';
      h += '</div>';
    }
    h += '<p class="iq-help iq-help-row"><button type="button" class="iq-textbtn" data-do="tab" data-v="find">Not sure? Find your size</button><a href="Visit.dc.html?type=fitting">Book a measuring visit</a></p>';
    h += '</div>';
    return h;
  };
  View.prototype.guessHtml = function () {
    var g = this.suggest();
    if (!g) return '<span class="iq-help">Add your height and chest and we’ll suggest a size.</span>';
    var v = this.variant(g.chest, g.len);
    return '<span class="iq-label">We’d start you in</span><b>' + g.chest + g.len + '</b><span>' + (v ? (v.available ? 'jacket, with ' + v.waist + '″ waist trousers' : 'which is sold out right now') : 'which this suit doesn’t come in') + '</span>' +
      '<button type="button" class="iq-btn iq-btn-line" data-do="use">Use ' + g.chest + g.len + '</button>';
  };
  View.prototype.drawGuess = function () { var el = this.root.querySelector('[data-guess]'); if (el) el.innerHTML = this.guessHtml(); };

  View.prototype.draw = function () {
    var p = this.p, s = this.s, page = this.mode === 'page';
    var cols = colorsOf(p);
    var imgs = p.images || [];
    var im = imgs[Math.min(s.img, imgs.length - 1)] || {};
    var v = s.chest && s.len ? this.variant(s.chest, s.len) : null;
    var ready = !!(v && v.available) && !s.busy;
    var href = 'Item.dc.html?item=' + encodeURIComponent(p.handle);
    var h = '';
    h += '<div class="iq-media"><div class="iq-stage' + (im.kind === 'swatch' ? ' is-swatch' : '') + '"><img src="' + esc(img(im.src || '')) + '" alt="' + esc(im.kind === 'swatch' ? p.alt.swatch : p.alt.photo) + '">' + (p.available ? '' : '<span class="iq-sold">Sold out</span>') + '</div>';
    if (imgs.length > 1) h += '<div class="iq-thumbs">' + imgs.map(function (x, i) { return '<button type="button" class="iq-thumb' + (i === s.img ? ' is-on' : '') + '" data-do="img" data-v="' + i + '" aria-label="' + (x.kind === 'swatch' ? 'Show the fabric' : 'Show the suit') + '" aria-pressed="' + (i === s.img) + '"><img src="' + esc(img(x.src)) + '" alt=""></button>'; }).join('') + '</div>';
    h += '</div>';
    h += '<div class="iq-info">';
    h += '<span class="iq-kicker">' + esc((p.line ? p.line + ' line · ' : '') + kindOf(p) + (p.fabric ? ' · ' + p.fabric : '')) + '</span>';
    h += (page ? '<h1' : '<h2') + ' class="iq-h" id="iq-h">' + esc(title(p)) + (page ? '</h1>' : '</h2>');
    h += '<span class="iq-price">' + money(p.price) + ' <i>' + (p.type === 'suit' ? 'jacket and trousers' : 'jacket') + '</i></span>';
    h += '<p class="iq-desc">' + esc(page ? p.description : firstSentences(p.description, 2)) + '</p>';
    if (cols.length > 1) h += '<div class="iq-colors"><span class="iq-label">Colour · ' + esc(s.color) + '</span><span>' + cols.map(function (c) { return '<button type="button" class="iq-chip iq-chip-wide' + (s.color === c ? ' is-on' : '') + '" data-do="color" data-v="' + esc(c) + '" aria-pressed="' + (s.color === c) + '">' + esc(c) + '</button>'; }).join('') + '</span></div>';
    if (!p.available) h += '<p class="iq-note is-bad">This one is sold out online. Call the shop and we’ll check the racks in Penfield.</p>';
    else h += this.sizeHtml();
    if (s.added) {
      h += '<div class="iq-added" role="status"><b>Added to your cart</b><span>' + esc(title(p)) + ', ' + v.chest + v.length + ' jacket with ' + v.waist + '″ trousers.</span>';
      h += '<span class="iq-row"><a class="iq-btn" href="Shop.dc.html?cart=1">Go to the cart</a>' + (page ? '' : '<button type="button" class="iq-btn iq-btn-line" data-do="close">Keep looking</button>') + '</span></div>';
    } else if (p.available) {
      h += '<button type="button" class="iq-btn iq-add" data-do="add"' + (ready ? '' : ' aria-disabled="true"') + '>' + (s.busy ? 'One moment…' : v ? (v.available ? 'Add to cart · ' + v.chest + v.length + ' · ' + money(v.price) : 'Sold out in ' + v.chest + v.length) : s.chest ? 'Pick a length' : 'Pick your size') + '</button>';
    }
    if (s.note) h += '<p class="iq-note' + (s.noteOk ? '' : ' is-bad') + '" role="alert">' + esc(s.note) + '</p>';
    h += '<ul class="iq-facts"><li>Order online, then fit it here in Penfield or with any tailor near you.</li><li>Questions about a size? <a href="tel:+15855867846">(585) 586-7846</a></li></ul>';
    if (!page) h += '<a class="iq-full" href="' + href + '" data-iq-skip>See the full page <span aria-hidden="true">→</span></a>';
    h += '</div>';
    if (!page) h = '<button type="button" class="iq-x" data-do="close" aria-label="Close">×</button>' + h;
    // Keep focus where it was across the redraw.
    var a = document.activeElement, key = a && this.root.contains(a) ? (a.getAttribute('data-do') || a.getAttribute('data-in')) + '|' + (a.getAttribute('data-v') || '') : null;
    this.body = this.body || this.root;
    this.body.innerHTML = h;
    if (key) {
      var parts = key.split('|'), sel = '[data-do="' + parts[0] + '"]' + (parts[1] ? '[data-v="' + parts[1] + '"]' : '');
      var back = this.root.querySelector(sel) || this.root.querySelector('[data-in="' + parts[0] + '"]');
      if (back) back.focus();
    }
  };

  // ---------- the inlay ----------
  var layer = null, lastFocus = null, pushed = false, openHandle = '';
  function ensureLayer() {
    if (layer) return layer;
    layer = document.createElement('div');
    layer.className = 'iq-layer';
    layer.innerHTML = '<div class="iq-back" data-close></div><div class="iq iq-inlay" role="dialog" aria-modal="true" aria-labelledby="iq-h" tabindex="-1"></div>';
    document.body.appendChild(layer);
    layer.querySelector('.iq-back').addEventListener('click', function () { close(); });
    layer.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      var f = layer.querySelectorAll('button:not([disabled]),a[href],select,input');
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    return layer;
  }
  function setUrl(handle) {
    var u = new URL(location.href);
    if (handle) u.searchParams.set('item', handle); else u.searchParams.delete('item');
    return u.pathname + u.search + u.hash;
  }
  function open(handle, opts) {
    opts = opts || {};
    ensureLayer();
    var box = layer.querySelector('.iq');
    if (!openHandle) lastFocus = document.activeElement;
    openHandle = handle;
    box.innerHTML = '<p class="iq-loading">One moment…</p>';
    layer.classList.add('is-open');
    document.documentElement.classList.add('iq-lock');
    if (!opts.fromHistory) {
      try {
        if (new URL(location.href).searchParams.get('item') === handle) { /* already there */ }
        else { history.pushState({ iqItem: handle }, '', setUrl(handle)); pushed = true; }
      } catch (e) { /* file:// and sandboxes */ }
    }
    product(handle).then(function (r) {
      if (openHandle !== handle) return;
      box.innerHTML = '';
      new View(box, r.p, 'inlay', function () { close(); });
      box.focus();
    }).catch(function (e) {
      box.innerHTML = '<button type="button" class="iq-x" aria-label="Close">×</button><div class="iq-info"><p class="iq-note is-bad">' + esc(e.message) + '</p><a class="iq-full" href="Shop.dc.html">See the whole shop</a></div>';
      box.querySelector('.iq-x').onclick = function () { close(); };
    });
  }
  function close(opts) {
    opts = opts || {};
    if (!layer || !openHandle) return;
    openHandle = '';
    layer.classList.remove('is-open');
    document.documentElement.classList.remove('iq-lock');
    if (!opts.fromHistory) {
      if (pushed && history.state && history.state.iqItem) { pushed = false; history.back(); }
      else { try { history.replaceState(history.state, '', setUrl('')); } catch (e) { /* fine */ } }
    }
    if (lastFocus && lastFocus.focus) lastFocus.focus();
    if (window.IncognitoInlay.onClose) window.IncognitoInlay.onClose();
  }
  window.addEventListener('popstate', function () {
    var h = new URL(location.href).searchParams.get('item');
    if (h && !isItemPage()) open(h, { fromHistory: true });
    else if (openHandle) { pushed = false; close({ fromHistory: true }); }
  });

  function isItemPage() { return /Item\.dc\.html$/.test(location.pathname); }
  function handleFrom(a) {
    if (a.hasAttribute('data-iq-skip') || a.target === '_blank' || a.hasAttribute('download')) return '';
    var u; try { u = new URL(a.getAttribute('href'), location.href); } catch (e) { return ''; }
    if (u.origin !== location.origin) return '';
    if (!/\/(Item|Shop)\.dc\.html$/.test(u.pathname)) return '';
    return u.searchParams.get('item') || '';
  }
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a || (layer && layer.contains(a) && !a.closest('.iq-related'))) return;
    var h = handleFrom(a);
    if (!h) return;
    e.preventDefault();
    open(h);
  });
  // A shared link (?item=…) opens the inlay over the page it was shared from.
  function boot() {
    var h = new URL(location.href).searchParams.get('item');
    if (h && !isItemPage() && !window.IncognitoInlayNoBoot) open(h, { fromHistory: true });
  }

  // ---------- the item page ----------
  function mount(el, handle) {
    el.innerHTML = '<p class="iq-loading">One moment…</p>';
    return product(handle).then(function (r) {
      el.innerHTML = '';
      el.classList.add('iq', 'iq-page');
      new View(el, r.p, 'page');
      document.title = title(r.p) + ' · Incognito Menswear';
      return r;
    }).catch(function (e) {
      el.innerHTML = '<div class="iq-info"><p class="iq-note is-bad">' + esc(e.message) + '</p><a class="iq-btn" href="Shop.dc.html">See the whole shop</a></div>';
      throw e;
    });
  }
  // Cards for other pieces (the item page's "More like this"): a link that opens the inlay.
  function related(p, catalog, n) {
    var all = catalog.products.filter(function (x) { return !x.hidden && x.handle !== p.handle && x.available; });
    var score = function (x) { return (x.colorFamily === p.colorFamily ? 2 : 0) + (x.line === p.line ? 1 : 0) + (x.type === p.type ? 1 : 0); };
    return all.sort(function (a, b) { return score(b) - score(a); }).slice(0, n || 4).map(function (x) {
      var ph = (x.images.filter(function (i) { return i.kind === 'photo'; })[0] || x.images[0]);
      return { handle: x.handle, href: 'Item.dc.html?item=' + encodeURIComponent(x.handle), name: title(x), line: (x.line ? x.line + ' line' : kindOf(x)), price: money(x.price), img: img(ph.src), alt: x.alt.photo };
    });
  }

  // ---------- styles ----------
  var css = [
    '.iq-lock,.iq-lock body{overflow:hidden}',
    '.iq-layer{position:fixed;inset:0;z-index:200;display:none;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}',
    '.iq-layer.is-open{display:flex}',
    '.iq-back{position:absolute;inset:0;background:rgba(10,10,11,.55);backdrop-filter:blur(2px);animation:iq-fade .18s ease-out}',
    '.iq{--iq-ink:#0A0A0B;--iq-cream:#F4F1EA;--iq-panel:#FBF9F4;--iq-line:#D8D2C6;--iq-muted:#5E5A52;--iq-gold:#7A6128;--iq-red:#A8322A;color:var(--iq-ink);font-family:Jost,sans-serif;box-sizing:border-box}',
    '.iq *{box-sizing:border-box}',
    '.iq-inlay{position:relative;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.05fr);width:min(1080px,100%);max-height:calc(100vh - 48px);overflow:auto;background:var(--iq-cream);border:1px solid var(--iq-ink);box-shadow:0 30px 80px rgba(0,0,0,.35);animation:iq-rise .22s ease-out;outline:none}',
    '@keyframes iq-fade{from{opacity:0}}@keyframes iq-rise{from{opacity:0;transform:translateY(14px)}}',
    '@media (prefers-reduced-motion:reduce){.iq-back,.iq-inlay{animation:none}}',
    '.iq-x{position:absolute;top:10px;right:10px;z-index:2;width:44px;height:44px;border:1px solid var(--iq-ink);background:var(--iq-cream);color:var(--iq-ink);font:300 28px/1 Jost,sans-serif;cursor:pointer}',
    '.iq-x:hover{background:var(--iq-ink);color:var(--iq-cream)}',
    '.iq-loading{grid-column:1/-1;margin:0;padding:80px 32px;text-align:center;color:var(--iq-muted)}',
    '.iq-media{display:flex;flex-direction:column;gap:10px;padding:24px;background:var(--iq-panel);border-right:1px solid var(--iq-line)}',
    '.iq-page .iq-media{border:1px solid var(--iq-line);position:sticky;top:calc(var(--menu-h,108px) + 16px);align-self:start}',
    '.iq-stage{position:relative;aspect-ratio:4/5;background:#fff;display:flex;align-items:center;justify-content:center;overflow:hidden}',
    '.iq-stage img{width:100%;height:100%;object-fit:contain}.iq-stage.is-swatch img{object-fit:cover}',
    '.iq-sold{position:absolute;left:12px;top:12px;padding:6px 10px;background:var(--iq-ink);color:var(--iq-cream);font:600 11px Jost,sans-serif;letter-spacing:.16em;text-transform:uppercase}',
    '.iq-thumbs{display:flex;gap:8px}',
    '.iq-thumb{width:64px;height:76px;padding:0;border:1px solid var(--iq-line);background:#fff;cursor:pointer}.iq-thumb img{width:100%;height:100%;object-fit:cover}.iq-thumb.is-on{border:2px solid var(--iq-ink)}',
    '.iq-info{display:flex;flex-direction:column;gap:16px;padding:32px 32px 28px;min-width:0}',
    '.iq-inlay .iq-info{padding-right:68px}',
    '.iq-kicker,.iq-label{font:600 11px Jost,sans-serif;letter-spacing:.2em;text-transform:uppercase;color:var(--iq-gold)}',
    '.iq-h{margin:-4px 0 0;font-family:Cesso,cesso,Plaster,Jost,sans-serif;font-weight:400;font-size:clamp(30px,3.4vw,44px);line-height:1.02}',
    '.iq-page .iq-h{font-size:clamp(38px,5vw,64px)}',
    '.iq-price{font-size:22px;font-weight:500}.iq-price i{font-style:normal;font-size:14px;color:var(--iq-muted);font-weight:400}',
    '.iq-desc{margin:0;font-size:15.5px;line-height:1.6;color:#2E2B26;max-width:60ch}',
    '.iq-colors{display:flex;flex-direction:column;gap:8px}.iq-colors>span:last-child{display:flex;flex-wrap:wrap;gap:8px}',
    '.iq-size{display:flex;flex-direction:column;gap:12px;padding:18px;border:1px solid var(--iq-line);background:var(--iq-panel)}',
    '.iq-size-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}',
    '.iq-tabs{display:inline-flex;border:1px solid var(--iq-ink)}',
    '.iq-tabs button{min-height:34px;padding:0 12px;border:0;background:transparent;color:var(--iq-ink);font:600 12px Jost,sans-serif;cursor:pointer}',
    '.iq-tabs button[aria-selected=true]{background:var(--iq-ink);color:var(--iq-cream)}',
    '.iq-step{display:flex;align-items:baseline;gap:10px;margin-top:2px}.iq-step.is-wait{opacity:.55}',
    '.iq-step-n{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:var(--iq-ink);color:var(--iq-cream);font:600 12px Jost,sans-serif;flex:0 0 auto}',
    '.iq-step-t{font-weight:600;font-size:15px}.iq-step-t i{font-style:normal;font-weight:400;font-size:13px;color:var(--iq-muted);margin-left:6px}',
    '.iq-chests{display:grid;grid-template-columns:repeat(auto-fill,minmax(48px,1fr));gap:6px}',
    '.iq-chip{min-height:44px;padding:0 10px;border:1px solid #B9B2A4;background:#fff;color:var(--iq-ink);font:500 15px Jost,sans-serif;cursor:pointer;transition:border-color .15s,background .15s}',
    '.iq-chip:hover:not([disabled]){border-color:var(--iq-ink)}',
    '.iq-chip.is-on{background:var(--iq-ink);border-color:var(--iq-ink);color:var(--iq-cream)}',
    '.iq-chip.is-out,.iq-chip[disabled]{color:#A8A195;background:transparent;text-decoration:line-through;cursor:not-allowed}',
    '.iq-chip-wide{min-height:40px;padding:0 16px}',
    '.iq-lens{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}',
    '.iq-len{display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-height:64px;padding:10px 12px;border:1px solid #B9B2A4;background:#fff;color:var(--iq-ink);text-align:left;font-family:Jost,sans-serif;cursor:pointer}',
    '.iq-len b{font-size:15px;font-weight:600}.iq-len span{font-size:12.5px;color:var(--iq-muted)}.iq-len em{font-style:normal;font-size:11.5px;font-weight:600;color:var(--iq-red)}',
    '.iq-len:hover:not([disabled]){border-color:var(--iq-ink)}',
    '.iq-len.is-on{background:var(--iq-ink);border-color:var(--iq-ink);color:var(--iq-cream)}.iq-len.is-on span{color:#D8D2C6}.iq-len.is-on em{color:#E9C77A}',
    '.iq-len[disabled]{background:transparent;color:#A8A195;cursor:not-allowed}.iq-len[disabled] span{color:#A8A195}',
    '.iq-pair{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:10px;padding:14px;border-left:3px solid #C9A24B;background:#fff}',
    '.iq-pair>div{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1 1 220px}.iq-pair b{font-size:18px;font-weight:600}.iq-pair span{font-size:13.5px;line-height:1.5;color:var(--iq-muted)}',
    '.iq-tag{flex:0 0 auto;padding:4px 8px;background:#F3ECDB;color:var(--iq-gold);font:600 11px Jost,sans-serif;letter-spacing:.08em}',
    '.iq-help{margin:0;font-size:13px;line-height:1.5;color:var(--iq-muted)}.iq-help a,.iq-textbtn{color:var(--iq-ink);text-decoration:underline;text-underline-offset:3px}',
    '.iq-help-row{display:flex;flex-wrap:wrap;gap:8px 18px}',
    '.iq-textbtn{padding:0;border:0;background:none;font:inherit;cursor:pointer}',
    '.iq-find{display:grid;grid-template-columns:1fr 1fr;gap:12px}.iq-find .iq-help,.iq-find .iq-guess{grid-column:1/-1}',
    '.iq-field{display:flex;flex-direction:column;gap:6px;font-size:13px;font-weight:600}',
    '.iq-field select,.iq-field input{height:46px;padding:0 12px;border:1px solid #B9B2A4;background:#fff;color:var(--iq-ink);font:400 16px Jost,sans-serif;width:100%}',
    '.iq-field select:focus,.iq-field input:focus{outline:2px solid var(--iq-ink);outline-offset:1px}',
    '.iq-guess{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:14px;background:#fff;border-left:3px solid #C9A24B;min-height:56px}.iq-guess b{font-family:Cesso,cesso,Plaster,Jost,sans-serif;font-weight:400;font-size:28px;line-height:1}.iq-guess>span:not(.iq-label){font-size:13.5px;color:var(--iq-muted);flex:1 1 140px}',
    '.iq-btn{display:inline-flex;align-items:center;justify-content:center;min-height:52px;padding:0 22px;border:1px solid var(--iq-ink);background:var(--iq-ink);color:var(--iq-cream);font:600 13px Jost,sans-serif;letter-spacing:.16em;text-transform:uppercase;text-decoration:none;cursor:pointer}',
    '.iq-btn:hover{background:#C9A24B;color:var(--iq-ink)}',
    '.iq-btn-line{background:transparent;color:var(--iq-ink)}.iq-btn-line:hover{background:var(--iq-ink);color:var(--iq-cream)}',
    '.iq-guess .iq-btn{min-height:40px;padding:0 14px;font-size:11.5px}',
    '.iq-add{width:100%}.iq-add[aria-disabled=true]{background:#A8A195;border-color:#A8A195;cursor:not-allowed}.iq-add[aria-disabled=true]:hover{color:var(--iq-cream)}',
    '.iq-added{display:flex;flex-direction:column;gap:8px;padding:16px;border:1px solid var(--iq-ink);background:#fff}.iq-added b{font-size:17px}.iq-added>span{font-size:14px;color:var(--iq-muted)}',
    '.iq-row{display:flex;flex-wrap:wrap;gap:10px;margin-top:4px}.iq-row .iq-btn{flex:1 1 160px}',
    '.iq-note{margin:0;font-size:14px;color:var(--iq-gold)}.iq-note.is-bad{color:var(--iq-red)}',
    '.iq-facts{margin:0;padding:14px 0 0;border-top:1px solid var(--iq-line);list-style:none;display:flex;flex-direction:column;gap:6px;font-size:13.5px;color:var(--iq-muted)}.iq-facts a{color:var(--iq-ink)}',
    '.iq-full{align-self:flex-start;color:var(--iq-ink);font-weight:600;font-size:14px;text-decoration:none;border-bottom:1px solid #C9A24B;padding-bottom:2px}.iq-full:hover{border-color:var(--iq-ink)}',
    '.iq-page{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:40px;align-items:start}',
    '.iq-page .iq-info{padding:0}',
    '.iq :focus-visible{outline:2px solid #C9A24B;outline-offset:2px}',
    '@media (max-width:820px){.iq-layer{padding:0;align-items:flex-end}.iq-inlay{grid-template-columns:1fr;max-height:94vh;border-width:1px 0 0}.iq-media{border-right:0;border-bottom:1px solid var(--iq-line);padding:16px 16px 12px}.iq-stage{aspect-ratio:1/1;max-height:34vh}.iq-info{padding:20px 16px 28px}.iq-inlay .iq-info{padding-right:16px}.iq-inlay .iq-h{padding-right:44px}.iq-page{grid-template-columns:1fr;gap:20px}.iq-page .iq-media{position:static}.iq-find{grid-template-columns:1fr}}',
    '@media (max-width:420px){.iq-lens{grid-template-columns:1fr}.iq-len{min-height:52px;flex-direction:row;flex-wrap:wrap;align-items:baseline;gap:4px 10px}}'
  ].join('\n');
  var st = document.createElement('style'); st.textContent = css; (document.head || document.documentElement).appendChild(st);

  window.IncognitoInlay = { open: open, close: close, mount: mount, related: related, product: product };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
