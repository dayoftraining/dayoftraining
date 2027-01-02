'use strict';

/**
 * /api/wod — 센터 TV 와드(WOD) 실시간 API · /wod 회원 게이트
 *
 * 회원 게이트 (2027-01-02 · 8주 고정 쿠키)
 *   POST /api/wod?action=login  { name, phone } → 바디코디 Open API GET /members?phone=... 로 회원 확인
 *        · status === 'ACTIVE' && hasActivePass === true (USABLE·PAUSED·FUTURE 포함) → dot_wod_member 56일 쿠키
 *        · 이름·번호 불일치 401 · 유효 이용권 없음 403 · 같은 IP 1분 10회 초과 429
 *        · 쿠키 값은 v1.<iat>.<exp>.<sig> 서명만 — memberId·이름·전화번호 없음, 중간 재확인 없음
 *   POST /api/wod?action=session → { ok, authenticated, member, coach, read }
 *   POST /api/wod?action=logout  → dot_wod_member 삭제
 *   GET /api/wod 는 dot_coach_session · dot_team_read · dot_wod_member (또는 WOD_ACCESS_KEY) 중 하나가 있어야 200,
 *   없으면 401 unauthorized. 응답은 모두 Cache-Control: no-store.
 *   환경변수: BODYCODI_API_KEY(로그인 확인) · SESSION_SECRET(32자 이상, 쿠키 서명) — 없으면 로그인만 503.
 *
 * GET /api/wod?date=YYYY-MM-DD (기본: 한국시간 오늘)
 * GET /api/wod?from=YYYY-MM-DD&to=YYYY-MM-DD (최대 63일 · 요약 목록)
 *     &bodies=1 을 붙이면 날짜별 days[d].body 에 원문 본문도 함께 내려준다 (/edit 전후 등장 이력·월간 보기용)
 *     &fresh=1(또는 truthy 값)을 붙이면 서버 메모리 캐시(wod_all·날짜별 요약)를 건너뛰고 Cache-Control: no-store 로 응답한다 (/edit ↻ 새로고침)
 *
 * 범위 응답의 날짜별 요약에는 스페셜 클래스 정보도 함께 붙는다:
 *   special(불리언) · specialTitle · specialInfo({ title, hasBody }) — 정규 와드와 겹치는 날·스페셜만 있는 날 모두.
 *   &bodies=1 이면 스페셜 본문도 specialBody 로 내려준다.
 *   새 Apps Script(v1.5.0+)의 mode=wod_all 응답(specials 배열)이 있으면 그것을 쓰고,
 *   없으면(구버전) 기존처럼 빠진 날짜 일부를 날짜별로 추가 확인한다.
 *
 * 데이터 소스는 구글 시트 하나다 — 운영 시트 「12월 임시 스케줄」·「1-2월 통합 스케줄」.
 * 우선 통합 Apps Script 웹 앱(mode=wod)으로 읽고, 없으면 공개 CSV·JSON 경로로 읽는다.
 *
 * 응답은 모든 경로에서 같은 JSON 모양이다.
 *   { ok, source: 'sheet', date, classType, title, body, lines, updatedAt, meta, special }
 *   special = 그 날짜의 「스페셜 클래스」 탭 1건({ tab, row, title, body, lines }) 또는 null
 *
 * 환경변수 (값은 절대 코드에 넣지 않는다)
 *   WOD_ACCESS_KEY          (선택) 설정하면 ?key=... 가 맞을 때만 응답
 *   WOD_SCRIPT_URL          (우선) 통합 Apps Script 웹 앱 URL (…/exec) — /api/records 와 같은 배포
 *   RECORDS_SCRIPT_URL      (대안) WOD_SCRIPT_URL 이 비어 있으면 이 값을 쓴다
 *   WOD_API_SECRET          (선택) Apps Script 스크립트 속성 API_SECRET 값
 *   RECORDS_API_SECRET      (대안) WOD_API_SECRET 이 비어 있으면 이 값을 쓴다
 *   GOOGLE_SHEET_JSON_URL   (구버전) Apps Script 등 JSON 엔드포인트
 *   GOOGLE_SHEET_CSV_URL    (구버전) 시트 CSV export URL
 *   GOOGLE_SHEET_ID         (구버전 대안) 스프레드시트 id — CSV URL을 자동으로 만든다
 *   GOOGLE_SHEET_GID        (구버전, 선택) 탭 gid — 기본 공개 스케줄 탭
 *
 * 비공개 운영 시트의 스케줄 탭(「12월 임시 스케줄」·「1-2월 통합 스케줄」)은
 * apps-script 웹 앱의 mode=wod 를 통해서만 읽는다. 시트 전체를 공개로 열지 않는다.
 *
 * 외부 패키지 없음. Node 18+ 의 전역 fetch 를 쓴다.
 */

const DEFAULT_SHEET_GID = '101812731';

const RANGE_MAX_DAYS = 63;        // from~to 포함 최대 일수 (9주 = 63일 · /edit 월간 보기는 월~토 8주 = 55일)
const BODY_MAX_CHARS = 4000;      // ?bodies=1 응답에 붙이는 원문 상한 (한 와드 분량)
const RANGE_PROBE_LIMIT = 6;      // 긴 범위에서 누락 날짜 추가 조회 상한
const SHORT_RANGE_DAYS = 10;      // 이 일수 이하면 모든 날짜를 날짜별로 조회 (스페셜·휴강 포함)
const PROBE_CONCURRENCY = 6;
const WOD_ALL_TTL_MS = 90 * 1000;
const DAY_SUMMARY_TTL_MS = 120 * 1000;
const PROBE_TIMEOUT_MS = 6000;

// 서버리스 인스턴스 메모리 캐시 (CDN 캐시와 함께 Apps Script 호출을 줄인다)
// wodAllCache.specials: 새 Apps Script(wod_all 의 specials 배열)면 배열, 구버전이면 null
let wodAllCache = { at: 0, entries: null, specials: null };
const daySummaryCache = new Map(); // date -> { at, summary }

class ApiError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra || {};
  }
}

/* ───────────────────────── 공통 유틸 ───────────────────────── */

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function kstToday(now) {
  return new Date((now ? now.getTime() : Date.now()) + KST_OFFSET_MS).toISOString().slice(0, 10);
}

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function splitDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d };
}

