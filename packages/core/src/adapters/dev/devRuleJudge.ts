// 개발용 규칙 판단기 (JevClient 구현). **실제 Jev가 아니다.**
// 키워드 사전 기반의 결정론적 판단만 하고, 결과에는 judgeVersion "dev-rule-judge@1", isDevelopment=true를 남긴다.
// 실제 Jev 연결 시 adapters/stubs/jevHttpClient.ts를 구현하고 OWND_JUDGE=jev로 바꾼다.

import type {
  ClassifiedIntent,
  ClassifyUtteranceInput,
  ClassifyUtteranceOutput,
  JevClient,
  JevJudgeMeta,
  JudgeReviewInput,
  JudgeReviewOutput,
  SemanticFitInput,
  SemanticFitOutput,
} from "../../ports/external.ts"
import type { ConditionDimension, Priority, ReviewAspect, ReviewStance } from "../../contract/enums.ts"
import { detectModality } from "../../domain/parser.ts"
import { bumpPriority } from "../../domain/conditions.ts"

export const DEV_JUDGE_VERSION = "dev-rule-judge@1"
const META: JevJudgeMeta = { judgeVersion: DEV_JUDGE_VERSION, questionSchemaVersion: "dev-questions@1", isDevelopment: true }

interface SemanticEntry {
  facet: string
  dimension: ConditionDimension
  re: RegExp
  direction: "MORE" | "LESS"
  confidence: number
}
const SEMANTIC: SemanticEntry[] = [
  { facet: "facility_condition", dimension: "EXPERIENCE_QUALITY", re: /시설\s*(?:이\s*)?좋|시설\s*상태|잘\s*갖춰/, direction: "MORE", confidence: 0.85 },
  { facet: "child_friendly", dimension: "EXPERIENCE_QUALITY", re: /어린이|아이(?:들)?\s*(?:와|랑|도|갈)|유소년/, direction: "MORE", confidence: 0.85 },
  { facet: "cool", dimension: "EXPERIENCE_QUALITY", re: /시원|덥지\s*않|안\s*더운|냉방\s*잘|에어컨\s*빵빵/, direction: "MORE", confidence: 0.9 },
  { facet: "cleanliness", dimension: "EXPERIENCE_QUALITY", re: /깨끗|청결|깔끔|위생/, direction: "MORE", confidence: 0.9 },
  { facet: "beginner_friendly", dimension: "EXPERIENCE_QUALITY", re: /초보|처음\s*(?:하|치|해)|입문/, direction: "MORE", confidence: 0.85 },
  { facet: "cheapness", dimension: "PRICE", re: /저렴|싸[고게면]|싼|비싸지\s*않|안\s*비싼|가성비|부담\s*(?:없|적)/, direction: "LESS", confidence: 0.9 },
  // 모호한 표현: 신뢰도가 낮아 PENDING(확인 질문)으로 간다
  { facet: "cheapness", dimension: "PRICE", re: /적당한\s*가격|합리적/, direction: "LESS", confidence: 0.5 },
]
const TOPICS: Array<{ re: RegExp; facets: string[] }> = [
  { re: /가격|비용|돈|요금|금액/, facets: ["max_price", "cheapness"] },
  { re: /시간대|시간/, facets: ["time_range"] },
  { re: /날짜|요일|언제/, facets: ["date"] },
  { re: /지역|위치|동네|어디|거리/, facets: ["region", "distance_km"] },
  { re: /인원|사람\s*수/, facets: ["party_size"] },
  { re: /종목/, facets: ["sport"] },
  { re: /시원|온도|더위/, facets: ["cool"] },
  { re: /청결|깨끗/, facets: ["cleanliness"] },
  { re: /초보/, facets: ["beginner_friendly"] },
]
const COMPARATIVE = /더\s*(?:저렴|싸|싼|시원|깨끗|가까)|좀\s*더|훨씬/

