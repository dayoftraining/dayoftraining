/**
 * 회원기록 Apps Script — 데이오브 트레이닝 모란점 운영 시트에 바인딩해서 쓰는 웹 앱
 *
 * 사용 방법은 wod/README.md 참고
 *   1) 운영 시트에서 [확장 프로그램 → Apps Script] 로 이 스크립트를 붙여넣고 저장
 *   2) (선택) [프로젝트 설정 → 스크립트 속성] 에 API_SECRET = 임의의 긴 문자열 등록
 *      → Vercel 환경변수 RECORDS_API_SECRET 과 같은 값으로 넣으면 외부인이 못 씁니다
 *   3) [배포 → 새 배포 → 웹 앱] 실행 계정: 나 / 액세스 권한: 모든 사용자 → 배포 후 웹 앱 URL 복사
 *      → Vercel 환경변수 RECORDS_SCRIPT_URL 에 그 URL 을 넣습니다
 *
 * 이 스크립트는 시트 ID 를 코드에 적지 않는다. getActiveSpreadsheet() 로 바인딩된 시트를 쓰고,
 * 건드리는 탭은 아래 TAB_NAME 하나뿐이다. (다른 탭은 읽지도 쓰지도 않는다)
 *
 * 요청 (apps/api/records.js 가 프록시)
 *   GET  ?mode=ping
 *   GET  ?mode=board&date=YYYY-MM-DD      → 뒷4자리·메모 절대 제외
 *   GET  ?mode=me&name=…&last4=1234
 *   POST { action:"add", date, classType, name, last4, exercise, value, unit, note }
 *   POST { action:"delete", id, name, last4 }   → 삭제여부 = "Y" (soft delete)
 *   두 방식 모두 secret 이 설정되어 있으면 ?secret=… 가 일치해야 응답한다.
 */

var TAB_NAME = '회원기록';
var HEADER = ['기록ID', '날짜', '수업종류', '이름', '뒷4자리', '종목', '기록값', '단위', '메모', '기록시각', '삭제여부'];
var COL = { id: 1, date: 2, classType: 3, name: 4, last4: 5, exercise: 6, value: 7, unit: 8, note: 9, createdAt: 10, deleted: 11 };
var COL_WIDTHS = [110, 100, 110, 100, 80, 130, 80, 60, 200, 160, 80];
var TIME_ZONE = 'Asia/Seoul';
var VERSION = '1.0.0';

/* ───────────────────────── 진입점 ───────────────────────── */

function doGet(e) {
  return handle_(e, 'GET');
}

function doPost(e) {
  return handle_(e, 'POST');
}

/** 시트 메뉴: 회원기록 탭/서식 점검 · 연결 확인 */
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('회원기록')
      .addItem('탭·헤더 설정 점검', 'setupTab')
      .addItem('연결 확인 (ping)', 'showPing')
      .addToUi();
  } catch (err) {
    // UI 가 없는 환경(트리거 등)에서는 무시
  }
}

function showPing() {
  var res = ping_();
  SpreadsheetApp.getUi().alert('회원기록 연결 확인\n\n' + JSON.stringify(res, null, 2));
}

/* ───────────────────────── 요청 처리 ───────────────────────── */

function handle_(e, method) {
  try {
    var params = (e && e.parameter) || {};
    var secret = getSecret_();
    if (secret && !safeEqual_(String(params.secret || ''), secret)) {
      return json_({ ok: false, error: 'unauthorized', message: 'secret 이 일치하지 않습니다.' });
    }

    if (method === 'GET') {
      var mode = String(params.mode || 'board').toLowerCase();
      if (mode === 'ping') return json_(ping_());
      if (mode === 'board') return json_(board_(params.date));
      if (mode === 'me') return json_(me_(params.name, params.last4));
      return json_({ ok: false, error: 'bad_request', message: 'mode 는 ping, board, me 중 하나여야 합니다.' });
    }

    var body = parseBody_(e);
    var action = String(body.action || 'add').toLowerCase();
    if (action === 'add') return json_(add_(body));
    if (action === 'delete') return json_(remove_(body));
    return json_({ ok: false, error: 'bad_request', message: 'action 은 add 또는 delete 여야 합니다.' });
  } catch (err) {
    if (err && err.__api) {
      return json_({ ok: false, error: err.code, message: err.message });
    }
    return json_({ ok: false, error: 'internal_error', message: String((err && err.message) || err) });
  }
}

