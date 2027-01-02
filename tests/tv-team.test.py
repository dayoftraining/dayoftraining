#!/usr/bin/env python3
"""/tv 팀 보기 통합 테스트 (Playwright · 1280×720 · dark/white · Mock B 40:60 · 3×2)

    python3 tests/tv-team.test.py [스크린샷_폴더]

  · 전체 TV 전용 읽기 코드 게이트(v1.12.0): 미인증 /tv → WOD·팀 미노출 + 전체 게이트, 정답 코드(AB12CI34) → WOD
  · 게이트 포커스 중 단축키(i·g·t·r·ArrowDown 등) 차단 · 오답 → 에러·WOD 숨김 유지 · 재로드(쿠키) → 게이트 없이 바로 WOD
  · 통과 후 팀 버튼/↓ → 두 번째 코드 입력창 없이 바로 팀 화면 · 팀 조회 중 401 → 전체 게이트 복귀 + 팀 이름·WOD 숨김
  · 5xx 세션 오류는 401 과 구분해 재시도 안내 · 화이트 테마 게이트 가독성
  · 푸터 '팀' 버튼 · ↓/g 열기 · Esc 닫기 · 팀 화면에서 ←/→ 날짜 이동 차단
  · 16명 · 6팀 헤더 nowrap·무잘림 · 왼쪽 WOD 40% : 오른쪽 TEAM 60% · 카드 3열 2행
  · 타이머는 팀 보는 동안 계속 돌고 상단 배지에 남은 시간 표시 · 30초 자동 확인은 팀 화면일 때만
  · 수업 시작+50분 만료(expiresAt ≤ now) → "아직 팀이 없어요" · XSS textContent · 추적 코드 없음
  · H1: 게이트 코드 입력칸에 I/i 입력이 안내 화면 단축키에 가로채이지 않음 (코드 AB12CI34 로 실제 로그인)
  · M1: 클라이언트 만료 검사(① expiresAt ② date+classTime KST+50분 ③ 레거시 updatedAt+90분) · 통신 오류 지속 시 "방금 업데이트" 대신 연결 지연·마지막 확인 안내
  · Low: 팀 화면에서 ‹ › 날짜 이동 버튼 숨김·차단
  · 스크린샷: tv_full_gate_dark_1280.png / tv_full_gate_after_login_1280.png / tv_team_live_dark_1280x720.png / tv_team_live_white_1280x720.png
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
SHOT_DIR = sys.argv[1] if len(sys.argv) > 1 else os.path.abspath(os.path.join(ROOT, '..', '..', 'downloads'))
READ_CODE = 'AB12CI34'  # H1 회귀: 실제 운영처럼 I 가 들어간 코드
TODAY = '2026-12-29'

TEAM_16 = [
    ['민수', '지연', '태호'], ['서연', '현우', '유진'], ['도윤', '하은', '준서'],
    ['수빈', '시우', '다은'], ['예린', '건우'], ['채원', '동훈'],
]


def iso_utc(epoch_s):
    return time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(epoch_s))


def team_payload():
    return {
        'date': TODAY, 'classTime': '18:30', 'teamSize': 3, 'teams': [list(t) for t in TEAM_16],
        'updatedAt': time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime()),
        'updatedBy': 'coach', 'version': 4,
    }


WOD_129 = {
    'ok': True, 'date': TODAY, 'classType': '컨디셔닝', 'title': 'YG 50s / IG 50s',
    'body': 'YG 50s / IG 50s', 'updatedAt': None, 'special': None,
    'lines': [
        {'kind': 'paragraph', 'text': '호흡 포인트'},
        {'kind': 'paragraph', 'text': 'YG 50s / IG 50s'},
        {'kind': 'numbered', 'number': 1, 'text': 'BB Thruster'},
        {'kind': 'numbered', 'number': 2, 'text': 'Burpee Broad Jump'},
        {'kind': 'numbered', 'number': 3, 'text': 'Row / Bike / Ski'},
        {'kind': 'numbered', 'number': 4, 'text': 'Run (무동력)'},
    ],
}


# PR #91 B1/L4 — 스페셜 클래스 TITLE 숨김 · title 키가 없는 공개 응답 · 휴강
WOD_SPECIAL = {
    'ok': True, 'source': 'sheet', 'date': '2027-01-05', 'classType': '컨디셔닝', 'title': '정규 TITLE 비공개',
    'body': '본문 첫줄\n10 Burpee', 'updatedAt': None,
    'lines': [{'kind': 'paragraph', 'text': '본문 첫줄'}, {'kind': 'numbered', 'number': 1, 'text': '10 Burpee'}],
    'special': {'tab': '스페셜 클래스', 'row': 3, 'title': '스페셜 제목 비공개', 'body': '스페셜 본문 1\n10 Wall Ball',
                'lines': [{'kind': 'paragraph', 'text': '스페셜 본문 1'}, {'kind': 'numbered', 'number': 1, 'text': '10 Wall Ball'}]},
}
WOD_NOTITLE = {
    'ok': True, 'source': 'sheet', 'date': '2027-01-06', 'classType': '스트렝스',
    'body': '5x5 Deadlift', 'updatedAt': None,
    'lines': [{'kind': 'paragraph', 'text': '5x5 Deadlift'}], 'special': None,
}
WOD_HOLIDAY = {
    'ok': True, 'source': 'sheet', 'date': '2027-01-07', 'classType': '휴강',
    'body': '', 'updatedAt': None, 'lines': [], 'special': None,
}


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
        for k, v in (extra or []):
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    def _json(self, status, obj, extra=None):
        self._send(status, json.dumps(obj, ensure_ascii=False), extra=extra)

    def _cookies(self):
        out = {}
        for part in (self.headers.get('Cookie') or '').split(';'):
            if '=' in part:
                k, v = part.split('=', 1)
                out[k.strip()] = v.strip()
        return out

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        self.server.log.append(('GET', self.path))
        if u.path == '/api/team':
            self.server.team_gets += 1
            c = self._cookies()
            authed = (c.get('dot_team_read') == 'read-ok' or c.get('dot_coach_session') == 'coach-ok')
            if not authed or self.server.expire_cookie:
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': 'TV 읽기 코드를 입력해 주세요.'})
            if self.server.fail_team:
                return self._json(500, {'ok': False, 'error': 'upstream_error', 'message': '팀 저장소 오류'})
            return self._json(200, {'ok': True, 'expired': bool(self.server.expired), 'expiresAt': self.server.expires_at, 'team': self.server.team, 'nextSlot': getattr(self.server, 'next_slot', None)})
        if u.path == '/api/wod':
            d = (q.get('date') or [TODAY])[0]
            self.server.wod_dates.append(d)
            if getattr(self.server, 'wod_401', False):
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '회원 확인 후 이용해 주세요.'})
            if d == TODAY:
                return self._json(200, WOD_129)
            if d == '2027-01-05':
                return self._json(200, WOD_SPECIAL)
            if d == '2027-01-06':
                return self._json(200, WOD_NOTITLE)
            if d == '2027-01-07':
                return self._json(200, WOD_HOLIDAY)
            return self._json(404, {'ok': False, 'error': 'no_wod', 'message': d + ' 에는 등록된 WOD가 없어요.'})
        return self.static(u.path)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n) if n else b''
        self.server.log.append(('POST', self.path))
        if u.path != '/api/team':
            return self._json(404, {'ok': False})
        try:
            p = json.loads(raw.decode('utf-8') or '{}')
        except Exception:
            return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'body'})
        action = str(p.get('action') or '').strip().lower()
        if action == 'read_login':
            code = str(p.get('code') or '').strip()
            if len(code) != 8:
                return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'code', 'message': '8자리 코드를 입력해 주세요.'})
            if code.upper() == READ_CODE:
                return self._json(200, {'ok': True, 'authenticated': True, 'read': True},
                                  [('Set-Cookie', 'dot_team_read=read-ok; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000')])
            return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '읽기 코드가 올바르지 않습니다.'})
        if action == 'session':
            if self.server.fail_session:
                return self._json(500, {'ok': False, 'error': 'internal_error', 'message': '세션 확인 오류'})
            c = self._cookies()
            authed = (c.get('dot_team_read') == 'read-ok' or c.get('dot_coach_session') == 'coach-ok') and not self.server.expire_cookie
            return self._json(200, {'ok': True, 'authenticated': authed, 'coach': c.get('dot_coach_session') == 'coach-ok' and not self.server.expire_cookie, 'read': c.get('dot_team_read') == 'read-ok' and not self.server.expire_cookie})
        if action == 'logout':
            return self._json(200, {'ok': True}, [('Set-Cookie', 'dot_team_read=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0')])
        return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'action'})

    def static(self, path):
        rel = path.lstrip('/')
        if rel in ('tv', 'tv/'):
            rel = 'tv/index.html'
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


INTERVAL_INIT = """
(function () {
  window.__intervals = {};
  var si = window.setInterval.bind(window), ci = window.clearInterval.bind(window);
  window.setInterval = function (fn, ms) {
    var id = si(fn, ms);
    window.__intervals[id] = { ms: ms, active: true, fn: fn };
    return id;
  };
  window.clearInterval = function (id) {
    if (window.__intervals[id]) window.__intervals[id].active = false;
    return ci(id);
  };
  window.__activeIntervals = function (ms) {
    return Object.keys(window.__intervals).filter(function (id) {
      return window.__intervals[id].active && (ms == null || window.__intervals[id].ms === ms);
    }).length;
  };
  window.__triggerInterval = function (ms) {
    Object.keys(window.__intervals).forEach(function (id) {
      var e = window.__intervals[id];
      if (e.active && e.ms === ms) { try { e.fn(); } catch (err) {} }
    });
  };
  window.__timeouts = {};
  var st = window.setTimeout.bind(window), ct = window.clearTimeout.bind(window);
  window.setTimeout = function (fn, ms) {
    var id = st(function () {
      if (window.__timeouts[id]) window.__timeouts[id].active = false;
      try { fn(); } catch (err) {}
    }, ms);
    window.__timeouts[id] = { ms: ms, fn: fn, active: true };
    return id;
  };
  window.clearTimeout = function (id) { if (window.__timeouts[id]) window.__timeouts[id].active = false; return ct(id); };
  window.__pendingTimeouts = function (lo, hi) {
    return Object.keys(window.__timeouts).filter(function (id) {
      var e = window.__timeouts[id];
      return e.active && e.ms >= lo && e.ms <= hi;
    }).map(function (id) { return { id: id, ms: window.__timeouts[id].ms }; });
  };
  window.__runTimeout = function (id) {
    var e = window.__timeouts[id];
    if (e && e.active) { e.active = false; try { e.fn(); } catch (err) {} }
  };
})();
"""


def parse_mmss(text):
    import re
    m = re.search(r'(\d{2}):(\d{2})', text)
    if not m:
        return None
    return int(m.group(1)) * 60 + int(m.group(2))


def main():
    os.makedirs(SHOT_DIR, exist_ok=True)
    srv = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    srv.log = []
    srv.team_gets = 0
    srv.wod_dates = []
    srv.team = team_payload()
    srv.expired = False
    srv.expires_at = iso_utc(time.time() + 60 * 60)  # 지금부터 1시간 뒤 만료(테스트용) — 테스트를 돌리는 시각과 무관하게 살아 있음
    srv.next_slot = None
    srv.fail_team = False
    srv.expire_cookie = False
    srv.fail_session = False
    srv.wod_401 = False
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:%d' % srv.server_address[1]

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        errors = []

        def route(r):
            u = r.request.url
            if 'fonts.googleapis.com' in u or 'fonts.gstatic.com' in u:
                r.fulfill(status=200, content_type='text/css', body='')
            else:
                r.continue_()

        # ── 1) 미인증 /tv — 전체 TV 전용 읽기 코드 게이트 (다크 1280×720) ──
        ctx = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctx.add_init_script(INTERVAL_INIT)
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append('dark: ' + str(e)))
        page.route('**/*', route)
        wod_calls0 = len(srv.wod_dates)
        team_gets0 = srv.team_gets
        page.goto(base + '/tv?date=%s&theme=dark&xmas=0&season=off&refresh=120' % TODAY, wait_until='domcontentloaded')
        page.wait_for_selector('#tvGate:not([hidden])', timeout=8000)
        page.wait_for_timeout(400)
        g0 = page.evaluate("""() => ({
            gate: !document.getElementById('tvGate').hidden,
            lock: document.documentElement.getAttribute('data-tv-lock'),
            screenDisplay: getComputedStyle(document.getElementById('screen')).display,
            content: document.getElementById('content').textContent,
            teamPanelHidden: document.getElementById('teamPanel').hidden,
            legacyGate: document.querySelectorAll('#teamGate, #teamCodeInput, #teamCodeBtn, #teamGateMsg').length,
            title: document.getElementById('tvGateTitle').textContent,
            sub: document.querySelector('.tv-gate-sub').textContent,
            inputLen: document.getElementById('tvGateInput').maxLength,
            btn: document.getElementById('tvGateBtn').textContent,
            logoOk: (() => { const i = document.getElementById('tvGateLogo'); return !!i && i.complete && i.naturalWidth > 0 && getComputedStyle(i).display !== 'none'; })(),
            box: (() => { const r = document.getElementById('tvGate').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })(),
            focus: document.activeElement && document.activeElement.id
        })""")
        check('unauthenticated /tv → full TV read-code gate shown, #screen hidden, no WOD/team DOM',
              g0['gate'] and g0['lock'] == '1' and g0['screenDisplay'] == 'none' and g0['content'].strip() == '' and g0['teamPanelHidden'] and g0['legacyGate'] == 0, g0)
        check('gate content: "TV 전용 읽기 코드" + 1회 입력 안내(400일) + 8자리 입력칸 + 확인 + 정식 로고',
              g0['title'] == 'TV 전용 읽기 코드' and '최초 1회만 입력하면 WOD와 팀 편성이 함께 열려요' in g0['sub'] and '400일' in g0['sub']
              and g0['inputLen'] == 8 and g0['btn'] == '확인' and g0['logoOk'] and g0['focus'] == 'tvGateInput', g0)
        check('gate covers the full 1280×720 viewport', g0['box']['w'] >= 1280 and g0['box']['h'] >= 720, g0['box'])
        check('unauthenticated /tv does NOT fetch /api/wod or /api/team data before the code passes',
              len(srv.wod_dates) == wod_calls0 and srv.team_gets == team_gets0, (len(srv.wod_dates), wod_calls0, srv.team_gets, team_gets0))
        gate_colors = page.evaluate("""() => {
            const g = document.getElementById('tvGate'), t = document.getElementById('tvGateTitle'), b = document.getElementById('tvGateBtn'), c = document.querySelector('.tv-gate-card');
            return {
                bg: getComputedStyle(g).backgroundColor, title: getComputedStyle(t).color,
                btnBg: getComputedStyle(b).backgroundColor, btnColor: getComputedStyle(b).color,
                card: getComputedStyle(c).backgroundColor, border: getComputedStyle(c).borderColor
            };
        }""")
        check('dark gate uses brand charcoal #111111 + ivory #e6d5b8 (no champagne #D8C9AE / gold)',
              gate_colors['bg'] == 'rgb(17, 17, 17)' and gate_colors['btnBg'] == 'rgb(230, 213, 184)' and gate_colors['title'] == 'rgb(245, 242, 236)'
              and '216, 201, 174' not in str(gate_colors) and '230, 213, 184' not in gate_colors['bg'], gate_colors)
        page.screenshot(path=os.path.join(SHOT_DIR, 'tv_full_gate_dark_1280.png'))
        check('dark full-gate screenshot saved (downloads/tv_full_gate_dark_1280.png)', os.path.isfile(os.path.join(SHOT_DIR, 'tv_full_gate_dark_1280.png')))

        # ── 2) 게이트 포커스 중 단축키 차단 (H1 회귀: 코드의 I 가 i 단축키에 가로채이지 않는다) ──
        page.click('#tvGateInput')
        page.keyboard.type('AB12CI34', delay=25)
        typed_upper = page.evaluate("""() => ({
            val: document.getElementById('tvGateInput').value,
            info: document.getElementById('screen').classList.contains('mode-info'),
            infoHidden: document.getElementById('info').hidden,
            teamPanel: document.getElementById('teamPanel').hidden,
            locked: document.documentElement.getAttribute('data-tv-lock') === '1' && !document.getElementById('tvGate').hidden
        })""")
        check('H1: typing uppercase I (Shift+I) into the TV gate input is kept and does not toggle anything',
              typed_upper['val'] == 'AB12CI34' and not typed_upper['info'] and typed_upper['infoHidden'] and typed_upper['teamPanel'] and typed_upper['locked'], typed_upper)
        page.keyboard.press('Control+a')
        page.keyboard.press('Backspace')
        page.keyboard.type('ab12ci34', delay=30)
        typed_lower = page.evaluate("""() => ({
            val: document.getElementById('tvGateInput').value,
            info: document.getElementById('screen').classList.contains('mode-info'),
            infoHidden: document.getElementById('info').hidden,
            teamPanel: document.getElementById('teamPanel').hidden,
            locked: document.documentElement.getAttribute('data-tv-lock') === '1' && !document.getElementById('tvGate').hidden
        })""")
        check('H1: typing lowercase i into the TV gate input is not hijacked (value keeps i, nothing opens)',
              typed_lower['val'] == 'ab12ci34' and not typed_lower['info'] and typed_lower['infoHidden'] and typed_lower['teamPanel'] and typed_lower['locked'], typed_lower)

        # 입력칸 포커스 중: 단축키(i·g·t·r·s·c·방향키·Home·Esc)를 눌러도 아무 화면도 열리지 않는다
        page.keyboard.press('Control+a')
        page.keyboard.press('Backspace')
        view_before = page.evaluate("() => location.search")
        w_before_keys = len(srv.wod_dates)
        t_before_keys = srv.team_gets
        for k in ['i', 'g', 't', 'r', 's', 'c', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'Home', 'Escape']:
            page.keyboard.press(k)
        page.wait_for_timeout(350)
        f1 = page.evaluate("""() => ({
            gate: !document.getElementById('tvGate').hidden,
            lock: document.documentElement.getAttribute('data-tv-lock'),
            screenHidden: getComputedStyle(document.getElementById('screen')).display === 'none',
            info: !document.getElementById('info').hidden, team: !document.getElementById('teamPanel').hidden,
            timer: !document.getElementById('timerBar').hidden, infoMode: document.getElementById('screen').classList.contains('mode-info'),
            search: location.search
        })""")
        check('gate input focused: shortcut keys (i,g,t,r,s,c,arrows,Home,Esc) do nothing',
              f1['gate'] and f1['lock'] == '1' and f1['screenHidden'] and not f1['info'] and not f1['team'] and not f1['timer'] and not f1['infoMode']
              and f1['search'] == view_before and len(srv.wod_dates) == w_before_keys and srv.team_gets == t_before_keys, f1)

        # 입력칸 밖(본문) 포커스 중에도 게이트 활성 시 단축키는 모두 막힌다
        page.evaluate("() => { document.getElementById('tvGateInput').blur(); }")
        for k in ['i', 'I', 'g', 't', 'r', 's', 'c', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'Home', ' ']:
            page.keyboard.press(k)
        page.wait_for_timeout(350)
        f2 = page.evaluate("""() => ({
            gate: !document.getElementById('tvGate').hidden,
            lock: document.documentElement.getAttribute('data-tv-lock'),
            screenHidden: getComputedStyle(document.getElementById('screen')).display === 'none',
            info: !document.getElementById('info').hidden, team: !document.getElementById('teamPanel').hidden,
            timer: !document.getElementById('timerBar').hidden, infoMode: document.getElementById('screen').classList.contains('mode-info'),
            search: location.search
        })""")
        check('gate active with focus outside input: all shortcuts still blocked (gate stays, no view/date change)',
              f2['gate'] and f2['lock'] == '1' and f2['screenHidden'] and not f2['info'] and not f2['team'] and not f2['timer'] and not f2['infoMode']
              and f2['search'] == view_before and len(srv.wod_dates) == w_before_keys and srv.team_gets == t_before_keys, f2)

        # 틀린 코드 → 오류, 게이트 유지 · WOD 계속 숨김
        page.fill('#tvGateInput', 'ZZZZ9999')
        page.click('#tvGateBtn')
        page.wait_for_selector('#tvGateMsg:not([hidden])', timeout=4000)
        wrong = page.evaluate("""() => ({
            msg: document.getElementById('tvGateMsg').textContent,
            gate: !document.getElementById('tvGate').hidden,
            lock: document.documentElement.getAttribute('data-tv-lock'),
            screenHidden: getComputedStyle(document.getElementById('screen')).display === 'none',
            content: document.getElementById('content').textContent
        })""")
        check('wrong code → inline error, full gate stays, WOD still hidden & not fetched',
              '올바르지 않' in wrong['msg'] and wrong['gate'] and wrong['lock'] == '1' and wrong['screenHidden'] and wrong['content'].strip() == ''
              and len(srv.wod_dates) == w_before_keys, wrong)

        # 맞는 코드(문자 I 포함: ab12ci34) → read_login 쿠키 → 게이트 닫힘 → WOD 화면
        page.fill('#tvGateInput', 'ab12ci34')
        page.click('#tvGateBtn')
        page.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        page.wait_for_timeout(500)
        a1 = page.evaluate("""() => ({
            gateHidden: document.getElementById('tvGate').hidden,
            lock: document.documentElement.getAttribute('data-tv-lock'),
            screenDisplay: getComputedStyle(document.getElementById('screen')).display,
            state: document.getElementById('screen').dataset.state,
            content: document.getElementById('content').innerText,
            lines: document.querySelectorAll('#content .ln').length,
            teamOpen: !document.getElementById('teamPanel').hidden,
            ls: JSON.stringify(localStorage)
        })""")
        check('correct 8-char code with I (ab12ci34) → read_login cookie → gate closes and WOD screen renders',
              a1['gateHidden'] and a1['lock'] == '0' and a1['screenDisplay'] != 'none' and a1['state'] == 'wod'
              and 'Thruster' in a1['content'] and a1['lines'] >= 3 and not a1['teamOpen'], a1)
        check('no read code kept in localStorage (AB12CI34)', 'AB12CI34' not in a1['ls'].upper(), a1['ls'])
        page.screenshot(path=os.path.join(SHOT_DIR, 'tv_full_gate_after_login_1280.png'))
        check('after-login WOD screenshot saved (downloads/tv_full_gate_after_login_1280.png)', os.path.isfile(os.path.join(SHOT_DIR, 'tv_full_gate_after_login_1280.png')))
        page.wait_for_timeout(300)

        check('footer has 팀 button next to 타이머', page.is_visible('#teamBtn') and page.inner_text('#teamBtn') == '팀' and page.is_visible('#timerBtn'))
        near = page.evaluate("""() => {
            const t = document.getElementById('timerBtn'), m = document.getElementById('teamBtn'), i = document.getElementById('infoBtn');
            return { nextOfTimer: t.nextElementSibling === m, beforeInfo: m.nextElementSibling === i && i.previousElementSibling === m, order: [...document.querySelectorAll('.foot-right > button, .foot-right .tv-nav')].map(e => e.id || e.className) };
        }""")
        check('팀 button sits right of 타이머 (adjacent in footer DOM order)', near['nextOfTimer'] and near['beforeInfo'], near)
        check('WOD view initially: not landscape split, team panel hidden', page.evaluate("() => !document.getElementById('screen').classList.contains('is-landscape') && document.getElementById('teamPanel').hidden"))
        check('no analytics scripts on /tv', page.evaluate("""() => { const h = document.documentElement.innerHTML; return !/googletagmanager|gtag\\(|clarity\\.ms|connect\\.facebook\\.net|fbq\\(/i.test(h); }"""))

        # ── 2b) ↓ 로 팀 열기 — 게이트 통과 후에는 두 번째 코드 입력 없이 바로 팀 화면 ──
        page.keyboard.press('ArrowDown')
        page.wait_for_selector('#teamGrid:not([hidden])', timeout=6000)
        page.wait_for_timeout(500)
        st = page.evaluate("""() => ({
            land: document.getElementById('screen').classList.contains('is-landscape'),
            team: document.getElementById('screen').classList.contains('is-team'),
            panel: !document.getElementById('teamPanel').hidden,
            grid: !document.getElementById('teamGrid').hidden,
            cards: document.querySelectorAll('.team-card').length,
            legacyGate: document.querySelectorAll('#teamGate, #teamCodeInput, #teamCodeBtn, #teamGateMsg').length,
            gateHidden: document.getElementById('tvGate').hidden,
            active30: window.__activeIntervals(30000),
            aria: document.getElementById('teamBtn').getAttribute('aria-expanded')
        })""")
        check('ArrowDown opens team view: landscape split + is-team + teamPanel visible', st['land'] and st['team'] and st['panel'] and st['aria'] == 'true', st)
        check('after TV gate login, 팀 opens directly — no second code prompt (#teamGate gone) and 6 cards shown',
              st['grid'] and st['cards'] == 6 and st['legacyGate'] == 0 and st['gateHidden'], st)
        check('team polling interval 30000ms started while team panel open', st['active30'] == 1, st['active30'])
        check('team header: TEAM 편성 + meta "3인조 · 16명 · 6팀" + updated note',
              page.inner_text('.team-title') == 'TEAM 편성' and page.inner_text('#teamMeta') == '3인조 · 16명 · 6팀' and ('업데이트' in page.inner_text('#teamUpdated')),
              (page.inner_text('.team-title'), page.inner_text('#teamMeta'), page.inner_text('#teamUpdated')))
        check('classTime shown prominently (18:30 수업) + 16명 in top date badge',
              '18:30 수업' in page.inner_text('#landDate') and '16명' in page.inner_text('#landDate'), page.inner_text('#landDate'))
        names_on_tv = page.evaluate("() => [...document.querySelectorAll('.tc-member')].map(e => e.textContent)")
        check('all 16 names rendered in team order (TEAM A..F 6 cards)', names_on_tv == [n for t in TEAM_16 for n in t], names_on_tv)
        check('TEAM card headers show TEAM A..F + 3명/2명 badges', page.locator('.tc-name').all_inner_texts() == ['TEAM A', 'TEAM B', 'TEAM C', 'TEAM D', 'TEAM E', 'TEAM F']
              and page.locator('.tc-num').all_inner_texts() == ['3명', '3명', '3명', '3명', '2명', '2명'])

        # ── 3) Mock B 레이아웃 40:60 · 3×2 · 헤더 nowrap/무잘림 ──
        geo = page.evaluate("""() => {
            const c = document.getElementById('content').getBoundingClientRect();
            const p = document.getElementById('teamPanel').getBoundingClientRect();
            const cards = [...document.querySelectorAll('.team-card')].map(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; });
            const meta = document.getElementById('teamMeta');
            const heads = [...document.querySelectorAll('.tc-head')].map(e => ({ sw: e.scrollWidth, cw: e.clientWidth, ws: getComputedStyle(e).whiteSpace }));
            const metaR = meta.getBoundingClientRect();
            const titleR = document.querySelector('.team-title').getBoundingClientRect();
            const grid = document.getElementById('teamGrid');
            const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length;
            const memberFont = parseFloat(getComputedStyle(document.querySelector('.tc-member')).fontSize);
            const root = document.getElementById('screen');
            return {
                c: { x: c.x, y: c.y, w: c.width, h: c.height, right: c.right, bottom: c.bottom },
                p: { x: p.x, y: p.y, w: p.width, h: p.height, right: p.right, bottom: p.bottom },
                cards, cols, memberFont,
                meta: { text: meta.textContent, sw: meta.scrollWidth, cw: meta.clientWidth, ws: getComputedStyle(meta).whiteSpace, right: metaR.right, left: metaR.left },
                titleRight: titleR.right,
                heads,
                transform: root.style.transform,
                sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, iw: innerWidth, ih: innerHeight,
                panelOverflow: p.right > innerWidth + 0.5 || p.bottom > innerHeight + 0.5
            };
        }""")
        ratio = geo['c']['w'] / (geo['c']['w'] + geo['p']['w'])
        check('Mock B 40:60 — left WOD ~40% / right TEAM ~60%', 0.37 <= ratio <= 0.43 and geo['c']['right'] < geo['p']['x'], round(ratio, 3))
        check('team grid is 3 columns × 2 rows for 16명·6팀', geo['cols'] == 3 and len(geo['cards']) == 6
              and abs(geo['cards'][0]['y'] - geo['cards'][1]['y']) < 1 and abs(geo['cards'][1]['y'] - geo['cards'][2]['y']) < 1
              and geo['cards'][3]['y'] > geo['cards'][0]['y'] + 50
              and abs(geo['cards'][0]['x'] - geo['cards'][3]['x']) < 1 and geo['cards'][2]['x'] > geo['cards'][1]['x'] > geo['cards'][0]['x'],
              [(round(c['x']), round(c['y']), round(c['w']), round(c['h'])) for c in geo['cards']])
        check('cards fit inside viewport & panel (no clipping/overflow)',
              all(c['right'] <= geo['p']['right'] + 0.5 and c['bottom'] <= geo['p']['bottom'] + 0.5 and c['x'] >= geo['p']['x'] - 0.5 and c['bottom'] <= 720.5 for c in geo['cards'])
              and not geo['panelOverflow'] and geo['sw'] <= 1280 and geo['sh'] <= 720, geo['cards'])
        check('TEAM header pill "3인조 · 16명 · 6팀" is nowrap and not clipped (scrollWidth ≤ clientWidth)',
              geo['meta']['ws'] == 'nowrap' and geo['meta']['sw'] <= geo['meta']['cw'] + 1 and geo['meta']['right'] <= geo['p']['right'] + 0.5, geo['meta'])
        check('every TEAM card header is nowrap and not clipped (scrollWidth ≤ clientWidth)',
              all(h['ws'] == 'nowrap' and h['sw'] <= h['cw'] + 1 for h in geo['heads']), geo['heads'])
        check('names are large on TV (member font ≥ 28px at 1280×720)', geo['memberFont'] >= 28, geo['memberFont'])
        check('team view has rotation 0 (landscape 16:9 board fills 1280×720)', 'rotate(0deg)' in geo['transform'], geo['transform'])
        # 팀 화면은 /edit 브랜드 톤(차콜·아이보리 #e6d5b8 = rgb(230,213,184))만 쓰고, 스카이(#4CC9F0 = rgb(76,201,240)) 없음
        team_colors = page.evaluate("""() => {
            const btn = getComputedStyle(document.getElementById('teamBtn')).borderColor; // is-open 시 --team-accent(#e6d5b8)
            return [btn, ...['#teamMeta', '.tc-name', '.tc-num', '.team-empty-big'].map(sel => {
                const e = document.querySelector(sel); if (!e) return '';
                const cs = getComputedStyle(e); return cs.color + '|' + cs.backgroundColor + '|' + cs.borderColor;
            })].join(' ; ') + '|' + getComputedStyle(document.querySelector('.team-card')).borderColor;
        }""")
        check('team view uses /edit ivory brand accent (rgb(230, 213, 184)) and no sky (rgb(76, 201, 240))',
              '230, 213, 184' in team_colors and '76, 201, 240' not in team_colors, team_colors)

        # ── 4) 팀 화면 단축키: ←/→ 날짜 이동 차단 · ↓ 무시 · Esc/g 닫기 · ‹ › 버튼 숨김 ──
        wod_before = len([d for d in srv.wod_dates if d == '2026-12-30'])
        page.keyboard.press('ArrowRight')
        page.keyboard.press('ArrowLeft')
        page.keyboard.press('ArrowDown')
        page.wait_for_timeout(500)
        check('team view: ArrowRight/ArrowLeft do NOT navigate dates',
              len([d for d in srv.wod_dates if d == '2026-12-30']) == wod_before and 'date=2026-12-30' not in page.evaluate("() => location.search") and page.is_visible('#teamPanel'),
              page.evaluate("() => location.search"))
        nav_hidden = page.evaluate("() => getComputedStyle(document.querySelector('.tv-nav')).visibility")
        page.evaluate("() => { document.getElementById('navNext').click(); document.getElementById('navPrev').click(); }")
        page.wait_for_timeout(400)
        check('team view: ‹ › nav buttons hidden and clicking them does NOT change date',
              nav_hidden == 'hidden' and len([d for d in srv.wod_dates if d == '2026-12-30']) == wod_before and '2026-12-30' not in page.evaluate("() => location.search") and page.is_visible('#teamPanel'),
              (nav_hidden, page.evaluate("() => location.search")))
        page.keyboard.press('Escape')
        page.wait_for_timeout(500)
        check('Escape closes team view (panel hidden, is-team removed, polling stopped)',
              page.evaluate("() => document.getElementById('teamPanel').hidden && !document.getElementById('screen').classList.contains('is-team') && window.__activeIntervals(30000) === 0"))
        page.keyboard.press('g')
        page.wait_for_timeout(500)
        check('g (secondary) opens team view (cookie already valid → grid directly)', page.is_visible('#teamPanel') and page.is_visible('#teamGrid') and page.evaluate("() => window.__activeIntervals(30000)") == 1)
        page.keyboard.press('g')
        page.wait_for_timeout(400)
        check('g toggles team view closed', page.evaluate("() => document.getElementById('teamPanel').hidden && window.__activeIntervals(30000) === 0"))

        # ── 4b) 팀 화면 아무 곳 클릭 → 원래 WOD 복귀 (제외: 버튼·푸터·텍스트 선택) ──
        page.keyboard.press('ArrowDown')
        page.wait_for_timeout(600)
        check('4b setup: team view reopened for click-to-close',
              page.is_visible('#teamPanel') and page.evaluate("() => document.getElementById('screen').classList.contains('is-team')"))
        # 제외 ①: 푸터(#brandFooter)·버튼 클릭은 닫지 않는다
        page.evaluate("() => { document.getElementById('brandFooter').dispatchEvent(new MouseEvent('click', { bubbles: true })); document.getElementById('navPrev').click(); }")
        page.wait_for_timeout(300)
        check('click on #brandFooter / button does NOT close team view',
              page.is_visible('#teamPanel') and page.evaluate("() => document.getElementById('screen').classList.contains('is-team')"))
        # 제외 ②: 텍스트를 드래그 선택한 상태의 클릭은 닫지 않는다
        page.evaluate("""() => {
            const r = document.createRange(); r.selectNodeContents(document.querySelector('.tc-member'));
            const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
            document.getElementById('content').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        }""")
        page.wait_for_timeout(300)
        check('click while text is selected does NOT close team view',
              page.is_visible('#teamPanel') and page.evaluate("() => document.getElementById('screen').classList.contains('is-team')"))
        page.evaluate("() => window.getSelection().removeAllRanges()")
        # 클릭 ①: #teamPanel 클릭 → 닫히고 WOD 복귀
        page.click('#teamPanel')
        page.wait_for_timeout(500)
        cl1 = page.evaluate("""() => ({
            panelHidden: document.getElementById('teamPanel').hidden,
            isTeam: document.getElementById('screen').classList.contains('is-team'),
            isLand: document.getElementById('screen').classList.contains('is-landscape'),
            polling: window.__activeIntervals(30000),
            search: location.search,
            content: document.getElementById('content').innerText
        })""")
        check('click on #teamPanel closes team view → WOD back, is-team removed, polling stopped, ?team=1 gone',
              cl1['panelHidden'] and not cl1['isTeam'] and not cl1['isLand'] and cl1['polling'] == 0
              and 'team=1' not in cl1['search'] and 'Thruster' in cl1['content'], cl1)
        # 클릭 ②: #content(WOD 영역) 클릭도 닫는다
        page.keyboard.press('ArrowDown')
        page.wait_for_timeout(600)
        page.click('#content')
        page.wait_for_timeout(500)
        check('click on #content (WOD area) also closes team view',
              page.evaluate("() => document.getElementById('teamPanel').hidden && !document.getElementById('screen').classList.contains('is-team') && window.__activeIntervals(30000) === 0"))

        # ── 5) 30초 자동 확인 — 팀 화면일 때만 ──
        page.keyboard.press('ArrowDown')
        page.wait_for_timeout(600)
        gets0 = srv.team_gets
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        check('30s poll callback fetches GET /api/team once while open', srv.team_gets == gets0 + 1, (gets0, srv.team_gets))
        # 숨김 → 정지, 복귀 → 재개
        page.evaluate("""() => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
        }""")
        hidden_active = page.evaluate("() => window.__activeIntervals(30000)")
        check('hidden (tab/TV screen off) stops 30s polling immediately', hidden_active == 0, hidden_active)
        gets_h = srv.team_gets
        page.evaluate("""() => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
            document.dispatchEvent(new Event('visibilitychange'));
        }""")
        page.wait_for_timeout(400)
        check('visible again restarts polling + immediate fetch',
              page.evaluate("() => window.__activeIntervals(30000)") == 1 and srv.team_gets >= gets_h + 1, (srv.team_gets, gets_h))

        # ── 6) 타이머 계속 동작 + 팀 화면에 남은 시간 배지 ──
        page.keyboard.press('Escape')
        page.wait_for_timeout(400)
        page.keyboard.press('c')  # 타이머 열기
        page.wait_for_timeout(300)
        page.click('.timer-seg-btn[data-tmode="down"]')  # 카운트다운 (기본 10:00)
        page.wait_for_timeout(150)
        page.click('#timerRun')
        page.wait_for_timeout(1200)
        t_before = page.inner_text('#timerDisplay')
        check('countdown timer running before team view (≈09:59)', t_before in ('09:59', '09:58'), t_before)
        page.click('#teamBtn')  # 팀 화면으로 전환 (타이머는 계속)
        page.wait_for_timeout(800)
        badge = page.evaluate("""() => ({
            visible: !document.getElementById('teamTimerBadge').hidden,
            text: document.getElementById('teamTimerBadge').textContent,
            grid: !document.getElementById('teamGrid').hidden,
            timerBarHidden: document.getElementById('timerBar').hidden,
            timerBtn: document.getElementById('timerBtn').textContent
        })""")
        check('team view over running timer: team grid shown, timerBar hidden, small badge "타이머 실행 중 MM:SS" visible',
              badge['grid'] and badge['timerBarHidden'] and badge['visible'] and badge['text'].startswith('타이머 실행 중 ') and parse_mmss(badge['text']) is not None, badge)
        check('footer timer button shows remaining time while running (타이머 (MM:SS))', badge['timerBtn'].startswith('타이머 (') and parse_mmss(badge['timerBtn']) is not None, badge['timerBtn'])
        sec1 = parse_mmss(badge['text'])
        page.wait_for_timeout(1500)
        badge2 = page.evaluate("() => ({ visible: !document.getElementById('teamTimerBadge').hidden, text: document.getElementById('teamTimerBadge').textContent })")
        sec2 = parse_mmss(badge2['text'])
        check('timer keeps counting down in background while viewing team (badge decreases)', badge2['visible'] and sec2 is not None and sec1 is not None and sec2 < sec1, (sec1, sec2, badge2['text']))

        page.screenshot(path=os.path.join(SHOT_DIR, 'tv_team_live_dark_1280x720.png'))
        check('dark live team screenshot saved', os.path.isfile(os.path.join(SHOT_DIR, 'tv_team_live_dark_1280x720.png')))

        page.keyboard.press('Escape')
        page.wait_for_timeout(600)
        after_close = page.evaluate("""() => ({
            teamHidden: document.getElementById('teamPanel').hidden,
            timerBar: !document.getElementById('timerBar').hidden,
            timerText: document.getElementById('timerDisplay').textContent,
            runLabel: document.getElementById('timerRun').textContent,
            isTeam: document.getElementById('screen').classList.contains('is-team'),
            isLand: document.getElementById('screen').classList.contains('is-landscape')
        })""")
        check('closing team returns to running timer panel (not reset, still counting)',
              after_close['teamHidden'] and after_close['timerBar'] and after_close['isLand'] and not after_close['isTeam']
              and after_close['runLabel'] == '일시정지' and parse_mmss(after_close['timerText']) is not None and parse_mmss(after_close['timerText']) < 600,
              after_close)
        # 타이머 닫기 (c) → 원래 WOD
        page.keyboard.press('c')
        page.wait_for_timeout(500)

        # ── 7) 만료(expiresAt ≤ now) → "아직 팀이 없어요" ──
        srv.expired = True
        page.keyboard.press('ArrowDown')
        page.wait_for_timeout(700)
        exp = page.evaluate("""() => ({
            empty: !document.getElementById('teamEmpty').hidden,
            text: document.getElementById('teamEmpty').innerText,
            grid: document.getElementById('teamGrid').hidden,
            gate: document.querySelectorAll('#teamGate, #teamCodeInput').length === 0 && document.getElementById('tvGate').hidden
        })""")
        check('expired (expiresAt ≤ now) → "아직 팀이 없어요" empty state (grid hidden, no gate)', exp['empty'] and '아직 팀이 없어요' in exp['text'] and exp['grid'] and exp['gate'], exp)
        check('expired team empty note explains the class-start+50m expiry (수업 시작 50분)', '수업 시작 50분' in exp['text'], exp['text'])
        srv.expired = False
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        check('next 30s poll after fresh team appears → grid restores', page.is_visible('#teamGrid') and page.locator('.team-card').count() == 6)

        # ── 7b) M1: 클라이언트 만료 검사 (expiresAt 우선 → date+classTime KST+50분 → 레거시 updatedAt+90분) + 연결 지연 ──
        saved_fresh = srv.team
        saved_expires = srv.expires_at
        srv.expired = False  # 서버가 expired:false 라고 해도 화면이 스스로 만료 시각을 검사한다
        # ① expiresAt 이 이미 지났으면 이름을 내린다
        srv.expires_at = iso_utc(time.time() - 60)
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        cli_exp = page.evaluate("""() => ({
            empty: !document.getElementById('teamEmpty').hidden,
            text: document.getElementById('teamEmpty').innerText,
            grid: document.getElementById('teamGrid').hidden,
            updated: document.getElementById('teamUpdated').textContent,
            land: document.getElementById('landDate').textContent
        })""")
        check('M1①: past expiresAt hides stale team names even when server says expired:false',
              cli_exp['empty'] and '아직 팀이 없어요' in cli_exp['text'] and cli_exp['grid'] and cli_exp['updated'] == '' and '명' not in cli_exp['land'], cli_exp)
        srv.expires_at = saved_expires
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        check('M1: fresh poll restores grid after client-side expiry', page.is_visible('#teamGrid') and page.locator('.team-card').count() == 6)
        # ② expiresAt 이 없으면 date + classTime(KST) + 50분 — updatedAt 이 방금이어도 지난 수업이면 내린다
        srv.expires_at = None
        srv.team = dict(saved_fresh, date='2020-01-01', classTime='18:30', updatedAt=iso_utc(time.time()))
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        c2 = page.evaluate("() => ({ empty: !document.getElementById('teamEmpty').hidden, text: document.getElementById('teamEmpty').innerText, grid: document.getElementById('teamGrid').hidden })")
        check('M1②: no expiresAt → client computes date + classTime(KST) + 50m (2020-01-01 18:30 -> 19:20 past) and hides names',
              c2['empty'] and '아직 팀이 없어요' in c2['text'] and c2['grid'], c2)
        # ② 반대: date+classTime 이 미래 슬롯이면 updatedAt 이 아주 오래돼도(레거시 90분 지남) 아직 보여 준다
        today_kst = time.strftime('%Y-%m-%d', time.gmtime(time.time() + 9 * 3600))
        srv.team = dict(saved_fresh, date=today_kst, classTime='23:30', updatedAt=iso_utc(time.time() - 5 * 3600))
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        c2b = page.evaluate("() => ({ grid: !document.getElementById('teamGrid').hidden, cards: document.querySelectorAll('.team-card').length })")
        check('M1②: slot date+classTime wins over updatedAt (today 23:30 class still shown although updatedAt is 5h old)',
              c2b['grid'] and c2b['cards'] == 6, c2b)
        # ③ 슬롯(classTime)이 없는 레거시 레코드만 updatedAt + 90분
        srv.team = dict(saved_fresh, date='', classTime='', updatedAt=iso_utc(time.time() - 91 * 60))
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        c3 = page.evaluate("() => ({ empty: !document.getElementById('teamEmpty').hidden, text: document.getElementById('teamEmpty').innerText, grid: document.getElementById('teamGrid').hidden })")
        check('M1③: legacy record without slot → updatedAt + 90m (91m old hides names)',
              c3['empty'] and '아직 팀이 없어요' in c3['text'] and c3['grid'], c3)
        srv.team = saved_fresh
        srv.expires_at = saved_expires
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        check('M1: fresh poll restores grid after client-side expiry', page.is_visible('#teamGrid') and page.locator('.team-card').count() == 6)
        check('M1: fresh team shows 방금 업데이트 (no 지연 note)', '방금 업데이트' in page.inner_text('#teamUpdated') and '연결 지연' not in page.inner_text('#teamUpdated'), page.inner_text('#teamUpdated'))
        # 통신 오류 지속 + 30분 경과 → "방금 업데이트" 대신 "30분 전 업데이트 · 연결 지연 (마지막 확인 HH:MM:SS)"
        srv.fail_team = True
        page.evaluate("() => { window.__realNow = Date.now; Date.now = () => window.__realNow() + 30 * 60000; }")
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        stale = page.evaluate("""() => ({ updated: document.getElementById('teamUpdated').textContent, grid: !document.getElementById('teamGrid').hidden, cards: document.querySelectorAll('.team-card').length })""")
        check('M1: repeated fetch failure refreshes label → 30분 전 업데이트 + 연결 지연 + 마지막 확인 (not 방금 업데이트)',
              '30분 전 업데이트' in stale['updated'] and '연결 지연' in stale['updated'] and '마지막 확인' in stale['updated'] and '방금' not in stale['updated'] and stale['grid'] and stale['cards'] == 6, stale)
        # 통신 오류가 이어지는 동안 만료 시각(수업 시작+50분) 경과 → 팀 이름을 내리고 마지막 확인·연결 지연 안내
        page.evaluate("() => { Date.now = () => window.__realNow() + 91 * 60000; }")
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        down = page.evaluate("""() => ({ empty: !document.getElementById('teamEmpty').hidden, text: document.getElementById('teamEmpty').innerText, grid: document.getElementById('teamGrid').hidden, cards: document.querySelectorAll('.team-card').length, updated: document.getElementById('teamUpdated').textContent })""")
        check('M1: outage lasting past the expiry clears stale team names and shows 마지막 확인 · 연결 지연 안내',
              down['empty'] and '아직 팀이 없어요' in down['text'] and down['grid'] and down['cards'] == 0 and down['updated'] == '' and '마지막 확인' in down['text'] and '연결' in down['text'], down)
        page.evaluate("() => { Date.now = window.__realNow; }")
        srv.fail_team = False
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        check('M1: when connection recovers, grid returns and 지연 note disappears',
              page.is_visible('#teamGrid') and page.locator('.team-card').count() == 6 and '연결 지연' not in page.inner_text('#teamUpdated'), page.inner_text('#teamUpdated'))

        # ── 8) XSS 이름은 textContent 로만 ──
        xss = '<img src=x onerror=window.__tvxss=1>'
        saved_team = srv.team
        srv.team = dict(saved_team, teams=[[xss, '지연', '태호']] + [list(t) for t in TEAM_16[1:]])
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_timeout(500)
        xr = page.evaluate("""(xss) => ({
            imgs: document.querySelectorAll('#teamGrid img').length,
            flag: window.__tvxss === undefined ? null : window.__tvxss,
            texts: [...document.querySelectorAll('.tc-member')].map(e => e.textContent),
            hasRaw: [...document.querySelectorAll('.tc-member')].some(e => e.textContent === xss)
        })""", xss)
        check('TV team names rendered via textContent (no <img>, no onerror, raw text shown)', xr['imgs'] == 0 and xr['flag'] is None and xr['hasRaw'], xr)
        srv.team = saved_team
        page.keyboard.press('Escape')
        page.wait_for_timeout(400)

        # H1 회귀: 입력칸 밖에서는 i 단축키가 여전히 안내 화면을 여닫는다
        page.keyboard.press('i')
        page.wait_for_timeout(350)
        info_open = page.evaluate("() => ({ info: !document.getElementById('info').hidden, mode: document.getElementById('screen').classList.contains('mode-info') })")
        page.keyboard.press('i')
        page.wait_for_timeout(350)
        info_closed = page.evaluate("() => document.getElementById('info').hidden && !document.getElementById('screen').classList.contains('mode-info')")
        check('shortcut i still toggles the info screen when focus is NOT in an input', info_open['info'] and info_open['mode'] and info_closed, info_open)

        # ── 8b) 재로드(쿠키 유지) → 게이트 없이 바로 WOD, 팀도 두 번째 코드 없이 열림 ──
        page.goto(base + '/tv?date=%s&theme=dark&xmas=0&season=off&refresh=120' % TODAY, wait_until='domcontentloaded')
        page.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        page.wait_for_timeout(500)
        rl = page.evaluate("""() => ({
            gateHidden: document.getElementById('tvGate').hidden,
            lock: document.documentElement.getAttribute('data-tv-lock'),
            state: document.getElementById('screen').dataset.state,
            teamOpen: !document.getElementById('teamPanel').hidden,
            content: document.getElementById('content').innerText
        })""")
        check('reload with cookie → no gate, WOD opens directly',
              rl['gateHidden'] and rl['lock'] == '0' and rl['state'] == 'wod' and not rl['teamOpen'] and 'Thruster' in rl['content'], rl)
        page.click('#teamBtn')
        page.wait_for_selector('#teamGrid:not([hidden])', timeout=6000)
        page.wait_for_timeout(300)
        check('reload with cookie → 팀 button opens team grid directly (no second code prompt)',
              page.is_visible('#teamGrid') and page.locator('.team-card').count() == 6 and page.is_hidden('#tvGate')
              and page.evaluate("() => document.querySelectorAll('#teamGate, #teamCodeInput, #teamCodeBtn').length") == 0)

        # ── 8c) 팀 조회 중 401(쿠키 만료) → 전체 TV 게이트로 복귀하고 팀 이름·WOD 숨김 ──
        srv.expire_cookie = True
        page.evaluate("() => window.__triggerInterval(30000)")
        page.wait_for_selector('#tvGate:not([hidden])', timeout=5000)
        page.wait_for_timeout(300)
        ex = page.evaluate("""() => ({
            gate: !document.getElementById('tvGate').hidden,
            lock: document.documentElement.getAttribute('data-tv-lock'),
            screenHidden: getComputedStyle(document.getElementById('screen')).display === 'none',
            names: document.querySelectorAll('.tc-member').length,
            cards: document.querySelectorAll('.team-card').length,
            gridText: document.getElementById('teamGrid').textContent,
            content: document.getElementById('content').textContent,
            teamPanelHidden: document.getElementById('teamPanel').hidden,
            active30: window.__activeIntervals(30000)
        })""")
        check('401 during team fetch → full TV gate returns, team names and WOD hidden, polling stopped',
              ex['gate'] and ex['lock'] == '1' and ex['screenHidden'] and ex['names'] == 0 and ex['cards'] == 0
              and ex['gridText'] == '' and ex['content'] == '' and ex['teamPanelHidden'] and ex['active30'] == 0, ex)
        # 만료 후 다시 코드를 넣으면 게이트가 닫히고 팀 화면(보던 화면)과 WOD 가 다시 열린다
        srv.expire_cookie = False
        page.fill('#tvGateInput', 'AB12CI34')
        page.click('#tvGateBtn')
        page.wait_for_selector('#teamGrid:not([hidden])', timeout=8000)
        page.wait_for_timeout(500)
        re1 = page.evaluate("""() => ({
            gateHidden: document.getElementById('tvGate').hidden,
            lock: document.documentElement.getAttribute('data-tv-lock'),
            team: !document.getElementById('teamPanel').hidden,
            grid: !document.getElementById('teamGrid').hidden,
            cards: document.querySelectorAll('.team-card').length,
            content: document.getElementById('content').innerText
        })""")
        check('re-login after 401 → gate closes, team view resumes with 6 cards + WOD',
              re1['gateHidden'] and re1['lock'] == '0' and re1['team'] and re1['grid'] and re1['cards'] == 6 and 'Thruster' in re1['content'], re1)
        page.keyboard.press('Escape')
        page.wait_for_timeout(400)

        # ── 9) URL 파라미터 ?team=1 로 바로 열기 ──
        page.goto(base + '/tv?date=%s&theme=dark&xmas=0&season=off&team=1' % TODAY, wait_until='domcontentloaded')
        page.wait_for_selector('#teamGrid:not([hidden])', timeout=7000)
        check('?team=1 starts directly in team view (is-landscape is-team + grid)', page.evaluate("() => document.getElementById('screen').classList.contains('is-team') && document.getElementById('screen').classList.contains('is-landscape') && !document.getElementById('teamGrid').hidden"))
        ctx.close()

        # ── 10) 화이트 테마 1280×720 (쿠키 시드 → 바로 팀 그리드 + 타이머 배지) ──
        ctxw = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctxw.add_init_script(INTERVAL_INIT)
        ctxw.add_cookies([{'name': 'dot_team_read', 'value': 'read-ok', 'url': base}])
        pw_page = ctxw.new_page()
        pw_page.on('pageerror', lambda e: errors.append('white: ' + str(e)))
        pw_page.route('**/*', route)
        pw_page.goto(base + '/tv?date=%s&theme=white&xmas=0&season=off' % TODAY, wait_until='domcontentloaded')
        pw_page.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pw_page.wait_for_timeout(500)
        check('white theme applied', pw_page.evaluate("() => document.documentElement.getAttribute('data-theme')") == 'white')
        pw_page.keyboard.press('c')
        pw_page.wait_for_timeout(250)
        pw_page.click('.timer-seg-btn[data-tmode="down"]')
        pw_page.wait_for_timeout(150)
        pw_page.click('#timerRun')
        pw_page.wait_for_timeout(1000)
        pw_page.click('#teamBtn')
        pw_page.wait_for_timeout(900)
        wst = pw_page.evaluate("""() => {
            const c = document.getElementById('content').getBoundingClientRect();
            const p = document.getElementById('teamPanel').getBoundingClientRect();
            const cards = [...document.querySelectorAll('.team-card')].map(e => e.getBoundingClientRect());
            const meta = document.getElementById('teamMeta');
            return {
                grid: !document.getElementById('teamGrid').hidden,
                cards: cards.length,
                gridHidden: document.getElementById('teamGrid').hidden,
                ratio: c.width / (c.width + p.width),
                badge: document.getElementById('teamTimerBadge').textContent,
                badgeVisible: !document.getElementById('teamTimerBadge').hidden,
                metaW: meta.scrollWidth, metaC: meta.clientWidth,
                fits: cards.every(r => r.right <= p.right + 0.5 && r.bottom <= p.bottom + 0.5),
                bg: getComputedStyle(document.querySelector('.team-card')).backgroundColor,
                panelBorder: getComputedStyle(document.querySelector('.team-card')).borderColor
            };
        }""")
        check('white theme team view: 6 cards 3×2, 40:60, no clipping + running timer badge',
              wst['grid'] and wst['cards'] == 6 and 0.37 <= wst['ratio'] <= 0.43 and wst['fits'] and wst['metaW'] <= wst['metaC'] + 1 and wst['badgeVisible'] and wst['badge'].startswith('타이머 실행 중 '),
              wst)
        check('white theme card uses /edit white surface (#FBFAF7) with neutral border (no champagne/sky)',
              wst['bg'] == 'rgb(251, 250, 247)' and '216, 201, 174' not in wst['panelBorder'] and '76, 201, 240' not in wst['panelBorder'], (wst['bg'], wst['panelBorder']))
        pw_page.screenshot(path=os.path.join(SHOT_DIR, 'tv_team_live_white_1280x720.png'))
        check('white live team screenshot saved', os.path.isfile(os.path.join(SHOT_DIR, 'tv_team_live_white_1280x720.png')))
        ctxw.close()

        # ── 10b) 화이트 테마 전체 게이트 가독성 + 네트워크 오류(5xx) 구분 ──
        ctxg = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        pg = ctxg.new_page()
        pg.on('pageerror', lambda e: errors.append('white-gate: ' + str(e)))
        pg.route('**/*', route)
        pg.goto(base + '/tv?date=%s&theme=white&xmas=0&season=off' % TODAY, wait_until='domcontentloaded')
        pg.wait_for_selector('#tvGate:not([hidden])', timeout=8000)
        pg.wait_for_timeout(300)
        wg = pg.evaluate("""() => {
            const g = document.getElementById('tvGate'), b = document.getElementById('tvGateBtn'), t = document.getElementById('tvGateTitle');
            const sub = document.querySelector('.tv-gate-sub');
            const inp = document.getElementById('tvGateInput');
            const r = (el) => { const x = el.getBoundingClientRect(); return { left: x.left, right: x.right, top: x.top, bottom: x.bottom }; };
            const card = document.querySelector('.tv-gate-card');
            const cb = r(card), ib = r(inp), bb = r(b), tb = r(t), sb = r(sub);
            return {
                bg: getComputedStyle(g).backgroundColor, title: getComputedStyle(t).color, sub: getComputedStyle(sub).color,
                btnBg: getComputedStyle(b).backgroundColor, btnColor: getComputedStyle(b).color, inputColor: getComputedStyle(inp).color,
                inside: ib.left >= cb.left && bb.right <= cb.right + 0.5 && tb.left >= cb.left - 0.5 && tb.right <= cb.right + 0.5
                        && sb.left >= cb.left - 0.5 && sb.right <= cb.right + 0.5 && cb.left >= 0 && cb.right <= 1280 && cb.top >= 0 && cb.bottom <= 720,
                noChampagne: [g, b, t, inp, card].every(el => !/216, 201, 174|230, 213, 184/.test(getComputedStyle(el).backgroundColor + '|' + getComputedStyle(el).borderColor + '|' + getComputedStyle(el).color)),
                screenHidden: getComputedStyle(document.getElementById('screen')).display === 'none'
            };
        }""")
        check('white theme gate: white bg · black title · neutral #666 button · high contrast, no champagne/ivory',
              wg['bg'] == 'rgb(255, 255, 255)' and wg['title'] == 'rgb(17, 17, 17)' and wg['btnBg'] == 'rgb(102, 102, 102)'
              and wg['btnColor'] == 'rgb(255, 255, 255)' and wg['inputColor'] == 'rgb(17, 17, 17)' and wg['noChampagne'] and wg['screenHidden'], wg)
        check('white theme gate content fits inside the card and the 1280×720 viewport (no clipping)', wg['inside'], wg)
        pg.screenshot(path=os.path.join(SHOT_DIR, 'tv_full_gate_white_1280.png'))
        ctxg.close()

        # ── 10c) M7: 장애 시 WOD 우선 — 세션 확인(/api/team) 5xx 여도 WOD 는 그대로 뜨고, 팀만 잠긴다. 회복되면 자동으로 팀이 열린다
        ctxn = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctxn.add_init_script(INTERVAL_INIT)
        ctxn.add_cookies([{'name': 'dot_team_read', 'value': 'read-ok', 'url': base}])
        srv.fail_session = True
        pn = ctxn.new_page()
        pn.on('pageerror', lambda e: errors.append('net: ' + str(e)))
        pn.route('**/*', route)
        pn.goto(base + '/tv?date=%s&theme=dark&xmas=0&season=off' % TODAY, wait_until='domcontentloaded')
        pn.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pn.wait_for_timeout(400)
        ne = pn.evaluate("""() => ({
            gate: !document.getElementById('tvGate').hidden,
            lock: document.documentElement.getAttribute('data-tv-lock'),
            screenDisplay: getComputedStyle(document.getElementById('screen')).display,
            content: document.getElementById('content').innerText,
            retry: window.__pendingTimeouts(7500, 8500).length
        })""")
        check('M7: session check 5xx → WOD still renders (screen visible, gate hidden, Thruster shown) and a retry is scheduled',
              ne['gate'] is False and ne['lock'] == '0' and ne['screenDisplay'] != 'none'
              and 'Thruster' in ne['content'] and ne['retry'] >= 1, ne)
        pn.click('#teamBtn')
        pn.wait_for_timeout(300)
        team_locked = pn.evaluate("""() => ({ panel: !document.getElementById('teamPanel').hidden, grid: !document.getElementById('teamGrid').hidden,
            cards: document.querySelectorAll('.team-card').length, gets: 0 }) """)
        check('M7: during the outage the team view stays locked (team button cannot open it — no names shown)',
              team_locked['panel'] is False and team_locked['cards'] == 0, team_locked)
        srv.fail_session = False
        # 8초 재시도 타이머를 즉시 실행 — 회복되면 게이트 없이 자동으로 풀리고 팀 화면이 열린다
        retry_ids = pn.evaluate("() => window.__pendingTimeouts(7500, 8500).map(t => t.id)")
        pn.evaluate("(id) => window.__runTimeout(id)", retry_ids[0])
        pn.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pn.wait_for_timeout(500)
        rc = pn.evaluate("""() => ({ gateHidden: document.getElementById('tvGate').hidden, lock: document.documentElement.getAttribute('data-tv-lock'), state: document.getElementById('screen').dataset.state, content: document.getElementById('content').innerText, teamPanel: !document.getElementById('teamPanel').hidden }) """)
        check('M7: when /api/team recovers the retry unlocks the full TV (gate closed, WOD shown, team button works again)',
              rc['gateHidden'] and rc['lock'] == '0' and rc['state'] == 'wod' and 'Thruster' in rc['content'], rc)
        pn.click('#teamBtn')
        pn.wait_for_timeout(600)
        rc2 = pn.evaluate("""() => ({ panel: !document.getElementById('teamPanel').hidden, cards: document.querySelectorAll('.team-card').length }) """)
        check('M7: after recovery the team view opens normally (6 cards)', rc2['panel'] and rc2['cards'] == 6, rc2)
        ctxn.close()

        # ── 10d) M7: 세션은 통과했는데 팀 조회(GET /api/team)가 실패해도 WOD 는 보인다(?team=1 새로고침 포함) ──
        ctxf = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctxf.add_init_script(INTERVAL_INIT)
        ctxf.add_cookies([{'name': 'dot_team_read', 'value': 'read-ok', 'url': base}])
        srv.fail_team = True
        pf = ctxf.new_page()
        pf.on('pageerror', lambda e: errors.append('teamfail: ' + str(e)))
        pf.route('**/*', route)
        pf.goto(base + '/tv?date=%s&theme=dark&xmas=0&season=off&team=1' % TODAY, wait_until='domcontentloaded')
        pf.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pf.wait_for_timeout(700)
        tf = pf.evaluate("""() => ({ gate: !document.getElementById('tvGate').hidden, lock: document.documentElement.getAttribute('data-tv-lock'),
            state: document.getElementById('screen').dataset.state, content: document.getElementById('content').innerText,
            teamPanel: !document.getElementById('teamPanel').hidden, teamVisible: getComputedStyle(document.getElementById('teamPanel')).display !== 'none',
            url: location.search }) """)
        check('M7: GET /api/team failing on load (even with ?team=1) falls back to the WOD — no empty team panel covering it',
              tf['gate'] is False and tf['lock'] == '0' and tf['state'] == 'wod' and 'Thruster' in tf['content']
              and tf['teamPanel'] is False and tf['teamVisible'] is False and 'team=1' not in tf['url'], tf)
        srv.fail_team = False
        ctxf.close()

        # ── 18) v1.11.0: 만료 전 가장 이른 수업 즉시 표시 · 19:20 자동 교체(18:30→19:30) · /tv 에 초기화 없음 ──
        import datetime as _dt

        ctxZ = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctxZ.add_cookies([{'name': 'dot_team_read', 'value': 'read-ok', 'url': base}])
        ctxZ.add_init_script(INTERVAL_INIT)
        pz = ctxZ.new_page()
        pz.on('pageerror', lambda e: errors.append('slots: ' + str(e)))
        pz.route('**/*', route)
        now_s = int(time.time())
        srv.expired = False
        srv.team = team_payload()
        srv.expires_at = iso_utc(now_s + 3600)
        srv.next_slot = {'classDate': TODAY, 'classTime': '19:30', 'showFrom': iso_utc(now_s + 3600), 'expiresAt': iso_utc(now_s + 6600), 'teamCount': 2, 'memberCount': 5}
        pz.goto(base + '/tv?date=%s&theme=dark&xmas=0&season=off' % TODAY, wait_until='domcontentloaded')
        pz.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pz.wait_for_timeout(400)
        pz.click('#teamBtn')
        pz.wait_for_selector('#teamPanel:not([hidden])', timeout=5000)
        pz.wait_for_timeout(700)
        g = pz.evaluate("""() => ({
            emptyHidden: document.getElementById('teamEmpty').hidden,
            gridHidden: document.getElementById('teamGrid').hidden,
            cards: document.querySelectorAll('.team-card').length,
            names: [...document.querySelectorAll('.tc-member')].map(e => e.textContent),
            meta: document.getElementById('teamMeta').textContent,
            resetBtns: document.querySelectorAll('#resetBtn, .reset-btn, #resetConfirm').length,
            hasInitWord: document.getElementById('teamPanel').innerText.indexOf('초기화') >= 0,
            timers: window.__pendingTimeouts(3000000, 3700000)
        })""")
        check('v1.11.0 immediate display: earliest live slot (18:30) shown right away with no 10-min wait (6 cards · 민수 · 3인조 16명 6팀)',
              g['emptyHidden'] and not g['gridHidden'] and g['cards'] == 6 and '민수' in g['names']
              and g['meta'] == '3인조 · 16명 · 6팀', g)
        check('TV has NO 초기화 / reset button (coach /team only)', g['resetBtns'] == 0 and not g['hasInitWord'], g)
        check('TV schedules a transition timer at the active team expiresAt', len(g['timers']) >= 1, g['timers'])

        # 19:20 — 현재 팀 만료 경계: 예약된 타이머가 정각에 불러와 다음 슬롯(19:30)으로 자동 교체
        srv.expires_at = iso_utc(int(time.time()) + 5)
        srv.next_slot = {'classDate': TODAY, 'classTime': '19:30', 'showFrom': iso_utc(int(time.time()) + 5), 'expiresAt': iso_utc(int(time.time()) + 60 * 60), 'teamCount': 2, 'memberCount': 5}
        pz.evaluate("() => window.__triggerInterval(30000)")
        pz.wait_for_timeout(700)
        timers2 = pz.evaluate("() => window.__pendingTimeouts(4000, 8000)")
        check('active 18:30 team ending soon → transition timer scheduled at its expiresAt (and nextSlot.showFrom)', len(timers2) >= 1, timers2)
        team_1930 = team_payload()
        team_1930['classTime'] = '19:30'
        team_1930['teams'] = [['지민', '수연', '태호'], ['민수', '현우']]
        srv.team = team_1930
        srv.expires_at = iso_utc(int(time.time()) + 3000)
        srv.next_slot = {'classDate': TODAY, 'classTime': '20:30', 'showFrom': iso_utc(int(time.time()) + 3000), 'expiresAt': iso_utc(int(time.time()) + 5000), 'teamCount': 1, 'memberCount': 3}
        pz.evaluate("(id) => window.__runTimeout(id)", timers2[0]['id'])
        pz.wait_for_timeout(800)
        e2 = pz.evaluate("""() => ({ grid: !document.getElementById('teamGrid').hidden, cards: document.querySelectorAll('.team-card').length,
            names: [...document.querySelectorAll('.tc-member')].map(e => e.textContent), meta: document.getElementById('teamMeta').textContent,
            emptyHidden: document.getElementById('teamEmpty').hidden })""")
        check('19:20 boundary timer → TV auto-switches 18:30 → 19:30 team (2 cards · 지민·수연·태호·민수·현우 · old 도윤 gone · 3인조 5명 2팀)',
              e2['grid'] and e2['cards'] == 2 and e2['names'] == ['지민', '수연', '태호', '민수', '현우']
              and '도윤' not in e2['names'] and e2['meta'] == '3인조 · 5명 · 2팀' and e2['emptyHidden'], e2)
        # 스크린샷 tv_team_immediate_1280.png — 18:15 KST 인데도 18:30 팀이 바로 표시되는 1280×720 /tv 화면
        imm_team = team_payload()
        imm_team['updatedAt'] = '2026-12-29T09:00:00.000Z'
        srv.team = imm_team
        srv.expired = False
        srv.expires_at = '2026-12-29T10:20:00.000Z'
        srv.next_slot = {'classDate': '2026-12-29', 'classTime': '19:30', 'showFrom': '2026-12-29T10:20:00.000Z', 'expiresAt': '2026-12-29T11:20:00.000Z', 'teamCount': 2, 'memberCount': 5}
        fake_1815 = int(_dt.datetime(2026, 12, 29, 18, 15, tzinfo=_dt.timezone(_dt.timedelta(hours=9))).timestamp() * 1000)
        pz.evaluate("(ms) => { window.__realNow = window.__realNow || Date.now; Date.now = () => ms; window.__triggerInterval(30000); }", fake_1815)
        pz.wait_for_timeout(800)
        shot = pz.evaluate("""() => ({ grid: !document.getElementById('teamGrid').hidden, cards: document.querySelectorAll('.team-card').length,
            names: [...document.querySelectorAll('.tc-member')].map(e => e.textContent), emptyHidden: document.getElementById('teamEmpty').hidden })""")
        pz.screenshot(path=os.path.join(SHOT_DIR, 'tv_team_immediate_1280.png'))
        check('screenshot tv_team_immediate_1280.png: 18:15 /tv shows the 18:30 team immediately (no 10-min wait · 6 cards · 민수)',
              shot['grid'] and shot['cards'] == 6 and '민수' in shot['names'] and shot['emptyHidden']
              and os.path.isfile(os.path.join(SHOT_DIR, 'tv_team_immediate_1280.png')), shot)
        ctxZ.close()
        srv.next_slot = None
        srv.team = team_payload()
        srv.expired = False
        srv.expires_at = iso_utc(time.time() + 60 * 60)

        # ── 19) v1.13.0 팀별 시작 구역 배지 — /tv Team View (고대비 큰 배지 · 꺼짐/없음 숨김 · 화이트 테마 · XSS 안전) ──
        def zones_team(enabled=True, labels=None, assign=None, count=4, with_zones=True):
            t = team_payload()
            if with_zones:
                t['zones'] = {'enabled': enabled, 'count': count, 'labels': labels or {},
                              'assign': assign if assign is not None else ['1', '2', '3', '4', '', '']}
            return t

        ctxV = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctxV.add_init_script(INTERVAL_INIT)
        ctxV.add_cookies([{'name': 'dot_team_read', 'value': 'read-ok', 'url': base}])
        pv = ctxV.new_page()
        pv.on('pageerror', lambda e: errors.append('zones: ' + str(e)))
        pv.route('**/*', route)
        srv.expired = False
        srv.expires_at = iso_utc(time.time() + 3600)
        srv.next_slot = None
        srv.team = zones_team(True, {'1': '로잉', '3': '박스'}, ['1', '2', '3', '4', '', ''])
        pv.goto(base + '/tv?date=%s&theme=dark&xmas=0&season=off&team=1' % TODAY, wait_until='domcontentloaded')
        pv.wait_for_selector('#teamGrid:not([hidden])', timeout=8000)
        pv.wait_for_timeout(500)
        zv = pv.evaluate("""() => {
            const cards = [...document.querySelectorAll('.team-card')];
            const zb = cards.map(c => { const z = c.querySelector('.tc-zone'); if (!z) return null;
                const sub = c.querySelector('.tc-sub'); const v = c.querySelector('.tc-zone-v');
                return { v: v.textContent, sub: sub ? sub.textContent : '', children: [...c.children].map(x => x.className),
                    zFont: parseFloat(getComputedStyle(v).fontSize), subFont: sub ? parseFloat(getComputedStyle(sub).fontSize) : 0 }; });
            const first = cards[0].querySelector('.tc-zone'); const cs = getComputedStyle(first);
            const fv = getComputedStyle(first.querySelector('.tc-zone-v'));
            const nozone = cards[4];
            return { cards: cards.length, zb: zb, bg: cs.backgroundColor, fg: cs.color, fontSize: parseFloat(fv.fontSize), fontWeight: fv.fontWeight,
                tcFont: parseFloat(getComputedStyle(cards[0].querySelector('.tc-member')).fontSize), imgs: document.querySelectorAll('.tc-zone img').length,
                overflow: document.documentElement.scrollWidth > window.innerWidth,
                fallback: { name: (nozone.querySelector('.tc-name') || {}).textContent || '', num: (nozone.querySelector('.tc-num') || {}).textContent || '',
                    zone: !!nozone.querySelector('.tc-zone'), head: !!nozone.querySelector('.tc-head') } };
        }""")
        check('ZV1: /tv Team View flipped hierarchy — assigned teams show zone on top (로잉·2·박스·4) then sub TEAM A · 3명 then names; E/F fallback plain',
              zv['cards'] == 6 and [x['v'] if x else None for x in zv['zb']] == ['로잉', '2', '박스', '4', None, None]
              and [x['sub'] if x else None for x in zv['zb']] == ['TEAM A · 3명', 'TEAM B · 3명', 'TEAM C · 3명', 'TEAM D · 3명', None, None]
              and zv['zb'][0]['children'] == ['tc-zone', 'tc-sub', 'tc-list']
              and zv['zb'][0]['zFont'] > zv['zb'][0]['subFont'], zv['zb'])
        check('ZV1b: teams without a zone keep the old TEAM E/F header exactly (tc-head · tc-name TEAM E · tc-num 2명)',
              zv['fallback'] == {'name': 'TEAM E', 'num': '2명', 'zone': False, 'head': True}, zv['fallback'])
        check('ZV2: zone header is high-contrast ivory-on-charcoal (#e6d5b8 bg · #141311 text) with large bold text readable from afar (≥ 26px at 1280)',
              zv['bg'] == 'rgb(230, 213, 184)' and zv['fg'] == 'rgb(20, 19, 17)' and zv['fontSize'] >= 26 and int(zv['fontWeight']) >= 800
              and zv['fontSize'] >= zv['tcFont'] * 0.7 and not zv['overflow'],
              (zv['bg'], zv['fg'], zv['fontSize'], zv['tcFont'], zv['fontWeight'], zv['overflow']))
        pv.screenshot(path=os.path.join(SHOT_DIR, 'tv_team_zones_1280.png'))
        check('ZV screenshot tv_team_zones_1280.png saved', os.path.isfile(os.path.join(SHOT_DIR, 'tv_team_zones_1280.png')))

        srv.team = zones_team(False, {'1': '로잉'}, ['1', '2', '3', '4', '', ''])
        pv.evaluate("() => window.__triggerInterval(30000)")
        pv.wait_for_timeout(700)
        zd = pv.evaluate("() => ({ zones: document.querySelectorAll('.tc-zone').length, cards: document.querySelectorAll('.team-card').length })")
        check('ZV3: zones.enabled=false → zone badges hidden cleanly (6 cards still shown)', zd['zones'] == 0 and zd['cards'] == 6, zd)

        srv.team = zones_team(with_zones=False)
        pv.evaluate("() => window.__triggerInterval(30000)")
        pv.wait_for_timeout(700)
        zo = pv.evaluate("() => ({ zones: document.querySelectorAll('.tc-zone').length, cards: document.querySelectorAll('.team-card').length })")
        check('ZV4: old slot without zones renders as before (0 zone badges · 6 cards)', zo['zones'] == 0 and zo['cards'] == 6, zo)
        ctxV.close()

        ctxW2 = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctxW2.add_init_script(INTERVAL_INIT)
        ctxW2.add_cookies([{'name': 'dot_team_read', 'value': 'read-ok', 'url': base}])
        pv2 = ctxW2.new_page()
        pv2.on('pageerror', lambda e: errors.append('zones-white: ' + str(e)))
        pv2.route('**/*', route)
        srv.team = zones_team(True, {'1': '로잉', '2': '<img/src=x/onerror=window.__zxss=1>'}, ['1', '2', '3', '4', '', ''])
        pv2.goto(base + '/tv?date=%s&theme=white&xmas=0&season=off&team=1' % TODAY, wait_until='domcontentloaded')
        pv2.wait_for_selector('#teamGrid:not([hidden])', timeout=8000)
        pv2.wait_for_timeout(500)
        zw = pv2.evaluate("""() => { const z = document.querySelector('.tc-zone'); const cs = getComputedStyle(z);
            return { bg: cs.backgroundColor, fg: cs.color, texts: [...document.querySelectorAll('.tc-zone-v')].map(e => e.textContent),
                imgs: document.querySelectorAll('.tc-zone img, #teamGrid img').length, xss: window.__zxss === undefined ? null : window.__zxss }; }""")
        check('ZV5: white theme zone badge uses neutral #666 bg with white text (no champagne/ivory)', zw['bg'] == 'rgb(102, 102, 102)' and zw['fg'] == 'rgb(255, 255, 255)', (zw['bg'], zw['fg']))
        check('ZV6: zone label is rendered via textContent only — XSS-like label makes no <img> and runs no script',
              zw['imgs'] == 0 and zw['xss'] is None and zw['texts'][1] == '<img/src=x/onerror=window.__zxss=1>', zw)
        pv2.screenshot(path=os.path.join(SHOT_DIR, 'tv_team_zones_white_1280.png'))
        ctxW2.close()
        srv.team = team_payload()
        srv.expired = False
        srv.expires_at = iso_utc(time.time() + 60 * 60)

        # ── 24) PR #91: B1 스페셜 TITLE 도 회원 화면에서 숨김 · L4 title 없는 공개 응답에서도 /tv 정상 ──
        ctxT = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctxT.add_init_script(INTERVAL_INIT)
        ctxT.add_cookies([{'name': 'dot_team_read', 'value': 'read-ok', 'url': base}])
        pt = ctxT.new_page()
        pt.on('pageerror', lambda e: errors.append('pr91: ' + str(e)))
        pt.route('**/*', route)
        pt.goto(base + '/tv?date=2027-01-05&theme=dark&xmas=0&season=off&refresh=120', wait_until='domcontentloaded')
        pt.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pt.wait_for_timeout(600)
        reg = pt.evaluate("() => ({ text: document.getElementById('content').innerText.replace(/\\u00a0/g, ' '), toggle: !document.getElementById('specialToggle').hidden, dataSpecial: !!(window.__tvDebug ? true : (document.getElementById('specialToggle') && true)) })")
        check('B1: /tv regular day hides the sheet TITLE (정규 TITLE 비공개 not shown) and shows the body',
              '정규 TITLE 비공개' not in reg['text'] and '본문 첫줄' in reg['text'] and reg['toggle'], reg)
        pt.click('#specialToggle .seg-btn[data-view="special"]')
        pt.wait_for_timeout(600)
        sp = pt.evaluate("() => ({ text: document.getElementById('content').innerText.replace(/\\u00a0/g, ' '), view: document.getElementById('screen').dataset.view, titleEls: document.querySelectorAll('#content .ln-title').length })")
        check('B1: /tv special class ALSO hides TITLE — the special title is never rendered, body lines still show',
              sp['view'] == 'special' and '스페셜 제목 비공개' not in sp['text'] and '스페셜 본문 1' in sp['text'] and '10 Wall Ball' in sp['text'] and sp['titleEls'] == 0, sp)
        pt.goto(base + '/tv?date=2027-01-06&theme=dark&xmas=0&season=off&refresh=120', wait_until='domcontentloaded')
        pt.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pt.wait_for_timeout(500)
        nt = pt.evaluate("() => document.getElementById('content').innerText")
        check('L4: /tv renders fine when the public /api/wod response has no title key', '5x5 Deadlift' in nt, nt[:80])
        pt.goto(base + '/tv?date=2027-01-07&theme=dark&xmas=0&season=off&refresh=120', wait_until='domcontentloaded')
        pt.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pt.wait_for_timeout(500)
        hd = pt.evaluate("() => document.getElementById('content').innerText")
        check('B1/L4: an empty-body holiday day without title shows 휴강 (member-facing, no blank screen)', '휴강' in hd, hd[:80])
        ctxT.close()

        # ── 25) PR #95 L5: TV 가 401 을 받으면 '?key=' 안내 대신 코드 입력창(#tvGate)을 다시 띄운다 ──
        ctxL5 = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctxL5.add_init_script(INTERVAL_INIT)
        ctxL5.add_cookies([{'name': 'dot_team_read', 'value': 'read-ok', 'url': base}])
        pl5 = ctxL5.new_page()
        pl5.on('pageerror', lambda e: errors.append('l5: ' + str(e)))
        pl5.route('**/*', route)
        srv.wod_401 = True
        pl5.goto(base + '/tv?date=%s&theme=dark&xmas=0&season=off&refresh=120' % TODAY, wait_until='domcontentloaded')
        pl5.wait_for_selector('#tvGate:not([hidden])', timeout=8000)
        pl5.wait_for_timeout(400)
        l5 = pl5.evaluate("""() => ({ gate: !document.getElementById('tvGate').hidden,
            lock: document.documentElement.getAttribute('data-tv-lock'),
            gateMsg: document.getElementById('tvGateMsg').textContent,
            content: document.getElementById('content').innerText,
            hasKeyHint: document.getElementById('content').innerText.indexOf('?key') >= 0 || document.getElementById('content').innerText.indexOf('접근 키') >= 0,
            inputVisible: getComputedStyle(document.getElementById('tvGateInput')).display !== 'none' })""")
        check('L5: /api/wod 401 brings the TV gate back (code input) instead of the ?key= guidance',
              l5['gate'] and l5['lock'] == '1' and l5['inputVisible'] and not l5['hasKeyHint'] and '다시 코드' in l5['gateMsg'], l5)
        # 코드를 다시 넣으면 복구되어 WOD 가 다시 보인다
        srv.wod_401 = False
        pl5.fill('#tvGateInput', READ_CODE.lower())
        pl5.click('#tvGateBtn')
        pl5.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pl5.wait_for_timeout(400)
        l5b = pl5.evaluate("""() => ({ gateHidden: document.getElementById('tvGate').hidden, lock: document.documentElement.getAttribute('data-tv-lock'), content: document.getElementById('content').innerText })""")
        check('L5: re-entering the TV code from the gate recovers the WOD screen', l5b['gateHidden'] and l5b['lock'] == '0' and 'Thruster' in l5b['content'], l5b)
        ctxL5.close()

        # ── 26) 시즌 배지(● 새해) 탭 → 새해 테마 OFF/ON + 새로고침 유지 + 팀 클릭 복귀 무충돌 + 로고 다크/화이트 유지 ──
        ctxSS = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctxSS.add_init_script(INTERVAL_INIT)
        ctxSS.add_cookies([{'name': 'dot_team_read', 'value': 'read-ok', 'url': base}])
        pss = ctxSS.new_page()
        pss.on('pageerror', lambda e: errors.append('season: ' + str(e)))
        pss.route('**/*', route)
        pss.goto(base + '/tv?date=%s&theme=dark&xmas=0&season=newyear&refresh=120' % TODAY, wait_until='domcontentloaded')
        pss.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pss.wait_for_timeout(500)
        t0 = pss.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
            tag: c.tagName, type: c.getAttribute('type'), hidden: c.hidden, visible: !!c.getBoundingClientRect().width,
            text: c.textContent.trim(), pressed: c.getAttribute('aria-pressed'), newyear: document.documentElement.getAttribute('data-newyear'),
            theme: document.documentElement.getAttribute('data-theme') }; }""")
        check('season badge on /tv is a real <button type=button> labelled 새해 with aria-pressed=true on newyear theme',
              t0['tag'] == 'BUTTON' and t0['type'] == 'button' and not t0['hidden'] and t0['visible'] and t0['text'] == '새해'
              and t0['pressed'] == 'true' and t0['newyear'] == '1' and t0['theme'] == 'dark', t0)
        pss.click('#seasonChip')
        pss.wait_for_timeout(200)
        t1 = pss.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
            hidden: c.hidden, visible: !!c.getBoundingClientRect().width, pressed: c.getAttribute('aria-pressed'),
            off: c.classList.contains('is-off'), newyear: document.documentElement.getAttribute('data-newyear'),
            theme: document.documentElement.getAttribute('data-theme'),
            stored: (() => { try { return localStorage.getItem('dot_season_off:newyear'); } catch (e) { return 'ERR'; } })() }; }""")
        check('tapping ● 새해 on /tv turns the newyear theme OFF, keeps the badge faintly visible, and does not toggle theme',
              t1['newyear'] == '0' and t1['pressed'] == 'false' and t1['off'] and t1['visible'] and not t1['hidden']
              and t1['theme'] == 'dark' and t1['stored'] == '1', t1)
        pss.reload(wait_until='domcontentloaded')
        pss.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        pss.wait_for_timeout(500)
        t2 = pss.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
            hidden: c.hidden, pressed: c.getAttribute('aria-pressed'), off: c.classList.contains('is-off'),
            newyear: document.documentElement.getAttribute('data-newyear'),
            stored: (() => { try { return localStorage.getItem('dot_season_off:newyear'); } catch (e) { return 'ERR'; } })() }; }""")
        check('season OFF persists across /tv reload (faint badge, aria-pressed=false, data-newyear=0)',
              t2['newyear'] == '0' and t2['pressed'] == 'false' and t2['off'] and not t2['hidden'] and t2['stored'] == '1', t2)
        pss.click('#seasonChip')
        pss.wait_for_timeout(200)
        t3 = pss.evaluate("""() => { const c = document.getElementById('seasonChip'); return {
            pressed: c.getAttribute('aria-pressed'), off: c.classList.contains('is-off'),
            newyear: document.documentElement.getAttribute('data-newyear'),
            stored: (() => { try { return localStorage.getItem('dot_season_off:newyear'); } catch (e) { return 'ERR'; } })() }; }""")
        check('tapping the faint badge again turns the /tv newyear theme back ON (storage cleared)',
              t3['newyear'] == '1' and t3['pressed'] == 'true' and not t3['off'] and t3['stored'] is None, t3)
        # 로고 탭 = 다크/화이트 전환 유지 (화이트에서는 새해 테마·배지 숨김, 다크로 돌아오면 그대로 ON)
        pss.click('#brandLogo')
        pss.wait_for_timeout(250)
        t4 = pss.evaluate("""() => ({ theme: document.documentElement.getAttribute('data-theme'), newyear: document.documentElement.getAttribute('data-newyear'),
            chipDisplay: getComputedStyle(document.getElementById('seasonChip')).display })""")
        check('logo tap on /tv still toggles dark→white; newyear state kept and badge hidden in white',
              t4['theme'] == 'white' and t4['newyear'] == '1' and t4['chipDisplay'] == 'none', t4)
        pss.click('#brandLogo')
        pss.wait_for_timeout(250)
        t5 = pss.evaluate("""() => ({ theme: document.documentElement.getAttribute('data-theme'), newyear: document.documentElement.getAttribute('data-newyear'),
            chipDisplay: getComputedStyle(document.getElementById('seasonChip')).display })""")
        check('logo tap toggles white→dark on /tv and the season badge returns',
              t5['theme'] == 'dark' and t5['newyear'] == '1' and t5['chipDisplay'] != 'none', t5)
        # 팀 화면(아무 곳 클릭 → WOD 복귀)과 무충돌: 팀 화면에서 배지를 눌러도 팀 화면이 유지된다
        pss.keyboard.press('g')
        pss.wait_for_timeout(700)
        check('26 setup: team view opened for chip-click test',
              pss.is_visible('#teamPanel') and pss.evaluate("() => document.getElementById('screen').classList.contains('is-team')"))
        pss.click('#seasonChip')
        pss.wait_for_timeout(300)
        t6 = pss.evaluate("""() => ({ panelHidden: document.getElementById('teamPanel').hidden,
            isTeam: document.getElementById('screen').classList.contains('is-team'),
            newyear: document.documentElement.getAttribute('data-newyear'),
            pressed: document.getElementById('seasonChip').getAttribute('aria-pressed') })""")
        check('tapping ● 새해 inside team view toggles the season OFF without closing the team view',
              not t6['panelHidden'] and t6['isTeam'] and t6['newyear'] == '0' and t6['pressed'] == 'false', t6)
        pss.click('#seasonChip')
        pss.wait_for_timeout(250)
        pss.click('#teamPanel')
        pss.wait_for_timeout(500)
        t7 = pss.evaluate("""() => ({ panelHidden: document.getElementById('teamPanel').hidden,
            isTeam: document.getElementById('screen').classList.contains('is-team'),
            content: document.getElementById('content').innerText, newyear: document.documentElement.getAttribute('data-newyear') })""")
        check('clicking the team panel afterward still closes team view → WOD back (PR #84 intact)',
              t7['panelHidden'] and not t7['isTeam'] and 'Thruster' in t7['content'] and t7['newyear'] == '1', t7)
        # 시즌 기간이 아니면(?season=off) 배지는 기존대로 숨김
        pss.goto(base + '/tv?date=%s&theme=dark&xmas=0&season=off&refresh=120' % TODAY, wait_until='domcontentloaded')
        pss.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        t8 = pss.evaluate("""() => ({ hidden: document.getElementById('seasonChip').hidden, newyear: document.documentElement.getAttribute('data-newyear') })""")
        check('outside the season (?season=off) the /tv season badge stays hidden as before', t8['hidden'] and t8['newyear'] == '0', t8)
        ctxSS.close()

        check('no JS page errors', len(errors) == 0, errors[:3])
        browser.close()

    srv.shutdown()
    fails = [r for r in RESULTS if not r[1]]
    print('\nRESULT: %d/%d passed%s' % (len(RESULTS) - len(fails), len(RESULTS), '' if not fails else ' · %d FAILED' % len(fails)))
    sys.exit(0 if not fails else 1)


if __name__ == '__main__':
    main()
