// 지역 사전 기반 지오코더 (개발용). 사전에 없으면 null — 좌표를 만들어내지 않는다.
import type { Geocoder } from "../../ports/external.ts"
import { REGIONS } from "../../contract/taxonomy.ts"

export class DictionaryGeocoder implements Geocoder {
  async resolveRegion(text: string) {
    const t = text.trim()
    let best: { regionCode: string; label: string; center: { lat: number; lng: number }; len: number } | null = null
    for (const [code, r] of Object.entries(REGIONS)) {
      for (const a of r.aliases) {
        if (t.includes(a) && (!best || a.length > best.len)) best = { regionCode: code, label: r.label, center: r.center, len: a.length }
      }
    }
    return best ? { regionCode: best.regionCode, label: best.label, center: best.center } : null
  }
}