function safeEqual(a, b) {
  a = String(a == null ? '' : a);
  b = String(b == null ? '' : b);
  if (a.length !== b.length || !a.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isFreshFlag(v) {
  const s = String(v == null ? '' : v).trim();
  return s !== '' && !/^(?:0|false|no|off)$/i.test(s);
}

/* ───────────────────────── 코치 세션 인식 (L4) ─────────────────────────
 * 공개 /api/wod 응답에는 시트 TITLE 행(코치 전용 'WOD 유형')과 스페셜 클래스 제목을 싣지 않는다.
 * /edit(월간 보기·검색)만 dot_coach_session 쿠키(=/api/wod-edit 과 같은 키)로 인증된 요청이라 그대로 받는다.
 * 인증된 응답은 CDN 캐시에 남지 않도록 항상 Cache-Control: no-store 로 내린다. */
const COACH_COOKIE = 'dot_coach_session';
const SESSION_VERSION = 'v1';
const SESSION_CONTEXT = 'dot-coach-session-v1';
const SESSION_SECRET_MIN_LEN = 32;
let nodeCryptoLib;

/* ───────────────────────── /wod 회원 게이트 ─────────────────────────
 * POST /api/wod?action=login  { name, phone }  → dot_wod_member (8주 = 56일 고정 쿠키)
 *   1) 로그인 시점에만 바디코디 Open API GET /members?phone=... (읽기 전용)로 회원을 찾아
 *      이름(공백 정리·대소문자 무시)과 휴대폰 숫자(10~11자리)가 모두 일치하는지 확인한다.
 *   2) status === 'ACTIVE' && hasActivePass === true (USABLE·PAUSED·FUTURE 포함) 이면 최소 세션을 담은 암호화 쿠키 발급.
 *      - 쿠키 값: v2.<iat>.<exp>.<iv>.<ct>.<tag>.<sig>
 *          · ct = AES-256-GCM(encKey, iv, JSON { n:이름, l:뒷4자리, k:memberKey 해시 }) · aad = 'v2|iat|exp'
 *          · encKey/sigKey/mkKey = HMAC-SHA256(SESSION_SECRET, 'dot-wod-member-v2-enc|sig|mk')
 *          · sig = HMAC-SHA256(sigKey, 'v2.iat.exp.iv.ct.tag')
 *      - 원본 전화번호·memberId 는 쿠키 어디에도 없다(평문·응답·로그 금지). HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=4838400
 *      - 중간 만료 재확인 없음 — 로그인 후 8주 동안 서명·exp·복호화만 검증한다 (바디코디 호출 없음).
 *   3) 이름·번호 불일치 → 401 "이름과 휴대폰 번호를 다시 확인해 주세요."
 *      일치하지만 유효 이용권 없음(또는 비활성 회원) → 403 "현재 이용 중인 회원권이 확인되지 않아요. 센터에 문의해 주세요."
 *      같은 IP 1분에 10회 초과 → 429
 * POST /api/wod?action=session → { ok, authenticated, member, coach, read }
 * POST /api/wod?action=logout  → dot_wod_member 삭제
 *
 * GET /api/wod 허용 대상: dot_coach_session(코치) · dot_team_read(/tv 8자리 코드 쿠키) · dot_wod_member(회원)
 *   · (레거시) WOD_ACCESS_KEY 가 설정되어 있으면 ?key= 일치도 허용. 하나도 없으면 401 unauthorized.
 *   · 응답은 모두 Cache-Control: no-store (인증된 응답을 CDN 이 공유하지 않는다) · !coach 면 stripPublicTitles 유지.
 */
const MEMBER_COOKIE = 'dot_wod_member';
const MEMBER_CONTEXT = 'dot-wod-member-v2';
const MEMBER_ENC_CONTEXT = 'dot-wod-member-v2-enc';
const MEMBER_SIG_CONTEXT = 'dot-wod-member-v2-sig';
const MEMBER_MK_CONTEXT = 'dot-wod-member-v2-mk';
const MEMBER_VERSION = 'v2';
const MEMBER_TTL_DAYS = 56; // 8주
const MEMBER_TTL_S = MEMBER_TTL_DAYS * 86400; // 4838400
const MEMBER_TTL_MS = MEMBER_TTL_S * 1000;
const MEMBER_NAME_MAX = 30;
const MEMBER_PHONE_RE = /^01\d{8,9}$/; // 010XXXXXXXX 10~11자리
const TEAM_READ_COOKIE = 'dot_team_read';
const TEAM_READ_CONTEXT = 'dot-team-read-v1';
const LOGIN_RATE_MAX = 10; // 같은 IP 1분에 10회까지 (11회째부터 429)
const LOGIN_RATE_WINDOW_MS = 60 * 1000;
const LOGIN_BODY_MAX_BYTES = 4 * 1024;
const BODYCODI_BASE_URL = 'https://openapi.bodycodi.com/open-api/v1';
const BODYCODI_TIMEOUT_MS = 8000;
const BODYCODI_PAGE_SIZE = 100;
const BODYCODI_MAX_PAGES = 5;
const LOGIN_MSG_MISMATCH = '이름과 휴대폰 번호를 다시 확인해 주세요.';
const LOGIN_MSG_NO_PASS = '현재 이용 중인 회원권이 확인되지 않아요. 센터에 문의해 주세요.';
const LOGIN_MSG_UPSTREAM = '회원 확인 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.';

function getNodeCrypto() {
  if (nodeCryptoLib !== undefined) return nodeCryptoLib;
  try {
    nodeCryptoLib = (typeof require === 'function') ? require('crypto') : null;
  } catch (e) {
    nodeCryptoLib = null;
  }
  return nodeCryptoLib;
}

function headerValue(req, name) {
  const h = req && req.headers;
  if (!h) return '';
  const want = String(name).toLowerCase();
  for (const k of Object.keys(h)) {
    if (String(k).toLowerCase() === want) {
      const v = h[k];
      return Array.isArray(v) ? String(v.join(', ')) : String(v == null ? '' : v);
    }
  }
  return '';
}

function parseCookieHeader(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    if (!k || Object.prototype.hasOwnProperty.call(out, k)) return;
    out[k] = part.slice(i + 1).trim();
  });
  return out;
}

/** 요청의 dot_coach_session 쿠키가 유효한 코치 세션인가 (/api/wod-edit 과 같은 서명 키) */
function isCoachRequest(req, env) {
  try {
    const pin = String((env && env.COACH_EDIT_PIN) || '');
    const secret = String((env && env.SESSION_SECRET) || '');
    if (!pin || secret.trim().length < SESSION_SECRET_MIN_LEN) return false;
    const token = parseCookieHeader(headerValue(req, 'cookie'))[COACH_COOKIE] || '';
    const parts = token.split('.');
    if (parts.length !== 4) return false;
    const [ver, expStr, nonce, sig] = parts;
    if (ver !== SESSION_VERSION) return false;
    if (!/^\d{10,16}$/.test(expStr)) return false;
    if (!/^[a-f0-9]{16,64}$/.test(nonce)) return false;
    if (!/^[a-f0-9]{64}$/.test(sig)) return false;
    const crypto = getNodeCrypto();
    if (!crypto) return false;
    const key = crypto.createHmac('sha256', secret).update(SESSION_CONTEXT + ':' + pin, 'utf8').digest('hex');
    const expected = crypto.createHmac('sha256', key).update(ver + '.' + expStr + '.' + nonce, 'utf8').digest('hex');
    const a = crypto.createHash('sha256').update(sig, 'utf8').digest();
    const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
    if (!crypto.timingSafeEqual(a, b)) return false;
    const exp = Number(expStr);
    return isFinite(exp) && exp > Date.now();
  } catch (e) {
    return false;
  }
}

/* ───────────────────────── 회원 게이트 유틸 ───────────────────────── */

function hmacHex(key, msg) {
  const crypto = getNodeCrypto();
  if (!crypto) return '';
  return crypto.createHmac('sha256', key).update(String(msg), 'utf8').digest('hex');
}

function sigEqualHex(a, b) {
  const crypto = getNodeCrypto();
  if (!crypto || !a || !b) return false;
  const ha = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hb = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  try {
    return crypto.timingSafeEqual(ha, hb);
  } catch (e) {
    return false;
  }
}

function hexToBytes(hex) {
  const s = String(hex == null ? '' : hex);
  if (s.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(s)) return null;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  return out;
}

function strToBytes(s) {
  const str = String(s == null ? '' : s);
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 255;
  return out;
}

