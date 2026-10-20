// 환경변수로 어댑터를 선택한다. 비밀값은 코드·문서에 넣지 않는다(.env.example은 자리표시만).
// AWS 자격증명은 요구하지 않는다(로컬 기본값은 모두 개발용 구현).

import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"

export interface OwndConfig {
  store: "sqlite" | "postgres"
  objectStorage: "local" | "s3"
  judge: "dev" | "jev"
  pg: "dev-test" | "real"
  /** 예약 방식: approval(신청·사장님 승인, 앱 결제 없음 — 기본) | payment(PG 결제 확정) */
  bookingFlow: "approval" | "payment"
  platformFeeKrw: number
  bookingHoldMinutes: number
  metricsMinSample: number
  /** 리뷰 판단 신뢰도 기준. 미만이면 NEEDS_REVIEW */
  reviewConfidenceThreshold: number
  /** 검색 원문 보존 기간(일) */
  searchRawRetentionDays: number
  dataDir: string
  dbPath: string
  objectsDir: string
  port: number
  /** 테스트 PG가 웹훅을 보낼 서버 주소 */
  selfBaseUrl: string
  devPgWebhookSecret: string
  /** 개발용 서버 시계 이동(통합 시나리오의 '이용 완료' 재현용). 운영에서는 false */
  devClockEnabled: boolean
  postgresUrl: string | undefined
  s3Bucket: string | undefined
  jevBaseUrl: string | undefined
  jevApiKey?: string
  /** 인증 방식: dev(시드 계정 선택 + x-ownd-* 헤더, 로컬 기본) | firebase(ID 토큰 검증만, 개발 로그인·헤더 거부) */
  authMode: "dev" | "firebase"
  /** Firebase 프로젝트 ID(공개 식별자, ID 토큰 aud·iss 검증용) */
  firebaseProjectId: string | undefined
  /** 검색 원문 보존기간 만료 자동 삭제(서버 1시간 주기). 로컬 저장소는 기본 켜짐, S3(배포)는 OWND_RAW_PURGE=enabled일 때만 — 영구 삭제라 명시 승인 필요 */
  rawPurgeEnabled: boolean
}

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")

function pick<T extends string>(v: string | undefined, allowed: readonly T[], def: T, name: string): T {
  if (v === undefined || v === "") return def
  if (!(allowed as readonly string[]).includes(v)) throw new Error(`${name} 값은 ${allowed.join("|")} 중 하나여야 해요 (현재: ${v})`)
  return v as T
}
function int(v: string | undefined, def: number, name: string): number {
  if (v === undefined || v === "") return def
  const n = Number(v)
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name}는 0 이상의 정수여야 해요 (현재: ${v})`)
  return n
}

export function loadConfig(env: Record<string, string | undefined> = process.env): OwndConfig {
  const dataDir = resolve(env.OWND_DATA_DIR ?? resolve(PROJECT_ROOT, ".data"))
  const port = int(env.PORT ?? env.OWND_PORT, 8787, "PORT")
  return {
    store: pick(env.OWND_STORE, ["sqlite", "postgres"] as const, "sqlite", "OWND_STORE"),
    objectStorage: pick(env.OWND_OBJECT_STORAGE, ["local", "s3"] as const, "local", "OWND_OBJECT_STORAGE"),
    judge: pick(env.OWND_JUDGE, ["dev", "jev"] as const, "dev", "OWND_JUDGE"),
    pg: pick(env.OWND_PG, ["dev-test", "real"] as const, "dev-test", "OWND_PG"),
    bookingFlow: pick(env.OWND_BOOKING_FLOW, ["approval", "payment"] as const, "approval", "OWND_BOOKING_FLOW"),
    platformFeeKrw: int(env.PLATFORM_FEE_KRW, 0, "PLATFORM_FEE_KRW"),
    bookingHoldMinutes: int(env.BOOKING_HOLD_MINUTES, 10, "BOOKING_HOLD_MINUTES") || 10,
    metricsMinSample: int(env.METRICS_MIN_SAMPLE, 5, "METRICS_MIN_SAMPLE"),
    reviewConfidenceThreshold: Number(env.REVIEW_CONFIDENCE_THRESHOLD ?? 0.6),
    searchRawRetentionDays: int(env.SEARCH_RAW_RETENTION_DAYS, 30, "SEARCH_RAW_RETENTION_DAYS"),
    dataDir,
    dbPath: env.OWND_DB_PATH ?? resolve(dataDir, "ownd.db"),
    objectsDir: resolve(dataDir, "objects"),
    port,
    selfBaseUrl: env.OWND_SELF_BASE_URL ?? `http://127.0.0.1:${port}`,
    devPgWebhookSecret: env.DEV_PG_WEBHOOK_SECRET ?? "dev-test-pg-local-only",
    devClockEnabled: (env.OWND_DEV_CLOCK ?? "true") !== "false",
    postgresUrl: env.DATABASE_URL,
    s3Bucket: env.OWND_S3_BUCKET,
    jevBaseUrl: env.JEV_BASE_URL,
    jevApiKey: env.JEV_API_KEY,
    authMode: (() => {
      const mode = pick(env.OWND_AUTH, ["dev", "firebase"] as const, "dev", "OWND_AUTH")
      if (mode === "firebase" && !env.FIREBASE_PROJECT_ID) throw new Error("OWND_AUTH=firebase에는 FIREBASE_PROJECT_ID가 필요해요.")
      return mode
    })(),
    firebaseProjectId: env.FIREBASE_PROJECT_ID || undefined,
    rawPurgeEnabled: env.OWND_RAW_PURGE ? env.OWND_RAW_PURGE === "enabled" : (env.OWND_OBJECT_STORAGE ?? "local") === "local",
  }
}
