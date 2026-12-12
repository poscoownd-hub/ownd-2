# 오운디 공통 계약 (두 앱 + 서버 공통 규칙)

> 코드 원본: `packages/core/src/contract/*`(타입·상태·API·오류·ID·사전), `packages/core/src/ports/*`(저장소·외부 연결 경계), `packages/core/src/domain/*`(규칙), `packages/core/src/services/*`(서비스).
> 이 문서는 코드가 표현하지 못하는 규칙과 결정을 적는다. **코드와 문서가 다르면 코드를 기준으로 이 문서를 고친다.**
> 계약을 바꿀 때는 `packages/core` → `server` → 두 앱을 함께 수정하고 이 문서를 갱신한다.

## 1. 구성

```
apps/consumer (Expo, 웹 미리보기 8081) ─┐
apps/owner    (Expo, 웹 미리보기 8082) ─┤  공용 API 클라이언트 @ownd/core/client
                                       ▼
로컬:  server/src/main.ts (node:http, :8787) → SQLite(.data/ownd.db) + 로컬 객체 저장(.data/objects)
운영:  API Gateway HTTP API → Lambda(ownd-dev-mobile-api / ownd-dev-api) → RDS PostgreSQL + 비공개 S3
                                       │
                 packages/core/services ├─ JevClient: 개발용 규칙 판단기(실제 Jev 미연결)
                                       └─ PaymentGateway: 테스트 PG(실제 PG 미연결, 결제 방식에서만 사용)
```

- 두 앱은 같은 데이터와 같은 서버 규칙을 쓴다. 앱은 가격·가용성·결제·환불·이용 완료를 계산하지 않고 서버 값을 표시한다.
- 앱 → 서버 호출은 `packages/core/src/client`의 공용 클라이언트만 쓴다. 앱에는 DB 암호나 AWS 자격 증명을 넣지 않는다.
- 앱 공통 기반(저장소·세션·오류·동기화·알림·Firebase 로그인·지도 설정)은 `packages/app`(@ownd/app)에 있다.
- 상호 반영: 두 앱이 `GET /api/sync/version`을 3초마다(앱이 앞에 있을 때) 폴링하고, 값이 바뀌면 현재 화면을 다시 조회한다. 계정·시설 전환 뒤 도착한 이전 응답은 버린다.
- 어댑터 선택: `packages/core/src/config.ts`(환경변수) → `packages/core/src/container.ts`. 상위 서비스는 포트 인터페이스에만 의존하므로 외부 연결을 바꿔도 서비스·도메인 코드는 그대로다(12절).

## 2. 시간·금액·ID

| 항목 | 규칙 |
|---|---|
| 저장 시각 | UTC ISO-8601 `...Z`. 화면은 시설 `timezone`(기본 `Asia/Seoul`)으로 변환 |
| 현지 날짜 | `LocalDate` = 시설 시간대 기준 `YYYY-MM-DD`. 지표 일자·슬롯 조회 날짜에 사용 |
| 금액 | `{ amount: 정수(최소 화폐 단위), currency: "KRW" }`. 1원 단위. 부동소수 금지 |
| ID | `접두사_랜덤`(`ids.ts`). 이벤트 ID·멱등키는 앱이 만든 UUID |
| 메타 | 주요 레코드: `createdAt/updatedAt/createdBy/schemaVersion` |

## 3. 슬롯 가용성 (단일 규칙)

서버 `domain/availability.ts`의 `slotOccupancy`·`computeAvailability`에서만 계산한다. 목록·상세·검색·예약·사장님 시간표가 모두 이 함수를 쓴다.

`slot.status`는 사장님이 바꾸는 운영 상태(`OPEN/BLOCKED/CLOSED`)이고, 예약 여부는 bookings에서 파생한다.

- **유효 점유 예약** = `CONFIRMED`·`COMPLETED`, 또는 만료 전(`hold_expires_at > now`) `PENDING_PAYMENT`. 만료됐지만 아직 정리되지 않은 결제 대기는 세지 않는다.
- **승인 대기(`REQUESTED`)는 점유하지 않는다.** 같은 시간에 여러 팀이 신청할 수 있고, 가용성은 승인(확정)된 예약으로만 바뀐다.
- **정원 공유 여부**: 슬롯의 현재 가격이 1인 가격(`slot_price_units.pricing_unit='PER_PERSON'`)이고 유효 점유 예약이 모두 1인 가격 예약(예약이 고정한 `price_id` 기준)일 때만 정원 공유. 그 밖은 단독 슬롯.

| 파생 `availability` | 단독 슬롯(1회 대관가) — 위에서부터 우선 | 정원 공유 슬롯(1인 가격) |
|---|---|---|
| `CLOSED` | slot.status=CLOSED 또는 공간/시설 비활성 또는 슬롯 시작일이 시설 현지 시간대 기준 휴무일 | 같음 |
| `BLOCKED` | slot.status=BLOCKED | 같음 |
| `PAST` | startsAt ≤ now | 같음 |
| `BOOKED` | CONFIRMED/COMPLETED 예약 존재 | 유효 점유 인원 ≥ 정원이고 확정·이용 완료 인원만으로 찼음 |
| `HELD` | 만료 전 PENDING_PAYMENT 존재 | 유효 점유 인원 ≥ 정원이고 결제 대기가 섞임. 일부만 찬 슬롯은 HELD가 아니다 |
| `NO_PRICE` | 현재 유효 slot_price 없음 | 같음(정원이 차지 않았을 때) |
| `AVAILABLE` | 그 외 | 그 외(남은 인원 ≥ 1) |

- `SlotView`는 `remainingCapacity`(정원 공유: 정원 − 유효 점유 인원 / 단독: 예약 가능하면 정원, 아니면 0)와 `occupiedPartySize`를 함께 준다. 검색 인원 조건과 예약·일정 변경의 인원 검사는 `remainingCapacity`를 쓴다(넘으면 `CAPACITY_EXCEEDED`).
- 휴무일은 슬롯 시작 시각을 시설 `timezone`으로 변환한 요일의 `operatingHours`가 null인 날이다. 이미 생성한 슬롯도 조회·예약 신청·일정 변경·신청 승인 시 현재 휴무 설정을 다시 검사한다. 기존 슬롯과 확정 예약 기록은 삭제하거나 자동 취소하지 않으며, 영업일로 되돌리면 기존 슬롯을 다시 사용할 수 있다.
- 슬롯 1개 = 공간 1개 × 시간 구간. 같은 공간의 판매 슬롯 시간 겹침 금지(생성 시 검사).
- 결제 방식의 점유 시간(hold)은 10분(`BOOKING_HOLD_MINUTES`). 만료되면 서버가 `EXPIRED`로 바꾸고 점유를 푼다(해당 슬롯 요청 시 지연 정리 + 주기 정리).

