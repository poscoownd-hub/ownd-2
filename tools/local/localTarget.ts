// 로컬 검사 도구의 대상 확인(운영 데이터에 검사용 시설·후기가 남지 않게).
/** 운영 데이터에 검사용 시설·후기가 남지 않게: 루프백 주소의 로컬 서버(SQLite 또는 로컬 PostgreSQL)에서만 실행한다 */
export function assertLocalTarget(base: string, env: Record<string, string | undefined>, backendHeader: string | null) {
  const loopback = (host: string) => /^(localhost|127(?:\.\d+){3}|\[::1\])$/.test(host)
  if (!loopback(new URL(base).hostname)) throw new Error(`통합 검증은 로컬 서버에서만 실행해요: ${base}`)
  if (backendHeader === "cloud") throw new Error("이 주소는 운영(클라우드) 브리지예요. 통합 검증은 로컬 서버(npm run server)에서만 실행해요.")
  if (env.OWND_STORE === "postgres") {
    let host = ""
    try { host = new URL(env.DATABASE_URL ?? "").hostname } catch { /* 형식 오류는 아래에서 거부 */ }
    if (!loopback(host)) throw new Error("통합 검증의 PostgreSQL은 로컬(루프백) DB만 허용해요.")
  }
}
