'use strict';

/**
 * /api/care — 체험·드랍인·리드 현장 케어 보드 API (Vercel 서버리스 함수 · CJS · 외부 패키지 없음)
 *
 * 운영 시트 「케어」 탭(wod/apps-script/Code.gs = 운영 wod.gs)을 프록시한다.
 * 이름·전화번호·코칭 메모가 오가는 민감한 API 이므로:
 *   - 로그·에러에 이름·전화번호·PIN·시크릿을 남기지 않는다 (console 출력 금지).
 *   - CORS 헤더를 열지 않는다 (같은 출처의 /care 페이지만 쓴다).
 *   - 모든 응답에 Cache-Control: no-store · X-Robots-Tag: noindex, nofollow.
 *   - Vercel 환경변수 CARE_PIN · SESSION_SECRET · RECORDS_SCRIPT_URL · RECORDS_API_SECRET 중 하나라도 없으면
 *     503 (fail closed) — 모든 동작(로그인·세션 확인·목록·저장·삭제)이 503.
 *     SESSION_SECRET 이 32자 미만(공백 제외)이어도 503 weak_env (missing_env: SESSION_SECRET).
 *
 * 인증 (별도 CARE_PIN, /edit 의 COACH_EDIT_PIN 과 분리)
 *   POST { action:'login', pin }      → 성공 시 만료 있는 HttpOnly; Secure; SameSite=Strict 세션 쿠키
 *   POST { action:'logout' }          → 쿠키 삭제
 *   POST { action:'session' }         → { ok:true, authenticated:true|false }
 *   세션 토큰 = v1.<exp ms>.<nonce hex>.<HMAC-SHA256 hex>  (만료 400일)
 *   서명 키 = HMAC-SHA256(SESSION_SECRET, 'dot-care-session-v1:' + CARE_PIN)  (B1)
 *     → 공개 저장소 문자열·PIN 만으로는 오프라인 계산·위조가 불가능하다(SESSION_SECRET 없이 무차별 대입 불가).
 *     → CARE_PIN 을 바꾸거나 SESSION_SECRET 을 바꾸면 기존 400일 쿠키는 즉시 무효(서명 불일치).
 *   만료 400일 = 대표 결정(2026-12-29) · 브라우저 최대치. 인증 통과한 요청마다 exp = now + 400일로
 *   다시 서명한 Set-Cookie 를 내려 sliding renewal(자동 연장)한다.
 *   PIN 비교·서명 비교 모두 SHA-256 뒤 crypto.timingSafeEqual.
 *   PIN·SESSION_SECRET 은 localStorage 등에 저장하지 않고 응답·로그에 남기지 않는다.
 *
 * 목록 · 저장 (세션 쿠키 필요)
 *   GET  /api/care?view=today|week|followup
 *        (규칙은 care/index.html filterLocal 과 완전히 동일하다)
 *        후속 대상 = outcome !== '등록' (followupEligible — 취소·노쇼·고민 중·미정·등록 거절 모두 포함)
 *        today    = 오늘 방문(KST)만 (visitDate === today) — 내일·미래 건은 week 로
 *                   (rows 에는 당일 취소·노쇼도 포함 — 오늘 탭 하단 '취소·노쇼' 접기 섹션 표시용 · Low 2)
 *        week     = 내일 ~ +7일 방문(KST) (visitDate in (today, today+7])
 *        followup = 최근 14일(오늘 포함) 방문의 후속 대상 OR 방문일과 무관하게 followUpAt <= 오늘인 후속 대상.
 *                   단 오늘 방문 '예정'이면서 followUpAt 이 도래 전이거나 없으면 제외 (M3).
 *                   '등록 거절' 중 도래한 후속 연락일(followUpAt <= 오늘)이 없는 건은 rows 에는 들어가되
 *                   하단 기본 접힘 섹션('등록 거절 n건')으로 분리된다 (isFollowupDeclinedFolded).
 *        counts.today = 오늘 탭 배지 숫자 — 오늘 방문 중 취소·노쇼를 뺀 활성(예정·방문) 건수 (Low 2)
 *        counts.followup = 후속 탭 배지 숫자 — followup 목록 중 접힌 '등록 거절'을 뺀 위쪽 메인 건수
 *        counts.followupDueToday = 오늘 연락해야 하는 후속 건수(후속 대상 && followUpAt <= 오늘) — 오늘 탭 상단 '오늘 후속 n건' 안내 (Low 1)
 *        응답: { ok:true, view, today, count, counts:{today,week,followup,followupDueToday}, rows:[…], index:[{id,name,phone,visitDate,visitTime}] }
 *        index 는 수동 추가의 phone+visitDate+visitTime 중복 경고·재방문 이력 배지용 최소 필드.
 *   POST { action:'save_care', id?, version?, ...필드 }   → 새 기록(id 없음) 또는 부분 필드 패치(id+version)
 *        version 이 시트의 현재 값과 다르면 409 conflict.
 *        패치로 name · phone · visitDate · visitTime · kind · source · status · outcome · followUpAt · memo · deletedAt("") 수정 가능.
 *        outcome 값은 '미정' · '등록' · '등록 거절' · '보류' — 레거시 '미등록' 입력은 '등록 거절'로 정규화해 저장한다.
 *        (제거된 callAt 키가 구 클라이언트에서 넘어와도 에러 없이 조용히 무시한다.)
 *        새 기록에는 1회용 멱등키 clientKey('care_<uuid>')를 함께 보낼 수 있다 → refId 컬럼에 저장되고,
 *        같은 키가 이미 케어 탭에 있으면 중복 생성 없이 기존 행을 돌려준다 (created:false, deduped:true) (M5).
 *   POST { action:'delete_care', id, version }           → soft delete(deletedAt 세팅, version+1)
 *        되돌리기 = save_care { id, version(삭제 후 값), deletedAt:'' }
 *
 * 환경변수 (값은 코드·GitHub에 넣지 않는다)
 *   CARE_PIN             (필수) /care 전용 PIN — Vercel sensitive (vault CARE_PIN). 8자 이상 권장(코드에서 길이 차단 없음)
 *   SESSION_SECRET       (필수) 쿠키 서명 키 파생용 별도 시크릿 — Vercel sensitive. 랜덤 32자 이상 필수. 없거나 비면 503 missing_env, 32자 미만이면 503 weak_env
 *   RECORDS_SCRIPT_URL   (필수) 통합 Apps Script 웹 앱 URL (…/exec)
 *   RECORDS_API_SECRET   (필수) Apps Script 스크립트 속성 API_SECRET 과 같은 값
 */

