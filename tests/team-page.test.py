#!/usr/bin/env python3
"""/team 팀 편성 페이지 통합 테스트 (Playwright + 로컬 목 API)

    python3 tests/team-page.test.py [스크린샷_폴더]

  · 코치 PIN 로그인(400일 HttpOnly 쿠키) · 잠금(로그아웃) · 틀린 PIN 오류
  · 일괄 붙여넣기(쉼표·줄바꿈·띄어쓰기) + 칩 삭제 · 성 자동 제거 없음 · "이름만 입력" 안내
  · 중복 이름 경고 · 팀 크기 2/3/4인조 전용 · 정확한 나머지 분배(n=1..16 전수) · 랜덤 섞기 · 탭↔탭 교환
  · 수업 시간 기본값(가장 가까운 정규 슬롯) · TV에 띄우기(버전·시각·90분 안내) · 409 충돌 처리
  · XSS: 모든 이름은 textContent 로만 렌더 · 390px/320px 가로 넘침 없음 · 추적 코드 없음
  · 스크린샷: team_login_mobile_390.png / team_builder_mobile_390.png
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
COACH_PIN = '1234'
COOKIE_COACH = 'coach-ok'

NAMES_16 = ['민수', '지연', '태호', '서연', '현우', '유진', '도윤', '하은',
            '준서', '수빈', '시우', '다은', '예린', '건우', '채원', '동훈']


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
        raw = self.headers.get('Cookie') or ''
        for part in raw.split(';'):
            if '=' in part:
                k, v = part.split('=', 1)
                out[k.strip()] = v.strip()
        return out

    def _coach(self):
        return self._cookies().get('dot_coach_session') == COOKIE_COACH

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        self.server.log.append(('GET', self.path))
        if u.path == '/api/team':
            if not self._coach():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '코치 PIN 으로 로그인해 주세요.'})
            team = self.server.team
            expired = True
            if team:
                try:
                    ts = time.mktime(time.strptime(team['updatedAt'][:19], '%Y-%m-%dT%H:%M:%S'))
                    expired = self.server.force_expired or (time.time() - ts > 90 * 60)
                except Exception:
                    expired = True
            return self._json(200, {'ok': True, 'expired': expired, 'team': team})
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
            return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'body', 'message': '요청 본문이 JSON 이 아닙니다.'})
        action = str(p.get('action') or '').strip().lower()

        if action == 'session':
            if self._coach():
                return self._json(200, {'ok': True, 'authenticated': True, 'coach': True},
                                  [('Set-Cookie', 'dot_coach_session=%s; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000' % COOKIE_COACH)])
            return self._json(200, {'ok': True, 'authenticated': False, 'coach': False, 'read': False})

        if action == 'login':
            if p.get('pin') == COACH_PIN:
                return self._json(200, {'ok': True, 'authenticated': True, 'coach': True},
                                  [('Set-Cookie', 'dot_coach_session=%s; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000' % COOKIE_COACH)])
            return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': 'PIN 이 올바르지 않습니다.'})

        if action == 'logout':
            return self._json(200, {'ok': True}, [
                ('Set-Cookie', 'dot_coach_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'),
                ('Set-Cookie', 'dot_team_read=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'),
            ])

        if action == 'save':
            if not self._coach():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '코치 PIN 으로 로그인해 주세요.'})
            self.server.saves.append(p)
            if self.server.reject_next_conflict:
                self.server.reject_next_conflict = False
                return self._json(409, {'ok': False, 'error': 'conflict', 'message': '다른 기기에서 먼저 바꿨어요.'})
            ts = p.get('teamSize')
            if ts not in (2, 3, 4):
                return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'teamSize', 'message': '팀 크기는 2인조, 3인조, 4인조 중 하나여야 합니다.'})
            cur_ver = (self.server.team or {}).get('version', 0)
            if int(p.get('version') or 0) != cur_ver:
                return self._json(409, {'ok': False, 'error': 'conflict', 'message': '다른 기기에서 먼저 바꿨어요.'})
            teams = p.get('teams') or []
            names = [n for t in teams for n in t]
            dups = []
            for n in names:
                if names.count(n) >= 2 and n not in dups:
                    dups.append(n)
            team = {
                'date': p.get('date') or '2026-12-29',
                'classTime': p.get('classTime') or '',
                'teamSize': ts,
                'teams': teams,
                'updatedAt': time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime()),
                'updatedBy': p.get('updatedBy') or 'coach',
                'version': cur_ver + 1,
            }
            self.server.team = team
            return self._json(200, {'ok': True, 'created': cur_ver == 0, 'expired': False, 'team': team, 'duplicates': dups})

        return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'action', 'message': '알 수 없는 action 입니다.'})

    def static(self, path):
        rel = path.lstrip('/')
        if rel in ('team', 'team/'):
            rel = 'team/index.html'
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


def expected_sizes(n, size):
    if n <= 0:
        return []
    if size == 2:
        cnt = max(1, n // 2)
    else:
        cnt = max(1, -(-n // size))
    base, rem = divmod(n, cnt)
    return [base + (1 if i < rem else 0) for i in range(cnt)]


def main():
    os.makedirs(SHOT_DIR, exist_ok=True)
    srv = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    srv.log = []
    srv.team = None
    srv.saves = []
    srv.reject_next_conflict = False
    srv.force_expired = False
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

        # ── 1) 390×844 로그인 → 편성 화면 ──
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1, locale='ko-KR')
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/*', route)
        page.goto(base + '/team', wait_until='domcontentloaded')
        page.wait_for_selector('#loginScreen:not([hidden])', timeout=8000)
        check('unauthenticated → login screen shown, boot hidden', page.is_visible('#loginScreen') and page.is_hidden('#boot'))
        check('login screen has PIN input + 잠금 해제', page.is_visible('#pinInput') and '잠금 해제' in page.inner_text('#loginBtn'))
        check('no analytics/GTM/Meta/Clarity scripts on /team',
              page.evaluate("""() => { const h = document.documentElement.innerHTML; return !/googletagmanager|gtag\\(|clarity\\.ms|connect\\.facebook\\.net|fbq\\(/i.test(h); }"""))
        check('meta robots noindex,nofollow', page.evaluate("() => { const m=document.querySelector('meta[name=robots]'); return !!m && /noindex/.test(m.content) && /nofollow/.test(m.content); }"))
        page.screenshot(path=os.path.join(SHOT_DIR, 'team_login_mobile_390.png'))

        # 틀린 PIN
        page.fill('#pinInput', '9999')
        page.click('#loginBtn')
        page.wait_for_selector('#loginError:not([hidden])', timeout=5000)
        check('wrong PIN → inline error, still locked', '올바르지 않' in page.inner_text('#loginError') and page.is_visible('#loginScreen'))

        # 맞는 PIN → 쿠키 로그인
        page.fill('#pinInput', COACH_PIN)
        page.click('#loginBtn')
        page.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        page.wait_for_timeout(400)
        check('correct PIN → builder screen + 잠금(logout) button', page.is_visible('#builderScreen') and page.is_visible('#lockBtn') and page.inner_text('#lockBtn') == '잠금')
        check('cookie is HttpOnly (not visible to document.cookie) and no PIN stored in localStorage/sessionStorage',
              page.evaluate("""() => ({ doc: document.cookie, ls: JSON.stringify(localStorage), ss: JSON.stringify(sessionStorage) })""")['doc'].find('dot_coach_session') < 0
              and COACH_PIN not in page.evaluate("() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage)"))
        check('login POST sent (action=login) to /api/team', any(l[0] == 'POST' and l[1] == '/api/team' for l in srv.log))
        check('hint "이름만 입력" present', '이름만 입력' in page.inner_text('#namesCard'))

        # ── 2) 분배 규칙 전수 테스트 (n=1..16 × 2/3/4인조) ──
        all_ok = True
        bad = []
        for size in (2, 3, 4):
            for n in range(1, 17):
                names = ['명%d' % i for i in range(n)]
                got = page.evaluate("""([names, size]) => window.__DOT_TEAM.distribute(names, size).map(t => t.length)""", [names, size])
                exp = expected_sizes(n, size)
                if got != exp or sum(got) != n:
                    all_ok = False
                    bad.append((size, n, got, exp))
        check('distribution rules n=1..16 for 2/3/4인조 match spec (7→3·2·2, 5→3·2, 7명 4인조→4·3, 7명 3인조→3·2·2, 1→1, 3→3, 4→2·2)', all_ok, bad[:4])
        check('16명 3인조 → 6팀 [3,3,3,3,2,2]', page.evaluate("() => window.__DOT_TEAM.distribute(Array.from({length:16}, (_, i) => 'n'+i), 3).map(t => t.length)") == [3, 3, 3, 3, 2, 2])

        # ── 3) 일괄 붙여넣기 · 칩 삭제 · 성 보존 ──
        page.fill('#namesInput', '민수, 지연\n태호  서연,현우\n유진')
        page.click('#addNamesBtn')
        page.wait_for_timeout(150)
        snap = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('bulk paste splits comma/newline/whitespace into 6 names in order', snap['members'] == ['민수', '지연', '태호', '서연', '현우', '유진'], snap['members'])
        check('chips rendered for all 6 names + count 6명', page.locator('#nameChips .chip').count() == 6 and page.inner_text('#namesCount') == '6명')
        # 성 보존 (자동 제거 금지)
        page.fill('#namesInput', '김민수 박지연')
        page.click('#addNamesBtn')
        page.wait_for_timeout(120)
        snap = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('surnames are never auto-stripped (김민수/박지연 kept as typed)', '김민수' in snap['members'] and '박지연' in snap['members'], snap['members'])
        # 칩 삭제
        page.click('#nameChips .chip-x[aria-label="김민수 삭제"]')
        page.wait_for_timeout(120)
        snap = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('chip × removes that name only', '김민수' not in snap['members'] and '박지연' in snap['members'] and len(snap['members']) == 7, snap['members'])

        # ── 3b) M4: 전화번호는 이름으로 받지 않는다 ──
        page.fill('#namesInput', '010-1234-5678')
        page.click('#addNamesBtn')
        page.wait_for_timeout(150)
        ph = page.evaluate("() => ({ sn: window.__DOT_TEAM.snapshot(), msgHidden: document.getElementById('namesError').hidden, msg: document.getElementById('namesError').textContent, input: document.getElementById('namesInput').value })")
        check('M4: phone number paste (010-1234-5678) rejected with clear message, members unchanged, input kept',
              len(ph['sn']['members']) == 7 and not ph['msgHidden'] and '전화번호' in ph['msg'] and '010-1234-5678' in ph['msg'] and ph['input'] == '010-1234-5678', ph)
        page.fill('#namesInput', '새이름 01012345678')
        page.click('#addNamesBtn')
        page.wait_for_timeout(150)
        ph2 = page.evaluate("() => ({ n: window.__DOT_TEAM.snapshot().members.length, msg: document.getElementById('namesError').textContent, has: window.__DOT_TEAM.snapshot().members.includes('새이름') })")
        check('M4: mixed paste with a phone token rejects the whole paste (no partial add)', ph2['n'] == 7 and not ph2['has'] and '01012345678' in ph2['msg'], ph2)
        check('M4: looksLikePhoneToken flags phone tokens only',
              page.evaluate("() => [window.__DOT_TEAM.looksLikePhoneToken('010-1234-5678'), window.__DOT_TEAM.looksLikePhoneToken('01012345678'), window.__DOT_TEAM.looksLikePhoneToken('김민수'), window.__DOT_TEAM.looksLikePhoneToken('010-123')]") == [True, True, False, False])
        page.fill('#namesInput', '')
        page.wait_for_timeout(80)
        check('M4: clearing the input hides the phone error message', page.is_hidden('#namesError'))

        # ── 4) 중복 이름 경고 ──
        page.fill('#namesInput', '민수')
        page.click('#addNamesBtn')
        page.wait_for_timeout(150)
        check('duplicate name → visible warning before saving (민수 2명)', page.is_visible('#dupWarn') and '민수' in page.inner_text('#dupWarn') and '2명' in page.inner_text('#dupWarn'), page.inner_text('#dupWarn'))
        snap = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('snapshot duplicates flags 민수', any(d['name'] == '민수' and d['count'] == 2 for d in snap['duplicates']), snap['duplicates'])
        # 중복 하나 제거 → 경고 사라짐
        page.locator('#nameChips .chip-x[aria-label="민수 삭제"]').last.click()
        page.wait_for_timeout(120)
        check('removing duplicate hides warning', page.is_hidden('#dupWarn'))

        # 초기화: 새로고침 (쿠키 세션 유지) 후 16명으로 시작
        page.reload(wait_until='domcontentloaded')
        page.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        page.wait_for_timeout(300)
        check('reload keeps coach session via cookie (no PIN needed)', page.is_visible('#builderScreen') and page.is_hidden('#loginScreen'))
        page.fill('#namesInput', '\n'.join(NAMES_16))
        page.click('#addNamesBtn')
        page.wait_for_timeout(200)

        # ── 5) 팀 크기 2/3/4인조 + 카드 ──
        check('default team size is 3인조', page.evaluate("() => window.__DOT_TEAM.snapshot().size") == 3)
        check('3인조 16명 → summary "3인조 · 16명 · 6팀"', page.inner_text('#teamSummary') == '3인조 · 16명 · 6팀', page.inner_text('#teamSummary'))
        check('3인조 16명 → 6 cards TEAM A..F', page.locator('.team-card').count() == 6 and page.locator('.tc-name').all_inner_texts() == ['TEAM A', 'TEAM B', 'TEAM C', 'TEAM D', 'TEAM E', 'TEAM F'])
        sizes = page.evaluate("() => [...document.querySelectorAll('.team-card')].map(c => c.querySelectorAll('.member').length)")
        check('3인조 16명 card sizes [3,3,3,3,2,2]', sizes == [3, 3, 3, 3, 2, 2], sizes)
        check('size selector has exactly 2인조/3인조/4인조 buttons', page.locator('.size-btn').all_inner_texts() == ['2인조', '3인조', '4인조'])
        page.click('.size-btn[data-size="2"]')
        page.wait_for_timeout(150)
        check('2인조 16명 → 8팀 · all size 2', page.inner_text('#teamSummary') == '2인조 · 16명 · 8팀' and page.locator('.team-card').count() == 8 and set(page.evaluate("() => window.__DOT_TEAM.snapshot().teams.map(t => t.length)")) == {2})
        page.click('.size-btn[data-size="4"]')
        page.wait_for_timeout(150)
        check('4인조 16명 → 4팀 · all size 4', page.inner_text('#teamSummary') == '4인조 · 16명 · 4팀' and page.locator('.team-card').count() == 4 and set(page.evaluate("() => window.__DOT_TEAM.snapshot().teams.map(t => t.length)")) == {4})
        page.click('.size-btn[data-size="3"]')
        page.wait_for_timeout(150)

        # ── 6) 랜덤 섞기 ──
        before = page.evaluate("() => window.__DOT_TEAM.snapshot().members")
        page.evaluate("() => { window.__origRand = Math.random; Math.random = () => 0.13; }")
        page.click('#shuffleBtn')
        page.wait_for_timeout(150)
        after = page.evaluate("() => window.__DOT_TEAM.snapshot().members")
        page.evaluate("() => { Math.random = window.__origRand; }")
        check('shuffle changes order and keeps every name exactly once', after != before and sorted(after) == sorted(before), (before[:4], after[:4]))
        check('shuffle redistributes teams [3,3,3,3,2,2]', sorted(len(t) for t in page.evaluate("() => window.__DOT_TEAM.snapshot().teams")) == [2, 2, 3, 3, 3, 3])

        # ── 7) 탭↔탭 이름 교환 ──
        t_before = page.evaluate("() => window.__DOT_TEAM.snapshot().teams")
        a0 = t_before[0][0]
        e0 = t_before[4][0]
        page.locator('.team-card').nth(0).locator('.member').nth(0).click()
        page.wait_for_timeout(100)
        check('first tap selects a member (is-sel + aria-pressed)', page.locator('.team-card').nth(0).locator('.member').nth(0).get_attribute('aria-pressed') == 'true')
        page.locator('.team-card').nth(4).locator('.member').nth(0).click()
        page.wait_for_timeout(120)
        t_after = page.evaluate("() => window.__DOT_TEAM.snapshot().teams")
        check('second tap swaps members across teams', t_after[0][0] == e0 and t_after[4][0] == a0 and sorted(page.evaluate("() => window.__DOT_TEAM.snapshot().members")) == sorted(NAMES_16), (t_after[0], t_after[4]))
        check('selection cleared after swap', page.locator('.member.is-sel').count() == 0)

        # ── 8) 수업 시간 기본값 (가장 가까운 슬롯) ──
        slots = page.evaluate("""() => ({
            t1249: window.__DOT_TEAM.nearestSlot(Date.UTC(2026, 11, 29, 3, 49)),   // 화 12:49 KST → 10:00 (169 vs 341)
            t1700: window.__DOT_TEAM.nearestSlot(Date.UTC(2026, 11, 29, 8, 0)),    // 화 17:00 KST → 18:30
            t2100: window.__DOT_TEAM.nearestSlot(Date.UTC(2026, 11, 29, 12, 0)),   // 화 21:00 KST → 20:30
            tSat: window.__DOT_TEAM.nearestSlot(Date.UTC(2027, 0, 2, 1, 40)),      // 토 10:40 KST → 10:00
            tMon: window.__DOT_TEAM.nearestSlot(Date.UTC(2026, 11, 28, 9, 30)),    // 월 18:30 KST → 18:30
            input: document.getElementById('classTimeInput').value
        })""")
        check('nearestSlot: Tue 12:49→10:00 · Tue 17:00→18:30 · Tue 21:00→20:30 · Sat 10:40→10:00 · Mon 18:30→18:30',
              slots['t1249'] == '10:00' and slots['t1700'] == '18:30' and slots['t2100'] == '20:30' and slots['tSat'] == '10:00' and slots['tMon'] == '18:30', slots)
        import datetime
        kst = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=9)
        # Python weekday: 월=0 … 일=6
        wd_slots = {0: ['18:30', '19:30', '20:30'], 1: ['10:00', '18:30', '19:30', '20:30'],
                    2: ['10:00', '18:30', '19:30', '20:30'], 3: ['10:00', '18:30', '19:30', '20:30'],
                    4: ['10:00', '18:30', '19:30', '20:30'], 5: ['10:00', '11:30'],
                    6: ['10:00', '18:30', '19:30', '20:30']}[kst.weekday()]
        check('classTime input default filled with a valid slot', slots['input'] in wd_slots, (slots['input'], kst.isoformat()))

        # Low: 수업 시간 기본값은 현재 시각 기준으로 주기 재계산 — 코치가 직접 바꾸면(touched) 덮지 않는다
        refresh = page.evaluate("""() => {
            const realNow = Date.now;
            const input = document.getElementById('classTimeInput');
            const start = input.value;
            Date.now = () => realNow() + 6 * 3600 * 1000;
            const expected = window.__DOT_TEAM.nearestSlot(Date.now());
            window.__DOT_TEAM.refreshDefaultClassTime();
            const afterIdle = input.value;
            Date.now = realNow;
            input.value = '19:30';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            Date.now = () => realNow() + 6 * 3600 * 1000;
            window.__DOT_TEAM.refreshDefaultClassTime();
            const afterTouched = input.value;
            Date.now = realNow;
            return { start, expected, afterIdle, afterTouched };
        }""")
        check('Low: class time default recalculates with current time until coach edits it (touched value kept)',
              refresh['afterIdle'] == refresh['expected'] and refresh['afterTouched'] == '19:30', refresh)
        page.fill('#classTimeInput', slots['input'])  # 되돌림(다음 테스트가 18:30 을 직접 채운다)

        # ── 9) TV에 띄우기 저장 + 시각/90분 안내 ──
        page.fill('#classTimeInput', '18:30')
        page.click('#saveBtn')
        page.wait_for_timeout(500)
        check('save → savedBox visible with TV에 띄웠어요 + 18:30 + 90분 안내',
              page.is_visible('#savedBox') and 'TV에 띄웠어요' in page.inner_text('#savedBox') and '18:30' in page.inner_text('#savedBox') and '90분' in page.inner_text('#savedBox'),
              page.inner_text('#savedBox'))
        sent = srv.saves[-1] if srv.saves else {}
        check('save POST body: action=save · teamSize=3 · 6 teams · 16 names · classTime=18:30 · version=0',
              sent.get('action') == 'save' and sent.get('teamSize') == 3 and len(sent.get('teams') or []) == 6 and sum(len(t) for t in sent.get('teams') or []) == 16
              and sent.get('classTime') == '18:30' and sent.get('version') == 0, sent)
        check('server stored version 1 and UI reflects it', (srv.team or {}).get('version') == 1 and page.evaluate("() => window.__DOT_TEAM.snapshot().version") == 1)

        # 스크린샷: 편성 화면 (16명 · 6팀) — 토스트가 사라진 뒤 깔끔하게
        page.evaluate("() => window.scrollTo(0, 0)")
        page.wait_for_timeout(2400)
        page.screenshot(path=os.path.join(SHOT_DIR, 'team_builder_mobile_390.png'), full_page=True)
        box = page.evaluate("""() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })""")
        check('390px: no horizontal overflow', box['sw'] <= 390 and box['iw'] == 390, box)

        # ── 10) 409 충돌 처리 ──
        srv.reject_next_conflict = True
        page.click('#saveBtn')
        page.wait_for_timeout(400)
        check('409 conflict → conflictBox visible with 안내', page.is_visible('#conflictBox') and '먼저 바뀌었어요' in page.inner_text('#conflictBox'))
        srv.team = dict(srv.team, version=5)
        page.click('#conflictReloadBtn')
        page.wait_for_timeout(400)
        check('reload latest after 409 → conflictBox hidden + version 5 loaded', page.is_hidden('#conflictBox') and page.evaluate("() => window.__DOT_TEAM.snapshot().version") == 5)
        page.click('#saveBtn')
        page.wait_for_timeout(400)
        check('save again after reload → succeeds with version 6', (srv.team or {}).get('version') == 6 and page.is_visible('#savedBox') and page.is_visible('#conflictBox') is False)

        # ── 11) XSS — 이름은 textContent 로만 ──
        xss = '<img/src=x/onerror=window.__xss=1>'
        page.fill('#namesInput', xss)
        page.click('#addNamesBtn')
        page.wait_for_timeout(200)
        page.click('#saveBtn')
        page.wait_for_timeout(400)
        xr = page.evaluate("""(xss) => ({
            cardsImgs: document.querySelectorAll('#teamCards img').length,
            chipsImgs: document.querySelectorAll('#nameChips img').length,
            xssFlag: window.__xss === undefined ? null : window.__xss,
            memberTexts: [...document.querySelectorAll('.member-name')].map(e => e.textContent),
            hasRaw: [...document.querySelectorAll('.member-name')].some(e => e.textContent === xss)
        })""", xss)
        check('XSS name rendered as plain text via textContent (no <img>, no onerror run, raw text present)',
              xr['cardsImgs'] == 0 and xr['chipsImgs'] == 0 and xr['xssFlag'] is None and xr['hasRaw'], xr)
        check('saved payload keeps XSS-like name as plain string', xss in [n for t in (srv.saves[-1].get('teams') or []) for n in t])

        # ── 12) 잠금(로그아웃) → 로그인 화면 + 쿠키 삭제 ──
        page.click('#lockBtn')
        page.wait_for_timeout(400)
        check('잠금(logout) → login screen, builder hidden', page.is_visible('#loginScreen') and page.is_hidden('#builderScreen'))
        page.reload(wait_until='domcontentloaded')
        page.wait_for_timeout(500)
        check('after logout + reload stays on login screen (cookie cleared)', page.is_visible('#loginScreen') and page.is_hidden('#builderScreen'))
        ctx.close()

        # ── 13) 320×568 오버플로 없음 ──
        ctx2 = browser.new_context(viewport={'width': 320, 'height': 568}, device_scale_factor=1, locale='ko-KR')
        ctx2.add_cookies([{'name': 'dot_coach_session', 'value': COOKIE_COACH, 'url': base}])
        p2 = ctx2.new_page()
        p2.on('pageerror', lambda e: errors.append('320: ' + str(e)))
        p2.route('**/*', route)
        p2.goto(base + '/team', wait_until='domcontentloaded')
        p2.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        p2.wait_for_timeout(300)
        p2.fill('#namesInput', '가나다 라마바 사아자 차카타 파하가나다 라마바사 아자차카 타파하가나 다라마바 사아자차 카타파하')
        p2.click('#addNamesBtn')
        p2.wait_for_timeout(200)
        p2.fill('#namesInput', '아주긴이름열글자넘는사람이름테스트')
        p2.click('#addNamesBtn')
        p2.wait_for_timeout(200)
        o2 = p2.evaluate("""() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, iw: window.innerWidth,
            overflowEls: [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1); }).slice(0, 5).map(e => e.className || e.tagName) })""")
        check('320px: no horizontal overflow (document/body scrollWidth ≤ 320, no element past right edge)', o2['sw'] <= 320 and o2['bw'] <= 320 and not o2['overflowEls'], o2)
        check('320px: key buttons ≥ 40px tall', p2.evaluate("""() => ['addNamesBtn', 'shuffleBtn', 'saveBtn'].concat([...document.querySelectorAll('.size-btn')].map(b => b.id)).map(id => id).length >= 3
              && ['addNamesBtn', 'shuffleBtn', 'saveBtn'].every(id => document.getElementById(id).getBoundingClientRect().height >= 40)"""))
        ctx2.close()

        # ── 14) 화이트 테마 (로고 클릭 토글) ──
        ctx3 = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1, locale='ko-KR')
        ctx3.add_cookies([{'name': 'dot_coach_session', 'value': COOKIE_COACH, 'url': base}])
        p3 = ctx3.new_page()
        p3.on('pageerror', lambda e: errors.append('white: ' + str(e)))
        p3.route('**/*', route)
        p3.goto(base + '/team', wait_until='domcontentloaded')
        p3.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        check('default theme dark', p3.evaluate("() => document.documentElement.getAttribute('data-theme')") == 'dark')
        p3.click('#brandLogo')
        p3.wait_for_timeout(200)
        check('logo click → white theme + remembered in dot_team_theme', p3.evaluate("() => document.documentElement.getAttribute('data-theme')") == 'white' and p3.evaluate("() => localStorage.getItem('dot_team_theme')") == 'white')
        ctx3.close()

        check('no JS page errors', len(errors) == 0, errors[:3])
        browser.close()

    srv.shutdown()
    fails = [r for r in RESULTS if not r[1]]
    print('\nRESULT: %d/%d passed%s' % (len(RESULTS) - len(fails), len(RESULTS), '' if not fails else ' · %d FAILED' % len(fails)))
    sys.exit(0 if not fails else 1)


if __name__ == '__main__':
    main()
