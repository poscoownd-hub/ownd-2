// 채팅 상대 검색: 닉네임으로 찾고 기존 1:1 채팅 생성 API로 대화를 연다.
import { useState } from "react"
import { View } from "react-native"
import { router } from "expo-router"
import type { PublicUser } from "@ownd/core/contract"
import { Button, ErrorState, ListRow, LoadingState, TextField, Txt, radius, space, useToast } from "@ownd/ui"
import { api, errorMessage, isUnreachable, media } from "../../lib/api"
import { useApi } from "../../lib/useApi"

export function ChatUserSearch() {
  const toast = useToast()
  const [query, setQuery] = useState("")
  const [term, setTerm] = useState("")
  const [opening, setOpening] = useState(false)
  const results = useApi(term ? () => api.searchChatUsers(term) : null, ["chat-user-search", term], { followSync: false })
  const search = () => {
    const next = query.trim()
    if (next && next === term) results.reload()
    else setTerm(next)
  }
  const openChat = async (user: PublicUser) => {
    if (opening) return
    setOpening(true)
    try {
      const room = await api.startChat(user.userId)
      router.push({ pathname: "/chat/[chatId]", params: { chatId: room.chatId, name: room.otherUser.displayName } })
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setOpening(false)
    }
  }
  return (
    <View style={{ gap: space.sm, marginBottom: space.lg }}>
      <View style={{ position: "relative" }}>
        <TextField
          value={query}
          onChangeText={setQuery}
          placeholder="닉네임으로 사용자 검색"
          accessibilityLabel="채팅 상대 닉네임 검색"
          style={{ borderRadius: radius.round, paddingRight: 88 }}
          returnKeyType="search"
          maxLength={20}
          autoCapitalize="none"
          autoCorrect={false}
          onSubmitEditing={search}
        />
        <Button
          label="검색"
          onPress={search}
          disabled={!query.trim()}
          size="sm"
          style={{ position: "absolute", right: 6, top: 6, minHeight: 32, paddingHorizontal: 12, borderRadius: radius.round }}
        />
      </View>
      {term ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Txt variant="smallStrong">사용자 검색 결과</Txt>
            <Button kind="ghost" label="검색 닫기" onPress={() => { setTerm(""); setQuery("") }} />
          </View>
          {results.loading ? <LoadingState /> : results.error ? (
            <ErrorState offline={isUnreachable(results.error)} message={errorMessage(results.error)} onRetry={results.reload} />
          ) : results.data?.items.length ? results.data.items.map((user) => (
            <ListRow key={user.userId} title={user.displayName} subtitle={user.bio || "눌러서 대화 시작"} thumbnail={media(user.avatarUrl)} chevron disabled={opening} onPress={() => void openChat(user)} />
          )) : <Txt variant="small" tone="secondary">일치하는 닉네임이 없어요.</Txt>}
        </>
      ) : null}
    </View>
  )
}
