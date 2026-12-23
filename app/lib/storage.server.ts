// Private file storage behind one interface: S3-compatible when
// S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY are set (works with
// Cloudflare R2 / AWS S3 / Backblaze via S3_ENDPOINT), otherwise local
// filesystem under DOCUMENT_STORAGE_DIR (dev only — ephemeral on Render).
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHmac, timingSafeEqual } from "node:crypto";

export interface Storage { put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>; delete(key: string): Promise<void>; kind: string; }

function safeKey(key: string): string {
  if (!/^[A-Za-z0-9/_.-]+$/.test(key) || key.includes("..")) throw new Error("Invalid storage key");
  return key;
}
class LocalStorage implements Storage {
  kind = "local";
  constructor(private root = process.env.DOCUMENT_STORAGE_DIR || path.join(process.cwd(), ".documents")) {}
  private file(key: string) { return path.join(this.root, safeKey(key)); }
  async put(key: string, data: Buffer) { const f = this.file(key); await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, data); }
  async get(key: string) { return readFile(this.file(key)); }
  async delete(key: string) { await rm(this.file(key), { force: true }); }
}
class S3Storage implements Storage {
  kind = "s3";
  private clientPromise: Promise<import("@aws-sdk/client-s3").S3Client> | null = null;
  constructor(private bucket: string) {}
  private client() {
    this.clientPromise ??= import("@aws-sdk/client-s3").then(({ S3Client }) => new S3Client({
      region: process.env.S3_REGION || "auto",
      endpoint: process.env.S3_ENDPOINT || undefined,
      credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! },
    }));
    return this.clientPromise;
  }
  async put(key: string, data: Buffer, contentType: string) {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    await (await this.client()).send(new PutObjectCommand({ Bucket: this.bucket, Key: safeKey(key), Body: data, ContentType: contentType }));
  }
  async get(key: string) {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const res = await (await this.client()).send(new GetObjectCommand({ Bucket: this.bucket, Key: safeKey(key) }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }
  async delete(key: string) {
    const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
    await (await this.client()).send(new DeleteObjectCommand({ Bucket: this.bucket, Key: safeKey(key) }));
  }
}
let cached: Storage | null = null;
export function getStorage(): Storage {
  cached ??= process.env.S3_BUCKET && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
    ? new S3Storage(process.env.S3_BUCKET) : new LocalStorage();
  return cached;
}
/** Expiring signed download token (HMAC, shop+document scoped). */
function secret(): string { return process.env.SHOPIFY_API_SECRET || process.env.DOCUMENT_LINK_SECRET || "dev-only-change-me"; }
export function signDownloadToken(documentId: string, shopId: string, ttlSeconds = 3600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${documentId}.${shopId}.${exp}`;
  const sig = createHmac("sha256", secret()).update(payload).digest("base64url");
  return `${exp}.${sig}`;
}
export function verifyDownloadToken(documentId: string, shopId: string, token: string): boolean {
  const [expRaw, sig] = token.split(".");
  const exp = Number(expRaw);
  if (!exp || exp < Date.now() / 1000 || !sig) return false;
  const expected = createHmac("sha256", secret()).update(`${documentId}.${shopId}.${exp}`).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
