// 소셜 계약 (v2 추가): 검증 방문 리뷰 피드·프로필·팔로우·저장 및 커뮤니티·1:1 채팅.
// - 피드의 글은 예약→이용 완료에 연결된 공개 리뷰다. 커뮤니티 게시판은 별도 UGC이며 방문 인증 리뷰와 구분해 표시한다.
// - 공개되는 사용자 정보는 닉네임·소개·활동 지역·관심 종목·공개 통계뿐. 이메일·연락처 등 PII 없음.
// - 사장님 API는 예약자 이름을 계속 마스킹한다(소셜 공개 여부와 무관, CONTRACT.md 8절).

import type { FacilitySummary } from "./api.ts"
import type { IsoUtc, Review } from "./entities.ts"

// ── 레코드 ───────────────────────────────────────────────
export interface UserProfile {
  userId: string
  displayName: string // users.display_name과 같은 값(닉네임)
  bio: string // 한 줄 소개, 최대 80자
  regionCode: string | null // taxonomy REGIONS 키
  favoriteSports: string[] // taxonomy SPORTS 코드
  avatarRef: string | null // ObjectStorage 키 (없으면 이니셜 아바타)
  updatedAt: IsoUtc
}
export interface Follow {
  followerId: string // 팔로우 하는 사람
  followeeId: string // 팔로우 당하는 사람
  createdAt: IsoUtc // (followerId, followeeId) 유일, 자기 자신 팔로우 금지
}
export interface ReviewLike {
  reviewId: string
  userId: string
  createdAt: IsoUtc // (reviewId, userId) 유일
}
export interface ReviewComment {
  commentId: string // 접두사 "cmt"
  reviewId: string
  userId: string
  body: string // 1~300자
  createdAt: IsoUtc
  deletedAt: IsoUtc | null // 삭제는 상태 변경(soft)
}
export interface SavedFacility {
  userId: string
  facilityId: string
  createdAt: IsoUtc // (userId, facilityId) 유일
}

export type CommunityCategory = "FREE" | "WORKOUT_PARTNER" | "QUESTION" | "INFORMATION"
export interface CommunityPost {
  postId: string
  authorId: string
  category: CommunityCategory
  title: string
  body: string
  createdAt: IsoUtc
  updatedAt: IsoUtc
  deletedAt: IsoUtc | null
}
/** 게시글 반응 이모지(하트 하나 대신 여러 감정). 한 사람이 이모지마다 한 번씩 달 수 있다 */
export const COMMUNITY_REACTIONS = ["❤️", "👍", "🔥", "💪", "😂", "😮"] as const
export type CommunityReaction = (typeof COMMUNITY_REACTIONS)[number]
export interface CommunityPostReaction { postId: string; userId: string; emoji: CommunityReaction; createdAt: IsoUtc }
/** 게시글 첨부 사진(순서대로, 최대 10장). photoRef = 객체 저장소 키(uploads/community-photos/<userId>/...) */
export interface CommunityPostPhoto { postId: string; position: number; photoRef: string }
export interface ReactionCount { emoji: CommunityReaction; count: number; mine: boolean }
export interface CommunityPostComment {
  commentId: string
  postId: string
  userId: string
  body: string
  createdAt: IsoUtc
  deletedAt: IsoUtc | null
}
export interface ChatRoom {
  chatId: string
  participantA: string
  participantB: string
  lastMessage: string
  lastMessageAt: IsoUtc
  createdAt: IsoUtc
}
/** 채팅방별 내가 마지막으로 읽은 시점(안 읽은 메시지 표시용). 행이 없으면 아직 한 번도 읽지 않음 */
export interface ChatRead {
  chatId: string
  userId: string
  lastReadAt: IsoUtc
}
export interface ChatMessage {
  messageId: string
  chatId: string
  senderId: string
  body: string
  createdAt: IsoUtc
}
export interface CommunityPostView extends CommunityPost {
  author: PublicUser
  /** 첨부 사진 주소(순서대로). "/media/..." 경로이며 앱이 API 원점과 합쳐 쓴다 */
  photoUrls: string[]
  /** 반응: 정해진 이모지 순서, 하나 이상 달린 것만 */
  reactions: ReactionCount[]
  commentCount: number
}
export interface CommunityCommentView extends CommunityPostComment {
  author: PublicUser
  mine: boolean
}
export interface ChatSummary extends ChatRoom {
  otherUser: PublicUser
  /** 상대가 보낸 메시지 중 아직 읽지 않은 것이 있음(마지막 메시지 시각 > 내가 읽은 시각) */
  unread: boolean
}
export interface ChatMessageView extends ChatMessage {
  sender: PublicUser
  mine: boolean
}

// ── 화면용 합성 뷰 ───────────────────────────────────────
export interface PublicUser {
  userId: string
  displayName: string
  avatarUrl: string | null
  bio: string
}
export interface ProfileStats {
  followers: number
  following: number
  visitedFacilities: number // 이용 완료(usage COMPLETED) 고유 시설 수
  reviews: number // PUBLISHED 리뷰 수
}

