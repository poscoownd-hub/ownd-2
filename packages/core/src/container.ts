// 설정 → 어댑터 선택 → 서비스 컨텍스트 조립. 외부 연결 교체는 여기와 config.ts만 바꾸면 된다.
import type { OwndConfig } from "./config.ts"
import { AppClock, type Ctx } from "./services/context.ts"
import { SqliteRepository } from "./adapters/sqlite/sqliteRepository.ts"
import { PostgresRepository } from "./adapters/postgres/postgresRepository.ts"
import { LocalFsObjectStorage } from "./adapters/dev/localFsObjectStorage.ts"
import { S3ObjectStorage } from "./adapters/s3/s3ObjectStorage.ts"
import { DevRuleJudge } from "./adapters/dev/devRuleJudge.ts"
import { DevTestPaymentGateway } from "./adapters/dev/devTestPaymentGateway.ts"
import { DictionaryGeocoder } from "./adapters/dev/dictionaryGeocoder.ts"
import { JevHttpClient, RealPgGateway } from "./adapters/stubs/notConnected.ts"
import type { Repository } from "./ports/repository.ts"
import type { JevClient, ObjectStorage, PaymentGateway } from "./ports/external.ts"

export interface Container {
  ctx: Ctx
  config: OwndConfig
  /** 개발용 테스트 PG (OWND_PG=dev-test일 때만) */
  devPg: DevTestPaymentGateway | null
  /** 어댑터 연결 상태 (화면·문서에 "개발용/미연결" 표시용) */
  adapters: { store: string; objectStorage: string; judge: string; pg: string; geocoder: string }
}

export function createContainer(config: OwndConfig): Container {
  const clock = new AppClock()
  const repo: Repository = config.store === "sqlite" ? new SqliteRepository(config.dbPath) : new PostgresRepository({ connectionString: config.postgresUrl })
  const storage: ObjectStorage = config.objectStorage === "local" ? new LocalFsObjectStorage(config.objectsDir, () => clock.now()) : new S3ObjectStorage(config.s3Bucket)
  const judge: JevClient = config.judge === "dev" ? new DevRuleJudge() : new JevHttpClient(config.jevBaseUrl, { apiKey: config.jevApiKey })
  const devPg = config.pg === "dev-test" ? new DevTestPaymentGateway({ repo, webhookSecret: config.devPgWebhookSecret, clock: () => clock.now() }) : null
  const pg: PaymentGateway = devPg ?? new RealPgGateway()
  const ctx: Ctx = {
    repo,
    storage,
    judge,
    pg,
    geocoder: new DictionaryGeocoder(),
    clock,
    config: {
      bookingFlow: config.bookingFlow,
      platformFeeKrw: config.platformFeeKrw,
      bookingHoldMinutes: config.bookingHoldMinutes,
      metricsMinSample: config.metricsMinSample,
      reviewConfidenceThreshold: config.reviewConfidenceThreshold,
      searchRawRetentionDays: config.searchRawRetentionDays,
    },
  }
  return {
    ctx,
    config,
    devPg,
    adapters: {
      store: config.store === "sqlite" ? `sqlite(${config.dbPath})` : "postgres(연결 설정)",
      objectStorage: config.objectStorage === "local" ? `local-fs(${config.objectsDir})` : "s3(연결 설정)",
      judge: config.judge === "dev" ? "dev-rule-judge@1 (개발용 규칙 판단기, 실제 Jev 아님)" : "TypeSafe jev-latest (HTTP 판단기)",
      pg: config.pg === "dev-test" ? "dev-test-pg (테스트 결제, 실제 결제 아님)" : "real-pg(미연결 스텁)",
      geocoder: "dictionary-geocoder (지역 사전)",
    },
  }
}
