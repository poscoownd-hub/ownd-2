# 로컬 실행 방법

이 문서 하나로 로컬에서 서버·두 앱·테스트 APK를 띄우고 검증한다. 계약·규칙은 `docs/CONTRACT.md`, 화면 구성은 `docs/SCREENS.md`, 진행 현황·배포는 `docs/STATUS.md`.

## 0. 요구사항

- Node.js **22.13 이상**(TypeScript 타입 스트리핑 + 내장 `node:sqlite`). `node -v`로 확인.
- 새 환경은 루트에서 `npm ci`(npm workspaces: `packages/*`, `server`, `apps/*`). 의존성을 바꿀 때는 manifest와 lock을 함께 갱신한다.
- 테스트 APK를 만들 때만: Android SDK(`ANDROID_HOME`, 기본 `/opt/homebrew/share/android-commandlinetools`), JDK 17(`JAVA_HOME`, 기본 `/opt/homebrew/opt/openjdk@17`), 에뮬레이터 또는 USB 기기.

## 1. 키 설정(.env)

루트 `.env.example`을 `.env`로 복사하고 발급받은 값만 넣는다. 이미 `.env`가 있으면 덮어쓰지 말고 새 항목만 추가한다.

- 서버·수집 CLI는 시작할 때 루트 `.env`를 읽는다(`packages/core/src/env.ts`). 셸 환경변수가 항상 우선하고, 값은 로그에 남기지 않는다.
- 두 앱 dev 스크립트는 `.env`의 `EXPO_PUBLIC_*`만 Expo에 넘긴다(`tools/local/withPublicEnv.ts`, 값 출력 없음).
- 빈 값 = 미발급/미사용. 해당 외부 호출을 하지 않는다.
- 키 원문을 채팅·문서에 올리지 않는다.

| 대상 | 변수 이름 | 발급처 |
|---|---|---|
| 공유누리(체육시설·주차장·강좌·전체 자원·상세·분류·기관) | `OWND_ESHARE_SPORTS_LIST_API_KEY`, `OWND_ESHARE_PARKING_LIST_API_KEY`, `OWND_ESHARE_SPORTS_PROGRAM_LIST_API_KEY`, `OWND_ESHARE_RESOURCE_LIST_API_KEY`, `OWND_ESHARE_RESOURCE_DETAIL_API_KEY`, `OWND_ESHARE_CLASSIFICATION_API_KEY`, `OWND_ESHARE_AGENCY_API_KEY` | https://www.eshare.go.kr/OpenApi/Info/list.do (공통 인증키를 7개에 같게 입력) |
| 연수구 체육시설업 자동 API(선택, CSV는 키 불필요) | `OWND_DATA_GO_KR_SERVICE_KEY`, `OWND_YEONSU_SPORTS_BUSINESS_API_URL` | https://www.data.go.kr/data/15065468/fileData.do |
| 카카오 지도(JavaScript SDK, 공개 키) | `EXPO_PUBLIC_KAKAO_MAPS_JAVASCRIPT_KEY` | https://developers.kakao.com/console/app → 플랫폼 키 → JavaScript 키 |
| 카카오 로컬 주소 검색(서버 전용) | `KAKAO_MAPS_REST_API_KEY` | 같은 콘솔 → REST API 키 |
| 카카오 네이티브 앱 키(현재 코드에서 안 씀) | `EXPO_PUBLIC_KAKAO_MAPS_NATIVE_APP_KEY` | 같은 콘솔 |
| Firebase(소비자 Google / 사장님 이메일·Google 넘겨받기) | `EXPO_PUBLIC_FIREBASE_*`, `FIREBASE_PROJECT_ID` | Firebase 콘솔 → 프로젝트 설정 → 웹 SDK config (무료 Spark만) |
| AWS 호출(브리지·관리 CLI) | `OWND_AWS_PROFILE`, `AWS_REGION`, `OWND_LAMBDA_FUNCTION`, `OWND_BRIDGE_PORT` | 관리 작업은 실제 STS 주체 확인. 이번 운영 갱신은 default 프로필의 ownd-admin 사용(앱 호출 전용 주체와 구분) |
| 앱이 붙을 API 주소 | `EXPO_PUBLIC_API_URL` | 로컬 기본 `http://localhost:8787/api` |
| 실제 PG(미연결) | `PG_MERCHANT_ID`, `PG_SECRET_KEY` | 비워 둔다 |