/* ───────────────────────── 동작 ───────────────────────── */

function ping_() {
  var sh = getSheet_();
  var rows = readRows_(sh).filter(function (r) { return !r.deleted; });
  return {
    ok: true,
    tab: TAB_NAME,
    rows: rows.length,
    secretRequired: !!getSecret_(),
    version: VERSION,
  };
}

/** 오늘의 보드: 그 날짜의 삭제되지 않은 기록. 뒷4자리·메모는 절대 내보내지 않는다. */
function board_(dateRaw) {
  var date = validDateOrThrow_(dateRaw);
  var sh = getSheet_();
  var entries = readRows_(sh)
    .filter(function (r) { return !r.deleted && r.date === date; })
    .map(function (r) {
      return {
        id: r.id,
        date: r.date,
        classType: r.classType,
        name: r.name,
        exercise: r.exercise,
        value: r.value,
        unit: r.unit,
        createdAt: r.createdAt,
      };
    });
  return { ok: true, mode: 'board', date: date, entries: entries };
}

/** 내 기록: 이름 + 뒷4자리가 일치하는 삭제되지 않은 기록 (뒷4자리는 응답에 넣지 않는다) */
function me_(nameRaw, last4Raw) {
  var name = clean_required_(nameRaw, 20, '이름');
  var last4 = normLast4_(last4Raw);
  if (!last4) throw apiErr_('bad_request', '휴대폰 뒷 4자리(숫자 4자리)가 필요합니다.');
  var sh = getSheet_();
  var wantName = normName_(name);
  var records = readRows_(sh)
    .filter(function (r) { return !r.deleted && normName_(r.name) === wantName && r.last4 === last4; })
    .map(function (r) {
      return {
        id: r.id,
        date: r.date,
        classType: r.classType,
        name: r.name,
        exercise: r.exercise,
        value: r.value,
        unit: r.unit,
        note: r.note,
        createdAt: r.createdAt,
      };
    });
  return { ok: true, mode: 'me', name: name, count: records.length, records: records };
}

function add_(body) {
  var date = validDateOrThrow_(body.date || kstToday_());
  var classType = clean_optional_(body.classType, 30);
  var name = clean_required_(body.name, 20, '이름');
  var last4 = normLast4_(body.last4);
  if (!last4) throw apiErr_('bad_request', '휴대폰 뒷 4자리(숫자 4자리)가 필요합니다.');
  var exercise = clean_required_(body.exercise, 40, '종목');
  var value = clean_required_(body.value, 30, '기록값');
  var unit = clean_optional_(body.unit, 10);
  var note = clean_optional_(body.note, 300);

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = getSheet_();
    ensureHeader_(sh);
    var now = new Date();
    var id = newId_(sh, now);
    var createdAt = now.toISOString();
    var nextRow = Math.max(sh.getLastRow(), 1) + 1;
    // 텍스트 서식(@)을 먼저 잡아 앞자리 0("0123")과 "12:30" 이 시간으로 바뀌지 않게 한다
    sh.getRange(nextRow, 1, 1, HEADER.length).setNumberFormat('@');
    sh.getRange(nextRow, 1, 1, HEADER.length).setValues([[id, date, classType, name, last4, exercise, value, unit, note, createdAt, '']]);
    return {
      ok: true,
      record: {
        id: id,
        date: date,
        classType: classType,
        name: name,
        exercise: exercise,
        value: value,
        unit: unit,
        note: note,
        createdAt: createdAt,
      },
    };
  } finally {
    lock.releaseLock();
  }
}

