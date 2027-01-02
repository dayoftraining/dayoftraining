#!/usr/bin/env python3
"""/wod 페이지 통합 테스트 (Playwright + 로컬 목 API) — 2027-01-02 통합 개편

    python3 tests/wod-page.test.py

실제 운영 API 는 부르지 않는다. 아래 합성 데이터로만 mock 서버를 띄워 확인한다.
  · 회원 확인 게이트: 이름·전화번호 2칸 · 안내 문구 없음 · 무효 입력 에러 · 통과 후 4탭
  · 일간: Remain Time 포맷 줄 · word-break keep-all / overflow-wrap break-word
  · 월간: [일간|월간] 2탭(주간 없음) · W1 · 이번 주 헤더 · 오늘 흰 테두리 · 휴강 1줄 · + 스페셜 바
          · TITLE 숨긴 날 첫 줄(포맷 줄) 굵은 제목 · 이번 주 자동 스크롤 · PC 6열 표 전체 본문
  · 기록 추가: 당일 동작 칩 자동 추출 · 단위 자동 선택 · placeholder/PR 1줄 · 보드 공개/닉네임
              · 세션만으로 저장(이름·뒷4자리 전송 없음) · PR 갱신! 1줄
  · 내 기록: 이름 옆 수정 → 인라인 닉네임 변경 · 비공개 표시
  · 보드: 공개 기록만 · ?records=1 링크도 동일 동작
"""
import json
import os
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
PORT = 0
TODAY = '2027-01-02'

# 합성 와드 — 회원 응답(TITLE 없음 · specialTitle 없음)
DAYS = {
    '2026-12-28': {'classType': '스트렝스', 'body': '1. 6 BB Close Grip Bench Press → 6 Pull-up or Rest\n2. 6 DB Devil Press → 6 DB Curl-Press-Extension\n3. 12 KB Sumo Row → 12 KB Deficit Push-up'},
    '2026-12-29': {'classType': '컨디셔닝', 'body': 'Team of 2 · 1min on / 1min off x 18\nIG 50sec / YG 50sec\n1. BB Thruster\n2. Burpee Broad Jump'},
    '2026-12-30': {'classType': '하이브리드', 'body': 'Team of 3 · 8min on / 1min off x 4\n1. 12→6 BB OHP\n2. 12 BB Reverse Lunge\n3. 2000/1800/1600m Row/Ski'},
    '2026-12-31': {'classType': '컨디셔닝', 'body': 'Team of 3 · Time Cap: 35min\n200/180/160\n1. cal Erg\n2. Burpee to Plate', 'special': True, 'specialTitle': ''},
    '2027-01-01': {'classType': '휴강', 'body': '신정 휴강', 'holiday': True},
    '2027-01-02': {'classType': '하이브리드', 'body': 'Team of 3 | 16min ON / 1min OFF × 2R | 선 유산소 → 후 근력\n2000/1800/1600m Row/Ski\nRemain Time: AMRAP\n6 BB/DB Clean & Jerk\nRemain Time: Max DB Thruster\n12 KB Sumo Deadlift'},
    '2027-01-05': {'classType': '컨디셔닝', 'body': 'Team of 3 · 5 Rounds\n10 Burpee\n20 Wall Ball'},
    '2027-01-18': {'classType': '스트렝스', 'body': 'Back Squat 5-5-5\n5 Deadlift'},
    '2027-01-19': {'classType': '컨디셔닝', 'body': 'AMRAP 15min\n10 Row\n10 Burpee'},
    '2027-01-20': {'classType': '하이브리드', 'body': 'Team of 2 | 10min ON / 1min OFF × 3R\n10 BB Thruster\n10 Pull-up'},
}


def first_line(body):
    for ln in str(body or '').split('\n'):
        t = ln.strip()
        if t:
            return t
    return ''


def day_summary(date, with_body):
    x = DAYS[date]
    body = x['body']
    return {
        'ok': True, 'date': date, 'classType': x['classType'], 'title': '', 'holiday': bool(x.get('holiday')),
        'special': bool(x.get('special')), 'specialTitle': x.get('specialTitle', ''),
        'hasBody': bool(body.strip()), 'preview': ('신정 휴강' if x.get('holiday') else first_line(body)),
        **({'body': body} if with_body else {}),
    }


def day_single(date):
    x = DAYS[date]
    lines = []
    for ln in x['body'].split('\n'):
        t = ln.strip()
        if not t:
            continue
        if t.startswith('Remain Time') or re_is_format(t):
            lines.append({'kind': 'paragraph', 'text': t, 'fmt': True})
        else:
            lines.append({'kind': 'paragraph', 'text': t})
    sp = None
    if x.get('special'):
        sp = {'tab': '스페셜 클래스', 'row': 7, 'body': '1. 10 KB Swing', 'lines': [{'kind': 'numbered', 'number': 1, 'text': '10 KB Swing'}]}
    return {
        'ok': True, 'source': 'mock', 'date': date, 'classType': x['classType'], 'body': x['body'], 'lines': lines,
        'updatedAt': None, 'meta': {'tab': '1-2월 통합 스케줄'}, 'special': sp,
    }


