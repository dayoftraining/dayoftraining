# /tv — 센터 TV 와드 실시간 화면

센터 TV(가로 1366×768 패널을 세로로 세워 둔 형태)에서 브라우저로 바로 여는 와드(WOD) 화면입니다.
USB로 이미지를 옮기지 않고, 노션 또는 구글 시트를 고치면 1~2분 안에 자동 반영됩니다.

- 화면: `https://dayoftraining.vercel.app/tv`
- API: `GET https://dayoftraining.vercel.app/api/wod?date=YYYY-MM-DD`

이 페이지와 API에는 **GA4·Meta 픽셀·GTM·Clarity 등 어떤 추적 코드도 넣지 않습니다** (센터 TV 트래픽이 광고 지표에 섞이지 않게).
기존 랜딩(`index.html`, `/quiz`)과는 파일이 완전히 분리되어 있습니다.

## 화면 주소 옵션

| 옵션 | 기본값 | 설명 |
| --- | --- | --- |
| `rotate` | `-90` | `-90`(또는 `270`) 반시계 90° 회전 — 세로 TV 기본. `90` 시계 방향. `0` 회전 없이 세로 미리보기(폰·PC 확인용) |
| `theme` | `dark` | 화면 테마: `dark`(기본, 차콜 배경) · `beige` · `white`. 없는 값·오타는 `dark`로 표시 |
| `date` | 한국시간 오늘 | `YYYY-MM-DD` 특정 날짜 미리보기 |
| `refresh` | `120` | 자동 갱신 주기(초, 최소 10) |
| `note` | 표시 | `0` 이면 `※` 코칭 노트(구분선 아래) 숨김 |
| `key` | — | `NOTION_TV_TOKEN` 을 설정한 경우 접근 키 |
| `debug` | 꺼짐 | `1` 이면 화면 아래에 날짜·소스·갱신시각 한 줄 표시 |

예시

- TV 설치 주소: `https://dayoftraining.vercel.app/tv`
- 폰에서 오늘 와드 미리보기: `https://dayoftraining.vercel.app/tv?rotate=0`
- 특정 날짜: `https://dayoftraining.vercel.app/tv?rotate=0&date=2026-12-22`
- 테마 지정: `https://dayoftraining.vercel.app/tv?theme=beige` (또는 `white`)

## 하단 브랜드 푸터

화면 맨 아래 safe margin(하단 `56px` 기준)에 `DAY OF [TRAINING]®` 워드마크(`tv/logos/brand.png`, 높이 `24px`, `opacity: 0.72`)와 `MORAN` 표기를 얇은 구분선과 함께 은은하게 둡니다.
본문 영역(`#content`)은 기존처럼 하단 `190px` 여백 위에서 끝나므로 `fitText()` 계산 높이에 푸터 영역이 포함되지 않고, 어떤 날짜에도 로고와 겹치지 않습니다.
로고 색은 테마 변수 `--brand-filter`로 바뀝니다 — `dark`: 밝은 원본 그대로(`none`) / `beige`·`white`: `invert(1) brightness(0.92)`.

## API 응답 (노션·시트 공통)

```json
{
  "ok": true,
  "source": "notion",
  "date": "2026-12-22",
  "classType": "컨디셔닝",
  "title": "정규 수업",
  "body": "컨디셔닝\nTeam of 3\n...",
  "lines": [
    { "kind": "paragraph", "text": "컨디셔닝" },
    { "kind": "numbered", "number": 1, "text": "A: 250m Row\nB&C: IGYG 10m Burpee Broad Jump & Shuttle Run" }
  ],
  "updatedAt": "2026-12-21T12:27:00.000Z"
}
```

- `lines[].kind`: `paragraph` · `numbered` · `bulleted` · `lettered` · `heading` · `todo` · `subline` · `note` · `blank`
- `numbered` 에는 `number`, 중첩 항목에는 `depth`(1 이상 → 화면에서 `1)` 처럼 표시)
- `note` 는 `※` 코칭 노트 등 작게 표시하는 줄 (`?note=0` 이면 숨김)
- 성공·404 응답은 `Cache-Control: s-maxage=60, stale-while-revalidate=30` (CDN 60초 캐시 → 노션/시트 호출 최소화)
- 오류: `{ ok:false, error, message, missing_env? }`
  - `503 missing_env` — 환경변수 없음 (화면에 "설정 대기" 안내)
  - `401 unauthorized` — `NOTION_TV_TOKEN` 불일치
  - `404 no_wod` — 그 날짜에 등록된 와드 없음 (화면에 "등록된 와드 없음")