주의:
- 카카오 REST 지오코딩(`npm run places:geocode`)은 좌표 DB 저장 허용을 카카오에 확인하기 전에는 실행하지 않는다. CLI가 `--confirm-billable-calls --confirm-kakao-storage-permitted` 없이는 막는다.
- 카카오·Firebase 모두 유료 기능을 켜지 않는다.

## 2. 데이터 초기화(시드)

```bash
npm run seed                    # .data/ownd.db 초기화 + 샘플 데이터
npm run seed -- --no-activity   # 예약·후기 없이 시설·슬롯만
```

샘플 데이터(`tools/local/seed.ts`):
- 소비자 1명 `usr_minsu`(민수), 사업자 1명 `opr_futsal_a`, 시설 1곳 `fac_futsal_center_a`(서울 풋살센터 A, 공간 2개: 풋살장 A·B).
- 오늘(Asia/Seoul)부터 14일치 슬롯.
- 예약: 지난 방문 + 후기 1건, 이용 확인 대기 1건, 다가오는 확정 1건, 승인 대기 신청 1건.

시드는 서비스 함수를 실제로 호출해 만든다(변경 이력도 남음). 지표·평점을 직접 넣지 않는다. 다시 시드하면 기존 세션이 무효가 되어 앱이 로그인 화면으로 돌아간다.

## 3. 서버

```bash
npm run server     # http://localhost:8787/api (PORT로 변경)
```

| 환경변수 | 기본값 | 다른 값 |
|---|---|---|
| `OWND_BOOKING_FLOW` | `approval`(승인제) | `payment`(예전 결제 흐름, 테스트 PG) |
| `OWND_STORE` | `sqlite`(`.data/ownd.db`) | `postgres`(`DATABASE_URL` 등 주입) |
| `OWND_OBJECT_STORAGE` | `local`(`.data/objects`) | `s3`(`OWND_S3_BUCKET`) |
| `OWND_AUTH` | `dev`(시드 계정 선택 로그인) | `firebase`(실제 로그인: 소비자는 Google만, `FIREBASE_PROJECT_ID` 필요) |
| `OWND_JUDGE` / `OWND_PG` | `dev` / `dev-test` | 일반 판단기는 설정으로 선택. 홈 검색은 별도로 실제 Jev HTTP를 사용하며 `JEV_BASE_URL`·`JEV_API_KEY` 필요. 실제 PG는 미연결 |
| `OWND_DEV_CLOCK` | 로컬 config 기본 `true` | `false`면 끔. Firebase 인증 모드에서는 값과 관계없이 시계 변경 금지. 운영은 `false` |
| `OWND_DATA_DIR` | `.data` | 임시 DB 등 |
| `OWND_CORS_ORIGINS` | localhost·127.0.0.1의 8080·8081·8082 허용 | 쉼표로 추가 원점 허용 |

- `OWND_AUTH=firebase`이면 객체 저장소에 `auth/firebase-certs.json`이 있어야 한다. 없으면 로그인 확인이 503으로 막힌다(fail closed). 로컬 서버(로컬 객체 저장소)는 시작할 때와 30분마다 이 파일을 직접 받아 둔다.
- Google 로그인 흐름: `OWND_AUTH=firebase npm run server` + `npm run dev:consumer`(8081) → 공통 로그인 화면(OWND)부터 시작한다. `ownd customers`는 같은 앱의 `/home`, `ownd partners`는 같은 앱의 `/partner`로 이동한다(Android APK·웹 공통). partners는 Google 인증 후 `내 계정으로 시작` / `샘플데이터로 예시 확인하기`를 선택한다. 내 계정만 `/auth/owner/session`을 호출하며, 사장님 화면은 기존 `apps/owner` 구현을 재사용한다. 로컬 8082나 별도 앱으로 이동하지 않고 역할별 로컬 세션은 분리한다. 새 사장님은 시설이 없는 상태로 시작하며 기존/시드 시설에 자동 연결하지 않는다. 독립 실행용 `dev:owner`(8082)와 과거 웹 handoff 수신 코드는 유지한다. 웹은 Firebase 승인 도메인(`localhost` 등)으로 접속한다.
- 기존 로컬 DB는 새 서버를 처음 띄울 때 예약 상태 제약이 자동으로 넓어진다(행 보존). 처음이면 먼저 백업:
  `node -e 'require("node:sqlite").backup(new (require("node:sqlite").DatabaseSync)(".data/ownd.db"), ".data/backups/ownd.bak.db")'`

