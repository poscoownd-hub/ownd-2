// Firebase ID 토큰 인증(소비자 Google-only): 토큰 검증 → 안정적인 uid ↔ 오운디 주체 연결 → 기존 권한 검사.
// - 토큰은 서버가 매 요청 검증한다(서명·kid·aud·iss·exp·iat·auth_time·sub). 비밀번호는 서버에 오지 않는다.
// - uid 하나에 앱별로 소비자(USER)·사업자(OPERATOR) 주체를 하나씩만 연결한다(auth_identities PK + 주체 유일).
// - 새 사업자 계정은 멤버십 0개로 만든다. 시드·기존 시설에 자동 연결하지 않는다 — 시설은 본인이 등록(createFacility가 OWNER 멤버십 생성)한 것만.
// - 연결이 없는 uid로 앱 API를 부르면 401(가입 필요). 가입은 명시적인 세션 요청(표시 이름 포함)으로만 일어난다.
import type { DevLoginOperatorRes, DevLoginUserRes } from "../contract/api.ts"
import type { AuthIdentity, OperatorAccount, Session, User } from "../contract/entities.ts"
import { SCHEMA_VERSION } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import { IdTokenError, peekKid, verifyFirebaseIdToken, type FirebaseClaims } from "../adapters/firebase/idToken.ts"
import { ConstraintViolationError } from "../ports/repository.ts"
import { type Ctx, nowIso } from "./context.ts"
import type { FirebaseCertStore } from "./firebaseCerts.ts"

export interface AuthVerifier {
  projectId: string
  certStore: FirebaseCertStore
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null
  const m = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(header.trim())
  return m ? m[1]! : null
}

export async function verifyBearer(ctx: Ctx, v: AuthVerifier, header: string | undefined): Promise<FirebaseClaims> {
  const token = bearerToken(header)
  if (!token) throw new OwndError("UNAUTHENTICATED", "로그인이 필요해요.")
  const certs = await v.certStore.certs(peekKid(token)) // 만료·없음이면 503(fail closed). 모르는 kid면 저장소 최신 사본 1회 재확인
  try {
    return verifyFirebaseIdToken(token, { projectId: v.projectId, certs, now: ctx.clock.now() })
  } catch (e) {
    if (e instanceof IdTokenError) throw new OwndError("UNAUTHENTICATED", "로그인이 만료됐거나 올바르지 않아요. 다시 로그인해주세요.", { reason: e.reason })
    throw e
  }
}

function requireGoogleConsumerProvider(claims: FirebaseClaims): void {
  if (claims.signInProvider !== "google.com") {
    throw new OwndError("UNAUTHENTICATED", "소비자 계정은 Google 로그인만 지원해요.", { reason: "unsupported_sign_in_provider" })
  }
}

const displayNameOf = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null
  const n = raw.trim()
  return n.length >= 2 && n.length <= 20 && !/[\u0000-\u001f<>]/.test(n) ? n : null
}

async function findIdentity(ctx: Ctx, uid: string, principalType: AuthIdentity["principalType"]) {
  return ctx.repo.read((s) => s.get("authIdentities", { provider: "FIREBASE", subject: uid, principalType }))
}

/** 이미 연결된 주체 id. 연결이 없으면 401(가입 필요), 비활성이면 401 */
export async function resolvePrincipal(ctx: Ctx, v: AuthVerifier, header: string | undefined, principalType: AuthIdentity["principalType"]): Promise<string> {
  const claims = await verifyBearer(ctx, v, header)
  if (principalType === "USER") requireGoogleConsumerProvider(claims)
  const id = await findIdentity(ctx, claims.uid, principalType)
  if (!id) throw new OwndError("UNAUTHENTICATED", principalType === "USER" ? "가입이 필요한 계정이에요." : "사장님 앱 가입이 필요한 계정이에요.", { needsSignup: true })
  const status = await ctx.repo.read(async (s): Promise<string | null> =>
    principalType === "USER" ? ((await s.get("users", { userId: id.principalId }))?.status ?? null) : ((await s.get("operators", { operatorId: id.principalId }))?.status ?? null))
  if (status !== "ACTIVE") throw new OwndError("UNAUTHENTICATED", "사용할 수 없는 계정이에요.")
  return id.principalId
}

