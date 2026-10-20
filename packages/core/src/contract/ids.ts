// ID 규칙: `<접두사>_<랜덤>`. 접두사로 엔티티 종류를 식별한다. 앱 생성 ID(event_id, 멱등키)는 UUID v4.
export const ID_PREFIX = {
  user: "usr",
  session: "ses",
  operator: "opr",
  facility: "fac",
  space: "spc",
  slot: "slt",
  price: "prc",
  policy: "pol",
  conversation: "cnv",
  turn: "trn",
  condition: "cnd",
  conditionVersion: "cnv_v",
  transition: "ctr",
  execution: "exe",
  candidate: "cand",
  placeCandidate: "pcand", // v10 홈 장소 검색 후보(오운디·공공·카카오 장소)
  booking: "bkg",
  payment: "pay",
  cancellation: "cnc",
  refund: "rfd",
  usage: "use",
  review: "rvw",
  reviewDecision: "rvd",
  change: "chg",
  comment: "cmt", // v2 소셜: 리뷰 댓글
  externalListing: "ext", // v3 외부 스포츠 자원(공유누리·체육시설업 현황)
  externalSyncRun: "xrun", // v3 외부 수집 실행
  judgeCall: "jcall", // v4 판단기 호출 계측
  reschedule: "rsc", // v6 예약 일정 변경(D4)
  inquiry: "inq", // v6 시설 문의(D5)
  inquiryMessage: "inqm", // v6 문의 메시지
  notification: "ntf", // v9 앱 알림
  communityPost: "post",
  communityComment: "pcmt",
  chat: "chat",
  chatMessage: "msg",
  schoolReservation: "schres",
  workoutLog: "wlog",
} as const
export type IdKind = keyof typeof ID_PREFIX

export function newId(kind: IdKind): string {
  const rand = globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 20)
  return `${ID_PREFIX[kind]}_${rand}`
}
export function newUuid(): string {
  return globalThis.crypto.randomUUID()
}
