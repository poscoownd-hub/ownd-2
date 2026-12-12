// 시설·공간·슬롯·가격 서비스. 사장님 변경은 같은 트랜잭션에서 facility_change_log에 전/후·주체·시각·사유를 남긴다.
import type {
  OwnerSlotBooking,
  FacilityDetailRes,
  FacilityInput,
  FacilitySummary,
  GenerateSlotsReq,
  OwnerSlotView,
  Paged,
  SetPriceReq,
  SlotListRes,
  SpaceInput,
} from "../contract/api.ts"
import type { AmenityKey, Booking, Facility, FacilityChangeLog, Money, OperatingHours, Slot, SlotView, Space } from "../contract/entities.ts"
import { AMENITY_KEYS } from "../contract/entities.ts"
import { FACILITY_OWNERSHIP, FACILITY_STATUS, PRICING_UNIT, SCHEMA_VERSION, SPACE_STATUS, type PricingUnit } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import { DEFAULT_TIMEZONE, REGIONS, SPORTS } from "../contract/taxonomy.ts"
import type { Store, StoredPolicy } from "../ports/repository.ts"
import { DEFAULT_POLICY_DESCRIPTION, DEFAULT_POLICY_RULES, validatePolicyRules } from "../domain/cancellationPolicy.ts"
import { assertMoney } from "../domain/money.ts"
import { isHoldActive } from "../domain/availability.ts"
import { haversineKm } from "../domain/ranking.ts"
import { addDays, dateRange, diffDays, isLocalDate, isLocalTime, localDayBoundsUtc, localToUtc, timeToMinutes, minutesToTime, toLocalDate } from "../domain/time.ts"
import {
  type Ctx,
  assertMembership,
  buildSlotViews,
  currentPolicy,
  logChange,
  maskName,
  mustGet,
  nowIso,
  requireString,
  stripOccupying,
} from "./context.ts"

// ── 공통 조회 ─────────────────────────────────────────────
export function imageUrls(ctx: Ctx, f: Pick<Facility, "imageKeys">): string[] {
  return f.imageKeys.map((k) => ctx.storage.publicUrl(k))
}

export async function ratingOf(s: Store, facilityId: string): Promise<{ ratingAvg: number | null; reviewCount: number }> {
  const reviews = await s.find("reviews", { facilityId, status: "PUBLISHED" })
  if (!reviews.length) return { ratingAvg: null, reviewCount: 0 }
  return { ratingAvg: Math.round((reviews.reduce((a, r) => a + r.rating, 0) / reviews.length) * 100) / 100, reviewCount: reviews.length }
}

/** 리뷰 판단 집계: 게시된 리뷰 + ACCEPTED 판단만, 판단 불가·관련 없음은 분모 제외 */
export async function aspectSummary(s: Store, facilityId: string, minSample?: number): Promise<FacilityDetailRes["aspectSummary"]> {
  const published = new Set((await s.find("reviews", { facilityId, status: "PUBLISHED" })).map((r) => r.reviewId))
  const decisions = (await s.find("reviewDecisions", { facilityId, reviewState: "ACCEPTED" })).filter((d) => published.has(d.reviewId))
  const map = new Map<string, { aspect: string; positive: number; negative: number; mixed: number; sample: number; isDevelopmentJudge: boolean }>()
  for (const d of decisions) {
    if (d.stance === "NOT_RELATED" || d.stance === "UNDETERMINED") continue
    const a = map.get(d.aspect) ?? { aspect: d.aspect, positive: 0, negative: 0, mixed: 0, sample: 0, isDevelopmentJudge: false }
    if (d.stance === "POSITIVE") a.positive++
    if (d.stance === "NEGATIVE") a.negative++
    if (d.stance === "MIXED") a.mixed++
    a.sample++
    a.isDevelopmentJudge = a.isDevelopmentJudge || d.isDevelopmentJudge
    map.set(d.aspect, a)
  }
  const rows = [...map.values()].sort((a, b) => b.sample - a.sample || a.aspect.localeCompare(b.aspect))
  // (v2) 표본 기준을 넘겨받으면 화면이 판단하지 않도록 insufficient를 서버가 채운다
  return minSample === undefined ? rows : rows.map((r) => ({ ...r, insufficient: r.sample < minSample }))
}

export async function facilitySummaries(ctx: Ctx, s: Store, facilities: Facility[], now: Date): Promise<FacilitySummary[]> {
  if (!facilities.length) return []
  const ids = facilities.map((f) => f.facilityId)
  const horizon = new Date(now.getTime() + 14 * 86400000).toISOString()
  const slots = await s.find("slots", { facilityId: { in: ids }, startsAt: { gt: now.toISOString(), lt: horizon }, status: "OPEN" }, { orderBy: [["startsAt", "asc"]] })
  const views = await buildSlotViews(s, slots, now, { facilities: new Map(facilities.map((f) => [f.facilityId, f])) })
  const out: FacilitySummary[] = []
  for (const f of facilities) {
    const avail = views.filter((v) => v.facilityId === f.facilityId && v.availability === "AVAILABLE")
    const first = avail[0]
    const minPrice = avail.reduce<Money | null>((m, v) => (v.currentPrice && (!m || v.currentPrice.amount < m.amount) ? v.currentPrice : m), null)
    const rating = await ratingOf(s, f.facilityId)
    out.push({
      facilityId: f.facilityId,
      name: f.name,
      ownership: f.ownership,
      regionLabel: f.regionLabel,
      location: f.location,
      sports: f.sports,
      imageUrls: imageUrls(ctx, f),
      amenities: f.amenities,
      ratingAvg: rating.ratingAvg,
      reviewCount: rating.reviewCount,
      externalBookingUrl: f.externalBookingUrl,
      nextAvailable: first ? { slotId: first.slotId, startsAt: first.startsAt, price: first.currentPrice! } : null,
      minPrice,
    })
  }
  return out
}

