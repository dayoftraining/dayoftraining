# CLAUDE_BRIEF.md

이 문서는 **Claude가 이 랜딩페이지를 수정할 때 지켜야 할 조건**을 정리한 것입니다.
수정본은 Claude가 직접 배포하지 않고, 파일을 Pickle에게 넘기면 Pickle이 검토 후 PR로 반영·배포합니다.

- 최종 업데이트: 2026-12-13
- 저장소: `dayoftraining/dayoftraining` (public, `main` 브랜치가 곧 운영 사이트)
- 라이브: https://dayoftraining.vercel.app

---

## 1. 현재 구조

정적 사이트 하나입니다. 빌드 도구·프레임워크·패키지 매니저가 없습니다.

```
/
├── index.html          # 페이지 전체(HTML + 인라인 CSS + 인라인 JS). 이 파일 하나가 사이트 전부
├── favicon.png
└── images/             # 정적 이미지 12장
    ├── hero.jpg                        # 첫 화면 (preload, fetchpriority=high)
    ├── og-cover.jpg                    # OG/Twitter 공유 미리보기 (1200x630)
    ├── logo-light.png
    ├── program-strength.jpg  program-conditioning.jpg  program-hybrid.jpg
    ├── facility-airbike.jpg  facility-rack.jpg  facility-shower.jpg
    ├── facility-plate-blue.jpg  facility-plate-green.jpg
    └── welcome-gift.jpg
```

- 외부 의존성은 Google Fonts(Noto Sans KR) 하나뿐입니다. CSS·JS 라이브러리를 새로 추가하지 마세요.
- 이미지는 반드시 `/images/...` 같은 **정적 경로**로 참조합니다. base64 인라인이나 `blob:` URL로 넣지 마세요(페이지가 2MB 넘게 불어나 모바일에서 느려집니다).
- 페이지 섹션 순서(앵커): `#top`(히어로) → `#lead`(간편 신청폼) → `#schedule` → `#benefit` → `#reviews` → `#flow` → `#programs` → `#facility` → `#benefit-detail` → `#location` → `#faq` → footer, 그리고 하단 고정 CTA.
- 모바일 우선으로 만들어진 페이지입니다. 데스크톱은 같은 마크업의 확장입니다.

## 2. 절대 건드리면 안 되는 것

아래는 광고 성과 측정과 실제 리드 접수에 직결됩니다. **삭제·비활성화·이름 변경·조건 변경 금지.** 디자인을 갈아엎어도 이 블록들은 그대로 옮겨 와야 합니다.

### 2-1. Meta Pixel
- Pixel ID: `2167051047512925`
- `PageView`는 **페이지당 정확히 1회**. `<head>`의 `fbq('init', ...)` + `fbq('track', 'PageView')`와 body의 `<noscript>` 이미지가 한 쌍입니다. 둘 중 하나를 지우거나 한 번 더 추가하면 중복 집계됩니다.
- 표준 이벤트:
  - `Lead` — 간편 신청폼 접수가 **서버 확인까지 끝난 뒤** 1회 (`eventID`로 중복 제거). 확인 불가(`lead_unconfirmed`)일 때는 보내지 않습니다.
  - `Schedule` — `booking.naver.com` 링크 클릭
  - `Contact` — `tel:` 링크 클릭
  - `InitiateCheckout` — `[data-cta]`가 붙은 CTA 클릭 (`content_name`에 라벨)
  - `ViewContent` — 신청폼이 화면에 50% 이상 들어왔을 때 1회 (`content_name: lead_form`)

### 2-2. GA4
- Measurement ID: `G-3KX049M051`
- `<head>`의 `window.DOT_ANALYTICS = { ga4: 'G-3KX049M051', clarity: 'znn656iyqh' };` 한 곳에서 켜집니다. 이 설정 객체의 키·구조를 바꾸지 마세요.
- 이벤트: `cta_click`, `lead_view`, `lead_begin`, `click_naver_booking`, `click_phone`, `generate_lead`, `lead_unconfirmed`. 모두 `<head>`의 클릭 위임 리스너·폼 관찰자·신청 콜백에서 **한 번만** 전송합니다. 같은 이벤트를 다른 곳에서 또 보내지 마세요.
  - `cta_click` — `[data-cta]` 요소 클릭. `event_label`이 그대로 라벨(아래 표)이 됩니다.
  - `lead_view` / `lead_begin` — 신청폼 50% 노출 시 1회 / 첫 입력 초점 시 1회
  - `generate_lead` — 서버 저장 확인된 접수만. `lead_unconfirmed` — 접수는 보냈는데 서버 확인이 안 된 경우(성공과 섞지 않음)
