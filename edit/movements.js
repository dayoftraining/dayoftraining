/*!
 * DOT Movements — 데이오브 트레이닝 모란점 WOD 동작명 사전 (v1.8.2)
 *
 * /edit 코치 수정 페이지에서 함께 쓴다. 외부 의존성 없음.
 *   1) 표기 통일 — 에르그 4종(Row · Ski · Run · Bike)·데드리프트 약어(DL · RDL)·MB·WBS·T2B·Single DB·Plate Snatch·오타·변형·화살표를 표준 표기로, 동작 복수형은 단수로
 *      (v1.7.0 추가: Alt. · Alternating → Alt, Single DB Press → Single DB OHP, DB Strict Press → DB OHP, Strict Press → OHP)
 *      (v1.7.1 추가: BB Bent-over Row · BB Bent Over Row · Barbell Bent-over Row · Barbell Row → BB Row · 사전의 BB Bent Over Row 를 BB Row 로 합침)
 *   2) 동작명 사전(CATALOG) — 실제 센터 스케줄에 나온 동작 160여 개 (BB/DB/KB/MB/Deadball/Plate/맨몸/Sled)
 *   3) 자동완성 — 커서 위치의 '동작 토큰'만 찾아 후보를 추천 (앞의 번호·개수·무게·화살표는 건드리지 않는다)
 *   4) 전후 등장 이력 — ±4주 이웃 와드(요약 배열)에서 각 동작의 가장 가까운 이전/다음 날짜와 간격 계산
 *   5) 번호 매기기 — 들여쓰기 없는 '-', '•', '–' 목록을 1. 2. 3. 로 (코치가 누를 때만)
 *   6) 묶김(v1.7.0) — 집계·검색·이력에서만 복합 동작을 나누고(Burpee Bench Hop → Burpee + Bench Hop 등),
 *      Burpee 변형을 Burpee 로 합치며, 수식어(Heavy · Synchro · Alt · Single · Dual · Deficit · One-Leg · Cross · Speed)를 떼어 기본 동작에 묶는다.
 *      시트·TV 원문과 표기 정리 결과는 그대로 둔다 (Weighted · Reverse · Incline/Decline · Narrow · Sumo · Strict · DB/KB Box Step-up 유지).
 *   7) 장비 세팅 감지 · or Rest 자동 안내 (v1.8.0 · 휴강 건너뛰기 v1.8.1 · v1.8.2 로프 제거·표시 라벨 랜드마인 통일) — 슬레드 / 랜드마인(T-bar·티바 포함 인식) 키워드를 본문·제목에서 찾고(구분선 줄·※ 안내줄 제외),
 *      월~토 영업일 기준 앞뒤 1영업일 연속 여부로 '단독' 세팅 날을 판정한다. 평일 휴강(휴강·휴무·휴관)은 건너뛰고 그 앞뒤 영업일을 잇는다.
 *      or Rest 대소문자 무관 규칙(or Rest) 자동 삽입 계획·중복 방지도 여기서 계산한다.
 *   8) WOD 표기 통일 7규칙 + SMDLHP (v1.10.0 · 2027-01-01 [#42004]·[#41964]) — 헤더 줄 인터벌 on/off→ON / OFF · x→× · × N→× NR (× N Parts/Rounds 예외),
 *      Team of 2~3→Team of 2 or 3 · 연관부위→다부위 · DB Fly→DB Chest Fly (Reverse Fly 제외) · 운동 선택 슬래시 공백 제거 (문장 구분 예외) · 싱크로→Synchro · SMDLHP→Sumo Deadlift High Pull.
 *      메모 줄 ※ 누락은 자동 삽입하지 않고 memoWarnings() 로 경고 배지만 띄운다.
 *   9) N Rounds/Parts → NR 통일 (v1.11.0 · 2027-01-02 [#44340]) — 반복 횟수를 뜻하는 N Rounds/Round/Parts/Part 만 R 로 (3 Rounds of: → 3R of: · × 3 Rounds → × 3R).
 *      섹션 라벨(Part A · Part B · Part 1)과 다른 영단어(Partner · Partial · Around · Ground · Background · Surround)는 건드리지 않는다.
 *  10) 클로드 검수 H2·M4·L3 (v1.12.0 · 2027-01-02) — 헤더 × N → × NR 은 바로 앞이 ON/OFF/min/sec 일 때만(닫는 괄호 ')' 제외: 'Every 3min DL (80kg) × 5' 횟수 유지),
 *      N Rounds/Parts → NR 은 섹션 수식어(Part · Week · Day · last · final · next · every · first) 뒤·뒤따르는 숫자(Round 1)·'1 Part' 라벨·문장형 소문자('last 2 rounds')를 보호한다.
 *
 * 브라우저에서는 window.DOT_MOVEMENTS, Node(또는 테스트)에서는 module.exports 로 내보낸다.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.DOT_MOVEMENTS = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var VERSION = '1.12.0';
  var ERG_NAMES = ['Row', 'Ski', 'Run', 'Bike'];
  var RULE_FROM_MAX = 80;    // 코치 추가 규칙(평문 찾기) 최대 길이 · /api/wod-edit 검증과 동일
  var RULE_TO_MAX = 80;
  var RULE_MAX_CUSTOM = 100; // 코치 추가 규칙 개수 상한
  var WINDOW_DAYS = 28;      // ±4주
  var WARN_DAYS = 3;         // 3일 이내 재등장이면 경고 배지
  var RANGE_MAX_DAYS = 63;   // /api/wod?from=&to= 한 번 조회 상한(api/wod.js RANGE_MAX_DAYS 와 동일 · 월간·8주 55일 포함)

  /* ───────────────────────── 1. 표기 통일 규칙 ─────────────────────────
   * 규칙 순서가 중요하다. 뒤 규칙의 결과가 앞 규칙에 다시 걸리지 않도록
   * (예: Hand-Release Push-up → Push-up 보다 먼저) 한 번만 통과시킨다.
   * to 는 문자열('$1' 사용 가능) 또는 function(match, ...) 이고, 원문과 결과가 다를 때만 변경으로 센다.
   */
  var NORMALIZE_RULES = [
    // 화살표
    { id: 'arrow-both', label: '<-> 화살표를 ↔ 로', re: /<->/g, to: '↔' },
    { id: 'arrow-right', label: '-> 화살표를 → 로', re: /->/g, to: '→' },

    // 오타 — Tredmill 은 철자를 바로잡는다 (Treadmill 은 2026-12-27 확정 표기 규칙에 따라 그대로 둔다)
    { id: 'tredmill', label: 'Tredmill → Treadmill', re: /\bTredmill\b/gi, to: 'Treadmill' },

    // 에르그 — Row · Ski · Run · Bike 로 통일 (Treadmill 은 확정 표기 규칙에 따라 Treadmill 유지 · 2026-12-27)
    // 한국어 규칙은 koBoundary: true — 앞뒤에 다른 한글 음절이 붙은 합성어(러닝화·스키니·스키점프 …)는 건드리지 않는다.
    { id: 'erg-row', label: 'Row Erg → Row', re: /\bRow\s*Erg\b|\bRowing\b|\bRower\b/gi, to: 'Row' },
    { id: 'erg-row-ko', label: '로잉 → Row', re: /로잉\s*에르그|로잉\s*머신|로잉/g, to: 'Row', koBoundary: true },
    { id: 'erg-ski', label: 'Ski Erg → Ski', re: /\bSki\s*Erg\b/gi, to: 'Ski' },
    { id: 'erg-ski-ko', label: '스키 → Ski', re: /스키\s*에르그|스키/g, to: 'Ski', koBoundary: true },
    { id: 'erg-bike', label: 'Bike Erg → Bike', re: /\bBike\s*Erg\b|\bAssault\s+Bike\b|\bEcho\s+Bike\b|\bAir\s+Bike\b/gi, to: 'Bike' },
    // '사이클' → Bike 규칙은 뺐다 (사이클링·1 사이클 같은 일반 표기를 오탐하므로). 안전한 표기만 받는다.
    { id: 'erg-bike-ko', label: '바이크 → Bike', re: /바이크\s*에르그|에어\s*바이크|어썰트\s*바이크|어설트\s*바이크|바이크/g, to: 'Bike', koBoundary: true },
    // 무동력 표시는 쓰지 않는다 — 괄호 앞 공백 0개 이상, 괄호를 빼고 Run 은 Run · Treadmill 은 Treadmill 로 둔다
    { id: 'erg-run-nomotor', label: '(무동력)를 뺀 Run', re: /(?:Run\s*Erg|\bRun\b|런닝|러닝|런)\s*\(\s*무동력\s*\)|무동력\s*(?:런닝|러닝|런)/gi, to: 'Run', koBoundary: true },
    { id: 'treadmill-nomotor', label: '(무동력)를 뺀 Treadmill', re: /(?:\bTreadmill\b|\bTredmill\b|트레드밀)\s*\(\s*무동력\s*\)|무동력\s*트레드밀/gi, to: 'Treadmill', koBoundary: true },
    { id: 'erg-run', label: 'Run Erg → Run', re: /\bRun\s*Erg\b/gi, to: 'Run' },
    { id: 'erg-run-ko', label: '런닝 · 러닝 → Run', re: /런닝|러닝/g, to: 'Run', koBoundary: true },
    { id: 'treadmill-ko', label: '트레드밀 → Treadmill', re: /트레드밀/g, to: 'Treadmill', koBoundary: true },

    // 자주 나오는 오타·표기 변형
    { id: 'ffe', label: 'FFE Reverse Lunge → Deficit Reverse Lunge', re: /\bFFE\s+(Reverse\s+Lunges?)\b/gi, to: 'Deficit Reverse Lunge' },
    { id: 'gto', label: 'GTO → G2O', re: /\bGTO\b/g, to: 'G2O' },
    { id: 'goblot', label: 'Goblot → Goblet', re: /\bGoblot\b/gi, to: 'Goblet' },
    { id: 'truster', label: 'Truster(s) → Thruster', re: /\bTrusters?\b/gi, to: 'Thruster' },
    { id: 'suttle', label: 'Suttle → Shuttle', re: /\bSuttle\b/gi, to: 'Shuttle' },
    { id: 'demper', label: 'Demper → Damper', re: /\bDemper\b/gi, to: 'Damper' },
    { id: 'abmat', label: 'Abmat → AbMat', re: /\bAbmat\b/gi, to: 'AbMat' },
    // 데드리프트 약어 통일 — Romanian 규칙을 Deadlift → DL 보다 먼저 적용한다
    // (BB Romanian Deadlift → BB RDL → 뒤의 Deadlift 규칙은 이미 RDL 이 된 부분을 건드리지 않는다)
    { id: 'rdl', label: 'Romanian Deadlift(s) · Romanian DL → RDL', re: /\bRomanian\s+(?:Deadlifts?|Deadlit|DLs?|RDLs?)\b/gi, to: 'RDL' },
    { id: 'rdls', label: 'RDLs → RDL', re: /\bRDLs\b/gi, to: 'RDL' },
    { id: 'deadlit', label: 'Deadlit → DL', re: /\bDeadlit\b/gi, to: 'DL' },
    { id: 'deadlift-dl', label: 'Deadlift(s) → DL', re: /\bDeadlifts?\b/gi,
      to: function (m, off, str) {
        // 'Sumo Deadlift High Pull' 은 대표 확정 표기([#41964])라 DL 로 줄이지 않는다 (BB Sumo Deadlift → BB Sumo DL 은 그대로)
        // L2: High-Pull · Highpull 처럼 하이픈/붙임 표기도 같은 구절로 보고 보호한다
        if (/(?:^|[\s(])Sumo\s+$/i.test(str.slice(0, off)) && /^\s+High[\s\u00a0\-\u2010-\u2015]*Pull\b/i.test(str.slice(off + m.length))) return m;
        return 'DL';
      } },
    { id: 'dead-lift', label: 'Dead-lift(s) → DL', re: /\bDead[\u2010-\u2015-]lifts?\b/gi, to: 'DL' },
    { id: 'deadlift-ko', label: '데드리프트 → DL', re: /데드리프트/g, to: 'DL', koBoundary: true },
    { id: 'staggerd', label: 'Staggerd → Staggered', re: /\bStaggerd\b/gi, to: 'Staggered' },
    { id: 'syncro', label: 'Syncro → Synchro', re: /\bSyncro\b/gi, to: 'Synchro' },
    { id: 'chainsaw', label: 'ChainSaw → Chainsaw', re: /\bChain[\s-]?Saw\b/gi, to: 'Chainsaw' },
    { id: 'sumodl', label: 'SumoDL → Sumo DL', re: /\bSumo\s*DL\b/gi, to: 'Sumo DL' },
    { id: 'boxcase', label: 'BOX → Box', re: /\bBox\b/gi, to: 'Box' },
    { id: 'overhead', label: 'Over head → Overhead', re: /\bOver\s+head\b/gi, to: 'Overhead' },
    { id: 'hallow', label: 'Hallow → Hollow', re: /\bHallow\b/gi, to: 'Hollow' },
    { id: 'reps', label: '1reps → 1rep', re: /\b(\d+)reps\b/gi, to: '$1rep' },
    // 메드볼 · 데드볼 · 디볼 → MB (2026-12-27 대표: "D-ball도 사실 걍 다 MB인걸로")
    { id: 'mb', label: 'Deadball · Dead Ball · D-Ball · Medball · Med Ball → MB', re: /\b(?:Dead[\s-]?Balls?|Med[\s-]?Balls?|D[\s-]?Balls?)\b/gi, to: 'MB' },

    // 하이픈 붙임 통일
    // 하이픈 붙임과 함께 복수형도 항상 단수로 통일한다 (Push-ups → Push-up)
    { id: 'hand-release', label: 'Hand Release Push-up(s) → Hand-Release Push-up', re: /\bHand[\s-]?Release\s+Push[\s-]?up(s?)\b/gi,
      to: 'Hand-Release Push-up' },
    { id: 'pushup', label: 'Push up(s) → Push-up', re: /\bPush[\s-]?up(s?)\b/gi, to: 'Push-up' },
    { id: 'situp', label: 'Sit up(s) → Sit-up', re: /\bSit[\s-]?up(s?)\b/gi, to: 'Sit-up' },
    { id: 'stepup', label: 'Step up(s) → Step-up', re: /\bStep[\s-]?up(s?)\b/gi, to: 'Step-up' },
    { id: 'vup', label: 'V up(s) → V-up', re: /\bV[\s-]?up(s?)\b/gi, to: 'V-up' },
    { id: 'pullup', label: 'Pull up(s) → Pull-up', re: /\bPull[\s-]?up(s?)\b/gi, to: 'Pull-up' },

    // 동작명 변형 통일 (센터 시트에서 같은 동작을 다르게 적던 것)
    { id: 'burpee-bar', label: 'Burpee Bar(chest) touch → Burpee Bar Touch', re: /\bBurpee\s+Bar\s*\(?\s*chest\s*\)?\s*touch\b/gi, to: 'Burpee Bar Touch' },
    // 플레이트 · 월볼 · 싱글 덤벨 · 토투바 · Cash-out 통일 (2026-12-27 대표 확정)
    { id: 'plate-snatch', label: 'Plate G2O · Plate G2OH → Plate Snatch', re: /\bPlate\s+G2OH?\b/gi, to: 'Plate Snatch' },
    { id: 'burpee-to-plate', label: 'Burpee(s) on the Plate → Burpee to Plate', re: /\bBurpees?\s+on\s+the\s+Plate\b/gi, to: 'Burpee to Plate' },
    { id: 'wallball', label: 'Wall Ball Shot · Wall Ball · Wallball → WBS', re: /\bWall[\s-]?Balls?(?:[\s-]+Shots?)?\b/gi, to: 'WBS' },
    { id: 'single-db', label: 'Single-arm DB · Single Arm DB · OA DB · DB OA → Single DB', re: /\b(?:Single[\s-]?arm\s+DB|OA\s+DB|DB\s+OA)\b/gi, to: 'Single DB' },
    { id: 'toes-to-bar', label: 'Toes to Bar · Toes-to-bar → T2B', re: /\bToes[\s-]+to[\s-]+Bars?\b/gi, to: 'T2B' },
    { id: 'cash-out', label: 'Cash Out · Cash out → Cash-out', re: /\bCash[\s-]?out\b/gi, to: 'Cash-out' },
    { id: 'boxjumpover', label: 'Box Jump-over → Box Jump Over', re: /\bBox\s+Jumps?[\s-]+over\b/gi, to: 'Box Jump Over' },

    // ── 동작 복수형 → 단수 ──
    // 동작명의 복수형만 단수로 맞춘다. 단위·개수 복수형(20 reps · 3 Rounds · mins · secs · sets · meters · cals)과
    // 고정 표현(Toes to Bar 의 Toes, Farmer's Carry 의 Farmer's, Hands · Feet)은 건드리지 않는다.
    { id: 'plural-burpees', label: 'Burpees → Burpee', re: /\bBurpees\b/gi, to: 'Burpee' },
    { id: 'plural-lunges', label: 'Lunges → Lunge', re: /\bLunges\b/gi, to: 'Lunge' },
    { id: 'plural-squats', label: 'Squats → Squat', re: /\bSquats\b/gi, to: 'Squat' },
    { id: 'plural-thrusters', label: 'Thrusters → Thruster', re: /\bThrusters\b/gi, to: 'Thruster' },
    { id: 'plural-swings', label: 'Swings → Swing', re: /\bSwings\b/gi, to: 'Swing' },
    { id: 'plural-jumps', label: 'Jumps → Jump', re: /\bJumps\b/gi, to: 'Jump' },
    { id: 'plural-rows', label: 'Rows → Row', re: /\bRows\b/gi, to: 'Row' },
    { id: 'plural-dips', label: 'Dips → Dip', re: /\bDips\b/gi, to: 'Dip' },
    { id: 'plural-mountain-climbers', label: 'Mountain Climbers → Mountain Climber', re: /\bMountain\s+Climbers\b/gi, to: 'Mountain Climber' },
    { id: 'plural-flutter-kicks', label: 'Flutter Kicks → Flutter Kick', re: /\bFlutter\s+Kicks\b/gi, to: 'Flutter Kick' },
    { id: 'plural-hollow-rocks', label: 'Hollow Rocks → Hollow Rock', re: /\bHollow\s+Rocks\b/gi, to: 'Hollow Rock' },
    { id: 'plural-jumping-jacks', label: 'Jumping Jacks → Jumping Jack', re: /\bJumping\s+Jacks\b/gi, to: 'Jumping Jack' },
    { id: 'plural-muscle-ups', label: 'Muscle-ups → Muscle-up', re: /\bMuscle[\s-]?ups?\b/gi, to: 'Muscle-up' },
    { id: 'plural-down-ups', label: 'Down-ups → Down-up', re: /\bDown[\s-]?ups?\b/gi, to: 'Down-up' },
    { id: 'plural-chest-to-bars', label: 'Chest to Bars → Chest to Bar', re: /\bChest[\s-]+to[\s-]+Bars\b/gi, to: 'Chest to Bar' },
    { id: 'plural-carries', label: 'Carries → Carry', re: /\bCarries\b/gi, to: 'Carry' },
    { id: 'plural-curls', label: 'Curls → Curl', re: /\bCurls\b/gi, to: 'Curl' },
    { id: 'plural-raises', label: 'Raises → Raise', re: /\bRaises\b/gi, to: 'Raise' },
    { id: 'plural-slams', label: 'Slams → Slam', re: /\bSlams\b/gi, to: 'Slam' },
    { id: 'plural-holds', label: 'Holds → Hold', re: /\bHolds\b/gi, to: 'Hold' },
    { id: 'plural-cleans', label: 'Cleans → Clean', re: /\bCleans\b/gi, to: 'Clean' },
    { id: 'plural-jerks', label: 'Jerks → Jerk', re: /\bJerks\b/gi, to: 'Jerk' },
    { id: 'plural-snatches', label: 'Snatches → Snatch', re: /\bSnatches\b/gi, to: 'Snatch' },
    { id: 'plural-presses', label: 'Presses → Press', re: /\bPresses\b/gi, to: 'Press' },
    { id: 'plural-taps', label: 'Taps → Tap', re: /\bTaps\b/gi, to: 'Tap' },
    { id: 'plural-touches', label: 'Touches → Touch', re: /\bTouches\b/gi, to: 'Touch' },
    { id: 'plural-steps', label: 'Steps → Step', re: /\bSteps\b/gi, to: 'Step' }
  ];

  /* ───────── 항상 켜지는 추가 내장 규칙 (v1.7.0 · v1.7.1) ─────────
   * 표기 규칙 팝업의 내장 규칙 목록(77개 · Code.gs BUILTIN_RULE_IDS 화이트리스트)은 건드리지 않고
   * normalizeText / normalizeWithChanges 에만 반영한다 (Apps Script 무변경).
   *   · Alt. · Alternating → Alt (시트도 같은 규칙으로 통일, Single 접두는 그대로 둔다)
   *   · Single DB Press → Single DB OHP (Single 보존) · DB Strict Press → DB OHP · Strict Press → OHP
   *   · BB Bent-over Row · BB Bent Over Row · Barbell Bent-over Row · Barbell Row → BB Row (v1.7.1)
   *     — 앞이 BB · Barbell 인 표기만 바꾼다. DB Bent-over Row · KB Bent-over Row · Single DB Bent-over Row 는 건드리지 않는다.
   * 규칙은 모두 단어 경계(\b) 기반의 단순 정규식이라 재치환(멱등)과 ReDoS 안전을 만족한다.
   */
  /* ───────── 헤더(포맷) 줄 판정 — v1.10.0 인터벌·라운드 표기 정리용 ─────────
   * 규칙 1(헤더 줄 on/off · x → × · × N → × NR)은 헤더/포맷 줄에만 적용한다.
   * 번호·불릿 줄과 'Burpee on the Plate' 같은 본문 문장을 건드리지 않기 위한 가드. */
  function isFormatHeaderLine(line) {
    var t = String(line == null ? '' : line).trim();
    if (!t) return false;
    if (/^(?:\d+|[A-Za-z])[.)]\s+/.test(t)) return false;
    if (/^(?:[-•·▪◦●*]|※)/.test(t)) return false;
    if (/(?:team\s+of\s*\d|for\s+time|for\s+reps|\bEMOM\b|\bE\d+M(?:OM)?\b|\bAMRAP\b|time\s*cap|\bEvery\s+\d|\bTabata\b|\bChipper\b|\bRounds?\b\s*\d|on\s+the\s+minute)/i.test(t)) return true;
    return /\b\d+(?:\.\d+)?\s*(?:mins?|secs?)\b/i.test(t) && /(?:\bon\b|\boff\b|×|\bx\b|\bRounds?\b|\bParts?\b)/i.test(t);
  }

  /* 슬래시로 이어 붙일 수 있는 '운동 선택' 토큰 — Bike / Ski → Bike/Ski 처럼 운동·에르그 선택만.
   * ON / 1min OFF · 문장/메모 구분 ' / ' 는 여기에 없으므로 절대 건드리지 않는다. */
  var SLASH_OPTION_TOKENS = {};
  ['Row', 'Ski', 'Run', 'Bike', 'Erg', 'Treadmill', 'RowErg', 'SkiErg', 'RunErg', 'BikeErg',
    'BB', 'DB', 'KB', 'MB', 'WBS', 'Plate', 'Sled', 'DL', 'RDL', 'T2B', 'OHP', 'G2O', 'S2O', 'G2S',
    'Burpee', 'Pull-up', 'Push-up', 'Sit-up', 'Step-up', 'Squat', 'Lunge', 'Thruster', 'Clean', 'Jerk',
    'Snatch', 'Rope', 'Box', 'Jump'].forEach(function (t) { SLASH_OPTION_TOKENS[t.toLowerCase()] = 1; });

  var EXTRA_NORMALIZE_RULES = [
    { id: 'alt-unify', label: 'Alt. · Alternating → Alt', re: /\bAlternating\b|\bAlt\.(?=\s|$)/gi, to: 'Alt' },
    { id: 'single-db-ohp', label: 'Single DB Press → Single DB OHP', re: /\bSingle\s+DB\s+Press\b/gi, to: 'Single DB OHP' },
    { id: 'db-strict-press', label: 'DB Strict Press → DB OHP', re: /\bDB\s+Strict\s+Press\b/gi, to: 'DB OHP' },
    { id: 'strict-press', label: 'Strict Press → OHP', re: /\bStrict\s+Press\b/gi, to: 'OHP' },
    { id: 'bb-bent-over-row', label: 'BB Bent-over Row · BB Bent Over Row · Barbell Bent-over Row · Barbell Row → BB Row',
      re: /\b(?:BB[\s\u00a0]+Bent[\s\u2010-\u2015-]*Over|Barbell(?:[\s\u00a0]+Bent[\s\u2010-\u2015-]*Over)?)[\s\u00a0]+Rows?\b/gi, to: 'BB Row' },
    /* ── v1.10.0 표기 통일 7규칙 (2027-01-01 [#42004]) + SMDLHP ([#41964]) ──
     * 헤더 줄 규칙은 lineGuard 로 헤더/포맷 줄에만 적용하고, 단어 치환 규칙은 notes:true 로 ※ 메모 줄에도 적용한다.
     * 예외: × N Parts/Rounds · DB Reverse Fly · ON / 1min OFF · 문장 구분 ' / ' · 다른 영단어 속 on/off */
    { id: 'interval-onoff-pair', label: '인터벌 on/off → ON / OFF',
      re: /\b(\d+(?:\.\d+)?\s*(?:mins?|secs?))\s+on\s+(?:\/\s*)?(\d+(?:\.\d+)?\s*(?:mins?|secs?))\s+off\b/gi,
      to: '$1 ON / $2 OFF' },
    { id: 'interval-onoff-case', label: '인터벌 on/off → ON/OFF',
      re: /\b(\d+(?:\.\d+)?\s*(?:mins?|secs?))\s+(on|off)\b/gi,
      to: function (m, time, word) { return time + ' ' + word.toUpperCase(); } },
    { id: 'header-times-x', label: '헤더 x → ×',
      re: /[ \t]+x[ \t]+(?=\d)/g, to: ' × ', lineGuard: isFormatHeaderLine },
    { id: 'header-rounds-R', label: '헤더 × N → × NR',
      // H3: × N 바로 앞이 ON / OFF / min / sec 일 때만 라운드(R)로 본다.
      // H2: 닫는 괄호 ')' 는 제외 — 'Every 3min DL (80kg) × 5' · 'For time: Back Squat (70%) x 5' · 'EMOM 10min : Power Clean (60/40) x 3' 의 × N 은 횟수다.
      //     'Every 3min Back Squat × 5' · 'For time: Wall Ball x 50' 같은 횟수도 그대로 둔다.
      re: /((?:ON|OFF)\b|\b\d+(?:\.\d+)?\s*(?:mins?|secs?)\b)[ \t\u00a0]*×[ \t]*(\d+)(?![0-9A-Za-z.])/g, lineGuard: isFormatHeaderLine,
      to: function (m, prefix, num, off, str) {
        var rest = str.slice(off + m.length);
        if (/^[ \t\u00a0]*(?:[A-Za-z]|라운드|파트|회|세트|번)/.test(rest)) return m; // Parts · Round(s) · Reps 등 이미 단위가 붙음
        return prefix + ' × ' + num + 'R';
      } },
    { id: 'rounds-x', label: 'x N Rounds/Parts → × NR',
      re: /(^|[ \t])[xX][ \t]+(\d+(?:\.\d+)?)[ \t\u00a0]*(?:Rounds?|Parts?)\b/g,
      to: function (m, lead, num) { return lead + '× ' + num + 'R'; } },
    { id: 'rounds-parts-R', label: 'N Rounds/Parts → NR',
      // 반복 횟수만 — 'Part A' · 'Part 1' · 'Partner' · 'Partial' · 'Around' · 'Ground' 등은 숫자+단어 경계 조건이라 걸리지 않는다
      // M4·L3: 섹션 라벨('Part 2 Round 1' · 'Week 3 Round 2') · 뒤따르는 숫자(Round 1) · 단수 '1 Part' · 문장형 소문자('last 2 rounds')는 보호한다.
      re: /\b(\d+(?:\.\d+)?)[ \t\u00a0]*(?:Rounds?|Parts?)\b/gi,
      to: function (m, num, off, str) {
        var word = m.slice(String(num).length).replace(/^[ \t\u00a0]+/, '');
        var before = str.slice(0, off);
        var rest = str.slice(off + m.length);
        // 1) 앞이 섹션·문장 수식어면 그대로 (Part 2 Round 1 · Week 3 Round 2 · last 2 rounds · every 3 rounds …)
        if (/(?:^|[^A-Za-z])(?:part|week|day|last|final|next|every|first)[ \t\u00a0]+$/i.test(before)) return m;
        // 2) 뒤에 숫자가 이어지면 라운드 번호 라벨 (Round 1 · Round 2)
        if (/^[ \t\u00a0]+\d/.test(rest)) return m;
        // 3) '1 Part' 같은 단수 라벨 보호
        if (num === '1' && /^Parts?$/i.test(word)) return m;
        // 4) 문장형 소문자('do 2 rounds')는 × · 줄 시작 같은 명확한 곱셈·헤더 형태일 때만 바꾼다
        if (word.charAt(0) === word.charAt(0).toLowerCase() && before.trim() !== '' && !/(?:×|\bx)[ \t\u00a0]*$/i.test(before)) return m;
        return num + 'R';
      } },
    { id: 'team-of-or', label: 'Team of 2~3 → Team of 2 or 3',
      re: /\bTeam\s+of\s+(\d+)\s*[~～〜]\s*(\d+)\b/gi, to: 'Team of $1 or $2', notes: true },
    { id: 'multi-part-ko', label: '연관부위 → 다부위', re: /연관부위/g, to: '다부위', notes: true },
    { id: 'db-chest-fly', label: 'DB Fly → DB Chest Fly', re: /\bDB\s+Fly\b/gi, to: 'DB Chest Fly', notes: true },
    { id: 'synchro-ko', label: '싱크로 → Synchro',
      re: /싱크로(\s*\()?/g,
      to: function (m, paren) { return paren ? 'Synchro (' : 'Synchro'; }, notes: true },
    { id: 'slash-compact', label: '슬래시 공백 정리 (Bike / Ski → Bike/Ski)',
      re: /([A-Za-z][A-Za-z'\-]*)[ \t]*\/[ \t]*(?=([A-Za-z][A-Za-z'\-]*))/g, notes: true,
      to: function (m, left, right) {
        if (!SLASH_OPTION_TOKENS[left.toLowerCase()] || !SLASH_OPTION_TOKENS[right.toLowerCase()]) return m;
        return left + '/';
      } },
    { id: 'smdlhp', label: 'SMDLHP → Sumo Deadlift High Pull',
      re: /\bSMDLHP\b/gi, to: 'Sumo Deadlift High Pull', notes: true }
  ];

  function isKoBoundaryChar(c) { return !!c && /[\uAC00-\uD7A3\u3131-\u318E]/.test(c); }

  /* ───────── 코치 표기 규칙 설정 (구글 시트 '표기 규칙' 탭 ↔ /edit) ─────────
   *   · 내장 규칙 ON/OFF — rows[].id === 'builtin:<id>' 이면 enabled 로 끄고 켠다
   *   · 코치 추가 규칙 — 평문 찾기/바꾸기. from 을 escapeRegex 로 이스케이프해 정규식 인젝션·ReDoS 를 막는다
   *     (정규식 문법을 해석하지 않고 글자 그대로 찾는다 · 치환 결과의 $ 도 해석하지 않는다)
   */
  var ruleSettings = { disabled: {}, custom: [] };

  // 경계 문자 — 영문·숫자·한글(완성형·자모). 코치 추가 규칙은 이 문자에 붙어 있으면 단어 중간 매칭으로 보고 건너뛴다
  var WORD_BOUNDARY_RE = /[A-Za-z0-9\uAC00-\uD7A3\u3131-\u318E\u314F-\u3163\u1100-\u11FF]/;
  function isWordBoundaryChar(c) { return !!c && WORD_BOUNDARY_RE.test(c); }

  function escapeRegex(s) {
    return String(s == null ? '' : s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * 코치 추가 규칙(평문 찾기/바꾸기) 객체를 만든다.
   *  · escapeRegex 로 정규식 문법을 해석하지 않는다
   *  · boundary: 앞뒤가 영문·숫자·한글이면 매칭하지 않는다 (WBS↛Wall BallS · RDL↛RDeadlift · Crunch↛C런ch)
   *  · skipInsideTo: 이미 to 형태(예: Air Squat 안의 Squat)인 구간은 건너뛴다 → 여러 번 적용해도 결과가 같다(멱등)
   */
  function makeCustomRule(fromRaw, toRaw, id) {
    var from = String(fromRaw == null ? '' : fromRaw).replace(/\s+/g, ' ').trim();
    var to = String(toRaw == null ? '' : toRaw).replace(/\s+/g, ' ').trim();
    if (!from || !to || from === to) return null;
    if (from.length > RULE_FROM_MAX || to.length > RULE_TO_MAX) return null;
    var re;
    try { re = new RegExp(escapeRegex(from), 'gi'); } catch (e) { return null; }
    var toText = to;
    var fromLower = from.toLowerCase();
    var toLower = to.toLowerCase();
    return {
      id: String(id || ''),
      label: from + ' → ' + to,
      re: re,
      koBoundary: false,
      boundary: true,
      custom: true,
      skipInsideTo: toLower !== fromLower && toLower.indexOf(fromLower) >= 0,
      toLower: toLower,
      to: function () { return toText; }
    };
  }

  /**
   * 규칙 설정을 적용한다.
   * @param {{disabled?: string[], custom?: Array<{id?:string, from:string, to:string, enabled?:boolean}>}} settings
   *   settings 는 시트 '표기 규칙' 행 배열을 그대로 넘겨도 된다(disabled 로 바꾸려면 disabled, custom 만 따로).
   */
  function setRuleSettings(settings) {
    var s = settings || {};
    var disabled = {};
    var disabledList = s.disabled || [];
    for (var di = 0; di < disabledList.length; di++) {
      var did = String(disabledList[di] == null ? '' : disabledList[di]).trim();
      if (did) disabled[did] = 1;
    }
    var custom = [];
    var rawList = s.custom || [];
    for (var ci = 0; ci < rawList.length && custom.length < RULE_MAX_CUSTOM; ci++) {
      var r = rawList[ci] || {};
      if (r.enabled === false) continue;
      var rule = makeCustomRule(r.from, r.to, String(r.id || ('custom:' + ci)));
      if (rule) custom.push(rule);
    }
    ruleSettings = { disabled: disabled, custom: custom };
  }

  /** 내장 기본 규칙 목록 (표기 규칙 팝업용) — { id, label } */
  function getBuiltinRules() {
    var out = [];
    for (var i = 0; i < NORMALIZE_RULES.length; i++) {
      out.push({ id: NORMALIZE_RULES[i].id, label: NORMALIZE_RULES[i].label });
    }
    return out;
  }

  /** 지금 적용되는 규칙 순서 — 내장(켜진 것만) → 추가 내장 규칙 → 코치 추가 규칙 */
  function activeRules() {
    var out = [];
    for (var i = 0; i < NORMALIZE_RULES.length; i++) {
      if (!ruleSettings.disabled[NORMALIZE_RULES[i].id]) out.push(NORMALIZE_RULES[i]);
    }
    for (var x = 0; x < EXTRA_NORMALIZE_RULES.length; x++) {
      if (!ruleSettings.disabled[EXTRA_NORMALIZE_RULES[x].id]) out.push(EXTRA_NORMALIZE_RULES[x]);
    }
    for (var j = 0; j < ruleSettings.custom.length; j++) out.push(ruleSettings.custom[j]);
    return out;
  }

  /** 규칙 1개를 한 줄에 적용한다 (경계 검사 · 이미 to 형태인 구간 건너뛰기 · koBoundary · 치환). acc 는 변경 횟수 누적. */
  function replaceRuleInLine(cur, rule, acc) {
    if (rule.lineGuard && !rule.lineGuard(cur)) return cur;
    var re = new RegExp(rule.re.source, rule.re.flags);
    var lower = rule.custom && rule.skipInsideTo ? cur.toLowerCase() : null;
    return cur.replace(re, function () {
      var args = Array.prototype.slice.call(arguments);
      var m = args[0];
      var off = args[args.length - 2];
      var str = args[args.length - 1];
      // 코치 추가 규칙 — 앞뒤가 영문·숫자·한글이면 단어 중간 매칭으로 보고 건너뛴다
      if (rule.boundary) {
        if (isWordBoundaryChar(str.charAt(off - 1)) || isWordBoundaryChar(str.charAt(off + m.length))) return m;
      }
      // 한국어 단어 경계: 앞뒤에 다른 한글 음절이 붙어 있으면 합성어 오탐으로 보고 건너뛴다
      if (rule.koBoundary) {
        if (isKoBoundaryChar(str.charAt(off - 1)) || isKoBoundaryChar(str.charAt(off + m.length))) return m;
      }
      // 이미 to 형태인 구간(예: 'Air Squat' 안의 'Squat')은 건너뛴다 → 2회 이상 적용해도 결과가 같다
      if (lower) {
        var end = off + m.length;
        var p = lower.indexOf(rule.toLower);
        while (p >= 0 && p <= off) {
          if (end <= p + rule.toLower.length) return m;
          p = lower.indexOf(rule.toLower, p + 1);
        }
      }
      var rep;
      if (typeof rule.to === 'function') {
        rep = rule.to.apply(null, args);
      } else {
        // 문자열 치환에서도 '$1' 그룹 참조를 쓸 수 있게 (args = [match, g1, …, offset, string])
        rep = String(rule.to).replace(/\$(\d+)/g, function (t, n) {
          var g = args[Number(n)];
          return g == null ? '' : String(g);
        });
      }
      if (rep === m) return m;
      if (acc) {
        acc.count++;
        if (!acc.from) { acc.from = m; acc.to = rep; }
      }
      return rep;
    });
  }

  function applyRules(text, rules) {
    var s = String(text == null ? '' : text);
    var lines = s.split('\n');
    var acc = [];
    for (var r0 = 0; r0 < rules.length; r0++) acc.push({ rule: rules[r0], count: 0, from: '', to: '' });
    var out = [];
    for (var li = 0; li < lines.length; li++) {
      var line = lines[li];
      // ※ 메모 줄은 기존 규칙에서 제외한다. 단어 치환 규칙 중 notes:true 인 v1.10.0 규칙만 메모 줄에도 적용한다
      var noteLine = /^\s*※/.test(line);
      var cur = line;
      for (var i = 0; i < rules.length; i++) {
        if (noteLine && !rules[i].notes) continue;
        cur = replaceRuleInLine(cur, rules[i], acc[i]);
      }
      out.push(cur);
    }
    var changes = [];
    var total = 0;
    for (var k = 0; k < acc.length; k++) {
      if (acc[k].count > 0) {
        total += acc[k].count;
        changes.push({ id: acc[k].rule.id, label: acc[k].rule.label, from: acc[k].from, to: acc[k].to, count: acc[k].count });
      }
    }
    return { text: out.join('\n'), changes: changes, count: total };
  }

  /**
   * 저장 전 치환 미리보기 — 코치 추가 규칙 1개(from → to)를 텍스트에 적용한 결과.
   * 실제 normalize 와 같은 규칙(경계 검사 · 이미 to 형태인 구간 건너뛰기 · ※ 줄 제외)으로 계산한다.
   * @returns {{ok:boolean, count:number, text:string, samples:Array<{before:string, after:string}>}}
   */
  function previewCustomRule(fromRaw, toRaw, text, maxSamples) {
    var rule = makeCustomRule(fromRaw, toRaw, 'custom:preview');
    var src = String(text == null ? '' : text);
    if (!rule) return { ok: false, count: 0, text: src, samples: [] };
    var lines = src.split('\n');
    var lim = typeof maxSamples === 'number' && maxSamples > 0 ? maxSamples : 5;
    var samples = [];
    var out = [];
    var total = 0;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (/^\s*※/.test(line)) { out.push(line); continue; }
      var acc = { count: 0, from: '', to: '' };
      var next = replaceRuleInLine(line, rule, acc);
      out.push(next);
      if (acc.count > 0) {
        total += acc.count;
        if (samples.length < lim) samples.push({ before: line, after: next });
      }
    }
    return { ok: true, count: total, text: out.join('\n'), samples: samples };
  }

  /** 텍스트의 표기만 표준으로 통일한다 (변경 목록은 normalizeWithChanges). */
  function normalizeText(text) {
    return applyRules(text, activeRules()).text;
  }

  /** { text, count, changes:[{id,label,from,to,count}] } — '표기 정리' 배너 미리보기용 */
  function normalizeWithChanges(text) {
    return applyRules(text, activeRules());
  }

  /* ───────────────────────── 2. 동작명 사전 ─────────────────────────
   * [이름, 그룹, 추가 별칭(영문), 한국어 키워드, 복수형 허용]
   * 실제 센터 스케줄(12월 임시 스케줄 + 1-2월 통합 스케줄)에 나온 표기를 표준 표기로 다듬어 담았다.
   */
  var RAW_CATALOG = [
    // ── 에르그 ──
    ['Row', 'erg', ['Row Erg', 'RowErg', 'Rowing', 'Rower'], ['로잉', '로잉머신', '로잉 에르그'], 0],
    ['Ski', 'erg', ['Ski Erg', 'SkiErg'], ['스키', '스키에르그', '스키 에르그'], 0],
    ['Run', 'erg', ['Run Erg', 'RunErg', 'Treadmill', 'Tredmill'], ['런', '런닝', '러닝', '트레드밀', '런머신'], 0],
    ['Bike', 'erg', ['Bike Erg', 'BikeErg', 'Assault Bike', 'Echo Bike', 'Air Bike'], ['바이크', '사이클', '에어바이크', '어썰트바이크'], 0],
    ['Erg', 'erg', ['Single Erg', 'Any Erg'], ['에르그', '유산소머신', '유산소 머신', '에르그머신'], 0],

    // ── 하이록스 · 슬레드 ──
    ['Sled Push', 'hyrox', ['Sled Shoulder Push'], ['슬레드', '슬레드 푸시', '슬레드 숄더 푸시', '썰매 밀기'], 0],
    ['Sled Pull', 'hyrox', [], ['슬레드 풀', '슬레드풀', '썰매 당기기'], 0],
    ['Sled Shuttle Run', 'hyrox', [], ['슬레드 셔틀런'], 0],
    ['Shuttle Run', 'hyrox', ['Suttle Run'], ['셔틀런'], 0],
    ["Heavy Farmer's Carry", 'hyrox', [], ['파머스 캐리', '파머스캐리', '헤비 파머스 캐리', '농부 걷기'], 0],
    ['KB Carry', 'kb', [], ['케틀벨 캐리', '케틀벨캐리'], 0],
    ['KB Plate Step-up', 'kb', ['KB Plate Step Up'], ['케틀벨 플레이트 스텝업', 'KB 플레이트 스텝업'], 1],
    ['KB Plate Step over', 'kb', [], ['케틀벨 플레이트 스텝오버'], 0],

    // ── 바벨(BB) ──
    ['BB Back Squat', 'bb', [], [], 0],
    ['BB Front Squat', 'bb', [], [], 0],
    ['BB Zercher Squat', 'bb', [], [], 0],
    ['BB Zercher Lunge', 'bb', [], [], 1],
    ['BB Split Squat', 'bb', [], [], 0],
    ['BB Bench Press', 'bb', [], [], 0],
    ['BB Close Grip Bench Press', 'bb', [], [], 0],
    ['BB Incline Bench Press', 'bb', [], [], 0],
    ['BB Floor Press', 'bb', [], [], 0],
    ['BB Push Press', 'bb', [], [], 0],
    ['BB Thruster', 'bb', [], [], 0],
    ['BB Landmine Thruster', 'bb', [], ['랜드마인', '랜드마인 스러스터', '바벨 랜드마인 스러스터'], 0],
    ['BB Hip Thruster', 'bb', [], [], 0],
    ['DL', 'bb', [], [], 0],
    ['RDL', 'bb', [], [], 0],
    ['Sumo DL', 'bb', [], [], 0],
    ['BB DL', 'bb', ['Deadlift', 'Deadlifts', 'BB Deadlift', 'BB Deadlifts'], ['데드리프트'], 0],
    ['BB Conventional DL', 'bb', ['BB Conventional Deadlift', 'BB Conventional Deadlifts'], [], 0],
    ['BB Deficit DL', 'bb', ['BB Deficit Deadlift', 'BB Deficit Deadlifts'], [], 0],
    ['BB RDL', 'bb', ['BB Romanian Deadlift', 'BB Romanian Deadlifts', 'BB Romanian DL'], ['바벨 알디엘', '비비 알디엘', '바벨 루마니안 데드리프트', '비비 루마니안 데드리프트'], 0],
    ['BB Sumo DL', 'bb', ['BB Sumo Deadlift', 'BB Sumo Deadlifts'], [], 0],
    ['BB Sumo DL & High Pull', 'bb', ['Sumo Deadlift High Pull', 'BB Sumo Deadlift High Pull'], ['바벨 스모 데드리프트 하이풀'], 0],
    ['High Pull', 'bb', [], ['하이 풀', '하이풀'], 0],
    ['BB DL & Row', 'bb', [], ['바벨 데드리프트 로우'], 0],
    ['BB Row', 'bb', ['Bent Over Row', 'BB Bent-over Row', 'BB Bent Over Row', 'Barbell Bent-over Row', 'Barbell Row'], ['바벨 로우', '바벨 벤트오버 로우', '벤트오버 로우', '벤트 오버 로우'], 0],
    ['BB Pendlay Row', 'bb', [], ['펜들레이 로우'], 0],
    ['BB T-bar Row', 'bb', [], ['티바', '티바 로우', 'T바 로우'], 0],
    ['BB Reverse Lunge', 'bb', [], [], 1],
    ['BB Deficit Reverse Lunge', 'bb', ['BB FFE Reverse Lunge'], ['디피싯 리버스 런지', '바벨 디피싯 리버스 런지'], 1],
    ['Front Squat', 'bb', [], ['프론트 스쿼트'], 0],
    ['Overhead Squat', 'bb', ['OHS'], ['오버헤드 스쿼트'], 0],
    ['BB Clean & Jerk', 'bb', [], ['바벨 클린 앤 저크'], 0],
    ['BB Hang Clean & Jerk', 'bb', [], ['바벨 행 클린 앤 저크'], 0],
    ['BB S2O', 'bb', ['BB Shoulder to Overhead'], ['바벨 숄더투오버헤드', '비비 에스투오'], 0],
    ['BB OHP', 'bb', ['BB Overhead Press'], ['바벨 오버헤드프레스', '비비 오에이치피'], 0],

    // ── 덤벨(DB) ──
    ['DB Bench Press', 'db', [], [], 0],
    ['DB Incline Press', 'db', [], [], 0],
    ['DB Chest Fly', 'db', [], [], 0],
    ['DB Push/Bench Press', 'db', [], [], 0],
    ['DB Goblet Squat', 'db', [], [], 0],
    ['DB Goblet Lunge', 'db', [], [], 1],
    ['DB Narrow Squat', 'db', [], [], 0],
    ['DB Bulgarian Split Squat', 'db', [], [], 0],
    ['DB Thruster', 'db', [], [], 0],
    ['DB Push Press', 'db', [], [], 0],
    ['DB OHP', 'db', ['DB Strict Press'], ['덤벨 오버헤드프레스', '덤벨 오하'], 0],
    ['DB Hang Clean & Press', 'db', [], [], 0],
    ['DB Hang Squat Clean', 'db', [], [], 0],
    ['DB Clean & Jerk', 'db', [], [], 0],
    ['DB Snatch', 'db', [], [], 0],
    ['Alt. Single DB Snatch', 'db', ['Alt Single DB Snatch'], [], 0],
    ['DB Devil Press', 'db', [], [], 0],
    ['Single DB Devil Press', 'db', ['DB OA Devil Press', 'OA DB Devil Press', 'Single-arm DB Devil Press', 'Single Arm DB Devil Press'], ['싱글 덤벨 데빌 프레스', '싱글암 덤벨 데빌 프레스'], 0],
    ['DB Curl-Press-Extension', 'db', [], ['덤벨 컬 프레스 익스텐션'], 0],
    ['DB Alternating Lunge', 'db', ['DB Alt Lunge'], [], 1],
    ['DB Lunge', 'db', [], [], 1],
    ['DB Reverse Lunge', 'db', [], [], 1],
    ['DB RDL', 'db', ['DB Romanian Deadlift', 'DB Romanian Deadlifts', 'DB Romanian DL'], ['덤벨 알디엘', '덤벨 루마니안 데드리프트'], 0],
    ['DB Row', 'db', [], ['덤벨 로우'], 0],
    ['DB DL', 'db', ['DB Deadlift', 'DB Deadlifts'], ['덤벨 데드리프트'], 0],
    ['Upright Row', 'bb', [], ['업라이트 로우'], 0],
    ['Renegade Row', 'db', [], ['레니게이드 로우'], 1],
    ['DB Box Step-up', 'db', [], [], 1],
    ['Dual DB G2O', 'db', ['Dual DB GTO'], ['듀얼 덤벨 지투오'], 0],
    ['Dual DB Push Press', 'db', [], [], 0],
    ['Single DB Row', 'db', ['Single-arm DB Row', 'Single Arm DB Row', 'OA DB Row', 'DB OA Row'], ['싱글 덤벨 로우', '싱글암 덤벨 로우'], 0],
    ['Single DB OHP', 'db', ['Single-arm DB OHP', 'Single Arm DB OHP', 'OA DB OHP', 'DB OA OHP', 'Single DB Press', 'Single-arm DB Press', 'Single Arm DB Press', 'OA DB Press', 'DB OA Press'], ['싱글 덤벨 오버헤드프레스', '싱글암 덤벨 오하'], 0],
    ['Alt. Reverse Lunge', 'db', ['Alt Reverse Lunge'], [], 1],
    ['Heavy DB Clean', 'db', [], [], 0],
    ['Heavy DB Thruster', 'db', [], [], 0],

    // ── 케틀벨(KB) ──
    ['KB Swing', 'kb', [], [], 0],
    ['Heavy KB Swing', 'kb', [], [], 0],
    ['KB Double Swing', 'kb', [], [], 0],
    ['KB Russian Swing', 'kb', [], [], 0],
    ['KB Thruster', 'kb', [], [], 0],
    ['KB Gorilla Row', 'kb', [], [], 0],
    ['KB Alt Gorilla Row', 'kb', [], [], 0],
    ['KB Sumo Row', 'kb', [], [], 0],
    ['KB Seesaw Row', 'kb', [], [], 0],
    ['KB Chainsaw Row', 'kb', [], [], 0],
    ['Heavy Chainsaw Row', 'kb', [], [], 0],
    ['KB Hammer Curl', 'kb', [], [], 0],
    ['KB Narrow Squat', 'kb', [], [], 0],
    ['KB Bulgarian Split Squat', 'kb', [], [], 0],
    ['KB Staggered DL', 'kb', [], [], 0],
    ['KB DL', 'kb', ['KB Deadlift', 'KB Deadlifts'], ['케틀벨 데드리프트'], 0],
    ['KB Row', 'kb', [], ['케틀벨 로우'], 0],
    ['KB Deficit Push-up', 'kb', [], [], 1],
    ['KB Box Step-up', 'kb', [], [], 1],
    ['Single KB Clean & Squat', 'kb', [], [], 0],
    ['Single KB Lunge Thruster', 'kb', ['Single KB Lunges Thruster'], [], 0],

    // ── 메드볼 · 월볼 · 데드볼 · 플레이트 ──
    ['MB', 'medball', ['Deadball', 'D-Ball', 'Medball', 'Med Ball'], ['메드볼', '데드볼', '디볼'], 0],
    ['MB Slam', 'medball', ['Medball Slam'], ['메드볼 슬램'], 0],
    ['MB G2S', 'medball', [], ['메드볼 지투에스'], 0],
    ['MB L-sit Press', 'medball', [], ['메드볼 엘싯 프레스'], 0],
    ['WBS', 'medball', ['Wall Ball', 'Wall Ball Shot', 'Wall Ball Shots'], ['월볼', '월 볼', '월볼샷', '월볼 샷', '더블유비에스'], 0],
    ['MB Squat', 'medball', ['Deadball Squat'], ['메드볼 스쿼트', '데드볼 스쿼트'], 0],
    ['MB Clean & Squat', 'medball', ['Deadball Clean & Squat'], ['메드볼 클린 앤 스쿼트', '데드볼 클린 앤 스쿼트'], 0],
    ['MB Lunge', 'medball', ['Deadball Lunge'], ['메드볼 런지', '데드볼 런지'], 1],
    ['MB Over Shoulder', 'medball', ['Deadball Over Shoulder', 'MB Shoulder'], ['메드볼 오버 숄더', '데드볼 오버 숄더'], 0],
    ['MB Clean & Press', 'medball', ['Deadball Clean & Press'], ['메드볼 클린 앤 프레스', '데드볼 클린 앤 프레스'], 0],
    ['MB Clean to Lunge', 'medball', ['Deadball Clean to Lunge'], ['메드볼 클린 투 런지', '데드볼 클린 투 런지'], 0],
    ['MB Over Shoulder & Half Burpee', 'medball', ['Deadball Over Shoulder & Half Burpee'], ['메드볼 오버 숄더 앤 하프 버피'], 0],
    ['Plate In-Out Jump Squat', 'plate', [], [], 0],
    ['Plate OH Reverse Lunge', 'plate', [], [], 1],
    ['Plate Overhead Lunge', 'plate', [], [], 1],
    ['Plate Sit-up Press', 'plate', [], [], 0],
    ['Plate Snatch', 'plate', ['Plate G2O', 'Plate G2OH', 'Plate GTO', 'Plate Ground to Overhead'], ['플레이트 스내치', '플레이트 지투오', '플레이트 겟투오버헤드'], 0],
    ['Plate Snatch & Hold', 'plate', [], ['플레이트 스내치 앤 홀드'], 0],

    // ── 맨몸 · 짐네스틱 ──
    ['Burpee', 'body', [], ['버피'], 1],
    ['Half Burpee', 'body', ['Half Burpees'], ['하프 버피', '하프버피'], 1],
    ['Burpee Broad Jump', 'body', [], ['버피 브로드 점프'], 1],
    ['Burpee Box Jump', 'body', [], ['버피 박스 점프'], 1],
    ['Burpee Bar Touch', 'body', ['Burpee Bar(chest) touch', 'Burpee Chest Bar Touch'], ['버피 바 터치'], 1],
    ['Burpee Over DB', 'body', [], ['버피 오버 덤벨'], 1],
    ['Burpee Over the KB', 'body', [], ['버피 오버 케틀벨'], 1],
    ['Burpee to Plate', 'body', ['Burpee on the Plate', 'Burpee Over Plate'], ['플레이트 버피', '버피 투 플레이트', '버피 온 더 플레이트'], 1],
    ['Burpee Bench Hop', 'body', [], ['버피 벤치 홉'], 1],
    ['Bench Hop', 'body', [], ['벤치 홉', '벤치홉'], 1],
    ['Synchro Burpee', 'synchro', [], [], 1],
    ['Pull-up', 'body', [], ['풀업', '턱걸이', '풀 업'], 1],
    ['Push-up', 'body', [], ['푸시업', '푸쉬업', '팔굽혀펴기'], 1],
    ['Hand-Release Push-up', 'body', [], ['핸드릴리즈 푸시업', '핸드 릴리즈 푸시업'], 1],
    ['Deficit Push-up', 'body', [], ['디피싯 푸시업'], 1],
    ['Decline/Incline Push-up', 'body', [], ['디클라인 푸시업', '인클라인 푸시업'], 1],
    ['Sit-up', 'body', [], ['싯업', '윗몸일으키기', '싯 업'], 1],
    ['AbMat Sit-up', 'body', [], ['앱매트 싯업', '앱맷 싯업', '어브매트 싯업'], 1],
    ['V-up', 'body', [], ['브이업', '브이 업'], 1],
    ['Cross V-up', 'body', [], ['크로스 브이업'], 1],
    ['T2B', 'body', ['Toes to Bar', 'Toes-to-Bar'], ['투투비', '토즈투바', '토투바', 'T투비', '발끝치기'], 0],
    ['One-Leg T2B', 'body', [], ['원레그 투투비', '한발 투투비'], 0],
    ['K2C', 'body', ['Knees to Chest'], ['니투체스트', '무릎가슴'], 0],
    ['Air Squat', 'body', [], ['에어 스쿼트', '맨몸 스쿼트'], 1],
    ['Synchro Air Squat', 'synchro', [], [], 1],
    ['Jump Squat', 'body', [], ['점프 스쿼트'], 1],
    ['Jumping Lunge', 'body', [], ['점핑 런지'], 1],
    ['Broad Jump', 'body', [], ['브로드 점프'], 1],
    ['Box Jump', 'body', [], ['박스 점프', '박스점프'], 1],
    ['Box Jump Over', 'body', ['Box Jump-over'], ['박스 점프 오버'], 1],
    ['Box Step-up', 'body', ['Box Step Up'], ['박스 스텝업'], 1],
    ['Step-up', 'body', ['Step Up'], ['스텝업'], 1],
    ['Reverse Lunge', 'body', [], ['리버스 런지'], 1],
    ['Hollow Hold', 'body', [], ['할로우 홀드', '할로우홀드'], 0],
    ['Hanging Hollow', 'body', [], ['행잉 할로우'], 0],
    ['Plank Hold', 'body', [], ['플랭크 홀드'], 0],
    ['Weighted Plank', 'body', [], ['웨이티드 플랭크'], 0],
    ['Plank Shoulder Tap', 'body', [], ['플랭크 숄더 탭'], 1],
    ['Wall Sit', 'body', [], ['월싯', '월 시트'], 0],
    ['Floor Leg Raise', 'body', [], ['레그 레이즈'], 1],
    ['Cross Toe Touch', 'body', [], ['크로스 토 터치'], 0],
    ['Side Step', 'body', [], ['사이드 스텝'], 0],
    ['Band Pull-Apart', 'band', ['Band Pull Apart'], ['밴드 풀어파트', '밴드 풀 어파트'], 0],
    ['Band Upright Row', 'band', [], ['밴드 업라이트 로우'], 0],
    ['Ring Row', 'body', [], ['링 로우'], 1],
    ['TRX Row', 'body', [], ['TRX 로우', '티알엑스 로우'], 1],
    ['Inverted Row', 'body', ['Inverse Row'], ['인버티드 로우'], 1],
    ['Tricep Dip', 'body', ['Triceps Dip'], ['트라이셉 딥'], 1],
    ['Synchro Devil Press', 'synchro', [], ['싱크로 데빌 프레스'], 0],
    ['Synchro DB Thruster', 'synchro', [], ['싱크로 덤벨 스러스터'], 0],
    ['Synchro DB Lunge', 'synchro', [], ['싱크로 덤벨 런지'], 1],
    ['Synchro Speed Squat', 'synchro', [], ['싱크로 스피드 스쿼트'], 0]
  ];

  // 영문 토큰 → 한국어 (자동완성 한국어 키워드 자동 생성용)
  var KO_WORD = {
    'BB': '바벨', 'DB': '덤벨', 'KB': '케틀벨', 'MB': '메드볼', 'Plate': '플레이트', 'Deadball': '데드볼',
    'Dual': '듀얼', 'Single-arm': '싱글암', 'Single': '싱글', 'OA': '원암', 'Alt.': '알터네이트', 'Alt': '알터네이트',
    'Heavy': '헤비', 'Synchro': '싱크로', 'Alternating': '알터네이팅', 'One-Leg': '원레그', 'Half': '하프',
    'Squat': '스쿼트', 'Deadlift': '데드리프트', 'Bench': '벤치', 'Press': '프레스', 'Get-up': '겟업',
    'Push': '푸시', 'Push-up': '푸시업', 'Push-ups': '푸시업', 'Pull-up': '풀업', 'Sit-up': '싯업', 'V-up': '브이업',
    'Row': '로우', 'Swing': '스윙', 'Lunge': '런지', 'Lunges': '런지', 'Burpee': '버피', 'Clean': '클린', 'Jerk': '저크',
    'Snatch': '스내치', 'Thruster': '스러스터', 'Step-up': '스텝업', 'Step': '스텝', 'Jump': '점프', 'Jumps': '점프',
    'Over': '오버', 'Box': '박스', 'Wall': '월', 'Ball': '볼', 'Carry': '캐리', 'Slam': '슬램', 'Dip': '딥',
    'T2B': '투투비', 'WBS': '월볼', 'Single': '싱글', 'MB': '메드볼', 'K2C': '케이투씨', 'Devil': '데빌', 'Plank': '플랭크', 'Hollow': '할로우', 'Hold': '홀드',
    'Air': '에어', 'Front': '프론트', 'Back': '백', 'Goblet': '고블렛', 'Bulgarian': '불가리안', 'Split': '스플릿',
    'Landmine': '랜드마인', 'T-bar': '티바', 'Pendlay': '펜들레이', 'Deficit': '디피싯', 'Reverse': '리버스',
    'Romanian': '루마니안', 'Sumo': '스모', 'Conventional': '컨벤셔널', 'Shoulder': '숄더', 'Tap': '탭',
    'Floor': '플로어', 'Leg': '레그', 'Raise': '레이즈', 'Cross': '크로스', 'Toe': '토', 'Touch': '터치',
    'Side': '사이드', 'Weighted': '웨이티드', "Farmer's": '파머스', 'Sled': '슬레드', 'Shuttle': '셔틀', 'Run': '런',
    'Bike': '바이크', 'Ski': '스키', 'Erg': '에르그', 'Pull': '풀', 'Apart': '어파트', 'Upright': '업라이트',
    'Band': '밴드', 'Tricep': '트라이셉', 'Dip': '딥', 'Narrow': '내로우', 'Chest': '체스트', 'Fly': '플라이',
    'Incline': '인클라인', 'Close': '클로즈', 'Grip': '그립', 'Hip': '힙', 'Zercher': '저처', 'Hang': '행',
    'Staggered': '스태거드', 'Seesaw': '시소', 'Gorilla': '고릴라', 'Chainsaw': '체인소', 'Hammer': '해머', 'Curl': '컬',
    'Double': '더블', 'Russian': '러시안', 'In-Out': '인아웃', 'Speed': '스피드', 'Medball': '메드볼',
    'Hand-Release': '핸드릴리즈', 'Decline/Incline': '디클라인 인클라인', 'One-Leg': '원레그', 'Devil': '데빌',
    'Bent': '벤트', 'Ring': '링', 'TRX': 'TRX', 'Inverted': '인버티드', 'Renegade': '레니게이드', 'Overhead': '오버헤드',
    'Jumping': '점핑', 'Broad': '브로드', 'S2O': '에스투오', 'OHP': '오에이치피', 'G2O': '지투오', 'G2S': '지투에스',
    'RDL': '알디엘', 'DL': '데드리프트', 'L-sit': '엘싯', 'High': '하이', 'Pull': '풀',
    'Curl-Press-Extension': '컬 프레스 익스텐션', 'Plate': '플레이트'
  };

  function autoKoWords(name) {
    var toks = String(name).split(' ');
    var out = [];
    for (var i = 0; i < toks.length; i++) {
      var k = KO_WORD[toks[i]];
      if (!k) return '';
      out.push(k);
    }
    return out.join(' ');
  }

  function buildCatalog() {
    var list = [];
    for (var i = 0; i < RAW_CATALOG.length; i++) {
      var r = RAW_CATALOG[i];
      var name = r[0];
      var ko = (r[3] || []).slice();
      var auto = autoKoWords(name);
      if (auto && ko.indexOf(auto) < 0) ko.push(auto);
      var aliases = (r[2] || []).slice();
      list.push({
        name: name,
        group: r[1],
        aliases: aliases,
        ko: ko,
        plural: !!r[4],
        order: i,
        w: (FREQ[name] || 0)
      });
    }
    return list;
  }

  // 실제 12월·1~2월 스케줄에서 잰 등장 빈도 (자동완성 동점 정렬용)
  var FREQ = {
    "Ski": 30, "Erg": 27, "Bike": 23, "Row": 23, "Run": 21, "Box Jump": 7, "Burpee": 7, "DB Thruster": 6,
    "BB Push Press": 5, "Burpee to Plate": 5, "DB Devil Press": 5, "WBS": 5, "BB Back Squat": 4,
    "BB Bench Press": 4, "Burpee Broad Jump": 4, "DB Push Press": 4, "MB Over Shoulder": 4, "Plate Snatch": 5,
    "Push-up": 4, "Sled Push": 4, "BB Floor Press": 3, "BB Front Squat": 3, "BB Sumo DL": 3,
    "Burpee Bar Touch": 3, "DB Bulgarian Split Squat": 3, "DB Goblet Squat": 3, "Hand-Release Push-up": 3,
    "Heavy DB Clean": 3, "KB Gorilla Row": 3, "AbMat Sit-up": 2, "Air Squat": 2, "BB Hang Clean & Jerk": 2,
    "BB Pendlay Row": 2, "BB Reverse Lunge": 2, "BB Row": 2, "BB S2O": 2,
    "BB T-bar Row": 2, "BB Thruster": 2, "Band Pull-Apart": 2, "Box Jump Over": 2, "Burpee Over DB": 2,
    "DB Bench Press": 2, "DB Clean & Jerk": 2, "DB Incline Press": 2, "DB Lunge": 2, "DB Reverse Lunge": 2,
    "Dual DB G2O": 2, "Heavy Farmer's Carry": 2, "Heavy KB Swing": 2, "KB Box Step-up": 2, "KB Plate Step-up": 2,
    "MB Slam": 2, "Shuttle Run": 2, "Single DB Row": 2, "Sled Pull": 2, "Step-up": 2, "Synchro Air Squat": 2,
    "T2B": 2, "Tricep Dip": 2, "V-up": 2, "Wall Sit": 2, "Alt. Reverse Lunge": 1, "Alt. Single DB Snatch": 1, "Bench Hop": 1, "High Pull": 1,
    "BB Clean & Jerk": 1, "BB Close Grip Bench Press": 1, "BB Conventional DL": 1, "BB DL": 1, "BB DL & Row": 1,
    "BB Deficit DL": 1, "BB Deficit Reverse Lunge": 1, "BB Hip Thruster": 1,
    "BB Incline Bench Press": 1, "BB Landmine Thruster": 1, "BB OHP": 1, "BB RDL": 3, "BB Split Squat": 1,
    "BB Sumo DL & High Pull": 1, "BB Zercher Lunge": 1, "BB Zercher Squat": 1, "Band Upright Row": 1,
    "Box Step-up": 1, "Broad Jump": 1, "Burpee Bench Hop": 1, "Burpee Box Jump": 1, "Burpee Over the KB": 1,
    "Cross Toe Touch": 1, "Cross V-up": 1, "DB Alternating Lunge": 1, "DB Box Step-up": 1, "DB Chest Fly": 1,
    "DB Curl-Press-Extension": 1, "DB Goblet Lunge": 1, "DB Hang Clean & Press": 1, "DB Hang Squat Clean": 1,
    "DB Narrow Squat": 1, "Single DB Devil Press": 1, "DB Push/Bench Press": 1, "DB RDL": 1, "DB Snatch": 1,
    "DB OHP": 1, "MB Clean & Press": 1, "MB Clean & Squat": 1, "MB Clean to Lunge": 1,
    "MB Lunge": 1, "MB Over Shoulder & Half Burpee": 1, "MB Squat": 1, "Decline/Incline Push-up": 1,
    "Dual DB Push Press": 1, "Floor Leg Raise": 1, "Hanging Hollow": 1, "Heavy Chainsaw Row": 1,
    "Heavy DB Thruster": 1, "Hollow Hold": 1, "Jump Squat": 1, "Jumping Lunge": 1, "K2C": 1, "KB Alt Gorilla Row": 1,
    "KB Bulgarian Split Squat": 1, "KB Carry": 1, "KB Chainsaw Row": 1, "KB Deficit Push-up": 1, "KB Double Swing": 1,
    "KB Hammer Curl": 1, "KB Narrow Squat": 1, "KB Plate Step over": 1, "KB Russian Swing": 1, "KB Seesaw Row": 1,
    "KB Staggered DL": 1, "KB Sumo Row": 1, "KB Swing": 1, "KB Thruster": 1, "MB G2S": 1, "MB L-sit Press": 1,
    "One-Leg T2B": 1, "Plank Hold": 1, "Plank Shoulder Tap": 1, "Plate In-Out Jump Squat": 1,
    "Plate OH Reverse Lunge": 1, "Plate Overhead Lunge": 1, "Plate Sit-up Press": 1, "Plate Snatch & Hold": 1, "Pull-up": 1, "Side Step": 1, "Single KB Clean & Squat": 1,
    "Single KB Lunge Thruster": 1, "Single DB OHP": 2, "Sit-up": 1,
    "Sled Shuttle Run": 1, "Synchro Burpee": 1, "Synchro DB Lunge": 1, "Synchro DB Thruster": 1,
    "Synchro Devil Press": 1, "Synchro Speed Squat": 1, "Weighted Plank": 1
  };

  var CATALOG = buildCatalog();
  var CATALOG_BY_NAME = {};
  CATALOG.forEach(function (e) { CATALOG_BY_NAME[e.name] = e; });

  /* ───────────────────────── 구조/용어 자동완성 (v1.9.0) ─────────────────────────
   * WOD 상단에 자주 쓰는 구조 키워드 — CATALOG(동작 사전)과 분리한다.
   * 장비 세팅·월간 동작 주기표·전후 이력 통계에는 절대 섞이지 않는다. */
  var STRUCTURE_TERMS = [
    'Cash-in', 'Cash-out', 'Buy-in', 'Buy-out', 'EMOM', 'AMRAP', 'For Time', 'E2MOM', 'E3MOM', 'Every',
    'Rest', 'Synchro', 'I go, you go', 'Tabata', 'Chipper', 'Ladder', 'Partner', 'Team of', 'Rounds',
    'Reps', 'Min', 'Sec', 'Cal', 'Unbroken', 'YGIG'
  ];

  /* ───────────────────────── 오타 1탭 제안 (v1.9.0) ─────────────────────────
   * 4글자 이상 영문 단어가 사전 동작/용어와 편집 거리 1~2 일 때만 제안한다 (자동 교체 금지).
   * 정확한 동작·별칭·약어·흔한 구조 단어는 제안하지 않는다. */
  var TYPO_EXTRA_WORDS = ['time', 'cap', 'max', 'remain', 'target', 'round', 'rounds', 'rep', 'reps', 'set', 'sets',
    'each', 'hold', 'on', 'off', 'for', 'and', 'the', 'with', 'from', 'this', 'that', 'then', 'than', 'they',
    'have', 'will', 'your', 'you', 'can', 'are', 'was', 'were', 'when', 'into', 'over', 'under', 'work',
    'minute', 'minutes', 'second', 'seconds', 'body', 'weight', 'scale', 'rx', 'scaled', 'beginner',
    'advanced', 'interval', 'station', 'stations', 'movement', 'wod', 'note', 'notes', 'option', 'options',
    'choice', 'level', 'score', 'sprint', 'tempo', 'start', 'finish', 'split', 'total', 'left', 'right',
    'side', 'alternate', 'alternating', 'repeat', 'complete', 'completed', 'attempt', 'every', 'igyg', 'yg', 'ig'];
  function typoCompact(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z]/g, ''); }
  var TYPO_INDEX = null;
  function buildTypoIndex() {
    if (TYPO_INDEX) return TYPO_INDEX;
    var known = {}, targets = {}, keys = [];
    function addToken(tok) {
      var disp = String(tok == null ? '' : tok).replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
      if (!disp) return;
      var c = typoCompact(disp);
      if (!c) return;
      known[c] = true;
      if (c.length >= 4 && !targets[c]) { targets[c] = disp; keys.push(c); }
    }
    CATALOG.forEach(function (e) {
      [e.name].concat(e.aliases || []).forEach(function (p) {
        String(p).split(/[\s\/&,()]+/).forEach(function (tok) {
          if (!tok) return;
          addToken(tok);
          String(tok).split(/[-\u2013\u2014]/).forEach(function (seg) { addToken(seg); });
        });
      });
    });
    STRUCTURE_TERMS.forEach(function (t) {
      String(t).split(/[\s,]+/).forEach(function (tok) { if (tok) addToken(tok); });
    });
    TYPO_EXTRA_WORDS.forEach(function (w) { known[typoCompact(w)] = true; });
    TYPO_INDEX = { known: known, targets: targets, keys: keys };
    return TYPO_INDEX;
  }
  function editDistance(a, b, maxD) {
    a = String(a); b = String(b);
    var la = a.length, lb = b.length;
    if (maxD != null && Math.abs(la - lb) > maxD) return maxD + 1;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= lb; j++) prev[j] = j;
    for (i = 1; i <= la; i++) {
      cur[0] = i;
      var rowMin = cur[0];
      for (j = 1; j <= lb; j++) {
        var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        var v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        cur[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (maxD != null && rowMin > maxD) return maxD + 1;
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[lb];
  }
  /** 본문에서 사전 동작/용어와 1~2글자 차이나는 4글자 이상 영문 단어를 찾는다 (자동 교체 X · 누를 때만 교체). */
  function typoSuggestions(text, opts) {
    text = String(text == null ? '' : text);
    var idx = buildTypoIndex();
    var out = [];
    var seen = {};
    var limit = opts && opts.limit ? opts.limit : 6;
    var lines = text.split('\n');
    var offset = 0;
    for (var li = 0; li < lines.length; li++) {
      var line = lines[li];
      var lineStart = offset;
      offset += line.length + 1;
      if (/^\s*※/.test(line)) continue; // ※ 안내줄 제외
      if (/^\s*\[/.test(line)) continue; // 대괄호 메모 제외
      var re = /[A-Za-z][A-Za-z'\u2019\-]*/g, m;
      while ((m = re.exec(line))) {
        var word = m[0].replace(/['\u2019\-]+$/g, '');
        if (word.length < 4) continue;
        if (!/^[A-Za-z]+(?:['\u2019\-][A-Za-z]+)*$/.test(word)) continue;
        var comp = typoCompact(word);
        if (comp.length < 4) continue;
        if (idx.known[comp]) continue; // 정확한 동작·별칭·약어·구조 용어
        // 구조 용어를 입력 중인 접두어(Cash → Cash-in, AMRA → AMRAP)는 오타로 보지 않는다
        var isTermPrefix = false;
        for (var tp = 0; tp < STRUCTURE_TERMS.length; tp++) {
          var tcomp = typoCompact(STRUCTURE_TERMS[tp]);
          if (tcomp.length > comp.length && tcomp.indexOf(comp) === 0) { isTermPrefix = true; break; }
        }
        if (isTermPrefix) continue;
        var bestC = '', bestD = 3;
        for (var k = 0; k < idx.keys.length; k++) {
          var key = idx.keys[k];
          if (Math.abs(key.length - comp.length) > 2) continue;
          var d = editDistance(comp, key, 2);
          if (d < 1 || d > 2) continue;
          if (d < bestD || (d === bestD && (key.length < bestC.length || (key.length === bestC.length && key < bestC)))) {
            bestD = d; bestC = key;
          }
        }
        if (!bestC) continue;
        var suggestion = idx.targets[bestC];
        if (!suggestion || suggestion.toLowerCase() === word.toLowerCase()) continue;
        var start = lineStart + m.index;
        var end = start + word.length;
        var dedupe = word.toLowerCase() + '>' + suggestion;
        if (seen[dedupe]) continue;
        seen[dedupe] = true;
        out.push({ word: word, suggestion: suggestion, start: start, end: end, distance: bestD });
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  /* ───────────────────────── 정규식 만들기 ─────────────────────────
   * 'BB T-bar Row' 처럼 하이픈·어퍼스트로피·마침표가 있는 이름도
   * 하이픈 유무·공백 유무를 유연하게 받아 준다.
   */
  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function namePattern(name, plural) {
    var toks = String(name).split(/\s+/).filter(Boolean);
    var out = [];
    for (var i = 0; i < toks.length; i++) {
      var t = toks[i];
      // 하이픈: 'T-bar' / 'T bar' / 'Tbar' 모두
      var parts = t.split(/-/).map(escapeRe);
      var body = parts.join('[\\s\\u2010-\\u2015-]*');
      body = body.replace(/\\'/g, "['\\u2019]").replace(/\\\./g, '\\.?');
      out.push(body);
    }
    if (plural) {
      // 복수형은 앞머리 명사(Burpees Over the KB)나 끝 명사(Box Jumps) 어느 쪽에 붙어도 받아 준다
      out[0] += 's?';
      if (out.length > 1) out[out.length - 1] += 's?';
    }
    return out.join('[\\s\\u00a0]+');
  }

  var DETECT_PATTERNS = null;
  function detectPatterns() {
    if (DETECT_PATTERNS) return DETECT_PATTERNS;
    var arr = [];
    CATALOG.forEach(function (e) {
      arr.push({ name: e.name, src: namePattern(e.name, e.plural) });
      (e.aliases || []).forEach(function (a) {
        if (!a || /[()]/.test(a)) return; // 괄호 들어간 원문 변형은 정규식에서 특수문자로 오인하지 않게 건너뛴다
        arr.push({ name: e.name, src: namePattern(a, e.plural) });
      });
    });
    // 긴 표현부터 — 'BB Row'가 'Row'(에르그)보다 먼저 잡히고, 잡힌 구간은 가려서 짧은 이름이 중복으로 걸리지 않게 한다
    arr.sort(function (a, b) { return b.src.length - a.src.length; });
    arr.forEach(function (p) {
      p.re = new RegExp(p.src, 'gi');
    });
    DETECT_PATTERNS = arr;
    return arr;
  }

  // 한국어 동작 표현 → 동작명 (2월 시트의 한국어 줄: 'YGIG 버피 멸망전' 등)
  var KO_DETECT = [
    { ko: '슬레드 숄더 푸시', name: 'Sled Push' },
    { ko: '슬레드 셔틀런', name: 'Sled Shuttle Run' },
    { ko: '슬레드 푸시', name: 'Sled Push' },
    { ko: '슬레드 풀', name: 'Sled Pull' },
    { ko: '플레이트 스내치', name: 'Plate Snatch' },
    { ko: '유산소 머신', name: 'Erg' },
    { ko: '박스 점프', name: 'Box Jump' },
    { ko: '셔틀런', name: 'Shuttle Run' },
    { ko: '월볼', name: 'WBS' },
    { ko: '토투바', name: 'T2B' },
    { ko: '메드볼', name: 'MB' },
    { ko: '데드볼', name: 'MB' },
    { ko: '디볼', name: 'MB' },
    { ko: '버피', name: 'Burpee' },
    { ko: '런', name: 'Run' }
  ];
  var KO_DETECT_SORTED = KO_DETECT.slice().sort(function (a, b) { return b.ko.length - a.ko.length; });

  function isWordChar(c) { return !!c && /[A-Za-z0-9]/.test(c); }
  function isHangulChar(c) { return !!c && /[\uAC00-\uD7A3\u3131-\u318E]/.test(c); }

  /* 에르그 Row 문맥 판정
   * 'Row' 앞에 수식·장비·동작 단어가 붙으면 힘 동작(Bent Over Row · DB Row · Ring Row · Upright Row · TRX Row …)이라
   * 에르그 Row 로 세지 않는다. 단독이거나 에르그 문맥(Row: 16 / 12 cal, 2000m Row, Row/Ski, 30sec Row Sprint, cal Row …)만 허용.
   * 앞 토큰에 숫자가 있으면(2000m · 12/10cal · 30sec · 8/8) 에르그 문맥으로 본다.
   */
  var ROW_PREV_OK = {
    cal: 1, kcal: 1, max: 1, or: 1, and: 1, then: 1, amrap: 1, emom: 1,
    a: 1, b: 1, c: 1, d: 1, part: 1, round: 1, rounds: 1, rep: 1, reps: 1, set: 1, sets: 1, min: 1, mins: 1, sec: 1, secs: 1,
    // 인터벌·포맷 문맥(IGYG 10 Burpee · YG 30sec · Buy-in: 200m Row · Easy Row · 30sec Row Sprint …)과 한국어 '유산소'
    igyg: 1, ygig: 1, yg: 1, ig: 1, easy: 1, sprint: 1, 'buy-in': 1, buyin: 1, 'cash-in': 1, cashin: 1, '유산소': 1
  };
  function isErgRowContext(text, start) {
    var ls = text.lastIndexOf('\n', start - 1) + 1;
    var before = text.slice(ls, start);
    var m = /(\S+)\s*$/.exec(before);
    if (!m) return true; // 줄 시작 또는 공백만 앞에 있음
    var tok = m[1].replace(/^[^0-9A-Za-z\uAC00-\uD7A3]+/, '').replace(/[^0-9A-Za-z\uAC00-\uD7A3]+$/, '');
    if (!tok) return true;                        // 구분자(| → • - : 등) 뒤
    if (!/[A-Za-z\uAC00-\uD7A3]/.test(tok)) return true; // 숫자만 (20 Row 등)
    if (/\d/.test(tok)) return true;              // 2000m · 12/10cal · 30sec · 8/8
    if (ROW_PREV_OK[tok.toLowerCase()]) return true;
    // 슬래시로 이어 쓴 운동 선택(Ski/Row · Bike/Row · Run/Row) — v1.10.0 슬래시 공백 정리 뒤에도 에르그 Row 로 센다
    if (/\/$/.test(m[1]) && /^(?:row|ski|run|bike|treadmill|erg)$/i.test(tok)) return true;
    return false;
  }

  /* ───────────────────────── 2-b. 집계·검색·이력 전용 묶김 (v1.7.0) ─────────────────────────
   * 시트·TV·편집 본문의 원문 표기와 표기 정리(normalizeText)·자동완성 사전(CATALOG)은 그대로 둔다.
   * detectMovements / buildOccurrenceIndex / occurrenceFor / canonicalName 에서만 아래 규칙으로 그룹 이름을 만든다.
   *   1) 복합 동작은 구성 동작으로 나눠 센다 (Burpee Bench Hop → Burpee + Bench Hop, BB DL & Row → BB DL + BB Row …)
   *      Clean & Jerk · Clean & Press · Clean & Squat 같은 한 세트 콤보는 나누지 않는다.
   *   2) Burpee 변형(Broad Jump · Box Jump · Bar Touch · Over DB · Over the KB · to Plate · Half Burpee · Synchro Burpee)은
   *      Burpee 하나로 합친다 (위 복합 분리 규칙이 먼저 적용된다).
   *   3) 수식어 Heavy · Synchro · Alt. · Alt · Alternating · Deficit · One-Leg · Cross · Speed 를 떼고,
   *      동작 맨 앞의 Single / Dual (Single DB …, Dual DB …, Single KB …) 을 떼어 기본 동작으로 묶는다.
   *      Weighted · Reverse · Incline/Decline · Narrow · Sumo · Strict · DB/KB Box Step-up 은 떼지 않는다.
   *      'Ski / Row Single' 처럼 동작 뒤에 붙는 Single 은 'Single' 앞에 동작이 있으므로 건드리지 않는다.
   */
  var GROUP_SPLITS = {
    'Burpee Bench Hop': ['Burpee', 'Bench Hop'],
    'Burpee Box Jump': ['Burpee', 'Box Jump'],
    'MB Over Shoulder & Half Burpee': ['MB Over Shoulder', 'Burpee'],
    'BB DL & Row': ['BB DL', 'BB Row'],
    'BB Sumo DL & High Pull': ['BB Sumo DL', 'High Pull']
  };
  var BURPEE_FAMILY = {
    'Burpee': 1, 'Half Burpee': 1, 'Burpee Broad Jump': 1, 'Burpee Bar Touch': 1,
    'Burpee Over DB': 1, 'Burpee Over the KB': 1, 'Burpee to Plate': 1, 'Synchro Burpee': 1
  };
  var GROUP_MODIFIER_RE = /(?:^|\s)(?:Heavy|Synchro|Alt\.?|Alternating|Deficit|One-Leg|Cross)(?=\s|$)/gi;
  var GROUP_PREFIX_RE = /^(?:Single|Dual)\s+(?=(?:DB|KB|BB|MB|Plate)\b)/i;

  /** 이름 하나가 집계·검색·이력에서 어떤 동작(들)로 잡히는지 — 보통 1개, 복합 분리는 2개 */
  function groupMovementNames(name) {
    var s = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
    if (!s) return [];
    if (Object.prototype.hasOwnProperty.call(GROUP_SPLITS, s)) return GROUP_SPLITS[s].slice();
    if (Object.prototype.hasOwnProperty.call(BURPEE_FAMILY, s)) return ['Burpee'];
    // Speed Squat 은 Air Squat 으로 묶는다 (Synchro Speed Squat → Air Squat)
    if (s === 'Synchro Speed Squat' || s === 'Speed Squat') return ['Air Squat'];
    var stripped = s.replace(GROUP_MODIFIER_RE, ' ').replace(/\s+/g, ' ').trim();
    stripped = stripped.replace(GROUP_PREFIX_RE, '').replace(/\s+/g, ' ').trim();
    if (!stripped) stripped = s;
    // KB Deficit Push-up 은 맨몸 Deficit Push-up 과 같은 Push-up 으로 묶는다 (KB Push-up 이라는 동작은 없다)
    if (stripped === 'KB Push-up') stripped = 'Push-up';
    return [stripped];
  }

  /** 그룹 이름 하나 (대표) — groupMovementNames()[0] */
  function groupMovementName(name) {
    var names = groupMovementNames(name);
    return names.length ? names[0] : String(name == null ? '' : name);
  }

  /**
   * 본문에서 사전에 있는 동작을 모두 찾는다.
   * @returns [{ name, index, count, lines:[문장…] }] — 본문에 처음 나온 순서 (name 은 묶김 그룹 이름)
   */
  function detectMovements(text) {
    var norm = normalizeText(text);
    var len = norm.length;
    var masked = new Uint8Array(len);
    var found = {};   // name -> { name, index, count, lines:[] }
    var order = [];

    function record(rawName, start, end) {
      var names = groupMovementNames(rawName);
      for (var gi = 0; gi < names.length; gi++) recordOne(names[gi], start, end);
    }
    function recordOne(name, start, end) {
      if (!found[name]) {
        found[name] = { name: name, index: start, count: 0, lines: [] };
        order.push(found[name]);
      }
      var f = found[name];
      f.count++;
      if (f.index > start) f.index = start;
      var ls = norm.lastIndexOf('\n', start - 1) + 1;
      var le = norm.indexOf('\n', start);
      if (le < 0) le = len;
      var line = norm.slice(ls, le).replace(/[ \t]+/g, ' ').trim();
      if (line && f.lines.indexOf(line) < 0 && f.lines.length < 3) f.lines.push(line);
    }

    function isFree(a, b) {
      for (var k = a; k < b; k++) if (masked[k]) return false;
      return true;
    }
    function mark(a, b) {
      for (var k = a; k < b; k++) masked[k] = 1;
    }

    // 1) 영문 사전 (긴 이름 우선, 겹치면 건너뜀)
    var pats = detectPatterns();
    for (var i = 0; i < pats.length; i++) {
      var p = pats[i];
      p.re.lastIndex = 0;
      var m;
      while ((m = p.re.exec(norm))) {
        if (!m[0]) { p.re.lastIndex++; continue; }
        var s = m.index, e = s + m[0].length;
        if (isWordChar(norm.charAt(s - 1)) || isWordChar(norm.charAt(e))) continue;
        if (p.name === 'Row' && !isErgRowContext(norm, s)) continue; // Bent Over Row · DB Row · Ring Row … 는 에르그 Row 가 아니다
        if (!isFree(s, e)) continue;
        mark(s, e);
        record(p.name, s, e);
      }
    }

    // 2) 한국어 표현 (긴 표현 우선, 가려진 구간 건너뜀, 한글 글자 경계 확인)
    for (var j = 0; j < KO_DETECT_SORTED.length; j++) {
      var kd = KO_DETECT_SORTED[j];
      var from = 0, idx;
      while ((idx = norm.indexOf(kd.ko, from)) >= 0) {
        var ks = idx, ke = idx + kd.ko.length;
        from = idx + 1;
        if (isHangulChar(norm.charAt(ks - 1)) || isHangulChar(norm.charAt(ke))) continue;
        if (!isFree(ks, ke)) continue;
        if (!CATALOG_BY_NAME[kd.name]) continue;
        mark(ks, ke);
        record(kd.name, ks, ke);
      }
    }

    order.sort(function (a, b) { return a.index - b.index; });
    return order;
  }

  /** 이름 하나가 텍스트에 나오는지 (테스트·디버그용) — 묶김 그룹 이름 기준으로 비교한다 */
  function hasMovement(text, name) {
    var target = groupMovementName(name);
    var found = detectMovements(text);
    for (var i = 0; i < found.length; i++) if (found[i].name === target || found[i].name === name) return true;
    return false;
  }

  /** 표준 동작명 하나로 정리 (사전에 없으면 normalizeText 결과 그대로) — 검색용이라 묶김 그룹 이름을 돌려준다 */
  function canonicalName(input) {
    var norm = normalizeText(input).trim();
    var c = compact(norm);
    for (var i = 0; i < CATALOG.length; i++) {
      var e = CATALOG[i];
      if (compact(e.name) === c) return groupMovementName(e.name);
      for (var j = 0; j < (e.aliases || []).length; j++) {
        if (compact(e.aliases[j]) === c) return groupMovementName(e.name);
      }
      for (var k = 0; k < (e.ko || []).length; k++) {
        if (compact(e.ko[k]) === c) return groupMovementName(e.name);
      }
    }
    return norm;
  }

  /* ───────────────────────── 3. 커서 위치 · 동작 토큰 ───────────────────────── */

  function compact(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[\s\u00a0\-_.'’\u2010-\u2015·]/g, '');
  }
  function wordList(s) {
    return String(s == null ? '' : s).toLowerCase().split(/[\s\u00a0\/&]+/).filter(Boolean);
  }
  function hasHangul(s) { return /[\uAC00-\uD7A3\u3131-\u318E]/.test(String(s || '')); }

  var HARD_SEP_RE = /<->|->|[|→↔•▪◦●/&]/g;

  // 줄 맨 앞에 붙는 형식(헤더) — 이런 줄에서는 자동완성을 띄우지 않는다
  var HEADER_LINE_RE = /^\s*(?:Team\s+of\s+\d|Each\s+Round\b|Time\s*Cap\b|AMRAP\b|EMOM\b|E\d+MOM\b|E\d+M\s*:|Buy[\s-]?in\b|Cash[\s-]?(?:in|out)\b|Block\s+\d|BLOCK\s+\d|Rotate\s*:?\s*$|Rest\b|Score\s*point\b|Break\s*Penalty\b|IG\s+\d|YG\s+\d|포맷\s*:)/i;
  var LIST_MARK_RE = /^\s*(?:\d+[.)]|[A-Za-z][.)]|[-–—•*·▪◦●])\s+/;
  var ROLE_RE = /^\s*[A-D](?:\s*[&,/]\s*[A-D])*\s*:\s*/;

  // 줄 앞 머리에서 떼어 낼 토큰들 (글자 수 추적용)
  var PREFIX_RES = [
    /^\s+/,
    /^[-–—•*·▪◦●]\s*/,                                             // 줄머리 불릿(-6 BB …, • …)
    /^(?:\d+[.)]|[A-Za-z][.)])\s+/,                                  // 1. / A) 목록 번호
    /^(?:[A-D](?:\s*[&,/]\s*[A-D])*\s*:)\s*/,                        // A: / B&C: 역할
    /^(?:\d+\s*(?:R|Round|Rounds?)|Part\s*[0-9A-Z]|[A-Z])\s*:\s*/i,   // 1R: / Part A:
    /^(?:IGYG|YGIG|YG|IG)\b\.?\s*/i,                                 // YGIG / IGYG / YG / IG
    /^(?:MAX|Max)\s+/,                                               // MAX BB Push Press
    /^(?:cal|Cal)\s+/,                                               // cal Row
    /^\d+(?:\.\d+)?(?:\s*[~\-–]\s*\d+(?:\.\d+)?)*(?:\s*\/\s*\d+(?:\.\d+)?)*(?:\s*(?:kcal|cal|km|m|kg|lbs?|sec|secs|s|min|mins|hr|hrs|h|R|Rounds?|rep|reps))?(?:\s*\+\s*)?(?=\s|$)/i
  ];

  /**
   * 커서가 놓인 '지금 입력 중인 동작 토큰'의 범위를 찾는다.
   * 줄 앞 번호·역할·개수·단위·IGYG·MAX 등은 토큰에 포함하지 않는다.
   */
  function getTokenContext(text, caret) {
    text = String(text == null ? '' : text);
    caret = Math.max(0, Math.min(text.length, caret == null ? text.length : caret));
    var lineStart = text.lastIndexOf('\n', caret - 1) + 1;
    var lineEnd = text.indexOf('\n', caret);
    if (lineEnd < 0) lineEnd = text.length;
    var line = text.slice(lineStart, lineEnd);
    var before = text.slice(lineStart, caret);
    var trimmedLine = line.replace(/^\s+/, '');

    function out(extra) {
      var o = {
        lineStart: lineStart, lineEnd: lineEnd, start: caret, end: caret, query: '',
        prefix: before, suppressed: false, reason: ''
      };
      for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k];
      return o;
    }

    if (/^※/.test(trimmedLine)) return out({ suppressed: true, reason: 'note' });
    if (/^\[/.test(trimmedLine)) return out({ suppressed: true, reason: 'block' });
    // 괄호 설명·무게 메모 안에서는 띄우지 않는다
    var open = (before.match(/\(/g) || []).length - (before.match(/\)/g) || []).length;
    if (open > 0) return out({ suppressed: true, reason: 'paren' });
    if (HEADER_LINE_RE.test(line) && !LIST_MARK_RE.test(line) && !ROLE_RE.test(line)) {
      return out({ suppressed: true, reason: 'header' });
    }

    // 같은 줄에서 마지막 구분자 뒤가 지금 토큰 구간
    var segStart = 0;
    HARD_SEP_RE.lastIndex = 0;
    var hm;
    while ((hm = HARD_SEP_RE.exec(before))) {
      segStart = hm.index + hm[0].length;
      if (HARD_SEP_RE.lastIndex <= hm.index) HARD_SEP_RE.lastIndex = hm.index + 1;
    }
    var rest = before.slice(segStart);
    var removed = 0;
    for (var guard = 0; guard < 12; guard++) {
      var changed = false;
      for (var i = 0; i < PREFIX_RES.length; i++) {
        var m = PREFIX_RES[i].exec(rest);
        if (m && m[0].length > 0) {
          removed += m[0].length;
          rest = rest.slice(m[0].length);
          changed = true;
          break;
        }
      }
      if (!changed) break;
    }
    // 남은 앞 공백
    var lead = /^\s*/.exec(rest)[0].length;
    removed += lead;
    rest = rest.slice(lead);

    return out({
      start: lineStart + segStart + removed,
      query: rest,
      prefix: text.slice(lineStart + segStart, lineStart + segStart + removed)
    });
  }

  /* ───────────────────────── 4. 자동완성 후보 랭킹 ───────────────────────── */

  function scoreName(qWords, qCompact, nameWords, nameCompact) {
    if (nameCompact === qCompact) return 1000;
    if (nameCompact.indexOf(qCompact) === 0) return 920 - Math.min(80, nameCompact.length - qCompact.length);
    for (var i = 0; i + qWords.length <= nameWords.length; i++) {
      var ok = true;
      for (var j = 0; j < qWords.length; j++) {
        if (nameWords[i + j].indexOf(qWords[j]) !== 0) { ok = false; break; }
      }
      if (ok) return (i === 0 ? 860 : 800) - Math.min(60, nameWords.length - qWords.length);
    }
    if (qCompact.length >= 2 && nameCompact.indexOf(qCompact) >= 0) return 640 - Math.min(40, nameCompact.length - qCompact.length);
    return 0;
  }

  function rankCandidates(query, limit) {
    var q = String(query == null ? '' : query).trim();
    limit = limit || 8;
    if (!q) return [];
    var hangul = hasHangul(q);
    var qc = compact(q);
    var qw = wordList(q).map(compact).filter(Boolean);
    var out = [];
    for (var i = 0; i < CATALOG.length; i++) {
      var e = CATALOG[i];
      var best = 0, fromAlias = false, aliasText = '';
      if (hangul) {
        for (var k = 0; k < e.ko.length; k++) {
          var key = e.ko[k];
          var kc = compact(key);
          var s = 0;
          if (kc === qc) s = 1000;
          else if (kc.indexOf(qc) === 0) s = 900 - Math.min(80, kc.length - qc.length);
          else {
            var kws = wordList(key).map(compact);
            for (var w = 0; w < kws.length; w++) {
              if (kws[w].indexOf(qc) === 0) { s = 780 - Math.min(40, kws.length - 1); break; }
            }
            if (!s && kc.indexOf(qc) >= 0) s = 660 - Math.min(40, kc.length - qc.length);
          }
          if (s > best) { best = s; fromAlias = true; aliasText = key; }
        }
      } else {
        var nw = wordList(e.name);
        var s1 = scoreName(qw, qc, nw, compact(e.name));
        if (s1 > best) { best = s1; fromAlias = false; aliasText = ''; }
        for (var a = 0; a < e.aliases.length; a++) {
          var al = e.aliases[a];
          var s2 = scoreName(qw, qc, wordList(al), compact(al));
          if (s2 > 0) s2 -= 30; // 같은 점수면 표준 이름을 먼저
          if (s2 > best) { best = s2; fromAlias = true; aliasText = al; }
        }
      }
      if (best > 0) out.push({ name: e.name, group: e.group, score: best, fromAlias: fromAlias, alias: fromAlias ? aliasText : '', w: e.w, order: e.order });
    }
    // 구조/용어 자동완성 (v1.9.0) — CATALOG 와 분리 · 영문 입력에만
    if (!hangul) {
      for (var st = 0; st < STRUCTURE_TERMS.length; st++) {
        var term = STRUCTURE_TERMS[st];
        var scoreT = scoreName(qw, qc, wordList(term), compact(term));
        if (scoreT > 0) {
          out.push({ name: term, group: 'term', score: scoreT === 1000 ? 1000 : scoreT - 10, fromAlias: false, alias: '', w: 0, order: 10000 + st, isTerm: true });
        }
      }
    }
    out.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (b.w !== a.w) return b.w - a.w;
      if (a.name.length !== b.name.length) return a.name.length - b.name.length;
      return a.order - b.order;
    });
    return out.slice(0, limit);
  }

  function cmpCand(a, b) {
    if (b.score !== a.score) return b.score - a.score;
    if (b.w !== a.w) return b.w - a.w;
    if (a.name.length !== b.name.length) return a.name.length - b.name.length;
    return a.order - b.order;
  }

  function suggest(text, caret, opts) {
    var ctx = getTokenContext(text, caret);
    if (!ctx || ctx.suppressed) return { context: ctx, items: [] };
    var q = ctx.query.trim();
    if (!q) return { context: ctx, items: [] };
    if (!hasHangul(q) && compact(q).length < 2) return { context: ctx, items: [] };
    var limit = opts && opts.limit ? opts.limit : 8;
    var items = rankCandidates(q, limit * 2);
    // 'BB Clean & Jer' · 'DB Push/Be' 처럼 구분자 앞부분이 이미 같은 동작이면 그 후보를 위로
    for (var i = 0; i < items.length; i++) {
      if (expandCompoundStart(text, ctx.start, items[i].name) < ctx.start) items[i].score += 120;
    }
    items.sort(cmpCand);
    return { context: ctx, query: q, items: items.slice(0, limit) };
  }

  /** 후보 이름을 고를 때 토큰 끝을 어디까지 덮을지 — 같은 동작의 뒷단어와 '/'·'&' 앞부분까지 한 번에 교체 */
  function alignOffset(candWords, typedWords) {
    for (var o = 0; o + typedWords.length <= candWords.length; o++) {
      var ok = true;
      for (var i = 0; i < typedWords.length; i++) {
        var cw = compact(candWords[o + i]);
        var tw = typedWords[i];
        if (i === typedWords.length - 1) { if (!(cw === tw || cw.indexOf(tw) === 0)) ok = false; }
        else if (cw !== tw) ok = false;
        if (!ok) break;
      }
      if (ok) return o;
    }
    return 0;
  }

  function expandCompoundStart(text, start, candidate) {
    var cand = String(candidate);
    var seps = ['/', ' & '];
    for (var si = 0; si < seps.length; si++) {
      var sep = seps[si];
      if (cand.indexOf(sep) < 0) continue;
      var parts = cand.split(sep);
      for (var k = parts.length - 1; k >= 1; k--) {
        var prefix = parts.slice(0, k).join(sep) + sep;
        var pre = text.slice(Math.max(0, start - prefix.length), start);
        if (pre.toLowerCase() === prefix.toLowerCase()) {
          return start - prefix.length;
        }
      }
    }
    return start;
  }

  /**
   * 자동완성 후보를 고를 때 실제로 치환할 구간을 돌려준다.
   * @returns { start, end, insert } 또는 null
   */
  function replacementFor(text, caret, candidate) {
    text = String(text == null ? '' : text);
    caret = Math.max(0, Math.min(text.length, caret == null ? text.length : caret));
    var ctx = getTokenContext(text, caret);
    if (!ctx || ctx.suppressed) return null;
    var start = ctx.start;
    var end = caret;
    start = expandCompoundStart(text, start, candidate);

    var typed = String(ctx.query || '').trim();
    if (!typed) return null;
    var typedWords = typed.split(/\s+/).filter(Boolean).map(compact);
    var candWords = String(candidate).split(/\s+/).filter(Boolean);

    // 커서가 단어 중간이면 그 단어의 나머지를 마저 덮는다
    while (end < text.length && /[A-Za-z0-9'’.\-]/.test(text.charAt(end))) end++;

    // 같은 동작의 뒷단어가 이미 뒤에 있으면 함께 덮는다 (중복 방지)
    var off = alignOffset(candWords, typedWords);
    var nextIdx = off + typedWords.length;
    while (nextIdx < candWords.length) {
      var tail = text.slice(end);
      var sp = /^\s+/.exec(tail);
      if (!sp) break;
      var wm = /^([^\s|→↔•/&()]+)/.exec(tail.slice(sp[0].length));
      if (!wm) break;
      if (compact(wm[1]) === compact(candWords[nextIdx])) {
        end += sp[0].length + wm[1].length;
        nextIdx++;
      } else break;
    }
    // 중간 단어가 빠진 채 뒤쪽 단어가 떨어져 있으면 그것도 함께 덮는다
    // 예: '20 BB Squat' (커서 BB 뒤) + 'BB Back Squat' → '20 BB Back Squat' ('BB Back Squat Squat' 방지)
    if (nextIdx < candWords.length) {
      for (var sk = candWords.length - 1; sk >= 1; sk--) {
        var probeEnd = end;
        var okSuffix = true;
        var matched = 0;
        for (var si = sk; si < candWords.length; si++) {
          var tail2 = text.slice(probeEnd);
          var sp2 = /^\s+/.exec(tail2);
          if (!sp2) { okSuffix = false; break; }
          var wm2 = /^([^\s|→↔•/&()]+)/.exec(tail2.slice(sp2[0].length));
          if (!wm2 || compact(wm2[1]) !== compact(candWords[si])) { okSuffix = false; break; }
          probeEnd += sp2[0].length + wm2[1].length;
          matched++;
        }
        if (okSuffix && matched > 0) { end = probeEnd; break; }
      }
    }
    return { start: start, end: end, insert: candidate };
  }

  /* ───────────────────────── 5. 전후 등장 이력 (±4주) ───────────────────────── */

  function isValidIso(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
    var p = s.split('-').map(Number);
    var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    return dt.getUTCFullYear() === p[0] && dt.getUTCMonth() === p[1] - 1 && dt.getUTCDate() === p[2];
  }
  function shiftIso(date, delta) {
    var p = String(date).split('-').map(Number);
    var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + delta));
    return dt.toISOString().slice(0, 10);
  }
  function isoDiff(a, b) {
    var pa = String(a).split('-').map(Number);
    var pb = String(b).split('-').map(Number);
    return Math.round((Date.UTC(pa[0], pa[1] - 1, pa[2]) - Date.UTC(pb[0], pb[1] - 1, pb[2])) / 86400000);
  }
  function shortDate(iso) {
    var p = String(iso).split('-').map(Number);
    if (p.length < 3) return String(iso);
    return p[1] + '/' + p[2];
  }

  /** 이 날짜를 기준으로 앞뒤 4주 범위 — 편집 중인 날짜 자신은 뺀다. (각 28일 ≤ 42일 상한) */
  function historyWindows(date) {
    var wins = [
      { from: shiftIso(date, -WINDOW_DAYS), to: shiftIso(date, -1) },
      { from: shiftIso(date, 1), to: shiftIso(date, WINDOW_DAYS) }
    ];
    return wins.filter(function (w) {
      return isValidIso(w.from) && isValidIso(w.to) && isoDiff(w.to, w.from) + 1 <= RANGE_MAX_DAYS;
    });
  }

  /**
   * 이웃 날짜들의 와드 본문으로 동작별 등장 인덱스를 만든다.
   * days: { 'YYYY-MM-DD': { date?, classType, title, body, holiday? } } 또는 배열
   */
  function buildOccurrenceIndex(days) {
    var byMovement = {};
    var list = [];
    if (Array.isArray(days)) list = days.slice();
    else {
      var keys = Object.keys(days || {});
      for (var i = 0; i < keys.length; i++) {
        var v = days[keys[i]] || {};
        var o = {};
        for (var kk in v) if (Object.prototype.hasOwnProperty.call(v, kk)) o[kk] = v[kk];
        if (!o.date) o.date = keys[i];
        list.push(o);
      }
    }
    list = list.filter(function (d) { return d && isValidIso(d.date) && !d.holiday; });
    list.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    for (var j = 0; j < list.length; j++) {
      var d = list[j];
      var body = String(d.body != null && d.body !== '' ? d.body : (d.preview || ''));
      if (!body.trim()) continue;
      var found = detectMovements(body);
      for (var f = 0; f < found.length; f++) {
        var name = found[f].name;
        var arr = byMovement[name] || (byMovement[name] = []);
        arr.push({
          date: d.date,
          classType: d.classType || '',
          title: d.title || '',
          snippets: found[f].lines.slice(0, 2)
        });
      }
    }
    return { byMovement: byMovement, dayCount: list.length };
  }

  function isErgName(name) { return ERG_NAMES.indexOf(name) >= 0; }

  /** 버피 계열 이름인가 — 집계·검색 그룹이 오직 'Burpee' 하나로만 묶이는 동작.
   *  Burpee · Half Burpee · Burpee Broad Jump · Burpee Bar Touch · Burpee Over DB · Burpee Over the KB ·
   *  Burpee to Plate · Synchro Burpee → true.
   *  복합 동작(Burpee Box Jump → Burpee + Box Jump, Burpee Bench Hop → Burpee + Bench Hop,
   *  MB Over Shoulder & Half Burpee → MB Over Shoulder + Burpee)과 다른 동작(Box Jump · Bench Hop · MB Over Shoulder)은
   *  false — 진짜 버피 계열만 골라낸다. */
  function isBurpeeFamilyName(name) {
    var s = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
    if (!s) return false;
    var names = groupMovementNames(s);
    return names.length === 1 && names[0] === 'Burpee';
  }

  /**
   * 날짜 기준 가장 가까운 이전/다음 등장.
   * 현재 날짜(dateStr)는 이전/다음에서 제외한다.
   * 에르그 4종(Row·Ski·Run·Bike)은 자주 나와서 3일 내 재등장 경고(warn)에서 뺀다 — 이전/다음 날짜·스니펫은 그대로 보여 준다.
   */
  function occurrenceFor(index, name, dateStr) {
    var res = { movement: name, prev: null, next: null, warn: false, warnDays: WARN_DAYS, erg: isErgName(name) };
    if (!index || !index.byMovement || !name) return res;
    var key = groupMovementName(name);
    var list = index.byMovement[key] || index.byMovement[name] || [];
    var prev = null, next = null;
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o.date < dateStr) prev = o;
      else if (o.date > dateStr && !next) next = o;
    }
    if (prev) {
      res.prev = { date: prev.date, gap: isoDiff(dateStr, prev.date), classType: prev.classType, title: prev.title, snippets: prev.snippets };
    }
    if (next) {
      res.next = { date: next.date, gap: isoDiff(next.date, dateStr), classType: next.classType, title: next.title, snippets: next.snippets };
    }
    res.warn = !isErgName(name) && !!((res.prev && res.prev.gap <= WARN_DAYS) || (res.next && res.next.gap <= WARN_DAYS));
    return res;
  }

  /** 자동완성 줄에 붙는 짧은 힌트: '이전 12/23 · 다음 1/6' / '±4주 없음' */
  function formatOccurrenceHint(occ) {
    if (!occ || (!occ.prev && !occ.next)) return '±4주 없음';
    var a = occ.prev ? '이전 ' + shortDate(occ.prev.date) : '이전 없음';
    var b = occ.next ? '다음 ' + shortDate(occ.next.date) : '다음 없음';
    return a + ' · ' + b;
  }

  /** 이력 패널 배지 문구 — 3일 이내 재등장이면 문구, 아니면 '' */
  function occurrenceWarning(occ) {
    if (!occ || !occ.warn) return '';
    var parts = [];
    if (occ.prev && occ.prev.gap <= WARN_DAYS) parts.push(occ.prev.gap + '일 전 등장');
    if (occ.next && occ.next.gap <= WARN_DAYS) parts.push(occ.next.gap + '일 뒤 재등장');
    return parts.join(' · ');
  }

  function gapLabel(dir, gap) {
    return dir === 'prev' ? gap + '일 전' : gap + '일 후';
  }

  /* ───────────────────────── 6. 번호 매기기 (- 목록 → 1. 2. 3.) ─────────────────────────
   * 코치가 '번호 매기기'를 누를 때만 쓴다 (타이핑 중 자동 변환 없음).
   *   - 들여쓰기 없는 '-', '•', '–' 줄이 같은 블록에 2개 이상일 때만 번호를 매긴다.
   *   - '-6 BB Hang Clean…' 처럼 하이픈 바로 뒤에 숫자가 오는 센터 표기도 목록으로 본다 → '1. 6 BB Hang Clean…'
   *   - '->', '---', 구분선(───), 범위(-21-15-9 / 21-15-9)는 제외.
   *   - 들여쓰기 하위 항목·※ 메모 줄은 그대로 두고 번호 카운트는 이어간다.
   *   - 빈 줄·헤더(Team of / Block / AMRAP / EMOM / For Time / Finisher …)·일반 텍스트 줄에서 1부터 다시 시작.
   *   - 기존 번호(1. / 2) … , A. …)가 섞인 묶음은 바꾸지 않고 '기존 번호가 섞여 건너뜀'으로 알린다.
   */
  var NUM_HEADER_RE = /^(?:Team\b|Block\b|AMRAP\b|EMOM\b|E\d+M(?:OM)?\b|For\s+Time\b|Finisher\b|Time\s*Cap\b|Buy[\s-]?in\b|Cash[\s-]?(?:in|out)\b|Each\s+Round\b|Every\s+\d|Part\s+\d|Warm[\s-]?up\b|Cool[\s-]?down\b|Rest\b|Rotate\b|Score\b|Intervals?\b|Circuit\b|Rounds?\b)/i;
  // 숫자 3개 이상의 범위(-21-15-9 / 21-15-9 / - 45-30-15)만 범위 표기로 본다.
  // 숫자 2개('- 10-12 Press')는 범위가 아니라 목록 항목이라 번호 매기기 대상으로 남긴다.
  var NUM_RANGE_RE = /^-?\s*\d+(?:\s*-\s*\d+){2,}(?:\s|$)/;
  var NUM_SEP_RE = /^[\u2500\u2501\u2014\u2013\-_=]{2,}$/;
  var NUM_EXIST_RE = /^(?:\d+[.)]|[A-Za-z][.)])\s+/;

  function numberLists(text) {
    var src = String(text == null ? '' : text);
    var crlf = src.replace(/\r\n?/g, '\n');
    var lines = crlf.split('\n');
    var out = lines.slice();
    var changes = [];
    var skippedMixed = 0;
    var skippedSingle = 0;
    var blocks = [];
    var cur = null;

    function closeBlock() { if (cur) { blocks.push(cur); cur = null; } }

    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      var trimmed = raw.trim();
      var t = raw.replace(/^\s+/, '');
      if (!trimmed) { closeBlock(); continue; }                              // 빈 줄 → 다음 목록은 1부터
      if (/^※/.test(t)) { if (cur) cur.keep.push(i); continue; }            // ※ 메모 줄: 그대로, 카운트 이어감
      if (/^\s/.test(raw)) { if (cur) cur.keep.push(i); continue; }          // 들여쓰기 하위 항목: 그대로, 카운트 이어감
      if (NUM_SEP_RE.test(trimmed)) { closeBlock(); continue; }              // ---, ───, === 구분선
      if (/^(?:->|<->|-->|=>|→)/.test(trimmed)) { closeBlock(); continue; }   // 화살표로 시작하는 줄
      if (NUM_RANGE_RE.test(trimmed)) { closeBlock(); continue; }             // -21-15-9, 21-15-9 범위 표기
      if (NUM_HEADER_RE.test(trimmed)) { closeBlock(); continue; }            // 헤더 줄
      if (NUM_EXIST_RE.test(trimmed)) {                                       // 기존 번호(1. / 2) / A.
        if (!cur) cur = { items: [], hadNumber: false, keep: [] };
        cur.hadNumber = true;
        continue;
      }
      var mm = /^([-–•])(.*)$/.exec(raw);
      if (mm) {
        var rest = mm[2];
        if (mm[1] === '-' && /^\s*>/.test(rest)) { closeBlock(); continue; }   // '-> …' / '- > …'
        var content = rest.replace(/^\s+/, '').replace(/\s+$/, '');
        if (!content) { closeBlock(); continue; }                               // '-' 하나만 있는 줄
        if (/^[-–—]/.test(content)) { closeBlock(); continue; }                 // '--', '-—' 등
        if (NUM_RANGE_RE.test(mm[1] + content)) { closeBlock(); continue; }     // '-21-15-9', '- 21-15-9 …'
        if (!cur) cur = { items: [], hadNumber: false, keep: [] };
        cur.items.push({ line: i, content: content });
        continue;
      }
      closeBlock(); // 그 밖의 일반 텍스트 줄은 목록을 끊는다
    }
    closeBlock();

    for (var b = 0; b < blocks.length; b++) {
      var blk = blocks[b];
      if (!blk.items.length) continue;
      if (blk.hadNumber) { skippedMixed++; continue; }   // 기존 번호와 섞인 묶음 → 건너뜀
      if (blk.items.length < 2) { skippedSingle++; continue; } // 같은 블록에 2개 이상일 때만
      var n = 0;
      for (var k = 0; k < blk.items.length; k++) {
        var it = blk.items[k];
        n++;
        var after = n + '. ' + it.content;
        var before = lines[it.line];
        if (after === before) continue;
        out[it.line] = after;
        changes.push({ line: it.line, number: n, before: before, after: after });
      }
    }
    var changedText = out.join('\n');
    return {
      text: changes.length ? changedText : src,
      count: changes.length,
      changes: changes,
      skippedMixed: skippedMixed,
      skippedSingle: skippedSingle,
      skippedMessage: skippedMixed ? '기존 번호가 섞여 건너뜀' : '',
      hasSuggestion: changes.length > 0 || skippedMixed > 0
    };
  }

  /* ───────────────────────── 7. 장비 세팅 감지 · 연속성 · or Rest 자동 안내 (v1.8.0 · v1.8.2 로프 제거 · 랜드마인 라벨 통일) ─────────────────────────
   * 매칭 규칙 (테스트로 고정):
   *   - 슬레드  : '슬레드' 또는 영어 단어 sled / sleds (\bsleds?\b) — Sledge 는 제외
   *   - 랜드마인 : '랜드마인' · 'landmine' · t-bar / t bar / tbar (\bt[\s-]?bar\b) · '티바' — T2B(Toes to Bar) 는 제외
   *     (v1.8.2: 표시 라벨은 '랜드마인' 하나로 통일 — T-bar·티바 표기도 예전처럼 랜드마인 장비로 인식한다.)
   *   - 로프는 v1.8.2부터 장비 세팅으로 감지하지 않는다(로프 클라임 · Rope Climb · Battle Rope · 줄넘기 모두 무시).
   *   - 제목 + 본문(없으면 preview)만 본다. 줄이 구분선(3자 이상 ─━—–-_=)이면 그 줄은 건너뛰고 아래 본문은 계속 본다(본문 중간 구분선 뒤에도 실제 동작이 이어진다).
   *     '※' 로 시작하는 안내줄은 건너뛴다.
   *     (예: '※ ... 슬레드 2대' 같은 단순 장비 대수 안내는 실제 운동 항목이 아니므로 세지 않는다.
   *      단, 제목 줄에 적힌 '(★슬레드 2대·로프 2줄 활용 가능)' 같은 메모는 제목이므로 슬레드는 잡히고 로프는 잡지 않는다.)
   */
  var EQUIPMENT_KINDS = [
    { key: 'sled', label: '슬레드' },
    { key: 'landmine', label: '랜드마인' }
  ];
  var EQUIPMENT_KEYS = ['sled', 'landmine'];
  var EQUIP_SEP_RE = /^[\u2500\u2501\u2014\u2013\-_=]{3,}$/;
  var EQUIP_SLED_RE = /슬레드|\bsleds?\b/i;
  var EQUIP_LANDMINE_RE = /랜드마인|landmine|티바|\bt[\s-]?bars?\b/i;

  /** 장비 감지용 줄만 추린다 — 구분선 줄과 '※' 안내줄은 건너뛰고 본문은 끝까지 본다 */
  function equipmentScanLines(text) {
    var out = [];
    var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t) continue;
      if (EQUIP_SEP_RE.test(t)) continue;
      if (/^※/.test(t)) continue;
      out.push(t);
    }
    return out;
  }

  function emptyEquipment() { return { sled: false, landmine: false }; }

  /** 텍스트(제목 + 본문)에서 장비 2종 등장 여부 → { sled, landmine } */
  function detectEquipment(text) {
    var res = emptyEquipment();
    var lines = equipmentScanLines(text);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!res.sled && EQUIP_SLED_RE.test(line)) res.sled = true;
      if (!res.landmine && EQUIP_LANDMINE_RE.test(line)) res.landmine = true;
    }
    return res;
  }

  /** 하루 WOD 객체({ title, body, preview })에서 장비 2종 등장 여부 */
  function detectDayEquipment(day) {
    var d = day || {};
    var body = d.body != null && d.body !== '' ? d.body : (d.preview || '');
    return detectEquipment(String(d.title || '') + '\n' + String(body || ''));
  }

  /** ISO 날짜의 요일 (0=일 … 6=토) */
  function isoDow(iso) {
    var p = String(iso).split('-').map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  }
  /** 앞 영업일(월~토, 일요일 건너뜀) — 월요일이면 지난 토요일(2일 전) */
  function prevBusinessIso(iso) {
    var d = shiftIso(iso, -1);
    if (isoDow(d) === 0) d = shiftIso(d, -1);
    return d;
  }
  /** 다음 영업일(월~토, 일요일 건너뜀) — 토요일이면 다음 월요일(2일 후) */
  function nextBusinessIso(iso) {
    var d = shiftIso(iso, 1);
    if (isoDow(d) === 0) d = shiftIso(d, 1);
    return d;
  }

  /** 휴강·휴무일 판별 — 배열(['YYYY-MM-DD']) 또는 객체({'YYYY-MM-DD': true}) 모두 허용 */
  function isClosedIso(iso, closed) {
    if (!closed) return false;
    if (Object.prototype.toString.call(closed) === '[object Array]') return closed.indexOf(iso) >= 0;
    return !!closed[iso];
  }
  /** 앞 영업일 — 일요일과 휴강·휴무일은 연달아 건너뛴다 (연속 휴강 포함) */
  function prevOpenIso(iso, closed) {
    var d = prevBusinessIso(iso);
    for (var i = 0; i < 400 && isClosedIso(d, closed); i++) d = prevBusinessIso(d);
    return d;
  }
  /** 다음 영업일 — 일요일과 휴강·휴무일은 연달아 건너뛴다 (연속 휴강 포함) */
  function nextOpenIso(iso, closed) {
    var d = nextBusinessIso(iso);
    for (var i = 0; i < 400 && isClosedIso(d, closed); i++) d = nextBusinessIso(d);
    return d;
  }

  /**
   * 장비별 단독 세팅 날 판정 — 앞뒤 1영업일(월~토 · 일요일 건너뜀 · 휴강일 건너뜀)에 같은 장비가 이어지지 않는 날.
   * dayEq: { 'YYYY-MM-DD': { sled, landmine } } — 장비가 있는 날만 넣어도 되고 전 날짜를 넣어도 된다.
   * from·to: 지금 보고 있는 범위(월요일~토요일). 범위 밖 이웃 영업일은 알 수 없으므로 단독으로 단정하지 않는다(오탐 방지).
   * closed: 휴강·휴무일 목록(배열 또는 객체) — 있으면 그 날을 건너뛰고 앞뒤 영업일과 잇는다. 없으면 기존과 동일.
   * 반환: { 'YYYY-MM-DD': { sled: true, ... } } — 단독인 장비만 true.
   */
  function equipmentContinuity(dayEq, from, to, closed) {
    var out = {};
    var eq = dayEq || {};
    if (!isValidIso(from) || !isValidIso(to)) return out;
    var keys = Object.keys(eq).filter(function (d) { return isValidIso(d) && d >= from && d <= to; });
    for (var i = 0; i < keys.length; i++) {
      var d = keys[i];
      if (isoDow(d) === 0) continue;
      if (isClosedIso(d, closed)) continue;
      var cur = eq[d] || {};
      var prev = prevOpenIso(d, closed);
      var next = nextOpenIso(d, closed);
      var prevKnown = prev >= from && prev <= to;
      var nextKnown = next >= from && next <= to;
      if (!prevKnown || !nextKnown) continue;   // 범위 밖 이웃은 모른다 → 단독 경고하지 않는다
      var prevEq = eq[prev] || {};
      var nextEq = eq[next] || {};
      for (var k = 0; k < EQUIPMENT_KEYS.length; k++) {
        var key = EQUIPMENT_KEYS[k];
        if (!cur[key]) continue;
        if (prevEq[key] || nextEq[key]) continue;
        if (!out[d]) out[d] = {};
        out[d][key] = true;
      }
    }
    return out;
  }

  /* ── 저장 시 최하단 ※ 안내 자동 삽입 (or Rest 1종) ──
   * 본문에 'or Rest'(대소문자 무관, 띄어쓰기 여러 개 허용)가 있고, 아직 ※ 줄에 or Rest 안내가 없으면
   * 구분선 ───────────── 아래 '※ 초·중급 2인조: "or Rest" 선택 가능' 을 붙인다.
   * 'Rest or …'(예: Rest or Hanging Hollow)는 순서가 반대라 잡히지 않는다.
   */
  var OR_REST_SEP = '─────────────';
  var OR_REST_NOTE = '※ 초·중급 2인조: "or Rest" 선택 가능';
  var OR_REST_PHRASE_RE = /(^|[^A-Za-z0-9])or[ \t]+rest(?![A-Za-z0-9])/i;

  /** 본문에 'or Rest' 구문이 있는지 (Rest or 는 아님) */
  function hasOrRestPhrase(text) {
    return OR_REST_PHRASE_RE.test(String(text == null ? '' : text));
  }
  /** 이미 ※ 안내줄에 or Rest 관련 문구가 있는지 (중복 삽입 방지) */
  function hasOrRestNote(text) {
    var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t) continue;
      if (/^※/.test(t) && /or\s*rest/i.test(t)) return true;
    }
    return false;
  }
  /** 구분선 + ※ 문구를 본문 맨 아래에 붙인다 (이미 마지막 줄이 구분선이면 ※ 줄만) */
  function addOrRestNote(body) {
    var src = String(body == null ? '' : body).replace(/\r\n?/g, '\n');
    var trimmed = src.replace(/\s+$/, '');
    var lines = trimmed ? trimmed.split('\n') : [];
    var last = lines.length ? lines[lines.length - 1].trim() : '';
    var tail = EQUIP_SEP_RE.test(last) ? OR_REST_NOTE : (OR_REST_SEP + '\n' + OR_REST_NOTE);
    return trimmed ? (trimmed + '\n' + tail) : tail;
  }
  /**
   * or Rest 안내 삽입 계획 — 저장 전 미리보기 배지·저장 직전 본문 변환에 같이 쓴다.
   * 반환: { hasOrRest, already, needed, text }  (needed 이면 text 가 삽입 후 본문)
   */
  function planOrRestNote(body) {
    var src = String(body == null ? '' : body);
    var has = hasOrRestPhrase(src);
    var already = hasOrRestNote(src);
    var needed = has && !already;
    return { hasOrRest: has, already: already, needed: needed, text: needed ? addOrRestNote(src) : src };
  }

  /* ───────────────────────── 메모 줄 ※ 누락 감지 (v1.10.0 규칙 7) ─────────────────────────
   * 자동 삽입 금지! 경고 배지용으로 '메모 줄인데 ※ 가 없는 줄'만 찾는다.
   *   · 구분선(──── / ---) 아래 줄 전체 — /api/wod.js 도 이 구역을 note 로 본다
   *   · ※ 줄 바로 다음에 이어 붙인 줄 (같은 메모 묶음)
   * '*' 강조 줄 · '[대괄호]' 줄 · 번호/글자/불릿 목록 줄은 메모로 단정하지 않고 건너뛴다.
   * 반환: [{ line, start, text }] — start 는 들여쓰기 뒤 그 줄 첫 글자의 본문 내 오프셋 */
  var MEMO_DIVIDER_RE = /^[\u2500\u2501\u2014\u2013\-_=]{3,}$/;
  function memoWarnings(text) {
    var src = String(text == null ? '' : text);
    var lines = src.split('\n');
    var out = [];
    var offset = 0;
    var inNoteZone = false;
    var prevNote = false;
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      var lineStart = offset;
      offset += raw.length + 1;
      var t = raw.replace(/^\s+/, '').replace(/\s+$/, '');
      if (!t) { prevNote = false; continue; }
      if (MEMO_DIVIDER_RE.test(t)) { inNoteZone = true; prevNote = false; continue; }
      if (/^※/.test(t)) { prevNote = true; continue; }
      var inNote = inNoteZone || prevNote;
      var looksLikeList = /^(?:\d+|[A-Z])[.)]\s+/.test(t) || /^[-•·▪◦●]/.test(t);
      var looksLikeOther = /^\*/.test(t) || /^\[/.test(t);
      if (inNote && !looksLikeList && !looksLikeOther) {
        var lead = raw.length - raw.replace(/^\s+/, '').length;
        out.push({ line: i, start: lineStart + lead, text: t });
      }
      prevNote = false;
    }
    return out;
  }

  return {
    VERSION: VERSION, ERG_NAMES: ERG_NAMES,
    WINDOW_DAYS: WINDOW_DAYS,
    WARN_DAYS: WARN_DAYS,
    RANGE_MAX_DAYS: RANGE_MAX_DAYS,
    CATALOG: CATALOG,
    STRUCTURE_TERMS: STRUCTURE_TERMS,
    typoSuggestions: typoSuggestions,
    editDistance: editDistance,
    groupMovementName: groupMovementName,
    groupMovementNames: groupMovementNames,
    normalizeText: normalizeText,
    normalizeWithChanges: normalizeWithChanges,
    previewCustomRule: previewCustomRule,
    escapeRegex: escapeRegex,
    setRuleSettings: setRuleSettings,
    getBuiltinRules: getBuiltinRules,
    canonicalName: canonicalName,
    detectMovements: detectMovements,
    hasMovement: hasMovement,
    isErgName: isErgName,
    isBurpeeFamilyName: isBurpeeFamilyName,
    BURPEE_FAMILY: BURPEE_FAMILY,
    isErgRowContext: isErgRowContext,
    numberLists: numberLists,
    compact: compact,
    getTokenContext: getTokenContext,
    rankCandidates: rankCandidates,
    suggest: suggest,
    replacementFor: replacementFor,
    buildOccurrenceIndex: buildOccurrenceIndex,
    occurrenceFor: occurrenceFor,
    formatOccurrenceHint: formatOccurrenceHint,
    occurrenceWarning: occurrenceWarning,
    shortDate: shortDate,
    shiftIso: shiftIso,
    isoDiff: isoDiff,
    historyWindows: historyWindows,
    isValidIso: isValidIso,
    gapLabel: gapLabel,
    EQUIPMENT_KINDS: EQUIPMENT_KINDS,
    equipmentScanLines: equipmentScanLines,
    detectEquipment: detectEquipment,
    detectDayEquipment: detectDayEquipment,
    isoDow: isoDow,
    prevBusinessIso: prevBusinessIso,
    nextBusinessIso: nextBusinessIso,
    isClosedIso: isClosedIso,
    prevOpenIso: prevOpenIso,
    nextOpenIso: nextOpenIso,
    equipmentContinuity: equipmentContinuity,
    OR_REST_SEP: OR_REST_SEP,
    OR_REST_NOTE: OR_REST_NOTE,
    hasOrRestPhrase: hasOrRestPhrase,
    hasOrRestNote: hasOrRestNote,
    addOrRestNote: addOrRestNote,
    planOrRestNote: planOrRestNote,
    memoWarnings: memoWarnings
  };
});
