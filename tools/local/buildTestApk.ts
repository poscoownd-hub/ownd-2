// 로컬 서버에 붙는 테스트 APK 만들기(두 앱 공용). 운영 배포용 APK가 아니다.
//
// 사용(저장소 루트에서, 로컬 서버 npm run server 가 켜져 있어야 앱이 데이터를 받는다):
//   node tools/local/buildTestApk.ts                       # 두 앱, 에뮬레이터(10.0.2.2) 대상, 빌드 후 연결된 기기에 설치
//   node tools/local/buildTestApk.ts --app owner           # 한 앱만 (owner | consumer)
//   node tools/local/buildTestApk.ts --target usb          # USB로 연결한 실기기: adb reverse 로 휴대폰 localhost:8787 → Mac 서버
//   node tools/local/buildTestApk.ts --no-install          # 설치하지 않고 APK만
//
// 하는 일
// 1. 저장소 → 빌드 사본(기본 /Users/minho/build/ownd2) 동기화. 경로에 한글이 있으면 Android 네이티브 빌드가 깨질 수 있어 사본에서 빌드한다(10/14 방식).
//    소스만 복사하고 node_modules·빌드 산출물은 건드리지 않는다. 의존성 목록(package-lock.json)이 바뀌었으면 사본에서 npm ci.
//    android/ 네이티브 폴더는 저장소에 두지 않는다. 빌드마다 사본에서 app.json으로 새로 만든다(expo prebuild --clean).
// 2. 독립 실행 APK(release 빌드 형식, 개발용 debug 키 서명)로 만든다. JS는 운영 모드(__DEV__=false)로 APK 안에 들어간다.
//    debug APK를 쓰지 않는 이유: debug APK는 Mac에 Expo 개발 서버(Metro, :8081)가 떠 있으면 APK 안 JS 대신 그 서버의 JS를 받는다
//    (10/15 확인: 사장님 APK가 소비자 개발 서버 JS를 실행). 개발 모드 내장 번들은 devtools 오류(10/14 확인).
//    EXPO_PUBLIC_ALLOW_LOCAL_HTTP_API=1 로 사설·루프백 주소의 http API만 허용한다(packages/core/src/client resolveApiBaseUrl, 공인 주소 http는 거부).
//    Android http 허용(usesCleartextTraffic)은 빌드하는 동안만 사본에 임시 release 매니페스트를 넣었다가 빌드 뒤 지운다 → 저장소·운영 빌드 설정은 그대로.
// 3. 공개 설정(EXPO_PUBLIC_*)만 루트 .env에서 읽어 번들 환경에 넣는다. 값은 출력하지 않는다(서버 비밀값은 넘기지 않음).
// 4. gradlew :app:assembleRelease → APK 안 JS에 API 주소·지도 원점이 들어갔는지 확인 → SHA-256 → (선택) adb install -r.
//    주의: debug 키 서명이라 외부 배포용이 아니다. 웹사이트 배포용 APK는 전용 서명 키·운영 https 주소로 따로 만든다.
//
// 카카오 지도: WebView 문서 원점이 카카오 콘솔 JavaScript SDK 도메인에 등록돼 있어야 한다.
//   emulator → API 원점 http://10.0.2.2:8787 (등록됨) · usb → http://localhost:8081 (등록됨, 원점 이름만 쓰고 실제로 열지는 않음)
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { loadDotEnv } from "../../packages/core/src/env.ts"

const args = process.argv.slice(2)
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1]! : def
}
const target = opt("target", "emulator")
if (target !== "emulator" && target !== "usb") throw new Error("--target 은 emulator 또는 usb 예요.")
const appArg = opt("app", "all")
const apps = appArg === "all" ? ["owner", "consumer"] : [appArg]
if (!apps.every((a) => a === "owner" || a === "consumer")) throw new Error("--app 은 owner, consumer, all 중 하나예요.")
const install = !args.includes("--no-install")
const port = Number(opt("port", "8787"))

const repo = resolve(import.meta.dirname, "../..")
const buildDir = resolve(opt("build-dir", process.env.OWND_ANDROID_BUILD_DIR ?? "/Users/minho/build/ownd2"))
if (buildDir === repo) throw new Error("빌드 사본은 저장소와 다른 폴더여야 해요.")
if (/[^\x20-\x7e]/.test(buildDir)) throw new Error("빌드 사본 경로에는 영문·숫자만 써주세요(네이티브 빌드 도구가 한글 경로에서 깨질 수 있어요).")
const ANDROID_HOME = process.env.ANDROID_HOME ?? "/opt/homebrew/share/android-commandlinetools"
const JAVA_HOME = process.env.JAVA_HOME ?? "/opt/homebrew/opt/openjdk@17"
for (const [name, p] of [["ANDROID_HOME", ANDROID_HOME], ["JAVA_HOME", JAVA_HOME]] as const) if (!existsSync(p)) throw new Error(`${name} 경로가 없어요: ${p}`)
const adb = resolve(ANDROID_HOME, "platform-tools/adb")