### 3-1. DB 제약(서비스 검사 + DB 이중 방어)

| 환경 | DB 규칙 |
|---|---|
| 운영 RDS(007 적용됨) · 신규 PostgreSQL(`schema.sql`) | 트리거 `bookings_slot_occupancy_trg`(슬롯 행 `FOR UPDATE` 잠금). 단독 예약: 다른 유효 예약이 있으면 23505(`bookings_slot_occupying_uq`). 1인 가격 예약: 단독 예약과 섞이면 23505, 인원 합 > 정원이면 23514(`bookings_slot_capacity_check`) |
| 007 되돌린 뒤 | 같은 트리거가 단독 판정(`ownd-occupancy:exclusive-trigger`): 새 예약·옮겨 오는 일정 변경만 한 팀, 이미 들어온 예약의 상태 변경은 허용 |
| 로컬 SQLite 새 DB(`seed --reset`)·테스트 | 같은 규칙의 트리거(`SQLITE_BOOKING_OCCUPANCY`) |
| 로컬 SQLite 기존 DB(정원 공유 전환 안 한 것) | v6 부분 유일 인덱스(슬롯당 1건). 전환: 백업 후 `node tools/local/applySqliteSharedCapacity.ts apply --confirm` |

트리거·인덱스 대상 상태는 `PENDING_PAYMENT`·`CONFIRMED`·`COMPLETED`뿐이다. `REQUESTED`·`REJECTED`는 대상이 아니다. 관리 `status`의 `bookingOccupancy.mode`로 현재 상태(`v6-exclusive | v7-shared | exclusive-trigger`)를 확인한다.

## 4. 예약·결제 상태 전이

### 4-1. 승인제(기본, `OWND_BOOKING_FLOW=approval`) — 앱 결제 없음

```
REQUESTED ──사장님 승인──▶ CONFIRMED ──이용 확인──▶ COMPLETED
    ├─사장님 거절 / 같은 시간 다른 신청 승인으로 자동 마감──▶ REJECTED (failure_reason = 이용자에게 보이는 사유)
    ├─이용 시작 + 30분까지 미승인──▶ EXPIRED (hold_expires_at = 승인 마감)
    └─이용자 취소(시작 30분 전까지)──▶ CANCELLED (환불 0)
CONFIRMED ──이용자 취소(시작 30분 전까지) / 사장님 취소(시작 전까지)──▶ CANCELLED
```

- 신청 검사(트랜잭션 안): 슬롯 `AVAILABLE`, 인원 ≤ 정원(정원 공유면 ≤ 남은 인원), 서버 현재가 == `expectedPrice`(다르면 `PRICE_CHANGED`), 같은 사용자의 같은 시간 유효 신청이 있으면 `DUPLICATE_BOOKING`, 같은 `(userId, idempotencyKey)`면 기존 예약 반환.
- 승인 검사: 신청이 `REQUESTED`이고 마감 전(지났으면 `EXPIRED` 기록 후 오류), 슬롯·공간·시설이 열려 있음. 단독 슬롯은 다른 유효 예약이 있으면 `SLOT_UNAVAILABLE`, 1인 가격은 남은 정원 초과 시 `CAPACITY_EXCEEDED`. 같은 승인 재요청은 멱등.
- 승인 직후 자동 마감: 1회 대관가면 같은 슬롯의 다른 `REQUESTED`를 모두 `REJECTED`("다른 신청이 승인되어 마감됐어요"). 1인 가격이면 남은 정원보다 인원이 많은 신청만 `REJECTED`("정원이 차서 마감됐어요").
- 사장님 화면은 신청을 먼저 온 순서로 보여 주지만, 누구를 승인할지는 사장님이 고른다.
- 결제·노쇼 금액은 시설이 현장에서 정한다. 앱 화면은 "현장 결제"로 표시한다.
- 운영 DB는 `migrations/008_booking_approval.sql`(상태 허용 값만 확장, 검토형·해시 고정)이 있어야 `REQUESTED`·`REJECTED`를 저장할 수 있다. 로컬 SQLite는 서버 시작 시 자동 확장.

### 4-2. 결제 방식(`OWND_BOOKING_FLOW=payment`, 실제 PG 연결 후용으로 보존)

```
Booking:  PENDING_PAYMENT ──(PG 승인 확인)──▶ CONFIRMED ──(이용 완료 확인)──▶ COMPLETED
               ├─(PG 실패)──▶ PAYMENT_FAILED      └─(취소)──▶ CANCELLED (+ 환불)
               ├─(hold 만료)──▶ EXPIRED
               └─(사용자 취소)──▶ CANCELLED (결제 없음 → 환불 없음)
Payment:  REQUESTED ──▶ APPROVED ──▶ PARTIALLY_REFUNDED ──▶ REFUNDED
               ├──▶ FAILED
               └──▶ CANCELLED (승인 전 취소/만료)
Refund:   REQUESTED ──▶ SUCCEEDED | FAILED     제약: Σ(SUCCEEDED+REQUESTED) ≤ approvedAmount
```

- **결제 확정은 서버만**: 앱은 `POST /api/bookings/:id/payments`로 결제 요청만 만든다. 테스트 PG 결제창(`/api/dev-pg/checkout/...`, "테스트 결제 · 실제 결제 아님")에서 승인/실패 → 테스트 PG가 서버 웹훅(`/api/pg/webhook`, HMAC 서명) 호출 → 서버가 서명 검증 + `fetchStatus`로 금액·통화·참조 재확인 → 멱등 갱신. 웹훅 중복·역순에도 결과는 한 번만 반영된다.
- 운영에서는 테스트 PG 공개 경로가 꺼져 있다(`OWND_PUBLIC_TEST_PG` 아님).

### 4-3. 공통

- 예약 스냅샷: `priceId`, `facilityAmount`, `platformFee`, `totalAmount`, `slotStartsAt/EndsAt`, 취소 정책 버전을 예약에 복사한다. 1인 가격이면 시설 금액 = 1인 가격 × 인원(서버 계산).
- `Usage`: CONFIRMED 예약만. `CHECKED_IN`(시작 1시간 전부터) → `COMPLETED | NO_SHOW`(시작 이후). 결제 완료 ≠ 이용 완료.
- `Review`: COMPLETED 예약 + usage COMPLETED인 경우만, 예약당 1건. 게시 상태 `PUBLISHED | IN_REVIEW | REJECTED`.

## 5. 검색

