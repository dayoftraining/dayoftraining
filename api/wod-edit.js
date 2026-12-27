'use strict';

/**
 * /api/wod-edit — 코치 전용 와드 편집 API (PIN 보호 · Vercel 서버리스 함수 · CJS · 외부 패키지 없음)
 *
 * 코치 전용 페이지(/edit)가 운영 시트의 와드 스케줄을 읽고 고칠 때 쓰는 프록시다.
 *   GET  /api/wod-edit?date=YYYY-MM-DD            → Apps Script mode=wod_raw (그 날짜 셀 원문) + special
 *   GET  /api/wod-edit?date=YYYY-MM-DD&kind=special → Apps Script mode=special_raw (그 날짜 스페셜 클래스 1건)
 *   GET  /api/wod-edit?kind=rules                 → Apps Script mode=rules (시트 '표기 규칙' 탭 전체)
 *   POST /api/wod-edit  { date, tab?, type?, title, body } → Apps Script action=update_wod
 *   POST /api/wod-edit  { kind:'special', date, title, body } → Apps Script action=update_special
 *        (title·body 둘 다 비우면 그 날짜 스페셜 클래스 행 삭제)
 *   POST /api/wod-edit  { kind:'rule', action:'save_rule', id?, from?, to?, enabled?, note? } → action=save_rule
 *   POST /api/wod-edit  { kind:'rule', action:'delete_rule', id } → action=delete_rule
 *        (builtin:<id> 행은 내장 규칙 ON/OFF · custom:<id> 행은 코치 추가 규칙)
 *
 * 인증: 요청 헤더 x-coach-pin 이 Vercel 환경변수 COACH_EDIT_PIN 과 같아야 한다.
 *   양쪽을 SHA-256 으로 해시한 뒤 crypto.timingSafeEqual 로 비교한다(길이가 달라도 안전).
 *   PIN 이 없거나 틀리면 401. COACH_EDIT_PIN / RECORDS_SCRIPT_URL 이 없으면 503.
 *
 * 환경변수 (값은 코드·GitHub에 넣지 않는다)
 *   COACH_EDIT_PIN       (필수) 코치 편집 페이지 PIN — Vercel sensitive
 *   RECORDS_SCRIPT_URL   (필수) 통합 Apps Script 웹 앱 URL (…/exec) — /api/records·/api/wod 와 같은 배포
 *   RECORDS_API_SECRET   (선택) Apps Script 스크립트 속성 API_SECRET 과 같은 값
 *
 * 모든 응답은 Cache-Control: no-store. PIN·시크릿은 응답이나 로그에 남기지 않는다.
 */

const crypto = require('crypto');

const ALLOWED_WOD_TABS = ['12월 임시 스케줄', '1-2월 통합 스케줄', '3-4월 통합 스케줄'];
const TITLE_MAX = 240;
const BODY_MAX = 5000;
const TYPE_MAX = 30;
const SPECIAL_TITLE_MAX = 240;
const SPECIAL_BODY_MAX = 5000;
const RULE_ID_RE = /^(?:builtin|custom):[A-Za-z0-9_-]{1,64}$/;
const RULE_FROM_MAX = 80;
const RULE_TO_MAX = 80;
const RULE_NOTE_MAX = 120;
const RULE_TAB_DEFAULT = '표기 규칙';
const MAX_BODY_BYTES = 32 * 1024;
const UPSTREAM_TIMEOUT_MS = 12000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

// PIN 추측 제한: IP당 10분에 20회 틀리면 잠시 429
const FAIL_LIMIT_MAX = 20;
const FAIL_WINDOW_MS = 10 * 60 * 1000;

class ApiError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra || {};
  }
}

/* ───────────────────────── 공통 유틸 ───────────────────────── */

function kstToday(now) {
  return new Date((now ? now.getTime() : Date.now()) + KST_OFFSET_MS).toISOString().slice(0, 10);
}

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function charLen(s) {
  return Array.from(String(s)).length;
}

