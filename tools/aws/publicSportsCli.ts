// 외부 스포츠 자원 수집·가져오기 CLI (HTTP로 열지 않는다).
//   npm run sync:eshare        [-- --scopes sports,parking,education,resources] [--no-details]
//   npm run import:yeonsu-csv  -- <CSV 경로> [--base-date 2026-05-29]
//   npm run sync:yeonsu-api
//   npm run places:geocode     -- [--limit 20] --confirm-billable-calls --confirm-kakao-storage-permitted
//                              (카카오 REST 키 필요. 두 확인 플래그가 없으면 호출하지 않음 — 결과 DB 저장 허용은 카카오 확인 전까지 미확정)
//   npm run places:status
//
// --target admin-lambda (sync-eshare / import-yeonsu-csv / sync-yeonsu-api):
//   외부 호출·분류는 이 Mac에서 하고(키는 Mac .env에만), 검증된 배치를 관리 전용 Lambda의 external-import 작업으로 보낸다.
//   비공개 RDS(NAT 없음)에 외부 키를 복제하지 않기 위한 경로. 로컬 저장소는 열지 않는다.
//   필요: OWND_ADMIN_AWS_PROFILE, OWND_ADMIN_LAMBDA_FUNCTION (앱용 ownd 프로필·ownd-dev-api 불가), 관리 함수의 OWND_ADMIN_OPS에 external-import
// 쓰기 대상: 현재 설정의 저장소(OWND_STORE/OWND_DB_PATH/OWND_DATA_DIR). 외부 자원 테이블에만 추가·갱신하며 기존 데이터를 지우지 않는다.
// 키 값은 출력하지 않는다.

import { readFile } from "node:fs/promises"
import { basename } from "node:path"
import { describeDotEnv, loadDotEnv } from "../../packages/core/src/env.ts"
import { loadConfig } from "../../packages/core/src/config.ts"
import { createContainer } from "../../packages/core/src/container.ts"
import { loadProviders, providerStatus } from "../../packages/core/src/providers.ts"
import { EshareClient } from "../../packages/core/src/adapters/eshare/eshareClient.ts"
import { decodeCsv, fetchSportsBusinessApi, rowsFromCsv } from "../../packages/core/src/adapters/yeonsu/sportsBusiness.ts"
import { KakaoAddressGeocoder } from "../../packages/core/src/adapters/kakao/kakaoLocal.ts"
import * as publicSports from "../../packages/core/src/services/publicSports.ts"
import { adminInvokeConfig, assertAdminPrincipal, invokeAdmin } from "./adminInvoke.ts"

const [cmd, ...args] = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const opt = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

const dotenv = loadDotEnv()
const providers = loadProviders()
const target = opt("--target") ?? "local"
if (!["local", "admin-lambda"].includes(target)) throw new Error("--target은 local | admin-lambda 예요.")
if (target === "admin-lambda" && !["sync-eshare", "import-yeonsu-csv", "sync-yeonsu-api", "geocode"].includes(cmd ?? "")) throw new Error("admin-lambda 대상은 sync-eshare · import-yeonsu-csv · sync-yeonsu-api · geocode만 지원해요.")
const container = target === "local" ? createContainer(loadConfig()) : null
const ctx = container?.ctx
console.log(describeDotEnv(dotenv))
console.log(`저장소: ${container ? container.adapters.store : "관리 전용 Lambda(external-import)"}`)
const now = () => new Date().toISOString()
const admin = target === "admin-lambda" ? adminInvokeConfig() : null
if (admin) await assertAdminPrincipal(admin)

/** 배치 반영: 로컬은 같은 프로세스 저장소, admin-lambda는 관리 함수가 다시 검증 후 반영 */
async function apply(batch: publicSports.ExternalBatch) {
  if (!admin) return publicSports.applyExternalBatch(ctx!, batch)
  const out = (await invokeAdmin(admin, { op: "external-import", batch })) as { ok: boolean; result?: unknown; error?: { code: string; message: string } }
  if (!out.ok) throw new Error(`관리 함수 거절: ${out.error?.code} ${out.error?.message}`)
  return out.result as Awaited<ReturnType<typeof publicSports.applyExternalBatch>>
}

