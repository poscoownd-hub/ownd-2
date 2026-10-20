// 사진 고르기·올리기(커뮤니티 글쓰기용). expo-image-picker → base64 → 업로드 함수 → photoRef.
// 형식은 실제 바이트 시그니처로 판별한다(Android·iOS 선택기는 base64를 JPEG로 다시 인코딩할 수 있음 — 서버도 시그니처로 검사).
import * as ImagePicker from "expo-image-picker"
import type { UploadPhotoReq } from "@ownd/core/contract"
import { MAX_REVIEW_PHOTO_BYTES } from "@ownd/core/contract"
import { errorMessage } from "./api"

export interface PickedPhoto {
  localUri: string
  photoRef: string | null
  uploading: boolean
  error: string | null
}

function sniff(base64: string): UploadPhotoReq["contentType"] | null {
  const b = base64.replace(/^data:[^;]+;base64,/, "").replace(/\s/g, "")
  if (b.startsWith("/9j/")) return "image/jpeg"
  if (b.startsWith("iVBORw0KGgo")) return "image/png"
  if (b.startsWith("UklGR") && b.slice(12, 16) === "RUJQ") return "image/webp"
  return null
}

/** 선택기를 열어 남은 장수만큼 고르게 한다. 새로 고른 사진 목록(올리기 전)과 원본 자산을 돌려준다 */
export async function pickPhotos(left: number, already: string[]): Promise<ImagePicker.ImagePickerAsset[]> {
  if (left <= 0) return []
  const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: left, base64: true, quality: 0.7 })
  if (res.canceled || !res.assets?.length) return []
  const seen = new Set(already)
  return res.assets
    .filter((a) => {
      if (seen.has(a.uri)) return false
      seen.add(a.uri)
      return true
    })
    .slice(0, left)
}

/** 한 장 올리기. 성공하면 photoRef, 실패하면 화면에 보일 문구 */
export async function uploadPicked(a: ImagePicker.ImagePickerAsset, upload: (req: UploadPhotoReq) => Promise<{ photoRef: string }>): Promise<{ photoRef: string } | { error: string }> {
  const base64 = a.base64 ?? (a.uri.startsWith("data:") ? a.uri : null)
  const contentType = base64 ? sniff(base64) : null
  if (!base64 || !contentType) return { error: "JPG·PNG·WEBP 사진만 올릴 수 있어요" }
  const clean = base64.replace(/^data:[^;]+;base64,/, "").replace(/\s/g, "")
  if ((clean.length * 3) / 4 - (clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0) > MAX_REVIEW_PHOTO_BYTES) return { error: "사진은 2.5MB 이하만 올릴 수 있어요" }
  try {
    return { photoRef: (await upload({ contentType, base64 })).photoRef }
  } catch (e) {
    return { error: errorMessage(e) }
  }
}
