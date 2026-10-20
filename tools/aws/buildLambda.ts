// Compile only API/core and install their runtime dependencies. No apps, DB, secrets, or Node binary.
import { execFileSync } from "node:child_process"
import { cp, mkdir, mkdtemp, writeFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { PROJECT_ROOT } from "../../packages/core/src/config.ts"

const stage = await mkdtemp(resolve(tmpdir(), "ownd-lambda-"))
const compiled = resolve(stage, "compiled")
const app = resolve(stage, "app")
const output = resolve(process.argv[2] ?? resolve(PROJECT_ROOT, "dist/ownd-private-api.zip"))
await mkdir(app)
await mkdir(resolve(output, ".."), { recursive: true })
execFileSync(resolve(PROJECT_ROOT, "node_modules/.bin/tsc"), [
  "-p", "server", "--noEmit", "false", "--rewriteRelativeImportExtensions",
  "--outDir", compiled, "--rootDir", ".",
], { cwd: PROJECT_ROOT, stdio: "inherit" })
await cp(resolve(compiled, "packages/core/src"), resolve(app, "packages/core/src"), { recursive: true })
await mkdir(resolve(app, "server/src"), { recursive: true })
/** 컴파일된 server/src 파일을 패키지로 복사 */
const copyServer = async (...files: string[]) => {
  for (const file of files) await cp(resolve(compiled, "server/src", file), resolve(app, "server/src", file))
}
// main.js의 정적 import라서 S3를 쓰는 운영 함수에도 모듈 자체는 필요하다(갱신은 로컬 저장소에서만 실행).
await copyServer("main.js", "lambda.js", "forward.js", "firebaseCertRefresher.js")
await cp(resolve(PROJECT_ROOT, "server/media"), resolve(app, "server/media"), { recursive: true })
// 관리 전용 함수 패키지(별도 함수에 배포). 일반 API ZIP에는 관리 handler와 마이그레이션 SQL을 넣지 않는다.
if (process.env.OWND_LAMBDA_ADMIN === "1") {
  await copyServer("adminLambda.js", "adminOps.js", "adminContent.js")
  await cp(resolve(PROJECT_ROOT, "packages/core/src/adapters/postgres/migrations"), resolve(app, "packages/core/src/adapters/postgres/migrations"), { recursive: true })
}
// 공개 HTTPS(API Gateway HTTP API v2) 진입 함수 패키지. 일반 private API ZIP에는 넣지 않는다.
if (process.env.OWND_LAMBDA_PUBLIC_HTTP === "1") {
  await copyServer("publicHttpApi.js")
}
// Firebase 공개 인증서 갱신 전용 함수 패키지(VPC 밖 별도 함수).
// 같은 모듈은 main.js의 정적 의존성이기도 하므로 일반 API에도 포함하되 운영 API에서 갱신을 실행하지 않는다.
if (process.env.OWND_LAMBDA_CERT_REFRESHER === "1") {
  await copyServer("firebaseCertRefresher.js")
}
// 주소 검색 전용 함수 패키지(VPC 밖 별도 함수, 카카오 로컬 REST). 일반 API ZIP에는 넣지 않는다.
if (process.env.OWND_LAMBDA_ADDRESS === "1") {
  await copyServer("addressLookupLambda.js")
}
if (process.env.OWND_LAMBDA_RECOVERY === "1") {
  await copyServer("lambdaRecoveryVerification.js", "verifyPostgresRecovery.js")
  await cp(resolve(PROJECT_ROOT, "packages/core/src/adapters/postgres/schema.sql"), resolve(app, "packages/core/src/adapters/postgres/schema.sql"))
}
await writeFile(resolve(app, "package.json"), JSON.stringify({
  private: true, type: "module", dependencies: { pg: "8.23.1", "@aws-sdk/client-s3": "3.1146.0" },
}, null, 2))
execFileSync("npm", ["install", "--prefix", app, "--cache", resolve(stage, "npm-cache"), "--ignore-scripts", "--no-audit", "--no-fund"], { stdio: "inherit" })
const ca = await fetch("https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem")
if (!ca.ok) throw new Error(`Official RDS trust store download failed: ${ca.status}`)
await writeFile(resolve(app, "rds-ca.pem"), await ca.text())
// -FS removes obsolete entries from a previous ZIP during an explicit rebuild.
execFileSync("zip", ["-q", "-r", "-FS", output, "."], { cwd: app, stdio: "inherit" })
console.log(`Private Lambda ZIP: ${output} (${(await stat(output)).size} bytes)`)
console.log(`Build staging directory: ${stage}`)
