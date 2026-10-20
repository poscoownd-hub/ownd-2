// 1:1 채팅방 전용 입력 바. 문의 화면의 공용 ThreadComposer는 변경하지 않는다.
import { useRef, useState } from "react"
import { ActivityIndicator, Platform, Pressable, TextInput, View } from "react-native"
import { ArrowUp } from "lucide-react-native"
import { color, fontFamily, useFontFamily } from "@ownd/ui"

export function ChatComposer({ onSend }: { onSend: (body: string) => Promise<boolean> }) {
  const family = useFontFamily()
  const [body, setBody] = useState("")
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false)
  const [height, setHeight] = useState(44)
  const canSend = !!body.trim() && !sending
  const send = async () => {
    const text = body.trim()
    if (!text || inFlight.current) return
    inFlight.current = true
    setSending(true)
    try {
      if (await onSend(text)) { setBody(""); setHeight(44) }
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 4, minHeight: 52, padding: 4, borderRadius: 28, backgroundColor: color.bgSubtle, borderWidth: 1, borderColor: color.border }}>
      <TextInput
        value={body}
        onChangeText={setBody}
        placeholder="메시지를 입력하세요"
        placeholderTextColor={color.textTertiary}
        accessibilityLabel="메시지"
        multiline
        maxLength={1000}
        editable={!sending}
        textAlignVertical="top"
        onContentSizeChange={(event) => setHeight(Math.min(112, Math.max(44, event.nativeEvent.contentSize.height)))}
        style={[{ flex: 1, minWidth: 0, height, fontFamily: family ?? fontFamily, fontSize: 15, lineHeight: 22, paddingHorizontal: 14, paddingVertical: 11, color: color.text }, Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null]}
      />
      <Pressable
        onPress={() => void send()}
        disabled={!canSend}
        accessibilityRole="button"
        accessibilityLabel="메시지 보내기"
        accessibilityState={{ disabled: !canSend, busy: sending }}
        style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: canSend || sending ? color.text : color.border, opacity: pressed ? 0.75 : 1 })}
      >
        {sending ? <ActivityIndicator size="small" color={color.bg} /> : <ArrowUp size={21} strokeWidth={2.4} color={canSend ? color.bg : color.textTertiary} />}
      </Pressable>
    </View>
  )
}
