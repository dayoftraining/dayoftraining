'use strict';

/**
 * /api/records — 회원 와드 기록 API (Vercel 서버리스 함수 · CJS · 외부 패키지 없음)
 *
 * 구글 시트 「회원기록」 탭과 Apps Script 웹 앱(wod/apps-script/Code.gs)을 프록시한다.
 * 시트 ID·이메일·전화번호·비밀값은 코드에 넣지 않는다. (공개 저장소)
 *
 * 환경변수 (값은 코드·GitHub에 넣지 않는다)
 *   RECORDS_SCRIPT_URL   (필수) Apps Script 웹 앱 URL (…/exec)
 *   RECORDS_API_SECRET   (선택) Apps Script 스크립트 속성 API_SECRET 과 같은 값
 *
 * 엔드포인트
 *   GET    /api/records?mode=board&date=YYYY-MM-DD   (dot_wod_member 세션 필수)
 *   GET    /api/records?mode=me                     (dot_wod_member 세션 필수)
 *   GET    /api/records?mode=health                 (공개 — 업스트림 상태)
 *   POST   /api/records  { action:"add", date, classType?, nickname?, public?, exercise, value, unit, note? }  (세션 필수)
 *   POST   /api/records  { action:"delete", id }                                              (세션 필수)
 *   POST   /api/records  { action:"nickname", nickname }   → 그 회원 기록의 닉네임 열 일괄 변경 (세션 필수)
 *   DELETE /api/records?id=...                                                                (세션 필수)
 *
 * 회원 확인(2027-01-02 · /wod 단일 로그인 · H2): dot_wod_member 쿠키(AES-256-GCM 최소 세션 · api/wod.js 와 같은 v2 규칙)가
 * 유효할 때만 board·me·모든 쓰기(add·delete·nickname)를 허용한다. 쿠키가 없거나 만료·변조면 401 unauthorized.
 * 이름·뒷4자리는 서버가 쿠키에서 꺼내 쓴다 — 클라이언트가 보내는 name/last4 는 무시한다(레거시 우회 경로 제거).
 *
 * 모든 응답은 Cache-Control: no-store.
 * 보드(mode=board) 응답에는 뒷 4자리와 메모를 넣지 않는다. 대신 회원 구분용 memberKey(비가역 해시),
 * 표시용 nickname·displayName(닉네임 || 실명)을 내려준다. 같은 이름 회원도 memberKey 로 구분한다.
 * 보드 공개(H1): public:false 로 저장된 기록은 보드에서 빠진다(Apps Script v25 board_ 필터 + 여기서도 안전 필터).
 *   업스트림(Apps Script)이 v25(1.15.0) 이상인지 ping 으로 확인해 me 응답의 supportsPrivacy 로 알려 주고,
 *   v25 미만(v24)에서는 public:false 저장을 거절(409 privacy_unavailable)해 비공개로 알고 쓴 기록이 공개로 새는 것을 막는다.
 */

const RECORDS_UNITS = ['kg', 'lb', '회', '라운드', '시간', 'cal', 'm'];
const DEFAULT_UNIT = 'kg';
const MAX_NICKNAME_CHARS = 16;
const PRIVACY_MIN_VERSION = '1.15.0';
const CAP_CACHE_TTL_MS = 60 * 1000;

/* ───── /wod 회원 세션 (api/wod.js 와 같은 v2 쿠키 규칙을 이 파일에서도 검증한다) ───── */
const MEMBER_COOKIE = 'dot_wod_member';
const MEMBER_VERSION = 'v2';
const MEMBER_ENC_CONTEXT = 'dot-wod-member-v2-enc';
const MEMBER_SIG_CONTEXT = 'dot-wod-member-v2-sig';
const MEMBER_MK_CONTEXT = 'dot-wod-member-v2-mk';
const MEMBER_TTL_S = 56 * 86400;
const MEMBER_NAME_MAX = 30;
const SESSION_SECRET_MIN_LEN = 32;
let nodeCryptoLib;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 12000;
const MAX_BODY_BYTES = 8192;

const RATE_LIMIT_MAX = 30; // 쓰기 요청: IP당
const RATE_LIMIT_WINDOW_MS = 60 * 1000;

class ApiError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra || {};
  }
}

/* ───────────────────────── 공통 유틸 ───────────────────────── */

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

function memberNameKey(v) {
  let s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  try {
    s = s.normalize('NFC');
  } catch (e) {}
  return s.toLowerCase();
}

