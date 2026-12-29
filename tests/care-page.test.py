#!/usr/bin/env python3
""" /care 페이지 모바일 UI·동작 테스트 (Playwright · /api/care 는 가짜 백엔드로 대체)

    python3 tests/care-page.test.py [스크린샷_폴더]

  · 로그인(PIN) 화면 · 오늘/이번주/후속 추적 탭 · 카드(뱃지·빠른 결과 4버튼·전화/문자/복사)
  · 편집 바텀시트(이름·번호·방문 날짜·시간 + 전화 확인·상태/결과/후속일/메모 저장) · 삭제 확인 + 되돌리기 토스트
  · 빠른 결과 되돌리기 토스트(M7) · 409 시트 유지·최신값 배너(M6) · 이력 배지 재계산(Low)
  · H2/M3 필터(filterLocal 이 api/care.js 와 동일) · 자동 재조회(M2) · 잠금 실패/응답 경쟁(M1) · 멱등키 재시도(M5)
  · 390×844 뷰포트에서 터치 타깃 40px+ · 가로 넘침 없음 · 추적 코드 없음
  · 스크린샷: care_login_mobile.png / care_today_mobile.png / care_edit_sheet_mobile.png /
              care_add_dup_warning_mobile.png / care_undo_toast_mobile.png /
              care_quick_undo_toast_mobile.png / care_edit_conflict_mobile.png /
              care_edit_conflict_reload_mobile.png (R1: 409 새로고침 후 내 변경 보존 + 서버 최신값)

  데이터는 전부 가짜다 (김민수 같은 더미 이름, 010-0000-000X 번호). 실제 회원 정보 없음.
"""
import copy
import json
import os
import sys
import time
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
SHOT_DIR = sys.argv[1] if len(sys.argv) > 1 else os.path.abspath(os.path.join(ROOT, '..', 'care-pr-screenshots'))
ORIGIN = 'https://care.test'
TODAY = '2026-12-29'
TEST_PIN = 'test-pin-1234'  # 가짜 테스트 PIN (실제 CARE_PIN 아님)

FIELDS = [
    'id', 'visitDate', 'visitTime', 'name', 'phone', 'kind', 'source', 'refId', 'leadKey', 'status',
    'outcome', 'sms1At', 'callAt', 'sms2At', 'followUpAt', 'memo', 'createdAt', 'updatedAt', 'updatedBy',
    'deletedAt', 'version',
]


def row(**kw):
    base = {k: '' for k in FIELDS}
    base.update({'kind': '체험', 'source': '기타', 'status': '예정', 'outcome': '미정', 'version': 1,
                 'createdAt': '2026-12-28T01:00:00.000Z', 'updatedAt': '2026-12-28T01:00:00.000Z', 'updatedBy': 'care'})
    base.update(kw)
    return base


def initial_rows():
    return [
        row(id='C20261229-AAAAAA', visitDate='2026-12-29', visitTime='10:00', name='김민수', phone='01000000001',
            kind='체험', source='네이버', memo='점프 주의 · 무릎 부담'),
        row(id='C20261229-BBBBBB', visitDate='2026-12-29', visitTime='19:30', name='이서연', phone='01000000002',
            kind='체험', source='랜딩', memo=''),
        row(id='C20261230-CCCCCC', visitDate='2026-12-30', visitTime='18:30', name='박지훈', phone='01000000003',
            kind='드랍인', source='인스타', memo='어깨 부담'),
        row(id='C20270102-DDDDDD', visitDate='2027-01-02', visitTime='10:00', name='최유리', phone='01000000004',
            kind='리드', source='당근', memo=''),
        row(id='C20261228-EEEEEE', visitDate='2026-12-28', visitTime='19:00', name='김민수', phone='01000000001',
            kind='체험', source='지인', status='노쇼', outcome='미정', memo='', version=2),
        row(id='C20261226-FFFFFF', visitDate='2026-12-26', visitTime='11:00', name='정하늘', phone='01000000006',
            kind='체험', source='지인', status='방문', outcome='보류', memo='허리 조심'),
    ]


def add_days(iso, n):
    y, m, d = map(int, iso.split('-'))
    # UTC 달력 계산
    import datetime
    dt = datetime.date(y, m, d) + datetime.timedelta(days=n)
    return dt.isoformat()


def followup_eligible(r):
    if r['status'] == '취소':
        return False
    if r['outcome'] == '등록':
        return False
    return r['status'] == '노쇼' or r['outcome'] in ('미정', '보류', '미등록')


def follow_up_in(r, lo, hi):
    return followup_eligible(r) and bool(r.get('followUpAt')) and lo <= r['followUpAt'] <= hi


def filter_rows(rows, view, today):
    """api/care.js filterCareRows · care/index.html filterLocal 과 완전히 같은 규칙 (H2 · M3)."""
    active = [r for r in rows if not r.get('deletedAt')]
    if view == 'today':
        tm = add_days(today, 1)
        sel = [r for r in active if r['visitDate'] in (today, tm) or follow_up_in(r, today, today)]
    elif view == 'week':
        we = add_days(today, 7)
        sel = [r for r in active if today <= r['visitDate'] <= we or follow_up_in(r, today, we)]
    else:
        s14 = add_days(today, -14)

        def fu(r):
            if not followup_eligible(r):
                return False
            by_visit = s14 <= r['visitDate'] <= today
            due = bool(r.get('followUpAt')) and r['followUpAt'] <= today
            if not by_visit and not due:
                return False
            if r['visitDate'] == today and r['status'] == '예정' and not due:
                return False
            return True

        sel = [r for r in active if fu(r)]
    sel.sort(key=lambda r: (r['visitDate'] + ' ' + (r['visitTime'] or '99:99'), r['name']))
    return sel


def payload(rows, view, today):
    active = [r for r in rows if not r.get('deletedAt')]
    counts_phone = {}
    for r in active:
        if r.get('phone'):
            counts_phone[r['phone']] = counts_phone.get(r['phone'], 0) + 1
    decorated = [dict(r, historyCount=counts_phone.get(r.get('phone'), 0)) for r in active]
    views = ['today', 'week', 'followup']
    return {
        'ok': True,
        'view': view,
        'today': today,
        'count': len(filter_rows(decorated, view, today)),
        'counts': {v: len(filter_rows(decorated, v, today)) for v in views},
        'rows': filter_rows(decorated, view, today),
        'index': [{'id': r['id'], 'name': r['name'], 'phone': r['phone'], 'visitDate': r['visitDate'], 'visitTime': r['visitTime']} for r in active],
    }