/** 한 줄 정리용 (탭·줄바꿈을 공백으로) */
function cleanText(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** 셀 원문 문자열 — 줄바꿈은 그대로 두고 제어문자만 지운다 (앞뒤 공백도 그대로) */
function cellString(v) {
  return String(v == null ? '' : v)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.end(JSON.stringify(body));
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(url, Object.assign({}, options || {}, { signal: ctrl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

/* ───────────────────────── PIN 확인 ───────────────────────── */

function sha256(s) {
  return crypto.createHash('sha256').update(String(s == null ? '' : s), 'utf8').digest();
}

/** 양쪽을 SHA-256(32바이트)으로 해시해 timingSafeEqual 로 비교 — 길이 차이로 예외가 나지 않는다. */
function pinMatches(provided, expected) {
  const a = sha256(provided);
  const b = sha256(expected);
  return crypto.timingSafeEqual(a, b);
}

function headerPin(req) {
  const h = (req && req.headers) || {};
  let v = h['x-coach-pin'];
  if (v == null) v = h['X-Coach-Pin'];
  if (Array.isArray(v)) v = v[0];
  return v == null ? '' : String(v);
}

const failBuckets = new Map();

function clientIp(req) {
  const h = (req && req.headers) || {};
  const xff = h['x-forwarded-for'] || h['X-Forwarded-For'];
  if (xff) return String(Array.isArray(xff) ? xff[0] : xff).split(',')[0].trim() || 'unknown';
  const sock = req && req.socket;
  return (sock && (sock.remoteAddress || sock.address)) || 'unknown';
}

function isLockedOut(ip, now) {
  const t = typeof now === 'number' ? now : Date.now();
  const b = failBuckets.get(ip);
  if (!b) return false;
  if (t - b.start >= FAIL_WINDOW_MS) {
    failBuckets.delete(ip);
    return false;
  }
  return b.count >= FAIL_LIMIT_MAX;
}

function noteFail(ip, now) {
  const t = typeof now === 'number' ? now : Date.now();
  if (failBuckets.size > 5000) failBuckets.clear();
  const b = failBuckets.get(ip);
  if (!b || t - b.start >= FAIL_WINDOW_MS) {
    failBuckets.set(ip, { start: t, count: 1 });
    return;
  }
  b.count += 1;
}

function clearFails(ip) {
  failBuckets.delete(ip);
}

/* ───────────────────────── 설정 ───────────────────────── */

function scriptUrlFromEnv(env) {
  const raw = String(env.RECORDS_SCRIPT_URL || '').trim();
  if (!raw) return '';
  let u;
  try {
    u = new URL(raw);
  } catch (e) {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  return raw;
}

function ensureConfigured(env) {
  const url = scriptUrlFromEnv(env);
  if (url === '') {
    throw new ApiError(503, 'missing_env', 'Vercel 환경변수 RECORDS_SCRIPT_URL 이 설정되지 않았습니다.', {
      missing_env: 'RECORDS_SCRIPT_URL',
    });
  }
  if (url === null) {
    throw new ApiError(503, 'bad_env', 'RECORDS_SCRIPT_URL 은 https:// 로 시작하는 Apps Script 웹 앱 URL 이어야 합니다.', {
      missing_env: 'RECORDS_SCRIPT_URL',
    });
  }
  return url;
}

/* ───────────────────────── Apps Script 호출 ───────────────────────── */

async function callUpstream(env, opts) {
  const base = ensureConfigured(env);
  const secret = String(env.RECORDS_API_SECRET || '').trim();
  const method = opts.method === 'POST' ? 'POST' : 'GET';

  const url = new URL(base);
  if (opts.params) {
    Object.keys(opts.params).forEach((k) => {
      const v = opts.params[k];
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    });
  }
  if (secret) url.searchParams.set('secret', secret);
  url.searchParams.set('_t', String(Date.now())); // Apps Script 응답 캐시 방지

  const init = {
    method,
    redirect: 'follow',
    headers: { Accept: 'application/json' },
  };
  if (method === 'POST') {
    // Apps Script 는 text/plain 본문을 e.postData.contents 로 그대로 받는다
    init.headers['Content-Type'] = 'text/plain;charset=utf-8';
    init.body = JSON.stringify(opts.body || {});
  }

  let res;
  try {
    res = await fetchWithTimeout(url.toString(), init, UPSTREAM_TIMEOUT_MS);
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
    throw new ApiError(502, aborted ? 'upstream_timeout' : 'upstream_unreachable', '스케줄 저장소(Apps Script)에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }

  let text = '';
  try {
    text = await res.text();
  } catch (e) {
    text = '';
  }

  if (!res.ok) {
    throw new ApiError(502, 'upstream_http', '스케줄 저장소 응답 오류 ' + res.status + ' 입니다.');
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new ApiError(
      502,
      'upstream_not_json',
      'Apps Script 응답이 JSON 이 아닙니다. 웹 앱 배포 액세스 권한이 "모든 사용자"인지 확인해 주세요.'
    );
  }

  if (!isPlainObject(json)) {
    throw new ApiError(502, 'upstream_bad_json', 'Apps Script 응답 형식이 올바르지 않습니다.');
  }

  if (json.ok === false) {
    const code = String(json.error || 'upstream_error');
    const msg = cleanText(json.message || '').slice(0, 200);
    if (code === 'no_wod') {
      throw new ApiError(404, 'no_wod', msg || (opts.params && opts.params.date ? opts.params.date + ' 에 해당하는 스케줄이 없습니다.' : '해당 날짜의 스케줄이 없습니다.'), {
        date: opts.params && opts.params.date ? opts.params.date : (opts.body && opts.body.date) || '',
      });
    }
    if (code === 'bad_request') throw new ApiError(400, 'bad_request', msg || '요청 값이 올바르지 않습니다.');
    if (code === 'unauthorized') {
      throw new ApiError(502, 'upstream_unauthorized', 'Vercel RECORDS_API_SECRET 과 Apps Script 스크립트 속성 API_SECRET 이 일치하지 않습니다.');
    }
    throw new ApiError(502, 'upstream_error', msg || '스케줄 저장소가 오류를 반환했습니다.');
  }

  return json;
}

/* ───────────────────────── 응답 정리·검증 ───────────────────────── */

function intOrNull(v) {
  return typeof v === 'number' && isFinite(v) && Math.floor(v) === v ? v : null;
}

/** Apps Script mode=wod_raw / action=update_wod 응답에서 정해진 필드만 추린다. */
function pickWodResult(json, fallbackDate) {
  const src = isPlainObject(json) ? json : {};
  return {
    ok: true,
    date: cleanText(src.date) || fallbackDate || '',
    tab: cleanText(src.tab),
    row: intOrNull(src.row),
    col: intOrNull(src.col),
    type: cleanText(src.type),
    title: cellString(src.title),
    body: cellString(src.body),
    updatedAt: cleanText(src.updatedAt),
  };
}

/** Apps Script 응답의 special({ tab, row, title, body }) → 응답용 모양(없으면 null). */
function pickSpecial(raw) {
  if (!isPlainObject(raw)) return null;
  const title = cellString(raw.title).trim();
  const body = cellString(raw.body);
  if (!title && !body.trim()) return null;
  return {
    tab: cleanText(raw.tab) || '스페셜 클래스',
    row: intOrNull(raw.row),
    title: title,
    body: body,
  };
}

/** Apps Script mode=special_raw / action=update_special 응답에서 정해진 필드만 추린다. */
function pickSpecialResult(json, fallbackDate) {
  const src = isPlainObject(json) ? json : {};
  const title = cellString(src.title).trim();
  const body = cellString(src.body);
  const cleared = src.cleared === true || src.exists === false;
  return {
    ok: true,
    kind: 'special',
    date: cleanText(src.date) || fallbackDate || '',
    tab: cleanText(src.tab) || '스페셜 클래스',
    exists: src.exists != null ? !!src.exists : !cleared,
    row: intOrNull(src.row),
    title: cleared ? '' : title,
    body: cleared ? '' : body,
    cleared: cleared,
    updatedAt: cleanText(src.updatedAt),
  };
}

function failField(field, message) {
  return { ok: false, field, message };
}

/* ───────────────────────── 표기 규칙 검증·정리 ───────────────────────── */

function boolValue(v, fallback) {
  if (v === true || v === false) return v;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'on' || s === 'y' || s === 'yes') return true;
    if (s === 'false' || s === '0' || s === 'off' || s === 'n' || s === 'no') return false;
  }
  return fallback;
}

function pickRule(raw) {
  if (!isPlainObject(raw)) return null;
  const id = cleanText(raw.id);
  if (!RULE_ID_RE.test(id)) return null;
  return {
    id,
    from: cleanText(raw.from).slice(0, RULE_FROM_MAX),
    to: cleanText(raw.to).slice(0, RULE_TO_MAX),
    enabled: boolValue(raw.enabled, true),
    note: cleanText(raw.note).slice(0, RULE_NOTE_MAX),
    updatedAt: cleanText(raw.updatedAt),
  };
}

/** Apps Script mode=rules / save_rule / delete_rule 응답 → { ok, kind:'rules', tab, rules } */
function pickRulesResult(json) {
  const src = isPlainObject(json) ? json : {};
  const list = Array.isArray(src.rules) ? src.rules : [];
  const rules = list.map(pickRule).filter(Boolean);
  return {
    ok: true,
    kind: 'rules',
    tab: cleanText(src.tab) || RULE_TAB_DEFAULT,
    exists: src.exists !== false,
    count: rules.length,
    rules,
    ...(isPlainObject(src.saved) ? { saved: pickRule(src.saved) } : {}),
    ...(src.deleted ? { deleted: cleanText(src.deleted) } : {}),
    ...(typeof src.removed === 'number' ? { removed: src.removed } : {}),
  };
}

/** 표기 규칙 저장 입력 — builtin:<id> 는 enabled 만, custom(또는 새 규칙)은 from·to 필수 */
function validateSaveRule(input) {
  let id = '';
  if (input.id != null && input.id !== '') {
    if (typeof input.id !== 'string') return failField('id', '규칙 id 가 올바르지 않습니다.');
    id = input.id.trim();
    if (!RULE_ID_RE.test(id)) return failField('id', '규칙 id 형식이 올바르지 않습니다.');
  }
  const isBuiltin = id.indexOf('builtin:') === 0;
  let enabled = true;
  if (input.enabled != null) {
    const b = boolValue(input.enabled, null);
    if (b === null) return failField('enabled', 'enabled 는 true/false 여야 합니다.');
    enabled = b;
  }
  let note = '';
  if (input.note != null) {
    if (typeof input.note !== 'string') return failField('note', '메모는 문자열이어야 합니다.');
    note = cleanText(input.note);
    if (charLen(note) > RULE_NOTE_MAX) return failField('note', '메모는 ' + RULE_NOTE_MAX + '자 이하로 입력해 주세요.');
  }
  let from = '';
  let to = '';
  if (!isBuiltin) {
    if (typeof input.from !== 'string' || !cleanText(input.from)) return failField('from', '바꿀 표기(from)를 입력해 주세요.');
    if (typeof input.to !== 'string' || !cleanText(input.to)) return failField('to', '바뀔 표기(to)를 입력해 주세요.');
    from = cleanText(input.from);
    to = cleanText(input.to);
    if (from === to) return failField('to', '바꿀 표기와 바뀔 표기가 같습니다.');
    if (charLen(from) > RULE_FROM_MAX) return failField('from', '바꿀 표기는 ' + RULE_FROM_MAX + '자 이하로 입력해 주세요.');
    if (charLen(to) > RULE_TO_MAX) return failField('to', '바뀔 표기는 ' + RULE_TO_MAX + '자 이하로 입력해 주세요.');
  } else {
    if (input.from != null && typeof input.from !== 'string') return failField('from', '형식이 올바르지 않습니다.');
    if (input.to != null && typeof input.to !== 'string') return failField('to', '형식이 올바르지 않습니다.');
  }
  const data = { from, to, enabled, note };
  if (id) data.id = id;
  return { ok: true, data };
}

/** 표기 규칙 삭제 입력 — id 필수 */
function validateDeleteRule(input) {
  if (typeof input.id !== 'string' || !input.id.trim()) return failField('id', '삭제할 규칙 id 를 보내 주세요.');
  const id = input.id.trim();
  if (!RULE_ID_RE.test(id)) return failField('id', '규칙 id 형식이 올바르지 않습니다.');
  return { ok: true, data: { id } };
}

function failPayload(field, message) {
  return { ok: false, error: 'bad_request', field, message };
}

function validateUpdate(input) {
  const date = String(input.date == null ? '' : input.date).trim();
  if (!isValidDate(date)) return failField('date', '날짜는 YYYY-MM-DD 형식이어야 합니다.');

  let tab = '';
  if (input.tab != null && input.tab !== '') {
    if (typeof input.tab !== 'string') return failField('tab', '탭 이름이 올바르지 않습니다.');
    tab = input.tab.trim();
    if (ALLOWED_WOD_TABS.indexOf(tab) < 0) return failField('tab', '허용되지 않은 스케줄 탭입니다.');
  }

  let title = '';
  if (typeof input.title !== 'string') return failField('title', '제목을 입력해 주세요.');
  title = cellString(input.title);
  if (charLen(title) > TITLE_MAX) return failField('title', '제목은 ' + TITLE_MAX + '자 이하로 입력해 주세요.');

  if (typeof input.body !== 'string') return failField('body', '운동 본문을 입력해 주세요.');
  const body = cellString(input.body);
  if (charLen(body) > BODY_MAX) return failField('body', '운동 본문은 ' + BODY_MAX + '자 이하로 입력해 주세요.');

  let type;
  if (input.type != null) {
    if (typeof input.type !== 'string') return failField('type', '수업 종류는 문자열이어야 합니다.');
    const t = cleanText(input.type);
    if (t) {
      if (t.indexOf('|') >= 0) return failField('type', "수업 종류에 '|' 는 넣을 수 없습니다.");
      if (charLen(t) > TYPE_MAX) return failField('type', '수업 종류는 ' + TYPE_MAX + '자 이하로 입력해 주세요.');
      type = t;
    }
  }

  const data = { date, title, body };
  if (tab) data.tab = tab;
  if (type) data.type = type;
  return { ok: true, data };
}

/** 스페셜 클래스 저장입력 검증 — 제목·본문 둘 다 문자열이어야 한다(둘 다 비면 삭제). */
function validateSpecial(input) {
  const date = String(input.date == null ? '' : input.date).trim();
  if (!isValidDate(date)) return failField('date', '날짜는 YYYY-MM-DD 형식이어야 합니다.');
  if (typeof input.title !== 'string') return failField('title', '제목을 문자열로 보내 주세요.');
  if (typeof input.body !== 'string') return failField('body', '운동 본문을 문자열로 보내 주세요.');
  const title = cellString(input.title).replace(/\s+/g, ' ').trim();
  if (charLen(title) > SPECIAL_TITLE_MAX) return failField('title', '제목은 ' + SPECIAL_TITLE_MAX + '자 이하로 입력해 주세요.');
  const body = cellString(input.body);
  if (charLen(body) > SPECIAL_BODY_MAX) return failField('body', '운동 본문은 ' + SPECIAL_BODY_MAX + '자 이하로 입력해 주세요.');
  return { ok: true, data: { date, title, body } };
}

/* ───────────────────────── 요청 본문 ───────────────────────── */

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req && req.body !== undefined && req.body !== null) {
      if (typeof req.body === 'string') {
        if (Buffer.byteLength(req.body, 'utf8') > MAX_BODY_BYTES) return reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
        return resolve(req.body);
      }
      if (Buffer.isBuffer(req.body)) {
        if (req.body.length > MAX_BODY_BYTES) return reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
        return resolve(req.body.toString('utf8'));
      }
      try {
        const s = JSON.stringify(req.body);
        if (Buffer.byteLength(s, 'utf8') > MAX_BODY_BYTES) return reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
        return resolve(s);
      } catch (e) {
        return reject(new ApiError(400, 'bad_request', '요청 본문을 읽을 수 없습니다.'));
      }
    }
    if (!req || typeof req.on !== 'function') return resolve('');
    let size = 0;
    const chunks = [];
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        done = true;
        reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(new ApiError(400, 'bad_request', '요청 본문을 읽지 못했습니다: ' + (err && err.message ? err.message : err)));
    });
  });
}