function priorityOf(text: string): Priority {
  const { modality, emphasis } = detectModality(text)
  if (emphasis || modality === "REQUIRED") return "HIGH"
  if (modality === "PREFERRED") return "MEDIUM"
  return "LOW"
}
const ORDER: Priority[] = ["LOW", "MEDIUM", "HIGH"]
const maxP = (a: Priority, b: Priority): Priority => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b)

export class DevRuleJudge implements JevClient {
  readonly isDevelopment = true
  readonly judgeVersion = DEV_JUDGE_VERSION

  async classifyUtterance(input: ClassifyUtteranceInput): Promise<ClassifyUtteranceOutput> {
    const intents: ClassifiedIntent[] = []
    const allowed = new Set(input.allowedFacets.map((f) => f.facet))
    for (const fragment of input.fragments) {
      const { modality } = detectModality(fragment)
      const hits = SEMANTIC.filter((e) => e.re.test(fragment) && allowed.has(e.facet))
      // 같은 facet은 신뢰도 높은 것 하나만
      const byFacet = new Map<string, SemanticEntry>()
      for (const h of hits) if (!byFacet.has(h.facet) || byFacet.get(h.facet)!.confidence < h.confidence) byFacet.set(h.facet, h)

      if (modality === "RETRACT") {
        const facets = new Set<string>([...byFacet.keys()])
        for (const t of TOPICS) if (t.re.test(fragment)) t.facets.forEach((f) => facets.add(f))
        let any = false
        for (const f of facets) {
          for (const c of input.activeConditions.filter((a) => a.facet === f)) {
            intents.push({
              fragment,
              facet: f,
              dimension: c.dimension,
              necessity: "UNKNOWN",
              direction: null,
              priority: null,
              relation: { kind: "RETRACTS", conditionId: c.conditionId },
              confidence: 0.9,
            })
            any = true
          }
        }
        if (!any) intents.push(unrelated(fragment))
        continue
      }

      if (!byFacet.size) {
        intents.push(unrelated(fragment))
        continue
      }
      for (const e of byFacet.values()) {
        const existing = input.activeConditions.find((a) => a.facet === e.facet)
        let priority = priorityOf(fragment)
        let relation: ClassifiedIntent["relation"] = { kind: "NEW", conditionId: null }
        if (existing) {
          relation = { kind: "MODIFIES", conditionId: existing.conditionId }
          // "좀 더 저렴한" 같은 비교 표현은 기존 우선순위를 한 단계 올린다
          if (COMPARATIVE.test(fragment)) priority = maxP(bumpPriority(existing.priority), priority === "HIGH" ? "HIGH" : "LOW")
        } else if (COMPARATIVE.test(fragment)) {
          priority = maxP(priority, "MEDIUM")
        }
        intents.push({
          fragment,
          facet: e.facet,
          dimension: e.dimension,
          necessity: modality === "REQUIRED" ? "REQUIRED" : "PREFERRED",
          direction: e.direction,
          priority,
          relation,
          confidence: e.confidence,
        })
      }
    }
    return { intents, meta: META }
  }

  async semanticFit(input: SemanticFitInput): Promise<SemanticFitOutput> {
    const ev = input.evidence
    const signals: number[] = []
    const review = (aspect: ReviewAspect) => {
      const a = ev.reviewAspects.find((r) => r.aspect === aspect)
      if (a && a.sample >= 3) signals.push((a.positive + 0.5 * a.mixed) / a.sample)
    }
    const desc = ev.facilityDescription
    switch (input.facet) {
      case "cool":
        if (ev.amenities.includes("AIR_CONDITIONING")) signals.push(0.85)
        if (ev.spaceAttributes.indoor === true) signals.push(0.6)
        if (/시원|냉방|에어컨/.test(desc)) signals.push(0.75)
        review("TEMPERATURE_COMFORT")
        break
      case "cleanliness":
        if (/깨끗|청결|잘\s*관리|관리가\s*잘|쾌적하게\s*관리/.test(desc)) signals.push(0.7)
        review("CLEANLINESS")
        break
      case "beginner_friendly":
        if (/초보/.test(desc)) signals.push(0.8)
        review("BEGINNER_FRIENDLINESS")
        break
      default:
        return { fit: null, insufficientEvidence: true, confidence: 0, meta: META }
    }
    if (!signals.length) return { fit: null, insufficientEvidence: true, confidence: 0, meta: META }
    const fit = Math.round((signals.reduce((s, x) => s + x, 0) / signals.length) * 1e4) / 1e4
    return { fit, insufficientEvidence: false, confidence: Math.min(0.9, 0.5 + 0.1 * signals.length), meta: META }
  }

