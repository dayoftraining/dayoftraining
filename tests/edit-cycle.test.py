#!/usr/bin/env python3
"""/edit '월간 보기' 주기화 보기 탭 통합 테스트 (Playwright + 로컬 목 API)

    python3 tests/edit-cycle.test.py

실제 운영 시트/쓰기 API 는 부르지 않는다. 오늘(KST)을 기준으로 앞뒤 40주치 합성 WOD를 만들어
목 /api/wod · /api/wod-edit 로만 제공한다.
  · 3번째 탭 '월간 보기' (스페셜 1줄 배지) · 월~토 6열(일요일 제외) · 기본 4주(월간) / 8주 토글 · 기간 기억(localStorage)
  · PC 가로폭 확장(월간 보기 탭에서만, 기존 정규 WOD 탭은 1060px 그대로) · 1440px 컨테이너·셀 폭
  · 4주 셀 가독성(제목 3줄·본문 5줄 클램프·넓은 패딩/폰트) vs 8주 콤팩트(제목 2줄·본문 3줄)
  · 320/390/820/1024/1366/1440/1920px 가로 넘침 없음
  · 이전/오늘/다음 이동, 이번 주·오늘 강조, 3~4월 미연동 안내
  · 수업 종류별 일수 칩 · 주요 동작 TOP 막대(movements.js buildOccurrenceIndex 재사용) · 칩/막대 클릭 강조
  · 동작 검색(정규화: Deadlift→DL) + 지우기 · 칩+검색 AND 조합 · 매칭 키워드 하이라이트
  · 스페셜: 정규 WOD와 겹치는 날·스페셜만 있는 날 모두 1줄 배지(+ 스페셜 · 제목) · 배지 클릭→스페셜 클래스 탭,
    셀 본문 클릭→정규 WOD 탭 · 스페셜 칩은 실제 스페셜 보유 일수 전체 집계/강조 · 버튼 중첩 없음
  · 날짜 클릭 → 정규 WOD 탭 + loadDate(date) · 빈 칸 클릭도 이동
  · 저장 직후 로컬 오버라이드로 캐시 범위에 즉시 반영 · 새로고침은 fresh 로 CDN 캐시 우회
  · 로딩/오류/빈 기간 · 모바일(<820px) 주별 세로 카드 · 다크/화이트 테마 · 금색/샴페인 미사용
"""
import json
import os
import re
import sys
import threading
import time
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
EMPTY_OFFSETS_SET = set()   # DAYS 만든 뒤 iso 날짜로 채운다 (아래)

# 합성 WOD — ANCHOR0 기준 -16주 ~ +40주, 월~토(일요일 없음)
DAYS = {}
# 합성 스페셜 클래스 — 정규 WOD와 겹치는 날 2개 + 정규 WOD 없이 스페셜만 있는 날 1개
# (검색 테스트의 동작 키워드와 겹치지 않는 문구만 쓴다)
SPECIALS = {}
SP_OVERLAP1 = ''
SP_ONLY = ''
SP_OVERLAP2 = ''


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
            return ct, '하체 Squat 집중', '1. 12 DB Thruster\n2. 30 WBS\n3. 10 MB Over Shoulder\n4. 12 T2B\n5. 10 Single DB Press'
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
for _off in EMPTY_OFFSETS:
    EMPTY_OFFSETS_SET.add((ANCHOR0 + timedelta(days=_off)).isoformat())


def first_line(body):
    for raw in str(body or '').split('\n'):
        t = raw.strip()
        if t:
            return t
    return ''