// ── 소비자 조회 ───────────────────────────────────────────
export async function listFacilities(ctx: Ctx, q: { sport?: string; region?: string; lat?: number; lng?: number }): Promise<Paged<FacilitySummary>> {
  const now = ctx.clock.now()
  return ctx.repo.read(async (s) => {
    let facilities = await s.find("facilities", { status: "ACTIVE" }, { orderBy: [["name", "asc"]] })
    if (q.sport) facilities = facilities.filter((f) => f.sports.includes(q.sport!))
    if (q.region) facilities = facilities.filter((f) => f.regionCode === q.region)
    const items = await facilitySummaries(ctx, s, facilities, now)
    if (q.lat !== undefined && q.lng !== undefined && Number.isFinite(q.lat) && Number.isFinite(q.lng)) {
      for (const it of items) it.distanceKm = haversineKm({ lat: q.lat, lng: q.lng }, it.location)
    }
    return { items, total: items.length }
  })
}

export async function getFacilityDetail(ctx: Ctx, facilityId: string): Promise<FacilityDetailRes> {
  return ctx.repo.read(async (s) => {
    const facility = await mustGet(s.get("facilities", { facilityId }), "시설", { facilityId })
    if (facility.status !== "ACTIVE") throw new OwndError("NOT_FOUND", "지금은 볼 수 없는 시설이에요.", { facilityId })
    const spaces = await s.find("spaces", { facilityId, status: "ACTIVE" }, { orderBy: [["name", "asc"]] })
    const policy = await currentPolicy(s, facility.cancellationPolicyId)
    const rating = await ratingOf(s, facilityId)
    const reviews = await s.find("reviews", { facilityId, status: "PUBLISHED" }, { orderBy: [["createdAt", "desc"]], limit: 5 })
    const users = new Map((await s.find("users", { userId: { in: reviews.map((r) => r.userId) } })).map((u) => [u.userId, u]))
    return {
      facility,
      imageUrls: imageUrls(ctx, facility),
      spaces,
      cancellationPolicy: { policyId: policy.policyId, version: policy.version, rules: policy.rules, description: policy.description },
      ratingAvg: rating.ratingAvg,
      reviewCount: rating.reviewCount,
      recentReviews: reviews.map((r) => ({
        reviewId: r.reviewId,
        rating: r.rating,
        tags: r.tags,
        body: r.body,
        createdAt: r.createdAt,
        reply: r.reply,
        authorName: users.get(r.userId)?.displayName ?? "이용자",
      })),
      aspectSummary: await aspectSummary(s, facilityId, ctx.config.metricsMinSample),
    }
  })
}

export async function getSlots(ctx: Ctx, facilityId: string, date: string): Promise<SlotListRes> {
  if (!isLocalDate(date)) throw new OwndError("VALIDATION_FAILED", "날짜 형식은 YYYY-MM-DD예요.", { date })
  const now = ctx.clock.now()
  return ctx.repo.read(async (s) => {
    const facility = await mustGet(s.get("facilities", { facilityId }), "시설", { facilityId })
    if (facility.status !== "ACTIVE") throw new OwndError("NOT_FOUND", "지금은 볼 수 없는 시설이에요.", { facilityId })
    const { from, to } = localDayBoundsUtc(date, facility.timezone)
    const slots = await s.find("slots", { facilityId, startsAt: { gte: from, lt: to }, status: { ne: "CLOSED" } }, { orderBy: [["startsAt", "asc"]] })
    const views = await buildSlotViews(s, slots, now, { facilities: new Map([[facility.facilityId, facility]]) })
    return { facilityId, date, timezone: facility.timezone, slots: views.map(stripOccupying) }
  })
}

// ── 입력 검증 ─────────────────────────────────────────────
function validateOperatingHours(v: unknown): OperatingHours {
  if (!v || typeof v !== "object") throw new OwndError("VALIDATION_FAILED", "운영시간 형식이 올바르지 않아요.")
  const out = {} as OperatingHours
  for (const d of ["0", "1", "2", "3", "4", "5", "6"] as const) {
    const h = (v as Record<string, unknown>)[d]
    if (h === null || h === undefined) {
      out[d] = null
      continue
    }
    const { open, close } = h as { open: unknown; close: unknown }
    if (!isLocalTime(open) || !isLocalTime(close) || open >= close) throw new OwndError("VALIDATION_FAILED", "운영 시작은 종료보다 빨라야 해요.", { weekday: d })
    out[d] = { open, close }
  }
  return out
}

