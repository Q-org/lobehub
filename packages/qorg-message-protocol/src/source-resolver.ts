export const MAX_CANONICAL_MESSAGE_BYTES = 1_048_576;

export interface QOrgSourceLocator {
  blob_sha: string;
  canonical_url: string;
  commit_sha: string;
  path: string;
  ref: string;
  repository: string;
}

export interface ResolvedQOrgSource {
  blobSha: string;
  commitSha: string;
  content: string;
  path: string;
  repository: string;
}

export type GitHubFetch = (input: string, init?: RequestInit) => Promise<Response>;

export class QOrgSourceResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QOrgSourceResolutionError';
  }
}

const FULL_SHA = /^[a-f0-9]{40}$/i;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// S1: rejecting control characters is the intent, so matching them is deliberate.
// eslint-disable-next-line no-control-regex
const CONTROL_OR_BACKSLASH = /[\\\u0000-\u001F\u007F]/;
// S2: bound percent-decoding so `%252e%252e` cannot smuggle a dot-segment past validation.
const MAX_ENCODING_LAYERS = 5;
// S3: Git refs reject these characters; a ref that is itself a SHA must still bind to commit_sha.
// eslint-disable-next-line no-control-regex
const GIT_REF_FORBIDDEN = /[~^:?*[\]\s#\\\u0000-\u001F\u007F]/;

const isUnsafeSegment = (segment: string): boolean =>
  !segment ||
  segment === '.' ||
  segment === '..' ||
  segment.includes('/') ||
  CONTROL_OR_BACKSLASH.test(segment);

// S2: decode every layer, not just the first, so double-encoded traversal fails closed.
const decodeSegment = (segment: string, label: string): string => {
  let current = segment;
  for (let layer = 0; layer < MAX_ENCODING_LAYERS; layer += 1) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      throw new QOrgSourceResolutionError(`Source ${label} contains malformed percent encoding`);
    }
    if (decoded === current) return decoded;
    if (isUnsafeSegment(decoded)) {
      throw new QOrgSourceResolutionError(`Source ${label} must contain only safe path segments`);
    }
    current = decoded;
  }
  throw new QOrgSourceResolutionError(
    `Source ${label} must not nest more than ${MAX_ENCODING_LAYERS} encoding layers`,
  );
};

// ADR-QORG-001 §2.6: traversal and encoded-separator variants must fail closed before I/O.
const validateSegments = (segments: string[], label: string) => {
  if (segments.length === 0 || segments.some((segment) => isUnsafeSegment(segment))) {
    throw new QOrgSourceResolutionError(`Source ${label} must contain only safe path segments`);
  }
  segments.forEach((segment) => decodeSegment(segment, label));
};

