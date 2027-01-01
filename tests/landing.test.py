#!/usr/bin/env python3
"""PR #91 랜딩(index.html) 4가지 업데이트 정적·렌더 확인.

1) DEFAULT_SPOTS 2 → 10 (data-spots 초기값 10, 10/10 표시)
2) 한글 줄바꿈: body keep-all + 헤드라인 text-wrap:balance + 핵심 구절 nowrap(.nw)
3) 네이버 후기·별점 180+ / 4.95+
4) 3개월권 문구에서 '24회권 599,000원 가격으로 3개월 무제한!' 제거
5) 390px 모바일 가로 넘침 없음
"""
import http.server
import os
import socketserver
import sys
import threading

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOT_DIR = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'downloads')

RESULTS = []


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond)))
    print(('[PASS] ' if cond else '[FAIL] ') + name + ((' — ' + str(detail)) if detail and not cond else ''))


def main():
    from playwright.sync_api import sync_playwright
    html = open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read()
    check('landing 1: DEFAULT_SPOTS is 10 (fallback spots)', 'var DEFAULT_SPOTS = 10;' in html)
    spots = html.count('<b data-spots>10</b>')
    check('landing 1: both static data-spots spots start at 10 (10/10 remaining)', spots == 2, spots)
    check('landing 3: Naver reviews 180+ (was 160+)', 'data-count="180">180</span>+' in html and 'data-count="160"' not in html)
    check('landing 3: Naver rating 4.95+ (was 4.94+)', 'data-count="4.95" data-dec="2">4.95</span>+' in html and '4.94' not in html)
    check('landing 4: 3개월권 description no longer says 24회권 599,000원 가격으로 3개월 무제한', '24회권' not in html and '3개월 무제한' not in html)
    check('landing 2: keep-all body + balance headings + nowrap helper in CSS',
          'word-break:keep-all' in html and 'overflow-wrap:break-word' in html and 'text-wrap:balance' in html and '.nw{white-space:nowrap}' in html)
    check('landing 2: key phrases wrapped in .nw (1월 31일까지 / 추천·동반 / 월 환산 ...원)',
          html.count('<span class="nw">1월 31일까지</span>') >= 5 and '<span class="nw">추천·동반</span>' in html
          and 'class="nw">(월 환산 157,800원)</span>' in html and 'class="nw">(월 환산 189,667원)</span>' in html)

    # 로컬 정적 서버로 열어 이미지·로고까지 실제처럼 보이게 한다 (바깥 요청은 막는다)
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **k):
            super().__init__(*a, directory=ROOT, **k)

        def log_message(self, *a):
            pass

    httpd = socketserver.ThreadingTCPServer(('127.0.0.1', 0), Quiet)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:%d' % httpd.server_address[1]

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='ko-KR')
        page = ctx.new_page()
        page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
        page.goto(base + '/index.html', wait_until='domcontentloaded')
        page.wait_for_timeout(300)
        try:
            page.wait_for_function("() => (document.querySelector('.trust') || {}).innerText && document.querySelector('.trust').innerText.indexOf('180+') >= 0", timeout=4000)
        except Exception:
            pass
        page.wait_for_timeout(200)
        info = page.evaluate("""() => {
            const cs = getComputedStyle(document.body);
            const h2 = document.querySelector('h2');
            const spots = [...document.querySelectorAll('[data-spots]')].map(e => e.textContent);
            const nws = [...document.querySelectorAll('.nw')].map(e => ({ t: e.textContent, lines: Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight || 20)) }));
            const multi = nws.filter(n => n.lines > 1);
            return { wb: cs.wordBreak, ow: cs.overflowWrap, tw: h2 ? getComputedStyle(h2).textWrap || getComputedStyle(h2).textWrapStyle : '',
                     spots, docW: document.documentElement.scrollWidth, innerW: window.innerWidth, nwCount: nws.length, multi: multi.slice(0, 5),
                     trust: document.querySelector('.trust') ? document.querySelector('.trust').innerText.replace(/\\s+/g, ' ') : '' };
        }""")
        check('landing 2 (render 390px): body computes word-break keep-all + overflow-wrap break-word', info['wb'] == 'keep-all' and info['ow'] == 'break-word', info)
        check('landing 2 (render 390px): headings get text-wrap balance', 'balance' in (info['tw'] or ''), info['tw'])
        check('landing 2 (render 390px): every .nw phrase stays on a single line (no mid-unit wrap)', info['nwCount'] >= 10 and len(info['multi']) == 0, info['multi'])
        check('landing 1/3 (render 390px): spots show 10 and trust row shows 180+ / 4.95+', info['spots'] and set(info['spots']) == {'10'} and '180+' in info['trust'] and '4.95+' in info['trust'], [info['spots'], info['trust']])
        check('landing 390px: no horizontal overflow', info['docW'] <= info['innerW'] + 1, (info['docW'], info['innerW']))
        page.evaluate("() => window.scrollTo(0, 0)")
        page.wait_for_timeout(300)
        os.makedirs(SHOT_DIR, exist_ok=True)
        # 전체 페이지(390 폭) — 히어로 180+/4.95+ · 10/10 · 3개월권 문구 · 한글 줄바꿈 한 번에 확인
        page.screenshot(path=os.path.join(SHOT_DIR, 'verify_pr91_landing_390.png'), full_page=True)
        page.screenshot(path=os.path.join(SHOT_DIR, 'verify_pr91_landing_top_390.png'))
        browser.close()
    httpd.shutdown()

    fails = [r for r in RESULTS if not r[1]]
    print('\nRESULT: %d/%d passed%s' % (len(RESULTS) - len(fails), len(RESULTS), '' if not fails else ' · %d FAILED' % len(fails)))
    sys.exit(0 if not fails else 1)


if __name__ == '__main__':
    main()
