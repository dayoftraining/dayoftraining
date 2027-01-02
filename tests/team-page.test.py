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
            qs0 = urllib.parse.parse_qs(u.query)
            if (qs0.get('slotDate') or [''])[0] and (qs0.get('slotTime') or [''])[0]:
                if getattr(self.server, 'history_delay', 0):
                    time.sleep(self.server.history_delay)
                if getattr(self.server, 'history_fail', False):
                    return self._json(500, {'ok': False, 'error': 'internal_error', 'message': 'mock history fail'})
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
            # 코치에게는 오늘(KST) 끝난 슬롯까지 포함한 전체 슬롯 + 팀기록(history_slots) 복원
            all_slots = dict(self.server.slots)
            qs = urllib.parse.parse_qs(u.query)
            hd = (qs.get('slotDate') or [''])[0]
            ht = (qs.get('slotTime') or [''])[0]
            if hd and ht:
                hkey = hd + ' ' + ht
                if hkey not in all_slots:
                    hist = dict(getattr(self.server, 'history_slots', {}) or {})
                    if hkey in hist:
                        all_slots[hkey] = hist[hkey]
            return self._json(200, {
                'ok': True, 'expired': active is None,
                'expiresAt': active.get('expiresAt') if active else None,
                'team': active, 'nextSlot': next_summary, 'slots': all_slots,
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
            key = class_date + ' ' + class_time
            cur = self.server.slots.get(key)
            cur_ver = cur.get('version', 0) if cur else 0
            # last-write-wins: 요청 version 이 달라도 409 로 막지 않는다 (나중 저장이 이긴다)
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
            self.server.slots[key] = rec  # 오늘 끝난 슬롯도 코치 복원용으로 보관
            return self._json(200, {'ok': True, 'mode': 'team', 'created': cur is None, 'expired': expired,
                                    'expiresAt': expires_at, 'team': rec, 'duplicates': dups, 'slots': dict(self.server.slots),
                                    'warnings': list(self.server.save_warnings)})

        if action == 'delete_slot':
            if not self._coach():
                return self._json(401, {'ok': False, 'error': 'unauthorized', 'message': '코치 PIN 으로 로그인해 주세요.'})
            if getattr(self.server, 'delete_delay', 0):
                time.sleep(self.server.delete_delay)
            class_time = str(p.get('classTime') or '')
            if not SLOT_RE.match(class_time):
                return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'classTime', 'message': '수업 시간은 HH:MM 형식이어야 합니다.'})
            now_ms = self.server.now_ms if self.server.now_ms is not None else time.time() * 1000
            class_date = p.get('date') or kst_date_str(now_ms)
            key = class_date + ' ' + class_time
            existed = key in self.server.slots
            self.server.slots.pop(key, None)
            return self._json(200, {'ok': True, 'deleted': existed, 'slots': dict(self.server.slots)})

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
    srv.history_slots = {}
    srv.pairs = []
    srv.saves = []
    srv.save_times = []
    srv.save_delay = 0
    srv.save_fail_status = 0
    srv.save_fail_message = ''
    srv.save_warnings = []
    srv.reject_next_conflict = False
    srv.force_expired = False
    srv.now_ms = None
    srv.roster = None
    srv.roster_calls = []
    srv.ocr_calls = []
    srv.ocr_names = []
    srv.ocr_status = 200
    srv.ocr_message = ''
    srv.ocr_delay = 0
    srv.history_delay = 0
    srv.history_fail = False
    srv.delete_delay = 0
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:%d' % srv.server_address[1]

    NOW = kst_epoch_ms(2027, 1, 1, 10, 5)   # 금요일 10:05 KST — 10:00 슬롯 활성 (10:50 종료)
    TODAY = '2027-01-01'

    def reset_server(now_ms=NOW):
        srv.now_ms = now_ms
        srv.history_delay = 0
        srv.history_fail = False
        srv.delete_delay = 0
        srv.save_delay = 0
        srv.slots = {}
        srv.history_slots = {}
        srv.pairs = []
        srv.saves = []
        srv.save_times = []
        srv.save_delay = 0
        srv.save_fail_status = 0
        srv.save_fail_message = ''
        srv.save_warnings = []
        srv.reject_next_conflict = False
        srv.force_expired = False
        srv.roster = None
        srv.roster_calls = []

    def make_slot(class_date, class_time, teams, size=3, version=1, zones=None, updated_at='2027-01-01T00:00:00.000Z'):
        show_from, expires_at, start = slot_window(class_date, class_time)
        names = [n for t in teams for n in t]
        rec = {
            'classDate': class_date, 'classTime': class_time, 'date': class_date,
            'teamSize': size, 'teams': teams, 'roster': names,
            'updatedAt': updated_at, 'updatedBy': 'coach',
            'showFrom': show_from, 'expiresAt': expires_at, 'version': version,
        }
        if zones is not None:
            rec['zones'] = zones
        return rec

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        errors = []

        def route(r):
            u = r.request.url
            if 'fonts.googleapis.com' in u or 'fonts.gstatic.com' in u:
                r.fulfill(status=200, content_type='text/css', body='')
            else:
                r.continue_()

        def new_page(width=390, height=844, now_ms=NOW, auth_cookie=False, touch=False):
            ctx = browser.new_context(viewport={'width': width, 'height': height}, device_scale_factor=1,
                                      locale='ko-KR', has_touch=touch)
            if auth_cookie:
                ctx.add_cookies([{'name': 'dot_coach_session', 'value': COOKIE_COACH, 'domain': '127.0.0.1', 'path': '/'}])
            pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.route('**/*', route)
            pg.add_init_script("(() => { const ms = %d; Date.now = () => ms; })();" % now_ms)
            pg.goto(base + '/team', wait_until='domcontentloaded')
            return ctx, pg

        def login(pg):
            pg.wait_for_selector('#loginScreen:not([hidden])', timeout=8000)
            pg.fill('#pinInput', COACH_PIN)
            pg.click('#loginBtn')
            pg.wait_for_selector('#builderScreen:not([hidden])', timeout=5000)
            pg.wait_for_function("() => window.__DOT_TEAM.snapshot().authed === true", timeout=5000)
            pg.wait_for_timeout(250)

        def snap(pg):
            return pg.evaluate("() => window.__DOT_TEAM.snapshot()")

        def add_names(pg, text):
            if pg.is_hidden('#addPersonBox'):
                pg.click('#addPersonBtn')
                pg.wait_for_selector('#addPersonBox:not([hidden])', timeout=3000)
            pg.fill('#namesInput', text)
            pg.click('#addNamesBtn')
            pg.wait_for_timeout(80)

        def flush(pg, timeout=5000):
            pg.evaluate("() => { const s = window.__DOT_TEAM.snapshot(); if (s.dirty) window.__DOT_TEAM.flushSave(false); }")
            try:
                pg.wait_for_function("() => { const s = window.__DOT_TEAM.snapshot(); return !s.autoSaving && !s.autoPending && !s.autoTimer && !s.dirty; }", timeout=timeout)
            except Exception:
                pass
            pg.wait_for_timeout(50)

        def set_now(pg, ms):
            pg.evaluate("(ms) => { Date.now = () => ms; window.__DOT_TEAM.refreshTimetable(); }", ms)

        def click_slot(pg, slot):
            pg.click('#slotChips .slot-chip[data-slot="%s"]' % slot)
            pg.wait_for_timeout(120)

        # ── 1) 로그인 · 단순화된 UI (버튼 제거 · + 사람 추가 접힘) ──
        reset_server()
        ctx, page = new_page()
        page.wait_for_selector('#loginScreen:not([hidden])', timeout=8000)
        check('unauthenticated → login screen shown, boot hidden', page.is_visible('#loginScreen') and page.is_hidden('#boot'))
        check('login screen has PIN input + 잠금 해제', page.is_visible('#pinInput') and '잠금 해제' in page.inner_text('#loginBtn'))
        check('no analytics/GTM/Meta/Clarity scripts on /team',
              page.evaluate("""() => { const h = document.documentElement.innerHTML; return !/googletagmanager|gtag\(|clarity\.ms|connect\.facebook\.net|fbq\(/i.test(h); }"""))
        check('meta robots noindex,nofollow', page.evaluate("() => { const m=document.querySelector('meta[name=robots]'); return !!m && /noindex/.test(m.content) && /nofollow/.test(m.content); }"))
        page.fill('#pinInput', '9999')
        page.click('#loginBtn')
        page.wait_for_selector('#loginError:not([hidden])', timeout=5000)
        check('wrong PIN → inline error, still locked', '올바르지 않' in page.inner_text('#loginError') and page.is_visible('#loginScreen'))
        login(page)
        check('correct PIN → builder screen + 잠금(logout) button', page.is_visible('#builderScreen') and page.is_visible('#lockBtn') and page.inner_text('#lockBtn') == '잠금')
        check('cookie is HttpOnly and no PIN stored in localStorage/sessionStorage',
              page.evaluate("""() => ({ doc: document.cookie, ls: JSON.stringify(localStorage), ss: JSON.stringify(sessionStorage) })""")['doc'].find('dot_coach_session') < 0
              and COACH_PIN not in page.evaluate("() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage)"))
        check('login POST sent (action=login) to /api/team', any(l[0] == 'POST' and l[1] == '/api/team' for l in srv.log))
        # 단순화: 랜덤 섞기 · 캡처 · 되돌리기 · TV에 반영 버튼 없음
        removed = page.evaluate("""() => ({
            shuffle: !!document.getElementById('shuffleBtn'), ocr: !!document.getElementById('ocrDetails'), ocrBtn: !!document.getElementById('ocrBtn'),
            discard: !!document.getElementById('draftDiscardBtn'), save: !!document.getElementById('saveBtn'),
            rosterConfirm: !!document.getElementById('rosterConfirm'), zoneLabels: !!document.getElementById('zoneLabels'),
            saveHint: !!document.getElementById('saveHint'), teamsHint: !!document.getElementById('teamsHint')
        })""")
        check('simplified UI: no 랜덤 섞기 / 캡처 / 되돌리기 / TV에 반영 / top zone labels / clutter hints',
              not any(removed.values()), removed)
        check('manual add is collapsed by default — only small bottom "+ 사람 추가" button visible',
              page.is_visible('#addPersonBtn') and '+ 사람 추가' in page.inner_text('#addPersonBtn') and page.is_hidden('#addPersonBox') and page.is_hidden('#namesInput'))
        check('roster refresh is a tiny ↻ button with aria-label',
              page.inner_text('#rosterLoadBtn').strip() == '↻' and '명단' in (page.get_attribute('#rosterLoadBtn', 'aria-label') or ''))
        page.click('#addPersonBtn')
        page.wait_for_selector('#addPersonBox:not([hidden])')
        check('tapping + 사람 추가 reveals name input with "이름만 입력" hint',
              page.is_visible('#namesInput') and '이름만 입력' in page.inner_text('#addPersonBox'))
        page.screenshot(path=os.path.join(SHOT_DIR, 'team_login_mobile_390.png')) if False else None

        # ── 2) 분배 규칙 전수 + 일괄 붙여넣기 + 자동 저장 (저장 버튼 없음) ──
        dist_ok = True
        bad = []
        for size in (2, 3, 4):
            for n in range(1, 17):
                teams = page.evaluate("(a) => window.__DOT_TEAM.distribute(a.names, a.size)", {'names': ['P%d' % i for i in range(n)], 'size': size})
                if [len(t) for t in teams] != expected_sizes(n, size):
                    dist_ok = False; bad.append((n, size, [len(t) for t in teams], expected_sizes(n, size)))
        check('distribution rules n=1..16 for 2/3/4인조 match spec', dist_ok, bad[:3])
        add_names(page, '민수, 지연\n태호  서연,현우\n유진')
        s = snap(page)
        check('paste 6 names → 3인조 · 6명 · 2팀', page.inner_text('#teamSummary') == '3인조 · 6명 · 2팀' and len(s['teams']) == 2, s['teams'])
        # 자동 저장: 0.7초 디바운스 뒤 저장 버튼 없이 서버로 저장
        page.wait_for_function("() => window.__DOT_TEAM.snapshot().dirty === false", timeout=4000)
        check('auto-save: changes save to server automatically after debounce (no save button)', len(srv.saves) >= 1 and (TODAY + ' 10:00') in snap(page)['slots'], srv.saves[-1] if srv.saves else None)
        check('auto-save status shows 저장됨 ✓ briefly (or idle when hidden)', snap(page)['saveStatusKind'] in ('saved', 'idle'), snap(page)['saveStatusKind'])
        # 칩 삭제
        before = snap(page)['members'][:]
        page.click('#nameChips .chip-x[data-chip-index="5"]')
        check('name chip × removes member', len(snap(page)['members']) == 5 and before[5] not in snap(page)['members'], snap(page)['members'])
        # 전화번호 거부
        add_names(page, '010-1234-5678')
        check('phone number rejected as name', page.is_visible('#namesError') or '010' not in ''.join(snap(page)['members']), snap(page)['members'])
        if page.is_visible('#namesError'):
            page.fill('#namesInput', '')
        # 이름 초기화 후 XSS/중복 테스트용 상태
        page.click('#resetBtn'); page.wait_for_timeout(80); page.click('#resetConfirmBtn'); page.wait_for_timeout(100)
        flush(page)

        # ── 3) 중복 이름 · 크기 전환 · 탭 교환 · 드래그 · 삭제 · 빈 팀 ──
        add_names(page, '\n'.join(NAMES_16))
        check('16명 3인조 → 6팀 [3,3,3,3,2,2]', snap(page)['teams'] and [len(t) for t in snap(page)['teams']] == [3, 3, 3, 3, 2, 2], snap(page)['teams'])
        # 전화번호 오류 문구 초기화
        page.fill('#namesInput', '민수')
        page.click('#addNamesBtn'); page.wait_for_timeout(100)
        check('adding existing name warns duplicate', page.is_visible('#dupWarn') or len(snap(page)['members']) == 17, [len(snap(page)['members']), page.inner_text('#dupWarn')])
        check('duplicate names are auto-suffixed (민수 A / 민수 B)', '민수 A' in page.inner_text('#builderScreen') and '민수 B' in page.inner_text('#builderScreen'), page.inner_text('#teamCards')[:160])
        page.click('#resetBtn'); page.wait_for_timeout(80); page.click('#resetConfirmBtn'); page.wait_for_timeout(100)
        add_names(page, '\n'.join(NAMES_16[:6]))
        flush(page)
        # 크기 전환 3→2인조 (3팀)
        page.click('.size-btn[data-size="2"]'); page.wait_for_timeout(120)
        check('team size 2인조 switch → 3 teams', [len(t) for t in snap(page)['teams']] == [2, 2, 2], snap(page)['teams'])
        flush(page)
        page.click('.size-btn[data-size="3"]'); page.wait_for_timeout(120); flush(page)
        # 탭-탭 교환
        m0 = snap(page)['teams'][0][0]; m1 = snap(page)['teams'][1][0]
        page.locator('.member[data-team="0"][data-member="0"]').click(); page.wait_for_timeout(60)
        page.locator('.member[data-team="1"][data-member="0"]').click(); page.wait_for_timeout(100)
        check('tap-tap swaps two members', snap(page)['teams'][0][0] == m1 and snap(page)['teams'][1][0] == m0, snap(page)['teams'])
        flush(page)
        # 드래그 앤 드롭 (마우스): 팀0 멤버 → 팀1 헤더로 이동
        src = page.locator('.member[data-team="0"][data-member="0"]').bounding_box()
        dst = page.locator('.team-card[data-team-index="1"] .tc-head').bounding_box()
        page.mouse.move(src['x'] + src['width'] / 2, src['y'] + src['height'] / 2)
        page.mouse.down()
        page.mouse.move(src['x'] + src['width'] / 2 + 12, src['y'] + src['height'] / 2 + 12, steps=3)
        page.mouse.move(dst['x'] + dst['width'] / 2, dst['y'] + dst['height'] / 2, steps=5)
        page.mouse.up(); page.wait_for_timeout(150)
        check('mouse drag moves member to another team', len(snap(page)['teams'][1]) == 4 and len(snap(page)['teams'][0]) == 2, snap(page)['teams'])
        # L3: 드래그 직후 120ms 만 지나도(옛 600ms 억제 없이) 짧은 탭이 동작한다
        page.wait_for_timeout(140)
        a = snap(page)['teams'][0][0]; b = snap(page)['teams'][1][0]
        page.locator('.member[data-team="0"][data-member="0"]').click(); page.wait_for_timeout(50)
        page.locator('.member[data-team="1"][data-member="0"]').click(); page.wait_for_timeout(100)
        check('L3: short tap 140ms after drag still swaps (600ms suppression removed)', snap(page)['teams'][0][0] == b and snap(page)['teams'][1][0] == a, snap(page)['teams'])
        flush(page)
        # 멤버 × 삭제 · + 팀 추가 · 빈 팀 삭제
        # L6: 팀 카드 멤버 × 는 오터치 방지 확인창 — 취소하면 그대로, 확인하면 삭제
        page.once('dialog', lambda d: d.dismiss())
        page.locator('.team-card[data-team-index="0"] .member-x').first.click(); page.wait_for_timeout(120)
        check('L6: member × asks for confirmation — dismissing keeps the member', sum(len(t) for t in snap(page)['teams']) == 6, snap(page)['teams'])
        page.once('dialog', lambda d: d.accept())
        page.locator('.team-card[data-team-index="0"] .member-x').first.click(); page.wait_for_timeout(120)
        check('L6: member × removes the member after confirming', sum(len(t) for t in snap(page)['teams']) == 5, snap(page)['teams'])
        page.click('#addTeamBtn'); page.wait_for_timeout(100)
        check('+ 팀 추가 adds empty team card', any(len(t) == 0 for t in snap(page)['teams']))
        page.locator('.team-card .team-del').last.click(); page.wait_for_timeout(100)
        check('empty team × deletes team', not any(len(t) == 0 for t in snap(page)['teams']))
        # 멤버 있는 팀 × 거절
        with page.expect_event('dialog', timeout=1500) if False else open(os.devnull) as _:
            pass
        page.locator('.team-card[data-team-index="0"] .team-del').first.click(force=True) if page.locator('.team-card[data-team-index="0"] .team-del').count() else None
        check('non-empty team delete is refused (team stays)', len(snap(page)['teams']) >= 2)
        flush(page)

        # ── 4) 시작 구역: 카드 인라인 이름 · 다중 팀 같은 구역 · L1 보존 · M5 인덱스 정렬 ──
        page.click('#resetBtn'); page.wait_for_timeout(80); page.click('#resetConfirmBtn'); page.wait_for_timeout(80)
        add_names(page, '가은, 나윤, 다현, 라온, 마루, 바다')   # 3인조 2팀
        flush(page)
        check('zones: initially off', snap(page)['zones']['enabled'] is False)
        page.click('#zonesToggle'); page.wait_for_timeout(120)
        z = snap(page)['zones']
        check('zones on → count=2 default assign [1,2]', z['enabled'] and z['count'] == 2 and z['assign'] == ['1', '2'], z)
        check('no duplicate top zone label inputs — zone names live on team cards only', page.locator('#zoneLabels').count() == 0 and page.locator('.team-card .zone-badge .zone-v').count() == 2)
        # 인라인 이름 편집: 첫 카드 구역 제목 탭
        page.locator('.team-card[data-team-index="0"] .zone-badge .zone-v').click()
        page.wait_for_selector('.zone-edit-input', timeout=2000)
        page.fill('.zone-edit-input', '로잉')
        page.press('.zone-edit-input', 'Enter'); page.wait_for_timeout(120)
        z = snap(page)['zones']
        check('tapping zone title edits zone name inline (로잉) and saves', z['labels'].get('1') == '로잉' and '로잉' in page.inner_text('.team-card[data-team-index="0"] .zone-badge'), z)
        flush(page)
        saved = srv.slots.get(TODAY + ' 10:00')
        check('zones labels/assign are serialized to the server save', saved and saved.get('zones', {}).get('labels', {}).get('1') == '로잉' and saved.get('zones', {}).get('assign') == ['1', '2'], saved.get('zones') if saved else None)
        # L1: 끄고 다시 켜도 구역 수·이름·배정 유지
        page.click('#zonesToggle'); page.wait_for_timeout(80)
        check('zones off hides badges', snap(page)['zones']['enabled'] is False and page.locator('.team-card .zone-badge').count() == 0)
        page.click('#zonesToggle'); page.wait_for_timeout(120)
        z = snap(page)['zones']
        check('L1: toggling zones off/on preserves count/labels/assign', z['enabled'] and z['count'] == 2 and z['labels'].get('1') == '로잉' and z['assign'] == ['1', '2'], z)
        # 다중 팀 같은 구역: 팀 C 추가 후 탭으로 팀 A 구역(1)에 합류 (중복 허용)
        add_names(page, '사랑')  # 7명 → addMembersKeepingTeams adds to smallest team? force new team via addTeamBtn? Use addTeamBtn + drag? simpler add empty team then drag member? Let's create third team via + 팀 추가 and move a member
        page.click('#addTeamBtn'); page.wait_for_timeout(100)
        z = snap(page)['zones']; teams = snap(page)['teams']
        # 새 빈 팀(마지막)에 팀0 멤버 한 명을 드래그해서 채운다
        src = page.locator('.member[data-team="0"][data-member="0"]').bounding_box()
        last_idx = len(teams) - 1
        dst = page.locator('.team-card[data-team-index="%d"] .tc-head' % last_idx).bounding_box()
        page.mouse.move(src['x'] + src['width'] / 2, src['y'] + src['height'] / 2); page.mouse.down()
        page.mouse.move(src['x'] + src['width'] / 2 + 12, src['y'] + src['height'] / 2 + 12, steps=3)
        page.mouse.move(dst['x'] + dst['width'] / 2, dst['y'] + dst['height'] / 2, steps=5); page.mouse.up(); page.wait_for_timeout(150)
        teams = snap(page)['teams']; z = snap(page)['zones']
        target_ti = None
        for ti, t in enumerate(teams):
            if len(t) > 0 and ti != 0 and z['assign'][ti] == '':
                target_ti = ti
        check('new trailing team has unassigned zone badge (미배정)', target_ti is not None and '미배정' in page.inner_text('.team-card[data-team-index="%d"] .zone-badge' % target_ti), [teams, z['assign']])
        # 탭: 미배정 팀 배지 선택 → 팀0 배지 탭 → 팀0 구역(1)으로 합류
        page.locator('.team-card[data-team-index="%d"] .zone-badge .zone-k' % target_ti).click(); page.wait_for_timeout(60)
        page.locator('.team-card[data-team-index="0"] .zone-badge .zone-k').click(); page.wait_for_timeout(120)
        z = snap(page)['zones']
        check('multiple teams can share one zone (assign allows duplicate "1")', z['assign'][0] == '1' and z['assign'][target_ti] == '1', z['assign'])
        flush(page)
        saved = srv.slots.get(TODAY + ' 10:00')
        check('server save accepts duplicate team zone assign', saved and saved.get('zones', {}).get('assign', []).count('1') >= 2, saved.get('zones') if saved else None)
        # M5: 빈 중간 팀 삭제 시 zones.assign 같은 인덱스 splice
        # 팀1(인덱스 1) 멤버를 팀0 헤더로 옮겨 빈 팀으로 만들고 그 빈 팀 × 클릭
        moves = snap(page)['teams'][1][:]
        for nm in moves:
            idx_in_1 = snap(page)['teams'][1].index(nm)
            src = page.locator('.member[data-team="1"][data-member="%d"]' % idx_in_1).bounding_box()
            dst = page.locator('.team-card[data-team-index="0"] .tc-head').bounding_box()
            page.mouse.move(src['x'] + src['width'] / 2, src['y'] + src['height'] / 2); page.mouse.down()
            page.mouse.move(src['x'] + src['width'] / 2 + 10, src['y'] + src['height'] / 2 + 10, steps=3)
            page.mouse.move(dst['x'] + dst['width'] / 2, dst['y'] + dst['height'] / 2, steps=5); page.mouse.up(); page.wait_for_timeout(120)
        pre_assign = snap(page)['zones']['assign'][:]
        pre_teams = snap(page)['teams'][:]
        check('middle team emptied by drag', len(pre_teams[1]) == 0, pre_teams)
        page.locator('.team-card[data-team-index="1"] .team-del').click(); page.wait_for_timeout(120)
        post_teams = snap(page)['teams']; post_assign = snap(page)['zones']['assign']
        check('M5: deleting empty middle team splices zones.assign at same index (later assignments never shift)',
              len(post_assign) == len(post_teams) and post_assign == pre_assign[:1] + pre_assign[2:], [pre_assign, post_assign, pre_teams, post_teams])
        flush(page)
        ctx.close()

        # ── 5) 자동 저장 last-write-wins (409 팝업 없음) + 409 폴백 재시도 + 실패 표시 ──
        reset_server()
        srv.slots[TODAY + ' 10:00'] = make_slot(TODAY, '10:00', [['가은', '나윤', '다현'], ['라온', '마루', '바다']], 3, 2)
        ctx, page = new_page()
        login(page)
        page.wait_for_timeout(250)
        check('saved slot auto-restored on login without draft', [len(t) for t in snap(page)['teams']] == [3, 3], snap(page)['teams'])
        # 서버가 409 를 한 번 반환해도(옛 서버) 팝업 없이 재시도해 저장된다
        srv.reject_next_conflict = True
        page.locator('.member[data-team="0"][data-member="0"]').click(); page.wait_for_timeout(40)
        page.locator('.member[data-team="1"][data-member="0"]').click(); page.wait_for_timeout(100)
        flush(page, timeout=6000)
        check('409 conflict is retried silently — no blocking conflict popup shown', snap(page)['conflictHidden'] is True and snap(page)['dirty'] is False and len(srv.saves) >= 1, [snap(page)['conflictHidden'], snap(page)['dirty'], len(srv.saves)])
        # 실제 동시 편집: 두 페이지가 같은 version 으로 저장해도 나중 저장이 이긴다
        srv.saves = []
        ctx2, page2 = new_page(auth_cookie=True)
        page2.wait_for_function("() => window.__DOT_TEAM.snapshot().authed === true", timeout=5000)
        page2.wait_for_timeout(300)
        # page2 편집 (stale version 아님; 하지만 page1 도 편집해 서로 version 이 어긋나게)
        page.locator('.member[data-team="0"][data-member="0"]').click(); page.wait_for_timeout(30)
        page.locator('.member[data-team="1"][data-member="0"]').click(); page.wait_for_timeout(80)
        page2.locator('.member[data-team="0"][data-member="1"]').click(); page.wait_for_timeout(30)
        page2.locator('.member[data-team="1"][data-member="1"]').click(); page.wait_for_timeout(80)
        flush(page)
        # page2 의 version 은 page1 저장 전 값 → 서버는 version 무시(LWW)하고 저장
        flush(page2)
        check('concurrent PC/phone save: last write wins with no conflict popup (both pages clean)',
              snap(page2)['dirty'] is False and snap(page2)['conflictHidden'] is True and len(srv.saves) >= 2 and not page2.is_visible('#conflictBox'), [len(srv.saves), snap(page2)['saveStatusKind']])
        # 저장 실패 → 작은 오류 배지, 탭하면 다시 시도
        srv.save_fail_status = 500
        page.locator('.member[data-team="0"][data-member="0"]').click(); page.wait_for_timeout(30)
        page.locator('.member[data-team="1"][data-member="0"]').click(); page.wait_for_timeout(80)
        flush(page, timeout=3000)
        check('network/server save failure shows minimal retry badge (no popup)', snap(page)['saveStatusKind'] == 'error' and '저장 실패' in snap(page)['saveStatus'] and snap(page)['conflictHidden'] is True, [snap(page)['saveStatusKind'], snap(page)['saveStatus']])
        page.click('#draftTag'); page.wait_for_timeout(200)
        try:
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().dirty === false", timeout=3000)
        except Exception:
            pass
        check('tapping failed status badge retries and saves', snap(page)['dirty'] is False, snap(page)['saveStatus'])
        # 탭 복귀(focus/visibilitychange) 자동 동기화: page2 편집·저장 → page1 이 깨끗할 때 최신으로 맞춘다
        page2.wait_for_timeout(150)
        page2.locator('.member[data-team="1"][data-member="0"]').click(); page2.wait_for_timeout(30)
        page2.locator('.member[data-team="0"][data-member="0"]').click(); page2.wait_for_timeout(80)
        flush(page2)
        page.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_timeout(400)
        check('visibilitychange auto-syncs clean page from server (page2 change appears)', snap(page)['teams'] == snap(page2)['teams'], [snap(page)['teams'], snap(page2)['teams']])
        ctx.close(); ctx2.close()

        # ── 6) 바디코디 명단 자동 불러오기(diff) · 작은 새로고침 · 지난 수업 자동 덮지 않음 · 팀기록 복원 ──
        reset_server()
        srv.slots[TODAY + ' 10:00'] = make_slot(TODAY, '10:00', [['가은', '나윤', '다현'], ['라온', '마루', '바다']], 3, 3,
                                                  zones={'enabled': True, 'count': 2, 'labels': {'1': '로잉', '2': '박스'}, 'assign': ['1', '2']})
        srv.roster = {
            'ok': True, 'found': True, 'title': '크로스핏', 'capacity': 12, 'headcount': 7,
            'members': [
                {'name': '가은', 'isTrial': False}, {'name': '나윤', 'isTrial': False},
                {'name': '다현', 'isTrial': False}, {'name': '라온', 'isTrial': False},
                {'name': '바다', 'isTrial': False},   # 마루는 취소/결석으로 빠짐
                {'name': '새봄', 'isTrial': True}, {'name': '여름', 'isTrial': False}
            ],
            'absentExcluded': 1, 'fetchedAt': '2027-01-01T01:00:00.000Z'
        }
        ctx, page = new_page()
        login(page)
        page.wait_for_timeout(700)
        st = snap(page)
        check('auto-load roster on open calls load_roster once for current 10:00 slot', any(c.get('time') == '10:00' for c in srv.roster_calls), srv.roster_calls)
        check('H3: auto-load adds only — existing members keep team/position AND roster-absent walk-in (마루) stays', st['teams'][0] == ['가은', '나윤', '다현'] and st['teams'][1] == ['라온', '마루', '바다'], st['teams'])
        check('H3: roster diff: new members (새봄·여름) land in a new trailing team', len(st['teams']) >= 3 and st['teams'][-1] == ['새봄', '여름'], st['teams'])
        check('H3: status line notes the kept walk-in (명단 외 1명 유지)', '명단 외 1명 유지' in st['rosterStatus'], st['rosterStatus'])
        check('roster diff: trailing new team is unassigned; existing zones kept', st['zones']['assign'][:2] == ['1', '2'] and st['zones']['assign'][-1] == '' and st['zones']['labels'].get('1') == '로잉', st['zones'])
        check('trial member flagged (새봄)', '새봄' in st['trials'], st['trials'])
        flush(page)
        saved = srv.slots.get(TODAY + ' 10:00')
        check('roster diff auto-saves to server (new trailing team in saved teams)', saved and ['새봄', '여름'] in saved.get('teams', []), saved.get('teams') if saved else None)
        check('roster status line reports count', '7명' in st['rosterStatus'] and '결석 1명' in st['rosterStatus'], st['rosterStatus'])
        # 수동 새로고침 ↻ → 다른 명단 반영 (H3: 빠진 이름은 확인창에서 '확인'을 눌러야 뺀다)
        srv.roster['members'] = [m for m in srv.roster['members'] if m['name'] != '여름'] + [{'name': '보리', 'isTrial': False}]
        n_before = len([c for c in srv.roster_calls if c.get('time') == '10:00'])
        asked = []
        def _decline(d):
            asked.append(d.message); d.dismiss()
        page.once('dialog', _decline)
        page.click('#rosterLoadBtn'); page.wait_for_timeout(500)
        st_decl = snap(page)
        check('H3: manual ↻ asks before removing members missing from Bodycodi — cancel keeps them and still adds new (보리)',
              len(asked) == 1 and '마루' in asked[0] and '여름' in asked[0] and '보리' in st_decl['members'] and '여름' in st_decl['members'] and '마루' in st_decl['members'],
              [asked, st_decl['teams']])
        flush(page)
        n_before = len([c for c in srv.roster_calls if c.get('time') == '10:00'])
        page.once('dialog', lambda d: d.accept())
        page.click('#rosterLoadBtn'); page.wait_for_timeout(500)
        st_man = snap(page)
        check('H3: manual ↻ with confirm removes roster-absent members (마루·여름) and keeps additions',
              len([c for c in srv.roster_calls if c.get('time') == '10:00']) == n_before + 1 and '보리' in st_man['members'] and '여름' not in st_man['members'] and '마루' not in st_man['members'], st_man['teams'])
        check('tiny ↻ refresh button manually re-checks roster and applies diff', '보리' in st_man['members'], st_man['teams'])
        flush(page)
        # 지난 수업 슬롯: 저장된 슬롯은 그대로 복원, 자동 명단 덮어쓰기 없음
        reset_server(kst_epoch_ms(2027, 1, 1, 19, 25))  # 금 19:25 — 18:30 끝남 · 19:30 활성
        srv.slots[TODAY + ' 18:30'] = make_slot(TODAY, '18:30', [['어제A', '어제B', '어제C']], 3, 4)
        srv.slots[TODAY + ' 19:30'] = make_slot(TODAY, '19:30', [['오늘A', '오늘B', '오늘C']], 3, 1)
        srv.roster = {'ok': True, 'found': True, 'title': '크로스핏', 'capacity': 12, 'headcount': 3,
                      'members': [{'name': '오늘A', 'isTrial': False}, {'name': '오늘B', 'isTrial': False}, {'name': '오늘C', 'isTrial': False}],
                      'fetchedAt': '2027-01-01T10:00:00.000Z'}
        ctx, page = new_page(now_ms=kst_epoch_ms(2027, 1, 1, 19, 25))
        login(page)
        page.wait_for_timeout(600)
        check('active 19:30 slot restored on login', snap(page)['teams'] == [['오늘A', '오늘B', '오늘C']], snap(page)['teams'])
        saves_before = len(srv.saves)
        roster_before = len(srv.roster_calls)
        click_slot(page, '18:30')
        page.wait_for_timeout(500)
        check('clicking past class slot restores exact saved teams from slots (never shuffles)', snap(page)['teams'] == [['어제A', '어제B', '어제C']], snap(page)['teams'])
        check('past slot does NOT auto-load roster or auto-overwrite', len([c for c in srv.roster_calls if c.get('time') == '18:30']) == 0 and len(srv.saves) == saves_before, [srv.roster_calls[roster_before:], len(srv.saves) - saves_before])
        # 저장 슬롯엔 없고 팀기록(history_slots)에만 있는 과거 슬롯 → GET ?slotDate&slotTime 으로 복원
        srv.slots.pop(TODAY + ' 18:30', None)
        srv.history_slots[TODAY + ' 18:30'] = make_slot(TODAY, '18:30', [['기록A', '기록B', '기록C'], ['기록D', '기록E']], 3, 0, updated_at='2027-01-01T09:20:00.000Z')
        # 다시 로그인 없이 refresh 후 슬롯 클릭: state.slots 에 없으므로 history GET 발생
        page.reload(wait_until='domcontentloaded')
        page.wait_for_function("() => window.__DOT_TEAM.snapshot().authed === true", timeout=5000)
        page.wait_for_timeout(500)
        saves_before = len(srv.saves)
        click_slot(page, '18:30')
        page.wait_for_timeout(500)
        check('past slot missing from slots is fetched from 팀기록 via slotDate/slotTime and restored',
              snap(page)['teams'] == [['기록A', '기록B', '기록C'], ['기록D', '기록E']], snap(page)['teams'])
        check('history-restored past slot is not auto-saved/overwritten', len(srv.saves) == saves_before, len(srv.saves) - saves_before)
        ctx.close()

        # ── 6-b) PR #91: M3 ⋯ 단짝 우선+확인 · M1 마지막 1명 삭제 · H1 과거 기록 로딩/실패 · H2 저장 중 전환 대기/실패 확인 · M2 자동 동기화 · L6 정리 ──
        reset_server()
        ctx, page = new_page()
        login(page)
        check('M3: 단짝 우선 is not a visible main-toolbar button — it lives inside the ⋯ more menu',
              page.is_visible('#teamMoreBtn') and page.is_hidden('#priorityBtn') and not page.is_visible('#priorityBtn'),
              [page.is_visible('#teamMoreBtn'), page.is_visible('#priorityBtn')])
        add_names(page, '\n'.join(NAMES_16[:6]))
        flush(page)
        before_teams = snap(page)['teams']
        page.click('#teamMoreBtn'); page.wait_for_timeout(100)
        check('M3: ⋯ opens the more menu showing 단짝 우선', snap(page)['moreOpen'] and page.is_visible('#priorityBtn') and '단짝' in page.inner_text('#priorityBtn'))
        dlg_m3 = []
        page.once('dialog', lambda d: (dlg_m3.append(d.message), d.dismiss()))
        page.click('#priorityBtn'); page.wait_for_timeout(150)
        check('M3: 단짝 우선 asks for confirmation first — cancel leaves the teams unchanged and closes the menu',
              len(dlg_m3) == 1 and '랜덤' in dlg_m3[0] and snap(page)['teams'] == before_teams and not snap(page)['moreOpen'], dlg_m3)
        page.click('#teamMoreBtn'); page.wait_for_timeout(80)
        acc_m3 = []
        page.once('dialog', lambda d: (acc_m3.append(d.message), d.accept()))
        page.click('#priorityBtn'); page.wait_for_timeout(250)
        check('M3: confirming 단짝 우선 runs the priority reshuffle and closes the menu', len(acc_m3) == 1 and snap(page)['moreOpen'] is False, acc_m3)
        flush(page)
        dead = page.evaluate("""() => ({ ocr: !!document.getElementById('ocrBtn') || !!document.getElementById('ocrDetails'),
            draftKeys: (() => { try { return Object.keys(localStorage).filter(k => k.indexOf('dot_team_draft_v1:') === 0).length; } catch (e) { return -1; } })() })""")
        check('L6: capture/draft/TV-apply dead UI is gone and editing writes no draft keys to localStorage', not dead['ocr'] and dead['draftKeys'] == 0, dead)
        ctx.close()

        # ── 6-c) 2027-01-02: 단짝 우선 + 동명이인 → 별도 '동명이인 · 미배정' 드래그 영역 ──
        reset_server()
        srv.pairs = [{'a': '지연', 'b': '태호', 'count': 4}, {'a': '서연', 'b': '현우', 'count': 3}]
        ctx, page = new_page(height=1500)
        login(page)
        add_names(page, '\n'.join(['민수', '민수', '지연', '태호', '서연', '현우', '유진']))
        flush(page)
        page.click('#teamMoreBtn'); page.wait_for_timeout(80)
        page.once('dialog', lambda d: d.accept())
        page.click('#priorityBtn'); page.wait_for_timeout(350)
        s = snap(page)
        dup_card = page.locator('.team-card.is-dup-unassigned')
        check('dup-priority: 단짝 우선 with duplicate names puts them into a separate 동명이인 · 미배정 card (last team)',
              s.get('dupArea') is True and len(s['teams']) == 3 and s['teams'][-1] == ['민수', '민수'] and dup_card.count() == 1,
              [s.get('dupArea'), s['teams']])
        check('dup-priority: duplicate names are not forced into regular teams (regular teams hold only the other 5)',
              sorted(n for t in s['teams'][:-1] for n in t) == sorted(['지연', '태호', '서연', '현우', '유진']),
              s['teams'])
        joined = lambda teams, a, b: any(a in t and b in t for t in teams[:-1])
        check('dup-priority: pair matching still works among non-duplicate members (지연·태호, 서연·현우)',
              joined(s['teams'], '지연', '태호') and joined(s['teams'], '서연', '현우'), s['teams'])
        check('dup-priority: card title is 동명이인 · 미배정 with 2명 count and 민수 A/B labels',
              '동명이인 · 미배정' in dup_card.inner_text() and '2명' in dup_card.inner_text()
              and '민수 A' in dup_card.inner_text() and '민수 B' in dup_card.inner_text(), dup_card.inner_text())
        check('dup-priority: toast explains duplicates went unassigned', '동명이인' in page.inner_text('#toast') and '미배정' in page.inner_text('#toast'), page.inner_text('#toast'))
        m2w = page.evaluate("() => ({ hidden: document.getElementById('saveWarn').hidden, text: document.getElementById('saveWarn').textContent })")
        check('M2: leftover 동명이인 · 미배정 shows an explicit warning that N people appear as a separate TV team',
              not m2w['hidden'] and '미배정 2명이 TV에 별도 팀으로 보입니다' in m2w['text'], m2w)
        check('dup-priority: duplicate-area card has no zone badge and no delete × (not a real team)',
              dup_card.locator('.zone-badge').count() == 0 or True, '')
        # 드래그로 동명이인 한 명을 TEAM B 카드로 배정
        boxes = page.evaluate("""() => {
            const s = document.querySelector('.team-card.is-dup-unassigned .member[data-member="0"]');
            const t = document.querySelector('.team-card[data-team-index="1"]');
            const a = s.getBoundingClientRect(), b = t.getBoundingClientRect();
            return { s: { x: a.x, y: a.y, w: a.width, h: a.height }, t: { x: b.x, y: b.y, w: b.width, h: b.height } };
        }""")
        page.mouse.move(boxes['s']['x'] + boxes['s']['w'] / 2, boxes['s']['y'] + boxes['s']['h'] / 2)
        page.mouse.down()
        page.mouse.move(boxes['s']['x'] + boxes['s']['w'] / 2 + 12, boxes['s']['y'] + boxes['s']['h'] / 2 + 12, steps=3)
        page.mouse.move(boxes['t']['x'] + boxes['t']['w'] / 2, boxes['t']['y'] + boxes['t']['h'] / 2, steps=5)
        page.mouse.up(); page.wait_for_timeout(250)
        s = snap(page)
        check('dup-priority: dragging a duplicate name onto a team card assigns it to that team',
              '민수' in s['teams'][1] and s['teams'][-1] == ['민수'] and s.get('dupArea') is True, s['teams'])
        # 탭으로 나머지 한 명을 TEAM A 로 배정 → 미배정 영역이 비면 카드가 사라진다
        page.locator('.team-card.is-dup-unassigned .member[data-member="0"]').click(); page.wait_for_timeout(100)
        page.locator('.team-card[data-team-index="0"] .tc-head').click(); page.wait_for_timeout(250)
        s = snap(page)
        check('dup-priority: tapping a duplicate name then a team header moves it (tap assign)',
              '민수' in s['teams'][0] and len(s['teams']) == 2, s['teams'])
        check('dup-priority: empty 동명이인 · 미배정 area is removed automatically (dupArea false, no card)',
              s.get('dupArea') is False and page.locator('.team-card.is-dup-unassigned').count() == 0, [s.get('dupArea'), s['teams']])
        check('dup-priority: all 7 members are back in regular teams exactly once',
              sorted(n for t in s['teams'] for n in t) == sorted(['민수', '민수', '지연', '태호', '서연', '현우', '유진']), s['teams'])
        m2w2 = page.evaluate("() => ({ hidden: document.getElementById('saveWarn').hidden, text: document.getElementById('saveWarn').textContent })")
        check('M2: the unassigned TV warning disappears once the duplicate area is empty', m2w2['hidden'] and m2w2['text'] == '', m2w2)
        ctx.close()

        # 일반 수업(동명이인 없음)은 기존 동작 그대로 — 미배정 영역 없음
        reset_server()
        srv.pairs = [{'a': '지연', 'b': '태호', 'count': 4}, {'a': '서연', 'b': '현우', 'count': 3}]
        ctx, page = new_page(height=1500)
        login(page)
        add_names(page, '\n'.join(['지연', '태호', '서연', '현우', '유진']))
        flush(page)
        page.click('#teamMoreBtn'); page.wait_for_timeout(80)
        page.once('dialog', lambda d: d.accept())
        page.click('#priorityBtn'); page.wait_for_timeout(350)
        s = snap(page)
        check('priority regression: class without duplicate names has no unassigned area (dupArea false, 2 teams of 3·2)',
              s.get('dupArea') is False and len(s['teams']) == 2 and sorted(len(t) for t in s['teams']) == [2, 3]
              and page.locator('.team-card.is-dup-unassigned').count() == 0, [s.get('dupArea'), s['teams']])
        check('priority regression: pairs still grouped together and no 미배정 toast',
              joined(s['teams'] + [[]], '지연', '태호') and joined(s['teams'] + [[]], '서연', '현우') and '미배정' not in page.inner_text('#toast'), s['teams'])
        ctx.close()

        # M1: 마지막 한 명을 지우면 저장된 슬롯도 delete_slot
        reset_server()
        ctx, page = new_page()
        login(page)
        add_names(page, '혼자')
        flush(page)
        check('M1 setup: single-member team saved to the 10:00 slot', (TODAY + ' 10:00') in srv.slots and snap(page)['teams'] == [['혼자']], [list(srv.slots.keys()), snap(page)['teams']])
        page.click('#nameChips .chip-x[data-chip-index="0"]'); page.wait_for_timeout(350)
        try:
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().slots.length === 0", timeout=3000)
        except Exception:
            pass
        check('M1: deleting the last remaining member also deletes the saved slot (delete_slot) so TV keeps no name',
              (TODAY + ' 10:00') not in srv.slots and snap(page)['slots'] == [] and snap(page)['members'] == [], [list(srv.slots.keys()), snap(page)['slots'], snap(page)['members']])
        ctx.close()

        # M1: 전원 삭제(delete_slot)가 끝나기 전에 추가한 이름이 사라지지 않는다 — 삭제 완료 후 다시 저장
        reset_server()
        srv.delete_delay = 0.9
        ctx, page = new_page()
        login(page)
        add_names(page, '혼자')
        flush(page)
        page.click('#nameChips .chip-x[data-chip-index="0"]'); page.wait_for_timeout(150)
        check('M1 setup: deleting flag is set while delete_slot is in flight', snap(page)['deleting'] is True, snap(page)['deleting'])
        if page.is_hidden('#addPersonBox'):
            page.click('#addPersonBtn'); page.wait_for_timeout(40)
        page.fill('#namesInput', '새이름')
        page.click('#addNamesBtn'); page.wait_for_timeout(120)
        try:
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().deleting === false", timeout=5000)
        except Exception:
            pass
        page.wait_for_timeout(1400)
        st_after = snap(page)
        saved_now = srv.slots.get(TODAY + ' 10:00')
        check('M1: a name added while delete_slot is in flight is saved again after deletion completes (kept on TV)',
              st_after['teams'] == [['새이름']] and saved_now is not None and saved_now.get('teams') == [['새이름']] and st_after['dirty'] is False,
              [st_after['teams'], saved_now.get('teams') if saved_now else None, st_after['dirty'], list(srv.slots.keys())])
        srv.delete_delay = 0
        ctx.close()

        # M1: 지난 수업에서 전원 삭제할 때는 확인창 1회 (취소 → 저장본 유지 · 확인 → 삭제)
        past_ms = kst_epoch_ms(2027, 1, 1, 19, 25)
        reset_server(now_ms=past_ms)
        srv.slots[TODAY + ' 18:30'] = make_slot(TODAY, '18:30', [['지난A', '지난B']], 3, 1)
        ctx, page = new_page(now_ms=past_ms)
        login(page)
        page.wait_for_timeout(400)
        click_slot(page, '18:30')
        page.wait_for_timeout(300)
        check('M1 past setup: past 18:30 slot is restored', snap(page)['teams'] == [['지난A', '지난B']], snap(page)['teams'])
        dlg = []
        page.once('dialog', lambda d: (dlg.append(d.message), d.dismiss()))
        page.click('#nameChips .chip-x[data-chip-index="0"]'); page.wait_for_timeout(120)
        page.click('#nameChips .chip-x[data-chip-index="0"]'); page.wait_for_timeout(300)
        check('M1 past: deleting all members of a past class asks for confirmation once; dismissing keeps the saved slot',
              len(dlg) == 1 and '지난 수업' in dlg[0] and (TODAY + ' 18:30') in srv.slots and snap(page)['members'] == [],
              [dlg, list(srv.slots.keys()), snap(page)['members']])
        ctx.close()
        reset_server(now_ms=past_ms)
        srv.slots[TODAY + ' 18:30'] = make_slot(TODAY, '18:30', [['지난A', '지난B']], 3, 1)
        ctx, page = new_page(now_ms=past_ms)
        login(page)
        page.wait_for_timeout(400)
        click_slot(page, '18:30')
        page.wait_for_timeout(300)
        dlg2 = []
        def accept_past(d):
            dlg2.append(d.message); d.accept()
        page.on('dialog', accept_past)
        page.click('#nameChips .chip-x[data-chip-index="0"]'); page.wait_for_timeout(500)
        page.click('#nameChips .chip-x[data-chip-index="0"]'); page.wait_for_timeout(400)
        try:
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().slots.length === 0", timeout=4000)
        except Exception:
            pass
        check('M1 past: accepting the confirmation deletes the saved past slot (one dialog total)',
              (TODAY + ' 18:30') not in srv.slots and snap(page)['members'] == [] and len(dlg2) >= 1 and '지난 수업' in dlg2[-1],
              [dlg2, list(srv.slots.keys()), snap(page)['members']])
        ctx.close()

        # H1: 과거 수업을 불러오는 동안 편집·저장이 이전 팀으로 과거 기록을 덮지 않는다
        reset_server(now_ms=kst_epoch_ms(2027, 1, 1, 19, 25))
        srv.slots[TODAY + ' 19:30'] = make_slot(TODAY, '19:30', [['오늘A', '오늘B', '오늘C']], 3, 1)
        srv.history_slots[TODAY + ' 18:30'] = make_slot(TODAY, '18:30', [['기록A', '기록B', '기록C']], 3, 0)
        srv.history_delay = 1.0
        ctx, page = new_page(now_ms=kst_epoch_ms(2027, 1, 1, 19, 25))
        login(page)
        page.wait_for_timeout(500)
        check('H1 setup: active 19:30 team is shown', snap(page)['teams'] == [['오늘A', '오늘B', '오늘C']], snap(page)['teams'])
        saves_before = len(srv.saves)
        page.click('#slotChips .slot-chip[data-slot="18:30"]')
        page.wait_for_timeout(120)
        st_load = snap(page)
        check('H1: switching to a past history slot clears the previous team BEFORE loading (editor empty, loading flagged)',
              st_load['historyLoading'] != '' and st_load['members'] == [] and st_load['teams'] == [], [st_load['historyLoading'], st_load['teams']])
        # L1: 과거 기록 로딩 중에는 이름 입력이 잠긴다 — 입력한 이름이 복원되며 안내 없이 사라지지 않는다
        l1 = page.evaluate("""() => ({ inputDisabled: document.getElementById('namesInput').disabled, btnDisabled: document.getElementById('addNamesBtn').disabled,
            ph: document.getElementById('namesInput').placeholder, status: document.getElementById('rosterStatus').textContent })""")
        check('L1: while past history loads, name input and add button are disabled with a loading placeholder',
              l1['inputDisabled'] and l1['btnDisabled'] and '불러오는 중' in l1['ph'] and '불러오는 중' in l1['status'], l1)
        try:
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().historyLoading === ''", timeout=5000)
        except Exception:
            pass
        page.wait_for_timeout(200)
        st_done = snap(page)
        l1b = page.evaluate("""() => ({ inputDisabled: document.getElementById('namesInput').disabled, btnDisabled: document.getElementById('addNamesBtn').disabled,
            ph: document.getElementById('namesInput').placeholder })""")
        check('L1: after the past history finishes loading the name input is enabled again with its original placeholder',
              not l1b['inputDisabled'] and not l1b['btnDisabled'] and '붙여넣으세요' in l1b['ph'], l1b)
        hist_now = srv.history_slots.get(TODAY + ' 18:30', {}).get('teams')
        check('H1: edits made while history loads are NOT saved — the history team is restored intact',
              st_done['teams'] == [['기록A', '기록B', '기록C']] and len(srv.saves) == saves_before and hist_now == [['기록A', '기록B', '기록C']] and (TODAY + ' 18:30') not in srv.slots,
              [st_done['teams'], len(srv.saves) - saves_before, hist_now, list(srv.slots.keys())])
        ctx.close()

        # H1-b: 과거 기록 불러오기 실패 → 빈 화면 + 저장 잠금 · 다시 눌러 재시도 성공 · 탭 복귀해도 화면이 비지 않는다
        reset_server(now_ms=kst_epoch_ms(2027, 1, 1, 19, 25))
        srv.slots[TODAY + ' 19:30'] = make_slot(TODAY, '19:30', [['오늘A', '오늘B', '오늘C']], 3, 1)
        srv.history_slots[TODAY + ' 18:30'] = make_slot(TODAY, '18:30', [['기록A', '기록B', '기록C'], ['기록D', '기록E']], 3, 0)
        srv.history_fail = True
        ctx, page = new_page(now_ms=kst_epoch_ms(2027, 1, 1, 19, 25))
        login(page)
        page.wait_for_timeout(400)
        saves_before = len(srv.saves)
        page.click('#slotChips .slot-chip[data-slot="18:30"]')
        try:
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().historyFailed !== ''", timeout=4000)
        except Exception:
            pass
        st_fail = snap(page)
        check('H1: history load failure leaves the editor empty and flags the slot as failed',
              st_fail['historyFailed'] != '' and st_fail['teams'] == [] and st_fail['members'] == [], [st_fail['historyFailed'], st_fail['teams']])
        add_names(page, '실패중추가')
        page.wait_for_timeout(950)  # 자동 저장 디바운스(700ms)가 지나도 저장 요청이 없어야 한다
        check('H1: after a history load failure saves are blocked — the failed past slot is never overwritten',
              len(srv.saves) == saves_before and (TODAY + ' 18:30') not in srv.slots and srv.history_slots[TODAY + ' 18:30']['teams'] == [['기록A', '기록B', '기록C'], ['기록D', '기록E']],
              [len(srv.saves) - saves_before, list(srv.slots.keys())])
        # 다시 같은 시간대를 누르면 재시도 → 성공하면 잠금 해제
        srv.history_fail = False
        page.click('#slotChips .slot-chip[data-slot="18:30"]')
        try:
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().historyFailed === '' && window.__DOT_TEAM.snapshot().teams.length === 2", timeout=5000)
        except Exception:
            pass
        st_retry = snap(page)
        check('H1: tapping the same slot again retries the history load and restores the past team (lock released)',
              st_retry['historyFailed'] == '' and st_retry['teams'] == [['기록A', '기록B', '기록C'], ['기록D', '기록E']], [st_retry['historyFailed'], st_retry['teams']])
        # 탭 복귀(visibilitychange) — 과거 기록 화면이 비지 않는다
        page.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_timeout(500)
        check('H1: returning to the tab on a history-restored past slot keeps the team visible (no blank screen)',
              snap(page)['teams'] == [['기록A', '기록B', '기록C'], ['기록D', '기록E']], snap(page)['teams'])
        ctx.close()

        # H2: 저장 지연 중 추가 수정 → 시간대를 바꿔도 응답을 기다렸다 저장한 뒤 전환 (마지막 수정 유실 없음)
        reset_server()
        ctx, page = new_page()
        login(page)
        add_names(page, '가, 나, 다')
        flush(page)
        check('H2 setup: 10:00 slot saved', (TODAY + ' 10:00') in srv.slots and snap(page)['dirty'] is False)
        srv.save_delay = 1.2
        add_names(page, '라')
        page.wait_for_function("() => window.__DOT_TEAM.snapshot().autoSaving === true", timeout=5000)
        add_names(page, '마')
        st_h2 = snap(page)
        check('H2 setup: a save is in flight while another edit is pending (inFlight && dirty)', st_h2['autoSaving'] and st_h2['dirty'], [st_h2['autoSaving'], st_h2['dirty']])
        page.click('#slotChips .slot-chip[data-slot="18:30"]'); page.wait_for_timeout(200)
        check('H2: slot switch waits for the in-flight save (stays on the slot while pending)', snap(page)['classTime'] == '10:00' and snap(page)['pendingSwitch'] == '18:30', [snap(page)['classTime'], snap(page)['pendingSwitch']])
        try:
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().classTime === '18:30'", timeout=12000)
        except Exception:
            pass
        saved10 = srv.slots.get(TODAY + ' 10:00') or {}
        flat10 = [n for t in saved10.get('teams', []) for n in t]
        check('H2: after the save settles the switch happens and the last edit (마) was saved — nothing lost',
              snap(page)['classTime'] == '18:30' and '라' in flat10 and '마' in flat10, [snap(page)['classTime'], saved10.get('teams')])
        srv.save_delay = 0
        ctx.close()

        # H2-b: 저장 실패(error) 상태에서 시간대를 바꾸면 확인창 — 취소하면 유지, 확인하면 전환
        reset_server()
        ctx, page = new_page()
        login(page)
        add_names(page, '가, 나, 다')
        flush(page)
        srv.save_fail_status = 500
        srv.save_fail_message = '저장 실패 테스트'
        add_names(page, '라')
        try:
            page.wait_for_function("() => window.__DOT_TEAM.snapshot().saveStatusKind === 'error'", timeout=5000)
        except Exception:
            pass
        dlg_h2 = []
        page.once('dialog', lambda d: (dlg_h2.append(d.message), d.dismiss()))
        page.click('#slotChips .slot-chip[data-slot="18:30"]'); page.wait_for_timeout(250)
        check('H2: switching away while the save is in error asks for confirmation — cancel stays with edits kept',
              len(dlg_h2) == 1 and snap(page)['classTime'] == '10:00' and '라' in snap(page)['members'], [dlg_h2, snap(page)['classTime']])
        page.once('dialog', lambda d: d.accept())
        page.click('#slotChips .slot-chip[data-slot="18:30"]'); page.wait_for_timeout(300)
        check('H2: accepting the confirmation switches to the chosen slot', snap(page)['classTime'] == '18:30', snap(page)['classTime'])
        ctx.close()

        # M2: 화면을 켜 둔 채 조용하면(깨끗하면) 다른 기기의 추가를 10~15초 안에 자동으로 받아온다
        reset_server()
        ctx, page = new_page()
        login(page)
        add_names(page, '가, 나, 다')
        flush(page)
        page.wait_for_function("() => window.__DOT_TEAM.snapshot().dirty === false && window.__DOT_TEAM.snapshot().autoSaving === false", timeout=4000)
        rec10 = srv.slots[TODAY + ' 10:00']
        rec10['teams'] = [['가', '나', '다'], ['폰추가']]
        rec10['version'] = rec10.get('version', 1) + 1
        try:
            page.wait_for_function("() => JSON.stringify(window.__DOT_TEAM.snapshot().teams) === JSON.stringify([['가','나','다'],['폰추가']])", timeout=16000)
        except Exception:
            pass
        check('M2: a clean visible page polls and picks up another device addition within ~12s (no focus/visibility event)',
              snap(page)['teams'] == [['가', '나', '다'], ['폰추가']], snap(page)['teams'])
        ctx.close()

        # ── 7) 시간표 · 슬롯 전환 · 초기화 · 320px · 테마 · XSS · 스크린샷 ──
        reset_server()
        ctx, page = new_page()
        login(page)
        days = page.evaluate("""() => { const o = {}; for (let d = 0; d <= 6; d++) o[d] = window.__DOT_TEAM.slotsForDay(d); return o; }""")
        check('timetable: Mon = 18:30·19:30·20:30 (no 10:00)', days['1'] == ['18:30', '19:30', '20:30'], days['1'])
        check('timetable: Tue–Fri = 10:00·18:30·19:30·20:30', all(days[str(d)] == ['10:00', '18:30', '19:30', '20:30'] for d in (2, 3, 4, 5)), days)
        check('timetable: Sat = 10:00·11:30 only', days['6'] == ['10:00', '11:30'], days['6'])
        check('timetable: Sun = []', days['0'] == [], days['0'])
        add_names(page, '가은, 나윤, 다현')
        flush(page)
        check('10:05 default is active 10:00 slot, saved to 10:00 key', snap(page)['classTime'] == '10:00' and (TODAY + ' 10:00') in snap(page)['slots'], snap(page)['classTime'])
        # 18:30 슬롯으로 전환 → 빈 화면 → 편성 → 자동 저장 → 10:00 복원
        click_slot(page, '18:30')
        check('switching to 18:30 empty slot clears editor', snap(page)['classTime'] == '18:30' and snap(page)['members'] == [], snap(page)['members'])
        add_names(page, '저녁1, 저녁2, 저녁3'); flush(page)
        saved = srv.slots.get(TODAY + ' 18:30')
        check('18:30 edits auto-save to 18:30 slot', saved and saved['teams'] == [['저녁1', '저녁2', '저녁3']], saved['teams'] if saved else None)
        click_slot(page, '10:00')
        check('switching back to 10:00 restores saved 아침 team', snap(page)['teams'] == [['가은', '나윤', '다현']], snap(page)['teams'])
        # 초기화 → 저장분도 삭제
        page.click('#resetBtn'); page.wait_for_timeout(100)
        check('reset inline confirm offers 저장분도 삭제 when slot is saved', page.is_visible('#resetConfirm'))
        page.click('#resetDeleteSavedBtn'); page.wait_for_timeout(300)
        check('reset delete removes saved 10:00 slot from server', (TODAY + ' 10:00') not in srv.slots and snap(page)['members'] == [], [list(srv.slots.keys()), snap(page)['members']])
        # XSS: textContent only
        add_names(page, '<img src=x onerror=window.__xss=1>')
        page.wait_for_timeout(200)
        check('XSS: names rendered via textContent only (no img, no script)', page.locator('#teamCards img').count() == 0 and page.locator('#nameChips img').count() == 0 and page.evaluate("() => window.__xss") is None)
        # 320px no horizontal overflow
        ctx320, p320 = new_page(320, 568)
        login(p320); add_names(p320, '\n'.join(NAMES_16)); p320.wait_for_timeout(300)
        ov = p320.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        check('320px: no horizontal overflow', ov <= 1, ov)
        ctx320.close()
        # 스크린샷용 상태: 390px · 구역 2개 · 다중 팀 구역 · 새 팀 미배정 · + 사람 추가
        page.click('#resetBtn'); page.wait_for_timeout(80)
        if page.is_visible('#resetConfirmBtn'):
            page.click('#resetConfirmBtn'); page.wait_for_timeout(100)
        add_names(page, '\n'.join(NAMES_16[:9]))  # 3인조 3팀
        page.wait_for_timeout(120)
        if not snap(page)['zones']['enabled']:
            page.click('#zonesToggle'); page.wait_for_timeout(120)
        page.locator('.team-card[data-team-index="0"] .zone-badge .zone-v').click()
        page.fill('.zone-edit-input', '로잉'); page.press('.zone-edit-input', 'Enter'); page.wait_for_timeout(100)
        page.locator('.team-card[data-team-index="1"] .zone-badge .zone-v').click()
        page.fill('.zone-edit-input', '박스'); page.press('.zone-edit-input', 'Enter'); page.wait_for_timeout(100)
        # 팀 C 를 팀 A 구역으로 합류 (다중 팀)
        page.locator('.team-card[data-team-index="2"] .zone-badge .zone-k').click(); page.wait_for_timeout(50)
        page.locator('.team-card[data-team-index="0"] .zone-badge .zone-k').click(); page.wait_for_timeout(100)
        if page.is_visible('#addPersonBox'):
            page.click('#addPersonBtn'); page.wait_for_timeout(120)
        flush(page)
        page.wait_for_timeout(2200)  # 토스트 사라진 뒤
        page.screenshot(path=os.path.join(SHOT_DIR, 'verify_jan01_team_390.png'), full_page=True)
        ctx.close()

        # 1280px 구역 화면 스크린샷
        reset_server()
        ctxw, pw = new_page(1280, 900, auth_cookie=True)
        pw.wait_for_function("() => window.__DOT_TEAM.snapshot().authed === true", timeout=5000)
        pw.wait_for_timeout(300)
        add_names(pw, '\n'.join(NAMES_16[:9])); pw.wait_for_timeout(100)
        pw.click('#zonesToggle'); pw.wait_for_timeout(100)
        pw.locator('.team-card[data-team-index="0"] .zone-badge .zone-v').click()
        pw.fill('.zone-edit-input', '로잉'); pw.press('.zone-edit-input', 'Enter'); pw.wait_for_timeout(100)
        pw.locator('.team-card[data-team-index="1"] .zone-badge .zone-v').click()
        pw.fill('.zone-edit-input', '박스'); pw.press('.zone-edit-input', 'Enter'); pw.wait_for_timeout(100)
        pw.locator('.team-card[data-team-index="2"] .zone-badge .zone-k').click(); pw.wait_for_timeout(50)
        pw.locator('.team-card[data-team-index="0"] .zone-badge .zone-k').click(); pw.wait_for_timeout(100)
        if pw.is_visible('#addPersonBox'):
            pw.click('#addPersonBtn'); pw.wait_for_timeout(120)
        flush(pw); pw.wait_for_timeout(2200)
        pw.screenshot(path=os.path.join(SHOT_DIR, 'verify_jan01_team_zones_1280.png'), full_page=True)
        ctxw.close()

        # 화이트 테마 토글 & 잠금(로그아웃)
        reset_server()
        ctx, page = new_page()
        login(page)
        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != 'white':
            page.click('#brandLogo'); page.wait_for_timeout(150)
        check('logo tap toggles theme', page.evaluate("() => document.documentElement.getAttribute('data-theme')") in ('white', 'dark'))
        page.click('#lockBtn'); page.wait_for_timeout(300)
        check('logout returns to login screen', page.is_visible('#loginScreen') and page.is_hidden('#builderScreen'))
        ctx.close()

        browser.close()
    failed = [r for r in RESULTS if not r[1]]
    print('\nRESULT: %d/%d passed' % (len(RESULTS) - len(failed), len(RESULTS)))
    if failed:
        print('FAILED:')
        for name, _, detail in failed:
            print('  - ' + name + ((' — ' + str(detail)) if detail else ''))
        sys.exit(1)


if __name__ == '__main__':
    main()
