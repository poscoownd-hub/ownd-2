// 동기화 폴링(@ownd/app createSync): 서버 저장소가 바뀌면 tick이 올라 현재 화면이 다시 조회한다.
import { createSync } from "@ownd/app"
import { api } from "./api"

export const { SyncProvider, useSync } = createSync(() => api.syncVersion())
