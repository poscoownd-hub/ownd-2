// 공식 예약 경로 레지스트리(연수구 1차).
// - 사용자가 지정한 기관 공개 주소만 둔다. 공개 외부 API는 미확인이므로 API 주소·키를 만들지 않는다.
// - 외부 링크는 허용 호스트(https)만 통과시킨다(오픈 리다이렉트·피싱 방지). 출처 데이터의 URL도 같은 검사를 거친다.
// - 외부 이동은 예약 완료가 아니다. 버튼·안내 문구에 그 사실을 넣는다.

import type { BookingChannelView, ConnectionLevel } from "../contract/publicSports.ts"

export interface BookingChannel {
  channelId: string
  name: string
  homeUrl: string
  /** 이 기관 자원이 기본적으로 가질 수 있는 최고 연결 수준(시설 상세 URL이 있으면 FACILITY, 없으면 PORTAL) */
  defaultLevel: Exclude<ConnectionLevel, "DIRECT_SLOT">
  requiresLogin: boolean
  /** 기관 공통 안내 표시 */
  badges: string[]
  /** 이 레지스트리 항목이 다루는 범위(스포츠 시설·운동 강좌만) */
  scope: string
  /** 공유누리 관리기관명 등으로 이 경로를 찾을 때 쓰는 이름 패턴 */
  agencyNamePatterns: RegExp[]
}

export const BOOKING_CHANNELS: BookingChannel[] = [
  {
    channelId: "YSFSMC",
    name: "연수구시설안전관리공단",
    homeUrl: "https://www.ysfsmc.or.kr/",
    defaultLevel: "PORTAL",
    requiresLogin: true,
    badges: ["로그인 필요", "선착순·추첨은 기관 공지 확인"],
    scope: "공단 운영 체육시설 대관·체육 프로그램",
    agencyNamePatterns: [/연수구시설안전관리공단/, /연수구\s*시설관리공단/],
  },
  {
    channelId: "YSFSMC_SPORTS_CENTER",
    name: "연수구 체육센터 통합예약",
    homeUrl: "https://ongam.ysfsmc.or.kr/fmcs/1",
    defaultLevel: "PORTAL",
    requiresLogin: true,
    badges: ["로그인 필요", "강습 접수기간·대기 신청은 기관 화면에서 확인"],
    scope: "체육센터 강습·자유수영·대관",
    agencyNamePatterns: [/체육센터/],
  },
  {
    channelId: "INSISEOL",
    name: "인천시설공단 통합예약",
    homeUrl: "https://reserve.insiseol.or.kr/",
    defaultLevel: "PORTAL",
    requiresLogin: true,
    badges: ["로그인 필요"],
    scope: "인천시설공단 운영 체육시설",
    agencyNamePatterns: [/인천시설공단/],
  },
  {
    channelId: "ICE_SCHOOL",
    name: "인천광역시교육청 학교시설 개방 예약",
    homeUrl: "https://www.ice.go.kr/ice/ad/func/eq/view/eqRsvnSchlList.do?rsvnType=2&mi=12619",
    defaultLevel: "PORTAL",
    requiresLogin: true,
    badges: ["로그인 필요", "학교 승인 필요", "개방 시간 제한"],
    scope: "학교 운동장·체육관 개방",
    agencyNamePatterns: [/교육청/, /초등학교|중학교|고등학교/],
  },
  {
    channelId: "YEONSU_COMMUNITY_CENTER",
    name: "연수구 주민자치센터 강좌",
    homeUrl: "https://www.yeonsu.go.kr/edu/",
    defaultLevel: "PORTAL",
    requiresLogin: true,
    badges: ["온라인·방문 접수 기관별 상이", "정원 마감·대기 여부는 기관 화면에서 확인"],
    scope: "주민자치센터 운동 강좌(일반 교육·문화 강좌 제외)",
    agencyNamePatterns: [/주민자치센터|행정복지센터|동\s*주민센터/],
  },
  {
    channelId: "ESHARE",
    name: "공유누리",
    homeUrl: "https://www.eshare.go.kr/",
    defaultLevel: "FACILITY",
    requiresLogin: true,
    badges: ["공유누리 로그인 필요", "기관 승인 후 이용 확정"],
    scope: "공유누리 등록 공공 개방 자원",
    agencyNamePatterns: [],
  },
]

