// 개발용 계정·세션. 실제 인증이 아니다(헤더 기반). 운영에서는 토큰 검증으로 교체한다.
import type { DevLoginOperatorRes, DevLoginUserRes } from "../contract/api.ts"
import type { OperatorAccount, Session, User } from "../contract/entities.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import { type Ctx, mustGet, nowIso } from "./context.ts"

export async function devAccounts(ctx: Ctx): Promise<{ users: User[]; operators: OperatorAccount[] }> {
  return ctx.repo.read(async (s) => ({
    users: await s.find("users", { status: "ACTIVE" }, { orderBy: [["displayName", "asc"]] }),
    operators: await s.find("operators", { status: "ACTIVE" }, { orderBy: [["displayName", "asc"]] }),
  }))
}

export async function devLoginUser(ctx: Ctx, userId: string, appVersion = "consumer-web@local"): Promise<DevLoginUserRes> {
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    const user = await mustGet(s.get("users", { userId }), "사용자", { userId })
    if (user.status !== "ACTIVE") throw new OwndError("FORBIDDEN", "사용할 수 없는 계정이에요.")
    const session: Session = { sessionId: newId("session"), userId, startedAt: at, lastActiveAt: at, endedAt: null, appVersion }
    await s.insert("sessions", session)
    return { user, session }
  })
}

export async function devLoginOperator(ctx: Ctx, operatorId: string): Promise<DevLoginOperatorRes> {
  return ctx.repo.read(async (s) => {
    const operator = await mustGet(s.get("operators", { operatorId }), "사업자 계정", { operatorId })
    if (operator.status !== "ACTIVE") throw new OwndError("FORBIDDEN", "사용할 수 없는 계정이에요.")
    const ms = await s.find("memberships", { operatorId })
    // 시설 목록(ownerFacilities)과 같은 순서(시설명 오름차순) — 앱의 기본 선택 시설이 목록 맨 위와 같아야 한다
    const fs = await s.find("facilities", { facilityId: { in: ms.map((m) => m.facilityId) } }, { orderBy: [["name", "asc"]] })
    return { operator, facilityIds: fs.map((f) => f.facilityId) }
  })
}

export async function assertUser(ctx: Ctx, userId: string | undefined): Promise<string> {
  if (!userId) throw new OwndError("UNAUTHENTICATED", "로그인이 필요해요. (개발용: x-ownd-user 헤더)")
  const u = await ctx.repo.read((s) => s.get("users", { userId }))
  if (!u || u.status !== "ACTIVE") throw new OwndError("UNAUTHENTICATED", "알 수 없는 사용자예요.")
  return userId
}

export async function assertOperator(ctx: Ctx, operatorId: string | undefined): Promise<string> {
  if (!operatorId) throw new OwndError("UNAUTHENTICATED", "사업자 로그인이 필요해요. (개발용: x-ownd-operator 헤더)")
  const o = await ctx.repo.read((s) => s.get("operators", { operatorId }))
  if (!o || o.status !== "ACTIVE") throw new OwndError("UNAUTHENTICATED", "알 수 없는 사업자 계정이에요.")
  return operatorId
}

/** 세션 활동 시각 갱신 (세션이 사용자 것인지 검증) */
export async function touchSession(ctx: Ctx, userId: string, sessionId: string): Promise<void> {
  const at = nowIso(ctx)
  await ctx.repo.tx(async (s) => {
    const sess = await s.get("sessions", { sessionId })
    // 없는 세션(재시드·만료)·남의 세션은 인증 문제 → 401. 앱은 401을 받으면 로그인 화면으로 보낸다
    if (!sess || sess.userId !== userId) throw new OwndError("UNAUTHENTICATED", "세션이 만료됐어요. 다시 로그인해주세요.", { sessionId })
    await s.update("sessions", { sessionId }, { lastActiveAt: at })
  })
}