function validateFacilityInput(input: Partial<FacilityInput>, partial: boolean): Partial<FacilityInput> {
  const out: Partial<FacilityInput> = {}
  const has = (k: keyof FacilityInput) => input[k] !== undefined
  if (!partial || has("name")) out.name = requireString(input.name, "시설 이름", { max: 60 }).trim()
  if (!partial || has("ownership")) {
    if (!(FACILITY_OWNERSHIP as readonly string[]).includes(String(input.ownership))) throw new OwndError("VALIDATION_FAILED", "시설 유형이 올바르지 않아요.")
    out.ownership = input.ownership
  }
  if (!partial || has("address")) out.address = requireString(input.address, "주소", { max: 200 })
  if (!partial || has("regionCode")) {
    if (!REGIONS[String(input.regionCode)]) throw new OwndError("VALIDATION_FAILED", "지원하는 지역이 아니에요.", { regionCode: input.regionCode, allowed: Object.keys(REGIONS) })
    out.regionCode = input.regionCode
  }
  if (!partial || has("regionLabel")) out.regionLabel = requireString(input.regionLabel, "지역 표시명", { max: 40 })
  if (!partial || has("location")) {
    const l = input.location
    if (!l || typeof l.lat !== "number" || typeof l.lng !== "number" || !Number.isFinite(l.lat) || !Number.isFinite(l.lng) || Math.abs(l.lat) > 90 || Math.abs(l.lng) > 180) throw new OwndError("VALIDATION_FAILED", "좌표가 올바르지 않아요.")
    out.location = { lat: l.lat, lng: l.lng }
  }
  if (!partial || has("sports")) {
    if (!Array.isArray(input.sports) || !input.sports.length || !input.sports.every((x) => SPORTS[x])) throw new OwndError("VALIDATION_FAILED", "종목을 하나 이상 선택해주세요.")
    out.sports = [...new Set(input.sports)]
  }
  if (!partial || has("description")) out.description = requireString(input.description ?? "", "시설 설명", { max: 1000, allowEmpty: true })
  if (!partial || has("parkingInfo")) out.parkingInfo = requireString(input.parkingInfo ?? "", "주차 안내", { max: 200, allowEmpty: true })
  if (!partial || has("amenities")) {
    const a = input.amenities ?? []
    if (!Array.isArray(a) || !a.every((x) => (AMENITY_KEYS as readonly string[]).includes(x))) throw new OwndError("VALIDATION_FAILED", "설비 값이 올바르지 않아요.")
    out.amenities = [...new Set(a)] as AmenityKey[]
  }
  if (!partial || has("imageKeys")) {
    const k = input.imageKeys ?? []
    if (!Array.isArray(k) || !k.every((x) => typeof x === "string")) throw new OwndError("VALIDATION_FAILED", "이미지 키가 올바르지 않아요.")
    out.imageKeys = k
  }
  if (!partial || has("externalBookingUrl")) {
    const u = input.externalBookingUrl ?? null
    if (u !== null && !/^https?:\/\//.test(u)) throw new OwndError("VALIDATION_FAILED", "외부 예약 주소는 http(s)로 시작해야 해요.")
    out.externalBookingUrl = u
  }
  if (!partial || has("operatingHours")) out.operatingHours = validateOperatingHours(input.operatingHours)
  if (has("status")) {
    if (!(FACILITY_STATUS as readonly string[]).includes(String(input.status))) throw new OwndError("VALIDATION_FAILED", "시설 상태가 올바르지 않아요.")
    out.status = input.status
  }
  return out
}

function validateSpaceInput(input: Partial<SpaceInput>, partial: boolean): Partial<SpaceInput> {
  const out: Partial<SpaceInput> = {}
  const has = (k: keyof SpaceInput) => input[k] !== undefined
  if (!partial || has("name")) out.name = requireString(input.name, "공간 이름", { max: 40 }).trim()
  if (!partial || has("sport")) {
    if (!SPORTS[String(input.sport)]) throw new OwndError("VALIDATION_FAILED", "종목이 올바르지 않아요.")
    out.sport = input.sport
  }
  if (!partial || has("capacity")) {
    if (!Number.isInteger(input.capacity) || input.capacity! < 1 || input.capacity! > 500) throw new OwndError("VALIDATION_FAILED", "수용 인원은 1~500명이에요.")
    out.capacity = input.capacity
  }
  if (!partial || has("indoor")) {
    if (typeof input.indoor !== "boolean") throw new OwndError("VALIDATION_FAILED", "실내 여부를 선택해주세요.")
    out.indoor = input.indoor
  }
  if (!partial || has("attributes")) {
    const a = input.attributes ?? {}
    if (typeof a !== "object" || Array.isArray(a)) throw new OwndError("VALIDATION_FAILED", "공간 속성 형식이 올바르지 않아요.")
    out.attributes = a
  }
  if (has("status")) {
    if (!(SPACE_STATUS as readonly string[]).includes(String(input.status))) throw new OwndError("VALIDATION_FAILED", "공간 상태가 올바르지 않아요.")
    out.status = input.status
  }
  return out
}

function diff<T extends object>(before: T, patch: Partial<T>): { before: Partial<T>; after: Partial<T> } {
  const b: Partial<T> = {}
  const a: Partial<T> = {}
  for (const k of Object.keys(patch) as Array<keyof T>) {
    if (JSON.stringify(before[k]) !== JSON.stringify(patch[k])) {
      b[k] = before[k]
      a[k] = patch[k]
    }
  }
  return { before: b, after: a }
}

// ── 사장님: 시설 ──────────────────────────────────────────
export async function ownerFacilities(ctx: Ctx, operatorId: string): Promise<Facility[]> {
  return ctx.repo.read(async (s) => {
    const ms = await s.find("memberships", { operatorId })
    return s.find("facilities", { facilityId: { in: ms.map((m) => m.facilityId) } }, { orderBy: [["name", "asc"]] })
  })
}

export async function createFacility(ctx: Ctx, operatorId: string, input: FacilityInput, opts: { facilityId?: string } = {}): Promise<Facility> {
  const v = validateFacilityInput(input, false) as FacilityInput
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    await mustGet(s.get("operators", { operatorId }), "사업자 계정")
    const facilityId = opts.facilityId ?? newId("facility")
    const policyId = newId("policy")
    const facility: Facility = {
      facilityId,
      name: v.name,
      ownership: v.ownership,
      status: input.status ?? "ACTIVE",
      timezone: DEFAULT_TIMEZONE,
      address: v.address,
      regionCode: v.regionCode,
      regionLabel: v.regionLabel,
      location: v.location,
      sports: v.sports,
      description: v.description,
      parkingInfo: v.parkingInfo,
      amenities: v.amenities,
      imageKeys: v.imageKeys,
      externalBookingUrl: v.externalBookingUrl,
      cancellationPolicyId: policyId,
      operatingHours: v.operatingHours,
      createdAt: at,
      updatedAt: at,
      createdBy: operatorId,
      schemaVersion: SCHEMA_VERSION,
    }
    await s.insert("facilities", facility)
    const policy: StoredPolicy = { policyId, version: 1, facilityId, rules: DEFAULT_POLICY_RULES, description: DEFAULT_POLICY_DESCRIPTION, createdAt: at, createdBy: operatorId }
    await s.insert("policies", policy)
    await s.insert("memberships", { operatorId, facilityId, role: "OWNER", createdAt: at })
    await logChange(s, { facilityId, targetType: "FACILITY", targetId: facilityId, changeType: "CREATE", before: null, after: facility, reason: "시설 등록", actorType: "OPERATOR", actorId: operatorId, at })
    await logChange(s, { facilityId, targetType: "POLICY", targetId: policyId, changeType: "CREATE", before: null, after: policy, reason: "기본 취소 정책(D3 임시값)", actorType: "OPERATOR", actorId: operatorId, at })
    return facility
  })
}

