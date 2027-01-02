/* eslint-disable no-console */
/**
 * /api/wod 범위 조회(?from=&to=&bodies=1) 테스트 — /edit '전후 등장 이력' 이 날짜별 와드 본문을 읽기 위한 선택 파라미터.
 *
 * 실행: python3 tests/run-tests.py (페이지에 api/wod.js 를 먼저 올리고 이 파일을 이어 붙인다)
 *  - ?bodies 없음: 기존 응답 그대로 (body 필드 없음)
 *  - ?bodies=1   : days[date].body 에 원문 본문 포함 (preview·holiday 등 기존 필드 유지)
 */
(function () {
  'use strict';
  var results = [];
  function record(name, ok, detail) {
    results.push({ name: name, ok: !!ok, detail: ok ? '' : String(detail == null ? '' : detail).slice(0, 500) });
  }
  function eq(actual, expected, name) {
    var a = JSON.stringify(actual), b = JSON.stringify(expected);
    record(name, a === b, 'expected ' + b + ' got ' + a);
  }
  function ok(cond, name, detail) { record(name, cond, detail); }

  var handler = window.module && window.module.exports;
  if (!handler) { results.push({ name: 'api/wod.js loaded', ok: false, detail: 'module.exports missing' }); finish(); return; }

  /* ── 가짜 Apps Script 응답 ── */
  var ALL_ENTRIES = [
    { date: '2026-12-22', classType: '컨디셔닝', title: 'Team of 3 · 8min on / 1min off x 4', body: 'A: 250m Row | B&C: IGYG 10m Burpee Broad Jump & Shuttle Run\nA: 250m Ski' },
    { date: '2026-12-25', classType: '휴강', title: '크리스마스 휴강', body: '' },
    { date: '2026-12-29', classType: '컨디셔닝', title: 'Team of 2 · 50sec on / 5sec off x 36', body: 'BB Thruster\nRow\nBike\nSki\nRun' },
    { date: '2027-01-02', classType: '하이브리드', title: 'Team of 3', body: '-6 BB Hang Clean & Jerk -> 30sec Ski Sprint\n-6 BB Floor Press -> 30sec Tredmill Sprint' }
  ];
  var PROBE_ENTRY = { ok: true, entry: { classType: '하이브리드', title: 'Team of 3 For Time', body: 'Cash Out: 180cal Erg\n교대 시마다: 3명 모두 7 Burpee', tab: '12월 임시 스케줄', row: 5, col: 4 } };
  // 2027-01-07 — 정규 와드 없이 스페셜만 있는 날 (짧은 범위 날짜별 조회용)
  var PROBE_SPECIAL_ONLY = { ok: true, mode: 'wod', date: '2027-01-07', classType: '', title: '', subtitle: '', body: '', special: { tab: '스페셜 클래스', row: 30, title: '수요일 스페셜', body: '1. 10 KB Swing' } };
  // 새 Apps Script(v1.5.0+)의 wod_all.specials — null 이면 구버전 응답(specials 필드 없음)
  var ALL_SPECIALS = null;
  var calls = [];

  window.fetch = function (url) {
    var u = String(url);
    calls.push(u);
    var qs = new URL(u).searchParams;
    var mode = qs.get('mode');
    var json;
    if (mode === 'wod_all') {
      json = { ok: true, mode: 'wod_all', count: ALL_ENTRIES.length, tabs: ['12월 임시 스케줄', '1-2월 통합 스케줄'], entries: ALL_ENTRIES };
      if (ALL_SPECIALS) json.specials = ALL_SPECIALS;
    } else if (mode === 'wod' && qs.get('date') === '2027-01-06') {
      json = PROBE_ENTRY;
    } else if (mode === 'wod' && qs.get('date') === '2027-01-07') {
      json = PROBE_SPECIAL_ONLY;
    } else if (mode === 'wod' && qs.get('date') === '2026-12-22') {
      json = { ok: true, mode: 'wod', date: '2026-12-22', classType: '컨디셔닝', title: 'Team of 3 · 8min on / 1min off x 4', subtitle: 'Team of 3 · 8min on / 1min off x 4', body: ALL_ENTRIES[0].body, tab: '12월 임시 스케줄', row: 4, col: 3, special: null };
    } else if (mode === 'wod' && qs.get('date') === '2027-03-01') {
      // 3-4월 통합 스케줄 빈 서식 행 — 수업 종류만 있고 제목·본문이 비어 있는 날
      json = { ok: true, mode: 'wod', date: '2027-03-01', classType: '스트렝스', title: '', subtitle: '', body: '', tab: '3-4월 통합 스케줄', row: 4, col: 3, special: null };
    } else if (mode === 'wod' && qs.get('date') === '2026-12-25') {
      json = { ok: false, error: 'no_wod', holiday: true };
    } else if (mode === 'wod') {
      json = { ok: false, error: 'no_wod', holiday: false };
    } else {
      json = { ok: false, error: 'bad_request' };
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: function () { return 'application/json'; } },
      text: function () { return Promise.resolve(JSON.stringify(json)); }
    });
  };

  async function call(env, url, headers) {
    window.process.env = env;
    var res = {
      statusCode: 0,
      headers: {},
      setHeader: function (k, v) { this.headers[k] = v; },
      end: function (b) { this.body = b; }
    };
    // 회원 게이트(2027-01-02): 모든 GET /api/wod 는 인증 쿠키가 필요하다 — 기본은 회원 8주 쿠키(비코치)
    await handler({ method: 'GET', url: url, headers: headers || memberCookie() }, res);
    var parsed = null;
    try { parsed = JSON.parse(res.body); } catch (e) {}
    return { status: res.statusCode, json: parsed, headers: res.headers };
  }

  /* L4: 코치 세션 쿠키 — /api/wod-edit 과 같은 서명 키(HMAC-SHA256(SESSION_SECRET, 'dot-coach-session-v1:' + PIN)) */
  var COACH_PIN = 'test-pin-4321';
  var COACH_SECRET = 'test-session-secret-0123456789abcdef';
  var ENV_COACH = { RECORDS_SCRIPT_URL: 'https://script.example/exec', RECORDS_API_SECRET: 's3cr3t', COACH_EDIT_PIN: COACH_PIN, SESSION_SECRET: COACH_SECRET };
  function coachToken(expMs, nonceHex, secret, pin) {
    var shim = window.__DOT_CARE_SHIM;
    var key = shim.hmacHex(secret || COACH_SECRET, 'dot-coach-session-v1:' + (pin || COACH_PIN));
    var payload = 'v1.' + expMs + '.' + (nonceHex || '0123456789abcdef01234567');
    return payload + '.' + shim.hmacHex(key, payload);
  }
  function coachCookie(expMs, secret, pin) {
    return { cookie: 'foo=bar; dot_coach_session=' + coachToken(expMs || (Date.now() + 86400000), null, secret, pin) };
  }

  /* 회원 8주 쿠키 v2 (AES-256-GCM 최소 세션) — tests/wod-member-gate.test.js 와 같은 규칙 */
  function hexToBytes(h) { var a = new Uint8Array(h.length / 2); for (var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
  function bytesToHex(u) { var s = ''; for (var i = 0; i < u.length; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16); return s; }
  function memberToken(iatSec, expSec, secret) {
    var shim = window.__DOT_CARE_SHIM;
    var s = secret || COACH_SECRET;
    var iat = iatSec || Math.floor(Date.now() / 1000);
    var exp = expSec || (iat + 4838400);
    var encKey = shim.hmacHex(s, 'dot-wod-member-v2-enc');
    var sigKey = shim.hmacHex(s, 'dot-wod-member-v2-sig');
    var mkKey = shim.hmacHex(s, 'dot-wod-member-v2-mk');
    var ivHex = '0123456789abcdef01234567';
    var cipher = window.require('crypto').createCipheriv('aes-256-gcm', hexToBytes(encKey), hexToBytes(ivHex));
    cipher.setAAD(new TextEncoder().encode('v2|' + iat + '|' + exp));
    var ct = cipher.update(new TextEncoder().encode(JSON.stringify({ n: '테스트', l: '1234', k: shim.hmacHex(mkKey, '테스트|1234').slice(0, 12) })));
    cipher.final();
    var payload = 'v2.' + iat + '.' + exp + '.' + ivHex + '.' + bytesToHex(ct) + '.' + bytesToHex(cipher.getAuthTag());
    return payload + '.' + shim.hmacHex(sigKey, payload);
  }
  function memberCookie() {
    return { cookie: 'foo=bar; dot_wod_member=' + memberToken() };
  }

  var ENV = { RECORDS_SCRIPT_URL: 'https://script.example/exec', RECORDS_API_SECRET: 's3cr3t', SESSION_SECRET: COACH_SECRET };

  (async function () {
    // 1) 기존 범위 조회 — bodies 없으면 예전 그대로 (body 필드 없음)
    calls = [];
    var r1 = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03');
    var calls1 = calls.slice();
    ok(r1.status === 200 && r1.json && r1.json.ok === true, 'range without bodies → 200 ok');
    eq(r1.json.count, 4, 'range without bodies count=4');
    ok(calls1.length >= 1 && calls1[0].indexOf('mode=wod_all') >= 0, 'long range uses wod_all once', calls1.join(' | '));
    var d22 = r1.json.days['2026-12-22'];
    ok(d22 && d22.hasBody === true && typeof d22.preview === 'string' && d22.preview.length > 0, 'summary keeps hasBody/preview');
    ok(!('title' in d22), 'L4: public range response omits coach TITLE (title) from each day', Object.keys(d22 || {}));
    ok(!('body' in d22), 'range without bodies omits body field');
    ok(r1.json.days['2026-12-25'] && r1.json.days['2026-12-25'].holiday === true, 'holiday day flagged');
    ok(r1.json.days['2026-12-25'] && !('body' in r1.json.days['2026-12-25']), 'holiday day has no body field without bodies');

    // 2) ?bodies=1 — 날짜별 원문 본문 포함, 기존 필드는 그대로
    calls = [];
    var r2 = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1');
    ok(r2.status === 200 && r2.json && r2.json.ok === true, 'range with bodies=1 → 200 ok');
    var b22 = r2.json.days['2026-12-22'];
    eq(b22.body, ALL_ENTRIES[0].body, 'bodies=1 returns full raw body for 12/22');
    ok(b22.preview === d22.preview && b22.hasBody === true && b22.classType === '컨디셔닝' && !('title' in b22), 'bodies=1 keeps preview/classType and still omits coach TITLE for the public');
    ok(r2.json.days['2026-12-29'].body.indexOf('Row\nBike') >= 0, 'bodies=1 body keeps newlines');
    ok(r2.json.days['2026-12-25'] && r2.json.days['2026-12-25'].holiday === true && r2.json.days['2026-12-25'].body === '', 'bodies=1 holiday day has empty body');
    ok((r2.headers['Cache-Control'] || '') === 'no-store', 'bodies=1 authenticated range response is no-store');
    eq(r2.json.count, r1.json.count, 'bodies=1 count equals bodies-less count');

    // 3) bodies 플래그 표기
    var rTrue = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=true');
    eq(rTrue.json.days['2026-12-22'].body, ALL_ENTRIES[0].body, 'bodies=true works');
    var rZero = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=0');
    ok(!('body' in rZero.json.days['2026-12-22']), 'bodies=0 omits body');

    // 4) 짧은 범위(≤10일) — 날짜별 조회 경로에서도 bodies=1 이 붙는다 + 요약 캐시가 본문 유무를 섞지 않는다
    calls = [];
    var rShort0 = await call(ENV, '/api/wod?from=2027-01-04&to=2027-01-08');
    ok(rShort0.status === 200, 'short range without bodies → 200');
    ok(rShort0.json.days['2027-01-06'] && rShort0.json.days['2027-01-06'].hasBody === true, 'short range probes per-day 1/6');
    ok(!('body' in rShort0.json.days['2027-01-06']), 'short range without bodies has no body');
    ok(calls.some(function (c) { return /mode=wod/.test(c) && /date=2027-01-06/.test(c); }), 'short range calls mode=wod&date=', calls.join(' | '));

    var rShort1 = await call(ENV, '/api/wod?from=2027-01-04&to=2027-01-08&bodies=1');
    eq(rShort1.json.days['2027-01-06'].body, PROBE_ENTRY.entry.body, 'short range with bodies=1 includes probed day body');
    ok(rShort1.json.days['2027-01-09'] === undefined, 'out-of-range day not included');

    // 캐시된 뒤에도 bodies 없이 부르면 body 가 없어야 한다 (캐시가 body 유무를 섞지 않음)
    var rShort2 = await call(ENV, '/api/wod?from=2027-01-04&to=2027-01-08');
    ok(!('body' in rShort2.json.days['2027-01-06']), 'after cache: without bodies still omits body');
    var rShort3 = await call(ENV, '/api/wod?from=2027-01-04&to=2027-01-08&bodies=1');
    eq(rShort3.json.days['2027-01-06'].body, PROBE_ENTRY.entry.body, 'after cache: with bodies still includes body');

    // 5) 상한·오류 응답 — 최대 63일(9주)로 확장: 63일은 200, 64일부터 400
    var rBad = await call(ENV, '/api/wod?from=2026-12-01&to=2027-02-02&bodies=1');
    ok(rBad.status === 400 && rBad.json && rBad.json.error === 'bad_request' && /63/.test(rBad.json.message || ''), 'range over 63 days (64d) → 400 with bodies=1', rBad.json && rBad.json.message);
    var rMax = await call(ENV, '/api/wod?from=2026-12-21&to=2027-02-21&bodies=1');
    ok(rMax.status === 200 && rMax.json && rMax.json.ok === true, 'exactly 63 days → 200', rMax.status);
    // /edit 월간·8주 보기: 월요일~토요일 8주 = 55일
    calls = [];
    var rCycle = await call(ENV, '/api/wod?from=2026-12-28&to=2027-02-20&bodies=1');
    ok(rCycle.status === 200 && rCycle.json && rCycle.json.ok === true, '8-week Mon–Sat range (55d) → 200', rCycle.status);
    ok(rCycle.json.days['2026-12-29'] && rCycle.json.days['2026-12-29'].body === ALL_ENTRIES[2].body, '8-week range bodies=1 includes 12/29 body');
    // 4주(월간) = 월~토 27일
    var rMonth = await call(ENV, '/api/wod?from=2026-12-28&to=2027-01-23&bodies=1');
    ok(rMonth.status === 200 && rMonth.json && rMonth.json.ok === true, '4-week Mon–Sat range (27d) → 200', rMonth.status);
    var rRev = await call(ENV, '/api/wod?from=2026-12-30&to=2026-12-20&bodies=1');
    ok(rRev.status === 400, 'from>to still 400');

    // 6) 단건 조회는 예전 그대로 (lines 포함, days 없음)
    await call(ENV, '/api/wod?date=2026-12-22');
    var rOne = await call(ENV, '/api/wod?date=2026-12-22');
    ok(rOne.status === 200 && Array.isArray(rOne.json.lines) && !rOne.json.days, 'single date response unchanged');

    // 7) 번호 매기기 결과('1. 6 BB Hang Clean & Jerk → 30sec Ski Sprint')가 /tv·/wod 파서에서 numbered 로 읽힌다
    var sbtl = handler._internals && handler._internals.sheetBodyToLines;
    ok(typeof sbtl === 'function', 'sheetBodyToLines exposed for numbering parser check');
    var numberedBody = 'Team of 3\n1. 6 BB Hang Clean & Jerk → 30sec Ski Sprint\n2. 6 BB Floor Press → 30sec Run Sprint\n3. 6 Dual DB G2O → 30sec Bike Sprint';
    var parsed = sbtl(numberedBody);
    var kinds = parsed.map(function (l) { return l.kind; }).join(',');
    ok(kinds === 'paragraph,numbered,numbered,numbered', 'numbered 1. 6 BB … lines parse as numbered (used by /tv·/wod)', kinds);
    eq(parsed.slice(1).map(function (l) { return l.number; }), [1, 2, 3], 'parsed numbers are 1,2,3');
    eq(parsed[1].text, '6 BB Hang Clean & Jerk → 30sec Ski Sprint', 'numbered line text keeps 6 BB … prefix');
    // 번호 매기기 전 '-6 BB …' 원문은 numbered 로 읽히지 않는다 (줄이 Level 로 바뀐다)
    var rawParsed = sbtl('-6 BB Hang Clean & Jerk -> 30sec Ski Sprint\n-6 BB Floor Press -> 30sec Tredmill Sprint');
    ok(rawParsed.every(function (l) { return l.kind === 'paragraph'; }), 'raw -6 lines are paragraphs before numbering', JSON.stringify(rawParsed));
    // 빈 줄·헤더 뒤에서 번호가 1부터 다시 시작하는 줄도 그대로 numbered
    var restarted = sbtl('Team of 3\n1. Burpee\n2. Row\n\nAMRAP 12min\n1. Ski\n2. Bike');
    eq(restarted.filter(function (l) { return l.kind === 'numbered'; }).map(function (l) { return l.number; }), [1, 2, 1, 2], 'restarted blocks keep their 1,2 numbers');

    // 8) M2 — ?fresh= 는 서버 메모리 캐시(wod_all·날짜별 요약)를 건너뛰고 Cache-Control: no-store 로 응답한다
    //   앞선 테스트에서 wod_all 캐시가 이미 채워져 있다 → 일반 요청은 wod_all 을 다시 부르지 않는다
    calls = [];
    var rCacheHit = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1');
    ok(rCacheHit.status === 200 && rCacheHit.json && rCacheHit.json.ok === true, 'normal range after warm cache → 200 ok');
    ok((rCacheHit.headers['Cache-Control'] || '') === 'no-store', 'normal range authenticated response is no-store');
    ok(!calls.some(function (c) { return c.indexOf('mode=wod_all') >= 0; }), 'warm server cache: normal request skips wod_all', calls.join(' | '));
    calls = [];
    var rFresh = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1&fresh=1');
    ok(rFresh.status === 200 && rFresh.json && rFresh.json.ok === true && rFresh.json.count === r1.json.count, 'fresh=1 range → 200 ok with same days', rFresh.status);
    ok(calls.some(function (c) { return c.indexOf('mode=wod_all') >= 0; }), 'fresh=1 bypasses server memory cache (calls wod_all again)', calls.join(' | '));
    eq(rFresh.headers['Cache-Control'], 'no-store', 'fresh=1 response Cache-Control is no-store');
    // 클라이언트가 붙이는 truthy 값(&fresh=<timestamp>)도 우회한다
    calls = [];
    var rFreshTs = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1&fresh=1766900000000');
    ok(rFreshTs.status === 200 && calls.some(function (c) { return c.indexOf('mode=wod_all') >= 0; }) && rFreshTs.headers['Cache-Control'] === 'no-store', 'fresh=<timestamp> also bypasses cache and sets no-store', calls.join(' | '));
    // fresh=0 / false 는 일반 요청으로 취급 (서버 캐시·CDN 캐시 헤더 유지)
    calls = [];
    var rFresh0 = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1&fresh=0');
    ok(rFresh0.status === 200 && !calls.some(function (c) { return c.indexOf('mode=wod_all') >= 0; }) && rFresh0.headers['Cache-Control'] === 'no-store', 'fresh=0 is treated as a normal cached request (server memory cache; no-store header)', calls.join(' | '));
    // fresh 여부와 무관하게 입력 검증(63일 상한)은 그대로 적용
    var rFreshOver = await call(ENV, '/api/wod?from=2026-12-01&to=2027-02-02&bodies=1&fresh=1');
    ok(rFreshOver.status === 400 && rFreshOver.json && rFreshOver.json.error === 'bad_request', 'fresh=1 with 64-day range still 400');
    // 짧은 범위의 날짜별 요약 캐시도 fresh 면 건너뛴다
    var shortUrl = '/api/wod?from=2027-01-04&to=2027-01-08&bodies=1';
    calls = [];
    var rShortWarm = await call(ENV, shortUrl);
    ok(rShortWarm.status === 200 && !calls.some(function (c) { return /mode=wod/.test(c) && /date=2027-01-06/.test(c); }), 'short range warm day cache skips per-day probe', calls.join(' | '));
    calls = [];
    var rShortFresh = await call(ENV, shortUrl + '&fresh=1');
    ok(rShortFresh.status === 200 && calls.some(function (c) { return /mode=wod/.test(c) && /date=2027-01-06/.test(c); }), 'short range fresh=1 bypasses day summary cache', calls.join(' | '));
    eq(rShortFresh.headers['Cache-Control'], 'no-store', 'short range fresh=1 header no-store');
    ok(rShortFresh.json.days['2027-01-06'] && rShortFresh.json.days['2027-01-06'].body === PROBE_ENTRY.entry.body, 'short range fresh=1 still returns bodies');
    var rOneFresh = await call(ENV, '/api/wod?date=2026-12-22&fresh=1');
    eq(rOneFresh.headers['Cache-Control'], 'no-store', 'single date fresh=1 header no-store');

    // 9) 스페셜 클래스 — 새 Apps Script(v1.5.0+)가 wod_all.specials 를 내려주면 날짜별로 합친다
    var SPECIAL_ROWS = [
      { date: '2026-12-29', title: '불금 스페셜', body: '1. 10 KB Swing\n2. 20 Burpee', hasBody: true },  // 정규 와드 + 스페셜 겹침
      { date: '2027-01-01', title: '신정 스페셜', body: '1. 10 KB Swing', hasBody: true },               // 정규 없이 스페셜만
      { date: '2027-01-02', title: '제목만 있는 스페셜', body: '(-)', hasBody: false },                    // 제목만 (본문 '(-)' = 없음)
      { date: '2027-01-10', title: '범위 밖 스페셜', body: 'x', hasBody: true },                           // 범위 밖 → 무시
      { date: 'not-a-date', title: '이상한 날짜', body: 'x', hasBody: true },                              // 잘못된 날짜 → 무시
      { date: '2027-01-01', title: '같은 날짜 두 번째 행', body: 'y', hasBody: true }                      // 같은 날짜 → 첫 행만
    ];
    ALL_SPECIALS = SPECIAL_ROWS;
    calls = [];
    var rSp = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1&fresh=1');
    ok(rSp.status === 200 && rSp.json && rSp.json.ok === true, 'specials: fresh long range → 200 ok');
    ok(calls.some(function (c) { return c.indexOf('mode=wod_all') >= 0; }), 'specials: long range uses wod_all', calls.join(' | '));
    ok(!calls.some(function (c) { return c.indexOf('mode=wod&') >= 0 && c.indexOf('date=') >= 0; }), 'specials: new wod_all.specials skips per-day fallback probes', calls.join(' | '));
    var d29 = rSp.json.days['2026-12-29'];
    ok(d29 && d29.special === true && !('specialTitle' in d29) && !('title' in d29), 'L4: public overlap day has special flag but no specialTitle/title', JSON.stringify(d29).slice(0, 300));
    ok(d29 && d29.classType === '컨디셔닝' && d29.body === ALL_ENTRIES[2].body && d29.specialInfo && !('title' in d29.specialInfo) && d29.specialInfo.hasBody === true, 'L4: public overlap day keeps body + specialInfo{hasBody} without the coach title');
    ok(d29 && d29.specialBody === '1. 10 KB Swing\n2. 20 Burpee', 'bodies=1 includes specialBody for special');
    var dJan1 = rSp.json.days['2027-01-01'];
    ok(dJan1 && dJan1.special === true && dJan1.classType === '' && !('title' in dJan1) && dJan1.hasBody === false && dJan1.body === '' && !('specialTitle' in dJan1) && dJan1.specialInfo && dJan1.specialInfo.hasBody === true && !('title' in dJan1.specialInfo), 'special-only day becomes a summary entry without coach titles (public)', JSON.stringify(dJan1));
    ok(dJan1 && dJan1.preview === '신정 스페셜', 'L4: calendar preview (달력용 제목) stays even for the public', dJan1 && dJan1.preview);
    var dJan2 = rSp.json.days['2027-01-02'];
    ok(dJan2 && dJan2.special === true && !('specialTitle' in dJan2) && dJan2.specialInfo && dJan2.specialInfo.hasBody === false && !('specialBody' in dJan2), 'title-only special: hasBody false and no specialBody (body "(-)" ignored)');
    ok(rSp.json.days['2027-01-10'] === undefined && rSp.json.days['not-a-date'] === undefined, 'out-of-range / invalid special rows ignored');
    eq(rSp.json.count, 5, 'range count includes special-only day (4 regular + 1 special-only)');
    // ?bodies 없이도 specialInfo 는 오고 원문(body·specialBody)은 빠진다
    var rSpNoBody = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03&fresh=1');
    ok(rSpNoBody.json.days['2026-12-29'] && rSpNoBody.json.days['2026-12-29'].specialInfo && rSpNoBody.json.days['2026-12-29'].specialInfo.hasBody === true && !('specialBody' in rSpNoBody.json.days['2026-12-29']) && !('body' in rSpNoBody.json.days['2026-12-29']), 'without bodies: specialInfo kept, body/specialBody omitted');
    ok(rSpNoBody.json.days['2027-01-01'] && rSpNoBody.json.days['2027-01-01'].special === true && !('body' in rSpNoBody.json.days['2027-01-01']), 'special-only day without bodies has no body field');
    // 10) 하위호환 — specials 없는 구버전 wod_all 이면 기존처럼 빠진 날짜 일부를 날짜별로 확인한다
    ALL_SPECIALS = null;
    calls = [];
    var rOld = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03&fresh=1');
    ok(rOld.status === 200 && rOld.json.days['2026-12-29'] && rOld.json.days['2026-12-29'].special === false && !rOld.json.days['2026-12-29'].specialInfo, 'old Apps Script (no specials): days have no specialInfo');
    ok(calls.some(function (c) { return c.indexOf('mode=wod&') >= 0 && c.indexOf('date=') >= 0; }), 'old Apps Script: keeps per-day fallback probes', calls.join(' | '));
    eq(rOld.json.count, 4, 'old Apps Script: no special-only day added');
    // 11) 짧은 범위(≤10일) 날짜별 조회 — 정규 없이 스페셜만 있는 날에도 specialInfo 가 붙는다
    var rShortSp = await call(ENV, '/api/wod?from=2027-01-04&to=2027-01-08&bodies=1&fresh=1');
    var d07 = rShortSp.json.days['2027-01-07'];
    ok(d07 && d07.special === true && !('specialTitle' in d07) && d07.specialInfo && d07.specialInfo.hasBody === true && !d07.classType, 'short range per-day probe: specialInfo added (special-only day, no coach title)', JSON.stringify(d07));

    // 12) L4: 코치 세션 쿠키(dot_coach_session)로 인증된 요청만 TITLE(와드 유형·스페셜 제목)을 받는다 — /edit 월간 보기·검색용
    ALL_SPECIALS = null; // 구버전 경로(날짜별 probe)에서도 확인
    var rCoach = await call(ENV_COACH, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1&fresh=1', coachCookie());
    var cd22 = rCoach.json && rCoach.json.days && rCoach.json.days['2026-12-22'];
    ok(rCoach.status === 200 && cd22 && cd22.title === 'Team of 3 · 8min on / 1min off x 4', 'L4: coach-authenticated range keeps the coach TITLE for /edit', cd22 && cd22.title);
    ok(rCoach.headers['Cache-Control'] === 'no-store', 'L4: coach-authenticated response is never CDN-cached (no-store)', rCoach.headers['Cache-Control']);
    var rCoachSp = await call(ENV_COACH, '/api/wod?from=2027-01-04&to=2027-01-08&bodies=1&fresh=1', coachCookie());
    var cs07 = rCoachSp.json && rCoachSp.json.days && rCoachSp.json.days['2027-01-07'];
    ok(cs07 && cs07.specialTitle === '수요일 스페셜' && cs07.specialInfo && cs07.specialInfo.title === '수요일 스페셜', 'L4: coach-authenticated special day keeps specialTitle/specialInfo.title', cs07 && cs07.specialTitle);
    var rNoSecret = await call({ RECORDS_SCRIPT_URL: 'https://script.example/exec', RECORDS_API_SECRET: 's3cr3t' }, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1', coachCookie());
    ok(rNoSecret.status === 401, 'L4: without SESSION_SECRET(32자+) no cookie can open /api/wod (fail closed)', rNoSecret.status);
    var rBadCookie = await call(ENV_COACH, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1&fresh=1', { cookie: 'dot_wod_member=' + memberToken() + '; dot_coach_session=v1.9999999999999.0123456789abcdef01234567.' + '0'.repeat(64) });
    ok(rBadCookie.status === 200 && rBadCookie.json.days['2026-12-22'] && !('title' in rBadCookie.json.days['2026-12-22']), 'L4: forged coach cookie with a valid member cookie never unlocks titles');
    var rWrongSecret = await call(ENV_COACH, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1&fresh=1', { cookie: 'dot_wod_member=' + memberToken() + '; ' + coachCookie(null, 'x'.repeat(32)).cookie });
    ok(rWrongSecret.status === 200 && rWrongSecret.json.days['2026-12-22'] && !('title' in rWrongSecret.json.days['2026-12-22']), 'L4: coach cookie signed with another secret never unlocks titles');
    var rExpired = await call(ENV_COACH, '/api/wod?from=2026-12-21&to=2027-01-03&bodies=1&fresh=1', { cookie: 'dot_wod_member=' + memberToken() + '; ' + coachCookie(Date.now() - 1000).cookie });
    ok(rExpired.status === 200 && rExpired.json.days['2026-12-22'] && !('title' in rExpired.json.days['2026-12-22']), 'L4: expired coach cookie never unlocks titles');

    // 단건 조회: 비코치는 title·special.title 없음, 코치는 그대로 · 무인증은 401
    ALL_SPECIALS = null;
    var rAnon = await call(ENV, '/api/wod?date=2026-12-22', {});
    ok(rAnon.status === 401 && rAnon.json && rAnon.json.error === 'unauthorized', 'gate: unauthenticated single-date /api/wod → 401');
    var rAnonRange = await call(ENV, '/api/wod?from=2026-12-21&to=2027-01-03', {});
    ok(rAnonRange.status === 401, 'gate: unauthenticated range /api/wod → 401');
    var rPubOne = await call(ENV, '/api/wod?date=2026-12-22');
    ok(rPubOne.status === 200 && !('title' in rPubOne.json) && Array.isArray(rPubOne.json.lines) && rPubOne.json.classType === '컨디셔닝', 'L4: member single-date /api/wod has no title but keeps classType/lines', Object.keys(rPubOne.json || {}));
    ok((rPubOne.headers['Cache-Control'] || '') === 'no-store', 'L4: authenticated single-date response is no-store');
    var rCoachOne = await call(ENV_COACH, '/api/wod?date=2026-12-22&fresh=1', coachCookie());
    ok(rCoachOne.status === 200 && rCoachOne.json.title === 'Team of 3 · 8min on / 1min off x 4' && rCoachOne.headers['Cache-Control'] === 'no-store', 'L4: coach single-date response keeps title (no-store)', rCoachOne.json && rCoachOne.json.title);

    // 14) Remain Time 포맷 줄 · 3-4월 빈 서식 행(빈 날짜 행이 기존 조회를 깨지 않는다)
    var iv = handler._internals || {};
    ok(iv.isWodFormatLine('Remain Time: Max DB Thruster') === true, 'fmt: Remain Time: Max DB Thruster → format line');
    ok(iv.isWodFormatLine('Remain Time: MAX cal Erg') === true, 'fmt: Remain Time: MAX cal Erg → format line');
    ok(iv.isWodFormatLine('Remaining Time: 5 min') === true, 'fmt: Remaining Time: → format line');
    ok(iv.isWodFormatLine('6 BB/DB Clean & Jerk') === false, 'fmt: plain movement line is not a format line');
    var fmtLines = iv.sheetBodyToLines('Team of 3 | 16min ON / 1min OFF × 2R\nRemain Time: Max DB Thruster\n6 BB/DB Clean & Jerk\nRemain Time: MAX cal Erg');
    ok(fmtLines[1] && fmtLines[1].fmt === true && fmtLines[1].text === 'Remain Time: Max DB Thruster', 'lines: Remain Time: Max DB Thruster classified as fmt=true');
    ok(fmtLines[3] && fmtLines[3].fmt === true && fmtLines[3].text === 'Remain Time: MAX cal Erg', 'lines: Remain Time: MAX cal Erg classified as fmt=true');
    ok(!fmtLines[2].fmt, 'lines: movement line stays plain');
    var ivBody = iv.entryFromScriptJson({ ok: true, mode: 'wod', date: '2027-03-01', classType: '스트렝스', title: '', body: '' }, '2027-03-01');
    ok(ivBody === null, 'empty template block (classType only, no title/body) is treated as no schedule');
    var ivHoliday = iv.entryFromScriptJson({ ok: true, mode: 'wod', date: '2027-01-01', classType: '휴강', title: '신정 휴강', body: '신정 휴강' }, '2027-01-01');
    ok(ivHoliday && ivHoliday.classType === '휴강', 'holiday block (with 안내 줄) is kept');
    var rEmpty = await call(ENV, '/api/wod?date=2027-03-01', memberCookie());
    ok(rEmpty.status === 404 && rEmpty.json && rEmpty.json.error === 'no_wod', '2027-03-01 empty template row → 404 no_wod, not an empty WOD', rEmpty.raw);
    var rShortMark = await call(ENV, '/api/wod?from=2027-02-27&to=2027-03-02', memberCookie());
    ok(rShortMark.status === 200 && rShortMark.json && rShortMark.json.days && !rShortMark.json.days['2027-03-01'], 'short range over Feb→Mar: empty 3-4월 template day is omitted (no phantom class day)', JSON.stringify(Object.keys((rShortMark.json && rShortMark.json.days) || {})));

    finish();
  })().catch(function (e) {
    record('api-wod-range suite ran', false, e && e.stack || e);
    finish();
  });

  function finish() {
    var passed = results.filter(function (r) { return r.ok; }).length;
    var failed = results.length - passed;
    window.__DOT_API_TEST_RESULTS = { suite: 'api-wod-range', total: results.length, passed: passed, failed: failed, results: results };
    if (typeof console !== 'undefined') {
      results.forEach(function (r) { if (!r.ok) console.error('[FAIL] ' + r.name + (r.detail ? ' — ' + r.detail : '')); });
      console.log('[api-wod-range] ' + passed + '/' + results.length + ' passed' + (failed ? ' · ' + failed + ' FAILED' : ''));
    }
  }
})();
