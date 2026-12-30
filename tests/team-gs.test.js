/* eslint-disable no-console */
/**
 * wod.gs(Code.gs) + lead.gs 팀 편성 함수 테스트 — 가짜 PropertiesService 로 today_team 1건을 실제 저장.
 *   · PropertiesService 단일 JSON 레코드(today_team) — 시트를 쓰지 않는다
 *   · API_SECRET fail-closed (mode=team · save_team)
 *   · LockService.tryLock 실패 → busy · version 낙관적 동시 편집(conflict)
 *   · teamSize 2|3|4 · teams 검증 · classTime/date 정규화 · 중복 이름 플래그 · 90분 만료
 *   · lead.gs doPost 화이트리스트에 save_team 추가 + unknown_action 방어 유지
 *
 * 실행: python3 tests/run-tests.py  (team-gs suite — Code.gs + lead.gs 를 이 파일보다 먼저 올린다)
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
  function throwsCode(fn, code) {
    try { fn(); return false; } catch (e) { return !!(e && e.__api && e.code === code); }
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /* ── 가짜 Apps Script 환경 ── */
  window.__GS_PROPS = { API_SECRET: 'test-secret' };
  var propWrites = [];
  window.PropertiesService = {
    getScriptProperties: function () {
      return {
        getProperty: function (k) { return window.__GS_PROPS[k] != null ? String(window.__GS_PROPS[k]) : ''; },
        setProperty: function (k, v) { window.__GS_PROPS[k] = String(v); propWrites.push(k); return this; },
        deleteProperty: function (k) { delete window.__GS_PROPS[k]; return this; }
      };
    }
  };
  window.__GS_LOCK = { tryLockResult: true };
  window.LockService = {
    getScriptLock: function () {
      return {
        tryLock: function () { return window.__GS_LOCK.tryLockResult !== false; },
        waitLock: function () { if (window.__GS_LOCK.tryLockResult === false) throw new Error('lock timeout'); },
        releaseLock: function () {}
      };
    }
  };
  window.Utilities = {
    formatDate: function (d, tz, fmt) {
      var k = new Date(d.getTime() + 9 * 3600 * 1000);
      if (fmt === 'yyyyMMdd') return '' + k.getUTCFullYear() + pad2(k.getUTCMonth() + 1) + pad2(k.getUTCDate());
      if (fmt === 'yyyy-MM-dd') return k.getUTCFullYear() + '-' + pad2(k.getUTCMonth() + 1) + '-' + pad2(k.getUTCDate());
      return String(d);
    },
    getUuid: function () { return 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'; },
    DigestAlgorithm: { SHA_256: 'sha' },
    Charset: { UTF_8: 'utf8' },
    computeDigest: function () { return []; }
  };
  window.ContentService = {
    MimeType: { JSON: 'json', JAVASCRIPT: 'javascript' },
    createTextOutput: function (s) {
      var o = { content: String(s), mime: '' };
      o.setMimeType = function (m) { this.mime = m; return this; };
      return o;
    }
  };
  window.SpreadsheetApp = {
    getActiveSpreadsheet: function () { throw new Error('team functions must never touch the spreadsheet'); },
    openById: function () { throw new Error('team functions must never open a spreadsheet'); }
  };
  window.__OPEN_BY_ID_CALLS = 0;
  window.SpreadsheetApp.openById = function () { window.__OPEN_BY_ID_CALLS += 1; return {}; };

  function saveBody(over) {
    var base = {
      action: 'save_team', teamSize: 3, classTime: '18:30', date: '2026-12-29', version: 0,
      teams: [['민수', '지연', '태호'], ['서연', '현우', '유진']]
    };
    Object.keys(over || {}).forEach(function (k) { base[k] = over[k]; });
    return base;
  }

  try {
    ok(typeof saveTeam_ === 'function' && typeof teamGet_ === 'function' && typeof readTeamRecord_ === 'function' && typeof requireTeamSecret_ === 'function',
      'Code.gs defines team functions (saveTeam_/teamGet_/readTeamRecord_/requireTeamSecret_)');
    ok(typeof doPost === 'function' && typeof doGet === 'function' && typeof VERSION !== 'undefined',
      'lead.gs loaded alongside Code.gs (doPost/doGet/VERSION present)');
    eq(TEAM_PROP_KEY, 'today_team', 'TEAM_PROP_KEY is today_team');
    ok(CONFIG.SPREADSHEET_ID === 'YOUR_SHEET_ID', 'lead.gs keeps YOUR_SHEET_ID placeholder');

    /* 1) fail-closed */
    window.__GS_PROPS.API_SECRET = '';
    ok(throwsCode(function () { requireTeamSecret_({ secret: '' }); }, 'unauthorized'), 'requireTeamSecret_: empty API_SECRET → unauthorized');
    var noSecretGet = JSON.parse(dotApiGet_({ parameter: { mode: 'team' } }).content);
    ok(noSecretGet.ok === false && noSecretGet.error === 'unauthorized', 'GET mode=team with empty API_SECRET → unauthorized (fail closed)', noSecretGet);
    var noSecretSave = JSON.parse(dotApiPost_({ parameter: {}, postData: { contents: JSON.stringify(saveBody()) } }).content);
    ok(noSecretSave.ok === false && noSecretSave.error === 'unauthorized', 'POST save_team with empty API_SECRET → unauthorized', noSecretSave);
    window.__GS_PROPS.API_SECRET = 'test-secret';
    ok(throwsCode(function () { requireTeamSecret_({ secret: 'wrong' }); }, 'unauthorized'), 'requireTeamSecret_: wrong secret → unauthorized');
    requireTeamSecret_({ secret: 'test-secret' });
    ok(true, 'requireTeamSecret_: matching secret passes');
    var wrongGet = JSON.parse(dotApiGet_({ parameter: { mode: 'team', secret: 'wrong' } }).content);
    ok(wrongGet.ok === false && wrongGet.error === 'unauthorized', 'GET mode=team with wrong secret → unauthorized');

    /* 2) 처음엔 저장된 팀 없음 */
    var before = teamGet_();
    ok(before.ok === true && before.exists === false && before.team === null && before.expired === true,
      'teamGet_ before any save → exists:false, team:null, expired:true', before);
    ok(window.__GS_PROPS.today_team === undefined, 'no today_team property before first save');

    /* 3) 저장 — PropertiesService today_team 1건, 정규화·버전 1 */
    propWrites.length = 0;
    var saved = saveTeam_(saveBody({ classTime: '9:05', updatedBy: '윤찬호' }));
    ok(saved.ok === true && saved.mode === 'team' && saved.created === true && saved.team.version === 1 && saved.expired === false,
      'saveTeam_ create → ok, created:true, version 1', saved);
    eq([saved.team.date, saved.team.classTime, saved.team.teamSize, saved.team.updatedBy, saved.team.version],
      ['2026-12-29', '09:05', 3, '윤찬호', 1], 'saveTeam_ normalizes classTime/date and stores updatedBy/version');
    eq(saved.team.teams, [['민수', '지연', '태호'], ['서연', '현우', '유진']], 'saveTeam_ keeps names exactly as entered (no surname stripping)');
    ok(propWrites.length === 1 && propWrites[0] === 'today_team', 'only script property today_team is written', propWrites);
    var storedRaw = window.__GS_PROPS.today_team;
    var storedObj = JSON.parse(storedRaw);
    ok(typeof storedRaw === 'string' && storedObj.teamSize === 3 && storedObj.teams.length === 2 && typeof storedObj.updatedAt === 'string' && storedObj.version === 1,
      'today_team is a single JSON record with date/classTime/teamSize/teams/updatedAt/updatedBy/version');
    eq(Object.keys(window.__GS_PROPS).sort(), ['API_SECRET', 'today_team'], 'no other script property is created (still 1 record, no history)');

    // 다시 읽기
    var got = teamGet_();
    ok(got.ok === true && got.exists === true && got.expired === false && got.team.version === 1 && got.team.classTime === '09:05' && got.team.teams[0][0] === '민수',
      'teamGet_ returns the stored record (expired:false)');
    var viaRoute = JSON.parse(dotApiGet_({ parameter: { mode: 'team', secret: 'test-secret' } }).content);
    ok(viaRoute.ok === true && viaRoute.mode === 'team' && viaRoute.team && viaRoute.team.version === 1,
      'GET mode=team through dotApiGet_ returns record', viaRoute);

    /* 4) version 낙관적 동시 편집(conflict) */
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 0 })); }, 'conflict'), 'save with stale version 0 → conflict');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 99 })); }, 'conflict'), 'save with future version 99 → conflict');
    ok(throwsCode(function () { saveTeam_(saveBody()); }, 'conflict'), 'save without version (0) after existing record → conflict');
    var saved2 = saveTeam_(saveBody({ version: 1, teamSize: 2, teams: [['민수', '지연'], ['태호', '서연'], ['현우', '유진']], classTime: '19:30' }));
    ok(saved2.ok === true && saved2.created === false && saved2.team.version === 2 && saved2.team.teamSize === 2 && saved2.team.classTime === '19:30',
      'save with current version 1 → version 2 (replaces the single record)', saved2.team);
    ok(propWrites.length === 2 && window.__GS_PROPS.today_team === JSON.stringify(saved2.team),
      'PropertiesService still holds exactly one today_team record (overwritten, not appended)', propWrites);

    /* 5) LockService.tryLock 실패 → busy */
    window.__GS_LOCK.tryLockResult = false;
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2 })); }, 'busy'), 'saveTeam_: tryLock failure → busy');
    window.__GS_LOCK.tryLockResult = true;
    ok(JSON.parse(window.__GS_PROPS.today_team).version === 2, 'busy failure leaves stored record untouched');

    /* 6) 입력 검증 */
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, teamSize: 5 })); }, 'bad_request'), 'teamSize 5 → bad_request');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, teamSize: 1 })); }, 'bad_request'), 'teamSize 1 → bad_request');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, teamSize: 'abc' })); }, 'bad_request'), 'non-numeric teamSize → bad_request');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, teams: [] })); }, 'bad_request'), 'empty teams → bad_request');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, teams: [[]] })); }, 'bad_request'), 'empty team → bad_request');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, teams: [['민수', '  ']] })); }, 'bad_request'), 'blank name → bad_request');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, teams: [[42]] })); }, 'bad_request'), 'non-string name → bad_request');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, teams: [['가'.repeat(31)]] })); }, 'bad_request'), 'name over 30 chars → bad_request');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, classTime: '25:00' })); }, 'bad_request'), 'invalid classTime → bad_request');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, date: '2026-02-30' })); }, 'bad_request'), 'invalid date → bad_request');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: -1 })); }, 'bad_request'), 'negative version → bad_request');
    // M4: 전화번호(숫자 7자리 이상)는 이름으로 저장 거절
    ok(typeof teamLooksLikePhone_ === 'function' && teamLooksLikePhone_('010-1234-5678') === true && teamLooksLikePhone_('01012345678') === true &&
      teamLooksLikePhone_('민수') === false && teamLooksLikePhone_('010-123') === false, 'teamLooksLikePhone_: phone digits >=7 → true, plain names → false');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, teams: [['민수', '010-1234-5678']] })); }, 'bad_request'), 'saveTeam_ with 010-1234-5678 → bad_request (phone rejected)');
    ok(throwsCode(function () { saveTeam_(saveBody({ version: 2, teams: [['01012345678']] })); }, 'bad_request'), 'saveTeam_ with 01012345678 → bad_request (phone rejected)');
    ok(JSON.parse(window.__GS_PROPS.today_team).version === 2, 'validation failures never change the stored record');

    /* 7) 중복 이름 플래그(차단하지 않음) */
    var dup = saveTeam_(saveBody({ version: 2, teamSize: 2, teams: [['민수', '지연'], ['민수', '태호']] }));
    ok(dup.ok === true && JSON.stringify(dup.duplicates) === JSON.stringify(['민수']) && dup.team.version === 3,
      'duplicate names are flagged in duplicates[] and still saved (UI warns first)', dup.duplicates);

    /* 8) 90분 만료 */
    var recNow = readTeamRecord_();
    ok(recNow.version === 3 && recNow.teams[0][0] === '민수', 'readTeamRecord_ reads latest');
    var base = JSON.parse(window.__GS_PROPS.today_team);
    var old = Object.assign({}, base, { updatedAt: new Date(Date.now() - 91 * 60000).toISOString() });
    window.__GS_PROPS.today_team = JSON.stringify(old);
    var ex = teamGet_();
    ok(ex.ok === true && ex.exists === true && ex.expired === true, 'teamGet_: updatedAt 91 minutes ago → expired:true', ex.expired);
    var fresh = Object.assign({}, base, { updatedAt: new Date(Date.now() - 89 * 60000).toISOString() });
    window.__GS_PROPS.today_team = JSON.stringify(fresh);
    ok(teamGet_().expired === false, 'teamGet_: updatedAt 89 minutes ago → expired:false');
    window.__GS_PROPS.today_team = JSON.stringify(Object.assign({}, base, { updatedAt: 'garbage' }));
    ok(teamGet_().expired === true, 'teamGet_: unreadable updatedAt → expired:true');

    /* 9) lead.gs doPost 화이트리스트 — save_team 경유, unknown_action 방어 유지 */
    window.__GS_PROPS.today_team = JSON.stringify(base);
    var leadPost = JSON.parse(doPost({
      parameter: { secret: 'test-secret' },
      postData: { contents: JSON.stringify({ action: 'save_team', teamSize: 3, teams: [['새팀', '둘째']], classTime: '10:00', date: '2026-12-29', version: 3 }) }
    }).content);
    ok(leadPost.ok === true && leadPost.mode === 'team' && leadPost.team.version === 4 && leadPost.team.teams[0][0] === '새팀',
      'lead.gs doPost routes action=save_team → dotApiPost_ (whitelist)', leadPost);
    window.__OPEN_BY_ID_CALLS = 0;
    var leadOther = JSON.parse(doPost({
      parameter: {},
      postData: { contents: JSON.stringify({ action: 'save_team_typo', name: '김리드', phone: '010-0000-0001', agree: 'Y', src: 'naver' }) }
    }).content);
    ok(leadOther.v === 2 && leadOther.ok === false && leadOther.error === 'unknown_action' && window.__OPEN_BY_ID_CALLS === 0,
      'H1: lead.gs doPost still rejects non-whitelisted action with unknown_action (no lead sheet/mail)', leadOther);

    var viaGetRoute = JSON.parse(dotApiGet_({ parameter: { mode: 'team', secret: 'test-secret' } }).content);
    ok(viaGetRoute.ok === true && viaGetRoute.expired === false && viaGetRoute.team.version === 4 && viaGetRoute.team.updatedBy === 'team',
      'GET mode=team returns saved record with default updatedBy=team', viaGetRoute.team);
  } catch (e) {
    record('team-gs suite ran', false, (e && e.stack) || e);
  }

  var failed = results.filter(function (r) { return !r.ok; }).length;
  window.__DOT_TEAM_GS_TEST_RESULTS = {
    suite: 'team-gs',
    total: results.length,
    passed: results.length - failed,
    failed: failed,
    results: results
  };
})();