- 조건은 `search_conditions` + 불변 `condition_versions` + 턴별 `condition_transitions`. 사용자 표현별 컬럼 금지.
- 7차원·facet 레지스트리: `taxonomy.ts`의 `FACETS`(사전 버전 `taxonomy@2026-10-05.1`). 미등록 의미 → PENDING(검색 미반영) + `unparsed`.
- 턴 처리: ① 결정론 파서(종목·날짜·시간·지역·인원·금액·설비 사전) ② `JevClient.classifyUtterance`(개발용 규칙 판단기)로 facet/필수·선호/방향/priority ③ 코드가 전이 결정 ④ 실행.
- 전이: 새 facet `ADD` / 같은 facet 값·mode·priority 변경 `UPDATE`(새 버전) / 명시적 철회 `REMOVE` / 미언급 `NO_CHANGE`(유지, 자동 제거 금지). `amenity`는 (facet, value) 단위로 설비 1개 = 조건 1개.
- 화면 조작(종목 바·필터·지역·지도 "이 지역 다시 검색")은 `postTurn`의 `ops`(StructuredOp SET/REMOVE/RELAX/CONFIRM)로 보내 조건 레코드로 남긴다. 모든 조건에 한국어 `label`이 있다.
- 빈 턴(text·ops 없음) = 모든 조건 NO_CHANGE + 새 실행("같은 조건으로 다시 검색").
- 가중치: RANK ACTIVE만, `LOW=1, MEDIUM=2, HIGH=4`, `w_i = code_i / Σcode`. FILTER·PENDING은 가중치 없음.
- 점수: `final = Σ(w_i × fit_i)`. 근거 부족 조건은 빼고 재정규화, `insufficientEvidence=true`. 동점: 가장 이른 가용 시작 → 거리 → 가격 → facilityId. RANK 없으면 가용 슬롯 수 → 시작 → 거리 → 가격 → facilityId.
- 실행 저장: `search_executions`, `execution_conditions`(버전 고정), `supply_snapshots`, Top 20 `search_candidates`. 과거 실행은 저장된 스냅샷으로만 다시 본다.
- 모순 FILTER → 실행하지 않고 `CONDITION_CONFLICT`. 결과 0건 → `supply.relaxableConditionIds` 제시, 완화는 사용자가 선택해야 적용.
- 날짜 조건이 없으면 지금부터 7일 창.
- `open_24h` 필터: 7개 요일 모두 `00:00–24:00`인 시설만 통과.

### 5-1. 장소 재정렬(홈 검색)

- `POST /api/search/home { sessionId, searchKey, turnKey, executionKey, text, searchCenter, radiusKm, retrieval, places } → HomeSearchRes { conversationId, turnId, executionId, items[{ key, candidateId, rank, score }], judgeVersion, algorithmVersion }` (서비스 `services/homeSearch.ts`, v10).
- 정렬: Jev 직접 점수만 내림차순(동점은 가까운 순). 이번 입력 + 같은 대화의 이전 입력(최대 8개)과 후보별 확인된 이름·분류·주소·거리·가격, OWND/공공 상세 근거를 Jev에 보낸다. 코드 가중치·조건 게이트·보정 점수는 쓰지 않는다(사용자 결정 10/17). 가장 가까운 60곳까지만 평가한다.
- 기록(같은 요청 안에서): 대화(`searchKey`당 1개 = 결과 상자를 연 동안) → 턴(`turnKey`당 1개 = 엔터 1번: 마스킹 원문·파서·Jev 분류·조건 전이, 5절 규칙 그대로) → 실행(`executionKey`당 1개, `search_executions.search_kind='PLACE'`) → `execution_conditions`(그 시점 ACTIVE 조건 버전, `normalized_weight` NULL = 정렬에 안 씀) → `search_place_candidates`(Jev가 평가한 후보 전부: 출처·순위·점수·거리·근거 버전) → `place_supply_snapshots`(받은 수·평가 수·출처별 수·가격 범위·수집 방법) → 이벤트.
- 조건은 의도·수요 분석용 기록이고 홈 순위에 다시 적용하지 않는다. 조건 분류(Jev)는 재정렬(Jev)과 동시에 호출해 응답 시간을 늘리지 않는다.
- 카카오 장소: 재정렬 입력에만 쓰고 카카오 정보(ID·이름·주소)는 저장하지 않는다(후보 행은 출처·순위·점수·거리만, DB CHECK로 강제).
- 같은 키 재전송 = 같은 응답(Jev 다시 안 부름), 같은 키에 다른 내용 = `IDEMPOTENCY_MISMATCH`. 검색 중심만 바꿔 다시 찾으면 같은 턴 + 새 실행.
- 검색 블록: 앱은 지금 보이는 블록의 turnKey를 `contextTurnKeys`로 보내고, Jev 문맥의 이전 입력은 그 블록들만 쓴다. 블록 X는 기록하지 않는다(사용자 결정 10/17) — 남은 마지막 블록의 턴으로 새 실행만 만들고, 뺀 입력의 조건은 기록상 그대로 남는다.
- 실패: 재정렬 실패는 그대로 오류(코드 규칙 대체 정렬 없음, 앱은 기본 순서 유지, 턴은 남고 다시 시도하면 같은 턴 사용). 조건 분류 실패는 해석 보류(PARTIAL)로 남기고 재정렬 결과는 돌려준다. Jev는 전체 judge 설정과 분리해 `JEV_BASE_URL`/`JEV_API_KEY`로 직접 호출하며, 키가 없으면 실패한다(개발용 규칙 판단기로 대체하지 않음).
- 지표 분리: 지역 수요(`regionDemand`)·구간 집계·슬롯 공급 비율은 `search_kind='SLOT'`만 센다. 시설 노출·수요(`exposedDemand`)에는 홈 실행도 들어간다(오운디 시설 후보가 실제로 보인 경우). `GET /api/search/executions/:id`는 슬롯 검색 실행만 연다.
- 이전 `POST /api/search/place-ranking`(기록 없음)은 이것으로 대체됐다. 대화형 조건 기반 `POST /api/search/conversations/:id/place-ranking`은 호환을 위해 유지한다.

## 6. 이벤트

