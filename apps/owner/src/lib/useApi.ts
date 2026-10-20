// 서버 조회 훅(@ownd/app createUseApi): 로딩·오류·재조회, 401이면 로그아웃.
import { createUseApi } from "@ownd/app"
import { logout, useSession } from "./session"
import { useSync } from "./sync"

export type { Loaded } from "@ownd/app"
export const useApi = createUseApi({
  useTick: () => useSync().tick,
  useSessionKey: () => useSession()?.operatorId ?? null,
  logout,
  requireSession: false,
})
