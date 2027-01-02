/**
 * 회원기록 + 와드 스케줄 통합 Apps Script — 데이오브 트레이닝 모란점 운영 시트에 바인딩해서 쓰는 웹 앱
 *  · 이 파일은 운영 프로젝트의 `wod.gs` 로 붙여 넣는다. 웹 앱 진입점(doGet/doPost)은 같은 프로젝트의
 *    `lead.gs` 가 갖고 있고, `lead.gs` 가 mode 조회·action(쓰기) 요청을 이 파일의 `dotApiGet_`/`dotApiPost_` 로 넘긴다.
 *    (예전 이름 doGet/doPost/VERSION 을 그대로 두면 lead.gs 와 이름이 충돌하므로 여기서는 dotApiGet_/dotApiPost_/DOT_API_VERSION 을 쓴다.)
 *
 * 이 웹 앱 1번 배포로 /wod·/tv 의 와드(/api/wod)와 회원기록(/api/records)이 함께 연결된다.
 * 사용 방법은 wod/README.md, tv/README.md 참고
 *   1) 운영 시트에서 [확장 프로그램 → Apps Script] 로 이 스크립트를 붙여넣고 저장
 *   2) (권장) [프로젝트 설정 → 스크립트 속성] 에 API_SECRET = 임의의 긴 문자열 등록
 *      → Vercel 환경변수 RECORDS_API_SECRET(과 WOD_API_SECRET) 에 같은 값을 넣으면 외부인이 못 씁니다
 *   3) [배포 → 새 배포 → 웹 앱] 실행 계정: 나 / 액세스 권한: 모든 사용자 → 배포 후 웹 앱 URL 복사
 *      → Vercel 환경변수 RECORDS_SCRIPT_URL 에 그 URL 을 넣습니다 (WOD_SOURCE=sheet 이면 /api/wod 도 같은 URL 을 씁니다)
 *
 * 이 스크립트는 시트 ID 를 코드에 적지 않는다. getActiveSpreadsheet() 로 바인딩된 시트를 쓰고,
 * 읽고 쓰는 탭은 아래 세 종류뿐이다. (리드·지출 등 다른 탭은 이름으로 찾지도, 읽지도, 쓰지도 않는다)
 *   - TAB_NAME         '회원기록'            : 회원 기록 읽기·쓰기
 *   - WOD_TAB_NAMES    '12월 임시 스케줄', '1-2월 통합 스케줄', '3-4월 통합 스케줄' : 와드 스케줄 (3행 1세트 블록)
 *     스크립트 속성 WOD_TAB_NAME(단일) 또는 WOD_TAB_NAMES(쉼표 구분)로 덮어쓸 수 있다.
 *   - SPECIAL_TAB_NAME '스페셜 클래스'        : 비정기 스페셜 클래스 (날짜 | 제목 | 본문 1행 1건, 읽기·쓰기)
 *
 * 요청 (api/records.js · api/wod.js · api/wod-edit.js 가 프록시)
 *   GET  ?mode=ping
 *   GET  ?mode=board&date=YYYY-MM-DD      → 뒷4자리·메모 절대 제외. memberKey·nickname·displayName 포함
 *   GET  ?mode=me&name=…&last4=1234       → nickname(최근에 쓴 보드 닉네임) 포함
 *   GET  ?mode=wod&date=YYYY-MM-DD        → 그 날짜의 스케줄 3행 블록 (읽기 전용) + special(있으면)
 *   GET  ?mode=wod_all                    → 스케줄 탭 전체 목록 + specials('스페셜 클래스' 전체, 읽기 전용)
 *   GET  ?mode=wod_raw&date=YYYY-MM-DD    → 그 날짜 스케줄 셀 원문 1건 (코치 /edit 편집용) + special
 *   GET  ?mode=special_raw&date=YYYY-MM-DD → '스페셜 클래스' 탭의 그 날짜 행 원문 (없으면 exists:false)
 *   GET  ?mode=rules                      → '표기 규칙' 탭 전체 (내장 규칙 ON/OFF · 코치 추가 규칙)
 *   POST { action:"add", date, classType, name, last4, nickname?, exercise, value, unit, note }
 *   POST { action:"delete", id, name, last4 }   → 삭제여부 = "Y" (soft delete)
 *   POST { action:"update_wod", date, tab?, type?, title, body } → 와드 스케줄 셀 수정 (코치 /edit)
 *   POST { action:"update_special", date, title, body } → '스페셜 클래스' 탭 그 날짜 행 저장 (둘 다 비우면 행 삭제)
 *   POST { action:"save_rule", id?, from?, to?, enabled?, note? } → '표기 규칙' 탭 규칙 추가/수정 (코치 /edit)
 *   POST { action:"delete_rule", id } → '표기 규칙' 탭 규칙 삭제
 *   GET  ?mode=care                        → '케어' 탭 살아 있는 행 전체 (soft delete 제외, /api/care 전용 · v1.7.0)
 *   POST { action:"save_care", id?, version?, ...필드 } → '케어' 탭 새 기록·부분 필드 패치 (version 불일치 = conflict)
 *   POST { action:"delete_care", id, version } → '케어' 탭 soft delete (deletedAt 세팅 · version+1)
 *   GET  ?mode=team                        → PropertiesService `today_team` 의 slots(시간대별 팀 편성) + 활성 슬롯(만료 전 가장 이른 수업 즉시) + nextSlot + pairs(최근 56일 동반 횟수, v1.11.0)
 *   POST { action:"save_team", teamSize, teams, classTime, date?, version?, updatedBy?, zones? } → 지정한 (date, classTime) 슬롯에 저장 (슬롯별 version 불일치 = conflict · deleteSlot:true 면 삭제 위임)
 *   POST { action:"delete_team_slot", classTime, date? } → 지정한 시간대 슬롯 1개 삭제 (다른 시간대 유지)
 *   팀별 시작 구역(v1.13.0): 슬롯에 zones = { enabled, count(1..8), labels({"1":"로잉"}), assign(["1","2",...]) } 를 함께 저장한다(팀 순서와 같은 assign · 값은 '1'..'8' 또는 '' · 중복 없음).
 *     구역 이름은 12자 이하·HTML 특수문자(<>&)·제어문자 정리·전화번호 거절. 옛 슬롯(zones 없음)은 그대로 읽힌다.
 *   팀기록(v1.11.0): save_team 성공 시 구글 시트 `팀기록` 탭의 같은 (classDate, classTime) 행을 팀별 1행으로 교체(최신본만 유지 · 실패해도 슬롯 저장은 막지 않고 warnings) · deleteSlot:true 면 그 시간 행도 삭제 · teamPairs_ 가 최근 56일 같은 팀 동반 횟수(count>=2)를 pairs 로 내려준다 (동명이인 A/B 접미사 제외).
 *   모든 요청은 secret(스크립트 속성 API_SECRET)이 설정되어 있으면 ?secret=… 가 일치해야 응답한다.
 *   단, care 조회·쓰기(mode=care · save_care · delete_care)와 team 조회·쓰기(mode=team · save_team)는
 *   API_SECRET 이 비어 있으면 무조건 거절한다(fail-closed).
 *
 * 닉네임(v1.2.0): 회원기록 탭 '닉네임' 열(선택, 최대 16자). 보드는 displayName = 닉네임 || 실명 으로
 * 보여 주고, 회원 구분은 이름+뒷4자리의 결정적 해시 memberKey(앞 12자리 hex)로 한다. 뒷4자리는 어디에도 내보내지 않는다.
 * 보드 공개(v1.15.0): 회원기록 탭 맨 뒤 13열 '보드공개' — 'N' 이면 오늘의 보드(board_)에서 뺀다(빈칸·'Y' 는 공개).
 *   POST action:"add" 에 public:false 를 보내면 'N' 저장 · me_ 응답 레코드에 public 불리언 포함.
 *   POST action:"set_nickname" { name, last4, nickname } — 그 회원의 살아 있는 행 전체의 닉네임 열을 바꾼다(/wod 내 기록 인라인 수정).
 * 와드 편집(v1.3.0): 코치 전용 /edit 페이지가 mode=wod_raw 로 원문을 읽고 action=update_wod 로
 *   허용 탭(WOD_TAB_NAMES)의 그 날짜 블록(r 날짜/종류 · r+1 제목 · r+2 본문)만 고친다. 다른 셀·탭은 건드리지 않는다.
 * 스페셜 클래스(v1.4.0): '스페셜 클래스' 탭(A 날짜 · B 제목 · C 본문)을 /tv·/edit 이 함께 읽고 쓴다.
 *   mode=wod / wod_raw 응답에 special(없으면 null)을 붙이고, action=update_special 로 저장·삭제한다.
 * 스페셜 전체(v1.5.0): mode=wod_all 응답에 specials([{ date, title, body, hasBody }]) 를 함께 내려준다.
 *   /edit 월간 보기가 정규 와드와 겹치는 날·스페셜만 있는 날까지 스페셜을 모두 표시할 때 쓴다.
 *   읽는 탭은 SPECIAL_TAB_NAME 하나뿐이고, 기존 응답 필드(count·tabs·entries)는 그대로 유지한다.
 * 표기 규칙(v1.6.0): '표기 규칙' 탭(A id · B from · C to · D enabled · E note · F updatedAt)을
 *   mode=rules 로 읽고 action=save_rule · delete_rule 로 저장·삭제한다. 이 탭 하나만 읽고 쓴다.
 *   id 'builtin:<id>' 는 /edit 내장 규칙 ON/OFF, 'custom:<id>' 는 코치 추가 규칙(평문 찾기/바꾸기)이다.
 * 케어 보드(v1.7.0): '케어' 탭(A id … U version, 21열)을 mode=care 로 읽고 save_care · delete_care 로 쓴다.
 *   이름·전화번호·코칭 메모가 들어가는 탭이므로 이 세 액션은 API_SECRET 이 비면 거절(fail-closed),
 *   LockService.tryLock(8초) · 수식 인젝션 ' 이스케이프 · phone 텍스트 서식 · version 낙관적 동시 편집(충돌 시 conflict) · soft delete.
 *   save_care 새 기록에 refId(= /api/care 의 1회용 clientKey 'care_<uuid>')가 이미 살아 있는 행에 있으면
 *   새로 만들지 않고 그 행을 돌려준다 (created:false, deduped:true — M5 멱등키).
 *   새 행 번호가 시트 maxRows 를 넘으면 insertRowsAfter 로 늘리고 phone 열 @ 서식을 다시 잡는다 (Low).
 * 표기 규칙 v1.6.1: LockService 대기 8초(API 타임아웃 12초보다 짧게) · ON/OFF 토글은 enabled 만 ·
 *   없는 custom id 는 오류(삭제된 규칙 부활 방지) · updatedAt 이 다르면 conflict · 같은 from(정규화)은 새 행 대신 갱신 ·
 *   내장 규칙 id 화이트리스트 · 500행 상한을 모든 새 행에 적용 · =, +, -, @ 시작 값 거부 + 쓰기 앞 ' 이스케이프.
 */

var TAB_NAME = '회원기록';
var HEADER = ['기록ID', '날짜', '수업종류', '이름', '뒷4자리', '종목', '기록값', '단위', '메모', '기록시각', '삭제여부', '닉네임', '보드공개'];
var COL = { id: 1, date: 2, classType: 3, name: 4, last4: 5, exercise: 6, value: 7, unit: 8, note: 9, createdAt: 10, deleted: 11, nickname: 12, isPublic: 13 };
var COL_WIDTHS = [110, 100, 110, 100, 80, 130, 80, 60, 200, 160, 80, 120, 80];
var MAX_NICKNAME_LEN = 16;
var TIME_ZONE = 'Asia/Seoul';
var DOT_API_VERSION = '1.15.0';

// 케어 탭 — /care 체험·드랍인·리드 현장 케어 보드 (v1.7.0). 이 탭 하나만 읽고 쓴다.
var CARE_TAB_NAME = '케어';
// v18: callAt(전화 확인함) 제거 — 20열. 열 위치는 헤더 행의 이름으로 찾는다(careHeaderInfo_) —
//      2026-12-30에 라이브 시트의 callAt 열이 지워져도(20열) 그 전의 21열 헤더도 모두 안전하게 읽고 쓴다.
var CARE_HEADER = ['id', 'visitDate', 'visitTime', 'name', 'phone', 'kind', 'source', 'refId', 'leadKey', 'status', 'outcome', 'sms1At', 'sms2At', 'followUpAt', 'memo', 'createdAt', 'updatedAt', 'updatedBy', 'deletedAt', 'version'];
var CARE_KINDS = ['체험', '드랍인', '리드'];
var CARE_SOURCES = ['네이버', '랜딩', '인스타', '당근', '지인', '기타'];
var CARE_STATUSES = ['예정', '방문', '노쇼', '취소'];
var CARE_OUTCOMES = ['미정', '등록', '등록 거절', '보류'];
// 레거시 표기 호환 — 2026-12-30 이전 시트·구 클라이언트의 '미등록'은 '등록 거절'로 정규화한다.
var CARE_OUTCOME_LEGACY = { '미등록': '등록 거절' };
var CARE_ESCAPE_FIELDS = { name: true, refId: true, leadKey: true, memo: true, updatedBy: true };
var CARE_NAME_MAX = 30;
var CARE_MEMO_MAX = 300;
var CARE_REF_MAX = 120;
var CARE_TS_MAX = 40;
var CARE_UPDATED_BY_MAX = 20;
var CARE_MAX_ROWS = 5000;
var CARE_ID_RE = /^[A-Za-z0-9_-]{4,40}$/;
var CARE_HEADER_TAG_RE = /^'[=+\-@]/;

// 팀 편성 — /team·/tv (v1.10.0). PropertiesService 스크립트 속성 today_team JSON 하나에 시간대별 slots 를 저장한다.
//   slots["YYYY-MM-DD HH:mm"(KST)] = { classDate, classTime, teamSize, teams, roster, updatedAt, updatedBy, showFrom(-10분), expiresAt(+50분), version }
var TEAM_PROP_KEY = 'today_team';
var TEAM_SIZES = [2, 3, 4];
var TEAM_NAME_MAX = 30;
var TEAM_MAX_TEAMS = 32;
var TEAM_MAX_TEAM_MEMBERS = 8;
var TEAM_MAX_MEMBERS = 80;
var TEAM_UPDATED_BY_MAX = 20;
var TEAM_CLASS_TIME_RE = /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/;
var TEAM_EXPIRY_MS = 90 * 60 * 1000;
var TEAM_SHOW_BEFORE_MS = 10 * 60 * 1000; // 수업 시작 10분 전부터 TV에 자동 표시
var TEAM_SLOT_DURATION_MS = 50 * 60 * 1000; // 수업 시작 + 50분에 자동 종료
var TEAM_PHONE_DIGITS_MIN = 7; // 숫자가 7자리 이상 들어간 값은 전화번호로 보고 이름 저장을 거절
// 팀기록 탭 — save_team 성공 시 (classDate, classTime) 최신본만 팀별 1행으로 기록 (v1.11.0)
var TEAM_HISTORY_TAB_NAME = '팀기록';
var TEAM_HISTORY_HEADER = ['classDate', 'classTime', 'teamIndex', 'teamName', 'members', 'teamSize', 'updatedAt', 'updatedBy', 'version'];
var TEAM_PAIRS_DAYS = 56; // 최근 56일(8주) 동반 횟수만 집계
var TEAM_PAIRS_MIN = 2; // 2회 이상 함께한 쌍만
var TEAM_PAIRS_MAX = 100; // 최대 100쌍
var TEAM_DUPE_SUFFIX_RE = /\s+[A-Z]$/; // 동명이인 자동 구분 접미사(민수 A·민수 B)는 쌍 집계에서 제외
var TEAM_PROP_MAX_BYTES = 8500; // PropertiesService today_team 9KB 상한 전 안전 여유 (저장 전 검사)
var TEAM_ZONE_MAX = 8; // 팀별 시작 구역 최대 개수 (v1.13.0)
var TEAM_ZONE_LABEL_MAX = 12; // 구역 이름 최대 글자 수

// 스페셜 클래스 탭 — 비정기 스페셜 클래스 1행 1건 (A 날짜 YYYY-MM-DD · B 제목 · C 본문). 이 탭 하나만 읽고 쓴다.
var SPECIAL_TAB_NAME = '스페셜 클래스';
var SPECIAL_TITLE_MAX = 240;
var SPECIAL_BODY_MAX = 5000;

// 표기 규칙 탭 — /edit '표기 규칙' 팝업의 내장 규칙 ON/OFF(builtin:<id>) · 코치 추가 규칙(custom:<id>) (v1.6.0)
var RULES_TAB_NAME = '표기 규칙';
var RULES_HEADER = ['id', 'from', 'to', 'enabled', 'note', 'updatedAt'];
var RULE_ID_RE = /^(?:builtin|custom):[A-Za-z0-9_-]{1,64}$/;
var RULE_FROM_MAX = 80;
var RULE_TO_MAX = 80;
var RULE_NOTE_MAX = 120;
var RULE_MAX_ROWS = 500;
// 내장 규칙 id 화이트리스트 — edit/movements.js NORMALIZE_RULES 의 id 와 같은 목록 (builtin:<아무 id> 차단)
var BUILTIN_RULE_IDS = [
  'arrow-both', 'arrow-right', 'tredmill',
  'erg-row', 'erg-row-ko', 'erg-ski', 'erg-ski-ko', 'erg-bike', 'erg-bike-ko',
  'erg-run-nomotor', 'treadmill-nomotor', 'erg-run', 'erg-run-ko', 'treadmill-ko',
  'ffe', 'gto', 'goblot', 'truster', 'suttle', 'demper', 'abmat',
  'rdl', 'rdls', 'deadlit', 'deadlift-dl', 'dead-lift', 'deadlift-ko',
  'staggerd', 'syncro', 'chainsaw', 'sumodl', 'boxcase', 'overhead', 'hallow', 'reps', 'mb',
  'hand-release', 'pushup', 'situp', 'stepup', 'vup', 'pullup',
  'burpee-bar', 'plate-snatch', 'burpee-to-plate', 'wallball', 'single-db', 'toes-to-bar',
  'cash-out', 'boxjumpover',
  'plural-burpees', 'plural-lunges', 'plural-squats', 'plural-thrusters', 'plural-swings',
  'plural-jumps', 'plural-rows', 'plural-dips', 'plural-mountain-climbers', 'plural-flutter-kicks',
  'plural-hollow-rocks', 'plural-jumping-jacks', 'plural-muscle-ups', 'plural-down-ups',
  'plural-chest-to-bars', 'plural-carries', 'plural-curls', 'plural-raises', 'plural-slams',
  'plural-holds', 'plural-cleans', 'plural-jerks', 'plural-snatches', 'plural-presses',
  'plural-taps', 'plural-touches', 'plural-steps'
];
// 수식 인젝션 방지 — =, +, -, @ 로 시작하는 값(앞 공백 후 포함)은 거부하고, 쓰기 직전에도 ' 를 붙인다
var FORMULA_START_RE = /^\s*[=+\-@]/;
var FORMULA_ERROR = '=, +, -, @ 로 시작하는 값은 입력할 수 없습니다.';
// 시트 잠금 대기 — API(wod-edit) 타임아웃 12초보다 짧아야 잠금 대기 중 타임아웃이 나지 않는다
var LOCK_WAIT_MS = 8000;

