#!/usr/bin/env python3
""" /care 브리핑 보드 페이지 테스트 (Playwright · /api/care 는 가짜 백엔드로 대체)

    python3 tests/care-page.test.py [스크린샷_폴더]

  · 로그인(PIN) 화면 · 오늘/예정/후속 탭 · 3초 브리핑 카드(시간·이름·배지·메모·전화번호 tel: 링크)
  · 카드 안에 버튼 뭉치 없음 — 카드 탭 → 편집/상태 시트(빠른 선택 4개: 등록 완료·고민 중·등록 거절·노쇼, 1줄 · 전화 확인함 없음)
  · 편집 시트(이름·번호·방문 날짜·시간 + 상태/결과/후속일/메모 저장) · 삭제 확인 + 되돌리기 토스트
  · 409 시트 유지·최신값 배너(M6) · 이력 배지 재계산(Low) · 삭제 직후 탭 배지 카운트 즉시 갱신
  · 오늘 탭은 오직 오늘(visitDate === today)만 · 예정 탭은 내일~+7일 · 후속은 등록이 아닌 건(취소 포함) 14일/도래 후속 + 접힌 '등록 거절 n건'
  · M1: 저장하지 않은 변경(빠른 선택 칩·체크·입력·메모)이 있으면 바깥/X/Esc 닫기를 한 번 확인(계속 편집 · 저장 안 하고 닫기)
  · Low 1: 오늘 탭 상단 '오늘 후속 n건' 안내(탭하면 후속 탭 · 0건이면 숨김)
  · Low 2: 오늘 탭 배지는 활성(예정·방문) 건수만 · 당일 취소·노쇼는 하단 접기 섹션으로 구분
  · Low 3: 320px 편집 시트 전화번호·날짜 입력칸 잘림·가로 넘칩 없음
  · 긴 메모 잘림 없음(80자+ 한글 문장이 카드 안에서 여러 줄로 끝까지) · 짧은 메모(28자 이하)는 ' · '가 있어도 1줄 그대로 · 긴 메모만 ' · ' 항목/줄바꿈 분리(공백 없는 '·'는 유지, 불릿·여백 없는 컴팩트) · 편집 시트 textarea 원문 유지 · 390/320 가로 넘침 없음
  · 자동 재조회(M2) · 잠금 실패/응답 경쟁(M1) · 멱등키 재시도(M5)
  · 390×844 · 320×568 뷰포트에서 터치 타깃 40px+ · 가로 넘침 없음 · 추적 코드 없음 · 전문용어 없음
  · 스크린샷: care_login_mobile.png / care_today_mobile.png / care_week_mobile.png /
              care_edit_sheet_mobile.png / care_add_dup_warning_mobile.png / care_undo_toast_mobile.png /
              care_edit_conflict_mobile.png / care_edit_conflict_reload_mobile.png / care_today_320.png / care_long_memo_390.png /
              care_followup_declined_390.png / care_edit_clean_390.png

  데이터는 전부 가짜다 (김민수 같은 더미 이름, 010-0000-000X 번호). 실제 회원 정보 없음.
"""
import copy
import datetime
import json
import os
import re
import sys
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
SHOT_DIR = sys.argv[1] if len(sys.argv) > 1 else os.path.abspath(os.path.join(ROOT, '..', 'care-pr-screenshots'))
ORIGIN = 'https://care.test'
KST = datetime.timezone(datetime.timedelta(hours=9))
# 페이지의 '오늘'은 실제 KST 날짜(kstToday)와 같아야 자동 재조회·날짜 이동 테스트가 날짜에 독립적이다.
TODAY = datetime.datetime.now(KST).date().isoformat()
FX_TODAY = '2026-12-29'  # filterLocal 픽스처 전용 고정 날짜
TEST_PIN = 'test-pin-1234'  # 가짜 테스트 PIN (실제 CARE_PIN 아님)
WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일']


def fmt_ko(iso):
    y, m, d = map(int, iso.split('-'))
    return '%d/%d (%s)' % (m, d, WEEKDAYS[datetime.date(y, m, d).weekday()])


def fmt_short(iso):
    y, m, d = map(int, iso.split('-'))
    return '%d/%d' % (m, d)

FIELDS = [
    'id', 'visitDate', 'visitTime', 'name', 'phone', 'kind', 'source', 'refId', 'leadKey', 'status',
    'outcome', 'sms1At', 'sms2At', 'followUpAt', 'memo', 'createdAt', 'updatedAt', 'updatedBy',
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
        row(id='C20261229-AAAAAA', visitDate=TODAY, visitTime='10:00', name='김민수', phone='01000000001',
            kind='체험', source='네이버', memo='점프 주의 · 무릎 부담'),
        row(id='C20261229-BBBBBB', visitDate=TODAY, visitTime='19:30', name='이서연', phone='01000000002',
            kind='체험', source='랜딩', memo=''),
        row(id='C20261230-CCCCCC', visitDate=add_days(TODAY, 1), visitTime='18:30', name='박지훈', phone='01000000003',
            kind='드랍인', source='인스타', memo='어깨 부담'),
        row(id='C20270102-DDDDDD', visitDate=add_days(TODAY, 4), visitTime='10:00', name='최유리', phone='01000000004',
            kind='리드', source='당근', memo=''),
        row(id='C20261228-EEEEEE', visitDate=add_days(TODAY, -1), visitTime='19:00', name='김민수', phone='01000000001',
            kind='체험', source='지인', status='노쇼', outcome='미정', memo='', version=2),
        row(id='C20261226-FFFFFF', visitDate=add_days(TODAY, -3), visitTime='11:00', name='정하늘', phone='01000000006',
            kind='체험', source='지인', status='방문', outcome='보류', memo='허리 조심'),
    ]


def add_days(iso, n):
    y, m, d = map(int, iso.split('-'))
    dt = datetime.date(y, m, d) + datetime.timedelta(days=n)
    return dt.isoformat()


def followup_eligible(r):
    """후속 대상 = outcome !== '등록' (취소·노쇼·고민 중·미정·등록 거절 모두 포함)."""
    return r['outcome'] != '등록'


def is_followup_declined_folded(r, today):
    """'등록 거절' 중 도래한 후속 연락일도 없는 건 → 후속 탭 하단 기본 접힘."""
    return r['outcome'] == '등록 거절' and not (r.get('followUpAt') and r['followUpAt'] <= today)


def filter_rows(rows, view, today):
    """api/care.js filterCareRows · care/index.html filterLocal 과 완전히 같은 규칙."""
    active = [r for r in rows if not r.get('deletedAt')]
    if view == 'today':
        sel = [r for r in active if r['visitDate'] == today]
    elif view == 'week':
        ws = add_days(today, 1)
        we = add_days(today, 7)
        sel = [r for r in active if ws <= r['visitDate'] <= we]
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


def is_today_active(r):
    """오늘 탭 배지는 활성(예정·방문) 건수만 — 당일 취소·노쇼 제외 (Low 2 · api/care.js isTodayActive)."""
    return r['status'] not in ('취소', '노쇼')


