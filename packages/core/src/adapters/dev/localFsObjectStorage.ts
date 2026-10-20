// 로컬 파일 객체 저장소 (S3 대체, 개발용). `.data/objects/<key>` + `<key>.meta.json`(보존 기간 메타).
import { mkdir, readFile, writeFile, readdir, rm } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import type { ObjectStorage } from "../../ports/external.ts"
import { OwndError } from "../../contract/errors.ts"

interface Meta {
  contentType: string
  retentionDays: number | null
  createdAt: string
  expiresAt: string | null
}

export class LocalFsObjectStorage implements ObjectStorage {
  readonly kind = "local-fs" as const
  readonly root: string
  private clock: () => Date
  constructor(root: string, clock: () => Date = () => new Date()) {
    this.root = resolve(root)
    this.clock = clock
  }
  private pathOf(key: string): string {
    const p = resolve(this.root, key)
    if (!p.startsWith(this.root + "/") || key.includes("..")) throw new OwndError("VALIDATION_FAILED", "잘못된 객체 키예요.")
    return p
  }
  async put(input: { key: string; body: string | Uint8Array; contentType: string; retentionDays: number | null }) {
    const p = this.pathOf(input.key)
    await mkdir(dirname(p), { recursive: true })
    await writeFile(p, input.body)
    const now = this.clock()
    const expiresAt = input.retentionDays === null ? null : new Date(now.getTime() + input.retentionDays * 86400000).toISOString()
    const meta: Meta = { contentType: input.contentType, retentionDays: input.retentionDays, createdAt: now.toISOString(), expiresAt }
    await writeFile(`${p}.meta.json`, JSON.stringify(meta))
    return { key: input.key, expiresAt }
  }
  async get(key: string) {
    const p = this.pathOf(key)
    try {
      const body = await readFile(p)
      const meta = JSON.parse(await readFile(`${p}.meta.json`, "utf8")) as Meta
      if (meta.expiresAt && Date.parse(meta.expiresAt) <= this.clock().getTime()) return null
      return { body: new Uint8Array(body), contentType: meta.contentType }
    } catch {
      return null
    }
  }
  async purgeExpired(now: string): Promise<string[]> {
    const removed: string[] = []
    const walk = async (dir: string): Promise<void> => {
      let entries: Array<{ name: string; isDirectory(): boolean }>
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        const full = join(dir, e.name)
        if (e.isDirectory()) await walk(full)
        else if (e.name.endsWith(".meta.json")) {
          const meta = JSON.parse(await readFile(full, "utf8")) as Meta
          if (meta.expiresAt && meta.expiresAt <= now) {
            const objPath = full.slice(0, -".meta.json".length)
            await rm(objPath, { force: true })
            await rm(full, { force: true })
            removed.push(relative(this.root, objPath))
          }
        }
      }
    }
    await walk(this.root)
    return removed
  }
  publicUrl(key: string): string {
    // 서버 정적 경로("/media/images/...")는 그대로 사용, 저장소 객체는 서버 경유(GET /media/objects/<key>).
    // 앱은 이 상대 경로를 api.mediaUrl()로 절대 URL로 바꾼다. 공개 제공은 uploads/ 아래 키만(server/src/main.ts).
    if (key.startsWith("/") || /^https?:\/\//.test(key)) return key
    return `/media/objects/${key}`
  }
}