/** ADR-QORG-001 §2.6: immutable source identity binds repository, path, commit and blob. */
function validateLocator(locator: QOrgSourceLocator) {
  if (typeof locator.repository !== 'string' || !REPOSITORY.test(locator.repository)) {
    throw new QOrgSourceResolutionError('Source repository must be owner/repository');
  }
  if (typeof locator.path !== 'string' || !locator.path) {
    throw new QOrgSourceResolutionError('Source path must be a non-empty repository-relative path');
  }
  if (!FULL_SHA.test(locator.commit_sha) || !FULL_SHA.test(locator.blob_sha)) {
    throw new QOrgSourceResolutionError(
      'Source commit_sha and blob_sha must be full 40-character Git SHAs',
    );
  }
  if (typeof locator.ref !== 'string' || !locator.ref || GIT_REF_FORBIDDEN.test(locator.ref)) {
    throw new QOrgSourceResolutionError('Source ref is invalid');
  }
  // S3: a ref that is itself a commit SHA must bind to the same immutable commit it claims.
  if (
    FULL_SHA.test(locator.ref) &&
    locator.ref.toLowerCase() !== locator.commit_sha.toLowerCase()
  ) {
    throw new QOrgSourceResolutionError('Source ref must not name a commit other than commit_sha');
  }

  const pathSegments = locator.path.split('/');
  const refSegments = locator.ref.split('/');
  validateSegments(pathSegments, 'path');
  validateSegments(refSegments, 'ref');

  // ADR-QORG-001 §2.6: require the canonical host literally, so credentials, explicit ports,
  // look-alike hosts, trailing dots, and alternate schemes are rejected.
  if (
    typeof locator.canonical_url !== 'string' ||
    !locator.canonical_url.startsWith('https://github.com/')
  ) {
    throw new QOrgSourceResolutionError(
      'Source canonical_url must use the exact https://github.com host',
    );
  }
  // S1: the URL parser silently strips tab/CR/LF, so reject control characters before parsing.
  if (CONTROL_OR_BACKSLASH.test(locator.canonical_url)) {
    throw new QOrgSourceResolutionError('Source canonical_url must not contain control characters');
  }

  let url: URL;
  try {
    url = new URL(locator.canonical_url);
  } catch {
    throw new QOrgSourceResolutionError('Source canonical_url is invalid');
  }

  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.host !== 'github.com' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  ) {
    throw new QOrgSourceResolutionError(
      'Source canonical_url must not contain credentials, port, query, or fragment',
    );
  }

  const expectedSegments = [
    ...locator.repository.split('/'),
    'blob',
    ...refSegments,
    ...pathSegments,
  ];
  // S1: derive the path from the parsed URL rather than slicing the raw string, so the
  // literal prefix check and the URL parser cannot disagree about the same authority.
  const canonicalSegments = url.pathname.replace(/^\/+/, '').split('/');
  const decodedSegments = canonicalSegments.map((segment) =>
    decodeSegment(segment, 'canonical_url'),
  );
  if (
    decodedSegments.length !== expectedSegments.length ||
    decodedSegments.some((segment, index) => segment !== expectedSegments[index])
  ) {
    throw new QOrgSourceResolutionError(
      'Source canonical_url must identify the exact repository, ref, and path in the locator',
    );
  }
}

function decodeBase64Utf8(encodedContent: string, declaredSize?: number): string {
  if (encodedContent.length > MAX_CANONICAL_MESSAGE_BYTES * 2) {
    throw new QOrgSourceResolutionError(
      'Canonical Message content exceeds the 1,048,576-byte limit',
    );
  }
  const compact = encodedContent.replaceAll(/\s/g, '');
  if (
    compact.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)
  ) {
    throw new QOrgSourceResolutionError('GitHub file content is not valid base64 UTF-8');
  }

  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0;
  const decodedLength = (compact.length / 4) * 3 - padding;
  if (declaredSize !== undefined && declaredSize !== decodedLength) {
    throw new QOrgSourceResolutionError('GitHub source size does not match its encoded content');
  }
  if (decodedLength > MAX_CANONICAL_MESSAGE_BYTES) {
    throw new QOrgSourceResolutionError(
      'Canonical Message content exceeds the 1,048,576-byte limit',
    );
  }

  try {
    const binary = atob(compact);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new QOrgSourceResolutionError('GitHub file content is not valid base64 UTF-8');
  }
}

function safeRequestContext(locator: QOrgSourceLocator): string {
  return `repository=${locator.repository}; path=${locator.path}; commit=${locator.commit_sha}`;
}

