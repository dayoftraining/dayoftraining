'use strict';

/**
 * /api/wod — 센터 TV 와드(WOD) 실시간 API
 *
 * GET /api/wod?date=YYYY-MM-DD (기본: 한국시간 오늘)
 *
 * 데이터 소스는 WOD_SOURCE 로 고른다.
 *   WOD_SOURCE=notion  (기본값) 노션 「데이오브 트레이닝 프로그램 캘린더」 DB
 *   WOD_SOURCE=sheet   구글 시트 「1-2월 통합 스케줄」 (CSV export 또는 Apps Script JSON)
 *
 * 두 소스 모두 같은 JSON 모양으로 응답한다.
 *   { ok, source, date, classType, title, body, lines, updatedAt }
 *
 * 환경변수 (값은 절대 코드에 넣지 않는다)
 *   NOTION_API_KEY          노션 내부 연동 토큰 (notion 사용 시 필수)
 *   NOTION_WOD_DB_ID        노션 DB(또는 데이터 소스) id — 비우면 기본 DB 사용
 *   NOTION_TV_TOKEN         (선택) 설정하면 ?key=... 가 맞을 때만 응답
 *   WOD_SOURCE              'notion'(기본) | 'sheet'
 *   WOD_SCRIPT_URL          (sheet, 우선) 통합 Apps Script 웹 앱 URL (…/exec) — /api/records 와 같은 배포
 *   RECORDS_SCRIPT_URL      (sheet, 대안) WOD_SCRIPT_URL 이 비어 있으면 이 값을 쓴다
 *   WOD_API_SECRET          (sheet, 선택) Apps Script 스크립트 속성 API_SECRET 값
 *   RECORDS_API_SECRET      (sheet, 대안) WOD_API_SECRET 이 비어 있으면 이 값을 쓴다
 *   GOOGLE_SHEET_JSON_URL   (sheet, 구버전) Apps Script 등 JSON 엔드포인트
 *   GOOGLE_SHEET_CSV_URL    (sheet, 구버전) 시트 CSV export URL
 *   GOOGLE_SHEET_ID         (sheet, 구버전 대안) 스프레드시트 id — CSV URL을 자동으로 만든다
 *   GOOGLE_SHEET_GID        (sheet, 선택) 탭 gid — 기본 공개 스케줄 탭
 *
 * 비공개 운영 시트의 스케줄 탭(「12월 임시 스케줄」·「1-2월 통합 스케줄」)은
 * apps-script 웹 앱의 mode=wod 를 통해서만 읽는다. 시트 전체를 공개로 열지 않는다.
 *
 * 외부 패키지 없음. Node 18+ 의 전역 fetch 를 쓴다.
 */

const NOTION_API_BASE = 'https://api.notion.com/v1';
// 「데이오브 트레이닝 프로그램 캘린더」 database id (데이터 소스 id 가 아님).
// 참고: 데이터 소스 id 는 36583b0d-ad5e-81c8-be17-000bfb245502 이고, 둘 중 어느 값을
// NOTION_WOD_DB_ID 로 넣어도 조회되도록 아래에서 두 엔드포인트를 순서대로 시도한다.
const DEFAULT_NOTION_DB_ID = '36583b0d-ad5e-80a1-b770-ea282e45fca3';
const DEFAULT_SHEET_GID = '101812731';

const NOTION_DATE_PROP = '날짜';
const NOTION_KIND_PROP = '종류';
const NOTION_TITLE_PROP = '콘텐츠 이름';
const REGULAR_TITLE = '정규 수업';

const CACHE_OK = 's-maxage=60, stale-while-revalidate=30';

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

/* ───────────────────────── 노션 어댑터 ───────────────────────── */

function richTextToString(rich) {
  if (!Array.isArray(rich)) return '';
  return rich
    .map((t) => {
      if (!t || typeof t !== 'object') return '';
      if (typeof t.plain_text === 'string') return t.plain_text;
      if (t.text && typeof t.text.content === 'string') return t.text.content;
      if (t.equation && typeof t.equation.expression === 'string') return t.equation.expression;
      return '';
    })
    .join('');
}

function notionBlockText(block) {
  const type = block && block.type;
  if (!type) return '';
  const data = block[type] || {};
  if (Array.isArray(data.rich_text)) return richTextToString(data.rich_text);
  if (type === 'child_page') return data.title || '';
  if (typeof data.url === 'string') return data.url;
  return '';
}

function isArchiveToggle(block) {
  return block && block.type === 'toggle' && /아카이브|archive/i.test(notionBlockText(block));
}