function memberKeyOf(secret, name, last4) {
  return hmacHex(memberKeys(secret).mk, memberNameKey(name) + '|' + String(last4 || '')).slice(0, 12);
}

/** 쿠키 dot_wod_member (v2.<iat>.<exp>.<iv>.<ct>.<tag>.<sig>) 검증 → { name, last4, memberKey } 또는 null */
function verifyMemberToken(token, secret, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  if (!secret || String(secret).trim().length < SESSION_SECRET_MIN_LEN) return null;
  if (typeof token !== 'string' || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 7) return null;
  const [ver, iatStr, expStr, ivHex, ctHex, tagHex, sig] = parts;
  if (ver !== MEMBER_VERSION) return null;
  if (!/^\d{10,16}$/.test(iatStr) || !/^\d{10,16}$/.test(expStr)) return null;
  if (!/^[0-9a-f]{24}$/.test(ivHex) || !/^[0-9a-f]{32}$/.test(tagHex)) return null;
  if (!ctHex || !/^(?:[0-9a-f]{2})+$/.test(ctHex) || ctHex.length > 4096) return null;
  if (!/^[0-9a-f]{64}$/.test(sig)) return null;
  const keys = memberKeys(secret);
  const expected = hmacHex(keys.sig, ver + '.' + iatStr + '.' + expStr + '.' + ivHex + '.' + ctHex + '.' + tagHex);
  if (!sigEqualHex(sig, expected)) return null;
  const iat = Number(iatStr);
  const exp = Number(expStr);
  if (!isFinite(exp) || exp <= Math.floor(now / 1000)) return null;
  if (exp - iat !== MEMBER_TTL_S) return null;
  if (iat > Math.floor(now / 1000) + 60) return null;
  const crypto = getNodeCrypto();
  if (!crypto) return null;
  let payload = null;
  try {
    const dec = crypto.createDecipheriv('aes-256-gcm', hexToBytes(keys.enc), hexToBytes(ivHex));
    dec.setAAD(strToBytes(MEMBER_VERSION + '|' + iat + '|' + exp));
    dec.setAuthTag(hexToBytes(tagHex));
    const pt = dec.update(hexToBytes(ctHex));
    dec.final();
    payload = JSON.parse(bytesToStr(pt));
  } catch (e) {
    return null;
  }
  if (!isPlainObject(payload)) return null;
  const name = cleanText(payload.n).slice(0, MEMBER_NAME_MAX);
  const last4 = String(payload.l == null ? '' : payload.l).replace(/[^0-9]/g, '');
  if (!name || !/^\d{4}$/.test(last4)) return null;
  const k = String(payload.k || '');
  if (!sigEqualHex(k, memberKeyOf(secret, name, last4))) return null;
  return { name: name, last4: last4, memberKey: k };
}

function memberSessionOf(req, env) {
  const secret = String((env && env.SESSION_SECRET) || '');
  const token = parseCookieHeader(headerValue(req, 'cookie'))[MEMBER_COOKIE] || '';
  return verifyMemberToken(token, secret, Date.now());
}

/* ───── 업스트림 버전(보드 공개 지원 여부) — ping 결과를 잠시 캐시 ───── */
let upstreamCapCache = { key: '', at: 0, value: null };

function resetUpstreamCapCache() {
  upstreamCapCache = { key: '', at: 0, value: null };
}

/** '1.15.0' 처럼 점으로 구분된 버전 비교 — version >= min 이면 true */
function versionAtLeast(version, min) {
  const a = String(version || '').trim().split('.').map((x) => Number(x.replace(/[^0-9]/g, '')) || 0);
  const b = String(min || '').trim().split('.').map((x) => Number(x.replace(/[^0-9]/g, '')) || 0);
  if (!a.length || !a[0]) return false;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (av !== bv) return av > bv;
  }
  return true;
}

