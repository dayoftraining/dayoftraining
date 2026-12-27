#!/usr/bin/env python3
"""/edit '월간·8주' 주기화 보기 탭 통합 테스트 (Playwright + 로컬 목 API)

    python3 tests/edit-cycle.test.py

실제 운영 시트/쓰기 API 는 부르지 않는다. 오늘(KST)을 기준으로 앞뒤 40주치 합성 와드를 만들어
목 /api/wod · /api/wod-edit 로만 제공한다.
  · 3번째 탭 '월간·8주' · 월~토 6열(일요일 제외) · 기본 4주(월간) / 8주 토글 · 기간 기억(localStorage)
  · PC 가로폭 확장(월간·8주 탭에서만, 기존 정규 와드 탭은 1060px 그대로) · 1440px 컨테이너·셀 폭
  · 4주 셀 가독성(제목 3줄·본문 5줄 클램프·넓은 패딩/폰트) vs 8주 콤팩트(제목 2줄·본문 3줄)
  · 320/390/820/1024/1366/1440/1920px 가로 넘침 없음
  · 이전/오늘/다음 이동, 이번 주·오늘 강조, 3~4월 미연동 안내
  · 수업 종류별 일수 칩 · 주요 동작 TOP 막대(movements.js buildOccurrenceIndex 재사용) · 칩/막대 클릭 강조
  · 동작 검색(정규화: Deadlift→DL) + 지우기 · 칩+검색 AND 조합 · 매칭 키워드 하이라이트
  · 날짜 클릭 → 정규 와드 탭 + loadDate(date) · 빈 칸 클릭도 이동
  · 저장 직후 로컬 오버라이드로 캐시 범위에 즉시 반영 · 새로고침은 fresh 로 CDN 캐시 우회
  · 로딩/오류/빈 기간 · 모바일(<820px) 주별 세로 카드 · 다크/화이트 테마 · 금색/샴페인 미사용
"""
import json
import os
import re
import sys
import threading
import urllib.parse
from datetime import date, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
PIN = '1234'


def kst_today():
    return (datetime.utcnow() + timedelta(hours=9)).date()


TODAY = kst_today()


def monday_of(d):
    # 일요일은 다음 주 월요일로 본다 (/edit 주기화 보기와 같은 규칙)
    if d.weekday() == 6:
        return d + timedelta(days=1)
    return d - timedelta(days=d.weekday())


ANCHOR0 = monday_of(TODAY)   # 기본 보기의 첫 주 월요일 (오늘 기준)
EMPTY_OFFSETS = {2 * 7 + 2, 5 * 7 + 3, 5 * 7 + 4, -2 * 7 + 1}  # 일부러 비워 둔 날짜 (기본 4주 안 1칸 + 8주 안 2칸 + 이전 주)

# 합성 와드 — ANCHOR0 기준 -16주 ~ +40주, 월~토(일요일 없음)
DAYS = {}


def _movements_for(w, j):
    """(classType, title, body)"""
    types = ['스트렝스', '컨디셔닝', '하이브리드']
    ct = types[(w + j) % 3]
    if w == 0 and j == 4:
        return '휴강', '휴강', ''
    if j == 0:
        if w % 2 == 0:
            return ct, '하체 · Team of 3', '1. 10 BB Deadlift\n2. 10 KB Sumo Row'
        return ct, 'Squat 중량 세션', '1. 10 BB Back Squat\n2. 20 Burpee'
    if j == 1:
        return ct, 'Team of 2 · 8min on / 1min off', '1. 20 Burpee\n2. 500m Row'
    if j == 2:
        if w % 3 == 0:
            # 제목에만 Squat 이 있는 날 (본문 검색과 제목 검색 둘 다 확인)
            return ct, '하체 Squat 집중', '1. 12 DB Thruster\n2. 30 Wall Ball'
        return ct, 'Team of 3 For Time', '1. 12 DB Thruster\n2. 250m Ski'
    if j == 3:
        return ct, 'EMOM 20min', '1. 10 BB Bench Press\n2. 10 Pull-up'
    if j == 4:
        return ct, 'Team of 2 · 50sec on / 5sec off', '1. 300m Row\n2. 20 Burpee'
    # 토요일은 6줄 본문 — 4주(본문 5줄) vs 8주(본문 3줄) 클램프 차이를 실제 줄 수로 검증한다
    return ct, 'Team of 3 · 8min on', '1. 10 BB Push Press\n2. 30sec Bike\n3. 10 KB Swing\n4. 15 Box Step-up\n5. 20 Cal Row\n6. 10 Ring Row'


for _w in range(-16, 41):
    for _j in range(6):
        _dt = ANCHOR0 + timedelta(days=_w * 7 + _j)
        if _w * 7 + _j in EMPTY_OFFSETS:
            continue
        _ct, _title, _body = _movements_for(_w, _j)
        DAYS[_dt.isoformat()] = {'classType': _ct, 'title': _title, 'body': _body}


def first_line(body):
    for raw in str(body or '').split('\n'):
        t = raw.strip()
        if t:
            return t
    return ''


def day_summary(d, with_body, src):
    x = src[d]
    return {
        'ok': True, 'date': d, 'classType': x['classType'], 'title': x['title'],
        'holiday': x['classType'] == '휴강', 'special': False, 'specialTitle': '',
        'hasBody': bool(str(x['body']).strip()), 'preview': first_line(x['body']) or x['title'],
        **({'body': x['body']} if with_body else {}),
    }


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def _send(self, status, data, ctype='application/json; charset=utf-8'):
        data = data if isinstance(data, bytes) else data.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    def _json(self, status, obj):
        self._send(status, json.dumps(obj, ensure_ascii=False))

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        self.server.log.append(('GET', self.path))
        if u.path == '/api/wod':
            if self.server.fail_wod:
                return self._json(500, {'ok': False, 'error': 'internal_error', 'message': 'mock fail'})
            if 'from' in q:
                frm, to = q['from'][0], q['to'][0]
                bodies = (q.get('bodies') or [''])[0] in ('1', 'true')
                src = DAYS
                if self.server.stale_ranges and 'fresh' not in q:
                    src = self.server.snapshot or DAYS   # CDN 캐시에 옛 데이터가 남은 상황
                if self.server.empty_ranges:
                    src = {}
                days = {}
                for d in sorted(src):
                    if frm <= d <= to:
                        days[d] = day_summary(d, bodies, src)
                return self._json(200, {'ok': True, 'source': 'mock', 'from': frm, 'to': to, 'count': len(days), 'days': days})
            d = (q.get('date') or [''])[0]
            if d not in DAYS:
                return self._json(404, {'ok': False, 'error': 'no_wod', 'date': d})
            x = DAYS[d]
            return self._json(200, {'ok': True, 'date': d, 'classType': x['classType'], 'title': x['title'], 'body': x['body'],
                                    'lines': [], 'updatedAt': None, 'special': None})
        if u.path == '/api/wod-edit':
            if (self.headers.get('x-coach-pin') or '') != PIN:
                return self._json(401, {'ok': False, 'error': 'unauthorized'})
            d = (q.get('date') or [''])[0]
            if (q.get('kind') or [''])[0] == 'special':
                return self._json(200, {'ok': True, 'kind': 'special', 'date': d, 'tab': '스페셜 클래스', 'exists': False,
                                        'row': None, 'title': '', 'body': '', 'cleared': False, 'updatedAt': None})
            if d not in DAYS:
                return self._json(404, {'ok': False, 'error': 'no_wod', 'message': d + ' 에는 등록된 와드가 없어요.'})
            x = DAYS[d]
            return self._json(200, {'ok': True, 'date': d, 'tab': '1-2월 통합 스케줄', 'row': 9, 'col': 3,
                                    'type': x['classType'], 'title': x['title'], 'body': x['body'], 'updatedAt': None})
        return self.static(u.path)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n) if n else b''
        self.server.log.append(('POST', self.path))
        if u.path != '/api/wod-edit':
            return self._json(404, {'ok': False})
        if (self.headers.get('x-coach-pin') or '') != PIN:
            return self._json(401, {'ok': False, 'error': 'unauthorized'})
        p = json.loads(raw.decode('utf-8'))
        d = p.get('date')
        if d in DAYS:
            DAYS[d] = dict(DAYS[d], title=p.get('title') or '', body=p.get('body') or '',
                           classType=p.get('type') or DAYS[d]['classType'])
            self.server.saved.append(d)
            return self._json(200, {'ok': True, 'date': d, 'tab': '1-2월 통합 스케줄', 'row': 9, 'col': 3,
                                    'type': DAYS[d]['classType'], 'title': DAYS[d]['title'], 'body': DAYS[d]['body'],
                                    'updatedAt': '2026-12-27T08:00:00.000Z'})
        return self._json(404, {'ok': False, 'error': 'no_wod'})

    def static(self, path):
        rel = path.lstrip('/')
        if rel in ('edit', 'edit/'):
            rel = 'edit/index.html'
        fp = os.path.normpath(os.path.join(ROOT, rel))
        if not fp.startswith(ROOT) or not os.path.isfile(fp):
            return self._send(404, 'not found', 'text/plain; charset=utf-8')
        ext = os.path.splitext(fp)[1].lower()
        ctype = {'.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
                 '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon'}.get(ext, 'application/octet-stream')
        return self._send(200, open(fp, 'rb').read(), ctype)


