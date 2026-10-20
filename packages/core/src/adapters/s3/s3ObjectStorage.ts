import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3"
import type { ObjectStorage } from "../../ports/external.ts"
import type { IsoUtc } from "../../contract/entities.ts"
import { OwndError } from "../../contract/errors.ts"

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
function validKey(key: string): string {
  const parts = key.split("/")
  if (!parts.length || parts.some((part) => !SAFE_SEGMENT.test(part) || part.includes("..")))
    throw new OwndError("VALIDATION_FAILED", "잘못된 객체 키예요.")
  return key
}

function notFound(error: unknown): boolean {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } }
  return e.name === "NoSuchKey" || e.name === "NotFound" || e.$metadata?.httpStatusCode === 404
}

/** 비공개 버킷 전용. 사진은 서버 /media 경로로만 제공하고 원문은 공개하지 않는다. */
export class S3ObjectStorage implements ObjectStorage {
  readonly kind = "s3" as const
  readonly bucket: string
  private readonly client: S3Client
  private readonly clock: () => Date

  constructor(bucket: string | undefined, options: { client?: S3Client; clock?: () => Date; region?: string } = {}) {
    if (!bucket) throw new Error("OWND_OBJECT_STORAGE=s3에는 OWND_S3_BUCKET이 필요합니다.")
    this.bucket = bucket
    this.client = options.client ?? new S3Client({ region: options.region ?? process.env.AWS_REGION ?? "ap-northeast-2" })
    this.clock = options.clock ?? (() => new Date())
  }

  async put(input: { key: string; body: string | Uint8Array; contentType: string; retentionDays: number | null }) {
    const key = validKey(input.key)
    const expiresAt = input.retentionDays === null ? null
      : new Date(this.clock().getTime() + input.retentionDays * 86400000).toISOString()
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: input.body,
      ContentType: input.contentType,
      Metadata: expiresAt ? { "expires-at": expiresAt } : {},
      ServerSideEncryption: "AES256",
    }))
    return { key, expiresAt }
  }

  async get(key: string) {
    validKey(key)
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
      const expiresAt = result.Metadata?.["expires-at"]
      if (expiresAt && Date.parse(expiresAt) <= this.clock().getTime()) return null
      if (!result.Body) return null
      return { body: await result.Body.transformToByteArray(), contentType: result.ContentType ?? "application/octet-stream" }
    } catch (error) {
      if (notFound(error)) return null
      throw error
    }
  }

  async purgeExpired(now: IsoUtc): Promise<string[]> {
    const removed: string[] = []
    let token: string | undefined
    do {
      const page = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket, Prefix: "search-raw/", ContinuationToken: token,
      }))
      for (const item of page.Contents ?? []) {
        if (!item.Key) continue
        const key = validKey(item.Key)
        let expiresAt: string | undefined
        try {
          const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }))
          expiresAt = head.Metadata?.["expires-at"]
        } catch (error) {
          if (notFound(error)) continue
          throw error
        }
        if (expiresAt && expiresAt <= now) {
          await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
          removed.push(key)
        }
      }
      token = page.NextContinuationToken
    } while (token)
    return removed
  }

  publicUrl(key: string): string {
    if (key.startsWith("/")) return key
    return `/media/objects/${validKey(key).split("/").map(encodeURIComponent).join("/")}`
  }
}
