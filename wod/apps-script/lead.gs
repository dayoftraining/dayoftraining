/**
 * 데이오브 트레이닝 모란점 – 랜딩페이지 리드 저장 / 남은 자리  (2026-12-09 배포본 · 저장소 사본)
 *
 * ⚠️⚠️ 이 파일은 저장소에 남긴 사본이다. 운영 프로젝트의 lead.gs · "리드" 배포(v14)는 그대로 유지한다.
 *   운영 lead.gs 에는 통째로 붙여넣지 말고 아래 두 가지 diff 만 반영한다.
 *     1) doPost 화이트리스트에 save_care · delete_care · save_team 3개 추가 (action 이 있는데 화이트리스트에 없으면
 *        리드로 접수하지 않고 { ok:false, error:'unknown_action' } 으로 거절 — 리드 탭·알림 메일로 새는 일 방지)
 *     2) CONFIG.SPREADSHEET_ID 는 저장소에 쓰지 않는다 — 운영에는 실제 시트 ID 를 그대로 둔다 (아래 YOUR_SHEET_ID 는 플레이스홀더)
 *   /care(v1.7.0) 반영을 위한 배포 순서는 wod/README.md 의 「/care 케어 보드 — 배포 순서」 참고.
 * ─────────────────────────────────────────────────────────────
 * dayoftraining-fix/Code.gs 를 바탕으로, 프로젝트에 원래 있던
 *   - LockService 중복 방지
 *   - 접수 알림 메일(MailApp.sendEmail)
 * 를 doPost 안에 그대로 합친 버전입니다. (원본 알림 코드 보존)
 *
 * 배포: 배포 관리 → 수정 → 새 버전 → 배포 (기존 URL 유지)
 * 최초 1회: <배포URL>?action=setup   /   상태: <배포URL>?action=health
 */

var CONFIG = {
  // 저장소 사본 전용 플레이스홀더 — 운영 시트 ID 를 공개 저장소에 적지 않는다.
  // 운영 lead.gs 의 실제 ID 를 이 값으로 덮어쓰지 말 것 (diff 반영 시 이 줄은 건드리지 않는다).
  SPREADSHEET_ID: 'YOUR_SHEET_ID',
  LEAD_SHEET: '리드',
  REG_SHEET: '등록현황',
  SPOTS_CELL: 'B1',          // 이 셀 숫자를 '남은 자리'로 사용
  DEFAULT_SPOTS: 2,          // 셀이 비었거나 숫자가 아닐 때 보여줄 값
  PIXEL_ID: '2167051047512925',
  CAPI_TOKEN: ''             // (선택) 서버 이벤트용 시스템 사용자 토큰. 비워두면 전송하지 않음.
};

var VERSION = 2; // 랜딩이 '접수 확인' 기능을 신뢰해도 되는 버전 표시

