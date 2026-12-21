# Analytics Beacon Debugger  
<sub>2026-12-21  Jonghyun Park w/ Claude</sub>  

Adobe Analytics(Legacy AppMeasurement `/b/ss/`, AEP Web SDK `/ee/`·`/v1/collect`·`/v1/interact`)와 **GA4(`/g/collect`)** 수집 콜(beacon)을 **크롬 개발자도구(F12) 안의 패널**에서 확인하는 확장 프로그램입니다.

- 기본 상태에서 **페이지에 스크립트를 넣지 않습니다.** (예외: 사용자가 추가한 도메인의 `sendBeacon` 본문 읽기, 사용자가 켜는 "링크 지연" 옵션) 요청은 아래 경로로 읽기만 합니다.
  - `webRequest` (background.js): 호스트 권한이 있는 수집 도메인으로 요청이 **나가는 순간** body 까지 기록합니다. 요청이 일단 나가기만 하면, 직후 페이지가 이동해도 빠지지 않습니다.
  - DevTools 네트워크 API (devtools.js): 요청이 끝난 뒤 들어옵니다. 알려진 수집 경로(`/b/ss/`, `/ee/`, `/g/collect` 등)는 도메인과 상관없이 잡힙니다.
  - 페이지 스크립트 (page-hook.js): **사용자가 추가한 도메인에만** 들어갑니다. AEP Web SDK 는 클릭 콜을 `sendBeacon` + Blob 으로 보내는 경우가 있는데, 크롬이 Blob 본문을 `webRequest` 에 주지 않아 페이지에서 본문을 복사합니다. 전송 자체는 바꾸지 않습니다.
  - 여러 경로로 같은 요청(같은 URL + body)이 들어오면 1건으로 합칩니다.
- manifest 에 `key` 를 넣어 **확장 ID 를 고정**했습니다. 폴더를 옮기거나 다른 PC 에서 로드해도 ID 가 같습니다.

| 항목 | 값 |
|---|---|
| 확장 ID (고정) | `hhnfncogkpieinfgoddmieompppdgadc` |
| 권한 | `storage`, `webRequest`, `scripting` |
| 기본 감시 도메인 | `*.omtrdc.net`, `*.2o7.net`, `*.adobedc.net`, `*.google-analytics.com`, `*.analytics.google.com` |
| 추가 도메인 | 자체 수집 서버(CNAME, 서버사이드 GTM 등)는 **수집 서버 권한** 페이지에서 사용자가 추가 (`optional_host_permissions`) |

### F12를 열기 전의 기록

Chrome 102 이상에서는 확장에 수집 권한이 있는 요청의 URL과 본문을 탭별로 `chrome.storage.session`에 임시 보관합니다. 백그라운드 서비스 워커가 종료돼도 같은 브라우저 세션에서 F12를 열면 기록을 복원합니다. CSV나 XLSX 파일을 자동으로 만들지 않습니다.

