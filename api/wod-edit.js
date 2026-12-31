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
 * 인증 (v1.8.0 — 400일 슬라이딩 쿠키로 전환, 평문 localStorage PIN 저장 제거)
 *   POST { action:'login', pin }   → 성공 시 HttpOnly; Secure; SameSite=Strict 쿠키 dot_coach_session (Max-Age 34560000 = 400일)
 *   POST { action:'session' }      → { ok:true, authenticated:true|false }
 *   POST { action:'logout' }       → 쿠키 삭제
 *   그 밖의 요청은 dot_coach_session 쿠키(서명 키 = HMAC-SHA256(SESSION_SECRET, 'dot-coach-session-v1:' + COACH_EDIT_PIN))
 *   만 유효해야 한다 (v1.8.4: 예전 x-coach-pin 헤더 인증 경로 제거 — 쿠키 서명 세션만 허용).
 *   인증 통과한 요청마다 exp = now + 400일로 다시 서명해 sliding renewal(자동 연장)한다.
 *   COACH_EDIT_PIN 또는 SESSION_SECRET 을 바꾸면 기존 쿠키는 즉시 무효.
 *   PIN 시도는 IP당 10분에 8회까지 — 틀릴 때마다 지연(0.35s 부터 2배, 최대 1.2s)을 두고, 8회를 넘기면 10분 동안 429 로 잠근다.
 *   /care(dot_care_session · CARE_PIN) 및 /team 읽기 쿠키(dot_team_read)와는 이름·서명 키가 모두 달라 서로 열지 못한다.
 *   PIN 비교·서명 비교는 SHA-256 뒤 crypto.timingSafeEqual. PIN·SESSION_SECRET 은 localStorage 등에 저장하지 않는다.
 *   SESSION_SECRET 이 없거나 비면 503 missing_env, 공백 제외 32자 미만이면 503 weak_env (fail closed — 모든 동작).
 *
 * 환경변수 (값은 코드·GitHub에 넣지 않는다)
 *   COACH_EDIT_PIN       (필수) 코치 편집 페이지 PIN — Vercel sensitive (/team 쓰기 쿠키와 공용)
 *   SESSION_SECRET       (필수) 쿠키 서명 키 파생용 시크릿 — 랜덤 32자 이상 필수. PR #65(/care)에서 이미 설정한 값을 그대로 쓴다
 *   RECORDS_SCRIPT_URL   (필수) 통합 Apps Script 웹 앱 URL (…/exec) — /api/records·/api/wod 와 같은 배포
 *   RECORDS_API_SECRET   (선택) Apps Script 스크립트 속성 API_SECRET 과 같은 값
 *
 * 모든 응답은 Cache-Control: no-store · X-Robots-Tag: noindex, nofollow. PIN·시크릿은 응답이나 로그에 남기지 않는다.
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
const RULE_UPDATED_AT_MAX = 40;
const RULE_TAB_DEFAULT = '표기 규칙';
// 내장 규칙 id 화이트리스트 — edit/movements.js NORMALIZE_RULES 의 id 와 같은 목록이어야 한다.
// builtin:<아무 id> 행이 새로 만들어지지 않도록 여기에 없는 내장 id 는 거부한다.
const BUILTIN_RULE_IDS = new Set([
  'arrow-both', 'arrow-right', 'tredmill',
  'erg-row', 'erg-row-ko', 'erg-ski', 'erg-ski-ko', 'erg-bike', 'erg-bike-ko',
  'erg-run-nomotor', 'treadmill-nomotor', 'erg-run', 'erg-run-ko', 'treadmill-ko',
  'ffe', 'gto', 'goblot', 'truster', 'suttle', 'demper', 'abmat',
  'rdl', 'rdls', 'deadlit', 'deadlift-dl', 'dead-lift', 'deadlift-ko',
  'staggerd', 'syncro', 'chainsaw', 'sumodl', 'boxcase', 'overhead', 'hallow', 'reps', 'mb',
  'hand-release', 'pushup', 'situp', 'stepup', 'vup', 'pullup',
  'burpee-bar', 'plate-snatch', 'burpee-to-plate', 'wallball', 'single-db', 'toes-to-bar',
  'cash-out', 'boxjumpover',
  'plural-burpees', 'plural-lunges', 'plural-squats', 'plural-thrusters', 'plural-swings',
  'plural-jumps', 'plural-rows', 'plural-dips', 'plural-mountain-climbers', 'plural-flutter-kicks',
  'plural-hollow-rocks', 'plural-jumping-jacks', 'plural-muscle-ups', 'plural-down-ups',
  'plural-chest-to-bars', 'plural-carries', 'plural-curls', 'plural-raises', 'plural-slams',
  'plural-holds', 'plural-cleans', 'plural-jerks', 'plural-snatches', 'plural-presses',
  'plural-taps', 'plural-touches', 'plural-steps',
]);
// 수식 인젝션 방지 — =, +, -, @ 로 시작하는 값(앞 공백 후 포함)은 거부한다
const FORMULA_START_RE = /^[\s]*[=+\-@]/;
const FORMULA_ERROR = '=, +, -, @ 로 시작하는 값은 입력할 수 없습니다.';
const MAX_BODY_BYTES = 32 * 1024;
const UPSTREAM_TIMEOUT_MS = 12000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

