import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

// main.ts는 Lambda에서도 로드된다. 플래그 없이 복사되는 파일만으로 정적 형제 import가 닫혀 있어야 한다.
test("기본 Lambda 패키지는 main의 정적 서버 모듈 의존성을 모두 포함한다", () => {
  const builder = readFileSync(new URL("../aws/buildLambda.ts", import.meta.url), "utf8")
  const main = readFileSync(new URL("../../server/src/main.ts", import.meta.url), "utf8")
  const common = builder.slice(0, builder.indexOf('if (process.env.OWND_LAMBDA_ADMIN'))
  const copied = new Set([...common.matchAll(/"([A-Za-z]+\.js)"/g)].map((match) => match[1]))
  const dependencies = [...main.matchAll(/^import\s+.+?\s+from\s+"\.\/([^\"]+)\.ts"/gm)]
  for (const [, name] of dependencies) assert.ok(copied.has(`${name}.js`), `기본 ZIP에서 ${name}.js 누락`)
})
