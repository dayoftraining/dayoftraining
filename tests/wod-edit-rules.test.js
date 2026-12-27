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

    /* ── 7. 기존 검증 회귀 없음 ── */
    ok(Array.isArray(I.ALLOWED_WOD_TABS) && I.ALLOWED_WOD_TABS.indexOf('1-2월 통합 스케줄') >= 0 && I.ALLOWED_WOD_TABS.length === 3, 'ALLOWED_WOD_TABS unchanged');
    ok(typeof handler === 'function', 'handler exported as function');
  } catch (e) {
    record('wod-edit-rules suite ran', false, e && e.stack || e);
  }
  finish();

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