function bytesToStr(bytes) {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('utf8');
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function memberKeys(secret) {
  return {
    enc: hmacHex(secret, MEMBER_ENC_CONTEXT),
    sig: hmacHex(secret, MEMBER_SIG_CONTEXT),
    mk: hmacHex(secret, MEMBER_MK_CONTEXT),
  };
}

/** 쿠키 안에 넣는 회원 구분 해시(비가역 · 앞 12자리 hex) — 이름+뒷4자리만으로 같은 기기·다른 기기에서 동일 */
function memberKeyOf(secret, name, last4) {
  const mk = hmacHex(memberKeys(secret).mk, nameKey(name) + '|' + String(last4 || ''));
  return mk.slice(0, 12);
}

/** AES-256-GCM AAD — 토큰의 iat·exp 에 묶어 만료·발급시각 변조를 막는다 */
function memberAad(iat, exp) {
  return MEMBER_VERSION + '|' + iat + '|' + exp;
}

/** 8주 고정 회원 쿠키 토큰 v2.<iat>.<exp>.<iv>.<ct>.<tag>.<sig> — 최소 세션(이름·뒷4자리·memberKey 해시)을 AES-256-GCM 으로 암호화 */
function createMemberToken(secret, nowMs, session) {
  const crypto = getNodeCrypto();
  if (!crypto || !secret || String(secret).trim().length < SESSION_SECRET_MIN_LEN) return null;
  const name = normMemberName(session && session.name).slice(0, MEMBER_NAME_MAX);
  const last4 = phoneDigits(session && session.last4).slice(-4);
  if (!name || !/^\d{4}$/.test(last4)) return null;
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const iat = Math.floor(now / 1000);
  const exp = iat + MEMBER_TTL_S;
  const keys = memberKeys(secret);
  const ivHex = crypto.randomBytes(12).toString('hex');
  const plain = JSON.stringify({ n: name, l: last4, k: memberKeyOf(secret, name, last4) });
  const cipher = crypto.createCipheriv('aes-256-gcm', hexToBytes(keys.enc), hexToBytes(ivHex));
  cipher.setAAD(strToBytes(memberAad(iat, exp)));
  const enc = cipher.update(strToBytes(plain));
  cipher.final();
  const tag = cipher.getAuthTag();
  const payload = MEMBER_VERSION + '.' + iat + '.' + exp + '.' + ivHex + '.' + bytesToHex(enc) + '.' + bytesToHex(tag);
  const sig = hmacHex(keys.sig, payload);
  return { token: payload + '.' + sig, iat: iat * 1000, exp: exp * 1000 };
}

function verifyMemberToken(token, secret, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  if (!secret || String(secret).trim().length < SESSION_SECRET_MIN_LEN) return { ok: false, reason: 'missing' };
  if (typeof token !== 'string' || !token) return { ok: false, reason: 'missing' };
  const parts = token.split('.');
  if (parts.length !== 7) return { ok: false, reason: 'malformed' };
  const [ver, iatStr, expStr, ivHex, ctHex, tagHex, sig] = parts;
  if (ver !== MEMBER_VERSION) return { ok: false, reason: 'malformed' };
  if (!/^\d{10,16}$/.test(iatStr) || !/^\d{10,16}$/.test(expStr)) return { ok: false, reason: 'malformed' };
  if (!/^[0-9a-f]{24}$/.test(ivHex) || !/^[0-9a-f]{32}$/.test(tagHex)) return { ok: false, reason: 'malformed' };
  if (!ctHex || !/^(?:[0-9a-f]{2})+$/.test(ctHex) || ctHex.length > 4096) return { ok: false, reason: 'malformed' };
  if (!/^[0-9a-f]{64}$/.test(sig)) return { ok: false, reason: 'malformed' };
  const keys = memberKeys(secret);
  const expected = hmacHex(keys.sig, ver + '.' + iatStr + '.' + expStr + '.' + ivHex + '.' + ctHex + '.' + tagHex);
  if (!sigEqualHex(sig, expected)) return { ok: false, reason: 'bad_sig' };
  const iat = Number(iatStr);
  const exp = Number(expStr);
  const nowSec = Math.floor(now / 1000);
  if (!isFinite(exp) || exp <= nowSec) return { ok: false, reason: 'expired' };
  if (exp - iat !== MEMBER_TTL_S) return { ok: false, reason: 'malformed' };
  if (iat > nowSec + 60) return { ok: false, reason: 'malformed' };
  const crypto = getNodeCrypto();
  if (!crypto) return { ok: false, reason: 'missing' };
  let payload = null;
  try {
    const dec = crypto.createDecipheriv('aes-256-gcm', hexToBytes(keys.enc), hexToBytes(ivHex));
    dec.setAAD(strToBytes(memberAad(iat, exp)));
    dec.setAuthTag(hexToBytes(tagHex));
    const pt = dec.update(hexToBytes(ctHex));
    dec.final();
    payload = JSON.parse(bytesToStr(pt));
  } catch (e) {
    return { ok: false, reason: 'bad_cipher' };
  }
  if (!isPlainObject(payload)) return { ok: false, reason: 'malformed' };
  const name = normMemberName(payload.n).slice(0, MEMBER_NAME_MAX);
  const last4 = phoneDigits(payload.l);
  if (!name || !/^\d{4}$/.test(last4)) return { ok: false, reason: 'malformed' };
  const k = String(payload.k || '');
  if (!sigEqualHex(k, memberKeyOf(secret, name, last4))) return { ok: false, reason: 'bad_member' };
  return { ok: true, iat: iat * 1000, exp: exp * 1000, session: { name: name, last4: last4, memberKey: k } };
}

/** 요청 쿠키의 회원 세션(복호화된 최소 정보) — 없거나 무효면 null. api/records.js 도 같은 규칙으로 검증한다. */
function memberSessionOf(req, env, nowMs) {
  const secret = String((env && env.SESSION_SECRET) || '');
  const token = parseCookieHeader(headerValue(req, 'cookie'))[MEMBER_COOKIE] || '';
  const v = verifyMemberToken(token, secret, nowMs);
  return v.ok ? v.session : null;
}

function isMemberRequest(req, env, nowMs) {
  return !!memberSessionOf(req, env, nowMs);
}

/** dot_team_read (/tv 8자리 읽기 코드 쿠키) — api/team.js 와 같은 서명 규칙: HMAC-SHA256(SESSION_SECRET, 'dot-team-read-v1:' + TEAM_READ_CODE) */
function isTeamReadRequest(req, env, nowMs) {
  try {
    const code = String((env && env.TEAM_READ_CODE) || '').trim();
    const secret = String((env && env.SESSION_SECRET) || '');
    if (!code || secret.trim().length < SESSION_SECRET_MIN_LEN) return false;
    const token = parseCookieHeader(headerValue(req, 'cookie'))[TEAM_READ_COOKIE] || '';
    const parts = token.split('.');
    if (parts.length !== 4) return false;
    const [ver, expStr, nonce, sig] = parts;
    if (ver !== SESSION_VERSION) return false;
    if (!/^\d{10,16}$/.test(expStr)) return false;
    if (!/^[a-f0-9]{16,64}$/.test(nonce)) return false;
    if (!/^[a-f0-9]{64}$/.test(sig)) return false;
    const key = hmacHex(secret, TEAM_READ_CONTEXT + ':' + code);
    const expected = hmacHex(key, ver + '.' + expStr + '.' + nonce);
    if (!sigEqualHex(sig, expected)) return false;
    const exp = Number(expStr);
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    return isFinite(exp) && exp > now;
  } catch (e) {
    return false;
  }
}

function buildMemberCookie(token, maxAgeSec, secure) {
  return (
    MEMBER_COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + Math.floor(maxAgeSec) + (secure ? '; Secure' : '')
  );
}

function buildClearMemberCookie(secure) {
  return (
    MEMBER_COOKIE + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT' + (secure ? '; Secure' : '')
  );
}

function appendSetCookie(res, cookie) {
  if (!cookie) return;
  const prev = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  const next = prev == null ? cookie : Array.isArray(prev) ? prev.concat([cookie]) : [prev, cookie];
  res.setHeader('Set-Cookie', next);
}

function isLocalHost(req) {
  const host = headerValue(req, 'host').toLowerCase().replace(/^\[|\]$/g, '');
  const name = host.split(':')[0];
  return name === 'localhost' || name === '127.0.0.1' || name === '::1';
}

function clientIp(req) {
  const xff = headerValue(req, 'x-forwarded-for');
  if (xff) return xff.split(',')[0].trim() || 'unknown';
  const sock = req && req.socket;
  return (sock && (sock.remoteAddress || sock.address)) || 'unknown';
}

/** POST 출처 검사 — Origin 이 있으면 Host 와 같은 출처만 허용 (api/team.js 와 같은 규칙) */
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

function readBody(req, maxBytes) {
  const limit = typeof maxBytes === 'number' && maxBytes > 0 ? maxBytes : LOGIN_BODY_MAX_BYTES;
  return new Promise((resolve, reject) => {
    if (req && req.body !== undefined && req.body !== null) {
      if (typeof req.body === 'string') {
        if (req.body.length > limit) return reject(new ApiError(413, 'too_large', '요청 본문이 너무 큽니다.'));
        return resolve(req.body);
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

/* 로그인 속도 제한 — 같은 IP 1분에 10회까지 (인메모리) */
const loginAttempts = new Map();
function loginRateState(ip, now) {
  let arr = loginAttempts.get(ip);
  if (!arr) {
    arr = [];
    loginAttempts.set(ip, arr);
  }
  const cutoff = now - LOGIN_RATE_WINDOW_MS;
  while (arr.length && arr[0] <= cutoff) arr.shift();
  return arr;
}
function loginRateExceeded(ip, now) {
  return loginRateState(ip, now).length >= LOGIN_RATE_MAX;
}
function noteLoginAttempt(ip, now) {
  if (loginAttempts.size > 5000) loginAttempts.clear();
  loginRateState(ip, now).push(now);
}

function normMemberName(v) {
  let s = String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  try {
    s = s.normalize('NFC');
  } catch (e) {}
  return s;
}

function nameKey(v) {
  return normMemberName(v).toLowerCase();
}

function phoneDigits(v) {
  return String(v == null ? '' : v).replace(/\D/g, '');
}

function validateLoginInput(input) {
  if (!isPlainObject(input)) {
    return { ok: false, status: 400, error: 'bad_request', field: 'body', message: '요청 본문은 JSON 객체여야 합니다.' };
  }
  const name = normMemberName(input.name);
  if (!name) return { ok: false, status: 400, error: 'bad_request', field: 'name', message: '이름을 입력해 주세요.' };
  if (name.length > MEMBER_NAME_MAX) return { ok: false, status: 400, error: 'bad_request', field: 'name', message: '이름이 너무 깁니다.' };
  const phone = phoneDigits(input.phone);
  if (!MEMBER_PHONE_RE.test(phone)) {
    return { ok: false, status: 400, error: 'bad_request', field: 'phone', message: '휴대폰 번호를 정확히 입력해 주세요.' };
  }
  return { ok: true, name: name, phone: phone };
}

/** 바디코디 Open API 읽기 전용 GET /members?phone=... — Authorization: Bearer (키를 URL 에 넣지 않는다) · 8초 타임아웃 */
async function bodycodiLookupMembers(apiKey, phone) {
  const out = [];
  for (let page = 1; page <= BODYCODI_MAX_PAGES; page++) {
    const url = new URL(BODYCODI_BASE_URL + '/members');
    url.searchParams.set('phone', phone);
    url.searchParams.set('page', String(page));
    url.searchParams.set('size', String(BODYCODI_PAGE_SIZE));
    let res;
    try {
      res = await fetchWithTimeout(
        url.toString(),
        { method: 'GET', headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' } },
        BODYCODI_TIMEOUT_MS
      );
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
      throw new ApiError(aborted ? 504 : 502, aborted ? 'upstream_timeout' : 'upstream_unreachable', LOGIN_MSG_UPSTREAM);
    }
    let text = '';
    try {
      text = await res.text();
    } catch (e) {
      text = '';
    }
    if (!res.ok) throw new ApiError(502, 'upstream_http', LOGIN_MSG_UPSTREAM);
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      json = null;
    }
    if (!isPlainObject(json) || !Array.isArray(json.data)) throw new ApiError(502, 'upstream_bad_json', LOGIN_MSG_UPSTREAM);
    for (let i = 0; i < json.data.length; i++) {
      if (isPlainObject(json.data[i])) out.push(json.data[i]);
    }
    if (json.hasMore !== true) break;
  }
  return out;
}

function findMatchingMember(list, name, phone) {
  const wantName = nameKey(name);
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!isPlainObject(m)) continue;
    if (phoneDigits(m.phone) !== phone) continue;
    if (nameKey(m.name) !== wantName) continue;
    return m;
  }
  return null;
}

async function handlePost(req, res, env, q) {
  if (!isSameOriginPost(req)) {
    return send(res, 403, { ok: false, error: 'bad_origin', message: '다른 출처에서 보낸 요청은 처리할 수 없습니다.' });
  }
  let raw = '';
  try {
    raw = await readBody(req, LOGIN_BODY_MAX_BYTES);
  } catch (err) {
    if (err instanceof ApiError) return send(res, err.status, { ok: false, error: err.code, message: err.message });
    return send(res, 400, { ok: false, error: 'bad_request', message: '요청 본문을 읽지 못했습니다.' });
  }
  let input = {};
  if (raw) {
    try {
      input = JSON.parse(raw);
    } catch (e) {
      return send(res, 400, { ok: false, error: 'bad_request', field: 'body', message: '요청 본문이 JSON 이 아닙니다.' });
    }
  }
  if (!isPlainObject(input)) {
    return send(res, 400, { ok: false, error: 'bad_request', field: 'body', message: '요청 본문은 JSON 객체여야 합니다.' });
  }
  const action = String(q.get('action') || input.action || '').trim().toLowerCase();
  const secure = !isLocalHost(req);
  const now = Date.now();
  const sessionSecret = String(env.SESSION_SECRET || '');

  if (action === 'session') {
    const coach = isCoachRequest(req, env);
    const read = isTeamReadRequest(req, env, now);
    const member = isMemberRequest(req, env, now);
    return send(res, 200, { ok: true, authenticated: !!(coach || read || member), member: member, coach: coach, read: read });
  }

  if (action === 'logout') {
    appendSetCookie(res, buildClearMemberCookie(secure));
    return send(res, 200, { ok: true });
  }

  if (action === 'login') {
    const ip = clientIp(req);
    const nowMs = Date.now();
    if (loginRateExceeded(ip, nowMs)) {
      return send(res, 429, { ok: false, error: 'rate_limited', message: '시도가 너무 많아요. 잠시 후 다시 시도해 주세요.' });
    }
    noteLoginAttempt(ip, nowMs);
    const v = validateLoginInput(input);
    if (!v.ok) return send(res, v.status, { ok: false, error: v.error, field: v.field, message: v.message });
    const apiKey = String(env.BODYCODI_API_KEY || '').trim();
    if (!apiKey) {
      return send(res, 503, { ok: false, error: 'not_configured', message: '회원 확인 설정이 아직 안 돼 있어요.' });
    }
    if (!sessionSecret.trim()) {
      return send(res, 503, { ok: false, error: 'missing_env', message: 'Vercel 환경변수 SESSION_SECRET 이 설정되지 않았습니다.', missing_env: 'SESSION_SECRET' });
    }
    if (sessionSecret.trim().length < SESSION_SECRET_MIN_LEN) {
      return send(res, 503, { ok: false, error: 'weak_env', message: 'Vercel 환경변수 SESSION_SECRET 은 랜덤 32자 이상이어야 합니다.', missing_env: 'SESSION_SECRET' });
    }
    const list = await bodycodiLookupMembers(apiKey, v.phone);
    const member = findMatchingMember(list, v.name, v.phone);
    if (!member) {
      return send(res, 401, { ok: false, error: 'member_not_found', message: LOGIN_MSG_MISMATCH });
    }
    if (member.status !== 'ACTIVE' || member.hasActivePass !== true) {
      return send(res, 403, { ok: false, error: 'no_active_pass', message: LOGIN_MSG_NO_PASS });
    }
    const t = createMemberToken(sessionSecret, Date.now(), { name: normMemberName(member.name), last4: v.phone.slice(-4) });
    if (!t) return send(res, 503, { ok: false, error: 'missing_env', message: 'Vercel 환경변수 SESSION_SECRET 이 설정되지 않았습니다.', missing_env: 'SESSION_SECRET' });
    appendSetCookie(res, buildMemberCookie(t.token, MEMBER_TTL_S, secure));
    return send(res, 200, { ok: true, authenticated: true, member: true, exp: t.exp });
  }

  return send(res, 400, { ok: false, error: 'bad_request', message: '알 수 없는 요청입니다.' });
}

/** 공개 응답에서만 코치 전용 TITLE(와드 유형·스페셜 제목)을 뺀다 — 시트·검색·달력용 preview 는 그대로 */
function stripPublicTitles(body) {
  if (!isPlainObject(body)) return body;
  delete body.title;
  if (isPlainObject(body.special)) delete body.special.title;
  if (isPlainObject(body.days)) {
    Object.keys(body.days).forEach((d) => {
      const day = body.days[d];
      if (!isPlainObject(day)) return;
      delete day.title;
      delete day.specialTitle;
      if (isPlainObject(day.specialInfo)) delete day.specialInfo.title;
    });
  }
  return body;
}

function send(res, status, body, cacheControl) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', cacheControl || 'no-store');
  res.end(JSON.stringify(body));
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 8000);
  try {
    return await fetch(url, Object.assign({}, options || {}, { signal: ctrl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

/* ───────────────────────── 분류·제목 정리 ───────────────────────── */

const CLASS_PATTERNS = [
  [/스페셜|special/i, '스페셜 클래스'],
  [/스트렝스|strength/i, '스트렝스'],
  [/하이브리드|hybrid/i, '하이브리드'],
  [/컨디셔닝|conditioning/i, '컨디셔닝'],
];

/** 시트 셀의 수업 종류 표기를 TV 로고 매칭에 쓰는 이름으로 맞춘다. */
function normalizeClassType(raw) {
  const s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (/^[-\u2013\u2014]+$/.test(s) || /^\(\s*-\s*\)$/.test(s)) return '';
  const hits = CLASS_PATTERNS.filter(([re]) => re.test(s)).map(([, name]) => name);
  if (hits.length === 1) return hits[0];
  return s; // 여러 종류가 섞인 표기는 원문 유지 (프런트에서 첫 키워드로 로고 선택)
}

/* ───────────────────────── 본문(lines) 공통 정리 ───────────────────────── */

function trimBlankLines(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].kind === 'blank') start++;
  while (end > start && lines[end - 1].kind === 'blank') end--;
  return lines.slice(start, end);
}

function linesToBody(lines) {
  return lines.map((l) => (l.kind === 'blank' ? '' : l.text || '')).join('\n');
}

/* ───────────────────────── 구글 시트 어댑터 ───────────────────────── */

/** RFC4180 스타일 CSV → 2차원 배열 (따옴표 안 줄바꿈·쉼표·"" 처리) */
function parseCsv(text) {
  const src = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function sheetSourceFromEnv(env) {
  // 1) 통합 Apps Script 웹 앱 (비공개 운영 시트) — WOD_SCRIPT_URL 우선, 없으면 RECORDS_SCRIPT_URL
  const scriptUrl = String(env.WOD_SCRIPT_URL || '').trim() || String(env.RECORDS_SCRIPT_URL || '').trim();
  if (scriptUrl) {
    let u = null;
    try {
      u = new URL(scriptUrl);
    } catch (e) {
      u = null;
    }
    if (!u || u.protocol !== 'https:') return { kind: 'bad_script', url: scriptUrl };
    return { kind: 'script', url: scriptUrl };
  }
  // 2) 구버전: 공개 JSON / CSV / 시트 id
  const jsonUrl = String(env.GOOGLE_SHEET_JSON_URL || '').trim();
  if (jsonUrl) return { kind: 'json', url: jsonUrl };
  const csvUrl = String(env.GOOGLE_SHEET_CSV_URL || '').trim();
  if (csvUrl) return { kind: 'csv', url: csvUrl };
  const id = String(env.GOOGLE_SHEET_ID || '').trim();
  if (id) {
    const gid = String(env.GOOGLE_SHEET_GID || '').trim() || DEFAULT_SHEET_GID;
    return {
      kind: 'csv',
      url: 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(id) + '/export?format=csv&gid=' + encodeURIComponent(gid),
    };
  }
  return null;
}

/* ───────────── Apps Script 통합 웹 앱 (mode=wod) 어댑터 ───────────── */

async function fetchScriptJson(src, env, extraParams, date, timeoutMs) {
  const secret = String(env.WOD_API_SECRET || '').trim() || String(env.RECORDS_API_SECRET || '').trim();
  const url = new URL(src.url);
  Object.keys(extraParams || {}).forEach((k) => url.searchParams.set(k, extraParams[k]));
  if (secret) url.searchParams.set('secret', secret);
  url.searchParams.set('_t', String(Date.now())); // Apps Script 응답 캐시 방지

  let res;
  try {
    res = await fetchWithTimeout(
      url.toString(),
      { redirect: 'follow', headers: { Accept: 'application/json' } },
      timeoutMs || 12000
    );
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
    throw new ApiError(
      502,
      aborted ? 'upstream_timeout' : 'upstream_unreachable',
      '스케줄 저장소(Apps Script)에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'
    );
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
    const msg = String(json.message || '').slice(0, 200);
    if (code === 'no_wod') {
      throw new ApiError(404, 'no_wod', (date || nextDate(extraParams)) + ' 에 해당하는 스케줄이 없습니다.', {
        date: date || nextDate(extraParams),
        source: 'sheet',
        holiday: !!json.holiday,
        special: normalizeSpecial(json.special),
      });
    }
    if (code === 'unauthorized') {
      throw new ApiError(
        502,
        'upstream_unauthorized',
        'Vercel WOD_API_SECRET(또는 RECORDS_API_SECRET) 과 Apps Script 스크립트 속성 API_SECRET 이 일치하지 않습니다.'
      );
    }
    if (code === 'bad_request') throw new ApiError(400, 'bad_request', msg || '요청 날짜가 올바르지 않습니다.', { date });
    if (code === 'tab_missing') {
      throw new ApiError(502, 'upstream_tab_missing', msg || '운영 시트의 스케줄 탭을 찾을 수 없습니다.');
    }
    throw new ApiError(502, 'upstream_error', msg || '스케줄 저장소가 오류를 반환했습니다.');
  }
  return json;
}

function nextDate(extraParams) {
  return extraParams && extraParams.date ? extraParams.date : '';
}

async function fetchScriptSource(src, env, date) {
  return fetchScriptJson(src, env, { mode: 'wod', date }, date);
}

async function fetchScriptAll(src, env) {
  return fetchScriptJson(src, env, { mode: 'wod_all' }, '', 12000);
}

/** Apps Script mode=wod 응답(파싱된 항목) 또는 rows 그리드 → api/wod.js 공통 entry 모양 */
function entryFromScriptJson(json, date) {
  if (!isPlainObject(json)) return null;
  const src = isPlainObject(json.entry) ? json.entry : json;
  const hasFields = ['classType', 'title', 'subtitle', 'body'].some((k) => src[k] != null);
  if (hasFields) {
    const classType = normalizeClassType(src.classType);
    const title = cellValueText(src.title != null ? src.title : src.subtitle).trim();
    const body = cellValueText(src.body);
    if (classType || title || body.trim()) {
      // 3-4월 통합 스케줄 같은 빈 서식(수업 종류만 있고 제목·본문이 비어 있는 날)은 스케줄 없음으로 본다 — 휴강은 안내 줄이 있어 걸리지 않는다
      if (classType && !/휴강|휴무|휴관/.test(classType) && !title && !body.trim()) return null;
      return {
        date,
        classType,
        title,
        body,
        updatedAt: cellValueText(src.updatedAt).trim() || null,
        tab: cellValueText(src.tab || json.tab).trim() || null,
        row: typeof src.row === 'number' ? src.row : null,
        col: typeof src.col === 'number' ? src.col : null,
      };
    }
  }
  // 호환: rows / values / data 2차원 배열이 오면 기존 3행 블록 파서에 넘긴다
  const grid = Array.isArray(json.rows) ? json.rows : Array.isArray(json.values) ? json.values : Array.isArray(json.data) ? json.data : null;
  if (grid) {
    const e = entriesFromGrid(grid, date);
    if (e) return e;
  }
  return null;
}

async function fetchSheetSource(src) {
  let res;
  try {
    res = await fetchWithTimeout(src.url, { redirect: 'follow', headers: { Accept: src.kind === 'json' ? 'application/json, text/plain, */*' : 'text/csv, text/plain, */*' } }, 9000);
  } catch (err) {
    throw new ApiError(502, 'sheet_unreachable', '구글 시트에 연결하지 못했습니다: ' + (err && err.message ? err.message : err));
  }
  const text = await res.text();
  if (!res.ok) {
    throw new ApiError(502, 'sheet_error', '구글 시트 응답 오류 ' + res.status + ': ' + text.slice(0, 160));
  }
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  if (ct.indexOf('text/html') >= 0 || trimmed[0] === '<') {
    throw new ApiError(
      502,
      'sheet_not_public',
      '구글 시트가 공개 CSV로 열리지 않습니다 (로그인/권한 페이지). 시트 공유를 "링크가 있는 모든 사용자 · 뷰어"로 두거나 Apps Script JSON URL을 GOOGLE_SHEET_JSON_URL에 넣어 주세요.'
    );
  }
  if (src.kind === 'json') {
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new ApiError(502, 'sheet_bad_json', 'GOOGLE_SHEET_JSON_URL 응답이 JSON이 아닙니다.');
    }
    return { kind: 'json', json };
  }
  return { kind: 'grid', grid: parseCsv(text) };
}

const FIELD_ALIASES = {
  date: ['date', '날짜', '일자', '일시', 'day', '수업일', '수업날짜'],
  classType: ['classtype', 'class', 'type', '종류', '수업종류', '클래스', '구분', 'category'],
  title: ['title', '제목', '콘텐츠이름', '콘텐츠명', 'name', '이름', 'subtitle', '부제', '포맷', '헤드라인'],
  body: ['body', '본문', '내용', 'wod', 'program', '프로그램', 'text', 'content', '와드'],
  updatedAt: ['updatedat', 'updated', '수정일', '수정시간', 'lasteditedtime', 'timestamp', '갱신'],
};

function normalizeHeader(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/[\s_\-\[\]()]+/g, '');
}

function findFieldKey(record, field) {
  const aliases = FIELD_ALIASES[field].map(normalizeHeader);
  const keys = Object.keys(record || {});
  for (const k of keys) {
    if (aliases.indexOf(normalizeHeader(k)) >= 0) return k;
  }
  return null;
}

function cellValueText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(cellValueText).join('\n');
  if (typeof v === 'object') return v.text != null ? String(v.text) : v.value != null ? String(v.value) : '';
  return '';
}

/** '1/4 (월) | 스트렝스' · '2027-01-04' · '2027. 1. 4.' · '1/4/2027' · 구글시트 serial 등 → 날짜 매칭 */
function parseDateCell(raw) {
  const first = cellValueText(raw).replace(/\r\n?/g, '\n').split('\n').map((s) => s.trim()).find(Boolean) || '';
  if (!first) return null;
  let m;
  // 2027-01-04 / 2027.1.4 / 2027/1/4
  if ((m = /^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})/.exec(first))) {
    return { y: +m[1], m: +m[2], d: +m[3], classType: tailClassType(first) };
  }
  // 2027년 1월 4일
  if ((m = /^(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일?/.exec(first))) {
    return { y: +m[1], m: +m[2], d: +m[3], classType: tailClassType(first) };
  }
  // 1/4/2027 (M/D/YYYY)
  if ((m = /^(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})/.exec(first))) {
    return { y: +m[3], m: +m[1], d: +m[2], classType: tailClassType(first) };
  }
  // 1/4 (월) | 스트렝스 · 1.4 · 1월 4일
  if ((m = /^(\d{1,2})\s*(\/|\.|월)\s*(\d{1,2})\s*(?:일)?\s*(?:\(([^)]*)\))?\s*(?:\|\s*(.*))?$/.exec(first))) {
    return { y: null, m: +m[1], d: +m[3], weekday: m[4] || '', classType: m[5] != null ? m[5] : '' };
  }
  // 구글 시트 serial 숫자 (1899-12-30 기준)
  if (/^\d{5}(\.\d+)?$/.test(first)) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(parseFloat(first)) * 86400000);
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), classType: '' };
  }
  return null;
}

