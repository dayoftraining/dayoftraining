/* eslint-disable no-console */
/**
 * wod.gs(Code.gs) + lead.gs 케어 함수 테스트 — 가짜 스프레드시트로 saveCare_/deleteCare_/careList_ 를 실제 실행.
 *   · API_SECRET fail-closed (mode=care · save_care · delete_care)
 *   · 수식 인젝션 ' 이스케이프 + 읽을 때 되돌리기
 *   · phone 텍스트 서식(@) + 앞자리 0 보존
 *   · enum 검증 · version 낙관적 동시 편집(conflict) · LockService.tryLock 실패(busy)
 *   · soft delete + 되돌리기(restore) · 부분 패치
 *   · lead.gs doPost 화이트리스트(save_care · delete_care 만 추가)
 *
 * 실행: python3 tests/run-tests.py  (care-gs suite — Code.gs + lead.gs 를 이 파일보다 먼저 올린다)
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
  function MakeSheet(name) {
    this.name = name;
    this.cells = []; // cells[r-1][c-1]
    this.formats = {};
    this.maxRows = 1000;
    this.maxCols = 26;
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
        if (row[c] !== '' && row[c] !== undefined && row[c] !== null) { if (r + 1 > last) last = r + 1; break; }
      }
    }
    return last;
  };
  MakeSheet.prototype.getLastColumn = function () {
    var last = 0;
    for (var r = 0; r < this.cells.length; r++) {
      var row = this.cells[r] || [];
      for (var c = 0; c < row.length; c++) {
        if (row[c] !== '' && row[c] !== undefined && row[c] !== null) { if (c + 1 > last) last = c + 1; }
      }
    }
    return last;
  };
  MakeSheet.prototype.getMaxRows = function () { return this.maxRows; };
  MakeSheet.prototype.getMaxColumns = function () { return this.maxCols; };
  MakeSheet.prototype.getSheetId = function () { return 1; };
  MakeSheet.prototype.getSheetName = function () { return this.name; };
  MakeSheet.prototype.getRange = function (r, c, nr, nc) {
    if (typeof r === 'string') { // A1 notation (not used by care path, minimal)
      var m = /^([A-Z]+)(\d+)$/.exec(r);
      c = 0; for (var i = 0; i < m[1].length; i++) c = c * 26 + (m[1].charCodeAt(i) - 64);
      r = Number(m[2]);
      nr = nr || 1; nc = nc || 1;
    }
    nr = nr || 1; nc = nc || 1;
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
        for (var i = 0; i < nr; i++) {
          for (var j = 0; j < nc; j++) {
            var v = vals[i] && vals[i][j] !== undefined ? vals[i][j] : '';
            sh.setCell(r + i, c + j, v);
          }
        }
        return range;
      },
      setValue: function (v) { sh.setCell(r, c, v); return range; },
      setNumberFormat: function (f) {
        for (var i = 0; i < nr; i++) for (var j = 0; j < nc; j++) sh.formats[(r + i) + ',' + (c + j)] = f;
        return range;
      },
      getNumberFormat: function () { return sh.formats[r + ',' + c] || 'General'; },
      setFontWeight: function () { return range; },
      setHorizontalAlignment: function () { return range; },
      setBackground: function () { return range; }
    };
    return range;
  };

  var ss = {
    sheets: [],
    getSheetByName: function (name) {
      for (var i = 0; i < this.sheets.length; i++) if (this.sheets[i].name === name) return this.sheets[i];
      return null;
    },
    insertSheet: function (name) {
      var sh = new MakeSheet(name);
      this.sheets.push(sh);
      return sh;
    },
    getSpreadsheetTimeZone: function () { return 'Asia/Seoul'; },
    getUrl: function () { return 'https://example.test/sheet'; }
  };

  window.SpreadsheetApp = { getActiveSpreadsheet: function () { return ss; } };
  window.PropertiesService = {
    getScriptProperties: function () {
      return { getProperty: function (k) { return window.__GS_PROPS && window.__GS_PROPS[k] != null ? String(window.__GS_PROPS[k]) : ''; } };
    }
  };
  window.__GS_PROPS = { API_SECRET: 'test-secret' };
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

  /* ── 테스트 ── */
  try {
    ok(typeof saveCare_ === 'function' && typeof deleteCare_ === 'function' && typeof careList_ === 'function' && typeof requireCareSecret_ === 'function',
      'Code.gs defines care functions (saveCare_/deleteCare_/careList_/requireCareSecret_)');
    ok(typeof doPost === 'function' && typeof doGet === 'function' && typeof VERSION !== 'undefined',
      'lead.gs loaded alongside Code.gs (doPost/doGet/VERSION present)');

    /* 1) fail-closed: API_SECRET 이 비면 care 요청 거절 */
    window.__GS_PROPS.API_SECRET = '';
    ok(throwsCode(function () { requireCareSecret_({ secret: '' }); }, 'unauthorized'), 'requireCareSecret_: empty API_SECRET → unauthorized (fail closed)');
    ok(throwsCode(function () { requireCareSecret_({ secret: 'anything' }); }, 'unauthorized'), 'requireCareSecret_: empty API_SECRET rejects even a non-empty secret');
    var noSecretGet = JSON.parse(dotApiGet_({ parameter: { mode: 'care' } }).content);
    ok(noSecretGet.ok === false && noSecretGet.error === 'unauthorized', 'GET mode=care with empty API_SECRET → unauthorized', noSecretGet);
    var noSecretPost = JSON.parse(dotApiPost_({ parameter: {}, postData: { contents: JSON.stringify({ action: 'save_care', name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29' }) } }).content);
    ok(noSecretPost.ok === false && noSecretPost.error === 'unauthorized', 'POST save_care with empty API_SECRET → unauthorized', noSecretPost);
    var noSecretDel = JSON.parse(dotApiPost_({ parameter: {}, postData: { contents: JSON.stringify({ action: 'delete_care', id: 'C20261229-AAAAAA', version: 1 }) } }).content);
    ok(noSecretDel.ok === false && noSecretDel.error === 'unauthorized', 'POST delete_care with empty API_SECRET → unauthorized', noSecretDel);

    window.__GS_PROPS.API_SECRET = 'test-secret';
    ok(throwsCode(function () { requireCareSecret_({ secret: 'wrong' }); }, 'unauthorized'), 'requireCareSecret_: wrong secret → unauthorized');
    requireCareSecret_({ secret: 'test-secret' });
    ok(true, 'requireCareSecret_: matching secret passes');

    /* 2) 새 기록 저장 — 탭 자동 생성·헤더·phone 텍스트 서식·수식 이스케이프 */
    var created = saveCare_({
      name: '김민수', phone: '010-0000-0001', visitDate: '2026-12-29', visitTime: '9:30',
      kind: '체험', source: '네이버', memo: '- 점프 주의', refId: '=HYPERLINK("http://x")', updatedBy: 'coach'
    });
    ok(created.ok === true && created.created === true, 'saveCare_ create → ok created:true', created);
    ok(/^C\d{8}-[A-Z0-9]{6,8}$/.test(created.row.id), 'new id format C<yyyyMMdd>-<rand>', created.row.id);
    eq([created.row.visitTime, created.row.phone, created.row.status, created.row.outcome, created.row.version, created.row.kind, created.row.source],
      ['09:30', '01000000001', '예정', '미정', 1, '체험', '네이버'], 'create: normalized time/phone + defaults + version 1');
    ok(created.row.memo === '- 점프 주의' && created.row.refId === '=HYPERLINK("http://x")', 'create: returned row shows original memo/refId (unescaped)');
    var careSh = ss.getSheetByName('케어');
    ok(!!careSh, 'ensureCareSheet_ created the 케어 tab');
    eq(careSh.getRange(1, 1, 1, 21).getValues()[0], CARE_HEADER, '케어 tab header row has the 21 spec columns');
    ok(careSh.getCell(2, 16) === "'- 점프 주의" && careSh.getCell(2, 8) === "'=HYPERLINK(\"http://x\")", 'formula-like memo/refId escaped with leading apostrophe in sheet', [careSh.getCell(2, 16), careSh.getCell(2, 8)]);
    ok(careSh.getCell(2, 5) === '01000000001' && careSh.formats['2,5'] === '@', 'phone stored as text in @-formatted cell (leading zero kept)', [careSh.getCell(2, 5), careSh.formats['2,5']]);
    ok(careSh.formats['2,1'] === '@' && careSh.formats['2,21'] === '@', 'new row is @ formatted before writing');

    /* 3) 목록 — 이스케이프 되돌림·soft delete 제외 */
    var list1 = JSON.parse(dotApiGet_({ parameter: { mode: 'care', secret: 'test-secret' } }).content);
    ok(list1.ok === true && list1.mode === 'care' && list1.count === 1 && list1.rows.length === 1, 'GET mode=care returns 1 row', list1.count);
    ok(list1.rows[0].memo === '- 점프 주의' && list1.rows[0].phone === '01000000001' && list1.rows[0].version === 1, 'careList_ unescapes memo and keeps phone digits');
    ok(!('rowNumber' in list1.rows[0]), 'careList_ does not expose internal rowNumber');

    /* 4) enum·형식 검증 */
    ok(throwsCode(function () { saveCare_({ name: 'x', phone: '010-0000-0001', visitDate: '2026-12-29', kind: '아무값' }); }, 'bad_request'), 'create: invalid kind → bad_request');
    ok(throwsCode(function () { saveCare_({ name: 'x', phone: '010-0000-0001', visitDate: '2026-12-29', source: '아무값' }); }, 'bad_request'), 'create: invalid source → bad_request');
    ok(throwsCode(function () { saveCare_({ name: 'x', phone: '010-0000-0001', visitDate: '2026-12-29', status: '아무값' }); }, 'bad_request'), 'create: invalid status → bad_request');
    ok(throwsCode(function () { saveCare_({ name: 'x', phone: '010-0000-0001', visitDate: '2026-12-29', outcome: '아무값' }); }, 'bad_request'), 'create: invalid outcome → bad_request');
    ok(throwsCode(function () { saveCare_({ name: 'x', phone: '123', visitDate: '2026-12-29' }); }, 'bad_request'), 'create: invalid phone → bad_request');
    ok(throwsCode(function () { saveCare_({ name: 'x', phone: '010-0000-0001', visitDate: '2026-12-29', visitTime: '25:99' }); }, 'bad_request'), 'create: invalid time → bad_request');
    ok(throwsCode(function () { saveCare_({ name: 'x', phone: '010-0000-0001', visitDate: '2026-02-30' }); }, 'bad_request'), 'create: nonexistent date → bad_request');

    /* 5) 부분 패치 + version 낙관적 동시 편집(conflict) */
    var id = created.row.id;
    ok(throwsCode(function () { saveCare_({ id: id, version: 99, outcome: '등록' }); }, 'conflict'), 'patch: stale version → conflict');
    ok(throwsCode(function () { saveCare_({ id: id, outcome: '등록' }); }, 'bad_request'), 'patch: missing version → bad_request');
    ok(throwsCode(function () { saveCare_({ id: id, version: 1, outcome: '아무값' }); }, 'bad_request'), 'patch: invalid outcome → bad_request');
    ok(throwsCode(function () { saveCare_({ id: id, version: 1 }); }, 'bad_request'), 'patch: no fields → bad_request');
    ok(throwsCode(function () { saveCare_({ id: 'C20261229-NOPE00', version: 1, outcome: '등록' }); }, 'not_found'), 'patch: unknown id → not_found');

    var patched = saveCare_({ id: id, version: 1, status: '방문', outcome: '등록', updatedBy: 'owner' });
    ok(patched.ok === true && patched.created === false && patched.row.version === 2 && patched.row.status === '방문' && patched.row.outcome === '등록',
      'patch: version 1 → 2, status/outcome updated', patched.row);
    ok(patched.row.memo === '- 점프 주의' && patched.row.name === '김민수' && patched.row.createdAt === created.row.createdAt,
      'patch: untouched fields (memo/name/createdAt) preserved');
    ok(patched.row.updatedBy === 'owner' && patched.row.updatedAt !== created.row.updatedAt, 'patch: updatedBy/updatedAt refreshed');
    ok(throwsCode(function () { saveCare_({ id: id, version: 1, memo: 'stale' }); }, 'conflict'), 'patch: old version 1 now conflicts');

    // 부분 패치 하나 더 (outcome만)
    var patched2 = saveCare_({ id: id, version: 2, memo: '어깨 부담' });
    ok(patched2.row.version === 3 && patched2.row.outcome === '등록' && patched2.row.memo === '어깨 부담', 'patch: memo-only patch keeps outcome and bumps version');

    /* 6) LockService.tryLock 실패 → busy */
    window.__GS_LOCK.tryLockResult = false;
    ok(throwsCode(function () { saveCare_({ id: id, version: 3, memo: 'x' }); }, 'busy'), 'saveCare_: tryLock failure → busy');
    ok(throwsCode(function () { deleteCare_({ id: id, version: 3 }); }, 'busy'), 'deleteCare_: tryLock failure → busy');
    window.__GS_LOCK.tryLockResult = true;

    /* 7) soft delete + 되돌리기(restore) */
    ok(throwsCode(function () { deleteCare_({ id: id, version: 1 }); }, 'conflict'), 'delete: stale version → conflict');
    var del = deleteCare_({ id: id, version: 3, updatedBy: 'owner' });
    ok(del.ok === true && del.deleted === id && del.row.deletedAt !== '' && del.row.version === 4, 'deleteCare_: soft delete sets deletedAt + version 4', del.row);
    ok(ss.getSheetByName('케어').getCell(2, 1) === id && ss.getSheetByName('케어').getLastRow() === 2, 'soft delete keeps the row in the sheet (no physical delete)');
    var listAfterDel = careList_();
    ok(listAfterDel.count === 0 && listAfterDel.rows.length === 0, 'careList_ excludes soft-deleted rows');
    ok(throwsCode(function () { deleteCare_({ id: id, version: 4 }); }, 'not_found'), 'delete: already deleted → not_found');
    ok(throwsCode(function () { saveCare_({ id: id, version: 4, memo: 'deleted edit' }); }, 'not_found'), 'patch on deleted row without restore → not_found');
    ok(throwsCode(function () { saveCare_({ id: id, version: 4, deletedAt: '2026-12-29T00:00:00Z' }); }, 'bad_request'), 'patch: non-empty deletedAt rejected');

    var restored = saveCare_({ id: id, version: 4, deletedAt: '' });
    ok(restored.ok === true && restored.row.deletedAt === '' && restored.row.version === 5 && restored.row.memo === '어깨 부담',
      'undo: save_care deletedAt:"" restores soft-deleted row + version 5', restored.row);
    ok(careList_().count === 1, 'careList_ includes restored row again');

    /* 8) doPost 화이트리스트 경유 (lead.gs → dotApiPost_ → saveCare_) */
    var routed = JSON.parse(dotApiPost_({
      parameter: { secret: 'test-secret' },
      postData: { contents: JSON.stringify({ action: 'save_care', name: '이서연', phone: '010-0000-0002', visitDate: '2026-12-30', visitTime: '18:30', kind: '체험', source: '랜딩' }) }
    }).content);
    ok(routed.ok === true && routed.created === true && routed.row.name === '이서연', 'POST action=save_care through dotApiPost_ works', routed);
    var routedDel = JSON.parse(dotApiPost_({
      parameter: { secret: 'test-secret' },
      postData: { contents: JSON.stringify({ action: 'delete_care', id: routed.row.id, version: routed.row.version }) }
    }).content);
    ok(routedDel.ok === true && routedDel.row.deletedAt !== '', 'POST action=delete_care through dotApiPost_ works', routedDel);

    // lead.gs doPost 화이트리스트: save_care 는 dotApiPost_ 로 넘어가고, 모르는 action 은 기존 리드 경로(JSONP 아님 · v:2)로 간다
    var leadPost = doPost({
      parameter: { secret: 'test-secret' },
      postData: { contents: JSON.stringify({ action: 'save_care', name: '지인추가', phone: '010-0000-0003', visitDate: '2026-12-30', visitTime: '10:00' }) }
    });
    var leadPostJson = JSON.parse(leadPost.content);
    ok(leadPostJson.ok === true && leadPostJson.mode === 'care' && leadPostJson.created === true, 'lead.gs doPost routes save_care → dotApiPost_ (whitelist)', leadPostJson);
    var leadDelete = JSON.parse(doPost({
      parameter: { secret: 'test-secret' },
      postData: { contents: JSON.stringify({ action: 'delete_care', id: leadPostJson.row.id, version: 1 }) }
    }).content);
    ok(leadDelete.ok === true && leadDelete.row.deletedAt !== '', 'lead.gs doPost routes delete_care → dotApiPost_ (whitelist)', leadDelete);
    var leadOther = JSON.parse(doPost({
      parameter: {},
      postData: { contents: JSON.stringify({ action: 'save_care_typo', name: 'x', phone: '' }) }
    }).content);
    ok(leadOther.v === 2 && leadOther.error === 'invalid', 'lead.gs doPost leaves non-whitelisted action on the lead path (unchanged)', leadOther);
    var wrongSecretGet = JSON.parse(dotApiGet_({ parameter: { mode: 'care', secret: 'wrong' } }).content);
    ok(wrongSecretGet.ok === false && wrongSecretGet.error === 'unauthorized', 'GET mode=care with wrong secret → unauthorized', wrongSecretGet);
  } catch (e) {
    record('care-gs suite ran', false, (e && e.stack) || e);
  }

  var failed = results.filter(function (r) { return !r.ok; }).length;
  window.__DOT_CARE_GS_TEST_RESULTS = {
    suite: 'care-gs',
    total: results.length,
    passed: results.length - failed,
    failed: failed,
    results: results
  };
})();