/* ── 접수 (랜딩 → 이 스크립트) ───────────────────────────── */
function doPost(e) {
  try {
    var _b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var _action = (_b && _b.action != null) ? String(_b.action).trim() : '';
    if (_action) {
      // 통합 API(wod.gs)로 넘기는 화이트리스트 — save_care · delete_care · save_team 3개만 추가됨
      if (_action === 'add' || _action === 'delete' || _action === 'update_wod' || _action === 'update_special' || _action === 'save_rule' || _action === 'delete_rule' || _action === 'save_care' || _action === 'delete_care' || _action === 'save_team') return dotApiPost_(e);
      // H1: action 이 있는데 화이트리스트에 없으면 리드 접수(리드 탭·알림 메일)로 보내지 않고 원천 거절한다.
      return json_({ v: VERSION, ok: false, error: 'unknown_action' });
    }
  } catch (_e) {}
  var lock = LockService.getScriptLock();   // 기존 코드: 동시 접수 중복 방지
  try {
    lock.waitLock(10000);

    var d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var name = String(d.name || '').trim().slice(0, 20);
    var phone = String(d.phone || '').replace(/[^0-9]/g, '');

    if (name.length < 2 || !/^01[0-9][0-9]{7,8}$/.test(phone)) {
      return json_({ v: VERSION, ok: false, error: 'invalid' });
    }

    var sheet = getLeadSheet_();
    var now = new Date();
    var shown = fmtPhone_(phone);
    sheet.appendRow([
      now,
      name,
      shown,
      d.agree === 'Y' ? 'Y' : '',
      String(d.src || ''),
      String(d.ref || '').slice(0, 300),
      '신규',
      ''
    ]);

    // 접수 알림 메일 (실패해도 접수는 유지) — 기존 코드 그대로
    try {
      var to = Session.getEffectiveUser().getEmail();
      var when = Utilities.formatDate(now, 'Asia/Seoul', 'M/d HH:mm');
      MailApp.sendEmail({
        to: to,
        subject: '[무료체험 리드] ' + name + ' · ' + shown,
        body: '새 리드가 접수됐어요.\n\n이름: ' + name + '\n연락처: ' + shown + '\n접수: ' + when +
              '\n\n시트: ' + SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID).getUrl()
      });
    } catch (mailErr) {}

    // 랜딩이 '정말 저장됐는지' 확인할 수 있도록 접수 토큰을 6시간 보관합니다.
    if (d.eventId) {
      CacheService.getScriptCache().put('lead_' + d.eventId, '1', 21600);
    }

    // (선택) 서버 이벤트: 브라우저 픽셀과 event_id가 같아 중복 집계되지 않습니다.
    if (CONFIG.CAPI_TOKEN && d.eventId) {
      sendCapi_(d, name, phone);
    }

    return json_({ v: VERSION, ok: true });
  } catch (err) {
    try {
      var d2 = JSON.parse((e && e.postData && e.postData.contents) || '{}');
      if (d2.eventId) { CacheService.getScriptCache().put('lead_' + d2.eventId, '0', 600); }
    } catch (e2) {}
    return json_({ v: VERSION, ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (e3) {}
  }
}

/* ── 조회 (랜딩이 <script> 태그로 호출, CORS 없이 동작) ───── */
function doGet(e) {
  var p = (e && e.parameter) || {}; if (p.mode) return dotApiGet_(e);
  var res = { v: VERSION, ok: false };
  try {
    if (p.action === 'lead') {
      var t = String(p.token || '');
      var saved = t ? CacheService.getScriptCache().get('lead_' + t) : null;
      if (saved === '1') {
        res = { v: VERSION, ok: true };                 // 접수 완료
      } else if (saved === '0') {
        res = { v: VERSION, ok: false };                // 접수 실패가 확정됨
      } else {
        res = { v: VERSION, ok: false, pending: true }; // 아직 기록 중이거나 유실
      }
    } else if (p.action === 'spots') {
      res = spots_();
    } else if (p.action === 'health') {
      res = health_();
    } else if (p.action === 'setup') {
      res = setup_();
    } else {
      res = { v: VERSION, ok: false, error: 'unknown action' };
    }
  } catch (err) {
    res = { v: VERSION, ok: false, error: String(err) };
  }
  res.v = VERSION;

  var cb = String(p.cb || '');
  var safe = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(cb);
  var body = safe ? cb + '(' + JSON.stringify(res) + ');' : JSON.stringify(res);
  return ContentService.createTextOutput(body)
    .setMimeType(safe ? ContentService.MimeType.JAVASCRIPT : ContentService.MimeType.JSON);
}

/* ── 남은 자리 ───────────────────────────────────────────── */
function spots_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('spots_v3');
  if (hit) { return JSON.parse(hit); }

  var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  var left = readSpotsCell_(ss);

  var res = {
    v: VERSION,
    ok: true,
    left: left,
    total: Math.max(left, CONFIG.DEFAULT_SPOTS),
    asOf: Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone() || 'Asia/Seoul', 'yyyy-MM-dd HH:mm')
  };
  cache.put('spots_v3', JSON.stringify(res), 30); // 30초 캐시
  return res;
}

function readSpotsCell_(ss) {
  try {
    var sh = ss.getSheetByName(CONFIG.REG_SHEET);
    if (!sh) { return CONFIG.DEFAULT_SPOTS; }
    var v = sh.getRange(CONFIG.SPOTS_CELL).getValue();
    if (v === '' || v === null || v === undefined) { return CONFIG.DEFAULT_SPOTS; }
    var s = String(v).trim();
    var n = (typeof v === 'number') ? v : (/^-?[0-9]+(\.[0-9]+)?$/.test(s) ? Number(s) : NaN);
    if (!isFinite(n) || n < 0) { return CONFIG.DEFAULT_SPOTS; }
    return Math.floor(n);
  } catch (err) {
    return CONFIG.DEFAULT_SPOTS;
  }
}