function notionErrorText(r) {
  const j = r && r.json;
  if (j && (j.code || j.message)) return [r.status, j.code, j.message].filter(Boolean).join(' ');
  return String((r && r.status) || '') + ' ' + String((r && r.text) || '').slice(0, 160);
}

async function notionFetch(path, key, version, init) {
  const options = Object.assign({ method: 'GET' }, init || {});
  const headers = Object.assign(
    {
      Authorization: 'Bearer ' + key,
      'Notion-Version': version,
      Accept: 'application/json',
    },
    options.body ? { 'Content-Type': 'application/json' } : {}
  );
  options.headers = headers;
  if (options.body && typeof options.body !== 'string') options.body = JSON.stringify(options.body);
  let res;
  try {
    res = await fetchWithTimeout(NOTION_API_BASE + path, options, 7000);
  } catch (err) {
    throw new ApiError(502, 'notion_unreachable', '노션 API에 연결하지 못했습니다: ' + (err && err.message ? err.message : err));
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (e) {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, text };
}

/**
 * 날짜가 같은 페이지들을 조회한다.
 * 1) 2022-06-28 버전의 /v1/databases/{id}/query (일반 DB id)
 * 2) 2025-09-03 버전의 /v1/data_sources/{id}/query (데이터 소스 id)
 */
async function notionQueryByDate(id, date, key) {
  const body = {
    filter: { property: NOTION_DATE_PROP, date: { equals: date } },
    page_size: 25,
  };
  const legacy = await notionFetch('/databases/' + encodeURIComponent(id) + '/query', key, '2022-06-28', {
    method: 'POST',
    body,
  });
  if (legacy.ok) return (legacy.json && legacy.json.results) || [];

  const ds = await notionFetch('/data_sources/' + encodeURIComponent(id) + '/query', key, '2025-09-03', {
    method: 'POST',
    body,
  });
  if (ds.ok) return (ds.json && ds.json.results) || [];

  // 마지막: id 가 데이터 소스 id 였다면 부모 database id 로 한 번 더.
  try {
    const info = await notionFetch('/data_sources/' + encodeURIComponent(id), key, '2025-09-03');
    const parentDb = info.ok && info.json && info.json.parent && info.json.parent.database_id;
    if (parentDb && parentDb !== id) {
      const retry = await notionFetch('/databases/' + encodeURIComponent(parentDb) + '/query', key, '2022-06-28', {
        method: 'POST',
        body,
      });
      if (retry.ok) return (retry.json && retry.json.results) || [];
    }
  } catch (e) {
    /* 아래에서 원래 오류를 보고한다 */
  }

  // 또는 id 가 database id 인데 legacy 경로가 막힌 경우: 데이터 소스 목록을 얻어 그 안으로 조회.
  try {
    const db = await notionFetch('/databases/' + encodeURIComponent(id), key, '2025-09-03');
    const sources = db.ok && db.json && Array.isArray(db.json.data_sources) ? db.json.data_sources : [];
    for (const src of sources) {
      if (!src || !src.id) continue;
      const retry = await notionFetch('/data_sources/' + encodeURIComponent(src.id) + '/query', key, '2025-09-03', {
        method: 'POST',
        body,
      });
      if (retry.ok) return (retry.json && retry.json.results) || [];
    }
  } catch (e) {
    /* 아래에서 원래 오류를 보고한다 */
  }

  throw new ApiError(502, 'notion_error', '노션 DB 조회 실패: ' + notionErrorText(legacy) + ' / ' + notionErrorText(ds));
}

async function notionBlockChildren(blockId, key, state) {
  const out = [];
  let cursor = null;
  do {
    state.calls += 1;
    if (state.calls > 16) break; // TV 응답이 늦어지지 않게 호출 수 상한
    const qs = new URLSearchParams({ page_size: '100' });
    if (cursor) qs.set('start_cursor', cursor);
    const r = await notionFetch('/blocks/' + encodeURIComponent(blockId) + '/children?' + qs.toString(), key, '2022-06-28');
    if (!r.ok) throw new ApiError(502, 'notion_error', '노션 본문 조회 실패: ' + notionErrorText(r));
    const data = r.json || {};
    (data.results || []).forEach((b) => out.push(b));
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return out;
}

async function notionLoadTree(blockId, key, state, depth) {
  const blocks = await notionBlockChildren(blockId, key, state);
  if (depth >= 3) return blocks;
  for (const b of blocks) {
    if (!b.has_children) continue;
    if (b.type === 'child_page' || b.type === 'child_database') continue;
    if (isArchiveToggle(b)) continue;
    b._children = await notionLoadTree(b.id, key, state, depth + 1);
  }
  return blocks;
}

function notionBlocksToLines(blocks, depth) {
  const lvl = depth || 0;
  const lines = [];
  let num = 0;
  const kidsOf = (b, nextLvl) => (b._children && b._children.length ? notionBlocksToLines(b._children, nextLvl) : []);

  for (const b of blocks) {
    const type = b.type || 'unsupported';
    const text = notionBlockText(b).replace(/\r\n?/g, '\n');
    switch (type) {
      case 'paragraph': {
        if (!text.trim()) {
          lines.push({ kind: 'blank' });
        } else {
          lines.push({ kind: lvl > 0 ? 'subline' : 'paragraph', text, depth: lvl });
          kidsOf(b, lvl + 1).forEach((l) => lines.push(l));
        }
        break;
      }
      case 'heading_1':
      case 'heading_2':
      case 'heading_3': {
        if (text.trim()) lines.push({ kind: 'heading', text, level: Number(type.slice(-1)) });
        break;
      }
      case 'numbered_list_item': {
        num += 1;
        if (text.trim()) {
          lines.push({ kind: 'numbered', number: num, text, depth: lvl });
          kidsOf(b, lvl + 1).forEach((l) => lines.push(l));
        }
        break;
      }
      case 'bulleted_list_item': {
        if (text.trim()) {
          lines.push({ kind: 'bulleted', text, depth: lvl });
          kidsOf(b, lvl + 1).forEach((l) => lines.push(l));
        }
        break;
      }
      case 'to_do': {
        if (text.trim()) {
          lines.push({ kind: 'todo', text, checked: !!(b[b.type] && b[b.type].checked) });
          kidsOf(b, lvl + 1).forEach((l) => lines.push(l));
        }
        break;
      }
      case 'toggle': {
        if (isArchiveToggle(b)) break; // '아카이브' 토글과 그 안의 옛 내용은 내보내지 않는다
        if (text.trim()) lines.push({ kind: lvl > 0 ? 'subline' : 'paragraph', text, depth: lvl });
        kidsOf(b, lvl + 1).forEach((l) => lines.push(l));
        break;
      }
      case 'quote':
      case 'callout':
      case 'code': {
        if (text.trim()) lines.push({ kind: 'paragraph', text });
        kidsOf(b, lvl + 1).forEach((l) => lines.push(l));
        break;
      }
      case 'divider':
        lines.push({ kind: 'blank' });
        break;
      case 'column_list':
      case 'column':
      case 'synced_block':
      case 'template':
      case 'link_preview':
        kidsOf(b, lvl).forEach((l) => lines.push(l));
        break;
      case 'child_page':
      case 'child_database':
      case 'image':
      case 'video':
      case 'file':
      case 'pdf':
      case 'bookmark':
      case 'embed':
      case 'table_of_contents':
      case 'breadcrumb':
      case 'unsupported':
        break;
      default: {
        if (text.trim()) lines.push({ kind: lvl > 0 ? 'subline' : 'paragraph', text, depth: lvl });
        else kidsOf(b, lvl + 1).forEach((l) => lines.push(l));
      }
    }
  }
  return lines;
}

function notionPropTitle(props, name) {
  const p = props && props[name];
  if (!p) return '';
  if (p.type === 'title' && Array.isArray(p.title)) return richTextToString(p.title).trim();
  if (Array.isArray(p.title)) return richTextToString(p.title).trim();
  return '';
}

function notionPropTitleAny(props) {
  const props2 = props || {};
  for (const key of Object.keys(props2)) {
    const p = props2[key];
    if (p && p.type === 'title' && Array.isArray(p.title)) return richTextToString(p.title).trim();
  }
  return '';
}

function notionPropSelect(props, name) {
  const p = props && props[name];
  if (!p) return '';
  if (p.type === 'select' && p.select) return p.select.name || '';
  if (p.type === 'status' && p.status) return p.status.name || '';
  return '';
}

function notionPropDate(props, name) {
  const p = props && props[name];
  if (p && p.type === 'date' && p.date) return p.date.start || '';
  return '';
}

function pickNotionPage(results) {
  if (!results.length) return null;
  const regular = results.find((r) => {
    const t = notionPropTitle(r.properties || {}, NOTION_TITLE_PROP) || notionPropTitleAny(r.properties || {});
    return t === REGULAR_TITLE;
  });
  if (regular) return regular;
  // '정규 수업' 이 없으면 가장 최근에 수정된 페이지 (스페셜 클래스·휴강 등)
  return results.slice().sort((a, b) => String(b.last_edited_time || '').localeCompare(String(a.last_edited_time || '')))[0];
}

async function fromNotion(env, date) {
  const key = String(env.NOTION_API_KEY || '').trim();
  if (!key) {
    throw new ApiError(503, 'missing_env', 'Vercel 환경변수 NOTION_API_KEY 가 설정되지 않았습니다.', {
      missing_env: 'NOTION_API_KEY',
      date,
    });
  }
  const dbId = String(env.NOTION_WOD_DB_ID || '').trim() || DEFAULT_NOTION_DB_ID;
  const results = await notionQueryByDate(dbId, date, key);
  const page = pickNotionPage(results);
  if (!page) {
    throw new ApiError(404, 'no_wod', date + ' 에 등록된 와드가 없습니다.', { date, source: 'notion' });
  }

  const props = page.properties || {};
  const title = notionPropTitle(props, NOTION_TITLE_PROP) || notionPropTitleAny(props);
  const classType = notionPropSelect(props, NOTION_KIND_PROP);
  const pageDate = notionPropDate(props, NOTION_DATE_PROP) || date;

  const state = { calls: 0 };
  const blocks = await notionLoadTree(page.id, key, state, 0);
  const lines = trimBlankLines(notionBlocksToLines(blocks, 0));

  return {
    ok: true,
    source: 'notion',
    date: pageDate,
    classType: classType || '',
    title: title || '',
    body: linesToBody(lines),
    lines,
    updatedAt: page.last_edited_time || null,
    meta: { pageId: page.id, pageUrl: page.url || null },
  };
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

async function fetchScriptSource(src, env, date) {
  const secret = String(env.WOD_API_SECRET || '').trim() || String(env.RECORDS_API_SECRET || '').trim();
  const url = new URL(src.url);
  url.searchParams.set('mode', 'wod');
  url.searchParams.set('date', date);
  if (secret) url.searchParams.set('secret', secret);
  url.searchParams.set('_t', String(Date.now())); // Apps Script 응답 캐시 방지

  let res;
  try {
    res = await fetchWithTimeout(
      url.toString(),
      { redirect: 'follow', headers: { Accept: 'application/json' } },
      12000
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
      throw new ApiError(404, 'no_wod', date + ' 에 해당하는 스케줄이 없습니다.', {
        date,
        source: 'sheet',
        holiday: !!json.holiday,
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
      'WOD_SOURCE=sheet 에는 RECORDS_SCRIPT_URL(또는 WOD_SCRIPT_URL) 또는 GOOGLE_SHEET_CSV_URL / GOOGLE_SHEET_ID 환경변수가 필요합니다.',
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
  const meta = {};
  if (src.kind === 'script') {
    const json = await fetchScriptSource(src, env, date);
    entry = entryFromScriptJson(json, date);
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
    throw new ApiError(404, 'no_wod', date + ' 에 해당하는 시트 일정이 없습니다.', { date, source: 'sheet' });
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
  };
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

    // 1) 선택적 접근 키 보호 (NOTION_TV_TOKEN 이 있을 때만)
    const token = String(env.NOTION_TV_TOKEN || '').trim();
    if (token && !safeEqual(q.get('key') || '', token)) {
      return send(res, 401, {
        ok: false,
        error: 'unauthorized',
        message: 'NOTION_TV_TOKEN 이 설정되어 있어 ?key=... 가 필요합니다.',
      });
    }

    // 2) 날짜 (없으면 한국시간 오늘)
    let date = String(q.get('date') || '').trim();
    if (!date) date = kstToday();
    if (!isValidDate(date)) {
      return send(res, 400, { ok: false, error: 'bad_request', message: 'date 는 YYYY-MM-DD 형식이어야 합니다.', date: date });
    }

    // 3) 소스 어댑터
    const source = String(env.WOD_SOURCE || 'notion').trim().toLowerCase();
    let body;
    if (source === 'sheet' || source === 'sheets' || source === 'google_sheet' || source === 'gsheet') {
      body = await fromSheet(env, date);
    } else if (source === 'notion') {
      body = await fromNotion(env, date);
    } else {
      return send(res, 500, {
        ok: false,
        error: 'bad_config',
        message: 'WOD_SOURCE 는 "notion" 또는 "sheet" 여야 합니다. (현재: ' + source + ')',
      });
    }

    return send(res, 200, body, CACHE_OK);
  } catch (err) {
    if (err instanceof ApiError) {
      const payload = Object.assign(
        { ok: false, error: err.code, message: err.message },
        err.extra || {}
      );
      // 없는 날짜/잘못된 날짜는 잠깐 캐시해 시트·노션 호출을 줄인다. 나머지는 캐시하지 않는다.
      const cache = err.status === 404 ? CACHE_OK : 'no-store';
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
  sheetSourceFromEnv,
  notionBlocksToLines,
  normalizeClassType,
  linesToBody,
  pickNotionPage,
};