// 와드 스케줄 탭 — 허용 목록. 앞에 있는 탭을 먼저 본다 (12월임시 → 1-2월 통합 → 3-4월 통합).
var WOD_TAB_NAMES = ['12월 임시 스케줄', '1-2월 통합 스케줄', '3-4월 통합 스케줄'];
// 탭 열 머리글에 적힌 수업 종류 (예: '월 (MON) [스트렝스]') — 날짜 셀에 종류가 없을 때만 쓰는 대체값
var WOD_HEADER_TYPE_RE = /\[\s*(스트렝스|하이브리드|컨디셔닝|스페셜\s*클래스|strength|hybrid|conditioning|special)\s*\]/i;

/* ───────────────────────── 진입점 ───────────────────────── */

/* lead.gs 의 doGet/doPost 가 이 두 함수로 넘긴다 (웹 앱 진입점 이름은 lead.gs 에만 있다). */
function dotApiGet_(e) {
  return handle_(e, 'GET');
}

function dotApiPost_(e) {
  return handle_(e, 'POST');
}

/** 시트 메뉴: 회원기록 탭/서식 점검 · 연결 확인 */
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('회원기록')
      .addItem('탭·헤더 설정 점검', 'setupTab')
      .addItem('연결 확인 (ping)', 'showPing')
      .addToUi();
  } catch (err) {
    // UI 가 없는 환경(트리거 등)에서는 무시
  }
}

function showPing() {
  var res = ping_();
  SpreadsheetApp.getUi().alert('회원기록 연결 확인\n\n' + JSON.stringify(res, null, 2));
}

/* ───────────────────────── 요청 처리 ───────────────────────── */

function handle_(e, method) {
  try {
    var params = (e && e.parameter) || {};
    var secret = getSecret_();
    if (secret && !safeEqual_(String(params.secret || ''), secret)) {
      return json_({ ok: false, error: 'unauthorized', message: 'secret 이 일치하지 않습니다.' });
    }

    if (method === 'GET') {
      var mode = String(params.mode || 'board').toLowerCase();
      if (mode === 'ping') return json_(ping_());
      if (mode === 'care') { requireCareSecret_(params); return json_(careList_()); }
      if (mode === 'team') { requireTeamSecret_(params); return json_(teamGet_(params)); }
      if (mode === 'board') return json_(board_(params.date));
      if (mode === 'me') return json_(me_(params.name, params.last4));
      if (mode === 'wod') return json_(wod_(params.date));
      if (mode === 'wod_all') return json_(wodAll_());
      if (mode === 'wod_raw') return json_(wodRaw_(params.date));
      if (mode === 'special_raw') return json_(specialRaw_(params.date));
      if (mode === 'rules') return json_(rulesList_());
      return json_({ ok: false, error: 'bad_request', message: 'mode 는 ping, board, me, wod, wod_all, wod_raw, special_raw, rules, care, team 중 하나여야 합니다.' });
    }

    var body = parseBody_(e);
    var action = String(body.action || 'add').toLowerCase();
    if (action === 'save_care') { requireCareSecret_(params); return json_(saveCare_(body)); }
    if (action === 'delete_care') { requireCareSecret_(params); return json_(deleteCare_(body)); }
    if (action === 'save_team') { requireTeamSecret_(params); return json_(saveTeam_(body)); }
    if (action === 'delete_team_slot') { requireTeamSecret_(params); return json_(deleteTeamSlot_(body)); }
    if (action === 'add') return json_(add_(body));
    if (action === 'delete') return json_(remove_(body));
    if (action === 'set_nickname') return json_(setNickname_(body));
    if (action === 'update_wod') return json_(updateWod_(body));
    if (action === 'update_special') return json_(updateSpecial_(body));
    if (action === 'save_rule') return json_(saveRule_(body));
    if (action === 'delete_rule') return json_(deleteRule_(body));
    return json_({ ok: false, error: 'bad_request', message: 'action 은 add, delete, set_nickname, update_wod, update_special, save_rule, delete_rule, save_care, delete_care, save_team, delete_team_slot 중 하나여야 합니다.' });
  } catch (err) {
    if (err && err.__api) {
      return json_({ ok: false, error: err.code, message: err.message });
    }
    return json_({ ok: false, error: 'internal_error', message: String((err && err.message) || err) });
  }
}

/* ───────────────────────── 동작 ───────────────────────── */

function ping_() {
  var sh = getSheet_();
  var rows = readRows_(sh).filter(function (r) { return !r.deleted; });
  return {
    ok: true,
    tab: TAB_NAME,
    rows: rows.length,
    secretRequired: !!getSecret_(),
    version: DOT_API_VERSION,
  };
}

/** 오늘의 보드: 그 날짜의 삭제되지 않은 기록. 뒷4자리·메모는 절대 내보내지 않는다.
 *  같은 이름 회원을 구분하도록 memberKey(비가역 해시)와 표시용 nickname/displayName 을 붙인다.
 *  닉네임을 적지 않은 기록에는 그 회원이 가장 최근에 쓴 닉네임을 대신 붙여 준다. */
function board_(dateRaw) {
  var date = validDateOrThrow_(dateRaw);
  var sh = getSheet_();
  var live = readRows_(sh).filter(function (r) { return !r.deleted; });
  var latestNick = nicknameByMember_(live);
  var entries = live
    .filter(function (r) { return r.date === date && r.public !== false; }) // 보드 공개 'N' 은 보드에서 뺀다
    .map(function (r) {
      var memberKey = memberKey_(r.name, r.last4);
      var nick = r.nickname || (latestNick[memberKey] ? latestNick[memberKey].nickname : '');
      return {
        id: r.id,
        date: r.date,
        classType: r.classType,
        name: r.name,
        nickname: nick,
        displayName: nick || r.name,
        memberKey: memberKey,
        exercise: r.exercise,
        value: r.value,
        unit: r.unit,
        createdAt: r.createdAt,
      };
    });
  return { ok: true, mode: 'board', date: date, entries: entries };
}

/** 회원(memberKey)별 가장 최근에 쓴 닉네임. */
function nicknameByMember_(rows) {
  var map = {};
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (!r.nickname) continue;
    var mk = memberKey_(r.name, r.last4);
    var prev = map[mk];
    if (!prev || String(r.createdAt || '') >= String(prev.createdAt || '')) {
      map[mk] = { nickname: r.nickname, createdAt: r.createdAt || '' };
    }
  }
  return map;
}

/**
 * 보드 표시용 회원 구분 키 — 이름 + 뒷4자리의 결정적이고 비가역적인 해시(앞 12자리 hex).
 * 원문(뒷4자리)은 응답에 넣지 않는다. API_SECRET 이 설정돼 있으면 그 값을 키로 한 HMAC-SHA256 을 써서
 * 보드에 실명이 보이는 회원도 뒷4자리를 무차별 대입해 역추적할 수 없게 한다.
 */
function memberKey_(name, last4) {
  var src = normName_(name) + '|' + normLast4_(last4);
  var secret = getSecret_();
  var bytes = secret
    ? Utilities.computeHmacSha256Signature(src, secret)
    : Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, src, Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex.slice(0, 12);
}

/** 내 기록: 이름 + 뒷4자리가 일치하는 삭제되지 않은 기록 (뒷4자리는 응답에 넣지 않는다) */
function me_(nameRaw, last4Raw) {
  var name = clean_required_(nameRaw, 20, '이름');
  var last4 = normLast4_(last4Raw);
  if (!last4) throw apiErr_('bad_request', '휴대폰 뒷 4자리(숫자 4자리)가 필요합니다.');
  var sh = getSheet_();
  var wantName = normName_(name);
  var rows = readRows_(sh)
    .filter(function (r) { return !r.deleted && normName_(r.name) === wantName && r.last4 === last4; });
  var nickname = '';
  var nickAt = '';
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].nickname && String(rows[i].createdAt || '') >= nickAt) {
      nickAt = String(rows[i].createdAt || '');
      nickname = rows[i].nickname;
    }
  }
  var records = rows.map(function (r) {
    return {
      id: r.id,
      date: r.date,
      classType: r.classType,
      name: r.name,
      exercise: r.exercise,
      value: r.value,
      unit: r.unit,
      note: r.note,
      public: r.public !== false,
      createdAt: r.createdAt,
    };
  });
  return { ok: true, mode: 'me', name: name, nickname: nickname, count: records.length, records: records };
}

function add_(body) {
  var date = validDateOrThrow_(body.date || kstToday_());
  var classType = clean_optional_(body.classType, 30);
  var name = clean_required_(body.name, 20, '이름');
  var last4 = normLast4_(body.last4);
  if (!last4) throw apiErr_('bad_request', '휴대폰 뒷 4자리(숫자 4자리)가 필요합니다.');
  var nickname = clean_optional_(body.nickname, MAX_NICKNAME_LEN);
  var exercise = clean_required_(body.exercise, 40, '종목');
  var value = clean_required_(body.value, 30, '기록값');
  var unit = clean_optional_(body.unit, 10);
  var note = clean_optional_(body.note, 300);
  var isPublic = !(body.public === false || String(body.public).toUpperCase() === 'N' || String(body.public).toLowerCase() === 'false');

  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    var sh = getSheet_();
    ensureHeader_(sh);
    var now = new Date();
    var id = newId_(sh, now);
    var createdAt = now.toISOString();
    var nextRow = Math.max(sh.getLastRow(), 1) + 1;
    // 텍스트 서식(@)을 먼저 잡아 앞자리 0("0123")과 "12:30" 이 시간으로 바뀌지 않게 한다
    sh.getRange(nextRow, 1, 1, HEADER.length).setNumberFormat('@');
    sh.getRange(nextRow, 1, 1, HEADER.length).setValues([[id, date, classType, name, last4, exercise, value, unit, note, createdAt, '', nickname, isPublic ? '' : 'N']]);
    return {
      ok: true,
      record: {
        id: id,
        date: date,
        classType: classType,
        name: name,
        nickname: nickname,
        exercise: exercise,
        value: value,
        unit: unit,
        note: note,
        public: isPublic,
        createdAt: createdAt,
      },
    };
  } finally {
    lock.releaseLock();
  }
}

/** 내 기록 닉네임 인라인 수정 — 그 회원(이름+뒷4자리)의 살아 있는 행 전체의 '닉네임' 열을 바꾼다 (빈 값 = 지움). */
function setNickname_(body) {
  var name = clean_required_(body.name, 20, '이름');
  var last4 = normLast4_(body.last4);
  if (!last4) throw apiErr_('bad_request', '휴대폰 뒷 4자리가 필요합니다.');
  var nickname = clean_optional_(body.nickname, MAX_NICKNAME_LEN);
  var wantName = normName_(name);

  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    var sh = getSheet_();
    ensureHeader_(sh);
    var rows = readRows_(sh);
    var hit = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r.deleted) continue;
      if (normName_(r.name) !== wantName || r.last4 !== last4) continue;
      hit.push(r);
    }
    for (var j = 0; j < hit.length; j++) {
      if (hit[j].nickname === nickname) continue;
      sh.getRange(hit[j].rowNumber, COL.nickname).setNumberFormat('@');
      sh.getRange(hit[j].rowNumber, COL.nickname).setValue(nickname);
    }
    return { ok: true, mode: 'nickname', name: name, nickname: nickname, updated: hit.length };
  } finally {
    lock.releaseLock();
  }
}

function remove_(body) {
  var id = str_(body.id);
  if (!id) throw apiErr_('bad_request', '기록ID 가 필요합니다.');
  var name = clean_required_(body.name, 20, '이름');
  var last4 = normLast4_(body.last4);
  if (!last4) throw apiErr_('bad_request', '휴대폰 뒷 4자리가 필요합니다.');

  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    var sh = getSheet_();
    var rows = readRows_(sh);
    var hit = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].id === id) { hit = rows[i]; break; }
    }
    if (!hit) throw apiErr_('not_found', '해당 기록을 찾을 수 없습니다.');
    if (normName_(hit.name) !== normName_(name) || hit.last4 !== last4) {
      throw apiErr_('forbidden', '이름 또는 뒷 4자리가 기록과 일치하지 않습니다.');
    }
    if (hit.deleted) return { ok: true, deleted: true, id: id }; // 이미 삭제됨
    sh.getRange(hit.rowNumber, COL.deleted).setValue('Y');
    return { ok: true, deleted: true, id: id };
  } finally {
    lock.releaseLock();
  }
}

/* ───────────────────────── 와드 스케줄 (읽기 전용) ───────────────────────── */

/**
 * 그 날짜의 와드 1건.
 * 스케줄 탭의 3행 1세트 블록에서 찾는다:
 *   r   행: 날짜/종류  예) '1/4 (월) | 스트렝스' · '12/25 (금) | 휴강'
 *   r+1 행: 포맷 부제  → title / subtitle
 *   r+2 행: 본문 (+ ─── 구분선 아래 ※ 코칭노트)  → body / notes
 * WOD_TAB_NAMES 에 적힌 탭만 본다. 다른 탭은 이름으로 찾지 않는다.
 */
function wod_(dateRaw) {
  var date = validDateOrThrow_(dateRaw);
  var want = parseIsoDate_(date);
  var ss = activeSpreadsheetOrThrow_();
  var tabs = wodTabs_();
  var sawHoliday = false;

  for (var t = 0; t < tabs.length; t++) {
    var sh = ss.getSheetByName(tabs[t]);
    if (!sh) continue; // 아직 없는 탭은 건너뛴다
    var res = findWodInSheet_(sh, want);
    if (res && res.hit) {
      return {
        ok: true,
        mode: 'wod',
        date: date,
        classType: res.hit.classType,
        title: res.hit.title,
        subtitle: res.hit.title,
        body: res.hit.body,
        notes: res.hit.notes,
        tab: tabs[t],
        row: res.hit.row,
        col: res.hit.col,
        special: specialForDate_(date),
      };
    }
    if (res && res.holiday) sawHoliday = true;
  }

  return {
    ok: false,
    error: 'no_wod',
    mode: 'wod',
    date: date,
    holiday: sawHoliday,
    special: specialForDate_(date),
    message: date + ' 에 해당하는 스케줄이 없습니다.',
  };
}

/** 스케줄 탭 전체를 날짜순으로 돌려준다 (읽기 전용 · 날짜 중복이면 앞 탭 우선). */
function wodAll_() {
  var ss = activeSpreadsheetOrThrow_();
  var tabs = wodTabs_();
  var anchor = parseIsoDate_(kstToday_());
  var seen = {};
  var entries = [];
  var usedTabs = [];

  for (var t = 0; t < tabs.length; t++) {
    var sh = ss.getSheetByName(tabs[t]);
    if (!sh) continue;
    usedTabs.push(tabs[t]);
    var list = allWodInSheet_(sh, anchor);
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (seen[e.date]) continue;
      seen[e.date] = true;
      e.tab = tabs[t];
      entries.push(e);
    }
  }
  entries.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  return { ok: true, mode: 'wod_all', count: entries.length, tabs: usedTabs, entries: entries, specials: allSpecials_() };
}

/* ───────────────────────── 와드 편집 (코치 /edit · v1.3.0) ───────────────────────── */

var WOD_TITLE_MAX = 240;
var WOD_BODY_MAX = 5000;
var WOD_TYPE_MAX = 30;
var WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];

/**
 * 그 날짜의 와드 셀 원문 1건 (코치 /edit 용).
 * 허용 탭(WOD_TAB_NAMES)만 보고, wod_ 와 같은 순서로 찾는다.
 * 반환: { ok:true, date, tab, row, col, type, title, body, updatedAt }
 *   row/col = 날짜·종류 셀(r)의 1기반 행·열. 제목=r+1, 본문=r+2.
 *   title·body 는 셀 원문 그대로(트림·정규화 없음).
 */
function wodRaw_(dateRaw) {
  var date = validDateOrThrow_(dateRaw);
  var loc = locateWodCell_(date, '');
  if (!loc.ok) throw apiErr_('no_wod', date + ' 에 해당하는 스케줄이 없습니다.');
  var out = readWodCell_(loc, date);
  out.special = specialForDate_(date);
  return out;
}

/* ───────────────────────── 스페셜 클래스 (v1.4.0) ───────────────────────── */

/** '스페셜 클래스' 탭 — A 날짜 · B 제목 · C 본문. 다른 탭은 보지 않는다. */
function specialSheet_() {
  return activeSpreadsheetOrThrow_().getSheetByName(SPECIAL_TAB_NAME);
}

/** 그 날짜의 스페셜 클래스 1건. 없거나 내용이 비어 있으면 null. */
function specialForDate_(date) {
  var sh = specialSheet_();
  if (!sh) return null;
  var hit = findSpecialRow_(sh, date);
  if (!hit) return null;
  return { tab: SPECIAL_TAB_NAME, row: hit.row, title: hit.title, body: hit.body };
}

