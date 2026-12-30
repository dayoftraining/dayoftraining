#!/usr/bin/env python3
"""/tv 팀 보기 통합 테스트 (Playwright · 1280×720 · dark/white · Mock B 40:60 · 3×2)

    python3 tests/tv-team.test.py [스크린샷_폴더]

  · 푸터 '팀' 버튼 · ↓/g 열기 · Esc 닫기 · 팀 화면에서 ←/→ 날짜 이동 차단
  · GET /api/team 401 → TV 읽기 코드 입력 → read_login 쿠키 → 200 → 팀 카드 3×2
  · 16명 · 6팀 헤더 nowrap·무잘림 · 왼쪽 WOD 40% : 오른쪽 TEAM 60% · 카드 3열 2행
  · 타이머는 팀 보는 동안 계속 돌고 상단 배지에 남은 시간 표시 · 30초 자동 확인은 팀 화면일 때만
  · 수업 시작+50분 만료(expiresAt ≤ now) → "아직 팀이 없어요" · XSS textContent · 추적 코드 없음
  · H1: 팀 코드 입력칸에 I/i 입력이 안내 화면 단축키에 가로채이지 않음 (코드 AB12CI34 로 실제 로그인)
  · M1: 클라이언트 만료 검사(① expiresAt ② date+classTime KST+50분 ③ 레거시 updatedAt+90분) · 통신 오류 지속 시 "방금 업데이트" 대신 연결 지연·마지막 확인 안내
  · Low: 팀 화면에서 ‹ › 날짜 이동 버튼 숨김·차단
  · 스크린샷: tv_team_code_gate_1280x720.png / tv_team_live_dark_1280x720.png / tv_team_live_white_1280x720.png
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
            if c.get('dot_team_read') != 'read-ok' and c.get('dot_coach_session') != 'coach-ok':
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': 'TV 읽기 코드를 입력해 주세요.'})
            if self.server.fail_team:
                return self._json(500, {'ok': False, 'error': 'upstream_error', 'message': '팀 저장소 오류'})
            return self._json(200, {'ok': True, 'expired': bool(self.server.expired), 'expiresAt': self.server.expires_at, 'team': self.server.team})
        if u.path == '/api/wod':
            d = (q.get('date') or [TODAY])[0]
            self.server.wod_dates.append(d)
            if d == TODAY:
                return self._json(200, WOD_129)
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
            c = self._cookies()
            return self._json(200, {'ok': True, 'authenticated': c.get('dot_team_read') == 'read-ok' or c.get('dot_coach_session') == 'coach-ok'})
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
    srv.fail_team = False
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

        # ── 1) 다크 1280×720 ──
        ctx = browser.new_context(viewport={'width': 1280, 'height': 720}, device_scale_factor=1, locale='ko-KR')
        ctx.add_init_script(INTERVAL_INIT)
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append('dark: ' + str(e)))
        page.route('**/*', route)
        page.goto(base + '/tv?date=%s&theme=dark&xmas=0&refresh=120' % TODAY, wait_until='domcontentloaded')
        page.wait_for_function("() => document.getElementById('screen').dataset.state === 'wod'", timeout=8000)
        page.wait_for_timeout(700)

        check('footer has 팀 button next to 타이머', page.is_visible('#teamBtn') and page.inner_text('#teamBtn') == '팀' and page.is_visible('#timerBtn'))
        near = page.evaluate("""() => {
            const t = document.getElementById('timerBtn'), m = document.getElementById('teamBtn'), i = document.getElementById('infoBtn');
            return { nextOfTimer: t.nextElementSibling === m, beforeInfo: m.nextElementSibling === i && i.previousElementSibling === m, order: [...document.querySelectorAll('.foot-right > button, .foot-right .tv-nav')].map(e => e.id || e.className) };
        }""")
        check('팀 button sits right of 타이머 (adjacent in footer DOM order)', near['nextOfTimer'] and near['beforeInfo'], near)
        check('WOD view initially: not landscape split, team panel hidden', page.evaluate("() => !document.getElementById('screen').classList.contains('is-landscape') && document.getElementById('teamPanel').hidden"))
        check('no analytics scripts on /tv', page.evaluate("""() => { const h = document.documentElement.innerHTML; return !/googletagmanager|gtag\\(|clarity\\.ms|connect\\.facebook\\.net|fbq\\(/i.test(h); }"""))

        # ── 2) ↓ 로 팀 열기 → 401 → 읽기 코드 게이트 ──
        page.keyboard.press('ArrowDown')
        page.wait_for_timeout(700)
        st = page.evaluate("""() => ({
            land: document.getElementById('screen').classList.contains('is-landscape'),
            team: document.getElementById('screen').classList.contains('is-team'),
            panel: !document.getElementById('teamPanel').hidden,
            gate: !document.getElementById('teamGate').hidden,
            grid: !document.getElementById('teamGrid').hidden,
            input: !!document.getElementById('teamCodeInput'),
            active30: window.__activeIntervals(30000),
            aria: document.getElementById('teamBtn').getAttribute('aria-expanded')
        })""")
        check('ArrowDown opens team view: landscape split + is-team + teamPanel visible', st['land'] and st['team'] and st['panel'] and st['aria'] == 'true', st)
        check('GET /api/team 401 without cookie → TV read-code gate shown (8-char input)', st['gate'] and st['input'] and not st['grid'], st)
        check('no read code in localStorage', 'AB12CD34' not in page.evaluate("() => JSON.stringify(localStorage)").upper())
        page.screenshot(path=os.path.join(SHOT_DIR, 'tv_team_code_gate_1280x720.png'))
        check('code gate screenshot saved', os.path.isfile(os.path.join(SHOT_DIR, 'tv_team_code_gate_1280x720.png')))
        check('team polling interval 30000ms started while team panel open', st['active30'] == 1, st['active30'])

        # ── H1: 팀 코드 입력칸에서 i / I 가 안내 화면 단축키에 가로채이지 않는다 ──
        page.click('#teamCodeInput')
        page.keyboard.type('AB12CI34', delay=25)
        typed_upper = page.evaluate("() => ({ val: document.getElementById('teamCodeInput').value, info: document.getElementById('screen').classList.contains('mode-info'), infoHidden: document.getElementById('info').hidden, teamPanel: !document.getElementById('teamPanel').hidden })")
        check('H1: typing uppercase I (Shift+I) into the TV code input is kept and does not toggle info',
              typed_upper['val'] == 'AB12CI34' and not typed_upper['info'] and typed_upper['infoHidden'] and typed_upper['teamPanel'], typed_upper)
        page.keyboard.press('Control+a')
        page.keyboard.press('Backspace')
        page.keyboard.type('ab12ci34', delay=30)
        typed_lower = page.evaluate("() => ({ val: document.getElementById('teamCodeInput').value, info: document.getElementById('screen').classList.contains('mode-info'), infoHidden: document.getElementById('info').hidden, teamPanel: !document.getElementById('teamPanel').hidden })")
        check('H1: typing lowercase i into the TV code input is not hijacked (value keeps i, info screen stays closed)',
              typed_lower['val'] == 'ab12ci34' and not typed_lower['info'] and typed_lower['infoHidden'] and typed_lower['teamPanel'], typed_lower)

        # 틀린 코드 → 오류, 게이트 유지
        page.fill('#teamCodeInput', 'ZZZZ9999')
        page.click('#teamCodeBtn')
        page.wait_for_selector('#teamGateMsg:not([hidden])', timeout=4000)
        check('wrong read code → inline error, still gated', '올바르지 않' in page.inner_text('#teamGateMsg') and page.is_visible('#teamGate'))

        # 맞는 코드 → read_login → 팀 카드 (코드에 I 포함: ab12ci34)
        page.fill('#teamCodeInput', 'ab12ci34')
        page.click('#teamCodeBtn')
        page.wait_for_selector('#teamGrid:not([hidden])', timeout=6000)
        page.wait_for_timeout(500)
        check('correct 8-char read code with I (ab12ci34) → read_login cookie → team grid visible (6 cards)',
              page.is_visible('#teamGrid') and page.locator('.team-card').count() == 6 and page.is_hidden('#teamGate'))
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
            return ['#teamMeta', '.tc-name', '.tc-num', '.team-empty-big', '.team-gate-btn'].map(sel => {
                const e = document.querySelector(sel); if (!e) return '';
                const cs = getComputedStyle(e); return cs.color + '|' + cs.backgroundColor + '|' + cs.borderColor;
            }).join(' ; ') + '|' + getComputedStyle(document.querySelector('.team-card')).borderColor;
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
            gate: document.getElementById('teamGate').hidden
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

        # ── 9) URL 파라미터 ?team=1 로 바로 열기 ──
        page.goto(base + '/tv?date=%s&theme=dark&xmas=0&team=1' % TODAY, wait_until='domcontentloaded')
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
        pw_page.goto(base + '/tv?date=%s&theme=white&xmas=0' % TODAY, wait_until='domcontentloaded')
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

        check('no JS page errors', len(errors) == 0, errors[:3])
        browser.close()

    srv.shutdown()
    fails = [r for r in RESULTS if not r[1]]
    print('\nRESULT: %d/%d passed%s' % (len(RESULTS) - len(fails), len(RESULTS), '' if not fails else ' · %d FAILED' % len(fails)))
    sys.exit(0 if not fails else 1)


if __name__ == '__main__':
    main()