RESULTS = []


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond), detail))
    print(('[PASS] ' if cond else '[FAIL] ') + name + ((' — ' + str(detail)) if detail and not cond else ''))


def iso(d):
    return d.isoformat()


def range_dates(frm, to):
    out = []
    d = date.fromisoformat(frm) if isinstance(frm, str) else frm
    end = date.fromisoformat(to) if isinstance(to, str) else to
    while d <= end:
        if d.weekday() != 6:   # 일요일 제외
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


def expected_type_counts(frm, to, src=None):
    src = src if src is not None else DAYS
    counts = {'스트렝스': 0, '컨디셔닝': 0, '하이브리드': 0, '스페셜': 0, '휴강': 0}
    for ds in range_dates(frm, to):
        x = src.get(ds)
        if not x:
            continue
        ct = x['classType']
        if ct in counts:
            counts[ct] += 1
        else:
            counts[ct] = counts.get(ct, 0) + 1
    return counts


def expected_dates_by_type(t, frm, to, src=None):
    src = src if src is not None else DAYS
    return sorted(ds for ds in range_dates(frm, to) if src.get(ds) and src[ds]['classType'] == t)


def expected_dates_by_text(q, frm, to, src=None):
    """검색어 매칭 기대값 — 합성 데이터는 'Deadlift'(→DL 정규화) 와 'Squat' 만 쓰므로 그대로 부분검색"""
    src = src if src is not None else DAYS
    out = []
    for ds in range_dates(frm, to):
        x = src.get(ds)
        if not x:
            continue
        hay = (x['title'] + '\n' + x['body']).lower()
        if q == 'DL':
            if 'deadlift' in hay:
                out.append(ds)
        elif q.lower() in hay:
            out.append(ds)
    return sorted(out)


