/* eslint-disable no-console */
/**
 * /api/wod-edit 표기 규칙 검증 테스트 — 시트 '표기 규칙' 탭 저장·삭제 입력 검증(v1.6.0).
 *
 * 실행: python3 tests/run-tests.py (페이지에 api/wod-edit.js 를 먼저 올리고 이 파일을 이어 붙인다)
 *  - validateSaveRule  : builtin:<id> 는 enabled 만, custom(또는 새 규칙)은 from·to 필수 · 길이/같음/형식 검증
 *  - validateDeleteRule: id 필수 · 형식 검증
 *  - pickRule/pickRulesResult: Apps Script 응답 정리(잘못된 행 무시 · enabled 문자열 불리언 정규화 · 길이 상한)
 */
(function () {
  'use strict';
  var results = [];
  function record(name, ok, detail) {
    results.push({ name: name, ok: !!ok, detail: ok ? '' : String(detail == null ? '' : detail).slice(0, 500) });
  }
  function eq(actual, expected, name) {
    var a = JSON.stringify(actual), b = JSON.stringify(expected);
    record(name, a === b, 'expected ' + b + ' got ' + a);
  }
  function ok(cond, name, detail) { record(name, cond, detail); }

  var handler = window.module && window.module.exports;
  var I = handler && handler._internals;
  if (!I) { results.push({ name: 'api/wod-edit.js loaded', ok: false, detail: 'module.exports._internals missing' }); finish(); return; }

  try {
    /* ── 1. validateSaveRule — custom / 새 규칙 ── */
    var v1 = I.validateSaveRule({ from: 'Wall Ball', to: 'WBS', enabled: true, note: '메모' });
    ok(v1.ok === true, 'save custom rule: valid input accepted', v1);
    eq(v1.data, { from: 'Wall Ball', to: 'WBS', enabled: true, note: '메모' }, 'save custom rule: data normalized');
    ok(v1.data.id === undefined, 'new custom rule: id omitted (server generates custom id)');

    var vEmptyFrom = I.validateSaveRule({ from: '   ', to: 'WBS' });
    ok(vEmptyFrom.ok === false && vEmptyFrom.field === 'from', 'empty from rejected with field=from', vEmptyFrom);
    var vEmptyTo = I.validateSaveRule({ from: 'Wall Ball', to: '' });
    ok(vEmptyTo.ok === false && vEmptyTo.field === 'to', 'empty to rejected with field=to', vEmptyTo);
    var vSame = I.validateSaveRule({ from: 'WBS', to: 'WBS' });
    ok(vSame.ok === false && vSame.field === 'to', 'from === to rejected', vSame);
    var longFrom = new Array(82).join('a');
    var vLongFrom = I.validateSaveRule({ from: longFrom, to: 'X' });
    ok(vLongFrom.ok === false && vLongFrom.field === 'from' && vLongFrom.message.indexOf('80') >= 0, 'from longer than 80 rejected', vLongFrom);
    var vLongTo = I.validateSaveRule({ from: 'A', to: new Array(82).join('b') });
    ok(vLongTo.ok === false && vLongTo.field === 'to' && vLongTo.message.indexOf('80') >= 0, 'to longer than 80 rejected', vLongTo);
    var vLongNote = I.validateSaveRule({ from: 'A', to: 'B', note: new Array(130).join('n') });
    ok(vLongNote.ok === false && vLongNote.field === 'note', 'note longer than 120 rejected', vLongNote);
    var vNoteType = I.validateSaveRule({ from: 'A', to: 'B', note: 123 });
    ok(vNoteType.ok === false && vNoteType.field === 'note', 'non-string note rejected', vNoteType);

    /* ── 2. validateSaveRule — builtin:<id> ON/OFF 행 ── */
    var vb = I.validateSaveRule({ id: 'builtin:deadlift-dl', enabled: false, note: 'Deadlift(s) → DL' });
    ok(vb.ok === true && vb.data.id === 'builtin:deadlift-dl' && vb.data.enabled === false && vb.data.from === '' && vb.data.to === '', 'builtin toggle: enabled only, no from/to needed', vb);
    var vbStr = I.validateSaveRule({ id: 'builtin:mb', enabled: 'false' });
    ok(vbStr.ok === true && vbStr.data.enabled === false, 'builtin toggle: string enabled parsed');
    var vbBad = I.validateSaveRule({ id: 'builtin:mb', enabled: 'maybe' });
    ok(vbBad.ok === false && vbBad.field === 'enabled', 'invalid enabled value rejected', vbBad);
    var vbNoFn = I.validateSaveRule({ id: 'builtin:mb', enabled: true, from: 42 });
    ok(vbNoFn.ok === false && vbNoFn.field === 'from', 'non-string from on builtin row rejected', vbNoFn);

    /* ── 3. id 형식 ── */
    var vBadId = I.validateSaveRule({ id: 'weird:1', from: 'A', to: 'B' });
    ok(vBadId.ok === false && vBadId.field === 'id', 'unknown id prefix rejected', vBadId);
    var vBadId2 = I.validateSaveRule({ id: 'custom:has space', from: 'A', to: 'B' });
    ok(vBadId2.ok === false && vBadId2.field === 'id', 'id with space rejected', vBadId2);
    var vIdEdit = I.validateSaveRule({ id: 'custom:abc123', from: 'A', to: 'B', enabled: false });
    ok(vIdEdit.ok === true && vIdEdit.data.id === 'custom:abc123' && vIdEdit.data.enabled === false, 'custom id edit accepted', vIdEdit);

    /* ── 4. validateDeleteRule ── */
    var d1 = I.validateDeleteRule({ id: 'custom:abc123' });
    ok(d1.ok === true && d1.data.id === 'custom:abc123', 'delete rule: valid id accepted', d1);
    var d2 = I.validateDeleteRule({});
    ok(d2.ok === false && d2.field === 'id', 'delete rule: missing id rejected', d2);
    var d3 = I.validateDeleteRule({ id: 'nope' });
    ok(d3.ok === false && d3.field === 'id', 'delete rule: bad id rejected', d3);

    /* ── 5. pickRule / pickRulesResult — Apps Script 응답 정리 ── */
    var p1 = I.pickRule({ id: 'custom:x1', from: '  Wall Ball  ', to: ' WBS ', enabled: 'FALSE', note: 'n', updatedAt: '2026-12-28T00:00:00Z' });
    eq(p1, { id: 'custom:x1', from: 'Wall Ball', to: 'WBS', enabled: false, note: 'n', updatedAt: '2026-12-28T00:00:00Z' }, 'pickRule: trims text, parses enabled string FALSE');
    ok(I.pickRule({ id: 'bad', from: 'a', to: 'b' }) === null, 'pickRule: drops invalid id');
    ok(I.pickRule(null) === null && I.pickRule('x') === null, 'pickRule: non-object returns null');
    var pLong = I.pickRule({ id: 'custom:long', from: new Array(120).join('a'), to: new Array(120).join('b'), enabled: true, note: new Array(300).join('n') });
    ok(pLong.from.length === I.RULE_FROM_MAX && pLong.to.length === I.RULE_TO_MAX && pLong.note.length === I.RULE_NOTE_MAX, 'pickRule: truncates to max lengths', pLong);

    var pr = I.pickRulesResult({ ok: true, mode: 'rules', tab: '표기 규칙', exists: true, rules: [
      { id: 'builtin:deadlift-dl', from: '', to: '', enabled: false, note: 'Deadlift(s) → DL', updatedAt: 't1' },
      { id: 'custom:r1', from: 'Foo', to: 'Bar', enabled: true, note: '', updatedAt: 't2' },
      { id: 'garbage', from: 'x', to: 'y' }
    ] });
    ok(pr.ok === true && pr.kind === 'rules' && pr.tab === '표기 규칙' && pr.exists === true && pr.count === 2 && pr.rules.length === 2, 'pickRulesResult: keeps valid rows only and counts them', pr);
    ok(pr.rules[0].enabled === false && pr.rules[1].from === 'Foo', 'pickRulesResult: keeps enabled/from values');
    var prEmpty = I.pickRulesResult({ ok: true, mode: 'rules', rules: [] });
    ok(prEmpty.tab === '표기 규칙' && prEmpty.rules.length === 0 && prEmpty.count === 0, 'pickRulesResult: missing tab falls back to 표기 규칙');

    /* ── 6. XSS 문구도 평문 문자열로 그대로 허용 (렌더 단계에서 textContent 로만 그린다) ── */
    var xssFrom = '<img src=x onerror=alert(1)>';
    var vx = I.validateSaveRule({ from: xssFrom, to: '<b>X</b>' });
    ok(vx.ok === true && vx.data.from === xssFrom && vx.data.to === '<b>X</b>', 'save rule: HTML-like text kept as plain string (escaped at render)', vx);
    ok(I.validateSaveRule({ from: 'a\u0000b', to: 'X' }).data.from === 'ab', 'save rule: control characters cleaned');

    /* ── 6-b) 클로드 검수 반영: 내장 id 화이트리스트 · 수식 인젝션 · 토글 전용 · updatedAt · isRulesPayload ── */
    var vBogus = I.validateSaveRule({ id: 'builtin:not-a-real-rule', enabled: false });
    ok(vBogus.ok === false && vBogus.field === 'id', 'Low: builtin:<unknown> id rejected (whitelist)', vBogus);
    ok(I.BUILTIN_RULE_IDS && I.BUILTIN_RULE_IDS.has('deadlift-dl') && I.BUILTIN_RULE_IDS.size === 77, 'Low: builtin whitelist has all 77 built-in ids', I.BUILTIN_RULE_IDS && I.BUILTIN_RULE_IDS.size);
    ['=1+1', '+SUM(A1)', '-cmd', '@import', '  =HYPERLINK("x")'].forEach(function (bad) {
      var r1 = I.validateSaveRule({ from: bad, to: 'X' });
      var r2 = I.validateSaveRule({ from: 'X', to: bad });
      var r3 = I.validateSaveRule({ from: 'X', to: 'Y', note: bad });
      ok(r1.ok === false && r1.field === 'from' && r2.ok === false && r2.field === 'to' && r3.ok === false && r3.field === 'note', 'M4: formula-like value rejected: ' + bad, [r1, r2, r3]);
    });
    var vToggleOnly = I.validateSaveRule({ id: 'custom:abc123', enabled: false });
    ok(vToggleOnly.ok === true && vToggleOnly.data.id === 'custom:abc123' && vToggleOnly.data.enabled === false && !('from' in vToggleOnly.data) && !('to' in vToggleOnly.data) && !('note' in vToggleOnly.data), 'M1: custom id + enabled only (toggle) accepted without from/to', vToggleOnly);
    var vUpd = I.validateSaveRule({ id: 'custom:abc123', enabled: true, updatedAt: '2026-12-28T00:00:00.000Z' });
    ok(vUpd.ok === true && vUpd.data.updatedAt === '2026-12-28T00:00:00.000Z', 'M1: updatedAt passed through for conflict check', vUpd);
    var vUpdBad = I.validateSaveRule({ id: 'custom:abc123', enabled: true, updatedAt: 123 });
    ok(vUpdBad.ok === false && vUpdBad.field === 'updatedAt', 'M1: non-string updatedAt rejected', vUpdBad);
    var vOneSide = I.validateSaveRule({ id: 'custom:abc123', from: 'OnlyFrom' });
    ok(vOneSide.ok === false && vOneSide.field === 'to', 'M1: edit with only from still requires to', vOneSide);
    var vDelUpd = I.validateDeleteRule({ id: 'custom:abc123', updatedAt: 't1' });
    ok(vDelUpd.ok === true && vDelUpd.data.updatedAt === 't1', 'M1: delete carries optional updatedAt');
    ok(I.isRulesPayload({ ok: true, rules: [] }) === true && I.isRulesPayload({ ok: true }) === false && I.isRulesPayload(null) === false, 'M2: isRulesPayload requires rules[] array');
    ok(I.validateSaveRule({ from: 'X', to: 'Y', updatedAt: 't' }).data.updatedAt === 't', 'M1: updatedAt forwarded on save');

    /* ── 7. 기존 검증 회귀 없음 ── */
    ok(Array.isArray(I.ALLOWED_WOD_TABS) && I.ALLOWED_WOD_TABS.indexOf('1-2월 통합 스케줄') >= 0 && I.ALLOWED_WOD_TABS.length === 3, 'ALLOWED_WOD_TABS unchanged');
    ok(typeof handler === 'function', 'handler exported as function');
  } catch (e) {
    record('wod-edit-rules suite ran', false, e && e.stack || e);
  }
  runHandlerTests(I, handler);

  function runHandlerTests(I, handler) {
    if (typeof fetch !== 'function') { finish(); return; }
    var origFetch = window.fetch;
    var env = (window.process && window.process.env) || (window.process = { env: {} }).env;
    env.COACH_EDIT_PIN = '1234';
    env.RECORDS_SCRIPT_URL = 'https://example.com/exec';
    env.RECORDS_API_SECRET = 'secret';
    env.SESSION_SECRET = 'test-session-secret-0123456789abcdef-fedcba9876543210';
    function callHandler(method, url, bodyObj, upstream) {
      var calls = [];
      window.fetch = function (u, init) {
        calls.push({ url: String(u), init: init });
        var payload = typeof upstream === 'function' ? upstream(calls[calls.length - 1]) : upstream;
        return Promise.resolve({
          ok: true, status: 200,
          text: function () { return Promise.resolve(typeof payload === 'string' ? payload : JSON.stringify(payload)); }
        });
      };
      var res = { statusCode: 0, headers: {}, body: '', setHeader: function () {}, end: function (b) { this.body = String(b || ''); } };
      // v1.8.4: 인증은 서명된 dot_coach_session 쿠키만 허용 (x-coach-pin 헤더 경로 제거)
      var sessTok = I.createSessionToken(env.COACH_EDIT_PIN, env.SESSION_SECRET, Date.now()).token;
      var req = { method: method, url: url, headers: { cookie: I.SESSION_COOKIE + '=' + sessTok, 'x-forwarded-for': '10.0.0.9' }, socket: {} };
      if (bodyObj !== undefined) req.body = JSON.stringify(bodyObj);
      return Promise.resolve(handler(req, res)).then(function () {
        var json = null; try { json = JSON.parse(res.body); } catch (e) {}
        return { status: res.statusCode, json: json, body: res.body, calls: calls };
      });
    }
    var chain = Promise.resolve();
    function step(name, fn) {
      chain = chain.then(fn).then(function (out) {
        if (out && out.__result) record(name, out.ok, out.detail);
        else record(name, false, 'unexpected result');
      }).catch(function (e) { record(name, false, e && e.stack || e); });
    }
    step('M2: GET kind=rules returns 502 when upstream {ok:true} lacks rules[]', function () {
      return callHandler('GET', '/api/wod-edit?kind=rules', undefined, { ok: true }).then(function (r) {
        return { __result: true, ok: r.status === 502 && r.json && r.json.ok === false && r.json.error === 'upstream_bad_response', detail: r.status + ' ' + r.body };
      });
    });
    step('M2: GET kind=rules returns 200 with normalized rules when upstream has rules[]', function () {
      return callHandler('GET', '/api/wod-edit?kind=rules', undefined, { ok: true, mode: 'rules', rules: [{ id: 'custom:r1', from: 'A', to: 'B', enabled: true, updatedAt: 't1' }] }).then(function (r) {
        return { __result: true, ok: r.status === 200 && r.json && r.json.ok === true && r.json.kind === 'rules' && r.json.rules.length === 1 && r.json.rules[0].id === 'custom:r1', detail: r.status + ' ' + r.body };
      });
    });
    step('M2: POST save_rule returns 502 when upstream lacks rules[]', function () {
      return callHandler('POST', '/api/wod-edit', { kind: 'rule', action: 'save_rule', from: 'A', to: 'B' }, { ok: true }).then(function (r) {
        return { __result: true, ok: r.status === 502 && r.json && r.json.error === 'upstream_bad_response', detail: r.status + ' ' + r.body };
      });
    });
    step('M1: upstream conflict/not_found map to 409/404 with error codes', function () {
      return callHandler('POST', '/api/wod-edit', { kind: 'rule', action: 'save_rule', id: 'custom:x1', enabled: false, updatedAt: 't1' }, { ok: false, error: 'conflict', message: '다른 기기에서 먼저 바뀐 규칙입니다.' })
        .then(function (r1) {
          return callHandler('POST', '/api/wod-edit', { kind: 'rule', action: 'delete_rule', id: 'custom:x1' }, { ok: false, error: 'not_found', message: '이미 삭제된 규칙입니다.' }).then(function (r2) {
            var good = r1.status === 409 && r1.json.error === 'conflict' && r2.status === 404 && r2.json.error === 'not_found';
            return { __result: true, ok: good, detail: r1.status + '/' + r1.body + ' | ' + r2.status + '/' + r2.body };
          });
        });
    });
    step('M1/M4/Low: handler rejects bogus builtin id and formula-like from with 400 before calling upstream', function () {
      return callHandler('POST', '/api/wod-edit', { kind: 'rule', action: 'save_rule', id: 'builtin:not-a-real-rule', enabled: false }, { ok: true, rules: [] }).then(function (r1) {
        return callHandler('POST', '/api/wod-edit', { kind: 'rule', action: 'save_rule', from: '=cmd|calc', to: 'X' }, { ok: true, rules: [] }).then(function (r2) {
          var good = r1.status === 400 && r1.json.field === 'id' && r1.calls.length === 0 && r2.status === 400 && r2.json.field === 'from' && r2.calls.length === 0;
          return { __result: true, ok: good, detail: r1.status + '/' + r1.body + ' | ' + r2.status + '/' + r2.body };
        });
      });
    });
    chain.then(function () {
      window.fetch = origFetch;
      finish();
    });
  }

  function finish() {
    var passed = results.filter(function (r) { return r.ok; }).length;
    var failed = results.length - passed;
    window.__DOT_WOD_EDIT_TEST_RESULTS = { suite: 'wod-edit-rules', total: results.length, passed: passed, failed: failed, results: results };
    if (typeof console !== 'undefined') {
      results.forEach(function (r) { if (!r.ok) console.error('[FAIL] ' + r.name + (r.detail ? ' — ' + r.detail : '')); });
      console.log('[wod-edit-rules] ' + passed + '/' + results.length + ' passed' + (failed ? ' · ' + failed + ' FAILED' : ''));
    }
  }
})();
