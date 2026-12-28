// File storage service contract: pooled storage nodes, per-user quotas from
// Identity, spaces (personal / chat / Make project) and Google-Docs-like shares.
// The service library lives in packages/file-storage; Core exposes the REST
// surface below and talks to nodes through FILE_STORAGE_NODE_PATHS.

/** Default per-user quota when Identity has no explicit `storageQuotaBytes`. */
export const DEFAULT_STORAGE_QUOTA_BYTES = 100 * 1024 * 1024
/** Bounded part, direct PUT and batch payload limit. */
export const MAX_STORAGE_PART_BYTES = 64 * 1024 * 1024
/** Stored file responses are compressed only when strictly larger than this. */
export const STORAGE_COMPRESSION_MIN_BYTES = 1024
export type StorageContentEncoding = 'br' | 'gzip'

/** MIME policy shared by Core and clients; media and archive formats are intentionally excluded. */
export function isStorageCompressible(mimeType: string): boolean {
  const mime = mimeType.split(';')[0].trim().toLowerCase()
  return mime.startsWith('text/') || mime === 'application/json' || mime === 'application/javascript' ||
    mime === 'application/x-javascript' || mime === 'application/xml' || mime === 'image/svg+xml' ||
    mime === 'application/wasm' || mime.endsWith('+json') || mime.endsWith('+xml')
}

/** Selects the preferred supported coding, respecting q=0 and wildcard preferences. */
export function storageContentEncoding(acceptEncoding: string | undefined): StorageContentEncoding | undefined {
  if (!acceptEncoding) return undefined
  const quality = new Map<string, number>()
  for (const item of acceptEncoding.toLowerCase().split(',')) {
    const [name, ...parameters] = item.trim().split(';')
    let q = 1
    for (const parameter of parameters) {
      const match = /^\s*q\s*=\s*(0(?:\.\d+)?|1(?:\.0+)?)\s*$/.exec(parameter)
      if (match) q = Number(match[1])
    }
    if (name) quality.set(name, q)
  }
  const score = (name: StorageContentEncoding) => quality.get(name) ?? quality.get('*') ?? 0
  const br = score('br'), gzip = score('gzip')
  if (br <= 0 && gzip <= 0) return undefined
  return br >= gzip ? 'br' : 'gzip'
}
/** Default single-file limit; hosts may configure VC_FILE_STORAGE_MAX_FILE_BYTES. */
export const MAX_STORAGE_FILE_BYTES = 1024 * 1024 * 1024
export function storageMaxFileBytes(value?: string): number {
  const bytes = value === undefined ? MAX_STORAGE_FILE_BYTES : Number(value)
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw new Error('Invalid VC_FILE_STORAGE_MAX_FILE_BYTES')
  return bytes
}
/** Thumbnail generation refuses larger source images even when ordinary storage accepts them. */
export const MAX_STORAGE_THUMBNAIL_INPUT_BYTES = 32 * 1024 * 1024
export const STORAGE_THUMBNAIL_SIZES = [128, 256, 512] as const
export type StorageThumbnailSize = typeof STORAGE_THUMBNAIL_SIZES[number]
export const MAX_STORAGE_PATH_LENGTH = 1024

/** Chat attachments retain their existing decoded 32 MiB limit in every encoding. */
export const MAX_CHAT_UPLOAD_BYTES = 32 * 1024 * 1024
/** Query keys also accepted as case-insensitive HTTP headers; query wins. */
export const CHAT_UPLOAD_METADATA_HEADERS = {
  name: 'name', conversationId: 'conversationid', agentId: 'agentid', mimeType: 'mimetype',
} as const
/**
 * POST REST.uploads additionally accepts:
 * - raw bytes with a nonempty name in query/headers; Content-Type is the file MIME;
 * - multipart/form-data with exactly one file; filename supplies the default name.
 * Metadata uses ChatUploadMetadata query keys or CHAT_UPLOAD_METADATA_HEADERS.
 * Multipart text fields are not metadata. mimeType overrides the inferred MIME.
 * application/json without query/header name is the legacy JSON form; supply name
 * outside the body to upload a raw JSON file. All forms retain auth/CSRF and return
 * the unchanged UploadInfo. Storage uploads require conversationId.
 */
export interface ChatUploadMetadata {
  name?: string
  conversationId?: string
  agentId?: string
  mimeType?: string
}
/** Legacy JSON POST REST.uploads; omitted name still defaults to "file". */
export interface ChatUploadJsonRequest extends ChatUploadMetadata {
  dataBase64?: string
}