const apiUrl = opt("api-url", target === "emulator" ? `http://10.0.2.2:${port}/api` : `http://localhost:${port}/api`)
const mapOrigin = opt("map-origin", target === "emulator" ? apiUrl.replace(/\/api\/?$/, "") : "http://localhost:8081")

function run(cmd: string, argv: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv; quiet?: boolean } = {}) {
  const r = spawnSync(cmd, argv, { cwd: o.cwd, env: o.env ?? process.env, encoding: "utf8", maxBuffer: 1 << 28 })
  if (r.status !== 0) {
    // 번들러 출력에는 설정값이 섞일 수 있어 quiet면 마지막 줄 일부만 보여 준다
    const tail = (r.stderr || r.stdout || "").trim().split("\n").slice(-12).join("\n")
    const shown = o.quiet ? (r.stderr || r.stdout || "").split("\n").filter((l: string) => /error|What went wrong|FAILURE|Exception/i.test(l) && !/EXPO_PUBLIC_|KEY|SECRET|TOKEN/i.test(l)).slice(-8).join("\n") : tail
    throw new Error(`${cmd} ${argv[0] ?? ""} 실패(exit ${r.status})\n${shown}`)
  }
  return r.stdout
}
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex")
const step = (m: string) => console.log(`\n▶ ${m}`)

// 1. 동기화
step(`소스 동기화 → ${buildDir}`)
mkdirSync(buildDir, { recursive: true })
const EXCLUDES = ["node_modules", "android", "ios", ".expo", "dist", "build", ".gradle", ".cxx", ".kotlin", "src/main/assets/index.android.bundle", "*.apk", ".DS_Store"]
const ex = EXCLUDES.flatMap((e) => ["--exclude", e])
const lockBefore = existsSync(resolve(buildDir, "package-lock.json")) ? sha256(resolve(buildDir, "package-lock.json")) : ""
for (const dir of ["apps/consumer", "apps/owner", "packages", "server", "tools", "image"]) {
  mkdirSync(resolve(buildDir, dir), { recursive: true })
  run("rsync", ["-a", "--delete", ...ex, `${repo}/${dir}/`, `${buildDir}/${dir}/`])
}
for (const f of ["package.json", "package-lock.json", "tsconfig.base.json", ...readdirSync(repo).filter((name) => /\.(?:ttf|otf|woff2?)$/i.test(name))]) copyFileSync(resolve(repo, f), resolve(buildDir, f))
if (!existsSync(resolve(buildDir, "node_modules")) || sha256(resolve(buildDir, "package-lock.json")) !== lockBefore) {
  step("의존성 설치(npm ci) — 사본의 package-lock.json이 바뀌었거나 node_modules가 없어요")
  run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: buildDir })
}

// 2~3. 번들 환경: 공개 설정만
const fromFile: NodeJS.ProcessEnv = {}
loadDotEnv({ env: fromFile })
const env: NodeJS.ProcessEnv = { ...process.env }
let publicCount = 0
for (const [k, v] of Object.entries(fromFile)) if (k.startsWith("EXPO_PUBLIC_") && !env[k]) (env[k] = v), publicCount++
Object.assign(env, { EXPO_PUBLIC_API_URL: apiUrl, EXPO_PUBLIC_API_BASE_URL: "", EXPO_PUBLIC_ALLOW_LOCAL_HTTP_API: "1", EXPO_PUBLIC_KAKAO_MAP_ORIGIN: mapOrigin, EXPO_NO_DOTENV: "1", NODE_ENV: "production" })
delete env.EXPO_NO_CLIENT_ENV_VARS
console.log(`공개 설정 ${publicCount}개 + 테스트 설정(API ${apiUrl}, 지도 원점 ${mapOrigin})`)

