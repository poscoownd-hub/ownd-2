// Mac → 관리 전용 Lambda 호출(AWS CLI 임시 자격). 앱 브리지(tools/local/cloudBridge.ts)와 다른 함수·프로필을 쓴다.
// - 기본값이 없다: OWND_ADMIN_AWS_PROFILE, OWND_ADMIN_LAMBDA_FUNCTION을 명시해야 한다.
// - 앱용 ownd-local-invoker 자격이면 호출하지 않는다(서버 권한 분리는 IAM이 담당하고, 이 검사는 실수 방지용).
// - 쓰기 작업은 재시도하지 않는다(AWS_MAX_ATTEMPTS=1). 응답·오류에 자격 증명을 출력하지 않는다.
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

const execute = promisify(execFile)
export const APP_INVOKER_ARN = "arn:aws:iam::309487860458:user/ownd-local-invoker"
export const ADMIN_PAYLOAD_MAX_BYTES = 5_500_000

export interface AdminInvokeConfig {
  cli: string
  profile: string
  region: string
  functionName: string
  /** 설정하면 호출 주체 ARN이 정확히 이 값이어야 한다 */
  expectedArn: string | null
  tempRoot?: string
}

export function adminInvokeConfig(env: Record<string, string | undefined> = process.env): AdminInvokeConfig {
  const profile = env.OWND_ADMIN_AWS_PROFILE ?? ""
  const functionName = env.OWND_ADMIN_LAMBDA_FUNCTION ?? ""
  if (!profile || !functionName) throw new Error("관리 Lambda 호출에는 OWND_ADMIN_AWS_PROFILE·OWND_ADMIN_LAMBDA_FUNCTION 설정이 필요해요(앱용 ownd 프로필·ownd-dev-api는 쓰지 않음).")
  if (profile === (env.OWND_AWS_PROFILE ?? "ownd")) throw new Error("관리 Lambda에는 앱 브리지와 다른 AWS 프로필을 써야 해요.")
  if (functionName === (env.OWND_LAMBDA_FUNCTION ?? "ownd-dev-api")) throw new Error("앱 API 함수에는 관리 작업을 보낼 수 없어요. 별도 관리 함수 이름을 지정하세요.")
  return { cli: env.OWND_AWS_CLI ?? "aws", profile, region: env.AWS_REGION ?? "ap-northeast-2", functionName, expectedArn: env.OWND_ADMIN_EXPECTED_ARN ?? null }
}

const cliOptions = (timeout: number) => ({ timeout, maxBuffer: 6_000_000, env: { ...process.env, AWS_MAX_ATTEMPTS: "1", AWS_RETRY_MODE: "standard" } })

export async function assertAdminPrincipal(c: AdminInvokeConfig): Promise<string> {
  const { stdout } = await execute(c.cli, ["sts", "get-caller-identity", "--profile", c.profile, "--region", c.region, "--output", "json", "--no-cli-pager"], cliOptions(15_000))
  const arn = String(JSON.parse(stdout).Arn ?? "")
  if (!arn || arn === APP_INVOKER_ARN || /:root$/.test(arn)) throw new Error("관리 작업에는 앱 호출 전용 사용자나 루트 계정을 쓰지 않아요.")
  if (c.expectedArn && arn !== c.expectedArn) throw new Error("관리 호출 주체가 OWND_ADMIN_EXPECTED_ARN과 달라요.")
  return arn
}

export async function invokeAdmin(c: AdminInvokeConfig, payload: { op: string; [k: string]: unknown }): Promise<unknown> {
  const body = JSON.stringify(payload)
  if (Buffer.byteLength(body) > ADMIN_PAYLOAD_MAX_BYTES) throw new Error("관리 배치가 너무 커요(동기 Invoke 한도). 범위를 나눠 수집하세요.")
  const temp = await mkdtemp(resolve(c.tempRoot ?? tmpdir(), "ownd-admin-"))
  try {
    const req = resolve(temp, "request.json")
    const res = resolve(temp, "response.json")
    await writeFile(req, body, { mode: 0o600 })
    const { stdout } = await execute(c.cli, ["lambda", "invoke", "--region", c.region, "--function-name", c.functionName, "--invocation-type", "RequestResponse",
      "--cli-binary-format", "raw-in-base64-out", "--payload", "fileb://" + req, "--cli-connect-timeout", "5", "--cli-read-timeout", "120", "--no-cli-pager", "--profile", c.profile, res], cliOptions(130_000))
    if (JSON.parse(stdout).FunctionError) throw new Error("관리 Lambda가 작업을 거절했어요(FunctionError).")
    return JSON.parse(await readFile(res, "utf8"))
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
