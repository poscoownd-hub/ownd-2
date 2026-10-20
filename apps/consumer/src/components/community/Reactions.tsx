// 게시글 이모지 반응: 상세에서는 6개 이모지를 모두 보여 눌러 달고 떼고, 목록·홈 카드에서는 달린 반응만 요약한다.
import { useState } from "react"
import { Pressable, View } from "react-native"
import { COMMUNITY_REACTIONS, type CommunityReaction, type ReactionCount } from "@ownd/core/contract"
import { Txt, color, space, useToast } from "@ownd/ui"
import { api, errorMessage } from "../../lib/api"

/** 상세용: 누르면 바로 반영(낙관적)하고 서버 결과로 맞춘다 */
export function ReactionBar({ postId, reactions, onChanged }: { postId: string; reactions: ReactionCount[]; onChanged?: (next: ReactionCount[]) => void }) {
  const toast = useToast()
  const [local, setLocal] = useState<{ base: ReactionCount[]; value: ReactionCount[] } | null>(null)
  const shown = local && local.base === reactions ? local.value : reactions
  const [pending, setPending] = useState<CommunityReaction | null>(null)
  const toggle = async (emoji: CommunityReaction) => {
    const cur = shown.find((r) => r.emoji === emoji)
    const on = !cur?.mine
    const optimistic = COMMUNITY_REACTIONS.map((e) => {
      const r = shown.find((x) => x.emoji === e) ?? { emoji: e, count: 0, mine: false }
      return e === emoji ? { emoji: e, count: r.count + (on ? 1 : -1), mine: on } : r
    }).filter((r) => r.count > 0)
    setLocal({ base: reactions, value: optimistic })
    setPending(emoji)
    try {
      const res = await api.reactToCommunityPost(postId, emoji, on)
      setLocal({ base: reactions, value: res.reactions })
      onChanged?.(res.reactions)
    } catch (e) {
      setLocal(null)
      toast(errorMessage(e))
    } finally {
      setPending(null)
    }
  }
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }} accessibilityLabel="반응 달기">
      {COMMUNITY_REACTIONS.map((emoji) => {
        const r = shown.find((x) => x.emoji === emoji)
        const mine = !!r?.mine
        return (
          <Pressable
            key={emoji}
            onPress={() => void toggle(emoji)}
            disabled={pending === emoji}
            accessibilityRole="button"
            accessibilityState={{ selected: mine }}
            accessibilityLabel={`${emoji} 반응 ${r?.count ?? 0}개${mine ? ", 내가 단 반응" : ""}`}
            style={({ pressed }) => ({
              minWidth: 52,
              height: 34,
              paddingHorizontal: 10,
              borderRadius: 17,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              borderWidth: mine ? 2 : 1,
              borderColor: mine ? color.text : color.border,
              backgroundColor: mine ? color.bgSubtle : color.bg,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Txt style={{ fontSize: 16 }}>{emoji}</Txt>
            {r ? <Txt variant="caption" style={{ fontWeight: mine ? "700" : "500" }}>{r.count}</Txt> : null}
          </Pressable>
        )
      })}
    </View>
  )
}

/** 목록·카드용 요약: 달린 반응만 "🔥 3 ❤️ 1" */
export function ReactionSummary({ reactions }: { reactions?: ReactionCount[] }) {
  const items = Array.isArray(reactions) ? reactions : []
  if (!items.length) return null
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {items.map((r) => (
        <Txt key={r.emoji} variant="caption" tone={r.mine ? "default" : "secondary"} style={{ fontWeight: r.mine ? "700" : "400" }}>
          {r.emoji} {r.count}
        </Txt>
      ))}
    </View>
  )
}
