import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

test("새 APK 빌드 사본에는 루트 이미지·폰트를 복사하고 .env는 복사하지 않는다", () => {
  const source = readFileSync(new URL("./buildTestApk.ts", import.meta.url), "utf8")
  const block = source.slice(source.indexOf("for (const dir of ["), source.indexOf('if (!existsSync(resolve(buildDir, "node_modules"))'))
  assert.ok(block.length > 100)
  const copied: string[] = []
  const synchronized: string[][] = []
  runInNewContext(block, {
    repo: "/fixture/root", buildDir: "/fixture/build", ex: [], resolve,
    mkdirSync() {},
    readdirSync: () => ["NoonnuBasicGothicRegular.ttf", "NoonnuBasicGothicRegular.otf", ".env"],
    run: (_: string, args: string[]) => synchronized.push(args),
    copyFileSync: (from: string) => copied.push(from),
  })
  assert.ok(synchronized.some((args) => args.includes("/fixture/root/image/")))
  assert.ok(copied.includes("/fixture/root/NoonnuBasicGothicRegular.ttf"))
  assert.ok(copied.includes("/fixture/root/NoonnuBasicGothicRegular.otf"))
  assert.ok(!copied.includes("/fixture/root/.env"))
})