- Clear(페이지 이동 시 자동 Clear 포함) 또는 탭 닫기로 해당 탭의 기록을 지웁니다. 브라우저 재시작, 확장 새로고침·업데이트·비활성화 시 모든 임시 기록이 사라집니다.
- 탭별 최대 3,000개 요청을 보관합니다. [Chrome 세션 저장 한도](https://developer.chrome.com/docs/extensions/reference/api/storage#property-session)는 확장 전체 10MB(Chrome 111 이하는 1MB)로, 공간이 부족하면 탭 구분 없이 오래된 요청부터 지웁니다. 추정 크기가 한도의 절반을 넘는 단일 요청은 실시간으로만 전달합니다.

## 설치

1. `chrome://extensions` → 우측 상단 **개발자 모드** ON
2. **압축해제된 확장 프로그램 로드** → 이 repo 의 **`extension`** 폴더 선택 (상위 폴더 아님)
3. 카드에 표시된 ID 가 위 표의 ID 와 같은지 확인

**코드가 바뀐 뒤 적용**: `chrome://extensions` 에서 카드의 새로고침(↻) → 열려 있던 개발자도구를 **닫았다가 다시 열기**.

### 자체 수집 서버 도메인 추가 (선택)

사이트가 `smetrics.example.com` 같은 자체 도메인으로 수집 콜을 보내면:

1. 패널 **설정 → 수집 서버 권한** (또는 `chrome://extensions` → 카드의 **세부정보 → 확장 프로그램 옵션**)
2. **수집 서버와 보고 있는 페이지의 도메인을 모두** 한 줄에 하나씩 입력 (둘 다 `example.com` 아래면 `*.example.com` 한 줄) → **권한 요청** → 크롬 확인 창에서 허용

크롬은 요청을 받는 도메인과 보내는 페이지 도메인에 모두 권한이 있어야 확장에 요청을 알려 줍니다. 수집 서버만 추가하면 개발자도구를 열기 전 콜은 잡히지 않습니다.

도메인을 추가한 뒤 이미 열려 있던 페이지는 **새로고침**해야 클릭 콜 본문까지 잡힙니다.

추가하지 않아도 개발자도구가 열려 있는 동안 끝난 요청은 잡힙니다. 추가하면 **개발자도구를 열기 전 콜**과 **페이지 이동 직전에 나가 끝나지 못한 콜**까지 잡힙니다. 도메인을 코드에 넣지 않으므로, 사이트마다 코드를 고칠 필요가 없습니다.

## 사용법

1. 확인할 사이트 탭에서 **F12** → 상단 탭 목록에서 **Beacon Debugger** 선택 (안 보이면 `>>` 안에 있음)
2. 페이지를 새로고침하거나 클릭하면 목록에 PV / ACT / EV 가 쌓입니다
3. 행을 클릭하면 오른쪽에 상세가 표시됩니다
   - Adobe: General / Props / eVars / Events / Products / Context Data / Other
   - GA4: General / Event Params / User Properties / Products(items) / Other

| 기능 | 방법 |
|---|---|
| 변수 필터 | 상단 입력에 `p7`, `v41`, `e96`, `prop7`, `eVar41`, `Page URL`, `ep.link_text`, `up.member_tier`, `en` 등. 그 변수가 있는 hit 만 남고, 값이 별도 컬럼으로 표시됨 |
| 검색 | 페이지명 / 링크명·이벤트명 부분 일치 |
| 도구 필터 | `AA + GA` / `AA` / `GA4` |
| 유형 필터 | PV / ACT(Adobe 링크 클릭) / EV(GA4 page_view 외 이벤트) |
| GA4 수집 끄기 | 설정 → "GA4 이벤트도 수집" 해제 (Adobe 콜만 보기) |
| 다중 선택 | Ctrl+클릭(토글), Shift+클릭(범위) |
| 값 복사 | 상세에서 값 클릭 → Ctrl+C, 또는 우클릭 → Copy Value |
| Highlight / Hide | 상세에서 우클릭. 설정에서 목록으로 편집 가능 (기본 Highlight: Event Type, Page Name, Event Name) |
| Payload 보기 | 상세 상단 버튼 → 원본 URL + body(JSON 은 보기 좋게 정렬) |
| Export CSV | 선택한 행이 2개 이상이면 선택분만, 아니면 현재 필터 결과 전체 |
| 건수 | 상단 배지. 필터 중이면 `보이는 건수 / 전체 건수`, 2개 이상 선택하면 선택 건수도 표시 |
| 일시정지 / Clear | 상단 버튼 |
| 링크 지연 (옵션, 기본 끔) | 상단 "링크 지연" 에서 100ms~3초 선택. 아래 "링크 지연 옵션" 참고 |
| 설정 | 글자 크기, 테마 6종, 페이지 이동 시 자동 Clear, OTHER 표시, GA4 수집, 수집 URL 패턴 |
| 크기 조절 | 목록 컬럼 헤더 경계, 목록/상세 경계, 상세 표 Key 칼럼 오른쪽 경계를 드래그 (자동 저장). Key 칼럼 경계를 더블클릭하면 기본 너비로 돌아감 |

### CSV 형식

`Timestamp, Event Type, Page Name, Source, Link Name, Variable, Value` (변수당 1행, UTF-8 BOM → Excel 에서 바로 열림).

- GA4 는 `Link Name` 칸에 이벤트명이 들어가고, 파라미터는 `ep.<이름>` / 사용자 속성은 `up.<이름>` 으로 표기됩니다.
- `= + - @ tab CR` 로 시작하는 값은 앞에 `'` 를 붙여 수식으로 실행되지 않게 합니다.
- 예시: [`examples/export_example.csv`](examples/export_example.csv) (example.com 가상 데이터, Adobe PV·링크 클릭 + GA4 page_view·select_item)

## 링크 지연 옵션

로그인 버튼처럼 클릭하자마자 스크립트로 다른 사이트로 넘기는 요소는, 페이지가 약 0.1초 만에 넘어가는데 클릭 콜은 그보다 늦게(예: 약 1초 뒤) 발사되기도 합니다. 그러면 콜이 **네트워크로 나가기도 전에** 페이지가 바뀌어 Network 탭(Preserve log)에도 이 패널에도 남지 않습니다. ESC 로 이동을 멈추면 잡히던 콜이 바로 이 경우입니다. 네트워크를 읽는 방식으로는 원리상 볼 수 없는 콜이라 이 옵션을 두었습니다.

- 기본은 **끔** 입니다. 켜면 이동을 그만큼 늦춰, 그 사이에 콜이 나가게 합니다. 이런 경우 **2초**를 권장하고, 300~500ms 로는 부족한 경우가 많습니다.
- 켜져 있을 때만, **개발자도구로 보고 있는 그 탭**에 넣습니다(`chrome.devtools.inspectedWindow.eval`). 페이지를 이동하면 새 페이지에 다시 넣습니다. 끄면 바로 원래대로 동작합니다.
- 크롬 Navigation API 의 `navigate` 이벤트로 **다른 페이지로 넘어가는 이동 자체**를 잡습니다. 그래서 `<a href>` 클릭뿐 아니라 스크립트 이동(`location.href = …`)도 늦춥니다. 같은 페이지 안 이동(SPA·`#`), 뒤로/앞으로, 폼 POST 전송, 다운로드는 건드리지 않습니다.
- 지연이 걸릴 때마다 Console 에 `[Beacon Debugger] 링크 지연 Nms → URL` 이 남습니다.
- ⚠ 켜면 실제 사용자 환경보다 콜이 잘 잡혀 보입니다. **"실제로 유실되는 콜인지"를 검증할 때는 끄고** 보세요.

## 수집 규칙

- **Legacy AA**: URL 쿼리와 POST form body 를 합쳐서 읽습니다(POST 로 보내는 사이트 대응). `v1→eVar1`, `c3→prop3`, `l2→List Var 2`, `c.`~`.c` 는 Context Data 로 변환합니다. `pe=lnk_*` 이면 ACT 입니다.
- **AEP Web SDK**: `events[].xdm._experience.analytics`(customDimensions, `event1to100…`), `data.__adobe.analytics`, `commerce`·`productListItems` 를 읽습니다. Report Suites 는 `meta.configOverrides` 와 `reportSuiteIds` 에서 가져옵니다. AA 데이터가 하나도 없는 콜(identity sync, Target 전용 등)은 제외합니다.
- **GA4**: URL 쿼리 = 요청 공통 파라미터, POST body 의 **줄 하나 = 이벤트 하나**(배치 전송)로 나눠 각각 1건으로 보여줍니다. 이벤트 줄의 값이 공통 값보다 우선합니다. `en=page_view` 는 PV, 나머지는 EV 입니다. `ep.*`/`epn.*` → Event Params, `up.*`/`upn.*` → User Properties, `pr1…` → Products 로 풉니다.
- **중복 제거**: 1초 안에 같은 (엔드포인트 + 측정 ID + 유형 + 페이지명 + 링크·이벤트명 + 이벤트) 가 다시 오면 1건으로 칩니다(dual-fire). GA4 는 측정 ID 가 다르면 별개 hit 로 남깁니다.
- 최대 3,000건을 보관하고, 넘으면 오래된 것부터 버립니다.
- 목록은 도착 순서가 아니라 **요청 시각 순서**입니다 (늦게 끝난 클릭 콜도 제자리에 들어감).

## 파일

| 경로 | 역할 |
|---|---|
| `extension/manifest.json` | MV3, `devtools_page`, `options_page`, background, 고정 `key` |
| `extension/background.js` | `webRequest` 로 수집 요청을 보내는 순간 기록 → 탭별 보관 → DevTools 로 전달 |
| `extension/page-hook.js` / `page-relay.js` | 추가한 도메인의 페이지에서 `sendBeacon` Blob 본문 복사 → background 로 전달 |
| `extension/devtools.js` | DevTools 가 열려 있는 동안 수집 요청을 모아 두고 패널에 전달. 링크 지연 주입 |
| `extension/parser.js` | 요청 → hit 변환(Adobe / GA4), CSV 생성 (순수 함수) |
| `extension/panel.html` / `panel.css` / `panel.js` | 패널 UI |
| `extension/options.html` / `options.js` | 자체 수집 서버 도메인 권한 추가·제거 |
| `spec/parser.spec.js` | 파서 테스트 — `node spec/parser.spec.js` (외부 패키지 없음) |
| `examples/export_example.csv` | Export CSV 예시 (가상 데이터) |

## 트러블슈팅

- **"매니페스트 파일이 없거나 읽을 수 없습니다"**: repo 루트를 선택한 경우입니다. `manifest.json` 이 바로 들어 있는 **`extension`** 폴더를 선택하세요.
- **패널 탭이 안 보임**: 확장을 로드한 뒤 이미 열려 있던 개발자도구는 닫았다가 다시 열어야 합니다.
- **아무것도 안 잡힘**: ① 일시정지 상태인지 ② 개발자도구를 연 뒤 새로고침했는지 ③ GA4 라면 설정의 "GA4 이벤트도 수집" 이 켜져 있는지 ④ 수집 경로가 표준과 다르면 설정의 수집 URL 패턴에 추가했는지 확인
- **개발자도구를 열기 전 콜 / 이동 직전 콜만 빠짐**: 위 "자체 수집 서버 도메인 추가" 대로 수집 서버와 페이지 도메인이 모두 추가돼 있는지 확인하세요.
- **페이지 이동을 일으키는 클릭 콜만 안 잡힘** (ESC 로 이동을 멈추면 잡힘): 콜이 나가기도 전에 페이지가 넘어가는 경우입니다. 상단 **링크 지연을 2초**로 켜고 다시 클릭하세요. 확인이 끝나면 다시 끄세요.

## 버전 이력

| 버전 | 내용 |
|---|---|
| v1.2 | 추가한 도메인에서 `sendBeacon` Blob 본문 수집(개발자도구를 열기 전 클릭 콜), 도메인 권한 요청이 항상 거부되던 오류 수정, 페이지 도메인도 추가하도록 안내 수정 |
| v1.1 | 서비스 워커 재시작 후 탭별 비콘 복원, 재연결 중복 방지, Clear와 탭 종료 시 세션 기록 삭제 |
| v1.0 | 첫 공개 버전 — DevTools 패널(ID 고정, 목록·상세·필터·CSV·설정·테마), `webRequest` 수집(요청 시각 순 정렬), 링크 지연 옵션(Navigation API), **GA4 수집**(배치 분리·Event Params·User Properties·items), 자체 수집 서버 도메인 권한 페이지 |
