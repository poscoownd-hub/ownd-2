# OWND 진행 현황 · 결정 사항 · 배포 · 남은 일

기준일 2026-10-19. 승인한 AWS refresh를 실제 적용했다. 서버 3종과 DB 008~013·Jev 통신을 검증했으며, 휴대폰 실계정 왕복은 설치 단계 대기다. 로컬 실행은 `docs/RUNNING.md`, 규칙은 `docs/CONTRACT.md`, 화면은 `docs/SCREENS.md`.

## 2026-12-13 예약 시간표 자동 연장 — AWS 운영 반영·API 검증 완료

- 원인: 슬롯은 사장님이 지정한 기간에만 생성돼, 포스코고 체력단련실의 마지막 슬롯(11/13) 이후 12월 예약 가능 날짜가 0이었다. 앱 날짜 계산(연말→연초 포함)은 정상.
- 관리 작업 `extend-slot-calendar` 추가: 등록한 공간만(`OWND_SLOT_ROLLOVER_RULES`) 시설 현지 오늘~다음 달 말의 빈 미래 슬롯을 현재 운영시간·휴무 요일 기준으로 생성. 기존 슬롯·예약·가격·차단은 변경하지 않고 중복 생성하지 않는다. 지난 슬롯은 PAST로 신규 예약이 막히며 기록은 남는다(사장님 시간표·확정 예약 조회 유지).
- 운영: `ownd-dev-admin`만 갱신(원본 ZIP에서 JS 3개만 교체), 환경변수에 작업·규칙 추가, EventBridge `ownd-dev-slot-rollover-daily`(매일 00:05 KST) 신규. api/mobile·DB 스키마·APK 변경 없음.
- 첫 실행: 포스코고 체력단련실 12/14~1/31 평일 08~20시 60분 1인 4,000원 455개. 재실행 0개. 공개 API에서 12/14·12/25·12/31·1/1 각 13개 AVAILABLE, 주말 0개, 11/13 13개 PAST 확인. 공휴일 자동 휴무 없음(필요시 슬롯 차단).
- 검증: 전체 테스트 279/279, typecheck, 양앱 lint, 배포 ZIP 회귀 3/3. 복구: `~/.hermes/projects/OWND.project/releases/slot-rollover-20261213/ROLLBACK.txt`. 커밋/푸시 없음.

## 2026-10-25 휴무일 예약 차단 — AWS 운영 반영·API 검증 완료

- 원인: 휴무 검사는 슬롯 생성에만 있어, 생성 후 휴무로 변경한 요일의 기존 슬롯이 AVAILABLE로 남았다.
- 공통 슬롯 조회와 예약·일정 변경 재검사, 승인 직전 검사에 시설 현지 요일의 현재 휴무 설정을 반영했다. 앱 UI·DB 스키마·저장된 슬롯·확정 예약은 변경하지 않는다. 정상 영업일 및 휴무 해제 시 기존 동작을 보존한다.
- 검증: 재현 테스트 실패 확인 후 수정, 회귀 5개·전체 276/276·전체 typecheck·양앱 lint·diff-check 통과. 각 운영 함수 원본 ZIP에서 관련 JS 3개만 교체한 최소 패키지로도 회귀 5/5씩 통과(격리 SQLite). 그 외 파일·의존성은 바이트 단위 보존.
- 사용자 승인 후 `ownd-dev-api` 및 `ownd-dev-mobile-api` 배포 완료. 두 함수 Active/Successful·배포 해시 일치·운영 ZIP 재다운로드 일치를 확인했다. 환경변수·VPC·역할·런타임·핸들러 등 설정은 전후 동일. DB·권한·APK 변경 및 커밋/푸시 없음.
- 운영 검증: 공개/비공개 health 200, 시설 목록 200. 활성 시설 3곳의 향후 14일 내 휴무 날짜 4건에 남아 있는 슬롯 20개 전부 CLOSED·remainingCapacity=0·AVAILABLE=0. 이 중 일요일(10/25·11/1) 슬롯은 8개, 예약 가능 0개. 실제 휴대폰 화면/계정 신청은 미실시.
- 원본 ZIP·최소 배포 ZIP·검증 결과·복구 안내: `/Users/minho/.hermes/projects/OWND.project/releases/holiday-fix-20261025/`. 초기 일반 빌드 ZIP은 무관한 의존성 차이가 있어 배포하지 않았다.

## 2026-10-25 검색 장소 예약 UI — 0.2.1 배포 완료