// 400일 슬라이딩 세션 쿠키 — /team 쓰기 쿠키(dot_coach_session)와 같은 이름·같은 서명 키를 쓴다.
const SESSION_COOKIE = 'dot_coach_session';
const SESSION_VERSION = 'v1';
const SESSION_CONTEXT = 'dot-coach-session-v1';
const SESSION_TTL_DAYS = 400;
const SESSION_TTL_S = SESSION_TTL_DAYS * 86400; // 34560000
const SESSION_TTL_MS = SESSION_TTL_S * 1000;
const SESSION_SECRET_MIN_LEN = 32;
const PIN_MAX_LEN = 200;

// PIN 추측 제한: IP당 10분에 8회 틀리면 10분 동안 429 · 틀릴 때마다 지연을 늘린다 (v1.8.4 강화)
const FAIL_LIMIT_MAX = 8;
const FAIL_WINDOW_MS = 10 * 60 * 1000;
const FAIL_DELAY_BASE_MS = 350;
const FAIL_DELAY_MAX_MS = 1200;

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
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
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

/* ───────────────────────── 세션 쿠키 (400일 · 자동 연장) ───────────────────────── */

function hmacHex(key, msg) {
  return crypto.createHmac('sha256', String(key)).update(String(msg), 'utf8').digest('hex');
}

function randHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

/** 서명 키 = HMAC-SHA256(SESSION_SECRET, 'dot-coach-session-v1:' + COACH_EDIT_PIN) — /team 쓰기 쿠키와 같은 키. */
function sessionKey(pin, secret) {
  return hmacHex(String(secret || ''), SESSION_CONTEXT + ':' + String(pin || ''));
}

function createSessionToken(pin, secret, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const exp = now + SESSION_TTL_MS;
  const nonce = randHex(12);
  const payload = SESSION_VERSION + '.' + exp + '.' + nonce;
  const sig = hmacHex(sessionKey(pin, secret), payload);
  return { token: payload + '.' + sig, exp: exp };
}

function verifySessionToken(token, pin, secret, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  if (!pin || !secret || typeof token !== 'string' || !token) return { ok: false, reason: 'missing' };
  const parts = token.split('.');
  if (parts.length !== 4) return { ok: false, reason: 'malformed' };
  const [ver, expStr, nonce, sig] = parts;
  if (ver !== SESSION_VERSION) return { ok: false, reason: 'malformed' };
  if (!/^\d{10,16}$/.test(expStr)) return { ok: false, reason: 'malformed' };
  if (!/^[a-f0-9]{16,64}$/.test(nonce)) return { ok: false, reason: 'malformed' };
  if (!/^[a-f0-9]{64}$/.test(sig)) return { ok: false, reason: 'malformed' };
  const expected = hmacHex(sessionKey(pin, secret), ver + '.' + expStr + '.' + nonce);
  if (!safeEqualStr(sig, expected)) return { ok: false, reason: 'bad_sig' };
  const exp = Number(expStr);
  if (!isFinite(exp) || exp <= now) return { ok: false, reason: 'expired' };
  return { ok: true, exp: exp };
}