export type StorageSpaceKind = 'personal' | 'chat' | 'make-project'

/** `read` lists and downloads; `write` also adds, changes, moves and deletes files. */
export type StoragePermission = 'read' | 'write'
/** Effective access of the caller to a space. */
export type StorageAccess = StoragePermission | 'owner'

export type StorageErrorCode =
  | 'storage_disabled'
  | 'storage_unavailable'
  | 'invalid_path'
  | 'not_found'
  | 'forbidden'
  | 'quota_exceeded'
  | 'storage_full'
  | 'file_too_large'
  | 'revision_conflict'
  | 'node_unavailable'
  | 'unsupported_media_type'
  | 'range_not_satisfiable'
  /** The file is stored, but its preview cannot be built (no image tool on the storage host). */
  | 'preview_unavailable'

export const STORAGE_ERROR_STATUS: Record<StorageErrorCode, number> = {
  storage_disabled: 503,
  storage_unavailable: 503,
  invalid_path: 400,
  not_found: 404,
  forbidden: 403,
  quota_exceeded: 413,
  storage_full: 507,
  file_too_large: 413,
  revision_conflict: 409,
  node_unavailable: 503,
  unsupported_media_type: 415,
  range_not_satisfiable: 416,
  preview_unavailable: 501,
}

/** HTTP validator used by Core for a stored file revision. */
export function storageFileEtag(spaceId: string, revision: number): string {
  return `"${spaceId}:${revision}"`
}

export interface StorageError {
  error: StorageErrorCode
  message: string
}

/** One running storage container. Capacity is what the container was given, not the host disk. */
export interface StorageNodeInfo {
  id: string
  capacityBytes: number
  usedBytes: number
  online: boolean
  lastSeenAt: number | null
}

/** Sum over all nodes: 10 GB + 60 GB nodes give 70 GB. */
export interface StorageClusterInfo {
  nodes: StorageNodeInfo[]
  capacityBytes: number
  usedBytes: number
  freeBytes: number
}

/** Usage of the caller; files in spaces the user owns count against the owner's quota. */
export interface StorageUsage {
  userId: string
  usedBytes: number
  quotaBytes: number
  fileCount: number
}

export interface StorageSpace {
  id: string
  kind: StorageSpaceKind
  ownerId: string
  title: string
  /** `tool:<applicationId>` for chat tools, conversation ID for legacy chat and make-project, null for personal. */
  ref: string | null
  usedBytes: number
  fileCount: number
  access: StorageAccess
  createdAt: number
  updatedAt: number
}

export interface StorageEntry {
  /** Opaque equality key in listings of the user's own spaces only. */
  contentKey?: string
  labels?: string[]
  path: string
  size: number
  mimeType: string
  /** Increments on every content change; send it as `If-Match` to avoid lost updates. */
  revision: number
  updatedAt: number
  updatedBy: string
}

export type StorageShareAudience =
  | { kind: 'user'; userId: string }
  /** Anyone signed in who opens the link gets the permission. */
  | { kind: 'link'; token: string }

export interface StorageShare {
  id: string
  spaceId: string
  permission: StoragePermission
  audience: StorageShareAudience
  createdAt: number
  createdBy: string
}

/** Reference stored in chat history and Make metadata instead of a machine path. */
export interface StorageFileRef {
  spaceId: string
  path: string
  /** The referenced file is an image for which the thumbnail endpoint is available. */
  thumbnailAvailable?: boolean
}

export const DEFAULT_STORAGE_PART_SIZE = 8 * 1024 * 1024
export const MAX_STORAGE_UPLOAD_PARTS = 10_000
export const STORAGE_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000
export interface CreateStorageUploadRequest {
  path: string
  size: number
  mimeType: string
  ifMatch?: number
  createOnly?: boolean
}
/** POST fileUrl; direct writes require an authenticated fileCommit with uploadId. */
export type StorageFileUrlRequest = { operation: 'read'; path: string } |
  ({ operation: 'write' } & CreateStorageUploadRequest)
export interface StorageDirectUrl {
  url: string
  method: 'GET' | 'PUT'
  headers?: Record<string, string>
  expiresAt: number
  uploadId?: string
}
export const STORAGE_DIRECT_TTL_MS = 5 * 60 * 1000
export interface StorageUploadSession {
  uploadId: string
  partSize: number
  expiresAt: number
}
/** Parts are numbered from zero; PUT replaces a part for safe retries. */
export interface StorageUploadStatus extends StorageUploadSession { receivedParts: number[] }

