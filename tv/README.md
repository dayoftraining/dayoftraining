# /tv — 센터 TV 와드 실시간 화면

센터 TV(가로 1366×768 패널을 세로로 세워 둔 형태)에서 브라우저로 바로 여는 와드(WOD) 화면입니다.
USB로 이미지를 옮기지 않고, 스케줄을 고치면 1~2분 안에 자동 반영됩니다.
1월부터는 운영 시트의 스케줄 탭(**`12월 임시 스케줄`** · **`1-2월 통합 스케줄`** · **`3-4월 통합 스케줄`**)을 **통합 Apps Script 웹 앱 1번 배포**로 읽습니다.
같은 배포 하나로 `/tv` + `/wod` + `회원기록`(`/api/records`)이 함께 연결됩니다. (배포 절차: [`wod/README.md`](../wod/README.md) 1분 배포 가이드)

- 화면: `https://dayoftraining.vercel.app/tv`
- API: `GET https://dayoftraining.vercel.app/api/wod?date=YYYY-MM-DD`

이 페이지와 API에는 **GA4·Meta 픽셀·GTM·Clarity 등 어떤 추적 코드도 넣지 않습니다** (센터 TV 트래픽이 광고 지표에 섞이지 않게).
기존 랜딩(`index.html`, `/quiz`)과는 파일이 완전히 분리되어 있습니다.

## 화면 주소 옵션

| 옵션 | 기본값 | 설명 |
| --- | --- | --- |
| `rotate` | `-90` | `-90`(또는 `270`) 반시계 90° 회전 — 세로 TV 기본. `90` 시계 방향. `0` 회전 없이 세로 미리보기(폰·PC 확인용) |
| `theme` | `dark` | 화면 테마: `dark`(기본, 차콜 배경) · `white`. 없는 값·오타(예전 `beige` 포함)는 `dark`로 표시 |
| `xmas` | 자동(기간) | 크리스마스 테마: `1` 강제 켜짐 · `0` 강제 꺼짐. 없으면 한국시간(KST) `2026-12-24 ~ 2026-12-31` 일 때만 자동으로 켜지고 `2027-01-01` 부터는 자동으로 꺼짐 (다크 테마 전용) |
| `date` | 한국시간 오늘 | `YYYY-MM-DD` 특정 날짜 미리보기 |
| `refresh` | `120` | 자동 갱신 주기(초, 최소 10) |
| `note` | 표시 | `0` 이면 `※` 코칭 노트(구분선 아래) 숨김 |
| `view` | `regular` | `special` 이면 그 날짜에 스페셜 클래스가 있을 때 스페셜 화면으로 시작 (하단 `정규 / 스페셜` · 키보드 `s` · `Esc`) |
| `mode` | — | `info` 이면 `수업 시간표 · 프로그램 안내` 화면으로 시작 (하단 `안내` · 키보드 `i` · `↑` / `↓` · `Esc` · `Home`) |
| `key` | — | `WOD_ACCESS_KEY` 를 설정한 경우 접근 키 |
| `debug` | 꺼짐 | `1` 이면 화면 아래에 날짜·소스·갱신시각 한 줄 표시 |

예시

- TV 설치 주소: `https://dayoftraining.vercel.app/tv`
- 폰에서 오늘 와드 미리보기: `https://dayoftraining.vercel.app/tv?rotate=0`
- 특정 날짜: `https://dayoftraining.vercel.app/tv?rotate=0&date=2026-12-22`
- 테마 지정: `https://dayoftraining.vercel.app/tv?theme=white`
- 수업 시간표·프로그램 안내: `https://dayoftraining.vercel.app/tv?mode=info`
- 스페셜 클래스 바로 보기: `https://dayoftraining.vercel.app/tv?rotate=0&date=2026-12-25&view=special`

## 스페셜 클래스 · 안내 화면 (v1.4.0)