- 작업 소스: GitHub `poscoownd-hub/ownd-2`의 `87171e1`을 `/Users/minho/Desktop/ownd.임시/ownd-2`에 별도 clone. AWS 복구 패키지는 사용하지 않음.
- 홈 카카오/공공시설 상세와 독립 외부시설 FACILITY 상세를 `PlaceBookingPreview`로 연결. 기존 시설 상세와 같은 공통 UI 키트·날짜 스트립·하단 고정 신청 바 사용. 다음 날부터 14일·예시 1시간 시간표·체험 인원 1~30명 → 신청 확인 → 체험 완료.
- 실제 빈자리/가격/후기는 연결하지 않는다. 예시 시간표와 체험 상태를 명시하고 예약·결제·승인 API 및 예약 내역 저장 없음. 기존 OWND 연결 시설의 실예약 화면, 홈 디자인, 주차장/강좌 안내, 공식 예약 경로는 유지.
- 검증: 전체 테스트 261/261, 전체 typecheck, 소비자/사장님 lint, diff-check 통과. 격리 브라우저 fixture로 홈 검색→카카오/공공 상세→선택→확인→완료, 날짜 변경/재진입 초기화, `/places` 목록→외부 상세 경로, 375×812·390×844 확인. 검증 중 예약/결제 요청 0. Android Hermes 번들 export 성공.
- 10/25 사용자 피드백 반영: 기존 안내 본문을 예약 UI 아래에 통째로 덧붙이던 구성을 제거했다. 이름·주소·분류·출처·후기는 한 번만 표시하고, 지도·전화·기관 이용조건·공식 예약 경로 등 고유 정보는 상단 `시설 이용 안내` 접기 안에 통합했다. 확인/완료 화면은 일정·이용료를 하단에 다시 반복하지 않는다. 전체 테스트 267/267·typecheck·양앱 lint 통과. 화면의 시각 확인은 사용자가 맡는다.
- 10/25 범위 정정(최신 지시): 공공시설을 예약 체험 대상으로 확대한 것은 취소했다. 공유누리/기관 자료는 기존 이용안내·공식 사이트 연결로 복원하고, 카카오 공공 장소도 날짜·시간·신청 UI를 표시하지 않는다. 예약 UI는 카카오 민간 및 민간 체육시설업 FACILITY에만 적용한다. 공식 시설 URL이 있으면 channel 유무와 무관하게 버튼을 표시하며, URL이 없는 카카오 공공 장소에 임의 기관 링크를 만들지 않는다. 전체 테스트 271/271·typecheck·양앱 lint 통과. 이후 공공/민간 정책이 앞선 넓은 적용 기록보다 우선한다.
- 공개 배포: 버전 0.2.1/versionCode 2, SHA-256 `77b270c03e86053eda88fbd7a820dd45987e7cca01888b0279471448bbdae35e`. S3 다운로드 APK·페이지를 갱신하고 실제 공개 링크 재다운로드 해시·객체 VersionId 일치 확인. 기존 서명 유지, 페이지 no-cache·APK 링크 `ownd.apk?v=2`, 익명 버킷 목록 403 유지. 서버 Lambda·DB·AWS 권한은 변경하지 않음.
- 휴대폰에는 앞서 확인용 동일 기능 빌드(versionCode 1)가 설치되어 있으며, 이번 공개 versionCode 2를 다시 설치하지는 않았다. Git 커밋/푸시 없음. 복구용 이전 APK/페이지·S3 VersionId·ROLLBACK.txt와 검증 JSON은 저장소 밖 `releases/public-release-20261025/`에 보관.

## 1. 한눈에 보기

### 파트너 샘플 예시(기기 내, 운영 데이터와 별도)

- 공통 로그인에서 partners → Google 인증 → `내 계정으로 시작` 또는 `샘플데이터로 예시 확인하기` 선택.
- 기존 사장님 화면·양식을 재사용한다. 샘플 시설 1곳·코트 2개, 과거/예정 예약·가상 결제/환불·후기·문의·알림·검색 원천을 채우며 기간/공간별 분석과 전후 비교도 같은 기록에서 집계한다. 실제 결제·운영 매출·AI 판단으로 표시하지 않는다.
- 샘플은 기기 내 읽기 전용(`opr_sample_preview`). 운영 DB·본인 계정·AWS 권한 변경 없음. 저장·예약 승인·답변은 거절하고 기기 알림은 발생시키지 않는다.

### 2026-10-20 운영 콘텐츠 정리(승인)

