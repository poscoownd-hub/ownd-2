// 외부 스포츠 자원(v3) 로컬 E2E 검증 — 임시 DB 전용.
// 사용: OWND_DATA_DIR=<임시 폴더> node tools/local/verifyPublicSportsE2E.ts [--port 8899] [--keep]
// - 프로젝트 .data(현재 데이터)·클라우드에는 쓰지 않는다(경로 검사). 루트 .env도 읽지 않게 격리한다(실제 키 사용 안 함).
// - 공유누리는 픽스처 응답을 주는 가짜 fetch로 대신한다(실제 API 미호출). CSV는 픽스처 파일.
// 결과: <OWND_DATA_DIR>/PUBLIC_SPORTS_RESULT.md (임시 폴더)

import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { PROJECT_ROOT, loadConfig } from "../../packages/core/src/config.ts"
import { createContainer } from "../../packages/core/src/container.ts"
import { EshareClient } from "../../packages/core/src/adapters/eshare/eshareClient.ts"
import type { FetchLike } from "../../packages/core/src/adapters/http/safeHttp.ts"
import { decodeCsv, rowsFromCsv } from "../../packages/core/src/adapters/yeonsu/sportsBusiness.ts"
import * as publicSports from "../../packages/core/src/services/publicSports.ts"

const args = process.argv.slice(2)
const port = Number(args[args.indexOf("--port") + 1] || 8899)
const keep = args.includes("--keep")
const dataDir = process.env.OWND_DATA_DIR ? resolve(process.env.OWND_DATA_DIR) : null
if (!dataDir) throw new Error("OWND_DATA_DIR(임시 폴더)를 지정하세요. 현재 데이터 폴더에는 실행하지 않아요.")
if (dataDir === resolve(PROJECT_ROOT, ".data") || dataDir.startsWith(resolve(PROJECT_ROOT, ".data") + "/")) throw new Error("프로젝트 .data에는 실행하지 않아요(현재 데이터 보호).")
const isolatedEnv = { ...process.env, OWND_DATA_DIR: dataDir, OWND_STORE: "sqlite", OWND_OBJECT_STORAGE: "local", OWND_ENV_FILE: resolve(dataDir, ".env.none"), PORT: String(port), OWND_CORS_ORIGINS: "http://localhost:8083,http://127.0.0.1:8083" }
for (const k of Object.keys(isolatedEnv)) if (/^(OWND_ESHARE_|OWND_DATA_GO_KR|OWND_YEONSU_|KAKAO_MAPS_|EXPO_PUBLIC_KAKAO_MAPS_)/.test(k)) delete (isolatedEnv as Record<string, string | undefined>)[k]

const results: Array<{ step: string; ok: boolean; detail: string }> = []
const check = (step: string, ok: boolean, detail: string) => {
  results.push({ step, ok, detail })
  console.log(`${ok ? "✔" : "✘"} ${step} — ${detail}`)
}

// 1) 임시 DB 시드(자체 시설·사업자 계정)
const seed = spawnSync(process.execPath, ["tools/local/seed.ts", "--reset"], { cwd: PROJECT_ROOT, env: isolatedEnv, encoding: "utf8" })
check("임시 DB 시드", seed.status === 0, (seed.stdout.split("\n").find((l) => l.includes("시드 완료")) ?? seed.stderr.slice(0, 200)).trim())

// 2) 외부 자원 적재(픽스처): 공유누리 가짜 fetch + CSV 파일
const fix = (n: string) => readFileSync(resolve(PROJECT_ROOT, "packages/core/test/fixtures", n), "utf8")
const fakeEshare: FetchLike = async (url, init) => {
  const u = new URL(url)
  const page = Number(u.searchParams.get("pageNo") ?? "1")
  let body = '{"totalCount":0,"data":[]}'
  if (u.pathname.includes("/rsrc/list/010500/")) body = [fix("eshare-sports-page1.json"), fix("eshare-sports-page2.json")][page - 1] ?? body
  else if (u.pathname.includes("/rsrc/list/010700/") && page === 1) body = fix("eshare-parking.json")
  else if (u.pathname.includes("/rsrc/list/040000/") && page === 1) body = fix("eshare-education.json")
  else if (u.pathname.includes("/rsrc/detail/")) {
    const want: string[] = JSON.parse(init?.body ?? "{}").rsrcNoList ?? []
    body = JSON.stringify({ data: (JSON.parse(fix("eshare-detail.json")).data as Array<{ rsrcNo: string }>).filter((d) => want.includes(d.rsrcNo)) })
  } else if (/\/rsrc\/list\/[^/]+$/.test(u.pathname) && page === 1) body = fix("eshare-resources.json")
  return { ok: true, status: 200, text: async () => body }
}
const container = createContainer(loadConfig(isolatedEnv))
const K = "FIXTURE-KEY-NOT-REAL-0000"
const runs = await publicSports.syncEshare(container.ctx, new EshareClient({ keys: { sportsList: K, parkingList: K, educationList: K, resourceList: K, resourceDetail: K, classification: null, agency: null }, fetchImpl: fakeEshare, pageSize: 2 }), {})
check("공유누리 픽스처 수집 4개 범위", runs.length === 4 && runs.every((r) => r.status !== "FAILED"), runs.map((r) => `${r.scope}:${r.status}(+${r.inserted})`).join(", "))
const csv = rowsFromCsv(decodeCsv(new Uint8Array(readFileSync(resolve(PROJECT_ROOT, "packages/core/test/fixtures/yeonsu-sports-business.csv")))).text)
const csvRun = await publicSports.importSportsBusiness(container.ctx, csv.rows, { source: "YEONSU_SPORTS_BUSINESS_CSV", scope: "csv:fixture", sourceUpdatedAt: "2026-05-29", parseSkipped: csv.skipped.length })
check("체육시설업 CSV 픽스처 가져오기", csvRun.inserted === 4, `추가 ${csvRun.inserted} · 제외 ${csvRun.skipped}`)
await container.ctx.repo.close()