export async function updateFacility(ctx: Ctx, operatorId: string, facilityId: string, patch: Partial<FacilityInput> & { reason?: string }): Promise<Facility> {
  const { reason, ...rest } = patch
  const v = validateFacilityInput(rest, true)
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    const before = await mustGet(s.get("facilities", { facilityId }), "시설")
    const { operatingHours, status, ...general } = v
    const changes: Array<{ target: "FACILITY" | "OPERATING_HOURS"; type: "UPDATE" | "STATUS_CHANGE"; d: { before: object; after: object } }> = []
    const g = diff(before, general as Partial<Facility>)
    if (Object.keys(g.after).length) changes.push({ target: "FACILITY", type: "UPDATE", d: g })
    if (operatingHours) {
      const h = diff(before, { operatingHours })
      if (Object.keys(h.after).length) changes.push({ target: "OPERATING_HOURS", type: "UPDATE", d: h })
    }
    if (status) {
      const st = diff(before, { status })
      if (Object.keys(st.after).length) changes.push({ target: "FACILITY", type: "STATUS_CHANGE", d: st })
    }
    if (!changes.length) return before
    const updated: Facility = { ...before, ...v, updatedAt: at } as Facility
    await s.update("facilities", { facilityId }, { ...v, updatedAt: at } as Partial<Facility>)
    for (const c of changes) {
      await logChange(s, { facilityId, targetType: c.target, targetId: facilityId, changeType: c.type, before: c.d.before, after: c.d.after, reason: reason ?? null, actorType: "OPERATOR", actorId: operatorId, at })
    }
    return updated
  })
}

export async function updatePolicy(ctx: Ctx, operatorId: string, facilityId: string, input: { rules: unknown; description: string; reason?: string }): Promise<StoredPolicy> {
  const rules = validatePolicyRules(input.rules)
  const description = requireString(input.description, "정책 설명", { max: 200 })
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    const f = await mustGet(s.get("facilities", { facilityId }), "시설")
    const prev = await currentPolicy(s, f.cancellationPolicyId)
    const next: StoredPolicy = { policyId: prev.policyId, version: prev.version + 1, facilityId, rules, description, createdAt: at, createdBy: operatorId }
    await s.insert("policies", next)
    await logChange(s, { facilityId, targetType: "POLICY", targetId: prev.policyId, changeType: "UPDATE", before: prev, after: next, reason: input.reason ?? null, actorType: "OPERATOR", actorId: operatorId, at })
    return next
  })
}

