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
    SESSION_SECRET: 'test-session-secret-0123456789abcdef-fedcba9876543210',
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

    /* ── 3. 세션 토큰 — 만료 400일 · B1 서명 키(SESSION_SECRET 파생) · PIN/SECRET 교체 시 즉시 무효 ── */
    var nowMs = Date.UTC(2026, 11, 29, 2, 0, 0);
    var SECRET_A = GOOD_ENV.SESSION_SECRET;
    var SECRET_B = 'another-session-secret-9876543210-0123456789abcdef';
    ok(I.SESSION_TTL_DAYS === 400 && I.SESSION_TTL_S === 34560000 && I.SESSION_TTL_MS === 400 * 86400 * 1000,
      'session TTL is 400 days / Max-Age 34560000 (대표 결정)', [I.SESSION_TTL_DAYS, I.SESSION_TTL_S]);
    // B1: 서명 키 = HMAC-SHA256(SESSION_SECRET, 'dot-care-session-v1:' + CARE_PIN)
    var shim = window.__DOT_CARE_SHIM;
    ok(I.sessionKey('test-pin-1234', SECRET_A) === shim.hmacHex(SECRET_A, 'dot-care-session-v1:test-pin-1234'),
      'B1: sessionKey = HMAC-SHA256(SESSION_SECRET, "dot-care-session-v1:" + CARE_PIN)', I.sessionKey('test-pin-1234', SECRET_A));
    var s1 = I.createSessionToken('test-pin-1234', SECRET_A, nowMs);
    ok(s1.exp === nowMs + 400 * 86400 * 1000, 'createSessionToken: exp = now + 400 days', s1.exp - nowMs);
    ok(/^v1\.\d+\.[a-f0-9]{24}\.[a-f0-9]{64}$/.test(s1.token), 'token format v1.<exp>.<nonce>.<hmac hex>');
    ok(I.verifySessionToken(s1.token, 'test-pin-1234', SECRET_A, nowMs + 1000).ok === true, 'verifySessionToken: valid token accepted');
    ok(I.verifySessionToken(s1.token, 'test-pin-1234', SECRET_A, s1.exp - 1).ok === true, 'verifySessionToken: valid 1ms before expiry');
    var expd = I.verifySessionToken(s1.token, 'test-pin-1234', SECRET_A, s1.exp + 1);
    ok(expd.ok === false && expd.reason === 'expired', 'verifySessionToken: expired rejected', expd);
    var wrongPin = I.verifySessionToken(s1.token, 'test-pin-9999', SECRET_A, nowMs + 1000);
    ok(wrongPin.ok === false && wrongPin.reason === 'bad_sig', 'CARE_PIN 교체 시 기존 쿠키 즉시 무효 (bad_sig)', wrongPin);
    var rotatedSecret = I.verifySessionToken(s1.token, 'test-pin-1234', SECRET_B, nowMs + 1000);
    ok(rotatedSecret.ok === false && rotatedSecret.reason === 'bad_sig', 'B1: SESSION_SECRET 교체 시 기존 쿠키 즉시 무효 (bad_sig)', rotatedSecret);
    ok(I.verifySessionToken(s1.token, 'test-pin-1234', '', nowMs + 1000).ok === false, 'B1: empty SESSION_SECRET never verifies');

    // B1 위조 시도 — 공개 문자열(컨텍스트) + PIN 만으로 서명한 쿠키는 절대 통과하지 않는다.
    // 가짜 4자리 PIN('1234')을 true PIN 으로 두고 공개 정보만으로 서명해 본다.
    function forgeToken(pin, keyFn, expMs) {
      var payload = 'v1.' + expMs + '.' + 'abcdef0123456789abcdef01';
      return payload + '.' + keyFn(pin, payload);
    }
    var fakeNow = nowMs;
    var fakeExp = fakeNow + 400 * 86400 * 1000;
    var oldPublicSchemeKey = function (pin, payload) { return shim.hmacHex('dot-care-session-v1|' + pin, payload); };
    var rawConcatKey = function (pin, payload) { return shim.hmacHex('dot-care-session-v1:' + pin, payload); };
    var pinAsKey = function (pin, payload) { return shim.hmacHex(pin, payload); };
    var oldSchemeToken = forgeToken('1234', oldPublicSchemeKey, fakeExp);
    ok(I.verifySessionToken(oldSchemeToken, '1234', SECRET_A, fakeNow + 1000).ok === false &&
      I.verifySessionToken(oldSchemeToken, '1234', SECRET_A, fakeNow + 1000).reason === 'bad_sig',
      'B1: forged cookie signed with old public string+PIN scheme (fake 4-digit PIN 1234) is rejected (bad_sig)',
      I.verifySessionToken(oldSchemeToken, '1234', SECRET_A, fakeNow + 1000));
    ok(I.verifySessionToken(forgeToken('1234', rawConcatKey, fakeExp), '1234', SECRET_A, fakeNow + 1000).ok === false,
      'B1: forged cookie keyed with raw "context:pin" string is rejected');
    ok(I.verifySessionToken(forgeToken('1234', pinAsKey, fakeExp), '1234', SECRET_A, fakeNow + 1000).ok === false,
      'B1: forged cookie keyed with PIN itself is rejected');
    ok(I.verifySessionToken(oldSchemeToken, '1234', '', fakeNow + 1000).ok === false,
      'B1: forged cookie never passes even when SESSION_SECRET is missing');
    // 정상 쿠키 1개만으로는 CARE_PIN 오프라인 계산 키를 만들 수 없다 — 토큰에 PIN·SECRET 문자열이 없고,
    // 같은 PIN 으로 SECRET 없이(또는 다른 SECRET 으로) 서명 키를 재현할 수 없다.
    ok(s1.token.indexOf('test-pin-1234') < 0 && s1.token.indexOf(SECRET_A) < 0,
      'B1: valid session cookie contains neither CARE_PIN nor SESSION_SECRET');
    var sigPart = s1.token.split('.')[3];
    var payloadPart = s1.token.split('.').slice(0, 3).join('.');
    ok(shim.hmacHex('dot-care-session-v1|test-pin-1234', payloadPart) !== sigPart &&
      shim.hmacHex('dot-care-session-v1:test-pin-1234', payloadPart) !== sigPart &&
      shim.hmacHex('test-pin-1234', payloadPart) !== sigPart,
      'B1: a valid cookie cannot be reproduced from CARE_PIN + public context alone (offline PIN brute force blocked)');

    var tampered = s1.token.slice(0, -1) + (s1.token.slice(-1) === 'a' ? 'b' : 'a');
    ok(I.verifySessionToken(tampered, 'test-pin-1234', SECRET_A, nowMs + 1000).reason === 'bad_sig', 'tampered signature rejected');
    var parts = s1.token.split('.');
    parts[1] = String(s1.exp + 999999999);
    ok(I.verifySessionToken(parts.join('.'), 'test-pin-1234', SECRET_A, nowMs + 1000).ok === false, 'tampered exp rejected (signature covers exp)');
    ok(I.verifySessionToken('', 'test-pin-1234', SECRET_A, nowMs).ok === false, 'empty token rejected');
    ok(I.verifySessionToken('v1.123.zz.00', 'test-pin-1234', SECRET_A, nowMs).ok === false, 'malformed token rejected');
    ok(I.verifySessionToken(s1.token, '', SECRET_A, nowMs).ok === false, 'empty PIN never verifies');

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
    // v18: callAt(전화 확인함) 제거 — 구 클라이언트가 보내도 에러 없이 무시한다.
    var callOnly = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, callAt: '2026-12-29T01:00:00.000Z' });
    ok(callOnly.ok === true && callOnly.noop === true && callOnly.data.id === 'C20261229-AAAAAA' && callOnly.data.version === 1 && !('callAt' in callOnly.data),
      'v18: callAt-only legacy patch → ok noop (no 400, no callAt forwarded)', callOnly);
    var memoWithCall = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, memo: '메모', callAt: '2026-12-29T01:00:00.000Z' });
    ok(memoWithCall.ok === true && memoWithCall.data.memo === '메모' && !('callAt' in memoWithCall.data),
      'v18: patch with memo + leftover callAt ignores callAt and keeps memo', memoWithCall);
    var createWithCall = I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', callAt: '2026-12-29T01:00:00.000Z' });
    ok(createWithCall.ok === true && !('callAt' in createWithCall.data), 'v18: create with leftover callAt ignores callAt', createWithCall);
    // v18: '등록 거절' 통일 — 레거시 '미등록' 입력은 '등록 거절'로 정규화
    ok(I.CARE_OUTCOMES.indexOf('등록 거절') >= 0 && I.CARE_OUTCOMES.indexOf('미등록') < 0, 'v18: CARE_OUTCOMES uses 등록 거절 (not 미등록)', I.CARE_OUTCOMES);
    var outNew = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, outcome: '등록 거절' });
    ok(outNew.ok === true && outNew.data.outcome === '등록 거절', 'v18: outcome 등록 거절 accepted', outNew);
    var outLegacy = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, outcome: '미등록' });
    ok(outLegacy.ok === true && outLegacy.data.outcome === '등록 거절', 'v18: legacy outcome 미등록 normalized to 등록 거절 on patch', outLegacy);
    var outCreateLegacy = I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', outcome: '미등록' });
    ok(outCreateLegacy.ok === true && outCreateLegacy.data.outcome === '등록 거절', 'v18: legacy outcome 미등록 normalized to 등록 거절 on create', outCreateLegacy);
    ok(I.pickCareRow({ id: 'X1-0001', outcome: '미등록' }).outcome === '등록 거절', 'v18: pickCareRow normalizes legacy sheet value 미등록 → 등록 거절');
    ok(!('callAt' in I.pickCareRow({ id: 'X1-0001', outcome: '미정', callAt: '2026-12-29T01:00:00.000Z' })), 'v18: pickCareRow drops callAt field');
    // UI 표기 통일 — 화면은 '잠재고객'으로 보여 주고, 클라이언트가 '잠재고객'을 보내도 저장값 '리드'로 정규화
    ok(I.CARE_KINDS.indexOf('리드') >= 0 && I.CARE_KINDS.indexOf('잠재고객') < 0, 'CARE_KINDS keeps stored value 리드 (not 잠재고객)', I.CARE_KINDS);
    ok(I.normalizeKind('잠재고객') === '리드' && I.normalizeKind(' 리드 ') === ' 리드 ' && I.normalizeKind('체험') === '체험', 'normalizeKind: 잠재고객 → 리드', [I.normalizeKind('잠재고객'), I.normalizeKind('리드')]);
    var kindPatch = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, kind: '잠재고객' });
    ok(kindPatch.ok === true && kindPatch.data.kind === '리드', 'kind patch: 잠재고객 normalized to 리드', kindPatch);
    var kindCreate = I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', kind: '잠재고객' });
    ok(kindCreate.ok === true && kindCreate.data.kind === '리드', 'kind create: 잠재고객 normalized to 리드', kindCreate);
    var kindPatchLead = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, kind: '리드' });
    ok(kindPatchLead.ok === true && kindPatchLead.data.kind === '리드', 'kind patch: stored value 리드 still accepted', kindPatchLead);
    var kindPatchDrop = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, kind: '드랍인' });
    ok(kindPatchDrop.ok === true && kindPatchDrop.data.kind === '드랍인', 'kind patch: 드랍인 accepted', kindPatchDrop);
    // M4: 편집 시트의 이름·번호·날짜·시간 패치 검증
    var pIdent = I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, name: ' 김민수 ', phone: '010-0000-0011', visitDate: '2026-12-30', visitTime: '9:05' });
    ok(pIdent.ok === true && pIdent.data.name === '김민수' && pIdent.data.phone === '01000000011' && pIdent.data.visitDate === '2026-12-30' && pIdent.data.visitTime === '09:05',
      'M4 patch: name/phone/visitDate/visitTime accepted and normalized', pIdent);
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, name: '   ' }).field === 'name', 'M4 patch: empty name rejected');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, name: new Array(32).join('가') }).field === 'name', 'M4 patch: name over 30 chars rejected');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, phone: '123' }).field === 'phone', 'M4 patch: bad phone rejected');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, visitDate: '' }).field === 'visitDate', 'M4 patch: empty visitDate rejected');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, visitDate: '2026-02-30' }).field === 'visitDate', 'M4 patch: invalid visitDate rejected');
    ok(I.validateCareSave({ id: 'C20261229-AAAAAA', version: 1, visitTime: '99:99' }).field === 'visitTime', 'M4 patch: invalid visitTime rejected');

    /* ── 8-b. M5 멱등키 clientKey ── */
    var ck = 'care_12345678-1234-4234-8234-123456789abc';
    var ckSave = I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', clientKey: ck });
    ok(ckSave.ok === true && ckSave.data.refId === ck, 'M5 create: clientKey stored into refId (21-column schema unchanged)', ckSave);
    ok(I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', clientKey: 'req:abc' }).field === 'clientKey', 'M5 create: non care_ clientKey rejected');
    ok(I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', clientKey: 'care_12345678' }).ok === true, 'M5 create: minimal care_ key (8 chars after prefix) accepted');
    ok(I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', clientKey: 'care_12345678', refId: 'NAVER-999' }).data.refId === 'NAVER-999',
      'M5 create: explicit refId takes precedence over clientKey');
    ok(I.validateCareSave({ name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', clientKey: null }).ok === true, 'M5 create: null clientKey ignored');

    /* ── 9. delete_care 검증 ── */
    ok(I.validateCareDelete({ id: 'C20261229-AAAAAA', version: 1 }).ok === true, 'delete: valid input accepted');
    ok(I.validateCareDelete({ id: 'C20261229-AAAAAA' }).field === 'version', 'delete: missing version rejected');
    ok(I.validateCareDelete({ version: 1 }).field === 'id', 'delete: missing id rejected');
    ok(I.validateCareDelete({ id: 'x', version: 1 }).field === 'id', 'delete: bad id rejected');

    /* ── 10. 목록 필터 (오늘·이번주·후속 추적) ── */
    var rows = sampleRows();
    var today = '2026-12-29';
    var lon = I.filterCareRows(rows, 'today', today);
    eq(lon.map(function (r) { return r.id; }), ['C20261229-AAAAAA'],
      'filter today: ONLY today (visitDate === today) — tomorrow/future excluded');
    var lwk = I.filterCareRows(rows, 'week', today);
    eq(lwk.map(function (r) { return r.id; }), ['C20261230-BBBBBB', 'C20270105-IIIIII'],
      'filter week: tomorrow..+7 inclusive, excludes today and +8');
    var lfu = I.filterCareRows(rows, 'followup', today);
    eq(lfu.map(function (r) { return r.id; }), ['C20261220-DDDDDD', 'C20261228-GGGGGG', 'C20261228-CCCCCC'],
      'filter followup: last 14 days with outcome !== 등록 — 보류·노쇼·취소 included; excludes 등록·older·tomorrow');
    ok(lfu.every(function (r) { return r.id !== 'C20261228-GGGGGG' ? true : r.status === '취소'; }) && lfu.some(function (r) { return r.id === 'C20261228-GGGGGG'; }),
      'filter followup: 취소 row (recent 14 days, outcome 미정) is now INCLUDED');
    ok(I.filterCareRows(rows, 'followup', today).every(function (r) { return r.id !== 'C20261227-FFFFFF'; }),
      'filter followup: 등록 outcome excluded');
    ok(rows.filter(function (r) { return r.id === 'C20261201-EEEEEE'; })[0].outcome === '등록 거절',
      'pickCareRow: legacy sheet value 미등록 is normalized to 등록 거절');
    ok(I.filterCareRows(rows, 'followup', today).every(function (r) { return r.id !== 'C20261229-AAAAAA'; }),
      'M3: today 방문 + status 예정 + followUpAt 없음 is excluded from followup');
    ok(I.filterCareRows(rows, 'nope', today) === null, 'filter: unknown view returns null');

    /* ── 10-b. H2 followUpAt · M3 오늘 예정 제외 재현 픽스처 ── */
    function extra(p) {
      var base = { visitTime: '10:00', kind: '체험', source: '네이버', status: '방문', outcome: '미정', followUpAt: '', deletedAt: '', version: 1 };
      Object.keys(p).forEach(function (k) { base[k] = p[k]; });
      return I.pickCareRow(base);
    }
    var fx = [
      // H2 재현: 방문일 15일 전(12-14) + outcome 보류 + followUpAt 오늘(12-29)
      extra({ id: 'H2A-0001', visitDate: '2026-12-14', visitTime: '10:00', name: '오래된보류', phone: '010-0000-0101', status: '방문', outcome: '보류', followUpAt: '2026-12-29' }),
      // 후속 연락일이 내일(다가오는 +7일 안)
      extra({ id: 'H2B-0002', visitDate: '2026-12-14', visitTime: '10:10', name: '보류내일', phone: '010-0000-0102', status: '방문', outcome: '보류', followUpAt: '2026-12-30' }),
      // 등록 완료 + followUpAt 오늘 → 후속/오늘/이번주 어디에도 없음
      extra({ id: 'H2C-0003', visitDate: '2026-12-14', visitTime: '10:00', name: '등록됨', phone: '010-0000-0103', status: '방문', outcome: '등록', followUpAt: '2026-12-29' }),
      // M3: 오늘 방문 + 예정 + followUpAt 없음 → 후속 추적 제외
      extra({ id: 'M3A-0004', visitDate: '2026-12-29', visitTime: '09:00', name: '오늘예정', phone: '010-0000-0104', status: '예정', outcome: '미정', followUpAt: '' }),
      // M3: 오늘 방문 + 예정 + followUpAt 오늘(도래) → 후속 추적 포함
      extra({ id: 'M3B-0005', visitDate: '2026-12-29', visitTime: '09:10', name: '예정후속오늘', phone: '010-0000-0105', status: '예정', outcome: '미정', followUpAt: '2026-12-29' }),
      // M3: 오늘 방문 + 예정 + followUpAt 내일(도래 전) → 후속 추적 제외, 이번주 포함
      extra({ id: 'M3C-0006', visitDate: '2026-12-29', visitTime: '09:20', name: '예정후속내일', phone: '010-0000-0106', status: '예정', outcome: '미정', followUpAt: '2026-12-30' }),
      // 방문일 아주 오래전 + followUpAt 도래(과거) → 반드시 후속 추적 포함
      extra({ id: 'H2D-0007', visitDate: '2026-11-20', visitTime: '10:00', name: '지난후속', phone: '010-0000-0107', status: '방문', outcome: '등록 거절', followUpAt: '2026-12-20' }),
      // 취소 + followUpAt 오늘 → v18부터는 포함 (outcome !== 등록)
      extra({ id: 'H2E-0008', visitDate: '2026-12-20', visitTime: '10:00', name: '취소됨', phone: '010-0000-0108', status: '취소', outcome: '등록 거절', followUpAt: '2026-12-29' }),
      // 19일 전 + followUpAt 없음 → 후속 추적 제외 (14일 밖)
      extra({ id: 'H2F-0009', visitDate: '2026-12-10', visitTime: '10:00', name: '오래거절', phone: '010-0000-0109', status: '방문', outcome: '등록 거절', followUpAt: '' }),
      // 최근 14일 + 등록 거절 + 후속일 없음 → 목록에는 들어가고 하단 접힘('등록 거절 n건')
      extra({ id: 'H2H-0014', visitDate: '2026-12-26', visitTime: '10:00', name: '접힘거절', phone: '010-0000-0114', status: '방문', outcome: '등록 거절', followUpAt: '' }),
      // 오늘 방문 + 노쇼 → 후속 추적 포함 (예정이 아님)
      extra({ id: 'H2G-0010', visitDate: '2026-12-29', visitTime: '09:30', name: '오늘노쇼', phone: '010-0000-0110', status: '노쇼', outcome: '미정', followUpAt: '' }),
      // 내일 방문 → today 아님, 예정(week) 포함, 후속 추적 아님
      extra({ id: 'F1-0011', visitDate: '2026-12-30', visitTime: '10:00', name: '내일예정', phone: '010-0000-0111', status: '예정', outcome: '미정', followUpAt: '' }),
      // +7일(1/5) 방문 → 예정 경계 포함
      extra({ id: 'F2-0012', visitDate: '2027-01-05', visitTime: '10:00', name: '칠일뒤', phone: '010-0000-0112', status: '예정', outcome: '미정', followUpAt: '' }),
      // +8일(1/6) 방문 → 예정 제외
      extra({ id: 'F3-0013', visitDate: '2027-01-06', visitTime: '10:00', name: '팔일뒤', phone: '010-0000-0113', status: '예정', outcome: '미정', followUpAt: '' })
    ];
    var fuIds = I.filterCareRows(fx, 'followup', today).map(function (r) { return r.id; });
    ok(fuIds.indexOf('H2A-0001') >= 0,
      'H2: 15일 전 방문 + 보류 + followUpAt=오늘 → 후속 추적에 반드시 노출', fuIds);
    eq(fuIds, ['H2D-0007', 'H2A-0001', 'H2E-0008', 'H2H-0014', 'M3B-0005', 'H2G-0010'],
      'H2/M3 followup v18: due followUpAt included regardless of visit age; 취소+due included; 오늘 예정 without due excluded; 등록/14일밖/도래전 excluded; 접힌 등록 거절도 rows 에 포함');
    var fuRowsFx = I.filterCareRows(fx, 'followup', today);
    var foldedIds = fuRowsFx.filter(function (r) { return I.isFollowupDeclinedFolded(r, today); }).map(function (r) { return r.id; });
    eq(foldedIds, ['H2H-0014'], 'followup folded: 등록 거절 without due followUpAt → 하단 접힘(등록 거절 n건) 대상');
    ok(I.isFollowupDeclinedFolded(fuRowsFx.filter(function (r) { return r.id === 'H2D-0007'; })[0], today) === false,
      'followup folded: 등록 거절 with due followUpAt is NOT folded (stays in main list)');
    ok(I.isFollowupDeclinedFolded(extra({ id: 'H2I-0015', visitDate: '2026-12-27', outcome: '등록 거절', status: '방문', followUpAt: '2026-12-29' }), today) === false,
      'followup folded: 등록 거절 with followUpAt == today is NOT folded (stays in main list)');
    ok(I.followupEligible(extra({ id: 'X1-0020', status: '취소', outcome: '미정' })) === true &&
      I.followupEligible(extra({ id: 'X2-0021', status: '노쇼', outcome: '미정' })) === true &&
      I.followupEligible(extra({ id: 'X3-0022', status: '방문', outcome: '등록 거절' })) === true &&
      I.followupEligible(extra({ id: 'X4-0023', status: '방문', outcome: '등록' })) === false,
      'followupEligible v18: outcome !== 등록 (취소·노쇼·등록 거절 included, 등록 excluded)');
    eq(I.filterCareRows(fx, 'today', today).map(function (r) { return r.id; }),
      ['M3A-0004', 'M3B-0005', 'M3C-0006', 'H2G-0010'],
      'today: ONLY today visits (visitDate === today); followUpAt-only, tomorrow, future, 등록/취소 excluded');
    eq(I.filterCareRows(fx, 'week', today).map(function (r) { return r.id; }),
      ['F1-0011', 'F2-0012'],
      'week: tomorrow..+7 visits only (visitDate in (today, today+7]); today/+8/followUpAt-only excluded');
    ok(I.filterCareRows(fx, 'today', today).every(function (r) { return r.id !== 'H2A-0001' && r.id !== 'H2B-0002' && r.id !== 'F1-0011' && r.id !== 'H2D-0007'; }),
      'today: followUpAt-only rows (today/내일/과거) and tomorrow visit are NOT pulled into today');

    /* ── 10-c. Low 1·Low 2: 오늘 후속 도래 건수 · 오늘 탭 활성 건수 ── */
    eq(I.followUpDueToday(fx, today), 4,
      'Low 1: followUpDueToday = due follow-ups (H2D overdue + H2A today + H2E 취소·due today + M3B today = 4)');
    eq(I.filterCareRows(fx, 'today', today).filter(I.isTodayActive).length, 3,
      'Low 2: today active count excludes 노쇼 (M3A·M3B·M3C 예정 = 3, H2G 노쇼 excluded)');
    var fxToday = fx.concat([
      extra({ id: 'L2C-0014', visitDate: '2026-12-29', visitTime: '09:40', name: '오늘취소', phone: '010-0000-0114', status: '취소', outcome: '미정', followUpAt: '', version: 1 })
    ]);
    var pFx = I.buildCarePayload(fxToday, 'today', today);
    ok(pFx.count === 5 && pFx.rows.length === 5,
      'Low 2: today rows still include 당일 취소·노쇼 (rendered in a folded section)', [pFx.count, pFx.rows.length]);
    eq(pFx.counts, { today: 3, week: 2, followup: 6, followupDueToday: 4 },
      'v18 counts: today active 3 · week 2 · followup = main 6 (7 followup rows - 1 folded 등록 거절 H2H) · followupDueToday 4 (취소 with due followUpAt counts)');
    ok(pFx.counts.today === I.filterCareRows(fxToday, 'today', today).filter(I.isTodayActive).length,
      'Low 2: counts.today matches isTodayActive filter (badge = 예정·방문 only)');
    var pFxFup = I.buildCarePayload(fxToday, 'followup', today);
    ok(pFxFup.count === 7 && pFxFup.rows.length === 7 && pFxFup.counts.followup === 6,
      'v18 followup payload: count = all rows (7, includes folded), counts.followup = main list only (6)', [pFxFup.count, pFxFup.counts]);

    /* ── 11. 이력 배지·counts·index ── */
    var dec = I.decorateHistory(rows.filter(function (r) { return !r.deletedAt; }));
    var h1 = dec.filter(function (r) { return r.phone === '01000000001'; });
    ok(h1.length === 2 && h1[0].historyCount === 2 && h1[1].historyCount === 2, 'decorateHistory: same phone across rows → historyCount 2');
    var h2 = dec.filter(function (r) { return r.phone === '01000000002'; });
    ok(h2[0].historyCount === 1, 'decorateHistory: single row → historyCount 1');
    var payload = I.buildCarePayload(rows, 'today', today);
    ok(payload.ok === true && payload.view === 'today' && payload.today === today && payload.count === 1 && payload.rows.length === 1, 'buildCarePayload: today payload (today only)', payload.count);
    eq(payload.counts, { today: 1, week: 2, followup: 3, followupDueToday: 0 }, 'buildCarePayload: counts for all three views + followupDueToday (v18: 취소 included in followup)');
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
    window.process.env = { CARE_PIN: '', SESSION_SECRET: GOOD_ENV.SESSION_SECRET, RECORDS_SCRIPT_URL: GOOD_ENV.RECORDS_SCRIPT_URL, RECORDS_API_SECRET: 's' };
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 503 && res.body.error === 'missing_env' && res.body.missing_env === 'CARE_PIN', 'handler: missing CARE_PIN → 503 fail closed', res.body);
    ok(res.headers['x-robots-tag'] === 'noindex, nofollow' && /no-store/.test(res.headers['cache-control'] || ''), 'handler: 503 still sends noindex + no-store headers');

    /* B1: SESSION_SECRET 이 없거나 비면 /api/care 모든 동작이 503 fail closed */
    window.process.env = { CARE_PIN: GOOD_ENV.CARE_PIN, SESSION_SECRET: '', RECORDS_SCRIPT_URL: GOOD_ENV.RECORDS_SCRIPT_URL, RECORDS_API_SECRET: 's' };
    var noSecActions = ['session', 'login', 'logout', 'save_care', 'delete_care'];
    for (var nsa = 0; nsa < noSecActions.length; nsa++) {
      res = fakeRes();
      await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: noSecActions[nsa], pin: GOOD_ENV.CARE_PIN, id: 'C20261229-AAAAAA', version: 1 }) }), res);
      ok(res.statusCode === 503 && res.body.missing_env === 'SESSION_SECRET',
        'B1: missing SESSION_SECRET → 503 for POST action=' + noSecActions[nsa], [res.statusCode, res.body]);
    }
    res = fakeRes(); await handler(fakeReq({ method: 'GET', url: '/api/care?view=today' }), res);
    ok(res.statusCode === 503 && res.body.missing_env === 'SESSION_SECRET', 'B1: missing SESSION_SECRET → 503 for GET list', [res.statusCode, res.body]);
    window.process.env = { CARE_PIN: GOOD_ENV.CARE_PIN, SESSION_SECRET: '   ', RECORDS_SCRIPT_URL: GOOD_ENV.RECORDS_SCRIPT_URL, RECORDS_API_SECRET: 's' };
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 503 && res.body.missing_env === 'SESSION_SECRET', 'B1: whitespace-only SESSION_SECRET → 503 fail closed', [res.statusCode, res.body]);

    /* Low: SESSION_SECRET 은 랜덤 32자 이상 필수 — 31자면 503 weak_env, 32자면 통과 (공백은 길이에서 제외) */
    var secret31 = 'x'.repeat(31);
    var secret32 = 'y'.repeat(32);
    ok(I.SESSION_SECRET_MIN_LEN === 32, 'Low: SESSION_SECRET_MIN_LEN is 32', I.SESSION_SECRET_MIN_LEN);
    window.process.env = { CARE_PIN: GOOD_ENV.CARE_PIN, SESSION_SECRET: secret31, RECORDS_SCRIPT_URL: GOOD_ENV.RECORDS_SCRIPT_URL, RECORDS_API_SECRET: 's' };
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 503 && res.body.error === 'weak_env' && res.body.missing_env === 'SESSION_SECRET',
      'Low: SESSION_SECRET length 31 → 503 weak_env fail closed (session)', [res.statusCode, res.body]);
    res = fakeRes(); await handler(fakeReq({ method: 'GET', url: '/api/care?view=today' }), res);
    ok(res.statusCode === 503 && res.body.error === 'weak_env' && res.body.missing_env === 'SESSION_SECRET',
      'Low: SESSION_SECRET length 31 → 503 weak_env for GET list too', [res.statusCode, res.body]);
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'login', pin: GOOD_ENV.CARE_PIN }) }), res);
    ok(res.statusCode === 503 && res.body.error === 'weak_env', 'Low: SESSION_SECRET length 31 → 503 weak_env for login', [res.statusCode, res.body]);
    window.process.env = { CARE_PIN: GOOD_ENV.CARE_PIN, SESSION_SECRET: '  ' + secret31 + '  ', RECORDS_SCRIPT_URL: GOOD_ENV.RECORDS_SCRIPT_URL, RECORDS_API_SECRET: 's' };
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 503 && res.body.error === 'weak_env', 'Low: trimmed length is used (31 chars + spaces → 503 weak_env)', [res.statusCode, res.body]);
    window.process.env = { CARE_PIN: GOOD_ENV.CARE_PIN, SESSION_SECRET: secret32, RECORDS_SCRIPT_URL: GOOD_ENV.RECORDS_SCRIPT_URL, RECORDS_API_SECRET: 's' };
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 200 && res.body.ok === true && res.body.authenticated === false,
      'Low: SESSION_SECRET length 32 is accepted (session 200)', [res.statusCode, res.body]);
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'login', pin: GOOD_ENV.CARE_PIN }) }), res);
    ok(res.statusCode === 200 && res.body.authenticated === true,
      'Low: SESSION_SECRET length 32 is accepted (login 200)', [res.statusCode, res.body]);
    I.resetFailures();

    window.process.env = { CARE_PIN: GOOD_ENV.CARE_PIN, SESSION_SECRET: GOOD_ENV.SESSION_SECRET, RECORDS_SCRIPT_URL: '', RECORDS_API_SECRET: 's' };
    res = fakeRes(); await handler(fakeReq({ method: 'POST', body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 503 && res.body.missing_env === 'RECORDS_SCRIPT_URL', 'handler: missing RECORDS_SCRIPT_URL → 503', res.body);

    window.process.env = { CARE_PIN: GOOD_ENV.CARE_PIN, SESSION_SECRET: GOOD_ENV.SESSION_SECRET, RECORDS_SCRIPT_URL: GOOD_ENV.RECORDS_SCRIPT_URL, RECORDS_API_SECRET: '' };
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
    ok(JSON.stringify(res.body).indexOf(loginToken) < 0 && JSON.stringify(res.body).indexOf(GOOD_ENV.CARE_PIN) < 0 && JSON.stringify(res.body).indexOf(GOOD_ENV.SESSION_SECRET) < 0, 'login body never contains token, PIN or SESSION_SECRET');
    ok(I.verifySessionToken(loginToken, GOOD_ENV.CARE_PIN, GOOD_ENV.SESSION_SECRET, Date.now()).ok === true, 'login cookie token verifies with CARE_PIN + SESSION_SECRET');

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
    ok(I.verifySessionToken(renewed1, GOOD_ENV.CARE_PIN, GOOD_ENV.SESSION_SECRET, Date.now()).ok === true, 'renewed token verifies');
    ok(I.verifySessionToken(renewed1, GOOD_ENV.CARE_PIN, GOOD_ENV.SESSION_SECRET, Date.now()).exp > I.verifySessionToken(oldToken, GOOD_ENV.CARE_PIN, GOOD_ENV.SESSION_SECRET, Date.now()).exp,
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
    window.process.env = Object.assign({}, GOOD_ENV, { SESSION_SECRET: 'rotated-session-secret-fedcba9876543210-0123456789abcdef' });
    res = fakeRes();
    await handler(fakeReq({ method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 }, body: JSON.stringify({ action: 'session' }) }), res);
    ok(res.statusCode === 200 && res.body.authenticated === false, 'B1: after SESSION_SECRET rotation the same PIN cookie is immediately invalidated', res.body);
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
    // KST 날짜를 2026-12-29 로 고정해 날짜 독립적으로 기대값을 검증한다.
    var realNow = Date.now;
    Date.now = function () { return Date.UTC(2026, 11, 29, 3, 0, 0); };
    try {
      await handler(fakeReq({ method: 'GET', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 }, url: '/api/care?view=today' }), res);
    } finally {
      Date.now = realNow;
      restoreFetch();
    }
    ok(res.statusCode === 200 && res.body.ok === true && res.body.view === 'today' && res.body.count === 1 && res.body.rows.length === 1,
      'GET today: filters to today only', [res.statusCode, res.body && res.body.count]);
    ok(res.body.counts && res.body.counts.week === 2 && res.body.counts.followup === 3 && res.body.counts.today === 1 && res.body.counts.followupDueToday === 0, 'GET: counts for all views (today active only · 예정 tomorrow..+7 · followup v18 includes 취소 row — 3 · followupDueToday Low 1)', JSON.stringify(res.body.counts || res.body));
    ok(res.body.rows[0].id === 'C20261229-AAAAAA' && res.body.rows[0].historyCount === 2, 'GET: historyCount included for repeat phone badge', JSON.stringify(res.body.rows[0] || {}).slice(0, 200));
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

    // v18: legacy outcome 미등록은 등록 거절로 정규화해 전달
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'care', created: false, row: { id: 'C20261229-AAAAAA', visitDate: '2026-12-29', visitTime: '10:00', name: '김민수', phone: '01000000001', kind: '체험', source: '네이버', status: '방문', outcome: '등록 거절', version: 2 } } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 },
      body: JSON.stringify({ action: 'save_care', id: 'C20261229-AAAAAA', version: 1, status: '방문', outcome: '미등록', callAt: '2026-12-29T01:00:00.000Z' })
    }), res);
    restoreFetch();
    var sentLegacy = JSON.parse(calls[0].init.body);
    ok(res.statusCode === 200 && sentLegacy.outcome === '등록 거절' && !('callAt' in sentLegacy),
      'v18: save_care normalizes legacy outcome 미등록 → 등록 거절 and drops callAt before upstream', [res.statusCode, sentLegacy]);

    // v18: callAt-only 레거시 패치 → 400 없이 noop 200 + 현재 행 반환 (업스트림 저장 없음)
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'care', exists: true, count: 1, rows: [{ id: 'C20261229-AAAAAA', visitDate: '2026-12-29', visitTime: '10:00', name: '김민수', phone: '01000000001', kind: '체험', source: '네이버', status: '방문', outcome: '보류', version: 4 }] } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 },
      body: JSON.stringify({ action: 'save_care', id: 'C20261229-AAAAAA', version: 4, callAt: '2026-12-29T01:00:00.000Z' })
    }), res);
    restoreFetch();
    ok(res.statusCode === 200 && res.body.ok === true && res.body.noop === true && res.body.row && res.body.row.id === 'C20261229-AAAAAA',
      'v18: callAt-only legacy patch → 200 noop (not 400) with current row', [res.statusCode, res.body]);
    ok(calls.length === 1 && calls[0].init && calls[0].init.method !== 'POST',
      'v18: callAt-only noop does not POST save_care upstream (GET mode=care only)', calls.length);

    // M4: 편집 시트 이름·번호·날짜·시간 패치를 그대로 전달
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'care', created: false, row: { id: 'C20261229-AAAAAA', visitDate: '2026-12-30', visitTime: '11:15', name: '김민수2', phone: '01000000011', kind: '체험', source: '네이버', status: '예정', outcome: '미정', version: 2 } } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 },
      body: JSON.stringify({ action: 'save_care', id: 'C20261229-AAAAAA', version: 1, name: '김민수2', phone: '010-0000-0011', visitDate: '2026-12-30', visitTime: '11:15' })
    }), res);
    restoreFetch();
    var sentIdent = JSON.parse(calls[0].init.body);
    ok(res.statusCode === 200 && sentIdent.name === '김민수2' && sentIdent.phone === '01000000011' && sentIdent.visitDate === '2026-12-30' && sentIdent.visitTime === '11:15',
      'M4: save_care patch forwards name/phone/visitDate/visitTime', [res.statusCode, sentIdent]);

    // M5: 새 기록 save_care 에 clientKey → 업스트림 refId 로 전달, 중복(created:false, deduped:true) 응답 전달
    var CK1 = 'care_12345678-1234-4234-8234-123456789abc';
    calls = mockFetch(function () { return { ok: true, payload: { ok: true, mode: 'care', created: false, deduped: true, row: { id: 'C20261229-AAAAAA', visitDate: '2026-12-29', visitTime: '10:00', name: '김민수', phone: '01000000001', kind: '체험', source: '기타', status: '예정', outcome: '미정', refId: CK1, version: 1 } } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 },
      body: JSON.stringify({ action: 'save_care', clientKey: CK1, name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29' })
    }), res);
    restoreFetch();
    var sentCreate = JSON.parse(calls[0].init.body);
    ok(res.statusCode === 200 && res.body.created === false && res.body.deduped === true && res.body.row.id === 'C20261229-AAAAAA',
      'M5: save_care create with clientKey returns deduped existing row (created:false, deduped:true)', res.body);
    ok(sentCreate.action === 'save_care' && sentCreate.refId === CK1 && !('clientKey' in sentCreate) && !('id' in sentCreate),
      'M5: clientKey mapped to upstream refId on create (no extra field sent)', sentCreate);

    // M5: 잘못된 clientKey 는 업스트림 호출 없이 400
    calls = mockFetch(function () { return { ok: true, payload: { ok: true } }; });
    res = fakeRes();
    await handler(fakeReq({
      method: 'POST', headers: { host: 'dayoftraining.vercel.app', cookie: 'dot_care_session=' + renewed1 },
      body: JSON.stringify({ action: 'save_care', clientKey: 'bad key', name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29' })
    }), res);
    restoreFetch();
    ok(res.statusCode === 400 && res.body.field === 'clientKey' && calls.length === 0, 'M5: invalid clientKey → 400 without upstream call', [res.statusCode, res.body]);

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