class MockBackend:
    def __init__(self):
        self.auth = False
        self.rows = initial_rows()
        self.calls = []
        self.conflict_next = False
        self.fail_next_get = False
        self.logout_fail_next = False
        self.lose_next_api_response = False
        self.hold_next_get = False
        self.seq = 0

    def handle(self, method, url, body_text):
        u = urlparse(url)
        q = parse_qs(u.query)
        body = {}
        if body_text:
            try:
                body = json.loads(body_text)
            except Exception:
                return 400, {'ok': False, 'error': 'bad_request', 'message': 'bad json'}

        def log(action, extra=None):
            self.calls.append({'method': method, 'action': action, 'body': copy.deepcopy(body), **(extra or {})})

        if method == 'GET':
            view = (q.get('view') or ['today'])[0]
            log('get', {'view': view})
            if not self.auth:
                return 401, {'ok': False, 'error': 'unauthorized', 'message': '다시 PIN 을 입력해 주세요.'}
            if self.fail_next_get:
                self.fail_next_get = False
                return 500, {'ok': False, 'error': 'internal_error', 'message': '처리하지 못했습니다.'}
            if view not in ('today', 'week', 'followup'):
                return 400, {'ok': False, 'error': 'bad_request', 'field': 'view'}
            return 200, payload(self.rows, view, TODAY)

        action = str(body.get('action') or '').lower()
        log(action)
        if action == 'session':
            return 200, {'ok': True, 'authenticated': self.auth}
        if action == 'login':
            if body.get('pin') == TEST_PIN:
                self.auth = True
                return 200, {'ok': True, 'authenticated': True, 'exp': 1798000000000}
            return 401, {'ok': False, 'error': 'unauthorized', 'message': 'PIN 이 올바르지 않습니다.'}
        if action == 'logout':
            if self.logout_fail_next:
                self.logout_fail_next = False
                return 500, {'ok': False, 'error': 'internal_error', 'message': '처리하지 못했습니다.'}
            self.auth = False
            return 200, {'ok': True}
        if not self.auth:
            return 401, {'ok': False, 'error': 'unauthorized', 'message': '다시 PIN 을 입력해 주세요.'}
        if self.conflict_next:
            self.conflict_next = False
            return 409, {'ok': False, 'error': 'conflict', 'message': '다른 기기에서 먼저 수정됐어요. 새로고침 후 다시 시도해 주세요.'}

        if action == 'save_care':
            rid = body.get('id')
            if rid:
                hit = next((r for r in self.rows if r['id'] == rid), None)
                if not hit:
                    return 404, {'ok': False, 'error': 'not_found', 'message': '기록을 찾을 수 없습니다.'}
                if int(body.get('version') or 0) != int(hit['version']):
                    return 409, {'ok': False, 'error': 'conflict', 'message': '다른 기기에서 먼저 수정됐어요. 새로고침 후 다시 시도해 주세요.'}
                for k in FIELDS:
                    if k in ('id', 'version') or k not in body:
                        continue
                    hit[k] = body[k]
                hit['version'] = int(hit['version']) + 1
                hit['updatedAt'] = '2026-12-29T02:30:00.000Z'
                hit['updatedBy'] = 'care'
                return 200, {'ok': True, 'created': False, 'row': dict(hit)}
            # create — M5 멱등키(clientKey → refId): 같은 키가 이미 있으면 새로 만들지 않고 기존 행 반환
            key = body.get('refId') or body.get('clientKey') or ''
            if key:
                hit = next((r for r in self.rows if not r.get('deletedAt') and r.get('refId') == key), None)
                if hit:
                    return 200, {'ok': True, 'created': False, 'deduped': True, 'row': dict(hit)}
            self.seq += 1
            new = row(id='C20261229-NEW%03d' % self.seq, visitDate=body.get('visitDate', TODAY), visitTime=body.get('visitTime', ''),
                      name=body.get('name', ''), phone=body.get('phone', ''), kind=body.get('kind', '체험'),
                      source=body.get('source', '기타'), refId=key, memo=body.get('memo', ''), status='예정', outcome='미정', version=1)
            self.rows.append(new)
            return 200, {'ok': True, 'created': True, 'row': dict(new)}

        if action == 'delete_care':
            rid = body.get('id')
            hit = next((r for r in self.rows if r['id'] == rid), None)
            if not hit:
                return 404, {'ok': False, 'error': 'not_found', 'message': '기록을 찾을 수 없습니다.'}
            if int(body.get('version') or 0) != int(hit['version']):
                return 409, {'ok': False, 'error': 'conflict', 'message': '다른 기기에서 먼저 수정됐어요. 새로고침 후 다시 시도해 주세요.'}
            hit['deletedAt'] = '2026-12-29T03:00:00.000Z'
            hit['version'] = int(hit['version']) + 1
            hit['updatedAt'] = '2026-12-29T03:00:00.000Z'
            return 200, {'ok': True, 'deleted': rid, 'row': dict(hit)}

        return 400, {'ok': False, 'error': 'bad_request', 'field': 'action'}


