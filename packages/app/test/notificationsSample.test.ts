import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"

test("샘플 알림함은 채우되 기기 권한·가짜 알림·기존 알림 응답은 건드리지 않는다", async () => {
  const source = readFileSync(new URL("../src/notifications.tsx", import.meta.url), "utf8")
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }, fileName: "notifications.tsx" }).outputText
  const effects: (() => unknown)[] = []
  let deviceCalls = 0, lists = 0
  const exports: { createNotifications?: (o: unknown) => { NotificationsProvider: (p: unknown) => unknown } } = {}
  runInNewContext(compiled, { exports, require: (name: string) => {
    if (name === "react/jsx-runtime") return { jsx: () => null }
    if (name === "react") return { createContext: () => ({ Provider: "Provider" }), useState: (x: unknown) => [x, () => {}], useRef: (current: unknown) => ({ current }), useEffect: (fn: () => unknown) => effects.push(fn), useCallback: (fn: unknown) => fn }
    if (name === "react-native") return { Platform: { OS: "android" } }
    if (name === "expo-router") return { router: {} }
    if (name === "expo-notifications") return { setNotificationHandler: () => {}, AndroidImportance: { HIGH: 4 }, setNotificationChannelAsync: async () => { deviceCalls++ }, getPermissionsAsync: async () => { deviceCalls++; return { status: "granted" } }, getLastNotificationResponse: () => { deviceCalls++; return null }, addNotificationResponseReceivedListener: () => { deviceCalls++; return { remove: () => {} } } }
    if (name === "./sync") return { useAppState: () => "active" }
    if (name === "./storage") return { readJson: () => null, writeJson: () => {} }
    return {}
  } })
  assert.ok(exports.createNotifications)
  exports.createNotifications({ useRecipientId: () => "opr_sample_preview", useTick: () => 0, useDeviceAlertsEnabled: () => false, list: async () => { lists++; return { items: [], unreadCount: 0 } } }).NotificationsProvider({ children: null })
  for (const effect of effects) effect()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(lists, 1)
  assert.equal(deviceCalls, 0)
})