/**
 * 인증된 uid의 주체를 찾거나(로그인) 새로 만든다(가입). 동시 가입 경합은 DB 유일 제약으로 막고 기존 연결을 돌려준다.
 */
async function ensurePrincipal(ctx: Ctx, claims: FirebaseClaims, principalType: AuthIdentity["principalType"], displayName: unknown): Promise<string> {
  const at = nowIso(ctx)
  const existing = await findIdentity(ctx, claims.uid, principalType)
  if (existing) {
    await ctx.repo.tx((s) => s.update("authIdentities", { provider: "FIREBASE", subject: claims.uid, principalType }, { lastLoginAt: at, emailVerified: claims.emailVerified }), { derived: true })
    return existing.principalId
  }
  const name = displayNameOf(displayName)
  if (!name) throw new OwndError("VALIDATION_FAILED", "처음 가입할 때는 2~20자 이름이 필요해요.", { needsProfile: true })
  const principalId = newId(principalType === "USER" ? "user" : "operator")
  const meta = { createdAt: at, updatedAt: at, createdBy: `firebase:${principalType.toLowerCase()}-signup`, schemaVersion: SCHEMA_VERSION }
  try {
    await ctx.repo.tx(async (s) => {
      if (principalType === "USER") await s.insert("users", { userId: principalId, displayName: name, status: "ACTIVE", ...meta } satisfies User)
      else await s.insert("operators", { operatorId: principalId, displayName: name, status: "ACTIVE", ...meta } satisfies OperatorAccount)
      await s.insert("authIdentities", { provider: "FIREBASE", subject: claims.uid, principalType, principalId, emailVerified: claims.emailVerified, createdAt: at, lastLoginAt: at })
      // 사업자: 멤버십을 만들지 않는다(시드 시설 자동 연결 금지)
    })
    return principalId
  } catch (e) {
    if (e instanceof ConstraintViolationError && e.kind === "UNIQUE") {
      const raced = await findIdentity(ctx, claims.uid, principalType)
      if (raced) return raced.principalId
    }
    throw e
  }
}

export async function consumerSession(ctx: Ctx, v: AuthVerifier, header: string | undefined, body: { displayName?: unknown; appVersion?: unknown }): Promise<DevLoginUserRes> {
  const claims = await verifyBearer(ctx, v, header)
  requireGoogleConsumerProvider(claims)
  const userId = await ensurePrincipal(ctx, claims, "USER", body.displayName)
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    const user = (await s.get("users", { userId }))!
    if (user.status !== "ACTIVE") throw new OwndError("FORBIDDEN", "사용할 수 없는 계정이에요.")
    const appVersion = typeof body.appVersion === "string" ? body.appVersion.slice(0, 40) : "consumer-app"
    const session: Session = { sessionId: newId("session"), userId, startedAt: at, lastActiveAt: at, endedAt: null, appVersion }
    await s.insert("sessions", session)
    return { user, session }
  })
}

export async function ownerSession(ctx: Ctx, v: AuthVerifier, header: string | undefined, body: { displayName?: unknown }): Promise<DevLoginOperatorRes> {
  const claims = await verifyBearer(ctx, v, header)
  const operatorId = await ensurePrincipal(ctx, claims, "OPERATOR", body.displayName)
  return ctx.repo.read(async (s) => {
    const operator = (await s.get("operators", { operatorId }))!
    if (operator.status !== "ACTIVE") throw new OwndError("FORBIDDEN", "사용할 수 없는 계정이에요.")
    const ms = await s.find("memberships", { operatorId })
    const fs = await s.find("facilities", { facilityId: { in: ms.map((m) => m.facilityId) } }, { orderBy: [["name", "asc"]] })
    return { operator, facilityIds: fs.map((f) => f.facilityId) }
  })
}
