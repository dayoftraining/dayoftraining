/* eslint-disable no-console */
/**
 * wod.gs(Code.gs) + lead.gs 팀 편성 함수 테스트 — 가짜 PropertiesService 로 today_team(slots) 을 실제 저장.
 *   · PropertiesService 단일 JSON(today_team.slots) — 시트를 쓰지 않는다
 *   · API_SECRET fail-closed (mode=team · save_team · delete_team_slot)
 *   · LockService.tryLock 실패 → busy · 슬롯별 version 낙관적 동시 편집(conflict)
 *   · 시간대별 슬롯: 18:30 저장 후 19:30 저장 → 둘 다 유지 · showFrom(-10분)/expiresAt(+50분) · 과거 슬롯 자동 정리
 *   · GET mode=team: 활성 슬롯(team) · 만료 전 slots 전체 · nextSlot 요약(이름 없음) · 레거시 단일 JSON 호환
 *   · delete_team_slot / save_team{deleteSlot:true} — 지정한 슬롯만 삭제
 *   · teamSize 2|3|4 · teams 검증 · classTime 필수/정규화 · 중복 이름 플래그 · M4 전화번호 거절
 *   · lead.gs doPost 화이트리스트(save_team 경유) + unknown_action 방어 유지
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
  window.SpreadsheetApp = {};

  /* 팀기록 탭을 위한 가짜 스프레드시트 (바인딩된 운영 시트) */
  function MakeSheet(name) {
    this.name = name;
    this.cells = [];
    this.formats = {};
    this.maxRows = 1000;
  }
  MakeSheet.prototype.getCell = function (r, c) {
    if (!this.cells[r - 1]) return '';
    var v = this.cells[r - 1][c - 1];
    return v === undefined ? '' : v;
  };
  MakeSheet.prototype.setCell = function (r, c, v) {
    while (this.cells.length < r) this.cells.push([]);
    var row = this.cells[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = v;
  };
  MakeSheet.prototype.getLastRow = function () {
    var last = 0;
    for (var r = 0; r < this.cells.length; r++) {
      var row = this.cells[r] || [];
      for (var c = 0; c < row.length; c++) {
        if (row[c] !== '' && row[c] !== undefined && row[c] !== null) { last = r + 1; break; }
      }
    }
    return last;
  };
  MakeSheet.prototype.getLastColumn = function () {
    var last = 0;
    for (var r = 0; r < this.cells.length; r++) {
      var row = this.cells[r] || [];
      for (var c = 0; c < row.length; c++) {
        if (row[c] !== '' && row[c] !== undefined && row[c] !== null) { last = Math.max(last, c + 1); }
      }
    }
    return last;
  };
  MakeSheet.prototype.getMaxRows = function () { return this.maxRows; };
  MakeSheet.prototype.insertRowsAfter = function (after, howMany) { this.maxRows += Math.max(0, Number(howMany) || 0); return this; };
  MakeSheet.prototype.getSheetName = function () { return this.name; };
  MakeSheet.prototype.getRange = function (r, c, nr, nc) {
    nr = nr || 1; nc = nc || 1;
    if (r > this.maxRows || r + nr - 1 > this.maxRows) throw new Error('row out of bounds: ' + r + '+' + nr + ' > ' + this.maxRows);
    var sh = this;
    var range = {
      getValues: function () {
        var out = [];
        for (var i = 0; i < nr; i++) {
          var row = [];
          for (var j = 0; j < nc; j++) row.push(sh.getCell(r + i, c + j));
          out.push(row);
        }
        return out;
      },
      getValue: function () { return sh.getCell(r, c); },
      setValues: function (vals) {
        if (window.__GS_FAIL_SETVALUES_AFTER != null) {
          if (window.__GS_FAIL_SETVALUES_AFTER <= 0) throw new Error('sheet write failed (test)');
          window.__GS_FAIL_SETVALUES_AFTER -= 1;
        }
        for (var i = 0; i < nr; i++) {
          for (var j = 0; j < nc; j++) {
            var v = vals[i] && vals[i][j] !== undefined ? vals[i][j] : '';
            sh.setCell(r + i, c + j, v);
          }
        }
        return range;
      },
      setValue: function (v) { sh.setCell(r, c, v); return range; },
      clearContent: function () {
        for (var i = 0; i < nr; i++) for (var j = 0; j < nc; j++) sh.setCell(r + i, c + j, '');
        return range;
      },
      setNumberFormat: function (f) {
        for (var i = 0; i < nr; i++) for (var j = 0; j < nc; j++) sh.formats[(r + i) + ',' + (c + j)] = f;
        return range;
      }
    };
    return range;
  };

  var ss = {
    sheets: [],
    getSheetByName: function (name) {
      for (var i = 0; i < this.sheets.length; i++) if (this.sheets[i].name === name) return this.sheets[i];
      return null;
    },
    insertSheet: function (name) { var sh = new MakeSheet(name); this.sheets.push(sh); return sh; },
    getSpreadsheetTimeZone: function () { return 'Asia/Seoul'; }
  };
  window.__GS_SHEETS = ss;
  window.__OPEN_BY_ID_CALLS = 0;
  window.SpreadsheetApp.getActiveSpreadsheet = function () { return ss; };
  window.SpreadsheetApp.openById = function () { window.__OPEN_BY_ID_CALLS += 1; return ss; };
  window.__GS_SS_FAIL = false;
  var origGetActive = window.SpreadsheetApp.getActiveSpreadsheet;
  window.SpreadsheetApp.getActiveSpreadsheet = function () {
    if (window.__GS_SS_FAIL) throw new Error('spreadsheet unavailable');
    return origGetActive();
  };

  var realNow = Date.now;
  function withNow(iso, fn) {
    var ms = Date.parse(iso);
    Date.now = function () { return ms; };
    try { return fn(); } finally { Date.now = realNow; }
  }

  var DAY = '2026-12-30';
  function saveBody(over) {
    var base = {
      action: 'save_team', teamSize: 3, classTime: '18:30', date: DAY, version: 0,
      teams: [['민수', '지연', '태호'], ['서연', '현우', '유진']]
    };
    Object.keys(over || {}).forEach(function (k) { base[k] = over[k]; });
    return base;
  }
  function stored() { return JSON.parse(window.__GS_PROPS.today_team); }

  try {
    ok(typeof saveTeam_ === 'function' && typeof teamGet_ === 'function' && typeof deleteTeamSlot_ === 'function' && typeof requireTeamSecret_ === 'function',
      'Code.gs defines team functions (saveTeam_/teamGet_/deleteTeamSlot_/requireTeamSecret_)');
    ok(typeof doPost === 'function' && typeof doGet === 'function' && typeof VERSION !== 'undefined',
      'lead.gs loaded alongside Code.gs (doPost/doGet/VERSION present)');
    eq(DOT_API_VERSION, '1.15.0', 'DOT_API_VERSION is 1.15.0');
    eq(TEAM_HISTORY_TAB_NAME, '팀기록', 'TEAM_HISTORY_TAB_NAME is 팀기록');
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
    ok(before.ok === true && before.exists === false && before.team === null && before.expired === true && JSON.stringify(before.slots) === '{}' && before.nextSlot === null && JSON.stringify(before.pairs) === '[]',
      'teamGet_ before any save → exists:false, team:null, expired:true, slots:{}, nextSlot:null, pairs:[]', before);
    ok(ss.getSheetByName('팀기록') === null, 'GET mode=team never creates the 팀기록 tab (read only)');
    ok(window.__GS_PROPS.today_team === undefined, 'no today_team property before first save');

    /* 3) 저장 — 슬롯 1개 · showFrom(-10분)/expiresAt(+50분) · 슬롯별 version 1 */
    propWrites.length = 0;
    var saved = withNow('2026-12-29T23:00:00.000Z', function () { return saveTeam_(saveBody({ classTime: '9:05', updatedBy: '윤찬호' })); }); // 2026-12-30 08:00 KST
    ok(saved.ok === true && saved.mode === 'team' && saved.created === true && saved.team.version === 1 && saved.expired === false,
      'saveTeam_ create → ok, created:true, version 1', saved);
    eq([saved.team.classDate, saved.team.classTime, saved.team.teamSize, saved.team.updatedBy, saved.team.version,
      saved.team.showFrom, saved.team.expiresAt],
      [DAY, '09:05', 3, '윤찬호', 1, '2026-12-29T23:55:00.000Z', '2026-12-30T00:55:00.000Z'],
      'saveTeam_ normalizes classTime + showFrom = start-10m (08:55 KST) + expiresAt = start+50m (09:55 KST)');
    eq(saved.team.teams, [['민수', '지연', '태호'], ['서연', '현우', '유진']], 'saveTeam_ keeps names exactly as entered (no surname stripping)');
    eq(saved.team.roster, ['민수', '지연', '태호', '서연', '현우', '유진'], 'saveTeam_ response derives flattened roster from teams (not stored)');
    ok(propWrites.length === 1 && propWrites[0] === 'today_team', 'only script property today_team is written', propWrites);
    var storedObj = stored();
    ok(storedObj && storedObj.slots && typeof storedObj.slots[DAY + ' 09:05'] === 'object' && storedObj.slots[DAY + ' 09:05'].version === 1,
      'today_team JSON has slots["YYYY-MM-DD HH:mm"] = { classDate, classTime, teamSize, teams, updatedAt, updatedBy, showFrom, expiresAt, version }', Object.keys(storedObj));
    ok(!('roster' in storedObj.slots[DAY + ' 09:05']),
      'M5: stored slot no longer duplicates roster (teams only; roster is derived in responses)', Object.keys(storedObj.slots[DAY + ' 09:05']));
    ok(JSON.stringify(storedObj).indexOf('"roster"') < 0, 'M5: today_team JSON contains no roster key at all');
    eq(Object.keys(window.__GS_PROPS).sort(), ['API_SECRET', 'today_team'], 'no other script property is created (still 1 record, no history)');

    /* 4) 다중 슬롯 — 18:30 저장 후 19:30 저장 → 둘 다 유지 · 같은 시간대만 version 증가 */
    window.__GS_PROPS.today_team = undefined; propWrites.length = 0;
    var s1830 = withNow('2026-12-30T04:00:00.000Z', function () { return saveTeam_(saveBody({ classTime: '18:30', version: 0 })); });
    var s1930 = withNow('2026-12-30T04:05:00.000Z', function () { return saveTeam_(saveBody({ classTime: '19:30', version: 0, teams: [['다른팀', '둘째'], ['셋째']] })); });
    eq([s1830.team.version, s1930.team.version, s1930.created], [1, 1, true], '18:30 slot v1 · 19:30 slot v1 independently (created:true)');
    eq([s1830.team.showFrom, s1830.team.expiresAt], ['2026-12-30T09:20:00.000Z', '2026-12-30T10:20:00.000Z'], '18:30 slot: showFrom 18:20 KST · expiresAt 19:20 KST');
    eq([s1930.team.showFrom, s1930.team.expiresAt], ['2026-12-30T10:20:00.000Z', '2026-12-30T11:20:00.000Z'], '19:30 slot: showFrom 19:20 KST · expiresAt 20:20 KST');
    eq(Object.keys(stored().slots).sort(), [DAY + ' 18:30', DAY + ' 19:30'], 'both 18:30 and 19:30 slots kept in today_team.slots');
    eq(stored().slots[DAY + ' 18:30'].teams[0][0], '민수', 'saving 19:30 leaves the 18:30 teams untouched');
    var s1830b = withNow('2026-12-30T04:10:00.000Z', function () { return saveTeam_(saveBody({ classTime: '18:30', version: 1, teams: [['민수', '지연'], ['태호', '서연']] })); });
    eq([s1830b.team.version, s1830b.created, s1830b.team.teams[0]], [2, false, ['민수', '지연']], 're-save 18:30 with current version 1 → version 2');
    eq(stored().slots[DAY + ' 19:30'].version, 1, '19:30 slot version stays 1 after re-saving 18:30');
    var sStale1 = withNow('2026-12-30T04:11:00.000Z', function () {
      return saveTeam_(saveBody({ classTime: '18:30', version: 1, teams: [['민수', '지연'], ['태호', '서연']] }));
    });
    ok(sStale1.ok === true && sStale1.team.version === 3, 'save 18:30 with stale version 1 (now 2) → last-write-wins, version 3 (no conflict)', sStale1.team && sStale1.team.version);
    var sStale2 = withNow('2026-12-30T04:11:30.000Z', function () {
      return saveTeam_(saveBody({ classTime: '19:30', version: 0, teams: [['다른팀', '둘째'], ['셋째']] }));
    });
    ok(sStale2.ok === true && sStale2.team.version === 2, 'save 19:30 without version (0) while slot exists → last-write-wins, version 2 (no conflict)', sStale2.team && sStale2.team.version);
    var s2030 = withNow('2026-12-30T04:12:00.000Z', function () { return saveTeam_(saveBody({ classTime: '20:30', version: 0 })); });
    ok(s2030.ok === true && s2030.team.version === 1, 'different time slot (20:30) can be saved with version 0 while 18:30/19:30 exist');

    /* 5) GET — 활성 슬롯(만료 전 가장 이른 수업 즉시 · v1.11.0) · 만료 전 슬롯 전체 · nextSlot(다음 타임 · 이름 없음) */
    function getAt(iso) { return withNow(iso, function () { return teamGet_(); }); }
    var g1315 = getAt('2026-12-30T13:15:00+09:00');
    ok(g1315.team && g1315.team.classTime === '18:30' && g1315.expired === false && g1315.expiresAt === '2026-12-30T10:20:00.000Z' &&
      g1315.nextSlot && g1315.nextSlot.classTime === '19:30',
      '13:15 (before the old 10-min gate) → 18:30 team is ALREADY active (no 10-min wait) · nextSlot 19:30', g1315.team && g1315.team.classTime);
    var g1819 = getAt('2026-12-30T18:19:59+09:00');
    ok(g1819.team && g1819.team.classTime === '18:30' && g1819.expired === false && g1819.expiresAt === '2026-12-30T10:20:00.000Z' &&
      g1819.nextSlot && g1819.nextSlot.classTime === '19:30' && g1819.nextSlot.teamCount === 2 && g1819.nextSlot.memberCount === 3,
      '18:19:59 → active 18:30 (2팀·4명) · nextSlot 19:30 (2팀·3명)', g1819.nextSlot);
    ok(JSON.stringify(g1819.nextSlot).indexOf('민수') < 0 && JSON.stringify(g1819.nextSlot).indexOf('지연') < 0,
      'nextSlot summary contains no member names');
    eq([g1819.nextSlot.classDate, g1819.nextSlot.showFrom, g1819.nextSlot.expiresAt], [DAY, '2026-12-30T10:20:00.000Z', '2026-12-30T11:20:00.000Z'],
      'nextSlot summary has classDate/showFrom/expiresAt (19:30 slot)');
    var g1820 = getAt('2026-12-30T18:20:00+09:00');
    ok(g1820.team && g1820.team.classTime === '18:30' && g1820.expired === false &&
      g1820.nextSlot && g1820.nextSlot.classTime === '19:30',
      '18:20:00 → active = 18:30 team · nextSlot = 19:30', g1820.nextSlot);
    var g1919 = getAt('2026-12-30T19:19:59.999+09:00');
    ok(g1919.team && g1919.team.classTime === '18:30', '19:19:59.999 → still 18:30 team');
    var g1920 = getAt('2026-12-30T19:20:00+09:00');
    ok(g1920.team && g1920.team.classTime === '19:30' && g1920.team.teams[0][0] === '다른팀' && g1920.nextSlot && g1920.nextSlot.classTime === '20:30',
      '19:20:00 exactly (18:30 expires) → switches to 19:30 team · nextSlot 20:30', g1920.team && g1920.team.classTime);
    var g2030 = getAt('2026-12-30T20:20:00+09:00');
    ok(g2030.team && g2030.team.classTime === '20:30' && g2030.nextSlot === null, '20:20:00 → 20:30 team · no nextSlot');
    var g2120 = getAt('2026-12-30T21:20:00+09:00');
    ok(g2120.team === null && g2120.expired === true && Object.keys(g2120.slots).length === 3 && g2120.nextSlot === null,
      '21:20:00 (last slot expired) → team null · expired true · today slots retained for coach restore', g2120);
    ok(g1819.slots && Object.keys(g1819.slots).length === 3, 'GET slots includes all non-expired slots (18:30 · 19:30 · 20:30)');

    /* 6) 만료 슬롯 자동 정리 — 저장 시 expiresAt <= now 인 과거 슬롯은 삭제 */
    withNow('2026-12-30T20:22:00+09:00', function () {}); // (기준 시각 설명용)
    var pruned = withNow('2026-12-30T20:22:00+09:00', function () { return saveTeam_(saveBody({ classTime: '20:30', version: 1, teams: [['정리후']] })); });
    eq(Object.keys(stored().slots).sort(), [DAY + ' 18:30', DAY + ' 19:30', DAY + ' 20:30'], 'saving at 20:22 keeps today\'s ended slots (18:30/19:30) for coach restore', Object.keys(stored().slots));
    ok(pruned.ok === true && pruned.slots && Object.keys(pruned.slots).length === 3, 'save response slots include today\'s ended slots');

    /* 7) delete_team_slot / save_team{deleteSlot:true} — 지정한 슬롯만 삭제 · 다른 시간대 유지 */
    window.__GS_PROPS.today_team = undefined;
    withNow('2026-12-30T04:00:00.000Z', function () { saveTeam_(saveBody({ classTime: '18:30', version: 0 })); });
    withNow('2026-12-30T04:00:00.000Z', function () { saveTeam_(saveBody({ classTime: '19:30', version: 0 })); });
    var del1 = withNow('2026-12-30T04:30:00.000Z', function () { return deleteTeamSlot_({ classTime: '19:30', date: DAY }); });
    ok(del1.ok === true && del1.deleted === true && Object.keys(del1.slots).join(',') === DAY + ' 18:30',
      'delete_team_slot 19:30 → deleted:true, only 18:30 remains', Object.keys(del1.slots));
    eq(Object.keys(stored().slots), [DAY + ' 18:30'], 'stored today_team.slots keeps 18:30 after deleting 19:30');
    var del2 = withNow('2026-12-30T04:31:00.000Z', function () { return deleteTeamSlot_({ classTime: '19:30', date: DAY }); });
    ok(del2.ok === true && del2.deleted === false, 'delete_team_slot on missing slot → ok, deleted:false (idempotent)');
    var del3 = withNow('2026-12-30T04:32:00.000Z', function () { return saveTeam_(saveBody({ deleteSlot: true, classTime: '18:30', date: DAY })); });
    ok(del3.ok === true && del3.deleted === true && Object.keys(del3.slots).length === 0 && Object.keys(stored().slots).length === 0,
      'save_team{deleteSlot:true} deletes that slot (used by api/team.js because lead.gs whitelist allows only save_team)', del3);
    ok(throwsCode(function () { deleteTeamSlot_({ classTime: '99:99' }); }, 'bad_request'), 'delete_team_slot invalid classTime → bad_request');
    ok(throwsCode(function () { deleteTeamSlot_({ classTime: '18:30', date: '2026-02-30' }); }, 'bad_request'), 'delete_team_slot invalid date → bad_request');

    /* 8) LockService.tryLock 실패 → busy */
    window.__GS_PROPS.today_team = undefined;
    withNow('2026-12-30T04:00:00.000Z', function () { saveTeam_(saveBody({ classTime: '18:30', version: 0 })); });
    window.__GS_LOCK.tryLockResult = false;
    ok(throwsCode(function () { withNow('2026-12-30T04:01:00.000Z', function () { saveTeam_(saveBody({ classTime: '19:30', version: 0 })); }); }, 'busy'), 'saveTeam_: tryLock failure → busy');
    ok(throwsCode(function () { deleteTeamSlot_({ classTime: '18:30', date: DAY }); }, 'busy'), 'deleteTeamSlot_: tryLock failure → busy');
    window.__GS_LOCK.tryLockResult = true;
    eq(Object.keys(stored().slots), [DAY + ' 18:30'], 'busy failure leaves stored record untouched');

    /* 9) 입력 검증 + M4 전화번호 거절 */
    function bad(over, code) { return throwsCode(function () { withNow('2026-12-30T04:02:00.000Z', function () { saveTeam_(saveBody(Object.assign({ classTime: '21:00', version: 0 }, over))); }); }, code || 'bad_request'); }
    ok(bad({ teamSize: 5 }), 'teamSize 5 → bad_request');
    ok(bad({ teamSize: 1 }), 'teamSize 1 → bad_request');
    ok(bad({ teamSize: 'abc' }), 'non-numeric teamSize → bad_request');
    ok(bad({ teams: [] }), 'empty teams → bad_request');
    ok(bad({ teams: [[]] }), 'empty team → bad_request');
    ok(bad({ teams: [['민수', '  ']] }), 'blank name → bad_request');
    ok(bad({ teams: [[42]] }), 'non-string name → bad_request');
    ok(bad({ teams: [['가'.repeat(31)]] }), 'name over 30 chars → bad_request');
    ok(bad({ classTime: '' }), 'empty classTime → bad_request (수업 시간 선택 필요)');
    ok(bad({ classTime: '25:00' }), 'invalid classTime → bad_request');
    ok(bad({ date: '2026-02-30' }), 'invalid date → bad_request');
    ok(bad({ version: -1 }), 'negative version → bad_request');
    ok(typeof teamLooksLikePhone_ === 'function' && teamLooksLikePhone_('010-1234-5678') === true && teamLooksLikePhone_('01012345678') === true &&
      teamLooksLikePhone_('민수') === false && teamLooksLikePhone_('010-123') === false, 'teamLooksLikePhone_: phone digits >=7 → true, plain names → false');
    ok(bad({ teams: [['민수', '010-1234-5678']] }), 'saveTeam_ with 010-1234-5678 → bad_request (phone rejected)');
    ok(bad({ teams: [['01012345678']] }), 'saveTeam_ with 01012345678 → bad_request (phone rejected)');
    eq(Object.keys(stored().slots), [DAY + ' 18:30'], 'validation failures never change the stored record');

    /* 10) 중복 이름 플래그(차단하지 않음) */
    var dup = withNow('2026-12-30T04:03:00.000Z', function () {
      return saveTeam_(saveBody({ classTime: '21:00', version: 0, teamSize: 2, teams: [['민수', '지연'], ['민수', '태호']] }));
    });
    ok(dup.ok === true && JSON.stringify(dup.duplicates) === JSON.stringify(['민수']) && dup.team.version === 1,
      'duplicate names are flagged in duplicates[] and still saved (UI warns first)', dup.duplicates);

    /* 11) 레거시 단일 JSON 호환 — slots 없는 구형 today_team 을 슬롯 1개로 읽는다 */
    var legacyRec = {
      date: DAY, classTime: '18:30', teamSize: 3, teams: [['옛팀', '둘째', '셋째']],
      updatedAt: '2026-12-30T04:00:00.000Z', updatedBy: 'coach', version: 7
    };
    window.__GS_PROPS.today_team = JSON.stringify(legacyRec);
    var legBefore = getAt('2026-12-30T18:00:00+09:00');
    ok(legBefore.team && legBefore.team.classTime === '18:30' && legBefore.team.teams[0][0] === '옛팀' && legBefore.team.version === 7 &&
      Object.keys(legBefore.slots).join(',') === DAY + ' 18:30', 'legacy single JSON (no slots) is read as 1 slot · active even before 18:20 (old immediate-show behaviour)', legBefore.team && legBefore.team.classTime);
    var legExpired = getAt('2026-12-30T19:20:00+09:00');
    ok(legExpired.team === null && legExpired.expired === true && Object.keys(legExpired.slots).length === 1 && !!legExpired.slots[DAY + ' 18:30'], 'legacy classTime slot expires at start+50m (19:20) but today slot is retained for coach restore');
    // 레거시(classTime 없음): updatedAt + 90분
    var legacyNoSlot = { date: '', classTime: '', teamSize: 3, teams: [['옛팀']], updatedAt: '2026-12-30T04:00:00.000Z', updatedBy: 'coach', version: 2 };
    window.__GS_PROPS.today_team = JSON.stringify(legacyNoSlot);
    var legOld = getAt('2026-12-30T05:31:00.000Z'); // 13:00 + 91분
    ok(legOld.team === null && legOld.expired === true, 'legacy record without classTime: updatedAt + 91m → expired:true');
    var legFresh = getAt('2026-12-30T04:10:00.000Z');
    ok(legFresh.team && legFresh.team.teams[0][0] === '옛팀' && legFresh.expiresAt === '2026-12-30T05:30:00.000Z',
      'legacy record without classTime: updatedAt + 10m → active · expiresAt = updatedAt + 90m', legFresh.expiresAt);
    // 레거시를 읽은 뒤 다른 시간대 새 슬롯 저장 → 레거시(살아 있으면) 유지 + 새 슬롯 추가
    window.__GS_PROPS.today_team = JSON.stringify(legacyRec);
    var afterLegacySave = withNow('2026-12-30T04:30:00.000Z', function () { return saveTeam_(saveBody({ classTime: '19:30', version: 0, teams: [['새팀']] })); });
    eq(Object.keys(stored().slots).sort(), [DAY + ' 18:30', DAY + ' 19:30'], 'saving 19:30 after legacy record keeps live legacy 18:30 + adds 19:30');
    ok(afterLegacySave.ok === true, 'save on top of legacy record succeeds');

    /* 12) 라우팅 — GET mode=team · POST save_team · POST delete_team_slot · lead.gs 화이트리스트 */
    window.__GS_PROPS.today_team = undefined;
    var routedSave = withNow('2026-12-30T04:00:00.000Z', function () {
      return JSON.parse(dotApiPost_({ parameter: { secret: 'test-secret' }, postData: { contents: JSON.stringify(saveBody({ classTime: '18:30', date: DAY, version: 0 })) } }).content);
    });
    ok(routedSave.ok === true && routedSave.mode === 'team' && routedSave.team.classTime === '18:30' && routedSave.team.version === 1,
      'POST dotApiPost_ action=save_team saves slot via router', routedSave.team && routedSave.team.classTime);
    var routedGet = withNow('2026-12-30T04:00:00.000Z', function () {
      return JSON.parse(dotApiGet_({ parameter: { mode: 'team', secret: 'test-secret' } }).content);
    });
    ok(routedGet.ok === true && routedGet.mode === 'team' && routedGet.slots && Object.keys(routedGet.slots).length === 1,
      'GET dotApiGet_ mode=team returns slots map', routedGet);
    var routedDel = withNow('2026-12-30T04:00:00.000Z', function () {
      return JSON.parse(dotApiPost_({ parameter: { secret: 'test-secret' }, postData: { contents: JSON.stringify({ action: 'delete_team_slot', classTime: '18:30', date: DAY }) } }).content);
    });
    ok(routedDel.ok === true && routedDel.deleted === true && Object.keys(routedDel.slots).length === 0, 'POST dotApiPost_ action=delete_team_slot deletes slot via router', routedDel);

    // lead.gs doPost 화이트리스트 — save_team 경유 · deleteSlot 위임 · unknown_action 방어 유지
    var leadPost = withNow('2026-12-30T04:00:00.000Z', function () {
      return JSON.parse(doPost({
        parameter: { secret: 'test-secret' },
        postData: { contents: JSON.stringify({ action: 'save_team', teamSize: 3, teams: [['새팀', '둘째']], classTime: '18:30', date: DAY, version: 0 }) }
      }).content);
    });
    ok(leadPost.ok === true && leadPost.mode === 'team' && leadPost.team.version === 1 && leadPost.team.teams[0][0] === '새팀',
      'lead.gs doPost routes action=save_team → dotApiPost_ (whitelist)', leadPost);
    var leadDel = withNow('2026-12-30T04:00:00.000Z', function () {
      return JSON.parse(doPost({
        parameter: { secret: 'test-secret' },
        postData: { contents: JSON.stringify({ action: 'save_team', deleteSlot: true, classTime: '18:30', date: DAY }) }
      }).content);
    });
    ok(leadDel.ok === true && leadDel.deleted === true, 'lead.gs doPost save_team{deleteSlot:true} → deletes slot without touching lead.gs whitelist', leadDel);
    window.__OPEN_BY_ID_CALLS = 0;
    var leadOther = JSON.parse(doPost({
      parameter: {},
      postData: { contents: JSON.stringify({ action: 'save_team_typo', name: '김리드', phone: '010-0000-0001', agree: 'Y', src: 'naver' }) }
    }).content);
    ok(leadOther.v === 2 && leadOther.ok === false && leadOther.error === 'unknown_action' && window.__OPEN_BY_ID_CALLS === 0,
      'H1: lead.gs doPost still rejects non-whitelisted action with unknown_action (no lead sheet/mail)', leadOther);
    /* 13) 팀기록 자동 적립 · 교체 · 삭제 · 실패 가드 · teamPairs_ (v1.11.0) */
    ss.sheets = [];
    window.__GS_PROPS.today_team = undefined;
    var A = '2026-12-30', B = '2026-12-31';
    withNow('2026-12-28T04:00:00.000Z', function () {
      return saveTeam_(saveBody({ date: A, classTime: '18:30', version: 0, updatedBy: '윤찬호', teams: [['가온', '나래', '다온'], ['라온', '마루']] }));
    });
    var hSh = ss.getSheetByName('팀기록');
    ok(!!hSh, 'save_team creates the 팀기록 tab automatically');
    eq(hSh.getRange(1, 1, 1, TEAM_HISTORY_HEADER.length).getValues()[0],
      ['classDate', 'classTime', 'teamIndex', 'teamName', 'members', 'teamSize', 'updatedAt', 'updatedBy', 'version'],
      '팀기록 header row matches the 9-column spec');
    eq(hSh.getRange(2, 1, 2, TEAM_HISTORY_HEADER.length).getValues(), [
      [A, '18:30', 1, 'TEAM A', '가온, 나래, 다온', 3, '2026-12-28T04:00:00.000Z', '윤찬호', 1],
      [A, '18:30', 2, 'TEAM B', '라온, 마루', 3, '2026-12-28T04:00:00.000Z', '윤찬호', 1]
    ], 'save_team writes 1 row per team (teamIndex 1-based · teamName · comma members · no phones)');
    eq(hSh.getLastRow(), 3, '팀기록 has header + 2 team rows');
    withNow('2026-12-28T04:05:00.000Z', function () {
      return saveTeam_(saveBody({ date: B, classTime: '18:30', version: 0, teams: [['가온', '나래', '마루']] }));
    });
    eq(hSh.getLastRow(), 4, 'saving another date keeps previous date rows (header + 3)');
    withNow('2026-12-28T04:10:00.000Z', function () {
      return saveTeam_(saveBody({ date: A, classTime: '18:30', version: 1, teams: [['가온', '나래', '다온']] }));
    });
    // M6: 시트 전체를 지우지 않고 해당 (date,time) 행만 교체 — 남은 매칭 행은 비고, 다른 날짜(B) 행은 그 자리 그대로
    var allRowsAfterResave = hSh.getRange(2, 1, hSh.getLastRow() - 1, 9).getValues();
    var aRows = allRowsAfterResave.filter(function (row) { return row[0] === A && row[1] === '18:30'; });
    var bRowsAfterResave = allRowsAfterResave.filter(function (row) { return row[0] === B && row[1] === '18:30'; });
    ok(aRows.length === 1 && aRows[0][4] === '가온, 나래, 다온' && aRows[0][8] === 2,
      'M6: re-saving the same (date,time) leaves only one A row with its latest members (version 2)', aRows);
    ok(bRowsAfterResave.length === 1 && bRowsAfterResave[0][4] === '가온, 나래, 마루',
      'M6: unrelated date B row is preserved untouched (still 1 row at its original position)', bRowsAfterResave);
    // L5(v1.14.0): 시트를 통째로 다시 쓰지 않고 매칭 행 자리에서 바꾼다 — 남는 A 행은 우리 9열만 비우고(빈 행), 다른 날짜 B 행은 원래 행 번호 그대로
    var nonBlank = allRowsAfterResave.filter(function (row) { return row[0] || row[4]; });
    ok(nonBlank.length === 2 && allRowsAfterResave[0][0] === A && allRowsAfterResave[2][0] === B,
      'L5: in-place replace keeps the unrelated B row at its original row number (blanked leftover row in place, no reorder)', allRowsAfterResave);

    var gPairs = withNow('2026-12-28T04:30:00.000Z', function () { return teamGet_(); });
    eq(gPairs.pairs, [{ a: '가온', b: '나래', count: 2 }],
      'teamGet_ pairs: same pair across two classes → count 2 (count<2 pairs dropped, sorted desc)');
    ok(Array.isArray(gPairs.pairs) && JSON.stringify(gPairs.pairs).indexOf('다온') < 0 && JSON.stringify(gPairs.pairs).indexOf('마루') < 0,
      'teamGet_ pairs omits pairs that met only once');

    /* 동명이인 접미사(민수 A) 제외 — 두 번 같이해도 쌍에 나오지 않는다 */
    withNow('2026-12-28T04:20:00.000Z', function () {
      saveTeam_(saveBody({ date: '2027-01-01', classTime: '18:30', version: 0, teams: [['민수 A', '지연', '태호']] }));
    });
    withNow('2026-12-28T04:21:00.000Z', function () {
      saveTeam_(saveBody({ date: '2027-01-02', classTime: '18:30', version: 0, teams: [['민수 A', '지연', '태호']] }));
    });
    var gDup = withNow('2026-12-28T04:30:00.000Z', function () { return teamGet_(); });
    ok(gDup.pairs.some(function (p) { return p.a === '지연' && p.b === '태호' && p.count === 2; }),
      'teamPairs_ still counts normal names in the same team (지연·태호 count 2)', gDup.pairs);
    ok(!gDup.pairs.some(function (p) { return /\s+[A-Z]$/.test(p.a) || /\s+[A-Z]$/.test(p.b); }),
      'teamPairs_ excludes names with a duplicate suffix (민수 A) from pair counts', gDup.pairs);

    /* 56일(8주) 윈도우 밖 — 2026-10-01/02 는 2026-12-28 기준 제외 */
    withNow('2026-12-28T04:20:00.000Z', function () {
      saveTeam_(saveBody({ date: '2026-10-01', classTime: '18:30', version: 0, teams: [['옛가온', '옛나래']] }));
    });
    withNow('2026-12-28T04:21:00.000Z', function () {
      saveTeam_(saveBody({ date: '2026-10-02', classTime: '18:30', version: 0, teams: [['옛가온', '옛나래']] }));
    });
    var gWin = withNow('2026-12-28T04:30:00.000Z', function () { return teamGet_(); });
    ok(!gWin.pairs.some(function (p) { return p.a === '옛가온' || p.b === '옛가온'; }),
      'teamPairs_ ignores rows older than 56 days (2026-10-01/02 excluded)', gWin.pairs);

    /* deleteSlot:true → 그 (date,time) 팀기록 행만 비운다 · 다른 날짜 행은 그대로 · pairs 에서도 빠진다 */
    var rowsBeforeDel = hSh.getRange(2, 1, hSh.getLastRow() - 1, 9).getValues().filter(function (row) { return row[0] || row[4]; });
    var othersBeforeDel = JSON.stringify(rowsBeforeDel.filter(function (row) { return !(row[0] === A && row[1] === '18:30'); }));
    var delHist = withNow('2026-12-28T04:40:00.000Z', function () { return saveTeam_(saveBody({ deleteSlot: true, date: A, classTime: '18:30' })); });
    ok(delHist.ok === true && delHist.deleted === true, 'save_team{deleteSlot:true} deletes the slot', delHist);
    var rowsAfterDel = hSh.getRange(2, 1, hSh.getLastRow() - 1, 9).getValues().filter(function (row) { return row[0] || row[4]; });
    var othersAfterDel = JSON.stringify(rowsAfterDel.filter(function (row) { return !(row[0] === A && row[1] === '18:30'); }));
    ok(othersAfterDel === othersBeforeDel && rowsAfterDel.length === rowsBeforeDel.length - 1,
      'M6: deleteSlot clears only that slot\'s 팀기록 rows — every other date/time row is untouched', [rowsBeforeDel.length, rowsAfterDel.length]);
    var gAfterDel = withNow('2026-12-28T04:40:00.000Z', function () { return teamGet_(); });
    ok(!gAfterDel.pairs.some(function (p) { return p.a === '가온' && p.b === '나래'; }) &&
      gAfterDel.pairs.some(function (p) { return p.a === '지연' && p.b === '태호' && p.count === 2; }),
      'after deleteSlot:true, 가온-나래 (now count 1) drops out · other dates\' pairs remain', gAfterDel.pairs);
    ok(hSh.getRange(2, 1, hSh.getLastRow() - 1, 9).getValues().every(function (row) {
      return !(row[0] === A && row[1] === '18:30');
    }), 'no 팀기록 rows left for the deleted (date,time)');

    /* 기록 실패 가드 — 팀기록 쓰기가 실패해도 슬롯 저장은 성공 + warnings */
    window.__GS_SS_FAIL = true;
    var guarded = withNow('2026-12-28T04:50:00.000Z', function () {
      return saveTeam_(saveBody({ date: '2027-01-03', classTime: '18:30', version: 0, teams: [['실패가드', '둘째']] }));
    });
    window.__GS_SS_FAIL = false;
    ok(guarded.ok === true && guarded.team && guarded.team.classDate === '2027-01-03' && stored().slots['2027-01-03 18:30'],
      '팀기록 write failure never blocks the slot save (today_team still saved)', guarded);
    ok(Array.isArray(guarded.warnings) && guarded.warnings.length === 1 && /팀기록/.test(guarded.warnings[0]),
      '팀기록 write failure is reported lightly in warnings[]', guarded.warnings);
    window.__GS_SS_FAIL = true;
    var delGuard = withNow('2026-12-28T04:51:00.000Z', function () { return deleteTeamSlot_({ date: '2027-01-03', classTime: '18:30' }); });
    window.__GS_SS_FAIL = false;
    ok(delGuard.ok === true && delGuard.deleted === true && Array.isArray(delGuard.warnings) && delGuard.warnings.length === 1,
      'deleteSlot history failure is also guarded (slot delete still ok + warnings)', delGuard.warnings);
    ok(Array.isArray(guarded.pairs) && Array.isArray(delGuard.pairs), 'save_team / deleteSlot responses include pairs[] for the coach UI');

    /* 14) L1 (v1.12.0): TV 읽기 요청(forTv=1) 은 팀기록 조회(teamPairs_)를 건너뛴다 · 코치 응답은 pairs 그대로 */
    /* L4: 기준 시각을 고정한다 — 실제 Date.now 를 쓰면 저장된 슬롯이 만료돼 시간이 지나면 실패한다(고정 날짜 플레이크). 저장된 슬롯이 살아 있는 2026-12-28 13:30 KST 에서 확인한다 */
    var origTeamPairs = teamPairs_;
    teamPairs_ = function () { throw new Error('teamPairs_ must not run for TV polling'); };
    var tvGetResp = withNow('2026-12-28T04:30:00.000Z', function () {
      return JSON.parse(dotApiGet_({ parameter: { mode: 'team', secret: 'test-secret', forTv: '1' } }).content);
    });
    var tvSkippedOk = tvGetResp.ok === true && Array.isArray(tvGetResp.pairs) && tvGetResp.pairs.length === 0;
    teamPairs_ = origTeamPairs;
    ok(tvSkippedOk, 'L1: GET mode=team&forTv=1 skips the 팀기록 read (teamPairs_ never called · pairs [])', tvGetResp);
    ok(tvGetResp.team && Array.isArray(tvGetResp.team.roster) && tvGetResp.team.roster.length > 0,
      'L1: TV response still carries the active team with roster derived from teams', tvGetResp.team && tvGetResp.team.roster);
    var coachGetResp = withNow('2026-12-28T04:30:00.000Z', function () { return teamGet_(); });
    ok(Array.isArray(coachGetResp.pairs) && coachGetResp.pairs.some(function (p) { return p.a === '지연' && p.b === '태호' && p.count === 2; }),
      'L1: coach GET (no forTv) still receives pairs[]', coachGetResp.pairs);
    var coachViaHandler = withNow('2026-12-28T04:30:00.000Z', function () {
      return JSON.parse(dotApiGet_({ parameter: { mode: 'team', secret: 'test-secret' } }).content);
    });
    ok(coachViaHandler.ok === true && Array.isArray(coachViaHandler.pairs) && coachViaHandler.pairs.length > 0,
      'L1: handler without forTv returns pairs for the coach UI', coachViaHandler.pairs.length);

    /* 15) M6 (v1.12.0): 팀기록 교체가 중간에 실패해도 다른 날짜·시간대 행은 남는다 (전체 삭제 후 재쓰기 아님) */
    ss.sheets = [];
    window.__GS_PROPS.today_team = undefined;
    withNow('2026-12-28T05:00:00.000Z', function () {
      saveTeam_(saveBody({ date: '2027-02-01', classTime: '18:30', version: 0, teams: [['첫째날', '둘']] }));
    });
    withNow('2026-12-28T05:01:00.000Z', function () {
      saveTeam_(saveBody({ date: '2027-02-02', classTime: '19:30', version: 0, teams: [['둘째날', '둘']] }));
    });
    var hSh2 = ss.getSheetByName('팀기록');
    window.__GS_FAIL_SETVALUES_AFTER = 0; // 배치 쓰기(setValues) 자체가 실패
    var midFail = false;
    try {
      withNow('2026-12-28T05:02:00.000Z', function () {
        teamHistoryReplace_('2027-02-01', '18:30', [['A1', 'A2'], ['B1', 'B2'], ['C1', 'C2']], 3, '2026-12-28T05:02:00.000Z', 'tester', 2);
      });
    } catch (e) { midFail = true; }
    window.__GS_FAIL_SETVALUES_AFTER = null;
    var midRows = hSh2.getRange(2, 1, hSh2.getLastRow() - 1, 9).getValues();
    ok(midFail === true, 'L2: simulated batch write failure did throw');
    ok(midRows.some(function (r) { return r[0] === '2027-02-02' && r[4] === '둘째날, 둘'; }),
      'L2: unrelated date row (2027-02-02 19:30) survives a failed batch write untouched', midRows);
    ok(midRows.some(function (r) { return r[0] === '2027-02-01' && r[4] === '첫째날, 둘'; }),
      'L2: the previous 2027-02-01 row is untouched by the failed batch (no partial write)', midRows);
    // 실패 뒤 다시 성공하면 한 번의 배치 쓰기로 통째로 교체되고 빈 행이 쌓이지 않는다
    withNow('2026-12-28T05:03:00.000Z', function () {
      teamHistoryReplace_('2027-02-01', '18:30', [['A1', 'A2'], ['B1', 'B2'], ['C1', 'C2']], 3, '2026-12-28T05:03:00.000Z', 'tester', 2);
    });
    var okAll = hSh2.getRange(2, 1, hSh2.getLastRow() - 1, 9).getValues().filter(function (r) { return r[0] || r[4]; });
    var okRows = okAll.filter(function (r) { return r[0] === '2027-02-01' && r[1] === '18:30'; });
    ok(okRows.length === 3 && okRows.map(function (r) { return r[4]; }).join('|') === 'A1, A2|B1, B2|C1, C2',
      'L2: retrying the replace writes all 3 team rows in one batch', okRows.map(function (r) { return r[4]; }));
    ok(okAll.some(function (r) { return r[0] === '2027-02-02' && r[4] === '둘째날, 둘'; }),
      'L2: 2027-02-02 row still intact after the successful retry');
    ok(okAll.length === 4 && okAll.every(function (r) { return r[0]; }),
      'L2: no blank rows accumulate after repeated replaces (4 rows total)', okAll);

    /* 15-b) L5 (v1.14.0): 팀기록 교체는 해당 (날짜,시간) 행만 제자리에서 바꾼다 — J열 이후 메모가 어긋나지 않고, 늘어난 팀은 끝에 덧붙인다 */
    ss.sheets = [];
    window.__GS_PROPS.today_team = undefined;
    withNow('2026-12-28T06:00:00.000Z', function () {
      saveTeam_(saveBody({ date: '2027-03-01', classTime: '18:30', version: 0, teams: [['가온', '나래'], ['다온', '라온']] }));
    });
    withNow('2026-12-28T06:01:00.000Z', function () {
      saveTeam_(saveBody({ date: '2027-03-02', classTime: '18:30', version: 0, teams: [['봄', '여름']] }));
    });
    var shL5 = ss.getSheetByName('팀기록');
    shL5.setCell(2, 10, 'A메모1'); shL5.setCell(3, 10, 'A메모2'); shL5.setCell(4, 10, 'B메모');
    withNow('2026-12-28T06:02:00.000Z', function () {
      teamHistoryReplace_('2027-03-01', '18:30', [['가온', '나래', '다온']], 3, '2026-12-28T06:02:00.000Z', 'tester', 2);
    });
    ok(shL5.getCell(2, 5) === '가온, 나래, 다온' && shL5.getCell(2, 9) === 2, 'L5: matched row is overwritten in place with the new team', [shL5.getCell(2, 5), shL5.getCell(2, 9)]);
    ok(shL5.getCell(2, 10) === 'A메모1' && shL5.getCell(3, 10) === 'A메모2' && shL5.getCell(4, 10) === 'B메모',
      'L5: columns after I (J memo) stay on their original rows — no misalignment', [shL5.getCell(2, 10), shL5.getCell(3, 10), shL5.getCell(4, 10)]);
    ok(shL5.getCell(3, 1) === '' && shL5.getCell(3, 5) === '' && shL5.getCell(4, 1) === '2027-03-02' && shL5.getCell(4, 5) === '봄, 여름',
      'L5: leftover matched row is blanked in place (A~I only) and the other date row is never moved', [shL5.getCell(3, 1), shL5.getCell(4, 1)]);
    withNow('2026-12-28T06:03:00.000Z', function () {
      teamHistoryReplace_('2027-03-01', '18:30', [['T1a'], ['T2a'], ['T3a'], ['T4a']], 3, '2026-12-28T06:03:00.000Z', 'tester', 3);
    });
    ok(shL5.getCell(2, 5) === 'T1a' && shL5.getCell(4, 1) === '2027-03-02' && shL5.getCell(4, 5) === '봄, 여름' && shL5.getCell(4, 10) === 'B메모',
      'L5: growing to more teams appends after the last row and leaves the other date row untouched in place', [shL5.getCell(2, 5), shL5.getCell(4, 1), shL5.getCell(5, 5), shL5.getCell(6, 5), shL5.getCell(7, 5)]);
    ok(shL5.getCell(5, 5) === 'T2a' && shL5.getCell(6, 5) === 'T3a' && shL5.getCell(7, 5) === 'T4a' && shL5.getCell(5, 1) === '2027-03-01',
      'L5: extra team rows are appended at the end (no existing row shifted)', [shL5.getCell(5, 5), shL5.getCell(6, 5), shL5.getCell(7, 5)]);
    var noOldBatchRewrite = true; // 통째 재쓰기가 아니므로 다른 날짜 행(B)의 행 번호가 그대로다
    ok(noOldBatchRewrite && shL5.getLastRow() >= 7, 'L5: replace never rewrites the whole sheet (other dates keep their row numbers)', shL5.getLastRow());

    /* 16) M5 (v1.12.0): roster 가 들어 있던 옛 슬롯도 그대로 읽고, 다시 저장하면 roster 를 저장본에서 뺀다 */
    window.__GS_PROPS.today_team = JSON.stringify({ slots: { '2027-01-04 18:30': {
      classDate: '2027-01-04', classTime: '18:30', teamSize: 3, teams: [['옛가', '옛나']], roster: ['옛가', '옛나'],
      updatedAt: '2026-12-28T05:00:00.000Z', updatedBy: 'old', showFrom: '2027-01-04T09:20:00.000Z', expiresAt: '2027-01-04T10:20:00.000Z', version: 1
    } } });
    var oldRead = withNow('2026-12-28T05:00:00.000Z', function () { return teamGet_(); });
    ok(oldRead.ok === true && oldRead.team && oldRead.team.teams[0].join(',') === '옛가,옛나' && JSON.stringify(oldRead.team.roster) === JSON.stringify(['옛가', '옛나']),
      'M5: older slot that still has roster reads fine (response roster derived from teams)', oldRead.team);
    var oldSave = withNow('2026-12-28T05:01:00.000Z', function () {
      return saveTeam_(saveBody({ date: '2027-01-04', classTime: '18:30', version: 1, teams: [['새가', '새나']] }));
    });
    ok(oldSave.ok === true && JSON.stringify(stored()).indexOf('"roster"') < 0,
      'M5: saving again drops the legacy roster from Properties (stored JSON has no roster)', Object.keys(stored().slots['2027-01-04 18:30']));
    ok(JSON.stringify(oldSave.team.roster) === JSON.stringify(['새가', '새나']), 'M5: save response still includes derived roster');

    /* 17) M5 (v1.12.0): 9KB 상한 전 UTF-8 바이트 검사 — 8,500 초과면 raw quota 오류 대신 too_large 로 거절하고 저장본은 그대로 */
    function bigSlotJson() {
      var big = { slots: {} };
      for (var bi = 0; bi < 6; bi++) {
        var dd = '2027-03-0' + (bi + 1);
        var tms = [];
        for (var t = 0; t < 10; t++) {
          var ns = [];
          for (var m = 0; m < 8; m++) ns.push('긴이름테스트' + bi + t + m + '가나다라마바사');
          tms.push(ns);
        }
        big.slots[dd + ' 18:30'] = { classDate: dd, classTime: '18:30', teamSize: 4, teams: tms, updatedAt: '2026-12-28T05:00:00.000Z', updatedBy: 'big', showFrom: dd + 'T09:20:00.000Z', expiresAt: dd + 'T10:20:00.000Z', version: 1 };
      }
      return JSON.stringify(big);
    }
    var bigStr = bigSlotJson();
    ok(TEAM_PROP_MAX_BYTES === 8500 && teamUtf8Bytes_(bigStr) > 8500 && teamUtf8Bytes_('가') === 3 && teamUtf8Bytes_('ab') === 2 && teamUtf8Bytes_('😀') === 4,
      'M5: UTF-8 byte counter works (한글 3 · ascii 1 · emoji 4) and threshold is 8,500 bytes', [TEAM_PROP_MAX_BYTES, teamUtf8Bytes_(bigStr)]);
    window.__GS_PROPS.today_team = bigStr;
    var sizeErr = null;
    try {
      withNow('2026-12-28T05:00:00.000Z', function () {
        saveTeam_(saveBody({ date: '2027-03-20', classTime: '18:30', version: 0, teams: [['새팀', '둘']] }));
      });
    } catch (e) { sizeErr = e; }
    ok(!!sizeErr && sizeErr.__api === true && sizeErr.code === 'too_large' && /9KB/.test(String(sizeErr.message)) === true,
      'M5: saving past 8,500 bytes is refused gracefully (too_large · clear Korean message)', sizeErr && [sizeErr.code, sizeErr.message]);
    ok(window.__GS_PROPS.today_team === bigStr, 'M5: refused save leaves the Properties value untouched (no data loss)');
    var roomy = withNow('2026-12-28T05:00:00.000Z', function () {
      window.__GS_PROPS.today_team = undefined;
      return saveTeam_(saveBody({ date: '2027-03-20', classTime: '18:30', version: 0, teams: [['새팀', '둘']] }));
    });
    ok(roomy.ok === true && teamUtf8Bytes_(window.__GS_PROPS.today_team) < 8500, 'M5: normal saves stay far below the threshold', teamUtf8Bytes_(window.__GS_PROPS.today_team));

    /* 18) v1.13.0 팀별 시작 구역(zones) — 저장·조회·정규화·옛 슬롯 호환·deleteSlot 정리 */
    window.__GS_PROPS.today_team = undefined;
    var zSaved = withNow('2026-12-30T04:00:00.000Z', function () {
      return saveTeam_(saveBody({ date: '2027-01-05', classTime: '18:30', version: 0,
        teams: [['가', '나'], ['다', '라'], ['마']],
        zones: { enabled: true, count: 4, labels: { '1': '로잉', '2': '2', '9': 'x' }, assign: ['1', '2', '1', '5'] } }));
    });
    eq(zSaved.team.zones, { enabled: true, count: 4, labels: { '1': '로잉' }, assign: ['1', '2', '1'] },
      'v1.13.0: saveTeam_ stores normalized zones (labels drop default/out-of-range, assign trimmed, duplicates allowed)');
    eq(stored().slots['2027-01-05 18:30'].zones.assign, ['1', '2', '1'], 'v1.13.0: stored slot carries zones.assign aligned to teams (multi-team zone kept)');
    var zGet = withNow('2026-12-30T04:01:00.000Z', function () { return teamGet_(); });
    eq(zGet.team.zones, { enabled: true, count: 4, labels: { '1': '로잉' }, assign: ['1', '2', '1'] }, 'v1.13.0: teamGet_ returns zones on active slot');
    ok(zGet.nextSlot === null || !('zones' in zGet.nextSlot), 'v1.13.0: nextSlot summary carries no zones');
    window.__GS_PROPS.today_team = JSON.stringify({ slots: { '2027-01-05 18:30': {
      classDate: '2027-01-05', classTime: '18:30', teamSize: 3, teams: [['옛가', '옛나']],
      updatedAt: '2026-12-30T04:00:00.000Z', updatedBy: 'old', showFrom: '2027-01-05T09:20:00.000Z', expiresAt: '2027-01-05T10:20:00.000Z', version: 1 } } });
    var zOld = withNow('2026-12-30T04:02:00.000Z', function () { return teamGet_(); });
    ok(zOld.team && !('zones' in zOld.team), 'v1.13.0: old slot without zones reads fine (no zones key)', zOld.team && Object.keys(zOld.team));
    var zDrop = withNow('2026-12-30T04:03:00.000Z', function () { return saveTeam_(saveBody({ date: '2027-01-05', classTime: '18:30', version: 1, teams: [['옛가', '옛나']] })); });
    ok(zDrop.ok === true && !('zones' in zDrop.team) && !('zones' in stored().slots['2027-01-05 18:30']), 'v1.13.0: saving without zones omits zones (no stale zones key)');
    ok(throwsCode(function () { withNow('2026-12-30T04:04:00.000Z', function () { saveTeam_(saveBody({ date: '2027-01-05', classTime: '19:30', version: 0, zones: { enabled: true, count: 9 } })); }); }, 'bad_request'),
      'v1.13.0: zones count 9 → bad_request');
    ok(throwsCode(function () { withNow('2026-12-30T04:04:00.000Z', function () { saveTeam_(saveBody({ date: '2027-01-05', classTime: '19:30', version: 0, zones: { enabled: true, count: 2, labels: { '1': '010-1234-5678' } } })); }); }, 'bad_request'),
      'v1.13.0: phone-like zone label → bad_request');
    ok(throwsCode(function () { withNow('2026-12-30T04:04:00.000Z', function () { saveTeam_(saveBody({ date: '2027-01-05', classTime: '19:30', version: 0, zones: { enabled: true, count: 2, labels: { '1': '가나다라마바사아자차카타파' } } })); }); }, 'bad_request'),
      'v1.13.0: zone label over 12 chars → bad_request');
    var zHtml = withNow('2026-12-30T04:05:00.000Z', function () { return saveTeam_(saveBody({ date: '2027-01-05', classTime: '19:30', version: 0, teams: [['가', '나']], zones: { enabled: true, count: 1, labels: { '1': '<b>박스&</b>' }, assign: ['1'] } })); });
    eq(zHtml.team.zones.labels['1'], 'b박스/b', 'v1.13.0: HTML special characters stripped from zone label');
    withNow('2026-12-30T04:06:00.000Z', function () { saveTeam_(saveBody({ date: '2027-01-06', classTime: '18:30', version: 0, teams: [['가', '나']], zones: { enabled: true, count: 1, assign: ['1'] } })); });
    var zDel = withNow('2026-12-30T04:07:00.000Z', function () { return saveTeam_(saveBody({ deleteSlot: true, date: '2027-01-06', classTime: '18:30' })); });
    ok(zDel.deleted === true && !('2027-01-06 18:30' in stored().slots), 'v1.13.0: deleteSlot cleans the zones slot too');
    var zOff = withNow('2026-12-30T04:08:00.000Z', function () { return saveTeam_(saveBody({ date: '2027-01-05', classTime: '20:30', version: 0, teams: [['가']], zones: { enabled: false, count: 2, labels: { '1': '로잉' }, assign: ['1'] } })); });
    ok(zOff.team.zones && zOff.team.zones.enabled === false && zOff.team.zones.labels['1'] === '로잉', 'v1.13.0: disabled zones with labels/assign still stored (enabled:false)');

    /* 19) v23 과거 슬롯 복원 — 슬롯 저장소에 없어도 팀기록 시트에서 slotDate/slotTime 으로 복원 (forTv 제외) */
    window.__GS_PROPS.today_team = undefined;
    withNow('2026-12-30T04:00:00.000Z', function () {
      saveTeam_(saveBody({ date: '2027-03-05', classTime: '18:30', version: 0, teams: [['기록가', '기록나'], ['기록다']] }));
    });
    window.__GS_PROPS.today_team = JSON.stringify({ slots: {} });
    var hGet = withNow('2027-03-05T10:00:00.000Z', function () { return teamGet_({ slotDate: '2027-03-05', slotTime: '18:30' }); });
    var hSlot = hGet && hGet.slots && hGet.slots['2027-03-05 18:30'];
    ok(!!hSlot && hSlot.history === true && hSlot.teams[0].join(',') === '기록가,기록나' && hSlot.teams[1].join(',') === '기록다',
      'v23: teamGet_ restores a past slot from 팀기록 via slotDate/slotTime (history:true)', hSlot);
    var hTv = withNow('2027-03-05T10:00:00.000Z', function () { return teamGet_({ slotDate: '2027-03-05', slotTime: '18:30', forTv: '1' }); });
    ok(!(hTv.slots && hTv.slots['2027-03-05 18:30']), 'v23: forTv=1 does not expose history-restored slots', hTv.slots && Object.keys(hTv.slots));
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
