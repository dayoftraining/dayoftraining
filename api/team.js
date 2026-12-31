'use strict';

/**
 * /api/team — /team 팀 편성 · /tv 팀 보기 API (Vercel 서버리스 함수 · CJS · 외부 패키지 없음)
 *
 * 저장소는 구글 시트가 아니라 Apps Script PropertiesService 의 단일 레코드 `today_team`(JSON) 이다.
 *   - 필드: date, classTime, teamSize(2|3|4), teams([[이름,...],...]), updatedAt, updatedBy, version
 *   - 만료: 수업 시작 시각(classTime, KST HH:MM) + 50분 — 예) 18:30 → 19:20, 10:00 → 10:50, 11:30 → 12:20,
 *     19:30 → 20:20, 20:30 → 21:20. 저장 시각(updatedAt)과 무관하게 수업이 끝난 시각에 expired:true —
 *     /tv 는 "아직 팀이 없어요" 를 표시한다 (지난 수업 팀 노출 방지).
 *     classTime(=slot) 이 없거나 HH:MM 이 아닌 레거시 레코드만 updatedAt + 90분 으로 폴백한다.
 *   - LockService 8초 + version 낙관적 동시 편집(불일치 → HTTP 409 conflict).
 *   - /api/wod 응답에는 팀 데이터를 절대 섞지 않는다.
 *
 * 인증 — /care 와 완전히 분리된 두 쿠키 (도메인 분리)
 *   1) 쓰기/코치 쿠키 dot_coach_session — /team 쓰기 + /edit 쓰기 공용 (COACH_EDIT_PIN)
 *      서명 키 = HMAC-SHA256(SESSION_SECRET, 'dot-coach-session-v1:' + COACH_EDIT_PIN)
 *   2) TV 읽기 전용 쿠키 dot_team_read — /tv 팀 화면 전용 (TEAM_READ_CODE · 영문+숫자 8자리)
 *      서명 키 = HMAC-SHA256(SESSION_SECRET, 'dot-team-read-v1:' + TEAM_READ_CODE)
 *   두 쿠키 모두: HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=34560000 (400일)
 *     + 인증 통과한 요청마다 exp = now + 400일로 다시 서명해 sliding renewal(자동 연장).
 *   COACH_EDIT_PIN · TEAM_READ_CODE · SESSION_SECRET 중 하나라도 바뀌면 기존 쿠키는 즉시 무효.
 *   /care 의 dot_care_session(CARE_PIN · 'dot-care-session-v1')은 이름도 서명 키도 달라
 *   /team·/edit 의 어떤 쿠키도 서로를 열지 못한다. 읽기 전용 쿠키는 저장(save)에 쓸 수 없다.
 *   코드·PIN 원문은 브라우저 저장소(localStorage 등)에 저장하지 않고 응답·로그에 남기지 않는다.
 *
 * 환경변수 (값은 코드·GitHub에 넣지 않는다 · 하나라도 없으면 503 fail closed)
 *   COACH_EDIT_PIN     (필수) 코치 편집 PIN — /edit 과 공용. Vercel sensitive
 *   TEAM_READ_CODE     (필수) TV 전용 읽기 코드 — 영문+숫자 8자리. Vercel sensitive
 *   SESSION_SECRET     (필수) 쿠키 서명 키 파생용 시크릿 — 랜덤 32자 이상 필수
 *                            (없거나 비면 503 missing_env, 32자 미만이면 503 weak_env)
 *   RECORDS_SCRIPT_URL (필수) 통합 Apps Script 웹 앱 URL (…/exec)
 *   RECORDS_API_SECRET (필수) Apps Script 스크립트 속성 API_SECRET 과 같은 값 (비면 Apps Script 가 fail closed)
 *   GEMINI_API_KEY     (선택) 📷 캡처로 이름 채우기(extract_names) 전용 Gemini API 키 — Vercel sensitive.
 *                            없으면 extract_names 만 503 not_configured (다른 동작은 정상).
 *
 * 요청
 *   POST /api/team?action=login       { pin }                → dot_coach_session (코치 PIN)
 *   POST /api/team?action=read_login  { code }               → dot_team_read (8자리 TV 읽기 코드 · 앞뒤 공백 trim · 대소문자 무시)
 *   POST /api/team?action=session                            → { ok:true, authenticated, coach, read }
 *   POST /api/team?action=logout                             → 두 쿠키 삭제 (POST 만 · GET ?action=logout → 405)
 *   POST /api/team?action=save        { teamSize, teams, classTime, date?, version?, updatedBy? }
 *        → 지정한 (date, classTime) 슬롯에 저장 (다른 시간대 슬롯 유지 · 슬롯별 version · 만료 슬롯 자동 정리)
 *        → 코치 쿠키 필요(읽기 전용 쿠키만 있으면 403 forbidden). version 불일치 → 409 conflict.
 *        → { ok:true, team, duplicates:[…], expired:boolean, expiresAt:ISO|null, slots:{…} }
 *   POST /api/team { action:"delete_slot", classTime, date? }
 *        → 코치 쿠키 필요. 지정한 시간대 슬롯 1개만 삭제 → { ok:true, deleted:boolean, slots:{…} }
 *        → 상류(Apps Script)에는 save_team + deleteSlot:true 로 위임한다 (lead.gs 화이트리스트 미변경)
 *        → 이름에 숫자가 7자리 이상(전화번호 010-1234-5678 · 01012345678 등)이면 400 bad_request.
 *   POST /api/team { action:"load_roster", date:"YYYY-MM-DD", time:"HH:MM" }
 *        → 코치 쿠키 필요(읽기 전용 쿠키만 있으면 403 forbidden · 미인증 401).
 *        → 바디코디 Open API 읽기 전용 GET 두 개(/schedules?type=CLASS + /naver/bookings)를 병렬 호출해
 *          그 날짜·시각(KST HH:MM)의 CLASS 수업 명단 + 확정 네이버 예약(체험)을 합쳐 돌려준다.
 *        → BODYCODI_API_KEY 없으면 503 not_configured · API 오류/시간초과(8초)는 502/504 안전 메시지.
 *        → 응답에는 이름·출결·체험 여부만: { ok:true, found, title, capacity, headcount,
 *          members:[{name, status, isTrial}], fetchedAt }. 전화번호·memberId·bookingId·partnerId 는 절대 내보내지 않는다.
 *   POST /api/team { action:"extract_names", imageBase64, mimeType }
 *        → 코치 쿠키 필요(읽기 전용 쿠키만 있으면 403 forbidden · 미인증 401). Origin 403 bad_origin.
 *        → mimeType ∈ image/jpeg·image/png·image/webp (아니면 400) · 디코딩 이미지 4MB 상한(초과 413 payload_too_large)
 *        → GEMINI_API_KEY 없으면 503 not_configured("캡처 인식 설정이 아직 안 돼 있어요")
 *        → Gemini(gemini-3.5-flash-lite → 429/503/404 시 gemini-3.1-flash-lite 1회 폴백 · 20초 타임아웃 · 헤더 x-goog-api-key)
 *        → 출석 화면 캡처/칠판 사진에서 회원 이름만 추출 → { ok:true, names:[…] } (최대 30명 · 전화번호/숫자/UI 금지어 제거 · 중복 제거)
 *        → 이미지는 로그·DB·시트에 저장하지 않는다. API 원문 오류 바디는 클라이언트에 돌려주지 않는다.
 *   GET  /api/team                                           → 코치 쿠키 또는 TV 읽기 쿠키 필요(없으면 401)
 *        → { ok:true, expired:boolean, expiresAt:ISO|null, team:{…}|null, nextSlot:{…}|null }
 *        → team = expiresAt > now 인 저장 슬롯 중 가장 빠른(오름차순 첫 번째) 슬롯 — 10분 전 제한 없이 바로 표시 (v1.11.0).
 *          19:20 정각(18:30 + 50분)엔 18:30 이 만료돼 19:30 으로 바통 터치 · 21:20 이후 빈 화면(expired:true).
 *        → nextSlot = 활성 슬롯을 뺀 나머지 살아 있는 슬롯 중 가장 빠른 하나의 요약(이름·명단 없음)
 *        → pairs = 최근 56일 같은 팀 동반 횟수 [{ a, b, count }] (count>=2 · 최대 100 · 동명이인 A/B 접미사 제외)
 *          — 코치 쿠키 응답에만 포함한다. TV 읽기 쿠키에는 절대 넣지 않는다 (v1.11.0).
 *        → team = 지금 활성 슬롯(showFrom = 수업 시작 -10분 <= now < expiresAt = 시작 +50분) · 없으면 null.
 *        → nextSlot = 아직 시작 전인 가장 가까운 슬롯 요약 { classDate, classTime, showFrom, expiresAt, teamCount, memberCount }
 *          — 이름·명단은 절대 넣지 않는다.
 *        → slots(만료 전 슬롯 전체 맵 · 다른 시간대 명단 포함)는 코치 쿠키 요청에만 포함한다 (TV 읽기 쿠키에 절대 미노출).
 *        → 만료 기준은 expiresAt <= now (수업 시작 + 50분 · 레거시는 updatedAt + 90분).
 *        → 구형 업스트림(단일 team 레코드 · slots 없음)은 기존 규칙 그대로 호환한다.
 *        → GET 에 action 쿼리(?action=logout 등)가 붙으면 405 — 상태 변경은 POST 로만.
 *   POST 요청은 Origin 헤더가 있으면 Host 와 같은 출처만 허용(다르면 403 bad_origin · Sec-Fetch-Site cross-site 도 거절).
 *   모든 응답: X-Robots-Tag: noindex, nofollow · Cache-Control: no-store · CORS 헤더 없음.
 */

const crypto = require('crypto');

const COACH_COOKIE = 'dot_coach_session';
const COACH_CONTEXT = 'dot-coach-session-v1';
const READ_COOKIE = 'dot_team_read';
const READ_CONTEXT = 'dot-team-read-v1';
const SESSION_VERSION = 'v1';
// 400일 + 접속 시 자동 연장(대표 결정, 2026-12-29) — 브라우저 최대치.
const SESSION_TTL_DAYS = 400;
const SESSION_TTL_S = SESSION_TTL_DAYS * 86400; // 34560000
const SESSION_TTL_MS = SESSION_TTL_S * 1000;