/* ───────────────────────── 핸들러 ───────────────────────── */

module.exports = async function handler(req, res) {
  try {
    const method = String((req && req.method) || 'GET').toUpperCase();
    const env = process.env || {};

    // 1) 환경변수 — COACH_EDIT_PIN · RECORDS_SCRIPT_URL 이 없으면 503
    const expectedPin = String(env.COACH_EDIT_PIN || '');
    if (!expectedPin) {
      return send(res, 503, {
        ok: false,
        error: 'missing_env',
        message: 'Vercel 환경변수 COACH_EDIT_PIN 이 설정되지 않았습니다.',
        missing_env: 'COACH_EDIT_PIN',
      });
    }
    ensureConfigured(env);

    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
      return send(res, 405, { ok: false, error: 'method_not_allowed', message: 'GET, POST 만 지원합니다.' });
    }

    // 2) PIN 확인 (x-coach-pin 헤더)
    const ip = clientIp(req);
    if (isLockedOut(ip)) {
      return send(res, 429, { ok: false, error: 'rate_limited', message: 'PIN 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
    }
    const provided = headerPin(req);
    if (!provided || !pinMatches(provided, expectedPin)) {
      if (provided) noteFail(ip);
      return send(res, 401, {
        ok: false,
        error: 'unauthorized',
        message: provided ? 'PIN 이 올바르지 않습니다.' : 'PIN 이 필요합니다.',
      });
    }
    clearFails(ip);

    const url = new URL(String((req && req.url) || '/api/wod-edit'), 'http://localhost');
    const q = url.searchParams;

    /* ── 읽기: 그 날짜 셀 원문 / 스페셜 클래스 ── */
    if (method === 'GET' || method === 'HEAD') {
      let date = String(q.get('date') || '').trim();
      if (!date) date = kstToday();
      if (!isValidDate(date)) {
        return send(res, 400, { ok: false, error: 'bad_request', field: 'date', message: 'date 는 YYYY-MM-DD 형식이어야 합니다.' });
      }
      if (String(q.get('kind') || '').trim().toLowerCase() === 'special') {
        const sp = await callUpstream(env, { method: 'GET', params: { mode: 'special_raw', date } });
        return send(res, 200, pickSpecialResult(sp, date));
      }
      if (String(q.get('kind') || '').trim().toLowerCase() === 'rules') {
        const rl = await callUpstream(env, { method: 'GET', params: { mode: 'rules' } });
        return send(res, 200, pickRulesResult(rl));
      }
      const up = await callUpstream(env, { method: 'GET', params: { mode: 'wod_raw', date } });
      const out = pickWodResult(up, date);
      out.special = pickSpecial(up.special);
      return send(res, 200, out);
    }

    /* ── 쓰기: 와드 수정 ── */
    const raw = await readBody(req);
    let input;
    try {
      input = raw ? JSON.parse(raw) : {};
    } catch (e) {
      return send(res, 400, { ok: false, error: 'bad_request', field: 'body', message: '요청 본문이 JSON 이 아닙니다.' });
    }
    if (!isPlainObject(input)) {
      return send(res, 400, { ok: false, error: 'bad_request', field: 'body', message: '요청 본문은 JSON 객체여야 합니다.' });
    }

    const isSpecial = String(input.kind || '').trim().toLowerCase() === 'special' || String(input.action || '').trim().toLowerCase() === 'update_special';
    if (isSpecial) {
      const sv = validateSpecial(input);
      if (!sv.ok) return send(res, 400, failPayload(sv.field, sv.message));
      const spUp = await callUpstream(env, {
        method: 'POST',
        body: Object.assign({ action: 'update_special' }, sv.data),
      });
      return send(res, 200, pickSpecialResult(spUp, sv.data.date));
    }

    const kindIn = String(input.kind || '').trim().toLowerCase();
    const actIn = String(input.action || '').trim().toLowerCase();
    if (kindIn === 'rule' || kindIn === 'rules' || actIn === 'save_rule' || actIn === 'delete_rule') {
      if (actIn === 'delete_rule') {
        const dv = validateDeleteRule(input);
        if (!dv.ok) return send(res, 400, failPayload(dv.field, dv.message));
        const delUp = await callUpstream(env, { method: 'POST', body: { action: 'delete_rule', id: dv.data.id } });
        return send(res, 200, pickRulesResult(delUp));
      }
      const rv = validateSaveRule(input);
      if (!rv.ok) return send(res, 400, failPayload(rv.field, rv.message));
      const rlUp = await callUpstream(env, {
        method: 'POST',
        body: Object.assign({ action: 'save_rule' }, rv.data),
      });
      return send(res, 200, pickRulesResult(rlUp));
    }

    const v = validateUpdate(input);
    if (!v.ok) return send(res, 400, failPayload(v.field, v.message));

    const up = await callUpstream(env, {
      method: 'POST',
      body: Object.assign({ action: 'update_wod' }, v.data),
    });
    const out = pickWodResult(up, v.data.date);
    out.special = pickSpecial(up.special);
    return send(res, 200, out);
  } catch (err) {
    if (err instanceof ApiError) {
      return send(res, err.status, Object.assign({ ok: false, error: err.code, message: err.message }, err.extra || {}));
    }
    return send(res, 500, { ok: false, error: 'internal_error', message: String((err && err.message) || err) });
  }
};

/* 테스트용 내부 함수 노출 (Vercel 런타임에서는 handler 만 쓰인다) */
module.exports._internals = {
  ALLOWED_WOD_TABS,
  TITLE_MAX,
  BODY_MAX,
  TYPE_MAX,
  SPECIAL_TITLE_MAX,
  SPECIAL_BODY_MAX,
  RULE_ID_RE,
  RULE_FROM_MAX,
  RULE_TO_MAX,
  RULE_NOTE_MAX,
  kstToday,
  isValidDate,
  pinMatches,
  validateUpdate,
  validateSpecial,
  validateSaveRule,
  validateDeleteRule,
  pickRule,
  pickRulesResult,
  pickWodResult,
  pickSpecial,
  pickSpecialResult,
  cleanText,
  cellString,
  resetFailures() {
    failBuckets.clear();
  },
};