- 이름: `enums.ts`의 `EVENT_TYPE` 9종만. 앱이 UUID `eventId` 생성, 재전송 같은 ID → `duplicates`로 무시.
- `facility_impression`: **실제 화면에 보인 후보만**(FlatList viewability 50% 이상·0.5초 이상, 홈 결과 ScrollView는 같은 규칙의 `useScrollImpressions`). `executionId`·`candidateId` 필수, 서버가 실행 소속을 검증하고 불일치는 `rejected`(`analytics_events_rejected`).
- 홈 검색 후보: 앱은 장소 후보 ID(`pcand_…`)도 `candidateId`로 보낸다. 서버가 종류를 판별해 `analytics_events.place_candidate_id`에 저장하고(`candidate_id`는 NULL), 오운디 시설 후보면 `facility_id`를 채운다. 예약의 `sourceCandidateId`에 장소 후보가 오면 실행·시설을 검증한 뒤 `sourceExecutionId`만 남긴다.
- 그 밖: `facility_clicked`, `facility_viewed`, `slot_viewed`, `slot_selected`, `booking_started`, `search_results_viewed`(실행당 1회), `map_search_this_area`, `map_pin_clicked`.
- 검색에서 들어온 상세·예약은 `executionId/candidateId`를 이어 붙인다(`?x=&c=` → `createBooking.sourceExecutionId/sourceCandidateId`).
- 탐색 기본 목록(`listFacilities`)은 검색 실행이 아니므로 impression을 보내지 않는다.

## 7. 지표

- `facility_id × 현지 날짜` 일별 집계(`facility_metrics_daily`), 원천에서 언제든 재계산. 기간 합산은 원천 분자/분모를 합산한다.
- 노출 = 고유 `execution × facility`의 `facility_impression`.
- 모든 비율은 `numerator/denominator/denominatorLabel` 제공. 분모 < 최소 표본(기본 5)이면 `insufficient=true` → 화면은 "데이터 부족".
- 업체 수요 = 이 시설이 **실제 노출된** 실행의 ACTIVE 조건. 지역 전체 수요(`regionDemand`, `region-segments`)와 섞지 않는다.
- 날짜 귀속: 노출·클릭 = 이벤트 발생일, 예약·결제 = 생성/승인일, 환불 = 성공일, 가동률 = 슬롯 이용일.
- 파생 데이터만 바뀐 트랜잭션은 동기화 버전을 올리지 않는다(재조회 루프 방지).

## 8. 권한

- 사장님 API는 `facility_memberships`의 facilityId만 접근(아니면 `FORBIDDEN`). 사장님 응답에는 검색 원문·다른 이용자 PII 없음, 예약자·문의자 이름은 마스킹(`김○○`).
- 인증: `OWND_AUTH=dev`(기본, 시드 계정 헤더) / `firebase`(Bearer ID 토큰만 인정, `x-ownd-*` 헤더 무시, `/api/dev/*` 로그인 403). 첫 가입은 `displayName` 필요(없으면 400 `details.needsProfile`), 연결 없으면 401 `details.needsSignup`. 소비자(USER)는 Firebase `firebase.sign_in_provider=google.com`만 허용하며 다른 provider는 401 `details.reason=unsupported_sign_in_provider`. 소비자 계정 연결은 이메일이 아닌 Firebase UID 기준이며, 기존 계정을 이어 쓰려면 Google이 같은 Firebase UID에 연결되어야 한다. 사업자(OPERATOR) 인증에는 이 제한을 적용하지 않는다.
- 새 사업자 계정은 시설 0개. 시설 권한은 직접 등록(createFacility의 OWNER 멤버십)으로만 생긴다. 시드 계정에 자동 연결하지 않는다.

### 내 게시글 관리

- `GET /api/me/community-posts?cursor=`는 인증된 작성자의 삭제되지 않은 게시글만 최신순으로 반환한다(20개씩).
- `PATCH /api/community/posts/:postId { category, title, body }`와 `DELETE /api/community/posts/:postId`는 작성자만 가능하다. 수정은 분류·제목(1~80자)·내용(1~2000자)을 검증하고 첨부 사진·댓글·반응을 유지한다. 삭제는 soft delete다.

### 채팅 상대 닉네임 검색

- `GET /api/users/search?q=<닉네임>`: 로그인한 소비자만 사용, 응답 `{ items: PublicUser[] }`.
- 닉네임(`users.display_name`) 부분 일치, 앞뒤 공백 제거·영문 대소문자 구분 없음. 검색어 최대 20자, 빈 검색어는 빈 목록.
- 본인·정지·탈퇴 계정 제외, 닉네임·사용자 ID 순으로 최대 20명. 공개 프로필(userId·displayName·avatarUrl·bio)만 반환하며 이메일·인증 정보는 반환하지 않는다.
- 검색 결과를 누르면 기존 `POST /api/chats { userId }`로 1:1 대화를 열며, 같은 두 사용자의 기존 방은 재사용한다. 검색 기록·별도 DB 테이블은 추가하지 않는다.

## 9. 정책 결정 (임시값 + 영향)

코드 주석이 `CONTRACT D4`처럼 이 번호를 인용한다. 번호를 바꾸지 않는다.