export async function resolveQOrgSource(
  locator: QOrgSourceLocator,
  options: { fetcher?: GitHubFetch; token?: string } = {},
): Promise<ResolvedQOrgSource> {
  validateLocator(locator);

  const fetcher = options.fetcher ?? fetch;
  const encodedPath = locator.path.split('/').map(encodeURIComponent).join('/');
  const endpoint =
    `https://api.github.com/repos/${locator.repository}/contents/${encodedPath}` +
    `?ref=${encodeURIComponent(locator.commit_sha)}`;

  const headers: Record<string, string> = {
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  let response: Response;
  try {
    response = await fetcher(endpoint, { headers });
  } catch {
    // Never surface arbitrary fetch exception text: it may contain URLs, headers or credentials.
    throw new QOrgSourceResolutionError(
      `GitHub Contents GET failed (network error; ${safeRequestContext(locator)})`,
    );
  }

  if (!response.ok) {
    throw new QOrgSourceResolutionError(
      `GitHub Contents GET failed (HTTP ${response.status}; ${safeRequestContext(locator)})`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new QOrgSourceResolutionError('GitHub returned invalid JSON for the source file');
  }
  if (!payload || typeof payload !== 'object') {
    throw new QOrgSourceResolutionError('GitHub returned an invalid content response');
  }

  const file = payload as {
    type?: unknown;
    sha?: unknown;
    encoding?: unknown;
    content?: unknown;
    path?: unknown;
    size?: unknown;
  };
  // ADR-QORG-001 §2.6: bind the fetched file to the requested canonical path and immutable blob.
  if (file.type !== 'file' || file.path !== locator.path) {
    throw new QOrgSourceResolutionError(
      'GitHub response does not identify the requested file path',
    );
  }
  if (typeof file.sha !== 'string' || file.sha.toLowerCase() !== locator.blob_sha.toLowerCase()) {
    throw new QOrgSourceResolutionError('Fetched Git blob SHA does not match the pinned blob_sha');
  }
  const contentApiSize = typeof file.size === 'number' ? file.size : undefined;
  if (contentApiSize !== undefined && contentApiSize > MAX_CANONICAL_MESSAGE_BYTES) {
    throw new QOrgSourceResolutionError(
      'Canonical Message content exceeds the 1,048,576-byte limit',
    );
  }

  let encodedContent: string;
  let declaredSize = contentApiSize;
  if (file.encoding === 'base64' && typeof file.content === 'string') {
    encodedContent = file.content;
  } else {
    // Contents API may omit inline base64 above its provider threshold.
    // Fetch the immutable, already path-bound blob by SHA; provider threshold != app policy.
    const blobEndpoint = `https://api.github.com/repos/${locator.repository}/git/blobs/${locator.blob_sha}`;
    let blobResponse: Response;
    try {
      blobResponse = await fetcher(blobEndpoint, { headers });
    } catch {
      throw new QOrgSourceResolutionError(
        `GitHub Git Blob GET failed (network error; ${safeRequestContext(locator)})`,
      );
    }
    if (!blobResponse.ok) {
      throw new QOrgSourceResolutionError(
        `GitHub Git Blob GET failed (HTTP ${blobResponse.status}; ${safeRequestContext(locator)})`,
      );
    }

    let blobPayload: unknown;
    try {
      blobPayload = await blobResponse.json();
    } catch {
      throw new QOrgSourceResolutionError('GitHub returned invalid JSON for the immutable blob');
    }
    if (!blobPayload || typeof blobPayload !== 'object') {
      throw new QOrgSourceResolutionError('GitHub returned an invalid immutable blob response');
    }

    const blob = blobPayload as {
      sha?: unknown;
      size?: unknown;
      encoding?: unknown;
      content?: unknown;
    };
    if (typeof blob.sha !== 'string' || blob.sha.toLowerCase() !== locator.blob_sha.toLowerCase()) {
      throw new QOrgSourceResolutionError(
        'Fetched Git blob SHA does not match the pinned blob_sha',
      );
    }
    if (typeof blob.size !== 'number' || blob.size < 0) {
      throw new QOrgSourceResolutionError('GitHub immutable blob response has no valid byte size');
    }
    if (blob.size > MAX_CANONICAL_MESSAGE_BYTES) {
      throw new QOrgSourceResolutionError(
        'Canonical Message content exceeds the 1,048,576-byte limit',
      );
    }
    if (declaredSize !== undefined && blob.size !== declaredSize) {
      throw new QOrgSourceResolutionError('GitHub Contents and Git Blob sizes do not match');
    }
    if (blob.encoding !== 'base64' || typeof blob.content !== 'string') {
      throw new QOrgSourceResolutionError('GitHub immutable blob did not return base64 content');
    }
    encodedContent = blob.content;
    declaredSize = blob.size;
  }

  const content = decodeBase64Utf8(encodedContent, declaredSize);
  return {
    repository: locator.repository,
    path: locator.path,
    commitSha: locator.commit_sha,
    blobSha: locator.blob_sha,
    content,
  };
}