## 4. 두 앱

```bash
npm run dev:consumer   # 소비자 앱 Expo + 웹 미리보기 http://localhost:8081
npm run dev:owner      # 사장님 앱 Expo + 웹 미리보기 http://localhost:8082
```

- 웹 미리보기는 브라우저를 휴대폰 크기(375×812)로 줄여서 본다. 설계 기준은 휴대폰이다.
- 소비자 앱은 Google 로그인만 제공하므로 실제 사용은 서버 `OWND_AUTH=firebase`로 실행한다. 사장님 앱의 개발용 로그인은 서버가 dev 모드일 때만 제공한다. 시드 계정은 자동으로 Google 계정에 연결되지 않는다.
- Android 소비자 로그인은 네이티브 SDK → Google ID 토큰 → Firebase 자격 증명 → 기존 OWND 세션 순서다. 빌드 시 같은 프로젝트의 Web OAuth 클라이언트 ID를 `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`에 주입하고, Google 콘솔 Android OAuth 클라이언트에 `kr.ownd.consumer`와 실제 APK 서명 SHA-1을 등록해야 한다. 이 공개 설정은 Android OAuth 클라이언트 ID가 아니다.
- Android는 명시적 Web 클라이언트 ID를 사용하므로 Google Services 설정 파일/전용 플러그인 없이 네이티브 모듈을 autolink한다. iOS는 대상이 아니며 iOS 설정을 강제하던 Google 플러그인 항목은 제외했다. 실제 기기 로그인 검증은 별도다.
- partners는 APK·웹 모두 같은 앱의 `/partner`에서 열린다. 샘플 예시는 `opr_sample_preview` / `fac_sample_preview`로 구분한 기기 내 읽기 전용 사례다(`packages/app/src/ownerSample.ts`, `ownerSampleClient.ts`). 기존 화면·양식에 시설·코트 2개·예약·가상 결제/환불·후기·문의·검색 기록을 채우며, 분석은 그 샘플 원천을 기간/공간별로 집계한다. 운영 DB·실제 계정에는 쓰지 않고 저장/승인/답변·기기 알림은 차단한다. 샘플에서 로그아웃 후 다시 Google 로그인하고 `내 계정으로 시작`을 선택하면 실제 계정으로 돌아간다.
- Android 에뮬레이터에서 Expo 개발 빌드로 띄우려면 `npm run android:consumer` / `npm run android:owner`. API 주소는 에뮬레이터 `http://10.0.2.2:8787/api`, 실기기는 PC의 LAN IP(`EXPO_PUBLIC_API_URL`).
- iOS는 빌드·검증 대상이 아니다.

### 4-1. 승인제 예약 확인

1. 소비자 앱: 시설 상세 → 시간 선택 → "예약 신청"(앱 결제 없음, 현장 결제 안내).
2. 사장님 앱: 오늘 탭 "승인 대기 신청" 또는 예약 탭 목록 "승인 대기" 필터 → 예약 페이지에서 승인 / 거절(사유).
3. 소비자 앱 예약 탭에 확정 또는 거절 사유가 보인다.

규칙 요약: 승인 마감 = 이용 시작 + 30분(지나면 만료). 1회 대관 슬롯은 한 팀 승인 시 나머지 신청 자동 거절, 1인 가격 슬롯은 남은 정원보다 큰 신청만 자동 거절. 이용자 취소는 시작 30분 전까지, 사장님 취소는 시작 전까지. 상세는 `docs/CONTRACT.md` 4절.

예전 결제 흐름(테스트 PG)을 보려면 `OWND_BOOKING_FLOW=payment npm run server`.

### 4-2. 알림 확인

- 두 앱 상단 종 아이콘(안 읽은 수 배지) → 알림 화면. 소비자는 `/notifications`, 사장님은 탭 공통 상단 바에서 진입한다.
- 사장님: 새 신청·이용자 취소·새 문의/메시지. 소비자: 승인·거절(자동 포함)·만료·사장님 취소·문의 답변.
- 앱이 앞에 있으면 3초 동기화마다, 백그라운드면 30초마다 확인해 기기 알림을 띄운다(expo-notifications). 앱이 꺼져 있을 때의 원격 푸시(FCM)는 연결하지 않았다.

