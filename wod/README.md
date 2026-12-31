# /wod — 회원용 와드·기록 페이지 (초안)

1월부터 회원이 폰으로 바로 여는 **와드 확인 + 기록 입력 + 내 기록/PR + 오늘의 보드** 화면입니다.
`/tv`(센터 TV)와 같은 `/api/wod` 위에 올라가고, 기록 저장은 운영 시트의 **`회원기록`** 탭에 쌓입니다.
와드는 운영 시트의 스케줄 탭(**`12월 임시 스케줄`** · **`1-2월 통합 스케줄`** · **`3-4월 통합 스케줄`**)에서 읽습니다.
**Apps Script 웹 앱 1번 배포**로 `/tv` + `/wod` + `회원기록` + `/edit` 이 한 번에 연결됩니다.

- 화면: `https://dayoftraining.vercel.app/wod`
- 코치 전용 와드 편집: `https://dayoftraining.vercel.app/edit` (PIN 보호 · `api/wod-edit.js` · v1.4.0 — `정규 와드` | `스페셜 클래스` 탭)
- 데모 미리보기(서버·시트 없이 샘플 데이터): `https://dayoftraining.vercel.app/wod?demo=1`
- 설정 대기 화면 미리보기: `/wod?demo=1&setup=1`
- API: `/api/records`

이 페이지와 API에는 **GA4·Meta 픽셀·GTM·Clarity 등 어떤 추적 코드도 넣지 않습니다.** (`noindex`)
기존 랜딩(`index.html`), `/quiz`, `/tv/index.html`, `CLAUDE_BRIEF.md` 는 수정하지 않았습니다. (`api/wod.js` 는 구글 시트 전용입니다)

---

## 회원용 와드 뷰어 (기본) · 2026-12-23 개편

- 기본 `/wod`(주소에 `?records=1` 없음)는 **회원용 와드 뷰어만** 보여 줍니다. 기록 입력·내 기록·오늘의 보드·로그인(이름/뒷 4자리)·닉네임 UI 는 DOM 에서 빠지고, 기록 기능은 `?records=1` 로만 열립니다(백엔드 `api/records.js`·Apps Script·`회원기록` 탭은 그대로).
- 상단 **일간 | 주간 | 월간** 전환(기본 일간).
  - **일간**: `/tv` 의 줄맞춤·줄바꿈 규칙(고정폭 번호 `tabular-nums`, `.nw.spec` 괄호, 컷 라벨 `Cash in:`·`Time Cap:` 강조, 제목 `·`/`|` 분리, 영문 동작명 줄바꿈 보호, 코치 프로그램 제목 숨김)을 그대로 이식. 스페셜 클래스가 있는 날은 `정규 / 스페셜` 전환(`?view=special`).
  - **주간**: 월~일 목록. 날짜를 누르면 그 날 일간으로 이동.
  - **월간**: 월~일 달력 그리드(날짜 + 수업 종류 칩). 날짜를 누르면 그 날 일간으로 이동.
- 브랜드 로고를 누르면 테마 전환(`dark ↔ white` 두 가지 — 예전 `beige` 테마는 제거), `localStorage(dot_wod_theme)` 와 `?theme=` 에 기억.
- **손가락·가독성 조정 (2026-12-24)**: 일간/주간/월간 탭 높이 40 → **44px**(터치 최소 기준), 로고는 보이는 크기는 그대로 두고 `::after` 로 누르는 영역만 44px 이상으로 확대, 주간 카드 종류 배지 10.5 → 11.5px · 제목 13 → 14.5px, 월간 칸 56 → 66px · 날짜 13.5 → 14.5px · 종류 표시 8.5 → 10px(360px 이하 9px), 중량 괄호 글자 0.72 → 0.78em. 320·390px 폰 폭에서 넘침·잘림 0.
- 주소 옵션: `?range=day|week|month` · `?date=YYYY-MM-DD` · `?theme=dark|white` · `?view=special` · `?records=1`(기록 모드) · `?note=0`(코칭 노트 숨김) · `?demo=1` · `?xmas=1|0` · `?season=xmas|newyear|lunar|samil|off`.
- **시즌 포인트 (2026-12-25)**: `/tv` 시즌 캘린더와 같은 날짜 규칙만 은은하게 반영합니다(금색 없음 · 눈송이·배경 연출 같은 장식 없음 · 다크·화이트 두 테마 모두).
  - 기간(KST): **크리스마스 `2026-12-24 ~ 12-31`**(`/tv` 크리스마스 게이트와 동일, 딥 파인 그린·베리 레드·스노우 화이트/실버) · **새해 `2027-01-01 ~ 01-10`**(딥네이비·실버/화이트·레드) · **설날 `2027-02-03 ~ 02-09`**(쪽빛·복주머니 레드·달빛 화이트) · **삼일절 `2027-02-26 ~ 03-04`**(먹빛 네이비·태극 레드·화이트). 12/24 확정 시즌 캘린더(기본 7일 이상) 그대로.
  - 보이는 날짜 기준: 일간=그 날짜, 주간=보는 주의 앵커 날짜(없으면 주 안에 시즌이 겹칠 때), 월간=그 달 앵커·범위가 시즌과 겹칠 때. 날짜를 넘기면 바로 바뀝니다.
  - 미리보기/강제: `?xmas=1` 강제 켜짐 · `?xmas=0` 강제 꺼짐(`/tv` 와 같은 규칙) · `?season=newyear|lunar|samil|off` · 또는 `?date=2027-01-01` 처럼 날짜를 바꿔 보기.
  - 바뀌는 것: 상단 3px 그라디언트 리본(장식, `pointer-events:none`, `body` 기준 `absolute`라 스크롤하면 헤더와 함께 위로 사라짐 — `fixed` 로 되돌리지 말 것: iOS Safari 스크롤 시 헤더 글자를 가로지름), 상단바의 작은 시즌 칩(점 + `크리스마스`·`새해`·`설날`·`삼일절`), 활성 탭(`일간` 등)·`오늘` pill·오늘 칸/링, 와드 카드 왼쪽 3px 선, `date-nav` 테두리 색. 글자 크기·간격·줄바꿈·WOD 본문은 그대로이고, 시즌 밖이면 `data-season=""` 로 예전과 똑같습니다.
  - 대비(계산값): 활성 채움 위 글자 6.5~13.2:1, 칩 글자 6.9~13.9:1, 오늘 링 4.2~9.9:1 — 다크·화이트 8조합 전부 통과.
- 범위 조회 API: `GET /api/wod?from=YYYY-MM-DD&to=YYYY-MM-DD`(최대 42일) → `{ ok, from, to, count, days: { 'YYYY-MM-DD': { classType, title, holiday, special, preview, … } } }`.
  - `&bodies=1` 을 붙이면 날짜별 `days[d].body` 에 원문 본문도 함께 내려줍니다(/edit `전후 등장 이력` 이 ±4주 이웃 와드의 동작명을 읽을 때 사용, 최대 4000자). 붙이지 않으면 예전과 같은 요약만 내려줍니다.
  - 주간(10일 이하)=날짜별 `mode=wod` 병렬 조회(스페셜·휴강 포함), 월간=Apps Script `mode=wod_all` 1번 + 누락 평일만 몇 개 확인. 서버리스 메모리 캐시(90~120초)와 CDN `s-maxage=120, stale-while-revalidate=60` 으로 반복 조회는 업스트림 호출 0회.

---

## 기록 모드 (`?records=1`) 화면 구성 (모바일 390px 기준, 4탭)

| 탭 | 내용 |
| --- | --- |
| **오늘 와드** | `GET /api/wod?date=YYYY-MM-DD` 실시간 조회. `‹ 날짜 ›` 이동(+`오늘로`), 수업 로고는 `/tv/logos/{type}.png` 재사용(검은 로고라 베이지 플레이트 위에 표시). 아래에 `이 날 기록 남기기` · `이 날 보드 보기` |
| **기록 입력** | 이름 + 휴대폰 뒷 4자리(브라우저 `localStorage`에 기억 → 재방문 시 자동 채움), 날짜, 종목(자유 입력 + 추천칩 `Back Squat` `Deadlift` `Clean` `Push Press` `Bench Press` `WOD`), 기록값, 단위(`kg` `lb` `회` `라운드` `시간`), 메모 → `POST /api/records` |
| **내 기록** | 같은 이름 + 뒷 4자리 기준 **종목별 최고기록(PR) 카드** + **날짜별 히스토리**, 본인 기록 삭제(soft delete) |
| **오늘의 보드** | 선택한 날짜의 **실명 공개 보드**. 종목별 그룹 → 기록이 좋은 순(무게·횟수 내림차순, `시간`은 빠른 순). **뒷 4자리와 메모는 응답·화면에 절대 나오지 않습니다** |

### 주소 옵션

| 옵션 | 설명 |
| --- | --- |
| `?records=1` | 기록 모드(기록 입력·내 기록·오늘의 보드 탭과 `이 날 기록 남기기` 버튼). 없으면 회원용 와드 뷰어만 |
| `?range=week` · `?range=month` | 처음 열 보기 범위 (기본 `day`) |
| `?theme=white` 등 | 테마 지정 (`dark` 기본 · `white`. 없는 값·예전 `beige` 포함은 `dark`) |
| `?view=special` | 그 날짜에 스페셜 클래스가 있으면 스페셜 화면으로 시작 |
| `?note=0` | ※ 코칭 노트 숨김 |
| `?demo=1` | 서버 호출 없이 로컬 모의 데이터로 동작 (샘플 회원 `김도윤` · `4821`). 저장한 기록은 그 브라우저 `localStorage`에만 남음 |
| `?demo=1&setup=1` | 환경변수 미설정(503) "설정 대기" 화면 미리보기 |
| `?tab=board` 또는 `#board` | (`?records=1`) 처음 열 탭 지정 (`wod` `add` `me` `board`) |
| `?date=2026-12-22` | 와드·보드·입력 날짜의 시작값 지정 |
| `?xmas=1` · `?xmas=0` | 시즌 포인트 강제 켜짐/꺼짐 (`/tv` 와 같은 규칙). 없으면 오늘(KST)·보이는 날짜가 시즌 기간일 때만 자동 |
| `?season=xmas` · `newyear` · `lunar` · `samil` · `off` | 시즌 포인트 미리보기/강제 지정 |

