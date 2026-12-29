#!/usr/bin/env python3
""" /care 페이지 모바일 UI·동작 테스트 (Playwright · /api/care 는 가짜 백엔드로 대체)

    python3 tests/care-page.test.py [스크린샷_폴더]

  · 로그인(PIN) 화면 · 오늘/이번주/후속 추적 탭 · 카드(뱃지·빠른 결과 4버튼·전화/문자/복사)
  · 편집 바텀시트(전화 확인·상태/결과/후속일/메모 저장) · 삭제 확인 + 되돌리기 토스트
  · 409 충돌 배너 + 새로고침 · + 추가 중복 경고 · 빈/로딩/오류 상태 · 잠금
  · 390×844 뷰포트에서 터치 타깃 40px+ · 가로 넘침 없음 · 추적 코드 없음
  · 스크린샷: care_login_mobile.png / care_today_mobile.png / care_edit_sheet_mobile.png /
              care_add_dup_warning_mobile.png (+ care_conflict_banner_mobile.png / care_undo_toast_mobile.png)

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


def filter_rows(rows, view, today):
    active = [r for r in rows if not r.get('deletedAt')]
    if view == 'today':
        tm = add_days(today, 1)
        sel = [r for r in active if r['visitDate'] in (today, tm)]
    elif view == 'week':
        we = add_days(today, 7)
        sel = [r for r in active if today <= r['visitDate'] <= we]
    else:
        s14 = add_days(today, -14)
        sel = [r for r in active if s14 <= r['visitDate'] <= today and r['status'] != '취소' and
               (r['status'] == '노쇼' or r['outcome'] in ('미정', '보류', '미등록'))]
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
            # create
            self.seq += 1
            new = row(id='C20261229-NEW%03d' % self.seq, visitDate=body.get('visitDate', TODAY), visitTime=body.get('visitTime', ''),
                      name=body.get('name', ''), phone=body.get('phone', ''), kind=body.get('kind', '체험'),
                      source=body.get('source', '기타'), memo=body.get('memo', ''), status='예정', outcome='미정', version=1)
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

        def router(route):
            req = route.request
            url = req.url
            if url.startswith(ORIGIN + '/api/care'):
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

        # ── 4. 편집 바텀시트 ──
        page.locator('.care-card[data-id="C20261229-AAAAAA"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        check(page.inner_text('#editSheetTitle') == '김민수', 'edit sheet shows name title')
        check('체험 · 네이버 · 12/29 (화) 10:00' in page.inner_text('#editSheetSub'), 'edit sheet subtitle has kind/source/time', page.inner_text('#editSheetSub'))
        check(page.inner_text('#editPhone') == '010-0000-0001', 'edit sheet shows formatted phone')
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

        # ── 6. 409 충돌 배너 ──
        page.locator('.care-card[data-id="C20261229-AAAAAA"] .card-open').click()
        page.wait_for_selector('#editSheet:not([hidden])')
        page.fill('#editMemo', '충돌 유발 메모')
        backend.conflict_next = True
        page.click('#editSaveBtn')
        page.wait_for_selector('#conflictBanner:not([hidden])')
        banner_text = page.inner_text('#conflictBanner')
        check('다른 기기에서 먼저 수정됐어요 — 새로고침' in banner_text, '409 shows inline conflict banner', banner_text)
        check(page.is_visible('#conflictReloadBtn'), 'conflict banner has reload button')
        page.wait_for_timeout(80)
        shot('care_conflict_banner_mobile.png')
        before = len(backend.calls)
        page.click('#conflictReloadBtn')
        page.wait_for_selector('#conflictBanner', state='hidden')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 3")
        reloads = [c for c in backend.calls[before:] if c['action'] == 'get']
        check(len(reloads) == 1 and reloads[0].get('view') == 'today', 'conflict reload button reloads the current view')
        check('점프 주의' in page.locator('.care-card[data-id="C20261229-AAAAAA"] .memo').inner_text(), 'conflict did not overwrite server row')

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
        check(page.locator('.care-card .name', has_text='홍길동').count() == 1, 'new manual row appears in list')
        check('추가했어요' in page.inner_text('#toast'), 'add shows toast')

        # ── 9. 오류 상태 + 다시 시도 ──
        backend.fail_next_get = True
        page.click('#tabWeek')
        page.wait_for_selector('#errorCard:not([hidden])')
        check('불러오지 못했어요' in page.inner_text('#errorCard'), 'load failure shows friendly error card')
        check(backend.calls[-1]['view'] == 'week' if backend.calls[-1].get('action') == 'get' else True, 'failed view recorded')
        page.click('#retryBtn')
        page.wait_for_function("() => document.querySelectorAll('.care-card').length === 5")
        check(page.is_hidden('#errorCard'), 'retry loads list after error')

        # ── 10. 잠금(로그아웃) ──
        page.click('#lockBtn')
        page.wait_for_selector('#loginScreen:not([hidden])')
        check(backend.calls[-1]['action'] == 'logout', 'lock button calls logout')
        check(page.is_visible('#loginScreen') and page.is_hidden('#boardScreen'), 'logout returns to login screen')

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