function kstToday(now) {
  return new Date((now ? now.getTime() : Date.now()) + KST_OFFSET_MS).toISOString().slice(0, 10);
}

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** 제어문자를 지우고 한 줄로 정리한다 (길이 자르기는 하지 않는다). */
function cleanText(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function charLen(s) {
  return Array.from(s).length;
}

/** 글자 수 기준으로 앞부분만 남긴다 (이모지 등 서로게이트도 안전). */
function clampChars(s, max) {
  const s2 = cleanText(s);
  return charLen(s2) > max ? Array.from(s2).slice(0, max).join('') : s2;
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** "1,000" · "97.5" → 숫자, 그 외 null */
function parseNumeric(v) {
  const s = String(v == null ? '' : v).trim().replace(/,/g, '');
  if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return isFinite(n) ? n : null;
}

/** 단위가 '시간' 일 때: "mm:ss" · "h:mm:ss" · 맨숫자(분) → 초. 실패하면 null */
function parseTimeSeconds(v) {
  const s = String(v == null ? '' : v).trim().replace(/,/g, '');
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s) * 60; // 맨숫자는 '분'으로 본다
  let m = /^(\d{1,2}):(\d{1,2})$/.exec(s); // mm:ss
  if (m) {
    const mm = Number(m[1]);
    const ss = Number(m[2]);
    if (ss >= 60) return null;
    return mm * 60 + ss;
  }
  m = /^(\d{1,2}):(\d{1,2}):(\d{1,2})$/.exec(s); // h:mm:ss
  if (m) {
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    const ss = Number(m[3]);
    if (mm >= 60 || ss >= 60) return null;
    return hh * 3600 + mm * 60 + ss;
  }
  return null;
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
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

/** 업스트림 Apps Script 가 보드 공개(v25 · 1.15.0)를 지원하는지 — ping 버전으로 확인, 잠시 캐시. 실패하면 false(안전). */
async function upstreamSupportsPrivacy(env) {
  const url = ensureConfigured(env);
  const key = url + '|' + String(env.RECORDS_API_SECRET || '');
  const now = Date.now();
  if (upstreamCapCache.key === key && now - upstreamCapCache.at < CAP_CACHE_TTL_MS && upstreamCapCache.value !== null) {
    return upstreamCapCache.value;
  }
  let supported = false;
  let ok = false;
  try {
    const up = await callUpstream(env, { method: 'GET', params: { mode: 'ping' } });
    supported = versionAtLeast(cleanText(up.version || ''), PRIVACY_MIN_VERSION);
    ok = true;
  } catch (e) {
    supported = false;
  }
  if (ok) upstreamCapCache = { key: key, at: now, value: supported };
  return supported;
}

/* ───────────────────────── Apps Script 호출 ───────────────────────── */

function upstreamError(status, code, message) {
  return new ApiError(status, code, message);
}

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
    throw new ApiError(502, aborted ? 'upstream_timeout' : 'upstream_unreachable', '기록 저장소(Apps Script)에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }

  let text = '';
  try {
    text = await res.text();
  } catch (e) {
    text = '';
  }

  if (!res.ok) {
    throw new ApiError(502, 'upstream_http', '기록 저장소 응답 오류 ' + res.status + ' 입니다.');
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
    const msg = cleanText(json.message || '');
    if (code === 'bad_request') throw new ApiError(400, 'bad_request', msg || '요청 값이 올바르지 않습니다.');
    if (code === 'forbidden') throw new ApiError(403, 'forbidden', msg || '이름 또는 뒷 4자리가 기록과 일치하지 않습니다.');
    if (code === 'not_found') throw new ApiError(404, 'not_found', msg || '해당 기록을 찾을 수 없습니다.');
    if (code === 'unauthorized') {
      throw new ApiError(502, 'upstream_unauthorized', 'Vercel RECORDS_API_SECRET 과 Apps Script 스크립트 속성 API_SECRET 이 일치하지 않습니다.');
    }
    if (code === 'tab_missing') {
      throw new ApiError(502, 'upstream_tab_missing', msg || '운영 시트에 "회원기록" 탭이 없습니다.');
    }
    throw new ApiError(502, 'upstream_error', msg || '기록 저장소가 오류를 반환했습니다.');
  }

  return json;
}

/* ───────────────────────── 레코드 정리·집계 ───────────────────────── */

/** 응답으로 나갈 수 있는 필드만 추린다. 뒷4자리(last4)·이름 등 민감 값은 여기서 절대 통과하지 않는다. */
function cleanRecord(raw) {
  const r = isPlainObject(raw) ? raw : {};
  const nickname = clampChars(r.nickname, MAX_NICKNAME_CHARS);
  const memberKeyRaw = cleanText(r.memberKey).toLowerCase();
  return {
    id: cleanText(r.id),
    date: cleanText(r.date),
    classType: cleanText(r.classType),
    name: cleanText(r.name),
    nickname,
    memberKey: /^[0-9a-f]{8,64}$/.test(memberKeyRaw) ? memberKeyRaw : '',
    displayName: cleanText(r.displayName) || nickname || cleanText(r.name),
    exercise: cleanText(r.exercise),
    value: cleanText(r.value),
    unit: cleanText(r.unit),
    note: cleanText(r.note),
    public: r.public !== false,
    createdAt: cleanText(r.createdAt),
  };
}

function exerciseKey(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function compareBoardEntries(a, b) {
  if (a.unit === '시간' && b.unit === '시간') {
    const at = parseTimeSeconds(a.value);
    const bt = parseTimeSeconds(b.value);
    if (at != null && bt != null && at !== bt) return at - bt; // 빠를수록 위
  }
  const an = parseNumeric(a.value);
  const bn = parseNumeric(b.value);
  if (an != null && bn != null && an !== bn) return bn - an; // 무거울수록/많을수록 위
  return String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.displayName || a.name).localeCompare(String(b.displayName || b.name), 'ko') || String(a.memberKey).localeCompare(String(b.memberKey));
}

/** 보드: 종목별 그룹. 뒷4자리·메모는 넣지 않는다. 같은 이름 회원은 memberKey 로 구분한다. */
function buildBoard(rawEntries) {
  const list = (Array.isArray(rawEntries) ? rawEntries : [])
    .map(cleanRecord)
    .filter((r) => r.public !== false) // 보드 공개 'N' 은 보드에서 빠진다 (구버전 Apps Script 안전 필터)
    .filter((r) => r.name && r.exercise && r.value !== '');

  const map = new Map();
  for (const r of list) {
    const key = exerciseKey(r.exercise);
    if (!map.has(key)) map.set(key, { exercise: r.exercise, entries: [] });
    const display = r.nickname || r.displayName || r.name;
    map.get(key).entries.push({
      id: r.id,
      name: display,
      displayName: display,
      nickname: r.nickname,
      memberKey: r.memberKey,
      value: r.value,
      unit: r.unit,
      classType: r.classType,
      createdAt: r.createdAt,
    });
  }

  const groups = Array.from(map.values());
  groups.forEach((g) => g.entries.sort(compareBoardEntries));
  groups.sort((a, b) => b.entries.length - a.entries.length || a.exercise.localeCompare(b.exercise, 'ko'));

  return { groups, total: list.length };
}

/** 내 기록: 날짜별 히스토리 + 종목·단위별 최고기록(PR) */
function buildMe(rawRecords) {
  const records = (Array.isArray(rawRecords) ? rawRecords : [])
    .map(cleanRecord)
    .filter((r) => r.exercise && r.value !== '');

  records.sort(
    (a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt))
  );

  const prMap = new Map();
  for (const r of records) {
    const key = exerciseKey(r.exercise) + '|' + (r.unit || '');
    let p = prMap.get(key);
    if (!p) {
      p = { exercise: r.exercise, unit: r.unit, count: 0, best: null };
      prMap.set(key, p);
    }
    p.count += 1;
    const isTime = r.unit === '시간';
    const metric = isTime ? parseTimeSeconds(r.value) : parseNumeric(r.value);
    if (metric == null) continue;
    if (!p.best || (isTime ? metric < p.best.metric : metric > p.best.metric)) {
      p.best = { metric, value: r.value, date: r.date, recordId: r.id };
    }
  }

  const prs = [];
  prMap.forEach((p) => {
    if (!p.best) return;
    prs.push({
      exercise: p.exercise,
      unit: p.unit,
      value: p.best.value,
      date: p.best.date,
      recordId: p.best.recordId,
      count: p.count,
    });
  });
  prs.sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.exercise.localeCompare(b.exercise, 'ko'));

  return { records, prs };
}

