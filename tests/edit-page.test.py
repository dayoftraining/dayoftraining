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
import time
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


# PR #91 M6: 프로덕션 /api/wod 범위 응답은 본문을 4000자에서 자른다 (편집 상한 5000자) — 이 날짜만 그렇게 흉내
TRUNCATE_RANGE = {'2027-01-13'}
# PR #91 B1: 스페셜 클래스 데이터 (제목은 회원 화면에서 숨겨야 한다)
SPECIAL_DAYS = {
    '2027-01-08': {'title': '스페셜 제목 숨김 테스트', 'body': '10 Wall Ball\n5 Burpee',
                   'lines': [{'kind': 'numbered', 'number': 1, 'text': '10 Wall Ball'}, {'kind': 'numbered', 'number': 2, 'text': '5 Burpee'}]},
}


def day_summary(d, with_body, source=None):
    x = (source or DAYS)[d]
    out = {
        'ok': True, 'date': d, 'classType': x['classType'], 'title': x['title'],
        'holiday': bool(x.get('holiday')), 'special': False, 'specialTitle': '',
        'hasBody': bool(str(x['body']).strip()), 'preview': _first_line(x['body']) or x['title'],
    }
    if with_body:
        out['body'] = x['body']
        if d in TRUNCATE_RANGE and len(out['body']) > 4000:
            out['body'] = out['body'][:4000]
    return out


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def _send(self, status, data, ctype='application/json; charset=utf-8', extra_headers=None):
        data = data if isinstance(data, bytes) else data.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    def _json(self, status, obj, extra_headers=None):
        self._send(status, json.dumps(obj, ensure_ascii=False), extra_headers=extra_headers)

    def _cookie_authed(self):
        # /edit 쿠키 인증(v1.8.0) — mock 세션 쿠키
        return 'dot_coach_session=mock-session' in (self.headers.get('Cookie') or '')

    def _wod_edit_auth(self):
        # 새 세션 쿠키 또는 예전 x-coach-pin 헤더(레거시 호환) 모두 허용
        if (self.headers.get('x-coach-pin') or '') == PIN:
            return True
        return self._cookie_authed()

    def _cookie_auth_action(self, p):
        # login / session / logout 은 본문의 action 으로 처리한다 — 처리했으면 응답을 돌려준다
        action = str((p or {}).get('action') or '').strip().lower()
        if action == 'login':
            _ld = getattr(self.server, 'login_delay', 0)
            if _ld:
                time.sleep(_ld)
            if (p or {}).get('pin') == PIN:
                return self._json(200, {'ok': True, 'authenticated': True}, {'Set-Cookie': 'dot_coach_session=mock-session; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000'})
            return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': 'PIN 이 올바르지 않습니다.'})
        if action == 'session':
            if self._cookie_authed():
                return self._json(200, {'ok': True, 'authenticated': True}, {'Set-Cookie': 'dot_coach_session=mock-session; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000'})
            return self._json(200, {'ok': True, 'authenticated': False})
        if action == 'logout':
            return self._json(200, {'ok': True}, {'Set-Cookie': 'dot_coach_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'})
        return None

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
                # CDN·서버 캐시 시뮬레이션: stale_ranges 면 저장 전 스냅샷을 돌려준다
                # (stale_ignore_fresh 면 fresh 파라미터를 붙여도 계속 옛값 → 클라이언트 로컬 오버라이드 검증용)
                src = DAYS
                if getattr(self.server, 'stale_ranges', False):
                    if 'fresh' not in q or getattr(self.server, 'stale_ignore_fresh', False):
                        src = getattr(self.server, 'snapshot', None) or DAYS
                days = {}
                for d in sorted(src):
                    if frm <= d <= to:
                        days[d] = day_summary(d, bodies, src)
                return self._json(200, {'ok': True, 'source': 'mock', 'from': frm, 'to': to, 'count': len(days), 'days': days})
            date = (q.get('date') or [''])[0]
            if date not in DAYS:
                return self._json(404, {'ok': False, 'error': 'no_wod', 'date': date})
            x = DAYS[date]
            sp = None
            if date in SPECIAL_DAYS:
                sp = dict(SPECIAL_DAYS[date], tab='스페셜 클래스', row=4)
            return self._json(200, {'ok': True, 'source': 'mock', 'date': date, 'classType': x['classType'], 'title': x['title'],
                                    'body': x['body'], 'lines': [{'kind': 'paragraph', 'text': ln} for ln in x['body'].split('\n') if ln.strip()],
                                    'updatedAt': None, 'meta': {'tab': '12월 임시 스케줄'}, 'special': sp})
        if u.path == '/api/wod-edit':
            if not self._wod_edit_auth():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': 'PIN 이 필요합니다.'})
            if getattr(self.server, 'fail_wod_edit', False):
                return self._json(500, {'ok': False, 'error': 'internal_error', 'message': 'mock fail'})
            date = (q.get('date') or [''])[0]
            if (q.get('kind') or [''])[0] == 'rules':
                return self._json(200, {'ok': True, 'kind': 'rules', 'tab': '표기 규칙', 'exists': True, 'count': 0, 'rules': []})
            if (q.get('kind') or [''])[0] == 'special':
                sp = SPECIAL_DAYS.get(date)
                if sp:
                    return self._json(200, {'ok': True, 'kind': 'special', 'date': date, 'tab': '스페셜 클래스', 'exists': True, 'row': 4,
                                            'title': sp['title'], 'body': sp['body'], 'cleared': False, 'updatedAt': None})
                return self._json(200, {'ok': True, 'kind': 'special', 'date': date, 'tab': '스페셜 클래스', 'exists': False, 'row': None, 'title': '', 'body': '', 'cleared': False, 'updatedAt': None})
            if date not in DAYS:
                return self._json(404, {'ok': False, 'error': 'no_wod', 'message': date + ' 에는 등록된 WOD가 없어요.'})
            x = DAYS[date]
            return self._json(200, {'ok': True, 'date': date, 'tab': '12월 임시 스케줄', 'row': 9, 'col': 3,
                                    'type': x['classType'], 'title': x['title'], 'body': x['body'], 'updatedAt': None})
        return self.static(u.path)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n) if n else b''
        self.server.log.append(('POST', self.path))
        if u.path == '/api/wod':
            # /wod 회원 확인 게이트(2027-01-02): mock 서버는 항상 인증된 회원으로 간주한다
            q = urllib.parse.parse_qs(u.query)
            p = json.loads(raw.decode('utf-8')) if raw else {}
            action = ((q.get('action') or [''])[0] or str(p.get('action') or '')).strip().lower()
            if action == 'session':
                return self._json(200, {'ok': True, 'authenticated': True, 'member': True, 'coach': False, 'read': False})
            if action == 'logout':
                return self._json(200, {'ok': True}, {'Set-Cookie': 'dot_wod_member=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'})
            if action == 'login':
                return self._json(200, {'ok': True, 'authenticated': True, 'member': True, 'exp': 0},
                                  {'Set-Cookie': 'dot_wod_member=mock; Path=/; HttpOnly; SameSite=Strict; Max-Age=4838400'})
            return self._json(400, {'ok': False, 'error': 'bad_request'})
        if u.path != '/api/wod-edit':
            return self._json(404, {'ok': False})
        p = json.loads(raw.decode('utf-8')) if raw else {}
        handled = self._cookie_auth_action(p)
        if handled is not None:
            return handled
        if not self._wod_edit_auth():
            return self._json(401, {'ok': False, 'error': 'unauthorized'})
        date = p.get('date')
        if getattr(self.server, 'save_delay', 0):
            time.sleep(self.server.save_delay)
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
        elif rel in ('tv', 'tv/'):
            rel = 'tv/index.html'
        elif rel == '':
            rel = 'index.html'
        fp = os.path.normpath(os.path.join(ROOT, rel))
        if not fp.startswith(ROOT) or not os.path.isfile(fp):
            return self._send(404, 'not found', 'text/plain; charset=utf-8')
        ext = os.path.splitext(fp)[1].lower()
        ctype = {'.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
                 '.css': 'text/css; charset=utf-8',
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
    srv.fail_wod_edit = False
    srv.login_delay = 0
    srv.stale_ranges = False
    srv.stale_ignore_fresh = False
    srv.snapshot = None
    srv.save_delay = 0
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:%d' % srv.server_address[1]
    original = {k: dict(v) for k, v in DAYS.items()}

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={'width': 390, 'height': 844})
        ctx.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctx.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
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
        page.wait_for_timeout(1800)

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
        check('normalize summary counts changes (6 = Row · Push-up · GTO · Tredmill · arrows x2; Treadmill stays Treadmill)', '6곳' in summary, summary)
        chips = page.inner_text('#normChanges')
        check('normalize chips list arrow/typo/erg (first 4 chips + 1종 more; Treadmill stays Treadmill)', 'Row Erg' in chips and 'Tredmill → Treadmill' in chips and 'Treadmill → Run' not in chips and 'Treadmill → Treadmill' not in chips and '화살표' in chips and '+1종' in chips, chips)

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
              '12/10cal Row ->' not in fixed and '12/10cal Row ' in fixed and 'Push-up' in fixed and 'Dual DB G2O' in fixed and '30sec Treadmill Sprint' in fixed and '->' not in fixed, fixed)
        check('apply keeps numbers/prefix/suffix', '2. 12/10cal Row ' in fixed and '3. 6 Dual DB G2O → 30sec Treadmill Sprint' in fixed, fixed)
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
        check('history lists body movements in order (v1.7.0: Dual DB G2O grouped as DB G2O)', [r['name'] for r in rows] == ['BB Back Squat', 'Row', 'Push-up', 'DB G2O', 'Run'], [r['name'] for r in rows])
        check('Row (erg) dates shown but 3일 내 경고 배지 없음: prev 1/5(1일 전) · next 1/25(19일 후)',
              any('1/5' in d and '1일 전' in d and '[WARN]' not in d for d in by['Row']['dates']) and any('1/25' in d and '19일 후' in d and '[WARN]' not in d for d in by['Row']['dates']), by['Row']['dates'])
        check('Row 1일 전 chip shown (erg history dates still listed)', '1/5' in by['Row']['text'] and '1일 전' in by['Row']['text'])
        check('Run matches old Treadmill/Tredmill as Run (erg dates, no warn): prev 12/30 next 1/25',
              any('12/30' in d and '7일 전' in d and '[WARN]' not in d for d in by['Run']['dates']) and any('1/25' in d and '19일 후' in d for d in by['Run']['dates']), by['Run']['dates'])
        check('BB Back Squat: prev none, next 1/8 (2일 후) warn',
              '이전 없음' in by['BB Back Squat']['text'] and any('1/8' in d and '2일 후' in d and '[WARN]' in d for d in by['BB Back Squat']['dates']), by['BB Back Squat'])
        check('Push-up: KB Deficit Push-up on 12/28 grouped as Push-up (prev 12/28 · 9일 전, no warn; next 없음)', any('12/28' in d and '9일 전' in d and '[WARN]' not in d for d in by['Push-up']['dates']) and '다음 없음' in by['Push-up']['text'], by['Push-up'])
        check('DB G2O: GTO days counted (prev 1/2, 4일 전 no warn)', any('1/2' in d and '4일 전' in d and '[WARN]' not in d for d in by['DB G2O']['dates']), by['DB G2O']['dates'])
        check('warning badge only on non-erg movement (BB Back Squat), none on erg Row',
              page.locator('.hist-row[data-movement="Row"] .hist-warn').count() == 0 and '2일 뒤 재등장' in page.inner_text('.hist-row[data-movement="BB Back Squat"] .hist-warn'),
              (page.locator('.hist-row[data-movement="Row"] .hist-warn').count(), page.inner_text('.hist-row[data-movement="BB Back Squat"]')))
        check('Ski (not in body) not listed in panel', 'Ski' not in [r['name'] for r in rows])
        check('history meta counts only non-erg warns (동작 5개 · 3일 내 재등장 1)', '동작 5개' in page.inner_text('#histMeta') and '3일 내 재등장 1' in page.inner_text('#histMeta') and '3일 내 재등장 2' not in page.inner_text('#histMeta'), page.inner_text('#histMeta'))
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
        page.locator('.ac-item').first.click()  # 실제 포인터: pointerdown → pointerup(같은 항목) 에서 선택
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
        page.keyboard.press('Escape')  # 자동완성 패널이 하단 저장 버튼을 덮을 수 있어 닫고 저장
        page.wait_for_timeout(100)
        # 저장 직후 CDN/서버 메모리 캐시가 옛값을 주는 상황을 흥내: 스냅샷 고정 + fresh 파라미터도 무시
        srv.snapshot = {k: dict(v) for k, v in DAYS.items()}
        srv.stale_ranges = True
        srv.stale_ignore_fresh = True
        page.click('#saveBtn')
        page.wait_for_timeout(700)
        check('second save on 1/6 OK', srv.saved == ['2027-01-06', '2027-01-06'] and page.locator('.hist-row').count() == 3, (srv.saved, page.locator('.hist-row').count()))
        goto_date('2027-01-08')  # 1/8 의 앞 범위만 무효화됨 → 정확히 1번만 다시 받음
        gets = range_gets()
        new_gets = gets[before + 2:]
        check('save invalidated only the cached range covering 1/6 (1 refetch)', len(new_gets) == 1 and 'from=2026-12-11' in new_gets[0] and 'to=2027-01-07' in new_gets[0], new_gets)
        check('refetch after save adds cache-bypass fresh param', len(new_gets) == 1 and 'fresh=' in new_gets[0] and 'bodies=1' in new_gets[0], new_gets)
        r8b = page.evaluate("""() => { const r = document.querySelector('.hist-row[data-movement=\"DB Push Press\"]'); return r ? r.innerText.replace(/\\s+/g, ' ') : ''; }""")
        check('1/8 history now sees newly saved DB Push Press on 1/6 even when CDN/server cache is stale', '1/6' in r8b and '2일 전' in r8b, (r8b, srv.stale_ranges))
        srv.stale_ranges = False
        srv.stale_ignore_fresh = False
        srv.snapshot = None

        # v1.8.5: 게시 전 편집은 초안(localStorage)으로만 — 날짜를 옮겨도 확인 창 없이 이동, 돌아오면 초안 복원 (live 누수 없음)
        page.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value += ' DRAFT_MARK'; ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        page.wait_for_timeout(750)  # 0.5s 디바운스 초안 저장
        d0 = page.evaluate("""() => ({ barHidden: document.getElementById('draftBar').hidden, tag: document.querySelector('.draft-tag').textContent,
            draftKey: Object.keys(localStorage).filter(k => k.indexOf('dot_wod_draft_v1:') === 0).sort(),
            tagName: document.querySelector('.draft-tag').tagName }) """)
        check('draft autosave (0.5s): draftBar visible 임시 저장됨 · 미게시 + localStorage dot_wod_draft_v1:2027-01-08 + no live POST',
              d0['barHidden'] is False and d0['tag'] == '임시 저장됨 · 미게시' and any('2027-01-08' in k for k in d0['draftKey'])
              and srv.saved == ['2027-01-06', '2027-01-06'], d0)
        dialogs = []
        page.on('dialog', lambda d: (dialogs.append(d.message), d.accept()))
        page.click('#nextBtn')
        page.wait_for_timeout(400)
        check('navigating with an unpublished draft shows no confirm dialog and moves to next day',
              len(dialogs) == 0 and page.evaluate("() => document.getElementById('dateInput').value") == '2027-01-09', dialogs)
        page.click('#prevBtn')
        page.wait_for_function("() => document.getElementById('dateInput').value === '2027-01-08' && !document.getElementById('formFields').hidden", timeout=5000)
        page.wait_for_timeout(200)
        dr = page.evaluate("""() => ({ date: document.getElementById('dateInput').value, body: document.getElementById('bodyInput').value,
            barHidden: document.getElementById('draftBar').hidden, saved: ['2027-01-06', '2027-01-06'] })""")
        check('returning to 2027-01-08 restores the draft into the editor + draftBar visible (live server value untouched)',
              dr['date'] == '2027-01-08' and 'DRAFT_MARK' in dr['body'] and dr['barHidden'] is False, dr)

        # ── 6) 이력 API 실패해도 편집·저장 가능 ──
        ctx.close()

        # 실패 케이스는 새 페이지에서 (깨끗한 이벤트 등록)
        srv.fail_wod = True
        ctx2 = browser.new_context(viewport={'width': 390, 'height': 844})
        ctx2.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctx2.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        p2 = ctx2.new_page()
        p2.on('pageerror', lambda e: errors.append(str(e)))
        p2.route('**/*', route)
        p2.goto(base + '/edit?date=2027-01-08', wait_until='domcontentloaded')
        p2.wait_for_timeout(1800)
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
        ctx3.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctx3.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        p3 = ctx3.new_page()
        p3.on('pageerror', lambda e: errors.append(str(e)))
        p3.route('**/*', route)
        p3.goto(base + '/edit?date=2027-01-06', wait_until='domcontentloaded')
        p3.wait_for_timeout(1800)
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
        check('empty date shows friendly message', '등록된 WOD가 없어요' in p3.inner_text('#loadMsg'), p3.inner_text('#loadMsg'))
        ctx3.close()

        # ── 7-b) 시즌 배지(● 새해) 탭 → 시즌 테마 OFF/ON + 새로고침 유지 + 로고 다크/화이트 유지 ──
        ctxS = browser.new_context(viewport={'width': 390, 'height': 844})
        ctxS.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        ps = ctxS.new_page()
        ps.on('pageerror', lambda e: errors.append(str(e)))
        ps.route('**/*', route)
        ps.goto(base + '/edit?date=2027-01-06&season=newyear', wait_until='domcontentloaded')
        ps.wait_for_timeout(1200)
        ps.wait_for_selector('#editorScreen:not([hidden])', timeout=5000)
        ps.wait_for_selector('#seasonChip:not([hidden])', timeout=5000)
        e0 = ps.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
            tag: c.tagName, type: c.getAttribute('type'), hidden: c.hidden, text: c.textContent.trim(),
            pressed: c.getAttribute('aria-pressed'), season: document.documentElement.getAttribute('data-season'),
            theme: document.documentElement.getAttribute('data-theme'),
            ribbon: getComputedStyle(document.body, '::before').height }; }""")
        check('season badge on /edit is a real <button type=button> labelled 새해 with aria-pressed=true + ribbon',
              e0['tag'] == 'BUTTON' and e0['type'] == 'button' and not e0['hidden'] and e0['text'] == '새해'
              and e0['pressed'] == 'true' and e0['season'] == 'newyear' and e0['ribbon'] == '3px', e0)
        ps.click('#seasonChip')
        ps.wait_for_timeout(150)
        e1 = ps.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
            hidden: c.hidden, visible: !!c.getBoundingClientRect().width, pressed: c.getAttribute('aria-pressed'),
            off: c.classList.contains('is-off'), season: document.documentElement.getAttribute('data-season'),
            ribbon: getComputedStyle(document.body, '::before').content,
            stored: (() => { try { return localStorage.getItem('dot_season_off:newyear'); } catch (e) { return 'ERR'; } })() }; }""")
        check('tapping ● 새해 on /edit turns the season theme OFF and keeps the badge faintly visible',
              e1['season'] == '' and e1['pressed'] == 'false' and e1['off'] and e1['visible'] and not e1['hidden']
              and e1['ribbon'] == 'none' and e1['stored'] == '1', e1)
        ps.reload(wait_until='domcontentloaded')
        ps.wait_for_timeout(1200)
        ps.wait_for_selector('#editorScreen:not([hidden])', timeout=5000)
        e2 = ps.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
            hidden: c.hidden, pressed: c.getAttribute('aria-pressed'), off: c.classList.contains('is-off'),
            season: document.documentElement.getAttribute('data-season'),
            stored: (() => { try { return localStorage.getItem('dot_season_off:newyear'); } catch (e) { return 'ERR'; } })() }; }""")
        check('season OFF persists across /edit reload (faint badge, aria-pressed=false)',
              e2['season'] == '' and e2['pressed'] == 'false' and e2['off'] and not e2['hidden'] and e2['stored'] == '1', e2)
        ps.click('#seasonChip')
        ps.wait_for_timeout(150)
        e3 = ps.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
            pressed: c.getAttribute('aria-pressed'), off: c.classList.contains('is-off'),
            season: document.documentElement.getAttribute('data-season'),
            stored: (() => { try { return localStorage.getItem('dot_season_off:newyear'); } catch (e) { return 'ERR'; } })() }; }""")
        check('tapping the faint badge again turns the /edit season theme back ON (storage cleared)',
              e3['season'] == 'newyear' and e3['pressed'] == 'true' and not e3['off'] and e3['stored'] is None, e3)
        # 로고 탭 = 다크/화이트 전환은 그대로 (시즌 테마와 별개 · 화이트 테마에서도 시즌 포인트 유지)
        ps.click('#brandLogo')
        ps.wait_for_timeout(150)
        e4 = ps.evaluate("""() => ({ theme: document.documentElement.getAttribute('data-theme'), season: document.documentElement.getAttribute('data-season'), pressed: document.getElementById('seasonChip').getAttribute('aria-pressed') })""")
        check('logo tap still toggles dark→white on /edit while season theme stays ON',
              e4['theme'] == 'white' and e4['season'] == 'newyear' and e4['pressed'] == 'true', e4)
        ps.click('#brandLogo')
        ps.wait_for_timeout(150)
        e5 = ps.evaluate("""() => ({ theme: document.documentElement.getAttribute('data-theme'), season: document.documentElement.getAttribute('data-season') })""")
        check('logo tap toggles white→dark on /edit and season theme is untouched',
              e5['theme'] == 'dark' and e5['season'] == 'newyear', e5)
        ctxS.close()

        # ── 8) 번호 매기기: 표기 정리와 분리된 배너 · 변경 전/후 미리보기 · 적용/되돌리기 ──
        ctxN = browser.new_context(viewport={'width': 390, 'height': 844})
        ctxN.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxN.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pn = ctxN.new_page()
        pn.on('pageerror', lambda e: errors.append(str(e)))
        pn.route('**/*', route)
        pn.goto(base + '/edit?date=2027-01-02', wait_until='domcontentloaded')
        pn.wait_for_timeout(1800)
        g6_raw = pn.input_value('#bodyInput')
        check('1/2(토) G6 original stays as-is (no auto numbering while loading/typing)', g6_raw.startswith('-6 BB Hang Clean & Jerk ->') and '\n-6 Dual DB GTO ->' in g6_raw, repr(g6_raw))
        check('number banner visible separately from normalize banner',
              pn.evaluate("() => !document.getElementById('numberBanner').hidden && !document.getElementById('normalizeBanner').hidden"),
              (pn.evaluate("() => document.getElementById('numberBanner').hidden"), pn.evaluate("() => document.getElementById('normalizeBanner').hidden")))
        check('number banner cites separate title/summary', '번호 매기기' in pn.inner_text('#numberBanner') and '2줄을 번호' in pn.inner_text('#numSummary'), pn.inner_text('#numberBanner'))
        prev = pn.inner_text('#numPreview')
        check('number preview shows before and after lines', '-6 BB Hang Clean & Jerk' in prev and '1. 6 BB Hang Clean & Jerk' in prev and '2. 6 Dual DB GTO' in prev, prev)
        pn.click('#numApplyBtn')
        pn.wait_for_timeout(200)
        numbered = pn.input_value('#bodyInput')
        check('number apply converts -6 lines to 1. 6 BB …',
              numbered == '1. 6 BB Hang Clean & Jerk -> 30sec Ski Sprint\n2. 6 Dual DB GTO -> 30sec Bike Sprint', repr(numbered))
        check('number applied state shows done + undo (apply hidden)',
              '2줄을 번호로 바꿨어요' in pn.inner_text('#numSummary') and pn.evaluate("() => !document.getElementById('numUndoBtn').hidden && document.getElementById('numApplyBtn').hidden"), pn.inner_text('#numSummary'))
        check('numbering alone does not normalize arrows/typos', '->' in numbered and 'GTO' in numbered and '→' not in numbered, numbered)
        pv_num = pn.evaluate("() => [...document.querySelectorAll('#previewLines .ln-num')].map(x => x.innerText.replace(/\\s+/g, ' ').trim())")
        check('edit preview renders numbered 1. 6 BB … lines', len(pv_num) == 2 and pv_num[0].startswith('1.') and '6 BB Hang Clean & Jerk' in pv_num[0] and pv_num[1].startswith('2.'), pv_num)
        pn.click('#numUndoBtn')
        pn.wait_for_timeout(200)
        check('number undo restores original text', pn.input_value('#bodyInput') == g6_raw, repr(pn.input_value('#bodyInput')))
        check('number suggestion returns after undo', '2줄을 번호' in pn.inner_text('#numSummary'), pn.inner_text('#numSummary'))
        # 숨기기 → 같은 본문 동안 유지, 본문이 바뀌면 다시 제안
        pn.click('#numDismissBtn')
        pn.wait_for_timeout(100)
        check('number dismiss hides banner', pn.evaluate("() => document.getElementById('numberBanner').hidden"))
        pn.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        pn.wait_for_timeout(120)
        check('same text keeps number banner dismissed', pn.evaluate("() => document.getElementById('numberBanner').hidden"))
        pn.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value += ' '; ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        pn.wait_for_timeout(150)
        check('number banner returns when text changes', pn.evaluate("() => !document.getElementById('numberBanner').hidden"))
        # 번호 매기기 뒤 표기 정리 — 숫자가 그대로 유지되고 표기만 바뀜
        pn.click('#numApplyBtn')
        pn.wait_for_timeout(150)
        pn.click('#normApplyBtn')
        pn.wait_for_timeout(200)
        both = pn.input_value('#bodyInput')
        check('numbering then 정리하기 keeps numbers and normalizes terms',
              both == '1. 6 BB Hang Clean & Jerk → 30sec Ski Sprint\n2. 6 Dual DB G2O → 30sec Bike Sprint', repr(both))
        # 기존 번호가 섞인 묶음 → 바꾸지 않고 건너뜀 안내
        pn.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = '1. Burpee\\n- Row\\n- Ski'; ta.focus(); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        pn.wait_for_timeout(200)
        check('mixed block shows 기존 번호가 섞여 건너뜀 notice and hides apply',
              (not pn.evaluate("() => document.getElementById('numberBanner').hidden")) and '기존 번호가 섞여 건너뜀' in pn.inner_text('#numNote') and pn.evaluate("() => document.getElementById('numApplyBtn').hidden"), pn.inner_text('#numberBanner'))
        # 깨끗한 묶음과 섞인 묶음이 함께 있으면 깨끗한 묶음만 번호를 매기고, 끝나도 건너뜀 안내는 남는다
        pn.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = '- Burpee\\n- Row\\n\\n- Ski\\n- Bike\\n2. Squat'; ta.focus(); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        pn.wait_for_timeout(200)
        check('partial: clean block offered with skipped notice', '2줄을 번호' in pn.inner_text('#numSummary') and '기존 번호가 섞여 건너뜀' in pn.inner_text('#numNote') and not pn.evaluate("() => document.getElementById('numApplyBtn').hidden"), pn.inner_text('#numberBanner'))
        pn.click('#numApplyBtn')
        pn.wait_for_timeout(200)
        check('partial apply numbers clean block only and keeps skip notice',
              pn.input_value('#bodyInput') == '1. Burpee\n2. Row\n\n- Ski\n- Bike\n2. Squat' and '2줄을 번호로 바꿨어요' in pn.inner_text('#numSummary') and '기존 번호가 섞여 건너뜀' in pn.inner_text('#numNote'), (pn.input_value('#bodyInput'), pn.inner_text('#numberBanner')))
        # 같은 블록에 1개뿐인 - 줄은 제안하지 않는다
        pn.evaluate("""() => { const ta = document.getElementById('bodyInput'); ta.value = '- Burpee'; ta.focus(); ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        pn.wait_for_timeout(200)
        check('lone - item shows no number banner', pn.evaluate("() => document.getElementById('numberBanner').hidden"))
        ctxN.close()

        # ── 9) 모바일 후보 목록: 390×740 · 390×420(가상 키보드) 가시성 + 터치 스크롤 오선택 방지 ──
        ctx4 = browser.new_context(viewport={'width': 390, 'height': 740}, has_touch=True)
        ctx4.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctx4.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        p4 = ctx4.new_page()
        p4.on('pageerror', lambda e: errors.append(str(e)))
        p4.route('**/*', route)
        p4.goto(base + '/edit?date=2027-01-06', wait_until='domcontentloaded')
        p4.wait_for_timeout(1800)

        def open_ac(pg, text):
            pg.evaluate("""(t) => { const ta = document.getElementById('bodyInput'); ta.value = t; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""", text)
            pg.wait_for_timeout(250)

        def ac_metrics(pg):
            return pg.evaluate("""() => { const l=document.getElementById('acList'); const r=l.getBoundingClientRect();
                const items=[...l.querySelectorAll('.ac-item')].map(x=>{const q=x.getBoundingClientRect(); return {top:q.top,bottom:q.bottom};});
                const vis=items.filter(q=>q.top >= Math.max(0, r.top)-0.5 && q.bottom <= Math.min(innerHeight, r.bottom)+0.5).length;
                const vv = window.visualViewport;
                return {hidden: l.hidden, top: r.top, bottom: r.bottom, left: r.left, right: r.right, ih: innerHeight, iw: innerWidth,
                        vh: vv ? vv.height : innerHeight, items: items.length, visibleItems: vis, scrollTop: l.scrollTop, scrollH: l.scrollHeight, clientH: l.clientHeight,
                        position: getComputedStyle(l).position}; }""")

        open_ac(p4, '1. DB')
        m = ac_metrics(p4)
        check('390×740 dark: candidates open (>=6 items)', (not m['hidden']) and m['items'] >= 6, m)
        check('390×740 dark: list wholly inside viewport', m['top'] >= 0 and m['bottom'] <= 740 and m['left'] >= 0 and m['right'] <= 390, m)
        check('390×740 dark: at least 4 candidates fully visible', m['visibleItems'] >= 4, m)
        p4.click('#brandLogo')
        p4.wait_for_timeout(150)
        open_ac(p4, '1. DB ')
        open_ac(p4, '1. DB')
        mw = ac_metrics(p4)
        check('390×740 white: list wholly inside viewport with >=4 candidates visible', mw['top'] >= 0 and mw['bottom'] <= 740 and mw['left'] >= 0 and mw['right'] <= 390 and mw['visibleItems'] >= 4, mw)
        p4.click('#brandLogo')
        p4.wait_for_timeout(150)
        # 가상 키보드가 올라온 상황 (390×420)
        open_ac(p4, '1. DB')
        p4.set_viewport_size({'width': 390, 'height': 420})
        p4.wait_for_timeout(350)
        mk = ac_metrics(p4)
        check('390×420 keyboard: list still open', not mk['hidden'], mk)
        check('390×420 keyboard: list repositions inside visible area (top>=0, bottom<=420)', mk['top'] >= 0 and mk['bottom'] <= 420, mk)
        check('390×420 keyboard: at least 3 candidates fully visible', mk['visibleItems'] >= 3, mk)
        p4.set_viewport_size({'width': 390, 'height': 740})
        p4.wait_for_timeout(350)
        # 터치 스크롤: 10px 이상 끌면 선택되지 않고 목록이 실제로 스크롤된다
        open_ac(p4, '1. DB')
        m0 = ac_metrics(p4)
        val0 = p4.input_value('#bodyInput')
        box = p4.evaluate("""() => { const l = document.getElementById('acList'); const r = l.getBoundingClientRect(); return {x: r.left + r.width/2, y1: r.top + r.height - 30, y2: r.top + 30}; }""")
        cdp = ctx4.new_cdp_session(p4)
        try:
            cdp.send('Emulation.setTouchEmulationEnabled', {'enabled': True})
        except Exception:
            pass
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': box['x'], 'y': box['y1'], 'id': 1}]})
        steps = 8
        for i in range(1, steps + 1):
            y = box['y1'] + (box['y2'] - box['y1']) * i / steps
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': box['x'], 'y': y, 'id': 1}]})
            p4.wait_for_timeout(16)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        p4.wait_for_timeout(400)
        m1 = ac_metrics(p4)
        check('touch drag (>=10px): list actually scrolled', m1['scrollH'] > m1['clientH'] and m1['scrollTop'] > m0['scrollTop'], (m0['scrollTop'], m1['scrollTop'], m1['scrollH'], m1['clientH']))
        check('touch drag: body text NOT replaced by a candidate', p4.input_value('#bodyInput') == val0, repr(p4.input_value('#bodyInput')))
        check('touch drag: list stays open', not m1['hidden'], m1)
        # 같은 지점을 가볍게 탭(이동 없음)하면 그 항목이 선택된다
        tap = p4.evaluate("""() => { const l = document.getElementById('acList'); const r = l.getBoundingClientRect(); return {x: r.left + r.width/2, y: r.top + 60}; }""")
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': tap['x'], 'y': tap['y'], 'id': 2}]})
        p4.wait_for_timeout(40)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        p4.wait_for_timeout(400)
        val2 = p4.input_value('#bodyInput')
        check('touch tap (no move): selects candidate and closes list', val2 != val0 and val2.startswith('1. ') and p4.evaluate("() => document.getElementById('acList').hidden"), repr(val2))
        try:
            cdp.detach()
        except Exception:
            pass
        ctx4.close()

        # ── 10) /tv · /wod 렌더러: 번호 매기기 결과 '1. 6 BB …' 가 numbered 로 표시 ──
        numbered_lines = [
            {'kind': 'paragraph', 'text': 'Team of 3'},
            {'kind': 'numbered', 'number': 1, 'text': '6 BB Hang Clean & Jerk → 30sec Ski Sprint'},
            {'kind': 'numbered', 'number': 2, 'text': '6 BB Floor Press → 30sec Run Sprint'},
            {'kind': 'numbered', 'number': 3, 'text': '6 Dual DB G2O → 30sec Bike Sprint'},
        ]

        def view_route(r):
            u = r.request.url
            if '/api/wod' in u:
                if r.request.method == 'POST':
                    # /wod 회원 확인 게이트(2027-01-02): 세션 확인은 통과로 응답
                    r.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': True, 'authenticated': True, 'member': True, 'coach': False, 'read': False}))
                    return
                r.fulfill(status=200, content_type='application/json', body=json.dumps({
                    'ok': True, 'date': '2027-01-02', 'classType': '하이브리드', 'title': '', 'lines': numbered_lines,
                    'body': '\n'.join(l['text'] for l in numbered_lines), 'updatedAt': None, 'special': None}))
            elif '/api/team' in u:
                # /tv 전체 읽기 코드 게이트(v1.12.0) — 세션 확인은 통과, 팀 데이터는 없음으로 응답
                if r.request.method == 'POST':
                    r.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': True, 'authenticated': True, 'coach': False, 'read': True}))
                else:
                    r.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': True, 'expired': True, 'expiresAt': None, 'team': None}))
            elif 'fonts.googleapis.com' in u or 'fonts.gstatic.com' in u:
                r.fulfill(status=200, content_type='text/css', body='')
            else:
                r.continue_()

        ctx5 = browser.new_context(viewport={'width': 1280, 'height': 720})
        p5 = ctx5.new_page()
        p5.on('pageerror', lambda e: errors.append('tv: ' + str(e)))
        p5.route('**/*', view_route)
        p5.goto(base + '/tv?date=2027-01-02&rotate=0&theme=dark&season=off', wait_until='domcontentloaded')
        p5.wait_for_timeout(1200)
        tv_nums = p5.evaluate("() => [...document.querySelectorAll('.ln-num')].map(x => x.innerText.replace(/\\s+/g, ' ').trim())")
        check('/tv renders numbered lines 1./2./3. with 6 BB … text', len(tv_nums) >= 3 and tv_nums[0].startswith('1.') and '6 BB Hang Clean & Jerk' in tv_nums[0] and tv_nums[1].startswith('2.') and tv_nums[2].startswith('3.'), tv_nums[:5])
        ctx5.close()

        ctx6 = browser.new_context(viewport={'width': 390, 'height': 844})
        p6 = ctx6.new_page()
        p6.on('pageerror', lambda e: errors.append('wod: ' + str(e)))
        p6.route('**/*', view_route)
        p6.goto(base + '/wod?date=2027-01-02', wait_until='domcontentloaded')
        p6.wait_for_timeout(1200)
        wod_nums = p6.evaluate("() => [...document.querySelectorAll('.ln-num')].map(x => x.innerText.replace(/\\s+/g, ' ').trim())")
        check('/wod renders numbered lines 1./2./3. with 6 BB … text', len(wod_nums) >= 3 and wod_nums[0].startswith('1.') and '6 BB Hang Clean & Jerk' in wod_nums[0] and wod_nums[2].startswith('3.'), wod_nums[:5])
        ctx6.close()

        # ── 11) 저장 시 or Rest 안내 자동 삽입 — 배지 · 1회 해제 · 중복 방지 ──
        OR_NOTE = '※ 초·중급 2인조: "or Rest" 선택 가능'
        OR_SEP = '─────────────'
        ctx7 = browser.new_context(viewport={'width': 390, 'height': 844})
        ctx7.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');}catch(e){}")
        ctx7.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        p7 = ctx7.new_page()
        p7.on('pageerror', lambda e: errors.append('orrest: ' + str(e)))
        p7.route('**/*', route)
        p7.goto(base + '/edit?date=2026-12-28', wait_until='domcontentloaded')
        p7.wait_for_timeout(1800)
        p7.keyboard.press('Escape')
        init_or = p7.evaluate("""() => ({
            body: document.getElementById('bodyInput').value,
            bannerShown: !document.getElementById('autoNoteBanner').hidden,
            title: document.getElementById('autoNoteTitle').textContent,
            preview: document.getElementById('autoNotePreview').textContent,
            badgeShown: !document.getElementById('previewAutoNoteBadge').hidden,
            badgeText: document.getElementById('previewAutoNoteBadge').textContent,
            checked: document.getElementById('autoNoteSkipInput').checked
        })""")
        check('or Rest: loading does not silently rewrite body (banner explains instead)',
              'or Rest' in init_or['body'] and OR_SEP not in init_or['body'] and init_or['bannerShown'] and init_or['checked'] is False,
              init_or)
        check('or Rest: banner title/preview show exact separator + note',
              init_or['title'] == '저장 시 or Rest 안내 자동 추가' and init_or['preview'] == OR_SEP + '\n' + OR_NOTE, init_or)
        check('or Rest: preview card badge says 저장 시 or Rest 안내 자동 추가', init_or['badgeShown'] and init_or['badgeText'] == '저장 시 or Rest 안내 자동 추가', init_or)

        # 체크 한 번으로 이번 저장 1회 해제 → 저장 시 본문이 바뀌지 않고, 저장 후 다시 배지가 돌아온다
        p7.click('.autonote-skip')
        p7.wait_for_timeout(120)
        skip_on = p7.evaluate("""() => ({title: document.getElementById('autoNoteTitle').textContent, previewHidden: document.getElementById('autoNotePreview').hidden, badgeHidden: document.getElementById('previewAutoNoteBadge').hidden, checked: document.getElementById('autoNoteSkipInput').checked})""")
        check('or Rest: skip checkbox hides preview badge for this save only', skip_on['checked'] and skip_on['previewHidden'] and skip_on['badgeHidden'] and '자동 추가하지 않아요' in skip_on['title'], skip_on)
        raw_or = '1. 6 BB Close Grip Bench Press → 6 Pull-up or Rest\n2. 12 KB Sumo Row'
        p7.evaluate("""(v) => { const ta = document.getElementById('bodyInput'); ta.value = v; ta.focus(); ta.setSelectionRange(v.length, v.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""", raw_or)
        p7.wait_for_timeout(200)
        p7.keyboard.press('Escape')
        p7.click('#saveBtn')
        p7.wait_for_timeout(700)
        check('or Rest: skipped save posts body unchanged (no note inserted)',
              DAYS['2026-12-28']['body'] == raw_or and OR_SEP not in DAYS['2026-12-28']['body'], repr(DAYS['2026-12-28']['body']))
        after_skip = p7.evaluate("""() => ({bannerShown: !document.getElementById('autoNoteBanner').hidden, checked: document.getElementById('autoNoteSkipInput').checked, title: document.getElementById('autoNoteTitle').textContent})""")
        check('or Rest: skip is consumed after one save — banner returns unchecked',
              after_skip['bannerShown'] and not after_skip['checked'] and after_skip['title'] == '저장 시 or Rest 안내 자동 추가', after_skip)

        # 이번에는 체크 없이 저장 → 구분선 + ※ 문구가 본문 끝에 한 번만 붙는다
        p7.click('#saveBtn')
        p7.wait_for_timeout(700)
        saved_or = DAYS['2026-12-28']['body']
        check('or Rest: save appends separator + exact note at the bottom',
              saved_or.startswith(raw_or) and saved_or == raw_or + '\n' + OR_SEP + '\n' + OR_NOTE, repr(saved_or))
        after_save = p7.evaluate("""() => ({body: document.getElementById('bodyInput').value, bannerHidden: document.getElementById('autoNoteBanner').hidden, badgeHidden: document.getElementById('previewAutoNoteBadge').hidden})""")
        check('or Rest: saved body with note is shown and banner disappears (no duplicate)',
              after_save['body'] == saved_or and after_save['bannerHidden'] and after_save['badgeHidden'], after_save)

        # 다시 저장해도 중복 삽입 없음
        p7.click('#saveBtn')
        p7.wait_for_timeout(700)
        saved_or2 = DAYS['2026-12-28']['body']
        check('or Rest: saving again never duplicates the note', saved_or2 == saved_or and saved_or2.count(OR_NOTE) == 1 and saved_or2.count(OR_SEP) == 1, repr(saved_or2))

        # 'Rest or'(상급 옵션)는 배지도 안내도 뜨지 않는다
        rest_or = '1. 12 BB Zercher Lunge\n2. 6/6 Single DB OHP / Rest or Hanging Hollow'
        p7.evaluate("""(v) => { const ta = document.getElementById('bodyInput'); ta.value = v; ta.focus(); ta.setSelectionRange(v.length, v.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""", rest_or)
        p7.wait_for_timeout(200)
        rest_or_ui = p7.evaluate("""() => ({bannerHidden: document.getElementById('autoNoteBanner').hidden, badgeHidden: document.getElementById('previewAutoNoteBadge').hidden})""")
        check('Rest or: advanced option does not show the or Rest banner or badge', rest_or_ui['bannerHidden'] and rest_or_ui['badgeHidden'], rest_or_ui)
        p7.keyboard.press('Escape')
        p7.click('#saveBtn')
        p7.wait_for_timeout(700)
        check('Rest or: save leaves body untouched (no note inserted)', DAYS['2026-12-28']['body'] == rest_or, repr(DAYS['2026-12-28']['body']))
        ctx7.close()

        # ── 11-b) M1: 저장 실패 후 '이번 저장은 빼기' 체크 유지 → 재시도에서 건너뛰고 성공 시 해제 ──
        DAYS['2026-12-28'] = dict(original['2026-12-28'])
        ctx9 = browser.new_context(viewport={'width': 390, 'height': 844})
        ctx9.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');}catch(e){}")
        ctx9.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        p9 = ctx9.new_page()
        p9.on('pageerror', lambda e: errors.append('m1: ' + str(e)))
        p9_saves = []

        def route9(r):
            u = r.request.url
            if 'fonts.googleapis.com' in u or 'fonts.gstatic.com' in u:
                r.fulfill(status=200, content_type='text/css', body='')
                return
            if '/api/wod-edit' in u and r.request.method == 'POST' and '"action"' not in (r.request.post_data or ''):
                p9_saves.append(r.request.post_data)
                if len(p9_saves) == 1:
                    r.fulfill(status=502, content_type='application/json', body=json.dumps({'ok': False, 'error': 'upstream_error', 'message': '저장 서버 오류(모의 502)'}))
                    return
            r.continue_()

        p9.route('**/*', route9)
        p9.goto(base + '/edit?date=2026-12-28', wait_until='domcontentloaded')
        p9.wait_for_timeout(1800)
        p9.keyboard.press('Escape')
        m1_initial = p9.evaluate("""() => ({body: document.getElementById('bodyInput').value, bannerShown: !document.getElementById('autoNoteBanner').hidden, checked: document.getElementById('autoNoteSkipInput').checked})""")
        check('M1: or Rest body shows banner unchecked before skip', m1_initial['bannerShown'] and not m1_initial['checked'] and 'or Rest' in m1_initial['body'], m1_initial)
        p9.click('.autonote-skip')
        p9.wait_for_timeout(120)
        p9.click('#saveBtn')
        p9.wait_for_timeout(700)
        m1_fail = p9.evaluate("""() => ({checked: document.getElementById('autoNoteSkipInput').checked, bannerHidden: document.getElementById('autoNoteBanner').hidden, title: document.getElementById('autoNoteTitle').textContent, msg: document.getElementById('saveMsg').textContent, msgHidden: document.getElementById('saveMsg').hidden})""")
        check('M1: after 502 save failure checkbox stays checked and or Rest note is NOT inserted',
              len(p9_saves) == 1 and m1_fail['checked'] and not m1_fail['bannerHidden'] and '자동 추가하지 않아요' in m1_fail['title']
              and (not m1_fail['msgHidden']) and '502' in m1_fail['msg'] and OR_SEP not in DAYS['2026-12-28']['body'], (m1_fail, DAYS['2026-12-28']['body']))
        p9.click('#saveBtn')
        p9.wait_for_timeout(700)
        m1_retry = p9.evaluate("""() => ({checked: document.getElementById('autoNoteSkipInput').checked, bannerHidden: document.getElementById('autoNoteBanner').hidden, title: document.getElementById('autoNoteTitle').textContent, badgeHidden: document.getElementById('previewAutoNoteBadge').hidden})""")
        retry_body = DAYS['2026-12-28']['body']
        check('M1: retry with checkbox still checked skips the ※ note (noted body rejected, raw body saved)',
              len(p9_saves) == 2 and 'or Rest' in retry_body and OR_SEP not in retry_body and OR_NOTE not in retry_body
              and json.loads(p9_saves[0])['body'] == json.loads(p9_saves[1])['body'], (p9_saves, retry_body))
        check('M1: after retry succeeds the skip resets and banner returns unchecked',
              not m1_retry['bannerHidden'] and not m1_retry['checked'] and m1_retry['title'] == '저장 시 or Rest 안내 자동 추가' and not m1_retry['badgeHidden'], m1_retry)
        p9.click('#saveBtn')
        p9.wait_for_timeout(700)
        third_body = DAYS['2026-12-28']['body']
        check('M1: next save after the reset inserts the ※ note once', third_body == retry_body + '\n' + OR_SEP + '\n' + OR_NOTE, repr(third_body))
        ctx9.close()
        DAYS['2026-12-28'] = dict(original['2026-12-28'])

        # ── 11-c) L3: or Rest 안내를 붙이면 5000자를 넘는 본문은 저장 전에 배너에서 경고 ──
        OR_TAIL = '\n' + OR_SEP + '\n' + OR_NOTE
        base_over = '1. 10 Push-up or Rest\n'
        over_final_len = 5001
        body_over = base_over + '가' * (over_final_len - len(OR_TAIL) - len(base_over))
        body_ok = base_over + '가' * (5000 - len(OR_TAIL) - len(base_over))
        ctx10 = browser.new_context(viewport={'width': 390, 'height': 844})
        ctx10.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');}catch(e){}")
        ctx10.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        p10 = ctx10.new_page()
        p10.on('pageerror', lambda e: errors.append('l3: ' + str(e)))
        p10.route('**/*', route)
        p10.goto(base + '/edit?date=2026-12-28', wait_until='domcontentloaded')
        p10.wait_for_timeout(1800)
        p10.keyboard.press('Escape')
        p10.evaluate("""(v) => { const ta = document.getElementById('bodyInput'); ta.value = v; ta.focus(); ta.setSelectionRange(v.length, v.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""", body_over)
        p10.wait_for_timeout(200)
        l3_over = p10.evaluate("""() => ({bannerShown: !document.getElementById('autoNoteBanner').hidden, warnShown: !document.getElementById('autoNoteWarn').hidden, warn: document.getElementById('autoNoteWarn').textContent, badgeShown: !document.getElementById('previewAutoNoteBadge').hidden})""")
        check('L3: when appending the note pushes body over 5000 chars the banner warns before save',
              l3_over['bannerShown'] and l3_over['warnShown'] and '5001자' in l3_over['warn'] and '5000자' in l3_over['warn'] and '빼기' in l3_over['warn'] and l3_over['badgeShown'], l3_over)
        p10.evaluate("""(v) => { const ta = document.getElementById('bodyInput'); ta.value = v; ta.dispatchEvent(new Event('input', {bubbles:true})); }""", body_ok)
        p10.wait_for_timeout(200)
        l3_ok = p10.evaluate("""() => ({bannerShown: !document.getElementById('autoNoteBanner').hidden, warnShown: !document.getElementById('autoNoteWarn').hidden, warn: document.getElementById('autoNoteWarn').textContent})""")
        check('L3: at exactly 5000 chars after appending, no warning is shown', l3_ok['bannerShown'] and not l3_ok['warnShown'] and l3_ok['warn'] == '', l3_ok)
        p10.evaluate("""(v) => { const ta = document.getElementById('bodyInput'); ta.value = v; ta.dispatchEvent(new Event('input', {bubbles:true})); }""", body_over)
        p10.wait_for_timeout(200)
        p10.click('.autonote-skip')
        p10.wait_for_timeout(150)
        l3_skip = p10.evaluate("""() => ({warnShown: !document.getElementById('autoNoteWarn').hidden, title: document.getElementById('autoNoteTitle').textContent, checked: document.getElementById('autoNoteSkipInput').checked})""")
        check('L3: with skip checked the note will not be appended so the over-5000 warning clears',
              l3_skip['checked'] and (not l3_skip['warnShown']) and '자동 추가하지 않아요' in l3_skip['title'], l3_skip)
        p10.click('.autonote-skip')
        p10.wait_for_timeout(150)
        l3_unskip = p10.evaluate("""() => ({warnShown: !document.getElementById('autoNoteWarn').hidden, warn: document.getElementById('autoNoteWarn').textContent})""")
        check('L3: unchecking skip shows the over-5000 warning again', l3_unskip['warnShown'] and '5001자' in l3_unskip['warn'], l3_unskip)
        ctx10.close()
        DAYS['2026-12-28'] = dict(original['2026-12-28'])

        # ── 11) /edit 쿠키 인증 전환(v1.8.0) — 평문 PIN 저장 제거·400일 쿠키 로그인/세션/로그아웃 ──
        ctx8 = browser.new_context(viewport={'width': 390, 'height': 844})
        ctx8.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');localStorage.setItem('dotCoachEditPin','1234');sessionStorage.setItem('dotCoachEditPin','1234');sessionStorage.setItem('dot_edit_pin','1234');}catch(e){}")
        p8 = ctx8.new_page()
        p8.on('pageerror', lambda e: errors.append('cookie-auth: ' + str(e)))
        p8.route('**/*', route)
        req_log = []
        p8.on('request', lambda r: req_log.append({'url': r.url, 'method': r.method, 'pin': r.headers.get('x-coach-pin'), 'post': r.post_data}))
        p8.goto(base + '/edit?date=2027-01-06', wait_until='domcontentloaded')
        p8.wait_for_timeout(1800)
        st7 = p8.evaluate("""() => ({
            lock: !document.getElementById('lockScreen').hidden,
            editor: !document.getElementById('editorScreen').hidden,
            lsEdit: localStorage.getItem('dot_edit_pin'),
            lsCoach: localStorage.getItem('dotCoachEditPin'),
            ssCoach: sessionStorage.getItem('dotCoachEditPin'),
            ssEdit: sessionStorage.getItem('dot_edit_pin'),
            docCookie: document.cookie,
            rememberExists: !!document.getElementById('rememberInput'),
            lockText: document.getElementById('lockScreen').innerText
        })""")
        check('cookie auth: no cookie → lock screen (legacy localStorage PIN alone no longer unlocks)', st7['lock'] and not st7['editor'], st7)
        check('cookie auth: legacy plaintext keys cleared on load (localStorage dot_edit_pin/dotCoachEditPin, sessionStorage dotCoachEditPin/dot_edit_pin)',
              st7['lsEdit'] is None and st7['lsCoach'] is None and st7['ssCoach'] is None and st7['ssEdit'] is None, st7)
        check('cookie auth: remember checkbox removed from lock screen', not st7['rememberExists'], st7['rememberExists'])
        check('cookie auth: init called POST action=session', any('/api/wod-edit' in r['url'] and r['method'] == 'POST' and r['post'] and 'session' in r['post'] for r in req_log), req_log[:4])

        # 틀린 PIN → 인라인 오류
        p8.fill('#pinInput', '9999')
        p8.click('#lockBtn')
        p8.wait_for_selector('#lockError:not([hidden])')
        check('cookie auth: wrong PIN shows inline error', '올바르지 않' in p8.inner_text('#lockError'), p8.inner_text('#lockError'))
        check('cookie auth: still locked after wrong PIN', p8.evaluate("() => !document.getElementById('lockScreen').hidden && document.getElementById('editorScreen').hidden"))

        # 맞는 PIN → 쿠키 로그인(login POST) → 편집 화면
        p8.fill('#pinInput', PIN)
        p8.click('#lockBtn')
        p8.wait_for_timeout(700)
        st7b = p8.evaluate("""() => ({
            lock: document.getElementById('lockScreen').hidden,
            editor: !document.getElementById('editorScreen').hidden,
            lsEdit: localStorage.getItem('dot_edit_pin'), lsCoach: localStorage.getItem('dotCoachEditPin'),
            ssCoach: sessionStorage.getItem('dotCoachEditPin'), ssEdit: sessionStorage.getItem('dot_edit_pin'),
            docCookie: document.cookie,
            body: document.getElementById('bodyInput').value
        })""")
        check('cookie auth: correct PIN logs in → editor visible + WOD loaded', st7b['lock'] and st7b['editor'] and len(st7b['body'].strip()) > 0, st7b)
        check('cookie auth: login POST action=login used (no x-coach-pin header on any request)',
              any('/api/wod-edit' in r['url'] and r['method'] == 'POST' and r['post'] and 'login' in r['post'] for r in req_log) and all(r['pin'] is None for r in req_log),
              [r for r in req_log if r['pin'] is not None][:2])
        check('cookie auth: legacy keys are NOT written back after login',
              st7b['lsEdit'] is None and st7b['lsCoach'] is None and st7b['ssCoach'] is None and st7b['ssEdit'] is None, st7b)
        check('cookie auth: session cookie is HttpOnly (not visible to document.cookie)', 'dot_coach_session' not in (st7b['docCookie'] or ''), st7b['docCookie'])

        # 상단 잠금(로그아웃) → POST action=logout + 쿠키 삭제 + 잠금 화면
        p8.click('#lockNowBtn')
        p8.wait_for_timeout(500)
        st7c = p8.evaluate("() => ({ lock: !document.getElementById('lockScreen').hidden, editor: !document.getElementById('editorScreen').hidden, lockBtnHidden: document.getElementById('lockNowBtn').hidden })")
        check('cookie auth: 잠금(logout) shows lock screen and hides editor', st7c['lock'] and not st7c['editor'] and st7c['lockBtnHidden'], st7c)
        check('cookie auth: logout POST action=logout sent', any('/api/wod-edit' in r['url'] and r['method'] == 'POST' and r['post'] and 'logout' in r['post'] for r in req_log), req_log[-4:])
        p8.reload(wait_until='domcontentloaded')
        p8.wait_for_timeout(700)
        check('cookie auth: after logout + reload stays locked (cookie cleared)', p8.evaluate("() => !document.getElementById('lockScreen').hidden && document.getElementById('editorScreen').hidden"))

        # 다시 로그인 → 새로고침해도 쿠키 세션으로 바로 편집 화면
        p8.fill('#pinInput', PIN)
        p8.click('#lockBtn')
        p8.wait_for_timeout(700)
        p8.reload(wait_until='domcontentloaded')
        p8.wait_for_timeout(900)
        check('cookie auth: after login + reload editor opens from cookie session (no PIN needed)',
              p8.evaluate("() => document.getElementById('lockScreen').hidden && !document.getElementById('editorScreen').hidden && document.getElementById('bodyInput').value.trim().length > 0"))
        ctx8.close()

        # ── 12) PR#67 M2: 잠금 뒤 늦게 도착한 로그인 응답은 인증 상태·쿠키를 되살리지 못한다 ──
        ctx9 = browser.new_context(viewport={'width': 390, 'height': 844})
        p9 = ctx9.new_page()
        errs9 = []
        p9.on('pageerror', lambda e: errs9.append(str(e)))
        req9 = []
        p9.on('request', lambda rq: req9.append({'url': rq.url, 'post': rq.post_data or ''}) if ('/api/wod-edit' in rq.url and rq.method == 'POST') else None)
        p9.route('**/*', lambda r: (r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_()))
        p9.goto(base + '/edit?date=2027-01-06', wait_until='domcontentloaded')
        p9.wait_for_timeout(600)
        check('late login: starts on lock screen with no cookie', p9.evaluate("() => !document.getElementById('lockScreen').hidden && document.getElementById('editorScreen').hidden"))
        srv.login_delay = 1.2
        p9.fill('#pinInput', PIN)
        p9.click('#lockBtn')
        p9.wait_for_timeout(250)
        p9.evaluate("() => document.getElementById('lockNowBtn').click()")  # 응답 오기 전에 잠금 (authGen 증가)
        p9.wait_for_timeout(1500)  # 늦게 도착한 로그인 응답 + 정리 logout 처리 시간
        srv.login_delay = 0
        late = p9.evaluate("() => ({ lock: !document.getElementById('lockScreen').hidden, editor: !document.getElementById('editorScreen').hidden, lockBtnHidden: document.getElementById('lockNowBtn').hidden })")
        check('PR67 M2: late login response after lock does NOT revive the editor', late['lock'] and not late['editor'], late)
        logouts = [r for r in req9 if 'logout' in r['post']]
        check('PR67 M2: late login success triggers a cleanup logout POST (cookie cleared)', len(logouts) >= 2, [r['post'][:40] for r in req9])
        p9.reload(wait_until='domcontentloaded')
        p9.wait_for_timeout(700)
        check('PR67 M2: after reload the page stays locked (cookie not revived)', p9.evaluate("() => !document.getElementById('lockScreen').hidden && document.getElementById('editorScreen').hidden"))
        check('PR67 M2: no page errors', len(errs9) == 0, errs9[:3])
        ctx9.close()

        # ── 13) v1.8.5 /edit 임시 자동 저장(초안) — localStorage only · 복원 · 초안 버리기 · 게시 · no live leak ──
        ctxD = browser.new_context(viewport={'width': 390, 'height': 844})
        ctxD.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxD.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pd = ctxD.new_page()
        errsD = []
        pd.on('pageerror', lambda e: errsD.append(str(e)))
        postsD = []
        pd.on('request', lambda rq: postsD.append(rq.post_data or '') if ('/api/wod-edit' in rq.url and rq.method == 'POST' and '2027-01-05' in (rq.post_data or '')) else None)
        pd.route('**/*', route)
        live05 = dict(DAYS['2027-01-05'])

        def type_field(pg, fid, val):
            pg.evaluate("""(a) => { const e = document.getElementById(a.f); e.value = a.v; e.dispatchEvent(new Event('input', {bubbles:true})); }""", {'f': fid, 'v': val})

        def draft_info(pg, date):
            return pg.evaluate("""(d) => { let raw = null; try { raw = localStorage.getItem('dot_wod_draft_v1:' + d); } catch (e) {} let parsed = null; try { parsed = raw ? JSON.parse(raw) : null; } catch (e) {}
                return { raw: raw, parsed: parsed, barHidden: document.getElementById('draftBar').hidden, tag: document.querySelector('.draft-tag').textContent,
                    discard: document.getElementById('draftDiscardBtn').textContent, publish: document.getElementById('draftPublishBtn').textContent,
                    body: document.getElementById('bodyInput').value, title: document.getElementById('titleInput').value, type: document.getElementById('typeInput').value,
                    saveBtn: document.getElementById('saveBtn').textContent } }""", date)

        pd.goto(base + '/edit?date=2027-01-05', wait_until='domcontentloaded')
        pd.wait_for_timeout(1800)
        d0 = draft_info(pd, '2027-01-05')
        check('draft: fresh load → draftBar hidden · no draft key · publish button label 게시',
              d0['barHidden'] is True and d0['raw'] is None and d0['saveBtn'] == '게시', d0)

        # 1) 타자 → 0.5s 디바운스 초안 저장 (localStorage only · 서버 POST 없음)
        type_field(pd, 'titleInput', '드래프트 제목')
        type_field(pd, 'bodyInput', live05['body'] + '\nDRAFT-ROW')
        pd.wait_for_timeout(150)
        early = draft_info(pd, '2027-01-05')
        check('draft: within 0.5s debounce the draft is not written yet (no premature localStorage writes)', early['raw'] is None, early['raw'])
        pd.wait_for_timeout(600)
        d1 = draft_info(pd, '2027-01-05')
        check('draft autosave after 0.5s → localStorage dot_wod_draft_v1:2027-01-05 holds type/title/body + draftBar visible',
              d1['raw'] is not None and d1['parsed'] and 'DRAFT-ROW' in d1['parsed'].get('body', '') and d1['parsed'].get('title') == '드래프트 제목'
              and d1['barHidden'] is False and d1['tag'] == '임시 저장됨 · 미게시' and d1['discard'] == '초안 버리기' and d1['publish'] == '게시', d1)
        check('draft: NO live leak — typing + draft autosave sends zero update POSTs and server WOD stays untouched',
              len(postsD) == 0 and DAYS['2027-01-05']['body'] == live05['body'] and DAYS['2027-01-05']['title'] == live05['title'], postsD)

        # 2) 서버 WOD 와 같아지면 초안을 지우고 배지 숨김
        type_field(pd, 'titleInput', live05['title'])
        type_field(pd, 'bodyInput', live05['body'])
        pd.wait_for_timeout(700)
        d2 = draft_info(pd, '2027-01-05')
        check('draft: editing back to the live WOD removes the draft and hides draftBar (not 미게시)', d2['raw'] is None and d2['barHidden'] is True, d2['raw'])

        # 3) 초안을 만들고 새로고침 → 초안 복원 + 미게시 배지 + 서버 POST 없음
        type_field(pd, 'titleInput', '드래프트 제목 2')
        type_field(pd, 'bodyInput', live05['body'] + '\nDRAFT-ROW-2')
        pd.wait_for_timeout(700)
        pd.reload(wait_until='domcontentloaded')
        pd.wait_for_timeout(900)
        pd.wait_for_selector('#formFields:not([hidden])', timeout=5000)
        pd.wait_for_function("() => !document.getElementById('draftBar').hidden", timeout=3000)
        d3 = draft_info(pd, '2027-01-05')
        check('draft: reload restores the unpublished draft into the editor + draftBar 임시 저장됨 · 미게시 (server WOD untouched, no POST)',
              'DRAFT-ROW-2' in d3['body'] and d3['title'] == '드래프트 제목 2' and d3['barHidden'] is False and d3['tag'] == '임시 저장됨 · 미게시'
              and len(postsD) == 0 and DAYS['2027-01-05']['body'] == live05['body'], d3)

        # 4) 초안 버리기 → 서버 WOD(기준)로 되돌리고 초안 삭제 · POST 없음
        pd.click('#draftDiscardBtn')
        pd.wait_for_function("() => document.getElementById('draftBar').hidden", timeout=3000)
        pd.wait_for_timeout(150)
        d4 = draft_info(pd, '2027-01-05')
        check('draft: 초안 버리기 reverts inputs to the live server WOD, removes the draft, hides draftBar — no POST',
              d4['body'] == live05['body'] and d4['title'] == live05['title'] and d4['raw'] is None and d4['barHidden'] is True and len(postsD) == 0, d4)

        # 5) pagehide 플러시 — 0.5s 기다리지 않아도 unpublished draft is written synchronously
        type_field(pd, 'bodyInput', live05['body'] + '\nPAGEHIDE-ROW')
        pd.evaluate("() => window.dispatchEvent(new PageTransitionEvent('pagehide'))")
        d5 = draft_info(pd, '2027-01-05')
        check('draft: pagehide flushes the pending draft immediately (synchronous localStorage write, still no POST)',
              d5['raw'] is not None and 'PAGEHIDE-ROW' in d5['parsed'].get('body', '') and len(postsD) == 0, d5['raw'])
        pd.wait_for_timeout(650)  # 흘러간 디바운스 정리

        # 6) 게시 → 서버 POST 1회 · savedBox published confirmation · 초안 삭제
        pd.click('#draftPublishBtn')
        pd.wait_for_timeout(700)
        d6 = draft_info(pd, '2027-01-05')
        check('draft: 게시 publishes via the existing save flow (1 POST with draft content) → draft cleared + draftBar hidden + savedBox visible',
              len(postsD) == 1 and 'PAGEHIDE-ROW' in postsD[0] and 'PAGEHIDE-ROW' in DAYS['2027-01-05']['body']
              and d6['raw'] is None and d6['barHidden'] is True and pd.evaluate("() => !document.getElementById('savedBox').hidden") and d6['body'].endswith('PAGEHIDE-ROW'), d6)

        # 7) localStorage 사용 불가/quota 오류에도 편집이 깨지지 않는다
        pd.evaluate("() => { window.__origSetItem = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new Error('quota'); }; }")
        type_field(pd, 'bodyInput', live05['body'] + '\nQUOTA-ROW')
        pd.wait_for_timeout(700)
        q1 = pd.evaluate("() => ({ body: document.getElementById('bodyInput').value, barHidden: document.getElementById('draftBar').hidden })")
        pd.evaluate("() => { Storage.prototype.setItem = window.__origSetItem; }")
        check('draft: localStorage throwing (quota) is swallowed silently — editing continues, no page errors',
              'QUOTA-ROW' in q1['body'] and len(errsD) == 0, (q1, errsD[:2]))

        # 8) 320px — draftBar + 버튼 무넘침 · 버튼 ≥ 36px
        pd.evaluate("() => { const ta = document.getElementById('bodyInput'); ta.value += ' X'; ta.dispatchEvent(new Event('input', {bubbles:true})); }")
        pd.wait_for_timeout(700)
        pd.set_viewport_size({'width': 320, 'height': 568})
        pd.wait_for_timeout(200)
        o320d = pd.evaluate("""() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, barHidden: document.getElementById('draftBar').hidden,
            barRight: document.getElementById('draftBar').getBoundingClientRect().right,
            btns: ['draftDiscardBtn', 'draftPublishBtn'].map(id => ({ id: id, r: document.getElementById(id).getBoundingClientRect().right, h: document.getElementById(id).getBoundingClientRect().height })) })""")
        check('draft: 320px — draftBar (임시 저장됨 · 미게시 + 초안 버리기 + 게시) fits the viewport, no overflow, buttons ≥ 36px',
              o320d['sw'] <= 320 and o320d['iw'] == 320 and not o320d['barHidden'] and o320d['barRight'] <= 320
              and all(b['r'] <= 320 and b['h'] >= 36 for b in o320d['btns']), o320d)
        ctxD.close()

        # ── 14) v1.9.0 /edit WOD 구조·용어 자동완성 + 오타 1탭 제안 (자동 교체 X) ──
        ctxT = browser.new_context(viewport={'width': 390, 'height': 844})
        ctxT.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxT.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pt = ctxT.new_page()
        pt.on('pageerror', lambda e: errors.append('terms: ' + str(e)))
        pt.route('**/*', route)
        pt.goto(base + '/edit?date=2027-01-06', wait_until='domcontentloaded')
        pt.wait_for_timeout(1800)
        pt.wait_for_function("() => !document.getElementById('formFields').hidden", timeout=5000)

        def type_body(pg, val):
            pg.evaluate("""(v) => { const ta = document.getElementById('bodyInput'); ta.value = v; ta.focus(); ta.setSelectionRange(v.length, v.length); ta.dispatchEvent(new Event('input', {bubbles:true})); }""", val)
            pg.wait_for_timeout(180)

        # 구조 용어 자동완성: Cash → Cash-in / Cash-out (구조 용어 힌트 + CATALOG 밖)
        type_body(pt, 'Cash')
        ac_cash = pt.evaluate("""() => ({ hidden: document.getElementById('acList').hidden,
            items: [...document.querySelectorAll('#acList .ac-item')].map(b => ({ name: (b.querySelector('.ac-name') || {}).textContent || '', hint: (b.querySelector('.ac-hint') || {}).textContent || '' })) })""")
        check('v1.9.0 /edit autocomplete Cash → Cash-in / Cash-out structure terms (hint 구조 용어)',
              (not ac_cash['hidden']) and [i['name'] for i in ac_cash['items'][:2]] == ['Cash-in', 'Cash-out']
              and ac_cash['items'][0]['hint'] == '구조 용어', ac_cash)
        # 탭해서 Cash-in 삽입
        pt.locator('#acList .ac-item').first.click()
        pt.wait_for_timeout(150)
        check('v1.9.0 tapping Cash-in inserts the term into the body and closes the list',
              pt.input_value('#bodyInput') == 'Cash-in' and pt.evaluate("() => document.getElementById('acList').hidden"), pt.input_value('#bodyInput'))
        # 다른 구조 용어 후보들
        term_ok = True
        term_bad = []
        for q, want in [('AMRA', 'AMRAP'), ('Tea', 'Team of'), ('For t', 'For Time'), ('I go', 'I go, you go'), ('Chi', 'Chipper'), ('Unbr', 'Unbroken'), ('E2M', 'E2MOM')]:
            type_body(pt, q)
            names = pt.evaluate("() => [...document.querySelectorAll('#acList .ac-name')].map(e => e.textContent)")
            if want not in names:
                term_ok = False
                term_bad.append((q, want, names[:4]))
        pt.keyboard.press('Escape')
        check('v1.9.0 structure term autocomplete covers AMRAP · Team of · For Time · I go, you go · Chipper · Unbroken · E2MOM', term_ok, term_bad)
        # CATALOG(동작 통계)에는 구조 용어가 없다
        cat_clean = pt.evaluate("() => { const M = window.DOT_MOVEMENTS; return M.CATALOG.some(e => e.name === 'EMOM' || e.name === 'AMRAP' || e.name === 'Cash-in' || e.name === 'Tabata') === false && M.STRUCTURE_TERMS.length >= 25; }")
        check('v1.9.0 structure terms live outside CATALOG (cycle/equipment stats untouched)', cat_clean)

        # 오타 1탭 제안: Burpe → Burpee? — 자동 교체 없음
        type_body(pt, '1. 10 Burpe\n2. 10 Row')
        pt.wait_for_timeout(650)  # 디바운스 지나도 본문은 그대로
        ty = pt.evaluate("""() => ({ hidden: document.getElementById('typoChips').hidden,
            chips: [...document.querySelectorAll('#typoChips .typo-chip')].map(b => ({ text: b.textContent, tag: b.tagName, aria: b.getAttribute('aria-label') })),
            body: document.getElementById('bodyInput').value })""")
        check('v1.9.0 typo chip "Burpe → Burpee?" appears under the textarea and the body is NOT auto-replaced',
              (not ty['hidden']) and ty['chips'] and ty['chips'][0]['text'] == 'Burpe → Burpee?' and ty['chips'][0]['tag'] == 'BUTTON'
              and ty['body'] == '1. 10 Burpe\n2. 10 Row', ty)
        pt.locator('#typoChips .typo-chip').first.click()
        pt.wait_for_timeout(150)
        after_tap = pt.evaluate("""() => ({ body: document.getElementById('bodyInput').value, hidden: document.getElementById('typoChips').hidden,
            chips: document.querySelectorAll('#typoChips .typo-chip').length })""")
        check('v1.9.0 tapping the chip replaces only that word (Burpe → Burpee) and clears the chip (Row untouched)',
              after_tap['body'] == '1. 10 Burpee\n2. 10 Row' and after_tap['hidden'] and after_tap['chips'] == 0, after_tap)

        # 무시하고 게시 가능 — 오타가 남아 있어도 자동 교체 없이 그대로 저장된다
        type_body(pt, '1. 10 Thruser')
        pt.wait_for_timeout(150)
        chip2 = pt.evaluate("() => [...document.querySelectorAll('#typoChips .typo-chip')].map(b => b.textContent)")
        check('v1.9.0 Thruser → Thruster? chip shown (distance 1)', chip2 == ['Thruser → Thruster?'], chip2)
        postsT = []
        pt.on('request', lambda rq: postsT.append(rq.post_data or '') if ('/api/wod-edit' in rq.url and rq.method == 'POST' and '2027-01-06' in (rq.post_data or '')) else None)
        pt.click('#saveBtn')
        pt.wait_for_timeout(800)
        check('v1.9.0 ignoring the typo chip still publishes freely — body saved verbatim (never auto-replaced)',
              len(postsT) == 1 and '"1. 10 Thruser"' in postsT[0] and DAYS['2027-01-06']['body'].strip().endswith('1. 10 Thruser'), (len(postsT), DAYS['2027-01-06']['body'][-40:]))

        # 정상 본문·짧은 단어·※ 줄은 제안 없음
        type_body(pt, 'Team of 3: 10 DB Thruster, Rest 1min\nTime Cap: 20min\n1. Bur\n※ Burpe note')
        no_chip = pt.evaluate("() => ({ hidden: document.getElementById('typoChips').hidden, count: document.querySelectorAll('#typoChips .typo-chip').length, body: document.getElementById('bodyInput').value })")
        check('v1.9.0 no false typo chips for normal WOD prose / short words / ※ note lines', no_chip['hidden'] and no_chip['count'] == 0, no_chip)
        # 320px 무넘침
        type_body(pt, '1. 10 Burpe')
        pt.set_viewport_size({'width': 320, 'height': 568})
        pt.wait_for_timeout(200)
        o320t = pt.evaluate("""() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, hidden: document.getElementById('typoChips').hidden,
            h: document.querySelector('#typoChips .typo-chip').getBoundingClientRect().height, r: document.querySelector('#typoChips .typo-chip').getBoundingClientRect().right }) """)
        check('v1.9.0 typo chip fits 320px with no horizontal overflow and is tappable (≥ 32px)',
              o320t['sw'] <= 320 and o320t['iw'] == 320 and not o320t['hidden'] and o320t['h'] >= 32 and o320t['r'] <= 320, o320t)
        ctxT.close()

        # ── 21) 2027-01-01: WOD 유형 접힘 · 본문 포맷 줄 베이지 · /wod 요약+칩 · M1/M2/M3 · PC 엑셀 인라인 편집 ──
        DAYS['2027-01-01'] = {'classType': '하이브리드', 'title': 'WOD 유형 테스트 제목',
                              'body': 'Team of 3 | 8min ON / 1min OFF × 4R\n10 Sled Push\n10 BB Bench Press\n10 BB Back Squat\n10 Deadlift\n10 Burpee'}
        DAYS['2026-12-29'] = {'classType': '컨디셔닝', 'title': '숨김 제목 A',
                              'body': 'For Time (Time Cap 20 min)\n10 Sled Push\n10 Row Erg\n10 Burpee'}
        DAYS['2026-12-31'] = {'classType': '스트렝스', 'title': '숨김 제목 B',
                              'body': 'E2MOM\n5 BB Bench Press\n5 BB Back Squat'}
        DAYS['2027-01-11'] = {'classType': '컨디셔닝', 'title': '인라인 테스트',
                              'body': 'AMRAP 12min\n10 BB Bench Press\n10 BB Back Squat\n5 Burpee'}
        DAYS['2027-01-12'] = {'classType': '스트렝스', 'title': '',
                              'body': '5x5 BB Back Squat'}

        # 21-a) WOD 유형 details 접힘 · 미리보기 제목 숨김 · 포맷 줄 자동 베이지
        ctxX = browser.new_context(viewport={'width': 1366, 'height': 900})
        ctxX.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxX.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        px = ctxX.new_page()
        xerrs = []
        px.on('pageerror', lambda e: xerrs.append(str(e)))
        px.route('**/*', route)
        px.goto(base + '/edit?date=2027-01-01', wait_until='domcontentloaded')
        px.wait_for_timeout(900)
        px.wait_for_selector('#formFields:not([hidden])', timeout=5000)
        wt = px.evaluate("""() => ({
            detailsTag: document.getElementById('titleCard').tagName,
            open: document.getElementById('titleCard').open,
            summary: document.getElementById('wodTypeSummary').textContent,
            bodyVisible: (() => { const r = document.getElementById('bodyInput').getBoundingClientRect(); return r.height > 0; })(),
            titleVisible: (() => { const i = document.getElementById('titleInput'); const r = i.getBoundingClientRect(); return r.height > 0; })(),
            previewText: document.querySelector('.wod-lines').innerText,
            fmtCount: document.querySelectorAll('.wod-lines .ln-format').length,
            fmtColor: (() => { const e = document.querySelector('.wod-lines .ln-format'); return e ? getComputedStyle(e).color : ''; })(),
            fmtSize: (() => { const e = document.querySelector('.wod-lines .ln-format'); const n = document.querySelector('.wod-lines .ln-p:not(.ln-format) .seg'); return e && n ? [parseFloat(getComputedStyle(e).fontSize), parseFloat(getComputedStyle(n).fontSize)] : null; })()
        })""")
        check('WOD 유형(시트 TITLE) is collapsed by default inside <details> with tiny ▸ WOD 유형 summary',
              wt['detailsTag'] == 'DETAILS' and wt['open'] is False and wt['summary'].strip() == '▸ WOD 유형' and wt['bodyVisible'] and not wt['titleVisible'], wt)
        check('preview hides regular WOD TITLE (WOD 유형) from member-facing preview', 'WOD 유형 테스트 제목' not in wt['previewText'], wt['previewText'][:80])
        check('BODY format line auto-detected & beige smaller (.ln-format)', wt['fmtCount'] >= 1 and wt['fmtColor'] == 'rgb(230, 213, 184)' and wt['fmtSize'] and wt['fmtSize'][0] < wt['fmtSize'][1], wt)
        # 펼치면 TITLE 입력이 보이고 편집 가능
        px.click('#wodTypeSummary'); px.wait_for_timeout(150)
        check('tapping WOD 유형 summary expands and shows title input', px.evaluate("() => document.getElementById('titleCard').open") is True and px.is_visible('#titleInput'))
        px.click('#wodTypeSummary'); px.wait_for_timeout(100)

        # 21-b) /wod 월간 접힘 요약 + 동작 필터 칩 (에르그·버피 제외) + 포맷 줄 — 2027-01-02 통합 개편(주간 제거·[일간|월간])
        px.goto(base + '/wod?range=week', wait_until='domcontentloaded')
        px.wait_for_timeout(900)
        ws0 = px.evaluate("""() => ({toggleHidden: document.getElementById('wodSummaryToggle').hidden, toggleText: document.getElementById('wodSummaryToggle').textContent,
            summaryHidden: document.getElementById('wodSummary').hidden, weekDays: document.querySelectorAll('#monthPane .mo-cell').length,
            segs: [...document.querySelectorAll('#viewSeg .view-btn')].map(b => b.textContent), monthOn: document.getElementById('viewSeg').querySelector('.view-btn.is-on') ? document.getElementById('viewSeg').querySelector('.view-btn.is-on').textContent : ''})""")
        check('/wod ?range=week lands on 월간 (no 주간 tab, [일간|월간] only): 요약 보기 visible, summary collapsed by default',
              ws0['toggleHidden'] is False and ws0['toggleText'] == '요약 보기' and ws0['summaryHidden'] is True and ws0['weekDays'] >= 28 and ws0['segs'] == ['일간', '월간'] and ws0['monthOn'] == '월간', ws0)
        px.click('#wodSummaryToggle'); px.wait_for_timeout(200)
        chips = px.evaluate("""() => ({hidden: document.getElementById('wodSummary').hidden, expanded: document.getElementById('wodSummaryToggle').getAttribute('aria-expanded'),
            moves: [...document.querySelectorAll('#wodMoveChips .wod-chip')].map(b => ({name: b.getAttribute('data-movement') || b.childNodes[0].textContent, text: b.textContent, pressed: b.getAttribute('aria-pressed')})),
            types: [...document.querySelectorAll('#wodTypeChips .wod-chip')].map(b => b.textContent)})""")
        names = [m['text'] for m in chips['moves']]
        check('/wod month summary expands with movement day-count chips', chips['hidden'] is False and chips['expanded'] == 'true' and len(chips['moves']) >= 3, chips)
        check('/wod chips exclude BOTH 에르그 and 버피 (no Row/Ski/Run/Bike/Erg, no Burpee)', not any(('Burpee' in n or n in ('Row', 'Ski', 'Run', 'Bike', 'Erg')) for n in names), names)
        check('/wod chips list movements appearing in the period (Sled Push / BB Bench Press / BB Back Squat)',
              any('Sled Push' in n for n in names) and any('Bench Press' in n for n in names) and any('Back Squat' in n for n in names), names)
        check('/wod chips show day counts (N일)', all('일' in n for n in names), names)
        # 칩 탭 → 해당 동작이 있는 날 강조
        chip_idx = next(i for i, n in enumerate(names) if 'Sled Push' in n)
        px.locator('#wodMoveChips .wod-chip').nth(chip_idx).click(); px.wait_for_timeout(200)
        hl = px.evaluate("""() => ({on: document.querySelectorAll('#wodMoveChips .wod-chip.is-on').length, hits: [...document.querySelectorAll('#monthPane .mo-card.is-hit')].map(e => e.getAttribute('data-date')), pressed: document.querySelector('#wodMoveChips .wod-chip.is-on') ? document.querySelector('#wodMoveChips .wod-chip.is-on').getAttribute('aria-pressed') : ''})""")
        check('/wod tapping movement chip highlights days containing that movement (month cards)', hl['on'] == 1 and hl['pressed'] == 'true' and hl['hits'] == ['2026-12-29', '2027-01-01'], hl)
        # 일간으로 전환하면 요약은 숨고, 다시 월간이면 요약 기본 접힘
        px.click('#viewSeg .view-btn[data-range="day"]'); px.wait_for_timeout(300)
        px.click('#viewSeg .view-btn[data-range="month"]'); px.wait_for_timeout(500)
        ms0 = px.evaluate("() => ({toggleHidden: document.getElementById('wodSummaryToggle').hidden, summaryHidden: document.getElementById('wodSummary').hidden, calDays: document.querySelectorAll('#monthPane .mo-cell').length})""")
        check('/wod monthly: summary collapsed by default again after switching view', ms0['toggleHidden'] is False and ms0['summaryHidden'] is True and ms0['calDays'] >= 28, ms0)
        px.click('#wodSummaryToggle'); px.wait_for_timeout(200)
        mchips = px.evaluate("() => [...document.querySelectorAll('#wodMoveChips .wod-chip')].map(b => b.textContent)")
        check('/wod monthly summary chips exclude erg/burpee too', len(mchips) >= 3 and not any(('Burpee' in n or n.startswith('Row') or n.startswith('Run') or n.startswith('Ski') or n.startswith('Bike')) for n in mchips), mchips)
        # 일간 뷰: 포맷 줄 베이지·작게 + TITLE 숨김
        px.goto(base + '/wod?date=2027-01-01', wait_until='domcontentloaded')
        px.wait_for_timeout(800)
        dayv = px.evaluate("""() => ({text: document.getElementById('wodBody').innerText, fmt: document.querySelectorAll('#wodBody .ln-format').length,
            color: (() => { const e = document.querySelector('#wodBody .ln-format'); return e ? getComputedStyle(e).color : ''; })(),
            fmtSize: (() => { const e = document.querySelector('#wodBody .ln-format'); return e ? [parseFloat(getComputedStyle(e).fontSize), parseFloat(getComputedStyle(e.parentElement).fontSize)] : null; })()})""")
        check('/wod day view: hides sheet TITLE (WOD 유형) from member-facing WOD', 'WOD 유형 테스트 제목' not in dayv['text'], dayv['text'][:80])
        check('/wod day view: format line rendered smaller in beige (--accent #D8C9AE)', dayv['fmt'] >= 1 and dayv['color'] == 'rgb(216, 201, 174)' and dayv['fmtSize'] and dayv['fmtSize'][0] < dayv['fmtSize'][1], dayv)

        # 21-c) M1: 다른 기기에서 서버가 바뀌면 초안 덮어쓰기 전 경고 (취소 시 서버 최신 유지)
        px.goto(base + '/edit?date=2027-01-12', wait_until='domcontentloaded')
        px.wait_for_timeout(800)
        px.wait_for_selector('#formFields:not([hidden])')
        px.evaluate("""() => { const e=document.getElementById('bodyInput'); e.value='5x5 BB Back Squat\\nDRAFT-LOCAL'; e.dispatchEvent(new Event('input',{bubbles:true})); }""")
        px.wait_for_timeout(700)
        # 다른 기기에서 서버 본문을 바꿈
        DAYS['2027-01-12'] = dict(DAYS['2027-01-12'], body='5x5 BB Back Squat\nOTHER-DEVICE-CHANGE')
        seen_dialog = []
        def on_dlg1(d):
            seen_dialog.append(d.message)
            d.dismiss()
        px.once('dialog', on_dlg1)
        px.reload(wait_until='domcontentloaded')
        px.wait_for_timeout(900)
        px.wait_for_selector('#formFields:not([hidden])')
        m1 = px.evaluate("() => ({body: document.getElementById('bodyInput').value, draft: (() => { try { return localStorage.getItem('dot_wod_draft_v1:2027-01-12'); } catch(e){ return null; } })(), updated: document.getElementById('updated').textContent})")
        check('M1/L3: server changed since draft started → warns before overwriting; dismiss (취소) keeps the latest server value AND keeps the local draft (not deleted)',
              len(seen_dialog) == 1 and '다른 기기' in seen_dialog[0] and 'OTHER-DEVICE-CHANGE' in m1['body'] and 'DRAFT-LOCAL' not in m1['body']
              and m1['draft'] is not None and 'DRAFT-LOCAL' in m1['draft'], (seen_dialog, m1))
        # 다시 초안 → 경고에서 승인하면 초안 복원
        # L3: 충돌 '취소'로 보관한 초안이 있으므로 새 입력으로 덮어쓰기 전에 한 번 더 확인한다
        ow = []
        def on_ow(d):
            ow.append(d.message); d.accept()
        px.once('dialog', on_ow)
        px.evaluate("""() => { const e=document.getElementById('bodyInput'); e.value='5x5 BB Back Squat\\nDRAFT-LOCAL-2'; e.dispatchEvent(new Event('input',{bubbles:true})); }""")
        px.wait_for_timeout(700)
        ow_draft = px.evaluate("() => { try { return localStorage.getItem('dot_wod_draft_v1:2027-01-12'); } catch(e){ return null; } }")
        check('L3: after conflict cancel, typing asks before overwriting the kept draft; accepting replaces it',
              len(ow) == 1 and '보관' in ow[0] and 'DRAFT-LOCAL-2' in (ow_draft or ''), (ow, (ow_draft or '')[:80]))
        DAYS['2027-01-12'] = dict(DAYS['2027-01-12'], body='5x5 BB Back Squat\nOTHER-DEVICE-CHANGE-2')
        px.once('dialog', lambda d: d.accept())
        px.reload(wait_until='domcontentloaded')
        px.wait_for_timeout(900)
        px.wait_for_selector('#formFields:not([hidden])')
        m1b = px.evaluate("() => ({body: document.getElementById('bodyInput').value, barHidden: document.getElementById('draftBar').hidden})")
        check('M1: accepting the warning restores the local draft over the newer server value', 'DRAFT-LOCAL-2' in m1b['body'] and m1b['barHidden'] is False, m1b)

        # L3: 보관한 초안 덮어쓰기 확인에서도 취소하면 보관한 초안을 그대로 둔다
        px.goto(base + '/edit?date=2027-01-12', wait_until='domcontentloaded')
        px.wait_for_timeout(700)
        px.wait_for_selector('#formFields:not([hidden])')
        px.evaluate("() => { try { localStorage.removeItem('dot_wod_draft_v1:2027-01-12'); } catch(e){} }")
        px.reload(wait_until='domcontentloaded')
        px.wait_for_timeout(800)
        px.wait_for_selector('#formFields:not([hidden])')
        px.evaluate("""() => { const e=document.getElementById('bodyInput'); e.value='5x5 BB Back Squat\\nKEPT-DRAFT'; e.dispatchEvent(new Event('input',{bubbles:true})); }""")
        px.wait_for_timeout(700)
        DAYS['2027-01-12'] = dict(DAYS['2027-01-12'], body='5x5 BB Back Squat\nOTHER-DEVICE-CHANGE-3')
        px.once('dialog', lambda d: d.dismiss())
        px.reload(wait_until='domcontentloaded')
        px.wait_for_timeout(900)
        px.wait_for_selector('#formFields:not([hidden])')
        l3_ow = []
        px.once('dialog', lambda d: (l3_ow.append(d.message), d.dismiss()))
        px.evaluate("""() => { const e=document.getElementById('bodyInput'); e.value='5x5 BB Back Squat\\nNEW-TYPING'; e.dispatchEvent(new Event('input',{bubbles:true})); }""")
        px.wait_for_timeout(800)
        l3_after = px.evaluate("() => { try { return localStorage.getItem('dot_wod_draft_v1:2027-01-12'); } catch(e){ return null; } }")
        check('L3: dismissing the overwrite confirm keeps the protected draft intact (new typing not stored)',
              len(l3_ow) == 1 and '보관' in l3_ow[0] and 'KEPT-DRAFT' in (l3_after or '') and 'NEW-TYPING' not in (l3_after or ''), (l3_ow, (l3_after or '')[:100]))
        px.evaluate("() => { try { localStorage.removeItem('dot_wod_draft_v1:2027-01-12'); } catch(e){} }")
        DAYS['2027-01-12'] = dict(DAYS['2027-01-12'], body='5x5 BB Back Squat\nOTHER-DEVICE-CHANGE-3')
        px.reload(wait_until='domcontentloaded')
        px.wait_for_timeout(800)
        px.wait_for_selector('#formFields:not([hidden])')

        # 21-d) M2: localStorage 실패 시 눈에 보이는 경고 + 날짜 이동 전 확인
        px.evaluate("() => { window.__origSetItemX = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new Error('quota'); }; }")
        px.evaluate("""() => { const e=document.getElementById('bodyInput'); e.value='5x5 BB Back Squat\\nQUOTA-UNSAVED'; e.dispatchEvent(new Event('input',{bubbles:true})); }""")
        px.wait_for_timeout(700)
        m2 = px.evaluate("() => ({warnHidden: document.getElementById('draftStorageWarn').hidden, warnText: document.getElementById('draftStorageWarn').textContent, tag: document.querySelector('.draft-tag').textContent, barHidden: document.getElementById('draftBar').hidden})")
        check('M2: localStorage setItem failure shows visible warning badge (not silent)', m2['warnHidden'] is False and '임시 저장' in m2['warnText'] and '실패' in m2['tag'] and m2['barHidden'] is False, m2)
        m2_dlg = []
        def on_dlg2(d):
            m2_dlg.append(d.message); d.dismiss()
        px.once('dialog', on_dlg2)
        px.click('#nextBtn'); px.wait_for_timeout(250)
        m2_after = px.evaluate("() => ({date: document.getElementById('dateInput').value, body: document.getElementById('bodyInput').value})")
        check('M2: switching dates with unsaved (failed storage) edit asks confirm; dismiss stays on date with edits kept',
              len(m2_dlg) == 1 and '임시 저장' in m2_dlg[0] and m2_after['date'] == '2027-01-12' and 'QUOTA-UNSAVED' in m2_after['body'], (m2_dlg, m2_after))
        px.evaluate("() => { Storage.prototype.setItem = window.__origSetItemX; }")
        # 게시로 정리 → 다음 날 이동 가능
        px.click('#saveBtn'); px.wait_for_timeout(700)

        # 21-e) M3: 게시 중에 추가 입력한 내용은 응답이 와도 덮어쓰지 않고 임시 저장으로 유지
        srv.save_delay = 0.8
        px.click('#todayBtn') if False else None
        px.goto(base + '/edit?date=2027-01-11', wait_until='domcontentloaded')
        px.wait_for_timeout(800)
        px.wait_for_selector('#formFields:not([hidden])')
        px.evaluate("""() => { const e=document.getElementById('bodyInput'); e.value='AMRAP 12min\\n10 BB Bench Press\\nSUBMITTED-V1'; e.dispatchEvent(new Event('input',{bubbles:true})); }""")
        px.click('#saveBtn')
        px.wait_for_timeout(150)
        # 응답 대기 중 추가 입력
        px.evaluate("""() => { const e=document.getElementById('bodyInput'); e.value=e.value+'\\nINFLIGHT-NEWER-EDIT'; e.dispatchEvent(new Event('input',{bubbles:true})); }""")
        px.wait_for_timeout(1700)
        m3 = px.evaluate("""() => ({body: document.getElementById('bodyInput').value, msg: document.getElementById('saveMsg').textContent, draft: (() => { try { return localStorage.getItem('dot_wod_draft_v1:2027-01-11'); } catch(e){ return null; } })(), saved: document.getElementById('savedBox').hidden})""")
        srv.save_delay = 0
        check('M3: edits typed while publish is in flight are preserved (not overwritten by response)',
              'INFLIGHT-NEWER-EDIT' in m3['body'] and 'SUBMITTED-V1' in m3['body'] and m3['saved'] is False, m3)
        check('M3: newer in-flight edits are kept as a localStorage draft after publish succeeds', m3['draft'] is not None and 'INFLIGHT-NEWER-EDIT' in m3['draft'], (m3['draft'] or '')[:80])

        # 21-f) PC 엑셀 대체형 월간 보기: 전체 본문 + 셀 클릭 인라인 편집 (게시/취소·Esc·초안)
        DAYS['2027-01-11'] = {'classType': '컨디셔닝', 'title': '인라인 테스트',
                              'body': 'AMRAP 12min\n10 BB Bench Press\n10 BB Back Squat\n5 Burpee'}
        px.evaluate("() => { try { localStorage.removeItem('dot_wod_draft_v1:2027-01-11'); } catch(e){} }")
        px.goto(base + '/edit?date=2027-01-11', wait_until='domcontentloaded')
        px.wait_for_timeout(700)
        px.click('#tabCycleBtn')
        px.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=8000)
        px.wait_for_timeout(200)
        cell = px.evaluate("""(d) => { const c = document.querySelector('#cyGrid .cy-cell[data-date="' + d + '"]'); const sn = c.querySelectorAll('.cy-snip'); const b = c.querySelector('.cy-body'); return {snips: sn.length, text: c.innerText, clamp: getComputedStyle(b).webkitLineClamp, disp: getComputedStyle(b).display, overflow: b.scrollHeight <= b.clientHeight + 1, more: !!c.querySelector('.cy-more'), moreDisp: c.querySelector('.cy-more') ? getComputedStyle(c.querySelector('.cy-more')).display : ''}; }""", '2027-01-11')
        check('PC Excel monthly: full WOD body shown in cell (4 lines, no clamp, fully visible) + ⋯ details button',
              cell['snips'] == 4 and cell['clamp'] in ('none', '') and cell['disp'] == 'block' and cell['overflow'] and cell['more'] and cell['moreDisp'] != 'none' and '5 Burpee' in cell['text'], cell)
        px.click('#cyGrid .cy-cell[data-date="2027-01-11"] .cy-main'); px.wait_for_timeout(200)
        inl = px.evaluate("""() => { const b = document.querySelector('.cy-inline'); return {exists: !!b, ta: b ? b.querySelector('.cy-inline-ta').value : '', activeId: document.activeElement ? document.activeElement.className : '', editing: document.querySelector('#cyGrid .cy-cell[data-date="2027-01-11"]').classList.contains('is-editing')}; }""")
        check('PC Excel monthly: clicking a cell opens inline editor prefilled with full body & focused textarea',
              inl['exists'] and '10 BB Bench Press' in inl['ta'] and 'cy-inline-ta' in inl['activeId'] and inl['editing'], inl)
        # 편집 후 Esc → 초안 저장(게시 안 함), 다시 열면 초안 복원
        n_saved_before = len(srv.saved)
        px.evaluate("""() => { const ta = document.querySelector('.cy-inline-ta'); ta.value = 'AMRAP 12min\\n10 BB Bench Press\\nINLINE-DRAFT'; ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        px.wait_for_timeout(100)
        px.keyboard.press('Escape'); px.wait_for_timeout(250)
        after_esc = px.evaluate("""() => ({inline: !!document.querySelector('.cy-inline'), draft: (() => { try { return localStorage.getItem('dot_wod_draft_v1:2027-01-11'); } catch(e){ return null; } })()})""")
        check('PC Excel inline: Esc closes inline editor and keeps edit in localStorage draft (no publish)',
              not after_esc['inline'] and after_esc['draft'] is not None and 'INLINE-DRAFT' in after_esc['draft'] and len(srv.saved) == n_saved_before, after_esc)
        px.click('#cyGrid .cy-cell[data-date="2027-01-11"] .cy-main'); px.wait_for_timeout(200)
        restored = px.evaluate("() => document.querySelector('.cy-inline-ta').value")
        check('PC Excel inline: reopening the cell restores the local draft', 'INLINE-DRAFT' in restored, restored[:60])
        # Ctrl+Enter 게시 → POST 1회 · 셀 갱신 · 초안 삭제
        px.keyboard.press('Control+Enter')
        px.wait_for_timeout(900)
        after_pub = px.evaluate("""() => ({inline: !!document.querySelector('.cy-inline'), cellText: document.querySelector('#cyGrid .cy-cell[data-date="2027-01-11"]').innerText, draft: (() => { try { return localStorage.getItem('dot_wod_draft_v1:2027-01-11'); } catch(e){ return null; } })()})""")
        check('PC Excel inline: Ctrl+Enter publishes via existing flow (POSTsave) and updates the cell',
              len(srv.saved) == n_saved_before + 1 and 'INLINE-DRAFT' in DAYS['2027-01-11']['body'] and 'INLINE-DRAFT' in after_pub['cellText'] and not after_pub['inline'] and after_pub['draft'] is None, (len(srv.saved), n_saved_before, after_pub))
        # ⋯ 버튼은 기존 팝업을 연다
        px.click('#cyGrid .cy-cell[data-date="2027-01-11"] .cy-more'); px.wait_for_timeout(250)
        check('PC Excel monthly: ⋯ button still opens the date detail popup', px.evaluate("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'"))
        px.keyboard.press('Escape'); px.wait_for_timeout(200)
        # 스크린샷: PC 엑셀 대체형 월간 보기 — 1280 폭 + 한 셀 인라인 편집 열린 상태
        px.set_viewport_size({'width': 1280, 'height': 900})
        px.wait_for_timeout(250)
        px.click('#cyGrid .cy-cell[data-date="2027-01-12"] .cy-main'); px.wait_for_timeout(250)
        px.evaluate("() => { const ta = document.querySelector('.cy-inline-ta'); if (ta) { ta.value = '5x5 BB Back Squat\\nINLINE EDITING'; ta.dispatchEvent(new Event('input', { bubbles: true })); } }")
        px.wait_for_timeout(200)
        px.screenshot(path=os.path.join(os.path.abspath(os.path.join(ROOT, '..', '..', 'downloads')), 'verify_jan01_edit_excel_1280.png'), full_page=True)
        px.keyboard.press('Escape'); px.wait_for_timeout(200)
        # 별도: /edit 폼 — ▸ WOD 유형 (TV 안 나옴) 접힘 상태
        px.goto(base + '/edit?date=2027-01-11', wait_until='domcontentloaded')
        px.wait_for_timeout(800)
        px.wait_for_selector('#formFields:not([hidden])')
        px.screenshot(path=os.path.join(os.path.abspath(os.path.join(ROOT, '..', '..', 'downloads')), 'verify_jan01_edit_wodtype_1280.png'), full_page=True)
        px.set_viewport_size({'width': 1366, 'height': 900})
        ctxX.close()
        # 390 스크린샷: /wod 요약 펼침 + 칩 + 포맷 줄
        ctxW = browser.new_context(viewport={'width': 390, 'height': 844})
        pw2 = ctxW.new_page()
        pw2.route('**/*', route)
        pw2.goto(base + '/wod?range=week', wait_until='domcontentloaded')
        pw2.wait_for_timeout(900)
        pw2.click('#wodSummaryToggle'); pw2.wait_for_timeout(250)
        pw2.screenshot(path=os.path.join(os.path.abspath(os.path.join(ROOT, '..', '..', 'downloads')), 'verify_jan01_wod_summary_390.png'), full_page=True)
        ctxW.close()

        # ── 22) PR #91: B1 스페셜 TITLE 도 회원 화면에서 숨김 · B2 WOD 유형 초소형 토글 · M5/M6 PC 인라인 fresh 재조회·게시 중 readOnly ──
        DAYS['2027-01-08'] = {'classType': '컨디셔닝', 'title': '정규 TITLE 숨김 테스트', 'body': '본문 1\n10 Burpee'}
        DAYS['2027-01-09'] = {'classType': '스트렝스', 'title': '기존 제목', 'body': '5x5 BB Back Squat'}
        long_body = 'AMRAP 20min\n' + '\n'.join('10 BB Bench Press %d' % i for i in range(1, 230)) + '\nTAIL-END-MARKER'
        DAYS['2027-01-13'] = {'classType': '컨디셔닝', 'title': '긴 와드', 'body': long_body}
        ctxP = browser.new_context(viewport={'width': 1280, 'height': 900})
        ctxP.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pv = ctxP.new_page()
        perrs = []
        pv.on('pageerror', lambda e: perrs.append(str(e)))
        pv.route('**/*', route)
        # B1: /edit 스페셜 탭 — 미리보기에서 제목 숨김 · 안내 문구 갱신 · 토글 기본 접힘
        pv.goto(base + '/edit?date=2027-01-08#special=2027-01-08', wait_until='domcontentloaded')
        pv.wait_for_timeout(900)
        pv.wait_for_selector('#formFields:not([hidden])', timeout=5000)
        spv = pv.evaluate("""() => ({ open: document.getElementById('titleCard').open, summary: document.getElementById('wodTypeSummary').textContent.trim(),
            hint: document.getElementById('titleHint').textContent, preview: document.querySelector('.wod-lines').innerText.replace(/\u00a0/g, ' '),
            tabSpecial: document.getElementById('tabSpecialBtn').getAttribute('aria-selected') })""")
        check('B1: /edit special tab preview hides the special TITLE (only the body is previewed)',
              spv['tabSpecial'] == 'true' and '스페셜 제목 숨김 테스트' not in spv['preview'] and '10 Wall Ball' in spv['preview'], spv['preview'][:120])
        check('B1: /edit special helper text no longer promises the title is shown on TV·회원 화면',
              '표시돼요' not in spv['hint'] and 'TV·회원 화면에는 나오지 않아요' in spv['hint'], spv['hint'])
        check('B2: WOD 유형 toggle is collapsed by default on the special tab too (tiny link ▸ 제목)', spv['open'] is False and spv['summary'] == '▸ 제목', [spv['open'], spv['summary']])
        tiny = pv.evaluate("""() => { const s = document.getElementById('wodTypeSummary'); const cs = getComputedStyle(s); const card = document.getElementById('titleCard');
            return { fs: parseFloat(cs.fontSize), opacity: parseFloat(cs.opacity), isCardClass: card.classList.contains('card'), h: s.getBoundingClientRect().height }; }""")
        check('B2: the WOD 유형 toggle is an ultra-compact unobtrusive link (≤12px, muted/translucent, not a card)',
              tiny['fs'] <= 12 and tiny['opacity'] < 0.8 and tiny['isCardClass'] is False and tiny['h'] <= 26, tiny)
        pv.click('#wodTypeSummary'); pv.wait_for_timeout(120)
        check('B2: tapping the tiny toggle expands the intact WOD 유형 input', pv.evaluate("() => document.getElementById('titleCard').open") is True and pv.is_visible('#titleInput'))
        pv.click('#wodTypeSummary'); pv.wait_for_timeout(100)
        # B2: 유형(title)만 바뀐 초안을 복원하면 숨은 토글이 자동으로 펼쳐진다
        pv.goto(base + '/edit?date=2027-01-09', wait_until='domcontentloaded')
        pv.wait_for_timeout(900)
        pv.wait_for_selector('#formFields:not([hidden])', timeout=5000)
        b2d = pv.evaluate("() => ({ open: document.getElementById('titleCard').open, summary: document.getElementById('wodTypeSummary').textContent.trim() })")
        check('B2: regular tab toggle collapsed by default (▸ WOD 유형)', b2d['open'] is False and b2d['summary'] == '▸ WOD 유형', b2d)
        pv.click('#wodTypeSummary'); pv.wait_for_timeout(100)
        pv.fill('#titleInput', '바뀐 유형 제목')
        pv.wait_for_function("() => { try { return !!localStorage.getItem('dot_wod_draft_v1:2027-01-09'); } catch (e) { return false; } }", timeout=4000)
        pv.wait_for_timeout(120)
        pv.reload(wait_until='domcontentloaded')
        pv.wait_for_timeout(900)
        pv.wait_for_selector('#formFields:not([hidden])', timeout=5000)
        d2 = pv.evaluate("() => ({ open: document.getElementById('titleCard').open, val: document.getElementById('titleInput').value })")
        check('B2: a draft that changed the title auto-expands the hidden WOD 유형 toggle on restore', d2['open'] is True and d2['val'] == '바뀐 유형 제목', d2)
        pv.evaluate("() => { try { localStorage.removeItem('dot_wod_draft_v1:2027-01-09'); } catch(e){} }")
        # B1: /wod 스페셜·정규 모두 TITLE 미노출 (본문은 그대로)
        pv.goto(base + '/wod?date=2027-01-08&view=special', wait_until='domcontentloaded')
        pv.wait_for_timeout(900)
        wd = pv.evaluate("() => document.getElementById('wodBody').innerText.replace(/\u00a0/g, ' ')")
        check('B1: /wod special day hides the special TITLE and still shows the body',
              '스페셜 제목 숨김 테스트' not in wd and '10 Wall Ball' in wd and '5 Burpee' in wd, wd[:120])
        pv.goto(base + '/wod?date=2027-01-08', wait_until='domcontentloaded')
        pv.wait_for_timeout(800)
        wr = pv.evaluate("() => document.getElementById('wodBody').innerText.replace(/\u00a0/g, ' ')")
        check('B1: /wod regular day hides the sheet TITLE', '정규 TITLE 숨김 테스트' not in wr and '본문 1' in wr, wr[:80])
        # M5/M6: PC 인라인 — 월간 캐시(4000자 잘림) 대신 그 날짜를 fresh 재조회(전체 5000자) · 게시 중 readOnly
        pv.goto(base + '/edit?date=2027-01-13', wait_until='domcontentloaded')
        pv.wait_for_timeout(800)
        pv.click('#tabCycleBtn')
        pv.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=8000)
        pv.wait_for_timeout(200)
        cell13 = pv.evaluate("() => { const c = document.querySelector('#cyGrid .cy-cell[data-date=\"2027-01-13\"]'); return c ? c.innerText.replace(/\u00a0/g, ' ') : ''; }")
        check('M6 setup: the monthly range body is truncated at 4000 chars (TAIL-END-MARKER missing from the cached cell)', 'TAIL-END-MARKER' not in cell13 and len(long_body) > 4500, len(long_body))
        pv.click('#cyGrid .cy-cell[data-date=\"2027-01-13\"] .cy-main')
        pv.wait_for_selector('.cy-inline-ta', timeout=5000)
        pv.wait_for_timeout(120)
        inl13 = pv.evaluate("() => { const v = document.querySelector('.cy-inline-ta').value; return { hasTail: v.indexOf('TAIL-END-MARKER') >= 0, len: v.length }; }")
        check('M5/M6: starting the inline edit fresh-fetches that date — full body with TAIL-END-MARKER (not the 4000-char cache)',
              inl13['hasTail'] and inl13['len'] > 4500, inl13)
        srv.save_delay = 0.7
        n_saved = len(srv.saved)
        pv.evaluate("""() => { const ta = document.querySelector('.cy-inline-ta'); ta.value = ta.value + '\\nINLINE-LONG-EDIT'; ta.dispatchEvent(new Event('input', {bubbles:true})); }""")
        pv.click('.cy-inline-btn.pub')
        pv.wait_for_timeout(120)
        ro = pv.evaluate("""() => ({ taRo: document.querySelector('.cy-inline-ta') ? document.querySelector('.cy-inline-ta').readOnly : null,
            titleRo: document.querySelector('.cy-inline-title') ? document.querySelector('.cy-inline-title').readOnly : null })""")
        check('M5: while publishing, the inline title/body inputs are readOnly (typed edits cannot disappear on close)', ro['taRo'] is True and ro['titleRo'] is True, ro)
        pv.keyboard.type('SHOULD-NOT-ENTER')
        pv.wait_for_function("() => !document.querySelector('.cy-inline')", timeout=9000)
        srv.save_delay = 0
        pv.wait_for_timeout(300)
        saved13 = DAYS['2027-01-13']['body']
        check('M5/M6: publishing from the fresh-fetched inline editor saves the complete body (no truncation, no lost keystrokes)',
              len(srv.saved) == n_saved + 1 and 'TAIL-END-MARKER' in saved13 and 'INLINE-LONG-EDIT' in saved13 and 'SHOULD-NOT-ENTER' not in saved13 and len(saved13) > 4500,
              [len(srv.saved) - n_saved, len(saved13), 'TAIL-END-MARKER' in saved13, 'SHOULD-NOT-ENTER' in saved13])
        cell13_after = pv.evaluate("() => document.querySelector('#cyGrid .cy-cell[data-date=\"2027-01-13\"]').innerText.replace(/\u00a0/g, ' ')")
        # 셀은 PC 넓은 화면에서도 앞 40줄만 보여 준다 — 다시 열면 서버의 전체 본문이 보여야 한다
        pv.click('#cyGrid .cy-cell[data-date=\"2027-01-13\"] .cy-main')
        pv.wait_for_selector('.cy-inline-ta', timeout=5000)
        pv.wait_for_timeout(120)
        re13 = pv.evaluate("() => document.querySelector('.cy-inline-ta').value")
        check('M5: the cell re-renders from the saved body and reopening fresh-fetches the full body with both markers',
              'AMRAP 20min' in cell13_after and 'INLINE-LONG-EDIT' in re13 and 'TAIL-END-MARKER' in re13, [len(cell13_after), len(re13)])
        pv.keyboard.press('Escape'); pv.wait_for_timeout(200)
        # L3: PC 인라인 편집의 초안 충돌 확인창에서 '취소'를 누르면 초안을 지우지 않고 최신 서버 원문을 연다
        DAYS['2027-01-14'] = {'classType': '스트렝스', 'title': '', 'body': '5x5 Deadlift'}
        SEL14 = "[...document.querySelectorAll('#cyGrid .cy-cell')].find(c => c.getAttribute('data-date') === '2027-01-14')"
        pv.evaluate("() => { (" + SEL14 + ").querySelector('.cy-main').click(); }")
        pv.wait_for_selector('.cy-inline-ta', timeout=5000)
        pv.wait_for_timeout(100)
        pv.evaluate("() => { const ta = document.querySelector('.cy-inline-ta'); ta.value = ta.value + String.fromCharCode(10) + 'INLINE-DRAFT-L3'; ta.dispatchEvent(new Event('input', {bubbles:true})); }")
        pv.wait_for_timeout(150)
        pv.keyboard.press('Escape'); pv.wait_for_timeout(250)
        DAYS['2027-01-14']['body'] = 'OTHER-DEVICE-CHANGE\n5x5 Deadlift'
        dlg3 = []
        pv.once('dialog', lambda d: (dlg3.append(d.message), d.dismiss()))
        pv.evaluate("() => { (" + SEL14 + ").querySelector('.cy-main').click(); }")
        pv.wait_for_selector('.cy-inline-ta', timeout=5000)
        pv.wait_for_timeout(150)
        l3 = pv.evaluate("() => ({ val: document.querySelector('.cy-inline-ta') ? document.querySelector('.cy-inline-ta').value : '', draft: (() => { try { return localStorage.getItem('dot_wod_draft_v1:2027-01-14'); } catch (e) { return null; } })() })")
        check('L3: inline conflict dialog cancel keeps the local draft (not deleted) and opens the latest server text',
              len(dlg3) == 1 and '다른 기기' in dlg3[0] and 'OTHER-DEVICE-CHANGE' in l3['val'] and 'INLINE-DRAFT-L3' not in l3['val']
              and l3['draft'] is not None and 'INLINE-DRAFT-L3' in l3['draft'], (dlg3, l3['val'][:60], (l3['draft'] or '')[:60]))
        pv.keyboard.press('Escape'); pv.wait_for_timeout(200)
        # L3 후속: 다시 열어 충돌 확인을 취소한 뒤 입력하면 보관한 초안을 덮어쓸지 한 번 더 묻는다
        pv.once('dialog', lambda d: d.dismiss())
        pv.evaluate("() => { (" + SEL14 + ").querySelector('.cy-main').click(); }")
        pv.wait_for_selector('.cy-inline-ta', timeout=5000)
        pv.wait_for_timeout(150)
        l3b_dlg = []
        pv.once('dialog', lambda d: (l3b_dlg.append(d.message), d.dismiss()))
        pv.evaluate("() => { const ta = document.querySelector('.cy-inline-ta'); ta.value = ta.value + String.fromCharCode(10) + 'NEW-INLINE-TYPING'; ta.dispatchEvent(new Event('input', {bubbles:true})); }")
        pv.wait_for_timeout(800)
        l3b = pv.evaluate("() => ({ val: document.querySelector('.cy-inline-ta') ? document.querySelector('.cy-inline-ta').value : '', draft: (() => { try { return localStorage.getItem('dot_wod_draft_v1:2027-01-14'); } catch (e) { return null; } })(), msg: document.querySelector('.cy-inline-msg') ? document.querySelector('.cy-inline-msg').textContent : '' })")
        check('L3 inline: typing after a conflict-cancel asks before overwriting the kept draft; dismissing keeps INLINE-DRAFT-L3',
              len(l3b_dlg) == 1 and '보관' in l3b_dlg[0] and l3b['draft'] is not None and 'INLINE-DRAFT-L3' in l3b['draft']
              and 'NEW-INLINE-TYPING' not in l3b['draft'] and '보관' in l3b['msg'], (l3b_dlg, (l3b['draft'] or '')[:80], l3b['msg']))
        pv.keyboard.press('Escape'); pv.wait_for_timeout(200)
        pv.evaluate("() => { try { localStorage.removeItem('dot_wod_draft_v1:2027-01-14'); } catch(e){} }")

        # ── 23) PR #95 L4: 월간 인라인 최신 조회 실패 → 4000자 캐시로 게시 금지 (오류 안내 + 다시 불러오기) ──
        srv.fail_wod_edit = True
        pv.evaluate("() => { document.querySelector('#cyGrid .cy-cell[data-date=\"2027-01-13\"] .cy-main').click(); }")
        pv.wait_for_selector('.cy-inline.is-blocked', timeout=5000)
        pv.wait_for_timeout(150)
        l4 = pv.evaluate("""() => { const box = document.querySelector('.cy-inline.is-blocked'); return {
            hasTa: !!document.querySelector('.cy-inline-ta'), hasPub: !!box.querySelector('.cy-inline-btn.pub') && box.querySelector('.cy-inline-btn.pub').textContent === '게시',
            text: box.innerText, btns: [...box.querySelectorAll('.cy-inline-btn')].map(b => b.textContent) }; }""")
        check('L4: when the fresh fetch fails the inline editor is blocked (no textarea/publish) with an error + 다시 불러오기',
              not l4['hasTa'] and not l4['hasPub'] and '불러오지 못' in l4['text'] and '다시 불러오기' in l4['btns'] and '닫기' in l4['btns'], l4)
        n_before_l4 = len(srv.saved)
        srv.fail_wod_edit = False
        pv.locator('.cy-inline.is-blocked .cy-inline-btn.pub').click()
        pv.wait_for_selector('.cy-inline-ta', timeout=5000)
        pv.wait_for_timeout(150)
        l4b = pv.evaluate("() => { const ta = document.querySelector('.cy-inline-ta'); return { hasTail: ta.value.indexOf('TAIL-END-MARKER') >= 0, len: ta.value.length }; }")
        check('L4: 다시 불러오기 retries the fresh fetch and opens the full body (TAIL-END-MARKER, not the truncated cache) without publishing',
              l4b['hasTail'] and l4b['len'] > 4500 and len(srv.saved) == n_before_l4, (l4b, len(srv.saved) - n_before_l4))
        pv.keyboard.press('Escape'); pv.wait_for_timeout(200)

        check('no page errors (PR #91 edit/wod checks)', len(perrs) == 0, perrs[:3])
        ctxP.close()

        # ── 22) v1.10.0 WOD 표기 통일 7규칙 + SMDLHP · 메모 ※ 누락 경고 배지 ──
        DAYS['2027-01-20'] = {'classType': '컨디셔닝', 'title': '',
                              'body': 'Team of 3 | 16min on 1min off x 2 (선 에르그 → 후 근력)\n8 BB SMDLHP\n3. 12 DB Fly → 12 DB Reverse Fly or Rest\n4. 10cal Bike / Ski\n─────────────\n※ 초보자 2인조: 싱크로(휴식 25%)\n수업 전 각자 스트레칭 필수, 첫 라운드 = 웜업 라운드'}
        ctxN2 = browser.new_context(viewport={'width': 390, 'height': 844})
        ctxN2.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxN2.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pw2 = ctxN2.new_page()
        pw2.on('pageerror', lambda e: errors.append('wodnorm: ' + str(e)))
        pw2.route('**/*', route)
        pw2.goto(base + '/edit?date=2027-01-20', wait_until='domcontentloaded')
        pw2.wait_for_timeout(1800)
        pw2.keyboard.press('Escape')
        wn_raw = pw2.input_value('#bodyInput')
        check('v1.10.0 loading never auto-normalizes body (on 1min off x 2 · SMDLHP · DB Fly · Bike / Ski stay)',
              '16min on 1min off x 2' in wn_raw and '8 BB SMDLHP' in wn_raw and '3. 12 DB Fly' in wn_raw and '10cal Bike / Ski' in wn_raw,
              wn_raw)
        wn_norm = pw2.evaluate("""() => ({ shown: !document.getElementById('normalizeBanner').hidden, summary: document.getElementById('normSummary').textContent,
            chips: document.getElementById('normChanges').innerText })""")
        check('v1.10.0 normalize banner counts 7 changes across the new rules',
              wn_norm['shown'] and '7곳' in wn_norm['summary'], wn_norm)
        wn_memo = pw2.evaluate("""() => ({ hidden: document.getElementById('memoWarn').hidden,
            chips: [...document.querySelectorAll('#memoWarn .memo-chip')].map(b => ({ text: b.textContent, tag: b.tagName, start: b.getAttribute('data-start') })),
            label: (document.querySelector('#memoWarn .memo-warn-label') || {}).textContent || '' })""")
        check('v1.10.0 memo warning badge shows ※ 누락 + 1 button chip for the line missing ※ (not auto-inserted)',
              (not wn_memo['hidden']) and wn_memo['label'] == '※ 누락' and len(wn_memo['chips']) == 1
              and wn_memo['chips'][0]['tag'] == 'BUTTON' and '수업 전 각자' in wn_memo['chips'][0]['text']
              and '수업 전 각자 스트레칭 필수' in wn_raw and '\n※ 수업 전' not in wn_raw, wn_memo)
        # 정리하기 1탭 → 7규칙+SMDLHP 한 번에
        wn_expected = ('Team of 3 | 16min ON / 1min OFF × 2R (선 에르그 → 후 근력)\n8 BB Sumo Deadlift High Pull\n'
                       '3. 12 DB Chest Fly → 12 DB Reverse Fly or Rest\n4. 10cal Bike/Ski\n─────────────\n'
                       '※ 초보자 2인조: Synchro (휴식 25%)\n수업 전 각자 스트레칭 필수, 첫 라운드 = 웜업 라운드')
        pw2.click('#normApplyBtn')
        pw2.wait_for_timeout(200)
        wn_fixed = pw2.input_value('#bodyInput')
        check('v1.10.0 정리하기 applies all 7 rules + SMDLHP without touching DB Reverse Fly · ON / 1min OFF · memo separator',
              wn_fixed == wn_expected, repr(wn_fixed))
        check('v1.10.0 applied banner shows 7곳 done + undo',
              '7곳을 정리했어요' in pw2.inner_text('#normSummary') and pw2.evaluate("() => !document.getElementById('normUndoBtn').hidden"), pw2.inner_text('#normSummary'))
        # 되돌리기 → 정리 전 본문으로 (메모 경고 배지도 그대로)
        pw2.click('#normUndoBtn')
        pw2.wait_for_timeout(200)
        check('v1.10.0 undo restores original body and suggestion returns',
              pw2.input_value('#bodyInput') == wn_raw and '7곳을 통일할 수 있어요' in pw2.inner_text('#normSummary'), repr(pw2.input_value('#bodyInput')[:60]))
        pw2.click('#normApplyBtn')
        pw2.wait_for_timeout(200)
        # ※ 붙이기 1탭 — 그 줄 앞에만 ※ 삽입, 경고 배지·표기 배너 사라짐
        pw2.locator('#memoWarn .memo-chip').first.click()
        pw2.wait_for_timeout(200)
        wn_pref = pw2.input_value('#bodyInput')
        check('v1.10.0 tapping memo chip inserts ※ at that line start only and clears the warning',
              wn_pref == wn_expected.replace('\n수업 전', '\n※ 수업 전') and pw2.evaluate("() => document.getElementById('memoWarn').hidden"), repr(wn_pref[-70:]))
        # 예외: × 3 Reps · DB Reverse Fly · 완료된 ※ 메모 → 배너·경고 없음 · 본문 그대로
        wn_ex_body = 'Team of 2 or 3 | 12min × 3 Reps\n3. 12 DB Reverse Fly\n※ 메모 완료'
        pw2.evaluate("""(v) => { const ta = document.getElementById('bodyInput'); ta.value = v; ta.focus(); ta.dispatchEvent(new Event('input', {bubbles:true})); }""", wn_ex_body)
        pw2.wait_for_timeout(200)
        wn_ex = pw2.evaluate("""() => ({ body: document.getElementById('bodyInput').value, normHidden: document.getElementById('normalizeBanner').hidden,
            memoHidden: document.getElementById('memoWarn').hidden })""")
        check('v1.10.0 exceptions: × 3 Reps · DB Reverse Fly · complete ※ note → no normalize banner · no memo warning · body unchanged',
              wn_ex['normHidden'] and wn_ex['memoHidden'] and wn_ex['body'] == wn_ex_body, wn_ex)
        # v1.11.0: × 3 Parts → × 3R (Part A · Partner 등은 그대로)
        wn_r_body = 'Team of 2 or 3 | 12min × 3 Parts\nPart A: 10 Burpee\nPartner\n3 Rounds of: 5 Squat'
        pw2.evaluate("""(v) => { const ta = document.getElementById('bodyInput'); ta.value = v; ta.focus(); ta.dispatchEvent(new Event('input', {bubbles:true})); }""", wn_r_body)
        pw2.wait_for_timeout(200)
        wn_r0 = pw2.evaluate("""() => ({ normHidden: document.getElementById('normalizeBanner').hidden, summary: document.getElementById('normSummary').textContent })""")
        pw2.click('#normApplyBtn')
        pw2.wait_for_timeout(200)
        wn_r1 = pw2.input_value('#bodyInput')
        check('v1.11.0: × 3 Parts · 3 Rounds of: → × 3R · 3R of:, while Part A: / Partner stay',
              (not wn_r0['normHidden']) and '2곳' in wn_r0['summary']
              and wn_r1 == 'Team of 2 or 3 | 12min × 3R\nPart A: 10 Burpee\nPartner\n3R of: 5 Squat', (wn_r0, repr(wn_r1)))
        # 320px 무넘침
        pw2.evaluate("""(v) => { const ta = document.getElementById('bodyInput'); ta.value = v; ta.focus(); ta.dispatchEvent(new Event('input', {bubbles:true})); }""",
                     '1. 10 Burpee\n---\n수업 전 각자 스트레칭 필수, 첫 라운드 = 웜업 라운드')
        pw2.set_viewport_size({'width': 320, 'height': 568})
        pw2.wait_for_timeout(250)
        wn_320 = pw2.evaluate("""() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth,
            hidden: document.getElementById('memoWarn').hidden, h: document.querySelector('#memoWarn .memo-chip').getBoundingClientRect().height,
            r: document.querySelector('#memoWarn .memo-chip').getBoundingClientRect().right })""")
        check('v1.10.0 memo chip fits 320px with no horizontal overflow and is tappable (≥ 32px)',
              wn_320['sw'] <= 320 and wn_320['iw'] == 320 and not wn_320['hidden'] and wn_320['h'] >= 32 and wn_320['r'] <= 320, wn_320)
        ctxN2.close()

        check('no page errors', len(errors) == 0 and len(xerrs) == 0, (errors[:3], xerrs[:3]))
        browser.close()

    srv.shutdown()
    fails = [r for r in RESULTS if not r[1]]
    print('\nRESULT: %d/%d passed%s' % (len(RESULTS) - len(fails), len(RESULTS), '' if not fails else ' · %d FAILED' % len(fails)))
    sys.exit(0 if not fails else 1)


if __name__ == '__main__':
    main()