- 운영 피드의 검사용/예전 시드 후기 15개(판단 120·좋아요 1·댓글 4 포함)를 삭제했고, 시설 15개(통합검증 9 + 10/4 서울 시드 6)는 모두 SUSPENDED 처리했다. 예약·결제 기록은 보존한다. 공개 시설 목록은 0개.
- 로컬 게시판 샘플 4개(제목·본문·분류·사진 그대로)를 운영에 추가했다. 작성자는 표시용 계정 민수·서연·지훈(usr_sample_*). '테스트' 글은 제외했다.
- 커뮤니티 사진 권한: 역할 `ownd-dev-api-runtime` 인라인 정책과 S3 엔드포인트 정책의 Get/Put 목록에 `uploads/community-photos/*`를 추가했다. 삭제 권한·공개 버킷은 없다.
- 샘플 후기 3개: 샘플 시설 `OWND 샘플 피트니스`(인천 연수구, 샘플 사장님 opr_sample_owner, 지난 날짜 슬롯만 있어 예약 불가)에 민수·서연·지훈이 지난 1~3일 이용 후 작성(예약→승인→이용 완료→후기 서비스 흐름, 관리 작업 `seed-review-samples`).
- 관리 함수만 갱신했고 api/mobile/APK는 그대로다. 복구: admin 코드 버전 4, 삭제 백업 `remove-restore-backup.json`(`remove-test-content` restore), 이전 정책 `iam-before.json`/`endpoint-before.json`. 모두 ~/.hermes/projects/OWND.project/releases/content-cleanup-20261020/에 있다.

### 2026-10-19 승인한 운영 refresh

- admin/api/mobile 3개 함수를 새 ZIP으로 갱신하고 AWS 코드 해시·Active/Successful을 재조회했다. 인증서 갱신·주소 검색 함수와 스케줄은 유지했다.
- VPC/연결 서브넷 2개에 dual-stack과 egress-only IPv6를 구성했다. IPv4 라우트·SG 인바운드·기존 환경을 보존했고 RDS는 계속 비공개다. NAT/EC2/새 Lambda는 만들지 않았다.
- 로컬 .env의 Jev 설정만 기존 운영 환경에 병합했다(원문 출력/파일 저장 없음). 실제 관리 Lambda에서 고정 후보 1개로 Jev 응답을 확인하고 임시 진단 권한을 다시 껐다.
- 실제 RDS에 008~013 적용 후 상태를 재확인했다. 운영 초기화·레코드/S3 자료 삭제는 하지 않았다.
- 운영 HTTPS 13개 예상 응답, 위조 RS256 서명 401, private health 200와 admin 이벤트 거절을 확인했다. 실제 계정의 서비스 CRUD는 아직 검증하지 않았다.
- 커뮤니티 사진용 uploads/community-photos/가 기존 IAM/runtime S3 Gateway 정책에 없어 Get/Put implicitDeny를 확인했다. 두 정책에 접두사 하나만 추가하는 안을 준비했으며 별도 승인 전에는 변경하지 않는다. 사진 기능은 이 권한 보완과 실제 업로드 검증이 남았다.
- arm64 소비자 내부 테스트 APK를 빌드했다(HTTPS, cleartext 꺼짐, 서버 비밀값 미포함 검사). 휴대폰 ADB 자동 설치가 응답 대기로 두 번 중단돼 추가 강제 시도 없이 Download/OWND-consumer-internal-test-105.apk로 전달하고 SHA-256을 확인했다. 설치/로그인은 미완료.
- 증거/실운영 이전 ZIP/적용 전 코드 버전/네트워크 전후/현재 후보: ~/.hermes/projects/OWND.project/releases/aws-review-20261019/ 및 aws-refresh-20261019/. 이전 코드 버전은 admin=3, api=2, mobile=2.

### 2026-10-18 배포 전 로컬 검증(이전 기록)