function remove_(body) {
  var id = str_(body.id);
  if (!id) throw apiErr_('bad_request', '기록ID 가 필요합니다.');
  var name = clean_required_(body.name, 20, '이름');
  var last4 = normLast4_(body.last4);
  if (!last4) throw apiErr_('bad_request', '휴대폰 뒷 4자리가 필요합니다.');

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = getSheet_();
    var rows = readRows_(sh);
    var hit = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].id === id) { hit = rows[i]; break; }
    }
    if (!hit) throw apiErr_('not_found', '해당 기록을 찾을 수 없습니다.');
    if (normName_(hit.name) !== normName_(name) || hit.last4 !== last4) {
      throw apiErr_('forbidden', '이름 또는 뒷 4자리가 기록과 일치하지 않습니다.');
    }
    if (hit.deleted) return { ok: true, deleted: true, id: id }; // 이미 삭제됨
    sh.getRange(hit.rowNumber, COL.deleted).setValue('Y');
    return { ok: true, deleted: true, id: id };
  } finally {
    lock.releaseLock();
  }
}

/* ───────────────────────── 시트 설정 ───────────────────────── */

/**
 * [회원기록 → 탭·헤더 설정 점검] 또는 에디터에서 직접 실행.
 * 회원기록 탭이 없으면 만들고, 헤더·고정행·텍스트 서식·열 너비를 맞춘다.
 * 다른 탭은 건드리지 않는다.
 */
function setupTab() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('스프레드시트에 바인딩된 스크립트에서 실행해 주세요.');
  var sh = ss.getSheetByName(TAB_NAME);
  if (!sh) sh = ss.insertSheet(TAB_NAME);

  var head = sh.getRange(1, 1, 1, HEADER.length).getValues()[0];
  if (str_(head[0]) !== HEADER[0]) {
    sh.getRange(1, 1, 1, HEADER.length).setValues([HEADER]);
  }
  sh.getRange(1, 1, 1, HEADER.length).setFontWeight('bold').setHorizontalAlignment('center').setBackground('#EEE9DB');
  sh.setFrozenRows(1);

  var maxRows = Math.max(sh.getMaxRows() - 1, 1);
  sh.getRange(2, 1, maxRows, HEADER.length).setNumberFormat('@');

  for (var i = 0; i < COL_WIDTHS.length; i++) {
    sh.setColumnWidth(i + 1, COL_WIDTHS[i]);
  }
  return { ok: true, tab: TAB_NAME, sheetId: sh.getSheetId() };
}

function ensureHeader_(sh) {
  var first = str_(sh.getRange(1, 1).getValue());
  if (first === HEADER[0]) return;
  sh.getRange(1, 1, 1, HEADER.length).setValues([HEADER]).setFontWeight('bold').setHorizontalAlignment('center').setBackground('#EEE9DB');
  sh.setFrozenRows(1);
}

/* ───────────────────────── 시트 읽기/쓰기 도우미 ───────────────────────── */

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw apiErr_('tab_missing', '이 스크립트가 운영 시트에 바인딩되어 있는지 확인해 주세요.');
  var sh = ss.getSheetByName(TAB_NAME);
  if (!sh) throw apiErr_('tab_missing', "'" + TAB_NAME + "' 탭이 없습니다. [회원기록 → 탭·헤더 설정 점검] 을 실행해 주세요.");
  return sh;
}

function tz_() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    return (ss && ss.getSpreadsheetTimeZone()) || TIME_ZONE;
  } catch (e) {
    return TIME_ZONE;
  }
}

function readRows_(sh) {
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var values = sh.getRange(2, 1, lastRow - 1, HEADER.length).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var id = str_(row[COL.id - 1]);
    var date = dateOnly_(row[COL.date - 1]);
    var name = str_(row[COL.name - 1]);
    if (!id && !date && !name) continue; // 빈 줄 건너뜀
    out.push({
      rowNumber: i + 2,
      id: id,
      date: date,
      classType: str_(row[COL.classType - 1]),
      name: name,
      last4: normLast4_(row[COL.last4 - 1]),
      exercise: str_(row[COL.exercise - 1]),
      value: str_(row[COL.value - 1]),
      unit: str_(row[COL.unit - 1]),
      note: str_(row[COL.note - 1]),
      createdAt: isoString_(row[COL.createdAt - 1]),
      deleted: str_(row[COL.deleted - 1]).toUpperCase() === 'Y',
    });
  }
  return out;
}

