# /wod — 회원용 와드·기록 페이지 (초안)

1월부터 회원이 폰으로 바로 여는 **와드 확인 + 기록 입력 + 내 기록/PR + 오늘의 보드** 화면입니다.
`/tv`(센터 TV)와 같은 `/api/wod` 위에 올라가고, 기록 저장은 운영 시트의 **`회원기록`** 탭에 쌓입니다.

- 화면: `https://dayoftraining.vercel.app/wod`
- 데모 미리보기(서버·시트 없이 샘플 데이터): `https://dayoftraining.vercel.app/wod?demo=1`
- 설정 대기 화면 미리보기: `/wod?demo=1&setup=1`
- API: `/api/records`

이 페이지와 API에는 **GA4·Meta 픽셀·GTM·Clarity 등 어떤 추적 코드도 넣지 않습니다.** (`noindex`)
기존 랜딩(`index.html`), `/quiz`, `/tv`, `api/wod.js`, `CLAUDE_BRIEF.md` 는 수정하지 않았습니다.

---

## 화면 구성 (모바일 390px 기준, 4탭)

| 탭 | 내용 |
| --- | --- |
| **오늘 와드** | `GET /api/wod?date=YYYY-MM-DD` 실시간 조회. `‹ 날짜 ›` 이동(+`오늘로`), 수업 로고는 `/tv/logos/{type}.png` 재사용(검은 로고라 베이지 플레이트 위에 표시). 아래에 `이 날 기록 남기기` · `이 날 보드 보기` |
| **기록 입력** | 이름 + 휴대폰 뒷 4자리(브라우저 `localStorage`에 기억 → 재방문 시 자동 채움), 날짜, 종목(자유 입력 + 추천칩 `Back Squat` `Deadlift` `Clean` `Push Press` `Bench Press` `WOD`), 기록값, 단위(`kg` `lb` `회` `라운드` `시간`), 메모 → `POST /api/records` |
| **내 기록** | 같은 이름 + 뒷 4자리 기준 **종목별 최고기록(PR) 카드** + **날짜별 히스토리**, 본인 기록 삭제(soft delete) |
| **오늘의 보드** | 선택한 날짜의 **실명 공개 보드**. 종목별 그룹 → 기록이 좋은 순(무게·횟수 내림차순, `시간`은 빠른 순). **뒷 4자리와 메모는 응답·화면에 절대 나오지 않습니다** |

### 주소 옵션

| 옵션 | 설명 |
| --- | --- |
| `?demo=1` | 서버 호출 없이 로컬 모의 데이터로 동작 (샘플 회원 `김도윤` · `4821`). 저장한 기록은 그 브라우저 `localStorage`에만 남음 |
| `?demo=1&setup=1` | 환경변수 미설정(503) "설정 대기" 화면 미리보기 |
| `?tab=board` 또는 `#board` | 처음 열 탭 지정 (`wod` `add` `me` `board`) |
| `?date=2026-12-22` | 와드·보드·입력 날짜의 시작값 지정 |

### 상태 화면

- **설정 대기 (503 `missing_env`)** — 와드 탭은 `NOTION_API_KEY` 등 `/api/wod` 쪽 누락 변수, 기록 탭은 `RECORDS_SCRIPT_URL` 을 코드 칩으로 표시하고 `?demo=1` 링크를 제공
- **와드 없음 (404 `no_wod`)** — "이 날짜에는 등록된 와드가 없어요"
- **빈 보드 / 빈 기록**, **오류 + 다시 시도**
- 입력 검증 메시지(이름·뒷 4자리·종목·기록값), 저장 완료 카드, 토스트

---

## 데이터 흐름

```
/wod (정적 SPA)
   ├─ GET  /api/wod?date=…          → 기존 api/wod.js (노션/시트 와드)
   └─ GET/POST/DELETE /api/records  → api/records.js
                                         └─ fetch( RECORDS_SCRIPT_URL + ?secret=… )
                                              └─ Apps Script 웹 앱 (wod/apps-script/Code.gs)
                                                   └─ 운영 시트 「회원기록」 탭 (getActiveSpreadsheet)
```