/**
 * 그 날짜의 스페셜 클래스 행들을 위에서부터 모은다.
 * 내용이 비어 있는 날짜만 있는 행은 제외(없는 것으로 본다).
 */
function findSpecialRows_(sh, date) {
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var values = sh.getRange(2, 1, lastRow - 1, 3).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i] || [];
    if (dateOnly_(row[0]) !== date) continue;
    var title = cellText_(row[1]).trim();
    var bodyText = cellText_(row[2]);
    if (!isMeaningfulText_(title) && !isMeaningfulText_(bodyText)) continue;
    out.push({ row: i + 2, title: title, body: bodyText });
  }
  return out;
}

function findSpecialRow_(sh, date) {
  var rows = findSpecialRows_(sh, date);
  return rows.length ? rows[0] : null;
}

/**
 * '스페셜 클래스' 탭 전체 목록 (wod_all 용, v1.5.0). 날짜 오름차순·같은 날짜는 첫 행만.
 * 읽는 탭은 SPECIAL_TAB_NAME 하나뿐이다. 날짜가 YYYY-MM-DD 로 읽히지 않는 행은 건너뛴다.
 */
function allSpecials_() {
  var sh = specialSheet_();
  if (!sh) return [];
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var values = sh.getRange(2, 1, lastRow - 1, 3).getValues();
  var seen = {};
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i] || [];
    var date = dateOnly_(row[0]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || seen[date]) continue;
    var title = cellText_(row[1]).trim();
    var bodyText = cellText_(row[2]);
    var hasBody = isMeaningfulText_(bodyText);
    if (!isMeaningfulText_(title) && !hasBody) continue;
    seen[date] = true;
    out.push({ date: date, title: isMeaningfulText_(title) ? title : '', body: bodyText, hasBody: hasBody });
  }
  out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  return out;
}

/** 코치 /edit 읽기 — 그 날짜의 스페셜 클래스 원문. 없어도 오류가 아니라 exists:false. */
function specialRaw_(dateRaw) {
  var date = validDateOrThrow_(dateRaw);
  var sh = specialSheet_();
  if (!sh) throw apiErr_('tab_missing', "'" + SPECIAL_TAB_NAME + "' 탭이 없습니다.");
  var hit = findSpecialRow_(sh, date);
  return {
    ok: true,
    mode: 'special_raw',
    date: date,
    tab: SPECIAL_TAB_NAME,
    exists: !!hit,
    row: hit ? hit.row : null,
    title: hit ? hit.title : '',
    body: hit ? hit.body : '',
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 코치 /edit 저장 — '스페셜 클래스' 탭에서 그 날짜 행만 바꾼다.
 *   제목·본문이 있는 행이 있으면 그 행을 수정(바뀐 셀만 쓰기), 없으면 마지막 행 다음에 추가.
 *   제목과 본문이 모두 비어 있으면 그 날짜 행을 삭제한다.
 */
function updateSpecial_(body) {
  var date = validDateOrThrow_(body.date);
  if (typeof body.title !== 'string') throw apiErr_('bad_request', '제목(title)을 문자열로 보내 주세요.');
  if (typeof body.body !== 'string') throw apiErr_('bad_request', '운동 본문(body)을 문자열로 보내 주세요.');
  var title = keepWodText_(body.title, SPECIAL_TITLE_MAX, '제목').replace(/\s+/g, ' ').trim();
  var bodyText = keepWodText_(body.body, SPECIAL_BODY_MAX, '운동 본문');
  var clear = !title && !bodyText.trim();

  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    var sh = specialSheet_();
    if (!sh) throw apiErr_('tab_missing', "'" + SPECIAL_TAB_NAME + "' 탭이 없습니다.");
    if (clear) {
      // 그 날짜의 행 전부 삭제 (아래에서 위로 지워 행 번호가 밀리지 않게)
      var lastRow = sh.getLastRow();
      var removed = 0;
      if (lastRow >= 2) {
        var vals = sh.getRange(2, 1, lastRow - 1, 1).getValues();
        for (var i = vals.length - 1; i >= 0; i--) {
          if (dateOnly_((vals[i] || [])[0]) !== date) continue;
          sh.deleteRow(i + 2);
          removed++;
        }
      }
      return { ok: true, date: date, tab: SPECIAL_TAB_NAME, row: null, title: '', body: '', exists: false, cleared: true, removed: removed, updatedAt: new Date().toISOString() };
    }

    var rows = findSpecialRows_(sh, date);
    if (rows.length) {
      // 같은 날짜 내용 행이 여러 개면 첫 행만 남기고 나머지는 정리
      for (var d = rows.length - 1; d >= 1; d--) sh.deleteRow(rows[d].row);
      var r = rows[0].row;
      var dateCell = sh.getRange(r, 1);
      var titleCell = sh.getRange(r, 2);
      var bodyCell = sh.getRange(r, 3);
      if (cellText_(dateCell.getValue()) !== date) writeWodText_(dateCell, date);
      if (cellText_(titleCell.getValue()).trim() !== title) writeWodText_(titleCell, title);
      if (cellText_(bodyCell.getValue()) !== bodyText) writeWodText_(bodyCell, bodyText);
      return { ok: true, date: date, tab: SPECIAL_TAB_NAME, row: r, title: title, body: bodyText, exists: true, cleared: false, updatedAt: new Date().toISOString() };
    }

    var nextRow = Math.max(sh.getLastRow(), 1) + 1;
    // 텍스트 서식(@)을 먼저 잡아 날짜·시간이 날짜/숫자로 변환되지 않게 한다
    sh.getRange(nextRow, 1, 1, 3).setNumberFormat('@');
    sh.getRange(nextRow, 1, 1, 3).setValues([[date, title, bodyText]]);
    return { ok: true, date: date, tab: SPECIAL_TAB_NAME, row: nextRow, title: title, body: bodyText, exists: true, cleared: false, updatedAt: new Date().toISOString() };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 허용 탭에서 그 날짜의 날짜 셀(r, c)을 찾는다.
 * tabHint 가 있으면 그 탭만 본다(허용 목록에 없으면 bad_request).
 */
function locateWodCell_(date, tabHint) {
  var want = parseIsoDate_(date);
  var ss = activeSpreadsheetOrThrow_();
  var tabs = wodTabs_();

  if (tabHint) {
    if (tabs.indexOf(tabHint) < 0) throw apiErr_('bad_request', '허용되지 않은 스케줄 탭입니다.');
    var hinted = ss.getSheetByName(tabHint);
    if (!hinted) return { ok: false };
    var hHit = findWodRawInSheet_(hinted, want);
    if (!hHit) return { ok: false };
    return { ok: true, tab: tabHint, sh: hinted, row: hHit.row, col: hHit.col, classType: hHit.classType };
  }

  // B1: 전체 탭에서 내용이 있는 행을 먼저 찾고, 없으면 첫 번째 빈 서식 행을 편집 대상으로 쓴다.
  var emptyFallback = null;
  for (var t = 0; t < tabs.length; t++) {
    var sh = ss.getSheetByName(tabs[t]);
    if (!sh) continue;
    var hit = findWodRawInSheet_(sh, want);
    if (!hit) continue;
    if (!hit.empty) {
      return { ok: true, tab: tabs[t], sh: sh, row: hit.row, col: hit.col, classType: hit.classType };
    }
    if (!emptyFallback) emptyFallback = { ok: true, tab: tabs[t], sh: sh, row: hit.row, col: hit.col, classType: hit.classType };
  }
  if (emptyFallback) return emptyFallback;
  return { ok: false };
}

/**
 * 편집용 — 시트 하나에서 그 날짜의 날짜 셀 위치를 찾는다 (B1).
 *  · 내용이 있는 블록을 먼저 찾는다 (findWodInSheet_ 처럼 빈 서식 행을 건너뛰지 않고 채운 행을 우선).
 *  · 내용 있는 블록이 없으면 첫 번째 빈 서식 행(날짜·수업 종류만 있는 칸)을 반환한다 — 아직 안 쓴 날짜에 게시할 수 있게.
 *  · 반환값의 empty:true 는 빈 서식 행이라는 표시(같은 시트에 채운 행이 있으면 그쪽을 먼저 쓰라는 신호).
 */
function findWodRawInSheet_(sh, want) {
  var lastRow = sh.getLastRow();
  if (lastRow < 1) return null;
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var values = sh.getRange(1, 1, lastRow, lastCol).getValues();
  var headerTypes = columnHeaderTypes_(values);
  var firstEmpty = null;

  for (var r = 0; r < values.length; r++) {
    var row = values[r] || [];
    for (var c = 0; c < row.length; c++) {
      var parsed = parseWodDateCell_(row[c]);
      if (!parsed || !wodDateMatches_(parsed, want)) continue;
      var classType = parsed.hasType ? normalizeWodClassType_(parsed.classTypeRaw) : (headerTypes[c] || '');
      var next1 = values[r + 1] || [];
      var next2 = values[r + 2] || [];
      var title = cellText_(next1[c]);
      var body = cellText_(next2[c]);
      var hasContent = isMeaningfulText_(title) || isMeaningfulText_(body);
      if (classType && !hasContent && !/휴강|휴무|휴관/.test(classType)) {
        // 빈 서식 행(1-2월·3-4월 통합 스케줄의 아직 안 쓴 날짜) — 내용 있는 행이 없을 때만 편집 대상
        if (!firstEmpty) firstEmpty = { row: r + 1, col: c + 1, classType: classType, empty: true };
        continue;
      }
      if (!classType) {
        // '(-)' · '-' 처럼 수업 종류가 없는 칸: 아래에 안내 문구(휴강 등)가 있을 때만 편집 대상
        if (!hasContent) continue;
      }
      return { row: r + 1, col: c + 1, classType: classType, empty: false };
    }
  }
  return firstEmpty;
}

/** 현재 셀 값 3개(r·r+1·r+2)를 원문 그대로 읽어 응답 모양으로 돌려준다. */
function readWodCell_(loc, date) {
  var vals = loc.sh.getRange(loc.row, loc.col, 3, 1).getValues();
  var dateCellRaw = vals[0] ? vals[0][0] : '';
  var titleRaw = vals[1] ? vals[1][0] : '';
  var bodyRaw = vals[2] ? vals[2][0] : '';
  var parsed = parseWodDateCell_(dateCellRaw);
  var type = '';
  if (parsed && parsed.hasType) type = normalizeWodClassType_(parsed.classTypeRaw);
  else if (loc.classType) type = loc.classType;
  return {
    ok: true,
    date: date,
    tab: loc.tab,
    row: loc.row,
    col: loc.col,
    type: type,
    title: cellText_(titleRaw),
    body: cellText_(bodyRaw),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 와드 수정 (코치 /edit). 허용 탭에서 그 날짜 블록만 바꾼다.
 *   r   날짜/종류 셀  — type 이 주어지고 실제로 바뀔 때만. 'M/D (요일)' 접두는 그대로 보존
 *   r+1 제목(title)   — 값이 다를 때만
 *   r+2 본문(body)    — 값이 다를 때만
 * 값이 같은 셀은 아예 쓰지 않으므로, 그대로 저장하면 시트는 한 글자도 바뀌지 않는다.
 */
function updateWod_(body) {
  var date = validDateOrThrow_(body.date);
  if (typeof body.title !== 'string') throw apiErr_('bad_request', '제목(title)을 문자열로 보내 주세요.');
  if (typeof body.body !== 'string') throw apiErr_('bad_request', '운동 본문(body)을 문자열로 보내 주세요.');
  if (body.type != null && typeof body.type !== 'string') throw apiErr_('bad_request', '수업 종류(type)는 문자열이어야 합니다.');

  var title = keepWodText_(body.title, WOD_TITLE_MAX, '제목');
  var bodyText = keepWodText_(body.body, WOD_BODY_MAX, '운동 본문');

  var typeProvided = body.type != null && String(body.type).trim() !== '';
  var newType = '';
  if (typeProvided) {
    var tRaw = String(body.type).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (tRaw.indexOf('|') >= 0) throw apiErr_('bad_request', "수업 종류에 '|' 는 넣을 수 없습니다.");
    if (Array.from(tRaw).length > WOD_TYPE_MAX) throw apiErr_('bad_request', '수업 종류는 ' + WOD_TYPE_MAX + '자 이하로 입력해 주세요.');
    newType = normalizeWodClassType_(tRaw);
    if (!newType) throw apiErr_('bad_request', '수업 종류를 입력해 주세요.');
  }

  var tabHint = str_(body.tab);
  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    var loc = locateWodCell_(date, tabHint);
    if (!loc.ok) throw apiErr_('no_wod', date + ' 에 해당하는 스케줄이 없습니다.');
    var sh = loc.sh, row = loc.row, col = loc.col;

    // r) 날짜/종류 셀 — 종류가 실제로 바뀔 때만, 'M/D (요일)' 접두는 그대로
    var dateCell = sh.getRange(row, col).getValue();
    var parsed = parseWodDateCell_(dateCell);
    var curType = parsed && parsed.hasType ? normalizeWodClassType_(parsed.classTypeRaw) : (loc.classType || '');
    if (typeProvided && newType !== curType) {
      writeWodText_(sh.getRange(row, col), rebuildWodDateCell_(dateCell, newType, parseIsoDate_(date)));
    }

    // r+1) 제목
    var titleCell = sh.getRange(row + 1, col);
    if (cellText_(titleCell.getValue()) !== title) writeWodText_(titleCell, title);

    // r+2) 본문
    var bodyCell = sh.getRange(row + 2, col);
    if (cellText_(bodyCell.getValue()) !== bodyText) writeWodText_(bodyCell, bodyText);

    loc.classType = curType;
    return readWodCell_(loc, date);
  } finally {
    lock.releaseLock();
  }
}

/** 셀에 쓰기 전 값 검증 — 제어문자만 지우고 앞뒤 공백·줄바꿈은 원문 그대로 둔다. */
function keepWodText_(v, max, label) {
  var s = String(v == null ? '' : v).replace(/\r\n?/g, '\n');
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (Array.from(s).length > max) throw apiErr_('bad_request', label + ' 은(는) ' + max + '자 이하로 입력해 주세요.');
  return s;
}

/** 셀을 텍스트 서식으로 두고 그대로 쓴다 (= 로 시작해도 수식이 되지 않게). */
function writeWodText_(range, text) {
  try {
    if (String(range.getNumberFormat()) !== '@') range.setNumberFormat('@');
  } catch (e) {}
  range.setValue(text);
}

/** 날짜 셀의 'M/D (요일)' 접두는 그대로 두고 ' | 종류' 부분만 새 종류로 바꾼다. */
function rebuildWodDateCell_(raw, newType, want) {
  var fallbackHead = want.m + '/' + want.d + ' (' + WEEKDAY_KO[new Date(Date.UTC(want.y, want.m - 1, want.d)).getUTCDay()] + ')';
  if (raw instanceof Date) return fallbackHead + ' | ' + newType;
  var s = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
  var nl = s.indexOf('\n');
  var first = nl >= 0 ? s.slice(0, nl) : s;
  var rest = nl >= 0 ? s.slice(nl) : '';
  var idx = first.indexOf('|');
  var head = (idx >= 0 ? first.slice(0, idx) : first).replace(/\s+$/, '');
  if (!head) head = fallbackHead;
  return head + ' | ' + newType + rest;
}

/* ───────────────────────── 표기 규칙 (코치 /edit · v1.6.0) ───────────────────────── */

function rulesSheet_() {
  return activeSpreadsheetOrThrow_().getSheetByName(RULES_TAB_NAME);
}

function enabledFromCell_(v) {
  if (v === true) return true;
  if (v === false) return false;
  var s = str_(v).toLowerCase();
  if (!s) return true; // 빈 칸은 켜짐으로 본다
  return !(s === 'false' || s === '0' || s === 'off' || s === 'n' || s === 'no' || s === '꺼짐' || s === '끄기');
}

/** '표기 규칙' 탭 A..F 행을 응답 모양으로 읽는다. id 가 형식에 맞지 않는 행은 건너뛴다. */
function readRuleRows_(sh) {
  if (!sh) return [];
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var lastCol = Math.max(sh.getLastColumn(), RULES_HEADER.length);
  var values = sh.getRange(2, 1, lastRow - 1, Math.min(lastCol, 12)).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i] || [];
    var id = str_(row[0]);
    if (!RULE_ID_RE.test(id)) continue;
    out.push({
      id: id,
      from: cleanText_(row[1]),
      to: cleanText_(row[2]),
      enabled: enabledFromCell_(row[3]),
      note: cleanText_(row[4]),
      updatedAt: isoString_(row[5])
    });
  }
  return out;
}

/** GET ?mode=rules — '표기 규칙' 탭 전체. 탭이 없어도 오류가 아니라 exists:false · rules:[] */
function rulesList_() {
  var sh = rulesSheet_();
  var rules = readRuleRows_(sh);
  return { ok: true, mode: 'rules', tab: RULES_TAB_NAME, exists: !!sh, count: rules.length, rules: rules };
}

function ensureRulesSheet_() {
  var ss = activeSpreadsheetOrThrow_();
  var sh = ss.getSheetByName(RULES_TAB_NAME);
  if (!sh) sh = ss.insertSheet(RULES_TAB_NAME);
  if (sh.getLastRow() < 1 || !str_(sh.getRange(1, 1).getValue())) {
    sh.getRange(1, 1, 1, RULES_HEADER.length).setNumberFormat('@');
    sh.getRange(1, 1, 1, RULES_HEADER.length).setValues([RULES_HEADER]);
  }
  return sh;
}

function parseBoolInput_(v, fallback) {
  if (v === true || v === false) return v;
  if (v == null || v === '') return fallback;
  var s = String(v).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'on' || s === 'y' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'off' || s === 'n' || s === 'no') return false;
  return fallback;
}

function isBuiltinRuleId_(id) {
  if (String(id || '').indexOf('builtin:') !== 0) return false;
  return BUILTIN_RULE_IDS.indexOf(String(id).slice(8)) >= 0;
}

/** 같은 from 비교용 정규화 키 — 앞뒤 공백·연속 공백·대소문자를 무시한다 (M3) */
function ruleFromKey_(v) {
  return cleanText_(v).replace(/\s+/g, ' ').toLowerCase();
}

function hasOwnKey_(o, k) {
  return !!o && Object.prototype.hasOwnProperty.call(o, k);
}

/** 수식 인젝션 방지 — =, +, -, @ 로 시작하면 거부한다 (M4) */
function rejectFormula_(label, v) {
  if (FORMULA_START_RE.test(String(v == null ? '' : v))) {
    throw apiErr_('bad_request', label + ' 은(는) ' + FORMULA_ERROR);
  }
}

/** 셀에 쓰기 직전 방어 — =, +, -, @ 로 시작하면 앞에 ' 를 붙인다 (M4) */
function escapeFormula_(v) {
  var s = String(v == null ? '' : v);
  return FORMULA_START_RE.test(s) ? "'" + s : s;
}

/**
 * POST action=save_rule — 규칙 1건 추가(id 없으면 새 custom id) 또는 수정 / ON·OFF 토글.
 *   · builtin:<id> 는 내장 규칙 ON/OFF 행 — from/to 없이 enabled 만 바꾼다(화이트리스트 id 만).
 *   · custom:<id> + enabled 만 오면 토글 — 기존 from/to/note 를 건드리지 않는다 (M1).
 *   · 없는 custom id 를 저장·토글하면 not_found 오류 — 삭제된 규칙이 되살아나지 않는다 (M1).
 *   · updatedAt 을 함께 보내면 시트의 현재 값과 비교해 다르면 conflict 오류 (M1).
 *   · id 없이 새 규칙을 저장할 때 같은 from(정규화 비교) 행이 있으면 새 행 대신 그 행을 갱신한다 (M3).
 *   · 새 행은 내장·추가 구분 없이 전체 RULE_MAX_ROWS(500) 상한을 적용한다.
 * 저장 뒤 '표기 규칙' 탭 전체 목록을 함께 돌려주어 모든 폰이 바로 같은 상태를 본다.
 */
function saveRule_(body) {
  body = body || {};
  var id = str_(body.id);
  if (id && !RULE_ID_RE.test(id)) throw apiErr_('bad_request', '규칙 id 형식이 올바르지 않습니다.');
  var isBuiltin = id.indexOf('builtin:') === 0;
  if (isBuiltin && !isBuiltinRuleId_(id)) throw apiErr_('bad_request', '알 수 없는 내장 규칙입니다.');

  var hasFrom = hasOwnKey_(body, 'from') && body.from != null && cleanText_(body.from) !== '';
  var hasTo = hasOwnKey_(body, 'to') && body.to != null && cleanText_(body.to) !== '';
  var fromIn = hasFrom ? cleanText_(body.from) : '';
  var toIn = hasTo ? cleanText_(body.to) : '';
  var enabledProvided = hasOwnKey_(body, 'enabled') && body.enabled !== null && body.enabled !== undefined && body.enabled !== '';
  var enabledIn = parseBoolInput_(body.enabled, true);
  var noteProvided = hasOwnKey_(body, 'note') && body.note !== null && body.note !== undefined;
  var noteIn = noteProvided ? clean_optional_(body.note, RULE_NOTE_MAX) : '';
  var reqUpdatedAt = body.updatedAt != null ? cleanText_(body.updatedAt) : '';

  var toggleOnly = false;
  if (!isBuiltin) {
    toggleOnly = !!id && !hasFrom && !hasTo;
    if (!toggleOnly) {
      if (!hasFrom) throw apiErr_('bad_request', '바꿀 표기(from)를 입력해 주세요.');
      if (!hasTo) throw apiErr_('bad_request', '바뀔 표기(to)를 입력해 주세요.');
      if (fromIn === toIn) throw apiErr_('bad_request', '바꿀 표기와 바뀔 표기가 같습니다.');
      if (Array.from(fromIn).length > RULE_FROM_MAX) throw apiErr_('bad_request', '바꿀 표기는 ' + RULE_FROM_MAX + '자 이하로 입력해 주세요.');
      if (Array.from(toIn).length > RULE_TO_MAX) throw apiErr_('bad_request', '바뀔 표기는 ' + RULE_TO_MAX + '자 이하로 입력해 주세요.');
      rejectFormula_('바꿀 표기', fromIn);
      rejectFormula_('바뀔 표기', toIn);
    }
  }
  if (noteProvided) rejectFormula_('메모', noteIn);

  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    var sh = ensureRulesSheet_();
    var lastRow = sh.getLastRow();
    var values = lastRow >= 2 ? sh.getRange(2, 1, lastRow - 1, RULES_HEADER.length).getValues() : [];
    var existing = {};
    var target = -1;
    for (var i = 0; i < values.length; i++) {
      var rid = str_((values[i] || [])[0]);
      if (!rid) continue;
      existing[rid] = true;
      if (id && rid === id && target < 0) target = i;
    }
    // M3: 새 규칙인데 같은 from(정규화 비교)이 이미 있으면 중복 행 대신 그 행을 갱신한다
    if (!id && hasFrom) {
      var wantKey = ruleFromKey_(fromIn);
      for (var j = 0; j < values.length; j++) {
        var rv = values[j] || [];
        var rjId = str_(rv[0]);
        if (rjId.indexOf('custom:') !== 0) continue;
        if (ruleFromKey_(rv[1]) === wantKey) {
          id = rjId;
          target = j;
          break;
        }
      }
    }
    var cur = target >= 0 ? (values[target] || []) : null;
    // M1: 다른 기기에서 먼저 바꿨으면 충돌 (updatedAt 비교)
    if (cur && reqUpdatedAt && reqUpdatedAt !== isoString_(cur[5])) {
      throw apiErr_('conflict', '다른 기기에서 먼저 바뀐 규칙입니다. 목록을 새로 불러온 뒤 다시 시도해 주세요.');
    }
    if (id && cur == null && !isBuiltin) {
      throw apiErr_('not_found', '표기 규칙을 찾을 수 없습니다. 목록을 새로 불러와 주세요.');
    }

    var finalFrom = cur ? cleanText_(cur[1]) : '';
    var finalTo = cur ? cleanText_(cur[2]) : '';
    var finalEnabled = cur ? enabledFromCell_(cur[3]) : true;
    var finalNote = cur ? cleanText_(cur[4]) : '';
    if (isBuiltin) {
      finalFrom = '';
      finalTo = '';
      if (enabledProvided) finalEnabled = enabledIn;
      if (noteProvided) finalNote = noteIn;
    } else if (toggleOnly) {
      if (enabledProvided) finalEnabled = enabledIn;
      if (noteProvided) finalNote = noteIn;
    } else {
      finalFrom = fromIn;
      finalTo = toIn;
      finalEnabled = enabledProvided ? enabledIn : (cur ? finalEnabled : true);
      finalNote = noteProvided ? noteIn : finalNote;
    }

    if (target < 0) {
      // 새 행(내장 첫 OFF 행 포함) — 전체 상한을 모든 새 행에 적용한다
      if (values.length >= RULE_MAX_ROWS) throw apiErr_('bad_request', '표기 규칙이 너무 많습니다. (최대 ' + RULE_MAX_ROWS + '개)');
      if (!id) {
        var tries = 0;
        do {
          id = 'custom:' + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
          tries++;
        } while (existing[id] && tries < 20);
      }
      var newRow = Math.max(lastRow, 1) + 1;
      var nowIsoNew = new Date().toISOString();
      var storeFrom = isBuiltin ? '' : escapeFormula_(finalFrom);
      var storeTo = isBuiltin ? '' : escapeFormula_(finalTo);
      var storeNote = noteProvided ? escapeFormula_(finalNote) : '';
      sh.getRange(newRow, 1, 1, RULES_HEADER.length).setNumberFormat('@');
      sh.getRange(newRow, 1, 1, RULES_HEADER.length).setValues([[id, storeFrom, storeTo, finalEnabled, storeNote, nowIsoNew]]);
      var rulesNew = readRuleRows_(sh);
      return {
        ok: true, mode: 'rules', row: newRow,
        saved: { id: id, from: finalFrom, to: finalTo, enabled: finalEnabled, note: noteProvided ? finalNote : '', updatedAt: nowIsoNew },
        count: rulesNew.length, rules: rulesNew
      };
    }

    // 기존 행 갱신 — 바뀐 셀만 쓴다
    var rowNo = target + 2;
    var writeFrom = isBuiltin ? '' : finalFrom;
    var writeTo = isBuiltin ? '' : finalTo;
    var nowIso = new Date().toISOString();
    if (str_(cur[0]) !== id) writeWodText_(sh.getRange(rowNo, 1), id);
    if (cleanText_(cur[1]) !== writeFrom) writeWodText_(sh.getRange(rowNo, 2), escapeFormula_(writeFrom));
    if (cleanText_(cur[2]) !== writeTo) writeWodText_(sh.getRange(rowNo, 3), escapeFormula_(writeTo));
    if (enabledFromCell_(cur[3]) !== finalEnabled) sh.getRange(rowNo, 4).setValue(finalEnabled);
    if (cleanText_(cur[4]) !== finalNote) writeWodText_(sh.getRange(rowNo, 5), escapeFormula_(finalNote));
    writeWodText_(sh.getRange(rowNo, 6), nowIso);
    var rules = readRuleRows_(sh);
    return {
      ok: true, mode: 'rules', row: rowNo,
      saved: { id: id, from: writeFrom, to: writeTo, enabled: finalEnabled, note: finalNote, updatedAt: nowIso },
      count: rules.length, rules: rules
    };
  } finally {
    lock.releaseLock();
  }
}