export interface CreateStorageSpaceRequest {
  kind: StorageSpaceKind
  title: string
  ref?: string | null
}

/** PATCH STORAGE_REST.space returns StorageSpace; owner only, trimmed title of 1..200 characters. */
export interface UpdateStorageSpaceRequest {
  title: string
}

/** POST STORAGE_REST.mergeDuplicates; owner only. Preview before applying its token. */
export interface MergeStorageSpacesRequest {
  /** Defaults to preview without a token, apply with a token; true always previews. */
  dryRun?: boolean
  previewToken?: string
}
export interface MergeStorageSpacesResult {
  dryRun: boolean
  keepSpaceId: string
  deleteSpaceIds: string[]
  moves: Array<{ fromSpaceId: string; path: string; toPath?: string }>
  /** Older conflicting entries are preserved at toPath in the kept space. */
  conflicts: Array<{ fromSpaceId: string; path: string; toPath?: string }>
  /** Deleted spaces' shares are revoked, never widened to the survivor. */
  revokedShareIds: string[]
  previewToken: string
}

export const MAX_STORAGE_BATCH_OPERATIONS = 500
export const MAX_STORAGE_INLINE_BYTES = 256 * 1024
export const MAX_STORAGE_BATCH_BYTES = MAX_STORAGE_PART_BYTES
export interface StorageBatchOperation {
  op: 'read' | 'write' | 'delete' | 'move' | 'copy'
  path: string
  to?: string
  ifMatch?: number
  createOnly?: boolean
  bodyRef?: string
}
/** NDJSON starts with {operations}, followed by these payload records. */
export interface StorageBatchPayload { bodyRef: string; base64: string; mimeType: string }
export interface StorageInlineContent {
  encoding: 'base64'
  data: string
  /** Compression applied before base64 encoding; absent means identity. */
  contentEncoding?: StorageContentEncoding
}
export interface StorageBatchResult {
  status: number
  entry?: StorageEntry
  error?: StorageError
  content?: StorageInlineContent
  /** Content-ID of the following multipart payload. */
  bodyRef?: string
}
export function isStorageSmallText(entry: Pick<StorageEntry, 'size' | 'mimeType'>): boolean {
  return entry.size <= MAX_STORAGE_INLINE_BYTES && isStorageCompressible(entry.mimeType)
}

export interface ListStorageEntriesResponse {
  space: StorageSpace
  entries: Array<StorageEntry & { content?: StorageInlineContent }>
}

export interface MoveStorageEntryRequest {
  from: string
  to: string
}

export interface CreateStorageShareRequest {
  permission: StoragePermission
  /** A user id shares with that user; omitted creates a link share. */
  userId?: string
}

export interface StorageLinkInfo {
  space: Pick<StorageSpace, 'id' | 'kind' | 'title' | 'ownerId'>
  permission: StoragePermission
}

/** Saved browser transcripts. The collection and item paths also serve Core chats.
 * Select this scope for GET list, PATCH title and DELETE folder.
 * PUT transcript requires If-None-Match: * or the last quoted ETag in If-Match.
 * PUT and GET return the ETag. Audio bodies are binary and support byte ranges.
 */
export const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024
export const SAVED_CONVERSATIONS = {
  scope: 'conversations',
  list: '/api/conversations?scope=conversations',
  item: (id: string) => `/api/conversations/${id}?scope=conversations`,
  transcript: (id: string) => `/api/conversations/${id}/transcript`,
  audio: (id: string, recordingId: string) => `/api/conversations/${id}/audio/${recordingId}`,
} as const
export interface SavedTranscript {
  version: 1
  id: string
  title?: string
  [field: string]: unknown
}
export interface SavedConversation {
  id: string
  title: string
  updatedAt: number
  /** Total folder size in bytes. */
  size: number
  hasAudio: boolean
}
export type RenameSavedConversation = { title: string }

/**
 * Core REST surface. File bodies are raw bytes (`Content-Type` = file mime type);
 * `PUT .../file` accepts `If-Match: <revision>` and `If-None-Match: *` (create only).
 */
