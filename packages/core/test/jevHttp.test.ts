import { test } from "node:test"
import assert from "node:assert/strict"
import { JevHttpClient } from "../src/adapters/stubs/notConnected.ts"
import type { SemanticFitInput } from "../src/ports/external.ts"

const evidence = (description: string): SemanticFitInput => ({ facet: "cleanliness", direction: "MORE", evidence: { evidenceVersion: "fixture@1", facilityDescription: description, amenities: [], spaceAttributes: {}, reviewAspects: [] } })

test("홈 직접 재정렬: 전체 요청 맥락과 후보를 한 번 보내 후보별 Score만 받음", async () => {
  let calls = 0
  const client = new JevHttpClient("https://api.typesafe.ai", { apiKey: "fixture-only", fetchImpl: async (_url, init) => {
    calls++
    const body = JSON.parse(String(init?.body))
    assert.deepEqual(body.state.requests, ["축구장", "어린이 가까운 곳"])
    assert.equal(Object.keys(body.questions).length, 2)
    assert.ok(Object.values(body.questions).every((q: any) => q.type === "score"))
    return Response.json({ model: "jev-fixture", answers: { p0: { type: "score", score: 1, confidence: 0.9 }, p1: { type: "score", score: 3.8, confidence: 0.9 } } })
  } })
  const out = await client.rankPlaces({ requests: ["축구장", "어린이 가까운 곳"], places: [{ key: "adult", description: "일반 축구장", distanceKm: 0.2, minPriceKrw: null }, { key: "child", description: "어린이 축구교실", distanceKm: 0.4, minPriceKrw: null }] })
  assert.equal(calls, 1)
  assert.deepEqual(out.items.map((i) => i.score), [0.25, 0.95])
  assert.equal(out.meta.isDevelopment, false)
})

test("Jev HTTP: 호스트만 설정한 BASE_URL도 HTTPS System One 주소로 정규화", async () => {
  let called = ""
  const client = new JevHttpClient("api.typesafe.ai", { apiKey: "fixture-only", fetchImpl: async (url) => { called = String(url); return Response.json({ model: "jev-fixture", answers: { p0: { type: "score", score: 3, confidence: 0.8 } } }) } })
  await client.rankPlaces({ requests: ["실내 풋살"], places: [{ key: "a", description: "실내 풋살장", distanceKm: 1, minPriceKrw: null }] })
  assert.equal(called, "https://api.typesafe.ai/v1/systemone")
})

test("Jev HTTP: 같은 시점의 장소 판단을 묶어서 실제 API 계약으로 전송하고 Score를 0~1로 변환", async () => {
  const calls: Array<{ url: string; body: any }> = []
  const client = new JevHttpClient("https://api.typesafe.ai", { apiKey: "fixture-only", fetchImpl: async (url, init) => {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-only")
    const body = JSON.parse(String(init?.body))
    calls.push({ url: String(url), body })
    const answers = Object.fromEntries(Object.entries(body.questions).map(([id, q]: [string, any]) => [id, q.type === "noul" ? { type: "noul", noul: 0.99 } : { type: "score", score: id.includes("_0_") ? 3.6 : 0.4, confidence: 0.95 }]))
    return Response.json({ model: "jev-fixture", answers })
  } })
  const [a, b] = await Promise.all([client.semanticFit(evidence("깨끗하게 관리됨")), client.semanticFit(evidence("위생 불량"))])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, "https://api.typesafe.ai/v1/systemone")
  assert.equal(calls[0].body.model, "jev-latest")
  assert.equal(a.meta.isDevelopment, false)
  assert.equal(a.meta.judgeVersion, "jev-fixture")
  assert.equal(a.fit, 0.9)
  assert.equal(b.fit, 0.1)
})

