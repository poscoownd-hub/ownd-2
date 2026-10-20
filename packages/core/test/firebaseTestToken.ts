// 테스트 전용 Firebase 형식 ID 토큰 서명(자체 서명 픽스처 키). 실제 Firebase 토큰이 아니다.
import { createSign } from "node:crypto"
import { readFileSync } from "node:fs"

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8")
export const KEY_A = fx("firebase-test-a.key.pem")
export const CERT_A = fx("firebase-test-a.cert.pem")
export const KEY_B = fx("firebase-test-b.key.pem")
export const CERT_B = fx("firebase-test-b.cert.pem")
export const KID_A = "kidAAAAAAAAAAAAA1"
export const KID_B = "kidBBBBBBBBBBBBB2"
export const TEST_PROJECT = "ownd-test-project"

export function signToken(o: { key?: string; kid?: string; alg?: string; claims?: Record<string, unknown>; now?: Date; project?: string } = {}): string {
  const project = o.project ?? TEST_PROJECT
  const now = Math.floor((o.now ?? new Date()).getTime() / 1000)
  const header = { alg: o.alg ?? "RS256", kid: o.kid ?? KID_A, typ: "JWT" }
  const claims = { iss: `https://securetoken.google.com/${project}`, aud: project, auth_time: now - 10, user_id: "uid-1", sub: "uid-1", iat: now - 10, exp: now + 3600, email_verified: false, firebase: { sign_in_provider: "password" }, ...o.claims }
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url")
  const body = `${enc(header)}.${enc(claims)}`
  return `${body}.${createSign("RSA-SHA256").update(body).sign(o.key ?? KEY_A).toString("base64url")}`
}