### 4-3. 지도(카카오)

- 웹 미리보기와 앱(WebView) 모두 `@ownd/ui`의 `KakaoMap` 하나로 같은 화면 코드를 쓴다.
- 카카오 콘솔 [앱] > [플랫폼 키] > [JavaScript 키] > [JavaScript SDK 도메인]에 등록된 원점에서만 열린다. 로컬용으로 `http://localhost:8081`, `http://localhost:8082`, `http://10.0.2.2:8787`이 등록되어 있다. 운영 원점은 확인 필요(`docs/STATUS.md`).
- 등록 안 된 주소에서는 "간이 지도"로 바뀌고 이유가 표시된다.

## 5. 로컬 서버에 붙는 테스트 APK

```bash
npm run server                               # 먼저 로컬 서버
node tools/local/buildTestApk.ts                 # 두 앱, 에뮬레이터(10.0.2.2) 대상, 빌드 후 설치
node tools/local/buildTestApk.ts --app owner     # 한 앱만 (owner | consumer)
node tools/local/buildTestApk.ts --target usb    # USB 실기기: adb reverse 로 휴대폰 localhost:8787 → Mac
node tools/local/buildTestApk.ts --no-install    # APK만
```

- 프로젝트 경로에 한글이 있어 네이티브 빌드가 깨질 수 있으므로, 스크립트가 소스를 `/Users/minho/build/ownd2`(영문 경로 사본)로 동기화해 거기서 빌드한다(`--build-dir`로 변경). 결과 APK는 사본의 `outputs/test-apk/`.
- `android/`는 저장소에 없다. 빌드할 때마다 사본에서 `expo prebuild --clean`으로 새로 만든다.
- release 형식 + 개발용 debug 키 서명. JS가 APK 안에 들어가므로 Metro가 떠 있어도 영향 없다.
- `EXPO_PUBLIC_ALLOW_LOCAL_HTTP_API=1`로 사설·루프백 주소 http만 허용한다(빌드 중에만 사본에 임시 매니페스트).
- **외부 배포용이 아니다.** 웹사이트 배포용 APK는 전용 서명 키 + 운영 https 주소로 따로 만든다(`docs/STATUS.md`).

### 5-1. 운영 HTTPS 연결 내부 테스트 APK(2026-10-19)

- 저장소 밖 새 ASCII 사본 `/Users/minho/build/ownd-cloud-test-20261019`에서 consumer만 Android arm64 release 형식으로 빌드했다. 루트 image/·TTF/OTF도 사본에 포함해야 한다. 원본 앱 디자인/폰트는 바꾸지 않는다.
- 이 빌드는 운영 HTTPS API를 내장하고 로컬 HTTP 허용/cleartext를 끈다. 정식 배포용 서명은 아니며 Expo 템플릿 debug 키를 쓰는 내부 검증용이다.
- 공개 Google Web 클라이언트 ID는 기존 Firebase Google 제공자 설정에서 확인해 빌드에 주입했다. 원본 .env에는 쓰지 않았고 Google OAuth 세션/URL은 저장하지 않았다.
- APK/검증 JSON: `~/.hermes/projects/OWND.project/releases/aws-refresh-20261019/`. 서명 SHA-1은 `apk-build-verification.json`. 네이티브 Google 로그인에는 해당 패키지/서명 Android OAuth 등록이 별도로 필요하다.
- 연결 폰에 자동 설치 응답이 오지 않아 보안 설정은 변경하지 않고 `Download/OWND-consumer-internal-test-105.apk`로 전달했다. 수동 설치 확인과 실제 계정 로그인은 사용자 참여 단계다. 현재 설치/로그인 성공으로 보지 않는다.

## 6. 검증

### 반복 예약 시간표 (운영 관리 함수)

