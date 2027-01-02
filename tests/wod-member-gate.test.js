/* eslint-disable no-console */
/**
 * /wod 회원 확인 게이트(2027-01-02 · 8주 고정 쿠키) 단위 테스트
 *
 * 실행: python3 tests/run-tests.py (api/wod.js 를 올린 페이지에 이 파일을 이어 붙인다)
 *  - POST /api/wod?action=login { name, phone } → 바디코디 Open API GET /members?phone=... (모킹)
 *      · status ACTIVE && hasActivePass true (USABLE·PAUSED·FUTURE) → dot_wod_member 56일(4838400초) 서명 쿠키
 *      · 만료·미보유 403 · 이름/번호 불일치 401 · 잘못된 형식 400 · IP 1분 10회 초과 429
 *      · 쿠키 v1.<iat>.<exp>.<sig> — PII(memberId·이름·전화번호) 없음
 *  - GET /api/wod: dot_coach_session · dot_team_read · dot_wod_member · (레거시) WOD_ACCESS_KEY 중 하나 필요(없으면 401)
 *      · 응답은 모두 no-store · !coach 면 stripPublicTitles 유지 · 회원 쿠키는 바디코디를 다시 부르지 않는다
 *  - POST /api/wod?action=session|logout · cross-origin POST 403 · 업스트림 장애 안전 메시지
 */
