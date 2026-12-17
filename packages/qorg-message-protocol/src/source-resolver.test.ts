import { describe, expect, it, vi } from 'vitest';

import type { QOrgSourceLocator } from './source-resolver';
import {
  MAX_CANONICAL_MESSAGE_BYTES,
  QOrgSourceResolutionError,
  resolveQOrgSource,
} from './source-resolver';

const sha = 'a'.repeat(40);
const path = 'messages/L4-Executor/outbox/example.md';

const makeLocator = (overrides: Partial<QOrgSourceLocator> = {}): QOrgSourceLocator => {
  const repository = overrides.repository ?? 'Q-org/wei-agent';
  const ref = overrides.ref ?? 'main';
  const filePath = overrides.path ?? path;
  const canonicalUrl =
    overrides.canonical_url ?? `https://github.com/${repository}/blob/${ref}/${filePath}`;

  return {
    repository,
    path: filePath,
    ref,
    commit_sha: sha,
    blob_sha: sha,
    canonical_url: canonicalUrl,
    ...overrides,
  };
};

const githubResponse = (
  content = '---\nmessage_id: test\n---\n',
  overrides: Record<string, unknown> = {},
) =>
  new Response(
    JSON.stringify({
      type: 'file',
      path,
      sha,
      encoding: 'base64',
      content: btoa(content),
      ...overrides,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );

describe('resolveQOrgSource', () => {
  it('fetches the immutable commit and verifies the returned blob SHA', async () => {
    const fetcher = vi.fn(async () => githubResponse());
    const result = await resolveQOrgSource(makeLocator(), { fetcher });

    expect(result.content).toContain('message_id: test');
    expect(result.content).toContain('\n');
    expect(result.blobSha).toBe(sha);
    expect(fetcher).toHaveBeenCalledWith(
      `https://api.github.com/repos/Q-org/wei-agent/contents/${path}?ref=${sha}`,
      expect.objectContaining({
        headers: expect.objectContaining({ Accept: 'application/vnd.github+json' }),
      }),
    );
  });

  it('accepts whitespace in base64 content', async () => {
    const encoded = btoa('real\nnewlines\n').replaceAll(/.{4}/g, '$&\n');
    const fetcher = vi.fn(async () => githubResponse('', { content: encoded }));
    const result = await resolveQOrgSource(makeLocator(), { fetcher });
    expect(result.content).toBe('real\nnewlines\n');
  });

  it('supports branch refs containing slashes while fetching by immutable commit', async () => {
    const locator = makeLocator({
      ref: 'feature/protocol',
      canonical_url: `https://github.com/Q-org/wei-agent/blob/feature/protocol/${path}`,
    });
    const fetcher = vi.fn(async () => githubResponse());
    await resolveQOrgSource(locator, { fetcher });
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining(`?ref=${sha}`), expect.anything());
  });

  it('rejects a missing source path with a typed error', async () => {
    const fetcher = vi.fn();
    await expect(
      resolveQOrgSource({ ...makeLocator(), path: undefined as unknown as string }, { fetcher }),
    ).rejects.toBeInstanceOf(QOrgSourceResolutionError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ['path traversal', '../secret.md'],
    ['encoded traversal', '%2e%2e/secret.md'],
    ['encoded separator', 'messages%2fsecret.md'],
    ['backslash', 'messages\\secret.md'],
    ['empty segment', 'messages//secret.md'],
  ])('rejects unsafe %s', async (_label, unsafePath) => {
    const fetcher = vi.fn();
    await expect(
      resolveQOrgSource(makeLocator({ path: unsafePath }), { fetcher }),
    ).rejects.toBeInstanceOf(QOrgSourceResolutionError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    'https://github.com.evil.invalid/Q-org/wei-agent/blob/main/messages/a.md',
    'http://github.com/Q-org/wei-agent/blob/main/messages/a.md',
    'https://github.com:443/Q-org/wei-agent/blob/main/messages/a.md',
    'https://user@github.com/Q-org/wei-agent/blob/main/messages/a.md',
    'https://github.com./Q-org/wei-agent/blob/main/messages/a.md',
  ])('rejects non-canonical host URL %s', async (canonical_url) => {
    const fetcher = vi.fn();
    await expect(resolveQOrgSource(makeLocator({ canonical_url }), { fetcher })).rejects.toThrow(
      'canonical_url',
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    'https://github.com/Q-org/wei-agent/blob/main/messages/L4-Executor/outbox/example.md?raw=1',
    'https://github.com/Q-org/wei-agent/blob/main/messages/L4-Executor/outbox/example.md#L1',
    'https://github.com/Q-org/wei-agent/blob/main/messages/%E0%A4%A',
  ])('rejects query, fragment, or malformed URL encoding: %s', async (canonical_url) => {
    const fetcher = vi.fn();
    await expect(resolveQOrgSource(makeLocator({ canonical_url }), { fetcher })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a canonical URL that identifies another path', async () => {
    const fetcher = vi.fn();
    await expect(
      resolveQOrgSource(
        makeLocator({ canonical_url: 'https://github.com/Q-org/wei-agent/blob/main/other.md' }),
        { fetcher },
      ),
    ).rejects.toThrow('canonical_url');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a mismatched blob SHA', async () => {
    const fetcher = vi.fn(async () => githubResponse(undefined, { sha: 'b'.repeat(40) }));
    await expect(resolveQOrgSource(makeLocator(), { fetcher })).rejects.toThrow('blob_sha');
  });

  it('rejects a response for a different file path', async () => {
    const fetcher = vi.fn(async () => githubResponse(undefined, { path: 'other.md' }));
    await expect(resolveQOrgSource(makeLocator(), { fetcher })).rejects.toThrow('file path');
  });

  it('rejects non-file responses', async () => {
    const fetcher = vi.fn(async () => githubResponse(undefined, { type: 'dir' }));
    await expect(resolveQOrgSource(makeLocator(), { fetcher })).rejects.toThrow('file path');
  });

  it('rejects malformed base64', async () => {
    const fetcher = vi.fn(async () => githubResponse('', { content: '%%%not-base64%%%' }));
    await expect(resolveQOrgSource(makeLocator(), { fetcher })).rejects.toThrow('base64 UTF-8');
  });

  it('rejects invalid UTF-8', async () => {
    const invalidUtf8 = btoa(String.fromCharCode(0xff, 0xfe));
    const fetcher = vi.fn(async () => githubResponse('', { content: invalidUtf8 }));
    await expect(resolveQOrgSource(makeLocator(), { fetcher })).rejects.toThrow('base64 UTF-8');
  });

  it('rejects unsupported content encoding', async () => {
    const fetcher = vi.fn(async () => githubResponse('', { encoding: 'utf8' }));
    await expect(resolveQOrgSource(makeLocator(), { fetcher })).rejects.toThrow(
      'no valid byte size',
    );
  });

  it('surfaces HTTP and network errors as typed errors', async () => {
    const httpFetcher = vi.fn(async () => new Response('', { status: 404 }));
    await expect(resolveQOrgSource(makeLocator(), { fetcher: httpFetcher })).rejects.toBeInstanceOf(
      QOrgSourceResolutionError,
    );
    const networkFetcher = vi.fn(async () => {
      throw new Error('network unavailable');
    });
    await expect(resolveQOrgSource(makeLocator(), { fetcher: networkFetcher })).rejects.toThrow(
      'network error',
    );
  });

  it('uses the immutable Git Blob endpoint when Contents omits inline content', async () => {
    const content = 'blob fallback content';
    const contents = new Response(
      JSON.stringify({
        type: 'file',
        path,
        sha,
        size: content.length,
        encoding: 'none',
        content: '',
      }),
      { status: 200 },
    );
    const blob = new Response(
      JSON.stringify({
        sha,
        size: content.length,
        encoding: 'base64',
        content: btoa(content),
      }),
      { status: 200 },
    );
    const fetcher = vi.fn().mockResolvedValueOnce(contents).mockResolvedValueOnce(blob);
    const result = await resolveQOrgSource(makeLocator(), { fetcher });
    expect(result.content).toBe(content);
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      `https://api.github.com/repos/Q-org/wei-agent/git/blobs/${sha}`,
      expect.anything(),
    );
  });

  it('rejects source content above 1 MiB before blob retrieval', async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            type: 'file',
            path,
            sha,
            size: MAX_CANONICAL_MESSAGE_BYTES + 1,
            encoding: 'none',
            content: '',
          }),
          { status: 200 },
        ),
    );
    await expect(resolveQOrgSource(makeLocator(), { fetcher })).rejects.toThrow(
      '1,048,576-byte limit',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('counts multibyte UTF-8 source size in bytes', async () => {
    const multibyteBytes = new TextEncoder().encode('界'.repeat(349526)).byteLength;
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            type: 'file',
            path,
            sha,
            size: multibyteBytes,
            encoding: 'none',
            content: '',
          }),
          { status: 200 },
        ),
    );
    expect(multibyteBytes).toBeGreaterThan(MAX_CANONICAL_MESSAGE_BYTES);
    await expect(resolveQOrgSource(makeLocator(), { fetcher })).rejects.toThrow(
      '1,048,576-byte limit',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('rejects base64 payloads above 1 MiB before atob decoding', async () => {
    const overLimit = 'x'.repeat(MAX_CANONICAL_MESSAGE_BYTES + 1);
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            type: 'file',
            path,
            sha,
            encoding: 'base64',
            content: btoa(overLimit),
          }),
          { status: 200 },
        ),
    );
    await expect(resolveQOrgSource(makeLocator(), { fetcher })).rejects.toThrow(
      '1,048,576-byte limit',
    );
  });

  it('keeps concurrent resolutions isolated and does not share cached results', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(githubResponse('first result'))
      .mockResolvedValueOnce(githubResponse('second result'));
    const [first, second] = await Promise.all([
      resolveQOrgSource(makeLocator(), { fetcher }),
      resolveQOrgSource(makeLocator(), { fetcher }),
    ]);
    expect(first.content).toBe('first result');
    expect(second.content).toBe('second result');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not leak token-bearing fetch exception text', async () => {
    const token = 'ghp_sensitive_test_token';
    const fetcher = vi.fn(async () => {
      throw new Error(`Authorization: Bearer ${token}`);
    });
    let caught: unknown;
    try {
      await resolveQOrgSource(makeLocator(), { fetcher, token });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(QOrgSourceResolutionError);
    expect((caught as Error).message).toContain('network error');
    expect((caught as Error).message).not.toContain(token);
  });

  it('accepts an exact 1 MiB UTF-8 source payload', async () => {
    const exact = 'x'.repeat(MAX_CANONICAL_MESSAGE_BYTES);
    const fetcher = vi.fn(async () => githubResponse(exact));
    const result = await resolveQOrgSource(makeLocator(), { fetcher });
    expect(result.content).toHaveLength(MAX_CANONICAL_MESSAGE_BYTES);
  });

  // S1 — host-variant bypass: every variant must fail closed before any I/O.
  it.each([
    ['uppercase host', 'https://GitHub.com/Q-org/wei-agent/blob/main/messages/a.md'],
    ['mixed-case host', 'https://gitHub.COM/Q-org/wei-agent/blob/main/messages/a.md'],
    [
      'backslash userinfo',
      'https://github.com\\@evil.invalid/Q-org/wei-agent/blob/main/messages/a.md',
    ],
    [
      'suffix after host',
      'https://github.com.evil.invalid/Q-org/wei-agent/blob/main/messages/a.md',
    ],
    ['prefix before host', 'https://evilgithub.com/Q-org/wei-agent/blob/main/messages/a.md'],
    ['trailing tab', 'https://github.com/Q-org/wei-agent/blob/main/messages/a.md\t'],
  ])('rejects canonical URL with %s', async (_label, canonical_url) => {
    const fetcher = vi.fn();
    await expect(
      resolveQOrgSource(makeLocator({ canonical_url }), { fetcher }),
    ).rejects.toBeInstanceOf(QOrgSourceResolutionError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a canonical_url carrying a control character the URL parser would strip', async () => {
    const fetcher = vi.fn();
    await expect(
      resolveQOrgSource(
        makeLocator({
          canonical_url: 'https://github.com/Q-org/wei-agent/blob/main/messages/a\n.md',
        }),
        { fetcher },
      ),
    ).rejects.toThrow('control characters');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('binds the canonical path to the parsed URL rather than the raw string', async () => {
    const fetcher = vi.fn(async () => githubResponse(undefined, { path: 'messages/a b.md' }));
    const locator = makeLocator({
      path: 'messages/a b.md',
      canonical_url: 'https://github.com/Q-org/wei-agent/blob/main/messages/a b.md',
    });
    await resolveQOrgSource(locator, { fetcher });
    expect(fetcher).toHaveBeenCalledWith(
      `https://api.github.com/repos/Q-org/wei-agent/contents/messages/a%20b.md?ref=${sha}`,
      expect.anything(),
    );
  });

  // S2 — percent-encoded traversal that only appears after more than one decode pass.
  it.each([
    ['double-encoded traversal', '%252e%252e/secret.md'],
    ['triple-encoded traversal', '%25252e%25252e/secret.md'],
    ['double-encoded separator', 'messages%252fsecret.md'],
    ['encoded dot-segment plus separator', '%2e%2e%2fsecret.md'],
    ['double-encoded backslash', 'messages%255csecret.md'],
  ])('rejects %s', async (_label, unsafePath) => {
    const fetcher = vi.fn();
    await expect(
      resolveQOrgSource(makeLocator({ path: unsafePath }), { fetcher }),
    ).rejects.toBeInstanceOf(QOrgSourceResolutionError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects nesting beyond the bounded decode depth', async () => {
    const fetcher = vi.fn();
    const deep = '%25252525252541.md';
    await expect(resolveQOrgSource(makeLocator({ path: deep }), { fetcher })).rejects.toThrow(
      'encoding layers',
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  // S3 — a ref must not borrow a SHA identity that differs from the pinned commit.
  it('accepts a ref that is the same full SHA as commit_sha', async () => {
    const fetcher = vi.fn(async () => githubResponse());
    const locator = makeLocator({
      ref: sha,
      canonical_url: `https://github.com/Q-org/wei-agent/blob/${sha}/${path}`,
    });
    await resolveQOrgSource(locator, { fetcher });
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining(`?ref=${sha}`), expect.anything());
  });

  it('rejects a SHA-shaped ref that names a different commit', async () => {
    const fetcher = vi.fn();
    const other = 'b'.repeat(40);
    const locator = makeLocator({
      ref: other,
      canonical_url: `https://github.com/Q-org/wei-agent/blob/${other}/${path}`,
    });
    await expect(resolveQOrgSource(locator, { fetcher })).rejects.toThrow(
      'commit other than commit_sha',
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['main~1', 'main^2', 'main:path', 'main?x', 'main*star', 'ma in'])(
    'rejects a ref with a forbidden Git ref character: %s',
    async (ref) => {
      const fetcher = vi.fn();
      await expect(resolveQOrgSource(makeLocator({ ref }), { fetcher })).rejects.toThrow(
        'ref is invalid',
      );
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
});
