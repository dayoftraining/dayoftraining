'use strict';

/**
 * /api/wod — 센터 TV 와드(WOD) 실시간 API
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

const CACHE_OK = 's-maxage=60, stale-while-revalidate=30';
const CACHE_RANGE = 's-maxage=120, stale-while-revalidate=60';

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
const FORMAT_LINE_RE = /(team\s+of\s*\d|for\s*time|for\s*reps|\bEMOM\b|\bE\d+M(?:OM)?\b|\bAMRAP\b|time\s*cap|\d+\s*min(?:ute)?s?\s*on\b|\bEvery\s+\d|\d+\s*(?:min|m)\s*on\s*\/|\bTabata\b|\bChipper\b|\bRounds?\b\s*\d|on\s+the\s+minute|\d+\s*min(?:ute)?s?\s*AMRAP)/i;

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
    if (method !== 'GET' && method !== 'HEAD') {
      return send(res, 405, { ok: false, error: 'method_not_allowed', message: 'GET only' });
    }

    const env = process.env || {};
    const url = new URL(String((req && req.url) || '/api/wod'), 'http://localhost');
    const q = url.searchParams;
    const fresh = isFreshFlag(q.get('fresh')); // ?fresh=1 — 서버 메모리 캐시 우회 + Cache-Control: no-store

    // 1) 선택적 접근 키 보호 (WOD_ACCESS_KEY 가 있을 때만)
    const token = String(env.WOD_ACCESS_KEY || '').trim();
    if (token && !safeEqual(q.get('key') || '', token)) {
      return send(res, 401, {
        ok: false,
        error: 'unauthorized',
        message: 'WOD_ACCESS_KEY 가 설정되어 있어 ?key=... 가 필요합니다.',
      });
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
      const coach = isCoachRequest(req, env);
      if (!coach) stripPublicTitles(rangeBody);
      return send(res, 200, rangeBody, (fresh || coach) ? 'no-store' : CACHE_RANGE);
    }

    // 2) 날짜 (없으면 한국시간 오늘)
    let date = String(q.get('date') || '').trim();
    if (!date) date = kstToday();
    if (!isValidDate(date)) {
      return send(res, 400, { ok: false, error: 'bad_request', message: 'date 는 YYYY-MM-DD 형식이어야 합니다.', date: date });
    }

    // 3) 구글 시트 소스 (통합 Apps Script 우선, 없으면 공개 CSV·JSON)
    const body = await fromSheet(env, date);
    const coach = isCoachRequest(req, env);
    if (!coach) stripPublicTitles(body);

    return send(res, 200, body, (fresh || coach) ? 'no-store' : CACHE_OK);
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
      // 없는 날짜/잘못된 날짜는 잠깐 캐시해 시트 호출을 줄인다 (코치 응답은 캐시하지 않는다). 나머지는 캐시하지 않는다.
      const cache = (err.status === 404 && !coachReq) ? CACHE_OK : 'no-store';
      return send(res, err.status, payload, cache);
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
};