- **정규 ↔ 스페셜**: 그 날짜에 `스페셜 클래스` 탭 행이 있을 때만 하단 푸터에 아주 작은 `정규 / 스페셜` 전환 pill 이 나타납니다(없는 날은 숨김). 클릭 또는 키보드 `s` 로 전환, `Esc` 로 정규로 돌아옵니다. 스페셜 화면은 정규 와드와 같은 렌더러(로고 `/tv/logos/special.png`, 제목·번호·배지·자동 크기 맞춤)로 그립니다.
- **수업 시간표 · 프로그램 안내**: 하단의 아주 흐릿한 `안내` 버튼, 키보드 `i`/`I`, `↑`(리모컨 위), 또는 `?mode=info` 로 엽니다. 안내 화면에서는 버튼이 `와드` 로 바뀌고 `i` / `Esc` / `Home` / `↓` 로 와드로 돌아옵니다. 이 버튼은 두 화면에서 같은 자리에 고정되어 있습니다(안내 화면에서도 날짜 이동 버튼 자리를 비워 둠). 두 테마(`dark`·`white`) 모두 지원하며 `--ifit` 로 논리 화면(768×1366) 안에 자동으로 맞춥니다. 안내 문구·시간표 내용은 `tv/index.html` 의 `TIMETABLE` · `PROGRAMS` 상수에서 고칩니다.
- **리모컨/키보드 요약**: `←` `→` 이전/다음 날 · `Home`/`T` 오늘로 · `s` 정규↔스페셜 · `i` 안내↔와드 · `↑` 안내 열기 · `↓` 와드로 · `Esc` 정규로/와드로 · `c` 타이머 열기/닫기 · 타이머가 열려 있을 때 `Space` 시작/일시정지 · `r` 리셋.

## 간단 타이머 (v1.6.0)

- 하단 푸터의 `타이머` 버튼(또는 키보드 `c`)으로 펼칩니다. 기본은 접힘 상태라 평소에는 보이지 않고, 실행 중에 닫으면 버튼에 작은 점이 표시됩니다.
- 펼치면 `#content` 아래 자기 자리를 차지하는 띠로 나타나 와드를 밀어내기만 하며, `fitText()` 가 글자 크기를 다시 맞춥니다(와드 글자를 가리지 않음).
- 방식(2×2 선택): `스톱워치` · `카운트다운` · `EMOM` · `타바타`.
- **스톱워치**: `00:00`부터 누적. `리셋`으로 `00:00`.
- **카운트다운**: 빠른 설정 `1분` `5분` `10분` `15분` `20분` · `−1분`/`+1분`. `00:00` 에 닿으면 숫자가 깜빡이고 완료음이 울립니다.
- **EMOM**: 간격 `1분` `1분30` `2분` `3분` · 라운드 `6` `8` `10` `12` `15` 프리셋과 `−1`/`+1`(1~99라운드). 큰 숫자는 현재 간격의 남은 시간, `R 2/10` 배지가 현재 라운드, 아래 줄에 전체 남은 시간(`총 남은 07:00`)을 표시합니다. 각 간격 마지막 3·2·1초에 짧고 또렷한 삐(약 0.2초), 새 라운드 경계마다 높은 두 번 삐, 마지막 라운드가 끝나면 큰 버저 3연타 완료음.
- **타바타**: 기본 20초 운동 / 10초 휴식 / 8라운드(총 4분). `운동`·`휴식` 각 `−5초`/`+5초`(5~120초), 라운드 `−1`/`+1`(1~30). 배지가 `운동` / `휴식` 단계를 표시하고, 운동 중에는 띠 테두리와 큰 숫자가 강조 색, 휴식 중에는 한 단계 흐린 색으로 바뀝니다. 아래 줄은 `라운드 1/8 · 총 남은 04:00`. 각 단계 마지막 3·2·1초에 짧은 삐, 운동 시작(라운드 시작)마다 높은 두 번 삐, 휴식 전환에 낮게 떨어지는 두 번 삐, 완료 시 큰 버저 3연타 완료음.
- EMOM·타바타는 타이머를 접은 상태에서도 계속 진행되며, `일시정지` 후 재개해도 같은 알림이 중복으로 울리지 않습니다.
- 모든 소리는 Web Audio API 로 내며(톱니파+사각파 두 겹 → 250 Hz 하이패스 → 1.1 kHz 피킹 강조 → `DynamicsCompressorNode` → 마스터 게인 1.0) 작은 TV 스피커에서도 크게 들리도록 설계했습니다. 첫 클릭·터치·키 입력에서 오디오가 잠금 해제되며(소리 미지원 환경은 조용히 무시), 별도 음소거 버튼은 두지 않았습니다.
- 타이머는 와드 화면 전용이라 `안내` 화면에서는 버튼과 띠를 숨깁니다.
- 키보드: `c` 타이머 열기/닫기 · 타이머가 열려 있을 때 `Space` 시작/일시정지 · `r` 리셋.

## 크리스마스 테마 (v1.7.0 — 2026-12-24 ~ 2026-12-31 한정)

