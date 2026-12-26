/* eslint-disable no-console */
/**
 * /edit 동작명 사전·표기 통일·자동완성·전후 이력 — 단위 테스트
 *
 * 브라우저( <script src="../edit/movements.js"> 뒤 이 파일 ) 또는 Node(require) 어디서든 돌 수 있다.
 * 결과는 window.__DOT_TEST_RESULTS (또는 module.exports)에 남는다. 실행: python3 tests/run-tests.py
 */
(function () {
  'use strict';
  var M = (typeof window !== 'undefined' && window.DOT_MOVEMENTS) || (typeof require === 'function' ? require('../edit/movements.js') : null);
  var results = [];

  function record(name, ok, detail) {
    results.push({ name: name, ok: !!ok, detail: ok ? '' : String(detail == null ? '' : detail).slice(0, 400) });
  }
  function eq(actual, expected, name) {
    var a = JSON.stringify(actual), b = JSON.stringify(expected);
    record(name, a === b, 'expected ' + b + ' got ' + a);
  }
  function ok(cond, name, detail) { record(name, cond, detail); }
  function includes(arr, val, name) {
    record(name, arr && arr.indexOf(val) >= 0, 'expected [' + (arr || []).join(', ') + '] to include ' + val);
  }
  function top(q) {
    var r = M.rankCandidates(q, 8);
    return r.length ? r[0].name : null;
  }
  function apply(text, caret, cand) {
    var rep = M.replacementFor(text, caret, cand);
    if (!rep) return null;
    return text.slice(0, rep.start) + rep.insert + text.slice(rep.end);
  }

  if (!M) { record('movements module loaded', false, 'DOT_MOVEMENTS missing'); finish(); return; }

  /* ── 1. 에르그 4종 표기 통일 ── */
  eq(M.ERG_NAMES, ['Row', 'Ski', 'Run', 'Bike'], 'erg canonical names are exactly Row/Ski/Run/Bike');

  [['Row Erg', 'Row'], ['Rowing', 'Row'], ['Rower', 'Row'], ['로잉', 'Row'], ['로잉 에르그', 'Row'],
    ['Ski Erg', 'Ski'], ['SkiErg', 'Ski'], ['스키', 'Ski'],
    ['Treadmill', 'Run'], ['Tredmill', 'Run'], ['트레드밀', 'Run'], ['런닝', 'Run'], ['러닝', 'Run'], ['Run Erg', 'Run'],
    ['Bike Erg', 'Bike'], ['Assault Bike', 'Bike'], ['Echo Bike', 'Bike'], ['바이크', 'Bike'], ['사이클', 'Bike']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'normalize erg: ' + p[0] + ' → ' + p[1]);
  });
  eq(M.normalizeText('1. Row Erg: 16 / 12 cal\n2. Ski Erg: 16 cal\n3. Treadmill (무동력): 16 cal\n4. Bike Erg'),
    '1. Row: 16 / 12 cal\n2. Ski: 16 cal\n3. Run: 16 cal\n4. Bike',
    'normalize erg block keeps numbers/parens and rewrites names');
  // (무동력) 표시는 쓰지 않는다 — 무동력 트레드밀도 Run 하나 (2026-12-26 대표)
  [['Run (무동력)', 'Run'], ['Treadmill (무동력)', 'Run'], ['Tredmill (무동력)', 'Run'], ['Treadmill(무동력)', 'Run'],
    ['무동력 트레드밀', 'Run'], ['무동력 런', 'Run'], ['6. Run (무동력): 16 / 12 cal', '6. Run: 16 / 12 cal'],
    ['3. Treadmill (무동력): 16 / 12 cal', '3. Run: 16 / 12 cal']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'normalize no-motor run: ' + p[0] + ' → ' + p[1]);
  });
  eq(M.normalizeText('무동력 스프린트 런 (무동력)'), '무동력 스프린트 Run', 'edge: trailing (무동력) stripped');
  ok(M.CATALOG.every(function (e) { return !/무동력/.test(e.name); }), 'no canonical name contains (무동력)');
  ok(M.detectMovements('6. Run (무동력): 16 cal').map(function (x) { return x.name; }).join(',') === 'Run', 'Run (무동력) detected as Run');
  // 바벨·덤벨 로우(힘 동작)는 에르그 Row 로 건드리지 않는다
  eq(M.normalizeText('12 BB Row → 8 DB Pendlay Row'), '12 BB Row → 8 DB Pendlay Row', 'strength rows untouched by erg rule');
  eq(M.normalizeText('10 KB Sumo Row'), '10 KB Sumo Row', 'KB Sumo Row untouched');
  eq(M.normalizeText('12 BB Row Erg'), '12 BB Row', 'edge: Row Erg adjacent to BB still maps');

  /* ── 2. 오타 · 변형 · 화살표 ── */
  [['6 Dual DB GTO', '6 Dual DB G2O'], ['200 Plate GTO', '200 Plate G2O'],
    ['12 BB FFE Reverse Lunge', '12 BB Deficit Reverse Lunge'],
    ['DB Goblot Squat', 'DB Goblet Squat'], ['12 Truster', '12 Thruster'], ['12 Trusters', '12 Thrusters'],
    ['Suttle run', 'Shuttle run'], ['10 Demper Sprint', '10 Damper Sprint'], ['Abmat Sit-up', 'AbMat Sit-up'],
    ['10 Push up', '10 Push-up'], ['10 push up', '10 Push-up'], ['Push ups', 'Push-ups'],
    ['5 Hand Release Push-up', '5 Hand-Release Push-up'],
    ['10 Sit up', '10 Sit-up'], ['Box Step up', 'Box Step-up'], ['Box Step Up', 'Box Step-up'],
    ['10 V up', '10 V-up'], ['6 Pull up', '6 Pull-up'],
    ['10 Deadlit', '10 Deadlift'], ['6/6 KB Staggerd DL', '6/6 KB Staggered DL'], ['Syncro Burpees', 'Synchro Burpees'],
    ['Heavy ChainSaw Row', 'Heavy Chainsaw Row'], ['6 BB SumoDL', '6 BB Sumo DL'], ['6 sumoDL', '6 BB Sumo DL'.replace('BB ', '')],
    ['BOX Jump', 'Box Jump'], ['Over head Squat', 'Overhead Squat'], ['hallow hold', 'Hollow hold'],
    ['Team of 2 1reps IGYG', 'Team of 2 1rep IGYG'],
    ['6 BB Floor Press -> 30sec Tredmill Sprint', '6 BB Floor Press → 30sec Run Sprint'],
    ['20 <-> 30', '20 ↔ 30'],
    ['D-ball Squat', 'Deadball Squat'], ['D-Ball Over Shoulder', 'Deadball Over Shoulder'],
    ['20 Wall Ball Shot', '20 Wall Ball'], ['Burpee Bar(chest) touch', 'Burpee Bar Touch'],
    ['Box Jump-over MAX', 'Box Jump Over MAX']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'normalize variant: ' + p[0] + ' → ' + p[1]);
  });

  var big = '1. Row Erg -> 20 Push up\n2. Ski Erg <-> 30sec Treadmill Sprint\n3. 6 Dual DB GTO -> 10 Box Step up\n4. Abmat Sit up, 1reps, FFE Reverse Lunge';
  var once = M.normalizeWithChanges(big);
  ok(once.count >= 8, 'normalizeWithChanges counts changes', 'count=' + once.count);
  ok(once.changes.length >= 6, 'normalizeWithChanges returns rule summary', JSON.stringify(once.changes.map(function (c) { return c.id; })));
  ok(/->/.test(big) && !/->/.test(once.text), 'ASCII arrows removed');
  ok(once.text.indexOf('Row:') < 0 && once.text.indexOf('Row →') >= 0, 'Row Erg → Row inside arrow line');
  eq(M.normalizeWithChanges(once.text).count, 0, 'normalization is idempotent');
  eq(M.normalizeText('Team of 3 | 8min ON / 1min OFF × 4R'), 'Team of 3 | 8min ON / 1min OFF × 4R', 'format text untouched');
  eq(M.canonicalName('row erg'), 'Row', 'canonicalName(row erg) → Row');
  eq(M.canonicalName('Tredmill'), 'Run', 'canonicalName(Tredmill) → Run');
  eq(M.canonicalName('로잉'), 'Row', 'canonicalName(로잉) → Row');
  eq(M.canonicalName('db goblet squat'), 'DB Goblet Squat', 'canonicalName(db goblet squat) → DB Goblet Squat');
  eq(M.canonicalName('Bike Erg'), 'Bike', 'canonicalName(Bike Erg) → Bike');

  /* ── 3. 사전 ── */
  ok(M.CATALOG.length >= 150, 'catalog size >= 150', 'size=' + M.CATALOG.length);
  var names = M.CATALOG.map(function (e) { return e.name; });
  var dup = names.filter(function (n, i) { return names.indexOf(n) !== i; });
  eq(dup, [], 'catalog has no duplicate names');
  ['Row', 'Ski', 'Run', 'Bike'].forEach(function (n) { includes(names, n, 'catalog has erg entry ' + n); });
  ['BB Back Squat', 'DB Thruster', 'KB Gorilla Row', 'Deadball Over Shoulder', 'Plate G2O', 'Burpee Broad Jump',
    'Wall Ball', 'Sled Push', "Heavy Farmer's Carry", 'T2B', 'Hand-Release Push-up', 'Dual DB G2O', 'BB T-bar Row'
  ].forEach(function (n) { includes(names, n, 'catalog covers ' + n); });
  ok(names.indexOf('Row Erg') < 0 && names.indexOf('Treadmill') < 0, 'no alias forms in canonical catalog');
  ok(!/GTO/.test(names.join('|')) && !/D-Ball|D-ball/.test(names.join('|')), 'no old typo spellings in catalog names');
  ok(!/Truster|Goblot|Abmat|Push up|Sit up|Step up|V up|Deadlit|Syncro|ChainSaw/.test(names.join('|')), 'catalog names are normalized forms');

  /* ── 4. 한국어 키워드 · 별칭 매칭 ── */
  eq(top('로잉'), 'Row', 'ko alias 로잉 → Row');
  eq(top('스키'), 'Ski', 'ko alias 스키 → Ski');
  eq(top('런'), 'Run', 'ko alias 런 → Run');
  eq(top('트레드밀'), 'Run', 'ko alias 트레드밀 → Run');
  eq(top('바이크'), 'Bike', 'ko alias 바이크 → Bike');
  eq(top('랜드마인'), 'BB Landmine Thruster', 'ko alias 랜드마인 → BB Landmine Thruster');
  eq(top('티바'), 'BB T-bar Row', 'ko alias 티바 → BB T-bar Row');
  var sld = M.rankCandidates('슬레드', 8).map(function (x) { return x.name; });
  includes(sld, 'Sled Push', '슬레드 → Sled Push');
  includes(sld, 'Sled Pull', '슬레드 → Sled Pull');
  var bfp = M.rankCandidates('버피', 8).map(function (x) { return x.name; });
  includes(bfp, 'Burpee', '버피 → Burpee');
  includes(bfp, 'Burpee Broad Jump', '버피 → Burpee variants');
  ok(bfp[0] === 'Burpee', '버피 top is Burpee', bfp.join(','));
  eq(top('덤벨 스러스터'), 'DB Thruster', 'ko auto keyword 덤벨 스러스터 → DB Thruster');
  eq(top('케틀벨 스윙'), 'KB Swing', 'ko auto keyword 케틀벨 스윙 → KB Swing');
  eq(top('박스 점프'), 'Box Jump', 'ko auto keyword 박스 점프 → Box Jump');

  /* ── 5. 영문 부분 일치·대소문자·별칭 표시 ── */
  eq(top('bb back'), 'BB Back Squat', 'prefix bb back → BB Back Squat');
  eq(top('BB back'), 'BB Back Squat', 'case-insensitive → BB Back Squat');
  eq(top('back squat'), 'BB Back Squat', 'word match back squat → BB Back Squat');
  eq(top('row'), 'Row', 'row → Row (erg first)');
  includes(M.rankCandidates('row', 8).map(function (x) { return x.name; }), 'BB Row', 'row also lists BB Row');
  eq(top('thruster'), 'DB Thruster', 'thruster → DB Thruster (most frequent exact)');
  eq(top('treadmill'), 'Run', 'alias treadmill → Run');
  eq(top('treadmill'), 'Run', 'alias treadmill → Run');
  var tm = M.rankCandidates('treadmill', 3)[0];
  ok(tm && tm.name === 'Run' && tm.fromAlias === true && tm.alias === 'Treadmill', 'alias cue fromAlias + alias text', JSON.stringify(tm));
  var pf = M.rankCandidates('pull up', 3)[0];
  ok(pf && pf.name === 'Pull-up', 'pull up → Pull-up via alias/word', JSON.stringify(pf));
  eq(top('GTO'), 'Plate G2O', 'GTO alias ranks Plate G2O top');
  includes(M.rankCandidates('GTO', 8).map(function (x) { return x.name; }), 'Dual DB G2O', 'GTO alias also lists Dual DB G2O');

  /* ── 6. 토큰 추출 (줄 앞 번호·개수·역할·유닛) ── */
  var line1 = '1. 120 BB Back Squat → MAX BB Push Press';
  var c1 = M.getTokenContext(line1, line1.indexOf('BB Back') + 'BB Back'.length);
  eq(c1.query, 'BB Back', 'token after "1. 120 " is BB Back');
  eq(c1.start, line1.indexOf('BB Back'), 'token start skips list marker + reps');
  eq(M.suggest(line1, line1.indexOf('BB Back') + 'BB Back'.length).items[0].name, 'BB Back Squat', 'autocomplete BB Back → BB Back Squat');
  eq(apply(line1, line1.indexOf('BB Back') + 'BB Back'.length, 'BB Back Squat'), '1. 120 BB Back Squat → MAX BB Push Press', 'replacement consumes existing tail word (no duplicate Squat)');

  var l2 = '1. 120 BB Back Squat → MAX BB Push Press';
  var c2 = M.getTokenContext(l2, l2.indexOf('MAX BB Pu') + 'MAX BB Pu'.length);
  eq(c2.query, 'BB Pu', 'MAX prefix stripped, arrow is boundary');
  eq(M.suggest(l2, l2.indexOf('MAX BB Pu') + 'MAX BB Pu'.length).items[0].name, 'BB Push Press', 'MAX BB Pu → BB Push Press');
  eq(apply(l2, l2.indexOf('MAX BB Pu') + 'MAX BB Pu'.length, 'BB Push Press'), '1. 120 BB Back Squat → MAX BB Push Press', 'replacement completes MAX BB Push Press');

  eq(c2.start, l2.indexOf('BB Pu'), 'start at BB (MAX preserved)');
  [['10 BB Back', 'BB Back'], ['8/8 KB Bulg', 'KB Bulg'], ['12/10cal Row', 'Row'], ['2000m Ski', 'Ski'],
    ['30sec Hollow Ho', 'Hollow Ho'], ['1R Sled Pu', 'Sled Pu'], ['10+ T2', 'T2'], ['20→12 BB FFE', 'BB FFE'],
    ['10cal Bike / Sk', 'Sk'], ['12/12 KB Gorilla Ro', 'KB Gorilla Ro'], ['A. 10 DB Thru', 'DB Thru'],
    ['- 6 BB Hang Clean', 'BB Hang Clean'], ['• KB Gor', 'KB Gor'], ['2. 16~18 BB Sumo', 'BB Sumo'],
    ['3. 1R: 8 BB Thr', 'BB Thr'], ['45-30-15 | cal Ro', 'Ro'], ['IGYG 10 Burpee Bar', 'Burpee Bar'],
    ['A: 20/16cal Row | B&C: IGYG 10 Burp', 'Burp'], ['6/6 Single-arm DB Pre', 'Single-arm DB Pre']
  ].forEach(function (p) {
    var t = p[0];
    var ctx = M.getTokenContext(t, t.length);
    eq(ctx.query, p[1], 'token extraction: "' + t + '" → "' + p[1] + '"');
  });

  var rep1 = M.replacementFor('10 BB Back', 10, 'BB Back Squat');
  eq(rep1, { start: 3, end: 10, insert: 'BB Back Squat' }, 'replacement span for 10 BB Back');
  eq(apply('10 BB Back', 10, 'BB Back Squat'), '10 BB Back Squat', '10 BB Back → 10 BB Back Squat');

  // 커서가 단어 중간일 때: 이미 있는 뒷단어를 중복으로 붙이지 않는다
  eq(apply('10 BB Back Squat → 20 Burpee', '10 BB Back'.length, 'BB Back Squat'), '10 BB Back Squat → 20 Burpee', 'mid-word replace does not duplicate Squat nor touch suffix');
  eq(apply('12 KB Gorilla Row | 10 Burpee', '12 KB Gor'.length, 'KB Gorilla Row'), '12 KB Gorilla Row | 10 Burpee', 'mid-word replace keeps | suffix');
  eq(apply('10 BB Back Squat', '10 BB'.length, 'BB Back Squat'), '10 BB Back Squat', 'replace right after BB keeps rest intact');

  // 구분자(& /) 합성 동작
  var cJ = '6 BB Clean & Jer';
  eq(M.suggest(cJ, cJ.length).items[0].name, 'BB Clean & Jerk', 'BB Clean & Jer → BB Clean & Jerk first');
  eq(apply(cJ, cJ.length, 'BB Clean & Jerk'), '6 BB Clean & Jerk', '& compound replaced from BB (no duplicate prefix)');
  var cS = 'DB Push/Be';
  eq(M.suggest(cS, cS.length).items[0].name, 'DB Push/Bench Press', 'DB Push/Be → DB Push/Bench Press first');
  eq(apply(cS, cS.length, 'DB Push/Bench Press'), 'DB Push/Bench Press', '/ compound replaced from DB Push/');
  var cD = 'Decline/Incl';
  eq(M.suggest(cD, cD.length).items[0].name, 'Decline/Incline Push-up', 'Decline/Incl → Decline/Incline Push-up');
  eq(apply(cD, cD.length, 'Decline/Incline Push-up'), 'Decline/Incline Push-up', '/ compound expansion works for Decline/Incline');

  // 한국어 입력 → 교체
  var k1 = '10 로잉';
  eq(M.suggest(k1, k1.length).items[0].name, 'Row', 'ko typing 로잉 → Row');
  eq(apply(k1, k1.length, 'Row'), '10 Row', 'replace 로잉 → Row');
  var k2 = 'YGIG 버피 멸망전';
  eq(M.suggest(k2, 'YGIG 버피'.length).items[0].name, 'Burpee', 'ko typing 버피 → Burpee');
  ok(M.suggest(k2, 'YGIG 버피'.length).items[0].fromAlias === true, 'ko match flagged fromAlias');

  // 한 글자 영문·빈 토큰은 띄우지 않는다
  eq(M.suggest('10 B', 4).items.length, 0, 'single latin char does not open suggestions');
  eq(M.suggest('10 ', 3).items.length, 0, 'empty token does not open suggestions');
  eq(M.suggest('10  ', 4).items.length, 0, 'whitespace token does not open suggestions');

  /* ── 7. 헤더·메모·괄호 무시 ── */
  ['Team of 3 | 10min ON / 1min OFF × 4R', 'Time Cap: 35min', 'AMRAP 30min', 'E6MOM', '※ 버피 메모',
    '[Day of Fit Test]', 'Cash-in: 200cal Erg', '40m Heavy (Hold', 'Block 1', 'Rest', 'Each Round 7:5 min'
  ].forEach(function (h) {
    var r = M.suggest(h, h.length);
    eq(r.items.length, 0, 'no suggestions in header/note/paren: "' + h + '"');
  });
  ok(M.getTokenContext('Team of 3 | 10min', 8).suppressed === true, 'header line flagged suppressed');
  ok(M.getTokenContext('※ 버피', 4).suppressed === true, 'note line flagged suppressed');
  ok(M.getTokenContext('40m Heavy (Hold', 14).suppressed === true, 'open paren flagged suppressed');
  // 헤더여도 목록 줄이면 자동완성을 막지 않는다
  eq(M.getTokenContext('1. BB Back', 10).suppressed, false, 'numbered line not suppressed');
  eq(M.getTokenContext('• KB Gor', 8).suppressed, false, 'bullet line not suppressed');

  /* ── 8. 전후 등장 이력 (±4주) ── */
  var wins = M.historyWindows('2027-01-06');
  eq(wins, [{ from: '2026-12-09', to: '2027-01-05' }, { from: '2027-01-07', to: '2027-02-03' }], 'historyWindows(2027-01-06) = ±28 days without current date');
  wins.forEach(function (w) {
    ok(M.isoDiff(w.to, w.from) + 1 <= M.RANGE_MAX_DAYS, 'window within RANGE_MAX_DAYS: ' + w.from + '~' + w.to);
    ok(!(w.from <= '2027-01-06' && '2027-01-06' <= w.to), 'window excludes current date');
  });
  eq(M.historyWindows('2027-01-01')[0], { from: '2026-12-04', to: '2026-12-31' }, 'historyWindows crosses year boundary');

  var days = {
    '2026-12-22': { classType: '컨디셔닝', title: 'Team of 3 · 8min on / 1min off x 4', body: 'A: 250m Row | B&C: IGYG 10m Burpee Broad Jump & Shuttle Run\nA: 250m Ski\nA: 500m Bike' },
    '2026-12-23': { classType: '하이브리드', title: 'Team of 3 For Time', body: 'Cash Out: 180cal Erg\n교대 시마다: 3명 모두 7 Burpee' },
    '2026-12-24': { classType: '컨디셔닝', title: 'Team of 3 · E15M 30min', body: '120cal Row/Ski | 120 Burpee Over DB' },
    '2026-12-25': { classType: '휴강', holiday: true, title: '크리스마스 휴강', body: '' },
    '2026-12-26': { classType: '하이브리드', title: 'Team of 3 · E8M 32min', body: '45-30-15 | BB Front Squat | cal Row\n45-30-15 | BB Romanian Deadlift | cal Ski\n12 BB FFE Reverse Lunge\n6 Dual DB GTO' },
    '2026-12-29': { classType: '컨디셔닝', title: 'Team of 2 · 50sec on / 5sec off x 36', body: 'BB Thruster\nBurpee Broad Jump\nRow\nBike\nSki\nRun' },
    '2027-01-02': { classType: '하이브리드', title: '', body: '-6 BB Hang Clean & Jerk -> 30sec Ski Sprint\n-6 BB Floor Press -> 30sec Tredmill Sprint\n-6 Dual DB GTO -> 30sec Bike Sprint' }
  };
  var idx = M.buildOccurrenceIndex(days);
  ok(idx.dayCount === 6, 'holiday day excluded from index', 'dayCount=' + idx.dayCount);
  ok(!(idx.byMovement.Burpee || []).some(function (o) { return o.date === '2026-12-25'; }), 'no Burpee on holiday day 12/25');
  includes(Object.keys(idx.byMovement), 'Run', 'Treadmill matched as Run in index');
  includes(Object.keys(idx.byMovement), 'Row', 'erg Row indexed');
  includes(Object.keys(idx.byMovement), 'Dual DB G2O', 'GTO normalized to G2O in index');
  includes(Object.keys(idx.byMovement), 'BB Deficit Reverse Lunge', 'FFE normalized to Deficit Reverse Lunge in index');
  ok(Object.keys(idx.byMovement).indexOf('Row Erg') < 0 && Object.keys(idx.byMovement).indexOf('Treadmill') < 0, 'no alias names in index keys');

  var oRow = M.occurrenceFor(idx, 'Row', '2026-12-26');
  eq(oRow.prev && oRow.prev.date, '2026-12-24', 'Row on 12/26: prev = 12/24 (via Row/Ski)');
  eq(oRow.prev && oRow.prev.gap, 2, 'Row on 12/26: prev gap 2');
  eq(oRow.next && oRow.next.date, '2026-12-29', 'Row on 12/26: next = 12/29');
  eq(oRow.next && oRow.next.gap, 3, 'Row on 12/26: next gap 3');
  eq(oRow.warn, true, 'Row on 12/26: ≤3일 repeat warns');
  eq(M.formatOccurrenceHint(oRow), '이전 12/24 · 다음 12/29', 'hint format both sides');
  eq(M.occurrenceWarning(oRow), '2일 전 등장 · 3일 뒤 재등장', 'warning text lists both sides');

  var oRun = M.occurrenceFor(idx, 'Run', '2027-01-03');
  eq(oRun.prev && oRun.prev.date, '2027-01-02', 'Run on 1/3: Tredmill on 1/2 counts as Run');
  eq(oRun.prev && oRun.prev.gap, 1, 'Run gap 1');
  eq(oRun.next, null, 'Run on 1/3: no next within window');
  eq(oRun.warn, true, 'Run 1 day gap warns');
  eq(M.formatOccurrenceHint(oRun), '이전 1/2 · 다음 없음', 'hint format prev only');
  eq(M.occurrenceWarning(oRun), '1일 전 등장', 'warning text prev only');

  var oSki = M.occurrenceFor(idx, 'Ski', '2026-12-26');
  eq(oSki.prev && oSki.prev.date, '2026-12-24', 'Ski on 12/26 prev 12/24');
  eq(oSki.next && oSki.next.date, '2026-12-29', 'Ski next 12/29 (before 1/2)');

  // 손대지 않은 동작은 ±4주 없음
  var oNone = M.occurrenceFor(idx, 'BB Thrusters', '2026-12-26');
  eq(M.formatOccurrenceHint(oNone), '±4주 없음', 'unknown movement hint = ±4주 없음');
  eq(oNone.warn, false, 'unknown movement no warn');
  eq(M.occurrenceWarning(oNone), '', 'unknown movement warning empty');

  // 현재 날짜 자신은 이전/다음에서 빠진다
  var onlyToday = M.buildOccurrenceIndex({ '2026-12-26': { body: 'cal Row' } });
  var oToday = M.occurrenceFor(onlyToday, 'Row', '2026-12-26');
  eq([oToday.prev, oToday.next], [null, null], 'current date excluded from prev/next');
  eq(oToday.warn, false, 'current date alone does not warn');

  // 4일 이상 간격은 경고하지 않는다
  var idx4 = M.buildOccurrenceIndex({ '2026-12-22': { body: 'Row' }, '2026-12-26': { body: 'Row' } });
  var o4 = M.occurrenceFor(idx4, 'Row', '2026-12-26');
  eq([o4.prev.gap, o4.warn], [4, false], 'gap 4 does not warn');
  eq(M.occurrenceWarning(o4), '', 'gap 4 warning empty');

  // 정규화 후 매칭: 이웃 날짜에 옛 표기(Row Erg/Treadmill/Truster)가 있어도 표준 동작으로 잡힌다
  var idxOld = M.buildOccurrenceIndex({ '2026-12-20': { body: '1. Row Erg: 16 cal | 3. Treadmill: 16 cal | 5. DB Truster' } });
  includes(Object.keys(idxOld.byMovement), 'Row', 'old Row Erg indexed as Row');
  includes(Object.keys(idxOld.byMovement), 'Run', 'old Treadmill indexed as Run');
  includes(Object.keys(idxOld.byMovement), 'DB Thruster', 'typo Truster indexed as DB Thruster');
  var oGap = M.occurrenceFor(idxOld, 'Run', '2026-12-26');
  eq(oGap.prev.gap, 6, 'Run prev 6 days ago (12/20)');

  // 부분 일치·오탐 방지
  ok(!M.hasMovement('Ring Rows and Band Upright Row', 'Row'), 'Row erg not matched inside Ring Rows/Upright Row');
  ok(!M.hasMovement('2 BB Back Squat', 'Back Squat'), 'no generic Back Squat entry to double count');
  ok(M.hasMovement('60 Burpees Over the KB', 'Burpee Over the KB'), 'plural Burpees Over the KB detected');
  ok(M.hasMovement('12 BB Back Squat', 'BB Back Squat'), 'BB Back Squat detected');
  ok(M.hasMovement('12 BB FFE Reverse Lunge', 'BB Deficit Reverse Lunge'), 'FFE variant detected as BB Deficit Reverse Lunge');
  ok(!M.hasMovement('12 BB Row', 'Row'), 'BB Row not counted as erg Row');
  var dBb = M.detectMovements('Team of 3 | 8min ON / 1min OFF × 4R\n1. 20/16cal Row | B&C: IGYG 10 Burpee Bar Touch\n2. 20/16cal Ski\n3. 20/16cal Run\n4. 20/16cal Bike');
  eq(dBb.map(function (x) { return x.name; }), ['Row', 'Burpee Bar Touch', 'Ski', 'Run', 'Bike'], 'detectMovements returns body order, unique');
  ok(dBb[0].lines[0] === '1. 20/16cal Row | B&C: IGYG 10 Burpee Bar Touch', 'detectMovements keeps matched line snippet', dBb[0].lines[0]);
  ok(!dBb.some(function (x) { return x.name === 'Team'; }), 'headers are not detected as movements');

  finish();

  function finish() {
    var passed = results.filter(function (r) { return r.ok; }).length;
    var failed = results.length - passed;
    if (typeof window !== 'undefined') window.__DOT_TEST_RESULTS = { suite: 'edit-movements', total: results.length, passed: passed, failed: failed, results: results };
    if (typeof module !== 'undefined' && module.exports) module.exports = results;
    if (typeof console !== 'undefined') {
      results.forEach(function (r) { if (!r.ok) console.error('[FAIL] ' + r.name + (r.detail ? ' — ' + r.detail : '')); });
      console.log('[edit-movements] ' + passed + '/' + results.length + ' passed' + (failed ? ' · ' + failed + ' FAILED' : ''));
    }
  }
})();