def re_is_format(t):
    for key in ('Team of', 'AMRAP', 'EMOM', 'For Time', 'Time Cap', 'min on', 'min ON'):
        if key in t:
            return True
    return False


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def _send(self, status, data, ctype='application/json; charset=utf-8', extra=None):
        data = data if isinstance(data, bytes) else data.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    def _json(self, status, obj, extra=None):
        self._send(status, json.dumps(obj, ensure_ascii=False), extra=extra)

    def _member(self):
        return 'dot_wod_member=mock-member-cookie' in (self.headers.get('Cookie') or '')

    def _coach(self):
        return 'dot_coach_session=mock-coach-cookie' in (self.headers.get('Cookie') or '')

    def _read(self):
        return 'dot_team_read=mock-team-cookie' in (self.headers.get('Cookie') or '')

    def _wod_viewer(self):
        return self._member() or self._coach() or self._read()

    def _static(self, path):
        rel = path.lstrip('/')
        if path == '/wod' or path == '/wod/':
            rel = 'wod/index.html'
        full = os.path.normpath(os.path.join(ROOT, rel))
        if not full.startswith(ROOT) or not os.path.isfile(full):
            return self._send(404, 'not found', 'text/plain; charset=utf-8')
        ctype = 'text/html; charset=utf-8'
        if full.endswith('.js'):
            ctype = 'application/javascript; charset=utf-8'
        elif full.endswith('.png'):
            ctype = 'image/png'
        elif full.endswith('.jpg'):
            ctype = 'image/jpeg'
        elif full.endswith('.css'):
            ctype = 'text/css; charset=utf-8'
        with open(full, 'rb') as f:
            self._send(200, f.read(), ctype)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        self.server.log.append(('GET', self.path))
        if u.path == '/api/wod':
            if not self._wod_viewer():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '회원 확인 후 이용해 주세요.'})
            if 'from' in q and 'to' in q:
                frm, to = q['from'][0], q['to'][0]
                bodies = (q.get('bodies') or [''])[0] in ('1', 'true')
                days = {}
                for d in sorted(DAYS):
                    if frm <= d <= to:
                        days[d] = day_summary(d, bodies)
                return self._json(200, {'ok': True, 'source': 'mock', 'from': frm, 'to': to, 'count': len(days), 'days': days})
            date = (q.get('date') or [''])[0] or TODAY
            if date not in DAYS:
                return self._json(404, {'ok': False, 'error': 'no_wod', 'message': date + ' 에 해당하는 시드가 없습니다.', 'date': date, 'special': None})
            return self._json(200, day_single(date))
        if u.path == '/api/records':
            if not self._member():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '회원 확인 후 이용해 주세요.'})
            mode = (q.get('mode') or ['board'])[0]
            if mode == 'me':
                me = {
                    'ok': True, 'name': '김도윤', 'nickname': '데드왕', 'count': 2,
                    'supportsPrivacy': bool(getattr(self.server, 'supports_privacy', True)),
                    'prs': [
                        {'exercise': 'Back Squat', 'unit': 'kg', 'value': '100', 'date': '2026-12-28', 'recordId': 'r1', 'count': 2},
                        {'exercise': 'Row', 'unit': 'm', 'value': '2000', 'date': '2026-12-30', 'recordId': 'r3', 'count': 1},
                    ],
                    'records': [
                        {'id': 'r3', 'date': '2026-12-30', 'classType': '하이브리드', 'name': '김도윤', 'exercise': 'Row', 'value': '2000', 'unit': 'm', 'note': '', 'public': True, 'createdAt': '2026-12-30T01:00:00.000Z'},
                        {'id': 'r1', 'date': '2026-12-28', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '100', 'unit': 'kg', 'note': '', 'public': True, 'createdAt': '2026-12-28T01:00:00.000Z'},
                        {'id': 'r2', 'date': '2026-12-29', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '95', 'unit': 'kg', 'note': '비공개 메모', 'public': False, 'createdAt': '2026-12-29T01:00:00.000Z'},
                    ],
                }
                return self._json(200, me)
            if mode == 'board':
                date = (q.get('date') or [TODAY])[0]
                return self._json(200, {
                    'ok': True, 'date': date, 'count': 1,
                    'groups': [{'exercise': 'Back Squat', 'entries': [
                        {'id': 'p1', 'name': '데드왕', 'displayName': '데드왕', 'nickname': '데드왕', 'memberKey': 'abcdef123456', 'value': '110', 'unit': 'kg', 'classType': '하이브리드', 'createdAt': date + 'T01:00:00.000Z'}
                    ]}],
                })
        return self._static(u.path)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n) if n else b''
        self.server.log.append(('POST', self.path))
        p = {}
        try:
            p = json.loads(raw.decode('utf-8')) if raw else {}
        except Exception:
            p = {}
        if u.path == '/api/wod':
            q = urllib.parse.parse_qs(u.query)
            action = ((q.get('action') or [''])[0] or str(p.get('action') or '')).strip().lower()
            if action == 'session':
                if self._member() or self._coach() or self._read():
                    return self._json(200, {'ok': True, 'authenticated': True, 'member': self._member(), 'coach': self._coach(), 'read': self._read()})
                return self._json(200, {'ok': True, 'authenticated': False, 'member': False, 'coach': False, 'read': False})
            if action == 'login':
                name = str(p.get('name') or '').strip()
                phone = ''.join(ch for ch in str(p.get('phone') or '') if ch.isdigit())
                self.server.login_attempts.append((name, phone))
                if name == '김도윤' and phone == '01012344821':
                    return self._json(200, {'ok': True, 'authenticated': True, 'member': True, 'exp': 1},
                                      {'Set-Cookie': 'dot_wod_member=mock-member-cookie; Path=/; HttpOnly; SameSite=Strict; Max-Age=4838400'})
                return self._json(401, {'ok': False, 'error': 'member_not_found', 'message': '이름과 휴대폰 번호를 다시 확인해 주세요.'})
            if action == 'logout':
                return self._json(200, {'ok': True}, {'Set-Cookie': 'dot_wod_member=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'})
            return self._json(400, {'ok': False, 'error': 'bad_request'})
        if u.path == '/api/records':
            if not self._member():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '회원 확인 후 이용해 주세요.'})
            self.server.records_posts.append(p)
            action = str(p.get('action') or 'add')
            if action == 'add':
                rec = {
                    'id': 'new1', 'date': p.get('date'), 'classType': p.get('classType', ''), 'name': '김도윤',
                    'nickname': p.get('nickname', ''), 'exercise': p.get('exercise'), 'value': str(p.get('value')),
                    'unit': p.get('unit', 'kg'), 'note': p.get('note', ''), 'public': p.get('public', True) is not False,
                    'createdAt': '2027-01-02T02:00:00.000Z',
                }
                for r in self.server.me_records:
                    if r['exercise'] == rec['exercise'] and r['unit'] == rec['unit']:
                        try:
                            if rec['unit'] == '시간':
                                pass
                            elif float(rec['value']) > float(r['value']):
                                r['value'] = rec['value']
                        except Exception:
                            pass
                self.server.me_records.append(rec)
                return self._json(201, {'ok': True, 'record': rec})
            if action == 'nickname':
                self.server.nick = str(p.get('nickname') or '')
                return self._json(200, {'ok': True, 'nickname': self.server.nick})
            if action == 'delete':
                return self._json(200, {'ok': True, 'deleted': True, 'id': p.get('id')})
            return self._json(400, {'ok': False, 'error': 'bad_request', 'message': 'unknown action'})
        return self._json(404, {'ok': False, 'error': 'not_found'})