export async function getPolicy(ctx: Ctx, operatorId: string, facilityId: string): Promise<StoredPolicy> {
  return ctx.repo.read(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    const f = await mustGet(s.get("facilities", { facilityId }), "시설")
    return currentPolicy(s, f.cancellationPolicyId)
  })
}

// ── 사장님: 공간 ──────────────────────────────────────────
export async function ownerSpaces(ctx: Ctx, operatorId: string, facilityId: string): Promise<Space[]> {
  return ctx.repo.read(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    return s.find("spaces", { facilityId }, { orderBy: [["name", "asc"]] })
  })
}

export async function createSpace(ctx: Ctx, operatorId: string, facilityId: string, input: SpaceInput): Promise<Space> {
  const v = validateSpaceInput(input, false) as SpaceInput
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    const f = await mustGet(s.get("facilities", { facilityId }), "시설")
    const space: Space = {
      spaceId: newId("space"),
      facilityId,
      name: v.name,
      sport: v.sport,
      capacity: v.capacity,
      indoor: v.indoor,
      attributes: v.attributes,
      status: input.status ?? "ACTIVE",
      createdAt: at,
      updatedAt: at,
      createdBy: operatorId,
      schemaVersion: SCHEMA_VERSION,
    }
    await s.insert("spaces", space)
    if (!f.sports.includes(space.sport)) {
      await s.update("facilities", { facilityId }, { sports: [...f.sports, space.sport], updatedAt: at })
      await logChange(s, { facilityId, targetType: "FACILITY", targetId: facilityId, changeType: "UPDATE", before: { sports: f.sports }, after: { sports: [...f.sports, space.sport] }, reason: "공간 종목 추가에 따른 시설 종목 갱신", actorType: "OPERATOR", actorId: operatorId, at })
    }
    await logChange(s, { facilityId, targetType: "SPACE", targetId: space.spaceId, changeType: "CREATE", before: null, after: space, reason: "공간 등록", actorType: "OPERATOR", actorId: operatorId, at })
    return space
  })
}

export async function updateSpace(ctx: Ctx, operatorId: string, spaceId: string, patch: Partial<SpaceInput> & { reason?: string }): Promise<Space> {
  const { reason, ...rest } = patch
  const v = validateSpaceInput(rest, true)
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    const before = await mustGet(s.get("spaces", { spaceId }), "공간")
    await assertMembership(s, operatorId, before.facilityId)
    const d = diff(before, v as Partial<Space>)
    if (!Object.keys(d.after).length) return before
    await s.update("spaces", { spaceId }, { ...v, updatedAt: at } as Partial<Space>)
    await logChange(s, {
      facilityId: before.facilityId,
      targetType: "SPACE",
      targetId: spaceId,
      changeType: v.status && v.status !== before.status ? "STATUS_CHANGE" : "UPDATE",
      before: d.before,
      after: d.after,
      reason: reason ?? null,
      actorType: "OPERATOR",
      actorId: operatorId,
      at,
    })
    return { ...before, ...v, updatedAt: at } as Space
  })
}

// ── 사장님: 슬롯 ──────────────────────────────────────────
export async function ownerSlots(ctx: Ctx, operatorId: string, facilityId: string, q: { from: string; to: string; spaceId?: string }): Promise<OwnerSlotView[]> {
  if (!isLocalDate(q.from) || !isLocalDate(q.to) || q.from > q.to) throw new OwndError("VALIDATION_FAILED", "조회 기간(from, to: YYYY-MM-DD)을 확인해주세요.")
  if (diffDays(q.from, q.to) > 62) throw new OwndError("VALIDATION_FAILED", "한 번에 62일까지 조회할 수 있어요.")
  const now = ctx.clock.now()
  return ctx.repo.read(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    const f = await mustGet(s.get("facilities", { facilityId }), "시설")
    const from = localDayBoundsUtc(q.from, f.timezone).from
    const to = localDayBoundsUtc(q.to, f.timezone).to
    const slots = await s.find("slots", { facilityId, startsAt: { gte: from, lt: to }, ...(q.spaceId ? { spaceId: q.spaceId } : {}) }, { orderBy: [["startsAt", "asc"]] })
    const views = await buildSlotViews(s, slots, now, { facilities: new Map([[facilityId, f]]) })
    // (승인제) 승인 대기 신청 — 점유하지 않으므로 slot view와 따로 모은다. 신청 시각 순
    const requestRows = (await s.find("bookings", { slotId: { in: slots.map((x) => x.slotId) }, status: "REQUESTED" }, { orderBy: [["createdAt", "asc"]] })).filter((b) => !!b.holdExpiresAt && Date.parse(b.holdExpiresAt) > now.getTime())
    const bookingIds = [...views.flatMap((v) => v.occupying.map((b) => b.bookingId)), ...requestRows.map((b) => b.bookingId)]
    const payments = await s.find("payments", { bookingId: { in: bookingIds } })
    const usages = await s.find("usages", { bookingId: { in: bookingIds } })
    const users = new Map((await s.find("users", { userId: { in: [...new Set([...views.flatMap((v) => v.occupying.map((b) => b.userId)), ...requestRows.map((b) => b.userId)])] } })).map((u) => [u.userId, u]))
    const summarize = (b: Booking): OwnerSlotBooking => {
      const pay = payments.filter((p) => p.bookingId === b.bookingId).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0]
      return {
        bookingId: b.bookingId,
        status: b.status,
        partySize: b.partySize,
        totalAmount: b.totalAmount,
        userDisplayName: maskName(users.get(b.userId)?.displayName ?? ""),
        paymentStatus: pay?.status ?? null,
        usageStatus: usages.find((u) => u.bookingId === b.bookingId)?.status ?? null,
      }
    }
    return views.map((v) => {
      // 가용성과 같은 기준: 만료됐지만 아직 정리되지 않은 결제 대기는 자리를 잡지 않는다 → 팀·대표 예약에서 뺀다
      const active = v.occupying.filter((x) => x.status !== "PENDING_PAYMENT" || isHoldActive(x, now))
      const b = active.find((x) => x.status !== "PENDING_PAYMENT") ?? active[0] ?? null
      const { occupying: _o, ...rest } = v
      const parties = [...active].sort((x, y) => x.createdAt.localeCompare(y.createdAt)).map(summarize)
      const requests = requestRows.filter((r) => r.slotId === v.slotId).map(summarize)
      return { ...rest, booking: b ? summarize(b) : null, parties, requests }
    })
  })
}