export const STORAGE_REST = {
  fileUrl: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/file/url`,
  fileCommit: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/file/commit`,
  batch: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/batch`,
  uploads: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/uploads`,
  upload: (spaceId: string, uploadId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/uploads/${encodeURIComponent(uploadId)}`,
  uploadPart: (spaceId: string, uploadId: string, n: number) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/uploads/${encodeURIComponent(uploadId)}/parts/${n}`,
  uploadComplete: (spaceId: string, uploadId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/uploads/${encodeURIComponent(uploadId)}/complete`,
  usage: '/api/storage/usage',
  cluster: '/api/storage/cluster',
  spaces: '/api/storage/spaces',
  space: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}`,
  mergeDuplicates: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/merge-duplicates`,
  files: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/files`,
  file: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/file`,
  thumbnail: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/thumbnail`,
  move: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/move`,
  shares: (spaceId: string) => `/api/storage/spaces/${encodeURIComponent(spaceId)}/shares`,
  share: (spaceId: string, shareId: string) =>
    `/api/storage/spaces/${encodeURIComponent(spaceId)}/shares/${encodeURIComponent(shareId)}`,
  /** GET describes the link; POST accepts it and adds the space to the caller's list. */
  link: (token: string) => `/api/storage/links/${encodeURIComponent(token)}`,
} as const

/** Storage node API. Every call carries a component bearer token issued for Core. */
export const FILE_STORAGE_NODE_PATHS = {
  copy: (blobId: string) => `/v1/blobs/${encodeURIComponent(blobId)}/copy`,
  health: '/v1/health',
  blob: (blobId: string) => `/v1/blobs/${encodeURIComponent(blobId)}`,
} as const

export interface StorageNodeHealth {
  nodeId: string
  capacityBytes: number
  usedBytes: number
  freeBytes: number
}

export const STORAGE_NODE_SCOPE = 'file-storage.blobs'

const BLOB_ID = /^[A-Za-z0-9_-]{8,128}$/

export function isStorageBlobId(value: string): boolean {
  return BLOB_ID.test(value)
}

/**
 * Normalizes a space-relative path: forward slashes, no leading slash, no empty,
 * `.` or `..` segments, no control characters. Returns null when invalid.
 */
export function normalizeStoragePath(input: string): string | null {
  if (typeof input !== 'string') return null
  const parts = input.replace(/\\/g, '/').split('/').filter((part) => part !== '')
  if (parts.length === 0) return null
  for (const part of parts) {
    if (part === '.' || part === '..') return null
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(part)) return null
  }
  const path = parts.join('/')
  return path.length > MAX_STORAGE_PATH_LENGTH ? null : path
}

/** Normalizes a directory prefix for listing; empty means the space root. */
export function normalizeStoragePrefix(input: string | undefined | null): string | null {
  if (input == null || input.replace(/[\\/]/g, '') === '') return ''
  const path = normalizeStoragePath(input)
  return path == null ? null : `${path}/`
}

export function storageAllows(access: StorageAccess | null, needed: StoragePermission): boolean {
  if (access == null) return false
  if (access === 'owner' || access === 'write') return true
  return needed === 'read'
}

/** Strongest of several grants (ownership, direct shares, accepted links). */
export function strongestStorageAccess(grants: Array<StorageAccess | null | undefined>): StorageAccess | null {
  if (grants.includes('owner')) return 'owner'
  if (grants.includes('write')) return 'write'
  if (grants.includes('read')) return 'read'
  return null
}

export function storageQuotaBytes(identityQuota: number | null | undefined, fallback = DEFAULT_STORAGE_QUOTA_BYTES): number {
  return typeof identityQuota === 'number' && Number.isFinite(identityQuota) && identityQuota >= 0
    ? Math.floor(identityQuota)
    : fallback
}

/** Whether writing `newBytes` in place of `replacedBytes` keeps the owner within quota. */
export function fitsStorageQuota(usage: Pick<StorageUsage, 'usedBytes' | 'quotaBytes'>, newBytes: number, replacedBytes = 0): boolean {
  return usage.usedBytes - replacedBytes + newBytes <= usage.quotaBytes
}

export function summarizeStorageCluster(nodes: StorageNodeInfo[]): StorageClusterInfo {
  const online = nodes.filter((node) => node.online)
  const capacityBytes = online.reduce((sum, node) => sum + node.capacityBytes, 0)
  const usedBytes = online.reduce((sum, node) => sum + node.usedBytes, 0)
  return { nodes, capacityBytes, usedBytes, freeBytes: Math.max(0, capacityBytes - usedBytes) }
}

/** Picks the online node with the most free space that can hold `size` bytes. */
export function pickStorageNode(nodes: StorageNodeInfo[], size: number): StorageNodeInfo | null {
  let best: StorageNodeInfo | null = null
  let bestFree = -1
  for (const node of nodes) {
    if (!node.online) continue
    const free = node.capacityBytes - node.usedBytes
    if (free >= size && free > bestFree) {
      best = node
      bestFree = free
    }
  }
  return best
}
