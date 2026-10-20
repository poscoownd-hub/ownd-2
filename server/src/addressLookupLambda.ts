// 주소 검색 전용 Lambda(별도 함수, VPC 밖 — 인터넷 가능, DB·앱 라우트 없음).
// API Gateway HTTP API(payload 2.0)의 `GET /api/owner/geo/address` 한 경로만 이 함수로 보낸다(나머지 /api/*는 ownd-dev-mobile-api).
// - Firebase ID 토큰(Bearer) 필수: 인증서는 기존 비공개 S3 `auth/firebase-certs.json` 사본(갱신 함수가 씀)만 읽는다. 만료·없음이면 503(fail closed).
//   DB가 없어 사업자 계정 연결까지는 확인하지 않는다 → 이 프로젝트에 로그인한 사용자만, 공개 주소 정보만 돌려준다(속도 제한은 API Gateway).
// - 카카오 로컬 REST 키(KAKAO_MAPS_REST_API_KEY)는 이 함수 환경에만 둔다. 응답·로그에 키·토큰·주소 원문을 남기지 않는다.
// 환경: KAKAO_MAPS_REST_API_KEY, FIREBASE_PROJECT_ID, OWND_S3_BUCKET. 실행 역할: s3:GetObject on <버킷>/auth/firebase-certs.json 만.
// 패키징: OWND_LAMBDA_ADDRESS=1 npm run build:lambda -- <출력 ZIP>, handler server/src/addressLookupLambda.handler
import type { ObjectStorage } from "../../packages/core/src/ports/external.ts"
import { OwndError } from "../../packages/core/src/contract/errors.ts"
import { S3ObjectStorage } from "../../packages/core/src/adapters/s3/s3ObjectStorage.ts"
import { peekKid, verifyFirebaseIdToken } from "../../packages/core/src/adapters/firebase/idToken.ts"
import { FirebaseCertStore } from "../../packages/core/src/services/firebaseCerts.ts"
import { KakaoAddressSearch, type AddressSearch } from "../../packages/core/src/adapters/kakao/kakaoLocal.ts"
import { lookupAddress } from "../../packages/core/src/services/addressLookup.ts"

export const ADDRESS_LOOKUP_PATH = "/api/owner/geo/address"

interface HttpEventV2 {
  rawPath?: string
  rawQueryString?: string
  headers?: Record<string, string | undefined>
  requestContext?: { http?: { method?: string } }
}
interface HttpResultV2 {
  statusCode: number
  headers: Record<string, string>
  body: string
}

const json = (statusCode: number, body: unknown): HttpResultV2 => ({ statusCode, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }, body: JSON.stringify(body) })
const fail = (e: OwndError): HttpResultV2 => json(e.httpStatus, { error: e.toJSON() })

export interface AddressLookupDeps {
  projectId: string | undefined
  certs: Pick<FirebaseCertStore, "certs">
  search: AddressSearch | null
  now?: () => Date
}

export async function handleAddressLookup(event: HttpEventV2, deps: AddressLookupDeps): Promise<HttpResultV2> {
  try {
    const method = event.requestContext?.http?.method ?? "GET"
    if (method !== "GET" || event.rawPath !== ADDRESS_LOOKUP_PATH) throw new OwndError("NOT_FOUND", "없는 경로예요.")
    if (!deps.projectId) throw new OwndError("SERVICE_UNAVAILABLE", "인증 설정이 없어 주소 검색을 열지 않았어요.")
    if ((event.rawQueryString ?? "").length > 600) throw new OwndError("VALIDATION_FAILED", "요청이 너무 길어요.")
    const auth = event.headers?.authorization ?? event.headers?.Authorization ?? ""
    const m = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(auth)
    if (!m) throw new OwndError("UNAUTHENTICATED", "로그인이 필요해요.")
    const token = m[1]!
    const certs = await deps.certs.certs(peekKid(token))
    try {
      verifyFirebaseIdToken(token, { projectId: deps.projectId, certs, now: (deps.now ?? (() => new Date()))() })
    } catch {
      throw new OwndError("UNAUTHENTICATED", "로그인 정보가 올바르지 않아요. 다시 로그인해주세요.")
    }
    const query = new URLSearchParams(event.rawQueryString ?? "").get("query")
    return json(200, await lookupAddress(deps.search, query))
  } catch (e) {
    if (e instanceof OwndError) return fail(e)
    console.error(JSON.stringify({ event: "address_lookup_failed", errorName: (e as Error)?.name ?? "Error" }))
    return fail(new OwndError("INTERNAL", "주소 검색 중 문제가 생겼어요."))
  }
}

let deps: AddressLookupDeps | null = null
function defaultDeps(): AddressLookupDeps {
  if (deps) return deps
  const storage: ObjectStorage = new S3ObjectStorage(process.env.OWND_S3_BUCKET)
  const key = process.env.KAKAO_MAPS_REST_API_KEY ?? ""
  deps = { projectId: process.env.FIREBASE_PROJECT_ID, certs: new FirebaseCertStore(storage, { clock: () => new Date() }), search: key ? new KakaoAddressSearch(key) : null }
  return deps
}

export async function handler(event: HttpEventV2, context?: { callbackWaitsForEmptyEventLoop: boolean }): Promise<HttpResultV2> {
  if (context) context.callbackWaitsForEmptyEventLoop = false
  return handleAddressLookup(event, defaultDeps())
}