| # | 항목 | 현재 구현 | 남은 선택지 / 영향 |
|---|---|---|---|
| D1 | 플랫폼 수수료 | `PLATFORM_FEE_KRW` 설정값, 기본 0. 화면은 서버 값 표시 | 이용자/사업자 부담/무료. 매출 지표는 `facilityAmount` 기준 |
| D2 | 사장님 승인 | **(v8 구현)** 승인제가 기본. `REQUESTED → CONFIRMED/REJECTED/EXPIRED`(4-1절). 결제 방식은 `OWND_BOOKING_FLOW=payment`로 보존 | 실제 PG 연결 시 두 흐름의 공존 방식 결정 |
| D3 | 취소·환불 정책 | 승인제: 앱 결제가 없어 환불 0, 이용자 취소 시작 30분 전까지, 사장님 취소 시작 전까지. 결제 방식: 24시간 전 100%, 이후 0%(정책 v1, 설정 가능), 사업자 취소는 항상 100% | 현장 결제·노쇼 금액은 시설 재량. 부분 환불 구간은 PG 연결 후 |
| D4 | 일정 변경 | 확정·이용 기록 없음·시작 전 예약을 같은 시설·같은 종목·**같은 금액**의 빈 슬롯으로 옮긴다(예약 ID 유지, `booking_reschedules`에 스냅샷). 금액이 다르면 `PRICE_CHANGED`(`RESCHEDULE_PRICE_DIFFERENCE`) | 차액 결제·부분 환불은 실제 PG 결정 후. 횟수 제한·수수료 없음 |
| D5 | 시설 문의 | `facility_inquiries`+`inquiry_messages`. 이용자: 문의 생성·추가 질문·닫기. 사업자: 멤버십 시설만 답변(→ANSWERED)·닫기, 이름 마스킹. 동시 OPEN 20개 상한, 메시지 삭제 없음. 새 문의·답변은 알림함에도 남는다(10절) | 원격 푸시는 미연결 |
| D6 | 피드·팔로우·프로필 | 리뷰 기반 피드 + 별도 커뮤니티 게시판·1:1 채팅(커뮤니티/채팅은 로그인 사용자 생성) — D20~D22 | — |
| D7 | 리뷰 답변 | `reviews.reply` 필드(변경 이력 대상 아님) | 별도 테이블 분리 가능 |
| D8 | 노쇼 판정 | 사장님 수동(`NO_SHOW`), 자동화 없음 | |
| D9 | 결제 대기 점유 시간 | 10분(결제 방식만) | PG 결제창 만료 시간과 맞춰야 함 |
| D10 | 최소 표본 수 | 분모 5 미만 → 데이터 부족 | 업종 기준으로 조정 |
| D11 | 외부 예약 시설 | `externalBookingUrl`이 있으면 오운디 슬롯·예약을 만들지 않음(`SLOT_UNAVAILABLE`) | 실제 예약 사이트 연동 방식 |
| D12 | 이용 확인 가능 시각 | 입장 확인은 시작 1시간 전부터, 이용 완료·노쇼는 시작 이후 | 현장 운영에 맞춰 조정 |
| D13 | 늦은 이용자 취소 | 결제 방식: 24시간 이내 취소 허용·환불 0, 시작 후 불가. 승인제: 시작 30분 전까지만 | 막을지 여부 |
| D14 | 1인 과금 · 정원 공유 | 가격 버전별 단위 `slot_price_units`(행 없음 = SLOT). PER_PERSON이면 시설 금액 = 1인 가격 × 인원. 1인 가격 슬롯은 정원까지 여러 팀, 1회 대관가는 한 팀. DB 최종 방어 = 트리거(007) | 가동률은 "예약이 있는 슬롯 시간" 기준(좌석 기준 아님). 팀별 최소 인원·좌석 지정 없음 |
| D15 | 서울 풋살센터 A 실내/실외 | 시드는 실외, `surface: 인조잔디` | 사장님 확인 후 수정 |
| D16 | 지표 날짜 귀속 세부 | 클릭·슬롯조회·예약시작은 해당 노출에 귀속, 결제 전환율 분모 = 생성된 예약, 취소율 = 예약 생성일 기준 | 회계 기준과 맞춰 확정 |
| D17 | 리뷰 게시 기준 | 개발용 금칙어 → IN_REVIEW, 판단 신뢰도 < 0.6 또는 판단 불가 → NEEDS_REVIEW(집계 제외) | 콘텐츠 정책 |
| D18 | 만료·취소 뒤 늦은 PG 승인, 금액 불일치 | APPROVED로 기록 후 즉시 전액 자동 환불, 예약은 확정하지 않음, 매출 제외 | PG 정책 |
| D19 | 개발용 시계 | `POST /api/dev/clock`(`OWND_DEV_CLOCK=true`만). 운영 비활성 | — |
| D20 | 소셜 토글 이력 | 좋아요·팔로우·저장은 해제 시 행 삭제, 댓글은 soft delete | 이력이 필요하면 이벤트로 기록 |
| D21 | 소셜 공개 범위 | 소비자 앱: 닉네임·소개·활동 지역·관심 종목·공개 통계. 사장님 앱은 마스킹 | 비공개 계정·차단 |
| D22 | 피드 추천 기준 | 내 활동 지역 또는 관심 종목이 맞는 공개 리뷰, 최신순(학습형 랭킹 없음). 프로필이 비면 전체 공개 리뷰 | 추천 고도화 시점 |
| D23 | 앱 알림 | 서버 알림함 + 앱이 켜져 있을 때 기기 알림(10절). 원격 푸시(FCM) 미연결 | FCM 연결 여부·수신 동의 문구 |

## 10. 알림(v9)

- 테이블 `notifications`(수신자 `USER|OPERATOR`, `kind`, 제목·본문(≤300자), 관련 시설·예약·문의, `read_at`). 예약·문의 상태를 바꾸는 **같은 트랜잭션 안에서** 만든다(`services/notifications.ts`) — 상태 변경과 알림이 함께 커밋/롤백.
- `kind`: `BOOKING_REQUESTED`, `BOOKING_APPROVED`, `BOOKING_REJECTED`, `BOOKING_EXPIRED`, `BOOKING_CANCELLED`, `INQUIRY_MESSAGE`.
- 사장님(그 시설에 멤버십이 있는 모든 사업자): 새 예약 신청, 이용자 취소, 새 문의/문의 메시지.
- 소비자: 승인, 거절(자동 마감 포함, 사유 포함), 만료, 사장님 취소, 문의 답변.
- API: `GET /api/me/notifications`, `POST /api/me/notifications/read`, `GET /api/owner/notifications`, `POST /api/owner/notifications/read`. 목록 최대 100건, 읽음 처리 한 번에 최대 200개.
- 앱: 동기화 버전이 바뀌면 알림함을 다시 읽는다. 앞에서는 3초 동기화, 백그라운드는 30초 폴링으로 새 알림을 기기 알림(expo-notifications)으로 띄운다. 앱이 완전히 꺼져 있으면 오지 않는다(FCM 미연결).
- 운영 DB는 `migrations/009_notifications.sql`(추가형, `IF NOT EXISTS`)을 **v9 코드 배포 전에** 적용해야 한다.

## 11. 데이터 스키마

원본: `packages/core/src/adapters/sqlite/schema.ts`(로컬), `packages/core/src/adapters/postgres/schema.sql`(신규 PostgreSQL), 기존 RDS는 `adapters/postgres/migrations/*.sql`. 타입은 `contract/entities.ts`.

| 그룹 | 테이블 |
|---|---|
| 사용자·세션·사업자 | `users`, `sessions`, `operator_accounts`, `facility_memberships`(권한 단위), `auth_identities`(Firebase uid ↔ 사용자/사업자, PII 없음) |
| 시설·공급 | `facilities`, `spaces`, `slots`, `slot_prices`(슬롯당 `effective_to IS NULL` 하나), `slot_price_units`, `cancellation_policies` |
| 검색 | `search_conversations`, `query_turns`, `search_conditions`, `condition_versions`(불변), `condition_transitions`, `search_executions`(`search_kind` SLOT·PLACE), `execution_conditions`, `supply_snapshots`, `search_candidates`(슬롯 검색) / `search_place_candidates`, `place_supply_snapshots`(홈 장소 검색) |
| 이벤트 | `analytics_events`(`event_id` PK로 멱등), `analytics_events_rejected` |
| 예약·결제 | `bookings`(`(user_id, idempotency_key)` 유일), `payments`(`idempotency_key` 유일), `cancellations`, `refunds`, `booking_reschedules` |
| 이용·리뷰·소셜 | `usages`(`booking_id` 유일), `reviews`(`booking_id` 유일), `review_decisions`, `user_profiles`, `follows`, `review_likes`, `review_comments`, `saved_facilities`, `community_posts`, `community_post_likes`, `community_post_comments`, `chat_rooms`, `chat_messages`, `chat_reads`(채팅방별 내가 마지막으로 읽은 시각) |
| 문의·알림 | `facility_inquiries`, `inquiry_messages`, `notifications` |
| 변경·지표 | `facility_change_log`, `facility_metrics_daily`, `segment_metrics_daily`, `judge_calls` |
| 외부 자원 | `external_listings`(유일 `(source, external_id)`, DIRECT_SLOT 불가), `external_sync_runs` |
| 내부 | `idempotency_records`, `dev_pg_transactions`, `sync_state`(동기화 버전), `schema_meta` |