const TEAM_EXPIRY_MS = 90 * 60 * 1000; // 레거시(classTime 없음) 폴백: updatedAt + 90분
const TEAM_SLOT_DURATION_MS = 50 * 60 * 1000; // 수업 시작 시각 + 50분
const TEAM_SHOW_BEFORE_MS = 10 * 60 * 1000; // 수업 시작 10분 전부터 TV/팀 화면에 자동으로 뜬다
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const SLOT_RE = /^([01]\d|2[0-3]):([0-5]\d)$/; // classTime(HH:MM) — normTime 이 0 채움
const TEAM_SIZES = [2, 3, 4];
const MAX_TEAMS = 32;
const MAX_TEAM_MEMBERS = 8;
const MAX_MEMBERS_TOTAL = 80;
const NAME_MAX = 30;
const PHONE_DIGITS_MIN = 7; // 숫자가 이만큼(7자리 이상) 들어간 토큰은 전화번호로 보고 이름 저장을 거절한다
const UPDATED_BY_MAX = 20;
const TS_MAX = 40;
const DATE_MAX = 10;
const CLASS_TIME_MAX = 5;
const READ_CODE_RE = /^[A-Za-z0-9]{8}$/;
const PAIRS_MAX = 100;
const PAIRS_DUPE_SUFFIX_RE = /\s+[A-Z]$/;
const ZONE_MAX = 8; // 팀별 시작 구역 최대 개수
const ZONE_LABEL_MAX = 12; // 구역 이름 최대 글자 수
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const SESSION_SECRET_MIN_LEN = 32;
const PIN_MAX_LEN = 200;
const CODE_MAX_LEN = 32;
const MAX_BODY_BYTES = 16 * 1024;
const UPSTREAM_TIMEOUT_MS = 12000;

// 📷 캡처로 이름 채우기 (extract_names · Gemini 비전) — 이미지는 저장하지 않는다.
const OCR_MAX_BODY_BYTES = 6 * 1024 * 1024; // JSON 본문 상한 (디코딩 4MB + base64 여유)
const OCR_MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 디코딩 이미지 상한 4MB
const OCR_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const OCR_MAX_NAMES = 30;
const GEMINI_MODEL_PRIMARY = 'gemini-3.5-flash-lite';
const GEMINI_MODEL_FALLBACK = 'gemini-3.1-flash-lite';
const GEMINI_TIMEOUT_MS = 20000;
const GEMINI_FALLBACK_STATUSES = [429, 503, 404];

// 바디코디 Open API (읽기 전용 GET 만 · POST /members 금지) — /team 자동 명단(load_roster)
const BODYCODI_BASE_URL = 'https://openapi.bodycodi.com/open-api/v1';
const BODYCODI_TIMEOUT_MS = 8000;
const BODYCODI_PAGE_SIZE = 100;
const BODYCODI_MAX_PAGES = 5;
const ROSTER_MAX_MEMBERS = 80;
const ROSTER_CANCELED = ['CANCELED', 'CANCELLED'];
const ROSTER_ABSENT = ['ABSENT'];
const ROSTER_NAVER_STATUSES = ['CONFIRMED', 'COMPLETED'];
const GEMINI_PROMPT = [
  '이미지에서 수강 회원의 이름만 추출한다.',
  '규칙:',
  '- 출석 화면 캡처·칠판 사진에서 보이는 회원 이름만, 화면 위에서 아래·왼쪽에서 오른쪽 순서로 모두 나열한다.',
  '- 전화번호·날짜·시간·수업명·금액·숫자만 있는 값은 절대 넣지 않는다.',
  '- 배지와 상태 표시(출석, 결석, 예약, 취소, 대기, 무제한, 체험, 드랍인, 남, 여, 코치, 대표 등)와 UI 라벨(명단, 수업 시간, 인원, 이름, 버튼 문구 등)은 모두 무시한다.',
  '- 이름은 화면에 보이는 그대로 적는다. 바꾸거나 성을 떼지 않는다.',
  '- 같은 이름이 여러 번 나오면 한 번만 넣는다. 확실하지 않은 단어는 넣지 않는다.',
  '- 설명 없이 {"names":["민수","지연"]} 형식의 JSON 객체만 응답한다.'
].join('\n');
const OCR_STOPWORDS = [
  '출석', '결석', '예약', '취소', '대기', '무제한', '체험', '드랍인', '남', '여', '코치', '대표',
  '출석완료', '예약완료', '결석완료', '대기중', '확정', '노쇼', '완료', '마감', '취소가능',
  '수업', '수업명', '명단', '이름', '시간', '인원', '정규', '스페셜', '현재',
  '오전', '오후', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일', '일요일',
  '월', '화', '수', '목', '금', '토', '일', 'am', 'pm', 'ok', 'no', 'total', 'name', 'names', 'list'
];
const OCR_STOPWORD_SUBSTRINGS = ['출석', '결석', '예약', '취소', '무제한', '드랍인', '체험', '코치', '대표', '수업', '명단', '대기'];