function safeEqualStr(provided, expected) {
  const a = sha256(provided);
  const b = sha256(expected);
  return crypto.timingSafeEqual(a, b);
}

function buildSessionCookie(token, maxAgeSec, secure) {
  return (
    SESSION_COOKIE +
    '=' +
    token +
    '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
    Math.floor(maxAgeSec) +
    (secure ? '; Secure' : '')
  );
}

function buildClearCookie(secure) {
  return (
    SESSION_COOKIE +
    '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT' +
    (secure ? '; Secure' : '')
  );
}

function headerValue(req, name) {
  const h = (req && req.headers) || {};
  let v = h[name];
  if (v == null) v = h[name.toLowerCase()];
  if (v == null) v = h[name.toUpperCase()];
  if (Array.isArray(v)) v = v[0];
  return v == null ? '' : String(v);
}

function parseCookies(header) {
  const out = {};
  String(header == null ? '' : header)
    .split(';')
    .forEach((part) => {
      const i = part.indexOf('=');
      if (i < 0) return;
      const k = part.slice(0, i).trim();
      const v = part.slice(i + 1).trim();
      if (k && !(k in out)) out[k] = v;
    });
  return out;
}

function isLocalHost(req) {
  const host = headerValue(req, 'host').toLowerCase().replace(/^\[|\]$/g, '');
  const name = host.split(':')[0];
  return name === 'localhost' || name === '127.0.0.1' || name === '::1';
}

function sessionFromReq(req, pin, secret, nowMs) {
  const cookies = parseCookies(headerValue(req, 'cookie'));
  const token = cookies[SESSION_COOKIE] || '';
  const v = verifySessionToken(token, pin, secret, typeof nowMs === 'number' ? nowMs : Date.now());
  return { token: token, ok: !!v.ok, exp: v.exp || 0, reason: v.reason || '' };
}

function appendSetCookie(res, cookie) {
  if (!cookie) return;
  const prev = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  const next = prev == null ? cookie : Array.isArray(prev) ? prev.concat([cookie]) : [prev, cookie];
  res.setHeader('Set-Cookie', next);
}

const failBuckets = new Map();
let sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function failDelayMs(count) {
  const n = Math.max(1, Number(count) || 1);
  return Math.min(FAIL_DELAY_MAX_MS, FAIL_DELAY_BASE_MS * Math.pow(2, n - 1));
}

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
    return 1;
  }
  b.count += 1;
  return b.count;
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
    if (code === 'not_found') throw new ApiError(404, 'not_found', msg || '찾을 수 없습니다. 목록을 새로 불러와 주세요.');
    if (code === 'conflict') throw new ApiError(409, 'conflict', msg || '다른 기기에서 먼저 바꿨어요. 최신 목록을 불러온 뒤 다시 시도해 주세요.');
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