- CTA에 `data-cta="hero_form|hero_booking|sticky_form|lead_alt|done_booking"`, 네이버 예약·전화 링크에는 `data-ga-cta` 속성이 붙어 있습니다. **새 CTA를 만들면 `data-cta`와 `data-ga-cta`를 둘 다 같은 방식으로 넣어 주세요.**

### 2-3. Microsoft Clarity
- Project ID: `znn656iyqh` (위 `DOT_ANALYTICS`에서 로드)
- 신청폼 영역(`#lead`)에 `data-clarity-mask="true"`가 있습니다. **이 속성을 제거하지 마세요.** 이름·연락처가 녹화에 남습니다.

### 2-4. 리드 접수 (Apps Script 연동)
- `index.html` 안의 `DOT_GAS` 상수(Apps Script 웹앱 주소)는 **그대로 유지**합니다. 주소를 바꾸거나 외부 파일로 빼지 마세요.
- `submitLead()` — 폼 검증 → `DOT_GAS`로 POST → JSONP로 접수 결과 확인 → 성공했을 때만 완료 화면과 `Lead`/`generate_lead` 이벤트. 이 순서를 바꾸지 마세요.
  - 폼은 `<form id="lead-form" class="form" novalidate onsubmit="return false">`이고 버튼은 `type="submit"`입니다. 제출은 `submit` 이벤트에서 `submitLead()` 하나로만 처리합니다(버튼 클릭과 Enter가 같은 길). `onsubmit="return false"`는 JS가 죽었을 때 이름·연락처가 주소창 쿼리로 새는 것을 막는 안전장치입니다.
  - 확인 결과는 `done('ok' | 'fail' | 'unconfirmed')` 세 갈래입니다. `ok`만 `Lead`·`generate_lead`, `unconfirmed`는 완료 화면을 띄우되 `lead_unconfirmed`만 보내고 네이버 예약 재진입 안내(`#lead-done-alt`)를 함께 보여줍니다. `fail`은 오류 문구를 띄우고 버튼을 되돌립니다.
  - 입력 필드는 **이름(`#lead-name`) + 연락처(`#lead-phone`) 두 개만**. 시간 선택 칩, 날짜 선택, 미리보기 배너 같은 추가 입력을 다시 넣지 마세요. (예전 버전에 있던 것을 뺀 상태입니다.)
  - `#lead-hp`(허니팟) 숨김 input, `#lead-agree`(개인정보 동의 체크), `#lead-msg`(오류 문구), `#lead-btn`(버튼), `#lead-form`/`#lead-done`(성공 시 교체) 구조를 유지하세요. 검증 정규식(`^01[0-9][0-9]{7,8}$`)과 동의 체크 조건도 유지합니다.
  - 전화번호는 숫자만 남겨서 보냅니다. `agree: 'Y'`는 동의 체크를 통과한 경우에만.
- `loadSpots()` — "남은 자리" 숫자(`[data-spots]`)를 서버에서 읽어 옵니다. 호출 위치와 실패 시 기본값 처리를 유지하세요.
- 접수되면 사용자는 "자리 먼저 잡아두기"만 하고, 일정은 센터에서 전화로 확정합니다. 폼 문구를 "예약 완료"처럼 바꾸지 마세요.

### 2-5. OpenGraph / Twitter 카드
- `og:image`, `twitter:image` = `https://dayoftraining.vercel.app/images/og-cover.jpg` (**절대 URL**이어야 합니다), 1200x630, `og:image:width` / `og:image:height` / `og:image:type` 유지.
- `twitter:card` = `summary_large_image` 유지.
- `og:url`, `canonical` = `https://dayoftraining.vercel.app/`.
- 이미지를 바꿀 때는 같은 파일명·같은 크기로 교체하면 메타 태그를 손대지 않아도 됩니다.