- `api/records.js` 는 Vercel 서버리스 함수(CJS, 외부 패키지 없음). Apps Script 를 호출하는 프록시이자 검증·집계 계층입니다.
- Apps Script 는 **시트에 바인딩**해서 쓰고, 시트 ID 를 코드에 적지 않습니다(`SpreadsheetApp.getActiveSpreadsheet()`). 건드리는 탭은 `회원기록` 하나뿐입니다.
- 공개 저장소이므로 **스프레드시트 ID·이메일·전화번호·비밀값을 코드·문서에 넣지 않습니다.**

---

## 1분 배포 가이드

### 1) 시트 `회원기록` 탭 (이미 만들어져 있음)

운영 시트 `데이오브 트레이닝 모란점 운영 관리` 에 **`회원기록`** 탭이 추가되어 있습니다.

- 1행 헤더: `기록ID` · `날짜` · `수업종류` · `이름` · `뒷4자리` · `종목` · `기록값` · `단위` · `메모` · `기록시각` · `삭제여부`
- 1행 고정, 데이터 영역(`A2:K`)은 **텍스트 서식(`@`)** — 앞자리 0(`0123`)과 `12:30` 같은 시간 표기가 변환되지 않게.
- 샘플 데이터는 넣지 않았습니다.
- 헤더·서식이 틀어졌다면 Apps Script 편집기에서 `setupTab()` 을 실행(또는 시트 메뉴 **회원기록 → 탭·헤더 설정 점검**).

### 2) Apps Script 웹 앱 배포

1. 운영 시트에서 **확장 프로그램 → Apps Script** 를 엽니다. (반드시 그 시트에 바인딩된 스크립트여야 합니다)
2. 이 저장소의 **`wod/apps-script/Code.gs`** 전체를 붙여넣고 저장합니다.
3. (권장) **프로젝트 설정 → 스크립트 속성 → 속성 추가**: `API_SECRET` = 길고 추측 불가능한 문자열.
   비워 두면 누구나 웹 앱 URL로 기록을 넣고 지울 수 있으니, 실제 운영 전에는 꼭 넣습니다. (이 값은 저장소에 적지 않습니다)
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
| `RECORDS_SCRIPT_URL` | **필수** | 2)에서 복사한 Apps Script 웹 앱 URL (`…/exec`) |
| `RECORDS_API_SECRET` | 선택(권장) | Apps Script 스크립트 속성 `API_SECRET` 과 **같은 값** |

등록 후 **Redeploy** 하면 반영됩니다. (값은 코드·GitHub에 절대 넣지 않습니다)

### 4) 확인

