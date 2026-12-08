export interface QOrgSourceLocator {
  repository: string;
  path: string;
  ref: string;
  commit_sha: string;
  blob_sha: string;
  canonical_url: string;
}

export interface ResolvedQOrgSource {
  repository: string;
  path: string;
  commitSha: string;
  blobSha: string;
  content: string;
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

function validateLocator(locator: QOrgSourceLocator) {
  if (!REPOSITORY.test(locator.repository)) {
    throw new QOrgSourceResolutionError('Source repository must be owner/repository');
  }
  if (!locator.path || locator.path.startsWith('/') || locator.path.split('/').includes('..')) {
    throw new QOrgSourceResolutionError('Source path must be a safe repository-relative path');
  }
  if (!FULL_SHA.test(locator.commit_sha) || !FULL_SHA.test(locator.blob_sha)) {
    throw new QOrgSourceResolutionError('Source commit_sha and blob_sha must be full 40-character Git SHAs');
  }

  let url: URL;
  try {
    url = new URL(locator.canonical_url);
  } catch {
    throw new QOrgSourceResolutionError('Source canonical_url is invalid');
  }

  const expectedPath = `/${locator.repository}/blob/${locator.ref}/${locator.path}`;
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.search ||
    url.hash ||
    decodeURIComponent(url.pathname) !== expectedPath
  ) {
    throw new QOrgSourceResolutionError(
      'Source canonical_url must identify the exact repository, ref, and path in the locator',
    );
  }
}

/**
 * Fetch a source file at the immutable commit locator and verify its Git blob SHA.
 * Authentication is supplied by the caller through the injected fetch implementation.
 */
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
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  let response: Response;
  try {
    response = await fetcher(endpoint, { headers });
  } catch (error) {
    throw new QOrgSourceResolutionError(
      `GitHub source request failed: ${error instanceof Error ? error.message : 'unknown network error'}`,
    );
  }

  if (!response.ok) {
    throw new QOrgSourceResolutionError(`GitHub source request failed with HTTP ${response.status}`);
  }

  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object') {
    throw new QOrgSourceResolutionError('GitHub returned an invalid content response');
  }

  const file = payload as { type?: unknown; sha?: unknown; encoding?: unknown; content?: unknown; path?: unknown };
  if (file.type !== 'file' || file.path !== locator.path) {
    throw new QOrgSourceResolutionError('GitHub response does not identify the requested file path');
  }
  if (typeof file.sha !== 'string' || file.sha.toLowerCase() !== locator.blob_sha.toLowerCase()) {
    throw new QOrgSourceResolutionError('Fetched Git blob SHA does not match the pinned blob_sha');
  }
  if (file.encoding !== 'base64' || typeof file.content !== 'string') {
    throw new QOrgSourceResolutionError('GitHub did not return base64 file content; oversized or unsupported content');
  }

  let content: string;
  try {
    const binary = atob(file.content.replace(/\\s/g, ''));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new QOrgSourceResolutionError('GitHub file content is not valid base64 UTF-8');
  }

  return {
    repository: locator.repository,
    path: locator.path,
    commitSha: locator.commit_sha,
    blobSha: file.sha,
    content,
  };
}
