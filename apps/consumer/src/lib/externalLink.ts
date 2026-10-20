// 공공·외부 시설 상세의 기관 사이트 링크(홈 바텀시트·시설 상세 화면 공용).
// - 시설별 주소(bookingUrl → detailUrl)가 있으면 연결 방식(방문 접수 포함)과 관계없이 연다. 없으면 기관 사이트 버튼일 때만 기관 첫 화면.
// - 버튼 이름은 실제로 열리는 사이트를 따른다(공유누리 시설 페이지를 열면서 "인천시설공단 통합예약"이라고 쓰지 않는다).
import type { ExternalPlaceDetailRes } from "@ownd/core/contract"

export interface ExternalLink {
  url: string
  label: string
}

const ESHARE = /^https?:\/\/(?:www\.)?eshare\.go\.kr(?:[/?#]|$)/i

export function externalLinkOf(detail: Pick<ExternalPlaceDetailRes, "listing" | "channel">): ExternalLink | null {
  const { listing, channel } = detail
  const own = listing.bookingUrl || listing.detailUrl || null
  const opensChannel = channel?.cta.kind === "OPEN_EXTERNAL"
  const url = own ?? (opensChannel && channel.homeUrl ? channel.homeUrl : null)
  if (!url) return null
  if (ESHARE.test(url)) return { url, label: "공유누리에서 이 시설 보기" }
  if (opensChannel && channel.homeUrl && url.startsWith(channel.homeUrl.replace(/\/+$/, ""))) return { url, label: channel.cta.label }
  return { url, label: "기관 사이트에서 보기" }
}