/** POST action=delete_rule — id 가 같은 행을 지운다. 없으면 not_found, updatedAt 이 다르면 conflict. */
function deleteRule_(body) {
  body = body || {};
  var id = str_(body.id);
  if (!RULE_ID_RE.test(id)) throw apiErr_('bad_request', '규칙 id 형식이 올바르지 않습니다.');
  var reqUpdatedAt = body.updatedAt != null ? cleanText_(body.updatedAt) : '';
  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    var sh = rulesSheet_();
    var hitIdx = [];
    if (sh) {
      var lastRow = sh.getLastRow();
      if (lastRow >= 2) {
        var rows = sh.getRange(2, 1, lastRow - 1, RULES_HEADER.length).getValues();
        for (var i = 0; i < rows.length; i++) {
          if (str_((rows[i] || [])[0]) === id) hitIdx.push(i);
        }
        if (hitIdx.length && reqUpdatedAt && reqUpdatedAt !== isoString_(rows[hitIdx[0]][5])) {
          throw apiErr_('conflict', '다른 기기에서 먼저 바뀐 규칙입니다. 목록을 새로 불러온 뒤 다시 시도해 주세요.');
        }
      }
    }
    if (!hitIdx.length) throw apiErr_('not_found', '이미 삭제된 규칙입니다. 목록을 새로 불러와 주세요.');
    var removed = 0;
    for (var k = hitIdx.length - 1; k >= 0; k--) {
      sh.deleteRow(hitIdx[k] + 2);
      removed++;
    }
    var rules = readRuleRows_(sh);
    return { ok: true, mode: 'rules', deleted: id, removed: removed, count: rules.length, rules: rules };
  } finally {
    lock.releaseLock();
  }
}

/* ───────────────────────── 케어 보드 (/care · v1.7.0) ───────────────────────── */

/**
 * care 조회·쓰기는 API_SECRET 이 비어 있으면 무조건 거절한다(fail-closed).
 * 다른 기존 액션(ping·wod·기록·표기 규칙)의 secret 동작은 그대로 둔다.
 */
function requireCareSecret_(params) {
  var secret = getSecret_();
  if (!secret) throw apiErr_('unauthorized', '케어 요청은 API_SECRET 이 설정되어 있어야 합니다.');
  if (!safeEqual_(String((params && params.secret) || ''), secret)) {
    throw apiErr_('unauthorized', 'secret 이 일치하지 않습니다.');
  }
}

function careSheet_() {
  return activeSpreadsheetOrThrow_().getSheetByName(CARE_TAB_NAME);
}

/**
 * 헤더 행(1행)을 이름 → 1-based 열 번호로 읽는다.
 * 열 순서가 바뀌거나 callAt 열이 지워져도 이름으로 찾으므로 안전하다.
 * 헤더가 비어 있는 새 탭이면 CARE_HEADER 로 채운다.
 */
function careHeaderInfo_(sh) {
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var raw = sh.getRange(1, 1, 1, lastCol).getValues()[0] || [];
  var names = [];
  var col = {};
  var hasAny = false;
  for (var i = 0; i < raw.length; i++) {
    var n = str_(raw[i]);
    names.push(n);
    if (!n) continue;
    hasAny = true;
    if (!hasOwnKey_(col, n)) col[n] = i + 1;
  }
  if (!hasAny) {
    sh.getRange(1, 1, 1, CARE_HEADER.length).setValues([CARE_HEADER]);
    names = CARE_HEADER.slice();
    col = {};
    for (var j = 0; j < CARE_HEADER.length; j++) col[CARE_HEADER[j]] = j + 1;
  }
  return { names: names, col: col, width: names.length };
}

/** 결과 값 정규화 — '미등록' → '등록 거절'. */
function careNormalizeOutcome_(v) {
  var s = str_(v);
  return hasOwnKey_(CARE_OUTCOME_LEGACY, s) ? CARE_OUTCOME_LEGACY[s] : s;
}

/** '케어' 탭이 없으면 만들고 헤더를 쓴다. 이미 있으면 내용을 건드리지 않는다. */
function ensureCareSheet_() {
  var ss = activeSpreadsheetOrThrow_();
  var sh = ss.getSheetByName(CARE_TAB_NAME);
  var created = false;
  /* 새 행 추가 시 maxRows 초과는 ensureCareCapacity_ 가 처리한다 */
  if (!sh) { sh = ss.insertSheet(CARE_TAB_NAME); created = true; }
  if (sh.getLastRow() < 1 || !str_(sh.getRange(1, 1).getValue())) {
    sh.getRange(1, 1, 1, CARE_HEADER.length).setValues([CARE_HEADER]);
    created = true;
  }
  if (created) {
    var info = careHeaderInfo_(sh);
    if (info.col.phone) {
      try { sh.getRange(2, info.col.phone, Math.max(sh.getMaxRows() - 1, 1), 1).setNumberFormat('@'); } catch (e) {}
    }
  }
  return sh;
}

function careDigits_(v) {
  return String(v == null ? '' : v).replace(/[^0-9]/g, '');
}

/** 시트에 쓸 때 수식 앞에 붙인 ' 를 읽을 때 되돌린다 (=, +, -, @ 로 시작하는 값만) */
function careUnescape_(v) {
  var s = str_(v);
  return CARE_HEADER_TAG_RE.test(s) ? s.slice(1) : s;
}

function careNormalizePhone_(v) {
  var d = careDigits_(v);
  if (!/^01[0-9][0-9]{7,8}$/.test(d)) throw apiErr_('bad_request', '휴대폰 번호가 올바르지 않습니다.');
  return d;
}

function careNormalizeTime_(v) {
  var s = str_(v);
  if (!s) return '';
  var m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) throw apiErr_('bad_request', '시간은 HH:MM 형식이어야 합니다.');
  return ('0' + m[1]).slice(-2) + ':' + m[2];
}

function careEnum_(label, v, list) {
  var s = str_(v);
  if (list.indexOf(s) < 0) throw apiErr_('bad_request', label + ' 은(는) ' + list.join(', ') + ' 중 하나여야 합니다.');
  return s;
}

function careRowFromValues_(row, rowNumber, col) {
  row = row || [];
  col = col || {};
  var get = function (key) { var c = col[key]; return c ? row[c - 1] : ''; };
  var ver = Number(str_(get('version')));
  if (!isFinite(ver) || ver < 1 || Math.floor(ver) !== ver) ver = 1;
  return {
    rowNumber: rowNumber,
    id: str_(get('id')),
    visitDate: dateOnly_(get('visitDate')),
    visitTime: str_(get('visitTime')),
    name: careUnescape_(get('name')),
    phone: careDigits_(get('phone')),
    kind: str_(get('kind')),
    source: str_(get('source')),
    refId: careUnescape_(get('refId')),
    leadKey: careUnescape_(get('leadKey')),
    status: str_(get('status')),
    outcome: careNormalizeOutcome_(get('outcome')),
    sms1At: isoString_(get('sms1At')),
    sms2At: isoString_(get('sms2At')),
    followUpAt: str_(get('followUpAt')),
    memo: careUnescape_(get('memo')),
    createdAt: isoString_(get('createdAt')),
    updatedAt: isoString_(get('updatedAt')),
    updatedBy: careUnescape_(get('updatedBy')),
    deletedAt: isoString_(get('deletedAt')),
    version: ver
  };
}

/** 케어 필드 하나를 시트 셀 값으로 — 텍스트 필드는 수식 인젝션 방어로 ' 를 앞에 붙인다. phone 은 숫자 문자열 그대로. */
function careFieldCell_(key, r) {
  var v = r[key] == null ? '' : r[key];
  return CARE_ESCAPE_FIELDS[key] ? escapeFormula_(v) : v;
}

/**
 * 시트에 쓸 행 배열 — 헤더 행의 열 이름 순서 그대로 만든다. CARE_HEADER 에 없는 열(레거시 callAt 등)은
 * existingRow 가 있으면 그 값을 그대로 보존하고, 새 행이면 빈 값으로 둔다.
 */
function careRowArrayForWrite_(info, r, existingRow) {
  var out = [];
  for (var i = 0; i < info.width; i++) {
    var key = info.names[i];
    if (key && CARE_HEADER.indexOf(key) >= 0) out.push(careFieldCell_(key, r));
    else out.push(existingRow && existingRow.length > i ? existingRow[i] : '');
  }
  return out;
}