def payload(rows, view, today):
    active = [r for r in rows if not r.get('deletedAt')]
    counts_phone = {}
    for r in active:
        if r.get('phone'):
            counts_phone[r['phone']] = counts_phone.get(r['phone'], 0) + 1
    decorated = [dict(r, historyCount=counts_phone.get(r.get('phone'), 0)) for r in active]
    views = ['today', 'week', 'followup']
    today_rows = filter_rows(decorated, 'today', today)
    fu_rows = filter_rows(decorated, 'followup', today)
    return {
        'ok': True,
        'view': view,
        'today': today,
        'count': len(filter_rows(decorated, view, today)),
        'counts': {
            'today': len([r for r in today_rows if is_today_active(r)]),
            'week': len(filter_rows(decorated, 'week', today)),
            'followup': len([r for r in fu_rows if not is_followup_declined_folded(r, today)]),
            'followupDueToday': len([r for r in fu_rows if r.get('followUpAt') and r['followUpAt'] <= today]),
        },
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

    # 정적 보안·추적·디자인 점검
    forbidden = ['googletagmanager', 'gtag(', 'clarity.ms', 'fbq(', 'connect.facebook.net', 'G-3KX049M051', 'znn656iyqh', '2167051047512925']
    found = [t for t in forbidden if t.lower() in html.lower()]
    check(not found, 'care/index.html contains no tracking code (GA4/Clarity/GTM/Meta Pixel)', found)
    check('name="robots" content="noindex,nofollow"' in html, 'care/index.html has noindex,nofollow meta')
    check('/images/logo-light.png' in html, 'care/index.html uses the real logo asset')
    # 브랜드 톤: /edit 다크 테마의 차콜·아이보리 토큰을 그대로 쓴다 (하늘색·보라·네온 없음)
    brand_tokens = ['--bg: #111111', '--surface: #1A1A18', '--surface-2: #24231F',
                    '--border: rgba(230, 213, 184, 0.16)', '--text: #F5F2EC', '--muted: #A8A399',
                    '--accent: #e6d5b8', '--accent-ink: #141311']
    missing_brand = [t for t in brand_tokens if t not in html]
    check(not missing_brand, 'care/index.html uses the /edit dark brand tokens (charcoal · ivory)', missing_brand)
    old_accents = ['#4cc9f0', '#a78bfa', '#34d399', '#ff5c39', 'rgba(76, 201, 240', 'rgba(167, 139, 250']
    stale_colors = [c for c in old_accents if c in html.lower()]
    check(not stale_colors, 'care/index.html drops old sky/purple/neon accents', stale_colors)
    check('<title>체험 관리 · 데이오브 트레이닝 모란점</title>' in html, 'care/index.html title reads 체험 관리')
    badjargon = []
    if re.search(r'\bLMS\b', html):
        badjargon.append('LMS')
    if re.search(r'Stage\s*[12]', html, re.IGNORECASE):
        badjargon.append('Stage 1/2')
    if 'no_show' in html.lower():
        badjargon.append('no_show')
    check(not badjargon, 'care/index.html contains no internal jargon (Stage 1/2, LMS, no_show)', badjargon)
    unsafe_dom = [t for t in ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write'] if t in html]
    check(not unsafe_dom, 'care/index.html builds DOM without innerHTML (textContent only)', unsafe_dom)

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
        check(page.inner_text('#loginTitle') == '체험 관리', 'login title reads 체험 관리', page.inner_text('#loginTitle'))
        check(page.get_attribute('#pinInput', 'type') == 'password', 'PIN input is type=password')
        page.wait_for_timeout(120)
        shot('care_login_mobile.png')

        page.fill('#pinInput', 'wrong-pin')
        page.click('#loginBtn')
        page.wait_for_selector('#loginError:not([hidden])')
        check('올바르지 않' in page.inner_text('#loginError'), 'wrong PIN shows clear inline error', page.inner_text('#loginError'))

        # ── 2. 로그인 → 오늘 탭 (오늘만!) ──
        page.fill('#pinInput', TEST_PIN)
        page.click('#loginBtn')
        page.wait_for_selector('#boardScreen:not([hidden])')
        page.wait_for_selector('.care-card')
        page.wait_for_timeout(150)
        cards = page.locator('.care-card')
        check(cards.count() == 2, 'today tab shows ONLY today (2 cards; tomorrow 12/30 excluded)', cards.count())
        check(page.locator('.care-card[data-id="C20261230-CCCCCC"]').count() == 0, 'today tab excludes tomorrow row (12/30)')
        check(page.get_attribute('#tabToday', 'aria-selected') == 'true', '오늘 tab is default selected')
        check('오늘 수업만' in page.inner_text('#viewHint'), 'today tab hint is briefing-style', page.inner_text('#viewHint'))
        check(page.is_hidden('#todayFollowNotice'), 'Low 1: 오늘 후속 안내 hidden when 0 due follow-ups')
        check(page.locator('#todayClosedFold').count() == 0, 'Low 2: no 취소·노쇼 fold when there are no canceled/no-show rows today')
        first = page.locator('.care-card[data-id="C20261229-AAAAAA"]')
        check('김민수' in first.inner_text(), 'card shows member name')
        check(first.locator('.card-clock').inner_text() == '10:00', 'card shows class time prominently', first.locator('.card-clock').inner_text())
        check(first.locator('.badge.kind-체험').count() == 1 and first.locator('.badge.kind-체험').inner_text() == '체험', 'card shows 체험 kind badge')
        check(first.locator('.badge.st-방문').count() == 0 and first.locator('.badge.oc-등록').count() == 0,
              '예정/미정 has no status/outcome badge clutter')
        check(first.locator('.tag.is-repeat').count() == 1 and '이력 2' in first.locator('.tag.is-repeat').inner_text(),
              'repeat tag shown when same phone has multiple rows', first.locator('.tag.is-repeat').inner_text())
        check('점프 주의' in first.locator('.memo').inner_text(), 'card shows memo text')
        check(first.locator('a.phone-link').get_attribute('href') == 'tel:01000000001', 'phone number is a tel: link')
        check(first.locator('a.phone-link').inner_text() == '010-0000-0001', 'phone link shows formatted number', first.locator('a.phone-link').inner_text())
        check(first.locator('.quick, .act, .sms-note').count() == 0, 'card has NO inline button stacks (no quick/act/sms note)')
        check(backend.calls and backend.calls[-1].get('action') == 'get' and backend.calls[-1].get('view') == 'today',
              'GET /api/care?view=today called on load')

        # 터치 타깃 40px+ / 가로 넘침 없음
        sizes = page.evaluate("""() => {
          const out = [];
          document.querySelectorAll('.tab, .card-open, .phone-link, .add-btn, .lock-btn').forEach(el => {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) out.push({ cls: el.className, text: (el.textContent||'').trim().slice(0, 12), h: Math.round(r.height) });
          });
          return { items: out, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth };
        }""")
        small = [i for i in sizes['items'] if i['h'] < 40]
        check(not small, 'all touch targets on cards/tabs are 40px+ tall', small)
        check(sizes['scrollW'] <= sizes['innerW'], 'no horizontal overflow at 390px', [sizes['scrollW'], sizes['innerW']])
        shot('care_today_mobile.png')

        # ── 2-a. 필터 규칙 — care/index.html filterLocal 이 api/care.js 와 같은 픽스처에서 같은 결과 ──
        fx_rows = [
            row(id='H2A-0001', visitDate='2026-12-14', visitTime='10:00', name='오래된보류', phone='01000000101', status='방문', outcome='보류', followUpAt='2026-12-29'),
            row(id='H2B-0002', visitDate='2026-12-14', visitTime='10:10', name='보류내일', phone='01000000102', status='방문', outcome='보류', followUpAt='2026-12-30'),
            row(id='H2C-0003', visitDate='2026-12-14', visitTime='10:00', name='등록됨', phone='01000000103', status='방문', outcome='등록', followUpAt='2026-12-29'),
            row(id='M3A-0004', visitDate='2026-12-29', visitTime='09:00', name='오늘예정', phone='01000000104', status='예정', outcome='미정', followUpAt=''),
            row(id='M3B-0005', visitDate='2026-12-29', visitTime='09:10', name='예정후속오늘', phone='01000000105', status='예정', outcome='미정', followUpAt='2026-12-29'),
            row(id='M3C-0006', visitDate='2026-12-29', visitTime='09:20', name='예정후속내일', phone='01000000106', status='예정', outcome='미정', followUpAt='2026-12-30'),
            row(id='H2D-0007', visitDate='2026-11-20', visitTime='10:00', name='지난후속', phone='01000000107', status='방문', outcome='등록 거절', followUpAt='2026-12-20'),
            row(id='H2E-0008', visitDate='2026-12-20', visitTime='10:00', name='취소됨', phone='01000000108', status='취소', outcome='등록 거절', followUpAt='2026-12-29'),
            row(id='H2F-0009', visitDate='2026-12-10', visitTime='10:00', name='오래거절', phone='01000000109', status='방문', outcome='등록 거절', followUpAt=''),
            row(id='H2H-0014', visitDate='2026-12-26', visitTime='10:00', name='접힘거절', phone='01000000114', status='방문', outcome='등록 거절', followUpAt=''),
            row(id='H2G-0010', visitDate='2026-12-29', visitTime='09:30', name='오늘노쇼', phone='01000000110', status='노쇼', outcome='미정', followUpAt=''),
            row(id='F1-0011', visitDate='2026-12-30', visitTime='10:00', name='내일예정', phone='01000000111', status='예정', outcome='미정', followUpAt=''),
            row(id='F2-0012', visitDate='2027-01-05', visitTime='10:00', name='칠일뒤', phone='01000000112', status='예정', outcome='미정', followUpAt=''),
            row(id='F3-0013', visitDate='2027-01-06', visitTime='10:00', name='팔일뒤', phone='01000000113', status='예정', outcome='미정', followUpAt=''),
        ]

        def local_filter(view):
            return page.evaluate("([rows, view, today]) => window.__DOT_CARE.filterLocal(rows, view, today).map(r => r.id)", [fx_rows, view, FX_TODAY])

        fu_ids = local_filter('followup')
        check('H2A-0001' in fu_ids, 'H2 (care/index.html): 15일 전 방문 + 보류 + followUpAt=오늘 → 후속에 노출', fu_ids)
        check(fu_ids == ['H2D-0007', 'H2A-0001', 'H2E-0008', 'H2H-0014', 'M3B-0005', 'H2G-0010'],
              'H2/M3 filterLocal followup v18 matches api/care.js: due followUpAt included; 취소+due included; 오늘 예정 without due excluded; 등록/14일밖/도래전 excluded', fu_ids)
        folded_ids = page.evaluate("([rows, today]) => window.__DOT_CARE.filterLocal(rows, 'followup', today).filter(r => window.__DOT_CARE.isFollowupDeclinedFolded(r, today)).map(r => r.id)", [fx_rows, FX_TODAY])
        check(folded_ids == ['H2H-0014'], 'filterLocal followup: folded set is 등록 거절 without due followUpAt only (H2H)', folded_ids)
        check(page.evaluate("([rows, today]) => window.__DOT_CARE.followupEligible({ status: '취소', outcome: '미정' }) === true && window.__DOT_CARE.followupEligible({ status: '방문', outcome: '등록' }) === false", [fx_rows, FX_TODAY]) is True,
              'filterLocal followupEligible v18: 취소 included, 등록 excluded')
        check(local_filter('today') == ['M3A-0004', 'M3B-0005', 'M3C-0006', 'H2G-0010'],
              'filterLocal today: ONLY today visits (visitDate === today); followUpAt-only/tomorrow/future excluded', local_filter('today'))
        check(local_filter('week') == ['F1-0011', 'F2-0012'],
              'filterLocal week(예정): tomorrow..+7 visits only (today/+8/followUpAt-only excluded)', local_filter('week'))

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
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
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
        check(cards_before == 2, 'Low 1 setup: 2 cards shown before failed auto refresh', cards_before)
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
        page.evaluate("() => { window.__DOT_CARE.setLastRefreshAt(Date.now() - 31000); document.dispatchEvent(new Event('visibilitychange')); }")
        page.wait_for_timeout(250)
        check(page.locator('.care-card').count() == cards_before and page.is_hidden('#errorCard'),
              'Low 1: a later successful auto refresh still refreshes the list')

        # ── 3. 카드 탭 → 편집 시트의 빠른 선택 (등록 완료) ──
        page.locator('.care-card[data-id="C20261229-BBBBBB"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        check(page.inner_text('#editSheetTitle') == '이서연', 'tapping card opens edit sheet with member name title')
        sq_names = page.locator('#editQuick .sq').all_inner_texts()
        check(sq_names == ['등록 완료', '고민 중', '등록 거절', '노쇼'], 'edit sheet quick choices are the 4 compact chips (등록 완료·고민 중·등록 거절·노쇼)', sq_names)
        check(page.locator('#editQuick .sq').count() == 4, 'edit sheet has exactly 4 quick chips (취소·예정 chips removed)', page.locator('#editQuick .sq').count())
        oc_opts = page.evaluate("() => Array.from(document.querySelectorAll('#editOutcome option')).map(o => [o.value, o.textContent])")
        check(oc_opts == [['미정', '아직 미정'], ['등록', '등록 완료'], ['등록 거절', '등록 거절'], ['보류', '고민 중']],
              'outcome select uses value/label 등록 거절 (미등록 gone)', oc_opts)
        check(page.locator('#editCallDone, #editCallAtText').count() == 0 and '전화 확인함' not in page.inner_text('#editSheet'),
              'v18: edit sheet has no 전화 확인함 checkbox / callAt UI')
        check('미등록' not in page.inner_text('body'), 'v18: visible page text contains no 미등록 (등록 거절로 통일)')
        page.click('#editQuick .sq[data-sq="등록"]')
        check(page.input_value('#editStatus') == '방문' and page.input_value('#editOutcome') == '등록',
              'quick chip 등록 완료 sets status=방문 / outcome=등록',
              [page.input_value('#editStatus'), page.input_value('#editOutcome')])
        check(page.get_attribute('#editQuick .sq[data-sq="등록"]', 'aria-pressed') == 'true', 'quick chip is pressed')
        before = len(backend.calls)
        page.click('#editSaveBtn')
        page.wait_for_selector('#editSheet', state='hidden')
        saves = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        sb = saves[0]['body'] if saves else {}
        check(len(saves) == 1 and sb.get('outcome') == '등록' and sb.get('status') == '방문' and sb.get('version') == 1,
              'quick 등록 저장 sends outcome=등록 + status=방문 + version', sb)
        check(page.is_visible('#toast') and '저장했어요' in page.inner_text('#toast'), 'save shows toast', page.inner_text('#toast'))
        card_b = page.locator('.care-card[data-id="C20261229-BBBBBB"]')
        check(card_b.locator('.badge.oc-등록').count() == 1 and card_b.locator('.badge.oc-등록').inner_text() == '등록 완료',
              'card shows 등록 완료 badge after save')
        check(card_b.locator('.badge.st-방문').count() == 1, 'card shows 방문 badge after save')

        # ── 4. 편집 시트 상세 편집 ──
        page.locator('.care-card[data-id="C20261229-AAAAAA"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        check(page.inner_text('#editSheetTitle') == '김민수', 'edit sheet shows name title')
        check('체험 · 네이버 · ' + fmt_ko(TODAY) + ' 10:00' in page.inner_text('#editSheetSub'), 'edit sheet subtitle has kind/source/time', page.inner_text('#editSheetSub'))
        check(page.inner_text('#editPhone') == '010-0000-0001', 'edit sheet shows formatted phone')
        check(page.input_value('#editName') == '김민수', 'M4: edit sheet name input prefilled')
        check(page.input_value('#editPhoneInput') == '010-0000-0001', 'M4: edit sheet phone input prefilled formatted')
        check(page.input_value('#editVisitDate') == TODAY, 'M4: edit sheet visitDate input prefilled')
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

        # 편집 저장 (상태·결과·후속일·메모)
        page.select_option('#editStatus', '방문')
        page.select_option('#editOutcome', '보류')
        check(page.get_attribute('#editQuick .sq[data-sq="보류"]', 'aria-pressed') == 'true',
              'manual status/outcome select syncs the quick chip (고민 중 pressed)')
        FUP = add_days(TODAY, 5)
        page.fill('#editFollowUp', FUP)
        page.fill('#editMemo', '어깨 부담 · 점프 주의')
        before = len(backend.calls)
        page.click('#editSaveBtn')
        page.wait_for_selector('#editSheet', state='hidden')
        saves = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        sb = saves[0]['body'] if saves else {}
        check(len(saves) == 1 and sb.get('status') == '방문' and sb.get('outcome') == '보류' and sb.get('followUpAt') == FUP
              and sb.get('memo') == '어깨 부담 · 점프 주의' and sb.get('version') == 1 and 'callAt' not in sb,
              'edit save sends partial patch with version (no callAt)', sb)
        check('name' not in sb and 'phone' not in sb, 'edit save does not send unchanged identity fields')
        first = page.locator('.care-card[data-id="C20261229-AAAAAA"]')
        check('어깨 부담 · 점프 주의' in first.locator('.memo').inner_text()
              and first.locator('.memo .card-memo-line').count() == 1,
              'card memo updated after edit — short memo stays on one line as-is',
              [first.locator('.memo .card-memo-line').count(), first.locator('.memo').inner_text()])
        check(first.locator('.tag.is-follow').count() == 1 and fmt_short(FUP) in first.locator('.tag.is-follow').inner_text(), 'follow-up tag shown on card')
        check(first.locator('.tag.is-called').count() == 0, 'v18: no 전화 확인(called) tag on card')
        check(first.locator('.badge.oc-보류').count() == 1 and first.locator('.badge.oc-보류').inner_text() == '고민 중',
              'outcome 보류 badge reads 고민 중')
        check(first.locator('.badge.st-방문').count() == 1, 'status 방문 badge shown')

        # ── 5. 예정 탭: 내일~+7일 + 삭제·되돌리기 + 탭 배지 즉시 갱신(stale 버그) ──
        before = len(backend.calls)
        page.click('#tabWeek')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2 && !!document.querySelector('.care-card[data-id=\"C20261230-CCCCCC\"]')")
        check(any(c.get('action') == 'get' and c.get('view') == 'week' for c in backend.calls[before:]),
              '예정 tab requests view=week')
        check(page.get_attribute('#tabWeek', 'aria-selected') == 'true', '예정 tab selected')
        check(page.locator('.care-card[data-id="C20261230-CCCCCC"]').count() == 1, '예정 tab includes tomorrow row (12/30)')
        check(page.locator('.care-card[data-id="C20270102-DDDDDD"]').count() == 1, '예정 tab includes row within 7 days')
        check(page.locator('.care-card[data-id="C20261229-AAAAAA"]').count() == 0, '예정 tab excludes today row')
        cc = page.locator('.care-card[data-id="C20261230-CCCCCC"]')
        check(cc.locator('.card-date').inner_text() == fmt_ko(add_days(TODAY, 1)) and cc.locator('.card-clock').inner_text() == '18:30',
              '예정 card shows date + time', [cc.locator('.card-date').inner_text(), cc.locator('.card-clock').inner_text()])
        check(cc.locator('.badge.kind-드랍인').count() == 1, '예정 card shows 드랍인 badge')
        check(page.inner_text('#countWeek') == '2', '예정 badge shows 2 before delete', page.inner_text('#countWeek'))
        shot('care_week_mobile.png')

        page.locator('.care-card[data-id="C20261230-CCCCCC"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        page.click('#editDeleteBtn')
        page.wait_for_selector('#editConfirm:not([hidden])')
        check('삭제할까요' in page.inner_text('#editConfirm'), 'delete asks for confirmation before deleting')
        before = len(backend.calls)
        page.click('#editConfirmDelete')
        page.wait_for_selector('#editSheet', state='hidden')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 1")
        dels = [c for c in backend.calls[before:] if c['action'] == 'delete_care']
        check(len(dels) == 1 and dels[0]['body'].get('id') == 'C20261230-CCCCCC' and dels[0]['body'].get('version') == 1,
              'confirm delete sends delete_care with version', dels)
        check(page.is_visible('#toast') and '삭제했어요' in page.inner_text('#toast') and page.is_visible('#toastAction')
              and page.inner_text('#toastAction') == '되돌리기', 'soft delete shows undo toast')
        # ★ stale 배지 버그: 삭제 직후 예정 배지가 바로 1로 내려간다 (새로고침 없이)
        check(page.inner_text('#countWeek') == '1', 'stale badge fix: 예정 count immediately drops to 1 after delete (no reload)', page.inner_text('#countWeek'))
        check(page.inner_text('#countToday') == '2', 'stale badge fix: 오늘 count unaffected after deleting a 예정 row', page.inner_text('#countToday'))
        page.wait_for_timeout(100)
        shot('care_undo_toast_mobile.png')
        before = len(backend.calls)
        page.click('#toastAction')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
        undos = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        check(len(undos) == 1 and undos[0]['body'].get('deletedAt') == '' and undos[0]['body'].get('version') == 2
              and undos[0]['body'].get('id') == 'C20261230-CCCCCC', 'undo calls save_care with deletedAt:"" and post-delete version', undos)
        check('되돌렸어요' in page.inner_text('#toast'), 'undo shows toast')
        check(page.locator('.care-card[data-id="C20261230-CCCCCC"]').count() == 1, 'restored card reappears')
        check(page.inner_text('#countWeek') == '2', 'stale badge fix: 예정 count returns to 2 after undo', page.inner_text('#countWeek'))

        # ── 6. 409 충돌 — 시트 유지 + 작성 중 메모 보존 + 최신값 안내 (M6) ──
        page.click('#tabToday')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
        page.locator('.care-card[data-id="C20261229-AAAAAA"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        page.fill('#editMemo', '충돌 유발 메모')
        other = next(r for r in backend.rows if r['id'] == 'C20261229-AAAAAA')
        other['version'] = 4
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
        check('다른 기기에서 쓴 메모' in detail and '상태 방문' in detail and '결과 고민 중' in detail,
              'M6: conflict box shows the latest server values in plain Korean', detail)
        check(page.inner_text('#editConflictReloadBtn') == '새로고침해서 최신값 불러오기', 'M6: reload button label inside sheet')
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
        check(len(resaves) == 1 and rsb.get('version') == 4 and rsb.get('memo') == '충돌 유발 메모',
              'M6: save after reload uses the latest version (4) and the draft memo', rsb)
        check('충돌 유발 메모' in page.locator('.care-card[data-id="C20261229-AAAAAA"] .memo').inner_text(),
              'M6: draft memo saved to the row after conflict resolution')
        check(page.is_hidden('#conflictBanner'), 'M6: conflict banner cleared after resolving conflict')

        # ── 7. 후속 탭 ──
        check(page.inner_text('#tabFollowup').startswith('후속'), '후속 tab label is short (후속)', page.inner_text('#tabFollowup'))
        page.click('#tabFollowup')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")
        check(page.locator('.care-card[data-id="C20261226-FFFFFF"]').count() == 1, 'followup tab includes 보류 row from last 14 days')
        check(page.locator('.care-card[data-id="C20261228-EEEEEE"] .badge.st-노쇼').count() == 1, 'followup tab includes 노쇼 row with 노쇼 badge')
        check(page.locator('.care-card[data-id="C20261229-BBBBBB"]').count() == 0, 'followup tab excludes 등록 outcome')
        check(page.locator('.care-card[data-id="C20261229-AAAAAA"]').count() == 1, 'followup tab includes today 방문/보류 row')
        check(page.locator('.care-card').count() == 3, 'followup tab shows 3 cards', page.locator('.care-card').count())
        check(page.inner_text('#countFollowup') == '3', 'followup badge shows 3', page.inner_text('#countFollowup'))
        check(page.locator('#followupDeclinedFold').count() == 0, 'followup tab has no 등록 거절 fold when there are no folded rows')

        # ── 7-b. Low: 삭제·되돌리기 후 이력 N 배지 즉시 재계산 + 후속 배지 즉시 갱신 ──
        check(page.locator('.care-card[data-id="C20261229-AAAAAA"] .tag.is-repeat').count() == 1,
              'Low: history tag shown for repeat phone before delete')
        page.locator('.care-card[data-id="C20261228-EEEEEE"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        page.click('#editDeleteBtn')
        page.wait_for_selector('#editConfirm:not([hidden])')
        page.click('#editConfirmDelete')
        page.wait_for_selector('#editSheet', state='hidden')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
        check(page.locator('.care-card[data-id="C20261228-EEEEEE"]').count() == 0, 'Low: deleted row removed from followup list')
        check(page.locator('.care-card[data-id="C20261229-AAAAAA"] .tag.is-repeat').count() == 0,
              'Low: history tag recalculated immediately after delete (이력 2 → gone)')
        check(page.inner_text('#countFollowup') == '2', 'Low: followup badge immediately drops to 2 after delete', page.inner_text('#countFollowup'))
        page.click('#toastAction')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")
        check(page.locator('.care-card[data-id="C20261229-AAAAAA"] .tag.is-repeat').count() == 1 and
              '이력 2' in page.locator('.care-card[data-id="C20261229-AAAAAA"] .tag.is-repeat').inner_text(),
              'Low: history tag recomputed after undo (이력 2 returns)')
        check(page.inner_text('#countFollowup') == '3', 'Low: followup badge returns to 3 after undo', page.inner_text('#countFollowup'))
        page.click('#tabToday')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")

        # ── 8. + 추가 중복 경고 ──
        page.click('#addBtn')
        page.wait_for_selector('#addSheet:not([hidden])')
        page.fill('#addName', '김민수')
        page.fill('#addPhone', '010-0000-0001')
        page.fill('#addDate', TODAY)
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
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")
        creates = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        cb = creates[0]['body'] if creates else {}
        check(len(creates) == 1 and cb.get('name') == '홍길동' and cb.get('phone') == '01000000099' and cb.get('visitDate') == TODAY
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
        page.fill('#addDate', add_days(TODAY, 8))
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
        page.fill('#addDate', add_days(TODAY, 9))
        page.fill('#addTime', '16:00')
        k1 = page.evaluate("() => window.__DOT_CARE.snapshot().addClientKey")
        before = len(backend.calls)
        backend.lose_next_api_response = True
        page.click('#addSaveBtn')
        page.wait_for_selector('#addMsg:not([hidden])')
        lost_call = [c for c in backend.calls[before:] if c['action'] == 'save_care'][0]
        check(lost_call['body'].get('clientKey') == k1, 'Low 2: first attempt (lost response) sends clientKey k1', lost_call['body'].get('clientKey'))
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
        page.click('#addBtn')
        page.wait_for_selector('#addSheet:not([hidden])')
        page.fill('#addName', '최수민')
        page.fill('#addPhone', '010-0000-0096')
        page.fill('#addDate', add_days(TODAY, 9))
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
        page.click('#retryBtn')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
        check(page.is_hidden('#errorCard'), 'retry loads list after error')

        # ── 10. M4 편집 시트 이름·번호·날짜·시간 수정 ──
        page.click('#tabToday')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")
        hong = page.locator('.care-card', has_text='홍길동').first
        hong.locator('.card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        check(page.input_value('#editName') == '홍길동' and page.input_value('#editPhoneInput') == '010-0000-0099'
              and page.input_value('#editVisitDate') == TODAY and page.input_value('#editVisitTime') == '14:00',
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
        page.fill('#editVisitDate', add_days(TODAY, 1))
        page.fill('#editVisitTime', '15:30')
        check(page.inner_text('#editPhone') == '010-0000-0097', 'M4: phone display/copy follows edited phone input', page.inner_text('#editPhone'))
        before = len(backend.calls)
        page.click('#editSaveBtn')
        page.wait_for_selector('#editSheet', state='hidden')
        ident_saves = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        ib = ident_saves[0]['body'] if ident_saves else {}
        check(len(ident_saves) == 1 and ib.get('name') == '홍길순' and ib.get('phone') == '01000000097'
              and ib.get('visitDate') == add_days(TODAY, 1) and ib.get('visitTime') == '15:30' and ib.get('version') == 1,
              'M4: save sends name/phone/visitDate/visitTime patch with version', ib)
        # 오늘 탭에서 12/30으로 옮겼으니 오늘 목록에서는 빠지고(2), 예정 배지가 3으로 바로 늘어난다
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
        check(page.inner_text('#countToday') == '2', 'M4: moved-to-tomorrow row leaves 오늘 list (count 2)', page.inner_text('#countToday'))
        check(page.inner_text('#countWeek') == '3', 'stale badge fix: 예정 count increments immediately when date moves into 예정 window', page.inner_text('#countWeek'))
        page.click('#tabWeek')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")
        hong2 = page.locator('.care-card', has_text='홍길순')
        check(hong2.count() == 1 and fmt_ko(add_days(TODAY, 1)) in hong2.first.inner_text() and '15:30' in hong2.first.inner_text(),
              'M4: 예정 card shows updated name/date/time after identity edit', hong2.first.inner_text() if hong2.count() else '')
        check(hong2.first.locator('a.phone-link').get_attribute('href') == 'tel:01000000097', 'M4: call link uses updated phone')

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

        # ── 12. R1: 409 충돌 새로고침 — 내가 바꾼 항목만 보존, 나머지는 서버 최신값 ──
        def new_care_page(width, height, rows_fixture, wait_cards=True):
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
            if wait_cards:
                p2.wait_for_selector('.care-card')
            else:
                p2.wait_for_selector('#boardScreen:not([hidden])')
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
                other = next(r for r in be.rows if r['id'] == 'C20261229-R1A001')
                other['memo'] = '무릎 주의'
                other['version'] = 2
                other['updatedAt'] = '2026-12-29T02:50:00.000Z'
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

        # ── 12-c. R1 전화·후속일: 안 건드린 '형식 있는 번호'는 변경으로 치지 않는다 · 내가 바꾼 후속일은 내 값 유지 ──
        def r1_phone_check_scenario():
            fixture = [row(id='C20261229-R1C001', visitDate=TODAY, visitTime='13:00', name='오세훈', phone='01000000023',
                           kind='체험', source='기타', memo='첫 방문', status='예정', outcome='미정', version=1)]
            c2, p2, be, errs = new_care_page(390, 844, fixture)
            try:
                p2.locator('.care-card[data-id="C20261229-R1C001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                check(p2.input_value('#editPhoneInput') == '010-0000-0023', 'R1 phone: prefilled formatted phone', p2.input_value('#editPhoneInput'))
                check(p2.locator('#editCallDone').count() == 0, 'R1 phone: no 전화 확인함 checkbox in the edit sheet (v18 removed)')
                other = next(r for r in be.rows if r['id'] == 'C20261229-R1C001')
                other['phone'] = '01000000077'
                other['memo'] = '무릎 주의'
                other['version'] = 2
                A_FUP = add_days(TODAY, 2)
                p2.fill('#editFollowUp', A_FUP)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editConflictBox:not([hidden])')
                p2.wait_for_function("() => document.getElementById('editConflictDetail').textContent.indexOf('최신 서버 값') === 0")
                p2.click('#editConflictReloadBtn')
                p2.wait_for_selector('#editConflictBox', state='hidden')
                check(p2.input_value('#editPhoneInput') == '010-0000-0077',
                      'R1 phone: untouched formatted phone is not treated as changed — server phone (010-0000-0077) wins after reload',
                      p2.input_value('#editPhoneInput'))
                check(p2.input_value('#editFollowUp') == A_FUP, 'R1 phone: A changed followUpAt is preserved after reload', p2.input_value('#editFollowUp'))
                check(p2.input_value('#editMemo') == '무릎 주의', 'R1 phone: untouched memo takes the server value', p2.input_value('#editMemo'))
                check(p2.inner_text('#editPhone') == '010-0000-0077', 'R1 phone: phone display follows server phone after reload', p2.inner_text('#editPhone'))
                before = len(be.calls)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                resaves = [c for c in be.calls[before:] if c['action'] == 'save_care']
                sb2 = resaves[0]['body'] if resaves else {}
                check(len(resaves) == 1 and sb2.get('version') == 2 and sb2.get('followUpAt') == A_FUP and 'phone' not in sb2 and 'memo' not in sb2
                      and 'callAt' not in sb2,
                      'R1 phone: save after reload sends version 2 + followUpAt only (no phone/memo overwrite, no callAt)', sb2)
                final = next(r for r in be.rows if r['id'] == 'C20261229-R1C001')
                check(final['phone'] == '01000000077' and final['memo'] == '무릎 주의' and final['followUpAt'] == A_FUP and 'callAt' not in final,
                      'R1 phone: final row keeps server phone/memo and A followUpAt',
                      {k: final[k] for k in ('phone', 'memo', 'followUpAt')})
            finally:
                c2.close()

        r1_phone_check_scenario()

        # ── 12-d. 320px 모바일 브리핑 카드 — 넘침 없음 · 터치 타깃 40px+ ──
        def narrow_scenario():
            fixture = initial_rows()
            c2, p2, be, errs = new_care_page(320, 568, fixture)
            try:
                p2.wait_for_timeout(120)
                info = p2.evaluate("""() => {
                  const items = [];
                  document.querySelectorAll('.tab, .card-open, .phone-link, .add-btn, .lock-btn').forEach(el => {
                    const r = el.getBoundingClientRect();
                    if (r.width > 0 && r.height > 0) items.push({ cls: el.className, h: Math.round(r.height) });
                  });
                  return { items, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, cards: document.querySelectorAll('.care-card').length };
                }""")
                check(info['cards'] == 2, '320px: today shows 2 briefing cards', info['cards'])
                check(info['scrollW'] <= info['innerW'], '320px: no horizontal overflow', [info['scrollW'], info['innerW']])
                check(all(i['h'] >= 40 for i in info['items']), '320px: touch targets 40px+ tall', [i for i in info['items'] if i['h'] < 40])
                p2.screenshot(path=os.path.join(SHOT_DIR, 'care_today_320.png'))
                print('       saved ' + os.path.join(SHOT_DIR, 'care_today_320.png'))
                p2.locator('.care-card[data-id="C20261229-AAAAAA"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.evaluate("() => { const s = document.getElementById('editSheet'); s.scrollTop = 0; }")
                p2.wait_for_timeout(120)
                p2.screenshot(path=os.path.join(SHOT_DIR, 'care_edit_320.png'))
                print('       saved ' + os.path.join(SHOT_DIR, 'care_edit_320.png'))
                check(p2.is_visible('#editQuick .sq[data-sq="등록"]'), '320px: sheet quick chips visible')
                quick_fit = p2.evaluate("""() => {
                  const box = document.getElementById('editQuick');
                  const br = box.getBoundingClientRect();
                  const chips = Array.from(box.querySelectorAll('.sq')).map(el => {
                    const r = el.getBoundingClientRect();
                    return { text: el.textContent, left: r.left, right: r.right, top: r.top, h: r.height,
                             scrollW: el.scrollWidth, clientW: el.clientWidth };
                  });
                  return { br: { left: br.left, right: br.right, top: br.top, bottom: br.bottom },
                           scrollW: box.scrollWidth, clientW: box.clientWidth,
                           docW: document.documentElement.scrollWidth, innerW: window.innerWidth, chips };
                }""")
                check(len(quick_fit['chips']) == 4, '320px: exactly 4 quick chips (등록 완료·고민 중·등록 거절·노쇼)', [c['text'] for c in quick_fit['chips']])
                check(quick_fit['scrollW'] <= quick_fit['clientW'] and all(c['left'] >= quick_fit['br']['left'] - 0.5 and c['right'] <= quick_fit['br']['right'] + 0.5 for c in quick_fit['chips']),
                      '320px: 4 quick chips stay inside the quick-select row (no clipped/overflowing chip)', quick_fit['chips'])
                check(all(c['scrollW'] <= c['clientW'] + 1 for c in quick_fit['chips']) and all(c['h'] >= 40 for c in quick_fit['chips']),
                      '320px: quick chip labels fit without clipping and stay 40px+ tall', quick_fit['chips'])
                check(quick_fit['docW'] <= quick_fit['innerW'], '320px: no horizontal page overflow with edit sheet open', [quick_fit['docW'], quick_fit['innerW']])
                fit = p2.evaluate("""() => {
                  const sheet = document.getElementById('editSheet');
                  const sr = sheet.getBoundingClientRect();
                  const cs = getComputedStyle(sheet);
                  const contentLeft = sr.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
                  const contentRight = sr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
                  const ids = ['editName', 'editPhoneInput', 'editVisitDate', 'editVisitTime', 'editFollowUp', 'editMemo', 'editStatus', 'editOutcome'];
                  const items = ids.map(id => {
                    const el = document.getElementById(id);
                    const r = el.getBoundingClientRect();
                    return { id, left: r.left, right: r.right, width: r.width, scrollW: el.scrollWidth, clientW: el.clientWidth };
                  });
                  return { contentLeft, contentRight, sheetScrollW: sheet.scrollWidth, sheetClientW: sheet.clientWidth,
                           items, docW: document.documentElement.scrollWidth, innerW: window.innerWidth };
                }""")
                check(fit['sheetScrollW'] <= fit['sheetClientW'] and fit['docW'] <= fit['innerW'],
                      'Low 3 [320px]: edit sheet has no horizontal overflow', fit)
                clipped = [i for i in fit['items']
                           if i['left'] < fit['contentLeft'] - 0.5 or i['right'] > fit['contentRight'] + 0.5
                           or i['scrollW'] > i['clientW'] + 1]
                check(not clipped, 'Low 3 [320px]: every edit field fits inside the sheet content box (no clipped phone/date inputs)', clipped)
                p2.fill('#editVisitDate', '2027-12-31')
                p2.wait_for_timeout(80)
                datefit = p2.evaluate("""() => {
                  const el = document.getElementById('editVisitDate');
                  const r = el.getBoundingClientRect();
                  const sheet = document.getElementById('editSheet');
                  const sr = sheet.getBoundingClientRect();
                  const cs = getComputedStyle(sheet);
                  return { right: r.right, contentRight: sr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight),
                           scrollW: el.scrollWidth, clientW: el.clientWidth };
                }""")
                check(datefit['right'] <= datefit['contentRight'] + 0.5 and datefit['scrollW'] <= datefit['clientW'] + 1,
                      'Low 3 [320px]: a long date value still fits without clipping', datefit)
                check(not errs, '320px: no uncaught page errors', errs)
            finally:
                c2.close()

        narrow_scenario()

        # ── 12-e. Low 1 · Low 2: 오늘 후속 안내 · 오늘 탭 활성 건수/취소·노쇼 접기 ──
        def today_fold_notice_scenario():
            fixture = [
                row(id='C20261229-T10001', visitDate=TODAY, visitTime='09:00', name='오늘예정', phone='01000000041',
                    kind='체험', source='네이버', status='예정', outcome='미정', followUpAt=TODAY, memo='오늘 연락'),
                row(id='C20261229-T20002', visitDate=TODAY, visitTime='10:00', name='오늘취소', phone='01000000042',
                    kind='체험', source='랜딩', status='취소', outcome='미정', memo=''),
                row(id='C20261229-T30003', visitDate=TODAY, visitTime='11:00', name='오늘노쇼', phone='01000000043',
                    kind='체험', source='인스타', status='노쇼', outcome='미정', memo=''),
                row(id='C20261229-T40004', visitDate=TODAY, visitTime='12:00', name='오늘방문', phone='01000000044',
                    kind='체험', source='당근', status='방문', outcome='미정', followUpAt=add_days(TODAY, 2), memo=''),
            ]
            c2, p2, be, errs = new_care_page(390, 844, fixture)
            try:
                # Low 2: 배지 = 활성(예정·방문) 2건, 취소·노쇼 제외
                check(p2.inner_text('#countToday') == '2',
                      'Low 2: 오늘 배지 counts only active (예정·방문) today rows = 2, excluding 취소·노쇼', p2.inner_text('#countToday'))
                active_cards = p2.locator('#cardList > .care-card')
                check(active_cards.count() == 2, 'Low 2: today main list shows only active cards (2)', active_cards.count())
                check(p2.locator('#cardList > .care-card[data-id="C20261229-T20002"]').count() == 0 and
                      p2.locator('#cardList > .care-card[data-id="C20261229-T30003"]').count() == 0,
                      'Low 2: 당일 취소·노쇼 cards are not in the main today list')
                fold = p2.locator('details#todayClosedFold')
                check(fold.count() == 1 and '취소·노쇼 2건' in fold.locator('summary').inner_text(),
                      'Low 2: 당일 취소·노쇼 folded into a bottom 취소·노쇼 section (2건)',
                      fold.locator('summary').inner_text() if fold.count() else '')
                check(fold.evaluate('el => el.open') is False, 'Low 2: 취소·노쇼 section is collapsed by default')
                check(fold.locator('.care-card').count() == 2, 'Low 2: folded section holds the 2 canceled/no-show cards', fold.locator('.care-card').count())
                fold.locator('summary').click()
                check(fold.evaluate('el => el.open') is True, 'Low 2: tapping the summary opens the 취소·노쇼 section')

                # Low 1: 오늘 후속 1건 안내 (T10001 만 도래 · T20002 취소 제외 · T40004 는 도래 전)
                notice = p2.locator('#todayFollowNotice')
                check(notice.is_visible() and '오늘 후속 1건' in notice.inner_text(),
                      'Low 1: today tab top shows "오늘 후속 1건" notice for due follow-ups',
                      notice.inner_text() if notice.is_visible() else '')

                # 편집 시트에서 후속 연락일을 오늘로 저장 → 도래 건수 즉시 2건
                p2.locator('.care-card[data-id="C20261229-T40004"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.fill('#editFollowUp', TODAY)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                p2.wait_for_function("() => document.getElementById('todayFollowNotice').textContent.indexOf('오늘 후속 2건') >= 0")
                check('오늘 후속 2건' in p2.inner_text('#todayFollowNotice'),
                      'Low 1: due count updates immediately after saving followUpAt=today', p2.inner_text('#todayFollowNotice'))

                # 안내 탭 → 후속 탭으로 이동
                before = len(be.calls)
                p2.click('#todayFollowNotice')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().view === 'followup'")
                p2.wait_for_function("() => !document.getElementById('listMsg').offsetParent && document.querySelectorAll('#cardList > .care-card').length === 4")
                check(any(c.get('action') == 'get' and c.get('view') == 'followup' for c in be.calls[before:]),
                      'Low 1: tapping the notice loads the followup tab (view=followup)')
                check(p2.get_attribute('#tabFollowup', 'aria-selected') == 'true',
                      'Low 1: 후속 tab becomes selected after tapping the notice')
                check(p2.is_hidden('#todayFollowNotice'), 'Low 1: notice is hidden outside the today tab')
                check(p2.locator('#cardList > .care-card').count() == 4 and p2.locator('#followupDeclinedFold').count() == 0,
                      'v18 followup: 취소/노쇼/미정 rows are all in the main list (4) and no fold without 등록 거절',
                      p2.locator('#cardList > .care-card').count())

                # 오늘 탭 복귀 → 안내 유지
                p2.click('#tabToday')
                p2.wait_for_function("() => document.querySelectorAll('#cardList > .care-card').length === 2")
                check(p2.is_visible('#todayFollowNotice') and '오늘 후속 2건' in p2.inner_text('#todayFollowNotice'),
                      'Low 1: notice returns on the today tab')

                # 도래 후속을 등록 완료로 저장 → 즉시 1건
                p2.locator('.care-card[data-id="C20261229-T10001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.click('#editQuick .sq[data-sq="등록"]')
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                p2.wait_for_function("() => document.getElementById('todayFollowNotice').textContent.indexOf('오늘 후속 1건') >= 0")
                check('오늘 후속 1건' in p2.inner_text('#todayFollowNotice'),
                      'Low 1: due count drops immediately when a due follow-up is marked 등록', p2.inner_text('#todayFollowNotice'))

                # 오늘 방문을 취소로 저장 → 배지 2→1, 취소·노쇼 접기 3건으로 늘고,
                # 취소여도 도래 후속일(TODAY)이 있으면 오늘 후속 1건은 유지 (v18: outcome !== 등록)
                p2.locator('.care-card[data-id="C20261229-T40004"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.select_option('#editStatus', '취소')
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                p2.wait_for_function("() => document.getElementById('countToday').textContent === '1'")
                check(p2.inner_text('#countToday') == '1',
                      'Low 2: badge drops immediately when a today row becomes 취소 (2 → 1)', p2.inner_text('#countToday'))
                check('취소·노쇼 3건' in p2.locator('#todayClosedFold summary').inner_text(),
                      'Low 2: canceled row moves into the folded 취소·노쇼 section (3건)',
                      p2.locator('#todayClosedFold summary').inner_text())
                check(p2.locator('#cardList > .care-card[data-id="C20261229-T40004"]').count() == 0,
                      'Low 2: newly canceled row leaves the main today list')
                check(p2.is_visible('#todayFollowNotice') and '오늘 후속 1건' in p2.inner_text('#todayFollowNotice'),
                      'v18: 취소 row with due followUpAt today still counts in 오늘 후속 (outcome !== 등록)',
                      p2.inner_text('#todayFollowNotice') if p2.is_visible('#todayFollowNotice') else '')
                # 후속 연락일을 지우고 저장 → 도래 후속 0건 → 안내 숨김
                p2.locator('#todayClosedFold summary').click()
                p2.locator('.care-card[data-id="C20261229-T40004"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.click('#editFollowUpClear')
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                p2.wait_for_selector('#todayFollowNotice', state='hidden')
                check(p2.is_hidden('#todayFollowNotice'), 'Low 1: notice hides when due follow-ups reach 0 (followUpAt cleared)', 'still visible')
                check(not errs, 'Low 1/Low 2: no uncaught page errors', errs)
            finally:
                c2.close()

        today_fold_notice_scenario()

        # ── 12-f. M1: 저장하지 않은 변경이 있으면 닫기 전에 확인 (390px · 320px) ──
        def discard_guard_scenario(width, height, tag):
            fixture = [row(id='C20261229-DG0001', visitDate=TODAY, visitTime='11:00', name='윤도현', phone='01000000031',
                           kind='체험', source='당근', memo='첫 방문', status='예정', outcome='미정', version=1)]
            c2, p2, be, errs = new_care_page(width, height, fixture)
            try:
                p2.locator('.care-card[data-id="C20261229-DG0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                check(p2.is_hidden('#editDiscardBar'), 'M1 [%s]: discard bar hidden while editing' % tag)
                p2.click('#editQuick .sq[data-sq="등록"]')
                p2.click('#editCloseBtn')
                p2.wait_for_selector('#editDiscardBar:not([hidden])')
                check(p2.is_visible('#editSheet'), 'M1 [%s]: X on a dirty sheet does not close — asks first' % tag)
                check('저장하지 않은 변경이 있어요. 닫을까요?' in p2.inner_text('#editDiscardBar'),
                      'M1 [%s]: discard bar asks 저장하지 않은 변경이 있어요. 닫을까요?' % tag, p2.inner_text('#editDiscardBar'))
                # 바깥(배경) 클릭 차단
                p2.mouse.click(5, 5)
                p2.wait_for_timeout(120)
                check(p2.is_visible('#editSheet') and p2.is_visible('#editDiscardBar'),
                      'M1 [%s]: backdrop tap on a dirty sheet is blocked by the confirm bar' % tag)
                # Esc 차단
                p2.keyboard.press('Escape')
                p2.wait_for_timeout(120)
                check(p2.is_visible('#editSheet'), 'M1 [%s]: Esc on a dirty sheet is blocked by the confirm bar' % tag)
                if width <= 320:
                    ov = p2.evaluate("""() => {
                      const s = document.getElementById('editSheet');
                      const b = document.getElementById('editDiscardBar');
                      const sr = s.getBoundingClientRect();
                      const br = b.getBoundingClientRect();
                      const btns = Array.from(b.querySelectorAll('button')).map(x => { const r = x.getBoundingClientRect(); return { t: x.textContent, w: r.width, h: r.height, right: r.right }; });
                      return { scrollW: s.scrollWidth, clientW: s.clientWidth, barRight: br.right, sheetRight: sr.right,
                               docW: document.documentElement.scrollWidth, innerW: window.innerWidth, btns };
                    }""")
                    check(ov['scrollW'] <= ov['clientW'] and ov['docW'] <= ov['innerW'],
                          'M1 [320px]: discard bar causes no horizontal overflow', ov)
                    check(ov['barRight'] <= ov['sheetRight'] + 0.5, 'M1 [320px]: discard bar stays inside the sheet', ov)
                    check(all(b['h'] >= 40 and b['right'] <= ov['sheetRight'] + 0.5 for b in ov['btns']),
                          'M1 [320px]: discard bar buttons fit inside the sheet and are 40px+ tall', ov['btns'])
                # 계속 편집 → 바 닫히고 값 유지
                p2.click('#editDiscardKeep')
                p2.wait_for_selector('#editDiscardBar', state='hidden')
                check(p2.is_visible('#editSheet') and p2.input_value('#editOutcome') == '등록',
                      'M1 [%s]: 계속 편집 closes the bar and keeps the unsaved value' % tag)
                # X → 저장 안 하고 닫기 → 저장 없이 닫힘
                before = len(be.calls)
                p2.click('#editCloseBtn')
                p2.wait_for_selector('#editDiscardBar:not([hidden])')
                p2.click('#editDiscardClose')
                p2.wait_for_selector('#editSheet', state='hidden')
                check(len([c for c in be.calls[before:] if c.get('action') == 'save_care']) == 0,
                      'M1 [%s]: 저장 안 하고 닫기 closes without calling save_care' % tag)
                check(p2.locator('.care-card[data-id="C20261229-DG0001"] .badge.oc-등록').count() == 0,
                      'M1 [%s]: discarded quick-chip change is not saved on the card' % tag)
                # 다시 열어 메모 입력 → Esc 확인 → 저장 성공 시 닫힘
                p2.locator('.care-card[data-id="C20261229-DG0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.fill('#editMemo', '어깨 조심')
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editDiscardBar:not([hidden])')
                check(p2.is_visible('#editSheet'), 'M1 [%s]: Esc after editing memo asks before closing' % tag)
                p2.click('#editQuick .sq[data-sq="보류"]')
                check(p2.is_hidden('#editDiscardBar'), 'M1 [%s]: resuming an edit hides the confirm bar' % tag)
                before = len(be.calls)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                saves = [c for c in be.calls[before:] if c.get('action') == 'save_care']
                sb = saves[0]['body'] if saves else {}
                check(len(saves) == 1 and sb.get('outcome') == '보류' and sb.get('status') == '방문' and sb.get('memo') == '어깨 조심',
                      'M1 [%s]: save from a dirty sheet succeeds and closes the sheet' % tag, sb)
                check(p2.is_hidden('#editDiscardBar'), 'M1 [%s]: discard bar cleared after save' % tag)
                check(not errs, 'M1 [%s]: no uncaught page errors' % tag, errs)
            finally:
                c2.close()

        discard_guard_scenario(390, 844, '390px')
        discard_guard_scenario(320, 568, '320px')

        # ── 12-g. 긴 메모 잘림 없음 · 컴팩트 줄나눔(짧은 메모 1줄 유지 · 긴 메모만 ' · ' 분리 · '\n' 존중) · 편집 시트 원문 유지 ──
        SHORT_MEMO = '전현태 지인 · 3.9만 결제'
        SHORT_MEMO2 = '점프 주의 · 무릎 부담'
        MULTI_MEMO = '웨이트·수영 병행 · 무제한 2개월 399,000원 제안함 · 후속+리뷰 안내 완료'
        LONG_MEMO = ('무릎 수술 이력 있어서 점프 동작은 빼고 진행하기로 했고 담당 코치와 상의 후 '
                     '스쿼트 자세도 무릎에 부담 안 가게 낮은 무게로 조절해서 알려드리기로 했음. 수업 전 꼭 확인할 것')
        NEWLINE_SHORT_MEMO = '첫 방문\n어깨 부담'
        NEWLINE_MEMO = '첫 방문 안내 완료\n어깨 부담 있어서 오버헤드 프레스는 낮은 무게로\n후속 연락 예정'
        TOKEN_MEMO = 'https://booking.naver.com/booking/12/bizes/1641073/items/7618015?startDateTime=2026-12-30T10:00:00'

        MEMO_META_JS = """(root) => {
          const out = {};
          const meta = el => {
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            const fs = parseFloat(cs.fontSize) || 13.5;
            const lh = parseFloat(cs.lineHeight) || (fs * 1.4);
            return {
              fontSize: fs, lineHeight: lh, lhRatio: lh / fs,
              textOverflow: cs.textOverflow, overflowX: cs.overflowX, overflowY: cs.overflowY,
              lineClamp: (cs.getPropertyValue('-webkit-line-clamp') || cs.lineClamp || 'none'),
              whiteSpace: cs.whiteSpace, wordBreak: cs.wordBreak, overflowWrap: cs.overflowWrap,
              rectH: r.height, scrollH: el.scrollHeight, clientH: el.clientHeight,
              scrollW: el.scrollWidth, clientW: el.clientWidth, visualLines: Math.round(r.height / lh),
            };
          };
          document.querySelectorAll('.care-card').forEach(card => {
            const id = card.getAttribute('data-id');
            const memo = card.querySelector('.memo');
            const mr = memo.getBoundingClientRect();
            const cr = card.getBoundingClientRect();
            const lineEls = Array.from(memo.querySelectorAll('.card-memo-line'));
            const lineStyles = lineEls.map(l => {
              const cs = getComputedStyle(l);
              const before = getComputedStyle(l, '::before');
              return { padLeft: cs.paddingLeft, beforeContent: before.content };
            });
            out[id] = Object.assign(meta(memo), {
              isMulti: memo.classList.contains('is-multi'),
              lines: lineEls.map(l => l.textContent),
              lineEls: lineEls.length,
              multiGap: memo.classList.contains('is-multi') ? getComputedStyle(memo).rowGap : '0px',
              lineStyles,
              memoText: memo.textContent,
              memoRight: mr.right, memoBottom: mr.bottom, cardRight: cr.right, cardBottom: cr.bottom,
            });
          });
          return { cards: out, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
                   docScrollH: document.documentElement.scrollHeight, innerH: window.innerHeight };
        }"""

        def long_memo_scenario(width, height, tag, shot_name=None):
            check(len(LONG_MEMO) >= 80 and len(SHORT_MEMO) <= 28 and len(SHORT_MEMO2) <= 28 and len(MULTI_MEMO) > 28,
                  'long memo fixtures: short <= 28 chars, long memo 80+ chars',
                  [len(SHORT_MEMO), len(SHORT_MEMO2), len(MULTI_MEMO), len(LONG_MEMO)])
            fixture = [
                row(id='C20261230-LM0001', visitDate=TODAY, visitTime='09:00', name='박서준', phone='01000000051',
                    kind='체험', source='네이버', memo=SHORT_MEMO, status='예정', outcome='미정', version=1),
                row(id='C20261230-LM0002', visitDate=TODAY, visitTime='10:00', name='최민지', phone='01000000052',
                    kind='체험', source='당근', memo=SHORT_MEMO2, status='예정', outcome='미정', version=1),
                row(id='C20261230-LM0003', visitDate=TODAY, visitTime='11:00', name='정다은', phone='01000000053',
                    kind='체험', source='랜딩', memo=MULTI_MEMO, status='예정', outcome='미정', version=1),
                row(id='C20261230-LM0004', visitDate=TODAY, visitTime='12:00', name='한유진', phone='01000000054',
                    kind='드랍인', source='인스타', memo=LONG_MEMO, status='예정', outcome='미정', version=1),
            ]
            c2, p2, be, errs = new_care_page(width, height, fixture)
            try:
                p2.wait_for_timeout(120)
                info = p2.evaluate(MEMO_META_JS)
                cards = info['cards']
                check(len(cards) == 4, 'long memo [%s]: today shows all 4 cards' % tag, len(cards))
                check(info['scrollW'] <= info['innerW'], 'long memo [%s]: no horizontal overflow' % tag, [info['scrollW'], info['innerW']])

                # 1) 짧은 메모(28자 이하) — ' · '가 있어도 쪼개지 않고 한 줄 그대로 (컴팩트)
                s1 = cards['C20261230-LM0001']
                check(s1['lines'] == [SHORT_MEMO] and s1['lineEls'] == 1 and s1['isMulti'] is False,
                      'long memo [%s]: short memo (<=28 chars) with " · " stays one line as-is' % tag,
                      [s1['lines'], s1['lineEls'], s1['isMulti']])
                check(s1['visualLines'] == 1, 'long memo [%s]: short memo fits on a single visual line' % tag, s1['visualLines'])
                s2 = cards['C20261230-LM0002']
                check(s2['lines'] == [SHORT_MEMO2] and s2['lineEls'] == 1 and s2['isMulti'] is False and s2['visualLines'] == 1,
                      'long memo [%s]: short coaching memo (점프 주의 · 무릎 부담) stays one line' % tag,
                      [s2['lines'], s2['visualLines']])

                # 2) 긴 메모(29자+) — ' · ' 항목 분리, '웨이트·수영'의 공백 없는 '·'는 유지, 불릿·패딩·큰 간격 없음
                mm = cards['C20261230-LM0003']
                check(mm['lines'] == ['웨이트·수영 병행', '무제한 2개월 399,000원 제안함', '후속+리뷰 안내 완료'],
                      'long memo [%s]: long " · " memo splits into 3 lines and keeps 웨이트·수영 intact' % tag, mm['lines'])
                check(mm['isMulti'] is True and mm['lineEls'] == 3,
                      'long memo [%s]: 3-line memo gets the multi-line styling' % tag, [mm['isMulti'], mm['lineEls']])
                check(abs(mm['scrollH'] - mm['clientH']) <= 1 and abs(mm['scrollW'] - mm['clientW']) <= 1,
                      'long memo [%s]: split memo lines are not clipped' % tag,
                      {k: mm[k] for k in ('scrollH', 'clientH', 'scrollW', 'clientW')})
                check(all(ls['padLeft'] == '0px' and ls['beforeContent'] in ('none', 'normal') for ls in mm['lineStyles']),
                      'long memo [%s]: no bullet/padding added to split memo lines' % tag, mm['lineStyles'])
                gap_px = float(mm['multiGap'].replace('px', '') or 0)
                check(1 <= gap_px <= 2, 'long memo [%s]: multi-line memo gap is 1~2px (compact)' % tag, mm['multiGap'])
                check(abs(mm['lhRatio'] - 1.4) <= 0.011, 'long memo [%s]: memo line-height is compact 1.38~1.40' % tag, mm['lhRatio'])
                check(mm['rectH'] <= 3 * mm['lineHeight'] + 4 + 0.5,
                      'long memo [%s]: 3-line memo takes only 3 lines + 2px gaps (no extra height)' % tag, mm['rectH'])

                # 3) 80자+ 한글 문장 메모 — 잘리지 않고 카드 안에서 여러 줄로 끝까지 표시
                lm = cards['C20261230-LM0004']
                check(lm['lines'] == [LONG_MEMO] and lm['lineEls'] == 1 and lm['isMulti'] is False,
                      'long memo [%s]: 80+ char memo keeps the full sentence' % tag, lm['lines'])
                check(lm['whiteSpace'] in ('pre-wrap', 'normal', 'pre-line') and lm['textOverflow'] != 'ellipsis'
                      and lm['overflowX'] == 'visible' and lm['overflowY'] == 'visible' and lm['lineClamp'] in ('none', ''),
                      'long memo [%s]: memo CSS has no nowrap/ellipsis/line-clamp/overflow hidden' % tag,
                      {k: lm[k] for k in ('whiteSpace', 'textOverflow', 'overflowX', 'overflowY', 'lineClamp')})
                check(abs(lm['scrollH'] - lm['clientH']) <= 1 and abs(lm['scrollW'] - lm['clientW']) <= 1,
                      'long memo [%s]: 80+ char memo is not clipped inside its box' % tag,
                      {k: lm[k] for k in ('scrollH', 'clientH', 'scrollW', 'clientW')})
                check(lm['visualLines'] >= 3, 'long memo [%s]: 80+ char memo wraps onto 3+ visual lines (fully shown)' % tag, lm['visualLines'])
                check(lm['wordBreak'] == 'keep-all' and lm['overflowWrap'] == 'anywhere',
                      'long memo [%s]: memo uses keep-all + overflow-wrap anywhere' % tag, [lm['wordBreak'], lm['overflowWrap']])
                check(lm['memoBottom'] <= lm['cardBottom'] + 0.5 and lm['memoRight'] <= lm['cardRight'] + 0.5,
                      'long memo [%s]: 80+ char memo stays inside the card' % tag,
                      [lm['memoBottom'], lm['cardBottom'], lm['memoRight'], lm['cardRight']])

                # 4) 390px 한 화면에 짧은 메모 2개 + 긴 메모 2개가 다 들어옴 (스크롤 없이)
                if width == 390:
                    check(info['docScrollH'] <= info['innerH'],
                          'long memo [%s]: 2 short + 2 long memo cards fit on one screen' % tag,
                          [info['docScrollH'], info['innerH']])

                if shot_name:
                    p2.wait_for_timeout(120)
                    shot_path = os.path.join(SHOT_DIR, shot_name)
                    p2.screenshot(path=shot_path, full_page=False)
                    print('       saved ' + shot_path)

                # 5) 편집 시트 textarea 에는 원문 그대로 — 저장해도 원문 손상 없음
                p2.locator('.care-card[data-id="C20261230-LM0003"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                check(p2.input_value('#editMemo') == MULTI_MEMO,
                      'long memo [%s]: edit sheet textarea keeps the raw memo (with " · ") untouched' % tag,
                      p2.input_value('#editMemo'))
                p2.click('#editQuick .sq[data-sq="보류"]')
                before = len(be.calls)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                saves = [c for c in be.calls[before:] if c.get('action') == 'save_care']
                sb = saves[0]['body'] if saves else {}
                saved_row = next(r for r in be.rows if r['id'] == 'C20261230-LM0003')
                check(len(saves) == 1 and 'memo' not in sb and saved_row['memo'] == MULTI_MEMO,
                      'long memo [%s]: saving from the sheet leaves the raw memo string unchanged' % tag,
                      [sb, saved_row['memo']])
                check(p2.locator('.care-card[data-id="C20261230-LM0003"] .card-memo-line').count() == 3,
                      'long memo [%s]: re-rendered card still shows 3 lines after save' % tag)
                check(p2.locator('.care-card[data-id="C20261230-LM0004"] .memo').inner_text().replace('\n', '') == LONG_MEMO,
                      'long memo [%s]: 80+ char memo full text is rendered' % tag,
                      p2.locator('.care-card[data-id="C20261230-LM0004"] .memo').inner_text())
                p2.locator('.care-card[data-id="C20261230-LM0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                check(p2.input_value('#editMemo') == SHORT_MEMO,
                      'long memo [%s]: short memo opens in the edit sheet with its raw " · " intact' % tag,
                      p2.input_value('#editMemo'))
                check(not errs, 'long memo [%s]: no uncaught page errors' % tag, errs)
            finally:
                c2.close()

        long_memo_scenario(390, 844, '390px', shot_name='care_long_memo_390.png')
        long_memo_scenario(320, 568, '320px')

        # ── 12-h. '\n' 직접 줄바꿈은 길이와 관계없이 존중 · 공백 없는 긴 토큰도 가로 넘침 없음 (390px · 320px) ──
        def newline_token_scenario(width, height, tag):
            fixture = [
                row(id='C20261230-NL0001', visitDate=TODAY, visitTime='09:00', name='윤하늘', phone='01000000061',
                    kind='체험', source='네이버', memo=NEWLINE_SHORT_MEMO, status='예정', outcome='미정', version=1),
                row(id='C20261230-NL0002', visitDate=TODAY, visitTime='10:00', name='서지우', phone='01000000062',
                    kind='체험', source='당근', memo=NEWLINE_MEMO, status='예정', outcome='미정', version=1),
                row(id='C20261230-NL0003', visitDate=TODAY, visitTime='11:00', name='오세준', phone='01000000063',
                    kind='드랍인', source='인스타', memo=TOKEN_MEMO, status='예정', outcome='미정', version=1),
            ]
            c2, p2, be, errs = new_care_page(width, height, fixture)
            try:
                p2.wait_for_timeout(120)
                info = p2.evaluate(MEMO_META_JS)
                cards = info['cards']
                check(info['scrollW'] <= info['innerW'], 'newline/token memo [%s]: no horizontal overflow' % tag, [info['scrollW'], info['innerW']])
                ns = cards['C20261230-NL0001']
                check(ns['lines'] == ['첫 방문', '어깨 부담'] and ns['lineEls'] == 2 and ns['isMulti'] is True,
                      'newline/token memo [%s]: short memo with "\n" keeps its 2 lines regardless of length' % tag,
                      [ns['lines'], ns['lineEls'], ns['isMulti']])
                nl = cards['C20261230-NL0002']
                check(nl['lines'] == ['첫 방문 안내 완료', '어깨 부담 있어서 오버헤드 프레스는 낮은 무게로', '후속 연락 예정'],
                      'newline/token memo [%s]: newline memo splits into 3 lines' % tag, nl['lines'])
                tk = cards['C20261230-NL0003']
                check(tk['lines'] == [TOKEN_MEMO] and tk['lineEls'] == 1,
                      'newline/token memo [%s]: unbroken token memo stays as one item' % tag, tk['lines'])
                check(abs(tk['scrollW'] - tk['clientW']) <= 1 and tk['memoRight'] <= tk['cardRight'] + 0.5,
                      'newline/token memo [%s]: long unbroken token wraps inside the card without horizontal overflow' % tag,
                      {k: tk[k] for k in ('scrollW', 'clientW', 'memoRight', 'cardRight', 'visualLines', 'overflowWrap')})
                check(tk['visualLines'] >= 2, 'newline/token memo [%s]: long unbroken token wraps onto 2+ lines' % tag, tk['visualLines'])
                p2.locator('.care-card[data-id="C20261230-NL0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                check(p2.input_value('#editMemo') == NEWLINE_SHORT_MEMO,
                      'newline/token memo [%s]: edit sheet keeps the original newline in the textarea' % tag,
                      p2.input_value('#editMemo'))
                check(not errs, 'newline/token memo [%s]: no uncaught page errors' % tag, errs)
            finally:
                c2.close()

        newline_token_scenario(390, 844, '390px')
        newline_token_scenario(320, 568, '320px')

        # ── 12-i. v18 후속 탭: 위쪽 고민 중·노쇼·취소 + 아래 기본 접힘 '등록 거절 n건' · 빠른 선택 4개 1줄 · 등록 거절 저장 ──
        def followup_declined_scenario():
            fixture = [
                row(id='C20261226-DC0001', visitDate=add_days(TODAY, -3), visitTime='11:00', name='정하늘', phone='01000000071',
                    kind='체험', source='지인', status='방문', outcome='보류', memo='허리 조심', version=1),
                row(id='C20261227-DC0002', visitDate=add_days(TODAY, -2), visitTime='19:00', name='오민재', phone='01000000072',
                    kind='체험', source='당근', status='노쇼', outcome='미정', memo='', version=1),
                row(id='C20261225-DC0003', visitDate=add_days(TODAY, -4), visitTime='10:00', name='송아란', phone='01000000073',
                    kind='드랍인', source='인스타', status='취소', outcome='미정', memo='일정 변경', version=1),
                row(id='C20261224-DC0004', visitDate=add_days(TODAY, -5), visitTime='10:00', name='박준호', phone='01000000074',
                    kind='체험', source='네이버', status='방문', outcome='등록 거절', memo='가격 부담 · 재방문 의사 없음', version=1),
            ]
            c2, p2, be, errs = new_care_page(390, 844, fixture, wait_cards=False)
            try:
                p2.wait_for_function("() => document.getElementById('listMsg').hidden === true && !document.getElementById('emptyCard').hidden")
                p2.click('#tabFollowup')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().view === 'followup' && document.querySelectorAll('.care-card').length === 4")
                main_ids = p2.evaluate("() => Array.from(document.querySelectorAll('#cardList > .care-card')).map(c => c.getAttribute('data-id'))")
                check(main_ids == ['C20261225-DC0003', 'C20261226-DC0001', 'C20261227-DC0002'],
                      'followup v18: main list = 취소·고민 중·노쇼 (3 cards in visit-date order; 등록 거절 not in main)', main_ids)
                check(p2.inner_text('#countFollowup') == '3', 'followup badge counts main only (3, excluding folded 등록 거절)', p2.inner_text('#countFollowup'))
                fold = p2.locator('details#followupDeclinedFold')
                check(fold.count() == 1 and fold.locator('summary').inner_text().strip() == '등록 거절 1건',
                      'followup v18: 등록 거절 folded into bottom details "등록 거절 1건"', fold.locator('summary').inner_text() if fold.count() else '')
                check(fold.evaluate('el => el.open') is False, 'followup v18: 등록 거절 fold is collapsed by default')
                check(fold.locator('.care-card[data-id="C20261224-DC0004"]').count() == 1, 'followup v18: folded section holds the 등록 거절 card')
                ov = p2.evaluate("() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })")
                check(ov['sw'] <= ov['iw'], 'followup v18 [390px]: no horizontal overflow', ov)
                p2.wait_for_timeout(120)
                shot_path = os.path.join(SHOT_DIR, 'care_followup_declined_390.png')
                p2.screenshot(path=shot_path, full_page=False)
                print('       saved ' + shot_path)

                # 접힌 등록 거절 카드: 배지 라벨 '등록 거절' · 편집 시트 4칩 1줄 · 전화 확인함 없음 · 스크린샷
                fold.locator('summary').click()
                check(fold.evaluate('el => el.open') is True, 'followup v18: tapping summary opens the 등록 거절 fold')
                declined_card = fold.locator('.care-card[data-id="C20261224-DC0004"]')
                check(declined_card.locator('.badge.oc-등록거절').count() == 1 and declined_card.locator('.badge.oc-등록거절').inner_text() == '등록 거절',
                      'v18 card badge reads 등록 거절 (class oc-등록거절)', declined_card.locator('.name-row').inner_text())
                declined_card.locator('.card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                check(p2.input_value('#editOutcome') == '등록 거절', 'v18 edit sheet outcome select shows 등록 거절 for the row', p2.input_value('#editOutcome'))
                check(p2.get_attribute('#editQuick .sq[data-sq="등록 거절"]', 'aria-pressed') == 'true', 'v18 quick chip 등록 거절 is pressed for a 등록 거절 row')
                chips = p2.evaluate("""() => {
                  const box = document.getElementById('editQuick');
                  const br = box.getBoundingClientRect();
                  const list = Array.from(box.querySelectorAll('.sq')).map(el => { const r = el.getBoundingClientRect(); return { text: el.textContent, top: Math.round(r.top), left: r.left, right: r.right, h: r.height, scrollW: el.scrollWidth, clientW: el.clientWidth }; });
                  return { br: { left: br.left, right: br.right }, chips: list, docW: document.documentElement.scrollWidth, innerW: window.innerWidth };
                }""")
                check([c['text'] for c in chips['chips']] == ['등록 완료', '고민 중', '등록 거절', '노쇼'], 'v18 edit sheet quick chips = 4 (등록 완료·고민 중·등록 거절·노쇼)', [c['text'] for c in chips['chips']])
                check(len(set(c['top'] for c in chips['chips'])) == 1,
                      'v18 [390px]: 4 quick chips sit in a single row', [c['top'] for c in chips['chips']])
                check(all(c['left'] >= chips['br']['left'] - 0.5 and c['right'] <= chips['br']['right'] + 0.5 and c['scrollW'] <= c['clientW'] + 1 for c in chips['chips']),
                      'v18 [390px]: quick chips fit inside the row without clipping', chips['chips'])
                check(p2.locator('#editCallDone, #editCallAtText').count() == 0 and '전화 확인함' not in p2.inner_text('#editSheet'),
                      'v18 edit sheet clean: no 전화 확인함 UI')
                p2.evaluate("() => { const s = document.getElementById('editSheet'); s.scrollTop = 0; }")
                p2.wait_for_timeout(120)
                shot_path2 = os.path.join(SHOT_DIR, 'care_edit_clean_390.png')
                p2.screenshot(path=shot_path2, full_page=False)
                print('       saved ' + shot_path2)

                # 등록 거절 + 후속 연락일 오늘 저장 → 접힘에서 빠져 위쪽 메인으로 (도래 후속일 있는 등록 거절은 접지 않는다)
                p2.fill('#editFollowUp', TODAY)
                before = len(be.calls)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                p2.wait_for_function("() => document.getElementById('countFollowup').textContent === '4'")
                saves = [c for c in be.calls[before:] if c['action'] == 'save_care']
                sb = saves[0]['body'] if saves else {}
                check(len(saves) == 1 and sb.get('followUpAt') == TODAY and sb.get('outcome') is None,
                      'v18: saving followUpAt on a 등록 거절 row sends only followUpAt (outcome unchanged)', sb)
                check(p2.locator('#followupDeclinedFold').count() == 0,
                      'followup v18: 등록 거절 with followUpAt <= today leaves the fold and joins the main list')
                check(p2.locator('#cardList > .care-card[data-id="C20261224-DC0004"]').count() == 1 and
                      p2.inner_text('#countFollowup') == '4', 'followup v18: due 등록 거절 card is in the main list and badge = 4', p2.inner_text('#countFollowup'))

                # 빠른 선택 '등록 거절' 로 저장 → payload outcome === '등록 거절' (미등록 아님) → 접힘으로 이동
                p2.locator('#cardList > .care-card[data-id="C20261226-DC0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.click('#editQuick .sq[data-sq="등록 거절"]')
                check(p2.input_value('#editOutcome') == '등록 거절' and p2.input_value('#editStatus') == '방문',
                      'v18 quick chip 등록 거절 sets status=방문 / outcome=등록 거절', [p2.input_value('#editStatus'), p2.input_value('#editOutcome')])
                before = len(be.calls)
                p2.click('#editSaveBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                p2.wait_for_function("() => document.getElementById('followupDeclinedFold') !== null")
                saves2 = [c for c in be.calls[before:] if c['action'] == 'save_care']
                sb2 = saves2[0]['body'] if saves2 else {}
                check(len(saves2) == 1 and sb2.get('outcome') == '등록 거절' and sb2.get('version') == 1 and sb2.get('status') in (None, '방문'),
                      'v18: quick chip 등록 거절 saves payload outcome=등록 거절 (value 미등록 is gone)', sb2)
                check('미등록' not in json.dumps(sb2, ensure_ascii=False), 'v18: save payload contains no 미등록', sb2)
                fold2 = p2.locator('details#followupDeclinedFold')
                check(fold2.locator('summary').inner_text().strip() == '등록 거절 1건' and fold2.locator('.care-card[data-id="C20261226-DC0001"]').count() == 1,
                      'followup v18: newly 등록 거절 (no followUpAt) card folds into "등록 거절 1건"', fold2.locator('summary').inner_text() if fold2.count() else '')
                check(p2.inner_text('#countFollowup') == '3', 'followup v18: badge stays main-only (3) after one row folds', p2.inner_text('#countFollowup'))
                check(not errs, 'followup v18: no uncaught page errors', errs)
            finally:
                c2.close()

        followup_declined_scenario()

        check(not page_errors, 'no uncaught page errors', page_errors)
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