/** (v6 D14) 가격 단위 검증. 생략 = SLOT */
function pricingUnitOf(v: unknown): PricingUnit {
  if (v === undefined || v === null) return "SLOT"
  if (!(PRICING_UNIT as readonly string[]).includes(String(v))) throw new OwndError("VALIDATION_FAILED", "가격 단위는 SLOT(1회 대관) 또는 PER_PERSON(1인)이에요.")
  return v as PricingUnit
}

/** 새 가격 버전 + (1인 가격이면) 단위 행. 단위 행은 가격 버전과 함께 불변 */
async function insertPrice(s: Store, slotId: string, price: Money, unit: PricingUnit, at: string, operatorId: string): Promise<string> {
  const priceId = newId("price")
  await s.insert("slotPrices", { priceId, slotId, price, effectiveFrom: at, effectiveTo: null, createdAt: at, createdBy: operatorId })
  if (unit === "PER_PERSON") await s.insert("slotPriceUnits", { priceId, pricingUnit: "PER_PERSON", createdAt: at, createdBy: operatorId })
  return priceId
}

export function generateSlots(ctx: Ctx, operatorId: string, spaceId: string, req: GenerateSlotsReq): Promise<{ created: SlotView[]; skipped: Array<{ startsAt: string; reason: string }> }> {
  return generateSlotRange(ctx, spaceId, req, { operatorId }).then(({ created, skipped }) => ({ created, skipped }))
}

type SlotTemplate = Omit<GenerateSlotsReq, "fromDate" | "toDate">
const ROLLOVER_ACTOR = "system:slot-rollover"

/** Called only from the allow-listed management job; never from an app route. */
export async function extendSlotCalendar(ctx: Ctx, facilityId: string, spaceId: string, template: SlotTemplate, dryRun: boolean) {
  const result = await generateSlotRange(ctx, spaceId, template, { facilityId, dryRun })
  return { facilityId, spaceId, count: result.count, inactive: result.inactive }
}

