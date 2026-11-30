// Incognito booking: what the booking pages call for open days, open times and booking.
// It talks to the shop's server (server/schedule-api.mjs), never to BridalLive directly.
//
// window.IncognitoSchedule.live is true where the server runs next to the pages (the local
// preview server and the Vercel test site, or wherever apiBase is set). Elsewhere, such as the
// GitHub Pages preview, it's false and the pages show their sample times instead.
(function () {
  var CONFIG = { apiBase: '' };   // e.g. 'https://incognito-wedding.vercel.app/api/schedule'
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && location.port;
  var base = CONFIG.apiBase || (local || /\.vercel\.app$/.test(location.hostname) ? location.origin + '/api/schedule' : '');

  function get(path) {
    return fetch(base + path).then(function (r) {
      return r.json().then(function (d) { if (!r.ok || d.ok === false) throw new Error(d.message || 'Booking isn’t available right now.'); return d; });
    });
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(y, m, d) { return y + '-' + pad(m + 1) + '-' + pad(d); }   // m is 0-based, like Date

  window.IncognitoSchedule = {
    live: !!base,
    ymd: ymd,
    types: function () { return get('/types').then(function (d) { return d.types; }); },
    // Open days in one month: { 'YYYY-MM-DD': number of open times }.
    month: function (kind, y, m, size) {
      var last = new Date(y, m + 1, 0).getDate();
      return get('/days?kind=' + encodeURIComponent(kind) + '&from=' + ymd(y, m, 1) + '&to=' + ymd(y, m, last) + '&size=' + (size || 1))
        .then(function (d) { var out = {}; d.days.forEach(function (x) { out[x.date] = x.slots; }); return out; });
    },
    // Open times on one day: [{ starts_at, ends_at, time: '4:30 PM' }].
    slots: function (kind, date, size) {
      return get('/slots?kind=' + encodeURIComponent(kind) + '&date=' + date + '&size=' + (size || 1)).then(function (d) { return d.slots; });
    },
    // p: { kind, starts_at, party_size, customer: { first_name, last_name, email, phone }, event_id, attendee_member_ids, notes }
    book: function (p) {
      return fetch(base + '/book', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) })
        .then(function (r) { return r.json(); })
        .catch(function () { return { ok: false, message: 'We couldn’t reach the shop. Please try again, or call (585) 586-7846.' }; });
    }
  };
})();