function carePublicRow_(r) {
  return {
    id: r.id,
    visitDate: r.visitDate,
    visitTime: r.visitTime,
    name: r.name,
    phone: r.phone,
    kind: r.kind,
    source: r.source,
    refId: r.refId,
    leadKey: r.leadKey,
    status: r.status,
    outcome: r.outcome,
    sms1At: r.sms1At,
    sms2At: r.sms2At,
    followUpAt: r.followUpAt,
    memo: r.memo,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    updatedBy: r.updatedBy,
    deletedAt: r.deletedAt,
    version: r.version
  };
}

function readCareRows_(sh) {
  if (!sh) return [];
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var info = careHeaderInfo_(sh);
  var values = sh.getRange(2, 1, lastRow - 1, info.width).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var r = careRowFromValues_(values[i], i + 2, info.col);
    if (!r.id) continue;
    out.push(r);
  }
  return out;
}

function newCareId_(rows, now) {
  var stamp = Utilities.formatDate(now, tz_(), 'yyyyMMdd');
  var existing = {};
  for (var i = 0; i < rows.length; i++) existing[rows[i].id] = true;
  for (var attempt = 0; attempt < 20; attempt++) {
    var rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    if (rand.length < 6) rand = (rand + '000000').slice(0, 6);
    var id = 'C' + stamp + '-' + rand;
    if (!existing[id]) return id;
  }
  return 'C' + stamp + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 8).toUpperCase();
}

/** GET ?mode=care — '케어' 탭의 살아 있는 행(soft delete 제외). 기간 필터는 /api/care 가 한다. */
function careList_() {
  var ss = activeSpreadsheetOrThrow_();
  var sh = ss.getSheetByName(CARE_TAB_NAME);
  var rows = [];
  if (sh) {
    var all = readCareRows_(sh);
    for (var i = 0; i < all.length; i++) {
      if (all[i].deletedAt) continue;
      rows.push(carePublicRow_(all[i]));
    }
  }
  return { ok: true, mode: 'care', tab: CARE_TAB_NAME, exists: !!sh, count: rows.length, rows: rows };
}

/** POST action=save_care — id 없으면 새 기록, id+version 이면 부분 필드 패치. */
function saveCare_(body) {
  body = body || {};
  var id = str_(body.id);
  if (id && !CARE_ID_RE.test(id)) throw apiErr_('bad_request', '기록 id 형식이 올바르지 않습니다.');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) throw apiErr_('busy', '저장소가 바쁩니다. 잠시 후 다시 시도해 주세요.');
  try {
    var sh = ensureCareSheet_();
    var rows = readCareRows_(sh);
    if (!id) return careCreate_(sh, rows, body);
    return careUpdate_(sh, rows, id, body);
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

function careCreate_(sh, rows, body) {
  var name = clean_required_(body.name, CARE_NAME_MAX, '이름');
  var phone = careNormalizePhone_(body.phone);
  if (!str_(body.visitDate)) throw apiErr_('bad_request', '방문 날짜를 입력해 주세요.');
  var visitDate = validDateOrThrow_(body.visitDate);
  var visitTime = careNormalizeTime_(body.visitTime);
  var kind = (hasOwnKey_(body, 'kind') && str_(body.kind)) ? careEnum_('구분', body.kind, CARE_KINDS) : '체험';
  var source = (hasOwnKey_(body, 'source') && str_(body.source)) ? careEnum_('유입', body.source, CARE_SOURCES) : '기타';
  var status = (hasOwnKey_(body, 'status') && str_(body.status)) ? careEnum_('상태', body.status, CARE_STATUSES) : '예정';
  var outcome = (hasOwnKey_(body, 'outcome') && str_(body.outcome)) ? careEnum_('결과', careNormalizeOutcome_(body.outcome), CARE_OUTCOMES) : '미정';
  var refId = clean_optional_(body.refId, CARE_REF_MAX);
  var leadKey = clean_optional_(body.leadKey, CARE_REF_MAX);
  var memo = clean_optional_(body.memo, CARE_MEMO_MAX);
  // callAt(전화 확인함)은 v18에서 제거 — 구 클라이언트가 보내도 저장하지 않고 무시한다.
  var sms1At = clean_optional_(body.sms1At, CARE_TS_MAX);
  var sms2At = clean_optional_(body.sms2At, CARE_TS_MAX);
  var followUpAt = str_(body.followUpAt) ? validDateOrThrow_(body.followUpAt) : '';
  var updatedBy = clean_optional_(body.updatedBy, CARE_UPDATED_BY_MAX) || 'care';
  if (rows.length >= CARE_MAX_ROWS) throw apiErr_('bad_request', '케어 기록이 너무 많습니다.');
  // M5 멱등키 — refId 는 /api/care 가 보낸 1회용 clientKey('care_<uuid>') 이기도 하다.
  // 같은 키의 살아 있는 행이 이미 있으면 새로 만들지 않고 그 행을 돌려준다 (타임아웃 후 재시도 대비).
  if (refId) {
    for (var ri = 0; ri < rows.length; ri++) {
      if (!rows[ri].deletedAt && rows[ri].refId === refId) {
        return { ok: true, mode: 'care', created: false, deduped: true, row: carePublicRow_(rows[ri]) };
      }
    }
  }
  var now = new Date();
  var nowIso = now.toISOString();
  var rec = {
    rowNumber: 0,
    id: newCareId_(rows, now),
    visitDate: visitDate, visitTime: visitTime, name: name, phone: phone,
    kind: kind, source: source, refId: refId, leadKey: leadKey, status: status, outcome: outcome,
    sms1At: sms1At, sms2At: sms2At, followUpAt: followUpAt, memo: memo,
    createdAt: nowIso, updatedAt: nowIso, updatedBy: updatedBy, deletedAt: '', version: 1
  };
  var info = careHeaderInfo_(sh);
  var rowNo = Math.max(sh.getLastRow(), 1) + 1;
  ensureCareCapacity_(sh, rowNo, info);
  rec.rowNumber = rowNo;
  var range = sh.getRange(rowNo, 1, 1, info.width);
  range.setNumberFormat('@');
  var newCells = careRowArrayForWrite_(info, rec, null);
  range.setValues([newCells]);
  return { ok: true, mode: 'care', created: true, row: carePublicRow_(rec) };
}

/**
 * Low: 기본 1,000행을 다 써서 새 행 번호가 현재 maxRows 를 넘으면 행을 늘린다.
 * 늘어난 행의 phone 열은 텍스트 서식(@)으로 맞춰 앞자리 0 이 보존되게 한다 (셀 단위 @ 서식은 쓰기 범위에도 따로 적용).
 */
function ensureCareCapacity_(sh, rowNo, info) {
  var maxRows = sh.getMaxRows();
  if (rowNo <= maxRows) return false;
  var need = Math.max(rowNo - maxRows, 100);
  sh.insertRowsAfter(maxRows, need);
  if (info && info.col && info.col.phone) {
    try { sh.getRange(maxRows + 1, info.col.phone, need, 1).setNumberFormat('@'); } catch (e) {}
  }
  return true;
}

function careUpdate_(sh, rows, id, body) {
  var hit = null;
  for (var i = 0; i < rows.length; i++) { if (rows[i].id === id) { hit = rows[i]; break; } }
  if (!hit) throw apiErr_('not_found', '기록을 찾을 수 없습니다. 새로고침해 주세요.');
  var reqVer = Number(body.version);
  if (body.version === '' || body.version == null || !isFinite(reqVer) || Math.floor(reqVer) !== reqVer) {
    throw apiErr_('bad_request', 'version 이 필요합니다.');
  }
  if (reqVer !== hit.version) throw apiErr_('conflict', '다른 기기에서 먼저 수정됐어요. 새로고침 후 다시 시도해 주세요.');
  var hasDel = hasOwnKey_(body, 'deletedAt') && body.deletedAt !== undefined && body.deletedAt !== null;
  var restore = hasDel && str_(body.deletedAt) === '';
  if (hasDel && !restore) throw apiErr_('bad_request', 'deletedAt 은 삭제 해제("")에만 쓸 수 있습니다.');
  if (hit.deletedAt && !restore) throw apiErr_('not_found', '삭제된 기록입니다. 새로고침해 주세요.');

  var info = careHeaderInfo_(sh);
  var patchKeys = ['name', 'phone', 'visitDate', 'visitTime', 'kind', 'source', 'refId', 'leadKey', 'status', 'outcome', 'sms1At', 'sms2At', 'followUpAt', 'memo', 'deletedAt'];
  var changed = 0;
  var out = {
    rowNumber: hit.rowNumber, id: hit.id, visitDate: hit.visitDate, visitTime: hit.visitTime, name: hit.name, phone: hit.phone,
    kind: hit.kind, source: hit.source, refId: hit.refId, leadKey: hit.leadKey, status: hit.status, outcome: hit.outcome,
    sms1At: hit.sms1At, sms2At: hit.sms2At, followUpAt: hit.followUpAt, memo: hit.memo,
    createdAt: hit.createdAt, updatedAt: hit.updatedAt, updatedBy: hit.updatedBy, deletedAt: hit.deletedAt, version: hit.version
  };
  for (var k = 0; k < patchKeys.length; k++) {
    var key = patchKeys[k];
    if (!hasOwnKey_(body, key) || body[key] === undefined) continue;
    changed++;
    if (key === 'name') out.name = clean_required_(body.name, CARE_NAME_MAX, '이름');
    else if (key === 'phone') out.phone = careNormalizePhone_(body.phone);
    else if (key === 'visitDate') {
      if (!str_(body.visitDate)) throw apiErr_('bad_request', '방문 날짜를 입력해 주세요.');
      out.visitDate = validDateOrThrow_(body.visitDate);
    }
    else if (key === 'visitTime') out.visitTime = careNormalizeTime_(body.visitTime);
    else if (key === 'kind') out.kind = careEnum_('구분', body.kind, CARE_KINDS);
    else if (key === 'source') out.source = careEnum_('유입', body.source, CARE_SOURCES);
    else if (key === 'status') out.status = careEnum_('상태', body.status, CARE_STATUSES);
    else if (key === 'outcome') out.outcome = careEnum_('결과', careNormalizeOutcome_(body.outcome), CARE_OUTCOMES);
    else if (key === 'refId') out.refId = clean_optional_(body.refId, CARE_REF_MAX);
    else if (key === 'leadKey') out.leadKey = clean_optional_(body.leadKey, CARE_REF_MAX);
    else if (key === 'sms1At') out.sms1At = clean_optional_(body.sms1At, CARE_TS_MAX);
    else if (key === 'sms2At') out.sms2At = clean_optional_(body.sms2At, CARE_TS_MAX);
    else if (key === 'followUpAt') out.followUpAt = str_(body.followUpAt) ? validDateOrThrow_(body.followUpAt) : '';
    else if (key === 'memo') out.memo = clean_optional_(body.memo, CARE_MEMO_MAX);
    else if (key === 'deletedAt') out.deletedAt = '';
  }
  if (!changed) throw apiErr_('bad_request', '변경할 내용이 없습니다.');
  out.updatedAt = new Date().toISOString();
  out.updatedBy = clean_optional_(body.updatedBy, CARE_UPDATED_BY_MAX) || 'care';
  out.version = hit.version + 1;
  var existing = sh.getRange(hit.rowNumber, 1, 1, info.width).getValues()[0];
  var cells = careRowArrayForWrite_(info, out, existing);
  var range = sh.getRange(hit.rowNumber, 1, 1, info.width);
  range.setNumberFormat('@');
  range.setValues([cells]);
  var saved = careRowFromValues_(cells, hit.rowNumber, info.col);
  return { ok: true, mode: 'care', created: false, row: carePublicRow_(saved) };
}

/* ───────────────────────── 팀 편성 (/team · /tv · v1.8.0) ───────────────────────── */

/**
 * team 조회·쓰기는 API_SECRET 이 비어 있으면 무조건 거절한다(fail-closed).
 * 다른 기존 액션(ping·wod·기록·표기 규칙)의 secret 동작은 그대로 둔다.
 */
function requireTeamSecret_(params) {
  var secret = getSecret_();
  if (!secret) throw apiErr_('unauthorized', '팀 요청은 API_SECRET 이 설정되어 있어야 합니다.');
  if (!safeEqual_(String((params && params.secret) || ''), secret)) {
    throw apiErr_('unauthorized', 'secret 이 일치하지 않습니다.');
  }
}

function teamScriptProps_() {
  return PropertiesService.getScriptProperties();
}

function teamNormTime_(v) {
  var s = str_(v);
  if (!s) return '';
  var m = TEAM_CLASS_TIME_RE.exec(s);
  if (!m) throw apiErr_('bad_request', '수업 시간은 HH:MM 형식이어야 합니다.');
  return ('0' + m[1]).slice(-2) + ':' + m[2];
}

/* ── 팀별 시작 구역 (v1.13.0) ──
 * zones = { enabled: boolean, count: 1..8, labels: { "1": "로잉" }, assign: ["1", "2", ""] }
 *   · assign 은 저장되는 teams 와 같은 순서 · 값은 '1'..'8' 또는 '' · 중복 없음 · 팀 수에 맞춰 길이를 맞춘다
 *   · labels 는 count 안의 구역만 · 기본 숫자와 같으면 저장하지 않는다 · 12자 이하 · 전화번호 거절 */
function teamCleanZoneLabel_(raw) {
  var s = cleanText_(raw);
  if (!s) return '';
  s = s.replace(/[<>&\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  return s;
}

function teamZoneId_(v) {
  var s = String(v == null ? '' : v).replace(/^\s+|\s+$/g, '');
  return /^[1-8]$/.test(s) ? s : '';
}

/** save_team 입력의 zones 검증 — 잘못되면 bad_request · 없으면/아무 설정도 없으면 null */
function teamParseZones_(raw, teamCount) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw apiErr_('bad_request', '시작 구역 형식이 올바르지 않습니다.');
  var count = Number(raw.count);
  if (!isFinite(count) || Math.floor(count) !== count || count < 1 || count > TEAM_ZONE_MAX) {
    throw apiErr_('bad_request', '시작 구역은 1개부터 ' + TEAM_ZONE_MAX + '개까지 정할 수 있어요.');
  }
  if (raw.enabled != null && typeof raw.enabled !== 'boolean') throw apiErr_('bad_request', '시작 구역 설정이 올바르지 않습니다.');
  var labels = {};
  var labelsRaw = raw.labels == null ? {} : raw.labels;
  if (typeof labelsRaw !== 'object' || Array.isArray(labelsRaw)) throw apiErr_('bad_request', '구역 이름 형식이 올바르지 않습니다.');
  var lk = Object.keys(labelsRaw);
  for (var i = 0; i < lk.length; i++) {
    var rawKey = String(lk[i]).replace(/^\s+|\s+$/g, '');
    var id = teamZoneId_(rawKey);
    if (!id) {
      if (/^\d+$/.test(rawKey)) continue; // 범위 밖 구역 번호 이름은 버린다
      throw apiErr_('bad_request', '구역 번호가 올바르지 않습니다.');
    }
    if (Number(id) > count) continue;
    if (typeof labelsRaw[lk[i]] !== 'string') throw apiErr_('bad_request', '구역 이름은 문자열이어야 합니다.');
    var s = teamCleanZoneLabel_(labelsRaw[lk[i]]);
    if (!s || s === id) continue;
    if (teamLooksLikePhone_(s)) throw apiErr_('bad_request', '전화번호처럼 숫자가 7자리 이상인 값은 구역 이름으로 저장할 수 없어요.');
    if (Array.from(s).length > TEAM_ZONE_LABEL_MAX) throw apiErr_('bad_request', '구역 이름은 ' + TEAM_ZONE_LABEL_MAX + '자 이하로 입력해 주세요.');
    labels[id] = s;
  }
  var assignRaw = raw.assign == null ? [] : raw.assign;
  if (!Array.isArray(assignRaw)) throw apiErr_('bad_request', '팀별 시작 구역 형식이 올바르지 않습니다.');
  var assign = [];
  var total = typeof teamCount === 'number' && teamCount >= 0 ? teamCount : 0;
  for (var t = 0; t < total; t++) {
    var v = t < assignRaw.length ? teamZoneId_(assignRaw[t]) : '';
    if (v && Number(v) <= count) assign.push(v); else assign.push('');
  }
  var any = false;
  for (var a = 0; a < assign.length; a++) { if (assign[a]) { any = true; break; } }
  if (raw.enabled !== true && !any && !Object.keys(labels).length) return null;
  return { enabled: raw.enabled === true, count: count, labels: labels, assign: assign };
}

/** 저장된 슬롯의 zones 정리 — 관대하게(깨졌으면 null) */
function teamNormalizeStoredZones_(raw, teamCount) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  var count = Number(raw.count);
  if (!isFinite(count) || Math.floor(count) !== count || count < 1 || count > TEAM_ZONE_MAX) return null;
  var labels = {};
  if (raw.labels && typeof raw.labels === 'object' && !Array.isArray(raw.labels)) {
    var lk = Object.keys(raw.labels);
    for (var i = 0; i < lk.length; i++) {
      var id = teamZoneId_(lk[i]);
      if (!id || Number(id) > count) continue;
      var s = teamCleanZoneLabel_(raw.labels[lk[i]]);
      if (s && s !== id && Array.from(s).length <= TEAM_ZONE_LABEL_MAX && !teamLooksLikePhone_(s)) labels[id] = s;
    }
  }
  var arr = Array.isArray(raw.assign) ? raw.assign : [];
  var total = typeof teamCount === 'number' && teamCount >= 0 ? teamCount : arr.length;
  var assign = [];
  for (var t = 0; t < total; t++) {
    var v = t < arr.length ? teamZoneId_(arr[t]) : '';
    if (v && Number(v) <= count) assign.push(v); else assign.push('');
  }
  var any = false;
  for (var a = 0; a < assign.length; a++) { if (assign[a]) { any = true; break; } }
  if (raw.enabled !== true && !any && !Object.keys(labels).length) return null;
  return { enabled: raw.enabled === true, count: count, labels: labels, assign: assign };
}

/** 저장된 슬롯의 공통 필드(teamSize · teams · 이름)를 검증·정리한다. 형식이 깨져 있으면 null. */
function teamCleanFields_(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  var teamSize = Number(raw.teamSize);
  if (!isFinite(teamSize) || Math.floor(teamSize) !== teamSize || TEAM_SIZES.indexOf(teamSize) < 0) return null;
  if (!Array.isArray(raw.teams) || !raw.teams.length) return null;
  var teams = [];
  var total = 0;
  for (var i = 0; i < raw.teams.length; i++) {
    var t = raw.teams[i];
    if (!Array.isArray(t) || !t.length) return null;
    var names = [];
    for (var j = 0; j < t.length; j++) {
      var s = cleanText_(t[j]);
      if (!s) return null;
      names.push(Array.from(s).slice(0, TEAM_NAME_MAX).join(''));
      total++;
    }
    teams.push(names);
  }
  if (!total || total > TEAM_MAX_MEMBERS) return null;
  var ver = Number(raw.version);
  if (!isFinite(ver) || Math.floor(ver) !== ver || ver < 0) ver = 0;
  return { teamSize: teamSize, teams: teams, version: ver };
}

/** 'YYYY-MM-DD'(KST) + 'HH:MM' 수업 시작 epoch ms. 형식이 틀리면 NaN. */
function teamSlotStartMs_(classDate, classTime) {
  var ct = String(classTime || '').trim();
  var m = TEAM_CLASS_TIME_RE.exec(ct);
  var cd = String(classDate || '').trim();
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(cd)) return NaN;
  var p = cd.split('-').map(Number);
  var day = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  if (day.getUTCFullYear() !== p[0] || day.getUTCMonth() !== p[1] - 1 || day.getUTCDate() !== p[2]) return NaN;
  return day.getTime() + (Number(m[1]) * 60 + Number(m[2])) * 60000 - 9 * 3600 * 1000;
}

