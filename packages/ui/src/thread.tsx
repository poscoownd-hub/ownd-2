// (v6 D5) 문의 스레드(표시 전용, 두 앱 공용): 메시지 블록 목록 + 입력. 서버 호출은 앱이 onSend에서 한다.
import { useState } from "react"
import { View } from "react-native"
import { Button, TextField } from "./controls"
import { Callout } from "./blocks"
import { Row, Txt } from "./primitives"
import { color, radius, space } from "./tokens"

export interface ThreadMessage {
  id: string
  /** 보는 사람 쪽 메시지면 true(오른쪽 회색 면) */
  mine: boolean
  author: string
  body: string
  at: string
}

export function MessageThread({ messages }: { messages: ThreadMessage[] }) {
  return (
    <View style={{ gap: space.sm }}>
      {messages.map((m) => (
        <View
          key={m.id}
          style={{
            alignSelf: m.mine ? "flex-end" : "flex-start",
            maxWidth: "88%",
            paddingHorizontal: space.md,
            paddingVertical: space.sm,
            borderRadius: radius.block,
            backgroundColor: m.mine ? color.bgSubtle : color.bg,
            borderWidth: m.mine ? 0 : 1,
            borderColor: color.border,
          }}
        >
          <Row justify="space-between" gap={space.sm}>
            <Txt variant="caption" tone="secondary">
              {m.author}
            </Txt>
            <Txt variant="caption" tone="tertiary">
              {m.at}
            </Txt>
          </Row>
          <Txt variant="small" style={{ marginTop: space.xxs }}>
            {m.body}
          </Txt>
        </View>
      ))}
    </View>
  )
}

/** 입력 + 보내기. closed면 안내만 보인다 */
export function ThreadComposer({ onSend, busy, closed, placeholder, closedText }: { onSend: (body: string) => Promise<boolean>; busy?: boolean; closed?: boolean; placeholder: string; closedText: string }) {
  const [body, setBody] = useState("")
  if (closed) return <Callout emoji="🔒" tone="gray">{closedText}</Callout>
  const send = async () => {
    const t = body.trim()
    if (!t) return
    if (await onSend(t)) setBody("")
  }
  return (
    <View>
      <TextField value={body} onChangeText={setBody} multiline maxLength={1000} placeholder={placeholder} editable={!busy} accessibilityLabel="메시지" />
      <Button full label="보내기" busy={busy} disabled={!body.trim()} onPress={() => void send()} />
    </View>
  )
}