const crypto = require('crypto');

const SESSION_COOKIE = 'dot_care_session';
const SESSION_VERSION = 'v1';
const SESSION_CONTEXT = 'dot-care-session-v1';
// 400일 + 접속 시 자동 연장(대표 결정, 2026-12-29) — 브라우저 최대치. PIN 교체 시 서명 키가 바뀌어 즉시 무효.
const SESSION_TTL_DAYS = 400;
const SESSION_TTL_S = SESSION_TTL_DAYS * 86400; // 34560000
const SESSION_TTL_MS = SESSION_TTL_S * 1000;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 12000;
const MAX_BODY_BYTES = 8192;

const FAIL_LIMIT_MAX = 8;
const FAIL_WINDOW_MS = 10 * 60 * 1000;
const FAIL_DELAY_BASE_MS = 350;
const FAIL_DELAY_MAX_MS = 1200;

const PIN_MAX_LEN = 200;
const SESSION_SECRET_MIN_LEN = 32; // 랜덤 32자 이상 필수 — 짧은 시크릿은 오프라인 무차별 대입에 취약(Low)
const NAME_MAX = 30;
const MEMO_MAX = 300;
const REF_MAX = 120;
const TS_MAX = 40;
const UPDATED_BY_MAX = 20;
const ID_RE = /^[A-Za-z0-9_-]{4,40}$/;
const CLIENT_KEY_RE = /^care_[A-Za-z0-9_-]{8,80}$/;
const PHONE_RE = /^01[0-9][0-9]{7,8}$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const CARE_VIEWS = ['today', 'week', 'followup'];
const CARE_KINDS = ['체험', '드랍인', '리드'];
const CARE_SOURCES = ['네이버', '랜딩', '인스타', '당근', '지인', '기타'];
const CARE_STATUSES = ['예정', '방문', '노쇼', '취소'];
const CARE_OUTCOMES = ['미정', '등록', '등록 거절', '보류'];
// 레거시 표기 호환 — 2026-12-30 이전 시트·구 클라이언트의 '미등록'은 '등록 거절'로 정규화한다.
const CARE_OUTCOME_LEGACY = { '미등록': '등록 거절' };

/** 결과 값 정규화 — '미등록' → '등록 거절'. 문자열이 아니면 그대로 돌려준다(검증에서 걸러진다). */
function normalizeOutcome(v) {
  if (typeof v !== 'string') return v;
  const s = v.trim();
  return Object.prototype.hasOwnProperty.call(CARE_OUTCOME_LEGACY, s) ? CARE_OUTCOME_LEGACY[s] : v;
}
// 화면 표기 호환 — 2026-12-30 이후 클라이언트는 '리드'를 '잠재고객'으로 보여 주고, '잠재고객'을 보내도 저장값 '리드'로 정규화한다.
const CARE_KIND_ALIAS = { '잠재고객': '리드' };
function normalizeKind(v) {
  if (typeof v !== 'string') return v;
  const s = v.trim();
  return Object.prototype.hasOwnProperty.call(CARE_KIND_ALIAS, s) ? CARE_KIND_ALIAS[s] : v;
}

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

/** YYYY-MM-DD 에 일수 더하기 (UTC 달력 계산) */
function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function charLen(s) {
  return Array.from(String(s)).length;
}

function cleanText(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function digitsOnly(v) {
  return String(v == null ? '' : v).replace(/[^0-9]/g, '');
}

function parseIntStrict(v) {
  if (typeof v === 'number') return isFinite(v) && Math.floor(v) === v ? v : null;
  if (typeof v === 'string' && /^\d{1,9}$/.test(v.trim())) return Number(v.trim());
  return null;
}

function normTime(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  const m = TIME_RE.exec(s);
  if (!m) return null;
  return ('0' + m[1]).slice(-2) + ':' + m[2];
}

function send(res, status, body, extraHeaders) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
  if (extraHeaders) {
    Object.keys(extraHeaders).forEach((k) => res.setHeader(k, extraHeaders[k]));
  }
  res.end(JSON.stringify(body));
}

function headerValue(req, name) {
  const h = (req && req.headers) || {};
  let v = h[name];
  if (v == null) v = h[name.toLowerCase()];
  if (v == null) v = h[name.toUpperCase()];
  if (Array.isArray(v)) v = v[0];
  return v == null ? '' : String(v);
}

function clientIp(req) {
  const xff = headerValue(req, 'x-forwarded-for');
  if (xff) return xff.split(',')[0].trim() || 'unknown';
  const sock = req && req.socket;
  return (sock && (sock.remoteAddress || sock.address)) || 'unknown';
}