- Lambda 공통 모듈 누락을 수정했고 ZIP 3종을 새로 빌드했다. 압축 해제한 코드를 Node.js 24.22.0 + 격리 SQLite로 실행해 private/public health 200, 무인증 보호 경로 401, admin status 성공을 확인했다. 실제 RDS/S3 연결을 검증한 것은 아니다.
- SVG override 충돌과 lock 불일치를 정리했다. reanimated/worklets는 Expo SDK 57 권장 버전(4.5.1/0.10.1)으로 맞췄다. 격리 폴더의 `npm ci --ignore-scripts` 실제 설치, Linux arm64 `npm ci --dry-run --ignore-scripts` 의존성 해석이 통과했다. Linux 실행·네이티브 설치 스크립트 실행 검증은 아니다.
- 기본 테스트에 packages/app을 포함했다. 최종 전체 테스트는 Node 24.22.0과 Node 26.7.0에서 각각 **209/209** 통과했다. typecheck·두 앱 lint·공통 앱 lint도 통과했다.
- 소비자/사장님 Android·웹 번들 4종이 생성됐다. 소스맵에서 소비자 Android에만 네이티브 Google 어댑터/SDK가 들어가고 웹에는 빠지는 것을 확인했다. APK 설치/실계정 인증 검증은 별도다.
- 중간 전체 테스트에서는 공개 핸들러 통합 테스트가 502로 두 차례 실패했다. 단독 실행 및 최종 두 런타임 전체 실행은 통과했지만 원인은 확정하지 못했다. 진단용 로그 코드는 제거했으며 해당 서버 기능을 추측으로 수정하지 않았다.
- 파일 삭제·홈 디자인 수정·AWS 조회/변경·DB 운영 반영·커밋은 하지 않았다. Android OAuth 설정/실기기, 운영 Jev 통신 경로, 운영 웹 partners 주소 확인이 남았다.

| 구분 | 상태 |
|---|---|
| 로컬 코드 | 승인제·알림·홈 검색·채팅/커뮤니티·학교 문의·운동일지(008~013). 서버 운영 반영 완료, 실제 계정·기기 왕복 대기 |
| 운영(AWS) | 2026-10-19 admin/api/mobile refresh, DB 008~013 적용. 실 Jev·공개/비공개 API·인증 거절 검증 완료 |
| 배포 방식 | 로컬에서 모두 끝낸 뒤 사장님(소유자) 승인을 받아 한 번에 배포 |
| 다음 단계 | 휴대폰 설치·실계정 왕복 → 정식 서명/웹사이트 APK 및 기존 배포 뒤 작업 |

## 2. 결정 사항

| 항목 | 결정 |
|---|---|
| 예약 방식 | **승인제**(기본, `OWND_BOOKING_FLOW` 미설정 = approval). 이용자 신청(REQUESTED, 슬롯 점유 없음, 같은 시간 여러 팀 신청 가능) → 사장님 승인 CONFIRMED / 거절 REJECTED(사유가 이용자에게 보임). 이용 시작 + 30분까지 미승인이면 EXPIRED |
| 자동 마감 | 1회 대관(SLOT 가격): 한 팀 승인 시 같은 시간 나머지 신청 자동 거절. 1인 가격: 남은 정원보다 큰 신청만 자동 거절 |
| 취소 | 이용자: 시작 30분 전까지(환불 0, 앱 결제 없음). 사장님: 시작 전까지 |
| 결제·노쇼 | 앱은 돈을 받지 않는다. 결제·노쇼 처리는 사장님이 현장에서 정한다 |
| 앱 결제 | 결제 방식 코드(`OWND_BOOKING_FLOW=payment`, 테스트 PG)는 남겨 둔다. 실제 PG(토스)는 연결하지 않음 — 1차 출시와 사용자 반응을 본 뒤 다시 검토 |
| 알림 | 서버 알림함 + 앱이 켜져 있을 때 기기 알림. 원격 푸시(FCM)는 미연결(선택 과제) |
| 지도 | 카카오 JavaScript 지도를 WebView로(앱 나머지는 네이티브) |
| 공공 데이터 | 운영 반영 범위는 **연수구만**. 연수구 체육시설업 542건은 이미 운영에 있음 |
| 앱 배포 | Play 스토어가 아니라 **자체 웹사이트에서 APK 배포**. 서명 키는 사장님이 직접 생성(`tools/local/createReleaseKeystore.sh`, 10/20 생성·저장소 밖 보관, 별칭 ownd-release, SHA-1 BB:9B:…:87:A2, 비밀번호는 키체인 `ownd-release-keystore`). iOS 빌드는 하지 않음 |
| 운영 테스트 데이터 | 테스트 시설 `fac_2aa554115fa74dccbcfa`는 비활성화. 결제 `pay_f761b2f7b70d45a39cd0`·예약 `bkg_873137f56c1e456490af` 기록은 보존 |
| AWS 비용 | 무료 계정 플랜(크레딧) 범위에서만. 유료 플랜 전환·NAT·공개 RDS·새 상시 자원은 하지 않음. 필요해지면 월 예상 비용을 먼저 제시하고 결정 |
| 채팅·커뮤니티 저장소 | **별도 AWS 저장소를 만들지 않는다**(10/18). 글·댓글·좋아요·대화방·메시지·읽음 시각은 기존 RDS PostgreSQL(011)에 둔다. 사용자는 Firebase Google 계정에 연결된 OWND `userId`. 실시간 연결(WebSocket·DynamoDB) 없이 기존 동기화 폴링(3초)으로 반영. 사진 첨부를 넣을 때만 기존 S3 버킷에 접두사를 더한다. 사용 행동 이벤트(analytics_events)는 검색·예약 퍼널만 — 채팅·커뮤니티는 행 자체가 기록 |
| Jev | 홈 검색은 실제 Jev(typesafe.ai) 직접 점수로 재정렬(코드 가중치·조건 게이트·보정 점수 없음, 10/17). 같은 요청에서 데이터 축적 구조(대화→턴→조건→실행→장소 후보→공급 요약→이벤트)에 기록(v10). 그 밖의 judge 설정(`OWND_JUDGE`)은 개발용 규칙 판단기 그대로 |