async function generateSlotRange(ctx: Ctx, spaceId: string, request: SlotTemplate | GenerateSlotsReq, actor: { operatorId: string } | { facilityId: string; dryRun: boolean }) {
  const manual = "operatorId" in actor
  const actorId = manual ? actor.operatorId : ROLLOVER_ACTOR
  const dryRun = !manual && actor.dryRun
  if (manual) {
    const req = request as GenerateSlotsReq
    if (!isLocalDate(req.fromDate) || !isLocalDate(req.toDate) || req.fromDate > req.toDate) throw new OwndError("VALIDATION_FAILED", "생성 기간을 확인해주세요.")
    if (diffDays(req.fromDate, req.toDate) > 62) throw new OwndError("VALIDATION_FAILED", "한 번에 최대 63일까지 생성할 수 있어요.")
  }
  const req = request
  if (!Array.isArray(req.startTimes) || !req.startTimes.length || !req.startTimes.every((t) => isLocalTime(t) && t !== "24:00"))
    throw new OwndError("VALIDATION_FAILED", "시작 시각(HH:MM)을 하나 이상 입력해주세요.")
  if (!Number.isInteger(req.durationMinutes) || req.durationMinutes < 30 || req.durationMinutes > 720) throw new OwndError("VALIDATION_FAILED", "이용 시간은 30~720분이에요.")
  const price = req.price === null ? null : assertMoney(req.price, "가격", { min: 0 })
  const unit = pricingUnitOf(req.pricingUnit)
  const now = ctx.clock.now()
  const at = now.toISOString()
  const run = async (s: Store) => {
    const space = await mustGet(s.get("spaces", { spaceId }), "공간")
    if (manual) await assertMembership(s, actorId, space.facilityId)
    else if (space.facilityId !== actor.facilityId) throw new OwndError("VALIDATION_FAILED", "반복 시간표의 시설과 공간이 일치하지 않아요.")
    const f = await mustGet(s.get("facilities", { facilityId: space.facilityId }), "시설")
    if (!manual && (f.status !== "ACTIVE" || space.status !== "ACTIVE")) return { created: [], skipped: [], count: 0, inactive: true }
    const fromDate = manual ? (req as GenerateSlotsReq).fromDate : toLocalDate(now, f.timezone)
    const toDate = manual ? (req as GenerateSlotsReq).toDate : new Date(Date.UTC(Number(fromDate.slice(0, 4)), Number(fromDate.slice(5, 7)) + 1, 0)).toISOString().slice(0, 10)
    const rangeFrom = localDayBoundsUtc(fromDate, f.timezone).from
    const rangeTo = localDayBoundsUtc(addDays(toDate, 1), f.timezone).to
    const existing = await s.find("slots", { spaceId, startsAt: { gte: addHoursIso(rangeFrom, -24), lt: rangeTo }, ...(manual ? { status: { ne: "CLOSED" as const } } : {}) })
    const created: Slot[] = []
    const skipped: Array<{ startsAt: string; reason: string }> = []
    const times = [...new Set(req.startTimes)].sort()
    for (const date of dateRange(fromDate, toDate)) {
      const wd = String(new Date(`${date}T00:00:00Z`).getUTCDay()) as keyof OperatingHours
      const hours = f.operatingHours[wd]
      for (const t of times) {
        const startsAt = localToUtc(date, t, f.timezone)
        const endMin = timeToMinutes(t) + req.durationMinutes
        const endsAt = new Date(Date.parse(startsAt) + req.durationMinutes * 60000).toISOString()
        if (!hours) {
          skipped.push({ startsAt, reason: "휴무일" })
          continue
        }
        if (timeToMinutes(t) < timeToMinutes(hours.open) || endMin > timeToMinutes(hours.close)) {
          skipped.push({ startsAt, reason: `운영시간(${hours.open}–${hours.close}) 밖` })
          continue
        }
        if (Date.parse(startsAt) <= now.getTime()) {
          skipped.push({ startsAt, reason: "이미 지난 시간" })
          continue
        }
        const overlaps = (x: Slot) => x.startsAt < endsAt && x.endsAt > startsAt
        if (existing.some(overlaps) || created.some(overlaps)) {
          skipped.push({ startsAt, reason: "기존 슬롯과 시간이 겹침" })
          continue
        }
        const slot: Slot = {
          slotId: newId("slot"),
          spaceId,
          facilityId: f.facilityId,
          startsAt,
          endsAt,
          status: "OPEN",
          capacity: space.capacity,
          blockReason: null,
          createdAt: at,
          updatedAt: at,
          createdBy: actorId,
          schemaVersion: SCHEMA_VERSION,
        }
        if (!dryRun) {
          await s.insert("slots", slot)
          if (price) await insertPrice(s, slot.slotId, price, unit, at, actorId)
        }
        created.push(slot)
      }
    }
    if (created.length && !dryRun) {
      await logChange(s, {
        facilityId: f.facilityId,
        targetType: "SLOT",
        targetId: spaceId,
        changeType: "CREATE",
        before: null,
        after: {
          spaceId,
          count: created.length,
          fromDate,
          toDate,
          startTimes: req.startTimes,
          durationMinutes: req.durationMinutes,
          price,
          endTime: minutesToTime(Math.min(1440, timeToMinutes(req.startTimes[req.startTimes.length - 1]) + req.durationMinutes)),
        },
        reason: manual ? "슬롯 생성" : "반복 시간표 연장",
        actorType: manual ? "OPERATOR" : "SYSTEM",
        actorId,
        at,
      })
    }
    const views = manual ? await buildSlotViews(s, created, now, { facilities: new Map([[f.facilityId, f]]), spaces: new Map([[spaceId, space]]) }) : []
    return { created: views.map(stripOccupying).map(({ spaceName: _n, ...v }) => v), skipped, count: created.length, inactive: false }
  }
  return dryRun ? ctx.repo.read(run) : ctx.repo.tx(run)
}

function addHoursIso(iso: string, h: number): string {
  return new Date(Date.parse(iso) + h * 3600000).toISOString()
}

async function slotForOperator(s: Store, operatorId: string, slotId: string): Promise<Slot> {
  const slot = await mustGet(s.get("slots", { slotId }), "슬롯", { slotId })
  await assertMembership(s, operatorId, slot.facilityId)
  return slot
}