### 상태 화면

- **설정 대기 (503 `missing_env`)** — 와드·기록 탭 모두 `RECORDS_SCRIPT_URL` 등 누락 변수를 코드 칩으로 표시하고 `?demo=1` 링크를 제공
- **와드 없음 (404 `no_wod`)** — "이 날짜에는 등록된 와드가 없어요"
- **빈 보드 / 빈 기록**, **오류 + 다시 시도**
- 입력 검증 메시지(이름·뒷 4자리·종목·기록값), 저장 완료 카드, 토스트

---

## 데이터 흐름

```
/wod (회원용 SPA)                      /tv (센터 TV)
   ├─ GET  /api/wod?date=…  ──────────────┘
   │        └─ api/wod.js (구글 시트) ────────┐
   └─ GET/POST/DELETE /api/records → api/records.js ─┤
                                                     ▼
/edit (코치 전용 · PIN) → api/wod-edit.js ──────────┘
                          Apps Script 웹 앱 1번 배포 (wod/apps-script/Code.gs)
                            ├─ ?mode=wod&date=…          → 운영 시트 스케줄 탭 (읽기)
                            ├─ ?mode=wod_raw&date=…     → 그 날짜 셀 원문 1건 (/edit 읽기) + special
                            ├─ ?mode=special_raw&date=… → '스페셜 클래스' 탭 그 날짜 행 (없으면 exists:false)
                            ├─ ?mode=rules              → '표기 규칙' 탭 전체 (내장 ON/OFF + 코치 추가 규칙)
                            ├─ POST action=update_wod   → 스케줄 탭의 그 날짜 3행 블록만 수정 (/edit 정규 저장)
                            ├─ POST action=update_special → '스페셜 클래스' 탭 그 날짜 행 저장 · 둘 다 비우면 삭제
                            ├─ POST action=save_rule    → '표기 규칙' 탭 1행 저장 (없으면 추가)
                            ├─ POST action=delete_rule  → '표기 규칙' 탭 해당 id 행 삭제
                            └─ ?mode=board/me/add/delete → 운영 시트 「회원기록」 탭 (읽기·쓰기)
```

- `api/records.js` 는 Vercel 서버리스 함수(CJS, 외부 패키지 없음). Apps Script 를 호출하는 프록시이자 검증·집계 계층입니다.
- `api/wod.js` 는 구글 시트 전용입니다. `RECORDS_SCRIPT_URL`(또는 `WOD_SCRIPT_URL`)이 있으면 같은 Apps Script 의 `?mode=wod&date=…` 를 호출하고, 없으면 `GOOGLE_SHEET_JSON_URL`·`GOOGLE_SHEET_CSV_URL`·`GOOGLE_SHEET_ID` 공개 경로를 읽습니다(하위 호환).
- Apps Script 는 **시트에 바인딩**해서 쓰고, 시트 ID 를 코드에 적지 않습니다(`SpreadsheetApp.getActiveSpreadsheet()`). 시트에서 이름으로 찾는 탭은 `회원기록`(읽기·쓰기)과 `12월 임시 스케줄`·`1-2월 통합 스케줄`(읽기 전용) 뿐이고, **`리드`·`초기 창업 지출 내역서` 같은 다른 탭은 찾지도 읽지도 않습니다.** 운영 시트 전체를 공개 링크로 열지 않습니다.
- 공개 저장소이므로 **스프레드시트 ID·이메일·전화번호·비밀값을 코드·문서에 넣지 않습니다.**

---

## 1분 배포 가이드

### 1) 시트 `회원기록` 탭 (이미 만들어져 있음)

운영 시트 `데이오브 트레이닝 모란점 운영 관리` 에 **`회원기록`** 탭이 추가되어 있습니다.

- 1행 헤더: `기록ID` · `날짜` · `수업종류` · `이름` · `뒷4자리` · `종목` · `기록값` · `단위` · `메모` · `기록시각` · `삭제여부`
- 1행 고정, 데이터 영역(`A2:K`)은 **텍스트 서식(`@`)** — 앞자리 0(`0123`)과 `12:30` 같은 시간 표기가 변환되지 않게.
- 샘플 데이터는 넣지 않았습니다.
- 헤더·서식이 틀어졌다면 Apps Script 편집기에서 `setupTab()` 을 실행(또는 시트 메뉴 **회원기록 → 탭·헤더 설정 점검**).

### 1-b) 시트 `스페셜 클래스` 탭 (v1.4.0)

비정기 스페셜 클래스를 1행 1건으로 적는 탭입니다. `3-4월 통합 스케줄` 바로 아래에 있습니다.

- 1행 헤더: `날짜` (`A`, `YYYY-MM-DD`, 텍스트 서식 `@`) · `제목` (`B`) · `본문` (`C`, 여러 줄)
- 1행 고정 · `A2:C1000` 텍스트 서식 · 줄바꿈(wrap) · 열 너비 120 / 230 / 460px
- 데이터 행은 비워 둡니다. 코치가 `/edit` → `스페셜 클래스` 탭에서 저장하면 그 날짜 행이 추가·수정되고, `삭제`(제목·본문 둘 다 비움)하면 그 날짜 행이 삭제됩니다.
- `/tv` 는 그 날짜에 스페셜 클래스가 있을 때만 하단에 `정규 / 스페셜` 전환을 보여 줍니다.

### 1-c) 시트 `표기 규칙` 탭 (v1.6.0)

`/edit` 월간 보기의 **`표기 규칙`** 팝업이 읽고 쓰는 탭입니다. 시트 맨 아래에 있습니다.

- 1행 헤더: `id` (`A`) · `from` (`B`) · `to` (`C`) · `enabled` (`D`) · `note` (`E`) · `updatedAt` (`F`)
- `id` 는 `builtin:<id>`(내장 규칙 ON/OFF 행, `from`·`to` 는 빈 값) 또는 `custom:<id>`(코치 추가 규칙, 평문 찾기/바꾸기)
- 행은 `/edit` 팝업에서만 추가·수정·삭제합니다(수동 편집도 가능하지만 `id` 형식을 지켜야 합니다). 코치 추가 규칙은 정규식이 아니라 **글자 그대로** 찾아 바꿉니다.

### 2) Apps Script 웹 앱 배포 — 이거 하나로 `/tv` + `/wod` + `회원기록`

> ⚠️ 운영 시트에 바인딩된 Apps Script 프로젝트에는 파일이 두 개입니다 — 랜딩·`/quiz` 리드 접수용 **`lead.gs`**(구 `리드 수집.gs`, 배포 "리드" v5)와 **`wod.gs`**(구 `와드 회원기록 API.gs`, 이 저장소의 `Code.gs`, 통합 API 배포).
>
> - `lead.gs` 가 프로젝트의 웹 앱 진입점(`doGet`/`doPost`)이고, 리드 접수 외의 요청을 `wod.gs` 의 **`dotApiGet_` / `dotApiPost_`** 로 넘깁니다. `doPost` 는 `action` 이 `add`·`delete`·`update_wod`·`update_special`·`save_rule`·`delete_rule`·`save_care`·`delete_care` 일 때 `dotApiPost_` 로 넘어가고, **`action` 이 있는데 화이트리스트에 없으면 리드로 접수하지 않고 `{ ok:false, error:"unknown_action" }` 으로 거절합니다**(H1 — 실수로 리드 탭·알림 메일로 새는 일 방지). `doGet` 은 `mode` 가 있을 때 넘어갑니다.
> - 그래서 `wod.gs`(= 이 저장소의 `Code.gs`)에는 `doGet`/`doPost`/`VERSION` 이 아니라 **`dotApiGet_` / `dotApiPost_` / `DOT_API_VERSION`** 이 있습니다. 저장소 `Code.gs` 는 운영 `wod.gs` 와 같은 이름을 쓰므로, 그대로 붙여 넣어도 `lead.gs` 와 이름이 충돌하지 않습니다(예전 `doGet`/`doPost` 이름을 쓰면 충돌합니다).
> - **`lead.gs` 와 "리드" 배포는 덮어쓰거나 지우지 말고 — 저장소 사본을 통째로 붙여넣지 말고 diff 만 반영합니다**(저장소 사본 `wod/apps-script/lead.gs` 는 `CONFIG.SPREADSHEET_ID` 가 `YOUR_SHEET_ID` 플레이스홀더이고, 운영 `lead.gs` 는 실제 시트 ID 를 그대로 둡니다). `wod.gs` 만 이 저장소의 `Code.gs` 로 바꾼 뒤 "통합 API" 배포를 새 버전으로 올립니다. 모든 `mode` 조회와 `action` 쓰기(`add`·`delete`·`update_wod`·`update_special`·`save_rule`·`delete_rule`·`save_care`·`delete_care`)는 `wod.gs` 의 `handle_` 에서 `API_SECRET` 을 먼저 확인합니다. (케어 3개 액션 `mode=care`·`save_care`·`delete_care` 는 `API_SECRET` 이 비어 있으면 무조건 거절 — fail closed)

1. 운영 시트에서 **확장 프로그램 → Apps Script** 를 엽니다. (반드시 그 시트에 바인딩된 스크립트여야 합니다)
2. **`wod.gs`** 파일을 열어 이 저장소의 **`wod/apps-script/Code.gs`** 전체로 바꿔 붙여넣고 저장합니다. (`lead.gs` 는 그대로 둡니다)
   - 이 스크립트 하나가 **회원기록**(`회원기록` 탭)과 **와드 스케줄**(`12월 임시 스케줄`·`1-2월 통합 스케줄`·`3-4월 통합 스케줄` 탭)을 함께 처리합니다. `/tv` 의 `/api/wod` 도 같은 배포를 씁니다.
3. (권장) **프로젝트 설정 → 스크립트 속성 → 속성 추가**: `API_SECRET` = 길고 추측 불가능한 문자열.
   비워 두면 누구나 웹 앱 URL로 기록을 넣고 지울 수 있으니, 실제 운영 전에는 꼭 넣습니다. (이 값은 저장소에 적지 않습니다)
   - 스케줄 탭 이름을 바꿨다면 같은 곳에 `WOD_TAB_NAMES` = `탭1,탭2` (또는 `WOD_TAB_NAME` = `탭1`)를 추가합니다. 기본값은 `12월 임시 스케줄`, `1-2월 통합 스케줄`, `3-4월 통합 스케줄` 입니다.
