// 1:1 채팅방. 새 메시지는 동기화 버전(3초 폴링)이 바뀌면 다시 조회해 들어온다. 화면이 보이는 동안 마지막 메시지까지 읽음 처리한다.
import { useEffect, useRef } from "react"
import { ScrollView, View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { ErrorState, LoadingState, MessageThread, PAGE_PADDING, Screen, TopBar, Txt, space, useToast } from "@ownd/ui"
import { ChatComposer } from "../../components/community/ChatComposer"
import { param } from "../../components/nav"
import { api, errorMessage, isUnreachable } from "../../lib/api"
import { useFocused } from "../../lib/useFocused"
import { useSession } from "../../lib/session"
import { useApi } from "../../lib/useApi"

export default function ChatRoom() {
  const params = useLocalSearchParams<{ chatId: string; name?: string }>()
  const chatId = param(params.chatId) ?? ""
  const session = useSession()
  const toast = useToast()
  const focused = useFocused()
  const scroll = useRef<ScrollView>(null)
  const messages = useApi(session && chatId ? () => api.chatMessages(chatId) : null, ["chat-messages", chatId, session?.user.userId])
  const chats = useApi(session ? () => api.myChats() : null, ["my-chats", session?.user.userId])
  const items = messages.data?.items ?? []
  const lastId = items.at(-1)?.messageId ?? null
  const markedId = useRef<string | null>(null)
  // 보이는 동안 새 마지막 메시지가 생기면 읽음 처리(같은 메시지는 한 번만)
  useEffect(() => {
    if (!focused || !lastId || markedId.current === lastId) return
    markedId.current = lastId
    api.markChatRead(chatId).catch(() => {
      markedId.current = null
    })
  }, [focused, lastId, chatId])
  const send = async (body: string) => {
    try {
      await api.sendChatMessage(chatId, body)
      messages.reload()
      return true
    } catch (e) {
      toast(errorMessage(e))
      return false
    }
  }
  const title = chats.data?.items.find((chat) => chat.chatId === chatId)?.otherUser.displayName ?? items.find((m) => !m.mine)?.sender.displayName ?? param(params.name) ?? "채팅"
  return (
    <Screen
      scroll={false}
      contentStyle={{ paddingHorizontal: 0 }}
      header={<TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace({ pathname: "/community", params: { view: "chat" } }))} backIcon={ChevronLeft} title={title} />}
      footer={
        session && !messages.error ? (
          <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.sm }}>
            <ChatComposer onSend={send} />
          </View>
        ) : null
      }
    >
      {messages.loading ? (
        <LoadingState />
      ) : messages.error ? (
        <View style={{ padding: PAGE_PADDING }}>
          <ErrorState offline={isUnreachable(messages.error)} message={errorMessage(messages.error)} onRetry={messages.reload} />
        </View>
      ) : (
        <ScrollView
          ref={scroll}
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: PAGE_PADDING, flexGrow: 1, justifyContent: items.length ? "flex-end" : "center" }}
          keyboardShouldPersistTaps="handled"
          // 새 메시지가 붙으면 맨 아래로
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
        >
          {items.length ? (
            <MessageThread
              messages={items.map((m) => ({
                id: m.messageId,
                mine: m.mine,
                author: m.mine ? "나" : m.sender.displayName,
                body: m.body,
                at: new Date(m.createdAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }),
              }))}
            />
          ) : (
            <View style={{ alignItems: "center", gap: space.xs }}>
              <Txt variant="bodyStrong">첫 메시지를 보내보세요</Txt>
              <Txt variant="small" tone="secondary">{title}님과의 1:1 대화예요.</Txt>
            </View>
          )}
        </ScrollView>
      )}
    </Screen>
  )
}