- **자동 기간**: 한국시간(KST) 기준 `2026-12-24 ~ 2026-12-31`(양끝 포함)에만 자동으로 켜집니다. `2027-01-01` 00:00(KST)부터는 새로고침·배포 없이 평소 `dark` 테마로 돌아갑니다(페이지를 열어 둔 경우에도 2분 갱신 때 자동으로 꺼집니다).
- **주소 옵션**: `?xmas=1` 언제든 강제로 켜기(미리보기) · `?xmas=0` 강제로 끄기.
- **테마 전환**: 다크 테마에서만 적용됩니다. 로고를 눌러 `white` 테마로 바꾸면 크리스마스 배경·눈·장식이 모두 꺼지고, `dark` 로 돌아오면 다시 켜집니다.
- **구성**: 흑판·딥파인 그라디언트 바탕에 샴페인 골드(`#d8b878`)·뮤트 버건디(`#b84a52`)·딥파인(`#1f3a2e`) 포인트, 잔잔한 눈 내림 26개(순수 CSS, `pointer-events: none`, `z-index: 0`으로 본문·컨트롤 뒤), 상단 가장자리 전구 줄(인라인 SVG), 오른쪽 아래 소나무 실루엣(인라인 SVG — 별·장식 6개, 은은한 반짝임), 작은 `MERRY CHRISTMAS` 배지.
- **안내 화면(`?mode=info`)**: 소나무와 배지가 왼쪽 아래 빈 자리로 옮겨가고 `#infoBtn` 위치·안내 카드 배치는 그대로입니다.
- **모션 줄이기**: `prefers-reduced-motion: reduce` 에서는 눈이 멈추고(숨김) 반짝임이 꺼집니다.
- 장식은 모두 `position: fixed` 레이어라 레이아웃(`#infoBtn`·머리글·본문·타이머)을 전혀 밀지 않습니다.

## 하단 브랜드 푸터

화면 맨 아래 safe margin(하단 `56px` 기준)에 `DAY OF [TRAINING]®` 워드마크(`tv/logos/brand.png`, 높이 `24px`, `opacity: 0.72`)와 `MORAN` 표기를 얇은 구분선과 함께 은은하게 둡니다.
본문 영역(`#content`)은 기존처럼 하단 `190px` 여백 위에서 끝나므로 `fitText()` 계산 높이에 푸터 영역이 포함되지 않고, 어떤 날짜에도 로고와 겹치지 않습니다.
로고 색은 테마 변수 `--brand-filter`로 바뀝니다 — `dark`: 밝은 원본 그대로(`none`) / `white`: `invert(1) brightness(0.92)`.
로고를 클릭/탭하면 `dark ↔ white` 두 테마가 번갈아 바뀝니다.

## API 응답 (구글 시트)

```json
{
  "ok": true,
  "source": "sheet",
  "date": "2026-12-22",
  "classType": "컨디셔닝",
  "title": "Team of 3 · 8min on / 1min off x 4",
  "body": "*A가 거리를 다 채우면 즉시 교대 (A → B → C 순환)\nA: 250m Row | B&C: IGYG 10m Burpee Broad Jump & Shuttle Run\n...",
  "lines": [
    { "kind": "paragraph", "text": "*A가 거리를 다 채우면 즉시 교대 (A → B → C 순환)" },
    { "kind": "numbered", "number": 1, "text": "A: 250m Row | B&C: IGYG 10m Burpee Broad Jump & Shuttle Run" }
  ],
  "updatedAt": "2026-12-22T07:04:56.107Z",
  "meta": { "tab": "12월 임시 스케줄", "row": 4, "col": 3 },
  "special": null
}
```

- `special`: 그 날짜의 `스페셜 클래스` 탭 행이 있으면 `{ tab: "스페셜 클래스", row: 2, title, body, lines }` (정규 와드와 같은 `lines` 모양), 없으면 `null`. 정규 와드가 없는 날의 404 응답에도 `special` 이 함께 옵니다.