4. **배포 → 새 배포 → 유형: 웹 앱**
   - 실행 계정: **나**
   - 액세스 권한: **모든 사용자**
5. 배포 후 나오는 **웹 앱 URL**(`https://script.google.com/macros/s/…/exec`)을 복사합니다.
   - 코드를 고친 뒤에는 **배포 → 배포 관리 → 편집(연필) → 버전: 새 버전 → 배포** 로 올려야 같은 URL 에 반영됩니다.
6. 권한 승인 창이 뜨면 허용합니다(내 스크립트 → 고급 → 안전하지 않은 페이지로 이동 → 허용).

### 3) Vercel 환경변수 등록

Vercel 프로젝트 **day-of-training** → Settings → Environment Variables (Production, 필요 시 Preview) →

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `RECORDS_SCRIPT_URL` | **필수** | 2)에서 복사한 Apps Script 웹 앱 URL (`…/exec`). `/api/records`·`/api/wod`·`/api/wod-edit`·`/api/care` 이 함께 씁니다 |
| `RECORDS_API_SECRET` | 선택(권장) | Apps Script 스크립트 속성 `API_SECRET` 과 **같은 값** (`/care`·`/team` 은 필수 — 비어 있으면 503) |
| `COACH_EDIT_PIN` | `/edit`·`/team` 쓸 때 **필수** | 코치 전용 `/edit`·`/api/wod-edit` 및 `/team`·`/api/team` 쓰기(PIN 로그인)의 PIN — `dot_coach_session` 쿠키 공용. Vercel **Sensitive** 로 등록(값은 저장소·코드에 없음) |
| `CARE_PIN` | `/care` 쓸 때 **필수** | `/care`·`/api/care` 전용 PIN (`COACH_EDIT_PIN` 과 분리 · `dot_care_session` 전용). Vercel **Sensitive**. **8자 이상 권장** — 코드에서 길이로 막지 않음(짧아도 동작) |
| `TEAM_READ_CODE` | `/team`·`/tv` 팀 보기 쓸 때 **필수** | TV 전용 읽기 코드 — **영문+숫자 8자리** (`dot_team_read` 쿠키 전용). Vercel **Sensitive**. 없거나 8자리 영문+숫자가 아니면 `/api/team` 모든 동작 503 |
| `SESSION_SECRET` | `/care`·`/team`·`/edit` 쓸 때 **필수** | 세션 쿠키 서명 키 파생용 별도 시크릿(하나로 셋 다 씀 · 쿠키 이름·서명 컨텍스트로 도메인 분리). Vercel **Sensitive**. **랜덤 32자 이상 필수**(공백 제외 32자 미만이면 각 API 모든 동작 503 `weak_env`). 없거나 비면 503 `missing_env` fail-closed |

- 위 2개만 넣으면 `/tv` + `/wod` + `회원기록` 이 한 번에 연결됩니다. (`WOD_SOURCE` 는 더 이상 쓰지 않습니다)
- `/api/wod` 만 다른 웹 앱으로 따로 두고 싶으면 `WOD_SCRIPT_URL`(`RECORDS_SCRIPT_URL` 보다 우선) · `WOD_API_SECRET`(`RECORDS_API_SECRET` 보다 우선)을 씁니다.
- 예전 공개 시트 방식(`GOOGLE_SHEET_JSON_URL`·`GOOGLE_SHEET_CSV_URL`·`GOOGLE_SHEET_ID`)도 그대로 동작합니다. 시트 전체를 공개로 열지 않으려면 통합 Apps Script 방식을 씁니다.

등록 후 **Redeploy** 하면 반영됩니다. (값은 코드·GitHub에 절대 넣지 않습니다)

### 4) 확인

```bash
# 연결 확인 — { ok:true, upstream:true, tab:"회원기록", rows:N, secretRequired:true|false, version:"1.4.0" }
curl -s https://dayoftraining.vercel.app/api/records?mode=health

# 와드 — { ok:true, source:"sheet", date, classType, title, lines, meta:{ tab, row, col } }
curl -s "https://dayoftraining.vercel.app/api/wod?date=2027-01-04"

# 보드 — 뒷 4자리·메모가 없는지 눈으로 확인
curl -s "https://dayoftraining.vercel.app/api/records?mode=board"

# 화면
open https://dayoftraining.vercel.app/wod
open "https://dayoftraining.vercel.app/tv?rotate=0"
```

아직 환경변수를 넣기 전이라면 `/wod` 에서 "설정 대기" 화면이, `/wod?demo=1` 에서 전체 UI 가 보입니다.

---

## 시트 `회원기록` 탭 구조

| 열 | 헤더 | 값 |
| --- | --- | --- |
| A | `기록ID` | `R20261222-A3F9K2` (날짜 + 랜덤 6자) |
| B | `날짜` | `YYYY-MM-DD` (수업 날짜) |
| C | `수업종류` | 와드의 `classType` 자동 첨부 (예: `스트렝스`) |
| D | `이름` | 1~20자 |
| E | `뒷4자리` | 휴대폰 뒷 4자리 숫자 (텍스트 서식, 앞자리 0 보존) |
| F | `종목` | 1~40자 자유 입력 |
| G | `기록값` | 1~30자 (`100`, `12:30`, `5` …) |
| H | `단위` | `kg` `lb` `회` `라운드` `시간` (기본 `kg`) |
| I | `메모` | 0~300자 (본인만 봄 — 보드에 표시 안 함) |
| J | `기록시각` | ISO 8601 (예: `2026-12-22T01:58:10.123Z`) |
| K | `삭제여부` | 빈칸 또는 `Y` (soft delete — 행은 지우지 않고 `Y`만 표시) |
| L | `닉네임` | 선택 0~16자 (보드 표시용 보드 닉네임 — 비우면 실명. v1.2.0에서 추가된 맨 뒤 열) |

---

## 와드 스케줄 (읽기 전용) — Apps Script `mode=wod` · `/api/wod`

운영 시트의 스케줄 탭을 **읽기 전용**으로 읽어 `/api/wod` 로 내준다. 시트 전체를 공개로 열지 않고, 통합 Apps Script 의 `mode=wod` 를 통해서만 읽는다.

### 읽는 탭

| 순서 | 탭 | 이름 덮어쓰기 |
| --- | --- | --- |
| 1 | `12월 임시 스케줄` | 스크립트 속성 `WOD_TAB_NAME`(단일) 또는 `WOD_TAB_NAMES`(쉼표 구분) |
| 2 | `1-2월 통합 스케줄` | 같음 — 기본값은 `WOD_TAB_NAMES = ['12월 임시 스케줄', '1-2월 통합 스케줄', '3-4월 통합 스케줄']` |
| 3 | `3-4월 통합 스케줄` | 같음 (v1.3.0에서 허용 목록에 추가) |

- 앞 탭에 그 날짜가 있으면 앞 탭을 쓰고, 탭이 아직 없으면 건너뛴다. 이 세 이름 외의 탭은 `getSheetByName` 으로 찾지도 않는다 (`리드`·`초기 창업 지출 내역서` 등은 읽지도, 쓰지도 않는다).
- 표 형태(헤더 행 + 행마다 1일)가 아니라 **3행 1세트 블록**을 읽는다.

### 3행 1세트 블록 (1-2월 통합 스케줄과 같은 형식)

| 행 | 내용 | 예 |
| --- | --- | --- |
| r | 날짜/종류 — `M/D (요일) \| 종류` (연도 없는 `M/D` 는 요청 날짜의 월·일에 맞춰 찾음) | `1/4 (월) \| 스트렝스` · `12/22 (화) \| 컨디셔닝` |
| r+1 | 포맷 부제 → `title` (반환에는 `subtitle` 로도 같은 값) | `[2번] 3구역 집중형 (10m/1m × 3R) ⏐ 바벨 20-12회` |
| r+2 | 본문 (+ `───` 구분선 아래 `※` 코칭노트) → `body` · `notes` | `Team of 3 ⏐ 10min ON …` |

- `(-)` · `-` 처럼 종류 칸이 비어 있으면 수업 없음으로 보고 건너뛴다. 단 부제나 본문에 안내가 있으면(예: `12/25 (금) \| (-)` 아래 `크리스마스 휴강`) 휴강 항목으로 돌려준다 (`classType: ""`, `title: "크리스마스 휴강"`).
- `12/25 (금) \| 휴강` 처럼 종류 칸에 `휴강` 을 적어도 그대로 `classType: "휴강"` 으로 돌려준다.
- 날짜 칸이 엑셀/시트의 날짜 값(`Date`)이거나 `2027-01-04` 처럼 연도가 있으면 연도까지 맞춰 비교한다. 종류가 적혀 있지 않으면 같은 열의 열 머리글 `[스트렝스]` 등을 대체값으로 쓴다.
- 종류 표기는 `스트렝스` · `하이브리드` · `컨디셔닝` · `스페셜 클래스` 로 맞춘다(TV 로고 매칭용).

### Apps Script 요청 · 응답

모든 요청은 `API_SECRET` 이 설정돼 있으면 `?secret=…` 가 일치해야 응답한다 (`unauthorized`).

```http
GET https://script.google.com/macros/s/…/exec?mode=wod&date=2027-01-04&secret=…
```

```json
{
  "ok": true, "mode": "wod", "date": "2027-01-04",
  "classType": "스트렝스",
  "title": "[2번] 3구역 집중형 (10m/1m × 3R) | 바벨 20-12회",
  "subtitle": "[2번] 3구역 집중형 (10m/1m × 3R) | 바벨 20-12회",
  "body": "Team of 3 | 10min ON / 1min OFF × 3R …",
  "notes": ["※ 초·중급 2인조: …"],
  "tab": "1-2월 통합 스케줄", "row": 7, "col": 2
}
```

