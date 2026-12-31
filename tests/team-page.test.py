#!/usr/bin/env python3
"""/team 팀 편성 페이지 통합 테스트 (Playwright + 로컬 목 API)

    python3 tests/team-page.test.py [스크린샷_폴더]

  · 코치 PIN 로그인(400일 HttpOnly 쿠키) · 잠금(로그아웃) · 틀린 PIN 오류
  · 일괄 붙여넣기(쉼표·줄바꿈·띄어쓰기) + 칩 삭제 · 성 자동 제거 없음 · "이름만 입력" 안내
  · 중복 이름 경고 · 팀 크기 2/3/4인조 전용 · 정확한 나머지 분배(n=1..16 전수) · 랜덤 섞기 · 탭↔탭 교환
  · 요일별 시간표 버튼(월 10:00 없음 · 화~금 4개 · 토 10:00·11:30 · 일 "일요일은 정규 수업이 없어요") · 기본 슬롯 · HH:MM 자동 종료 안내 · 지난 슬롯 경고
  · 드래그 앤 드롭: 멤버→멤버 swap · 멤버→다른 팀 카드/헤더 move · 빈 팀 카드 유지("비어 있음 · 여기로 드래그") · dirty 안내 · 마우스 + 터치(CDP) + 기존 탭-swap 유지
  · 동명이인 자동 구분(민수 A·민수 B·민수 C) · 팀 카드 멤버 × 바로 삭제 · + 팀 추가 · 팀 헤더 ×(빈 팀만 삭제 · 멤버 있는 팀 거절) · 빈 팀 제외 저장
  · TV에 띄우기(버전·시각·자동 종료 안내) · 409 충돌 처리
  · XSS: 모든 이름은 textContent 로만 렌더 · 390px/320px 가로 넘침 없음 · 추적 코드 없음
  · 스크린샷: team_login_mobile_390.png / team_builder_mobile_390.png / team_timetable_dnd_390.png / team_dnd_dragging_390.png / team_dupes_empty_controls_390.png
"""
import base64
import datetime
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import threading
import time
import urllib.parse
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
SHOT_DIR = sys.argv[1] if len(sys.argv) > 1 else os.path.abspath(os.path.join(ROOT, '..', '..', 'downloads'))
COACH_PIN = '1234'
COOKIE_COACH = 'coach-ok'

NAMES_16 = ['민수', '지연', '태호', '서연', '현우', '유진', '도윤', '하은',
            '준서', '수빈', '시우', '다은', '예린', '건우', '채원', '동훈']

KST = datetime.timezone(datetime.timedelta(hours=9))
SLOT_RE = re.compile(r'^([01]\d|2[0-3]):([0-5]\d)$')


def kst_date_str(ms):
    return datetime.datetime.fromtimestamp(ms / 1000.0, datetime.timezone.utc).astimezone(KST).strftime('%Y-%m-%d')


def kst_epoch_ms(y, mo, d, hh, mm):
    return int(datetime.datetime(y, mo, d, hh, mm, tzinfo=KST).timestamp() * 1000)


def iso_z(dt):
    return dt.astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')


def make_test_png(path, width, height, color=(245, 242, 236)):
    """테스트용 단색 PNG (stdlib 만으로 생성)."""
    row = b'\x00' + bytes(color) * width
    raw = row * height

    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        return c + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    ihdr = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))


def jpeg_dimensions(data):
    """JPEG SOF 마커에서 (width, height) 를 읽는다. 찾지 못하면 None."""
    i = 2
    if len(data) < 4 or data[:2] != b'\xff\xd8':
        return None
    while i + 9 < len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        m = data[i + 1]
        if m in (0xD8, 0xD9) or 0xD0 <= m <= 0xD7 or m == 0xFF:
            i += 1 if m == 0xFF else 2
            continue
        seglen = struct.unpack('>H', data[i + 2:i + 4])[0]
        if m in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            h, w = struct.unpack('>HH', data[i + 5:i + 9])
            return w, h
        i += 2 + seglen
    return None


def compute_expiry(team, now_ms):
    """api/team.js 와 같은 규칙: classTime(KST) + 50분, 슬롯이 없거나 잘못됐으면 updatedAt + 90분."""
    if not team:
        return None, True
    slot = str(team.get('classTime') or '')
    m = SLOT_RE.match(slot)
    if m:
        base = None
        date_str = str(team.get('date') or '')
        try:
            base = datetime.datetime.strptime(date_str, '%Y-%m-%d').replace(tzinfo=KST)
        except Exception:
            try:
                up = datetime.datetime.strptime(team.get('updatedAt', '')[:19], '%Y-%m-%dT%H:%M:%S').replace(tzinfo=datetime.timezone.utc).astimezone(KST)
                base = up.replace(hour=0, minute=0, second=0, microsecond=0)
            except Exception:
                base = None
        if base is not None:
            exp = base + datetime.timedelta(hours=int(m.group(1)), minutes=int(m.group(2)) + 50)
            return iso_z(exp), (now_ms >= exp.timestamp() * 1000)
    try:
        up = datetime.datetime.strptime(team.get('updatedAt', '')[:19], '%Y-%m-%dT%H:%M:%S').replace(tzinfo=datetime.timezone.utc)
        exp = up + datetime.timedelta(minutes=90)
        return iso_z(exp), (now_ms >= exp.timestamp() * 1000)
    except Exception:
        return None, True