export async function blockSlot(ctx: Ctx, operatorId: string, slotId: string, reason: string): Promise<SlotView> {
  const why = requireString(reason, "차단 사유", { max: 100 })
  const now = ctx.clock.now()
  return ctx.repo.tx(async (s) => {
    const slot = await slotForOperator(s, operatorId, slotId)
    if (slot.status !== "OPEN") throw new OwndError("INVALID_STATE_TRANSITION", "열려 있는 슬롯만 차단할 수 있어요.", { status: slot.status })
    const [view] = await buildSlotViews(s, [slot], now)
    if (view.availability === "BOOKED" || view.availability === "HELD")
      throw new OwndError("INVALID_STATE_TRANSITION", "예약(또는 결제 대기)이 있는 시간은 차단할 수 없어요. 예약을 먼저 취소해주세요.", { availability: view.availability })
    const at = now.toISOString()
    await s.update("slots", { slotId }, { status: "BLOCKED", blockReason: why, updatedAt: at })
    await logChange(s, { facilityId: slot.facilityId, targetType: "SLOT", targetId: slotId, changeType: "BLOCK", before: { status: slot.status, blockReason: slot.blockReason }, after: { status: "BLOCKED", blockReason: why }, reason: why, actorType: "OPERATOR", actorId: operatorId, at })
    const [after] = await buildSlotViews(s, [{ ...slot, status: "BLOCKED", blockReason: why, updatedAt: at }], now)
    return stripView(after)
  })
}

export async function unblockSlot(ctx: Ctx, operatorId: string, slotId: string): Promise<SlotView> {
  const now = ctx.clock.now()
  return ctx.repo.tx(async (s) => {
    const slot = await slotForOperator(s, operatorId, slotId)
    if (slot.status !== "BLOCKED") throw new OwndError("INVALID_STATE_TRANSITION", "차단된 슬롯만 해제할 수 있어요.", { status: slot.status })
    const at = now.toISOString()
    await s.update("slots", { slotId }, { status: "OPEN", blockReason: null, updatedAt: at })
    await logChange(s, { facilityId: slot.facilityId, targetType: "SLOT", targetId: slotId, changeType: "UNBLOCK", before: { status: "BLOCKED", blockReason: slot.blockReason }, after: { status: "OPEN" }, reason: null, actorType: "OPERATOR", actorId: operatorId, at })
    const [after] = await buildSlotViews(s, [{ ...slot, status: "OPEN", blockReason: null, updatedAt: at }], now)
    return stripView(after)
  })
}

function stripView(v: SlotView & { spaceName: string; occupying: unknown }): SlotView {
  const { occupying: _o, spaceName: _n, ...rest } = v
  return rest
}

export async function setPrices(ctx: Ctx, operatorId: string, req: SetPriceReq): Promise<{ updated: SlotView[] }> {
  const price = assertMoney(req.price, "가격", { min: 0 })
  const unit = pricingUnitOf(req.pricingUnit)
  if (!Array.isArray(req.slotIds) || !req.slotIds.length || req.slotIds.length > 2000) throw new OwndError("VALIDATION_FAILED", "가격을 바꿀 슬롯을 선택해주세요.")
  const now = ctx.clock.now()
  const at = now.toISOString()
  return ctx.repo.tx(async (s) => {
    const slots = await s.find("slots", { slotId: { in: [...new Set(req.slotIds)] } })
    if (slots.length !== new Set(req.slotIds).size) throw new OwndError("NOT_FOUND", "일부 슬롯을 찾을 수 없어요.")
    for (const fid of new Set(slots.map((x) => x.facilityId))) await assertMembership(s, operatorId, fid)
    for (const slot of slots) {
      if (Date.parse(slot.startsAt) <= now.getTime()) throw new OwndError("VALIDATION_FAILED", "지난 시간의 가격은 바꿀 수 없어요.", { slotId: slot.slotId })
      const cur = await s.get("slotPrices", { slotId: slot.slotId, effectiveTo: null })
      const curUnit: PricingUnit = cur && (await s.get("slotPriceUnits", { priceId: cur.priceId })) ? "PER_PERSON" : "SLOT"
      if (cur && cur.price.amount === price.amount && cur.price.currency === price.currency && curUnit === unit) continue
      if (cur) await s.update("slotPrices", { priceId: cur.priceId }, { effectiveTo: at })
      const priceId = await insertPrice(s, slot.slotId, price, unit, at, operatorId)
      await logChange(s, {
        facilityId: slot.facilityId,
        targetType: "SLOT_PRICE",
        targetId: slot.slotId,
        changeType: "PRICE_CHANGE",
        before: cur ? { priceId: cur.priceId, price: cur.price, pricingUnit: curUnit } : null,
        after: { priceId, price, pricingUnit: unit },
        reason: req.reason ?? null,
        actorType: "OPERATOR",
        actorId: operatorId,
        at,
      })
    }
    const fresh = await s.find("slots", { slotId: { in: slots.map((x) => x.slotId) } }, { orderBy: [["startsAt", "asc"]] })
    return { updated: (await buildSlotViews(s, fresh, now)).map(stripView) }
  })
}

export async function changeLog(ctx: Ctx, operatorId: string, facilityId: string, limit = 200): Promise<FacilityChangeLog[]> {
  return ctx.repo.read(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    return s.find("changeLog", { facilityId }, { orderBy: [["changedAt", "desc"]], limit })
  })
}