// 로그인 실패 속도 제한 — IP당 10분에 8회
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
  return new Date((now ? now.getTime() : Date.now()) + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** epoch ms → KST 날짜 YYYY-MM-DD */
function kstDateStr(ms) {
  return new Date((typeof ms === 'number' ? ms : Date.now()) + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** KST YYYY-MM-DD 의 00:00 을 UTC epoch ms 로. 날짜 형식이 틀리면 NaN. */
function kstDateStartMs(dateStr) {
  if (typeof dateStr !== 'string' || !isValidDate(dateStr)) return NaN;
  const p = dateStr.split('-').map(Number);
  return Date.UTC(p[0], p[1] - 1, p[2]) - KST_OFFSET_MS;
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

function cleanText(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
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

function safeEqualStr(provided, expected) {
  const a = sha256(provided);
  const b = sha256(expected);
  return crypto.timingSafeEqual(a, b);
}

function pinMatches(provided, expected) {
  if (!expected) return false;
  return safeEqualStr(provided, expected);
}

function codeMatches(provided, expected) {
  if (!expected) return false;
  return safeEqualStr(String(provided == null ? '' : provided).trim().toUpperCase(), String(expected).trim().toUpperCase());
}

function hmacHex(key, msg) {
  return crypto.createHmac('sha256', String(key)).update(String(msg), 'utf8').digest('hex');
}

function randHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

/** 서명 키 = HMAC-SHA256(SESSION_SECRET, context + ':' + credential) — context 로 도메인을 분리한다. */
function sessionKey(credential, secret, context) {
  return hmacHex(String(secret || ''), String(context || '') + ':' + String(credential || ''));
}

function createSessionToken(credential, secret, context, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const exp = now + SESSION_TTL_MS;
  const nonce = randHex(12);
  const payload = SESSION_VERSION + '.' + exp + '.' + nonce;
  const sig = hmacHex(sessionKey(credential, secret, context), payload);
  return { token: payload + '.' + sig, exp: exp };
}

function verifySessionToken(token, credential, secret, context, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  if (!credential || !secret || typeof token !== 'string' || !token) return { ok: false, reason: 'missing' };
  const parts = token.split('.');
  if (parts.length !== 4) return { ok: false, reason: 'malformed' };
  const [ver, expStr, nonce, sig] = parts;
  if (ver !== SESSION_VERSION) return { ok: false, reason: 'malformed' };
  if (!/^\d{10,16}$/.test(expStr)) return { ok: false, reason: 'malformed' };
  if (!/^[a-f0-9]{16,64}$/.test(nonce)) return { ok: false, reason: 'malformed' };
  if (!/^[a-f0-9]{64}$/.test(sig)) return { ok: false, reason: 'malformed' };
  const expected = hmacHex(sessionKey(credential, secret, context), ver + '.' + expStr + '.' + nonce);
  if (!safeEqualStr(sig, expected)) return { ok: false, reason: 'bad_sig' };
  const exp = Number(expStr);
  if (!isFinite(exp) || exp <= now) return { ok: false, reason: 'expired' };
  return { ok: true, exp: exp };
}

function buildCookie(name, token, maxAgeSec, secure) {
  return (
    name +
    '=' +
    token +
    '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
    Math.floor(maxAgeSec) +
    (secure ? '; Secure' : '')
  );
}

function buildSessionCookie(name, token, maxAgeSec, secure) {
  return buildCookie(name, token, maxAgeSec, secure);
}

function buildClearCookie(name, secure) {
  return (
    name + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT' + (secure ? '; Secure' : '')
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

function failKey(ip, kind) {
  return String(ip) + '|' + String(kind);
}

function isLockedOut(ip, kind, now) {
  const t = typeof now === 'number' ? now : Date.now();
  const b = failBuckets.get(failKey(ip, kind));
  if (!b) return false;
  if (t - b.start >= FAIL_WINDOW_MS) {
    failBuckets.delete(failKey(ip, kind));
    return false;
  }
  return b.count >= FAIL_LIMIT_MAX;
}

function noteFail(ip, kind, now) {
  const t = typeof now === 'number' ? now : Date.now();
  if (failBuckets.size > 5000) failBuckets.clear();
  const key = failKey(ip, kind);
  const b = failBuckets.get(key);
  if (!b || t - b.start >= FAIL_WINDOW_MS) {
    failBuckets.set(key, { start: t, count: 1 });
    return 1;
  }
  b.count += 1;
  return b.count;
}

function clearFails(ip, kind) {
  failBuckets.delete(failKey(ip, kind));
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
      '팀 저장소에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'
    );
  }

  let text = '';
  try {
    text = await res.text();
  } catch (e) {
    text = '';
  }

  if (!res.ok) {
    throw new ApiError(502, 'upstream_http', '팀 저장소 응답 오류 ' + res.status + ' 입니다.');
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new ApiError(
      502,
      'upstream_not_json',
      '팀 저장소 응답을 읽지 못했습니다. 잠시 후 다시 시도해 주세요.'
    );
  }

  if (!isPlainObject(json)) {
    throw new ApiError(502, 'upstream_bad_json', '팀 저장소 응답 형식이 올바르지 않습니다.');
  }

  if (json.ok === false) {
    const code = String(json.error || 'upstream_error');
    const msg = cleanText(json.message || '').slice(0, 200);
    if (code === 'conflict') {
      throw new ApiError(409, 'conflict', '다른 기기에서 먼저 바꿨어요. 새로고침 후 다시 시도해 주세요.');
    }
    if (code === 'bad_request') throw new ApiError(400, 'bad_request', msg || '요청 값이 올바르지 않습니다.');
    if (code === 'not_found') throw new ApiError(404, 'not_found', msg || '팀을 찾을 수 없습니다. 새로고침해 주세요.');
    if (code === 'busy') throw new ApiError(503, 'busy', '저장소가 잠시 바쁩니다. 잠시 후 다시 시도해 주세요.');
    if (code === 'too_large') throw new ApiError(413, 'too_large', msg || '팀 저장 공간이 거의 찼어요. 지난 시간대 저장분을 삭제한 뒤 다시 시도해 주세요.');
    if (code === 'unauthorized') {
      throw new ApiError(502, 'upstream_unauthorized', '팀 저장소 인증에 실패했습니다. API_SECRET 설정을 확인해 주세요.');
    }
    throw new ApiError(502, 'upstream_error', msg || '팀 저장소가 오류를 반환했습니다.');
  }

  return json;
}

/* ───────────────────────── 팀 레코드 정리 · 검증 ───────────────────────── */

function failField(field, message) {
  return { ok: false, field: field, message: message };
}

function strField(v, max) {
  const s = cleanText(v);
  return max && charLen(s) > max ? Array.from(s).slice(0, max).join('') : s;
}

/** 이름에 숫자가 7자리 이상 들어가면(전화번호 010-1234-5678 · 01012345678 등) true. 구분 기호(- · 공백 · 괄호)는 빼고 센다. */
function looksLikePhone(value) {
  const digits = String(value == null ? '' : value).replace(/[^0-9]/g, '');
  return digits.length >= PHONE_DIGITS_MIN;
}

/* ───────────────────────── 📷 캡처로 이름 채우기 (Gemini 비전 · 저장 없음) ───────────────────────── */

/** base64 문자열이 담고 있는 원래 바이트 수 (Buffer 없이도 동작). */
function base64DecodedByteLength(b64) {
  var s = String(b64 == null ? '' : b64);
  var pad = 0;
  if (s.slice(-2) === '==') pad = 2;
  else if (s.slice(-1) === '=') pad = 1;
  return Math.floor((s.length * 3) / 4) - pad;
}

/** extract_names 입력 검증: mimeType 허용 목록 · imageBase64 비어 있지 않고 · 디코딩 4MB 이하. */
function validateExtractNamesInput(input) {
  if (!isPlainObject(input)) return { ok: false, status: 400, field: 'body', message: '요청 본문은 JSON 객체여야 합니다.' };
  const mimeType = String(input.mimeType == null ? '' : input.mimeType).trim().toLowerCase();
  if (OCR_MIME_TYPES.indexOf(mimeType) < 0) {
    return { ok: false, status: 400, field: 'mimeType', message: '지원하지 않는 이미지 형식입니다. (JPEG · PNG · WebP)' };
  }
  let b64 = typeof input.imageBase64 === 'string' ? input.imageBase64.trim() : '';
  if (!b64) return { ok: false, status: 400, field: 'imageBase64', message: '이미지가 비어 있습니다.' };
  const dataUrl = /^data:[^;,]+;base64,(.*)$/i.exec(b64);
  if (dataUrl) b64 = dataUrl[1];
  b64 = b64.replace(/\s+/g, '');
  if (!b64 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+\/]+={0,2}$/.test(b64)) {
    return { ok: false, status: 400, field: 'imageBase64', message: '이미지 데이터가 올바르지 않습니다.' };
  }
  const bytes = base64DecodedByteLength(b64);
  if (bytes <= 0) return { ok: false, status: 400, field: 'imageBase64', message: '이미지가 비어 있습니다.' };
  if (bytes > OCR_MAX_IMAGE_BYTES) {
    return { ok: false, status: 413, error: 'payload_too_large', field: 'imageBase64', message: '이미지가 너무 큽니다. (최대 4MB)' };
  }
  return { ok: true, mimeType: mimeType, imageBase64: b64, byteLength: bytes };
}

/** Gemini 응답의 이름 목록을 방어적으로 정리: trim · 빈 값/숫자/전화번호/UI 금지어 제거 · 중복 제거 · 최대 30명. */
function sanitizeExtractedNames(raw) {
  var list = [];
  if (Array.isArray(raw)) list = raw;
  else if (isPlainObject(raw) && Array.isArray(raw.names)) list = raw.names;
  else return [];
  const out = [];
  const seen = {};
  for (let i = 0; i < list.length && out.length < OCR_MAX_NAMES; i++) {
    const v = list[i];
    if (typeof v !== 'string') continue;
    let s = cleanText(v).replace(/^[\s•·\-*‧]+/, '').replace(/^\d+[.)]\s*/, '').replace(/^['"“”‘’]+|['"“”‘’]+$/g, '').trim();
    if (!s) continue;
    if (charLen(s) > NAME_MAX) continue;
    if (looksLikePhone(s)) continue; // 숫자 7자리 이상 (전화번호) — M4 저장 거절과 같은 함수
    if (/\d/.test(s)) continue; // 숫자가 섞인 값 (시각 18:30 · 날짜 · 금액 3,000원 · 번호)
    if (/^[\s.,:/()+\-]+$/.test(s)) continue; // 기호만 있는 값
    const key = s.replace(/\s+/g, '').toLowerCase();
    if (OCR_STOPWORDS.indexOf(key) >= 0) continue;
    let blocked = false;
    for (let k = 0; k < OCR_STOPWORD_SUBSTRINGS.length; k++) {
      if (key.indexOf(OCR_STOPWORD_SUBSTRINGS[k]) >= 0) { blocked = true; break; }
    }
    if (blocked) continue;
    if (seen[key]) continue;
    seen[key] = true;
    out.push(s);
  }
  return out;
}

/** Gemini generateContent 1회 호출 (헤더 x-goog-api-key — 키를 URL 쿼리에 넣지 않는다). 원문 바디는 밖으로 내보내지 않는다. */
async function callGeminiGenerate(apiKey, model, mimeType, imageBase64) {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent';
  const payload = {
    contents: [{
      role: 'user',
      parts: [
        { text: GEMINI_PROMPT },
        { inlineData: { mimeType: mimeType, data: imageBase64 } }
      ]
    }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0, maxOutputTokens: 1024 }
  };
  let res;
  try {
    res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(payload)
    }, GEMINI_TIMEOUT_MS);
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
    if (aborted) throw new ApiError(504, 'gemini_timeout', '이미지 인식이 오래 걸려요. 잠시 후 다시 시도해 주세요.');
    throw new ApiError(502, 'gemini_unreachable', '이미지 인식을 사용할 수 없어요. 잠시 후 다시 시도해 주세요.');
  }
  let text = '';
  try { text = await res.text(); } catch (e) { text = ''; }
  return { status: Number(res.status) || 0, ok: !!res.ok, text: text };
}

/** 1순위 gemini-3.5-flash-lite → 429/503/404 면 gemini-3.1-flash-lite 1회 폴백. */
async function extractNamesFromImage(apiKey, mimeType, imageBase64) {
  const models = [GEMINI_MODEL_PRIMARY, GEMINI_MODEL_FALLBACK];
  for (let i = 0; i < models.length; i++) {
    const r = await callGeminiGenerate(apiKey, models[i], mimeType, imageBase64);
    if (r.ok) {
      let json = null;
      try { json = JSON.parse(r.text); } catch (e) { json = null; }
      let outText = '';
      const cand = json && Array.isArray(json.candidates) ? json.candidates[0] : null;
      const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
      for (let p = 0; p < parts.length; p++) {
        if (parts[p] && typeof parts[p].text === 'string') outText += parts[p].text;
      }
      let parsed = null;
      try { parsed = JSON.parse(outText); } catch (e) { parsed = null; }
      return sanitizeExtractedNames(parsed);
    }
    if (GEMINI_FALLBACK_STATUSES.indexOf(r.status) < 0 || i === models.length - 1) break;
  }
  throw new ApiError(502, 'gemini_error', '이미지에서 이름을 읽지 못했어요. 잠시 후 다시 시도해 주세요.');
}

/* ───────────────────────── 바디코디 자동 명단 (load_roster · 읽기 전용 GET) ───────────────────────── */

function validateLoadRosterInput(input) {
  if (!isPlainObject(input)) return { ok: false, field: 'body', message: '요청 본문은 JSON 객체여야 합니다.' };
  const date = String(input.date == null ? '' : input.date).trim();
  if (!isValidDate(date)) return { ok: false, field: 'date', message: '날짜는 YYYY-MM-DD 형식이어야 합니다.' };
  const time = normTime(input.time);
  if (!time) return { ok: false, field: 'time', message: '시간은 HH:MM 형식이어야 합니다.' };
  return { ok: true, date: date, time: time };
}

/** ISO 일시 → KST 기준 { date:'YYYY-MM-DD', hm:'HH:MM' } */
function kstDateHmFromIso(iso) {
  const ms = Date.parse(String(iso == null ? '' : iso));
  if (!isFinite(ms)) return null;
  const d = new Date(ms + KST_OFFSET_MS);
  const p2 = (n) => ('0' + n).slice(-2);
  return {
    date: d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()),
    hm: p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()),
  };
}

/** 바디코디 GET 1회 — Authorization: Bearer 헤더(키를 URL 에 넣지 않는다) · 8초 타임아웃 · 원문 바디는 내보내지 않는다. */
async function bodycodiGet(apiKey, path, params) {
  const url = new URL(BODYCODI_BASE_URL + path);
  Object.keys(params || {}).forEach((k) => {
    const v = params[k];
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  });
  let res;
  try {
    res = await fetchWithTimeout(url.toString(), {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
    }, BODYCODI_TIMEOUT_MS);
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
    if (aborted) throw new ApiError(504, 'bodycodi_timeout', '바디코디 명단을 불러오다 시간이 초과됐어요. 잠시 후 다시 시도해 주세요.');
    throw new ApiError(502, 'bodycodi_unreachable', '바디코디에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  let text = '';
  try { text = await res.text(); } catch (e) { text = ''; }
  if (!res.ok) {
    const code = res.status === 401 || res.status === 403 ? 'bodycodi_auth' : 'bodycodi_http';
    throw new ApiError(502, code, '바디코디 명단을 불러오지 못했어요 (' + Number(res.status) + '). 잠시 후 다시 시도해 주세요.');
  }
  let json = null;
  try { json = JSON.parse(text); } catch (e) { json = null; }
  if (!isPlainObject(json) || !Array.isArray(json.data)) {
    throw new ApiError(502, 'bodycodi_bad_json', '바디코디 명단 응답을 읽지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  return json;
}

/** hasMore 를 따라 페이지를 이어 받는다 (하루치라 보통 1페이지 · 최대 BODYCODI_MAX_PAGES). */
async function bodycodiListAll(apiKey, path, params) {
  const out = [];
  for (let page = 1; page <= BODYCODI_MAX_PAGES; page++) {
    const json = await bodycodiGet(apiKey, path, Object.assign({}, params, { page: page, size: BODYCODI_PAGE_SIZE }));
    for (let i = 0; i < json.data.length; i++) {
      if (isPlainObject(json.data[i])) out.push(json.data[i]);
    }
    if (json.hasMore !== true) break;
  }
  return out;
}

/**
 * /schedules(CLASS) + /naver/bookings 원본에서 대상 수업 하나를 골라 명단을 만든다 — 순수 함수(테스트용).
 *  · attendees: status CANCELED/CANCELLED · ABSENT 제외 · 이름만 · isTrial:false
 *  · 네이버 예약: status CONFIRMED/COMPLETED + 같은 scheduleId · attendanceStatus CANCELED/CANCELLED·ABSENT 제외
 *    → 회원 명단에 같은 이름이 있으면 건너뛰고 나머지는 isTrial:true
 *  · absentExcluded: 결석(ABSENT)으로 뺀 인원 수
 *  · headcount > 1 이면 첫 이름은 그대로, 나머지는 '이름 외 N명' 으로 채운다 (팀 편성 인원 수를 맞추기 위해)
 */
function buildRosterFromBodycodi(schedules, bookings, date, time, fetchedAt) {
  const list = Array.isArray(schedules) ? schedules : [];
  let match = null;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!isPlainObject(s) || String(s.type || '') !== 'CLASS') continue;
    const dt = kstDateHmFromIso(s.startAt);
    if (!dt || dt.date !== date || dt.hm !== time) continue;
    if (match === null) { match = s; continue; }
    // 같은 시각에 수업이 여러 개면 인원이 많은 쪽을 고른다
    if ((parseIntStrict(s.attendeeCount) || 0) > (parseIntStrict(match.attendeeCount) || 0)) match = s;
  }
  const fetched = fetchedAt || new Date().toISOString();
  if (!match) {
    return { ok: true, found: false, title: '', capacity: null, headcount: 0, members: [], absentExcluded: 0, fetchedAt: fetched };
  }
  const members = [];
  const seen = {};
  let absentExcluded = 0;
  const attendees = Array.isArray(match.attendees) ? match.attendees : [];
  for (let i = 0; i < attendees.length && members.length < ROSTER_MAX_MEMBERS; i++) {
    const a = attendees[i];
    if (!isPlainObject(a)) continue;
    const status = String(a.status == null ? '' : a.status).trim().toUpperCase();
    if (ROSTER_CANCELED.indexOf(status) >= 0) continue;
    const name = strField(a.name, NAME_MAX);
    if (!name) continue;
    if (ROSTER_ABSENT.indexOf(status) >= 0) {
      seen[name] = true;
      absentExcluded++;
      continue;
    }
    members.push({ name: name, status: status || 'RESERVED', isTrial: false });
    seen[name] = true;
  }
  const sid = String(match.scheduleId == null ? '' : match.scheduleId);
  const bList = Array.isArray(bookings) ? bookings : [];
  for (let i = 0; i < bList.length && members.length < ROSTER_MAX_MEMBERS; i++) {
    const b = bList[i];
    if (!isPlainObject(b)) continue;
    if (ROSTER_NAVER_STATUSES.indexOf(String(b.status == null ? '' : b.status).trim().toUpperCase()) < 0) continue;
    if (String(b.scheduleId == null ? '' : b.scheduleId) !== sid) continue;
    const name = strField(b.customerName, NAME_MAX);
    if (!name) continue;
    if (seen[name]) continue;
    const att = String(b.attendanceStatus == null ? '' : b.attendanceStatus).trim().toUpperCase();
    if (ROSTER_CANCELED.indexOf(att) >= 0) continue;
    if (ROSTER_ABSENT.indexOf(att) >= 0) {
      seen[name] = true;
      absentExcluded++;
      continue;
    }
    seen[name] = true;
    const status = att || 'RESERVED';
    members.push({ name: name, status: status, isTrial: true });
    const hc = Math.max(1, Math.min(ROSTER_MAX_MEMBERS - members.length + 1, parseIntStrict(b.headcount) || 1));
    for (let k = 2; k <= hc && members.length < ROSTER_MAX_MEMBERS; k++) {
      const extra = strField(name + ' 외 ' + (k - 1) + '명', NAME_MAX);
      if (!extra || seen[extra]) continue;
      seen[extra] = true;
      members.push({ name: extra, status: status, isTrial: true });
    }
  }
  const cap = parseIntStrict(match.capacity);
  return {
    ok: true,
    found: true,
    title: strField(match.title, 100),
    capacity: cap == null ? null : cap,
    headcount: members.length,
    members: members,
    absentExcluded: absentExcluded,
    fetchedAt: fetched,
  };
}

async function fetchBodycodiRoster(apiKey, date, time) {
  const [schedules, bookings] = await Promise.all([
    bodycodiListAll(apiKey, '/schedules', { from: date, to: date, type: 'CLASS' }),
    bodycodiListAll(apiKey, '/naver/bookings', { from: date, to: date, dateType: 'SCHEDULE' }),
  ]);
  return buildRosterFromBodycodi(schedules, bookings, date, time, new Date().toISOString());
}

/** 업스트림 pairs 정리 — { a, b, count>=2 } 만, 동명이인 접미사 제외, 최댓값 100쌍. */
function normalizePairs(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (let i = 0; i < raw.length && out.length < PAIRS_MAX; i++) {
    const p = raw[i];
    if (!isPlainObject(p)) continue;
    const a = strField(p.a, NAME_MAX);
    const b = strField(p.b, NAME_MAX);
    const count = parseIntStrict(p.count);
    if (!a || !b || a === b || count == null || count < 2) continue;
    if (PAIRS_DUPE_SUFFIX_RE.test(a) || PAIRS_DUPE_SUFFIX_RE.test(b)) continue;
    out.push({ a: a, b: b, count: count });
  }
  return out;
}

function cleanNameList(rawTeams) {
  if (!Array.isArray(rawTeams)) return [];
  const out = [];
  for (let i = 0; i < rawTeams.length; i++) {
    const t = rawTeams[i];
    if (!Array.isArray(t)) continue;
    const names = [];
    for (let j = 0; j < t.length; j++) {
      const s = strField(t[j], NAME_MAX);
      if (s) names.push(s);
    }
    out.push(names);
  }
  return out;
}

/** Apps Script 응답의 team 레코드를 정해진 모양으로 추린다. 형식이 잘못되면 null. */
function pickTeamRecord(raw) {
  if (!isPlainObject(raw)) return null;
  const teamSize = parseIntStrict(raw.teamSize);
  if (teamSize === null || TEAM_SIZES.indexOf(teamSize) < 0) return null;
  if (!Array.isArray(raw.teams)) return null;
  const teams = cleanNameList(raw.teams);
  if (!teams.length) return null;
  const total = teams.reduce((a, t) => a + t.length, 0);
  if (!total) return null;
  const version = parseIntStrict(raw.version);
  const ct = normTime(raw.classTime);
  return {
    date: strField(raw.date, DATE_MAX),
    classTime: ct === null ? '' : ct,
    teamSize: teamSize,
    teams: teams,
    updatedAt: strField(raw.updatedAt, TS_MAX),
    updatedBy: strField(raw.updatedBy, UPDATED_BY_MAX),
    version: version == null ? 0 : version,
  };
}

/**
 * 팀 레코드의 만료 시각(UTC epoch ms).
 *   · 수업 슬롯(classTime, KST HH:MM)이 있으면: 그 날짜(date, 없으면 updatedAt 의 KST 날짜) 시작 시각 + 50분
 *   · 슬롯이 없거나 형식이 잘못된 레거시 레코드: updatedAt + 90분
 *   · 판단할 수 없으면 NaN
 * classTime 이 이 레코드의 slot 이다(구 호출처가 slot 이라는 이름으로 보낸 경우도 같은 값으로 본다).
 */
function computeTeamExpiryMs(record) {
  if (!record || typeof record !== 'object') return NaN;
  const rawSlot = record.classTime != null && record.classTime !== '' ? record.classTime : record.slot;
  const slot = typeof rawSlot === 'string' ? rawSlot.trim() : '';
  const m = SLOT_RE.exec(slot);
  const updatedMs = Date.parse(String(record.updatedAt || ''));
  if (m) {
    const rawDate = String(record.date == null ? '' : record.date).trim();
    const baseDate = isValidDate(rawDate) ? rawDate : isFinite(updatedMs) ? kstDateStr(updatedMs) : '';
    const dayStart = kstDateStartMs(baseDate);
    if (isFinite(dayStart)) {
      return dayStart + (Number(m[1]) * 60 + Number(m[2])) * 60000 + TEAM_SLOT_DURATION_MS;
    }
  }
  if (isFinite(updatedMs)) return updatedMs + TEAM_EXPIRY_MS;
  return NaN;
}

/** 만료 시각 ISO 문자열. 계산할 수 없으면 null. */
function teamExpiresAtIso(record) {
  const ms = computeTeamExpiryMs(record);
  return isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** expiresAt <= now 이면 만료. 레코드가 없거나 시각을 읽을 수 없어도 만료로 본다. */
function computeExpired(team, nowMs) {
  if (!team || typeof team !== 'object') return true;
  const exp = computeTeamExpiryMs(team);
  if (!isFinite(exp)) return true;
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  return now >= exp;
}

/** KST 'YYYY-MM-DD' + 'HH:MM' 수업 시작 epoch ms. 형식이 틀리면 NaN. */
function classStartMs(classDate, classTime) {
  if (!isValidDate(String(classDate || ''))) return NaN;
  const m = SLOT_RE.exec(String(classTime || ''));
  if (!m) return NaN;
  return kstDateStartMs(String(classDate)) + (Number(m[1]) * 60 + Number(m[2])) * 60000;
}

/** 슬롯 키 — KST "YYYY-MM-DD HH:mm". */
function slotKeyOf(classDate, classTime) {
  return String(classDate || '') + ' ' + String(classTime || '');
}

/**
 * 시간대별 슬롯 레코드 1개를 공개 모양으로 정리한다. 형식이 깨졌으면 null.
 *   · classDate/classTime 이 있으면 showFrom = 시작 -10분 · expiresAt = 시작 +50분
 *   · 서버가 보낸 showFrom/expiresAt(ISO) 이 있으면 그 값을 우선한다
 *   · classTime 이 없는 레거시 레코드는 저장 즉시(updatedAt) 표시 · updatedAt + 90분 만료
 */
function pickSlotRecord(raw, fallbackKey) {
  const base = pickTeamRecord(raw);
  if (!base) return null;
  const rawDate = raw.classDate != null && raw.classDate !== '' ? raw.classDate : raw.date;
  let classDate = strField(rawDate, DATE_MAX);
  if (!isValidDate(classDate)) classDate = '';
  const classTime = base.classTime;
  const start = classDate && classTime ? classStartMs(classDate, classTime) : NaN;
  const rawShowMs = typeof raw.showFrom === 'string' ? Date.parse(raw.showFrom) : NaN;
  const rawExpMs = typeof raw.expiresAt === 'string' ? Date.parse(raw.expiresAt) : NaN;
  let showMs = NaN;
  let expMs = NaN;
  if (isFinite(start)) {
    showMs = start - TEAM_SHOW_BEFORE_MS;
    expMs = start + TEAM_SLOT_DURATION_MS;
  }
  if (isFinite(rawExpMs)) expMs = rawExpMs;
  if (isFinite(rawShowMs)) showMs = rawShowMs;
  if (!isFinite(expMs)) {
    const legacyExp = computeTeamExpiryMs(raw);
    if (isFinite(legacyExp)) expMs = legacyExp;
  }
  if (!isFinite(expMs)) return null;
  if (!isFinite(showMs)) {
    const upMs = Date.parse(base.updatedAt || '');
    showMs = isFinite(upMs) ? upMs : (isFinite(start) ? start - TEAM_SHOW_BEFORE_MS : expMs - TEAM_EXPIRY_MS);
  }
  const key = typeof fallbackKey === 'string' && fallbackKey ? fallbackKey : slotKeyOf(classDate || base.date, classTime || '00:00');
  let roster = [];
  if (Array.isArray(raw.roster)) {
    roster = raw.roster.map((n) => strField(n, NAME_MAX)).filter(Boolean);
  }
  if (!roster.length) {
    base.teams.forEach((t) => { (t || []).forEach((n) => roster.push(n)); });
  }
  const out = {
    key: key,
    classDate: classDate,
    classTime: classTime,
    date: classDate,
    teamSize: base.teamSize,
    teams: base.teams,
    roster: roster,
    updatedAt: base.updatedAt,
    updatedBy: base.updatedBy,
    showFrom: new Date(showMs).toISOString(),
    expiresAt: new Date(expMs).toISOString(),
    version: base.version,
  };
  // 팀별 시작 구역(v1.13.0) — 옛 슬롯에는 없으므로 있을 때만 싣는다 (하위호환)
  const zones = normalizeStoredZones(raw.zones, base.teams.length);
  if (zones) out.zones = zones;
  return out;
}

/** 슬롯에서 클라이언트에 보여 줄 팀 객체(레거시 team 모양 + classDate/roster/showFrom/expiresAt + zones). */
function teamFromSlot(slot) {
  if (!slot) return null;
  const out = {
    date: slot.classDate,
    classDate: slot.classDate,
    classTime: slot.classTime,
    teamSize: slot.teamSize,
    teams: slot.teams,
    roster: slot.roster,
    updatedAt: slot.updatedAt,
    updatedBy: slot.updatedBy,
    showFrom: slot.showFrom,
    expiresAt: slot.expiresAt,
    version: slot.version,
  };
  if (slot.zones) out.zones = slot.zones;
  return out;
}

/** 공개 슬롯 객체(slots 맵 값) — 코치 전용으로만 내려간다. */
function publicSlot(slot) {
  return teamFromSlot(slot);
}

/** 업스트림 slots 맵에서 만료되지 않은 슬롯만 골라 { key: slot } 로 정리한다. */
function normalizeLiveSlots(rawSlots, nowMs) {
  const out = {};
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  if (!isPlainObject(rawSlots)) return out;
  Object.keys(rawSlots).forEach((k) => {
    const s = pickSlotRecord(rawSlots[k], k);
    if (!s) return;
    if (!(Date.parse(s.expiresAt) > now)) return; // expiresAt <= now → 만료 정리
    out[s.key] = s;
  });
  return out;
}

/** 업스트림 slots 맵에서 만료된 슬롯까지 모두 보존한다 (코치 과거 수업 슬롯 복원용). */
function normalizeAllSlots(rawSlots) {
  const out = {};
  if (!isPlainObject(rawSlots)) return out;
  Object.keys(rawSlots).forEach((k) => {
    const s = pickSlotRecord(rawSlots[k], k);
    if (s) out[s.key] = s;
  });
  return out;
}

/** expiresAt > now 인 저장 슬롯 중 가장 빠른(오름차순 첫 번째) 활성 슬롯. 없으면 null. (v1.11.0: 10분 전 제한 제거) */
function pickActiveSlot(slots, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  let active = null;
  let bestExp = Infinity;
  let bestShow = Infinity;
  Object.keys(slots || {}).forEach((k) => {
    const s = slots[k];
    const exp = Date.parse(s.expiresAt);
    const show = Date.parse(s.showFrom);
    if (!isFinite(exp) || !(exp > now)) return;
    if (exp < bestExp || (exp === bestExp && isFinite(show) && show < bestShow)) {
      active = s;
      bestExp = exp;
      bestShow = isFinite(show) ? show : Infinity;
    }
  });
  return active;
}

/** 다음 타임 — 활성(가장 이른) 슬롯을 뺀 나머지 살아 있는 슬롯 중 가장 빠른 것. 없으면 null. */
function pickNextSlot(slots, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const live = [];
  Object.keys(slots || {}).forEach((k) => {
    const s = slots[k];
    const exp = Date.parse(s.expiresAt);
    if (isFinite(exp) && exp > now) live.push(s);
  });
  live.sort((a, b) => {
    const ea = Date.parse(a.expiresAt), eb = Date.parse(b.expiresAt);
    if (ea !== eb) return ea - eb;
    const sa = Date.parse(a.showFrom), sb = Date.parse(b.showFrom);
    return (isFinite(sa) ? sa : 0) - (isFinite(sb) ? sb : 0);
  });
  return live.length > 1 ? live[1] : null;
}

/** nextSlot 요약 — 이름·명단 절대 제외, 시간과 인원 수만. */
function nextSlotSummary(slot) {
  if (!slot) return null;
  const teams = Array.isArray(slot.teams) ? slot.teams : [];
  let memberCount = 0;
  teams.forEach((t) => { memberCount += (t || []).length; });
  return {
    classDate: slot.classDate,
    classTime: slot.classTime,
    showFrom: slot.showFrom,
    expiresAt: slot.expiresAt,
    teamCount: teams.length,
    memberCount: memberCount,
  };
}

/* ───────────────────────── 팀별 시작 구역 (zones) ───────────────────────── */

/** 구역 이름 정리 — 제어문자·HTML 특수문자(<>&) 제거 · 공백 정리. */
function cleanZoneLabel(raw) {
  let s = cleanText(raw);
  if (!s) return '';
  s = s.replace(/[<>&\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return s;
}

/** 구역 번호 문자열 '1'..'8' (아니면 ''). */
function normalizeZoneId(v) {
  const s = String(v == null ? '' : v).trim();
  return /^[1-8]$/.test(s) ? s : '';
}

/**
 * POST action=save 입력의 zones 검증·정규화.
 *   { enabled: boolean, count: 1..8, labels: { "1": "로잉" }, assign: ["1", "2", "", ...] }
 *   · assign 길이는 저장될 팀 수(teamCount)에 맞춘다 (모자라면 "" · 넘치면 자른다)
 *   · assign 값은 1..count 안의 구역 번호만 · 같은 구역에 여러 팀을 배정할 수 있다 (중복 허용)
 *   · labels 는 count 안의 구역만 · 기본 숫자와 같으면 저장하지 않는다 · 12자 이하 · 전화번호 거절
 *   · 입력이 없으면 null · 아무 설정도 없으면 null (슬롯에 zones 키를 남기지 않는다)
 */
function validateZones(raw, teamCount) {
  if (raw == null) return { ok: true, zones: null };
  if (!isPlainObject(raw)) return failField('zones', '시작 구역 형식이 올바르지 않습니다.');
  const count = parseIntStrict(raw.count);
  if (count === null || count < 1 || count > ZONE_MAX) {
    return failField('zones', '시작 구역은 1개부터 ' + ZONE_MAX + '개까지 정할 수 있어요.');
  }
  if (raw.enabled != null && typeof raw.enabled !== 'boolean') return failField('zones', '시작 구역 설정이 올바르지 않습니다.');
  const enabled = raw.enabled === true;
  const labelsRaw = raw.labels == null ? {} : raw.labels;
  if (!isPlainObject(labelsRaw)) return failField('zones', '구역 이름 형식이 올바르지 않습니다.');
  const labels = {};
  const labelKeys = Object.keys(labelsRaw);
  for (let i = 0; i < labelKeys.length; i++) {
    const rawKey = String(labelKeys[i]).trim();
    const id = normalizeZoneId(rawKey);
    if (!id) {
      if (/^\d+$/.test(rawKey)) continue; // 범위 밖 구역 번호 이름은 버린다
      return failField('zones', '구역 번호가 올바르지 않습니다.');
    }
    if (Number(id) > count) continue; // 없는 구역 이름은 버린다
    if (typeof labelsRaw[labelKeys[i]] !== 'string') return failField('zones', '구역 이름은 문자열이어야 합니다.');
    const s = cleanZoneLabel(labelsRaw[labelKeys[i]]);
    if (!s || s === id) continue; // 비었거나 기본 숫자면 저장하지 않는다
    if (looksLikePhone(s)) return failField('zones', '전화번호처럼 숫자가 7자리 이상인 값은 구역 이름으로 저장할 수 없어요.');
    if (charLen(s) > ZONE_LABEL_MAX) return failField('zones', '구역 이름은 ' + ZONE_LABEL_MAX + '자 이하로 입력해 주세요.');
    labels[id] = s;
  }
  const assignRaw = raw.assign == null ? [] : raw.assign;
  if (!Array.isArray(assignRaw)) return failField('zones', '팀별 시작 구역 형식이 올바르지 않습니다.');
  const assign = [];
  const total = typeof teamCount === 'number' && teamCount >= 0 ? teamCount : 0;
  for (let i = 0; i < total; i++) {
    const v = i < assignRaw.length ? normalizeZoneId(assignRaw[i]) : '';
    if (v && Number(v) <= count) assign.push(v);
    else assign.push('');
  }
  const anyAssign = assign.some((v) => !!v);
  if (!enabled && !anyAssign && !Object.keys(labels).length) return { ok: true, zones: null };
  return { ok: true, zones: { enabled: enabled, count: count, labels: labels, assign: assign } };
}

/** 저장된 슬롯에서 읽은 zones — 최대한 관대하게 정리(깨졌으면 null). */
function normalizeStoredZones(raw, teamCount) {
  if (!isPlainObject(raw)) return null;
  const count = parseIntStrict(raw.count);
  if (count === null || count < 1 || count > ZONE_MAX) return null;
  const labels = {};
  if (isPlainObject(raw.labels)) {
    Object.keys(raw.labels).forEach((k) => {
      const id = normalizeZoneId(k);
      if (!id || Number(id) > count) return;
      const s = cleanZoneLabel(strField(raw.labels[k], 60));
      if (s && s !== id && charLen(s) <= ZONE_LABEL_MAX && !looksLikePhone(s)) labels[id] = s;
    });
  }
  const arr = Array.isArray(raw.assign) ? raw.assign : [];
  const total = typeof teamCount === 'number' && teamCount >= 0 ? teamCount : arr.length;
  const assign = [];
  for (let i = 0; i < total; i++) {
    const v = i < arr.length ? normalizeZoneId(arr[i]) : '';
    if (v && Number(v) <= count) assign.push(v);
    else assign.push('');
  }
  const anyAssign = assign.some((v) => !!v);
  if (raw.enabled !== true && !anyAssign && !Object.keys(labels).length) return null;
  return { enabled: raw.enabled === true, count: count, labels: labels, assign: assign };
}

/** 같은 이름이 2명 이상인 이름 목록 (trim 후 정확히 같은 문자열). */
function findDuplicateNames(teams) {
  const counts = {};
  const order = [];
  (teams || []).forEach((t) => {
    (t || []).forEach((n) => {
      const s = cleanText(n);
      if (!s) return;
      if (!(s in counts)) {
        counts[s] = 0;
        order.push(s);
      }
      counts[s] += 1;
    });
  });
  return order.filter((n) => counts[n] >= 2);
}

/**
 * POST action=save 입력 검증.
 *   teamSize ∈ {2,3,4} · teams 는 비어 있지 않은 배열의 배열, 각 팀 1~8명, 총 80명 이하, 이름 1~30자
 *   classTime(선택) HH:MM · date(선택) YYYY-MM-DD · version(선택, 기본 0) 0 이상 정수
 *   동일 이름 2명 이상은 막지 않고 duplicates 로 알려 준다.
 */
function validateTeamSave(input) {
  if (!isPlainObject(input)) return failField('body', '요청 본문은 JSON 객체여야 합니다.');

  const teamSize = parseIntStrict(input.teamSize);
  if (teamSize === null || TEAM_SIZES.indexOf(teamSize) < 0) {
    return failField('teamSize', '팀 크기는 2인조, 3인조, 4인조 중 하나여야 합니다.');
  }

  if (!Array.isArray(input.teams) || !input.teams.length) {
    return failField('teams', '팀 목록이 비어 있습니다.');
  }
  if (input.teams.length > MAX_TEAMS) {
    return failField('teams', '팀이 너무 많습니다. (' + MAX_TEAMS + '팀 이하)');
  }
  const teams = [];
  let total = 0;
  for (let i = 0; i < input.teams.length; i++) {
    const rawTeam = input.teams[i];
    if (!Array.isArray(rawTeam)) return failField('teams', (i + 1) + '번째 팀이 배열이 아닙니다.');
    if (!rawTeam.length) return failField('teams', (i + 1) + '번째 팀이 비어 있습니다.');
    if (rawTeam.length > MAX_TEAM_MEMBERS) {
      return failField('teams', (i + 1) + '번째 팀 인원이 너무 많습니다. (' + MAX_TEAM_MEMBERS + '명 이하)');
    }
    const names = [];
    for (let j = 0; j < rawTeam.length; j++) {
      const v = rawTeam[j];
      if (typeof v !== 'string') return failField('teams', '이름은 문자열이어야 합니다.');
      const s = cleanText(v);
      if (!s) return failField('teams', '빈 이름은 저장할 수 없습니다.');
      if (charLen(s) > NAME_MAX) return failField('teams', '이름은 ' + NAME_MAX + '자 이하로 입력해 주세요.');
      if (looksLikePhone(s)) {
        return failField('teams', '전화번호처럼 숫자가 7자리 이상인 값은 이름으로 저장할 수 없어요. 이름만 입력해 주세요.');
      }
      names.push(s);
      total += 1;
    }
    teams.push(names);
  }
  if (total > MAX_MEMBERS_TOTAL) {
    return failField('teams', '전체 인원이 너무 많습니다. (' + MAX_MEMBERS_TOTAL + '명 이하)');
  }

  let classTime = '';
  if (input.classTime == null || input.classTime === '') {
    return failField('classTime', '수업 시간을 선택해 주세요.');
  }
  if (typeof input.classTime !== 'string') return failField('classTime', '수업 시간은 HH:MM 형식이어야 합니다.');
  const ct = normTime(input.classTime);
  if (ct === null || !ct) return failField('classTime', '수업 시간은 HH:MM 형식이어야 합니다.');
  classTime = ct;

  let date = '';
  const rawDate = input.date != null && input.date !== '' ? input.date : input.classDate;
  if (rawDate != null && rawDate !== '') {
    if (typeof rawDate !== 'string' || !isValidDate(rawDate.trim())) {
      return failField('date', '날짜는 YYYY-MM-DD 형식이어야 합니다.');
    }
    date = rawDate.trim();
  }

  let version = 0;
  if (input.version != null && input.version !== '') {
    const ver = parseIntStrict(input.version);
    if (ver === null || ver < 0) return failField('version', 'version 형식이 올바르지 않습니다.');
    version = ver;
  }

  let updatedBy = '';
  if (input.updatedBy != null && input.updatedBy !== '') {
    if (typeof input.updatedBy !== 'string') return failField('updatedBy', '수정자 값이 올바르지 않습니다.');
    updatedBy = cleanText(input.updatedBy);
    if (charLen(updatedBy) > UPDATED_BY_MAX) return failField('updatedBy', '수정자는 ' + UPDATED_BY_MAX + '자 이하로 입력해 주세요.');
  }

  const zv = validateZones(input.zones, teams.length);
  if (!zv.ok) return zv;

  const data = { teamSize: teamSize, teams: teams, classTime: classTime, version: version };
  if (date) data.date = date;
  if (updatedBy) data.updatedBy = updatedBy;
  if (zv.zones) data.zones = zv.zones;
  const duplicates = findDuplicateNames(teams);
  return { ok: true, data: data, duplicates: duplicates };
}

/** POST action=delete_slot 입력 검증 — classTime 필수(HH:MM) · date(선택, YYYY-MM-DD). */
function validateDeleteSlot(input) {
  if (!isPlainObject(input)) return failField('body', '요청 본문은 JSON 객체여야 합니다.');
  const ct = normTime(input.classTime);
  if (input.classTime == null || input.classTime === '' || ct === null || !ct) {
    return failField('classTime', '수업 시간은 HH:MM 형식이어야 합니다.');
  }
  let date = '';
  const rawDate = input.date != null && input.date !== '' ? input.date : input.classDate;
  if (rawDate != null && rawDate !== '') {
    if (typeof rawDate !== 'string' || !isValidDate(rawDate.trim())) {
      return failField('date', '날짜는 YYYY-MM-DD 형식이어야 합니다.');
    }
    date = rawDate.trim();
  }
  const data = { classTime: ct };
  if (date) data.date = date;
  return { ok: true, data: data };
}

function validateCredentialInput(input, field) {
  if (!isPlainObject(input)) return failField('body', '요청 본문은 JSON 객체여야 합니다.');
  let v = input[field];
  if (typeof v !== 'string' || !v) {
    return failField(field, field === 'pin' ? 'PIN 을 입력해 주세요.' : '읽기 코드를 입력해 주세요.');
  }
  const max = field === 'pin' ? PIN_MAX_LEN : CODE_MAX_LEN;
  if (v.length > max) return failField(field, '입력값이 너무 깁니다.');
  // 읽기 코드는 붙여넣기 등으로 앞뒤 공백이 섞여도 안전하게 받는다 (PIN 은 원문 그대로 비교).
  if (field === 'code') {
    v = v.trim();
    if (!v) return failField(field, '읽기 코드를 입력해 주세요.');
  }
  return { ok: true, value: v };
}

/**
 * POST 요청 출처 검사 — 브라우저가 보낸 Origin 이 있으면 Host 와 같은 출처여야 한다.
 *   · Origin 헤더가 없는 비브라우저 요청(서버·curl)은 통과(SameSite=Strict 쿠키가 교차 사이트 전송을 이미 막는다).
 *   · Origin: null(샌드박스·리다이렉트) 이나 다른 호스트, Sec-Fetch-Site: cross-site 는 거절.
 */
function isSameOriginPost(req) {
  const secFetchSite = headerValue(req, 'sec-fetch-site').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') return false;
  const origin = headerValue(req, 'origin').trim();
  if (!origin) return true;
  if (origin === 'null') return false;
  let o;
  try {
    o = new URL(origin);
  } catch (e) {
    return false;
  }
  if (o.protocol !== 'https:' && o.protocol !== 'http:') return false;
  const host = headerValue(req, 'host').trim().toLowerCase();
  return !!host && o.host.toLowerCase() === host;
}

/* ───────────────────────── 요청 본문 ───────────────────────── */

function readBody(req, maxBytes) {
  const limit = typeof maxBytes === 'number' && maxBytes > 0 ? maxBytes : MAX_BODY_BYTES;
  return new Promise((resolve, reject) => {
    if (req && req.body !== undefined && req.body !== null) {
      if (typeof req.body === 'string') {
        const len = typeof Buffer !== 'undefined' && Buffer.byteLength ? Buffer.byteLength(req.body, 'utf8') : req.body.length;
        if (len > limit) {
          return reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
        }
        return resolve(req.body);
      }
      if (typeof Buffer !== 'undefined' && Buffer.isBuffer && Buffer.isBuffer(req.body)) {
        if (req.body.length > limit) return reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
        return resolve(req.body.toString('utf8'));
      }
      let s;
      try {
        s = JSON.stringify(req.body);
      } catch (e) {
        return reject(new ApiError(400, 'bad_request', '요청 본문을 읽을 수 없습니다.'));
      }
      if (s.length > limit) return reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
      return resolve(s);
    }
    if (!req || typeof req.on !== 'function') return resolve('');
    let size = 0;
    const chunks = [];
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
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

/* ───────────────────────── 쿠키 세션 ───────────────────────── */

function readCookieSession(req, cookieName, credential, context, secret, nowMs) {
  const cookies = parseCookies(headerValue(req, 'cookie'));
  const token = cookies[cookieName] || '';
  const v = verifySessionToken(token, credential, secret, context, typeof nowMs === 'number' ? nowMs : Date.now());
  return { token: token, ok: !!v.ok, exp: v.exp || 0, reason: v.reason || '' };
}

/** 인증 통과한 요청마다 exp = now + 400일로 다시 서명한 쿠키를 발급한다 (sliding renewal). */
function renewalCookie(cookieName, credential, context, secret, secure, nowMs) {
  const s = createSessionToken(credential, secret, context, typeof nowMs === 'number' ? nowMs : Date.now());
  return { cookie: buildCookie(cookieName, s.token, SESSION_TTL_S, secure), exp: s.exp };
}

function appendSetCookie(res, cookie) {
  if (!cookie) return;
  const prev = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  const next = prev == null ? cookie : Array.isArray(prev) ? prev.concat([cookie]) : [prev, cookie];
  res.setHeader('Set-Cookie', next);
}

/* ───────────────────────── 핸들러 ───────────────────────── */

module.exports = async function handler(req, res) {
  try {
    const method = String((req && req.method) || 'GET').toUpperCase();
    const env = process.env || {};

    /* 1) 환경변수 — 하나라도 없거나 SESSION_SECRET 이 32자 미만이면 503 (fail closed · 모든 동작) */
    const expectedPin = String(env.COACH_EDIT_PIN || '');
    if (!expectedPin.trim()) {
      return send(res, 503, {
        ok: false,
        error: 'missing_env',
        message: 'Vercel 환경변수 COACH_EDIT_PIN 이 설정되지 않았습니다.',
        missing_env: 'COACH_EDIT_PIN',
      });
    }
    const expectedCode = String(env.TEAM_READ_CODE || '').trim();
    if (!expectedCode) {
      return send(res, 503, {
        ok: false,
        error: 'missing_env',
        message: 'Vercel 환경변수 TEAM_READ_CODE 이 설정되지 않았습니다.',
        missing_env: 'TEAM_READ_CODE',
      });
    }
    if (!READ_CODE_RE.test(expectedCode)) {
      return send(res, 503, {
        ok: false,
        error: 'bad_env',
        message: 'Vercel 환경변수 TEAM_READ_CODE 은 영문+숫자 8자리여야 합니다.',
        missing_env: 'TEAM_READ_CODE',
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

    const url = new URL(String((req && req.url) || '/api/team'), 'http://localhost');
    const secure = !isLocalHost(req);
    const now = Date.now();

    /* ── GET: 오늘 팀 (코치 쿠키 또는 TV 읽기 쿠키 필요 · 없으면 401) ── */
    if (method === 'GET') {
      // 로그아웃·로그인 같은 상태 변경 action 은 GET 으로 받지 않는다 (쿠키 삭제도 POST logout 만).
      const getAction = String(url.searchParams.get('action') || '').trim();
      if (getAction) {
        return send(res, 405, { ok: false, error: 'method_not_allowed', message: '상태를 바꾸는 요청은 POST 로 보내 주세요.' });
      }
      const coach = readCookieSession(req, COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, now);
      const read = readCookieSession(req, READ_COOKIE, expectedCode, READ_CONTEXT, sessionSecret, now);
      if (!coach.ok && !read.ok) {
        return send(res, 401, { ok: false, error: 'unauthorized', message: 'TV 읽기 코드를 입력해 주세요.' });
      }
      if (coach.ok) appendSetCookie(res, renewalCookie(COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, secure, now).cookie);
      if (read.ok) appendSetCookie(res, renewalCookie(READ_COOKIE, expectedCode, READ_CONTEXT, sessionSecret, secure, now).cookie);

      // L1: TV 읽기 쿠키(코치 아님) 요청은 forTv=1 — 업스트림 teamGet_ 이 팀기록(쌍 집계) 전체 조회를 건너뛴다.
      const upParams = { mode: 'team', forTv: coach.ok ? '' : '1' };
      // 과거 수업 슬롯 조회(코치 전용): ?slotDate=YYYY-MM-DD&slotTime=HH:MM 이면 팀기록 시트에서 그 슬롯을 복원해 달라고 요청한다.
      const slotDate = String(url.searchParams.get('slotDate') || '').trim();
      const slotTime = String(url.searchParams.get('slotTime') || '').trim();
      if (coach.ok && isValidDate(slotDate) && normTime(slotTime)) {
        upParams.slotDate = slotDate;
        upParams.slotTime = normTime(slotTime);
      }
      const up = await callUpstream(env, { method: 'GET', params: upParams });
      const nowMs = Date.now();
      if (isPlainObject(up.slots)) {
        // 시간대별 슬롯 저장소(v1.10.0): 활성 슬롯(showFrom <= now < expiresAt) + nextSlot, 코치에게만 slots 전체.
        const live = normalizeLiveSlots(up.slots, nowMs);
        const active = pickActiveSlot(live, nowMs);
        const next = pickNextSlot(live, nowMs);
        const out = {
          ok: true,
          expired: !active,
          expiresAt: active ? active.expiresAt : null,
          team: active ? teamFromSlot(active) : null,
          nextSlot: nextSlotSummary(next),
        };
        // TV 읽기 쿠키에는 다른 시간대 명단을 절대 내려보내지 않는다 — slots · pairs 는 코치에게만.
        // 코치에게는 만료된 과거 수업 슬롯까지 내려보낸다 (이전 수업 클릭 시 저장된 팀 복원용).
        if (coach.ok) {
          const all = normalizeAllSlots(up.slots);
          // 만료 슬롯은 과거 날짜가 섞여도 최근 것 위주로 (키 정렬) — 클라이언트는 날짜·시간으로 바로 찾는다.
          out.slots = all;
          out.pairs = normalizePairs(up.pairs);
        }
        return send(res, 200, out);
      }
      // 구형 업스트림(단일 team 레코드) 호환 — 기존 규칙 그대로.
      const team = pickTeamRecord(up.team);
      const expiresAt = teamExpiresAtIso(team);
      const expired = computeExpired(team, nowMs);
      // 만료된 팀 이름은 TV(읽기 전용 쿠키)에 돌려주지 않는다 — 코치 화면(/team)은 version·안내를 위해 그대로 받는다.
      const visibleTeam = expired && !coach.ok ? null : team;
      const legacyOut = { ok: true, expired: expired, expiresAt: expiresAt, team: visibleTeam, nextSlot: null };
      if (coach.ok) {
        const slot = team ? pickSlotRecord(team) : null;
        legacyOut.slots = slot && !expired ? { [slot.key]: publicSlot(slot) } : {};
        legacyOut.pairs = normalizePairs(up.pairs);
      }
      return send(res, 200, legacyOut);
    }

    /* ── POST ── */
    if (!isSameOriginPost(req)) {
      return send(res, 403, { ok: false, error: 'bad_origin', message: '다른 출처에서 보낸 요청은 처리할 수 없습니다.' });
    }
    const raw = await readBody(req, OCR_MAX_BODY_BYTES);
    let input;
    try {
      input = raw ? JSON.parse(raw) : {};
    } catch (e) {
      return send(res, 400, { ok: false, error: 'bad_request', field: 'body', message: '요청 본문이 JSON 이 아닙니다.' });
    }
    if (!isPlainObject(input)) {
      return send(res, 400, { ok: false, error: 'bad_request', field: 'body', message: '요청 본문은 JSON 객체여야 합니다.' });
    }
    const action = String(url.searchParams.get('action') || input.action || '').trim().toLowerCase();

    // extract_names 외의 action 은 기존과 같이 16KB 상한을 적용한다.
    if (action !== 'extract_names' && raw.length > MAX_BODY_BYTES) {
      return send(res, 413, { ok: false, error: 'too_large', message: '요청 본문이 너무 큽니다.' });
    }

    /* ── 세션 확인 ── */
    if (action === 'session') {
      const coach = readCookieSession(req, COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, now);
      const read = readCookieSession(req, READ_COOKIE, expectedCode, READ_CONTEXT, sessionSecret, now);
      if (coach.ok) appendSetCookie(res, renewalCookie(COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, secure, now).cookie);
      else if (coach.token) appendSetCookie(res, buildClearCookie(COACH_COOKIE, secure));
      if (read.ok) appendSetCookie(res, renewalCookie(READ_COOKIE, expectedCode, READ_CONTEXT, sessionSecret, secure, now).cookie);
      else if (read.token) appendSetCookie(res, buildClearCookie(READ_COOKIE, secure));
      return send(res, 200, { ok: true, authenticated: coach.ok || read.ok, coach: coach.ok, read: read.ok });
    }

    /* ── 로그아웃 (두 쿠키 모두 삭제) ── */
    if (action === 'logout') {
      appendSetCookie(res, buildClearCookie(COACH_COOKIE, secure));
      appendSetCookie(res, buildClearCookie(READ_COOKIE, secure));
      return send(res, 200, { ok: true });
    }

    /* ── 코치 PIN 로그인 → dot_coach_session ── */
    if (action === 'login') {
      const ip = clientIp(req);
      if (isLockedOut(ip, 'login', now)) {
        return send(res, 429, { ok: false, error: 'rate_limited', message: 'PIN 시도가 너무 많아요. 잠시 후 다시 시도해 주세요.' });
      }
      const lv = validateCredentialInput(input, 'pin');
      if (!lv.ok) return send(res, 400, { ok: false, error: 'bad_request', field: lv.field, message: lv.message });
      if (!pinMatches(lv.value, expectedPin)) {
        const count = noteFail(ip, 'login');
        try {
          await sleepFn(failDelayMs(count));
        } catch (e) {}
        return send(res, 401, { ok: false, error: 'unauthorized', message: 'PIN 이 올바르지 않습니다.' });
      }
      clearFails(ip, 'login');
      const s = createSessionToken(expectedPin, sessionSecret, COACH_CONTEXT, Date.now());
      return send(
        res,
        200,
        { ok: true, authenticated: true, coach: true, exp: s.exp },
        { 'Set-Cookie': buildCookie(COACH_COOKIE, s.token, SESSION_TTL_S, secure) }
      );
    }

    /* ── TV 8자리 읽기 코드 로그인 → dot_team_read ── */
    if (action === 'read_login') {
      const ip = clientIp(req);
      if (isLockedOut(ip, 'read', now)) {
        return send(res, 429, { ok: false, error: 'rate_limited', message: '코드 시도가 너무 많아요. 잠시 후 다시 시도해 주세요.' });
      }
      const cv = validateCredentialInput(input, 'code');
      if (!cv.ok) return send(res, 400, { ok: false, error: 'bad_request', field: cv.field, message: cv.message });
      if (!codeMatches(cv.value, expectedCode)) {
        const count = noteFail(ip, 'read');
        try {
          await sleepFn(failDelayMs(count));
        } catch (e) {}
        return send(res, 401, { ok: false, error: 'unauthorized', message: '읽기 코드가 올바르지 않습니다.' });
      }
      clearFails(ip, 'read');
      const s = createSessionToken(expectedCode, sessionSecret, READ_CONTEXT, Date.now());
      return send(
        res,
        200,
        { ok: true, authenticated: true, read: true, exp: s.exp },
        { 'Set-Cookie': buildCookie(READ_COOKIE, s.token, SESSION_TTL_S, secure) }
      );
    }

    /* ── 📷 캡처로 이름 채우기: 코치 쿠키 필요 · Origin 검사 통과 · 이미지는 저장하지 않는다 ── */
    if (action === 'extract_names') {
      const coach = readCookieSession(req, COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, now);
      if (!coach.ok) {
        const read = readCookieSession(req, READ_COOKIE, expectedCode, READ_CONTEXT, sessionSecret, now);
        if (read.ok) {
          return send(res, 403, { ok: false, error: 'forbidden', message: '읽기 전용 쿠키로는 캡처 인식을 쓸 수 없습니다. 코치 PIN 으로 로그인해 주세요.' });
        }
        return send(res, 401, { ok: false, error: 'unauthorized', message: '코치 PIN 으로 로그인해 주세요.' });
      }
      appendSetCookie(res, renewalCookie(COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, secure, now).cookie);

      const v = validateExtractNamesInput(input);
      if (!v.ok) {
        return send(res, v.status || 400, { ok: false, error: v.error || 'bad_request', field: v.field, message: v.message });
      }
      const geminiKey = String(env.GEMINI_API_KEY || '').trim();
      if (!geminiKey) {
        return send(res, 503, { ok: false, error: 'not_configured', message: '캡처 인식 설정이 아직 안 돼 있어요' });
      }
      const names = await extractNamesFromImage(geminiKey, v.mimeType, v.imageBase64);
      return send(res, 200, { ok: true, names: names });
    }

    /* ── 바디코디 자동 명단(load_roster): 코치 쿠키 필요 · 읽기 전용 GET 만 · 이름/출결/체험만 응답 ── */
    if (action === 'load_roster') {
      const coach = readCookieSession(req, COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, now);
      if (!coach.ok) {
        const read = readCookieSession(req, READ_COOKIE, expectedCode, READ_CONTEXT, sessionSecret, now);
        if (read.ok) {
          return send(res, 403, { ok: false, error: 'forbidden', message: '읽기 전용 쿠키로는 명단을 불러올 수 없습니다. 코치 PIN 으로 로그인해 주세요.' });
        }
        return send(res, 401, { ok: false, error: 'unauthorized', message: '코치 PIN 으로 로그인해 주세요.' });
      }
      appendSetCookie(res, renewalCookie(COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, secure, now).cookie);

      const rv = validateLoadRosterInput(input);
      if (!rv.ok) return send(res, 400, { ok: false, error: 'bad_request', field: rv.field, message: rv.message });
      const bodycodiKey = String(env.BODYCODI_API_KEY || '').trim();
      if (!bodycodiKey) {
        return send(res, 503, { ok: false, error: 'not_configured', message: '바디코디 연동 설정이 아직 안 돼 있어요 (BODYCODI_API_KEY)' });
      }
      const roster = await fetchBodycodiRoster(bodycodiKey, rv.date, rv.time);
      return send(res, 200, roster);
    }

    /* ── 저장: 코치(쓰기) 쿠키가 있어야 한다. 읽기 전용 쿠키만 있으면 403 ── */
    if (action === 'save') {
      const coach = readCookieSession(req, COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, now);
      if (!coach.ok) {
        const read = readCookieSession(req, READ_COOKIE, expectedCode, READ_CONTEXT, sessionSecret, now);
        if (read.ok) {
          return send(res, 403, { ok: false, error: 'forbidden', message: '읽기 전용 쿠키로는 저장할 수 없습니다. 코치 PIN 으로 로그인해 주세요.' });
        }
        return send(res, 401, { ok: false, error: 'unauthorized', message: '코치 PIN 으로 로그인해 주세요.' });
      }
      appendSetCookie(res, renewalCookie(COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, secure, now).cookie);

      const v = validateTeamSave(input);
      if (!v.ok) return send(res, 400, { ok: false, error: 'bad_request', field: v.field, message: v.message });

      const up = await callUpstream(env, { method: 'POST', body: Object.assign({ action: 'save_team' }, v.data) });
      const slot = pickSlotRecord(up.team);
      if (!slot) throw new ApiError(502, 'upstream_bad_response', '팀 저장소 응답 형식이 올바르지 않습니다.');
      const duplicates = Array.isArray(up.duplicates) ? up.duplicates.map((x) => strField(x, NAME_MAX)).filter(Boolean) : v.duplicates;
      // M4: 업스트림 saveTeam_ 의 warnings(팀기록 시트 저장 실패 등)를 코치 화면까지 전달한다
      const warnings = Array.isArray(up.warnings) ? up.warnings.map((x) => strField(x, 200)).filter(Boolean).slice(0, 5) : [];
      const nowMs = Date.now();
      const expired = !(Date.parse(slot.expiresAt) > nowMs);
      const out = {
        ok: true,
        created: up.created === true,
        expired: expired,
        expiresAt: slot.expiresAt,
        team: teamFromSlot(slot),
        duplicates: duplicates,
        warnings: warnings,
      };
      if (isPlainObject(up.slots)) {
        out.slots = normalizeLiveSlots(up.slots, nowMs);
      } else {
        out.slots = expired ? {} : { [slot.key]: publicSlot(slot) };
      }
      if (Array.isArray(up.pairs)) out.pairs = normalizePairs(up.pairs);
      return send(res, 200, out);
    }

    /* ── 슬롯 삭제: 코치(쓰기) 쿠키 필요 — 지정한 (date, classTime) 슬롯 1개만 삭제한다 ──
     * lead.gs 화이트리스트(변경 금지)가 save_team 만 통과시키므로 업스트림에는 save_team + deleteSlot:true 로 위임한다. */
    if (action === 'delete_slot') {
      const coach = readCookieSession(req, COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, now);
      if (!coach.ok) {
        const read = readCookieSession(req, READ_COOKIE, expectedCode, READ_CONTEXT, sessionSecret, now);
        if (read.ok) {
          return send(res, 403, { ok: false, error: 'forbidden', message: '읽기 전용 쿠키로는 삭제할 수 없습니다. 코치 PIN 으로 로그인해 주세요.' });
        }
        return send(res, 401, { ok: false, error: 'unauthorized', message: '코치 PIN 으로 로그인해 주세요.' });
      }
      appendSetCookie(res, renewalCookie(COACH_COOKIE, expectedPin, COACH_CONTEXT, sessionSecret, secure, now).cookie);

      const dv = validateDeleteSlot(input);
      if (!dv.ok) return send(res, 400, { ok: false, error: 'bad_request', field: dv.field, message: dv.message });

      const up = await callUpstream(env, { method: 'POST', body: Object.assign({ action: 'save_team', deleteSlot: true }, dv.data) });
      const nowMs = Date.now();
      const live = isPlainObject(up.slots) ? normalizeLiveSlots(up.slots, nowMs) : {};
      return send(res, 200, { ok: true, deleted: up.deleted === true, slots: live });
    }

    return send(res, 400, { ok: false, error: 'bad_request', field: 'action', message: '알 수 없는 action 입니다.' });
  } catch (err) {
    if (err instanceof ApiError) {
      return send(res, err.status, Object.assign({ ok: false, error: err.code, message: err.message }, err.extra || {}));
    }
    return send(res, 500, { ok: false, error: 'internal_error', message: '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.' });
  }
};

/* 테스트용 내부 함수 노출 (Vercel 런타임에서는 handler 만 쓰인다) */
module.exports._internals = {
  COACH_COOKIE,
  COACH_CONTEXT,
  READ_COOKIE,
  READ_CONTEXT,
  SESSION_VERSION,
  SESSION_TTL_DAYS,
  SESSION_TTL_S,
  SESSION_TTL_MS,
  SESSION_SECRET_MIN_LEN,
  TEAM_EXPIRY_MS,
  TEAM_SLOT_DURATION_MS,
  TEAM_SHOW_BEFORE_MS,
  KST_OFFSET_MS,
  SLOT_RE,
  TEAM_SIZES,
  MAX_TEAMS,
  MAX_TEAM_MEMBERS,
  MAX_MEMBERS_TOTAL,
  NAME_MAX,
  READ_CODE_RE,
  FAIL_LIMIT_MAX,
  FAIL_WINDOW_MS,
  kstToday,
  kstDateStr,
  kstDateStartMs,
  isValidDate,
  normTime,
  parseCookies,
  pinMatches,
  codeMatches,
  safeEqualStr,
  hmacHex,
  sessionKey,
  createSessionToken,
  verifySessionToken,
  buildCookie,
  buildSessionCookie,
  buildClearCookie,
  isLocalHost,
  failDelayMs,
  clientIp,
  resetFailures() {
    failBuckets.clear();
  },
  setSleep(fn) {
    sleepFn = typeof fn === 'function' ? fn : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  },
  validateTeamSave,
  validateDeleteSlot,
  validateCredentialInput,
  pickTeamRecord,
  pickSlotRecord,
  teamFromSlot,
  publicSlot,
  classStartMs,
  slotKeyOf,
  normalizeLiveSlots,
  pickActiveSlot,
  pickNextSlot,
  nextSlotSummary,
  normalizePairs, PAIRS_MAX,
  computeTeamExpiryMs,
  teamExpiresAtIso,
  computeExpired,
  findDuplicateNames,
  cleanNameList,
  looksLikePhone,
  isSameOriginPost,
  PHONE_DIGITS_MIN,
  cleanText,
  strField,
  OCR_MAX_BODY_BYTES,
  OCR_MAX_IMAGE_BYTES,
  OCR_MIME_TYPES,
  OCR_MAX_NAMES,
  GEMINI_MODEL_PRIMARY,
  GEMINI_MODEL_FALLBACK,
  GEMINI_TIMEOUT_MS,
  GEMINI_FALLBACK_STATUSES,
  GEMINI_PROMPT,
  base64DecodedByteLength,
  validateExtractNamesInput,
  sanitizeExtractedNames,
  extractNamesFromImage,
  ZONE_MAX,
  ZONE_LABEL_MAX,
  cleanZoneLabel,
  normalizeZoneId,
  validateZones,
  normalizeStoredZones,
  BODYCODI_BASE_URL,
  BODYCODI_TIMEOUT_MS,
  ROSTER_MAX_MEMBERS,
  validateLoadRosterInput,
  kstDateHmFromIso,
  buildRosterFromBodycodi,
  fetchBodycodiRoster,
};
