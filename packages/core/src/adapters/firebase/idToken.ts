// Firebase ID 토큰 검증(서드파티 JWT 경로, Admin SDK 없이 node:crypto만).
// 공식 계약: https://firebase.google.com/docs/auth/admin/verify-id-tokens
//   header.alg = RS256, header.kid ∈ 공개 인증서(securetoken@system.gserviceaccount.com)
//   exp > now, iat ≤ now, auth_time ≤ now, aud = projectId, iss = https://securetoken.google.com/<projectId>, sub 비어 있지 않음
// 비공개 VPC Lambda는 인증서 URL에 닿지 못하므로 인증서는 FirebaseCertStore(S3 사본)에서 받는다.
import { createPublicKey, createVerify, X509Certificate } from "node:crypto"

export const FIREBASE_CERTS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com"
/** 시계 오차 허용(초) */
const CLOCK_SKEW_SEC = 60

export interface FirebaseClaims {
  uid: string
  emailVerified: boolean
  authTime: number
  signInProvider: string | null
}

export class IdTokenError extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(`ID 토큰 거절: ${reason}`)
    this.reason = reason
  }
}

function b64urlJson(part: string, what: string): Record<string, unknown> {
  try {
    const v = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error()
    return v as Record<string, unknown>
  } catch {
    throw new IdTokenError(`${what} 형식`)
  }
}

/** 서명 검증 전 kid만 읽는다(인증서 선택용). 신뢰 판단에 쓰지 않는다 */
export function peekKid(token: string): string | null {
  const h = typeof token === "string" ? token.split(".")[0] : undefined
  if (!h || !/^[A-Za-z0-9_-]{1,1024}$/.test(h)) return null
  try {
    const kid = (JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as { kid?: unknown }).kid
    return typeof kid === "string" && kid.length <= 128 ? kid : null
  } catch {
    return null
  }
}

export function verifyFirebaseIdToken(token: string, opts: { projectId: string; certs: Record<string, string>; now: Date }): FirebaseClaims {
  if (!opts.projectId) throw new IdTokenError("프로젝트 ID 미설정")
  if (typeof token !== "string" || token.length > 4096) throw new IdTokenError("토큰 길이")
  const parts = token.split(".")
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) throw new IdTokenError("JWT 형식")
  const [h, p, sig] = parts as [string, string, string]
  const header = b64urlJson(h, "헤더")
  if (header.alg !== "RS256") throw new IdTokenError("alg")
  const kid = header.kid
  if (typeof kid !== "string" || !Object.hasOwn(opts.certs, kid)) throw new IdTokenError("kid")
  const verifier = createVerify("RSA-SHA256")
  verifier.update(`${h}.${p}`)
  let ok = false
  try {
    ok = verifier.verify(createPublicKey(opts.certs[kid]!), Buffer.from(sig, "base64url"))
  } catch {
    ok = false
  }
  if (!ok) throw new IdTokenError("서명")
  const c = b64urlJson(p, "본문")
  const now = Math.floor(opts.now.getTime() / 1000)
  const num = (k: string) => (typeof c[k] === "number" && Number.isFinite(c[k]) ? (c[k] as number) : null)
  const exp = num("exp")
  const iat = num("iat")
  const authTime = num("auth_time")
  if (exp === null || exp <= now - CLOCK_SKEW_SEC) throw new IdTokenError("exp")
  if (iat === null || iat > now + CLOCK_SKEW_SEC) throw new IdTokenError("iat")
  if (authTime === null || authTime > now + CLOCK_SKEW_SEC) throw new IdTokenError("auth_time")
  if (c.aud !== opts.projectId) throw new IdTokenError("aud")
  if (c.iss !== `https://securetoken.google.com/${opts.projectId}`) throw new IdTokenError("iss")
  if (typeof c.sub !== "string" || !c.sub || c.sub.length > 128) throw new IdTokenError("sub")
  const fb = c.firebase as { sign_in_provider?: unknown } | undefined
  return { uid: c.sub, emailVerified: c.email_verified === true, authTime, signInProvider: typeof fb?.sign_in_provider === "string" ? fb.sign_in_provider : null }
}