/* ── 상태 점검 (브라우저로 열어보면 접수 현황이 보입니다) ───── */
function health_() {
  var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  var lead = ss.getSheetByName(CONFIG.LEAD_SHEET);
  var reg = ss.getSheetByName(CONFIG.REG_SHEET);
  var leadRows = lead ? Math.max(0, lead.getLastRow() - 1) : -1;
  var last = '';
  if (lead && lead.getLastRow() > 1) {
    var lv = lead.getRange(lead.getLastRow(), 1).getValue();
    last = (lv instanceof Date)
      ? Utilities.formatDate(lv, ss.getSpreadsheetTimeZone() || 'Asia/Seoul', 'yyyy-MM-dd HH:mm')
      : String(lv);
  }
  return {
    v: VERSION,
    ok: true,
    leadSheet: !!lead,
    leads: leadRows,
    lastLeadAt: last,
    regSheet: !!reg,
    spots: spots_()
  };
}

/* ── '등록현황' 탭 만들기 (한 번만 실행) ───────────────────── */
function setup_() {
  var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  var sh = ss.getSheetByName(CONFIG.REG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.REG_SHEET);
  }

  var prev = sh.getRange(CONFIG.SPOTS_CELL).getValue();
  var keep = null;
  if (prev !== '' && prev !== null && prev !== undefined) {
    var s = String(prev).trim();
    var n = (typeof prev === 'number') ? prev : (/^-?[0-9]+(\.[0-9]+)?$/.test(s) ? Number(s) : NaN);
    if (isFinite(n) && n >= 0) { keep = Math.floor(n); }
  }

  sh.getRange('A1:E1').clearContent();
  sh.getRange('A1').setValue('선착순 남은 자리 (숫자만 수정)').setFontWeight('bold');
  sh.getRange(CONFIG.SPOTS_CELL).setValue(keep === null ? CONFIG.DEFAULT_SPOTS : keep);

  return {
    v: VERSION,
    ok: true,
    regSheet: CONFIG.REG_SHEET,
    cell: CONFIG.REG_SHEET + '!' + CONFIG.SPOTS_CELL,
    value: sh.getRange(CONFIG.SPOTS_CELL).getValue(),
    note: '등록현황 탭 B1 셀 숫자만 바꾸면 랜딩의 남은 자리가 30초 안에 바뀝니다.'
  };
}

/* ── (선택) Meta 서버 이벤트 ──────────────────────────────── */
function sendCapi_(d, name, phone) {
  try {
    var user = {
      ph: [sha256_('82' + phone.replace(/^0/, ''))],
      fn: [sha256_(name.toLowerCase().replace(/\s+/g, ''))]
    };
    if (d.fbp) { user.fbp = String(d.fbp); }
    if (d.fbc) { user.fbc = String(d.fbc); }

    var payload = {
      data: [{
        event_name: 'Lead',
        event_time: Math.floor(Date.now() / 1000),
        event_id: String(d.eventId),
        action_source: 'website',
        event_source_url: d.page || 'https://dayoftraining.vercel.app/',
        user_data: user,
        custom_data: { content_name: '무료체험 신청' }
      }],
      access_token: CONFIG.CAPI_TOKEN
    };
    UrlFetchApp.fetch('https://graph.facebook.com/v21.0/' + CONFIG.PIXEL_ID + '/events', {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
  } catch (err) {
    console.error('CAPI 전송 실패: ' + err);
  }
}

/* ── 도우미 ──────────────────────────────────────────────── */
function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function getLeadSheet_() {
  var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  var sh = ss.getSheetByName(CONFIG.LEAD_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.LEAD_SHEET);
    sh.appendRow(['접수시각', '이름', '연락처', '개인정보동의', '유입(source/medium/campaign)', '이전페이지', '상태', '메모']);
    sh.setFrozenRows(1);
    sh.getRange('C:C').setNumberFormat('@');
  }
  return sh;
}

function fmtPhone_(p) {
  if (p.length === 11) { return p.slice(0, 3) + '-' + p.slice(3, 7) + '-' + p.slice(7); }
  if (p.length === 10) { return p.slice(0, 3) + '-' + p.slice(3, 6) + '-' + p.slice(6); }
  return p;
}

function toDate_(v) {
  if (v instanceof Date) { return v; }
  var s = String(v || '').trim();
  if (!s) { return null; }
  s = s.replace(/\./g, '-').replace(/\s+/g, ' ');
  var d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function sha256_(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = (bytes[i] < 0 ? bytes[i] + 256 : bytes[i]).toString(16);
    hex += b.length === 1 ? '0' + b : b;
  }
  return hex;
}