## 3. 완료된 것

| 항목 | 내용 |
|---|---|
| 승인제 예약(서버) | REQUESTED·REJECTED 상태, 승인·거절·자동 마감·만료·취소 규칙, 사장님 시간표 신청 순서, 오늘 탭 승인 대기 수 |
| 승인제 예약(두 앱) | 소비자 "예약 신청"·승인 대기/거절/만료 안내·현장 결제 표시. 사장님 승인 대기 필터·신청 순서·승인/거절(사유). Android 테스트 APK로 신청 → 승인 → CONFIRMED 왕복 확인 |
| 알림(v9) | `notifications` 테이블(예약·문의 변경과 같은 트랜잭션), 알림 API 4개, 두 앱 종 아이콘·배지·알림 화면, expo-notifications 기기 알림(앞 3초 / 백그라운드 30초) |
| 앱 공통 기반 | `packages/app`(@ownd/app)으로 저장소·세션·오류·동기화·useApi·알림·Firebase 로그인·지도 설정·라벨을 한 곳에 모음 |
| DB 변경 | `008_booking_approval.sql`(+ rollback, 해시 고정), `009_notifications.sql`(추가형), `010_place_search.sql`(추가형, + 검토형 rollback `d5500d57…7f83`). 로컬 SQLite는 자동 확장 |
| 홈 검색 기록(v10) | `POST /api/search/home`(`services/homeSearch.ts`): Jev 직접 재정렬 결과·속도는 그대로, 같은 요청에서 `search_kind=PLACE` 실행·`search_place_candidates`·`place_supply_snapshots`·조건 기록. 앱 노출(`useScrollImpressions`)·상세·예약 출처 연결. 지역 수요·구간 집계는 SLOT만 집계. 발화 분류는 존재·세부 질문을 한 요청으로(왕복 1번). 로컬 DB(`.data/ownd.db`)는 확장 전 백업 `.data/backups/ownd.before-place-search-202610171354.db` |
| 채팅·커뮤니티(v11, 로컬) | 게시판(분류·글쓰기·더 보기·좋아요·댓글·내 댓글/글 삭제), 게시글 작성자와 1:1 채팅(같은 두 사람은 같은 방), 안 읽은 메시지 표시(`chat_reads`, 읽음 처리는 동기화 버전을 올리지 않음). SQLite·PGlite(운영 저장소 구현)로 011 재적용·서비스 확인. 서버 반영 완료, 실제 계정 왕복 대기 |
| 공유누리 | 400 원인 = POST + JSON 본문만 받음. 어댑터 코드 운영 반영. 이전 로컬 실호출로 연수구 체육시설 29·주차 3·강좌 59건 확인(DB 저장 안 함). 10/20 연수구 운영 가져오기 완료(관리 Lambda external-import): 운영 공유누리 41건(체육 21·주차 3·강좌 4·자원 13 추가, 19 갱신). 다시 받으려면 5-3 명령을 다시 실행 |
| 테스트 APK | `node tools/local/buildTestApk.ts` — 로컬 서버에 붙는 독립 실행 APK(영문 경로 사본에서 빌드) |
| 지도 | 웹 미리보기·APK 모두 실제 카카오 지도(`KakaoMap` 하나) |
| 이전 단계(운영에 있음) | 대화형 검색·지표·소셜·외부 자원(003~005), 일정 변경·문의·1인 과금(006), 정원 공유(007), Firebase 이메일 로그인, 모바일 HTTPS API |

