// Incognito accounts: what the Order status page calls to sign someone in and load their orders.
//
// Signing in is between this page and Supabase Auth: a 6-digit code by email or text, or Google
// or Apple. Supabase hands back an access token; the page keeps it in this browser and sends it
// to the shop's server (server/account-api.mjs), which checks it with Supabase on every call.
// No password is ever asked for, and no secret key is in this file: the server tells the page
// where Supabase is and which ways to sign in are switched on (/api/account/config).
//
// window.IncognitoAccount.config() answers { live, methods, dev }:
//   live  true once the shop's Supabase project is connected
//   dev   true only on localhost with no project connected: a stand-in sign-in for trying the page,
//         where any six digits work and nothing is sent
(function () {
  var STORE = 'incognito.account';
  var CONFIG = { apiBase: '' };   // e.g. 'https://incognito-wedding.vercel.app/api/account'
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && location.port;
  var api = CONFIG.apiBase || (local || /\.vercel\.app$/.test(location.hostname) ? location.origin + '/api/account' : '');
  var OFF = { ok: false, live: false, methods: [], dev: false };
  var cfg = null;

  function config() {
    if (!cfg) cfg = api ? fetch(api + '/config').then(function (r) { return r.json(); }).catch(function () { return OFF; }) : Promise.resolve(OFF);
    return cfg;
  }
  function load() { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { return null; } }
  function save(s) { try { if (s) localStorage.setItem(STORE, JSON.stringify(s)); else localStorage.removeItem(STORE); } catch (e) { /* private mode: signed in for this page only */ } mem = s; return s; }
  var mem = load();
  function keep(d) {   // a Supabase session, trimmed to what's needed
    return save({ access_token: d.access_token, refresh_token: d.refresh_token || null, expires_at: Math.floor(Date.now() / 1000) + (Number(d.expires_in) || 3600) });
  }
  // Calls Supabase Auth. Errors come back as Error with a sentence for the customer.
  function auth(c, path, body, token) {
    var headers = { apikey: c.key, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    return fetch(c.url + '/auth/v1' + path, { method: 'POST', headers: headers, body: JSON.stringify(body || {}) }).then(function (r) {
      return r.text().then(function (t) {
        var d = {}; try { d = t ? JSON.parse(t) : {}; } catch (e) { /* not JSON */ }
        if (!r.ok) {
          var code = d.error_code || d.code || '';
          var e = new Error(
            r.status === 429 || /rate/.test(code) ? 'That’s a few tries in a row. Wait a minute, then try again.'
            : /otp_expired|invalid/.test(code) || r.status === 403 ? 'That code didn’t match, or it has expired. Check it, or send a new one.'
            : /provider|disabled/.test(code) ? 'That way of signing in isn’t switched on yet. Try your email instead.'
            : 'We couldn’t sign you in just now. Please try again, or call (585) 586-7846.');
          e.status = r.status; e.code = code; throw e;
        }
        return d;
      });
    });
  }
  // '(585) 555-0142' -> '+15855550142'. US numbers; anything else must be typed with its + code.
  function phoneOf(s) {
    var t = String(s || '').trim(), d = t.replace(/\D/g, '');
    if (t.charAt(0) === '+') return d.length >= 8 ? '+' + d : null;
    if (d.length === 10) return '+1' + d;
    if (d.length === 11 && d.charAt(0) === '1') return '+' + d;
    return null;
  }
  // What was typed: { email } or { phone }, or null if it's neither.
  function contactOf(s) {
    var t = String(s || '').trim();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(t)) return { email: t.toLowerCase() };
    var p = phoneOf(t);
    return p ? { phone: p } : null;
  }
  // A fresh access token, renewed first if it's about to run out. null when signed out.
  function token() {
    var s = mem;
    if (!s) return Promise.resolve(null);
    if (s.dev || !s.expires_at || s.expires_at - 60 > Date.now() / 1000) return Promise.resolve(s.access_token);
    if (!s.refresh_token) { save(null); return Promise.resolve(null); }
    return config().then(function (c) {
      return auth(c, '/token?grant_type=refresh_token', { refresh_token: s.refresh_token }).then(function (d) { return keep(d).access_token; });
    }).catch(function () { save(null); return null; });
  }
  function call(method, path, body) {
    return token().then(function (t) {
      if (!t) { var e = new Error('Please sign in to see your orders.'); e.code = 'signed_out'; throw e; }
      return fetch(api + path, { method: method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: body ? JSON.stringify(body) : undefined });
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false }; }).then(function (d) {
        if (r.status === 401) save(null);
        if (!r.ok || d.ok === false) { var e = new Error(d.message || 'We couldn’t load your account. Please try again, or call (585) 586-7846.'); e.code = d.code || (r.status === 401 ? 'signed_out' : ''); throw e; }
        return d;
      });
    });
  }

  window.IncognitoAccount = {
    config: config,
    contactOf: contactOf,
    signedIn: function () { return !!mem; },

    // Sends a 6-digit code to the email or mobile number. who: { email } or { phone }.
    sendCode: function (who) {
      return config().then(function (c) {
        if (c.dev) return { ok: true, dev: true };
        if (!c.live) throw new Error('Sign-in isn’t switched on yet. Call the shop at (585) 586-7846 and we’ll look your order up.');
        return auth(c, '/otp', who.email ? { email: who.email, create_user: true } : { phone: who.phone, create_user: true }).then(function () { return { ok: true }; });
      });
    },
    // Checks the code and signs in.
    verifyCode: function (who, code) {
      code = String(code || '').replace(/\D/g, '');
      return config().then(function (c) {
        if (code.length !== 6) throw new Error('The code is six digits.');
        if (c.dev) {
          if (!who.email) throw new Error('The preview sign-in works with an email address.');
          return save({ access_token: 'dev:' + who.email, dev: true });
        }
        return auth(c, '/verify', who.email ? { type: 'email', email: who.email, token: code } : { type: 'sms', phone: who.phone, token: code }).then(keep);
      });
    },
    // Leaves for Google or Apple; they send the person back to this page signed in.
    oauth: function (provider) {
      return config().then(function (c) {
        if (!c.live) throw new Error('Sign-in isn’t switched on yet.');
        var back = location.origin + location.pathname;
        location.href = c.url + '/auth/v1/authorize?provider=' + encodeURIComponent(provider) + '&redirect_to=' + encodeURIComponent(back);
      });
    },
    // On arriving back from Google or Apple (or an emailed link): picks the session up from the
    // address and tidies the address bar. Resolves true if that signed the person in.
    finishRedirect: function () {
      var h = location.hash.charAt(0) === '#' ? location.hash.slice(1) : '';
      if (!/(^|&)(access_token|error)=/.test(h)) return Promise.resolve(false);
      var p = new URLSearchParams(h);
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
      if (p.get('access_token')) { keep({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: p.get('expires_in') }); return Promise.resolve(true); }
      return Promise.reject(new Error('That sign-in didn’t go through. Please try again, or use a code by email.'));
    },
    me: function () { return call('GET', '/me'); },
    saveAddress: function (a) { return call('POST', '/address', a); },
    pay: function () { return call('POST', '/pay', {}); },
    signOut: function () {
      var s = mem; save(null);
      if (!s || s.dev) return Promise.resolve();
      return config().then(function (c) { return auth(c, '/logout', {}, s.access_token); }).catch(function () { /* already signed out here */ });
    }
  };
})();
