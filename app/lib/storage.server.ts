// Private file storage behind one interface: S3-compatible when
// S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY are set (works with
// Cloudflare R2 / AWS S3 / Backblaze via S3_ENDPOINT), otherwise local
// filesystem under DOCUMENT_STORAGE_DIR (dev only — ephemeral on Render).
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface StoredObject {
  key: string;
  lastModified: Date | null;
}

export interface Storage { put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>; delete(key: string): Promise<void>;
  /** Every object under a key prefix (shop/redact + orphan cleanup). */
  list(prefix: string): Promise<StoredObject[]>; kind: string; }

function safeKey(key: string): string {
  if (!/^[A-Za-z0-9/_.-]+$/.test(key) || key.includes("..")) throw new Error("Invalid storage key");
  return key;
}
class LocalStorage implements Storage {
  kind = "local";
  private root: string;
  constructor(root = process.env.DOCUMENT_STORAGE_DIR || path.join(process.cwd(), ".documents")) {
    this.root = root;
  }
  private file(key: string) { return path.join(this.root, safeKey(key)); }
  async put(key: string, data: Buffer) { const f = this.file(key); await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, data); }
  async get(key: string) { return readFile(this.file(key)); }
  async delete(key: string) { await rm(this.file(key), { force: true }); }
  async list(prefix: string): Promise<StoredObject[]> {
    const base = path.join(this.root, safeKey(prefix));
    const out: StoredObject[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return;
        throw error;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile()) {
          const info = await stat(full).catch(() => null);
          out.push({
            key: path.relative(this.root, full).split(path.sep).join("/"),
            lastModified: info?.mtime ?? null,
          });
        }
      }
    };
    await walk(base);
    return out;
  }
}
class S3Storage implements Storage {
  kind = "s3";
  private clientPromise: Promise<import("@aws-sdk/client-s3").S3Client> | null = null;
  private bucket: string;
  constructor(bucket: string) { this.bucket = bucket; }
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
  async list(prefix: string): Promise<StoredObject[]> {
    const { ListObjectsV2Command } = await import("@aws-sdk/client-s3");
    const client = await this.client();
    const out: StoredObject[] = [];
    let continuationToken: string | undefined;
    do {
      const res = await client.send(new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: safeKey(prefix),
        ContinuationToken: continuationToken,
      }));
      for (const object of res.Contents ?? []) {
        if (object.Key) {
          out.push({ key: object.Key, lastModified: object.LastModified ?? null });
        }
      }
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (continuationToken);
    return out;
  }
}
let cached: Storage | null = null;
export function getStorage(): Storage {
  cached ??= process.env.S3_BUCKET && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
    ? new S3Storage(process.env.S3_BUCKET) : new LocalStorage();
  return cached;
}
/**
 * Download-token signing secret. DOCUMENT_LINK_SECRET if set, else
 * SHOPIFY_API_SECRET. There is deliberately NO fallback value: a
 * known default would let anyone forge download links. In
 * production a missing secret is a startup failure; in development
 * an ephemeral per-process secret is generated (links die on
 * restart, which is fine locally).
 */
export function resolveDownloadSecret(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const configured = env.DOCUMENT_LINK_SECRET || env.SHOPIFY_API_SECRET;
  if (configured) return configured;
  if (env.NODE_ENV === "production") {
    throw new Error(
      "Refusing to start: set DOCUMENT_LINK_SECRET (or SHOPIFY_API_SECRET) " +
      "so document download links can be signed. There is no default secret.",
    );
  }
  return null;
}

/** Fail startup in production when no download secret is configured.
 *  Called from the web entry and the worker entry. */
export function assertDownloadSecretConfigured(
  env: NodeJS.ProcessEnv = process.env,
): void {
  resolveDownloadSecret(env);
}

/** Keyed HMAC (hex) with the download-signing secret. Used for
 *  privacy fingerprints so customer identifiers are never stored
 *  in a reversible form. Production requires a configured secret
 *  (see resolveDownloadSecret); dev uses the ephemeral secret. */
export function hmacHex(value: string): string {
  return createHmac("sha256", secret()).update(value).digest("hex");
}

let ephemeralDevSecret: string | null = null;
function secret(): string {
  const configured = resolveDownloadSecret();
  if (configured) return configured;
  if (!ephemeralDevSecret) {
    ephemeralDevSecret = randomBytes(32).toString("hex");
    console.warn(
      "[storage] No DOCUMENT_LINK_SECRET/SHOPIFY_API_SECRET set; using an " +
      "ephemeral dev-only download secret (links invalid after restart).",
    );
  }
  return ephemeralDevSecret;
}

/** Expiring signed download token (HMAC, shop+document scoped). */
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
