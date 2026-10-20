import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"

test("통합 앱 사장님 알림은 역할별 라우터로 예약 화면을 연다", () => {
  const source = readFileSync(new URL("../src/notifications.tsx", import.meta.url), "utf8")
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }, fileName: "notifications.tsx" }).outputText
  const direct: string[] = [], scoped: string[] = []
  const exports: { createNotifications?: (o: unknown) => { NotificationsProvider: (props: unknown) => { props: { value: { open: (n: unknown) => void } } } } } = {}
  const navigation = { push: (href: string) => scoped.push(`/partner${href}`) }
  runInNewContext(compiled, { exports, require: (name: string) => {
    if (name === "react/jsx-runtime") return { jsx: (type: unknown, props: unknown) => ({ type, props }) }
    if (name === "react") return { createContext: () => ({ Provider: "Provider" }), useState: (initial: unknown) => [initial, () => {}], useRef: (current: unknown) => ({ current }), useEffect: () => {}, useCallback: (fn: unknown) => fn }
    if (name === "react-native") return { Platform: { OS: "web" } }
    if (name === "expo-router") return { router: { push: (href: string) => direct.push(href) } }
    if (name === "./sync") return { useAppState: () => "active" }
    return {}
  } })
  assert.ok(exports.createNotifications)
  const { NotificationsProvider } = exports.createNotifications({ useRecipientId: () => "opr_test", useTick: () => 0, useNavigation: () => navigation })
  const provider = NotificationsProvider({ children: null })
  provider.props.value.open({ kind: "BOOKING_REQUESTED", bookingId: "bk_test", readAt: "already-read" })
  assert.deepEqual(scoped, ["/partner/booking/bk_test"])
  assert.deepEqual(direct, [])
})
