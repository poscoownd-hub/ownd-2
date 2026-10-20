// 사장님 리뷰 응답 항목 타입·표시 도우미(리뷰 탭과 리뷰 페이지가 공유)
import type { ApiClient } from "@ownd/core/client"
import { REVIEW_ASPECT_LABELS } from "@ownd/core/contract"

export type OwnerReviewsRes = Awaited<ReturnType<ApiClient["owner"]["reviews"]>>
export type OwnerReviewItem = OwnerReviewsRes["items"][number]

export const stars = (n: number) => `${"★".repeat(n)}${"☆".repeat(Math.max(0, 5 - n))}`
export const aspectLabel = (a: string) => REVIEW_ASPECT_LABELS[a] ?? a
/** 답변 대기 = 게시된 리뷰 중 답변 없는 것(오늘 탭 '답변 안 한 리뷰'와 같은 정의) */
export const isWaiting = (it: OwnerReviewItem) => it.review.status === "PUBLISHED" && !it.review.reply