## 4. 운영 AWS 자원(현재 사실)

| 항목 | 값 |
|---|---|
| 계정 / 리전 | `309487860458` / `ap-northeast-2`(서울). 무료 계정 플랜 |
| HTTP API(API Gateway) | `h0vd7wx04b` — `https://h0vd7wx04b.execute-api.ap-northeast-2.amazonaws.com/api`. 라우트 `ANY /api/{proxy+}`, `GET /media/{proxy+}`, `GET /api/owner/geo/address` |
| `ownd-dev-mobile-api` | 앱용 공개 HTTPS 진입(`server/src/publicHttpApi.handler`), Firebase 인증, 비공개 VPC |
| `ownd-dev-api` | 비공개 API(`server/src/lambda.handler`), Mac 브리지(`npm run server:cloud`)가 IAM 서명으로 호출 |
| `ownd-dev-admin` | 관리 작업 전용(`server/src/adminLambda.handler`): status·마이그레이션·외부 가져오기. `OWND_ADMIN_OPS` 허용 목록, `apply-reviewed-migration`은 적용 순간에만 켬 |
| `ownd-dev-firebase-certs` | Firebase 공개 인증서 갱신(VPC 밖) → S3 `auth/firebase-certs.json` |
| `ownd-dev-address-lookup` | 카카오 REST 주소 검색(VPC 밖). 이번 배포와 무관 |
| RDS | `ownd-dev-postgres`, PostgreSQL 18.3, 비공개 VPC(NAT 없음, Lambda IPv6 egress 별도). 마이그레이션 003~013 적용 |
| S3 | `ownd-dev-assets-309487860458-apne2`(비공개, SSE-S3, `search-raw/` 30일 만료) |
| Firebase | 프로젝트 `ownd-ceb12`(이메일/비밀번호 로그인, 무료 Spark) |
| 런타임 | Node.js 24, arm64 |
| 운영 코드 | admin/api/mobile는 2026-10-19 refresh. 다른 두 함수는 이전 코드 유지. 정확한 변경 직전 ZIP은 저장소 밖 aws-review-20261019/baseline/에 보존 |

## 5. 배포 절차(현재 코드: 008~013)

`tools/aws/cloudshellDeployV8.py`는 기존 파일명만 유지한다. 현재는 ZIP 3종의 `SHA256SUMS`를 검사하고 008 다음에 009~013을 적용/확인한 뒤 api/mobile을 갱신한다. 기본 실행은 로컬 검사만 하며 AWS를 호출하지 않는다. 실제 적용은 별도 사용자 승인 후에만 한다.

### 5-1. 준비(로컬)
1. 새 환경/격리 복사본의 `npm ci`, `npm test`, `npm run typecheck`, 두 앱 lint를 확인한다. 작업 중인 저장소에서 `npm ci`를 실행하면 node_modules를 재구성하므로 주의한다.
2. 새 폴더에 빌드한다(`outputs/lambda-v7.1/` 복구본은 덮어쓰지 않음):
   ```bash
   npm run build:lambda -- outputs/lambda-v13/ownd-api.zip
   OWND_LAMBDA_ADMIN=1 npm run build:lambda -- outputs/lambda-v13/ownd-admin.zip
   OWND_LAMBDA_PUBLIC_HTTP=1 npm run build:lambda -- outputs/lambda-v13/ownd-mobile.zip
   (cd outputs/lambda-v13 && shasum -a 256 ownd-api.zip ownd-admin.zip ownd-mobile.zip > SHA256SUMS)
   python3 -B tools/aws/cloudshellDeployV8.py --folder outputs/lambda-v13
   ```
   SHA256SUMS에는 경로 없이 위 ZIP 이름 3개만 넣는다. 관리 ZIP에는 현재 마이그레이션/rollback SQL 16개, api/mobile에는 SQL·관리 handler·`.env`·DB가 없어야 한다. 인증서 갱신 모듈은 main의 정적 의존성이라 모든 ZIP에 포함하지만 운영 API가 직접 인증서를 갱신하지는 않는다.
3. 출력된 `artifactsSha256`(SHA256SUMS 파일 자체의 해시)을 검토 결과와 함께 보관한다. ZIP 빌드뿐 아니라 압축 해제 후 Node.js 24에서 실제 기동/health를 확인한다.
4. api·mobile 모두 `JEV_BASE_URL`·`JEV_API_KEY`가 필요하다. 2026-10-19에는 IPv6 egress를 구성하고 실제 Jev 응답을 확인했다. 향후 설정·공급자 변경 시 재검증하며, 이 결과를 IPv4 전용 외부 API의 접속 성공으로 일반화하지 않는다. 네트워크 변경은 별도 승인 대상이다.