## Vercel 환경변수

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `NOTION_API_KEY` | 노션 사용 시 | 노션 Internal Integration Token. 코드·GitHub에 절대 넣지 않습니다 |
| `NOTION_WOD_DB_ID` | 선택 | 노션 캘린더 DB id (기본값 내장). 데이터 소스 id 를 넣어도 조회됩니다 |
| `NOTION_TV_TOKEN` | 선택 | 설정하면 `/tv` 주소에 `?key=...` 가 있어야 API가 응답 |
| `WOD_SOURCE` | 선택 | `notion`(기본, 12월 테스트) 또는 `sheet`(1월 전환) |
| `GOOGLE_SHEET_JSON_URL` | 시트(선택) | Apps Script 등 JSON 엔드포인트 (시트 어댑터에서 최우선) |
| `GOOGLE_SHEET_CSV_URL` | 시트(선택) | 시트 CSV export URL |
| `GOOGLE_SHEET_ID` | 시트(대안) | 스프레드시트 id — 아래 기본 gid 탭의 CSV URL 을 자동 생성 |
| `GOOGLE_SHEET_GID` | 시트(선택) | 탭 gid (기본 내장값 = 1·2월 통합 스케줄 탭) |

> Vercel 프로젝트 → Settings → Environment Variables 에서 Production(과 필요 시 Preview)에 등록한 뒤 재배포하면 반영됩니다.

### 12월(테스트): 노션

- `WOD_SOURCE` 는 비우거나 `notion`.
- 소스 DB: 「데이오브 트레이닝 프로그램 캘린더」 (속성 `날짜` · `종류` · `제목/콘텐츠 이름`)
- 같은 날짜에 `정규 수업` 외에 `스페셜 클래스`·`휴강` 페이지가 있으면 **`정규 수업` 우선**으로 고릅니다. `정규 수업`이 없으면 가장 최근 수정된 페이지(휴강 안내 등)를 씁니다.
- `종류` → TV 로고: 스트렝스 / 하이브리드 / 컨디셔닝 / 스페셜 클래스(브랜드 로고)
- 본문은 `paragraph`, `numbered_list_item`(중첩 포함), `bulleted_list_item`, `to_do`, `heading`, `callout` 등을 줄 단위로 읽고, `아카이브` 토글과 그 안의 내용은 내보내지 않습니다.
- 노션 연동(내부 연동)이 위 DB/페이지에 접근할 수 있어야 합니다 (페이지 `…` → Connections).

### 1월 전환: 구글 시트

1. 시트를 "링크가 있는 모든 사용자 · 뷰어"로 공유하거나, Apps Script JSON URL을 준비합니다.
2. Vercel 환경변수에 아래 중 하나를 넣습니다.
   - `GOOGLE_SHEET_JSON_URL` (있으면 우선) — 아래 JSON 모양 중 아무거나 허용
   - `GOOGLE_SHEET_CSV_URL` — 예: `https://docs.google.com/spreadsheets/d/<ID>/export?format=csv&gid=<GID>`
   - 또는 `GOOGLE_SHEET_ID`(+ 선택 `GOOGLE_SHEET_GID`) — 공개 CSV export URL을 자동 생성
3. `WOD_SOURCE=sheet` 로 바꾸고 재배포합니다.

**시트 구조 (기본 파서: 3행 1세트 주간 블록)**

- A열 = 주차/주기, B~G열 = 월~토
- 날짜/종류 행: `1/4 (월) | 스트렝스` (파이프 뒤 = 수업 종류, `(-)`·`-` 는 수업 없음으로 건너뜀)
- 바로 아래 행 = 부제/포맷 → API `title` (화면에서는 로고 아래 작은 제목으로 표시)
- 그 아래 행 = 본문 → API `body`/`lines`
- 본문의 `─────────────` 구분선 아래 `※` 코칭 노트는 `note` 줄로 분리 → TV에서는 작게 표시, `?note=0` 이면 숨김
- 날짜는 `M/D` 만 적혀 있어도 요청한 날짜(`YYYY-MM-DD`)의 월·일에 맞춰 찾습니다 (연도는 요청 날짜 기준).

**표 형태(헤더 행 + 행마다 1일)나 JSON(Apps Script)도 지원**

JSON은 다음 모양을 모두 받습니다.

- 3행 주간 블록과 같은 2차원 배열: `[[...],[...]]`, `{ "values": [[...]] }`, `{ "rows": [[...]] }`
- 레코드 배열: `[{ "date": "2027-01-04", "classType": "스트렝스", "title": "...", "body": "..." }]` (`rows`/`data`/`items` 로 감싸도 됨)
- 날짜 키 맵: `{ "2027-01-04": { "classType": "...", "title": "...", "body": "..." } }`
- CSV 문자열: `{ "csv": "..." }`

레코드 필드 별칭(대소문자·공백·`_` 무시):
`date`=date/날짜/일자 · `classType`=classType/type/종류/수업종류 · `title`=title/제목/부제/포맷 · `body`=body/본문/내용/wod/program · `updatedAt`=updatedAt/수정일

## 파일

- `tv/index.html` — 화면 (인라인 CSS·JS, 외부 의존성은 Google Fonts Noto Sans KR 뿐; 추적 코드 없음)
- `tv/logos/*.png` — 스트렝스 / 하이브리드 / 컨디셔닝 / 스페셜(브랜드) 로고, `brand.png` — 하단 푸터용 `DAY OF [TRAINING]®` 워드마크(밝은 원본, `images/logo-light.png`와 동일)
- `api/wod.js` — Vercel 서버리스 함수 (노션·시트 어댑터, 외부 패키지 없음)