function tailClassType(first) {
  const idx = first.indexOf('|');
  return idx >= 0 ? first.slice(idx + 1).trim() : '';
}

function dateCellMatches(parsed, want) {
  if (!parsed) return false;
  if (parsed.m !== want.m || parsed.d !== want.d) return false;
  if (parsed.y != null && parsed.y !== want.y) return false;
  return true;
}

// 본문 안의 포맷(형식) 줄 — 회원 화면에서 베이지·살짝 작게 강조한다 (예: Team of 3 · E15M 30min, For Time (Time Cap 20 min), 10 min AMRAP)
const FORMAT_LINE_RE = /(team\s+of\s*\d|for\s*time|for\s*reps|\bEMOM\b|\bE\d+M(?:OM)?\b|\bAMRAP\b|time\s*cap|\bRemain(?:ing)?\s*Time\s*:|\d+\s*min(?:ute)?s?\s*on\b|\bEvery\s+\d|\d+\s*(?:min|m)\s*on\s*\/|\bTabata\b|\bChipper\b|\bRounds?\b\s*\d|on\s+the\s+minute|\d+\s*min(?:ute)?s?\s*AMRAP)/i;

function isWodFormatLine(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return false;
  if (/^(?:\d+|[A-Z])[.)]\s+/.test(t)) return false;
  return FORMAT_LINE_RE.test(t);
}

