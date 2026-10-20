import type { ApiClient } from "@ownd/core/client"
import { createOwnerSampleData } from "./ownerSample.ts"

/** 샘플 모드의 모든 호출은 여기서 끝낸다. 미지원 기능도 운영 API로 우회하지 않는다. */
export function createOwnerSampleClient(live: ApiClient, isSample: () => boolean, now: () => Date = () => new Date()): ApiClient {
  let data: ReturnType<typeof createOwnerSampleData> | undefined
  const sample = () => {
    const at = now()
    const today = new Date(at.getTime() + 9 * 3600000).toISOString().slice(0, 10)
    if (!data || data.today !== today) data = createOwnerSampleData(at)
    return data
  }
  const readOnly = async () => { throw new Error("샘플 예시는 읽기 전용이에요. 실제 저장·승인·답변은 로그아웃 후 내 계정으로 시작해주세요.") }
  const owner = new Proxy(live.owner, {
    get(_target, key) {
      const methods = sample().owner
      return Object.hasOwn(methods, key) ? Reflect.get(methods, key) : readOnly
    },
  })
  return new Proxy(live, {
    get(target, key, receiver) {
      if (!isSample()) return Reflect.get(target, key, receiver)
      if (key === "owner") return owner
      if (key === "syncVersion") return async () => ({ version: 1 })
      if (key === "devStatus") return async () => ({ adapters: { store: "sample-local", objectStorage: "sample-local", judge: "sample-labeled-example", pg: "sample-no-charge", geocoder: "sample-local" }, config: { platformFeeKrw: 0, bookingHoldMinutes: 10, metricsMinSample: sample().minSample }, clockOffsetMinutes: 0, serverNow: sample().referenceAt })
      if (key === "mediaUrl") return () => null
      return readOnly
    },
  })
}