/** 슬롯 키 — KST "YYYY-MM-DD HH:mm". */
function teamSlotKey_(classDate, classTime) {
  return String(classDate) + ' ' + String(classTime);
}

function teamEmptyStore_() {
  return { slots: {} };
}

function teamRosterOf_(teams) {
  var out = [];
  for (var i = 0; i < teams.length; i++) {
    for (var j = 0; j < teams[i].length; j++) out.push(teams[i][j]);
  }
  return out;
}

/** 응답용 슬롯 — 저장본에는 없는 roster 를 teams 에서 그때그때 다시 만든 사본 (M5 · 하위호환 응답 모양 유지). */
function teamSlotWithRoster_(slot) {
  if (!slot || typeof slot !== 'object') return slot;
  var copy = {};
  Object.keys(slot).forEach(function (k) { copy[k] = slot[k]; });
  copy.roster = teamRosterOf_(slot.teams || []);
  return copy;
}

function teamSlotsWithRoster_(slots) {
  var out = {};
  Object.keys(slots || {}).forEach(function (k) { out[k] = teamSlotWithRoster_(slots[k]); });
  return out;
}

/** UTF-8 바이트 수 (문자열 그대로) — Properties 9KB 상한 검사용, Apps Script 어느 런타임에서도 동작 */
function teamUtf8Bytes_(s) {
  var str = String(s == null ? '' : s);
  var n = 0;
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

/** 저장된 슬롯 1개(hh:mm 슬롯)를 검증·정리한다. 형식이 깨져 있으면 null. */
function teamNormalizeSlot_(raw) {
  var base = teamCleanFields_(raw);
  if (!base) return null;
  var classTime = '';
  try { classTime = teamNormTime_(raw.classTime); } catch (e) { classTime = ''; }
  var classDate = str_(raw.classDate) || str_(raw.date);
  classDate = classDate.slice(0, 10);
  var start = teamSlotStartMs_(classDate, classTime);
  if (!classTime || !isFinite(start)) return null;
  var out = {
    classDate: classDate,
    classTime: classTime,
    teamSize: base.teamSize,
    teams: base.teams,
    updatedAt: str_(raw.updatedAt),
    updatedBy: cleanText_(raw.updatedBy).slice(0, TEAM_UPDATED_BY_MAX),
    showFrom: new Date(start - TEAM_SHOW_BEFORE_MS).toISOString(),
    expiresAt: new Date(start + TEAM_SLOT_DURATION_MS).toISOString(),
    version: base.version
  };
  var zones = teamNormalizeStoredZones_(raw.zones, base.teams.length);
  if (zones) out.zones = zones;
  return out;
}

/** 레거시 단일 today_team 객체(슬롯 없음)를 슬롯 1개로 변환한다. 형식이 깨져 있으면 null. */
function teamNormalizeLegacy_(raw) {
  var base = teamCleanFields_(raw);
  if (!base) return null;
  var classTime = '';
  try { classTime = teamNormTime_(raw.classTime); } catch (e) { classTime = ''; }
  var updatedAt = str_(raw.updatedAt);
  var updatedMs = Date.parse(updatedAt);
  var classDate = str_(raw.date).slice(0, 10);
  var start = teamSlotStartMs_(classDate, classTime);
  var showMs = NaN;
  var expMs = NaN;
  if (classTime && isFinite(start)) {
    showMs = start - TEAM_SHOW_BEFORE_MS;
    expMs = start + TEAM_SLOT_DURATION_MS;
    if (isFinite(updatedMs) && updatedMs < showMs) showMs = updatedMs; // 구버전처럼 저장 즉시 표시
  } else if (isFinite(updatedMs)) {
    showMs = updatedMs;
    expMs = updatedMs + TEAM_EXPIRY_MS; // 슬롯 없는 레거시: updatedAt + 90분
  } else {
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(classDate) && isFinite(updatedMs)) {
    classDate = Utilities.formatDate(new Date(updatedMs), TIME_ZONE, 'yyyy-MM-dd');
  }
  return {
    classDate: classDate,
    classTime: classTime,
    teamSize: base.teamSize,
    teams: base.teams,
    updatedAt: updatedAt,
    updatedBy: cleanText_(raw.updatedBy).slice(0, TEAM_UPDATED_BY_MAX),
    showFrom: new Date(showMs).toISOString(),
    expiresAt: new Date(expMs).toISOString(),
    version: base.version,
    legacy: true
  };
}

/** today_team JSON 문자열 → { slots: { key: slot } }. 레거시 단일 레코드도 slots 1개로 취급한다. */
function teamStoreFromRaw_(raw) {
  var store = teamEmptyStore_();
  if (!raw) return store;
  var obj;
  try { obj = JSON.parse(raw); } catch (e) { return store; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return store;
  if (obj.slots && typeof obj.slots === 'object' && !Array.isArray(obj.slots)) {
    var keys = Object.keys(obj.slots);
    for (var i = 0; i < keys.length; i++) {
      var s = teamNormalizeSlot_(obj.slots[keys[i]]);
      if (s) store.slots[teamSlotKey_(s.classDate, s.classTime)] = s;
    }
    return store;
  }
  var legacy = teamNormalizeLegacy_(obj);
  if (legacy) {
    var kd = legacy.classDate || '0000-00-00';
    var kt = legacy.classTime || '00:00';
    store.slots[teamSlotKey_(kd, kt)] = legacy;
  }
  return store;
}

/** PropertiesService 스크립트 속성 today_team 을 읽어 { slots } 로 돌려준다. 없거나 깨졌으면 빈 저장소. */
function teamReadStore_() {
  var raw = '';
  try { raw = String(teamScriptProps_().getProperty(TEAM_PROP_KEY) || ''); } catch (e) { raw = ''; }
  return teamStoreFromRaw_(raw);
}

/** 만료된 오래된 슬롯은 정리하되, 오늘(KST) 수업 슬롯은 끝난 뒤에도 남겨 코치가 이전 수업을 다시 열 수 있게 한다.
 *  (Properties 9KB 상한 보호 — 지난 날짜의 만료 슬롯은 뺀다. TV 활성/다음 슬롯 판정은 expiresAt > now 로 따로 한다.) */
function teamPruneSlots_(slots, nowMs) {
  var out = {};
  var keys = Object.keys(slots || {});
  var today = Utilities.formatDate(new Date(nowMs), TIME_ZONE, 'yyyy-MM-dd');
  for (var i = 0; i < keys.length; i++) {
    var s = slots[keys[i]];
    var exp = s ? Date.parse(s.expiresAt) : NaN;
    if (!isFinite(exp)) continue;
    if (exp > nowMs || String(s.classDate || '').slice(0, 10) === today) out[keys[i]] = s;
  }
  return out;
}

/** 지금 시각 기준 활성 슬롯 — expiresAt > now 인 저장 슬롯 중 가장 빠른(오름차순 첫 번째) 수업. 없으면 null.
 *  v1.11.0: '10분 전 열림' 제한을 없앴다 — 14:00 에 18:30·19:30 을 저장해도 18:30 팀이 바로 TV 에 뜨고, 19:20 만료 시 19:30 으로 바뀐다. */
function teamActiveSlot_(slots, nowMs) {
  var keys = Object.keys(slots || {});
  var active = null;
  var bestExp = Infinity;
  var bestShow = Infinity;
  for (var i = 0; i < keys.length; i++) {
    var s = slots[keys[i]];
    var exp = s ? Date.parse(s.expiresAt) : NaN;
    var show = s ? Date.parse(s.showFrom) : NaN;
    if (!isFinite(exp) || !(exp > nowMs)) continue;
    if (exp < bestExp || (exp === bestExp && isFinite(show) && show < bestShow)) {
      active = s; bestExp = exp; bestShow = isFinite(show) ? show : Infinity;
    }
  }
  return active;
}

/** 지금 저장돼 있는 활성 슬롯(없으면 null) — readTeamRecord_ 호환. */
function readTeamRecord_() {
  var now = Date.now();
  var store = teamReadStore_();
  return teamActiveSlot_(teamPruneSlots_(store.slots, now), now);
}

/** GET ?mode=team — 활성 슬롯(만료 전 가장 이른 수업 즉시 · team) + 만료 전 슬롯 전체(slots) + 다음 슬롯 안내(nextSlot · 이름 없음) + pairs.
 *  L1: params.forTv === '1' (TV 읽기 전용 폴링) 이면 팀기록 시트를 읽지 않고 pairs 를 생략한다 (빈 배열).
 *  응답의 각 슬롯에는 저장분에 없는 roster 를 teams 에서 파생해 꿑어 준다 (M5 · 저장 시에는 넣지 않는다). */
function teamGet_(params) {
  var now = Date.now();
  var store = teamReadStore_();
  var kept = teamPruneSlots_(store.slots, now);
  var live = {};
  Object.keys(kept).forEach(function (k) {
    if (Date.parse(kept[k].expiresAt) > now) live[k] = kept[k];
  });
  var keys = Object.keys(live);
  keys.sort(function (ka, kb) {
    var ea = Date.parse(live[ka].expiresAt), eb = Date.parse(live[kb].expiresAt);
    if (ea !== eb) return ea - eb;
    return ka < kb ? -1 : (ka > kb ? 1 : 0);
  });
  var active = keys.length ? live[keys[0]] : null;
  var next = keys.length > 1 ? live[keys[1]] : null;
  var nextSlot = null;
  if (next) {
    var members = 0;
    for (var t = 0; t < next.teams.length; t++) members += next.teams[t].length;
    nextSlot = {
      classDate: next.classDate,
      classTime: next.classTime,
      showFrom: next.showFrom,
      expiresAt: next.expiresAt,
      teamCount: next.teams.length,
      memberCount: members
    };
  }
  var forTv = String((params && params.forTv) || '') === '1' || String((params && params.forTv) || '').toLowerCase() === 'true';
  var outSlots = {};
  Object.keys(kept).forEach(function (k) { outSlots[k] = kept[k]; });
  // 코치가 과거 수업 슬롯을 열 때: 슬롯 저장소에 없으면 팀기록 시트에서 그 (날짜, 시간)을 복원한다.
  if (!forTv && params && params.slotDate && params.slotTime) {
    var hd = str_(params.slotDate).slice(0, 10);
    var ht = teamNormTime_(params.slotTime);
    var hkey = teamSlotKey_(hd, ht);
    if (hd && ht && !hasOwnKey_(outSlots, hkey)) {
      var fromHist = teamHistorySlot_(hd, ht);
      if (fromHist) outSlots[hkey] = fromHist;
    }
  }
  return {
    ok: true,
    mode: 'team',
    exists: keys.length > 0,
    team: active ? teamSlotWithRoster_(active) : null,
    expired: !active,
    expiresAt: active ? active.expiresAt : null,
    slots: teamSlotsWithRoster_(outSlots),
    nextSlot: nextSlot,
    pairs: forTv ? [] : teamPairs_(now)
  };
}

/** 팀기록 시트의 (date, classTime) 행들로 슬롯 레코드를 복원한다 (과거 수업 슬롯 조회용 · 없으면 null). */
function teamHistorySlot_(date, classTime) {
  var sh;
  try { sh = teamHistorySheet_(false); } catch (e) { return null; }
  if (!sh) return null;
  var lastRow = 0;
  try { lastRow = sh.getLastRow(); } catch (e) { return null; }
  if (lastRow < 2) return null;
  var vals;
  try { vals = sh.getRange(2, 1, lastRow - 1, TEAM_HISTORY_HEADER.length).getValues(); } catch (e) { return null; }
  var byIdx = {};
  var order = [];
  var teamSize = 0, updatedAt = '', updatedBy = '', version = 0;
  for (var r = 0; r < vals.length; r++) {
    var row = vals[r] || [];
    if (!teamHistoryRowMatches_(row, date, classTime)) continue;
    var idx = Number(row[2]);
    if (!isFinite(idx) || idx < 1) idx = order.length + 1;
    var members = teamHistoryMembers_(row[4]);
    if (!members.length) continue;
    var slotIdx = Math.floor(idx);
    if (!byIdx[slotIdx]) { byIdx[slotIdx] = members; order.push(slotIdx); }
    if (!teamSize) teamSize = Number(row[5]) || 0;
    if (!updatedAt) updatedAt = row[6] instanceof Date ? new Date(row[6].getTime()).toISOString() : str_(row[6]);
    if (!updatedBy) updatedBy = str_(row[7]);
    if (!version) version = Number(row[8]) || 0;
  }
  order.sort(function (a, b) { return a - b; });
  var teams = [];
  for (var i = 0; i < order.length; i++) teams.push(byIdx[order[i]]);
  if (!teams.length) return null;
  if (TEAM_SIZES.indexOf(teamSize) < 0) teamSize = 3;
  var start = teamSlotStartMs_(date, classTime);
  if (!isFinite(start)) return null;
  return {
    classDate: date, classTime: classTime, teamSize: teamSize, teams: teams,
    updatedAt: updatedAt || new Date(start).toISOString(), updatedBy: updatedBy || 'team',
    showFrom: new Date(start - TEAM_SHOW_BEFORE_MS).toISOString(),
    expiresAt: new Date(start + TEAM_SLOT_DURATION_MS).toISOString(),
    version: version || 0, history: true
  };
}

/* ───────────────────────── 팀기록 탭 (v1.11.0) ───────────────────────── */

/** '팀기록' 탭 — create=false 면 없을 때 null (GET 집계는 시트를 만들지 않는다). */
function teamHistorySheet_(create) {
  var ss = activeSpreadsheetOrThrow_();
  var sh = ss.getSheetByName(TEAM_HISTORY_TAB_NAME);
  if (!sh) {
    if (!create) return null;
    sh = ss.insertSheet(TEAM_HISTORY_TAB_NAME);
  }
  if (create) {
    var first = '';
    try { first = str_(sh.getRange(1, 1).getValue()); } catch (e) { first = ''; }
    if (!first) {
      try { sh.getRange(1, 1, 1, TEAM_HISTORY_HEADER.length).setValues([TEAM_HISTORY_HEADER]); } catch (e) {}
    }
  }
  return sh;
}

/** 팀 표시 이름 — TEAM A · TEAM B … TEAM Z · TEAM AA */
function teamHistoryName_(i) {
  var s = '', n = i;
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return 'TEAM ' + s;
}

/** 시트에서 읽은 classTime 셀(Date · HH:MM 문자열 · 소수 시각)을 HH:MM 로 정규화. 없으면 ''. */
function teamHistoryTime_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TIME_ZONE, 'HH:mm');
  var s = str_(v);
  var m = /^(\d{1,2}):(\d{2})/.exec(s);
  if (m) return ('0' + m[1]).slice(-2) + ':' + m[2];
  if (typeof v === 'number' && v >= 0 && v < 1) {
    var mins = Math.round(v * 24 * 60);
    return ('0' + Math.floor(mins / 60)).slice(-2) + ':' + ('0' + (mins % 60)).slice(-2);
  }
  return '';
}

/** members 셀을 이름 배열로 — 쉼표가 있으면 쉼표 구분(이름 안의 공백 예: '민수 A' 보존), 없으면 공백 구분. */
function teamHistoryMembers_(v) {
  var s = str_(v);
  if (!s) return [];
  var parts = s.indexOf(',') >= 0 ? s.split(',') : s.split(/\s+/);
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var name = cleanText_(parts[i]);
    if (name) out.push(name);
  }
  return out;
}

function teamHistoryRowBlank_(row) {
  for (var i = 0; i < TEAM_HISTORY_HEADER.length; i++) {
    if (str_(row[i])) return false;
  }
  return true;
}

function teamHistoryRowMatches_(row, date, classTime) {
  return dateOnly_(row[0]) === date && teamHistoryTime_(row[1]) === classTime;
}

function teamHistoryEnsureRows_(sh, need) {
  var maxRows = sh.getMaxRows();
  if (need + 1 > maxRows) {
    try { sh.insertRowsAfter(maxRows, need + 1 - maxRows); } catch (e) {}
  }
}

/** 팀기록 행 하나를 서식 '@' (텍스트) 로 쓰기 */
function teamHistoryWriteRow_(sh, rowNo, width, values) {
  var range = sh.getRange(rowNo, 1, 1, width);
  try { range.setNumberFormat('@'); } catch (e) {}
  range.setValues([values]);
}

/** 팀기록 행 묶음을 한 번의 배치 쓰기로 쓴다 (서식 '@' 텍스트) */
function teamHistoryWriteRows_(sh, startRow, rows) {
  if (!rows || !rows.length) return;
  var width = TEAM_HISTORY_HEADER.length;
  var range = sh.getRange(startRow, 1, rows.length, width);
  try { range.setNumberFormat('@'); } catch (e) {}
  range.setValues(rows);
}