/** Apps Script 표기 규칙 응답인지 — ok:true 여도 rules 배열이 없으면 성공으로 보지 않는다(M2) */
function isRulesPayload(json) {
  return isPlainObject(json) && Array.isArray(json.rules);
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

/** 표기 규칙 저장 입력 — builtin:<id> 는 enabled 만, custom(또는 새 규칙)은 from·to 필수(토글은 id+enabled 만) */
function validateSaveRule(input) {
  let id = '';
  if (input.id != null && input.id !== '') {
    if (typeof input.id !== 'string') return failField('id', '규칙 id 가 올바르지 않습니다.');
    id = input.id.trim();
    if (!RULE_ID_RE.test(id)) return failField('id', '규칙 id 형식이 올바르지 않습니다.');
  }
  const isBuiltin = id.indexOf('builtin:') === 0;
  if (isBuiltin && !BUILTIN_RULE_IDS.has(id.slice(8))) return failField('id', '알 수 없는 내장 규칙입니다.');
  let enabled = true;
  let enabledProvided = false;
  if (input.enabled != null) {
    const b = boolValue(input.enabled, null);
    if (b === null) return failField('enabled', 'enabled 는 true/false 여야 합니다.');
    enabled = b;
    enabledProvided = true;
  }
  let note = '';
  let noteProvided = false;
  if (input.note != null) {
    if (typeof input.note !== 'string') return failField('note', '메모는 문자열이어야 합니다.');
    note = cleanText(input.note);
    if (charLen(note) > RULE_NOTE_MAX) return failField('note', '메모는 ' + RULE_NOTE_MAX + '자 이하로 입력해 주세요.');
    if (FORMULA_START_RE.test(note)) return failField('note', FORMULA_ERROR);
    noteProvided = true;
  }
  let updatedAt = '';
  if (input.updatedAt != null && input.updatedAt !== '') {
    if (typeof input.updatedAt !== 'string') return failField('updatedAt', 'updatedAt 형식이 올바르지 않습니다.');
    updatedAt = cleanText(input.updatedAt).slice(0, RULE_UPDATED_AT_MAX);
  }
  if (input.from != null && typeof input.from !== 'string') return failField('from', '형식이 올바르지 않습니다.');
  if (input.to != null && typeof input.to !== 'string') return failField('to', '형식이 올바르지 않습니다.');
  const fromClean = input.from != null ? cleanText(input.from) : '';
  const toClean = input.to != null ? cleanText(input.to) : '';
  const hasFrom = fromClean !== '';
  const hasTo = toClean !== '';
  const data = {};
  if (!isBuiltin) {
    // 기존 custom 규칙의 ON/OFF 토글 — from/to 없이 id·enabled 만 보낸다 (다른 기기의 from/to 를 덮지 않는다)
    const toggleOnly = !!id && !hasFrom && !hasTo;
    if (!toggleOnly) {
      if (!hasFrom) return failField('from', '바꿀 표기(from)를 입력해 주세요.');
      if (!hasTo) return failField('to', '바뀔 표기(to)를 입력해 주세요.');
      if (fromClean === toClean) return failField('to', '바꿀 표기와 바뀔 표기가 같습니다.');
      if (charLen(fromClean) > RULE_FROM_MAX) return failField('from', '바꿀 표기는 ' + RULE_FROM_MAX + '자 이하로 입력해 주세요.');
      if (charLen(toClean) > RULE_TO_MAX) return failField('to', '바뀔 표기는 ' + RULE_TO_MAX + '자 이하로 입력해 주세요.');
      if (FORMULA_START_RE.test(fromClean)) return failField('from', FORMULA_ERROR);
      if (FORMULA_START_RE.test(toClean)) return failField('to', FORMULA_ERROR);
      data.from = fromClean;
      data.to = toClean;
    }
  } else {
    // builtin 행은 from/to 를 쓰지 않는다(빈 값 유지). enabled 만 바꾼다
    data.from = '';
    data.to = '';
  }
  data.enabled = enabledProvided ? enabled : true;
  if (noteProvided) data.note = note;
  if (updatedAt) data.updatedAt = updatedAt;
  if (id) data.id = id;
  return { ok: true, data };
}

/** 표기 규칙 삭제 입력 — id 필수, updatedAt(선택: 마지막으로 본 값과 다르면 충돌) */
function validateDeleteRule(input) {
  if (typeof input.id !== 'string' || !input.id.trim()) return failField('id', '삭제할 규칙 id 를 보내 주세요.');
  const id = input.id.trim();
  if (!RULE_ID_RE.test(id)) return failField('id', '규칙 id 형식이 올바르지 않습니다.');
  const data = { id };
  if (input.updatedAt != null && input.updatedAt !== '') {
    if (typeof input.updatedAt !== 'string') return failField('updatedAt', 'updatedAt 형식이 올바르지 않습니다.');
    const u = cleanText(input.updatedAt).slice(0, RULE_UPDATED_AT_MAX);
    if (u) data.updatedAt = u;
  }
  return { ok: true, data };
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

    // 1) 환경변수 — COACH_EDIT_PIN · SESSION_SECRET(32자 이상) · RECORDS_SCRIPT_URL 이 없으면 503 (fail closed)
    const expectedPin = String(env.COACH_EDIT_PIN || '');
    if (!expectedPin) {
      return send(res, 503, {
        ok: false,
        error: 'missing_env',
        message: 'Vercel 환경변수 COACH_EDIT_PIN 이 설정되지 않았습니다.',
        missing_env: 'COACH_EDIT_PIN',
      });
    }
    const sessionSecret = String(env.SESSION_SECRET || '');
    if (!sessionSecret.trim()) {
      return send(res, 503, {
        ok: false,
        error: 'missing_env',
        message: 'Vercel 환경변수 SESSION_SECRET 이 설정되지 않았습니다.',
        missing_env: 'SESSION_SECRET',
      });
    }
    if (sessionSecret.trim().length < SESSION_SECRET_MIN_LEN) {
      return send(res, 503, {
        ok: false,
        error: 'weak_env',
        message: 'Vercel 환경변수 SESSION_SECRET 은 랜덤 32자 이상이어야 합니다.',
        missing_env: 'SESSION_SECRET',
      });
    }
    ensureConfigured(env);

    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
      return send(res, 405, { ok: false, error: 'method_not_allowed', message: 'GET, POST 만 지원합니다.' });
    }

    const url = new URL(String((req && req.url) || '/api/wod-edit'), 'http://localhost');
    const q = url.searchParams;
    const ip = clientIp(req);
    const secure = !isLocalHost(req);

    /* ── POST 본문은 인증 전에 한 번만 읽는다 (login/session/logout · 기존 쓰기 요청 공용) ── */
    let input = null;
    if (method === 'POST') {
      const raw = await readBody(req);
      try {
        input = raw ? JSON.parse(raw) : {};
      } catch (e) {
        return send(res, 400, { ok: false, error: 'bad_request', field: 'body', message: '요청 본문이 JSON 이 아닙니다.' });
      }
      if (!isPlainObject(input)) {
        return send(res, 400, { ok: false, error: 'bad_request', field: 'body', message: '요청 본문은 JSON 객체여야 합니다.' });
      }
    }
    const actionIn = method === 'POST'
      ? String(q.get('action') || (input && input.action) || '').trim().toLowerCase()
      : String(q.get('action') || '').trim().toLowerCase();

    /* ── 세션 확인 ── */
    if (method === 'POST' && actionIn === 'session') {
      const sess = sessionFromReq(req, expectedPin, sessionSecret, Date.now());
      if (sess.ok) {
        const s = createSessionToken(expectedPin, sessionSecret, Date.now());
        appendSetCookie(res, buildSessionCookie(s.token, SESSION_TTL_S, secure));
        return send(res, 200, { ok: true, authenticated: true, exp: s.exp });
      }
      if (sess.token) appendSetCookie(res, buildClearCookie(secure));
      return send(res, 200, { ok: true, authenticated: false });
    }

    /* ── 로그아웃 (쿠키 삭제) ── */
    if (actionIn === 'logout') {
      res.setHeader('Set-Cookie', buildClearCookie(secure));
      return send(res, 200, { ok: true });
    }

    /* ── PIN 로그인 → dot_coach_session (400일) ── */
    if (method === 'POST' && actionIn === 'login') {
      if (isLockedOut(ip)) {
        return send(res, 429, { ok: false, error: 'rate_limited', message: 'PIN 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
      }
      const pin = input && input.pin;
      if (typeof pin !== 'string' || !pin) {
        return send(res, 400, { ok: false, error: 'bad_request', field: 'pin', message: 'PIN 을 입력해 주세요.' });
      }
      if (pin.length > PIN_MAX_LEN) {
        return send(res, 400, { ok: false, error: 'bad_request', field: 'pin', message: 'PIN 이 너무 깁니다.' });
      }
      if (!pinMatches(pin, expectedPin)) {
        const count = noteFail(ip);
        try { await sleepFn(failDelayMs(count)); } catch (e) {}
        return send(res, 401, { ok: false, error: 'unauthorized', message: 'PIN 이 올바르지 않습니다.' });
      }
      clearFails(ip);
      const s = createSessionToken(expectedPin, sessionSecret, Date.now());
      res.setHeader('Set-Cookie', buildSessionCookie(s.token, SESSION_TTL_S, secure));
      return send(res, 200, { ok: true, authenticated: true, exp: s.exp });
    }

    // 2) 인증 — 서명된 dot_coach_session 쿠키만 허용한다 (v1.8.4: x-coach-pin 헤더 경로 제거)
    const cookieSess = sessionFromReq(req, expectedPin, sessionSecret, Date.now());
    if (!cookieSess.ok) {
      if (isLockedOut(ip)) {
        return send(res, 429, { ok: false, error: 'rate_limited', message: 'PIN 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
      }
      return send(res, 401, {
        ok: false,
        error: 'unauthorized',
        message: 'PIN 로그인이 필요합니다.',
      });
    }
    // 인증 통과한 모든 요청에 exp = now + 400일 쿠키를 새로 발급해 자동 연장한다 (sliding renewal).
    {
      const s = createSessionToken(expectedPin, sessionSecret, Date.now());
      res.setHeader('Set-Cookie', buildSessionCookie(s.token, SESSION_TTL_S, secure));
    }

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
        if (!isRulesPayload(rl)) {
          return send(res, 502, { ok: false, error: 'upstream_bad_response', message: '표기 규칙 응답 형식이 올바르지 않습니다. 잠시 후 다시 시도해 주세요.' });
        }
        return send(res, 200, pickRulesResult(rl));
      }
      const up = await callUpstream(env, { method: 'GET', params: { mode: 'wod_raw', date } });
      const out = pickWodResult(up, date);
      out.special = pickSpecial(up.special);
      return send(res, 200, out);
    }

    /* ── 쓰기: 와드 수정 ── */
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
        const delUp = await callUpstream(env, { method: 'POST', body: Object.assign({ action: 'delete_rule' }, dv.data) });
        if (!isRulesPayload(delUp)) {
          return send(res, 502, { ok: false, error: 'upstream_bad_response', message: '표기 규칙 응답 형식이 올바르지 않습니다. 잠시 후 다시 시도해 주세요.' });
        }
        return send(res, 200, pickRulesResult(delUp));
      }
      const rv = validateSaveRule(input);
      if (!rv.ok) return send(res, 400, failPayload(rv.field, rv.message));
      const rlUp = await callUpstream(env, {
        method: 'POST',
        body: Object.assign({ action: 'save_rule' }, rv.data),
      });
      if (!isRulesPayload(rlUp)) {
        return send(res, 502, { ok: false, error: 'upstream_bad_response', message: '표기 규칙 응답 형식이 올바르지 않습니다. 잠시 후 다시 시도해 주세요.' });
      }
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
  RULE_UPDATED_AT_MAX,
  BUILTIN_RULE_IDS,
  FORMULA_START_RE,
  kstToday,
  isValidDate,
  pinMatches,
  validateUpdate,
  validateSpecial,
  validateSaveRule,
  validateDeleteRule,
  pickRule,
  pickRulesResult,
  isRulesPayload,
  pickWodResult,
  pickSpecial,
  pickSpecialResult,
  cleanText,
  cellString,
  SESSION_COOKIE,
  SESSION_CONTEXT,
  SESSION_TTL_DAYS,
  SESSION_TTL_S,
  SESSION_TTL_MS,
  SESSION_SECRET_MIN_LEN,
  hmacHex,
  sessionKey,
  createSessionToken,
  verifySessionToken,
  buildSessionCookie,
  buildClearCookie,
  parseCookies,
  sessionFromReq,
  FAIL_LIMIT_MAX,
  FAIL_WINDOW_MS,
  failDelayMs,
  resetFailures() {
    failBuckets.clear();
  },
  setSleepFn(fn) {
    sleepFn = typeof fn === 'function' ? fn : sleepFn;
  },
};
