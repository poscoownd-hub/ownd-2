// 후기 작성: 별점 → 태그(디자인 원문 6개) → 본문 → 사진(최대 4장, expo-image-picker → base64 → uploadReviewPhoto → createReview.photoRefs).
// 작성 가능 여부(이용 완료 예약 1건당 1개)·게시 상태는 서버가 판단한다.
import { useState } from "react"
import { Image, Pressable, View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import * as ImagePicker from "expo-image-picker"
import { ChevronLeft, ImagePlus, X } from "lucide-react-native"
import type { UploadPhotoReq } from "@ownd/core/contract"
import { REVIEW_TAGS, MAX_REVIEW_PHOTO_BYTES } from "@ownd/core/contract"
import { Button, Callout, Chip, ErrorState, Icon, LoadingState, PAGE_PADDING, Row, Screen, Section, TextField, TopBar, Txt, color, radius, space, useToast } from "@ownd/ui"
import { param } from "../../components/nav"
import { StarInput } from "../../components/Stars"
import { api, errorMessage, isUnreachable, newKey } from "../../lib/api"
import { dateLabel } from "../../lib/format"
import { sportEmoji } from "../../lib/labels"
import { useApi } from "../../lib/useApi"

interface Photo {
  localUri: string
  photoRef: string | null
  uploading: boolean
  error: string | null
}
const MAX_PHOTOS = 4
const OK_TYPES: UploadPhotoReq["contentType"][] = ["image/jpeg", "image/png", "image/webp"]

/** 실제 바이트 시그니처(base64 앞부분)로 형식 판별. Android·iOS 선택기는 base64를 JPEG로 다시 인코딩해 주므로
 *  원본 mimeType(PNG·HEIC 등)과 다를 수 있다 — 서버도 시그니처로 검사한다 */
export function sniffBase64Type(base64: string): UploadPhotoReq["contentType"] | null {
  const b = base64.replace(/^data:[^;]+;base64,/, "").replace(/\s/g, "")
  if (b.startsWith("/9j/")) return "image/jpeg"
  if (b.startsWith("iVBORw0KGgo")) return "image/png"
  if (b.startsWith("UklGR") && b.slice(12, 16) === "RUJQ") return "image/webp" // "RIFF" … "WEBP"(8~11바이트)
  return null
}

function contentTypeOf(a: ImagePicker.ImagePickerAsset): UploadPhotoReq["contentType"] | null {
  const sniffed = a.base64 ? sniffBase64Type(a.base64) : a.uri.startsWith("data:") ? sniffBase64Type(a.uri) : null
  if (sniffed) return sniffed
  const m = (a.mimeType ?? a.uri.match(/^data:([^;]+);/)?.[1] ?? "").toLowerCase()
  if ((OK_TYPES as string[]).includes(m)) return m as UploadPhotoReq["contentType"]
  const name = (a.fileName ?? a.uri).toLowerCase()
  if (/\.jpe?g($|\?)/.test(name)) return "image/jpeg"
  if (/\.png($|\?)/.test(name)) return "image/png"
  if (/\.webp($|\?)/.test(name)) return "image/webp"
  return null
}

export default function WriteReview() {
  const p = useLocalSearchParams<{ bookingId: string }>()
  const bookingId = param(p.bookingId) ?? ""
  const toast = useToast()
  const b = useApi(() => api.getBooking(bookingId), ["booking", bookingId], { followSync: false })
  const [rating, setRating] = useState(0)
  const [tags, setTags] = useState<string[]>([])
  const [body, setBody] = useState("")
  const [photos, setPhotos] = useState<Photo[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [key] = useState(newKey)

  const upload = async (a: ImagePicker.ImagePickerAsset) => {
    const ct = contentTypeOf(a)
    const base64 = a.base64 ?? (a.uri.startsWith("data:") ? a.uri : null)
    const localUri = a.uri
    if (!ct || !base64) {
      setPhotos((ps) => ps.map((x) => (x.localUri === localUri ? { ...x, uploading: false, error: "JPG·PNG·WEBP 사진만 올릴 수 있어요" } : x)))
      return
    }
    const clean = base64.replace(/^data:[^;]+;base64,/, "").replace(/\s/g, "")
    if (clean.length * 3 / 4 - (clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0) > MAX_REVIEW_PHOTO_BYTES) {
      setPhotos((ps) => ps.map((x) => x.localUri === localUri ? { ...x, uploading: false, error: "사진은 2.5MB 이하만 올릴 수 있어요" } : x))
      return
    }
    try {
      const res = await api.uploadReviewPhoto({ contentType: ct, base64 })
      setPhotos((ps) => ps.map((x) => (x.localUri === localUri ? { ...x, photoRef: res.photoRef, uploading: false } : x)))
    } catch (e) {
      setPhotos((ps) => ps.map((x) => (x.localUri === localUri ? { ...x, uploading: false, error: errorMessage(e) } : x)))
    }
  }

  const pick = async () => {
    const left = MAX_PHOTOS - photos.length
    if (left <= 0) return
    try {
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: left, base64: true, quality: 0.7 })
      if (res.canceled || !res.assets?.length) return
      const seen = new Set(photos.map((p) => p.localUri))
      const assets = res.assets.filter((a) => {
        if (seen.has(a.uri)) return false
        seen.add(a.uri)
        return true
      }).slice(0, left)
      setPhotos((ps) => [...ps, ...assets.map((a) => ({ localUri: a.uri, photoRef: null, uploading: true, error: null }))])
      for (const a of assets) void upload(a)
    } catch (e) {
      toast(errorMessage(e))
    }
  }

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.createReview(bookingId, { rating, tags, body: body.trim(), photoRefs: photos.map((x) => x.photoRef).filter((r): r is string => !!r), idempotencyKey: key })
      toast(res.review.status === "PUBLISHED" ? "후기를 올렸어요 · 피드에 보여요" : "후기를 받았어요 · 검토 후 게시돼요")
      router.replace({ pathname: "/booking/[id]", params: { id: bookingId } })
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const uploading = photos.some((x) => x.uploading)
  const header = <TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/bookings"))} backIcon={ChevronLeft} title="후기 쓰기" />
  const d = b.data
  if (!d) return <Screen header={header}>{b.error ? <ErrorState offline={isUnreachable(b.error)} message={errorMessage(b.error)} onRetry={b.reload} /> : <LoadingState />}</Screen>
  const thumb = 76

  return (
    <Screen
      header={header}
      footer={
        <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.md }}>
          <Button full label={uploading ? "사진 올리는 중…" : "후기 올리기"} busy={busy} disabled={rating === 0 || uploading || busy || photos.some((x) => !!x.error) || !!d.review || d.booking.status !== "COMPLETED" || d.usage?.status !== "COMPLETED"} onPress={() => void submit()} />
        </View>
      }
    >
      <Txt style={{ fontSize: 40, lineHeight: 48 }}>{sportEmoji(d.space.sport)}</Txt>
      <Txt variant="pageTitle" style={{ marginTop: space.xs }}>
        {d.facility.name}
      </Txt>
      <Txt variant="small" tone="secondary" style={{ marginTop: space.xs, marginBottom: space.lg }}>
        {dateLabel(d.booking.slotStartsAt, d.facility.timezone)} 방문 · {d.space.name}
      </Txt>
      {d.review ? <Callout emoji="✅" tone="green" style={{ marginBottom: space.lg }}>이 예약에는 이미 후기를 남겼어요.</Callout> : null}
      {d.booking.status !== "COMPLETED" || d.usage?.status !== "COMPLETED" ? (
        <Callout emoji="⏳" tone="yellow" style={{ marginBottom: space.lg }}>
          사장님이 이용 완료를 확인한 예약에만 후기를 쓸 수 있어요. 올리면 서버가 거절할 수 있어요.
        </Callout>
      ) : null}

      <Section title="별점">
        <StarInput value={rating} onChange={setRating} />
      </Section>
      <Section title="어떤 점이 좋았나요?">
        <Row wrap gap={space.xs + 2}>
          {REVIEW_TAGS.map((t) => (
            <Chip key={t} label={t} selected={tags.includes(t)} onPress={() => setTags((ts) => (ts.includes(t) ? ts.filter((x) => x !== t) : [...ts, t]))} />
          ))}
        </Row>
      </Section>
      <Section title="후기">
        <TextField multiline placeholder="이용 경험을 남겨주세요. 시설·청결·주차처럼 구체적일수록 다른 분께 도움이 돼요." value={body} onChangeText={setBody} maxLength={1000} hint={`${body.length}/1000`} />
      </Section>
      <Section title="사진" caption={`최대 ${MAX_PHOTOS}장 · 장당 2.5MB · JPG·PNG·WEBP`}>
        <Row wrap gap={space.sm}>
          {photos.map((ph) => (
            <View key={ph.localUri} style={{ width: thumb, height: thumb }}>
              <Image source={{ uri: ph.localUri }} style={{ width: thumb, height: thumb, borderRadius: radius.block, backgroundColor: color.bgSubtle, opacity: ph.uploading || ph.error ? 0.5 : 1 }} />
              <Pressable
                accessibilityLabel="사진 빼기"
                onPress={() => setPhotos((ps) => ps.filter((x) => x.localUri !== ph.localUri))}
                hitSlop={10}
                style={{ position: "absolute", top: 4, right: 4, width: 22, height: 22, borderRadius: radius.round, backgroundColor: color.bg, borderWidth: 1, borderColor: color.border, alignItems: "center", justifyContent: "center" }}
              >
                <Icon as={X} size={12} tone="default" />
              </Pressable>
              {ph.uploading ? (
                <Txt variant="caption" tone="secondary" style={{ position: "absolute", bottom: 4, left: 4 }}>
                  올리는 중
                </Txt>
              ) : ph.error ? (
                <Txt variant="caption" tone="danger" style={{ position: "absolute", bottom: 4, left: 4 }}>
                  실패
                </Txt>
              ) : null}
            </View>
          ))}
          {photos.length < MAX_PHOTOS ? (
            <Pressable
              onPress={() => void pick()}
              accessibilityRole="button"
              accessibilityLabel="사진 추가"
              style={({ pressed }) => ({ width: thumb, height: thumb, borderRadius: radius.block, borderWidth: 1, borderStyle: "dashed", borderColor: color.borderStrong, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? color.bgHover : color.bg, gap: 2 })}
            >
              <Icon as={ImagePlus} size={20} tone="secondary" />
              <Txt variant="caption" tone="secondary">
                {photos.length}/{MAX_PHOTOS}
              </Txt>
            </Pressable>
          ) : null}
        </Row>
        {photos.some((x) => x.error) ? <Txt variant="caption" tone="danger" style={{ marginTop: space.xs }}>{photos.find((x) => x.error)?.error}</Txt> : null}
      </Section>
      {error ? <Callout emoji="⚠️" tone="red">{error}</Callout> : null}
      <Txt variant="caption" tone="tertiary" style={{ marginTop: space.md }}>
        후기는 “예약 방문 인증”과 함께 피드에 공개돼요. 공개되는 정보: 닉네임·별점·태그·본문·사진.
      </Txt>
    </Screen>
  )
}