/**
 * 같은 (classDate, classTime) 의 팀기록 행만 제자리에서 바꾼다 (L5 — v1.14.0).
 *  · 시트 전체를 다시 쓰거나 다른 행을 옮기지 않는다 — 다른 날짜·시간대 행은 위치까지 그대로라 J열 이후 메모가 어긋나지 않는다.
 *  · 읽기도 A·B 두 열만, 쓰기도 우리 9열(A~I)만 건드린다.
 *  · ① 매칭된 기존 행 수만큼은 그 자리에 새 행을 덮어쓴다 (연속된 구간은 한 번의 배치 쓰기)
 *    ② 새 행이 더 많으면 시트 마지막 행 뒤에 이어 붙인다 (기존 행을 밀지 않는다)
 *    ③ 기존 매칭 행이 더 많으면 남는 매칭 행의 우리 9열만 비운다 (다른 열 메모는 보존)
 */
function teamHistoryReplace_(date, classTime, teams, teamSize, updatedAt, updatedBy, version) {
  var sh = teamHistorySheet_(true);
  var width = TEAM_HISTORY_HEADER.length;
  var lastRow = sh.getLastRow();
  var matchRows = [];
  if (lastRow >= 2) {
    var keys = sh.getRange(2, 1, lastRow - 1, 2).getValues();
    for (var r = 0; r < keys.length; r++) {
      var row = keys[r] || [];
      if (!str_(row[0]) && !str_(row[1])) continue;
      if (teamHistoryRowMatches_(row, date, classTime)) matchRows.push(r + 2);
    }
  }
  var fresh = [];
  for (var i = 0; i < teams.length; i++) {
    fresh.push([
      date, classTime, i + 1, teamHistoryName_(i),
      teams[i].join(', '), teamSize, updatedAt, updatedBy, version
    ]);
  }
  // ① 매칭된 기존 행을 연속 구간별로 한 번에 덮어쓴다
  var used = 0;
  var idx = 0;
  while (idx < matchRows.length && used < fresh.length) {
    var runStart = idx;
    while (idx + 1 < matchRows.length && matchRows[idx + 1] === matchRows[idx] + 1 && (used + (idx - runStart + 1)) < fresh.length) idx++;
    var runLen = idx - runStart + 1;
    teamHistoryWriteRows_(sh, matchRows[runStart], fresh.slice(used, used + runLen));
    used += runLen;
    idx++;
  }
  // ② 남는 새 행은 시트 끝에 덧붙인다
  if (used < fresh.length) {
    var extra = fresh.slice(used);
    var startRow = Math.max(sh.getLastRow(), 1) + 1;
    teamHistoryEnsureRows_(sh, startRow + extra.length - 2);
    teamHistoryWriteRows_(sh, startRow, extra);
  }
  // ③ 남는 매칭 행은 우리 열만 비운다 (다른 열 메모는 그대로)
  for (var k = used; k < matchRows.length; k++) {
    sh.getRange(matchRows[k], 1, 1, width).clearContent();
  }
}

/** 같은 (classDate, classTime) 의 팀기록 행만 빈칸으로 지운다 (다른 날짜·시간대 행은 건드리지 않는다 · deleteSlot:true). */
function teamHistoryDelete_(date, classTime) {
  var sh = teamHistorySheet_(false);
  if (!sh) return;
  var width = TEAM_HISTORY_HEADER.length;
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return;
  var vals = sh.getRange(2, 1, lastRow - 1, width).getValues();
  for (var r = 0; r < vals.length; r++) {
    if (teamHistoryRowMatches_(vals[r] || [], date, classTime)) sh.getRange(2 + r, 1, 1, width).clearContent();
  }
}

/**
 * 최근 56일(8주) `팀기록` 에서 같은 (classDate, classTime, teamIndex) 에 함께 있던 두 사람의 동반 횟수.
 * 동명이인 접미사(민수 A · 민수 B)는 제외 · count >= 2 인 쌍만 { a, b, count } 내림차순 최대 100쌍.
 */
function teamPairs_(nowMs) {
  var out = [];
  var sh;
  try { sh = teamHistorySheet_(false); } catch (e) { return out; }
  if (!sh) return out;
  var lastRow = 0;
  try { lastRow = sh.getLastRow(); } catch (e) { return out; }
  if (lastRow < 2) return out;
  var vals;
  try { vals = sh.getRange(2, 1, lastRow - 1, TEAM_HISTORY_HEADER.length).getValues(); } catch (e) { return out; }
  var now = typeof nowMs === 'number' ? nowMs : Date.now();
  var cutoff = Utilities.formatDate(new Date(now - TEAM_PAIRS_DAYS * 86400000), TIME_ZONE, 'yyyy-MM-dd');
  var groups = {};
  for (var r = 0; r < vals.length; r++) {
    var row = vals[r] || [];
    var d = dateOnly_(row[0]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < cutoff) continue;
    var t = teamHistoryTime_(row[1]);
    if (!t) continue;
    var members = teamHistoryMembers_(row[4]);
    if (members.length < 2) continue;
    var key = d + '|' + t + '|' + str_(row[2]);
    if (!groups[key]) groups[key] = [];
    for (var m = 0; m < members.length; m++) {
      var name = members[m];
      if (TEAM_DUPE_SUFFIX_RE.test(name)) continue;
      if (groups[key].indexOf(name) < 0) groups[key].push(name);
    }
  }
  var counts = {};
  var pairKeys = [];
  var keys = Object.keys(groups);
  for (var g = 0; g < keys.length; g++) {
    var list = groups[keys[g]];
    for (var i = 0; i < list.length; i++) {
      for (var j = i + 1; j < list.length; j++) {
        var a = list[i], b = list[j];
        if (a === b) continue;
        if (b < a) { var tmp = a; a = b; b = tmp; }
        var pk = a + '\u0001' + b;
        if (!hasOwnKey_(counts, pk)) { counts[pk] = 0; pairKeys.push(pk); }
        counts[pk] += 1;
      }
    }
  }
  for (var k = 0; k < pairKeys.length; k++) {
    var pk2 = pairKeys[k];
    if (counts[pk2] < TEAM_PAIRS_MIN) continue;
    var ab = pk2.split('\u0001');
    out.push({ a: ab[0], b: ab[1], count: counts[pk2] });
  }
  out.sort(function (x, y) {
    if (y.count !== x.count) return y.count - x.count;
    if (x.a !== y.a) return x.a < y.a ? -1 : 1;
    return x.b < y.b ? -1 : (x.b > y.b ? 1 : 0);
  });
  return out.slice(0, TEAM_PAIRS_MAX);
}

/** 같은 이름이 2명 이상인 이름 목록 (trim 후 정확히 같은 문자열). */
function teamDuplicateNames_(teams) {
  var counts = {};
  var order = [];
  for (var i = 0; i < teams.length; i++) {
    for (var j = 0; j < teams[i].length; j++) {
      var s = cleanText_(teams[i][j]);
      if (!s) continue;
      if (!hasOwnKey_(counts, s)) { counts[s] = 0; order.push(s); }
      counts[s] += 1;
    }
  }
  var out = [];
  for (var k = 0; k < order.length; k++) { if (counts[order[k]] >= 2) out.push(order[k]); }
  return out;
}

/** 이름에 숫자가 7자리 이상 들어가면(전화번호 010-1234-5678 · 01012345678 등) true. 구분 기호는 빼고 센다. */
function teamLooksLikePhone_(value) {
  var digits = String(value == null ? '' : value).replace(/[^0-9]/g, '');
  return digits.length >= TEAM_PHONE_DIGITS_MIN;
}

/** POST action=save_team — 지정한 (date, classTime) 슬롯 1개만 저장한다 (다른 시간대 슬롯은 유지 · 만료 슬롯 정리 · 슬롯별 version). */
function saveTeam_(body) {
  body = body || {};
  if (body.deleteSlot === true || body.deleteSlot === 'true') return deleteTeamSlot_(body);
  var teamSize = Number(body.teamSize);
  if (!isFinite(teamSize) || Math.floor(teamSize) !== teamSize || TEAM_SIZES.indexOf(teamSize) < 0) {
    throw apiErr_('bad_request', '팀 크기는 2인조, 3인조, 4인조 중 하나여야 합니다.');
  }
  if (!Array.isArray(body.teams) || !body.teams.length) throw apiErr_('bad_request', '팀 목록이 비어 있습니다.');
  if (body.teams.length > TEAM_MAX_TEAMS) throw apiErr_('bad_request', '팀이 너무 많습니다.');
  var teams = [];
  var total = 0;
  for (var i = 0; i < body.teams.length; i++) {
    var rawTeam = body.teams[i];
    if (!Array.isArray(rawTeam) || !rawTeam.length) throw apiErr_('bad_request', (i + 1) + '번째 팀이 비어 있습니다.');
    if (rawTeam.length > TEAM_MAX_TEAM_MEMBERS) throw apiErr_('bad_request', (i + 1) + '번째 팀 인원이 너무 많습니다.');
    var names = [];
    for (var j = 0; j < rawTeam.length; j++) {
      if (typeof rawTeam[j] !== 'string') throw apiErr_('bad_request', '이름은 문자열이어야 합니다.');
      var s = cleanText_(rawTeam[j]);
      if (!s) throw apiErr_('bad_request', '빈 이름은 저장할 수 없습니다.');
      if (Array.from(s).length > TEAM_NAME_MAX) throw apiErr_('bad_request', '이름은 ' + TEAM_NAME_MAX + '자 이하로 입력해 주세요.');
      if (teamLooksLikePhone_(s)) throw apiErr_('bad_request', '전화번호처럼 숫자가 7자리 이상인 값은 이름으로 저장할 수 없어요. 이름만 입력해 주세요.');
      names.push(s);
      total++;
    }
    teams.push(names);
  }
  if (total > TEAM_MAX_MEMBERS) throw apiErr_('bad_request', '전체 인원이 너무 많습니다.');

  var classTime = teamNormTime_(body.classTime);
  if (!classTime) throw apiErr_('bad_request', '수업 시간을 선택해 주세요.');
  var rawDate = (body.date !== undefined && body.date !== null && body.date !== '') ? body.date : body.classDate;
  var date = str_(rawDate) ? validDateOrThrow_(rawDate) : kstToday_();
  var start = teamSlotStartMs_(date, classTime);
  if (!isFinite(start)) throw apiErr_('bad_request', '수업 시간은 HH:MM 형식이어야 합니다.');
  var reqVer = 0;
  if (body.version !== undefined && body.version !== null && body.version !== '') {
    reqVer = Number(body.version);
    if (!isFinite(reqVer) || Math.floor(reqVer) !== reqVer || reqVer < 0) {
      throw apiErr_('bad_request', 'version 형식이 올바르지 않습니다.');
    }
  }
  var updatedBy = clean_optional_(body.updatedBy, TEAM_UPDATED_BY_MAX) || 'team';
  var zones = teamParseZones_(body.zones, teams.length);
  var duplicates = teamDuplicateNames_(teams);
  var key = teamSlotKey_(date, classTime);

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) throw apiErr_('busy', '저장소가 바쁩니다. 잠시 후 다시 시도해 주세요.');
  try {
    var now = Date.now();
    var store = teamReadStore_();
    var slots = teamPruneSlots_(store.slots, now);
    var cur = hasOwnKey_(slots, key) ? slots[key] : null;
    var currentVer = cur ? cur.version : 0;
    // 마지막 반영 승리(last-write-wins): PC·폰 동시 편집에서 409 로 막지 않고 나중 저장이 이긴다.
    var rec = {
      classDate: date,
      classTime: classTime,
      teamSize: teamSize,
      teams: teams,
      updatedAt: new Date(now).toISOString(),
      updatedBy: updatedBy,
      showFrom: new Date(start - TEAM_SHOW_BEFORE_MS).toISOString(),
      expiresAt: new Date(start + TEAM_SLOT_DURATION_MS).toISOString(),
      version: currentVer + 1
    };
    if (zones) rec.zones = zones; // v1.13.0 — 팀별 시작 구역 (설정이 있을 때만 저장)
    var expMs = Date.parse(rec.expiresAt);
    var expired = !(expMs > now);
    // 오늘(KST) 슬롯은 끝난 뒤에도 저장해 코치가 이전 수업을 다시 열 수 있게 한다. 지난 날짜의 만료 슬롯은 저장하지 않는다.
    var todayK = Utilities.formatDate(new Date(now), TIME_ZONE, 'yyyy-MM-dd');
    if (!expired || date === todayK) slots[key] = rec;
    // M5: 슬롯에 teams 와 중복이던 roster 는 저장하지 않는다 (응답에서만 teams 로 파생). Properties 9KB 상한 전에 크기를 검사한다.
    var payload = JSON.stringify({ slots: slots });
    var payloadBytes = teamUtf8Bytes_(payload);
    if (payloadBytes > TEAM_PROP_MAX_BYTES) {
      throw apiErr_('too_large', '팀 저장 공간이 거의 찼어요 (' + payloadBytes + '바이트 / 9KB 상한). 지난 시간대 저장분을 삭제한 뒤 다시 시도해 주세요.');
    }
    teamScriptProps_().setProperty(TEAM_PROP_KEY, payload);
    var warnings = [];
    try {
      teamHistoryReplace_(date, classTime, teams, teamSize, rec.updatedAt, updatedBy, rec.version);
    } catch (e) {
      warnings.push('팀기록 저장 실패: ' + String((e && e.message) || e));
    }
    return { ok: true, mode: 'team', created: !cur, team: teamSlotWithRoster_(rec), expired: expired, expiresAt: rec.expiresAt, duplicates: duplicates, slots: teamSlotsWithRoster_(slots), warnings: warnings, pairs: teamPairs_(now) };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/** POST action=delete_team_slot — 지정한 (date, classTime) 슬롯 1개만 삭제한다 (다른 시간대 유지 · 만료 슬롯 정리). */
function deleteTeamSlot_(body) {
  body = body || {};
  var classTime = teamNormTime_(body.classTime);
  if (!classTime) throw apiErr_('bad_request', '수업 시간을 선택해 주세요.');
  var rawDate = (body.date !== undefined && body.date !== null && body.date !== '') ? body.date : body.classDate;
  var date = str_(rawDate) ? validDateOrThrow_(rawDate) : kstToday_();
  var key = teamSlotKey_(date, classTime);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) throw apiErr_('busy', '저장소가 바쁩니다. 잠시 후 다시 시도해 주세요.');
  try {
    var now = Date.now();
    var store = teamReadStore_();
    var slots = teamPruneSlots_(store.slots, now);
    var existed = hasOwnKey_(slots, key);
    delete slots[key];
    teamScriptProps_().setProperty(TEAM_PROP_KEY, JSON.stringify({ slots: slots }));
    var warnings = [];
    try {
      teamHistoryDelete_(date, classTime);
    } catch (e) {
      warnings.push('팀기록 삭제 실패: ' + String((e && e.message) || e));
    }
    var active = teamActiveSlot_(slots, now);
    return { ok: true, mode: 'team', deleted: existed, expired: !active, team: active ? teamSlotWithRoster_(active) : null, expiresAt: active ? active.expiresAt : null, slots: teamSlotsWithRoster_(slots), warnings: warnings, pairs: teamPairs_(now) };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/** POST action=delete_care — soft delete (deletedAt 세팅 · version+1). 되돌리기는 save_care { deletedAt:'' }. */
function deleteCare_(body) {
  body = body || {};
  var id = str_(body.id);
  if (!CARE_ID_RE.test(id)) throw apiErr_('bad_request', '삭제할 기록 id 가 필요합니다.');
  var reqVer = Number(body.version);
  if (body.version === '' || body.version == null || !isFinite(reqVer) || Math.floor(reqVer) !== reqVer) {
    throw apiErr_('bad_request', 'version 이 필요합니다.');
  }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) throw apiErr_('busy', '저장소가 바쁩니다. 잠시 후 다시 시도해 주세요.');
  try {
    var sh = ensureCareSheet_();
    var rows = readCareRows_(sh);
    var hit = null;
    for (var i = 0; i < rows.length; i++) { if (rows[i].id === id) { hit = rows[i]; break; } }
    if (!hit) throw apiErr_('not_found', '기록을 찾을 수 없습니다. 새로고침해 주세요.');
    if (hit.deletedAt) throw apiErr_('not_found', '이미 삭제된 기록입니다. 새로고침해 주세요.');
    if (reqVer !== hit.version) throw apiErr_('conflict', '다른 기기에서 먼저 수정됐어요. 새로고침 후 다시 시도해 주세요.');
    var nowIso = new Date().toISOString();
    hit.deletedAt = nowIso;
    hit.updatedAt = nowIso;
    hit.updatedBy = clean_optional_(body.updatedBy, CARE_UPDATED_BY_MAX) || 'care';
    hit.version = hit.version + 1;
    var info = careHeaderInfo_(sh);
    var existing = sh.getRange(hit.rowNumber, 1, 1, info.width).getValues()[0];
    var cells = careRowArrayForWrite_(info, hit, existing);
    var range = sh.getRange(hit.rowNumber, 1, 1, info.width);
    range.setNumberFormat('@');
    range.setValues([cells]);
    var saved = careRowFromValues_(cells, hit.rowNumber, info.col);
    return { ok: true, mode: 'care', deleted: id, row: carePublicRow_(saved) };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

function wodTabs_() {
  var single = getScriptProp_('WOD_TAB_NAME');
  if (single) return [single];
  var multi = getScriptProp_('WOD_TAB_NAMES');
  if (multi) {
    var parts = multi.split(',');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var name = String(parts[i]).trim();
      if (name) out.push(name);
    }
    if (out.length) return out;
  }
  return WOD_TAB_NAMES.slice();
}

function activeSpreadsheetOrThrow_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw apiErr_('tab_missing', '이 스크립트가 운영 시트에 바인딩되어 있는지 확인해 주세요.');
  return ss;
}

/**
 * 시트 하나에서 그 날짜의 3행 블록을 찾는다.
 * 반환: { hit: {row,col,classType,title,body,notes} | null, holiday: boolean }
 */
function findWodInSheet_(sh, want) {
  var lastRow = sh.getLastRow();
  if (lastRow < 1) return { hit: null, holiday: false };
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var values = sh.getRange(1, 1, lastRow, lastCol).getValues();
  var headerTypes = columnHeaderTypes_(values);
  var holiday = false;

  for (var r = 0; r < values.length; r++) {
    var row = values[r] || [];
    for (var c = 0; c < row.length; c++) {
      var parsed = parseWodDateCell_(row[c]);
      if (!parsed || !wodDateMatches_(parsed, want)) continue;

      var classType = '';
      if (parsed.hasType) {
        classType = normalizeWodClassType_(parsed.classTypeRaw);
      } else {
        classType = headerTypes[c] || '';
      }

      var next1 = values[r + 1] || [];
      var next2 = values[r + 2] || [];
      var title = cellText_(next1[c]).trim();
      var bodyRaw = cellText_(next2[c]);

      if (classType && !isMeaningfulText_(title) && !isMeaningfulText_(bodyRaw) && !/휴강|휴무|휴관/.test(classType)) {
        continue; // 빈 서식 행(3-4월 통합 스케줄 등) — 수업 종류만 있고 제목·본문이 없으면 일정 없음으로 본다
      }

      if (!classType) {
        // '(-)' · '-' = 수업 없는 칸. 아래 부제에 안내(예: '크리스마스 휴강')가 적혀 있을 때만 휴강 항목으로 준다.
        holiday = true;
        if (isMeaningfulText_(title) || isMeaningfulText_(bodyRaw)) {
          return {
            hit: makeWodHit_(r, c, '', isMeaningfulText_(title) ? title : '', isMeaningfulText_(bodyRaw) ? bodyRaw : ''),
            holiday: true,
          };
        }
        continue;
      }

      return { hit: makeWodHit_(r, c, classType, title, bodyRaw), holiday: false };
    }
  }
  return { hit: null, holiday: holiday };
}

/** 스케줄 탭 전체 목록 (wod_all 용). 연도가 없는 'M/D' 날짜는 오늘 기준 가장 가까운 해로 맞춘다. */
function allWodInSheet_(sh, anchor) {
  var lastRow = sh.getLastRow();
  if (lastRow < 1) return [];
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var values = sh.getRange(1, 1, lastRow, lastCol).getValues();
  var headerTypes = columnHeaderTypes_(values);
  var out = [];
  var seen = {};

  for (var r = 0; r < values.length; r++) {
    var row = values[r] || [];
    for (var c = 0; c < row.length; c++) {
      var parsed = parseWodDateCell_(row[c]);
      if (!parsed) continue;
      var classType = parsed.hasType ? normalizeWodClassType_(parsed.classTypeRaw) : (headerTypes[c] || '');
      if (!classType) continue;
      var next1 = values[r + 1] || [];
      var next2 = values[r + 2] || [];
      var title = cellText_(next1[c]).trim();
      var bodyRaw = cellText_(next2[c]);
      if (!isMeaningfulText_(title) && !isMeaningfulText_(bodyRaw)) continue;
      var y = parsed.y != null ? parsed.y : nearestYear_(parsed.m, parsed.d, anchor);
      var iso = y + '-' + ('0' + parsed.m).slice(-2) + '-' + ('0' + parsed.d).slice(-2);
      if (seen[iso]) continue;
      seen[iso] = true;
      var hit = makeWodHit_(r, c, classType, isMeaningfulText_(title) ? title : '', isMeaningfulText_(bodyRaw) ? bodyRaw : '');
      hit.date = iso;
      hit.monthDay = parsed.m + '/' + parsed.d;
      out.push(hit);
    }
  }
  return out;
}

function makeWodHit_(r, c, classType, title, bodyRaw) {
  return {
    row: r + 1,
    col: c + 1,
    classType: classType,
    title: title,
    body: bodyRaw,
    notes: extractWodNotes_(bodyRaw),
  };
}

/** 본문에서 ※ 코칭노트 줄만 추려낸다 (본문에는 그대로 남아 있다). */
function extractWodNotes_(bodyText) {
  var raw = cellText_(bodyText).replace(/\r\n?/g, '\n');
  var lines = raw.split('\n');
  var notes = [];
  for (var i = 0; i < lines.length; i++) {
    var t = String(lines[i]).trim();
    if (/^※/.test(t)) notes.push(t);
  }
  return notes;
}

/** 열 머리글의 [수업 종류] 를 읽는다 (예: '월 (MON) [스트렝스]' → '스트렝스'). 없으면 null. */
function columnHeaderTypes_(values) {
  var out = [];
  var maxScan = Math.min(values.length, 15);
  for (var c = 0; c < (values[0] || []).length; c++) {
    var found = null;
    for (var r = 0; r < maxScan; r++) {
      var cell = (values[r] || [])[c];
      if (cell instanceof Date || cell == null) continue;
      var s = String(cell).replace(/\r\n?/g, '\n');
      var first = s.split('\n')[0];
      var m = WOD_HEADER_TYPE_RE.exec(first);
      if (m) {
        found = normalizeWodClassType_(m[1]);
        break;
      }
    }
    out.push(found);
  }
  return out;
}

/** '1/4 (월) | 스트렝스' · '2027-01-04 | 스트렝스' · '2027. 1. 4.' · '1월 4일' · Date 셀 → { y, m, d, hasType, classTypeRaw } */
function parseWodDateCell_(raw) {
  if (raw == null || raw === '') return null;
  if (raw instanceof Date) {
    var ds = Utilities.formatDate(raw, tz_(), 'yyyy-MM-dd').split('-');
    return { y: Number(ds[0]), m: Number(ds[1]), d: Number(ds[2]), hasType: false, classTypeRaw: '' };
  }
  var text = String(raw).replace(/\r\n?/g, '\n');
  var parts = text.split('\n');
  var first = '';
  for (var i = 0; i < parts.length; i++) {
    if (String(parts[i]).trim()) { first = String(parts[i]).trim(); break; }
  }
  if (!first) return null;
  var m;
  // 2027-01-04 · 2027.1.4 · 2027/1/4
  if ((m = /^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})([\s\S]*)$/.exec(first))) {
    return wodDateWithTail_(+m[1], +m[2], +m[3], m[4]);
  }
  // 2027년 1월 4일
  if ((m = /^(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일?([\s\S]*)$/.exec(first))) {
    return wodDateWithTail_(+m[1], +m[2], +m[3], m[4]);
  }
  // 1/4/2027 (M/D/YYYY)
  if ((m = /^(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})([\s\S]*)$/.exec(first))) {
    return wodDateWithTail_(+m[3], +m[1], +m[2], m[4]);
  }
  // 1/4 (월) | 스트렝스 · 1.4 · 1월 4일 · 12/25 (-)
  if ((m = /^(\d{1,2})\s*(\/|\.|월)\s*(\d{1,2})\s*(?:일)?\s*(?:\(([^)]*)\))?\s*(?:\|\s*(.*))?$/.exec(first))) {
    var paren = m[4] != null ? String(m[4]).trim() : '';
    var tail = m[5] != null ? String(m[5]).trim() : '';
    var hasType = false;
    var typeRaw = '';
    if (m[5] != null) {
      hasType = true;
      typeRaw = tail;
    } else if (/^[-\u2013\u2014]+$/.test(paren) || /^\(\s*-\s*\)$/.test(paren)) {
      hasType = true; // '(-)' · '-' 만 있는 칸 = 수업 없음 표시
      typeRaw = '-';
    }
    return { y: null, m: +m[1], d: +m[3], hasType: hasType, classTypeRaw: typeRaw };
  }
  // 구글 시트 serial 숫자 (1899-12-30 기준)
  if (/^\d{5}(\.\d+)?$/.test(first)) {
    var dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(parseFloat(first)) * 86400000);
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), hasType: false, classTypeRaw: '' };
  }
  return null;
}

