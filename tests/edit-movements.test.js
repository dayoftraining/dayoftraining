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

  [['Row Erg', 'Row'], ['Rowing', 'Row'], ['Rower', 'Row'], ['로잉', 'Row'], ['로잉 에르그', 'Row'], ['로잉머신', 'Row'],
    ['Ski Erg', 'Ski'], ['SkiErg', 'Ski'], ['스키', 'Ski'], ['스키 에르그', 'Ski'],
    ['Treadmill', 'Treadmill'], ['Tredmill', 'Treadmill'], ['트레드밀', 'Treadmill'], ['런닝', 'Run'], ['러닝', 'Run'], ['Run Erg', 'Run'],
    ['Bike Erg', 'Bike'], ['Assault Bike', 'Bike'], ['Echo Bike', 'Bike'], ['Air Bike', 'Bike'],
    ['바이크', 'Bike'], ['에어바이크', 'Bike'], ['어썰트 바이크', 'Bike'], ['어설트바이크', 'Bike'], ['바이크 에르그', 'Bike']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'normalize erg: ' + p[0] + ' → ' + p[1]);
  });
  // '사이클' → Bike 규칙 삭제 + 한글 합성어 오탐 차단 (앞뒤에 다른 한글 음절이 붙으면 건드리지 않는다)
  [['사이클', '사이클'], ['1 사이클', '1 사이클'], ['사이클링 30분', '사이클링 30분'],
    ['러닝화', '러닝화'], ['러닝화 3켤레', '러닝화 3켤레'], ['스키니', '스키니'], ['스키점프', '스키점프'], ['스키야키', '스키야키'],
    ['덤벨로잉', '덤벨로잉'], ['산악바이크', '산악바이크'], ['트레드밀에서', '트레드밀에서'], ['런닝머신?', '런닝머신?'],
    ['"1 사이클"', '"1 사이클"']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'no false positive: ' + p[0] + ' stays');
  });
  eq(M.normalizeWithChanges('러닝화 신고 스키점프 · 1 사이클 · 스키니').count, 0, 'no changes counted for compound false positives');
  // ※ 메모 줄은 표기 정리 검사·치환 대상에서 완전히 제외한다
  eq(M.normalizeText('※ Treadmill -> Row Erg · 러닝화 · 스키니 · 1 사이클'), '※ Treadmill -> Row Erg · 러닝화 · 스키니 · 1 사이클', '※ note line is never normalized');
  var noteRes = M.normalizeWithChanges('1. Row Erg -> 16cal\n  ※ Treadmill (무동력) -> 러닝화\n2. GTO');
  eq(noteRes.text, '1. Row → 16cal\n  ※ Treadmill (무동력) -> 러닝화\n2. G2O', '※ note line stays while other lines normalize');
  ok(noteRes.changes.every(function (c) { return c.id !== 'erg-run' && c.id !== 'erg-run-nomotor' && c.id !== 'erg-run-ko'; }), '※ note line changes not counted');
  eq(M.normalizeText('1. Row Erg: 16 / 12 cal\n2. Ski Erg: 16 cal\n3. Treadmill (무동력): 16 cal\n4. Bike Erg'),
    '1. Row: 16 / 12 cal\n2. Ski: 16 cal\n3. Treadmill: 16 cal\n4. Bike',
    'normalize erg block keeps numbers/parens and rewrites names');
  // (무동력) 표시는 쓰지 않는다 — Treadmill 은 확정 표기 규칙(2026-12-27)에 따라 Treadmill, 러닝은 Run
  // 괄호 앞 공백 0개 이상 — 러닝(무동력)·런닝(무동력)·런(무동력)·Run(무동력)·Treadmill(무동력)·Tredmill(무동력)
  [['Run (무동력)', 'Run'], ['Run(무동력)', 'Run'], ['Treadmill (무동력)', 'Treadmill'], ['Treadmill(무동력)', 'Treadmill'],
    ['Tredmill (무동력)', 'Treadmill'], ['Tredmill(무동력)', 'Treadmill'], ['트레드밀(무동력)', 'Treadmill'], ['트레드밀 (무동력)', 'Treadmill'],
    ['러닝(무동력)', 'Run'], ['러닝 (무동력)', 'Run'], ['런닝(무동력)', 'Run'], ['런닝 (무동력)', 'Run'],
    ['런(무동력)', 'Run'], ['런 (무동력)', 'Run'], ['무동력 트레드밀', 'Treadmill'], ['무동력 런', 'Run'],
    ['6. Run (무동력): 16 / 12 cal', '6. Run: 16 / 12 cal'],
    ['3. Treadmill (무동력): 16 / 12 cal', '3. Treadmill: 16 / 12 cal'],
    ['3. 러닝(무동력): 16 / 12 cal', '3. Run: 16 / 12 cal'],
    ['4. 런닝 (무동력): 16 cal', '4. Run: 16 cal'],
    ['5. 런(무동력) 16cal', '5. Run 16cal'],
    ['2. Tredmill(무동력): 16 cal', '2. Treadmill: 16 cal']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'normalize no-motor run: ' + p[0] + ' → ' + p[1]);
  });
  eq(M.normalizeText('1. 러닝(무동력)\n2. 런닝(무동력)\n3. 런(무동력)\n4. Run(무동력)\n5. Treadmill(무동력)\n6. Tredmill(무동력)'),
    '1. Run\n2. Run\n3. Run\n4. Run\n5. Treadmill\n6. Treadmill', 'all (무동력) spellings collapse to Run / Treadmill');
  // Treadmill 은 확정 표기 규칙(2026-12-27)에 따라 Run 으로 바꾸지 않는다
  eq(M.normalizeWithChanges('30sec Treadmill Sprint').count, 0, 'Treadmill stays Treadmill (no erg-run rewrite)');
  eq(M.normalizeText('Treadmill (무동력) · Tredmill · 트레드밀'), 'Treadmill · Treadmill · Treadmill', 'Treadmill variants all keep Treadmill');
  eq(M.normalizeText('무동력 스프린트 런 (무동력)'), '무동력 스프린트 Run', 'edge: trailing (무동력) stripped');
  ok(M.CATALOG.every(function (e) { return !/무동력/.test(e.name); }), 'no canonical name contains (무동력)');
  ok(M.detectMovements('6. Run (무동력): 16 cal').map(function (x) { return x.name; }).join(',') === 'Run', 'Run (무동력) detected as Run');
  // 바벨·덤벨 로우(힘 동작)는 에르그 Row 로 건드리지 않는다
  eq(M.normalizeText('12 BB Row → 8 DB Pendlay Row'), '12 BB Row → 8 DB Pendlay Row', 'strength rows untouched by erg rule');
  eq(M.normalizeText('10 KB Sumo Row'), '10 KB Sumo Row', 'KB Sumo Row untouched');
  eq(M.normalizeText('12 BB Row Erg'), '12 BB Row', 'edge: Row Erg adjacent to BB still maps');

  /* ── 1b. Row 계열 힘 동작을 에르그 Row 로 오탐하지 않는다 ── */
  var STRENGTH_ROWS = ['Bent Over Row', 'BB Bent Over Row', 'DB Row', 'Ring Row', 'Ring Rows', 'Upright Row', 'TRX Row', 'KB Row',
    'BB Row', 'T-bar Row', 'Landmine Row', 'Renegade Row', 'Pendlay Row', 'Cable Row', 'Seated Row', 'Single Arm Row',
    'Meadows Row', 'Inverse Row', 'Inverted Row', 'Gorilla Row', 'Chest Supported Row', 'Seal Row',
    '10 DB Row', '12 Ring Row', '8 Upright Row', '10 TRX Row', '6 T-bar Row', '10 Landmine Row', '8 Renegade Row',
    '10 Seated Row', '12 Cable Row', '10 Meadows Row', '8 Single Arm Row', '10 Chest Supported Row', '8 Seal Row'];
  STRENGTH_ROWS.forEach(function (s) {
    ok(!M.hasMovement(s, 'Row'), 'strength row is not erg Row: ' + s, JSON.stringify(M.detectMovements(s).map(function (x) { return x.name; })));
  });
  eq(M.detectMovements('10 DB Row → 12 DB Deadlift').map(function (x) { return x.name; }), ['DB Row', 'DB DL'], 'DB Row detected as its own movement, not erg Row');
  eq(M.detectMovements('12 Bent Over Row').map(function (x) { return x.name; }), ['BB Row'], 'Bent Over Row detected as BB Row (v1.7.1)');
  eq(M.detectMovements('8 Ring Row').map(function (x) { return x.name; }), ['Ring Row'], 'Ring Row detected as Ring Row');
  eq(M.detectMovements('10 TRX Row').map(function (x) { return x.name; }), ['TRX Row'], 'TRX Row detected as TRX Row');
  eq(M.detectMovements('10 Upright Row').map(function (x) { return x.name; }), ['Upright Row'], 'Upright Row detected as Upright Row');
  // 에르그 문맥(단독·단위·구분자)만 에르그 Row 로 잡는다
  ['Row: 16 / 12 cal', '2000m Row', 'Row/Ski', '30sec Row Sprint', '250m Row', 'cal Row', 'Cal Row', '20/16cal Row',
    '2000/1800m Row/Ski', '12/10cal Row → 10 Push-up', 'Ski or Row 10 Damper Sprint', 'Ski / Row Single',
    'Row 1200/1000m', '4. Row', 'A: 250m Row | B&C: IGYG 10 Burpee', 'MAX Row', '1. Row Erg: 16 / 12 cal'
  ].forEach(function (s) {
    ok(M.hasMovement(s, 'Row'), 'erg Row kept: ' + s, JSON.stringify(M.detectMovements(s).map(function (x) { return x.name; })));
  });
  eq(M.detectMovements('2000/1800m Row/Ski\n30sec Row Sprint\nRow: 16 / 12 cal\n10 DB Row\n8 Ring Row').map(function (x) { return x.name; }),
    ['Row', 'Ski', 'DB Row', 'Ring Row'], 'mixed erg + strength rows: erg Row once, strength rows separate');
  eq(M.normalizeText('10 DB Row → 8 Ring Row → 6 Bent Over Row → 10 Upright Row → 8 TRX Row'),
    '10 DB Row → 8 Ring Row → 6 Bent Over Row → 10 Upright Row → 8 TRX Row', 'normalize leaves strength Row names intact');
  eq(M.normalizeText('덤벨 로잉 10'), '덤벨 Row 10', 'ko 로잉 normalizes to Row text');
  ok(!M.hasMovement(M.normalizeText('덤벨 로잉 10'), 'Row'), 'normalized 덤벨 Row is not erg Row');
  // H2 — 인터벌·포맷 문맥(IGYG · YG · Easy · Sprint · Buy-in · Cash-in · 유산소)의 Row 는 에르그 Row 로 잡는다
  ['IGYG Row', 'YG Row', 'IG Row', 'YGIG Row', 'IGYG: 200m Row', 'YGIG 10 Row', 'Easy Row', 'Sprint Row',
    'Buy-in Row', 'Buy-In Row', 'Buy-in: 200m Row', 'Buyin Row', 'Cash-in Row', 'Cash-In Row', 'Cash-in: 250m Row', 'Cashin Row',
    '유산소 Row', '유산소 Row 10cal'
  ].forEach(function (s) {
    ok(M.hasMovement(s, 'Row'), 'erg Row context kept (H2): ' + s, JSON.stringify(M.detectMovements(s).map(function (x) { return x.name; })));
  });
  // 근력 Row 계열은 H2 추가 패턴으로도 계속 에르그 Row 가 아니다
  ['DB Row', 'Ring Row', 'Bent Over Row', 'Single Arm Row', 'Cable Row', 'Gorilla Row', 'Chest Supported Row', 'Seal Row', 'T-bar Row',
    'KB Gorilla Row', 'KB Seesaw Row', 'Heavy Chainsaw Row', '10 Single-arm DB Row', 'BB T-bar Row', 'T Bar Row', '10 Gun Row'
  ].forEach(function (s) {
    ok(!M.hasMovement(s, 'Row'), 'strength Row not erg Row (H2): ' + s, JSON.stringify(M.detectMovements(s).map(function (x) { return x.name; })));
  });

  /* ── 1c. 동작 복수형 → 단수 통일 ── */
  [
    ['Hand-Release Push-ups', 'Hand-Release Push-up'],
    ['Hand Release Push-ups', 'Hand-Release Push-up'],
    ['10 Push-ups', '10 Push-up'],
    ['10 push ups', '10 Push-up'],
    ['12 Pushups', '12 Push-up'],
    ['10 Sit-ups', '10 Sit-up'],
    ['10 Step-ups', '10 Step-up'],
    ['Box Step-ups', 'Box Step-up'],
    ['10 V-ups', '10 V-up'],
    ['6 Pull-ups', '6 Pull-up'],
    ['60 Burpees', '60 Burpee'],
    ['60 Burpees Over the KB', '60 Burpee Over the KB'],
    ['12 DB Lunges', '12 DB Lunge'],
    ['60 DB Alternating Lunges', '60 DB Alt Lunge'],
    ['60 Single KB Lunges Thruster', '60 Single KB Lunge Thruster'],
    ['12 Air Squats', '12 Air Squat'],
    ['10 BB Back Squats', '10 BB Back Squat'],
    ['12 DB Thrusters', '12 DB Thruster'],
    ['12 Trusters', '12 Thruster'],
    ['60 KB Russian Swings', '60 KB Russian Swing'],
    ['Kettlebell Swings', 'Kettlebell Swing'],
    ['12 DB Deadlifts', '12 DB DL'],
    ['10 Box Jumps', '10 Box Jump'],
    ['10 Plate Jumps', '10 Plate Jump'],
    ['20 Wall Balls', '20 WBS'],
    ['15 Mountain Climbers', '15 Mountain Climber'],
    ['20 Flutter Kicks', '20 Flutter Kick'],
    ['20 Hollow Rocks', '20 Hollow Rock'],
    ['30 Jumping Jacks', '30 Jumping Jack'],
    ['10 Muscle-ups', '10 Muscle-up'],
    ['12 Ring Dips', '12 Ring Dip'],
    ['12 Tricep Dips', '12 Tricep Dip'],
    ['12 DB Rows', '12 DB Row'],
    ['12 Ring Rows', '12 Ring Row'],
    ['12 Bent Over Rows', '12 Bent Over Row'],
    ['10 Upright Rows', '10 Upright Row'],
    ['10 Toes to Bars', '10 T2B'],
    ['10 Toes-to-Bars', '10 T2B'],
    ['10 Chest to Bars', '10 Chest to Bar'],
    ['60 Deadball Squat Cleans', '60 MB Squat Clean'],
    ['60 Down-ups (or Sit-ups)', '60 Down-up (or Sit-up)'],
    ['10 KB Hammer Curls', '10 KB Hammer Curl'],
    ['10 Floor Leg Raises', '10 Floor Leg Raise'],
    ['10 Medball Slams', '10 MB Slam'],
    ["4 Heavy Farmer's Carries", "4 Heavy Farmer's Carry"],
    ['10 Plate Snatches', '10 Plate Snatch'],
    ['10 DB Bench Presses', '10 DB Bench Press'],
    ['10 Plank Shoulder Taps', '10 Plank Shoulder Tap'],
    ['10 Cross Toe Touches', '10 Cross Toe Touch'],
    ['10 Side Steps', '10 Side Step']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'plural → singular: ' + p[0] + ' → ' + p[1]);
  });
  // 이미 단수인 표기는 그대로 (변경 0)
  ['10 Push-up', '10 Sit-up', '10 V-up', '1 Burpee', '20 WBS', '10 Box Jump', '10 DB Thruster',
    '10 KB Swing', '60 MB Squat Clean', '10 Muscle-up', '10 T2B', "1 Heavy Farmer's Carry"
  ].forEach(function (s) {
    eq(M.normalizeWithChanges(s).count, 0, 'singular stays unchanged: ' + s);
  });
  // 단위·개수 복수형과 고정 표현은 절대 건드리지 않는다 (v1.11.0: N Rounds/Parts → NR 은 별도 규칙)
  [['20 reps', '20 reps'], ['10 mins', '10 mins'], ['30 secs', '30 secs'],
    ['4 sets', '4 sets'], ['200 meters', '200 meters'], ['50 cals', '50 cals'],
    ['10 T2B', '10 T2B'], ["4 Heavy Farmer's Carry", "4 Heavy Farmer's Carry"],
    ['Hands off the bar', 'Hands off the bar'], ['Feet together', 'Feet together'],
    ['Team of 3 | 8min ON / 1min OFF × 4R', 'Team of 3 | 8min ON / 1min OFF × 4R'],
    ['20 reps Push-ups', '20 reps Push-up'], ['1reps', '1rep'], ['1reps Push-ups', '1rep Push-up']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'plural guards: ' + p[0] + ' → ' + p[1]);
  });
  eq(M.normalizeWithChanges('20 reps · 10 mins · 30 secs · 4 sets · 200 meters · 50 cals').count, 0,
    'unit plurals produce zero plural changes');
  // ※ 메모 줄은 복수형도 건드리지 않는다
  eq(M.normalizeText('10 Push-ups\n※ 메모: Burpees · Lunges 참고'), '10 Push-up\n※ 메모: Burpees · Lunges 참고', 'plural rules skip ※ note line');
  eq(M.normalizeWithChanges('※ Push-ups and Burpees').count, 0, '※ note plural changes not counted');
  // 멱등성
  var pluralBlock = '60 Burpees Over the KB\n12 DB Thrusters\n20 Box Jumps\n10 Push-ups\n60 Single KB Lunges Thruster\n16 Toes to Bars';
  var pluralOnce = M.normalizeWithChanges(pluralBlock);
  ok(pluralOnce.count >= 6, 'plural block counts changes', 'count=' + pluralOnce.count);
  eq(pluralOnce.text, '60 Burpee Over the KB\n12 DB Thruster\n20 Box Jump\n10 Push-up\n60 Single KB Lunge Thruster\n16 T2B', 'plural block normalization result');
  eq(M.normalizeWithChanges(pluralOnce.text).count, 0, 'plural normalization is idempotent');
  // 표기 통일 결과도 사전 동작으로 매칭된다 (단/복수 같은 동작)
  eq(M.detectMovements('60 Burpees Over the KB').map(function (x) { return x.name; }), ['Burpee'], 'plural Burpees Over the KB detected as Burpee (v1.7.0 grouping)');
  eq(M.detectMovements('10 Push-ups → 10 DB Thrusters').map(function (x) { return x.name; }), ['Push-up', 'DB Thruster'], 'plural Push-ups/Thrusters detected');
  eq(M.detectMovements('10 Box Jumps').map(function (x) { return x.name; }), ['Box Jump'], 'plural Box Jumps detected');
  eq(M.detectMovements('10 KB Swings').map(function (x) { return x.name; }), ['KB Swing'], 'plural KB Swings detected');
  eq(M.detectMovements('12 Ring Rows').map(function (x) { return x.name; }), ['Ring Row'], 'plural Ring Rows detected');
  eq(M.detectMovements('10 Sit-ups').map(function (x) { return x.name; }), ['Sit-up'], 'plural Sit-ups detected');
  eq(M.detectMovements('10 Step-ups').map(function (x) { return x.name; }), ['Step-up'], 'plural Step-ups detected');
  eq(M.detectMovements('6 Pull-ups').map(function (x) { return x.name; }), ['Pull-up'], 'plural Pull-ups detected');
  eq(M.detectMovements('6 V-ups').map(function (x) { return x.name; }), ['V-up'], 'plural V-ups detected');
  eq(M.detectMovements('60 Down-ups (or Sit-ups)').map(function (x) { return x.name; }), ['Sit-up'], 'plural Down-ups/Sit-ups detects Sit-up');
  eq(M.detectMovements('10 Toes to Bars').map(function (x) { return x.name; }), ['T2B'], 'plural Toes to Bars detected as T2B');
  eq(M.canonicalName('Push-ups'), 'Push-up', 'canonicalName(Push-ups) → Push-up');
  eq(M.canonicalName('Bent Over Rows'), 'BB Row', 'canonicalName(Bent Over Rows) → BB Row (v1.7.1)');
  eq(M.canonicalName('Single KB Lunges Thruster'), 'KB Lunge Thruster', 'canonicalName(Single KB Lunges Thruster) → KB Lunge Thruster (Single grouped)');
  eq(top('Single KB Lunges'), 'Single KB Lunge Thruster', 'plural typing Single KB Lunges → Single KB Lunge Thruster');
  eq(M.detectMovements('60 Single KB Lunges Thruster').map(function (x) { return x.name; }), ['KB Lunge Thruster'], 'plural Single KB Lunges Thruster detected as grouped KB Lunge Thruster');
  eq(M.detectMovements('60 Single KB Lunge Thruster').map(function (x) { return x.name; }), ['KB Lunge Thruster'], 'singular Single KB Lunge Thruster detected as grouped KB Lunge Thruster');
  ok(M.CATALOG.every(function (e) { return !/\bLunges\b/.test(e.name); }), 'catalog names are singular (no plural Lunges)');
  // 이력 인덱스: 복수형으로 적힌 날과 단수형으로 적힌 날이 같은 동작으로 잡힌다
  var idxPlural = M.buildOccurrenceIndex({
    '2026-12-20': { body: '12 DB Thrusters\n20 Box Jumps\n60 Burpees Over the KB' },
    '2026-12-28': { body: '12 DB Thruster\n20 Box Jump\n60 Burpee Over the KB' }
  });
  includes(Object.keys(idxPlural.byMovement), 'DB Thruster', 'plural DB Thrusters indexed as DB Thruster');
  includes(Object.keys(idxPlural.byMovement), 'Box Jump', 'plural Box Jumps indexed as Box Jump');
  includes(Object.keys(idxPlural.byMovement), 'Burpee', 'plural Burpees Over the KB indexed as Burpee (v1.7.0)');
  eq((idxPlural.byMovement['Burpee'] || []).map(function (o) { return o.date; }), ['2026-12-20', '2026-12-28'], 'Burpee variants on both days merge into one Burpee index');
  var oPlural = M.occurrenceFor(idxPlural, 'DB Thruster', '2026-12-24');
  eq([oPlural.prev && oPlural.prev.date, oPlural.next && oPlural.next.date], ['2026-12-20', '2026-12-28'], 'plural + singular days match the same movement in history');

  /* ── 1d. 데드리프트 약어 통일 (DL · RDL) ── */
  [
    ['Romanian Deadlift', 'RDL'], ['Romanian Deadlifts', 'RDL'], ['Romanian DL', 'RDL'],
    ['BB Romanian Deadlift', 'BB RDL'], ['BB Romanian Deadlifts', 'BB RDL'], ['BB Romanian DL', 'BB RDL'],
    ['DB Romanian Deadlift', 'DB RDL'], ['KB Romanian Deadlift', 'KB RDL'],
    ['10 BB Romanian Deadlift → 8 DB RDL', '10 BB RDL → 8 DB RDL'],
    ['Deadlit', 'DL'], ['Deadlifts', 'DL'], ['Deadlift', 'DL'],
    ['BB Deadlift', 'BB DL'], ['BB Deadlifts', 'BB DL'], ['BB Conventional Deadlift', 'BB Conventional DL'],
    ['BB Deficit Deadlift', 'BB Deficit DL'], ['BB Sumo Deadlift', 'BB Sumo DL'],
    ['DB Deadlift', 'DB DL'], ['DB Deadlifts', 'DB DL'], ['KB Deadlift', 'KB DL'],
    ['10 Deadlifts', '10 DL'], ['6 BB SumoDL', '6 BB Sumo DL'],
    ['1. 16 BB Sumo Deadlift → 12 BB Romanian Deadlift', '1. 16 BB Sumo DL → 12 BB RDL']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'DL/RDL abbreviation: ' + p[0] + ' → ' + p[1]);
  });
  // Romanian 규칙이 Deadlift → DL 보다 먼저 (BB Romanian Deadlift → BB RDL, BB DL 아님)
  eq(M.normalizeText('BB Romanian Deadlift'), 'BB RDL', 'Romanian rule runs before Deadlift → DL');
  ok(!/Deadlift/.test(M.normalizeText('Romanian Deadlift')), 'no Deadlift left after Romanian rule');
  // 이미 약어인 표기는 그대로 (변경 0)
  ['BB DL', 'BB RDL', 'DB RDL', 'BB Conventional DL', 'BB Deficit DL', 'BB Sumo DL', 'DB DL', 'KB DL',
    'BB Sumo DL & High Pull', 'BB DL & Row', 'KB Staggered DL', 'RDL', 'DL'
  ].forEach(function (s) {
    eq(M.normalizeWithChanges(s).count, 0, 'abbreviation stays unchanged: ' + s);
  });
  // ※ 메모 줄은 데드리프트 약어도 건드리지 않는다
  eq(M.normalizeText('10 BB Deadlift\n※ BB Romanian Deadlift → BB DL 메모'), '10 BB DL\n※ BB Romanian Deadlift → BB DL 메모', '※ note line skips DL/RDL rules');
  eq(M.normalizeWithChanges('※ Deadlift · Romanian Deadlift').count, 0, '※ note DL/RDL changes not counted');
  // 변경 요약에 rdl / deadlift-dl 규칙이 잡힌다
  var dlRes = M.normalizeWithChanges('BB Romanian Deadlift\nDB Deadlift');
  eq(dlRes.text, 'BB RDL\nDB DL', 'DL/RDL block normalization result');
  eq(dlRes.changes.map(function (c) { return c.id; }), ['rdl', 'deadlift-dl'], 'DL/RDL change rule ids');
  // 멱등성
  var dlBlock = 'BB Romanian Deadlift\nBB Sumo Deadlift\nBB Deadlift\nBB Conventional Deadlift\nBB Deficit Deadlift\nDB Deadlift\nKB Deadlift\n10 Deadlit';
  var dlOnce = M.normalizeWithChanges(dlBlock);
  eq(dlOnce.text, 'BB RDL\nBB Sumo DL\nBB DL\nBB Conventional DL\nBB Deficit DL\nDB DL\nKB DL\n10 DL', 'DL/RDL block full normalization');
  eq(M.normalizeWithChanges(dlOnce.text).count, 0, 'DL/RDL normalization is idempotent');
  // 사전 표준명 · 별칭 · 한국어 키워드 · 빈도 합산
  var dlNames = M.CATALOG.map(function (e) { return e.name; });
  ['BB DL', 'BB Conventional DL', 'BB Deficit DL', 'BB RDL', 'BB Sumo DL', 'DB DL', 'KB DL',
    'BB Sumo DL & High Pull', 'BB DL & Row', 'KB Staggered DL', 'DB RDL'
  ].forEach(function (n) { includes(dlNames, n, 'catalog covers ' + n); });
  ['BB Deadlift', 'BB Conventional Deadlift', 'BB Deficit Deadlift', 'BB Romanian Deadlift', 'BB Sumo Deadlift', 'DB Deadlift', 'KB Deadlift']
    .forEach(function (n) { ok(dlNames.indexOf(n) < 0, 'old full name is not a catalog standard name: ' + n); });
  function cat(name) { return M.CATALOG.filter(function (e) { return e.name === name; })[0]; }
  ok(cat('BB DL') && cat('BB DL').aliases.indexOf('BB Deadlift') >= 0 && cat('BB DL').aliases.indexOf('Deadlift') >= 0, 'BB DL keeps Deadlift aliases');
  ok(cat('BB RDL') && cat('BB RDL').aliases.indexOf('BB Romanian Deadlift') >= 0, 'BB RDL keeps BB Romanian Deadlift alias');
  ok(cat('BB RDL') && cat('BB RDL').ko.indexOf('바벨 루마니안 데드리프트') >= 0 && cat('BB RDL').ko.indexOf('바벨 알디엘') >= 0, 'BB RDL keeps ko keywords');
  ok(cat('BB RDL').w === 3, 'BB RDL frequency sums BB Romanian Deadlift(2) + BB RDL(1) = 3', 'w=' + cat('BB RDL').w);
  ok(cat('BB Sumo DL').w === 3, 'BB Sumo DL keeps frequency 3', 'w=' + cat('BB Sumo DL').w);
  ok(cat('DB RDL') && cat('DB RDL').aliases.indexOf('DB Romanian Deadlift') >= 0 && cat('DB RDL').ko.indexOf('덤벨 루마니안 데드리프트') >= 0, 'DB RDL keeps Romanian aliases/ko');
  ok(cat('DB DL') && cat('DB DL').aliases.indexOf('DB Deadlift') >= 0 && cat('DB DL').ko.indexOf('덤벨 데드리프트') >= 0, 'DB DL keeps Deadlift alias/ko');
  ok(cat('KB DL') && cat('KB DL').aliases.indexOf('KB Deadlift') >= 0 && cat('KB DL').ko.indexOf('케틀벨 데드리프트') >= 0, 'KB DL keeps Deadlift alias/ko');
  ok(cat('BB Conventional DL') && cat('BB Conventional DL').ko.indexOf('바벨 컨벤셔널 데드리프트') >= 0, 'BB Conventional DL auto ko keyword kept');
  ok(cat('BB Deficit DL') && cat('BB Deficit DL').ko.indexOf('바벨 디피싯 데드리프트') >= 0, 'BB Deficit DL auto ko keyword kept');
  ok(cat('BB Sumo DL') && cat('BB Sumo DL').ko.indexOf('바벨 스모 데드리프트') >= 0, 'BB Sumo DL auto ko keyword kept');
  eq(M.canonicalName('BB Romanian Deadlift'), 'BB RDL', 'canonicalName(BB Romanian Deadlift) → BB RDL');
  eq(M.canonicalName('DB Romanian Deadlift'), 'DB RDL', 'canonicalName(DB Romanian Deadlift) → DB RDL');
  eq(M.canonicalName('BB Sumo Deadlift'), 'BB Sumo DL', 'canonicalName(BB Sumo Deadlift) → BB Sumo DL');
  eq(M.canonicalName('BB Deadlift'), 'BB DL', 'canonicalName(BB Deadlift) → BB DL');
  eq(M.canonicalName('BB Conventional Deadlift'), 'BB Conventional DL', 'canonicalName(BB Conventional Deadlift) → BB Conventional DL');
  eq(M.canonicalName('BB Deficit Deadlift'), 'BB DL', 'canonicalName(BB Deficit Deadlift) → BB DL (Deficit grouped)');
  eq(M.canonicalName('KB Deadlift'), 'KB DL', 'canonicalName(KB Deadlift) → KB DL');
  // 자동완성 — 풀네임·약어·한글 타이핑 모두 동작
  eq(top('Deadlift'), 'BB DL', 'autocomplete Deadlift → BB DL');
  eq(top('Deadlifts'), 'BB DL', 'autocomplete Deadlifts → BB DL');
  eq(top('BB Deadlift'), 'BB DL', 'autocomplete BB Deadlift → BB DL');
  eq(top('Romanian Deadlift'), 'BB RDL', 'autocomplete Romanian Deadlift → BB RDL');
  eq(top('BB Romanian Deadlift'), 'BB RDL', 'autocomplete BB Romanian Deadlift → BB RDL');
  eq(top('BB Sumo Deadlift'), 'BB Sumo DL', 'autocomplete BB Sumo Deadlift → BB Sumo DL');
  eq(top('DB Deadlift'), 'DB DL', 'autocomplete DB Deadlift → DB DL');
  eq(top('KB Deadlift'), 'KB DL', 'autocomplete KB Deadlift → KB DL');
  eq(top('데드리프트'), 'BB DL', 'ko autocomplete 데드리프트 → BB DL');
  eq(top('루마니안 데드리프트'), 'BB RDL', 'ko autocomplete 루마니안 데드리프트 → BB RDL');
  eq(top('덤벨 데드리프트'), 'DB DL', 'ko autocomplete 덤벨 데드리프트 → DB DL');
  eq(top('케틀벨 데드리프트'), 'KB DL', 'ko autocomplete 케틀벨 데드리프트 → KB DL');
  eq(top('BB RDL'), 'BB RDL', 'autocomplete BB RDL → BB RDL');
  eq(top('DB RDL'), 'DB RDL', 'autocomplete DB RDL → DB RDL');
  var dlCands = M.rankCandidates('Deadlift', 8).map(function (x) { return x.name; });
  includes(dlCands, 'BB RDL', 'Deadlift candidates include BB RDL');
  includes(dlCands, 'BB Sumo DL', 'Deadlift candidates include BB Sumo DL');
  includes(dlCands, 'DB DL', 'Deadlift candidates include DB DL');
  eq(apply('10 BB Roman', 11, 'BB RDL'), '10 BB RDL', 'autocomplete replace 10 BB Roman → 10 BB RDL');
  eq(apply('10 BB Dead', 10, 'BB DL'), '10 BB DL', 'autocomplete replace 10 BB Dead → 10 BB DL');

  /* ── 1e. 접두 없는 DL · RDL · Sumo DL 사전 · 정규화 · 이력 (H3) ── */
  ['DL', 'RDL', 'Sumo DL'].forEach(function (n) { includes(dlNames, n, 'bare catalog entry exists: ' + n); });
  ok(cat('DL') && cat('DL').ko.indexOf('데드리프트') >= 0, 'bare DL has ko keyword 데드리프트');
  ok(cat('RDL') && cat('RDL').ko.indexOf('알디엘') >= 0, 'bare RDL has ko keyword 알디엘');
  ok(cat('Sumo DL') && cat('Sumo DL').ko.indexOf('스모 데드리프트') >= 0, 'bare Sumo DL has ko keyword 스모 데드리프트');
  eq(M.detectMovements('10 DL').map(function (x) { return x.name; }), ['DL'], 'bare DL detected as DL');
  eq(M.detectMovements('10 RDL').map(function (x) { return x.name; }), ['RDL'], 'bare RDL detected as RDL');
  eq(M.detectMovements('10 Sumo DL').map(function (x) { return x.name; }), ['Sumo DL'], 'bare Sumo DL detected as Sumo DL');
  eq(M.detectMovements('12 BB DL → 8 DB RDL → 6 BB Sumo DL').map(function (x) { return x.name; }), ['BB DL', 'DB RDL', 'BB Sumo DL'], 'prefixed DL/RDL still detected as prefixed entries');
  eq(M.canonicalName('DL'), 'DL', 'canonicalName(DL) → DL');
  eq(M.canonicalName('RDL'), 'RDL', 'canonicalName(RDL) → RDL');
  eq(M.canonicalName('Sumo DL'), 'Sumo DL', 'canonicalName(Sumo DL) → Sumo DL');
  eq(M.canonicalName('RDLs'), 'RDL', 'canonicalName(RDLs) → RDL');
  eq(M.normalizeText('RDLs'), 'RDL', 'RDLs → RDL');
  eq(M.normalizeText('10 RDLs'), '10 RDL', '10 RDLs → 10 RDL');
  eq(M.normalizeText('BB RDLs'), 'BB RDL', 'BB RDLs → BB RDL');
  eq(M.normalizeText('Dead-lift'), 'DL', 'Dead-lift → DL');
  eq(M.normalizeText('10 Dead-lifts'), '10 DL', '10 Dead-lifts → 10 DL');
  eq(M.normalizeText('10 데드리프트'), '10 DL', '데드리프트 → DL');
  eq(M.normalizeText('데드리프트를 하다'), '데드리프트를 하다', 'ko boundary: 데드리프트를 left intact');
  eq(M.normalizeText('데드리프트\n※ 데드리프트 메모'), 'DL\n※ 데드리프트 메모', '※ note line skips 데드리프트 rule');
  eq(M.normalizeText('Romanian Deadlift'), 'RDL', 'Romanian Deadlift → RDL still takes priority over DL');
  eq(M.normalizeWithChanges('※ RDLs · Dead-lift · 데드리프트').count, 0, '※ note line skips H3 rules');
  eq(M.normalizeWithChanges('10 RDLs · Dead-lift · 데드리프트').text, '10 RDL · DL · DL', 'H3 rule block result');
  eq(M.normalizeWithChanges(M.normalizeText('10 RDLs · Dead-lift · 데드리프트')).count, 0, 'H3 normalization is idempotent');
  var dlBareIdx = M.buildOccurrenceIndex({
    '2026-12-28': { body: '10 DL\n12 RDL' },
    '2026-12-30': { body: '8 Sumo DL' },
    '2027-01-02': { body: '6 BB DL\n10 BB RDL' }
  });
  ['DL', 'RDL', 'Sumo DL', 'BB DL', 'BB RDL'].forEach(function (n) { includes(Object.keys(dlBareIdx.byMovement), n, 'bare DL index has ' + n); });
  eq((dlBareIdx.byMovement['DL'] || []).map(function (o) { return o.date; }), ['2026-12-28'], 'bare DL indexed on 12/28');
  eq((dlBareIdx.byMovement['RDL'] || []).map(function (o) { return o.date; }), ['2026-12-28'], 'bare RDL indexed on 12/28');
  eq((dlBareIdx.byMovement['Sumo DL'] || []).map(function (o) { return o.date; }), ['2026-12-30'], 'bare Sumo DL indexed on 12/30');
  eq((dlBareIdx.byMovement['BB DL'] || []).map(function (o) { return o.date; }), ['2027-01-02'], 'BB DL stays separate from bare DL');
  eq(M.occurrenceFor(dlBareIdx, 'DL', '2027-01-01').prev.date, '2026-12-28', 'bare DL: prev 12/28');
  eq(M.occurrenceFor(dlBareIdx, 'DL', '2027-01-01').next, null, 'bare DL: no next (BB DL is another movement)');
  eq(M.RANGE_MAX_DAYS, 63, 'RANGE_MAX_DAYS matches api/wod.js 63 (covers 8-week 55-day range)');
  ok(M.historyWindows('2027-01-06').every(function (w) { return M.isoDiff(w.to, w.from) + 1 <= 63; }), 'history windows fit the 63-day cap');

  /* ── 1f. 표기 통일 v1.4 — Plate Snatch · Burpee to Plate · MB · WBS · Single DB · T2B · Cash-out · Tredmill ── */
  [
    ['Plate G2O', 'Plate Snatch'], ['200 Plate G2O', '200 Plate Snatch'], ['Plate G2OH', 'Plate Snatch'], ['Plate GTO', 'Plate Snatch'], ['Plate Snatch', 'Plate Snatch'],
    ['150 Burpee on the Plate', '150 Burpee to Plate'], ['Burpees on the Plate', 'Burpee to Plate'], ['Burpee to Plate', 'Burpee to Plate'],
    ['Deadball', 'MB'], ['Dead Ball', 'MB'], ['D-Ball', 'MB'], ['D-ball', 'MB'], ['Medball', 'MB'], ['Med Ball', 'MB'],
    ['10 Deadball Over Shoulder', '10 MB Over Shoulder'], ['D-ball Lunge', 'MB Lunge'], ['15 Medball Slam', '15 MB Slam'], ['60 Deadball Squat Cleans', '60 MB Squat Clean'],
    ['10 DB Deadlift', '10 DB DL'], ['BB Sumo Deadlift', 'BB Sumo DL'], ['BB Deficit Deadlift', 'BB Deficit DL'], ['BB Romanian Deadlift', 'BB RDL'],
    ['KB Box Step up', 'KB Box Step-up'], ['KB Plate Step Up', 'KB Plate Step-up'], ['10 Push up', '10 Push-up'], ['Decline/Incline Push up', 'Decline/Incline Push-up'],
    ['Wall Ball Shot', 'WBS'], ['20 Wall Ball', '20 WBS'], ['20 Wall Balls', '20 WBS'], ['Wallball', 'WBS'], ['Wall-Ball Shot', 'WBS'],
    ['Single-arm DB OHP', 'Single DB OHP'], ['Single Arm DB Press', 'Single DB OHP'], ['OA DB Devil Press', 'Single DB Devil Press'], ['DB OA Devil Press', 'Single DB Devil Press'], ['6/6 Single-arm DB Row', '6/6 Single DB Row'],
    ['10 Toes to Bar', '10 T2B'], ['10 Toes-to-bar', '10 T2B'], ['10 Toes to Bars', '10 T2B'], ['10 One-Leg T2B', '10 One-Leg T2B'], ['T2B/K2C', 'T2B/K2C'],
    ['• Cash Out: 180cal Erg', '• Cash-out: 180cal Erg'], ['Cash out: MAX Erg', 'Cash-out: MAX Erg'], ['Cash-out: MAX Erg', 'Cash-out: MAX Erg'],
    ['Single KB Clean & Squat', 'Single KB Clean & Squat'], ['Dual DB G2O', 'Dual DB G2O'], ['20 D-Ball Squat', '20 MB Squat']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'naming v1.4: ' + p[0] + ' → ' + p[1]);
  });
  // 규칙 순서 — GTO→G2O 뒤에 Plate G2O→Plate Snatch · Romanian Deadlift→RDL 이 Deadlift→DL 보다 먼저 · Wall Ball Shot 이 Wall Ball 보다 먼저
  eq(M.normalizeWithChanges('200 Plate GTO').changes.map(function (c) { return c.id; }), ['gto', 'plate-snatch'], 'order: GTO → G2O → Plate Snatch');
  eq(M.normalizeWithChanges('BB Romanian Deadlift').changes.map(function (c) { return c.id; }), ['rdl'], 'order: Romanian Deadlift → RDL before Deadlift → DL');
  eq(M.normalizeWithChanges('20 Wall Ball Shot').changes.map(function (c) { return c.id; }), ['wallball'], 'order: Wall Ball Shot → WBS in one rule');
  eq(M.normalizeWithChanges('60 Deadball Squat Cleans').changes.map(function (c) { return c.id; }), ['mb', 'plural-cleans'], 'order: Deadball → MB then plural Cleans → Clean');
  // 오타 Tredmill → Treadmill (2026-12-27 확정 표기 규칙에 따라 Treadmill 에서 멈춘다 · Treadmill 은 유지)
  var tmRes = M.normalizeWithChanges('30sec Tredmill Sprint');
  eq(tmRes.text, '30sec Treadmill Sprint', 'Tredmill typo rule fixes spelling to Treadmill and keeps it');
  eq(tmRes.changes.map(function (c) { return c.id; }), ['tredmill'], 'Tredmill rule id counted once');
  eq([tmRes.changes[0].from, tmRes.changes[0].to], ['Tredmill', 'Treadmill'], 'Tredmill → Treadmill change summary');
  eq(M.normalizeText('Tredmill'), 'Treadmill', 'Tredmill alone becomes Treadmill');
  // ※ 메모 줄은 새 규칙도 건드리지 않는다
  eq(M.normalizeText('※ Wall Ball · Deadball · Plate G2O · Toes to Bar · Cash Out · Tredmill'), '※ Wall Ball · Deadball · Plate G2O · Toes to Bar · Cash Out · Tredmill', '※ note line skips v1.4 naming rules');
  eq(M.normalizeWithChanges('※ Wall Ball Shot · D-Ball · Burpee on the Plate · OA DB Devil Press').count, 0, '※ note v1.4 changes not counted');
  // 한글은 표기 정리에서 건드리지 않고, 한글 검색/감지는 사전으로 이어진다
  eq(M.normalizeText('월볼은 WBS · 토투바는 T2B'), '월볼은 WBS · 토투바는 T2B', 'korean words untouched by normalize');
  eq(M.detectMovements('20 월볼').map(function (x) { return x.name; }), ['WBS'], 'ko 월볼 detected as WBS');
  eq(M.detectMovements('10 토투바').map(function (x) { return x.name; }), ['T2B'], 'ko 토투바 detected as T2B');
  eq(M.detectMovements('메드볼 10').map(function (x) { return x.name; }), ['MB'], 'ko 메드볼 detected as MB');
  eq(M.detectMovements('데드볼 10').map(function (x) { return x.name; }), ['MB'], 'ko 데드볼 detected as MB');
  eq(M.detectMovements('디볼 10').map(function (x) { return x.name; }), ['MB'], 'ko 디볼 detected as MB');
  // 멱등성 — 새 규칙 결과를 다시 돌려도 변경 0
  var v14Block = '200 Plate G2O\n150 Burpee on the Plate\n10 Deadball Over Shoulder\nD-ball Lunge\n15 Medball Slam\nBB Romanian Deadlift\nKB Box Step up\nDecline/Incline Push up\n20 Wall Ball Shot\n6 OA DB Devil Press\n6/6 Single-arm DB OHP\n10 Toes to Bar\nCash Out: 180cal Erg\n30sec Tredmill Sprint';
  var v14Once = M.normalizeWithChanges(v14Block);
  eq(v14Once.text, '200 Plate Snatch\n150 Burpee to Plate\n10 MB Over Shoulder\nMB Lunge\n15 MB Slam\nBB RDL\nKB Box Step-up\nDecline/Incline Push-up\n20 WBS\n6 Single DB Devil Press\n6/6 Single DB OHP\n10 T2B\nCash-out: 180cal Erg\n30sec Treadmill Sprint', 'v1.4 block normalization result');
  ok(v14Once.count >= 14, 'v1.4 block counts changes', 'count=' + v14Once.count);
  eq(M.normalizeWithChanges(v14Once.text).count, 0, 'v1.4 normalization is idempotent');
  // 사전 인식 — 옛 표기 본문도 표준 이름으로 잡힌다
  eq(M.detectMovements('1. 10 MB Over Shoulder\n2. 20 WBS\n3. 12 T2B\n4. 8 Single DB Press\n5. 200 Plate Snatch\n6. 150 Burpee to Plate').map(function (x) { return x.name; }),
    ['MB Over Shoulder', 'WBS', 'T2B', 'DB OHP', 'Plate Snatch', 'Burpee'], 'v1.4 canonical names detected in order (v1.7.0 grouped)');
  eq(M.detectMovements('8 Deadball Over Shoulder\n15 Wall Ball\nD-ball Lunge\n10 Toes to Bar\n6 OA DB Devil Press\n200 Plate G2O').map(function (x) { return x.name; }),
    ['MB Over Shoulder', 'WBS', 'MB Lunge', 'T2B', 'DB Devil Press', 'Plate Snatch'], 'old spellings detected as v1.4 canonical names (v1.7.0 grouped)');
  eq(M.detectMovements('30 MB\n6 Medball Slam\n12 Single-arm DB Row').map(function (x) { return x.name; }),
    ['MB', 'MB Slam', 'DB Row'], 'bare MB · MB Slam · DB Row detected (Single grouped)');
  eq(M.detectMovements('10 Plate Snatch & Hold').map(function (x) { return x.name; }), ['Plate Snatch & Hold'], 'Plate Snatch & Hold stays its own movement');
  eq(M.detectMovements('6/6 Single-arm DB OHP').map(function (x) { return x.name; }), ['DB OHP'], 'Single-arm DB OHP detected as grouped DB OHP');
  eq(M.detectMovements('10 One-Leg T2B').map(function (x) { return x.name; }), ['T2B'], 'One-Leg T2B grouped as T2B');
  eq(M.detectMovements('10 T2B/K2C').map(function (x) { return x.name; }), ['T2B', 'K2C'], 'T2B/K2C detects T2B + K2C');
  eq(M.detectMovements('60 Single KB Clean & Squat').map(function (x) { return x.name; }), ['KB Clean & Squat'], 'Single KB Clean & Squat grouped as KB Clean & Squat (combo kept)');
  // 이력 인덱스 — 옛 표기와 새 표기가 같은 동작으로 묶인다
  var idxV14 = M.buildOccurrenceIndex({
    '2027-01-07': { body: '5. D-ball Clean & Squat' },
    '2027-02-02': { body: '- 150 Burpee on the Plate\n- 200 Plate G2O' },
    '2027-02-20': { body: '120 DB OA Devil Press\n15 Wall Ball MAX\n12 Toes to Bar' }
  });
  var k14 = Object.keys(idxV14.byMovement);
  ['MB Clean & Squat', 'Burpee', 'Plate Snatch', 'DB Devil Press', 'WBS', 'T2B'].forEach(function (n) { includes(k14, n, 'v1.4 index has ' + n); });
  ok(k14.indexOf('Plate G2O') < 0 && k14.indexOf('Burpee on the Plate') < 0 && k14.indexOf('Burpee to Plate') < 0 && k14.indexOf('Single-arm DB OHP') < 0 && k14.indexOf('Single DB Devil Press') < 0 && k14.indexOf('Wall Ball') < 0 && k14.indexOf('Toes to Bar') < 0 && k14.indexOf('Deadball') < 0, 'v1.4 index has no old/grouped variant names', k14.join(','));
  // canonicalName · 자동완성 · 빈도
  eq(M.canonicalName('Deadball Over Shoulder'), 'MB Over Shoulder', 'canonicalName(Deadball Over Shoulder) → MB Over Shoulder');
  eq(M.canonicalName('Wall Ball'), 'WBS', 'canonicalName(Wall Ball) → WBS');
  eq(M.canonicalName('Toes to Bar'), 'T2B', 'canonicalName(Toes to Bar) → T2B');
  eq(M.canonicalName('OA DB Devil Press'), 'DB Devil Press', 'canonicalName(OA DB Devil Press) → DB Devil Press (Single grouped)');
  eq(M.canonicalName('Plate G2O'), 'Plate Snatch', 'canonicalName(Plate G2O) → Plate Snatch');
  eq(M.canonicalName('Burpee on the Plate'), 'Burpee', 'canonicalName(Burpee on the Plate) → Burpee (v1.7.0)');
  eq(top('월볼'), 'WBS', 'ko autocomplete 월볼 → WBS');
  eq(top('토투바'), 'T2B', 'ko autocomplete 토투바 → T2B');
  eq(top('메드볼'), 'MB', 'ko autocomplete 메드볼 → MB');
  eq(top('데드볼'), 'MB', 'ko autocomplete 데드볼 → MB');
  eq(top('Wall Ball'), 'WBS', 'autocomplete Wall Ball → WBS');
  eq(top('WBS'), 'WBS', 'autocomplete WBS → WBS');
  eq(top('T2B'), 'T2B', 'autocomplete T2B → T2B');
  eq(top('Plate G2O'), 'Plate Snatch', 'autocomplete Plate G2O → Plate Snatch');
  eq(top('Deadball Over Shoulder'), 'MB Over Shoulder', 'autocomplete Deadball Over Shoulder → MB Over Shoulder');
  eq(top('Single-arm DB Press'), 'Single DB OHP', 'autocomplete Single-arm DB Press → Single DB OHP (DB Strict/Single DB Press unified to OHP)');
  includes(M.rankCandidates('월볼', 8).map(function (x) { return x.name; }), 'WBS', '월볼 candidates include WBS');
  ok(cat('WBS').w === 5, 'WBS frequency 5 (Wall Ball 5)', 'w=' + cat('WBS').w);
  ok(cat('Plate Snatch').w === 5, 'Plate Snatch frequency 5 (Plate Snatch 1 + Plate G2O 4)', 'w=' + cat('Plate Snatch').w);
  ok(cat('Burpee to Plate').w === 5, 'Burpee to Plate frequency 5 (old Burpee on the Plate)', 'w=' + cat('Burpee to Plate').w);
  ok(cat('MB Over Shoulder').w === 4, 'MB Over Shoulder frequency 4', 'w=' + cat('MB Over Shoulder').w);
  ok(cat('Single DB Row').w === 2, 'Single DB Row frequency 2', 'w=' + cat('Single DB Row').w);

  /* ── 2. 오타 · 변형 · 화살표 ── */
  [['6 Dual DB GTO', '6 Dual DB G2O'], ['200 Plate GTO', '200 Plate Snatch'],
    ['12 BB FFE Reverse Lunge', '12 BB Deficit Reverse Lunge'],
    ['DB Goblot Squat', 'DB Goblet Squat'], ['12 Truster', '12 Thruster'], ['12 Trusters', '12 Thruster'],
    ['Suttle run', 'Shuttle run'], ['10 Demper Sprint', '10 Damper Sprint'], ['Abmat Sit-up', 'AbMat Sit-up'],
    ['10 Push up', '10 Push-up'], ['10 push up', '10 Push-up'], ['Push ups', 'Push-up'],
    ['5 Hand Release Push-up', '5 Hand-Release Push-up'],
    ['10 Sit up', '10 Sit-up'], ['Box Step up', 'Box Step-up'], ['Box Step Up', 'Box Step-up'],
    ['10 V up', '10 V-up'], ['6 Pull up', '6 Pull-up'],
    ['10 Deadlit', '10 DL'], ['6/6 KB Staggerd DL', '6/6 KB Staggered DL'], ['Syncro Burpees', 'Synchro Burpee'],
    ['Heavy ChainSaw Row', 'Heavy Chainsaw Row'], ['6 BB SumoDL', '6 BB Sumo DL'], ['6 sumoDL', '6 BB Sumo DL'.replace('BB ', '')],
    ['BOX Jump', 'Box Jump'], ['Over head Squat', 'Overhead Squat'], ['hallow hold', 'Hollow hold'],
    ['Team of 2 1reps IGYG', 'Team of 2 1rep IGYG'],
    ['6 BB Floor Press -> 30sec Tredmill Sprint', '6 BB Floor Press → 30sec Treadmill Sprint'],
    ['20 <-> 30', '20 ↔ 30'],
    ['D-ball Squat', 'MB Squat'], ['D-Ball Over Shoulder', 'MB Over Shoulder'],
    ['20 Wall Ball Shot', '20 WBS'], ['Burpee Bar(chest) touch', 'Burpee Bar Touch'],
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
  ['BB Back Squat', 'DB Thruster', 'KB Gorilla Row', 'MB Over Shoulder', 'Plate Snatch', 'Burpee Broad Jump',
    'WBS', 'Sled Push', "Heavy Farmer's Carry", 'T2B', 'Hand-Release Push-up', 'Dual DB G2O', 'BB T-bar Row',
    'MB', 'MB Slam', 'MB Squat', 'MB Clean & Squat', 'Burpee to Plate', 'Single DB OHP', 'DB OHP', 'Single DB Row', 'Single DB Devil Press', 'Bench Hop', 'High Pull'
  ].forEach(function (n) { includes(names, n, 'catalog covers ' + n); });
  ok(names.indexOf('Row Erg') < 0 && names.indexOf('Treadmill') < 0, 'no alias forms in canonical catalog');
  ok(!/GTO/.test(names.join('|')) && !/D-Ball|D-ball/.test(names.join('|')), 'no old typo spellings in catalog names');
  ok(!/Truster|Goblot|Abmat|Push up|Sit up|Step up|V up|Deadlit|Deadlift|Syncro|ChainSaw|Deadball|Medball|Wall Ball|Single-arm|Plate G2O|Toes to Bar|Burpee on the Plate/.test(names.join('|')), 'catalog names are normalized forms');
  // 클로드 리뷰 반영 — 누락된 주요 크로스핏/센터 동작 추가
  ['DB Row', 'BB Row', 'Ring Row', 'Upright Row', 'TRX Row', 'Front Squat', 'Overhead Squat',
    'DB DL', 'KB DL', 'KB Row', 'Inverted Row', 'Renegade Row'
  ].forEach(function (n) {
    includes(names, n, 'catalog covers review addition ' + n);
  });
  ok(M.CATALOG.some(function (e) { return e.name === 'BB Row' && e.aliases.indexOf('Bent Over Row') >= 0; }), 'BB Row has alias Bent Over Row');
  ok(!M.CATALOG.some(function (e) { return e.name === 'BB Bent Over Row'; }), 'BB Bent Over Row is merged into BB Row (v1.7.1)');
  eq(M.canonicalName('bent over row'), 'BB Row', 'canonicalName(Bent Over Row) → BB Row (v1.7.1)');
  eq(M.canonicalName('덤벨 로우'), 'DB Row', 'canonicalName(덤벨 로우) → DB Row');
  eq(M.canonicalName('db row'), 'DB Row', 'canonicalName(db row) → DB Row');
  eq(M.canonicalName('ring row'), 'Ring Row', 'canonicalName(ring row) → Ring Row');
  eq(M.canonicalName('trx row'), 'TRX Row', 'canonicalName(trx row) → TRX Row');
  eq(M.canonicalName('front squat'), 'Front Squat', 'canonicalName(front squat) → Front Squat');
  eq(M.canonicalName('overhead squat'), 'Overhead Squat', 'canonicalName(overhead squat) → Overhead Squat');
  eq(M.canonicalName('db deadlift'), 'DB DL', 'canonicalName(db deadlift) → DB DL');
  eq(M.canonicalName('kb deadlift'), 'KB DL', 'canonicalName(kb deadlift) → KB DL');
  ok(!/DB Row|Ring Row|TRX Row|Upright Row|Bent Over Row|Front Squat|Overhead Squat/.test(names.filter(function (n) { return /무동력/.test(n); }).join('|')), 'no added name contains (무동력)');
  eq(top('덤벨 로우'), 'DB Row', 'ko 덤벨 로우 → DB Row');
  eq(top('링 로우'), 'Ring Row', 'ko 링 로우 → Ring Row');
  eq(top('TRX 로우'), 'TRX Row', 'ko TRX 로우 → TRX Row');
  eq(top('오버헤드 스쿼트'), 'Overhead Squat', 'ko 오버헤드 스쿼트 → Overhead Squat');
  eq(top('프론트 스쿼트'), 'Front Squat', 'ko 프론트 스쿼트 → Front Squat');
  eq(top('덤벨 데드리프트'), 'DB DL', 'ko 덤벨 데드리프트 → DB DL');
  eq(top('케틀벨 데드리프트'), 'KB DL', 'ko 케틀벨 데드리프트 → KB DL');
  eq(top('벤트오버 로우'), 'BB Row', 'ko 벤트오버 로우 → BB Row (v1.7.1)');
  eq(top('업라이트 로우'), 'Upright Row', 'ko 업라이트 로우 → Upright Row');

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
  eq(top('GTO'), 'Plate Snatch', 'GTO alias ranks Plate Snatch top');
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

  // 줄 중간 수정 중복 방지 — 중간 단어가 빠진 채 뒤 단어가 떨어져 있어도 중복으로 붙이지 않는다
  eq(apply('20 BB Squat', '20 BB'.length, 'BB Back Squat'), '20 BB Back Squat', '20 BB| Squat + BB Back Squat → no Squat Squat');
  eq(apply('20 BB Squat → 10 Burpee', '20 BB'.length, 'BB Back Squat'), '20 BB Back Squat → 10 Burpee', 'off-set duplicate keeps arrow suffix');
  eq(M.replacementFor('20 BB Squat', '20 BB'.length, 'BB Back Squat'), { start: 3, end: 11, insert: 'BB Back Squat' }, 'replacement span covers off-set duplicate Squat');
  eq(apply('20 BBSquat', '20 BB'.length, 'BB Back Squat'), '20 BB Back Squat', '20 BB|Squat (caret inside word) → no Squat Squat');
  eq(apply('20 BB Squat', '20 BB'.length, 'BB Back Squat'), '20 BB Back Squat', '20 BB| Squat (space + tail word) → no Squat Squat');
  eq(apply('20 BB Squat | 10 Burpee', '20 BB'.length, 'BB Back Squat'), '20 BB Back Squat | 10 Burpee', 'duplicate consumed only up to | boundary');
  eq(apply('20 BB Back Squat', '20 BB'.length, 'BB Back Squat'), '20 BB Back Squat', 'fully typed tail still not duplicated');
  eq(apply('8 DB Press', '8 DB'.length, 'DB Push Press'), '8 DB Push Press', 'DB Press + DB Push Press keeps single Press');
  eq(apply('12 KB Row → 10 Burpee', '12 KB'.length, 'KB Row'), '12 KB Row → 10 Burpee', 'adjacent full tail already handled (no regression)');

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
  includes(Object.keys(idx.byMovement), 'DB G2O', 'GTO normalized to G2O in index (Dual grouped)');
  includes(Object.keys(idx.byMovement), 'BB Reverse Lunge', 'FFE normalized to Deficit Reverse Lunge then grouped to BB Reverse Lunge in index');
  ok(Object.keys(idx.byMovement).indexOf('Row Erg') < 0 && Object.keys(idx.byMovement).indexOf('Treadmill') < 0, 'no alias names in index keys');

  var oRow = M.occurrenceFor(idx, 'Row', '2026-12-26');
  eq(oRow.prev && oRow.prev.date, '2026-12-24', 'Row on 12/26: prev = 12/24 (via Row/Ski)');
  eq(oRow.prev && oRow.prev.gap, 2, 'Row on 12/26: prev gap 2');
  eq(oRow.next && oRow.next.date, '2026-12-29', 'Row on 12/26: next = 12/29');
  eq(oRow.next && oRow.next.gap, 3, 'Row on 12/26: next gap 3');
  // 에르그 4종은 3일 내 재등장 경고에서 빠진다 — 이력 날짜·간격은 그대로
  eq(oRow.warn, false, 'erg Row on 12/26: ≤3일 repeat does not warn');
  eq(oRow.erg, true, 'erg Row flagged as erg');
  eq(M.formatOccurrenceHint(oRow), '이전 12/24 · 다음 12/29', 'erg Row hint still shows dates');
  eq(M.occurrenceWarning(oRow), '', 'erg Row has no warning text');

  var oRun = M.occurrenceFor(idx, 'Run', '2027-01-03');
  eq(oRun.prev && oRun.prev.date, '2027-01-02', 'Run on 1/3: Tredmill on 1/2 counts as Run');
  eq(oRun.prev && oRun.prev.gap, 1, 'Run gap 1');
  eq(oRun.next, null, 'Run on 1/3: no next within window');
  eq(oRun.warn, false, 'erg Run 1 day gap does not warn');
  eq(M.formatOccurrenceHint(oRun), '이전 1/2 · 다음 없음', 'erg Run hint still shows prev date');
  eq(M.occurrenceWarning(oRun), '', 'erg Run warning text empty');
  ['Row', 'Ski', 'Run', 'Bike'].forEach(function (n) { ok(M.isErgName(n), n + ' is erg (warning-exempt)'); });
  ok(!M.isErgName('BB Back Squat') && !M.isErgName('DB Row'), 'non-erg movements are not exempt');

  /* ── 1-z. 버피 계열 판정 (v1.8.4 주기표 '에르그·버피 제외' 토글) ── */
  ['Burpee', 'Half Burpee', 'Burpee Broad Jump', 'Burpee Bar Touch', 'Burpee Over DB',
    'Burpee Over the KB', 'Burpee to Plate', 'Synchro Burpee'].forEach(function (n) {
    ok(M.isBurpeeFamilyName(n), 'burpee family: ' + n);
  });
  ['Burpee Box Jump', 'Burpee Bench Hop', 'MB Over Shoulder & Half Burpee', 'MB Over Shoulder', 'Box Jump',
    'Box Jump Over', 'Bench Hop', 'BB Back Squat', 'Burpee Pull-up', ''].forEach(function (n) {
    ok(!M.isBurpeeFamilyName(n), 'NOT burpee family (no false positive): ' + n);
  });
  // 집계 그룹에서 실제로 나오는 이름은 Burpee 하나로 모이고, 복합 분리의 다른 동작은 남는다
  var bCounts = M.detectMovements('1. 10 Burpee\n2. 8 Burpee Box Jump\n3. 6 Half Burpee\n4. 10 Box Jump');
  var bNames = bCounts.map(function (f) { return f.name; });
  ok(bNames.indexOf('Burpee') >= 0 && bNames.indexOf('Box Jump') >= 0 && bNames.indexOf('Half Burpee') < 0,
    'detectMovements groups Half Burpee into Burpee and keeps Box Jump separate', bNames);
  var oSq = M.occurrenceFor(idx, 'Dual DB G2O', '2026-12-28');
  eq([oSq.prev && oSq.prev.gap, oSq.warn], [2, true], 'non-erg movement within 3 days still warns');
  eq(M.occurrenceWarning(oSq), '2일 전 등장', 'non-erg warning text kept');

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

  // 데드리프트 약어 통일 — 옛날 풀네임과 새 약어가 같은 동작으로 이력에 묶인다
  var idxDl = M.buildOccurrenceIndex({
    '2026-12-20': { body: '1. 10 BB Romanian Deadlift (70/50/35kg)' },
    '2026-12-22': { body: '16~18 BB Sumo Deadlift' },
    '2026-12-24': { body: '2. BB Deadlift' },
    '2026-12-27': { body: '10→6 BB Deficit Deadlift\n3 BB Conventional Deadlift' },
    '2026-12-28': { body: '16 DB Deadlift\n12 KB Deadlift' },
    '2026-12-29': { body: 'A. 10 BB Back Squat → 10 BB RDL or Rest' },
    '2026-12-31': { body: 'A. 16~18 BB Sumo DL' },
    '2027-01-02': { body: '2. BB DL' },
    '2027-01-03': { body: '16 DB RDL\n12 KB DL' },
    '2027-01-04': { body: '6 BB DL & Row\n8 BB Sumo DL & High Pull' }
  });
  var dlKeys = Object.keys(idxDl.byMovement);
  ['BB RDL', 'BB Sumo DL', 'BB DL', 'BB Conventional DL', 'DB DL', 'KB DL', 'DB RDL', 'BB Row', 'High Pull']
    .forEach(function (n) { includes(dlKeys, n, 'deadlift abbreviation index has ' + n); });
  ok(dlKeys.indexOf('BB Romanian Deadlift') < 0 && dlKeys.indexOf('BB Deadlift') < 0 && dlKeys.indexOf('BB Sumo Deadlift') < 0, 'no old deadlift full names in index keys');
  ok(dlKeys.indexOf('BB Deficit DL') < 0 && dlKeys.indexOf('BB DL & Row') < 0 && dlKeys.indexOf('BB Sumo DL & High Pull') < 0, 'v1.7.0: Deficit DL / compound rows are grouped or split in index keys', dlKeys.join(','));
  eq(M.occurrenceFor(idxDl, 'BB RDL', '2026-12-25').prev.date, '2026-12-20', 'BB RDL: old BB Romanian Deadlift on 12/20 is prev');
  eq(M.occurrenceFor(idxDl, 'BB RDL', '2026-12-25').next.date, '2026-12-29', 'BB RDL: new BB RDL on 12/29 is next');
  eq(M.occurrenceFor(idxDl, 'BB RDL', '2026-12-25').prev.gap, 5, 'BB RDL prev gap 5 (12/20 → 12/25)');
  eq(M.occurrenceFor(idxDl, 'BB Sumo DL', '2026-12-26').prev.date, '2026-12-22', 'BB Sumo DL: old BB Sumo Deadlift on 12/22 is prev');
  eq(M.occurrenceFor(idxDl, 'BB Sumo DL', '2026-12-26').next.date, '2026-12-31', 'BB Sumo DL: new BB Sumo DL on 12/31 is next');
  eq(M.occurrenceFor(idxDl, 'BB DL', '2026-12-26').prev.date, '2026-12-24', 'BB DL: old BB Deadlift on 12/24 is prev');
  eq(M.occurrenceFor(idxDl, 'BB DL', '2026-12-26').next.date, '2026-12-27', 'BB DL: BB Deficit Deadlift on 12/27 groups into BB DL (next)');
  eq((idxDl.byMovement['BB DL'] || []).map(function (o) { return o.date; }), ['2026-12-24', '2026-12-27', '2027-01-02', '2027-01-04'], 'BB DL index merges BB Deadlift + BB Deficit DL + BB DL + BB DL & Row split');
  eq((idxDl.byMovement['BB Row'] || []).map(function (o) { return o.date; }), ['2027-01-04'], 'BB DL & Row split adds BB Row on 1/4');
  eq((idxDl.byMovement['High Pull'] || []).map(function (o) { return o.date; }), ['2027-01-04'], 'BB Sumo DL & High Pull split adds High Pull on 1/4');
  eq(M.occurrenceFor(idxDl, 'DB DL', '2026-12-30').prev.date, '2026-12-28', 'DB DL: old DB Deadlift indexed');
  eq(M.occurrenceFor(idxDl, 'KB DL', '2026-12-29').prev.date, '2026-12-28', 'KB DL: old KB Deadlift prev 12/28');
  eq(M.occurrenceFor(idxDl, 'KB DL', '2026-12-29').next.date, '2027-01-03', 'KB DL: new KB DL next 1/3');
  eq(M.occurrenceFor(idxDl, 'DB RDL', '2027-01-01').next.date, '2027-01-03', 'DB RDL: new DB RDL indexed');
  eq(M.occurrenceFor(idxDl, 'BB Deficit DL', '2026-12-30').prev.date, '2026-12-27', 'BB Deficit DL groups into BB DL: prev 12/27');
  eq(M.occurrenceFor(idxDl, 'BB Conventional DL', '2026-12-30').prev.date, '2026-12-27', 'BB Conventional DL: old BB Conventional Deadlift indexed');
  // v1.7.0 복합 동작 분리 — 긴 이름 하나로 삼키지 않고 구성 동작 둘로 나눠 센다
  eq(M.detectMovements('6 BB DL & Row').map(function (x) { return x.name; }), ['BB DL', 'BB Row'], 'BB DL & Row splits into BB DL + BB Row');
  eq(M.detectMovements('8 BB Sumo DL & High Pull').map(function (x) { return x.name; }), ['BB Sumo DL', 'High Pull'], 'BB Sumo DL & High Pull splits into BB Sumo DL + High Pull');
  // 옛 표기가 한 문장에 섞여 있어도 같은 동작으로 잡힌다
  ok(M.hasMovement('10 BB Romanian Deadlift', 'BB RDL'), 'old BB Romanian Deadlift detected as BB RDL');
  ok(M.hasMovement('16~18 BB Sumo Deadlift', 'BB Sumo DL'), 'old BB Sumo Deadlift detected as BB Sumo DL');
  ok(M.hasMovement('2. BB Deadlift', 'BB DL'), 'old BB Deadlift detected as BB DL');
  ok(M.hasMovement('DB Romanian Deadlift', 'DB RDL'), 'DB Romanian Deadlift detected as DB RDL');
  ok(!M.hasMovement('BB RDL', 'BB DL'), 'BB RDL is not counted as BB DL');

  // 부분 일치·오탐 방지
  ok(!M.hasMovement('Ring Rows and Band Upright Row', 'Row'), 'Row erg not matched inside Ring Rows/Upright Row');
  ok(!M.hasMovement('2 BB Back Squat', 'Back Squat'), 'no generic Back Squat entry to double count');
  ok(M.hasMovement('60 Burpees Over the KB', 'Burpee Over the KB'), 'plural Burpees Over the KB detected');
  ok(M.hasMovement('12 BB Back Squat', 'BB Back Squat'), 'BB Back Squat detected');
  ok(M.hasMovement('12 BB FFE Reverse Lunge', 'BB Deficit Reverse Lunge'), 'FFE variant detected as BB Deficit Reverse Lunge');
  ok(!M.hasMovement('12 BB Row', 'Row'), 'BB Row not counted as erg Row');
  var dBb = M.detectMovements('Team of 3 | 8min ON / 1min OFF × 4R\n1. 20/16cal Row | B&C: IGYG 10 Burpee Bar Touch\n2. 20/16cal Ski\n3. 20/16cal Run\n4. 20/16cal Bike');
  eq(dBb.map(function (x) { return x.name; }), ['Row', 'Burpee', 'Ski', 'Run', 'Bike'], 'detectMovements returns body order, unique (Burpee Bar Touch → Burpee)');
  ok(dBb[0].lines[0] === '1. 20/16cal Row | B&C: IGYG 10 Burpee Bar Touch', 'detectMovements keeps matched line snippet', dBb[0].lines[0]);
  ok(!dBb.some(function (x) { return x.name === 'Team'; }), 'headers are not detected as movements');

  /* ── 9. 번호 매기기 (- 목록 → 1. 2. 3.) ── */
  function num(text) { return M.numberLists(text); }
  var n1 = num('- Burpee\n- Row\n- Ski');
  eq(n1.text, '1. Burpee\n2. Row\n3. Ski', 'numbering: plain - list becomes 1. 2. 3.');
  eq(n1.count, 3, 'numbering: counts 3 converted lines');
  eq(n1.changes.map(function (c) { return c.after; }), ['1. Burpee', '2. Row', '3. Ski'], 'numbering: changes list before/after');
  eq(n1.changes[0].before, '- Burpee', 'numbering: change keeps before text');

  var g6 = '-6 BB Hang Clean & Jerk -> 30sec Ski Sprint\n-6 BB Floor Press -> 30sec Tredmill Sprint\n-6 Dual DB GTO -> 30sec Bike Sprint';
  var n6 = num(g6);
  eq(n6.text, '1. 6 BB Hang Clean & Jerk -> 30sec Ski Sprint\n2. 6 BB Floor Press -> 30sec Tredmill Sprint\n3. 6 Dual DB GTO -> 30sec Bike Sprint', 'numbering: center style -6 BB … → 1. 6 BB …');
  eq(n6.count, 3, 'numbering: G6 center style count 3');
  eq(num('• Burpee\n– Row\n• Ski').text, '1. Burpee\n2. Row\n3. Ski', 'numbering: • and – bullets');
  eq(num('-Burpee\n-Row').text, '1. Burpee\n2. Row', 'numbering: bullet without space');

  // 같은 블록에 2개 이상일 때만
  var nSingle = num('- Burpee\n\n- Row\n- Ski');
  eq(nSingle.text, '- Burpee\n\n1. Row\n2. Ski', 'numbering: lone - item in its own block is left alone');
  eq(nSingle.count, 2, 'numbering: only the 2-item block converted');
  eq(num('- Burpee').count, 0, 'numbering: single item total → 0 changes');

  // 제외: ->, ---, 구분선, 범위(-21-15-9 / 21-15-9)
  eq(num('-> 10 Burpee\n- Row\n- Ski').text, '-> 10 Burpee\n1. Row\n2. Ski', 'numbering: -> line kept as boundary');
  eq(num('---\n- Row\n- Ski').text, '---\n1. Row\n2. Ski', 'numbering: --- separator kept');
  eq(num('───\n- Row\n- Ski').text, '───\n1. Row\n2. Ski', 'numbering: ─── separator kept');
  var nRange = num('-21-15-9 Burpee\n-6 BB Hang Clean\n-6 BB Front Squat');
  eq(nRange.text, '-21-15-9 Burpee\n1. 6 BB Hang Clean\n2. 6 BB Front Squat', 'numbering: -21-15-9 range excluded, -6 center items numbered from 1');
  eq(num('- 21-15-9 Burpee\n- Row\n- Ski').text, '- 21-15-9 Burpee\n1. Row\n2. Ski', 'numbering: "- 21-15-9" range excluded');
  eq(num('21-15-9 Burpee\n- Row\n- Ski').text, '21-15-9 Burpee\n1. Row\n2. Ski', 'numbering: 21-15-9 range line is boundary');
  // M6 — 숫자 2개짜리 '- 10-12 Press' 는 범위가 아니라 목록 항목이라 정상 번호 매기기 대상
  eq(num('- 10-12 Press\n- Row\n- Ski').text, '1. 10-12 Press\n2. Row\n3. Ski', 'numbering (M6): "- 10-12 Press" (two numbers) is numbered, not skipped');
  eq(num('- 10-12 Press\n- 10-12 Jump').count, 2, 'numbering (M6): two-number hyphen lines both converted');
  eq(num('- 45-30-15 Burpee\n- Row\n- Ski').text, '- 45-30-15 Burpee\n1. Row\n2. Ski', 'numbering (M6): three-number range "- 45-30-15" still excluded');
  eq(num('45-30-15 Burpee\n- Row\n- Ski').text, '45-30-15 Burpee\n1. Row\n2. Ski', 'numbering (M6): bare three-number range still boundary');
  eq(num('----\n- Row\n- Ski').text, '----\n1. Row\n2. Ski', 'numbering: ---- separator kept');

  // 들여쓰기 하위 항목·※ 메모 줄: 그대로 두고 번호 카운트는 이어감
  var nSub = num('- Squat\n  - pause 2s\n  - belt\n※ 무게 60kg\n- Bench\n\t- note\n- Row');
  eq(nSub.text, '1. Squat\n  - pause 2s\n  - belt\n※ 무게 60kg\n2. Bench\n\t- note\n3. Row', 'numbering: indented sub items & ※ notes stay, count continues');
  eq(nSub.count, 3, 'numbering: sub/note lines not counted as changes');

  // 빈 줄·헤더에서 1부터 다시 시작
  var nBlocks = num('- Burpee\n- Row\n\n- Ski\n- Row\n\nTeam of 3\n- Row\n- Run\n\nBlock 1\n- Bike\n- Burpee\n\nAMRAP 12min\n- Row\n- Ski\n\nEMOM 10\n- Burpee\n- Row\n\nFor Time\n- Squat\n- Clean\n\nFinisher\n- Row\n- Ski');
  eq(nBlocks.text, '1. Burpee\n2. Row\n\n1. Ski\n2. Row\n\nTeam of 3\n1. Row\n2. Run\n\nBlock 1\n1. Bike\n2. Burpee\n\nAMRAP 12min\n1. Row\n2. Ski\n\nEMOM 10\n1. Burpee\n2. Row\n\nFor Time\n1. Squat\n2. Clean\n\nFinisher\n1. Row\n2. Ski', 'numbering: restarts at 1 after blank line and headers (Team of/Block/AMRAP/EMOM/For Time/Finisher)');
  eq(nBlocks.count, 16, 'numbering: blocks total count');
  eq(num('- Row\nTeam of 3\n- Ski\n- Bike').text, '- Row\nTeam of 3\n1. Ski\n2. Bike', 'numbering: header without blank line also restarts (lone item stays as is)');

  // 기존 번호가 섞인 묶음 → 바꾸지 않고 건너뜀 안내
  var nMixed = num('- Burpee\n- Row\n1. Squat');
  eq(nMixed.text, '- Burpee\n- Row\n1. Squat', 'numbering: mixed with existing number stays untouched');
  eq(nMixed.count, 0, 'numbering: mixed block no changes');
  eq(nMixed.skippedMixed, 1, 'numbering: mixed block counted as skipped');
  eq(nMixed.skippedMessage, '기존 번호가 섞여 건너뜀', 'numbering: skip message');
  eq(nMixed.hasSuggestion, true, 'numbering: mixed skip still produces a notice');
  var nMixed2 = num('1. Burpee\n2) Row\n- Ski\n- Bike');
  eq(nMixed2.text, '1. Burpee\n2) Row\n- Ski\n- Bike', 'numbering: existing 1. / 2) + trailing bullets are skipped');
  eq([nMixed2.count, nMixed2.skippedMixed], [0, 1], 'numbering: mixed block 2 skipped');
  eq(num('- Burpee\nA. Squat').skippedMixed, 1, 'numbering: lettered list mixed counts as existing numbering');
  var nPart = num('- Burpee\n- Row\n\n- Ski\n- Bike\n2. Squat');
  eq(nPart.text, '1. Burpee\n2. Row\n\n- Ski\n- Bike\n2. Squat', 'numbering: clean blocks convert while mixed block skipped');
  eq([nPart.count, nPart.skippedMixed], [2, 1], 'numbering: partial apply counts');
  eq(nPart.skippedMessage, '기존 번호가 섞여 건너뜀', 'numbering: partial apply shows skipped notice');

  // 멱등성 — 한 번 번호를 매긴 본문은 다시 돌려도 바뀌지 않는다
  var nAgain = num(n6.text);
  eq(nAgain.count, 0, 'numbering: idempotent (numbered text has no suggestion)');
  eq(nAgain.skippedMixed, 0, 'numbering: idempotent has no mixed skip');
  eq(nAgain.hasSuggestion, false, 'numbering: numbered text hides banner suggestion');
  eq(num('').hasSuggestion, false, 'numbering: empty text → no suggestion');
  eq(num('plain text only\nsecond line').hasSuggestion, false, 'numbering: plain text → no suggestion');
  // 번호 매기기 뒤에 표기 정리가 원문 표기를 그대로 고치도록 조합
  eq(M.normalizeText(n6.text), '1. 6 BB Hang Clean & Jerk → 30sec Ski Sprint\n2. 6 BB Floor Press → 30sec Treadmill Sprint\n3. 6 Dual DB G2O → 30sec Bike Sprint', 'numbering then normalize keeps numbers and normalizes terms');

  /* ── 8. v1.5.0 표기 규칙 관리 — 내장 규칙 ON/OFF · 코치 추가 규칙(평문 escapeRegex) · Treadmill 유지 ── */
  M.setRuleSettings({});
  ok(typeof M.escapeRegex === 'function' && typeof M.setRuleSettings === 'function' && typeof M.getBuiltinRules === 'function', 'v1.5.0 rule settings API exposed');
  var builtins = M.getBuiltinRules();
  ok(Array.isArray(builtins) && builtins.length > 60, 'getBuiltinRules lists built-in rules', 'count=' + (builtins && builtins.length));
  ok(builtins.every(function (r) { return r.id && r.label; }), 'every builtin rule has id and label');
  ['deadlift-dl', 'mb', 'wallball', 'plate-snatch', 'burpee-to-plate', 'cash-out', 'treadmill-ko', 'erg-run'].forEach(function (id) {
    ok(builtins.some(function (r) { return r.id === id; }), 'builtin list includes ' + id);
  });
  ok(!builtins.some(function (r) { return r.id === 'legacy-erg-run'; }), 'no stray builtin id');
  eq(M.escapeRegex('a.b+c*d?e^f$g(h)[i]{j}|k\\l'), 'a\\.b\\+c\\*d\\?e\\^f\\$g\\(h\\)\\[i\\]\\{j\\}\\|k\\\\l', 'escapeRegex escapes every RE metacharacter');

  // 내장 규칙 끄기 — builtin:deadlift-dl 을 끄면 Deadlift 가 바뀌지 않는다
  M.setRuleSettings({ disabled: ['deadlift-dl'] });
  eq(M.normalizeText('BB Deadlift'), 'BB Deadlift', 'disabled builtin rule is not applied');
  eq(M.normalizeText('BB Back Squat · Push up'), 'BB Back Squat · Push-up', 'other builtin rules still applied');
  M.setRuleSettings({ disabled: ['erg-run'] });
  eq(M.normalizeText('Run Erg 16cal'), 'Run Erg 16cal', 'erg-run can be turned off (Run Erg kept)');
  M.setRuleSettings({});

  // 코치 추가 규칙 — 평문 찾기/바꾸기 (정규식 문법은 글자 그대로)
  M.setRuleSettings({ custom: [
    { id: 'custom:1', from: 'Foo (Bar)+', to: 'Baz $1', enabled: true },
    { id: 'custom:2', from: 'OFF-RULE', to: 'NOPE', enabled: false },
    { id: 'custom:3', from: '', to: 'X', enabled: true },
    { id: 'custom:4', from: 'same', to: 'same', enabled: true }
  ] });
  var cRes = M.normalizeWithChanges('1. Foo (Bar)+ here\n2. OFF-RULE text');
  eq(cRes.text, '1. Baz $1 here\n2. OFF-RULE text', 'custom plain-text rule replaces literally and $ stays literal; disabled/invalid skipped');
  eq(cRes.count, 1, 'custom rule counts one change');
  eq(cRes.changes[0].id, 'custom:1', 'custom change keeps rule id');
  eq(cRes.changes[0].label, 'Foo (Bar)+ → Baz $1', 'custom change label shows from → to');
  eq(M.normalizeWithChanges(cRes.text).count, 0, 'custom rule normalization is idempotent');

  // 정규식 인젝션 — from 에 정규식 메타문자가 있어도 리터럴로만 매칭한다
  M.setRuleSettings({ custom: [{ id: 'custom:re', from: 'a|b', to: 'X', enabled: true }] });
  eq(M.normalizeText('a b'), 'a b', 'custom rule "a|b" does NOT act as alternation');
  eq(M.normalizeText('a|b and a|b'), 'X and X', 'custom rule "a|b" matches literal text only');
  // ReDoS — 중첩 수량자 패턴을 from 에 넣어도 리터럴 검색이라 빠르고 안전하다
  M.setRuleSettings({ custom: [{ id: 'custom:redos', from: '(a+)+$', to: 'X', enabled: true }] });
  var t0 = Date.now();
  var heavy = new Array(40).join('a') + 'b';
  eq(M.normalizeText(heavy), heavy, 'ReDoS pattern as plain text leaves non-matching text untouched');
  eq(M.normalizeText('value (a+)+$ end'), 'value X end', 'ReDoS pattern matches only its literal text');
  ok(Date.now() - t0 < 500, 'ReDoS-like custom rule completes quickly (<500ms)');
  // 길이/개수 상한 초과 규칙은 무시
  M.setRuleSettings({ custom: [
    { id: 'custom:long', from: new Array(90).join('x'), to: 'Y', enabled: true },
    { id: 'custom:ok', from: 'Wod', to: 'WOD', enabled: true }
  ] });
  eq(M.normalizeText('Wod'), 'WOD', 'over-length custom rule ignored while valid rule applies');
  // ※ 메모 줄은 코치 추가 규칙도 건드리지 않는다
  eq(M.normalizeText('※ Wod note'), '※ Wod note', 'custom rule skips ※ note lines');
  // 설정 초기화 — 기본 내장 규칙만 남는다
  M.setRuleSettings({});
  eq(M.normalizeText('Wod'), 'Wod', 'reset clears custom rules');
  eq(M.normalizeText('10 Push up'), '10 Push-up', 'reset restores builtin rules');

  /* ── 9. v1.6.0 H1 — 코치 추가 규칙 경계 검사 · 이미 to 형태인 구간 건너뛰기(멱등) · 치환 미리보기 ── */
  M.setRuleSettings({ custom: [{ id: 'custom:wb', from: 'WB', to: 'Wall Ball', enabled: true }] });
  eq(M.normalizeText('20 WB + 10 WBS'), '20 Wall Ball + 10 WBS', 'H1: WB → Wall Ball only at word boundary (WBS stays)');
  eq(M.normalizeText('WBS'), 'WBS', 'H1: WB does not rewrite inside WBS');
  eq(M.normalizeText('WB2'), 'WB2', 'H1: digit-adjacent WB is skipped');
  M.setRuleSettings({ custom: [{ id: 'custom:dl', from: 'DL', to: 'Deadlift', enabled: true }] });
  eq(M.normalizeText('RDL'), 'RDL', 'H1: DL → Deadlift does not rewrite inside RDL');
  eq(M.normalizeText('10 DL + 5 RDL'), '10 Deadlift + 5 RDL', 'H1: DL → Deadlift only standalone DL');
  eq(M.normalizeText('DL1 1DL'), 'DL1 1DL', 'H1: digit-adjacent DL is skipped');
  M.setRuleSettings({ custom: [{ id: 'custom:run', from: 'Run', to: '런', enabled: true }] });
  eq(M.normalizeText('Crunch'), 'Crunch', 'H1: Run → 런 does not rewrite inside Crunch');
  eq(M.normalizeText('Run'), '런', 'H1: standalone Run → 런');
  M.setRuleSettings({ custom: [{ id: 'custom:ko', from: '런', to: 'Run', enabled: true }] });
  eq(M.normalizeText('런지'), '런지', 'H1: Hangul boundary — 런 inside 런지 is skipped');
  eq(M.normalizeText('런 5'), 'Run 5', 'H1: standalone 런 → Run');
  // to 가 from 을 포함해도 중복 치환되지 않는다 (멱등)
  M.setRuleSettings({ custom: [{ id: 'custom:squat', from: 'Squat', to: 'Air Squat', enabled: true }] });
  eq(M.normalizeText('10 Squat'), '10 Air Squat', 'H1: Squat → Air Squat applies once');
  eq(M.normalizeText(M.normalizeText('10 Squat')), '10 Air Squat', 'H1: Squat → Air Squat is idempotent (no Air Air Squat)');
  eq(M.normalizeWithChanges('Air Squat').count, 0, 'H1: existing Air Squat is left untouched');
  var sqBlock = '1. 10 Squat\n2. 20 Air Squat\n3. 30 Squat';
  var sq1 = M.normalizeWithChanges(sqBlock);
  eq(sq1.text, '1. 10 Air Squat\n2. 20 Air Squat\n3. 30 Air Squat', 'H1: mixed Squat/Air Squat block');
  eq(M.normalizeWithChanges(sq1.text).count, 0, 'H1: second pass on Squat block changes nothing');
  // 대소문자만 바꾸는 규칙(squat → Squat)은 한 번 적용되고 멱등
  M.setRuleSettings({ custom: [{ id: 'custom:case', from: 'squat', to: 'Squat', enabled: true }] });
  eq(M.normalizeText('squat'), 'Squat', 'H1: case-only custom rule still applies');
  eq(M.normalizeText(M.normalizeText('squat')), 'Squat', 'H1: case-only custom rule is idempotent');
  // ※ 메모 줄은 여전히 제외
  M.setRuleSettings({ custom: [{ id: 'custom:wb2', from: 'WB', to: 'Wall Ball', enabled: true }] });
  eq(M.normalizeText('※ WB'), '※ WB', 'H1: boundary rule still skips ※ note lines');
  // 미리보기 API — 실제 normalize 와 같은 규칙으로 before/after 계산
  var pv1 = M.previewCustomRule('Squat', 'Air Squat', '10 Squat\n30 Air Squat\nWBS');
  ok(pv1.ok === true && pv1.count === 1 && pv1.samples.length === 1 && pv1.samples[0].before === '10 Squat' && pv1.samples[0].after === '10 Air Squat', 'H1: previewCustomRule returns before/after sample', pv1);
  eq(pv1.text, '10 Air Squat\n30 Air Squat\nWBS', 'H1: previewCustomRule returns full preview text');
  var pv2 = M.previewCustomRule('WB', 'Wall Ball', '10 WBS');
  ok(pv2.ok === true && pv2.count === 0 && pv2.samples.length === 0, 'H1: preview uses boundary rule (WBS unchanged)', pv2);
  ok(M.previewCustomRule('', 'X', 'a').ok === false && M.previewCustomRule('A', 'A', 'a').ok === false, 'H1: preview rejects empty/equal from,to');
  eq(M.previewCustomRule('Run', '런', '※ Run\nCrunch').count, 0, 'H1: preview skips ※ lines and word-internal matches');
  M.setRuleSettings({});
  eq(M.normalizeText('10 Squat + 20 WB'), '10 Squat + 20 WB', 'H1: reset clears boundary/idempotent custom rules');

  /* ── 10. v1.7.0 — 집계·검색·이력 전용 묶김 (Heavy · Synchro · Alt · Single · Dual · Deficit · One-Leg · Cross · Speed · Burpee · 복합 분리) ── */
  eq(M.VERSION, '1.12.0', 'VERSION is 1.12.0');
  ok(typeof M.groupMovementName === 'function' && typeof M.groupMovementNames === 'function', 'v1.7.0 grouping API exposed');
  function gnames(text) { return M.detectMovements(text).map(function (x) { return x.name; }); }
  function datesOf(idx2, n) { return (idx2.byMovement[n] || []).map(function (o) { return o.date; }); }

  // 10-a) 수식어를 떼어 기본 동작으로 묶는다 (카탈로그 전수)
  [
    ['Heavy KB Swing', 'KB Swing'], ['Heavy DB Clean', 'DB Clean'], ['Heavy DB Thruster', 'DB Thruster'],
    ['Heavy Chainsaw Row', 'Chainsaw Row'], ["Heavy Farmer's Carry", "Farmer's Carry"],
    ['Synchro Devil Press', 'Devil Press'], ['Synchro Speed Squat', 'Air Squat'], ['Synchro DB Thruster', 'DB Thruster'],
    ['Synchro DB Lunge', 'DB Lunge'], ['Synchro Air Squat', 'Air Squat'], ['Synchro Burpee', 'Burpee'],
    ['Alt. Single DB Snatch', 'DB Snatch'], ['Alt. Reverse Lunge', 'Reverse Lunge'],
    ['KB Alt Gorilla Row', 'KB Gorilla Row'], ['DB Alternating Lunge', 'DB Lunge'],
    ['Single DB Devil Press', 'DB Devil Press'], ['Single DB Press', 'DB Press'], ['Single DB Row', 'DB Row'],
    ['Single DB OHP', 'DB OHP'], ['Single KB Clean & Squat', 'KB Clean & Squat'], ['Single KB Lunge Thruster', 'KB Lunge Thruster'],
    ['Dual DB G2O', 'DB G2O'], ['Dual DB Push Press', 'DB Push Press'],
    ['BB Deficit DL', 'BB DL'], ['BB Deficit Reverse Lunge', 'BB Reverse Lunge'],
    ['KB Deficit Push-up', 'Push-up'], ['Deficit Push-up', 'Push-up'],
    ['One-Leg T2B', 'T2B'], ['Cross V-up', 'V-up'], ['Cross Toe Touch', 'Toe Touch']
  ].forEach(function (p) { eq(M.groupMovementName(p[0]), p[1], 'v1.7 group: ' + p[0] + ' → ' + p[1]); });
  // 유지해야 하는 수식어·콤보·장비 구분
  ['Weighted Plank', 'BB Reverse Lunge', 'DB Reverse Lunge', 'Reverse Lunge', 'BB Incline Bench Press', 'DB Incline Press',
    'Decline/Incline Push-up', 'DB Narrow Squat', 'KB Narrow Squat', 'Sumo DL', 'BB Sumo DL', 'KB Sumo Row',
    'DB Push Press', 'BB Bench Press', 'DB Devil Press', 'BB Floor Press', 'DB Box Step-up', 'KB Box Step-up', 'Box Step-up',
    'Plate OH Reverse Lunge', 'BB Clean & Jerk', 'BB Hang Clean & Jerk', 'DB Hang Clean & Press', 'DB Hang Squat Clean',
    'DB Clean & Jerk', 'MB Clean & Squat', 'MB Clean & Press', 'Plate Snatch & Hold', 'DB Push/Bench Press', 'Row Single'
  ].forEach(function (n) { eq(M.groupMovementName(n), n, 'v1.7 keep: ' + n + ' stays'); });
  ok(M.detectMovements('3. Ski / Row Single').map(function (x) { return x.name; }).join(',') === 'Ski,Row' && !Object.keys(M.buildOccurrenceIndex({'2027-01-07': { body: '3. Ski / Row Single' }}).byMovement).some(function (n) { return /\bSingle\b/i.test(n); }),
    '1/7 Ski / Row Single: Single is a race format, not a modifier (no false positive)');
  // 카탈로그의 모든 수식어 이름이 기본 동작으로 묶여야 한다 (묶인 뒤에도 수식어가 남는 이름이 없어야 함)
  var leftover = [];
  M.CATALOG.forEach(function (e) {
    M.groupMovementNames(e.name).forEach(function (g) {
      if (/(?:^|\s)(?:Heavy|Synchro|Alt\.?|Alternating|Deficit|One-Leg|Cross)(?=\s|$)/i.test(g) || /^(?:Single|Dual)\s/.test(g) || g === 'Speed Squat' || g === 'KB Push-up') leftover.push(e.name + ' → ' + g);
    });
  });
  eq(leftover, [], 'no catalog group name keeps a stripped modifier');

  // 10-b) Burpee 변형 합치기 · 복합 동작 분리
  eq(gnames('10 Burpee Bar Touch'), ['Burpee'], 'Burpee Bar Touch → Burpee');
  eq(gnames('150 Burpee to Plate'), ['Burpee'], 'Burpee to Plate → Burpee');
  eq(gnames('Burpee on the Plate'), ['Burpee'], 'Burpee on the Plate → Burpee');
  eq(gnames('Half Burpee'), ['Burpee'], 'Half Burpee → Burpee');
  eq(gnames('Synchro Burpee'), ['Burpee'], 'Synchro Burpee → Burpee');
  eq(gnames('Burpee Broad Jump'), ['Burpee'], 'Burpee Broad Jump → Burpee (merged, not split)');
  eq(gnames('120 Burpee Over DB'), ['Burpee'], 'Burpee Over DB → Burpee');
  eq(gnames('60 Burpee Over the KB'), ['Burpee'], 'Burpee Over the KB → Burpee');
  eq(gnames('Burpee Bench Hop'), ['Burpee', 'Bench Hop'], 'Burpee Bench Hop → Burpee + Bench Hop');
  eq(gnames('Burpee Box Jump'), ['Burpee', 'Box Jump'], 'Burpee Box Jump → Burpee + Box Jump');
  eq(gnames('6. MB Over Shoulder & Half Burpee'), ['MB Over Shoulder', 'Burpee'], 'MB Over Shoulder & Half Burpee → MB Over Shoulder + Burpee');
  eq(gnames('Deadball Over Shoulder & Half Burpee'), ['MB Over Shoulder', 'Burpee'], 'Deadball Over Shoulder & Half Burpee → MB Over Shoulder + Burpee (normalized)');
  eq(gnames('6 BB DL & Row'), ['BB DL', 'BB Row'], 'BB DL & Row → BB DL + BB Row');
  eq(gnames('8 BB Sumo DL & High Pull'), ['BB Sumo DL', 'High Pull'], 'BB Sumo DL & High Pull → BB Sumo DL + High Pull');
  eq(gnames('90 Burpee Over DB / Bar Touch'), ['Burpee'], '2/11 Burpee Over DB / Bar Touch → Burpee one day (Bar Touch alone is not a separate movement; no overlap)');
  ['BB Clean & Jerk', 'DB Hang Clean & Press', 'MB Clean & Squat', 'BB Hang Clean & Jerk', 'DB Clean & Jerk', 'MB Clean & Press'].forEach(function (n) {
    eq(gnames(n), [n], 'combo kept as one set: ' + n);
  });
  // 중복 집계 없음 — 변형 하나가 Burpee 로 한 번만 (count 1)
  var onlyPlate = M.detectMovements('150 Burpee to Plate');
  eq([onlyPlate.length, onlyPlate[0].name, onlyPlate[0].count], [1, 'Burpee', 1], 'Burpee to Plate counted once as Burpee (no Burpee overlap)');
  var onlyBar = M.detectMovements('10 Burpee Bar Touch');
  eq([onlyBar.length, onlyBar[0].name, onlyBar[0].count], [1, 'Burpee', 1], 'Burpee Bar Touch counted once as Burpee (no overlap)');
  eq(gnames('3. 10 Heavy KB Swing → 30sec Weighted Plank'), ['KB Swing', 'Weighted Plank'], 'Weighted Plank stays its own movement next to Heavy KB Swing');

  // 10-c) 표기 정리 — Alt. · Alternating → Alt, OHP 통일 (Single 보존). Heavy · Synchro · Weighted 원문은 유지!
  [['Alt. Single DB Snatch', 'Alt Single DB Snatch'], ['Alt. Reverse Lunge', 'Alt Reverse Lunge'],
    ['DB Alternating Lunge', 'DB Alt Lunge'], ['Alternating Lunge', 'Alt Lunge'],
    ['3. 12 DB Strict Press', '3. 12 DB OHP'], ['3. 6/6 Single DB Press → MAX Push-up', '3. 6/6 Single DB OHP → MAX Push-up'],
    ['6/6 Single-arm DB Press', '6/6 Single DB OHP'], ['12 BB Strict Press', '12 BB OHP'], ['Strict Press', 'OHP']
  ].forEach(function (p) { eq(M.normalizeText(p[0]), p[1], 'v1.7 normalize: ' + p[0] + ' → ' + p[1]); });
  ['Heavy KB Swing', 'Synchro Devil Press', 'Weighted Plank', 'KB Alt Gorilla Row', 'Alt Single DB Snatch', 'Alt Reverse Lunge', 'DB Alt Lunge',
    'Single DB OHP', 'Single DB Row', 'DB OHP', 'BB OHP', 'DB Push Press', 'DB Bench Press', 'DB Incline Press', 'DB Devil Press', 'BB Floor Press'
  ].forEach(function (s) { eq(M.normalizeWithChanges(s).count, 0, 'v1.7 normalize leaves untouched: ' + s); });
  eq(M.normalizeWithChanges('10 Heavy KB Swing\n40 Synchro Devil Press\n30sec Weighted Plank').count, 0, 'normalize never deletes Heavy/Synchro/Weighted');
  eq(M.normalizeText('6/6 Single DB Press'), '6/6 Single DB OHP', 'Single prefix is preserved by normalize (Single DB Press → Single DB OHP)');
  eq(M.normalizeWithChanges('Alt. Reverse Lunge').changes.map(function (c) { return c.id; }), ['alt-unify'], 'Alt rule id reported');
  var altOnce = M.normalizeText('Alt. Single DB Snatch · DB Alternating Lunge · Alt. Reverse Lunge');
  eq(altOnce, 'Alt Single DB Snatch · DB Alt Lunge · Alt Reverse Lunge', 'Alt unification block');
  eq(M.normalizeWithChanges(altOnce).count, 0, 'Alt unification is idempotent');
  eq(M.normalizeText('Salt. Alternatingly · AlternatingLunge · Altar'), 'Salt. Alternatingly · AlternatingLunge · Altar', 'Alt rule is word-boundary safe (no partial matches)');
  eq(M.normalizeText('DB Strict Press · BB Strict Press · Strict Press'), 'DB OHP · BB OHP · OHP', 'Strict Press → OHP (DB prefix retained)');
  eq(M.normalizeWithChanges(M.normalizeText('DB Strict Press · Single DB Press')).count, 0, 'OHP unification is idempotent');
  eq(M.getBuiltinRules().length, 77, 'builtin toggle list stays 77 (Apps Script whitelist untouched); v1.7 rules are always-on extras');

  // 10-d) 검색·자동완성 — 자동완성 사전과 삽입은 원문 유지, canonicalName 은 그룹 이름
  eq(M.canonicalName('Heavy KB Swing'), 'KB Swing', 'canonicalName(Heavy KB Swing) → KB Swing');
  eq(M.canonicalName('Synchro DB Thruster'), 'DB Thruster', 'canonicalName(Synchro DB Thruster) → DB Thruster');
  eq(M.canonicalName('Alt. Reverse Lunge'), 'Reverse Lunge', 'canonicalName(Alt. Reverse Lunge) → Reverse Lunge');
  eq(M.canonicalName('DB Alternating Lunge'), 'DB Lunge', 'canonicalName(DB Alternating Lunge) → DB Lunge');
  eq(M.canonicalName('Single DB OHP'), 'DB OHP', 'canonicalName(Single DB OHP) → DB OHP');
  eq(M.canonicalName('DB Strict Press'), 'DB OHP', 'canonicalName(DB Strict Press) → DB OHP');
  eq(M.canonicalName('Single DB Press'), 'DB OHP', 'canonicalName(Single DB Press) → DB OHP');
  eq(M.canonicalName('BB OHP'), 'BB OHP', 'canonicalName(BB OHP) stays BB OHP (separate from DB OHP)');
  eq(M.canonicalName('Weighted Plank'), 'Weighted Plank', 'canonicalName(Weighted Plank) stays');
  eq(top('Heavy KB Swing'), 'Heavy KB Swing', 'autocomplete Heavy KB Swing → Heavy KB Swing (sheet wording preserved)');
  eq(top('KB Swing'), 'KB Swing', 'autocomplete KB Swing → KB Swing');
  includes(M.rankCandidates('KB Swing', 8).map(function (x) { return x.name; }), 'Heavy KB Swing', 'KB Swing candidates include Heavy KB Swing');
  eq(top('Synchro Devil Press'), 'Synchro Devil Press', 'autocomplete Synchro Devil Press stays');
  eq(top('Alt. Single DB Snatch'), 'Alt. Single DB Snatch', 'autocomplete Alt. Single DB Snatch stays');
  eq(top('Bench Hop'), 'Bench Hop', 'autocomplete Bench Hop exists in CATALOG');
  eq(top('벤치 홉'), 'Bench Hop', 'ko autocomplete 벤치 홉 → Bench Hop');
  eq(top('High Pull'), 'High Pull', 'autocomplete High Pull exists in CATALOG');
  eq(top('DB OHP'), 'DB OHP', 'autocomplete DB OHP exists in CATALOG');
  eq(top('DB Strict Press'), 'DB OHP', 'autocomplete DB Strict Press → DB OHP');
  eq(top('Single DB Press'), 'Single DB OHP', 'autocomplete Single DB Press → Single DB OHP (Single kept)');
  eq(apply('10 Heavy KB', 12, 'Heavy KB Swing'), '10 Heavy KB Swing', 'autocomplete insert keeps Heavy wording in the editor');
  eq(apply('12 DB Alt', 9, 'DB Alternating Lunge'), '12 DB Alternating Lunge', 'autocomplete insert keeps catalog wording');

  // 10-e) 이력·집계 인덱스 — 실데이터(2026-12-22~2027-02-28) 대표 문장으로 검증
  var idxV17 = M.buildOccurrenceIndex({
    '2026-12-30': { body: '1. 12→6 BB OHP' },
    '2027-01-07': { body: '3. Ski / Row Single' },
    '2027-01-08': { body: '3. 12 DB Strict Press ↔ 15 Band Upright Row' },
    '2027-01-23': { body: '2. 10 Heavy KB Swing → 10 DB Box Step-up or Rest' },
    '2027-01-28': { body: '6. MB Over Shoulder & Half Burpee' },
    '2027-01-30': { body: '• Part 2 (12m 스트렝스): 12 BB Zercher Lunge / 6/6 Single DB OHP / Rest or Hanging Hollow' },
    '2027-02-02': { body: '- 200 Synchro Speed Squat\n- 150 Burpee to Plate' },
    '2027-02-03': { body: '1 Heavy DB Clean' },
    '2027-02-05': { body: '3. 6/6 Single DB Press → MAX Push-up\n4. 6/6 Single DB Row → MAX Band Pull-Apart' },
    '2027-02-08': { body: '4. 6/6 Heavy Chainsaw Row → MAX V-up (or Sit-up)' },
    '2027-02-09': { body: '15/12cal Bike → 10+ Alt. Single DB Snatch\n12/10cal Run → 10+ Burpee Bench Hop' },
    '2027-02-15': { body: '3. 10 Heavy KB Swing → 30sec Weighted Plank' },
    '2027-02-18': { body: '2. 40 Synchro Devil Press\n4. 60 Synchro DB Thruster\n6. 80 Synchro DB Lunge\n• Break Penalty: 휴식마다 12 Synchro Air Squat' },
    '2027-02-24': { body: '3. 120 DB Alternating Lunge\n• Break Penalty: 휴식마다 12 Synchro Burpee (or Down-up)' },
    '2027-02-27': { body: 'D. 1R Burpee Broad Jump → 8 Heavy DB Thruster' }
  });
  eq(datesOf(idxV17, 'KB Swing'), ['2027-01-23', '2027-02-15'], 'KB Swing index includes Heavy days 1/23 + 2/15');
  eq(datesOf(idxV17, 'Weighted Plank'), ['2027-02-15'], 'Weighted Plank stays separate on 2/15');
  eq(datesOf(idxV17, 'DB Thruster'), ['2027-02-18', '2027-02-27'], 'DB Thruster includes Synchro 2/18 + Heavy 2/27');
  eq(datesOf(idxV17, 'DB Lunge'), ['2027-02-18', '2027-02-24'], 'DB Lunge includes Synchro 2/18 + DB Alternating Lunge 2/24');
  eq(datesOf(idxV17, 'Air Squat'), ['2027-02-02', '2027-02-18'], 'Air Squat includes Synchro Speed Squat 2/2 + Synchro Air Squat 2/18');
  eq(datesOf(idxV17, 'Burpee'), ['2027-01-28', '2027-02-02', '2027-02-09', '2027-02-24', '2027-02-27'], 'Burpee merges Half Burpee · to Plate · Bench Hop · Synchro Burpee · Broad Jump');
  eq(datesOf(idxV17, 'Bench Hop'), ['2027-02-09'], 'Burpee Bench Hop also counts Bench Hop on 2/9');
  eq(datesOf(idxV17, 'MB Over Shoulder'), ['2027-01-28'], 'MB Over Shoulder counted from compound 1/28');
  eq(datesOf(idxV17, 'DB Snatch'), ['2027-02-09'], 'Alt. Single DB Snatch → DB Snatch on 2/9');
  eq(datesOf(idxV17, 'Devil Press'), ['2027-02-18'], 'Synchro Devil Press → Devil Press on 2/18');
  ok(idxV17.byMovement['DB Devil Press'] === undefined, 'Synchro Devil Press is not merged into DB Devil Press (literal base Devil Press)');
  eq(datesOf(idxV17, 'DB OHP'), ['2027-01-08', '2027-01-30', '2027-02-05'], 'DB OHP groups DB Strict Press 1/8 + Single DB OHP 1/30 + Single DB Press 2/5');
  eq(datesOf(idxV17, 'BB OHP'), ['2026-12-30'], 'BB OHP stays separate on 12/30');
  eq(datesOf(idxV17, 'DB Row'), ['2027-02-05'], 'Single DB Row → DB Row on 2/5');
  eq(datesOf(idxV17, 'DB Clean'), ['2027-02-03'], 'Heavy DB Clean → DB Clean on 2/3');
  eq(datesOf(idxV17, 'Chainsaw Row'), ['2027-02-08'], 'Heavy Chainsaw Row → Chainsaw Row on 2/8');
  eq(datesOf(idxV17, 'Row'), ['2027-01-07'], '1/7 Ski / Row Single counts Row (erg) only; Single is not a movement');
  ok(!Object.keys(idxV17.byMovement).some(function (n) { return /\b(?:Heavy|Synchro|Alt\.?|Alternating|Single|Dual|Deficit|One-Leg|Cross)\b/.test(n) || n === 'Weighted'; }),
    'no modifier/variant keys in index (Heavy·Synchro·Alt·Single·Dual·Deficit·One-Leg·Cross gone; Weighted Plank kept)', Object.keys(idxV17.byMovement).join(','));
  ok(['Heavy KB Swing', 'Synchro DB Thruster', 'Single DB OHP', 'Dual DB G2O', 'Burpee to Plate', 'Burpee Bench Hop', 'MB Over Shoulder & Half Burpee', 'DB Strict Press', 'Single DB Press', 'Deficit Push-up'].every(function (n) { return idxV17.byMovement[n] === undefined; }),
    'variant names are not separate index keys');
  eq(M.occurrenceFor(idxV17, 'Heavy KB Swing', '2027-02-01').prev.date, '2027-01-23', 'occurrenceFor(Heavy KB Swing) resolves merged KB Swing (prev 1/23)');
  eq(M.occurrenceFor(idxV17, 'Heavy KB Swing', '2027-02-01').next.date, '2027-02-15', 'occurrenceFor(Heavy KB Swing) resolves merged KB Swing (next 2/15)');
  eq(M.occurrenceFor(idxV17, 'Single DB OHP', '2027-02-01').prev.date, '2027-01-30', 'occurrenceFor(Single DB OHP) prev 1/30');
  eq(M.occurrenceFor(idxV17, 'Single DB OHP', '2027-02-01').next.date, '2027-02-05', 'occurrenceFor(Single DB OHP) next 2/5');
  eq(M.occurrenceFor(idxV17, 'Burpee Bench Hop', '2027-02-20').prev.date, '2027-02-09', 'occurrenceFor(Burpee Bench Hop) resolves Burpee (prev 2/9)');
  eq(M.occurrenceFor(idxV17, 'Burpee Bench Hop', '2027-02-20').next.date, '2027-02-24', 'occurrenceFor(Burpee Bench Hop) resolves Burpee (next 2/24)');
  eq(M.occurrenceFor(idxV17, 'Weighted Plank', '2027-02-20').prev.date, '2027-02-15', 'occurrenceFor(Weighted Plank) still finds 2/15');

  /* ── 11. v1.7.1 — BB Bent-over Row · Barbell Row → BB Row 통일 (DB/KB 는 그대로) ── */
  [
    ['12 BB Bent-over Row', '12 BB Row'],
    ['12 BB Bent Over Row', '12 BB Row'],
    ['12 BB Bent-over Rows', '12 BB Row'],
    ['12 BB bent-over row', '12 BB Row'],
    ['12 BB Bent\u2011over Row', '12 BB Row'],
    ['12 BB Bentover Row', '12 BB Row'],
    ['12 Barbell Bent-over Row', '12 BB Row'],
    ['12 Barbell Bent Over Row', '12 BB Row'],
    ['12 Barbell Row', '12 BB Row'],
    ['12 Barbell Rows', '12 BB Row'],
    ['15 BB Bent-over Row → 10 Push-up', '15 BB Row → 10 Push-up']
  ].forEach(function (p) { eq(M.normalizeText(p[0]), p[1], 'v1.7.1 normalize: ' + p[0] + ' → ' + p[1]); });
  eq(M.normalizeWithChanges('12 BB Bent-over Row').changes.map(function (c) { return c.id; }), ['bb-bent-over-row'], 'v1.7.1 rule id reported');
  eq(M.normalizeWithChanges('12 BB Row').count, 0, 'v1.7.1 normalize is idempotent (BB Row untouched)');
  eq(M.normalizeWithChanges(M.normalizeText('12 BB Bent-over Row')).count, 0, 'v1.7.1 normalize is idempotent after rewrite');
  // 앞이 BB · Barbell 이 아닌 표기(DB · KB · Single DB · 맨몸)는 건드리지 않는다
  ['12 DB Bent-over Row', '12 KB Bent-over Row', '12 Single DB Bent-over Row', '12 DB Bent Over Row',
    'Bent Over Row', '12 T-bar Row', '12 BB Row', '12 Barbell Curl'].forEach(function (s) {
    eq(M.normalizeText(s), s, 'v1.7.1 normalize leaves non-BB untouched: ' + s);
  });
  eq(M.detectMovements('12 BB Bent-over Row').map(function (x) { return x.name; }), ['BB Row'], 'v1.7.1 detect BB Bent-over Row → BB Row');
  eq(M.detectMovements('12 Barbell Bent-over Row').map(function (x) { return x.name; }), ['BB Row'], 'v1.7.1 detect Barbell Bent-over Row → BB Row');
  eq(M.detectMovements('12 Barbell Row').map(function (x) { return x.name; }), ['BB Row'], 'v1.7.1 detect Barbell Row → BB Row');
  ok(M.detectMovements('12 DB Bent-over Row').every(function (x) { return x.name !== 'BB Row'; }), 'v1.7.1 DB Bent-over Row is not BB Row');
  ok(M.detectMovements('12 KB Bent-over Row').every(function (x) { return x.name !== 'BB Row'; }), 'v1.7.1 KB Bent-over Row is not BB Row');
  ok(M.detectMovements('12 Single DB Bent-over Row').every(function (x) { return x.name !== 'BB Row'; }), 'v1.7.1 Single DB Bent-over Row is not BB Row');
  eq(M.canonicalName('BB Bent-over Row'), 'BB Row', 'v1.7.1 canonicalName(BB Bent-over Row) → BB Row');
  eq(M.canonicalName('BB Bent Over Row'), 'BB Row', 'v1.7.1 canonicalName(BB Bent Over Row) → BB Row');
  eq(M.canonicalName('Barbell Bent-over Row'), 'BB Row', 'v1.7.1 canonicalName(Barbell Bent-over Row) → BB Row');
  eq(M.canonicalName('Barbell Row'), 'BB Row', 'v1.7.1 canonicalName(Barbell Row) → BB Row');
  var idxV171 = M.buildOccurrenceIndex({
    '2027-01-04': { body: '1. 12 BB Row' },
    '2027-01-15': { body: '2. 20→12 BB Bent-over Row' },
    '2027-01-29': { body: '2. 18→10 BB Bent Over Row' },
    '2027-02-28': { body: '1. 12 Barbell Row' }
  });
  eq(datesOf(idxV171, 'BB Row'), ['2027-01-04', '2027-01-15', '2027-01-29', '2027-02-28'], 'v1.7.1 BB Row single index key collects every variant');
  ok(!Object.keys(idxV171.byMovement).some(function (n) { return /Bent|Barbell/i.test(n); }), 'v1.7.1 no Bent/Barbell key in index', Object.keys(idxV171.byMovement).join(','));
  ok(M.rankCandidates('BB Bent', 8).every(function (x) { return x.name !== 'BB Bent Over Row'; }), 'v1.7.1 rankCandidates has no BB Bent Over Row entry');

  /* ── 12. v1.8.0 — 장비 세팅 감지 · 영업일 연속/단독 판정 · or Rest 안내 자동 삽입 (v1.8.2 로프 제거 · 랜드마인 라벨 통일) ── */
  ok(typeof M.detectEquipment === 'function' && typeof M.equipmentContinuity === 'function' && typeof M.planOrRestNote === 'function', 'v1.8.0 equipment/auto-note API exposed');
  eq(M.EQUIPMENT_KINDS.map(function (k) { return k.key; }), ['sled', 'landmine'], 'v1.8.2 equipment kinds are sled / landmine (rope removed)');
  eq(M.EQUIPMENT_KINDS.map(function (k) { return k.label; }), ['슬레드', '랜드마인'], 'v1.8.2 equipment labels are 슬레드 / 랜드마인');
  ok(M.EQUIPMENT_KINDS.every(function (k) { return k.label.indexOf('T-bar') < 0 && k.label.indexOf('티바') < 0; }), 'v1.8.2 no displayed equipment label carries T-bar/티바');
  eq(Object.keys(M.detectEquipment('10m Sled Push 16 BB Landmine Thruster')), ['sled', 'landmine'], 'v1.8.2 detectEquipment result has only sled/landmine keys (no rope key)');

  // 12-a) 장비 감지 — 슬레드 (유지)
  [['10m Sled Push MAX', true], ['1R Sled Pull & Sprint', true], ['20m Sled Shuttle Run', true], ['1R Sleds', true],
    ['★슬레드 주간', true], ['슬레드 연속', true], ['Sledgehammer 10', false], ['12 Slide Board', false], ['30 Burpee', false]
  ].forEach(function (p) {
    var r = M.detectEquipment(p[0]);
    eq([r.sled, r.landmine, r.rope], [p[1], false, undefined], 'v1.8.2 sled detection kept, rope key absent: ' + p[0]);
  });
  // 12-b) 장비 감지 — 랜드마인 (T-bar·티바 표기도 계속 인식, 표시 라벨만 랜드마인 · T2B · Toes to Bar 오탐 금지)
  [['16 BB Landmine Thruster', true], ['BB T-bar Row', true], ['T bar row 10', true], ['Tbar Row', true], ['티바 로우 12', true], ['랜드마인 스러스터', true],
    ['12 T2B', false], ['Toes to Bar 12', false], ['Burpee Bar Touch', false], ['12 BB Row', false], ['T-Bone?', false]
  ].forEach(function (p) {
    var r = M.detectEquipment(p[0]);
    eq([r.sled, r.landmine, r.rope], [false, p[1], undefined], 'v1.8.2 landmine detection (T-bar/티바 included): ' + p[0]);
  });
  // 12-c) v1.8.2 — 로프는 장비 세팅으로 감지하지 않는다 (로프 클라임 · Rope Climb · Battle Rope · 줄넘기 모두 무시)
  [['로프 클라임 5'], ['로프클라임 5'], ['Rope Climb 5'], ['20 Rope Pull'], ['15 Ropes'], ['Battle Rope 30'], ['로프'],
    ['클라임 10'], ['월 클라임 20'], ['스텝 클라임 20'], ['마운틴 클라이머 20'],
    ['Jump Rope 100'], ['jumping rope 50'], ['Jumping Ropes'], ['줄넘기 100회'], ['property'], ['Europe 2027'],
    ['점프 로프'], ['점프로프'], ['Jump-Rope'], ['Skipping Rope'], ['마운틴 클라임버']
  ].forEach(function (p) {
    var r = M.detectEquipment(p[0]);
    eq([r.sled, r.landmine, r.rope], [false, false, undefined], 'v1.8.2 rope is not detected as equipment: ' + p[0]);
  });
  eq(M.detectEquipment('Jump Rope + Rope Climb').rope, undefined, 'v1.8.2 rope not detected when jump rope and rope climb share a line');
  eq(M.detectEquipment('점프 로프 100회 후 5 로프 클라임').rope, undefined, 'v1.8.2 rope not detected when 점프 로프 and 로프 클라임 share a line');
  eq(M.detectEquipment('Skipping Rope 대신 Battle Rope 30').rope, undefined, 'v1.8.2 rope not detected when Skipping Rope and Battle Rope share a line');
  var ropePlusLandmine = M.detectEquipment('1. 5 Rope Climb\n2. 16 BB Landmine Thruster');
  eq([ropePlusLandmine.sled, ropePlusLandmine.landmine, ropePlusLandmine.rope], [false, true, undefined], 'v1.8.2 rope line is ignored while landmine on the next line is still detected');

  // 12-d) ※ 안내줄은 감지에서 제외, 구분선은 그 줄만 건너뛰고 아래 본문은 계속 본다 (제목은 포함)
  var sepLine = '─────────────';
  eq(M.detectEquipment('1. 10 Burpee\n' + sepLine + '\n※ 슬레드 2대·로프 2줄 활용 가능').sled, false, 'v1.8.0 sled in ※ note after separator is ignored');
  eq(M.detectEquipment('1. 10 Burpee\n' + sepLine + '\n※ 슬레드 2대·로프 2줄 활용 가능').rope, undefined, 'v1.8.2 rope is never detected (※ note after separator)');
  eq(M.detectEquipment('1. 10 Burpee\n※ 슬레드 2대·로프 2줄 활용 가능').sled, false, 'v1.8.0 sled in standalone ※ note line is ignored');
  eq(M.detectEquipment('1. 10 Sled Push\n' + sepLine + '\n※ 상급자 2인조').sled, true, 'v1.8.0 sled in workout line before notes is kept');
  // 본문 중간 구분선 뒤에 실제 동작이 이어지는 실시트 구조 — 구분선은 건너뛰고 계속 스캔
  eq(M.detectEquipment('Part A\n---\nPart B: Sled Push').sled, true, 'v1.8.0 mid-body --- separator does not stop scan (sled after separator detected)');
  var afterSepNote = M.detectEquipment('Part A\n' + sepLine + '\n※ 슬레드 2대·로프 2줄');
  eq([afterSepNote.sled, afterSepNote.landmine, afterSepNote.rope], [false, false, undefined], 'v1.8.0 ※ equipment-count note after separator is still excluded (sled false · rope removed)');
  var afterSep = M.detectEquipment('Part A\n' + sepLine + '\nPart B: 20m Sled Push');
  eq([afterSep.sled, afterSep.landmine, afterSep.rope], [true, false, undefined], 'v1.8.0 real workout line after box-drawing separator is scanned');
  var dayTitleNote = M.detectDayEquipment({ title: '[실현기 공란] 코치 직접 작성 예정 (★슬레드 2대·로프 2줄 활용 가능)', body: '' });
  eq([dayTitleNote.sled, dayTitleNote.landmine, dayTitleNote.rope], [true, false, undefined], 'v1.8.2 title note (★슬레드 2대·로프 2줄) detects sled only, rope no longer counted');
  var dayPrev = M.detectDayEquipment({ title: '', body: '', preview: '20m Sled Shuttle Run' });
  eq(dayPrev.sled, true, 'v1.8.0 detectDayEquipment falls back to preview when body is empty');
  eq(M.equipmentScanLines('1. 10 Sled Push\n' + sepLine + '\n※ 슬레드 2대\n2. 20m Sled Pull'), ['1. 10 Sled Push', '2. 20m Sled Pull'], 'v1.8.0 equipmentScanLines skips the separator line and ※ lines but keeps scanning lines after the separator');

  // 12-e) 영업일 기준(월~토 · 일요일 건너뜀) 이웃과 연속/단독 판정
  eq(M.prevBusinessIso('2027-01-11'), '2027-01-09', 'v1.8.0 Monday previous business day is Saturday (skip Sunday)');
  eq(M.nextBusinessIso('2027-01-16'), '2027-01-18', 'v1.8.0 Saturday next business day is Monday (skip Sunday)');
  eq(M.prevBusinessIso('2027-01-12'), '2027-01-11', 'v1.8.0 Tuesday previous business day is Monday');
  eq(M.nextBusinessIso('2027-01-15'), '2027-01-16', 'v1.8.0 Friday next business day is Saturday');
  var sledWeek = {
    '2027-01-11': { sled: true }, '2027-01-12': { sled: true }, '2027-01-13': { sled: true },
    '2027-01-14': { sled: true }, '2027-01-15': { sled: true }
  };
  eq(M.equipmentContinuity(sledWeek, '2027-01-11', '2027-01-16'), {}, 'v1.8.0 Mon~Fri sled week has no standalone day');
  var single = { '2027-01-13': { sled: true } };
  eq(M.equipmentContinuity(single, '2027-01-11', '2027-01-16'), { '2027-01-13': { sled: true } }, 'v1.8.0 single sled day is flagged standalone');
  var satMon = { '2027-01-16': { sled: true }, '2027-01-18': { sled: true } };
  eq(M.equipmentContinuity(satMon, '2027-01-11', '2027-01-23'), {}, 'v1.8.0 Saturday and following Monday are consecutive (Sunday skipped)');
  var friMon = { '2027-01-15': { sled: true }, '2027-01-18': { sled: true } };
  eq(M.equipmentContinuity(friMon, '2027-01-11', '2027-01-23'), { '2027-01-15': { sled: true }, '2027-01-18': { sled: true } }, 'v1.8.0 Friday and Monday are NOT consecutive (Saturday is a business day between them)');
  var multi = {
    '2027-01-12': { sled: true, landmine: true },
    '2027-01-13': { landmine: true }
  };
  eq(M.equipmentContinuity(multi, '2027-01-11', '2027-01-16'), { '2027-01-12': { sled: true } }, 'v1.8.0 per-equipment standalone (sled alone on 1/12, landmine continues on 1/13)');
  eq(M.equipmentContinuity({ '2027-01-13': { rope: true } }, '2027-01-11', '2027-01-16'), {}, 'v1.8.2 rope key in dayEq is ignored (not an equipment key)');
  eq(M.equipmentContinuity({ '2027-01-11': { sled: true } }, '2027-01-11', '2027-01-16'), {}, 'v1.8.0 range-edge Monday (prev Saturday outside range) is not flagged standalone (conservative)');
  eq(M.equipmentContinuity({ '2027-01-12': { sled: true } }, '2027-01-11', '2027-01-16'), { '2027-01-12': { sled: true } }, 'v1.8.0 non-edge day with both business neighbours in range is judged normally');
  eq(M.equipmentContinuity({ '2027-01-13': { sled: true } }, '2027-01-11', '2027-01-11'), {}, 'v1.8.0 invalid/short range returns nothing');

  // 12-e-2) 평일 휴강 건너뛰기 (v1.8.1 · 2026-12-29 대표 확인 #35887)
  // 12/24(목) · 12/25(금 휴강) · 12/26(토) — 휴강을 건너뛰어 앞뒤 슬레드가 이어진 것으로 본다
  var xmasRange = ['2026-12-21', '2027-01-02'];
  var xmasEq = { '2026-12-24': { sled: true }, '2026-12-26': { sled: true } };
  var xmasClosed = { '2026-12-25': true };
  eq(M.equipmentContinuity(xmasEq, xmasRange[0], xmasRange[1], xmasClosed), {}, 'v1.8.1 12/24 and 12/26 sled across 12/25 closure are connected (no standalone)');
  eq(M.equipmentContinuity(xmasEq, xmasRange[0], xmasRange[1]), { '2026-12-24': { sled: true }, '2026-12-26': { sled: true } }, 'v1.8.1 without closure list both sides of 12/25 are standalone (unchanged legacy behavior)');
  eq(M.equipmentContinuity(xmasEq, xmasRange[0], xmasRange[1], ['2026-12-25']), {}, 'v1.8.1 closure list can be an ISO array');
  // 진짜 운동하는 날(장비 없음)은 계속 끊는다 — 12/25가 휴강이 아니면 12/24·12/26 모두 단독
  eq(M.equipmentContinuity(xmasEq, xmasRange[0], xmasRange[1], { '2026-12-23': true }), { '2026-12-24': { sled: true }, '2026-12-26': { sled: true } }, 'v1.8.1 a real workout day without the equipment still breaks the run');
  // 연속 휴강(금·토) + 일요일까지 건너뛰고 12/24 ↔ 12/28(월) 연결
  var longClosed = { '2026-12-25': true, '2026-12-26': true };
  var longEq = { '2026-12-24': { sled: true }, '2026-12-28': { sled: true } };
  eq(M.equipmentContinuity(longEq, xmasRange[0], xmasRange[1], longClosed), {}, 'v1.8.1 consecutive weekday closures (Fri+Sat) and Sunday are skipped together');
  // 범위 경계 — 건너뛴 앞 영업일이 범위 밖이면 모른다(보수적, 단독 경고 안 함)
  eq(M.equipmentContinuity({ '2026-12-24': { sled: true } }, '2026-12-24', '2026-12-26', xmasClosed), {}, 'v1.8.1 closure-skip neighbor outside range stays conservative');
  // 닫힌 날 자체는 단독으로 표시하지 않는다
  eq(M.equipmentContinuity({ '2026-12-25': { sled: true } }, xmasRange[0], xmasRange[1], xmasClosed), {}, 'v1.8.1 closed day itself is never flagged standalone');
  // 헬퍼
  eq(M.prevOpenIso('2026-12-26', xmasClosed), '2026-12-24', 'v1.8.1 prevOpenIso skips a Friday closure');
  eq(M.nextOpenIso('2026-12-24', xmasClosed), '2026-12-26', 'v1.8.1 nextOpenIso skips a Friday closure');
  eq(M.nextOpenIso('2026-12-24', longClosed), '2026-12-28', 'v1.8.1 nextOpenIso skips consecutive closures + Sunday');
  eq(M.prevOpenIso('2026-12-28', longClosed), '2026-12-24', 'v1.8.1 prevOpenIso skips consecutive closures + Sunday');
  eq(M.prevBusinessIso('2026-12-26'), '2026-12-25', 'v1.8.1 prevBusinessIso itself is unchanged (still plain Mon~Sat)');

  // 12-f) or Rest 구문 판별 (대소문자 무관, Rest or 제외)
  ok(M.hasOrRestPhrase('6 BB Close Grip Bench Press → 6 Pull-up or Rest') === true, 'v1.8.0 or Rest phrase detected');
  ok(M.hasOrRestPhrase('10 Push-up OR REST') === true, 'v1.8.0 OR REST uppercase detected');
  ok(M.hasOrRestPhrase('12 KB Thruster or\tRest') === true, 'v1.8.0 or<TAB>Rest detected');
  ok(M.hasOrRestPhrase('12 KB Thruster or   Rest.') === true, 'v1.8.0 extra spaces + period detected');
  ok(M.hasOrRestPhrase('6/6 Single DB OHP / Rest or Hanging Hollow') === false, 'v1.8.0 Rest or Hanging Hollow is NOT or Rest');
  ok(M.hasOrRestPhrase('Rest or Rx') === false, 'v1.8.0 Rest or Rx is NOT or Rest');
  ok(M.hasOrRestPhrase('12 DB Thruster or Restful') === false, 'v1.8.0 or Restful is NOT or Rest');
  ok(M.hasOrRestPhrase('12 DB Thruster or Rest') === true, 'v1.8.0 plain or Rest detected');

  // 12-g) or Rest 안내 계획 — 구분선 + 문구, 중복 방지, 구분선 존재
  var plan1 = M.planOrRestNote('1. 10 BB Bench Press\n2. 16 Push-up or Rest');
  ok(plan1.hasOrRest === true && plan1.already === false && plan1.needed === true, 'v1.8.0 plan.needed is true for fresh or Rest body', plan1);
  ok(plan1.text.indexOf('1. 10 BB Bench Press') === 0, 'v1.8.0 original body text is preserved at the top');
  ok(plan1.text.split('\n').indexOf('─────────────') >= 0, 'v1.8.0 adds the ───────────── separator line');
  ok(plan1.text.slice(-('─────────────\n※ 초·중급 2인조: "or Rest" 선택 가능'.length)) === '─────────────\n※ 초·중급 2인조: "or Rest" 선택 가능', 'v1.8.0 appends separator + exact ※ note at the bottom', plan1.text.slice(-80));
  eq(M.OR_REST_SEP.length, 13, 'v1.8.0 separator is 13 box-drawing characters (matches sheet)');
  eq(M.OR_REST_NOTE, '※ 초·중급 2인조: "or Rest" 선택 가능', 'v1.8.0 note text matches sheet B9');
  var planRestOr = M.planOrRestNote('1. 12 BB Zercher Lunge\n2. 6/6 Single DB OHP / Rest or Hanging Hollow');
  ok(planRestOr.hasOrRest === false && planRestOr.needed === false && planRestOr.text === '1. 12 BB Zercher Lunge\n2. 6/6 Single DB OHP / Rest or Hanging Hollow', 'v1.8.0 Rest or body is left untouched', planRestOr);
  var withNote = '1. 16 Push-up or Rest\n─────────────\n※ 초·중급 2인조: "or Rest" 선택 가능';
  var planDup = M.planOrRestNote(withNote);
  ok(planDup.already === true && planDup.needed === false && planDup.text === withNote, 'v1.8.0 does not duplicate note when ※ or Rest note already exists', planDup);
  var withCustomNote = '1. 16 Push-up or Rest\n─────────────\n※ 벤치프레스 템포 강조 / 초·중급 2인조: "or Rest" 선택 가능';
  ok(M.planOrRestNote(withCustomNote).needed === false, 'v1.8.0 detects existing combined ※ note mentioning or Rest');
  var otherNote = '1. 16 Push-up or Rest\n─────────────\n※ 상급자 바벨 우선선택';
  var planOther = M.planOrRestNote(otherNote);
  ok(planOther.needed === true && planOther.already === false && planOther.text.indexOf(otherNote) === 0, 'v1.8.0 unrelated ※ note does not block insertion');
  var trailingSep = M.addOrRestNote('1. 16 Push-up or Rest\n─────────────');
  eq(trailingSep.split('\n').filter(function (l) { return l === '─────────────'; }).length, 1, 'v1.8.0 existing trailing separator is not duplicated');
  eq(M.planOrRestNote(trailingSep).needed, false, 'v1.8.0 applied note is idempotent (second plan.needed false)');
  var crlf = M.planOrRestNote('1. 16 Push-up or Rest\r\n2. 10 Burpee\r\n');
  ok(crlf.needed === true && crlf.text.indexOf('\r') < 0 && /\n─────────────\n※ 초·중급/.test(crlf.text), 'v1.8.0 CRLF body is normalized to LF before appending');
  var trailingWs = M.addOrRestNote('1. 16 Push-up or Rest   \n\n');
  ok(trailingWs.indexOf('or Rest\n─────────────\n※') > 0, 'v1.8.0 trailing spaces/newlines trimmed before separator', JSON.stringify(trailingWs.slice(-70)));
  ok(M.hasOrRestNote('※ OR REST 선택 가능') === true, 'v1.8.0 existing note detection is case-insensitive');
  ok(M.hasOrRestNote('※ Rest or Hanging Hollow') === false, 'v1.8.0 Rest or note line is not treated as an or Rest note');

  /* ── 30. v1.9.0 WOD 구조/용어 자동완성 — CATALOG 와 분리 (장비·주기표 통계 무영향) ── */
  var wantTerms = ['Cash-in', 'Cash-out', 'Buy-in', 'Buy-out', 'EMOM', 'AMRAP', 'For Time', 'E2MOM', 'E3MOM', 'Every', 'Rest', 'Synchro', 'I go, you go', 'Tabata', 'Chipper', 'Ladder', 'Partner', 'Team of', 'Rounds', 'Reps', 'Min', 'Sec', 'Cal', 'Unbroken', 'YGIG'];
  ok(Array.isArray(M.STRUCTURE_TERMS) && wantTerms.every(function (t) { return M.STRUCTURE_TERMS.indexOf(t) >= 0; }),
    'v1.9.0 STRUCTURE_TERMS has all 25 structure terms', M.STRUCTURE_TERMS);
  ok(wantTerms.every(function (t) { return !M.CATALOG.some(function (e) { return e.name === t; }); }),
    'v1.9.0 structure terms never pollute CATALOG (movement stats untouched)');
  ok(M.detectMovements('AMRAP 10min\n1. 10 Burpee\nCash-out: 100cal Row').map(function (x) { return x.name; }).sort().join(',') === 'Burpee,Row',
    'v1.9.0 detectMovements ignores EMOM/AMRAP/Cash-in/Cash-out structure words', M.detectMovements('AMRAP 10min\n1. 10 Burpee\nCash-out: 100cal Row').map(function (x) { return x.name; }));
  function candNames(q, n) { return M.suggest(q, q.length, { limit: 8 }).items.slice(0, n || 8).map(function (i) { return i.name; }); }
  ok(candNames('Cash').indexOf('Cash-in') >= 0 && candNames('Cash').indexOf('Cash-out') >= 0, 'v1.9.0 autocomplete Cash → Cash-in / Cash-out', candNames('Cash'));
  ok(candNames('AMRA')[0] === 'AMRAP' && candNames('EMO')[0] === 'EMOM' && candNames('EM2')[0] === 'E2MOM' || candNames('E2M')[0] === 'E2MOM', 'v1.9.0 autocomplete AMRA→AMRAP · EMO→EMOM · E2M→E2MOM', [candNames('AMRA'), candNames('EMO'), candNames('E2M')]);
  ok(candNames('Tea').indexOf('Team of') >= 0 && candNames('For t').indexOf('For Time') >= 0 && candNames('I go').indexOf('I go, you go') >= 0,
    'v1.9.0 autocomplete multi-word terms Team of · For Time · I go, you go', [candNames('Tea'), candNames('For t'), candNames('I go')]);
  ok(candNames('Chi')[0] === 'Chipper' && candNames('Tab')[0] === 'Tabata' && candNames('Unbr')[0] === 'Unbroken' && candNames('Lad')[0] === 'Ladder',
    'v1.9.0 autocomplete Chipper · Tabata · Unbroken · Ladder', [candNames('Chi'), candNames('Tab'), candNames('Unbr'), candNames('Lad')]);
  var cashItem = M.suggest('Cash', 4, { limit: 8 }).items.filter(function (i) { return i.name === 'Cash-in'; })[0];
  ok(!!cashItem && cashItem.isTerm === true && cashItem.group === 'term', 'v1.9.0 term candidates carry isTerm/group=term');
  var cashRep = M.replacementFor('Cash', 4, 'Cash-in');
  ok(cashRep && cashRep.start === 0 && cashRep.end === 4 && cashRep.insert === 'Cash-in', 'v1.9.0 replacementFor replaces typed Cash with Cash-in', cashRep);
  // 동작 자동완성은 그대로
  ok(candNames('Burp')[0] === 'Burpee' && candNames('Sled P').indexOf('Sled Push') >= 0, 'v1.9.0 movement autocomplete still works (Burp→Burpee · Sled P→Sled Push)');

  /* ── 31. v1.9.0 오타 1탭 제안 — 4글자 이상 영문 · 편집 거리 1~2 · 자동 교체 없음 ── */
  var ty1 = M.typoSuggestions('1. 10 Burpe\n2. 5 Thruser\n3. 20 Burpee');
  ok(ty1.length === 2 && ty1[0].word === 'Burpe' && ty1[0].suggestion === 'Burpee' && ty1[0].distance === 1 && ty1[0].start === 6 && ty1[0].end === 11,
    'v1.9.0 typo Burpe → Burpee? (distance 1, exact offsets)', ty1);
  ok(ty1[1].word === 'Thruser' && ty1[1].suggestion === 'Thruster', 'v1.9.0 typo Thruser → Thruster?', ty1[1]);
  var ty2 = M.typoSuggestions('5. 12 Deadlfit');
  ok(ty2.length === 1 && ty2[0].suggestion === 'Deadlift' && ty2[0].distance === 2, 'v1.9.0 typo distance 2 Deadlfit → Deadlift?', ty2);
  ok(M.typoSuggestions('1. 10 Burpee\n2. 5 Thruster\n3. 20 Burpees\n4. AMRAP 10\n5. 12 DB Thruster\n6. Cash-in').length === 0,
    'v1.9.0 exact movements / aliases / plurals / abbreviations / terms are never suggested');
  ok(M.typoSuggestions('1. Bur\n2. Row\n3. WBS\n4. Ski').length === 0, 'v1.9.0 words shorter than 4 letters are not scanned');
  ok(M.typoSuggestions('※ Burpe note\n[Thruser memo]\n1. Burpee').length === 0, 'v1.9.0 ※ note lines and [memo] lines are skipped');
  ok(M.typoSuggestions('Team of 3: 10 DB Thruster, 10 Box Jump, Rest 1min\nTime Cap: 20min\nRemain Time: MAX Cal Erg').length === 0,
    'v1.9.0 normal WOD prose/structure words produce no false typo chips');
  var ty3 = M.typoSuggestions('Burpe and Burpe');
  ok(ty3.length === 1 && ty3[0].word === 'Burpe', 'v1.9.0 duplicate typo word shows one chip (deduped)', ty3);
  ok(typeof M.editDistance === 'function' && M.editDistance('burpe', 'burpee', 2) === 1 && M.editDistance('abc', 'xyz', 2) === 3,
    'v1.9.0 editDistance helper (maxD early exit)');
  ok(M.typoSuggestions('Cash').length === 0 && M.typoSuggestions('AMRA').length === 0, 'v1.9.0 prefixes of structure terms (Cash, AMRA) are not flagged as typos');
  ok(M.typoSuggestions('1. Burpe\n2. Burpe Broad Jump').some(function (s) { return s.suggestion === 'Burpee'; }),
    'v1.9.0 typo inside multi-word line still detected');

  /* ── 32. v1.10.0 WOD 표기 통일 7규칙 (2027-01-01 [#42004]) + SMDLHP ([#41964]) ── */
  // ① 헤더 인터벌: on/off → ON / OFF · x → × · × N → × NR
  eq(M.normalizeText('Team of 3 | 16min on 1min off x 2 (선 에르그 → 후 근력)'),
    'Team of 3 | 16min ON / 1min OFF × 2R (선 에르그 → 후 근력)',
    'v1.10.0 R1: 16min on 1min off x 2 → 16min ON / 1min OFF × 2R (선 에르그 → 후 근력)');
  eq(M.normalizeText('Team of 2~3 | 12min on 1min off x 2'),
    'Team of 2 or 3 | 12min ON / 1min OFF × 2R',
    'v1.10.0 R1+R2: Team of 2~3 + 12min on 1min off x 2');
  eq(M.normalizeText('Team of 3 | 14min on 1min off x 2 (연관부위: 상체 집중)'),
    'Team of 3 | 14min ON / 1min OFF × 2R (다부위: 상체 집중)',
    'v1.10.0 R1+R3: 1/22 header + 연관부위 → 다부위');
  eq(M.normalizeText('Team of 2  · 50sec on / 5sec off x 36'),
    'Team of 2  · 50sec ON / 5sec OFF × 36R', 'v1.10.0 R1: 50sec on / 5sec off x 36 → ON / OFF × 36R');
  eq(M.normalizeText('Team of 3 · 8min on / 1min off x 4'),
    'Team of 3 · 8min ON / 1min OFF × 4R', 'v1.10.0 R1: 8min on / 1min off x 4');
  eq(M.normalizeText('50sec ON / 5sec OFF × 36'), '50sec ON / 5sec OFF × 36R', 'v1.10.0 R1: × 36 → × 36R');
  eq(M.normalizeText('2.5min ON / 0.5min OFF × 12 (Team of 2)'),
    '2.5min ON / 0.5min OFF × 12R (Team of 2)', 'v1.10.0 R1: × 12 → × 12R');
  eq(M.normalizeText('Team of 3 | 8min ON / 1min OFF × 4R'), 'Team of 3 | 8min ON / 1min OFF × 4R',
    'v1.10.0 R1: already-standard header untouched');
  // v1.11.0: × N Parts / Round(s) 는 N R 로 통일 (Reps 는 그대로)
  [['Team of 2 or 3 | 12min × 3 Parts', 'Team of 2 or 3 | 12min × 3R'],
    ['Team of 3 | 16min × 2 Parts (선 에르그 → 후 근력)', 'Team of 3 | 16min × 2R (선 에르그 → 후 근력)'],
    ['Team of 3 | 10min × 2 Rounds', 'Team of 3 | 10min × 2R'],
    ['Team of 3 | 10min × 2 Round', 'Team of 3 | 10min × 2R']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'v1.11.0: × N Parts/Rounds → × NR — ' + p[0]);
  });
  eq(M.normalizeText('Team of 3 | 10min × 2 Reps'), 'Team of 3 | 10min × 2 Reps',
    'v1.10.0 R1 exception: × N Reps stays');
  // 예외 — 다른 영단어·본문 문장 속 on/off 는 건드리지 않는다
  eq(M.normalizeText('1. 10 Burpee on the Plate'), '1. 10 Burpee to Plate', 'v1.10.0 R1: body on not uppercased (existing Burpee to Plate rule only)');
  eq(M.normalizeText('Synchronized Office · oncoming'), 'Synchronized Office · oncoming', 'v1.10.0 R1: on/off inside other English words untouched');
  eq(M.normalizeText('Team of 3 | 8min ON / 1min OFF × 4R (150 Burpee on the Box)'),
    'Team of 3 | 8min ON / 1min OFF × 4R (150 Burpee on the Box)', 'v1.10.0 R1: on in header parentheses untouched');
  // ② Team of 2~3 → Team of 2 or 3 (공백 변형 포함)
  eq(M.normalizeText('Team of 2~3 | AMRAP 20min'), 'Team of 2 or 3 | AMRAP 20min', 'v1.10.0 R2: Team of 2~3 → Team of 2 or 3');
  eq(M.normalizeText('Team of 2 ~ 3'), 'Team of 2 or 3', 'v1.10.0 R2: spaced 2 ~ 3 handled');
  // ③ 연관부위 → 다부위
  eq(M.normalizeText('(연관부위: 하체 집중)'), '(다부위: 하체 집중)', 'v1.10.0 R3: 연관부위 → 다부위');
  eq(M.normalizeText('Team of 2 | 8min ON / 1min OFF × 4R (연관부위 B: 상체 밀기+당기기)'),
    'Team of 2 | 8min ON / 1min OFF × 4R (다부위 B: 상체 밀기+당기기)', 'v1.10.0 R3: 연관부위 B kept B');
  // ④ DB Fly → DB Chest Fly (Reverse Fly · Rear Delt Fly 제외)
  eq(M.normalizeText('3. 12 DB Fly → 12 DB Reverse Fly or Rest'),
    '3. 12 DB Chest Fly → 12 DB Reverse Fly or Rest', 'v1.10.0 R4: DB Fly → DB Chest Fly, Reverse Fly untouched');
  eq(M.normalizeText('12 DB Reverse Fly'), '12 DB Reverse Fly', 'v1.10.0 R4 exception: DB Reverse Fly untouched');
  eq(M.normalizeText('12 DB Rear Delt Fly'), '12 DB Rear Delt Fly', 'v1.10.0 R4 exception: DB Rear Delt Fly untouched');
  eq(M.normalizeText('12 Reverse Fly'), '12 Reverse Fly', 'v1.10.0 R4 exception: Reverse Fly untouched');
  // ⑤ 슬래시 공백 — 운동 선택만
  eq(M.normalizeText('3. 10cal Bike / Ski'), '3. 10cal Bike/Ski', 'v1.10.0 R5: Bike / Ski → Bike/Ski');
  eq(M.normalizeText('4. 10cal Run / Row'), '4. 10cal Run/Row', 'v1.10.0 R5: Run / Row → Run/Row');
  eq(M.normalizeText('3. Ski / Row Single'), '3. Ski/Row Single', 'v1.10.0 R5: Ski / Row Single → Ski/Row Single');
  eq(M.normalizeText('3. Ski / Bike / Run 30sec 전력 Sprint 로테이션'),
    '3. Ski/Bike/Run 30sec 전력 Sprint 로테이션', 'v1.10.0 R5: chain Ski / Bike / Run');
  eq(M.normalizeText('Team of 3 | 8min ON / 1min OFF × 4R'), 'Team of 3 | 8min ON / 1min OFF × 4R',
    'v1.10.0 R5 exception: ON / 1min OFF untouched');
  eq(M.normalizeText('※ 벤치프레스 템포 강조 / 초·중급 2인조: "or Rest" 선택 가능'),
    '※ 벤치프레스 템포 강조 / 초·중급 2인조: "or Rest" 선택 가능', 'v1.10.0 R5 exception: memo sentence separator untouched');
  eq(M.normalizeText('※ 바벨 6개 기준 3~4인 1조 / Part B 팀 분할 수행'),
    '※ 바벨 6개 기준 3~4인 1조 / Part B 팀 분할 수행', 'v1.10.0 R5 exception: Korean / Part separator untouched');
  eq(M.normalizeText('IG 50sec / YG 50sec'), 'IG 50sec / YG 50sec', 'v1.10.0 R5 exception: IG/YG sequence untouched');
  eq(M.normalizeText('6/6 Single DB OHP / Rest or Hanging Hollow'), '6/6 Single DB OHP / Rest or Hanging Hollow',
    'v1.10.0 R5 exception: OHP / Rest untouched (Rest not a movement option)');
  // ⑥ 싱크로 → Synchro (메모 줄 포함 · 괄호 앞 한 칸)
  eq(M.normalizeText('※ 초보자 2인조: 에르그 YGIG + B&C 싱크로(휴식 25%)'),
    '※ 초보자 2인조: 에르그 YGIG + B&C Synchro (휴식 25%)', 'v1.10.0 R6: note line 싱크로( → Synchro (');
  eq(M.normalizeText('10 싱크로 Burpee'), '10 Synchro Burpee', 'v1.10.0 R6: 싱크로 → Synchro');
  // ⑦ 메모 줄 ※ 누락 감지 — 자동 삽입 없음(경고 배지용 목록만 반환)
  var mwDiv = 'Team of 2 YG 50sec IG 50sec\n\n50sec ON / 5sec OFF × 36R\n\n1. One-Leg T2B\n---\n수업 전 각자 스트레칭 필수, 첫 라운드 = 웜업 라운드';
  var mw1 = M.memoWarnings(mwDiv);
  ok(mw1.length === 1 && mw1[0].text === '수업 전 각자 스트레칭 필수, 첫 라운드 = 웜업 라운드'
    && mwDiv.slice(mw1[0].start, mw1[0].start + 2) === '수업', 'v1.10.0 R7: divider note missing ※ flagged with exact start offset', mw1);
  eq(M.normalizeText(mwDiv), mwDiv, 'v1.10.0 R7: normalize never inserts ※ into the memo line');
  var mwAfterNote = '1. 10 Burpee\n─────────────\n※ 초·중급 3인조: "or Rest" 선택 가능\n팀 레이스 여성(바이크 우선) 남성 상급자(스키 우선)';
  var mw2 = M.memoWarnings(mwAfterNote);
  ok(mw2.length === 1 && mw2[0].text.indexOf('팀 레이스') === 0, 'v1.10.0 R7: line right after a ※ line flagged', mw2);
  ok(M.memoWarnings('1. 10 Burpee\n※ 이미 메모').length === 0, 'v1.10.0 R7: note starting with ※ is fine');
  ok(M.memoWarnings('Team of 3 | 8min ON / 1min OFF × 4R\n1. 10 Burpee').length === 0, 'v1.10.0 R7: normal WOD body has no false warnings');
  ok(M.memoWarnings('---\n*A 거리 완료 시 즉시 교대').length === 0, 'v1.10.0 R7: * highlight line after divider not flagged');
  ok(M.memoWarnings('---\n1. 10 Burpee').length === 0, 'v1.10.0 R7: numbered line after divider not flagged');
  ok(M.memoWarnings('---\n※ 메모 완료').length === 0 && M.memoWarnings('').length === 0, 'v1.10.0 R7: empty / completed note no warnings');
  // ⑧ SMDLHP → Sumo Deadlift High Pull (Sumo DL 은 그대로 · 멱등)
  eq(M.normalizeText('8 BB SMDLHP'), '8 BB Sumo Deadlift High Pull', 'v1.10.0 SMDLHP: 8 BB SMDLHP → 8 BB Sumo Deadlift High Pull');
  eq(M.normalizeText('smdlhp'), 'Sumo Deadlift High Pull', 'v1.10.0 SMDLHP: lowercase smdlhp also normalized');
  eq(M.normalizeText('8 BB Sumo Deadlift High Pull'), '8 BB Sumo Deadlift High Pull', 'v1.10.0 SMDLHP: normalized phrase stays (not reduced to DL)');
  eq(M.normalizeText('BB Sumo Deadlift'), 'BB Sumo DL', 'v1.10.0 SMDLHP: BB Sumo Deadlift → BB Sumo DL still works');
  eq(M.normalizeWithChanges('8 BB SMDLHP').changes.map(function (c) { return c.id; }), ['smdlhp'], 'v1.10.0 SMDLHP: change id');
  // 전체 묶음 · 멱등
  var v110Block = 'Team of 2~3 | 12min on 1min off x 2\n3. 12 DB Fly → 12 DB Reverse Fly or Rest\n4. 10cal Bike / Ski\n8 BB SMDLHP\n※ 2인조 싱크로(휴식 25%)';
  var v110Once = M.normalizeWithChanges(v110Block);
  eq(v110Once.text, 'Team of 2 or 3 | 12min ON / 1min OFF × 2R\n3. 12 DB Chest Fly → 12 DB Reverse Fly or Rest\n4. 10cal Bike/Ski\n8 BB Sumo Deadlift High Pull\n※ 2인조 Synchro (휴식 25%)',
    'v1.10.0 full block: all 7 rules + SMDLHP together');
  eq(M.normalizeWithChanges(v110Once.text).count, 0, 'v1.10.0 normalization is idempotent');
  eq(M.detectMovements('8 BB SMDLHP').map(function (x) { return x.name; }), ['BB Sumo DL', 'High Pull'],
    'v1.10.0 SMDLHP alias in CATALOG detects as BB Sumo DL + High Pull');

  /* ── 33. PR #95 H3: × N → × NR 은 바로 앞이 ON/OFF/min/sec/) 일 때만 · L2 Sumo Deadlift High-Pull/Highpull ── */
  eq(M.normalizeText('Every 3min Back Squat × 5'), 'Every 3min Back Squat × 5',
    'H3: rep count after a movement (Every 3min Back Squat × 5) stays × 5 (no R)');
  eq(M.normalizeText('For time: Wall Ball x 50'), 'For time: WBS × 50',
    'H3: For time: Wall Ball x 50 → WBS × 50 (x→× only, no R)');
  eq(M.normalizeText('For time: 100 DB Snatch x 10'), 'For time: 100 DB Snatch × 10',
    'H3: rep count after DB Snatch stays × 10');
  eq(M.normalizeText('12min ON / 1min OFF × 3'), '12min ON / 1min OFF × 3R',
    'H3: × N right after OFF → × 3R');
  eq(M.normalizeText('12min ON / 1min OFF x 3'), '12min ON / 1min OFF × 3R',
    'H3: on/off x N → ON / OFF × NR');
  eq(M.normalizeText('12min ON × 2'), '12min ON × 2R', 'H3: × N right after ON → × 2R');
  // H2 (v1.12.0): 닫는 괄호 ')' 뒤의 × N 은 라운드가 아니라 횟수 — R 을 붙이지 않는다
  eq(M.normalizeText('Every 10min (12min) × 3'), 'Every 10min (12min) × 3', 'H2: × N right after closing paren stays × 3 (no R)');
  eq(M.normalizeText('Every 3min Deadlift (80kg) × 5'), 'Every 3min DL (80kg) × 5', 'H2: Every 3min DL (80kg) × 5 stays × 5');
  eq(M.normalizeText('For time: Back Squat (70%) x 5'), 'For time: Back Squat (70%) × 5', 'H2: For time Back Squat (70%) x 5 → × 5 (no R)');
  eq(M.normalizeText('EMOM 10min : Power Clean (60/40) x 3'), 'EMOM 10min : Power Clean (60/40) × 3', 'H2: EMOM Power Clean (60/40) x 3 → × 3 (no R)');
  eq(M.normalizeText('12min ON / 1min OFF × 3'), '12min ON / 1min OFF × 3R', 'H2: 12min ON / 1min OFF × 3 → × 3R (OFF prefix still rounds)');
  eq(M.normalizeText('8min ON / 2min OFF × 4'), '8min ON / 2min OFF × 4R', 'H2: 8min ON / 2min OFF × 4 → × 4R');
  eq(M.normalizeText('Team of 2 | 12min × 3'), 'Team of 2 | 12min × 3R', 'H3: × N right after min → × 3R');
  eq(M.normalizeText('Team of 2 | 50sec × 4'), 'Team of 2 | 50sec × 4R', 'H3: × N right after sec → × 4R');
  // L2: Sumo Deadlift High-Pull · Highpull 도 DL 로 줄이지 않는다
  eq(M.normalizeText('8 BB Sumo Deadlift High-Pull'), '8 BB Sumo Deadlift High-Pull', 'L2: Sumo Deadlift High-Pull not reduced to DL');
  eq(M.normalizeText('8 BB Sumo Deadlift Highpull'), '8 BB Sumo Deadlift Highpull', 'L2: Sumo Deadlift Highpull not reduced to DL');
  eq(M.normalizeText('Sumo Deadlift High-Pull'), 'Sumo Deadlift High-Pull', 'L2: bare Sumo Deadlift High-Pull kept');
  eq(M.normalizeText('BB Sumo Deadlift'), 'BB Sumo DL', 'L2: plain BB Sumo Deadlift → BB Sumo DL still works');
  eq(M.normalizeWithChanges('8 BB Sumo Deadlift High-Pull').count, 0, 'L2: High-Pull phrase has no DL change');

  /* ── 34. v1.11.0 [#44340]: WOD 포맷 Part/Parts/Round/Rounds → R 통일 (반복 횟수만) ── */
  [['× 3 Rounds', '× 3R'], ['x 3 Rounds', '× 3R'], ['× 3 Round', '× 3R'],
    ['× 2 Parts', '× 2R'], ['x 2 Parts', '× 2R'], ['× 2 Part', '× 2R'],
    ['3 Rounds', '3R'], ['2 Parts', '2R'], ['3 Rounds of:', '3R of:'], ['4 Rounds', '4R'],
    ['Team of 3 | 10min x 2 Rounds', 'Team of 3 | 10min × 2R'],
    ['5 Rounds: 10 Burpee · 20 WBS', '5R: 10 Burpee · 20 WBS']
  ].forEach(function (p) {
    eq(M.normalizeText(p[0]), p[1], 'v1.11.0 R8: ' + p[0] + ' → ' + p[1]);
  });
  // 보호 — 섹션 라벨 · 다른 영단어 · 일반 문장
  ['Part A', 'Part B', 'Part 1', 'Part A:', 'Part B:', 'Part 2 (12m 스트렝스)',
    'Partner', 'Partner of 2', 'Partial', 'Participants', 'Around', 'Ground', 'Background', 'Surround',
    'Each Round', 'Round 1', 'Every Round', '※ 바벨 6개 기준 3~4인 1조 / Part B 팀 분할 수행'
  ].forEach(function (s) {
    eq(M.normalizeText(s), s, 'v1.11.0 R8 guard: untouched — ' + s);
  });
  eq(M.normalizeWithChanges('Partner · Around · Ground · Background · Surround · Partial · Participants · Part A: · Part 1').count, 0,
    'v1.11.0 R8 guard: protected words/labels produce zero changes');
  // M4·L3 (v1.12.0): 섹션 라벨 · 뒤따르는 숫자 · '1 Part' · 문장형 소문자 보호
  ['Part 2 Round 1', 'Week 3 Round 2', 'Day 2 Round 1', 'last 2 rounds', 'final 2 rounds', 'next 3 rounds',
    'Every 3 Rounds', 'first 2 rounds', '1 Part', 'do 2 rounds', 'We do 2 rounds of this'
  ].forEach(function (s) {
    eq(M.normalizeText(s), s, 'v1.12.0 M4/L3 guard: untouched — ' + s);
  });
  eq(M.normalizeText('× 2 rounds'), '× 2R', 'v1.12.0 M4: × 2 rounds (clear multiplication form) still converts');
  eq(M.normalizeText('Part 2 Round 1\n3 Rounds of: 5 Squat'), 'Part 2 Round 1\n3R of: 5 Squat', 'v1.12.0 M4: section label kept while real round count converts');
  // 멱등성
  var r8Once = M.normalizeWithChanges('Team of 3 | 4 Rounds of:\n× 2 Parts\n3 Rounds');
  eq(r8Once.text, 'Team of 3 | 4R of:\n× 2R\n3R', 'v1.11.0 R8 full block normalization');
  eq(M.normalizeWithChanges(r8Once.text).count, 0, 'v1.11.0 R8 normalization is idempotent');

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
