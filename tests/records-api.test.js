/* eslint-disable no-console */
/**
 * /api/records 테스트 — /wod 단일 로그인(dot_wod_member v2 세션) 통합 · H1 보드 공개 · H2 인증 강제 · L7 단위
 *
 * 실행: python3 tests/run-tests.py (api/records.js 를 먼저 올린다 · care-crypto-shim.js 필요)
 *  - H2: board · me · 모든 쓰기(add·delete·nickname)는 dot_wod_member v2 세션 필수 — 없거나 만료·변조면 401.
 *        쿠키 없이 name+last4 를 보내는 레거시 경로는 제거(401). body/query 의 name·last4 는 무시(세션 우선).
 *  - H1: me 응답 supportsPrivacy(v25 1.15.0+ 만 true) · v24 에서 public:false 저장은 409 privacy_unavailable(업스트림 호출 전 차단)
 *        · v25 에서 public:false → 201 record.public false · 업스트림이 비공개를 확인하지 않으면 502 privacy_unconfirmed
 *  - add: public:false → upstream 에 public:false 전달 · nickname: action=set_nickname 으로 upstream 호출
 *  - board: 공개가 아닌 항목(public:false)은 응답에서도 뺀다 (구버전 Apps Script 안전 필터)
 *  - L7: RECORDS_UNITS 에 'm' 포함 · validateAdd 가 허용 단위(kg·lb·회·라운드·시간·m)만 받는다
 *  - api/wod.js 가 만든 토큰을 records.js 가 같은 규칙으로 검증하는지 교차 확인(window.__DOT_WOD_MEMBER_TOKENS)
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

  /* 업스트림 Apps Script 모의 — 버전(v25 1.15.0 / v24 1.14.0)을 바꿔 가며 검증 */
  var UPSTREAM = { version: '1.15.0', honorPublic: true };
  var upstreamCalls = [];
  var BOARD_ENTRIES = [
    { id: 'r1', date: '2027-01-02', classType: '하이브리드', name: '김회원', nickname: '데드왕', displayName: '데드왕', memberKey: 'abcdef123456', exercise: 'Back Squat', value: '105', unit: 'kg', createdAt: '2027-01-02T01:00:00.000Z' },
    { id: 'r2', date: '2027-01-02', classType: '하이브리드', name: '김회원', nickname: '', displayName: '김회원', memberKey: 'abcdef123456', exercise: 'Deadlift', value: '140', unit: 'kg', public: false, createdAt: '2027-01-02T01:05:00.000Z' }
  ];
  window.fetch = function (url, init) {
    var u = new URL(String(url));
    var body = init && init.body ? JSON.parse(init.body) : null;
    var mode = u.searchParams.get('mode');
    upstreamCalls.push({ url: String(url), mode: mode, name: u.searchParams.get('name'), last4: u.searchParams.get('last4'), method: (init && init.method) || 'GET', body: body });
    var json;
    if (mode === 'ping') {
      json = { ok: true, mode: 'ping', tab: '회원기록', rows: 3, secretRequired: true, version: UPSTREAM.version };
    } else if (body && body.action === 'add') {
      var rec = { id: 'new1', date: body.date, classType: body.classType || '', name: body.name, nickname: body.nickname || '', exercise: body.exercise, value: body.value, unit: body.unit, note: body.note || '', createdAt: '2027-01-02T02:00:00.000Z' };
      if (UPSTREAM.honorPublic) rec.public = body.public !== false; // v24 는 public 필드를 모른다
      json = { ok: true, record: rec };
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
  function callsOf(kind) { return upstreamCalls.filter(function (c) { return kind === 'ping' ? c.mode === 'ping' : (c.mode !== 'ping'); }); }
  var iv = handler._internals;

  function setV24() {
    UPSTREAM.version = '1.14.0';
    UPSTREAM.honorPublic = false;
    iv.resetUpstreamCapCache();
  }
  function setV25() {
    UPSTREAM.version = '1.15.0';
    UPSTREAM.honorPublic = true;
    iv.resetUpstreamCapCache();
  }

  (async function () {
    /* 1) GET me — 세션 쿠키만으로 (쿼리에 이름·뒷4자리 없음) */
    setV25();
    upstreamCalls = [];
    var rMe = await call('GET', '/api/records?mode=me', { headers: { cookie: cookieHeader() } });
    ok(rMe.status === 200 && rMe.json.ok === true && rMe.json.name === '김회원', 'GET me with member cookie → 200 (name from session)', rMe.raw && rMe.raw.slice(0, 120));
    var meCall = callsOf('call')[callsOf('call').length - 1];
    ok(meCall && meCall.mode === 'me' && meCall.name === '김회원' && meCall.last4 === '4821', 'GET me passes session name/last4 to upstream (client never sent them)', JSON.stringify(meCall));
    ok(rMe.raw.indexOf('4821') < 0, 'GET me response never exposes last4');
    var pubById = {}; rMe.json.records.forEach(function (r) { pubById[r.id] = r.public; });
    ok(pubById.r2 === false && pubById.r1 === true, 'GET me records carry public true/false', JSON.stringify(pubById));
    ok(rMe.json.prs && rMe.json.prs.length === 2, 'GET me returns prs (PR list)');
    ok(rMe.json.supportsPrivacy === true, 'H1: GET me with v25 upstream (1.15.0) → supportsPrivacy true', rMe.json.supportsPrivacy);

    /* 2) H2: 쿠키 없이 레거시 name+last4 — 이제 401 (우회 경로 제거) */
    upstreamCalls = [];
    var rLegacy = await call('GET', '/api/records?mode=me&name=%EA%B9%80%ED%9A%8C%EC%9B%90&last4=4821');
    ok(rLegacy.status === 401 && rLegacy.json.error === 'unauthorized', 'H2: legacy GET me name+last4 without cookie → 401 unauthorized', rLegacy.raw);
    ok(callsOf('call').length === 0, 'H2: legacy GET me rejected before calling upstream', JSON.stringify(upstreamCalls));
    var rNoIdent = await call('GET', '/api/records?mode=me');
    ok(rNoIdent.status === 401 && rNoIdent.json.error === 'unauthorized', 'H2: GET me without cookie → 401 unauthorized', rNoIdent.raw);
    var rStale = await call('GET', '/api/records?mode=me', { headers: { cookie: 'dot_wod_member=' + memberToken(Math.floor(Date.now() / 1000) - 4838400 - 10, Math.floor(Date.now() / 1000) - 10) } });
    ok(rStale.status === 401 && rStale.json.error === 'unauthorized', 'H2: GET me with expired member cookie → 401 unauthorized', rStale.raw);
    var rTamper = await call('GET', '/api/records?mode=me', { headers: { cookie: 'dot_wod_member=' + memberToken().slice(0, -4) + 'beef' } });
    ok(rTamper.status === 401 && rTamper.json.error === 'unauthorized', 'H2: GET me with tampered member cookie → 401 unauthorized', rTamper.raw);
    var rCoachOnly = await call('GET', '/api/records?mode=me', { headers: { cookie: 'dot_coach_session=coach-cookie; dot_team_read=team-cookie' } });
    ok(rCoachOnly.status === 401 && rCoachOnly.json.error === 'unauthorized', 'H2: coach/TV read cookie only → records API 401 (wod view only)', rCoachOnly.raw);

    /* 3) H2: board 도 회원 세션 필수 */
    upstreamCalls = [];
    var rBoardNo = await call('GET', '/api/records?mode=board&date=2027-01-02');
    ok(rBoardNo.status === 401 && rBoardNo.json.error === 'unauthorized', 'H2: GET board without cookie → 401 unauthorized', rBoardNo.raw);
    ok(callsOf('call').length === 0, 'H2: unauthenticated board never reaches upstream', JSON.stringify(upstreamCalls));

    /* 4) H1: health 는 공개 — 버전·supportsPrivacy */
    var rHealth25 = await call('GET', '/api/records?mode=health');
    ok(rHealth25.status === 200 && rHealth25.json.version === '1.15.0' && rHealth25.json.supportsPrivacy === true, 'H1: health reports version 1.15.0 + supportsPrivacy true (no cookie needed)', rHealth25.raw);
    setV24();
    var rHealth24 = await call('GET', '/api/records?mode=health');
    ok(rHealth24.status === 200 && rHealth24.json.version === '1.14.0' && rHealth24.json.supportsPrivacy === false, 'H1: health reports version 1.14.0 + supportsPrivacy false', rHealth24.raw);
    setV25();

    /* 5) POST add — 세션 쿠키로 이름·뒷4자리 없이 저장 */
    upstreamCalls = [];
    var rAdd = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', classType: '하이브리드', nickname: '데드왕', exercise: 'Back Squat', value: '110', unit: 'kg', note: '' } });
    ok(rAdd.status === 201 && rAdd.json.ok === true && rAdd.json.record.id === 'new1', 'POST add with member cookie (no name/last4) → 201', rAdd.raw);
    var uc = callsOf('call')[callsOf('call').length - 1];
    ok(uc && uc.body && uc.body.name === '김회원' && uc.body.last4 === '4821' && uc.body.public === true, 'add forwards session name/last4 + public:true to upstream', JSON.stringify(uc && uc.body));
    ok(rAdd.json.record.public === true, 'add response record.public true');

    /* 5-b) H2: 쿠키가 있으면 본문의 name·last4 는 무시한다 */
    upstreamCalls = [];
    var rSpoof = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', name: '해커', last4: '0000', exercise: 'Deadlift', value: '200', unit: 'kg' } });
    ok(rSpoof.status === 201 && lastCall().body.name === '김회원' && lastCall().body.last4 === '4821', 'H2: body name/last4 ignored when session cookie present (session identity wins)', JSON.stringify(lastCall() && lastCall().body));

    /* 5-c) H1: v25 에서 public:false 저장 → upstream public:false · record.public false */
    upstreamCalls = [];
    var rPriv = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', exercise: 'Deadlift', value: '150', unit: 'kg', public: false } });
    ok(rPriv.status === 201 && callsOf('call')[callsOf('call').length - 1].body.public === false && rPriv.json.record.public === false, 'H1: add public:false on v25 forwards public:false and returns record.public false', rPriv.raw);

    /* 5-d) H1: v24 에서 public:false 저장 → 409 privacy_unavailable, upstream 호출 없음 */
    setV24();
    var rMe24 = await call('GET', '/api/records?mode=me', { headers: { cookie: cookieHeader() } });
    ok(rMe24.status === 200 && rMe24.json.supportsPrivacy === false, 'H1: GET me with v24 upstream (1.14.0) → supportsPrivacy false', rMe24.raw);
    upstreamCalls = [];
    var rPriv24 = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', exercise: 'Deadlift', value: '150', unit: 'kg', public: false } });
    ok(rPriv24.status === 409 && rPriv24.json.error === 'privacy_unavailable' && rPriv24.json.ok === false, 'H1: v24 add public:false → 409 privacy_unavailable (not saved as public)', rPriv24.raw);
    ok(callsOf('call').length === 0, 'H1: v24 private add never calls upstream add (no silent public leak)', JSON.stringify(callsOf('call')));
    upstreamCalls = [];
    var rAdd24 = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', exercise: 'Deadlift', value: '150', unit: 'kg' } });
    ok(rAdd24.status === 201 && rAdd24.json.ok === true, 'H1: v24 public add still succeeds → 201', rAdd24.raw);

    /* 5-e) H1: v25 라고 해도 upstream 이 public:false 를 확인해 주지 않으면 502 */
    UPSTREAM.version = '1.15.0';
    UPSTREAM.honorPublic = false;
    iv.resetUpstreamCapCache();
    upstreamCalls = [];
    var rUnconf = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', exercise: 'Deadlift', value: '160', unit: 'kg', public: false } });
    ok(rUnconf.status === 502 && rUnconf.json.error === 'privacy_unconfirmed', 'H1: private add is failed when upstream response does not confirm public:false', rUnconf.raw);
    setV25();

    /* 6) H2: 쓰기 전부 세션 필수 — 이름+뒷4자리만으로는 401 */
    upstreamCalls = [];
    var rAddNoIdent = await call('POST', '/api/records', { body: { action: 'add', date: '2027-01-02', name: '김회원', last4: '4821', exercise: 'Deadlift', value: '1', unit: 'kg' } });
    ok(rAddNoIdent.status === 401 && rAddNoIdent.json.error === 'unauthorized', 'H2: POST add with name+last4 but no cookie → 401', rAddNoIdent.raw);
    var rAddNoIdent2 = await call('POST', '/api/records', { body: { action: 'add', date: '2027-01-02', exercise: 'Deadlift', value: '1', unit: 'kg' } });
    ok(rAddNoIdent2.status === 401 && rAddNoIdent2.json.error === 'unauthorized', 'H2: POST add without cookie or name → 401', rAddNoIdent2.raw);
    var rDelNo = await call('POST', '/api/records', { body: { action: 'delete', id: 'r1', name: '김회원', last4: '4821' } });
    ok(rDelNo.status === 401 && rDelNo.json.error === 'unauthorized', 'H2: POST delete with name+last4 no cookie → 401', rDelNo.raw);
    var rNickNo = await call('POST', '/api/records', { body: { action: 'nickname', nickname: '누구', name: '김회원', last4: '4821' } });
    ok(rNickNo.status === 401 && rNickNo.json.error === 'unauthorized', 'H2: POST nickname with name+last4 no cookie → 401', rNickNo.raw);
    var rDelQueryNo = await call('DELETE', '/api/records?id=r1&name=%EA%B9%80%ED%9A%8C%EC%9B%90&last4=4821');
    ok(rDelQueryNo.status === 401 && rDelQueryNo.json.error === 'unauthorized', 'H2: DELETE with name+last4 no cookie → 401', rDelQueryNo.raw);
    ok(callsOf('call').length === 0, 'H2: unauthenticated writes never reach upstream', JSON.stringify(upstreamCalls));

    /* 7) POST delete — 쿠키 세션에서 이름·뒷4자리 */
    upstreamCalls = [];
    var rDel = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'delete', id: 'r1' } });
    ok(rDel.status === 200 && rDel.json.deleted === true && lastCall().body.action === 'delete' && lastCall().body.name === '김회원' && lastCall().body.last4 === '4821', 'POST delete with cookie sends id + session identity to upstream', rDel.raw);
    var rDelMethod = await call('DELETE', '/api/records?id=r1', { headers: { cookie: cookieHeader() } });
    ok(rDelMethod.status === 200 && rDelMethod.json.deleted === true && lastCall().body.name === '김회원' && lastCall().body.last4 === '4821', 'DELETE /api/records with cookie → 200 with session identity', rDelMethod.raw);

    /* 8) POST nickname — set_nickname 프록시 */
    upstreamCalls = [];
    var rNick = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'nickname', nickname: '스쿼트신' } });
    ok(rNick.status === 200 && rNick.json.ok === true && rNick.json.nickname === '스쿼트신', 'POST nickname with cookie → 200', rNick.raw);
    ok(lastCall().body.action === 'set_nickname' && lastCall().body.nickname === '스쿼트신' && lastCall().body.name === '김회원' && lastCall().body.last4 === '4821', 'nickname proxies set_nickname with session identity', JSON.stringify(lastCall().body));
    var rNickLong = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'nickname', nickname: '가'.repeat(17) } });
    ok(rNickLong.status === 400 && rNickLong.json.field === 'nickname', 'nickname over 16 chars → 400 field=nickname');

    /* 9) GET board — 세션 쿠키로 200 · public:false 항목은 안전 필터로도 빠진다 */
    var rBoard = await call('GET', '/api/records?mode=board&date=2027-01-02', { headers: { cookie: cookieHeader() } });
    ok(rBoard.status === 200 && rBoard.json.ok === true, 'GET board with member cookie → 200');
    var exNames = [];
    (rBoard.json.groups || []).forEach(function (g) { exNames.push(g.exercise); });
    eq(exNames, ['Back Squat'], 'board response drops public:false entry even if upstream sent it (v24 safety filter)');
    ok(rBoard.raw.indexOf('4821') < 0 && rBoard.raw.indexOf('"note"') < 0, 'board response has no last4/note');

    /* 10) L7: 단위 — RECORDS_UNITS 에 m · validateAdd 가 허용 단위만 받는다 */
    ok(iv.RECORDS_UNITS.indexOf('m') >= 0 && iv.RECORDS_UNITS.indexOf('kg') >= 0 && iv.RECORDS_UNITS.indexOf('시간') >= 0, 'L7: RECORDS_UNITS includes m (and existing units)', JSON.stringify(iv.RECORDS_UNITS));
    var sess = { name: '김회원', last4: '4821' };
    var vM = iv.validateAdd({ date: '2027-01-02', exercise: 'Row', value: '2000', unit: 'm' }, sess);
    ok(vM.ok === true && vM.data.unit === 'm', 'L7: validateAdd accepts m');
    var vBadUnit = iv.validateAdd({ date: '2027-01-02', exercise: 'Row', value: '2000', unit: 'km' }, sess);
    ok(vBadUnit.ok === false && vBadUnit.field === 'unit', 'L7: validateAdd rejects a unit outside RECORDS_UNITS (km → field unit)', JSON.stringify(vBadUnit));
    var vNoSess = iv.validateAdd({ date: '2027-01-02', name: '김회원', last4: '4821', exercise: 'Row', value: '2000', unit: 'm' }, null);
    ok(vNoSess.ok === false && vNoSess.error === 'unauthorized', 'H2: validateAdd without session → unauthorized (identity input ignored)', JSON.stringify(vNoSess));
    var rBadUnit = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', exercise: 'Row', value: '2000', unit: 'km' } });
    ok(rBadUnit.status === 400 && rBadUnit.json.field === 'unit', 'L7: POST add with km → 400 field=unit');

    /* 10-b) PR #97: 단위 cal 추가 · 시간 단위 00:00 형식 검증 */
    ok(iv.RECORDS_UNITS.indexOf('cal') >= 0, 'PR97: RECORDS_UNITS includes cal', JSON.stringify(iv.RECORDS_UNITS));
    ['kg', 'lb', '회', '라운드', '시간', 'cal', 'm'].forEach(function (u) {
      ok(iv.RECORDS_UNITS.indexOf(u) >= 0, 'PR97: legacy+new unit kept in RECORDS_UNITS — ' + u);
    });
    var vCal = iv.validateAdd({ date: '2027-01-02', exercise: 'Row', value: '120', unit: 'cal' }, sess);
    ok(vCal.ok === true && vCal.data.unit === 'cal', 'PR97: validateAdd accepts cal', JSON.stringify(vCal));
    ['18:40', '0:45', '08:30', '99:59'].forEach(function (v) {
      var r = iv.validateAdd({ date: '2027-01-02', exercise: 'WOD', value: v, unit: '시간' }, sess);
      ok(r.ok === true && r.data.value === v, 'PR97: validateAdd accepts 시간 ' + v, JSON.stringify(r));
    });
    ['00:00', '0:00', '12:60', '123', '5', '15:3', '12:3:45', 'ab:cd'].forEach(function (v) {
      var r = iv.validateAdd({ date: '2027-01-02', exercise: 'WOD', value: v, unit: '시간' }, sess);
      ok(r.ok === false && r.field === 'value' && r.message === '시간은 00:00 형식으로 입력해 주세요. 예: 18:40',
        'PR97: validateAdd rejects 시간 ' + v + ' with inline message', JSON.stringify(r));
    });
    var rTimeBad = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', exercise: 'WOD', value: '12:60', unit: '시간' } });
    ok(rTimeBad.status === 400 && rTimeBad.json.field === 'value', 'PR97: POST add 시간 12:60 → 400 field=value', rTimeBad.raw);
    var rTimeGood = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', exercise: 'WOD', value: '18:40', unit: '시간' } });
    ok(rTimeGood.status === 201 && rTimeGood.json.ok === true, 'PR97: POST add 시간 18:40 → 201', rTimeGood.raw);
    var rCalGood = await call('POST', '/api/records', { headers: { cookie: cookieHeader() }, body: { action: 'add', date: '2027-01-02', exercise: 'Row', value: '120', unit: 'cal' } });
    ok(rCalGood.status === 201 && rCalGood.json.ok === true, 'PR97: POST add cal 120 → 201', rCalGood.raw);

    /* 11) 내부 함수 */
    ok(iv.parsePublicFlag(false) === false && iv.parsePublicFlag('N') === false && iv.parsePublicFlag('false') === false && iv.parsePublicFlag(undefined) === true && iv.parsePublicFlag(true) === true, 'parsePublicFlag: only explicit false/N/no/0/off hide from board');
    ok(iv.verifyMemberToken(memberToken(), SESSION_SECRET).name === '김회원' && iv.verifyMemberToken(memberToken(), SESSION_SECRET).last4 === '4821', 'verifyMemberToken decrypts session');
    ok(iv.verifyMemberToken(memberToken(), 'other-secret-0123456789abcdefghij') === null, 'verifyMemberToken rejects other secret');
    ok(iv.verifyMemberToken(memberToken(), '') === null, 'verifyMemberToken rejects missing secret');
    ok(iv.versionAtLeast('1.15.0', '1.15.0') === true && iv.versionAtLeast('1.15.1', '1.15.0') === true && iv.versionAtLeast('1.14.9', '1.15.0') === false && iv.versionAtLeast('1.16', '1.15.0') === true && iv.versionAtLeast('', '1.15.0') === false, 'versionAtLeast compares dotted versions');

    /* 12) api/wod.js 와 records.js 복호화 규칙 동일성 (run-tests 가 넘겨준 토큰) */
    var wt = window.__DOT_WOD_MEMBER_TOKENS;
    if (wt && wt.length) {
      var allOk = true;
      wt.forEach(function (t) {
        var got = iv.verifyMemberToken(t.token, SESSION_SECRET);
        if (!got || got.name !== t.name || got.last4 !== t.last4 || got.memberKey !== t.k) allOk = false;
      });
      ok(allOk, 'H2 parity: tokens created by api/wod.js createMemberToken verify identically in api/records.js (' + wt.length + ' names)', wt.map(function (t) { return [t.name, !!iv.verifyMemberToken(t.token, SESSION_SECRET)]; }));
    }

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
