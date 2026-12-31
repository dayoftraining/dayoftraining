/* eslint-disable no-console */
/**
 * /api/team 단위 테스트 — 두 쿠키(코치 쓰기 공용 dot_coach_session · TV 읽기 dot_team_read),
 * /care 와의 도메인 분리, SESSION_SECRET 32자 fail-closed, 400일 쿠키 + 자동 연장,
 * 읽기 전용 쿠키 저장 차단(403), 교체 즉시 무효화, 수업 시작+50분 만료(레거시 90분 폴백)·expiresAt, 409 version conflict, 검증·XSS.
 *
 * 실행: python3 tests/run-tests.py  (tests/care-crypto-shim.js 로 crypto 를 흉내 낸 Chromium 페이지)
 * 테스트용 PIN/코드/SECRET 은 전부 가짜 값이다. 실제 값은 코드·테스트에 없다.
 */
(function () {
  'use strict';

  var results = [];
  function record(name, ok, detail) {
    results.push({ name: name, ok: !!ok, detail: ok ? '' : String(detail == null ? '' : detail).slice(0, 600) });
  }
  function eq(actual, expected, name) {
    var a = JSON.stringify(actual), b = JSON.stringify(expected);
    record(name, a === b, 'expected ' + b + ' got ' + a);
  }
  function ok(cond, name, detail) { record(name, cond, detail); }

  var handler = window.module && window.module.exports;
  var I = handler && handler._internals;
  if (!I) {
    results.push({ name: 'api/team.js loaded', ok: false, detail: 'module.exports._internals missing' });
    finish();
    return;
  }
  var shim = window.__DOT_CARE_SHIM;
  // /care 의 확정 스킴(api/care.js 와 같은 규칙)을 테스트에서 독립 구현해 도메인 분리 교차 검증에 쓴다.
  // (api/care.js 와 api/team.js 는 최상위 const 가 겹쳐 한 페이지에 함께 올릴 수 없다)
  var CARE = {
    SESSION_COOKIE: 'dot_care_session',
    SESSION_CONTEXT: 'dot-care-session-v1',
    SESSION_VERSION: 'v1',
    sessionKey: function (pin, secret) { return shim.hmacHex(secret, 'dot-care-session-v1:' + pin); },
    createSessionToken: function (pin, secret, nowMs) {
      var exp = nowMs + 400 * 86400 * 1000;
      var payload = 'v1.' + exp + '.abcdef0123456789abcdef01';
      return { token: payload + '.' + shim.hmacHex(CARE.sessionKey(pin, secret), payload), exp: exp };
    },
    verifySessionToken: function (token, pin, secret, nowMs) {
      if (!pin || !secret || typeof token !== 'string' || !token) return { ok: false, reason: 'missing' };
      var p = token.split('.');
      if (p.length !== 4) return { ok: false, reason: 'malformed' };
      var expected = shim.hmacHex(CARE.sessionKey(pin, secret), p[0] + '.' + p[1] + '.' + p[2]);
      if (p[3] !== expected) return { ok: false, reason: 'bad_sig' };
      if (Number(p[1]) <= nowMs) return { ok: false, reason: 'expired' };
      return { ok: true, exp: Number(p[1]) };
    }
  };

  var GOOD_ENV = {
    COACH_EDIT_PIN: 'test-edit-pin-1234',
    TEAM_READ_CODE: 'AB12CD34',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef-fedcba9876543210',
    RECORDS_SCRIPT_URL: 'https://script.google.com/macros/s/test/exec',
    RECORDS_API_SECRET: 'test-secret-xyz',
    GEMINI_API_KEY: 'test-gemini-key-xyz-123'
  };
  var sleeps = [];
  I.setSleep(function (ms) { sleeps.push(ms); return Promise.resolve(); });

  function fakeRes() {
    return {
      statusCode: 0,
      headers: {},
      body: null,
      setHeader: function (k, v) { this.headers[String(k).toLowerCase()] = v; },
      getHeader: function (k) { return this.headers[String(k).toLowerCase()]; },
      end: function (b) { this.body = b ? JSON.parse(b) : null; }
    };
  }
  function fakeReq(opts) {
    opts = opts || {};
    var headers = {};
    Object.keys(opts.headers || {}).forEach(function (k) { headers[k.toLowerCase()] = opts.headers[k]; });
    return {
      method: opts.method || 'POST',
      url: opts.url || '/api/team',
      headers: headers,
      body: opts.body
    };
  }
  var origFetch = window.fetch;
  function mockFetch(responder) {
    var calls = [];
    window.fetch = function (url, init) {
      calls.push({ url: String(url), init: init || {} });
      var out = responder(String(url), init || {}, calls.length);
      var status = out && out.status ? out.status : 200;
      var payload = out && typeof out === 'object' && 'payload' in out ? out.payload : out;
      return Promise.resolve({
        ok: status >= 200 && status < 300,
        status: status,
        text: function () { return Promise.resolve(typeof payload === 'string' ? payload : JSON.stringify(payload)); }
      });
    };
    return calls;
  }
  function restoreFetch() { window.fetch = origFetch; }

  function setCookies(res) {
    var sc = res.headers['set-cookie'];
    if (sc == null) return [];
    return Array.isArray(sc) ? sc : [sc];
  }
  function findCookie(res, name) {
    var list = setCookies(res);
    for (var i = 0; i < list.length; i++) {
      var m = new RegExp('(?:^|\\s)' + name + '=([^;]*)').exec(list[i]);
      if (m) return { full: list[i], value: m[1] };
    }
    return null;
  }
  function teamRecord(over) {
    // 기본 레코드는 '오늘(KST) 23:30 수업' — 끝나는 시각(다음날 00:20 KST)이 항상 미래라 테스트를 돌리는 시각과 무관하게 살아 있다.
    var base = {
      date: I.kstDateStr(Date.now()), classTime: '23:30', teamSize: 3,
      teams: [['민수', '지연', '태호'], ['서연', '현우', '유진'], ['도윤', '하은', '준서']],
      updatedAt: new Date().toISOString(), updatedBy: 'coach', version: 1
    };
    Object.keys(over || {}).forEach(function (k) { base[k] = over[k]; });
    return base;
  }
  function kstExpiryIso(dateStr, slot) {
    var hm = slot.split(':');
    var start = Date.parse(dateStr + 'T00:00:00+09:00') + (Number(hm[0]) * 60 + Number(hm[1])) * 60000;
    return new Date(start + 50 * 60000).toISOString();
  }

  async function run() {
    ok(!!CARE && !!shim, 'care-api internals + crypto shim available for cross-domain checks');
    ok(handler && typeof handler === 'function', 'api/team.js exports a handler function');

    /* ── 1. 상수·도메인 분리 ── */
    eq([I.COACH_COOKIE, I.READ_COOKIE], ['dot_coach_session', 'dot_team_read'], 'cookie names: dot_coach_session (coach write) + dot_team_read (TV read)');
    eq([I.COACH_CONTEXT, I.READ_CONTEXT], ['dot-coach-session-v1', 'dot-team-read-v1'], 'HMAC contexts domain-separated');
    ok(CARE && CARE.SESSION_COOKIE === 'dot_care_session' && CARE.SESSION_CONTEXT === 'dot-care-session-v1',
      'care uses its own cookie name and context');
    ok(I.COACH_COOKIE !== (CARE && CARE.SESSION_COOKIE) && I.COACH_CONTEXT !== (CARE && CARE.SESSION_CONTEXT),
      'team coach cookie is distinct from care cookie (name + context)');

    var SECRET_A = GOOD_ENV.SESSION_SECRET;
    var SECRET_B = 'another-session-secret-9876543210-0123456789abcdef';
    var PIN = GOOD_ENV.COACH_EDIT_PIN;
    var CODE = GOOD_ENV.TEAM_READ_CODE;

    eq(I.sessionKey(PIN, SECRET_A, I.COACH_CONTEXT), shim.hmacHex(SECRET_A, 'dot-coach-session-v1:' + PIN),
      'coach sessionKey = HMAC-SHA256(SESSION_SECRET, "dot-coach-session-v1:" + COACH_EDIT_PIN)');
    eq(I.sessionKey(CODE, SECRET_A, I.READ_CONTEXT), shim.hmacHex(SECRET_A, 'dot-team-read-v1:' + CODE),
      'TV read sessionKey = HMAC-SHA256(SESSION_SECRET, "dot-team-read-v1:" + TEAM_READ_CODE)');
    ok(I.sessionKey(PIN, SECRET_A, I.COACH_CONTEXT) !== CARE.sessionKey(PIN, SECRET_A),
      'same PIN + same SESSION_SECRET still derives a different key for /team vs /care');
    ok(I.sessionKey(CODE, SECRET_A, I.READ_CONTEXT) !== I.sessionKey(PIN, SECRET_A, I.COACH_CONTEXT),
      'read-code key differs from coach PIN key even if code == pin');

    /* ── 2. 토큰 — 400일 · 만료 · 교체 무효 ── */
    var nowMs = Date.UTC(2026, 11, 29, 2, 0, 0);
    ok(I.SESSION_TTL_DAYS === 400 && I.SESSION_TTL_S === 34560000 && I.SESSION_TTL_MS === 400 * 86400 * 1000,
      'session TTL is 400 days / Max-Age 34560000', [I.SESSION_TTL_DAYS, I.SESSION_TTL_S]);

    var coachTok = I.createSessionToken(PIN, SECRET_A, I.COACH_CONTEXT, nowMs);
    var readTok = I.createSessionToken(CODE, SECRET_A, I.READ_CONTEXT, nowMs);
    ok(coachTok.exp === nowMs + 400 * 86400 * 1000, 'coach token exp = now + 400 days');
    ok(/^v1\.\d+\.[a-f0-9]{24}\.[a-f0-9]{64}$/.test(coachTok.token), 'token format v1.<exp>.<nonce>.<hmac hex>');
    ok(I.verifySessionToken(coachTok.token, PIN, SECRET_A, I.COACH_CONTEXT, nowMs + 1000).ok === true, 'coach token verifies');
    ok(I.verifySessionToken(coachTok.token, PIN, SECRET_A, I.COACH_CONTEXT, coachTok.exp + 1).reason === 'expired', 'expired coach token rejected');
    ok(I.verifySessionToken(coachTok.token, 'wrong-pin', SECRET_A, I.COACH_CONTEXT, nowMs + 1000).reason === 'bad_sig',
      'COACH_EDIT_PIN rotation immediately invalidates coach cookie');
    ok(I.verifySessionToken(coachTok.token, PIN, SECRET_B, I.COACH_CONTEXT, nowMs + 1000).reason === 'bad_sig',
      'SESSION_SECRET rotation immediately invalidates coach cookie');
    ok(I.verifySessionToken(readTok.token, CODE, SECRET_A, I.READ_CONTEXT, nowMs + 1000).ok === true, 'read token verifies');
    ok(I.verifySessionToken(readTok.token, 'ZZ99ZZ99', SECRET_A, I.READ_CONTEXT, nowMs + 1000).reason === 'bad_sig',
      'TEAM_READ_CODE rotation immediately invalidates TV read cookie');
    ok(I.verifySessionToken(readTok.token, 'ZZ99ZZ99', SECRET_A, I.READ_CONTEXT, nowMs + 1000).ok === false &&
      I.verifySessionToken(readTok.token, CODE, SECRET_B, I.READ_CONTEXT, nowMs + 1000).ok === false,
      'read cookie also depends on SESSION_SECRET');
    // 교차 검증: /care 토큰은 /team 코치/읽기 키로, /team 토큰은 /care 키로 절대 통과하지 않는다.
    var careTok = CARE.createSessionToken(PIN, SECRET_A, nowMs); // pin = same as COACH_EDIT_PIN on purpose
    ok(I.verifySessionToken(careTok.token, PIN, SECRET_A, I.COACH_CONTEXT, nowMs + 1000).reason === 'bad_sig',
      'valid dot_care_session token never verifies as team coach session');
    ok(CARE.verifySessionToken(coachTok.token, PIN, SECRET_A, nowMs + 1000).reason === 'bad_sig',
      'team coach token never verifies as care session');
    ok(I.verifySessionToken(coachTok.token, CODE, SECRET_A, I.READ_CONTEXT, nowMs + 1000).reason === 'bad_sig',
      'coach token never verifies as TV read token (and vice versa)');
    ok(coachTok.token.indexOf(PIN) < 0 && coachTok.token.indexOf(SECRET_A) < 0 &&
      readTok.token.indexOf(CODE) < 0 && readTok.token.indexOf(SECRET_A) < 0,
      'tokens contain neither credential nor SESSION_SECRET');
    var tampered = coachTok.token.slice(0, -1) + (coachTok.token.slice(-1) === 'a' ? 'b' : 'a');
    ok(I.verifySessionToken(tampered, PIN, SECRET_A, I.COACH_CONTEXT, nowMs + 1000).reason === 'bad_sig', 'tampered signature rejected');
    ok(I.verifySessionToken('', PIN, SECRET_A, I.COACH_CONTEXT, nowMs).ok === false &&
      I.verifySessionToken('v1.123.zz.00', PIN, SECRET_A, I.COACH_CONTEXT, nowMs).ok === false, 'empty/malformed token rejected');

    /* ── 3. 쿠키 속성 ── */
    var prodCookie = I.buildCookie(I.COACH_COOKIE, coachTok.token, I.SESSION_TTL_S, true);
    ok(/^dot_coach_session=/.test(prodCookie) && /HttpOnly/.test(prodCookie) && /Secure/.test(prodCookie) &&
      /SameSite=Strict/.test(prodCookie) && /Path=\//.test(prodCookie) && /Max-Age=34560000/.test(prodCookie),
      'coach cookie: HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=34560000 (400 days)', prodCookie.slice(0, 100));
    var readCookie = I.buildCookie(I.READ_COOKIE, readTok.token, I.SESSION_TTL_S, true);
    ok(/^dot_team_read=/.test(readCookie) && /HttpOnly/.test(readCookie) && /Secure/.test(readCookie) &&
      /SameSite=Strict/.test(readCookie) && /Max-Age=34560000/.test(readCookie),
      'TV read cookie: HttpOnly; Secure; SameSite=Strict; Max-Age=34560000', readCookie.slice(0, 100));
    var localCookie = I.buildCookie(I.COACH_COOKIE, coachTok.token, I.SESSION_TTL_S, false);
    ok(localCookie.indexOf('; Secure') < 0 && /HttpOnly/.test(localCookie) && /SameSite=Strict/.test(localCookie),
      'localhost dev omits Secure only; HttpOnly/SameSite kept');
    ok(I.buildClearCookie(I.READ_COOKIE, true).indexOf('dot_team_read=;') === 0 &&
      /Max-Age=0/.test(I.buildClearCookie(I.READ_COOKIE, true)) && /Secure/.test(I.buildClearCookie(I.READ_COOKIE, true)),
      'clear cookie: Max-Age=0 + Secure');
    ok(I.isLocalHost({ headers: { host: 'localhost:3000' } }) === true &&
      I.isLocalHost({ headers: { host: 'dayoftraining.vercel.app' } }) === false, 'isLocalHost detection');
    eq(I.parseCookies('a=1; dot_team_read=abc.def; b=2'), { a: '1', dot_team_read: 'abc.def', b: '2' }, 'parseCookies parses pairs');

    /* ── 4. 만료 — 수업 시작 시각(KST) + 50분 ── */
    var now = Date.UTC(2026, 11, 29, 12, 0, 0);
    ok(I.TEAM_EXPIRY_MS === 90 * 60 * 1000, 'TEAM_EXPIRY_MS is 90 minutes (legacy fallback only)');
    ok(I.TEAM_SLOT_DURATION_MS === 50 * 60 * 1000, 'TEAM_SLOT_DURATION_MS is 50 minutes (class start + 50m)');
    eq(I.computeTeamExpiryMs({ date: '2026-12-29', classTime: '18:30' }), Date.parse('2026-12-29T19:20:00+09:00'),
      '18:30 slot on 2026-12-29 → expiry 19:20 KST (2026-12-29T10:20:00Z)');
    eq(I.teamExpiresAtIso({ date: '2026-12-29', classTime: '18:30' }), '2026-12-29T10:20:00.000Z',
      'teamExpiresAtIso returns the expiry as an ISO string');
    ok(I.teamExpiresAtIso({ updatedAt: 'nope' }) === null && I.teamExpiresAtIso(null) === null,
      'teamExpiresAtIso → null when the record cannot be judged');
    // 시간표 슬롯 5종 경계: 10:00→10:50 · 11:30→12:20 · 18:30→19:20 · 19:30→20:20 · 20:30→21:20
    var slotPairs = [['10:00', '10:50'], ['11:30', '12:20'], ['18:30', '19:20'], ['19:30', '20:20'], ['20:30', '21:20']];
    slotPairs.forEach(function (p) {
      eq(I.computeTeamExpiryMs({ date: '2026-12-29', classTime: p[0] }), Date.parse('2026-12-29T' + p[1] + ':00+09:00'),
        'slot ' + p[0] + ' → expiry ' + p[1] + ' KST (+50m)');
    });
    // 요일별(월/화~금/토/일) 시간표 경계 — 월 18:30·19:30·20:30 / 화 10:00 / 금 20:30(스페셜) / 토 10:00·11:30 / 일은 슬롯이 없어 폴백
    eq(I.computeTeamExpiryMs({ date: '2026-12-28', classTime: '18:30' }), Date.parse('2026-12-28T19:20:00+09:00'), 'Mon 18:30 → 19:20 KST');
    eq(I.computeTeamExpiryMs({ date: '2026-12-28', classTime: '20:30' }), Date.parse('2026-12-28T21:20:00+09:00'), 'Mon 20:30 → 21:20 KST');
    eq(I.computeTeamExpiryMs({ date: '2026-12-29', classTime: '10:00' }), Date.parse('2026-12-29T10:50:00+09:00'), 'Tue 10:00 → 10:50 KST');
    eq(I.computeTeamExpiryMs({ date: '2026-12-25', classTime: '20:30' }), Date.parse('2026-12-25T21:20:00+09:00'), 'Fri 20:30 (special) → 21:20 KST');
    eq(I.computeTeamExpiryMs({ date: '2027-01-02', classTime: '10:00' }), Date.parse('2027-01-02T10:50:00+09:00'), 'Sat 10:00 → 10:50 KST');
    eq(I.computeTeamExpiryMs({ date: '2027-01-02', classTime: '11:30' }), Date.parse('2027-01-02T12:20:00+09:00'), 'Sat 11:30 → 12:20 KST');
    eq(I.computeTeamExpiryMs({ date: '2027-01-03', classTime: '10:00' }), Date.parse('2027-01-03T10:50:00+09:00'), 'Sun slot if ever sent → same +50m rule');
    var sunLegacy = { date: '2027-01-03', classTime: '', updatedAt: '2027-01-03T04:00:00.000Z' };
    eq(I.computeTeamExpiryMs(sunLegacy), Date.parse('2027-01-03T04:00:00.000Z') + 90 * 60000,
      'Sunday with no slot (empty classTime) → legacy updatedAt + 90m fallback');
    // 저장 시각이 18:00이든 18:40이든 18:30 수업은 19:20 에 만료
    var saved1800 = { date: '2026-12-29', classTime: '18:30', updatedAt: '2026-12-29T09:00:00.000Z' }; // 18:00 KST 저장
    var saved1840 = { date: '2026-12-29', classTime: '18:30', updatedAt: '2026-12-29T09:40:00.000Z' }; // 18:40 KST 저장
    eq(I.computeTeamExpiryMs(saved1800), Date.parse('2026-12-29T19:20:00+09:00'), 'saved at 18:00 → expires 19:20 KST');
    eq(I.computeTeamExpiryMs(saved1840), Date.parse('2026-12-29T19:20:00+09:00'), 'saved at 18:40 → expires 19:20 KST (not 20:10)');
    ok(I.computeExpired(saved1800, Date.parse('2026-12-29T19:19:59.999+09:00')) === false, '18:00-saved 18:30 class: 19:19:59.999 → still shown');
    ok(I.computeExpired(saved1800, Date.parse('2026-12-29T19:20:00.000+09:00')) === true, '18:00-saved 18:30 class: exactly 19:20 → expired (expiresAt <= now)');
    ok(I.computeExpired(saved1840, Date.parse('2026-12-29T19:19:00+09:00')) === false, '18:40-saved 18:30 class: 19:19 → still shown');
    ok(I.computeExpired(saved1840, Date.parse('2026-12-29T19:20:00+09:00')) === true, '18:40-saved 18:30 class: 19:20 → expired');
    ok(I.computeExpired(saved1840, Date.parse('2026-12-29T18:45:00+09:00')) === false, '18:40-saved 18:30 class: 18:45 (during class) → shown');
    // date 가 없으면 updatedAt 의 KST 날짜를 쓴다 (UTC 날짜가 아니라 KST 날짜)
    var noDate = { classTime: '19:30', updatedAt: '2026-12-29T10:00:00.000Z' }; // 19:00 KST
    eq(I.computeTeamExpiryMs(noDate), Date.parse('2026-12-29T20:20:00+09:00'), 'no date → updatedAt KST date + 19:30 + 50m = 20:20 KST');
    var justAfterKstMidnight = { classTime: '10:00', updatedAt: '2026-12-29T15:30:00.000Z' }; // 2026-12-30 00:30 KST
    eq(I.computeTeamExpiryMs(justAfterKstMidnight), Date.parse('2026-12-30T10:50:00+09:00'), 'updatedAt 00:30 KST Dec 30 → KST date Dec 30 + 10:00 + 50m');
    // slot 이라는 이름으로 와도 같은 값으로 본다
    eq(I.computeTeamExpiryMs({ date: '2026-12-29', slot: '18:30' }), Date.parse('2026-12-29T19:20:00+09:00'), 'slot alias accepted');
    // 레거시 폴백: classTime 이 없거나 HH:MM 이 아니면 updatedAt + 90분
    var base = Date.UTC(2026, 11, 29, 12, 0, 0);
    var legacy = { updatedAt: new Date(base).toISOString() };
    eq(I.computeTeamExpiryMs(legacy), base + 90 * 60000, 'legacy record without slot → updatedAt + 90m');
    ok(I.computeExpired(legacy, base + 90 * 60000 - 1) === false, 'legacy: 89m59.999s → not expired');
    ok(I.computeExpired(legacy, base + 90 * 60000) === true, 'legacy: exactly 90m → expired');
    eq(I.computeTeamExpiryMs({ updatedAt: new Date(base).toISOString(), classTime: '25:00' }), base + 90 * 60000, 'invalid classTime (25:00) → 90m fallback');
    eq(I.computeTeamExpiryMs({ updatedAt: new Date(base).toISOString(), classTime: 'abc' }), base + 90 * 60000, 'invalid classTime (abc) → 90m fallback');
    ok(I.computeExpired(null, now) === true && I.computeExpired({ updatedAt: 'nope' }, now) === true && I.computeExpired({}, now) === true,
      'missing record / missing updatedAt → expired');
    ok(isNaN(I.computeTeamExpiryMs(null)) && isNaN(I.computeTeamExpiryMs({ updatedAt: 'nope' })), 'unreadable record → NaN expiry');

    /* ── 4b. M4 전화번호 이름 거절 (숫자 7자리 이상) ── */
    ok(I.looksLikePhone('010-1234-5678') === true && I.looksLikePhone('01012345678') === true && I.looksLikePhone('(010) 1234 5678') === true,
      'looksLikePhone: 010-1234-5678 · 01012345678 · (010) 1234 5678 → phone');
    ok(I.looksLikePhone('민수') === false && I.looksLikePhone('김민수') === false && I.looksLikePhone('010-123') === false && I.looksLikePhone('') === false,
      'looksLikePhone: plain names and short numbers (<7 digits) are not phones');
    var ph1 = I.validateTeamSave({ teamSize: 3, teams: [['민수', '010-1234-5678']], version: 0 });
    ok(ph1.ok === false && ph1.field === 'teams' && /전화번호/.test(ph1.message), 'save with 010-1234-5678 → rejected with clear phone message', ph1);
    var ph2 = I.validateTeamSave({ teamSize: 3, teams: [['01012345678']], version: 0 });
    ok(ph2.ok === false && ph2.field === 'teams' && /전화번호/.test(ph2.message), 'save with 01012345678 → rejected', ph2);
    var ph3 = I.validateTeamSave({ teamSize: 2, teams: [['민수', '지연'], ['태호', '김민수 010-1234-5678']], version: 0 });
    ok(ph3.ok === false && ph3.field === 'teams', 'save with name containing phone digits → rejected', ph3);

    /* ── 5. 입력 검증 ── */
    var good = { teamSize: 3, teams: [['민수', '지연', '태호'], ['서연', '현우']], classTime: '9:05', version: 0 };
    var v = I.validateTeamSave(good);
    ok(v.ok === true && v.data.teamSize === 3 && v.data.classTime === '09:05' && v.data.version === 0 && v.duplicates.length === 0,
      'valid save input accepted and classTime padded', v);
    ok(I.validateTeamSave({ teamSize: 5, teams: [['a']] }).field === 'teamSize', 'teamSize 5 rejected');
    ok(I.validateTeamSave({ teamSize: 1, teams: [['a']] }).field === 'teamSize', 'teamSize 1 rejected');
    ok(I.validateTeamSave({ teamSize: 'abc', teams: [['a']] }).field === 'teamSize', 'non-numeric teamSize rejected');
    ok(I.validateTeamSave({ teamSize: 3, teams: [] }).field === 'teams', 'empty teams rejected');
    ok(I.validateTeamSave({ teamSize: 3, teams: [[]] }).field === 'teams', 'empty team rejected');
    ok(I.validateTeamSave({ teamSize: 3, teams: [['a', '  ']] }).field === 'teams', 'blank name rejected');
    ok(I.validateTeamSave({ teamSize: 3, teams: [[42]] }).field === 'teams', 'non-string name rejected');
    ok(I.validateTeamSave({ teamSize: 3, teams: [['가'.repeat(31)]] }).field === 'teams', 'name over 30 chars rejected');
    ok(I.validateTeamSave({ teamSize: 3, teams: [['a']], classTime: '18:30' }).ok === true, 'valid with classTime');
    ok(I.validateTeamSave({ teamSize: 3, teams: [['a']], classTime: '25:00' }).field === 'classTime', 'invalid classTime rejected');
    ok(I.validateTeamSave({ teamSize: 3, teams: [['a']], classTime: '18:30', date: '2026-02-30' }).field === 'date', 'invalid date rejected');
    ok(I.validateTeamSave({ teamSize: 3, teams: [['a']], classTime: '18:30', version: -1 }).field === 'version', 'negative version rejected');
    var dup = I.validateTeamSave({ teamSize: 2, teams: [['민수', '지연'], ['민수', '태호']], classTime: '18:30', version: 0 });
    ok(dup.ok === true && JSON.stringify(dup.duplicates) === JSON.stringify(['민수']),
      'duplicate names are flagged (not blocked) in duplicates[]', dup.duplicates);
    eq(I.findDuplicateNames([['a', 'b'], ['b', 'c'], ['c']]), ['b', 'c'], 'findDuplicateNames lists names appearing 2+ times');

    /* ── 5b. 팀별 시작 구역(zones · v1.13.0) 검증·정리 ── */
    ok(I.validateZones(null, 3).zones === null && I.validateZones(undefined, 3).zones === null, 'zones absent → null (slot keeps no zones key)');
    var z1 = I.validateZones({ enabled: true, count: 4, labels: { '1': '로잉', '2': '2', '5': '범위밖' }, assign: ['1', '2', '1', '9', '3'] }, 3);
    ok(z1.ok === true && z1.zones.enabled === true && z1.zones.count === 4 && z1.zones.labels['1'] === '로잉' && !('2' in z1.zones.labels) && !('5' in z1.zones.labels)
      && JSON.stringify(z1.zones.assign) === JSON.stringify(['1', '2', '1']), 'zones: labels drop default number & out-of-range id; assign trimmed to teamCount, duplicates allowed (multi-team zone), out-of-range cleared', z1);
    ok(I.validateZones({ enabled: true, count: 0, labels: {}, assign: [] }, 2).field === 'zones', 'zones count 0 rejected');
    ok(I.validateZones({ enabled: true, count: 9, labels: {}, assign: [] }, 2).field === 'zones', 'zones count 9 rejected (max 8)');
    var zLong = I.validateZones({ enabled: true, count: 2, labels: { '1': '가나다라마바사아자차카타파' }, assign: ['1'] }, 1);
    ok(zLong.ok === false && zLong.field === 'zones' && /12자/.test(zLong.message), 'zone label over 12 chars rejected', zLong);
    var zPh = I.validateZones({ enabled: true, count: 2, labels: { '1': '010-1234-5678' }, assign: ['1'] }, 1);
    ok(zPh.ok === false && zPh.field === 'zones' && /전화번호/.test(zPh.message), 'phone-like zone label rejected', zPh);
    var zHtml = I.validateZones({ enabled: true, count: 2, labels: { '1': '<b>로잉&</b>' }, assign: ['1'] }, 1);
    ok(zHtml.ok === true && zHtml.zones.labels['1'] === 'b로잉/b', 'zone label strips HTML special characters < > &', zHtml);
    ok(I.validateZones({ enabled: false, count: 3, labels: {}, assign: ['', ''] }, 2).zones === null, 'disabled with no labels/assign → null');
    ok(I.validateZones({ enabled: false, count: 3, labels: { '1': '로잉' }, assign: ['1', ''] }, 2).zones.enabled === false, 'disabled but configured (labels/assign kept) → stored with enabled:false');
    ok(I.validateZones('bad', 2).field === 'zones' && I.validateZones({ enabled: true, count: 2, assign: 'x' }, 2).field === 'zones', 'non-object zones / non-array assign rejected');
    var zSave = I.validateTeamSave({ teamSize: 3, teams: [['민수', '지연'], ['태호']], classTime: '18:30', version: 0,
      zones: { enabled: true, count: 4, labels: { '1': '로잉' }, assign: ['1', '2'] } });
    ok(zSave.ok === true && zSave.data.zones && zSave.data.zones.count === 4 && JSON.stringify(zSave.data.zones.assign) === JSON.stringify(['1', '2']),
      'validateTeamSave carries normalized zones in data (assign = team order)', zSave);
    ok(I.validateTeamSave({ teamSize: 3, teams: [['a']], classTime: '18:30', version: 0 }).data.zones === undefined,
      'validateTeamSave without zones → data has no zones key');
    var slotWithZones = I.pickSlotRecord({ classDate: '2026-12-31', classTime: '18:30', teamSize: 3, teams: [['가', '나'], ['다']],
      updatedAt: '2026-12-31T01:00:00.000Z', version: 1, zones: { enabled: true, count: 2, labels: { '1': '로잉' }, assign: ['1', '2'] } });
    ok(slotWithZones && slotWithZones.zones && slotWithZones.zones.enabled === true && slotWithZones.zones.labels['1'] === '로잉' &&
      JSON.stringify(slotWithZones.zones.assign) === JSON.stringify(['1', '2']), 'pickSlotRecord keeps zones', slotWithZones && slotWithZones.zones);
    var slotOld = I.pickSlotRecord({ classDate: '2026-12-31', classTime: '18:30', teamSize: 3, teams: [['가', '나']], updatedAt: '2026-12-31T01:00:00.000Z', version: 1 });
    ok(slotOld && !('zones' in slotOld), 'pickSlotRecord without zones → no zones key (old slots backward compatible)', Object.keys(slotOld || {}));
    ok(I.teamFromSlot(slotWithZones).zones.count === 2 && !('zones' in I.teamFromSlot(slotOld)), 'teamFromSlot passes zones through only when present');

    var picked = I.pickTeamRecord(teamRecord());
    ok(picked && picked.teamSize === 3 && picked.teams.length === 3 && picked.version === 1, 'pickTeamRecord accepts valid record');
    ok(I.pickTeamRecord({ teamSize: 3, teams: [] }) === null && I.pickTeamRecord(null) === null &&
      I.pickTeamRecord({ teamSize: 7, teams: [['a']] }) === null, 'pickTeamRecord rejects invalid records');

    /* ── 6. handler — env fail-closed ── */
    var res;
    window.process.env = Object.assign({}, GOOD_ENV, { COACH_EDIT_PIN: '' });
    res = fakeRes(); await handler(fakeReq({ method: 'GET', url: '/api/team' }), res);
    ok(res.statusCode === 503 && res.body.error === 'missing_env' && res.body.missing_env === 'COACH_EDIT_PIN', 'missing COACH_EDIT_PIN → 503');
    window.process.env = Object.assign({}, GOOD_ENV, { TEAM_READ_CODE: '' });
    res = fakeRes(); await handler(fakeReq({ method: 'GET', url: '/api/team' }), res);
    ok(res.statusCode === 503 && res.body.error === 'missing_env' && res.body.missing_env === 'TEAM_READ_CODE', 'missing TEAM_READ_CODE → 503');
    window.process.env = Object.assign({}, GOOD_ENV, { TEAM_READ_CODE: 'SHORT12' });
    res = fakeRes(); await handler(fakeReq({ method: 'GET', url: '/api/team' }), res);
    ok(res.statusCode === 503 && res.body.error === 'bad_env' && res.body.missing_env === 'TEAM_READ_CODE', 'TEAM_READ_CODE not 8 alnum chars → 503 bad_env');
    window.process.env = Object.assign({}, GOOD_ENV, { SESSION_SECRET: '' });
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 503 && res.body.missing_env === 'SESSION_SECRET', 'missing SESSION_SECRET → 503');
    ok(res.headers['x-robots-tag'] === 'noindex, nofollow' && /no-store/.test(res.headers['cache-control'] || ''),
      '503 still sends X-Robots-Tag noindex + Cache-Control no-store');
    window.process.env = Object.assign({}, GOOD_ENV, { SESSION_SECRET: 'x'.repeat(31) });
    res = fakeRes(); await handler(fakeReq({ method: 'GET', url: '/api/team' }), res);
    ok(res.statusCode === 503 && res.body.error === 'weak_env' && res.body.missing_env === 'SESSION_SECRET',
      'SESSION_SECRET 31 chars → 503 weak_env for GET');
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'login', pin: GOOD_ENV.COACH_EDIT_PIN }) }), res);
    ok(res.statusCode === 503 && res.body.error === 'weak_env', 'SESSION_SECRET 31 chars → 503 weak_env for login');
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'read_login', code: GOOD_ENV.TEAM_READ_CODE }) }), res);
    ok(res.statusCode === 503 && res.body.error === 'weak_env', 'SESSION_SECRET 31 chars → 503 weak_env for read_login');
    window.process.env = Object.assign({}, GOOD_ENV, { SESSION_SECRET: 'y'.repeat(32) });
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 200 && res.body.ok === true, 'SESSION_SECRET 32 chars accepted');
    window.process.env = Object.assign({}, GOOD_ENV, { RECORDS_SCRIPT_URL: '' });
    res = fakeRes(); await handler(fakeReq({ method: 'GET', url: '/api/team' }), res);
    ok(res.statusCode === 503 && res.body.missing_env === 'RECORDS_SCRIPT_URL', 'missing RECORDS_SCRIPT_URL → 503');
    window.process.env = Object.assign({}, GOOD_ENV, { RECORDS_API_SECRET: '' });
    res = fakeRes(); await handler(fakeReq({ method: 'GET', url: '/api/team' }), res);
    ok(res.statusCode === 503 && res.body.missing_env === 'RECORDS_API_SECRET', 'missing RECORDS_API_SECRET → 503 fail closed');

    window.process.env = GOOD_ENV;
    I.resetFailures();

    /* ── 7. login / read_login / session / logout ── */
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 200 && res.body.authenticated === false && res.body.coach === false && res.body.read === false && !setCookies(res).length,
      'session without cookies → authenticated:false, no Set-Cookie', res.body);

    sleeps.length = 0;
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'x-forwarded-for': '203.0.113.7' }, body: JSON.stringify({ action: 'login', pin: 'wrong-pin' }) }), res);
    ok(res.statusCode === 401 && res.body.error === 'unauthorized', 'coach login wrong PIN → 401');
    ok(sleeps.length === 1 && sleeps[0] >= 350 && sleeps[0] <= 1400, 'wrong PIN: server-side delay with jitter applied', sleeps);
    ok(JSON.stringify(res.body).indexOf(GOOD_ENV.COACH_EDIT_PIN) < 0 && JSON.stringify(res.body).indexOf('wrong-pin') < 0, 'login error never echoes PIN');

    // Origin 검사 — 다른 출처(교차 사이트) POST 는 403 bad_origin, 같은 출처·Origin 없음은 통과
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', origin: 'https://evil.example', 'x-forwarded-for': '203.0.113.7' }, body: JSON.stringify({ action: 'login', pin: GOOD_ENV.COACH_EDIT_PIN }) }), res);
    ok(res.statusCode === 403 && res.body.error === 'bad_origin' && !findCookie(res, 'dot_coach_session'), 'cross-origin POST login (Origin != Host) → 403 bad_origin, no cookie', [res.statusCode, res.body]);
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', origin: 'https://dayoftraining.vercel.app.evil.example', 'x-forwarded-for': '203.0.113.7' }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 403 && res.body.error === 'bad_origin', 'Origin that only starts with host (suffix trick) → 403');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', origin: 'null' }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 403 && res.body.error === 'bad_origin', 'Origin: null → 403 bad_origin');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'sec-fetch-site': 'cross-site' }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 403 && res.body.error === 'bad_origin', 'Sec-Fetch-Site: cross-site → 403 bad_origin');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', origin: 'https://dayoftraining.vercel.app', 'sec-fetch-site': 'same-origin', 'x-forwarded-for': '203.0.113.77' }, body: JSON.stringify({ action: 'login', pin: GOOD_ENV.COACH_EDIT_PIN }) }), res);
    ok(res.statusCode === 200 && !!findCookie(res, 'dot_coach_session'), 'same-origin POST (Origin == Host) → allowed');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', origin: 'https://dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'logout' }) }), res);
    ok(res.statusCode === 200 && setCookies(res).some(function (c) { return /Max-Age=0/.test(c); }), 'POST logout with same Origin → clears cookies');
    ok(I.isSameOriginPost(fakeReq({ method: 'POST', headers: { host: 'localhost:3000', origin: 'http://localhost:3000' } })) === true &&
      I.isSameOriginPost(fakeReq({ method: 'POST', headers: { host: 'localhost:3000', origin: 'http://localhost:4000' } })) === false &&
      I.isSameOriginPost(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' } })) === true,
      'isSameOriginPost: localhost port must match; missing Origin allowed for non-browser requests');
    var lastStatus = 0;
    for (var k = 0; k < I.FAIL_LIMIT_MAX; k++) {
      res = fakeRes();
      await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'x-forwarded-for': '203.0.113.7' }, body: JSON.stringify({ action: 'login', pin: 'wrong-pin' }) }), res);
      lastStatus = res.statusCode;
    }
    ok(lastStatus === 429 && res.body.error === 'rate_limited', 'too many coach PIN failures → 429 rate_limited');
    I.resetFailures();

    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'x-forwarded-for': '203.0.113.8' }, body: JSON.stringify({ action: 'login', pin: GOOD_ENV.COACH_EDIT_PIN }) }), res);
    var coachCookie = findCookie(res, 'dot_coach_session');
    ok(res.statusCode === 200 && res.body.authenticated === true && res.body.coach === true, 'coach login correct PIN → 200');
    ok(coachCookie && /Max-Age=34560000/.test(coachCookie.full) && /HttpOnly/.test(coachCookie.full) && /Secure/.test(coachCookie.full) && /SameSite=Strict/.test(coachCookie.full),
      'coach login Set-Cookie: dot_coach_session Max-Age=34560000 + HttpOnly + Secure + SameSite=Strict', coachCookie && coachCookie.full.slice(-130));
    ok(JSON.stringify(res.body).indexOf(coachCookie.value) < 0 && JSON.stringify(res.body).indexOf(GOOD_ENV.COACH_EDIT_PIN) < 0 &&
      JSON.stringify(res.body).indexOf(GOOD_ENV.SESSION_SECRET) < 0, 'login body never contains token, PIN or SESSION_SECRET');
    ok(I.verifySessionToken(coachCookie.value, GOOD_ENV.COACH_EDIT_PIN, GOOD_ENV.SESSION_SECRET, I.COACH_CONTEXT, Date.now()).ok === true,
      'coach login cookie verifies with COACH_EDIT_PIN + SESSION_SECRET + coach context');

    // query ?action=login + localhost Secure omission
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', url: '/api/team?action=login', headers: { host: 'localhost:3000', 'x-forwarded-for': '203.0.113.9' }, body: JSON.stringify({ pin: GOOD_ENV.COACH_EDIT_PIN }) }), res);
    ok(res.statusCode === 200 && (findCookie(res, 'dot_coach_session').full.indexOf('; Secure') < 0), 'query ?action=login works; localhost omits Secure only');

    // read_login
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'x-forwarded-for': '203.0.113.10' }, body: JSON.stringify({ action: 'read_login', code: 'WRONG123' }) }), res);
    ok(res.statusCode === 401 && res.body.error === 'unauthorized', 'read_login wrong code → 401');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'x-forwarded-for': '203.0.113.11' }, body: JSON.stringify({ action: 'read_login', code: 'ab12cd34' }) }), res);
    var tvCookie = findCookie(res, 'dot_team_read');
    ok(res.statusCode === 200 && res.body.read === true && !!tvCookie, 'read_login correct code (case-insensitive) → 200 + dot_team_read');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'x-forwarded-for': '203.0.113.12' }, body: JSON.stringify({ action: 'read_login', code: '  ab12cd34  ' }) }), res);
    ok(res.statusCode === 200 && res.body.read === true && !!findCookie(res, 'dot_team_read'), 'read_login code with surrounding whitespace is trimmed and accepted');
    ok(tvCookie && /Max-Age=34560000/.test(tvCookie.full) && /HttpOnly/.test(tvCookie.full) && /Secure/.test(tvCookie.full) && /SameSite=Strict/.test(tvCookie.full),
      'TV read Set-Cookie: dot_team_read Max-Age=34560000 + HttpOnly + Secure + SameSite=Strict');
    ok(I.verifySessionToken(tvCookie.value, GOOD_ENV.TEAM_READ_CODE, GOOD_ENV.SESSION_SECRET, I.READ_CONTEXT, Date.now()).ok === true,
      'TV read cookie verifies with TEAM_READ_CODE + SESSION_SECRET + read context');

    /* ── 8. session · 자동 연장 · 교체 무효 · logout ── */
    var oldCoachTok = coachCookie.value;
    await new Promise(function (r) { setTimeout(r, 5); });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + oldCoachTok }, body: JSON.stringify({ action: 'session' }) }), res);
    var renewedCoach = findCookie(res, 'dot_coach_session');
    ok(res.body.authenticated === true && res.body.coach === true && renewedCoach && renewedCoach.value !== oldCoachTok,
      'session with valid coach cookie → coach:true + renewed token (sliding renewal)');
    ok(renewedCoach && /Max-Age=34560000/.test(renewedCoach.full) &&
      I.verifySessionToken(renewedCoach.value, GOOD_ENV.COACH_EDIT_PIN, GOOD_ENV.SESSION_SECRET, I.COACH_CONTEXT, Date.now()).ok === true,
      'renewed coach cookie verifies and keeps 400-day Max-Age');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.body.authenticated === true && res.body.read === true && res.body.coach === false && !!findCookie(res, 'dot_team_read'),
      'session with TV read cookie → read:true, coach:false, renewed dot_team_read');

    // /care 쿠키는 /team 세션으로 전혀 인정되지 않는다 (같은 PIN 이라도)
    window.process.env = GOOD_ENV;
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + careTok.token }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 200 && res.body.authenticated === false && res.body.coach === false && res.body.read === false,
      'a valid dot_care_session never authenticates /api/team (domain separation)', res.body);
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + careTok.token }, url: '/api/team' }), res);
    ok(res.statusCode === 401, 'GET /api/team with only dot_care_session → 401');

    // PIN 교체·코드 교체·SECRET 교체 즉시 무효
    window.process.env = Object.assign({}, GOOD_ENV, { COACH_EDIT_PIN: 'changed-pin-9999' });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.body.authenticated === false && res.body.coach === false, 'after COACH_EDIT_PIN change: existing coach cookie invalid');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.body.authenticated === true && res.body.read === true && res.body.coach === false,
      'COACH_EDIT_PIN change does not invalidate the separate TV read cookie');
    window.process.env = Object.assign({}, GOOD_ENV, { TEAM_READ_CODE: 'ZZ99ZZ99' });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.body.authenticated === false && res.body.read === false, 'after TEAM_READ_CODE change: existing TV read cookie invalid immediately');
    window.process.env = Object.assign({}, GOOD_ENV, { SESSION_SECRET: SECRET_B });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.body.authenticated === false && res.body.coach === false, 'after SESSION_SECRET change: existing coach cookie invalid immediately');
    window.process.env = GOOD_ENV;

    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value + '; dot_team_read=' + tvCookie.value }, body: JSON.stringify({ action: 'logout' }) }), res);
    var logoutCookies = setCookies(res);
    ok(res.statusCode === 200 && logoutCookies.some(function (c) { return /^dot_coach_session=;/.test(c) && /Max-Age=0/.test(c); }) &&
      logoutCookies.some(function (c) { return /^dot_team_read=;/.test(c) && /Max-Age=0/.test(c); }),
      'logout clears both dot_coach_session and dot_team_read (Max-Age=0)', logoutCookies);

    // GET logout 차단 — GET ?action=logout 은 405, 쿠키를 지우지 않는다
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', url: '/api/team?action=logout', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value } }), res);
    ok(res.statusCode === 405 && res.body.error === 'method_not_allowed' && setCookies(res).length === 0,
      'GET /api/team?action=logout → 405 method_not_allowed and no cookie changes (logout is POST only)', [res.statusCode, res.body]);
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', url: '/api/team?action=login', headers: { host: 'dayoftraining.vercel.app' } }), res);
    ok(res.statusCode === 405 && res.body.error === 'method_not_allowed', 'GET /api/team?action=login → 405 (actions only via POST)');

    /* ── 9. GET — 인증·만료·업스트림 ── */
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app' }, url: '/api/team' }), res);
    ok(res.statusCode === 401 && res.body.error === 'unauthorized', 'GET without cookie → 401');
    ok(res.headers['x-robots-tag'] === 'noindex, nofollow' && /no-store/.test(res.headers['cache-control'] || '') && res.headers['access-control-allow-origin'] === undefined,
      '401 response: X-Robots-Tag + no-store + no CORS');

    // TV read cookie 로 GET → 200 + 자동 연장 + expiresAt (오늘 23:30 수업 → 다음날 00:20 KST)
    var upTeam = teamRecord({ updatedAt: new Date().toISOString() });
    var expectedExp = kstExpiryIso(upTeam.date, upTeam.classTime);
    var calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: true, team: upTeam, expired: false } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, url: '/api/team' }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.ok === true && res.body.expired === false && res.body.team && res.body.team.teamSize === 3 && res.body.team.teams.length === 3,
      'GET with TV read cookie → 200 { ok, expired:false, expiresAt, team }', [res.statusCode, res.body]);
    ok(res.body.expiresAt === expectedExp && expectedExp === kstExpiryIso(upTeam.date, '23:30'),
      'GET response includes expiresAt = date + classTime(KST) + 50m (ISO)', [res.body.expiresAt, expectedExp]);
    var gUrl = new URL(calls[0].url);
    ok(gUrl.searchParams.get('mode') === 'team' && gUrl.searchParams.get('secret') === GOOD_ENV.RECORDS_API_SECRET,
      'GET calls Apps Script mode=team with secret');
    ok(/dot_team_read=/.test((findCookie(res, 'dot_team_read') || {}).full || '') && /Max-Age=34560000/.test(findCookie(res, 'dot_team_read').full),
      'GET with TV read cookie renews dot_team_read (sliding renewal)');
    ok(res.headers['x-robots-tag'] === 'noindex, nofollow' && /no-store/.test(res.headers['cache-control'] || ''), 'GET headers: X-Robots-Tag + Cache-Control no-store');
    ok(JSON.stringify(res.body).indexOf(GOOD_ENV.RECORDS_API_SECRET) < 0, 'response never contains API secret');

    // 코치 쿠키로 GET → 200 + 갱신
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: true, team: upTeam } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value }, url: '/api/team' }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.expired === false && !!findCookie(res, 'dot_coach_session') && res.body.expiresAt === expectedExp,
      'GET with coach cookie → 200 + coach cookie renewal + expiresAt');

    // 수업 시작 + 50분 만료 (2020-01-01 18:30 수업 · expiresAt <= now) → expired:true
    var oldTeam = teamRecord({ date: '2020-01-01', classTime: '18:30', updatedAt: new Date().toISOString() });
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: true, team: oldTeam } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, url: '/api/team' }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.expired === true && res.body.team === null && res.body.expiresAt === '2020-01-01T10:20:00.000Z',
      'past class slot (even with fresh updatedAt) → TV read cookie gets expired:true + team:null + expiresAt', [res.body.expired, res.body.team, res.body.expiresAt]);
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: true, team: oldTeam } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value }, url: '/api/team' }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.expired === true && res.body.team && res.body.team.version === 1,
      'past class slot → coach cookie still gets expired:true + team (version kept for /team save)', res.body);
    // 레거시(슬롯 없음) 레코드: updatedAt + 90분 으로 판단 — 91분 전이면 만료
    var legacyOld = teamRecord({ date: '', classTime: '', updatedAt: new Date(Date.now() - 91 * 60000).toISOString() });
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: true, team: legacyOld } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, url: '/api/team' }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.expired === true && res.body.team === null, 'legacy record 91m old (no slot) → expired:true, team:null');
    var legacyFresh = teamRecord({ date: '', classTime: '', updatedAt: new Date(Date.now() - 10 * 60000).toISOString() });
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: true, team: legacyFresh } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, url: '/api/team' }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.expired === false && res.body.team && res.body.expiresAt === new Date(Date.parse(legacyFresh.updatedAt) + 90 * 60000).toISOString(),
      'legacy record 10m old (no slot) → not expired, expiresAt = updatedAt + 90m');
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: false, team: null } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, url: '/api/team' }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.expired === true && res.body.team === null && res.body.expiresAt === null, 'no team saved → expired:true, expiresAt:null, team:null');

    // 업스트림 unauthorized → 502 (시크릿 노출 없음)
    calls = mockFetch(function () { return { ok: true, payload: { ok: false, error: 'unauthorized', message: 'secret 이 일치하지 않습니다.' } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, url: '/api/team' }), res);
    restoreFetch();
    ok(res.statusCode === 502 && res.body.error === 'upstream_unauthorized' && JSON.stringify(res.body).indexOf(GOOD_ENV.RECORDS_API_SECRET) < 0,
      'upstream unauthorized (API_SECRET fail-closed) → 502 without leaking secret');

    /* ── 10. save — 읽기 전용 쿠키 차단 · 검증 · 409 ── */
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수']], version: 1 }) }), res);
    ok(res.statusCode === 401, 'save without cookie → 401');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수']], version: 1 }) }), res);
    ok(res.statusCode === 403 && res.body.error === 'forbidden', 'save with TV read-only cookie → 403 forbidden');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + careTok.token }, body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수']], version: 1 }) }), res);
    ok(res.statusCode === 401, 'save with only dot_care_session → 401');

    // 검증 실패 → 업스트림 호출 없음
    calls = mockFetch(function () { return { ok: true, payload: { ok: true } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value }, body: JSON.stringify({ action: 'save', teamSize: 9, teams: [['민수']], version: 1 }) }), res);
    restoreFetch();
    ok(res.statusCode === 400 && res.body.field === 'teamSize' && calls.length === 0, 'save invalid teamSize → 400 without upstream call');
    ok(/Max-Age=34560000/.test((findCookie(res, 'dot_coach_session') || {}).full || ''), 'save 400 response still renews 400-day coach cookie');

    // M4: 전화번호 이름 → 400 (업스트림 호출 없음)
    calls = mockFetch(function () { return { ok: true, payload: { ok: true } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value }, body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수', '010-1234-5678']], version: 1 }) }), res);
    restoreFetch();
    ok(res.statusCode === 400 && res.body.field === 'teams' && /전화번호/.test(res.body.message) && calls.length === 0,
      'save with phone-number name → 400 with clear message, no upstream call', [res.statusCode, res.body]);

    // Origin 다른 save → 403, 업스트림 호출 없음
    calls = mockFetch(function () { return { ok: true, payload: { ok: true } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', origin: 'https://evil.example', cookie: 'dot_coach_session=' + renewedCoach.value }, body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수']], version: 1 }) }), res);
    restoreFetch();
    ok(res.statusCode === 403 && res.body.error === 'bad_origin' && calls.length === 0, 'cross-origin save → 403 bad_origin without upstream call');

    // 정상 저장 + 멱등/version 전달 + duplicates
    calls = mockFetch(function () {
      return { ok: true, payload: { ok: true, mode: 'team', created: false, team: teamRecord({ version: 2, updatedAt: new Date().toISOString() }), duplicates: ['민수'] } };
    });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value },
      body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수', '지연'], ['민수', '태호']], classTime: '18:30', version: 1, updatedBy: 'coach' })
    }), res);
    restoreFetch();
    var sentBody = JSON.parse(calls[0].init.body);
    ok(res.statusCode === 200 && res.body.ok === true && res.body.team.version === 2 && res.body.expired === false && JSON.stringify(res.body.duplicates) === JSON.stringify(['민수']),
      'save → 200 with updated team + duplicates flag', [res.statusCode, res.body]);
    ok(res.body.expiresAt === expectedExp, 'save response includes expiresAt = date + classTime(KST) + 50m', [res.body.expiresAt, expectedExp]);
    ok(sentBody.action === 'save_team' && sentBody.teamSize === 3 && sentBody.classTime === '18:30' && sentBody.version === 1 &&
      sentBody.teams.length === 2 && sentBody.updatedBy === 'coach', 'save forwards action=save_team + validated fields', sentBody);
    ok(!('zones' in sentBody), 'save without zones forwards no zones key to Apps Script');

    // zones 포함 저장 → 업스트림에 정규화된 zones 전달 + 응답에 zones 유지 (v1.13.0)
    var callsZ = mockFetch(function () {
      return { ok: true, payload: { ok: true, mode: 'team', created: false, team: teamRecord({ version: 2, updatedAt: new Date().toISOString(), zones: { enabled: true, count: 2, labels: { '1': '로잉' }, assign: ['1', '2'] } }), duplicates: [] } };
    });
    var resZ = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value },
      body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수', '지연'], ['민수', '태호']], classTime: '18:30', version: 1,
        zones: { enabled: true, count: 2, labels: { '1': '로잉', '2': '2' }, assign: ['1', '2', '2'] } })
    }), resZ);
    restoreFetch();
    var sentZones = JSON.parse(callsZ[0].init.body).zones;
    ok(sentZones && sentZones.enabled === true && sentZones.count === 2 && sentZones.labels['1'] === '로잉' && !('2' in sentZones.labels)
      && JSON.stringify(sentZones.assign) === JSON.stringify(['1', '2']), 'save forwards normalized zones (assign = saved team count)', sentZones);
    ok(resZ.statusCode === 200 && resZ.body.team && resZ.body.team.zones && resZ.body.team.zones.labels['1'] === '로잉',
      'save response carries team.zones', resZ.body && resZ.body.team && resZ.body.team.zones);

    // 잘못된 zones → 400 · 업스트림 호출 없음
    var callsBad = mockFetch(function () { return { ok: true, payload: { ok: true } }; });
    var resBad = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value },
      body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수']], classTime: '18:30', version: 1, zones: { enabled: true, count: 9 } })
    }), resBad);
    restoreFetch();
    ok(resBad.statusCode === 400 && resBad.body.field === 'zones' && callsBad.length === 0, 'save with invalid zones → 400 field=zones, no upstream call', [resBad.statusCode, resBad.body]);
    ok(/Max-Age=34560000/.test((findCookie(res, 'dot_coach_session') || {}).full || ''), 'save renews coach session cookie (sliding renewal)');
    ok(Array.isArray(res.body.warnings) && res.body.warnings.length === 0, 'save response always includes warnings[] (empty when upstream has none)', res.body.warnings);

    // M4: 업스트림 save_team 의 warnings(팀기록 시트 저장 실패 등)를 코치 화면까지 그대로 전달한다
    calls = mockFetch(function () {
      return { ok: true, payload: { ok: true, mode: 'team', created: false, team: teamRecord({ version: 2, updatedAt: new Date().toISOString() }), duplicates: [], warnings: ['팀기록 저장 실패: sheet busy'] } };
    });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value },
      body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수', '지연']], classTime: '18:30', version: 1 })
    }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.ok === true && Array.isArray(res.body.warnings) && res.body.warnings.length === 1 && res.body.warnings[0].indexOf('팀기록 저장 실패') >= 0,
      'M4: upstream save_team warnings are forwarded through /api/team to the coach UI', res.body.warnings);

    // 이미 끝난 슬롯을 저장하면 save 응답도 expired:true + expiresAt(과거)
    calls = mockFetch(function () {
      return { ok: true, payload: { ok: true, mode: 'team', created: false, team: teamRecord({ date: '2020-01-01', classTime: '18:30', version: 2 }), duplicates: [] } };
    });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value },
      body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수']], classTime: '18:30', version: 1 })
    }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.expired === true && res.body.expiresAt === '2020-01-01T10:20:00.000Z',
      'save for an already-ended slot → expired:true + past expiresAt (UI warns 이미 끝난 수업)', [res.body.expired, res.body.expiresAt]);

    // 409 version conflict
    calls = mockFetch(function () { return { ok: true, payload: { ok: false, error: 'conflict', message: '다른 기기에서 먼저 바꿨어요.' } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value },
      body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수']], classTime: '18:30', version: 1 })
    }), res);
    restoreFetch();
    ok(res.statusCode === 409 && res.body.error === 'conflict', 'upstream version mismatch → HTTP 409 conflict', [res.statusCode, res.body]);

    // XSS 성격의 이름은 일반 문자열로만 전달·반환된다 (JSON · textContent 렌더링은 페이지 테스트에서 확인)
    var xssName = '<img src=x onerror=alert(1)>';
    calls = mockFetch(function (u, init) {
      var body = JSON.parse(init.body);
      return { ok: true, payload: { ok: true, mode: 'team', team: teamRecord({ version: 2, teams: [body.teams] }), duplicates: [] } };
    });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value },
      body: JSON.stringify({ action: 'save', teamSize: 3, teams: [[xssName]], classTime: '18:30', version: 1 })
    }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.team.teams[0][0] === xssName &&
      res.headers['content-type'].indexOf('application/json') === 0, 'XSS-like name round-trips as plain JSON string (no HTML content-type)');

    // 지원하지 않는 메서드·action
    res = fakeRes();
    await handler(fakeReq({ method: 'DELETE', headers: { host: 'dayoftraining.vercel.app' } }), res);
    ok(res.statusCode === 405, 'DELETE → 405');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'nope' }) }), res);
    ok(res.statusCode === 400 && res.body.field === 'action', 'unknown action → 400');

    /* ── 10b. 시간대별 슬롯(v1.10.0) — 활성 슬롯(showFrom -10분 ~ expiresAt +50분) · nextSlot · 코치 전용 slots · delete_slot ── */
    function isoAgo(ms) { return new Date(Date.now() + ms).toISOString(); }
    function mkSlot(over) {
      var base = {
        classDate: I.kstDateStr(Date.now()), classTime: '18:30', teamSize: 3,
        teams: [['민수', '지연', '태호'], ['서연', '현우', '유진']],
        roster: ['민수', '지연', '태호', '서연', '현우', '유진'],
        updatedAt: new Date().toISOString(), updatedBy: 'coach', version: 1,
        showFrom: isoAgo(-5 * 60000), expiresAt: isoAgo(40 * 60000)
      };
      Object.keys(over || {}).forEach(function (k) { base[k] = over[k]; });
      return base;
    }
    var slot1830 = mkSlot({ classTime: '18:30', showFrom: isoAgo(-5 * 60000), expiresAt: isoAgo(40 * 60000), version: 2 });
    var slot1930 = mkSlot({ classTime: '19:30', teams: [['비밀명단', '둘째'], ['셋째']], roster: ['비밀명단', '둘째', '셋째'], showFrom: isoAgo(40 * 60000), expiresAt: isoAgo(100 * 60000), version: 1 });
    var slotPast = mkSlot({ classTime: '10:00', showFrom: isoAgo(-200 * 60000), expiresAt: isoAgo(-150 * 60000), teams: [['지난명단']], roster: ['지난명단'] });
    var slotsMap = {};
    slotsMap[I.slotKeyOf(slot1830.classDate, '18:30')] = slot1830;
    slotsMap[I.slotKeyOf(slot1930.classDate, '19:30')] = slot1930;
    slotsMap[I.slotKeyOf(slotPast.classDate, '10:00')] = slotPast;

    // helper 직접 검증 — v1.11.0: 만료 전(expiresAt > now) 슬롯 중 가장 빠른 수업 즉시 표시 · 19:20 → 19:30 바통 터치
    var bDate = '2026-12-30';
    var bs = {};
    bs[I.slotKeyOf(bDate, '18:30')] = I.pickSlotRecord({ classDate: bDate, classTime: '18:30', teamSize: 3, teams: [['가', '나', '다']], updatedAt: '2026-12-30T01:00:00.000Z', version: 1 });
    bs[I.slotKeyOf(bDate, '19:30')] = I.pickSlotRecord({ classDate: bDate, classTime: '19:30', teamSize: 3, teams: [['라', '마', '바']], updatedAt: '2026-12-30T01:00:00.000Z', version: 1 });
    eq([bs['2026-12-30 18:30'].showFrom, bs['2026-12-30 18:30'].expiresAt], ['2026-12-30T09:20:00.000Z', '2026-12-30T10:20:00.000Z'],
      'slot 18:30 → showFrom 18:20 KST (-10m) · expiresAt 19:20 KST (+50m)');
    eq([bs['2026-12-30 19:30'].showFrom, bs['2026-12-30 19:30'].expiresAt], ['2026-12-30T10:20:00.000Z', '2026-12-30T11:20:00.000Z'],
      'slot 19:30 → expiresAt 20:20 KST');
    var t1315 = Date.parse('2026-12-30T13:15:00+09:00');
    var t1819 = Date.parse('2026-12-30T18:19:59+09:00');
    var t1820 = Date.parse('2026-12-30T18:20:00+09:00');
    var t1919 = Date.parse('2026-12-30T19:19:59.999+09:00');
    var t1920 = Date.parse('2026-12-30T19:20:00+09:00');
    var t2020 = Date.parse('2026-12-30T20:20:00+09:00');
    ok(I.pickActiveSlot(bs, t1315).classTime === '18:30' && I.pickActiveSlot(bs, t1819).classTime === '18:30' &&
      I.pickActiveSlot(bs, t1820).classTime === '18:30' && I.pickActiveSlot(bs, t1919).classTime === '18:30',
      'v1.11.0 immediate display: 13:15 / 18:19 / 18:20 / 19:19:59.999 → active = earliest live slot 18:30 (no 10-min gate)');
    ok(I.pickActiveSlot(bs, t1920).classTime === '19:30' && I.pickActiveSlot(bs, t2020) === null,
      '19:20:00 (18:30 expires) → 19:30 team · 20:20:00 (both expired) → null');
    ok(I.pickNextSlot(bs, t1315).classTime === '19:30' && I.pickNextSlot(bs, t1819).classTime === '19:30' && I.pickNextSlot(bs, t1920) === null,
      'nextSlot = the live slot after the active one (19:30 until it becomes active, then null)');
    eq(I.nextSlotSummary(I.pickNextSlot(bs, t1315)), { classDate: bDate, classTime: '19:30', showFrom: '2026-12-30T10:20:00.000Z', expiresAt: '2026-12-30T11:20:00.000Z', teamCount: 1, memberCount: 3 },
      'nextSlot summary has classDate/classTime/showFrom/expiresAt/teamCount/memberCount and NO names');
    ok(JSON.stringify(I.nextSlotSummary(I.pickNextSlot(bs, t1315))).indexOf('라') < 0 && JSON.stringify(I.nextSlotSummary(I.pickNextSlot(bs, t1315))).indexOf('마') < 0,
      'nextSlot summary never includes member names');

    // TV 읽기 쿠키 GET — 활성 슬롯만 team, slots·pairs 미포함, 다른 시간대 명단 미노출
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: true, slots: slotsMap, nextSlot: null, pairs: [{ a: '비밀명단', b: '둘째', count: 5 }] } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, url: '/api/team' }), res);
    restoreFetch();
    var tvBody = JSON.stringify(res.body);
    ok(res.statusCode === 200 && res.body.expired === false && res.body.team && res.body.team.classTime === '18:30' && res.body.team.version === 2 &&
      res.body.expiresAt === slot1830.expiresAt, 'GET slots (TV read cookie): active slot 18:30 returned as team + expiresAt', res.body);
    ok(res.body.slots === undefined && res.body.pairs === undefined && tvBody.indexOf('비밀명단') < 0 && tvBody.indexOf('지난명단') < 0,
      'TV read cookie: no slots map · no pairs · other time-slot names (비밀명단/지난명단) never returned');
    ok(res.body.nextSlot && res.body.nextSlot.classTime === '19:30' && res.body.nextSlot.teamCount === 2 && res.body.nextSlot.memberCount === 3 &&
      tvBody.indexOf('둘째') < 0 && tvBody.indexOf('셋째') < 0, 'TV read cookie: nextSlot summary 19:30 (2팀·3명) with no names', res.body.nextSlot);
    ok(calls.length === 1 && /[?&]forTv=1(&|$)/.test(calls[0].url),
      'L1: TV read-cookie GET forwards forTv=1 to Apps Script so it skips the 팀기록 read', calls[0] && calls[0].url);

    // 코치 쿠키 GET — slots 전체(만료 슬롯 제외) + 활성 + nextSlot + pairs(코치 전용 · 정리됨)
    var rawPairs = [
      { a: '가온', b: '나래', count: 3 },
      { a: '민수 A', b: '지연', count: 5 },
      { a: '가온', b: '다온', count: 1 },
      { a: 'x', b: 'x', count: 4 },
      { a: '', b: '나래', count: 2 },
      { a: 'L', b: 'R', count: '4' }
    ];
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: true, slots: slotsMap, nextSlot: null, pairs: rawPairs } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value }, url: '/api/team' }), res);
    restoreFetch();
    var coachKeys = Object.keys(res.body.slots || {});
    ok(calls.length === 1 && !/[?&]forTv=/.test(calls[0].url),
      'L1: coach GET does not send forTv (upstream still returns pairs for /team)', calls[0] && calls[0].url);
    ok(res.statusCode === 200 && coachKeys.length === 3 && res.body.slots[I.slotKeyOf(slot1830.classDate, '18:30')] && res.body.slots[I.slotKeyOf(slot1930.classDate, '19:30')] &&
      !!res.body.slots[I.slotKeyOf(slotPast.classDate, '10:00')], 'GET slots (coach cookie): slots include live 18:30 + 19:30 and expired 10:00 (past slot restore)', coachKeys);
    ok(res.body.team && res.body.team.classTime === '18:30' && res.body.nextSlot && res.body.nextSlot.classTime === '19:30' && res.body.expired === false,
      'coach GET slots: team = active 18:30 + nextSlot 19:30');
    eq(res.body.pairs, [{ a: '가온', b: '나래', count: 3 }, { a: 'L', b: 'R', count: 4 }],
      'coach GET pairs (v1.11.0): normalized { a, b, count>=2 } — drops count<2 · blank · a==b · dup-suffix (민수 A)');
    ok(I.PAIRS_MAX === 100 && I.normalizePairs(new Array(150).fill(0).map(function (v, i) { return { a: 'p' + i, b: 'q' + i, count: 2 }; })).length === 100,
      'pairs cap is 100 (PAIRS_MAX)');

    // 만료 전이면 "미래 수업"이어도 지금 바로 활성 팀(v1.11.0 — 10분 전 제한 없음) → team 반환 · nextSlot 없음
    var futureOnly = {};
    futureOnly[I.slotKeyOf(slot1930.classDate, '19:30')] = mkSlot({ classTime: '19:30', showFrom: isoAgo(30 * 60000), expiresAt: isoAgo(90 * 60000) });
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: true, slots: futureOnly, nextSlot: null } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, url: '/api/team' }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.expired === false && res.body.team && res.body.team.classTime === '19:30' && res.body.nextSlot === null && res.body.slots === undefined,
      'single live slot (even starting later) → TV immediately gets it as team · expired false · nextSlot null · no slots map', res.body);

    // 모두 만료 → team null · expired true · nextSlot null
    var expiredOnly = {};
    expiredOnly[I.slotKeyOf(slotPast.classDate, '10:00')] = slotPast;
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', exists: true, slots: expiredOnly, nextSlot: null } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, url: '/api/team' }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.expired === true && res.body.team === null && res.body.nextSlot === null,
      'all slots expired: team null · expired true · nextSlot null (TV empty screen)', res.body);

    // save — 슬롯 응답(slots · pairs 포함) 그대로 전달
    calls = mockFetch(function () {
      return { ok: true, payload: { ok: true, mode: 'team', created: true, team: slot1930, duplicates: [], slots: slotsMap, expired: false, pairs: [{ a: '가온', b: '나래', count: 2 }] } };
    });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value },
      body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['비밀명단', '둘째'], ['셋째']], classTime: '19:30', date: slot1930.classDate, version: 0 })
    }), res);
    restoreFetch();
    var sentSlotSave = JSON.parse(calls[0].init.body);
    ok(res.statusCode === 200 && res.body.ok === true && res.body.team.classTime === '19:30' && res.body.team.version === 1 &&
      Object.keys(res.body.slots || {}).length === 2 && res.body.slots[I.slotKeyOf(slot1830.classDate, '18:30')],
      'save slot 19:30 → response carries saved slot + coach slots map (18:30 kept)', [res.statusCode, res.body && Object.keys(res.body.slots || {})]);
    ok(sentSlotSave.action === 'save_team' && sentSlotSave.classTime === '19:30' && sentSlotSave.date === slot1930.classDate && sentSlotSave.version === 0,
      'save forwards action=save_team + classTime + date + version to Apps Script', sentSlotSave);
    eq(res.body.pairs, [{ a: '가온', b: '나래', count: 2 }], 'save response carries refreshed pairs for the coach UI');

    // classTime 필수
    var noCt = I.validateTeamSave({ teamSize: 3, teams: [['민수']], version: 0 });
    ok(noCt.ok === false && noCt.field === 'classTime', 'save without classTime → 400 field classTime (수업 시간 필요)', noCt);
    calls = mockFetch(function () { return { ok: true, payload: { ok: true } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value }, body: JSON.stringify({ action: 'save', teamSize: 3, teams: [['민수']], version: 0 }) }), res);
    restoreFetch();
    ok(res.statusCode === 400 && res.body.field === 'classTime' && calls.length === 0, 'save without classTime → 400 without upstream call');

    // delete_slot — 코치 전용 · 업스트림에는 save_team + deleteSlot:true 로 위임(lead.gs 화이트리스트 유지)
    var remaining = {};
    remaining[I.slotKeyOf(slot1830.classDate, '18:30')] = slot1830;
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'delete_slot', classTime: '19:30' }) }), res);
    ok(res.statusCode === 401, 'delete_slot without cookie → 401');
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, body: JSON.stringify({ action: 'delete_slot', classTime: '19:30' }) }), res);
    ok(res.statusCode === 403 && res.body.error === 'forbidden', 'delete_slot with TV read-only cookie → 403 forbidden');
    calls = mockFetch(function () { return { ok: true, payload: { ok: true } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value }, body: JSON.stringify({ action: 'delete_slot', classTime: '25:99' }) }), res);
    restoreFetch();
    ok(res.statusCode === 400 && res.body.field === 'classTime' && calls.length === 0, 'delete_slot invalid classTime → 400 without upstream call');
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'team', deleted: true, slots: remaining } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value }, body: JSON.stringify({ action: 'delete_slot', classTime: '19:30', date: slot1930.classDate }) }), res);
    restoreFetch();
    var sentDel = JSON.parse(calls[0].init.body);
    ok(res.statusCode === 200 && res.body.ok === true && res.body.deleted === true && Object.keys(res.body.slots || {}).length === 1 && res.body.slots[I.slotKeyOf(slot1830.classDate, '18:30')],
      'delete_slot 19:30 → deleted:true + remaining slots keeps 18:30', [res.statusCode, res.body]);
    ok(sentDel.action === 'save_team' && sentDel.deleteSlot === true && sentDel.classTime === '19:30' && sentDel.date === slot1930.classDate,
      'delete_slot upstream call = save_team + deleteSlot:true (lead.gs whitelist unchanged)', sentDel);
    ok(/Max-Age=34560000/.test((findCookie(res, 'dot_coach_session') || {}).full || ''), 'delete_slot renews coach cookie');

    /* ── 11. 📷 캡처로 이름 채우기 (extract_names → Gemini 비전 · 이미지 저장 없음) ── */
    function geminiOk(names) {
      return { status: 200, payload: { candidates: [{ content: { parts: [{ text: JSON.stringify({ names: names }) }] } }] } };
    }
    var TINY_B64 = 'AAAA'; // 3 bytes decoded (valid base64)
    function ocrReq(extra) {
      return fakeReq(Object.assign({
        method: 'POST',
        headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value },
        body: JSON.stringify({ action: 'extract_names', imageBase64: TINY_B64, mimeType: 'image/jpeg' })
      }, extra || {}));
    }
    ok(I.GEMINI_MODEL_PRIMARY === 'gemini-3.5-flash-lite' && I.GEMINI_MODEL_FALLBACK === 'gemini-3.1-flash-lite' &&
      I.GEMINI_TIMEOUT_MS === 20000 && I.OCR_MAX_IMAGE_BYTES === 4 * 1024 * 1024 &&
      JSON.stringify(I.OCR_MIME_TYPES) === JSON.stringify(['image/jpeg', 'image/png', 'image/webp']),
      'OCR constants: models 3.5-flash-lite → 3.1-flash-lite · 20s timeout · 4MB · jpeg/png/webp');

    // 미인증 401 · TV 읽기 전용 쿠키 403
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'extract_names', imageBase64: TINY_B64, mimeType: 'image/jpeg' }) }), res);
    ok(res.statusCode === 401 && res.body.error === 'unauthorized', 'extract_names without cookie → 401', [res.statusCode, res.body]);
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, body: JSON.stringify({ action: 'extract_names', imageBase64: TINY_B64, mimeType: 'image/jpeg' }) }), res);
    ok(res.statusCode === 403 && res.body.error === 'forbidden', 'extract_names with TV read-only cookie → 403 forbidden', [res.statusCode, res.body]);

    // 잘못된 Origin → 403 bad_origin, Gemini 호출 없음
    calls = mockFetch(function () { return geminiOk(['민수']); });
    res = fakeRes();
    await handler(ocrReq({ headers: { host: 'dayoftraining.vercel.app', origin: 'https://evil.example', cookie: 'dot_coach_session=' + renewedCoach.value } }), res);
    restoreFetch();
    ok(res.statusCode === 403 && res.body.error === 'bad_origin' && calls.length === 0, 'extract_names cross-origin → 403 bad_origin without Gemini call', [res.statusCode, res.body]);

    // 허용 외 mimeType 400 · 빈/잘못된 base64 400 (Gemini 호출 없음)
    calls = mockFetch(function () { return geminiOk(['민수']); });
    res = fakeRes();
    await handler(ocrReq({ body: JSON.stringify({ action: 'extract_names', imageBase64: TINY_B64, mimeType: 'image/gif' }) }), res);
    ok(res.statusCode === 400 && res.body.field === 'mimeType' && calls.length === 0, 'extract_names unsupported mimeType image/gif → 400 without Gemini call', [res.statusCode, res.body]);
    res = fakeRes();
    await handler(ocrReq({ body: JSON.stringify({ action: 'extract_names', imageBase64: '', mimeType: 'image/png' }) }), res);
    ok(res.statusCode === 400 && res.body.field === 'imageBase64', 'extract_names empty imageBase64 → 400');
    res = fakeRes();
    await handler(ocrReq({ body: JSON.stringify({ action: 'extract_names', imageBase64: '!!!!notbase64', mimeType: 'image/jpeg' }) }), res);
    ok(res.statusCode === 400 && res.body.field === 'imageBase64' && calls.length === 0, 'extract_names malformed base64 → 400 without Gemini call');
    restoreFetch();

    // 과대 payload: 디코딩 4MB 초과 → 413 (Gemini 호출 없음)
    var bigB64 = 'A'.repeat(Math.ceil((I.OCR_MAX_IMAGE_BYTES + 1) / 3) * 4);
    calls = mockFetch(function () { return geminiOk(['민수']); });
    res = fakeRes();
    await handler(ocrReq({ body: JSON.stringify({ action: 'extract_names', imageBase64: bigB64, mimeType: 'image/jpeg' }) }), res);
    restoreFetch();
    ok(res.statusCode === 413 && (res.body.error === 'payload_too_large' || res.body.error === 'too_large') && calls.length === 0,
      'extract_names decoded image over 4MB → 413 payload_too_large without Gemini call', [res.statusCode, res.body]);
    ok(I.validateExtractNamesInput({ mimeType: 'image/webp', imageBase64: TINY_B64 }).ok === true &&
      I.validateExtractNamesInput({ mimeType: 'IMAGE/PNG', imageBase64: 'data:image/png;base64,' + TINY_B64 }).mimeType === 'image/png',
      'validateExtractNamesInput accepts webp + uppercase mime + data: URL prefix');

    // GEMINI_API_KEY 미설정 → 503 not_configured
    window.process.env = Object.assign({}, GOOD_ENV, { GEMINI_API_KEY: '' });
    calls = mockFetch(function () { return geminiOk(['민수']); });
    res = fakeRes();
    await handler(ocrReq(), res);
    restoreFetch();
    ok(res.statusCode === 503 && res.body.error === 'not_configured' && /캡처 인식 설정이 아직 안 돼 있어요/.test(res.body.message) && calls.length === 0,
      'extract_names without GEMINI_API_KEY → 503 not_configured (캡처 인식 설정이 아직 안 돼 있어요)', [res.statusCode, res.body]);
    window.process.env = GOOD_ENV;

    // 정상 응답 (mock Gemini): 헤더 x-goog-api-key · URL 쿼리에 키 없음 · JSON 응답 형식
    calls = mockFetch(function () { return geminiOk(['김민수', '이지연', '박태호']); });
    res = fakeRes();
    await handler(ocrReq(), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.ok === true && JSON.stringify(res.body.names) === JSON.stringify(['김민수', '이지연', '박태호']),
      'extract_names normal → 200 { ok:true, names:[김민수,이지연,박태호] }', [res.statusCode, res.body]);
    ok(calls.length === 1 && calls[0].url === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      'primary call = gemini-3.5-flash-lite generateContent endpoint', calls[0] && calls[0].url);
    ok(calls[0].url.indexOf('key=') < 0 && calls[0].url.indexOf(GOOD_ENV.GEMINI_API_KEY) < 0, 'API key is NOT in the URL (no ?key=)');
    ok(calls[0].init.headers['x-goog-api-key'] === GOOD_ENV.GEMINI_API_KEY, 'API key sent in x-goog-api-key header');
    ok(!!calls[0].init.signal, 'Gemini fetch carries an AbortController signal (20s timeout)');
    var gBody = JSON.parse(calls[0].init.body);
    var gParts = gBody.contents[0].parts;
    ok(gBody.generationConfig && gBody.generationConfig.responseMimeType === 'application/json' &&
      gParts[1].inlineData && gParts[1].inlineData.mimeType === 'image/jpeg' && gParts[1].inlineData.data === TINY_B64,
      'Gemini request: generationConfig.responseMimeType=application/json + inlineData{mimeType,data}', gBody.generationConfig);
    ok(/수강 회원의 이름만/.test(gParts[0].text) && /전화번호/.test(gParts[0].text) && /출석/.test(gParts[0].text) &&
      /배지/.test(gParts[0].text) && /무제한/.test(gParts[0].text) && /"names"/.test(gParts[0].text),
      'prompt: member names only · ignore phone/badges/UI labels · respond as {"names":[…]}');
    ok(JSON.stringify(res.body).indexOf(GOOD_ENV.GEMINI_API_KEY) < 0 && res.headers['x-robots-tag'] === 'noindex, nofollow' &&
      /no-store/.test(res.headers['cache-control'] || ''), 'extract_names response has no API key + no-store/noindex headers');
    ok(/Max-Age=34560000/.test((findCookie(res, 'dot_coach_session') || {}).full || ''), 'extract_names renews 400-day coach cookie');

    // 서버 후처리: 전화번호·숫자·시각·배지·UI 금지어 제거 + 중복 제거 + 최대 30명
    var dirtyResp = [' 김민수 ', '010-1234-5678', '출석', '결석', '예약', '취소', '18:30', '2026-12-30', '무제한', '드랍인',
      '김민수', '', '   ', '12345', '코치', '박태호', '01012345678', '남', '여', '대표', '월요일', '체험', '3,000원'];
    calls = mockFetch(function () { return geminiOk(dirtyResp); });
    res = fakeRes();
    await handler(ocrReq(), res);
    restoreFetch();
    ok(res.statusCode === 200 && JSON.stringify(res.body.names) === JSON.stringify(['김민수', '박태호']),
      'server post-filter: drops phones/digits/times/dates/badges/UI words, trims, dedupes → [김민수,박태호]', res.body);
    ok(JSON.stringify(I.sanitizeExtractedNames({ names: ['민수', '지연'] })) === JSON.stringify(['민수', '지연']) &&
      JSON.stringify(I.sanitizeExtractedNames(['1. 서연', '• 현우'])) === JSON.stringify(['서연', '현우']) &&
      I.sanitizeExtractedNames(null).length === 0 && I.sanitizeExtractedNames({ nope: 1 }).length === 0,
      'sanitizeExtractedNames: strips list bullets/numbers, accepts {names}, rejects non-lists');
    var manyNames = [];
    for (var mn = 0; mn < 40; mn++) manyNames.push('이름' + String.fromCharCode(0xAC00 + mn));
    ok(I.sanitizeExtractedNames(manyNames).length === 30 && I.OCR_MAX_NAMES === 30, 'sanitizeExtractedNames caps at 30 names');

    // 1순위 429 → 3.1-flash-lite 1회 폴백
    calls = mockFetch(function (u, init, idx) {
      if (idx === 1) return { status: 429, payload: { error: { message: 'quota exceeded key=' + GOOD_ENV.GEMINI_API_KEY } } };
      return geminiOk(['지연']);
    });
    res = fakeRes();
    await handler(ocrReq(), res);
    restoreFetch();
    ok(res.statusCode === 200 && JSON.stringify(res.body.names) === JSON.stringify(['지연']) && calls.length === 2,
      'primary 429 → single fallback call returns names', [res.statusCode, res.body, calls.length]);
    ok(calls.length === 2 && calls[1].url === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent' &&
      calls[1].init.headers['x-goog-api-key'] === GOOD_ENV.GEMINI_API_KEY,
      'fallback call targets gemini-3.1-flash-lite with x-goog-api-key header');

    // 503 · 404 도 폴백
    calls = mockFetch(function (u, init, idx) {
      if (idx === 1) return { status: 503, payload: { error: { message: 'overloaded' } } };
      return geminiOk(['태호']);
    });
    res = fakeRes();
    await handler(ocrReq(), res);
    restoreFetch();
    ok(res.statusCode === 200 && JSON.stringify(res.body.names) === JSON.stringify(['태호']) && calls.length === 2, 'primary 503 → fallback works');
    calls = mockFetch(function (u, init, idx) {
      if (idx === 1) return { status: 404, payload: { error: { message: 'model not found' } } };
      return geminiOk(['서연']);
    });
    res = fakeRes();
    await handler(ocrReq(), res);
    restoreFetch();
    ok(res.statusCode === 200 && JSON.stringify(res.body.names) === JSON.stringify(['서연']) && calls.length === 2, 'primary 404 → fallback works');

    // 둘 다 실패 → 502, 원문 바디·키 노출 없음
    calls = mockFetch(function () { return { status: 503, payload: { error: { message: 'down secret=' + GOOD_ENV.GEMINI_API_KEY } } }; });
    res = fakeRes();
    await handler(ocrReq(), res);
    restoreFetch();
    ok(res.statusCode === 502 && res.body.error === 'gemini_error' && calls.length === 2 &&
      JSON.stringify(res.body).indexOf(GOOD_ENV.GEMINI_API_KEY) < 0 && JSON.stringify(res.body).indexOf('down secret') < 0,
      'both models unavailable → 502 gemini_error (2 calls) without leaking upstream body/key', [res.statusCode, res.body]);

    // 재시도 대상 아닌 상태(400)는 폴백 없이 1회만 호출 후 502
    calls = mockFetch(function () { return { status: 400, payload: { error: { message: 'bad request ' + GOOD_ENV.GEMINI_API_KEY } } }; });
    res = fakeRes();
    await handler(ocrReq(), res);
    restoreFetch();
    ok(res.statusCode === 502 && res.body.error === 'gemini_error' && calls.length === 1 &&
      JSON.stringify(res.body).indexOf(GOOD_ENV.GEMINI_API_KEY) < 0,
      'primary 400 (not retriable) → single call + 502 without key leak', [res.statusCode, calls.length, res.body]);

    // 200 이지만 JSON 이 아닌 응답 → names:[] (오류 아님 · UI 는 "이름을 못 찾았어요")
    calls = mockFetch(function () { return { status: 200, payload: { candidates: [{ content: { parts: [{ text: '이름: 김민수' }] } }] } }; });
    res = fakeRes();
    await handler(ocrReq(), res);
    restoreFetch();
    ok(res.statusCode === 200 && JSON.stringify(res.body.names) === JSON.stringify([]), '200 with non-JSON model text → 200 names:[]', [res.statusCode, res.body]);

    // 업스트림 오류(abort) → 504/502 안전 메시지
    calls = mockFetch(function () { var e = new Error('aborted'); e.name = 'AbortError'; throw e; });
    res = fakeRes();
    await handler(ocrReq(), res);
    restoreFetch();
    ok(res.statusCode === 504 && res.body.error === 'gemini_timeout', 'aborted Gemini fetch → 504 gemini_timeout (20s timeout)', [res.statusCode, res.body]);

    /* ── 12. 바디코디 자동 명단 (load_roster → Open API 읽기 전용 GET 2종 병렬 · PII 제거) ── */
    var BC_KEY = 'test-bodycodi-key-xyz-987';
    var BC_ENV = Object.assign({}, GOOD_ENV, { BODYCODI_API_KEY: BC_KEY });
    var ROSTER_DATE = '2026-12-31';
    function rosterReq(extra) {
      return fakeReq(Object.assign({
        method: 'POST',
        headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_coach_session=' + renewedCoach.value },
        body: JSON.stringify({ action: 'load_roster', date: ROSTER_DATE, time: '10:00' })
      }, extra || {}));
    }
    ok(I.BODYCODI_BASE_URL === 'https://openapi.bodycodi.com/open-api/v1' && I.BODYCODI_TIMEOUT_MS === 8000,
      'Bodycodi constants: base URL + 8s timeout', [I.BODYCODI_BASE_URL, I.BODYCODI_TIMEOUT_MS]);
    var lvOk = I.validateLoadRosterInput({ date: '2026-12-31', time: '9:05' });
    ok(lvOk.ok === true && lvOk.date === '2026-12-31' && lvOk.time === '09:05' &&
      I.validateLoadRosterInput({ date: '2026-13-01', time: '10:00' }).field === 'date' &&
      I.validateLoadRosterInput({ date: '2026-12-31', time: '25:00' }).field === 'time',
      'validateLoadRosterInput: YYYY-MM-DD + zero-padded HH:MM, rejects bad date/time');

    // 순수 함수 — 수업 매칭(CLASS · KST HH:MM) · CANCELED 제외 · 네이버 CONFIRMED 합치기(중복 이름 제외 · headcount>1 · 체험) · PII 미포함
    var bcSchedules = [
      { scheduleId: 'S1', type: 'APPOINTMENT', title: 'PT', startAt: '2026-12-31T10:00:00+09:00', attendeeCount: 1, capacity: 1, attendees: [{ memberId: 'M0', name: '피티', status: 'RESERVED' }] },
      { scheduleId: 'S2', type: 'CLASS', title: '모닝 크로스핏', startAt: '2026-12-31T10:00:00+09:00', attendeeCount: 4, capacity: 12,
        attendees: [
          { memberId: 'M1', name: '김민수', status: 'ATTENDED' },
          { memberId: 'M2', name: '이지연', status: 'RESERVED' },
          { memberId: 'M3', name: '박취소', status: 'CANCELED' },
          { memberId: 'M4', name: '최대기', status: 'WAITING' }
        ] },
      { scheduleId: 'S3', type: 'CLASS', title: '다른 시간', startAt: '2026-12-31T18:30:00+09:00', attendeeCount: 1, capacity: 12, attendees: [{ memberId: 'M9', name: '저녁', status: 'RESERVED' }] }
    ];
    var bcBookings = [
      { bookingId: 'B1', scheduleId: 'S2', status: 'CONFIRMED', attendanceStatus: null, customerName: '김민수', customerPhone: '010-1111-2222', headcount: 1 }, // 회원 중복 이름 → 제외
      { bookingId: 'B2', scheduleId: 'S2', status: 'CONFIRMED', attendanceStatus: 'ATTENDED', customerName: '박민지', customerPhone: '010-3333-4444', headcount: 1 },
      { bookingId: 'B3', scheduleId: 'S2', status: 'CONFIRMED', attendanceStatus: null, customerName: '정두명', customerPhone: '010-5555-6666', headcount: 2 },
      { bookingId: 'B4', scheduleId: 'S2', status: 'CANCELED', attendanceStatus: null, customerName: '취소손님', customerPhone: '010-7777-8888', headcount: 1 },
      { bookingId: 'B5', scheduleId: 'S3', status: 'CONFIRMED', attendanceStatus: null, customerName: '다른수업', customerPhone: '010-9999-0000', headcount: 1 }
    ];
    var built = I.buildRosterFromBodycodi(bcSchedules, bcBookings, '2026-12-31', '10:00', '2026-12-31T01:00:00.000Z');
    ok(built.ok === true && built.found === true && built.title === '모닝 크로스핏' && built.capacity === 12 && built.headcount === 6 &&
      built.absentExcluded === 0 && built.fetchedAt === '2026-12-31T01:00:00.000Z', 'buildRoster: picks CLASS at KST 10:00 → title/capacity/headcount/absentExcluded/fetchedAt', built);
    var builtNames = built.members.map(function (m) { return m.name; });
    eq(builtNames, ['김민수', '이지연', '최대기', '박민지', '정두명', '정두명 외 1명'],
      'buildRoster: skips CANCELED, merges CONFIRMED naver bookings (dedupe by name, headcount>1 → 외 1명), ignores other schedule');
    ok(built.members[0].isTrial === false && built.members[2].status === 'WAITING' &&
      built.members[3].isTrial === true && built.members[3].status === 'ATTENDED' && built.members[4].isTrial === true && built.members[4].status === 'RESERVED',
      'buildRoster: member isTrial:false · naver-only isTrial:true (attendanceStatus → status, null → RESERVED)', built.members);
    var builtJson = JSON.stringify(built);
    ok(builtJson.indexOf('010-') < 0 && builtJson.indexOf('customerPhone') < 0 && builtJson.indexOf('memberId') < 0 &&
      builtJson.indexOf('bookingId') < 0 && builtJson.indexOf('partnerId') < 0 && builtJson.indexOf('scheduleId') < 0,
      'buildRoster strips all PII (phone/memberId/bookingId/partnerId/scheduleId never returned)', builtJson.slice(0, 200));
    var builtNone = I.buildRosterFromBodycodi(bcSchedules, bcBookings, '2026-12-31', '19:30');
    ok(builtNone.ok === true && builtNone.found === false && builtNone.headcount === 0 && builtNone.members.length === 0 && builtNone.title === '' &&
      builtNone.absentExcluded === 0, 'buildRoster: no CLASS at that time → found:false, empty members, absentExcluded:0');

    // 12-31 보강: 회원 ABSENT(윤주희) 제외 · 네이버 COMPLETED 인정(출석 체험 포함 · 결석 체험 박민지 제외) · CANCELED 예약(최아림) 제외
    var bcSchedulesEx = [
      { scheduleId: 'S2', type: 'CLASS', title: '모닝 크로스핏', startAt: '2026-12-31T10:00:00+09:00', attendeeCount: 4, capacity: 12,
        attendees: [
          { memberId: 'M1', name: '김민수', status: 'ATTENDED' },
          { memberId: 'M2', name: '이지연', status: 'RESERVED' },
          { memberId: 'M5', name: '윤주희', status: 'ABSENT' },
          { memberId: 'M3', name: '박취소', status: 'CANCELED' }
        ] }
    ];
    var bcBookingsEx = [
      { bookingId: 'B1', scheduleId: 'S2', status: 'CONFIRMED', attendanceStatus: 'RESERVED', customerName: '체험예약', customerPhone: '010-1111-0000', headcount: 1 },
      { bookingId: 'B2', scheduleId: 'S2', status: 'COMPLETED', attendanceStatus: 'ATTENDED', customerName: '체험출석', customerPhone: '010-2222-0000', headcount: 1 },
      { bookingId: 'B3', scheduleId: 'S2', status: 'COMPLETED', attendanceStatus: 'ABSENT', customerName: '박민지', customerPhone: '010-3333-0000', headcount: 1 },
      { bookingId: 'B4', scheduleId: 'S2', status: 'CANCELED', attendanceStatus: null, customerName: '최아림', customerPhone: '010-4444-0000', headcount: 1 },
      { bookingId: 'B5', scheduleId: 'S2', status: 'CONFIRMED', attendanceStatus: 'ABSENT', customerName: '결석예약', customerPhone: '010-5555-0000', headcount: 1 },
      { bookingId: 'B6', scheduleId: 'S2', status: 'COMPLETED', attendanceStatus: null, customerName: '완료무출결', customerPhone: '010-6666-0000', headcount: 1 }
    ];
    var builtEx = I.buildRosterFromBodycodi(bcSchedulesEx, bcBookingsEx, '2026-12-31', '10:00', '2026-12-31T01:00:00.000Z');
    var exNames = builtEx.members.map(function (m) { return m.name; });
    eq(exNames, ['김민수', '이지연', '체험예약', '체험출석', '완료무출결'],
      'buildRoster: member ATTENDED/RESERVED kept · member ABSENT(윤주희) excluded · naver CONFIRMED+RESERVED & COMPLETED+ATTENDED trials included · COMPLETED+ABSENT(박민지)·CANCELED(최아림)·attendanceStatus ABSENT excluded');
    ok(builtEx.members[0].status === 'ATTENDED' && builtEx.members[0].isTrial === false &&
      builtEx.members[1].status === 'RESERVED' && builtEx.members[1].isTrial === false &&
      builtEx.members[2].isTrial === true && builtEx.members[2].status === 'RESERVED' &&
      builtEx.members[3].isTrial === true && builtEx.members[3].status === 'ATTENDED' &&
      builtEx.members[4].isTrial === true && builtEx.members[4].status === 'RESERVED',
      'buildRoster: CONFIRMED+RESERVED & COMPLETED+ATTENDED naver trials → isTrial:true (COMPLETED keeps attendanceStatus, null → RESERVED)', builtEx.members);
    ok(builtEx.headcount === 5 && builtEx.absentExcluded === 3, 'buildRoster: absentExcluded counts member ABSENT(1) + naver ABSENT(2) = 3', [builtEx.headcount, builtEx.absentExcluded]);
    var exJson = JSON.stringify(builtEx);
    ok(exJson.indexOf('윤주희') < 0 && exJson.indexOf('박민지') < 0 && exJson.indexOf('최아림') < 0 && exJson.indexOf('결석예약') < 0 &&
      exJson.indexOf('010-') < 0 && exJson.indexOf('customerPhone') < 0 && exJson.indexOf('memberId') < 0 &&
      exJson.indexOf('bookingId') < 0 && exJson.indexOf('scheduleId') < 0,
      'buildRoster: excluded names never returned · PII still stripped', exJson.slice(0, 300));
    var builtKst = I.kstDateHmFromIso('2026-12-31T10:00:00+09:00');
    ok(builtKst && builtKst.date === '2026-12-31' && builtKst.hm === '10:00' && I.kstDateHmFromIso('not-a-date') === null,
      'kstDateHmFromIso: converts +09:00 startAt to KST date/HH:MM');

    // 인증: 미인증 401 · TV 읽기 전용 403 · cross-origin 403 bad_origin (호출 없음)
    window.process.env = BC_ENV;
    calls = mockFetch(function () { return { status: 200, payload: { data: [] } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'load_roster', date: ROSTER_DATE, time: '10:00' }) }), res);
    ok(res.statusCode === 401 && res.body.error === 'unauthorized' && calls.length === 0, 'load_roster without cookie → 401 (no Bodycodi call)', [res.statusCode, res.body]);
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_team_read=' + tvCookie.value }, body: JSON.stringify({ action: 'load_roster', date: ROSTER_DATE, time: '10:00' }) }), res);
    ok(res.statusCode === 403 && res.body.error === 'forbidden' && calls.length === 0, 'load_roster with TV read-only cookie → 403 forbidden (no Bodycodi call)', [res.statusCode, res.body]);
    res = fakeRes();
    await handler(rosterReq({ headers: { host: 'dayoftraining.vercel.app', origin: 'https://evil.example', cookie: 'dot_coach_session=' + renewedCoach.value } }), res);
    ok(res.statusCode === 403 && res.body.error === 'bad_origin' && calls.length === 0, 'load_roster cross-origin → 403 bad_origin without Bodycodi call', [res.statusCode, res.body]);
    res = fakeRes();
    await handler(rosterReq({ body: JSON.stringify({ action: 'load_roster', date: '2026-12-31', time: '99:99' }) }), res);
    ok(res.statusCode === 400 && res.body.field === 'time' && calls.length === 0, 'load_roster bad time → 400 field:time without Bodycodi call', [res.statusCode, res.body]);
    restoreFetch();

    // BODYCODI_API_KEY 미설정 → 503 not_configured
    window.process.env = Object.assign({}, GOOD_ENV, { BODYCODI_API_KEY: '' });
    calls = mockFetch(function () { return { status: 200, payload: { data: [] } }; });
    res = fakeRes();
    await handler(rosterReq(), res);
    restoreFetch();
    ok(res.statusCode === 503 && res.body.error === 'not_configured' && /바디코디/.test(res.body.message) && calls.length === 0,
      'load_roster without BODYCODI_API_KEY → 503 not_configured (no call)', [res.statusCode, res.body]);
    window.process.env = BC_ENV;

    // 정상: /schedules + /naver/bookings 병렬 2회 · Authorization Bearer 헤더 · 키는 URL 에 없음 · 200 요약
    calls = mockFetch(function (u) {
      if (u.indexOf('/schedules') >= 0) {
        return { status: 200, payload: { data: [bcSchedules[1], bcSchedules[2]], hasMore: false } };
      }
      if (u.indexOf('/naver/bookings') >= 0) return { status: 200, payload: { data: bcBookings, hasMore: false } };
      return { status: 404, payload: {} };
    });
    res = fakeRes();
    await handler(rosterReq(), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.ok === true && res.body.found === true && res.body.title === '모닝 크로스핏' &&
      res.body.headcount === 6 && res.body.members.length === 6 && res.body.absentExcluded === 0, 'load_roster normal → 200 { ok, found, title, capacity, headcount, members, absentExcluded, fetchedAt }', [res.statusCode, res.body]);
    ok(calls.length === 2, 'load_roster calls exactly 2 Bodycodi GETs in parallel', calls.map(function (c) { return c.url; }));
    var schedCall = calls.filter(function (c) { return c.url.indexOf('/schedules') >= 0; })[0];
    var naverCall = calls.filter(function (c) { return c.url.indexOf('/naver/bookings') >= 0; })[0];
    ok(schedCall && /from=2026-12-31/.test(schedCall.url) && /to=2026-12-31/.test(schedCall.url) && /type=CLASS/.test(schedCall.url) && /size=100/.test(schedCall.url) &&
      schedCall.init.method === 'GET' && schedCall.init.headers.Authorization === 'Bearer ' + BC_KEY,
      'schedules call: GET · from/to/type=CLASS/size=100 · Authorization Bearer header', schedCall && [schedCall.url, schedCall.init.headers]);
    ok(naverCall && /from=2026-12-31/.test(naverCall.url) && /to=2026-12-31/.test(naverCall.url) && /size=100/.test(naverCall.url) &&
      naverCall.init.method === 'GET' && naverCall.init.headers.Authorization === 'Bearer ' + BC_KEY,
      'naver bookings call: GET · from/to/size=100 · Authorization Bearer header', naverCall && [naverCall.url, naverCall.init.headers]);
    ok(calls.every(function (c) { return c.url.indexOf(BC_KEY) < 0; }), 'BODYCODI_API_KEY is NOT in any URL query');
    ok(calls.every(function (c) { return c.init.method === 'GET'; }), 'load_roster only issues GET requests (never POST /members)');
    var rosterJson = JSON.stringify(res.body);
    ok(rosterJson.indexOf('010-') < 0 && rosterJson.indexOf('customerPhone') < 0 && rosterJson.indexOf('memberId') < 0 &&
      rosterJson.indexOf('bookingId') < 0 && rosterJson.indexOf('partnerId') < 0 && rosterJson.indexOf(BC_KEY) < 0 &&
      res.headers['x-robots-tag'] === 'noindex, nofollow' && /no-store/.test(res.headers['cache-control'] || ''),
      'load_roster response: no PII, no API key, no-store/noindex headers');
    ok(/Max-Age=34560000/.test((findCookie(res, 'dot_coach_session') || {}).full || ''), 'load_roster renews 400-day coach cookie');

    // hasMore 페이지 순회 — schedules 2페이지
    calls = mockFetch(function (u) {
      if (u.indexOf('/schedules') >= 0) {
        if (/page=1/.test(u)) return { status: 200, payload: { data: [bcSchedules[2]], hasMore: true } };
        return { status: 200, payload: { data: [bcSchedules[1]], hasMore: false } };
      }
      return { status: 200, payload: { data: [], hasMore: false } };
    });
    res = fakeRes();
    await handler(rosterReq(), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.found === true && calls.filter(function (c) { return /\/schedules/.test(c.url); }).length === 2 &&
      calls.filter(function (c) { return /\/schedules/.test(c.url); }).some(function (c) { return /page=2/.test(c.url); }),
      'load_roster follows hasMore (schedules page 2 requested)', [res.statusCode, res.body && res.body.title, calls.length]);

    // found:false
    calls = mockFetch(function (u) {
      if (u.indexOf('/schedules') >= 0) return { status: 200, payload: { data: [], hasMore: false } };
      return { status: 200, payload: { data: bcBookings, hasMore: false } };
    });
    res = fakeRes();
    await handler(rosterReq({ body: JSON.stringify({ action: 'load_roster', date: ROSTER_DATE, time: '19:30' }) }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.ok === true && res.body.found === false && res.body.members.length === 0 && res.body.headcount === 0,
      'load_roster no matching class → 200 found:false empty members', [res.statusCode, res.body]);

    // Bodycodi 오류 → 502 안전 메시지 (원문·키 노출 없음) · 타임아웃 → 504
    calls = mockFetch(function () { return { status: 401, payload: { code: 'UNAUTHORIZED', message: 'bad key ' + BC_KEY } }; });
    res = fakeRes();
    await handler(rosterReq(), res);
    restoreFetch();
    ok(res.statusCode === 502 && res.body.error === 'bodycodi_auth' && JSON.stringify(res.body).indexOf(BC_KEY) < 0 && JSON.stringify(res.body).indexOf('bad key') < 0,
      'Bodycodi 401 → 502 bodycodi_auth without leaking upstream body/key', [res.statusCode, res.body]);
    calls = mockFetch(function () { var e = new Error('aborted'); e.name = 'AbortError'; throw e; });
    res = fakeRes();
    await handler(rosterReq(), res);
    restoreFetch();
    ok(res.statusCode === 504 && res.body.error === 'bodycodi_timeout', 'aborted Bodycodi fetch → 504 bodycodi_timeout (8s timeout)', [res.statusCode, res.body]);
    window.process.env = GOOD_ENV;
  }

  function finish() {
    var failed = results.filter(function (r) { return !r.ok; }).length;
    window.__DOT_TEAM_API_TEST_RESULTS = {
      suite: 'team-api',
      total: results.length,
      passed: results.length - failed,
      failed: failed,
      results: results
    };
  }

  run().then(finish).catch(function (e) {
    results.push({ name: 'team-api suite ran', ok: false, detail: (e && e.stack) || String(e) });
    finish();
  });
})();
