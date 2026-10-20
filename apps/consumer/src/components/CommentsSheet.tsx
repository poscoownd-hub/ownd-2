// 후기 댓글 시트: 목록(서버 순서) + 입력. 삭제는 본인 댓글만(서버가 mine으로 알려줌).
import { useEffect, useRef, useState } from "react"
import { View } from "react-native"
import type { CommentView } from "@ownd/core/contract"
import { Avatar, Button, Divider, EmptyState, ErrorState, LoadingState, Row, Sheet, TextField, Txt, space, useChangeEdge, useOpenEdge, useToast } from "@ownd/ui"
import { api, errorMessage, isUnreachable, media } from "../lib/api"
import { useApi } from "../lib/useApi"
import { ago } from "../lib/format"
import { openUser } from "./nav"

export function CommentsSheet({ reviewId, open, onClose, onCountChange }: { reviewId: string; open: boolean; onClose: () => void; onCountChange?: (n: number) => void }) {
  const toast = useToast()
  // 목록은 공용 조회 훅(대상 키 = 리뷰, 늦은 응답 무시·동기화 갱신)
  const list = useApi(open ? () => api.comments(reviewId) : null, ["comments", reviewId])
  const items: CommentView[] | null = list.data?.items ?? null
  const error = list.error
  const load = list.reload
  const [body, setBody] = useState("")
  const [busy, setBusy] = useState(false)
  // 시트를 열 때마다(또는 다른 리뷰로 바뀌면) 새 작성 세션 — 이전 세션의 늦은 전송 결과가 새 초안을 지우지 않게 한다
  const [sessionNo, setSessionNo] = useState(0)
  const opened = useOpenEdge(open)
  const switched = useChangeEdge(reviewId)
  if (opened || switched) {
    setSessionNo((n) => n + 1)
    setBody("")
    setBusy(false)
  }
  const latestSession = useRef(sessionNo)
  useEffect(() => {
    latestSession.current = sessionNo
  })
  const countCb = useRef(onCountChange)
  useEffect(() => {
    countCb.current = onCountChange
  })
  useEffect(() => {
    if (items) countCb.current?.(items.length)
  }, [items])
  const send = async () => {
    const text = body.trim()
    if (!text || busy || !open) return
    const mine = sessionNo
    setBusy(true)
    try {
      await api.addComment(reviewId, text)
      if (mine !== latestSession.current) return
      setBody("")
      load()
    } catch (e) {
      if (mine === latestSession.current) toast(errorMessage(e))
    } finally {
      if (mine === latestSession.current) setBusy(false)
    }
  }
  const remove = async (id: string) => {
    try {
      await api.deleteComment(id)
      load()
    } catch (e) {
      toast(errorMessage(e))
    }
  }
  return (
    <Sheet
      visible={open}
      onClose={onClose}
      title={`댓글${items ? ` ${items.length}` : ""}`}
      footer={
        <Row gap={space.sm} align="flex-start">
          <View style={{ flex: 1 }}>
            <TextField placeholder="댓글 남기기 (300자 이내)" value={body} onChangeText={setBody} maxLength={300} onSubmitEditing={() => void send()} />
          </View>
          <Button label="등록" onPress={() => void send()} busy={busy} disabled={!body.trim()} />
        </Row>
      }
    >
      {error ? (
        <ErrorState offline={isUnreachable(error)} message={errorMessage(error)} onRetry={load} />
      ) : !items ? (
        <LoadingState />
      ) : items.length === 0 ? (
        <EmptyState emoji="💬" title="아직 댓글이 없어요" description="첫 댓글을 남겨보세요." />
      ) : (
        items.map((c, i) => (
          <View key={c.commentId}>
            {i > 0 ? <Divider /> : null}
            <Row align="flex-start" gap={space.sm} style={{ paddingVertical: space.sm }}>
              <Avatar name={c.author.displayName} uri={media(c.author.avatarUrl)} size={28} />
              <View style={{ flex: 1, gap: 2 }}>
                <Row gap={space.xs}>
                  <Txt
                    variant="smallStrong"
                    onPress={() => {
                      onClose()
                      openUser(c.author.userId)
                    }}
                  >
                    {c.author.displayName}
                  </Txt>
                  <Txt variant="caption" tone="tertiary">
                    {ago(c.createdAt)}
                  </Txt>
                </Row>
                <Txt variant="small">{c.body}</Txt>
              </View>
              {c.mine ? <Button kind="ghost" size="sm" label="삭제" onPress={() => void remove(c.commentId)} /> : null}
            </Row>
          </View>
        ))
      )}
    </Sheet>
  )
}
