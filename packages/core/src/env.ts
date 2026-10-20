// 루트 .env 안전 로딩.
// 규칙
// - 프로세스 환경변수가 항상 우선한다(이미 있는 키는 .env 값으로 덮어쓰지 않는다).
// - 값은 어떤 로그·오류 메시지에도 넣지 않는다. 결과에는 키 이름만 돌려준다.
// - 파일이 없으면 아무 일도 하지 않는다(Lambda·CI 등 .env가 없는 환경).
// - 지원 문법: KEY=VALUE, export KEY=VALUE, 작은/큰따옴표 값, 줄 끝 주석(따옴표 밖 " #"), 빈 줄·# 주석.

import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { PROJECT_ROOT } from "./config.ts"

export interface DotEnvResult {
  path: string
  found: boolean
  /** .env에서 새로 채운 키 이름(값 아님) */
  loadedKeys: string[]
  /** 프로세스 환경에 이미 있어 .env 값을 무시한 키 이름 */
  skippedKeys: string[]
  /** 문법 오류 줄 번호(값은 담지 않는다) */
  invalidLines: number[]
}

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

/** .env 텍스트를 파싱한다(값 포함 — 호출자는 값을 출력하지 않는다) */
export function parseDotEnv(text: string): { entries: Array<[string, string]>; invalidLines: number[] } {
  const entries: Array<[string, string]> = []
  const invalidLines: number[] = []
  const lines = text.replace(/^﻿/, "").split(/\r?\n/)
  lines.forEach((raw, i) => {
    let line = raw.trim()
    if (!line || line.startsWith("#")) return
    if (line.startsWith("export ")) line = line.slice(7).trim()
    const eq = line.indexOf("=")
    if (eq <= 0) return void invalidLines.push(i + 1)
    const key = line.slice(0, eq).trim()
    if (!KEY_RE.test(key)) return void invalidLines.push(i + 1)
    let value = line.slice(eq + 1).trim()
    const q = value[0]
    if ((q === '"' || q === "'") && value.lastIndexOf(q) > 0) {
      value = value.slice(1, value.lastIndexOf(q))
      if (q === '"') value = value.replace(/\\n/g, "\n").replace(/\\"/g, '"')
    } else {
      const hash = value.search(/\s#/)
      if (hash >= 0) value = value.slice(0, hash).trim()
    }
    entries.push([key, value])
  })
  return { entries, invalidLines }
}

/** 루트 .env를 process.env에 채운다. 기본 경로는 프로젝트 루트(OWND_ENV_FILE로 변경 가능) */
export function loadDotEnv(opts: { path?: string; env?: NodeJS.ProcessEnv } = {}): DotEnvResult {
  const env = opts.env ?? process.env
  const path = opts.path ?? env.OWND_ENV_FILE ?? resolve(PROJECT_ROOT, ".env")
  const result: DotEnvResult = { path, found: false, loadedKeys: [], skippedKeys: [], invalidLines: [] }
  if (!existsSync(path)) return result
  result.found = true
  const { entries, invalidLines } = parseDotEnv(readFileSync(path, "utf8"))
  result.invalidLines = invalidLines
  for (const [key, value] of entries) {
    if (env[key] !== undefined && env[key] !== "") {
      result.skippedKeys.push(key)
      continue
    }
    env[key] = value
    result.loadedKeys.push(key)
  }
  return result
}

/** 로그용 요약: 키 개수와 이름만(값 없음) */
export function describeDotEnv(r: DotEnvResult): string {
  if (!r.found) return ".env 없음 — 프로세스 환경변수만 사용"
  const parts = [`.env 로드: ${r.loadedKeys.length}개 키`]
  if (r.skippedKeys.length) parts.push(`프로세스 환경 우선 ${r.skippedKeys.length}개`)
  if (r.invalidLines.length) parts.push(`문법 오류 줄 ${r.invalidLines.join(",")}`)
  return parts.join(" · ")
}