/* ───────────────────────── 입력 검증 ───────────────────────── */

function failField(field, message) {
  return { ok: false, field, message };
}

function failPayload(field, message) {
  return { ok: false, error: 'bad_request', field, message };
}

function validateIdentity(src) {
  const name = cleanText(src && src.name);
  const digits = String((src && src.last4) == null ? '' : src.last4).replace(/[^0-9]/g, '');

  if (!name) return failField('name', '이름을 입력해 주세요.');
  if (charLen(name) > 20) return failField('name', '이름은 20자 이하로 입력해 주세요.');
  if (!/^\d{4}$/.test(digits)) return failField('last4', '휴대폰 뒷 4자리(숫자 4자리)를 입력해 주세요.');
  return { ok: true, name, last4: digits };
}

/** H2: 회원 세션(dot_wod_member v2)의 이름·뒷4자리만 신원으로 쓴다 — 본문/쿼리의 name·last4 는 받지 않는다. */
function sessionIdentity(session) {
  if (!session || !session.name || !/^\d{4}$/.test(String(session.last4 || ''))) {
    return { ok: false, error: 'unauthorized', field: 'session', message: '회원 확인 후 이용해 주세요.' };
  }
  return { ok: true, name: cleanText(session.name), last4: String(session.last4) };
}