/** 외부 링크 허용 호스트(https만). 하위 도메인은 명시한 것만 */
export const ALLOWED_EXTERNAL_HOSTS = [
  "www.ysfsmc.or.kr",
  "ysfsmc.or.kr",
  "ongam.ysfsmc.or.kr",
  "reserve.insiseol.or.kr",
  "www.ice.go.kr",
  "www.yeonsu.go.kr",
  "yeonsu.go.kr",
  "www.eshare.go.kr",
  "eshare.go.kr",
]

/**
 * 외부 URL 검증: https + 허용 호스트 + 자격 증명(user:pass@) 없음 + 리다이렉트 파라미터 없음.
 * 통과하지 못하면 null(링크를 만들지 않는다).
 */
export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const s = raw.trim()
  if (!s || s.length > 2000) return null
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return null
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && ALLOWED_EXTERNAL_HOSTS.includes(u.hostname))) return null
  if (u.username || u.password) return null
  if (!ALLOWED_EXTERNAL_HOSTS.includes(u.hostname.toLowerCase())) return null
  for (const [k, v] of u.searchParams) {
    if (/^(redirect|redirect_uri|returnurl|return_url|next|url|goto|target)$/i.test(k) && /^(https?:)?\/\//i.test(v)) return null
  }
  // 공공 사이트 일부는 http로 등록돼 있다 → https로 올려서만 연다
  u.protocol = "https:"
  return u.toString()
}

export function channelById(id: string | null | undefined): BookingChannel | null {
  return BOOKING_CHANNELS.find((c) => c.channelId === id) ?? null
}

/** 관리기관명으로 공식 경로 찾기(공유누리 rsrcInstNm/lcInsttNm 등) */
export function channelForAgency(agencyName: string | null | undefined): BookingChannel | null {
  if (!agencyName) return null
  return BOOKING_CHANNELS.find((c) => c.agencyNamePatterns.some((re) => re.test(agencyName))) ?? null
}

/** 연결 수준 → 버튼·배지·면책 문구 */
export function channelView(channel: BookingChannel | null, level: Exclude<ConnectionLevel, "DIRECT_SLOT">, opts: { phone?: string | null; reservationNotNeeded?: boolean } = {}): BookingChannelView | null {
  const disclaimer = "기관 사이트로 이동해도 예약이 완료된 것은 아니에요. 확정 여부는 기관 화면·문자로 확인하세요."
  if (level === "INFO_ONLY") {
    return {
      channelId: channel?.channelId ?? "NONE",
      name: channel?.name ?? "예약 경로 미확인",
      homeUrl: channel?.homeUrl ?? "",
      connectionLevel: "INFO_ONLY",
      cta: opts.phone ? { label: "전화로 문의", kind: "CALL" } : { label: "예약 경로 미확인", kind: "NONE" },
      requiresLogin: false,
      badges: ["등록 현황 정보", "현재 영업·빈자리 아님"],
      disclaimer: "연간 등록 현황 자료예요. 지금 영업 중인지, 이용 가능한지는 업체에 확인해야 해요.",
    }
  }
  if (level === "ONSITE") {
    return {
      channelId: channel?.channelId ?? "NONE",
      name: channel?.name ?? "방문·전화 접수",
      homeUrl: channel?.homeUrl ?? "",
      connectionLevel: "ONSITE",
      cta: opts.phone ? { label: "전화로 문의", kind: "CALL" } : { label: "방문 접수", kind: "VISIT" },
      requiresLogin: false,
      badges: [opts.reservationNotNeeded ? "예약 불필요(기관 표시)" : "방문 접수"],
      disclaimer,
    }
  }
  if (!channel) return null
  return {
    channelId: channel.channelId,
    name: channel.name,
    homeUrl: channel.homeUrl,
    connectionLevel: level,
    cta: { label: level === "FACILITY" ? `${channel.name}에서 이 시설 보기` : `${channel.name} 열기`, kind: "OPEN_EXTERNAL" },
    requiresLogin: channel.requiresLogin,
    badges: channel.badges,
    disclaimer,
  }
}