- 그 날짜가 없으면 `{ ok:false, error:"no_wod", date, holiday: true|false }` (수업 없는 `(-)` 칸만 있었으면 `holiday:true`).
- 날짜 형식이 틀리면 `{ ok:false, error:"bad_request" }`.
- `mode=wod_all`: 모든 스케줄 탭을 날짜순으로 — `{ ok:true, mode:"wod_all", count, tabs:[…], entries:[{ date, monthDay, classType, title, body, notes, tab, row, col }] }` (같은 날짜는 앞 탭 우선, 연도 없는 `M/D` 는 오늘 기준 가장 가까운 해).

### `/api/wod` 연결 (구글 시트)

- `RECORDS_SCRIPT_URL`(또는 `WOD_SCRIPT_URL`)이 있으면 위 `mode=wod&date=…` 를 호출한다(`RECORDS_API_SECRET` 또는 `WOD_API_SECRET` 이 있으면 `secret` 으로 전달).
- 응답 모양: `source:"sheet"`, `classType`, `title`, `body`, `lines`, `updatedAt`, `meta:{ tab, row, col }`.
- 오류: `503 missing_env`(스크립트 URL·시트 경로 없음) · `503 bad_env`(URL 형식) · `404 no_wod`(`holiday` 포함 가능) · `400 bad_request` · `502 upstream_unreachable` `upstream_timeout` `upstream_http` `upstream_not_json` `upstream_bad_json` `upstream_unauthorized`(secret 불일치) `upstream_tab_missing` `upstream_error`.
- `200`·`404` 응답은 `Cache-Control: s-maxage=60, stale-while-revalidate=30`, 그 외 오류는 `no-store`.

---

## API 스펙 — `/api/records`

모든 응답은 `Content-Type: application/json; charset=utf-8` · **`Cache-Control: no-store`**.
오류는 `{ ok:false, error, message, field?, missing_env? }`.

### `GET ?mode=board&date=YYYY-MM-DD`

선택한 날짜(없으면 한국시간 오늘)의 **보드**. 뒷 4자리·메모는 응답에 없습니다.
같은 이름 회원을 구분하도록 **`memberKey`**(이름+뒷4자리의 비가역 해시 앞 12자리)와 **`nickname`**·**`displayName`**(닉네임 || 실명)을 내려줍니다. 닉네임을 비워 보낸 기록에는 그 회원이 가장 최근에 쓴 닉네임을 붙입니다. 닉네임이 있으면 `name` 자리에도 실명 대신 닉네임이 들어갑니다.

```json
{
  "ok": true, "date": "2026-12-22", "count": 4,
  "groups": [
    {
      "exercise": "Back Squat",
      "entries": [
        { "id": "R20261222-A3F9K2", "name": "데드왕 도윤", "displayName": "데드왕 도윤", "nickname": "데드왕 도윤", "memberKey": "9ce38947afb1", "value": "115", "unit": "kg", "classType": "컨디셔닝", "createdAt": "2026-12-22T01:58:10.123Z" },
        { "id": "R20261222-B7Y1Q0", "name": "박준호", "displayName": "박준호", "nickname": "", "memberKey": "3f0a91c2d4e5", "value": "90", "unit": "kg", "classType": "컨디셔닝", "createdAt": "2026-12-22T01:45:12.000Z" }
      ]
    }
  ]
}
```

- 종목별 그룹(그룹은 기록 수 내림차순 → 이름순), 그룹 안은 **숫자 내림차순**(무거울수록·많을수록 위), `시간` 단위는 **빠른 순**. 정렬 불가한 값은 기록시각순.
- `count` = 그 날짜의 삭제되지 않은 기록 수.

### `GET ?mode=me&name=이름&last4=1234`

이름 + 뒷 4자리가 일치하는 삭제되지 않은 기록 + 종목·단위별 PR. 뒷 4자리는 응답에 없습니다.

```json
{
  "ok": true, "name": "김도윤", "count": 12,
  "prs": [
    { "exercise": "Back Squat", "unit": "kg", "value": "115", "date": "2026-12-22", "recordId": "R20261222-A3F9K2", "count": 5 }
  ],
  "records": [
    { "id": "R20261222-A3F9K2", "date": "2026-12-22", "classType": "컨디셔닝", "name": "김도윤",
      "exercise": "Back Squat", "value": "115", "unit": "kg", "note": "오늘 폼 좋음", "createdAt": "2026-12-22T01:58:10.123Z" }
  ]
}
```

- `records` — 날짜 내림차순, 같은 날은 기록시각 내림차순.
- `prs` — `종목 + 단위` 별 최고기록.
  - 숫자값(`kg` `lb` `회` `라운드` 등)은 **최댓값**
  - `시간` 단위는 **최솟값** — `mm:ss`, `h:mm:ss`, 맨숫자는 분으로 해석 (`12` → 12:00)
  - 숫자로 해석할 수 없는 값(`체감 좋음` 등)은 히스토리에만 남고 PR 카드에서는 빠짐

### `POST /api/records` — 기록 추가

```json
{ "action": "add", "date": "2026-12-22", "classType": "컨디셔닝", "name": "김도윤", "last4": "4821",
  "exercise": "Back Squat", "value": "115", "unit": "kg", "note": "오늘 폼 좋음" }
```

- `action` 생략 시 `add`. `date` 생략 시 한국시간 오늘.
- 검증: `date` `YYYY-MM-DD` · `name` 1~20자 · `last4` 숫자 4자리(하이픈 등은 제거 후) · `exercise` 1~40자 · `value` 1~30자 · `unit` ≤10자(기본 `kg`) · `note` ≤300자 · `classType` ≤30자
- 성공: **`201`** `{ ok:true, record:{ id, date, classType, name, exercise, value, unit, note, createdAt } }` (뒷 4자리 없음)
- 실패: `400` `{ ok:false, error:"bad_request", field:"last4", message:"…" }`

### `POST /api/records` — 기록 삭제 (soft delete)

```json
{ "action": "delete", "id": "R20261222-A3F9K2", "name": "김도윤", "last4": "4821" }
```

### `DELETE /api/records?id=…&name=…&last4=…`

위 삭제와 같은 동작. **이름 + 뒷 4자리가 그 기록과 일치할 때만** `삭제여부=Y` 로 바꿉니다.

- 성공 `200` `{ ok:true, deleted:true, id }` (이미 삭제된 기록이어도 `200`)
- 불일치 `403 forbidden` · 없는 기록 `404 not_found`

### `GET ?mode=health`

Apps Script 연결 확인용. `{ ok:true, upstream:true, tab:"회원기록", rows:N, secretRequired:true|false, version:"1.4.0" }`

### 오류 코드

| HTTP | `error` | 뜻 |
| --- | --- | --- |
| 503 | `missing_env` | Vercel 환경변수 없음 (`missing_env` 필드에 이름) |
| 503 | `bad_env` | `RECORDS_SCRIPT_URL` 형식 오류 |
| 400 | `bad_request` | 입력값 오류 (`field` 참고) |
| 403 | `forbidden` | 이름·뒷 4자리가 기록과 다름 |
| 404 | `not_found` | 기록 없음 |
| 405 | `method_not_allowed` | GET/POST/DELETE 외 |
| 413 | `too_large` | 본문 8KB 초과 |
| 429 | `rate_limited` | 쓰기 요청이 IP당 분당 30회 초과 (서버리스 인스턴스 단위) |
| 502 | `upstream_unreachable` `upstream_timeout` `upstream_http` `upstream_not_json` `upstream_unauthorized` `upstream_tab_missing` `upstream_error` | Apps Script 쪽 문제 |
| 500 | `internal_error` | 예상 못 한 오류 |

### Apps Script 요청/응답 (서버 간 프로토콜)

`RECORDS_SCRIPT_URL` 로 아래 요청이 나갑니다. (`POST` 는 `Content-Type: text/plain` JSON 본문, `secret` 은 쿼리 파라미터 `?secret=…`)

| 요청 | Apps Script 응답 |
| --- | --- |
| `GET ?mode=ping` | `{ ok:true, tab:"회원기록", rows, secretRequired, version }` |
| `GET ?mode=board&date=…` | `{ ok:true, mode:"board", date, entries:[{id,date,classType,name,exercise,value,unit,createdAt}] }` — 뒷4자리·메모 제외 |
| `GET ?mode=me&name=…&last4=…` | `{ ok:true, mode:"me", name, count, records:[{…,note}] }` — 뒷4자리 제외 |
| `POST { action:"add", … }` | `{ ok:true, record:{…} }` (LockService 로 동시성 보호, 행 추가) |
| `POST { action:"delete", id, name, last4 }` | `{ ok:true, deleted:true, id }` · `forbidden` · `not_found` |
| `GET ?mode=wod&date=…` | 위 「와드 스케줄 (읽기 전용)」 참고 — `{ ok:true, mode:"wod", date, classType, title, subtitle, body, notes, tab, row, col }` |
| `GET ?mode=wod_all` | `{ ok:true, mode:"wod_all", count, tabs, entries:[…] }` |
| — | `unauthorized` (secret 불일치) · `tab_missing` (`회원기록` 탭 없음) · `no_wod` · `bad_request` · `internal_error` |

---

## `/care` 케어 보드 — 배포 순서 (H1 · 2026-12-29 검수 반영)

`/care`(코치·대표용 체험·드랍인·리드 현장 케어 보드)는 `/api/care` → 통합 Apps Script(`wod.gs`) → 운영 시트 **`케어`** 탭(21열)으로 연결됩니다. **아래 순서대로** 반영합니다.

1. **환경변수·시크릿 확인**
   - Vercel(day-of-training · Production): `CARE_PIN`(Sensitive · 8자 이상 권장), `SESSION_SECRET`(Sensitive · **랜덤 32자 이상 필수** — 32자 미만이면 `weak_env`), `RECORDS_SCRIPT_URL`(통합 Apps Script `…/exec`), `RECORDS_API_SECRET` — **네 개 모두 있어야** `/api/care` 가 동작합니다(하나라도 없거나 비면, `SESSION_SECRET` 이 32자 미만이면 모든 동작 503).
   - Apps Script → 프로젝트 설정 → 스크립트 속성 **`API_SECRET`** 이 비어 있지 않은지 확인(비면 케어 저장·조회는 거절).