function sheetBodyToLines(bodyText) {
  const raw = cellValueText(bodyText).replace(/\r\n?/g, '\n');
  const lines = [];
  let inNote = false;
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.replace(/\s+$/, '');
    const t = line.trim();
    if (!t) {
      lines.push({ kind: 'blank' });
      continue;
    }
    if (/^[\u2500\u2501\u2014\u2013\-_=]{3,}$/.test(t)) {
      inNote = true;
      continue;
    }
    if (inNote || /^※/.test(t)) {
      lines.push({ kind: 'note', text: t });
      continue;
    }
    let m;
    if ((m = /^(\d+)\s*[.)]\s+(.*)$/.exec(t))) {
      lines.push({ kind: 'numbered', number: Number(m[1]), text: m[2] });
      continue;
    }
    if ((m = /^([A-Z])[.)]\s+(.*)$/.exec(t))) {
      lines.push({ kind: 'lettered', label: m[1], text: m[2] });
      continue;
    }
    if ((m = /^[•·▪◦●]\s*(.*)$/.exec(t))) {
      lines.push({ kind: 'bulleted', text: m[1] });
      continue;
    }
    if (/^\s{2,}/.test(line)) {
      lines.push({ kind: 'subline', text: t });
      continue;
    }
    if (isWodFormatLine(t)) {
      lines.push({ kind: 'paragraph', text: t, fmt: true });
      continue;
    }
    lines.push({ kind: 'paragraph', text: t });
  }
  return trimBlankLines(lines);
}

