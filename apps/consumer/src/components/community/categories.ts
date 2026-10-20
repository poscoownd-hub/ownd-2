// 게시판 분류 이름(목록·글쓰기·상세·홈 카드가 같이 쓴다)
import type { CommunityCategory } from "@ownd/core/contract"

export const COMMUNITY_CATEGORIES: { key: CommunityCategory; label: string }[] = [
  { key: "FREE", label: "자유" },
  { key: "WORKOUT_PARTNER", label: "운동메이트" },
  { key: "QUESTION", label: "질문" },
  { key: "INFORMATION", label: "정보공유" },
]

export const categoryLabel = (key: CommunityCategory): string => COMMUNITY_CATEGORIES.find((c) => c.key === key)?.label ?? key
