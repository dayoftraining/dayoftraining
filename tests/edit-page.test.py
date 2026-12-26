#!/usr/bin/env python3
"""/edit 페이지 통합 테스트 (Playwright + 로컬 목 API)

    python3 tests/edit-page.test.py

실제 운영 시트/쓰기 API 는 부르지 않는다. 아래 작은 합성 와드로만 목 서버를 띄워 확인한다.
  · PIN 기억하기 로그인 → 편집 화면 로드
  · 표기 정리 배너: 입력 중에는 본문을 몰래 고치지 않음 / '정리하기' 한 번으로 통일 / 되돌리기 / 숨기기
  · 동작명 자동완성: 후보·이력 힌트·별칭 표시, ↑↓/Enter/Tab/Esc, 탭 선택(pointerdown), 한글 IME 조합 보호,
    커서 위치의 동작 토큰만 교체(앞의 번호·개수·무게·뒤 문장 보존)
  · 전후 등장 이력(±4주): /api/wod?from=&to=&bodies=1 두 번만 호출, 현재 날짜 제외, 3일 내 재등장 경고,
    날짜 누르면 그날 문장 펼침, 이력 실패해도 편집·저장은 가능
  · 저장 시 그 날짜가 걸린 범위 캐시만 무효화하고 다시 불러옴
  · 기존 기능(테마 전환/미리보기/휴강 칩/저장 버튼) 유지
"""
import functools
import json
import os
import re
import sys
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
PIN = '1234'
PORT = 0

# 합성 와드 — 편집 기준일 2027-01-06(수). 앞뒤 4주 안에 Row/Run/Burpee 가 여러 날 나온다.
DAYS = {
    '2026-12-19': {'classType': '컨디셔닝', 'title': 'Team of 2 YG 50sec IG 50sec',
                   'body': 'BB Thruster\nRow\nBike\nSki\nRun'},
    '2026-12-23': {'classType': '하이브리드', 'title': 'Team of 3 For Time',
                   'body': 'Cash Out: 180cal Erg\n교대 시마다: 3명 모두 7 Burpee'},
    '2026-12-24': {'classType': '컨디셔닝', 'title': 'Team of 3 · E15M 30min',
                   'body': '120cal Row/Ski | 120 Burpee Over DB'},
    '2026-12-25': {'classType': '휴강', 'title': '크리스마스 휴강', 'body': '', 'holiday': True},
    '2026-12-28': {'classType': '스트렝스', 'title': '상체 Focus · Team of 3',
                   'body': '6 BB Close Grip Bench Press → 6 Pull-up or Rest\n12 KB Sumo Row → 12 KB Deficit Push-up'},
    '2026-12-30': {'classType': '하이브리드', 'title': 'Team of 3 · 8min on / 1min off x 4',
                   'body': '12→6 BB OHP\n12 BB Reverse Lunge\n2000/1800m Row/Ski\n30sec Sprint Run/Bike'},
    '2027-01-02': {'classType': '하이브리드', 'title': '',
                   'body': '-6 BB Hang Clean & Jerk -> 30sec Ski Sprint\n-6 Dual DB GTO -> 30sec Bike Sprint'},
    '2027-01-05': {'classType': '컨디셔닝', 'title': 'Team of 3 | 8min ON / 1min OFF × 4R',
                   'body': '1. A: 20/16cal Row | B&C: IGYG 10 Burpee Bar Touch\n2. A: 20/16cal Ski'},
    '2027-01-06': {'classType': '컨디셔닝', 'title': 'Team of 3 | 8min ON / 1min OFF × 4R',
                   'body': '1. 10 BB Back Squat\n2. 12/10cal Row Erg -> 10 Push up\n3. 6 Dual DB GTO -> 30sec Tredmill Sprint'},
    '2027-01-08': {'classType': '스트렝스', 'title': '상체집중 고중량',
                   'body': '1. 10 BB Back Squat (고중량)\n2. 10 DB Push Press'},
    '2027-01-25': {'classType': '컨디셔닝', 'title': 'Team of 3',
                   'body': 'Row\nRun\nBurpee\nWall Ball'},
    '2027-02-05': {'classType': '컨디셔닝', 'title': 'Team of 3',
                   'body': 'Run\nRow\nDB Thruster'},
}