/** localhost 개발에서만 Secure 를 뺀다. 그 밖(운영·프리뷰)은 항상 Secure. */
function isLocalHost(req) {
  const host = headerValue(req, 'host').toLowerCase().replace(/^\[|\]$/g, '');
  const name = host.split(':')[0];
  return name === 'localhost' || name === '127.0.0.1' || name === '::1';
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

async function fetchWithTimeout(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(url, Object.assign({}, options || {}, { signal: ctrl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

/* ───────────────────────── PIN · 세션(쿠키) ───────────────────────── */

function sha256(s) {
  return crypto.createHash('sha256').update(String(s == null ? '' : s), 'utf8').digest();
}

/** 양쪽을 SHA-256(32바이트)으로 해시해 timingSafeEqual 로 비교 — 길이가 달라도 예외가 나지 않는다. */
function safeEqualStr(provided, expected) {
  const a = sha256(provided);
  const b = sha256(expected);
  return crypto.timingSafeEqual(a, b);
}

function pinMatches(provided, expected) {
  if (!expected) return false;
  return safeEqualStr(provided, expected);
}

function hmacHex(key, msg) {
  return crypto.createHmac('sha256', String(key)).update(String(msg), 'utf8').digest('hex');
}

function randHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * 서명 키 = HMAC-SHA256(SESSION_SECRET, 'dot-care-session-v1:' + CARE_PIN) (B1).
 * SESSION_SECRET 없이는 PIN 을 알아도 키를 계산할 수 없으므로, 공개 문자열+PIN 만으로 쿠키 위조·오프라인 대입이 불가능하다.
 */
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

/* ───────────────────────── 로그인 실패 속도 제한 ───────────────────────── */

const failBuckets = new Map();
let sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function failDelayMs(count, jitter) {
  const base = Math.min(FAIL_DELAY_MAX_MS, FAIL_DELAY_BASE_MS * Math.pow(2, Math.max(0, count - 1)));
  const j = typeof jitter === 'number' ? jitter : Math.floor(Math.random() * 150);
  return base + Math.max(0, j);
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
  if (!String(env.RECORDS_API_SECRET || '').trim()) {
    throw new ApiError(503, 'missing_env', 'Vercel 환경변수 RECORDS_API_SECRET 이 설정되지 않았습니다.', {
      missing_env: 'RECORDS_API_SECRET',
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
  url.searchParams.set('secret', secret);
  url.searchParams.set('_t', String(Date.now()));

  const init = {
    method,
    redirect: 'follow',
    headers: { Accept: 'application/json' },
  };
  if (method === 'POST') {
    init.headers['Content-Type'] = 'text/plain;charset=utf-8';
    init.body = JSON.stringify(opts.body || {});
  }

  let res;
  try {
    res = await fetchWithTimeout(url.toString(), init, UPSTREAM_TIMEOUT_MS);
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
    throw new ApiError(
      502,
      aborted ? 'upstream_timeout' : 'upstream_unreachable',
      '케어 저장소에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'
    );
  }

  let text = '';
  try {
    text = await res.text();
  } catch (e) {
    text = '';
  }

  if (!res.ok) {
    throw new ApiError(502, 'upstream_http', '케어 저장소 응답 오류 ' + res.status + ' 입니다.');
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new ApiError(
      502,
      'upstream_not_json',
      '케어 저장소 응답을 읽지 못했습니다. 잠시 후 다시 시도해 주세요.'
    );
  }

  if (!isPlainObject(json)) {
    throw new ApiError(502, 'upstream_bad_json', '케어 저장소 응답 형식이 올바르지 않습니다.');
  }

  if (json.ok === false) {
    const code = String(json.error || 'upstream_error');
    const msg = cleanText(json.message || '').slice(0, 200);
    if (code === 'conflict') {
      throw new ApiError(409, 'conflict', '다른 기기에서 먼저 수정됐어요. 새로고침 후 다시 시도해 주세요.');
    }
    if (code === 'bad_request') throw new ApiError(400, 'bad_request', msg || '요청 값이 올바르지 않습니다.');
    if (code === 'not_found') throw new ApiError(404, 'not_found', msg || '기록을 찾을 수 없습니다. 새로고침해 주세요.');
    if (code === 'busy') throw new ApiError(503, 'busy', '저장소가 잠시 바쁩니다. 잠시 후 다시 시도해 주세요.');
    if (code === 'unauthorized') {
      throw new ApiError(502, 'upstream_unauthorized', '케어 저장소 인증에 실패했습니다. API_SECRET 설정을 확인해 주세요.');
    }
    throw new ApiError(502, 'upstream_error', msg || '케어 저장소가 오류를 반환했습니다.');
  }

  return json;
}

/* ───────────────────────── 응답 정리 · 목록 필터 ───────────────────────── */

function strField(v, max) {
  const s = cleanText(v);
  return max && charLen(s) > max ? Array.from(s).slice(0, max).join('') : s;
}

function pickCareRow(raw) {
  if (!isPlainObject(raw)) return null;
  const id = strField(raw.id, 40);
  if (!id) return null;
  const version = parseIntStrict(raw.version);
  return {
    id: id,
    visitDate: strField(raw.visitDate, 10),
    visitTime: normTime(raw.visitTime) || '',
    name: strField(raw.name, 60),
    phone: digitsOnly(raw.phone),
    kind: strField(raw.kind, 10),
    source: strField(raw.source, 10),
    refId: strField(raw.refId, REF_MAX),
    leadKey: strField(raw.leadKey, REF_MAX),
    status: strField(raw.status, 10),
    outcome: normalizeOutcome(strField(raw.outcome, 10)),
    sms1At: strField(raw.sms1At, TS_MAX),
    sms2At: strField(raw.sms2At, TS_MAX),
    followUpAt: strField(raw.followUpAt, 10),
    memo: strField(raw.memo, MEMO_MAX),
    createdAt: strField(raw.createdAt, TS_MAX),
    updatedAt: strField(raw.updatedAt, TS_MAX),
    updatedBy: strField(raw.updatedBy, UPDATED_BY_MAX),
    deletedAt: strField(raw.deletedAt, TS_MAX),
    version: version == null ? 0 : version,
  };
}

function pickCareList(json) {
  const src = isPlainObject(json) ? json : {};
  const list = Array.isArray(src.rows) ? src.rows : [];
  const rows = list.map(pickCareRow).filter(Boolean);
  return { rows: rows, exists: src.exists !== false };
}

function pickCareSaveResult(json) {
  const src = isPlainObject(json) ? json : {};
  const row = pickCareRow(src.row);
  if (!row) throw new ApiError(502, 'upstream_bad_response', '케어 저장소 응답 형식이 올바르지 않습니다.');
  return { ok: true, created: src.created === true, deduped: src.deduped === true, row: row };
}

/** 살아 있는 행(soft delete 제외)에 같은 번호가 몇 번 나오는지 — 재방문/이력 배지용 */
function decorateHistory(rows) {
  const counts = {};
  rows.forEach((r) => {
    if (!r.phone) return;
    counts[r.phone] = (counts[r.phone] || 0) + 1;
  });
  return rows.map((r) => Object.assign({}, r, { historyCount: r.phone ? counts[r.phone] || 0 : 0 }));
}

/** 후속 대상 = 아직 등록하지 않은 건 (outcome !== '등록') — 취소·노쇼·고민 중·미정·등록 거절 모두 포함 */
function followupEligible(r) {
  return r.outcome !== '등록';
}

/**
 * '등록 거절' 중 도래한 후속 연락일(followUpAt <= today)도 없는 건 → 후속 탭 하단 기본 접힘으로 분리.
 * 후속 연락일이 도래한 '등록 거절'은 위쪽 메인 목록에 남는다.
 */
function isFollowupDeclinedFolded(r, today) {
  return r.outcome === '등록 거절' && !(r.followUpAt && r.followUpAt <= today);
}

/** 후속 연락일(followUpAt)이 [from, to] 안에 있고 미완료인 건 — 오늘/이번주 후속 포함용 */
function followUpInRange(r, from, to) {
  if (!followupEligible(r)) return false;
  return !!r.followUpAt && r.followUpAt >= from && r.followUpAt <= to;
}

/**
 * 목록 필터 — care/index.html 의 filterLocal 과 규칙이 완전히 같아야 한다.
 *   today    = 오늘 방문만 (visitDate === today) — 3초 브리핑: 내일·미래 건은 week 로
 *   week     = 내일 ~ +7일 방문 (visitDate in (today, today+7])
 *   followup = 최근 14일(오늘 포함) 방문의 후속 대상(outcome !== '등록') OR 방문일과 무관하게 followUpAt <= 오늘인 후속 대상
 *              (단 오늘 방문 '예정'이면서 followUpAt 이 도래 전이거나 없으면 제외 — M3)
 *              '등록 거절' 중 followUpAt 이 도래하지 않은 건도 여기 포함되며 화면이 하단 접힘으로 나눈다.
 */
function filterCareRows(rows, view, today) {
  if (CARE_VIEWS.indexOf(view) < 0) return null;
  const active = rows.filter((r) => !r.deletedAt);
  const weekStart = addDays(today, 1);
  const weekEnd = addDays(today, 7);
  const start14 = addDays(today, -14);
  let list;
  if (view === 'today') {
    list = active.filter((r) => r.visitDate === today);
  } else if (view === 'week') {
    list = active.filter((r) => r.visitDate >= weekStart && r.visitDate <= weekEnd);
  } else {
    list = active.filter((r) => {
      if (!followupEligible(r)) return false;
      const byVisit = r.visitDate >= start14 && r.visitDate <= today;
      const due = !!r.followUpAt && r.followUpAt <= today;
      if (!byVisit && !due) return false;
      if (r.visitDate === today && r.status === '예정' && !due) return false;
      return true;
    });
  }
  list.sort((a, b) => {
    const ka = a.visitDate + ' ' + (a.visitTime || '99:99');
    const kb = b.visitDate + ' ' + (b.visitTime || '99:99');
    if (ka !== kb) return ka < kb ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return list;
}

function buildCareIndex(rows) {
  return rows
    .filter((r) => !r.deletedAt)
    .map((r) => ({ id: r.id, name: r.name, phone: r.phone, visitDate: r.visitDate, visitTime: r.visitTime }));
}

/** 오늘 탭 배지용 활성 건 — 당일 취소·노쇼를 뺀 예정·방문 건 (Low 2) */
function isTodayActive(r) {
  return r.status !== '취소' && r.status !== '노쇼';
}

/** 오늘 연락해야 하는 후속 건수 — 후속 대상 중 followUpAt 이 오늘 이하로 도래한 건 (Low 1) */
function followUpDueToday(rows, today) {
  const list = filterCareRows(rows, 'followup', today) || [];
  return list.filter((r) => !!r.followUpAt && r.followUpAt <= today).length;
}

function buildCarePayload(allRows, view, today) {
  const decorated = decorateHistory(allRows);
  const todayRows = filterCareRows(decorated, 'today', today);
  const followupRows = filterCareRows(decorated, 'followup', today);
  const counts = {
    today: todayRows.filter(isTodayActive).length,
    week: filterCareRows(decorated, 'week', today).length,
    // 후속 배지 = 위쪽 메인 건수 (하단 접힌 '등록 거절' 제외)
    followup: followupRows.filter((r) => !isFollowupDeclinedFolded(r, today)).length,
    followupDueToday: followUpDueToday(decorated, today),
  };
  const rows = filterCareRows(decorated, view, today);
  return {
    ok: true,
    view: view,
    today: today,
    count: rows.length,
    counts: counts,
    rows: rows,
    index: buildCareIndex(decorated),
  };
}

/* ───────────────────────── 입력 검증 ───────────────────────── */

function failField(field, message) {
  return { ok: false, field: field, message: message };
}

function checkEnum(field, value, allowed, label) {
  if (typeof value !== 'string') return failField(field, label + ' 값이 올바르지 않습니다.');
  const v = value.trim();
  if (allowed.indexOf(v) < 0) return failField(field, label + ' 은(는) ' + allowed.join(', ') + ' 중 하나여야 합니다.');
  return { ok: true, value: v };
}

function checkText(field, value, max, label, required) {
  if (value == null) value = '';
  if (typeof value !== 'string') return failField(field, label + ' 은(는) 문자열이어야 합니다.');
  const s = cleanText(value);
  if (required && !s) return failField(field, label + ' 을(를) 입력해 주세요.');
  if (charLen(s) > max) return failField(field, label + ' 은(는) ' + max + '자 이하로 입력해 주세요.');
  return { ok: true, value: s };
}

function checkPhone(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return failField('phone', '휴대폰 번호가 올바르지 않습니다.');
  const d = digitsOnly(value);
  if (!PHONE_RE.test(d)) return failField('phone', '휴대폰 번호가 올바르지 않습니다.');
  return { ok: true, value: d };
}

function checkDate(field, value, label, required) {
  if (value == null || value === '') {
    if (required) return failField(field, label + ' 을(를) 입력해 주세요.');
    return { ok: true, value: '' };
  }
  if (typeof value !== 'string') return failField(field, label + ' 이(가) 올바르지 않습니다.');
  const s = value.trim();
  if (required && !s) return failField(field, label + ' 을(를) 입력해 주세요.');
  if (s && !isValidDate(s)) return failField(field, label + ' 은(는) YYYY-MM-DD 형식이어야 합니다.');
  return { ok: true, value: s };
}

function checkTime(value) {
  if (value == null) return { ok: true, value: '' };
  if (typeof value !== 'string') return failField('visitTime', '시간은 HH:MM 형식이어야 합니다.');
  const v = normTime(value);
  if (v === null) return failField('visitTime', '시간은 HH:MM 형식이어야 합니다.');
  return { ok: true, value: v };
}

/**
 * POST save_care 입력 검증.
 *  - id 가 있으면 부분 필드 패치(+ version 필수), 없으면 새 기록(이름·번호·방문날짜 필수).
 *  - enum(kind/source/status/outcome) · memo 길이(300) · 날짜/시간/번호 형식.
 */
function validateCareSave(input) {
  if (!isPlainObject(input)) return failField('body', '요청 본문은 JSON 객체여야 합니다.');
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined;

  let id = '';
  if (has('id') && input.id !== '' && input.id !== null) {
    if (typeof input.id !== 'string' || !ID_RE.test(input.id.trim())) {
      return failField('id', '기록 id 형식이 올바르지 않습니다.');
    }
    id = input.id.trim();
  }

  if (id) {
    const ver = parseIntStrict(input.version);
    if (ver === null || ver < 1) return failField('version', 'version 이 필요합니다.');
    const data = { id: id, version: ver };
    let changed = 0;
    const put = (k, v) => {
      data[k] = v;
      changed++;
    };

    if (has('name')) {
      const r = checkText('name', input.name, NAME_MAX, '이름', true);
      if (!r.ok) return r;
      put('name', r.value);
    }
    if (has('phone')) {
      const r = checkPhone(input.phone);
      if (!r.ok) return r;
      put('phone', r.value);
    }
    if (has('visitDate')) {
      const r = checkDate('visitDate', input.visitDate, '방문 날짜', true);
      if (!r.ok) return r;
      put('visitDate', r.value);
    }
    if (has('visitTime')) {
      const r = checkTime(input.visitTime);
      if (!r.ok) return r;
      put('visitTime', r.value);
    }
    for (const [field, allowed, label] of [
      ['kind', CARE_KINDS, '구분'],
      ['source', CARE_SOURCES, '유입'],
      ['status', CARE_STATUSES, '상태'],
      ['outcome', CARE_OUTCOMES, '결과'],
    ]) {
      if (!has(field)) continue;
      const r = checkEnum(field, field === 'outcome' ? normalizeOutcome(input[field]) : field === 'kind' ? normalizeKind(input[field]) : input[field], allowed, label);
      if (!r.ok) return r;
      put(field, r.value);
    }
    for (const field of ['refId', 'leadKey']) {
      if (!has(field)) continue;
      const r = checkText(field, input[field], REF_MAX, field === 'refId' ? '예약 번호' : '리드 키', false);
      if (!r.ok) return r;
      put(field, r.value);
    }
    // callAt(전화 확인함)은 2026-12-30 제거 — 구 클라이언트가 보내도 에러 없이 무시한다.
    for (const [field, label] of [
      ['sms1At', '문자1 시각'],
      ['sms2At', '문자2 시각'],
    ]) {
      if (!has(field)) continue;
      const r = checkText(field, input[field], TS_MAX, label, false);
      if (!r.ok) return r;
      put(field, r.value);
    }
    if (has('followUpAt')) {
      const r = checkDate('followUpAt', input.followUpAt, '후속 연락일', false);
      if (!r.ok) return r;
      put('followUpAt', r.value);
    }
    if (has('memo')) {
      const r = checkText('memo', input.memo, MEMO_MAX, '메모', false);
      if (!r.ok) return r;
      put('memo', r.value);
    }
    if (has('deletedAt')) {
      if (input.deletedAt !== '') return failField('deletedAt', '삭제는 삭제 버튼으로만 할 수 있습니다.');
      put('deletedAt', '');
    }
    if (has('updatedBy')) {
      const r = checkText('updatedBy', input.updatedBy, UPDATED_BY_MAX, '수정자', false);
      if (!r.ok) return r;
      data.updatedBy = r.value;
    }
    if (changed === 0) {
      // 레거시 callAt 키만 넘어온 패치 → 에러 없이 noop 으로 성공 처리 (현재 행을 돌려준다)
      if (has('callAt')) return { ok: true, noop: true, data: { id: id, version: ver } };
      return failField('body', '변경할 내용이 없습니다.');
    }
    return { ok: true, data: data };
  }

  /* 새 기록 */
  const data = {};
  const nr = checkText('name', input.name, NAME_MAX, '이름', true);
  if (!nr.ok) return nr;
  data.name = nr.value;
  const pr = checkPhone(input.phone);
  if (!pr.ok) return pr;
  data.phone = pr.value;
  const dr = checkDate('visitDate', input.visitDate, '방문 날짜', true);
  if (!dr.ok) return dr;
  data.visitDate = dr.value;
  const tr = checkTime(input.visitTime);
  if (!tr.ok) return tr;
  data.visitTime = tr.value;

  data.kind = '체험';
  if (has('kind') && input.kind !== null && input.kind !== '') {
    const r = checkEnum('kind', normalizeKind(input.kind), CARE_KINDS, '구분');
    if (!r.ok) return r;
    data.kind = r.value;
  }
  data.source = '기타';
  if (has('source') && input.source !== null && input.source !== '') {
    const r = checkEnum('source', input.source, CARE_SOURCES, '유입');
    if (!r.ok) return r;
    data.source = r.value;
  }
  data.status = '예정';
  if (has('status') && input.status !== null && input.status !== '') {
    const r = checkEnum('status', input.status, CARE_STATUSES, '상태');
    if (!r.ok) return r;
    data.status = r.value;
  }
  data.outcome = '미정';
  if (has('outcome') && input.outcome !== null && input.outcome !== '') {
    const r = checkEnum('outcome', normalizeOutcome(input.outcome), CARE_OUTCOMES, '결과');
    if (!r.ok) return r;
    data.outcome = r.value;
  }
  for (const field of ['refId', 'leadKey']) {
    if (!has(field)) continue;
    const r = checkText(field, input[field], REF_MAX, field === 'refId' ? '예약 번호' : '리드 키', false);
    if (!r.ok) return r;
    data[field] = r.value;
  }
  // M5: 1회용 멱등키 clientKey('care_<uuid>') — 21컬럼 스키마를 바꾸지 않고 비어 있는 refId 컬럼에 저장한다.
  if (has('clientKey') && input.clientKey !== null && input.clientKey !== '') {
    if (typeof input.clientKey !== 'string' || !CLIENT_KEY_RE.test(input.clientKey.trim())) {
      return failField('clientKey', '요청 키 형식이 올바르지 않습니다.');
    }
    if (!data.refId) data.refId = input.clientKey.trim();
  }
  // callAt(전화 확인함)은 2026-12-30 제거 — 구 클라이언트가 보내도 에러 없이 무시한다.
  for (const [field, label] of [
    ['sms1At', '문자1 시각'],
    ['sms2At', '문자2 시각'],
  ]) {
    if (!has(field)) continue;
    const r = checkText(field, input[field], TS_MAX, label, false);
    if (!r.ok) return r;
    data[field] = r.value;
  }
  if (has('followUpAt')) {
    const r = checkDate('followUpAt', input.followUpAt, '후속 연락일', false);
    if (!r.ok) return r;
    data.followUpAt = r.value;
  }
  if (has('memo')) {
    const r = checkText('memo', input.memo, MEMO_MAX, '메모', false);
    if (!r.ok) return r;
    data.memo = r.value;
  }
  if (has('updatedBy')) {
    const r = checkText('updatedBy', input.updatedBy, UPDATED_BY_MAX, '수정자', false);
    if (!r.ok) return r;
    data.updatedBy = r.value;
  }
  return { ok: true, data: data };
}

function validateCareDelete(input) {
  if (!isPlainObject(input)) return failField('body', '요청 본문은 JSON 객체여야 합니다.');
  if (typeof input.id !== 'string' || !ID_RE.test(input.id.trim())) {
    return failField('id', '삭제할 기록 id 가 필요합니다.');
  }
  const ver = parseIntStrict(input.version);
  if (ver === null || ver < 1) return failField('version', 'version 이 필요합니다.');
  const data = { id: input.id.trim(), version: ver };
  if (input.updatedBy != null && input.updatedBy !== '') {
    if (typeof input.updatedBy !== 'string') return failField('updatedBy', '수정자 값이 올바르지 않습니다.');
    const s = cleanText(input.updatedBy);
    if (charLen(s) > UPDATED_BY_MAX) return failField('updatedBy', '수정자 은(는) ' + UPDATED_BY_MAX + '자 이하로 입력해 주세요.');
    data.updatedBy = s;
  }
  return { ok: true, data: data };
}

function validateLogin(input) {
  if (!isPlainObject(input)) return failField('body', '요청 본문은 JSON 객체여야 합니다.');
  if (typeof input.pin !== 'string' || !input.pin) return failField('pin', 'PIN 을 입력해 주세요.');
  if (input.pin.length > PIN_MAX_LEN) return failField('pin', 'PIN 이 너무 깁니다.');
  return { ok: true, pin: input.pin };
}

/* ───────────────────────── 요청 본문 ───────────────────────── */

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req && req.body !== undefined && req.body !== null) {
      if (typeof req.body === 'string') {
        if (typeof Buffer !== 'undefined' && Buffer.byteLength(req.body, 'utf8') > MAX_BODY_BYTES) {
          return reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
        }
        return resolve(req.body);
      }
      if (typeof Buffer !== 'undefined' && Buffer.isBuffer(req.body)) {
        if (req.body.length > MAX_BODY_BYTES) return reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
        return resolve(req.body.toString('utf8'));
      }
      let s;
      try {
        s = JSON.stringify(req.body);
      } catch (e) {
        return reject(new ApiError(400, 'bad_request', '요청 본문을 읽을 수 없습니다.'));
      }
      if (s.length > MAX_BODY_BYTES) return reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
      return resolve(s);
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
      chunks.push(typeof c === 'string' ? { toString: () => c, length: c.length } : c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(chunks.map((c) => (typeof c === 'string' ? c : c.toString('utf8'))).join(''));
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(new ApiError(400, 'bad_request', '요청 본문을 읽지 못했습니다.'));
    });
  });
}

/* ───────────────────────── 핸들러 ───────────────────────── */

function sessionFromReq(req, pin, secret) {
  const cookies = parseCookies(headerValue(req, 'cookie'));
  const token = cookies[SESSION_COOKIE] || '';
  const v = verifySessionToken(token, pin, secret);
  return { token: token, ok: !!v.ok, exp: v.exp || 0, reason: v.reason || '' };
}

/** 인증 통과한 요청마다 exp = now + 400일로 다시 서명한 세션 쿠키를 내려 자동 연장한다. */
function renewalCookieHeader(pin, secret, secure, nowMs) {
  const s = createSessionToken(pin, secret, typeof nowMs === 'number' ? nowMs : Date.now());
  return { 'Set-Cookie': buildSessionCookie(s.token, SESSION_TTL_S, secure), exp: s.exp };
}

/** 인증된 요청의 응답에 자동 연장 Set-Cookie 를 미리 달아 둔다 (이후 send 는 다른 헤더만 추가). */
function renewSession(res, pin, secret, secure, nowMs) {
  const r = renewalCookieHeader(pin, secret, secure, nowMs);
  res.setHeader('Set-Cookie', r['Set-Cookie']);
  return r;
}

module.exports = async function handler(req, res) {
  try {
    const method = String((req && req.method) || 'GET').toUpperCase();
    const env = process.env || {};

    // 1) 환경변수 — CARE_PIN · SESSION_SECRET 이 없거나 비면 503 (fail closed · 모든 동작)
    const expectedPin = String(env.CARE_PIN || '');
    if (!expectedPin.trim()) {
      return send(res, 503, {
        ok: false,
        error: 'missing_env',
        message: 'Vercel 환경변수 CARE_PIN 이 설정되지 않았습니다.',
        missing_env: 'CARE_PIN',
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

    if (method !== 'GET' && method !== 'POST') {
      return send(res, 405, { ok: false, error: 'method_not_allowed', message: 'GET, POST 만 지원합니다.' });
    }

    /* ── GET: 목록 (세션 쿠키 필요) ── */
    if (method === 'GET') {
      const sess = sessionFromReq(req, expectedPin, sessionSecret);
      if (!sess.ok) {
        return send(res, 401, { ok: false, error: 'unauthorized', message: '다시 PIN 을 입력해 주세요.' });
      }
      const url = new URL(String((req && req.url) || '/api/care'), 'http://localhost');
      const view = String(url.searchParams.get('view') || 'today').trim().toLowerCase();
      renewSession(res, expectedPin, sessionSecret, !isLocalHost(req), Date.now());
      if (CARE_VIEWS.indexOf(view) < 0) {
        return send(res, 400, { ok: false, error: 'bad_request', field: 'view', message: 'view 는 today, week, followup 중 하나여야 합니다.' });
      }
      const up = await callUpstream(env, { method: 'GET', params: { mode: 'care' } });
      const picked = pickCareList(up);
      const payload = buildCarePayload(picked.rows, view, kstToday());
      if (!picked.exists) payload.exists = false;
      return send(res, 200, payload);
    }

    /* ── POST ── */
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
    const action = String(input.action || '').trim().toLowerCase();
    const secure = !isLocalHost(req);

    /* ── 세션 확인 ── */
    if (action === 'session') {
      const sess = sessionFromReq(req, expectedPin, sessionSecret);
      if (!sess.ok) {
        const extra = sess.token ? { 'Set-Cookie': buildClearCookie(secure) } : undefined;
        return send(res, 200, { ok: true, authenticated: false }, extra);
      }
      renewSession(res, expectedPin, sessionSecret, secure, Date.now());
      return send(res, 200, { ok: true, authenticated: true, exp: sess.exp });
    }

    /* ── 로그아웃 ── */
    if (action === 'logout') {
      return send(res, 200, { ok: true }, { 'Set-Cookie': buildClearCookie(secure) });
    }

    /* ── 로그인 ── */
    if (action === 'login') {
      const ip = clientIp(req);
      if (isLockedOut(ip)) {
        return send(res, 429, { ok: false, error: 'rate_limited', message: 'PIN 시도가 너무 많아요. 잠시 후 다시 시도해 주세요.' });
      }
      const lv = validateLogin(input);
      if (!lv.ok) return send(res, 400, { ok: false, error: 'bad_request', field: lv.field, message: lv.message });
      if (!pinMatches(lv.pin, expectedPin)) {
        const count = noteFail(ip);
        try {
          await sleepFn(failDelayMs(count));
        } catch (e) {
          /* 지연 실패는 무시 */
        }
        return send(res, 401, { ok: false, error: 'unauthorized', message: 'PIN 이 올바르지 않습니다.' });
      }
      clearFails(ip);
      const s = createSessionToken(expectedPin, sessionSecret, Date.now());
      return send(
        res,
        200,
        { ok: true, authenticated: true, exp: s.exp },
        { 'Set-Cookie': buildSessionCookie(s.token, SESSION_TTL_S, secure) }
      );
    }

    /* ── 이 아래는 모두 세션 필요 ── */
    const sess = sessionFromReq(req, expectedPin, sessionSecret);
    if (!sess.ok) {
      return send(res, 401, { ok: false, error: 'unauthorized', message: '다시 PIN 을 입력해 주세요.' });
    }
    // 인증 통과한 모든 요청(읽기·쓰기, 성공·실패 무관)에 400일 쿠키를 새로 발급해 자동 연장한다.
    renewSession(res, expectedPin, sessionSecret, secure, Date.now());

    if (action === 'save_care' || action === 'save') {
      const v = validateCareSave(input);
      if (!v.ok) return send(res, 400, { ok: false, error: 'bad_request', field: v.field, message: v.message });
      if (v.noop) {
        // 레거시 callAt 전용 패치: 저장 없이 현재 행만 돌려준다 (구 클라이언트 400 방지)
        const cur = await callUpstream(env, { method: 'GET', params: { mode: 'care' } });
        const list = pickCareList(cur);
        const row = list.rows.filter((r) => r.id === v.data.id && !r.deletedAt)[0];
        if (!row) return send(res, 404, { ok: false, error: 'not_found', message: '기록을 찾을 수 없습니다. 새로고침해 주세요.' });
        return send(res, 200, { ok: true, created: false, noop: true, mode: 'care', row: row });
      }
      const up = await callUpstream(env, { method: 'POST', body: Object.assign({ action: 'save_care' }, v.data) });
      const out = pickCareSaveResult(up);
      out.mode = 'care';
      return send(res, 200, out);
    }

    if (action === 'delete_care' || action === 'delete') {
      const v = validateCareDelete(input);
      if (!v.ok) return send(res, 400, { ok: false, error: 'bad_request', field: v.field, message: v.message });
      const up = await callUpstream(env, { method: 'POST', body: Object.assign({ action: 'delete_care' }, v.data) });
      const out = pickCareSaveResult(up);
      out.deleted = v.data.id;
      out.mode = 'care';
      return send(res, 200, out);
    }

    return send(res, 400, { ok: false, error: 'bad_request', field: 'action', message: '알 수 없는 action 입니다.' });
  } catch (err) {
    if (err instanceof ApiError) {
      return send(res, err.status, Object.assign({ ok: false, error: err.code, message: err.message }, err.extra || {}));
    }
    // 내부 오류 내용(스택·경로·값)은 밖으로 내보내지 않는다.
    return send(res, 500, { ok: false, error: 'internal_error', message: '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.' });
  }
};

/* 테스트용 내부 함수 노출 (Vercel 런타임에서는 handler 만 쓰인다) */
module.exports._internals = {
  SESSION_COOKIE,
  SESSION_TTL_DAYS,
  SESSION_TTL_S,
  SESSION_TTL_MS,
  SESSION_SECRET_MIN_LEN,
  FAIL_LIMIT_MAX,
  FAIL_WINDOW_MS,
  CARE_VIEWS,
  CARE_KINDS,
  CARE_SOURCES,
  CARE_STATUSES,
  CARE_OUTCOMES,
  NAME_MAX,
  MEMO_MAX,
  REF_MAX,
  kstToday,
  isValidDate,
  addDays,
  normTime,
  digitsOnly,
  parseCookies,
  pinMatches,
  safeEqualStr,
  hmacHex,
  sessionKey,
  createSessionToken,
  verifySessionToken,
  buildSessionCookie,
  buildClearCookie,
  renewalCookieHeader,
  renewSession,
  isLocalHost,
  failDelayMs,
  clientIp,
  resetFailures() {
    failBuckets.clear();
  },
  setSleep(fn) {
    sleepFn = typeof fn === 'function' ? fn : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  },
  validateLogin,
  validateCareSave,
  validateCareDelete,
  pickCareRow,
  pickCareList,
  pickCareSaveResult,
  decorateHistory,
  followupEligible,
  isFollowupDeclinedFolded,
  normalizeOutcome,
  normalizeKind,
  followUpInRange,
  filterCareRows,
  isTodayActive,
  followUpDueToday,
  SESSION_CONTEXT,
  CLIENT_KEY_RE,
  buildCarePayload,
  buildCareIndex,
  cleanText,
};