- `lines[].kind`: `paragraph` · `numbered` · `bulleted` · `lettered` · `heading` · `todo` · `subline` · `note` · `blank`
- `numbered` 에는 `number`, 중첩 항목에는 `depth`(1 이상 → 화면에서 `1)` 처럼 표시)
- `note` 는 `※` 코칭 노트 등 작게 표시하는 줄 (`?note=0` 이면 숨김)
- 성공·404 응답은 `Cache-Control: s-maxage=60, stale-while-revalidate=30` (CDN 60초 캐시 → 시트 호출 최소화)
- 오류: `{ ok:false, error, message, missing_env? }`
  - `503 missing_env` — 환경변수 없음 (화면에 "설정 대기" 안내)
  - `401 unauthorized` — `WOD_ACCESS_KEY` 불일치
  - `404 no_wod` — 그 날짜에 등록된 와드 없음 (화면에 "등록된 와드 없음"). `(-)` 같은 수업 없음 칸만 있었으면 `holiday:true`
  - `502 upstream_*` — Apps Script 응답 오류 (`upstream_unreachable` `upstream_timeout` `upstream_http` `upstream_not_json` `upstream_bad_json` `upstream_unauthorized`(secret 불일치) `upstream_tab_missing` `upstream_error`)
- 시트(통합 Apps Script) 응답에는 `meta: { tab: "1-2월 통합 스케줄", row: 7, col: 2 }` 가 붙습니다 (읽은 탭·행·열).
- 휴강일: `classType` 이 `""` 또는 `"휴강"`, `title` 이 `"크리스마스 휴강"` 처럼 오면 본문 없이 큰 제목으로 안내하고 로고는 브랜드 로고를 씁니다.

## Vercel 환경변수

### 통합 구성 (권장 — 2개만)

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `RECORDS_SCRIPT_URL` | **필수** | Apps Script 웹 앱 URL (`…/exec`). `/api/wod` 와 `/api/records` 가 함께 씁니다 |
| `RECORDS_API_SECRET` | 선택(권장) | Apps Script 스크립트 속성 `API_SECRET` 과 **같은 값** |

- `/api/wod` 는 구글 시트 전용이라 `WOD_SOURCE` 는 더 이상 필요 없습니다.
- `/api/wod` 만 다른 웹 앱으로 따로 둘 때: `WOD_SCRIPT_URL`(`RECORDS_SCRIPT_URL` 보다 우선) · `WOD_API_SECRET`(`RECORDS_API_SECRET` 보다 우선).
- `RECORDS_SCRIPT_URL`·`WOD_SCRIPT_URL` 이 없으면 구버전 `GOOGLE_SHEET_*` 경로를 씁니다(하위 호환).

### 나머지 환경변수

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `WOD_ACCESS_KEY` | 선택 | 설정하면 `/tv` 주소에 `?key=...` 가 있어야 API가 응답 |
| `WOD_SCRIPT_URL` | 선택 | `/api/wod` 전용 Apps Script 웹 앱 URL (`RECORDS_SCRIPT_URL` 보다 우선) |
| `WOD_API_SECRET` | 선택 | `/api/wod` 전용 시크릿 (`RECORDS_API_SECRET` 보다 우선) |
| `GOOGLE_SHEET_JSON_URL` | 구버전 시트 | Apps Script 등 JSON 엔드포인트 |
| `GOOGLE_SHEET_CSV_URL` | 구버전 시트 | 시트 CSV export URL |
| `GOOGLE_SHEET_ID` | 구버전 시트 | 스프레드시트 id — 아래 기본 gid 탭의 CSV URL 을 자동 생성 |
| `GOOGLE_SHEET_GID` | 구버전 시트 | 탭 gid (기본 내장값 = 1·2월 통합 스케줄 탭) |

> Vercel 프로젝트 → Settings → Environment Variables 에서 Production(과 필요 시 Preview)에 등록한 뒤 재배포하면 반영됩니다.

### 통합 Apps Script 1번 배포 (권장)

운영 시트(`데이오브 트레이닝 모란점 운영 관리`)에는 `리드`·`초기 창업 지출 내역서` 같은 민감 탭이 있어 **시트 전체를 공개 링크로 열지 않습니다.**
대신 시트에 바인딩한 Apps Script 웹 앱(`wod/apps-script/Code.gs`)이 스케줄 탭만 읽어서 JSON 으로 내줍니다. 같은 배포가 `/wod`·`회원기록`·코치 전용 `/edit`(`api/wod-edit.js`)도 함께 처리합니다.