  async judgeReview(input: JudgeReviewInput): Promise<JudgeReviewOutput> {
    const body = input.maskedBody
    const decisions = input.aspects.map((aspect) => {
      const rule = REVIEW_RULES[aspect]
      if (!rule) return { aspect, stance: "UNDETERMINED" as ReviewStance, intensity: null, confidence: 0.3 }
      const neg = rule.neg.filter((r) => r.test(body)).length
      const pos = rule.pos.filter((r) => r.test(body.replace(/불친절|깨끗하지\s*않|청결하지\s*않/g, ""))).length
      const tagHit = input.tags.some((t) => rule.tags.includes(t))
      let stance: ReviewStance = "NOT_RELATED"
      let confidence = 0.7
      if (pos && neg) {
        stance = "MIXED"
        confidence = 0.65
      } else if (neg) {
        stance = "NEGATIVE"
        confidence = 0.75
      } else if (pos) {
        stance = "POSITIVE"
        confidence = tagHit ? 0.85 : 0.75
      } else if (tagHit) {
        // 본문 근거 없이 태그만 있음 → 낮은 신뢰도(검토 대상)
        stance = "POSITIVE"
        confidence = 0.55
      }
      const intensity = stance === "NOT_RELATED" ? null : Math.min(1, 0.5 + 0.25 * (pos + neg))
      return { aspect, stance, intensity, confidence }
    })
    return { decisions, meta: META }
  }
}

function unrelated(fragment: string): ClassifiedIntent {
  return { fragment, facet: null, dimension: null, necessity: "UNKNOWN", direction: null, priority: null, relation: { kind: "UNRELATED", conditionId: null }, confidence: 0 }
}

const REVIEW_RULES: Partial<Record<ReviewAspect, { pos: RegExp[]; neg: RegExp[]; tags: string[] }>> = {
  CLEANLINESS: { pos: [/깨끗|청결|깔끔/], neg: [/더럽|지저분|냄새|깨끗하지\s*않|청결하지\s*않/], tags: ["시설이 깨끗해요"] },
  TEMPERATURE_COMFORT: { pos: [/시원|따뜻|쾌적/], neg: [/더웠|더워|덥고|덥다|추웠|추워|춥/], tags: [] },
  PARKING: { pos: [/주차[^.]*(?:편|쉽|넓|가능|무료)/], neg: [/주차[^.]*(?:어렵|불편|없|좁|힘들)/], tags: ["주차가 편해요"] },
  BEGINNER_FRIENDLINESS: { pos: [/초보[^.]*(?:좋|친절|편|추천)|처음[^.]*(?:좋|편)/], neg: [/초보[^.]*(?:어렵|힘들|비추)/], tags: [] },
  ACCESSIBILITY: { pos: [/접근성|역에서\s*가깝|가까워|교통이?\s*편/], neg: [/멀어|멀고|찾기\s*어렵/], tags: ["접근성이 좋아요"] },
  STAFF: { pos: [/친절/], neg: [/불친절|무례|응대가?\s*별로/], tags: ["직원이 친절해요"] },
  FACILITY_CONDITION: { pos: [/관리[^.]*잘|상태[^.]*좋|조명[^.]*밝|코트[^.]*좋/], neg: [/낡|고장|파손|미끄러/], tags: [] },
  PRICE_VALUE: { pos: [/합리적|저렴|가성비/], neg: [/비싸|비쌌/], tags: ["가격이 합리적이에요"] },
}
