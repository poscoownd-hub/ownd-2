// 기기 위치(앞에서 쓸 때만). 공식: https://docs.expo.dev/versions/latest/sdk/location/ (Expo SDK 57 expo-location)
// - 권한은 버튼을 눌렀을 때만 요청(앱 시작 시 요청하지 않음). 백그라운드 위치·정밀 위치는 쓰지 않는다(app.json에서 차단, 대략 위치로 충분).
// - 신선한 현재 위치를 먼저 요청하고, 위치 고정이 실패하면 1분 이내 캐시만 대체로 쓴다. 최대 대기 15초.
// - 서버로는 검색 기준 좌표(searchCenter)로만 보낸다. 위치 기록을 따로 저장하지 않는다.
import * as Location from "expo-location"
import type { GeoPoint } from "@ownd/core/contract"

type LocateResult = { ok: true; point: GeoPoint } | { ok: false; reason: string; canAskAgain: boolean }

export async function locateMe(): Promise<LocateResult> {
  try {
    if (!(await Location.hasServicesEnabledAsync())) return { ok: false, reason: "기기의 위치 서비스가 꺼져 있어요. 설정에서 켜주세요.", canAskAgain: true }
    const perm = await Location.requestForegroundPermissionsAsync()
    if (perm.status !== "granted") return { ok: false, reason: "위치 권한이 없어 내 위치를 쓸 수 없어요. 지역을 직접 고르거나 설정에서 권한을 허용해주세요.", canAskAgain: perm.canAskAgain }
    const last = await Location.getLastKnownPositionAsync({ maxAge: 60_000, requiredAccuracy: 3000 })
    let timer: ReturnType<typeof setTimeout> | undefined
    let pos: Location.LocationObject
    try {
      pos = await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("위치 확인 시간이 초과됐어요.")), 15_000)
        }),
      ])
    } catch (e) {
      if (!last) throw e
      pos = last
    } finally {
      if (timer) clearTimeout(timer)
    }
    const { latitude: lat, longitude: lng } = pos.coords
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { ok: false, reason: "위치를 확인하지 못했어요.", canAskAgain: true }
    return { ok: true, point: { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 } }
  } catch (e) {
    return { ok: false, reason: `위치를 확인하지 못했어요${e instanceof Error && e.message ? ` (${e.message.slice(0, 80)})` : ""}.`, canAskAgain: true }
  }
}