function printRun(r: Awaited<ReturnType<typeof publicSports.importSportsBusiness>>) {
  console.log(`- [${r.source}/${r.scope}] ${r.status} · 받음 ${r.fetched} · 추가 ${r.inserted} · 변경 ${r.updated} · 동일 ${r.unchanged} · 제외 ${r.skipped} · 출처에서 사라짐 ${r.markedMissing} · API 호출 ${r.apiCalls}${r.error ? ` · 오류 ${r.error}` : ""}`)
  for (const n of r.notes) console.log(`    · ${n}`)
}

try {
  if (cmd === "status") {
    console.log(JSON.stringify(providerStatus(providers), null, 2))
    const res = await publicSports.places(ctx!, { include: ["external"], limit: 1 })
    for (const s of res.sources) console.log(`- ${s.sourceLabel}: ${s.listings}건 · 마지막 성공 ${s.lastFetchedAt ?? "없음"} · 마지막 실행 ${s.lastRunStatus ?? "없음"}`)
  } else if (cmd === "sync-eshare") {
    const keys = {
      sportsList: providers.eshare.sportsList.info.state === "configured" ? providers.eshare.sportsList.key : null,
      parkingList: providers.eshare.parkingList.info.state === "configured" ? providers.eshare.parkingList.key : null,
      educationList: providers.eshare.educationList.info.state === "configured" ? providers.eshare.educationList.key : null,
      resourceList: providers.eshare.resourceList.info.state === "configured" ? providers.eshare.resourceList.key : null,
      resourceDetail: providers.eshare.resourceDetail.info.state === "configured" ? providers.eshare.resourceDetail.key : null,
      classification: providers.eshare.classification.info.state === "configured" ? providers.eshare.classification.key : null,
      agency: providers.eshare.agency.info.state === "configured" ? providers.eshare.agency.key : null,
    }
    const anyKey = Object.values(keys).some(Boolean)
    const client = anyKey ? new EshareClient({ keys, log: (l) => console.log(l) }) : null
    const scopes = (opt("--scopes") ?? "sports,parking,education,resources").split(",").filter((x): x is "sports" | "parking" | "education" | "resources" => ["sports", "parking", "education", "resources"].includes(x))
    for (const batch of await publicSports.collectEshare(client, { scopes, withDetails: !flag("--no-details") }, now)) printRun(await apply(batch))
  } else if (cmd === "import-yeonsu-csv") {
    const path = args.find((a) => !a.startsWith("--") && a !== opt("--base-date") && a !== opt("--target"))
    if (!path) throw new Error("CSV 파일 경로가 필요해요: npm run import:yeonsu-csv -- <경로> [--base-date YYYY-MM-DD]")
    const { text, encoding } = decodeCsv(new Uint8Array(await readFile(path)))
    const parsed = rowsFromCsv(text)
    const m = basename(path).match(/(20\d{2})(\d{2})(\d{2})/)
    const baseDate = opt("--base-date") ?? (m ? `${m[1]}-${m[2]}-${m[3]}` : null)
    console.log(`CSV: ${basename(path)} · 인코딩 ${encoding} · 행 ${parsed.rows.length} · 형식 제외 ${parsed.skipped.length} · 기준일 ${baseDate ?? "미상(--base-date로 지정)"}`)
    printRun(await apply(publicSports.collectSportsBusiness(parsed.rows, { source: "YEONSU_SPORTS_BUSINESS_CSV", scope: `csv:${basename(path)}`, sourceUpdatedAt: baseDate, parseSkipped: parsed.skipped.length }, now)))
  } else if (cmd === "sync-yeonsu-api") {
    const y = providers.yeonsuApi
    if (y.info.state !== "configured" || !y.url || !y.serviceKey) {
      printRun(await apply(publicSports.notConfiguredBatch("YEONSU_SPORTS_BUSINESS_API", "api", y.info.note, now)))
    } else {
      const got = await fetchSportsBusinessApi({ url: y.url, serviceKey: y.serviceKey })
      console.log(`자동 API: 전체 ${got.total ?? "미상"}건 · 해석 ${got.rows.length} · 미해석 ${got.skipped} · 페이지 ${got.pages} · 완전 ${got.complete}${got.unmappedFields.length ? ` · 매핑 밖 필드 ${got.unmappedFields.length}개` : ""}`)
      printRun(await apply(publicSports.collectSportsBusiness(got.rows, { source: "YEONSU_SPORTS_BUSINESS_API", scope: "api", sourceUpdatedAt: opt("--base-date") ?? null, parseSkipped: got.skipped, apiCalls: got.calls, complete: got.complete, unmappedFields: got.unmappedFields }, now)))
    }
  } else if (cmd === "geocode") {
    const g = providers.kakaoRest
    if (g.info.state !== "configured" || !g.key) throw new Error(`${g.info.note} — 지오코딩을 하지 않았어요`)
    if (!flag("--confirm-billable-calls")) throw new Error("카카오 주소 검색은 앱 쿼터에서 차감되는 호출이에요. 쿼터·과금 설정을 확인한 뒤 --confirm-billable-calls를 붙여 직접 실행하세요(이 도구는 결제·유료 활성화를 하지 않아요).")
    // 카카오 운영정책은 '사용자 환경 개선 목적 외 캐시'와 '사전 승낙 없는 복제'를 금지한다. 좌표를 DB에 영구 저장해도 되는지 확인되지 않았으므로 기본 차단.
    if (!flag("--confirm-kakao-storage-permitted")) throw new Error("카카오 지오코딩 결과를 DB에 저장해도 되는지 아직 확인되지 않았어요(카카오 개발자 운영정책: 캐시·복제 제한). 카카오 확인을 받은 뒤에만 --confirm-kakao-storage-permitted를 붙여 실행하세요. 호출하지 않았어요.")
    const limit = Math.min(200, Math.max(1, Number(opt("--limit") ?? 20)))
    if (!admin) {
      const out = await publicSports.geocodeMissing(ctx!, new KakaoAddressGeocoder(g.key), { limit })
      console.log(`지오코딩: 시도 ${out.attempted} · 성공 ${out.geocoded} · 결과 없음 ${out.notFound} · 실패 ${out.failed}`)
    } else {
      // 클라우드: 대상 조회(관리 함수) → 이 Mac에서 카카오 호출 → 관리 함수가 재검증 후 반영(필요: OWND_ADMIN_OPS에 external-geocode-targets,external-geocode)
      const t = (await invokeAdmin(admin, { op: "external-geocode-targets", limit })) as { ok: boolean; result?: { items: publicSports.GeocodeTarget[] }; error?: { code: string; message: string } }
      if (!t.ok || !t.result) throw new Error(`관리 함수 거절: ${t.error?.code} ${t.error?.message}`)
      const c = await publicSports.collectGeocodes(t.result.items, new KakaoAddressGeocoder(g.key), now)
      console.log(`지오코딩(Mac): 대상 ${t.result.items.length} · 좌표 ${c.batch.items.length} · 결과 없음·모호 ${c.notFound} · 실패 ${c.failed}`)
      const r = (await invokeAdmin(admin, { op: "external-geocode", batch: c.batch })) as { ok: boolean; result?: Awaited<ReturnType<typeof publicSports.applyGeocodeBatch>>; error?: { code: string; message: string } }
      if (!r.ok || !r.result) throw new Error(`관리 함수 거절: ${r.error?.code} ${r.error?.message}`)
      console.log(`반영: 갱신 ${r.result.applied} · 동일 ${r.result.unchanged} · 출처 좌표라 건너뜀 ${r.result.skippedSourceCoordinates} · 주소 바뀜 ${r.result.skippedAddressChanged} · 없음 ${r.result.notFound}`)
    }
  } else {
    console.log("명령: status | sync-eshare | import-yeonsu-csv <경로> | sync-yeonsu-api | geocode --confirm-billable-calls --confirm-kakao-storage-permitted")
    process.exitCode = 2
  }
} catch (e) {
  console.error(`실패: ${(e as Error).message}`)
  process.exitCode = 1
} finally {
  await ctx?.repo.close()
}