1. 운영 시트 → **확장 프로그램 → Apps Script** 에 `wod/apps-script/Code.gs` 전체를 붙여넣고 저장합니다. (프로젝트에 `리드 수집.gs` 가 함께 있으면 덮지 말고 `와드 회원기록 API.gs` 만 수정 — `wod/README.md` 경고 참고)
2. (권장) **프로젝트 설정 → 스크립트 속성** 에 `API_SECRET` = 길고 추측 불가능한 문자열.
3. **배포 → 새 배포 → 웹 앱** (실행 계정: 나 / 액세스 권한: 모든 사용자) → 웹 앱 URL(`…/exec`) 복사.
4. Vercel 환경변수: `RECORDS_SCRIPT_URL=<웹 앱 URL>` · `RECORDS_API_SECRET=<API_SECRET>` → **Redeploy**.
5. 확인: `curl -s "https://dayoftraining.vercel.app/api/wod?date=2027-01-04"` → `{ ok:true, source:"sheet", classType:"스트렝스", … }`

자세한 절차·스케줄 탭 구조·`mode=wod` 응답 형식은 [`wod/README.md`](../wod/README.md) 에 있습니다.

**읽는 탭** — 스크립트 속성 `WOD_TAB_NAME`(단일) 또는 `WOD_TAB_NAMES`(쉼표 구분)로 덮어쓸 수 있고, 기본값은 아래 세 탭입니다.

| 순서 | 탭 | 내용 |
| --- | --- | --- |
| 1 | `12월 임시 스케줄` | 12/22~12/31 스케줄을 옮겨 둔 탭 (있을 때만) |
| 2 | `1-2월 통합 스케줄` | 1~2월 스케줄 |
| 3 | `3-4월 통합 스케줄` | 3~4월 스케줄 (v1.3.0에서 허용 목록에 추가) |

- 앞 탭에 그 날짜가 있으면 앞 탭을 씁니다. 탭이 없으면 건너뜁니다.
- **이 세 이름 외의 탭은 찾지도 읽지도 않습니다.** (민감 탭 조회 0건은 테스트로 확인)
- `API_SECRET` 을 설정하면 `mode=wod` 도 `?secret=…` 가 맞을 때만 응답합니다(`/api/wod` 가 `RECORDS_API_SECRET` 또는 `WOD_API_SECRET` 을 붙여 보냅니다).

**시트 구조 (3행 1세트 주간 블록)**

- A열 = 주차/주기, B~G열 = 월~토
- 날짜/종류 행: `1/4 (월) | 스트렝스` · `12/22 (화) | 컨디셔닝` (파이프 뒤 = 수업 종류, `(-)`·`-` 는 수업 없음으로 건너뜀)
- 바로 아래 행 = 부제/포맷 → API `title` (화면에서는 로고 아래 작은 제목으로 표시)
- 그 아래 행 = 본문 → API `body`/`lines`
- 본문의 `─────────────` 구분선 아래 `※` 코칭 노트는 `note` 줄로 분리 → TV에서는 작게 표시, `?note=0` 이면 숨김
- 날짜는 `M/D` 만 적혀 있어도 요청한 날짜(`YYYY-MM-DD`)의 월·일에 맞춰 찾습니다 (연도는 요청 날짜 기준).
- 휴강: `12/25 (금) | (-)` 아래 부제에 `크리스마스 휴강` 처럼 안내가 있으면 `title` 로 돌려주고, `12/25 (금) | 휴강` 처럼 적으면 `classType:"휴강"` 으로 돌려줍니다. 본문이 없으면 TV는 큰 제목으로 안내합니다.

**구버전 호환 — 공개 시트 CSV/JSON**

- 통합 Apps Script 대신 예전처럼 `GOOGLE_SHEET_JSON_URL` · `GOOGLE_SHEET_CSV_URL` · `GOOGLE_SHEET_ID`(+`GOOGLE_SHEET_GID`) 공개 경로도 그대로 동작합니다. (이 경우에만 시트를 "링크가 있는 모든 사용자 · 뷰어"로 공유해야 합니다 — 민감 탭 주의)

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
- `api/wod.js` — Vercel 서버리스 함수 (구글 시트 전용 — 통합 Apps Script 스케줄 우선, 공개 CSV/JSON 하위 호환, 외부 패키지 없음)
- `wod/apps-script/Code.gs` — 운영 시트 바인딩용 통합 Apps Script (`mode=wod`·`wod_all`·`wod_raw`·`special_raw`·`update_wod`·`update_special` + 회원기록) — [`wod/README.md`](../wod/README.md)
- `api/wod-edit.js` · `edit/index.html` — 코치 전용 와드 편집(`/edit`, PIN 보호) — [`wod/README.md`](../wod/README.md)
