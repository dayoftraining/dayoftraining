#!/usr/bin/env python3
"""저장소 테스트 실행기 — 외부 패키지 없이 브라우저(Playwright Chromium)의 JS 엔진으로 돈다.

    python3 tests/run-tests.py

  tests/edit-movements.test.js   /edit 동작명 사전·표기 통일·자동완성 토큰·전후 이력 계산
  tests/api-wod-range.test.js    /api/wod 범위 조회(?from=&to=&bodies=1) 동작
  tests/wod-member-gate.test.js  /wod 회원 확인 게이트(8주 쿠키 · 로그인 · 401 · TV/코치 쿠키 · 로그아웃)
  tests/wod-edit-rules.test.js   /api/wod-edit 표기 규칙 검증
  tests/care-api.test.js         /api/care PIN·세션 쿠키(400일·자동 연장)·검증·목록 필터·409 변환
  tests/care-gs.test.js          wod.gs(Code.gs) 케어 함수·lead.gs 화이트리스트 (가짜 시트)
  tests/team-api.test.js         /api/team 코치·TV 읽기 쿠키·/care 도메인 분리·400일·수업 시작+50분 만료(expiresAt·레거시 90분 폴백)·409
  tests/team-gs.test.js          wod.gs(Code.gs) 팀 함수(PropertiesService today_team)·lead.gs 화이트리스트
  tests/edit-cookie.test.js      /api/wod-edit 쿠키 인증 전환(dot_coach_session 400일·SESSION_SECRET 32자·logout)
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
    page.add_script_tag(content=read('tests/care-crypto-shim.js'))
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


def run_wod_member_gate_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.evaluate("""() => {
      window.module = { exports: {} };
      window.process = { env: {} };
    }""")
    page.add_script_tag(content=read('tests/care-crypto-shim.js'))
    page.add_script_tag(content=read('api/wod.js'))
    page.add_script_tag(content=read('tests/wod-member-gate.test.js'))
    try:
        page.wait_for_function('() => !!window.__DOT_WOD_MEMBER_GATE_TEST_RESULTS', timeout=15000)
    except Exception:
        pass
    out = page.evaluate('() => window.__DOT_WOD_MEMBER_GATE_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('wod-member-gate suite crashed: ' + '; '.join(errors))
    return out


def run_records_api_suite(browser):
    # H2 parity: api/wod.js createMemberToken 으로 만든 토큰을 별도 페이지에서 만들어 records.js 페이지로 넘긴다
    # (두 파일은 전역 const 이름이 겹쳐 한 페이지에 함께 올릴 수 없다)
    wpage = browser.new_page()
    wpage.set_content(PAGE_HTML)
    wpage.evaluate("""() => {
      window.module = { exports: {} };
      window.process = { env: {} };
    }""")
    wpage.add_script_tag(content=read('tests/care-crypto-shim.js'))
    wpage.add_script_tag(content=read('api/wod.js'))
    tokens = wpage.evaluate("""() => {
      const iv = window.module.exports._internals;
      const s = 'test-session-secret-0123456789abcdef';
      return ['김회원', '김 유저', 'A.Name', '박-정지'].map((n) => {
        const t = iv.createMemberToken(s, Date.now(), { name: n, last4: '4821' });
        return { name: n, last4: '4821', k: iv.memberKeyOf(s, n, '4821'), token: t && t.token };
      }).filter((x) => !!x.token);
    }""")
    wpage.close()
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.evaluate("""() => {
      window.module = { exports: {} };
      window.process = { env: {} };
      window.Buffer = window.Buffer || {
        byteLength: function (s) { return new TextEncoder().encode(String(s)).length; },
        isBuffer: function () { return false; }
      };
    }""")
    page.evaluate("t => { window.__DOT_WOD_MEMBER_TOKENS = t; }", tokens)
    page.add_script_tag(content=read('tests/care-crypto-shim.js'))
    page.add_script_tag(content=read('api/records.js'))
    page.add_script_tag(content=read('tests/records-api.test.js'))
    try:
        page.wait_for_function('() => !!window.__DOT_RECORDS_API_TEST_RESULTS', timeout=15000)
    except Exception:
        pass
    out = page.evaluate('() => window.__DOT_RECORDS_API_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('records-api suite crashed: ' + '; '.join(errors))
    return out


def run_records_gs_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.add_script_tag(content=read('edit/movements.js'))
    page.add_script_tag(content=read('wod/apps-script/Code.gs'))
    page.add_script_tag(content=read('tests/records-gs.test.js'))
    out = page.evaluate('() => window.__DOT_RECORDS_GS_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('records-gs suite crashed: ' + '; '.join(errors))
    return out


def run_wod_edit_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.evaluate("""() => {
      window.module = { exports: {} };
      window.process = { env: {} };
      window.Buffer = window.Buffer || { byteLength: function (s) { return String(s).length; } };
    }""")
    page.add_script_tag(content=read('tests/care-crypto-shim.js'))
    page.add_script_tag(content=read('api/wod-edit.js'))
    page.add_script_tag(content=read('tests/wod-edit-rules.test.js'))
    try:
        page.wait_for_function('() => !!window.__DOT_WOD_EDIT_TEST_RESULTS', timeout=15000)
    except Exception:
        pass
    out = page.evaluate('() => window.__DOT_WOD_EDIT_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('wod-edit-rules suite crashed: ' + '; '.join(errors))
    return out


def run_code_gs_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.add_script_tag(content=read('edit/movements.js'))
    page.add_script_tag(content=read('wod/apps-script/Code.gs'))
    out = page.evaluate("""() => {
      const results = [];
      const rec = (name, ok, detail) => results.push({ name, ok: !!ok, detail: ok ? '' : String(detail == null ? '' : detail) });
      try {
        rec('H2: Code.gs defines dotApiGet_/dotApiPost_ and leaves doGet/doPost/VERSION to lead.gs',
            typeof dotApiGet_ === 'function' && typeof dotApiPost_ === 'function' && typeof doGet === 'undefined' && typeof doPost === 'undefined' && typeof VERSION === 'undefined',
            [typeof dotApiGet_, typeof dotApiPost_, typeof doGet, typeof doPost, typeof VERSION]);
        rec('H2: DOT_API_VERSION is 1.15.0', DOT_API_VERSION === '1.15.0', DOT_API_VERSION);
        rec('M4: escapeFormula_ prefixes a single quote for =, +, -, @ (and leading spaces)',
            escapeFormula_('=1+1') === "'=1+1" && escapeFormula_('+A1') === "'+A1" && escapeFormula_('-cmd') === "'-cmd" && escapeFormula_('@sum') === "'@sum" && escapeFormula_('  =x') === "'  =x" && escapeFormula_('Wall Ball') === 'Wall Ball',
            [escapeFormula_('=1+1'), escapeFormula_('Wall Ball')]);
        let rejected = 0;
        ['=x', '+x', '-x', '@x', '  =x'].forEach(v => { try { rejectFormula_('t', v); } catch (e) { if (e && e.code === 'bad_request') rejected++; } });
        rec('M4: rejectFormula_ throws bad_request for formula-like values', rejected === 5, rejected);
        rec('Low: builtin whitelist rejects unknown ids and accepts known ones',
            isBuiltinRuleId_('builtin:deadlift-dl') === true && isBuiltinRuleId_('builtin:not-a-real-rule') === false && isBuiltinRuleId_('custom:deadlift-dl') === false,
            'builtin:deadlift-dl=' + isBuiltinRuleId_('builtin:deadlift-dl'));
        const srcIds = window.DOT_MOVEMENTS.getBuiltinRules().map(r => r.id);
        const missing = srcIds.filter(id => BUILTIN_RULE_IDS.indexOf(id) < 0);
        const extra = BUILTIN_RULE_IDS.filter(id => srcIds.indexOf(id) < 0);
        rec('Low: Code.gs BUILTIN_RULE_IDS matches edit/movements.js 77 built-in ids', BUILTIN_RULE_IDS.length === 77 && srcIds.length === 77 && missing.length === 0 && extra.length === 0, { missing, extra });
        rec('M3: ruleFromKey_ normalizes whitespace and case for duplicate-from detection',
            ruleFromKey_('  Wall   Ball ') === 'wall ball' && ruleFromKey_('wall ball') === 'wall ball', ruleFromKey_('  Wall   Ball '));
      } catch (e) { rec('Code.gs suite ran', false, e && e.stack || e); }
      const failed = results.filter(r => !r.ok).length;
      return { suite: 'code-gs', total: results.length, passed: results.length - failed, failed, results };
    }""")
    page.close()
    if errors and out is None:
        raise RuntimeError('code-gs suite crashed: ' + '; '.join(errors))
    return out


def run_care_api_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.evaluate("""() => {
      window.module = { exports: {} };
      window.process = { env: {} };
    }""")
    page.add_script_tag(content=read('tests/care-crypto-shim.js'))
    page.add_script_tag(content=read('api/care.js'))
    page.add_script_tag(content=read('tests/care-api.test.js'))
    try:
        page.wait_for_function('() => !!window.__DOT_CARE_API_TEST_RESULTS', timeout=20000)
    except Exception:
        pass
    out = page.evaluate('() => window.__DOT_CARE_API_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('care-api suite crashed: ' + '; '.join(errors))
    return out


def run_care_gs_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.add_script_tag(content=read('wod/apps-script/Code.gs'))
    page.add_script_tag(content=read('wod/apps-script/lead.gs'))
    page.add_script_tag(content=read('tests/care-gs.test.js'))
    out = page.evaluate('() => window.__DOT_CARE_GS_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('care-gs suite crashed: ' + '; '.join(errors))
    return out


def run_team_api_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.evaluate("""() => {
      window.module = { exports: {} };
      window.process = { env: {} };
    }""")
    page.add_script_tag(content=read('tests/care-crypto-shim.js'))
    page.add_script_tag(content=read('api/team.js'))
    page.add_script_tag(content=read('tests/team-api.test.js'))
    try:
        page.wait_for_function('() => !!window.__DOT_TEAM_API_TEST_RESULTS', timeout=20000)
    except Exception:
        pass
    out = page.evaluate('() => window.__DOT_TEAM_API_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('team-api suite crashed: ' + '; '.join(errors))
    return out


def run_team_gs_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.add_script_tag(content=read('wod/apps-script/Code.gs'))
    page.add_script_tag(content=read('wod/apps-script/lead.gs'))
    page.add_script_tag(content=read('tests/team-gs.test.js'))
    out = page.evaluate('() => window.__DOT_TEAM_GS_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('team-gs suite crashed: ' + '; '.join(errors))
    return out


def run_edit_cookie_suite(browser):
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content(PAGE_HTML)
    page.evaluate("""() => {
      window.module = { exports: {} };
      window.process = { env: {} };
      window.Buffer = window.Buffer || { byteLength: function (s) { return String(s).length; } };
    }""")
    page.add_script_tag(content=read('tests/care-crypto-shim.js'))
    page.add_script_tag(content=read('api/wod-edit.js'))
    page.add_script_tag(content=read('tests/edit-cookie.test.js'))
    try:
        page.wait_for_function('() => !!window.__DOT_EDIT_COOKIE_TEST_RESULTS', timeout=20000)
    except Exception:
        pass
    out = page.evaluate('() => window.__DOT_EDIT_COOKIE_TEST_RESULTS || null')
    page.close()
    if errors and out is None:
        raise RuntimeError('edit-cookie suite crashed: ' + '; '.join(errors))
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
            for fn in (run_movements_suite, run_api_suite, run_wod_member_gate_suite, run_wod_edit_suite, run_code_gs_suite, run_records_api_suite, run_records_gs_suite, run_care_api_suite, run_care_gs_suite, run_team_api_suite, run_team_gs_suite, run_edit_cookie_suite):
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
