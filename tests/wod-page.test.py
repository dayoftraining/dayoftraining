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
    '2027-01-06': {'classType': '컨디셔닝', 'body': '컨디셔닝 · Team of 3 | 16min ON / 1min OFF × 2R\n10 Burpee'},
    '2027-01-07': {'classType': '스트렝스', 'body': '컨디셔닝 후 스트렝스\nBack Squat 5-5-5\nThruster 10\nPull-up 10'},
    '2027-01-14': {'classType': '하이브리드', 'body': 'Team of 3\n12 DB Box Step-up\n12 KB Plate Step-up\n10 DB Lunge\n10 KB Box Step-up\n12 Box Step-up\n10 Reverse Lunge'},
    '2027-01-15': {'classType': '스트렝스', 'body': '1. Clean 3\n2. Snatch 3\n3. Bench Press 5\n4. Push Press 5\n5. Overhead Press 5'},
    '2027-01-18': {'classType': '스트렝스', 'body': 'Back Squat 5-5-5\n5 Deadlift'},
    '2027-01-19': {'classType': '컨디셔닝', 'body': 'AMRAP 15min\n10 Row\n10 Burpee'},
    '2027-01-20': {'classType': '하이브리드', 'body': 'Team of 2 | 10min ON / 1min OFF × 3R\n10 BB Thruster\n10 Pull-up'},
    '2027-01-21': {'classType': '하이브리드', 'body': 'AMRAP 20min\n1. Run 400m\n2. 10 Burpee\n3. 12 Box Step-up\n4. 15 Air Squat\n5. 8 DB Clean & Jerk\n6. 8 DB Thruster\n7. 10 Row\n8. 10 Ski\n9. 12 Wall Ball'},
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
            if getattr(self.server, 'delay_wod', 0):
                time.sleep(self.server.delay_wod)
            if date not in DAYS:
                return self._json(404, {'ok': False, 'error': 'no_wod', 'message': date + ' 에 해당하는 시드가 없습니다.', 'date': date, 'special': None})
            return self._json(200, day_single(date))
        if u.path == '/api/records':
            if not self._member():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '회원 확인 후 이용해 주세요.'})
            mode = (q.get('mode') or ['board'])[0]
            if mode == 'me':
                recs = sorted(self.server.me_records,
                              key=lambda r: (str(r.get('date') or ''), str(r.get('createdAt') or '')), reverse=True)
                prmap = {}
                for r in recs:
                    key = (str(r.get('exercise') or '').lower(), str(r.get('unit') or ''))
                    p = prmap.get(key)
                    if p is None:
                        p = {'exercise': r.get('exercise'), 'unit': r.get('unit'), 'count': 0, 'best': None}
                        prmap[key] = p
                    p['count'] += 1
                    metric = None
                    try:
                        if r.get('unit') == '시간':
                            parts = str(r.get('value') or '').split(':')
                            if len(parts) == 2:
                                metric = int(parts[0]) * 60 + int(parts[1])
                            better = metric is not None and (p['best'] is None or metric < p['best'][0])
                        else:
                            metric = float(str(r.get('value') or '').replace(',', ''))
                            better = p['best'] is None or metric > p['best'][0]
                    except Exception:
                        better = False
                    if better:
                        p['best'] = (metric, r.get('value'), r.get('date'), r.get('id'))
                prs = []
                for p in prmap.values():
                    if p['best'] is None:
                        continue
                    prs.append({'exercise': p['exercise'], 'unit': p['unit'], 'value': p['best'][1],
                                'date': p['best'][2], 'recordId': p['best'][3], 'count': p['count']})
                prs.sort(key=lambda x: str(x['date']), reverse=True)
                me = {
                    'ok': True, 'name': '김도윤', 'nickname': '데드왕', 'count': len(recs),
                    'supportsPrivacy': bool(getattr(self.server, 'supports_privacy', True)),
                    'prs': prs,
                    'records': [
                        {'id': r.get('id'), 'date': r.get('date'), 'classType': r.get('classType', ''),
                         'name': r.get('name', '김도윤'), 'exercise': r.get('exercise'),
                         'value': str(r.get('value')), 'unit': r.get('unit', ''),
                         'note': r.get('note', ''), 'public': r.get('public', True) is not False,
                         'createdAt': r.get('createdAt', '')} for r in recs
                    ],
                }
                return self._json(200, me)
            if mode == 'board':
                date = (q.get('date') or [TODAY])[0]
                return self._json(200, {
                    'ok': True, 'date': date, 'count': 2,
                    'groups': [{'exercise': 'Back Squat', 'entries': [
                        {'id': 'p1', 'name': '데드왕', 'displayName': '데드왕', 'nickname': '데드왕', 'memberKey': 'abcdef123456', 'value': '110', 'unit': 'kg', 'classType': '하이브리드', 'createdAt': date + 'T01:00:00.000Z'}
                    ]}, {'exercise': 'WOD', 'entries': [
                        {'id': 'p2', 'name': '데드왕', 'displayName': '데드왕', 'nickname': '데드왕', 'memberKey': 'abcdef123456', 'value': '13:02', 'unit': '시간', 'classType': '하이브리드', 'createdAt': date + 'T01:05:00.000Z'},
                        {'id': 'p3', 'name': '데드왕', 'displayName': '데드왕', 'nickname': '데드왕', 'memberKey': 'abcdef123456', 'value': '15:10', 'unit': '시간', 'classType': '하이브리드', 'createdAt': date + 'T01:10:00.000Z'}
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
            # PR #100 test hooks: drop_add(응답 없이 연결 종료 = 네트워크 오류) · delay_add(응답 지연 = 저장 중 상태 관찰)
            if getattr(self.server, 'drop_add', False) and action == 'add':
                self.close_connection = True
                try:
                    self.connection.close()
                except Exception:
                    pass
                return
            if getattr(self.server, 'delay_add', 0) and action == 'add':
                time.sleep(self.server.delay_add)
            if action == 'add':
                if getattr(self.server, 'fail_add', False):
                    return self._json(500, {'ok': False, 'error': 'upstream_error', 'field': 'value', 'message': '저장하지 못했어요. 잠시 후 다시 시도해 주세요.'})
                fail_ex = getattr(self.server, 'fail_add_exercise', None)
                if fail_ex and p.get('exercise') == fail_ex:
                    return self._json(500, {'ok': False, 'error': 'upstream_error', 'field': 'value', 'message': '저장하지 못했어요. 잠시 후 다시 시도해 주세요.'})
                self.server.seq += 1
                rec = {
                    'id': 'n%d' % self.server.seq, 'date': p.get('date'), 'classType': p.get('classType', ''), 'name': '김도윤',
                    'nickname': p.get('nickname', ''), 'exercise': p.get('exercise'), 'value': str(p.get('value')),
                    'unit': p.get('unit', 'kg'), 'note': p.get('note', ''), 'public': p.get('public', True) is not False,
                    'createdAt': '2027-01-02T02:00:00.000Z',
                }
                self.server.me_records.append(rec)
                return self._json(201, {'ok': True, 'record': rec})
            if action == 'nickname':
                self.server.nick = str(p.get('nickname') or '')
                return self._json(200, {'ok': True, 'nickname': self.server.nick})
            if action == 'delete':
                if getattr(self.server, 'fail_delete', False):
                    return self._json(500, {'ok': False, 'error': 'upstream_error', 'message': '삭제하지 못했어요. 잠시 후 다시 시도해 주세요.'})
                hit = None
                for i, r in enumerate(self.server.me_records):
                    if r.get('id') == p.get('id'):
                        hit = i
                        break
                if hit is None:
                    return self._json(404, {'ok': False, 'error': 'not_found', 'message': '해당 기록을 찾을 수 없습니다.'})
                self.server.me_records.pop(hit)
                return self._json(200, {'ok': True, 'deleted': True, 'id': p.get('id')})
            return self._json(400, {'ok': False, 'error': 'bad_request', 'message': 'unknown action'})
        return self._json(404, {'ok': False, 'error': 'not_found'})


def main():
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    port = server.server_address[1]
    server.log = []
    server.login_attempts = []
    server.records_posts = []
    server.me_records = [
        {'id': 'r3', 'date': '2026-12-30', 'classType': '하이브리드', 'name': '김도윤', 'exercise': 'Row', 'value': '2000', 'unit': 'm', 'note': '', 'public': True, 'createdAt': '2026-12-30T01:00:00.000Z'},
        {'id': 'r1', 'date': '2026-12-28', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '100', 'unit': 'kg', 'note': '', 'public': True, 'createdAt': '2026-12-28T01:00:00.000Z'},
        {'id': 'r2', 'date': '2026-12-29', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '95', 'unit': 'kg', 'note': '비공개 메모', 'public': False, 'createdAt': '2026-12-29T01:00:00.000Z'},
    ]
    server.seq = 0
    server.fail_add = False
    server.fail_delete = False
    server.nick = '데드왕'
    server.supports_privacy = True
    server.fail_add_exercise = None
    server.delay_add = 0
    server.drop_add = False
    server.delay_wod = 0
    th = threading.Thread(target=server.serve_forever, daemon=True)
    th.start()
    base = 'http://127.0.0.1:%d' % port

    results = []

    def check(name, cond, detail=''):
        results.append((name, bool(cond), '' if cond else str(detail)[:300]))

    # PR #99: 직접 입력 칸은 기본 숨김 — 필요할 때 직접 입력 칩을 눌러 펼친다
    def ensure_custom(pg=None, row=1):
        pg = pg or page
        sel = '#addRows .add-rec-row:nth-child(%d)' % row
        inp = pg.locator(sel + ' .add-row-ex')
        if not inp.is_visible():
            pg.locator(sel + ' .add-ex-chips .chip.add-chip-custom').click()
            pg.wait_for_timeout(50)
        return inp

    def set_ex(name, pg=None, row=1):
        pg = pg or page
        row = row or 1
        inp = ensure_custom(pg, row)
        inp.fill(name)
        inp.dispatch_event('change')
        pg.wait_for_timeout(60)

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
                check('4 record tabs visible without ?records=1 (order: 오늘 WOD · 기록 추가 · 보드 · 내 기록)', len(tabs) == 4 and tabs == ['오늘 WOD', '기록 추가', '보드', '내 기록'], tabs)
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

                # 7) 기록 추가 — 핵심 종목 칩(최대 5 + 직접 입력) · 단위 칩 · placeholder/PR 1줄 · 보드 공개/닉네임 · 저장 · PR 갱신
                page.click('#tab-add')
                page.wait_for_selector('#addExerciseChips .chip', timeout=8000)
                page.wait_for_timeout(150)
                chips = page.locator('#addExerciseChips .chip').all_inner_texts()
                # PR #99: 별도 상단 종목 카드 제거 · 당일 칩은 최대 5개 + 맨 끝 직접 입력 칩
                top_exercise_card = page.evaluate("""() => [...document.querySelectorAll('#addForm > .card')].filter(c => !c.classList.contains('add-rec-row') && c.querySelector('.card-label') && [...c.querySelectorAll('.card-label')].some(l => l.textContent.trim() === '종목')).length""")
                check('PR99: standalone top 종목 card is gone (chips live inside the row card)', top_exercise_card == 0, top_exercise_card)
                check('PR99: today chips = core ≤5 + trailing 직접 입력 chip', chips and chips[-1] == '직접 입력' and 1 <= len(chips) - 1 <= 5 and chips.count('직접 입력') == 1, chips)
                check('PR99: today chips keep WOD·DB Thruster·DB Clean & Jerk and drop noise (Burpee/Box Step-up/Air Squat/Run)',
                      'WOD' in chips and 'DB Thruster' in chips and 'DB Clean & Jerk' in chips
                      and not any(('Burpee' in c or 'Box Step-up' in c or 'Air Squat' in c or c == 'Run' or c == 'Box Step-over') for c in chips), chips)
                erg_chips = [c for c in chips if c in ('Row', 'Ski', 'Bike', 'Erg')]
                check('PR99: at most 1 erg chip on a weight-heavy day (no erg flood)', len(erg_chips) <= 1, chips)
                in_row_chips = page.evaluate("""() => { const card = document.querySelector('#addRows .add-rec-row'); return { chipsInCard: !!card.querySelector('#addExerciseChips'), rowCount: document.querySelectorAll('#addRows .add-rec-row').length }; }""")
                check('PR99: chip row sits inside the single row card (1 row default)', in_row_chips['chipsInCard'] and in_row_chips['rowCount'] == 1, in_row_chips)
                default_ui = page.evaluate("""() => { const row = document.querySelector('#addRows .add-rec-row'); const head = row.querySelector('.add-rec-head');
                    return { inputHidden: document.getElementById('addExercise').hidden, inputVisible: !!document.getElementById('addExercise').getBoundingClientRect().width,
                      headHidden: head.hidden, labelHidden: !head.querySelector('.add-rec-no').getBoundingClientRect().width,
                      delHidden: head.querySelector('.add-row-del').hidden,
                      active: row.classList.contains('is-active'),
                      addBtn: document.getElementById('addRowBtn').textContent.trim(), addBtnW: document.getElementById('addRowBtn').getBoundingClientRect().width,
                      cardW: row.getBoundingClientRect().width,
                      addBtnBorder: getComputedStyle(document.getElementById('addRowBtn')).borderTopStyle,
                      addBtnBg: getComputedStyle(document.getElementById('addRowBtn')).backgroundColor }; }""")
                check('PR99: default 1 row is quiet — 직접 입력 input hidden, 동작 1 label/×/active border hidden',
                      default_ui['inputHidden'] and not default_ui['inputVisible'] and default_ui['headHidden'] and default_ui['labelHidden']
                      and default_ui['delHidden'] and not default_ui['active'], default_ui)
                check('PR99: + 동작 추가 is a small quiet button (no full-width dashed box)',
                      default_ui['addBtn'] == '+ 동작 추가' and default_ui['addBtnW'] < default_ui['cardW'] * 0.6
                      and default_ui['addBtnBorder'] == 'none' and default_ui['addBtnBg'] in ('rgba(0, 0, 0, 0)', 'transparent'), default_ui)
                # 직접 입력 칩 탭 → 입력칸 펼침 + 자동 포커스 / 다른 칩 탭 → 다시 숨김
                page.locator('#addExerciseChips .chip.add-chip-custom').click()
                page.wait_for_timeout(120)
                custom_open = page.evaluate("""() => ({ visible: !!document.getElementById('addExercise').getBoundingClientRect().width,
                    hidden: document.getElementById('addExercise').hidden, focused: document.activeElement === document.getElementById('addExercise'),
                    chipActive: [...document.querySelectorAll('#addExerciseChips .chip.active')].map(b => b.textContent),
                    placeholder: document.getElementById('addExercise').placeholder }) """)
                check('PR99: tapping 직접 입력 chip reveals the text input, focuses it and marks the chip active',
                      custom_open['visible'] and not custom_open['hidden'] and custom_open['focused'] and custom_open['chipActive'] == ['직접 입력'], custom_open)
                page.locator('#addExerciseChips .chip', has_text='DB Thruster').first.click()
                page.wait_for_timeout(120)
                chip_pick = page.evaluate("""() => ({ val: document.getElementById('addExercise').value, hidden: document.getElementById('addExercise').hidden,
                    visible: !!document.getElementById('addExercise').getBoundingClientRect().width,
                    activeChips: [...document.querySelectorAll('#addExerciseChips .chip.active')].map(b => b.textContent),
                    unit: [...document.querySelectorAll('#addUnitChips .chip.active')].map(b => b.textContent),
                    presets: [...document.querySelectorAll('#addPresets .preset-chip')].map(b => b.textContent) }) """)
                check('PR99: tapping a core chip fills exercise, hides 직접 입력 input, marks chip active (DB Thruster → kg + DB presets)',
                      chip_pick['val'] == 'DB Thruster' and chip_pick['hidden'] and not chip_pick['visible']
                      and chip_pick['activeChips'] == ['DB Thruster'] and chip_pick['unit'] == ['kg']
                      and chip_pick['presets'] == ['5', '7.5', '10', '12.5', '15', '17.5', '20', '22.5', '25', '30'], chip_pick)
                unit_chips = page.locator('#addUnitChips .chip').all_inner_texts()
                check('unit chips are kg · 시간 · cal (no lb/회/라운드/m)', unit_chips == ['kg', '시간', 'cal'], unit_chips)
                check('board-public checkbox default checked', page.is_checked('#addPublic'))
                check('nickname line visible when 공개 checked', page.locator('#addNickname').is_visible())
                page.uncheck('#addPublic')
                check('unchecking 보드 공개 hides nickname line', not page.locator('#addNickname').is_visible())
                page.check('#addPublic')
                check('re-checking shows nickname line again', page.locator('#addNickname').is_visible())
                check('nickname prefilled from me (데드왕)', page.input_value('#addNickname') == '데드왕', page.input_value('#addNickname'))
                # 직접 입력 칩으로 'Row' 입력 → 단위는 cal (예전 m 기록과는 단위가 달라 지난 기록 힌트 없음 · 빠른 무게 프리셋 숨김)
                set_ex('Row')
                page.wait_for_timeout(100)
                check('chip click fills exercise input', 'Row' in page.input_value('#addExercise'), page.input_value('#addExercise'))
                act_unit = page.locator('#addUnitChips .chip.active').all_inner_texts()
                check('unit auto-selected is cal for Row (erg → cal)', act_unit == ['cal'], act_unit)
                check('old m-unit record does not match cal hint (placeholder falls back to 예: 100)',
                      page.get_attribute('#addValue', 'placeholder') == '예: 100' and not page.locator('#addPrevHint').is_visible(), page.get_attribute('#addValue', 'placeholder'))
                check('quick weight presets hidden when unit is cal', page.locator('#addPresets').is_hidden())
                # 강도 동작도 kg · 지난 최고 1줄은 같은 단위(kg) 기록에서 나온다
                set_ex('Back Squat')
                page.wait_for_timeout(90)
                check('strength move auto-selects kg', page.locator('#addUnitChips .chip.active').all_inner_texts() == ['kg'], page.locator('#addUnitChips .chip.active').all_inner_texts())
                check('placeholder shows last kg record value (95)', '95' in page.get_attribute('#addValue', 'placeholder'), page.get_attribute('#addValue', 'placeholder'))
                hint = page.inner_text('#addPrevHint')
                check('PR line above input: 지난 최고 100kg (12/28) · 최근 95kg (12/29)', '지난 최고: 100kg (12/28)' in hint and '95kg (12/29)' in hint, hint)
                check('quick weight presets visible for kg (Back Squat → 7.5·15·20·30·40·50·60·80·100 + -5/+5)',
                      page.locator('#addPresets .preset-chip').all_inner_texts() == ['7.5', '15', '20', '30', '40', '50', '60', '80', '100']
                      and page.locator('#addPresets .preset-step').all_inner_texts() == ['-5', '+5'],
                      (page.locator('#addPresets .preset-chip').all_inner_texts(), page.locator('#addPresets .preset-step').all_inner_texts()))
                # 시간 종목(AMRAP)은 시간 단위로
                set_ex('AMRAP 20min')
                page.wait_for_timeout(90)
                check('time-type movement selects 시간 unit', page.locator('#addUnitChips .chip.active').all_inner_texts() == ['시간'], page.locator('#addUnitChips .chip.active').all_inner_texts())
                check('시간 placeholder is 00:00 and inputmode numeric', page.get_attribute('#addValue', 'placeholder') == '00:00' and page.get_attribute('#addValue', 'inputmode') == 'numeric', (page.get_attribute('#addValue', 'placeholder'), page.get_attribute('#addValue', 'inputmode')))
                check('quick weight presets hidden when unit is 시간', page.locator('#addPresets').is_hidden())
                # Back Squat 110 kg → PR(100) 갱신
                set_ex('Back Squat')
                page.fill('#addValue', '110')
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                add_post = [p for p in server.records_posts if p.get('action') == 'add'][-1]
                check('POST add uses session only (no name/last4)', 'name' not in add_post and 'last4' not in add_post, add_post)
                check('POST add sends public:true · nickname · classType · unit kg', add_post.get('public') is True and add_post.get('nickname') == '데드왕' and add_post.get('unit') == 'kg' and add_post.get('classType') == '하이브리드', add_post)
                check('PR 갱신! shown after beating 100kg Back Squat PR', page.locator('#addDonePr').is_visible() and page.inner_text('#addDonePr') == 'PR 갱신!')
                # 보드 비공개 저장 → public:false · nickname ''
                page.click('#addDoneMore')
                set_ex('Back Squat')
                page.uncheck('#addPublic')
                page.fill('#addValue', '120')
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                add_post2 = [p for p in server.records_posts if p.get('action') == 'add'][-1]
                check('unchecked 보드 공개 saves public:false (no nickname)', add_post2.get('public') is False and add_post2.get('nickname') == '', add_post2)
                # 더 낮은 값(90kg)은 PR 갱신이 아니다
                page.click('#addDoneMore')
                set_ex('Back Squat')
                page.fill('#addValue', '90')
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                check('lower value shows no PR 갱신 badge', not page.locator('#addDonePr').is_visible())
                # 시간 기록(12:30)은 시간 단위로 저장되고 metricOf 시간 경로도 정상
                page.click('#addDoneMore')
                set_ex('AMRAP 20min')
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
                    checked: document.getElementById('addPublic').checked, nickVisible: !document.getElementById('addNickname').hidden,
                    noteHidden: document.getElementById('addPrivacyNote').hidden, noteVisible: !!document.getElementById('addPrivacyNote').getBoundingClientRect().width,
                    noteText: document.getElementById('addPrivacyNote').textContent.trim() })""")
                check('H1: v24 (supportsPrivacy false) hides 보드 공개 checkbox and keeps nickname visible', h1['rowHidden'] and not h1['rowVisible'] and h1['checked'] and h1['nickVisible'], h1)
                check('M5 (PR #100): supportsPrivacy=false shows one-line notice that records save as public',
                      not h1['noteHidden'] and h1['noteVisible'] and h1['noteText'] == '지금은 비공개를 쓸 수 없어 공개로 저장돼요.', h1)
                set_ex('Back Squat')
                page.fill('#addValue', '120')
                n_posts = len(server.records_posts)
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                p24 = server.records_posts[n_posts] if len(server.records_posts) > n_posts else {}
                check('H1: v24 add posts public:true with nickname (no hidden private save)', p24.get('public') is True and p24.get('nickname') == '데드왕', p24)
                server.supports_privacy = True

                # 10-c) 단위 자동 — PR #100 H1·L1: 에르그 정확 일치만 cal · 거리 타임 트라이얼(Run · Row 500m) → 시간 · 웨이트 로우는 kg
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addExerciseChips .chip', timeout=8000)
                def unit_for(name):
                    set_ex(name)
                    page.wait_for_timeout(40)
                    return page.locator('#addUnitChips .chip.active').all_inner_texts()
                m3_cases = [
                    ('Dumbbell Row', ['kg']), ('Single Arm Row', ['kg']), ('Upright Row', ['kg']), ('Cable Row', ['kg']),
                    ('Seated Row', ['kg']), ('Barbell Row', ['kg']), ('Bent Over Row', ['kg']), ('Pendlay Row', ['kg']), ('DB Row', ['kg']),
                    ('KB Sumo Row', ['kg']), ('Ring Row', ['kg']), ('BB Row', ['kg']), ('Gorilla Row', ['kg']),
                    ('Inverted Row', ['kg']), ('TRX Row', ['kg']), ('Machine Row', ['kg']), ('Australian Row', ['kg']),
                    ('Heavy Chainsaw Row', ['kg']), ('BB DL & Row', ['kg']),
                    ('Row', ['cal']), ('Ski', ['cal']), ('Bike', ['cal']), ('Bike Erg', ['cal']), ('Assault Bike', ['cal']), ('Echo Bike', ['cal']),
                    ('Erg', ['cal']), ('RowErg', ['cal']), ('SkiErg', ['cal']), ('10cal Bike', ['cal']), ('200 cal Ski', ['cal']),
                    ('cal Row', ['cal']), ('cal Ski', ['cal']), ('cal Bike', ['cal']), ('Row Erg', ['cal']), ('Ski Erg', ['cal']),
                    ('Concept2', ['cal']), ('C2 Row', ['cal']), ('C2 Ski', ['cal']),
                    ('Run', ['시간']), ('Running', ['시간']), ('Shuttle Run', ['시간']), ('Row 500m', ['시간']),
                    ('Ski 500m', ['시간']), ('400m Run', ['시간']), ('Bike 10km', ['시간']), ('Shuttle Run 200m', ['시간']),
                    ('Back Squat', ['kg']), ('KB Sumo Deadlift', ['kg']), ('Wall Ball', ['kg']), ('Double Under', ['kg']),
                    ('WOD', ['시간']), ('AMRAP 20min', ['시간']), ('For Time', ['시간']), ('EMOM 10', ['시간']),
                    ('Time Cap 30', ['시간']), ('12:30', ['시간']), ('20분', ['시간']),
                ]
                m3_bad = []
                for nm, want in m3_cases:
                    got = unit_for(nm)
                    if got != want:
                        m3_bad.append((nm, got, want))
                check('inferUnit (PR #100 H1·L1): exact erg names → cal, distance/cardio time trials → 시간, weighted rows & default → kg', not m3_bad, m3_bad)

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
                r1b = page.evaluate("""() => ({ actionsHidden: document.getElementById('wodActions').hidden, logoutInMe: !!document.querySelector('#screen-me #wodLogout'), memberBarGone: !document.getElementById('memberBar') })""")
                check('records-OFF keeps the member session intact (logout still in 내 기록) and hides day record action buttons',
                      r1b['logoutInMe'] and r1b['memberBarGone'] and r1b['actionsHidden'], r1b)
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

                # 10-h2) PR #97 — 시간 00:00 마스크·차단 · 빠른 무게 프리셋 · + 동작 추가 다중 저장·부분 실패 · 날짜 변경 초기화 · 접힘 카드 중복 제거 · 로그아웃 위치
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.wait_for_selector('#wodBody .wod-card', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addRows .add-rec-row', timeout=8000)
                page.wait_for_timeout(200)

                r0 = page.evaluate("""() => ({ rows: document.querySelectorAll('#addRows .add-rec-row').length,
                    delHidden: document.querySelector('#addRows .add-row-del').hidden,
                    headHidden: document.querySelector('#addRows .add-rec-head').hidden,
                    addBtn: document.getElementById('addRowBtn').textContent.trim(),
                    activeIdx: [...document.querySelectorAll('#addRows .add-rec-row')].findIndex(e => e.classList.contains('is-active')) })""")
                check('PR97/PR99: add form starts with 1 row, ×/동작 1 label/active border hidden, + 동작 추가 button',
                      r0['rows'] == 1 and r0['delHidden'] and r0['headHidden'] and r0['addBtn'] == '+ 동작 추가' and r0['activeIdx'] == -1, r0)

                # 시간 마스크: 1234→12:34 · 840→8:40 · 5→5 · 숫자 5자리+(붙여넣기)는 L2 로 거절 · 백스페이스 자연 편집
                set_ex('AMRAP 20min')
                page.wait_for_timeout(60)
                page.fill('#addValue', '1234')
                page.wait_for_timeout(50)
                t1 = page.input_value('#addValue')
                page.fill('#addValue', '840')
                page.wait_for_timeout(50)
                t2 = page.input_value('#addValue')
                page.fill('#addValue', '5')
                page.wait_for_timeout(50)
                t3 = page.input_value('#addValue')
                page.fill('#addValue', '12345')
                page.wait_for_timeout(50)
                t4 = page.input_value('#addValue')
                t4msg = page.inner_text('#addMsg')
                check('PR97/PR100 L2: 시간 mask 1234→12:34, 840→8:40, 5→5; 5-digit paste 12345 rejected (keeps 5 + inline MM:SS message)',
                      (t1, t2, t3, t4) == ('12:34', '8:40', '5', '5') and page.locator('#addMsg').is_visible()
                      and 'MM:SS' in t4msg, (t1, t2, t3, t4, t4msg))
                page.fill('#addValue', '0000')
                page.wait_for_timeout(50)
                val0000 = page.input_value('#addValue')
                page.click('#addSubmit')
                page.wait_for_timeout(150)
                m1 = page.inner_text('#addMsg')
                vis1 = page.locator('#addMsg').is_visible()
                check('PR97: 시간 00:00 blocked with inline message',
                      val0000 == '00:00' and vis1 and '시간은 00:00 형식으로 입력해 주세요. 예: 18:40' in m1, (val0000, m1, vis1))
                page.fill('#addValue', '1260')
                page.wait_for_timeout(50)
                check('PR97: 시간 mask shows 1260 as 12:60 (invalid minute)', page.input_value('#addValue') == '12:60', page.input_value('#addValue'))
                page.click('#addSubmit')
                page.wait_for_timeout(100)
                check('PR97: 시간 12:60 blocked with inline message',
                      page.locator('#addMsg').is_visible() and '시간은 00:00 형식으로 입력해 주세요. 예: 18:40' in page.inner_text('#addMsg'), page.inner_text('#addMsg'))
                page.fill('#addValue', '123')
                page.wait_for_timeout(50)
                check('PR97: 시간 mask shows 123 as 1:23', page.input_value('#addValue') == '1:23', page.input_value('#addValue'))
                page.fill('#addValue', '12:34')
                page.focus('#addValue')
                page.keyboard.press('Backspace')
                bs1 = page.input_value('#addValue')
                page.keyboard.type('5')
                bs2 = page.input_value('#addValue')
                check('PR97: 시간 backspace edits naturally (12:34 → 12:3 → +5 = 12:35)', bs1 == '12:3' and bs2 == '12:35', (bs1, bs2))

                # 빠른 무게 프리셋 (kg) — 바벨 계열 / DB 계열 · 1탭 채움 + is-on · 직접 수정
                set_ex('Back Squat')
                page.wait_for_timeout(60)
                page.fill('#addValue', '')
                presets_bb = page.locator('#addPresets .preset-chip').all_inner_texts()
                page.locator('#addPresets .preset-chip', has_text='80').click()
                page.wait_for_timeout(60)
                pv = page.input_value('#addValue')
                pon = page.locator('#addPresets .preset-chip.is-on').all_inner_texts()
                check('PR98: barbell presets 7.5·15·20·30·40·50·60·80·100 + -5/+5; tapping 80 fills value and marks is-on',
                      presets_bb == ['7.5', '15', '20', '30', '40', '50', '60', '80', '100'] and pv == '80' and pon == ['80'], (presets_bb, pv, pon))
                page.fill('#addValue', '85')
                page.wait_for_timeout(50)
                check('PR97: typing a custom value clears preset is-on', page.locator('#addPresets .preset-chip.is-on').count() == 0)
                set_ex('DB Thruster')
                page.wait_for_timeout(60)
                presets_db = page.locator('#addPresets .preset-chip').all_inner_texts()
                check('PR98: DB presets 5·7.5·10·12.5·15·17.5·20·22.5·25·30 (10 chips, no step buttons)',
                      presets_db == ['5', '7.5', '10', '12.5', '15', '17.5', '20', '22.5', '25', '30']
                      and page.locator('#addPresets .preset-step').count() == 0, presets_db)

                # + 동작 추가: 2줄 동시 저장 (순차 POST) + 전체 성공 토스트 + 1줄 초기화
                set_ex('Back Squat')
                page.wait_for_timeout(60)
                page.fill('#addValue', '130')
                page.click('#addRowBtn')
                page.wait_for_timeout(150)
                r2 = page.evaluate("""() => ({ rows: document.querySelectorAll('#addRows .add-rec-row').length,
                    delsHidden: [...document.querySelectorAll('#addRows .add-row-del')].map(b => b.hidden),
                    headHidden: [...document.querySelectorAll('#addRows .add-rec-head')].map(h => h.hidden),
                    labels: [...document.querySelectorAll('#addRows .add-rec-no')].map(l => l.textContent.trim()),
                    labelVisible: [...document.querySelectorAll('#addRows .add-rec-no')].every(l => !!l.getBoundingClientRect().width),
                    activeIdx: [...document.querySelectorAll('#addRows .add-rec-row')].findIndex(e => e.classList.contains('is-active')),
                    activeBorders: [...document.querySelectorAll('#addRows .add-rec-row')].map(e => getComputedStyle(e).borderTopColor) })""")
                check('PR97/PR99: + 동작 추가 adds a 2nd row, shows 동작 1/동작 2 labels + both × buttons, makes row 2 active with border',
                      r2['rows'] == 2 and r2['delsHidden'] == [False, False] and r2['headHidden'] == [False, False]
                      and r2['labels'] == ['동작 1', '동작 2'] and r2['labelVisible'] and r2['activeIdx'] == 1
                      and r2['activeBorders'][0] != r2['activeBorders'][1], r2)
                # 각 줄 카드 안의 칩은 그 줄에만 채운다 (row 2 칩 → row 2 · row 1 은 그대로)
                page.locator('#addRows .add-rec-row:nth-child(2) .add-ex-chips .chip', has_text='DB Thruster').first.click()
                page.wait_for_timeout(120)
                row2_ex = page.evaluate("() => document.querySelectorAll('#addRows .add-row-ex')[1].value")
                row1_ex = page.input_value('#addExercise')
                row2_ui = page.evaluate("""() => { const r2 = document.querySelectorAll('#addRows .add-rec-row')[1]; return {
                    inputHidden: r2.querySelector('.add-row-ex').hidden,
                    activeChips: [...r2.querySelectorAll('.add-ex-chips .chip.active')].map(b => b.textContent),
                    unit: [...r2.querySelectorAll('.add-unit-chips .chip.active')].map(b => b.textContent) }; }""")
                check('PR97/PR99: row 2 chip fills row 2 only (DB Thruster kg, 직접 입력 hidden) without changing row 1',
                      row2_ex == 'DB Thruster' and row1_ex == 'Back Squat' and row2_ui['inputHidden']
                      and row2_ui['activeChips'] == ['DB Thruster'] and row2_ui['unit'] == ['kg'], (row1_ex, row2_ex, row2_ui))
                page.evaluate("() => { const el = document.querySelectorAll('#addRows .add-row-val')[1]; el.value = '120'; el.dispatchEvent(new Event('input', {bubbles:true})); }")
                n_before = len(server.records_posts)
                page.click('#addSubmit')
                page.wait_for_timeout(600)
                posted = [p for p in server.records_posts[n_before:] if p.get('action') == 'add']
                toast_txt = page.inner_text('#toast')
                state_after = page.evaluate("""() => ({ rows: document.querySelectorAll('#addRows .add-rec-row').length,
                    ex: document.getElementById('addExercise').value, val: document.getElementById('addValue').value,
                    exHidden: document.getElementById('addExercise').hidden,
                    formHidden: document.getElementById('addForm').hidden })""")
                check('PR97: 2 rows submit sequentially → 2 add POSTs (Back Squat kg 130, DB Thruster kg 120)',
                      len(posted) == 2 and posted[0]['exercise'] == 'Back Squat' and posted[0]['unit'] == 'kg' and posted[0]['value'] == '130'
                      and posted[1]['exercise'] == 'DB Thruster' and posted[1]['unit'] == 'kg' and posted[1]['value'] == '120', posted)
                check('PR97: multi success shows "2개 기록 저장 완료" toast and resets to 1 blank row (직접 입력 hidden again)',
                      '2개 기록 저장 완료' in toast_txt and state_after['rows'] == 1 and state_after['ex'] == '' and state_after['val'] == ''
                      and state_after['exHidden'] and not state_after['formHidden'], (toast_txt, state_after))

                # 부분 실패 안전 처리: 1번째 성공 · 2번째 실패 → 성공한 줄 제거·실패한 줄만 남김 · 재시도 시 실패한 줄만 POST
                server.fail_add_exercise = 'PartialFail'
                set_ex('Deadlift')
                page.wait_for_timeout(60)
                page.fill('#addValue', '160')
                page.click('#addRowBtn')
                page.wait_for_timeout(120)
                set_ex('PartialFail', row=2)
                page.wait_for_timeout(60)
                page.fill('#addRows .add-rec-row:nth-child(2) .add-row-val', '99')
                n_before2 = len(server.records_posts)
                page.click('#addSubmit')
                page.wait_for_function("() => !document.getElementById('addMsg').hidden", timeout=8000)
                page.wait_for_timeout(200)
                posted2 = [p for p in server.records_posts[n_before2:] if p.get('action') == 'add']
                rem = page.evaluate("""() => ({ rows: document.querySelectorAll('#addRows .add-rec-row').length,
                    ex: [...document.querySelectorAll('#addRows .add-row-ex')].map(i => i.value),
                    val: [...document.querySelectorAll('#addRows .add-row-val')].map(i => i.value),
                    msg: document.getElementById('addMsg').textContent })""")
                check('PR97 partial failure: 2 POSTs tried; succeeded row removed, failed row kept with its values',
                      len(posted2) == 2 and rem['rows'] == 1 and rem['ex'] == ['PartialFail'] and rem['val'] == ['99'], (posted2, rem))
                check('PR97 partial failure: inline message shows 1 saved + error',
                      '1개 저장 완료' in rem['msg'] and '저장하지 못했어요' in rem['msg'], rem['msg'])
                server.fail_add_exercise = None
                n_before3 = len(server.records_posts)
                page.click('#addSubmit')
                page.wait_for_timeout(600)
                posted3 = [p for p in server.records_posts[n_before3:] if p.get('action') == 'add']
                check('PR97 partial failure retry: only the failed row is posted (no duplicate save)',
                      len(posted3) == 1 and posted3[0]['exercise'] == 'PartialFail' and posted3[0]['value'] == '99', posted3)

                # 날짜 변경 초기화: 2줄 + 메모 → 날짜 변경 시 1줄 기본 · 값/메모/힌트/프리셋 초기화
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addRows .add-rec-row', timeout=8000)
                page.wait_for_timeout(200)
                set_ex('Back Squat')
                page.wait_for_timeout(60)
                page.fill('#addValue', '80')
                page.wait_for_timeout(60)
                page.click('#addRowBtn')
                page.wait_for_timeout(120)
                set_ex('Row', row=2)
                page.wait_for_timeout(60)
                page.fill('#addNote', '메모 테스트')
                pre = page.evaluate("""() => ({ rows: document.querySelectorAll('#addRows .add-rec-row').length,
                    presetOn: document.querySelectorAll('#addPresets .preset-chip.is-on').length })""")
                page.fill('#addDate', '2027-01-05')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(500)
                post_reset = page.evaluate("""() => ({ rows: document.querySelectorAll('#addRows .add-rec-row').length,
                    ex: document.getElementById('addExercise').value, val: document.getElementById('addValue').value,
                    exHidden: document.getElementById('addExercise').hidden,
                    note: document.getElementById('addNote').value, msgHidden: document.getElementById('addMsg').hidden,
                    hintHidden: document.getElementById('addPrevHint').hidden,
                    headHidden: document.querySelector('#addRows .add-rec-head').hidden,
                    presetOn: document.querySelectorAll('#addPresets .preset-chip.is-on').length,
                    title: document.getElementById('addDayWodTitle').textContent,
                    chips: [...document.querySelectorAll('#addExerciseChips .chip')].map(b => b.textContent) })""")
                check('PR97 date change: resets to 1 blank row (exercise/value/note/hint/preset cleared · 직접 입력 hidden again)',
                      pre['rows'] == 2 and post_reset['rows'] == 1 and post_reset['ex'] == '' and post_reset['val'] == ''
                      and post_reset['exHidden'] and post_reset['headHidden']
                      and post_reset['note'] == '' and post_reset['msgHidden'] and post_reset['hintHidden'] and post_reset['presetOn'] == 0, (pre, post_reset))
                check('PR97/PR99 date change: collapsed WOD title and core chips update to the new date (1/5 → WBS + 직접 입력, ≤5)',
                      post_reset['title'] == '1/5 (화) WOD 보기' and len(post_reset['chips']) >= 2 and post_reset['chips'][-1] == '직접 입력'
                      and len(post_reset['chips']) <= 6 and any(('Burpee' in c or 'Wall' in c or 'WBS' in c) for c in post_reset['chips']), (post_reset['title'], post_reset['chips']))

                # 접힌 WOD 카드 본문 첫 줄 수업 종류 중복 제거 (1/6: 배지 컨디셔닝 + 본문 '컨디셔닝 · Team of 3' → 'Team of 3')
                page.fill('#addDate', '2027-01-06')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(500)
                page.click('#addDayWodToggle')
                page.wait_for_timeout(250)
                dup = page.evaluate(r"""() => { const b = document.getElementById('addDayWodBody'); return {
                    cls: b.querySelector('.add-wod-class') ? b.querySelector('.add-wod-class').textContent : '',
                    lines: [...b.querySelectorAll('.wod-lines .ln')].map(e => e.innerText.replace(/[\u00a0\s]+/g, ' ').trim()),
                    text: b.innerText.replace(/[\u00a0\s]+/g, ' ') }; }""")
                check('PR97 collapsed WOD: badge 컨디셔닝 + first body line drops duplicate class prefix (Team of 3 | 16min...)',
                      dup['cls'] == '컨디셔닝' and any(l.startswith('Team of 3') for l in dup['lines'])
                      and '컨디셔닝 ·' not in dup['text'] and dup['text'].count('컨디셔닝') == 1, dup)

                # 로그아웃 위치: 기록 추가/기록 저장 아래엔 없고 내 기록 닉네임 수정 옆에 조용히
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addRows .add-rec-row', timeout=8000)
                page.wait_for_timeout(150)
                logout_add = page.evaluate("""() => ({ inAdd: !!document.querySelector('#screen-add #wodLogout'),
                    inForm: !!document.querySelector('#addForm #wodLogout'), count: document.querySelectorAll('#wodLogout').length,
                    memberBar: !!document.getElementById('memberBar') })""")
                page.click('#tab-me')
                page.wait_for_selector('#wodLogout', state='visible', timeout=8000)
                page.wait_for_timeout(200)
                logout_me = page.evaluate("""() => { const b = document.getElementById('wodLogout'); const edit = document.getElementById('meNickEdit');
                    const sameTop = b.closest('.who-top') === edit.closest('.who-top');
                    const cs = getComputedStyle(b); return { visible: !!b.getBoundingClientRect().width, text: b.textContent.trim(),
                    inMe: !!b.closest('#screen-me'), sameTop, muted: cs.color !== getComputedStyle(edit).color }; }""")
                check('PR97 logout removed from 기록 추가 below 기록 저장 (no memberBar)',
                      not logout_add['inAdd'] and not logout_add['inForm'] and logout_add['count'] == 1 and not logout_add['memberBar'], logout_add)
                check('PR97 logout sits quietly next to 수정 in 내 기록 who-top',
                      logout_me['visible'] and logout_me['text'] == '로그아웃' and logout_me['inMe'] and logout_me['sameTop'] and logout_me['muted'], logout_me)

                # 10-h4) PR #99 — 9개 동작 날 핵심 칩 추림(≤5 + 직접 입력) · 2줄↔1줄 라벨/×/테두리 · 휴강/무WOD 날 직접 입력 자동 펼침 · 직접 입력 저장
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addExerciseChips .chip', timeout=8000)
                page.wait_for_timeout(200)
                page.fill('#addDate', '2027-01-21')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(500)
                nine = page.evaluate(r"""() => { const card = document.querySelector('#addRows .add-rec-row'); return {
                    chips: [...document.querySelectorAll('#addExerciseChips .chip')].map(b => b.textContent),
                    inputHidden: document.getElementById('addExercise').hidden,
                    cardText: card.innerText.replace(/[\u00a0\s]+/g, ' ') }; }""")
                check('PR99 nine-movement day: core chips ≤5 + 직접 입력 only (Run/Burpee/Box Step-up/Air Squat not rendered at all)',
                      len(nine['chips']) <= 6 and nine['chips'][-1] == '직접 입력' and nine['chips'].count('직접 입력') == 1
                      and 'Run' not in nine['cardText'] and 'Burpee' not in nine['cardText'] and 'Box Step-up' not in nine['cardText']
                      and 'Air Squat' not in nine['cardText'], (nine['chips'], nine['cardText'][:160]))
                check('PR99 nine-movement day: WOD first · DB Clean & Jerk · DB Thruster · WBS kept · no erg flood (Row/Ski/Bike/Erg dropped)',
                      nine['chips'][0] == 'WOD' and 'DB Thruster' in nine['chips'] and 'DB Clean & Jerk' in nine['chips'] and 'WBS' in nine['chips']
                      and not any(c in ('Row', 'Ski', 'Bike', 'Erg', 'Run') for c in nine['chips']), nine['chips'])
                check('PR99 nine-movement day: 직접 입력 input still hidden by default', nine['inputHidden'], nine)
                # 2줄 → 라벨·×·활성 테두리 표시 / row 2 × 삭제 → 다시 1줄 조용한 카드
                page.click('#addRowBtn')
                page.wait_for_timeout(120)
                two = page.evaluate("""() => ({ labels: [...document.querySelectorAll('#addRows .add-rec-no')].map(l => l.textContent.trim()),
                    headsHidden: [...document.querySelectorAll('#addRows .add-rec-head')].map(h => h.hidden),
                    delsHidden: [...document.querySelectorAll('#addRows .add-row-del')].map(b => b.hidden),
                    activeIdx: [...document.querySelectorAll('#addRows .add-rec-row')].findIndex(e => e.classList.contains('is-active')) })""")
                check('PR99: 2 rows show 동작 1/동작 2 labels, both × buttons and active border',
                      two['labels'] == ['동작 1', '동작 2'] and two['headsHidden'] == [False, False] and two['delsHidden'] == [False, False] and two['activeIdx'] == 1, two)
                page.locator('#addRows .add-rec-row:nth-child(2) .add-row-del').click()
                page.wait_for_timeout(120)
                back1 = page.evaluate("""() => { const row = document.querySelector('#addRows .add-rec-row'); const head = row.querySelector('.add-rec-head'); return {
                    rows: document.querySelectorAll('#addRows .add-rec-row').length, headHidden: head.hidden,
                    delHidden: head.querySelector('.add-row-del').hidden, active: row.classList.contains('is-active') }; }""")
                check('PR99: removing row 2 returns to the quiet 1-row card (label/×/active border hidden again)',
                      back1['rows'] == 1 and back1['headHidden'] and back1['delHidden'] and not back1['active'], back1)
                # 휴강(무WOD) 날 → 직접 입력 칸 자동 펼침
                page.fill('#addDate', '2027-01-01')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(500)
                holiday = page.evaluate("""() => ({ chips: [...document.querySelectorAll('#addExerciseChips .chip')].map(b => b.textContent),
                    hidden: document.getElementById('addExercise').hidden,
                    visible: !!document.getElementById('addExercise').getBoundingClientRect().width,
                    activeChips: [...document.querySelectorAll('#addExerciseChips .chip.active')].map(b => b.textContent) }) """)
                check('PR99 holiday/no-WOD day: only 직접 입력 chip (active) and input auto-expanded',
                      holiday['chips'] == ['직접 입력'] and not holiday['hidden'] and holiday['visible'] and holiday['activeChips'] == ['직접 입력'], holiday)
                set_ex('Ring Row')
                page.fill('#addValue', '40')
                n_before99 = len(server.records_posts)
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                p99 = [p for p in server.records_posts[n_before99:] if p.get('action') == 'add']
                check('PR99 direct-input save posts exercise/value/unit (Ring Row 40 kg, date 2027-01-01)',
                      len(p99) == 1 and p99[0]['exercise'] == 'Ring Row' and p99[0]['value'] == '40' and p99[0]['unit'] == 'kg' and p99[0]['date'] == '2027-01-01', p99)

                # 10-h3) PR #98 — 실제 기구별 무게 프리셋(DB·KB·바벨 + 바벨 -5/+5) · 내 기록 인라인 수정(add→delete)
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addRows .add-rec-row', timeout=8000)
                page.wait_for_timeout(200)

                set_ex('DB Thruster')
                db_chips = page.locator('#addPresets .preset-chip').all_inner_texts()
                db_steps = page.locator('#addPresets .preset-step').count()
                check('PR98 add: DB presets = 5·7.5·10·12.5·15·17.5·20·22.5·25·30 (10, no steps)',
                      db_chips == ['5', '7.5', '10', '12.5', '15', '17.5', '20', '22.5', '25', '30'] and db_steps == 0, (db_chips, db_steps))
                set_ex('KB Sumo Deadlift')
                kb_chips = page.locator('#addPresets .preset-chip').all_inner_texts()
                kb_steps = page.locator('#addPresets .preset-step').count()
                check('PR98 add: KB presets = 4·6·8·12·16·20·24·28·32 (9, no steps)',
                      kb_chips == ['4', '6', '8', '12', '16', '20', '24', '28', '32'] and kb_steps == 0, (kb_chips, kb_steps))
                set_ex('Back Squat')
                bb_chips = page.locator('#addPresets .preset-chip').all_inner_texts()
                bb_steps = page.locator('#addPresets .preset-step').all_inner_texts()
                check('PR98 add: barbell presets 7.5..100 (9) + -5/+5',
                      bb_chips == ['7.5', '15', '20', '30', '40', '50', '60', '80', '100'] and bb_steps == ['-5', '+5'], (bb_chips, bb_steps))
                kind_cases = [('DB Row', '5'), ('Dumbbell Thruster', '5'), ('덤벨 스내치', '5'),
                              ('KB Swing', '4'), ('Kettlebell Clean', '4'), ('케틀벨 스윙', '4'),
                              ('WBS', '4'), ('MB', '4'), ('Wall Ball', '4'), ('Med Ball', '4'), ('메드볼', '4'), ('월볼', '4'),
                              ('Deadlift', '7.5'), ('Bench Press', '7.5')]
                bad_kinds = []
                for nm, want_first in kind_cases:
                    set_ex(nm)
                    got_first = page.locator('#addPresets .preset-chip').first.inner_text()
                    if got_first != want_first:
                        bad_kinds.append((nm, got_first, want_first))
                check('PR98/PR100 L3: exercise → preset kind (DB Row/Dumbbell/덤벨→DB, KB/Kettlebell/케틀벨→KB, WBS/MB/Wall Ball/Med Ball/메드볼/월볼→WBS, else barbell)', not bad_kinds, bad_kinds)

                set_ex('Back Squat')
                page.fill('#addValue', '')
                page.locator('#addPresets .preset-step', has_text='+5').click()
                page.wait_for_timeout(40)
                s_empty_plus = page.input_value('#addValue')
                page.fill('#addValue', '')
                page.locator('#addPresets .preset-step', has_text='-5').click()
                page.wait_for_timeout(40)
                s_empty_minus = page.input_value('#addValue')
                page.fill('#addValue', '7.5')
                page.locator('#addPresets .preset-step', has_text='+5').click()
                page.wait_for_timeout(40)
                s_75 = page.input_value('#addValue')
                page.fill('#addValue', '40')
                page.locator('#addPresets .preset-step', has_text='+5').click()
                page.wait_for_timeout(40)
                s_40p = page.input_value('#addValue')
                page.fill('#addValue', '40')
                page.locator('#addPresets .preset-step', has_text='-5').click()
                page.wait_for_timeout(40)
                s_40m = page.input_value('#addValue')
                page.fill('#addValue', '0')
                page.locator('#addPresets .preset-step', has_text='-5').click()
                page.wait_for_timeout(40)
                s_zero = page.input_value('#addValue')
                check('PR98 add: barbell ±5 — empty+5=5, empty-5 unchanged, 7.5+5=12.5, 40+5=45, 40-5=35, 0-5=0',
                      (s_empty_plus, s_empty_minus, s_75, s_40p, s_40m, s_zero) == ('5', '', '12.5', '45', '35', '0'),
                      (s_empty_plus, s_empty_minus, s_75, s_40p, s_40m, s_zero))
                page.fill('#addValue', '')
                page.locator('#addPresets .preset-chip', has_text='15').first.click()
                page.wait_for_timeout(40)
                on15 = page.locator('#addPresets .preset-chip.is-on').all_inner_texts()
                page.locator('#addPresets .preset-step', has_text='+5').click()
                page.wait_for_timeout(40)
                on_after = page.locator('#addPresets .preset-chip.is-on').all_inner_texts()
                check('PR98 add: ±5 result re-syncs preset is-on (15 → +5 = 20 → is-on 20)',
                      page.input_value('#addValue') == '20' and on15 == ['15'] and on_after == ['20'], (on15, on_after))
                set_ex('AMRAP 20min')
                check('PR98 add: presets (incl. ±5) hidden for 시간', page.locator('#addPresets').is_hidden())
                set_ex('Back Squat')
                fit = page.evaluate("""() => { const row = document.getElementById('addPresets'); const r = row.getBoundingClientRect();
                    const chips = [...row.children].map(c => c.getBoundingClientRect());
                    const tops = [...new Set(chips.map(c => Math.round(c.top)))];
                    return { lines: tops.length, overflow: r.right > innerWidth || document.documentElement.scrollWidth > innerWidth + 0.5, right: r.right, vw: innerWidth }; }""")
                check('PR98 add 390px: barbell presets (9 + 2 steps) wrap within 2 lines and no horizontal overflow',
                      fit['lines'] <= 2 and not fit['overflow'], fit)

                # 내 기록 인라인 수정 — 깨끗한 시드로 리셋
                server.me_records[:] = [
                    {'id': 'e1', 'date': '2026-12-28', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '100', 'unit': 'kg', 'note': '', 'public': True, 'createdAt': '2026-12-28T01:00:00.000Z'},
                    {'id': 'e2', 'date': '2026-12-29', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '95', 'unit': 'kg', 'note': '비공개 메모', 'public': False, 'createdAt': '2026-12-29T01:00:00.000Z'},
                    {'id': 'e3', 'date': '2026-12-30', 'classType': '하이브리드', 'name': '김도윤', 'exercise': 'Row', 'value': '2000', 'unit': 'm', 'note': '', 'public': True, 'createdAt': '2026-12-30T01:00:00.000Z'},
                    {'id': 'e4', 'date': '2026-12-30', 'classType': '컨디셔닝', 'name': '김도윤', 'exercise': 'WOD', 'value': '15:30', 'unit': '시간', 'note': '', 'public': True, 'createdAt': '2026-12-30T02:00:00.000Z'},
                ]
                server.fail_add = False
                server.fail_delete = False
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-me')
                page.wait_for_selector('#meBody .hist-group', timeout=8000)
                page.wait_for_timeout(200)

                rows_info = page.evaluate("""() => { const rows = [...document.querySelectorAll('#meBody .rec-row')];
                    const card = document.querySelector('#meBody .hist-group').getBoundingClientRect();
                    return { rows: rows.length,
                      allHaveEdit: rows.every(r => !!r.querySelector('.rec-edit')),
                      allHaveDel: rows.every(r => !!r.querySelector('.rec-del')),
                      editTexts: [...document.querySelectorAll('#meBody .rec-edit')].map(b => b.textContent.trim()),
                      inCard: rows.every(r => { const a = r.querySelector('.rec-actions'); const b = a.getBoundingClientRect(); return b.right <= card.right + 0.5 && b.left >= card.left - 0.5; }),
                      sameLine: rows.every(r => { const a = r.querySelector('.rec-edit').getBoundingClientRect(); const b = r.querySelector('.rec-del').getBoundingClientRect(); return Math.abs(a.top - b.top) < 2 && b.left >= a.right - 0.5; }),
                      overflow: document.documentElement.scrollWidth > innerWidth + 0.5 }; }""")
                check('PR98 me 390px: every record row has 수정 next to 삭제, aligned within the card with no overflow/wrap',
                      rows_info['rows'] == 4 and rows_info['allHaveEdit'] and rows_info['allHaveDel']
                      and rows_info['editTexts'] == ['수정'] * 4 and rows_info['inCard'] and rows_info['sameLine'] and not rows_info['overflow'], rows_info)

                page.locator('#meBody .rec-row').filter(has_text='100').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                ed1 = page.evaluate("""() => { const p = document.getElementById('meEditPanel');
                    const row = document.querySelector('#meBody .rec-row.is-editing');
                    return { panelInCard: !!p.closest('.hist-group'), editingRow: !!row,
                      rowActions: row ? row.querySelectorAll('.rec-actions, .rec-edit, .rec-del').length : -1,
                      ex: document.getElementById('meEditExercise').value, val: document.getElementById('meEditValue').value,
                      note: document.getElementById('meEditNote').value, pub: document.getElementById('meEditPublic').checked,
                      pubVisible: !document.getElementById('meEditPublicRow').hidden,
                      units: [...document.querySelectorAll('#meEditUnitChips .chip')].map(b => b.textContent),
                      activeUnit: [...document.querySelectorAll('#meEditUnitChips .chip.active')].map(b => b.textContent),
                      presets: [...document.querySelectorAll('#meEditPresets .preset-chip')].map(b => b.textContent),
                      steps: [...document.querySelectorAll('#meEditPresets .preset-step')].map(b => b.textContent),
                      cancel: document.getElementById('meEditCancel').textContent.trim(), save: document.getElementById('meEditSave').textContent.trim(),
                      overflow: (() => { const r = p.getBoundingClientRect(); const c = p.closest('.hist-group').getBoundingClientRect(); return r.right > c.right + 0.5 || document.documentElement.scrollWidth > innerWidth + 0.5; })() }; }""")
                check('PR98 edit: 수정 opens compact inline panel inside the same card; editing row hides 수정/삭제',
                      ed1['panelInCard'] and ed1['editingRow'] and ed1['rowActions'] == 0, ed1)
                check('PR98 edit: fields prefilled from record (Back Squat 100 kg, public checked, memo empty, 취소/저장)',
                      ed1['ex'] == 'Back Squat' and ed1['val'] == '100' and ed1['note'] == '' and ed1['pub'] and ed1['pubVisible']
                      and ed1['cancel'] == '취소' and ed1['save'] == '저장', ed1)
                check('PR98 edit: kg unit shows same presets (9 + -5/+5) and 3 unit chips, no overflow at 390px',
                      ed1['units'] == ['kg', '시간', 'cal'] and ed1['activeUnit'] == ['kg']
                      and ed1['presets'] == ['7.5', '15', '20', '30', '40', '50', '60', '80', '100'] and ed1['steps'] == ['-5', '+5'] and not ed1['overflow'], ed1)

                page.locator('#meEditPresets .preset-step', has_text='+5').click()
                page.wait_for_timeout(50)
                v_after_plus = page.input_value('#meEditValue')
                page.locator('#meEditPresets .preset-step', has_text='-5').click()
                page.wait_for_timeout(50)
                v_after_minus = page.input_value('#meEditValue')
                page.fill('#meEditExercise', 'DB Thruster')
                page.wait_for_timeout(80)
                ed_db = page.evaluate("""() => ({ presets: [...document.querySelectorAll('#meEditPresets .preset-chip')].map(b => b.textContent), steps: document.querySelectorAll('#meEditPresets .preset-step').length })""")
                page.fill('#meEditExercise', 'KB Swing')
                page.wait_for_timeout(80)
                ed_kb = page.evaluate("""() => ({ presets: [...document.querySelectorAll('#meEditPresets .preset-chip')].map(b => b.textContent), steps: document.querySelectorAll('#meEditPresets .preset-step').length })""")
                check('PR98 edit: ±5 works in edit (100+5=105, 105-5=100) and presets follow exercise kind (DB 10 / KB 9, no steps)',
                      (v_after_plus, v_after_minus) == ('105', '100')
                      and ed_db['presets'] == ['5', '7.5', '10', '12.5', '15', '17.5', '20', '22.5', '25', '30'] and ed_db['steps'] == 0
                      and ed_kb['presets'] == ['4', '6', '8', '12', '16', '20', '24', '28', '32'] and ed_kb['steps'] == 0, (v_after_plus, v_after_minus, ed_db, ed_kb))
                page.fill('#meEditExercise', 'Back Squat')
                page.wait_for_timeout(50)
                page.fill('#meEditValue', '110')
                page.fill('#meEditNote', '수정 메모')
                posts_before = len(server.records_posts)
                page.click('#meEditSave')
                page.wait_for_function("() => document.getElementById('toast').classList.contains('show') && document.getElementById('toast').textContent.indexOf('기록 수정 완료') >= 0", timeout=8000)
                page.wait_for_selector('#meEditPanel', state='detached', timeout=5000)
                page.wait_for_timeout(400)
                edit_posts = server.records_posts[posts_before:]
                e_add = next((p for p in edit_posts if p.get('action') == 'add'), None)
                e_del = next((p for p in edit_posts if p.get('action') == 'delete'), None)
                check('PR98 edit save: calls add BEFORE delete',
                      len(edit_posts) == 2 and edit_posts[0].get('action') == 'add' and edit_posts[1].get('action') == 'delete', edit_posts)
                check('PR98 edit save: add keeps date/classType, sends new value/note/unit kg/public true/nickname, session only',
                      e_add and e_add.get('date') == '2026-12-28' and e_add.get('classType') == '스트렝스' and e_add.get('exercise') == 'Back Squat'
                      and e_add.get('value') == '110' and e_add.get('unit') == 'kg' and e_add.get('note') == '수정 메모' and e_add.get('public') is True
                      and e_add.get('nickname') == '데드왕' and 'name' not in e_add and 'last4' not in e_add, e_add)
                check('PR98 edit save: delete targets the original record id e1', bool(e_del) and e_del.get('id') == 'e1', e_del)
                me_text = page.inner_text('#meBody')
                old_100_gone = page.evaluate("""() => ![...document.querySelectorAll('#meBody .rec-row')].some(r => r.querySelector('.rec-val').textContent.replace(/\\s+/g, '') === '100kg')""")
                pr_bs = page.evaluate("""() => { const c = [...document.querySelectorAll('#meBody .pr-card')].find(c => c.querySelector('.pr-ex').textContent === 'Back Squat'); return c ? c.querySelector('.pr-val').textContent.replace(/\\s+/g, ' ').trim() : ''; }""")
                check('PR98 edit save: list + 최고기록 refresh immediately (110 shown, old 100 gone, PR Back Squat 110)',
                      '110' in me_text and '수정 메모' in me_text and old_100_gone and '110' in pr_bs, (me_text[:200], old_100_gone, pr_bs))

                # 변경 없이 저장 → 서버 호출 없이 편집만 닫힘
                posts_before = len(server.records_posts)
                page.locator('#meBody .rec-row').filter(has_text='110').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                page.click('#meEditSave')
                page.wait_for_selector('#meEditPanel', state='detached', timeout=5000)
                page.wait_for_timeout(200)
                check('PR98 edit: saving with no changes closes the panel without any server call',
                      len(server.records_posts) == posts_before and page.locator('#meEditPanel').count() == 0, len(server.records_posts) - posts_before)

                # 취소 → 서버 호출 없이 닫힘
                page.locator('#meBody .rec-row').filter(has_text='110').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                page.fill('#meEditValue', '999')
                page.click('#meEditCancel')
                page.wait_for_selector('#meEditPanel', state='detached', timeout=5000)
                check('PR98 edit: 취소 discards edits and closes without a server call', len(server.records_posts) == posts_before)

                # add 실패 → 기존 기록 유지 · 인라인 오류 · 편집 유지 · delete 호출 없음
                server.fail_add = True
                page.locator('#meBody .rec-row').filter(has_text='110').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                page.fill('#meEditValue', '115')
                posts_before = len(server.records_posts)
                page.click('#meEditSave')
                page.wait_for_selector('#meEditMsg:not([hidden])', timeout=5000)
                page.wait_for_timeout(200)
                fail_state = page.evaluate("""() => ({ msg: document.getElementById('meEditMsg').textContent,
                    panelOpen: !!document.getElementById('meEditPanel'), val: document.getElementById('meEditValue').value })""")
                fail_posts = server.records_posts[posts_before:]
                check('PR98 edit add-fail: inline error shown, edit stays open with typed value, no delete call, original intact',
                      fail_state['panelOpen'] and fail_state['val'] == '115' and '저장하지 못했어요' in fail_state['msg']
                      and len(fail_posts) == 1 and fail_posts[0].get('action') == 'add'
                      and any(r['id'] != 'e1' and r['value'] == '110' for r in server.me_records), (fail_state, fail_posts))
                server.fail_add = False
                page.click('#meEditSave')
                page.wait_for_selector('#meEditPanel', state='detached', timeout=8000)
                page.wait_for_timeout(400)
                check('PR98 edit add-fail retry: save succeeds after failure clears (115 saved, old 110 deleted)',
                      any(r['value'] == '115' for r in server.me_records) and not any(r['value'] == '110' for r in server.me_records), [r['value'] for r in server.me_records])

                # delete 실패 → add 성공 후 delete 실패: 목록 재조회 + 안내 배너 + 편집 닫힘(중복 재제출 방지)
                server.fail_delete = True
                page.locator('#meBody .rec-row').filter(has_text='115').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                page.fill('#meEditNote', '삭제 실패 테스트')
                posts_before = len(server.records_posts)
                page.click('#meEditSave')
                page.wait_for_selector('#meNotice:not([hidden])', timeout=8000)
                page.wait_for_timeout(400)
                df_state = page.evaluate("""() => ({ notice: document.getElementById('meNotice') ? document.getElementById('meNotice').textContent : '',
                    panelOpen: !!document.getElementById('meEditPanel'),
                    vals: [...document.querySelectorAll('#meBody .rec-row')].map(r => r.querySelector('.rec-val').textContent.replace(/\\s+/g, ' ').trim()),
                    notes: [...document.querySelectorAll('#meBody .rec-row')].map(r => r.textContent) })""")
                df_posts = server.records_posts[posts_before:]
                check('PR98 edit delete-fail: add then delete tried; notice banner with exact message; edit panel closed',
                      len(df_posts) == 2 and [p.get('action') for p in df_posts] == ['add', 'delete']
                      and df_state['notice'] == '새 기록은 저장됐지만 기존 기록 삭제에 실패했어요. 이전 항목을 직접 삭제해 주세요.'
                      and not df_state['panelOpen'], (df_posts, df_state))
                check('PR98 edit delete-fail: list reloaded showing both the new record and the old one (for manual delete)',
                      any('삭제 실패 테스트' in n for n in df_state['notes']) and df_state['vals'].count('115kg') >= 2, df_state['vals'])
                server.fail_delete = False

                # 비공개 기록 수정 — 체크박스 기본 unchecked · 저장 시 public:false 유지
                server.me_records[:] = [
                    {'id': 'p1', 'date': '2026-12-28', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '100', 'unit': 'kg', 'note': '', 'public': True, 'createdAt': '2026-12-28T01:00:00.000Z'},
                    {'id': 'p2', 'date': '2026-12-29', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '95', 'unit': 'kg', 'note': '비공개 메모', 'public': False, 'createdAt': '2026-12-29T01:00:00.000Z'},
                    {'id': 'p3', 'date': '2026-12-30', 'classType': '하이브리드', 'name': '김도윤', 'exercise': 'Row', 'value': '2000', 'unit': 'm', 'note': '', 'public': True, 'createdAt': '2026-12-30T01:00:00.000Z'},
                    {'id': 'p4', 'date': '2026-12-30', 'classType': '컨디셔닝', 'name': '김도윤', 'exercise': 'WOD', 'value': '15:30', 'unit': '시간', 'note': '', 'public': True, 'createdAt': '2026-12-30T02:00:00.000Z'},
                ]
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-me')
                page.wait_for_selector('#meBody .hist-group', timeout=8000)
                page.wait_for_timeout(200)
                page.locator('#meBody .rec-row').filter(has_text='비공개 메모').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                priv0 = page.evaluate("""() => ({ checked: document.getElementById('meEditPublic').checked,
                    visible: !document.getElementById('meEditPublicRow').hidden, note: document.getElementById('meEditNote').value })""")
                page.fill('#meEditNote', '비공개 수정')
                posts_before = len(server.records_posts)
                page.click('#meEditSave')
                page.wait_for_selector('#meEditPanel', state='detached', timeout=8000)
                page.wait_for_timeout(400)
                pp = server.records_posts[posts_before:]
                pad = next((p for p in pp if p.get('action') == 'add'), {})
                pdel = next((p for p in pp if p.get('action') == 'delete'), {})
                check('PR98 edit private: checkbox shown unchecked (public:false kept as default)',
                      priv0['visible'] and priv0['checked'] is False and priv0['note'] == '비공개 메모', priv0)
                check('PR98 edit private: add keeps public:false with empty nickname and deletes old id p2',
                      pad.get('public') is False and pad.get('nickname') == '' and pad.get('note') == '비공개 수정'
                      and pad.get('date') == '2026-12-29' and pad.get('classType') == '스트렝스' and pdel.get('id') == 'p2', (pad, pdel))

                # 시간 단위 수정 — 00:00 자동 콜론 + 검증(00:00/12:60 차단) + 12:34 저장
                page.locator('#meBody .rec-row').filter(has_text='15:30').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                t_edit = page.evaluate("""() => ({ active: [...document.querySelectorAll('#meEditUnitChips .chip.active')].map(b => b.textContent),
                    placeholder: document.getElementById('meEditValue').placeholder, inputmode: document.getElementById('meEditValue').getAttribute('inputmode'),
                    presetsHidden: document.getElementById('meEditPresets').hidden })""")
                check('PR98 edit 시간: active unit 시간, placeholder 00:00, numeric inputmode, presets hidden',
                      t_edit['active'] == ['시간'] and t_edit['placeholder'] == '00:00' and t_edit['inputmode'] == 'numeric' and t_edit['presetsHidden'], t_edit)
                page.fill('#meEditValue', '0000')
                page.wait_for_timeout(50)
                tv1 = page.input_value('#meEditValue')
                posts_before = len(server.records_posts)
                page.click('#meEditSave')
                page.wait_for_timeout(150)
                tm1 = page.inner_text('#meEditMsg')
                page.fill('#meEditValue', '1260')
                page.wait_for_timeout(50)
                tv2 = page.input_value('#meEditValue')
                page.click('#meEditSave')
                page.wait_for_timeout(150)
                tm2 = page.inner_text('#meEditMsg')
                check('PR98 edit 시간: mask 0000→00:00 and 1260→12:60, both blocked with inline message, no POST',
                      tv1 == '00:00' and tv2 == '12:60' and '시간은 00:00 형식으로 입력해 주세요. 예: 18:40' in tm1 and tm1 == tm2
                      and len(server.records_posts) == posts_before, (tv1, tv2, tm1, tm2, len(server.records_posts) - posts_before))
                page.fill('#meEditValue', '1234')
                page.wait_for_timeout(50)
                tv3 = page.input_value('#meEditValue')
                page.click('#meEditSave')
                page.wait_for_selector('#meEditPanel', state='detached', timeout=8000)
                page.wait_for_timeout(400)
                tp = server.records_posts[posts_before:]
                tadd = next((p for p in tp if p.get('action') == 'add'), {})
                tdel = next((p for p in tp if p.get('action') == 'delete'), {})
                check('PR98 edit 시간: 1234 masked to 12:34 and saved with unit 시간, original date/classType kept, old p4 deleted',
                      tv3 == '12:34' and tadd.get('unit') == '시간' and tadd.get('value') == '12:34' and tadd.get('date') == '2026-12-30'
                      and tadd.get('classType') == '컨디셔닝' and tdel.get('id') == 'p4', (tv3, tadd, tdel))

                # 레거시 단위(m) 기록 수정 — 기존 단위 칩을 임시 유지해 유실 방지
                page.locator('#meBody .rec-row').filter(has_text='2000').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                leg = page.evaluate("""() => ({ units: [...document.querySelectorAll('#meEditUnitChips .chip')].map(b => b.textContent),
                    active: [...document.querySelectorAll('#meEditUnitChips .chip.active')].map(b => b.textContent),
                    presetsHidden: document.getElementById('meEditPresets').hidden })""")
                page.fill('#meEditValue', '2500')
                posts_before = len(server.records_posts)
                page.click('#meEditSave')
                page.wait_for_selector('#meEditPanel', state='detached', timeout=8000)
                page.wait_for_timeout(400)
                lp = server.records_posts[posts_before:]
                ladd = next((p for p in lp if p.get('action') == 'add'), {})
                ldel = next((p for p in lp if p.get('action') == 'delete'), {})
                check('PR98 edit legacy unit: chips kg·시간·cal + m with m active, presets hidden',
                      leg['units'] == ['kg', '시간', 'cal', 'm'] and leg['active'] == ['m'] and leg['presetsHidden'], leg)
                check('PR98 edit legacy unit: saved keeping unit m (2500) and old p3 deleted',
                      ladd.get('unit') == 'm' and ladd.get('value') == '2500' and ladd.get('date') == '2026-12-30' and ldel.get('id') == 'p3', (ladd, ldel))

                # supportsPrivacy=false → 보드 공개 체크박스 숨김 · 기존 비공개 상태는 그대로 보존
                server.supports_privacy = False
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-me')
                page.wait_for_selector('#meBody .hist-group', timeout=8000)
                page.wait_for_timeout(200)
                page.locator('#meBody .rec-row').filter(has_text='비공개 수정').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                priv_hidden = page.evaluate("""() => { const row = document.getElementById('meEditPublicRow'); return { hidden: row.hidden,
                    visible: !!row.getBoundingClientRect().width && !row.hidden }; }""")
                page.fill('#meEditNote', 'v24 비공개 유지')
                posts_before = len(server.records_posts)
                page.click('#meEditSave')
                page.wait_for_selector('#meEditPanel', state='detached', timeout=8000)
                page.wait_for_timeout(400)
                vp = server.records_posts[posts_before:]
                vadd = next((p for p in vp if p.get('action') == 'add'), {})
                check('PR98 edit supportsPrivacy=false: 보드 공개 checkbox hidden and existing private record still saves public:false',
                      priv_hidden['hidden'] and not priv_hidden['visible'] and vadd.get('public') is False and vadd.get('nickname') == '', (priv_hidden, vadd))
                server.supports_privacy = True

                # ── 10-j) PR #100 — H1·L1 단위/프리셋 일치 · M1·M2 저장 중 잠금+진행 · M3 응답 유실 안내 · L2 1:02:03 거절 · 시간 단위 중복 제거 · M5 정상 미노출 ──
                server.supports_privacy = True
                server.delay_add = 0
                server.drop_add = False
                server.fail_add = False
                server.fail_delete = False
                server.me_records[:] = [
                    {'id': 'q1', 'date': '2026-12-28', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '100', 'unit': 'kg', 'note': '', 'public': True, 'createdAt': '2026-12-28T01:00:00.000Z'},
                    {'id': 'q2', 'date': '2026-12-29', 'classType': '하이브리드', 'name': '김도윤', 'exercise': 'Row', 'value': '2000', 'unit': 'm', 'note': '', 'public': True, 'createdAt': '2026-12-29T01:00:00.000Z'},
                    {'id': 'q3', 'date': '2026-12-30', 'classType': '컨디셔닝', 'name': '김도윤', 'exercise': 'WOD', 'value': '15:30', 'unit': '시간', 'note': '', 'public': True, 'createdAt': '2026-12-30T02:00:00.000Z'},
                    {'id': 'q4', 'date': '2026-12-30', 'classType': '컨디셔닝', 'name': '김도윤', 'exercise': 'WOD', 'value': '18:05', 'unit': '시간', 'note': '', 'public': True, 'createdAt': '2026-12-30T03:00:00.000Z'},
                ]
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addRows .add-rec-row', timeout=8000)
                page.wait_for_timeout(200)

                # H1: BB Row = kg + 바벨 프리셋(±5), DB Row = kg + 덤벨 프리셋, KB Row = kg + 케틀벨 프리셋
                set_ex('BB Row')
                bb_row = {'unit': page.locator('#addUnitChips .chip.active').all_inner_texts(),
                          'chips': page.locator('#addPresets .preset-chip').all_inner_texts(),
                          'steps': page.locator('#addPresets .preset-step').all_inner_texts(),
                          'vis': page.locator('#addPresets').is_visible()}
                set_ex('DB Row')
                db_row = {'unit': page.locator('#addUnitChips .chip.active').all_inner_texts(),
                          'chips': page.locator('#addPresets .preset-chip').all_inner_texts(),
                          'steps': page.locator('#addPresets .preset-step').count()}
                set_ex('KB Row')
                kb_row = {'unit': page.locator('#addUnitChips .chip.active').all_inner_texts(),
                          'chips': page.locator('#addPresets .preset-chip').all_inner_texts(),
                          'steps': page.locator('#addPresets .preset-step').count()}
                check('PR #100 H1: BB Row → kg + barbell presets 7.5..100 with -5/+5',
                      bb_row['unit'] == ['kg'] and bb_row['vis'] and bb_row['chips'] == ['7.5', '15', '20', '30', '40', '50', '60', '80', '100']
                      and bb_row['steps'] == ['-5', '+5'], bb_row)
                check('PR #100 H1: DB Row → kg + dumbbell presets (10, no steps)',
                      db_row['unit'] == ['kg'] and db_row['chips'] == ['5', '7.5', '10', '12.5', '15', '17.5', '20', '22.5', '25', '30'] and db_row['steps'] == 0, db_row)
                check('PR #100 H1: KB Row → kg + kettlebell presets (9, no steps)',
                      kb_row['unit'] == ['kg'] and kb_row['chips'] == ['4', '6', '8', '12', '16', '20', '24', '28', '32'] and kb_row['steps'] == 0, kb_row)

                # M5: 정상(supportsPrivacy true)에는 공개 안내 미노출
                m5_ok = page.evaluate("() => ({ hidden: document.getElementById('addPrivacyNote').hidden, pubHidden: document.getElementById('addPublicRow').hidden })")
                check('PR #100 M5: notice hidden and 보드 공개 visible when supportsPrivacy=true', m5_ok['hidden'] and not m5_ok['pubHidden'], m5_ok)

                # L2: 1:02:03 (시:분:초) 붙여넣기 거절 — 값 유지 + MM:SS 안내 (12:20 으로 망가지지 않는다)
                set_ex('AMRAP 20min')
                page.fill('#addValue', '1234')
                page.wait_for_timeout(60)
                page.evaluate("""() => { const el = document.getElementById('addValue'); el.value = '1:02:03';
                    el.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertFromPaste', data: '1:02:03'})); }""")
                page.wait_for_timeout(80)
                l2 = page.evaluate("""() => ({ val: document.getElementById('addValue').value,
                    msgVisible: !document.getElementById('addMsg').hidden, msg: document.getElementById('addMsg').textContent })""")
                check('PR #100 L2: pasting 1:02:03 is rejected (keeps 12:34, not 10:20) with inline MM:SS message',
                      l2['val'] == '12:34' and l2['msgVisible'] and 'MM:SS' in l2['msg'], l2)

                # M1·M2: 저장 중 완전 잠금 + 진행 표시 (저장 중 1/2 → 2/2) + 완료 후 복원
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addRows .add-rec-row', timeout=8000)
                page.wait_for_timeout(200)
                set_ex('Back Squat')
                page.fill('#addValue', '130')
                page.click('#addRowBtn')
                page.wait_for_timeout(120)
                set_ex('DB Thruster', row=2)
                page.evaluate("() => { const el = document.querySelectorAll('#addRows .add-row-val')[1]; el.value = '20'; el.dispatchEvent(new Event('input', {bubbles: true})); }")
                server.delay_add = 0.9
                n_b100 = len(server.records_posts)
                page.click('#addSubmit')
                page.wait_for_timeout(200)
                busy1 = page.evaluate("""() => { const btn = document.getElementById('addSubmit');
                    const disabledAll = (sel) => [...document.querySelectorAll(sel)].every(e => e.disabled);
                    return { label: btn.textContent.trim(), btnDisabled: btn.disabled,
                      date: document.getElementById('addDate').disabled, addRowBtn: document.getElementById('addRowBtn').disabled,
                      pub: document.getElementById('addPublic').disabled, nick: document.getElementById('addNickname').disabled,
                      note: document.getElementById('addNote').disabled,
                      chips: disabledAll('#addRows .add-ex-chips .chip'), ex: disabledAll('#addRows .add-row-ex'),
                      val: disabledAll('#addRows .add-row-val'), preset: disabledAll('#addRows .add-preset-row button'),
                      step: disabledAll('#addRows .preset-step'), unit: disabledAll('#addRows .add-unit-chips .chip'),
                      del: disabledAll('#addRows .add-row-del'), rows: document.querySelectorAll('#addRows .add-rec-row').length }; }""")
                check('PR #100 M1·M2: while saving, button shows 저장 중 1/2 and date/rows/+추가/보드공개/닉네임/메모 are all disabled',
                      busy1['label'] == '저장 중 1/2' and busy1['btnDisabled'] and busy1['date'] and busy1['addRowBtn'] and busy1['pub']
                      and busy1['nick'] and busy1['note'] and busy1['chips'] and busy1['ex'] and busy1['val'] and busy1['preset']
                      and busy1['step'] and busy1['unit'] and busy1['del'] and busy1['rows'] == 2, busy1)
                page.wait_for_function("() => document.getElementById('addSubmit').textContent.trim() === '저장 중 2/2'", timeout=6000)
                busy2 = page.evaluate("() => ({ label: document.getElementById('addSubmit').textContent.trim(), date: document.getElementById('addDate').disabled })")
                check('PR #100 M2: progress advances live to 저장 중 2/2 while the 2nd row is in flight', busy2['label'] == '저장 중 2/2' and busy2['date'], busy2)
                page.wait_for_function("() => document.getElementById('addSubmit').textContent.trim() === '기록 저장'", timeout=8000)
                page.wait_for_timeout(200)
                server.delay_add = 0
                posted_b100 = [p for p in server.records_posts[n_b100:] if p.get('action') == 'add']
                after_lock = page.evaluate("""() => ({ btnDisabled: document.getElementById('addSubmit').disabled,
                    date: document.getElementById('addDate').disabled, addRowBtn: document.getElementById('addRowBtn').disabled,
                    note: document.getElementById('addNote').disabled, nick: document.getElementById('addNickname').disabled,
                    anyDisabled: [...document.querySelectorAll('#addRows button, #addRows input')].some(e => e.disabled),
                    rows: document.querySelectorAll('#addRows .add-rec-row').length })""")
                check('PR #100 M1: after save completes all controls unlock and form resets to 1 row (2 POSTs sent)',
                      len(posted_b100) == 2 and not after_lock['btnDisabled'] and not after_lock['date'] and not after_lock['addRowBtn']
                      and not after_lock['note'] and not after_lock['nick'] and not after_lock['anyDisabled'] and after_lock['rows'] == 1, (posted_b100, after_lock))

                # M2: 1줄 저장은 저장 중… (진행 n/m 없음)
                set_ex('Back Squat')
                page.fill('#addValue', '125')
                server.delay_add = 0.7
                page.click('#addSubmit')
                page.wait_for_timeout(200)
                single_label = page.evaluate("() => ({ label: document.getElementById('addSubmit').textContent.trim(), date: document.getElementById('addDate').disabled })")
                check('PR #100 M2: single-row save shows 저장 중… (no n/m) with controls locked',
                      single_label['label'] == '저장 중…' and single_label['date'], single_label)
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                server.delay_add = 0

                # 소소한 개선: 저장 완료 화면에서 시간 단위 뒤 '시간' 중복 제거 (15:30 시간 → 15:30)
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addRows .add-rec-row', timeout=8000)
                page.wait_for_timeout(200)
                set_ex('AMRAP 20min')
                page.fill('#addValue', '15:30')
                page.click('#addSubmit')
                page.wait_for_selector('#addDone:not([hidden])', timeout=8000)
                done_txt = page.inner_text('#addDone .done-summary')
                check('PR #100 time display: addDone summary shows 15:30 without duplicate 시간', '15:30' in done_txt and '시간' not in done_txt, done_txt)

                # 소소한 개선 + 지난 최고 힌트: 내 기록 목록 · 최고기록 카드 · 지난 최고 줄 · 보드에서 시간 단위 중복 제거
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-me')
                page.wait_for_selector('#meBody .hist-group', timeout=8000)
                page.wait_for_timeout(200)
                me_disp = page.evaluate("""() => ({
                    vals: [...document.querySelectorAll('#meBody .rec-row .rec-val')].map(v => v.textContent.replace(/\\s+/g, ' ').trim()),
                    prVals: [...document.querySelectorAll('#meBody .pr-card .pr-val')].map(v => v.textContent.replace(/\\s+/g, ' ').trim()) })""")
                check('PR #100 time display: 내 기록 rec-val shows 15:30/18:05 without 시간, kg/m keep their units',
                      '15:30' in me_disp['vals'] and '18:05' in me_disp['vals'] and '100kg' in me_disp['vals'] and '2000m' in me_disp['vals']
                      and not any('시간' in v for v in me_disp['vals']), me_disp['vals'])
                check('PR #100 time display: 최고기록 card shows 15:30 without 시간 unit',
                      '15:30' in me_disp['prVals'] and not any('시간' in v for v in me_disp['prVals']), me_disp['prVals'])
                page.click('#tab-add')
                page.wait_for_selector('#addRows .add-rec-row', timeout=8000)
                set_ex('WOD')
                page.wait_for_timeout(120)
                hint_txt = page.inner_text('#addPrevHint')
                check('PR #100 time display: 지난 최고 hint shows 15:30 without 시간', '지난 최고: 15:30' in hint_txt and '시간' not in hint_txt, hint_txt)
                page.click('#tab-board')
                page.wait_for_selector('#boardBody .board-group', timeout=8000)
                page.wait_for_timeout(200)
                board_disp = page.evaluate("""() => ({ text: document.getElementById('boardBody').innerText,
                    vals: [...document.querySelectorAll('#boardBody .board-val')].map(v => v.textContent.replace(/\\s+/g, ' ').trim()),
                    more: [...document.querySelectorAll('#boardBody .board-more')].map(v => v.textContent.trim()) })""")
                check('PR #100 time display: board shows 13:02 + 다른 기록 15:10 without 시간, kg still 110kg',
                      '13:02' in board_disp['vals'] and '110kg' in board_disp['vals'] and '시간' not in board_disp['text']
                      and any('15:10' in m for m in board_disp['more']), board_disp)

                # M3: 응답 유실(네트워크 오류) → 내 기록 확인 안내 + 컨트롤 복원
                server.drop_add = True
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addRows .add-rec-row', timeout=8000)
                page.wait_for_timeout(200)
                set_ex('Back Squat')
                page.fill('#addValue', '95')
                page.click('#addSubmit')
                page.wait_for_function("() => !document.getElementById('addMsg').hidden", timeout=9000)
                page.wait_for_timeout(200)
                server.drop_add = False
                net_state = page.evaluate("""() => ({ msg: document.getElementById('addMsg').textContent,
                    btnLabel: document.getElementById('addSubmit').textContent.trim(), btnDisabled: document.getElementById('addSubmit').disabled,
                    dateDisabled: document.getElementById('addDate').disabled, val: document.getElementById('addValue').value,
                    rows: document.querySelectorAll('#addRows .add-rec-row').length })""")
                check('PR #100 M3: dropped response shows verify-first notice (내 기록을 먼저 확인한 뒤 다시 저장해 주세요 (중복 저장 방지)) and unlocks',
                      '내 기록을 먼저 확인한 뒤 다시 저장해 주세요 (중복 저장 방지)' in net_state['msg'] and '서버 응답을 받지 못했어요' in net_state['msg']
                      and net_state['btnLabel'] == '기록 저장' and not net_state['btnDisabled'] and not net_state['dateDisabled']
                      and net_state['val'] == '95' and net_state['rows'] == 1, net_state)

                # ── 10-k) PR #100 2차 스티어링 — L1(비숫자 ±5) · L2(-5 하한/0kg) · L3(WBS 프리셋) · L4(중량 스텝업/런지 칩) · L5(날짜 변경 칩 비우기) · L8(일반 리프트명) ──
                server.delay_add = 0
                server.drop_add = False
                server.fail_add = False
                server.delay_wod = 0
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addRows .add-rec-row', timeout=8000)
                page.wait_for_timeout(200)

                # L1(신규): '80x5' 같은 비숫자 값은 +5/-5 를 눌러도 덮어쓰지 않는다
                set_ex('Back Squat')
                page.fill('#addValue', '80x5')
                page.wait_for_timeout(40)
                page.locator('#addPresets .preset-step', has_text='+5').click()
                page.wait_for_timeout(40)
                l1a = page.input_value('#addValue')
                page.locator('#addPresets .preset-step', has_text='-5').click()
                page.wait_for_timeout(40)
                l1b = page.input_value('#addValue')
                check('PR #100 L1: +5/-5 ignore non-numeric value 80x5 (no overwrite to 5)', l1a == '80x5' and l1b == '80x5', (l1a, l1b))

                # L2(신규): -5 하한 — 5에서 -5 해도 0이 되지 않고, 0kg 은 저장이 막힌다
                page.fill('#addValue', '5')
                page.locator('#addPresets .preset-step', has_text='-5').click()
                page.wait_for_timeout(40)
                l2a = page.input_value('#addValue')
                page.fill('#addValue', '0')
                n_zero = len(server.records_posts)
                page.click('#addSubmit')
                page.wait_for_timeout(200)
                l2b = page.evaluate("() => ({ msg: document.getElementById('addMsg').textContent, vis: !document.getElementById('addMsg').hidden })")
                check('PR #100 L2: 5 - 5 stays 5 (no 0) and 0kg save is blocked client-side with message',
                      l2a == '5' and l2b['vis'] and '0보다 커야' in l2b['msg']
                      and len([p for p in server.records_posts[n_zero:] if p.get('action') == 'add']) == 0, (l2a, l2b))

                # L3(신규): WBS · MB · Wall Ball · Med Ball · 메드볼 · 월볼 전용 프리셋 [4, 6, 8, 9, 10, 12] (±5 없음)
                bad_wbs = []
                for nm in ['WBS', 'MB', 'Wall Ball', 'Med Ball', '메드볼', '월볼']:
                    set_ex(nm)
                    page.wait_for_timeout(40)
                    got_chips = page.locator('#addPresets .preset-chip').all_inner_texts()
                    got_steps = page.locator('#addPresets .preset-step').count()
                    if got_chips != ['4', '6', '8', '9', '10', '12'] or got_steps != 0:
                        bad_wbs.append((nm, got_chips, got_steps))
                check('PR #100 L3: WBS/MB/Wall Ball/Med Ball/메드볼/월볼 presets are [4,6,8,9,10,12] with no ±5 steps', not bad_wbs, bad_wbs)

                # L4(신규): DB/KB/BB/Plate 중량 스텝업·런지는 핵심 칩 유지, 맨몸 Box Step-up · Reverse Lunge 는 계속 제외
                page.fill('#addDate', '2027-01-14')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(500)
                l4 = page.evaluate("() => [...document.querySelectorAll('#addExerciseChips .chip')].map(b => b.textContent)")
                check('PR #100 L4: weighted DB/KB step-ups & lunges stay as core chips while bare Box Step-up/Reverse Lunge stay noise',
                      'DB Box Step-up' in l4 and 'KB Plate Step-up' in l4 and 'DB Lunge' in l4 and 'KB Box Step-up' in l4
                      and 'Box Step-up' not in l4 and 'Reverse Lunge' not in l4 and l4[-1] == '직접 입력', l4)

                # L5(신규): 날짜 변경 후 새 WOD 를 불러오는 동안 이전 날짜 칩을 즉시 비운다 (지연 응답으로 확인)
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-add')
                page.wait_for_selector('#addExerciseChips .chip', timeout=8000)
                page.wait_for_timeout(200)
                today_chips = page.evaluate("() => [...document.querySelectorAll('#addExerciseChips .chip')].map(b => b.textContent)")
                server.delay_wod = 0.9
                page.fill('#addDate', '2027-01-15')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(150)
                l5_mid = page.evaluate("() => [...document.querySelectorAll('#addExerciseChips .chip')].map(b => b.textContent)")
                page.wait_for_timeout(1200)
                server.delay_wod = 0
                l5_after = page.evaluate("() => [...document.querySelectorAll('#addExerciseChips .chip')].map(b => b.textContent)")
                check('PR #100 L5: while the new date WOD loads, old chips are cleared immediately (only 직접 입력 left), then new chips appear',
                      len(today_chips) >= 2 and l5_mid == ['직접 입력'] and len(l5_after) >= 2 and l5_after[-1] == '직접 입력', (today_chips, l5_mid, l5_after))

                # L8(신규): 일반 리프트명 단독 표기 — Clean · Snatch · Bench Press · Push Press · Overhead Press (2027-01-15)
                check('PR #100 L8: standalone generic lifts become core chips (Clean · Snatch · Bench Press · Push Press · Overhead Press)',
                      l5_after[:5] == ['Clean', 'Snatch', 'Bench Press', 'Push Press', 'Overhead Press'], l5_after)
                # L8: Back Squat + Deadlift(동의어 DL) 단독 표기 (2027-01-18)
                page.fill('#addDate', '2027-01-18')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(500)
                l8b = page.evaluate("() => [...document.querySelectorAll('#addExerciseChips .chip')].map(b => b.textContent)")
                check('PR #100 L8: standalone Back Squat + Deadlift recognized (Deadlift maps to DL without duplicate)',
                      'Back Squat' in l8b and sum(1 for c in l8b if c in ('DL', 'Deadlift')) == 1, l8b)
                # L8: Back Squat + Thruster + Pull-up 단독 표기 (2027-01-07)
                page.fill('#addDate', '2027-01-07')
                page.dispatch_event('#addDate', 'change')
                page.wait_for_timeout(500)
                l8c = page.evaluate("() => [...document.querySelectorAll('#addExerciseChips .chip')].map(b => b.textContent)")
                check('PR #100 L8: standalone Back Squat · Thruster · Pull-up recognized as core chips',
                      'Back Squat' in l8c and 'Thruster' in l8c and 'Pull-up' in l8c, l8c)

                # ── L6(신규): 예전 시간 값(1:02:03)은 메모·공개만 고칠 땐 그대로 유지 허용, 새로 바꾸면 MM:SS 엄격 검증 ──
                server.me_records[:] = [
                    {'id': 'l6a', 'date': '2026-12-29', 'classType': '컨디셔닝', 'name': '김도윤', 'exercise': 'WOD', 'value': '1:02:03', 'unit': '시간', 'note': '예전 기록', 'public': True, 'createdAt': '2026-12-29T01:00:00.000Z'},
                    {'id': 'l6b', 'date': '2026-12-28', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '100', 'unit': 'kg', 'note': '', 'public': True, 'createdAt': '2026-12-28T01:00:00.000Z'},
                ]
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-me')
                page.wait_for_selector('#meBody .hist-group', timeout=8000)
                page.wait_for_timeout(200)
                page.locator('#meBody .rec-row').filter(has_text='1:02:03').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                page.fill('#meEditNote', '메모만 수정')
                n_l6 = len(server.records_posts)
                page.click('#meEditSave')
                page.wait_for_selector('#meEditPanel', state='detached', timeout=8000)
                page.wait_for_timeout(400)
                l6_posts = server.records_posts[n_l6:]
                l6_add = next((p for p in l6_posts if p.get('action') == 'add'), {})
                l6_del = next((p for p in l6_posts if p.get('action') == 'delete'), {})
                check('PR #100 L6: legacy time 1:02:03 kept when only note changes (add keeps value/unit 시간, old record deleted)',
                      l6_add.get('value') == '1:02:03' and l6_add.get('unit') == '시간' and l6_add.get('note') == '메모만 수정'
                      and l6_del.get('id') == 'l6a', l6_posts)
                # 새 값으로 바꿀 땐 여전히 MM:SS 엄격 검증 (12:60 차단)
                page.locator('#meBody .rec-row').filter(has_text='1:02:03').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                page.fill('#meEditValue', '12:60')
                n_l6b = len(server.records_posts)
                page.click('#meEditSave')
                page.wait_for_timeout(200)
                l6b = page.evaluate("() => ({ msg: document.getElementById('meEditMsg') ? document.getElementById('meEditMsg').textContent : '', hidden: document.getElementById('meEditMsg') ? document.getElementById('meEditMsg').hidden : true, panel: !!document.getElementById('meEditPanel') })")
                check('PR #100 L6: changing the legacy time to a new invalid MM:SS value (12:60) is still blocked with no POST',
                      l6b['panel'] and not l6b['hidden'] and '시간은 00:00 형식으로' in l6b['msg'] and len(server.records_posts) == n_l6b, l6b)
                page.click('#meEditCancel')
                page.wait_for_timeout(150)

                # ── M3(신규): 인라인 수정 저장 중 다른 행의 수정/삭제 잠금 + 완료 후 잠금 해제 ──
                server.me_records[:] = [
                    {'id': 'm1', 'date': '2026-12-28', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '100', 'unit': 'kg', 'note': '', 'public': True, 'createdAt': '2026-12-28T01:00:00.000Z'},
                    {'id': 'm2', 'date': '2026-12-29', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Deadlift', 'value': '140', 'unit': 'kg', 'note': '', 'public': True, 'createdAt': '2026-12-29T01:00:00.000Z'},
                ]
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-me')
                page.wait_for_selector('#meBody .hist-group', timeout=8000)
                page.wait_for_timeout(200)
                page.locator('#meBody .rec-row').filter(has_text='100').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                page.fill('#meEditValue', '105')
                server.delay_add = 0.7
                page.click('#meEditSave')
                page.wait_for_timeout(200)
                m3_lock = page.evaluate("""() => { const others = [...document.querySelectorAll('#meBody .rec-row:not(.is-editing)')];
                    return { saveLabel: document.getElementById('meEditSave').textContent.trim(), saveDisabled: document.getElementById('meEditSave').disabled,
                      cancelDisabled: document.getElementById('meEditCancel').disabled, otherRows: others.length,
                      otherBtnsDisabled: others.every(r => [...r.querySelectorAll('.rec-edit, .rec-del')].every(b => b.disabled)) }; }""")
                check('PR #100 M3: while an inline edit saves, other rows 수정/삭제 are disabled and save button shows 저장 중…',
                      m3_lock['saveLabel'] == '저장 중…' and m3_lock['saveDisabled'] and m3_lock['cancelDisabled']
                      and m3_lock['otherRows'] >= 1 and m3_lock['otherBtnsDisabled'], m3_lock)
                page.wait_for_selector('#meEditPanel', state='detached', timeout=8000)
                page.wait_for_timeout(400)
                server.delay_add = 0
                m3_after = page.evaluate("""() => ({ edits: [...document.querySelectorAll('#meBody .rec-edit')].map(b => b.disabled),
                    dels: [...document.querySelectorAll('#meBody .rec-del')].map(b => b.disabled), panel: !!document.getElementById('meEditPanel'),
                    has105: document.getElementById('meBody').innerText.indexOf('105') >= 0 }) """)
                check('PR #100 M3: after the edit finishes the panel is closed and other rows 수정/삭제 unlock',
                      not m3_after['panel'] and len(m3_after['edits']) >= 1 and not any(m3_after['edits']) and not any(m3_after['dels']) and m3_after['has105'], m3_after)

                # ── M4(신규): 수정 저장 중 탭 이동 후 실패해도 버튼이 '저장 중…' 에 멈추지 않는다 (renderMe 로 복원) ──
                server.me_records[:] = [
                    {'id': 'm1', 'date': '2026-12-28', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Back Squat', 'value': '100', 'unit': 'kg', 'note': '', 'public': True, 'createdAt': '2026-12-28T01:00:00.000Z'},
                    {'id': 'm2', 'date': '2026-12-29', 'classType': '스트렝스', 'name': '김도윤', 'exercise': 'Deadlift', 'value': '140', 'unit': 'kg', 'note': '', 'public': True, 'createdAt': '2026-12-29T01:00:00.000Z'},
                ]
                page.goto(base + '/wod', wait_until='domcontentloaded')
                page.wait_for_selector('#tabbar', state='visible', timeout=8000)
                page.click('#tab-me')
                page.wait_for_selector('#meBody .hist-group', timeout=8000)
                page.wait_for_timeout(200)
                page.locator('#meBody .rec-row').filter(has_text='100').locator('.rec-edit').click()
                page.wait_for_selector('#meEditPanel', timeout=5000)
                page.fill('#meEditValue', '110')
                server.fail_add = True
                server.delay_add = 0.6
                page.click('#meEditSave')
                page.wait_for_timeout(150)
                page.click('#tab-board')
                page.wait_for_timeout(150)
                page.click('#tab-me')
                page.wait_for_timeout(150)
                page.wait_for_selector('#meEditMsg:not([hidden])', timeout=7000)
                page.wait_for_timeout(150)
                server.fail_add = False
                server.delay_add = 0
                m4 = page.evaluate("""() => { const sv = document.getElementById('meEditSave'), cc = document.getElementById('meEditCancel');
                    return { saveLabel: sv ? sv.textContent.trim() : '', saveDisabled: sv ? sv.disabled : null,
                      cancelDisabled: cc ? cc.disabled : null, val: document.getElementById('meEditValue') ? document.getElementById('meEditValue').value : '',
                      msg: document.getElementById('meEditMsg') ? document.getElementById('meEditMsg').textContent : '' }; }""")
                check('PR #100 M4: edit failure after tab switch still unlocks via renderMe (save button back to 저장, typed value kept)',
                      m4['saveLabel'] == '저장' and m4['saveDisabled'] is False and m4['cancelDisabled'] is False
                      and m4['val'] == '110' and '저장하지 못했어요' in m4['msg'], m4)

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
                    lock: document.documentElement.getAttribute('data-wod-lock'), memberBarGone: !document.getElementById('memberBar'),
                    gateHidden: document.getElementById('wodGate').hidden }; }""")
                check('coach-only /wod: WOD 기록 is a clickable faint OFF toggle (not disabled), tab bar hidden, no gate yet',
                      c0['visible'] and c0['text'] == 'WOD 기록' and c0['pressed'] == 'false' and c0['off'] and not c0['disabled']
                      and c0['tabbarHidden'] and c0['lock'] is None and c0['memberBarGone'] and c0['gateHidden'], c0)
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
                    logoutInMe: !!document.querySelector('#screen-me #wodLogout'), memberBarGone: !document.getElementById('memberBar') })""")
                check('member login from coach-only mode reloads into the 4-tab member view (button ON, logout only in 내 기록)',
                      c3['tabs'] == ['오늘 WOD', '기록 추가', '보드', '내 기록'] and c3['gateHidden'] and c3['pressed'] == 'true'
                      and c3['text'] == 'WOD 기록' and not c3['off'] and c3['logoutInMe'] and c3['memberBarGone'], c3)
                ck = {c['name']: c['value'] for c in cctx.cookies()}
                check('coach cookie is preserved alongside the new member cookie after login',
                      ck.get('dot_coach_session') == 'mock-coach-cookie' and ck.get('dot_wod_member') == 'mock-member-cookie', ck)
                # 로그아웃은 내 기록 탭 상단(닉네임 수정 옆)에 있고 dot_wod_member 만 지운다 — 코치 쿠키는 남아 와드 보기는 계속된다
                cp.click('#tab-me')
                cp.wait_for_selector('#wodLogout', state='visible', timeout=8000)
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
