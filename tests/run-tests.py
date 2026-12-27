#!/usr/bin/env python3
"""저장소 테스트 실행기 — 외부 패키지 없이 브라우저(Playwright Chromium)의 JS 엔진으로 돈다.

    python3 tests/run-tests.py

  tests/edit-movements.test.js   /edit 동작명 사전·표기 통일·자동완성 토큰·전후 이력 계산
  tests/api-wod-range.test.js    /api/wod 범위 조회(?from=&to=&bodies=1) 동작
"""
import json
import os
import sys

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))


def read(rel):
    with open(os.path.join(ROOT, rel), encoding='utf-8') as f:
        return f.read()


PAGE_HTML = """<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>"""


def run_movements_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.add_script_tag(content=read('edit/movements.js'))
    page.add_script_tag(content=read('tests/edit-movements.test.js'))
    out = page.evaluate('() => window.__DOT_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('edit-movements suite crashed: ' + '; '.join(errors))
    return out


def run_api_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.evaluate("""() => {
      window.module = { exports: {} };
      window.process = { env: {} };
    }""")
    page.add_script_tag(content=read('api/wod.js'))
    page.add_script_tag(content=read('tests/api-wod-range.test.js'))
    try:
        page.wait_for_function('() => !!window.__DOT_API_TEST_RESULTS', timeout=15000)
    except Exception:
        pass
    out = page.evaluate('() => window.__DOT_API_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('api-wod suite crashed: ' + '; '.join(errors))
    return out


def run_wod_edit_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.evaluate("""() => {
      window.module = { exports: {} };
      window.process = { env: {} };
      window.require = function () { return { createHash: function () { return { update: function () { return this; }, digest: function () { return Buffer.alloc ? Buffer.alloc(32) : new Uint8Array(32); } }; }, timingSafeEqual: function () { return true; } }; };
      window.Buffer = window.Buffer || { byteLength: function (s) { return String(s).length; } };
    }""")
    page.add_script_tag(content=read('api/wod-edit.js'))
    page.add_script_tag(content=read('tests/wod-edit-rules.test.js'))
    out = page.evaluate('() => window.__DOT_WOD_EDIT_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('wod-edit-rules suite crashed: ' + '; '.join(errors))
    return out


def print_suite(res):
    if not res:
        print('  (no result)')
        return 1
    for r in res['results']:
        if not r['ok']:
            print('  [FAIL] ' + r['name'] + (' — ' + r['detail'] if r.get('detail') else ''))
    print('  %s: %d/%d passed%s' % (res['suite'], res['passed'], res['total'], '' if not res['failed'] else ' · %d FAILED' % res['failed']))
    return res['failed']


def main():
    failures = 0
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            for fn in (run_movements_suite, run_api_suite, run_wod_edit_suite):
                try:
                    failures += print_suite(fn(browser))
                except Exception as e:  # noqa: BLE001
                    print('  [ERROR] %s' % e)
                    failures += 1
        finally:
            browser.close()
    print('\nRESULT: %s' % ('ALL PASS' if failures == 0 else '%d FAILED' % failures))
    sys.exit(0 if failures == 0 else 1)


if __name__ == '__main__':
    main()