def _first_line(body):
    for raw in str(body or '').split('\n'):
        t = raw.strip()
        if not t:
            continue
        t = re.sub(r'^(\d+)\s*[.)]\s+', '', t)
        t = re.sub(r'^[•·▪◦●]\s*', '', t)
        return t
    return ''


def day_summary(d, with_body):
    x = DAYS[d]
    out = {
        'ok': True, 'date': d, 'classType': x['classType'], 'title': x['title'],
        'holiday': bool(x.get('holiday')), 'special': False, 'specialTitle': '',
        'hasBody': bool(str(x['body']).strip()), 'preview': _first_line(x['body']) or x['title'],
    }
    if with_body:
        out['body'] = x['body']
    return out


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
            if 'from' in q or 'to' in q:
                frm, to = q['from'][0], q['to'][0]
                bodies = (q.get('bodies') or [''])[0] in ('1', 'true')
                days = {}
                for d in sorted(DAYS):
                    if frm <= d <= to:
                        days[d] = day_summary(d, bodies)
                return self._json(200, {'ok': True, 'source': 'mock', 'from': frm, 'to': to, 'count': len(days), 'days': days})
            date = (q.get('date') or [''])[0]
            if date not in DAYS:
                return self._json(404, {'ok': False, 'error': 'no_wod', 'date': date})
            x = DAYS[date]
            return self._json(200, {'ok': True, 'source': 'mock', 'date': date, 'classType': x['classType'], 'title': x['title'],
                                    'body': x['body'], 'lines': [], 'updatedAt': None, 'meta': {'tab': '12월 임시 스케줄'}, 'special': None})
        if u.path == '/api/wod-edit':
            if (self.headers.get('x-coach-pin') or '') != PIN:
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': 'PIN 이 올바르지 않습니다.'})
            date = (q.get('date') or [''])[0]
            if (q.get('kind') or [''])[0] == 'special':
                return self._json(200, {'ok': True, 'kind': 'special', 'date': date, 'tab': '스페셜 클래스', 'exists': False, 'row': None, 'title': '', 'body': '', 'cleared': False, 'updatedAt': None})
            if date not in DAYS:
                return self._json(404, {'ok': False, 'error': 'no_wod', 'message': date + ' 에는 등록된 와드가 없어요.'})
            x = DAYS[date]
            return self._json(200, {'ok': True, 'date': date, 'tab': '12월 임시 스케줄', 'row': 9, 'col': 3,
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
        date = p.get('date')
        if date in DAYS:
            DAYS[date] = dict(DAYS[date], title=p.get('title') or '', body=p.get('body') or '',
                              classType=p.get('type') or DAYS[date]['classType'])
            self.server.saved.append(date)
            return self._json(200, {'ok': True, 'date': date, 'tab': '12월 임시 스케줄', 'row': 9, 'col': 3,
                                    'type': DAYS[date]['classType'], 'title': DAYS[date]['title'], 'body': DAYS[date]['body'],
                                    'updatedAt': '2026-12-26T08:00:00.000Z'})
        return self._json(404, {'ok': False, 'error': 'no_wod'})

    def static(self, path):
        rel = path.lstrip('/')
        if rel in ('edit', 'edit/'):
            rel = 'edit/index.html'
        elif rel in ('wod', 'wod/'):
            rel = 'wod/index.html'
        elif rel == '':
            rel = 'index.html'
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


def main():
    srv = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    srv.log = []
    srv.saved = []
    srv.fail_wod = False
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:%d' % srv.server_address[1]
    original = {k: dict(v) for k, v in DAYS.items()}

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={'width': 390, 'height': 844})
        ctx.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');}catch(e){}")
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))

        def route(r):
            u = r.request.url
            if 'fonts.googleapis.com' in u or 'fonts.gstatic.com' in u:
                r.fulfill(status=200, content_type='text/css', body='')
            else:
                r.continue_()
        page.route('**/*', route)

        page.goto(base + '/edit?date=2027-01-06', wait_until='domcontentloaded')
        page.wait_for_timeout(1200)

        # ── 0) 로그인(기억하기) → 편집 화면 ──
        check('PIN remembered → editor screen visible', page.evaluate("() => !document.getElementById('editorScreen').hidden && document.getElementById('lockScreen').hidden"))
        check('date label shows 1월 6일 (수)', '1월 6일 (수)' in page.inner_text('#dateLabel'), page.inner_text('#dateLabel'))
        check('body loaded', 'Row Erg' in page.input_value('#bodyInput'))

        # ── 1) 범위 요청 두 번(앞 28일/뒤 28일, bodies=1), 현재 날짜 제외 ──
        get_calls = [l[1] for l in list(srv.log) if l[0] == 'GET' and l[1].startswith('/api/wod?')]
        check('history fetches exactly 2 ranges', len(get_calls) == 2, get_calls)
        check('range prev = 2026-12-09~2027-01-05 bodies=1',
              any('from=2026-12-09' in c and 'to=2027-01-05' in c and 'bodies=1' in c for c in get_calls), get_calls)
        check('range next = 2027-01-07~2027-02-03 bodies=1',
              any('from=2027-01-07' in c and 'to=2027-02-03' in c and 'bodies=1' in c for c in get_calls), get_calls)
        check('range requests exclude 2027-01-06 itself', not any('2027-01-06' in c for c in get_calls), get_calls)

        # ── 2) 표기 정리 배너: 자동으로 고치지 않음 ──
        raw = page.input_value('#bodyInput')
        check('typing/loading never silently rewrites body', 'Row Erg' in raw and '->' in raw and 'Tredmill' in raw and 'GTO' in raw, raw)
        check('normalize banner visible', page.evaluate("() => !document.getElementById('normalizeBanner').hidden"))
        summary = page.inner_text('#normSummary')
        check('normalize summary counts changes', '6곳' in summary, summary)
        chips = page.inner_text('#normChanges')
        check('normalize chips list erg/typo/arrow', 'Row Erg' in chips and 'Treadmill' in chips and 'GTO' in chips and '화살표' in chips, chips)

        # 숨기기 → 같은 본문 동안 유지
        page.click('#normDismissBtn')
        check('dismiss hides banner', page.evaluate("() => document.getElementById('normalizeBanner').hidden"))
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(120)
        check('same text keeps banner dismissed', page.evaluate("() => document.getElementById('normalizeBanner').hidden"))

        # 정리하기 → 통일 + 완료 상태 + 되돌리기
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value += ' '; ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(150)
        check('banner returns when text changes', page.evaluate("() => !document.getElementById('normalizeBanner').hidden"))
        page.click('#normApplyBtn')
        page.wait_for_timeout(150)
        fixed = page.input_value('#bodyInput')
        check('apply normalizes erg/typo/arrow',
              '12/10cal Row ->' not in fixed and '12/10cal Row ' in fixed and 'Push-up' in fixed and 'Dual DB G2O' in fixed and '30sec Run Sprint' in fixed and '->' not in fixed, fixed)
        check('apply keeps numbers/prefix/suffix', '2. 12/10cal Row ' in fixed and '3. 6 Dual DB G2O → 30sec Run Sprint' in fixed, fixed)
        check('applied state shows done + undo',
              '6곳을 정리했어요' in page.inner_text('#normSummary') and page.evaluate("() => document.getElementById('normUndoBtn').hidden === false && document.getElementById('normApplyBtn').hidden === true"), page.inner_text('#normSummary'))
        page.click('#normUndoBtn')
        page.wait_for_timeout(150)
        check('undo restores original text', page.input_value('#bodyInput') == raw + ' ', repr(page.input_value('#bodyInput')))
        check('banner returns to suggestion after undo', '6곳을 통일할 수 있어요' in page.inner_text('#normSummary'), page.inner_text('#normSummary'))

        # ── 3) 전후 등장 이력 패널 ──
        rows = page.evaluate("""() => [...document.querySelectorAll('.hist-row')].map(r => ({
            name: r.getAttribute('data-movement'),
            text: r.innerText.replace(/\\s+/g, ' '),
            dates: [...r.querySelectorAll('.hist-date')].map(b => b.innerText.replace(/\\s+/g, ' ') + (b.classList.contains('is-warn') ? ' [WARN]' : ''))
        }))""")
        by = {r['name']: r for r in rows}
        check('history lists body movements in order', [r['name'] for r in rows] == ['BB Back Squat', 'Row', 'Push-up', 'Dual DB G2O', 'Run'], [r['name'] for r in rows])
        check('Row prev 1/5(1일 전) warn · next 1/25(19일 후) no warn',
              any('1/5' in d and '1일 전' in d and '[WARN]' in d for d in by['Row']['dates']) and any('1/25' in d and '19일 후' in d and '[WARN]' not in d for d in by['Row']['dates']), by['Row']['dates'])
        check('Row 1일 전 chip shown', '1/5' in by['Row']['text'] and '1일 전' in by['Row']['text'])
        check('Run matches old Treadmill/Tredmill as Run: prev 12/30 next 1/25',
              any('12/30' in d and '7일 전' in d and '[WARN]' not in d for d in by['Run']['dates']) and any('1/25' in d and '19일 후' in d for d in by['Run']['dates']), by['Run']['dates'])
        check('BB Back Squat: prev none, next 1/8 (2일 후) warn',
              '이전 없음' in by['BB Back Squat']['text'] and any('1/8' in d and '2일 후' in d and '[WARN]' in d for d in by['BB Back Squat']['dates']), by['BB Back Squat'])
        check('Push-up: no match within ±4주 → 이전 없음/다음 없음', '이전 없음' in by['Push-up']['text'] and '다음 없음' in by['Push-up']['text'], by['Push-up']['text'])
        check('Dual DB G2O: GTO days counted (prev 1/2, 4일 전 no warn)', any('1/2' in d and '4일 전' in d and '[WARN]' not in d for d in by['Dual DB G2O']['dates']), by['Dual DB G2O']['dates'])
        check('warning badge text present', '1일 전 등장' in page.inner_text('.hist-row[data-movement="Row"]'), page.inner_text('.hist-row[data-movement="Row"]'))
        check('Ski (not in body) not listed in panel', 'Ski' not in [r['name'] for r in rows])
        check('history meta shows movement + warn counts', '동작 5개' in page.inner_text('#histMeta') and '3일 내 재등장' in page.inner_text('#histMeta'), page.inner_text('#histMeta'))
        # 날짜 누르면 그날 문장 펼침
        page.locator('.hist-row[data-movement="Row"] .hist-date[data-dir="prev"]').click()
        page.wait_for_timeout(150)
        detail = page.inner_text('.hist-detail')
        check('tapping date expands matched snippet', '1/5' in detail and '20/16cal Row' in detail and 'Team of 3' in detail, detail)
        check('detail has jump link to /wod?date=2027-01-05', page.get_attribute('.hist-detail .hist-jump', 'href') == '/wod?date=2027-01-05')
        page.locator('.hist-row[data-movement="Row"] .hist-date[data-dir="prev"]').click()
        page.wait_for_timeout(100)
        check('tapping same date collapses detail', page.locator('.hist-detail').count() == 0)

        # ── 4) 자동완성: 타이핑 → 후보(이름+이력 힌트) → ↑↓/Enter ──
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = 'Team of 3\\n1. 10 BB Back'; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(200)
        ac = page.evaluate("""() => ({ open: !document.getElementById('acList').hidden,
            items: [...document.querySelectorAll('.ac-item')].map(x => ({name: x.querySelector('.ac-name').textContent, hint: x.querySelector('.ac-hint').textContent, warn: x.querySelector('.ac-hint').classList.contains('is-warn')})) })""")
        check('autocomplete opens with canonical candidates', ac['open'] and ac['items'] and ac['items'][0]['name'] == 'BB Back Squat', ac)
        check('candidate shows before/after hint', ac['items'] and ac['items'][0]['hint'] == '이전 없음 · 다음 1/8', ac['items'][:2] if ac['items'] else [])
        check('hint warns when next repeat within 3 days', ac['items'] and ac['items'][0]['warn'] is True)
        page.keyboard.press('ArrowDown')
        check('ArrowDown highlights first item', page.evaluate("() => document.querySelector('.ac-item.is-active') && document.querySelector('.ac-item.is-active .ac-name').textContent === 'BB Back Squat'"))
        page.keyboard.press('Enter')
        page.wait_for_timeout(150)
        check('Enter inserts canonical name and moves caret after it',
              page.input_value('#bodyInput') == 'Team of 3\n1. 10 BB Back Squat' and page.evaluate("() => document.getElementById('bodyInput').selectionStart === document.getElementById('bodyInput').value.length"), repr(page.input_value('#bodyInput')))
        check('list closes after selection', page.evaluate("() => document.getElementById('acList').hidden"))
        check('live preview refreshed right after selection', 'BB Back Squat' in page.inner_text('#previewLines').replace('\u00a0', ' '), page.inner_text('#previewLines')[:120])

        # 중간 단어 보완: 기존 문장의 'BB Back' 뒤에 'Squat' 이 이미 있어도 중복 안 됨
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = '2. 10 BB Back Squat → 20 Burpee'; ta.focus(); ta.setSelectionRange(12, 12); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(200)
        page.keyboard.press('Tab')
        page.wait_for_timeout(150)
        check('Tab selection keeps suffix and does not duplicate word', page.input_value('#bodyInput') == '2. 10 BB Back Squat → 20 Burpee', repr(page.input_value('#bodyInput')))

        # Esc 닫기
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = '10 DB Thru'; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(200)
        check('DB Thru → DB Thruster candidate', page.evaluate("() => document.querySelector('.ac-item .ac-name').textContent === 'DB Thruster'"))
        page.keyboard.press('Escape')
        page.wait_for_timeout(100)
        check('Escape closes list', page.evaluate("() => document.getElementById('acList').hidden"))

        # 탭 선택(pointerdown) + 별칭 표시: 한국어 '로잉' → Row
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = '3. 200m 로잉'; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(250)
        ko = page.evaluate("() => ({ name: document.querySelector('.ac-item .ac-name').textContent, alias: document.querySelector('.ac-item .ac-alias') && document.querySelector('.ac-item .ac-alias').textContent })")
        check('Korean alias 로잉 → Row with alias cue', ko['name'] == 'Row' and ko['alias'] == '로잉', ko)
        page.locator('.ac-item').first.dispatch_event('pointerdown')
        page.wait_for_timeout(150)
        check('tapping candidate replaces only the token', page.input_value('#bodyInput') == '3. 200m Row', repr(page.input_value('#bodyInput')))
        check('caret ends right after inserted name', page.evaluate("() => { const ta = document.getElementById('bodyInput'); return ta.selectionStart === ta.value.length; }"))

        # 한국어 IME 조합 중 Enter 는 후보를 고르지 않는다
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = '10 버피'; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true})); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(250)
        open_before = page.evaluate("() => !document.getElementById('acList').hidden")
        page.evaluate("""() => { document.getElementById('bodyInput').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', isComposing:true, bubbles:true, cancelable:true})); }""")
        page.wait_for_timeout(100)
        check('IME composition: list open, Enter during composition ignored',
              open_before and page.input_value('#bodyInput') == '10 버피' and page.evaluate("() => !document.getElementById('acList').hidden"), page.input_value('#bodyInput'))
        page.evaluate("""() => { document.getElementById('bodyInput').dispatchEvent(new CompositionEvent('compositionend', {bubbles:true})); }""")
        page.wait_for_timeout(120)
        check('compositionend keeps list open for the Korean token', page.evaluate("() => !document.getElementById('acList').hidden"))
        page.keyboard.press('ArrowDown')
        page.keyboard.press('Enter')
        page.wait_for_timeout(150)
        check('after composition ends ↑ + Enter selects 버피 → Burpee', page.input_value('#bodyInput') == '10 Burpee', repr(page.input_value('#bodyInput')))

        # 헤더 줄·메모에서는 뜨지 않는다
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = 'Team of 3 | 10min ON'; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(200)
        check('no autocomplete in header line', page.evaluate("() => document.getElementById('acList').hidden"))
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = '※ 버피 메모'; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(200)
        check('no autocomplete in note line', page.evaluate("() => document.getElementById('acList').hidden"))

        # ── 5) 저장 ──
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = '1. 10 BB Back Squat\\n2. 10 Wall Ball'; ta.focus(); ta.setSelectionRange(0,0); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(250)
        def range_gets():
            return [l[1] for l in srv.log if l[0] == 'GET' and l[1].startswith('/api/wod?')]
        before = len(range_gets())
        page.click('#saveBtn')
        page.wait_for_timeout(700)
        check('save POST sent', any(l[0] == 'POST' and l[1] == '/api/wod-edit' for l in srv.log) and srv.saved == ['2027-01-06'], srv.saved)
        check('saved box visible', page.evaluate("() => !document.getElementById('savedBox').hidden"))
        check('saving current day adds no range requests (current date excluded from ±4주)', len(range_gets()) - before == 0, range_gets())
        check('history stays ready after save', page.locator('.hist-row').count() == 2, page.locator('.hist-row').count())

        # 저장한 날이 들어간 범위를 캐시한 뒤 → 그 날을 저장하면 그 범위만 무효화되어 다시 받는다
        def goto_date(d):
            page.evaluate("(d) => { const i = document.getElementById('dateInput'); i.value = d; i.dispatchEvent(new Event('change', {bubbles:true})); }", d)
            page.wait_for_timeout(800)
        goto_date('2027-01-08')  # 1/8: 앞 범위(12/11~1/7)에 1/6 포함
        g8 = range_gets()[before:]
        check('moving to 1/8 loads its 2 ranges', len(g8) == 2 and any('from=2026-12-11' in g and 'to=2027-01-07' in g for g in g8) and any('from=2027-01-09' in g and 'to=2027-02-05' in g for g in g8), g8)
        r8 = page.evaluate("""() => { const r = document.querySelector('.hist-row[data-movement=\"BB Back Squat\"]'); return r ? r.innerText.replace(/\\s+/g, ' ') : ''; }""")
        check('1/8 history shows saved 1/6 occurrence 2일 전 warn', '1/6' in r8 and '2일 전' in r8 and '2일 전 등장' in r8, r8)
        goto_date('2027-01-06')  # cached keys → no new request
        check('going back to 1/6 reuses memory cache (no range request)', len(range_gets()) == before + 2, range_gets())
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value += '\\nDB Push Press'; ta.focus(); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(200)
        page.click('#saveBtn')
        page.wait_for_timeout(700)
        check('second save on 1/6 OK', srv.saved == ['2027-01-06', '2027-01-06'] and page.locator('.hist-row').count() == 3, (srv.saved, page.locator('.hist-row').count()))
        goto_date('2027-01-08')  # 1/8 의 앞 범위만 무효화됨 → 정확히 1번만 다시 받음
        gets = range_gets()
        new_gets = gets[before + 2:]
        check('save invalidated only the cached range covering 1/6 (1 refetch)', len(new_gets) == 1 and 'from=2026-12-11' in new_gets[0] and 'to=2027-01-07' in new_gets[0], new_gets)
        r8b = page.evaluate("""() => { const r = document.querySelector('.hist-row[data-movement=\"DB Push Press\"]'); return r ? r.innerText.replace(/\\s+/g, ' ') : ''; }""")
        check('1/8 history now sees newly saved DB Push Press on 1/6 (fresh data)', '1/6' in r8b and '2일 전' in r8b, r8b)

        # 저장 안 하고 날짜를 옮기면 확인 창 (기존 동작 유지) — 취소
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value += ' '; ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(100)
        dialogs = []
        page.on('dialog', lambda d: (dialogs.append(d.message), d.dismiss()))
        page.click('#nextBtn')
        page.wait_for_timeout(200)
        check('dirty navigation still confirms (existing UX)', len(dialogs) == 1 and '저장하지 않은' in dialogs[0], dialogs)
        check('date unchanged after dismissing confirm', '1월 8일' in page.inner_text('#dateLabel'), page.inner_text('#dateLabel'))

        # ── 6) 이력 API 실패해도 편집·저장 가능 ──
        ctx.close()

        # 실패 케이스는 새 페이지에서 (깨끗한 이벤트 등록)
        srv.fail_wod = True
        ctx2 = browser.new_context(viewport={'width': 390, 'height': 844})
        ctx2.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');}catch(e){}")
        p2 = ctx2.new_page()
        p2.on('pageerror', lambda e: errors.append(str(e)))
        p2.route('**/*', route)
        p2.goto(base + '/edit?date=2027-01-08', wait_until='domcontentloaded')
        p2.wait_for_timeout(1000)
        check('history failure: editor still usable', p2.evaluate("() => !document.getElementById('formFields').hidden && document.getElementById('bodyInput').value.includes('BB Back Squat')"))
        check('history failure: friendly message with retry', '불러오지 못했어요' in p2.inner_text('#historyBody') and p2.locator('.hist-retry').count() == 1, p2.inner_text('#historyBody'))
        p2.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = '1. 10 BB Back Squat\\n2. 10 Row'; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        p2.wait_for_timeout(200)
        check('history failure: autocomplete still works (no hint crash)', p2.evaluate("() => !document.getElementById('acList').hidden && document.querySelector('.ac-item .ac-name').textContent === 'Row'"))
        p2.keyboard.press('Escape')
        srv.fail_wod = False
        p2.click('.hist-retry')
        p2.wait_for_timeout(600)
        check('retry loads history', p2.locator('.hist-row').count() == 2, p2.locator('.hist-row').count())
        p2.click('#saveBtn')
        p2.wait_for_timeout(600)
        check('save still works after history retry', p2.evaluate("() => !document.getElementById('savedBox').hidden") and '2027-01-08' in srv.saved, srv.saved)
        ctx2.close()

        # ── 7) 테마 전환·기존 UI ──
        ctx3 = browser.new_context(viewport={'width': 390, 'height': 844})
        ctx3.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');}catch(e){}")
        p3 = ctx3.new_page()
        p3.on('pageerror', lambda e: errors.append(str(e)))
        p3.route('**/*', route)
        p3.goto(base + '/edit?date=2027-01-06', wait_until='domcontentloaded')
        p3.wait_for_timeout(900)
        p3.click('#brandLogo')
        p3.wait_for_timeout(200)
        check('logo toggles theme to white', p3.evaluate("() => document.documentElement.getAttribute('data-theme')") == 'white')
        p3.click('#brandLogo')
        p3.wait_for_timeout(200)
        check('logo toggles back to dark', p3.evaluate("() => document.documentElement.getAttribute('data-theme')") == 'dark')
        check('휴강 chip exists', p3.locator('#typeChips .chip[data-type="휴강"]').count() == 1)
        check('preview toggle works', p3.evaluate("() => { document.getElementById('previewToggle').click(); return document.getElementById('previewBody').hidden; }"))
        p3.evaluate("() => document.getElementById('previewToggle').click()")
        # 404 날짜
        p3.evaluate("() => { const i = document.getElementById('dateInput'); i.value = '2027-03-01'; i.dispatchEvent(new Event('change', {bubbles:true})); }")
        p3.wait_for_timeout(600)
        check('empty date shows friendly message', '등록된 와드가 없어요' in p3.inner_text('#loadMsg'), p3.inner_text('#loadMsg'))
        ctx3.close()

        check('no page errors', len(errors) == 0, errors[:3])
        browser.close()

    srv.shutdown()
    fails = [r for r in RESULTS if not r[1]]
    print('\nRESULT: %d/%d passed%s' % (len(RESULTS) - len(fails), len(RESULTS), '' if not fails else ' · %d FAILED' % len(fails)))
    sys.exit(0 if not fails else 1)


if __name__ == '__main__':
    main()