function newId_(sh, now) {
  var stamp = Utilities.formatDate(now, tz_(), 'yyyyMMdd');
  var lastRow = sh.getLastRow();
  var existing = {};
  if (lastRow >= 2) {
    var ids = sh.getRange(2, COL.id, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) existing[str_(ids[i][0])] = true;
  }
  for (var attempt = 0; attempt < 20; attempt++) {
    var rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    if (rand.length < 6) rand = (rand + '000000').slice(0, 6);
    var id = 'R' + stamp + '-' + rand;
    if (!existing[id]) return id;
  }
  return 'R' + stamp + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 8).toUpperCase();
}

/* ───────────────────────── 값 정리·검증 ───────────────────────── */

function apiErr_(code, message) {
  var err = new Error(message);
  err.__api = true;
  err.code = code;
  return err;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function getSecret_() {
  try {
    return String(PropertiesService.getScriptProperties().getProperty('API_SECRET') || '').trim();
  } catch (e) {
    return '';
  }
}

function safeEqual_(a, b) {
  a = String(a == null ? '' : a);
  b = String(b == null ? '' : b);
  if (!a.length || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function str_(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString();
  return String(v).trim();
}

function cleanText_(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function clean_required_(v, max, label) {
  var s = cleanText_(v);
  if (!s) throw apiErr_('bad_request', label + ' 을(를) 입력해 주세요.');
  if (Array.from(s).length > max) throw apiErr_('bad_request', label + ' 은(는) ' + max + '자 이하로 입력해 주세요.');
  return s;
}

function clean_optional_(v, max) {
  var s = cleanText_(v);
  if (Array.from(s).length > max) throw apiErr_('bad_request', '입력값이 너무 깁니다. (' + max + '자 이하)');
  return s;
}

function normName_(v) {
  return cleanText_(v).replace(/\s+/g, ' ');
}

/** 숫자 4자리. 시트가 숫자로 바꿔 앞자리 0 이 날아간 경우("0123"→123)를 복원한다. */
function normLast4_(v) {
  var d = str_(v).replace(/[^0-9]/g, '');
  if (d.length > 0 && d.length < 4) d = ('0000' + d).slice(-4);
  return /^\d{4}$/.test(d) ? d : '';
}

function kstToday_() {
  return Utilities.formatDate(new Date(), TIME_ZONE, 'yyyy-MM-dd');
}

function validDateOrThrow_(raw) {
  var s = str_(raw);
  if (!s) s = kstToday_();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw apiErr_('bad_request', '날짜는 YYYY-MM-DD 형식이어야 합니다.');
  var p = s.split('-');
  var y = Number(p[0]);
  var m = Number(p[1]);
  var d = Number(p[2]);
  var dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw apiErr_('bad_request', '존재하지 않는 날짜입니다.');
  }
  return s;
}

function dateOnly_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
  var s = str_(v);
  var m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (m) return m[1];
  // 2026. 12. 22. 처럼 읽히는 경우
  m = /^(\d{4})[.\/-]\s*(\d{1,2})[.\/-]\s*(\d{1,2})/.exec(s);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return s;
}

function isoString_(v) {
  if (v instanceof Date) return v.toISOString();
  return str_(v);
}

function parseBody_(e) {
  var text = '';
  if (e && e.postData && typeof e.postData.contents === 'string') text = e.postData.contents;
  if (!text) return {};
  var obj;
  try {
    obj = JSON.parse(text);
  } catch (err) {
    throw apiErr_('bad_request', '요청 본문이 JSON 이 아닙니다.');
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw apiErr_('bad_request', '요청 본문은 JSON 객체여야 합니다.');
  }
  return obj;
}