공통 규칙:
- 시각은 UTC 문자열, 금액은 정수 + 통화 컬럼. 배열·구조화 값은 SQLite JSON 문자열 / PostgreSQL JSONB.
- `ON DELETE` 없음. 레코드는 지우지 않고 상태로 비활성화한다.
- 모든 쓰기 트랜잭션은 `sync_state` 행 잠금으로 직렬화되고 동기화 버전을 올린다. DB 제약은 서비스를 거치지 않은 쓰기에 대한 최종 방어다.
- 로컬 저장: DB `.data/ownd.db`(`OWND_DATA_DIR`), 객체 `.data/objects`. 둘 다 gitignore.

마이그레이션(기존 RDS):

| 파일 | 종류 | 운영 상태 |
|---|---|---|
| 003 외부 자원 · 004 판단 계측·구간 집계 · 005 인증 연결 · 006 일정 변경·문의·1인 과금 | 추가형(`apply-migration`) | 적용됨 |
| 007 정원 공유(+ rollback) | 검토형, SHA-256 고정(`30b27c9b…e3a2` / 되돌리기 `28edb3de…abb5`) | 적용됨 |
| 008 승인제 상태(+ rollback) | 검토형, SHA-256 고정(`20053ab9…7116` / 되돌리기 `d99d5236…d39c`) | 적용됨(2026-10-19) |
| 009 알림 | 추가형 | 적용됨(2026-10-19) |
| 010 홈 장소 검색 기록(+ rollback) | 추가형(새 테이블 2개 + 새 컬럼 `search_executions.search_kind` 기본 SLOT, `analytics_events.place_candidate_id`). 되돌리기는 검토형 SHA-256 고정(`d5500d57…7f83`) | 적용됨(2026-10-19) |
| 011 커뮤니티·채팅 | 추가형(게시글·좋아요·댓글·대화방·메시지·읽음 시각 테이블) | 적용됨(2026-10-19) |
| 012 학교 예약 문의 | 추가형(학교 문의 테이블) | 적용됨(2026-10-19) |
| 013 마이 운동일지 | 추가형(사용자별 운동 기록 테이블) | 적용됨(2026-10-19) |

- 추가형은 관리 작업 `apply-migration`, 검토형은 `apply-reviewed-migration`(실행 직전에만 `OWND_ADMIN_OPS`에 넣고 `confirmSha256`이 고정 해시와 같아야 함, 끝나면 뺀다). 해시 원본: `packages/core/src/adapters/postgres/migrations.ts`.
- 관리 `jev-connectivity`는 IAM 관리 함수에서만, `OWND_ADMIN_OPS`에 임시 허용했을 때만 실행한다. 고정된 비개인 테스트 후보 1개로 실제 Jev 어댑터 응답을 검증하며 사용자 데이터/DB를 쓰지 않는다. 이벤트의 URL은 사용하지 않고 서버 설정만 사용하며 결과에는 `reachable`·`judgedCandidates`만 반환한다. 진단 후 허용 목록에서 제거한다.
- 관리 콘텐츠 작업(`server/src/adminContent.ts`, 실행 순간에만 `OWND_ADMIN_OPS`에 넣고 끝나면 뺀다): `test-content-inventory`(읽기 전용 시설·후기·사용자·게시글 목록), `remove-test-content`(검사용 이름 시설 또는 `confirmNames`로 정확한 이름을 확인한 시설만: 그 후기·판단·좋아요·댓글 삭제 + 시설 SUSPENDED, 결과 `restore` 백업을 다시 넣으면 복구), `seed-review-samples`(승인제에서만: `opr_sample_*` 샘플 시설 1개와 샘플 작성자의 과거 이용 후기를 작업 전용 시계로 예약→승인→이용 완료→후기 서비스 흐름에 따라 생성, 같은 이름 시설·같은 후기는 재사용/건너뜀), `seed-community-samples`(로그인 불가 표시용 `usr_sample_*` 작성자로 일반 글쓰기 경로를 거쳐 게시글·사진 추가, 같은 작성자·제목은 건너뜀).
- `tools/local/integration.ts`는 루프백 주소의 로컬 서버에서만 실행된다. 클라우드 브리지 응답에는 `x-ownd-backend: cloud`가 붙고 통합 검증은 이를 거부한다.
- 008 되돌리기는 `REQUESTED`·`REJECTED` 예약이 하나라도 있으면 아무것도 바꾸지 않고 거부한다(기록 보존).
- 010 되돌리기는 홈 장소 검색 기록(PLACE 실행·장소 후보·공급 요약·장소 후보 이벤트)이 하나라도 있으면 `PLACE_SEARCH_ROWS_EXIST`로 거부한다. 관리 작업 status의 `placeSearch.placeSearchSchema`로 적용 여부를 본다.
- 012 되돌리기는 학교 예약 문의가 하나라도 있으면 `SCHOOL_RESERVATIONS_EXIST`로 거부해 신청자 연락처 등 기록을 보존한다.
- 013 되돌리기는 운동일지 기록이 하나라도 있으면 `WORKOUT_LOGS_EXIST`로 거부해 사용자 기록을 보존한다.

## 12. 외부 연결 경계

| 환경변수 | 로컬 기본 | 다른 구현 | 상태 |
|---|---|---|---|
| `OWND_STORE` | `sqlite` | `postgres`(`PostgresRepository`, `reset()` 거부) | 운영 연결됨 |
| `OWND_OBJECT_STORAGE` | `local` | `s3`(비공개 버킷 `ownd-dev-assets-309487860458-apne2`) | 운영 연결됨 |
| `OWND_JUDGE` | `dev`(일반 판단기의 개발용 규칙) | `jev` 실제 HTTP(키 필요) | 홈 검색은 이 선택과 별도로 실제 Jev를 사용하며 운영 통신 검증됨 |
| `OWND_PG` | `dev-test`(테스트 PG) | `real` 스텁(`RealPgGateway`) | 미연결(1차 출시·피드백 뒤 재검토, 후보 토스) |

