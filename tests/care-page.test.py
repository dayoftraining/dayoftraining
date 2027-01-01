#!/usr/bin/env python3
""" /care 브리핑 보드 페이지 테스트 (Playwright · /api/care 는 가짜 백엔드로 대체)

    python3 tests/care-page.test.py [스크린샷_폴더]

  · 로그인(PIN) 화면 · 오늘/예정/후속 탭 · 3초 브리핑 카드(시간·이름·배지·메모·전화번호 tel: 링크)
  · 카드 안에 버튼 뭉치 없음 — 카드 탭 → 편집/상태 시트(빠른 선택 4개: 등록 완료·고민 중·등록 거절·노쇼, 1줄 · 전화 확인함 없음)
  · 편집 시트 = 저장 버튼 없는 자동 저장 시트(제목 옆 저장 중…/저장됨 ✓/저장 실패 · 다시 시도 배지)
  · 구분 수정 칸(체험·드랍인·잠재고객 — 저장값은 리드 유지) · 화면 전체 '리드'→'잠재고객' · + 추가/삭제 버튼 제거
  · 고정 영역은 얇은 손잡이 막대(~24px) 하나뿐 — 본문(제목 포함)이 스크롤, 하단 버튼·우상단 × 없음
  · 닫기 경로: 스와이프 다운(손잡이·제목, 70px+) · 바깥 탭 · Esc — 대기 중 변경은 flush 저장, 실패하면 시트 유지+재시도
  · 409 시트 유지·최신값 배너(M6) · 이력 배지 · 탭 배지 카운트 즉시 갱신
  · 오늘 탭은 오직 오늘(visitDate === today)만 · 예정 탭은 내일~+7일 · 후속은 등록이 아닌 건(취소 포함) 14일/도래 후속 + 접힌 '등록 거절 n건'
  · Low 1: 오늘 탭 상단 '오늘 후속 n건' 안내(탭하면 후속 탭 · 0건이면 숨김)
  · Low 2: 오늘 탭 배지는 활성(예정·방문) 건수만 · 당일 취소·노쇼는 하단 접기 섹션으로 구분
  · Low 3: 320px 편집 시트 전화번호·날짜 입력칸 잘림·가로 넘침 없음
  · 긴 메모 잘림 없음(80자+ 한글 문장이 카드 안에서 여러 줄로 끝까지) · 짧은 메모(28자 이하)는 ' · '가 있어도 1줄 그대로 · 긴 메모만 ' · ' 항목/줄바꿈 분리(공백 없는 '·'는 유지, 불릿·여백 없는 컴팩트) · 편집 시트 textarea 원문 유지 · 390/320 가로 넘침 없음
  · 자동 재조회(M2) · 잠금 실패/응답 경쟁 · 390×844 · 320×568 터치 타깃 40px+ · 가로 넘침 없음 · 추적 코드 없음 · 전문용어 없음
  · 스크린샷: care_login_mobile.png / care_clean_header_390.png / care_today_mobile.png / care_week_mobile.png /
              care_edit_sheet_mobile.png / care_edit_kind_390.png / care_edit_conflict_mobile.png /
              care_edit_conflict_reload_mobile.png / care_today_320.png / care_long_memo_390.png /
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


def wait_edit_idle(p, timeout=5000):
    """자동 저장이 끝나고 대기 중인 디바운스 타이머도 없을 때까지 기다린다."""
    p.wait_for_function("() => { const s = window.__DOT_CARE.snapshot(); return !s.editSaving && !s.editTimer; }", timeout=timeout)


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
        self.fail_next_save = False
        self.hold_next_get = False
        self.hold_next_save = False
        self.held_save = None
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
            if self.fail_next_save:
                self.fail_next_save = False
                return 500, {'ok': False, 'error': 'internal_error', 'message': '처리하지 못했습니다.'}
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
    check('id="addBtn"' not in html and 'id="addSheet"' not in html and 'id="addKind"' not in html,
          'care/index.html has no + 추가 button / manual add sheet')
    check('id="editDeleteBtn"' not in html and 'editConfirm' not in html and 'delete_care' not in html and 'toastAction' not in html,
          'care/index.html has no 삭제 button / delete confirm / undo toast')
    check('id="editSaveBtn"' not in html and 'id="editCloseBtn"' not in html and 'id="editActions"' not in html
          and 'id="editDiscardBar"' not in html,
          'care/index.html has no 저장/닫기 footer and no discard bar (auto-save sheet)')
    check('id="editKind"' in html and '잠재고객' in html and 'id="editAutoStatus"' in html,
          'care/index.html has editKind select, auto-save status badge and 잠재고객 label')
    check('진단명' not in html and '건강 정보' not in html,
          'L2: the 진단명/건강 정보 helper text is removed from the edit sheet')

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
        login_sub = page.inner_text('#loginScreen .sub')
        check('체험·드랍인·잠재고객' in login_sub and '리드' not in login_sub,
              'login subtitle reads 체험·드랍인·잠재고객 (no 리드)', login_sub)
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
        # 헤더 정리: + 추가 제거 — 로고 + CARE + 잠금만
        check(page.locator('#addBtn').count() == 0 and page.locator('#addSheet').count() == 0,
              'header has no + 추가 button and no manual add sheet in DOM')
        check('+ 추가' not in page.inner_text('body') and '수동 추가' not in page.inner_text('body'),
              'page text contains no + 추가 / 수동 추가')
        check(page.inner_text('.top-tag') == 'CARE' and page.is_visible('#lockBtn'),
              'header keeps CARE tag + 잠금 button')
        hdr = page.evaluate("""() => {
          const tb = document.querySelector('.topbar').getBoundingClientRect();
          const brand = document.querySelector('.topbar .brand').getBoundingClientRect();
          const right = document.querySelector('.top-right').getBoundingClientRect();
          return { scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
                   tbRight: tb.right, brandLeft: brand.left, brandRight: brand.right, rightLeft: right.left, rightRight: right.right,
                   lockH: document.getElementById('lockBtn').getBoundingClientRect().height };
        }""")
        check(hdr['scrollW'] <= hdr['innerW'] and hdr['brandRight'] <= hdr['rightLeft'] + 0.5 and hdr['rightRight'] <= hdr['tbRight'] + 0.5,
              'clean header fits on one line without overlap/overflow at 390px', hdr)
        check(hdr['lockH'] >= 40, '잠금 button stays 40px+ touch target', hdr['lockH'])
        page.wait_for_timeout(120)
        shot('care_clean_header_390.png')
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
        page.keyboard.press('Escape')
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

        # ── 3. 카드 탭 → 편집 시트 빠른 선택 = 즉시 자동 저장 (등록 완료) ──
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
        # 편집 시트 구분 수정 칸 · 삭제/저장/닫기 버튼/상단 × 없음 · 손잡이만 고정
        kind_opts = page.evaluate("() => Array.from(document.querySelectorAll('#editKind option')).map(o => [o.value, o.textContent])")
        check(kind_opts == [['체험', '체험'], ['드랍인', '드랍인'], ['리드', '잠재고객']],
              'edit sheet kind select: 체험 / 드랍인 / 잠재고객(value=리드)', kind_opts)
        check(page.input_value('#editKind') == '체험', 'editKind prefilled from row.kind (체험)', page.input_value('#editKind'))
        check(page.locator('#editSheet .sheet-head .sheet-close').count() == 1 and page.locator('#editCloseX').count() == 1
              and page.locator('#editAutoStatus').count() == 1 and page.locator('#editSheet .sheet-head button').count() == 2,
              'H1: small × close button (editCloseX) restored beside the tiny auto-save status badge in the fixed header')
        check(page.get_attribute('#editCloseX', 'aria-label') == '닫기' and page.inner_text('#editCloseX').strip() == '×',
              'H1: × button is labelled 닫기 and shows × glyph', [page.get_attribute('#editCloseX', 'aria-label'), page.inner_text('#editCloseX')])
        check(page.locator('#editDeleteBtn').count() == 0 and page.locator('#editConfirm').count() == 0
              and page.locator('#editConfirmDelete').count() == 0 and '삭제' not in page.inner_text('#editSheet'),
              'edit sheet has no 삭제 button / delete confirm')
        check(page.locator('#editActions, #editSaveBtn, #editCloseBtn, #editDiscardBar').count() == 0,
              'edit sheet has no 저장/닫기 footer buttons and no discard bar')
        check('저장' not in page.inner_text('#editSheet') and '닫기' not in page.inner_text('#editSheet'),
              'edit sheet text has no 저장/닫기 button labels')
        grip = page.evaluate("""() => {
          const sheet = document.getElementById('editSheet');
          const chrome = sheet.querySelector('.sheet-chrome');
          const g = sheet.querySelector('.sheet-grip');
          const gr = g.getBoundingClientRect();
          const first = sheet.firstElementChild;
          const bar = getComputedStyle(g, '::before');
          const bodyEl = sheet.querySelector('.sheet-body');
          return { first: first.className, gripH: gr.height, barH: parseFloat(bar.height), barW: parseFloat(bar.width),
                   chromeTouch: getComputedStyle(chrome).touchAction,
                   bodyTouch: getComputedStyle(bodyEl).touchAction,
                   bodyNoScrollClass: bodyEl.classList.contains('no-scroll'),
                   bodyFits: bodyEl.scrollHeight <= bodyEl.clientHeight + 1,
                   bodyOverflow: getComputedStyle(bodyEl).overflowY,
                   backdropTouch: getComputedStyle(document.getElementById('sheetBackdrop')).touchAction,
                   sheetOverflow: getComputedStyle(sheet).overflowY };
        }""")
        check(grip['first'] == 'sheet-chrome' and 16 <= grip['gripH'] <= 32 and grip['barH'] <= 6 and grip['barW'] >= 30,
              'fixed top chrome holds the thin drag grip (~24px tall, slim bar) above the header', grip)
        check(grip['chromeTouch'] == 'none' and grip['backdropTouch'] == 'none' and grip['bodyNoScrollClass'] == grip['bodyFits']
              and ((grip['bodyNoScrollClass'] and grip['bodyTouch'] == 'none') or (not grip['bodyNoScrollClass'] and grip['bodyTouch'] == 'auto')),
              'H4: touch-action none on the fixed chrome + backdrop; sheet body is locked (no-scroll) only when it does not overflow, otherwise normal scrolling', grip)
        check(grip['bodyOverflow'] == 'auto' and grip['sheetOverflow'] == 'hidden',
              'sheet body scrolls inside while the sheet frame clips (chrome stays fixed)', grip)
        check(page.evaluate("() => { const h = document.querySelector('.sheet-head'); const b = document.querySelector('.sheet-body'); const c = document.querySelector('#editSheet .sheet-chrome'); return !!h && !b.contains(h) && c.contains(h) && c.contains(document.getElementById('editSheetTitle')); }") is True,
              'M3: title lives in the fixed top header (sheet-chrome), not inside the scrollable body')
        check('미등록' not in page.inner_text('body'), 'v18: visible page text contains no 미등록 (등록 거절로 통일)')
        check(page.locator('#editAutoStatus').is_hidden(), 'auto-save status badge hidden until something changes')

        # 빠른 선택 칩 → 즉시 자동 저장 (저장 버튼 없음) + 저장됨 배지 + 카드 배지 즉시 갱신
        before = len(backend.calls)
        page.click('#editQuick .sq[data-sq="등록"]')
        check(page.input_value('#editStatus') == '방문' and page.input_value('#editOutcome') == '등록',
              'quick chip 등록 완료 sets status=방문 / outcome=등록',
              [page.input_value('#editStatus'), page.input_value('#editOutcome')])
        check(page.get_attribute('#editQuick .sq[data-sq="등록"]', 'aria-pressed') == 'true', 'quick chip is pressed')
        page.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
        saves = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        sb = saves[0]['body'] if saves else {}
        check(len(saves) == 1 and sb.get('outcome') == '등록' and sb.get('status') == '방문' and sb.get('version') == 1,
              'quick chip change auto-saves outcome=등록 + status=방문 + version immediately', sb)
        snap = page.evaluate("() => window.__DOT_CARE.snapshot()")
        check(snap['editStatus'] == '저장됨 ✓' and 'is-saved' in snap['editStatusClass'] and snap['editSaving'] is False,
              'auto-save badge shows 저장됨 ✓ after saving', snap)
        check(page.is_visible('#editSheet'), 'sheet stays open after auto-save (no save button to press)')
        card_b = page.locator('.care-card[data-id="C20261229-BBBBBB"]')
        check(card_b.locator('.badge.oc-등록').count() == 1 and card_b.locator('.badge.oc-등록').inner_text() == '등록 완료',
              'card shows 등록 완료 badge immediately after auto-save')
        check(card_b.locator('.badge.st-방문').count() == 1, 'card shows 방문 badge after auto-save')
        # 저장됨 배지는 2초 뒤 은은해진다
        page.wait_for_function("() => window.__DOT_CARE.snapshot().editStatusClass.indexOf('is-faded') >= 0", timeout=4000)
        check('is-faded' in page.evaluate("() => window.__DOT_CARE.snapshot().editStatusClass"),
              '저장됨 ✓ badge fades gently after ~2s')
        page.keyboard.press('Escape')
        page.wait_for_selector('#editSheet', state='hidden')

        # ── 4. 편집 시트 상세 편집 — 선택/날짜는 즉시, 메모는 600ms 디바운스 자동 저장 ──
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

        s4_start = len(backend.calls)
        page.select_option('#editStatus', '방문')
        page.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
        page.select_option('#editOutcome', '보류')
        page.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
        check(page.get_attribute('#editQuick .sq[data-sq="보류"]', 'aria-pressed') == 'true',
              'manual status/outcome select syncs the quick chip (고민 중 pressed)')
        FUP = add_days(TODAY, 5)
        page.fill('#editFollowUp', FUP)
        page.dispatch_event('#editFollowUp', 'change')
        page.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")

        # 메모 입력 → 600ms 디바운스 (바로 보내지 않는다) → blur 로 즉시 flush
        before = len(backend.calls)
        page.fill('#editMemo', '어깨 부담 · 점프 주의')
        page.wait_for_timeout(200)
        check(len([c for c in backend.calls[before:] if c['action'] == 'save_care']) == 0 and
              page.evaluate("() => window.__DOT_CARE.snapshot().editTimer") is True,
              'memo input waits for the 600ms debounce (no request yet, timer armed)')
        page.wait_for_function("() => { const s = window.__DOT_CARE.snapshot(); return !s.editTimer && !s.editSaving && s.editStatus === '저장됨 ✓'; }", timeout=4000)
        saves = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        sb = saves[-1]['body'] if saves else {}
        check(len(saves) == 1 and sb.get('memo') == '어깨 부담 · 점프 주의' and sb.get('version') == 4 and 'callAt' not in sb,
              'debounced memo save sends memo with the latest version (4) and no callAt', sb)
        s4 = [c['body'] for c in backend.calls[s4_start:] if c['action'] == 'save_care']
        check([b.get('version') for b in s4] == [1, 2, 3, 4],
              'serial auto-save queue sends one request at a time and bumps version 1→2→3→4 (zero 409)', [b.get('version') for b in s4])
        check(all('callAt' not in b for b in s4), 'auto-save payloads never carry callAt')
        check(all(('name' not in b and 'phone' not in b) for b in s4), 'auto-save sends partial patches (no unchanged identity fields)')
        check(any(b.get('status') == '방문' for b in s4) and any(b.get('outcome') == '보류' for b in s4)
              and any(b.get('followUpAt') == FUP for b in s4),
              'select/date changes auto-saved status·outcome·followUpAt immediately', s4)
        check(not any(c.get('status') == 409 for c in []) and len([c for c in backend.calls[s4_start:] if c['action'] == 'save_care']) == 4,
              'exactly 4 auto-saves in section 4 (no retries/duplicates)', len([c for c in backend.calls[s4_start:] if c['action'] == 'save_care']))
        first = page.locator('.care-card[data-id="C20261229-AAAAAA"]')
        check('어깨 부담 · 점프 주의' in first.locator('.memo').inner_text()
              and first.locator('.memo .card-memo-line').count() == 1,
              'card memo updated after auto-save — short memo stays on one line as-is',
              [first.locator('.memo .card-memo-line').count(), first.locator('.memo').inner_text()])
        check(first.locator('.tag.is-follow').count() == 1 and fmt_short(FUP) in first.locator('.tag.is-follow').inner_text(), 'follow-up tag shown on card')
        check(first.locator('.tag.is-called').count() == 0, 'v18: no 전화 확인(called) tag on card')
        check(first.locator('.badge.oc-보류').count() == 1 and first.locator('.badge.oc-보류').inner_text() == '고민 중',
              'outcome 보류 badge reads 고민 중')
        check(first.locator('.badge.st-방문').count() == 1, 'status 방문 badge shown')
        page.keyboard.press('Escape')
        page.wait_for_selector('#editSheet', state='hidden')

        # ── 5. 예정 탭: 내일~+7일 + 삭제 버튼 없음(실수 삭제 원천 차단) ──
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
        check(page.inner_text('#countWeek') == '2', '예정 badge shows 2', page.inner_text('#countWeek'))
        shot('care_week_mobile.png')

        # 드랍인 / 잠재고객 카드 배지 — 저장값 '리드'는 화면에 '잠재고객'으로 표시
        dd = page.locator('.care-card[data-id="C20270102-DDDDDD"]')
        check(dd.locator('.badge.kind-리드').count() == 1 and dd.locator('.badge.kind-리드').inner_text() == '잠재고객',
              '리드 row badge shows 잠재고객 with kind-리드 class (color kept)',
              dd.locator('.name-row').inner_text())
        check('리드' not in page.inner_text('#cardList'), 'card list visible text contains no 리드 (잠재고객 only)')

        before5 = len(backend.calls)
        page.locator('.care-card[data-id="C20261230-CCCCCC"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        check(page.input_value('#editKind') == '드랍인', 'editKind prefilled 드랍인 for a 드랍인 row', page.input_value('#editKind'))
        check(page.locator('#editDeleteBtn, #editConfirm').count() == 0 and '삭제' not in page.inner_text('#editSheet'),
              'delete button is gone from the edit sheet')
        # 바깥 어두운 배경 탭 → 대기 변경 없으면 즉시 닫힘
        page.mouse.click(5, 5)
        page.wait_for_selector('#editSheet', state='hidden')
        check(len([c for c in backend.calls[before5:] if c['action'] == 'save_care']) == 0 and
              len([c for c in backend.calls[before5:] if c['action'] == 'delete_care']) == 0,
              'backdrop tap closes a clean sheet without saving or deleting anything')

        # ── 6. 409 충돌 — 시트 유지 + 작성 중 메모 보존 + 최신값 안내 (M6) ──
        page.click('#tabToday')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
        page.locator('.care-card[data-id="C20261229-AAAAAA"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        page.fill('#editMemo', '충돌 유발 메모')
        other = next(r for r in backend.rows if r['id'] == 'C20261229-AAAAAA')
        other['version'] = 6
        other['memo'] = '다른 기기에서 쓴 메모'
        other['updatedAt'] = '2026-12-29T02:45:00.000Z'
        backend.conflict_next = True
        page.locator('#editMemo').blur()  # 디바운스 대기분을 즉시 flush → 409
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
        check(page.inner_text('#editAutoStatus') == '저장 실패 · 다시 시도' and 'is-error' in page.get_attribute('#editAutoStatus', 'class'),
              'M6: auto-save status badge shows 저장 실패 · 다시 시도 on 409', page.inner_text('#editAutoStatus'))
        page.evaluate("() => { const s = document.querySelector('.sheet-body'); s.scrollTop = s.scrollHeight; }")
        page.wait_for_timeout(120)
        shot('care_edit_conflict_mobile.png')
        before = len(backend.calls)
        page.click('#editConflictReloadBtn')
        page.wait_for_selector('#editConflictBox', state='hidden')
        check(page.is_visible('#editSheet'), 'M6: sheet stays open after loading latest values')
        check(page.input_value('#editMemo') == '충돌 유발 메모', 'M6: draft memo kept after applying latest server values')
        check(page.input_value('#editStatus') == '방문' and page.input_value('#editOutcome') == '보류', 'M6: form fields refreshed from latest server row')
        # 최신 version(6)으로 내가 바꾼 메모를 자동 저장
        page.wait_for_function("() => { const s = window.__DOT_CARE.snapshot(); return !s.editSaving && !s.editTimer && s.editStatus === '저장됨 ✓'; }", timeout=4000)
        resaves = [c for c in backend.calls[before:] if c['action'] == 'save_care']
        rsb = resaves[0]['body'] if resaves else {}
        check(len(resaves) == 1 and rsb.get('version') == 6 and rsb.get('memo') == '충돌 유발 메모',
              'M6: reload auto-saves the draft memo against the latest version (6)', rsb)
        check('충돌 유발 메모' in page.locator('.care-card[data-id="C20261229-AAAAAA"] .memo').inner_text(),
              'M6: draft memo saved to the row after conflict resolution')
        check(page.is_hidden('#conflictBanner'), 'M6: conflict banner cleared after resolving conflict')
        page.keyboard.press('Escape')
        page.wait_for_selector('#editSheet', state='hidden')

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

        # ── 7-b. 삭제 버튼·되돌리기 토스트 없음 (실수 삭제 원천 차단) ──
        check(page.locator('#editDeleteBtn, #editConfirm, #toastAction, #editSaveBtn, #editCloseBtn, #editDiscardBar').count() == 0,
              'no delete button / delete confirm / undo toast / save button exist in the page DOM')
        check(page.locator('.care-card[data-id="C20261229-AAAAAA"] .tag.is-repeat').count() == 1,
              'history tag still shown for repeat phone (이력 2)')
        page.locator('.care-card[data-id="C20261228-EEEEEE"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        check('삭제' not in page.inner_text('#editSheet') and page.locator('#editDeleteBtn').count() == 0,
              'followup card edit sheet also has no 삭제 button')
        page.keyboard.press('Escape')
        page.wait_for_selector('#editSheet', state='hidden')
        page.click('#tabToday')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")

        # ── 8. + 추가 버튼·시트 제거 확인 ──
        check(page.locator('#addBtn, #addSheet, #addSaveBtn, #addKind').count() == 0,
              '+ 추가 button and manual add sheet are gone from the DOM')
        check('+ 추가' not in page.inner_text('body') and '수동 추가' not in page.inner_text('body'),
              'page has no + 추가 / 수동 추가 text')
        check(page.locator('.topbar button').count() == 1 and page.inner_text('#lockBtn') == '잠금',
              'header has only the 잠금 button (plus CARE tag)')

        # ── 9. 오류 상태 + 다시 시도 ──
        backend.fail_next_get = True
        page.click('#tabWeek')
        page.wait_for_selector('#errorCard:not([hidden])')
        check('불러오지 못했어요' in page.inner_text('#errorCard'), 'load failure shows friendly error card')
        page.click('#retryBtn')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
        check(page.is_hidden('#errorCard'), 'retry loads list after error')

        # ── 10. M4 편집 시트 이름·번호·날짜·시간 수정 — 자동 저장 + 유효성 조용한 인라인 안내 ──
        page.click('#tabToday')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 2")
        seo = page.locator('.care-card[data-id="C20261229-BBBBBB"]')
        seo.locator('.card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        check(page.input_value('#editName') == '이서연' and page.input_value('#editPhoneInput') == '010-0000-0002'
              and page.input_value('#editVisitDate') == TODAY and page.input_value('#editVisitTime') == '19:30',
              'M4: edit sheet prefills name/phone/visitDate/visitTime', [page.input_value('#editName'), page.input_value('#editPhoneInput'), page.input_value('#editVisitDate'), page.input_value('#editVisitTime')])
        bad_start = len(backend.calls)
        page.fill('#editPhoneInput', '123')
        page.locator('#editPhoneInput').blur()
        page.wait_for_selector('#editMsg:not([hidden])')
        check('휴대폰 번호를 확인해 주세요' in page.inner_text('#editMsg'), 'M4: edit sheet reuses phone validation (inline)', page.inner_text('#editMsg'))
        check(page.inner_text('#editAutoStatus') == '휴대폰 번호를 확인해 주세요.' and 'is-warn' in page.get_attribute('#editAutoStatus', 'class'),
              'invalid phone shows quiet inline warning in the status badge', page.inner_text('#editAutoStatus'))
        page.fill('#editPhoneInput', '010-0000-0002')  # 원래 값으로 되돌림
        page.fill('#editName', '')
        page.locator('#editName').blur()
        page.wait_for_timeout(60)
        check('이름을 입력해 주세요' in page.inner_text('#editMsg'), 'M4: edit sheet reuses name validation', page.inner_text('#editMsg'))
        page.fill('#editName', '이서연')
        page.fill('#editVisitDate', '')
        page.locator('#editVisitDate').blur()
        page.wait_for_timeout(60)
        check('방문 날짜를 선택해 주세요' in page.inner_text('#editMsg'), 'M4: edit sheet requires visitDate', page.inner_text('#editMsg'))
        page.fill('#editVisitDate', TODAY)
        page.wait_for_timeout(700)  # 대기 중 디바운스 타이머가 있어도 원래 값으로 돌아왔으면 전송 없음
        check(len([c for c in backend.calls[bad_start:] if c['action'] == 'save_care']) == 0,
              'invalid form never sends a save request (no server call while invalid / unchanged)')
        check(page.inner_text('#editPhone') == '010-0000-0002', 'M4: phone display follows input', page.inner_text('#editPhone'))

        # 이제 유효한 변경 — 이름·번호·날짜·시간이 자동 저장되어 행에 반영된다
        valid_start = len(backend.calls)
        page.fill('#editPhoneInput', '010-0000-0097')
        check(page.inner_text('#editPhone') == '010-0000-0097', 'M4: phone display/copy follows edited phone input', page.inner_text('#editPhone'))
        page.fill('#editName', '이서연수')  # 이전 칸 blur → 번호 변경부터 flush 저장
        page.wait_for_function("() => { const s = window.__DOT_CARE.snapshot(); return !s.editSaving && !s.editTimer && s.editStatus === '저장됨 ✓'; }", timeout=4000)
        page.fill('#editVisitDate', add_days(TODAY, 1))
        page.dispatch_event('#editVisitDate', 'change')
        page.wait_for_function("() => { const s = window.__DOT_CARE.snapshot(); return !s.editSaving && !s.editTimer && s.editStatus === '저장됨 ✓'; }", timeout=4000)
        page.fill('#editVisitTime', '15:30')
        page.dispatch_event('#editVisitTime', 'change')
        page.wait_for_function("() => { const s = window.__DOT_CARE.snapshot(); return !s.editSaving && !s.editTimer; }", timeout=4000)
        ident_saves = [c['body'] for c in backend.calls[valid_start:] if c['action'] == 'save_care']
        check(len(ident_saves) >= 1 and [b.get('version') for b in ident_saves] == list(range(2, 2 + len(ident_saves))),
              'M4: identity edits auto-save serially against bumped versions starting at 2', [b.get('version') for b in ident_saves])
        check(all('name' in b or 'phone' in b or 'visitDate' in b or 'visitTime' in b for b in ident_saves),
              'M4: identity auto-save sends only changed identity fields', ident_saves)
        page.keyboard.press('Escape')
        page.wait_for_selector('#editSheet', state='hidden')
        cur_row = next(r for r in backend.rows if r['id'] == 'C20261229-BBBBBB')
        check(cur_row['name'] == '이서연수' and cur_row['phone'] == '01000000097'
              and cur_row['visitDate'] == add_days(TODAY, 1) and cur_row['visitTime'] == '15:30',
              'M4: row ends with edited name/phone/visitDate/visitTime',
              {k: cur_row[k] for k in ('name', 'phone', 'visitDate', 'visitTime', 'version')})
        # 오늘 탭에서 12/30으로 옮겼으니 오늘 목록에서는 빠지고(1), 예정 배지가 3으로 바로 늘어난다
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 1")
        check(page.inner_text('#countToday') == '1', 'M4: moved-to-tomorrow row leaves 오늘 list (count 1)', page.inner_text('#countToday'))
        check(page.inner_text('#countWeek') == '3', 'stale badge fix: 예정 count increments immediately when date moves into 예정 window', page.inner_text('#countWeek'))
        page.click('#tabWeek')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")
        seo2 = page.locator('.care-card', has_text='이서연수')
        check(seo2.count() == 1 and fmt_ko(add_days(TODAY, 1)) in seo2.first.inner_text() and '15:30' in seo2.first.inner_text(),
              'M4: 예정 card shows updated name/date/time after identity edit', seo2.first.inner_text() if seo2.count() else '')
        check(seo2.first.locator('a.phone-link').get_attribute('href') == 'tel:01000000097', 'M4: call link uses updated phone')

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
                    if req.method == 'POST' and be.hold_next_save and '"save_care"' in (req.post_data or ''):
                        be.hold_next_save = False
                        be.held_save = {'route': route, 'post': req.post_data, 'url': url}
                        return  # 응답을 붙잡아 둔다 (H1 stale generation 테스트)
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
                before = len(be.calls)
                p2.select_option('#editOutcome', '보류')  # 즉시 자동 저장 → stale version 1 → 409
                p2.wait_for_selector('#editConflictBox:not([hidden])')
                conflict_calls = [c for c in be.calls[before:] if c['action'] == 'save_care']
                check(len(conflict_calls) == 1 and conflict_calls[0]['body'].get('version') == 1 and conflict_calls[0]['body'].get('outcome') == '보류'
                      and 'memo' not in conflict_calls[0]['body'],
                      'R1 [%s]: A sends only outcome=보류 against stale version 1 → 409' % tag, conflict_calls)
                p2.wait_for_function("() => document.getElementById('editConflictDetail').textContent.indexOf('최신 서버 값') === 0")
                check('무릎 주의' in p2.inner_text('#editConflictDetail'),
                      'R1 [%s]: conflict box announces the server memo (무릎 주의)' % tag, p2.inner_text('#editConflictDetail'))
                before = len(be.calls)
                p2.click('#editConflictReloadBtn')
                p2.wait_for_selector('#editConflictBox', state='hidden')
                check(p2.input_value('#editMemo') == '무릎 주의',
                      'R1 [%s]: after reload, the untouched memo takes the server value (무릎 주의)' % tag, p2.input_value('#editMemo'))
                check(p2.input_value('#editOutcome') == '보류',
                      'R1 [%s]: after reload, A changed outcome (보류) is preserved' % tag, p2.input_value('#editOutcome'))
                check(p2.input_value('#editStatus') == '예정',
                      'R1 [%s]: untouched status refreshed from server (예정)' % tag, p2.input_value('#editStatus'))
                check(p2.is_visible('#editSheet'), 'R1 [%s]: sheet stays open after conflict reload' % tag)
                # reload 뒤 내가 바꾼 항목(outcome)을 최신 version(2)으로 자동 재저장
                p2.wait_for_function("() => { const s = window.__DOT_CARE.snapshot(); return !s.editSaving && !s.editTimer && s.editStatus === '저장됨 ✓'; }", timeout=4000)
                resaves = [c for c in be.calls[before:] if c['action'] == 'save_care']
                sb2 = resaves[0]['body'] if resaves else {}
                check(len(resaves) == 1 and sb2.get('version') == 2 and sb2.get('outcome') == '보류'
                      and sb2.get('memo') in (None, '무릎 주의') and sb2.get('memo') != '첫 방문',
                      'R1 [%s]: auto-save after reload carries latest version 2 + outcome=보류 and leaves memo=무릎 주의' % tag, sb2)
                final = next(r for r in be.rows if r['id'] == 'C20261229-R1A001')
                check(final['version'] == 3 and final['outcome'] == '보류' and final['memo'] == '무릎 주의',
                      'R1 [%s]: final row keeps the server memo (무릎 주의) and A outcome (보류)' % tag,
                      {k: final[k] for k in ('version', 'outcome', 'memo')})
                check(p2.is_hidden('#conflictBanner'), 'R1 [%s]: conflict banner cleared after resolution' % tag)
                if shot_name:
                    p2.evaluate("() => { const s = document.querySelector('.sheet-body'); s.scrollTop = s.scrollHeight; }")
                    p2.wait_for_timeout(120)
                    shot_path = os.path.join(SHOT_DIR, shot_name)
                    p2.screenshot(path=shot_path)
                    print('       saved ' + shot_path)
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editSheet', state='hidden')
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
                p2.locator('#editMemo').blur()  # 디바운스 flush → version 1 → 409
                p2.wait_for_selector('#editConflictBox:not([hidden])')
                p2.wait_for_function("() => document.getElementById('editConflictDetail').textContent.indexOf('최신 서버 값') === 0")
                before = len(be.calls)
                p2.click('#editConflictReloadBtn')
                p2.wait_for_selector('#editConflictBox', state='hidden')
                check(p2.input_value('#editMemo') == '어깨 조심',
                      'R1 reverse: A changed memo (어깨 조심) is preserved after reload', p2.input_value('#editMemo'))
                check(p2.input_value('#editOutcome') == '등록' and p2.input_value('#editStatus') == '방문',
                      'R1 reverse: server outcome/status (등록/방문) come from the server after reload',
                      [p2.input_value('#editOutcome'), p2.input_value('#editStatus')])
                p2.wait_for_function("() => { const s = window.__DOT_CARE.snapshot(); return !s.editSaving && !s.editTimer && s.editStatus === '저장됨 ✓'; }", timeout=4000)
                resaves = [c for c in be.calls[before:] if c['action'] == 'save_care']
                sb2 = resaves[0]['body'] if resaves else {}
                check(len(resaves) == 1 and sb2.get('version') == 2 and sb2.get('memo') == '어깨 조심'
                      and sb2.get('outcome') in (None, '등록') and sb2.get('status') in (None, '방문'),
                      'R1 reverse: auto-save after reload sends version 2 + memo=어깨 조심 and keeps server outcome=등록', sb2)
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editSheet', state='hidden')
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
                p2.dispatch_event('#editFollowUp', 'change')  # 즉시 자동 저장 → version 1 → 409
                p2.wait_for_selector('#editConflictBox:not([hidden])')
                p2.wait_for_function("() => document.getElementById('editConflictDetail').textContent.indexOf('최신 서버 값') === 0")
                before = len(be.calls)
                p2.click('#editConflictReloadBtn')
                p2.wait_for_selector('#editConflictBox', state='hidden')
                check(p2.input_value('#editPhoneInput') == '010-0000-0077',
                      'R1 phone: untouched formatted phone is not treated as changed — server phone (010-0000-0077) wins after reload',
                      p2.input_value('#editPhoneInput'))
                check(p2.input_value('#editFollowUp') == A_FUP, 'R1 phone: A changed followUpAt is preserved after reload', p2.input_value('#editFollowUp'))
                check(p2.input_value('#editMemo') == '무릎 주의', 'R1 phone: untouched memo takes the server value', p2.input_value('#editMemo'))
                check(p2.inner_text('#editPhone') == '010-0000-0077', 'R1 phone: phone display follows server phone after reload', p2.inner_text('#editPhone'))
                p2.wait_for_function("() => { const s = window.__DOT_CARE.snapshot(); return !s.editSaving && !s.editTimer && s.editStatus === '저장됨 ✓'; }", timeout=4000)
                resaves = [c for c in be.calls[before:] if c['action'] == 'save_care']
                sb2 = resaves[0]['body'] if resaves else {}
                check(len(resaves) == 1 and sb2.get('version') == 2 and sb2.get('followUpAt') == A_FUP and 'phone' not in sb2 and 'memo' not in sb2
                      and 'callAt' not in sb2,
                      'R1 phone: auto-save after reload sends version 2 + followUpAt only (no phone/memo overwrite, no callAt)', sb2)
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editSheet', state='hidden')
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
                hdr = p2.evaluate("""() => {
                  const tb = document.querySelector('.topbar').getBoundingClientRect();
                  const brand = document.querySelector('.topbar .brand').getBoundingClientRect();
                  const right = document.querySelector('.top-right').getBoundingClientRect();
                  const lock = document.getElementById('lockBtn').getBoundingClientRect();
                  return { addBtns: document.querySelectorAll('#addBtn, .add-btn').length,
                           scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
                           tbLeft: tb.left, tbRight: tb.right, brandLeft: brand.left, brandRight: brand.right,
                           rightLeft: right.left, rightRight: right.right, lockH: lock.height,
                           topText: document.querySelector('.topbar').innerText.trim() };
                }""")
                check(hdr['addBtns'] == 0 and '+ 추가' not in hdr['topText'],
                      '320px: clean header has no + 추가 button', hdr['topText'])
                check(hdr['scrollW'] <= hdr['innerW'] and hdr['brandRight'] <= hdr['rightLeft'] + 0.5
                      and hdr['rightRight'] <= hdr['tbRight'] + 0.5 and hdr['brandLeft'] >= hdr['tbLeft'] - 0.5,
                      '320px: clean header fits on one line without overlap/overflow', hdr)
                check(hdr['lockH'] >= 40, '320px: 잠금 button stays 40px+ tall', hdr['lockH'])
                p2.locator('.care-card[data-id="C20261229-AAAAAA"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.evaluate("() => { const s = document.querySelector('.sheet-body'); s.scrollTop = 0; }")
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
                  const ids = ['editKind', 'editName', 'editPhoneInput', 'editVisitDate', 'editVisitTime', 'editFollowUp', 'editMemo', 'editStatus', 'editOutcome'];
                  const items = ids.map(id => {
                    const el = document.getElementById(id);
                    const r = el.getBoundingClientRect();
                    return { id, left: r.left, right: r.right, width: r.width, scrollW: el.scrollWidth, clientW: el.clientWidth };
                  });
                  const body = sheet.querySelector('.sheet-body');
                  return { contentLeft, contentRight, sheetScrollW: sheet.scrollWidth, sheetClientW: sheet.clientWidth,
                           bodyScrollW: body.scrollWidth, bodyClientW: body.clientWidth,
                           items, docW: document.documentElement.scrollWidth, innerW: window.innerWidth };
                }""")
                check(fit['sheetScrollW'] <= fit['sheetClientW'] and fit['bodyScrollW'] <= fit['bodyClientW'] and fit['docW'] <= fit['innerW'],
                      'Low 3 [320px]: edit sheet has no horizontal overflow', fit)
                clipped = [i for i in fit['items']
                           if i['left'] < fit['contentLeft'] - 0.5 or i['right'] > fit['contentRight'] + 0.5
                           or i['scrollW'] > i['clientW'] + 1]
                check(not clipped, 'Low 3 [320px]: every edit field fits inside the sheet content box (no clipped phone/date inputs)', clipped)
                check(p2.locator('#editSheet #editActions, #editSheet #editSaveBtn, #editSheet #editCloseBtn').count() == 0,
                      '320px: edit sheet has no footer buttons (single grip + scrolling body only)')
                kind_fit = p2.evaluate("""() => { const el = document.getElementById('editKind'); const r = el.getBoundingClientRect(); return { sw: el.scrollWidth, cw: el.clientWidth, h: r.height, val: el.value }; }""")
                check(kind_fit['sw'] <= kind_fit['cw'] + 1 and kind_fit['h'] >= 43.5,
                      '320px: 구분(editKind) select fits without clipping and is 44px+ tall', kind_fit)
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
                p2.dispatch_event('#editFollowUp', 'change')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                p2.keyboard.press('Escape')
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
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editSheet', state='hidden')
                p2.wait_for_function("() => document.getElementById('todayFollowNotice').textContent.indexOf('오늘 후속 1건') >= 0")
                check('오늘 후속 1건' in p2.inner_text('#todayFollowNotice'),
                      'Low 1: due count drops immediately when a due follow-up is marked 등록', p2.inner_text('#todayFollowNotice'))

                # 오늘 방문을 취소로 저장 → 배지 2→1, 취소·노쇼 접기 3건으로 늘고,
                # 취소여도 도래 후속일(TODAY)이 있으면 오늘 후속 1건은 유지 (v18: outcome !== 등록)
                p2.locator('.care-card[data-id="C20261229-T40004"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.select_option('#editStatus', '취소')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                p2.keyboard.press('Escape')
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
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editSheet', state='hidden')
                p2.wait_for_selector('#todayFollowNotice', state='hidden')
                check(p2.is_hidden('#todayFollowNotice'), 'Low 1: notice hides when due follow-ups reach 0 (followUpAt cleared)', 'still visible')
                check(not errs, 'Low 1/Low 2: no uncaught page errors', errs)
            finally:
                c2.close()

        today_fold_notice_scenario()

        # ── 12-f. 자동 저장 편집 시트: 즉시 저장·600ms 디바운스·닫기 flush·저장 실패 재시도 (390px · 320px) ──
        def autosave_edit_scenario(width, height, tag):
            fixture = [row(id='C20261229-DG0001', visitDate=TODAY, visitTime='11:00', name='윤도현', phone='01000000031',
                           kind='체험', source='당근', memo='첫 방문', status='예정', outcome='미정', version=1)]
            c2, p2, be, errs = new_care_page(width, height, fixture)
            try:
                dom = p2.evaluate("""() => ({
                  save: document.querySelectorAll('#editSaveBtn').length,
                  close: document.querySelectorAll('#editCloseBtn').length,
                  actions: document.querySelectorAll('#editActions').length,
                  discard: document.querySelectorAll('#editDiscardBar').length,
                  deleteBtn: document.querySelectorAll('#editDeleteBtn, #editConfirm').length
                })""")
                check(all(v == 0 for v in dom.values()),
                      'automation [%s]: no 저장/닫기/삭제/discard-bar controls anywhere' % tag, dom)

                # 1) 메모 입력 직후(100ms) 닫기(Esc) → 600ms 디바운스를 기다리지 않고 즉시 flush 저장 후 닫힘
                p2.locator('.care-card[data-id="C20261229-DG0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.fill('#editMemo', '어깨 조심')
                p2.wait_for_timeout(100)
                before = len(be.calls)
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editSheet', state='hidden')
                flushes = [c for c in be.calls[before:] if c.get('action') == 'save_care']
                fb = flushes[0]['body'] if flushes else {}
                check(len(flushes) == 1 and fb.get('memo') == '어깨 조심' and fb.get('version') == 1,
                      'auto-save [%s]: closing 100ms after memo input flushes the pending debounce immediately' % tag, fb)
                cur = next(r for r in be.rows if r['id'] == 'C20261229-DG0001')
                check(cur['memo'] == '어깨 조심' and cur['version'] == 2,
                      'auto-save [%s]: flushed memo is saved on the row before the sheet closes' % tag, cur)

                # 2) 빠른 선택 칩 → 즉시 저장 + 저장됨 ✓, 바깥 어두운 배경 탭 → 닫힘
                p2.locator('.care-card[data-id="C20261229-DG0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                before = len(be.calls)
                p2.click('#editQuick .sq[data-sq="등록"]')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                saves = [c for c in be.calls[before:] if c.get('action') == 'save_care']
                sb = saves[0]['body'] if saves else {}
                check(len(saves) == 1 and sb.get('outcome') == '등록' and sb.get('status') == '방문' and sb.get('version') == 2,
                      'auto-save [%s]: quick chip change saves immediately with latest version 2' % tag, sb)
                check(p2.inner_text('#editAutoStatus') == '저장됨 ✓', 'auto-save [%s]: badge reads 저장됨 ✓' % tag, p2.inner_text('#editAutoStatus'))
                check(p2.is_visible('#editSheet'), 'auto-save [%s]: sheet stays open after auto-save' % tag)
                p2.mouse.click(5, 5)  # 바깥 어두운 배경
                p2.wait_for_selector('#editSheet', state='hidden')
                check(not p2.is_visible('#editSheet'), 'auto-save [%s]: backdrop tap closes the sheet' % tag)

                # 3) 구분 변경(체험 → 잠재고객) 즉시 저장 + 카드 배지 즉시 '잠재고객'
                p2.locator('.care-card[data-id="C20261229-DG0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                before = len(be.calls)
                p2.select_option('#editKind', '리드')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                ksaves = [c for c in be.calls[before:] if c.get('action') == 'save_care']
                kb = ksaves[0]['body'] if ksaves else {}
                check(len(ksaves) == 1 and kb.get('kind') == '리드' and kb.get('version') == 3,
                      'auto-save [%s]: kind change to 잠재고객 sends stored value 리드 immediately' % tag, kb)
                card = p2.locator('.care-card[data-id="C20261229-DG0001"]')
                check(card.locator('.badge.kind-리드').count() == 1 and card.locator('.badge.kind-리드').inner_text() == '잠재고객',
                      'auto-save [%s]: card badge immediately shows 잠재고객 (class kind-리드 kept)' % tag,
                      card.locator('.name-row').inner_text())
                check('리드' not in card.inner_text(), 'auto-save [%s]: card text shows 잠재고객, not 리드' % tag, card.inner_text())
                sub = p2.inner_text('#editSheetSub')
                check('잠재고객' in sub and '리드' not in sub, 'auto-save [%s]: edit sheet subtitle shows 잠재고객' % tag, sub)
                if width == 390:
                    p2.evaluate("() => { document.querySelector('.sheet-body').scrollTop = 0; }")
                    p2.wait_for_timeout(120)
                    shot_path = os.path.join(SHOT_DIR, 'care_edit_kind_390.png')
                    p2.screenshot(path=shot_path, full_page=False)
                    print('       saved ' + shot_path)
                # 다음 변경(드랍인)도 최신 version(4)으로 이어짐 — 연속 수정 409 없음
                p2.select_option('#editKind', '드랍인')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓' && !window.__DOT_CARE.snapshot().editSaving")
                ksaves2 = [c for c in be.calls[before:] if c.get('action') == 'save_care']
                check(len(ksaves2) == 2 and ksaves2[1]['body'].get('kind') == '드랍인' and ksaves2[1]['body'].get('version') == 4,
                      'auto-save [%s]: second kind change queues serially against version 4 (no 409)' % tag,
                      [c['body'] for c in ksaves2])
                check(card.locator('.badge.kind-드랍인').count() == 1 and card.locator('.badge.kind-드랍인').inner_text() == '드랍인',
                      'auto-save [%s]: card badge switches to 드랍인 immediately' % tag)

                # 4) 저장 실패(500) → 시트 유지 + 재시도 안내, 배지 클릭으로 재전송 성공
                be.fail_next_save = True
                before = len(be.calls)
                p2.select_option('#editOutcome', '보류')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장 실패 · 다시 시도'")
                check(p2.is_visible('#editSheet'), 'auto-save [%s]: sheet stays open when save fails (500)' % tag)
                check('is-error' in (p2.get_attribute('#editAutoStatus', 'class') or ''),
                      'auto-save [%s]: retryable badge shows 저장 실패 · 다시 시도' % tag, p2.inner_text('#editAutoStatus'))
                row_mid = next(r for r in be.rows if r['id'] == 'C20261229-DG0001')
                check(row_mid['outcome'] == '등록', 'auto-save [%s]: failed save leaves the row unchanged on the server' % tag, row_mid['outcome'])
                before_retry = len([c for c in be.calls if c.get('action') == 'save_care'])
                p2.click('#editAutoStatus')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                retries = [c for c in be.calls if c.get('action') == 'save_care'][before_retry:]
                rb = retries[0]['body'] if retries else {}
                check(len(retries) == 1 and rb.get('outcome') == '보류' and rb.get('version') == 5,
                      'auto-save [%s]: tapping the retry badge resends the failed change with the same version' % tag, rb)
                row_after = next(r for r in be.rows if r['id'] == 'C20261229-DG0001')
                check(row_after['outcome'] == '보류' and row_after['kind'] == '드랍인', 'auto-save [%s]: retry saves outcome=보류 on the row' % tag, row_after)

                # 5) 이름을 비우면 서버 요청 없이 조용히 인라인 안내
                cnt_before = len([c for c in be.calls if c.get('action') == 'save_care'])
                p2.fill('#editName', '')
                p2.locator('#editName').blur()
                p2.wait_for_selector('#editMsg:not([hidden])')
                check('이름을 입력해 주세요' in p2.inner_text('#editMsg'), 'auto-save [%s]: empty name shows quiet inline notice' % tag, p2.inner_text('#editMsg'))
                check(len([c for c in be.calls if c.get('action') == 'save_care']) == cnt_before,
                      'auto-save [%s]: invalid name sends no request to the server' % tag)
                check(p2.is_visible('#editSheet'), 'auto-save [%s]: sheet stays open while invalid' % tag)
                p2.fill('#editName', '윤도현')
                p2.locator('#editName').blur()
                page_errs = errs
                check(not page_errs, 'auto-save [%s]: no uncaught page errors' % tag, page_errs)

                # 6) 저장 실패 중 닫기 시도 → 닫히지 않고 재시도 안내 유지
                p2.fill('#editMemo', '닫기 실패 테스트')
                be.fail_next_save = True
                p2.keyboard.press('Escape')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장 실패 · 다시 시도'")
                check(p2.is_visible('#editSheet'), 'auto-save [%s]: close is blocked when the flush save fails' % tag)
                p2.click('#editAutoStatus')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                check(next(r for r in be.rows if r['id'] == 'C20261229-DG0001')['memo'] == '닫기 실패 테스트',
                      'auto-save [%s]: retry after failed close saves the memo' % tag)
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editSheet', state='hidden')
                check(not p2.is_visible('#editSheet'), 'auto-save [%s]: Esc closes once everything is saved' % tag)
            finally:
                c2.close()

        autosave_edit_scenario(390, 844, '390px')
        autosave_edit_scenario(320, 568, '320px')

        # ── 12-f2. 스와이프 다운 닫기 (고정 머리 손잡이·제목에서만) — 100px 이상 또는 빠른 플릭(30px+·0.5px/ms+) ──
        def swipe_close_scenario(width, height, tag):
            fixture = [row(id='C20261229-SW0001', visitDate=TODAY, visitTime='11:00', name='윤도현', phone='01000000031',
                           kind='체험', source='당근', memo='첫 방문', status='예정', outcome='미정', version=1)]
            c2, p2, be, errs = new_care_page(width, height, fixture)
            try:
                def swipe_down(sel, dist, steps=6, step_ms=12):
                    box = p2.locator(sel).bounding_box()
                    x = box['x'] + box['width'] / 2
                    y = box['y'] + box['height'] / 2
                    p2.mouse.move(x, y)
                    p2.mouse.down()
                    for i in range(1, steps + 1):
                        p2.mouse.move(x, y + dist * i / float(steps))
                        if step_ms:
                            p2.wait_for_timeout(step_ms)
                    p2.mouse.up()

                p2.locator('.care-card[data-id="C20261229-SW0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                # 30px 느린 드래그 — 거리(100px)·속도(0.5px/ms) 모두 미만 → 시트 유지
                swipe_down('.sheet-grip', 30, steps=6, step_ms=25)
                p2.wait_for_timeout(220)
                check(p2.is_visible('#editSheet'), 'swipe [%s]: small slow drag (30px) does not close the sheet' % tag)
                # 60px 느린 드래그 — 100px 미만이고 느려서(플릭 아님) → 유지
                swipe_down('.sheet-grip', 60, steps=10, step_ms=35)
                p2.wait_for_timeout(240)
                check(p2.is_visible('#editSheet'), 'swipe [%s]: slow 60px drag stays open (needs 100px or a fast flick)' % tag)
                # 고정된 제목 머리(.sheet-head)에서 빠른 플릭 — 40px 이상·0.5px/ms 이상 → 닫힘
                before = len(be.calls)
                swipe_down('.sheet-head', 44, steps=2, step_ms=0)
                p2.wait_for_selector('#editSheet', state='hidden')
                check(not p2.is_visible('#editSheet'), 'swipe [%s]: fast downward flick (~44px) on the fixed title header closes the sheet (velocity >= 0.5px/ms)' % tag)
                check(len([c for c in be.calls[before:] if c.get('action') == 'save_care']) == 0,
                      'swipe [%s]: clean sheet closes by swipe with no save request' % tag)

                # H4: 본문(.sheet-body)이 넘치지 않으면 본문에서도 끌어 닫기 · 넘치면(320px) 본문 스크롤 우선
                p2.locator('.care-card[data-id="C20261229-SW0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.wait_for_timeout(80)
                p2.evaluate("() => { document.querySelector('.sheet-body').scrollTop = 0; }")
                overflow_state = p2.evaluate("""() => { const b = document.querySelector('.sheet-body'); return { overflows: b.scrollHeight > b.clientHeight + 1, noScroll: b.classList.contains('no-scroll'), touch: getComputedStyle(b).touchAction }; }""")
                bbox = p2.locator('.sheet-body').bounding_box()
                bx = bbox['x'] + bbox['width'] / 2
                by = bbox['y'] + min(140, bbox['height'] / 2)
                p2.mouse.move(bx, by)
                p2.mouse.down()
                for i in range(1, 7):
                    p2.mouse.move(bx, by + 130 * i / 6.0)
                    p2.wait_for_timeout(8)
                p2.mouse.up()
                p2.wait_for_timeout(300)
                body_drag = p2.evaluate("() => ({ vis: !document.getElementById('editSheet').hidden, tf: document.getElementById('editSheet').style.transform || '' })")
                if overflow_state['overflows']:
                    check(overflow_state['noScroll'] is False and overflow_state['touch'] == 'auto' and body_drag['vis'] and body_drag['tf'] in ('', 'translate(-50%, 0px)', 'translate(-50%, 0)'),
                          'H4 [%s]: when the sheet body overflows, dragging inside it scrolls instead of dragging/closing the sheet' % tag, [overflow_state, body_drag])
                else:
                    check(overflow_state['noScroll'] is True and overflow_state['touch'] == 'none' and (body_drag['vis'] is False),
                          'H4 [%s]: when the sheet body does not overflow, dragging it down closes the sheet (touch-action none + body drag)' % tag, [overflow_state, body_drag])
                    # 다시 열어 스와이프 테스트 계속
                    p2.locator('.care-card[data-id="C20261229-SW0001"] .card-open').click()
                    p2.wait_for_selector('#editSheet:not([hidden])')
                    p2.wait_for_timeout(80)

                # 110px 느린 드래그(손잡이) — 100px 이상이면 느려도 닫힘
                swipe_down('.sheet-grip', 110, steps=10, step_ms=35)
                p2.wait_for_selector('#editSheet', state='hidden')
                check(not p2.is_visible('#editSheet'), 'swipe [%s]: slow drag of 110px (>= 100px) closes the sheet' % tag)

                # 메모 입력 직후(디바운스 대기 중) 고정 머리에서 스와이프 다운 → 즉시 flush 저장 후 닫힘
                p2.locator('.care-card[data-id="C20261229-SW0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.fill('#editMemo', '스와이프 저장')
                p2.wait_for_timeout(80)
                before = len(be.calls)
                swipe_down('.sheet-head', 44, steps=2, step_ms=0)
                p2.wait_for_selector('#editSheet', state='hidden')
                sw_saves = [c for c in be.calls[before:] if c.get('action') == 'save_care']
                swb = sw_saves[0]['body'] if sw_saves else {}
                check(len(sw_saves) == 1 and swb.get('memo') == '스와이프 저장' and swb.get('version') == 1,
                      'swipe [%s]: swiping down from the fixed title header flushes the pending memo save before closing' % tag, swb)
                check(next(r for r in be.rows if r['id'] == 'C20261229-SW0001')['memo'] == '스와이프 저장',
                      'swipe [%s]: flushed memo is stored on the row' % tag)

                # flush 저장이 실패하면 시트를 닫지 않고 재시도·저장 안 하고 닫기 출구를 보여 준다
                p2.locator('.care-card[data-id="C20261229-SW0001"] .card-open').click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                be.fail_next_save = True
                p2.select_option('#editStatus', '방문')  # 즉시 자동 저장 → 500
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장 실패 · 다시 시도'")
                be.fail_next_save = True
                swipe_down('.sheet-grip', 110, steps=10, step_ms=35)  # 닫기 flush 재시도도 실패
                p2.wait_for_timeout(250)
                check(p2.is_visible('#editSheet'), 'swipe [%s]: sheet stays open when the swipe flush save fails' % tag)
                check(p2.inner_text('#editAutoStatus') == '저장 실패 · 다시 시도',
                      'swipe [%s]: retryable badge stays visible after a failed swipe flush' % tag, p2.inner_text('#editAutoStatus'))
                check(p2.is_visible('#editCloseBar') and '저장 안 하고 닫기' in p2.inner_text('#editCloseBar'),
                      'H1 [%s]: after a failed swipe-flush close the exit bar shows 저장 안 하고 닫기' % tag, p2.inner_text('#editCloseBar'))
                p2.click('#editCloseRetryBtn')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                check(p2.is_hidden('#editCloseBar'), 'H1 [%s]: a successful retry hides the exit bar again' % tag)
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editSheet', state='hidden')
                check(next(r for r in be.rows if r['id'] == 'C20261229-SW0001')['status'] == '방문',
                      'swipe [%s]: retry saves the pending status change' % tag)
                check(not errs, 'swipe [%s]: no uncaught page errors' % tag, errs)
            finally:
                c2.close()

        swipe_close_scenario(390, 844, '390px')
        swipe_close_scenario(320, 568, '320px')

        # ── 12-f3. H1(작은 × · 저장 안 하고 닫기 출구) · M2(포커스 트랩/복원) · M1(pagehide·hidden keepalive flush) ──
        def close_exit_scenario(width, height, tag):
            fixture = [row(id='C20261229-EX0001', visitDate=TODAY, visitTime='11:00', name='윤도현', phone='01000000031',
                           kind='체험', source='당근', memo='첫 방문', status='예정', outcome='미정', version=1)]
            c2, p2, be, errs = new_care_page(width, height, fixture)
            try:
                card_open = p2.locator('.care-card[data-id="C20261229-EX0001"] .card-open')
                # × 버튼: 변경 없으면 바로 닫힘 + 포커스 복귀 (M2)
                card_open.click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                check(p2.evaluate("() => document.getElementById('editSheet').contains(document.activeElement)") is True,
                      'M2 [%s]: opening the edit sheet moves focus into the dialog' % tag)
                check(p2.is_hidden('#editCloseBar'), 'H1 [%s]: exit bar hidden while nothing is blocked' % tag)
                p2.click('#editCloseX')
                p2.wait_for_selector('#editSheet', state='hidden')
                check(p2.evaluate("() => !!(document.activeElement && document.activeElement.classList.contains('card-open'))"),
                      'M2 [%s]: closing the sheet restores focus to the card button that opened it' % tag)
                # Tab / Shift+Tab 포커스 트랩 (M2)
                card_open.click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.evaluate("() => document.getElementById('editCloseX').focus()")
                seq_forward = []
                for _ in range(3):
                    p2.keyboard.press('Tab')
                    seq_forward.append(p2.evaluate("() => ({ inSheet: document.getElementById('editSheet').contains(document.activeElement), id: document.activeElement.id })"))
                p2.evaluate("() => document.getElementById('editCloseX').focus()")
                p2.keyboard.press('Shift+Tab')
                back = p2.evaluate("() => ({ inSheet: document.getElementById('editSheet').contains(document.activeElement), id: document.activeElement.id })")
                check(all(x['inSheet'] for x in seq_forward) and back['inSheet'],
                      'M2 [%s]: Tab / Shift+Tab focus stays trapped inside the aria-modal edit sheet' % tag, [seq_forward, back])
                first_last = p2.evaluate("""() => { const sheet = document.getElementById('editSheet');
                    const nodes = [...sheet.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(n => !n.disabled && !n.hidden && n.getClientRects().length);
                    return { first: nodes[0].id, last: nodes[nodes.length - 1].id }; }""")
                p2.evaluate("(id) => document.getElementById(id).focus()", first_last['first'])
                p2.keyboard.press('Shift+Tab')
                wrapped = p2.evaluate("() => document.activeElement.id")
                check(wrapped == first_last['last'], 'M2 [%s]: Shift+Tab on the first control wraps to the last control inside the sheet' % tag, [wrapped, first_last])
                p2.evaluate("(id) => document.getElementById(id).focus()", first_last['last'])
                p2.keyboard.press('Tab')
                wrapped2 = p2.evaluate("() => document.activeElement.id")
                check(wrapped2 == first_last['first'], 'M2 [%s]: Tab on the last control wraps back to the first control' % tag, [wrapped2, first_last])

                # H1: 이름을 비워 두고 닫기 시도(×) → 시트가 갇히지 않고 '저장 안 하고 닫기' 출구를 보여 준다
                p2.fill('#editName', '')
                p2.locator('#editName').blur()
                p2.wait_for_selector('#editMsg:not([hidden])')
                p2.click('#editCloseX')
                p2.wait_for_selector('#editCloseBar:not([hidden])')
                bar = p2.evaluate("""() => ({ text: document.getElementById('editCloseBar').innerText, retryHidden: document.getElementById('editCloseRetryBtn').hidden,
                    anyway: document.getElementById('editCloseAnywayBtn').textContent.trim(), keep: document.getElementById('editCloseKeepBtn').textContent.trim() })""")
                check('저장 안 하고 닫기' in bar['text'] and bar['anyway'] == '저장 안 하고 닫기' and bar['keep'] == '계속 편집' and bar['retryHidden'] is True,
                      'H1 [%s]: invalid-sheet close attempt is not a trap — inline bar offers 저장 안 하고 닫기 + 계속 편집 (no retry)' % tag, bar)
                check(p2.is_visible('#editSheet'), 'H1 [%s]: sheet stays open (with exit) when name is empty' % tag)
                p2.click('#editCloseKeepBtn')
                check(p2.is_hidden('#editCloseBar') and p2.is_visible('#editSheet'), 'H1 [%s]: 계속 편집 dismisses the exit bar and keeps editing' % tag)
                before = len(be.calls)
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editCloseBar:not([hidden])')
                p2.click('#editCloseAnywayBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                check(not p2.is_visible('#editSheet'), 'H1 [%s]: 저장 안 하고 닫기 always exits the sheet' % tag)
                check(len([c for c in be.calls[before:] if c.get('action') == 'save_care']) == 0,
                      'H1 [%s]: 저장 안 하고 닫기 discards the invalid edit with no save request' % tag, be.calls[before:])
                check(next(r for r in be.rows if r['id'] == 'C20261229-EX0001')['name'] == '윤도현',
                      'H1 [%s]: server row is unchanged after discarding' % tag)

                # H1: 저장 실패(500)로 닫힘이 막혔을 때도 출구 — 바깥(백드롭) 탭 → bar → 저장 안 하고 닫기로 탈출
                card_open.click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.fill('#editMemo', '닫힘 막힘 테스트')
                be.fail_next_save = True
                p2.mouse.click(5, 5)
                p2.wait_for_selector('#editCloseBar:not([hidden])')
                sbar = p2.evaluate("() => ({ text: document.getElementById('editCloseBar').innerText, retryHidden: document.getElementById('editCloseRetryBtn').hidden })")
                check('저장 안 하고 닫기' in sbar['text'] and sbar['retryHidden'] is False and '다시 시도' in sbar['text'],
                      'H1 [%s]: failed save on close shows 저장 안 하고 닫기 + 다시 시도 (not trapped)' % tag, sbar)
                p2.click('#editCloseAnywayBtn')
                p2.wait_for_selector('#editSheet', state='hidden')
                check(not p2.is_visible('#editSheet') and next(r for r in be.rows if r['id'] == 'C20261229-EX0001')['memo'] == '첫 방문',
                      'H1 [%s]: 저장 안 하고 닫기 after a failed save closes without changing the server row' % tag)

                # M1: 페이지 숨김(hidden) 순간 대기 중 메모를 keepalive 로 즉시 전송
                card_open.click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.wait_for_timeout(60)
                p2.evaluate("""() => { window.__origFetch = window.fetch; window.__ka = [];
                    window.fetch = function (u, opts) { if (String(u).indexOf('/api/care') >= 0 && opts && opts.method === 'POST') { try { window.__ka.push({ keepalive: opts.keepalive === true, body: opts.body }); } catch (e) {} } return window.__origFetch.apply(this, arguments); }; }""")
                p2.fill('#editMemo', '숨김 순간 저장')
                p2.wait_for_timeout(80)
                before = len(be.calls)
                p2.evaluate("""() => { try { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); } catch (e) {}
                    document.dispatchEvent(new Event('visibilitychange')); }""")
                p2.wait_for_timeout(250)
                vis_saves = [c for c in be.calls[before:] if c.get('action') == 'save_care']
                ka = p2.evaluate("() => window.__ka || []")
                check(len(vis_saves) == 1 and vis_saves[0]['body'].get('memo') == '숨김 순간 저장',
                      'M1 [%s]: visibilitychange → hidden flushes the pending debounce immediately' % tag, vis_saves)
                check(any(k['keepalive'] for k in ka), 'M1 [%s]: the hidden flush is sent with fetch keepalive:true' % tag, ka)
                p2.evaluate("() => { try { delete document.visibilityState; } catch (e) {} document.dispatchEvent(new Event('visibilitychange')); }")
                p2.wait_for_function("() => { const s = window.__DOT_CARE.snapshot(); return !s.editSaving && !s.editTimer; }")
                p2.keyboard.press('Escape')
                p2.wait_for_selector('#editSheet', state='hidden')
                check(next(r for r in be.rows if r['id'] == 'C20261229-EX0001')['memo'] == '숨김 순간 저장',
                      'M1 [%s]: the hidden flush actually saves the memo on the server row' % tag)

                # M1: pagehide 도 같은 flush (대기 중 메모)
                card_open.click()
                p2.wait_for_selector('#editSheet:not([hidden])')
                p2.wait_for_timeout(60)
                p2.evaluate("() => { window.__ka = []; }")
                p2.fill('#editMemo', '페이지 숨김 저장')
                p2.wait_for_timeout(80)
                before = len(be.calls)
                p2.evaluate("() => window.dispatchEvent(new Event('pagehide'))")
                p2.wait_for_timeout(250)
                ph_saves = [c for c in be.calls[before:] if c.get('action') == 'save_care']
                ka2 = p2.evaluate("() => window.__ka || []")
                check(len(ph_saves) == 1 and ph_saves[0]['body'].get('memo') == '페이지 숨김 저장' and any(k['keepalive'] for k in ka2),
                      'M1 [%s]: pagehide flushes the pending memo with fetch keepalive:true' % tag, [ph_saves, ka2])
                check(not errs, 'H1/M1/M2 [%s]: no uncaught page errors' % tag, errs)
            finally:
                c2.close()

        close_exit_scenario(390, 844, '390px')
        close_exit_scenario(1280, 800, '1280px PC')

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
                before = len(be.calls)
                p2.click('#editQuick .sq[data-sq="보류"]')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                p2.keyboard.press('Escape')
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
                p2.evaluate("() => { const s = document.querySelector('.sheet-body'); s.scrollTop = 0; }")
                p2.wait_for_timeout(120)
                shot_path2 = os.path.join(SHOT_DIR, 'care_edit_clean_390.png')
                p2.screenshot(path=shot_path2, full_page=False)
                print('       saved ' + shot_path2)

                # 등록 거절 + 후속 연락일 오늘 저장 → 접힘에서 빠져 위쪽 메인으로 (도래 후속일 있는 등록 거절은 접지 않는다)
                before = len(be.calls)
                p2.fill('#editFollowUp', TODAY)
                p2.dispatch_event('#editFollowUp', 'change')
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                p2.keyboard.press('Escape')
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
                before = len(be.calls)
                p2.click('#editQuick .sq[data-sq="등록 거절"]')
                check(p2.input_value('#editOutcome') == '등록 거절' and p2.input_value('#editStatus') == '방문',
                      'v18 quick chip 등록 거절 sets status=방문 / outcome=등록 거절', [p2.input_value('#editStatus'), p2.input_value('#editOutcome')])
                p2.wait_for_function("() => window.__DOT_CARE.snapshot().editStatus === '저장됨 ✓'")
                p2.keyboard.press('Escape')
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

        # ── 13. 2027-01-01 care 수정: H1 세대 가드 · M4 keepalive · 노쇼+등록 거절 다중선택 · 컴팩트 한 화면 ──
        fixture_j = [
            row(id='C20261229-JN0001', visitDate=TODAY, visitTime='10:00', name='박민지', phone='01000000071',
                kind='체험', source='당근', memo='첫 방문', status='예정', outcome='미정', version=1),
            row(id='C20261229-JN0002', visitDate=TODAY, visitTime='11:00', name='이준호', phone='01000000072',
                kind='체험', source='인스타', memo='두 번째 사람', status='예정', outcome='미정', version=1),
        ]
        cJ, pJ, beJ, errsJ = new_care_page(390, 844, fixture_j)
        try:
            # H1: 이전 카드의 늦은 저장 응답이 새로 연 카드를 덮지 않는다
            beJ.hold_next_save = True
            pJ.locator('.care-card[data-id="C20261229-JN0001"] .card-open').click()
            pJ.wait_for_selector('#editSheet:not([hidden])')
            pJ.select_option('#editStatus', '방문')  # 즉시 자동 저장 → POST held
            pJ.wait_for_timeout(120)
            check(beJ.held_save is not None, 'H1 setup: first card save_care request is held in flight')
            held = beJ.held_save
            beJ.held_save = None
            # 시트를 강제로 내리고 다른 카드를 연다 (새 세대 editGen++)
            pJ.evaluate("() => { document.getElementById('editSheet').hidden = true; document.getElementById('sheetBackdrop').hidden = true; document.body.classList.remove('sheet-open'); }")
            pJ.locator('.care-card[data-id="C20261229-JN0002"] .card-open').click()
            pJ.wait_for_selector('#editSheet:not([hidden])')
            check(pJ.input_value('#editName') == '이준호', 'H1 setup: second card (이준호) is open', pJ.input_value('#editName'))
            # 이제 붙잡아 둔 1번 카드 응답을 뒤늦게 도착시킨다
            status, data = beJ.handle('POST', held['url'], held['post'])
            held['route'].fulfill(status=status, content_type='application/json; charset=utf-8',
                                  headers={'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow'},
                                  body=json.dumps(data, ensure_ascii=False))
            pJ.wait_for_timeout(250)
            h1 = pJ.evaluate("""() => ({sheetHidden: document.getElementById('editSheet').hidden, name: document.getElementById('editName').value,
                statusVal: document.getElementById('editStatus').value, origName: document.getElementById('editSheetTitle').textContent})""")
            check(h1['sheetHidden'] is False and h1['name'] == '이준호' and h1['statusVal'] == '예정' and h1['origName'] == '이준호',
                  'H1: stale save response from previous card updates the list row only — never overwrites the currently open card', h1)
            check(next(r for r in beJ.rows if r['id'] == 'C20261229-JN0001')['status'] == '방문',
                  'H1: stale response still updated the previous row in the list (박민지 방문)', [r['status'] for r in beJ.rows])
            pJ.keyboard.press('Escape'); pJ.wait_for_timeout(150)

            # 노쇼 + 등록 거절 다중선택 (박민지 사례: status 노쇼 · outcome 등록 거절)
            pJ.locator('.care-card[data-id="C20261229-JN0001"] .card-open').click()
            pJ.wait_for_selector('#editSheet:not([hidden])')
            pJ.click('#editQuick .sq[data-sq="노쇼"]')
            pJ.click('#editQuick .sq[data-sq="등록 거절"]')
            ms = pJ.evaluate("""() => ({status: document.getElementById('editStatus').value, outcome: document.getElementById('editOutcome').value,
                on: [...document.querySelectorAll('#editQuick .sq.is-on')].map(b => b.getAttribute('data-sq')),
                pressed: [...document.querySelectorAll('#editQuick .sq')].map(b => b.getAttribute('aria-pressed'))})""")
            check(ms['status'] == '노쇼' and ms['outcome'] == '등록 거절' and set(ms['on']) == {'노쇼', '등록 거절'} and sum(1 for v in ms['pressed'] if v == 'true') == 2,
                  'care quick-select allows 노쇼 + 등록 거절 multi-select together', ms)
            wait_edit_idle(pJ)
            saved_ms_all = [c['body'] for c in beJ.calls if c['action'] == 'save_care' and c['body'].get('id') == 'C20261229-JN0001']
            row_ms = next(r for r in beJ.rows if r['id'] == 'C20261229-JN0001')
            check(row_ms['status'] == '노쇼' and row_ms['outcome'] == '등록 거절' and any(b.get('outcome') == '등록 거절' for b in saved_ms_all) and any(b.get('status') == '노쇼' for b in saved_ms_all),
                  'care backend accepts status=노쇼 + outcome=등록 거절 together and saves both', (saved_ms_all, row_ms['status'], row_ms['outcome']))
            # 컴팩트 한 화면(390×844) — 시트 본문 세로 스크롤 없음 · 가로 넘침 없음
            comp = pJ.evaluate("""() => { const b = document.querySelector('.sheet-body'); const s = document.getElementById('editSheet'); const r = s.getBoundingClientRect(); return {sw: document.documentElement.scrollWidth, iw: window.innerWidth, bodyScrollH: b.scrollHeight, bodyClientH: b.clientHeight, sheetTop: r.top, sheetBottom: r.bottom, vh: window.innerHeight, cols: document.querySelectorAll('.field-grid').length}; }""")
            check(comp['bodyScrollH'] <= comp['bodyClientH'] + 1 and comp['sw'] <= comp['iw'] and comp['sheetTop'] >= 0 and comp['sheetBottom'] <= comp['vh'] + 1 and comp['cols'] >= 2,
                  'care compact sheet (390×844): fits on one screen with no vertical scroll and no horizontal overflow', comp)
            # 스크린샷 저장
            pJ.wait_for_timeout(300)
            shot_care = os.path.abspath(os.path.join(ROOT, '..', '..', 'downloads', 'verify_jan01_care_sheet_390.png'))
            pJ.screenshot(path=shot_care, full_page=False)
            # M4: 페이지가 숨겨지는 순간 대기 중(디바운스) 입력도 keepalive 로 즉시 전송
            pJ.evaluate("""() => { const of = window.fetch; window.__kaCount = 0; window.fetch = function (u, o) { if (o && o.keepalive) window.__kaCount += 1; return of.apply(this, arguments); }; }""")
            before_m4 = len(beJ.calls)
            pJ.fill('#editMemo', '페이지 숨김 직전 메모')
            pJ.wait_for_timeout(60)  # 아직 600ms 디바운스 전
            pJ.evaluate("() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }")
            pJ.wait_for_timeout(350)
            ka = pJ.evaluate("() => window.__kaCount")
            memo_saves = [c for c in beJ.calls[before_m4:] if c['action'] == 'save_care' and c['body'].get('memo') == '페이지 숨김 직전 메모']
            check(ka >= 1 and len(memo_saves) == 1 and next(r for r in beJ.rows if r['id'] == 'C20261229-JN0001')['memo'] == '페이지 숨김 직전 메모',
                  'M4: visibilitychange hidden flushes pending debounced edit immediately with keepalive fetch', (ka, len(memo_saves)))
            # 복귀 시 version 충돌 없이 계속 편집 가능
            pJ.evaluate("() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }")
            pJ.wait_for_timeout(200)
            check(pJ.is_hidden('#editConflictBox'), 'M4: next edit after keepalive save does not hit a 409 conflict box')
            check(not errsJ, 'jan01 care fixes: no uncaught page errors', errsJ)
        finally:
            cJ.close()

        # ── 14. PR #91: L1(잘못된 값 직후 × 첫 탭) · H4(iOS 스크롤 잠금·본문 끌기·pointercancel) · M4(저장 중 keepalive version+1) ──
        def chk(name, cond, detail=''): check(cond, name, detail)
        # L1: 잘못된 값 입력 '직후' 한 번만 눌러도 × 가 먹힌다 (오류 문구·배지가 나타나며 시트가 움직여 첫 탭이 사라지던 버그)
        c11, p11, be11, errs11 = new_care_page(390, 844, [row(id='C20261229-L10001', visitDate=TODAY, visitTime='11:00', name='윤도현', phone='01000000031',
                                                               kind='체험', source='당근', memo='첫 방문', status='예정', outcome='미정', version=1)])
        try:
            p11.locator('.care-card[data-id="C20261229-L10001"] .card-open').click()
            p11.wait_for_selector('#editSheet:not([hidden])')
            p11.wait_for_timeout(80)
            p11.fill('#editName', '')
            p11.click('#editCloseX')  # 곧바로 한 번만
            p11.wait_for_timeout(150)
            l1a = p11.evaluate("""() => ({ open: !document.getElementById('editSheet').hidden, bar: !document.getElementById('editCloseBar').hidden,
                barText: document.getElementById('editCloseBarMsg').textContent, msg: document.getElementById('editMsg').textContent })""")
            chk('L1: first tap on × right after invalid input works — the exit bar shows on the first tap (not ignored)',
                  l1a['open'] and l1a['bar'] and '이름' in l1a['barText'] and '이름' in l1a['msg'], l1a)
            # 잘못된 전화번호로도 같은 흐름 (이름은 원래대로 돌려 놓고)
            p11.click('#editCloseKeepBtn'); p11.wait_for_timeout(80)
            p11.fill('#editName', '윤도현')
            p11.fill('#editPhoneInput', '123')
            p11.click('#editCloseX')
            p11.wait_for_timeout(150)
            l1b = p11.evaluate("() => ({ bar: !document.getElementById('editCloseBar').hidden, text: document.getElementById('editCloseBarMsg').textContent })")
            chk('L1: first tap on × right after an invalid phone also opens the exit bar immediately', l1b['bar'] and '휴대폰' in l1b['text'], l1b)
            p11.click('#editCloseAnywayBtn')
            p11.wait_for_selector('#editSheet', state='hidden')
            chk('L1: 저장 안 하고 닫기 still exits without saving invalid input', not p11.is_visible('#editSheet') and next(r for r in be11.rows if r['id'] == 'C20261229-L10001')['name'] == '윤도현')
            chk('L1: no uncaught page errors', not errs11, errs11)
        finally:
            c11.close()

        # H4: 시트가 열린 동안 body 를 position:fixed + top:-scrollY 로 잠그고, 닫으면 원래 스크롤 위치로 복원
        long_fixture = [row(id='C20261229-H4000%d' % i, visitDate=TODAY, visitTime='%02d:00' % (9 + i), name='김민수',
                            phone='0100000010%d' % i, kind='체험', source='당근', memo='메모 %d' % i, status='예정', outcome='미정', version=1)
                        for i in range(1, 7)]
        c12, p12, be12, errs12 = new_care_page(390, 700, long_fixture)
        try:
            p12.wait_for_timeout(100)
            p12.evaluate("() => window.scrollTo(0, 180)")
            p12.wait_for_timeout(80)
            y_before = p12.evaluate("() => window.pageYOffset")
            p12.evaluate("() => document.querySelector('.care-card .card-open').click()")  # Playwright 스크롤 없이 카드 열기
            p12.wait_for_selector('#editSheet:not([hidden])')
            p12.wait_for_timeout(100)
            h4_open = p12.evaluate("""() => { const cs = getComputedStyle(document.body); return { cls: document.body.classList.contains('sheet-open'),
                pos: cs.position, top: document.body.style.top, width: cs.width, y: window.pageYOffset }; }""")
            chk('H4: opening the sheet locks body with position:fixed + top:-scrollY (true iOS scroll lock)',
                  h4_open['cls'] and h4_open['pos'] == 'fixed' and h4_open['top'] == ('-%dpx' % y_before) and y_before >= 100, [y_before, h4_open])
            p12.click('#editCloseX')
            p12.wait_for_selector('#editSheet', state='hidden')
            p12.wait_for_timeout(150)
            h4_closed = p12.evaluate("""() => { const cs = getComputedStyle(document.body); return { cls: document.body.classList.contains('sheet-open'), pos: cs.position,
                top: document.body.style.top, y: window.pageYOffset }; }""")
            chk('H4: closing the sheet removes the lock and restores the previous scroll position',
                  (not h4_closed['cls']) and h4_closed['pos'] != 'fixed' and h4_closed['top'] == '' and abs(h4_closed['y'] - y_before) <= 2, [y_before, h4_closed])

            # pointercancel — 끌던 시트 transform 을 원래대로 되돌리고 시트는 열린 채로 둔다
            p12.locator('.care-card .card-open').first.click()
            p12.wait_for_selector('#editSheet:not([hidden])')
            p12.wait_for_timeout(120)
            p12.evaluate("""() => {
                const grip = document.querySelector('#editSheet .sheet-grip');
                const r = grip.getBoundingClientRect();
                const mk = (type, y) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 77, pointerType: 'touch', clientX: r.left + r.width / 2, clientY: y });
                grip.dispatchEvent(mk('pointerdown', r.top + 10));
                window.dispatchEvent(mk('pointermove', r.top + 80));
            }""")
            mid = p12.evaluate("() => document.getElementById('editSheet').style.transform || ''")
            p12.evaluate("""() => { const r = document.querySelector('#editSheet .sheet-grip').getBoundingClientRect();
                window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 77, pointerType: 'touch', clientX: r.left + r.width / 2, clientY: r.top + 80 })); }""")
            p12.wait_for_timeout(40)
            cancel_mid = p12.evaluate("() => ({ tf: document.getElementById('editSheet').style.transform || '', open: !document.getElementById('editSheet').hidden })")
            p12.wait_for_timeout(260)
            cancel_after = p12.evaluate("() => ({ tf: document.getElementById('editSheet').style.transform || '', open: !document.getElementById('editSheet').hidden })")
            chk('H4: pointercancel restores the sheet transform and keeps the sheet open (drag was 70px < close threshold)',
                  '70px' in mid and cancel_mid['open'] and ('translate(-50%, 0)' in cancel_mid['tf'] or 'translate(-50%, 0px)' in cancel_mid['tf']) and cancel_after['open'] and cancel_after['tf'] == '',
                  [mid, cancel_mid, cancel_after])
            p12.keyboard.press('Escape'); p12.wait_for_selector('#editSheet', state='hidden')
            chk('H4: no uncaught page errors', not errs12, errs12)
        finally:
            c12.close()

        # M4: 저장이 진행 중일 때 페이지를 떠나면 keepalive 를 version+1 로 보낸다 (진행 중 요청이 올린 version 을 미리 맞춤)
        c13, p13, be13, errs13 = new_care_page(390, 844, [row(id='C20261229-M40001', visitDate=TODAY, visitTime='11:00', name='윤도현', phone='01000000031',
                                                               kind='체험', source='당근', memo='첫 방문', status='예정', outcome='미정', version=1)])
        try:
            p13.evaluate("""() => { const of = window.fetch; window.__ka = [];
                window.fetch = function (u, o) { if (String(u).indexOf('/api/care') >= 0 && o && o.method === 'POST') { try { window.__ka.push({ keepalive: o.keepalive === true, body: JSON.parse(o.body) }); } catch (e) {} } return of.apply(this, arguments); }; }""")
            p13.locator('.care-card[data-id="C20261229-M40001"] .card-open').click()
            p13.wait_for_selector('#editSheet:not([hidden])')
            p13.wait_for_timeout(80)
            be13.hold_next_save = True
            p13.select_option('#editStatus', '방문')  # 즉시 자동 저장 → 첫 POST 는 붙잡힌다 (in flight)
            p13.wait_for_timeout(150)
            chk('M4 setup: first save (version 1) is held in flight', be13.held_save is not None)
            held1 = be13.held_save
            be13.held_save = None
            be13.hold_next_save = True  # keepalive 도 붙잡아 두고 본문 확인
            p13.fill('#editMemo', '저장 중에 남긴 메모')
            p13.wait_for_timeout(80)  # 아직 600ms 디바운스 전
            p13.evaluate("() => window.dispatchEvent(new Event('pagehide'))")
            p13.wait_for_timeout(200)
            chk('M4: pagehide while a save is in flight sends a second (keepalive) save request', be13.held_save is not None)
            held2 = be13.held_save
            be13.held_save = None
            ka = p13.evaluate("() => window.__ka || []")
            body2 = held2['post'] and json.loads(held2['post'])
            chk('M4: the keepalive request uses version+1 (2) when a save is in flight — matches the version the in-flight save will bump',
                  body2 and body2.get('version') == 2 and body2.get('memo') == '저장 중에 남긴 메모' and any(k['keepalive'] and k['body'].get('version') == 2 for k in ka),
                  [body2, [k['body'].get('version') for k in ka]])
            # 원래 진행 중이던 저장이 먼저 도착(version 1 → 2), 이어서 keepalive(version 2 → 3)가 도착하는 순서
            st1, d1 = be13.handle('POST', held1['url'], held1['post'])
            held1['route'].fulfill(status=st1, content_type='application/json; charset=utf-8', headers={'Cache-Control': 'no-store'}, body=json.dumps(d1, ensure_ascii=False))
            p13.wait_for_timeout(120)
            st2, d2 = be13.handle('POST', held2['url'], held2['post'])
            held2['route'].fulfill(status=st2, content_type='application/json; charset=utf-8', headers={'Cache-Control': 'no-store'}, body=json.dumps(d2, ensure_ascii=False))
            p13.wait_for_timeout(200)
            row13 = next(r for r in be13.rows if r['id'] == 'C20261229-M40001')
            chk('M4: in-flight save then keepalive (version+1) both succeed — the last edit is not lost to a 409',
                  st1 == 200 and st2 == 200 and row13['memo'] == '저장 중에 남긴 메모' and row13['status'] == '방문' and row13['version'] == 3,
                  [st1, st2, row13['memo'], row13['status'], row13['version']])
            chk('M4: no uncaught page errors', not errs13, errs13)
        finally:
            c13.close()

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