def main():
    os.makedirs(SHOT_DIR, exist_ok=True)
    with open(os.path.join(ROOT, 'care', 'index.html'), encoding='utf-8') as f:
        html = f.read()

    failures = []
    checks = []

    def check(cond, name, detail=''):
        checks.append((name, bool(cond), detail))
        if not cond:
            failures.append(f'{name}{(" — " + str(detail)) if detail else ""}')
            print('  [FAIL] ' + name + ((' — ' + str(detail)) if detail else ''))
        else:
            print('  [ok]   ' + name)

    # 정적 보안·추적 점검
    forbidden = ['googletagmanager', 'gtag(', 'clarity.ms', 'fbq(', 'connect.facebook.net', 'G-3KX049M051', 'znn656iyqh', '2167051047512925']
    found = [t for t in forbidden if t.lower() in html.lower()]
    check(not found, 'care/index.html contains no tracking code (GA4/Clarity/GTM/Meta Pixel)', found)
    check('name="robots" content="noindex,nofollow"' in html, 'care/index.html has noindex,nofollow meta')
    check('/images/logo-light.png' in html, 'care/index.html uses the real logo asset')
    color_tokens = ['#e6d5b8', '#d8c9ae', 'gold', 'champagne']
    badcolors = [c for c in color_tokens if c in html.lower()]
    check(not badcolors, 'care/index.html has no gold/champagne accent', badcolors)

    backend = MockBackend()
    console_errors = []
    page_errors = []

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1, locale='ko-KR')
        try:
            ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=ORIGIN)
        except Exception:
            pass
        page = ctx.new_page()
        page.on('console', lambda m: console_errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: page_errors.append(str(e)))

        held = {'route': None}

        def router(route):
            req = route.request
            url = req.url
            if url.startswith(ORIGIN + '/api/care'):
                if backend.hold_next_get and req.method == 'GET':
                    backend.hold_next_get = False
                    held['route'] = route
                    return
                if backend.lose_next_api_response:
                    backend.lose_next_api_response = False
                    backend.handle(req.method, url, req.post_data)  # 서버에는 반영되지만 응답은 유실
                    route.abort()
                    return
                status, data = backend.handle(req.method, url, req.post_data)
                route.fulfill(status=status, content_type='application/json; charset=utf-8',
                              headers={'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow'},
                              body=json.dumps(data, ensure_ascii=False))
                return
            u = urlparse(url)
            if u.netloc == 'care.test' and u.path in ('/care', '/care/'):
                route.fulfill(status=200, content_type='text/html; charset=utf-8', body=html)
                return
            if u.netloc == 'care.test' and (u.path.startswith('/images/') or u.path == '/favicon.png'):
                fp = os.path.join(ROOT, u.path.lstrip('/'))
                if os.path.exists(fp):
                    ctype = 'image/png' if fp.endswith('.png') else 'image/jpeg'
                    route.fulfill(status=200, content_type=ctype, body=open(fp, 'rb').read())
                    return
            route.abort()

        ctx.route('**/*', router)
        page.goto(ORIGIN + '/care')
        page.wait_for_load_state('domcontentloaded')

        def shot(name, full=False):
            path = os.path.join(SHOT_DIR, name)
            page.screenshot(path=path, full_page=full)
            print('       saved ' + path)
            return path

        # ── 1. 로그인 화면 ──
        page.wait_for_selector('#loginScreen:not([hidden])')
        check(page.is_visible('#loginScreen'), 'unauthenticated → login screen shown')
        check(page.get_attribute('#pinInput', 'type') == 'password', 'PIN input is type=password')
        page.wait_for_timeout(120)
        shot('care_login_mobile.png')

        page.fill('#pinInput', 'wrong-pin')
        page.click('#loginBtn')
        page.wait_for_selector('#loginError:not([hidden])')
        check('올바르지 않' in page.inner_text('#loginError'), 'wrong PIN shows clear inline error', page.inner_text('#loginError'))

        # ── 2. 로그인 → 오늘 탭 ──
        page.fill('#pinInput', TEST_PIN)
        page.click('#loginBtn')
        page.wait_for_selector('#boardScreen:not([hidden])')
        page.wait_for_selector('.care-card')
        page.wait_for_timeout(150)
        cards = page.locator('.care-card')
        check(cards.count() == 3, 'today tab shows 3 cards (today + tomorrow)', cards.count())
        check(page.get_attribute('#tabToday', 'aria-selected') == 'true', '오늘 tab is default selected')
        check('오늘·내일' in page.inner_text('#viewHint'), 'today tab hint shown')
        first = page.locator('.care-card[data-id="C20261229-AAAAAA"]')
        check('김민수' in first.inner_text(), 'card shows member name')
        check(first.locator('.badge.kind-체험').count() == 1, 'card shows 체험 kind badge')
        check(first.locator('.badge.repeat').count() == 1 and '이력 2' in first.locator('.badge.repeat').inner_text(),
              'repeat badge shown when same phone has multiple rows', first.locator('.badge.repeat').inner_text())
        check('12/29 (화) 10:00' in first.inner_text(), 'card shows date/time')
        check('점프 주의' in first.locator('.memo').inner_text(), 'card shows 1-line memo preview')
        qnames = first.locator('.quick').all_inner_texts()
        check(qnames == ['등록', '보류', '미등록', '노쇼'], 'card has 4 quick buttons (no dropdown)', qnames)
        check(first.locator('a.act-call').get_attribute('href') == 'tel:01000000001', 'call button is tel: link')
        check(first.locator('a.act-sms').get_attribute('href') == 'sms:01000000001', 'sms button is sms: link')
        check(first.locator('.act-copy').count() == 1, 'copy button present')
        check('바디코디' in first.locator('.sms-note').inner_text(), 'sms notice mentions 바디코디')
        check(backend.calls and backend.calls[-1].get('action') == 'get' and backend.calls[-1].get('view') == 'today',
              'GET /api/care?view=today called on load')

        # 터치 타깃 40px+ / 가로 넘침 없음
        sizes = page.evaluate("""() => {
          const out = [];
          document.querySelectorAll('.tab, .quick, .act, .add-btn, .lock-btn, .card-open').forEach(el => {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) out.push({ cls: el.className, text: (el.textContent||'').trim().slice(0, 12), h: Math.round(r.height) });
          });
          return { items: out, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth };
        }""")
        small = [i for i in sizes['items'] if i['h'] < 40]
        check(not small, 'all touch targets on cards/tabs are 40px+ tall', small)
        check(sizes['scrollW'] <= sizes['innerW'], 'no horizontal overflow at 390px', [sizes['scrollW'], sizes['innerW']])
        shot('care_today_mobile.png')

        # ── 2-a. H2/M3 필터 규칙 — care/index.html filterLocal 이 api/care.js 와 같은 픽스처에서 같은 결과 ──
        fx_rows = [
            row(id='H2A-0001', visitDate='2026-12-14', visitTime='10:00', name='오래된보류', phone='01000000101', status='방문', outcome='보류', followUpAt='2026-12-29'),
            row(id='H2B-0002', visitDate='2026-12-14', visitTime='10:10', name='보류내일', phone='01000000102', status='방문', outcome='보류', followUpAt='2026-12-30'),
            row(id='H2C-0003', visitDate='2026-12-14', visitTime='10:00', name='등록됨', phone='01000000103', status='방문', outcome='등록', followUpAt='2026-12-29'),
            row(id='M3A-0004', visitDate='2026-12-29', visitTime='09:00', name='오늘예정', phone='01000000104', status='예정', outcome='미정', followUpAt=''),
            row(id='M3B-0005', visitDate='2026-12-29', visitTime='09:10', name='예정후속오늘', phone='01000000105', status='예정', outcome='미정', followUpAt='2026-12-29'),
            row(id='M3C-0006', visitDate='2026-12-29', visitTime='09:20', name='예정후속내일', phone='01000000106', status='예정', outcome='미정', followUpAt='2026-12-30'),
            row(id='H2D-0007', visitDate='2026-11-20', visitTime='10:00', name='지난후속', phone='01000000107', status='방문', outcome='미등록', followUpAt='2026-12-20'),
            row(id='H2E-0008', visitDate='2026-12-20', visitTime='10:00', name='취소됨', phone='01000000108', status='취소', outcome='미등록', followUpAt='2026-12-29'),
            row(id='H2F-0009', visitDate='2026-12-10', visitTime='10:00', name='오래미등록', phone='01000000109', status='방문', outcome='미등록', followUpAt=''),
            row(id='H2G-0010', visitDate='2026-12-29', visitTime='09:30', name='오늘노쇼', phone='01000000110', status='노쇼', outcome='미정', followUpAt=''),
        ]

        def local_filter(view):
            return page.evaluate("([rows, view, today]) => window.__DOT_CARE.filterLocal(rows, view, today).map(r => r.id)", [fx_rows, view, TODAY])

        fu_ids = local_filter('followup')
        check('H2A-0001' in fu_ids, 'H2 (care/index.html): 15일 전 방문 + 보류 + followUpAt=오늘 → 후속 추적에 노출', fu_ids)
        check(fu_ids == ['H2D-0007', 'H2A-0001', 'M3B-0005', 'H2G-0010'],
              'H2/M3 filterLocal followup matches api/care.js: due followUpAt included; 오늘 예정 without due followUpAt excluded; 취소/등록/14일밖/도래전 excluded', fu_ids)
        check(local_filter('today') == ['H2A-0001', 'M3A-0004', 'M3B-0005', 'M3C-0006', 'H2G-0010'],
              'H2 filterLocal today: today/tomorrow visits + followUpAt == today (미완료)', local_filter('today'))
        check(local_filter('week') == ['H2A-0001', 'H2B-0002', 'M3A-0004', 'M3B-0005', 'M3C-0006', 'H2G-0010'],
              'H2 filterLocal week: today..+7 visits + followUpAt in today..+7 (미완료)', local_filter('week'))

        # ── 2-b. M2 날짜 변경·복귀 시 자동 재조회 (30초 디바운스 · 편집 중 보류) ──
        def get_count():
            return sum(1 for c in backend.calls if c.get('action') == 'get')

        page.evaluate("() => { window.__DOT_CARE.setLastRefreshAt(Date.now()); }")
        before_ar = get_count()
        page.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_timeout(180)
        check(get_count() == before_ar, 'M2: visibilitychange within 30s debounce does not refetch', get_count() - before_ar)
        page.evaluate("() => { window.__DOT_CARE.setLastRefreshAt(Date.now() - 31000); document.dispatchEvent(new Event('visibilitychange')); }")
        page.wait_for_timeout(250)
        check(get_count() == before_ar + 1, 'M2: visibilitychange after 30s debounce auto-refetches the current view', get_count() - before_ar)
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")
        page.locator('.care-card[data-id="C20261229-AAAAAA"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        before_ar2 = get_count()
        page.evaluate("() => { window.__DOT_CARE.setLastRefreshAt(Date.now() - 31000); document.dispatchEvent(new Event('visibilitychange')); }")
        page.wait_for_timeout(220)
        check(get_count() == before_ar2, 'M2: auto refresh is held while the edit sheet is open', get_count() - before_ar2)
        page.click('#editCloseBtn')
        page.wait_for_selector('#editSheet', state='hidden')

        # ── 2-c. Low 1: 자동 재조회 실패 시 이미 떠 있는 목록은 그대로 두고 오류 토스트만 ──
        cards_before = page.locator('.care-card').count()
        check(cards_before == 3, 'Low 1 setup: 3 cards shown before failed auto refresh', cards_before)
        backend.fail_next_get = True
        page.evaluate("() => { window.__DOT_CARE.setLastRefreshAt(Date.now() - 31000); document.dispatchEvent(new Event('visibilitychange')); }")
        page.wait_for_function("() => !document.getElementById('toast').hidden && document.getElementById('toastText').textContent.indexOf('새로고침하지 못했어요') >= 0")
        page.wait_for_timeout(150)
        check(page.locator('.care-card').count() == cards_before,
              'Low 1: failed auto refresh keeps the existing cards visible (list is not blanked)', page.locator('.care-card').count())
        check(page.is_hidden('#errorCard'), 'Low 1: failed auto refresh does not replace the list with the error card')
        check(page.is_hidden('#listMsg'), 'Low 1: loading indicator hidden after failed auto refresh')
        check('목록을 새로고침하지 못했어요' in page.inner_text('#toast'),
              'Low 1: failed auto refresh shows an error toast instead', page.inner_text('#toast'))
        check(page.evaluate("() => window.__DOT_CARE.snapshot().view") == 'today', 'Low 1: view stays on today after failed auto refresh')
        # 다음 성공 재조회는 정상적으로 목록을 갱신한다
        page.evaluate("() => { window.__DOT_CARE.setLastRefreshAt(Date.now() - 31000); document.dispatchEvent(new Event('visibilitychange')); }")
        page.wait_for_timeout(250)
        check(page.locator('.care-card').count() == cards_before and page.is_hidden('#errorCard'),
              'Low 1: a later successful auto refresh still refreshes the list')

        # ── 3. 빠른 결과 버튼: 등록 ──
        before = len(backend.calls)
        page.locator('.care-card[data-id="C20261229-BBBBBB"] .quick[data-quick="등록"]').click()
        page.wait_for_function("() => document.querySelector('.care-card[data-id=\"C20261229-BBBBBB\"] .quick[data-quick=\"등록\"]').getAttribute('aria-pressed') === 'true'")
        saves = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        check(len(saves) == 1 and saves[0]['body'].get('outcome') == '등록' and saves[0]['body'].get('status') == '방문'
              and saves[0]['body'].get('version') == 1, 'quick 등록 sends outcome=등록 + status=방문 + version', saves)
        check(page.is_visible('#toast') and '저장했어요' in page.inner_text('#toast'), 'quick save shows toast')
        card_b = page.locator('.care-card[data-id="C20261229-BBBBBB"]')
        check(card_b.locator('.quick[data-quick="등록"]').get_attribute('aria-pressed') == 'true', '등록 button is pressed after save')
        check(card_b.locator('.meta-chip.st-방문').count() == 1, 'status chip updated to 방문')
        # ── 3-b. M7 빠른 결과 되돌리기 토스트 ──
        check(page.is_visible('#toastAction') and page.inner_text('#toastAction') == '되돌리기', 'M7: quick save toast offers 되돌리기', page.inner_text('#toastAction'))
        page.wait_for_timeout(100)
        shot('care_quick_undo_toast_mobile.png')
        before = len(backend.calls)
        page.click('#toastAction')
        page.wait_for_function("() => document.querySelector('.care-card[data-id=\"C20261229-BBBBBB\"] .quick[data-quick=\"등록\"]').getAttribute('aria-pressed') === 'false'")
        undos_q = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        check(len(undos_q) == 1 and undos_q[0]['body'].get('status') == '예정' and undos_q[0]['body'].get('outcome') == '미정'
              and undos_q[0]['body'].get('version') == 2 and undos_q[0]['body'].get('id') == 'C20261229-BBBBBB',
              'M7: undo sends save_care restoring previous status/outcome with the latest version', undos_q)
        check('되돌렸어요' in page.inner_text('#toast'), 'M7: undo shows 되돌렸어요 toast')
        card_b = page.locator('.care-card[data-id="C20261229-BBBBBB"]')
        check(card_b.locator('.quick[data-quick="등록"]').get_attribute('aria-pressed') == 'false', 'M7: quick button restored after undo')
        check(card_b.locator('.meta-chip.st-방문').count() == 0, 'M7: status chip back to 예정 after undo')
        # 이후 단계 기준으로 다시 등록 상태로 되돌린다
        page.locator('.care-card[data-id="C20261229-BBBBBB"] .quick[data-quick="등록"]').click()
        page.wait_for_function("() => document.querySelector('.care-card[data-id=\"C20261229-BBBBBB\"] .quick[data-quick=\"등록\"]').getAttribute('aria-pressed') === 'true'")
        check(page.locator('.care-card[data-id="C20261229-BBBBBB"] .meta-chip.st-방문').count() == 1, 'quick 등록 re-applied for following steps')

        # ── 4. 편집 바텀시트 ──
        page.locator('.care-card[data-id="C20261229-AAAAAA"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        check(page.inner_text('#editSheetTitle') == '김민수', 'edit sheet shows name title')
        check('체험 · 네이버 · 12/29 (화) 10:00' in page.inner_text('#editSheetSub'), 'edit sheet subtitle has kind/source/time', page.inner_text('#editSheetSub'))
        check(page.inner_text('#editPhone') == '010-0000-0001', 'edit sheet shows formatted phone')
        check(page.input_value('#editName') == '김민수', 'M4: edit sheet name input prefilled')
        check(page.input_value('#editPhoneInput') == '010-0000-0001', 'M4: edit sheet phone input prefilled formatted')
        check(page.input_value('#editVisitDate') == '2026-12-29', 'M4: edit sheet visitDate input prefilled')
        check(page.input_value('#editVisitTime') == '10:00', 'M4: edit sheet visitTime input prefilled')
        check(page.input_value('#editMemo') == '점프 주의 · 무릎 부담', 'edit sheet memo prefilled')
        check(page.get_attribute('#editMemo', 'placeholder') == '코칭 메모만 (예: 점프 주의, 어깨 부담)', 'memo placeholder has safe coaching hint')
        page.wait_for_timeout(120)
        shot('care_edit_sheet_mobile.png')

        # 번호 복사
        page.click('#copyPhoneBtn')
        page.wait_for_timeout(120)
        toast_text = page.inner_text('#toastText') if page.is_visible('#toast') else ''
        check('복사' in toast_text, 'copy phone shows toast', toast_text)

        # 편집 저장 (전화 확인·상태·결과·후속일·메모)
        page.check('#editCallDone')
        page.select_option('#editStatus', '방문')
        page.select_option('#editOutcome', '보류')
        page.fill('#editFollowUp', '2027-01-03')
        page.fill('#editMemo', '어깨 부담 · 점프 주의')
        before = len(backend.calls)
        page.click('#editSaveBtn')
        page.wait_for_selector('#editSheet', state='hidden')
        saves = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        sb = saves[0]['body'] if saves else {}
        check(len(saves) == 1 and sb.get('status') == '방문' and sb.get('outcome') == '보류' and sb.get('followUpAt') == '2027-01-03'
              and sb.get('memo') == '어깨 부담 · 점프 주의' and sb.get('version') == 1 and 'callAt' in sb and sb.get('callAt', '').endswith('Z'),
              'edit save sends partial patch with version + callAt timestamp', sb)
        check('name' not in sb and 'phone' not in sb, 'edit save does not send unchanged identity fields')
        first = page.locator('.care-card[data-id="C20261229-AAAAAA"]')
        check('어깨 부담 · 점프 주의' in first.locator('.memo').inner_text(), 'card memo preview updated after edit')
        check(first.locator('.meta-chip.is-follow').count() == 1 and '1/3' in first.locator('.meta-chip.is-follow').inner_text(), 'followUp chip shown on card')
        check(first.locator('.meta-chip.is-called').count() == 1, 'called chip shown on card')
        check(first.locator('.quick[data-quick="보류"]').get_attribute('aria-pressed') == 'true', '보류 quick button pressed after edit')

        # ── 5. 삭제 확인 + 되돌리기 ──
        page.locator('.care-card[data-id="C20261230-CCCCCC"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        page.click('#editDeleteBtn')
        page.wait_for_selector('#editConfirm:not([hidden])')
        check('삭제할까요' in page.inner_text('#editConfirm'), 'delete asks for confirmation before deleting')
        before = len(backend.calls)
        page.click('#editConfirmDelete')
        page.wait_for_selector('#editSheet', state='hidden')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
        dels = [c for c in backend.calls[before:] if c['action'] == 'delete_care']
        check(len(dels) == 1 and dels[0]['body'].get('id') == 'C20261230-CCCCCC' and dels[0]['body'].get('version') == 1,
              'confirm delete sends delete_care with version', dels)
        check(page.is_visible('#toast') and '삭제했어요' in page.inner_text('#toast') and page.is_visible('#toastAction')
              and page.inner_text('#toastAction') == '되돌리기', 'soft delete shows undo toast')
        page.wait_for_timeout(100)
        shot('care_undo_toast_mobile.png')
        before = len(backend.calls)
        page.click('#toastAction')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")
        undos = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        check(len(undos) == 1 and undos[0]['body'].get('deletedAt') == '' and undos[0]['body'].get('version') == 2
              and undos[0]['body'].get('id') == 'C20261230-CCCCCC', 'undo calls save_care with deletedAt:"" and post-delete version', undos)
        check('되돌렸어요' in page.inner_text('#toast'), 'undo shows toast')
        check(page.locator('.care-card[data-id="C20261230-CCCCCC"]').count() == 1, 'restored card reappears')

        # ── 6. 409 충돌 — 시트 유지 + 작성 중 메모 보존 + 최신값 안내 (M6) ──
        page.locator('.care-card[data-id="C20261229-AAAAAA"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        page.fill('#editMemo', '충돌 유발 메모')
        # 다른 기기가 먼저 수정한 상황 (서버 행 version 3 + 다른 메모)
        other = next(r for r in backend.rows if r['id'] == 'C20261229-AAAAAA')
        other['version'] = 3
        other['memo'] = '다른 기기에서 쓴 메모'
        other['updatedAt'] = '2026-12-29T02:45:00.000Z'
        backend.conflict_next = True
        page.click('#editSaveBtn')
        page.wait_for_selector('#editConflictBox:not([hidden])')
        check(page.is_visible('#editSheet'), 'M6: 409 keeps the edit sheet open (does not close)')
        check(page.input_value('#editMemo') == '충돌 유발 메모', 'M6: draft memo preserved after 409', page.input_value('#editMemo'))
        check(page.is_visible('#conflictBanner') and '다른 기기에서 먼저 수정됐어요 — 새로고침' in page.inner_text('#conflictBanner'),
              'M6/409: global conflict banner still shown', page.inner_text('#conflictBanner'))
        page.wait_for_function("() => document.getElementById('editConflictDetail').textContent.indexOf('최신 서버 값') === 0")
        detail = page.inner_text('#editConflictDetail')
        check('다른 기기에서 쓴 메모' in detail and '상태 방문' in detail and '결과 보류' in detail,
              'M6: conflict box shows the latest server values', detail)
        check(page.inner_text('#editConflictReloadBtn') == '새로고침해서 최신값 불러오기', 'M6: reload button label inside sheet', page.inner_text('#editConflictReloadBtn'))
        check(page.is_visible('#editDraftCopyBtn'), 'M6: draft memo copy button present inside sheet')
        page.evaluate("() => { const s = document.getElementById('editSheet'); s.scrollTop = s.scrollHeight; }")
        page.wait_for_timeout(120)
        shot('care_edit_conflict_mobile.png')
        page.click('#editConflictReloadBtn')
        page.wait_for_selector('#editConflictBox', state='hidden')
        check(page.is_visible('#editSheet'), 'M6: sheet stays open after loading latest values')
        check(page.input_value('#editMemo') == '충돌 유발 메모', 'M6: draft memo kept after applying latest server values')
        check(page.input_value('#editStatus') == '방문' and page.input_value('#editOutcome') == '보류', 'M6: form fields refreshed from latest server row')
        check('최신값을 불러왔어요' in page.inner_text('#editMsg'), 'M6: inline notice says latest values loaded', page.inner_text('#editMsg'))
        before = len(backend.calls)
        page.click('#editSaveBtn')
        page.wait_for_selector('#editSheet', state='hidden')
        resaves = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        rsb = resaves[0]['body'] if resaves else {}
        check(len(resaves) == 1 and rsb.get('version') == 3 and rsb.get('memo') == '충돌 유발 메모',
              'M6: save after reload uses the latest version (3) and the draft memo', rsb)
        check('충돌 유발 메모' in page.locator('.care-card[data-id="C20261229-AAAAAA"] .memo').inner_text(),
              'M6: draft memo saved to the row after conflict resolution')
        check(page.is_hidden('#conflictBanner'), 'M6: conflict banner cleared after resolving conflict')

        # ── 7. 탭: 이번주 · 후속 추적 ──
        before = len(backend.calls)
        page.click('#tabWeek')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 4")
        check(any(c.get('action') == 'get' and c.get('view') == 'week' for c in backend.calls[before:]),
              '이번주 tab requests view=week')
        check(page.locator('.care-card[data-id="C20270102-DDDDDD"]').count() == 1, 'week tab includes row within 7 days')
        check(page.get_attribute('#tabWeek', 'aria-selected') == 'true', '이번주 tab selected')
        page.click('#tabFollowup')
        page.wait_for_function("() => Array.from(document.querySelectorAll('.care-card')).every(c => c.dataset.id !== 'C20261229-BBBBBB')")
        check(page.locator('.care-card[data-id="C20261226-FFFFFF"]').count() == 1, 'followup tab includes 보류 row from last 14 days')
        check(page.locator('.care-card[data-id="C20261228-EEEEEE"]').locator('.meta-chip.st-노쇼').count() == 1, 'followup tab includes 노쇼 row')
        check(page.locator('.care-card[data-id="C20261229-BBBBBB"]').count() == 0, 'followup tab excludes 등록 outcome')
        check(page.locator('.care-card[data-id="C20261229-AAAAAA"]').count() == 1, 'followup tab includes today 방문/보류 row')
        check(page.locator('.care-card').count() == 3, 'followup tab shows 3 cards', page.locator('.care-card').count())
        # ── 7-b. Low: 삭제·되돌리기 후 이력 N 배지 즉시 재계산 ──
        check(page.locator('.care-card[data-id="C20261229-AAAAAA"] .badge.repeat').count() == 1,
              'Low: history badge shown for repeat phone before delete')
        page.locator('.care-card[data-id="C20261228-EEEEEE"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        page.click('#editDeleteBtn')
        page.wait_for_selector('#editConfirm:not([hidden])')
        page.click('#editConfirmDelete')
        page.wait_for_selector('#editSheet', state='hidden')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
        check(page.locator('.care-card[data-id="C20261228-EEEEEE"]').count() == 0, 'Low: deleted row removed from followup list')
        check(page.locator('.care-card[data-id="C20261229-AAAAAA"] .badge.repeat').count() == 0,
              'Low: history badge recalculated immediately after delete (이력 2 → gone)')
        page.click('#toastAction')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")
        check(page.locator('.care-card[data-id="C20261229-AAAAAA"] .badge.repeat').count() == 1 and
              '이력 2' in page.locator('.care-card[data-id="C20261229-AAAAAA"] .badge.repeat').inner_text(),
              'Low: history badge recomputed after undo (이력 2 returns)')
        page.click('#tabToday')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")

        # ── 8. + 추가 중복 경고 ──
        page.click('#addBtn')
        page.wait_for_selector('#addSheet:not([hidden])')
        page.fill('#addName', '김민수')
        page.fill('#addPhone', '010-0000-0001')
        page.fill('#addDate', '2026-12-29')
        page.fill('#addTime', '10:00')
        page.wait_for_selector('#addDupWarn:not([hidden])')
        dup_text = page.inner_text('#addDupWarn')
        check('같은 번호·날짜·시간의 기록이 이미 있어요' in dup_text and '김민수' in dup_text, 'add sheet warns on duplicate phone+date+time', dup_text)
        check(page.inner_text('#addSaveBtn') == '그래도 추가', 'add submit label changes to 그래도 추가 on duplicate')
        page.wait_for_timeout(100)
        shot('care_add_dup_warning_mobile.png')

        # 중복 아닌 값으로 바꾸면 경고 사라짐 → 새 기록 추가
        page.fill('#addPhone', '010-0000-0099')
        page.wait_for_selector('#addDupWarn', state='hidden')
        check(page.inner_text('#addSaveBtn') == '추가', 'duplicate warning clears when phone changes')
        page.fill('#addName', '홍길동')
        page.fill('#addTime', '14:00')
        page.select_option('#addKind', '드랍인')
        page.select_option('#addSource', '당근')
        before = len(backend.calls)
        page.click('#addSaveBtn')
        page.wait_for_selector('#addSheet', state='hidden')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 4")
        creates = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        cb = creates[0]['body'] if creates else {}
        check(len(creates) == 1 and cb.get('name') == '홍길동' and cb.get('phone') == '01000000099' and cb.get('visitDate') == '2026-12-29'
              and cb.get('visitTime') == '14:00' and cb.get('kind') == '드랍인' and cb.get('source') == '당근' and 'id' not in cb,
              'add submits save_care create without id', cb)
        check(str(cb.get('clientKey', '')).startswith('care_'), 'M5: add create sends a one-time care_ clientKey', cb.get('clientKey'))
        check(page.locator('.care-card .name', has_text='홍길동').count() == 1, 'new manual row appears in list')
        check('추가했어요' in page.inner_text('#toast'), 'add shows toast')

        # ── 8-b. M5 멱등키: 응답 유실(타임아웃) 후 재시도해도 중복 생성 없음 ──
        page.click('#addBtn')
        page.wait_for_selector('#addSheet:not([hidden])')
        page.fill('#addName', '박영희')
        page.fill('#addPhone', '010-0000-0098')
        page.fill('#addDate', '2027-01-06')
        page.fill('#addTime', '15:00')
        k1 = page.evaluate("() => window.__DOT_CARE.snapshot().addClientKey")
        check(k1.startswith('care_'), 'M5: add sheet generates a one-time care_ clientKey', k1)
        before = len(backend.calls)
        backend.lose_next_api_response = True
        page.click('#addSaveBtn')
        page.wait_for_selector('#addMsg:not([hidden])')
        first_call = [c for c in backend.calls[before:] if c['action'] == 'save_care'][0]
        check(first_call['body'].get('clientKey') == k1, 'M5: first create attempt sends the clientKey', first_call['body'].get('clientKey'))
        check('추가하지 못했어요' in page.inner_text('#addMsg'), 'M5: lost response shows retryable error inside sheet', page.inner_text('#addMsg'))
        check(page.is_visible('#addSheet'), 'M5: add sheet stays open after lost response')
        before = len(backend.calls)
        page.click('#addSaveBtn')
        page.wait_for_selector('#addSheet', state='hidden')
        page.wait_for_timeout(150)
        retries = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        check(len(retries) == 1 and retries[0]['body'].get('clientKey') == k1, 'M5: retry reuses the same clientKey', retries)
        check('이미 추가된 기록이에요' in page.inner_text('#toast'), 'M5: deduped retry tells the user the row already exists', page.inner_text('#toast'))
        py_hits = [r for r in backend.rows if r['name'] == '박영희' and not r.get('deletedAt')]
        check(len(py_hits) == 1 and py_hits[0].get('refId') == k1, 'M5: exactly one row exists after lost-response retry (idempotent)', [(r['id'], r.get('refId')) for r in py_hits])

        # ── 8-c. Low 2: 응답 유실 후 내용을 고쳐 재시도 → clientKey 회전(새 내용 저장), 그대로면 재사용(멱등) ──
        page.click('#addBtn')
        page.wait_for_selector('#addSheet:not([hidden])')
        page.fill('#addName', '최수민')
        page.fill('#addPhone', '010-0000-0096')
        page.fill('#addDate', '2027-01-07')
        page.fill('#addTime', '16:00')
        k1 = page.evaluate("() => window.__DOT_CARE.snapshot().addClientKey")
        before = len(backend.calls)
        backend.lose_next_api_response = True
        page.click('#addSaveBtn')
        page.wait_for_selector('#addMsg:not([hidden])')
        lost_call = [c for c in backend.calls[before:] if c['action'] == 'save_care'][0]
        check(lost_call['body'].get('clientKey') == k1, 'Low 2: first attempt (lost response) sends clientKey k1', lost_call['body'].get('clientKey'))
        # 내용을 고친다: 이름을 바꾸면 새 clientKey 로 회전해야 새 내용이 옛 행으로 덮이지 않는다
        page.fill('#addName', '최수민2')
        k2 = page.evaluate("() => window.__DOT_CARE.snapshot().addClientKey")
        check(k2.startswith('care_') and k2 != k1, 'Low 2: editing an add-form input after a failed submit rotates clientKey', [k1, k2])
        before = len(backend.calls)
        page.click('#addSaveBtn')
        page.wait_for_selector('#addSheet', state='hidden')
        page.wait_for_timeout(150)
        retry_calls = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        check(len(retry_calls) == 1 and retry_calls[0]['body'].get('clientKey') == k2 and retry_calls[0]['body'].get('name') == '최수민2',
              'Low 2: edited retry sends the rotated clientKey and the edited name', retry_calls)
        check('추가했어요' in page.inner_text('#toast'), 'Low 2: edited retry creates a new row with the edited values (not stale dedup)', page.inner_text('#toast'))
        cm_hits = [r for r in backend.rows if r['name'].startswith('최수민') and not r.get('deletedAt')]
        edited_hits = [r for r in cm_hits if r['name'] == '최수민2']
        check(len(edited_hits) == 1 and edited_hits[0].get('refId') == k2 and edited_hits[0].get('phone') == '01000000096',
              'Low 2: edited row exists with the edited name and the rotated key', [(r['name'], r.get('refId')) for r in cm_hits])
        # 같은 내용으로 되돌리면 처음에 썼던 키를 다시 사용한다
        page.click('#addBtn')
        page.wait_for_selector('#addSheet:not([hidden])')
        page.fill('#addName', '최수민')
        page.fill('#addPhone', '010-0000-0096')
        page.fill('#addDate', '2027-01-07')
        page.fill('#addTime', '16:00')
        k3 = page.evaluate("() => window.__DOT_CARE.snapshot().addClientKey")
        backend.lose_next_api_response = True
        page.click('#addSaveBtn')
        page.wait_for_selector('#addMsg:not([hidden])')
        page.fill('#addName', '최수민임시')
        k4 = page.evaluate("() => window.__DOT_CARE.snapshot().addClientKey")
        check(k4 != k3, 'Low 2: changing an input rotates away from the failed key', [k3, k4])
        page.fill('#addName', '최수민')
        k5 = page.evaluate("() => window.__DOT_CARE.snapshot().addClientKey")
        check(k5 == k3, 'Low 2: reverting to the exact submitted payload reuses that payload key (idempotent)', [k3, k4, k5])
        cm_before = len([r for r in backend.rows if r['name'] == '최수민' and not r.get('deletedAt')])
        before = len(backend.calls)
        page.click('#addSaveBtn')
        page.wait_for_selector('#addSheet', state='hidden')
        page.wait_for_timeout(150)
        revert_calls = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        check(len(revert_calls) == 1 and revert_calls[0]['body'].get('clientKey') == k3 and '이미 추가된 기록이에요' in page.inner_text('#toast'),
              'Low 2: reverted retry reuses the original key → dedup toast, no duplicate row', revert_calls)
        cm2_hits = [r for r in backend.rows if r['name'] == '최수민' and not r.get('deletedAt')]
        check(len(cm2_hits) == cm_before and len([r for r in cm2_hits if r.get('refId') == k3]) == 1,
              'Low 2: reverted retry adds no row (exactly one row holds the k3 refId)', [(r['id'], r.get('refId')) for r in cm2_hits])

        # ── 9. 오류 상태 + 다시 시도 ──
        backend.fail_next_get = True
        page.click('#tabWeek')
        page.wait_for_selector('#errorCard:not([hidden])')
        check('불러오지 못했어요' in page.inner_text('#errorCard'), 'load failure shows friendly error card')
        check(backend.calls[-1]['view'] == 'week' if backend.calls[-1].get('action') == 'get' else True, 'failed view recorded')
        page.click('#retryBtn')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 5")
        check(page.is_hidden('#errorCard'), 'retry loads list after error')

        # ── 10. M4 편집 시트 이름·번호·날짜·시간 수정 ──
        hong = page.locator('.care-card', has_text='홍길동').first
        hong.locator('.card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        check(page.input_value('#editName') == '홍길동' and page.input_value('#editPhoneInput') == '010-0000-0099'
              and page.input_value('#editVisitDate') == '2026-12-29' and page.input_value('#editVisitTime') == '14:00',
              'M4: edit sheet prefills name/phone/visitDate/visitTime', [page.input_value('#editName'), page.input_value('#editPhoneInput'), page.input_value('#editVisitDate'), page.input_value('#editVisitTime')])
        page.fill('#editPhoneInput', '123')
        page.click('#editSaveBtn')
        page.wait_for_selector('#editMsg:not([hidden])')
        check('휴대폰 번호를 확인해 주세요' in page.inner_text('#editMsg'), 'M4: edit sheet reuses phone validation', page.inner_text('#editMsg'))
        page.fill('#editPhoneInput', '010-0000-0097')
        page.fill('#editName', '')
        page.click('#editSaveBtn')
        check('이름을 입력해 주세요' in page.inner_text('#editMsg'), 'M4: edit sheet reuses name validation', page.inner_text('#editMsg'))
        page.fill('#editName', '홍길순')
        page.fill('#editVisitDate', '')
        page.click('#editSaveBtn')
        check('방문 날짜를 선택해 주세요' in page.inner_text('#editMsg'), 'M4: edit sheet requires visitDate', page.inner_text('#editMsg'))
        page.fill('#editVisitDate', '2026-12-30')
        page.fill('#editVisitTime', '15:30')
        check(page.inner_text('#editPhone') == '010-0000-0097', 'M4: phone display/copy follows edited phone input', page.inner_text('#editPhone'))
        before = len(backend.calls)
        page.click('#editSaveBtn')
        page.wait_for_selector('#editSheet', state='hidden')
        ident_saves = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        ib = ident_saves[0]['body'] if ident_saves else {}
        check(len(ident_saves) == 1 and ib.get('name') == '홍길순' and ib.get('phone') == '01000000097'
              and ib.get('visitDate') == '2026-12-30' and ib.get('visitTime') == '15:30' and ib.get('version') == 1,
              'M4: save sends name/phone/visitDate/visitTime patch with version', ib)
        hong2 = page.locator('.care-card', has_text='홍길순')
        check(hong2.count() == 1 and '12/30 (수) 15:30' in hong2.first.inner_text(),
              'M4: card shows updated name/date/time after identity edit', hong2.first.inner_text() if hong2.count() else '')
        check(hong2.first.locator('a.act-call').get_attribute('href') == 'tel:01000000097', 'M4: call link uses updated phone')

        # ── 11. M1 잠금(로그아웃) — 실패 표시 · 비행 중 요청 취소 · 뒤늦은 응답 무시 ──
        backend.logout_fail_next = True
        page.click('#lockBtn')
        page.wait_for_function("() => !document.getElementById('toast').hidden && document.getElementById('toastText').textContent.indexOf('잠그지 못했어요') >= 0")
        check('잠그지 못했어요' in page.inner_text('#toast'), 'M1: failed logout shows an error toast', page.inner_text('#toast'))
        check(page.is_visible('#boardScreen') and page.is_hidden('#loginScreen'), 'M1: failed logout keeps the board (no login screen switch)')
        page.wait_for_timeout(300)
        check(any(c.get('action') == 'get' for c in backend.calls[-3:]), 'M1: failed logout resyncs the list')

        epoch_before = page.evaluate("() => window.__DOT_CARE.snapshot().epoch")
        backend.hold_next_get = True
        page.click('#tabToday')  # 현재 week → today, GET 요청이 붙잡힌다
        page.wait_for_timeout(200)
        check(held['route'] is not None, 'M1 setup: GET held in flight while logging out')
        page.click('#lockBtn')
        page.wait_for_selector('#loginScreen:not([hidden])')
        check(backend.calls[-1]['action'] == 'logout', 'lock button calls logout')
        check(page.is_visible('#loginScreen') and page.is_hidden('#boardScreen'), 'logout returns to login screen')
        epoch_after = page.evaluate("() => window.__DOT_CARE.snapshot().epoch")
        check(epoch_after == epoch_before + 1, 'M1: logout increments authEpoch (stale responses ignored)', [epoch_before, epoch_after])
        route = held['route']
        held['route'] = None
        stale_body = payload(backend.rows, 'today', TODAY)
        try:
            route.fulfill(status=200, content_type='application/json; charset=utf-8', body=json.dumps(stale_body, ensure_ascii=False))
            fulfilled = True
        except Exception:
            fulfilled = False  # AbortController 가 이미 요청을 취소함
        page.wait_for_timeout(280)
        check(page.is_visible('#loginScreen') and page.is_hidden('#boardScreen') and page.locator('.care-card').count() == 0,
              'M1: late response after logout is ignored (board stays empty on login screen)', [fulfilled, page.locator('.care-card').count()])

        # ── 12. R1 (클로드 재검수): 409 충돌 새로고침 — 내가 바꾼 항목만 보존, 나머지는 서버 최신값 ──
        def new_care_page(width, height, rows_fixture):
            be = MockBackend()
            be.auth = True
            be.rows = rows_fixture
            c2 = browser.new_context(viewport={'width': width, 'height': height}, device_scale_factor=1, locale='ko-KR')
            p2 = c2.new_page()
            errs = []
            p2.on('pageerror', lambda e: errs.append(str(e)))

            def r2(route):
                req = route.request
                url = req.url
                if url.startswith(ORIGIN + '/api/care'):
                    status, data = be.handle(req.method, url, req.post_data)
                    route.fulfill(status=status, content_type='application/json; charset=utf-8',
                                  headers={'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow'},
                                  body=json.dumps(data, ensure_ascii=False))
                    return
                u = urlparse(url)
                if u.netloc == 'care.test' and u.path in ('/care', '/care/'):
                    route.fulfill(status=200, content_type='text/html; charset=utf-8', body=html)
                    return
                if u.netloc == 'care.test' and (u.path.startswith('/images/') or u.path == '/favicon.png'):
                    fp = os.path.join(ROOT, u.path.lstrip('/'))
                    if os.path.exists(fp):
                        ctype = 'image/png' if fp.endswith('.png') else 'image/jpeg'
                        route.fulfill(status=200, content_type=ctype, body=open(fp, 'rb').read())
                        return
                route.abort()

            c2.route('**/*', r2)
            p2.goto(ORIGIN + '/care')
            p2.wait_for_load_state('domcontentloaded')
            p2.wait_for_selector('.care-card')
            return c2, p2, be, errs

        def r1_scenario(width, height, tag, shot_name=None):
            fixture = [row(id='C20261229-R1A001', visitDate=TODAY, visitTime='11:00', name='윤도현', phone='01000000021',
                           kind='체험', source='당근', memo='첫 방문', status='예정', outcome='미정', version=1)]
            c2, p2, be, errs = new_care_page(width, height, fixture)
            try:
                p2.locator('.care-card[data-id="C20261229-R1A001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                check(p2.input_value('#editMemo') == '첫 방문' and p2.input_value('#editOutcome') == '미정',
                      'R1 [%s]: A opens the edit sheet with memo=첫 방문, outcome=미정' % tag,
                      [p2.input_value('#editMemo'), p2.input_value('#editOutcome')])
                # B updates the server row: memo → 무릎 주의 (version 1 → 2)
                other = next(r for r in be.rows if r['id'] == 'C20261229-R1A001')
                other['memo'] = '무릎 주의'
                other['version'] = 2
                other['updatedAt'] = '2026-12-29T02:50:00.000Z'
                # A changes ONLY outcome → 보류 (memo untouched), saves → 409
                p2.select_option('#editOutcome', '보류')
                before = len(be.calls)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editConflictBox:not([hidden])')
                conflict_calls = [c for c in be.calls[before:] if c['action'] == 'save_care']
                check(len(conflict_calls) == 1 and conflict_calls[0]['body'].get('version') == 1 and conflict_calls[0]['body'].get('outcome') == '보류'
                      and 'memo' not in conflict_calls[0]['body'],
                      'R1 [%s]: A sends only outcome=보류 against stale version 1 → 409' % tag, conflict_calls)
                p2.wait_for_function("() => document.getElementById('editConflictDetail').textContent.indexOf('최신 서버 값') === 0")
                check('무릎 주의' in p2.inner_text('#editConflictDetail'),
                      'R1 [%s]: conflict box announces the server memo (무릎 주의)' % tag, p2.inner_text('#editConflictDetail'))
                # A clicks conflict reload
                p2.click('#editConflictReloadBtn')
                p2.wait_for_selector('#editConflictBox', state='hidden')
                check(p2.input_value('#editMemo') == '무릎 주의',
                      'R1 [%s]: after reload, the untouched memo takes the server value (무릎 주의)' % tag, p2.input_value('#editMemo'))
                check(p2.input_value('#editOutcome') == '보류',
                      'R1 [%s]: after reload, A changed outcome (보류) is preserved' % tag, p2.input_value('#editOutcome'))
                check(p2.input_value('#editStatus') == '예정',
                      'R1 [%s]: untouched status refreshed from server (예정)' % tag, p2.input_value('#editStatus'))
                msg = p2.inner_text('#editMsg')
                check('내가 바꾼 항목은 그대로 두었어요' in msg,
                      'R1 [%s]: message says 내가 바꾼 항목은 그대로 두었어요' % tag, msg)
                check(p2.is_visible('#editSheet'), 'R1 [%s]: sheet stays open after conflict reload' % tag)
                if shot_name:
                    p2.evaluate("() => { const s = document.getElementById('editSheet'); s.scrollTop = s.scrollHeight; }")
                    p2.wait_for_timeout(120)
                    shot_path = os.path.join(SHOT_DIR, shot_name)
                    p2.screenshot(path=shot_path)
                    print('       saved ' + shot_path)
                # A clicks Save → success with the latest version
                before = len(be.calls)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                resaves = [c for c in be.calls[before:] if c['action'] == 'save_care']
                sb2 = resaves[0]['body'] if resaves else {}
                check(len(resaves) == 1 and sb2.get('version') == 2 and sb2.get('outcome') == '보류'
                      and sb2.get('memo') in (None, '무릎 주의') and sb2.get('memo') != '첫 방문',
                      'R1 [%s]: save after reload carries latest version 2 + outcome=보류 and leaves memo=무릎 주의' % tag, sb2)
                final = next(r for r in be.rows if r['id'] == 'C20261229-R1A001')
                check(final['version'] == 3 and final['outcome'] == '보류' and final['memo'] == '무릎 주의',
                      'R1 [%s]: final row keeps the server memo (무릎 주의) and A outcome (보류)' % tag,
                      {k: final[k] for k in ('version', 'outcome', 'memo')})
                check(p2.is_hidden('#conflictBanner'), 'R1 [%s]: conflict banner cleared after resolution' % tag)
                check(not errs, 'R1 [%s]: no uncaught page errors' % tag, errs)
            finally:
                c2.close()

        r1_scenario(390, 844, '390px', shot_name='care_edit_conflict_reload_mobile.png')
        r1_scenario(320, 568, '320px')

        # ── 12-b. R1 역방향: A 는 메모만 바꿈, B 는 결과·상태를 바꿈 → 서버 결과·상태 + 내 메모 ──
        def r1_reverse_scenario():
            fixture = [row(id='C20261229-R1B001', visitDate=TODAY, visitTime='12:00', name='한지민', phone='01000000022',
                           kind='체험', source='인스타', memo='첫 방문', status='예정', outcome='미정', version=1)]
            c2, p2, be, errs = new_care_page(390, 844, fixture)
            try:
                p2.locator('.care-card[data-id="C20261229-R1B001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                other = next(r for r in be.rows if r['id'] == 'C20261229-R1B001')
                other['outcome'] = '등록'
                other['status'] = '방문'
                other['version'] = 2
                # A changes ONLY memo
                p2.fill('#editMemo', '어깨 조심')
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editConflictBox:not([hidden])')
                p2.wait_for_function("() => document.getElementById('editConflictDetail').textContent.indexOf('최신 서버 값') === 0")
                p2.click('#editConflictReloadBtn')
                p2.wait_for_selector('#editConflictBox', state='hidden')
                check(p2.input_value('#editMemo') == '어깨 조심',
                      'R1 reverse: A changed memo (어깨 조심) is preserved after reload', p2.input_value('#editMemo'))
                check(p2.input_value('#editOutcome') == '등록' and p2.input_value('#editStatus') == '방문',
                      'R1 reverse: server outcome/status (등록/방문) come from the server after reload',
                      [p2.input_value('#editOutcome'), p2.input_value('#editStatus')])
                check('내가 바꾼 항목은 그대로 두었어요' in p2.inner_text('#editMsg'),
                      'R1 reverse: message mentions the preserved changed fields', p2.inner_text('#editMsg'))
                before = len(be.calls)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                resaves = [c for c in be.calls[before:] if c['action'] == 'save_care']
                sb2 = resaves[0]['body'] if resaves else {}
                check(len(resaves) == 1 and sb2.get('version') == 2 and sb2.get('memo') == '어깨 조심'
                      and sb2.get('outcome') in (None, '등록') and sb2.get('status') in (None, '방문'),
                      'R1 reverse: save after reload sends version 2 + memo=어깨 조심 and keeps server outcome=등록', sb2)
                final = next(r for r in be.rows if r['id'] == 'C20261229-R1B001')
                check(final['outcome'] == '등록' and final['status'] == '방문' and final['memo'] == '어깨 조심' and final['version'] == 3,
                      'R1 reverse: final row has server outcome=등록 + A memo=어깨 조심',
                      {k: final[k] for k in ('version', 'status', 'outcome', 'memo')})
            finally:
                c2.close()

        r1_reverse_scenario()

        # ── 12-c. R1 전화·체크박스: 안 건드린 '형식 있는 번호'는 변경으로 치지 않는다 · 전화 확인함은 내 값 유지 ──
        def r1_phone_check_scenario():
            fixture = [row(id='C20261229-R1C001', visitDate=TODAY, visitTime='13:00', name='오세훈', phone='01000000023',
                           kind='체험', source='기타', memo='첫 방문', status='예정', outcome='미정', version=1)]
            c2, p2, be, errs = new_care_page(390, 844, fixture)
            try:
                p2.locator('.care-card[data-id="C20261229-R1C001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                check(p2.input_value('#editPhoneInput') == '010-0000-0023', 'R1 phone: prefilled formatted phone', p2.input_value('#editPhoneInput'))
                other = next(r for r in be.rows if r['id'] == 'C20261229-R1C001')
                other['phone'] = '01000000077'
                other['memo'] = '무릎 주의'
                other['version'] = 2
                # A leaves the formatted phone untouched, only checks 전화 확인함
                p2.check('#editCallDone')
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editConflictBox:not([hidden])')
                p2.wait_for_function("() => document.getElementById('editConflictDetail').textContent.indexOf('최신 서버 값') === 0")
                p2.click('#editConflictReloadBtn')
                p2.wait_for_selector('#editConflictBox', state='hidden')
                check(p2.input_value('#editPhoneInput') == '010-0000-0077',
                      'R1 phone: untouched formatted phone is not treated as changed — server phone (010-0000-0077) wins after reload',
                      p2.input_value('#editPhoneInput'))
                check(p2.is_checked('#editCallDone'), 'R1 phone: A checked 전화 확인함 is preserved after reload')
                check(p2.input_value('#editMemo') == '무릎 주의', 'R1 phone: untouched memo takes the server value', p2.input_value('#editMemo'))
                check(p2.inner_text('#editPhone') == '010-0000-0077', 'R1 phone: phone display follows server phone after reload', p2.inner_text('#editPhone'))
                before = len(be.calls)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                resaves = [c for c in be.calls[before:] if c['action'] == 'save_care']
                sb2 = resaves[0]['body'] if resaves else {}
                check(len(resaves) == 1 and sb2.get('version') == 2 and 'phone' not in sb2 and 'memo' not in sb2
                      and str(sb2.get('callAt', '')).endswith('Z'),
                      'R1 phone: save after reload sends version 2 + callAt only (no phone/memo overwrite)', sb2)
                final = next(r for r in be.rows if r['id'] == 'C20261229-R1C001')
                check(final['phone'] == '01000000077' and final['memo'] == '무릎 주의' and str(final.get('callAt', '')).endswith('Z'),
                      'R1 phone: final row keeps server phone/memo and A checked callAt',
                      {k: final[k] for k in ('phone', 'memo', 'callAt')})
            finally:
                c2.close()

        r1_phone_check_scenario()

        check(not page_errors, 'no uncaught page errors', page_errors)
        # 콘솔 오류: favicon/font 차단과 의도적으로 유발한 401/409/500 응답의 브라우저 리소스 로그는 제외하고
        # 스크립트 오류만 본다 (치명적 JS 오류는 page_errors 로 따로 확인).
        js_console = [e for e in console_errors
                      if 'favicon' not in e and 'fonts' not in e and 'net::ERR_FAILED' not in e
                      and 'Failed to load resource' not in e]
        check(not js_console, 'no console errors', js_console[:5])

        browser.close()

    print('\nUI checks: %d/%d passed' % (len(checks) - len(failures), len(checks)))
    if failures:
        print('FAILED:')
        for f in failures:
            print('  - ' + f)
        sys.exit(1)
    print('RESULT: ALL PASS')


if __name__ == '__main__':
    main()
