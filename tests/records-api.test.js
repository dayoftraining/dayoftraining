/* eslint-disable no-console */
/**
 * /api/records 테스트 — /wod 단일 로그인(dot_wod_member v2 세션) 통합 · 보드 공개 · 닉네임 수정
 *
 * 실행: python3 tests/run-tests.py (api/records.js 를 먼저 올린다 · care-crypto-shim.js 필요)
 *  - dot_wod_member 쿠키가 유효하면 이름·뒷4자리는 서버가 쿠키에서 꺼내 쓴다(클라이언트가 다시 보내지 않는다)
 *  - 쿠키 없으면 레거시 name+last4 경로 유지 · 만료·변조된 쿠키만 있고 이름도 없으면 401
 *  - add: public:false → upstream 에 public:false 전달 · 응답 record.public
 *  - nickname: action=set_nickname 으로 upstream 호출
 *  - board: 공개가 아닌 항목(public:false)은 응답에서도 뺀다 (구버전 Apps Script 안전 필터)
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
  if (!handler) { record('api/records.js loaded', false, 'module.exports missing'); finish(); return; }

  var SESSION_SECRET = 'test-session-secret-0123456789abcdef';
  var shim = window.__DOT_CARE_SHIM;
  function hexToBytes(h) { var a = new Uint8Array(h.length / 2); for (var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
  function bytesToHex(u) { var s = ''; for (var i = 0; i < u.length; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16); return s; }
  function memberToken(iatSec, expSec, secret, session) {
    var s = secret || SESSION_SECRET;
    var iat = iatSec != null ? iatSec : Math.floor(Date.now() / 1000);
    var exp = expSec != null ? expSec : iat + 4838400;
    var sess = session || { name: '김회원', last4: '4821' };
    var encKey = shim.hmacHex(s, 'dot-wod-member-v2-enc');
    var sigKey = shim.hmacHex(s, 'dot-wod-member-v2-sig');
    var mkKey = shim.hmacHex(s, 'dot-wod-member-v2-mk');
    var ivHex = '0123456789abcdef01234567';
    var cipher = window.require('crypto').createCipheriv('aes-256-gcm', hexToBytes(encKey), hexToBytes(ivHex));
    cipher.setAAD(new TextEncoder().encode('v2|' + iat + '|' + exp));
    var k = shim.hmacHex(mkKey, String(sess.name).toLowerCase() + '|' + sess.last4).slice(0, 12);
    var ct = cipher.update(new TextEncoder().encode(JSON.stringify({ n: sess.name, l: sess.last4, k: k })));
    cipher.final();
    var payload = 'v2.' + iat + '.' + exp + '.' + ivHex + '.' + bytesToHex(ct) + '.' + bytesToHex(cipher.getAuthTag());
    return payload + '.' + shim.hmacHex(sigKey, payload);
  }
  function cookieHeader() { return 'foo=bar; dot_wod_member=' + memberToken(); }

  var upstreamCalls = [];
  var BOARD_ENTRIES = [
    { id: 'r1', date: '2027-01-02', classType: '하이브리드', name: '김회원', nickname: '데드왕', displayName: '데드왕', memberKey: 'abcdef123456', exercise: 'Back Squat', value: '105', unit: 'kg', createdAt: '2027-01-02T01:00:00.000Z' },
    { id: 'r2', date: '2027-01-02', classType: '하이브리드', name: '김회원', nickname: '', displayName: '김회원', memberKey: 'abcdef123456', exercise: 'Deadlift', value: '140', unit: 'kg', public: false, createdAt: '2027-01-02T01:05:00.000Z' }
  ];
  window.fetch = function (url, init) {
    var u = new URL(String(url));
    var body = init && init.body ? JSON.parse(init.body) : null;
    upstreamCalls.push({ url: String(url), mode: u.searchParams.get('mode'), name: u.searchParams.get('name'), last4: u.searchParams.get('last4'), method: (init && init.method) || 'GET', body: body });
    var json;
    var mode = u.searchParams.get('mode');
    if (body && body.action === 'add') {
      json = { ok: true, record: { id: 'new1', date: body.date, classType: body.classType || '', name: body.name, nickname: body.nickname || '', exercise: body.exercise, value: body.value, unit: body.unit, note: body.note || '', public: body.public !== false, createdAt: '2027-01-02T02:00:00.000Z' } };
    } else if (body && body.action === 'delete') {
      json = { ok: true, deleted: true, id: body.id };
    } else if (body && body.action === 'set_nickname') {
      json = { ok: true, mode: 'nickname', name: body.name, nickname: body.nickname, updated: 2 };
    } else if (mode === 'me') {
      json = { ok: true, mode: 'me', name: u.searchParams.get('name'), nickname: '데드왕', count: 2, records: [
        { id: 'r1', date: '2027-01-02', classType: '하이브리드', name: u.searchParams.get('name'), exercise: 'Back Squat', value: '105', unit: 'kg', note: '', public: true, createdAt: '2027-01-02T01:00:00.000Z' },
        { id: 'r2', date: '2027-01-02', classType: '하이브리드', name: u.searchParams.get('name'), exercise: 'Deadlift', value: '140', unit: 'kg', note: '비공개', public: false, createdAt: '2027-01-02T01:05:00.000Z' }
      ] };
    } else if (mode === 'board') {
      json = { ok: true, mode: 'board', date: u.searchParams.get('date'), entries: BOARD_ENTRIES };
    } else {
      json = { ok: false, error: 'bad_request' };
    }
    return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve(JSON.stringify(json)); } });
  };

  var ENV = { RECORDS_SCRIPT_URL: 'https://script.example/exec', RECORDS_API_SECRET: 's3cr3t', SESSION_SECRET: SESSION_SECRET };
  async function call(method, url, opts) {
    opts = opts || {};
    window.process.env = Object.assign({}, ENV, opts.env || {});
    var res = {
      statusCode: 0,
      headers: {},
      setHeader: function (k, v) { this.headers[k] = v; },
      end: function (b) { this.body = b; }
    };
    var req = { method: method, url: url, headers: opts.headers || { host: 'dayoftraining.vercel.app' } };
    if (opts.body !== undefined) req.body = JSON.stringify(opts.body);
    await handler(req, res);
    var parsed = null;
    try { parsed = JSON.parse(res.body); } catch (e) {}
    return { status: res.statusCode, json: parsed, raw: res.body };
  }
  function lastCall() { return upstreamCalls[upstreamCalls.length - 1]; }

  (async function () {
    /* 1) GET me — 세션 쿠키만으로 (쿼리에 이름·뒷4자리 없음) */
    upstreamCalls = [];
    var rMe = await call('GET', '/api/records?mode=me', { headers: { cookie: cookieHeader() } });
    ok(rMe.status === 200 && rMe.json.ok === true && rMe.json.name === '김회원', 'GET me with member cookie → 200 (name from session)', rMe.raw && rMe.raw.slice(0, 120));
    ok(lastCall() && lastCall().mode === 'me' && lastCall().name === '김회원' && lastCall().last4 === '4821', 'GET me passes session name/last4 to upstream (client never sent them)', JSON.stringify(lastCall()));
    ok(rMe.raw.indexOf('4821') < 0, 'GET me response never exposes last4');
    var pubById = {}; rMe.json.records.forEach(function (r) { pubById[r.id] = r.public; });
    ok(pubById.r2 === false && pubById.r1 === true, 'GET me records carry public true/false', JSON.stringify(pubById));
    ok(rMe.json.prs && rMe.json.prs.length === 2, 'GET me returns prs (PR list)');

    /* 2) GET me — 쿠키 없으면 레거시 name+last4, 만료 쿠키만 있으면 401 */
    var rLegacy = await call('GET', '/api/records?mode=me&name=%EA%B9%80%ED%9A%8C%EC%9B%90&last4=4821');
    ok(rLegacy.status === 200 && rLegacy.json.ok === true, 'legacy GET me with name+last4 (no cookie) still works');
    var rNoIdent = await call('GET', '/api/records?mode=me');
    ok(rNoIdent.status === 400 && rNoIdent.json.field === 'name', 'GET me without cookie or name → 400 field=name');
    var rStale = await call('GET', '/api/records?mode=me', { headers: { cookie: 'dot_wod_member=' + memberToken(Math.floor(Date.now() / 1000) - 4838400 - 10, Math.floor(Date.now() / 1000) - 10) } });
    ok(rStale.status === 401 && rStale.json.error === 'unauthorized', 'GET me with expired member cookie and no legacy name → 401 unauthorized', rStale.raw);

    /* 3) POST add — 세션 쿠키로 이름·뒷4자리 없이 저장 */
    upstreamCalls = [];
    var rAdd = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', classType: '하이브리드', nickname: '데드왕', exercise: 'Back Squat', value: '110', unit: 'kg', note: '' } });
    ok(rAdd.status === 201 && rAdd.json.ok === true && rAdd.json.record.id === 'new1', 'POST add with member cookie (no name/last4) → 201', rAdd.raw);
    var uc = lastCall();
    ok(uc && uc.body && uc.body.name === '김회원' && uc.body.last4 === '4821' && uc.body.public === true, 'add forwards session name/last4 + public:true to upstream', JSON.stringify(uc && uc.body));
    ok(rAdd.json.record.public === true, 'add response record.public true');

    upstreamCalls = [];
    var rPriv = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', exercise: 'Deadlift', value: '150', unit: 'kg', public: false } });
    ok(rPriv.status === 201 && lastCall().body.public === false && rPriv.json.record.public === false, 'add public:false forwards public:false and returns record.public false', JSON.stringify(lastCall().body));

    upstreamCalls = [];
    var rAddNoIdent = await call('POST', '/api/records', { body: { action: 'add', date: '2027-01-02', exercise: 'Deadlift', value: '1', unit: 'kg' } });
    ok(rAddNoIdent.status === 400 && rAddNoIdent.json.field === 'name', 'POST add without cookie or name → 400 field=name');

    /* 4) POST delete — id 만 보내도 세션에서 이름·뒷4자리 */
    upstreamCalls = [];
    var rDel = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'delete', id: 'r1' } });
    ok(rDel.status === 200 && rDel.json.deleted === true && lastCall().body.action === 'delete' && lastCall().body.name === '김회원' && lastCall().body.last4 === '4821', 'POST delete with cookie sends id + session identity to upstream', rDel.raw);

    /* 5) POST nickname — set_nickname 프록시 */
    upstreamCalls = [];
    var rNick = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'nickname', nickname: '스쿼트신' } });
    ok(rNick.status === 200 && rNick.json.ok === true && rNick.json.nickname === '스쿼트신', 'POST nickname → 200', rNick.raw);
    ok(lastCall().body.action === 'set_nickname' && lastCall().body.nickname === '스쿼트신' && lastCall().body.name === '김회원' && lastCall().body.last4 === '4821', 'nickname proxies set_nickname with session identity', JSON.stringify(lastCall().body));
    var rNickLong = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'nickname', nickname: '가'.repeat(17) } });
    ok(rNickLong.status === 400 && rNickLong.json.field === 'nickname', 'nickname over 16 chars → 400 field=nickname');

    /* 6) GET board — public:false 항목은 안전 필터로도 빠진다 */
    var rBoard = await call('GET', '/api/records?mode=board&date=2027-01-02');
    ok(rBoard.status === 200 && rBoard.json.ok === true, 'GET board → 200');
    var exNames = [];
    (rBoard.json.groups || []).forEach(function (g) { exNames.push(g.exercise); });
    eq(exNames, ['Back Squat'], 'board response drops public:false entry even if upstream sent it (v24 safety filter)');
    ok(rBoard.raw.indexOf('4821') < 0 && rBoard.raw.indexOf('"note"') < 0, 'board response has no last4/note');

    /* 7) 내부 함수 */
    var iv = handler._internals;
    ok(iv.parsePublicFlag(false) === false && iv.parsePublicFlag('N') === false && iv.parsePublicFlag('false') === false && iv.parsePublicFlag(undefined) === true && iv.parsePublicFlag(true) === true, 'parsePublicFlag: only explicit false/N/no/0/off hide from board');
    ok(iv.verifyMemberToken(memberToken(), SESSION_SECRET).name === '김회원' && iv.verifyMemberToken(memberToken(), SESSION_SECRET).last4 === '4821', 'verifyMemberToken decrypts session');
    ok(iv.verifyMemberToken(memberToken(), 'other-secret-0123456789abcdefghij') === null, 'verifyMemberToken rejects other secret');
    ok(iv.verifyMemberToken(memberToken(), '') === null, 'verifyMemberToken rejects missing secret');

    finish();
  })().catch(function (e) {
    record('records-api suite ran', false, e && e.stack || e);
    finish();
  });

  function finish() {
    var passed = results.filter(function (r) { return r.ok; }).length;
    var failed = results.length - passed;
    window.__DOT_RECORDS_API_TEST_RESULTS = { suite: 'records-api', total: results.length, passed: passed, failed: failed, results: results };
    if (typeof console !== 'undefined') {
      results.forEach(function (r) { if (!r.ok) console.error('[FAIL] ' + r.name + (r.detail ? ' — ' + r.detail : '')); });
      console.log('[records-api] ' + passed + '/' + results.length + ' passed' + (failed ? ' · ' + failed + ' FAILED' : ''));
    }
  }
})();
