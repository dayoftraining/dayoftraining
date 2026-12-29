/* eslint-disable no-console */
/**
 * /api/care 단위 테스트 — PIN·세션 쿠키(HMAC·timingSafeEqual·400일·자동 연장)·fail-closed·
 * 입력 검증(enum·memo 길이)·목록 필터·409 변환·헤더.
 *
 * 실행: python3 tests/run-tests.py
 *   (tests/care-crypto-shim.js 로 crypto 를 흉내 낸 Chromium 페이지에 api/care.js 를 올린다)
 * 테스트용 PIN/SECRET 은 전부 가짜 값이다. 실제 CARE_PIN 은 코드·테스트에 없다.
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
    results.push({ name: 'api/care.js loaded', ok: false, detail: 'module.exports._internals missing' });
    finish();
    return;
  }

  var GOOD_ENV = {
    CARE_PIN: 'test-pin-1234',
    RECORDS_SCRIPT_URL: 'https://script.google.com/macros/s/test/exec',
    RECORDS_API_SECRET: 'test-secret-xyz'
  };
  var sleeps = [];
  I.setSleep(function (ms) { sleeps.push(ms); return Promise.resolve(); });

  function fakeRes() {
    return {
      statusCode: 0,
      headers: {},
      body: null,
      setHeader: function (k, v) { this.headers[String(k).toLowerCase()] = v; },
      end: function (b) { this.body = b ? JSON.parse(b) : null; }
    };
  }
  function fakeReq(opts) {
    opts = opts || {};
    var headers = {};
    Object.keys(opts.headers || {}).forEach(function (k) { headers[k.toLowerCase()] = opts.headers[k]; });
    return {
      method: opts.method || 'POST',
      url: opts.url || '/api/care',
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

  function cookieTokenFromRes(res) {
    var c = res.headers['set-cookie'] || '';
    var m = /dot_care_session=([^;]+)/.exec(c);
    return m ? m[1] : '';
  }

  function sampleRows() {
    return [
      { id: 'C20261229-AAAAAA', visitDate: '2026-12-29', visitTime: '10:00', name: '김민수', phone: '010-0000-0001', kind: '체험', source: '네이버', status: '예정', outcome: '미정', deletedAt: '', version: 1 },
      { id: 'C20261230-BBBBBB', visitDate: '2026-12-30', visitTime: '18:30', name: '이서연', phone: '010-0000-0002', kind: '체험', source: '랜딩', status: '예정', outcome: '미정', deletedAt: '', version: 1 },
      { id: 'C20261228-CCCCCC', visitDate: '2026-12-28', visitTime: '19:30', name: '박지훈', phone: '010-0000-0001', kind: '드랍인', source: '인스타', status: '노쇼', outcome: '미정', deletedAt: '', version: 2 },
      { id: 'C20261220-DDDDDD', visitDate: '2026-12-20', visitTime: '10:00', name: '최유리', phone: '010-0000-0004', kind: '체험', source: '당근', status: '방문', outcome: '보류', deletedAt: '', version: 3 },
      { id: 'C20261201-EEEEEE', visitDate: '2026-12-01', visitTime: '10:00', name: '정하늘', phone: '010-0000-0005', kind: '리드', source: '지인', status: '방문', outcome: '미등록', deletedAt: '', version: 1 },
      { id: 'C20261227-FFFFFF', visitDate: '2026-12-27', visitTime: '09:00', name: '한소라', phone: '010-0000-0006', kind: '체험', source: '기타', status: '방문', outcome: '등록', deletedAt: '', version: 1 },
      { id: 'C20261228-GGGGGG', visitDate: '2026-12-28', visitTime: '11:00', name: '오민재', phone: '010-0000-0007', kind: '체험', source: '기타', status: '취소', outcome: '미정', deletedAt: '', version: 1 },
      { id: 'C20261229-HHHHHH', visitDate: '2026-12-29', visitTime: '20:30', name: '삭제됨', phone: '010-0000-0008', kind: '체험', source: '기타', status: '예정', outcome: '미정', deletedAt: '2026-12-29T00:00:00.000Z', version: 2 },
      { id: 'C20270105-IIIIII', visitDate: '2027-01-05', visitTime: '10:00', name: '윤서준', phone: '010-0000-0009', kind: '체험', source: '네이버', status: '예정', outcome: '미정', deletedAt: '', version: 1 },
      { id: 'C20270106-JJJJJJ', visitDate: '2027-01-06', visitTime: '10:00', name: '임채원', phone: '010-0000-0010', kind: '체험', source: '네이버', status: '예정', outcome: '미정', deletedAt: '', version: 1 }
    ].map(I.pickCareRow);
  }

  async function run() {
    /* ── 0. crypto shim 검증 (표준 시험값) ── */
    ok(window.__DOT_CARE_SHIM.sha256Hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      'shim: SHA-256 matches NIST vector', window.__DOT_CARE_SHIM.sha256Hex('abc'));
    ok(window.__DOT_CARE_SHIM.hmacHex('key', 'The quick brown fox jumps over the lazy dog') === 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
      'shim: HMAC-SHA256 matches RFC 4231 vector', window.__DOT_CARE_SHIM.hmacHex('key', 'The quick brown fox jumps over the lazy dog'));

    /* ── 1. 날짜·시간·번호 도우미 ── */
    eq(I.kstToday(new Date('2026-12-28T15:00:00Z')), '2026-12-29', 'kstToday crosses midnight UTC→KST');
    eq(I.addDays('2026-12-29', 1), '2026-12-30', 'addDays +1');
    eq(I.addDays('2026-12-29', -14), '2026-12-15', 'addDays -14');
    eq(I.addDays('2026-12-29', 7), '2027-01-05', 'addDays +7 crosses year');
    ok(I.isValidDate('2026-12-29') && !I.isValidDate('2026-02-30') && !I.isValidDate('12-29'), 'isValidDate strict');
    eq(I.normTime('9:05'), '09:05', 'normTime pads hour');
    eq(I.normTime('23:59'), '23:59', 'normTime keeps 24h');
    ok(I.normTime('24:00') === null && I.normTime('abc') === null, 'normTime rejects invalid');
    eq(I.digitsOnly('010-0000-0001'), '01000000001', 'digitsOnly strips hyphens');

    /* ── 2. PIN 비교 (timingSafeEqual · 다른 길이도 안전) ── */
    ok(I.pinMatches('test-pin-1234', 'test-pin-1234') === true, 'pinMatches: same PIN true');
    ok(I.pinMatches('test-pin-1234', 'test-pin-1235') === false, 'pinMatches: wrong PIN false');
    ok(I.pinMatches('a', 'a-very-long-pin') === false, 'pinMatches: different length false without throwing');
    ok(I.pinMatches('anything', '') === false, 'pinMatches: empty expected always false');

    /* ── 3. 세션 토큰 — 만료 400일 · PIN 교체 시 즉시 무효 ── */
    var nowMs = Date.UTC(2026, 11, 29, 2, 0, 0);
    ok(I.SESSION_TTL_DAYS === 400 && I.SESSION_TTL_S === 34560000 && I.SESSION_TTL_MS === 400 * 86400 * 1000,
      'session TTL is 400 days / Max-Age 34560000 (대표 결정)', [I.SESSION_TTL_DAYS, I.SESSION_TTL_S]);
    var s1 = I.createSessionToken('test-pin-1234', nowMs);
    ok(s1.exp === nowMs + 400 * 86400 * 1000, 'createSessionToken: exp = now + 400 days', s1.exp - nowMs);
    ok(/^v1\.\d+\.[a-f0-9]{24}\.[a-f0-9]{64}$/.test(s1.token), 'token format v1.<exp>.<nonce>.<hmac hex>');
    ok(I.verifySessionToken(s1.token, 'test-pin-1234', nowMs + 1000).ok === true, 'verifySessionToken: valid token accepted');
    ok(I.verifySessionToken(s1.token, 'test-pin-1234', s1.exp - 1).ok === true, 'verifySessionToken: valid 1ms before expiry');
    var expd = I.verifySessionToken(s1.token, 'test-pin-1234', s1.exp + 1);
    ok(expd.ok === false && expd.reason === 'expired', 'verifySessionToken: expired rejected', expd);
    var wrongPin = I.verifySessionToken(s1.token, 'test-pin-9999', nowMs + 1000);
    ok(wrongPin.ok === false && wrongPin.reason === 'bad_sig', 'CARE_PIN 교체 시 기존 쿠키 즉시 무효 (bad_sig)', wrongPin);
    var tampered = s1.token.slice(0, -1) + (s1.token.slice(-1) === 'a' ? 'b' : 'a');
    ok(I.verifySessionToken(tampered, 'test-pin-1234', nowMs + 1000).reason === 'bad_sig', 'tampered signature rejected');
    var parts = s1.token.split('.');
    parts[1] = String(s1.exp + 999999999);
    ok(I.verifySessionToken(parts.join('.'), 'test-pin-1234', nowMs + 1000).ok === false, 'tampered exp rejected (signature covers exp)');
    ok(I.verifySessionToken('', 'test-pin-1234', nowMs).ok === false, 'empty token rejected');
    ok(I.verifySessionToken('v1.123.zz.00', 'test-pin-1234', nowMs).ok === false, 'malformed token rejected');
    ok(I.verifySessionToken(s1.token, '', nowMs).ok === false, 'empty PIN never verifies');

    /* ── 4. 쿠키 속성 ── */
    var prodCookie = I.buildSessionCookie(s1.token, I.SESSION_TTL_S, true);
    ok(/HttpOnly/.test(prodCookie) && /Secure/.test(prodCookie) && /SameSite=Strict/.test(prodCookie) && /Path=\//.test(prodCookie),
      'session cookie: HttpOnly; Secure; SameSite=Strict; Path=/', prodCookie.slice(0, 120));
    ok(prodCookie.indexOf('Max-Age=34560000') >= 0, 'session cookie: Max-Age=34560000 (400 days)', prodCookie.slice(-40));
    var localCookie = I.buildSessionCookie(s1.token, I.SESSION_TTL_S, false);
    ok(localCookie.indexOf('; Secure') < 0 && /HttpOnly/.test(localCookie) && /SameSite=Strict/.test(localCookie),
      'localhost dev omits Secure only; HttpOnly/SameSite kept', localCookie.slice(-80));
    ok(I.isLocalHost({ headers: { host: 'localhost:3000' } }) === true && I.isLocalHost({ headers: { host: '127.0.0.1:3000' } }) === true &&
      I.isLocalHost({ headers: { host: 'dayoftraining.vercel.app' } }) === false, 'isLocalHost: localhost true, prod false');
    var clear = I.buildClearCookie(true);
    ok(clear.indexOf('Max-Age=0') >= 0 && clear.indexOf('dot_care_session=;') === 0 && /Secure/.test(clear), 'clear cookie: Max-Age=0 + Secure', clear);
    eq(I.parseCookies('a=1; dot_care_session=abc.def; b=2'), { a: '1', dot_care_session: 'abc.def', b: '2' }, 'parseCookies parses pairs');

    /* ── 5. 입력 검증 — 로그인 ── */
    ok(I.validateLogin({ pin: 'x' }).ok === true, 'validateLogin: pin accepted');
    ok(I.validateLogin({}).ok === false && I.validateLogin({ pin: '' }).ok === false, 'validateLogin: empty pin rejected');
    ok(I.validateLogin({ pin: 1234 }).ok === false, 'validateLogin: non-string pin rejected');
    ok(I.validateLogin({ pin: new Array(220).join('a') }).ok === false, 'validateLogin: overlong pin rejected');

    /* ── 6. 입력 검증 — save_care 생성 ── */
    var c1 = I.validateCareSave({ name: ' 김민수 ', phone: '010-0000-0001', visitDate: '2026-12-29', visitTime: '9:00' });
    ok(c1.ok === true, 'create: minimal input accepted', c1);
    eq([c1.data.name, c1.data.phone, c1.data.visitTime, c1.data.kind, c1.data.source, c1.data.status, c1.data.outcome],
      ['김민수', '01000000001', '09:00', '체험', '기타', '예정', '미정'], 'create: defaults + normalized phone/time');
    ok(I.validateCareSave({ phone: '010-0000-0001', visitDate: '2026-12-29' }).field === 'name', 'create: missing name rejected');
    ok(I.validateCareSave({ name: '김민수', phone: '12345', visitDate: '2026-12-29' }).field === 'phone', 'create: bad phone rejected');
    ok(I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-13-40' }).field === 'visitDate', 'create: bad visitDate rejected');
    ok(I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', visitTime: '25:00' }).field === 'visitTime', 'create: bad visitTime rejected');

    /* ── 7. enum 검증 ── */
    ['kind', 'source', 'status', 'outcome'].forEach(function (f) {
      var bad = { name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29' };
      bad[f] = '아무값';
      var r = I.validateCareSave(bad);
      ok(r.ok === false && r.field === f, 'create: invalid enum rejected field=' + f, r);
      var id = 'C20261229-AAAAAA';
      var p = { id: id, version: 1 };
      p[f] = '아무값';
      var r2 = I.validateCareSave(p);
      ok(r2.ok === false && r2.field === f, 'patch: invalid enum rejected field=' + f, r2);
    });
    ok(I.CARE_KINDS.indexOf('체험') >= 0 && I.CARE_KINDS.length === 3, 'kind enum = 체험/드랍인/리드');
    ok(I.CARE_SOURCES.length === 6 && I.CARE_STATUSES.length === 4 && I.CARE_OUTCOMES.length === 4, 'source/status/outcome enum sizes');

    /* ── 8. memo 길이·수식형 텍스트·부분 패치 ── */
    var longMemo = NewStr(301);
    ok(I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', memo: longMemo }).field === 'memo', 'memo over 300 chars rejected');
    ok(I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', memo: NewStr(300) }).ok === true, 'memo exactly 300 chars accepted');
    var dashMemo = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, memo: '- 점프 주의' });
    ok(dashMemo.ok === true && dashMemo.data.memo === '- 점프 주의', 'memo starting with "-" allowed here (escaped with \' in Apps Script)');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', memo: 'x' }).field === 'version', 'patch: missing version rejected');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 0, memo: 'x' }).field === 'version', 'patch: version 0 rejected');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1 }).field === 'body', 'patch: no changed fields rejected');
    var pOut = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 3, outcome: '등록', status: '방문' });
    ok(pOut.ok === true && pOut.data.id === 'C20261229-AAAAAA' && pOut.data.version === 3 && pOut.data.outcome === '등록' && pOut.data.status === '방문',
      'patch: status/outcome accepted', pOut);
    ok(!('memo' in pOut.data), 'patch: omitted fields are not sent (partial patch)');
    var restore = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 4, deletedAt: '' });
    ok(restore.ok === true && restore.data.deletedAt === '', 'patch: deletedAt:"" accepted for undo/restore');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 4, deletedAt: '2026-12-29T00:00:00Z' }).field === 'deletedAt', 'patch: non-empty deletedAt rejected');
    ok(I.validateCareSave({ id: 'bad id!', version: 1, memo: 'x' }).field === 'id', 'patch: bad id format rejected');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, followUpAt: '2027-01-02' }).data.followUpAt === '2027-01-02', 'patch: followUpAt date accepted');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, followUpAt: 'nope' }).field === 'followUpAt', 'patch: bad followUpAt rejected');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, callAt: '2026-12-29T01:00:00.000Z' }).data.callAt === '2026-12-29T01:00:00.000Z', 'patch: callAt timestamp accepted');

    /* ── 9. delete_care 검증 ── */
    ok(I.validateCareDelete({ id: 'C20261229-AAAAAA', version: 1 }).ok === true, 'delete: valid input accepted');
    ok(I.validateCareDelete({ id: 'C20261229-AAAAAA' }).field === 'version', 'delete: missing version rejected');
    ok(I.validateCareDelete({ version: 1 }).field === 'id', 'delete: missing id rejected');
    ok(I.validateCareDelete({ id: 'x', version: 1 }).field === 'id', 'delete: bad id rejected');

    /* ── 10. 목록 필터 (오늘·이번주·후속 추적) ── */
    var rows = sampleRows();
    var today = '2026-12-29';
    var lon = I.filterCareRows(rows, 'today', today);
    eq(lon.map(function (r) { return r.id; }), ['C20261229-AAAAAA', 'C20261230-BBBBBB'],
      'filter today: today+tomorrow, excludes deleted and past/out-of-window');
    var lwk = I.filterCareRows(rows, 'week', today);
    eq(lwk.map(function (r) { return r.id; }), ['C20261229-AAAAAA', 'C20261230-BBBBBB', 'C20270105-IIIIII'],
      'filter week: today..+7 inclusive, excludes +8');
    var lfu = I.filterCareRows(rows, 'followup', today);
    eq(lfu.map(function (r) { return r.id; }).sort(), ['C20261220-DDDDDD', 'C20261228-CCCCCC', 'C20261229-AAAAAA'].sort(),
      'filter followup: last 14 days (past+today) with 미정/보류/미등록 or 노쇼; excludes 등록·취소·older·tomorrow');
    ok(I.filterCareRows(rows, 'followup', today).every(function (r) { return r.id !== 'C20261228-GGGGGG' && r.id !== 'C20261227-FFFFFF'; }),
      'filter followup: 취소 and 등록 excluded');
    ok(I.filterCareRows(rows, 'nope', today) === null, 'filter: unknown view returns null');

    /* ── 11. 이력 배지·counts·index ── */
    var dec = I.decorateHistory(rows.filter(function (r) { return !r.deletedAt; }));
    var h1 = dec.filter(function (r) { return r.phone === '01000000001'; });
    ok(h1.length === 2 && h1[0].historyCount === 2 && h1[1].historyCount === 2, 'decorateHistory: same phone across rows → historyCount 2');
    var h2 = dec.filter(function (r) { return r.phone === '01000000002'; });
    ok(h2[0].historyCount === 1, 'decorateHistory: single row → historyCount 1');
    var payload = I.buildCarePayload(rows, 'today', today);
    ok(payload.ok === true && payload.view === 'today' && payload.today === today && payload.count === 2 && payload.rows.length === 2, 'buildCarePayload: today payload', payload.count);
    eq(payload.counts, { today: 2, week: 3, followup: 3 }, 'buildCarePayload: counts for all three views');
    ok(payload.index.length === 9 && payload.index.every(function (k) { return k.id && k.name && k.phone && k.visitDate && !('memo' in k); }),
      'buildCarePayload: index has minimal fields for all active rows (deleted excluded)');

    /* ── 12. pickCareRow 정리 ── */
    var picked = I.pickCareRow({ id: ' C1 ', visitDate: '2026-12-29', phone: '010-0000-0001', version: '3', memo: 'x'.repeat(400), name: ' 김 ' });
    ok(picked && picked.id === 'C1' && picked.phone === '01000000001' && picked.version === 3 && picked.memo.length === 300 && picked.name === '김', 'pickCareRow: trims, normalizes phone, clamps memo, parses version');
    ok(I.pickCareRow({}) === null && I.pickCareRow(null) === null, 'pickCareRow: rejects missing id');
    var listPicked = I.pickCareList({ ok: true, exists: false, rows: [{ id: 'C1', name: '김' }, { nope: 1 }] });
    ok(listPicked.rows.length === 1 && listPicked.exists === false, 'pickCareList: keeps valid rows only');

    /* ── 13. handler — fail closed (환경변수 누락) ── */
    var res;
    window.process.env = { CARE_PIN: '', RECORDS_SCRIPT_URL: GOOD_ENV.RECORDS_SCRIPT_URL, RECORDS_API_SECRET: 's' };
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 503 && res.body.error === 'missing_env' && res.body.missing_env === 'CARE_PIN', 'handler: missing CARE_PIN → 503 fail closed', res.body);
    ok(res.headers['x-robots-tag'] === 'noindex, nofollow' && /no-store/.test(res.headers['cache-control'] || ''), 'handler: 503 still sends noindex + no-store headers');

    window.process.env = { CARE_PIN: GOOD_ENV.CARE_PIN, RECORDS_SCRIPT_URL: '', RECORDS_API_SECRET: 's' };
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 503 && res.body.missing_env === 'RECORDS_SCRIPT_URL', 'handler: missing RECORDS_SCRIPT_URL → 503', res.body);

    window.process.env = { CARE_PIN: GOOD_ENV.CARE_PIN, RECORDS_SCRIPT_URL: GOOD_ENV.RECORDS_SCRIPT_URL, RECORDS_API_SECRET: '' };
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 503 && res.body.missing_env === 'RECORDS_API_SECRET', 'handler: missing RECORDS_API_SECRET → 503 fail closed', res.body);

    /* ── 14. handler — session / login / rate limit / 쿠키 ── */
    window.process.env = GOOD_ENV;
    I.resetFailures();

    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app' }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 200 && res.body.ok === true && res.body.authenticated === false && !res.headers['set-cookie'],
      'session without cookie → 200 authenticated:false (no Set-Cookie)', res.body);

    // 로그인 실패: 지연 + 401, PIN/기대값 노출 없음
    sleeps.length = 0;
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'x-forwarded-for': '203.0.113.7' }, body: JSON.stringify({ action: 'login', pin: 'wrong-pin-0000' }) }), res);
    ok(res.statusCode === 401 && res.body.error === 'unauthorized', 'login wrong PIN → 401', res.statusCode);
    ok(sleeps.length === 1 && sleeps[0] >= 350 && sleeps[0] <= 1400, 'login wrong PIN: server-side delay with jitter applied', sleeps);
    ok(JSON.stringify(res.body).indexOf('test-pin-1234') < 0 && JSON.stringify(res.body).indexOf('wrong-pin-0000') < 0, 'login error never echoes PIN');

    // 연속 실패 → 잠금 (429)
    var lastStatus = 0;
    for (var k = 0; k < I.FAIL_LIMIT_MAX; k++) {
      res = fakeRes();
      await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'x-forwarded-for': '203.0.113.7' }, body: JSON.stringify({ action: 'login', pin: 'wrong-pin-0000' }) }), res);
      lastStatus = res.statusCode;
    }
    ok(lastStatus === 429 && res.body.error === 'rate_limited', 'login: too many failures → 429 rate_limited', [lastStatus, res.body]);
    I.resetFailures();

    // 로그인 성공 → 400일 쿠키
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', 'x-forwarded-for': '203.0.113.8' }, body: JSON.stringify({ action: 'login', pin: GOOD_ENV.CARE_PIN }) }), res);
    var loginCookie = res.headers['set-cookie'] || '';
    var loginToken = cookieTokenFromRes(res);
    ok(res.statusCode === 200 && res.body.ok === true && res.body.authenticated === true, 'login correct PIN → 200', res.statusCode);
    ok(/Max-Age=34560000/.test(loginCookie) && /HttpOnly/.test(loginCookie) && /Secure/.test(loginCookie) && /SameSite=Strict/.test(loginCookie),
      'login Set-Cookie: Max-Age=34560000 + HttpOnly + Secure + SameSite=Strict', loginCookie.slice(-140));
    ok(JSON.stringify(res.body).indexOf(loginToken) < 0 && JSON.stringify(res.body).indexOf(GOOD_ENV.CARE_PIN) < 0, 'login body never contains token or PIN');
    ok(I.verifySessionToken(loginToken, GOOD_ENV.CARE_PIN, Date.now()).ok === true, 'login cookie token verifies with CARE_PIN');

    // localhost 개발 호스트만 Secure 생략
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'localhost:3000', 'x-forwarded-for': '203.0.113.9' }, body: JSON.stringify({ action: 'login', pin: GOOD_ENV.CARE_PIN }) }), res);
    ok(res.statusCode === 200 && (res.headers['set-cookie'] || '').indexOf('; Secure') < 0, 'login on localhost omits Secure only');

    // 세션 확인 + 자동 연장(Set-Cookie 재발급)
    var oldToken = loginToken;
    await new Promise(function (r) { setTimeout(r, 5); });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + oldToken }, body: JSON.stringify({ action: 'session' }) }), res);
    var renewed1 = cookieTokenFromRes(res);
    ok(res.statusCode === 200 && res.body.authenticated === true, 'session with valid cookie → authenticated:true');
    ok(renewed1 && renewed1 !== oldToken, 'session check issues a renewed token (sliding renewal)', renewed1 ? 'same' : 'missing');
    ok(/Max-Age=34560000/.test(res.headers['set-cookie'] || ''), 'renewed Set-Cookie keeps Max-Age=34560000 (400 days)');
    ok(I.verifySessionToken(renewed1, GOOD_ENV.CARE_PIN, Date.now()).ok === true, 'renewed token verifies');
    ok(I.verifySessionToken(renewed1, GOOD_ENV.CARE_PIN, Date.now()).exp > I.verifySessionToken(oldToken, GOOD_ENV.CARE_PIN, Date.now()).exp,
      'renewed token exp is newer than the old token exp');

    // PIN 교체 후 기존 쿠키 무효
    window.process.env = Object.assign({}, GOOD_ENV, { CARE_PIN: 'test-pin-changed-5678' });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 200 && res.body.authenticated === false && /Max-Age=0/.test(res.headers['set-cookie'] || ''),
      'after CARE_PIN change: old cookie invalidated immediately and cleared', res.body);
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 }, url: '/api/care?view=today' }), res);
    ok(res.statusCode === 401, 'after CARE_PIN change: GET with old cookie → 401', res.statusCode);
    window.process.env = GOOD_ENV;

    // logout → Max-Age=0
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 }, body: JSON.stringify({ action: 'logout' }) }), res);
    ok(res.statusCode === 200 && res.body.ok === true && /Max-Age=0/.test(res.headers['set-cookie'] || '') && /dot_care_session=;/.test(res.headers['set-cookie'] || ''),
      'logout clears cookie (Max-Age=0)', res.headers['set-cookie']);

    /* ── 15. handler — GET 목록·자동 연장·업스트림 secret ── */
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app' }, url: '/api/care?view=today' }), res);
    ok(res.statusCode === 401 && res.body.error === 'unauthorized', 'GET without session cookie → 401');

    var upRows = rows.map(function (r) { var c = Object.assign({}, r); return c; });
    var calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'care', tab: '케어', exists: true, count: upRows.length, rows: upRows } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 }, url: '/api/care?view=today' }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.ok === true && res.body.view === 'today' && res.body.count === 2 && res.body.rows.length === 2,
      'GET today: filters to today+tomorrow', [res.statusCode, res.body && res.body.count]);
    ok(res.body.counts && res.body.counts.week === 3 && res.body.counts.followup === 3, 'GET: counts for all views', res.body.counts);
    ok(res.body.rows[0].historyCount === 2, 'GET: historyCount included for repeat phone badge');
    ok(/dot_care_session=/.test(res.headers['set-cookie'] || '') && /Max-Age=34560000/.test(res.headers['set-cookie'] || ''), 'GET list renews cookie (Set-Cookie 400 days)');
    ok(res.headers['x-robots-tag'] === 'noindex, nofollow' && /no-store/.test(res.headers['cache-control'] || ''), 'GET response headers: X-Robots-Tag + Cache-Control no-store');
    ok(res.headers['access-control-allow-origin'] === undefined, 'GET response has no wildcard CORS header');
    var upUrl = new URL(calls[0].url);
    ok(upUrl.searchParams.get('mode') === 'care' && upUrl.searchParams.get('secret') === GOOD_ENV.RECORDS_API_SECRET, 'GET calls Apps Script mode=care with secret');
    ok(JSON.stringify(res.body).indexOf(GOOD_ENV.RECORDS_API_SECRET) < 0, 'response never contains API secret');

    // 잘못된 view
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 }, url: '/api/care?view=all' }), res);
    ok(res.statusCode === 400 && res.body.field === 'view', 'GET unknown view → 400');
    ok(/Max-Age=34560000/.test(res.headers['set-cookie'] || ''), 'authenticated error response still renews the 400-day cookie');

    /* ── 16. handler — save_care / delete_care + 409 변환 + 자동 연장 ── */
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'care', created: false, row: { id: 'C20261229-AAAAAA', visitDate: '2026-12-29', visitTime: '10:00', name: '김민수', phone: '01000000001', kind: '체험', source: '네이버', status: '방문', outcome: '등록', version: 2 } } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 },
      body: JSON.stringify({ action: 'save_care', id: 'C20261229-AAAAAA', version: 1, status: '방문', outcome: '등록' })
    }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.ok === true && res.body.row.version === 2 && res.body.row.outcome === '등록', 'save_care patch → 200 with updated row');
    ok(/Max-Age=34560000/.test(res.headers['set-cookie'] || ''), 'save_care renews session cookie (sliding renewal)');
    var sentBody = JSON.parse(calls[0].init.body);
    ok(sentBody.action === 'save_care' && sentBody.id === 'C20261229-AAAAAA' && sentBody.version === 1 && sentBody.outcome === '등록' && !('memo' in sentBody),
      'save_care forwards action + partial patch to Apps Script');

    // 409 conflict mapping (save)
    calls = mockFetch(function () { return { ok: true, payload: { ok: false, error: 'conflict', message: '다른 기기에서 먼저 수정됐어요.' } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 },
      body: JSON.stringify({ action: 'save_care', id: 'C20261229-AAAAAA', version: 1, memo: 'x' })
    }), res);
    restoreFetch();
    ok(res.statusCode === 409 && res.body.ok === false && res.body.error === 'conflict', 'upstream conflict → HTTP 409 conflict', [res.statusCode, res.body]);

    // 409 conflict mapping (delete)
    calls = mockFetch(function () { return { ok: true, payload: { ok: false, error: 'conflict', message: '다른 기기에서 먼저 수정됐어요.' } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 },
      body: JSON.stringify({ action: 'delete_care', id: 'C20261229-AAAAAA', version: 1 })
    }), res);
    restoreFetch();
    ok(res.statusCode === 409 && res.body.error === 'conflict', 'delete_care conflict → HTTP 409 conflict', [res.statusCode, res.body]);

    // delete_care 성공 → soft delete row 반환 + 자동 연장
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'care', deleted: 'C20261229-AAAAAA', row: { id: 'C20261229-AAAAAA', visitDate: '2026-12-29', visitTime: '10:00', name: '김민수', phone: '01000000001', kind: '체험', source: '네이버', status: '방문', outcome: '등록', deletedAt: '2026-12-29T03:00:00.000Z', version: 3 } } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 },
      body: JSON.stringify({ action: 'delete_care', id: 'C20261229-AAAAAA', version: 2 })
    }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.ok === true && res.body.row.deletedAt !== '' && res.body.row.version === 3, 'delete_care → 200 with soft-deleted row (new version for undo)');
    ok(/Max-Age=34560000/.test(res.headers['set-cookie'] || ''), 'delete_care renews session cookie');

    // save_care 검증 실패는 업스트림 호출 없이 400
    calls = mockFetch(function () { return { ok: true, payload: { ok: true } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 },
      body: JSON.stringify({ action: 'save_care', id: 'C20261229-AAAAAA', version: 1, outcome: '아무값' })
    }), res);
    restoreFetch();
    ok(res.statusCode === 400 && res.body.field === 'outcome' && calls.length === 0, 'save_care invalid enum → 400 without upstream call');
    ok(/Max-Age=34560000/.test(res.headers['set-cookie'] || ''), 'save_care 400 response still renews the 400-day cookie');

    // 업스트림 unauthorized → 502 (시크릿 노출 없음)
    calls = mockFetch(function () { return { ok: true, payload: { ok: false, error: 'unauthorized', message: 'secret 이 일치하지 않습니다.' } }; });
    res = fakeRes();
    await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 }, url: '/api/care?view=today' }), res);
    restoreFetch();
    ok(res.statusCode === 502 && res.body.error === 'upstream_unauthorized' && JSON.stringify(res.body).indexOf(GOOD_ENV.RECORDS_API_SECRET) < 0,
      'upstream unauthorized (API_SECRET fail-closed) → 502 without leaking secret', res.body);

    // 지원하지 않는 메서드
    res = fakeRes();
    await handler(fakeReq({ method: 'DELETE', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 } }), res);
    ok(res.statusCode === 405, 'DELETE → 405');

    // 알 수 없는 action
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 }, body: JSON.stringify({ action: 'nope' }) }), res);
    ok(res.statusCode === 400 && res.body.field === 'action', 'unknown action → 400');
  }

  function NewStr(n) { return new Array(n + 1).join('a'); }

  function finish() {
    var failed = results.filter(function (r) { return !r.ok; }).length;
    window.__DOT_CARE_API_TEST_RESULTS = {
      suite: 'care-api',
      total: results.length,
      passed: results.length - failed,
      failed: failed,
      results: results
    };
  }

  run().then(finish).catch(function (e) {
    results.push({ name: 'care-api suite ran', ok: false, detail: (e && e.stack) || String(e) });
    finish();
  });
})();
