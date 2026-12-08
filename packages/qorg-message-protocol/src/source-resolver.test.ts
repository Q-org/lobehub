import { describe, expect, it, vi } from 'vitest';

import {
  QOrgSourceResolutionError,
  resolveQOrgSource,
  type QOrgSourceLocator,
} from './source-resolver';

const sha = 'a'.repeat(40);
const locator: QOrgSourceLocator = {
  repository: 'Q-org/wei-agent',
  path: '.agent/messages/L4-Executor/outbox/example.md',
  ref: 'main',
  commit_sha: sha,
  blob_sha: sha,
  canonical_url: 'https://github.com/Q-org/wei-agent/blob/main/.agent/messages/L4-Executor/outbox/example.md',
};

function githubResponse(overrides: Record<string, unknown> = {}) {
  return new Response(
    JSON.stringify({
      type: 'file',
      path: locator.path,
      sha,
      encoding: 'base64',
      content: btoa('---\\nmessage_id: test\\n---\\n'),
      ...overrides,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('resolveQOrgSource', () => {
  it('fetches the immutable commit and verifies the returned blob SHA', async () => {
    const fetcher = vi.fn(async () => githubResponse());
    const result = await resolveQOrgSource(locator, { fetcher });

    expect(result.content).toContain('message_id: test');
    expect(result.blobSha).toBe(sha);
    expect(fetcher).toHaveBeenCalledWith(
      `https://api.github.com/repos/Q-org/wei-agent/contents/.agent/messages/L4-Executor/outbox/example.md?ref=${sha}`,
      expect.objectContaining({ headers: expect.objectContaining({ Accept: 'application/vnd.github+json' }) }),
    );
  });

  it('rejects a canonical URL that points to another path', async () => {
    const fetcher = vi.fn();
    await expect(
      resolveQOrgSource({ ...locator, canonical_url: 'https://github.com/Q-org/wei-agent/blob/main/other.md' }, { fetcher }),
    ).rejects.toThrow('canonical_url');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a mismatched blob SHA', async () => {
    const fetcher = vi.fn(async () => githubResponse({ sha: 'b'.repeat(40) }));
    await expect(resolveQOrgSource(locator, { fetcher })).rejects.toThrow('blob_sha');
  });

  it('rejects a response for a different file path', async () => {
    const fetcher = vi.fn(async () => githubResponse({ path: 'other.md' }));
    await expect(resolveQOrgSource(locator, { fetcher })).rejects.toThrow('file path');
  });

  it('rejects unsafe repository-relative paths', async () => {
    const fetcher = vi.fn();
    await expect(
      resolveQOrgSource({ ...locator, path: '../secret.md' }, { fetcher }),
    ).rejects.toBeInstanceOf(QOrgSourceResolutionError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