2. **Apps Script 코드 반영**
   - **`wod.gs`** 파일 전체를 이 저장소의 `wod/apps-script/Code.gs` 로 교체합니다.
   - **`lead.gs`** 는 통째로 붙여넣지 말고 **diff 만** 반영합니다 — ① `doPost` 첫 부분 화이트리스트에 `save_care` · `delete_care` 2개 추가 ② 화이트리스트에 없는 `action` 이 오면 리드로 접수하지 않고 `{ ok:false, error:'unknown_action' }` 으로 거절하는 방어줄. 리드 접수 코드와 `CONFIG.SPREADSHEET_ID`(실제 시트 ID)는 건드리지 않습니다. (저장소 사본은 시트 ID 가 `YOUR_SHEET_ID` 플레이스홀더입니다)
3. **배포 — "통합 API"만** 새 버전으로 올립니다 (배포 → 배포 관리 → "통합 API" 편집(연필) → 버전: 새 버전 → 배포). **"리드" 배포(v14)는 새 버전으로 올리지 않습니다.**
4. **PR #65 머지 → 확인**: `/care` PIN 로그인 → 케어 테스트 1건 추가(저장)·삭제(되돌리기) → 랜딩 `/` 리드 폼 1건이 정상 접수되는지 확인하고 해당 테스트 행을 지웁니다. 랜딩의 `action` 없는 리드 폼은 기존 `"리드"` 배포(v14)가 그대로 처리합니다(그래서 "리드" 배포는 유지).

### `/care` 인증·규칙 메모 (검수 반영분)

- **세션 쿠키(B1)**: `dot_care_session=v1.<exp ms>.<nonce>.<HMAC-SHA256 hex>`, 만료 400일(`Max-Age=34560000`) + 인증 통과한 요청마다 `exp = now + 400일` 재발급(sliding renewal). 속성 `HttpOnly; Secure; SameSite=Strict; Path=/`(localhost 개발 호스트만 `Secure` 생략).
  - 서명 키 = `HMAC-SHA256(SESSION_SECRET, 'dot-care-session-v1:' + CARE_PIN)` → 공개 문자열·PIN 만으로는 쿠키 위조나 오프라인 PIN 대입이 불가능합니다. **`CARE_PIN` 을 바꿔도 `SESSION_SECRET` 을 바꿔도** 기존 쿠키는 즉시 무효(서명 불일치)가 됩니다.
- **목록 필터(H2 · M3)** — `api/care.js` `filterCareRows` 와 `care/index.html` `filterLocal` 이 완전히 같은 규칙입니다. 후속 대상 = `outcome !== '등록'` (취소·노쇼·고민 중·미정·등록 거절 모두 포함).
  - `오늘`: 오늘 방문(KST)만 — 당일 취소·노쇼는 하단 접힘 `취소·노쇼 n건`.
  - `예정`: 내일~+7일 방문(KST)만.
  - `후속`: 최근 14일(오늘 포함) 방문의 후속 대상 **또는** 방문일과 무관하게 `followUpAt <= 오늘` 인 후속 대상(방문일이 15일 넘게 지났어도 `followUpAt` 이 도래하면 반드시 여기 나옵니다). 단 **오늘 방문·`status=예정` 이면서 `followUpAt` 이 도래 전이거나 없으면 제외**(M3). **`등록 거절` 중 도래한 후속 연락일이 없는 건은 하단 기본 접힘 `등록 거절 n건` 으로 분리**(배지 `counts.followup` 은 위쪽 메인 건수, `counts.followupDueToday` 는 도래 후속일 기준 그대로).
- **결과 표기**: `미정` · `등록` · `등록 거절` · `보류` (2026-12-30 `미등록` → `등록 거절` 통일, 레거시 `미등록` 읽기/입력은 `등록 거절`로 정규화).
- **편집 시트(M4)**: 이름 · 휴대폰 번호 · 방문 날짜 · 방문 시간 + 빠른 선택 4개(등록 완료 · 고민 중 · 등록 거절 · 노쇼) + 상태 · 결과 · 후속 연락일 · 메모를 부분 패치(`version` 필수 → 409 충돌 시 시트 유지). `전화 확인함`(`callAt`)은 2026-12-30 제거 — 시트 열도 v18에서 없다(헤더 이름 기준으로 읽고 씀).
- **멱등키(M5)**: 수동 추가는 1회용 `clientKey`(`care_<uuid>`)를 보내고, `/api/care` 가 비어 있는 `refId` 컬럼에 그대로 저장합니다(20컬럼 스키마 · v18에서 callAt 열 삭제). 같은 키의 살아 있는 행이 `케어` 탭에 이미 있으면 새로 만들지 않고 기존 행을 돌려줍니다(`created:false, deduped:true`).
- **409(M6 · R1)**: 편집 저장이 409면 시트를 닫지 않고 최신 서버 값을 안내("새로고침해서 최신값 불러오기" 버튼 + 작성 중 메모 유지·복사)합니다. **새로고침하면 내가 실제로 바꾼 항목만 남기고 나머지(이름·번호·날짜·시간·상태·결과·후속일·메모)는 서버 최신값으로 채웁니다** — 안 바꾼 메모가 서버의 새 메모를 덮어쓰지 않습니다. 전화 번호는 숫자만 비교해 형식만 다른 값은 변경으로 치지 않습니다. 안내: "내가 바꾼 항목은 그대로 두었어요".
- **빠른 결과 되돌리기(M7)**: `등록`/`보류`/`등록 거절`/`노쇼` 탭 뒤 약 6초 동안 `되돌리기` 토스트로 원래 `status`/`outcome` 으로 원복(`save_care`, 최신 `version`).
- **재조회 실패(Low 1)**: 목록이 이미 떠 있는 같은 화면의 재조회(자동 재조회 등)가 실패하면 목록을 지우지 않고 오류 토스트(`목록을 새로고침하지 못했어요`)만 띄웁니다. 다른 탭으로 전환하다 실패하면 기존처럼 오류 카드 + 다시 시도.
- **수동 추가 멱등키(Low 2)**: 응답 유실 후 **내용 그대로** 재시도하면 같은 `clientKey`(멱등) → `이미 추가된 기록이에요`. 실패 뒤 내용을 고쳐 보내면 새 `clientKey` 로 회전 → 고친 내용으로 새 행이 만들어집니다.
- **시크릿 길이(Low 3)**: `SESSION_SECRET` 은 **랜덤 32자 이상 필수** — 공백 제외 32자 미만이면 `/api/care` 모든 동작 503 `weak_env`(`missing_env: SESSION_SECRET`).
- **시트 행 늘리기(Low)**: 새 행 번호가 시트 `maxRows` 를 넘으면 `insertRowsAfter` 로 늘리고 `phone` 열 텍스트 서식(`@`)을 다시 잡습니다.
- 테스트: `tests/run-tests.py` (care-api · care-gs), `tests/care-page.test.py` (Playwright 390×844 · 320×568).

---

## `/team` 팀 편성 · `/tv` 팀 보기 · `/edit` 쿠키 인증 — 배포 순서 (v1.8.0 · 2026-12-29)

`/team`(코치 폰에서 오늘 팀 짜기)과 `/tv` 팀 화면(읽기 전용 TV)은 **구글 시트가 아니라** Apps Script `PropertiesService` 스크립트 속성 **`today_team` 1건(JSON)** 만 저장합니다 — 이름 기록이 쌓이지 않습니다. `/api/wod` 응답에는 팀 데이터를 섞지 않습니다.