test("Jev HTTP: 독립적인 여러 facet을 동시에 인식하고 각각 조건으로 반환", async () => {
  const client = new JevHttpClient("https://api.typesafe.ai/v1/systemone", { apiKey: "fixture-only", fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    const answers = Object.fromEntries(Object.entries(body.questions).map(([id, q]: [string, any]) => {
      if (q.type === "noul") return [id, { type: "noul", noul: 0.99 }]
      const choice = Object.keys(q.criteria)[0]
      return [id, { type: "choice", choice, confidence: 0.98, probabilities: { [choice]: 1 } }]
    }))
    return Response.json({ model: "jev-fixture", answers })
  } })
  const result = await client.classifyUtterance({ utterance: "쾌적하고 위생적인 곳", fragments: ["쾌적하고 위생적인 곳"], activeConditions: [], allowedFacets: [{ facet: "cool", dimension: "EXPERIENCE_QUALITY", allowedModes: ["RANK"] }, { facet: "cleanliness", dimension: "EXPERIENCE_QUALITY", allowedModes: ["RANK"] }] })
  assert.deepEqual(result.intents.map((i) => i.facet), ["cool", "cleanliness"])
  assert.equal(result.meta.isDevelopment, false)
})

test("Jev HTTP: 부차적인 우선순위 선택의 불확실성 때문에 명확한 조건을 PENDING으로 만들지 않음", async () => {
  const client = new JevHttpClient("https://api.typesafe.ai", { apiKey: "fixture-only", fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    const answers = Object.fromEntries(Object.entries(body.questions).map(([id, q]: [string, any]) => [id, q.type === "noul" ? { type: "noul", noul: 0.99 } : { type: "choice", choice: Object.keys(q.criteria)[0], confidence: 0.1 }]))
    return Response.json({ model: "jev-fixture", answers })
  } })
  const result = await client.classifyUtterance({ utterance: "위생적인 곳", fragments: ["위생적인 곳"], activeConditions: [], allowedFacets: [{ facet: "cleanliness", dimension: "EXPERIENCE_QUALITY", allowedModes: ["RANK"] }] })
  assert.equal(result.intents[0].confidence, 0.99)
  assert.equal(result.intents[0].priority, "LOW")
  assert.equal(result.intents[0].necessity, "PREFERRED")
})

test("Jev HTTP: 인증 실패·누락 응답은 키나 제공자 본문을 노출하지 않고 실패", async () => {
  const client = new JevHttpClient("https://api.typesafe.ai", { apiKey: "fixture-only", fetchImpl: async () => new Response("fixture-only", { status: 401 }) })
  await assert.rejects(client.semanticFit(evidence("시설 설명")), (e: any) => !String(e).includes("fixture-only") && String(e).includes("401"))
})

test("Jev HTTP: 발화 분류는 존재·세부 질문을 한 요청에 함께 보내고(왕복 1번) 존재가 확인된 항목만 조건으로", async () => {
  let calls = 0
  const client = new JevHttpClient("https://api.typesafe.ai/v1/systemone", { apiKey: "fixture-only", fetchImpl: async (_url, init) => {
    calls++
    const body = JSON.parse(String(init?.body))
    const types = new Set(Object.values(body.questions).map((q: any) => q.type))
    assert.ok(types.has("noul") && types.has("choice"), "존재(noul)와 세부(choice)를 같이 보냄")
    const answers = Object.fromEntries(Object.entries(body.questions).map(([id, q]: [string, any]) => {
      if (q.type === "noul") return [id, { type: "noul", noul: q.instructions.dimension.includes("시원") ? 0.95 : 0.05 }]
      const choice = Object.keys(q.criteria)[0]
      return [id, { type: "choice", choice, confidence: 0.9, probabilities: { [choice]: 0.9 } }]
    }))
    return Response.json({ model: "jev-fixture", answers })
  } })
  const out = await client.classifyUtterance({ utterance: "시원한 곳", fragments: ["시원한 곳"], activeConditions: [], allowedFacets: [{ facet: "cool", dimension: "EXPERIENCE_QUALITY", allowedModes: ["RANK"] }, { facet: "cleanliness", dimension: "EXPERIENCE_QUALITY", allowedModes: ["RANK"] }] })
  assert.equal(calls, 1)
  assert.deepEqual(out.intents.map((i) => i.facet), ["cool"])
})