// 3) 임시 서버 기동
const server: ChildProcess = spawn(process.execPath, ["server/src/main.ts"], { cwd: PROJECT_ROOT, env: isolatedEnv, stdio: ["ignore", "pipe", "pipe"] })
let serverLog = ""
server.stdout?.on("data", (d) => (serverLog += d))
server.stderr?.on("data", (d) => (serverLog += d))
const base = `http://127.0.0.1:${port}/api`
for (let i = 0; i < 50; i++) {
  try {
    if ((await fetch(`${base}/health`)).ok) break
  } catch {
    /* 기동 대기 */
  }
  await new Promise((r) => setTimeout(r, 200))
}
const get = async (path: string, headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}${path}`, { headers })
  return { status: r.status, body: (await r.json()) as any } // eslint-disable-line @typescript-eslint/no-explicit-any
}
const send = async (method: string, path: string, body: unknown, headers: Record<string, string>) => {
  const r = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
  return { status: r.status, body: (await r.json()) as any } // eslint-disable-line @typescript-eslint/no-explicit-any
}

try {
  check(".env 격리(서버가 키를 읽지 않음)", serverLog.includes(".env 없음"), serverLog.split("\n").find((l) => l.includes(".env")) ?? "")
  const pc = await get("/public/config")
  check("공개 설정: 키 없음 처리·서버 키 미노출", pc.status === 200 && pc.body.maps.kakaoJavascriptKey === null && pc.body.maps.webState === "disabled" && !JSON.stringify(pc.body).includes("KAKAO_MAPS_REST_API_KEY"), `webState=${pc.body.maps.webState}, eshare.sportsList=${pc.body.providers["eshare.sportsList"]?.state}`)
  const all = await get("/places?region=INCHEON_YEONSU")
  const ext = all.body.items.filter((i: { kind: string }) => i.kind === "EXTERNAL_LISTING")
  check("통합 검색: 연수구 외부 자원", all.status === 200 && ext.length >= 5 && ext.every((i: { owndReviews: string }) => i.owndReviews === "NOT_APPLICABLE"), `외부 ${ext.length}건 · 출처 ${all.body.sources.map((s: { source: string; listings: number }) => `${s.source}:${s.listings}`).join(", ")}`)
  const programs = await get("/places?region=INCHEON_YEONSU&kind=PROGRAM")
  check("운동 강좌 필터(일반 교육 제외)", programs.body.items.map((i: { name: string }) => i.name).sort().join(",") === "아침 필라테스 교실,어르신 수영 강좌", programs.body.items.map((i: { name: string }) => i.name).join(", "))
  const parking = await get("/places?region=INCHEON_YEONSU&kind=PARKING")
  check("공유 주차장 목록", parking.body.items.length === 2, `${parking.body.items.length}건`)
  const tennis = ext.find((i: { name: string }) => i.name === "가상 연수 테니스장")
  const det = await get(`/places/external/${tennis.id}`)
  check("외부 상세: 예약 경로·주변 주차장·데이터 성격", det.status === 200 && det.body.channel.channelId === "YSFSMC" && det.body.nearbyParking.length === 1 && det.body.dataNotes.some((n: string) => n.includes("실시간 슬롯)가 아니에요")), `채널 ${det.body.channel.name} · CTA ${det.body.channel.cta.label} · 주차 ${det.body.nearbyParking.map((p: { name: string }) => p.name).join(",")}`)
  const near = await get("/parking/nearby?lat=37.4102&lng=126.6801&radiusKm=1")
  check("주변 주차장 API", near.body.items.length === 1, `${near.body.items.length}건`)
  const ch = await get("/booking-channels")
  check("공식 예약 경로 레지스트리", ch.body.items.length === 6 && ch.body.items.every((c: { homeUrl: string }) => c.homeUrl.startsWith("https://")), ch.body.items.map((c: { channelId: string }) => c.channelId).join(", "))
  const prov = await get("/dev/providers")
  check("제공자 상태(비밀값 없음)", prov.status === 200 && !JSON.stringify(prov.body).includes(K), prov.body.dotenv)

  // 4) 민간 파트너 자체 시설 등록 → 소비자 통합 검색 반영(HTTP, 사장님 API)
  const op = { "x-ownd-operator": "opr_futsal_a" }
  const hours = { open: "08:00", close: "22:00" }
  const fac = await send("POST", "/owner/facilities", { name: "파트너 송도 탁구클럽", ownership: "PRIVATE", address: "인천광역시 연수구 가상로 40", regionCode: "INCHEON_YEONSU", regionLabel: "연수구 송도동", location: { lat: 37.39, lng: 126.65 }, sports: ["TABLE_TENNIS"], description: "탁구대 6대", parkingInfo: "건물 주차", amenities: ["PARKING"], imageKeys: [], externalBookingUrl: null, operatingHours: { "0": hours, "1": hours, "2": hours, "3": hours, "4": hours, "5": hours, "6": hours } }, op)
  const sp = await send("POST", `/owner/facilities/${fac.body.facilityId}/spaces`, { name: "탁구대 1", sport: "TABLE_TENNIS", capacity: 4, indoor: true, attributes: {} }, op)
  const d = new Date(Date.now() + 86400000)
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(d)
  const gen = await send("POST", `/owner/spaces/${sp.body.spaceId}/slots/generate`, { fromDate: ymd, toDate: ymd, startTimes: ["19:00", "20:00"], durationMinutes: 60, price: { amount: 8000, currency: "KRW" } }, op)
  check("사장님: 연수구 시설·공간·슬롯·가격 등록", fac.status === 200 && sp.status === 200 && gen.body.created?.length === 2, `${fac.body.facilityId} · 슬롯 ${gen.body.created?.length}`)
  const tt = await get("/places?region=INCHEON_YEONSU&sport=TABLE_TENNIS")
  const first = tt.body.items[0]
  check("소비자 통합 검색: 자체 시설이 먼저(DIRECT_SLOT)·외부와 구분", first?.kind === "OWND_FACILITY" && first.connectionLevel === "DIRECT_SLOT" && first.minPriceKrw === 8000 && tt.body.items.some((i: { kind: string }) => i.kind === "EXTERNAL_LISTING"), tt.body.items.map((i: { kind: string; name: string; connectionLevel: string }) => `${i.name}(${i.connectionLevel})`).join(", "))
  await send("PATCH", `/owner/facilities/${fac.body.facilityId}`, { name: "파트너 송도 탁구클럽 2호점", reason: "상호 변경" }, op)
  const tt2 = await get("/places?region=INCHEON_YEONSU&sport=TABLE_TENNIS")
  check("사장님 변경 → 소비자 반영", tt2.body.items[0]?.name === "파트너 송도 탁구클럽 2호점", tt2.body.items[0]?.name)
  const slots = await get(`/facilities/${fac.body.facilityId}/slots?date=${ymd}`)
  check("소비자 상세 슬롯(자체 재고만)", slots.body.slots.length === 2 && slots.body.slots.every((s: { availability: string }) => s.availability === "AVAILABLE"), `${slots.body.slots.length}개 AVAILABLE`)
  const extSlots = await get(`/facilities/${tennis.id}`)
  check("외부 자원은 예약 시설 API로 조회되지 않음(재고 없음)", extSlots.status === 404, `HTTP ${extSlots.status}`)
  const bad = await get("/places?kind=EVIL")
  check("잘못된 kind 거절", bad.status === 400, `HTTP ${bad.status}`)
} finally {
  if (!keep) server.kill("SIGTERM")
}

const pass = results.filter((r) => r.ok).length
const md = [
  "# 외부 스포츠 자원(v3) 로컬 E2E 결과",
  "",
  `실행: ${new Date().toISOString()} · 임시 DB(현재 데이터·클라우드 미사용) · 포트 ${port}`,
  `실제 공유누리·공공데이터포털·카카오 호출 없음 — 픽스처(합성 데이터)와 가짜 fetch 사용. 실제 응답 형식 검증은 키 주입 후 별도.`,
  `결과: ${pass}/${results.length} 통과`,
  "",
  ...results.map((r) => `- ${r.ok ? "✅" : "❌"} ${r.step} — ${r.detail}`),
  "",
].join("\n")
const reportPath = resolve(dataDir, "PUBLIC_SPORTS_RESULT.md")
writeFileSync(reportPath, md)
console.log(`\n${pass}/${results.length} 통과 — ${reportPath}${keep ? ` · 서버 유지(포트 ${port}, PID ${server.pid})` : ""}`)
if (pass !== results.length) process.exitCode = 1