### 5-2. 적용(사장님 승인 후)

설정 비밀값을 파일/명령 인수에 넣지 않기 위해 `input_json` 설정 갱신은 boto3 SDK의 표준입력을 쓴다. 해당 Python에 `boto3[crt]`가 필요하다(aws login의 login_session 지원 포함). 이 Mac은 저장소 밖 가상환경을 사용했고 `OWND_AWS_SDK_PYTHON`으로 지정했다. 재현 시 Python 3.10+ 가상환경에 설치한 뒤 이 변수를 해당 python 경로로 지정하고 STS를 먼저 확인한다. Mac CLI에서 file:///dev/stdin은 JSON으로 확장되지 않는 경우가 있어 원문 argv/임시 파일로 우회하지 않는다.
1. `aws login`(계정 309487860458, 서울) → `aws sts get-caller-identity`.
2. 원격 읽기 전용 사전 확인:
   `python3 -B tools/aws/cloudshellDeployV8.py --folder outputs/lambda-v13 --preflight --artifacts-sha <검토한 artifactsSha256>`
   세 함수 상태·handler·VPC·역할·Firebase 모드·승인제·api/mobile Jev 설정·테스트 PG 비활성화를 검사한다. 환경변수 값은 출력하지 않는다.
3. 실제 적용은 같은 옵션에 `--apply --reviewed-sha 20053ab966127d73666e8c55bc9e5ca7cca80fc4695d4fe3be78deb0eee37116`을 지정한다. **이번 로컬 작업에서는 실행하지 않았다.** 순서:
   1. admin·api·mobile 현재 코드 버전 발행 및 복구 번호 보관
   2. admin 코드 갱신 → status(점유 규칙 `v7-shared`)
   3. 미적용 008 검토형 적용: 권한을 잠깐 켜고 `finally`에서 다시 끈다
   4. 미적용 009 알림 → 010 장소 검색 → 011 채팅/커뮤니티 → 012 학교 문의 → 013 운동일지 순서로 추가형 적용·매번 status 확인
   5. 승인 상태·공유 점유·장소 검색 스키마·검토형 권한 비활성화 확인 후 api/mobile 코드 갱신(환경변수·VPC·역할 보존)

   중간 실패 시 중단하고 자동 재시도하지 않는다. DB를 먼저 확장하고 앱 코드를 나중에 갱신한다.
4. 확인(로그인 없이):
   ```bash
   curl -s https://h0vd7wx04b.execute-api.ap-northeast-2.amazonaws.com/api/health
   curl -s https://h0vd7wx04b.execute-api.ap-northeast-2.amazonaws.com/api/public/config | grep -o '"booking":{[^}]*}'   # {"flow":"approval"}
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://h0vd7wx04b.execute-api.ap-northeast-2.amazonaws.com/api/owner/bookings/x/approve   # 401
   curl -s -o /dev/null -w '%{http_code}\n' https://h0vd7wx04b.execute-api.ap-northeast-2.amazonaws.com/api/me/notifications                 # 401
   ```
5. 실제 Google 계정으로 검색·신청 → 사장님 승인 → 알림 및 커뮤니티/채팅·학교 문의·운동일지 왕복을 운영용 APK로 확인한다.

호환성: 예전 APK(결제 화면 버전)는 새 서버에서 신청 후 결제 화면으로 넘어가 오류가 날 수 있다. 외부 사용자가 있으면 새 APK와 같이 내보낸다.

### 5-3. 배포 뒤 작업
- **공유누리 연수구 반영**(키는 Mac `.env`에만):
  `OWND_ADMIN_AWS_PROFILE=<관리 프로필> OWND_ADMIN_LAMBDA_FUNCTION=ownd-dev-admin npm run sync:eshare -- --target admin-lambda`
  (기본 지역 연수구. 추가·갱신만 하고 기존 항목을 지우지 않는다. 관리 함수 `OWND_ADMIN_OPS`에 `external-import`가 있어야 함)
- **테스트 시설 비활성화**: `fac_2aa554115fa74dccbcfa`. 결제·예약 기록은 그대로 둔다.

## 6. 되돌리기