def main():
    srv = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    srv.log = []
    srv.saved = []
    srv.fail_wod = False
    srv.stale_ranges = False
    srv.empty_ranges = False
    srv.snapshot = None
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:%d' % srv.server_address[1]

    a0 = ANCHOR0
    f8, t8 = iso(a0), iso(a0 + timedelta(days=54))            # 8주 월~토 = 55일 (48칸)
    f4, t4 = iso(a0), iso(a0 + timedelta(days=26))            # 4주 월~토 = 27일 (24칸)

    def cycle_gets(frm, to):
        return [p for k, p in srv.log if k == 'GET' and p.startswith('/api/wod?') and ('from=%s' % frm) in p and ('to=%s' % to) in p]

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={'width': 1366, 'height': 900})
        ctx.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');}catch(e){}")
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())

        page.goto(base + '/edit?date=' + f8, wait_until='domcontentloaded')
        page.wait_for_timeout(900)
        check('editor opens on 정규 와드 tab', page.evaluate("() => !document.getElementById('editorScreen').hidden && !document.getElementById('formFields').hidden"))

        # ── 0) 탭 3개 · 월간·8주 탭 진입 ──
        tabs = page.evaluate("() => [...document.querySelectorAll('.seg-tab')].map(b => b.textContent.trim())")
        check('three mode tabs: 정규 와드 · 스페셜 클래스 · 월간·8주', tabs == ['정규 와드', '스페셜 클래스', '월간·8주'], tabs)
        page.click('#tabCycleBtn')
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=8000)
        st = page.evaluate("""() => ({
            view: !document.getElementById('cycleView').hidden,
            dateNavHidden: document.getElementById('dateNav').hidden,
            toolsHidden: document.getElementById('dateTools').hidden,
            metaHidden: document.getElementById('metaCard').hidden,
            formHidden: document.getElementById('formFields').hidden,
            cycleMode: document.body.classList.contains('cycle-mode'),
            tabOn: document.getElementById('tabCycleBtn').classList.contains('is-on'),
            tabSel: document.getElementById('tabCycleBtn').getAttribute('aria-selected'),
            wodOn: document.getElementById('tabWodBtn').classList.contains('is-on'),
        })""")
        check('cycle tab shows cycle view and hides edit-only parts', all([st['view'], st['dateNavHidden'], st['toolsHidden'], st['metaHidden'], st['formHidden'], st['cycleMode'], st['tabOn'], st['tabSel'] == 'true', not st['wodOn']]), st)
        # ── 0-b) 최초 진입 기본 기간은 4주(월간) ──
        d4 = page.evaluate("""() => ({
            stored: localStorage.getItem('dot_edit_cycle_weeks'),
            dataWeeks: document.getElementById('cycleView').getAttribute('data-weeks'),
            span4: document.getElementById('cySpan4').getAttribute('aria-pressed'),
            span8: document.getElementById('cySpan8').getAttribute('aria-pressed'),
            rows: document.querySelectorAll('#cyGrid .cy-row').length,
            cells: document.querySelectorAll('#cyGrid .cy-cell').length,
            dates: [...document.querySelectorAll('#cyGrid .cy-cell')].map(c => c.getAttribute('data-date')),
            weeks: [...document.querySelectorAll('#cyGrid .cy-weeklab')].map(c => c.innerText.replace(/\\s+/g, ' ').trim()),
            range: document.getElementById('cyRange').innerText.replace(/\\s+/g, ' ').trim(),
            gridDisp: getComputedStyle(document.getElementById('cyGrid')).display,
            listDisp: getComputedStyle(document.getElementById('cyList')).display,
            thisWeek: [...document.querySelectorAll('#cyGrid .cy-row.is-thisweek')].map(r => r.getAttribute('data-week')),
            today: [...document.querySelectorAll('#cyGrid .cy-cell.is-today')].map(c => c.getAttribute('data-date')),
        })""")
        check('first entry with no saved span defaults to 4주(월간)', d4['stored'] is None and d4['span4'] == 'true' and d4['span8'] == 'false' and d4['dataWeeks'] == '4', (d4['stored'], d4['span4'], d4['span8'], d4['dataWeeks']))
        check('default 4주 grid: 4 rows · 24 cells, Monday start ~ 4th Saturday (no Sunday)', d4['rows'] == 4 and d4['cells'] == 24 and d4['dates'][0] == f4 and d4['dates'][-1] == t4 and all(date.fromisoformat(x).weekday() != 6 for x in d4['dates']), (d4['rows'], d4['cells'], d4['dates'][0], d4['dates'][-1]))
        check('default 4주 requests the 27-day range with bodies=1 (no 55-day request)', bool(cycle_gets(f4, t4)) and any('bodies=1' in p for p in cycle_gets(f4, t4)) and not cycle_gets(f8, t8), (cycle_gets(f4, t4), cycle_gets(f8, t8)))
        check('default 4주 week labels W1..W4 and range label says 4주 월~토', d4['weeks'][0].startswith('W1 ') and d4['weeks'][-1].startswith('W4 ') and len(d4['weeks']) == 4 and '4주' in d4['range'] and '(월)' in d4['range'] and '(토)' in d4['range'] and '(일)' not in d4['range'], (d4['weeks'][:2], d4['range']))
        check('default 4주 desktop shows grid, hides mobile list', d4['gridDisp'] == 'flex' and d4['listDisp'] == 'none', (d4['gridDisp'], d4['listDisp']))
        check('default 4주 current week row highlighted (W1)', d4['thisWeek'] == ['1'], d4['thisWeek'])
        if TODAY.weekday() == 6:
            check('today is Sunday → no is-today cell in 4주 grid (Sunday excluded)', d4['today'] == [], d4['today'])
        else:
            check('today cell highlighted with is-today in 4주 grid', d4['today'] == [TODAY.isoformat()], d4['today'])

        # ── 0-c) 4주 셀 가독성: 제목 3줄 · 본문 5줄 클램프 · 넓은 패딩/폰트 ──
        # 토요일 셀(6줄 본문)로 4주(5줄)와 8주(3줄)에서 실제로 보이는 줄 수를 비교한다
        six_d = [iso(a0 + timedelta(days=w * 7 + 5)) for w in range(4) if iso(a0 + timedelta(days=w * 7 + 5)) in DAYS][0]
        READ_CELL_JS = """(d) => {
            const cell = document.querySelector('#cyGrid .cy-cell:not(.is-empty)');
            const title = cell.querySelector('.cy-ctitle');
            const body = cell.querySelector('.cy-body');
            const snip = cell.querySelector('.cy-snip');
            const longCell = document.querySelector('#cyGrid .cy-cell[data-date="' + d + '"]');
            const longBody = longCell.querySelector('.cy-body');
            const longSnip = longCell.querySelector('.cy-snip');
            const longLineH = parseFloat(getComputedStyle(longSnip).lineHeight);
            return {
                titleClamp: parseInt(getComputedStyle(title).webkitLineClamp, 10),
                bodyClamp: parseInt(getComputedStyle(body).webkitLineClamp, 10),
                snipFont: parseFloat(getComputedStyle(snip).fontSize),
                titleFont: parseFloat(getComputedStyle(title).fontSize),
                cellPad: getComputedStyle(cell).padding,
                cellMinH: parseFloat(getComputedStyle(cell).minHeight),
                longSnips: longCell.querySelectorAll('.cy-snip').length,
                longBodyH: Math.round(longBody.getBoundingClientRect().height * 10) / 10,
                longLineH,
                longVisible: Math.round(longBody.clientHeight / longLineH)
            };
        }"""
        rd4 = page.evaluate(READ_CELL_JS, six_d)
        check('4주 mode: title clamp 3 and body line-clamp >= 4 (5)', rd4['titleClamp'] == 3 and rd4['bodyClamp'] >= 4, (rd4['titleClamp'], rd4['bodyClamp']))
        check('4주 mode: larger title/body font and roomier cell padding/min-height', rd4['titleFont'] >= 13 and rd4['snipFont'] >= 12 and rd4['cellMinH'] >= 132 and rd4['cellPad'].startswith('10px'), rd4)
        check('4주 mode: 6-line day renders 5 snippet lines and shows 4–5 lines', rd4['longSnips'] == 5 and rd4['longVisible'] >= 4, (rd4['longSnips'], rd4['longVisible'], rd4['longBodyH'], rd4['longLineH']))

        # ── 0-d) 8주로 전환 — 이어지는 8주 격자·기능 검증은 8주 모드에서 진행 ──
        page.click('#cySpan8')
        page.wait_for_function("() => document.querySelectorAll('#cyGrid .cy-row').length === 8 && document.getElementById('cyState').hidden", timeout=8000)
        page.wait_for_timeout(200)
        sw = page.evaluate("() => ({stored: localStorage.getItem('dot_edit_cycle_weeks'), dataWeeks: document.getElementById('cycleView').getAttribute('data-weeks'), s8: document.getElementById('cySpan8').getAttribute('aria-pressed'), s4: document.getElementById('cySpan4').getAttribute('aria-pressed')})")
        check('8주 toggle switches range to 8 weeks and stores dot_edit_cycle_weeks=8', sw == {'stored': '8', 'dataWeeks': '8', 's8': 'true', 's4': 'false'}, sw)
        check('8주 toggle requests rangefrom Monday to 8th Saturday bodies=1', bool(cycle_gets(f8, t8)) and any('bodies=1' in p for p in cycle_gets(f8, t8)), cycle_gets(f8, t8))
        rd8 = page.evaluate(READ_CELL_JS, six_d)
        check('8주 mode compact: title clamp 2, body clamp 3, smaller font/padding than 4주', rd8['titleClamp'] == 2 and rd8['bodyClamp'] == 3 and rd8['titleFont'] < rd4['titleFont'] and rd8['snipFont'] < rd4['snipFont'] and rd8['cellMinH'] < rd4['cellMinH'] and rd8['cellPad'] != rd4['cellPad'], (rd8, {k: rd4[k] for k in ('titleClamp', 'bodyClamp', 'titleFont', 'snipFont', 'cellMinH', 'cellPad')}))
        check('8주 mode: 6-line day still has 5 snippets but only 3 lines are visible', rd8['longSnips'] == 5 and rd8['longVisible'] == 3, (rd8['longSnips'], rd8['longVisible'], rd8['longBodyH'], rd8['longLineH']))

        # ── 1) 8주 격자: 월~토 6열, 일요일 없음 ──
        g = page.evaluate("""() => ({
            rows: document.querySelectorAll('#cyGrid .cy-row').length,
            cells: document.querySelectorAll('#cyGrid .cy-cell').length,
            dates: [...document.querySelectorAll('#cyGrid .cy-cell')].map(c => c.getAttribute('data-date')),
            head: [...document.querySelectorAll('#cyHead .cy-headcell')].map(c => c.textContent),
            weeks: [...document.querySelectorAll('#cyGrid .cy-weeklab')].map(c => c.innerText.replace(/\\s+/g, ' ').trim()),
            range: document.getElementById('cyRange').innerText.replace(/\\s+/g, ' ').trim(),
            span8: document.getElementById('cySpan8').getAttribute('aria-pressed'),
            span4: document.getElementById('cySpan4').getAttribute('aria-pressed'),
            march: document.getElementById('cyMarchNote').hidden,
            thisWeek: [...document.querySelectorAll('#cyGrid .cy-row.is-thisweek')].map(r => r.getAttribute('data-week')),
            today: [...document.querySelectorAll('#cyGrid .cy-cell.is-today')].map(c => c.getAttribute('data-date')),
            gridDisp: getComputedStyle(document.getElementById('cyGrid')).display,
            listDisp: getComputedStyle(document.getElementById('cyList')).display,
            headDisp: getComputedStyle(document.getElementById('cyHead')).display,
        })""")
        check('8주 mode: 8 rows · 48 cells (Mon–Sat)', g['rows'] == 8 and g['cells'] == 48, (g['rows'], g['cells']))
        check('cell dates start Monday and end Saturday, no Sunday', g['dates'][0] == f8 and g['dates'][-1] == t8 and all(date.fromisoformat(x).weekday() != 6 for x in g['dates']), (g['dates'][0], g['dates'][-1]))
        check('weekday header is 월 화 수 목 금 토', g['head'] == ['', '월', '화', '수', '목', '금', '토'], g['head'])
        check('week labels W1 12/28 ... W8', g['weeks'][0].startswith('W1 ') and g['weeks'][-1].startswith('W8 ') and len(g['weeks']) == 8, g['weeks'][:2])
        check('range label shows Monday ~ Saturday', '(월)' in g['range'] and '(토)' in g['range'] and '(일)' not in g['range'] and '8주' in g['range'], g['range'])
        check('8주 span toggle pressed (4주 off)', g['span8'] == 'true' and g['span4'] == 'false', (g['span4'], g['span8']))
        check('desktop shows grid, hides mobile list', g['gridDisp'] == 'flex' and g['listDisp'] == 'none' and g['headDisp'] == 'grid', (g['gridDisp'], g['listDisp'], g['headDisp']))
        check('current week row highlighted (W1)', g['thisWeek'] == ['1'], g['thisWeek'])
        if TODAY.weekday() == 6:
            check('today is Sunday → no today cell (Sunday excluded)', g['today'] == [], g['today'])
        else:
            check('today cell highlighted with is-today', g['today'] == [TODAY.isoformat()], g['today'])
        check('March note hidden when range ends before 2027-03-01', (t8 >= '2027-03-01') or (g['march'] is True), g['march'])
        cell0 = page.evaluate("() => { const c = document.querySelector('#cyGrid .cy-cell[data-date=\"%s\"]'); return {text: c.innerText.replace(/\\s+/g,' ').trim(), badge: (c.querySelector('.cy-badge')||{}).textContent, cls: (c.querySelector('.cy-badge')||{}).className, snips: c.querySelectorAll('.cy-snip').length}; }" % f8)
        check('cell shows date, class badge, title and first 2 body lines',
              f8[5:7] + '/' + f8[8:10] in cell0['text'] or ('%d/%d' % (int(f8[5:7]), int(f8[8:10]))) in cell0['text'], cell0)
        check('cell has colored class badge and 2 snippet lines', cell0['badge'] == DAYS[f8]['classType'] and 'cy-t-' in (cell0['cls'] or '') and cell0['snips'] == 2, cell0)

        # ── 2) 볼륨 요약: 수업 종류 칩 + TOP 막대 ──
        exp_counts = expected_type_counts(f8, t8)
        chips = page.evaluate("() => [...document.querySelectorAll('#cyTypeChips .cy-chip')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())")
        exp_chips = ['%s %d' % (t, exp_counts[t]) for t in ('스트렝스', '컨디셔닝', '하이브리드', '스페셜', '휴강')]
        check('class chips: 스트렝스 · 컨디셔닝 · 하이브리드 · 스페셜 · 휴강 with day counts', chips == exp_chips, (chips, exp_chips))
        check('chip counts sum to registered days', sum(exp_counts[t] for t in ('스트렝스', '컨디셔닝', '하이브리드', '스페셜', '휴강')) == len([d for d in range_dates(f8, t8) if d in DAYS]) == 45, exp_counts)

        def expected_top(frm, to, src=None):
            src = src if src is not None else DAYS
            sub = {d: v for d, v in src.items() if frm <= d <= to}
            return page.evaluate("""(args) => {
                const days = args.days, from = args.from, to = args.to;
                const idxDays = {};
                for (const d of Object.keys(days)) {
                    if (d < from || d > to) continue;
                    const v = days[d];
                    if (v.holiday || v.classType === '휴강') continue;
                    if (!String(v.body || '').trim()) continue;
                    idxDays[d] = {date: d, classType: v.classType, title: v.title, body: v.body, holiday: false};
                }
                const idx = window.DOT_MOVEMENTS.buildOccurrenceIndex(idxDays);
                const top = Object.keys(idx.byMovement).map(n => ({name: n, count: idx.byMovement[n].length}))
                    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, 12);
                return {top: top, all: Object.keys(idx.byMovement).length, dayCount: idx.dayCount};
            }""", {'days': sub, 'from': frm, 'to': to})

        et = expected_top(f8, t8)
        dom_top = page.evaluate("""() => [...document.querySelectorAll('#cyTopMoves .cy-move')].map(b => ({
            name: b.getAttribute('data-movement'),
            count: parseInt(b.querySelector('.cy-move-count').textContent, 10),
            label: b.querySelector('.cy-move-count').textContent.trim(),
            bar: (b.querySelector('.cy-move-bar') || {}).style ? b.querySelector('.cy-move-bar').style.width : ''
        }))""")
        check('TOP bars equal movements.js buildOccurrenceIndex top 12 (name + count)',
              [(x['name'], x['count']) for x in dom_top] == [(x['name'], x['count']) for x in et['top']],
              ([(x['name'], x['count']) for x in dom_top][:5], [(x['name'], x['count']) for x in et['top']][:5]))
        check('TOP has at most 12 bars, sorted desc, each with bar width and N회',
              len(dom_top) <= 12 and len(dom_top) >= 5 and all(dom_top[i]['count'] >= dom_top[i + 1]['count'] for i in range(len(dom_top) - 1)) and all(x['label'] == '%d회' % x['count'] and x['bar'].endswith('%') for x in dom_top), dom_top[:3])
        check('TOP first bar is 100% width', dom_top and dom_top[0]['bar'] == '100%', dom_top[0] if dom_top else None)

        # ── 3) 수업 종류 칩 클릭 → 해당 종류만 강조 / 다시 클릭 해제 ──
        page.click('#cyTypeChips .cy-chip[data-type="스트렝스"]')
        page.wait_for_timeout(120)
        flt = page.evaluate("""() => ({
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
            dim: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length,
            pressed: document.querySelector('#cyTypeChips .cy-chip[data-type="스트렝스"]').getAttribute('aria-pressed'),
            pressedFg: getComputedStyle(document.querySelector('#cyTypeChips .cy-chip[data-type="스트렝스"]')).color,
            pressedBg: getComputedStyle(document.querySelector('#cyTypeChips .cy-chip[data-type="스트렝스"]')).backgroundColor,
            bg: getComputedStyle(document.body).backgroundColor
        })""")
        exp_str = expected_dates_by_type('스트렝스', f8, t8)
        check('click 스트렝스 chip → only strength dates highlighted', flt['match'] == exp_str and flt['pressed'] == 'true', (flt['match'][:4], exp_str[:4]))
        check('pressed chip inverts to neutral (fg = body bg, bg = text)', flt['pressedFg'] == flt['bg'] and flt['pressedBg'] != flt['bg'], (flt['pressedFg'], flt['pressedBg'], flt['bg']))
        check('non-matching dates dimmed (48 - matched)', flt['dim'] == 48 - len(exp_str), flt['dim'])
        page.click('#cyTypeChips .cy-chip[data-type="스트렝스"]')
        page.wait_for_timeout(120)
        cleared = page.evaluate("() => ({m: document.querySelectorAll('#cyGrid .cy-cell.is-match').length, d: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length, p: document.querySelector('#cyTypeChips .cy-chip[data-type=\"스트렝스\"]').getAttribute('aria-pressed')})")
        check('click again clears type filter', cleared == {'m': 0, 'd': 0, 'p': 'false'}, cleared)

        # ── 4) 동작 검색 · 정규화(Deadlift→DL) · 하이라이트 · 지우기 ──
        page.fill('#cySearch', 'DL')
        page.wait_for_timeout(280)
        s_dl = page.evaluate("""() => ({
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
            dim: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length,
            marks: [...document.querySelectorAll('#cyGrid .cy-cell.is-match .cy-mark')].map(m => m.textContent),
            badges: [...document.querySelectorAll('#cyGrid .cy-cell.is-match .cy-hitbadge')].map(m => m.textContent),
            clearShown: !document.getElementById('cySearchClear').hidden
        })""")
        exp_dl = expected_dates_by_text('DL', f8, t8)
        check('search DL matches Deadlift days via normalization', s_dl['match'] == exp_dl and len(exp_dl) > 0, (s_dl['match'][:4], exp_dl[:4]))
        check('matched keyword highlighted (mark shows original chunk e.g. Deadlift)', any(m.lower().startswith('deadlift') for m in s_dl['marks']), s_dl['marks'][:5])
        check('matched cells show hit badge "일치 · DL"', s_dl['badges'] and all(b == '일치 · DL' for b in s_dl['badges']), s_dl['badges'][:3])
        check('non-matching dates dimmed on search', s_dl['dim'] == 48 - len(exp_dl), s_dl['dim'])
        check('clear (×) button visible while search has text', s_dl['clearShown'])

        page.click('#cySearchClear')
        page.wait_for_timeout(150)
        after_clear = page.evaluate("() => ({v: document.getElementById('cySearch').value, m: document.querySelectorAll('#cyGrid .cy-cell.is-match').length, d: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length, c: document.getElementById('cySearchClear').hidden})")
        check('× clears search, filter and highlight', after_clear == {'v': '', 'm': 0, 'd': 0, 'c': True}, after_clear)

        page.fill('#cySearch', 'squat')
        page.wait_for_timeout(280)
        s_sq = page.evaluate("""() => ({
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
            titleMarks: [...document.querySelectorAll('#cyGrid .cy-cell.is-match .cy-ctitle .cy-mark')].map(m => m.textContent),
            badges: document.querySelectorAll('#cyGrid .cy-cell.is-match .cy-hitbadge').length
        })""")
        exp_sq = expected_dates_by_text('squat', f8, t8)
        check('search squat (case-insensitive) matches body + title days', s_sq['match'] == exp_sq and len(exp_sq) > 0, (len(s_sq['match']), len(exp_sq)))
        check('title-only Squat day is matched with title highlight', any(m.lower().startswith('squat') for m in s_sq['titleMarks']) and s_sq['badges'] == len(exp_sq), (s_sq['titleMarks'][:3], s_sq['badges']))

        # 칩 + 검색 AND 조합
        page.click('#cyTypeChips .cy-chip[data-type="스트렝스"]')
        page.wait_for_timeout(120)
        combo = page.evaluate("() => [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date'))")
        exp_combo = sorted(set(exp_sq) & set(exp_str))
        check('chip + search combine as AND', combo == exp_combo, (combo[:4], exp_combo[:4]))
        page.click('#cyTypeChips .cy-chip[data-type="스트렝스"]')
        page.click('#cySearchClear')
        page.wait_for_timeout(150)

        # ── 5) TOP 막대 클릭 ↔ 검색창 연동 ──
        first_name = dom_top[0]['name']
        page.click('#cyTopMoves .cy-move[data-movement="%s"]' % first_name)
        page.wait_for_timeout(150)
        bar = page.evaluate("""() => ({
            q: document.getElementById('cySearch').value,
            on: [...document.querySelectorAll('#cyTopMoves .cy-move.is-on')].map(b => b.getAttribute('data-movement')),
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
            dim: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length,
            clearShown: !document.getElementById('cySearchClear').hidden
        })""")
        sub = {d: v for d, v in DAYS.items() if f8 <= d <= t8}
        exp_mov_dates = page.evaluate("""(args) => {
            const idxDays = {};
            for (const d of Object.keys(args.days)) {
                const v = args.days[d];
                if (v.holiday || v.classType === '휴강' || !String(v.body||'').trim()) continue;
                idxDays[d] = {date: d, classType: v.classType, title: v.title, body: v.body, holiday: false};
            }
            const idx = window.DOT_MOVEMENTS.buildOccurrenceIndex(idxDays);
            return ((idx.byMovement[args.name]) || []).map(o => o.date).sort();
        }""", {'days': sub, 'name': first_name})
        check('clicking TOP bar fills search box with movement name', bar['q'] == first_name and bar['on'] == [first_name] and bar['clearShown'], bar['q'])
        check('TOP bar highlights exactly the days containing that movement', bar['match'] == exp_mov_dates and len(exp_mov_dates) == dom_top[0]['count'], (len(bar['match']), len(exp_mov_dates)))
        check('TOP bar dims other dates', bar['dim'] == 48 - len(exp_mov_dates), bar['dim'])
        page.click('#cyTopMoves .cy-move[data-movement="%s"]' % first_name)
        page.wait_for_timeout(150)
        baroff = page.evaluate("() => ({q: document.getElementById('cySearch').value, on: document.querySelectorAll('#cyTopMoves .cy-move.is-on').length, m: document.querySelectorAll('#cyGrid .cy-cell.is-match').length, d: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length})")
        check('clicking same TOP bar again clears search + highlight', baroff == {'q': '', 'on': 0, 'm': 0, 'd': 0}, baroff)

        # ── 6) 날짜 클릭 → 정규 와드 탭 + loadDate(date) ──
        pick = None
        for ds in range_dates(f8, t8):
            if DAYS.get(ds) and DAYS[ds]['classType'] == '스트렝스':
                pick = ds
                break
        page.click('#cyGrid .cy-cell[data-date="%s"]' % pick)
        page.wait_for_function("() => !document.getElementById('formFields').hidden && document.getElementById('cycleView').hidden", timeout=6000)
        after_click = page.evaluate("""() => ({
            tabWodOn: document.getElementById('tabWodBtn').classList.contains('is-on'),
            cycleHidden: document.getElementById('cycleView').hidden,
            dateNavShown: !document.getElementById('dateNav').hidden,
            dateVal: document.getElementById('dateInput').value,
            body: document.getElementById('bodyInput').value,
            label: document.getElementById('dateLabel').textContent,
            urlDate: new URL(location.href).searchParams.get('date'),
            cycleMode: document.body.classList.contains('cycle-mode')
        })""")
        check('clicking a cell jumps to 정규 와드 tab with loadDate(date)',
              after_click['tabWodOn'] and after_click['cycleHidden'] and after_click['dateNavShown'] and after_click['dateVal'] == pick and after_click['body'] == DAYS[pick]['body'] and after_click['urlDate'] == pick and not after_click['cycleMode'], after_click)
        check('loadDate request sent for clicked date', any(k == 'GET' and ('/api/wod-edit?date=' + pick) in p for k, p in srv.log), srv.log[-4:])

        # ── 7) 저장 직후 로컬 오버라이드 → 주기화 보기 즉시 반영 (캐시 재요청 없음) ──
        page.evaluate("""() => {
            const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
            set('typeInput', '하이브리드');
            set('titleInput', 'Sled Push Day');
            set('bodyInput', '1. 10 Sled Push\\n2. 20 Burpee');
        }""")
        page.wait_for_timeout(150)
        page.click('#saveBtn')
        page.wait_for_function("() => !document.getElementById('savedBox').hidden", timeout=6000)
        check('save POST applied to mock store', srv.saved == [pick] and DAYS[pick]['classType'] == '하이브리드' and DAYS[pick]['title'] == 'Sled Push Day', (srv.saved, DAYS[pick]))
        before = len(cycle_gets(f8, t8))
        page.click('#tabCycleBtn')
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        page.wait_for_timeout(150)
        after = len(cycle_gets(f8, t8))
        saved_cell = page.evaluate("""(d) => { const c = document.querySelector('#cyGrid .cy-cell[data-date="' + d + '"]'); return {text: c.innerText.replace(/\\s+/g,' ').trim(), badge: c.querySelector('.cy-badge').textContent, badgeCls: c.querySelector('.cy-badge').className}; }""", pick)
        check('after save cycle view shows updated title/body without refetching range (cache + override)', after == before and 'Sled Push Day' in saved_cell['text'] and '10 Sled Push' in saved_cell['text'], (before, after, saved_cell['text'][:80]))
        check('saved class change reflected in cell badge (스트렝스 → 하이브리드)', saved_cell['badge'] == '하이브리드' and 'cy-t-hybrid' in saved_cell['badgeCls'], saved_cell['badge'])
        exp_counts2 = expected_type_counts(f8, t8)
        chips2 = page.evaluate("() => [...document.querySelectorAll('#cyTypeChips .cy-chip')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())")
        check('class chip totals updated immediately (strength -1, hybrid +1)', chips2[0] == '스트렝스 %d' % exp_counts2['스트렝스'] and chips2[2] == '하이브리드 %d' % exp_counts2['하이브리드'] and exp_counts2['스트렝스'] == exp_counts['스트렝스'] - 1, (chips2[:3], exp_counts2))
        et2 = expected_top(f8, t8)
        dom_top2 = page.evaluate("() => [...document.querySelectorAll('#cyTopMoves .cy-move')].map(b => [b.getAttribute('data-movement'), parseInt(b.querySelector('.cy-move-count').textContent, 10)])")
        check('TOP movement counts updated immediately after save', dom_top2 == [[x['name'], x['count']] for x in et2['top']], (dom_top2[:4], [[x['name'], x['count']] for x in et2['top']][:4]))

        # ── 8) 새로고침(↻) → fresh 로 CDN 캐시 우회 + 서버 최신값 반영 ──
        other = None
        for ds in range_dates(f8, t8):
            if ds != pick and DAYS.get(ds) and ds not in srv.saved:
                other = ds
                break
        old_snapshot = {d: dict(v) for d, v in DAYS.items()}
        DAYS[other] = dict(DAYS[other], title='외부에서 고친 제목')
        srv.snapshot = old_snapshot    # CDN 캐시에 옛 데이터가 남아 있는 상황
        srv.stale_ranges = True
        n_before = len(cycle_gets(f8, t8))
        page.click('#cyReload')
        page.wait_for_function("() => document.getElementById('cyState').hidden && !document.getElementById('cyGridWrap').hidden", timeout=6000)
        page.wait_for_timeout(200)
        fresh_reqs = cycle_gets(f8, t8)[n_before:]
        cell_other = page.evaluate("(d) => document.querySelector('#cyGrid .cy-cell[data-date=\"' + d + '\"] .cy-ctitle').textContent", other)
        check('reload button forces fresh request bypassing CDN', bool(fresh_reqs) and all('fresh=' in p for p in fresh_reqs), fresh_reqs)
        check('reloaded data shows externally changed title', cell_other == '외부에서 고친 제목', cell_other)
        srv.stale_ranges = False
        srv.snapshot = None

        # ── 9) 4주(월간) 토글 · localStorage 기억 ──
        page.click('#cySpan4')
        page.wait_for_function("() => document.querySelectorAll('#cyGrid .cy-row').length === 4 && document.getElementById('cyState').hidden", timeout=6000)
        page.wait_for_timeout(150)
        m4 = page.evaluate("""() => ({
            rows: document.querySelectorAll('#cyGrid .cy-row').length,
            cells: document.querySelectorAll('#cyGrid .cy-cell').length,
            last: [...document.querySelectorAll('#cyGrid .cy-cell')].pop().getAttribute('data-date'),
            range: document.getElementById('cyRange').innerText.replace(/\\s+/g, ' ').trim(),
            s4: document.getElementById('cySpan4').getAttribute('aria-pressed'),
            s8: document.getElementById('cySpan8').getAttribute('aria-pressed'),
            stored: localStorage.getItem('dot_edit_cycle_weeks'),
            chips: [...document.querySelectorAll('#cyTypeChips .cy-chip')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())
        })""")
        ec4 = expected_type_counts(f4, t4)
        check('4주(월간): 4 rows · 24 cells · last date is 4th Saturday', m4['rows'] == 4 and m4['cells'] == 24 and m4['last'] == t4, (m4['rows'], m4['cells'], m4['last']))
        check('4주 range label + toggle state + localStorage dot_edit_cycle_weeks=4', '4주' in m4['range'] and m4['s4'] == 'true' and m4['s8'] == 'false' and m4['stored'] == '4', m4['stored'])
        check('4주 chips recalculated for 27-day range', m4['chips'][0] == '스트렝스 %d' % ec4['스트렝스'] and m4['chips'][1] == '컨디셔닝 %d' % ec4['컨디셔닝'], (m4['chips'][:2], ec4))

        page.reload(wait_until='domcontentloaded')
        page.wait_for_timeout(900)
        page.click('#tabCycleBtn')
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        kept = page.evaluate("() => ({rows: document.querySelectorAll('#cyGrid .cy-row').length, s4: document.getElementById('cySpan4').getAttribute('aria-pressed')})")
        check('4주 choice remembered after reload (localStorage)', kept['rows'] == 4 and kept['s4'] == 'true', kept)
        page.click('#cySpan8')
        page.wait_for_function("() => document.querySelectorAll('#cyGrid .cy-row').length === 8 && document.getElementById('cyState').hidden", timeout=6000)
        page.wait_for_timeout(150)

        # ── 10) 이전 / 오늘 / 다음 이동 ──
        def cur_range():
            return page.evaluate("() => ({from: document.querySelector('#cyGrid .cy-cell').getAttribute('data-date'), to: [...document.querySelectorAll('#cyGrid .cy-cell')].pop().getAttribute('data-date'), label: document.getElementById('cyRange').innerText.replace(/\\s+/g,' ').trim()})")

        page.click('#cyToday')
        page.wait_for_timeout(250)
        r0 = cur_range()
        check('오늘 → current week Monday (Sunday maps to next Monday)', r0['from'] == f8 and r0['to'] == t8, r0)
        page.click('#cyPrev')
        page.wait_for_timeout(400)
        rp = cur_range()
        exp_prev_from = iso(a0 - timedelta(days=56))
        check('이전 → shifts back 8 weeks (Monday start)', rp['from'] == exp_prev_from and date.fromisoformat(rp['from']).weekday() == 0 and date.fromisoformat(rp['to']).weekday() == 5, rp)
        page.click('#cyNext')
        page.wait_for_timeout(400)
        rn = cur_range()
        check('다음 → back to current week range', rn['from'] == f8 and rn['to'] == t8, rn)
        page.click('#cyNext')
        page.wait_for_timeout(400)
        rn2 = cur_range()
        exp_next_from = iso(a0 + timedelta(days=56))
        check('다음 → shifts forward 8 weeks', rn2['from'] == exp_next_from and rn2['to'] == iso(a0 + timedelta(days=110)), rn2)
        page.click('#cyToday')
        page.wait_for_timeout(300)
        check('오늘 returns to current week', cur_range()['from'] == f8, cur_range())

        # ── 11) 3~4월 미연동 안내 (2027-03-01 이후 포함 시) ──
        def range_end_after():
            return (date.fromisoformat(cur_range()['to'])).isoformat()

        steps = 0
        while cur_range()['from'] <= '2027-03-01' and steps < 40:
            page.click('#cyNext')
            page.wait_for_function("() => document.getElementById('cyState').hidden", timeout=6000)
            page.wait_for_timeout(250)
            steps += 1
            if cur_range()['to'] >= '2027-03-01':
                break
        march = page.evaluate("() => ({shown: !document.getElementById('cyMarchNote').hidden, text: document.getElementById('cyMarchNote').textContent.trim()})")
        check('march note shown when range includes dates after 2027-03-01', march['shown'] and '3~4월 시트는 아직 연동 전' in march['text'], march)
        # 뒤로 돌아가 3월 이전 범위에서는 숨김
        back = 0
        while cur_range()['to'] >= '2027-03-01' and back < 40:
            page.click('#cyPrev')
            page.wait_for_function("() => document.getElementById('cyState').hidden", timeout=6000)
            page.wait_for_timeout(200)
            back += 1
        hidden_after = page.evaluate("() => document.getElementById('cyMarchNote').hidden")
        check('march note hidden again for ranges ending before 2027-03-01', hidden_after is True, cur_range())

        # ── 12) 빈 기간 안내 ──
        page.click('#cyToday')
        page.wait_for_timeout(300)
        page.click('#cyNext')   # 새 범위 (캐시 없음)
        page.wait_for_function("() => document.getElementById('cyState').hidden", timeout=6000)
        srv.empty_ranges = True
        page.click('#cyReload')
        page.wait_for_function("() => document.getElementById('cyState').hidden && !document.getElementById('cyEmpty').hidden", timeout=6000)
        emp = page.evaluate("""() => ({
            emptyShown: !document.getElementById('cyEmpty').hidden,
            emptyText: document.getElementById('cyEmpty').textContent,
            cells: document.querySelectorAll('#cyGrid .cy-cell.is-empty').length,
            chips: [...document.querySelectorAll('#cyTypeChips .cy-chip')].map(b => b.innerText.replace(/\\s+/g, ' ').trim()),
            moveMsg: (document.querySelector('#cyTopMoves .cy-moveempty') || {}).textContent || ''
        })""")
        check('empty period: empty notice shown, 48 empty clickable cells, all counts 0', emp['emptyShown'] and emp['cells'] == 48 and all(c.endswith(' 0') for c in emp['chips']) and emp['moveMsg'] != '', emp)
        srv.empty_ranges = False

        # ── 13) 오류 상태 + 다시 시도 ──
        srv.fail_wod = True
        page.click('#cyNext')   # 캐시 없는 새 범위 → 실패
        page.wait_for_function("() => !document.getElementById('cyError').hidden", timeout=6000)
        errst = page.evaluate("() => ({txt: document.getElementById('cyErrorText').textContent, retry: !document.getElementById('cyRetry').hidden, stateHidden: document.getElementById('cyState').hidden, gridHidden: document.getElementById('cyGridWrap').hidden})")
        check('error state shows message + retry and hides grid', bool(errst['txt']) and errst['retry'] and errst['stateHidden'] and errst['gridHidden'], errst)
        srv.fail_wod = False
        page.click('#cyRetry')
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('cyError').hidden", timeout=6000)
        check('retry recovers and renders grid', True)
        page.click('#cyToday')
        page.wait_for_timeout(300)

        # ── 14) 빈 칸 클릭 → 그 날짜로 정규 와드 탭 이동 (404 안내) ──
        empty_dates = page.evaluate("() => [...document.querySelectorAll('#cyGrid .cy-cell.is-empty')].map(c => c.getAttribute('data-date'))")
        check('blank dates rendered as clickable empty cells', len(empty_dates) >= 2 and empty_dates == sorted(empty_dates), empty_dates)
        ed = empty_dates[0]
        page.click('#cyGrid .cy-cell[data-date="%s"]' % ed)
        page.wait_for_function("() => document.getElementById('cycleView').hidden && !document.getElementById('loadMsg').hidden", timeout=6000)
        ec = page.evaluate("() => ({dateVal: document.getElementById('dateInput').value, msg: document.getElementById('loadMsg').textContent, tabOn: document.getElementById('tabWodBtn').classList.contains('is-on')})")
        check('clicking an empty cell still opens 정규 와드 for that date (loadDate called)', ec['dateVal'] == ed and ec['tabOn'] and '등록된 와드가 없어요' in ec['msg'], ec)

        # ── 15) 기존 탭 동작 유지 ──
        page.click('#tabSpecialBtn')
        page.wait_for_timeout(400)
        sp = page.evaluate("() => ({note: !document.getElementById('specialNote').hidden, label: document.getElementById('titleLabel').textContent, cyc: !document.getElementById('cycleView').hidden, tab: document.getElementById('tabSpecialBtn').classList.contains('is-on')})")
        check('스페셜 클래스 tab still works after cycle view', sp['note'] and sp['label'] == '제목' and (not sp['cyc']) and sp['tab'], sp)
        page.click('#tabWodBtn')
        page.wait_for_timeout(500)
        check('정규 와드 tab still works', page.evaluate("() => document.getElementById('tabWodBtn').classList.contains('is-on') && document.getElementById('cycleView').hidden && !document.getElementById('dateNav').hidden"))

        # ── 16) 화이트 테마 · 금색/샴페인 미사용 ──
        page.goto(base + '/edit?date=' + f8, wait_until='domcontentloaded')
        page.wait_for_timeout(700)
        page.click('#tabCycleBtn')
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        page.click('#brandLogo')
        page.wait_for_timeout(200)
        theme = page.evaluate("""() => {
            const th = document.documentElement.getAttribute('data-theme');
            const t = getComputedStyle(document.getElementById('tabCycleBtn'));
            const chip = document.querySelector('#cyTypeChips .cy-chip[data-type="스트렝스"]');
            const cell = document.querySelector('#cyGrid .cy-cell:not(.is-empty)');
            const badge = cell.querySelector('.cy-badge');
            return {th, tabBg: t.backgroundColor, tabFg: t.color, chipFg: getComputedStyle(chip).color,
                    panelBg: getComputedStyle(cell).backgroundColor, badgeFg: getComputedStyle(badge).color,
                    bodyBg: getComputedStyle(document.body).backgroundColor};
        }""")
        check('white theme: active tab uses neutral --text/--bg, not champagne', theme['th'] == 'white' and theme['tabBg'] == 'rgb(17, 17, 17)' and theme['tabFg'] == 'rgb(255, 255, 255)', theme)
        check('white theme: cycle panel keeps light surfaces with readable badge colors', theme['bodyBg'] == 'rgb(255, 255, 255)' and theme['chipFg'] != theme['bodyBg'] and theme['badgeFg'] != theme['bodyBg'], theme)
        page.click('#brandLogo')
        page.wait_for_timeout(150)

        # 정적 검사: 주기화 CSS 에 샴페인(--accent·e6d5b8)·금색 없음, 주기화 JS 에 innerHTML 없음
        html = open(os.path.join(ROOT, 'edit/index.html'), encoding='utf-8').read()
        cy_css = html[html.index('/edit 월간·8주 주기화 보기'):html.index('</style>')]
        cy_js = html[html.index('월간·8주 주기화 보기 (3번째 탭)'):html.index('날짜·탭이 바뀔 때 본문 도우미 상태를 초기화')]
        bad = [tok for tok in ('--accent', 'e6d5b8', 'E6D5B8', 'gold', '#d4af37', 'champagne') if tok in cy_css]
        check('new cycle CSS uses no champagne/gold accent tokens', not bad, bad)
        check('new cycle JS builds DOM without innerHTML', 'innerHTML' not in cy_js, 'innerHTML found')
        check('desktop context: no page errors', len(errors) == 0, errors[:3])
        ctx.close()

        # ── 18) PC 가로폭 확장 — 월간·8주 탭에서만, 1440px 기준 ──
        ctxw = browser.new_context(viewport={'width': 1440, 'height': 900})
        ctxw.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');}catch(e){}")
        pw = ctxw.new_page()
        werr = []
        pw.on('pageerror', lambda e: werr.append(str(e)))
        pw.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())
        pw.goto(base + '/edit?date=' + f8, wait_until='domcontentloaded')
        pw.wait_for_timeout(800)
        W_JS = """() => {
            const shell = document.querySelector('.shell').getBoundingClientRect();
            const cell = document.querySelector('#cyGrid .cy-cell');
            const r = cell ? cell.getBoundingClientRect() : null;
            return {
                shell: Math.round(shell.width * 10) / 10,
                left: Math.round(shell.left * 10) / 10,
                right: Math.round(shell.right * 10) / 10,
                cell: r ? Math.round(r.width * 10) / 10 : null,
                rows: document.querySelectorAll('#cyGrid .cy-row').length,
                overflow: document.documentElement.scrollWidth - window.innerWidth
            };
        }"""
        w_norm = pw.evaluate(W_JS)
        pw.click('#tabCycleBtn')
        pw.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=8000)
        pw.wait_for_timeout(200)
        w_c4 = pw.evaluate(W_JS)
        pw.click('#cySpan8')
        pw.wait_for_function("() => document.querySelectorAll('#cyGrid .cy-row').length === 8 && document.getElementById('cyState').hidden", timeout=8000)
        pw.wait_for_timeout(200)
        w_c8 = pw.evaluate(W_JS)
        pw.click('#tabWodBtn')
        pw.wait_for_function("() => !document.getElementById('formFields').hidden && document.getElementById('cycleView').hidden", timeout=8000)
        pw.wait_for_timeout(250)
        w_back = pw.evaluate(W_JS)
        check('1440px: normal tab container stays at the original 1060px', w_norm['shell'] == 1060, w_norm)
        check('1440px: 월간·8주 tab widens container past the normal tab (>= 1400px, margins <= 16px)', w_c4['shell'] >= 1400 and w_c4['shell'] > w_norm['shell'] + 200 and w_c4['left'] <= 16 and w_c4['right'] >= 1424, (w_norm['shell'], w_c4))
        check('1440px: width stays expanded in 8주 mode', w_c8['shell'] == w_c4['shell'] and w_c8['rows'] == 8, (w_c8, w_c4))
        check('1440px: switching back to 정규 와드 restores the original width', w_back['shell'] == w_norm['shell'] and w_back['shell'] == 1060, (w_back, w_norm))
        check('1440px: 6-column cell fills the wider container (>= 220px, matches grid math)', w_c4['cell'] >= 220 and abs(w_c4['cell'] - (w_c4['shell'] - 58 - 36) / 6) <= 1.5 and w_c8['cell'] == w_c4['cell'], (w_c4['cell'], w_c8['cell'], w_c4['shell']))
        check('1440px: no horizontal overflow in cycle mode', w_c4['overflow'] <= 1 and w_c8['overflow'] <= 1, (w_c4['overflow'], w_c8['overflow']))
        check('1440px context: no page errors', len(werr) == 0, werr[:3])
        ctxw.close()

        # ── 19) 320 / 390 / 820 / 1024 / 1366 / 1440 / 1920px — 가로 넘침 없음 ──
        OV_JS = """(d) => {
            const vis = getComputedStyle(document.getElementById('cyGrid')).display !== 'none' ? '#cyGrid' : '#cyList';
            const body = document.querySelector(vis + ' .cy-body');
            const title = document.querySelector(vis + ' .cy-ctitle');
            const lb = document.querySelector(vis + ' .cy-card[data-date="' + d + '"] .cy-body, ' + vis + ' .cy-cell[data-date="' + d + '"] .cy-body');
            const ln = lb ? lb.querySelector('.cy-snip') : null;
            return {
                w: window.innerWidth,
                overflow: document.documentElement.scrollWidth - window.innerWidth,
                cellOver: [...document.querySelectorAll('#cyGrid .cy-cell')].filter(e => e.scrollWidth > e.clientWidth + 1).length,
                cardOver: [...document.querySelectorAll('#cyList .cy-card')].filter(e => e.scrollWidth > e.clientWidth + 1).length,
                weeklabOver: [...document.querySelectorAll('.cy-weeklab')].filter(e => e.scrollWidth > e.clientWidth + 1).length,
                badgeTrunc: [...document.querySelectorAll('#cyGrid .cy-badge')].filter(e => e.scrollWidth > e.clientWidth + 1).length,
                gridDisp: getComputedStyle(document.getElementById('cyGrid')).display,
                listDisp: getComputedStyle(document.getElementById('cyList')).display,
                rows: document.querySelectorAll('#cyGrid .cy-row').length,
                bodyClamp: body ? parseInt(getComputedStyle(body).webkitLineClamp, 10) : null,
                titleClamp: title ? parseInt(getComputedStyle(title).webkitLineClamp, 10) : null,
                cellW: (() => { const c = document.querySelector(vis + ' .cy-cell, ' + vis + ' .cy-card'); return c ? Math.round(c.getBoundingClientRect().width * 10) / 10 : null; })(),
                longVisible: (lb && ln) ? Math.round(lb.clientHeight / parseFloat(getComputedStyle(ln).lineHeight)) : null
            };
        }"""
        widths = [320, 390, 820, 1024, 1366, 1440, 1920]
        ov_results = []
        for wv in widths:
            cx = browser.new_context(viewport={'width': wv, 'height': 900})
            cx.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');}catch(e){}")
            px = cx.new_page()
            px.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())
            px.goto(base + '/edit?date=' + f8, wait_until='domcontentloaded')
            px.wait_for_timeout(700)
            px.click('#tabCycleBtn')
            px.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=8000)
            px.wait_for_timeout(150)
            r4 = px.evaluate(OV_JS, six_d)
            px.click('#cySpan8')
            px.wait_for_function("() => document.querySelectorAll('#cyGrid .cy-row').length === 8 && document.getElementById('cyState').hidden", timeout=8000)
            px.wait_for_timeout(150)
            r8 = px.evaluate(OV_JS, six_d)
            ov_results.append((wv, r4, r8))
            cx.close()
        ov_bad = []
        for wv, r4, r8 in ov_results:
            if r4['overflow'] > 1 or r8['overflow'] > 1: ov_bad.append((wv, 'page', r4['overflow'], r8['overflow']))
            for tag, r in (('4주', r4), ('8주', r8)):
                if r['cellOver'] or r['cardOver'] or r['weeklabOver']: ov_bad.append((wv, tag, 'elem', r['cellOver'], r['cardOver'], r['weeklabOver']))
                if wv >= 820 and r['badgeTrunc']: ov_bad.append((wv, tag, 'badge truncated', r['badgeTrunc']))
        check('no horizontal overflow at 320/390/820/1024/1366/1440/1920px (4주 & 8주)', not ov_bad, ov_bad)
        bp_bad = []
        for wv, r4, r8 in ov_results:
            for r in (r4, r8):
                if wv < 820 and not (r['gridDisp'] == 'none' and r['listDisp'] == 'flex'): bp_bad.append((wv, 'list?', r['gridDisp'], r['listDisp']))
                if wv >= 820 and not (r['gridDisp'] == 'flex' and r['listDisp'] == 'none'): bp_bad.append((wv, 'grid?', r['gridDisp'], r['listDisp']))
        check('breakpoint 820px: weekly cards below, 6-column grid at/above', not bp_bad, bp_bad)
        clamp_bad = [(wv, r4['bodyClamp'], r8['bodyClamp'], r4['titleClamp'], r8['titleClamp']) for wv, r4, r8 in ov_results
                     if not (r4['bodyClamp'] is not None and r4['bodyClamp'] >= 4 and r8['bodyClamp'] == 3 and r4['titleClamp'] == 3 and r8['titleClamp'] == 2)]
        check('every width: 4주 body clamp >= 4 · title 3 / 8주 body 3 · title 2', not clamp_bad, clamp_bad)
        line_bad = [(wv, '4주', r4['longVisible'], '8주', r8['longVisible']) for wv, r4, r8 in ov_results
                    if not (r4['longVisible'] is not None and r4['longVisible'] >= 4 and r8['longVisible'] is not None and r8['longVisible'] <= 3)]
        check('every width: 6-line day shows 4–5 lines in 4주, <= 3 lines in 8주', not line_bad, line_bad)
        tab820 = next(r4 for wv, r4, r8 in ov_results if wv == 820)
        check('820px tablet: 6-column grid fits with usable cells (>= 118px) and no label overflow', tab820['gridDisp'] == 'flex' and tab820['cellW'] >= 118 and tab820['weeklabOver'] == 0 and tab820['overflow'] <= 1, (tab820['cellW'], tab820['weeklabOver'], tab820['overflow']))

        # ── 17) 모바일 (<820px): 주별 세로 카드 리스트 ──
        ctxm = browser.new_context(viewport={'width': 390, 'height': 844})
        ctxm.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');}catch(e){}")
        pm = ctxm.new_page()
        merr = []
        pm.on('pageerror', lambda e: merr.append(str(e)))
        pm.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())
        pm.goto(base + '/edit?date=' + f8, wait_until='domcontentloaded')
        pm.wait_for_timeout(800)
        pm.click('#tabCycleBtn')
        pm.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        MO_JS = """(d) => {
            const lb = document.querySelector('#cyList .cy-card[data-date="' + d + '"] .cy-body');
            const ls = lb ? lb.querySelector('.cy-snip') : null;
            return {
                grid: getComputedStyle(document.getElementById('cyGrid')).display,
                list: getComputedStyle(document.getElementById('cyList')).display,
                head: getComputedStyle(document.getElementById('cyHead')).display,
                weeks: document.querySelectorAll('#cyList .cy-week').length,
                cards: document.querySelectorAll('#cyList .cy-card').length,
                week0cards: document.querySelectorAll('#cyList .cy-week[data-week="1"] .cy-card').length,
                head1: (document.querySelector('#cyList .cy-week[data-week="1"] .cy-weekhead') || {}).innerText || '',
                overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                tabFits: document.getElementById('tabCycleBtn').getBoundingClientRect().right <= window.innerWidth,
                span4: document.getElementById('cySpan4').getAttribute('aria-pressed'),
                bodyClamp: parseInt(getComputedStyle(document.querySelector('#cyList .cy-body')).webkitLineClamp, 10),
                titleClamp: parseInt(getComputedStyle(document.querySelector('#cyList .cy-ctitle')).webkitLineClamp, 10),
                titleFont: parseFloat(getComputedStyle(document.querySelector('#cyList .cy-ctitle')).fontSize),
                snipFont: parseFloat(getComputedStyle(document.querySelector('#cyList .cy-body .cy-snip')).fontSize),
                longSnips: lb ? lb.querySelectorAll('.cy-snip').length : 0,
                longVisible: (lb && ls) ? Math.round(lb.clientHeight / parseFloat(getComputedStyle(ls).lineHeight)) : null
            };
        }"""
        mo = pm.evaluate(MO_JS, six_d)
        check('mobile: list shown, grid + weekday header hidden', mo['grid'] == 'none' and mo['list'] == 'flex' and mo['head'] == 'none', (mo['grid'], mo['list'], mo['head']))
        check('mobile: default 4주 — 4 week sections × 6 day cards', mo['span4'] == 'true' and mo['weeks'] == 4 and mo['cards'] == 24 and mo['week0cards'] == 6, (mo['span4'], mo['weeks'], mo['cards'], mo['week0cards']))
        check('mobile: week header shows W1 and Mon ~ Sat range', 'W1' in mo['head1'] and '(월)' in mo['head1'] and '(토)' in mo['head1'], mo['head1'])
        check('mobile: no horizontal overflow and 3 tabs fit', (not mo['overflow']) and mo['tabFits'], mo)
        check('mobile 4주: readable card body (clamp 5, >= 12.5px, 6-line day shows 4–5 lines)', mo['bodyClamp'] == 5 and mo['titleClamp'] == 3 and mo['snipFont'] >= 12.5 and mo['titleFont'] >= 13 and mo['longSnips'] == 5 and mo['longVisible'] >= 4, (mo['bodyClamp'], mo['snipFont'], mo['titleFont'], mo['longSnips'], mo['longVisible']))
        mobile_pick = None
        for ds in range_dates(f4, t4):
            if DAYS.get(ds):
                mobile_pick = ds
                break
        pm.click('#cyList .cy-card[data-date="%s"]' % mobile_pick)
        pm.wait_for_function("() => !document.getElementById('formFields').hidden && document.getElementById('cycleView').hidden", timeout=6000)
        mv = pm.evaluate("() => ({dateVal: document.getElementById('dateInput').value, tabOn: document.getElementById('tabWodBtn').classList.contains('is-on')})")
        check('mobile: tapping a day card opens that date in 정규 와드', mv['dateVal'] == mobile_pick and mv['tabOn'], mv)

        # 모바일 8주 전환: 8주 × 6일 · 본문 3줄 · 넘침 없음
        pm.click('#tabCycleBtn')
        pm.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        pm.click('#cySpan8')
        pm.wait_for_function("() => document.querySelectorAll('#cyList .cy-week').length === 8 && document.getElementById('cyState').hidden", timeout=6000)
        pm.wait_for_timeout(150)
        mo8 = pm.evaluate(MO_JS, six_d)
        check('mobile 8주: 8 week sections × 6 cards, compact body clamp 3 / title 2', mo8['weeks'] == 8 and mo8['cards'] == 48 and mo8['bodyClamp'] == 3 and mo8['titleClamp'] == 2 and mo8['longVisible'] <= 3, (mo8['weeks'], mo8['cards'], mo8['bodyClamp'], mo8['titleClamp'], mo8['longVisible']))
        check('mobile 8주: no horizontal overflow', not mo8['overflow'], mo8['overflow'])
        mobile_pick8 = None
        for ds in range_dates(f8, t8):
            if DAYS.get(ds):
                mobile_pick8 = ds
                break
        pm.click('#cyList .cy-card[data-date="%s"]' % mobile_pick8)
        pm.wait_for_function("() => !document.getElementById('formFields').hidden && document.getElementById('cycleView').hidden", timeout=6000)
        mv8 = pm.evaluate("() => ({dateVal: document.getElementById('dateInput').value, tabOn: document.getElementById('tabWodBtn').classList.contains('is-on')})")
        check('mobile 8주: tapping a day card opens that date in 정규 와드', mv8['dateVal'] == mobile_pick8 and mv8['tabOn'], mv8)
        check('mobile context: no page errors', len(merr) == 0, merr[:3])
        ctxm.close()
        browser.close()

    srv.shutdown()
    fails = [r for r in RESULTS if not r[1]]
    print('\nRESULT: %d/%d passed%s' % (len(RESULTS) - len(fails), len(RESULTS), '' if not fails else ' · %d FAILED' % len(fails)))
    sys.exit(0 if not fails else 1)


if __name__ == '__main__':
    main()