```bash
# 연결 확인 — { ok:true, upstream:true, tab:"회원기록", rows:N, secretRequired:true|false }
curl -s https://dayoftraining.vercel.app/api/records?mode=health

# 보드 — 뒷 4자리·메모가 없는지 눈으로 확인
curl -s "https://dayoftraining.vercel.app/api/records?mode=board"

# 화면
open https://dayoftraining.vercel.app/wod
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

---

## API 스펙 — `/api/records`

모든 응답은 `Content-Type: application/json; charset=utf-8` · **`Cache-Control: no-store`**.
오류는 `{ ok:false, error, message, field?, missing_env? }`.

### `GET ?mode=board&date=YYYY-MM-DD`

선택한 날짜(없으면 한국시간 오늘)의 **실명 보드**. 뒷 4자리·메모는 응답에 없습니다.

```json
{
  "ok": true, "date": "2026-12-22", "count": 4,
  "groups": [
    {
      "exercise": "Back Squat",
      "entries": [
        { "id": "R20261222-A3F9K2", "name": "김도윤", "value": "115", "unit": "kg", "classType": "컨디셔닝", "createdAt": "2026-12-22T01:58:10.123Z" },
        { "id": "R20261222-B7Y1Q0", "name": "박준호", "value": "90", "unit": "kg", "classType": "컨디셔닝", "createdAt": "2026-12-22T01:45:12.000Z" }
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

Apps Script 연결 확인용. `{ ok:true, upstream:true, tab:"회원기록", rows:N, secretRequired:true|false, version:"1.0.0" }`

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
| — | `unauthorized` (secret 불일치) · `tab_missing` (`회원기록` 탭 없음) · `bad_request` · `internal_error` |

---

## 보안·개인정보 메모

- **공개 저장소**: 이 코드와 문서 어디에도 시트 ID·계정 이메일·전화번호·비밀값이 없습니다. 시트는 `SpreadsheetApp.getActiveSpreadsheet()` 로만 접근합니다.
- **회원 구분 = 이름 + 휴대폰 뒷 4자리**: 초간편 대신, 이름과 뒷 4자리를 아는 사람이면 그 회원의 기록을 조회·삭제할 수 있습니다(설계상 선택). 비밀번호·인증은 없습니다.
- **보드에 나가는 것**: 날짜, 실명, 종목, 기록값, 단위, 수업종류, 기록시각뿐. **뒷 4자리와 메모는 API 단계에서 잘라내고**(`api/records.js` 의 `buildBoard` / `cleanRecord`), Apps Script 의 `board_` 도 내보내지 않으며, 화면도 표시하지 않습니다.
- **삭제**는 행을 지우지 않는 soft delete(`삭제여부=Y`)입니다.
- **`API_SECRET`**(Apps Script 스크립트 속성) + **`RECORDS_API_SECRET`**(Vercel)을 같은 값으로 넣으면, URL 을 아는 외부인이 직접 Apps Script 를 호출해 기록을 넣거나 지울 수 없습니다.
- 쓰기 요청은 IP당 분당 30회로 제한합니다(서버리스 인스턴스 메모리 기준의 느슨한 제한).

---

## 검증 (로컬 헤드리스 Chromium)

- **API·Apps Script 67개 단언 통과** — `api/records.js` 를 `Code.gs` + 가짜 시트(모의 `SpreadsheetApp`·`LockService`·`ContentService`)와 연결해 확인:
  - 503 `missing_env`, 입력 검증 9종, `201` 추가(앞자리 0 `0123` 보존), 시트 행 기록
  - 보드 그룹핑·정렬(무게 내림차순, `시간` 빠른 순), **보드 응답에 뒷 4자리·메모가 없는지(API·Apps Script 양쪽)**
  - PR 집계(최댓값, `시간` 최솟값, `h:mm:ss`, 쉼표 숫자, 해석 불가 값 제외), 잘못된 뒷 4자리 → 빈 목록
  - 삭제: 불일치 403 · 없음 404 · 성공(soft delete `Y`) · 멱등 · `DELETE` 메서드
  - `API_SECRET` 불일치 → 502, 일치 → 200, `secret` 쿼리 전달, 업스트림 HTML → 502
  - `mode=health`, 405·OPTIONS·잘못된 mode, 시트에 숫자로 저장된 뒷 4자리(`123`→`0123`)·`Date` 셀 변환, 쓰기 429 속도 제한, `setupTab()`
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
- `wod/apps-script/Code.gs` — 운영 시트 바인딩용 Apps Script (`doGet`/`doPost`, LockService, `API_SECRET`, soft delete, `setupTab`)
- `wod/README.md` — 이 문서

## 남은 설정 / 다음 작업

- [ ] Apps Script 웹 앱 배포 → Vercel `RECORDS_SCRIPT_URL` (+ `RECORDS_API_SECRET` = 스크립트 속성 `API_SECRET`) 등록
- [ ] 실기기에서 `/wod` 확인 (인스타 인앱 브라우저 포함), `/api/records?mode=health` 로 연결 확인
- [ ] 클로드 디자인 패스: 와드 로고 플레이트 높이, 보드에서 같은 회원이 여러 기록을 남겼을 때 표시 방식(전체 나열 vs 최고 기록만), PR 카드 그리드 폭, 빈 상태 일러스트 등
- [ ] `?demo=1` 로 시안 공유 후 본배포
