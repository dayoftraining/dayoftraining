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
  MakeSheet.prototype.insertCalls = 0;
  MakeSheet.prototype.insertRowsAfter = function (afterRow, howMany) {
    this.insertCalls += 1;
    var n = Math.max(0, Number(howMany) || 0);
    this.maxRows += n;
    var blanks = [];
    for (var i = 0; i < n; i++) blanks.push([]);
    var at = Math.min(Math.max(Number(afterRow) || 0, 0), this.cells.length);
    this.cells.splice.apply(this.cells, [at, 0].concat(blanks));
    return this;
  };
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
    if (r > this.maxRows || r + nr - 1 > this.maxRows) throw new Error('row out of bounds: ' + r + '+' + nr + ' > ' + this.maxRows);
    if (c > this.maxCols || c + nc - 1 > this.maxCols) throw new Error('column out of bounds');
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

  window.__OPEN_BY_ID_CALLS = 0;
  window.SpreadsheetApp = {
    getActiveSpreadsheet: function () { return ss; },
    openById: function (id) {
      window.__OPEN_BY_ID_CALLS += 1;
      if (!id || id === 'YOUR_SHEET_ID') throw new Error('placeholder sheet id (repo copy must not contain a real sheet ID)');
      return ss;
    }
  };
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
    eq(careSh.getRange(1, 1, 1, CARE_HEADER.length).getValues()[0], CARE_HEADER, '케어 tab header row has the 20 spec columns (v18: callAt removed)');
    ok(careSh.getCell(2, CARE_HEADER.indexOf('memo') + 1) === "'- 점프 주의" && careSh.getCell(2, 8) === "'=HYPERLINK(\"http://x\")", 'formula-like memo/refId escaped with leading apostrophe in sheet', [careSh.getCell(2, CARE_HEADER.indexOf('memo') + 1), careSh.getCell(2, 8)]);
    ok(careSh.getCell(2, 5) === '01000000001' && careSh.formats['2,5'] === '@', 'phone stored as text in @-formatted cell (leading zero kept)', [careSh.getCell(2, 5), careSh.formats['2,5']]);
    ok(careSh.formats['2,1'] === '@' && careSh.formats['2,' + CARE_HEADER.length] === '@', 'new row is @ formatted before writing');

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
      postData: { contents: JSON.stringify({ action: 'save_care_typo', name: '김리드', phone: '010-0000-0001', agree: 'Y', src: 'naver' }) }
    }).content);
    ok(leadOther.v === 2 && leadOther.ok === false && leadOther.error === 'unknown_action',
      'H1: lead.gs doPost rejects non-whitelisted action with {ok:false, error:"unknown_action"}', leadOther);
    ok(window.__OPEN_BY_ID_CALLS === 0, 'H1: unknown action never reaches the lead sheet / alert mail', window.__OPEN_BY_ID_CALLS);
    // action 이 아예 없는 랜딩 리드 폼은 기존 리드 경로 그대로 (거절하지 않음)
    window.__OPEN_BY_ID_CALLS = 0;
    var leadNoAction = JSON.parse(doPost({
      parameter: {},
      postData: { contents: JSON.stringify({ name: '김리드', phone: '010-0000-0001', agree: 'Y', src: 'naver' }) }
    }).content);
    ok(window.__OPEN_BY_ID_CALLS > 0 && leadNoAction.error !== 'unknown_action',
      'H1: action-less landing lead form still goes to the lead intake path', [window.__OPEN_BY_ID_CALLS, leadNoAction]);
    ok(CONFIG.SPREADSHEET_ID === 'YOUR_SHEET_ID', 'Low: repo lead.gs has no plaintext sheet ID (placeholder only)', CONFIG.SPREADSHEET_ID);
    var wrongSecretGet = JSON.parse(dotApiGet_({ parameter: { mode: 'care', secret: 'wrong' } }).content);
    ok(wrongSecretGet.ok === false && wrongSecretGet.error === 'unauthorized', 'GET mode=care with wrong secret → unauthorized', wrongSecretGet);

    /* 9) M4: 편집 시트의 이름·번호·날짜·시간 패치 */
    function findCareRowNo(targetId) {
      var shx = ss.getSheetByName('케어');
      for (var rr = 2; rr <= shx.getLastRow(); rr++) if (shx.getCell(rr, 1) === targetId) return rr;
      return -1;
    }
    var m4c = saveCare_({ name: '박수정', phone: '010-0000-0021', visitDate: '2026-12-30', visitTime: '10:00' });
    ok(m4c.ok === true && m4c.created === true, 'M4: fresh row created for edit-field patch test');
    var m4 = saveCare_({ id: m4c.row.id, version: 1, name: '박수정2', phone: '010-0000-0022', visitDate: '2027-01-02', visitTime: '9:05' });
    ok(m4.ok === true && m4.row.name === '박수정2' && m4.row.phone === '01000000022' && m4.row.visitDate === '2027-01-02' && m4.row.visitTime === '09:05' && m4.row.version === 2,
      'M4: saveCare_ patch updates name/phone/visitDate/visitTime', m4.row);
    var m4RowNo = findCareRowNo(m4c.row.id);
    ok(m4RowNo > 1 && ss.getSheetByName('케어').getCell(m4RowNo, 5) === '01000000022' && ss.getSheetByName('케어').formats[m4RowNo + ',5'] === '@',
      'M4: patched phone stored as text in @-formatted phone cell (leading 0 kept)', [m4RowNo, ss.getSheetByName('케어').getCell(m4RowNo, 5), ss.getSheetByName('케어').formats[m4RowNo + ',5']]);
    ok(throwsCode(function () { saveCare_({ id: m4c.row.id, version: 2, name: '' }); }, 'bad_request'), 'M4: empty name patch → bad_request');
    ok(throwsCode(function () { saveCare_({ id: m4c.row.id, version: 2, phone: '123' }); }, 'bad_request'), 'M4: bad phone patch → bad_request');
    ok(throwsCode(function () { saveCare_({ id: m4c.row.id, version: 2, visitDate: '2026-02-30' }); }, 'bad_request'), 'M4: bad visitDate patch → bad_request');
    ok(throwsCode(function () { saveCare_({ id: m4c.row.id, version: 2, visitTime: '99:99' }); }, 'bad_request'), 'M4: bad visitTime patch → bad_request');
    ok(throwsCode(function () { saveCare_({ id: m4c.row.id, version: 1, name: 'stale' }); }, 'conflict'), 'M4: edit fields still protected by version conflict');

    /* 10) M5: clientKey(=refId) 멱등키 — 같은 키로 다시 보내면 중복 생성 없이 기존 행 반환 */
    var keyA = 'care_dupkey-12345678';
    var krow = saveCare_({ name: '멱등', phone: '010-0000-0031', visitDate: '2026-12-30', visitTime: '11:00', refId: keyA });
    ok(krow.ok === true && krow.created === true && krow.row.refId === keyA, 'M5: create stores clientKey in refId column', krow.row && krow.row.refId);
    var countAfterFirst = careList_().count;
    var rowsBeforeRetry = ss.getSheetByName('케어').getLastRow();
    var krow2 = saveCare_({ name: '멱등', phone: '010-0000-0031', visitDate: '2026-12-30', visitTime: '11:00', refId: keyA });
    ok(krow2.ok === true && krow2.created === false && krow2.deduped === true && krow2.row.id === krow.row.id,
      'M5: retry with same key returns the existing row (created:false, deduped:true)', krow2);
    ok(careList_().count === countAfterFirst && ss.getSheetByName('케어').getLastRow() === rowsBeforeRetry,
      'M5: duplicate retry does not add a row', [careList_().count, countAfterFirst]);
    // 삭제된 행의 키는 새 생성을 막지 않는다
    deleteCare_({ id: krow.row.id, version: 1 });
    var krow3 = saveCare_({ name: '멱등', phone: '010-0000-0031', visitDate: '2026-12-30', visitTime: '11:00', refId: keyA });
    ok(krow3.ok === true && krow3.created === true && krow3.row.id !== krow.row.id, 'M5: soft-deleted row key does not block a new create', krow3.row && krow3.row.id);

    /* 11) Low: maxRows 소진 대비 — insertRowsAfter + phone @ 서식 */
    var capSh = ss.getSheetByName('케어');
    var fullRows = capSh.getLastRow();
    capSh.maxRows = fullRows; // 1,000행을 꽉 썼다고 가정
    var capBefore = capSh.insertCalls;
    var boundsThrew = false;
    try { capSh.getRange(fullRows + 1, 1); } catch (eB) { boundsThrew = true; }
    ok(boundsThrew, 'sanity: fake sheet throws when reading beyond maxRows');
    var grew = saveCare_({ name: '용량', phone: '010-0000-0041', visitDate: '2026-12-30', visitTime: '12:00' });
    ok(grew.ok === true && grew.created === true && grew.row.phone === '01000000041', 'Low: create still succeeds when sheet maxRows is full', grew.row);
    ok(capSh.insertCalls === capBefore + 1 && capSh.getMaxRows() > fullRows,
      'Low: insertRowsAfter called to grow past maxRows', [capSh.insertCalls - capBefore, capSh.getMaxRows(), fullRows]);
    var grewRowNo = findCareRowNo(grew.row.id);
    ok(grewRowNo === fullRows + 1 && capSh.getCell(grewRowNo, 5) === '01000000041' && capSh.formats[grewRowNo + ',5'] === '@' && capSh.formats[grewRowNo + ',1'] === '@',
      'Low: new row after growth is phone/@ formatted and stored as text', [grewRowNo, capSh.getCell(grewRowNo, 5), capSh.formats[grewRowNo + ',5']]);

    /* 12) v18: '등록 거절' 통일 · callAt 제거 · 헤더 이름 기준 읽기/쓰기 호환 */
    eq(CARE_HEADER.length, 20, 'v18: CARE_HEADER has 20 columns (callAt removed)');
    ok(CARE_HEADER.indexOf('callAt') < 0 && CARE_HEADER.indexOf('outcome') >= 0 && CARE_HEADER.indexOf('version') === 19,
      'v18: CARE_HEADER has no callAt (outcome/version present)', CARE_HEADER);
    ok(CARE_OUTCOMES.indexOf('등록 거절') >= 0 && CARE_OUTCOMES.indexOf('미등록') < 0,
      'v18: CARE_OUTCOMES uses 등록 거절 (not 미등록)', CARE_OUTCOMES);
    var dc = saveCare_({ name: '거절자', phone: '010-0000-0051', visitDate: '2026-12-30', visitTime: '13:00', outcome: '등록 거절' });
    ok(dc.ok === true && dc.row.outcome === '등록 거절', 'v18: create accepts outcome 등록 거절', dc.row && dc.row.outcome);
    var dcRow = findCareRowNo(dc.row.id);
    ok(ss.getSheetByName('케어').getCell(dcRow, CARE_HEADER.indexOf('outcome') + 1) === '등록 거절',
      'v18: 등록 거절 stored verbatim in sheet outcome cell', ss.getSheetByName('케어').getCell(dcRow, CARE_HEADER.indexOf('outcome') + 1));
    // 레거시 입력 '미등록' → '등록 거절'로 정규화해 저장
    var legacyIn = saveCare_({ name: '옛표기', phone: '010-0000-0052', visitDate: '2026-12-30', visitTime: '13:10', outcome: '미등록' });
    ok(legacyIn.ok === true && legacyIn.row.outcome === '등록 거절', 'v18: legacy outcome 미등록 input normalized to 등록 거절 on create', legacyIn.row && legacyIn.row.outcome);
    var legacyPatch = saveCare_({ id: dc.row.id, version: 1, outcome: '미등록' });
    ok(legacyPatch.ok === true && legacyPatch.row.outcome === '등록 거절' && legacyPatch.row.version === 2,
      'v18: legacy outcome 미등록 patch normalized to 등록 거절', legacyPatch.row && legacyPatch.row.outcome);
    // callAt 은 저장하지 않고 조용히 무시
    var withCall = saveCare_({ name: '구클라', phone: '010-0000-0053', visitDate: '2026-12-30', visitTime: '13:20', callAt: '2026-12-30T01:00:00.000Z' });
    ok(withCall.ok === true && !('callAt' in withCall.row), 'v18: create ignores callAt (no callAt in returned row)', withCall.row);
    ok(throwsCode(function () { saveCare_({ id: dc.row.id, version: 2, callAt: '2026-12-30T01:00:00.000Z' }); }, 'bad_request'),
      'v18: callAt-only patch has nothing to save → bad_request (api/care.js handles it as a noop before upstream)');
    var withCallPatch = saveCare_({ id: dc.row.id, version: 2, memo: 'callAt 섞인 패치', callAt: '2026-12-30T01:00:00.000Z' });
    ok(withCallPatch.ok === true && withCallPatch.row.memo === 'callAt 섞인 패치' && !('callAt' in withCallPatch.row),
      'v18: patch ignores callAt but applies remaining fields', withCallPatch.row);

    /* 13) 레거시 21열 시트(callAt 열 있음) — 헤더 이름으로 읽고, callAt 셀은 건드리지 않는다 */
    function makeFreshCareSheet(header, rowsData) {
      ss.sheets = ss.sheets.filter(function (s) { return s.name !== '케어'; });
      var sh = ss.insertSheet('케어');
      sh.maxRows = 1000;
      sh.getRange(1, 1, 1, header.length).setValues([header]);
      for (var i = 0; i < rowsData.length; i++) {
        sh.getRange(i + 2, 1, 1, rowsData[i].length).setValues([rowsData[i]]);
      }
      return sh;
    }
    var LEGACY21 = ['id', 'visitDate', 'visitTime', 'name', 'phone', 'kind', 'source', 'refId', 'leadKey', 'status', 'outcome', 'sms1At', 'callAt', 'sms2At', 'followUpAt', 'memo', 'createdAt', 'updatedAt', 'updatedBy', 'deletedAt', 'version'];
    var legacyRow21 = ['C20261230-OLD001', '2026-12-30', '10:00', '옛시트', '01000000061', '체험', '네이버', '', '', '방문', '미등록', '', '2026-12-30T02:00:00.000Z', '', '', '옛 메모', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'care', '', 3];
    var sh21 = makeFreshCareSheet(LEGACY21, [legacyRow21]);
    var list21 = careList_();
    ok(list21.count === 1 && list21.rows[0].outcome === '등록 거절' && list21.rows[0].name === '옛시트' && list21.rows[0].memo === '옛 메모',
      'v18 legacy 21-col header: outcome 미등록 read as 등록 거절, fields read by header name', list21.rows[0]);
    ok(!('callAt' in list21.rows[0]), 'v18: careList_ no longer exposes callAt');
    var patched21 = saveCare_({ id: 'C20261230-OLD001', version: 3, memo: '새 메모' });
    ok(patched21.ok === true && patched21.row.memo === '새 메모' && patched21.row.outcome === '등록 거절' && patched21.row.version === 4,
      'v18 legacy 21-col header: patch writes by header name and keeps every field aligned', patched21.row);
    eq([sh21.getCell(2, 11), sh21.getCell(2, 13), sh21.getCell(2, 16), sh21.getCell(2, 21)], ['등록 거절', '2026-12-30T02:00:00.000Z', '새 메모', 4],
      'v18 legacy 21-col header: outcome/memo/version written to right columns and legacy callAt cell preserved');

    /* 14) callAt 열 삭제 후 20열 시트(라이브 마이그레이션 후) — 같은 행이 한 칸도 밀리지 않고 일치 */
    function dropColumn(header, rowsData, colName) {
      var ci = header.indexOf(colName);
      var nh = header.filter(function (_, i) { return i !== ci; });
      var nr = rowsData.map(function (r) { return r.filter(function (_, i) { return i !== ci; }); });
      return { header: nh, rows: nr };
    }
    var d20 = dropColumn(LEGACY21, [legacyRow21], 'callAt');
    var sh20 = makeFreshCareSheet(d20.header, d20.rows);
    var list20 = careList_();
    ok(list20.count === 1 && list20.rows[0].id === 'C20261230-OLD001' && list20.rows[0].phone === '01000000061'
      && list20.rows[0].visitDate === '2026-12-30' && list20.rows[0].visitTime === '10:00' && list20.rows[0].status === '방문'
      && list20.rows[0].outcome === '등록 거절' && list20.rows[0].followUpAt === '' && list20.rows[0].memo === '옛 메모' && list20.rows[0].version === 3,
      'v18 20-col header after callAt column removal: row fields match exactly (no column shift)', list20.rows[0]);
    var patched20 = saveCare_({ id: 'C20261230-OLD001', version: 3, outcome: '등록 거절', status: '방문', memo: '메모2' });
    ok(patched20.ok === true && patched20.row.memo === '메모2' && patched20.row.phone === '01000000061' && patched20.row.version === 4,
      'v18 20-col header: patch updates by header name', patched20.row);
    ok(sh20.getCell(2, 15) === '메모2' && sh20.getCell(2, 20) === 4 && sh20.getCell(2, 5) === '01000000061',
      'v18 20-col header: memo/version/phone in the expected cells after write', [sh20.getCell(2, 15), sh20.getCell(2, 20), sh20.getCell(2, 5)]);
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
