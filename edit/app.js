(function () {
  'use strict';
  /* 코치 WOD 편집 v1.11.0 — WOD 표기 통일 7규칙+SMDLHP(표기 정리 1탭 제안·메모 ※ 누락 경고 배지) + WOD 구조/용어 자동완성 · 오타 1탭 제안 + 임시 자동 저장(초안 · localStorage · 게시 분리) + 월간 보기 (스페셜 1줄 배지·전체 집계 · 1주/4주/8주 · 플로팅 팝업 3종(날짜·전체 동작·표기 규칙 · 스와이프 다운 닫기) · 늦은 응답 가드 · 한글 검색 · 요약 접기 · 접근성 · 히스토리 뒤로가기 · 에르그·버피 제외 기본 · 장비 세팅 색 띠/배지·단독 경고 · 저장 시 or Rest 안내 자동 삽입)
   *   + 집계·검색·이력 묶김(Heavy·Synchro·Alt·Single·Dual·Deficit·One-Leg·Cross·Speed/Burpee 계열·복합 분리) · 인라인 나머지 더보기 제거(전체 동작 보기 팝업만 유지) */

  // 예전 평문 PIN 저장 키 — 더 이상 쓰지 않고 불러올 때·로그인할 때 지운다 (v1.8.0 쿠키 인증 전환)
  var LEGACY_PIN_KEYS = ['dotCoachEditPin', 'dot_edit_pin'];
  var THEME_KEY = 'dot_edit_theme';
  var THEMES = ['dark', 'white'];
  var THEME_LABELS = { dark: '다크', white: '화이트' };
  var KST_OFFSET_MS = 9 * 60 * 60 * 1000;
  var WEEK_KO = ['일', '월', '화', '수', '목', '금', '토'];

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    brandLogo: $('brandLogo'), themeToast: $('themeToast'),
    seasonChip: $('seasonChip'), seasonLabel: $('seasonLabel'),
    lockScreen: $('lockScreen'), lockForm: $('lockForm'), pinInput: $('pinInput'),
    lockBtn: $('lockBtn'), lockError: $('lockError'), lockNowBtn: $('lockNowBtn'),
    editorScreen: $('editorScreen'),
    dateNav: $('dateNav'), dateTools: $('dateTools'), metaCard: $('metaCard'),
    backToCycleBtn: $('backToCycleBtn'),
    prevBtn: $('prevBtn'), nextBtn: $('nextBtn'), todayBtn: $('todayBtn'), tomorrowBtn: $('tomorrowBtn'),
    dateLabel: $('dateLabel'), dayBadge: $('dayBadge'), dayAgo: $('dayAgo'), dateInput: $('dateInput'),
    tabWodBtn: $('tabWodBtn'), tabSpecialBtn: $('tabSpecialBtn'), tabCycleBtn: $('tabCycleBtn'), specialNote: $('specialNote'),
    cycleView: $('cycleView'), cySpan1: $('cySpan1'), cySpan4: $('cySpan4'), cySpan8: $('cySpan8'),
    cySpecialToggle: $('cySpecialToggle'), cyRulesBtn: $('cyRulesBtn'), cyAllMovesBtn: $('cyAllMovesBtn'),
    cyPrev: $('cyPrev'), cyToday: $('cyToday'), cyNext: $('cyNext'), cyReload: $('cyReload'),
    cyRange: $('cyRange'), cyMarchNote: $('cyMarchNote'), cySearch: $('cySearch'), cySearchClear: $('cySearchClear'),
    cySummary: $('cySummary'), cySummaryToggle: $('cySummaryToggle'), cyTypeChips: $('cyTypeChips'), cyTopMoves: $('cyTopMoves'),
    cyMovesLabel: $('cyMovesLabel'),
    cyExcludeToggle: $('cyExcludeToggle'), cyEquipLegend: $('cyEquipLegend'),
    cyState: $('cyState'), cyError: $('cyError'), cyErrorText: $('cyErrorText'), cyRetry: $('cyRetry'),
    cyEmpty: $('cyEmpty'), cyGridWrap: $('cyGridWrap'), cyHead: $('cyHead'), cyGrid: $('cyGrid'), cyList: $('cyList'),
    cyPopup: $('cyPopup'), cyPopupSheet: $('cyPopupSheet'), cyPopupHandle: $('cyPopupHandle'), cyPopupTitle: $('cyPopupTitle'), cyPopupClose: $('cyPopupClose'), cyPopupBody: $('cyPopupBody'),
    cellBadge: $('cellBadge'), updated: $('updated'),
    loadMsg: $('loadMsg'), loadingCard: $('loadingCard'),
    formFields: $('formFields'), typeCard: $('typeCard'),
    typeInput: $('typeInput'), typeChips: $('typeChips'),
    titleLabel: $('titleLabel'), titleInput: $('titleInput'), bodyInput: $('bodyInput'), bodyHint: $('bodyHint'),
    acList: $('acList'), typoChips: $('typoChips'), memoWarn: $('memoWarn'),
    normalizeBanner: $('normalizeBanner'), normSummary: $('normSummary'), normChanges: $('normChanges'),
    normApplyBtn: $('normApplyBtn'), normUndoBtn: $('normUndoBtn'), normDismissBtn: $('normDismissBtn'),
    numberBanner: $('numberBanner'), numSummary: $('numSummary'), numPreview: $('numPreview'),
    numNote: $('numNote'), numApplyBtn: $('numApplyBtn'), numUndoBtn: $('numUndoBtn'), numDismissBtn: $('numDismissBtn'),
    autoNoteBanner: $('autoNoteBanner'), autoNoteTitle: $('autoNoteTitle'), autoNotePreview: $('autoNotePreview'), autoNoteWarn: $('autoNoteWarn'),
    autoNoteSkipInput: $('autoNoteSkipInput'), previewAutoNoteBadge: $('previewAutoNoteBadge'),
    historyCard: $('historyCard'), histMeta: $('histMeta'), historyBody: $('historyBody'),
    previewToggle: $('previewToggle'), previewBody: $('previewBody'), previewMeta: $('previewMeta'),
    previewLogo: $('previewLogo'), previewClass: $('previewClass'), previewLines: $('previewLines'),
    draftBar: $('draftBar'), draftDiscardBtn: $('draftDiscardBtn'), draftPublishBtn: $('draftPublishBtn'),
    titleCard: $('titleCard'), titleSummary: $('wodTypeSummary'), titleHint: $('titleHint'),
    saveMsg: $('saveMsg'), saveBtn: $('saveBtn'), deleteBtn: $('deleteBtn'), reloadBtn: $('reloadBtn'),
    savedBox: $('savedBox'), savedLabel: $('savedLabel'), savedTime: $('savedTime'), tvLink: $('tvLink')
  };

  var state = {
    authed: false,
    date: '',
    tab: 'wod',     // 'wod' 정규 WOD | 'special' 스페셜 클래스 | 'cycle' 월간 보기
    fromCycle: false, // 월간 보기에서 날짜/스페셜 배지를 눌러 들어온 화면인지 (← 월간 보기 버튼 표시)
    loaded: null,   // { date, tab, row, col, type, title, body, updatedAt } (정규)
    special: null,  // { date, tab, row, exists, title, body, updatedAt } (스페셜)
    dirty: false,
    loading: false,
    saving: false,
    draftActive: false,   // 이 날짜·탭에 게시 안 된 초안(임시 저장됨 · 미게시)이 복원 중인가
    // 동작명 자동완성 · 표기 정리 · 번호 매기기 · 전후 등장 이력
    ac: { open: false, items: [], active: -1, context: null, muted: false, composing: false, pointerAt: 0, pointer: null },
    norm: { applied: null, dismissed: '' },
    num: { applied: null, dismissed: '' },
    autoNote: { skip: false },   // 저장 시 or Rest 안내 자동 삽입 1회 해제 체크
    history: { key: '', status: 'idle', days: null, index: null, failed: 0, open: null, openDir: null }
  };

  // 늦게 도착한 응답이 다른 날짜·탭을 덮어쓰지 않도록 요청마다 단조 증가 세대(seq)를 발급한다 (B1)
  var dateReqSeq = 0;      // loadDate 요청 세대
  var specialReqSeq = 0;   // loadSpecial 요청 세대
  var saveWodSeq = 0;      // saveWod 요청 세대
  var authGen = 0;         // 인증 세대 — lockNow(잠금·로그아웃) 마다 올라가고, 그 전에 보낸 로그인·세션 응답은 무시한다
  var postSpecialSeq = 0;  // postSpecial 요청 세대

  /* ── 테마 전환 (브랜드 로고 클릭/탭) ──
   * 로고를 누를 때마다 dark → white → dark 순으로 바꾸고,
   * 고른 테마를 localStorage(dot_edit_theme)와 주소의 ?theme= 에 함께 남긴다. */
  var theme = (document.documentElement.getAttribute('data-theme') || 'dark').toLowerCase();
  if (theme !== 'dark' && theme !== 'white') theme = 'dark';
  var themeToastTimer = null;

  function isTheme(v) { return v === 'dark' || v === 'white'; }

  function showThemeToast(label) {
    if (!el.themeToast) return;
    el.themeToast.textContent = label;
    el.themeToast.classList.add('show');
    clearTimeout(themeToastTimer);
    themeToastTimer = setTimeout(function () { el.themeToast.classList.remove('show'); }, 900);
  }

  function applyTheme(next) {
    if (!isTheme(next)) next = 'dark';
    theme = next;
    document.documentElement.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#111111' : '#FFFFFF');
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
    try {
      var q = new URLSearchParams(location.search);
      q.set('theme', theme);
      var qs = q.toString();
      history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
    } catch (e) {}
    showThemeToast(THEME_LABELS[theme] || theme);
  }

  function cycleTheme() {
    var i = THEMES.indexOf(theme);
    applyTheme(THEMES[(i + 1) % THEMES.length]);
  }

  function bindThemeLogo(node) {
    if (!node) return;
    node.addEventListener('click', function (ev) {
      ev.preventDefault();
      cycleTheme();
    });
  }
  bindThemeLogo(el.brandLogo);

  /* ── 시즌 배지(● 새해) 누르면 시즌 테마 OFF/ON (로고 탭의 다크·화이트 전환과 별개) ──
   * 끈 상태는 localStorage(dot_season_off:<시즌ID>)에 기억 — /wod·/tv 와 같은 키라 한 곳에서 끄면 같이 꺼진다.
   * 시즌 기간이 아니면 배지는 숨고, 꺼 둔 동안에도 다시 켤 수 있게 은은한 모양으로 남는다. */
  var EDIT_SEASON = window.EDIT_SEASON || { id: '', label: '', off: false };
  function isSeasonOff(id) {
    if (!id) return false;
    try { return localStorage.getItem('dot_season_off:' + id) === '1'; } catch (e) { return false; }
  }
  function setSeasonOff(id, off) {
    if (!id) return;
    try {
      if (off) localStorage.setItem('dot_season_off:' + id, '1');
      else localStorage.removeItem('dot_season_off:' + id);
    } catch (e) {}
  }
  function applySeasonUi() {
    var id = EDIT_SEASON.id || '';
    var chip = el.seasonChip, label = el.seasonLabel;
    if (!id) {
      document.documentElement.setAttribute('data-season', '');
      if (chip) { chip.hidden = true; chip.classList.remove('is-off'); chip.removeAttribute('data-season-id'); }
      return;
    }
    var off = isSeasonOff(id);
    document.documentElement.setAttribute('data-season', off ? '' : id);
    if (!chip) return;
    chip.hidden = false;
    if (label) label.textContent = EDIT_SEASON.label || id;
    chip.setAttribute('data-season-id', id);
    chip.setAttribute('aria-pressed', off ? 'false' : 'true');
    chip.setAttribute('aria-label', (EDIT_SEASON.label || '시즌') + ' 테마 ' + (off ? '켜기' : '끄기'));
    chip.title = (EDIT_SEASON.label || '시즌') + ' 테마 ' + (off ? '켜기' : '끄기');
    chip.classList.toggle('is-off', off);
  }
  function toggleSeasonTheme() {
    var id = EDIT_SEASON.id;
    if (!id) return;
    setSeasonOff(id, !isSeasonOff(id));
    applySeasonUi();
  }
  if (el.seasonChip) {
    el.seasonChip.addEventListener('click', function (ev) {
      ev.preventDefault();
      toggleSeasonTheme();
    });
  }
  applySeasonUi();

  /* ── 날짜 도우미 (한국시간 기준) ── */
  function kstToday() {
    return new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10);
  }
  function isValidDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var p = s.split('-').map(Number);
    var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    return dt.getUTCFullYear() === p[0] && dt.getUTCMonth() === p[1] - 1 && dt.getUTCDate() === p[2];
  }
  function addDays(date, delta) {
    var p = date.split('-').map(Number);
    var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + delta));
    return dt.toISOString().slice(0, 10);
  }
  function diffDays(a, b) {
    var pa = a.split('-').map(Number), pb = b.split('-').map(Number);
    return Math.round((Date.UTC(pa[0], pa[1] - 1, pa[2]) - Date.UTC(pb[0], pb[1] - 1, pb[2])) / 86400000);
  }
  function dateParts(date) {
    var p = date.split('-').map(Number);
    return { y: p[0], m: p[1], d: p[2], w: new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay() };
  }
  function dateLabelText(date) {
    var p = dateParts(date);
    return p.m + '월 ' + p.d + '일 (' + WEEK_KO[p.w] + ')';
  }
  function colLetter(c) {
    var s = '';
    var n = Number(c);
    while (n > 0) {
      var r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }
  function hhmmssKst(iso) {
    var t = iso ? new Date(iso).getTime() : Date.now();
    if (!isFinite(t)) t = Date.now();
    var k = new Date(t + KST_OFFSET_MS);
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return p(k.getUTCHours()) + ':' + p(k.getUTCMinutes()) + ':' + p(k.getUTCSeconds());
  }

  /* ── 브라우저 히스토리 연동 (뒤로가기로 월간 보기 복귀) ──
   * 같은 문서 안에서 탭·날짜를 옮길 때 히스토리 항목을 하나씩 쌓는다.
   *   history.state = { tab, date, fromCycle } — fromCycle 이면 편집 화면 위 '← 월간 보기' 버튼을 보여 준다.
   *   URL = 기존 ?date= 는 그대로 두고(북마크·기존 링크 호환) 탭은 해시로 남긴다 (#cycle · #wod=YYYY-MM-DD · #special=YYYY-MM-DD).
   * popstate 로 복원하는 동안에는 histRestoring 으로 다시 pushState/replaceState 하지 않는다. */
  var histRestoring = false;
  var histCycleScroll = null;   // 월간 보기를 떠날 때 기억해 둔 스크롤 위치 (뒤로가기로 돌아오면 되돌린다)

  function histState(tab, date, fromCycle) {
    return { tab: tab || 'wod', date: date || '', fromCycle: !!fromCycle };
  }
  function histHash(tab, date) {
    if (tab === 'cycle') return '#cycle';
    if (tab === 'special') return '#special=' + (date || '');
    return '#wod=' + (date || '');
  }
  function histUrl(tab, date) {
    var u = new URL(location.href);
    var today = kstToday();
    if (date && isValidDate(date) && date !== today) u.searchParams.set('date', date);
    else u.searchParams.delete('date');
    u.hash = histHash(tab, date);
    return u.pathname + (u.search ? u.search : '') + u.hash;
  }
  function histReplace() {
    if (histRestoring) return;
    try { history.replaceState(histState(state.tab, state.date, state.fromCycle), '', histUrl(state.tab, state.date)); } catch (e) {}
  }
  function histPush(tab, date, fromCycle) {
    try { history.pushState(histState(tab, date, fromCycle), '', histUrl(tab, date)); } catch (e) {}
  }
  function parseHistHash() {
    var h = String(location.hash || '');
    if (h === '#cycle') return { tab: 'cycle', date: '' };
    var m = /^#(wod|special)=(\d{4}-\d{2}-\d{2})$/.exec(h);
    if (m) return { tab: m[1], date: m[2] };
    return null;
  }

  /* ── 화면 전환 ── */
  function showLock(message) {
    // 진행 중인 편집 로드는 버리고, 잠금 화면은 항상 원래 폭(cycle-mode 해제)으로 보여 준다
    if (popupIsOpen()) closePopup(true);
    dateReqSeq++;
    specialReqSeq++;
    document.body.classList.remove('cycle-mode');
    el.editorScreen.hidden = true;
    el.lockScreen.hidden = false;
    el.lockNowBtn.hidden = true;
    el.pinInput.value = '';
    el.lockError.hidden = !message;
    el.lockError.textContent = message || '';
    try { el.pinInput.focus(); } catch (e) {}
  }

  function showEditor() {
    el.lockScreen.hidden = true;
    el.editorScreen.hidden = false;
    el.lockNowBtn.hidden = false;
    el.lockError.hidden = true;
    applyTabUI();
    loadRules(false); // 표기 규칙(시트 '표기 규칙' 탭)을 켜 둔다 — 실패해도 편집은 그대로 된다
  }

  /* ── 쿠키 인증 (v1.8.0) ──
   * 로그인하면 서버가 HttpOnly; Secure; SameSite=Strict 세션 쿠키 dot_coach_session(400일 · 요청 시 자동 연장)을
   * 내려 준다. 브라우저 스크립트는 쿠키 값을 읽지도 저장하지도 않고, 예전 평문 PIN 저장(localStorage 의
   * dot_edit_pin · sessionStorage 의 dotCoachEditPin)은 불러올 때와 로그인 성공 때 반드시 지운다. */
  function clearLegacyPinStorage() {
    for (var i = 0; i < LEGACY_PIN_KEYS.length; i++) {
      try { localStorage.removeItem(LEGACY_PIN_KEYS[i]); } catch (e) {}
      try { sessionStorage.removeItem(LEGACY_PIN_KEYS[i]); } catch (e) {}
    }
  }

  function cookiePost(payload) {
    return fetch('/api/wod-edit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify(payload)
    });
  }

  function lockNow() {
    // PR#67 M2: 세대를 올려 뒤늦게 도착하는 로그인·세션 응답이 로그인 상태나 쿠키를 되살리지 못하게 한다
    flushDraftBeforeLeave(); // 대기 중인 초안은 로그아웃 전에 localStorage 에 남겨 둔다
    cancelDraftTimer();
    draftTarget = null;
    state.draftActive = false;
    updateDraftBar();
    authGen += 1;
    state.authed = false;
    state.loaded = null;
    state.special = null;
    state.dirty = false;
    clearLegacyPinStorage();
    try { cookiePost({ action: 'logout' }).catch(function () {}); } catch (e) {}
    showLock('');
  }

  function setMsg(node, text) {
    if (!node) return;
    node.hidden = !text;
    node.textContent = text || '';
  }

  function updateDateUI() {
    el.dateLabel.textContent = dateLabelText(state.date);
    el.dateInput.value = state.date;
    var today = kstToday();
    var diff = diffDays(state.date, today);
    if (diff === 0) el.dayBadge.textContent = '오늘';
    else if (diff === 1) el.dayBadge.textContent = '내일';
    else if (diff === -1) el.dayBadge.textContent = '어제';
    else el.dayBadge.textContent = (diff > 0 ? 'D+' : 'D') + diff;
    el.dayBadge.hidden = false;
    if (diff > 0) { el.dayAgo.hidden = false; el.dayAgo.textContent = diff + '일 뒤'; }
    else if (diff < 0) { el.dayAgo.hidden = false; el.dayAgo.textContent = Math.abs(diff) + '일 전'; }
    else el.dayAgo.hidden = true;

    histReplace();
  }

  /* ── 임시 자동 저장(초안) — localStorage 에만 저장 · 게시(저장) 전에는 서버로 아무것도 보내지 않는다 (v1.8.5) ──
   *  키: dot_wod_draft_v1:<date> (스페셜 탭은 :<date>:special) · 0.5s 디바운스 · pagehide/hidden 에서 즉시 저장
   *  서버 WOD 와 같아지면 초안을 지우고, 다를 때만 초안 배지(임시 저장됨 · 미게시)를 보인다. */
  var DRAFT_PREFIX = 'dot_wod_draft_v1:';
  var DRAFT_DEBOUNCE_MS = 500;
  var draftTimer = null;
  var draftTarget = null;

  function draftKey(date, tab) { return DRAFT_PREFIX + String(date || '') + (tab === 'special' ? ':special' : ''); }
  function draftStorageGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function draftStorageSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function draftStorageRemove(k) { try { localStorage.removeItem(k); } catch (e) {} }

  /* L3: 충돌 확인창에서 '취소'를 누르면 보관한 초안을 그대로 둔다 — 그 뒤 입력을 시작해 보관한 초안을
   *     덮어쓰게 될 때는 한 번 더 확인한다 (조용히 덮어쓰지 않는다). */
  var keptDraftGuard = {};
  function draftSigOf(o) {
    return JSON.stringify([String((o && o.type) || ''), String((o && o.title) || ''), String((o && o.body) || '')]);
  }
  function protectKeptDraft(key) {
    var raw = draftStorageGet(key);
    if (!raw) return;
    try { keptDraftGuard[key] = { sig: draftSigOf(JSON.parse(raw)), declined: false }; } catch (e) {}
  }
  function clearKeptDraftGuard(key) { delete keptDraftGuard[key]; }
  /** 보관한 초안을 새 입력으로 덮어써도 되는가 — 필요하면 확인창을 띄운다. false 면 저장하지 않는다. */
  function allowOverwriteKeptDraft(key, nextSig) {
    var g = keptDraftGuard[key];
    if (!g) return true;
    if (g.declined) return false;
    if (g.sig === nextSig) return true;
    var raw = draftStorageGet(key);
    var curSig = '';
    try { curSig = draftSigOf(JSON.parse(raw)); } catch (e) {}
    if (curSig !== g.sig) { delete keptDraftGuard[key]; return true; } // 이미 다른 내용으로 바뀐 경우
    var go = false;
    try { go = window.confirm('보관해 둔 초안이 있어요. 새로 입력한 내용으로 덮어쓸까요?'); } catch (e) { go = false; }
    if (go) { delete keptDraftGuard[key]; return true; }
    g.declined = true;
    return false;
  }

  function draftValuesFor(tab) {
    if (tab === 'wod') return { type: el.typeInput.value, title: el.titleInput.value, body: el.bodyInput.value };
    return { title: el.titleInput.value, body: el.bodyInput.value };
  }
  function draftBaselineFor(tab) {
    if (tab === 'wod') {
      var d = state.loaded || {};
      return { type: d.type || '', title: d.title == null ? '' : d.title, body: d.body == null ? '' : d.body };
    }
    var s = state.special || {};
    return { title: s.title == null ? '' : s.title, body: s.body == null ? '' : s.body };
  }
  function draftDiffersFrom(tab, v, base) {
    if (tab === 'wod') {
      return String(v.type || '') !== String(base.type || '') || String(v.title || '') !== String(base.title || '') || String(v.body || '') !== String(base.body || '');
    }
    return String(v.title || '') !== String(base.title || '') || String(v.body || '') !== String(base.body || '');
  }
  function readDraftFor(date, tab) {
    var raw = draftStorageGet(draftKey(date, tab));
    if (!raw) return null;
    try {
      var d = JSON.parse(raw);
      if (!d || typeof d !== 'object' || typeof d.title !== 'string' || typeof d.body !== 'string') return null;
      return { type: typeof d.type === 'string' ? d.type : '', title: d.title, body: d.body, savedAt: Number(d.savedAt) || 0,
        hasBase: typeof d.baseTitle === 'string' || typeof d.baseBody === 'string' || typeof d.baseType === 'string',
        baseType: typeof d.baseType === 'string' ? d.baseType : '', baseTitle: typeof d.baseTitle === 'string' ? d.baseTitle : '', baseBody: typeof d.baseBody === 'string' ? d.baseBody : '' };
    } catch (e) { return null; }
  }
  function updateDraftBar() {
    if (!el.draftBar) return;
    var warn = $('draftStorageWarn');
    var activeTab = (state.tab === 'wod' || state.tab === 'special');
    var storageWarn = !!(state.draftStorageFailed && state.dirty && activeTab);
    if (warn) warn.hidden = !storageWarn;
    var show = activeTab && (state.draftActive || storageWarn);
    el.draftBar.hidden = !show;
    var tagEl = el.draftBar.querySelector('.draft-tag');
    if (tagEl) {
      if (storageWarn && !state.draftActive) tagEl.textContent = '임시 저장 실패 — 게시 필요';
      else tagEl.textContent = '임시 저장됨 · 미게시';
    }
  }
  function cancelDraftTimer() {
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
  }
  /** 현재 입력을 초안으로 localStorage 에 쓴다 — 서버 요청은 전혀 하지 않는다. 서버 WOD 와 같아지면 초안을 지운다. */
  function flushDraftNow() {
    cancelDraftTimer();
    var tgt = draftTarget;
    draftTarget = null;
    if (!tgt) return;
    if (tgt.tab === 'wod' && (state.tab !== 'wod' || state.date !== tgt.date || !state.loaded)) return;
    if (tgt.tab === 'special' && (state.tab !== 'special' || state.date !== tgt.date || !state.special)) return;
    var v = draftValuesFor(tgt.tab);
    var base = draftBaselineFor(tgt.tab);
    var key = draftKey(tgt.date, tgt.tab);
    if (draftDiffersFrom(tgt.tab, v, base)) {
      // M1: 초안을 만들 당시의 서버 기준값을 함께 저장 — 다른 기기가 그 사이 서버를 바꿨으면 복원 전에 경고한다.
      var payload = { v: 1, tab: tgt.tab, date: tgt.date, type: tgt.tab === 'wod' ? String(v.type || '') : '', title: String(v.title || ''), body: String(v.body || ''), savedAt: Date.now(),
        baseType: tgt.tab === 'wod' ? String(base.type || '') : '', baseTitle: String(base.title || ''), baseBody: String(base.body || '') };
      if (!allowOverwriteKeptDraft(key, draftSigOf(payload))) {
        // L3: 충돌 '취소'로 보관한 초안을 새 입력으로 조용히 덥지 않는다
        state.draftActive = false;
        updateDraftBar();
        el.updated.textContent = '보관한 초안은 그대로 두었어요 — 덥어쓰려면 초안 버리기를 누른 뒤 다시 편집해 주세요';
        return;
      }
      var ok = draftStorageSet(key, JSON.stringify(payload));
      state.draftStorageFailed = !ok;
      if (ok) {
        state.draftActive = true;
        updateDraftBar();
      } else {
        // M2: 저장 실패(용량 초과·프라이빗 모드) — 조용히 넘기지 않고 배지로 알린다.
        state.draftActive = false;
        updateDraftBar();
      }
    } else {
      if (keptDraftGuard[key]) {
        // L3: 입력이 서버 기준과 같아졌어도 보관한 초안은 지우지 않는다
        state.draftStorageFailed = false;
        state.dirty = false;
        updateDraftBar();
        return;
      }
      draftStorageRemove(key);
      state.draftActive = false;
      state.draftStorageFailed = false;
      state.dirty = false;
      updateDraftBar();
    }
  }
  /** 입력이 바뀌면 0.5s 디바운스로 초안 저장을 예약한다 */
  function scheduleDraftSave() {
    if (state.tab !== 'wod' && state.tab !== 'special') return;
    if (state.tab === 'wod' && !state.loaded) return;
    if (state.tab === 'special' && !state.special) return;
    draftTarget = { date: state.date, tab: state.tab };
    cancelDraftTimer();
    draftTimer = setTimeout(function () { draftTimer = null; flushDraftNow(); }, DRAFT_DEBOUNCE_MS);
  }
  /** 날짜·탭을 떠나기 전에 대기 중인 초안을 즉시 저장 */
  function flushDraftBeforeLeave() {
    if (draftTimer) { cancelDraftTimer(); flushDraftNow(); }
  }
  /** 게시 성공 등으로 그 날짜·탭의 초안을 지운다 */
  function clearDraftFor(date, tab) {
    if (draftTarget && draftTarget.date === date && draftTarget.tab === tab) { cancelDraftTimer(); draftTarget = null; }
    draftStorageRemove(draftKey(date, tab));
    clearKeptDraftGuard(draftKey(date, tab));
    if (state.date === date && state.tab === tab) { state.draftActive = false; updateDraftBar(); }
  }
  /** 서버 응답을 받은 직후, 게시 안 된 초안이 서버 WOD 와 다르면 입력으로 복원한다 */
  function maybeRestoreDraft(date, tab) {
    state.draftActive = false;
    var draft = readDraftFor(date, tab);
    if (!draft) { updateDraftBar(); return false; }
    var base = draftBaselineFor(tab);
    var v = { type: draft.type || '', title: draft.title || '', body: draft.body || '' };
    if (!draftDiffersFrom(tab, v, base)) {
      draftStorageRemove(draftKey(date, tab));
      updateDraftBar();
      return false;
    }
    // M1: 초안 작성 당시 서버 기준값과 지금 서버 값이 다르면(다른 기기에서 먼저 게시) 덮어쓰기 전에 경고한다.
    if (draft.hasBase) {
      var serverChanged = tab === 'wod'
        ? (String(draft.baseType || '') !== String(base.type || '') || String(draft.baseTitle || '') !== String(base.title || '') || String(draft.baseBody || '') !== String(base.body || ''))
        : (String(draft.baseTitle || '') !== String(base.title || '') || String(draft.baseBody || '') !== String(base.body || ''));
      if (serverChanged) {
        var goAhead = false;
        try { goAhead = window.confirm('다른 기기에서 이 날짜를 먼저 수정했어요. 내 초안으로 덮어쓸까요?'); } catch (e) { goAhead = false; }
        if (!goAhead) {
          // L3: '취소'는 덮어쓰지 않고 서버 최신값만 보여 준다 — 초안은 지우지 않고 이 기기에 그대로 남기며,
          //     그 뒤 입력으로 보관한 초안을 덮어쓰려 하면 한 번 더 확인한다
          protectKeptDraft(draftKey(date, tab));
          state.draftActive = false;
          updateDraftBar();
          el.updated.textContent = '다른 기기의 최신 WOD를 불러왔어요 (내 초안은 임시 저장에 남아 있어요)';
          return false;
        }
      }
    }
    if (tab === 'wod') {
      el.typeInput.value = v.type;
      el.titleInput.value = v.title;
      el.bodyInput.value = v.body;
    } else {
      el.titleInput.value = v.title;
      el.bodyInput.value = v.body;
    }
    // 초안이 유형(title)을 바꿨으면 숨어 있는 WOD 유형 토글을 펼쳐 보여 준다
    if (el.titleCard && 'open' in el.titleCard && String(v.title || '') !== String(base.title || '')) el.titleCard.open = true;
    state.dirty = true;
    state.draftActive = true;
    updateDraftBar();
    return true;
  }
  /** 초안 버리기 — 서버 WOD(기준)로 입력을 되돌리고 초안을 지운다 */
  function discardDraft() {
    var tab = state.tab;
    if (tab !== 'wod' && tab !== 'special') return;
    if (tab === 'wod' && !state.loaded) return;
    if (tab === 'special' && !state.special) return;
    cancelDraftTimer();
    draftTarget = null;
    var base = draftBaselineFor(tab);
    if (tab === 'wod') {
      el.typeInput.value = base.type;
      el.titleInput.value = base.title;
      el.bodyInput.value = base.body;
      updateTypeChips();
    } else {
      el.titleInput.value = base.title;
      el.bodyInput.value = base.body;
    }
    draftStorageRemove(draftKey(state.date, tab));
    clearKeptDraftGuard(draftKey(state.date, tab));
    state.draftActive = false;
    state.dirty = false;
    el.savedBox.hidden = true;
    updateDraftBar();
    updateDeleteBtn();
    setMsg(el.saveMsg, '');
    resetBodyHelpers();
    renderPreview();
    afterBodyLoaded();
    closeAutocomplete();
    el.updated.textContent = '초안을 버렸어요 — 서버 WOD 로 되돌렸어요';
  }

  function markDirty() {
    if (state.tab === 'special' && !state.special) return;
    if (state.tab === 'wod' && !state.loaded) return;
    state.dirty = true;
    el.savedBox.hidden = true;
    setMsg(el.saveMsg, '');
    updateTypeChips();
    updateDeleteBtn();
    scheduleDraftSave();
  }

  function updateDeleteBtn() {
    if (!el.deleteBtn) return;
    var show = state.tab === 'special' && (
      (state.special && state.special.exists) ||
      !!el.titleInput.value.trim() || !!el.bodyInput.value.trim()
    );
    el.deleteBtn.hidden = !show;
  }

  /* ── 정규 WOD | 스페셜 클래스 | 월간 보기 탭 ── */
  function applyTabUI() {
    var sp = state.tab === 'special';
    var cy = state.tab === 'cycle';
    el.tabWodBtn.classList.toggle('is-on', !sp && !cy);
    el.tabWodBtn.setAttribute('aria-selected', sp || cy ? 'false' : 'true');
    el.tabSpecialBtn.classList.toggle('is-on', sp);
    el.tabSpecialBtn.setAttribute('aria-selected', sp ? 'true' : 'false');
    if (el.tabCycleBtn) {
      el.tabCycleBtn.classList.toggle('is-on', cy);
      el.tabCycleBtn.setAttribute('aria-selected', cy ? 'true' : 'false');
    }
    document.body.classList.toggle('cycle-mode', cy && !!el.editorScreen && !el.editorScreen.hidden);
    if (el.backToCycleBtn) el.backToCycleBtn.hidden = !(state.fromCycle && !cy);
    if (el.dateNav) el.dateNav.hidden = cy;
    if (el.dateTools) el.dateTools.hidden = cy;
    if (el.metaCard) el.metaCard.hidden = cy;
    if (el.cycleView) el.cycleView.hidden = !cy;
    if (cy) {
      el.loadMsg.hidden = true;
      el.loadingCard.hidden = true;
      el.formFields.hidden = true;
      el.savedBox.hidden = true;
    }
    el.specialNote.hidden = !sp;
    el.typeCard.hidden = sp;
    // WOD 유형(시트 TITLE)은 정규·스페셜 모두 기본 접힘 — 아주 작은 토글 링크 뒤에 숨어 있다 (초안이 유형을 바꿨을 때만 자동 펼침)
    if (el.titleCard && 'open' in el.titleCard) el.titleCard.open = false;
    el.titleLabel.textContent = sp ? '제목' : 'WOD 유형';
    var wtSummary = $('wodTypeSummary');
    if (wtSummary) wtSummary.textContent = sp ? '▸ 제목' : '▸ WOD 유형';
    var wtHint = $('titleHint');
    if (wtHint) wtHint.textContent = sp ? '코치 전용 제목이에요. TV·회원 화면에는 나오지 않아요.' : '코치 전용 메모예요. TV·회원 화면에는 나오지 않아요.';
    el.titleInput.placeholder = sp ? '예: 금요일 20:30 스페셜 클래스' : '예: 팀전 · 치퍼 · BCL 워터폴 (TV 안 나옴)';
    el.bodyHint.textContent = sp
      ? '줄바꿈·번호(1. …)·구분선(────)을 그대로 적으면 TV 스페셜 화면에도 그대로 보여요.'
      : '줄바꿈·번호(1. …)·구분선(────)을 그대로 적으면 TV WOD 화면에도 그대로 보여요.';
    updateDeleteBtn();
    updateAutoNoteBanner();
  }

  function confirmLeaveWithUnsaved() {
    // M2: localStorage 에 임시 저장하지 못한 편집이 있으면 옮기기 전에 확인한다.
    if (state.dirty && state.draftStorageFailed) {
      try { return window.confirm('임시 저장에 실패한 편집이 있어요. 게시하지 않고 옮기면 사라져요. 계속할까요?'); } catch (e) { return false; }
    }
    return true;
  }

  function setTab(tab) {
    if (tab !== 'wod' && tab !== 'special' && tab !== 'cycle') tab = 'wod';
    if (state.tab === tab) return;
    if (!confirmLeaveWithUnsaved()) return;
    flushDraftBeforeLeave(); // 대기 중인 초안을 먼저 저장해 둔다 (확인 창 없이 이동 · 돌아오면 복원)
    if (state.tab === 'cycle') histCycleScroll = (window.pageYOffset || window.scrollY || 0);
    state.tab = tab;
    state.fromCycle = false; // 상단 탭으로 직접 전환한 화면
    state.dirty = false;
    state.draftActive = false;
    updateDraftBar();
    applyTabUI();
    histPush(state.tab, state.date, false);
    loadCurrent();
  }

  function loadCurrent(date) {
    var d = date || state.date;
    if (state.tab === 'cycle') return enterCycleView();
    return state.tab === 'special' ? loadSpecial(d) : loadDate(d);
  }

  function updateTypeChips() {
    var cur = el.typeInput.value.trim();
    var btns = el.typeChips.querySelectorAll('.chip');
    for (var i = 0; i < btns.length; i++) {
      var t = btns[i].getAttribute('data-type');
      btns[i].setAttribute('aria-pressed', (t === cur || (t === '스페셜' && cur === '스페셜 클래스')) ? 'true' : 'false');
    }
  }

  /* ── API 호출 ── */
  function apiHeaders() {
    return { 'Accept': 'application/json' };
  }

  function handleAuthFailure(res) {
    if (res.status === 401) {
      state.authed = false;
      clearLegacyPinStorage();
      showLock('인증이 만료되었어요. PIN 을 다시 입력해 주세요.');
      return true;
    }
    if (res.status === 429) {
      showLock('PIN 시도가 너무 많아요. 잠시 후 다시 시도해 주세요.');
      return true;
    }
    return false;
  }

  function parseJsonSafe(res) {
    return res.json().catch(function () { return null; });
  }

  function verifyPin(pin) {
    // 쿠키 로그인 — 성공하면 400일 dot_coach_session 쿠키가 내려온다.
    return cookiePost({ action: 'login', pin: pin }).then(function (res) {
      if (res.status === 200) {
        return parseJsonSafe(res).then(function (j) {
          var good = !!(j && j.ok === true && j.authenticated !== false);
          return { ok: good, status: good ? 200 : res.status, json: j || {} };
        });
      }
      return parseJsonSafe(res).then(function (j) {
        return { ok: false, status: res.status, json: j || {} };
      });
    });
  }

  function loadDate(date) {
    if (!isValidDate(date)) date = kstToday();
    var seq = ++dateReqSeq;
    var targetDate = date;
    state.date = date;
    state.loaded = null;
    state.dirty = false;
    state.draftActive = false;
    updateDraftBar();
    state.loading = true;
    updateDateUI();
    resetBodyHelpers();
    loadHistory(date);
    el.formFields.hidden = true;
    el.savedBox.hidden = true;
    el.cellBadge.hidden = true;
    el.updated.textContent = '';
    setMsg(el.saveMsg, '');
    setMsg(el.loadMsg, '');
    el.loadingCard.hidden = false;
    el.saveBtn.disabled = true;

    function stale() { return seq !== dateReqSeq || state.tab !== 'wod' || state.date !== targetDate; }

    return fetch('/api/wod-edit?date=' + encodeURIComponent(targetDate) + '&_=' + Date.now(), {
      method: 'GET',
      headers: apiHeaders(),
      cache: 'no-store'
    }).then(function (res) {
      if (handleAuthFailure(res)) return null;
      return parseJsonSafe(res).then(function (j) { return { status: res.status, json: j }; });
    }).then(function (out) {
      if (stale()) return; // 늦게 온 응답이면 버린다 (다른 날짜·탭을 덮지 않는다)
      state.loading = false;
      el.loadingCard.hidden = true;
      if (!out) return;
      if (out.status === 200 && out.json && out.json.ok) {
        var d = out.json;
        state.loaded = d;
        state.dirty = false;
        el.typeInput.value = d.type || '';
        el.titleInput.value = d.title == null ? '' : d.title;
        el.bodyInput.value = d.body == null ? '' : d.body;
        maybeRestoreDraft(targetDate, 'wod'); // 게시 안 된 초안이 있으면 서버 WOD 위에 복원 (임시 저장됨 · 미게시)
        el.cellBadge.textContent = d.tab + ' · ' + colLetter(d.col) + d.row;
        el.cellBadge.hidden = false;
        el.updated.textContent = '불러옴 ' + hhmmssKst(new Date().toISOString());
        el.tvLink.href = '/tv?rotate=0&date=' + encodeURIComponent(targetDate);
        el.formFields.hidden = false;
        el.saveBtn.disabled = false;
        updateTypeChips();
        renderPreview();
        afterBodyLoaded();
        return;
      }
      if (out.status === 404) {
        setMsg(el.loadMsg, dateLabelText(targetDate) + ' 에는 등록된 WOD가 없어요. 다른 날짜를 골라 주세요.');
        return;
      }
      var msg = (out.json && out.json.message) ? out.json.message : 'WOD를 불러오지 못했어요.';
      if (out.status === 503 && out.json && out.json.missing_env) msg = '설정 대기 중이에요. (' + out.json.missing_env + ' 미설정)';
      setMsg(el.loadMsg, msg);
    }).catch(function () {
      if (stale()) return;
      state.loading = false;
      el.loadingCard.hidden = true;
      setMsg(el.loadMsg, '네트워크 오류로 불러오지 못했어요. 잠시 후 다시 시도해 주세요.');
    });
  }

  function saveWod() {
    if (!state.loaded || state.saving) return;
    var seq = ++saveWodSeq;
    // 저장을 시작한 시점의 날짜·탭·입력값을 고정한다 — 응답이 늦게 와도 다른 날짜·탭을 덮지 않는다 (B1)
    var targetDate = state.date;
    var targetTab = 'wod';
    var targetTitle = el.titleInput.value;
    var rawBody = el.bodyInput.value;
    var targetBody = applyAutoNoteForSave(rawBody).body;
    var targetType = el.typeInput.value.trim();
    var targetTabName = state.loaded.tab;
    state.saving = true;
    el.saveBtn.disabled = true;
    setMsg(el.saveMsg, '');
    el.savedBox.hidden = true;

    var payload = {
      date: targetDate,
      tab: targetTabName,
      title: targetTitle,
      body: targetBody
    };
    if (targetType) payload.type = targetType;

    function sameView() { return seq === saveWodSeq && state.tab === targetTab && state.date === targetDate; }

    fetch('/api/wod-edit', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, apiHeaders()),
      body: JSON.stringify(payload),
      cache: 'no-store'
    }).then(function (res) {
      if (handleAuthFailure(res)) return null;
      return parseJsonSafe(res).then(function (j) { return { status: res.status, json: j }; });
    }).then(function (out) {
      if (!out) { if (seq === saveWodSeq) state.saving = false; return; }
      if (out.status === 200 && out.json && out.json.ok) {
        var d = out.json;
        // 오버라이드·캐시 무효화는 항상 저장을 시작한 날짜(targetDate) 기준으로 기록한다
        savedBodies[targetDate] = {
          body: d.body != null ? d.body : targetBody,
          title: d.title != null ? d.title : targetTitle,
          classType: d.type != null ? d.type : targetType,
          stamp: Date.now()
        };
        // 저장한 날짜가 걸린 전후 4주 캐시만 버리고, 주기화 캐시는 '오래됨'으로 표시한다
        invalidateHistoryForDate(targetDate);
        markCycleStale(targetDate);
        clearDraftFor(targetDate, 'wod'); // 게시 성공 — 그 날짜의 초안을 지운다
        if (seq !== saveWodSeq) return;
        state.saving = false;
        state.autoNote.skip = false;   // 저장 성공 시에만 '이번 저장은 빼기' 해제 (M1)
        // 화면의 입력 폼·상태 문구는 지금 그 날짜·탭을 보고 있을 때만 갱신한다
        if (!sameView()) return;
        state.loaded = d;
        // M3: 게시가 진행되는 동안 추가로 입력한 내용이 있으면 덮어쓰지 않고 임시 저장으로 유지한다.
        var editedDuring = el.typeInput.value.trim() !== targetType ||
          el.titleInput.value !== targetTitle || el.bodyInput.value !== rawBody;
        el.cellBadge.textContent = d.tab + ' · ' + colLetter(d.col) + d.row;
        el.cellBadge.hidden = false;
        el.updated.textContent = '저장됨';
        el.savedLabel.textContent = '저장됨';
        el.savedTime.textContent = ' · ' + hhmmssKst(d.updatedAt);
        el.tvLink.href = '/tv?rotate=0&date=' + encodeURIComponent(targetDate);
        el.savedBox.hidden = false;
        el.saveBtn.disabled = false;
        if (!editedDuring) {
          state.dirty = false;
          el.typeInput.value = d.type || '';
          el.titleInput.value = d.title == null ? '' : d.title;
          el.bodyInput.value = d.body == null ? '' : d.body;
        } else {
          state.dirty = true;
          setMsg(el.saveMsg, '게시한 뒤 추가로 고친 내용은 임시 저장됨으로 남아 있어요.');
          scheduleDraftSave();
        }
        updateTypeChips();
        renderPreview();
        closeAutocomplete();
        loadHistory(targetDate);
        updateNormalizeBanner();
        updateNumberBanner();
        updateAutoNoteBanner();
        updateTypoChips();
        updateMemoWarnings();
        return;
      }
      if (seq !== saveWodSeq) return;
      state.saving = false;
      if (!sameView()) return;
      var msg = (out.json && out.json.message) ? out.json.message : '저장하지 못했어요.';
      if (out.json && out.json.field) msg = out.json.message || msg;
      setMsg(el.saveMsg, msg);
      el.saveBtn.disabled = false;
      updateAutoNoteBanner();
    }).catch(function () {
      if (seq !== saveWodSeq) return;
      state.saving = false;
      if (!sameView()) return;
      el.saveBtn.disabled = false;
      setMsg(el.saveMsg, '네트워크 오류로 저장하지 못했어요. 잠시 후 다시 시도해 주세요.');
      updateAutoNoteBanner();
    });
  }

  /* ── 스페셜 클래스 탭 (/api/wod-edit?kind=special · POST kind:'special') ── */
  function loadSpecial(date) {
    if (!isValidDate(date)) date = kstToday();
    var seq = ++specialReqSeq;
    var targetDate = date;
    state.date = date;
    state.special = null;
    state.dirty = false;
    state.draftActive = false;
    updateDraftBar();
    state.loading = true;
    updateDateUI();
    resetBodyHelpers();
    loadHistory(date);
    el.formFields.hidden = true;
    el.savedBox.hidden = true;
    el.cellBadge.hidden = true;
    el.updated.textContent = '';
    setMsg(el.saveMsg, '');
    setMsg(el.loadMsg, '');
    el.loadingCard.hidden = false;
    el.saveBtn.disabled = true;

    function stale() { return seq !== specialReqSeq || state.tab !== 'special' || state.date !== targetDate; }

    return fetch('/api/wod-edit?date=' + encodeURIComponent(targetDate) + '&kind=special&_=' + Date.now(), {
      method: 'GET',
      headers: apiHeaders(),
      cache: 'no-store'
    }).then(function (res) {
      if (handleAuthFailure(res)) return null;
      return parseJsonSafe(res).then(function (j) { return { status: res.status, json: j }; });
    }).then(function (out) {
      if (stale()) return; // 늦게 온 응답이면 버린다 (다른 날짜·탭을 덮지 않는다)
      state.loading = false;
      el.loadingCard.hidden = true;
      if (!out) return;
      if (out.status === 200 && out.json && out.json.ok) {
        var d = out.json;
        state.special = d;
        state.dirty = false;
        el.titleInput.value = d.title == null ? '' : d.title;
        el.bodyInput.value = d.body == null ? '' : d.body;
        maybeRestoreDraft(targetDate, 'special'); // 게시 안 된 스페셜 초안 복원
        el.cellBadge.textContent = '스페셜 클래스 탭 · ' + (d.exists && d.row ? '행 ' + d.row : '새 항목');
        el.cellBadge.hidden = false;
        el.updated.textContent = '불러옴 ' + hhmmssKst(new Date().toISOString());
        el.tvLink.href = '/tv?rotate=0&date=' + encodeURIComponent(targetDate) + '&view=special';
        el.formFields.hidden = false;
        el.saveBtn.disabled = false;
        updateDeleteBtn();
        renderPreview();
        afterBodyLoaded();
        return;
      }
      var msg = (out.json && out.json.message) ? out.json.message : '스페셜 클래스를 불러오지 못했어요.';
      if (out.status === 503 && out.json && out.json.missing_env) msg = '설정 대기 중이에요. (' + out.json.missing_env + ' 미설정)';
      setMsg(el.loadMsg, msg);
    }).catch(function () {
      if (stale()) return;
      state.loading = false;
      el.loadingCard.hidden = true;
      setMsg(el.loadMsg, '네트워크 오류로 불러오지 못했어요. 잠시 후 다시 시도해 주세요.');
    });
  }

  function applySpecialResult(d) {
    state.special = d;
    state.dirty = false;
    state.autoNote.skip = false;   // 스페셜 저장 성공 시에도 '이번 저장은 빼기' 해제 (M1)
    var cleared = !d.exists || d.cleared;
    el.titleInput.value = cleared ? '' : (d.title == null ? '' : d.title);
    el.bodyInput.value = cleared ? '' : (d.body == null ? '' : d.body);
    el.cellBadge.textContent = '스페셜 클래스 탭 · ' + (d.exists && d.row ? '행 ' + d.row : '새 항목');
    el.cellBadge.hidden = false;
    el.updated.textContent = cleared ? '삭제됨' : '저장됨';
    el.savedLabel.textContent = cleared ? '삭제됨' : '저장됨';
    el.savedTime.textContent = ' · ' + hhmmssKst(d.updatedAt);
    el.tvLink.href = '/tv?rotate=0&date=' + encodeURIComponent(state.date) + '&view=special';
    el.savedBox.hidden = false;
    el.saveBtn.disabled = false;
    setMsg(el.saveMsg, '');
    updateDeleteBtn();
    renderPreview();
    invalidateHistoryForDate(state.date);
    closeAutocomplete();
    loadHistory(state.date);
    updateNormalizeBanner();
    updateAutoNoteBanner();
    updateTypoChips();
    updateMemoWarnings();
  }

  function postSpecial(title, body) {
    if (state.saving) return;
    var seq = ++postSpecialSeq;
    // 요청 시작 시점의 날짜·탭·입력값을 고정한다 (B1)
    var targetDate = state.date;
    var targetTab = 'special';
    var targetTitle = title;
    var targetBody = body;
    state.saving = true;
    el.saveBtn.disabled = true;
    setMsg(el.saveMsg, '');
    el.savedBox.hidden = true;

    function sameView() { return seq === postSpecialSeq && state.tab === targetTab && state.date === targetDate; }

    fetch('/api/wod-edit', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, apiHeaders()),
      body: JSON.stringify({ kind: 'special', date: targetDate, title: targetTitle, body: targetBody }),
      cache: 'no-store'
    }).then(function (res) {
      if (handleAuthFailure(res)) return null;
      return parseJsonSafe(res).then(function (j) { return { status: res.status, json: j }; });
    }).then(function (out) {
      if (!out) { if (seq === postSpecialSeq) state.saving = false; return; }
      if (out.status === 200 && out.json && out.json.ok) {
        // 스페셜 저장분이 월간 보기 집계에도 걸리므로 주기화 메모리 캐시를 비워 다음 진입 때 최신화한다 (Low)
        clearCycleCache();
        invalidateHistoryForDate(targetDate);
        clearDraftFor(targetDate, 'special'); // 게시 성공 — 스페셜 초안 삭제
        if (seq !== postSpecialSeq) return;
        state.saving = false;
        if (!sameView()) return;
        applySpecialResult(out.json);
        return;
      }
      if (seq !== postSpecialSeq) return;
      state.saving = false;
      if (!sameView()) return;
      var msg = (out.json && out.json.message) ? out.json.message : '저장하지 못했어요.';
      setMsg(el.saveMsg, msg);
      el.saveBtn.disabled = false;
      updateAutoNoteBanner();
    }).catch(function () {
      if (seq !== postSpecialSeq) return;
      state.saving = false;
      if (!sameView()) return;
      el.saveBtn.disabled = false;
      setMsg(el.saveMsg, '네트워크 오류로 저장하지 못했어요. 잠시 후 다시 시도해 주세요.');
      updateAutoNoteBanner();
    });
  }

  function saveSpecial() {
    if (state.saving) return;
    var t = el.titleInput.value.trim();
    var b = el.bodyInput.value.trim();
    var had = !!(state.special && state.special.exists);
    if (!t && !b) {
      if (!had) {
        setMsg(el.saveMsg, '제목이나 운동 본문을 하나 이상 입력해 주세요.');
        return;
      }
      if (!window.confirm('제목과 운동 본문이 모두 비어 있어요. 저장하면 이 날짜의 스페셜 클래스를 삭제할까요?')) return;
      postSpecial('', '');
      return;
    }
    postSpecial(el.titleInput.value, applyAutoNoteForSave(el.bodyInput.value).body);
  }

  function deleteSpecial() {
    if (state.saving) return;
    var had = !!(state.special && state.special.exists);
    if (had) {
      if (!window.confirm('이 날짜의 스페셜 클래스를 삭제할까요?')) return;
    }
    postSpecial('', '');
  }

  function goDate(date) {
    if (!isValidDate(date)) return;
    if (date === state.date && (state.loaded || state.special)) return;
    if (!confirmLeaveWithUnsaved()) { el.dateInput.value = state.date; return; }
    flushDraftBeforeLeave(); // 대기 중인 초안을 먼저 저장 (게시 전 초안은 그 날짜에 남아 있다가 돌아오면 복원)
    loadCurrent(date);
  }

  /* ───────────────────────── 미리보기 (/tv · /wod 렌더러 이식) ───────────────────────── */

  function pvEl(tag, cls, text) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text != null) d.textContent = text;
    return d;
  }

  var COACH_TITLE_RE = /\[\s*\d+\s*(?:[-–]\s*[A-Za-z0-9]+)?\s*번\s*\]/;
  var LOGOS = {
    strength: '/tv/logos/strength.png',
    hybrid: '/tv/logos/hybrid.png',
    conditioning: '/tv/logos/conditioning.png',
    special: '/tv/logos/special.png'
  };
  var GENERIC_TITLES = { '정규 수업': 1, '정규수업': 1, '스페셜 클래스': 1, '스페셜클래스': 1, '수업': 1 };

  /* ═════════════════════ WOD 렌더링 (/tv 규칙 이식) ═════════════════════ */

  function isCoachProgramTitle(t) {
    return COACH_TITLE_RE.test(String(t || ''));
  }

  function logoFor(ct) {
    var s = String(ct || '');
    if (/스페셜|special/i.test(s)) return LOGOS.special;
    if (/스트렝스|strength/i.test(s)) return LOGOS.strength;
    if (/하이브리드|hybrid/i.test(s)) return LOGOS.hybrid;
    if (/컨디셔닝|conditioning/i.test(s)) return LOGOS.conditioning;
    return LOGOS.special;
  }

  function segClass(text) {
    var cls = '';
    if (/^\((?:다부위|부위)/.test(text)) cls = ' aside';
    else if (/^\*/.test(text)) cls = ' muted';
    else if (/^※/.test(text)) cls = ' noteish';
    if (/^(?:remain\s*time|cash[\s-]?(?:out|in)|buy[\s-]?in|time\s*cap)\b/i.test(text)) cls += ' cut';
    return cls;
  }

  // 여러 단어로 된 동작명·형식 표현 — 단어 사이 공백을 줄바꿈 금지 공백(NBSP)으로 묶는다.
  // (한 줄 폭보다 긴 덩어리는 relaxWideChunks()가 단어 경계에서 다시 풀어 준다)
  var GLUE_PHRASE_RES = [
    // 맨몸·짐네스틱
    /\bHand-Release\s+Push[\s-]?ups?\b/gi,
    /\bHandstand\s+Push[\s-]+ups?\b/gi,
    /\bMuscle[\s-]+ups?\b/gi,
    /\bPull[\s-]+ups?\b/gi,
    /\bPush[\s-]+ups?\b/gi,
    /\bAbMat\s+Sit[\s-]+ups?\b/gi,
    /\bSit[\s-]+ups?\b/gi,
    /\bCross\s+V\s*-?\s*ups?\b/gi,
    /\bAlt\.?\s+V\s*-?\s*ups?\b/gi,
    /\bV\s*-?\s*ups?\b/gi,
    /\bChest[\s-]+to[\s-]+Bar\b/gi,
    /\bToes?[\s-]+to[\s-]+Bars?\b/gi,
    /\bone\s+leg\s+T2B\b/gi,
    /\bRing\s+Rows?\b/gi,
    /\bRing\s+Dips?\b/gi,
    /\bTricep\s+Dips?\b/gi,
    /\bBanded\s+Rows?\b/gi,
    /\bBand\s+upright\s+Rows?\b/gi,
    /\bupright\s+Rows?\b/gi,
    /\bBand\s+Pull[\s-]+Apart\b/gi,
    /\bPull[\s-]+Apart\b/gi,
    /\bBroad\s+Jumps?\b/gi,
    /\bBurpee\s+Broad\s+Jump\b/gi,
    /\bBurpee\s+Bar\s+touch\b/gi,
    /\bBurpee\s+Chest\s+touch\b/gi,
    /\bBurpee\s+on\s+the\s+Plate\b/gi,
    /\bBurpees?\s+over\s+the\s+KB\b/gi,
    /\bBurpees?\s+Over\s+(?:Bar|Plate|DB)\b/gi,
    /\bBurpee\s+Box\s+Jump\b/gi,
    /\bHalf\s+Burpee\b/gi,
    /\bSynchro\s+Burpees?\b/gi,
    /\bBar\s+Touch\b/gi,
    /\bChest\s+Touch\b/gi,
    /\bShuttle\s+Run\b/gi,
    /\b(?:Sled\s+)?Sutt?le\s+run\b/gi,
    /\bBox\s+Jump(?:[\s-]*over)?\b/gi,
    /\bBox\s+Step[\s-]?ups?\b/gi,
    /\bBox\s+Step[\s-]?over\b/gi,
    /\bStep[\s-]?ups?\b/gi,
    /\bStep[\s-]?over\b/gi,
    /\bJump(?:ing)?\s+Lunges?\b/gi,
    /\bJump\s+Squats?\b/gi,
    /\bPlate\s+in[\s-]out\s+Jump\s+Squats?\b/gi,
    /\bSynchro\s+Air\s+Squats?\b/gi,
    /\bAir\s+Squats?\b/gi,
    /\bSquat\s+Hold\b/gi,
    /\bWall\s+Balls?(?:\s+Shots?)?\b/gi,
    /\bWall\s+Sit\b/gi,
    /\bRope\s+Climbs?\b/gi,
    /\bBear\s+(?:Hug|Crawl)s?\b/gi,
    /\b(?:Double|Single)\s+Unders?\b/gi,
    /\bFlutter\s+Kicks?\b/gi,
    /\bHollow\s+Hold\b/gi,
    /\bPlank\s+Hold\b/gi,
    /\bPlank\s+Shoulder\s+Taps?\b/gi,
    /\bWeighted\s+Plank\b/gi,
    /\bDead\s+Hang\b/gi,
    /\b(?:Heavy\s+)?Farmer'?s\s+Carry\b/gi,
    /\bWalking\s+Lunges?\b/gi,
    /\bMountain\s+Climbers?\b/gi,
    /\bJumping\s+Jacks?\b/gi,
    /\bTuck\s+ups?\b/gi,
    /\bGlute\s+Bridges?\b/gi,
    /\bMedball\s+Slams?\b/gi,
    /\b(?:Floor\s+)?Leg\s+Raises?\b/gi,
    /\bHigh\s+Pulls?\b/gi,
    /\bSprint\s+Run\b/gi,
    /\bSled\s+(?:Push|Pull)\b/gi,
    // 바벨·덤벨·케틀벨
    /\bBack\s+Squats?\b/gi,
    /\bFront\s+Squats?\b/gi,
    /\bOverhead\s+Squats?\b/gi,
    /\bGobl[eo]t\s+Squats?\b/gi,
    /\bSumo\s+Squats?\b/gi,
    /\bNarrow\s+Squats?\b/gi,
    /\bBulgarian\s+Split\s+Squats?\b/gi,
    /\bSplit\s+Squats?\b/gi,
    /\bRomanian\s+Deadlifts?\b/gi,
    /\bSingle[\s-]+leg\s+RDLs?\b/gi,
    /\bConventional\s+Deadlifts?\b/gi,
    /\bSumo\s+Deadl\w*\b/gi,
    /\bClose[\s-]+Grip\s+Bench\s+Press\b/gi,
    /\bIncline\s+Bench\s+Press\b/gi,
    /\bIncline\s+Press\b/gi,
    /\bBench\s+Press\b/gi,
    /\bPush\s+Press\b/gi,
    /\bStrict\s+Press\b/gi,
    /\bShoulder\s+Press\b/gi,
    /\bFloor\s+Press\b/gi,
    /\bPendlay\s+Row\b/gi,
    /\bT\s*-?\s*bar\s+Rows?\b/gi,
    /\b(?:DB|KB|BB)\s+Curl(?:\/Extension)?\b/gi,
    /\bBent[\s-]+Over\s+Rows?\b/gi,
    /\bSeesaw\s+Rows?\b/gi,
    /\bAlt\.?\s+Gorilla\s+Rows?\b/gi,
    /\bGorilla\s+Rows?\b/gi,
    /\bSumo\s+Rows?\b/gi,
    /\bHammer\s+Curls?\b/gi,
    /\bPlate\s+Snatch\b/gi,
    /\bHang\s+Snatch\b/gi,
    /\bPower\s+Snatch\b/gi,
    /\b(?:Hang\s+|Power\s+|Squat\s+)?Clean\s+&\s+Press(?:\s*\/\s*Jerk)?\b/gi,
    /\b(?:Hang\s+|Power\s+|Squat\s+)?Clean\s+&\s+Jerk\b/gi,
    /\bHang\s+Clean\b/gi,
    /\bPower\s+Clean\b/gi,
    /\bSquat\s+Clean\b/gi,
    /\bZercher\s+Squats?\b/gi,
    /\bHip\s+Thrusters?\b/gi,
    /\bDevil\s+Press\b/gi,
    /\bRussian\s+Swings?\b/gi,
    /\bRussian\s+Twists?\b/gi,
    /\bAmerican\s+Swings?\b/gi,
    /\bGoblet\s+Lunges?\b/gi,
    /\bAlt\.?\s+Reverse\s+Lunges?\b/gi,
    /\bReverse\s+Lunges?\b/gi,
    /\bAlternating\s+Lunges?\b/gi,
    /\bFront\s+Lunges?\b/gi,
    /\bOverhead\s+Lunges?\b/gi,
    /\bSki\s+Erg\b/gi,
    /\b(?:Echo|Assault|Air)\s+Bike\b/gi,
    /\bDeadball\s+Over\s+Shoulder\b/gi,
    /\bD-?ball\s+over\s+Shoulder\b/gi,
    /\bOver\s+Shoulder\b/gi,
    /\bDeadball\s+Ground[\s-]+to[\s-]+Shoulder\b/gi,
    /\bDeadball\s+Squat\s+Clean\b/gi
  ];

  // 동작명·괄호가 어색하게 끊기지 않도록 붙여 쓸 곳의 공백을 줄바꿈 금지 공백으로 바꾼다
  function glue(s) {
    var NB = '\u00a0';
    s = String(s)
      .replace(/\([^()]{1,24}\)/g, function (m) { return m.replace(/ /g, NB); })      // 짧은 괄호는 한 덩어리
      .replace(/ +(→|↔) +/g, ' $1' + NB)                                             // 넘치면 "→ 다음 동작" 이 통째로 다음 줄로
      .replace(/\b(\d+(?:\/\d+)?(?:m|cal|min|sec|s)?)\s+(?=[A-Za-z])/g, '$1' + NB)    // 20 KB, 10m Burpee, 30sec Hollow
      .replace(/\b(KB|DB|BB|MB)\s+(?=[A-Za-z])/g, '$1' + NB)                          // KB Plate, DB Push
      .replace(/\b(MAX|Max|Heavy)\s+(?=[A-Za-z])/g, '$1' + NB)                        // MAX Plank Hold, Heavy KB Swing
      .replace(/\b(Team)\s+(of)\s+(\d+)\b/gi, '$1' + NB + '$2' + NB + '$3')           // Team of 3
      .replace(/\b(Part)\s+([0-9A-Z])\b/g, '$1' + NB + '$2')                          // Part 1 / Part A
      .replace(/\b(\d+)\s+(Parts?)\b/gi, '$1' + NB + '$2')                            // 2 Parts
      .replace(/\b(\d+\s*(?:min|mins|sec|secs|hr|hrs|h|m|s))\s+(on|off)\b/gi, '$1' + NB + '$2') // 10min ON, 50sec on
      .replace(/\b(on|off)\s+([x×])\s+(\d+)\b/gi, '$1' + NB + '$2' + NB + '$3')       // OFF × 4R, off x 4
      .replace(/\b(YG|IG)\s+(\d+\s*(?:sec|secs|min|mins))\b/gi, '$1' + NB + '$2')     // YG 50sec / IG 50sec
      .replace(/\b([Cc]al)\s+(Erg|Row|Ski|Bike|Run)\b/g, '$1' + NB + '$2')            // MAX cal Erg, cal Row
      .replace(/\b(For)\s+(Time)\b/gi, '$1' + NB + '$2');
    GLUE_PHRASE_RES.forEach(function (re) {
      // 동작명 안의 하이픈(T-bar, Step-up, Hand-Release …)은 줄바꿈 금지 하이픈으로 — 하이픈 뒤에서 끊기지 않게
      s = s.replace(re, function (m) { return m.replace(/\s*-\s*/g, '\u2011').replace(/\s+/g, NB); });
    });
    // 마지막 짧은 단어가 혼자 남지 않게 (붙인 덩어리가 길어지면 그대로 둔다)
    return s.replace(/([^ \t\n]+) ([^ \t\n]{1,6})$/, function (m, prev, last) {
      return prev.length + last.length <= 13 ? prev + NB + last : m;
    });
  }

  // 중량·스케일 괄호인지 판별 — kg/lb/cal 또는 숫자/숫자 스케일("20/15/10", "M:20/F:15" 등).
  // "(8m ON / 1m OFF × 4R)" 같은 시간·라운드 형식은 제외한다.
  function isSpecParen(part) {
    var inner = String(part).slice(1, -1);
    if (/(?:kg|lbs?|cal)\b/i.test(inner)) return true;
    if (/(?:×|↔|\b(?:on|off|min|mins|sec|secs|round|rounds|rest)\b)/i.test(inner)) return false;
    if (/\s\/\s/.test(inner)) return false;
    return /\d\s*(?:[MFmf남여]\s*[:：]?\s*)?\/\s*(?:[MFmf남여]\s*[:：]?\s*)?\d/.test(inner);
  }

  // 짧은 괄호 묶음 "(2x22.5/15/10kg)" 은 nowrap span으로 한 덩어리 — Safari가 "(" 뒤에서 줄을 끊어 괄호만 남기는 것 방지
  function appendTx(seg, text) {
    var tx = pvEl('span', 'tx');
    String(glue(text)).split(/(\([^()]{1,24}\))/g).forEach(function (part) {
      if (!part) return;
      if (/^\([^()]{1,24}\)$/.test(part)) tx.appendChild(pvEl('span', 'nw' + (isSpecParen(part) ? ' spec' : ''), part));
      else tx.appendChild(document.createTextNode(part));
    });
    seg.appendChild(tx);
  }

  var CUT_LABEL_RE = /^((?:remain\s*time|cash[\s-]?(?:out|in)|buy[\s-]?in|time\s*cap)\s*:?)(?:\s+(.*))?$/i;

  // "A: 250m Row" / "B&C: ..." 는 역할(A:)을 따로 세워 두 번째 줄이 동작명 아래에 맞도록 한다
  function fillText(seg, text) {
    var m = /^([A-D](?:\s*[&,\/]\s*[A-D])*\s*:)\s*(.+)$/.exec(text);
    if (m) {
      seg.className += ' has-role';
      var role = pvEl('span', 'role');
      role.appendChild(pvEl('b', null, m[1].replace(/\s*:$/, '')));
      seg.appendChild(role);
      appendTx(seg, m[2]);
    } else {
      var cm = CUT_LABEL_RE.exec(text);
      if (cm) {
        seg.appendChild(pvEl('span', 'cut-label', cm[1]));
        if (cm[2]) appendTx(seg, cm[2]);
      } else {
        appendTx(seg, text);
      }
    }
  }

  function appendSegs(parent, segs, withFirstMark) {
    segs.forEach(function (text, i) {
      var seg = pvEl('div', 'seg' + segClass(text));
      if (i === 0 && withFirstMark) {
        seg.appendChild(pvEl('span', 'mark', withFirstMark));
      } else if (parent.classList.contains('ln-num') && withFirstMark) {
        seg.appendChild(pvEl('span', 'mark ghost', withFirstMark)); // 이어지는 줄 들여쓰기
      }
      // 번호 목록이든 subline·문단이든 'A:'·'B&C:' 는 같은 역할 배지로 보여 준다
      fillText(seg, text);
      parent.appendChild(seg);
    });
  }

  // 상단 제목(예: '상체 Focus · Team of 3 · 10min on / 1min off x 3')은 '·'와 '|' 자리에서 조각을 나눠
  // '상체 Focus' / 'Team of 3' / '10min on / 1min off x 3' 처럼 한 조각을 한 줄로 보여 준다. 앞뒤 구분 기호는 버린다.
  function splitTitle(title) {
    return String(title)
      .split(/\s*[·|]\s*/)
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return !!s; });
  }

  // 제목 속 시간 덩어리가 좁은 화면에서 어중간하게 끊기지 않도록 안쪽 공백을 줄바꿈 금지 공백으로 묶는다
  function glueTitle(s) {
    var NB = '\u00a0';
    var out = String(s)
      .replace(/\b(Team)\s+(of)\s+(\d+)\b/gi, '$1' + NB + '$2' + NB + '$3')
      .replace(/(\d+\s*(?:min|mins|sec|secs|hr|hrs|h|m|s))\s+(on|off)\b/gi, '$1' + NB + '$2')
      .replace(/\b(on|off)\s+([x×])\s+(\d+)\b/gi, '$1' + NB + '$2' + NB + '$3')
      .replace(/\b([Ee]\d+\s*M(?:OM)?)\s+(\d+\s*min)\b/g, '$1' + NB + '$2')
      .replace(/\b([A-Z]{2,3})\s+(\d+\s*(?:sec|secs|min|mins))\b/g, '$1' + NB + '$2') // YG 50sec / IG 50sec
      .replace(/\b(Time\s*Cap:?)\s+(.+)$/i, function (m, label, rest) {
        return label.replace(/\s+/g, NB) + NB + rest;
      })
      .replace(/\b(For)\s+(Time)\b/gi, '$1' + NB + '$2');
    GLUE_PHRASE_RES.forEach(function (re) {
      out = out.replace(re, function (m) { return m.replace(/\s*-\s*/g, '\u2011').replace(/\s+/g, NB); });
    });
    return out;
  }

  function buildTitle(title) {
    var parts = splitTitle(title);
    if (!parts.length) return null;
    var wrap = pvEl('div', 'ln ln-title');
    parts.forEach(function (part, i) {
      if (i) wrap.appendChild(document.createTextNode('\n'));
      wrap.appendChild(pvEl('span', 'title-line', glueTitle(part)));
    });
    return wrap;
  }

  function renderLine(line) {
    var kind = (line && line.kind) || 'paragraph';
    var text = line && line.text != null ? String(line.text) : '';

    if (kind === 'blank') return pvEl('div', 'ln ln-blank');

    if (kind === 'note') {
      var nt = text.trim();
      if (!nt) return pvEl('div', 'ln ln-blank');
      return pvEl('div', 'ln ln-note', nt);
    }

    // 시트 본문의 "A: … | B&C: …" 는 '|' 자리에서 줄을 나눈다. "(다부위: …)" 설명은 작은 줄로 뺀다
    var segs = [];
    text.replace(/\r\n?/g, '\n').split(/\n|\|/).forEach(function (s) {
      s = s.trim();
      if (!s) return;
      var sm = /^(.+?)\s*(\((?:다부위|부위)[^)]*\))$/.exec(s);
      if (sm) segs.push(sm[1], sm[2]); else segs.push(s);
    });
    if (!segs.length) return pvEl('div', 'ln ln-blank');

    if (kind === 'paragraph' || kind === 'subline') {
      var p = pvEl('div', 'ln ' + (kind === 'subline' ? 'ln-sub' : 'ln-p'));
      appendSegs(p, segs, null);
      return p;
    }
    if (kind === 'heading') {
      var hd = pvEl('div', 'ln ln-head');
      appendSegs(hd, segs, null);
      return hd;
    }

    var depth = Math.max(0, Number(line.depth) || 0);
    var cls = 'ln ln-list';
    var mark = '';
    if (kind === 'numbered') {
      cls += ' ln-num';
      mark = depth >= 1 ? String(line.number || 1) + ')' : String(line.number || 1) + '.';
    } else if (kind === 'lettered') {
      cls += ' ln-num ln-lettered';
      mark = String(line.label || 'A') + '.';
    } else if (kind === 'bulleted') {
      cls += ' ln-bul';
      mark = '•';
    } else if (kind === 'todo') {
      cls += ' ln-bul';
      mark = line.checked ? '☑' : '☐';
    } else {
      cls += ' ln-num';
      mark = '';
    }
    if (depth >= 1 && kind !== 'lettered') cls += ' d' + Math.min(depth, 2);
    var wrap = pvEl('div', cls);
    appendSegs(wrap, segs, mark);
    return wrap;
  }

  /* ───── 긴 붙임 덩어리 풀기 (TV /tv 의 relaxWideChunks 이식) ─────
   * glue()가 줄바꿈 금지 공백(NBSP)으로 묶은 덩어리가 한 줄 폭보다 넓으면,
   * overflow-wrap: break-word 가 단어 중간을 자르게 된다. 그런 덩어리만 다시 단어 경계에서
   * 풀어(최소 줄 수 · 가장 고른 분배) 어느 단어도 중간에서 잘리지 않게 한다. */
  var measureProbe = null;
  var NBSP_RE_SRC = '[^ \t\n\u00a0]+(?:\u00a0[^ \t\n\u00a0]+)+';

  function measureTextWidth(text, el) {
    if (!measureProbe) {
      measureProbe = document.createElement('span');
      measureProbe.setAttribute('aria-hidden', 'true');
      measureProbe.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;white-space:nowrap;pointer-events:none;';
    }
    if (measureProbe.parentNode !== el) el.appendChild(measureProbe);
    measureProbe.textContent = text;
    var rect = measureProbe.getBoundingClientRect();
    return rect.width;
  }

  // 덩어리 안에서 동작명 표현(Pull up, Back Squat …)의 안쪽 경계는 되도록 자르지 않는다 (1 = 표현 내부 경계)
  function phraseCutPenalties(words) {
    var n = words.length;
    var cuts = [];
    for (var c = 0; c < n - 1; c++) cuts.push(0);
    if (n < 2) return cuts;
    var text = words.join(' ');
    var starts = [], ends = [], pos = 0;
    for (var i = 0; i < n; i++) { starts.push(pos); ends.push(pos + words[i].length); pos = ends[i] + 1; }
    GLUE_PHRASE_RES.forEach(function (re) {
      re.lastIndex = 0;
      var m;
      while ((m = re.exec(text))) {
        if (!m[0]) { re.lastIndex++; continue; }
        var ms = m.index, me = m.index + m[0].length;
        for (var b = 0; b < n - 1; b++) {
          if (ms < ends[b] && me > starts[b + 1]) cuts[b] = 1;
        }
      }
      re.lastIndex = 0;
    });
    return cuts;
  }

  // 한 덩어리(단어 배열)를 줄 폭에 맞게 나눈다 — ① 동작명 표현을 가로지르는 자르기 최소 → ② 줄 수 최소 → ③ 가장 고른 분배
  function splitChunkToWidth(words, avail, el) {
    var n = words.length;
    if (n < 2) return [words];
    var w = [];
    for (var i = 0; i < n; i++) {
      w[i] = [];
      for (var j = i; j < n; j++) w[i][j] = measureTextWidth(words.slice(i, j + 1).join(' '), el);
    }
    var cuts = phraseCutPenalties(words);
    var gCnt = new Array(n + 1), maxW = new Array(n + 1), pen = new Array(n + 1);
    gCnt[n] = 0; maxW[n] = 0; pen[n] = 0;
    for (var i2 = n - 1; i2 >= 0; i2--) {
      gCnt[i2] = Infinity; maxW[i2] = Infinity; pen[i2] = Infinity;
      for (var j2 = i2; j2 < n; j2++) {
        if (j2 > i2 && w[i2][j2] > avail) break; // 한 단어만 남은 줄은 그대로 둔다
        var cp = pen[j2 + 1] + (j2 < n - 1 ? cuts[j2] : 0);
        var cg = 1 + gCnt[j2 + 1];
        var cw = Math.max(w[i2][j2], maxW[j2 + 1]);
        if (cp < pen[i2] || (cp === pen[i2] && (cg < gCnt[i2] || (cg === gCnt[i2] && cw < maxW[i2])))) {
          pen[i2] = cp; gCnt[i2] = cg; maxW[i2] = cw;
        }
      }
    }
    var out = [], idx = 0;
    while (idx < n) {
      var end = idx;
      for (var j3 = idx; j3 < n; j3++) {
        if (j3 > idx && w[idx][j3] > avail) break;
        var cp3 = pen[j3 + 1] + (j3 < n - 1 ? cuts[j3] : 0);
        var cg3 = 1 + gCnt[j3 + 1];
        var cw3 = Math.max(w[idx][j3], maxW[j3 + 1]);
        if (cp3 === pen[idx] && cg3 === gCnt[idx] && cw3 <= maxW[idx] + 0.01) { end = j3; break; }
      }
      out.push(words.slice(idx, end + 1));
      idx = end + 1;
    }
    return out;
  }

  // 요소가 놓인 한 줄의 폭 — inline 요소(.tx 안쪽 span.nw 등)는 가장 가까운 블록 조상의 content 너비를 쓴다
  function blockWidthOf(el, rootEl) {
    var e = el;
    while (e && e !== rootEl) {
      if (getComputedStyle(e).display !== 'inline') {
        var r = e.getBoundingClientRect();
        if (r.width > 0) return r.width;
      }
      e = e.parentElement;
    }
    return rootEl ? rootEl.clientWidth : 0;
  }

  // 본문의 NBSP 덩어리 중 한 줄 폭을 넘는 것만 단어 사이를 일반 공백으로 되돌린다.
  // nowrap 괄호(.nw)도 한 줄보다 넓으면 nowrap 을 풀어 같은 방식으로 나눈다.
  function relaxWideChunks(rootEl) {
    if (!rootEl || !rootEl.firstChild) return false;
    var NB = '\u00a0';
    var re = new RegExp(NBSP_RE_SRC, 'g');
    var changed = false;
    var nws = rootEl.querySelectorAll('.nw');
    for (var k = 0; k < nws.length; k++) {
      var nw = nws[k];
      if (getComputedStyle(nw).whiteSpace !== 'nowrap') continue;
      var bw = blockWidthOf(nw, rootEl);
      var nwW = nw.getBoundingClientRect().width;
      if (bw > 0 && nwW > bw + 0.01) { nw.style.whiteSpace = 'normal'; changed = true; }
    }
    var walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, null);
    var tn;
    while ((tn = walker.nextNode())) {
      var val = tn.nodeValue;
      if (!val || val.indexOf(NB) === -1) continue;
      var el = tn.parentElement;
      if (!el || getComputedStyle(el).whiteSpace === 'nowrap') continue; // 아직 nowrap 인 span(.nw)·cut-label 등은 그대로 둔다
      var avail = blockWidthOf(el, rootEl);
      if (!(avail > 0)) continue;
      re.lastIndex = 0;
      var out = '', last = 0, m;
      while ((m = re.exec(val))) {
        var chunk = m[0];
        if (measureTextWidth(chunk, el) <= avail + 0.01) continue;
        var groups = splitChunkToWidth(chunk.split(NB), avail, el);
        if (groups.length < 2) continue;
        out += val.slice(last, m.index) + groups.map(function (g) { return g.join(NB); }).join(' ');
        last = m.index + chunk.length;
        changed = true;
      }
      if (last > 0) {
        out += val.slice(last);
        tn.nodeValue = out;
      }
    }
    if (measureProbe && measureProbe.parentNode) measureProbe.parentNode.removeChild(measureProbe);
    return changed;
  }

  /* ── 본문 안의 포맷(형식) 줄 — /api/wod.js 와 같은 규칙. 회원 화면에서 베이지·살짝 작게 강조한다 ── */
  var FORMAT_LINE_RE = /(team\s+of\s*\d|for\s*time|for\s*reps|\bEMOM\b|\bE\d+M(?:OM)?\b|\bAMRAP\b|time\s*cap|\d+\s*min(?:ute)?s?\s*on\b|\bEvery\s+\d|\d+\s*(?:min|m)\s*on\s*\/|\bTabata\b|\bChipper\b|\bRounds?\b\s*\d|on\s+the\s+minute|\d+\s*min(?:ute)?s?\s*AMRAP)/i;
  function isWodFormatLine(text) {
    var t = String(text == null ? '' : text).trim();
    if (!t) return false;
    if (/^(?:\d+|[A-Z])[.)]\s+/.test(t)) return false;
    return FORMAT_LINE_RE.test(t);
  }

  /* ── 편집 중인 제목·본문을 시트 본문과 같은 규칙으로 줄(line)로 나눈다 (/api/wod.js sheetBodyToLines 와 동일) ── */
  function sheetBodyToLines(bodyText) {
    var raw = String(bodyText == null ? '' : bodyText).replace(/\r\n?/g, '\n');
    var lines = [];
    var inNote = false;
    var rawLines = raw.split('\n');
    for (var i = 0; i < rawLines.length; i++) {
      var line = rawLines[i].replace(/\s+$/, '');
      var t = line.trim();
      if (!t) { lines.push({ kind: 'blank' }); continue; }
      if (/^[\u2500\u2501\u2014\u2013\-_=]{3,}$/.test(t)) { inNote = true; continue; }
      if (inNote || /^※/.test(t)) { lines.push({ kind: 'note', text: t }); continue; }
      var m;
      if ((m = /^(\d+)\s*[.)]\s+(.*)$/.exec(t))) { lines.push({ kind: 'numbered', number: Number(m[1]), text: m[2] }); continue; }
      if ((m = /^([A-Z])[.)]\s+(.*)$/.exec(t))) { lines.push({ kind: 'lettered', label: m[1], text: m[2] }); continue; }
      if ((m = /^[•·▪◦●]\s*(.*)$/.exec(t))) { lines.push({ kind: 'bulleted', text: m[1] }); continue; }
      if (/^\s{2,}/.test(line)) { lines.push({ kind: 'subline', text: t }); continue; }
      if (isWodFormatLine(t)) { lines.push({ kind: 'paragraph', text: t, fmt: true }); continue; }
      lines.push({ kind: 'paragraph', text: t });
    }
    var start = 0, end = lines.length;
    while (start < end && lines[start].kind === 'blank') start++;
    while (end > start && lines[end - 1].kind === 'blank') end--;
    return lines.slice(start, end);
  }

  var previewOpen = true;
  var previewTimer = null;

  function schedulePreview() {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(function () { previewTimer = null; renderPreview(); }, 80);
  }

  function setPreviewOpen(open) {
    previewOpen = !!open;
    el.previewBody.hidden = !previewOpen;
    el.previewToggle.setAttribute('aria-expanded', previewOpen ? 'true' : 'false');
    el.previewToggle.textContent = previewOpen ? '접기' : '펼치기';
    if (previewOpen) renderPreview();
  }

  function renderPreview() {
    if (!el.previewLines) return;
    if (el.previewBody && el.previewBody.hidden) return; // 접혀 있으면 펼칠 때 다시 그린다

    var isSpecial = state.tab === 'special';
    var ct = isSpecial ? '스페셜 클래스' : String(el.typeInput.value || '').trim();
    var title = String(el.titleInput.value || '').trim();
    var bodyText = el.bodyInput.value || '';

    el.previewLogo.src = logoFor(ct);
    el.previewLogo.alt = ct || '데이오브 트레이닝';
    el.previewClass.textContent = ct;
    el.previewMeta.hidden = !ct;

    var linesEl = el.previewLines;
    while (linesEl.firstChild) linesEl.removeChild(linesEl.firstChild);

    var lines = sheetBodyToLines(bodyText);

    // 로고가 이미 수업 종류를 말해 주므로 본문 첫 줄의 같은 말은 지우고, 괄호 안 부위(상체 Focus 등)만 남긴다
    var focus = '';
    var fi = 0;
    while (fi < lines.length && lines[fi] && lines[fi].kind === 'blank') fi++;
    if (lines[fi] && (lines[fi].kind === 'paragraph' || lines[fi].kind === 'heading')) {
      var parts = String(lines[fi].text || '').split('\n');
      var fm = /^\s*(컨디셔닝|스트렝스|하이브리드)\s*(?:\((.*)\))?\s*$/.exec(parts[0]);
      if (fm && logoFor(fm[1]) === logoFor(ct)) {
        focus = (fm[2] || '').trim();
        parts.shift();
        if (parts.join('').trim()) lines[fi] = { kind: lines[fi].kind, text: parts.join('\n') };
        else lines.splice(fi, 1);
        while (lines.length && lines[0].kind === 'blank') lines.shift();
      }
    }

    var hasText = lines.some(function (l) { return l && l.kind !== 'blank' && String(l.text || '').trim(); });

    if (!hasText && !title && !ct) {
      linesEl.appendChild(pvEl('p', 'pv-empty', '제목과 운동 본문을 입력하면 TV·회원 화면 모습으로 여기에 미리 보여요.'));
      return;
    }
    if (!hasText) {
      // 본문 없는 날 (휴강 등): 큰 안내 한 줄 — 시트 TITLE 은 코치 전용이라 보여 주지 않는다
      var center = pvEl('div', 'pv-center');
      center.appendChild(pvEl('div', 'big', /휴강|휴무|휴관/.test(ct) ? ct : '등록된 WOD가 없습니다'));
      center.appendChild(pvEl('div', 'subdate', dateLabelText(state.date)));
      linesEl.appendChild(center);
      return;
    }

    // 시트 TITLE 행은 코치 전용 — 정규·스페셜 모두 회원 화면 미리보기에서는 숨긴다
    if (focus) linesEl.appendChild(pvEl('div', 'ln ln-focus', focus));

    var inSub = false;      // "• 5R Rotate:" 아래의 번호는 하위 항목
    var inHead = true;      // 첫 목록이 나오기 전 = 팀·시간 형식 줄
    var bulletSub = false;  // 불릿(•) 아래로 이어지는 하위 줄 — 불릿 본문 시작선에 맞춘다
    lines.forEach(function (line) {
      var kind = line && line.kind;
      if (kind === 'numbered' && inSub) line = { kind: kind, number: line.number, text: line.text, depth: 1 };
      else if (kind === 'bulleted') inSub = /:\s*$/.test(line.text || '');
      else inSub = false;
      if (kind === 'numbered' || kind === 'lettered' || kind === 'bulleted') inHead = false;
      var node = renderLine(line);
      if (kind === 'subline' && bulletSub) node.className += ' under-bul';
      if (kind === 'bulleted') bulletSub = true;
      else if (kind !== 'subline' && kind !== 'blank') bulletSub = false;
      if ((line && line.fmt) || (inHead && kind === 'paragraph' && /(\d\s*min|AMRAP|EMOM|E\d+MOM|For Time|Team of|ON\s*\/)/i.test(line.text || ''))) node.className += ' ln-format';
      linesEl.appendChild(node);
    });
    relaxWideChunks(linesEl);
  }

  function clearNode(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  /* ═════════════ 동작명 자동완성 · 표기 정리 · 전후 등장 이력 ═════════════
   * 사전·표기 규칙·토큰 추출·전후 계산은 /edit/movements.js (window.DOT_MOVEMENTS)에 있다.
   * 원칙: 코치가 치는 동안 본문을 몰래 고치지 않는다. 자동완성은 고른 후보를 누를 때,
   * 표기 정리는 ‘정리하기’를 누를 때만 동작 토큰 범위를 바꾼다. */
  var MOV = window.DOT_MOVEMENTS || null;
  var RANGE_MAX = MOV ? MOV.RANGE_MAX_DAYS : 42;

  /* ── 자동완성 ── */
  function acSupports() { return !!(MOV && el.acList && el.bodyInput); }

  function closeAutocomplete() {
    state.ac.open = false;
    state.ac.items = [];
    state.ac.active = -1;
    state.ac.context = null;
    detachAcPointer();
    state.ac.pointer = null;
    if (el.acList) { el.acList.hidden = true; clearNode(el.acList); el.acList.classList.remove('is-floating', 'is-above'); el.acList.style.cssText = ''; }
    if (el.bodyInput) {
      el.bodyInput.setAttribute('aria-expanded', 'false');
      el.bodyInput.removeAttribute('aria-activedescendant');
    }
  }

  /* 후보 목록 위치 — 좁은 화면(모바일)은 가시 영역(키보드 위) 하단 고정 컴팩트 패널,
   * 넓은 화면(≥960px)은 본문 아래/위 공간을 보고 자동으로 뒤집는다. */
  function positionAutocomplete() {
    var list = el.acList;
    if (!list || list.hidden || !state.ac.open) return;
    var vv = window.visualViewport;
    var visTop = vv ? vv.offsetTop : 0;
    var visH = vv ? vv.height : window.innerHeight;
    var visBottom = visTop + visH;
    if (window.innerWidth < 960) {
      list.classList.add('is-floating');
      list.classList.remove('is-above');
      list.style.position = 'fixed';
      list.style.left = '8px';
      list.style.right = '8px';
      list.style.bottom = 'auto';
      var maxH = Math.max(200, Math.min(360, Math.round(visH * 0.6)));
      list.style.maxHeight = maxH + 'px';
      var h = list.offsetHeight || maxH;
      var top = Math.round(visBottom - h - 8);
      var minTop = Math.round(visTop + 8);
      if (top < minTop) top = minTop;
      list.style.top = top + 'px';
      return;
    }
    list.classList.remove('is-floating');
    list.style.position = '';
    list.style.left = '';
    list.style.right = '';
    list.style.top = '';
    list.style.bottom = '';
    list.style.maxHeight = '';
    var taRect = el.bodyInput.getBoundingClientRect();
    var need = Math.min(list.scrollHeight || 0, 350);
    var below = window.innerHeight - taRect.bottom - 14;
    var above = taRect.top - 14;
    var placeAbove = below < Math.min(need, 220) && above > below;
    var avail = placeAbove ? above : below;
    list.style.maxHeight = Math.max(120, Math.min(350, Math.floor(avail))) + 'px';
    list.classList.toggle('is-above', placeAbove);
  }

  function acHintFor(name) {
    var h = state.history;
    if (h.status === 'loading') return { text: '이력 불러오는 중…', warn: false };
    if (h.status === 'ready' && h.index) {
      var occ = MOV.occurrenceFor(h.index, name, state.date);
      return { text: MOV.formatOccurrenceHint(occ), warn: !!occ.warn };
    }
    return { text: '', warn: false };
  }

  function renderAutocomplete() {
    var list = el.acList;
    if (!list) return;
    clearNode(list);
    if (!state.ac.open || !state.ac.items.length) {
      list.hidden = true;
      el.bodyInput.setAttribute('aria-expanded', 'false');
      el.bodyInput.removeAttribute('aria-activedescendant');
      return;
    }
    state.ac.items.forEach(function (it, i) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ac-item' + (i === state.ac.active ? ' is-active' : '');
      btn.id = 'acItem' + i;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', i === state.ac.active ? 'true' : 'false');
      btn.setAttribute('data-index', String(i));
      var main = document.createElement('span');
      main.className = 'ac-main';
      var nm = document.createElement('span');
      nm.className = 'ac-name';
      nm.textContent = it.name;
      main.appendChild(nm);
      if (it.fromAlias && it.alias) {
        var al = document.createElement('span');
        al.className = 'ac-alias';
        al.textContent = it.alias;
        main.appendChild(al);
      }
      btn.appendChild(main);
      var hint = it.isTerm ? { text: '구조 용어', warn: false } : acHintFor(it.name);
      var hs = document.createElement('span');
      hs.className = 'ac-hint' + (hint.warn ? ' is-warn' : '');
      hs.textContent = hint.text;
      btn.appendChild(hs);
      list.appendChild(btn);
    });
    var foot = document.createElement('div');
    foot.className = 'ac-foot';
    foot.setAttribute('role', 'presentation');
    var f1 = document.createElement('span'); f1.textContent = '↑↓ 이동 · Enter/Tab 선택 · Esc 닫기';
    var f2 = document.createElement('span'); f2.textContent = '동작명만 바뀌어요';
    foot.appendChild(f1); foot.appendChild(f2);
    list.appendChild(foot);
    list.hidden = false;
    el.bodyInput.setAttribute('aria-expanded', 'true');
    if (state.ac.active >= 0) el.bodyInput.setAttribute('aria-activedescendant', 'acItem' + state.ac.active);
    else el.bodyInput.removeAttribute('aria-activedescendant');
    positionAutocomplete();
  }

  function updateAutocomplete() {
    if (!acSupports()) return;
    if (document.activeElement !== el.bodyInput) { if (state.ac.open) closeAutocomplete(); return; }
    if (state.ac.muted) { if (state.ac.open) closeAutocomplete(); return; }
    var ta = el.bodyInput;
    var res = MOV.suggest(ta.value, ta.selectionStart, { limit: 8 });
    if (!res || !res.items || !res.items.length) { if (state.ac.open) closeAutocomplete(); return; }
    var keepName = (state.ac.open && state.ac.active >= 0 && state.ac.items[state.ac.active]) ? state.ac.items[state.ac.active].name : null;
    state.ac.context = res.context;
    state.ac.items = res.items;
    state.ac.open = true;
    var idx = -1;
    if (keepName) {
      for (var i = 0; i < res.items.length; i++) if (res.items[i].name === keepName) { idx = i; break; }
    }
    state.ac.active = idx;
    renderAutocomplete();
  }

  function moveActive(delta) {
    var n = state.ac.items.length;
    if (!n) return;
    var cur = state.ac.active;
    state.ac.active = cur < 0 ? (delta > 0 ? 0 : n - 1) : (cur + delta + n) % n;
    renderAutocomplete();
    var act = el.acList.querySelector('.ac-item.is-active');
    if (act && act.scrollIntoView) {
      try { act.scrollIntoView({ block: 'nearest' }); } catch (e) {}
    }
  }

  function selectAutocomplete(index) {
    var it = state.ac.items[index];
    if (!it) return;
    var ta = el.bodyInput;
    var rep = MOV.replacementFor(ta.value, ta.selectionStart, it.name);
    if (!rep) { closeAutocomplete(); return; }
    var newCaret = rep.start + rep.insert.length;
    try { ta.setRangeText(rep.insert, rep.start, rep.end, 'end'); }
    catch (e) { ta.value = ta.value.slice(0, rep.start) + rep.insert + ta.value.slice(rep.end); }
    try { ta.setSelectionRange(newCaret, newCaret); } catch (e2) {}
    state.ac.muted = true;
    closeAutocomplete();
    refreshAfterBodyEdit();
    try { ta.focus(); } catch (e3) {}
  }

  /* 선택·표기 정리처럼 스크립트로 본문을 바꾼 직후: 미리보기·이력·배너를 바로 다시 그린다 */
  function refreshAfterBodyEdit() {
    markDirty();
    if (previewTimer) { clearTimeout(previewTimer); previewTimer = null; }
    if (histTimer) { clearTimeout(histTimer); histTimer = null; }
    renderPreview();
    renderHistory();
    updateNormalizeBanner();
    updateNumberBanner();
    updateAutoNoteBanner();
    updateTypoChips();
    updateMemoWarnings();
  }

  /* ── 오타 1탭 제안 (v1.9.0) — 4글자 이상 영문 단어가 사전 동작/용어와 1~2글자 차이일 때만 칩으로 제안. 자동 교체 없음 ── */
  function updateTypoChips() {
    if (!el.typoChips || !el.bodyInput) return;
    if (!MOV || typeof MOV.typoSuggestions !== 'function') { el.typoChips.hidden = true; clearNode(el.typoChips); return; }
    var list = MOV.typoSuggestions(el.bodyInput.value || '', { limit: 6 });
    clearNode(el.typoChips);
    if (!list.length) { el.typoChips.hidden = true; return; }
    el.typoChips.hidden = false;
    list.forEach(function (s) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'typo-chip';
      btn.setAttribute('data-start', String(s.start));
      btn.setAttribute('data-end', String(s.end));
      btn.setAttribute('data-suggestion', s.suggestion);
      btn.setAttribute('aria-label', s.word + ' → ' + s.suggestion + ' 바꾸기');
      btn.textContent = s.word + ' → ' + s.suggestion + '?'; // 단어는 textContent 로만
      el.typoChips.appendChild(btn);
    });
  }
  /** 칩을 누를 때만 그 단어 하나를 바꾼다 (자동 교체 금지). */
  function applyTypoSuggestion(btn) {
    if (!btn || !el.bodyInput) return;
    var start = Number(btn.getAttribute('data-start'));
    var end = Number(btn.getAttribute('data-end'));
    var suggestion = btn.getAttribute('data-suggestion') || '';
    var ta = el.bodyInput;
    var text = ta.value || '';
    if (!isFinite(start) || !isFinite(end) || start < 0 || end < start || end > text.length || !suggestion) { updateTypoChips(); return; }
    var caret = start + suggestion.length;
    try { ta.setRangeText(suggestion, start, end, 'end'); }
    catch (e) { ta.value = text.slice(0, start) + suggestion + text.slice(end); }
    try { ta.setSelectionRange(caret, caret); } catch (e2) {}
    state.ac.muted = true;
    closeAutocomplete();
    refreshAfterBodyEdit();
    try { ta.focus(); } catch (e3) {}
  }

  /* ── 메모 줄 ※ 누락 경고 (v1.10.0 규칙 7) — 자동 삽입 금지 · 누를 때만 그 줄 앞에 ※ 를 붙인다 ── */
  function updateMemoWarnings() {
    if (!el.memoWarn || !el.bodyInput) return;
    var box = el.memoWarn;
    clearNode(box);
    if (!MOV || typeof MOV.memoWarnings !== 'function') { box.hidden = true; return; }
    var list = MOV.memoWarnings(el.bodyInput.value || '');
    if (!list.length) { box.hidden = true; return; }
    box.hidden = false;
    var label = document.createElement('span');
    label.className = 'memo-warn-label';
    label.textContent = '※ 누락';
    box.appendChild(label);
    var max = 3;
    list.slice(0, max).forEach(function (w) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'memo-chip';
      btn.setAttribute('data-start', String(w.start));
      var shortText = w.text.length > 22 ? w.text.slice(0, 22) + '…' : w.text;
      btn.setAttribute('aria-label', '메모 줄 앞에 ※ 붙이기: ' + w.text);
      btn.textContent = '※ ' + shortText;
      box.appendChild(btn);
    });
    if (list.length > max) {
      var more = document.createElement('span');
      more.className = 'memo-warn-more';
      more.textContent = '+' + (list.length - max) + '줄';
      box.appendChild(more);
    }
  }
  /** 경고 칩을 누를 때만 그 줄 첫 글자 앞에 '※ ' 를 붙인다 (자동 삽입 금지). */
  function applyMemoPrefix(btn) {
    if (!btn || !el.bodyInput) return;
    var start = Number(btn.getAttribute('data-start'));
    var ta = el.bodyInput;
    var text = ta.value || '';
    if (!isFinite(start) || start < 0 || start > text.length || text.slice(start, start + 1) === '※') { updateMemoWarnings(); return; }
    var ins = '※ ';
    var caret = start + ins.length;
    try { ta.setRangeText(ins, start, start, 'end'); }
    catch (e) { ta.value = text.slice(0, start) + ins + text.slice(start); }
    try { ta.setSelectionRange(caret, caret); } catch (e2) {}
    state.ac.muted = true;
    closeAutocomplete();
    refreshAfterBodyEdit();
    try { ta.focus(); } catch (e3) {}
  }

  /* ── 표기 정리 배너 (누를 때만 바꾼다) ── */
  function hideNormBanner() { if (el.normalizeBanner) el.normalizeBanner.hidden = true; }

  function updateNormalizeBanner() {
    if (!MOV || !el.normalizeBanner) return;
    var text = el.bodyInput.value || '';
    var n = state.norm;
    if (n.applied && n.applied.text === text) {
      el.normalizeBanner.hidden = false;
      el.normSummary.textContent = n.applied.count + '곳을 정리했어요';
      clearNode(el.normChanges);
      el.normChanges.hidden = true;
      el.normApplyBtn.hidden = true;
      el.normUndoBtn.hidden = false;
      el.normDismissBtn.hidden = false;
      return;
    }
    if (n.applied && n.applied.text !== text) n.applied = null;
    if (n.dismissed === text) { hideNormBanner(); return; }
    if (!String(text).trim()) { hideNormBanner(); return; }
    var res = MOV.normalizeWithChanges(text);
    if (!res.count) { hideNormBanner(); return; }
    el.normalizeBanner.hidden = false;
    el.normSummary.textContent = res.count + '곳을 통일할 수 있어요';
    el.normChanges.hidden = false;
    clearNode(el.normChanges);
    var max = 4;
    res.changes.slice(0, max).forEach(function (c) {
      var sp = document.createElement('span');
      sp.className = 'norm-change';
      sp.textContent = c.label + (c.count > 1 ? ' ×' + c.count : '');
      el.normChanges.appendChild(sp);
    });
    if (res.changes.length > max) {
      var more = document.createElement('span');
      more.className = 'norm-change';
      more.textContent = '+' + (res.changes.length - max) + '종';
      el.normChanges.appendChild(more);
    }
    el.normApplyBtn.hidden = false;
    el.normUndoBtn.hidden = true;
    el.normDismissBtn.hidden = false;
  }

  function applyNormalize() {
    if (!MOV) return;
    var ta = el.bodyInput;
    var old = ta.value || '';
    var res = MOV.normalizeWithChanges(old);
    if (!res.count) return;
    var caret = ta.selectionStart || 0;
    var next = res.text;
    var delta = next.length - old.length;
    try { ta.setRangeText(next, 0, old.length, 'end'); }
    catch (e) { ta.value = next; }
    var pos = Math.max(0, Math.min(next.length, caret + delta));
    try { ta.setSelectionRange(pos, pos); } catch (e2) {}
    state.norm.applied = { text: next, count: res.count, undoText: old };
    state.norm.dismissed = '';
    state.ac.muted = true;
    closeAutocomplete();
    refreshAfterBodyEdit();
  }

  function undoNormalize() {
    var a = state.norm.applied;
    if (!a) return;
    var ta = el.bodyInput;
    var cur = ta.value || '';
    try { ta.setRangeText(a.undoText, 0, cur.length, 'end'); }
    catch (e) { ta.value = a.undoText; }
    try { ta.setSelectionRange(a.undoText.length, a.undoText.length); } catch (e2) {}
    state.norm.applied = null;
    state.norm.dismissed = '';
    state.ac.muted = true;
    closeAutocomplete();
    refreshAfterBodyEdit();
  }

  function dismissNormalize() {
    var text = el.bodyInput.value || '';
    state.norm.dismissed = text;
    if (state.norm.applied && state.norm.applied.text === text) state.norm.applied = null;
    hideNormBanner();
  }

  /* ── 번호 매기기 배너 (표기 정리와 별개 · 누를 때만 바꾼다) ──
   * 들여쓰기 없는 '-', '•', '–' 목록이 같은 블록에 2개 이상일 때만 제안한다.
   * 변경 전/후 미리보기를 보여 주고, '번호 매기기'를 누를 때만 적용. 되돌리기·숨기기 제공. */
  function hideNumberBanner() { if (el.numberBanner) el.numberBanner.hidden = true; }

  function updateNumberBanner() {
    if (!MOV || !MOV.numberLists || !el.numberBanner) return;
    var text = el.bodyInput.value || '';
    var n = state.num;
    if (n.applied && n.applied.text === text) {
      el.numberBanner.hidden = false;
      el.numSummary.textContent = n.applied.count + '줄을 번호로 바꿨어요';
      el.numPreview.hidden = true;
      clearNode(el.numPreview);
      var after = MOV.numberLists(text);
      if (after.skippedMixed > 0) {
        el.numNote.hidden = false;
        el.numNote.textContent = '기존 번호가 섞여 건너뜀' + (after.skippedMixed > 1 ? ' ×' + after.skippedMixed : '');
      } else {
        el.numNote.hidden = true;
        el.numNote.textContent = '';
      }
      el.numApplyBtn.hidden = true;
      el.numUndoBtn.hidden = false;
      el.numDismissBtn.hidden = false;
      return;
    }
    if (n.applied && n.applied.text !== text) n.applied = null;
    if (n.dismissed === text) { hideNumberBanner(); return; }
    if (!String(text).trim()) { hideNumberBanner(); return; }
    var res = MOV.numberLists(text);
    if (!res.hasSuggestion) { hideNumberBanner(); return; }
    el.numberBanner.hidden = false;
    el.numUndoBtn.hidden = true;
    el.numDismissBtn.hidden = false;
    if (res.count > 0) {
      el.numSummary.textContent = res.count + '줄을 번호(1. 2. …)로 바꿀 수 있어요';
      clearNode(el.numPreview);
      var max = 6;
      res.changes.slice(0, max).forEach(function (c) {
        var pair = document.createElement('div');
        pair.className = 'num-pair';
        var b = document.createElement('div');
        b.className = 'num-before';
        b.textContent = c.before;
        var a = document.createElement('div');
        a.className = 'num-after';
        a.textContent = c.after;
        pair.appendChild(b);
        pair.appendChild(a);
        el.numPreview.appendChild(pair);
      });
      if (res.changes.length > max) {
        var more = document.createElement('div');
        more.className = 'num-more';
        more.textContent = '+' + (res.changes.length - max) + '줄 더';
        el.numPreview.appendChild(more);
      }
      el.numPreview.hidden = false;
      el.numApplyBtn.hidden = false;
    } else {
      // 바꿀 목록은 없고 기존 번호와 섞인 묶음만 있음 → 건너뜀 안내
      el.numSummary.textContent = '바꿀 목록이 없어요';
      el.numPreview.hidden = true;
      clearNode(el.numPreview);
      el.numApplyBtn.hidden = true;
    }
    if (res.skippedMixed > 0) {
      el.numNote.hidden = false;
      el.numNote.textContent = '기존 번호가 섞여 건너뜀' + (res.skippedMixed > 1 ? ' ×' + res.skippedMixed : '');
    } else {
      el.numNote.hidden = true;
      el.numNote.textContent = '';
    }
  }

  function applyNumbering() {
    if (!MOV || !MOV.numberLists) return;
    var ta = el.bodyInput;
    var old = ta.value || '';
    var res = MOV.numberLists(old);
    if (!res.count) return;
    var caret = ta.selectionStart || 0;
    var next = res.text;
    var delta = next.length - old.length;
    try { ta.setRangeText(next, 0, old.length, 'end'); }
    catch (e) { ta.value = next; }
    var pos = Math.max(0, Math.min(next.length, caret + delta));
    try { ta.setSelectionRange(pos, pos); } catch (e2) {}
    state.num.applied = { text: next, count: res.count, undoText: old };
    state.num.dismissed = '';
    state.ac.muted = true;
    closeAutocomplete();
    refreshAfterBodyEdit();
  }

  function undoNumbering() {
    var a = state.num.applied;
    if (!a) return;
    var ta = el.bodyInput;
    var cur = ta.value || '';
    try { ta.setRangeText(a.undoText, 0, cur.length, 'end'); }
    catch (e) { ta.value = a.undoText; }
    try { ta.setSelectionRange(a.undoText.length, a.undoText.length); } catch (e2) {}
    state.num.applied = null;
    state.num.dismissed = '';
    state.ac.muted = true;
    closeAutocomplete();
    refreshAfterBodyEdit();
  }

  function dismissNumbering() {
    var text = el.bodyInput.value || '';
    state.num.dismissed = text;
    if (state.num.applied && state.num.applied.text === text) state.num.applied = null;
    hideNumberBanner();
  }

  /* ── 저장 시 or Rest 안내 자동 삽입 배지 (v1.8.0) ──
   * 본문에 or Rest 가 있고 아직 ※ or Rest 안내가 없으면 배지로 미리 알리고,
   * 저장을 누른 순간에만 본문 끝에 구분선 + ※ 문구를 붙인다 (입력 중에는 몰래 고치지 않는다).
   * '이번 저장은 빼기' 체크는 다음 저장 1회만 건너뛴다. */
  function orRestPlanFor(body) {
    if (MOV && MOV.planOrRestNote) {
      try { return MOV.planOrRestNote(body); } catch (e) {}
    }
    return { hasOrRest: false, already: false, needed: false, text: String(body == null ? '' : body) };
  }
  var AUTO_NOTE_BODY_MAX = 5000;   // api/wod-edit.js BODY_MAX · SPECIAL_BODY_MAX 와 동일 (글자 수 = 유니코드 코드포인트)
  function autoNoteCharLen(s) {
    var t = String(s == null ? '' : s);
    if (typeof Array.from === 'function') { try { return Array.from(t).length; } catch (e) {} }
    return t.length;
  }
  function updateAutoNoteBanner() {
    var tabOk = state.tab === 'wod' || state.tab === 'special';
    var text = (tabOk && el.bodyInput) ? (el.bodyInput.value || '') : '';
    var plan = orRestPlanFor(text);
    var visible = !!(plan.needed && el.formFields && !el.formFields.hidden && tabOk);
    var skip = !!state.autoNote.skip;
    if (el.autoNoteBanner) {
      el.autoNoteBanner.hidden = !visible;
      el.autoNoteBanner.classList.toggle('is-skip', skip);
    }
    if (el.previewAutoNoteBadge) el.previewAutoNoteBadge.hidden = !(visible && !skip);
    if (!visible) {
      if (el.autoNoteWarn) el.autoNoteWarn.hidden = true;
      return;
    }
    if (el.autoNoteTitle) el.autoNoteTitle.textContent = skip ? '이번 저장은 or Rest 안내를 자동 추가하지 않아요' : '저장 시 or Rest 안내 자동 추가';
    if (el.autoNotePreview) {
      el.autoNotePreview.hidden = skip;
      var tail = plan.text;
      var srcTrim = String(text).replace(/\s+$/, '');
      if (srcTrim && tail.indexOf(srcTrim) === 0) tail = tail.slice(srcTrim.length).replace(/^\n+/, '');
      el.autoNotePreview.textContent = skip ? '' : tail;
    }
    if (el.autoNoteWarn) {
      // 저장할 본문(안내를 붙인 결과)이 5000자를 넘으면 저장 버튼을 누르기 전에 배너에서 미리 알린다 (L3)
      var finalText = skip ? String(text == null ? '' : text) : plan.text;
      var finalLen = autoNoteCharLen(finalText);
      var over = finalLen > AUTO_NOTE_BODY_MAX;
      el.autoNoteWarn.hidden = !over;
      if (over) {
        var overBy = finalLen - AUTO_NOTE_BODY_MAX;
        el.autoNoteWarn.textContent = skip
          ? ('본문이 ' + finalLen + '자로 ' + AUTO_NOTE_BODY_MAX + '자 제한을 넘어요. ' + overBy + '자 이상 줄여 주세요.')
          : ('안내를 붙이면 본문이 ' + finalLen + '자가 되어 ' + AUTO_NOTE_BODY_MAX + '자 제한을 넘어요. ' + overBy + '자 이상 줄이거나 ‘이번 저장은 빼기’를 체크해 주세요.');
      } else {
        el.autoNoteWarn.textContent = '';
      }
    }
    if (el.autoNoteSkipInput) el.autoNoteSkipInput.checked = skip;
  }
  /** 저장 직전 본문에 or Rest 안내를 붙인다 — '이번 저장 1회 해제'는 체크 유지, 저장 성공 시에만 해제한다 (M1) */
  function applyAutoNoteForSave(body) {
    var plan = orRestPlanFor(body);
    var use = !!(plan.needed && !state.autoNote.skip);
    return use ? { body: plan.text, added: true } : { body: body, added: false };
  }

  /* ── 전후 등장 이력 (±4주) ──
   * /api/wod?from=&to=&bodies=1 로 앞뒤 4주(각 28일)를 한 번씩만 받아 메모리에 캐시한다.
   * 저장하면 그 날짜가 걸린 범위만 버리고 다시 불러온다. 실패해도 편집·저장은 막지 않는다. */
  var histTimer = null;
  var rangeCache = {};
  // 저장 직후 이력 패널이 옛값을 보여 주지 않게 하는 로컬 오버라이드 (날짜 → { body, title, classType, stamp })
  // /api/wod 범위 응답은 CDN s-maxage=120 · stale-while-revalidate=60 이고 서버 메모리 캐시도 90~120초라
  // 저장 직후 재조회가 옛 본문을 돌려받을 수 있다. 방금 저장한 본문으로 그 날짜만 덮어쓴다.
  var savedBodies = {};
  var SAVED_OVERRIDE_TTL_MS = 5 * 60 * 1000;

  function applySavedOverrides(from, to, days) {
    var now = Date.now();
    Object.keys(savedBodies).forEach(function (d) {
      var o = savedBodies[d];
      if (!o || now - o.stamp > SAVED_OVERRIDE_TTL_MS) { try { delete savedBodies[d]; } catch (e) {} return; }
      if (d < from || d > to) return;
      var base = days[d] || { ok: true, date: d, holiday: false, special: false, specialTitle: '' };
      days[d] = Object.assign({}, base, {
        date: d,
        classType: o.classType != null ? o.classType : base.classType,
        title: o.title != null ? o.title : base.title,
        body: o.body,
        hasBody: !!String(o.body || '').trim()
      });
    });
    return days;
  }

  function scheduleHistory() {
    if (histTimer) clearTimeout(histTimer);
    histTimer = setTimeout(function () { histTimer = null; renderHistory(); }, 140);
  }

  function historyWindowsFor(date) {
    if (MOV) return MOV.historyWindows(date);
    return [
      { from: addDays(date, -28), to: addDays(date, -1) },
      { from: addDays(date, 1), to: addDays(date, 28) }
    ];
  }

  function fetchHistoryRange(from, to) {
    var key = from + '|' + to;
    if (rangeCache[key]) return rangeCache[key];
    var url = '/api/wod?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to) + '&bodies=1';
    // 범위에 최근 저장한 날이 걸리면 캐시 우회 파라미터를 붙여 CDN·서버 메모리 캐시부터 피한다 (api/wod.js 가 fresh 를 처리)
    var now = Date.now();
    Object.keys(savedBodies).forEach(function (d) {
      var o = savedBodies[d];
      if (o && now - o.stamp <= SAVED_OVERRIDE_TTL_MS && from <= d && d <= to) url += '&fresh=' + o.stamp;
    });
    var p = fetch(url, { method: 'GET', headers: { 'Accept': 'application/json' }, cache: 'no-store' })
      .then(function (res) {
        return parseJsonSafe(res).then(function (j) {
          var ok = !!(res.ok && j && j.ok);
          var days = (ok && j.days && typeof j.days === 'object') ? j.days : {};
          if (ok) days = applySavedOverrides(from, to, days);
          return { ok: ok, status: res.status, days: days };
        });
      })
      .catch(function () { return { ok: false, status: 0, days: {} }; });
    rangeCache[key] = p;
    p.then(function (r) { if (!r.ok) { try { delete rangeCache[key]; } catch (e) {} } });
    return p;
  }

  function invalidateHistoryForDate(date) {
    Object.keys(rangeCache).forEach(function (k) {
      var p = k.split('|');
      if (p[0] <= date && date <= p[1]) { try { delete rangeCache[k]; } catch (e) {} }
    });
    if (state.history.key === date) {
      state.history.key = '';
      state.history.status = 'idle';
      state.history.days = null;
      state.history.index = null;
    }
  }

  function loadHistory(date) {
    if (!MOV) return;
    if (state.history.key === date && (state.history.status === 'loading' || state.history.status === 'ready')) {
      renderHistory();
      return;
    }
    state.history = { key: date, status: 'loading', days: null, index: null, failed: 0, open: null, openDir: null };
    renderHistory();
    var wins = historyWindowsFor(date);
    Promise.all(wins.map(function (w) { return fetchHistoryRange(w.from, w.to); })).then(function (results) {
      if (state.history.key !== date) return; // 그새 다른 날짜로 옮겨감
      var days = {};
      var failed = 0;
      results.forEach(function (r) {
        if (!r || !r.ok) { failed++; return; }
        var ds = r.days || {};
        Object.keys(ds).forEach(function (k) {
          if (k === date) return; // 편집 중인 날짜 자신은 이전/다음에서 뺀다
          var x = ds[k];
          if (!x || x.holiday) return;
          var body = (x.body != null && x.body !== '') ? x.body : (x.preview || '');
          if (!body || !String(body).trim()) return;
          days[k] = { date: k, classType: x.classType || '', title: x.title || '', body: body };
        });
      });
      if (state.history.key !== date) return;
      state.history.failed = failed;
      state.history.days = days;
      state.history.status = (results.length && failed === results.length) ? 'error' : 'ready';
      try { state.history.index = MOV.buildOccurrenceIndex(days); }
      catch (e) { state.history.index = { byMovement: {}, dayCount: 0 }; }
      renderHistory();
      if (state.ac.open) renderAutocomplete(); // 열려 있는 자동완성의 이력 힌트 갱신
    });
  }

  function historyDateLabel(date) {
    var p = dateParts(date);
    return p.m + '/' + p.d + ' (' + WEEK_KO[p.w] + ')';
  }

  function buildHistoryDetail(dir, o) {
    var box = document.createElement('div');
    box.className = 'hist-detail';
    var head = document.createElement('div');
    head.className = 'hist-detail-head';
    head.textContent = (dir === 'prev' ? '이전 등장 · ' : '다음 등장 · ') + historyDateLabel(o.date) +
      (o.classType ? ' · ' + o.classType : '') + ' · ' + (dir === 'prev' ? o.gap + '일 전' : o.gap + '일 후');
    box.appendChild(head);
    if (o.title) box.appendChild(pvEl('div', 'hist-detail-title', o.title));
    var snips = Array.isArray(o.snippets) ? o.snippets : [];
    if (!snips.length) {
      box.appendChild(pvEl('div', 'hist-more', '그날 WOD 본문에서 이 동작이 들어간 문장을 찾지 못했어요.'));
    } else {
      var ul = document.createElement('ul');
      ul.className = 'hist-snips';
      snips.forEach(function (s) { var li = document.createElement('li'); li.textContent = s; ul.appendChild(li); });
      box.appendChild(ul);
    }
    var more = document.createElement('div');
    more.className = 'hist-more';
    var a = document.createElement('a');
    a.className = 'hist-jump';
    a.href = '/wod?date=' + encodeURIComponent(o.date);
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = '그날 WOD 보기 →';
    more.appendChild(a);
    box.appendChild(more);
    return box;
  }

  function buildHistoryRow(name, occ) {
    var h = state.history;
    var row = document.createElement('div');
    row.className = 'hist-row';
    row.setAttribute('data-movement', name);

    var top = document.createElement('div');
    top.className = 'hist-top';
    top.appendChild(pvEl('span', 'hist-name', name));
    var warnText = MOV.occurrenceWarning(occ);
    if (warnText) top.appendChild(pvEl('span', 'hist-warn', warnText));
    row.appendChild(top);

    var dates = document.createElement('div');
    dates.className = 'hist-dates';
    ['prev', 'next'].forEach(function (dir) {
      var o = occ[dir];
      if (!o) {
        dates.appendChild(pvEl('span', 'hist-none', dir === 'prev' ? '← 이전 없음' : '다음 없음 →'));
        return;
      }
      var isOpen = (h.open === name && h.openDir === dir);
      var isErg = MOV && MOV.isErgName ? MOV.isErgName(name) : (MOV && MOV.ERG_NAMES && MOV.ERG_NAMES.indexOf(name) >= 0);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hist-date' + (!isErg && o.gap <= MOV.WARN_DAYS ? ' is-warn' : '');
      btn.setAttribute('data-dir', dir);
      btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      btn.appendChild(document.createTextNode((dir === 'prev' ? '← ' : '') + shortMD(o.date) + ' '));
      btn.appendChild(pvEl('span', 'hist-gap', '· ' + (dir === 'prev' ? o.gap + '일 전' : o.gap + '일 후')));
      btn.appendChild(document.createTextNode(dir === 'prev' ? ' ' : ' → '));
      btn.appendChild(pvEl('span', 'hist-caret', isOpen ? '▲' : '▼'));
      btn.addEventListener('click', function () {
        if (state.history.open === name && state.history.openDir === dir) {
          state.history.open = null; state.history.openDir = null;
        } else {
          state.history.open = name; state.history.openDir = dir;
        }
        renderHistory();
      });
      dates.appendChild(btn);
    });
    row.appendChild(dates);
    if (h.open === name && h.openDir && occ[h.openDir]) {
      row.appendChild(buildHistoryDetail(h.openDir, occ[h.openDir]));
    }
    return row;
  }

  function shortMD(iso) { return MOV ? MOV.shortDate(iso) : iso; }

  function renderHistory() {
    var body = el.historyBody;
    if (!body) return;
    clearNode(body);
    if (!MOV) return;
    var h = state.history;
    if (h.status === 'loading') { el.histMeta.textContent = '±4주 · 불러오는 중'; }
    else if (h.status === 'error') { el.histMeta.textContent = '±4주 · 불러오기 실패'; }
    else { el.histMeta.textContent = '±4주'; }

    if (h.status === 'loading') {
      var st = document.createElement('div');
      st.className = 'hist-state';
      var sp = document.createElement('span');
      sp.className = 'spinner';
      sp.setAttribute('aria-hidden', 'true');
      st.appendChild(sp);
      st.appendChild(document.createTextNode('앞뒤 4주 WOD를 불러오는 중…'));
      body.appendChild(st);
      return;
    }
    if (h.status === 'error') {
      var st2 = document.createElement('div');
      st2.className = 'hist-state';
      st2.appendChild(document.createTextNode('전후 이력을 불러오지 못했어요. 편집·저장은 그대로 할 수 있어요.'));
      var rb = document.createElement('button');
      rb.type = 'button';
      rb.className = 'hist-retry';
      rb.textContent = '다시 시도';
      rb.addEventListener('click', function () {
        state.history.key = '';
        state.history.status = 'idle';
        loadHistory(state.date);
      });
      st2.appendChild(rb);
      body.appendChild(st2);
      return;
    }
    if (h.status === 'idle') {
      body.appendChild(pvEl('p', 'hist-empty', '날짜를 불러오면 앞뒤 4주 등장 이력을 보여드려요.'));
      return;
    }

    var found = MOV.detectMovements(el.bodyInput.value || '');
    if (!found.length) {
      body.appendChild(pvEl('p', 'hist-empty', '본문에 동작을 적으면 앞뒤 4주(±28일)에 언제 나왔는지 여기에 보여요.'));
      return;
    }
    if (h.failed > 0) {
      body.appendChild(pvEl('p', 'hist-note', '일부 기간을 불러오지 못해 비어 있는 이력이 있어요.'));
    }
    var warnCount = 0;
    var frag = document.createDocumentFragment();
    found.forEach(function (f) {
      var occ = MOV.occurrenceFor(h.index, f.name, state.date);
      if (occ.warn) warnCount++;
      frag.appendChild(buildHistoryRow(f.name, occ));
    });
    body.appendChild(frag);
    el.histMeta.textContent = '±4주 · 동작 ' + found.length + '개' + (warnCount ? ' · 3일 내 재등장 ' + warnCount : '');
  }

  /* ═════════════ 월간 보기 (3번째 탭, 주기화) ═════════════
   * 항상 월요일 시작 ~ 토요일 끝 (일요일 제외, 4주=27일·8주=55일).
   * 데이터는 기존 /api/wod?from=&to=&bodies=1 범위 조회를 그대로 쓰고,
   * 동작 추출·등장 인덱스는 /edit/movements.js(window.DOT_MOVEMENTS)를 재사용한다.
   * 저장 직후에는 ±4주 이력과 같은 로컬 오버라이드(savedBodies)를 덮어 써서
   * CDN 2분 캐시·서버 메모리 캐시와 무관하게 방금 저장한 내용과 집계가 바로 반영된다. */
  var CYCLE_SPAN_KEY = 'dot_edit_cycle_weeks';
  var CYCLE_DOW = ['일', '월', '화', '수', '목', '금', '토'];
  var CYCLE_TOP_N = 12;
  var CYCLE_BASE_TYPES = ['스트렝스', '컨디셔닝', '하이브리드', '스페셜', '휴강'];
  var CYCLE_TYPE_CLASS = {
    '스트렝스': 'cy-t-strength',
    '컨디셔닝': 'cy-t-conditioning',
    '하이브리드': 'cy-t-hybrid',
    '스페셜': 'cy-t-special',
    '휴강': 'cy-t-off'
  };
  // 장비 세팅 2종 (KEY · 라벨) — 감지·연속성 판정은 movements.js detectEquipment · equipmentContinuity (v1.8.2 로프 제거 · 랜드마인 라벨 통일)
  var CYCLE_EQUIP_KINDS = [
    { key: 'sled', label: '슬레드' },
    { key: 'landmine', label: '랜드마인' }
  ];
  var cycleCache = {};   // 'from|to' → { at, days, staleAt }
  var cycleReqSeq = 0;
  var cycleSearchTimer = null;
  var cycle = {
    weeks: 4,        // 기본 4주(월간) — 저장된 값(4/8)이 있으면 아래에서 덮어쓴다
    anchor: '',      // 표시 범위 첫 주의 월요일 (YYYY-MM-DD)
    status: 'idle',  // idle | loading | ready | error
    error: '',
    key: '',
    days: null,      // 현재 범위의 API 원본 days (오버라이드는 렌더 사본에만)
    filterType: '',
    query: '',
    movement: '',    // TOP 막대에서 고른 동작 (검색창과 연동)
    equipFilter: '', // 장비 세팅 범례에서 고른 장비 키 ('' | sled | landmine)
    hideErg: true,   // 주요 동작에서 에르그(Ski/Bike/Row/Run/Erg) 제외 여부 — 2026-12-27 대표: 기본값 에르그 제외
    summaryOpen: false, // 모바일에서 요약 펼침 여부 (기본 접힘 · 데스크톱은 CSS 로 항상 펼침)
    freshNext: false,   // 다음 주기화 조회를 fresh 로 강제할지 (스페셜 저장 직후)
    scrollThisWeek: false, // '오늘' 클릭 후 모바일에서 이번 주 카드로 스크롤할지
    koCache: null,   // 한국어 검색어 → 날짜 집합 캐시
    index: null,
    model: null,
    inline: null,    // PC 넓은 화면 월간 보기 셀 인라인 편집 상태 { date, title, body, ... }
    inlineLoading: '', // M5: 인라인 편집을 열기 전 그 날짜를 fresh 로 다시 읽는 중인 날짜
    inlineSeq: 0
  };
  /** 스페셜 저장 등으로 주기화 데이터가 바뀌었을 때 메모리 캐시를 비우고 다음 조회를 fresh 로 만든다 */
  function clearCycleCache() {
    cycleCache = {};
    cycle.freshNext = true;
  }
  (function () {
    try {
      var savedWeeks = parseInt(localStorage.getItem(CYCLE_SPAN_KEY), 10);
      if (savedWeeks === 1 || savedWeeks === 4 || savedWeeks === 8) cycle.weeks = savedWeeks;
    } catch (e) {}
  })();

  /** 그 날짜가 속한 주의 월요일 — 일요일은 격자에 없으므로 다음 주 월요일로 본다 */
  function cycleWeekStart(date) {
    var p = dateParts(date);
    if (p.w === 0) return addDays(date, 1);
    return addDays(date, -(p.w - 1));
  }
  /** 항상 월요일 ~ 마지막 주 토요일 (4주=27일, 8주=55일 ≤ api 최대 63일) */
  function cycleRangeFor(anchor, weeks) {
    return { from: anchor, to: addDays(anchor, weeks * 7 - 2) };
  }
  function cycleKeyOf(from, to) { return from + '|' + to; }
  function cycleTypeClass(type) { return CYCLE_TYPE_CLASS[type] || 'cy-t-other'; }
  function cycleDateLabel(date) {
    var p = dateParts(date);
    return p.y + '. ' + p.m + '. ' + p.d + '. (' + CYCLE_DOW[p.w] + ')';
  }

  /** 하루 → 수업 종류 한 가지. 데이터가 없으면 '' */
  function cycleTypeOf(day) {
    if (!day) return '';
    var ct = String(day.classType || '').trim();
    var title = String(day.title || '');
    if (day.holiday || /휴강|휴무|휴관/.test(ct)) return '휴강';
    var body = day.body != null && day.body !== '' ? String(day.body) : String(day.preview || '');
    if (!ct && !title.trim() && !body.trim() && !day.special) return '';
    var types = [
      { name: '스트렝스', re: /스트렝스|strength/i },
      { name: '컨디셔닝', re: /컨디셔닝|conditioning/i },
      { name: '하이브리드', re: /하이브리드|hybrid/i },
      { name: '스페셜', re: /스페셜|special/i }
    ];
    var best = '', bestPos = Infinity;
    var i, m;
    for (i = 0; i < types.length; i++) { m = types[i].re.exec(ct); if (m && m.index < bestPos) { bestPos = m.index; best = types[i].name; } }
    if (!best) {
      for (i = 0; i < types.length; i++) { m = types[i].re.exec(title); if (m && m.index < bestPos) { bestPos = m.index; best = types[i].name; } }
    }
    if (best) return best;
    if (day.special) return '스페셜';
    return ct ? '기타' : '미지정';
  }

  /** 범위 안에서 방금 저장한 날(오버라이드 TTL 이내)이 있는지 */
  function cycleActiveOverrideInRange(from, to) {
    var now = Date.now();
    var hit = false;
    Object.keys(savedBodies).forEach(function (d) {
      var o = savedBodies[d];
      if (o && now - o.stamp <= SAVED_OVERRIDE_TTL_MS && from <= d && d <= to) hit = true;
    });
    return hit;
  }
  /** 캐시 원본은 건드리지 않고, 범위 안 days 사본에 로컬 오버라이드만 덮어쓴다 */
  function cycleRenderDays() {
    var entry = cycleCache[cycle.key];
    var src = (entry && entry.days) || cycle.days || {};
    var r = cycleRangeFor(cycle.anchor, cycle.weeks);
    var copy = {};
    Object.keys(src).forEach(function (d) {
      if (r.from <= d && d <= r.to) copy[d] = Object.assign({}, src[d]);
    });
    return applySavedOverrides(r.from, r.to, copy);
  }

  function ensureCycleData(force) {
    if (!isValidDate(cycle.anchor)) cycle.anchor = cycleWeekStart(kstToday());
    var r = cycleRangeFor(cycle.anchor, cycle.weeks);
    var key = cycleKeyOf(r.from, r.to);
    cycle.key = key;
    var entry = cycleCache[key];
    // 저장한 뒤 5분(오버라이드 TTL)이 지났으면 오래된 캐시를 다시 받는다
    var stale = !!(entry && entry.staleAt && !cycleActiveOverrideInRange(r.from, r.to));
    if (!force && entry && !stale) {
      cycle.days = entry.days;
      cycle.status = 'ready';
      cycle.error = '';
      cycleBuildModel();
      renderCycle();
      return;
    }
    var seq = ++cycleReqSeq;
    cycle.status = 'loading';
    cycle.error = '';
    cycle.days = null;
    renderCycle();
    var url = '/api/wod?from=' + encodeURIComponent(r.from) + '&to=' + encodeURIComponent(r.to) + '&bodies=1';
    // 새로고침·오래된 캐시 재조회·스페셜 저장 직후는 fresh 를 붙여 CDN·서버 메모리 캐시를 모두 건너뛴다
    var needFresh = force || stale || !!entry || cycle.freshNext;
    cycle.freshNext = false;
    if (needFresh) url += '&fresh=' + Date.now();
    fetch(url, { method: 'GET', headers: { 'Accept': 'application/json' }, cache: 'no-store' })
      .then(function (res) {
        return parseJsonSafe(res).then(function (j) { return { ok: res.ok, status: res.status, json: j }; });
      })
      .then(function (out) {
        if (seq !== cycleReqSeq || key !== cycle.key) return;
        var ok = !!(out.ok && out.json && out.json.ok);
        if (!ok) {
          cycle.status = 'error';
          cycle.error = (out.json && out.json.message) || (out.status ? 'WOD를 불러오지 못했어요. (' + out.status + ')' : 'WOD를 불러오지 못했어요.');
          renderCycle();
          return;
        }
        var days = (out.json.days && typeof out.json.days === 'object') ? out.json.days : {};
        cycleCache[key] = { at: Date.now(), days: days, staleAt: 0 };
        cycle.days = days;
        cycle.status = 'ready';
        cycle.error = '';
        cycleBuildModel();
        renderCycle();
      })
      .catch(function () {
        if (seq !== cycleReqSeq || key !== cycle.key) return;
        cycle.status = 'error';
        cycle.error = '네트워크 오류로 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
        renderCycle();
      });
  }

  /** 저장한 날이 걸린 주기화 캐시를 '오래됨'으로 표시 (오버라이드가 살아 있는 동안은 캐시로 계속 보여 준다) */
  function markCycleStale(date) {
    Object.keys(cycleCache).forEach(function (k) {
      var p = k.split('|');
      if (p[0] <= date && date <= p[1]) cycleCache[k].staleAt = Date.now();
    });
  }

  function cycleIsErgName(name) {
    if (!name) return false;
    if (name === 'Erg') return true;
    return !!(MOV && MOV.isErgName && MOV.isErgName(name));
  }
  /** 버피 계열(Burpee · Half Burpee · Burpee Broad Jump · Burpee Bar Touch · Burpee Over DB · Burpee Over the KB ·
   *  Burpee to Plate · Synchro Burpee)인가 — movements.js 의 그룹 규칙으로 판정한다.
   *  복합 동작(Burpee Box Jump → Burpee + Box Jump)의 Box Jump·Bench Hop 같은 다른 동작은 빼지 않는다. */
  function cycleIsBurpeeName(name) {
    if (!name) return false;
    if (name === 'Burpee') return true;
    return !!(MOV && MOV.isBurpeeFamilyName && MOV.isBurpeeFamilyName(name));
  }
  /** 주기표 기본 제외 대상 — 에르그(Erg·Row·Ski·Run·Bike) + 버피 계열 (v1.8.4: 한 토글로 합침) */
  function cycleIsExcludedName(name) {
    return cycleIsErgName(name) || cycleIsBurpeeName(name);
  }
  /** 동작 인덱스 → 등장 일수 TOP N (exclude 가 true면 에르그·버피 계열 제외) */
  function cycleTopList(index, limit, exclude) {
    var out = [];
    Object.keys((index && index.byMovement) || {}).forEach(function (name) {
      if (exclude && cycleIsExcludedName(name)) return;
      var arr = index.byMovement[name] || [];
      if (arr.length) out.push({ name: name, count: arr.length });
    });
    out.sort(function (a, b) {
      if (b.count !== a.count) return b.count - a.count;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    return limit > 0 ? out.slice(0, limit) : out;
  }

  function cycleBuildModel() {
    var r = cycleRangeFor(cycle.anchor, cycle.weeks);
    var days = cycleRenderDays();
    var dates = [];
    var d = r.from;
    while (d <= r.to) {
      if (dateParts(d).w !== 0) dates.push(d);
      d = addDays(d, 1);
    }
    var typeCounts = {};
    CYCLE_BASE_TYPES.forEach(function (t) { typeCounts[t] = 0; });
    var extraTypes = [];
    var dayInfo = {};
    var indexDays = {};
    var withData = 0;
    var specialDays = 0;
    dates.forEach(function (dt) {
      var raw = days[dt];
      if (!raw) { dayInfo[dt] = { date: dt, type: '', day: null, holiday: false, special: false, specialTitle: '', specialOnly: false }; return; }
      var type = cycleTypeOf(raw);
      var holiday = type === '휴강';
      // 스페셜 클래스 — 정규 WOD와 겹치는 날에도 special/specialInfo 가 붙는다
      var spInfo = raw.specialInfo && typeof raw.specialInfo === 'object' ? raw.specialInfo : null;
      var spTitle = String(raw.specialTitle || (spInfo && spInfo.title) || '').trim();
      var hasSpecial = !!(raw.special || spInfo || type === '스페셜');
      var hasRegular = !!(String(raw.classType || '').trim() || String(raw.title || '').trim() || raw.hasBody || String(raw.body || '').trim());
      var specialOnly = hasSpecial && !hasRegular;
      dayInfo[dt] = {
        date: dt, type: type, day: raw, holiday: holiday,
        special: hasSpecial, specialTitle: spTitle || (specialOnly ? String(raw.preview || '').trim() : ''), specialOnly: specialOnly
      };
      if (!type) return;
      withData++;
      if (hasSpecial) specialDays++;
      if (!Object.prototype.hasOwnProperty.call(typeCounts, type)) { typeCounts[type] = 0; extraTypes.push(type); }
      typeCounts[type]++;
      // 동작 인덱스·TOP 12 는 정규 WOD 본문만 쓴다 (스페셜은 통계를 오염시키지 않는다)
      if (!specialOnly && !holiday) {
        var body = raw.body != null && raw.body !== '' ? raw.body : (raw.preview || '');
        if (String(body || '').trim()) {
          indexDays[dt] = { date: dt, classType: raw.classType || '', title: raw.title || '', body: body, holiday: false };
        }
      }
    });
    // 장비 세팅(슬레드 · 랜드마인) — 정규 WOD의 제목·본문에서만 감지 (v1.8.2 로프 제거 · 랜드마인 라벨 통일)
    // (구분선 줄·※ 안내줄은 movements.js 가 건너뛴다). 앞뒤 1영업일 연속성으로 '단독' 판정.
    // 평일 휴강(휴강·휴무·휴관)은 건너뛰고 그 앞뒤 영업일을 잇는다 (2026-12-29 대표 확인 #35887).
    var equipCounts = { sled: 0, landmine: 0 };
    var equipDays = {};
    var closedDays = {};
    dates.forEach(function (dt) {
      var info = dayInfo[dt];
      var eq = { sled: false, landmine: false };
      if (info && info.holiday) closedDays[dt] = true;
      if (info && info.day && !info.holiday && !info.specialOnly) {
        if (MOV && MOV.detectDayEquipment) { try { eq = MOV.detectDayEquipment(info.day); } catch (e) { eq = { sled: false, landmine: false }; } }
      }
      info.equip = eq;
      info.equipAlone = {};
      if (eq.sled || eq.landmine) equipDays[dt] = eq;
    });
    var equipAlone = {};
    if (MOV && MOV.equipmentContinuity) { try { equipAlone = MOV.equipmentContinuity(equipDays, r.from, r.to, closedDays); } catch (e) { equipAlone = {}; } }
    dates.forEach(function (dt) {
      var info = dayInfo[dt];
      var a = equipAlone[dt] || {};
      CYCLE_EQUIP_KINDS.forEach(function (meta) {
        if (info && info.equip && info.equip[meta.key]) {
          equipCounts[meta.key]++;
          if (a[meta.key]) info.equipAlone[meta.key] = true;
        }
      });
    });
    // '스페셜' 칩 카운트 = 실제 스페셜 보유 일수 (정규 WOD와 겹치는 날도 포함)
    typeCounts['스페셜'] = specialDays;
    var index = { byMovement: {}, dayCount: 0 };
    if (MOV && MOV.buildOccurrenceIndex) {
      try { index = MOV.buildOccurrenceIndex(indexDays); } catch (e) { index = { byMovement: {}, dayCount: 0 }; }
    }
    var fullAll = cycleTopList(index, 0, false);     // 전체 동작 (에르그·버피 포함)
    var fullNoErg = cycleTopList(index, 0, true);    // 전체 동작 (에르그·버피 제외)
    var full = cycle.hideErg ? fullNoErg : fullAll;  // 지금 필터 기준 전체 목록 — TOP 12 아래 개수 확인용
    var topAll = fullAll.slice(0, CYCLE_TOP_N);
    var topNoErg = fullNoErg.slice(0, CYCLE_TOP_N);
    var top = full.slice(0, CYCLE_TOP_N);
    var today = kstToday();
    cycle.index = index;
    cycle.koCache = {};
    cycle.model = {
      from: r.from, to: r.to, dates: dates, dayInfo: dayInfo, days: days,
      typeCounts: typeCounts, extraTypes: extraTypes, withData: withData,
      index: index, top: top, topAll: topAll, topNoErg: topNoErg, full: full, fullCount: full.length, hideErg: cycle.hideErg,
      equipCounts: equipCounts,
      maxCount: full.length ? full[0].count : 0,
      today: today, thisWeek: cycleWeekStart(today)
    };
    return cycle.model;
  }

  /* ── 검색·필터 매칭 ── */
  function cycleNorm(s) {
    var t = String(s == null ? '' : s);
    if (MOV && MOV.normalizeText) { try { t = MOV.normalizeText(t); } catch (e) {} }
    return t.toLowerCase();
  }
  function cycleDayHay(info) {
    var d = (info && info.day) || {};
    var body = d.body != null && d.body !== '' ? d.body : (d.preview || '');
    return cycleNorm((d.classType || '') + '\n' + (d.title || '') + '\n' + body + '\n' + (d.specialTitle || '') + '\n' + (d.specialBody || ''));
  }
  function cycleHayHasToken(hay, rawTok) {
    var tok = String(rawTok || '').toLowerCase();
    if (!tok) return false;
    if (/^[a-z0-9]+$/.test(tok)) {
      var words = hay.match(/[a-z0-9]+/g) || [];
      for (var i = 0; i < words.length; i++) if (words[i].indexOf(tok) === 0) return true;
      return false;
    }
    var nt = cycleNorm(rawTok).trim();
    return hay.indexOf(nt) >= 0 || hay.indexOf(tok) >= 0;
  }
  function cycleFilterTokens() {
    var q = String(cycle.query || '').trim();
    var toks = q ? q.split(/\s+/).map(function (t) {
      return t.replace(/^[^0-9A-Za-z\uAC00-\uD7A3]+|[^0-9A-Za-z\uAC00-\uD7A3]+$/g, '');
    }).filter(Boolean) : [];
    var canon = '';
    if (q && MOV && MOV.canonicalName) { try { canon = MOV.canonicalName(q) || ''; } catch (e) { canon = ''; } }
    return { toks: toks, canon: canon };
  }
  /* 한국어 검색어 → 영문 동작명/토큰 (M1) — movements.js 인덱스의 표준 동작명과 매칭한다 */
  var CYCLE_KO_TERMS = {
    '스쿼트': ['squat'],
    '데드': ['dl', 'deadlift'],
    '데드리프트': ['dl', 'deadlift'],
    '벤치': ['bench'],
    '버피': ['burpee'],
    '런지': ['lunge'],
    '로우': ['row'],
    '풀업': ['pull-up'],
    '푸쉬업': ['push-up'],
    '푸시업': ['push-up'],
    '스내치': ['snatch'],
    '클린': ['clean'],
    '쓰러스터': ['thruster'],
    '스러스터': ['thruster'],
    '월볼': ['wbs', 'wall ball'],
    '박스점프': ['box jump'],
    '박스': ['box'],
    '점프': ['jump'],
    '토투바': ['t2b', 'toes to bar'],
    '싯업': ['sit-up'],
    '스윙': ['swing'],
    '스텝업': ['step-up'],
    '슬램': ['slam'],
    '캐리': ['carry'],
    '딥': ['dip'],
    '데드볼': ['mb'],
    '메드볼': ['mb'],
    '디볼': ['mb'],
    '싱글': ['single'],
    '오버헤드': ['overhead'],
    '헤비': ['heavy'],
    '싱크로': ['synchro'],
    '알터네이트': ['alt'],
    '얼터네이트': ['alt'],
    '알터네이팅': ['alternating'],
    '얼터네이팅': ['alternating'],
    '알트': ['alt'],
    '벤치홉': ['bench hop'],
    '홉': ['hop']
  };
  function cycleKoTerms(tok) {
    if (!/[\uAC00-\uD7A3]/.test(String(tok || ''))) return null;
    return CYCLE_KO_TERMS[String(tok).toLowerCase()] || null;
  }
  function cycleWordHitsKeyword(word, kw) {
    var w = String(word || '').toLowerCase();
    var k = String(kw || '').toLowerCase();
    if (!w || !k) return false;
    return w.indexOf(k) === 0 || (w.length >= k.length && w.slice(-k.length) === k);
  }
  /** 한국어 검색어가 가리키는 동작이 이 날짜에 있는지 — 인덱스의 영문 동작명으로 판별 (스쿼트 → Back Squat · Goblet Squat …) */
  function cycleKoDateMatch(date, rawTok) {
    var kws = cycleKoTerms(rawTok);
    if (!kws) return false;
    if (!cycle.koCache) cycle.koCache = {};
    var cacheKey = String(rawTok).toLowerCase();
    var hit = cycle.koCache[cacheKey];
    if (!hit) {
      hit = {};
      var bm = (cycle.index && cycle.index.byMovement) || {};
      Object.keys(bm).forEach(function (name) {
        var low = String(name).toLowerCase();
        var words = low.split(/[\s\/&]+/);
        var matched = kws.some(function (kw) {
          if (/[\s-]/.test(kw)) return low.indexOf(kw) >= 0;
          for (var i = 0; i < words.length; i++) if (cycleWordHitsKeyword(words[i], kw)) return true;
          return false;
        });
        if (!matched) return;
        (bm[name] || []).forEach(function (o) { if (o && o.date) hit[o.date] = 1; });
      });
      cycle.koCache[cacheKey] = hit;
    }
    return !!hit[date];
  }
  function cycleKoChunkMatch(chunk, rawTok) {
    var kws = cycleKoTerms(rawTok);
    if (!kws) return false;
    var norm = cycleNorm(chunk).toLowerCase();
    var words = norm.match(/[a-z0-9]+/g) || [];
    for (var i = 0; i < kws.length; i++) {
      var kw = kws[i];
      if (/[\s-]/.test(kw)) { if (norm.indexOf(kw) >= 0) return true; continue; }
      for (var j = 0; j < words.length; j++) if (cycleWordHitsKeyword(words[j], kw)) return true;
    }
    return false;
  }
  function cycleDayMatch(info, fi) {
    if (!cycle.filterType && !cycle.movement && !fi.toks.length) return true;
    if (!info || !info.type) return false;
    if (cycle.filterType) {
      // '스페셜' 칩은 정규 WOD와 겹치는 날까지 스페셜이 있는 날 전체를 강조한다
      if (cycle.filterType === '스페셜') {
        if (!info.special) return false;
      } else if (info.type !== cycle.filterType) {
        return false;
      }
    }
    if (cycle.movement) {
      var arr = (cycle.index && cycle.index.byMovement && cycle.index.byMovement[cycle.movement]) || [];
      for (var i = 0; i < arr.length; i++) if (arr[i].date === info.date) return true;
      return false;
    }
    if (!fi.toks.length) return true;
    var hay = cycleDayHay(info);
    for (var t = 0; t < fi.toks.length; t++) {
      var tok = fi.toks[t];
      if (cycleKoTerms(tok)) {
        // 한국어 검색어: ① 동작 인덱스의 표준 영문 동작명 ↔ 한국어 키워드로 매칭, ② 정규화된 본문·제목에서 영문 키워드 매칭, ③ 본문에 한국어 표기가 그대로 적힌 경우
        if (cycleKoDateMatch(info.date, tok)) continue;
        var kws = cycleKoTerms(tok);
        var engHit = false;
        for (var k = 0; k < kws.length; k++) { if (cycleHayHasToken(hay, kws[k])) { engHit = true; break; } }
        if (engHit) continue;
        var d = (info && info.day) || {};
        var rawBody = d.body != null && d.body !== '' ? d.body : (d.preview || '');
        var rawHay = ((d.classType || '') + '\n' + (d.title || '') + '\n' + rawBody + '\n' + (d.specialTitle || '') + '\n' + (d.specialBody || '')).toLowerCase();
        if (rawHay.indexOf(String(tok).toLowerCase()) >= 0) continue;
        return false;
      }
      if (!cycleHayHasToken(hay, tok)) return false;
    }
    return true;
  }
  function cycleChunkMatch(chunk, rawTok, canon) {
    var tok = String(rawTok || '').toLowerCase();
    var low = chunk.toLowerCase();
    if (/^[a-z0-9]+$/.test(tok)) {
      var words = cycleNorm(chunk).match(/[a-z0-9]+/g) || [];
      for (var i = 0; i < words.length; i++) if (words[i].indexOf(tok) === 0) return true;
    } else {
      if (low.indexOf(tok) >= 0 || low.indexOf(cycleNorm(rawTok).trim()) >= 0) return true;
      if (cycleKoChunkMatch(chunk, rawTok)) return true;
    }
    if (canon && MOV && MOV.detectMovements) {
      try {
        var found = MOV.detectMovements(chunk);
        for (var j = 0; j < found.length; j++) if (found[j].name === canon) return true;
      } catch (e) {}
    }
    return false;
  }
  function cycleLineMatch(line, toks, canon) {
    if (!toks.length) return false;
    var chunks = String(line).match(/[A-Za-z0-9\uAC00-\uD7A3]+/g) || [];
    for (var t = 0; t < toks.length; t++) {
      var ok = false;
      for (var c = 0; c < chunks.length; c++) {
        if (cycleChunkMatch(chunks[c], toks[t], toks.length === 1 ? canon : '')) { ok = true; break; }
      }
      if (!ok) return false;
    }
    return true;
  }
  function cycleMatchedLines(info, fi) {
    var d = (info && info.day) || {};
    var out = [];
    var seen = {};
    var body = d.body != null && d.body !== '' ? d.body : (d.preview || '');
    function scan(text) {
      String(text || '').split('\n').forEach(function (line) {
        var s = line.trim();
        if (!s || seen[s]) return;
        if (cycleLineMatch(s, fi.toks, fi.canon)) { seen[s] = 1; out.push(s); }
      });
    }
    scan(body);
    if (out.length < 2 && d.title) scan(d.title);
    if (out.length < 2 && d.specialTitle) scan(d.specialTitle);
    if (out.length < 2 && d.specialBody) scan(d.specialBody);
    return out.slice(0, 2);
  }
  /** 안전한 DOM 하이라이트 — textContent/텍스트 노드만 쓴다 (HTML 문자열 주입 없음) */
  function appendCycleHighlighted(parent, text, toks, canon) {
    var s = String(text == null ? '' : text);
    var re = /[A-Za-z0-9\uAC00-\uD7A3]+/g;
    var last = 0, m;
    while ((m = re.exec(s)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(s.slice(last, m.index)));
      var hit = false;
      for (var t = 0; t < toks.length; t++) {
        if (cycleChunkMatch(m[0], toks[t], toks.length === 1 ? canon : '')) { hit = true; break; }
      }
      if (hit) parent.appendChild(pvEl('mark', 'cy-mark', m[0]));
      else parent.appendChild(document.createTextNode(m[0]));
      last = m.index + m[0].length;
    }
    if (last < s.length) parent.appendChild(document.createTextNode(s.slice(last)));
  }
  function cycleBodyLines(day, full) {
    var body = day && day.body != null && day.body !== '' ? day.body : ((day && day.preview) || '');
    var out = [];
    String(body || '').split('\n').forEach(function (line) {
      var s = line.trim();
      if (s) out.push(s);
    });
    // PC 넓은 화면(엑셀 대체형)은 본문 전체 줄, 모바일·태블릿은 기존 5줄 스니펫 유지
    return full ? out.slice(0, 40) : out.slice(0, 5);
  }

  /* ── 렌더 ── */
  function renderCycleHead() {
    var r = cycleRangeFor(cycle.anchor, cycle.weeks);
    // 4주(기본)는 넉넉한 셀, 8주는 콤팩트한 셀 — CSS 가 [data-weeks] 로 분기한다
    if (el.cycleView) el.cycleView.setAttribute('data-weeks', String(cycle.weeks));
    if (el.cySpan1) el.cySpan1.setAttribute('aria-pressed', cycle.weeks === 1 ? 'true' : 'false');
    el.cySpan4.setAttribute('aria-pressed', cycle.weeks === 4 ? 'true' : 'false');
    el.cySpan8.setAttribute('aria-pressed', cycle.weeks === 8 ? 'true' : 'false');
    clearNode(el.cyRange);
    el.cyRange.appendChild(document.createTextNode(cycleDateLabel(r.from) + ' ~ ' + cycleDateLabel(r.to) + ' '));
    var small = document.createElement('small');
    small.textContent = cycle.weeks + '주 · 월~토 ' + (cycle.weeks * 6) + '일' + (cycle.status === 'ready' && cycle.model ? ' · 등록 ' + cycle.model.withData + '일' : '');
    el.cyRange.appendChild(small);
    el.cyMarchNote.hidden = !(r.to >= '2027-03-01');
    el.cySearchClear.hidden = !(el.cySearch.value || '').length;
  }

  function renderCycleEquipLegend() {
    var box = el.cyEquipLegend;
    if (!box) return;
    clearNode(box);
    var m = cycle.model;
    if (!m) return;
    box.appendChild(pvEl('span', 'cy-eqlabel', '장비'));
    var legs = pvEl('div', 'cy-eqlegs');
    CYCLE_EQUIP_KINDS.forEach(function (meta) {
      var count = (m.equipCounts && m.equipCounts[meta.key]) || 0;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cy-eqleg cy-eq-' + meta.key + (count === 0 ? ' is-zero' : '');
      btn.setAttribute('data-equip', meta.key);
      btn.setAttribute('aria-pressed', cycle.equipFilter === meta.key ? 'true' : 'false');
      btn.title = meta.label + ' 세팅이 있는 날만 강조';
      var dot = pvEl('span', 'cy-eqdot');
      dot.setAttribute('aria-hidden', 'true');
      btn.appendChild(dot);
      btn.appendChild(document.createTextNode(meta.label + ' '));
      btn.appendChild(pvEl('span', 'cy-eqn', String(count)));
      btn.addEventListener('click', function () {
        cycle.equipFilter = cycle.equipFilter === meta.key ? '' : meta.key;
        syncCycleFilterUI();
        renderCycleGrid();
      });
      legs.appendChild(btn);
    });
    box.appendChild(legs);
    var alone = pvEl('span', 'cy-eqalone', '단독');
    box.appendChild(alone);
    box.appendChild(pvEl('span', 'cy-eqnote', '앞뒤 영업일 연결 없음'));
  }

  function renderCycleSummary() {
    var m = cycle.model;
    renderCycleEquipLegend();
    clearNode(el.cyTypeChips);
    var order = CYCLE_BASE_TYPES.concat(m.extraTypes);
    order.forEach(function (t) {
      var count = m.typeCounts[t] || 0;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cy-chip ' + cycleTypeClass(t) + (count === 0 ? ' is-zero' : '');
      btn.setAttribute('data-type', t);
      btn.setAttribute('aria-pressed', cycle.filterType === t ? 'true' : 'false');
      var dot = document.createElement('span');
      dot.className = 'cy-dot';
      dot.setAttribute('aria-hidden', 'true');
      btn.appendChild(dot);
      btn.appendChild(document.createTextNode(t + ' '));
      btn.appendChild(pvEl('span', 'cy-cn', String(count)));
      if (t === '스페셜') btn.title = '스페셜 클래스가 있는 날 (정규 WOD와 겹쳐도 포함)';
      btn.addEventListener('click', function () {
        cycle.filterType = cycle.filterType === t ? '' : t;
        syncCycleFilterUI();
        renderCycleGrid();
      });
      el.cyTypeChips.appendChild(btn);
    });

    syncCycleErgUI();
    clearNode(el.cyTopMoves);
    var full = (m.full && m.full.length != null) ? m.full : (m.top || []);
    var total = full.length;
    var visible = full.slice(0, CYCLE_TOP_N);
    if (el.cyMovesLabel) el.cyMovesLabel.textContent = '주요 동작 등장 (TOP ' + CYCLE_TOP_N + ' · 일수 기준)';
    if (!total) {
      el.cyTopMoves.appendChild(pvEl('p', 'cy-moveempty', cycle.hideErg ? '에르그·버피를 뺀 동작이 없어요.' : '이 기간 본문에서 찾은 동작이 없어요.'));
      return;
    }
    visible.forEach(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cy-move' + (cycle.movement === item.name ? ' is-on' : '');
      btn.setAttribute('data-movement', item.name);
      btn.setAttribute('aria-pressed', cycle.movement === item.name ? 'true' : 'false');
      btn.appendChild(pvEl('span', 'cy-move-name', item.name));
      var track = pvEl('span', 'cy-move-track');
      var bar = pvEl('span', 'cy-move-bar');
      bar.style.width = (m.maxCount ? Math.max(4, Math.round(item.count / m.maxCount * 100)) : 0) + '%';
      track.appendChild(bar);
      btn.appendChild(track);
      btn.appendChild(pvEl('span', 'cy-move-count', item.count + '일'));
      btn.addEventListener('click', function () {
        if (cycle.movement === item.name) {
          cycle.movement = '';
          cycle.query = '';
          el.cySearch.value = '';
        } else {
          cycle.movement = item.name;
          cycle.query = item.name;
          el.cySearch.value = item.name;
        }
        renderCycleHead();
        syncCycleFilterUI();
        renderCycleGrid();
      });
      el.cyTopMoves.appendChild(btn);
    });
    syncCycleFilterUI();
  }

  function syncCycleFilterUI() {
    var chips = el.cyTypeChips.querySelectorAll('.cy-chip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].setAttribute('aria-pressed', chips[i].getAttribute('data-type') === cycle.filterType ? 'true' : 'false');
    }
    if (el.cySpecialToggle) el.cySpecialToggle.setAttribute('aria-pressed', cycle.filterType === '스페셜' ? 'true' : 'false');
    var legs = el.cyEquipLegend ? el.cyEquipLegend.querySelectorAll('.cy-eqleg') : [];
    for (var l = 0; l < legs.length; l++) {
      legs[l].setAttribute('aria-pressed', legs[l].getAttribute('data-equip') === cycle.equipFilter ? 'true' : 'false');
    }
    var moves = el.cyTopMoves.querySelectorAll('.cy-move');
    for (var j = 0; j < moves.length; j++) {
      var on = moves[j].getAttribute('data-movement') === cycle.movement;
      moves[j].classList.toggle('is-on', on);
      moves[j].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  /** 에르그·버피 제외 토글 — aria-pressed="true" 면 두 계열을 기본 제외한다 */
  function syncCycleErgUI() {
    if (el.cyExcludeToggle) el.cyExcludeToggle.setAttribute('aria-pressed', cycle.hideErg ? 'true' : 'false');
  }
  function setCycleHideErg(hide) {
    hide = !!hide;
    if (cycle.hideErg === hide) return;
    cycle.hideErg = hide;
    if (hide && cycle.movement && cycleIsExcludedName(cycle.movement)) {
      cycle.movement = '';
      cycle.query = '';
      el.cySearch.value = '';
    }
    if (cycle.status === 'ready' && cycle.model) {
      cycleBuildModel();
      renderCycleHead();
      renderCycleSummary();
      syncCycleFilterUI();
      renderCycleGrid();
    }
    syncCycleErgUI();
  }
  function cycleIsMobile() {
    try { return window.matchMedia('(max-width: 819.98px)').matches; } catch (e) { return window.innerWidth < 820; }
  }
  /** 모바일 요약은 기본 접힘 · 데스크톱(≥820px)은 CSS 로 항상 펼져 있다 */
  function applyCycleSummaryUI() {
    var ready = cycle.status === 'ready' && !!cycle.model;
    if (el.cySummaryToggle) {
      el.cySummaryToggle.hidden = !ready;
      el.cySummaryToggle.textContent = cycle.summaryOpen ? '요약 접기' : '요약 보기';
      el.cySummaryToggle.setAttribute('aria-expanded', cycle.summaryOpen ? 'true' : 'false');
    }
    if (el.cySummary) el.cySummary.classList.toggle('is-collapsed', !cycle.summaryOpen);
  }
  /** '오늘' 클릭 → 모바일에서는 이번 주 카드로 부드럽게 스크롤 */
  function cycleScrollToThisWeek() {
    if (!cycle.scrollThisWeek) return;
    cycle.scrollThisWeek = false;
    if (!cycleIsMobile()) return;
    var target = document.querySelector('#cyList .cy-week.is-thisweek');
    if (!target) return;
    try { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { try { target.scrollIntoView(); } catch (e2) {} }
  }

  function buildCycleEquipRow(eqMeta, eqAlone) {
    var row = pvEl('span', 'cy-eqrow');
    eqMeta.forEach(function (k) {
      var alone = !!(eqAlone && eqAlone[k.key]);
      var chip = pvEl('span', 'cy-eqchip cy-eq-' + k.key + (alone ? ' is-alone' : ''), k.label);
      chip.title = k.label + (alone ? ' · 앞뒤 영업일 연결 없음(단독)' : ' 세팅');
      row.appendChild(chip);
      if (alone) {
        var tag = pvEl('span', 'cy-eqalone cy-eq-' + k.key, '단독');
        tag.title = '앞뒤 영업일(월~토)에 같은 장비가 이어지지 않음';
        row.appendChild(tag);
      }
    });
    return row;
  }

  /* ───── PC 넓은 화면 월간 보기 = 엑셀 대체형 (셀 안 전체 본문 + 클릭 인라인 편집) ───── */
  function cycleIsWide() {
    try { return window.matchMedia('(min-width: 1024px)').matches; } catch (e) { return (window.innerWidth || 0) >= 1024; }
  }
  function cycleInlineDayBase(info) {
    var d = (info && info.day) || {};
    var body = d.body != null && d.body !== '' ? String(d.body) : cycleBodyLines(d).join('\n');
    return {
      type: String(d.classType || ''),
      title: d.title == null ? '' : String(d.title),
      body: body
    };
  }
  function cycleInlineClearDraft(date) { draftStorageRemove(draftKey(date, 'wod')); clearKeptDraftGuard(draftKey(date, 'wod')); }
  function cycleInlineSaveDraft(immediate) {
    var inl = cycle.inline;
    if (!inl) return;
    if (inl.timer) { clearTimeout(inl.timer); inl.timer = null; }
    function save() {
      if (!cycle.inline || cycle.inline !== inl) return;
      var didsKey = draftKey(inl.date, 'wod');
      var changed = String(inl.title || '') !== String(inl.baseTitle || '') || String(inl.body || '') !== String(inl.baseBody || '');
      if (!changed) {
        if (!keptDraftGuard[didsKey]) draftStorageRemove(didsKey); // L3: 보관한 초안은 지우지 않는다
        inl.storageFailed = false;
        return;
      }
      var payload = { v: 1, tab: 'wod', date: inl.date, type: String(inl.type || ''), title: String(inl.title || ''), body: String(inl.body || ''), savedAt: Date.now(),
        baseType: String(inl.baseType || ''), baseTitle: String(inl.baseTitle || ''), baseBody: String(inl.baseBody || '') };
      if (!allowOverwriteKeptDraft(didsKey, draftSigOf(payload))) {
        // L3: 충돌 '취소'로 보관한 초안을 새 입력으로 조용히 덥지 않는다
        inl.storageFailed = false;
        if (inl.msgEl) { inl.msgEl.textContent = '보관한 초안은 그대로 두었어요 — 새 입력은 임시 저장하지 않았어요'; inl.msgEl.hidden = false; }
        return;
      }
      var ok = draftStorageSet(didsKey, JSON.stringify(payload));
      inl.storageFailed = !ok;
      if (!ok && inl.msgEl) { inl.msgEl.textContent = '임시 저장 실패 (용량 초과?)'; inl.msgEl.hidden = false; }
    }
    if (immediate) save();
    else inl.timer = setTimeout(save, DRAFT_DEBOUNCE_MS);
  }
  function cycleInlineClose(render) {
    var inl = cycle.inline;
    if (!inl) return;
    if (inl.blocked) { cycle.inline = null; if (render !== false) renderCycleGrid(); return; }
    cycleInlineSaveDraft(true);
    cycle.inline = null;
    if (render !== false) renderCycleGrid();
  }
  function cycleBeginInline(date, info, fi) {
    if (cycle.inline && cycle.inline.date === date) {
      var ta0 = el.cyGrid && el.cyGrid.querySelector('.cy-inline-ta[data-date="' + date + '"]');
      if (ta0) { try { ta0.focus(); } catch (e) {} }
      return;
    }
    if (cycle.inlineLoading === date) return; // 이미 그 날짜를 다시 읽는 중
    if (cycle.inline) cycleInlineClose(false);
    // M5·M6: 월간 캐시(범위 응답 · 본문 4000자 상한)가 아니라 그 날짜를 fresh 로 다시 읽어
    //          최신 원문(최대 5000자)을 기준으로 인라인 편집을 연다 — 다른 기기의 최신 수정을 덮지 않는다.
    var seq = (cycle.inlineSeq += 1);
    cycle.inlineLoading = date;
    renderCycleGrid();
    fetch('/api/wod-edit?date=' + encodeURIComponent(date) + '&_=' + Date.now(), {
      method: 'GET', headers: apiHeaders(), cache: 'no-store'
    }).then(function (res) {
      if (handleAuthFailure(res)) return null;
      return parseJsonSafe(res).then(function (j) { return { status: res.status, json: j }; });
    }).then(function (out) {
      if (seq !== cycle.inlineSeq) return;
      cycle.inlineLoading = '';
      if (!out) { renderCycleGrid(); return; }
      var fresh = null;
      if (out.status === 200 && out.json && out.json.ok) {
        var j = out.json;
        fresh = { type: String(j.type || ''), title: j.title == null ? '' : String(j.title), body: j.body == null ? '' : String(j.body) };
      }
      if (fresh) cycleOpenInlineWithBase(date, info, fresh, '');
      else cycleOpenInlineBlocked(date, info, '최신 원문을 불러오지 못했어요. 잠시 후 다시 불러와 주세요.'); // L4: 캐시로 게시 금지
    }).catch(function () {
      if (seq !== cycle.inlineSeq) return;
      cycle.inlineLoading = '';
      cycleOpenInlineBlocked(date, info, '최신 원문을 불러오지 못했어요. 잠시 후 다시 불러와 주세요.');
    });
  }
  /** L4: 최신 원문 조회가 실패하면 4000자 캐시 본문으로 게시하지 못하게 막는다 — 오류 안내 + 다시 불러오기만 */
  function cycleOpenInlineBlocked(date, info, msg) {
    cycle.inline = { date: date, blocked: true, notice: msg || '최신 원문을 불러오지 못했어요. 잠시 후 다시 불러와 주세요.',
      title: '', body: '', type: '', baseType: '', baseTitle: '', baseBody: '', timer: null, saving: false, storageFailed: false, msgEl: null, inputs: null };
    renderCycleGrid();
  }
  /** fresh 로 다시 읽은 서버 원문(fresh)을 기준으로 인라인 편집을 연다 — 이 기기 초안이 있으면 복원 */
  function cycleOpenInlineWithBase(date, info, fresh, notice) {
    var base = fresh || cycleInlineDayBase(info);
    var title = base.title, body = base.body;
    var draft = readDraftFor(date, 'wod');
    if (draft) {
      var changed = draft.hasBase && (String(draft.baseType || '') !== base.type || String(draft.baseTitle || '') !== base.title || String(draft.baseBody || '') !== base.body);
      var use = true;
      if (changed) {
        try { use = window.confirm('다른 기기에서 이 날짜를 먼저 수정했어요. 내 초안으로 덮어쓸까요?'); } catch (e) { use = false; }
      }
      if (use) { title = draft.title; body = draft.body; }
      else { protectKeptDraft(draftKey(date, 'wod')); notice = notice || '내 초안은 보관 중이에요 — 입력하면 덮어쓸지 확인해요'; }
      // L3: '취소'는 덮어쓰지 않는다 — 초안은 지우지 않고 이 기기에 그대로 남기며, 덮어쓸 때 확인한다
    }
    cycle.inline = { date: date, title: title, body: body, type: base.type, baseType: base.type, baseTitle: base.title, baseBody: base.body, timer: null, saving: false, storageFailed: false, msgEl: null, inputs: null, notice: notice || '' };
    renderCycleGrid();
    var ta = el.cyGrid && el.cyGrid.querySelector('.cy-inline-ta[data-date="' + date + '"]');
    if (ta) {
      try { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {}
    }
  }
  /** M5: 게시 중에는 인라인 입력을 readOnly 로 잠근다 — 게시 중 추가 입력이 응답과 함께 사라지지 않게 */
  function cycleInlineSetLocked(inl, locked) {
    if (!inl) return;
    var ins = inl.inputs;
    if (ins) {
      try { ins.tIn.readOnly = !!locked; } catch (e) {}
      try { ins.ta.readOnly = !!locked; } catch (e) {}
    }
    if (el.cyGrid) {
      var box = el.cyGrid.querySelector('.cy-inline');
      if (box) box.classList.toggle('is-saving', !!locked);
    }
  }
  function cycleInlinePublish() {
    var inl = cycle.inline;
    if (!inl || inl.saving) return;
    inl.saving = true;
    cycleInlineSetLocked(inl, true); // M5: 게시 중 추가 입력이 사라지지 않게 입력을 잠근다
    if (inl.msgEl) { inl.msgEl.hidden = true; inl.msgEl.textContent = ''; }
    var pubBtn = el.cyGrid && el.cyGrid.querySelector('.cy-inline-btn.pub');
    if (pubBtn) { pubBtn.disabled = true; pubBtn.textContent = '게시 중…'; }
    var targetDate = inl.date;
    var targetTitle = inl.title;
    var targetBody = inl.body;
    fetch('/api/wod-edit', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, apiHeaders()),
      body: JSON.stringify({ date: targetDate, title: targetTitle, body: targetBody }),
      cache: 'no-store'
    }).then(function (res) {
      if (handleAuthFailure(res)) return null;
      return parseJsonSafe(res).then(function (j) { return { status: res.status, json: j }; });
    }).then(function (out) {
      if (!out) { inl.saving = false; cycleInlineSetLocked(inl, false); return; }
      if (out.status === 200 && out.json && out.json.ok) {
        var d = out.json;
        savedBodies[targetDate] = {
          body: d.body != null ? d.body : targetBody,
          title: d.title != null ? d.title : targetTitle,
          classType: d.type != null ? d.type : inl.type,
          stamp: Date.now()
        };
        invalidateHistoryForDate(targetDate);
        markCycleStale(targetDate);
        draftStorageRemove(draftKey(targetDate, 'wod'));
        clearKeptDraftGuard(draftKey(targetDate, 'wod'));
        if (cycle.inline === inl) cycle.inline = null;
        cycleBuildModel();
        renderCycleHead();
        renderCycleSummary();
        syncCycleFilterUI();
        renderCycleGrid();
        if (targetDate === state.date && state.loaded) {
          state.loaded = Object.assign({}, state.loaded, { title: d.title != null ? d.title : state.loaded.title, body: d.body != null ? d.body : state.loaded.body });
        }
        return;
      }
      inl.saving = false;
      cycleInlineSetLocked(inl, false);
      if (pubBtn) { pubBtn.disabled = false; pubBtn.textContent = '게시'; }
      if (inl.msgEl) { inl.msgEl.textContent = (out.json && out.json.message) || '게시하지 못했어요. 잠시 후 다시 시도해 주세요.'; inl.msgEl.hidden = false; }
    }).catch(function () {
      inl.saving = false;
      cycleInlineSetLocked(inl, false);
      if (pubBtn) { pubBtn.disabled = false; pubBtn.textContent = '게시'; }
      if (inl.msgEl) { inl.msgEl.textContent = '네트워크 오류로 게시하지 못했어요.'; inl.msgEl.hidden = false; }
    });
  }
  function cycleAttachInline(cell, date, info) {
    var inl = cycle.inline;
    if (!inl || inl.date !== date) return;
    cell.classList.add('is-editing');
    var oldMain = cell.querySelector('.cy-main');
    if (oldMain) oldMain.hidden = true;
    if (inl.blocked) {
      // L4: 최신 조회 실패 — 본문 편집·게시를 막고 오류 안내 + 다시 불러오기/닫기만 보여 준다
      var boxB = pvEl('div', 'cy-inline is-blocked');
      boxB.appendChild(pvEl('span', 'cy-inline-msg', inl.notice || '최신 원문을 불러오지 못했어요. 잠시 후 다시 불러와 주세요.'));
      var retryB = document.createElement('button');
      retryB.type = 'button'; retryB.className = 'cy-inline-btn pub'; retryB.textContent = '다시 불러오기';
      retryB.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (cycle.inline !== inl) return;
        cycle.inline = null;
        cycleBeginInline(date, info);
      });
      boxB.appendChild(retryB);
      var closeB = document.createElement('button');
      closeB.type = 'button'; closeB.className = 'cy-inline-btn'; closeB.textContent = '닫기';
      closeB.addEventListener('click', function (ev) { ev.stopPropagation(); cycleInlineClose(); });
      boxB.appendChild(closeB);
      boxB.addEventListener('click', function (ev) { ev.stopPropagation(); });
      cell.appendChild(boxB);
      return;
    }
    var box = pvEl('div', 'cy-inline');
    var head = pvEl('div', 'cy-inline-head');
    head.appendChild(pvEl('span', 'cy-inline-date', shortMD(date) + ' (' + CYCLE_DOW[dateParts(date).w] + ') 인라인 편집'));
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button'; closeBtn.className = 'cy-inline-btn'; closeBtn.textContent = '닫기 (Esc)';
    closeBtn.addEventListener('click', function (ev) { ev.stopPropagation(); cycleInlineClose(); });
    head.appendChild(closeBtn);
    box.appendChild(head);
    var tIn = document.createElement('input');
    tIn.type = 'text'; tIn.className = 'cy-inline-title'; tIn.placeholder = 'WOD 유형 (TV 안 나옴)'; tIn.value = inl.title || '';
    tIn.setAttribute('aria-label', shortMD(date) + ' WOD 유형 (TV 안 나옴)');
    tIn.autocomplete = 'off'; tIn.spellcheck = false;
    if (inl.saving) tIn.readOnly = true;
    box.appendChild(tIn);
    var ta = document.createElement('textarea');
    ta.className = 'cy-inline-ta'; ta.setAttribute('data-date', date); ta.value = inl.body || '';
    ta.rows = 8; ta.spellcheck = false; ta.setAttribute('aria-label', shortMD(date) + ' 운동 본문');
    if (inl.saving) ta.readOnly = true;
    box.appendChild(ta);
    inl.inputs = { tIn: tIn, ta: ta };
    var foot = pvEl('div', 'cy-inline-foot');
    foot.appendChild(pvEl('span', 'cy-inline-hint', 'Ctrl+Enter 게시 · Esc 닫기'));
    var pub = document.createElement('button');
    pub.type = 'button'; pub.className = 'cy-inline-btn pub'; pub.textContent = '게시';
    pub.addEventListener('click', function (ev) { ev.stopPropagation(); cycleInlinePublish(); });
    foot.appendChild(pub);
    box.appendChild(foot);
    var msg = pvEl('span', 'cy-inline-msg', '');
    msg.hidden = true;
    box.appendChild(msg);
    inl.msgEl = msg;
    function onEdit() {
      inl.title = tIn.value; inl.body = ta.value;
      cycleInlineSaveDraft(false);
    }
    tIn.addEventListener('input', onEdit);
    ta.addEventListener('input', onEdit);
    function onKey(ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cycleInlineClose(); return; }
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); cycleInlinePublish(); }
    }
    tIn.addEventListener('keydown', onKey);
    ta.addEventListener('keydown', onKey);
    box.addEventListener('click', function (ev) { ev.stopPropagation(); });
    cell.appendChild(box);
    if (inl.storageFailed) { msg.textContent = '임시 저장 실패 (용량 초과?)'; msg.hidden = false; }
    else if (inl.notice && !inl.saving) { msg.textContent = inl.notice; msg.hidden = false; }
  }
  /** M5: fresh 재조회 중인 셀에 작은 로딩 표시를 띄운다 */
  function cycleAttachInlineLoading(cell, date) {
    cell.classList.add('is-editing');
    var oldMain = cell.querySelector('.cy-main');
    if (oldMain) oldMain.hidden = true;
    var box = pvEl('div', 'cy-inline is-loading');
    box.appendChild(pvEl('span', 'cy-inline-msg', '최신 본문 불러오는 중…'));
    cell.appendChild(box);
  }

  function buildCycleCell(date, mobile, fi) {
    var m = cycle.model;
    var info = m.dayInfo[date] || { date: date, type: '', day: null, holiday: false, special: false, specialTitle: '', specialOnly: false, equip: null, equipAlone: null };
    var isEmpty = !info.type || !info.day;
    var eqMeta = [];
    if (!isEmpty && info.equip) {
      for (var ek = 0; ek < CYCLE_EQUIP_KINDS.length; ek++) if (info.equip[CYCLE_EQUIP_KINDS[ek].key]) eqMeta.push(CYCLE_EQUIP_KINDS[ek]);
    }
    var eqAlone = info.equipAlone || {};
    var active = !!(cycle.filterType || cycle.movement || cycle.equipFilter || fi.toks.length);
    var match = active ? cycleDayMatch(info, fi) : true;
    if (active && match && cycle.equipFilter) match = !!(info.equip && info.equip[cycle.equipFilter]);
    var p = dateParts(date);
    // 바깥은 div 껍데기 — 안에 클릭용 <button class="cy-main"> 과 (스페셜이 있는 날만) 별도 <button class="cy-spbadge"> 를 둔다 (button 중첩 없음)
    var cell = document.createElement('div');
    cell.setAttribute('data-date', date);
    var cls = mobile ? 'cy-card' : 'cy-cell';
    if (isEmpty) cls += ' is-empty';
    if (date === m.today) cls += ' is-today';
    if (active && match) cls += ' is-match';
    if (active && !match) cls += ' is-dim';
    cell.className = cls;
    if (eqMeta.length) {
      cell.setAttribute('data-equip', eqMeta.map(function (k) { return k.key; }).join(' '));
      var ribbon = pvEl('span', 'cy-eqribbon');
      ribbon.setAttribute('aria-hidden', 'true');
      if (eqMeta.length === 1) ribbon.style.background = 'var(--cy-eq-' + eqMeta[0].key + ')';
      else ribbon.style.background = 'linear-gradient(180deg,' + eqMeta.map(function (k, i) {
        var a = Math.round(i / eqMeta.length * 100), b = Math.round((i + 1) / eqMeta.length * 100);
        return 'var(--cy-eq-' + k.key + ') ' + a + '% ' + b + '%';
      }).join(',') + ')';
      cell.appendChild(ribbon);
    }

    var main = document.createElement('button');
    main.type = 'button';
    main.className = 'cy-main';
    var aLabel = p.m + '월 ' + p.d + '일 ' + CYCLE_DOW[p.w] + '요일';
    if (isEmpty) aLabel += ' · 등록된 WOD 없음';
    else {
      aLabel += ' · ' + info.type;
      var aTitle = info.day && info.day.title ? String(info.day.title).replace(/\s+/g, ' ').trim() : '';
      if (aTitle) aLabel += ' · ' + aTitle;
      if (info.special && info.specialTitle) aLabel += ' · 스페셜: ' + info.specialTitle;
      if (eqMeta.length) aLabel += ' · 장비: ' + eqMeta.map(function (k) { return k.label + (eqAlone[k.key] ? ' 단독' : ''); }).join(', ');
    }
    if (active) aLabel += match ? ' · 필터 일치' : ' · 필터 불일치';
    aLabel += ' · 편집 열기';
    main.setAttribute('aria-label', aLabel);
    if (isEmpty) {
      main.appendChild(pvEl('span', 'cy-cdate', shortMD(date)));
      if (mobile) {
        main.appendChild(pvEl('span', 'cy-cdow', CYCLE_DOW[p.w]));
        main.appendChild(pvEl('span', 'cy-emptytext', '비어 있음 · 눌러서 편집 열기'));
      } else {
        main.appendChild(pvEl('span', 'cy-emptytext', '빈 칸'));
      }
    } else {
      var d = info.day;
      var head = pvEl('span', mobile ? 'cy-cardhead' : 'cy-cellhead');
      head.appendChild(pvEl('span', 'cy-cdate', shortMD(date)));
      if (mobile) head.appendChild(pvEl('span', 'cy-cdow', CYCLE_DOW[p.w]));
      head.appendChild(pvEl('span', 'cy-badge ' + cycleTypeClass(info.type), info.type));
      main.appendChild(head);
      if (eqMeta.length) main.appendChild(buildCycleEquipRow(eqMeta, eqAlone));
      if (d.title) {
        var t = pvEl('span', 'cy-ctitle');
        if (active && match && fi.toks.length) appendCycleHighlighted(t, d.title, fi.toks, fi.toks.length === 1 ? fi.canon : '');
        else t.textContent = d.title;
        main.appendChild(t);
      }
      var wideFull = !mobile && cycleIsWide();
      if (active && match && fi.toks.length) {
        main.appendChild(pvEl('span', 'cy-hitbadge', '일치 · ' + cycle.query));
        var hits = cycleMatchedLines(info, fi);
        var hitBox = pvEl('span', 'cy-body cy-hitlines');
        (hits.length ? hits : cycleBodyLines(d, wideFull)).forEach(function (line) {
          var s = pvEl('span', 'cy-snip');
          appendCycleHighlighted(s, line, fi.toks, fi.toks.length === 1 ? fi.canon : '');
          hitBox.appendChild(s);
        });
        main.appendChild(hitBox);
      } else if (!info.specialOnly) {
        var bodyLines = cycleBodyLines(d, wideFull);
        if (bodyLines.length) {
          var bodyBox = pvEl('span', 'cy-body');
          bodyLines.forEach(function (line) { bodyBox.appendChild(pvEl('span', 'cy-snip', line)); });
          main.appendChild(bodyBox);
        }
      }
      // 스페셜만 있는 날(정규 WOD 없음)은 제목을 아래 배지가 보여 주므로 본문 미리보기를 중복 표시하지 않는다
    }
    main.addEventListener('click', function () {
      if (!mobile && cycleIsWide()) cycleBeginInline(date, info, fi);
      else openDatePopup(date);
    });
    cell.appendChild(main);
    if (!mobile) {
      // PC 넓은 화면: 셀 본문 클릭은 인라인 편집, 자세히(팝업)는 우상단 ⋯ 버튼으로 연다
      var more = document.createElement('button');
      more.type = 'button';
      more.className = 'cy-more';
      more.textContent = '⋯';
      more.title = '자세히 보기';
      more.setAttribute('aria-label', aLabel.replace(/ · 편집 열기$/, ' · 자세히 보기'));
      more.addEventListener('click', function (ev) { ev.stopPropagation(); openDatePopup(date); });
      cell.appendChild(more);
    }

    // 스페셜 1줄 배지 — 정규 WOD 유무와 무관하게 스페셜이 있는 날만 셀 맨 아래에 붙는다
    if (!isEmpty && info.special) {
      var spTitle = info.specialTitle || '';
      var badge = document.createElement('button');
      badge.type = 'button';
      badge.className = 'cy-spbadge';
      badge.setAttribute('data-date', date);
      badge.textContent = spTitle ? '+ 스페셜 · ' + spTitle : '+ 스페셜';
      badge.title = spTitle ? '스페셜 클래스 편집 · ' + spTitle : '스페셜 클래스 편집';
      badge.setAttribute('aria-label', p.m + '월 ' + p.d + '일 스페셜 클래스 편집' + (spTitle ? ': ' + spTitle : ''));
      badge.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openCycleSpecial(date);
      });
      cell.appendChild(badge);
    }
    if (!mobile && cycle.inline && cycle.inline.date === date) cycleAttachInline(cell, date, info);
    if (!mobile && cycle.inlineLoading && cycle.inlineLoading === date && !(cycle.inline && cycle.inline.date === date)) cycleAttachInlineLoading(cell, date);
    return cell;
  }

  function renderCycleGrid() {
    var m = cycle.model;
    if (!m) return;
    var fi = cycleFilterTokens();
    clearNode(el.cyHead);
    el.cyHead.appendChild(pvEl('div', 'cy-headcell', ''));
    for (var h = 1; h <= 6; h++) el.cyHead.appendChild(pvEl('div', 'cy-headcell', CYCLE_DOW[h]));
    clearNode(el.cyGrid);
    clearNode(el.cyList);
    for (var wi = 0; wi < cycle.weeks; wi++) {
      var monday = addDays(m.from, wi * 7);
      var isThis = monday === m.thisWeek;
      var row = pvEl('div', 'cy-row' + (isThis ? ' is-thisweek' : ''));
      row.setAttribute('data-week', String(wi + 1));
      var lab = pvEl('div', 'cy-weeklab');
      lab.appendChild(pvEl('span', 'cy-w', 'W' + (wi + 1)));
      lab.appendChild(pvEl('span', 'cy-wd', shortMD(monday)));
      if (isThis) lab.appendChild(pvEl('span', 'cy-now', '이번 주'));
      row.appendChild(lab);
      for (var c = 0; c < 6; c++) row.appendChild(buildCycleCell(addDays(monday, c), false, fi));
      el.cyGrid.appendChild(row);

      var week = pvEl('section', 'cy-week' + (isThis ? ' is-thisweek' : ''));
      week.setAttribute('data-week', String(wi + 1));
      var whead = pvEl('div', 'cy-weekhead');
      whead.appendChild(pvEl('span', 'cy-w', 'W' + (wi + 1) + (isThis ? ' · 이번 주' : '')));
      whead.appendChild(pvEl('span', 'cy-wrange', shortMD(monday) + ' (' + CYCLE_DOW[1] + ') ~ ' + shortMD(addDays(monday, 5)) + ' (' + CYCLE_DOW[6] + ')'));
      week.appendChild(whead);
      for (var c2 = 0; c2 < 6; c2++) week.appendChild(buildCycleCell(addDays(monday, c2), true, fi));
      el.cyList.appendChild(week);
    }
  }

  function renderCycle() {
    if (!el.cycleView) return;
    // 월간 보기 탭이 활성인 동안에는 편집 폼이 아래에 함께 드러나지 않게 한다 (B1)
    if (state.tab === 'cycle') { el.formFields.hidden = true; el.loadingCard.hidden = true; }
    renderCycleHead();
    var ready = cycle.status === 'ready' && !!cycle.model;
    el.cyState.hidden = cycle.status !== 'loading';
    el.cyError.hidden = cycle.status !== 'error';
    if (cycle.status === 'error') el.cyErrorText.textContent = cycle.error || '월간 WOD를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
    el.cySummary.hidden = !ready;
    applyCycleSummaryUI();
    el.cyEmpty.hidden = !ready || cycle.model.withData > 0;
    if (el.cyEquipLegend) el.cyEquipLegend.hidden = !ready;
    el.cyGridWrap.hidden = !ready;
    if (!ready) return;
    renderCycleSummary();
    renderCycleGrid();
    cycleScrollToThisWeek();
  }

  /* ═════════════ 플로팅 팝업 3종 (날짜 · 전체 동작 · 표기 규칙) ═════════════
   * PC 는 화면 가운데 모달, 모바일(<820px)은 아래에서 올라오는 바텀시트(CSS).
   * 새 창·새 탭을 열지 않고, × · 바깥 터치 · Esc · 뒤로가기로 닫힌다.
   * 열고 닫을 때 달력의 검색어·필터·기간·스크롤·데이터 상태는 그대로 둔다.
   * 내용은 모두 DOM API(textContent)로만 그린다 — HTML 문자열 주입 없음(XSS 안전). */
  var popupState = { kind: '', date: '', pushed: false, lastFocus: null, suppressPop: false, movesQuery: '' };
  var ruleState = {
    loaded: false, loading: false, error: '', saving: false,
    disabled: {},        // builtin id → true (꺼짐)
    builtinMeta: {},     // builtin id → { updatedAt, enabled } (M1 충돌 검사용)
    custom: [],          // [{ id, from, to, enabled, note, updatedAt }]
    editingId: '',
    draft: { from: '', to: '', note: '' },
    formMsg: ''
  };

  /* ── 표기 규칙 (시트 '표기 규칙' 탭 ↔ movements.js) ── */
  function applyRulesFromRows(rows) {
    var disabled = {};
    var builtinMeta = {};
    var custom = [];
    (rows || []).forEach(function (r) {
      if (!r || !r.id) return;
      if (r.id.indexOf('builtin:') === 0) {
        var bid = r.id.slice(8);
        if (r.enabled === false) disabled[bid] = true;
        builtinMeta[bid] = { updatedAt: String(r.updatedAt || ''), enabled: r.enabled !== false };
      } else {
        custom.push({
          id: r.id,
          from: String(r.from || ''),
          to: String(r.to || ''),
          enabled: r.enabled !== false,
          note: String(r.note || ''),
          updatedAt: String(r.updatedAt || '')
        });
      }
    });
    ruleState.disabled = disabled;
    ruleState.builtinMeta = builtinMeta;
    ruleState.custom = custom;
    ruleState.loaded = true;
    if (MOV && MOV.setRuleSettings) {
      try {
        MOV.setRuleSettings({
          disabled: Object.keys(disabled),
          custom: custom.map(function (r) { return { id: r.id, from: r.from, to: r.to, enabled: r.enabled }; })
        });
      } catch (e) {}
    }
    try { updateNormalizeBanner(); } catch (e) {}
    try { updateTypoChips(); } catch (e2) {}
    try { updateMemoWarnings(); } catch (e3) {}
  }

  function loadRules(force) {
    if (!state.authed) return Promise.resolve();
    if (ruleState.loading) return Promise.resolve();
    if (ruleState.loaded && !force) return Promise.resolve();
    ruleState.loading = true;
    ruleState.error = '';
    if (popupState.kind === 'rules') renderRulesPopup();
    return fetch('/api/wod-edit?kind=rules&_=' + Date.now(), {
      method: 'GET',
      headers: apiHeaders(),
      cache: 'no-store'
    }).then(function (res) {
      if (handleAuthFailure(res)) return null;
      return parseJsonSafe(res).then(function (j) { return { status: res.status, json: j }; });
    }).then(function (out) {
      ruleState.loading = false;
      if (!out) { if (popupState.kind === 'rules') renderRulesPopup(); return; }
      if (out.status === 200 && out.json && out.json.ok) {
        applyRulesFromRows(out.json.rules || []);
        ruleState.error = '';
        if (popupState.kind === 'rules') renderRulesPopup();
        return;
      }
      ruleState.error = (out.json && out.json.message) || ('표기 규칙을 불러오지 못했어요. (' + out.status + ')');
      if (popupState.kind === 'rules') renderRulesPopup();
    }).catch(function () {
      ruleState.loading = false;
      ruleState.error = '네트워크 오류로 표기 규칙을 불러오지 못했어요.';
      if (popupState.kind === 'rules') renderRulesPopup();
    });
  }

  function postRule(body, done) {
    if (ruleState.saving) return;
    ruleState.saving = true;
    ruleState.error = '';
    if (popupState.kind === 'rules') renderRulesPopup();
    fetch('/api/wod-edit', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, apiHeaders()),
      body: JSON.stringify(body),
      cache: 'no-store'
    }).then(function (res) {
      if (handleAuthFailure(res)) return null;
      return parseJsonSafe(res).then(function (j) { return { status: res.status, json: j }; });
    }).then(function (out) {
      ruleState.saving = false;
      if (!out) { if (popupState.kind === 'rules') renderRulesPopup(); return; }
      if (out.status === 200 && out.json && out.json.ok) {
        applyRulesFromRows(out.json.rules || []);
        if (done) done(null, out.json);
        if (popupState.kind === 'rules') renderRulesPopup();
        return;
      }
      var msg = (out.json && out.json.message) ? out.json.message : ('규칙을 저장하지 못했어요. (' + out.status + ')');
      if (out.status === 409 || out.status === 404) msg = (msg || '') + ' 최신 목록을 다시 불러왔어요.';
      if (done) done(msg, out.json);
      if (popupState.kind === 'rules') renderRulesPopup();
      if (out.status === 409 || out.status === 404) loadRules(true); // 다른 기기와 충돌 · 삭제됨 → 최신 목록 재조회
    }).catch(function () {
      ruleState.saving = false;
      var msg = '네트워크 오류로 규칙을 저장하지 못했어요.';
      if (done) done(msg, null);
      if (popupState.kind === 'rules') renderRulesPopup();
    });
  }

  function builtinLabelOf(id) {
    var list = (MOV && MOV.getBuiltinRules) ? MOV.getBuiltinRules() : [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i].label;
    return id;
  }
  function toggleBuiltinRule(id) {
    if (ruleState.saving) return;
    var curEnabled = !ruleState.disabled[id];
    ruleState.formMsg = '';
    // M1: ON/OFF 토글은 enabled 만 보낸다 (옛 from/to·note 를 덮어쓰지 않는다) + 마지막으로 본 updatedAt
    var body = { kind: 'rule', action: 'save_rule', id: 'builtin:' + id, enabled: !curEnabled };
    var meta = ruleState.builtinMeta[id];
    if (meta && meta.updatedAt) body.updatedAt = meta.updatedAt;
    postRule(body, function (err) {
      if (err) ruleState.formMsg = err;
    });
  }
  function toggleCustomRule(id) {
    if (ruleState.saving) return;
    var r = null;
    for (var i = 0; i < ruleState.custom.length; i++) if (ruleState.custom[i].id === id) r = ruleState.custom[i];
    if (!r) return;
    ruleState.formMsg = '';
    var body = { kind: 'rule', action: 'save_rule', id: r.id, enabled: !r.enabled };
    if (r.updatedAt) body.updatedAt = r.updatedAt;
    postRule(body, function (err) {
      if (err) ruleState.formMsg = err;
    });
  }
  function submitRuleForm() {
    if (ruleState.saving) return;
    var from = String(ruleState.draft.from || '').replace(/\s+/g, ' ').trim();
    var to = String(ruleState.draft.to || '').replace(/\s+/g, ' ').trim();
    var note = String(ruleState.draft.note || '').replace(/\s+/g, ' ').trim();
    if (!from) { ruleState.formMsg = '바꿀 표기(from)를 입력해 주세요.'; renderRulesPopup(); return; }
    if (!to) { ruleState.formMsg = '바뀔 표기(to)를 입력해 주세요.'; renderRulesPopup(); return; }
    if (from === to) { ruleState.formMsg = '바꿀 표기와 바뀔 표기가 같아요.'; renderRulesPopup(); return; }
    if (from.length > 80) { ruleState.formMsg = '바꿀 표기는 80자 이하로 입력해 주세요.'; renderRulesPopup(); return; }
    if (to.length > 80) { ruleState.formMsg = '바뀔 표기는 80자 이하로 입력해 주세요.'; renderRulesPopup(); return; }
    if (note.length > 120) { ruleState.formMsg = '메모는 120자 이하로 입력해 주세요.'; renderRulesPopup(); return; }
    var editingId = ruleState.editingId;
    var payload = { kind: 'rule', action: 'save_rule', from: from, to: to, note: note };
    if (editingId) {
      var cur = null;
      for (var i = 0; i < ruleState.custom.length; i++) if (ruleState.custom[i].id === editingId) cur = ruleState.custom[i];
      payload.id = editingId;
      payload.enabled = cur ? cur.enabled !== false : true;
      if (cur && cur.updatedAt) payload.updatedAt = cur.updatedAt; // M1 충돌 검사
    } else {
      payload.enabled = true;
    }
    ruleState.formMsg = '';
    postRule(payload, function (err) {
      if (err) { ruleState.formMsg = err; return; }
      ruleState.editingId = '';
      ruleState.draft = { from: '', to: '', note: '' };
      syncRuleFormValues();
    });
  }
  function deleteCustomRule(id) {
    if (ruleState.saving) return;
    if (!window.confirm('이 표기 규칙을 삭제할까요?')) return;
    var cur = null;
    for (var i = 0; i < ruleState.custom.length; i++) if (ruleState.custom[i].id === id) cur = ruleState.custom[i];
    var body = { kind: 'rule', action: 'delete_rule', id: id };
    if (cur && cur.updatedAt) body.updatedAt = cur.updatedAt;
    ruleState.formMsg = '';
    postRule(body, function (err) {
      if (err) { ruleState.formMsg = err; return; }
      if (ruleState.editingId === id) {
        ruleState.editingId = '';
        ruleState.draft = { from: '', to: '', note: '' };
        syncRuleFormValues();
      }
    });
  }
  function startEditRule(id) {
    var r = null;
    for (var i = 0; i < ruleState.custom.length; i++) if (ruleState.custom[i].id === id) r = ruleState.custom[i];
    if (!r) return;
    ruleState.editingId = id;
    ruleState.draft = { from: r.from || '', to: r.to || '', note: r.note || '' };
    ruleState.formMsg = '';
    syncRuleFormValues();
    renderRulesPopup();
    var inp = $('popRuleFrom');
    if (inp) { try { inp.focus({ preventScroll: true }); } catch (e) {} }
  }
  function cancelEditRule() {
    ruleState.editingId = '';
    ruleState.draft = { from: '', to: '', note: '' };
    ruleState.formMsg = '';
    syncRuleFormValues();
    renderRulesPopup();
  }

  /* ── 팝업 열기/닫기 (뒤로가기로 닫히도록 history 항목을 하나 쌓는다) ── */
  function popupIsOpen() { return !!popupState.kind; }
  function openPopup(kind, opts) {
    if (!el.cyPopup) return;
    opts = opts || {};
    if (popupState.kind === kind) return;
    popupState.lastFocus = document.activeElement;
    popupState.kind = kind;
    if (kind === 'date') popupState.date = opts.date || '';
    if (kind === 'moves') popupState.movesQuery = '';
    el.cyPopup.hidden = false;
    document.body.classList.add('popup-open');
    try {
      history.pushState(Object.assign({}, history.state || {}, { popup: kind }), '', location.href);
      popupState.pushed = true;
    } catch (e) { popupState.pushed = false; }
    if (el.cyPopupBody) el.cyPopupBody.scrollTop = 0;
    renderPopup();
    if (kind === 'rules') loadRules(true);
    try { el.cyPopupSheet.focus({ preventScroll: true }); } catch (e) {}
  }
  function openDatePopup(date) {
    if (!isValidDate(date)) return;
    openPopup('date', { date: date });
  }
  function closePopup(fromHistory) {
    if (!popupState.kind) return;
    resetPopupSwipe();
    var wasPushed = popupState.pushed;
    popupState.kind = '';
    popupState.pushed = false;
    if (el.cyPopup) el.cyPopup.hidden = true;
    document.body.classList.remove('popup-open');
    var lf = popupState.lastFocus;
    popupState.lastFocus = null;
    if (lf && lf.focus) { try { lf.focus({ preventScroll: true }); } catch (e) {} }
    if (!fromHistory && wasPushed) {
      popupState.suppressPop = true;
      try { history.back(); } catch (e) { popupState.suppressPop = false; }
      setTimeout(function () { popupState.suppressPop = false; }, 800);
    }
  }
  /** 팝업의 '전체 편집 열기' / '스페셜 편집' — 팝업이 쌓은 history 항목을 편집 화면 항목으로 바꿔 끼운다 */
  function leavePopupToEdit(kind, date) {
    if (!isValidDate(date)) return;
    resetPopupSwipe();
    popupState.kind = '';
    popupState.pushed = false;
    if (el.cyPopup) el.cyPopup.hidden = true;
    document.body.classList.remove('popup-open');
    popupState.lastFocus = null;
    if (kind === 'special') openCycleSpecial(date, true);
    else openCycleDate(date, true);
  }
  /* ── 팝업 스와이프 다운 닫기 (v1.8.4) ──
   * 고정 손잡이(.popup-handle)·헤더(.popup-head)에서만 아래로 끈다. 본문(.popup-body)에는 끌기를 붙이지 않아
   * 스크롤이 브라우저에 가로채지거나(pointercancel) 실수로 닫히지 않는다.
   * 100px 이상 내리거나, 빠른 아래 플릭(30px 이상 · 0.5px/ms 이상)이면 아래로 빠지며 closePopup() 으로 닫는다. */
  var POPUP_SWIPE_CLOSE_PX = 100;
  var POPUP_SWIPE_FLICK_PX = 30;
  var POPUP_SWIPE_FLICK_VELOCITY = 0.5; // px/ms
  var popupDrag = null;
  var popupSwipeTimer = null;
  function resetPopupSwipe() {
    if (popupSwipeTimer) { clearTimeout(popupSwipeTimer); popupSwipeTimer = null; }
    if (popupDrag) {
      if (el.cyPopupSheet) { try { el.cyPopupSheet.releasePointerCapture(popupDrag.id); } catch (e) {} }
      popupDrag = null;
    }
    if (el.cyPopupSheet) {
      el.cyPopupSheet.classList.remove('is-dragging', 'is-settling', 'is-closing');
      el.cyPopupSheet.style.transform = '';
    }
  }
  function bindPopupSwipe() {
    var sheet = el.cyPopupSheet;
    if (!sheet) return;

    function settle(close) {
      sheet.classList.remove('is-dragging');
      if (close) {
        // 임계값 이상: 시트가 아래로 빠져나간 뒤 닫는다
        sheet.classList.add('is-closing');
        sheet.style.transform = 'translateY(' + (sheet.offsetHeight || 400) + 'px)';
        popupSwipeTimer = setTimeout(function () {
          popupSwipeTimer = null;
          closePopup(false);
        }, 160);
      } else {
        // 미만: 0px 로 탄력 있게 원위치
        sheet.classList.add('is-settling');
        sheet.style.transform = '';
        popupSwipeTimer = setTimeout(function () {
          popupSwipeTimer = null;
          sheet.classList.remove('is-settling');
        }, 260);
      }
    }

    sheet.addEventListener('pointerdown', function (ev) {
      if (!popupState.kind || popupDrag) return;
      if (sheet.classList.contains('is-closing')) return;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      if (ev.isPrimary === false) return;
      if (popupSwipeTimer) { clearTimeout(popupSwipeTimer); popupSwipeTimer = null; }
      sheet.classList.remove('is-settling');
      var t = ev.target;
      // 고정 손잡이·헤더에서만 끈다 — 본문 스와이프는 받지 않는다 (스크롤 충돌·pointercancel 방지)
      var onHandle = !!(t && t.closest && t.closest('#cyPopupHandle, .popup-head'));
      if (!onHandle) return;
      // × 닫기 버튼 등 조작 요소에서 시작한 제스처는 끌지 않는다
      if (t.closest('button, a, input, select, textarea')) return;
      var now = (typeof ev.timeStamp === 'number' && ev.timeStamp > 0) ? ev.timeStamp : Date.now();
      popupDrag = { id: ev.pointerId, startY: ev.clientY, dy: 0, moved: false, onHandle: true, t0: now, lastT: now };
    });

    sheet.addEventListener('pointermove', function (ev) {
      if (!popupDrag || ev.pointerId !== popupDrag.id) return;
      var dy = ev.clientY - popupDrag.startY;
      var now = (typeof ev.timeStamp === 'number' && ev.timeStamp > 0) ? ev.timeStamp : Date.now();
      if (!popupDrag.moved) {
        if (dy > 4) {
          popupDrag.moved = true;
          popupDrag.t0 = popupDrag.t0 || now;
          popupDrag.lastT = now;
          try { sheet.setPointerCapture(ev.pointerId); } catch (e) {}
          sheet.classList.remove('is-settling', 'is-closing');
          sheet.classList.add('is-dragging');
        } else {
          return;
        }
      }
      popupDrag.lastT = now;
      popupDrag.dy = Math.max(0, dy);
      sheet.style.transform = 'translateY(' + popupDrag.dy + 'px)';
      if (ev.cancelable) ev.preventDefault();
    });

    function endDrag(ev, canceled) {
      if (!popupDrag || ev.pointerId !== popupDrag.id) return;
      var d = popupDrag;
      popupDrag = null;
      try { sheet.releasePointerCapture(ev.pointerId); } catch (e) {}
      if (!d.moved) { sheet.classList.remove('is-dragging'); return; }
      var now = (typeof ev.timeStamp === 'number' && ev.timeStamp > 0) ? ev.timeStamp : Date.now();
      var dt = Math.max(1, now - d.t0);
      var velocity = d.dy / dt; // px/ms
      var far = d.dy >= POPUP_SWIPE_CLOSE_PX;
      var flick = d.dy >= POPUP_SWIPE_FLICK_PX && velocity >= POPUP_SWIPE_FLICK_VELOCITY;
      if (!canceled && (far || flick)) settle(true);
      else settle(false);
    }
    document.addEventListener('pointerup', function (ev) { endDrag(ev, false); });
    document.addEventListener('pointercancel', function (ev) { endDrag(ev, true); });
  }
  function renderPopup() {
    if (!popupState.kind || !el.cyPopupBody) return;
    clearNode(el.cyPopupBody);
    el.cyPopup.setAttribute('data-popup', popupState.kind);
    if (popupState.kind === 'date') renderDatePopup();
    else if (popupState.kind === 'moves') renderMovesPopup();
    else if (popupState.kind === 'rules') renderRulesPopup();
  }

  /* ① 날짜 클릭 팝업 — 전체 본문 + 스페셜 + 전체 편집 열기 / 스페셜 편집 */
  function cycleDayFullBody(info) {
    var d = (info && info.day) || {};
    var body = d.body != null && d.body !== '' ? d.body : (d.preview || '');
    return String(body || '');
  }
  function renderDatePopup() {
    if (popupState.kind !== 'date' || !el.cyPopupBody) return;
    var date = popupState.date;
    var p = dateParts(date);
    el.cyPopupTitle.textContent = p.m + '월 ' + p.d + '일 (' + CYCLE_DOW[p.w] + ')';
    var wrap = el.cyPopupBody;
    clearNode(wrap);
    var m = cycle.model;
    var info = (m && m.dayInfo) ? (m.dayInfo[date] || null) : null;
    var d = info && info.day ? info.day : null;
    var isEmpty = !info || !info.type || !info.day;
    if (info && info.type) {
      var head = pvEl('div', 'pop-meta');
      head.appendChild(pvEl('span', 'cy-badge ' + cycleTypeClass(info.type), info.type));
      var titleTxt = d && d.title ? String(d.title) : (info.specialOnly ? String(info.specialTitle || '') : '');
      if (titleTxt) head.appendChild(pvEl('span', 'pop-title', titleTxt));
      wrap.appendChild(head);
    }
    if (isEmpty) {
      wrap.appendChild(pvEl('p', 'pop-empty', '이 날짜에는 등록된 WOD가 없어요.'));
    } else if (!info.specialOnly) {
      var bodyText = cycleDayFullBody(info);
      if (bodyText.trim()) wrap.appendChild(pvEl('div', 'pop-bodytext', bodyText));
      else wrap.appendChild(pvEl('p', 'pop-empty', '본문이 비어 있어요.'));
    }
    if (info && info.special) {
      var sp = pvEl('div', 'pop-special');
      sp.appendChild(pvEl('div', 'pop-special-head', '스페셜 클래스'));
      var spTitle = info.specialTitle || (d && d.specialTitle) || '';
      if (spTitle) sp.appendChild(pvEl('div', 'pop-special-title', String(spTitle)));
      var spBody = d && d.specialBody ? String(d.specialBody) : '';
      if (spBody.trim()) sp.appendChild(pvEl('div', 'pop-bodytext pop-special-body', spBody));
      wrap.appendChild(sp);
    }
    var actions = pvEl('div', 'pop-actions');
    var editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.id = 'popOpenEdit';
    editBtn.className = 'pop-btn pop-btn-primary';
    editBtn.textContent = '전체 편집 열기';
    editBtn.addEventListener('click', function () { leavePopupToEdit('wod', date); });
    actions.appendChild(editBtn);
    if (info && info.special) {
      var spBtn = document.createElement('button');
      spBtn.type = 'button';
      spBtn.id = 'popOpenSpecial';
      spBtn.className = 'pop-btn';
      spBtn.textContent = '스페셜 편집';
      spBtn.addEventListener('click', function () { leavePopupToEdit('special', date); });
      actions.appendChild(spBtn);
    }
    wrap.appendChild(actions);
  }

  /* ② 전체 동작 보기 팝업 — 검색 + 에르그 포함/제외 + 전체 막대 (클릭 시 팝업 닫히며 달력 강조) */
  function popMovesTokens() {
    var q = String(popupState.movesQuery || '').trim();
    if (!q) return [];
    return q.split(/\s+/).map(function (t) {
      return t.replace(/^[^0-9A-Za-z\uAC00-\uD7A3]+|[^0-9A-Za-z\uAC00-\uD7A3]+$/g, '');
    }).filter(Boolean);
  }
  var popMoveHayCache = {};
  /** 전체 동작 보기 검색용 글감 — 그룹 이름 + 그 그룹에 묶인 CATALOG 원문 이름·별칭·한국어 키워드
   *  (예: KB Swing ← Heavy KB Swing, DB Thruster ← Synchro DB Thruster, DB OHP ← Single DB OHP·DB Strict Press) */
  function popMovementHay(name) {
    if (Object.prototype.hasOwnProperty.call(popMoveHayCache, name)) return popMoveHayCache[name];
    var parts = [String(name || '')];
    if (MOV && MOV.CATALOG) {
      for (var i = 0; i < MOV.CATALOG.length; i++) {
        var e = MOV.CATALOG[i];
        var g = MOV.groupMovementName ? MOV.groupMovementName(e.name) : e.name;
        if (g !== name) continue;
        parts.push(e.name);
        if (e.aliases && e.aliases.length) parts.push(e.aliases.join(' '));
        if (e.ko && e.ko.length) parts.push(e.ko.join(' '));
      }
    }
    var hay = parts.join(' ').toLowerCase();
    popMoveHayCache[name] = hay;
    return hay;
  }
  function popMovesMatch(name, toks) {
    if (!toks.length) return true;
    var low = popMovementHay(name);
    var words = low.match(/[a-z0-9]+/g) || [];
    for (var i = 0; i < toks.length; i++) {
      var tok = toks[i];
      var tlow = tok.toLowerCase();
      if (/^[a-z0-9]+$/.test(tlow)) {
        var hit = false;
        for (var w = 0; w < words.length; w++) if (words[w].indexOf(tlow) === 0) { hit = true; break; }
        if (!hit) return false;
      } else {
        var kws = cycleKoTerms(tok);
        var hit2 = false;
        if (kws) {
          for (var k = 0; k < kws.length; k++) if (low.indexOf(kws[k]) >= 0) { hit2 = true; break; }
        }
        if (!hit2 && low.indexOf(tlow) < 0) return false;
      }
    }
    return true;
  }
  function renderMovesPopup() {
    if (popupState.kind !== 'moves' || !el.cyPopupBody) return;
    var st = el.cyPopupBody.scrollTop;
    el.cyPopupTitle.textContent = '전체 동작 보기';
    var wrap = el.cyPopupBody;
    clearNode(wrap);
    var sw = pvEl('div', 'pop-searchwrap');
    var inp = document.createElement('input');
    inp.type = 'text';
    inp.id = 'popMovesSearch';
    inp.placeholder = '동작 검색 (예: DL, Squat, 월볼)';
    inp.autocomplete = 'off';
    inp.autocapitalize = 'off';
    inp.autocorrect = 'off';
    inp.spellcheck = false;
    inp.setAttribute('aria-label', '전체 동작 검색');
    inp.value = popupState.movesQuery || '';
    inp.addEventListener('input', function () {
      popupState.movesQuery = inp.value;
      renderMovesList();
    });
    sw.appendChild(inp);
    wrap.appendChild(sw);

    var head = pvEl('div', 'pop-moves-head');
    var cnt = pvEl('span', 'pop-moves-count', '');
    cnt.id = 'popMovesCount';
    head.appendChild(cnt);
    var erg = pvEl('div', 'cy-ergage');
    erg.setAttribute('role', 'group');
    erg.setAttribute('aria-label', '에르그·버피 동작 표시');
    var bToggle = document.createElement('button');
    bToggle.type = 'button';
    bToggle.id = 'popExcludeToggle';
    bToggle.className = 'cy-ergbtn';
    bToggle.textContent = '에르그·버피 제외';
    bToggle.title = '에르그와 버피 계열을 기본으로 뺏어 보기 (누르면 포함)';
    bToggle.setAttribute('aria-pressed', cycle.hideErg ? 'true' : 'false');
    bToggle.addEventListener('click', function () { setCycleHideErg(!cycle.hideErg); renderMovesPopup(); });
    erg.appendChild(bToggle);
    head.appendChild(erg);
    wrap.appendChild(head);

    var list = pvEl('div', 'pop-moves cy-moves');
    list.id = 'popMovesList';
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', '전체 동작 목록 — 누르면 팝업을 닫고 달력에서 강조');
    wrap.appendChild(list);
    renderMovesList();
    el.cyPopupBody.scrollTop = st;
  }
  function renderMovesList() {
    var list = $('popMovesList');
    if (!list) return;
    var cnt = $('popMovesCount');
    clearNode(list);
    var items = cycleTopList(cycle.index, 0, cycle.hideErg);
    var toks = popMovesTokens();
    var shown = items.filter(function (it) { return popMovesMatch(it.name, toks); });
    var maxCount = 0;
    items.forEach(function (it) { if (it.count > maxCount) maxCount = it.count; });
    if (cnt) {
      cnt.textContent = (toks.length ? '검색 ' + shown.length + '개 / ' : '') + '전체 ' + items.length + '개' + (cycle.hideErg ? ' · 에르그·버피 제외' : ' · 에르그·버피 포함');
    }
    if (!shown.length) {
      list.appendChild(pvEl('p', 'cy-moveempty', toks.length ? '검색과 맞는 동작이 없어요.' : (cycle.hideErg ? '에르그·버피를 뺀 동작이 없어요.' : '이 기간 본문에서 찾은 동작이 없어요.')));
      return;
    }
    shown.forEach(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cy-move' + (cycle.movement === item.name ? ' is-on' : '');
      btn.setAttribute('data-movement', item.name);
      btn.setAttribute('aria-pressed', cycle.movement === item.name ? 'true' : 'false');
      btn.appendChild(pvEl('span', 'cy-move-name', item.name));
      var track = pvEl('span', 'cy-move-track');
      var bar = pvEl('span', 'cy-move-bar');
      bar.style.width = (maxCount ? Math.max(4, Math.round(item.count / maxCount * 100)) : 0) + '%';
      track.appendChild(bar);
      btn.appendChild(track);
      btn.appendChild(pvEl('span', 'cy-move-count', item.count + '일'));
      btn.addEventListener('click', function () {
        cycle.movement = item.name;
        cycle.query = item.name;
        el.cySearch.value = item.name;
        closePopup(false);
        renderCycleHead();
        renderCycleSummary();
        syncCycleFilterUI();
        renderCycleGrid();
      });
      list.appendChild(btn);
    });
  }

  /* ③ 표기 규칙 관리 팝업 — 내장 규칙 ON/OFF(builtin:<id>) + 코치 추가 규칙 CRUD (PIN 보호 · 시트 저장)
   * M5: 팝업을 열 때 폼·틀을 한 번만 만들고, 목록이 늦게 도착해도 목록 칸만 다시 그린다.
   *     → 입력 중에 규칙 목록이 도착해도 입력값과 포커스가 유지된다. */
  var RULE_PREVIEW_SAMPLE = '20 Wall Ball\n10 DL\n30 Squat\n5 BB Deadlift';

  function rulePreviewSourceText() {
    var lines = [];
    var m = cycle.model;
    if (m && m.days) {
      Object.keys(m.days).forEach(function (dt) {
        var d = m.days[dt] || {};
        if (d.title) lines.push(String(d.title));
        var body = d.body != null && d.body !== '' ? d.body : (d.preview || '');
        if (body) lines = lines.concat(String(body).split('\n'));
      });
    }
    lines = lines.filter(function (l) { return String(l || '').trim(); });
    return lines.length ? lines.join('\n') : RULE_PREVIEW_SAMPLE;
  }

  function appendPreviewSamples(box, samples) {
    (samples || []).forEach(function (s) {
      var item = pvEl('div', 'rule-preview-item');
      var b = pvEl('div', 'rule-preview-before');
      b.appendChild(pvEl('span', 'rule-preview-tag', '전'));
      b.appendChild(document.createTextNode(String(s.before)));
      var a = pvEl('div', 'rule-preview-after');
      a.appendChild(pvEl('span', 'rule-preview-tag', '후'));
      a.appendChild(document.createTextNode(String(s.after)));
      item.appendChild(b);
      item.appendChild(a);
      box.appendChild(item);
    });
  }

  /** 규칙 저장 전 치환 미리보기 — 지금 로드된 월간 WOD 문장(없으면 예시 문장)으로 실제 before → after 를 보여 준다 */
  function updateRulePreview() {
    var box = $('popRulePreview');
    if (!box) return;
    clearNode(box);
    box.appendChild(pvEl('div', 'rule-preview-head', '치환 미리보기 (저장 전에 실제 바뀔 문장 확인)'));
    var from = String(ruleState.draft.from || '').replace(/\s+/g, ' ').trim();
    var to = String(ruleState.draft.to || '').replace(/\s+/g, ' ').trim();
    if (!from || !to) {
      box.appendChild(pvEl('p', 'rule-preview-empty', '바꿀 표기와 바뀔 표기를 입력하면 실제로 바뀔 문장을 보여줘요.'));
      return;
    }
    if (from === to) {
      box.appendChild(pvEl('p', 'rule-preview-empty', '바꿀 표기와 바뀔 표기가 같아요.'));
      return;
    }
    if (!MOV || !MOV.previewCustomRule) {
      box.appendChild(pvEl('p', 'rule-preview-empty', '미리보기를 사용할 수 없어요.'));
      return;
    }
    var res = MOV.previewCustomRule(from, to, rulePreviewSourceText(), 2);
    if (!res || !res.ok) {
      box.appendChild(pvEl('p', 'rule-preview-empty', '규칙을 만들 수 없어요. (80자 이하 · 같은 값 불가)'));
      return;
    }
    var hasDays = !!(cycle.model && cycle.model.days && Object.keys(cycle.model.days).length);
    if (res.count > 0) {
      box.appendChild(pvEl('p', 'rule-preview-count', (hasDays ? '지금 불러온 월간 WOD에서 ' : '예시 문장에서 ') + res.count + '곳이 바뀌어요'));
      appendPreviewSamples(box, res.samples);
      return;
    }
    var sample = MOV.previewCustomRule(from, to, RULE_PREVIEW_SAMPLE, 2);
    if (sample && sample.ok && sample.count > 0) {
      box.appendChild(pvEl('p', 'rule-preview-count', '지금 월간 WOD에는 바뀔 곳이 없어요. 예시 문장 기준 ' + sample.count + '곳:'));
      appendPreviewSamples(box, sample.samples);
    } else {
      box.appendChild(pvEl('p', 'rule-preview-empty', '지금 월간 WOD와 예시 문장 모두에서 "' + from + '" 가 들어간 곳을 찾지 못했어요.'));
    }
  }

  /** 폼 입력칸·제목·버튼 상태를 ruleState.editingId/draft 에 맞춘다 (입력값을 덮어쓰는 일은 편집 시작·취소·저장 성공 때만) */
  function syncRuleFormValues() {
    var pairs = [['popRuleFrom', 'from'], ['popRuleTo', 'to'], ['popRuleNote', 'note']];
    pairs.forEach(function (p) {
      var inp = $(p[0]);
      if (inp) inp.value = ruleState.draft[p[1]] || '';
    });
    var editing = !!ruleState.editingId;
    var head = $('popRuleFormHead');
    if (head) head.textContent = editing ? '규칙 수정' : '규칙 추가';
    var cancel = $('popRuleCancel');
    if (cancel) cancel.hidden = !editing;
    updateRulePreview();
  }

  function buildRulesPopup(wrap) {
    wrap.appendChild(pvEl('p', 'pop-desc', "/edit '표기 정리'에 쓰는 규칙이에요. 변경은 시트에 저장돼요. 다른 기기에서는 새로고침하거나 팝업을 다시 열면 반영돼요. 추가 규칙은 글자 그대로 찾아 바꿔요(정규식 아님)."));

    var errWrap = pvEl('div', 'rule-sec');
    errWrap.id = 'popRulesError';
    wrap.appendChild(errWrap);

    // 코치 추가 규칙 목록
    var secC = pvEl('div', 'rule-sec');
    var ch = pvEl('div', 'rule-sec-head');
    ch.appendChild(pvEl('span', null, '코치 추가 규칙'));
    var cc = pvEl('span', null, '0개');
    cc.id = 'popRuleCustomCount';
    ch.appendChild(cc);
    secC.appendChild(ch);
    var clist = pvEl('div', 'rule-list');
    clist.id = 'popCustomList';
    secC.appendChild(clist);
    wrap.appendChild(secC);

    // 추가/수정 폼 (한 번만 만든다 — 목록이 늦게 와도 이 DOM·입력값·포커스는 그대로)
    var form = pvEl('div', 'rule-form');
    form.id = 'popRuleForm';
    var head = pvEl('div', 'rule-form-head', '규칙 추가');
    head.id = 'popRuleFormHead';
    form.appendChild(head);
    function makeField(id, key, label, ph, max) {
      var f = pvEl('div', 'rule-field');
      var lb = document.createElement('label');
      lb.setAttribute('for', id);
      lb.textContent = label;
      var inpt = document.createElement('input');
      inpt.type = 'text';
      inpt.id = id;
      inpt.maxLength = max;
      inpt.placeholder = ph;
      inpt.autocomplete = 'off';
      inpt.autocapitalize = 'off';
      inpt.autocorrect = 'off';
      inpt.spellcheck = false;
      inpt.value = ruleState.draft[key] || '';
      inpt.addEventListener('input', function () {
        ruleState.draft[key] = inpt.value;
        if (ruleState.formMsg) {
          ruleState.formMsg = '';
          var mm = $('popRuleMsg');
          if (mm) { mm.hidden = true; mm.textContent = ''; }
        }
        if (key === 'from' || key === 'to') updateRulePreview();
      });
      f.appendChild(lb);
      f.appendChild(inpt);
      return f;
    }
    form.appendChild(makeField('popRuleFrom', 'from', '바꿀 표기', '예: Wall Ball', 80));
    form.appendChild(makeField('popRuleTo', 'to', '바뀔 표기', '예: WBS', 80));
    form.appendChild(makeField('popRuleNote', 'note', '메모 (선택)', '예: 2026-12-28 합의', 120));
    var pv = pvEl('div', 'rule-preview');
    pv.id = 'popRulePreview';
    form.appendChild(pv);
    var msg = pvEl('p', 'rule-msg', '');
    msg.id = 'popRuleMsg';
    msg.setAttribute('role', 'alert');
    msg.hidden = true;
    form.appendChild(msg);
    var fact = pvEl('div', 'rule-form-actions');
    var saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.id = 'popRuleSave';
    saveBtn.className = 'pop-btn pop-btn-primary pop-btn-sm';
    saveBtn.textContent = '규칙 추가';
    saveBtn.addEventListener('click', submitRuleForm);
    fact.appendChild(saveBtn);
    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.id = 'popRuleCancel';
    cancelBtn.className = 'pop-btn pop-btn-sm';
    cancelBtn.textContent = '수정 취소';
    cancelBtn.hidden = true;
    cancelBtn.addEventListener('click', cancelEditRule);
    fact.appendChild(cancelBtn);
    form.appendChild(fact);
    wrap.appendChild(form);

    // 내장 기본 규칙 목록 (접근 빈도가 낮아 폼 아래)
    var secB = pvEl('div', 'rule-sec');
    var bh = pvEl('div', 'rule-sec-head');
    bh.appendChild(pvEl('span', null, '내장 기본 규칙'));
    var bc = pvEl('span', null, '0개');
    bc.id = 'popRuleBuiltinCount';
    bh.appendChild(bc);
    secB.appendChild(bh);
    var blist = pvEl('div', 'rule-list');
    blist.id = 'popBuiltinList';
    secB.appendChild(blist);
    wrap.appendChild(secB);

    syncRuleFormValues();
  }

  function refreshRulesPopup() {
    if (popupState.kind !== 'rules' || !el.cyPopupBody) return;
    var editing = ruleState.editingId;
    if (editing && !ruleState.custom.some(function (r) { return r.id === editing; })) {
      editing = '';
      ruleState.editingId = '';
    }
    // 오류 · 로딩 안내
    var errWrap = $('popRulesError');
    if (errWrap) {
      clearNode(errWrap);
      if (ruleState.loading) errWrap.appendChild(pvEl('p', 'pop-empty', ruleState.loaded ? '목록을 새로 불러오는 중…' : '표기 규칙을 불러오는 중…'));
      if (ruleState.error) {
        var errP = pvEl('p', 'rule-msg', ruleState.error);
        errP.setAttribute('role', 'alert');
        errWrap.appendChild(errP);
        var retry = document.createElement('button');
        retry.type = 'button';
        retry.id = 'popRulesRetry';
        retry.className = 'pop-btn pop-btn-sm';
        retry.textContent = '다시 불러오기';
        retry.addEventListener('click', function () { loadRules(true); });
        errWrap.appendChild(retry);
      }
    }
    // 코치 추가 규칙 목록
    var clist = $('popCustomList');
    var ccount = $('popRuleCustomCount');
    if (ccount) ccount.textContent = ruleState.custom.length + '개';
    if (clist) {
      clearNode(clist);
      if (!ruleState.custom.length) {
        clist.appendChild(pvEl('p', 'pop-empty', '아직 추가한 규칙이 없어요.'));
      } else {
        ruleState.custom.forEach(function (r) {
          var row = pvEl('div', 'rule-row');
          row.setAttribute('data-rule-id', r.id);
          var txt = pvEl('div', 'rule-rowtext');
          txt.appendChild(pvEl('span', 'rule-label' + (r.enabled ? '' : ' is-off'), r.from + ' → ' + r.to));
          if (r.note) txt.appendChild(pvEl('span', 'rule-sub', r.note));
          row.appendChild(txt);
          var acts = pvEl('div', 'rule-actions');
          var tog = document.createElement('button');
          tog.type = 'button';
          tog.className = 'rule-toggle';
          tog.setAttribute('data-custom-toggle', r.id);
          tog.setAttribute('aria-pressed', r.enabled ? 'true' : 'false');
          tog.setAttribute('aria-label', r.from + ' → ' + r.to + ' 규칙 ' + (r.enabled ? '끄기' : '켜기'));
          tog.textContent = r.enabled ? 'ON' : 'OFF';
          tog.disabled = !!ruleState.saving;
          tog.addEventListener('click', function () { toggleCustomRule(r.id); });
          acts.appendChild(tog);
          var edit = document.createElement('button');
          edit.type = 'button';
          edit.className = 'pop-btn pop-btn-sm';
          edit.setAttribute('data-custom-edit', r.id);
          edit.textContent = '수정';
          edit.disabled = !!ruleState.saving;
          edit.addEventListener('click', function () { startEditRule(r.id); });
          acts.appendChild(edit);
          var del = document.createElement('button');
          del.type = 'button';
          del.className = 'pop-btn pop-btn-sm pop-btn-danger';
          del.setAttribute('data-custom-delete', r.id);
          del.textContent = '삭제';
          del.disabled = !!ruleState.saving;
          del.addEventListener('click', function () { deleteCustomRule(r.id); });
          acts.appendChild(del);
          row.appendChild(acts);
          clist.appendChild(row);
        });
      }
    }
    // 내장 기본 규칙 목록
    var builtins = (MOV && MOV.getBuiltinRules) ? MOV.getBuiltinRules() : [];
    var offCount = Object.keys(ruleState.disabled).length;
    var bc = $('popRuleBuiltinCount');
    if (bc) bc.textContent = builtins.length + '개' + (offCount ? ' · 끔 ' + offCount : '');
    var blist = $('popBuiltinList');
    if (blist) {
      clearNode(blist);
      builtins.forEach(function (b) {
        var enabled = !ruleState.disabled[b.id];
        var row = pvEl('div', 'rule-row');
        row.setAttribute('data-rule-id', 'builtin:' + b.id);
        var txt = pvEl('div', 'rule-rowtext');
        txt.appendChild(pvEl('span', 'rule-label' + (enabled ? '' : ' is-off'), b.label));
        row.appendChild(txt);
        var tog = document.createElement('button');
        tog.type = 'button';
        tog.className = 'rule-toggle';
        tog.setAttribute('data-builtin-id', b.id);
        tog.setAttribute('aria-pressed', enabled ? 'true' : 'false');
        tog.setAttribute('aria-label', b.label + ' 규칙 ' + (enabled ? '끄기' : '켜기'));
        tog.textContent = enabled ? 'ON' : 'OFF';
        tog.disabled = !!ruleState.saving;
        tog.addEventListener('click', function () { toggleBuiltinRule(b.id); });
        row.appendChild(tog);
        blist.appendChild(row);
      });
    }
    // 폼 상태(값은 건드리지 않고 버튼·메시지·비활성만 갱신)
    var head = $('popRuleFormHead');
    if (head) head.textContent = editing ? '규칙 수정' : '규칙 추가';
    var saveBtn = $('popRuleSave');
    if (saveBtn) {
      saveBtn.textContent = ruleState.saving ? '저장 중…' : (editing ? '수정 저장' : '규칙 추가');
      saveBtn.disabled = !!ruleState.saving;
    }
    var cancelBtn = $('popRuleCancel');
    if (cancelBtn) { cancelBtn.hidden = !editing; cancelBtn.disabled = !!ruleState.saving; }
    ['popRuleFrom', 'popRuleTo', 'popRuleNote'].forEach(function (id) {
      var inp = $(id);
      if (inp) inp.disabled = !!ruleState.saving;
    });
    var msg = $('popRuleMsg');
    if (msg) {
      msg.textContent = ruleState.formMsg || '';
      msg.hidden = !ruleState.formMsg;
    }
  }

  function renderRulesPopup() {
    if (popupState.kind !== 'rules' || !el.cyPopupBody) return;
    var st = el.cyPopupBody.scrollTop;
    el.cyPopupTitle.textContent = '표기 규칙';
    var wrap = el.cyPopupBody;
    if (!$('popRuleForm')) {
      clearNode(wrap);
      buildRulesPopup(wrap);
    }
    refreshRulesPopup();
    wrap.scrollTop = st;
  }

  /* ── 조작 ── */
  function enterCycleView() {
    if (!isValidDate(cycle.anchor)) cycle.anchor = cycleWeekStart(kstToday());
    ensureCycleData(false);
  }
  function openCycleDate(date, replaceHist) {
    if (!isValidDate(date)) return;
    flushDraftBeforeLeave(); // 대기 중인 초안을 먼저 저장해 둔다
    histCycleScroll = (window.pageYOffset || window.scrollY || 0);
    state.tab = 'wod';
    state.fromCycle = true;
    state.dirty = false;
    state.date = date;
    applyTabUI();
    if (replaceHist) {
      try { history.replaceState(histState('wod', date, true), '', histUrl('wod', date)); } catch (e) {}
    } else {
      histPush('wod', date, true);
    }
    try { window.scrollTo(0, 0); } catch (e) {}
    // 셀 클릭 → 정규 WOD로 이동하면 편집기 입력(로드 살패 시 안내 문구)으로 포커스를 옮긴다
    var p = loadDate(date);
    if (p && p.then) p.then(function () {
      if (state.tab !== 'wod' || state.date !== date) return;
      if (!el.formFields.hidden) {
        // WOD 유형이 접혀 있으면 본문 입력으로 포커스 (숨은 input 대신)
        var focusTarget = (el.titleCard && 'open' in el.titleCard && !el.titleCard.open) ? el.bodyInput : el.titleInput;
        try { focusTarget.focus({ preventScroll: true }); } catch (e) { try { focusTarget.focus(); } catch (e2) {} }
      } else if (!el.loadMsg.hidden) {
        try { el.loadMsg.focus({ preventScroll: true }); } catch (e) { try { el.loadMsg.focus(); } catch (e2) {} }
      }
    });
  }
  /** 스페셜 배지 클릭 → 스페셜 클래스 탭으로 전환하고 그 날짜의 스페셜을 불러온다 */
  function openCycleSpecial(date, replaceHist) {
    if (!isValidDate(date)) return;
    flushDraftBeforeLeave(); // 대기 중인 초안을 먼저 저장해 둔다
    histCycleScroll = (window.pageYOffset || window.scrollY || 0);
    state.tab = 'special';
    state.fromCycle = true;
    state.dirty = false;
    state.date = date;
    applyTabUI();
    if (replaceHist) {
      try { history.replaceState(histState('special', date, true), '', histUrl('special', date)); } catch (e) {}
    } else {
      histPush('special', date, true);
    }
    try { window.scrollTo(0, 0); } catch (e) {}
    var p = loadSpecial(date);
    if (p && p.then) p.then(function () {
      if (state.tab !== 'special' || state.date !== date) return;
      if (!el.formFields.hidden) {
        // WOD 유형은 정규·스페셜 모두 기본 접힘 — 본문 입력으로 포커스를 옮긴다
        var sFocus = (el.titleCard && 'open' in el.titleCard && !el.titleCard.open) ? el.bodyInput : el.titleInput;
        try { sFocus.focus({ preventScroll: true }); } catch (e) { try { sFocus.focus(); } catch (e2) {} }
      } else if (!el.loadMsg.hidden) {
        try { el.loadMsg.focus({ preventScroll: true }); } catch (e) { try { el.loadMsg.focus(); } catch (e2) {} }
      }
    });
  }
  function setCycleWeeks(w) {
    if (w !== 1 && w !== 4 && w !== 8) return;
    if (cycle.weeks === w) return;
    cycle.weeks = w;
    try { localStorage.setItem(CYCLE_SPAN_KEY, String(w)); } catch (e) {}
    ensureCycleData(false);
  }
  function shiftCycle(weeksDelta) {
    if (!isValidDate(cycle.anchor)) cycle.anchor = cycleWeekStart(kstToday());
    cycle.anchor = addDays(cycle.anchor, weeksDelta * cycle.weeks * 7);
    ensureCycleData(false);
  }
  function onCycleSearchInput() {
    el.cySearchClear.hidden = !(el.cySearch.value || '').length;
    if (cycleSearchTimer) clearTimeout(cycleSearchTimer);
    cycleSearchTimer = setTimeout(function () {
      cycleSearchTimer = null;
      var q = String(el.cySearch.value || '').trim();
      if (q === cycle.query && (!cycle.movement || cycle.movement === q)) return;
      cycle.query = q;
      cycle.movement = ''; // 직접 입력하면 막대 선택은 푼다
      syncCycleFilterUI();
      renderCycleHead();
      renderCycleGrid();
    }, 90);
  }
  function bindCycleEvents() {
    if (!el.cycleView) return;
    el.tabCycleBtn.addEventListener('click', function () { setTab('cycle'); });
    if (el.cySpan1) el.cySpan1.addEventListener('click', function () { setCycleWeeks(1); });
    el.cySpan4.addEventListener('click', function () { setCycleWeeks(4); });
    el.cySpan8.addEventListener('click', function () { setCycleWeeks(8); });
    if (el.cySpecialToggle) el.cySpecialToggle.addEventListener('click', function () {
      cycle.filterType = cycle.filterType === '스페셜' ? '' : '스페셜';
      syncCycleFilterUI();
      renderCycleGrid();
    });
    if (el.cyRulesBtn) el.cyRulesBtn.addEventListener('click', function () { openPopup('rules'); });
    if (el.cyAllMovesBtn) el.cyAllMovesBtn.addEventListener('click', function () { openPopup('moves'); });
    if (el.cyPopupClose) el.cyPopupClose.addEventListener('click', function () { closePopup(false); });
    if (el.cyPopup) el.cyPopup.addEventListener('click', function (ev) {
      if (ev.target === el.cyPopup) closePopup(false); // 바깥(어두운 배경) 터치로 닫기
    });
    bindPopupSwipe();
    document.addEventListener('keydown', function (ev) {
      if (!popupState.kind) return;
      // M6: 한글 조합 중(e.isComposing / keyCode 229) Esc 는 팝업을 닫지 않는다
      if (ev.key === 'Escape') {
        if (ev.isComposing || ev.keyCode === 229) return;
        closePopup(false);
        return;
      }
      // M6: 팝업 안 포커스 트랩 — Tab / Shift+Tab 이 팝업 밖으로 나가지 않게 순환
      if (ev.key === 'Tab') {
        var sheet = el.cyPopupSheet;
        if (!sheet) return;
        var nodes = sheet.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        var list = [];
        for (var i = 0; i < nodes.length; i++) {
          var n = nodes[i];
          if (n.disabled || n.hidden) continue;
          if (n.getClientRects().length === 0) continue;
          list.push(n);
        }
        if (!list.length) { ev.preventDefault(); return; }
        var first = list[0], last = list[list.length - 1];
        var active = document.activeElement;
        if (!active || active === sheet || !sheet.contains(active)) {
          ev.preventDefault();
          (ev.shiftKey ? last : first).focus();
          return;
        }
        if (ev.shiftKey && active === first) { ev.preventDefault(); last.focus(); return; }
        if (!ev.shiftKey && active === last) { ev.preventDefault(); first.focus(); return; }
      }
    });
    el.cyPrev.addEventListener('click', function () { shiftCycle(-1); });
    el.cyNext.addEventListener('click', function () { shiftCycle(1); });
    el.cyToday.addEventListener('click', function () {
      cycle.anchor = cycleWeekStart(kstToday());
      cycle.scrollThisWeek = cycleIsMobile(); // 모바일이면 렌더 후 이번 주 카드로 부드럽게 스크롤
      ensureCycleData(false);
    });
    el.cyReload.addEventListener('click', function () { ensureCycleData(true); });
    el.cyRetry.addEventListener('click', function () { ensureCycleData(true); });
    el.cySearch.addEventListener('input', onCycleSearchInput);
    el.cySearch.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        el.cySearch.value = '';
        onCycleSearchInput();
      }
    });
    el.cySearchClear.addEventListener('click', function () {
      el.cySearch.value = '';
      cycle.query = '';
      cycle.movement = '';
      if (cycleSearchTimer) { clearTimeout(cycleSearchTimer); cycleSearchTimer = null; }
      syncCycleFilterUI();
      renderCycleHead();
      renderCycleGrid();
      try { el.cySearch.focus(); } catch (e) {}
    });
    if (el.cySummaryToggle) el.cySummaryToggle.addEventListener('click', function () {
      cycle.summaryOpen = !cycle.summaryOpen;
      applyCycleSummaryUI();
    });
    if (el.cyExcludeToggle) el.cyExcludeToggle.addEventListener('click', function () { setCycleHideErg(!cycle.hideErg); });
  }

  /* ── 히스토리 복원 · '← 월간 보기' 복귀 ── */
  function restoreCycleScroll() {
    var y = histCycleScroll;
    histCycleScroll = null;
    if (y == null) return;
    try { window.scrollTo(0, y); } catch (e) {}
    try {
      if (window.requestAnimationFrame) window.requestAnimationFrame(function () { try { window.scrollTo(0, y); } catch (e) {} });
    } catch (e) {}
  }
  /** popstate 로 돌아온 history.state 에 맞춰 탭·날짜를 복원한다 (다시 pushState 하지 않는다) */
  function applyHistoryState(st) {
    if (!st || typeof st !== 'object') return;
    flushDraftBeforeLeave(); // 날짜·탭을 옮기기 전에 대기 중인 초안을 먼저 저장
    var tab = st.tab === 'special' ? 'special' : (st.tab === 'cycle' ? 'cycle' : 'wod');
    var date = isValidDate(st.date) ? st.date : state.date;
    var fromCycle = !!st.fromCycle;
    if (el.editorScreen.hidden) {
      // 잠금 화면에서는 상태만 맞춰 둔다 (PIN 을 풀면 loadCurrent 가 그 화면을 연다)
      state.tab = tab; state.date = date; state.fromCycle = fromCycle;
      applyTabUI();
      return;
    }
    if (tab === 'cycle') {
      state.tab = 'cycle';
      state.dirty = false;
      state.fromCycle = false;
      applyTabUI();
      enterCycleView();       // 캐시·검색어·4/8주·에르그 제외 선택은 메모리에 그대로 남아 있다
      restoreCycleScroll();
      return;
    }
    if (state.tab === tab && state.date === date && ((tab === 'special' && state.special) || (tab === 'wod' && state.loaded))) {
      state.fromCycle = fromCycle;
      applyTabUI();
      return;
    }
    state.tab = tab;
    state.date = date;
    state.fromCycle = fromCycle;
    state.dirty = false;
    applyTabUI();
    try { window.scrollTo(0, 0); } catch (e) {}
    histRestoring = true;     // loadDate/loadSpecial 안의 updateDateUI 가 replaceState 하지 않게
    try { loadCurrent(date); } finally { histRestoring = false; }
  }
  window.addEventListener('popstate', function (ev) {
    if (popupState.suppressPop) { popupState.suppressPop = false; return; } // closePopup 의 history.back() 되돌림
    if (popupState.kind) { closePopup(true); return; } // 뒤로가기 → 열려 있는 팝업만 닫는다
    applyHistoryState(ev.state);
  });
  if (el.backToCycleBtn) el.backToCycleBtn.addEventListener('click', function () {
    // 월간 보기에서 날짜/배지를 눌러 들어온 항목이면 history.back() 으로 자연스럽게 되돌아간다
    if (history.state && history.state.fromCycle) {
      try { history.back(); return; } catch (e) {}
    }
    setTab('cycle');
  });

  /* 날짜·탭이 바뀔 때 본문 도우미 상태를 초기화 */
  function resetBodyHelpers() {
    if (histTimer) { clearTimeout(histTimer); histTimer = null; }
    closeAutocomplete();
    state.ac.muted = false;
    state.ac.composing = false;
    state.norm.applied = null;
    state.norm.dismissed = '';
    state.num.applied = null;
    state.num.dismissed = '';
    state.autoNote.skip = false;
    if (el.autoNoteSkipInput) el.autoNoteSkipInput.checked = false;
    if (el.autoNoteBanner) el.autoNoteBanner.hidden = true;
    if (el.previewAutoNoteBadge) el.previewAutoNoteBadge.hidden = true;
    state.history.open = null;
    state.history.openDir = null;
    hideNormBanner();
    hideNumberBanner();
  }

  /* 본문을 불러온 직후: 배너·이력을 지금 본문으로 다시 그린다 */
  function afterBodyLoaded() {
    closeAutocomplete();
    updateNormalizeBanner();
    updateNumberBanner();
    updateAutoNoteBanner();
    updateTypoChips();
    updateMemoWarnings();
    renderHistory();
  }

  /* ── 이벤트 ── */
  el.lockForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var pin = el.pinInput.value;
    if (!pin) {
      el.lockError.hidden = false;
      el.lockError.textContent = 'PIN 을 입력해 주세요.';
      return;
    }
    el.lockBtn.disabled = true;
    el.lockError.hidden = true;
    var gen = authGen;
    verifyPin(pin).then(function (r) {
      if (gen !== authGen) {
        // 기다리는 사이 잠금(로그아웃)이 일어났다 — 늦은 성공이면 서버가 내려 준 쿠키도 바로 지운다
        if (r.ok) { try { cookiePost({ action: 'logout' }).catch(function () {}); } catch (e) {} }
        return;
      }
      el.lockBtn.disabled = false;
      if (r.ok) {
        state.authed = true;
        clearLegacyPinStorage();
        showEditor();
        loadCurrent();
        return;
      }
      el.lockError.hidden = false;
      if (r.status === 401) el.lockError.textContent = 'PIN 이 올바르지 않습니다. 다시 확인해 주세요.';
      else if (r.status === 429) el.lockError.textContent = 'PIN 시도가 너무 많아요. 잠시 후 다시 시도해 주세요.';
      else if (r.status === 503) el.lockError.textContent = '설정 대기 중이에요. (' + ((r.json && r.json.missing_env) || '환경변수') + ' 미설정)';
      else el.lockError.textContent = (r.json && r.json.message) || '지금은 확인할 수 없어요. 잠시 후 다시 시도해 주세요.';
      el.pinInput.select();
    }).catch(function () {
      if (gen !== authGen) return;
      el.lockBtn.disabled = false;
      el.lockError.hidden = false;
      el.lockError.textContent = '네트워크 오류로 확인하지 못했어요. 잠시 후 다시 시도해 주세요.';
    });
  });

  el.lockNowBtn.addEventListener('click', lockNow);

  el.prevBtn.addEventListener('click', function () { goDate(addDays(state.date, -1)); });
  el.nextBtn.addEventListener('click', function () { goDate(addDays(state.date, 1)); });
  el.todayBtn.addEventListener('click', function () { goDate(kstToday()); });
  el.tomorrowBtn.addEventListener('click', function () { goDate(addDays(kstToday(), 1)); });
  el.dateInput.addEventListener('change', function () {
    var v = el.dateInput.value;
    if (isValidDate(v)) goDate(v); else el.dateInput.value = state.date;
  });

  el.typeInput.addEventListener('input', function () { markDirty(); schedulePreview(); });
  el.titleInput.addEventListener('input', function () { markDirty(); schedulePreview(); });

  /* 본문 입력: 미리보기·전후 이력·표기 배너를 갱신하고 자동완성 후보를 띄운다. */
  el.bodyInput.addEventListener('input', function () {
    state.ac.muted = false;
    markDirty();
    schedulePreview();
    scheduleHistory();
    updateNormalizeBanner();
    updateNumberBanner();
    updateAutoNoteBanner();
    updateTypoChips();
    updateMemoWarnings();
    updateAutocomplete(); // 조합(IME) 중에도 목록만 갱신 — 키보드 가로채기는 아래 keydown 에서 막는다
  });
  el.bodyInput.addEventListener('compositionstart', function () { state.ac.composing = true; });
  el.bodyInput.addEventListener('compositionend', function () {
    state.ac.composing = false;
    updateAutocomplete();
    updateNormalizeBanner();
    updateNumberBanner();
    updateAutoNoteBanner();
    updateTypoChips();
    updateMemoWarnings();
  });
  el.bodyInput.addEventListener('keydown', function (ev) {
    // 한글 IME 조합 중 Enter·방향키는 조합 확정/커서 이동을 방해하지 않는다
    if (ev.isComposing || state.ac.composing || ev.keyCode === 229) return;
    if (!state.ac.open || !state.ac.items.length) return;
    if (ev.key === 'ArrowDown') { ev.preventDefault(); moveActive(1); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); moveActive(-1); }
    else if (ev.key === 'Tab') { ev.preventDefault(); selectAutocomplete(state.ac.active >= 0 ? state.ac.active : 0); }
    else if (ev.key === 'Enter') {
      if (state.ac.active >= 0) { ev.preventDefault(); selectAutocomplete(state.ac.active); }
      else closeAutocomplete(); // 고른 항목이 없으면 Enter 는 새 줄
    }
    else if (ev.key === 'Escape') { ev.preventDefault(); closeAutocomplete(); }
  });
  el.bodyInput.addEventListener('keyup', function (ev) {
    if (ev.isComposing || state.ac.composing) return;
    var k = ev.key;
    if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'Enter' || k === 'Tab' || k === 'Escape') return;
    updateAutocomplete();
  });
  el.bodyInput.addEventListener('click', function () {
    if (Date.now() - state.ac.pointerAt < 600) return; // 목록 항목을 탭/클릭한 직후 본문에 떨어진 클릭은 무시 (목록 재열림 방지)
    state.ac.muted = false; updateAutocomplete();
  });
  el.bodyInput.addEventListener('focus', function () { positionAutocomplete(); });
  el.bodyInput.addEventListener('blur', function () {
    setTimeout(function () {
      if (state.ac.pointer) return; // 목록 안에서 누르는 중 → pointerup/cancel 에서 판단
      if (document.activeElement !== el.bodyInput) closeAutocomplete();
    }, 0);
  });

  /* 목록 항목 포인터 — 터치 스크롤 오선택 방지
   *   pointerdown: 좌표·pointerId 만 기록 (선택하지 않음 · 터치는 preventDefault 하지 않아 네이티브 스크롤 유지)
   *   pointermove: 10px 이상 움직이면 moved=true (스크롤/드래그)
   *   pointerup  : 같은 pointerId·moved=false·같은 항목 위에서 끝났을 때만 선택
   *   pointercancel: 초기화 (스크롤에 브라우저가 포인터를 가져가면 선택하지 않음) */
  function onAcPointerMove(ev) {
    var p = state.ac.pointer;
    if (!p || ev.pointerId !== p.id) return;
    if (Math.abs(ev.clientX - p.x) >= 10 || Math.abs(ev.clientY - p.y) >= 10) p.moved = true;
  }
  function onAcPointerUp(ev) {
    var p = state.ac.pointer;
    if (!p || ev.pointerId !== p.id) return;
    detachAcPointer();
    state.ac.pointer = null;
    if (p.moved) return; // 스크롤/드래그였으면 선택하지 않는다
    var at = null;
    try { at = document.elementFromPoint(ev.clientX, ev.clientY); } catch (e) {}
    var btn = at && at.closest ? at.closest('.ac-item') : null;
    if (!btn || btn !== p.btn) return; // 같은 항목 위에서 끝났을 때만
    try { ev.preventDefault(); } catch (e2) {}
    state.ac.pointerAt = Date.now();
    selectAutocomplete(p.index);
  }
  function onAcPointerCancel(ev) {
    var p = state.ac.pointer;
    if (!p || (ev && ev.pointerId !== undefined && ev.pointerId !== p.id)) return;
    detachAcPointer();
    state.ac.pointer = null;
    if (document.activeElement !== el.bodyInput) closeAutocomplete();
  }
  function attachAcPointer() {
    window.addEventListener('pointermove', onAcPointerMove, true);
    window.addEventListener('pointerup', onAcPointerUp, true);
    window.addEventListener('pointercancel', onAcPointerCancel, true);
  }
  function detachAcPointer() {
    window.removeEventListener('pointermove', onAcPointerMove, true);
    window.removeEventListener('pointerup', onAcPointerUp, true);
    window.removeEventListener('pointercancel', onAcPointerCancel, true);
  }
  el.acList.addEventListener('pointerdown', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.ac-item') : null;
    if (!btn) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    detachAcPointer();
    state.ac.pointer = {
      id: ev.pointerId, x: ev.clientX, y: ev.clientY, moved: false,
      index: Number(btn.getAttribute('data-index')), btn: btn, pointerType: ev.pointerType || ''
    };
    attachAcPointer();
    // 마우스는 텍스트 포커스 유지용으로만 기본 동작을 막는다. 터치는 그대로 두어 목록 네이티브 스크롤(touch-action: pan-y)을 살린다.
    if (ev.pointerType === 'mouse') ev.preventDefault();
  });
  el.acList.addEventListener('click', function (ev) {
    if (Date.now() - state.ac.pointerAt < 600) return; // pointerup 에서 이미 선택됨
    var btn = ev.target && ev.target.closest ? ev.target.closest('.ac-item') : null;
    if (!btn) return;
    state.ac.pointerAt = Date.now();
    selectAutocomplete(Number(btn.getAttribute('data-index')));
  });
  if (el.typoChips) el.typoChips.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.typo-chip') : null;
    if (!btn) return;
    applyTypoSuggestion(btn);
  });
  if (el.memoWarn) el.memoWarn.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.memo-chip') : null;
    if (!btn) return;
    applyMemoPrefix(btn);
  });

  el.normApplyBtn.addEventListener('click', applyNormalize);
  el.normUndoBtn.addEventListener('click', undoNormalize);
  el.normDismissBtn.addEventListener('click', dismissNormalize);
  el.numApplyBtn.addEventListener('click', applyNumbering);
  el.numUndoBtn.addEventListener('click', undoNumbering);
  el.numDismissBtn.addEventListener('click', dismissNumbering);
  if (el.autoNoteSkipInput) el.autoNoteSkipInput.addEventListener('change', function () {
    state.autoNote.skip = !!el.autoNoteSkipInput.checked;
    updateAutoNoteBanner();
  });

  el.typeChips.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.chip') : null;
    if (!btn) return;
    var t = btn.getAttribute('data-type');
    if (!t) return;
    el.typeInput.value = t;
    markDirty();
    schedulePreview();
    el.typeInput.focus();
  });
  el.previewToggle.addEventListener('click', function () { setPreviewOpen(!previewOpen); });
  window.addEventListener('resize', function () { positionAutocomplete(); schedulePreview(); });
  if (window.visualViewport) {
    // 모바일 가상 키보드가 올라오면 visualViewport 높이가 줄어든다 → 후보 목록을 키보드 위 가시 영역 안으로 다시 배치
    window.visualViewport.addEventListener('resize', positionAutocomplete);
    window.visualViewport.addEventListener('scroll', positionAutocomplete);
  }
  window.addEventListener('scroll', function () { if (state.ac.open) positionAutocomplete(); }, true);
  if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
    document.fonts.ready.then(function () { schedulePreview(); }).catch(function () {});
  }

  el.saveBtn.addEventListener('click', function () {
    if (state.tab === 'special') saveSpecial(); else saveWod();
  });
  // 초안 배지의 게시 — 본문의 게시 버튼과 같은 저장 흐름
  if (el.draftPublishBtn) el.draftPublishBtn.addEventListener('click', function () {
    if (state.tab === 'special') saveSpecial(); else saveWod();
  });
  if (el.draftDiscardBtn) el.draftDiscardBtn.addEventListener('click', discardDraft);
  el.deleteBtn.addEventListener('click', deleteSpecial);
  el.reloadBtn.addEventListener('click', function () {
    flushDraftBeforeLeave();
    loadCurrent();
  });
  el.tabWodBtn.addEventListener('click', function () { setTab('wod'); });
  el.tabSpecialBtn.addEventListener('click', function () { setTab('special'); });
  bindCycleEvents();

  // 페이지를 떠나는 순간 대기 중인 초안을 localStorage 에 즉시 저장 (서버 전송 없음)
  window.addEventListener('pagehide', flushDraftBeforeLeave);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) flushDraftBeforeLeave();
  });

  /* ── 시작 ── */
  (function init() {
    var qDate = '';
    try { qDate = new URLSearchParams(location.search).get('date') || ''; } catch (e) {}
    var hashNav = parseHistHash();   // #cycle · #wod=YYYY-MM-DD · #special=YYYY-MM-DD (새로고침·공유 링크 복원)
    var initDate = (hashNav && isValidDate(hashNav.date)) ? hashNav.date : '';
    if (isValidDate(qDate)) initDate = qDate;
    state.date = initDate || kstToday();
    state.tab = hashNav ? hashNav.tab : 'wod';
    state.fromCycle = false;
    el.dateInput.value = state.date;
    applyTabUI();
    try { history.replaceState(histState(state.tab, state.date, false), '', histUrl(state.tab, state.date)); } catch (e) {}

    // 예전 평문 PIN 저장(localStorage dot_edit_pin · sessionStorage dotCoachEditPin)을 먼저 지우고
    // 400일 쿠키 세션을 확인한다 (불러올 때마다 서버가 쿠키를 자동 연장).
    clearLegacyPinStorage();
    var initGen = authGen;
    cookiePost({ action: 'session' }).then(function (res) {
      return parseJsonSafe(res).then(function (j) {
        if (initGen !== authGen) {
          // 기다리는 사이 잠금이 일어났다 — 늦은 세션 응답으로 화면·쿠키를 되살리지 않는다
          if (res.status === 200 && j && j.ok === true && j.authenticated === true) { try { cookiePost({ action: 'logout' }).catch(function () {}); } catch (e) {} }
          return;
        }
        if (res.status === 200 && j && j.ok === true && j.authenticated === true) {
          state.authed = true;
          clearLegacyPinStorage();
          showEditor();
          loadCurrent();
          return;
        }
        if (res.status === 503) {
          showLock('지금은 사용할 수 없어요. 설정을 확인해 주세요. (' + ((j && j.missing_env) || '환경변수') + ' 미설정)');
          return;
        }
        showLock('');
      });
    }).catch(function () {
      if (initGen !== authGen) return;
      showLock('');
    });
  })();
})();