def day_summary(d, with_body, src, sp=None):
    x = src.get(d)
    if not x:
        # 정규 WOD 없이 스페셜만 있는 날
        if not sp:
            return None
        out = {'ok': True, 'date': d, 'classType': '', 'title': '', 'holiday': False, 'special': True,
               'specialTitle': sp['title'], 'specialInfo': {'title': sp['title'], 'hasBody': bool(str(sp.get('body') or '').strip())},
               'hasBody': False, 'preview': sp['title']}
        if with_body:
            out['body'] = ''
            if str(sp.get('body') or '').strip():
                out['specialBody'] = sp['body']
        return out
    out = {
        'ok': True, 'date': d, 'classType': x['classType'], 'title': x['title'],
        'holiday': x['classType'] == '휴강', 'special': False, 'specialTitle': '',
        'hasBody': bool(str(x['body']).strip()), 'preview': first_line(x['body']) or x['title'],
        **({'body': x['body']} if with_body else {}),
    }
    if sp:
        out['special'] = True
        out['specialTitle'] = sp['title']
        out['specialInfo'] = {'title': sp['title'], 'hasBody': bool(str(sp.get('body') or '').strip())}
        if not out['preview']:
            out['preview'] = sp['title']
        if with_body and str(sp.get('body') or '').strip():
            out['specialBody'] = sp['body']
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
        action = str((p or {}).get('action') or '').strip().lower()
        if action == 'login':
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
            if 'from' in q:
                frm, to = q['from'][0], q['to'][0]
                bodies = (q.get('bodies') or [''])[0] in ('1', 'true')
                src = DAYS
                if self.server.stale_ranges and 'fresh' not in q:
                    src = self.server.snapshot or DAYS   # CDN 캐시에 옛 데이터가 남은 상황
                if self.server.empty_ranges:
                    src = {}
                days = {}
                sp_map = {} if (self.server.hide_specials or self.server.empty_ranges) else SPECIALS
                for d in sorted(set(src) | set(sp_map)):
                    if frm <= d <= to:
                        sp = None
                        if not self.server.hide_specials and not self.server.empty_ranges:
                            sp = self.server.specials.get(d) or SPECIALS.get(d)
                        summary = day_summary(d, bodies, src, sp)
                        if summary:
                            days[d] = summary
                return self._json(200, {'ok': True, 'source': 'mock', 'from': frm, 'to': to, 'count': len(days), 'days': days})
            d = (q.get('date') or [''])[0]
            if d not in DAYS:
                return self._json(404, {'ok': False, 'error': 'no_wod', 'date': d})
            x = DAYS[d]
            return self._json(200, {'ok': True, 'date': d, 'classType': x['classType'], 'title': x['title'], 'body': x['body'],
                                    'lines': [], 'updatedAt': None, 'special': None})
        if u.path == '/api/wod-edit':
            if not self._wod_edit_auth():
                return self._json(401, {'ok': False, 'error': 'unauthorized'})
            if (q.get('kind') or [''])[0] == 'rules':
                if self.server.rules_get_delay:
                    time.sleep(self.server.rules_get_delay)   # M5: 목록이 늦게 도착하는 시나리오
                if self.server.rules_bad_payload:
                    return self._json(200, {'ok': True})    # M2: rules 배열 없는 잘못된 응답
                return self._json(200, {'ok': True, 'kind': 'rules', 'tab': '표기 규칙', 'exists': True,
                                        'count': len(self.server.rules), 'rules': self.server.rules})
            d = (q.get('date') or [''])[0]
            dly = self.server.get_delays.get(d, 0)
            if dly:
                time.sleep(dly)   # B1: 늦게 도착하는 응답 시나리오
            if (q.get('kind') or [''])[0] == 'special':
                sp = self.server.specials.get(d) or SPECIALS.get(d)
                if sp:
                    return self._json(200, {'ok': True, 'kind': 'special', 'date': d, 'tab': '스페셜 클래스', 'exists': True,
                                            'row': 20, 'title': sp['title'], 'body': sp['body'], 'cleared': False, 'updatedAt': None})
                return self._json(200, {'ok': True, 'kind': 'special', 'date': d, 'tab': '스페셜 클래스', 'exists': False,
                                        'row': None, 'title': '', 'body': '', 'cleared': False, 'updatedAt': None})
            if d not in DAYS:
                return self._json(404, {'ok': False, 'error': 'no_wod', 'message': d + ' 에는 등록된 WOD가 없어요.'})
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
        p = json.loads(raw.decode('utf-8')) if raw else {}
        handled = self._cookie_auth_action(p)
        if handled is not None:
            return handled
        if not self._wod_edit_auth():
            return self._json(401, {'ok': False, 'error': 'unauthorized'})
        if p.get('kind') == 'rule' or p.get('action') in ('save_rule', 'delete_rule'):
            self.server.rule_payloads.append(dict(p))
            act = p.get('action') or ''
            if act == 'delete_rule':
                rid = p.get('id') or ''
                row = None
                for r in self.server.rules:
                    if r.get('id') == rid:
                        row = r
                        break
                if row is None:
                    return self._json(404, {'ok': False, 'error': 'not_found', 'message': '이미 삭제된 규칙입니다. 목록을 새로 불러와 주세요.'})
                if p.get('updatedAt') and p.get('updatedAt') != row.get('updatedAt'):
                    return self._json(409, {'ok': False, 'error': 'conflict', 'message': '다른 기기에서 먼저 바뀐 규칙입니다. 목록을 새로 불러온 뒤 다시 시도해 주세요.'})
                before = len(self.server.rules)
                self.server.rules = [r for r in self.server.rules if r.get('id') != rid]
                self.server.rule_deleted.append(rid)
                return self._json(200, {'ok': True, 'kind': 'rules', 'tab': '표기 규칙', 'deleted': rid,
                                        'removed': before - len(self.server.rules), 'count': len(self.server.rules),
                                        'rules': self.server.rules})
            rid = (p.get('id') or '').strip()
            is_builtin = rid.startswith('builtin:')
            row = None
            for r in self.server.rules:
                if rid and r.get('id') == rid:
                    row = r
                    break
            # M1: 존재하지 않는 custom id 수정/토글 → not_found (삭제된 규칙이 다시 생기지 않는다)
            if rid and not is_builtin and row is None:
                return self._json(404, {'ok': False, 'error': 'not_found', 'message': '표기 규칙을 찾을 수 없습니다. 목록을 새로 불러와 주세요.'})
            # M1: updatedAt 충돌 → 409
            if row is not None and p.get('updatedAt') and p.get('updatedAt') != row.get('updatedAt'):
                return self._json(409, {'ok': False, 'error': 'conflict', 'message': '다른 기기에서 먼저 바뀐 규칙입니다. 목록을 새로 불러온 뒤 다시 시도해 주세요.'})
            has_from = bool((p.get('from') or '').strip())
            has_to = bool((p.get('to') or '').strip())
            toggle_only = row is not None and not is_builtin and not has_from and not has_to
            if not is_builtin and not toggle_only:
                frm = (p.get('from') or '').strip()
                to = (p.get('to') or '').strip()
                if not frm:
                    return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'from', 'message': '바꿀 표기(from)를 입력해 주세요.'})
                if not to:
                    return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'to', 'message': '바뀔 표기(to)를 입력해 주세요.'})
                if frm == to:
                    return self._json(400, {'ok': False, 'error': 'bad_request', 'field': 'to', 'message': '바꿀 표기와 바뀔 표기가 같습니다.'})
            if not rid:
                # M3: 같은 from(정규화)이 있으면 새 행 대신 그 행을 갱신
                frm_key = (p.get('from') or '').strip().replace(' ', ' ').lower()
                for r in self.server.rules:
                    if str(r.get('id', '')).startswith('custom:') and (r.get('from') or '').strip().lower() == frm_key:
                        row = r
                        rid = r['id']
                        toggle_only = False
                        break
            if not rid:
                rid = 'custom:t%d' % (len(self.server.rule_seq) + 1)
                self.server.rule_seq.append(rid)
            if row is None:
                row = {'id': rid, 'from': '', 'to': '', 'enabled': True, 'note': '', 'updatedAt': ''}
                self.server.rules.append(row)
            if not is_builtin and not toggle_only:
                row['from'] = (p.get('from') or '').strip()
                row['to'] = (p.get('to') or '').strip()
            if 'enabled' in p:
                row['enabled'] = bool(p.get('enabled'))
            if 'note' in p:
                row['note'] = (p.get('note') or '').strip()
            self.server.rule_clock[0] += 1
            n = self.server.rule_clock[0]
            row['updatedAt'] = '2026-12-28T08:%02d:%02d.000Z' % (n // 60, n % 60)
            self.server.rule_saved.append({'id': rid, 'enabled': row['enabled'], 'from': row.get('from'), 'to': row.get('to'), 'note': row.get('note')})
            return self._json(200, {'ok': True, 'kind': 'rules', 'tab': '표기 규칙', 'saved': row,
                                    'count': len(self.server.rules), 'rules': self.server.rules})
        d = p.get('date')
        if p.get('kind') == 'special':
            dly = self.server.post_delays.get(d, 0)
            if dly:
                time.sleep(dly)   # B1: 저장 응답이 늦게 도착하는 시나리오
            t, b = p.get('title') or '', p.get('body') or ''
            cleared = not t and not b
            if cleared:
                self.server.specials.pop(d, None)
            else:
                self.server.specials[d] = {'title': t, 'body': b}
            self.server.special_saved.append(d)
            return self._json(200, {'ok': True, 'kind': 'special', 'date': d, 'tab': '스페셜 클래스', 'exists': not cleared,
                                    'row': 20 if not cleared else None, 'title': t, 'body': b, 'cleared': cleared,
                                    'updatedAt': '2026-12-27T08:00:00.000Z'})
        dly = self.server.post_delays.get(d, 0)
        if dly:
            time.sleep(dly)   # B1: 저장 응답이 늦게 도착하는 시나리오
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
                 '.css': 'text/css; charset=utf-8',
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
    """수업 종류별 일수 — '스페셜'은 정규 WOD와 겹치는 날까지 스페셜 보유 일수 전체"""
    src = src if src is not None else DAYS
    counts = {'스트렝스': 0, '컨디셔닝': 0, '하이브리드': 0, '스페셜': 0, '휴강': 0}
    for ds in range_dates(frm, to):
        x = src.get(ds)
        if x and x['classType'] != '스페셜':
            counts[x['classType']] = counts.get(x['classType'], 0) + 1
        if SPECIALS.get(ds):
            counts['스페셜'] += 1
    return counts


def expected_dates_by_type(t, frm, to, src=None):
    src = src if src is not None else DAYS
    if t == '스페셜':
        return sorted(ds for ds in range_dates(frm, to)
                      if SPECIALS.get(ds) or (src.get(ds) and src[ds]['classType'] == '스페셜'))
    return sorted(ds for ds in range_dates(frm, to) if src.get(ds) and src[ds]['classType'] == t)


def expected_dates_by_text(q, frm, to, src=None):
    """검색어 매칭 기대값 — 합성 데이터는 'Deadlift'(→DL 정규화) 와 'Squat' 만 쓰므로 그대로 부분검색 (스페셜 제목·본문 포함)"""
    src = src if src is not None else DAYS
    out = []
    for ds in range_dates(frm, to):
        x = src.get(ds)
        sp = SPECIALS.get(ds)
        if not x and not sp:
            continue
        hay = ''
        if x:
            hay += x['title'] + '\n' + x['body']
        if sp:
            hay += '\n' + sp['title'] + '\n' + sp.get('body', '')
        hay = hay.lower()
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
    srv.special_saved = []
    srv.specials = {}
    srv.rules = []
    srv.rule_seq = []
    srv.rule_saved = []
    srv.rule_deleted = []
    srv.rule_payloads = []
    srv.rule_clock = [0]
    srv.rules_get_delay = 0
    srv.rules_bad_payload = False
    srv.get_delays = {}
    srv.post_delays = {}
    srv.fail_wod = False
    srv.stale_ranges = False
    srv.empty_ranges = False
    srv.hide_specials = False
    srv.snapshot = None
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:%d' % srv.server_address[1]

    a0 = ANCHOR0
    f8, t8 = iso(a0), iso(a0 + timedelta(days=54))            # 8주 월~토 = 55일 (48칸)
    f4, t4 = iso(a0), iso(a0 + timedelta(days=26))            # 4주 월~토 = 27일 (24칸)

    # 스페셜 클래스 — 1/23·2/6(토)은 정규 WOD와 겹치는 날, 2/3(수)은 빈 칸 + 스페셜만 있는 날
    global SP_OVERLAP1, SP_ONLY, SP_OVERLAP2
    SP_OVERLAP1 = iso(a0 + timedelta(days=26))   # 4주 범위의 토요일 (정규 WOD + 스페셜)
    SP_ONLY = iso(a0 + timedelta(days=38))       # 8주 범위 W6 수요일 — EMPTY_OFFSETS 라 정규 WOD 없음
    SP_OVERLAP2 = iso(a0 + timedelta(days=40))   # 8주 범위 W6 토요일 (정규 WOD + 스페셜)
    assert SP_ONLY in EMPTY_OFFSETS_SET and SP_OVERLAP1 in DAYS and SP_OVERLAP2 in DAYS
    SPECIALS[SP_OVERLAP1] = {'title': '불금 특별 세션', 'body': '팀으로 진행하는 특별 세션'}
    SPECIALS[SP_ONLY] = {'title': '수요일 특별 세션', 'body': '개인 기록 도전'}
    SPECIALS[SP_OVERLAP2] = {'title': '2월 특별 세션', 'body': '팀으로 진행하는 특별 세션'}

    def cycle_gets(frm, to):
        return [p for k, p in srv.log if k == 'GET' and p.startswith('/api/wod?') and ('from=%s' % frm) in p and ('to=%s' % to) in p]

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={'width': 1366, 'height': 900})
        ctx.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctx.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())

        page.goto(base + '/edit?date=' + f8, wait_until='domcontentloaded')
        page.wait_for_timeout(900)
        check('editor opens on 정규 WOD tab', page.evaluate("() => !document.getElementById('editorScreen').hidden && !document.getElementById('formFields').hidden"))

        # ── 0) 탭 3개 · 월간 보기 탭 진입 ──
        tabs = page.evaluate("() => [...document.querySelectorAll('.seg-tab')].map(b => b.textContent.trim())")
        check('three mode tabs: 정규 WOD · 스페셜 클래스 · 월간 보기', tabs == ['정규 WOD', '스페셜 클래스', '월간 보기'], tabs)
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
        check('PC 넓은 화면(>=1024, 엑셀 대체형): 4주 셀 본문 전체 줄 표시 (clamp 없음 · 6줄 모두 보임)', rd4['longSnips'] == 6 and rd4['longVisible'] == 6 and rd4['bodyClamp'] != rd4['bodyClamp'], (rd4['longSnips'], rd4['longVisible'], rd4['bodyClamp']))
        check('PC 넓은 화면: 본문은 읽기 쉬운 모노스페이스 컴팩트 폰트', rd4['snipFont'] >= 11, rd4)

        # ── 0-d) 8주로 전환 — 이어지는 8주 격자·기능 검증은 8주 모드에서 진행 ──
        page.click('#cySpan8')
        page.wait_for_function("() => document.querySelectorAll('#cyGrid .cy-row').length === 8 && document.getElementById('cyState').hidden", timeout=8000)
        page.wait_for_timeout(200)
        sw = page.evaluate("() => ({stored: localStorage.getItem('dot_edit_cycle_weeks'), dataWeeks: document.getElementById('cycleView').getAttribute('data-weeks'), s8: document.getElementById('cySpan8').getAttribute('aria-pressed'), s4: document.getElementById('cySpan4').getAttribute('aria-pressed')})")
        check('8주 toggle switches range to 8 weeks and stores dot_edit_cycle_weeks=8', sw == {'stored': '8', 'dataWeeks': '8', 's8': 'true', 's4': 'false'}, sw)
        check('8주 toggle requests rangefrom Monday to 8th Saturday bodies=1', bool(cycle_gets(f8, t8)) and any('bodies=1' in p for p in cycle_gets(f8, t8)), cycle_gets(f8, t8))
        rd8 = page.evaluate(READ_CELL_JS, six_d)
        check('PC 넓은 화면: 8주 셀도 본문 전체 줄(clamp 없음) 표시', rd8['longSnips'] == 6 and rd8['longVisible'] == 6 and rd8['bodyClamp'] != rd8['bodyClamp'], (rd8['longSnips'], rd8['longVisible'], rd8['bodyClamp']))
        check('PC 넓은 화면: 8주도 셀 패딩은 4주보다 콤팩트', rd8['cellPad'] != rd4['cellPad'], (rd8['cellPad'], rd4['cellPad']))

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
        check('chip counts: regular types + special-only days = registered cells; 스페셜 counts overlap days too',
              sum(exp_counts[t] for t in ('스트렝스', '컨디셔닝', '하이브리드', '휴강'))
              + len([d for d in range_dates(f8, t8) if d in SPECIALS and d not in DAYS])
              == len([d for d in range_dates(f8, t8) if d in DAYS]) + len([d for d in range_dates(f8, t8) if d in SPECIALS and d not in DAYS]) == 46
              and exp_counts['스페셜'] == 3, exp_counts)

        def expected_top(frm, to, src=None, no_erg=False, limit=12):
            src = src if src is not None else DAYS
            sub = {d: v for d, v in src.items() if frm <= d <= to}
            return page.evaluate("""(args) => {
                const days = args.days, from = args.from, to = args.to;
                const erg = {Row: 1, Ski: 1, Run: 1, Bike: 1, Erg: 1};
                const idxDays = {};
                for (const d of Object.keys(days)) {
                    if (d < from || d > to) continue;
                    const v = days[d];
                    if (v.holiday || v.classType === '휴강') continue;
                    if (!String(v.body || '').trim()) continue;
                    idxDays[d] = {date: d, classType: v.classType, title: v.title, body: v.body, holiday: false};
                }
                const idx = window.DOT_MOVEMENTS.buildOccurrenceIndex(idxDays);
                // v1.8.4 기본 제외 = 에르그 + 버피 계열 (movements.js isBurpeeFamilyName)
                const excluded = (n) => !!erg[n] || n === 'Burpee' || !!(window.DOT_MOVEMENTS.isBurpeeFamilyName && window.DOT_MOVEMENTS.isBurpeeFamilyName(n));
                const names = Object.keys(idx.byMovement).filter(n => !args.noErg || !excluded(n));
                const sorted = names.map(n => ({name: n, count: idx.byMovement[n].length}))
                    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
                const top = args.limit > 0 ? sorted.slice(0, args.limit) : sorted;
                return {top: top, all: Object.keys(idx.byMovement).length, dayCount: idx.dayCount};
            }""", {'days': sub, 'from': frm, 'to': to, 'noErg': no_erg, 'limit': limit})

        et_all = expected_top(f8, t8)           # 에르그·버피 포함 TOP 12
        et = expected_top(f8, t8, no_erg=True)  # 기본값(에르그·버피 제외) TOP 12
        sub8 = {d: v for d, v in DAYS.items() if f8 <= d <= t8}
        dom_top = page.evaluate("""() => [...document.querySelectorAll('#cyTopMoves .cy-move')].map(b => ({
            name: b.getAttribute('data-movement'),
            count: parseInt(b.querySelector('.cy-move-count').textContent, 10),
            label: b.querySelector('.cy-move-count').textContent.trim(),
            bar: (b.querySelector('.cy-move-bar') || {}).style ? b.querySelector('.cy-move-bar').style.width : ''
        }))""")
        check('TOP bars equal movements.js buildOccurrenceIndex top 12 (name + count)',
              [(x['name'], x['count']) for x in dom_top] == [(x['name'], x['count']) for x in et['top']],
              ([(x['name'], x['count']) for x in dom_top][:5], [(x['name'], x['count']) for x in et['top']][:5]))
        check('TOP has at most 12 bars, sorted desc, each with bar width and N일 label (Low)',
              len(dom_top) <= 12 and len(dom_top) >= 5 and all(dom_top[i]['count'] >= dom_top[i + 1]['count'] for i in range(len(dom_top) - 1)) and all(x['label'] == '%d일' % x['count'] and x['bar'].endswith('%') for x in dom_top), dom_top[:3])
        check('TOP first bar is 100% width', dom_top and dom_top[0]['bar'] == '100%', dom_top[0] if dom_top else None)
        # H1 — '※ 스페셜은 일부만 표시' 안내 문구 제거 (스페셜 전체 표시)
        spec_note = page.evaluate("""() => {
            const n = document.getElementById('cySpecialNote');
            const chip = document.querySelector('#cyTypeChips .cy-chip[data-type=\"스페셜\"]');
            return {exists: !!n, chipText: chip ? chip.innerText.replace(/\\s+/g, ' ').trim() : '', chipTitle: chip ? (chip.title || '') : ''};
        }""")
        check('H1: old partial-special notice removed and 스페셜 chip counts every special day (3)',
              (not spec_note['exists']) and spec_note['chipText'] == '스페셜 3' and '일부만' not in spec_note['chipTitle'], spec_note)
        # v1.8.4 — 주요 동작 기본 제외 = 에르그 + 버피 한 토글 ('에르그·버피 제외' / 누르면 포함)
        exp_no_erg = et['top']                    # 에르그·버피 제외 TOP 12 (기본값)
        exp_with_erg = et_all['top']              # 에르그·버피 포함 TOP 12
        erg_default = page.evaluate("""() => ({
            names: [...document.querySelectorAll('#cyTopMoves .cy-move')].map(b => b.getAttribute('data-movement')),
            counts: [...document.querySelectorAll('#cyTopMoves .cy-move')].map(b => parseInt(b.querySelector('.cy-move-count').textContent, 10)),
            labels: [...document.querySelectorAll('#cyTopMoves .cy-move .cy-move-count')].map(c => c.textContent.trim()),
            toggleP: document.getElementById('cyExcludeToggle') ? document.getElementById('cyExcludeToggle').getAttribute('aria-pressed') : null,
            toggleText: document.getElementById('cyExcludeToggle') ? document.getElementById('cyExcludeToggle').textContent.trim() : '',
            oldButtons: document.querySelectorAll('#cyErgShow, #cyErgHide').length,
            firstBar: document.querySelector('#cyTopMoves .cy-move-bar').style.width
        })""")
        check('v1.8.4 TOP header has ONE combined toggle 에르그·버피 제외 (pressed by default) — old 에르그 포함/제외 pair removed',
              erg_default['toggleP'] == 'true' and erg_default['toggleText'] == '에르그·버피 제외' and erg_default['oldButtons'] == 0,
              (erg_default['toggleP'], erg_default['toggleText'], erg_default['oldButtons']))
        check('에르그·버피 제외 default: TOP list drops Row/Ski/Run/Bike/Erg AND Burpee and matches movements.js top 12',
              erg_default['names'] == [x['name'] for x in exp_no_erg] and erg_default['counts'] == [x['count'] for x in exp_no_erg]
              and not any(n in ('Row', 'Ski', 'Run', 'Bike', 'Erg', 'Burpee', 'Half Burpee') for n in erg_default['names']) and len(erg_default['names']) == 12,
              (erg_default['names'][:5], [x['name'] for x in exp_no_erg][:5]))
        check('에르그·버피 제외 default: counts labelled 일, first bar 100%',
              all(l == '%d일' % c for l, c in zip(erg_default['labels'], erg_default['counts'])) and erg_default['firstBar'] == '100%',
              (erg_default['labels'][:3], erg_default['firstBar']))
        page.click('#cyExcludeToggle')
        page.wait_for_timeout(180)
        with_erg = page.evaluate("""() => ({
            names: [...document.querySelectorAll('#cyTopMoves .cy-move')].map(b => b.getAttribute('data-movement')),
            counts: [...document.querySelectorAll('#cyTopMoves .cy-move')].map(b => parseInt(b.querySelector('.cy-move-count').textContent, 10)),
            toggleP: document.getElementById('cyExcludeToggle').getAttribute('aria-pressed')
        })""")
        check('tapping the toggle re-enables the full TOP 12 (erg + Burpee back in list) and unpressed',
              with_erg['names'] == [x['name'] for x in exp_with_erg] and with_erg['counts'] == [x['count'] for x in exp_with_erg]
              and with_erg['toggleP'] == 'false'
              and any(n in ('Row', 'Ski', 'Run', 'Bike') for n in with_erg['names']) and 'Burpee' in with_erg['names'],
              (with_erg['names'][:5], [x['name'] for x in exp_with_erg][:5]))
        page.click('#cyExcludeToggle')
        page.wait_for_timeout(180)
        back_erg = page.evaluate("() => ({names: [...document.querySelectorAll('#cyTopMoves .cy-move')].map(b => b.getAttribute('data-movement')), toggleP: document.getElementById('cyExcludeToggle').getAttribute('aria-pressed')})")
        check('tapping again restores the 에르그·버피 제외 TOP 12 (toggle pressed)', back_erg['names'] == [x['name'] for x in exp_no_erg] and back_erg['toggleP'] == 'true', (back_erg['names'][:4], [x['name'] for x in exp_no_erg][:4]))

        # ── 2-b) v1.7.0: 인라인 '나머지 N개 더 보기' 제거 — TOP 12 + 전체 동작 보기 팝업만 ──
        full_nerg = expected_top(f8, t8, no_erg=True, limit=0)['top']
        full_erg = expected_top(f8, t8, no_erg=False, limit=0)['top']
        M_total = len(full_nerg)
        M_erg_total = len(full_erg)
        top_only = page.evaluate("""() => ({
            hasMore: !!document.getElementById('cyMovesMore'),
            moreCss: document.querySelectorAll('.cy-movemore').length,
            label: document.getElementById('cyMovesLabel').textContent.trim(),
            bars: document.querySelectorAll('#cyTopMoves .cy-move').length,
            allBtn: !!document.getElementById('cyAllMovesBtn'),
            allBtnInSummary: !!(document.getElementById('cySummary') && document.getElementById('cySummary').contains(document.getElementById('cyAllMovesBtn')))
        })""")
        check('v1.7: inline 나머지 더 보기 removed — TOP 12 + 전체 동작 보기 button only',
              M_total > 12 and (not top_only['hasMore']) and top_only['moreCss'] == 0 and top_only['bars'] == 12
              and top_only['label'] == '주요 동작 등장 (TOP 12 · 일수 기준)' and top_only['allBtn'] and top_only['allBtnInSummary'], top_only)
        # 전체 동작 보기 팝업은 전체 목록을 그대로 보여 준다 (인라인 더보기 대체)
        page.click('#cyAllMovesBtn')
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'moves'", timeout=4000)
        page.wait_for_timeout(120)
        pop_all = page.evaluate("""() => ({bars: document.querySelectorAll('#popMovesList .cy-move').length, names: [...document.querySelectorAll('#popMovesList .cy-move-name')].map(n => n.textContent)})""")
        check('v1.7: 전체 동작 보기 popup still lists all movements (TOP 12 + rest)',
              pop_all['bars'] == M_total and pop_all['names'] == [x['name'] for x in full_nerg], (pop_all['bars'], M_total, pop_all['names'][:3]))
        # 팝업에서 13번째 이후 동작을 눌러도 달력 강조가 그대로 동작한다
        low_name = full_nerg[12]['name']
        low_dates = page.evaluate("""(args) => {
            const idxDays = {};
            for (const d of Object.keys(args.days)) {
                const v = args.days[d];
                if (v.holiday || v.classType === '휴강' || !String(v.body||'').trim()) continue;
                idxDays[d] = {date: d, classType: v.classType, title: v.title, body: v.body, holiday: false};
            }
            const idx = window.DOT_MOVEMENTS.buildOccurrenceIndex(idxDays);
            return ((idx.byMovement[args.name]) || []).map(o => o.date).sort();
        }""", {'days': {d: v for d, v in DAYS.items() if f8 <= d <= t8}, 'name': low_name})
        page.click('#popMovesList .cy-move[data-movement="%s"]' % low_name)
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(200)
        low_click = page.evaluate("""() => ({
            q: document.getElementById('cySearch').value,
            on: [...document.querySelectorAll('#cyTopMoves .cy-move.is-on')].map(b => b.getAttribute('data-movement')),
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
            dim: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length
        })""")
        check('v1.7: clicking a 13th+ bar in 전체 동작 보기 highlights matching days (replaces inline more)',
              low_click['q'] == low_name and low_click['on'] == [] and len(low_dates) > 0
              and low_click['match'] == low_dates and low_click['dim'] == 48 - len(low_dates),
              (low_name, low_click['q'], low_click['on'], len(low_click['match']), len(low_dates)))
        page.click('#cySearchClear')
        page.wait_for_timeout(150)
        # 에르그·버피 포함으로 바꾸면 전체 동작 보기 팝업 개수도 그 필터 기준으로 바뀐다
        page.click('#cyExcludeToggle')
        page.wait_for_timeout(180)
        top_erg = page.evaluate("""() => ({bars: document.querySelectorAll('#cyTopMoves .cy-move').length, label: document.getElementById('cyMovesLabel').textContent.trim(), hasMore: !!document.getElementById('cyMovesMore')})""")
        check('v1.7: 에르그·버피 포함 top list still 12 bars with no inline more button',
              M_erg_total > M_total and top_erg['bars'] == 12 and top_erg['label'] == '주요 동작 등장 (TOP 12 · 일수 기준)' and (not top_erg['hasMore']), (top_erg, M_erg_total, M_total))
        page.click('#cyExcludeToggle')
        page.wait_for_timeout(180)
        # 접근성 — 날짜 셀 aria-label 에 날짜·수업 종류·제목·필터 일치 여부 포함
        aria_idle = page.evaluate("""(d) => { const c = document.querySelector('#cyGrid .cy-cell[data-date="' + d + '"] .cy-main'); return c ? c.getAttribute('aria-label') : ''; }""", f8)
        check('aria-label: date + class type + title', ('월' in aria_idle and '요일' in aria_idle) and DAYS[f8]['classType'] in aria_idle and DAYS[f8]['title'].replace('\n', ' ')[:8] in aria_idle, aria_idle)

        # ── 3) 수업 종류 칩 클릭 → 해당 종류만 강조 / 다시 클릭 해제 ──
        page.click('#cyTypeChips .cy-chip[data-type="스트렝스"]')
        page.wait_for_timeout(220)
        flt = page.evaluate("""() => ({
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
            dim: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length,
            dimOpacity: (() => { const c = document.querySelector('#cyGrid .cy-cell.is-dim'); return c ? getComputedStyle(c).opacity : null; })(),
            matchAria: (() => { const c = document.querySelector('#cyGrid .cy-cell.is-match .cy-main'); return c ? c.getAttribute('aria-label') : ''; })(),
            dimAria: (() => { const c = document.querySelector('#cyGrid .cy-cell.is-dim .cy-main'); return c ? c.getAttribute('aria-label') : ''; })(),
            pressed: document.querySelector('#cyTypeChips .cy-chip[data-type="스트렝스"]').getAttribute('aria-pressed'),
            pressedFg: getComputedStyle(document.querySelector('#cyTypeChips .cy-chip[data-type="스트렝스"]')).color,
            pressedBg: getComputedStyle(document.querySelector('#cyTypeChips .cy-chip[data-type="스트렝스"]')).backgroundColor,
            bg: getComputedStyle(document.body).backgroundColor
        })""")
        exp_str = expected_dates_by_type('스트렝스', f8, t8)
        check('click 스트렝스 chip → only strength dates highlighted', flt['match'] == exp_str and flt['pressed'] == 'true', (flt['match'][:4], exp_str[:4]))
        check('pressed chip inverts to neutral (fg = body bg, bg = text)', flt['pressedFg'] == flt['bg'] and flt['pressedBg'] != flt['bg'], (flt['pressedFg'], flt['pressedBg'], flt['bg']))
        check('non-matching dates dimmed (48 - matched)', flt['dim'] == 48 - len(exp_str), flt['dim'])
        check('M5: dimmed cell opacity relaxed to 0.44', flt['dimOpacity'] == '0.44', flt['dimOpacity'])
        check('aria-label includes filter match state (필터 일치 / 필터 불일치)', '필터 일치' in flt['matchAria'] and '필터 불일치' in flt['dimAria'], (flt['matchAria'], flt['dimAria']))
        page.click('#cyTypeChips .cy-chip[data-type="스트렝스"]')
        page.wait_for_timeout(120)
        cleared = page.evaluate("() => ({m: document.querySelectorAll('#cyGrid .cy-cell.is-match').length, d: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length, p: document.querySelector('#cyTypeChips .cy-chip[data-type=\"스트렝스\"]').getAttribute('aria-pressed')})")
        check('click again clears type filter', cleared == {'m': 0, 'd': 0, 'p': 'false'}, cleared)

        # ── 3-b) H1 스페셜 클래스 1줄 배지 · 전체 집계/강조 · 버튼 중첩 없음 ──
        sp_badge = page.evaluate("""(a) => {
            const cell = document.querySelector('#cyGrid .cy-cell[data-date="' + a.d + '"]');
            const b = cell ? cell.querySelector('.cy-spbadge') : null;
            const cs = b ? getComputedStyle(b) : null;
            const cr = b ? b.getBoundingClientRect() : null;
            const rr = cell ? cell.getBoundingClientRect() : null;
            const body = cell ? cell.querySelector('.cy-body') : null;
            const br = body ? body.getBoundingClientRect() : null;
            return {
                exists: !!b, tag: b ? b.tagName : '', type: b ? b.getAttribute('type') : '',
                text: b ? b.textContent : '', aria: b ? (b.getAttribute('aria-label') || '') : '',
                ws: cs ? cs.whiteSpace : '', ov: cs ? cs.overflow : '', to: cs ? cs.textOverflow : '',
                color: cs ? cs.color : '', bg: cs ? cs.backgroundColor : '',
                isLast: !!(b && cell && cell.lastElementChild === b),
                belowBody: !!(cr && br && cr.top >= br.bottom - 1),
                gapToBottom: (cr && rr) ? Math.round((rr.bottom - cr.bottom) * 10) / 10 : null,
                title: cell && cell.querySelector('.cy-ctitle') ? cell.querySelector('.cy-ctitle').textContent : '',
                snips: cell ? cell.querySelectorAll('.cy-snip').length : 0
            };
        }""", {'d': SP_OVERLAP1})
        check('special badge: overlap day (정규 WOD + 스페셜) shows a 1-line "+ 스페셜 · 제목" button at the bottom',
              sp_badge['exists'] and sp_badge['tag'] == 'BUTTON' and sp_badge['type'] == 'button'
              and sp_badge['text'] == '+ 스페셜 · ' + SPECIALS[SP_OVERLAP1]['title']
              and sp_badge['ws'] == 'nowrap' and sp_badge['ov'] == 'hidden' and sp_badge['to'] == 'ellipsis'
              and sp_badge['isLast'] and sp_badge['belowBody'] and 2 <= sp_badge['gapToBottom'] <= 14
              and sp_badge['title'] == DAYS[SP_OVERLAP1]['title'] and sp_badge['snips'] > 0,
              sp_badge)
        check('special badge: purple token (fg != bg) and descriptive aria-label',
              sp_badge['color'] != sp_badge['bg'] and '스페셜' in sp_badge['aria'] and SPECIALS[SP_OVERLAP1]['title'] in sp_badge['aria'], (sp_badge['color'], sp_badge['bg'], sp_badge['aria']))
        badge_counts = page.evaluate("""(a) => ({
            grid: document.querySelectorAll('#cyGrid .cy-spbadge').length,
            list: document.querySelectorAll('#cyList .cy-spbadge').length,
            plainGrid: document.querySelectorAll('#cyGrid .cy-cell[data-date="' + a.plain + '"] .cy-spbadge').length,
            plainSnips: document.querySelectorAll('#cyGrid .cy-cell[data-date="' + a.plain + '"] .cy-snip').length,
            emptyBadge: document.querySelectorAll('#cyGrid .cy-cell.is-empty .cy-spbadge').length
        })""", {'plain': iso(a0 + timedelta(days=7))})
        check('special badge: only special days get a badge (3 grid / 3 list), plain & empty days have none',
              badge_counts == {'grid': 3, 'list': 3, 'plainGrid': 0, 'plainSnips': 2, 'emptyBadge': 0}, badge_counts)
        sp_only = page.evaluate("""(d) => {
            const cell = document.querySelector('#cyGrid .cy-cell[data-date="' + d + '"]');
            const b = cell ? cell.querySelector('.cy-spbadge') : null;
            return {
                isEmpty: cell ? cell.classList.contains('is-empty') : null,
                badge: cell && cell.querySelector('.cy-badge') ? cell.querySelector('.cy-badge').textContent : '',
                spText: b ? b.textContent : '', snips: cell ? cell.querySelectorAll('.cy-snip').length : -1,
                title: cell && cell.querySelector('.cy-ctitle') ? cell.querySelector('.cy-ctitle').textContent : '',
                aria: cell && cell.querySelector('.cy-main') ? (cell.querySelector('.cy-main').getAttribute('aria-label') || '') : ''
            };
        }""", SP_ONLY)
        check('special-only day (no regular WOD): not empty, 스페셜 type badge + single "+ 스페셜 · 제목" (no duplicate snippet)',
              (not sp_only['isEmpty']) and sp_only['badge'] == '스페셜' and sp_only['spText'] == '+ 스페셜 · ' + SPECIALS[SP_ONLY]['title']
              and sp_only['snips'] == 0 and sp_only['title'] == '' and '스페셜: ' + SPECIALS[SP_ONLY]['title'] in sp_only['aria'], sp_only)
        nest = page.evaluate("""() => ({
            nested: [...document.querySelectorAll('#cycleView button')].filter(b => b.parentElement && b.parentElement.closest('button')).length,
            cellTag: document.querySelector('#cyGrid .cy-cell').tagName,
            cardTag: document.querySelector('#cyList .cy-card').tagName,
            main: (() => { const m = document.querySelector('#cyGrid .cy-cell .cy-main'); return m ? m.tagName + ':' + m.getAttribute('type') : ''; })(),
            spTags: [...new Set([...document.querySelectorAll('#cyGrid .cy-spbadge')].map(b => b.tagName + ':' + b.getAttribute('type')))]
        })""")
        check('no nested <button> in #cycleView: cell wrapper is div, .cy-main and .cy-spbadge are sibling buttons',
              nest['nested'] == 0 and nest['cellTag'] == 'DIV' and nest['cardTag'] == 'DIV' and nest['main'] == 'BUTTON:button' and nest['spTags'] == ['BUTTON:button'], nest)

        # 스페셜 없는 행(W2)의 셀 높이는 스페셜 데이터 유무와 무관하게 0px 변화
        row2_dates = [iso(a0 + timedelta(days=7 + j)) for j in range(6)]

        def row2_heights():
            return page.evaluate("""(ds) => ds.map(d => { const c = document.querySelector('#cyGrid .cy-cell[data-date="' + d + '"]'); return c ? Math.round(c.getBoundingClientRect().height * 100) / 100 : null; })""", row2_dates)

        h_with = row2_heights()
        srv.hide_specials = True
        page.click('#cyReload')
        page.wait_for_function("() => document.getElementById('cyState').hidden && !document.getElementById('cyGridWrap').hidden", timeout=8000)
        page.wait_for_timeout(200)
        h_without = row2_heights()
        badge_off = page.evaluate("() => document.querySelectorAll('#cyGrid .cy-spbadge').length")
        srv.hide_specials = False
        page.click('#cyReload')
        page.wait_for_function("() => document.getElementById('cyState').hidden && !document.getElementById('cyGridWrap').hidden", timeout=8000)
        page.wait_for_timeout(200)
        badge_on = page.evaluate("() => document.querySelectorAll('#cyGrid .cy-spbadge').length")
        check('special badge adds 0px height to non-special days (W2 row identical with/without specials)',
              h_with == h_without and all(h is not None for h in h_with) and badge_off == 0 and badge_on == 3, (h_with, h_without, badge_off, badge_on))

        # 스페셜 칩 클릭 → 정규 WOD와 겹치는 날까지 스페셜 보유 날짜 전체 강조
        page.click('#cyTypeChips .cy-chip[data-type="스페셜"]')
        page.wait_for_timeout(220)
        spf = page.evaluate("""() => ({
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
            dim: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length,
            pressed: document.querySelector('#cyTypeChips .cy-chip[data-type="스페셜"]').getAttribute('aria-pressed'),
            spMarks: document.querySelectorAll('#cyGrid .cy-cell.is-match .cy-spbadge').length
        })""")
        exp_sp = sorted([SP_OVERLAP1, SP_ONLY, SP_OVERLAP2])
        check('click 스페셜 chip → highlights every day with a special class (overlap + special-only)',
              spf['match'] == expected_dates_by_type('스페셜', f8, t8) == exp_sp and spf['pressed'] == 'true' and spf['dim'] == 48 - 3 and spf['spMarks'] == 3, (spf, exp_sp))
        page.click('#cyTypeChips .cy-chip[data-type="스페셜"]')
        page.wait_for_timeout(120)
        check('clicking 스페셜 chip again clears the special filter',
              page.evaluate("() => document.querySelectorAll('#cyGrid .cy-cell.is-match').length === 0 && document.querySelectorAll('#cyGrid .cy-cell.is-dim').length === 0"))

        # 스페셜 배지 클릭 → 스페셜 클래스 탭 + loadSpecial(date) · 셀 본문 클릭 → 정규 WOD 탭 + loadDate(date)
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-spbadge' % SP_OVERLAP1)
        page.wait_for_function("() => document.getElementById('tabSpecialBtn').classList.contains('is-on') && !document.getElementById('formFields').hidden", timeout=6000)
        page.wait_for_timeout(150)
        sp_click = page.evaluate("""() => ({
            tabSp: document.getElementById('tabSpecialBtn').classList.contains('is-on'),
            tabWod: document.getElementById('tabWodBtn').classList.contains('is-on'),
            cycHidden: document.getElementById('cycleView').hidden,
            date: document.getElementById('dateInput').value,
            title: document.getElementById('titleInput').value,
            body: document.getElementById('bodyInput').value,
            label: document.getElementById('titleLabel').textContent
        })""")
        check('clicking the special badge opens 스페셜 클래스 tab + loadSpecial(date) with special title/body',
              sp_click['tabSp'] and (not sp_click['tabWod']) and sp_click['cycHidden'] and sp_click['date'] == SP_OVERLAP1
              and sp_click['title'] == SPECIALS[SP_OVERLAP1]['title'] and sp_click['body'] == SPECIALS[SP_OVERLAP1]['body'] and sp_click['label'] == '제목', sp_click)
        check('loadSpecial request sent for the badge date', any(k == 'GET' and ('/api/wod-edit?date=' + SP_OVERLAP1) in p and 'kind=special' in p for k, p in srv.log), srv.log[-4:])
        page.click('#tabCycleBtn')
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        page.wait_for_timeout(150)
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % SP_OVERLAP1)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=6000)
        page.wait_for_timeout(120)
        page.click('#popOpenEdit')
        page.wait_for_function("() => !document.getElementById('formFields').hidden && document.getElementById('cycleView').hidden", timeout=6000)
        page.wait_for_timeout(150)
        body_click = page.evaluate("""() => ({
            tabWod: document.getElementById('tabWodBtn').classList.contains('is-on'),
            tabSp: document.getElementById('tabSpecialBtn').classList.contains('is-on'),
            date: document.getElementById('dateInput').value,
            title: document.getElementById('titleInput').value
        })""")
        check('clicking the cell body (not the badge) opens 정규 WOD tab + loadDate(date) with the regular WOD title',
              body_click['tabWod'] and (not body_click['tabSp']) and body_click['date'] == SP_OVERLAP1 and body_click['title'] == DAYS[SP_OVERLAP1]['title'], body_click)
        page.click('#tabCycleBtn')
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        page.wait_for_timeout(150)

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

        # 스페셜 제목·본문도 검색 대상 (정규 WOD 본문과 함께 매칭 · TOP 12 통계는 정규 WOD만)
        page.fill('#cySearch', '특별 세션')
        page.wait_for_timeout(280)
        sp_search = page.evaluate("""() => ({
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
            marks: [...document.querySelectorAll('#cyGrid .cy-cell.is-match .cy-mark')].map(m => m.textContent),
            hitLines: [...document.querySelectorAll('#cyGrid .cy-cell.is-match .cy-body .cy-snip')].map(m => m.textContent)
        })""")
        check('search also matches special title/body (특별 세션 → 3 special days) and highlights the special line',
              sp_search['match'] == sorted([SP_OVERLAP1, SP_ONLY, SP_OVERLAP2])
              and any('특별' in m for m in sp_search['marks']) and any('세션' in m for m in sp_search['marks'])
              and any('특별' in l for l in sp_search['hitLines']), sp_search)
        page.click('#cySearchClear')
        page.wait_for_timeout(150)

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

        # ── 4-b) M1 한글 동작 검색 — 영문 동작명/토큰 매칭 (MOV 인덱스 + 정규화) ──
        def korean_search(q):
            page.fill('#cySearch', q)
            page.wait_for_timeout(280)
            return page.evaluate("""() => ({
                match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
                marks: [...document.querySelectorAll('#cyGrid .cy-cell.is-match .cy-mark')].map(m => m.textContent),
                badges: [...document.querySelectorAll('#cyGrid .cy-cell.is-match .cy-hitbadge')].map(m => m.textContent),
                dim: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length
            })""")
        ko_sq = korean_search('스쿼트')
        check('M1: 한글 스쿼트 matches Back Squat days (via MOV index) and dims the rest', ko_sq['match'] == exp_sq and len(exp_sq) > 0 and ko_sq['dim'] == 48 - len(exp_sq), (len(ko_sq['match']), len(exp_sq)))
        check('M1: 스쿼트 highlights original Squat text and shows 일치 · 스쿼트 badge', any('squat' in m.lower() for m in ko_sq['marks']) and ko_sq['badges'] and all(b == '일치 · 스쿼트' for b in ko_sq['badges']), (ko_sq['marks'][:4], ko_sq['badges'][:2]))
        for ko_q, en_q in [('데드', 'DL'), ('데드리프트', 'DL'), ('버피', 'burpee'), ('쓰러스터', 'thruster'), ('월볼', 'WBS'), ('토투바', 'T2B'), ('메드볼', 'MB'), ('데드볼', 'MB'), ('디볼', 'MB'), ('싱글', 'Single DB'), ('로우', 'row'), ('벤치', 'bench'), ('풀업', 'pull-up')]:
            r = korean_search(ko_q)
            exp_k = expected_dates_by_text(en_q, f8, t8)
            check('M1: 한글 검색 %s == English %s days' % (ko_q, en_q), r['match'] == exp_k and len(exp_k) > 0, (ko_q, len(r['match']), len(exp_k), r['match'][:2], exp_k[:2]))
        # 다음 AND 조합 검사를 위해 영문 squat 검색으로 복귀
        page.fill('#cySearch', 'squat')
        page.wait_for_timeout(280)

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

        # ── 6) 날짜 클릭 → 정규 WOD 탭 + loadDate(date) ──
        pick = None
        for ds in range_dates(f8, t8):
            if DAYS.get(ds) and DAYS[ds]['classType'] == '스트렝스':
                pick = ds
                break
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % pick)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=6000)
        page.wait_for_timeout(120)
        page.click('#popOpenEdit')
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
        check('clicking a cell jumps to 정규 WOD tab with loadDate(date)',
              after_click['tabWodOn'] and after_click['cycleHidden'] and after_click['dateNavShown'] and after_click['dateVal'] == pick and after_click['body'] == DAYS[pick]['body'] and after_click['urlDate'] == (None if pick == iso(TODAY) else pick) and not after_click['cycleMode'], after_click)
        check('loadDate request sent for clicked date', any(k == 'GET' and ('/api/wod-edit?date=' + pick) in p for k, p in srv.log), srv.log[-4:])
        page.wait_for_timeout(150)
        focused = page.evaluate("() => ({id: document.activeElement && document.activeElement.id})")
        check('Low: after cell click, focus moves into the editor input (WOD 유형 접힘 → bodyInput)', focused['id'] == 'bodyInput', focused)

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
        et2 = expected_top(f8, t8, no_erg=True)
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
        check('4주 chips: 스페셜 1 (only the overlap day inside the 4-week range)', m4['chips'][3] == '스페셜 1' and ec4['스페셜'] == 1, (m4['chips'], ec4))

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

        # ── 14) 빈 칸 클릭 → 그 날짜로 정규 WOD 탭 이동 (404 안내) ──
        empty_dates = page.evaluate("() => [...document.querySelectorAll('#cyGrid .cy-cell.is-empty')].map(c => c.getAttribute('data-date'))")
        check('blank dates rendered as clickable empty cells', len(empty_dates) >= 2 and empty_dates == sorted(empty_dates), empty_dates)
        ed = empty_dates[0]
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % ed)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=6000)
        page.wait_for_timeout(120)
        page.click('#popOpenEdit')
        page.wait_for_function("() => document.getElementById('cycleView').hidden && !document.getElementById('loadMsg').hidden", timeout=6000)
        ec = page.evaluate("() => ({dateVal: document.getElementById('dateInput').value, msg: document.getElementById('loadMsg').textContent, tabOn: document.getElementById('tabWodBtn').classList.contains('is-on')})")
        check('clicking an empty cell still opens 정규 WOD for that date (loadDate called)', ec['dateVal'] == ed and ec['tabOn'] and '등록된 WOD가 없어요' in ec['msg'], ec)

        # ── 15) 기존 탭 동작 유지 ──
        page.click('#tabSpecialBtn')
        page.wait_for_timeout(400)
        sp = page.evaluate("() => ({note: !document.getElementById('specialNote').hidden, label: document.getElementById('titleLabel').textContent, cyc: !document.getElementById('cycleView').hidden, tab: document.getElementById('tabSpecialBtn').classList.contains('is-on')})")
        check('스페셜 클래스 tab still works after cycle view', sp['note'] and sp['label'] == '제목' and (not sp['cyc']) and sp['tab'], sp)
        page.click('#tabWodBtn')
        page.wait_for_timeout(500)
        check('정규 WOD tab still works', page.evaluate("() => document.getElementById('tabWodBtn').classList.contains('is-on') && document.getElementById('cycleView').hidden && !document.getElementById('dateNav').hidden"))

        # ── 15-b) 브라우저 히스토리 연동 — 뒤로가기로 월간 보기 복귀 ──
        page.click('#tabCycleBtn')
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('tabCycleBtn').classList.contains('is-on')", timeout=8000)
        page.wait_for_timeout(200)
        h_rows = page.evaluate("() => document.querySelectorAll('#cyGrid .cy-row').length")
        page.fill('#cySearch', 'squat')
        page.wait_for_timeout(320)
        h_pick = page.evaluate("() => [...document.querySelectorAll('#cyGrid .cy-cell.is-match')][0].getAttribute('data-date')")
        h_scroll = page.evaluate("() => { window.scrollTo(0, 280); return Math.round(window.scrollY); }")
        page.wait_for_timeout(120)
        page.evaluate("(d) => document.querySelector('#cyGrid .cy-cell[data-date=\"' + d + '\"] .cy-more').click()", h_pick)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=6000)
        page.wait_for_timeout(120)
        page.click('#popOpenEdit')
        page.wait_for_function("() => document.getElementById('cycleView').hidden && !document.getElementById('formFields').hidden", timeout=6000)
        page.wait_for_timeout(150)
        h_edit = page.evaluate("""() => ({
            tabWodOn: document.getElementById('tabWodBtn').classList.contains('is-on'),
            backShown: !document.getElementById('backToCycleBtn').hidden,
            backText: document.getElementById('backToCycleBtn').textContent.trim(),
            state: history.state,
            hash: location.hash,
            urlDate: new URL(location.href).searchParams.get('date'),
            dateVal: document.getElementById('dateInput').value,
            body: document.getElementById('bodyInput').value
        })""")
        check('history: cell click from 월간 보기 pushes state {tab:wod, date, fromCycle:true} + hash and shows ← 월간 보기',
              h_edit['tabWodOn'] and h_edit['backShown'] and h_edit['backText'] == '← 월간 보기'
              and h_edit['state'] and h_edit['state']['tab'] == 'wod' and h_edit['state']['date'] == h_pick and h_edit['state']['fromCycle'] is True
              and h_edit['hash'] == '#wod=' + h_pick and h_edit['urlDate'] == h_pick and h_edit['dateVal'] == h_pick and h_edit['body'] == DAYS[h_pick]['body'],
              h_edit)
        page.go_back()
        page.wait_for_function("() => !document.getElementById('cycleView').hidden && document.getElementById('formFields').hidden && document.getElementById('tabCycleBtn').classList.contains('is-on')", timeout=8000)
        page.wait_for_timeout(350)
        h_back = page.evaluate("""() => ({
            tabCycleOn: document.getElementById('tabCycleBtn').classList.contains('is-on'),
            cycleShown: !document.getElementById('cycleView').hidden && !document.getElementById('cyGridWrap').hidden,
            search: document.getElementById('cySearch').value,
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
            rows: document.querySelectorAll('#cyGrid .cy-row').length,
            s8: document.getElementById('cySpan8').getAttribute('aria-pressed'),
            ergHide: document.getElementById('cyExcludeToggle').getAttribute('aria-pressed'),
            scroll: Math.round(window.scrollY),
            state: history.state,
            hash: location.hash,
            backHidden: document.getElementById('backToCycleBtn').hidden
        })""")
        check('history: go_back from date edit returns to 월간 보기 with search · 8주 · 에르그·버피 제외 · scroll kept',
              h_back['tabCycleOn'] and h_back['cycleShown'] and h_back['search'] == 'squat'
              and len(h_back['match']) > 0 and h_back['rows'] == h_rows and h_back['s8'] == 'true' and h_back['ergHide'] == 'true'
              and h_scroll > 0 and abs(h_back['scroll'] - h_scroll) <= 2 and h_back['backHidden'] is True
              and h_back['state'] and h_back['state']['tab'] == 'cycle' and h_back['hash'] == '#cycle',
              (h_back, h_scroll))
        page.click('#cySearchClear')
        page.wait_for_timeout(150)
        # 스페셜 배지 → 스페셜 클래스 편집 → ← 월간 보기 버튼으로 복귀
        page.click('#cyGrid .cy-spbadge[data-date="%s"]' % SP_OVERLAP1)
        page.wait_for_function("() => document.getElementById('tabSpecialBtn').classList.contains('is-on') && !document.getElementById('formFields').hidden", timeout=6000)
        page.wait_for_timeout(150)
        h_sp = page.evaluate("""() => ({
            tabSpecialOn: document.getElementById('tabSpecialBtn').classList.contains('is-on'),
            backShown: !document.getElementById('backToCycleBtn').hidden,
            state: history.state,
            hash: location.hash
        })""")
        check('history: special badge click pushes state {tab:special, date, fromCycle:true} and shows ← 월간 보기',
              h_sp['tabSpecialOn'] and h_sp['backShown'] and h_sp['state'] and h_sp['state']['tab'] == 'special'
              and h_sp['state']['date'] == SP_OVERLAP1 and h_sp['state']['fromCycle'] is True and h_sp['hash'] == '#special=' + SP_OVERLAP1, h_sp)
        page.click('#backToCycleBtn')
        page.wait_for_function("() => !document.getElementById('cycleView').hidden && document.getElementById('tabCycleBtn').classList.contains('is-on') && !document.getElementById('cyGridWrap').hidden", timeout=8000)
        page.wait_for_timeout(250)
        h_spback = page.evaluate("""() => ({
            tabCycleOn: document.getElementById('tabCycleBtn').classList.contains('is-on'),
            cycleShown: !document.getElementById('cycleView').hidden && !document.getElementById('cyGridWrap').hidden,
            rows: document.querySelectorAll('#cyGrid .cy-row').length,
            s8: document.getElementById('cySpan8').getAttribute('aria-pressed'),
            backHidden: document.getElementById('backToCycleBtn').hidden,
            state: history.state
        })""")
        check('history: ← 월간 보기 button returns to 월간 보기 (8주 유지) via history.back()',
              h_spback['tabCycleOn'] and h_spback['cycleShown'] and h_spback['rows'] == h_rows and h_spback['s8'] == 'true'
              and h_spback['backHidden'] and h_spback['state'] and h_spback['state']['tab'] == 'cycle', h_spback)
        # 상단 탭 전환 → 뒤로가기로 이전 탭 복귀
        page.click('#tabWodBtn')
        page.wait_for_function("() => document.getElementById('tabWodBtn').classList.contains('is-on') && !document.getElementById('dateNav').hidden", timeout=6000)
        page.wait_for_timeout(150)
        h_tab = page.evaluate("() => ({state: history.state, backHidden: document.getElementById('backToCycleBtn').hidden, hash: location.hash})")
        check('history: top tab switch pushes {tab:wod} without fromCycle (← 월간 보기 hidden)',
              h_tab['state'] and h_tab['state']['tab'] == 'wod' and h_tab['state']['fromCycle'] is False and h_tab['backHidden'] and h_tab['hash'].startswith('#wod='), h_tab)
        page.go_back()
        page.wait_for_function("() => document.getElementById('tabCycleBtn').classList.contains('is-on') && !document.getElementById('cycleView').hidden && !document.getElementById('cyGridWrap').hidden", timeout=8000)
        page.wait_for_timeout(200)
        check('history: go_back after top tab switch returns to 월간 보기',
              page.evaluate("() => document.getElementById('tabCycleBtn').classList.contains('is-on') && !document.getElementById('cycleView').hidden && document.querySelectorAll('#cyGrid .cy-row').length === %d" % h_rows))

        # ── 15-c) PR #61 상단 한 줄 컨트롤 [1주|4주|8주] + [스페셜] + [표기 규칙] ──
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('tabCycleBtn').classList.contains('is-on')", timeout=6000)
        page.wait_for_timeout(150)
        toolbar = page.evaluate("""() => {
            const q = (s) => document.querySelector(s);
            return {
                spans: ['cySpan1','cySpan4','cySpan8'].map(id => q('#' + id) ? q('#' + id).textContent.trim() : null),
                sp: q('#cySpecialToggle') ? q('#cySpecialToggle').textContent.trim() : null,
                rules: q('#cyRulesBtn') ? q('#cyRulesBtn').textContent.trim() : null,
                inToolbar: !!(q('.cy-toolbar') && q('.cy-toolbar').contains(q('#cySpan4')) && q('.cy-toolbar').contains(q('#cySpecialToggle')) && q('.cy-toolbar').contains(q('#cyRulesBtn'))),
                allBtn: q('#cyAllMovesBtn') ? q('#cyAllMovesBtn').textContent.trim() : null,
                s8: q('#cySpan8').getAttribute('aria-pressed')
            };
        }""")
        check('PR61 toolbar: [1주|4주|8주] + [스페셜] + [표기 규칙] in one toolbar (4주(월간)→4주), 전체 동작 보기 button exists',
              toolbar['spans'] == ['1주', '4주', '8주'] and toolbar['sp'] == '스페셜' and toolbar['rules'] == '표기 규칙'
              and toolbar['inToolbar'] and toolbar['allBtn'] == '전체 동작 보기' and toolbar['s8'] == 'true', toolbar)
        # 1주 — 6칸(월~토) · 라벨 · localStorage 1
        page.click('#cySpan1')
        page.wait_for_function("() => document.querySelectorAll('#cyGrid .cy-row').length === 1 && document.getElementById('cyState').hidden", timeout=6000)
        page.wait_for_timeout(150)
        w1 = page.evaluate("""() => ({
            rows: document.querySelectorAll('#cyGrid .cy-row').length,
            cells: document.querySelectorAll('#cyGrid .cy-cell').length,
            first: document.querySelector('#cyGrid .cy-cell').getAttribute('data-date'),
            last: [...document.querySelectorAll('#cyGrid .cy-cell')].pop().getAttribute('data-date'),
            range: document.getElementById('cyRange').innerText.replace(/\\s+/g, ' ').trim(),
            s1: document.getElementById('cySpan1').getAttribute('aria-pressed'),
            s4: document.getElementById('cySpan4').getAttribute('aria-pressed'),
            s8: document.getElementById('cySpan8').getAttribute('aria-pressed'),
            stored: localStorage.getItem('dot_edit_cycle_weeks'),
            dataWeeks: document.getElementById('cycleView').getAttribute('data-weeks')
        })""")
        check('PR61 1주: 1 row · 6 cells (Mon~Sat) · label 1주 · localStorage=1 · aria-pressed',
              w1['rows'] == 1 and w1['cells'] == 6 and w1['first'] == f8 and w1['last'] == iso(a0 + timedelta(days=5))
              and '1주' in w1['range'] and w1['s1'] == 'true' and w1['s4'] == 'false' and w1['s8'] == 'false'
              and w1['stored'] == '1' and w1['dataWeeks'] == '1', w1)
        # 스페셜 토글 = 요약의 스페셜 칩과 상태 공유
        page.click('#cySpecialToggle')
        page.wait_for_timeout(150)
        sp_toggle = page.evaluate("""() => ({
            toggle: document.getElementById('cySpecialToggle').getAttribute('aria-pressed'),
            chip: document.querySelector('#cyTypeChips .cy-chip[data-type="스페셜"]').getAttribute('aria-pressed'),
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date'))
        })""")
        sp_dates_in_1wk = sorted(d for d in range_dates(f8, iso(a0 + timedelta(days=5))) if SPECIALS.get(d))
        check('PR61 [스페셜] toggle shares state with 스페셜 chip and highlights special dates',
              sp_toggle['toggle'] == 'true' and sp_toggle['chip'] == 'true' and sp_toggle['match'] == sp_dates_in_1wk, (sp_toggle, sp_dates_in_1wk))
        page.click('#cyTypeChips .cy-chip[data-type="스페셜"]')
        page.wait_for_timeout(120)
        sp_off = page.evaluate("() => ({t: document.getElementById('cySpecialToggle').getAttribute('aria-pressed'), c: document.querySelector('#cyTypeChips .cy-chip[data-type=\"스페셜\"]').getAttribute('aria-pressed'), m: document.querySelectorAll('#cyGrid .cy-cell.is-match').length})")
        check('PR61 clearing 스페셜 chip also clears the [스페셜] toggle', sp_off == {'t': 'false', 'c': 'false', 'm': 0}, sp_off)
        page.click('#cySpan8')
        page.wait_for_function("() => document.querySelectorAll('#cyGrid .cy-row').length === 8 && document.getElementById('cyState').hidden", timeout=6000)
        page.wait_for_timeout(150)

        # ── 15-d) 날짜 클릭 팝업 (①) — 전체 본문 + 스페셜 + 전체 편집 열기 / 스페셜 편집 ──
        six_pop = page.evaluate("""(a) => {
            const c = document.querySelector('#cyGrid .cy-cell[data-date="' + a + '"]');
            return c ? {exists: true} : {exists: false};
        }""", six_d)
        check('PR61 date popup fixture day exists in 8주 grid', six_pop['exists'], six_pop)
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % six_d)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=6000)
        page.wait_for_timeout(120)
        dp = page.evaluate("""(a) => {
            const b = document.getElementById('cyPopupBody');
            const txt = b.querySelector('.pop-bodytext');
            return {
                title: document.getElementById('cyPopupTitle').textContent,
                openEdit: !!document.getElementById('popOpenEdit'),
                openSpecial: !!document.getElementById('popOpenSpecial'),
                bodyText: txt ? txt.textContent : '',
                lines: txt ? txt.textContent.split('\\n').length : 0,
                histPopup: history.state && history.state.popup
            };
        }""", six_d)
        expected_body_txt = DAYS[six_d]['body']
        check('PR61 date popup: shows date title, full body (all 6 lines, not clamped), 전체 편집 열기 button, no special button on plain day',
              dp['title'] == ('%d월 %d일 (%s)' % ((date.fromisoformat(six_d)).month, (date.fromisoformat(six_d)).day, '월화수목금토일'[(date.fromisoformat(six_d)).weekday()]))
              and dp['openEdit'] and (not dp['openSpecial']) and dp['bodyText'] == expected_body_txt and dp['lines'] == 6, (dp['title'], dp['lines'], dp['bodyText'][:60]))
        check('PR61 date popup: pushes history entry with popup:date', dp['histPopup'] == 'date', dp['histPopup'])
        # 뒤로가기 → 팝업만 닫히고 월간 보기 유지
        page.go_back()
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(150)
        back_close = page.evaluate("() => ({cyc: !document.getElementById('cycleView').hidden && document.getElementById('tabCycleBtn').classList.contains('is-on'), popupHidden: document.getElementById('cyPopup').hidden, rows: document.querySelectorAll('#cyGrid .cy-row').length})")
        check('PR61 date popup: browser back closes only the popup and stays on 월간 보기 (8주 kept)', back_close['cyc'] and back_close['popupHidden'] and back_close['rows'] == 8, back_close)
        # × 로 닫기
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % six_d)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden", timeout=4000)
        page.click('#cyPopupClose')
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(150)
        check('PR61 date popup: × closes popup and stays on 월간 보기', page.evaluate("() => document.getElementById('cyPopup').hidden && !document.getElementById('cycleView').hidden && document.getElementById('tabCycleBtn').classList.contains('is-on')"))
        # Esc 로 닫기
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % six_d)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden", timeout=4000)
        page.keyboard.press('Escape')
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(120)
        check('PR61 date popup: Esc closes popup', page.evaluate("() => document.getElementById('cyPopup').hidden"))
        # 바깥 터치로 닫기
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % six_d)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden", timeout=4000)
        page.mouse.click(8, 8)
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(120)
        check('PR61 date popup: backdrop tap closes popup', page.evaluate("() => document.getElementById('cyPopup').hidden"))

        # ── 15-d2) v1.8.4 스와이프 다운 닫기 — 손잡이·헤더에서만 끌기 · 100px 이상 또는 빠른 플릭(30px+·0.5px/ms+) · 본문 끌기 무시 ──
        def timed_drag(pg, x0, y0, dist, steps=8, step_ms=40):
            pg.mouse.move(x0, y0)
            pg.mouse.down()
            for i in range(1, steps + 1):
                pg.mouse.move(x0, y0 + dist * i / float(steps))
                pg.wait_for_timeout(step_ms)
            pg.mouse.up()

        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % six_d)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=4000)
        page.wait_for_timeout(150)
        hd = page.evaluate("""() => {
            const h = document.getElementById('cyPopupHandle');
            const bar = h ? h.querySelector('.popup-handle-bar') : null;
            const sh = document.getElementById('cyPopupSheet');
            const hb = h ? h.getBoundingClientRect() : null;
            const bb = bar ? bar.getBoundingClientRect() : null;
            const sb = sh ? sh.getBoundingClientRect() : null;
            const hcs = h ? getComputedStyle(h) : null;
            const bcs = bar ? getComputedStyle(bar) : null;
            return {
                exists: !!h, first: sh ? sh.firstElementChild === h : false,
                h: hb ? Math.round(hb.height) : 0, w: bb ? Math.round(bb.width) : 0, barH: bb ? bb.height : 0,
                barTop: (bb && sb) ? Math.round(bb.top - sb.top) : null,
                centered: (hb && bb) ? Math.abs((bb.left + bb.right) / 2 - (hb.left + hb.right) / 2) <= 1 : false,
                radius: bcs ? bcs.borderTopLeftRadius : '', bg: bcs ? bcs.backgroundColor : '',
                touchH: hcs ? hcs.touchAction : '', touchS: sh ? getComputedStyle(sh).touchAction : '',
                headTouch: getComputedStyle(document.querySelector('#cyPopupSheet .popup-head')).touchAction,
                bodyTouch: getComputedStyle(document.getElementById('cyPopupBody')).touchAction
            };
        }""")
        check('v1.8.4 swipe: thin pill drag handle sits at the top of #cyPopupSheet (24px area, centered, rounded, touch-action none on handle+header / sheet pan-y / body free)',
              hd['exists'] and hd['first'] and hd['h'] == 24 and 30 <= hd['w'] <= 44 and 3 <= hd['barH'] <= 5
              and hd['centered'] and hd['barTop'] is not None and hd['barTop'] >= 0 and hd['barTop'] + hd['barH'] <= 24
              and hd['radius'] == '999px' and hd['touchH'] == 'none' and hd['touchS'] == 'pan-y'
              and hd['headTouch'] == 'none' and hd['bodyTouch'] != 'none', hd)
        hbox = page.evaluate("() => { const r = document.getElementById('cyPopupHandle').getBoundingClientRect(); return {x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2}; }")
        # 느린 30px 드래그 — 팝을 따라 움직였다가, 놓으면 0px 로 원위치하고 팝업은 열린 채 남는다
        page.mouse.move(hbox['x'], hbox['y'])
        page.mouse.down()
        page.mouse.move(hbox['x'], hbox['y'] + 30)
        page.wait_for_timeout(40)
        page.mouse.move(hbox['x'], hbox['y'] + 30)
        mid30 = page.evaluate("() => ({tr: document.getElementById('cyPopupSheet').style.transform, cls: document.getElementById('cyPopupSheet').className})")
        page.wait_for_timeout(160)
        page.mouse.up()
        page.wait_for_timeout(360)
        after30 = page.evaluate("() => { const s = document.getElementById('cyPopupSheet'); return {hidden: document.getElementById('cyPopup').hidden, tr: s.style.transform, tf: getComputedStyle(s).transform, cls: s.className}; }")
        mid30_dy = None
        if mid30['tr'].startswith('translateY(') and mid30['tr'].endswith('px)'):
            try:
                mid30_dy = float(mid30['tr'][11:-3])
            except ValueError:
                mid30_dy = None
        check('v1.8.4 swipe: slow 30px handle drag moves the sheet with the finger and springs back to 0px keeping the popup open',
              mid30_dy is not None and 28 <= mid30_dy <= 32 and 'is-dragging' in mid30['cls'].split()
              and (not after30['hidden']) and after30['tr'] == '' and after30['tf'] == 'none'
              and 'is-dragging' not in after30['cls'].split() and 'is-settling' not in after30['cls'].split(), (mid30, after30))
        # 느린 90px (100px 미만·느림 → 플릭도 아님) → 닫히지 않는다
        timed_drag(page, hbox['x'], hbox['y'], 90, steps=8, step_ms=40)
        page.wait_for_timeout(360)
        stay90 = page.evaluate("() => ({hidden: document.getElementById('cyPopup').hidden, tr: document.getElementById('cyPopupSheet').style.transform})")
        check('v1.8.4 swipe: slow 90px drag (< 100px, not a flick) springs back and keeps the popup open',
              (not stay90['hidden']) and stay90['tr'] == '', stay90)
        # 빠른 플릭 44px (>= 30px · >= 0.5px/ms) → 닫힘
        page.mouse.move(hbox['x'], hbox['y'])
        page.mouse.down()
        page.mouse.move(hbox['x'], hbox['y'] + 44, steps=2)
        page.mouse.up()
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(120)
        close44 = page.evaluate("() => ({hidden: document.getElementById('cyPopup').hidden, cyc: !document.getElementById('cycleView').hidden && document.getElementById('tabCycleBtn').classList.contains('is-on'), tr: document.getElementById('cyPopupSheet').style.transform, cls: document.getElementById('cyPopupSheet').className})")
        check('v1.8.4 swipe: fast downward flick (~44px, velocity >= 0.5px/ms) closes the popup, stays on 월간 보기 and resets the sheet',
              close44['hidden'] and close44['cyc'] and close44['tr'] == ''
              and 'is-dragging' not in close44['cls'].split() and 'is-settling' not in close44['cls'].split() and 'is-closing' not in close44['cls'].split(), close44)
        # 110px 느린 드래그(>= 100px) → 느려도 닫힘
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % six_d)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(120)
        hbox110 = page.evaluate("() => { const r = document.getElementById('cyPopupHandle').getBoundingClientRect(); return {x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2}; }")
        timed_drag(page, hbox110['x'], hbox110['y'], 110, steps=10, step_ms=40)
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(120)
        check('v1.8.4 swipe: slow 110px handle drag (>= 100px) closes the popup', page.evaluate("() => document.getElementById('cyPopup').hidden"))
        # 본문 끌기는 스와이프로 치지 않는다 (스크롤된 상태든 맨 위든) — 손잡이에서만 닫힌다
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % six_d)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(120)
        body_top = page.evaluate("""() => {
            const b = document.getElementById('cyPopupBody');
            b.scrollTop = 0;
            const br = b.getBoundingClientRect();
            const x = (br.left + br.right) / 2;
            let y = br.top + 28;
            let at = document.elementFromPoint(x, y);
            if (at && at.closest('button, a, input, select, textarea, label')) { y = br.top + 96; at = document.elementFromPoint(x, y); }
            return {st: b.scrollTop, x: x, y: y, inside: !!(at && b.contains(at)), interactive: !!(at && at.closest('button, a, input, select, textarea, label'))};
        }""")
        page.mouse.move(body_top['x'], body_top['y'])
        page.mouse.down()
        for i in range(1, 7):
            page.mouse.move(body_top['x'], body_top['y'] + 130 * i / 6.0)
            page.wait_for_timeout(8)
        page.mouse.up()
        page.wait_for_timeout(420)
        body_drag = page.evaluate("() => ({hidden: document.getElementById('cyPopup').hidden, tr: document.getElementById('cyPopupSheet').style.transform})")
        check('v1.8.4 swipe: a downward drag starting inside the popup body (scrollTop 0) never drags or closes the popup',
              body_top['st'] == 0 and body_top['inside'] and (not body_top['interactive']) and (not body_drag['hidden']) and body_drag['tr'] == '',
              (body_top, body_drag))
        # 스크롤된 본문에서도 당연히 닫히지 않고, 손잡이에서 시작하면 닫힌다
        scrolled = page.evaluate("""() => {
            const b = document.getElementById('cyPopupBody');
            const sp = document.createElement('div');
            sp.id = 'swipeTestSpacer'; sp.style.flex = '0 0 600px';
            b.appendChild(sp);
            b.scrollTop = 120;
            const br = b.getBoundingClientRect();
            const x = (br.left + br.right) / 2;
            let y = br.top + 28;
            let at = document.elementFromPoint(x, y);
            if (at && at.closest('button, a, input, select, textarea, label')) { y = br.top + 96; at = document.elementFromPoint(x, y); }
            return {st: b.scrollTop, x: x, y: y, tag: at ? String(at.className || at.tagName) : '', inside: !!(at && b.contains(at)), interactive: !!(at && at.closest('button, a, input, select, textarea, label'))};
        }""")
        page.mouse.move(scrolled['x'], scrolled['y'])
        page.mouse.down()
        for i in range(1, 7):
            page.mouse.move(scrolled['x'], scrolled['y'] + 130 * i / 6.0)
            page.wait_for_timeout(8)
        page.mouse.up()
        page.wait_for_timeout(420)
        guarded = page.evaluate("() => ({hidden: document.getElementById('cyPopup').hidden, tr: document.getElementById('cyPopupSheet').style.transform})")
        check('v1.8.4 swipe: when the popup body is scrolled (scrollTop > 0), a downward body drag neither drags nor closes the popup',
              scrolled['st'] > 0 and scrolled['inside'] and (not scrolled['interactive']) and (not guarded['hidden']) and guarded['tr'] == '', (scrolled, guarded))
        hbox2 = page.evaluate("() => { const r = document.getElementById('cyPopupHandle').getBoundingClientRect(); return {x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2}; }")
        page.mouse.move(hbox2['x'], hbox2['y'])
        page.mouse.down()
        page.mouse.move(hbox2['x'], hbox2['y'] + 44, steps=2)
        page.mouse.up()
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(120)
        check('v1.8.4 swipe: dragging/flicking from the handle still closes the popup while the body is scrolled',
              page.evaluate("() => document.getElementById('cyPopup').hidden"))
        # 스페셜이 있는 날 — 팝업에 스페셜 + 스페셜 편집 버튼
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % SP_OVERLAP1)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=4000)
        page.wait_for_timeout(120)
        sp_pop = page.evaluate("""() => ({
            specialTitle: (document.querySelector('#cyPopupBody .pop-special-title') || {}).textContent || '',
            specialBody: (document.querySelector('#cyPopupBody .pop-special-body') || {}).textContent || '',
            openSpecial: !!document.getElementById('popOpenSpecial'),
            openEdit: !!document.getElementById('popOpenEdit')
        })""")
        check('PR61 date popup: special day shows 스페셜 section + 스페셜 편집 + 전체 편집 열기',
              sp_pop['specialTitle'] == SPECIALS[SP_OVERLAP1]['title'] and sp_pop['specialBody'] == SPECIALS[SP_OVERLAP1]['body']
              and sp_pop['openSpecial'] and sp_pop['openEdit'], sp_pop)
        page.click('#popOpenSpecial')
        page.wait_for_function("() => document.getElementById('tabSpecialBtn').classList.contains('is-on') && !document.getElementById('formFields').hidden", timeout=6000)
        page.wait_for_timeout(150)
        sp_nav = page.evaluate("() => ({tab: document.getElementById('tabSpecialBtn').classList.contains('is-on'), date: document.getElementById('dateInput').value, back: !document.getElementById('backToCycleBtn').hidden, state: history.state, hash: location.hash})")
        check('PR61 date popup → 스페셜 편집 opens special tab with ← 월간 보기 and replaces popup history entry',
              sp_nav['tab'] and sp_nav['date'] == SP_OVERLAP1 and sp_nav['back'] and sp_nav['state'] and sp_nav['state']['tab'] == 'special'
              and sp_nav['state']['fromCycle'] is True and sp_nav['hash'] == '#special=' + SP_OVERLAP1, sp_nav)
        page.go_back()
        page.wait_for_function("() => document.getElementById('tabCycleBtn').classList.contains('is-on') && !document.getElementById('cycleView').hidden && !document.getElementById('cyGridWrap').hidden", timeout=8000)
        page.wait_for_timeout(200)
        # 날짜 팝업 → 전체 편집 열기
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % SP_OVERLAP1)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden", timeout=4000)
        page.click('#popOpenEdit')
        page.wait_for_function("() => !document.getElementById('formFields').hidden && document.getElementById('cycleView').hidden && document.getElementById('tabWodBtn').classList.contains('is-on')", timeout=6000)
        page.wait_for_timeout(150)
        check('PR61 date popup → 전체 편집 열기 opens 정규 WOD tab for that date', page.evaluate("(a) => document.getElementById('dateInput').value === a.d && document.getElementById('titleInput').value === a.t", {'d': SP_OVERLAP1, 't': DAYS[SP_OVERLAP1]['title']}))
        page.go_back()
        page.wait_for_function("() => document.getElementById('tabCycleBtn').classList.contains('is-on') && !document.getElementById('cycleView').hidden && !document.getElementById('cyGridWrap').hidden", timeout=8000)
        page.wait_for_timeout(200)

        # ── 15-e) 전체 동작 보기 팝업 (②) — 검색 + 에르그 포함/제외 + 전체 막대 + 클릭 시 닫히며 달력 강조 ──
        page.click('#cyAllMovesBtn')
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'moves'", timeout=4000)
        page.wait_for_timeout(120)
        mp0 = page.evaluate("""() => ({
            title: document.getElementById('cyPopupTitle').textContent,
            hasSearch: !!document.getElementById('popMovesSearch'),
            bars: document.querySelectorAll('#popMovesList .cy-move').length,
            toggleP: document.getElementById('popExcludeToggle') ? document.getElementById('popExcludeToggle').getAttribute('aria-pressed') : null,
            toggleText: document.getElementById('popExcludeToggle') ? document.getElementById('popExcludeToggle').textContent.trim() : '',
            oldButtons: document.querySelectorAll('#popErgShow, #popErgHide').length,
            count: document.getElementById('popMovesCount').textContent
        })""")
        exp_all_noerg = expected_top(f8, t8, no_erg=True, limit=0)['top']
        check('PR61 전체 동작 보기 popup: opens with search, ONE 에르그·버피 제외 toggle pressed by default and ALL non-erg/burpee bars (not just top 12)',
              mp0['title'] == '전체 동작 보기' and mp0['hasSearch'] and mp0['bars'] == len(exp_all_noerg)
              and mp0['toggleP'] == 'true' and mp0['toggleText'] == '에르그·버피 제외' and mp0['oldButtons'] == 0
              and '에르그·버피 제외' in mp0['count'] and len(exp_all_noerg) > 12, (mp0['bars'], len(exp_all_noerg), mp0['count']))
        # 검색 필터
        page.fill('#popMovesSearch', 'squat')
        page.wait_for_timeout(150)
        mp_q = page.evaluate("() => ({names: [...document.querySelectorAll('#popMovesList .cy-move-name')].map(n => n.textContent), count: document.getElementById('popMovesCount').textContent})")
        check('PR61 전체 동작 보기 popup: search filters bars (squat) and shows 검색 N개 count',
              len(mp_q['names']) > 0 and all('squat' in n.lower() for n in mp_q['names']) and '검색' in mp_q['count'], mp_q)
        page.fill('#popMovesSearch', '')
        page.wait_for_timeout(120)
        # 에르그·버피 포함/제외 — 요약 토글과 상태 공유
        page.click('#popExcludeToggle')
        page.wait_for_timeout(200)
        mp_erg = page.evaluate("""() => ({
            popP: document.getElementById('popExcludeToggle') ? document.getElementById('popExcludeToggle').getAttribute('aria-pressed') : null,
            sumP: document.getElementById('cyExcludeToggle').getAttribute('aria-pressed'),
            bars: document.querySelectorAll('#popMovesList .cy-move').length,
            names: [...document.querySelectorAll('#popMovesList .cy-move-name')].map(n => n.textContent),
            count: document.getElementById('popMovesCount').textContent
        })""")
        exp_all_erg = expected_top(f8, t8, no_erg=False, limit=0)['top']
        check('PR61 전체 동작 보기 popup: tapping the toggle shows all movements including erg + Burpee and shares state with the summary toggle',
              mp_erg['popP'] == 'false' and mp_erg['sumP'] == 'false'
              and mp_erg['bars'] == len(exp_all_erg) and any(n in ('Row', 'Run', 'Ski', 'Bike', 'Erg') for n in mp_erg['names']) and 'Burpee' in mp_erg['names'],
              (mp_erg['bars'], len(exp_all_erg), mp_erg['count']))
        page.click('#popExcludeToggle')
        page.wait_for_timeout(200)
        # 막대 클릭 → 팝업 닫히며 달력 강조
        click_target = page.evaluate("() => { const b = document.querySelector('#popMovesList .cy-move'); return b ? b.getAttribute('data-movement') : ''; }")
        exp_target_dates = page.evaluate("""(a) => {
            const idxDays = {};
            for (const d of Object.keys(a.days)) {
                const v = a.days[d];
                if (v.holiday || v.classType === '휴강' || !String(v.body||'').trim()) continue;
                idxDays[d] = {date: d, classType: v.classType, title: v.title, body: v.body, holiday: false};
            }
            const idx = window.DOT_MOVEMENTS.buildOccurrenceIndex(idxDays);
            return ((idx.byMovement[a.name]) || []).map(o => o.date).sort();
        }""", {'days': {d: v for d, v in DAYS.items() if f8 <= d <= t8}, 'name': click_target})
        page.click('#popMovesList .cy-move[data-movement="%s"]' % click_target)
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(200)
        after_move_click = page.evaluate("""() => ({
            match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')),
            search: document.getElementById('cySearch').value,
            on: [...document.querySelectorAll('#cyTopMoves .cy-move.is-on')].map(b => b.getAttribute('data-movement')),
            popupHidden: document.getElementById('cyPopup').hidden,
            cycShown: !document.getElementById('cycleView').hidden
        })""")
        check('PR61 전체 동작 보기 popup: clicking a bar closes popup and highlights matching dates in the calendar',
              after_move_click['popupHidden'] and after_move_click['cycShown'] and after_move_click['match'] == exp_target_dates
              and after_move_click['search'] == click_target and after_move_click['on'] == [click_target], (click_target, len(after_move_click['match']), len(exp_target_dates)))
        page.click('#cySearchClear')
        page.wait_for_timeout(150)

        # ── 15-f) 표기 규칙 팝업 (③) — 내장 ON/OFF + 코치 규칙 CRUD + XSS/정규식 이스케이프 ──
        page.click('#cyRulesBtn')
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'rules'", timeout=4000)
        page.wait_for_timeout(250)
        rp0 = page.evaluate("""() => ({
            title: document.getElementById('cyPopupTitle').textContent,
            builtins: document.querySelectorAll('#popBuiltinList .rule-row').length,
            customRows: document.querySelectorAll('#popCustomList .rule-row').length,
            hasForm: !!document.getElementById('popRuleForm'),
            dlToggle: !!document.querySelector('#popBuiltinList .rule-toggle[data-builtin-id="deadlift-dl"]'),
            dlState: (document.querySelector('#popBuiltinList .rule-toggle[data-builtin-id="deadlift-dl"]') || {}).getAttribute ? document.querySelector('#popBuiltinList .rule-toggle[data-builtin-id="deadlift-dl"]').getAttribute('aria-pressed') : null
        })""")
        builtin_count = page.evaluate("() => window.DOT_MOVEMENTS.getBuiltinRules().length")
        check('PR61 표기 규칙 popup: lists builtin rules with ON/OFF toggles (builtin:<id>) + empty custom list + add form',
              rp0['title'] == '표기 규칙' and rp0['builtins'] == builtin_count and builtin_count > 60 and rp0['customRows'] == 0
              and rp0['hasForm'] and rp0['dlToggle'] and rp0['dlState'] == 'true', rp0)
        # 내장 규칙 끄기 (builtin:deadlift-dl)
        n_rule_posts = len([1 for k, p in srv.log if k == 'POST' and p.startswith('/api/wod-edit')])
        page.click('#popBuiltinList .rule-toggle[data-builtin-id="deadlift-dl"]')
        page.wait_for_function("() => document.querySelector('#popBuiltinList .rule-toggle[data-builtin-id=\"deadlift-dl\"]') && document.querySelector('#popBuiltinList .rule-toggle[data-builtin-id=\"deadlift-dl\"]').getAttribute('aria-pressed') === 'false' && !document.querySelector('#popBuiltinList .rule-toggle[data-builtin-id=\"deadlift-dl\"]').disabled", timeout=5000)
        page.wait_for_timeout(150)
        dl_off = page.evaluate("""() => ({
            pressed: document.querySelector('#popBuiltinList .rule-toggle[data-builtin-id="deadlift-dl"]').getAttribute('aria-pressed'),
            label: document.querySelector('#popBuiltinList .rule-row[data-rule-id="builtin:deadlift-dl"] .rule-label').className,
            norm: window.DOT_MOVEMENTS.normalizeText('BB Deadlift')
        })""")
        check('PR61 표기 규칙: turning builtin deadlift-dl OFF saves builtin:deadlift-dl and stops normalizing Deadlift→DL',
              dl_off['pressed'] == 'false' and 'is-off' in dl_off['label'] and dl_off['norm'] == 'BB Deadlift'
              and any(r['id'] == 'builtin:deadlift-dl' and r['enabled'] is False for r in srv.rules), dl_off)
        # 다시 켜기
        page.click('#popBuiltinList .rule-toggle[data-builtin-id="deadlift-dl"]')
        page.wait_for_function("() => document.querySelector('#popBuiltinList .rule-toggle[data-builtin-id=\"deadlift-dl\"]').getAttribute('aria-pressed') === 'true' && !document.querySelector('#popBuiltinList .rule-toggle[data-builtin-id=\"deadlift-dl\"]').disabled", timeout=5000)
        page.wait_for_timeout(150)
        check('PR61 표기 규칙: turning builtin back ON restores Deadlift→DL', page.evaluate("() => window.DOT_MOVEMENTS.normalizeText('BB Deadlift') === 'BB DL'"))
        # 폼 검증 — 빈 from
        page.click('#popRuleSave')
        page.wait_for_timeout(120)
        form_err = page.evaluate("() => ({msg: document.getElementById('popRuleMsg').textContent, hidden: document.getElementById('popRuleMsg').hidden})")
        check('PR61 표기 규칙: empty from shows inline validation error and does not POST',
              (not form_err['hidden']) and '바꿀 표기' in form_err['msg'] and len([1 for k, p in srv.log if k == 'POST']) - n_rule_posts == 2, form_err)
        # 추가 규칙 저장
        page.fill('#popRuleFrom', 'Foo Bar')
        page.fill('#popRuleTo', 'FB')
        page.fill('#popRuleNote', '테스트 규칙')
        page.click('#popRuleSave')
        page.wait_for_function("() => document.querySelectorAll('#popCustomList .rule-row').length === 1", timeout=5000)
        page.wait_for_timeout(150)
        rc1 = page.evaluate("""() => ({
            rows: document.querySelectorAll('#popCustomList .rule-row').length,
            label: document.querySelector('#popCustomList .rule-label').textContent,
            sub: (document.querySelector('#popCustomList .rule-sub') || {}).textContent || '',
            formFrom: document.getElementById('popRuleFrom').value,
            formTo: document.getElementById('popRuleTo').value,
            norm: window.DOT_MOVEMENTS.normalizeText('10 Foo Bar + 10 Push up'),
            stored: srv_rules_len
        })""".replace('srv_rules_len', str(len(srv.rules))))
        check('PR61 표기 규칙: adding a custom rule saves via pinned API, clears the form, and applies to 표기 정리',
              rc1['rows'] == 1 and rc1['label'] == 'Foo Bar → FB' and rc1['sub'] == '테스트 규칙'
              and rc1['formFrom'] == '' and rc1['formTo'] == '' and rc1['norm'] == '10 FB + 10 Push-up', rc1)
        custom_id = page.evaluate("() => document.querySelector('#popCustomList .rule-row').getAttribute('data-rule-id')")
        # 커스텀 규칙 끄기 → 정리 결과 원복
        page.click('#popCustomList .rule-toggle[data-custom-toggle="%s"]' % custom_id)
        page.wait_for_function("(id) => document.querySelector('#popCustomList .rule-toggle[data-custom-toggle=\"' + id + '\"]').getAttribute('aria-pressed') === 'false' && !document.querySelector('#popCustomList .rule-toggle[data-custom-toggle=\"' + id + '\"]').disabled", arg=custom_id, timeout=5000)
        page.wait_for_timeout(120)
        check('PR61 표기 규칙: custom rule OFF stops applying it', page.evaluate("() => window.DOT_MOVEMENTS.normalizeText('10 Foo Bar') === '10 Foo Bar'"))
        page.click('#popCustomList .rule-toggle[data-custom-toggle="%s"]' % custom_id)
        page.wait_for_function("(id) => document.querySelector('#popCustomList .rule-toggle[data-custom-toggle=\"' + id + '\"]').getAttribute('aria-pressed') === 'true' && !document.querySelector('#popCustomList .rule-toggle[data-custom-toggle=\"' + id + '\"]').disabled", arg=custom_id, timeout=5000)
        page.wait_for_timeout(120)
        # 수정 — 폼에 채워지고 수정 저장
        page.click('#popCustomList [data-custom-edit="%s"]' % custom_id)
        page.wait_for_timeout(200)
        edit_pre = page.evaluate("() => ({from: document.getElementById('popRuleFrom').value, to: document.getElementById('popRuleTo').value, note: document.getElementById('popRuleNote').value, head: document.querySelector('#popRuleForm .rule-form-head').textContent, cancel: !!document.getElementById('popRuleCancel')})")
        check('PR61 표기 규칙: 수정 opens prefilled edit form with 수정 취소', edit_pre['from'] == 'Foo Bar' and edit_pre['to'] == 'FB' and edit_pre['note'] == '테스트 규칙' and edit_pre['head'] == '규칙 수정' and edit_pre['cancel'], edit_pre)
        page.fill('#popRuleTo', 'FB2')
        page.click('#popRuleSave')
        page.wait_for_function("() => (document.querySelector('#popCustomList .rule-label') || {}).textContent === 'Foo Bar → FB2'", timeout=5000)
        page.wait_for_timeout(150)
        check('PR61 표기 규칙: 수정 저장 updates the rule and applies it', page.evaluate("() => window.DOT_MOVEMENTS.normalizeText('Foo Bar') === 'FB2' && document.querySelectorAll('#popCustomList .rule-row').length === 1"))
        # XSS — 규칙 문구에 HTML/스크립트를 넣어도 글자 그대로만 그린다
        xss_from = '<img src=x onerror=window.__xssHit=1>'
        xss_to = '<script>window.__xssHit=2</script>'
        page.fill('#popRuleFrom', xss_from)
        page.fill('#popRuleTo', xss_to)
        page.click('#popRuleSave')
        page.wait_for_function("() => document.querySelectorAll('#popCustomList .rule-row').length === 2", timeout=5000)
        page.wait_for_timeout(150)
        xss_res = page.evaluate("""() => ({
            hit: window.__xssHit || 0,
            imgInPopup: document.querySelectorAll('#cyPopup img, #cyPopup script').length,
            label: [...document.querySelectorAll('#popCustomList .rule-label')].map(n => n.textContent).filter(t => t.indexOf('img') >= 0)[0] || ''
        })""")
        check('PR61 표기 규칙: XSS payload in rule from/to is rendered as plain text (no img/script element, no script run)',
              xss_res['hit'] == 0 and xss_res['imgInPopup'] == 0 and xss_from in xss_res['label'], xss_res)
        # 정규식 이스케이프 — 정규식 메타문자가 든 규칙은 글자 그대로만 매칭
        page.fill('#popRuleFrom', 'a.b')
        page.fill('#popRuleTo', 'AB')
        page.click('#popRuleSave')
        page.wait_for_function("() => document.querySelectorAll('#popCustomList .rule-row').length === 3", timeout=5000)
        page.wait_for_timeout(120)
        re_esc = page.evaluate("() => ({lit: window.DOT_MOVEMENTS.normalizeText('a.b'), non: window.DOT_MOVEMENTS.normalizeText('axb')})")
        check('PR61 표기 규칙: regex metacharacters in from are escaped (a.b matches literal a.b only, not axb)', re_esc == {'lit': 'AB', 'non': 'axb'}, re_esc)
        # 삭제 — 확인 대화상자 수락 후 mock/시트에서 제거
        dialogs = []
        page.once('dialog', lambda d: (dialogs.append(d.message), d.accept()))
        page.click('#popCustomList [data-custom-delete="%s"]' % custom_id)
        page.wait_for_function("() => document.querySelectorAll('#popCustomList .rule-row').length === 2", timeout=5000)
        page.wait_for_timeout(120)
        check('PR61 표기 규칙: 삭제 confirms then removes the custom rule and stops applying it',
              len(dialogs) == 1 and custom_id in srv.rule_deleted and custom_id not in [r['id'] for r in srv.rules]
              and page.evaluate("() => window.DOT_MOVEMENTS.normalizeText('Foo Bar') === 'Foo Bar'"), (dialogs, srv.rule_deleted))
        # 남은 테스트 규칙 정리 (XSS/메타 규칙 2개 삭제)
        for _ in range(2):
            page.once('dialog', lambda d: d.accept())
            page.click('#popCustomList [data-custom-delete]')
            page.wait_for_timeout(350)
        page.wait_for_timeout(200)
        clean = page.evaluate("() => ({rows: document.querySelectorAll('#popCustomList .rule-row').length, norm: window.DOT_MOVEMENTS.normalizeText('10 Push up · BB Deadlift')})")
        check('PR61 표기 규칙: after deleting test rules the custom list is empty and builtin rules still work',
              clean['rows'] == 0 and clean['norm'] == '10 Push-up · BB DL', clean)
        # 팝업 닫기 (×) — 월간 보기 상태 유지
        page.click('#cyPopupClose')
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(150)
        after_rules = page.evaluate("() => ({cyc: !document.getElementById('cycleView').hidden && document.getElementById('tabCycleBtn').classList.contains('is-on'), rows: document.querySelectorAll('#cyGrid .cy-row').length, s8: document.getElementById('cySpan8').getAttribute('aria-pressed')})")
        check('PR61 표기 규칙 popup: × closes and 월간 보기 (8주) state is kept', after_rules['cyc'] and after_rules['rows'] == 8 and after_rules['s8'] == 'true', after_rules)
        check('PR61 rules API: all rule mutations went through POST /api/wod-edit with x-coach-pin (mock)', len(srv.rule_saved) >= 4 and len([1 for k, p in srv.log if k == 'POST' and p.startswith('/api/wod-edit')]) >= 6)

        # ── 15-g) 클로드 검수 반영: M1(토글 enabled만·updatedAt 충돌·없는 id) · M5(포커스 유지) · H1 미리보기 · M6(조성 중 Esc·포커스 트랩) · Low(문구·overscroll) ──
        builtin_payloads = [pl for pl in srv.rule_payloads if pl.get('id') == 'builtin:deadlift-dl']
        custom_toggle_payloads = [pl for pl in srv.rule_payloads if pl.get('action') == 'save_rule' and pl.get('id') == custom_id and 'from' not in pl]
        check('M1: builtin ON/OFF toggle sends only id+enabled(+updatedAt) — never from/to/note',
              len(builtin_payloads) == 2 and all(set(pl.keys()) <= {'kind', 'action', 'id', 'enabled', 'updatedAt'} for pl in builtin_payloads)
              and bool(builtin_payloads[1].get('updatedAt')), builtin_payloads)
        check('M1: custom ON/OFF toggle sends only id+enabled+updatedAt (no from/to/note)',
              len(custom_toggle_payloads) == 2 and all(set(pl.keys()) <= {'kind', 'action', 'id', 'enabled', 'updatedAt'} for pl in custom_toggle_payloads),
              custom_toggle_payloads)

        # M5 + H1 미리보기: 목록이 늦게 도착해도 폼 DOM·입력값·포커스 유지
        srv.rules_get_delay = 0.9
        page.click('#cyRulesBtn')
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'rules'", timeout=4000)
        page.wait_for_timeout(150)
        loading_state = page.evaluate("""() => ({
            hasForm: !!document.getElementById('popRuleForm'),
            loadingText: document.getElementById('popRulesError').textContent,
            desc: (document.querySelector('#cyPopupBody .pop-desc') || {}).textContent || ''
        })""")
        check('Low: rules popup desc no longer claims immediate apply on every device (mentions reopen/refresh)',
              '바로 적용' not in loading_state['desc'] and '새로고침' in loading_state['desc'] and loading_state['hasForm']
              and '불러오는 중' in loading_state['loadingText'], loading_state)
        page.evaluate("() => { window.__ruleFromNode = document.getElementById('popRuleFrom'); }")
        page.click('#popRuleFrom')
        page.keyboard.type('Squat')
        page.fill('#popRuleTo', 'Air Squat')
        page.click('#popRuleFrom')
        page.keyboard.press('End')
        prev_while_loading = page.evaluate("() => ({items: document.querySelectorAll('#popRulePreview .rule-preview-item').length, count: (document.querySelector('#popRulePreview .rule-preview-count') || {}).textContent || '', after: [...document.querySelectorAll('#popRulePreview .rule-preview-after')].map(e => e.textContent), active: document.activeElement.id})")
        check('H1: rule form shows live 치환 미리보기 (loaded WOD before→after sample)',
              prev_while_loading['items'] >= 1 and '바뀌' in prev_while_loading['count'] and any('Air Squat' in a for a in prev_while_loading['after']), prev_while_loading)
        page.wait_for_function("() => document.getElementById('popRulesError') && document.getElementById('popRulesError').textContent.indexOf('불러오는 중') < 0 && document.querySelectorAll('#popBuiltinList .rule-row').length > 60", timeout=6000)
        page.wait_for_timeout(120)
        after_load = page.evaluate("""() => ({
            sameNode: window.__ruleFromNode === document.getElementById('popRuleFrom'),
            active: document.activeElement.id, from: document.getElementById('popRuleFrom').value, to: document.getElementById('popRuleTo').value,
            builtins: document.querySelectorAll('#popBuiltinList .rule-row').length,
            previewItems: document.querySelectorAll('#popRulePreview .rule-preview-item').length
        })""")
        check('M5: delayed rules list arrival rebuilds only lists — form DOM node, typed values and focus stay',
              after_load['sameNode'] and after_load['active'] == 'popRuleFrom' and after_load['from'] == 'Squat' and after_load['to'] == 'Air Squat'
              and after_load['builtins'] > 60 and after_load['previewItems'] >= 1, after_load)
        srv.rules_get_delay = 0

        # H1: Squat → Air Squat 저장 후 두 번 적용해도 'Air Air Squat' 이 되지 않는다 (멱등)
        page.click('#popRuleSave')
        page.wait_for_function("() => document.querySelectorAll('#popCustomList .rule-row').length === 1", timeout=5000)
        page.wait_for_timeout(150)
        idem = page.evaluate("""() => {
            const once = window.DOT_MOVEMENTS.normalizeText('10 Squat + 5 Push up');
            return { once: once, twice: window.DOT_MOVEMENTS.normalizeText(once), air: window.DOT_MOVEMENTS.normalizeText('Air Squat') };
        }""")
        check('H1: Squat → Air Squat is idempotent (10 Squat → 10 Air Squat, Air Squat stays Air Squat)',
              idem['once'] == '10 Air Squat + 5 Push-up' and idem['twice'] == idem['once'] and idem['air'] == 'Air Squat', idem)
        cid2 = page.evaluate("() => document.querySelector('#popCustomList .rule-row').getAttribute('data-rule-id')")

        # M1 충돌: 다른 기기가 먼저 바꾼 것처럼 서버 updatedAt 을 바꾼 뒤 토글 → 409 · 안내 · 최신 목록 재조회
        for r in srv.rules:
            if r['id'] == cid2:
                r['updatedAt'] = '2099-01-01T00:00:00.000Z'
        gets_before_conflict = len([1 for k, pth in srv.log if k == 'GET' and 'kind=rules' in pth])
        page.click('#popCustomList .rule-toggle[data-custom-toggle="%s"]' % cid2)
        page.wait_for_function("() => !document.getElementById('popRuleMsg').hidden && document.getElementById('popRuleMsg').textContent.indexOf('먼저') >= 0", timeout=5000)
        page.wait_for_timeout(350)
        conflict_res = page.evaluate("""() => ({
            msg: document.getElementById('popRuleMsg').textContent,
            pressed: document.querySelector('#popCustomList .rule-toggle[data-custom-toggle="%s"]').getAttribute('aria-pressed'),
            rows: document.querySelectorAll('#popCustomList .rule-row').length
        })""" % cid2)
        gets_after_conflict = len([1 for k, pth in srv.log if k == 'GET' and 'kind=rules' in pth])
        row_after_conflict = [r for r in srv.rules if r['id'] == cid2][0]
        conflict_payload = [pl for pl in srv.rule_payloads if pl.get('id') == cid2 and pl.get('enabled') is False][-1]
        check('M1: stale updatedAt toggle gets 409 conflict — message shown, toggle not applied, latest list refetched',
              '먼저' in conflict_res['msg'] and conflict_res['pressed'] == 'true' and row_after_conflict['enabled'] is True
              and gets_after_conflict > gets_before_conflict and conflict_payload.get('updatedAt') != '2099-01-01T00:00:00.000Z', (conflict_res, gets_before_conflict, gets_after_conflict, conflict_payload))

        # M1 없는 id: 다른 기기가 규칙을 지운 뒤 토글 → not_found · 삭제된 규칙이 되살아나지 않는다
        srv.rules = [r for r in srv.rules if r['id'] != cid2]
        page.click('#popCustomList .rule-toggle[data-custom-toggle="%s"]' % cid2)
        page.wait_for_function("() => !document.getElementById('popRuleMsg').hidden && document.getElementById('popRuleMsg').textContent.indexOf('찾을 수 없') >= 0", timeout=5000)
        page.wait_for_timeout(350)
        gone_res = page.evaluate("() => ({rows: document.querySelectorAll('#popCustomList .rule-row').length, msg: document.getElementById('popRuleMsg').textContent})")
        check('M1: toggling a rule deleted on another device returns not_found, shows message and does not recreate it',
              gone_res['rows'] == 0 and '찾을 수 없' in gone_res['msg'] and not any(r['id'] == cid2 for r in srv.rules), gone_res)

        # Low: 팝업 CSS overscroll-behavior: contain (배경 스크롤 완화)
        ov_css = page.evaluate("""() => ({
            backdrop: getComputedStyle(document.getElementById('cyPopup')).overscrollBehavior,
            sheet: getComputedStyle(document.getElementById('cyPopupSheet')).overscrollBehavior,
            body: getComputedStyle(document.getElementById('cyPopupBody')).overscrollBehavior
        })""")
        check('Low: popup backdrop/sheet/body CSS use overscroll-behavior: contain', all(v == 'contain' for v in ov_css.values()), ov_css)

        # M6: 한글 조합 중(e.isComposing / keyCode 229) Esc 는 닫히지 않는다
        page.evaluate("() => { const e = new KeyboardEvent('keydown', {key: 'Escape', isComposing: true, bubbles: true}); document.dispatchEvent(e); }")
        page.wait_for_timeout(80)
        esc_comp1 = page.evaluate("() => !document.getElementById('cyPopup').hidden")
        page.evaluate("() => { const e = new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}); Object.defineProperty(e, 'keyCode', {get: function () { return 229; }}); document.dispatchEvent(e); }")
        page.wait_for_timeout(80)
        esc_comp2 = page.evaluate("() => !document.getElementById('cyPopup').hidden")
        check('M6: Escape during Korean composition (isComposing / keyCode 229) does not close the popup', esc_comp1 and esc_comp2, (esc_comp1, esc_comp2))
        page.keyboard.press('Escape')
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)

        # M6: 포커스 트랩 — Tab/Shift+Tab 이 팝업 밖으로 나가지 않고 순환
        pick_date = None
        for ds in range_dates(f8, t8):
            if DAYS.get(ds):
                pick_date = ds
                break
        page.click('#cyGrid .cy-cell[data-date="%s"] .cy-more' % pick_date)
        page.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=4000)
        page.wait_for_timeout(150)
        after_open_focus = page.evaluate("() => document.activeElement.id")
        page.keyboard.press('Tab')
        tab1 = page.evaluate("() => ({id: document.activeElement.id, inside: document.getElementById('cyPopupSheet').contains(document.activeElement)})")
        page.focus('#cyPopupClose')
        page.keyboard.press('Shift+Tab')
        shiftwrap = page.evaluate("() => ({id: document.activeElement.id, inside: document.getElementById('cyPopupSheet').contains(document.activeElement)})")
        page.keyboard.press('Tab')
        tabwrap = page.evaluate("() => ({id: document.activeElement.id})")
        check('M6: focus trap cycles Tab / Shift+Tab inside the popup (never leaves the dialog)',
              tab1['inside'] and tab1['id'] == 'cyPopupClose' and shiftwrap['inside'] and shiftwrap['id'] != 'cyPopupClose'
              and shiftwrap['id'] in ('popOpenEdit', 'popOpenSpecial') and tabwrap['id'] == 'cyPopupClose', (after_open_focus, tab1, shiftwrap, tabwrap))
        page.keyboard.press('Escape')
        page.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        page.wait_for_timeout(120)

        # ── 16) 화이트 테마 · 금색/샴페인 미사용 ──
        page.goto(base + '/edit?date=' + f8, wait_until='domcontentloaded')
        page.wait_for_timeout(700)
        tab_controls = page.evaluate("() => ({wod: document.getElementById('tabWodBtn').getAttribute('aria-controls'), special: document.getElementById('tabSpecialBtn').getAttribute('aria-controls'), cycle: document.getElementById('tabCycleBtn').getAttribute('aria-controls')})")
        check('Low: mode tabs have aria-controls linked to their panels', tab_controls == {'wod': 'formFields', 'special': 'formFields', 'cycle': 'cycleView'}, tab_controls)
        page.click('#tabCycleBtn')
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        # M4 — 데스크톱(≥820px)은 요약이 항상 펩쳐 있어야 하고 토글 버튼은 숨겨진다
        dsk_sum = page.evaluate("""() => { const s = document.getElementById('cySummary'); const t = document.getElementById('cySummaryToggle'); return {sumDisp: getComputedStyle(s).display, sumHidden: s.hidden, collapsedClass: s.classList.contains('is-collapsed'), toggleDisp: getComputedStyle(t).display}; }""")
        check('M4: desktop (>=820) summary always expanded and toggle hidden', dsk_sum['sumDisp'] == 'flex' and (not dsk_sum['sumHidden']) and dsk_sum['collapsedClass'] and dsk_sum['toggleDisp'] == 'none', dsk_sum)
        page.click('#brandLogo')
        # 테마 전환은 body background transition(0.18s)이 끝난 뒤 배경색을 검증한다 (flaky 방지)
        page.wait_for_function("() => document.documentElement.getAttribute('data-theme') === 'white' && getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)'", timeout=4000)
        page.wait_for_timeout(60)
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
        page.wait_for_function("() => document.documentElement.getAttribute('data-theme') === 'dark' && getComputedStyle(document.body).backgroundColor !== 'rgb(255, 255, 255)'", timeout=4000)

        # ── 16-b) Low: 스페셜 저장 성공 시 주기화 메모리 캐시 무효화 → 다음 진입때 fresh 재조회 ──
        page.click('#tabSpecialBtn')
        page.wait_for_function("() => !document.getElementById('specialNote').hidden && !document.getElementById('formFields').hidden", timeout=6000)
        page.evaluate("""() => {
            const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
            set('titleInput', '금요일 스페셜');
            set('bodyInput', '1. 10 KB Swing');
        }""")
        page.click('#saveBtn')
        page.wait_for_function("() => !document.getElementById('savedBox').hidden", timeout=6000)
        check('special save POST handled (no regular WOD overwrite)', bool(srv.special_saved) and srv.special_saved[-1] == f8 and DAYS[f8]['title'] != '금요일 스페셜', (srv.special_saved, DAYS[f8]['title']))
        n_spec_before = len(cycle_gets(f8, t8))
        page.click('#tabCycleBtn')
        page.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('cyState').hidden", timeout=8000)
        page.wait_for_timeout(150)
        spec_reqs = cycle_gets(f8, t8)[n_spec_before:]
        check('Low: after special save, next 월간 보기 entry refetches range with fresh (cache cleared)', len(spec_reqs) == 1 and 'fresh=' in spec_reqs[0] and 'bodies=1' in spec_reqs[0], spec_reqs)

        # ── 16-c) Low: 잠금 화면 표시 중에는 cycle-mode 해제되어 원래 폭을 사용한다 ──
        page.click('#lockNowBtn')
        page.wait_for_function("() => !document.getElementById('lockScreen').hidden", timeout=4000)
        page.wait_for_timeout(80)
        locked = page.evaluate("() => ({cycleMode: document.body.classList.contains('cycle-mode'), shell: Math.round(document.querySelector('.shell').getBoundingClientRect().width)})")
        check('Low: lock screen drops cycle-mode and restores normal shell width', (not locked['cycleMode']) and locked['shell'] <= 1061, locked)
        page.fill('#pinInput', '1234')
        page.click('#lockBtn')
        page.wait_for_function("() => !document.getElementById('editorScreen').hidden", timeout=6000)
        page.wait_for_timeout(200)
        unlocked = page.evaluate("() => ({cycleMode: document.body.classList.contains('cycle-mode'), shell: Math.round(document.querySelector('.shell').getBoundingClientRect().width), cyc: !document.getElementById('cycleView').hidden})")
        check('Low: unlocking back on 월간 보기 restores cycle-mode width', unlocked['cycleMode'] and unlocked['shell'] >= 1340 and unlocked['cyc'], unlocked)

        # 정적 검사: 주기화 CSS 에 샴페인(--accent·e6d5b8)·금색 없음, 주기화 JS 에 innerHTML 없음
        # (인라인 <style>/<script> 는 edit/styles.css · edit/app.js 로 분리돼 있다)
        html = open(os.path.join(ROOT, 'edit/index.html'), encoding='utf-8').read()
        css_src = open(os.path.join(ROOT, 'edit/styles.css'), encoding='utf-8').read()
        js_src = open(os.path.join(ROOT, 'edit/app.js'), encoding='utf-8').read()
        page_src = html + css_src + js_src
        cy_css = css_src[css_src.index('/edit 월간 보기 주기화 보기'):]
        cy_js = js_src[js_src.index('월간 보기 (3번째 탭, 주기화)'):js_src.index('날짜·탭이 바뀔 때 본문 도우미 상태를 초기화')]
        bad = [tok for tok in ('--accent', 'e6d5b8', 'E6D5B8', 'gold', '#d4af37', 'champagne') if tok in cy_css]
        check('new cycle CSS uses no champagne/gold accent tokens', not bad, bad)
        check('new cycle JS builds DOM without innerHTML', 'innerHTML' not in cy_js, 'innerHTML found')
        check('edit page uses WOD wording only (no 와드) and 월간 보기 tab (no 월간·8주)',
              page_src.count('와드') == 0 and '와드' not in cy_js and '<title>WOD 편집 · 데이오브 트레이닝 모란점</title>' in html and 'name="description"' in html
              and '정규 WOD' in page_src and '월간 보기' in page_src and '월간·8주' not in page_src and '일부만' not in page_src,
              (page_src.count('와드'), page_src.count('월간·8주')))
        mv_src = open(os.path.join(ROOT, 'edit/movements.js'), encoding='utf-8').read()
        mv_ver = (re.search(r"var VERSION = '([^']+)'", mv_src) or [None, ''])[1]
        check('movements.js script tag carries ?v= cache-busting matching VERSION',
              bool(mv_ver) and ('<script src="/edit/movements.js?v=' + mv_ver + '"></script>') in html
              and html.count('/edit/movements.js?') == 1,
              (mv_ver, re.findall(r'<script src="/edit/movements\.js[^"]*"', html)))
        check('v1.10.0: movements.js VERSION is 1.10.0 and script tag is ?v=1.10.0',
              mv_ver == '1.10.0' and '<script src="/edit/movements.js?v=1.10.0"></script>' in html, mv_ver)
        check('v1.8.1: edit assets split to /edit/styles.css + /edit/app.js with matching ?v= cache-bust (v1.11.0 bundle)',
              '<link rel="stylesheet" href="/edit/styles.css?v=1.11.0">' in html
              and '<script src="/edit/app.js?v=1.11.0"></script>' in html
              and html.count('<style') == 0 and '</style>' not in html,
              (mv_ver, re.findall(r'(?:href|src)="/edit/(?:styles\.css|app\.js)[^"]*"', html)))
        check('desktop context: no page errors', len(errors) == 0, errors[:3])
        ctx.close()

        # ── 18) PC 가로폭 확장 — 월간 보기 탭에서만, 1440px 기준 ──
        ctxw = browser.new_context(viewport={'width': 1440, 'height': 900})
        ctxw.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxw.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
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
        check('1440px: 월간 보기 tab widens container past the normal tab (>= 1400px, margins <= 16px)', w_c4['shell'] >= 1400 and w_c4['shell'] > w_norm['shell'] + 200 and w_c4['left'] <= 16 and w_c4['right'] >= 1424, (w_norm['shell'], w_c4))
        check('1440px: width stays expanded in 8주 mode', w_c8['shell'] == w_c4['shell'] and w_c8['rows'] == 8, (w_c8, w_c4))
        check('1440px: switching back to 정규 WOD restores the original width', w_back['shell'] == w_norm['shell'] and w_back['shell'] == 1060, (w_back, w_norm))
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
                bodyClamp: (() => { const v = body ? getComputedStyle(body).webkitLineClamp : ''; return (v && v !== 'none') ? parseInt(v, 10) : null; })(),
                titleClamp: (() => { const v = title ? getComputedStyle(title).webkitLineClamp : ''; return (v && v !== 'none') ? parseInt(v, 10) : null; })(),
                cellW: (() => { const c = document.querySelector(vis + ' .cy-cell, ' + vis + ' .cy-card'); return c ? Math.round(c.getBoundingClientRect().width * 10) / 10 : null; })(),
                longVisible: (lb && ln) ? Math.round(lb.clientHeight / parseFloat(getComputedStyle(ln).lineHeight)) : null
            };
        }"""
        widths = [320, 390, 820, 1024, 1366, 1440, 1920]
        ov_results = []
        for wv in widths:
            cx = browser.new_context(viewport={'width': wv, 'height': 900})
            cx.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
            cx.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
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
                     if (wv >= 1024 and not (r4['bodyClamp'] is None and r8['bodyClamp'] is None and r4['titleClamp'] is None and r8['titleClamp'] is None))
                     or (wv < 1024 and not (r4['bodyClamp'] is not None and r4['bodyClamp'] >= 4 and r8['bodyClamp'] == 3 and r4['titleClamp'] == 3 and r8['titleClamp'] == 2))]
        check('every width: >=1024 Excel full text (no clamp) · <1024 4주 body clamp >= 4 · title 3 / 8주 body 3 · title 2', not clamp_bad, clamp_bad)
        line_bad = []
        for wv, r4, r8 in ov_results:
            if wv >= 1024:
                if r4['longVisible'] != 6 or r8['longVisible'] != 6: line_bad.append((wv, '4주', r4['longVisible'], '8주', r8['longVisible']))
            else:
                if not (r4['longVisible'] is not None and r4['longVisible'] >= 4 and r8['longVisible'] is not None and r8['longVisible'] <= 3):
                    line_bad.append((wv, '4주', r4['longVisible'], '8주', r8['longVisible']))
        check('every width: >=1024 full 6 lines · <1024 4–5 lines in 4주, <= 3 lines in 8주', not line_bad, line_bad)
        tab820 = next(r4 for wv, r4, r8 in ov_results if wv == 820)
        check('820px tablet: 6-column grid fits with usable cells (>= 118px) and no label overflow', tab820['gridDisp'] == 'flex' and tab820['cellW'] >= 118 and tab820['weeklabOver'] == 0 and tab820['overflow'] <= 1, (tab820['cellW'], tab820['weeklabOver'], tab820['overflow']))

        # ── 17) 모바일 (<820px): 주별 세로 카드 리스트 ──
        ctxm = browser.new_context(viewport={'width': 390, 'height': 844})
        ctxm.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxm.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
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
        mtb = pm.evaluate("""() => {
            const tb = document.querySelector('.cy-toolbar');
            const kids = tb ? [...tb.children].map(c => { const b = c.getBoundingClientRect(); return {cls: String(c.className || ''), left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), bottom: Math.round(b.bottom), mid: (b.top + b.bottom) / 2, w: Math.round(b.width)}; }) : [];
            const centers = kids.map(k => k.mid);
            const r = tb ? tb.getBoundingClientRect() : null;
            return {
                exists: !!tb,
                singleRow: kids.length === 3 && (Math.max.apply(null, centers) - Math.min.apply(null, centers) <= 2),
                within: kids.every(k => k.left >= 0 && k.right <= window.innerWidth + 0.5),
                overflowX: tb ? tb.scrollWidth - tb.clientWidth : -1,
                tbH: r ? Math.round(r.height) : null,
                labels: ['cySpan1','cySpan4','cySpan8'].map(id => (document.getElementById(id) || {}).textContent),
                sp: (document.getElementById('cySpecialToggle') || {}).textContent,
                rules: (document.getElementById('cyRulesBtn') || {}).textContent,
                kids: kids.map(k => [k.cls.split(' ')[0], k.left, k.right, Math.round(k.w)])
            };
        }""")
        check('PR61 mobile 390px: top toolbar [1주|4주|8주] + [스페셜] + [표기 규칙] fits one line without overflow',
              mtb['exists'] and mtb['singleRow'] and mtb['within'] and mtb['overflowX'] <= 0
              and mtb['labels'] == ['1주', '4주', '8주'] and mtb['sp'] == '스페셜' and mtb['rules'] == '표기 규칙'
              and mtb['tbH'] is not None and mtb['tbH'] <= 44, mtb)
        # M4 — 모바일 초기 요약 접힘 · 토글 · 터치 높이
        ms = pm.evaluate("""() => { const s = document.getElementById('cySummary'); const t = document.getElementById('cySummaryToggle'); return {sumDisp: getComputedStyle(s).display, collapsed: s.classList.contains('is-collapsed'), toggleDisp: getComputedStyle(t).display, toggleText: t.textContent.trim(), toggleExp: t.getAttribute('aria-expanded')}; }""")
        check('M4: mobile default summary collapsed with 요약 보기 toggle', ms['sumDisp'] == 'none' and ms['collapsed'] and ms['toggleDisp'] != 'none' and ms['toggleText'] == '요약 보기' and ms['toggleExp'] == 'false', ms)
        pm.click('#cySummaryToggle')
        pm.wait_for_timeout(120)
        ms_open = pm.evaluate("""() => { const s = document.getElementById('cySummary'); const t = document.getElementById('cySummaryToggle'); const chips = [...document.querySelectorAll('#cyTypeChips .cy-chip')].map(c => Math.round(c.getBoundingClientRect().height)); const moves = [...document.querySelectorAll('#cyTopMoves .cy-move')].map(c => Math.round(c.getBoundingClientRect().height)); return {sumDisp: getComputedStyle(s).display, toggleText: t.textContent.trim(), toggleExp: t.getAttribute('aria-expanded'), chips: chips, moves: moves, labels: [...document.querySelectorAll('#cyTopMoves .cy-move-count')].map(c => c.textContent.trim())}; }""")
        check('M4: 요약 보기 expands summary and switches button to 요약 접기', ms_open['sumDisp'] == 'flex' and ms_open['toggleText'] == '요약 접기' and ms_open['toggleExp'] == 'true', ms_open)
        check('Low: mobile chip/move touch targets are >= 38px tall', bool(ms_open['chips']) and bool(ms_open['moves']) and min(ms_open['chips']) >= 38 and min(ms_open['moves']) >= 38, (ms_open['chips'], ms_open['moves']))
        check('Low: mobile TOP count uses 일 label', bool(ms_open['labels']) and all(l.endswith('일') for l in ms_open['labels']), ms_open['labels'][:3])
        # M5 — 모바일 필터 시 비일치 카드 opacity 0.44
        pm.fill('#cySearch', 'Burpee')
        pm.wait_for_timeout(320)
        mop = pm.evaluate("() => { const c = document.querySelector('#cyList .cy-card.is-dim'); return {dim: document.querySelectorAll('#cyList .cy-card.is-dim').length, op: c ? getComputedStyle(c).opacity : null}; }")
        check('M5: mobile dimmed cards use opacity 0.44', mop['dim'] > 0 and mop['op'] == '0.44', mop)
        pm.click('#cySearchClear')
        pm.wait_for_timeout(150)
        pm.click('#cySummaryToggle')
        pm.wait_for_timeout(100)
        ms_closed = pm.evaluate("() => ({disp: getComputedStyle(document.getElementById('cySummary')).display, text: document.getElementById('cySummaryToggle').textContent.trim()})")
        check('M4: 요약 접기 collapses summary again', ms_closed['disp'] == 'none' and ms_closed['text'] == '요약 보기', ms_closed)
        check('mobile 4주: readable card body (clamp 5, >= 12.5px, 6-line day shows 4–5 lines)', mo['bodyClamp'] == 5 and mo['titleClamp'] == 3 and mo['snipFont'] >= 12.5 and mo['titleFont'] >= 13 and mo['longSnips'] == 5 and mo['longVisible'] >= 4, (mo['bodyClamp'], mo['snipFont'], mo['titleFont'], mo['longSnips'], mo['longVisible']))
        # 모바일 카드의 스페셜 1줄 배지 — 배지를 탭하면 스페셜 클래스 탭으로 이동
        mo_sp = pm.evaluate("""(a) => {
            const card = document.querySelector('#cyList .cy-card[data-date="' + a.d + '"]');
            const b = card ? card.querySelector('.cy-spbadge') : null;
            const cs = b ? getComputedStyle(b) : null;
            const plain = document.querySelector('#cyList .cy-card[data-date="' + a.plain + '"]');
            return {exists: !!b, text: b ? b.textContent : '', tag: b ? b.tagName : '', type: b ? b.getAttribute('type') : '',
                    ws: cs ? cs.whiteSpace : '', ov: cs ? cs.overflow : '', to: cs ? cs.textOverflow : '',
                    isLast: !!(b && card && card.lastElementChild === b),
                    plainBadge: plain ? plain.querySelectorAll('.cy-spbadge').length : -1,
                    cardTag: card ? card.tagName : '', main: card && card.querySelector('.cy-main') ? card.querySelector('.cy-main').tagName : ''};
        }""", {'d': SP_OVERLAP1, 'plain': iso(a0 + timedelta(days=1))})
        check('mobile card: special day shows 1-line "+ 스페셜 · 제목" badge button at the bottom; plain card has none',
              mo_sp['exists'] and mo_sp['tag'] == 'BUTTON' and mo_sp['type'] == 'button'
              and mo_sp['text'] == '+ 스페셜 · ' + SPECIALS[SP_OVERLAP1]['title']
              and mo_sp['ws'] == 'nowrap' and mo_sp['ov'] == 'hidden' and mo_sp['to'] == 'ellipsis'
              and mo_sp['isLast'] and mo_sp['plainBadge'] == 0 and mo_sp['cardTag'] == 'DIV' and mo_sp['main'] == 'BUTTON', mo_sp)
        pm.click('#cyList .cy-card[data-date="%s"] .cy-spbadge' % SP_OVERLAP1)
        pm.wait_for_function("() => document.getElementById('tabSpecialBtn').classList.contains('is-on') && !document.getElementById('formFields').hidden", timeout=6000)
        msp = pm.evaluate("() => ({date: document.getElementById('dateInput').value, title: document.getElementById('titleInput').value, body: document.getElementById('bodyInput').value, cyc: document.getElementById('cycleView').hidden})")
        check('mobile: tapping the special badge opens 스페셜 클래스 for that date with its special title/body',
              msp['date'] == SP_OVERLAP1 and msp['title'] == SPECIALS[SP_OVERLAP1]['title'] and msp['body'] == SPECIALS[SP_OVERLAP1]['body'] and msp['cyc'], msp)
        pm.click('#tabCycleBtn')
        pm.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        pm.wait_for_timeout(150)
        mobile_pick = None
        for ds in range_dates(f4, t4):
            if DAYS.get(ds):
                mobile_pick = ds
                break
        pm.click('#cyList .cy-card[data-date="%s"]' % mobile_pick)
        pm.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=6000)
        pm.wait_for_timeout(120)
        msheet = pm.evaluate("""() => {
            const sh = document.getElementById('cyPopupSheet').getBoundingClientRect();
            return {
                bottomGap: Math.round(window.innerHeight - sh.bottom),
                width: Math.round(sh.width),
                topRadius: getComputedStyle(document.getElementById('cyPopupSheet')).borderTopLeftRadius,
                bottomRadius: getComputedStyle(document.getElementById('cyPopupSheet')).borderBottomLeftRadius,
                isBottomSheet: Math.abs(window.innerHeight - sh.bottom) <= 1,
                popupOpenClass: document.body.classList.contains('popup-open')
            };
        }""")
        check('PR61 mobile date popup: bottom sheet pinned to the bottom, full width, rounded top corners, not a new window',
              msheet['width'] == 390 and msheet['bottomGap'] <= 1 and msheet['isBottomSheet']
              and msheet['bottomRadius'] == '0px' and msheet['popupOpenClass'], msheet)
        # ── v1.8.3 모바일 390px — 손잡이 표시 · 30px 원복 · 90px 닫힘 · 가로 넘침 0 ──
        mhd = pm.evaluate("""() => {
            const h = document.getElementById('cyPopupHandle');
            const bar = h ? h.querySelector('.popup-handle-bar') : null;
            const sh = document.getElementById('cyPopupSheet').getBoundingClientRect();
            const hb = h ? h.getBoundingClientRect() : null;
            const bb = bar ? bar.getBoundingClientRect() : null;
            return {
                h: hb ? Math.round(hb.height) : 0, barW: bb ? Math.round(bb.width) : 0,
                visible: !!(hb && hb.top >= 0 && hb.bottom <= window.innerHeight + 0.5 && hb.width > 0),
                barInside: !!(bb && bb.left >= 0 && bb.right <= window.innerWidth + 0.5),
                sheetW: Math.round(sh.width), overflow: document.documentElement.scrollWidth - window.innerWidth
            };
        }""")
        check('v1.8.4 mobile 390px: swipe handle is visible at the top of the bottom sheet with no horizontal overflow',
              mhd['h'] == 24 and 30 <= mhd['barW'] <= 44 and mhd['visible'] and mhd['barInside'] and mhd['sheetW'] == 390 and mhd['overflow'] <= 1, mhd)
        mhbox = pm.evaluate("() => { const r = document.getElementById('cyPopupHandle').getBoundingClientRect(); return {x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2}; }")
        pm.mouse.move(mhbox['x'], mhbox['y']); pm.mouse.down(); pm.mouse.move(mhbox['x'], mhbox['y'] + 30); pm.wait_for_timeout(220); pm.mouse.up()
        pm.wait_for_timeout(360)
        m30 = pm.evaluate("() => { const s = document.getElementById('cyPopupSheet'); return {hidden: document.getElementById('cyPopup').hidden, tr: s.style.transform, tf: getComputedStyle(s).transform, cls: s.className}; }")
        check('v1.8.4 mobile 390px: slow 30px handle drag springs back and keeps the bottom sheet open',
              (not m30['hidden']) and m30['tr'] == '' and m30['tf'] == 'none' and 'is-settling' not in m30['cls'].split(), m30)
        timed_drag(pm, mhbox['x'], mhbox['y'], 110, steps=10, step_ms=40)
        pm.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        pm.wait_for_timeout(150)
        m90 = pm.evaluate("() => ({hidden: document.getElementById('cyPopup').hidden, cyc: !document.getElementById('cycleView').hidden && document.getElementById('tabCycleBtn').classList.contains('is-on'), overflow: document.documentElement.scrollWidth - window.innerWidth})")
        check('v1.8.4 mobile 390px: 110px handle drag (>= 100px) closes the bottom sheet and stays on 월간 보기 with no overflow',
              m90['hidden'] and m90['cyc'] and m90['overflow'] <= 1, m90)
        # 다음 흐름(전체 편집 열기)을 위해 같은 카드로 팝업을 다시 연다
        pm.click('#cyList .cy-card[data-date="%s"]' % mobile_pick)
        pm.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=6000)
        pm.wait_for_timeout(120)
        pm.click('#popOpenEdit')
        pm.wait_for_function("() => !document.getElementById('formFields').hidden && document.getElementById('cycleView').hidden", timeout=6000)
        mv = pm.evaluate("() => ({dateVal: document.getElementById('dateInput').value, tabOn: document.getElementById('tabWodBtn').classList.contains('is-on')})")
        check('mobile: tapping a day card opens that date in 정규 WOD', mv['dateVal'] == mobile_pick and mv['tabOn'], mv)

        # 모바일 8주 전환: 8주 × 6일 · 본문 3줄 · 넘침 없음
        pm.click('#tabCycleBtn')
        pm.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        pm.click('#cySpan8')
        pm.wait_for_function("() => document.querySelectorAll('#cyList .cy-week').length === 8 && document.getElementById('cyState').hidden", timeout=6000)
        pm.wait_for_timeout(150)
        mo8 = pm.evaluate(MO_JS, six_d)
        check('mobile 8주: 8 week sections × 6 cards, compact body clamp 3 / title 2', mo8['weeks'] == 8 and mo8['cards'] == 48 and mo8['bodyClamp'] == 3 and mo8['titleClamp'] == 2 and mo8['longVisible'] <= 3, (mo8['weeks'], mo8['cards'], mo8['bodyClamp'], mo8['titleClamp'], mo8['longVisible']))
        check('mobile 8주: no horizontal overflow', not mo8['overflow'], mo8['overflow'])
        mo8b = pm.evaluate("(d) => { const b = document.querySelector('#cyList .cy-card[data-date=\"' + d + '\"] .cy-spbadge'); return {exists: !!b, text: b ? b.textContent : ''}; }", SP_OVERLAP2)
        check('mobile 8주: overlap day badge still shown in compact cards', mo8b['exists'] and mo8b['text'] == '+ 스페셜 · ' + SPECIALS[SP_OVERLAP2]['title'], mo8b)
        mobile_pick8 = None
        for ds in range_dates(f8, t8):
            if DAYS.get(ds):
                mobile_pick8 = ds
                break
        pm.click('#cyList .cy-card[data-date="%s"]' % mobile_pick8)
        pm.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=6000)
        pm.wait_for_timeout(120)
        pm.click('#popOpenEdit')
        pm.wait_for_function("() => !document.getElementById('formFields').hidden && document.getElementById('cycleView').hidden", timeout=6000)
        mv8 = pm.evaluate("() => ({dateVal: document.getElementById('dateInput').value, tabOn: document.getElementById('tabWodBtn').classList.contains('is-on')})")
        check('mobile 8주: tapping a day card opens that date in 정규 WOD', mv8['dateVal'] == mobile_pick8 and mv8['tabOn'], mv8)
        # M4 — '오늘' 클릭 시 모바일에서 이번 주 카드로 부드럽게 스크롤
        pm.click('#tabCycleBtn')
        pm.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('cyState').hidden", timeout=6000)
        pm.evaluate("() => document.getElementById('cyNext').click()")
        pm.wait_for_function("() => document.getElementById('cyState').hidden", timeout=6000)
        pm.wait_for_timeout(250)
        pm.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
        pm.wait_for_timeout(120)
        y_before = pm.evaluate("() => Math.round(window.scrollY)")
        pm.evaluate("() => document.getElementById('cyToday').click()")
        pm.wait_for_timeout(1100)
        sc = pm.evaluate("""() => { const w = document.querySelector('#cyList .cy-week.is-thisweek'); const r = w ? w.getBoundingClientRect() : null; return {scrollY: Math.round(window.scrollY), weekTop: r ? Math.round(r.top) : null, range: document.querySelector('#cyList .cy-week').getAttribute('data-week')}; }""")
        check('M4: mobile 오늘 scrolls smoothly to the 이번 주 cards', y_before > sc['scrollY'] + 100 and sc['weekTop'] is not None and -8 <= sc['weekTop'] <= 260, (y_before, sc))
        check('mobile context: no page errors', len(merr) == 0, merr[:3])
        ctxm.close()

        # ── 19-b) 360px 폭: 상단 버튼 터치 영역 >= 40px · 한 줄 유지 · 넘침 없음 (Low) ──
        ctx360 = browser.new_context(viewport={'width': 360, 'height': 780})
        ctx360.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctx360.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        p360 = ctx360.new_page()
        err360 = []
        p360.on('pageerror', lambda e: err360.append(str(e)))
        p360.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())
        p360.goto(base + '/edit?date=' + f8, wait_until='domcontentloaded')
        p360.wait_for_timeout(800)
        p360.click('#tabCycleBtn')
        p360.wait_for_function("() => !document.getElementById('cyGridWrap').hidden", timeout=6000)
        p360.wait_for_timeout(150)
        tb360 = p360.evaluate("""() => {
            const tb = document.querySelector('.cy-toolbar');
            const kids = tb ? [...tb.children].map(c => { const b = c.getBoundingClientRect(); return {cls: String(c.className || ''), mid: (b.top + b.bottom) / 2, left: Math.round(b.left), right: Math.round(b.right)}; }) : [];
            const ids = ['cySpan1', 'cySpan4', 'cySpan8', 'cySpecialToggle', 'cyRulesBtn', 'cyPrev', 'cyToday', 'cyNext', 'cyReload'];
            const hs = {};
            ids.forEach(id => { const e = document.getElementById(id); hs[id] = e ? Math.round(e.getBoundingClientRect().height) : null; });
            return {
                hs: hs,
                singleRow: kids.length === 3 && (Math.max(...kids.map(k => k.mid)) - Math.min(...kids.map(k => k.mid)) <= 2),
                within: kids.every(k => k.left >= 0 && k.right <= window.innerWidth + 0.5),
                tbOverflow: tb ? tb.scrollWidth - tb.clientWidth : -1,
                pageOverflow: document.documentElement.scrollWidth - window.innerWidth
            };
        }""")
        check('Low: 360px top toolbar buttons are >= 40px tall and stay on one line without overflow',
              all(v is not None and v >= 40 for v in tb360['hs'].values()) and tb360['singleRow'] and tb360['within']
              and tb360['tbOverflow'] <= 0 and tb360['pageOverflow'] <= 1, tb360)
        check('360px context: no page errors', len(err360) == 0, err360[:3])
        ctx360.close()

        # ── 19-c) v1.8.3 320px 폭: 팝업 손잡이 표시 · 스와이프 닫기 · 가로 넘침 0 ──
        ctx320 = browser.new_context(viewport={'width': 320, 'height': 700})
        ctx320.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctx320.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        p320 = ctx320.new_page()
        err320 = []
        p320.on('pageerror', lambda e: err320.append(str(e)))
        p320.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())
        p320.goto(base + '/edit?date=' + f4, wait_until='domcontentloaded')
        p320.wait_for_timeout(800)
        p320.click('#tabCycleBtn')
        p320.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('cyState').hidden", timeout=8000)
        p320.wait_for_timeout(150)
        pick320 = None
        for ds in range_dates(f4, t4):
            if DAYS.get(ds):
                pick320 = ds
                break
        p320.click('#cyList .cy-card[data-date="%s"]' % pick320)
        p320.wait_for_function("() => !document.getElementById('cyPopup').hidden && document.getElementById('cyPopup').getAttribute('data-popup') === 'date'", timeout=6000)
        p320.wait_for_timeout(120)
        hd320 = p320.evaluate("""() => {
            const h = document.getElementById('cyPopupHandle');
            const bar = h ? h.querySelector('.popup-handle-bar') : null;
            const sh = document.getElementById('cyPopupSheet').getBoundingClientRect();
            const hb = h ? h.getBoundingClientRect() : null;
            const bb = bar ? bar.getBoundingClientRect() : null;
            return {
                h: hb ? Math.round(hb.height) : 0, barW: bb ? Math.round(bb.width) : 0,
                barInside: !!(bb && bb.left >= 0 && bb.right <= window.innerWidth + 0.5),
                sheetW: Math.round(sh.width), sheetLeft: Math.round(sh.left),
                overflow: document.documentElement.scrollWidth - window.innerWidth
            };
        }""")
        check('v1.8.4 320px: popup handle is shown, sheet fits 320px with no horizontal overflow',
              hd320['h'] == 24 and 30 <= hd320['barW'] <= 44 and hd320['barInside']
              and hd320['sheetW'] == 320 and hd320['sheetLeft'] == 0 and hd320['overflow'] <= 1, hd320)
        h320 = p320.evaluate("() => { const r = document.getElementById('cyPopupHandle').getBoundingClientRect(); return {x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2}; }")
        p320.mouse.move(h320['x'], h320['y']); p320.mouse.down(); p320.mouse.move(h320['x'], h320['y'] + 35); p320.wait_for_timeout(220); p320.mouse.up()
        p320.wait_for_timeout(360)
        w320_35 = p320.evaluate("() => ({hidden: document.getElementById('cyPopup').hidden, tr: document.getElementById('cyPopupSheet').style.transform})")
        check('v1.8.4 320px: a slow 35px drag below the threshold leaves the popup open and resets the sheet',
              (not w320_35['hidden']) and w320_35['tr'] == '', w320_35)
        p320.mouse.move(h320['x'], h320['y']); p320.mouse.down()
        for i in range(1, 11):
            p320.mouse.move(h320['x'], h320['y'] + 110 * i / 10.0)
            p320.wait_for_timeout(40)
        p320.mouse.up()
        p320.wait_for_function("() => document.getElementById('cyPopup').hidden", timeout=4000)
        p320.wait_for_timeout(150)
        w320_80 = p320.evaluate("() => ({hidden: document.getElementById('cyPopup').hidden, overflow: document.documentElement.scrollWidth - window.innerWidth})")
        check('v1.8.4 320px: a 110px drag (>= 100px) closes the popup with no horizontal overflow', w320_80['hidden'] and w320_80['overflow'] <= 1, w320_80)
        check('320px context: no page errors', len(err320) == 0, err320[:3])
        ctx320.close()

        # ── 20) B1 회귀: 늦게 도착한 응답이 다른 날짜·탭을 덮지 않는다 ──
        dA_b1 = iso(a0 + timedelta(days=7))   # 주2 월요일 (기본 4주 안 · 앞선 테스트에서 손대지 않은 날)
        dB_b1 = iso(a0 + timedelta(days=8))   # 주2 화요일
        b1_errs = []

        def b1_page(ctx, start):
            pg = ctx.new_page()
            pg.on('pageerror', lambda e: b1_errs.append(str(e)))
            pg.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())
            pg.goto(base + '/edit?date=' + start, wait_until='domcontentloaded')
            pg.wait_for_timeout(800)
            return pg

        # 1) 12/28 요청이 늦게 도착할 때 이미 12/29로 이동했다면 12/29 제목·본문이 절대 안 덮임
        ctxB1 = browser.new_context(viewport={'width': 1366, 'height': 900})
        ctxB1.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxB1.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pb1 = b1_page(ctxB1, dB_b1)
        srv.get_delays[dA_b1] = 1.0
        pb1.evaluate("(d) => { const i = document.getElementById('dateInput'); i.value = d; i.dispatchEvent(new Event('change', {bubbles:true})); }", dA_b1)
        pb1.wait_for_timeout(120)
        pb1.evaluate("(d) => { const i = document.getElementById('dateInput'); i.value = d; i.dispatchEvent(new Event('change', {bubbles:true})); }", dB_b1)
        pb1.wait_for_function("(a) => document.getElementById('dateInput').value === a.d && !document.getElementById('formFields').hidden && document.getElementById('titleInput').value === a.t", arg={'d': dB_b1, 't': DAYS[dB_b1]['title']}, timeout=5000)
        pb1.wait_for_timeout(1400)   # 지연된 12/28 응답이 도착할 시간
        s1 = pb1.evaluate("""() => ({dateVal: document.getElementById('dateInput').value, title: document.getElementById('titleInput').value, body: document.getElementById('bodyInput').value, label: document.getElementById('dateLabel').textContent, loadingHidden: document.getElementById('loadingCard').hidden, urlDate: new URL(location.href).searchParams.get('date')})""")
        check('B1-1: late 12/28 response never overwrites 12/29 title/body', s1['dateVal'] == dB_b1 and s1['title'] == DAYS[dB_b1]['title'] and s1['body'] == DAYS[dB_b1]['body'] and s1['urlDate'] == dB_b1 and s1['loadingHidden'], s1)
        srv.get_delays.pop(dA_b1, None)
        ctxB1.close()

        # 2) 12/28 저장 중 12/29로 이동 → 저장 완료돼도 12/29 입력란이 안 덮이고, 12/28 오버라이드만 월간 칸에 반영
        ctxB2 = browser.new_context(viewport={'width': 1366, 'height': 900})
        ctxB2.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxB2.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pb2 = b1_page(ctxB2, dA_b1)
        pb2.evaluate("""() => {
            const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
            set('typeInput', '컨디셔닝');
            set('titleInput', 'B1 늦은 저장 제목');
            set('bodyInput', '1. 10 DL\\n2. 20 Burpee');
        }""")
        pb2.wait_for_timeout(120)
        srv.snapshot = {k: dict(v) for k, v in DAYS.items()}   # 주기화 범위 응답은 저장 전 옛 데이터를 돌려주는 상황
        srv.stale_ranges = True
        srv.post_delays[dA_b1] = 1.0
        b2_dialogs = []
        pb2.on('dialog', lambda d: (b2_dialogs.append(d.message), d.accept()))
        pb2.click('#saveBtn')
        pb2.wait_for_timeout(120)
        pb2.evaluate("(d) => { const i = document.getElementById('dateInput'); i.value = d; i.dispatchEvent(new Event('change', {bubbles:true})); }", dB_b1)
        pb2.wait_for_function("(a) => document.getElementById('dateInput').value === a.d && !document.getElementById('formFields').hidden && document.getElementById('titleInput').value === a.t", arg={'d': dB_b1, 't': DAYS[dB_b1]['title']}, timeout=5000)
        check('B1-2: moved to 12/29 while 12/28 save is still in flight (no confirm — drafts never block navigation)', len(b2_dialogs) == 0, b2_dialogs)
        pb2.wait_for_timeout(1400)   # 지연된 저장 응답 도착
        s2 = pb2.evaluate("""() => ({dateVal: document.getElementById('dateInput').value, title: document.getElementById('titleInput').value, body: document.getElementById('bodyInput').value, savedHidden: document.getElementById('savedBox').hidden, msgHidden: document.getElementById('saveMsg').hidden})""")
        check('B1-2: late save response leaves 12/29 inputs untouched', s2['dateVal'] == dB_b1 and s2['title'] == DAYS[dB_b1]['title'] and s2['body'] == DAYS[dB_b1]['body'] and s2['savedHidden'] is True and s2['msgHidden'] is True, s2)
        check('B1-2: save result still applied for 12/28 (mock store)', srv.saved[-1] == dA_b1 and DAYS[dA_b1]['title'] == 'B1 늦은 저장 제목' and DAYS[dA_b1]['body'].startswith('1. 10 DL') and DAYS[dA_b1]['classType'] == '컨디셔닝', (srv.saved[-3:], DAYS[dA_b1]))
        pb2.click('#tabCycleBtn')
        pb2.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('cyState').hidden", timeout=6000)
        pb2.wait_for_timeout(200)
        cy_b1 = pb2.evaluate("""(a) => {
            const txt = (d) => { const c = document.querySelector('#cyGrid .cy-cell[data-date="' + d + '"]'); return c ? c.innerText.replace(/\\s+/g, ' ').trim() : ''; };
            const c1 = document.querySelector('#cyGrid .cy-cell[data-date="' + a.a + '"]');
            return {a: txt(a.a), b: txt(a.b), aBadge: c1 && c1.querySelector('.cy-badge') ? c1.querySelector('.cy-badge').textContent : ''};
        }""", {'a': dA_b1, 'b': dB_b1})
        check('B1-2: only 12/28 override is reflected in the monthly cell (title/body/class)', 'B1 늦은 저장 제목' in cy_b1['a'] and '10 DL' in cy_b1['a'] and cy_b1['aBadge'] == '컨디셔닝', cy_b1['a'][:140])
        check('B1-2: 12/29 monthly cell keeps its own content', DAYS[dB_b1]['title'] in cy_b1['b'] and '500m Row' in cy_b1['b'] and 'B1' not in cy_b1['b'], cy_b1['b'][:140])
        srv.stale_ranges = False
        srv.snapshot = None
        srv.post_delays.pop(dA_b1, None)
        ctxB2.close()

        # 3) loadDate 로딩 중 월간 보기 탭 이동 시 편집 폼이 아래에 노출되지 않음
        ctxB3 = browser.new_context(viewport={'width': 1366, 'height': 900})
        ctxB3.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxB3.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pb3 = b1_page(ctxB3, dB_b1)
        srv.get_delays[dA_b1] = 1.0
        pb3.evaluate("(d) => { const i = document.getElementById('dateInput'); i.value = d; i.dispatchEvent(new Event('change', {bubbles:true})); }", dA_b1)
        pb3.wait_for_timeout(120)
        ld = pb3.evaluate("() => ({formHidden: document.getElementById('formFields').hidden, loadingShown: !document.getElementById('loadingCard').hidden, dateVal: document.getElementById('dateInput').value})")
        check('B1-3: loadDate shows loading state with the edit form hidden', ld['formHidden'] and ld['loadingShown'] and ld['dateVal'] == dA_b1, ld)
        pb3.click('#tabCycleBtn')
        pb3.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('cyState').hidden", timeout=6000)
        pb3.wait_for_timeout(1400)   # 지연된 loadDate 응답 도착
        s3 = pb3.evaluate("""() => ({formHidden: document.getElementById('formFields').hidden, loadingHidden: document.getElementById('loadingCard').hidden, cycShown: !document.getElementById('cycleView').hidden, formVisible: !!document.getElementById('bodyInput').offsetParent, saveVisible: !!document.getElementById('saveBtn').offsetParent, navVisible: !!document.getElementById('dateNav').offsetParent, cycleMode: document.body.classList.contains('cycle-mode')})""")
        check('B1-3: switching to 월간 보기 while loadDate is pending never exposes the edit form', s3['formHidden'] and s3['loadingHidden'] and s3['cycShown'] and (not s3['formVisible']) and (not s3['saveVisible']) and (not s3['navVisible']) and s3['cycleMode'], s3)
        srv.get_delays.pop(dA_b1, None)
        ctxB3.close()
        check('B1 contexts: no page errors', len(b1_errs) == 0, b1_errs[:3])

        # ── 21) v1.8.0 장비 세팅 색 띠 · 배지 · 범례 필터 · 단독 경고 (v1.8.2 로프 제거 · 표시 라벨 랜드마인 통일) ──
        # 합성 4주 범위(a0 = 오늘 주 월요일)에 장비 세팅을 통제된 데이터로 심는다.
        backup_days = {k: dict(v) for k, v in DAYS.items()}
        d = lambda off: iso(a0 + timedelta(days=off))
        EQ_FIX = {
            0: ('스트렝스', '상체 Focus', '1. 10 BB Bench Press\n2. 10 Row'),
            1: ('스트렝스', '하체 세션', '1. 10 BB Back Squat\n2. 20m Sled Push'),
            2: ('스트렝스', '하이브리드 세션', '1. 1R Sled Shuttle Run\n2. 16 BB Landmine Thruster'),
            3: ('스트렝스', '컨디셔닝 세션', '1. 1R Sled Pull & Sprint\n2. 20 Burpee'),
            4: ('컨디셔닝', 'Team of 2', '1. 20 Burpee\n2. 500m Row'),
            5: ('하이브리드', 'Team of 3', '1. 5 Rope Climb\n2. 10 Burpee'),
            7: ('컨디셔닝', 'Team of 2', '1. 10 DL\n2. 20 Burpee'),
            8: ('컨디셔닝', 'Team of 2', '1. BB T-bar Row\n2. 10 Burpee'),
            9: ('하이브리드', 'Team of 3', '1. 12 DB Thruster\n2. 250m Ski'),
            11: ('하이브리드', 'Team of 3', '1. 5 Rope Climb'),
            12: ('하이브리드', 'Team of 3', '1. 15 Ropes'),
            14: ('스트렝스', '로프 세션', '1. 로프 클라임 5'),
            15: ('컨디셔닝', 'Team of 2', '1. 20 Burpee'),
            18: ('스트렝스', '상체 세션', '1. 16 BB Landmine Thruster'),
            19: ('하이브리드', 'Team of 3', '1. Landmine Row'),
            23: ('컨디셔닝', 'Team of 2', '1. 10 Burpee\n※ 슬레드 2대·로프 2줄 활용 가능'),
            24: ('하이브리드', '[실현기 공란] 코치 직접 작성 예정 (★슬레드 2대·로프 2줄 활용 가능)', '1. 10 Burpee'),
            25: ('컨디셔닝', 'Team of 2', '1. Jump Rope 100\n2. 10 Burpee'),
        }
        for off, (ct, ti, bo) in EQ_FIX.items():
            DAYS[d(off)] = {'classType': ct, 'title': ti, 'body': bo}
        # 4주(27일) 안에서 장비가 있는 날과 단독 세팅 날 (규칙: 앞뒤 1영업일 · 일요일 건너뜀 · 범위 경계 보수적)
        EQ_SLED = sorted([d(1), d(2), d(3), d(24)])
        EQ_LANDMINE = sorted([d(2), d(8), d(18), d(19)])
        # v1.8.2: 로프(5·11·12·14)는 더 이상 장비 세팅으로 세지 않는다 (d(24) 제목 메모의 로프도 무시 → 슬레드만)
        # 앞선 테스트가 남긴 페이지와 무관하게 새 컨텍스트로 접속 (같은 목 서버)
        ctxE = browser.new_context(viewport={'width': 1440, 'height': 900})
        ctxE.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxE.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pe = ctxE.new_page()
        eerr = []
        pe.on('pageerror', lambda e: eerr.append(str(e)))
        pe.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())
        pe.goto(base + '/edit?date=' + f4, wait_until='domcontentloaded')
        pe.wait_for_timeout(700)
        pe.click('#tabCycleBtn')
        pe.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('cyState').hidden", timeout=8000)
        pe.wait_for_timeout(200)
        EQ_JS = """(d) => {
            const cell = document.querySelector('#cyGrid .cy-cell[data-date="' + d + '"]');
            if (!cell) return null;
            const ribbon = cell.querySelector('.cy-eqribbon');
            const chips = [...cell.querySelectorAll('.cy-eqchip')].map(c => ({text: c.textContent, alone: c.classList.contains('is-alone'), cls: c.className, title: c.title}));
            const tags = [...cell.querySelectorAll('.cy-eqalone')].map(c => c.textContent);
            return {
                equip: cell.getAttribute('data-equip') || '',
                chips: chips, tags: tags,
                ribbon: ribbon ? {bg: ribbon.style.background, color: getComputedStyle(ribbon).backgroundColor, h: ribbon.getBoundingClientRect().height, w: ribbon.getBoundingClientRect().width} : null,
                aria: (cell.querySelector('.cy-main') || {}).getAttribute ? cell.querySelector('.cy-main').getAttribute('aria-label') : '',
                spBadgeLast: (() => { const b = cell.querySelector('.cy-spbadge'); return b ? cell.lastElementChild === b : null; })()
            };
        }"""
        legs = pe.evaluate("""() => [...document.querySelectorAll('#cyEquipLegend .cy-eqleg')].map(b => ({key: b.getAttribute('data-equip'), text: b.innerText.replace(/\\s+/g, ' ').trim(), pressed: b.getAttribute('aria-pressed'), color: getComputedStyle(b).color}))""")
        check('v1.8.2: legend shows 2 equipment toggles (슬레드 · 랜드마인) with day counts — 로프 gone, no /T-bar',
              [x['key'] for x in legs] == ['sled', 'landmine']
              and [x['text'] for x in legs] == ['슬레드 4', '랜드마인 4']
              and not any('/T-bar' in x['text'] or '로프' in x['text'] for x in legs)
              and all(x['pressed'] == 'false' for x in legs)
              and not pe.evaluate("() => document.getElementById('cyEquipLegend').hidden")
              and pe.evaluate("() => !document.querySelector('#cyEquipLegend .cy-eqleg[data-equip=\"rope\"]')"), legs)
        c1229 = pe.evaluate(EQ_JS, d(1))
        check('v1.8.0: sled day gets a thin colored ribbon and 슬레드 chip (not standalone in a 3-day run)',
              c1229['equip'] == 'sled' and len(c1229['chips']) == 1 and c1229['chips'][0]['text'] == '슬레드'
              and not c1229['chips'][0]['alone'] and c1229['tags'] == [] and c1229['ribbon'] is not None
              and c1229['ribbon']['w'] >= 2 and c1229['ribbon']['color'] == 'rgb(45, 212, 191)', c1229)
        c1230 = pe.evaluate(EQ_JS, d(2))
        check('v1.8.2: multi-equipment day shows 슬레드 + 랜드마인 chips and a split ribbon (landmine standalone marked 단독)',
              c1230['equip'] == 'sled landmine' and [c['text'] for c in c1230['chips']] == ['슬레드', '랜드마인']
              and [c['alone'] for c in c1230['chips']] == [False, True] and c1230['tags'] == ['단독']
              and 'linear-gradient' in (c1230['ribbon'] or {}).get('bg', ''), c1230)
        c1231 = pe.evaluate(EQ_JS, d(3))
        check('v1.8.0: third consecutive sled day stays continued (no 단독)', c1231['equip'] == 'sled' and c1231['tags'] == [], c1231)
        c102 = pe.evaluate(EQ_JS, d(5))
        check('v1.8.2: lone rope day (5 Rope Climb) gets no equipment ribbon/chip/단독',
              c102['equip'] == '' and c102['chips'] == [] and c102['tags'] == [] and c102['ribbon'] is None, c102)
        c105 = pe.evaluate(EQ_JS, d(8))
        check('v1.8.2: lone T-bar day is detected as landmine, shown as 랜드마인 (no T-bar) and standalone',
              c105['equip'] == 'landmine' and c105['tags'] == ['단독'] and [c['text'] for c in c105['chips']] == ['랜드마인']
              and 'T-bar' not in c105['chips'][0]['text'] and 'T-bar' not in c105['chips'][0]['title'], c105)
        rope_days = {k: pe.evaluate(EQ_JS, d(k)) for k in (5, 11, 12, 14)}
        check('v1.8.2: rope-only days (5·11·12·14 — Rope Climb/Ropes/로프 클라임) have no equipment at all',
              all(rope_days[k]['equip'] == '' and rope_days[k]['chips'] == [] and rope_days[k]['tags'] == [] and rope_days[k]['ribbon'] is None for k in rope_days), rope_days)
        lm_run = {k: pe.evaluate(EQ_JS, d(k)) for k in (18, 19)}
        check('v1.8.0: Fri–Sat landmine days are consecutive',
              all(lm_run[k]['equip'] == 'landmine' and lm_run[k]['tags'] == [] and [c['text'] for c in lm_run[k]['chips']] == ['랜드마인'] for k in lm_run), lm_run)
        c120 = pe.evaluate(EQ_JS, d(23))
        check('v1.8.0: ※ note-only mention (슬레드 2대·로프 2줄) is NOT counted as equipment',
              c120['equip'] == '' and c120['chips'] == [] and c120['ribbon'] is None, c120)
        c121 = pe.evaluate(EQ_JS, d(24))
        check('v1.8.2: title note (★슬레드 2대·로프 2줄) detects 슬레드 only and marks it standalone (로프 ignored)',
              c121['equip'] == 'sled' and [c['text'] for c in c121['chips']] == ['슬레드']
              and [c['alone'] for c in c121['chips']] == [True] and c121['tags'] == ['단독']
              and '장비: 슬레드 단독 ·' in c121['aria'] and '로프 단독' not in c121['aria'], c121)
        c122 = pe.evaluate(EQ_JS, d(25))
        check('v1.8.2: Jump Rope day is NOT detected as equipment', c122['equip'] == '' and c122['chips'] == [], c122)
        c123 = pe.evaluate(EQ_JS, d(26))
        check('v1.8.0: special badge still stays the last element child of its cell', c123 is not None and c123['spBadgeLast'] is True, c123)

        # 범례 토글 필터 — 해당 장비가 있는 날만 강조, 다시 누르면 해제
        def eq_filter(key):
            pe.click('#cyEquipLegend .cy-eqleg[data-equip="%s"]' % key)
            pe.wait_for_timeout(160)
            return pe.evaluate("""() => ({match: [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date')), dim: document.querySelectorAll('#cyGrid .cy-cell.is-dim').length, pressed: document.querySelector('#cyEquipLegend .cy-eqleg[aria-pressed=\"true\"]') ? document.querySelector('#cyEquipLegend .cy-eqleg[aria-pressed=\"true\"]').getAttribute('data-equip') : ''})""")
        fs = eq_filter('sled')
        check('v1.8.0: sled legend toggle highlights only sled days (4) and dims the rest',
              fs['match'] == EQ_SLED and fs['dim'] == 24 - len(EQ_SLED) and fs['pressed'] == 'sled', (fs, EQ_SLED))
        pe.click('#cyEquipLegend .cy-eqleg[data-equip="sled"]')
        pe.wait_for_timeout(120)
        check('v1.8.0: clicking sled legend again clears the equipment filter', pe.evaluate("() => document.querySelectorAll('#cyGrid .cy-cell.is-match').length === 0 && document.querySelectorAll('#cyGrid .cy-cell.is-dim').length === 0"))
        fl = eq_filter('landmine')
        check('v1.8.2: landmine legend toggle highlights only landmine days (4)', fl['match'] == EQ_LANDMINE and fl['dim'] == 24 - len(EQ_LANDMINE), (fl, EQ_LANDMINE))
        pe.click('#cyEquipLegend .cy-eqleg[data-equip="landmine"]')
        pe.wait_for_timeout(120)
        # 수업 종류 칩 + 장비 필터 AND 조합
        pe.click('#cyTypeChips .cy-chip[data-type="스트렝스"]')
        pe.click('#cyEquipLegend .cy-eqleg[data-equip="sled"]')
        pe.wait_for_timeout(160)
        combo_eq = pe.evaluate("() => [...document.querySelectorAll('#cyGrid .cy-cell.is-match')].map(c => c.getAttribute('data-date'))")
        check('v1.8.0: class chip + equipment legend combine as AND', combo_eq == sorted([d(1), d(2), d(3)]), combo_eq)
        pe.click('#cyTypeChips .cy-chip[data-type="스트렝스"]')
        pe.click('#cyEquipLegend .cy-eqleg[data-equip="sled"]')
        pe.wait_for_timeout(120)

        # 1주 보기 — 범례 카운트가 범위에 맞게 바뀌고, 범위 경계 토요일(1/2)은 보수적으로 단독 표시 안 함
        pe.click('#cySpan1')
        pe.wait_for_function("() => document.querySelectorAll('#cyGrid .cy-row').length === 1 && document.getElementById('cyState').hidden", timeout=6000)
        pe.wait_for_timeout(200)
        legs1 = pe.evaluate("""() => [...document.querySelectorAll('#cyEquipLegend .cy-eqleg')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())""")
        check('v1.8.2: 1주 view recalculates equipment legend counts (슬레드 3 · 랜드마인 1)', legs1 == ['슬레드 3', '랜드마인 1'], legs1)
        cw1 = pe.evaluate(EQ_JS, d(2))
        cw2 = pe.evaluate(EQ_JS, d(5))
        check('v1.8.2: 1주 view keeps in-range standalone landmine and rope-only Saturday has no equipment',
              cw1['tags'] == ['단독'] and cw1['equip'] == 'sled landmine' and cw2['equip'] == '' and cw2['tags'] == [] and cw2['chips'] == [], (cw1, cw2))
        pe.click('#cySpan4')
        pe.wait_for_function("() => document.querySelectorAll('#cyGrid .cy-row').length === 4 && document.getElementById('cyState').hidden", timeout=6000)
        pe.wait_for_timeout(200)

        # 화이트 테마 — 색 토큰이 흰 배경용으로 바뀌고 대비 유지
        pe.click('#brandLogo')
        pe.wait_for_timeout(250)
        white_eq = pe.evaluate("""(d) => {
            const chip = document.querySelector('#cyGrid .cy-cell[data-date="' + d + '"] .cy-eqchip.cy-eq-sled');
            const leg = document.querySelector('#cyEquipLegend .cy-eqleg[data-equip="sled"]');
            return {theme: document.documentElement.getAttribute('data-theme'), chip: chip ? getComputedStyle(chip).color : '', leg: leg ? getComputedStyle(leg).color : '', overflow: document.documentElement.scrollWidth - window.innerWidth};
        }""", d(1))
        check('v1.8.0: white theme uses a distinct high-contrast equipment color and no overflow',
              white_eq['theme'] == 'white' and white_eq['chip'] == 'rgb(15, 118, 110)' and white_eq['leg'] == 'rgb(15, 118, 110)' and white_eq['overflow'] <= 1, white_eq)
        check('v1.8.0: equipment ribbons/chips did not add page errors', len(eerr) == 0, eerr[:3])
        ctxE.close()

        # 모바일 390×844 — 주별 카드에도 색 띠·배지·단독이 붙고 가로 넘침 없음
        ctxM = browser.new_context(viewport={'width': 390, 'height': 844})
        ctxM.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxM.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pm = ctxM.new_page()
        merr_eq = []
        pm.on('pageerror', lambda e: merr_eq.append(str(e)))
        pm.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())
        pm.goto(base + '/edit?date=' + f4, wait_until='domcontentloaded')
        pm.wait_for_timeout(700)
        pm.click('#tabCycleBtn')
        pm.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('cyState').hidden", timeout=8000)
        pm.wait_for_timeout(200)
        mob_eq = pm.evaluate("""(ds) => {
            const out = {};
            for (const [name, dt] of Object.entries(ds)) {
                const card = document.querySelector('#cyList .cy-card[data-date="' + dt + '"]');
                out[name] = card ? {equip: card.getAttribute('data-equip') || '', chips: card.querySelectorAll('.cy-eqchip').length, tags: [...card.querySelectorAll('.cy-eqalone')].map(x => x.textContent), ribbon: !!card.querySelector('.cy-eqribbon')} : null;
            }
            out.overflow = document.documentElement.scrollWidth - window.innerWidth;
            out.legend = [...document.querySelectorAll('#cyEquipLegend .cy-eqleg')].map(b => b.innerText.replace(/\\s+/g, ' ').trim());
            return out;
        }""", {'multi': d(2), 'alone': d(24), 'none': d(23)})
        check('v1.8.0 mobile: week cards carry ribbons/chips/단독 and legend counts with no horizontal overflow',
              mob_eq['multi'] == {'equip': 'sled landmine', 'chips': 2, 'tags': ['단독'], 'ribbon': True}
              and mob_eq['alone'] == {'equip': 'sled', 'chips': 1, 'tags': ['단독'], 'ribbon': True}
              and mob_eq['none'] == {'equip': '', 'chips': 0, 'tags': [], 'ribbon': False}
              and mob_eq['overflow'] <= 1 and mob_eq['legend'] == ['슬레드 4', '랜드마인 4'], mob_eq)
        check('v1.8.0 mobile: no page errors', len(merr_eq) == 0, merr_eq[:3])
        ctxM.close()

        # ── 22) v1.8.1 평일 휴강 건너뛰기 — 휴강 앞뒤 같은 장비 날은 이어지고, 장비 없는 실제 운동일은 계속 끊는다 ──
        # 오늘 주 기준 목(d(3)) · 금(d(4) 휴강) · 토(d(5)) 슬레드 → 휴강을 건너뛰고 연결(단독 아님)
        # 화(d(8)) · 수(d(9) 실제 운동·장비 없음) · 목(d(10)) 슬레드 → 실제 운동일이 끊어 두 날 모두 단독
        DAYS.clear()
        DAYS.update(backup_days)
        DAYS[d(0)] = {'classType': '스트렝스', 'title': '장비 없음', 'body': '1. 10 BB Back Squat'}
        DAYS[d(2)] = {'classType': '하이브리드', 'title': '장비 없음', 'body': '1. 10 Burpee'}
        DAYS[d(3)] = {'classType': '스트렝스', 'title': '슬레드 세션', 'body': '1. 20m Sled Push'}
        DAYS[d(4)] = {'classType': '휴강', 'title': '평일 휴강', 'body': ''}
        DAYS[d(5)] = {'classType': '하이브리드', 'title': '슬레드 세션', 'body': '1. 20m Sled Pull'}
        DAYS[d(7)] = {'classType': '스트렝스', 'title': '장비 없음', 'body': '1. 10 BB Back Squat'}
        DAYS[d(8)] = {'classType': '스트렝스', 'title': '슬레드 세션', 'body': '1. 20m Sled Push'}
        DAYS[d(9)] = {'classType': '컨디셔닝', 'title': 'Team of 2 · 장비 없음', 'body': '1. 20 Burpee'}
        DAYS[d(10)] = {'classType': '하이브리드', 'title': '슬레드 세션', 'body': '1. 20m Sled Pull'}
        DAYS[d(11)] = {'classType': '하이브리드', 'title': '장비 없음', 'body': '1. 10 Burpee'}
        DAYS[d(12)] = {'classType': '컨디셔닝', 'title': '장비 없음', 'body': '1. 10 Burpee'}
        ctxF = browser.new_context(viewport={'width': 1440, 'height': 900})
        ctxF.add_init_script("try{localStorage.setItem('dot_edit_pin','1234');sessionStorage.setItem('dotCoachEditPin','1234');}catch(e){}")
        ctxF.add_cookies([{'name': 'dot_coach_session', 'value': 'mock-session', 'url': base}])
        pf = ctxF.new_page()
        ferr = []
        pf.on('pageerror', lambda e: ferr.append(str(e)))
        pf.route('**/*', lambda r: r.fulfill(status=200, content_type='text/css', body='') if ('fonts.googleapis.com' in r.request.url or 'fonts.gstatic.com' in r.request.url) else r.continue_())
        pf.goto(base + '/edit?date=' + f4, wait_until='domcontentloaded')
        pf.wait_for_timeout(700)
        pf.click('#tabCycleBtn')
        pf.wait_for_function("() => !document.getElementById('cyGridWrap').hidden && document.getElementById('cyState').hidden", timeout=8000)
        pf.wait_for_timeout(200)
        cf3 = pf.evaluate(EQ_JS, d(3))
        cf5 = pf.evaluate(EQ_JS, d(5))
        cf4 = pf.evaluate("""(d) => { const cell = document.querySelector('#cyGrid .cy-cell[data-date="' + d + '"]'); const b = cell ? cell.querySelector('.cy-badge') : null; return {badge: b ? b.textContent : '', cls: b ? b.className : '', equip: cell ? (cell.getAttribute('data-equip') || '') : null}; }""", d(4))
        check('v1.8.1: weekday 휴강 is skipped — Thu and Sat sled around Fri closure are connected (no 단독)',
              cf3['equip'] == 'sled' and cf3['tags'] == [] and not cf3['chips'][0]['alone']
              and cf5['equip'] == 'sled' and cf5['tags'] == [] and not cf5['chips'][0]['alone']
              and cf4['badge'] == '휴강' and 'cy-t-off' in cf4['cls'] and cf4['equip'] == '', (cf3, cf4, cf5))
        cf8 = pf.evaluate(EQ_JS, d(8))
        cf9 = pf.evaluate(EQ_JS, d(9))
        cf10 = pf.evaluate(EQ_JS, d(10))
        check('v1.8.1: a real workout day without the equipment still breaks the run — Tue and Thu sled across Wed are standalone',
              cf8['equip'] == 'sled' and cf8['tags'] == ['단독'] and cf8['chips'][0]['alone']
              and cf9['equip'] == '' and cf9['tags'] == []
              and cf10['equip'] == 'sled' and cf10['tags'] == ['단독'] and cf10['chips'][0]['alone'], (cf8, cf9, cf10))
        legsF = pf.evaluate("""() => [...document.querySelectorAll('#cyEquipLegend .cy-eqleg')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())""")
        check('v1.8.2: legend still counts all 4 sled days (closure day itself not counted) and landmine 0', legsF == ['슬레드 4', '랜드마인 0'], legsF)
        check('v1.8.1: closure-skip page has no errors', len(ferr) == 0, ferr[:3])
        ctxF.close()
        # 원래 합성 데이터로 복원
        DAYS.clear()
        DAYS.update(backup_days)
        browser.close()

    srv.shutdown()
    fails = [r for r in RESULTS if not r[1]]
    print('\nRESULT: %d/%d passed%s' % (len(RESULTS) - len(fails), len(RESULTS), '' if not fails else ' · %d FAILED' % len(fails)))
    sys.exit(0 if not fails else 1)


if __name__ == '__main__':
    main()