/** 입력의 public(보드 공개) 값 → true(공개)·false(비공개). 없으면 공개. */
function parsePublicFlag(v) {
  if (v === false || v === 0) return false;
  if (typeof v === 'string' && /^(n|no|false|0|off)$/i.test(v.trim())) return false;
  return true;
}

function validateAdd(input, session) {
  const dateRaw = cleanText(input.date);
  const date = dateRaw || kstToday();
  if (!isValidDate(date)) return failField('date', '날짜는 YYYY-MM-DD 형식이어야 합니다.');

  const idv = sessionIdentity(session);
  if (!idv.ok) return idv;

  const exercise = cleanText(input.exercise);
  if (!exercise) return failField('exercise', '종목을 입력해 주세요.');
  if (charLen(exercise) > 40) return failField('exercise', '종목은 40자 이하로 입력해 주세요.');

  const valueRaw = input.value == null ? '' : input.value;
  const value = cleanText(valueRaw);
  if (!value) return failField('value', '기록값을 입력해 주세요.');
  if (charLen(value) > 30) return failField('value', '기록값은 30자 이하로 입력해 주세요.');

  let unit = cleanText(input.unit);
  if (!unit) unit = DEFAULT_UNIT;
  if (charLen(unit) > 10) return failField('unit', '단위는 10자 이하로 입력해 주세요.');
  // L7: 허용 단위를 RECORDS_UNITS(kg·lb·회·라운드·시간·cal·m)와 일치시킨다
  if (RECORDS_UNITS.indexOf(unit) < 0) {
    return failField('unit', '단위는 ' + RECORDS_UNITS.join(', ') + ' 중 하나여야 합니다.');
  }
  // 시간 단위는 새 기록 저장 시 00:00(mm:ss) 형식만 허용한다 (과거 GET 조회 데이터는 그대로 반환)
  if (unit === '시간' && (!/^\d{1,2}:[0-5]\d$/.test(value) || /^0{1,2}:00$/.test(value))) {
    return failField('value', '시간은 00:00 형식으로 입력해 주세요. 예: 18:40');
  }

  const note = cleanText(input.note);
  if (charLen(note) > 300) return failField('note', '메모는 300자 이하로 입력해 주세요.');

  const classType = cleanText(input.classType);
  if (charLen(classType) > 30) return failField('classType', '수업종류는 30자 이하로 입력해 주세요.');

  const nickname = cleanText(input.nickname);
  if (charLen(nickname) > MAX_NICKNAME_CHARS) {
    return failField('nickname', '보드 닉네임은 ' + MAX_NICKNAME_CHARS + '자 이하로 입력해 주세요.');
  }

  const pub = parsePublicFlag(input.public);

  return {
    ok: true,
    data: { date, classType, name: idv.name, last4: idv.last4, nickname, exercise, value, unit, note, public: pub },
  };
}

function validateDelete(input, session) {
  const id = cleanText(input.id);
  if (!id) return failField('id', '기록ID 가 필요합니다.');
  if (charLen(id) > 40) return failField('id', '기록ID 가 올바르지 않습니다.');
  const idv = sessionIdentity(session);
  if (!idv.ok) return idv;
  return { ok: true, data: { id, name: idv.name, last4: idv.last4 } };
}

function validateNickname(input, session) {
  const nickname = cleanText(input.nickname);
  if (charLen(nickname) > MAX_NICKNAME_CHARS) {
    return failField('nickname', '보드 닉네임은 ' + MAX_NICKNAME_CHARS + '자 이하로 입력해 주세요.');
  }
  const idv = sessionIdentity(session);
  if (!idv.ok) return idv;
  return { ok: true, data: { name: idv.name, last4: idv.last4, nickname: nickname } };
}

