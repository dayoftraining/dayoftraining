/* eslint-disable no-console */
/**
 * Code.gs(v25) 회원기록 · 와드 탭 테스트 — 가짜 스프레드시트로 실제 함수를 실행한다.
 *   · 회원기록 13열 '보드공개' — add_ public:false → 'N' · board_ 에서 제외 · me_ 레코드에 public 불리언
 *   · 구버전 12열 시트 호환(빈칸 = 공개 · ensureHeader_ 가 13열 머리글 추가)
 *   · set_nickname — 그 회원의 살아 있는 행 닉네임만 바꾼다(다른 회원·삭제 행 유지)
 *   · 3-4월 통합 스케줄 빈 서식 행(수업 종류만 있고 제목·본문 없음)은 없는 날로 본다 —
 *     1-2월 조회·wod_raw·wod_all 이 깨지지 않는다 (WOD_TAB_NAMES 에 3-4월 포함)
 *
 * 실행: python3 tests/run-tests.py (records-gs suite — Code.gs 를 먼저 올린다)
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
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function MakeSheet(name) {
    this.name = name;
    this.cells = [];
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
  MakeSheet.prototype.getSheetName = function () { return this.name; };
  MakeSheet.prototype.setColumnWidth = function () { return this; };
  MakeSheet.prototype.setFrozenRows = function () { return this; };
  MakeSheet.prototype.getRange = function (r, c, nr, nc) {
    if (typeof r === 'string') {
      var m = /^([A-Z]+)(\d+)$/.exec(r);
      c = 0; for (var i = 0; i < m[1].length; i++) c = c * 26 + (m[1].charCodeAt(i) - 64);
      r = Number(m[2]);
      nr = nr || 1; nc = nc || 1;
    }
    nr = nr || 1; nc = nc || 1;
    if (r > this.maxRows || r + nr - 1 > this.maxRows) throw new Error('row out of bounds');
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
    getSpreadsheetTimeZone: function () { return 'Asia/Seoul'; }
  };

  window.SpreadsheetApp = { getActiveSpreadsheet: function () { return ss; } };
  window.__GS_PROPS = { API_SECRET: 'test-secret' };
  window.PropertiesService = {
    getScriptProperties: function () {
      return { getProperty: function (k) { return window.__GS_PROPS[k] != null ? String(window.__GS_PROPS[k]) : ''; } };
    }
  };
  window.LockService = {
    getScriptLock: function () { return { waitLock: function () {}, tryLock: function () { return true; }, releaseLock: function () {} }; }
  };
  window.Utilities = {
    formatDate: function (d, tz, fmt) {
      var k = new Date(d.getTime() + 9 * 3600 * 1000);
      if (fmt === 'yyyyMMdd') return '' + k.getUTCFullYear() + pad2(k.getUTCMonth() + 1) + pad2(k.getUTCDate());
      if (fmt === 'yyyy-MM-dd') return k.getUTCFullYear() + '-' + pad2(k.getUTCMonth() + 1) + '-' + pad2(k.getUTCDate());
      return String(d);
    },
    getUuid: function () { return 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'; },
    computeHmacSha256Signature: function () { var a = []; for (var i = 0; i < 32; i++) a.push(i); return a; },
    DigestAlgorithm: { SHA_256: 'sha' },
    Charset: { UTF_8: 'utf8' },
    computeDigest: function () { return []; }
  };
  window.ContentService = {
    MimeType: { JSON: 'json', JAVASCRIPT: 'javascript' },
    createTextOutput: function (s) {
      var o = { content: String(s), mime: '' };
      o.setMimeType = function (m) { this.mime = m; return o; };
      return o;
    }
  };

  try {
    /* ── 0) 버전 · 탭 목록 ── */
    ok(typeof dotApiGet_ === 'function' && typeof dotApiPost_ === 'function', 'Code.gs loaded');
    ok(/^1\.15\./, DOT_API_VERSION, 'DOT_API_VERSION 1.15.x for v25', DOT_API_VERSION);
    ok(WOD_TAB_NAMES.indexOf('3-4월 통합 스케줄') >= 0 && WOD_TAB_NAMES.indexOf('1-2월 통합 스케줄') >= 0, 'WOD_TAB_NAMES includes 1-2월 and 3-4월 tabs', JSON.stringify(WOD_TAB_NAMES));

    /* ── 1) 회원기록: 구버전 12열 시트(보드공개 열 없음) + 기존 행 ── */
    var legacyHeader = ['기록ID', '날짜', '수업종류', '이름', '뒷4자리', '종목', '기록값', '단위', '메모', '기록시각', '삭제여부', '닉네임'];
    var rec = ss.insertSheet('회원기록');
    rec.getRange(1, 1, 1, legacyHeader.length).setValues([legacyHeader]);
    // 기존(구버전) 행: 12열 · 공개 여부 칸 없음
    rec.getRange(2, 1, 1, 12).setValues([['20261230-OLD001', '2026-12-30', '스트렝스', '김기존', '1234', 'Back Squat', '100', 'kg', '', '2026-12-30T01:00:00.000Z', '', '']]);
    ok(rec.getLastColumn() === 12, 'legacy 회원기록 sheet starts with 12 columns');

    var added = add_({ date: '2027-01-02', classType: '하이브리드', name: '김회원', last4: '4821', exercise: 'Back Squat', value: '105', unit: 'kg', note: '', nickname: '데드왕' });
    ok(added.ok === true && added.record.public === true, 'add_ default public:true in record response', added.record);
    eq(HEADER.length, 13, 'HEADER has 13 columns (보드공개 appended)');
    eq(rec.getCell(1, 13), '보드공개', 'ensureHeader_ adds 보드공개 header to legacy sheet');
    ok(rec.getCell(3, 13) === '', 'public record leaves 보드공개 blank (not N)');

    var priv = add_({ date: '2027-01-02', classType: '하이브리드', name: '김회원', last4: '4821', exercise: 'Deadlift', value: '140', unit: 'kg', note: '비공개 메모', nickname: '데드왕', public: false });
    ok(priv.ok === true && priv.record.public === false, 'add_ public:false → record.public false', priv.record);
    ok(rec.getCell(4, 13) === 'N', 'private record stores 보드공개 = N', rec.getCell(4, 13));

    /* ── 2) board_: 공개 기록만 · 구버전 행은 공개 ── */
    var board0102 = board_('2027-01-02');
    var ex0102 = board0102.entries.map(function (e) { return e.exercise; }).sort();
    eq(ex0102, ['Back Squat'], 'board_ on 2027-01-02 includes public record only (Deadlift N hidden)');
    var board1230 = board_('2026-12-30');
    ok(board1230.entries.length === 1 && board1230.entries[0].name === '김기존', 'legacy 12-column row (blank 공개) still shows on board');
    var getBoard = JSON.parse(dotApiGet_({ parameter: { mode: 'board', date: '2027-01-02', secret: 'test-secret' } }).content);
    ok(getBoard.ok === true && getBoard.entries.length === 1 && getBoard.entries[0].exercise === 'Back Squat', 'GET mode=board hides 비공개 record');
    eq(Object.prototype.hasOwnProperty.call(getBoard.entries[0], 'last4'), false, 'board entry never exposes last4');

    /* ── 3) me_: public 불리언 포함 ── */
    var me = me_('김회원', '4821');
    ok(me.ok === true && me.count === 2, 'me_ returns both records of the member', me.count);
    var byEx = {};
    me.records.forEach(function (r) { byEx[r.exercise] = r; });
    ok(byEx['Back Squat'].public === true && byEx['Deadlift'].public === false, 'me_ records carry public true/false', JSON.stringify(me.records.map(function (r) { return [r.exercise, r.public]; })));
    ok(byEx['Deadlift'].note === '비공개 메모', 'me_ still returns the member own note for private record');

    /* ── 4) set_nickname: 그 회원 살아 있는 행만 ── */
    add_({ date: '2027-01-02', classType: '하이브리드', name: '이남', last4: '9999', exercise: 'Clean', value: '80', unit: 'kg', nickname: '남이' });
    var nick = setNickname_({ name: '김회원', last4: '4821', nickname: '스쿼트신' });
    ok(nick.ok === true && nick.updated === 2 && nick.nickname === '스쿼트신', 'setNickname_ updates all live rows of the member', nick);
    rec.getRange(4, COL.deleted).setValue('Y'); // 비공개 행 소프트 삭제
    var rowsAfter = readRows_(rec).filter(function (r) { return r.name === '김회원'; });
    ok(rowsAfter.length === 2 && rowsAfter[0].nickname === '스쿼트신' && rowsAfter[1].deleted === true, 'setNickname_ applied to live rows before delete');
    nick = setNickname_({ name: '김회원', last4: '4821', nickname: '새닉' });
    ok(nick.updated === 1, 'setNickname_ skips soft-deleted rows', nick.updated);
    ok(rec.getCell(5, COL.nickname) === '남이', 'setNickname_ leaves other members untouched');
    nick = setNickname_({ name: '김회원', last4: '4821', nickname: '' });
    ok(nick.ok === true && rec.getCell(3, COL.nickname) === '', 'setNickname_ with empty string clears nickname');
    nick = setNickname_({ name: '김회원', last4: '0000', nickname: '누구' });
    ok(nick.ok === true && nick.updated === 0, 'setNickname_ wrong last4 matches no rows', nick.updated);
    var viaPost = JSON.parse(dotApiPost_({ parameter: { secret: 'test-secret' }, postData: { contents: JSON.stringify({ action: 'set_nickname', name: '김회원', last4: '4821', nickname: '포스트닉' }) } }).content);
    ok(viaPost.ok === true && viaPost.mode === 'nickname' && viaPost.nickname === '포스트닉', 'dotApiPost_ routes action=set_nickname', viaPost);

    /* ── 5) 3-4월 통합 스케줄 빈 서식 행이 기존 조회를 깨지 않는다 ── */
    var tab12 = ss.insertSheet('1-2월 통합 스케줄');
    tab12.getRange(1, 1, 1, 3).setValues([['', '월 (MON) [스트렝스]', '토 (SAT) [하이브리드]']]);
    // 2027-01-02 (토) — col 3
    tab12.getRange(2, 3, 3, 1).setValues([['1/2 (토) | 하이브리드'], ['Team of 3 | 16min ON / 1min OFF × 2R'], ['Remain Time: Max DB Thruster']]);
    // 2027-01-01 (금) — 휴강
    tab12.getRange(2, 2, 3, 1).setValues([['1/1 (금) | 휴강'], ['신정 휴강'], ['신정 휴강']]);

    var tab34 = ss.insertSheet('3-4월 통합 스케줄');
    tab34.getRange(1, 1, 1, 3).setValues([['', '월 (MON) [스트렝스]', '토 (SAT) [하이브리드]']]);
    // 빈 서식: 날짜·수업 종류만 있고 제목·본문 없음 (3/1 월, 3/2 화) + 1-2월 탭과 같은 날짜(1/2 토) 빈 행
    tab34.getRange(2, 2, 3, 1).setValues([['3/1 (월) | 스트렝스'], [''], ['']]);
    tab34.getRange(2, 3, 3, 1).setValues([['3/2 (화) | 컨디셔닝'], [''], ['']]);
    tab34.getRange(5, 3, 3, 1).setValues([['1/2 (토) | 스트렝스'], [''], ['']]);
    tab34.getRange(5, 2, 3, 1).setValues([['1/1 (금) | 하이브리드'], [''], ['']]);

    var w0102 = wod_('2027-01-02');
    ok(w0102.ok === true && w0102.classType === '하이브리드' && w0102.body.indexOf('Remain Time: Max DB Thruster') >= 0 && w0102.tab === '1-2월 통합 스케줄',
      'wod_(2027-01-02) reads 1-2월 full block (3-4월 empty row for same date does not shadow it)', { ok: w0102.ok, tab: w0102.tab, classType: w0102.classType });
    var w0101 = wod_('2027-01-01');
    ok(w0101.ok === true && w0101.classType === '휴강' && w0101.title === '신정 휴강', 'wod_(2027-01-01) keeps holiday block', w0101.classType);
    var w0301 = wod_('2027-03-01');
    ok(w0301.ok === false && w0301.error === 'no_wod', 'wod_(2027-03-01) empty 3-4월 template row → no_wod (not a phantom class)', w0301.ok);
    var all = wodAll_();
    var dates = all.entries.map(function (e) { return e.date; });
    ok(dates.indexOf('2027-01-02') >= 0 && dates.indexOf('2027-01-01') >= 0, 'wodAll_ still returns filled 1-2월 dates', JSON.stringify(dates));
    ok(dates.indexOf('2027-03-01') < 0 && dates.indexOf('2027-03-02') < 0, 'wodAll_ omits empty 3-4월 template dates', JSON.stringify(dates));
    ok(all.tabs.indexOf('3-4월 통합 스케줄') >= 0, 'wodAll_ scans 3-4월 tab too', JSON.stringify(all.tabs));

    // B1: 읽기(wod_/wod_all)는 빈 서식 날짜를 계속 건너뛰지만, 편집(wod_raw/updateWod_)은 빈 서식 날짜를 찾아 게시할 수 있다
    var raw0301 = wodRaw_('2027-03-01');
    ok(raw0301.ok === true && raw0301.type === '스트렝스' && raw0301.title === '' && raw0301.body === '' && raw0301.tab === '3-4월 통합 스케줄',
      'B1: wodRaw_(2027-03-01) empty 3-4월 template → opens empty block for /edit', JSON.stringify(raw0301));
    ok(raw0301.row === 2 && raw0301.col === 2, 'B1: empty template points at the 3-4월 template cell (row 2 col 2)', [raw0301.row, raw0301.col]);
    // 1-2월 탭에도 빈 서식 날짜(1/4)를 둬 두 탭에서 동일하게 동작하는지 본다
    tab12.getRange(6, 2, 3, 1).setValues([['1/4 (월) | 스트렝스'], [''], ['']]);
    var read0104 = wod_('2027-01-04');
    ok(read0104.ok === false && read0104.error === 'no_wod', 'B1: read wod_(2027-01-04) still skips empty 1-2월 template → no_wod', read0104.ok);
    var raw0104 = wodRaw_('2027-01-04');
    ok(raw0104.ok === true && raw0104.type === '스트렝스' && raw0104.title === '' && raw0104.tab === '1-2월 통합 스케줄', 'B1: wodRaw_(2027-01-04) opens empty 1-2월 template', JSON.stringify(raw0104));
    var upd0104 = updateWod_({ date: '2027-01-04', title: '새 날짜 와드', body: '1. 10 Back Squat\n2. 10 Burpee' });
    ok(upd0104.ok === true && upd0104.title === '새 날짜 와드' && upd0104.body.indexOf('10 Back Squat') >= 0 && upd0104.tab === '1-2월 통합 스케줄',
      'B1: updateWod_ publishes into an empty 1-2월 template date', JSON.stringify(upd0104));
    var read0104After = wod_('2027-01-04');
    ok(read0104After.ok === true && read0104After.title === '새 날짜 와드' && read0104After.body.indexOf('10 Back Squat') >= 0 && read0104After.tab === '1-2월 통합 스케줄',
      'B1: after publishing, read wod_(2027-01-04) serves the new block', JSON.stringify(read0104After));
    var upd0301 = updateWod_({ date: '2027-03-01', tab: '3-4월 통합 스케줄', title: '3월 첫 와드', body: 'AMRAP 12min\n10 KB Swing' });
    ok(upd0301.ok === true && upd0301.title === '3월 첫 와드' && upd0301.body.indexOf('10 KB Swing') >= 0 && upd0301.tab === '3-4월 통합 스케줄',
      'B1: updateWod_ publishes into an empty 3-4월 template date', JSON.stringify(upd0301));
    eq(tab34.getCell(3, 2), '3월 첫 와드', 'B1: title written to template r+1 cell (3-4월 tab row 3 col 2)');
    ok(String(tab34.getCell(4, 2)).indexOf('10 KB Swing') >= 0, 'B1: body written to template r+2 cell (3-4월 tab row 4 col 2)', tab34.getCell(4, 2));
    var read0301After = wod_('2027-03-01');
    ok(read0301After.ok === true && read0301After.title === '3월 첫 와드' && read0301After.tab === '3-4월 통합 스케줄',
      'B1: after publishing, read wod_(2027-03-01) serves the new block', JSON.stringify(read0301After));
    var allAfter = wodAll_().entries.map(function (e) { return e.date; });
    ok(allAfter.indexOf('2027-03-01') >= 0 && allAfter.indexOf('2027-01-04') >= 0, 'B1: wodAll_ now includes the newly published template dates', JSON.stringify(allAfter));
    // 내용 있는 행 우선: 1-2월에는 빈 서식, 3-4월에는 채운 블록이 같은 날짜(3/5)에 있을 때 편집은 채운 쪽을 먼저 연다
    tab12.getRange(11, 2, 3, 1).setValues([['3/5 (금) | 스트렝스'], [''], ['']]);
    tab34.getRange(11, 2, 3, 1).setValues([['3/5 (금) | 하이브리드'], ['Filled from 3-4'], ['10 Burpee']]);
    var raw0305 = wodRaw_('2027-03-05');
    ok(raw0305.ok === true && raw0305.tab === '3-4월 통합 스케줄' && raw0305.type === '하이브리드' && raw0305.title === 'Filled from 3-4' && raw0305.body === '10 Burpee',
      'B1: filled block in a later tab wins over an earlier empty template row for the same date', JSON.stringify(raw0305));
    var read0305 = wod_('2027-03-05');
    ok(read0305.ok === true && read0305.tab === '3-4월 통합 스케줄' && read0305.title === 'Filled from 3-4', 'B1: read wod_(2027-03-05) also returns the filled later-tab block', JSON.stringify(read0305));
    var raw0102 = wodRaw_('2027-01-02');
    ok(raw0102.ok === true && raw0102.body.indexOf('Remain Time') >= 0 && raw0102.type === '하이브리드', 'wodRaw_(2027-01-02) still opens the filled block', raw0102 && raw0102.type);
    var rawSingle = null;
    try { rawSingle = wodRaw_('2027-01-01'); } catch (e2) { rawSingle = { err: e2 && e2.code }; }
    ok(rawSingle.ok === true && rawSingle.type === '휴강', 'wodRaw_(2027-01-01) holiday block still editable');
  } catch (e) {
    record('records-gs suite ran', false, e && e.stack || e);
  }

  var passed = results.filter(function (r) { return r.ok; }).length;
  var failed = results.length - passed;
  window.__DOT_RECORDS_GS_TEST_RESULTS = { suite: 'records-gs', total: results.length, passed: passed, failed: failed, results: results };
  if (typeof console !== 'undefined') {
    results.forEach(function (r) { if (!r.ok) console.error('[FAIL] ' + r.name + (r.detail ? ' — ' + r.detail : '')); });
    console.log('[records-gs] ' + passed + '/' + results.length + ' passed' + (failed ? ' · ' + failed + ' FAILED' : ''));
  }
})();