- Jev: `JevClient`(`classifyUtterance`, `semanticFit`, `judgeReview`)는 선택지가 제한된 판단만 한다. 예약 가능 여부·결제 성공·DB 상태를 확정하지 않는다. 실패 시 분류 → PENDING, fit → 근거 부족, 리뷰 → NEEDS_REVIEW.
- PG: 실제 PG를 붙여도 웹훅 라우트·서명 검증·`fetchStatus` 재조회·멱등 처리와 예약 상태 머신은 그대로 쓴다. 키는 비밀 관리로 주입하고 `.env`에 값을 두지 않는다.
- S3: 사진만 `/media/objects/uploads/...` 경유로 제공. 검색 원문·리뷰 원문은 공개하지 않는다. `search-raw/`는 버킷 수명주기 30일 만료(`SEARCH_RAW_RETENTION_DAYS`=30과 일치).
- 리뷰 사진: jpeg/png/webp, 원본 2.5MB 이하(`MAX_REVIEW_PHOTO_BYTES`), 최대 4장, 본인이 올린 키만.
- 카카오 지도: JavaScript 키만 앱에 들어간다(빌드 환경 또는 `/api/public/config`). REST 키는 서버 주소 검색 전용이며 앱·API 함수에 넣지 않는다. 운영 앱 API는 비공개 VPC(NAT 없음)라 서버 REST 주소 검색은 별도 VPC 밖 함수(`ownd-dev-address-lookup`)가 있을 때만 동작하고, 없으면 `/api/owner/geo/address`가 501. 앱 기본 주소 검색은 기기 안 카카오 JS SDK Geocoder.

## 13. 공공·민간 외부 스포츠 자원

외부 자료는 자체 재고와 **분리된 테이블**(`external_listings`)에 둔다. 시설·공간·슬롯·가격을 만들지 않고 파트너 시설을 덮어쓰지 않는다.

| 영역 | 파일 |
|---|---|
| 제공자 설정·상태·키 마스킹 | `packages/core/src/providers.ts`(`PROVIDER_ENV_KEYS`, `.env.example`과 테스트로 일치 검사) |
| 공통 HTTP(시간 제한·재시도·호출 예산) | `packages/core/src/adapters/http/safeHttp.ts` |
| 공유누리 | `packages/core/src/adapters/eshare/eshareClient.ts` |
| 연수구 체육시설업 CSV·자동 API | `packages/core/src/adapters/yeonsu/sportsBusiness.ts` |
| 분류·예약 경로·서비스 | `domain/sportsClassifier.ts`, `domain/bookingChannels.ts`, `services/publicSports.ts` |
| CLI | `tools/aws/publicSportsCli.ts`(`npm run sync:eshare`, `import:yeonsu-csv`, `sync:yeonsu-api`, `places:geocode`, `places:status`) |
| 소비자 화면 | `places.tsx`, `place/[id].tsx` / 사장님: 시설 탭 "공공 데이터에 같은 곳으로 보이는 자료"(읽기 전용) |

규칙:
- 연결 수준 `DIRECT_SLOT`(오운디 재고) / `FACILITY` / `PORTAL` / `ONSITE` / `INFO_ONLY`. 외부 자원은 DIRECT_SLOT이 될 수 없다. 데이터 성격(연간 등록 현황·공공 개방 자원·기관 사용가능 표시·오운디 실시간 재고)을 화면에 항상 표기.
- 멱등 upsert 키 `(source, externalId)`. 완전 수집인데 안 보인 항목은 지우지 않고 `MISSING_FROM_SOURCE`. 미완료·미해석·분류 0인 실행은 FAILED/PARTIAL이며 사라짐 처리하지 않는다.
- 자체 시설 보호: 이름+300m 또는 이름+주소가 같으면 `mergeState=CANDIDATE`. 사람이 정한 `LINKED/DISTINCT`는 유지, `LINKED`는 검색에서 자체 시설로 대체.
- 외부 링크는 https + 허용 호스트만. 외부 자원에는 오운디 후기·평점을 붙이지 않는다.
- 선별: 강좌는 운동 강좌만, 전체 자원은 스포츠 이용 공간만, 체육시설업은 법정 업종으로 판정.
- 내 위치 기준 주변 시설 검색은 `GET /api/places?lat=&lng=&radiusKm=5`로 요청하며 지역 필터를 적용하지 않는다. 오운디 시설과 좌표가 있는 외부 시설을 거리 반경 안에서 함께 반환한다(반경 최대 100km). 외부 데이터 수집 범위는 별도이며, 현재 공개 데이터 수집 지역은 연수구다.
- 기본 탐색은 카카오 JS SDK `Places.keywordSearch`로 실제 지도 중심 주변의 체육관·헬스장·체육센터도 함께 조회한다. 이 결과는 화면 메모리에만 두고 DB·로컬 저장소에 저장하지 않는다. 카카오 장소를 오운디 예약 재고·실시간 빈자리로 표시하지 않으며 출처를 구분한다. 좌표 없는 체육시설업 등록 현황은 주변 지도에 임의로 올리지 않는다.
- 카카오 장소를 목록·핀에서 선택하면 앱 내부 상세창에서 이름·도로명/지번 주소·전화번호·분류·거리·지도를 표시한다. 카카오맵 상세 페이지로 이동하지 않는다. 전화·주소가 누락되면 미제공으로 표시하며 운영시간·가격·사진·후기 등 검색 API 응답에 없는 정보는 만들거나 웹페이지에서 수집하지 않는다. 오운디 시설은 기존 자체 상세, 공공 데이터 시설은 기존 외부 시설 상세와 기관 예약 경로를 유지한다.
- 공유누리 API는 **POST + JSON 본문**만 받는다(GET은 400 `INVALID REQUEST`). 요청 값(`pageNo`·`numOfRows`·`ctpvCd`·`sggCd`)도 본문으로 보낸다. 기본 수집 지역은 연수구(`INCHEON_YEONSU`, ctpvCd 28 / sggCd 185).
- 연수구 체육시설업 자동 API: 봉투 `currentCount·data·matchCount·page·perPage·totalCount`, 행 필드는 CSV 열(연번·업종·상호·시설주소(도로명)·시설전화번호)과 같다.
- 운영 반영: 공공 데이터 키는 Lambda에 두지 않는다(Jev의 IPv6 출구/키와 별개). Mac에서 수집·분류 → 관리 함수 `external-import`로 배치 전송(`--target admin-lambda`). 서버가 `validateExternalBatch`로 출처·범위·허용 URL·크기(3,000건)를 다시 검사하고 하나라도 틀리면 배치 전체를 거절한다.
- 지오코딩: 카카오 좌표 DB 저장 허용 확인 전에는 실행하지 않는다. 근거는 `extra.geocodedBy/geocodedAt/geocodedFromAddress`.