function entriesFromGrid(grid, date) {
  const want = splitDate(date);
  const rows = Array.isArray(grid) ? grid : [];
  if (!rows.length) return null;

  // 1) 표 형태 (헤더 행에 날짜 열 + 본문 열이 있는 경우)
  for (let r = 0; r < Math.min(rows.length, 12); r++) {
    const row = rows[r] || [];
    let dateCol = -1;
    let bodyCol = -1;
    let typeCol = -1;
    let titleCol = -1;
    let updatedCol = -1;
    row.forEach((cell, c) => {
      const h = normalizeHeader(cell);
      if (!h) return;
      const has = (field) => FIELD_ALIASES[field].map(normalizeHeader).indexOf(h) >= 0;
      if (dateCol < 0 && has('date')) dateCol = c;
      if (bodyCol < 0 && has('body')) bodyCol = c;
      if (typeCol < 0 && has('classType')) typeCol = c;
      if (titleCol < 0 && has('title')) titleCol = c;
      if (updatedCol < 0 && has('updatedAt')) updatedCol = c;
    });
    if (dateCol >= 0 && (bodyCol >= 0 || titleCol >= 0)) {
      const found = [];
      for (let i = r + 1; i < rows.length; i++) {
        const line = rows[i] || [];
        const parsed = parseDateCell(line[dateCol]);
        if (!dateCellMatches(parsed, want)) continue;
        found.push({
          date: date,
          classType: normalizeClassType(typeCol >= 0 ? line[typeCol] : parsed && parsed.classType),
          title: cellValueText(titleCol >= 0 ? line[titleCol] : '').trim(),
          body: cellValueText(bodyCol >= 0 ? line[bodyCol] : ''),
          updatedAt: updatedCol >= 0 ? cellValueText(line[updatedCol]).trim() || null : null,
        });
      }
      if (found.length) return found[0];
      return null;
    }
  }

  // 2) 주간 블록 형태: 날짜/종류 행, 바로 아래 부제 행, 그 아래 본문 행
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    for (let c = 1; c < row.length; c++) {
      const parsed = parseDateCell(row[c]);
      if (!dateCellMatches(parsed, want)) continue;
      const classType = normalizeClassType(parsed.classType);
      if (!classType) continue; // '(-)' · '-'(휴무 표기) 등은 수업 없음
      const next1 = rows[r + 1] || [];
      const next2 = rows[r + 2] || [];
      return {
        date: date,
        classType: classType,
        title: cellValueText(next1[c]).trim(),
        body: cellValueText(next2[c]),
        updatedAt: null,
        row: r + 1,
        col: c + 1,
      };
    }
  }
  return null;
}

function entryFromRecord(record, date) {
  const want = splitDate(date);
  const dateKey = findFieldKey(record, 'date');
  const parsed = parseDateCell(dateKey ? record[dateKey] : '');
  if (!dateCellMatches(parsed, want)) return null;
  const get = (field) => {
    const k = findFieldKey(record, field);
    return k ? cellValueText(record[k]) : '';
  };
  const classType = normalizeClassType(get('classType') || (parsed && parsed.classType));
  const body = get('body');
  const title = get('title').trim();
  if (!classType && !title && !body.trim()) return null;
  return {
    date: date,
    classType: classType,
    title: title,
    body: body,
    updatedAt: get('updatedAt').trim() || null,
  };
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** '-', '(-)', 빈칸 같은 '없음' 표시가 아닌 실제 내용인지 (Apps Script isMeaningfulText_ 와 같은 규칙) */
function meaningfulText(v) {
  const s = cellValueText(v).trim();
  if (!s) return false;
  if (/^[-\u2013\u2014]+$/.test(s)) return false;
  if (/^\(\s*-?\s*\)$/.test(s)) return false;
  return true;
}

/** normalizeSpecial 결과({ title, body, lines }) → 요약용 { title, hasBody } */
function specialInfoOf(sp) {
  if (!sp) return null;
  const hasBody = Array.isArray(sp.lines)
    ? sp.lines.some((l) => l && l.kind !== 'blank' && String(l.text || '').trim())
    : meaningfulText(sp.body);
  return { title: sp.title || '', hasBody: hasBody };
}

/** wod_all specials 배열의 한 행({ date, title, body, hasBody? }) → { title, hasBody } (내용 없으면 null) */
function specialInfoFrom(raw) {
  if (!isPlainObject(raw)) return null;
  const title = cellValueText(raw.title).trim();
  const bodyRaw = cellValueText(raw.body);
  const hasBody = meaningfulText(bodyRaw) || raw.hasBody === true;
  if (!title && !hasBody) return null;
  return { title: title, hasBody: hasBody };
}

/** 날짜 요약(days[d])에 스페셜 정보를 붙인다 — 정규 와드가 있는 날에도 specialInfo 가 붙는다 */
function mergeSpecialIntoSummary(sum, info, withBodies, specialBodyRaw) {
  sum.special = true;
  sum.specialTitle = info.title || '';
  sum.specialInfo = { title: info.title || '', hasBody: !!info.hasBody };
  if (!sum.preview && info.title) sum.preview = info.title;
  if (withBodies && meaningfulText(specialBodyRaw)) sum.specialBody = cellValueText(specialBodyRaw).slice(0, BODY_MAX_CHARS);
  return sum;
}

/** 정규 와드 없이 스페셜만 있는 날의 요약 항목 */
function specialOnlySummary(date, info, withBodies, specialBodyRaw) {
  const out = {
    ok: true,
    date,
    classType: '',
    title: '',
    holiday: false,
    special: true,
    specialTitle: info.title || '',
    specialInfo: { title: info.title || '', hasBody: !!info.hasBody },
    hasBody: false,
    preview: info.title || '',
  };
  if (withBodies) out.body = '';
  if (withBodies && meaningfulText(specialBodyRaw)) out.specialBody = cellValueText(specialBodyRaw).slice(0, BODY_MAX_CHARS);
  return out;
}

/** Apps Script special({ tab, row, title, body }) → /tv 가 정규 와드와 같은 렌더러로 그릴 수 있는 모양(lines 포함). 없으면 null. */
function normalizeSpecial(raw) {
  if (!isPlainObject(raw)) return null;
  const title = cellValueText(raw.title).trim();
  const bodyRaw = cellValueText(raw.body);
  const lines = sheetBodyToLines(bodyRaw);
  const hasBody = lines.some((l) => l && l.kind !== 'blank' && String(l.text || '').trim());
  if (!title && !hasBody) return null;
  return {
    tab: cellValueText(raw.tab).trim() || null,
    row: typeof raw.row === 'number' ? raw.row : null,
    title,
    body: hasBody ? linesToBody(lines) : bodyRaw,
    lines,
  };
}

/** JSON 응답(Apps Script 등)에서 레코드/그리드/날짜맵 중 하나를 뽑아 해당 날짜 항목을 찾는다. */
function entryFromJson(json, date) {
  if (json == null) return null;
  if (typeof json === 'string') {
    return entriesFromGrid(parseCsv(json), date);
  }
  if (Array.isArray(json)) {
    if (!json.length) return null;
    if (Array.isArray(json[0])) return entriesFromGrid(json, date);
    if (isPlainObject(json[0])) {
      for (const rec of json) {
        const e = entryFromRecord(rec, date);
        if (e) return e;
      }
      return null;
    }
    return null;
  }
  if (!isPlainObject(json)) return null;

  if (typeof json.csv === 'string') return entriesFromGrid(parseCsv(json.csv), date);
  if (typeof json.text === 'string') return entriesFromGrid(parseCsv(json.text), date);

  const listKeys = ['rows', 'data', 'items', 'records', 'values', 'results'];
  for (const k of listKeys) {
    const v = json[k];
    if (Array.isArray(v) && v.length) return entryFromJson(v, date);
  }

  // 날짜 키 맵: { "2027-01-04": { classType, title, body }, ... }
  const dateKeys = Object.keys(json).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k));
  if (dateKeys.length) {
    const want = splitDate(date);
    for (const k of dateKeys) {
      const p = parseDateCell(k);
      if (!dateCellMatches(p, want)) continue;
      const v = json[k];
      if (v == null) return null;
      if (typeof v === 'string') return { date, classType: '', title: '', body: v, updatedAt: null };
      if (isPlainObject(v)) {
        const e = entryFromRecord(Object.assign({ date: k }, v), date);
        if (e) return e;
      }
    }
    return null;
  }

  // 단일 레코드: { date:"2027-01-04", classType, title, body }
  if (Object.keys(json).length) {
    const e = entryFromRecord(json, date);
    if (e) return e;
  }
  return null;
}

