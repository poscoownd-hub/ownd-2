// Expo 실행 래퍼: 루트 .env에서 EXPO_PUBLIC_* 키만 자식 프로세스 환경으로 넘긴다(Expo CLI는 앱 폴더의 .env만 읽기 때문).
// 서버 비밀값(EXPO_PUBLIC_ 아닌 키)은 넘기지 않고, 어떤 값도 출력하지 않는다(키 개수만).
// 사용: node tools/local/withPublicEnv.ts <명령> [인자...]
import { spawn } from "node:child_process"
import { loadDotEnv } from "../../packages/core/src/env.ts"

const [cmd, ...args] = process.argv.slice(2)
if (!cmd) throw new Error("실행할 명령이 필요해요.")
const fromFile: NodeJS.ProcessEnv = {}
const r = loadDotEnv({ env: fromFile })
const childEnv: NodeJS.ProcessEnv = { ...process.env }
let count = 0
for (const key of r.loadedKeys) {
  if (!key.startsWith("EXPO_PUBLIC_") || (process.env[key] ?? "") !== "") continue
  childEnv[key] = fromFile[key]
  count++
}
console.log(r.found ? `공개 설정 ${count}개(EXPO_PUBLIC_*)를 앱 실행에 전달` : ".env 없음 — 공개 설정 없이 실행")
const child = spawn(cmd, args, { stdio: "inherit", env: childEnv })
child.on("exit", (code, signal) => (signal ? process.kill(process.pid, signal) : process.exit(code ?? 0)))