/** 피드 아이템 = 공개된 리뷰 1건 + 작성자 + 시설 + 반응 */
export interface FeedItem {
  review: Pick<Review, "reviewId" | "bookingId" | "facilityId" | "spaceId" | "rating" | "tags" | "body" | "createdAt" | "reply">
  author: PublicUser
  facility: Pick<FacilitySummary, "facilityId" | "name" | "regionLabel" | "sports" | "imageUrls" | "ratingAvg" | "reviewCount">
  spaceName: string
  visitedAt: IsoUtc // 이용한 슬롯 시작시각(검증된 방문일)
  photoUrls: string[] // 리뷰 사진(없으면 빈 배열 — 시설 사진으로 대체하지 않는다)
  likeCount: number
  commentCount: number
  likedByMe: boolean
  authorFollowedByMe: boolean
  facilitySavedByMe: boolean
}
export interface FeedRes {
  items: FeedItem[]
  nextCursor: string | null
}
export interface PublicProfileRes {
  user: PublicUser
  profile: Pick<UserProfile, "regionCode" | "favoriteSports">
  stats: ProfileStats
  isMe: boolean
  followedByMe: boolean
}
export interface CommentView extends Pick<ReviewComment, "commentId" | "reviewId" | "body" | "createdAt"> {
  author: PublicUser
  mine: boolean
}

// ── 라우트 (모두 x-ownd-user 필요) ───────────────────────
// GET    /api/feed?tab=recommended|following&cursor=        → FeedRes
//        recommended: 내 활동 지역 또는 관심 종목이 맞는 PUBLISHED 리뷰(내 것 제외), following: 팔로우한 사람의 리뷰. 둘 다 createdAt 내림차순, 20개씩
// GET    /api/facilities/:facilityId/reviews?cursor=        → FeedRes  (시설 상세의 후기 목록 — 같은 FeedItem 모양)
// GET    /api/users/:userId/profile                         → PublicProfileRes
// GET    /api/users/:userId/reviews?cursor=                 → FeedRes
// GET    /api/users/:userId/followers | /following          → { items: Array<PublicUser & { followedByMe: boolean }> }
// POST   /api/users/:userId/follow                          → PublicProfileRes (멱등)
// DELETE /api/users/:userId/follow                          → PublicProfileRes (멱등)
// GET    /api/me/profile                                    → PublicProfileRes & { profile: UserProfile }
// PATCH  /api/me/profile        UpdateProfileReq            → PublicProfileRes
// POST   /api/reviews/:reviewId/like  | DELETE              → { likeCount, likedByMe } (멱등)
// GET    /api/reviews/:reviewId/comments                    → { items: CommentView[] }
// POST   /api/reviews/:reviewId/comments  { body }          → CommentView
// DELETE /api/comments/:commentId                           → { ok: true } (본인만)
// GET    /api/me/saved                                      → { items: FacilitySummary[] }
// POST   /api/facilities/:facilityId/save | DELETE          → { saved: boolean } (멱등)
// POST   /api/uploads/review-photo  UploadPhotoReq          → { photoRef, url }  (ObjectStorage에 저장. 리뷰 작성 시 photoRefs로 전달)
// 정적 파일: GET /media/<경로>  — 시설 이미지(시드)·업로드 사진. FacilitySummary.imageUrls·photoUrls는 "/media/..." 경로이며 앱이 API 원점과 합쳐 쓴다.
// GET    /api/community/posts?category=&cursor=      → { items, nextCursor } (최신순, 20개)
// GET    /api/me/community-posts?cursor=              → { items, nextCursor } (내 게시글만, 최신순, 20개)
// POST   /api/uploads/community-photo UploadPhotoReq   → { photoRef, url } (글쓰기 전에 사진마다 올린다)
// POST   /api/community/posts { category,title,body,photoRefs? } → CommunityPostView (사진 최대 10장, 내가 올린 것만)
// GET    /api/community/posts/:postId                 → CommunityPostView
// PATCH  /api/community/posts/:postId { category,title,body } → CommunityPostView (작성자만, 사진 유지)
// DELETE /api/community/posts/:postId                 → { ok:true } (작성자만, soft delete)
// POST   /api/community/posts/:postId/reactions { emoji, on } → { reactions } (멱등: on=true 달기, false 떼기)
// GET    /api/community/posts/:postId/comments        → { items: CommunityCommentView[] }
// POST   /api/community/posts/:postId/comments {body} → CommunityCommentView
// DELETE /api/community/posts/:postId/comments/:commentId → { ok:true } (댓글 작성자만, soft delete)
// GET    /api/users/search?q=닉네임                   → { items: PublicUser[] } (로그인 필수, 부분 일치, 본인·비활성 제외, 최대 20명)
// GET    /api/me/chats                                → { items: ChatSummary[] }
// POST   /api/chats { userId }                       → ChatSummary (1:1, 동일 사용자 쌍은 기존 방 반환)
// GET    /api/chats/:chatId/messages                 → { items: ChatMessageView[] } (최근 100개, 참여자만)
// POST   /api/chats/:chatId/messages {body}          → ChatMessageView (참여자만)
// POST   /api/chats/:chatId/read                     → { ok:true } (참여자만, 지금 마지막 메시지까지 읽음 처리)
export interface UpdateProfileReq {
  displayName?: string
  bio?: string
  regionCode?: string | null
  favoriteSports?: string[]
}
export const MAX_REVIEW_PHOTO_BYTES = 2_500_000
export interface UploadPhotoReq {
  contentType: "image/jpeg" | "image/png" | "image/webp"
  base64: string // 최대 2.5MB(디코딩 후)
}
