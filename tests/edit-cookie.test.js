/* eslint-disable no-console */
/**
 * /api/wod-edit 쿠키 인증 전환(v1.8.0) 단위 테스트 —
 *   dot_coach_session 400일 슬라이딩 쿠키(login/session/logout) · SESSION_SECRET 32자 fail-closed ·
 *   PIN/SESSION_SECRET 교체 즉시 무효 · 예전 x-coach-pin 헤더 호환 유지 ·
 *   /care·/team 읽기 쿠키와 도메인 분리(같은 PIN 이라도 키 다름).
 *
 * 실행: python3 tests/run-tests.py  (tests/care-crypto-shim.js + api/wod-edit.js + 이 파일)
 */
(function () {
  'use strict';
  var results = [];
  function record(name, ok, detail) {
    results.push({ name: name, ok: !!ok, detail: ok ? '' : String(detail == null ? '' : detail).slice(0, 600) });
  }
  function ok(cond, name, detail) { record(name, cond, detail); }
  function eq(a, b, name) { record(name, JSON.stringify(a) === JSON.stringify(b), 'expected ' + JSON.stringify(b) + ' got ' + JSON.stringify(a)); }

  var handler = window.module && window.module.exports;
  var I = handler && handler._internals;
  var shim = window.__DOT_CARE_SHIM;
  if (!I || !shim) {
    results.push({ name: 'api/wod-edit.js + shim loaded', ok: false, detail: 'missing internals' });
    finish();
    return;
  }

  var PIN = 'test-edit-pin-1234';
  var SECRET = 'test-session-secret-0123456789abcdef-fedcba9876543210';
  var GOOD_ENV = {
    COACH_EDIT_PIN: PIN,
    SESSION_SECRET: SECRET,
    RECORDS_SCRIPT_URL: 'https://script.google.com/macros/s/test/exec',
    RECORDS_API_SECRET: 'test-api-secret'
  };
  var origFetch = window.fetch;
  function mockFetch(payload) {
    var calls = [];
    window.fetch = function (u, init) {
      calls.push({ url: String(u), init: init || {} });
      var out = typeof payload === 'function' ? payload(u, init) : payload;
      return Promise.resolve({
        ok: true, status: 200,
        text: function () { return Promise.resolve(JSON.stringify(out)); }
      });
    };
    return calls;
  }
  function restoreFetch() { window.fetch = origFetch; }
  function fakeRes() {
    return {
      statusCode: 0, headers: {}, body: null,
      setHeader: function (k, v) { this.headers[String(k).toLowerCase()] = v; },
      getHeader: function (k) { return this.headers[String(k).toLowerCase()]; },
      end: function (b) { this.body = b ? JSON.parse(b) : null; }
    };
  }
  function fakeReq(o) {
    o = o || {};
    var h = {};
    Object.keys(o.headers || {}).forEach(function (k) { h[k.toLowerCase()] = o.headers[k]; });
    return { method: o.method || 'GET', url: o.url || '/api/wod-edit?date=2027-01-06', headers: h, body: o.body };
  }
  function setCookieStr(res) { return res.headers['set-cookie'] || ''; }
  function tokenFrom(res) {
    var m = /dot_coach_session=([^;]+)/.exec(setCookieStr(res));
    return m ? m[1] : '';
  }

  async function run() {
    ok(typeof handler === 'function' && I.SESSION_COOKIE === 'dot_coach_session' && I.SESSION_CONTEXT === 'dot-coach-session-v1',
      'api/wod-edit uses dot_coach_session + dot-coach-session-v1 context (shared with /team write)');
    ok(I.SESSION_TTL_DAYS === 400 && I.SESSION_TTL_S === 34560000, 'session TTL 400 days / Max-Age 34560000');

    /* 1) SESSION_SECRET fail-closed */
    var res;
    window.process.env = Object.assign({}, GOOD_ENV, { SESSION_SECRET: '' });
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 503 && res.body.error === 'missing_env' && res.body.missing_env === 'SESSION_SECRET', 'missing SESSION_SECRET → 503 missing_env');
    window.process.env = Object.assign({}, GOOD_ENV, { SESSION_SECRET: 'x'.repeat(31) });
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'login', pin: PIN }) }), res);
    ok(res.statusCode === 503 && res.body.error === 'weak_env' && res.body.missing_env === 'SESSION_SECRET', '31-char SESSION_SECRET → 503 weak_env (login)');
    res = fakeRes(); await handler(fakeReq({ method: 'GET', headers: { 'x-coach-pin': PIN } }), res);
    ok(res.statusCode === 503 && res.body.error === 'weak_env', 'weak SESSION_SECRET also blocks legacy header GET (fail closed)');
    window.process.env = Object.assign({}, GOOD_ENV, { SESSION_SECRET: 'y'.repeat(32) });
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 200 && res.body.authenticated === false, '32-char SESSION_SECRET accepted (session 200 false)');
    window.process.env = GOOD_ENV;

    /* 2) login / session / logout */
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'login', pin: 'wrong' }) }), res);
    ok(res.statusCode === 401 && res.body.error === 'unauthorized', 'login wrong PIN → 401');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'login', pin: PIN }) }), res);
    var loginTok = tokenFrom(res);
    ok(res.statusCode === 200 && res.body.authenticated === true && !!loginTok, 'login correct PIN → 200 + Set-Cookie');
    ok(/Max-Age=34560000/.test(setCookieStr(res)) && /HttpOnly/.test(setCookieStr(res)) && /Secure/.test(setCookieStr(res)) && /SameSite=Strict/.test(setCookieStr(res)) && /Path=\//.test(setCookieStr(res)),
      'login cookie: HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=34560000', setCookieStr(res).slice(-130));
    ok(I.sessionKey(PIN, SECRET) === shim.hmacHex(SECRET, 'dot-coach-session-v1:' + PIN),
      'session key = HMAC-SHA256(SESSION_SECRET, "dot-coach-session-v1:" + COACH_EDIT_PIN) — same key as /api/team write');
    ok(I.verifySessionToken(loginTok, PIN, SECRET, Date.now()).ok === true, 'login token verifies');
    ok(loginTok.indexOf(PIN) < 0 && loginTok.indexOf(SECRET) < 0, 'token contains neither PIN nor SESSION_SECRET');

    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + loginTok }, body: JSON.stringify({ action: 'session' }) }), res);
    var renewed = tokenFrom(res);
    ok(res.statusCode === 200 && res.body.authenticated === true && renewed && renewed !== loginTok, 'session with cookie → authenticated true + renewed token (sliding renewal)');
    ok(/Max-Age=34560000/.test(setCookieStr(res)), 'renewed cookie keeps 400-day Max-Age');

    /* 3) 쿠키 인증으로 실제 GET/POST 통과 · 헤더 불필요 */
    var calls = mockFetch({ ok: true, date: '2027-01-06', tab: '12월 임시 스케줄', row: 9, col: 3, type: '컨디셔닝', title: 'T', body: 'B', updatedAt: null, special: null });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', url: '/api/wod-edit?date=2027-01-06', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewed } }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.ok === true && res.body.body === 'B', 'GET with dot_coach_session cookie (no x-coach-pin) → 200', [res.statusCode, res.body]);
    ok(calls.length === 1 && calls[0].url.indexOf('mode=wod_raw') >= 0, 'cookie-authed GET calls upstream mode=wod_raw');
    ok(/Max-Age=34560000/.test(setCookieStr(res)), 'cookie-authed GET renews the cookie (sliding renewal)');
    ok(res.headers['x-robots-tag'] === 'noindex, nofollow' && /no-store/.test(res.headers['cache-control'] || ''), 'response has X-Robots-Tag noindex + Cache-Control no-store');

    // v1.8.4: 예전 x-coach-pin 헤더 인증 경로 제거 — 쿠키 없이 헤더만 보내면 401 (업스트림 호출 없음)
    calls = mockFetch({ ok: true });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', url: '/api/wod-edit?date=2027-01-06', headers: { host: 'dayoftraining.vercel.app', 'x-coach-pin': PIN } }), res);
    restoreFetch();
    ok(res.statusCode === 401 && res.body.error === 'unauthorized' && calls.length === 0 && res.body.message === 'PIN 로그인이 필요합니다.',
      'legacy x-coach-pin header no longer authenticates (signed session cookie only)', [res.statusCode, res.body, calls.length]);
    calls = mockFetch({ ok: true });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', url: '/api/wod-edit', headers: { host: 'dayoftraining.vercel.app', 'x-coach-pin': PIN }, body: JSON.stringify({ date: '2027-01-06', type: '컨디셔닝', title: 'T', body: 'B' }) }), res);
    restoreFetch();
    ok(res.statusCode === 401 && res.body.error === 'unauthorized' && calls.length === 0,
      'legacy x-coach-pin header cannot write either (POST without cookie → 401)', [res.statusCode, res.body]);

    // PIN 교체·SECRET 교체 → 기존 쿠키 즉시 무효
    window.process.env = Object.assign({}, GOOD_ENV, { COACH_EDIT_PIN: 'changed-pin-9999' });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewed }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.body.authenticated === false && /Max-Age=0/.test(setCookieStr(res)), 'COACH_EDIT_PIN change → old cookie invalid immediately (+ cleared)');
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', url: '/api/wod-edit?date=2027-01-06', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewed } }), res);
    ok(res.statusCode === 401, 'COACH_EDIT_PIN change → cookie GET 401');
    window.process.env = Object.assign({}, GOOD_ENV, { SESSION_SECRET: 'rotated-session-secret-9876543210-0123456789abcdef' });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewed }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.body.authenticated === false, 'SESSION_SECRET change → old cookie invalid immediately');
    window.process.env = GOOD_ENV;

    // 도메인 분리 — /care 쿠키(dot_care_session · dot-care-session-v1)는 쿠키 이름부터 달라 /edit 이 읽지 않는다
    var careKey = shim.hmacHex(SECRET, 'dot-care-session-v1:' + PIN);
    ok(careKey !== I.sessionKey(PIN, SECRET), '/care derived key differs from /edit key for the same PIN + SESSION_SECRET');
    var payload = 'v1.' + (Date.now() + 400 * 86400 * 1000) + '.abcdef0123456789abcdef01';
    var careToken = payload + '.' + shim.hmacHex(careKey, payload);
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + careToken }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.body.authenticated === false, 'valid dot_care_session cookie never authenticates /api/wod-edit');
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', url: '/api/wod-edit?date=2027-01-06', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + careToken } }), res);
    ok(res.statusCode === 401, 'GET /api/wod-edit with only dot_care_session → 401');
    // /team 읽기 쿠키(dot_team_read)도 /edit 을 열지 못한다
    var readKey = shim.hmacHex(SECRET, 'dot-team-read-v1:AB12CD34');
    var readToken = payload + '.' + shim.hmacHex(readKey, payload);
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', url: '/api/wod-edit?date=2027-01-06', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + readToken } }), res);
    ok(res.statusCode === 401, 'GET /api/wod-edit with only dot_team_read → 401');

    // logout clears cookie
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewed }, body: JSON.stringify({ action: 'logout' }) }), res);
    ok(res.statusCode === 200 && /^dot_coach_session=;/.test(setCookieStr(res)) && /Max-Age=0/.test(setCookieStr(res)), 'logout clears dot_coach_session (Max-Age=0)');

    // 잘못된 PIN 입력 검증
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'login', pin: '' }) }), res);
    ok(res.statusCode === 400 && res.body.field === 'pin', 'login with empty pin → 400 field=pin');

    /* 4) v1.8.4 PIN 속도 제한 강화 — IP당 10분에 8회 실패 → 429 · 실패마다 지연 증가 (0.35s → 최대 1.2s) · 성공 시 초기화 */
    I.resetFailures();
    var slept = [];
    I.setSleepFn(function (ms) { slept.push(ms); return Promise.resolve(); });
    ok(I.FAIL_LIMIT_MAX === 8, 'PIN fail limit is 8 per 10 minutes (strengthened from 20)', I.FAIL_LIMIT_MAX);
    for (var fi = 0; fi < I.FAIL_LIMIT_MAX; fi++) {
      res = fakeRes();
      await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'login', pin: 'wrong-pin-' + fi }) }), res);
      if (res.statusCode !== 401) { ok(false, 'wrong PIN #' + (fi + 1) + ' → 401', res.statusCode); break; }
    }
    ok(slept.length === 8 && slept[0] === 350 && slept[1] === 700 && slept[7] === 1200,
      'failed PIN attempts slow down exponentially 350·700·…·1200ms (capped)', slept);
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'login', pin: PIN }) }), res);
    ok(res.statusCode === 429 && res.body.error === 'rate_limited', 'after 8 failed attempts → 429 rate_limited even with the correct PIN', [res.statusCode, res.body]);
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'x-forwarded-for': '10.9.9.9' }, body: JSON.stringify({ action: 'login', pin: PIN }) }), res);
    ok(res.statusCode === 200 && res.body.authenticated === true, 'PIN lockout is per IP (another IP can still log in)', res.statusCode);
    I.resetFailures();
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'login', pin: 'wrong-once' }) }), res);
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'login', pin: PIN }) }), res);
    ok(res.statusCode === 200 && res.body.authenticated === true, 'a correct PIN after failures still logs in and clears the failure counter', res.statusCode);
    I.setSleepFn(null);
    I.resetFailures();
  }

  function finish() {
    var failed = results.filter(function (r) { return !r.ok; }).length;
    window.__DOT_EDIT_COOKIE_TEST_RESULTS = {
      suite: 'edit-cookie', total: results.length, passed: results.length - failed, failed: failed, results: results
    };
  }
  run().then(finish).catch(function (e) {
    results.push({ name: 'edit-cookie suite ran', ok: false, detail: (e && e.stack) || String(e) });
    finish();
  });
})();