| 대상 | 방법 |
|---|---|
| 코드 | 5-2에서 발행한 버전으로 되돌리거나 변경 직전 실운영 ZIP(`~/.hermes/projects/OWND.project/releases/aws-review-20261019/baseline/`; 옛 v7.1 폴더는 현재 코드와 같지 않음)을 다시 올린다: `aws lambda update-function-code --function-name <함수> --zip-file fileb://<ZIP>` |
| DB 008 | 허용 값만 넓혀 옛 코드와 같이 돈다 → 보통 코드만 되돌리면 된다. 꼭 필요하면 `apply-reviewed-migration` `008_booking_approval_rollback.sql`, `confirmSha256=d99d5236ec8110821679ac9ce8e1688691923b4aa2820bbbc0410e47ad82d39c`. REQUESTED·REJECTED 예약이 하나라도 있으면 아무것도 바꾸지 않고 거부한다 |
| DB 009 | 추가형(새 테이블만) → 되돌릴 필요 없음. 옛 코드는 이 테이블을 읽지 않는다 |
| DB 010 | 추가형(새 테이블 2개, 기본값 있는 새 컬럼 2개) → 옛 코드와 같이 돈다, 보통 코드만 되돌리면 된다. 꼭 필요하면 `apply-reviewed-migration` `010_place_search_rollback.sql`, `confirmSha256=d5500d576b2831b431a61bc2ba97eccbb74916df4a2047fd8df075fd36257f83`. 홈 검색 기록이 하나라도 있으면 아무것도 바꾸지 않고 거부한다 |
| 결제 방식으로만 | 코드는 두고 api·mobile 환경변수 `OWND_BOOKING_FLOW=payment`(실제 PG가 없으면 의미 없음) |
| DB 007(참고) | `007_shared_capacity_rollback.sql`(`28edb3de…abb5`), 언제나 가능. 트리거를 단독 판정으로 바꾼다 |

## 7. 남은 일

| # | 항목 | 비고 |
|---|---|---|
| 1 | AWS 서버 refresh 완료 / 실계정 검증 대기 | 2026-10-19 서버 3종·008~013·실 Jev·HTTP 검증 완료. 휴대폰 APK 설치·Google 계정/기능 왕복은 대기 |
| 2 | 공유누리 연수구 운영 반영 | 완료(10/20) |
| 3 | 운영 테스트 시설 비활성화 | `fac_2aa554115fa74dccbcfa` |
| 4 | 웹사이트 배포용 APK | 10/20 배포: 다운로드 페이지 https://ownd-download-309487860458-apne2.s3.ap-northeast-2.amazonaws.com/index.html (S3 공개 읽기 전용 버킷, 버전 관리 켬, 목록 조회 불가). 운영 https 빌드를 배포 키로 다시 서명(apksigner)해 `ownd.apk`로 올리고 페이지에 SHA-256 게시. Firebase에 배포 키 SHA-1/256 등록·실기기 Google 로그인 확인. 다음 업데이트부터 versionCode를 올리고 같은 키로 서명 |
| 5 | 카카오 JS SDK 도메인(운영) | 운영 WebView 원점 `https://h0vd7wx04b.execute-api.ap-northeast-2.amazonaws.com` 등록 여부 확인 |
| 6 | 운영 실제 계정 왕복 | 소비자 Google → 신청 → 사장님 승인 → 알림. Android Web OAuth 클라이언트 ID·패키지/서명 등록 및 실기기 확인 필요 |
| 7 | 개인정보 처리방침, 위치정보 사업 신고 대상 여부 | 위치 기능(대략 위치) 사용 |
| 8 | 카카오 계정 비밀번호 변경 | 10/14 채팅에 노출됨 |
| 9 | FCM 원격 푸시(선택) | Firebase Android 앱 등록 + `google-services.json` + 서버 키 필요 |
| 10 | 프런트 디자인 개편 | 다음 단계. `docs/SCREENS.md` 원칙 유지 |
| 11 | 이후 검토 | 실제 PG(토스) 연결, Jev의 운영 VPC 외부 통신 경로 검증, 운영 웹 partners 주소 확정, 카카오 좌표 저장 허용 확인 후 지오코딩 |

## 8. 지켜야 할 것
- 비밀값(키·비밀번호·`.env` 내용)을 채팅·문서·APK·ZIP에 넣지 않는다.
- 운영 RDS에 seed/reset을 하지 않는다. 기록 삭제는 되돌릴 수 없으므로 비활성화를 우선한다.
- 검토형 마이그레이션은 해시가 일치할 때만, 관리 작업 권한은 적용 순간에만 켠다.
- 유료 전환이 필요한 버튼·설정은 누르기 전에 비용을 설명하고 결정을 받는다.