## 14. API 개요

라우트 원본은 `server/src/main.ts`, 운영 공개 경로 허용 목록은 `server/src/publicHttpApi.ts`.

| 묶음 | 경로 |
|---|---|
| 공통 | `GET /api/health`, `GET /api/sync/version`, `GET /api/public/config`, `GET /api/auth/config`, `POST /api/auth/{consumer,owner}/session` |
| 개발용(운영 비활성) | `/api/dev/status`, `/api/dev/accounts`, `/api/dev/login/{user,operator}`, `/api/dev/clock`, `/api/dev-pg/checkout/:ref(/approve·/fail·/resend-webhook)` |
| 탐색·검색 | `GET /api/facilities(?lat&lng)`, `/api/facilities/:id`, `/api/facilities/:id/slots?date=`, `/api/places`, `/api/places/external/:id`, `/api/parking/nearby`, `/api/booking-channels`, `/api/search/conversations(/:id/turns)`, `POST /api/search/home`, `POST /api/search/conversations/:id/place-ranking`, `/api/search/executions/:id`, `POST /api/events` |
| 소비자 예약 | `POST /api/bookings`, `GET /api/me/bookings`, `GET /api/bookings/:id`, `POST /api/bookings/:id/{payments,cancel,review,reschedule}` |
| 학교 예약 문의 | `POST /api/school-reservations`(Bearer 필요; Kakao Places JS `keywordSearch` 학교 분류 `SC4`로 선택한 `schoolId`·`schoolName`·`schoolAddress`와 희망 시설·시간·목적·신청자를 `PENDING` 문의로 저장; 승인·예약 내역 조회 미제공) |
| 마이 운동일지 | `GET/POST /api/me/workout-logs`, `PATCH/DELETE /api/me/workout-logs/:logId`(Bearer 필수, 본인 기록만 조회·수정·삭제) |
| 소비자 문의·알림 | `/api/me/inquiries(/:id, /messages, /close)`, `/api/me/notifications(/read)` |
| 소셜 | `/api/feed`, `/api/facilities/:id/reviews`, `/api/facilities/:id/save`, `/api/users/:id/{profile,reviews,followers,following,follow}`, `/api/me/profile`, `/api/me/saved`, `/api/reviews/:id/{like,comments}`, `/api/comments/:id`, `POST /api/uploads/review-photo` |
| 사장님 시설·공급 | `/api/owner/facilities(/:id, /policy, /spaces, /slots, /change-log)`, `/api/owner/spaces/:id(/slots/generate)`, `/api/owner/slots/prices`, `/api/owner/slots/:id/{block,unblock}`, `/api/owner/geo/address` |
| 사장님 예약 | `/api/owner/facilities/:id/bookings`, `/api/owner/bookings/:id`, `POST /api/owner/bookings/:id/{approve,reject,cancel,usage,reschedule}` |
| 사장님 문의·리뷰·알림 | `/api/owner/facilities/:id/inquiries`, `/api/owner/inquiries/:id(/messages, /close)`, `/api/owner/facilities/:id/reviews`, `/api/owner/reviews/:id/reply`, `/api/owner/notifications(/read)` |
| 사장님 분석 | `/api/owner/facilities/:id/{today,dashboard,region-segments,metrics/recompute,external-matches}`, `/api/owner/facilities/:id/change-log/:changeId/impact` |
| 결제 웹훅 | `POST /api/pg/webhook` |

학교 검색은 카카오 JS SDK의 일반 키워드 검색을 사용하며 검색 결과는 지도와 목록에 연결해 표시한다. 요청의 `schoolId`는 카카오 장소 ID, `schoolName`·`schoolAddress`는 선택한 결과의 스냅샷이다(기존 카탈로그 ID 요청은 하위 호환). 시설 선택은 문의할 희망 유형이며 실제 보유·대관 가능 여부를 뜻하지 않는다. `school_reservations`에 이 ID·이름·주소 필드가 이미 있어 DB migration은 추가하지 않는다.

오류 코드(`contract/errors.ts`): `VALIDATION_FAILED` 400, `UNAUTHENTICATED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `SLOT_UNAVAILABLE`·`DUPLICATE_BOOKING`·`CAPACITY_EXCEEDED`·`PRICE_CHANGED`·`INVALID_STATE_TRANSITION`·`REFUND_EXCEEDS_PAYMENT`·`CONDITION_CONFLICT` 409, `HOLD_EXPIRED` 410, `PAYMENT_DECLINED` 402, `IDEMPOTENCY_MISMATCH` 422, `EXTERNAL_NOT_CONNECTED` 501, `AWS_AUTH_REQUIRED`·`SERVICE_UNAVAILABLE` 503, `REQUEST_OUTCOME_UNKNOWN` 504(같은 멱등키로 재시도), `INTERNAL` 500.
- `PRICE_CHANGED.details = { currentPrice, priceId }`, `SLOT_UNAVAILABLE.details = { availability }`.

## 15. 마이 운동일지

`workout_logs`는 로그인한 소비자의 비공개 운동 기록이다. 사용자 식별자는 요청 본문이 아니라 검증된 Bearer 토큰에서 가져오며, 다른 사용자의 기록은 조회·수정·삭제할 수 없다.

| 필드 | 계약 |
|---|---|
| `date` | 실제 달력 날짜 `YYYY-MM-DD` |
| `weightTraining` | 웨이트 운동명 배열, 최대 20개·항목당 80자 |
| `cardio` | `{ type, durationMinutes }`; 종목 최대 80자, 시간은 `null` 또는 정수 1~1440분 |
| `targetArea` | 선택 입력, 최대 120자 |
| `review` | 선택 입력, 최대 500자 |

웨이트 또는 유산소 중 하나 이상은 필수다. 목록은 날짜 내림차순, 같은 날짜에서는 생성 시각 내림차순이다. 013 추가형 migration은 새 PostgreSQL 설치 schema와 SQLite schema v13에도 반영하며, rollback은 기록이 남아 있으면 거부한다. 참조 저장소의 운동일지 중 필요한 운동 정보만 가져오고 식단·수면·체성분·공개 피드는 이 범위에 포함하지 않는다.