/* ───────────────────────── 요청 본문·속도 제한 ───────────────────────── */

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
        return resolve(JSON.stringify(req.body));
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

const writeBuckets = new Map();

function clientIp(req) {
  const h = req && req.headers ? req.headers : {};
  const xff = h['x-forwarded-for'] || h['X-Forwarded-For'];
  if (xff) return String(Array.isArray(xff) ? xff[0] : xff).split(',')[0].trim() || 'unknown';
  const sock = req && req.socket;
  return (sock && (sock.remoteAddress || sock.address)) || 'unknown';
}

function allowWrite(ip, now) {
  const t = typeof now === 'number' ? now : Date.now();
  if (writeBuckets.size > 5000) writeBuckets.clear();
  const b = writeBuckets.get(ip);
  if (!b || t - b.start >= RATE_LIMIT_WINDOW_MS) {
    writeBuckets.set(ip, { start: t, count: 1 });
    return true;
  }
  if (b.count >= RATE_LIMIT_MAX) return false;
  b.count += 1;
  return true;
}

/* ───────────────────────── 핸들러 ───────────────────────── */

module.exports = async function handler(req, res) {
  try {
    const method = String((req && req.method) || 'GET').toUpperCase();
    const env = process.env || {};
    const url = new URL(String((req && req.url) || '/api/records'), 'http://localhost');
    const q = url.searchParams;

    if (method === 'OPTIONS') {
      send(res, 204, {});
      return;
    }
    if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') {
      send(res, 405, { ok: false, error: 'method_not_allowed', message: 'GET, POST, DELETE 만 지원합니다.' });
      return;
    }

    // 1) 환경변수 확인 — 없으면 모든 요청이 503 missing_env
    ensureConfigured(env);

    // 1-b) H2: dot_wod_member 세션 — health 를 뺀 모든 조회·쓰기에 필수. 이름·뒷4자리는 서버가 쿠키에서 꺼내 쓴다.
    const session = memberSessionOf(req, env);
    const unauthorized = { ok: false, error: 'unauthorized', message: '회원 확인 후 이용해 주세요.' };

    /* ── 읽기 ── */
    if (method === 'GET') {
      const mode = String(q.get('mode') || 'board').trim().toLowerCase();

      if (mode === 'health') {
        const up = await callUpstream(env, { method: 'GET', params: { mode: 'ping' } });
        send(res, 200, {
          ok: true,
          upstream: true,
          tab: cleanText(up.tab || ''),
          rows: typeof up.rows === 'number' ? up.rows : null,
          secretRequired: !!up.secretRequired,
          version: cleanText(up.version || ''),
          supportsPrivacy: versionAtLeast(cleanText(up.version || ''), PRIVACY_MIN_VERSION),
        });
        return;
      }

      // H2: board·me 모두 회원 세션 필수 (무인증 보드 열람 불가)
      if (!session) {
        send(res, 401, unauthorized);
        return;
      }

      if (mode === 'board') {
        const date = cleanText(q.get('date') || '') || kstToday();
        if (!isValidDate(date)) {
          send(res, 400, { ok: false, error: 'bad_request', field: 'date', message: 'date 는 YYYY-MM-DD 형식이어야 합니다.' });
          return;
        }
        const up = await callUpstream(env, { method: 'GET', params: { mode: 'board', date } });
        const board = buildBoard(up.entries);
        send(res, 200, { ok: true, date, count: board.total, groups: board.groups });
        return;
      }

      if (mode === 'me') {
        const v = { ok: true, name: cleanText(session.name), last4: String(session.last4) };
        const up = await callUpstream(env, { method: 'GET', params: { mode: 'me', name: v.name, last4: v.last4 } });
        const me = buildMe(up.records);
        // H1: 업스트림이 v25(1.15.0) 이상일 때만 보드 공개 체크·비공개 저장이 동작한다
        const supportsPrivacy = await upstreamSupportsPrivacy(env);
        send(res, 200, {
          ok: true,
          name: v.name,
          nickname: clampChars(up.nickname, MAX_NICKNAME_CHARS),
          count: me.records.length,
          prs: me.prs,
          records: me.records,
          supportsPrivacy: supportsPrivacy,
        });
        return;
      }

      send(res, 400, { ok: false, error: 'bad_request', field: 'mode', message: 'mode 는 board, me, health 중 하나여야 합니다.' });
      return;
    }

    /* ── 쓰기 ── */
    const ip = clientIp(req);
    if (!allowWrite(ip)) {
      send(res, 429, { ok: false, error: 'rate_limited', message: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
      return;
    }

    // H2: 모든 쓰기(add·delete·nickname)는 회원 세션 필수 — name+last4 레거시 경로 없음
    if (!session) {
      send(res, 401, unauthorized);
      return;
    }

    let input = {};
    if (method === 'DELETE') {
      input = { action: 'delete', id: q.get('id') };
    } else {
      const raw = await readBody(req);
      try {
        input = raw ? JSON.parse(raw) : {};
      } catch (e) {
        send(res, 400, { ok: false, error: 'bad_request', field: 'body', message: '요청 본문이 JSON 이 아닙니다.' });
        return;
      }
      if (!isPlainObject(input)) {
        send(res, 400, { ok: false, error: 'bad_request', field: 'body', message: '요청 본문은 JSON 객체여야 합니다.' });
        return;
      }
    }

    const action = String(input.action || 'add').trim().toLowerCase();

    if (action === 'nickname') {
      const v = validateNickname(input, session);
      if (!v.ok) {
        send(res, 400, failPayload(v.field, v.message));
        return;
      }
      await callUpstream(env, { method: 'POST', body: { action: 'set_nickname', name: v.data.name, last4: v.data.last4, nickname: v.data.nickname } });
      send(res, 200, { ok: true, nickname: v.data.nickname });
      return;
    }

    if (action === 'delete') {
      const v = validateDelete(input, session);
      if (!v.ok) {
        send(res, 400, failPayload(v.field, v.message));
        return;
      }
      await callUpstream(env, { method: 'POST', body: { action: 'delete', id: v.data.id, name: v.data.name, last4: v.data.last4 } });
      send(res, 200, { ok: true, deleted: true, id: v.data.id });
      return;
    }

    if (action === 'add') {
      const v = validateAdd(input, session);
      if (!v.ok) {
        send(res, 400, failPayload(v.field, v.message));
        return;
      }
      // H1: v25 배포 전(v24)에는 비공개 저장을 받지 않는다 — 공개로 저장된 줄 모르고 노출되는 일 방지
      if (v.data.public === false) {
        const canPrivate = await upstreamSupportsPrivacy(env);
        if (!canPrivate) {
          send(res, 409, { ok: false, error: 'privacy_unavailable', field: 'public', message: '지금은 비공개 저장을 쓸 수 없어요. 공개로 저장하거나 잠시 후 다시 시도해 주세요.' });
          return;
        }
      }
      const up = await callUpstream(env, { method: 'POST', body: Object.assign({ action: 'add' }, v.data) });
      const rec = cleanRecord(up.record || {});
      if (v.data.public === false && rec.public !== false) {
        // 업스트림이 비공개를 확인해 주지 않으면 성공으로 응답하지 않는다
        throw new ApiError(502, 'privacy_unconfirmed', '비공개 설정이 저장되지 않았어요. 공개로 저장됐을 수 있으니 내 기록을 확인해 주세요.');
      }
      send(res, 201, { ok: true, record: rec });
      return;
    }

    send(res, 400, { ok: false, error: 'bad_request', field: 'action', message: 'action 은 add, delete, nickname 중 하나여야 합니다.' });
  } catch (err) {
    if (err instanceof ApiError) {
      const payload = Object.assign({ ok: false, error: err.code, message: err.message }, err.extra || {});
      send(res, err.status, payload);
      return;
    }
    send(res, 500, { ok: false, error: 'internal_error', message: String((err && err.message) || err) });
  }
};

/* 테스트용 내부 함수 노출 (Vercel 런타임에서는 handler 만 쓰인다) */
module.exports._internals = {
  RECORDS_UNITS,
  MAX_NICKNAME_CHARS,
  kstToday,
  isValidDate,
  parseNumeric,
  parseTimeSeconds,
  cleanText,
  clampChars,
  cleanRecord,
  buildBoard,
  buildMe,
  validateAdd,
  validateDelete,
  validateNickname,
  validateIdentity,
  sessionIdentity,
  versionAtLeast,
  upstreamSupportsPrivacy,
  resetUpstreamCapCache,
  parsePublicFlag,
  verifyMemberToken,
  memberSessionOf,
  resetRateLimit() {
    writeBuckets.clear();
  },
};