const CLEARTEXT_OVERLAY = `<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">
  <!-- buildTestApk.ts 임시 파일(로컬 서버 http 테스트용). 빌드가 끝나면 지운다. 저장소에는 없다. -->
  <application android:usesCleartextTraffic="true" tools:replace="android:usesCleartextTraffic" />
</manifest>
`
const results: Array<{ app: string; apk: string; sha256: string; installed: string }> = []
for (const app of apps) {
  const appDir = resolve(buildDir, "apps", app)
  const overlayDir = resolve(appDir, "android/app/src/release")
  const overlay = resolve(overlayDir, "AndroidManifest.xml")
  step(`${app}: expo prebuild --platform android --clean (app.json → android/)`)
  run("npx", ["expo", "prebuild", "--platform", "android", "--clean", "--no-install"], { cwd: appDir, env: { ...env, CI: "1" }, quiet: true })
  if (existsSync(overlay)) throw new Error(`${app}: 사본에 release 매니페스트가 이미 있어요(${overlay}). 확인 후 지워주세요.`)
  step(`${app}: gradlew :app:assembleRelease (JS 운영 모드 + 로컬 http 허용, debug 키 서명)`)
  mkdirSync(overlayDir, { recursive: true })
  writeFileSync(overlay, CLEARTEXT_OVERLAY)
  try {
    const genv = { ...env, ANDROID_HOME, ANDROID_SDK_ROOT: ANDROID_HOME, JAVA_HOME, PATH: `${JAVA_HOME}/bin:${process.env.PATH}` }
    run("./gradlew", [":app:assembleRelease", "--console=plain", "-q"], { cwd: resolve(appDir, "android"), env: genv, quiet: true })
  } finally {
    rmSync(overlay)
    if (readdirSync(overlayDir).length === 0) rmSync(overlayDir, { recursive: true })
  }
  const apk = resolve(appDir, "android/app/build/outputs/apk/release/app-release.apk")
  // Hermes 바이트코드라도 문자열 표는 그대로 들어 있다
  const js = spawnSync("unzip", ["-p", apk, "assets/index.android.bundle"], { maxBuffer: 1 << 28 }).stdout?.toString("latin1") ?? ""
  const manifest = spawnSync(resolve(ANDROID_HOME, "build-tools", readdirSync(resolve(ANDROID_HOME, "build-tools")).sort().at(-1)!, "aapt"), ["dump", "xmltree", apk, "AndroidManifest.xml"], { encoding: "utf8" }).stdout ?? ""
  const checks = { bundle: js.length > 0, apiUrl: js.includes(apiUrl), mapOrigin: js.includes(mapOrigin), otherAppRoutes: js.includes(app === "owner" ? "checkout/[bookingId]" : "LocationPicker"), cleartext: /usesCleartextTraffic[^\n]*0xffffffff/.test(manifest) }
  console.log(JSON.stringify({ app, ...checks }))
  if (!checks.bundle || !checks.apiUrl || !checks.mapOrigin || checks.otherAppRoutes || !checks.cleartext) throw new Error(`${app}: APK 검증 실패`)
  const outDir = resolve(buildDir, "outputs/test-apk")
  mkdirSync(outDir, { recursive: true })
  const stamp = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace(/[-:T]/g, "")
  const out = resolve(outDir, `ownd-${app}-test-${target}-${stamp}.apk`)
  copyFileSync(apk, out)

  let installed = "건너뜀"
  if (install) {
    const devices = run(adb, ["devices"]).split("\n").slice(1).filter((l) => /\tdevice$/.test(l)).map((l) => l.split("\t")[0]!)
    const want = devices.filter((d) => (target === "emulator" ? d.startsWith("emulator-") : !d.startsWith("emulator-")))
    if (want.length !== 1) installed = `설치 안 함(연결된 ${target === "emulator" ? "에뮬레이터" : "USB 기기"} ${want.length}대)`
    else {
      if (target === "usb") run(adb, ["-s", want[0]!, "reverse", `tcp:${port}`, `tcp:${port}`])
      const pkg = app === "owner" ? "kr.ownd.partner" : "kr.ownd.consumer"
      const r = spawnSync(adb, ["-s", want[0]!, "install", "-r", out], { encoding: "utf8" })
      if (r.status !== 0 && /INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/.test(`${r.stdout}${r.stderr}`)) {
        // 서명이 다른 이전 APK가 있으면 업데이트가 안 된다 → 지우고 설치(그 앱의 로그인 상태·캐시만 사라짐)
        run(adb, ["-s", want[0]!, "uninstall", pkg])
        run(adb, ["-s", want[0]!, "install", out])
      } else if (r.status !== 0) throw new Error(`${app}: 설치 실패\n${(r.stderr || r.stdout).trim().slice(-400)}`)
      installed = want[0]!
    }
  }
  results.push({ app, apk: out, sha256: sha256(out), installed })
}
step("결과")
for (const r of results) console.log(`${r.app}\n  APK: ${r.apk}\n  SHA-256: ${r.sha256}\n  설치: ${r.installed}`)
console.log(`\n로컬 서버(npm run server, 포트 ${port})가 켜져 있어야 앱이 데이터를 받아요.${target === "usb" ? " USB를 다시 꽂으면 adb reverse를 다시 해야 해요." : ""}`)