async function fromSheet(env, date) {
  const src = sheetSourceFromEnv(env);
  if (!src) {
    throw new ApiError(
      503,
      'missing_env',
      'RECORDS_SCRIPT_URL(또는 WOD_SCRIPT_URL) 또는 GOOGLE_SHEET_CSV_URL / GOOGLE_SHEET_ID 환경변수가 필요합니다.',
      { missing_env: 'RECORDS_SCRIPT_URL', date }
    );
  }
  if (src.kind === 'bad_script') {
    throw new ApiError(
      503,
      'bad_env',
      'RECORDS_SCRIPT_URL(또는 WOD_SCRIPT_URL) 은 https:// 로 시작하는 Apps Script 웹 앱 URL 이어야 합니다.',
      { missing_env: 'RECORDS_SCRIPT_URL', date }
    );
  }

  let entry = null;
  let special = null;
  const meta = {};
  if (src.kind === 'script') {
    const json = await fetchScriptSource(src, env, date);
    entry = entryFromScriptJson(json, date);
    special = normalizeSpecial(json.special);
    if (entry) {
      if (entry.tab) meta.tab = entry.tab;
      if (entry.row) meta.row = entry.row;
      if (entry.col) meta.col = entry.col;
    }
  } else {
    const payload = await fetchSheetSource(src);
    entry = payload.kind === 'grid' ? entriesFromGrid(payload.grid, date) : entryFromJson(payload.json, date);
    if (entry && entry.row) {
      meta.row = entry.row;
      meta.col = entry.col;
    }
  }
  if (!entry) {
    throw new ApiError(404, 'no_wod', date + ' 에 해당하는 시트 일정이 없습니다.', { date, source: 'sheet', special: special });
  }
  const lines = sheetBodyToLines(entry.body);
  return {
    ok: true,
    source: 'sheet',
    date: date,
    classType: entry.classType || '',
    title: entry.title || '',
    body: linesToBody(lines),
    lines,
    updatedAt: entry.updatedAt || new Date().toISOString(),
    meta,
    special,
  };
}

/* ───────────────────────── 주간·월간 범위 조회 (from~to) ───────────────────────── */

function diffDays(from, to) {
  const a = splitDate(from);
  const b = splitDate(to);
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
}

function listDates(from, to) {
  const out = [];
  const span = diffDays(from, to);
  for (let i = 0; i <= span; i++) {
    const p = splitDate(from);
    const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + i));
    out.push(dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0') + '-' + String(dt.getUTCDate()).padStart(2, '0'));
  }
  return out;
}

function isSunday(date) {
  const p = splitDate(date);
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() === 0;
}

/** 한 날짜의 와드 항목 → 주간/월간 목록용 요약 (기본은 본문 전체를 내리지 않는다)
 *  includeBody=true 면 화면 표시용 원문 body 도 함께 내린다 (/edit 전후 이력 조회용). */
function summarizeEntry(entry, date, includeBody) {
  const classType = normalizeClassType(entry && entry.classType);
  const title = cellValueText(entry && entry.title).trim();
  const body = cellValueText(entry && entry.body);
  const lines = sheetBodyToLines(body);
  const hasBody = lines.some((l) => l && l.kind !== 'blank' && String(l.text || '').trim());
  const holiday = classType === '휴강' || classType === '휴무' || classType === '휴관' || (!classType && /휴강|휴무|휴관/.test(title));
  let preview = '';
  const first = lines.find((l) => l.kind !== 'blank' && String(l.text || '').trim());
  if (hasBody && first) preview = String(first.text).trim();
  else if (title) preview = title;
  const out = {
    ok: true,
    date,
    classType,
    title,
    holiday,
    special: false,
    specialTitle: '',
    hasBody,
    preview: preview.slice(0, 90),
  };
  if (includeBody) out.body = body.slice(0, BODY_MAX_CHARS);
  return out;
}

function summarizeScriptDay(json, date, includeBody) {
  const entry = entryFromScriptJson(json, date);
  const sp = normalizeSpecial(json && json.special);
  const base = entry
    ? summarizeEntry(entry, date, includeBody)
    : { ok: true, date, classType: '', title: '', holiday: false, special: false, specialTitle: '', hasBody: false, preview: '' };
  if (sp) {
    base.special = true;
    base.specialTitle = sp.title || '';
    base.specialInfo = specialInfoOf(sp);
    if (!base.preview) base.preview = sp.title || '';
  }
  if (!entry && !sp) return null;
  return base;
}

/** 날짜 1건 조회 (짧은 범위·누락 날짜 확인용) — 실패해도 예외를 던지지 않고 null */
async function probeScriptDay(src, env, date, includeBody) {
  try {
    const json = await fetchScriptJson(src, env, { mode: 'wod', date }, date, PROBE_TIMEOUT_MS);
    return summarizeScriptDay(json, date, includeBody);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'upstream_unauthorized') throw err; // secret 설정 오류는 숨기지 않는다
    if (err instanceof ApiError && err.code === 'no_wod') {
      const ex = err.extra || {};
      const sp = ex.special || null;
      if (sp) {
        return { ok: true, date, classType: '', title: '', holiday: !!ex.holiday, special: true, specialTitle: sp.title || '', specialInfo: specialInfoOf(sp), hasBody: false, preview: sp.title || '' };
      }
      if (ex.holiday) {
        return { ok: true, date, classType: '휴강', title: '휴강', holiday: true, special: false, specialTitle: '', hasBody: false, preview: '' };
      }
      return null;
    }
    return null;
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i], i);
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) workers.push(worker());
  await Promise.all(workers);
  return out;
}