def slot_window(class_date, class_time):
    """api/team.js · Code.gs 와 같은 규칙: showFrom = 시작 -10분 · expiresAt = 시작 +50분 (ISO Z)."""
    hh, mm = [int(x) for x in class_time.split(':')]
    y, mo, d = [int(x) for x in class_date.split('-')]
    start = kst_epoch_ms(y, mo, d, hh, mm)
    fmt = lambda ms: datetime.datetime.fromtimestamp(ms / 1000.0, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')
    return fmt(start - 10 * 60000), fmt(start + 50 * 60000), start


def iso_ms(iso):
    try:
        return datetime.datetime.strptime(str(iso)[:19], '%Y-%m-%dT%H:%M:%S').replace(tzinfo=datetime.timezone.utc).timestamp() * 1000
    except Exception:
        return None


def slot_live(slots, now_ms):
    out = {}
    for k, sl in (slots or {}).items():
        exp = iso_ms(sl.get('expiresAt'))
        if exp is not None and exp > now_ms:
            out[k] = sl
    return out


def slot_active_next(slots, now_ms):
    """v1.11.0: expiresAt > now 인 저장 슬롯 중 가장 빠른 것 = 활성(즉시 표시) · 그 다음 = nextSlot."""
    live = []
    for sl in (slots or {}).values():
        exp = iso_ms(sl.get('expiresAt'))
        if exp is not None and exp > now_ms:
            live.append((exp, iso_ms(sl.get('showFrom')) or 0, sl))
    live.sort(key=lambda x: (x[0], x[1]))
    active = live[0][2] if live else None
    nxt = live[1][2] if len(live) > 1 else None
    return active, nxt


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
            now_ms = self.server.now_ms if self.server.now_ms is not None else time.time() * 1000
            live = slot_live(self.server.slots, now_ms)
            active, nxt = slot_active_next(live, now_ms)
            if self.server.force_expired:
                active = None
            next_summary = None
            if nxt:
                next_summary = {
                    'classDate': nxt.get('classDate'), 'classTime': nxt.get('classTime'),
                    'showFrom': nxt.get('showFrom'), 'expiresAt': nxt.get('expiresAt'),
                    'teamCount': len(nxt.get('teams') or []),
                    'memberCount': sum(len(t) for t in (nxt.get('teams') or [])),
                }
            return self._json(200, {
                'ok': True, 'expired': active is None,
                'expiresAt': active.get('expiresAt') if active else None,
                'team': active, 'nextSlot': next_summary, 'slots': live,
                'pairs': list(getattr(self.server, 'pairs', []) or []),
            })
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

        if action == 'load_roster':
            if not self._coach():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '코치 PIN 으로 로그인해 주세요.'})
            self.server.roster_calls.append(p)
            r = getattr(self.server, 'roster', None)
            if r is None:
                return self._json(200, {'ok': True, 'found': False, 'title': '', 'capacity': None, 'headcount': 0, 'members': [], 'fetchedAt': '2026-12-30T04:00:00.000Z'})
            return self._json(200, r)

        if action == 'extract_names':
            if not self._coach():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '코치 PIN 으로 로그인해 주세요.'})
            if self.server.ocr_delay:
                time.sleep(self.server.ocr_delay)
            self.server.ocr_calls.append(p)
            st = self.server.ocr_status
            if st == 503:
                return self._json(503, {'ok': False, 'error': 'not_configured', 'message': '캡처 인식 설정이 아직 안 돼 있어요'})
            if st == 413:
                return self._json(413, {'ok': False, 'error': 'payload_too_large', 'field': 'imageBase64', 'message': '이미지가 너무 큽니다. (최대 4MB)'})
            if st != 200:
                return self._json(st, {'ok': False, 'error': 'bad_request', 'message': self.server.ocr_message or '이미지를 읽지 못했어요.'})
            mt = str(p.get('mimeType') or '')
            b64 = str(p.get('imageBase64') or '')
            if mt not in ('image/jpeg', 'image/png', 'image/webp') or not b64:
                return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'mimeType', 'message': '지원하지 않는 이미지 형식입니다. (JPEG · PNG · WebP)'})
            return self._json(200, {'ok': True, 'names': self.server.ocr_names})

        if action == 'save':
            if not self._coach():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '코치 PIN 으로 로그인해 주세요.'})
            self.server.saves.append(p)
            self.server.save_times.append(time.time())
            if self.server.save_delay:
                time.sleep(self.server.save_delay)
            if self.server.save_fail_status:
                st = self.server.save_fail_status
                self.server.save_fail_status = 0
                return self._json(st, {'ok': False, 'error': 'internal_error' if st >= 500 else 'bad_request',
                                       'message': self.server.save_fail_message or '저장하지 못했어요. 잠시 후 다시 시도해 주세요.'})
            if self.server.reject_next_conflict:
                self.server.reject_next_conflict = False
                return self._json(409, {'ok': False, 'error': 'conflict', 'message': '다른 기기에서 먼저 바꿨어요.'})
            ts = p.get('teamSize')
            if ts not in (2, 3, 4):
                return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'teamSize', 'message': '팀 크기는 2인조, 3인조, 4인조 중 하나여야 합니다.'})
            class_time = str(p.get('classTime') or '')
            if not SLOT_RE.match(class_time):
                return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'classTime', 'message': '수업 시간을 선택해 주세요.'})
            teams = p.get('teams') or []
            names = [n for t in teams for n in t]
            dups = []
            for n in names:
                if names.count(n) >= 2 and n not in dups:
                    dups.append(n)
            now_ms = self.server.now_ms if self.server.now_ms is not None else time.time() * 1000
            now_dt = datetime.datetime.fromtimestamp(now_ms / 1000.0, datetime.timezone.utc)
            class_date = p.get('date') or kst_date_str(now_ms)
            live = slot_live(self.server.slots, now_ms)
            key = class_date + ' ' + class_time
            cur = live.get(key)
            cur_ver = cur.get('version', 0) if cur else 0
            if int(p.get('version') or 0) != cur_ver:
                return self._json(409, {'ok': False, 'error': 'conflict', 'message': '다른 기기에서 먼저 바꿨어요.'})
            show_from, expires_at, start = slot_window(class_date, class_time)
            rec = {
                'classDate': class_date, 'classTime': class_time, 'date': class_date,
                'teamSize': ts, 'teams': teams, 'roster': names,
                'updatedAt': now_dt.strftime('%Y-%m-%dT%H:%M:%S.000Z'),
                'updatedBy': p.get('updatedBy') or 'coach',
                'showFrom': show_from, 'expiresAt': expires_at, 'version': cur_ver + 1,
            }
            # v1.13.0: zones(팀별 시작 구역)는 요청에 있을 때만 슬롯에 싣는다 (옛 슬롯 호환)
            if isinstance(p.get('zones'), dict):
                rec['zones'] = p.get('zones')
            expired = not (start + 50 * 60000 > now_ms)
            if not expired:
                live[key] = rec
            self.server.slots = live
            return self._json(200, {'ok': True, 'mode': 'team', 'created': cur is None, 'expired': expired,
                                    'expiresAt': expires_at, 'team': rec, 'duplicates': dups, 'slots': live,
                                    'warnings': list(self.server.save_warnings)})

        if action == 'delete_slot':
            if not self._coach():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '코치 PIN 으로 로그인해 주세요.'})
            class_time = str(p.get('classTime') or '')
            if not SLOT_RE.match(class_time):
                return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'classTime', 'message': '수업 시간은 HH:MM 형식이어야 합니다.'})
            now_ms = self.server.now_ms if self.server.now_ms is not None else time.time() * 1000
            class_date = p.get('date') or kst_date_str(now_ms)
            live = slot_live(self.server.slots, now_ms)
            key = class_date + ' ' + class_time
            existed = key in live
            live.pop(key, None)
            self.server.slots = live
            return self._json(200, {'ok': True, 'deleted': existed, 'slots': live})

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
    srv.slots = {}
    srv.pairs = []
    srv.saves = []
    srv.save_times = []
    srv.save_delay = 0
    srv.save_fail_status = 0
    srv.save_fail_message = ''
    srv.save_warnings = []
    srv.reject_next_conflict = False
    srv.force_expired = False
    srv.now_ms = None  # 테스트가 가짜 '지금'을 넣으면 서버도 같은 시각으로 계산한다
    srv.roster = None
    srv.roster_calls = []
    srv.ocr_calls = []
    srv.ocr_names = ['김민수', '이지연', '박태호']
    srv.ocr_status = 200
    srv.ocr_message = ''
    srv.ocr_delay = 0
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

        def settle(pg):
            """대기 중인 로컬 초안 쓰기/반영이 끝날 때까지 기다린다."""
            try:
                pg.wait_for_function("() => { const s = window.__DOT_TEAM.snapshot(); return !s.autoSaving && !s.autoPending && !s.autoTimer; }", timeout=4000)
            except Exception:
                pass

        def publish(pg, expect_status='saved', timeout=5000):
            """'TV에 반영' 버튼을 눌러 서버 저장을 일으키고 상태가 돌아올 때까지 기다린다."""
            settle(pg)
            if expect_status == 'saved' and pg.evaluate("() => window.__DOT_TEAM.snapshot().saveStatusKind") == 'saved':
                return
            pg.click('#saveBtn')
            try:
                pg.wait_for_function("() => window.__DOT_TEAM.snapshot().saveStatusKind === '%s'" % expect_status, timeout=timeout)
            except Exception:
                pass
            pg.wait_for_timeout(120)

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

        # ── 4) 중복 이름 경고 + 동명이인 자동 구분 표시 ──
        page.fill('#namesInput', '민수')
        page.click('#addNamesBtn')
        page.wait_for_timeout(150)
        check('duplicate name → visible warning before saving (민수 2명)', page.is_visible('#dupWarn') and '민수' in page.inner_text('#dupWarn') and '2명' in page.inner_text('#dupWarn'), page.inner_text('#dupWarn'))
        snap = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('snapshot duplicates flags 민수', any(d['name'] == '민수' and d['count'] == 2 for d in snap['duplicates']), snap['duplicates'])
        d4 = page.evaluate("""() => ({ chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            dupText: document.getElementById('dupWarn').textContent, toast: document.getElementById('toastText').textContent,
            labels: window.__DOT_TEAM.snapshot().labels }) """)
        check('duplicate name → auto labels 민수 A / 민수 B in chips, cards and warning (동명이인 안내)',
              d4['chips'].count('민수 A') == 1 and d4['chips'].count('민수 B') == 1 and '민수' not in [c for c in d4['chips'] if c in ('민수',)]
              and '민수 A' in d4['dupText'] and '민수 B' in d4['dupText'] and '동명이인(민수 B)으로 추가했어요' in d4['toast'], d4)
        # 중복 하나 제거 → 경고 사라짐 (남은 한 명은 접미사 없이 '민수'로 돌아온다)
        page.locator('#nameChips .chip-x[aria-label="민수 B 삭제"]').click()
        page.wait_for_timeout(120)
        after_chip_rm = page.evaluate("() => [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent)")
        check('removing duplicate hides warning and remaining 민수 is plain again',
              page.is_hidden('#dupWarn') and '민수' in after_chip_rm and '민수 A' not in after_chip_rm, after_chip_rm)

        # 초기화: 새로고침 (쿠키 세션 유지) 후 16명으로 시작 — 서버 슬롯·이 기기 초안을 비운 뒤 깨끗한 상태로
        settle(page)
        srv.slots = {}
        page.evaluate("() => { try { Object.keys(localStorage).filter(k => k.indexOf('dot_team_draft_v1:') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) {} }")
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
        page.wait_for_timeout(2300)  # 직전 토스트가 사라진 뒤 드래그로 넘어간다 (드래그 중 스크린샷이 깔끔하도록)

        # ── 7b) 드래그 앤 드롭 (마우스) — swap · move · 빈 팀 제거 · dirty · 탭 swap 유지 ──
        t7 = page.evaluate("() => window.__DOT_TEAM.snapshot().teams")
        src = page.locator('.team-card').nth(0).locator('.member').nth(0)
        dst = page.locator('.team-card').nth(1).locator('.member').nth(0)
        src.scroll_into_view_if_needed()
        sb = src.bounding_box(); db = dst.bounding_box()
        page.mouse.move(sb['x'] + sb['width'] / 2, sb['y'] + sb['height'] / 2)
        page.mouse.down()
        page.mouse.move(sb['x'] + sb['width'] / 2 + 16, sb['y'] + sb['height'] / 2 + 4, steps=3)
        page.mouse.move(db['x'] + db['width'] / 2, db['y'] + db['height'] / 2, steps=8)
        page.wait_for_timeout(140)
        mid = page.evaluate("""() => ({
            ghost: !!document.getElementById('dragGhost'),
            ghostText: (document.getElementById('dragGhost') || {}).textContent || '',
            ghostPos: (() => { const g = document.getElementById('dragGhost'); if (!g) return null; const r = g.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, pointerEvents: getComputedStyle(g).pointerEvents }; })(),
            dropMember: document.querySelectorAll('.member.is-drop').length,
            dropTeam: document.querySelectorAll('.team-card.is-drop').length,
            srcDim: document.querySelectorAll('.member.is-dragging-src').length,
            bodyDragging: document.body.classList.contains('is-dragging'),
            touchAction: getComputedStyle(document.body).touchAction,
            dragging: window.__DOT_TEAM.snapshot().dragging
        })""")
        check('mouse drag: floating ghost + target member ivory outline + source dimmed + touch-action none only while dragging',
              mid['ghost'] and mid['ghostText'] == t7[0][0] and mid['ghostPos'] and mid['ghostPos']['pointerEvents'] == 'none'
              and mid['dropMember'] == 1 and mid['dropTeam'] == 0 and mid['srcDim'] == 1 and mid['bodyDragging']
              and mid['touchAction'] == 'none' and mid['dragging'], mid)
        # 드래그 중 스크린샷 (플로팅 칩 + 타깃 아이보리 아웃라인)
        page.screenshot(path=os.path.join(SHOT_DIR, 'team_dnd_dragging_390.png'))
        check('drag-in-progress screenshot saved (team_dnd_dragging_390.png)', os.path.isfile(os.path.join(SHOT_DIR, 'team_dnd_dragging_390.png')))
        page.mouse.up()
        page.wait_for_timeout(220)
        t7a = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('mouse drag drop on another member → swaps the two (A[0]↔B[0])',
              t7a['teams'][0][0] == t7[1][0] and t7a['teams'][1][0] == t7[0][0], (t7a['teams'][0], t7a['teams'][1]))
        after = page.evaluate("() => ({ g: document.querySelectorAll('#dragGhost').length, d: document.querySelectorAll('.is-drop').length, b: document.body.classList.contains('is-dragging'), ta: getComputedStyle(document.body).touchAction }) ")
        check('after drag: ghost removed, highlight cleared, no tap-selection left, local draft status 임시 저장됨 · TV 미반영 (no server save)',
              after == {'g': 0, 'd': 0, 'b': False, 'ta': 'auto'} and t7a['swap'] is None and t7a['dirty']
              and t7a['saveStatus'] == '임시 저장됨 · TV 미반영' and t7a['saveStatusKind'] == 'draft'
              and page.is_visible('#saveBtn') and page.inner_text('#saveBtn') == 'TV에 반영' and len(srv.saves) == 0,
              (after, t7a['dirty'], t7a['swap'], t7a['saveStatus'], len(srv.saves)))

        # C[0] → D 헤더로 move
        t7b = page.evaluate("() => window.__DOT_TEAM.snapshot().teams")
        moved_name = t7b[2][0]
        src = page.locator('.team-card').nth(2).locator('.member').nth(0)
        dstteam = page.locator('.team-card').nth(3)
        src.scroll_into_view_if_needed()
        sb = src.bounding_box(); hb = dstteam.locator('.tc-head').bounding_box()
        page.mouse.move(sb['x'] + sb['width'] / 2, sb['y'] + sb['height'] / 2)
        page.mouse.down()
        page.mouse.move(sb['x'] + sb['width'] / 2 + 14, sb['y'] + sb['height'] / 2, steps=3)
        page.mouse.move(hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2, steps=8)
        page.wait_for_timeout(100)
        hov = page.evaluate("() => ({ teamDrop: document.querySelectorAll('.team-card.is-drop').length, memberDrop: document.querySelectorAll('.member.is-drop').length })")
        check('drag over another team card header → team card gets ivory outline highlight', hov['teamDrop'] == 1 and hov['memberDrop'] == 0, hov)
        page.mouse.up()
        page.wait_for_timeout(220)
        t7c = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('drop on another team header → move: source team loses it, target team appends at end',
              moved_name not in t7c['teams'][2] and len(t7c['teams'][2]) == len(t7b[2]) - 1
              and t7c['teams'][3][-1] == moved_name and len(t7c['teams'][3]) == len(t7b[3]) + 1,
              (t7c['teams'][2], t7c['teams'][3]))

        # E[0] → F 카드 빈 영역(맨 아래 패딩)으로 move — 카드를 화면 가운데로 올려(가장자리 자동 스크롤 간섭 방지)
        t7d = page.evaluate("() => window.__DOT_TEAM.snapshot().teams")
        moved2 = t7d[4][0]
        src = page.locator('.team-card').nth(4).locator('.member').nth(0)
        cardF = page.locator('.team-card').nth(5)
        cardF.evaluate("el => el.scrollIntoView({block: 'center'})")
        page.wait_for_timeout(150)
        sb = src.bounding_box(); cb = cardF.bounding_box()
        page.mouse.move(sb['x'] + sb['width'] / 2, sb['y'] + sb['height'] / 2)
        page.mouse.down()
        page.mouse.move(sb['x'] + sb['width'] / 2 + 14, sb['y'] + sb['height'] / 2, steps=3)
        page.mouse.move(cb['x'] + cb['width'] / 2, cb['y'] + cb['height'] - 4, steps=8)
        page.wait_for_timeout(100)
        page.mouse.up()
        page.wait_for_timeout(220)
        t7e = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('drop on team card empty area (bottom padding) → move onto that team (E loses 1, F ends with moved name)',
              len(t7e['teams'][4]) == len(t7d[4]) - 1 and t7e['teams'][5][-1] == moved2
              and len(t7e['teams'][5]) == len(t7d[5]) + 1, (t7e['teams'][4], t7e['teams'][5]))

        # E 의 마지막 1명을 F 헤더로 → E 는 빈 팀이 되어도 카드가 그대로 남는다 (빈 팀 자동 삭제 없음)
        lastE = page.evaluate("() => window.__DOT_TEAM.snapshot().teams[4][0]")
        src = page.locator('.team-card').nth(4).locator('.member').nth(0)
        dstteam = page.locator('.team-card').nth(5)
        dstteam.evaluate("el => el.scrollIntoView({block: 'center'})")
        page.wait_for_timeout(150)
        sb = src.bounding_box(); hb = dstteam.locator('.tc-head').bounding_box()
        page.mouse.move(sb['x'] + sb['width'] / 2, sb['y'] + sb['height'] / 2)
        page.mouse.down()
        page.mouse.move(sb['x'] + sb['width'] / 2 + 14, sb['y'] + sb['height'] / 2, steps=3)
        page.mouse.move(hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2, steps=8)
        page.wait_for_timeout(100)
        page.mouse.up()
        page.wait_for_timeout(220)
        t7f = page.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), cards: document.querySelectorAll('.team-card').length,
            emptyTexts: [...document.querySelectorAll('.tc-empty')].map(e => e.textContent),
            card4Empty: document.querySelectorAll('.team-card')[4] ? document.querySelectorAll('.team-card')[4].querySelector('.tc-empty') !== null : false }) """)
        check('moving the last member out of a team keeps the team card as "비어 있음 · 여기로 드래그" (6 teams, all 16 names kept)',
              len(t7f['snap']['teams']) == 6 and t7f['snap']['teams'][4] == [] and all(len(t) > 0 for i, t in enumerate(t7f['snap']['teams']) if i != 4)
              and sorted(t7f['snap']['members']) == sorted(NAMES_16) and t7f['snap']['teams'][5][-1] == lastE
              and t7f['cards'] == 6 and t7f['card4Empty'] and t7f['emptyTexts'] == ['비어 있음 · 여기로 드래그'], [len(t) for t in t7f['snap']['teams']])

        # 기존 탭-맞바꾸기 유지: 드래그 뒤 click 억제 시간이 지나면 두 번 눌러 맞바꾸기가 그대로 동작
        page.wait_for_timeout(700)
        tb = page.evaluate("() => window.__DOT_TEAM.snapshot().teams")
        x0 = tb[0][0]; x1 = tb[1][1]
        page.locator('.team-card').nth(0).locator('.member').nth(0).click()
        page.wait_for_timeout(120)
        page.locator('.team-card').nth(1).locator('.member').nth(1).click()
        page.wait_for_timeout(150)
        ta2 = page.evaluate("() => window.__DOT_TEAM.snapshot().teams")
        check('tap-swap still works right after drag tests (two taps swap, selection cleared)',
              ta2[0][0] == x1 and ta2[1][1] == x0 and page.locator('.member.is-sel').count() == 0, (ta2[0], ta2[1]))

        # 다음 단계용으로 16명 6팀 [3,3,3,3,2,2] 로 되돌림
        page.click('#shuffleBtn')
        page.wait_for_timeout(200)
        check('shuffle restores 16 names · 6 teams after drag tests', sorted(len(t) for t in page.evaluate("() => window.__DOT_TEAM.snapshot().teams")) == [2, 2, 3, 3, 3, 3])

        # ── 7c) 팀 편성 내 바로 삭제 × · + 팀 추가 · 빈 팀 삭제/거절 ──
        t7g = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        lab0 = t7g['labels'][0][0]
        first_x = page.locator('.team-card').nth(0).locator('.member-x').nth(0)
        check('team member row has a small × button with aria-label "<이름> 삭제" (touch height ≥ 36)',
              first_x.is_visible() and first_x.get_attribute('aria-label') == lab0 + ' 삭제'
              and first_x.bounding_box()['height'] >= 36 and first_x.bounding_box()['width'] <= 44, (lab0, first_x.get_attribute('aria-label')))
        removed_x = t7g['teams'][0][0]
        first_x.click()
        page.wait_for_timeout(200)
        t7h = page.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), chips: document.querySelectorAll('#nameChips .chip').length,
            toast: document.getElementById('toastText').textContent }) """)
        check('× in team removes that member from its team and the top roster at once, marks dirty (local draft 임시 저장됨 · TV 미반영)',
              t7h['snap']['teams'][0] == t7g['teams'][0][1:] and removed_x not in t7h['snap']['members']
              and len(t7h['snap']['members']) == 15 and t7h['chips'] == 15 and len(t7h['snap']['teams']) == 6
              and t7h['snap']['dirty'] and t7h['snap']['saveStatus'] == '임시 저장됨 · TV 미반영' and '삭제했어요' in t7h['toast'], (t7h['snap']['teams'][0], t7h['toast'], t7h['snap']['saveStatus']))

        check('"+ 팀 추가" button visible in 3. 팀 편성 header', page.is_visible('#addTeamBtn') and page.inner_text('#addTeamBtn').strip() == '+ 팀 추가')
        page.click('#addTeamBtn')
        page.wait_for_timeout(180)
        t7i = page.evaluate("""() => { const cards = document.querySelectorAll('.team-card'); const c = cards[6];
            return { snap: window.__DOT_TEAM.snapshot(), cardCount: cards.length,
              emptyText: c && c.querySelector('.tc-empty') ? c.querySelector('.tc-empty').textContent : null,
              delAria: c ? c.querySelector('.team-del').getAttribute('aria-label') : null,
              summary: document.getElementById('teamSummary').textContent,
              addH: document.getElementById('addTeamBtn').getBoundingClientRect().height }; }""")
        check('+ 팀 추가 → new empty TEAM G card with "비어 있음 · 여기로 드래그" + team × aria-label + dirty + summary 7팀',
              len(t7i['snap']['teams']) == 7 and t7i['snap']['teams'][6] == [] and t7i['cardCount'] == 7
              and t7i['emptyText'] == '비어 있음 · 여기로 드래그' and t7i['delAria'] == 'TEAM G 삭제'
              and t7i['summary'] == '3인조 · 15명 · 7팀' and t7i['snap']['dirty'] and t7i['addH'] >= 36, t7i)

        # 빈 팀 카드(TEAM G)로 드래그 → 그 팀에 들어간다 (카드 유지)
        moved_g = t7i['snap']['teams'][5][0]
        src = page.locator('.team-card').nth(5).locator('.member').nth(0)
        cardG = page.locator('.team-card').nth(6)
        cardG.evaluate("el => el.scrollIntoView({block: 'center'})")
        page.wait_for_timeout(150)
        sb = src.bounding_box(); hb = cardG.locator('.tc-head').bounding_box()
        page.mouse.move(sb['x'] + sb['width'] / 2, sb['y'] + sb['height'] / 2)
        page.mouse.down()
        page.mouse.move(sb['x'] + sb['width'] / 2 + 14, sb['y'] + sb['height'] / 2, steps=3)
        page.mouse.move(hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2, steps=8)
        page.wait_for_timeout(120)
        dropg = page.evaluate("() => document.querySelectorAll('.team-card.is-drop').length")
        page.mouse.up()
        page.wait_for_timeout(220)
        t7j = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('drag onto the empty team card → highlighted and member lands in TEAM G (no team added/removed)',
              dropg == 1 and t7j['teams'][6] == [moved_g] and moved_g not in t7j['teams'][5] and len(t7j['teams']) == 7,
              (dropg, t7j['teams'][6], t7j['teams'][5]))

        # + 팀 추가 한 번 더 → TEAM H → 빈 팀 × 로 바로 삭제
        page.click('#addTeamBtn')
        page.wait_for_timeout(180)
        t7k = page.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('+ 팀 추가 again → TEAM H empty card (8 teams)', len(t7k['teams']) == 8 and t7k['teams'][7] == [], [len(t) for t in t7k['teams']])
        cardH = page.locator('.team-card').nth(7)
        cardH.evaluate("el => el.scrollIntoView({block: 'center'})")
        del_h = cardH.locator('.team-del')
        check('team header × has aria-label "TEAM H 삭제"', del_h.get_attribute('aria-label') == 'TEAM H 삭제')
        del_h.click()
        page.wait_for_timeout(200)
        t7l = page.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent,
            cardCount: document.querySelectorAll('.team-card').length }) """)
        check('empty team × deletes it right away (8→7 teams, toast "빈 팀을 삭제했어요")',
              len(t7l['snap']['teams']) == 7 and t7l['cardCount'] == 7 and t7l['toast'] == '빈 팀을 삭제했어요', t7l['toast'])

        # 멤버가 있는 팀의 × → 안전 거절
        cardA = page.locator('.team-card').nth(0)
        cardA.evaluate("el => el.scrollIntoView({block: 'center'})")
        cardA.locator('.team-del').click()
        page.wait_for_timeout(200)
        t7m = page.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent }) """)
        check('team × on a team with members is safely refused (team kept, toast "멤버를 먼저 옮기거나 ×로 빼 주세요")',
              len(t7m['snap']['teams']) == 7 and t7m['snap']['teams'][0] == t7j['teams'][0]
              and t7m['toast'] == '멤버를 먼저 옮기거나 ×로 빼 주세요', t7m['toast'])

        # 다음 단계(시간표·자동 저장)용: 자동 저장된 슬롯을 비운 뒤 새로고침 → 16명 6팀 [3,3,3,3,2,2] 로 되돌림
        settle(page)
        srv.slots = {}
        page.evaluate("() => { try { Object.keys(localStorage).filter(k => k.indexOf('dot_team_draft_v1:') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) {} }")
        page.reload(wait_until='domcontentloaded')
        page.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        page.wait_for_timeout(300)
        page.fill('#namesInput', '\n'.join(NAMES_16))
        page.click('#addNamesBtn')
        page.wait_for_timeout(200)
        check('reload + paste 16 names → 3인조 · 16명 · 6팀 [3,3,3,3,2,2] restored for next steps',
              page.inner_text('#teamSummary') == '3인조 · 16명 · 6팀' and page.evaluate("() => window.__DOT_TEAM.snapshot().teams.map(t => t.length)") == [3, 3, 3, 3, 2, 2])
        # 새 규격: 수업 시간을 바꾸면 그 시간의 저장 팀(없으면 빈 화면)으로 전환된다 — 시간표 테스트는 초기화 후 깨끗한 상태로 진행
        page.click('#resetBtn')
        page.wait_for_timeout(100)
        page.click('#resetConfirmBtn')
        page.wait_for_timeout(140)
        check('reset (초기화) clears the 16-name unsaved draft → 0명 · dirty false', page.evaluate("() => window.__DOT_TEAM.snapshot().members.length") == 0
              and page.evaluate("() => window.__DOT_TEAM.snapshot().dirty") is False, page.evaluate("() => window.__DOT_TEAM.snapshot()"))

        # ── 8) 요일별 시간표 버튼 (KST 요일 · 월/화~금/토/일) ──
        days = page.evaluate("""() => { const o = {}; for (let d = 0; d <= 6; d++) o[d] = window.__DOT_TEAM.slotsForDay(d); return o; }""")
        check('timetable: Mon = 18:30·19:30·20:30 (no 10:00)', days['1'] == ['18:30', '19:30', '20:30'] and '10:00' not in days['1'], days['1'])
        check('timetable: Tue–Fri = 10:00·18:30·19:30·20:30 (Fri 20:30 special included)', all(days[str(d)] == ['10:00', '18:30', '19:30', '20:30'] for d in (2, 3, 4, 5)), days)
        check('timetable: Sat = 10:00·11:30 only', days['6'] == ['10:00', '11:30'], days['6'])
        check('timetable: Sun = no regular classes ([])', days['0'] == [], days['0'])

        def set_now(ms):
            page.evaluate("(ms) => { if (!window.__realNow) window.__realNow = Date.now; Date.now = () => ms; window.__DOT_TEAM.refreshTimetable(); }", ms)

        def reset_now():
            page.evaluate("() => { if (window.__realNow) { Date.now = window.__realNow; window.__realNow = null; } window.__DOT_TEAM.refreshTimetable(); }")

        def tt_state():
            return page.evaluate("""() => ({
                chips: [...document.querySelectorAll('#slotChips .slot-chip')].map(b => b.getAttribute('data-slot')),
                labels: [...document.querySelectorAll('#slotChips .slot-chip')].map(b => b.innerText.replace(/\\n/g, ' ')),
                pressed: [...document.querySelectorAll('#slotChips .slot-chip[aria-pressed="true"]')].map(b => b.getAttribute('data-slot')),
                day: document.getElementById('ttDay').textContent,
                closed: !document.getElementById('slotClosed').hidden,
                closedText: document.getElementById('slotClosed').textContent,
                note: document.getElementById('slotNote').textContent,
                warn: !document.getElementById('slotWarn').hidden,
                warnText: document.getElementById('slotWarn').textContent,
                classTime: window.__DOT_TEAM.snapshot().classTime,
                touched: window.__DOT_TEAM.snapshot().classTimeTouched
            })""")

        def click_slot(slot):
            page.click('#slotChips .slot-chip[data-slot="%s"]' % slot)
            page.wait_for_timeout(90)

        # 월요일 17:00 KST — 오전 10:00 없음, 기본 18:30, '18:30 수업 · 19:20 자동 종료'
        set_now(kst_epoch_ms(2026, 12, 28, 17, 0))
        m = tt_state()
        check('Mon 17:00: chips = 18:30/19:30/20:30 (no 10:00) + day label 월요일', m['chips'] == ['18:30', '19:30', '20:30'] and m['day'] == '월요일' and not m['closed'], m)
        check('Mon 17:00: default = 18:30 + note "18:30 수업 · 19:20 자동 종료" + chip sub-label "~19:20"',
              m['pressed'] == ['18:30'] and m['classTime'] == '18:30' and m['note'] == '18:30 수업 · 19:20 자동 종료'
              and m['labels'][0] == '18:30 ~19:20' and not m['warn'], m)

        # 월 19:25 — 18:30 은 19:20 에 끝났으니 다음 슬롯 19:30
        set_now(kst_epoch_ms(2026, 12, 28, 19, 25))
        m2 = tt_state()
        check('Mon 19:25: 18:30 ended at 19:20 → default moves to 19:30 · 20:20 자동 종료', m2['pressed'] == ['19:30'] and m2['note'] == '19:30 수업 · 20:20 자동 종료', m2)

        # 화 12:49 — 4개 칩, 10:00 은 10:50 에 끝나서 기본 18:30
        set_now(kst_epoch_ms(2026, 12, 29, 12, 49))
        t = tt_state()
        check('Tue 12:49: chips = 10:00/18:30/19:30/20:30, default = 18:30 (10:00 ended 10:50)', t['chips'] == ['10:00', '18:30', '19:30', '20:30'] and t['pressed'] == ['18:30'] and t['day'] == '화요일', t)
        # 화 09:00 → 10:00
        set_now(kst_epoch_ms(2026, 12, 29, 9, 0))
        t2 = tt_state()
        check('Tue 09:00: default = 10:00 · 10:50 자동 종료', t2['pressed'] == ['10:00'] and t2['note'] == '10:00 수업 · 10:50 자동 종료', t2)
        # 화 19:20 정각 — 18:30 은 이미 끝남 (시작+50분 = 19:20) → 19:30
        set_now(kst_epoch_ms(2026, 12, 29, 19, 20))
        check('Tue 19:20:00 exactly → 18:30 expired, default = 19:30', tt_state()['pressed'] == ['19:30'], tt_state()['pressed'])
        # 화 21:30 — 다 끝남 → 오늘 마지막 슬롯 20:30 + 이미 끝난 수업 경고
        set_now(kst_epoch_ms(2026, 12, 29, 21, 30))
        t3 = tt_state()
        check('Tue 21:30: all slots ended → default = last slot 20:30 with "이미 끝난 수업이에요 — TV에 바로 안 떠요" warning',
              t3['pressed'] == ['20:30'] and t3['warn'] and '이미 끝난 수업이에요' in t3['warnText'] and 'TV에 바로 안 떠요' in t3['warnText'], t3)

        # 토요일 10:40 → 10:00 (10:50 종료 전) / 11:00 → 11:30
        set_now(kst_epoch_ms(2027, 1, 2, 10, 40))
        s1 = tt_state()
        check('Sat 10:40: chips = 10:00/11:30 only, default = 10:00 · 10:50 자동 종료', s1['chips'] == ['10:00', '11:30'] and s1['pressed'] == ['10:00'] and s1['note'] == '10:00 수업 · 10:50 자동 종료' and s1['day'] == '토요일', s1)
        set_now(kst_epoch_ms(2027, 1, 2, 11, 0))
        s2 = tt_state()
        check('Sat 11:00: 10:00 ended 10:50 → default = 11:30 · 12:20 자동 종료', s2['pressed'] == ['11:30'] and s2['note'] == '11:30 수업 · 12:20 자동 종료', s2)

        # 일요일 — 버튼 없이 "일요일은 정규 수업이 없어요"
        set_now(kst_epoch_ms(2027, 1, 3, 10, 0))
        su = tt_state()
        check('Sun: no slot buttons + "일요일은 정규 수업이 없어요" notice + classTime empty',
              su['chips'] == [] and su['closed'] and su['closedText'].strip() == '일요일은 정규 수업이 없어요' and su['classTime'] == '' and not su['warn'], su)

        # 30초 자동 재계산 vs 코치가 직접 고른 선택 유지(touched) + 지난 슬롯 경고
        set_now(kst_epoch_ms(2026, 12, 29, 12, 0))
        click_slot('10:00')  # 10:50 에 이미 끝난 슬롯
        page.wait_for_timeout(80)
        p1 = tt_state()
        check('clicking a past slot is allowed and shows the warning (이미 끝난 수업이에요 — TV에 바로 안 떠요)',
              p1['classTime'] == '10:00' and p1['touched'] and p1['pressed'] == ['10:00'] and p1['warn'] and p1['note'] == '10:00 수업 · 10:50 자동 종료', p1)
        set_now(kst_epoch_ms(2026, 12, 29, 20, 30))  # 시간이 흘러도(기본값은 20:30 이 될 상황) 코치 선택 유지
        p2 = tt_state()
        check('coach-selected slot is kept on recalculation (touched) even as time passes', p2['pressed'] == ['10:00'] and p2['classTime'] == '10:00' and p2['touched'], p2)
        # 날짜가 바뀌면 그 날 시간표로 갈아 끼우고 기본값으로 돌아온다
        set_now(kst_epoch_ms(2027, 1, 3, 10, 0))
        set_now(kst_epoch_ms(2026, 12, 29, 17, 0))
        p3 = tt_state()
        check('day change resets to the new day default (Tue 17:00 → 18:30, untouched)', p3['pressed'] == ['18:30'] and not p3['touched'], p3)

        # 수업 시간이 바뀌면 안내도 따라 바뀐다: 19:30 선택 → 20:20 자동 종료
        click_slot('19:30')
        p4 = tt_state()
        check('selecting 19:30 → pressed moves, note "19:30 수업 · 20:20 자동 종료", warning hidden (future slot)',
              p4['pressed'] == ['19:30'] and p4['note'] == '19:30 수업 · 20:20 자동 종료' and not p4['warn'], p4)

        # ── 9) TV에 띄우기 저장 + 자동 종료 안내 ──
        fake_ms = kst_epoch_ms(2026, 12, 29, 17, 0)  # 가짜 시각 화 2026-12-29 17:00 KST (서버 mock 도 같은 시각)
        srv.now_ms = fake_ms
        set_now(fake_ms)
        click_slot('18:30')
        page.fill('#namesInput', '\n'.join(NAMES_16))
        page.click('#addNamesBtn')
        page.wait_for_timeout(200)
        save_ui = page.evaluate("""() => ({ btn: document.getElementById('saveBtn').textContent, tag: document.getElementById('draftTag').textContent,
            kind: window.__DOT_TEAM.snapshot().saveStatusKind, barHidden: document.getElementById('draftBar').hidden,
            hint: document.getElementById('saveHint').textContent,
            slot11: document.querySelectorAll('#slotChips .slot-chip .slot-saved:not([hidden])').length }) """)
        check('v1.14.0 editing shows local draft bar 임시 저장됨 · TV 미반영 + TV에 반영 button + guide "19:20까지 TV에 표시돼요 (다음 타임은 만료 후 자동 전환)" (no server save yet, no saved mark)',
              save_ui['btn'] == 'TV에 반영' and save_ui['tag'] == '임시 저장됨 · TV 미반영' and save_ui['kind'] == 'draft' and not save_ui['barHidden']
              and save_ui['hint'] == '19:20까지 TV에 표시돼요 (다음 타임은 만료 후 자동 전환)' and save_ui['slot11'] == 0 and len(srv.saves) == 0, save_ui)
        page.wait_for_timeout(700)  # 0.5s 디바운스 지나도 서버로는 아무것도 안 보낸다
        check('v1.14.0 no live server POST while editing (draft stays in localStorage only)', len(srv.saves) == 0 and page.evaluate("() => window.__DOT_TEAM.snapshot().draftStoredKeys").count('dot_team_draft_v1:2026-12-29:18:30') == 1,
              (len(srv.saves), page.evaluate("() => window.__DOT_TEAM.snapshot().draftStoredKeys")))
        publish(page)
        check('v1.14.0 clicking TV에 반영 → status TV 반영됨 ✓ (1 save POST)', page.inner_text('#draftTag') == 'TV 반영됨 ✓' and len(srv.saves) == 1,
              (page.inner_text('#draftTag'), len(srv.saves)))
        check('publish → savedBox shows "지금 TV에 표시 중 · 18:30 수업 · 17:00 업데이트 · 19:20 자동 종료" + chip "18:30 (6팀)" (no 90분)',
              page.is_visible('#savedBox') and '지금 TV에 표시 중 · 18:30 수업 · 17:00 업데이트 · 19:20 자동 종료' in page.inner_text('#savedStatus')
              and '18:30 (6팀)' in page.inner_text('#savedChips') and '90분' not in page.inner_text('#savedBox'),
              page.inner_text('#savedBox'))
        saved_marks = page.evaluate("""() => ({ marked: [...document.querySelectorAll('#slotChips .slot-chip.is-saved')].map(b => b.getAttribute('data-slot')),
            badge: document.querySelector('#slotChips .slot-chip[data-slot="18:30"] .slot-saved').hidden }) """)
        check('saved slot chip 18:30 gets 저장됨 badge · draft tag is TV 반영됨 ✓ and draft cleared', saved_marks['marked'] == ['18:30'] and saved_marks['badge'] is False
              and page.inner_text('#draftTag') == 'TV 반영됨 ✓' and page.evaluate("() => window.__DOT_TEAM.snapshot().draftStoredKeys") == [], saved_marks)
        sent = srv.saves[-1] if srv.saves else {}
        check('save POST body: action=save · teamSize=3 · 6 teams · 16 names · classTime=18:30 · date=2026-12-29 · version=0 · no zones key',
              sent.get('action') == 'save' and sent.get('teamSize') == 3 and len(sent.get('teams') or []) == 6 and sum(len(t) for t in sent.get('teams') or []) == 16
              and sent.get('classTime') == '18:30' and sent.get('date') == '2026-12-29' and sent.get('version') == 0 and 'zones' not in sent, sent)
        sl_key = '2026-12-29 18:30'
        check('server stored slot version 1 and UI reflects it', (srv.slots.get(sl_key) or {}).get('version') == 1 and page.evaluate("() => window.__DOT_TEAM.snapshot().version") == 1)
        check('server stored slot classDate=2026-12-29 · classTime=18:30 → showFrom 18:20 / expiresAt 19:20 KST; dirty cleared after autosave',
              (srv.slots.get(sl_key) or {}).get('classTime') == '18:30' and (srv.slots.get(sl_key) or {}).get('classDate') == '2026-12-29'
              and (srv.slots.get(sl_key) or {}).get('showFrom') == '2026-12-29T09:20:00.000Z' and (srv.slots.get(sl_key) or {}).get('expiresAt') == '2026-12-29T10:20:00.000Z'
              and page.evaluate("() => window.__DOT_TEAM.snapshot().dirty") is False, srv.slots.get(sl_key))

        # 스크린샷: 편성 화면 (16명 · 6팀) — 토스트가 사라진 뒤 깔끔하게
        page.evaluate("() => window.scrollTo(0, 0)")
        page.wait_for_timeout(2400)
        page.screenshot(path=os.path.join(SHOT_DIR, 'team_builder_mobile_390.png'), full_page=True)
        # 스크린샷: 요일별 시간표 칩 + HH:MM 자동 종료 안내 + 드래그 힌트
        page.screenshot(path=os.path.join(SHOT_DIR, 'team_timetable_dnd_390.png'), full_page=True)
        check('timetable+dnd screenshot saved (team_timetable_dnd_390.png)', os.path.isfile(os.path.join(SHOT_DIR, 'team_timetable_dnd_390.png')))
        box = page.evaluate("""() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })""")
        check('390px: no horizontal overflow', box['sw'] <= 390 and box['iw'] == 390, box)

        # ── 10) 409 충돌 처리 (TV에 반영) ──
        srv.reject_next_conflict = True
        page.fill('#namesInput', '충돌테스트')
        page.click('#addNamesBtn')
        page.wait_for_timeout(150)
        check('v1.14.0 adding a name after a clean publish only creates a local draft (no immediate POST)', len(srv.saves) == 1 and page.evaluate("() => window.__DOT_TEAM.snapshot().saveStatusKind") == 'draft',
              (len(srv.saves), page.evaluate("() => window.__DOT_TEAM.snapshot().saveStatusKind")))
        page.click('#saveBtn')
        page.wait_for_function("() => !document.getElementById('conflictBox').hidden", timeout=5000)
        cf1 = page.evaluate("""() => ({ cHidden: document.getElementById('conflictBox').hidden, text: document.getElementById('conflictBox').textContent,
            status: document.getElementById('draftTag').textContent, kind: window.__DOT_TEAM.snapshot().saveStatusKind,
            disabled: document.getElementById('saveBtn').disabled, draftKeys: window.__DOT_TEAM.snapshot().draftStoredKeys }) """)
        check('409 conflict on TV에 반영 → conflictBox visible + draft tag 반영 실패 — 다시 시도 (button enabled) · draft kept · UI not locked',
              cf1['cHidden'] is False and '먼저 바뀌었어요' in cf1['text'] and cf1['status'] == '반영 실패 — 다시 시도'
              and cf1['kind'] == 'error' and cf1['disabled'] is False and 'dot_team_draft_v1:2026-12-29:18:30' in cf1['draftKeys'], cf1)
        srv.slots[sl_key] = dict(srv.slots[sl_key], version=5)
        page.click('#conflictReloadBtn')
        page.wait_for_timeout(600)
        check('reload latest after 409 → conflictBox hidden + local draft discarded + latest server slot restored (version 5 · 16명) + toast 최신 상태를 불러왔어요',
              page.is_hidden('#conflictBox') and page.evaluate("() => window.__DOT_TEAM.snapshot().version") == 5
              and page.evaluate("() => window.__DOT_TEAM.snapshot().members.length") == 16
              and page.inner_text('#toastText') == '최신 상태를 불러왔어요' and page.evaluate("() => window.__DOT_TEAM.snapshot().draftStoredKeys") == [],
              (page.evaluate("() => window.__DOT_TEAM.snapshot()"), page.inner_text('#toastText')))
        # 충돌 해결 후 다시 편집 → TV에 반영하면 새 version(5)로 저장되어 6이 된다
        page.locator('.team-card').nth(0).locator('.member-x').nth(0).click()
        page.wait_for_timeout(150)
        publish(page)
        page.wait_for_function("() => window.__DOT_TEAM.snapshot().version === 6", timeout=5000)
        check('editing again after reload + TV에 반영 → save succeeds with version 6 (conflict recovered)', (srv.slots.get(sl_key) or {}).get('version') == 6
              and page.is_visible('#savedBox') and page.is_hidden('#conflictBox') and page.inner_text('#draftTag') == 'TV 반영됨 ✓',
              ((srv.slots.get(sl_key) or {}).get('version'), page.inner_text('#draftTag')))
        srv.saves.clear()

        # 가짜 시각 해제 — 이후 단계는 실제 시각
        reset_now()
        srv.now_ms = None

        # ── 11) XSS — 이름은 textContent 로만 ──
        xss = '<img/src=x/onerror=window.__xss=1>'
        page.fill('#namesInput', xss)
        page.click('#addNamesBtn')
        page.wait_for_timeout(200)
        publish(page)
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

        # ── 11b) 📷 캡처로 이름 채우기 (extract_names · mock /api/team · Gemini 비전) ──
        tmpdir = tempfile.mkdtemp(prefix='team-ocr-test-')
        try:
            img_big = os.path.join(tmpdir, 'attend_2000x1200.png')
            img_small = os.path.join(tmpdir, 'attend_64x64.png')
            make_test_png(img_big, 2000, 1200)
            make_test_png(img_small, 64, 64)
            page.evaluate("() => window.scrollTo(0, 0)")
            # v1.14.0: OCR 은 기본 접힌 '더보기' details 안 (메인 화면은 깔끔하게)
            ocr_collapsed = page.evaluate("""() => { const d = document.getElementById('ocrDetails'); const b = document.getElementById('ocrBtn').getBoundingClientRect();
                return { open: d.open, hidden: d.hidden, summary: document.getElementById('ocrSummary').textContent, btnH: b.height } }""")
            check('v1.14.0 📷 캡처로 이름 채우기 is collapsed inside <details> 더보기 · 캡처로 채우기(예비) by default (main screen clean)',
                  ocr_collapsed['open'] is False and ocr_collapsed['hidden'] is False and ocr_collapsed['summary'] == '더보기 · 캡처로 채우기(예비)' and page.evaluate("() => !document.getElementById('ocrDetails').hasAttribute('open')"), ocr_collapsed)
            page.click('#ocrSummary')
            page.wait_for_timeout(150)
            check('v1.14.0 tapping 더보기 opens OCR details with the 📷 button inside 명단 card',
                  page.evaluate("() => document.getElementById('ocrDetails').open") and page.is_visible('#ocrBtn')
                  and page.inner_text('#ocrBtn').strip() == '📷 캡처로 이름 채우기'
                  and page.evaluate("() => document.getElementById('namesCard').contains(document.getElementById('ocrBtn')) && document.getElementById('namesCard').contains(document.getElementById('addNamesBtn'))"))
            check('ocr file input: type=file · accept="image/*" · hidden',
                  page.evaluate("() => { const i = document.getElementById('ocrFileInput'); return !!i && i.type === 'file' && i.getAttribute('accept') === 'image/*' && i.hidden; }"))
            check('ocr tiny note: "전화번호가 안 보이는 화면으로 올려 주세요 · 무료 API 사용"',
                  page.evaluate("() => document.querySelector('.ocr-note').textContent.trim()") == '전화번호가 안 보이는 화면으로 올려 주세요 · 무료 API 사용')
            check('ocr brand tone: ivory accent on dark surface (not blue) + status line hidden before use',
                  page.evaluate("""() => {
                    const b = document.getElementById('ocrBtn'); const cs = getComputedStyle(b);
                    const h = document.documentElement.innerHTML;
                    return document.getElementById('ocrStatus').hidden && cs.color !== 'rgb(0, 0, 255)' && !/169, 199, 255|0, 119, 255/.test(cs.backgroundColor);
                  }"""))
            with page.expect_file_chooser(timeout=4000) as fc:
                page.click('#ocrBtn')
            check('clicking 📷 button opens the file chooser (accept image/*)', fc.value is not None)

            # 성공: 2000x1200 PNG → 캔버스 압축(1400x840 JPEG) → 3명 추가 + 버튼 비활성/로딩 문구
            ocr_before = page.evaluate("() => window.__DOT_TEAM.snapshot().members")
            ocr_before_teams = page.evaluate("() => window.__DOT_TEAM.snapshot().teams")
            srv.ocr_calls.clear()
            srv.ocr_status = 200
            srv.ocr_names = ['김민수', '이지연', '박태호']
            srv.ocr_delay = 0.9
            page.set_input_files('#ocrFileInput', img_big)
            page.wait_for_function("() => document.getElementById('ocrBtn').textContent.indexOf('캡처에서 이름 찾는 중') >= 0", timeout=6000)
            busy = page.evaluate("""() => ({
                disabled: document.getElementById('ocrBtn').disabled,
                text: document.getElementById('ocrBtn').textContent,
                status: document.getElementById('ocrStatus').textContent,
                statusHidden: document.getElementById('ocrStatus').hidden,
                pending: window.__DOT_TEAM.snapshot().ocrPending
            })""")
            check('uploading: button disabled + "캡처에서 이름 찾는 중…" + status line',
                  busy['disabled'] and busy['text'] == '캡처에서 이름 찾는 중…' and busy['status'] == '캡처에서 이름 찾는 중…'
                  and not busy['statusHidden'] and busy['pending'], busy)
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().ocrPending === false", timeout=10000)
            page.wait_for_timeout(120)
            ocr_after = page.evaluate("""() => ({
                snap: window.__DOT_TEAM.snapshot(),
                btnText: document.getElementById('ocrBtn').textContent,
                btnDisabled: document.getElementById('ocrBtn').disabled,
                status: document.getElementById('ocrStatus').textContent,
                statusHidden: document.getElementById('ocrStatus').hidden,
                statusErr: document.getElementById('ocrStatus').classList.contains('is-err'),
                toast: document.getElementById('toast').hidden ? '' : document.getElementById('toastText').textContent,
                chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
                count: document.getElementById('namesCount').textContent
            })""")
            ocr_new_names = ['김민수', '이지연', '박태호']
            ocr_teams_after = ocr_after['snap']['teams']
            ocr_kept = len(ocr_teams_after) >= len(ocr_before_teams) and all(
                ocr_teams_after[i][:len(t)] == t for i, t in enumerate(ocr_before_teams))
            check('#38012: extract_names success keeps existing teams untouched and appends only the 3 new names (명단 chips + count updated)',
                  sorted(ocr_after['snap']['members']) == sorted(ocr_before + ocr_new_names)
                  and ocr_kept
                  and all(any(n in tm for tm in ocr_teams_after) for n in ocr_new_names)
                  and all(c in ocr_after['chips'] for c in ocr_new_names)
                  and ocr_after['count'] == str(len(ocr_before) + 3) + '명',
                  (ocr_after['snap']['members'][-4:], ocr_after['chips'][-3:], ocr_after['count'], ocr_before_teams, ocr_teams_after))
            check('status line "3명 찾았어요 — 명단에 추가했어요" + toast "3명 찾았어요" + button restored',
                  ocr_after['status'] == '3명 찾았어요 — 명단에 추가했어요' and not ocr_after['statusHidden'] and not ocr_after['statusErr']
                  and ocr_after['toast'] == '3명 찾았어요' and ocr_after['btnText'] == '📷 캡처로 이름 채우기' and not ocr_after['btnDisabled'], ocr_after)
            check('names added via OCR keep existing teams + mark local draft (임시 저장됨 · TV 미반영 · no server save)',
                  ocr_after['snap']['saveStatus'] == '임시 저장됨 · TV 미반영' and ocr_after['snap']['saveStatusKind'] == 'draft'
                  and sum(len(t) for t in ocr_after['snap']['teams']) == len(ocr_after['snap']['members']) and ocr_kept)
            sent = srv.ocr_calls[-1] if srv.ocr_calls else {}
            raw_img = base64.b64decode(sent.get('imageBase64') or '')
            dims = jpeg_dimensions(raw_img)
            check('client compressed 2000x1200 PNG → JPEG q=0.82 base64 (magic FF D8 · 1400x840 · mimeType image/jpeg)',
                  sent.get('action') == 'extract_names' and sent.get('mimeType') == 'image/jpeg' and raw_img[:2] == b'\xff\xd8'
                  and dims == (1400, 840), (sent.get('action'), sent.get('mimeType'), dims, len(raw_img)))
            check('base64 sent has no data: prefix and no phone/PIN data attached', 'data:' not in str(sent.get('imageBase64') or '')
                  and set(sent.keys()) == {'action', 'imageBase64', 'mimeType'}, sorted(sent.keys()))
            # 스크린샷: 390px /team — 새 📷 버튼 + 안내 + 요일별 시간표 + 브랜드 컬러
            page.screenshot(path=os.path.join(SHOT_DIR, 'team_ocr_button_390.png'), full_page=True)
            check('screenshot team_ocr_button_390.png saved (📷 캡처로 이름 채우기 + note + timetable)',
                  os.path.isfile(os.path.join(SHOT_DIR, 'team_ocr_button_390.png')))
            bx = page.evaluate("""() => {
                const b = document.getElementById('ocrBtn').getBoundingClientRect();
                const c = document.getElementById('namesCard').getBoundingClientRect();
                return { sw: document.documentElement.scrollWidth, iw: window.innerWidth, btnH: b.height, btnW: b.width, cardW: c.width };
            }""")
            check('390px: ocr button fits inside 명단 card · height ≥ 40 · no horizontal overflow',
                  bx['sw'] <= 390 and bx['iw'] == 390 and bx['btnH'] >= 40 and bx['btnW'] <= bx['cardW'], bx)

            # 0명: 안내 문구, 명단 변화 없음
            srv.ocr_delay = 0
            members_after_ok = len(ocr_after['snap']['members'])
            srv.ocr_status = 200
            srv.ocr_names = []
            page.set_input_files('#ocrFileInput', img_small)
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().ocrPending === false && document.getElementById('ocrStatus').textContent.indexOf('이름을 못 찾았어요') >= 0", timeout=8000)
            z = page.evaluate("""() => ({ n: window.__DOT_TEAM.snapshot().members.length, status: document.getElementById('ocrStatus').textContent,
                toast: document.getElementById('toastText').textContent, btn: document.getElementById('ocrBtn').textContent, err: document.getElementById('ocrStatus').classList.contains('is-err') })""")
            check('0 names → "이름을 못 찾았어요 — 다른 각도나 밝은 사진으로 올려 주세요" · no names added · button restored',
                  z['n'] == members_after_ok and z['status'] == '이름을 못 찾았어요 — 다른 각도나 밝은 사진으로 올려 주세요'
                  and not z['err'] and z['btn'] == '📷 캡처로 이름 채우기', z)

            # 503 not_configured
            srv.ocr_status = 503
            page.set_input_files('#ocrFileInput', img_small)
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().ocrPending === false && document.getElementById('ocrStatus').textContent.indexOf('캡처 인식 설정이 아직 안 돼 있어요') >= 0", timeout=8000)
            e5 = page.evaluate("""() => ({ status: document.getElementById('ocrStatus').textContent, err: document.getElementById('ocrStatus').classList.contains('is-err'),
                hidden: document.getElementById('ocrStatus').hidden, btn: document.getElementById('ocrBtn').textContent, disabled: document.getElementById('ocrBtn').disabled,
                n: window.__DOT_TEAM.snapshot().members.length })""")
            check('503 not_configured → status "캡처 인식 설정이 아직 안 돼 있어요" (error tone) · members unchanged · button restored',
                  e5['status'] == '캡처 인식 설정이 아직 안 돼 있어요' and e5['err'] and not e5['hidden']
                  and e5['btn'] == '📷 캡처로 이름 채우기' and not e5['disabled'] and e5['n'] == members_after_ok, e5)
            srv.ocr_status = 200

            # 중복: OCR 로 같은 이름이 다시 오면 기존 규칙대로 추가 + 중복 경고
            srv.ocr_names = ['김민수']
            page.set_input_files('#ocrFileInput', img_small)
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().ocrPending === false && document.getElementById('ocrStatus').textContent.indexOf('1명 찾았어요') >= 0", timeout=8000)
            dup = page.evaluate("""() => ({ dupVisible: !document.getElementById('dupWarn').hidden, dupText: document.getElementById('dupWarn').textContent,
                dupFlag: window.__DOT_TEAM.snapshot().duplicates.some(d => d.name === '김민수' && d.count === 2),
                n: window.__DOT_TEAM.snapshot().members.length, chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
                status: document.getElementById('ocrStatus').textContent })""")
            check('OCR duplicate follows existing rule: added again (김민수 → 김민수 A·김민수 B) + dupWarn + status "1명 찾았어요 — 명단에 추가했어요"',
                  dup['dupVisible'] and '김민수' in dup['dupText'] and '2명' in dup['dupText'] and '김민수 A' in dup['dupText'] and '김민수 B' in dup['dupText']
                  and dup['dupFlag'] and dup['n'] == members_after_ok + 1
                  and dup['chips'].count('김민수 A') == 1 and dup['chips'].count('김민수 B') == 1 and dup['chips'].count('김민수') == 0
                  and dup['status'] == '1명 찾았어요 — 명단에 추가했어요', dup)
            # 잘못 잡힌 이름은 기존 × 로 바로 지울 수 있다 (추가된 쪽 = 김민수 B)
            page.locator('#nameChips .chip-x[aria-label="김민수 B 삭제"]').click()
            page.wait_for_timeout(150)
            after_rm = page.evaluate("""() => ({ n: window.__DOT_TEAM.snapshot().members.length, dupHidden: document.getElementById('dupWarn').hidden,
                chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent) })""")
            check('chip × removes an OCR-added name right away (duplicate warning disappears, remaining 김민수 is plain again)',
                  after_rm['n'] == members_after_ok and after_rm['dupHidden'] and after_rm['chips'].count('김민수') == 1, after_rm)
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)

        # ── 12) 잠금(로그아웃) → 로그인 화면 + 쿠키 삭제 ──
        page.click('#lockBtn')
        page.wait_for_timeout(400)
        check('잠금(logout) → login screen, builder hidden', page.is_visible('#loginScreen') and page.is_hidden('#builderScreen'))
        page.reload(wait_until='domcontentloaded')
        page.wait_for_timeout(500)
        check('after logout + reload stays on login screen (cookie cleared)', page.is_visible('#loginScreen') and page.is_hidden('#builderScreen'))
        ctx.close()
        srv.slots = {}  # 이후 새 컨텍스트(320px·터치·동명이인)는 빈 서버 상태에서 시작

        # ── 13) 320×568 오버플로 없음 ──
        ctx2 = browser.new_context(viewport={'width': 320, 'height': 568}, device_scale_factor=1, locale='ko-KR')
        ctx2.add_cookies([{'name': 'dot_coach_session', 'value': COOKIE_COACH, 'url': base}])
        p2 = ctx2.new_page()
        p2.on('pageerror', lambda e: errors.append('320: ' + str(e)))
        p2.route('**/*', route)
        p2.goto(base + '/team', wait_until='domcontentloaded')
        p2.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        p2.wait_for_timeout(300)
        p2.evaluate("() => { document.getElementById('ocrDetails').open = true; }")
        p2.wait_for_timeout(100)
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
        check('320px: 📷 캡처로 이름 채우기 button ≥ 40px · fits inside 명단 card · note + accept=image/* intact', p2.evaluate("""() => {
              const b = document.getElementById('ocrBtn').getBoundingClientRect();
              const c = document.getElementById('namesCard').getBoundingClientRect();
              return b.height >= 40 && b.right <= c.right + 1 && b.width > 0
                && document.getElementById('ocrFileInput').getAttribute('accept') === 'image/*'
                && document.querySelector('.ocr-note').textContent.indexOf('전화번호가 안 보이는 화면') >= 0;
            }"""))
        o3 = p2.evaluate("""() => ({
            ocrRight: document.getElementById('ocrBtn').getBoundingClientRect().right,
            noteRight: document.querySelector('.ocr-note').getBoundingClientRect().right,
            status: (() => { const s = document.getElementById('ocrStatus'); s.hidden = false; s.textContent = '이름을 못 찾았어요 — 다른 각도나 밝은 사진으로 올려 주세요'; const r = s.getBoundingClientRect().right; s.hidden = true; s.textContent = ''; return r; })()
        })""")
        check('320px: ocr button / note / long status line do not overflow the viewport', o3['ocrRight'] <= 320 and o3['noteRight'] <= 320 and o3['status'] <= 320, o3)
        o4 = p2.evaluate("""() => { const mx = document.querySelector('.member-x').getBoundingClientRect(); const td = document.querySelector('.team-del').getBoundingClientRect(); const ab = document.getElementById('addTeamBtn').getBoundingClientRect(); return { mxW: mx.width, mxH: mx.height, tdW: td.width, tdH: td.height, abH: ab.height }; }""")
        check('320px: member × / team × / + 팀 추가 touch targets visible and ≥ 28px', o4['mxW'] >= 28 and o4['mxH'] >= 36 and o4['tdW'] >= 28 and o4['tdH'] >= 28 and o4['abH'] >= 36, o4)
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

        # ── 15) 터치 드래그 (CDP touch events · has_touch) — 120ms 홀드 후 swap, 빠른 스와이프는 드래그 아님 ──
        ctxT = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, device_scale_factor=1, locale='ko-KR')
        ctxT.add_cookies([{'name': 'dot_coach_session', 'value': COOKIE_COACH, 'url': base}])
        pT = ctxT.new_page()
        pT.on('pageerror', lambda e: errors.append('touch: ' + str(e)))
        pT.route('**/*', route)
        pT.goto(base + '/team', wait_until='domcontentloaded')
        pT.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pT.fill('#namesInput', '\n'.join(NAMES_16))
        pT.click('#addNamesBtn')
        pT.wait_for_timeout(300)
        settle(pT)  # 자동 저장(savedBox 등장)으로 레이아웃이 밀리지 않게 미리 끝낸다
        cdp = ctxT.new_cdp_session(pT)

        def touch_ev(t, pts):
            cdp.send('Input.dispatchTouchEvent', {'type': t, 'touchPoints': pts})

        pT.evaluate("() => document.querySelector('.team-card').scrollIntoView({block: 'center'})")
        pT.wait_for_timeout(150)
        tt0 = pT.evaluate("() => window.__DOT_TEAM.snapshot().teams")
        sbox = pT.locator('.team-card').nth(0).locator('.member').nth(0).bounding_box()
        dbox = pT.locator('.team-card').nth(1).locator('.member').nth(0).bounding_box()
        sx, sy = sbox['x'] + sbox['width'] / 2, sbox['y'] + sbox['height'] / 2
        dx2, dy2 = dbox['x'] + dbox['width'] / 2, dbox['y'] + dbox['height'] / 2
        touch_ev('touchStart', [{'x': sx, 'y': sy, 'id': 1}])
        pT.wait_for_timeout(200)  # 120ms 홀드 통과 → 드래그 시작
        mid_t = pT.evaluate("() => ({ ghost: !!document.getElementById('dragGhost'), dragging: window.__DOT_TEAM.snapshot().dragging })")
        check('touch: 120ms hold starts drag (floating ghost appears before any move)', mid_t['ghost'] and mid_t['dragging'], mid_t)
        for i in range(1, 7):
            touch_ev('touchMove', [{'x': sx + (dx2 - sx) * i / 6, 'y': sy + (dy2 - sy) * i / 6, 'id': 1}])
            pT.wait_for_timeout(25)
        hot = pT.evaluate("() => document.querySelectorAll('.member.is-drop').length")
        check('touch drag: target member highlighted while hovering', hot == 1, hot)
        touch_ev('touchEnd', [])
        pT.wait_for_timeout(240)
        tt1 = pT.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('touch drop on another member → swaps (pointerType touch + 120ms hold)',
              tt1['teams'][0][0] == tt0[1][0] and tt1['teams'][1][0] == tt0[0][0] and tt1['swap'] is None, (tt1['teams'][0], tt1['teams'][1]))

        # 빠른 스와이프(홀드 없이 바로 이동)는 드래그가 아니라 스크롤 — 편성 변화 없음
        pT.wait_for_timeout(700)
        tt2 = pT.evaluate("() => window.__DOT_TEAM.snapshot().teams")
        sb2 = pT.locator('.team-card').nth(0).locator('.member').nth(0).bounding_box()
        x2, y2 = sb2['x'] + sb2['width'] / 2, sb2['y'] + sb2['height'] / 2
        touch_ev('touchStart', [{'x': x2, 'y': y2, 'id': 2}])
        touch_ev('touchMove', [{'x': x2, 'y': y2 - 30, 'id': 2}])
        mid_sw = pT.evaluate("() => ({ ghost: !!document.getElementById('dragGhost'), dragging: window.__DOT_TEAM.snapshot().dragging })")
        touch_ev('touchMove', [{'x': x2, 'y': y2 - 70, 'id': 2}])
        touch_ev('touchEnd', [])
        pT.wait_for_timeout(240)
        tt3 = pT.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('quick touch swipe without hold does NOT start a drag (no ghost) and leaves teams unchanged (scroll stays natural)',
              not mid_sw['ghost'] and not mid_sw['dragging'] and tt3['teams'] == tt2 and tt3['swap'] is None, (mid_sw, tt3['teams'][0]))
        ctxT.close()

        # ── 16) 동명이인 자동 구분 · 멤버/팀 바로 삭제 · + 팀 추가 · 빈 팀 유지 · 빈 팀 제외 저장 (390px) ──
        srv.slots = {}
        ctxD = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1, locale='ko-KR')
        ctxD.add_cookies([{'name': 'dot_coach_session', 'value': COOKIE_COACH, 'url': base}])
        pd = ctxD.new_page()
        pd.on('pageerror', lambda e: errors.append('dupes: ' + str(e)))
        pd.route('**/*', route)
        pd.goto(base + '/team', wait_until='domcontentloaded')
        pd.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pd.wait_for_timeout(300)
        fake_d_ms = kst_epoch_ms(2026, 12, 30, 13, 0)  # 수 13:00 KST — 18:30 수업 선택, 만료 전
        srv.now_ms = fake_d_ms
        pd.evaluate("(ms) => { Date.now = () => ms; window.__DOT_TEAM.refreshTimetable(); }", fake_d_ms)

        def drag_to_card(pg, src, target):
            target.evaluate("el => el.scrollIntoView({block: 'center'})")
            pg.wait_for_timeout(150)
            sb = src.bounding_box(); tb = target.bounding_box()
            pg.mouse.move(sb['x'] + sb['width'] / 2, sb['y'] + sb['height'] / 2)
            pg.mouse.down()
            pg.mouse.move(sb['x'] + sb['width'] / 2 + 14, sb['y'] + sb['height'] / 2, steps=3)
            pg.mouse.move(tb['x'] + tb['width'] / 2, tb['y'] + tb['height'] / 2, steps=8)
            pg.wait_for_timeout(120)
            pg.mouse.up()
            pg.wait_for_timeout(220)

        # A) 같은 이름 2명 (배치 붙여넣기) → 민수 A · 민수 B
        pd.fill('#namesInput', '민수, 지연, 민수, 태호, 서연, 현우')
        pd.click('#addNamesBtn')
        pd.wait_for_timeout(250)
        d0 = pd.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(),
            chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            members: [...document.querySelectorAll('.member-name')].map(e => e.textContent),
            toast: document.getElementById('toastText').textContent, dupHidden: document.getElementById('dupWarn').hidden,
            dupText: document.getElementById('dupWarn').textContent }) """)
        check('same name twice → auto labels 민수 A / 민수 B in chips, team cards and labels (no suffix for unique names)',
              d0['chips'] == ['민수 A', '지연', '민수 B', '태호', '서연', '현우']
              and d0['members'] == ['민수 A', '지연', '민수 B', '태호', '서연', '현우']
              and d0['snap']['labels'] == [['민수 A', '지연', '민수 B'], ['태호', '서연', '현우']]
              and not d0['dupHidden'] and '민수 A' in d0['dupText'] and '민수 B' in d0['dupText']
              and '동명이인(민수 B)으로 추가했어요' in d0['toast'], (d0['chips'], d0['toast']))

        # B) 이미 있는 이름을 텍스트로 한 번 더 추가 → 민수 C 안내
        pd.fill('#namesInput', '민수')
        pd.click('#addNamesBtn')
        pd.wait_for_timeout(200)
        d1 = pd.evaluate("""() => ({ chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            toast: document.getElementById('toastText').textContent, n: window.__DOT_TEAM.snapshot().members.length }) """)
        check('adding an existing name again → allowed with toast "동명이인(민수 C)으로 추가했어요" (3rd occurrence gets C)',
              d1['n'] == 7 and d1['chips'].count('민수 A') == 1 and d1['chips'].count('민수 B') == 1 and d1['chips'].count('민수 C') == 1
              and d1['toast'] == '동명이인(민수 C)으로 추가했어요', (d1['chips'], d1['toast']))
        pd.locator('#nameChips .chip-x[aria-label="민수 C 삭제"]').click()
        pd.wait_for_timeout(180)
        d2 = pd.evaluate("() => ({ snap: window.__DOT_TEAM.snapshot(), chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent) })")
        check('removing 민수 C by its own chip returns to 6 names with 민수 A / 민수 B',
              d2['snap']['members'] == ['민수', '지연', '민수', '태호', '서연', '현우'] and d2['chips'] == ['민수 A', '지연', '민수 B', '태호', '서연', '현우'], d2)
        # 초기화: 6명을 한 번에 다시 넣어 2팀(3+3)으로 돌린다 (이 기기 초안·서버 슬롯을 비운 뒤)
        settle(pd)
        srv.slots = {}
        pd.evaluate("() => { try { Object.keys(localStorage).filter(k => k.indexOf('dot_team_draft_v1:') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) {} }")
        pd.reload(wait_until='domcontentloaded')
        pd.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pd.wait_for_timeout(300)
        pd.evaluate("(ms) => { Date.now = () => ms; window.__DOT_TEAM.refreshTimetable(); }", fake_d_ms)
        pd.fill('#namesInput', '민수, 지연, 민수, 태호, 서연, 현우')
        pd.click('#addNamesBtn')
        pd.wait_for_timeout(220)
        d2b = pd.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('re-paste 6 names (민수 twice) → 2 teams of 3 with 민수 A / 민수 B',
              d2b['teams'] == [['민수', '지연', '민수'], ['태호', '서연', '현우']]
              and d2b['labels'] == [['민수 A', '지연', '민수 B'], ['태호', '서연', '현우']], d2b['labels'])

        # C) 동명이인 개별 탭-맞바꾸기: 민수 A ↔ 태호
        pd.locator('.team-card').nth(0).locator('.member').nth(0).click()
        pd.wait_for_timeout(120)
        pd.locator('.team-card').nth(1).locator('.member').nth(0).click()
        pd.wait_for_timeout(180)
        d3 = pd.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('tap-swap with a duplicate moves only that person (민수 A↔태호): labels stay consistent (민수 A / 민수 B)',
              d3['teams'] == [['태호', '지연', '민수'], ['민수', '서연', '현우']]
              and d3['labels'] == [['태호', '지연', '민수 A'], ['민수 B', '서연', '현우']], d3['labels'])
        pd.locator('.team-card').nth(0).locator('.member').nth(0).click()
        pd.wait_for_timeout(120)
        pd.locator('.team-card').nth(1).locator('.member').nth(0).click()
        pd.wait_for_timeout(180)
        d3b = pd.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('swap back restores 민수 A·지연·민수 B / 태호·서연·현우',
              d3b['teams'] == [['민수', '지연', '민수'], ['태호', '서연', '현우']], d3b['teams'])

        # D) 동명이인 개별 드래그: 민수 B(A[2]) → TEAM B 헤더 → 그 한 명만 이동, 다시 A 로
        drag_to_card(pd, pd.locator('.team-card').nth(0).locator('.member').nth(2), pd.locator('.team-card').nth(1).locator('.tc-head'))
        d4b = pd.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('dragging 민수 B moves exactly one 민수 to TEAM B (A keeps 민수 A, B gains one 민수)',
              d4b['teams'] == [['민수', '지연'], ['태호', '서연', '현우', '민수']]
              and d4b['labels'][0] == ['민수 A', '지연'] and d4b['labels'][1][-1] == '민수 B'
              and d4b['members'].count('민수') == 2, d4b['labels'])
        drag_to_card(pd, pd.locator('.team-card').nth(1).locator('.member').nth(3), pd.locator('.team-card').nth(0).locator('.tc-head'))
        d4c = pd.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('dragging that 민수 back to TEAM A restores 3+3 with 민수 A / 민수 B',
              d4c['teams'] == [['민수', '지연', '민수'], ['태호', '서연', '현우']]
              and d4c['labels'] == [['민수 A', '지연', '민수 B'], ['태호', '서연', '현우']], d4c['labels'])

        # E) TV에 반영 → 동명이인은 표시 이름(민수 A·민수 B)으로 TV 에 보낸다
        check('v1.14.0 duplicate edits stay local draft until TV에 반영 is clicked', pd.evaluate("() => window.__DOT_TEAM.snapshot().saveStatusKind") == 'draft', pd.evaluate("() => window.__DOT_TEAM.snapshot().saveStatus"))
        publish(pd)
        de = pd.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), savedVisible: !document.getElementById('savedBox').hidden,
            savedText: document.getElementById('savedBox').textContent }) """)
        sent_e = srv.saves[-1] if srv.saves else {}
        check('publish sends display labels (민수 A / 민수 B) to TV so duplicates are distinguishable on the TV',
              sent_e.get('teams') == [['민수 A', '지연', '민수 B'], ['태호', '서연', '현우']]
              and de['savedVisible'] and '지금 TV에 표시 중 · 18:30 수업 · 13:00 업데이트 · 19:20 자동 종료' in de['savedText'] and '18:30 (2팀)' in de['savedText'] and not de['snap']['dirty']
              and de['snap']['saveStatus'] == 'TV 반영됨 ✓', (sent_e.get('teams'), de['savedText'], de['snap']['saveStatus']))

        # F) 저장 직후(clean)에서 팀 카드 멤버 × → 명단과 팀에서 즉시 삭제 + dirty (자동 저장 대기)
        pd.locator('.team-card').nth(0).locator('.member-x').nth(2).click()
        pd.wait_for_timeout(220)
        df = pd.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            dupHidden: document.getElementById('dupWarn').hidden, toast: document.getElementById('toastText').textContent }) """)
        check('× on 민수 B removes that member from team+roster, marks local draft after a clean publish (임시 저장됨 · TV 미반영), remaining 민수 is plain',
              df['snap']['teams'] == [['민수', '지연'], ['태호', '서연', '현우']] and df['chips'] == ['민수', '지연', '태호', '서연', '현우']
              and df['snap']['members'] == ['민수', '지연', '태호', '서연', '현우'] and df['snap']['dirty'] and df['snap']['saveStatus'] == '임시 저장됨 · TV 미반영'
              and df['dupHidden'] and '삭제했어요' in df['toast'], (df['snap']['teams'], df['chips'], df['toast'], df['snap']['saveStatus']))

        # G) + 팀 추가 → TEAM C 빈 카드
        pd.click('#addTeamBtn')
        pd.wait_for_timeout(200)
        dg = pd.evaluate("""() => { const cards = document.querySelectorAll('.team-card'); const c = cards[2];
            return { snap: window.__DOT_TEAM.snapshot(), emptyText: c && c.querySelector('.tc-empty') ? c.querySelector('.tc-empty').textContent : null,
              summary: document.getElementById('teamSummary').textContent } }""")
        check('+ 팀 추가 → empty TEAM C with "비어 있음 · 여기로 드래그" + summary "3인조 · 5명 · 3팀" + dirty',
              len(dg['snap']['teams']) == 3 and dg['snap']['teams'][2] == [] and dg['emptyText'] == '비어 있음 · 여기로 드래그'
              and dg['summary'] == '3인조 · 5명 · 3팀' and dg['snap']['dirty'], dg)

        # H) TEAM B 멤버를 빈 TEAM C 카드로 드래그 → 이동 (카드/팀 수 유지)
        drag_to_card(pd, pd.locator('.team-card').nth(1).locator('.member').nth(0), pd.locator('.team-card').nth(2).locator('.tc-head'))
        dh = pd.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('drag onto the empty TEAM C card → member moves there (TEAM B loses it, 3 teams kept)',
              dh['teams'] == [['민수', '지연'], ['서연', '현우'], ['태호']] and len(dh['teams']) == 3, dh['teams'])

        # I) + 팀 추가(TEAM D) → 빈 팀 × 로 바로 삭제
        pd.click('#addTeamBtn')
        pd.wait_for_timeout(200)
        di0 = pd.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('+ 팀 추가 again → TEAM D empty card (4 teams)', len(di0['teams']) == 4 and di0['teams'][3] == [], [len(t) for t in di0['teams']])
        cardD = pd.locator('.team-card').nth(3)
        cardD.evaluate("el => el.scrollIntoView({block: 'center'})")
        check('team header × aria-label "TEAM D 삭제"', cardD.locator('.team-del').get_attribute('aria-label') == 'TEAM D 삭제')
        cardD.locator('.team-del').click()
        pd.wait_for_timeout(220)
        di = pd.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent,
            cardCount: document.querySelectorAll('.team-card').length }) """)
        check('empty team × deletes it immediately (4→3 teams, toast "빈 팀을 삭제했어요")',
              len(di['snap']['teams']) == 3 and di['cardCount'] == 3 and di['toast'] == '빈 팀을 삭제했어요', di['toast'])

        # J) 멤버가 있는 팀 × → 안전 거절
        cardA = pd.locator('.team-card').nth(0)
        cardA.evaluate("el => el.scrollIntoView({block: 'center'})")
        cardA.locator('.team-del').click()
        pd.wait_for_timeout(220)
        dj = pd.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent })""")
        check('team × on a team with members is safely refused (kept, toast "멤버를 먼저 옮기거나 ×로 빼 주세요")',
              dj['snap']['teams'] == dh['teams'] and dj['toast'] == '멤버를 먼저 옮기거나 ×로 빼 주세요', dj['toast'])

        # K) 한 팀으로 다 몰기 — 남은 팀 B·C 멤버 3명을 TEAM A 헤더로 → 빈 팀 카드 2장이 그대로 남는다
        for _ in range(2):
            drag_to_card(pd, pd.locator('.team-card').nth(1).locator('.member').nth(0), pd.locator('.team-card').nth(0).locator('.tc-head'))
        drag_to_card(pd, pd.locator('.team-card').nth(2).locator('.member').nth(0), pd.locator('.team-card').nth(0).locator('.tc-head'))
        dk = pd.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), cards: document.querySelectorAll('.team-card').length,
            emptyTexts: [...document.querySelectorAll('.tc-empty')].map(e => e.textContent),
            card5: document.querySelectorAll('.team-card')[0].querySelectorAll('.member').length,
            summary: document.getElementById('teamSummary').textContent }) """)
        check('all members into one team → the 2 emptied team cards stay as "비어 있음 · 여기로 드래그" (no auto-removal, 5 names kept)',
              len(dk['snap']['teams']) == 3 and dk['snap']['teams'][0] == ['민수', '지연', '서연', '현우', '태호']
              and dk['snap']['teams'][1] == [] and dk['snap']['teams'][2] == [] and dk['cards'] == 3
              and dk['emptyTexts'] == ['비어 있음 · 여기로 드래그', '비어 있음 · 여기로 드래그']
              and dk['card5'] == 5 and sorted(dk['snap']['members']) == sorted(['민수', '지연', '태호', '서연', '현우'])
              and dk['summary'] == '3인조 · 5명 · 3팀', (dk['snap']['teams'], dk['summary']))

        # L) TV에 반영 → 빈 팀은 payload 에서 빠지고 멤버가 있는 팀만 저장
        publish(pd)
        pd.wait_for_function("() => window.__DOT_TEAM.snapshot().saveTeams.length === 1", timeout=5000)
        dl = pd.evaluate("""() => ({ savedVisible: !document.getElementById('savedBox').hidden, savedText: document.getElementById('savedBox').textContent,
            sweep: window.__DOT_TEAM.snapshot().dirty, status: window.__DOT_TEAM.snapshot().saveStatus }) """)
        sent_l = srv.saves[-1] if srv.saves else {}
        check('publish to TV excludes empty teams: payload has only the non-empty team (1 team · 5 names), savedBox chip 18:30 (1팀)',
              sent_l.get('teams') == [['민수', '지연', '서연', '현우', '태호']] and len(srv.saves[-1].get('teams')) == 1
              and dl['savedVisible'] and '지금 TV에 표시 중 · 18:30 수업' in dl['savedText'] and '18:30 (1팀)' in dl['savedText'] and not dl['sweep'] and dl['status'] == 'TV 반영됨 ✓',
              (sent_l.get('teams'), dl['savedText'], dl['status']))

        # M) 스크린샷용 상태: 동명이인 2명 + 빈 팀 카드 + + 팀 추가 + 멤버 × / 팀 ×
        settle(pd)
        srv.slots = {}  # 저장된 슬롯·이 기기 초안이 있으면 새로고침 때 복원되므로 깨끗한 상태에서 시작
        pd.evaluate("() => { try { Object.keys(localStorage).filter(k => k.indexOf('dot_team_draft_v1:') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) {} }")
        pd.reload(wait_until='domcontentloaded')
        pd.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pd.wait_for_timeout(300)
        pd.fill('#namesInput', '민수, 지연, 태호, 서연, 민수, 현우, 유진, 도윤')
        pd.click('#addNamesBtn')
        pd.wait_for_timeout(220)
        pd.click('#addTeamBtn')
        pd.wait_for_timeout(220)
        dm = pd.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(),
            chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            memberTexts: [...document.querySelectorAll('.member-name')].map(e => e.textContent),
            memberX: document.querySelectorAll('.member-x').length, teamDel: document.querySelectorAll('.team-del').length,
            emptyTexts: [...document.querySelectorAll('.tc-empty')].map(e => e.textContent),
            addBtn: !document.getElementById('addTeamBtn').hidden, addText: document.getElementById('addTeamBtn').textContent,
            sw: document.documentElement.scrollWidth, iw: window.innerWidth }) """)
        check('screenshot state: 8명(민수 A·민수 B) · 3 teams + empty TEAM D · member × 8 · team × 4 · + 팀 추가 · 390px no overflow',
              dm['chips'] == ['민수 A', '지연', '태호', '서연', '민수 B', '현우', '유진', '도윤']
              and dm['memberTexts'].count('민수 A') == 1 and dm['memberTexts'].count('민수 B') == 1
              and dm['memberX'] == 8 and dm['teamDel'] == 4 and len(dm['snap']['teams']) == 4
              and dm['emptyTexts'] == ['비어 있음 · 여기로 드래그'] and dm['addBtn'] and dm['addText'].strip() == '+ 팀 추가'
              and dm['sw'] <= 390 and dm['iw'] == 390, (dm['chips'], dm['memberX'], dm['teamDel'], dm['emptyTexts']))
        pd.wait_for_timeout(2400)  # 토스트가 사라진 뒤 깔끔하게
        pd.screenshot(path=os.path.join(SHOT_DIR, 'team_dupes_empty_controls_390.png'), full_page=True)
        check('screenshot team_dupes_empty_controls_390.png saved (동명이인 민수 A/민수 B · 멤버 × · 빈 팀 "비어 있음" · + 팀 추가 · 팀 헤더 ×)',
              os.path.isfile(os.path.join(SHOT_DIR, 'team_dupes_empty_controls_390.png')))
        ctxD.close()
        srv.now_ms = None

        # ── 17) 시간대별 슬롯 저장 · 자동 복원 · 초기화(인라인 확인) · 18:30/19:30 전환 (390px / 320px) ──
        srv.slots = {}
        fake_s = kst_epoch_ms(2026, 12, 30, 13, 0)  # 수 2026-12-30 13:00 KST — 18:30 기본 · 저장 슬롯은 아직 열리기 전
        srv.now_ms = fake_s
        ctxS = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1, locale='ko-KR')
        ctxS.add_cookies([{'name': 'dot_coach_session', 'value': COOKIE_COACH, 'url': base}])
        ctxS.add_init_script("(function(){ var real = Date.now; var v = null; try { v = Number(localStorage.getItem('__dot_fake_now')); } catch (e) {} window.__fakeNow = (v && isFinite(v)) ? v : %d; Date.now = function(){ return window.__fakeNow != null ? window.__fakeNow : real(); }; window.__confirmCalled = 0; window.confirm = function(){ window.__confirmCalled = (window.__confirmCalled || 0) + 1; return true; }; })();" % fake_s)
        pageS = ctxS.new_page()
        pageS.on('pageerror', lambda e: errors.append('slots: ' + str(e)))
        pageS.route('**/*', route)
        pageS.goto(base + '/team', wait_until='domcontentloaded')
        pageS.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pageS.wait_for_timeout(350)

        def setS(ms):
            srv.now_ms = ms
            pageS.evaluate("(ms) => { window.__fakeNow = ms; try { localStorage.setItem('__dot_fake_now', String(ms)); } catch (e) {} window.__DOT_TEAM.refreshTimetable(); }", ms)

        def reloadS():
            pageS.evaluate("() => { try { Object.keys(localStorage).filter(k => k.indexOf('dot_team_draft_v1:') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) {} }")
            pageS.reload(wait_until='domcontentloaded')
            pageS.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
            pageS.wait_for_timeout(400)

        def click_slotS(slot):
            pageS.click('#slotChips .slot-chip[data-slot="%s"]' % slot)
            pageS.wait_for_timeout(120)

        s0 = pageS.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('S0: fresh /team at 13:00 Wed → empty editor · default 18:30 · no saved slots · savedBox hidden',
              s0['members'] == [] and s0['classTime'] == '18:30' and s0['slots'] == [] and s0['savedBoxHidden'] is True, s0)
        chip_ranges = pageS.evaluate("""() => [...document.querySelectorAll('#slotChips .slot-chip')].map(b => b.getAttribute('data-slot') + ' ' + b.querySelector('.slot-range').textContent)""")
        check('S0: slot chip sub-labels show end times (10:00 ~10:50 · 18:30 ~19:20 · 19:30 ~20:20 · 20:30 ~21:20)',
              chip_ranges == ['10:00 ~10:50', '18:30 ~19:20', '19:30 ~20:20', '20:30 ~21:20'], chip_ranges)

        # S1) 18:30 TV에 반영 — 동명이인 2명(민수) 포함 6명 (편집 중에는 초안만)
        saves_s_before = len(srv.saves)
        pageS.fill('#namesInput', '민수, 지연, 민수, 태호, 서연, 현우')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        check('S1: editing 18:30 only writes local draft (임시 저장됨 · TV 미반영, no server slot yet)',
              pageS.evaluate("() => window.__DOT_TEAM.snapshot().saveStatusKind") == 'draft' and srv.slots == {},
              (pageS.evaluate("() => window.__DOT_TEAM.snapshot().saveStatus"), list(srv.slots.keys())))
        publish(pageS)
        s1 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), status: document.getElementById('savedStatus').textContent,
            chips: document.getElementById('savedChips').textContent,
            marked: [...document.querySelectorAll('#slotChips .slot-chip.is-saved')].map(b => b.getAttribute('data-slot')),
            badgeHidden: document.querySelector('#slotChips .slot-chip[data-slot="18:30"] .slot-saved').hidden })""")
        slot1830 = srv.slots.get('2026-12-30 18:30') or {}
        check('S1: TV에 반영 18:30 → server slot 2026-12-30 18:30 v1 · teams display labels 민수 A/민수 B · showFrom 18:20 / expiresAt 19:20 KST',
              slot1830.get('version') == 1 and slot1830.get('teamSize') == 3
              and slot1830.get('teams') == [['민수 A', '지연', '민수 B'], ['태호', '서연', '현우']]
              and slot1830.get('showFrom') == '2026-12-30T09:20:00.000Z' and slot1830.get('expiresAt') == '2026-12-30T10:20:00.000Z', slot1830)
        check('S1: savedBox → "지금 TV에 표시 중 · 18:30 수업 · 13:00 업데이트 · 19:20 자동 종료" (v1.11.0 즉시 표시) + chip "18:30 (2팀)" · 18:30 chip gets 저장됨 badge · draft tag TV 반영됨 ✓',
              s1['status'] == '지금 TV에 표시 중 · 18:30 수업 · 13:00 업데이트 · 19:20 자동 종료' and '저장됨:' in s1['chips'] and '18:30 (2팀)' in s1['chips']
              and s1['marked'] == ['18:30'] and s1['badgeHidden'] is False and s1['snap']['saveStatus'] == 'TV 반영됨 ✓', s1)
        check('S1: after TV 반영 dirty false · save status saved', s1['snap']['dirty'] is False and s1['snap']['saveStatusKind'] == 'saved', s1['snap'])

        # S2) 19:30 으로 전환 — 저장된 슬롯 없음 → 깨끗한 빈 화면 → 새로 편성 후 저장 → 두 슬롯 모두 유지
        click_slotS('19:30')
        s2a = pageS.evaluate("() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent })")
        check('S2: click 19:30 (no saved slot) → clean empty editor · classTime 19:30 · 18:30 slot still saved',
              s2a['snap']['members'] == [] and s2a['snap']['teams'] == [] and s2a['snap']['classTime'] == '19:30' and s2a['snap']['dirty'] is False
              and s2a['snap']['slots'] == ['2026-12-30 18:30'] and '19:30' in s2a['toast'], s2a)
        pageS.fill('#namesInput', '민수, 민수, 태호, 서연, 현우, 유진')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        publish(pageS)
        pageS.wait_for_function("() => window.__DOT_TEAM.snapshot().version === 1", timeout=5000)
        s2 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), status: document.getElementById('savedStatus').textContent,
            chips: document.getElementById('savedChips').textContent,
            marked: [...document.querySelectorAll('#slotChips .slot-chip.is-saved')].map(b => b.getAttribute('data-slot')) })""")
        slot1930 = srv.slots.get('2026-12-30 19:30') or {}
        check('S2: TV에 반영 19:30 → both slots kept (18:30 untouched v1 · 19:30 v1) · saved chips "18:30 (2팀) · 19:30 (2팀)" · marks both',
              sorted(srv.slots.keys()) == ['2026-12-30 18:30', '2026-12-30 19:30'] and (srv.slots.get('2026-12-30 18:30') or {}).get('version') == 1
              and slot1930.get('version') == 1 and slot1930.get('teams') == [['민수 A', '민수 B', '태호'], ['서연', '현우', '유진']]
              and '18:30 (2팀)' in s2['chips'] and '19:30 (2팀)' in s2['chips'] and s2['marked'] == ['18:30', '19:30']
              and s2['status'] == '19:30 저장됨 · 20:20까지 TV에 표시돼요 (다음 타임은 만료 후 자동 전환)', (s2, sorted(srv.slots.keys())))

        # S3) 저장됨 칩 18:30 탭 → 그 시간 슬롯 바로 복원 (동명이인 역정규화)
        pageS.click('#savedChips .saved-chip[data-slot="18:30"]')
        pageS.wait_for_timeout(200)
        s3 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            status: document.getElementById('savedStatus').textContent, toast: document.getElementById('toastText').textContent,
            sizeOn: [...document.querySelectorAll('.size-btn.is-on')].map(b => b.getAttribute('data-size')) })""")
        check('S3: tap saved chip 18:30 → restores 18:30 slot (6명 · 민수 A/민수 B · 3인조 2팀) · dirty false · status 18:30 저장됨',
              s3['snap']['members'] == ['민수', '지연', '민수', '태호', '서연', '현우'] and s3['chips'] == ['민수 A', '지연', '민수 B', '태호', '서연', '현우']
              and s3['snap']['teams'] == [['민수', '지연', '민수'], ['태호', '서연', '현우']] and s3['snap']['labels'] == [['민수 A', '지연', '민수 B'], ['태호', '서연', '현우']]
              and s3['snap']['classTime'] == '18:30' and s3['snap']['size'] == 3 and s3['sizeOn'] == ['3']
              and s3['snap']['dirty'] is False and s3['snap']['dirtyHidden'] is True
              and s3['status'] == '지금 TV에 표시 중 · 18:30 수업 · 13:00 업데이트 · 19:20 자동 종료'
              and s3['toast'] == '18:30 수업 · 저장된 팀을 불러왔어요', s3)

        # S4) 복원된 팀에 '민수' 한 명 더 추가 → 민수 C (절대 민수 A A 아님) · 쌍 없는 단일 '현 A' 는 그대로
        pageS.fill('#namesInput', '민수')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(220)
        s4 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            toast: document.getElementById('toastText').textContent })""")
        check('S4: restored 민수 A/B + add 민수 → 민수 C (chips 민수 A · 민수 B · 민수 C, never "민수 A A") · dirty true',
              s4['chips'] == ['민수 A', '지연', '민수 B', '태호', '서연', '현우', '민수 C']
              and '민수 A A' not in s4['chips'] and s4['chips'].count('민수 A') == 1 and s4['chips'].count('민수 B') == 1 and s4['chips'].count('민수 C') == 1
              and s4['snap']['members'].count('민수') == 3 and s4['snap']['dirty'] is True and '동명이인(민수 C)' in s4['toast'], (s4['chips'], s4['toast']))
        rb = pageS.evaluate("() => window.__DOT_TEAM.restoreBaseNames([['현 A', '지민'], ['민수 A', '민수 B', '수연']])")
        rb2 = pageS.evaluate("() => window.__DOT_TEAM.restoreBaseNames([['현 A', '민수 C'], ['민수 A', '민수 C', '수연']])")
        check('S4: restoreBaseNames only reverts consecutive A/B/C pairs (민수 A·B → 민수) · lone "현 A" / lone "민수 C" / non-consecutive A·C stay as-is',
              rb == [['현 A', '지민'], ['민수', '민수', '수연']] and rb2 == [['현 A', '민수 C'], ['민수 A', '민수 C', '수연']], (rb, rb2))

        # S5) dirty 상태에서 다른 수업 시간 클릭 → v1.14.0: 18:30 편집은 이 기기 초안으로 남고(서버 무변경) 19:30 으로 이동 (확인 창 없음)
        click_slotS('19:30')
        pageS.wait_for_function("() => window.__DOT_TEAM.snapshot().classTime === '19:30' && window.__DOT_TEAM.snapshot().members.length === 6", timeout=5000)
        pageS.wait_for_timeout(200)
        sw3 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent,
            confirmGone: !document.getElementById('slotSwitchConfirm'), confirmCalled: window.__confirmCalled }) """)
        slot1830b = srv.slots.get('2026-12-30 18:30') or {}
        check('S5: dirty + click 19:30 → 18:30 edits kept as local draft (server slot unchanged v1 · 6명) then switches to 19:30 slot (6명 · 민수 A/B) · no confirm · no POST',
              slot1830b.get('version') == 1 and sum(len(t) for t in (slot1830b.get('teams') or [])) == 6
              and 'dot_team_draft_v1:2026-12-30:18:30' in sw3['snap']['draftStoredKeys']
              and sw3['snap']['classTime'] == '19:30' and sw3['snap']['members'] == ['민수', '민수', '태호', '서연', '현우', '유진']
              and sw3['snap']['labels'] == [['민수 A', '민수 B', '태호'], ['서연', '현우', '유진']]
              and sw3['snap']['dirty'] is False and sw3['snap']['saveStatus'] == 'TV 반영됨 ✓' and sw3['confirmGone'] and sw3['confirmCalled'] == 0
              and sw3['toast'] == '19:30 수업 · 저장된 팀을 불러왔어요'
              and len([s for s in srv.saves[saves_s_before:] if s.get('classTime') == '18:30']) == 1, (sw3, len(srv.saves) - saves_s_before))
        # S5b) 18:30 으로 돌아오면 그 슬롯의 임시 초안(7명 · 민수 C)이 조용히 복원된다
        click_slotS('18:30')
        pageS.wait_for_timeout(200)
        s5b = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent), toast: document.getElementById('toastText').textContent }) """)
        check('S5b: switching back to 18:30 restores its local draft silently (7명 · 민수 C · 임시 저장됨 · TV 미반영) · server slot still v1 6명',
              s5b['chips'] == ['민수 A', '지연', '민수 B', '태호', '서연', '현우', '민수 C'] and s5b['snap']['dirty'] is True
              and s5b['snap']['saveStatus'] == '임시 저장됨 · TV 미반영' and s5b['snap']['saveStatusKind'] == 'draft'
              and (srv.slots.get('2026-12-30 18:30') or {}).get('version') == 1
              and sum(len(t) for t in ((srv.slots.get('2026-12-30 18:30') or {}).get('teams') or [])) == 6, s5b)
        # 원래 흐름대로 19:30 으로 돌아가 S6 진행
        click_slotS('19:30')
        pageS.wait_for_timeout(150)

        # S6) 초기화 — 저장된 슬롯이 있으면 "19:30 명단과 팀을 비울까요?" [취소] [화면만 비우기] [저장분도 삭제]
        pageS.click('#resetBtn')
        pageS.wait_for_timeout(120)
        r1 = pageS.evaluate("""() => ({ visible: !document.getElementById('resetConfirm').hidden, text: document.getElementById('resetConfirmText').textContent,
            okText: document.getElementById('resetConfirmBtn').textContent, delHidden: document.getElementById('resetDeleteSavedBtn').hidden,
            delText: document.getElementById('resetDeleteSavedBtn').textContent, sub: document.querySelector('#resetConfirm .inline-confirm-sub').textContent })""")
        check('S6: 초기화 click on saved slot → inline confirm "19:30 명단과 팀을 비울까요?" + [취소] [화면만 비우기] [저장분도 삭제] · TV 화면 유지 안내',
              r1['visible'] and r1['text'] == '19:30 명단과 팀을 비울까요?' and r1['okText'] == '화면만 비우기'
              and r1['delHidden'] is False and r1['delText'] == '저장분도 삭제' and r1['sub'] == 'TV에 떠 있는 화면은 그대로예요', r1)
        pageS.click('#resetCancelBtn')
        pageS.wait_for_timeout(100)
        r2 = pageS.evaluate("() => ({ hidden: document.getElementById('resetConfirm').hidden, snap: window.__DOT_TEAM.snapshot() })")
        check('S6: [취소] keeps the 6 names and teams', r2['hidden'] and len(r2['snap']['members']) == 6 and len(r2['snap']['teams']) == 2, r2)
        pageS.click('#resetBtn')
        pageS.wait_for_timeout(100)
        pageS.click('#resetConfirmBtn')  # 화면만 비우기
        pageS.wait_for_timeout(200)
        r3 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent,
            chips: document.getElementById('savedChips').textContent, resetHidden: document.getElementById('resetBtn').hidden,
            ocrStatusHidden: document.getElementById('ocrStatus').hidden, namesErrorHidden: document.getElementById('namesError').hidden })""")
        check('S6: [화면만 비우기] → 0명 · 0팀 · dirty false · draft bar idle/hidden · toast "화면을 비웠어요 (TV 화면은 유지돼요)" · savedBox/saved chips kept (18:30 · 19:30) · server slots untouched',
              r3['snap']['members'] == [] and r3['snap']['teams'] == [] and r3['snap']['dirty'] is False and r3['snap']['saveStatusKind'] == 'idle' and r3['snap']['draftBarHidden'] is True
              and r3['toast'] == '화면을 비웠어요 (TV 화면은 유지돼요)' and '18:30 (2팀)' in r3['chips'] and '19:30 (2팀)' in r3['chips']
              and r3['snap']['savedBoxHidden'] is False and r3['resetHidden'] is True and r3['ocrStatusHidden'] and r3['namesErrorHidden']
              and sorted(srv.slots.keys()) == ['2026-12-30 18:30', '2026-12-30 19:30'], r3)

        # S7) 저장분도 삭제 — 18:30 슬롯만 서버에서 삭제 · 19:30 유지
        pageS.click('#savedChips .saved-chip[data-slot="18:30"]')
        pageS.wait_for_timeout(200)
        pageS.click('#resetBtn')
        pageS.wait_for_timeout(100)
        pageS.click('#resetDeleteSavedBtn')
        pageS.wait_for_timeout(450)
        r4 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent,
            chips: document.getElementById('savedChips').textContent,
            marked: [...document.querySelectorAll('#slotChips .slot-chip.is-saved')].map(b => b.getAttribute('data-slot')),
            savedHidden: document.getElementById('savedBox').hidden })""")
        check('S7: [저장분도 삭제] 18:30 → server slot deleted (only 19:30 remains) · editor empty · toast "18:30 저장분을 삭제했어요" · 18:30 mark gone · savedBox keeps 19:30',
              list(srv.slots.keys()) == ['2026-12-30 19:30'] and r4['snap']['members'] == [] and r4['snap']['teams'] == [] and r4['snap']['dirty'] is False
              and r4['toast'] == '18:30 저장분을 삭제했어요' and '19:30 (2팀)' in r4['chips'] and '18:30' not in r4['chips']
              and r4['marked'] == ['19:30'] and r4['savedHidden'] is False, r4)

        # S8) 저장 안 한 초안 초기화 — "명단과 팀 편성을 모두 비울까요?" [취소] [초기화] (저장분도 삭제 없음)
        pageS.fill('#namesInput', '지민, 수연, 태호')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        pageS.click('#resetBtn')
        pageS.wait_for_timeout(100)
        r5 = pageS.evaluate("""() => ({ visible: !document.getElementById('resetConfirm').hidden, text: document.getElementById('resetConfirmText').textContent,
            okText: document.getElementById('resetConfirmBtn').textContent, delHidden: document.getElementById('resetDeleteSavedBtn').hidden })""")
        check('S8: 초기화 on unsaved draft → "명단과 팀 편성을 모두 비울까요?" [초기화] only (no 저장분도 삭제)',
              r5['visible'] and r5['text'] == '명단과 팀 편성을 모두 비울까요?' and r5['okText'] == '초기화' and r5['delHidden'] is True, r5)
        pageS.click('#resetConfirmBtn')
        pageS.wait_for_timeout(200)
        r6 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent,
            savedStatus: document.getElementById('savedStatus').textContent })""")
        check('S8: [초기화] → 0명 · dirty false · toast · TV saved slot 19:30 still shown in savedBox',
              r6['snap']['members'] == [] and r6['snap']['dirty'] is False and r6['toast'] == '화면을 비웠어요 (TV 화면은 유지돼요)'
              and r6['snap']['savedBoxHidden'] is False and '19:30' in (srv.slots.keys().__iter__().__next__()), r6)

        # S9) 18:30 다시 반영(민수 2명 — TV에 반영) → 13:00 새로고침: 다가오는 18:30 슬롯 자동 복원 · dirty 없음
        pageS.fill('#namesInput', '민수, 지연, 민수, 태호, 서연, 현우')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        publish(pageS)
        pageS.wait_for_function("() => window.__DOT_TEAM.snapshot().version === 1", timeout=5000)
        check('S9: re-publish 18:30 (TV에 반영) → slots 18:30 v1 + 19:30 v1 both stored', sorted(srv.slots.keys()) == ['2026-12-30 18:30', '2026-12-30 19:30']
              and (srv.slots.get('2026-12-30 18:30') or {}).get('version') == 1, sorted(srv.slots.keys()))
        reloadS()
        s9 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            status: document.getElementById('savedStatus').textContent, tag: document.getElementById('draftTag').textContent,
            saveBtn: document.getElementById('saveBtn').textContent, hint: document.getElementById('saveHint').textContent })""")
        check('S9: reload at 13:00 → upcoming 18:30 slot auto-restored (6명 · 민수 A/B · 2팀 · 3인조) · classTime 18:30 · dirty false (only classTime kept) · draft tag TV 반영됨 ✓',
              s9['chips'] == ['민수 A', '지연', '민수 B', '태호', '서연', '현우'] and s9['snap']['teams'] == [['민수', '지연', '민수'], ['태호', '서연', '현우']]
              and s9['snap']['classTime'] == '18:30' and s9['snap']['dirty'] is False
              and s9['status'] == '지금 TV에 표시 중 · 18:30 수업 · 13:00 업데이트 · 19:20 자동 종료'
              and s9['saveBtn'] == 'TV에 반영' and s9['tag'] == 'TV 반영됨 ✓' and s9['hint'] == '19:20까지 TV에 표시돼요 (다음 타임은 만료 후 자동 전환)', s9)

        # S10) 18:30 정각(활성 구간) 새로고침 → 활성 슬롯 자동 복원 + '지금 TV에 표시 중' + 스크린샷 team_slots_390.png
        setS(kst_epoch_ms(2026, 12, 30, 18, 30))
        reloadS()
        s10 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            status: document.getElementById('savedStatus').textContent, chipsText: document.getElementById('savedChips').textContent,
            saveBtn: document.getElementById('saveBtn').textContent,
            hint: document.getElementById('saveHint').textContent,
            marked: [...document.querySelectorAll('#slotChips .slot-chip.is-saved')].map(b => b.getAttribute('data-slot')),
            activeChip: [...document.querySelectorAll('#savedChips .saved-chip.is-current')].map(b => b.getAttribute('data-slot')),
            resetVisible: !document.getElementById('resetBtn').hidden, resetText: document.getElementById('resetBtn').textContent,
            confirmHidden: document.getElementById('resetConfirm').hidden, sw: document.documentElement.scrollWidth, iw: window.innerWidth })""")
        check('S10: reload at 18:30 → active 18:30 slot restored (6명 · 민수 A/B) · status "지금 TV에 표시 중 · 18:30 수업 · 13:00 업데이트 · 19:20 자동 종료" · dirty false',
              s10['chips'] == ['민수 A', '지연', '민수 B', '태호', '서연', '현우'] and s10['snap']['classTime'] == '18:30'
              and s10['snap']['dirty'] is False and s10['snap']['saveStatus'] == 'TV 반영됨 ✓'
              and s10['status'] == '지금 TV에 표시 중 · 18:30 수업 · 13:00 업데이트 · 19:20 자동 종료'
              and s10['saveBtn'] == 'TV에 반영' and s10['hint'] == '19:20까지 TV에 표시돼요 (다음 타임은 만료 후 자동 전환)'
              and s10['marked'] == ['18:30', '19:30'] and '18:30 (2팀)' in s10['chipsText'] and '19:30 (2팀)' in s10['chipsText']
              and s10['activeChip'] == ['18:30'], s10)
        check('S10: 초기화 button visible in 1. 명단 header (text 초기화, confirm hidden) · 390px no overflow · no window.confirm used',
              s10['resetVisible'] and s10['resetText'] == '초기화' and s10['confirmHidden'] and s10['sw'] <= 390 and s10['iw'] == 390
              and pageS.evaluate("() => window.__confirmCalled") == 0, s10)
        pageS.wait_for_timeout(600)
        pageS.screenshot(path=os.path.join(SHOT_DIR, 'team_slots_390.png'), full_page=True)
        check('screenshot team_slots_390.png saved (390px: 18:30·19:30 저장됨 표시 · 복원된 팀 · 초기화 버튼 · ~19:20 안내)',
              os.path.isfile(os.path.join(SHOT_DIR, 'team_slots_390.png')))

        # S11) 320px — 저장 칩 · 초기화 인라인 확인 바 무넘침
        pageS.set_viewport_size({'width': 320, 'height': 568})
        pageS.wait_for_timeout(150)
        o320a = pageS.evaluate("""() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth,
            savedRight: document.getElementById('savedBox').getBoundingClientRect().right })""")
        pageS.click('#resetBtn')
        pageS.wait_for_timeout(150)
        o320b = pageS.evaluate("""() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth,
            barRight: document.getElementById('resetConfirm').getBoundingClientRect().right,
            btns: [...document.querySelectorAll('#resetConfirm button')].filter(b => !b.hidden).map(b => ({ t: b.textContent, r: b.getBoundingClientRect().right, h: b.getBoundingClientRect().height })) })""")
        check('S11: 320px — saved chips and reset inline confirm ([취소][화면만 비우기][저장분도 삭제]) fit inside viewport (no overflow, buttons ≥ 40px)',
              o320a['sw'] <= 320 and o320a['iw'] == 320 and o320a['savedRight'] <= 320
              and o320b['sw'] <= 320 and o320b['barRight'] <= 320 and len(o320b['btns']) == 3
              and all(b['r'] <= 320 and b['h'] >= 40 for b in o320b['btns']), (o320a, o320b))
        pageS.click('#resetCancelBtn')
        pageS.set_viewport_size({'width': 390, 'height': 844})
        pageS.wait_for_timeout(150)

        # S12) 19:25 — 18:30 만료 · 19:30 활성 → 새로고침: 19:30 이 복원되고 만료된 18:30 은 돌아오지 않는다
        setS(kst_epoch_ms(2026, 12, 30, 19, 25))
        reloadS()
        s12 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            status: document.getElementById('savedStatus').textContent, chipsText: document.getElementById('savedChips').textContent,
            marked: [...document.querySelectorAll('#slotChips .slot-chip.is-saved')].map(b => b.getAttribute('data-slot')) })""")
        check('S12: reload at 19:25 → expired 18:30 dropped, active 19:30 auto-restored (6명 · 민수 A/B) · status "지금 TV에 표시 중 · 19:30 수업 · 13:00 업데이트 · 20:20 자동 종료" · saved chip only 19:30',
              s12['chips'] == ['민수 A', '민수 B', '태호', '서연', '현우', '유진'] and s12['snap']['classTime'] == '19:30'
              and s12['snap']['saveStatus'] == 'TV 반영됨 ✓'
              and s12['status'] == '지금 TV에 표시 중 · 19:30 수업 · 13:00 업데이트 · 20:20 자동 종료'
              and '19:30 (2팀)' in s12['chipsText'] and '18:30' not in s12['chipsText'] and s12['marked'] == ['19:30']
              and s12['snap']['dirty'] is False, s12)

        # S13) 저장된 슬롯에 단일 "현 A" + 민수 A/B 가 있으면 — 쌍 없는 "현 A" 는 원문 유지, 민수 A/B 만 역정규화
        setS(kst_epoch_ms(2026, 12, 30, 18, 30))
        settle(pageS)
        srv.slots = {}
        sf, ef, _st = slot_window('2026-12-30', '18:30')
        srv.slots['2026-12-30 18:30'] = {
            'classDate': '2026-12-30', 'classTime': '18:30', 'date': '2026-12-30', 'teamSize': 3,
            'teams': [['현 A', '민수 A', '민수 B'], ['수연', '지민', '태호']], 'roster': ['현 A', '민수 A', '민수 B', '수연', '지민', '태호'],
            'updatedAt': '2026-12-30T09:00:00.000Z', 'updatedBy': 'coach', 'showFrom': sf, 'expiresAt': ef, 'version': 3,
        }
        reloadS()
        s13 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), chips: [...document.querySelectorAll('#nameChips .chip-name')].map(e => e.textContent),
            memberTexts: [...document.querySelectorAll('.member-name')].map(e => e.textContent) })""")
        check('S13: lone "현 A" stays "현 A" · 민수 A/B pair reverts to 민수 → labels 현 A · 민수 A · 민수 B',
              s13['snap']['members'] == ['현 A', '민수', '민수', '수연', '지민', '태호']
              and s13['chips'] == ['현 A', '민수 A', '민수 B', '수연', '지민', '태호']
              and s13['memberTexts'] == ['현 A', '민수 A', '민수 B', '수연', '지민', '태호']
              and s13['snap']['version'] == 3, s13)

        # ── 18) 단짝 우선 버튼(v1.11.0): pairs 로 묶기 · 부족 시 일반 랜덤 폴백 · 320/390 무넘침 ──
        setS(kst_epoch_ms(2026, 12, 30, 13, 0))
        settle(pageS)
        srv.slots = {}
        srv.pairs = [
            {'a': '가온', 'b': '나래', 'count': 5},
            {'a': '가온', 'b': '다온', 'count': 3},
            {'a': '라온', 'b': '마루', 'count': 2},
            {'a': '민수 A', 'b': '지연', 'count': 9},
        ]
        reloadS()
        pr0 = pageS.evaluate("""() => ({ btn: document.getElementById('priorityBtn').textContent, hidden: document.getElementById('priorityBtn').hidden,
            row: [...document.querySelectorAll('.action-row button')].map(b => b.textContent),
            snap: window.__DOT_TEAM.snapshot() })""")
        check('T0: 단짝 우선 button beside 랜덤 섞기 in 2. 팀 크기 action row (v1.14.0: status is the draft bar below) · pairs loaded (dupe suffix dropped → 3)',
              pr0['btn'] == '단짝 우선' and pr0['hidden'] is False and pr0['row'] == ['랜덤 섞기', '단짝 우선']
              and len(pr0['snap']['pairs']) == 3, pr0)
        pageS.fill('#namesInput', '가온, 나래, 다온, 라온, 마루, 서연, 현우, 지민, 수빈')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        pageS.click('#priorityBtn')
        pageS.wait_for_timeout(200)
        t1 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent })""")
        teams1 = t1['snap']['teams']
        def same_team(a, b):
            return any(a in tm and b in tm for tm in teams1)
        flat1 = [n for tm in teams1 for n in tm]
        check('T1: 단짝 우선 → 가온·나래·다온 clustered (chained pairs) · 라온·마루 together · all 9 kept · teams ≤ 3 · toast 3쌍 · dirty',
              same_team('가온', '나래') and same_team('가온', '다온') and same_team('라온', '마루')
              and sorted(flat1) == sorted(['가온', '나래', '다온', '라온', '마루', '서연', '현우', '지민', '수빈'])
              and all(len(tm) <= 3 for tm in teams1) and len(teams1) == 3
              and t1['toast'] == '최근 기록으로 3쌍을 같이 묶었어요' and t1['snap']['dirty'] is True and t1['snap']['saveStatus'] == '임시 저장됨 · TV 미반영', t1)
        # 320px — 3버튼 한 줄 무넘침 · 글자 잘림 없음
        pageS.set_viewport_size({'width': 320, 'height': 568})
        pageS.wait_for_timeout(150)
        o320 = pageS.evaluate("""() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth,
            btns: [...document.querySelectorAll('.action-row button')].map(b => ({ t: b.textContent, r: b.getBoundingClientRect().right, h: b.getBoundingClientRect().height, clip: b.scrollWidth > b.clientWidth + 1 })) })""")
        check('T2: 320px — 랜덤 섞기·단짝 우선 2버튼 + 초안 바(full width) 한 줄 안에 들어옮 (no overflow · no clip · ≥ 40px)',
              o320['sw'] <= 320 and o320['iw'] == 320 and len(o320['btns']) == 2
              and all(b['r'] <= 320 and b['h'] >= 40 and not b['clip'] for b in o320['btns']), o320)
        pageS.set_viewport_size({'width': 390, 'height': 844})
        pageS.wait_for_timeout(120)

        # T3) pairs 0/매칭 0 → 일반 랜덤 폴백 토스트
        srv.pairs = []
        settle(pageS)
        srv.slots = {}
        reloadS()
        pageS.fill('#namesInput', '가온, 나래, 다온, 라온, 마루, 서연')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        pageS.click('#priorityBtn')
        pageS.wait_for_timeout(200)
        t3 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent })""")
        check('T3: no pairs → fallback random shuffle + exact toast "아직 기록이 적어 일반 랜덤으로 섞었어요 (쌓일수록 반영돼요)" + dirty',
              t3['toast'] == '아직 기록이 적어 일반 랜덤으로 섞었어요 (쌓일수록 반영돼요)'
              and sorted(t3['snap']['members']) == sorted(['가온', '나래', '다온', '라온', '마루', '서연'])
              and [len(tm) for tm in t3['snap']['teams']] == [3, 3] and t3['snap']['dirty'] is True, t3)
        # T4) 동명이인은 pairs 대상에서 제외 (arrangeWithPairs 단위)
        dup = pageS.evaluate("""() => window.__DOT_TEAM.arrangeWithPairs(['민수', '지연', '민수', '태호', '서연', '현우'], 3, [{ a: '민수', b: '지연', count: 5 }])""")
        check('T4: duplicate name (민수 ×2) is excluded from pair matching → satisfied 0 (falls back to random)', dup['satisfied'] == 0, dup)

        # ── 19) 이름 탭(선택) → 팀 카드 헤더/빈 팀 탭 = 그 팀으로 바로 이동 (#37494) ──
        srv.pairs = []
        settle(pageS)
        srv.slots = {}
        reloadS()
        pageS.fill('#namesInput', '가, 나, 다, 라, 마, 바')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        pageS.click('.team-card[data-team-index="0"] .member[data-member="0"]')
        pageS.wait_for_timeout(120)
        sel1 = pageS.evaluate("() => window.__DOT_TEAM.snapshot()['swap']")
        pageS.click('.team-card[data-team-index="1"] .tc-head .tc-name')
        pageS.wait_for_timeout(150)
        mv1 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent,
            empty: document.querySelectorAll('.team-card').length })""")
        check('M1: 이름 탭(가) → 다른 팀 카드 헤더 탭 → 가 moves to TEAM B · selection cleared · dirty · sizes [2,4]',
              sel1 == {'t': 0, 'm': 0} and mv1['snap']['swap'] is None and mv1['snap']['dirty'] is True
              and mv1['snap']['teams'] == [['나', '다'], ['라', '마', '바', '가']] and mv1['toast'] == 'TEAM B로 옮겼어요', mv1)
        pageS.click('#addTeamBtn')
        pageS.wait_for_timeout(120)
        pageS.click('.team-card[data-team-index="0"] .member[data-member="0"]')
        pageS.wait_for_timeout(120)
        pageS.click('.team-card[data-team-index="2"] .tc-empty')
        pageS.wait_for_timeout(150)
        mv2 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent,
            cards: document.querySelectorAll('.team-card').length })""")
        check('M2: 이름 탭(나) → 빈 팀 "비어 있음" 영역 탭 → 나 moves into empty TEAM C card (card kept · no dupes lost)',
              mv2['snap']['teams'] == [['다'], ['라', '마', '바', '가'], ['나']] and mv2['cards'] == 3
              and mv2['toast'] == 'TEAM C로 옮겼어요' and mv2['snap']['swap'] is None, mv2)

        # ── 20) #38012 인원 추가 시 기존 팀 유지 · 동명이인 접미사 · 8명 초과 시 새 팀 ──
        srv.pairs = []
        settle(pageS)
        srv.slots = {}
        setS(kst_epoch_ms(2026, 12, 29, 17, 0))
        reloadS()
        pageS.fill('#namesInput', '가, 나, 다, 라, 마, 바')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        k0 = pageS.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('K0: 6 names in 3인조 → teams [3,3] before adding', k0['teams'] == [['가', '나', '다'], ['라', '마', '바']], k0['teams'])
        # 동명이인 1명 추가 → 기존 팀 유지, 같은 이름 뒤쪽의 가장 작은 팀(TEAM B)에만 이어 넣고 표시 이름은 '가 B'
        pageS.fill('#namesInput', '가')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        k1 = pageS.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toast: document.getElementById('toastText').textContent })""")
        check('#38012: adding a duplicate name keeps existing teams intact and appends only the new member (homonym suffix 가 B clean)',
              k1['snap']['teams'] == [['가', '나', '다'], ['라', '마', '바', '가']]
              and k1['snap']['labels'] == [['가 A', '나', '다'], ['라', '마', '바', '가 B']]
              and k1['toast'] == '동명이인(가 B)으로 추가했어요'
              and k1['snap']['dirty'] is True, k1)
        # 새 이름 1명 → 가장 작은 팀(TEAM A 3명 < TEAM B 4명)에 이어 넣기 · 다른 팀은 그대로
        pageS.fill('#namesInput', '사')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        k2 = pageS.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('#38012: a brand-new name joins the smallest existing team (TEAM A) without reshuffling others',
              k2['teams'] == [['가', '나', '다', '사'], ['라', '마', '바', '가']] and k2['dirty'] is True, k2['teams'])
        # 여러 명 한꺼번에 — 한 명씩 가장 작은 팀에 채운다 (기존 멤버 순서 불변)
        pageS.fill('#namesInput', '아 자 차 카 타 파 하')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        k3 = pageS.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('#38012: bulk add fills the smallest team first — existing members never move (sizes 8·7 with 15 names)',
              k3['teams'][0][:4] == ['가', '나', '다', '사'] and k3['teams'][1][:4] == ['라', '마', '바', '가']
              and [len(t) for t in k3['teams']] == [8, 7] and len(k3['members']) == 15, k3['teams'])
        # 모든 팀이 8명으로 차면 맨 뒤에 새 팀을 만든다
        pageS.fill('#namesInput', '가나다')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        k4 = pageS.evaluate("() => window.__DOT_TEAM.snapshot()")
        pageS.fill('#namesInput', '라마바 사아자')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        k5 = pageS.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('#38012: a name fills the last open slot (8·8); once every team is at 8 a NEW team is created at the end',
              [len(t) for t in k4['teams']] == [8, 8] and k5['teams'][:2] == k4['teams']
              and [len(t) for t in k5['teams']] == [8, 8, 2] and k5['teams'][2] == ['라마바', '사아자'], [k4['teams'] and [len(t) for t in k4['teams']], k5['teams']])

        # ── 20-b) M4: 팀기록 시트 저장 실패 warnings 를 코치에게 보이는 비차단 경고로 (TV에 반영) ──
        srv.save_warnings = ['팀기록 저장 실패: sheet busy']
        pageS.fill('#namesInput', '경고테스트')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        publish(pageS)
        pageS.wait_for_function("() => !document.getElementById('saveWarn').hidden", timeout=5000)
        w1 = pageS.evaluate("""() => ({ warnHidden: document.getElementById('saveWarn').hidden, warn: document.getElementById('saveWarn').textContent,
            toast: document.getElementById('toastText').textContent, savedHidden: document.getElementById('savedBox').hidden,
            snap: window.__DOT_TEAM.snapshot() }) """)
        check('M4: publish warnings from Code.gs reach the coach UI as a visible non-blocking banner + toast (팀은 저장됐지만 팀기록 시트 저장에 실패했어요)',
              w1['warnHidden'] is False and w1['warn'] == '팀은 저장됐지만 팀기록 시트 저장에 실패했어요'
              and w1['toast'] == '팀은 저장됐지만 팀기록 시트 저장에 실패했어요' and w1['savedHidden'] is False
              and w1['snap']['saveWarn'] == '팀은 저장됐지만 팀기록 시트 저장에 실패했어요' and w1['snap']['saveWarnHidden'] is False
              and w1['snap']['saveStatus'] == 'TV 반영됨 ✓', w1)
        srv.save_warnings = []
        pageS.fill('#namesInput', '경고후')
        pageS.click('#addNamesBtn')
        pageS.wait_for_timeout(200)
        publish(pageS)
        pageS.wait_for_function("() => document.getElementById('saveWarn').hidden", timeout=5000)
        w2 = pageS.evaluate("""() => ({ warnHidden: document.getElementById('saveWarn').hidden, status: document.getElementById('draftTag').textContent }) """)
        check('M4: a later publish without warnings hides the warning banner and keeps status TV 반영됨 ✓',
              w2['warnHidden'] is True and w2['status'] == 'TV 반영됨 ✓', w2)
        settle(pageS)
        ctxS.close()
        srv.now_ms = None
        srv.pairs = []
        srv.save_warnings = []
        srv.slots = {}

        # ── 21) v1.13.0 팀별 시작 구역(zones) + 자동 저장 심화(디바운스·직렬 큐·pagehide keepalive·실패 재시도·413) ──
        znow = kst_epoch_ms(2026, 12, 30, 13, 0)
        srv.now_ms = znow
        ctxZ = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1, locale='ko-KR')
        ctxZ.add_cookies([{'name': 'dot_coach_session', 'value': COOKIE_COACH, 'url': base}])
        ctxZ.add_init_script("(function(){ var real = Date.now; window.__fakeNow = %d; Date.now = function(){ return window.__fakeNow != null ? window.__fakeNow : real(); }; })();" % znow)
        pz = ctxZ.new_page()
        pz.on('pageerror', lambda e: errors.append('zones: ' + str(e)))
        pz.route('**/*', route)
        pz.goto(base + '/team', wait_until='domcontentloaded')
        pz.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pz.wait_for_timeout(350)

        def z_snap():
            return pz.evaluate("() => window.__DOT_TEAM.snapshot()")

        def z_slot():
            return srv.slots.get('2026-12-30 18:30') or {}

        def wait_saved(pg=None):
            """v1.14.0 — 편집은 초안뿐이므로 'TV에 반영'을 눌러 서버 저장을 일으키고 saved 가 될 때까지 기다린다. 이미 saved 면 그대로 둔다."""
            p = pg or pz
            settle(p)
            if p.evaluate("() => window.__DOT_TEAM.snapshot().saveStatusKind") == 'saved':
                return
            p.click('#saveBtn')
            p.wait_for_function("() => window.__DOT_TEAM.snapshot().saveStatusKind === 'saved'", timeout=5000)
            p.wait_for_timeout(80)

        pz.fill('#namesInput', '가, 나, 다, 라, 마, 바, 사, 아, 자, 차, 카, 타')
        pz.click('#addNamesBtn')
        wait_saved()
        z0 = z_snap()
        check('Z0: 12명 3인조 → 4 teams · zones off by default (toggle 끔 · zoneLabels hidden · no .zone-badge)',
              len(z0['teams']) == 4 and z0['zones']['enabled'] is False and z0['zones']['count'] == 0
              and pz.inner_text('#zonesToggle') == '끔' and pz.is_hidden('#zoneLabels') and pz.locator('.zone-badge').count() == 0, z0['zones'])

        pz.click('#zonesToggle')
        pz.wait_for_timeout(150)
        z1 = pz.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), toggle: document.getElementById('zonesToggle').textContent, pressed: document.getElementById('zonesToggle').getAttribute('aria-pressed'),
            countLabel: document.getElementById('zonesCountLabel').textContent, inputs: [...document.querySelectorAll('.zone-input')].map(i => ({ z: i.getAttribute('data-zone'), ph: i.placeholder, v: i.value, max: i.maxLength })),
            badges: [...document.querySelectorAll('.zone-badge')].map(b => b.querySelector('.zone-v').textContent), hintHidden: document.getElementById('zonesHint').hidden }) """)
        check('Z1: turning 시작 구역 ON defaults to current team count (4구역) · 4 label inputs (placeholder 1..4 · maxlength 12) · 4 badges 1,2,3,4 in team order · hint visible',
              z1['toggle'] == '켬' and z1['pressed'] == 'true' and z1['countLabel'] == '4구역' and len(z1['inputs']) == 4
              and [i['ph'] for i in z1['inputs']] == ['1', '2', '3', '4'] and [i['v'] for i in z1['inputs']] == ['', '', '', '']
              and all(i['max'] == 12 for i in z1['inputs']) and z1['badges'] == ['1', '2', '3', '4'] and not z1['hintHidden']
              and z1['snap']['zones'] == {'enabled': True, 'count': 4, 'labels': {}, 'assign': ['1', '2', '3', '4']}, z1)
        wait_saved()
        check('Z2: TV에 반영 stores compact zones in the slot JSON (enabled · count · labels {} · assign matching teams)',
              z_slot().get('zones') == {'enabled': True, 'count': 4, 'labels': {}, 'assign': ['1', '2', '3', '4']}
              and (srv.saves[-1].get('zones') or {}).get('count') == 4
              and len(json.dumps(srv.saves[-1], ensure_ascii=False).encode('utf-8')) < 4000, z_slot().get('zones'))

        pz.fill('.zone-input[data-zone="1"]', '로잉')
        pz.wait_for_timeout(120)
        zl = pz.evaluate("""() => ({ badges: [...document.querySelectorAll('.zone-badge .zone-v')].map(b => b.textContent), snap: window.__DOT_TEAM.snapshot() }) """)
        check('Z3: custom zone label 로잉 updates TEAM A badge instantly + state label', zl['badges'][0] == '로잉' and zl['snap']['zones']['labels'] == {'1': '로잉'}, zl)
        pz.evaluate("""() => { const i = document.querySelector('.zone-input[data-zone="2"]'); i.value = '<b>바벨</b>'; i.dispatchEvent(new Event('input', {bubbles: true})); }""")
        pz.wait_for_timeout(120)
        zsan = pz.evaluate("""() => ({ v: document.querySelector('.zone-input[data-zone="2"]').value, badge: [...document.querySelectorAll('.zone-badge .zone-v')][1].textContent, label: window.__DOT_TEAM.snapshot().zones.labels['2'] }) """)
        check('Z4: label sanitization strips HTML special chars (<b>바벨</b> → b바벨/b) in input · badge · state (no HTML injection)',
              zsan['v'] == 'b바벨/b' and zsan['badge'] == 'b바벨/b' and zsan['label'] == 'b바벨/b', zsan)
        pz.evaluate("""() => { const i = document.querySelector('.zone-input[data-zone="3"]'); i.value = '010-1234-5678'; i.dispatchEvent(new Event('input', {bubbles: true})); }""")
        pz.wait_for_timeout(150)
        zph = pz.evaluate("""() => ({ v: document.querySelector('.zone-input[data-zone="3"]').value, badge: [...document.querySelectorAll('.zone-badge .zone-v')][2].textContent, label: window.__DOT_TEAM.snapshot().zones.labels['3'], toast: document.getElementById('toastText').textContent }) """)
        check('Z5: phone-like zone label rejected → input cleared, label dropped to default number (3), toast explains',
              zph['v'] == '' and zph['badge'] == '3' and zph['label'] is None and '전화번호' in zph['toast'], zph)
        pz.fill('.zone-input[data-zone="3"]', '박스')
        pz.wait_for_timeout(120)
        pz.evaluate("""() => { const i = document.querySelector('.zone-input[data-zone="4"]'); i.value = '가나다라마바사아자차카타파하'; i.dispatchEvent(new Event('input', {bubbles: true})); }""")
        pz.wait_for_timeout(120)
        zlen = pz.evaluate("""() => ({ v: document.querySelector('.zone-input[data-zone="4"]').value, n: Array.from(document.querySelector('.zone-input[data-zone="4"]').value).length }) """)
        check('Z6: zone label limited to 12 chars (13 chars truncated)', zlen['n'] == 12 and zlen['v'] == '가나다라마바사아자차카타', zlen)
        wait_saved()
        check('Z7: saved slot zones.labels = {1: 로잉, 2: b바벨/b, 3: 박스, 4: 가나다…12자} · assign unchanged',
              z_slot().get('zones', {}).get('labels') == {'1': '로잉', '2': 'b바벨/b', '3': '박스', '4': '가나다라마바사아자차카타'}, z_slot().get('zones'))

        pz.click('#zonesPlus')
        pz.wait_for_timeout(150)
        zc5 = pz.evaluate("""() => ({ n: document.getElementById('zonesCountLabel').textContent, inputs: document.querySelectorAll('.zone-input').length, badges: [...document.querySelectorAll('.zone-badge .zone-v')].map(b => b.textContent), assign: window.__DOT_TEAM.snapshot().zones.assign }) """)
        check('Z8: zones count + → 5구역 · 5 inputs · still 4 team badges (assign unchanged)', zc5['n'] == '5구역' and zc5['inputs'] == 5 and len(zc5['badges']) == 4 and zc5['assign'] == ['1', '2', '3', '4'], zc5)
        pz.click('#zonesMinus'); pz.click('#zonesMinus')
        pz.wait_for_timeout(150)
        zc3 = pz.evaluate("""() => ({ n: document.getElementById('zonesCountLabel').textContent, badgeCount: document.querySelectorAll('.zone-badge').length, badges: [...document.querySelectorAll('.zone-badge .zone-v')].map(b => b.textContent), assign: window.__DOT_TEAM.snapshot().zones.assign, label4: window.__DOT_TEAM.snapshot().zones.labels['4'] }) """)
        check('Z9: zones count − − → 3구역 · zone 4 assignment cleared (TEAM D badge gone · assign ["1","2","3",""]) · zone 4 label dropped',
              zc3['n'] == '3구역' and zc3['badgeCount'] == 3 and zc3['assign'] == ['1', '2', '3', ''] and zc3['label4'] is None, zc3)
        pz.click('#zonesPlus')
        pz.wait_for_timeout(150)
        zc4 = pz.evaluate("""() => ({ badges: [...document.querySelectorAll('.zone-badge .zone-v')].map(b => b.textContent), assign: window.__DOT_TEAM.snapshot().zones.assign, input4: document.querySelector('.zone-input[data-zone="4"]').value }) """)
        check('Z10: zones count + → 4구역 · free zone 4 auto-assigned to TEAM D (default label 4 restored)',
              zc4['assign'] == ['1', '2', '3', '4'] and zc4['badges'] == ['로잉', 'b바벨/b', '박스', '4'] and zc4['input4'] == '', zc4)
        for _ in range(4):
            pz.click('#zonesPlus')
        pz.wait_for_timeout(150)
        zcap = pz.evaluate("""() => ({ n: document.getElementById('zonesCountLabel').textContent, plusDisabled: document.getElementById('zonesPlus').disabled, inputs: document.querySelectorAll('.zone-input').length }) """)
        check('Z11: zones max 8 — plus disabled at 8구역 (8 label inputs)', zcap['n'] == '8구역' and zcap['plusDisabled'] is True and zcap['inputs'] == 8, zcap)
        for _ in range(4):
            pz.click('#zonesMinus')
        pz.wait_for_timeout(150)
        wait_saved()

        # 탭-탭 바꾸기
        pz.locator('.zone-badge').nth(0).click()
        pz.wait_for_timeout(120)
        zt1 = pz.evaluate("""() => ({ sel: document.querySelectorAll('.zone-badge.is-sel').length, pressed: document.querySelectorAll('.zone-badge')[0].getAttribute('aria-pressed'), swap: window.__DOT_TEAM.snapshot().zoneSwap }) """)
        check('Z12: tap TEAM A zone badge → highlighted (is-sel · aria-pressed true) · zoneSwap 0', zt1['sel'] == 1 and zt1['pressed'] == 'true' and zt1['swap'] == 0, zt1)
        pz.locator('.zone-badge').nth(1).click()
        pz.wait_for_timeout(150)
        zt2 = pz.evaluate("""() => ({ badges: [...document.querySelectorAll('.zone-badge .zone-v')].map(b => b.textContent), assign: window.__DOT_TEAM.snapshot().zones.assign, swap: window.__DOT_TEAM.snapshot().zoneSwap, toast: document.getElementById('toastText').textContent }) """)
        check('Z13: tap TEAM B badge → swaps zones (no duplicates: assign ["2","1","3","4"] · badges b바벨/b ↔ 로잉) · selection cleared · toast',
              zt2['assign'] == ['2', '1', '3', '4'] and zt2['badges'] == ['b바벨/b', '로잉', '박스', '4'] and zt2['swap'] is None and zt2['toast'] == '시작 구역을 바꿨어요', zt2)
        wait_saved()
        check('Z14: tap-swap published to server (slot zones.assign ["2","1","3","4"])', z_slot().get('zones', {}).get('assign') == ['2', '1', '3', '4'], z_slot().get('zones'))

        # 드래그 앤 드롭 바꾸기 (마우스 Pointer Events)
        b0 = pz.locator('.zone-badge').nth(0)
        b2 = pz.locator('.zone-badge').nth(2)
        b2.scroll_into_view_if_needed()
        pz.wait_for_timeout(150)
        bb0 = b0.bounding_box(); bb2 = b2.bounding_box()
        pz.mouse.move(bb0['x'] + bb0['width'] / 2, bb0['y'] + bb0['height'] / 2)
        pz.mouse.down()
        pz.mouse.move(bb0['x'] + bb0['width'] / 2 + 14, bb0['y'] + bb0['height'] / 2, steps=3)
        pz.mouse.move(bb2['x'] + bb2['width'] / 2, bb2['y'] + bb2['height'] / 2, steps=8)
        pz.wait_for_timeout(120)
        zd1 = pz.evaluate("""() => ({ ghost: !!document.getElementById('zoneDragGhost'), ghostText: (document.getElementById('zoneDragGhost') || {}).textContent || '', drop: document.querySelectorAll('.zone-badge.is-drop').length, srcDim: document.querySelectorAll('.zone-badge.is-dragging-src').length, dragging: window.__DOT_TEAM.snapshot().zoneDragging }) """)
        check('Z15: zone drag — floating zone ghost + target badge ivory outline + source dimmed + zoneDragging',
              zd1['ghost'] and 'b바벨/b' in zd1['ghostText'] and zd1['drop'] == 1 and zd1['srcDim'] == 1 and zd1['dragging'], zd1)
        pz.mouse.up()
        pz.wait_for_timeout(200)
        zd2 = pz.evaluate("""() => ({ badges: [...document.querySelectorAll('.zone-badge .zone-v')].map(b => b.textContent), assign: window.__DOT_TEAM.snapshot().zones.assign, toast: document.getElementById('toastText').textContent, ghost: !!document.getElementById('zoneDragGhost') }) """)
        check('Z16: drop on TEAM C badge → swaps A↔C zones (assign ["3","1","2","4"]) · no duplicates · ghost removed',
              zd2['assign'] == ['3', '1', '2', '4'] and zd2['badges'] == ['박스', '로잉', 'b바벨/b', '4'] and zd2['toast'] == '시작 구역을 바꿨어요' and zd2['ghost'] is False, zd2)
        wait_saved()
        check('Z17: drag-swap published (slot assign ["3","1","2","4"])', z_slot().get('zones', {}).get('assign') == ['3', '1', '2', '4'], z_slot().get('zones'))

        # 구역 켜진 상태에서도 멤버 탭-맞바꾸기 유지 (가짜 시각을 2초 진행해 드래그 직후 click 억제 시간을 지난다)
        pz.evaluate("(ms) => { window.__fakeNow = ms; }", znow + 2000)
        m_before = z_snap()['teams']
        pz.locator('.team-card').nth(0).locator('.member').nth(0).click()
        pz.wait_for_timeout(100)
        pz.locator('.team-card').nth(1).locator('.member').nth(0).click()
        pz.wait_for_timeout(150)
        m_after = z_snap()['teams']
        check('Z18: member tap-swap still works with zones active (members swapped across TEAM A/B · zone assign untouched)',
              m_after[0][0] == m_before[1][0] and m_after[1][0] == m_before[0][0] and z_snap()['zones']['assign'] == ['3', '1', '2', '4'], (m_after[0], m_after[1]))
        wait_saved()

        pz.click('#addTeamBtn')
        pz.wait_for_timeout(150)
        zt3 = pz.evaluate("""() => ({ assign: window.__DOT_TEAM.snapshot().zones.assign, badgeCount: document.querySelectorAll('.zone-badge').length, badges: [...document.querySelectorAll('.zone-badge .zone-v')].map(b => b.textContent) }) """)
        check('Z19: + 팀 추가 → new empty team has no free zone within count (assign appends "" · badges stay 4 · no duplicates)',
              zt3['assign'] == ['3', '1', '2', '4', ''] and zt3['badgeCount'] == 4, zt3)
        pz.locator('.team-card').nth(4).locator('.team-del').click()
        pz.wait_for_timeout(150)
        zt4 = pz.evaluate("() => window.__DOT_TEAM.snapshot().zones.assign")
        check('Z20: deleting the empty team trims assign back to 4', zt4 == ['3', '1', '2', '4'], zt4)
        wait_saved()

        # 끄기 → 설정 유지한 채 숨김 · 서버 저장 · 새로고침 복원 · 다시 켜면 팀 수 기준 1..N
        pz.click('#zonesToggle')
        pz.wait_for_timeout(150)
        zoff = pz.evaluate("""() => ({ enabled: window.__DOT_TEAM.snapshot().zones.enabled, count: window.__DOT_TEAM.snapshot().zones.count, labels: window.__DOT_TEAM.snapshot().zones.labels, assign: window.__DOT_TEAM.snapshot().zones.assign, badges: document.querySelectorAll('.zone-badge').length, toggle: document.getElementById('zonesToggle').textContent, labelsHidden: document.getElementById('zoneLabels').hidden }) """)
        check('Z21: toggle OFF hides badges/labels but keeps count/labels/assign in state',
              zoff['enabled'] is False and zoff['badges'] == 0 and zoff['toggle'] == '끔' and zoff['labelsHidden'] and zoff['count'] == 4 and zoff['labels']['1'] == '로잉' and zoff['assign'] == ['3', '1', '2', '4'], zoff)
        wait_saved()
        check('Z22: OFF saved to server (zones.enabled false · labels/assign preserved)',
              z_slot().get('zones', {}).get('enabled') is False and z_slot().get('zones', {}).get('labels', {}).get('1') == '로잉', z_slot().get('zones'))
        pz.reload(wait_until='domcontentloaded')
        pz.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pz.wait_for_timeout(400)
        zr = pz.evaluate("""() => ({ toggle: document.getElementById('zonesToggle').textContent, badges: document.querySelectorAll('.zone-badge').length, snap: window.__DOT_TEAM.snapshot() }) """)
        check('Z23: reload with zones OFF → no badges · toggle 끔 · saved slot restored (status TV 반영됨 ✓)',
              zr['toggle'] == '끔' and zr['badges'] == 0 and zr['snap']['zones']['enabled'] is False and zr['snap']['saveStatus'] == 'TV 반영됨 ✓', zr)
        pz.click('#zonesToggle')
        pz.wait_for_timeout(150)
        zon = pz.evaluate("""() => ({ count: document.getElementById('zonesCountLabel').textContent, assign: window.__DOT_TEAM.snapshot().zones.assign, labels: window.__DOT_TEAM.snapshot().zones.labels, badges: [...document.querySelectorAll('.zone-badge .zone-v')].map(b => b.textContent) }) """)
        check('Z24: turning ON again defaults to current team count (4구역 · assign 1..4) and keeps custom labels',
              zon['count'] == '4구역' and zon['assign'] == ['1', '2', '3', '4'] and zon['labels'] == {'1': '로잉', '2': 'b바벨/b', '3': '박스'} and zon['badges'] == ['로잉', 'b바벨/b', '박스', '4'], zon)
        wait_saved()
        pz.reload(wait_until='domcontentloaded')
        pz.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pz.wait_for_timeout(400)
        zrr = pz.evaluate("""() => ({ badges: [...document.querySelectorAll('.zone-badge .zone-v')].map(b => b.textContent), inputs: [...document.querySelectorAll('.zone-input')].map(i => i.value), toggle: document.getElementById('zonesToggle').textContent, assign: window.__DOT_TEAM.snapshot().zones.assign }) """)
        check('Z24b: reload with zones ON restores badges + custom labels + label input values from the slot',
              zrr['toggle'] == '켬' and zrr['badges'] == ['로잉', 'b바벨/b', '박스', '4'] and zrr['inputs'] == ['로잉', 'b바벨/b', '박스', ''] and zrr['assign'] == ['1', '2', '3', '4'], zrr)

        # 옛 슬롯(zones 없음) 하위호환
        sf, ef, _st = slot_window('2026-12-30', '18:30')
        srv.slots['2026-12-30 18:30'] = {'classDate': '2026-12-30', 'classTime': '18:30', 'date': '2026-12-30', 'teamSize': 3,
            'teams': [['가', '나', '다'], ['라', '마', '바']], 'roster': ['가', '나', '다', '라', '마', '바'],
            'updatedAt': '2026-12-30T04:00:00.000Z', 'updatedBy': 'coach', 'showFrom': sf, 'expiresAt': ef, 'version': 9}
        pz.reload(wait_until='domcontentloaded')
        pz.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pz.wait_for_timeout(400)
        zold = pz.evaluate("""() => ({ badges: document.querySelectorAll('.zone-badge').length, toggle: document.getElementById('zonesToggle').textContent, snap: window.__DOT_TEAM.snapshot() }) """)
        check('Z25: old saved slot without zones → loads fine, no badges, toggle 끔, zones reset to empty',
              zold['badges'] == 0 and zold['toggle'] == '끔' and zold['snap']['teams'] == [['가', '나', '다'], ['라', '마', '바']] and zold['snap']['zones']['enabled'] is False and zold['snap']['zones']['count'] == 0, zold['snap']['zones'])

        # 413 too_large → 반영 실패 — 다시 시도 + 서버 메시지 · UI 잠금 없음 · 재시도 성공
        pz.click('#zonesToggle')
        pz.wait_for_timeout(150)
        wait_saved()
        srv.save_fail_status = 413
        srv.save_fail_message = '팀 저장 공간이 거의 찼어요 (8600바이트 / 9KB 상한). 지난 시간대 저장분을 삭제한 뒤 다시 시도해 주세요.'
        pz.click('.size-btn[data-size="4"]')
        pz.wait_for_timeout(150)
        pz.click('#saveBtn')
        pz.wait_for_function("() => window.__DOT_TEAM.snapshot().saveStatusKind === 'error'", timeout=5000)
        z413 = pz.evaluate("""() => ({ status: document.getElementById('draftTag').textContent, disabled: document.getElementById('saveBtn').disabled, msg: document.getElementById('saveMsg').textContent, msgHidden: document.getElementById('saveMsg').hidden, shuffleDisabled: document.getElementById('shuffleBtn').disabled, size: window.__DOT_TEAM.snapshot().size }) """)
        check('Z26: 413 too_large → draft tag 반영 실패 — 다시 시도 (TV에 반영 clickable) + server message shown · editing stays unlocked',
              z413['status'] == '반영 실패 — 다시 시도' and z413['disabled'] is False and '9KB' in z413['msg'] and not z413['msgHidden'] and not z413['shuffleDisabled'] and z413['size'] == 4, z413)
        wait_saved()
        z27 = pz.evaluate("""() => ({ status: document.getElementById('draftTag').textContent, msgHidden: document.getElementById('saveMsg').hidden }) """)
        check('Z27: tapping TV에 반영 retry re-saves successfully → draft tag TV 반영됨 ✓ · message cleared · slot saved with 2 teams & zones assign trimmed',
              z27['status'] == 'TV 반영됨 ✓' and z27['msgHidden'] is True and (z_slot().get('zones') or {}).get('enabled') is True
              and len(z_slot().get('teams') or []) == 2 and len((z_slot().get('zones') or {}).get('assign') or []) == 2, (z27, z_slot().get('zones')))

        # v1.14.0 임시 저장 초안 검증 — fetch 스파이로 로컬 초안 저장(서버 0건) · 한 번의 반영 · 직렬 큐 · pagehide 초안 플러시 기록
        pz.evaluate("""() => { window.__saveConcurrent = 0; window.__saveMaxConcurrent = 0; window.__saveStarts = []; window.__saveKeepalive = false;
            const of = window.fetch; window.fetch = function (u, init) {
              const isSave = String(u).indexOf('/api/team') >= 0 && init && init.method === 'POST' && String(init.body || '').indexOf('"action":"save"') >= 0;
              if (isSave) { window.__saveConcurrent++; window.__saveMaxConcurrent = Math.max(window.__saveMaxConcurrent, window.__saveConcurrent); window.__saveStarts.push(Date.now()); if (init.keepalive === true) window.__saveKeepalive = true; }
              return of.apply(this, arguments).finally(function () { if (isSave) window.__saveConcurrent--; });
            }; }""")
        base_n = len(srv.saves)
        pz.click('.size-btn[data-size="2"]'); pz.wait_for_timeout(120)
        pz.click('.size-btn[data-size="3"]'); pz.wait_for_timeout(120)
        pz.click('.size-btn[data-size="2"]')
        pz.wait_for_timeout(800)  # 0.5s 초안 디바운스
        dz0 = pz.evaluate("""() => { let raw = null; try { raw = JSON.parse(localStorage.getItem('dot_team_draft_v1:2026-12-30:18:30') || 'null'); } catch (e) {}
            return { starts: window.__saveStarts.length, draft: raw, keys: window.__DOT_TEAM.snapshot().draftStoredKeys, status: window.__DOT_TEAM.snapshot().saveStatus } }""")
        check('Z28a: v1.14.0 rapid size changes (2→3→2) stay in one local draft — ZERO server saves · localStorage draft holds latest teamSize=2 · tag 임시 저장됨 · TV 미반영',
              len(srv.saves) - base_n == 0 and dz0['starts'] == 0 and dz0['draft'] and dz0['draft'].get('teamSize') == 2
              and 'dot_team_draft_v1:2026-12-30:18:30' in dz0['keys'] and dz0['status'] == '임시 저장됨 · TV 미반영', (len(srv.saves) - base_n, dz0))
        wait_saved()
        dz = pz.evaluate("() => ({ starts: window.__saveStarts.length, max: window.__saveMaxConcurrent })")
        check('Z28b: clicking TV에 반영 once sends ONE save with the latest teamSize=2',
              len(srv.saves) - base_n == 1 and srv.saves[-1].get('teamSize') == 2 and dz['starts'] == 1 and dz['max'] == 1, (len(srv.saves) - base_n, dz))

        # 직렬 큐: 반영이 진행 중일 때 또 바꾸고 다시 누르면 동시에 두 요청을 보내지 않고 한 번 더 이어서 보낸다
        srv.save_delay = 0.5
        base_n = len(srv.saves)
        pz.evaluate("() => { window.__saveStarts = []; window.__saveMaxConcurrent = 0; }")
        pz.click('.size-btn[data-size="3"]')
        pz.wait_for_timeout(150)
        pz.click('#saveBtn')
        pz.wait_for_function("() => window.__saveConcurrent === 1", timeout=4000)
        pz.click('.size-btn[data-size="4"]')  # 첫 반영 진행 중 변경
        pz.click('#saveBtn')                  # 대기열에 한 번 더
        pz.wait_for_function("() => window.__DOT_TEAM.snapshot().saveStatusKind === 'saved' && window.__saveStarts.length >= 2", timeout=6000)
        srv.save_delay = 0
        sq = pz.evaluate("() => ({ starts: window.__saveStarts.length, max: window.__saveMaxConcurrent, conflict: document.getElementById('conflictBox').hidden })")
        check('Z29: serial queue — while one publish is in flight an edit + second TV에 반영 queues one follow-up (max concurrent 1 · 2 saves · no 409)',
              len(srv.saves) - base_n == 2 and sq['starts'] == 2 and sq['max'] == 1 and sq['conflict'] is True
              and srv.saves[-2].get('teamSize') == 3 and srv.saves[-1].get('teamSize') == 4
              and (srv.saves[-1].get('version') or 0) == (srv.saves[-2].get('version') or 0) + 1, (len(srv.saves) - base_n, sq, [srv.saves[-2].get('version'), srv.saves[-1].get('version')]))

        # pagehide — v1.14.0: 대기 중인 로컬 초안을 즉시 localStorage 에 쓴다 (서버 전송·keepalive 없음)
        pz.evaluate("() => { window.__saveKeepalive = false; }")
        base_n = len(srv.saves)
        pz.click('.size-btn[data-size="3"]')
        pz.wait_for_timeout(120)
        pz.evaluate("() => window.dispatchEvent(new PageTransitionEvent('pagehide'))")
        ph = pz.evaluate("""() => { let raw = null; try { raw = JSON.parse(localStorage.getItem('dot_team_draft_v1:2026-12-30:18:30') || 'null'); } catch (e) {}
            return { keepalive: window.__saveKeepalive, raw: raw, status: window.__DOT_TEAM.snapshot().saveStatus } }""")
        check('Z30: v1.14.0 pagehide flushes the pending draft to localStorage immediately with NO server POST (last teamSize=3 · still 임시 저장됨 · TV 미반영)',
              ph['keepalive'] is False and len(srv.saves) - base_n == 0 and ph['raw'] and ph['raw'].get('teamSize') == 3 and ph['status'] == '임시 저장됨 · TV 미반영', ph)

        # 320px — 8구역 입력·배지·상태 배지(반영 실패 문구 포함) 무넘침
        for _ in range(6):
            pz.click('#zonesPlus')
        pz.wait_for_timeout(150)
        pz.set_viewport_size({'width': 320, 'height': 568})
        pz.wait_for_timeout(200)
        o320z = pz.evaluate("""() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, inputs: [...document.querySelectorAll('.zone-input')].map(i => i.getBoundingClientRect().right), badges: [...document.querySelectorAll('.zone-badge')].map(b => b.getBoundingClientRect().right), count: document.getElementById('zonesCountLabel').textContent }) """)
        check('Z31: 320px — zones ON with 8 zone inputs + badges fit the viewport (no horizontal overflow)',
              o320z['sw'] <= 320 and o320z['iw'] == 320 and o320z['count'] == '8구역' and len(o320z['inputs']) == 8
              and all(r <= 320 for r in o320z['inputs']) and all(r <= 320 for r in o320z['badges']), o320z)
        srv.save_fail_status = 500
        srv.save_fail_message = '저장하지 못했어요. 잠시 후 다시 시도해 주세요.'
        pz.click('.size-btn[data-size="2"]')
        pz.wait_for_timeout(150)
        pz.click('#saveBtn')
        pz.wait_for_function("() => window.__DOT_TEAM.snapshot().saveStatusKind === 'error'", timeout=5000)
        o320e = pz.evaluate("""() => { const t = document.getElementById('draftTag'); const tr = t.getBoundingClientRect(); const b = document.getElementById('saveBtn'); const br = b.getBoundingClientRect(); return { text: t.textContent, right: tr.right, h: tr.height, clip: t.scrollWidth > t.clientWidth + 1, btnText: b.textContent, btnRight: br.right, btnH: br.height, btnClip: b.scrollWidth > b.clientWidth + 1, sw: document.documentElement.scrollWidth }; } """)
        check('Z32: 320px — error draft tag "반영 실패 — 다시 시도" + TV에 반영 button fit inside the draft bar without overflow/clip (button ≥ 40px tall)',
              o320e['text'] == '반영 실패 — 다시 시도' and o320e['right'] <= 320 and not o320e['clip'] and o320e['btnText'] == 'TV에 반영'
              and o320e['btnRight'] <= 320 and o320e['btnH'] >= 40 and not o320e['btnClip'] and o320e['sw'] <= 320, o320e)
        pz.click('#saveBtn')
        pz.wait_for_function("() => window.__DOT_TEAM.snapshot().saveStatusKind === 'saved'", timeout=5000)

        pz.set_viewport_size({'width': 390, 'height': 844})
        ctxZ.close()
        srv.slots = {}
        srv.save_fail_status = 0
        srv.save_fail_message = ''
        srv.now_ms = None


        # ── 22) v1.14.0 바디코디 자동 명단 불러오기 + 체험 칩 + 기본 단짝 우선 + 구역 위계 뒤집기 ──
        srv.slots = {}
        srv.saves.clear()
        srv.pairs = [{'a': '민수', 'b': '지연', 'count': 3}]
        srv.roster = {
            'ok': True, 'found': True, 'title': '모닝 크로스핏', 'capacity': 12, 'headcount': 5,
            'fetchedAt': '2026-12-30T04:00:00.000Z',
            'members': [
                {'name': '민수', 'status': 'ATTENDED', 'isTrial': False},
                {'name': '지연', 'status': 'RESERVED', 'isTrial': False},
                {'name': '태호', 'status': 'RESERVED', 'isTrial': False},
                {'name': '서연', 'status': 'RESERVED', 'isTrial': False},
                {'name': '민지', 'status': 'RESERVED', 'isTrial': True},
            ],
        }
        rnow = kst_epoch_ms(2026, 12, 30, 13, 0)
        srv.now_ms = rnow
        srv.roster_calls.clear()
        ctxR = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1, locale='ko-KR')
        ctxR.add_cookies([{'name': 'dot_coach_session', 'value': COOKIE_COACH, 'url': base}])
        ctxR.add_init_script("(function(){ var real = Date.now; window.__fakeNow = %d; Date.now = function(){ return window.__fakeNow != null ? window.__fakeNow : real(); }; window.__confirmCalled = 0; window.confirm = function(){ window.__confirmCalled = (window.__confirmCalled || 0) + 1; return true; }; })();" % rnow)
        pr = ctxR.new_page()
        pr.on('pageerror', lambda e: errors.append('roster: ' + str(e)))
        pr.route('**/*', route)
        pr.goto(base + '/team', wait_until='domcontentloaded')
        pr.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pr.wait_for_function("() => window.__DOT_TEAM.snapshot().members.length === 5", timeout=5000)
        pr.wait_for_timeout(700)  # 0.5s 초안 디바운스
        r1 = pr.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(),
            chips: [...document.querySelectorAll('#nameChips .chip')].map(c => ({ name: (c.querySelector('.chip-name') || {}).textContent || '', trial: !!c.querySelector('.chip-trial') })),
            memberTrials: [...document.querySelectorAll('.member-row')].map(rw => ({ name: (rw.querySelector('.member-name') || {}).textContent || '', trial: !!rw.querySelector('.member-trial') })),
            rosterStatus: document.getElementById('rosterStatus').textContent, rosterBtn: document.getElementById('rosterLoadBtn').textContent,
            ocrOpen: document.getElementById('ocrDetails').open, ocrSummary: document.getElementById('ocrSummary').textContent,
            rosterInHead: !!document.querySelector('#timetableBlock .tt-head #rosterLoadBtn'),
            savePosts: window.__DOT_TEAM ? undefined : 0 }) """)
        r1_teams = r1['snap']['teams']
        same_pair = any('민수' in tm and '지연' in tm for tm in r1_teams)
        check('v1.14.0 empty slot auto-loads the Bodycodi roster once (5명 · title · 체험 count in status) — never a server save, only local draft',
              sorted(r1['snap']['members']) == sorted(['민수', '지연', '태호', '서연', '민지']) and len(r1['snap']['teams']) == 2
              and len(srv.roster_calls) == 1 and r1['rosterStatus'] == '18:30 모닝 크로스핏 · 5명 불러왔어요 (체험 1명)'
              and r1['snap']['saveStatus'] == '임시 저장됨 · TV 미반영' and r1['snap']['saveStatusKind'] == 'draft'
              and 'dot_team_draft_v1:2026-12-30:18:30' in r1['snap']['draftStoredKeys'] and len(srv.saves) == 0,
              (r1['snap']['members'], r1['rosterStatus'], r1['snap']['saveStatus'], len(srv.roster_calls), len(srv.saves)))
        check('v1.14.0 roster auto-load applies 단짝 우선 grouping by default (pair 민수·지연 with count 3 grouped together)', same_pair, r1_teams)
        check('v1.14.0 trial visitor marked with a small 체험 chip in the roster and team card (1명)', 
              [c['name'] for c in r1['chips'] if c['trial']] == ['민지'] and [m['name'] for m in r1['memberTrials'] if m['trial']] == ['민지']
              and pr.locator('#nameChips .chip-trial').inner_text() == '체험' and pr.locator('.member-trial').inner_text() == '체험',
              (r1['chips'], r1['memberTrials']))
        check('v1.14.0 불러오기 button sits next to the selected class slot (tt-head) and now reads 명단 다시 불러오기 · OCR stays collapsed in 더보기',
              r1['rosterInHead'] and r1['rosterBtn'] == '명단 다시 불러오기' and r1['ocrOpen'] is False and r1['ocrSummary'] == '더보기 · 캡처로 채우기(예비)', r1)

        # 저장된/초안 슬롯이 있는 새로고침에서는 자동으로 다시 덮지 않는다 — 초안 복원만
        calls_before_reload = len(srv.roster_calls)
        pr.reload(wait_until='domcontentloaded')
        pr.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
        pr.wait_for_function("() => window.__DOT_TEAM.snapshot().members.length === 5", timeout=5000)
        pr.wait_for_timeout(500)
        r2 = pr.evaluate("() => window.__DOT_TEAM.snapshot()")
        check('v1.14.0 reload with a local draft restores the draft and does NOT auto-load again (roster_calls unchanged · stored draft kept · 일시 저장됨)',
              sorted(r2['members']) == sorted(['민수', '지연', '태호', '서연', '민지']) and len(srv.roster_calls) == calls_before_reload
              and r2['saveStatusKind'] == 'draft' and r2['trials'] == ['민지'], (len(srv.roster_calls), r2['members'], r2['saveStatusKind'], r2['trials']))

        # 명단 다시 불러오기 → 인라인 확인 → 새 명단으로 교체 (자동 교체 금지)
        srv.roster = {
            'ok': True, 'found': True, 'title': '모닝 크로스핏', 'capacity': 12, 'headcount': 5,
            'fetchedAt': '2026-12-30T04:05:00.000Z',
            'members': [
                {'name': '유진', 'status': 'RESERVED', 'isTrial': False},
                {'name': '현우', 'status': 'RESERVED', 'isTrial': False},
                {'name': '도윤', 'status': 'RESERVED', 'isTrial': False},
                {'name': '하은', 'status': 'RESERVED', 'isTrial': True},
                {'name': '수빈', 'status': 'RESERVED', 'isTrial': False},
            ],
        }
        pr.click('#rosterLoadBtn')
        pr.wait_for_timeout(150)
        rc1 = pr.evaluate("() => ({ hidden: document.getElementById('rosterConfirm').hidden, members: window.__DOT_TEAM.snapshot().members, calls: undefined })")
        check('v1.14.0 명단 다시 불러오기 with members on screen asks first via inline confirm (no window.confirm) — members unchanged until confirmed',
              rc1['hidden'] is False and sorted(rc1['members']) == sorted(['민수', '지연', '태호', '서연', '민지']) and pr.evaluate("() => window.__confirmCalled") == 0, rc1)
        pr.click('#rosterCancelBtn')
        pr.wait_for_timeout(100)
        check('v1.14.0 cancel keeps the existing roster', pr.evaluate("() => document.getElementById('rosterConfirm').hidden") and sorted(pr.evaluate("() => window.__DOT_TEAM.snapshot().members")) == sorted(['민수', '지연', '태호', '서연', '민지']) and pr.evaluate("() => window.__DOT_TEAM.snapshot().dirty"))
        pr.click('#rosterLoadBtn')
        pr.wait_for_timeout(100)
        pr.click('#rosterConfirmBtn')
        pr.wait_for_function("() => window.__DOT_TEAM.snapshot().members.length === 5 && window.__DOT_TEAM.snapshot().members[0] === '유진'", timeout=5000)
        pr.wait_for_timeout(200)
        r3 = pr.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), rosterStatus: document.getElementById('rosterStatus').textContent,
            trials: [...document.querySelectorAll('#nameChips .chip-trial')].length }) """)
        check('v1.14.0 confirming 명단 다시 불러오기 replaces the roster with the new 5명 (체험 1명) — local draft only, still no server save',
              r3['snap']['members'] == ['유진', '현우', '도윤', '하은', '수빈'] and r3['trials'] == 1
              and r3['rosterStatus'] == '18:30 모닝 크로스핏 · 5명 불러왔어요 (체험 1명)' and len(srv.saves) == 0
              and r3['snap']['saveStatusKind'] == 'draft', (r3, len(srv.saves)))

        # 구역 위계 뒤집기 — /team 카드: 맨 위 큰 구역 배지 → 'TEAM A · 3명' → 이름
        pr.click('#zonesToggle')
        pr.wait_for_timeout(150)
        pr.fill('.zone-input[data-zone="1"]', '로잉')
        pr.wait_for_timeout(150)
        zt = pr.evaluate("""() => { const cards = [...document.querySelectorAll('.team-card')];
            const c0 = cards[0]; const zb = c0.querySelector('.zone-badge'); const zv = zb ? zb.querySelector('.zone-v') : null;
            const head = c0.querySelector('.tc-head'); const nm = head ? head.querySelector('.tc-name') : null;
            const cnt = head ? head.querySelector('.tc-count') : null;
            return { n: cards.length,
              c0children: [...c0.children].map(x => x.className.split(' ')[0]),
              c0zone: zv ? zv.textContent : null, c0zoneTop: !!(zb && zb.classList.contains('zone-top')),
              c0head: nm ? nm.textContent : null, c0countHidden: cnt ? cnt.hidden : null,
              c1head: (cards[1].querySelector('.tc-head .tc-name') || {}).textContent || '',
              zFont: zv ? parseFloat(getComputedStyle(zv).fontSize) : 0,
              hFont: nm ? parseFloat(getComputedStyle(nm).fontSize) : 0,
              zbH: zb ? zb.getBoundingClientRect().height : 0, sw: document.documentElement.scrollWidth, iw: window.innerWidth }; }""")
        check('v1.14.0 /team zone hierarchy flipped — zone badge 로잉 on top (zone-top, big font) → TEAM A · 3명 sub-line → members; TEAM B · 2명 likewise',
              zt['n'] == 2 and zt['c0children'] == ['zone-badge', 'tc-head', 'tc-members'] and zt['c0zoneTop'] and zt['c0zone'] == '로잉'
              and zt['c0head'] == 'TEAM A · 3명' and zt['c0countHidden'] in (None, True) and zt['c1head'] == 'TEAM B · 2명'
              and zt['zFont'] > zt['hFont'] and zt['zFont'] >= 18 and zt['zbH'] >= 48 and zt['sw'] <= 390 and zt['iw'] == 390, zt)
        # 배지 탭-탭 교환 유지
        pr.locator('.zone-badge').nth(0).click()
        pr.wait_for_timeout(100)
        pr.locator('.zone-badge').nth(1).click()
        pr.wait_for_timeout(150)
        zswap = pr.evaluate("""() => ({ assign: window.__DOT_TEAM.snapshot().zones.assign, badges: [...document.querySelectorAll('.zone-badge .zone-v')].map(e => e.textContent),
            heads: [...document.querySelectorAll('.team-card .tc-name')].map(e => e.textContent), toast: document.getElementById('toastText').textContent }) """)
        check('v1.14.0 zone badge tap-swap still works on the flipped card (로잉 ↔ 2 · TEAM A/B labels stay with their cards)', 
              zswap['assign'] == ['2', '1'] and zswap['badges'] == ['2', '로잉'] and zswap['heads'] == ['TEAM A · 3명', 'TEAM B · 2명']
              and zswap['toast'] == '시작 구역을 바꿨어요', zswap)
        # 구역 끄면 예전처럼 TEAM A + 3명 pill 헤더
        pr.click('#zonesToggle')
        pr.wait_for_timeout(150)
        zoff2 = pr.evaluate("""() => { const c = document.querySelector('.team-card'); const h = c.querySelector('.tc-head'); const cnt = h ? h.querySelector('.tc-count') : null;
            return { children: [...c.children].map(x => x.className.split(' ')[0]), zones: document.querySelectorAll('.zone-badge').length,
              name: h ? h.querySelector('.tc-name').textContent : '', count: cnt ? cnt.textContent : '', countHidden: cnt ? cnt.hidden : null }; }""")
        check('v1.14.0 zones OFF → old card header returns (tc-head · TEAM A · 3명 pill · no zone badge)',
              zoff2['children'] == ['tc-head', 'tc-members'] and zoff2['zones'] == 0 and zoff2['name'] == 'TEAM A'
              and zoff2['count'] == '3명' and zoff2['countHidden'] is False, zoff2)

        # TV에 반영 → 체험 포함 명단이 서버 슬롯에 저장되고 초안 삭제
        pr.click('#zonesToggle')
        pr.wait_for_timeout(150)
        publish(pr)
        r4 = pr.evaluate("""() => ({ snap: window.__DOT_TEAM.snapshot(), tag: document.getElementById('draftTag').textContent,
            savedHidden: document.getElementById('savedBox').hidden }) """)
        slot_r = srv.slots.get('2026-12-30 18:30') or {}
        check('v1.14.0 TV에 반영 stores the loaded roster as the server slot (5명 · display labels) · draft cleared · tag TV 반영됨 ✓ · zones stored',
              len(srv.saves) == 1 and slot_r.get('version') == 1 and sum(len(t) for t in (slot_r.get('teams') or [])) == 5
              and r4['snap']['draftStoredKeys'] == [] and r4['tag'] == 'TV 반영됨 ✓' and not r4['savedHidden']
              and (slot_r.get('zones') or {}).get('enabled') is True, (slot_r, r4['tag'], r4['snap']['draftStoredKeys']))
        ctxR.close()
        srv.roster = None
        srv.now_ms = None

        check('no JS page errors', len(errors) == 0, errors[:3])
        browser.close()

    srv.shutdown()
    fails = [r for r in RESULTS if not r[1]]
    print('\nRESULT: %d/%d passed%s' % (len(RESULTS) - len(fails), len(RESULTS), '' if not fails else ' · %d FAILED' % len(fails)))
    sys.exit(0 if not fails else 1)


if __name__ == '__main__':
    main()