(function () {
  'use strict';
  var results = [];
  function record(name, ok, detail) {
    results.push({ name: name, ok: !!ok, detail: ok ? '' : String(detail == null ? '' : detail).slice(0, 500) });
  }
  function ok(cond, name, detail) { record(name, cond, detail); }
  function eq(actual, expected, name) {
    var a = JSON.stringify(actual), b = JSON.stringify(expected);
    record(name, a === b, 'expected ' + b + ' got ' + a);
  }

  var handler = window.module && window.module.exports;
  if (!handler) { results.push({ name: 'api/wod.js loaded', ok: false, detail: 'module.exports missing' }); finish(); return; }

  var SESSION_SECRET = 'test-session-secret-0123456789abcdef';
  var COACH_PIN = 'test-pin-4321';
  var TEAM_CODE = 'AB12CI34';
  var BODYCODI_KEY = 'test-bodycodi-key';

  /* ── 가짜 회원 (실제 회원 아님) ── */
  var MEMBERS = [
    { memberId: 'M-USABLE-1', name: '김유저', phone: '010-1111-2222', status: 'ACTIVE', hasActivePass: true, activePassCount: 1, passState: 'USABLE' },
    { memberId: 'M-PAUSED-1', name: '박정지', phone: '010-2222-3333', status: 'ACTIVE', hasActivePass: true, activePassCount: 1, passState: 'PAUSED' },
    { memberId: 'M-FUTURE-1', name: '이예정', phone: '010-3333-4444', status: 'ACTIVE', hasActivePass: true, activePassCount: 1, passState: 'FUTURE' },
    { memberId: 'M-NOPASS-1', name: '최만료', phone: '010-4444-5555', status: 'ACTIVE', hasActivePass: false, activePassCount: 0, passState: null },
    { memberId: 'M-INACTIVE-1', name: '정탈퇴', phone: '010-5555-6666', status: 'WITHDRAWN', hasActivePass: true, activePassCount: 1, passState: 'USABLE' },
    { memberId: 'M-PAGED-1', name: '한페이지', phone: '010-6666-7777', status: 'ACTIVE', hasActivePass: true, activePassCount: 1, passState: 'USABLE' }
  ];

  var bodiCalls = [];
  var scriptCalls = [];
  var BODI_MODE = 'ok';

  var SCRIPT_WOD = {
    ok: true, mode: 'wod', date: '2027-01-02', classType: '하이브리드',
    title: 'Team of 3 · 16min ON / 1min OFF × 2R', subtitle: 'Team of 3',
    body: '1. 6 BB Hang Clean & Jerk → 30sec Ski Sprint\n2. 6 BB Floor Press → 30sec Treadmill Sprint',
    tab: '1-2월 통합 스케줄', row: 5, col: 4,
    special: { tab: '스페셜 클래스', row: 7, title: '스페셜 제목', body: '1. 10 KB Swing' }
  };
  var SCRIPT_ALL = {
    ok: true, mode: 'wod_all',
    entries: [
      { date: '2027-01-01', classType: '컨디셔닝', title: '제목1', body: 'Row\nBike' },
      { date: '2027-01-02', classType: '하이브리드', title: 'Team of 3 · 16min ON / 1min OFF × 2R', body: '1. 6 BB Hang Clean & Jerk → 30sec Ski Sprint' }
    ],
    specials: [{ date: '2027-01-02', title: '스페셜 제목', body: '1. 10 KB Swing', hasBody: true }]
  };

  window.fetch = function (url, options) {
    var u = String(url);
    var parsed = new URL(u);
    if (parsed.hostname === 'openapi.bodycodi.com') {
      bodiCalls.push({ url: u, phone: parsed.searchParams.get('phone'), page: Number(parsed.searchParams.get('page') || 1), auth: (options && options.headers && options.headers.Authorization) || '', method: (options && options.method) || 'GET' });
      if (BODI_MODE === 'reject') return Promise.reject(new Error('network down'));
      if (BODI_MODE === 'abort') { var e = new Error('aborted'); e.name = 'AbortError'; return Promise.reject(e); }
      if (BODI_MODE === 'http500') return Promise.resolve({ ok: false, status: 500, text: function () { return Promise.resolve('internal secret upstream body'); } });
      if (BODI_MODE === 'badjson') return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve('<html>oops</html>'); } });
      var phone = parsed.searchParams.get('phone') || '';
      var page = Number(parsed.searchParams.get('page') || 1);
      var size = Number(parsed.searchParams.get('size') || 100);
      var hit = MEMBERS.filter(function (m) { return m.phone.replace(/\D/g, '') === phone; });
      var json;
      if (hit.length && hit[0].memberId === 'M-PAGED-1') {
        // 페이지네이션: 1페이지 빈 결과 + hasMore, 2페이지에 회원
        json = page === 1 ? { data: [], hasMore: true, total: null } : { data: hit, hasMore: false, total: null };
      } else {
        json = { data: page === 1 ? hit.slice(0, size) : [], hasMore: false, total: hit.length };
      }
      return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve(JSON.stringify(json)); } });
    }
    if (parsed.hostname === 'script.example') {
      scriptCalls.push(u);
      var mode = parsed.searchParams.get('mode');
      var js = mode === 'wod_all' ? SCRIPT_ALL : mode === 'wod' ? SCRIPT_WOD : { ok: false, error: 'bad_request' };
      return Promise.resolve({ ok: true, status: 200, headers: { get: function () { return 'application/json'; } }, text: function () { return Promise.resolve(JSON.stringify(js)); } });
    }
    return Promise.reject(new Error('unexpected fetch ' + u));
  };

  function shim() { return window.__DOT_CARE_SHIM; }

  /* 쿠키 빌더 — 서버(api/wod.js)와 같은 v2 규칙을 테스트에서 독립적으로 계산한다
     v2.<iat>.<exp>.<iv>.<ct>.<tag>.<sig> · AES-256-GCM 최소 세션 { n, l, k } */
  function hexToBytes(h) { var a = new Uint8Array(h.length / 2); for (var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
  function bytesToHex(u) { var s = ''; for (var i = 0; i < u.length; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16); return s; }
  function memberToken(iatSec, expSec, secret, extraBug, session) {
    var s = secret || SESSION_SECRET;
    var c = shim();
    var iat = iatSec != null ? iatSec : Math.floor(Date.now() / 1000);
    var exp = expSec != null ? expSec : iat + 4838400;
    var sess = session || { name: '김유저', last4: '2222' };
    var encKey = c.hmacHex(s, 'dot-wod-member-v2-enc');
    var sigKey = c.hmacHex(s, 'dot-wod-member-v2-sig');
    var mkKey = c.hmacHex(s, 'dot-wod-member-v2-mk');
    var k = c.hmacHex(mkKey, String(sess.name).toLowerCase() + '|' + sess.last4).slice(0, 12);
    var ivHex = '0123456789abcdef01234567';
    var cipher = window.require('crypto').createCipheriv('aes-256-gcm', hexToBytes(encKey), hexToBytes(ivHex));
    cipher.setAAD(new TextEncoder().encode('v2|' + iat + '|' + exp));
    var ct = cipher.update(new TextEncoder().encode(JSON.stringify({ n: sess.name, l: sess.last4, k: k })));
    cipher.final();
    var tagHex = bytesToHex(cipher.getAuthTag());
    var ctHex = bytesToHex(ct);
    if (extraBug === 'tamper_ct') ctHex = (ctHex[0] === 'a' ? 'b' : 'a') + ctHex.slice(1);
    var payload = 'v2.' + iat + '.' + exp + '.' + ivHex + '.' + ctHex + '.' + tagHex;
    var sig = c.hmacHex(sigKey, payload);
    if (extraBug === 'tamper') sig = (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1);
    return payload + '.' + sig;
  }
  function coachToken(expMs, secret, pin) {
    var s = secret || SESSION_SECRET;
    var key = shim().hmacHex(s, 'dot-coach-session-v1:' + (pin || COACH_PIN));
    var payload = 'v1.' + (expMs != null ? expMs : Date.now() + 86400000) + '.0123456789abcdef01234567';
    return payload + '.' + shim().hmacHex(key, payload);
  }
  function teamToken(expMs, secret, code) {
    var s = secret || SESSION_SECRET;
    var key = shim().hmacHex(s, 'dot-team-read-v1:' + (code || TEAM_CODE));
    var payload = 'v1.' + (expMs != null ? expMs : Date.now() + 86400000) + '.abcdef0123456789abcdef01';
    return payload + '.' + shim().hmacHex(key, payload);
  }

  var BASE_ENV = {
    RECORDS_SCRIPT_URL: 'https://script.example/exec',
    RECORDS_API_SECRET: 's3cr3t',
    SESSION_SECRET: SESSION_SECRET,
    COACH_EDIT_PIN: COACH_PIN,
    TEAM_READ_CODE: TEAM_CODE,
    BODYCODI_API_KEY: BODYCODI_KEY
  };
  function env(over) { return Object.assign({}, BASE_ENV, over || {}); }

  var ipSeq = 0;
  async function call(envObj, method, url, opts) {
    opts = opts || {};
    window.process.env = envObj;
    var res = {
      statusCode: 0,
      headers: {},
      setHeader: function (k, v) { this.headers[k] = v; },
      end: function (b) { this.body = b; }
    };
    var headers = Object.assign({ host: 'dayoftraining.vercel.app' }, opts.headers || {});
    var req = { method: method, url: url, headers: headers };
    if (opts.body !== undefined) req.body = opts.body;
    await handler(req, res);
    var parsed = null;
    try { parsed = JSON.parse(res.body); } catch (e) {}
    return { status: res.statusCode, json: parsed, headers: res.headers, raw: res.body };
  }

  function cookieOf(headers) {
    var sc = headers && headers['Set-Cookie'];
    if (Array.isArray(sc)) return sc.join('\n');
    return String(sc || '');
  }
  function memberCookieVal(iat, exp, secret, bug) {
    return 'dot_wod_member=' + memberToken(iat, exp, secret, bug);
  }
  function loginBody(name, phone) { return JSON.stringify({ name: name, phone: phone }); }
  function login(envObj, name, phone, ip, extraHeaders) {
    return call(envObj, 'POST', '/api/wod?action=login', {
      body: loginBody(name, phone),
      headers: Object.assign({ 'content-type': 'application/json', 'x-forwarded-for': ip || ('198.51.100.' + (++ipSeq)) }, extraHeaders || {})
    });
  }

  (async function () {
    /* ── 1) 로그인 성공 — USABLE · PAUSED · FUTURE 모두 허용 ── */
    bodiCalls = [];
    var rU = await login(env(), '김유저', '010-1111-2222', '198.51.100.1');
    ok(rU.status === 200 && rU.json && rU.json.ok === true && rU.json.authenticated === true && rU.json.member === true, 'login: ACTIVE + USABLE → 200 authenticated member', rU.raw);
    var sc = cookieOf(rU.headers);
    ok(/^dot_wod_member=v2\.\d{10}\.\d{10}\.[0-9a-f]{24}\.[0-9a-f]+\.[0-9a-f]{32}\.[a-f0-9]{64}/.test(sc), 'login: sets dot_wod_member v2.<iat>.<exp>.<iv>.<ct>.<tag>.<sig>', sc.slice(0, 90));
    ok(/;\s*Path=\//.test(sc) && /HttpOnly/i.test(sc) && /Secure/i.test(sc) && /SameSite=Strict/i.test(sc) && /Max-Age=4838400/.test(sc), 'login: cookie has Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=4838400', sc.slice(-120));
    var tok = sc.replace(/^dot_wod_member=/, '').split(';')[0];
    var tp = tok.split('.');
    ok(Number(tp[2]) - Number(tp[1]) === 4838400 && Number(tp[2]) * 1000 - Date.now() > 56 * 86400000 - 60000, 'login: exp = iat + 4838400s (8 weeks fixed)', tp.slice(0, 3).join('.'));
    ok(rU.json.exp === Number(tp[2]) * 1000, 'login: response exp is epoch ms of cookie exp');
    ok(/^v2\.\d{10}\.\d{10}\.[0-9a-f]{24}\.[0-9a-f]+\.[0-9a-f]{32}\.[a-f0-9]{64}$/.test(tok) && tok.indexOf('김유저') < 0 && tok.indexOf('2222') < 0 && tok.indexOf('11112222') < 0 && tok.indexOf('01011112222') < 0 && tok.indexOf('M-USABLE') < 0 && tok.indexOf('김') < 0, 'cookie value is v2 signed/encrypted hex only — no plaintext name/phone/memberId', tok.slice(0, 40));
    var sessOk = shim() && handler._internals.verifyMemberToken(tok, SESSION_SECRET);
    ok(sessOk && sessOk.ok === true && sessOk.session && sessOk.session.name === '김유저' && sessOk.session.last4 === '2222' && /^[0-9a-f]{12}$/.test(sessOk.session.memberKey), 'cookie decrypts to minimal session { name, last4, memberKey hash } only', JSON.stringify(sessOk && sessOk.session));
    ok(!/김유저|1111|M-USABLE|01011112222/.test(rU.raw), 'login response JSON contains no name/phone/memberId');
    ok(bodiCalls.length === 1 && bodiCalls[0].phone === '01011112222' && bodiCalls[0].auth === 'Bearer ' + BODYCODI_KEY && bodiCalls[0].method === 'GET', 'login: Bodycodi GET /members?phone=<digits> with Bearer key', JSON.stringify(bodiCalls));
    ok(bodiCalls[0].url.indexOf('page=1') >= 0 && bodiCalls[0].url.indexOf('size=100') >= 0, 'login: Bodycodi lookup paginates with page/size');

    var rP = await login(env(), '박정지', '01022223333', '198.51.100.2');
    ok(rP.status === 200 && rP.json.authenticated === true, 'login: ACTIVE + PAUSED (hasActivePass true) → allowed', rP.raw);
    var rF = await login(env(), '이예정', '010-3333-4444', '198.51.100.3');
    ok(rF.status === 200 && rF.json.authenticated === true, 'login: ACTIVE + FUTURE (hasActivePass true) → allowed', rF.raw);

    // 공백·하이픈·대소문자 정리
    var rTrim = await login(env(), '  김유저  ', '010 1111 2222', '198.51.100.4');
    ok(rTrim.status === 200 && rTrim.json.authenticated === true, 'login: trims spaces in name and strips spaces/hyphens in phone', rTrim.raw);

    // 페이지네이션 (hasMore → 다음 페이지)
    bodiCalls = [];
    var rPage = await login(env(), '한페이지', '010-6666-7777', '198.51.100.5');
    ok(rPage.status === 200 && rPage.json.authenticated === true && bodiCalls.length === 2 && bodiCalls[1].page === 2, 'login: follows hasMore pagination to find the member', JSON.stringify(bodiCalls.map(function (c) { return c.page; })));

    /* ── 2) 거절 — 이용권 없음 / 비활성 / 불일치 ── */
    var rNo = await login(env(), '최만료', '010-4444-5555', '198.51.100.6');
    ok(rNo.status === 403 && rNo.json && rNo.json.error === 'no_active_pass' && rNo.json.message === '현재 이용 중인 회원권이 확인되지 않아요. 센터에 문의해 주세요.', 'login: hasActivePass false → 403 with exact message', rNo.raw);
    ok(!/Set-Cookie/.test(JSON.stringify(Object.keys(rNo.headers))), 'login: no cookie issued when no active pass');
    var rInactive = await login(env(), '정탈퇴', '010-5555-6666', '198.51.100.7');
    ok(rInactive.status === 403 && rInactive.json.error === 'no_active_pass', 'login: non-ACTIVE status → 403 no_active_pass', rInactive.raw);

    var rNameMiss = await login(env(), '김다른', '010-1111-2222', '198.51.100.8');
    ok(rNameMiss.status === 401 && rNameMiss.json.error === 'member_not_found' && rNameMiss.json.message === '이름과 휴대폰 번호를 다시 확인해 주세요.', 'login: phone matches but name differs → 401 mismatch message', rNameMiss.raw);
    var rPhoneMiss = await login(env(), '김유저', '010-9999-8888', '198.51.100.9');
    ok(rPhoneMiss.status === 401 && rPhoneMiss.json.message === '이름과 휴대폰 번호를 다시 확인해 주세요.', 'login: unknown phone → 401 same mismatch message (no info leak)', rPhoneMiss.raw);
    ok(rNameMiss.json.message === rPhoneMiss.json.message, 'login: name mismatch and unknown phone share the same message');
    ok(!/Set-Cookie/.test(JSON.stringify(Object.keys(rNameMiss.headers))), 'login: no cookie on mismatch');

    /* ── 3) 잘못된 입력 ── */
    var rBadName = await login(env(), '   ', '010-1111-2222', '198.51.100.10');
    ok(rBadName.status === 400 && rBadName.json.field === 'name', 'login: blank name → 400 field=name', rBadName.raw);
    var rLongName = await login(env(), '가'.repeat(31), '010-1111-2222', '198.51.100.11');
    ok(rLongName.status === 400 && rLongName.json.field === 'name', 'login: name over 30 chars → 400', rLongName.raw);
    var rBadPhone1 = await login(env(), '김유저', '12345', '198.51.100.12');
    ok(rBadPhone1.status === 400 && rBadPhone1.json.field === 'phone', 'login: short/invalid phone → 400 field=phone', rBadPhone1.raw);
    var rBadPhone2 = await login(env(), '김유저', '020-1111-2222', '198.51.100.13');
    ok(rBadPhone2.status === 400 && rBadPhone2.json.field === 'phone', 'login: phone not starting with 01 → 400', rBadPhone2.raw);
    var rBadPhone3 = await login(env(), '김유저', '010-1111-2222-9', '198.51.100.14');
    ok(rBadPhone3.status === 400, 'login: 12-digit phone → 400');
    var rNotJson = await call(env(), 'POST', '/api/wod?action=login', { body: 'not-json', headers: { 'x-forwarded-for': '198.51.100.15' } });
    ok(rNotJson.status === 400 && rNotJson.json.field === 'body', 'login: non-JSON body → 400', rNotJson.raw);
    var rArrBody = await call(env(), 'POST', '/api/wod?action=login', { body: '[]', headers: { 'x-forwarded-for': '198.51.100.16' } });
    ok(rArrBody.status === 400, 'login: JSON array body → 400');
    var rUnknownAction = await call(env(), 'POST', '/api/wod?action=nope', { body: '{}', headers: { 'x-forwarded-for': '198.51.100.17' } });
    ok(rUnknownAction.status === 400, 'POST unknown action → 400');
    var rPut = await call(env(), 'PUT', '/api/wod', { body: '{}' });
    ok(rPut.status === 405 && rPut.json.error === 'method_not_allowed', 'PUT /api/wod → 405 method_not_allowed', rPut.raw);

    /* ── 4) cross-origin POST 차단 ── */
    var rXOrigin = await login(env(), '김유저', '010-1111-2222', '198.51.100.18', { origin: 'https://evil.example' });
    ok(rXOrigin.status === 403 && rXOrigin.json.error === 'bad_origin', 'POST cross-origin → 403 bad_origin', rXOrigin.raw);
    var rXSite = await login(env(), '김유저', '010-1111-2222', '198.51.100.19', { 'sec-fetch-site': 'cross-site' });
    ok(rXSite.status === 403 && rXSite.json.error === 'bad_origin', 'POST Sec-Fetch-Site cross-site → 403', rXSite.raw);
    var rSameOrigin = await login(env(), '김유저', '010-1111-2222', '198.51.100.20', { origin: 'https://dayoftraining.vercel.app', 'sec-fetch-site': 'same-origin' });
    ok(rSameOrigin.status === 200 && rSameOrigin.json.authenticated === true, 'POST same-origin passes origin check', rSameOrigin.raw);

    /* ── 5) 로그인 속도 제한 — 같은 IP 1분에 10회까지, 11회째 429 ── */
    var ipRate = '203.0.113.77';
    var statuses = [];
    for (var i = 0; i < 11; i++) {
      var rr = await login(env(), '김유저', '010-1111-2222', ipRate);
      statuses.push(rr.status);
    }
    ok(statuses.slice(0, 10).every(function (s) { return s === 200; }) && statuses[10] === 429, 'rate limit: first 10 attempts from one IP allowed, 11th → 429', statuses.join(','));
    var rOtherIp = await login(env(), '김유저', '010-1111-2222', '203.0.113.78');
    ok(rOtherIp.status === 200, 'rate limit: another IP is unaffected', rOtherIp.status);

    /* ── 6) 업스트림 장애 · 환경변수 누락 — 안전 메시지, 쿠키 없음 ── */
    BODI_MODE = 'http500';
    var r500 = await login(env(), '김유저', '010-1111-2222', '198.51.100.21');
    ok(r500.status === 502 && r500.json.error === 'upstream_http' && r500.json.message === '회원 확인 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.' && r500.raw.indexOf('internal secret') < 0, 'upstream 500 → 502 safe message, no upstream body leaked', r500.raw);
    BODI_MODE = 'reject';
    var rRej = await login(env(), '김유저', '010-1111-2222', '198.51.100.22');
    ok(rRej.status === 502 && rRej.json.error === 'upstream_unreachable', 'upstream network error → 502', rRej.raw);
    BODI_MODE = 'abort';
    var rAb = await login(env(), '김유저', '010-1111-2222', '198.51.100.23');
    ok(rAb.status === 504 && rAb.json.error === 'upstream_timeout', 'upstream timeout → 504', rAb.raw);
    BODI_MODE = 'badjson';
    var rBJ = await login(env(), '김유저', '010-1111-2222', '198.51.100.24');
    ok(rBJ.status === 502 && rBJ.json.error === 'upstream_bad_json', 'upstream bad JSON → 502', rBJ.raw);
    BODI_MODE = 'ok';
    var rNoKey = await login(env({ BODYCODI_API_KEY: '' }), '김유저', '010-1111-2222', '198.51.100.25');
    ok(rNoKey.status === 503 && rNoKey.json.error === 'not_configured', 'missing BODYCODI_API_KEY → 503 not_configured', rNoKey.raw);
    var rNoSec = await login(env({ SESSION_SECRET: '' }), '김유저', '010-1111-2222', '198.51.100.26');
    ok(rNoSec.status === 503 && rNoSec.json.error === 'missing_env', 'missing SESSION_SECRET → 503 missing_env', rNoSec.raw);
    var rWeak = await login(env({ SESSION_SECRET: 'short-secret' }), '김유저', '010-1111-2222', '198.51.100.27');
    ok(rWeak.status === 503 && rWeak.json.error === 'weak_env', 'SESSION_SECRET < 32 chars → 503 weak_env', rWeak.raw);

    /* ── 7) 세션 확인 (action=session) ── */
    var sNone = await call(env(), 'POST', '/api/wod?action=session', { body: '{}' });
    ok(sNone.status === 200 && sNone.json.authenticated === false && sNone.json.member === false && sNone.json.coach === false && sNone.json.read === false, 'session: no cookie → authenticated false', sNone.raw);
    var sMember = await call(env(), 'POST', '/api/wod?action=session', { body: '{}', headers: { cookie: memberCookieVal() } });
    ok(sMember.status === 200 && sMember.json.authenticated === true && sMember.json.member === true && sMember.json.coach === false, 'session: valid member cookie → member true', sMember.raw);
    var sCoach = await call(env(), 'POST', '/api/wod?action=session', { body: '{}', headers: { cookie: 'dot_coach_session=' + coachToken() } });
    ok(sCoach.status === 200 && sCoach.json.authenticated === true && sCoach.json.coach === true, 'session: coach cookie → coach true', sCoach.raw);
    var sRead = await call(env(), 'POST', '/api/wod?action=session', { body: '{}', headers: { cookie: 'dot_team_read=' + teamToken() } });
    ok(sRead.status === 200 && sRead.json.authenticated === true && sRead.json.read === true, 'session: team read cookie → read true', sRead.raw);

    /* ── 8) 로그아웃 ── */
    var rOut = await call(env(), 'POST', '/api/wod?action=logout', { body: '{}', headers: { cookie: memberCookieVal() } });
    var outSc = cookieOf(rOut.headers);
    ok(rOut.status === 200 && rOut.json.ok === true && /^dot_wod_member=;/.test(outSc) && /Max-Age=0/.test(outSc) && /HttpOnly/.test(outSc), 'logout: clears dot_wod_member (Max-Age=0)', outSc);

    /* ── 9) GET /api/wod 인증 게이트 ── */
    bodiCalls = [];
    var gAnon = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: {} });
    ok(gAnon.status === 401 && gAnon.json.error === 'unauthorized', 'GET no cookie → 401 unauthorized', gAnon.raw);
    ok((gAnon.headers['Cache-Control'] || '') === 'no-store', 'GET 401 Cache-Control no-store');
    var gAnonRange = await call(env(), 'GET', '/api/wod?from=2027-01-01&to=2027-01-02', { headers: {} });
    ok(gAnonRange.status === 401, 'GET range no cookie → 401');
    var gGarbage = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: 'dot_wod_member=garbage' } });
    ok(gGarbage.status === 401, 'GET malformed cookie → 401');
    var gTamper = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: memberCookieVal(null, null, SESSION_SECRET, 'tamper') } });
    ok(gTamper.status === 401, 'GET tampered signature → 401');
    var gWrongSecret = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: memberCookieVal(null, null, 'another-secret-0123456789abcdefghij') } });
    ok(gWrongSecret.status === 401, 'GET cookie signed with another secret → 401');
    var nowSec = Math.floor(Date.now() / 1000);
    var gExpired = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: memberCookieVal(nowSec - 4838400 - 10, nowSec - 10) } });
    ok(gExpired.status === 401, 'GET expired 8-week cookie → 401');
    var gShortExp = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: 'dot_wod_member=' + memberToken(nowSec, nowSec + 1000) } });
    ok(gShortExp.status === 401, 'GET correctly signed but exp != iat + 8 weeks → 401 (malformed)');
    var gBadVer = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: 'dot_wod_member=' + memberToken().replace(/^v2\./, 'v3.') } });
    ok(gBadVer.status === 401, 'GET wrong version → 401');
    var gTamperCt = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: memberCookieVal(null, null, SESSION_SECRET, 'tamper_ct') } });
    ok(gTamperCt.status === 401, 'GET tampered ciphertext (valid signature recomputed? no — sig covers ct) → 401');
    var gNoSecretEnv = await call(env({ SESSION_SECRET: '' }), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: memberCookieVal() } });
    ok(gNoSecretEnv.status === 401, 'GET member cookie with missing SESSION_SECRET → 401 (fail closed)');
    var gWeakEnv = await call(env({ SESSION_SECRET: 'x'.repeat(20) }), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: memberCookieVal() } });
    ok(gWeakEnv.status === 401, 'GET member cookie with weak SESSION_SECRET → 401');

    bodiCalls = [];
    var gOk = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: memberCookieVal() } });
    ok(gOk.status === 200 && gOk.json.ok === true && gOk.json.classType === '하이브리드' && Array.isArray(gOk.json.lines), 'GET valid member cookie → 200 WOD', gOk.raw && gOk.raw.slice(0, 120));
    ok(bodiCalls.length === 0, 'GET valid member cookie does not call Bodycodi (cookie verified by signature+exp only)', JSON.stringify(bodiCalls));
    ok(!('title' in gOk.json) && gOk.json.special && !('title' in gOk.json.special), 'member GET keeps stripPublicTitles (no title / special.title)', Object.keys(gOk.json || {}));
    ok(gOk.json.special && gOk.json.special.lines && gOk.json.special.lines.length > 0, 'member GET still returns special body lines');
    ok((gOk.headers['Cache-Control'] || '') === 'no-store', 'member GET response is no-store (never CDN-cached)');
    ok(!/M-USABLE|김유저|1111/.test(gOk.raw), 'GET response JSON contains no member PII');

    bodiCalls = [];
    var gRange = await call(env(), 'GET', '/api/wod?from=2027-01-01&to=2027-01-02&bodies=1', { headers: { cookie: memberCookieVal() } });
    ok(gRange.status === 200 && gRange.json.days['2027-01-02'] && gRange.json.days['2027-01-02'].body && gRange.json.days['2027-01-02'].body.indexOf('Hang Clean') >= 0, 'member GET range with bodies=1 → 200 with body', gRange.raw && gRange.raw.slice(0, 120));
    ok(!('title' in gRange.json.days['2027-01-02']) && !('specialTitle' in gRange.json.days['2027-01-02']), 'member GET range strips coach TITLE from days');
    ok((gRange.headers['Cache-Control'] || '') === 'no-store', 'member range response is no-store');
    ok(bodiCalls.length === 0, 'member GET range does not call Bodycodi');
    var gFresh = await call(env(), 'GET', '/api/wod?date=2027-01-02&fresh=1', { headers: { cookie: memberCookieVal() } });
    ok(gFresh.status === 200 && gFresh.headers['Cache-Control'] === 'no-store', 'member GET fresh=1 → 200 no-store');

    /* ── 10) 코치 · TV 읽기 쿠키 통과 (기존 흐름 유지) ── */
    var gCoach = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: 'dot_coach_session=' + coachToken() } });
    ok(gCoach.status === 200 && gCoach.json.title === 'Team of 3 · 16min ON / 1min OFF × 2R' && gCoach.json.special && gCoach.json.special.title === '스페셜 제목', 'coach cookie GET → 200 keeps coach TITLE / special.title', gCoach.raw && gCoach.raw.slice(0, 120));
    ok((gCoach.headers['Cache-Control'] || '') === 'no-store', 'coach GET is no-store');

    var gTeam = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: 'dot_team_read=' + teamToken() } });
    ok(gTeam.status === 200 && gTeam.json.ok === true, 'dot_team_read cookie GET → 200 (same signing rule as api/team.js)', gTeam.raw && gTeam.raw.slice(0, 120));
    ok(!('title' in gTeam.json) && gTeam.json.special && !('title' in gTeam.json.special), 'dot_team_read GET is not coach → titles stripped');
    var gTeamRange = await call(env(), 'GET', '/api/wod?from=2027-01-01&to=2027-01-02', { headers: { cookie: 'dot_team_read=' + teamToken() } });
    ok(gTeamRange.status === 200 && gTeamRange.json.days && gTeamRange.json.count === 2, 'dot_team_read range GET → 200');
    var gTeamExp = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: 'dot_team_read=' + teamToken(Date.now() - 1000) } });
    ok(gTeamExp.status === 401, 'expired dot_team_read → 401');
    var gTeamWrong = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: 'dot_team_read=' + teamToken(null, null, 'WRONG000') } });
    ok(gTeamWrong.status === 401, 'dot_team_read signed with another code → 401');
    var gTeamNoCode = await call(env({ TEAM_READ_CODE: '' }), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: 'dot_team_read=' + teamToken() } });
    ok(gTeamNoCode.status === 401, 'TEAM_READ_CODE missing → team cookie rejected (401)');
    var gCoachBad = await call(env(), 'GET', '/api/wod?date=2027-01-02', { headers: { cookie: 'dot_coach_session=v1.9999999999999.0123456789abcdef01234567.' + '0'.repeat(64) } });
    ok(gCoachBad.status === 401, 'forged coach cookie alone → 401');

    /* ── 11) 레거시 WOD_ACCESS_KEY 는 기존대로 동작 ── */
    var keyEnv = env({ WOD_ACCESS_KEY: 'legacy-access-key' });
    var gKeyAnon = await call(keyEnv, 'GET', '/api/wod?date=2027-01-02', { headers: {} });
    ok(gKeyAnon.status === 401 && /WOD_ACCESS_KEY/.test(gKeyAnon.json.message || ''), 'WOD_ACCESS_KEY set, no key → 401 key message', gKeyAnon.raw);
    var gKeyWrong = await call(keyEnv, 'GET', '/api/wod?date=2027-01-02&key=wrong', { headers: {} });
    ok(gKeyWrong.status === 401, 'WOD_ACCESS_KEY set, wrong key → 401');
    var gKeyOk = await call(keyEnv, 'GET', '/api/wod?date=2027-01-02&key=legacy-access-key', { headers: {} });
    ok(gKeyOk.status === 200 && gKeyOk.json.ok === true && !('title' in gKeyOk.json), 'WOD_ACCESS_KEY correct → 200 (legacy path kept, titles stripped)', gKeyOk.raw && gKeyOk.raw.slice(0, 100));
    var gKeyBadDate = await call(keyEnv, 'GET', '/api/wod?date=bad&key=legacy-access-key', { headers: {} });
    ok(gKeyBadDate.status === 400, 'WOD_ACCESS_KEY correct but invalid date → 400 (validation unchanged)');
    var gKeyCoach = await call(keyEnv, 'GET', '/api/wod?date=2027-01-02&key=legacy-access-key', { headers: { cookie: 'dot_coach_session=' + coachToken() } });
    ok(gKeyCoach.status === 200 && gKeyCoach.json.title, 'WOD_ACCESS_KEY + coach cookie → 200 keeps title');

    /* ── 12) 404 오류에도 타이틀 숨김 · no-store ── */
    var savedAll = SCRIPT_ALL, savedWod = SCRIPT_WOD;
    SCRIPT_WOD = { ok: false, error: 'no_wod', holiday: false, special: { tab: '스페셜 클래스', row: 9, title: '숨길 제목', body: '' } };
    var gNoWod = await call(env(), 'GET', '/api/wod?date=2027-02-01', { headers: { cookie: memberCookieVal() } });
    ok(gNoWod.status === 404 && gNoWod.json.error === 'no_wod' && gNoWod.json.special && !('title' in gNoWod.json.special) && gNoWod.headers['Cache-Control'] === 'no-store', '404 error payload hides special title for member and is no-store', gNoWod.raw);
    var gNoWodCoach = await call(env(), 'GET', '/api/wod?date=2027-02-01', { headers: { cookie: 'dot_coach_session=' + coachToken() } });
    ok(gNoWodCoach.status === 404 && gNoWodCoach.json.special && gNoWodCoach.json.special.title === '숨길 제목', '404 error payload keeps special title for coach', gNoWodCoach.raw);
    SCRIPT_ALL = savedAll; SCRIPT_WOD = savedWod;

    /* ── 13) 노출되는 내부 함수 ── */
    var iv = handler._internals || {};
    ok(iv.MEMBER_TTL_S === 4838400 && iv.MEMBER_COOKIE === 'dot_wod_member', 'internals: MEMBER_TTL_S=4838400, MEMBER_COOKIE=dot_wod_member');
    ok(iv.verifyMemberToken(memberToken(), SESSION_SECRET).ok === true && iv.verifyMemberToken(memberToken(), SESSION_SECRET).exp > Date.now(), 'internals: verifyMemberToken accepts a fresh token');
    ok(iv.phoneDigits('010-1111-2222') === '01011112222' && iv.normMemberName('  김   유저 ') === '김 유저', 'internals: phone/name normalizers');

    finish();
  })().catch(function (e) {
    record('wod-member-gate suite ran', false, e && e.stack || e);
    finish();
  });

  function finish() {
    var passed = results.filter(function (r) { return r.ok; }).length;
    var failed = results.length - passed;
    window.__DOT_WOD_MEMBER_GATE_TEST_RESULTS = { suite: 'wod-member-gate', total: results.length, passed: passed, failed: failed, results: results };
    if (typeof console !== 'undefined') {
      results.forEach(function (r) { if (!r.ok) console.error('[FAIL] ' + r.name + (r.detail ? ' — ' + r.detail : '')); });
      console.log('[wod-member-gate] ' + passed + '/' + results.length + ' passed' + (failed ? ' · ' + failed + ' FAILED' : ''));
    }
  }
})();