- `extend-slot-calendar`는 관리 Lambda 전용이고 기본 비활성이다. 승인한 공간만 `OWND_SLOT_ROLLOVER_RULES`(JSON 배열)에 `facilityId`, `spaceId`, `startTimes`, `durationMinutes`, `priceKrw`, `pricingUnit`(`SLOT` 또는 `PER_PERSON`)으로 명시하고 `OWND_ADMIN_OPS`에 작업을 추가한다. 운영시간이 등록됐다는 이유만으로 미설정 시설의 예약을 열지 않는다.
- 각 시설 현지의 오늘부터 다음 달 말까지 누락된 미래 슬롯만 생성한다. 매일 00:05 KST에 실행하며 활성 시설·공간 및 현재 요일별 운영시간을 확인한다. 이미 있는 시간은 예약·가격·차단·닫힘 상태를 바꾸지 않는다. 공휴일은 자동으로 추정하지 않으므로 해당 시설의 임시 휴무는 기존 차단 기능으로 관리한다. 소비자 앱의 기존 14일 노출 범위는 그대로다.
- 배포 전 실제 관리 함수 ZIP·설정을 백업한다. 후보 ZIP을 비교한 후 승인된 관리 함수에만 반영한다. 먼저 `{ "op": "extend-slot-calendar", "dryRun": true }`로 대상 공간과 신규 수량을 검증하고, 첫 실행 후 공개 시설 슬롯에서 영업일·휴무일을 비교한다. `python3 tools/aws/cloudshellSchedules.py --slot-rollover-only`는 규칙 미리보기이며, 승인 후 `--apply`를 추가하면 기존 스케줄과 별도로 `ownd-dev-slot-rollover-daily`만 만든다.
- 중지하려면 새 EventBridge 규칙을 비활성화하고 필요시 관리 함수의 허용 목록에서 해당 작업을 제외한다. 이미 공개된 슬롯과 예약은 자동으로 삭제하거나 취소하지 않는다.

### 로컬 검사

```bash
npm run typecheck                 # packages/core, server, tools, packages/ui, packages/app, 두 앱
npm test                          # core + app + ui + tools/local + owner 회귀 테스트(node --test)
npm run lint -w @ownd/consumer    # expo lint
npm run lint -w @ownd/owner
```

통합 시나리오 `npm run integration`: `npm run seed -- --with-test-users`(통합 검증용 사용자 3명 추가)로 초기화하고 결제 방식 서버(`OWND_BOOKING_FLOW=payment npm run server`)를 띄운 뒤 실행한다. 데이터를 실제로 만들므로 끝나면 `npm run seed`로 기본 샘플로 되돌린다. 보고서는 `OWND_INTEGRATION_REPORT_DIR`(기본: 시스템 임시 폴더)에 남는다.

## 7. 자주 쓰는 것

- 헬스체크: `GET http://localhost:8787/api/health`
- 시드 계정 목록: `GET /api/dev/accounts`
- 동기화 버전: `GET /api/sync/version` (두 앱이 3초마다 폴링)
- 개발용 시계(`OWND_DEV_CLOCK=true`일 때만): `POST /api/dev/clock {"offsetMinutes": 1440}`, 되돌리기 `{"offsetMinutes": 0}`
- 공공 데이터 CLI: `npm run places:status`(제공자 상태·건수), `npm run sync:eshare`(기본 연수구), `npm run import:yeonsu-csv -- <CSV> --base-date YYYY-MM-DD`, `npm run sync:yeonsu-api`. 기본 대상은 로컬 DB, `--target admin-lambda`면 운영 관리 함수로 보낸다.
- 서버 종료: `pkill -f "node server/src/main.ts"`

## 8. 디렉터리

```
packages/core    계약·도메인 규칙·서비스·저장소/외부 어댑터·API 클라이언트
packages/ui      React Native UI 키트(노션 스타일, 두 앱 공용), 카카오 지도 컴포넌트
packages/app     @ownd/app 앱 공통 기반: 저장소·세션 저장·오류 처리·동기화 폴링·useApi·알림·Firebase 로그인·지도 설정·라벨
server           실행 코드만: 로컬 HTTP 서버(main.ts) + Lambda 핸들러
apps/consumer    소비자 Expo 앱
apps/owner       사장님 Expo 앱
tools/local      로컬 개발 전용: 시드, Expo 실행 래퍼, 테스트 APK, Mac↔클라우드 브리지, 로컬 검증
tools/aws        배포·운영 전용: Lambda 묶음, CloudShell 스크립트, 관리 작업·공공데이터 CLI, PostgreSQL 도구
outputs          배포 산출물(lambda-v7.1 = 현재 운영 코드, 되돌리기용)
.data            로컬 DB·객체 저장(gitignore)
```
