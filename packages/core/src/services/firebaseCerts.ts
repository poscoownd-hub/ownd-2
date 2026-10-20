// Firebase 공개 인증서 읽기(앱 API). 별도 non-VPC 갱신 함수가 ObjectStorage(S3) `auth/firebase-certs.json`에 쓴 사본을
// S3 Gateway Endpoint로 읽는다. 만료·없음·형식 오류면 로그인 검증을 거부한다(fail closed).
import type { ObjectStorage } from "../ports/external.ts"
import { OwndError } from "../contract/errors.ts"
import { parseCertBundle, type FirebaseCertBundle } from "../adapters/firebase/idToken.ts"

export const FIREBASE_CERTS_KEY = "auth/firebase-certs.json"

/** 모르는 kid로 저장소를 다시 읽는 최소 간격(가짜 kid로 S3를 반복 호출하지 못하게) */
export const UNKNOWN_KID_RELOAD_INTERVAL_MS = 30_000

export class FirebaseCertStore {
  private cached: FirebaseCertBundle | null = null
  private lastUnknownKidReload = Number.NEGATIVE_INFINITY
  private readonly storage: ObjectStorage
  private readonly key: string
  private readonly clock: () => Date

  constructor(storage: ObjectStorage, opts: { key?: string; clock: () => Date }) {
    this.storage = storage
    this.key = opts.key ?? FIREBASE_CERTS_KEY
    this.clock = opts.clock
  }

  /**
   * 유효한 인증서. 메모리 사본이 만료되면 저장소에서 다시 읽고, 그래도 만료·없음·형식 오류면 503(fail closed).
   * kid를 주면: 메모리 사본(유효)에 그 kid가 없을 때 저장소 최신 사본을 한 번 더 읽는다(키 회전 직후 대응, 간격 제한).
   * 다시 읽어도 없으면 그대로 돌려주고 검증기가 kid로 거절한다 — 없는 kid를 허용하지 않는다.
   */
  async certs(kid?: string | null): Promise<Record<string, string>> {
    const now = this.clock().getTime()
    if (this.cached && Date.parse(this.cached.expiresAt) > now) {
      if (!kid || Object.hasOwn(this.cached.certs, kid) || now - this.lastUnknownKidReload < UNKNOWN_KID_RELOAD_INTERVAL_MS) return this.cached.certs
      this.lastUnknownKidReload = now
      const fresh = await this.load().catch(() => null)
      // 새 사본이 유효할 때만 교체(더 오래되거나 만료된 사본으로 되돌리지 않음)
      if (fresh && Date.parse(fresh.expiresAt) > now && fresh.fetchedAt >= this.cached.fetchedAt) this.cached = fresh
      return this.cached.certs
    }
    this.cached = null
    let bundle: FirebaseCertBundle
    try {
      bundle = await this.load()
    } catch {
      throw new OwndError("SERVICE_UNAVAILABLE", "로그인 확인용 인증 키를 읽을 수 없어 로그인을 확인하지 않았어요. 잠시 후 다시 시도해주세요.")
    }
    if (Date.parse(bundle.expiresAt) <= now) throw new OwndError("SERVICE_UNAVAILABLE", "로그인 확인용 인증 키가 만료돼 로그인을 확인하지 않았어요. 잠시 후 다시 시도해주세요.")
    this.cached = bundle
    return bundle.certs
  }

  private async load(): Promise<FirebaseCertBundle> {
    const obj = await this.storage.get(this.key)
    if (!obj) throw new Error("없음")
    return parseCertBundle(Buffer.from(obj.body).toString("utf8"))
  }
}