function wodDateWithTail_(y, m, d, rest) {
  var s = String(rest == null ? '' : rest).trim();
  var hasType = false;
  var typeRaw = '';
  var idx = s.indexOf('|');
  if (idx >= 0) {
    hasType = true;
    typeRaw = s.slice(idx + 1).trim();
  } else if (/^\(\s*-?\s*\)$/.test(s) || /^[-\u2013\u2014]+$/.test(s)) {
    hasType = true;
    typeRaw = '-';
  }
  return { y: y, m: m, d: d, hasType: hasType, classTypeRaw: typeRaw };
}

function normalizeWodClassType_(raw) {
  var s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (/^[-\u2013\u2014]+$/.test(s) || /^\(\s*-?\s*\)$/.test(s)) return '';
  if (/스페셜|special/i.test(s)) return '스페셜 클래스';
  if (/스트렝스|strength/i.test(s)) return '스트렝스';
  if (/하이브리드|hybrid/i.test(s)) return '하이브리드';
  if (/컨디셔닝|conditioning/i.test(s)) return '컨디셔닝';
  return s; // '휴강' 등은 그대로
}

function wodDateMatches_(parsed, want) {
  if (!parsed) return false;
  if (parsed.m !== want.m || parsed.d !== want.d) return false;
  if (parsed.y != null && parsed.y !== want.y) return false;
  return true;
}

function parseIsoDate_(iso) {
  var p = String(iso).split('-');
  return { y: Number(p[0]), m: Number(p[1]), d: Number(p[2]) };
}

function nearestYear_(m, d, anchor) {
  var best = anchor.y;
  var bestDiff = Infinity;
  for (var dy = -1; dy <= 1; dy++) {
    var y = anchor.y + dy;
    var diff = Math.abs(Date.UTC(y, m - 1, d) - Date.UTC(anchor.y, anchor.m - 1, anchor.d));
    if (diff < bestDiff) { bestDiff = diff; best = y; }
  }
  return best;
}

function cellText_(v) {
  if (v == null) return '';
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
  return String(v);
}

/** '-', '(-)', 빈칸 같은 '없음' 표시가 아닌 실제 내용인지 */
function isMeaningfulText_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return false;
  if (/^[-\u2013\u2014]+$/.test(s)) return false;
  if (/^\(\s*-?\s*\)$/.test(s)) return false;
  return true;
}

/* ───────────────────────── 시트 설정 ───────────────────────── */

/**
 * [회원기록 → 탭·헤더 설정 점검] 또는 에디터에서 직접 실행.
 * 회원기록 탭이 없으면 만들고, 헤더·고정행·텍스트 서식·열 너비를 맞춘다.
 * 다른 탭은 건드리지 않는다.
 */
function setupTab() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('스프레드시트에 바인딩된 스크립트에서 실행해 주세요.');
  var sh = ss.getSheetByName(TAB_NAME);
  if (!sh) sh = ss.insertSheet(TAB_NAME);

  ensureHeader_(sh);
  sh.getRange(1, 1, 1, HEADER.length).setFontWeight('bold').setHorizontalAlignment('center').setBackground('#EEE9DB');
  sh.setFrozenRows(1);

  var maxRows = Math.max(sh.getMaxRows() - 1, 1);
  sh.getRange(2, 1, maxRows, HEADER.length).setNumberFormat('@');

  for (var i = 0; i < COL_WIDTHS.length; i++) {
    sh.setColumnWidth(i + 1, COL_WIDTHS[i]);
  }
  return { ok: true, tab: TAB_NAME, sheetId: sh.getSheetId() };
}

/**
 * 회원기록 탭 1행 헤더를 맞춘다.
 * 이미 있는 열(A~K)과 값은 그대로 두고, 아직 없는 새 열(닉네임 등)의 빈 머리글만 뒤에 붙인다.
 */
function ensureHeader_(sh) {
  var head = sh.getRange(1, 1, 1, HEADER.length).getValues()[0];
  if (str_(head[0]) !== HEADER[0]) {
    sh.getRange(1, 1, 1, HEADER.length).setValues([HEADER]).setFontWeight('bold').setHorizontalAlignment('center').setBackground('#EEE9DB');
    sh.setFrozenRows(1);
    return;
  }
  for (var i = 1; i < HEADER.length; i++) {
    if (str_(head[i]) === HEADER[i]) continue;
    var cell = sh.getRange(1, i + 1);
    if (str_(cell.getValue()) !== '') continue; // 다른 머리글이 이미 있으면 건드리지 않는다
    cell.setValue(HEADER[i]).setFontWeight('bold').setHorizontalAlignment('center').setBackground('#EEE9DB');
    sh.setColumnWidth(i + 1, COL_WIDTHS[i] || 110);
  }
}

/* ───────────────────────── 시트 읽기/쓰기 도우미 ───────────────────────── */

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw apiErr_('tab_missing', '이 스크립트가 운영 시트에 바인딩되어 있는지 확인해 주세요.');
  var sh = ss.getSheetByName(TAB_NAME);
  if (!sh) throw apiErr_('tab_missing', "'" + TAB_NAME + "' 탭이 없습니다. [회원기록 → 탭·헤더 설정 점검] 을 실행해 주세요.");
  return sh;
}

function tz_() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    return (ss && ss.getSpreadsheetTimeZone()) || TIME_ZONE;
  } catch (e) {
    return TIME_ZONE;
  }
}

function readRows_(sh) {
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var values = sh.getRange(2, 1, lastRow - 1, HEADER.length).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var id = str_(row[COL.id - 1]);
    var date = dateOnly_(row[COL.date - 1]);
    var name = str_(row[COL.name - 1]);
    if (!id && !date && !name) continue; // 빈 줄 건너뜀
    out.push({
      rowNumber: i + 2,
      id: id,
      date: date,
      classType: str_(row[COL.classType - 1]),
      name: name,
      last4: normLast4_(row[COL.last4 - 1]),
      exercise: str_(row[COL.exercise - 1]),
      value: str_(row[COL.value - 1]),
      unit: str_(row[COL.unit - 1]),
      note: str_(row[COL.note - 1]),
      createdAt: isoString_(row[COL.createdAt - 1]),
      deleted: str_(row[COL.deleted - 1]).toUpperCase() === 'Y',
      nickname: Array.from(cleanText_(row[COL.nickname - 1])).slice(0, MAX_NICKNAME_LEN).join(''), // 구버전 시트(열 없음)에서도 안전
      public: str_(row[COL.isPublic - 1]).trim().toUpperCase() !== 'N', // 보드 공개 (빈칸·구버전 시트 = 공개)
    });
  }
  return out;
}

function newId_(sh, now) {
  var stamp = Utilities.formatDate(now, tz_(), 'yyyyMMdd');
  var lastRow = sh.getLastRow();
  var existing = {};
  if (lastRow >= 2) {
    var ids = sh.getRange(2, COL.id, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) existing[str_(ids[i][0])] = true;
  }
  for (var attempt = 0; attempt < 20; attempt++) {
    var rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    if (rand.length < 6) rand = (rand + '000000').slice(0, 6);
    var id = 'R' + stamp + '-' + rand;
    if (!existing[id]) return id;
  }
  return 'R' + stamp + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 8).toUpperCase();
}

/* ───────────────────────── 값 정리·검증 ───────────────────────── */

function apiErr_(code, message) {
  var err = new Error(message);
  err.__api = true;
  err.code = code;
  return err;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function getSecret_() {
  return getScriptProp_('API_SECRET');
}

function getScriptProp_(key) {
  try {
    return String(PropertiesService.getScriptProperties().getProperty(key) || '').trim();
  } catch (e) {
    return '';
  }
}

function safeEqual_(a, b) {
  a = String(a == null ? '' : a);
  b = String(b == null ? '' : b);
  if (!a.length || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function str_(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString();
  return String(v).trim();
}

function cleanText_(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function clean_required_(v, max, label) {
  var s = cleanText_(v);
  if (!s) throw apiErr_('bad_request', label + ' 을(를) 입력해 주세요.');
  if (Array.from(s).length > max) throw apiErr_('bad_request', label + ' 은(는) ' + max + '자 이하로 입력해 주세요.');
  return s;
}

function clean_optional_(v, max) {
  var s = cleanText_(v);
  if (Array.from(s).length > max) throw apiErr_('bad_request', '입력값이 너무 깁니다. (' + max + '자 이하)');
  return s;
}

function normName_(v) {
  return cleanText_(v).replace(/\s+/g, ' ');
}

/** 숫자 4자리. 시트가 숫자로 바꿔 앞자리 0 이 날아간 경우("0123"→123)를 복원한다. */
function normLast4_(v) {
  var d = str_(v).replace(/[^0-9]/g, '');
  if (d.length > 0 && d.length < 4) d = ('0000' + d).slice(-4);
  return /^\d{4}$/.test(d) ? d : '';
}

function kstToday_() {
  return Utilities.formatDate(new Date(), TIME_ZONE, 'yyyy-MM-dd');
}

function validDateOrThrow_(raw) {
  var s = str_(raw);
  if (!s) s = kstToday_();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw apiErr_('bad_request', '날짜는 YYYY-MM-DD 형식이어야 합니다.');
  var p = s.split('-');
  var y = Number(p[0]);
  var m = Number(p[1]);
  var d = Number(p[2]);
  var dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw apiErr_('bad_request', '존재하지 않는 날짜입니다.');
  }
  return s;
}

function dateOnly_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
  var s = str_(v);
  var m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (m) return m[1];
  // 2026. 12. 22. 처럼 읽히는 경우
  m = /^(\d{4})[.\/-]\s*(\d{1,2})[.\/-]\s*(\d{1,2})/.exec(s);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return s;
}

function isoString_(v) {
  if (v instanceof Date) return v.toISOString();
  return str_(v);
}

function parseBody_(e) {
  var text = '';
  if (e && e.postData && typeof e.postData.contents === 'string') text = e.postData.contents;
  if (!text) return {};
  var obj;
  try {
    obj = JSON.parse(text);
  } catch (err) {
    throw apiErr_('bad_request', '요청 본문이 JSON 이 아닙니다.');
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw apiErr_('bad_request', '요청 본문은 JSON 객체여야 합니다.');
  }
  return obj;
}