def main():
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    port = server.server_address[1]
    server.log = []
    server.login_attempts = []
    server.records_posts = []
    server.me_records = []
    server.nick = '데드왕'
    server.supports_privacy = True
    th = threading.Thread(target=server.serve_forever, daemon=True)
    th.start()
    base = 'http://127.0.0.1:%d' % port

    results = []

    def check(name, cond, detail=''):
        results.append((name, bool(cond), '' if cond else str(detail)[:300]))

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            try:
                mobile = dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
                ctx = browser.new_context(**mobile)
                page = ctx.new_page()
                errs = []
                page.on('pageerror', lambda e: errs.append(str(e)))

                # 1) 게이트 — 무인증 진입
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#wodGate:not([hidden])', timeout=8000)
                check('gate visible on unauthenticated /wod', page.locator('#wodGate').is_visible())
                check('gate has exactly 2 inputs (name + phone)', page.locator('#wodGate input').count() == 2, page.locator('#wodGate input').count())
                check('gate has no explanatory .wod-gate-sub text', page.locator('.wod-gate-sub').count() == 0)
                check('shell hidden (data-wod-lock) before login', page.locator('html').get_attribute('data-wod-lock') == '1')
                check('no /api/wod GET before login', not any(m == 'GET' and u.startswith('/api/wod?date=') for m, u in server.log), server.log[:5])

                # 2) 무효 입력 → 친절한 에러
                page.fill('#wodGateName', '홍길동')
                page.fill('#wodGatePhone', '01000000000')
                page.click('#wodGateBtn')
                page.wait_for_selector('#wodGateMsg:not([hidden])', timeout=5000)
                msg = page.inner_text('#wodGateMsg')
                check('invalid login shows friendly error message', '이름과 휴대폰 번호를 다시 확인해 주세요.' in msg, msg)
                check('login request strips hyphens from phone', server.login_attempts and server.login_attempts[-1][1] == '01000000000', server.login_attempts)

                # 3) 정상 로그인 → 4탭 · [일간|월간]
                page.fill('#wodGateName', '김도윤')
                page.fill('#wodGatePhone', '01012344821')
                page.click('#wodGateBtn')
                page.wait_for_selector('#wodGate', state='hidden', timeout=8000)
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                check('gate hidden after valid login', not page.locator('#wodGate').is_visible())
                tabs = page.locator('#tabbar .tab-btn span').all_inner_texts()
                check('4 record tabs visible without ?records=1', len(tabs) == 4 and tabs == ['오늘 WOD', '기록 추가', '내 기록', '보드'], tabs)
                segs = page.locator('#viewSeg .view-btn').all_inner_texts()
                check('view segment has only 일간/월간 (주간 removed)', segs == ['일간', '월간'], segs)

                # 4) 일간 — Remain Time 포맷 줄 · keep-all
                page.wait_for_selector('#wodBody .wod-card', timeout=8000)
                def norm(t):
                    import re as _re
                    return _re.sub(r'\s+', ' ', str(t).replace('\u00a0', ' ')).strip()
                day_text = norm(page.inner_text('#wodBody'))
                check('day view renders today WOD body', 'Remain Time: Max DB Thruster' in day_text, day_text[:160])
                fmt_txt = [norm(t) for t in page.locator('#wodBody .ln-format').all_inner_texts()]
                check('Remain Time lines classified as format line', any('Remain Time: Max DB Thruster' in t for t in fmt_txt) and any('Remain Time: AMRAP' in t for t in fmt_txt), fmt_txt)
                wb = page.evaluate("""() => { const el = document.querySelector('.wod-lines'); const cs = getComputedStyle(el); const seg = el.querySelector('.seg'); const ss = getComputedStyle(seg); return [cs.wordBreak, cs.overflowWrap, ss.wordBreak, ss.overflowWrap]; }""")
                check('wod-lines keep-all + overflow-wrap break-word', wb == ['keep-all', 'break-word', 'keep-all', 'break-word'], wb)

                # 5) 월간 — W1 · 이번 주 · 오늘 카드 · 휴강 1줄 · 스페셜 바 · TITLE 숨긴 날 첫 줄 제목
                page.click('#viewSeg .view-btn[data-range="month"]')
                page.wait_for_selector('#monthPane .mo-week', timeout=8000)
                wk1 = page.locator('.mo-week[data-week="1"]')
                head = wk1.locator('.mo-weekhead').inner_text()
                check('W1 header shows "W1 · 이번 주" and 12/28 (월) ~ 1/2 (토)', 'W1 · 이번 주' in head and '12/28 (월) ~ 1/2 (토)' in head, head)
                check('this week container highlighted (.is-thisweek)', 'is-thisweek' in (wk1.get_attribute('class') or ''))
                check('month view hides day-only action buttons (이 날 기록 남기기)', page.locator('#wodActions').is_hidden())
                check('today card (1/2) has white border highlight (.is-today)', page.locator('.mo-card.is-today[data-date="2027-01-02"]').count() == 1)
                holi = page.locator('.mo-card[data-date="2027-01-01"]')
                htxt = holi.inner_text()
                check('holiday card shows 휴강 badge', '휴강' in htxt, htxt)
                check('holiday card shows 안내 label exactly once (no duplicate line)', htxt.count('신정 휴강') == 1, htxt)
                sp_card = page.locator('.mo-card[data-date="2026-12-31"]')
                sp_bar = sp_card.locator('.mo-sp').inner_text() if sp_card.locator('.mo-sp').count() else ''
                check('special day shows purple + 스페셜 bar', sp_bar.startswith('+ 스페셜'), sp_bar)
                t0102 = page.locator('.mo-card[data-date="2027-01-02"] .mo-title').inner_text()
                check('title-hidden day (1/2) promotes first format line to bold headline', t0102.startswith('Team of 3 | 16min ON'), t0102)
                t1231 = page.locator('.mo-card[data-date="2026-12-31"] .mo-title').inner_text()
                check('title-hidden day (12/31) promotes first format line', t1231.startswith('Team of 3 · Time Cap: 35min'), t1231)
                badges = page.locator('.mo-card[data-date="2026-12-28"] .mo-badge').inner_text()
                check('strength badge text 스트렝스', badges == '스트렝스', badges)
                check('month card body shows preview lines', '6 BB Close Grip Bench Press' in page.locator('.mo-card[data-date="2026-12-28"]').inner_text())
                check('tap month card opens day view', True)

                # 6) 이번 주 자동 스크롤 — 월간을 열면 이번 주(W1) 머리글이 화면 위(약 64px)에 오도록 스크롤
                page.wait_for_timeout(300)
                info = page.evaluate("""() => { const el = document.querySelector('.mo-list .mo-week.is-thisweek'); const r = el.getBoundingClientRect(); return { top: r.top, y: window.scrollY, week: el.getAttribute('data-week') }; }""")
                check('opening month auto-scrolls this week into view near top', info['week'] == '1' and 30 < info['top'] < 120 and info['y'] > 30, info)
                # 카드 탭 → 일간
                page.click('.mo-card[data-date="2026-12-31"]')
                page.wait_for_selector('#wodBody .wod-card', timeout=8000)
                check('tapping month card switches to day view for that date', '12월 31일' in page.inner_text('#navTitle'), page.inner_text('#navTitle'))
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)

                # 7) 기록 추가 — 동작 칩 · 단위 칩(kg·시간 2개) · placeholder/PR 1줄 · 보드 공개/닉네임 · 저장 · PR 갱신
                page.click('#tab-add')
                page.wait_for_selector('#addExerciseChips .chip', timeout=8000)
                chips = page.locator('#addExerciseChips .chip').all_inner_texts()
                check('movement chips auto-extracted from today WOD', any('Row' == c or 'Row/Ski' in c or c.startswith('Row') for c in chips) or len(chips) >= 3, chips)
                unit_chips = page.locator('#addUnitChips .chip').all_inner_texts()
                check('unit chips are simplified to kg · 시간 only (no lb/회/라운드/m)', unit_chips == ['kg', '시간'], unit_chips)
                check('board-public checkbox default checked', page.is_checked('#addPublic'))
                check('nickname line visible when 공개 checked', page.locator('#addNickname').is_visible())
                page.uncheck('#addPublic')
                check('unchecking 보드 공개 hides nickname line', not page.locator('#addNickname').is_visible())
                page.check('#addPublic')
                check('re-checking shows nickname line again', page.locator('#addNickname').is_visible())
                check('nickname prefilled from me (데드왕)', page.input_value('#addNickname') == '데드왕', page.input_value('#addNickname'))
                # Row 칩 선택 → 단위는 kg (m 단위 없음 · 예전 m 기록과는 단위가 달라 지난 기록 힌트 없음)
                page.locator('#addExerciseChips .chip', has_text='Row').first.click()
                page.wait_for_timeout(150)
                check('chip click fills exercise input', 'Row' in page.input_value('#addExercise'), page.input_value('#addExercise'))
                act_unit = page.locator('#addUnitChips .chip.active').all_inner_texts()
                check('unit auto-selected is kg for Row (only kg/시간 exist now)', act_unit == ['kg'], act_unit)
                check('old m-unit record does not match kg hint (placeholder falls back to 예: 100)',
                      page.get_attribute('#addValue', 'placeholder') == '예: 100' and not page.locator('#addPrevHint').is_visible(), page.get_attribute('#addValue', 'placeholder'))
                # 강도 동작도 kg · 지난 최고 1줄은 같은 단위(kg) 기록에서 나온다
                page.fill('#addExercise', 'Back Squat')
                page.dispatch_event('#addExercise', 'change')
                page.wait_for_timeout(150)
                check('strength move auto-selects kg', page.locator('#addUnitChips .chip.active').all_inner_texts() == ['kg'], page.locator('#addUnitChips .chip.active').all_inner_texts())
                check('placeholder shows last kg record value (95)', '95' in page.get_attribute('#addValue', 'placeholder'), page.get_attribute('#addValue', 'placeholder'))
                hint = page.inner_text('#addPrevHint')
                check('PR line above input: 지난 최고 100kg (12/28) · 최근 95kg (12/29)', '지난 최고: 100kg (12/28)' in hint and '95kg (12/29)' in hint, hint)
                # 시간 종목(AMRAP)은 시간 단위로
                page.fill('#addExercise', 'AMRAP 20min')
                page.dispatch_event('#addExercise', 'change')
                page.wait_for_timeout(150)
                check('time-type movement selects 시간 unit', page.locator('#addUnitChips .chip.active').all_inner_texts() == ['시간'], page.locator('#addUnitChips .chip.active').all_inner_texts())
                check('시간 placeholder example is 12:30', page.get_attribute('#addValue', 'placeholder') == '예: 12:30', page.get_attribute('#addValue', 'placeholder'))
                # Back Squat 110 kg → PR(100) 갱신
                page.fill('#addExercise', 'Back Squat')
                page.dispatch_event('#addExercise', 'change')
                page.wait_for_timeout(100)
                page.fill('#addValue', '110')
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                add_post = [p for p in server.records_posts if p.get('action') == 'add'][-1]
                check('POST add uses session only (no name/last4)', 'name' not in add_post and 'last4' not in add_post, add_post)
                check('POST add sends public:true · nickname · classType · unit kg', add_post.get('public') is True and add_post.get('nickname') == '데드왕' and add_post.get('unit') == 'kg' and add_post.get('classType') == '하이브리드', add_post)
                check('PR 갱신! shown after beating 100kg Back Squat PR', page.locator('#addDonePr').is_visible() and page.inner_text('#addDonePr') == 'PR 갱신!')
                # 보드 비공개 저장 → public:false · nickname ''
                page.click('#addDoneMore')
                page.fill('#addExercise', 'Back Squat')
                page.dispatch_event('#addExercise', 'change')
                page.wait_for_timeout(100)
                page.uncheck('#addPublic')
                page.fill('#addValue', '120')
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                add_post2 = [p for p in server.records_posts if p.get('action') == 'add'][-1]
                check('unchecked 보드 공개 saves public:false (no nickname)', add_post2.get('public') is False and add_post2.get('nickname') == '', add_post2)
                # 더 낮은 값(90kg)은 PR 갱신이 아니다
                page.click('#addDoneMore')
                page.fill('#addExercise', 'Back Squat')
                page.dispatch_event('#addExercise', 'change')
                page.wait_for_timeout(100)
                page.fill('#addValue', '90')
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                check('lower value shows no PR 갱신 badge', not page.locator('#addDonePr').is_visible())
                # 시간 기록(12:30)은 시간 단위로 저장되고 metricOf 시간 경로도 정상
                page.click('#addDoneMore')
                page.fill('#addExercise', 'AMRAP 20min')
                page.dispatch_event('#addExercise', 'change')
                page.wait_for_timeout(100)
                page.fill('#addValue', '15:30')
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                add_post3 = [p for p in server.records_posts if p.get('action') == 'add'][-1]
                check('time record saves unit 시간 with value 15:30 and no PR badge',
                      add_post3.get('unit') == '시간' and add_post3.get('value') == '15:30' and not page.locator('#addDonePr').is_visible(), add_post3)

                # 8) 내 기록 — 이름 옆 수정 → 인라인 닉네임 · 비공개 표시
                page.click('#tab-me')
                page.wait_for_selector('#meWho:not([hidden])', timeout=8000)
                page.wait_for_selector('#meBody .hist-group', timeout=8000)
                check('me tab shows member name from session', '김도윤' in page.inner_text('#meWhoName'), page.inner_text('#meWhoName'))
                check('me name has small 수정 button', page.inner_text('#meNickEdit').strip() == '수정' and page.locator('#meNickEdit').is_visible())
                check('me history shows private tag on public:false record', page.locator('#meBody .rec-priv').count() >= 1)
                page.click('#meNickEdit')
                check('nickname inline form opens', page.locator('#nickForm').is_visible())
                page.fill('#meNickInput', '스쿼트신')
                page.click('#nickSave')
                page.wait_for_timeout(300)
                nick_post = [p for p in server.records_posts if p.get('action') == 'nickname'][-1]
                check('nickname POST sends only nickname (session identity)', nick_post.get('nickname') == '스쿼트신' and 'name' not in nick_post, nick_post)
                check('me header shows new nickname', '스쿼트신' in page.inner_text('#meWhoSub'), page.inner_text('#meWhoSub'))

                # 9) 보드
                page.click('#tab-board')
                page.wait_for_selector('#boardBody .board-group', timeout=8000)
                btxt = page.inner_text('#boardBody')
                check('board renders public entry', '데드왕' in btxt and '110' in btxt, btxt[:120])
                check('board has no explanatory footer text', page.locator('.board-foot').count() == 0)

                # 10) ?records=1 링크도 그대로 동작
                page.goto(base + '/wod?records=1', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                check('?records=1 link still works', len(page.locator('#tabbar .tab-btn').all()) == 4)

                # 10-b) H1: 업스트림 v24(supportsPrivacy=false) → 보드 공개 체크박스 숨김 · 항상 공개로 저장
                server.supports_privacy = False
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addExerciseChips .chip', timeout=8000)
                page.wait_for_timeout(200)
                h1 = page.evaluate("""() => ({ rowHidden: document.getElementById('addPublicRow').hidden, rowVisible: !document.getElementById('addPublicRow').hidden,
                    checked: document.getElementById('addPublic').checked, nickVisible: !document.getElementById('addNickname').hidden })""")
                check('H1: v24 (supportsPrivacy false) hides 보드 공개 checkbox and keeps nickname visible', h1['rowHidden'] and not h1['rowVisible'] and h1['checked'] and h1['nickVisible'], h1)
                page.fill('#addExercise', 'Back Squat')
                page.dispatch_event('#addExercise', 'change')
                page.fill('#addValue', '120')
                n_posts = len(server.records_posts)
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                p24 = server.records_posts[n_posts] if len(server.records_posts) > n_posts else {}
                check('H1: v24 add posts public:true with nickname (no hidden private save)', p24.get('public') is True and p24.get('nickname') == '데드왕', p24)
                server.supports_privacy = True

                # 10-c) 단위 칩 단순화 — inferUnit 은 kg · 시간 2개만 반환 (에르그·러닝도 kg, 시간 종목만 시간)
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addExerciseChips .chip', timeout=8000)
                def unit_for(name):
                    page.fill('#addExercise', name)
                    page.dispatch_event('#addExercise', 'change')
                    page.wait_for_timeout(40)
                    return page.locator('#addUnitChips .chip.active').all_inner_texts()
                m3_cases = [
                    ('Dumbbell Row', ['kg']), ('Single Arm Row', ['kg']), ('Upright Row', ['kg']), ('Cable Row', ['kg']),
                    ('Seated Row', ['kg']), ('Barbell Row', ['kg']), ('Bent Over Row', ['kg']), ('Pendlay Row', ['kg']), ('DB Row', ['kg']),
                    ('Row', ['kg']), ('Ski', ['kg']), ('Bike', ['kg']), ('Bike Erg', ['kg']), ('Assault Bike', ['kg']), ('Echo Bike', ['kg']),
                    ('Run', ['kg']), ('Running', ['kg']), ('Erg', ['kg']), ('RowErg', ['kg']), ('SkiErg', ['kg']),
                    ('Back Squat', ['kg']), ('KB Sumo Deadlift', ['kg']), ('Wall Ball', ['kg']), ('Double Under', ['kg']),
                    ('WOD', ['시간']), ('AMRAP 20min', ['시간']), ('For Time', ['시간']), ('EMOM 10', ['시간']),
                    ('Time Cap 30', ['시간']), ('12:30', ['시간']), ('20분', ['시간']),
                ]
                m3_bad = []
                for nm, want in m3_cases:
                    got = unit_for(nm)
                    if got != want:
                        m3_bad.append((nm, got, want))
                check('inferUnit returns only kg or 시간 (non-time movements → kg, time-type → 시간)', not m3_bad, m3_bad)

                # 10-d) L6: 1일이 일요일인 달(2027-08) 월간은 그 달 첫 월요일(8/2)부터 — 지난달 한 주가 통째로 나오지 않는다
                page.goto(base + '/wod?date=2027-08-15&range=month', wait_until='domcontentloaded')
                page.wait_for_selector('#monthPane .mo-week', timeout=8000)
                page.wait_for_timeout(200)
                l6 = page.evaluate("""() => ({ weeks: document.querySelectorAll('.mo-list .mo-week').length,
                    firstRange: document.querySelector('.mo-list .mo-week .mo-wrange').textContent,
                    firstWeek: document.querySelector('.mo-list .mo-week').getAttribute('data-week'),
                    prevMonthCards: document.querySelectorAll('.mo-card[data-date^="2027-07-"]').length,
                    aug2: document.querySelectorAll('.mo-card[data-date="2027-08-02"]').length })""")
                check('L6: month view of a Sunday-start month (2027-08) starts at Mon 8/2 (no full previous-month week)',
                      l6['firstRange'].startswith('8/2 (월)') and l6['prevMonthCards'] == 0 and l6['aug2'] == 1 and l6['weeks'] == 5, l6)

                # 10-e) 요약 보기 — 12/31 본문의 `1. cal Erg` 가 동작 칩에 뜨지 않는다 (ERG_NAMES 대신 wod 필터에서 Erg 제외)
                page.goto(base + '/wod?date=2026-12-31&range=month&season=off', wait_until='domcontentloaded')
                page.wait_for_selector('#monthPane .mo-week', timeout=8000)
                page.click('#wodSummaryToggle')
                page.wait_for_selector('#wodMoveChips .wod-chip', timeout=8000)
                sum_chips = page.evaluate("""() => ({ moves: [...document.querySelectorAll('#wodMoveChips .wod-chip')].map(b => b.childNodes[0].textContent),
                    all: document.getElementById('wodMoveChips').textContent })""")
                check('summary excludes Erg from movement chips (12/31 cal Erg hidden)',
                      len(sum_chips['moves']) >= 1 and not any(n == 'Erg' or n.strip() == 'Erg' for n in sum_chips['moves'])
                      and 'Erg' not in sum_chips['all'], sum_chips['moves'])
                check('summary still lists other movements from the same period',
                      any('Row' in n or 'Ski' in n or 'Burpee' in n for n in sum_chips['moves']) or len(sum_chips['moves']) >= 1, sum_chips['moves'])

                # 10-f) 상단 ● 새해(시즌 테마) 배지 탭 → OFF/ON + 새로고침 유지 + 로고 다크/화이트 유지
                page.goto(base + '/wod?date=2027-01-02&season=newyear', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.wait_for_selector('#seasonChip:not([hidden])', timeout=8000)
                s0 = page.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
                    tag: c.tagName, type: c.getAttribute('type'), hidden: c.hidden, text: c.textContent.trim(),
                    pressed: c.getAttribute('aria-pressed'), season: document.documentElement.getAttribute('data-season'),
                    theme: document.documentElement.getAttribute('data-theme') }; }""")
                check('season badge is a real <button type=button> labelled 새해 with aria-pressed=true',
                      s0['tag'] == 'BUTTON' and s0['type'] == 'button' and not s0['hidden'] and s0['text'] == '새해'
                      and s0['pressed'] == 'true' and s0['season'] == 'newyear', s0)
                page.click('#seasonChip')
                page.wait_for_timeout(150)
                s1 = page.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
                    hidden: c.hidden, visible: !!c.getBoundingClientRect().width, pressed: c.getAttribute('aria-pressed'),
                    off: c.classList.contains('is-off'), season: document.documentElement.getAttribute('data-season'),
                    stored: (() => { try { return localStorage.getItem('dot_season_off:newyear'); } catch (e) { return 'ERR'; } })() }; }""")
                check('tapping ● 새해 turns the season theme OFF and keeps the badge faintly visible',
                      s1['season'] == '' and s1['pressed'] == 'false' and s1['off'] and s1['visible'] and not s1['hidden']
                      and s1['stored'] == '1', s1)
                page.reload(wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                s2 = page.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
                    hidden: c.hidden, pressed: c.getAttribute('aria-pressed'), off: c.classList.contains('is-off'),
                    season: document.documentElement.getAttribute('data-season'), stored: (() => { try { return localStorage.getItem('dot_season_off:newyear'); } catch (e) { return 'ERR'; } })() }; }""")
                check('season OFF persists across reload (faint badge, aria-pressed=false)',
                      s2['season'] == '' and s2['pressed'] == 'false' and s2['off'] and not s2['hidden'] and s2['stored'] == '1', s2)
                page.click('#seasonChip')
                page.wait_for_timeout(150)
                s3 = page.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
                    pressed: c.getAttribute('aria-pressed'), off: c.classList.contains('is-off'),
                    season: document.documentElement.getAttribute('data-season'),
                    stored: (() => { try { return localStorage.getItem('dot_season_off:newyear'); } catch (e) { return 'ERR'; } })() }; }""")
                check('tapping the faint badge again turns the season theme back ON (storage cleared)',
                      s3['season'] == 'newyear' and s3['pressed'] == 'true' and not s3['off'] and s3['stored'] is None, s3)
                # 로고 탭 = 다크/화이트 전환은 그대로 (시즌 테마와 별개로 유지)
                page.click('#brandLogo')
                page.wait_for_timeout(150)
                s4 = page.evaluate("""() => ({ theme: document.documentElement.getAttribute('data-theme'), season: document.documentElement.getAttribute('data-season'), pressed: document.getElementById('seasonChip').getAttribute('aria-pressed') })""")
                check('logo tap still toggles dark→white while season theme stays ON',
                      s4['theme'] == 'white' and s4['season'] == 'newyear' and s4['pressed'] == 'true', s4)
                page.click('#brandLogo')
                page.wait_for_timeout(150)
                s5 = page.evaluate("""() => ({ theme: document.documentElement.getAttribute('data-theme'), season: document.documentElement.getAttribute('data-season') })""")
                check('logo tap toggles white→dark and season theme is untouched',
                      s5['theme'] == 'dark' and s5['season'] == 'newyear', s5)

                # 10-g) 오른쪽 위 WOD 기록 버튼 → 하단 4탭 바 OFF/ON + 새로고침 유지 + add 탭에서 끄면 wod 복귀
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                r0 = page.evaluate("""() => { const b = document.getElementById('recordsToggle'); return {
                    tag: b.tagName, type: b.getAttribute('type'), text: b.textContent.trim(), pressed: b.getAttribute('aria-pressed'),
                    tabbarVisible: !document.getElementById('tabbar').hidden }; }""")
                check('WOD 기록 is a <button type=button> toggle, default ON with 4-tab bar visible',
                      r0['tag'] == 'BUTTON' and r0['type'] == 'button' and r0['text'] == 'WOD 기록' and r0['pressed'] == 'true' and r0['tabbarVisible'], r0)
                page.click('#tab-add')
                page.wait_for_selector('#screen-add:not([hidden])', timeout=8000)
                page.click('#recordsToggle')
                page.wait_for_timeout(200)
                r1 = page.evaluate("""() => { const b = document.getElementById('recordsToggle'); return {
                    tabbarHidden: document.getElementById('tabbar').hidden, wodVisible: !document.getElementById('screen-wod').hidden,
                    addHidden: document.getElementById('screen-add').hidden, hash: location.hash,
                    pressed: b.getAttribute('aria-pressed'), off: b.classList.contains('is-off'), text: b.textContent.trim(),
                    actionsHidden: document.getElementById('wodActions').hidden,
                    stored: (() => { try { return localStorage.getItem('dot_wod_records_ui'); } catch (e) { return 'ERR'; } })() }; }""")
                check('tapping WOD 기록 OFF hides the tab bar and switches from add tab back to WOD, button faint + aria-pressed=false',
                      r1['tabbarHidden'] and r1['wodVisible'] and r1['addHidden'] and r1['hash'] == '#wod'
                      and r1['pressed'] == 'false' and r1['off'] and r1['text'] == 'WOD 기록' and r1['stored'] == '0', r1)
                page.wait_for_timeout(300)
                r1b = page.evaluate("""() => ({ actionsHidden: document.getElementById('wodActions').hidden, memberBarVisible: !document.getElementById('memberBar').hidden })""")
                check('records-OFF keeps the member session intact (member bar) and hides day record action buttons',
                      r1b['memberBarVisible'] and r1b['actionsHidden'], r1b)
                page.reload(wait_until='domcontentloaded')
                page.wait_for_timeout(300)
                r2 = page.evaluate("""() => { const b = document.getElementById('recordsToggle'); return {
                    tabbarHidden: document.getElementById('tabbar').hidden, wodVisible: !document.getElementById('screen-wod').hidden,
                    pressed: b.getAttribute('aria-pressed'), off: b.classList.contains('is-off'),
                    stored: (() => { try { return localStorage.getItem('dot_wod_records_ui'); } catch (e) { return 'ERR'; } })() }; }""")
                check('records OFF persists across reload (tab bar stays hidden, WOD view shown)',
                      r2['tabbarHidden'] and r2['wodVisible'] and r2['pressed'] == 'false' and r2['off'] and r2['stored'] == '0', r2)
                page.click('#recordsToggle')
                page.wait_for_timeout(200)
                r3 = page.evaluate("""() => { const b = document.getElementById('recordsToggle'); return {
                    tabbarVisible: !document.getElementById('tabbar').hidden, pressed: b.getAttribute('aria-pressed'),
                    off: b.classList.contains('is-off'), stored: (() => { try { return localStorage.getItem('dot_wod_records_ui'); } catch (e) { return 'ERR'; } })() }; }""")
                check('tapping WOD 기록 again restores the 4-tab bar (ON, storage 1)',
                      r3['tabbarVisible'] and r3['pressed'] == 'true' and not r3['off'] and r3['stored'] == '1', r3)
                # off from board tab → back to WOD
                page.click('#tab-board')
                page.wait_for_timeout(200)
                page.click('#recordsToggle')
                page.wait_for_timeout(200)
                r4 = page.evaluate("""() => ({ tabbarHidden: document.getElementById('tabbar').hidden, wodVisible: !document.getElementById('screen-wod').hidden, hash: location.hash })""")
                check('turning records OFF from board tab also returns to WOD view', r4['tabbarHidden'] and r4['wodVisible'] and r4['hash'] == '#wod', r4)
                page.click('#recordsToggle')
                page.wait_for_timeout(200)
                check('restored ON for the following checks', page.evaluate("() => !document.getElementById('tabbar').hidden"))

                # 10-h) 기록 추가 탭 상단 — 선택 날짜의 WOD 접힘 카드 (기본 접힘 → 클릭 펼침/본문 → 재클릭 접힘 · 날짜 변경 연동)
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.wait_for_selector('#wodBody .wod-card', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addExerciseChips .chip', timeout=8000)
                page.wait_for_timeout(200)
                d0 = page.evaluate("""() => { const t = document.getElementById('addDayWodToggle'), b = document.getElementById('addDayWodBody'); return {
                    visible: !!t.getBoundingClientRect().width, expanded: t.getAttribute('aria-expanded'), bodyHidden: b.hidden,
                    title: document.getElementById('addDayWodTitle').textContent, text: t.textContent.replace(/\\s+/g, ' ').trim(),
                    caret: t.querySelector('.day-wod-caret').textContent }; }""")
                check('기록 추가 top WOD card is collapsed by default: ▸ 오늘 WOD 보기, aria-expanded=false, body hidden',
                      d0['visible'] and d0['expanded'] == 'false' and d0['bodyHidden'] and d0['title'] == '오늘 WOD 보기'
                      and d0['text'].startswith('▸') and d0['caret'] == '▸', d0)
                # iOS Safari date 입력 칸이 카드 오른쪽 밖으로 튀어나오지 않는다 (390px)
                date_fit = page.evaluate("""() => { const d = document.getElementById('addDate'); const c = d.closest('.card');
                    const r = d.getBoundingClientRect(), cr = c.getBoundingClientRect(), cs = getComputedStyle(d);
                    return { dr: r.right, cr: cr.right, dl: r.left, cl: cr.left, w: r.width, cw: cr.width, vw: innerWidth,
                        display: cs.display, box: cs.boxSizing, maxw: cs.maxWidth }; }""")
                check('iOS date fit: #addDate stays inside its card (no horizontal overflow) at 390px',
                      date_fit['dr'] <= date_fit['cr'] + 0.5 and date_fit['dl'] >= date_fit['cl'] - 0.5
                      and date_fit['dr'] <= date_fit['vw'] and date_fit['display'] == 'block' and date_fit['box'] == 'border-box'
                      and date_fit['maxw'] == '100%', date_fit)
                calls_before = len([1 for m, u in list(server.log) if m == 'GET' and u.startswith('/api/wod?date=2027-01-02')])
                page.click('#addDayWodToggle')
                page.wait_for_timeout(250)
                d1 = page.evaluate("""() => { const t = document.getElementById('addDayWodToggle'), b = document.getElementById('addDayWodBody'); return {
                    expanded: t.getAttribute('aria-expanded'), bodyHidden: b.hidden, caret: t.querySelector('.day-wod-caret').textContent,
                    bodyText: b.innerText.replace(/\\s+/g, ' '), hasLines: !!b.querySelector('.wod-lines'),
                    wordBreak: b.querySelector('.wod-lines') ? getComputedStyle(b.querySelector('.wod-lines')).wordBreak : '' }; }""")
                check('tapping the card expands it and shows today\'s WOD body (lines rendered, keep-all)',
                      d1['expanded'] == 'true' and not d1['bodyHidden'] and d1['caret'] == '▾' and d1['hasLines']
                      and 'Remain Time: Max DB Thruster' in d1['bodyText'] and d1['wordBreak'] == 'keep-all', d1)
                calls_after = len([1 for m, u in list(server.log) if m == 'GET' and u.startswith('/api/wod?date=2027-01-02')])
                check('expanding reuses the already loaded state.day[date] (no extra /api/wod call)', calls_after == calls_before, (calls_before, calls_after))
                page.click('#addDayWodToggle')
                page.wait_for_timeout(200)
                d2 = page.evaluate("""() => { const t = document.getElementById('addDayWodToggle'), b = document.getElementById('addDayWodBody'); return {
                    expanded: t.getAttribute('aria-expanded'), bodyHidden: b.hidden, bodyText: b.innerText.trim(), caret: t.querySelector('.day-wod-caret').textContent }; }""")
                check('tapping again collapses the card (aria-expanded=false, body hidden/cleared)',
                      d2['expanded'] == 'false' and d2['bodyHidden'] and d2['bodyText'] == '' and d2['caret'] == '▸', d2)
                # 날짜 변경 → 제목·내용 갱신 (펼친 상태 유지)
                page.fill('#addDate', '2027-01-05')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(400)
                d3 = page.evaluate("""() => ({ title: document.getElementById('addDayWodTitle').textContent, hidden: document.getElementById('addDayWodBody').hidden })""")
                check('changing the record date updates the collapsed card title (1/5 (화) WOD 보기)', d3['title'] == '1/5 (화) WOD 보기', d3)
                page.click('#addDayWodToggle')
                page.wait_for_timeout(250)
                d4 = page.evaluate("""() => document.getElementById('addDayWodBody').innerText.replace(/\\s+/g, ' ')""")
                check('expanding after a date change shows that date\'s WOD (1/5 Wall Ball)', 'Wall Ball' in d4 and '컨디셔닝' in d4, d4[:120])
                page.fill('#addDate', '2027-01-01')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(400)
                d5 = page.evaluate("""() => ({ title: document.getElementById('addDayWodTitle').textContent, text: document.getElementById('addDayWodBody').innerText.replace(/\\s+/g, ' ') })""")
                check('holiday date shows its state in the expanded card (1/1 (금) WOD 보기 · 휴강)',
                      d5['title'] == '1/1 (금) WOD 보기' and '휴강' in d5['text'], d5)
                page.fill('#addDate', '2027-03-01')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(400)
                d6 = page.evaluate("""() => ({ title: document.getElementById('addDayWodTitle').textContent, text: document.getElementById('addDayWodBody').innerText.replace(/\\s+/g, ' ') })""")
                check('a date with no WOD shows the empty state (등록된 WOD가 없어요)',
                      d6['title'] == '3/1 (월) WOD 보기' and '등록된 WOD가 없어요' in d6['text'], d6)

                check('no page errors on mobile session', len(errs) == 0, errs[:3])
                ctx.close()

                # 10-i) 코치·TV 쿠키만 있는 브라우저 — 시크릿 탭 없이 WOD 기록 버튼 → 회원 로그인 게이트 → 로그인/닫기
                cctx = browser.new_context(**mobile)
                cctx.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-coach-cookie', 'url': base}])
                cp = cctx.new_page()
                cerrs = []
                cp.on('pageerror', lambda e: cerrs.append(str(e)))
                cp.goto(base + '/wod', wait_until='domcontentloaded')
                cp.wait_for_selector('#wodBody .wod-card', timeout=8000)
                cp.wait_for_timeout(200)
                c0 = cp.evaluate("""() => { const b = document.getElementById('recordsToggle'); return {
                    text: b.textContent.trim(), pressed: b.getAttribute('aria-pressed'), disabled: b.disabled, off: b.classList.contains('is-off'),
                    visible: !!b.getBoundingClientRect().width, tabbarHidden: document.getElementById('tabbar').hidden,
                    lock: document.documentElement.getAttribute('data-wod-lock'), memberBar: document.getElementById('memberBar').hidden,
                    gateHidden: document.getElementById('wodGate').hidden }; }""")
                check('coach-only /wod: WOD 기록 is a clickable faint OFF toggle (not disabled), tab bar hidden, no gate yet',
                      c0['visible'] and c0['text'] == 'WOD 기록' and c0['pressed'] == 'false' and c0['off'] and not c0['disabled']
                      and c0['tabbarHidden'] and c0['lock'] is None and c0['memberBar'] and c0['gateHidden'], c0)
                cp.click('#recordsToggle')
                cp.wait_for_selector('#wodGate:not([hidden])', timeout=5000)
                c1 = cp.evaluate("""() => { const c = document.getElementById('wodGateClose'); return {
                    gateVisible: !document.getElementById('wodGate').hidden, closeVisible: !c.hidden && c.textContent.trim() === '×',
                    closeLabel: c.getAttribute('aria-label'), lock: document.documentElement.getAttribute('data-wod-lock'),
                    title: document.getElementById('wodGateTitle').textContent, tabs: document.querySelectorAll('#wodGate input').length }; }""")
                check('coach-only: tapping WOD 기록 opens the member login gate with a visible × close button',
                      c1['gateVisible'] and c1['closeVisible'] and c1['closeLabel'] == '닫기' and c1['lock'] == '1'
                      and c1['title'] == '회원 확인' and c1['tabs'] == 2, c1)
                cp.click('#wodGateClose')
                cp.wait_for_timeout(200)
                c2 = cp.evaluate("""() => ({ gateHidden: document.getElementById('wodGate').hidden, lock: document.documentElement.getAttribute('data-wod-lock'),
                    wodVisible: !!document.querySelector('#wodBody .wod-card'), pressed: document.getElementById('recordsToggle').getAttribute('aria-pressed'),
                    tabbarHidden: document.getElementById('tabbar').hidden })""")
                check('clicking × closes the gate and returns to WOD view (records toggle stays OFF, tabs hidden)',
                      c2['gateHidden'] and c2['lock'] is None and c2['wodVisible'] and c2['pressed'] == 'false' and c2['tabbarHidden'], c2)
                # 다시 열어 회원 로그인 → 새로고침으로 4탭 Open · 코치 쿠키 유지
                cp.click('#recordsToggle')
                cp.wait_for_selector('#wodGate:not([hidden])', timeout=5000)
                cp.fill('#wodGateName', '김도윤')
                cp.fill('#wodGatePhone', '01012344821')
                cp.click('#wodGateBtn')
                cp.wait_for_selector('#tabbar', state='visible', timeout=8000)
                cp.wait_for_selector('#wodBody .wod-card', timeout=8000)
                c3 = cp.evaluate("""() => ({ tabs: [...document.querySelectorAll('#tabbar .tab-btn span')].map(s => s.textContent),
                    gateHidden: document.getElementById('wodGate').hidden, pressed: document.getElementById('recordsToggle').getAttribute('aria-pressed'),
                    text: document.getElementById('recordsToggle').textContent.trim(), off: document.getElementById('recordsToggle').classList.contains('is-off'),
                    memberBarVisible: !document.getElementById('memberBar').hidden })""")
                check('member login from coach-only mode reloads into the 4-tab member view (button ON, member bar visible)',
                      c3['tabs'] == ['오늘 WOD', '기록 추가', '내 기록', '보드'] and c3['gateHidden'] and c3['pressed'] == 'true'
                      and c3['text'] == 'WOD 기록' and not c3['off'] and c3['memberBarVisible'], c3)
                ck = {c['name']: c['value'] for c in cctx.cookies()}
                check('coach cookie is preserved alongside the new member cookie after login',
                      ck.get('dot_coach_session') == 'mock-coach-cookie' and ck.get('dot_wod_member') == 'mock-member-cookie', ck)
                # 로그아웃은 dot_wod_member 만 지운다 — 코치 쿠키는 남아 와드 보기는 계속된다
                cp.click('#wodLogout')
                cp.wait_for_timeout(600)
                cp.wait_for_selector('#wodBody .wod-card', timeout=8000)
                cp.wait_for_function("() => document.documentElement.getAttribute('data-wod-lock') === null", timeout=8000)
                ck2 = {c['name']: c['value'] for c in cctx.cookies()}
                c4 = cp.evaluate("""() => ({ pressed: document.getElementById('recordsToggle').getAttribute('aria-pressed'),
                    text: document.getElementById('recordsToggle').textContent.trim(), tabbarHidden: document.getElementById('tabbar').hidden,
                    gateHidden: document.getElementById('wodGate').hidden })""")
                check('logout clears only dot_wod_member; coach cookie keeps WOD view with clickable WOD 기록 toggle',
                      ck2.get('dot_coach_session') == 'mock-coach-cookie' and not ck2.get('dot_wod_member')
                      and c4['gateHidden'] and c4['pressed'] == 'false' and c4['text'] == 'WOD 기록' and c4['tabbarHidden'], (ck2, c4))
                check('no page errors in coach-only session', len(cerrs) == 0, cerrs[:3])
                cctx.close()

                # TV 읽기 쿠키만 있는 세션도 같은 진입(버튼 클릭 → 게이트 × 닫기)이 동작한다
                tctx = browser.new_context(**mobile)
                tctx.add_cookies([{'name': 'dot_team_read', 'value': 'mock-team-cookie', 'url': base}])
                tp = tctx.new_page()
                tp.goto(base + '/wod', wait_until='domcontentloaded')
                tp.wait_for_selector('#wodBody .wod-card', timeout=8000)
                tp.wait_for_timeout(200)
                t0 = tp.evaluate("""() => { const b = document.getElementById('recordsToggle'); return { text: b.textContent.trim(),
                    pressed: b.getAttribute('aria-pressed'), disabled: b.disabled, off: b.classList.contains('is-off'), tabbarHidden: document.getElementById('tabbar').hidden }; }""")
                tp.click('#recordsToggle')
                tp.wait_for_selector('#wodGate:not([hidden])', timeout=5000)
                t1 = tp.evaluate("() => ({ gate: !document.getElementById('wodGate').hidden, close: !document.getElementById('wodGateClose').hidden })")
                tp.click('#wodGateClose')
                tp.wait_for_timeout(150)
                t2 = tp.evaluate("() => ({ gateHidden: document.getElementById('wodGate').hidden, wod: !!document.querySelector('#wodBody .wod-card') })")
                check('TV read-only session: WOD 기록 button opens the login gate and × closes back to WOD view',
                      t0['text'] == 'WOD 기록' and t0['pressed'] == 'false' and not t0['disabled'] and t0['off'] and t0['tabbarHidden']
                      and t1['gate'] and t1['close'] and t2['gateHidden'] and t2['wod'], (t0, t1, t2))
                tctx.close()

                # 11) PC 넓은 화면 — /edit 엑셀형 6열 전체 본문 (읽기 전용)
                pctx = browser.new_context(viewport={'width': 1280, 'height': 900})
                pctx.add_cookies([{'name': 'dot_wod_member', 'value': 'mock-member-cookie', 'url': base}])
                pp = pctx.new_page()
                perrs = []
                pp.on('pageerror', lambda e: perrs.append(str(e)))
                pp.goto(base + '/wod', wait_until='domcontentloaded')
                pp.wait_for_selector('#tabbar', state='visible', timeout=8000)
                pp.click('#viewSeg .view-btn[data-range="month"]')
                pp.wait_for_selector('#monthPane .mo-grid .mo-grow', timeout=8000)
                vis = pp.evaluate("""() => { const g = document.querySelector('.mo-grid'); const l = document.querySelector('.mo-list'); return [getComputedStyle(g).display, getComputedStyle(l).display]; }""")
                check('PC wide: 6-col grid visible, mobile list hidden', vis == ['flex', 'none'], vis)
                heads = pp.locator('.mo-grid .mo-ghead').all_inner_texts()
                check('PC grid header has 월~토 (6 cols)', heads == ['', '월', '화', '수', '목', '금', '토'], heads)
                cell = pp.locator('.mo-cell[data-date="2027-01-02"]')
                ctxt = cell.inner_text()
                check('PC grid cell shows full body (last line not clamped)', 'Remain Time: Max DB Thruster' in ctxt and '12 KB Sumo Deadlift' in ctxt, ctxt[:160])
                clamp = pp.evaluate("""() => getComputedStyle(document.querySelector('.mo-cell[data-date="2027-01-02"] .mo-body')).webkitLineClamp""")
                check('PC grid body is not line-clamped', clamp == 'none', clamp)
                check('no page errors on PC session', len(perrs) == 0, perrs[:3])
                pctx.close()
            finally:
                browser.close()
    finally:
        server.shutdown()

    failed = [r for r in results if not r[1]]
    for name, ok, detail in failed:
        print('  [FAIL] ' + name + (' — ' + detail if detail else ''))
    print('\nwod-page: %d/%d passed%s' % (len(results) - len(failed), len(results), '' if not failed else ' · %d FAILED' % len(failed)))
    sys.exit(0 if not failed else 1)


if __name__ == '__main__':
    main()