// ── 인증서 묶음(S3 저장 형식) ─────────────────────────────
export interface FirebaseCertBundle {
  format: "ownd-firebase-certs-v1"
  source: typeof FIREBASE_CERTS_URL
  fetchedAt: string
  /** 공식 응답 Cache-Control max-age로 정한 만료. 지나면 검증하지 않는다(fail closed) */
  expiresAt: string
  certs: Record<string, string>
}
/** 저장 TTL 상한: 갱신기가 잘못된 max-age를 받아도 오래된 키를 오래 믿지 않는다 */
export const CERT_BUNDLE_MAX_TTL_MS = 24 * 3600_000

/**
 * 공식 인증서 응답 → 묶음. 만료 = min(받은 시각 + (max-age − Age), 인증서들의 가장 이른 validTo, 받은 시각 + 24시간).
 * 캐시(중간 프록시)가 이미 보관한 시간(Age)만큼 줄여 원본 만료를 연장하지 않는다.
 * max-age가 없거나 남은 TTL이 1분 미만이거나 인증서가 하나라도 X.509가 아니면 거절(쓰지 않음).
 */
export function bundleFromGoogleResponse(body: string, cacheControl: string | null, now: Date, ageHeader?: string | null): FirebaseCertBundle {
  const m = /(?:^|[,\s])max-age=(\d{1,7})(?:$|[,\s])/i.exec(cacheControl ?? "")
  if (!m) throw new Error("Cache-Control max-age 없음")
  if (/(?:^|[,\s])(no-store|no-cache)(?:$|[,\s])/i.test(cacheControl ?? "")) throw new Error("캐시 금지 응답")
  const age = ageHeader == null || ageHeader === "" ? 0 : /^\d{1,7}$/.test(ageHeader.trim()) ? Number(ageHeader.trim()) : NaN
  if (!Number.isFinite(age)) throw new Error("Age 형식")
  const ttlMs = Math.min((Number(m[1]) - age) * 1000, CERT_BUNDLE_MAX_TTL_MS)
  if (ttlMs < 60_000) throw new Error("남은 캐시 시간이 너무 짧음")
  const parsed = JSON.parse(body) as unknown
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("인증서 응답 형식")
  const entries = Object.entries(parsed as Record<string, unknown>)
  if (!entries.length || entries.length > 10) throw new Error("인증서 수")
  const certs: Record<string, string> = {}
  let expires = now.getTime() + ttlMs
  for (const [kid, pem] of entries) {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(kid) || typeof pem !== "string" || !pem.includes("BEGIN CERTIFICATE")) throw new Error("인증서 항목 형식")
    const x = new X509Certificate(pem)
    const validTo = Date.parse(x.validTo)
    if (!Number.isFinite(validTo) || validTo <= now.getTime() + 60_000) throw new Error("만료됐거나 곧 만료되는 인증서")
    if (Date.parse(x.validFrom) > now.getTime() + 60_000) throw new Error("아직 유효하지 않은 인증서")
    expires = Math.min(expires, validTo) // 묶음이 인증서 유효기간보다 오래 남지 않게
    certs[kid] = pem
  }
  return { format: "ownd-firebase-certs-v1", source: FIREBASE_CERTS_URL, fetchedAt: now.toISOString(), expiresAt: new Date(expires).toISOString(), certs }
}

export function parseCertBundle(raw: string): FirebaseCertBundle {
  const b = JSON.parse(raw) as FirebaseCertBundle
  if (b?.format !== "ownd-firebase-certs-v1" || b.source !== FIREBASE_CERTS_URL) throw new Error("인증서 묶음 형식")
  const fetched = Date.parse(b.fetchedAt)
  const expires = Date.parse(b.expiresAt)
  if (!Number.isFinite(fetched) || !Number.isFinite(expires) || expires <= fetched || expires - fetched > CERT_BUNDLE_MAX_TTL_MS) throw new Error("인증서 묶음 TTL")
  if (!b.certs || typeof b.certs !== "object" || !Object.keys(b.certs).length) throw new Error("인증서 없음")
  for (const pem of Object.values(b.certs)) if (typeof pem !== "string") throw new Error("인증서 형식")
  return b
}