1. **환경변수·시크릿 확인**
   - Vercel(day-of-training · Production): 기존 `COACH_EDIT_PIN` · `SESSION_SECRET`(**PR #65 에서 이미 설정한 32자 이상 값을 그대로 재사용**) · `RECORDS_SCRIPT_URL` · `RECORDS_API_SECRET` 에 더해 **`TEAM_READ_CODE`**(영문+숫자 8자리, Vercel Sensitive)를 새로 등록합니다. 하나라도 없거나 `SESSION_SECRET` 이 32자 미만이면 `/api/team`·`/api/wod-edit` 모든 동작이 503 fail-closed 입니다.
   - Apps Script 스크립트 속성 `API_SECRET` 이 비어 있지 않은지 확인(비면 `mode=team`·`save_team` 은 거절).
   - `TEAM_READ_CODE` 는 코드·문서·메모에 원문을 남기지 말고 vault/보안 카드로만 보관합니다(교체하면 기존 TV 읽기 쿠키는 즉시 무효).
2. **Apps Script 코드 반영**
   - **`wod.gs`**(`wod/apps-script/Code.gs`, v1.8.0) 파일 전체를 교체합니다 — `mode=team` · `action=save_team`(API_SECRET fail-closed · LockService 8초 · version 불일치 conflict · 90분 만료) 추가.
   - **`lead.gs`** 는 통째로 붙여넣지 말고 **diff 만** 반영합니다 — `doPost` 화이트리스트에 **`save_team` 1개 추가**(`save_care`·`delete_care` 는 PR #65 에서 이미 반영). `action` 이 있는데 화이트리스트에 없으면 기존처럼 `{ ok:false, error:'unknown_action' }` 으로 거절합니다. `CONFIG.SPREADSHEET_ID`(실제 시트 ID)는 건드리지 않습니다.
3. **배포 — "통합 API"만** 새 버전으로 올립니다. **"리드" 배포(v14)는 그대로 둡니다.**
4. **PR #65(/care) · PR #66(/edit 장비 리본) 머지 후** 이 브랜치(`feat/team-tv-cookie`)를 `main` 위로 리베이스해 머지합니다. `/api/wod-edit.js` 와 `edit/index.html` 인증 부분만 겹치므로 리베이스 시 `edit/index.html` 은 PR #66 의 편집 기능을 유지한 채 인증 블록(잠금 화면·`state.authed`·`cookiePost`·`clearLegacyPinStorage`)만 옮깁니다.
5. **배포 후 확인**
   - `/team` → 코치 PIN 로그인(400일 쿠키) → 명단 16명 붙여넣기 → `3인조` → `TV에 띄우기` → TV에서 `↓`(또는 `팀` 버튼) → 8자리 `TEAM_READ_CODE` 1회 입력 → 3×2 팀 카드와 `18:30 수업` 표시 확인.
   - `/edit` → 새로고침 시 PIN 없이 열림(쿠키) · `잠금` 후 다시 PIN 요구 · 예전에 저장된 `localStorage` `dot_edit_pin`/`dotCoachEditPin` 이 지워지는지 확인.
   - `/api/wod` 응답에 팀 필드가 없는지, 랜딩 리드 1건이 정상 접수되는지 확인합니다.

### `/team`·`/tv`·`/edit` 인증·규칙 메모

- **쓰기/코치 쿠키 `dot_coach_session`** — `/team` 쓰기와 `/edit` 공용. 서명 키 = `HMAC-SHA256(SESSION_SECRET, 'dot-coach-session-v1:' + COACH_EDIT_PIN)`, `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=34560000`(400일) + 인증 통과 요청마다 `exp = now + 400일` 재발급(sliding renewal).
- **TV 읽기 전용 쿠키 `dot_team_read`** — `TEAM_READ_CODE`(8자리) 로그인. 서명 키 = `HMAC-SHA256(SESSION_SECRET, 'dot-team-read-v1:' + TEAM_READ_CODE)`. 같은 400일 슬라이딩. **읽기 쿠키만으로는 저장(`save`) 불가(403 forbidden)**.
- **도메인 분리** — `/care` 는 `dot_care_session` + `dot-care-session-v1` 컨텍스트라 이름도 서명 키도 다릅니다(서로 열지 못함). `COACH_EDIT_PIN`·`TEAM_READ_CODE`·`SESSION_SECRET` 중 하나만 바꿔도 해당 쿠키는 즉시 무효.
- **90분 만료** — `updatedAt` 이 90분보다 오래되면 `/api/team` 이 `expired:true` → TV 는 `"아직 팀이 없어요"` 를 표시(지난 수업 팀 노출 방지). `classTime` 은 TV 상단 배지(`12/29(화) · 18:30 수업 · 16명`)와 팀 헤더에 크게 표시.
- **분배 규칙(`/team`)** — 2인조: 팀 수 `max(1, floor(n/2))`, 남는 1명은 앞 팀부터 `+1` (`7→3·2·2`, `1→1`, `2→2`, `3→3`, `4→2·2`, `5→3·2`). 3·4인조: 팀 수 `max(1, ceil(n/size))`, 고르게 분배(`7명 4인조→4·3`, `7명 3인조→3·2·2`). `대기` 없음, `팀 수 지정` 없음.
- **이름 안전** — 성 자동 삭제 금지(`이름만 입력` 안내), 같은 이름 2명 이상은 저장 전 경고 + `duplicates` 플래그, 모든 화면(`/team`·`/tv`)에서 `textContent` 로만 렌더(XSS 차단).
- **TV 동작** — 푸터 `팀` 버튼(타이머 옆) · `↓` 또는 `g` 열기/닫기 · 팀 화면에서 `Esc` 닫기 · `←/→` 날짜 이동 차단 · 타이머는 백그라운드에서 계속 돌고 상단에 남은 시간 배지 · `GET /api/team` **30초 간격은 팀 화면이 열려 있을 때만**(닫거나 숨기면 즉시 중지) · Mock B 40:60 3×2(`repeat(3, 1fr)`) · `?team=1` 로 바로 열기.
- **최소 테두리** — 새 팀 UI 는 `max(1px, …)` 테두리, 금색·샴페인 색 없음(팀 포인트는 스카이 `#4CC9F0` / 화이트 테마 `#0A7EA4`). `/team`·`/api/team` 은 `X-Robots-Tag: noindex, nofollow` · `Cache-Control: no-store` · GA4/Clarity/Pixel 미삽입.
- **`/edit` 쿠키 전환** — 평문 `localStorage` `dot_edit_pin`·`sessionStorage` `dotCoachEditPin` 저장 제거. 불러올 때와 로그인 성공 때 두 키 모두 비우고 다시 쓰지 않습니다. `/api/wod-edit` 는 `POST {action:'login'|'session'|'logout'}` 와 `dot_coach_session` 쿠키만 허용합니다(v1.8.4: 예전 `x-coach-pin` 헤더 인증 경로 제거 · PIN 실패는 IP당 10분에 8회, 실패할수록 0.35s→1.2s 지연). `SESSION_SECRET` 이 없거나 32자 미만이면 503.
- **팀별 시작 구역 · `/team` 자동 저장 (v1.13.0, 통합 API v22 · 2026-12-31)**: `/team` 에 `시작 구역` 토글이 생겼습니다(최대 8구역 · 켜면 현재 팀 수만큼 기본 `1..N` · 구역 이름은 12자 이하로 편집, 비우면 숫자로 돌아감 · `<>&`·제어문자 제거 · 전화번호 거절). 팀 카드 배지를 탭-탭 또는 드래그(Pointer Events)로 바꾸면 두 팀의 시작 구역만 맞바꿔 중복이 없습니다. 슬롯 JSON 에 `zones: { enabled, count, labels, assign }` 를 싣고(설정이 없으면 생략 — 옛 슬롯 호환) `save_team` 이 같은 규칙으로 검증·정리하며 8,500B 상한 검사에 포함됩니다. `팀기록` 시트 스키마는 그대로입니다. `/team` 은 변경이 생기면 **0.8s 디바운스 + 직렬 저장 큐**로 자동 저장하고(`저장 중…` → `저장됨 ✓` / 실패 시 `저장 실패 — 재시도` 버튼), `pagehide`·`visibilitychange(hidden)` 에 `fetch keepalive:true` 로 즉시 보냅니다. 수업 시간을 바꿀 때도 대기 중인 변경을 먼저 저장한 뒤 이동합니다. `/tv` Team View 는 `zones.enabled` 일 때만 카드에 아이보리 고대비 큰 배지(`시작 · 로잉`)를 그리고, 꺼짐·옛 슬롯은 표시하지 않습니다. `DOT_API_VERSION = '1.13.0'`, **`lead.gs` 미변경(리드 v14)**.
- **`/edit` 임시 자동 저장(초안) · `게시` 분리 (v1.8.5, 2026-12-31)**: 편집 중인 WOD 는 `localStorage` `dot_wod_draft_v1:<date>`(스페셜은 `:special` 접미사)에만 0.5s 디바운스로 저장되고 서버(POST)로는 아무것도 보내지 않습니다. 게시 전 초안이 서버 WOD 와 다르면 날짜를 열 때 초안을 복원하고 `임시 저장됨 · 미게시` 배지 + `초안 버리기` + `게시` 바를 보여 줍니다. `게시`(기존 저장 흐름)가 성공하면 그 날짜 초안을 지우고 `저장됨` 과 `TV에서 확인하기` 를 보여 줍니다. `초안 버리기` 는 서버 WOD 로 되돌리고 초안을 지웁니다. `pagehide`·`hidden` 에서 대기 중 초안을 즉시 저장하고, 날짜·탭 이동은 확인 창 없이 초안을 남긴 채 이동합니다. `localStorage` 불가·용량 초과는 조용히 무시합니다.
- **속도 제한(권장)** — Vercel Firewall Hobby 규칙 1개에 `/api/care` 와 `/api/team` 경로를 묶어 로그인 시도 제한을 겁니다.
- **테스트** — `tests/run-tests.py`(team-api 111 · team-gs 47 · edit-cookie 28 · 기존 스위트), `tests/team-page.test.py`(390×844 · 320×568 · 49), `tests/tv-team.test.py`(1280×720 dark/white · 45), `tests/edit-page.test.py`(130) · `tests/edit-cycle.test.py`(251).

---

## 보안·개인정보 메모

- **공개 저장소**: 이 코드와 문서 어디에도 시트 ID·계정 이메일·전화번호·비밀값이 없습니다. 시트는 `SpreadsheetApp.getActiveSpreadsheet()` 로만 접근합니다.
- **회원 구분 = 이름 + 휴대폰 뒷 4자리**: 초간편 대신, 이름과 뒷 4자리를 아는 사람이면 그 회원의 기록을 조회·삭제할 수 있습니다(설계상 선택). 비밀번호·인증은 없습니다.
- **보드에 나가는 것**: 날짜, 실명, 종목, 기록값, 단위, 수업종류, 기록시각뿐. **뒷 4자리와 메모는 API 단계에서 잘라내고**(`api/records.js` 의 `buildBoard` / `cleanRecord`), Apps Script 의 `board_` 도 내보내지 않으며, 화면도 표시하지 않습니다.
- **삭제**는 행을 지우지 않는 soft delete(`삭제여부=Y`)입니다.
- **`API_SECRET`**(Apps Script 스크립트 속성) + **`RECORDS_API_SECRET`**(Vercel)을 같은 값으로 넣으면, URL 을 아는 외부인이 직접 Apps Script 를 호출해 기록을 넣거나 지울 수 없습니다. 같은 `API_SECRET` 이 `mode=wod` · `mode=wod_all` 에도 적용됩니다.
- **스케줄 편집(`/edit`, v1.8.0 쿠키 인증)**: `api/wod-edit.js` 는 `dot_coach_session`(400일 슬라이딩 `HttpOnly; Secure; SameSite=Strict`) 쿠키를 검증합니다(`POST {action:'login'|'session'|'logout'}` · `SESSION_SECRET` 32자 이상 fail-closed · PIN 은 SHA-256 후 `timingSafeEqual`). v1.8.4 부터 예전 `x-coach-pin` 헤더 경로는 제거되어 쿠키 없이 헤더만 보내면 401 입니다(환경변수 없으면 503 · PIN 실패는 IP당 10분 8회 후 429). `mode=wod_raw`(읽기)와 `action=update_wod`(쓰기)는 `API_SECRET` 으로 보호되고, 허용 탭(`WOD_TAB_NAMES`)의 그 날짜 블록(r 날짜/종류 · r+1 제목 · r+2 본문)만 건드립니다. 종류를 바꿀 때는 `M/D (요일)` 접두를 그대로 두고 `| 종류` 만 바꾸며, 값이 같은 셀은 쓰지 않습니다. 다른 탭·셀은 읽지도 쓰지도 않습니다. PIN 값과 쿠키 값은 응답·로그·localStorage/sessionStorage·코드에 남기지 않습니다(`dot_edit_pin`·`dotCoachEditPin` 평문 저장은 불러올 때 지우고 다시 쓰지 않음).
- **스페셜 클래스(v1.4.0)**: 운영 시트의 **`스페셜 클래스`** 탭(`A 날짜 YYYY-MM-DD` · `B 제목` · `C 본문`, 1행 헤더 고정, `3-4월 통합 스케줄` 바로 아래) 1개만 더 읽고 씁니다. `mode=wod`·`wod_raw` 응답에 그 날짜의 `special: { tab, row, title, body }` (없으면 `null`)이 붙고, `mode=special_raw` 는 그 날짜 행 원문(없어도 `exists:false`), `action=update_special` 은 그 날짜 행만 수정·추가·삭제(제목·본문 둘 다 비우면 행 삭제)합니다. `/edit` 의 `스페셜 클래스` 탭이 `GET /api/wod-edit?kind=special` · `POST { kind:'special' }` 로 이 경로를 씁니다.
- **표기 규칙 · 플로팅 팝업 (2026-12-28, `/edit` v1.6.0 · `movements.js` v1.5.0 · `Code.gs` v1.6.0)**: 월간 보기 상단 한 줄 `[1주 | 4주 | 8주]`(기본 4주) + `[스페셜]` 필터 토글 + `[표기 규칙]` 버튼. 새 창 없이 뜨는 플로팅 팝업 3종(PC 모달 · 모바일 바텀시트, `×`·바깥 터치·`Esc`·뒤로가기로 닫고 스크롤·필터 유지): ① 날짜 클릭(전체 본문 + 스페셜 + `전체 편집 열기`/`스페셜 편집`) ② `전체 동작 보기`(검색 + 에르그 포함/제외 + TOP 12 제한 없는 전체 막대, 막대 클릭 시 닫히며 달력 강조) ③ `표기 규칙`(내장 77개 ON/OFF `builtin:<id>` + 코치 추가 규칙 `custom:<id>` 추가·수정·ON/OFF·삭제). 규칙은 `GET /api/wod-edit?kind=rules`·`POST {kind:'rule', action:'save_rule'|'delete_rule'}`(기존 PIN 보호)로 `표기 규칙` 탭에 저장되고 모든 기기가 즉시 동기화됩니다. 코치 추가 규칙은 평문 치환(`escapeRegex` 로 메타문자 이스케이프, `$` 리터럴)이며 규칙 문구는 `textContent` 로만 그려 XSS 안전합니다. `Treadmill` 은 이제 `Run` 으로 바꾸지 않고 그대로 둡니다(`Run Erg→Run`, `Tredmill→Treadmill`, `트레드밀→Treadmill`, `(무동력)` 만 제거 — 스케줄 시트 `1/2` 의 `Treadmill` 과 일치). 테스트: `tests/run-tests.py`(edit-movements 907 · api-wod-range 68 · wod-edit-rules 50), `tests/edit-cycle.test.py` 228, `tests/edit-page.test.py` 105.
- **동작명 자동완성 · 표기 통일 · 전후 등장 이력 (2026-12-26, `/edit`)**: 동작 사전·표기 규칙은 `edit/movements.js` (`window.DOT_MOVEMENTS`, 외부 의존성 없음). 에르그는 **`Row` · `Ski` · `Run` · `Bike`** 로 통일(`Row Erg`/`Treadmill (무동력)`/`Tredmill`/`바이크` 등 → 표준명, `(무동력)` 표시는 쓰지 않음), `GTO→G2O`, `Push up→Push-up`, `->→→` 같은 오타·변형도 통일하되 **입력 중 본문을 몰래 고치지 않고** '표기 정리' 배너에서 한 번 누를 때만 바꿉니다(되돌리기 가능). 본문에 동작을 치면 커서 위치의 동작 토큰만 바꿔 끼우는 자동완성(↑↓·Enter/Tab·Esc·탭 선택, 한글 IME 조합 보호)이 뜹니다. `전후 등장 이력` 패널은 `/api/wod?from=&to=&bodies=1` 로 앞뒤 28일씩 두 번만 받아(메모리 캐시, 저장한 날짜가 걸린 범위만 무효화) 본문 동작의 가장 가까운 이전/다음 날짜·간격을 보여주고 3일 이내 재등장은 경고 배지로 표시합니다. 날짜를 누르면 그날 와드의 해당 문장이 펼쳐집니다. 테스트: `tests/run-tests.py`, `tests/edit-page.test.py`.
- **표기 규칙 탭 (v1.6.0)**: `mode=rules`·`save_rule`·`delete_rule` 은 `표기 규칙` 탭 하나만 읽고 씁니다(`API_SECRET` 보호 · v1.8.4 부터 쿠키 인증만, x-coach-pin 헤더 제거). `save_rule` 은 `builtin:<id>` 행의 `enabled` 만 바꾸거나 `custom:<id>` 행을 추가·수정하며 `from`/`to` 80자 · `note` 120자 상한과 id 형식(`^(?:builtin|custom):[A-Za-z0-9_-]{1,64}$`)을 검증합니다(LockService 로 직렬화, 텍스트 서식 `@`).
- **BB Bent-over Row → BB Row 통일 (v1.7.1, 2026-12-28, `movements.js` v1.7.1)**: 표기 정리의 추가 내장 규칙 `bb-bent-over-row` 가 `BB Bent-over Row`·`BB Bent Over Row`·`Barbell Bent-over Row`·`Barbell Row`(복수형 포함)를 `BB Row` 하나로 바꿉니다. 앞이 `BB`·`Barbell` 인 표기만 바꾸며 `DB Bent-over Row`·`KB Bent-over Row`·`Single DB Bent-over Row`·맨몸 `Bent Over Row` 는 건드리지 않습니다. 사전(`CATALOG`)의 별도 `BB Bent Over Row` 항목은 `BB Row` 로 합치고(별칭 `Bent Over Row`·`BB Bent-over Row`·`Barbell Bent-over Row`·`Barbell Row`, 한국어 `바벨 벤트오버 로우`·`벤트오버 로우` 이전), 집계·검색·이력에서도 `BB Row` 단일 키로 잡힙니다. 구글 시트 전 탭 감사 결과 `BB Bent-over Row` 계열 표기는 0건(이미 `BB Row`)이라 시트 변경은 없었습니다. 내장 토글 77개·`Code.gs`·Apps Script 무변경.
- **장비 세팅 색 띠 · or Rest 자동 안내 (v1.8.0, 2026-12-29, `movements.js` v1.8.0)**: `/edit` 월간 보기(1주·4주·8주) 날짜 카드에 장비 세팅 3종(슬레드 · 랜드마인/T-bar · 로프)을 선명한 색 띠 + 작은 텍스트 배지로 표시하고, 앞뒤 1영업일(월~토 · 일요일 건너뜀)에 같은 장비가 이어지지 않으면 점선 배지 + `단독` 칩으로 표시합니다. 상단 범례(장비별 일수 카운트 + 토글 필터, 수업 종류 칩·검색과 AND)가 있습니다. 감지 키워드는 슬레드/`sled`, 랜드마인/T-bar/`tbar`/티바, 로프/`로프 클라임`/`rope`이며 구분선 줄과 `※` 안내줄(본문 중간 구분선 아래 동작은 계속 스캔), jump rope·줄넘기·T2B·맨몸 `클라임` 단독은 제외합니다. 편집 화면에서는 본문에 `or Rest`(대소문자 무관, `Rest or` 제외)가 있고 하단 ※ or Rest 안내가 없으면 `저장 시 or Rest 안내 자동 추가` 배지·미리보기(구분선 `─────────────` + `※ 초·중급 2인조: "or Rest" 선택 가능`)를 띄우고, 저장 직전에만 본문 끝에 붙입니다(`이번 저장은 빼기` 1회 해제 · 중복 삽입 금지). 시트·Apps Script·`Code.gs` 무변경(읽기 전용 스캔만). 테스트: `tests/run-tests.py`(edit-movements 1204 · api-wod-range 68 · wod-edit-rules 50 · code-gs 7), `tests/edit-cycle.test.py` 251, `tests/edit-page.test.py` 116.
- **동작 묶김 · 표기 통일 (v1.7.0, 2026-12-28, `movements.js` v1.7.0)**: `/edit` 집계(월간 보기 TOP·전체 동작 보기)·검색·±4주 이력에서만 동작을 묶습니다 — 복합 동작 분리(`Burpee Bench Hop`→`Burpee`+`Bench Hop`, `Burpee Box Jump`→`Burpee`+`Box Jump`, `MB Over Shoulder & Half Burpee`→`MB Over Shoulder`+`Burpee`, `BB DL & Row`→`BB DL`+`BB Row`, `BB Sumo DL & High Pull`→`BB Sumo DL`+`High Pull`), Burpee 변형(Broad Jump·Bar Touch·Over DB·Over the KB·to Plate·Half·Synchro) → `Burpee` 합침, 수식어 `Heavy`·`Synchro`·`Alt`·`Single`/`Dual`(동작 앞 장비 접두만)·`Deficit`·`One-Leg`·`Cross`·`Speed`(→`Air Squat`) 떼기. `Weighted`·`Reverse`·`Incline`/`Decline`·`Narrow`·`Sumo`·`Strict`·`DB/KB Box Step-up`·Clean 콤보·`Ski / Row Single` 은 유지합니다. 시트·TV 원문과 자동완성 사전은 그대로고, 시트 `1-2월 통합 스케줄` 은 `Alt.`·`Alternating`→`Alt`, `DB Strict Press`→`DB OHP`, `Single DB Press`→`Single DB OHP`(`Single` 유지)로 통일했으며, 같은 변환을 항상 켜지는 추가 내장 normalize 규칙(내장 토글 77개·`Code.gs` 화이트리스트 유지)으로 반영합니다. 월간 보기의 인라인 `나머지 N개 더 보기` 는 없애고 TOP 12 + `전체 동작 보기` 팝업만 둡니다.
- **표기 규칙 보강 (v1.6.1)**: `LockService` 대기 8초(API 타임아웃 12초보다 짧게) · ON/OFF 토글은 `id`+`enabled`(+`updatedAt`)만 보내 `from`/`to`/`note` 를 덮지 않음 · 없는 `custom:<id>` 수정·토글·삭제는 `not_found`(404, 삭제된 규칙 부활 방지) · `updatedAt` 이 시트 값과 다르면 `conflict`(409) · 새 규칙 저장 시 같은 `from`(정규화 비교) 행이 있으면 새 행 대신 갱신 · `builtin:<id>` 는 내장 77개 id 화이트리스트만 허용 · 500행 상한은 내장·추가 구분 없이 모든 새 행에 적용 · `=`,`+`,`-`,`@`(앞 공백 후 포함)로 시작하는 `from`/`to`/`note` 는 거부(400)하고 쓰기 직전에도 `'` 이스케이프 · 응답에 `rules` 배열이 없으면 `/api/wod-edit` 가 502 반환. 코치 추가 규칙은 앞뒤가 영문·숫자·한글이면 매칭하지 않고(단어 중간 치환 방지) 이미 `to` 형태인 구간은 건너뛰어 여러 번 적용해도 결과가 같습니다(멱등). 규칙 팝업 폼에는 저장 전 **치환 미리보기**(불러온 월간 WOD 문장, 없으면 예시 문장)가 있고, 목록이 늦게 도착해도 입력값·포커스가 유지되며, 팝업은 `Esc`(한글 조합 중 제외)·포커스 트랩·`overscroll-behavior: contain` 을 씁니다.
- **스케줄 탭 읽기**: `mode=wod`/`wod_all`/`wod_raw` 은 `12월 임시 스케줄`·`1-2월 통합 스케줄`·`3-4월 통합 스케줄` 의 셀만 보고, 다른 탭은 이름으로 찾지도 않습니다. 회원기록 쓰기(`add`/`delete`/`setupTab`)는 `회원기록` 탭만, 와드 쓰기(`update_wod`)는 허용 스케줄 탭의 날짜 블록만 건드립니다.
- 쓰기 요청은 IP당 분당 30회로 제한합니다(서버리스 인스턴스 메모리 기준의 느슨한 제한).

---

## 검증 (로컬 헤드리스 Chromium)

- **통합 하네스 77개 단언 통과** — `Code.gs` + `api/wod.js` + `api/records.js` 를 모의 `SpreadsheetApp`·`LockService`·`ContentService`·`PropertiesService` 와 가짜 시트(`회원기록`, `12월 임시 스케줄`, `1-2월 통합 스케줄` = 공개 CSV 실데이터, + 미끼 민감 탭 `리드`·`초기 창업 지출 내역서`)로 연결:
  - `mode=wod` 3행 블록 날짜 매칭: `12/22`(12월 임시) · `1/4`(1-2월 통합, 부제·본문·`notes`) · `1/1`·`1/2`(오픈) · `12/31`
  - `12/25` 휴강 — `(-)` + 부제 `크리스마스 휴강` → `title`, `| 휴강` 표기 → `classType:"휴강"`, `(-)`만 있는 `12/21` → `no_wod, holiday:true`, 없는 날짜 `1/10` → 404, 오늘(날짜 생략) → 12/22
  - `mode=wod_all` 날짜순·중복 제거·앞 탭 우선, 탭 이름 없을 때 건너뛰기, 스크립트 속성 `WOD_TAB_NAME`/`WOD_TAB_NAMES` 덮어쓰기
  - **민감 탭 조회 0건**(`getSheetByName` 로그) · 모든 `wod` 응답에 미끼 문자열 없음
  - `API_SECRET` 불일치/없음 → `unauthorized`, 일치 → 200 (`mode=wod`·`wod_all` 모두)
  - `/api/wod` 통합 경로: 200/404 캐시 헤더, `meta:{tab,row,col}`, secret 전달, `upstream_unauthorized`(secret 누락·불일치), `WOD_SCRIPT_URL` 우선, `bad_env`, `missing_env`, 구버전 CSV·JSON 유지, `WOD_ACCESS_KEY` 게이트
  - `/api/records` 회귀: `health`(version `1.1.0`) · `add` · `board`(뒷4자리·메모 제외) · `me`/PR · soft delete
- **기존 회원기록 하네스 67개 단언 통과**, **`/api/wod` 기존(CSV·JSON) 하네스 53개 단언 통과** — 기능 변경 없는 회귀 0

- **화면 63개 단언 통과** (390×844, `?demo=1`) — 4탭 렌더, 로고 `/tv/logos/conditioning.png` 로드, 가로 오버플로 0,
  기록 입력 검증·칩·단위·저장 완료·`localStorage` 기억/지우기, 내 기록 PR 6종·히스토리 12건·삭제 후 PR 되돌아감,
  보드 실명 공개·뒷 4자리/메모 미노출·정렬·캐시 무효화, 날짜 이동·빈 상태, 실제 모드 503 설정 대기 화면·`?demo=1` 링크,
  `#me` 딥링크, 추적 도메인 요청 0건·콘솔 오류 0건
- 미리보기 이미지(워크스페이스 `downloads/`, 저장소에는 커밋하지 않음):
  `wod_member_preview_2026-12-22.png`(오늘 와드) · `_add.png`(기록 입력) · `_me.png`(내 기록) · `_board.png`(오늘의 보드)

---

## 파일

- `wod/index.html` — 회원용 SPA (인라인 CSS·JS, 외부 의존성은 Google Fonts 뿐; 추적 코드 없음)
- `api/records.js` — Vercel 서버리스 함수 (검증·집계·Apps Script 프록시, 외부 패키지 없음)
- `wod/apps-script/Code.gs` — 운영 시트 바인딩용 통합 Apps Script (운영 프로젝트의 `wod.gs` · 진입점 `dotApiGet_`/`dotApiPost_` 는 `lead.gs` 의 `doGet`/`doPost` 가 넘김, `mode=wod`·`wod_all` 스케줄 읽기 전용 + 회원기록 + 표기 규칙, LockService 8초, `API_SECRET`, soft delete, `setupTab`)
- `api/wod.js` — `/tv`·`/wod` 공용 와드 API (구글 시트 전용 — 통합 Apps Script 우선, 공개 CSV/JSON 하위 호환)
- `wod/README.md` — 이 문서

## 남은 설정 / 다음 작업

- [ ] `/care` 배포 — 위 「`/care` 케어 보드 — 배포 순서」: Vercel `CARE_PIN`·`SESSION_SECRET`(랜덤 32자 이상) 등록 → `lead.gs` diff만 반영(`save_care`·`delete_care` + `unknown_action` 방어) → `wod.gs` 교체 → "통합 API"만 새 버전 배포 → 머지 후 케어 1건 추가·삭제 + 랜딩 리드 1건 확인
- [ ] `/team`·`/tv` 팀 보기 배포 — 위 「`/team` 팀 편성 · `/tv` 팀 보기 · `/edit` 쿠키 인증 — 배포 순서」: Vercel `TEAM_READ_CODE`(8자리) 등록(기존 `SESSION_SECRET` 재사용) → `lead.gs` diff만 반영(`save_team` 1개 추가) → `wod.gs` v1.8.0 교체 → "통합 API"만 새 버전 배포 → PR #65·#66 머지 뒤 리베이스·머지 → `/team` 1회 편성 → TV `↓` 읽기 코드 → `/edit` 쿠키 로그인 확인
- [ ] Apps Script 1번 배포 → Vercel `RECORDS_SCRIPT_URL` · `RECORDS_API_SECRET`(= 스크립트 속성 `API_SECRET`) 등록 (자세한 절은 위 1분 배포 가이드)
- [ ] 실기기에서 `/wod` 확인 (인스타 인앱 브라우저 포함), `/api/records?mode=health` · `/api/wod?date=…` 로 연결 확인
- [ ] 클로드 디자인 패스: 와드 로고 플레이트 높이, 보드에서 같은 회원이 여러 기록을 남겼을 때 표시 방식(전체 나열 vs 최고 기록만), PR 카드 그리드 폭, 빈 상태 일러스트 등
- [ ] `?demo=1` 로 시안 공유 후 본배포

- **검수 일괄 수정 (v1.8.4, 2026-12-31, `Code.gs` 1.12.0 · 통합 API v21)**: ① `/care` 편집 시트에 작은 `×` 닫기 버튼 복원, 닫기가 검증·저장 실패로 막히면 `저장 안 하고 닫기` 출구를 항상 표시(H1) ② `/care` 대기 중 입력을 `pagehide`·`visibilitychange(hidden)` 순간 `fetch keepalive` 로 즉시 저장(M1) ③ `/care` 편집 시트 `Tab`/`Shift+Tab` 포커스 트랩과 닫을 때 포커스 복원(M2) ④ `/care`·`/edit` 스와이프 다운 닫기는 고정 손잡이·헤더에서만, 100px 이상 또는 빠른 플릭(30px+·0.5px/ms+)일 때만(본문 드래그·`touch-action: none` 제거)(M3) ⑤ `/edit` 주기표 기본 제외 토글을 `에르그·버피 제외` 하나로 — `movements.js isBurpeeFamilyName` 의 버피 계열(Burpee·Half Burpee·Burpee Broad Jump·Bar Touch·Over DB·Over the KB·to Plate·Synchro Burpee)을 에르그와 함께 기본 제외 ⑥ `/edit` 잠금 뒤 늦은 로그인·세션 응답 무시와 정리 logout(PR#67 M2), PIN 실패 지연·8회 잠금(PR#67 M3) ⑦ `/team` 인원 추가 시 기존 팀 유지하고 새 이름만 가장 작은 팀(8명 상한)에 이어 넣기, 팀기록 저장 실패 `warnings` 를 화면에 표시(M4) ⑧ `Code.gs` 슬롯에서 중복 `roster` 저장 제거 + 저장 전 UTF-8 8,500바이트 검사(`too_large`)(M5), `팀기록` 행 단위 교체·삭제(M6), TV 읽기(`forTv=1`)는 `팀기록` 조회 생략(L1) ⑨ `/tv` 는 `/api/team` 장애 중에도 WOD 를 그대로 표시(M7 — `/api/wod` 는 설계상 공개).