### 2-6. Google Tag Manager
- 컨테이너 ID: `GTM-TSL5WR89`
- `<head>`의 GTM 스니펫(메타 태그·preload 뒤, Meta Pixel 앞)과 `<body>` 바로 다음의 `<noscript>` iframe이 한 쌍입니다. **둘 다 유지하세요.**
- GTM이 `window.dataLayer`를 먼저 만들고, 아래 GA4 설정이 그 배열을 그대로 이어 씁니다(`window.dataLayer = window.dataLayer || []`). GTM 스니펫을 GA4 스크립트 아래로 옮기거나 지우면 GTM 태그가 동작하지 않습니다.
- GTM 안에 GA4·Meta 픽셀 태그를 **또 넣지 마세요.** 지금은 페이지 코드가 직접 보내고 있어 중복 집계가 됩니다.

## 3. 최근 변경 이력

- 2026-12-16 — Google Tag Manager 컨테이너 `GTM-TSL5WR89` 설치(스니펫 2개만 추가, 기존 Meta 픽셀·GA4·Clarity·`DOT_GAS`·폼 코드는 그대로).
- 2026-12-13 (PR #9) — 신청폼 제목을 `네이버 로그인 없이 1분이면 신청 끝` → **`로그인 없이 10초면 신청 끝`**으로 교체(폼 위 제목 1줄, 히어로 높이 변화 없음). 후기 `.snap`에 `align-items:flex-start`·`scroll-padding-left:20px`, 시설 `.gal`에 `scroll-padding-left:20px`를 넣어 옆으로 넘길 때 첫 카드가 20px 여백에서 스냅되도록 정리. 접수가 서버에서 확인된 경우(`done('ok')`)에만 이 방문자 화면의 `[data-spots]`를 1 줄이고(시트 B1은 대표님이 직접 수정 · 새로고침하면 시트 값으로 복귀), 늦게 도착한 `loadSpots()` 응답이 그 숫자를 되돌리지 않도록 `state.sent` 가드를 넣음. 추적·폼·`tel:` 링크는 PR #8 상태 그대로. 제출 버튼 top **930px** 유지(1,000px 이내).
- 2026-12-13 (PR #8) — 히어로의 `전화로 1분 문의`(`hero_phone`) 버튼과 폼 아래·접수 지연 안내의 전화 강조 링크(`lead_phone`·`done_phone`)를 제거. 히어로 무입력 CTA는 `네이버 예약`(`hero_booking`, 전폭) 하나. 두 버튼이 한 줄에 있어 히어로 높이는 533px·제출 버튼 top은 930px 그대로입니다(1,000px 이내 유지). `click_phone`(tel 링크 위임)·Meta `Contact` 추적은 오시는 길·푸터의 센터 번호 표기에 그대로 살아 있습니다.
- 2026-12-13 (PR #7) — 첫 화면 전환 개선. 히어로 압축(사진 168→148px, h1 27px, 여백 축소)으로 제출 버튼 top **1,179px → 930px**(목표 1,000px 이내), 남은 자리 패널을 한 줄 바로 압축(122→47px), 제목 1줄, '수집 내용 자세히 보기'를 버튼 아래로 이동. GA4 `cta_click`·`lead_view`·`lead_begin`·`lead_unconfirmed`와 Meta `InitiateCheckout`·`ViewContent` 추가, `<form>` 전환, fail-open을 `lead_unconfirmed`로 분리. 페이지 높이 5,894→5,674px.
- 2026-12-11 기준 라이브 = `main` 최신.
- PR #3 — 모바일 퍼스트 리드 수집형 랜딩으로 교체. 상단에 간편 신청폼(이름·연락처 2칸), 이미지를 `/images/` 정적 파일로 분리, 페이지 길이 대폭 축소.
- PR #4 — OG 공유 미리보기 로고 이미지(`images/og-cover.jpg`, 1200x630) + `twitter:card` 반영.
- 그 이전: Meta 픽셀 중복 집계 수정, GA4 CTA 이벤트 추가, Clarity 연결, 파비콘·메타 태그 정리.

## 4. 작업 방식 (인수인계)

1. **항상 최신 `main`의 `index.html`을 기준으로** 시작하세요. 예전에 받아 둔 사본이나 대화 중 붙여넣은 코드로 시작하면 이미 반영된 수정이 사라집니다.
2. 결과물은 **수정된 `index.html` 전체 파일**(필요하면 새 이미지 파일)로 주세요. 부분 패치나 "이 부분만 바꾸세요" 설명만으로는 반영하지 않습니다.
3. 새 이미지를 쓰면 `images/`에 넣을 파일명을 함께 정해 주세요(소문자·하이픈, `.jpg`는 60~100KB 수준으로 압축).
4. `index.html`은 인라인 CSS/JS를 유지한 단일 파일로 돌려주세요. 파일을 쪼개거나 빌드 단계를 넣지 않습니다.
5. Pickle이 받은 파일을 검토하고 PR로 올려 `main`에 머지하면 Vercel이 자동 배포합니다. Claude가 직접 배포하지 않습니다.
6. 수정본을 넘길 때 **바꾼 것 / 그대로 둔 것(2번 항목의 추적·리드 코드)** 을 짧게 메모해 주세요. 검토 때 확인합니다.

## 5. 문구·디자인 규칙

- 언어는 한국어, 모바일 기준으로 읽힌 문장. 전문 용어보다 생활어.
- 핵심 사실은 유지: 성남 모란역 2번 출구 도보 1분, 스트렝스·컨디셔닝·하이브리드 그룹 수업 8주 주기, 1회 무료 체험, 수업 50분, 평일 저녁 18:30·19:30·20:30.
- "남은 자리 N명"은 실제 잔여석 표시가 아니라 마케팅 문구입니다(값은 서버에서 옴). 문구를 사실 확인된 잔여석처럼 단정하지 마세요.
- **첫 화면 예산**: 신청폼 제출 버튼(`#lead-btn`)은 390~480px 폭에서 top **1,000px 이내**를 유지하세요. 히어로에 요소를 더 넣거나 폼 위에 문단·패널을 늘리면 이 값을 다시 재야 합니다(브라우저 콘솔: `document.getElementById('lead-btn').getBoundingClientRect().top + scrollY`). 첫 화면에는 타이핑 없이 누를 수 있는 대안으로 `네이버 예약`(`hero_booking`)을 둡니다. **히어로·폼에 전화 문의 버튼(`tel:`)을 다시 넣지 마세요** — 2026-12-13 대표 지시로 제거한 상태입니다.
- `hidden` 속성으로 숨기는 요소는 `[hidden]{display:none!important}` 규칙을 따릅니다. `display:flex` 등이 걸린 요소(예: `.form`)를 숨길 때 이 규칙을 지우지 마세요.
- 가격·혜택·마감일 같은 숫자는 임의로 바꾸지 말고, 바꿔야 하면 무엇을 왜 바꿨는지 메모에 남기세요.
- 기존 디자인 토큰(색·타이포·버튼 클래스 `btn-main`/`btn-sub`, `breathe`/`shine` 애니메이션)을 재사용하면 톤이 유지됩니다.

## 6. 하지 말 것

- 추적 스크립트(Pixel/GA4/Clarity)나 `DOT_GAS`·`submitLead()`·`loadSpots()` 삭제, 주석 처리, "나중에 다시 넣기".
- 폼에 입력 항목 추가(시간 선택 칩, 날짜, 인원 등) 또는 필수 동의 체크 제거.
- `data-clarity-mask` 제거.
- 폼 전송을 `mailto:`, 외부 폼 서비스, 새 백엔드로 교체.
- 이미지를 base64/blob로 인라인하거나 외부 이미지 호스트로 옮기기.
- 이 저장소에 개인정보·비밀값(비밀번호, API 키, Apps Script 주소를 새로 발급한 것, 회원 명단, 내부 시트 이름) 커밋.