async function fromSheetRange(env, from, to, opts) {
  const withBodies = !!(opts && opts.bodies); // ?bodies=1 — /edit 전후 등장 이력이 본문의 동작명을 읽을 때
  const fresh = !!(opts && opts.fresh);       // ?fresh= — 서버 메모리 캐시(wod_all·날짜별 요약)를 건너뛰고 새로 받는다
  const src = sheetSourceFromEnv(env);
  if (!src) {
    throw new ApiError(
      503,
      'missing_env',
      'RECORDS_SCRIPT_URL(또는 WOD_SCRIPT_URL) 또는 GOOGLE_SHEET_CSV_URL / GOOGLE_SHEET_ID 환경변수가 필요합니다.',
      { missing_env: 'RECORDS_SCRIPT_URL', from, to }
    );
  }
  if (src.kind === 'bad_script') {
    throw new ApiError(
      503,
      'bad_env',
      'RECORDS_SCRIPT_URL(또는 WOD_SCRIPT_URL) 은 https:// 로 시작하는 Apps Script 웹 앱 URL 이어야 합니다.',
      { missing_env: 'RECORDS_SCRIPT_URL', from, to }
    );
  }

  const dates = listDates(from, to);
  const days = {};

  if (src.kind !== 'script') {
    // 구버전 공개 CSV·JSON 경로 — 시트 1번만 받아 날짜별로 찾는다
    const payload = await fetchSheetSource(src);
    dates.forEach((d) => {
      const entry = payload.kind === 'grid' ? entriesFromGrid(payload.grid, d) : entryFromJson(payload.json, d);
      if (entry) days[d] = summarizeEntry(entry, d, withBodies);
    });
    return { ok: true, source: 'sheet', from, to, count: Object.keys(days).length, days };
  }

  // 1) 긴 범위(월간)만 전체 스케줄 목록(mode=wod_all)을 1번 호출해 한 번에 받는다.
  //    짧은 범위(주간)는 날짜별 조회로 스페셜·휴강까지 정확히 받으므로 wod_all 을 부르지 않는다.
  let entries = null;
  let specials = null; // wod_all 응답의 specials 배열 — 구버전 Apps Script(필드 없음)면 null
  if (dates.length > SHORT_RANGE_DAYS) {
    if (!fresh && wodAllCache.entries && Date.now() - wodAllCache.at < WOD_ALL_TTL_MS) {
      entries = wodAllCache.entries;
      specials = Array.isArray(wodAllCache.specials) ? wodAllCache.specials : null;
    } else {
      try {
        const json = await fetchScriptAll(src, env);
        entries = Array.isArray(json && json.entries) ? json.entries : [];
        specials = Array.isArray(json && json.specials) ? json.specials : null;
        wodAllCache = { at: Date.now(), entries, specials };
      } catch (err) {
        entries = null;
        throw err;
      }
    }
  }
  if (entries) {
    entries.forEach((e) => {
      const d = e && e.date;
      if (!d || !isValidDate(d) || d < from || d > to) return;
      days[d] = summarizeEntry(e, d, withBodies);
    });
  }

  // 1-b) 새 Apps Script(v1.5.0+)가 내려준 specials 를 range 안 날짜별로 합친다.
  //      정규 와드가 있는 날에도 붙고, 정규 와드 없이 스페셜만 있는 날도 항목을 만든다.
  const hasSpecialsList = specials !== null;
  if (hasSpecialsList) {
    const seenSpecial = {};
    specials.forEach((raw) => {
      const d = cellValueText(raw && raw.date).trim();
      if (!isValidDate(d) || d < from || d > to || seenSpecial[d]) return;
      const info = specialInfoFrom(raw);
      if (!info) return;
      seenSpecial[d] = true;
      const bodyRaw = cellValueText(raw.body);
      if (days[d]) mergeSpecialIntoSummary(days[d], info, withBodies, bodyRaw);
      else days[d] = specialOnlySummary(d, info, withBodies, bodyRaw);
    });
  }

  // 2) 짧은 범위(주간)는 모든 날짜를 날짜별로 확인해 스페셜·휴강까지 정확히 받는다.
  //    긴 범위(월간)는 specials 가 없는 구버전 Apps Script 응답일 때만 빈 평일 일부를 추가 확인한다.
  let probeDates = [];
  if (dates.length <= SHORT_RANGE_DAYS) {
    probeDates = dates.slice();
  } else if (!hasSpecialsList && entries && Object.keys(days).length) {
    const foundDates = Object.keys(days).sort();
    const minFound = foundDates[0];
    const maxFound = foundDates[foundDates.length - 1];
    probeDates = dates.filter((d) => d >= minFound && d <= maxFound && !days[d] && !isSunday(d)).slice(0, RANGE_PROBE_LIMIT);
  }

  const knownDates = probeDates.filter((d) => {
    if (fresh) return true; // fresh 요청은 날짜별 요약 캐시도 건너뛴다
    const c = daySummaryCache.get(d);
    if (c && Date.now() - c.at < DAY_SUMMARY_TTL_MS) {
      if (c.summary) days[d] = withBodies ? Object.assign({}, c.summary, { body: c.body != null ? c.body : '' }) : c.summary;
      return false;
    }
    return true;
  });

  if (knownDates.length) {
    await mapLimit(knownDates, PROBE_CONCURRENCY, async (d) => {
      // 캐시에는 본문까지 담아 두고, 응답에는 요청(?bodies=1)에 따라 본문을 붙이거나 뺀다
      const summary = await probeScriptDay(src, env, d, true);
      let body = null;
      let plain = summary;
      if (summary && typeof summary.body === 'string') {
        body = summary.body;
        plain = Object.assign({}, summary);
        delete plain.body;
      }
      daySummaryCache.set(d, { at: Date.now(), summary: plain, body: body });
      if (summary) days[d] = withBodies ? summary : plain;
    });
  }

  // 날짜순으로 정리
  const sorted = {};
  Object.keys(days).sort().forEach((d) => { sorted[d] = days[d]; });
  return { ok: true, source: 'sheet', from, to, count: Object.keys(sorted).length, days: sorted };
}

/* ───────────────────────── 핸들러 ───────────────────────── */

module.exports = async function handler(req, res) {
  try {
    const method = String((req && req.method) || 'GET').toUpperCase();
    const env = process.env || {};
    const url = new URL(String((req && req.url) || '/api/wod'), 'http://localhost');
    const q = url.searchParams;

    // 0) POST — 회원 로그인 · 세션 확인 · 로그아웃
    if (method === 'POST') {
      return await handlePost(req, res, env, q);
    }
    if (method !== 'GET' && method !== 'HEAD') {
      return send(res, 405, { ok: false, error: 'method_not_allowed', message: 'GET only' });
    }

    const fresh = isFreshFlag(q.get('fresh')); // ?fresh=1 — 서버 메모리 캐시 우회

    // 1) 선택적 접근 키 보호 (WOD_ACCESS_KEY 가 있을 때만 — 기존 그대로)
    const token = String(env.WOD_ACCESS_KEY || '').trim();
    const keyOk = !!token && safeEqual(q.get('key') || '', token);
    if (token && !keyOk) {
      return send(res, 401, {
        ok: false,
        error: 'unauthorized',
        message: 'WOD_ACCESS_KEY 가 설정되어 있어 ?key=... 가 필요합니다.',
      });
    }

    // 1-b) 회원 게이트 — dot_coach_session · dot_team_read · dot_wod_member · (레거시) WOD_ACCESS_KEY 중 하나 필요
    const coach = isCoachRequest(req, env);
    const teamRead = isTeamReadRequest(req, env);
    const member = isMemberRequest(req, env);
    if (!coach && !teamRead && !member && !keyOk) {
      return send(res, 401, { ok: false, error: 'unauthorized', message: '회원 확인 후 이용해 주세요.' });
    }

    // 2-1) 주간·월간 범위 조회: ?from=YYYY-MM-DD&to=YYYY-MM-DD
    const fromQ = String(q.get('from') || '').trim();
    const toQ = String(q.get('to') || '').trim();
    if (fromQ || toQ) {
      if (!isValidDate(fromQ) || !isValidDate(toQ)) {
        return send(res, 400, { ok: false, error: 'bad_request', message: 'from·to 는 YYYY-MM-DD 형식이어야 합니다.' });
      }
      if (fromQ > toQ) {
        return send(res, 400, { ok: false, error: 'bad_request', message: 'from 은 to 보다 늦을 수 없습니다.' });
      }
      if (diffDays(fromQ, toQ) + 1 > RANGE_MAX_DAYS) {
        return send(res, 400, { ok: false, error: 'bad_request', message: '한 번에 최대 ' + RANGE_MAX_DAYS + '일까지 조회할 수 있습니다.' });
      }
      const withBodies = /^(?:1|true|yes|on)$/i.test(String(q.get('bodies') || '').trim());
      const rangeBody = await fromSheetRange(env, fromQ, toQ, { bodies: withBodies, fresh });
      if (!coach) stripPublicTitles(rangeBody);
      return send(res, 200, rangeBody, 'no-store');
    }

    // 2) 날짜 (없으면 한국시간 오늘)
    let date = String(q.get('date') || '').trim();
    if (!date) date = kstToday();
    if (!isValidDate(date)) {
      return send(res, 400, { ok: false, error: 'bad_request', message: 'date 는 YYYY-MM-DD 형식이어야 합니다.', date: date });
    }

    // 3) 구글 시트 소스 (통합 Apps Script 우선, 없으면 공개 CSV·JSON)
    const body = await fromSheet(env, date);
    if (!coach) stripPublicTitles(body);

    return send(res, 200, body, 'no-store');
  } catch (err) {
    if (err instanceof ApiError) {
      const payload = Object.assign(
        { ok: false, error: err.code, message: err.message },
        err.extra || {}
      );
      // 404 extra 의 special 에도 코치 전용 제목이 들어 있다 — 공개 요청에는 싣지 않는다
      let coachReq = false;
      try {
        coachReq = isCoachRequest(req, process.env || {});
        if (!coachReq && payload && isPlainObject(payload.special)) delete payload.special.title;
      } catch (e2) {}
      // 인증된 응답이므로 오류도 CDN 에 캐시하지 않는다.
      return send(res, err.status, payload, 'no-store');
    }
    return send(res, 500, { ok: false, error: 'internal_error', message: String((err && err.message) || err) });
  }
};

/* 테스트용 내부 함수 노출 (Vercel 런타임에서는 handler 만 쓰인다) */
module.exports._internals = {
  kstToday,
  isValidDate,
  parseCsv,
  parseDateCell,
  sheetBodyToLines,
  entriesFromGrid,
  entryFromJson,
  entryFromScriptJson,
  normalizeSpecial,
  specialInfoOf,
  specialInfoFrom,
  mergeSpecialIntoSummary,
  specialOnlySummary,
  sheetSourceFromEnv,
  normalizeClassType,
  linesToBody,
  isWodFormatLine,
  diffDays,
  listDates,
  isFreshFlag,
  summarizeEntry,
  summarizeScriptDay,
  fromSheetRange,
  MEMBER_COOKIE,
  MEMBER_TTL_S,
  createMemberToken,
  verifyMemberToken,
  memberSessionOf,
  memberKeys,
  memberKeyOf,
  isMemberRequest,
  isTeamReadRequest,
  isSameOriginPost,
  validateLoginInput,
  findMatchingMember,
  normMemberName,
  phoneDigits,
};
