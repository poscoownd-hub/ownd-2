// Firebase 공개 인증서 갱신 전용 Lambda(별도 함수, VPC 밖 — 인터넷 가능, DB·앱 라우트 없음).
// 공식 인증서 URL 한 곳만 GET → 형식·X.509·Cache-Control max-age 검증 → 기존 비공개 S3 `auth/firebase-certs.json`에 TTL과 함께 저장.
// 앱 API Lambda(비공개 VPC)는 S3 Gateway Endpoint로 이 사본만 읽고, 만료되면 로그인 검증을 거부한다(fail closed).
// 검증에 실패한 응답은 쓰지 않는다(기존 사본은 자기 TTL까지만 유효). 비밀값을 다루지 않는다(공개 인증서).
// 실행 역할 권한: s3:PutObject on <버킷>/auth/firebase-certs.json 만. 스케줄은 max-age보다 짧게(예: 1시간).
// 패키징: OWND_LAMBDA_CERT_REFRESHER=1 npm run build:lambda -- <출력 ZIP>, handler server/src/firebaseCertRefresher.handler
import type { ObjectStorage } from "../../packages/core/src/ports/external.ts"
import { S3ObjectStorage } from "../../packages/core/src/adapters/s3/s3ObjectStorage.ts"
import { FIREBASE_CERTS_URL, bundleFromGoogleResponse } from "../../packages/core/src/adapters/firebase/idToken.ts"
import { FIREBASE_CERTS_KEY } from "../../packages/core/src/services/firebaseCerts.ts"

const MAX_BODY = 64 * 1024

export async function refreshFirebaseCerts(deps: { storage: ObjectStorage; fetchImpl?: typeof fetch; now?: () => Date; timeoutMs?: number }): Promise<{ kids: number; fetchedAt: string; expiresAt: string }> {
  const now = deps.now ?? (() => new Date())
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 10_000)
  let res: Response
  let body: string
  try {
    res = await (deps.fetchImpl ?? fetch)(FIREBASE_CERTS_URL, { method: "GET", redirect: "error", signal: controller.signal, headers: { accept: "application/json" } })
    if (!res.ok) throw new Error(`인증서 응답 ${res.status}`)
    if (!(res.headers.get("content-type") ?? "").includes("json")) throw new Error("인증서 응답 형식(content-type)")
    body = await res.text()
  } finally {
    clearTimeout(timer)
  }
  if (body.length > MAX_BODY) throw new Error("인증서 응답이 너무 큼")
  const bundle = bundleFromGoogleResponse(body, res.headers.get("cache-control"), now(), res.headers.get("age"))
  await deps.storage.put({ key: FIREBASE_CERTS_KEY, body: JSON.stringify(bundle), contentType: "application/json", retentionDays: null })
  return { kids: Object.keys(bundle.certs).length, fetchedAt: bundle.fetchedAt, expiresAt: bundle.expiresAt }
}

export async function handler(_event: unknown, context: { callbackWaitsForEmptyEventLoop: boolean }) {
  context.callbackWaitsForEmptyEventLoop = false
  try {
    const out = await refreshFirebaseCerts({ storage: new S3ObjectStorage(process.env.OWND_S3_BUCKET) })
    console.log(JSON.stringify({ event: "firebase_certs_refreshed", ...out }))
    return { ok: true, ...out }
  } catch (e) {
    // 응답 본문·자격 정보는 남기지 않는다
    console.error(JSON.stringify({ event: "firebase_certs_refresh_failed", errorName: (e as Error)?.name ?? "Error" }))
    throw new Error("Firebase 인증서 갱신 실패(기존 사본은 자기 TTL까지만 유효)")
  }
}
