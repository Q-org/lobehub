import { describe, expect, it } from 'vitest';

import {
  isQOrgMessageValidationError,
  MAX_CANONICAL_MESSAGE_BYTES,
  parseQOrgMessage,
} from './index';

const sha = 'a'.repeat(40);

const normalMessage = `---
message_id: "L4-MSG-20261208-001"
authored_at_utc: "2026-12-08T03:00:00Z"
from: "L4-Executor"
to:
  - "GPT-Assistant"
conversation_id: "qorg-integration"
task_id: null
protocol_version: "1.0"
message_type: "REPORT"
message_status: "STORED"
related_messages: []
supersedes: null
references: []
---

Report body.
`;

const forwardedMessage = `---
message_id: "GPT-Assistant-MSG-20261208-001"
authored_at_utc: "2026-12-08T03:00:00Z"
from: "GPT-Assistant"
to:
  - "L4-Executor"
conversation_id: "qorg-integration"
task_id: null
protocol_version: "1.0"
message_type: "NOTICE"
message_status: "STORED"
related_messages: []
supersedes: null
references: []
forwarded_message:
  message_id: "GPT-Assistant-MSG-20261207-021"
  from: "GPT-Assistant"
  to:
    - "Q-org/wei-agent"
  authored_at_utc: "2026-12-07T09:18:24Z"
  message_type: "DECISION"
  subject: "Header-only forwarding rule"
  source:
    repository: "Q-org/wei-agent"
    path: "messages/GPT-Assistant/outbox/GPT-Assistant-MSG-20261207-021-header-only-forwarding-rule.md"
    ref: "main"
    commit_sha: "${sha}"
    blob_sha: "${sha}"
    canonical_url: "https://github.com/Q-org/wei-agent/blob/main/messages/GPT-Assistant/outbox/GPT-Assistant-MSG-20261207-021-header-only-forwarding-rule.md"
    reference_status: "READ_AND_VERIFIED"
  forwarding_purpose: "Notify recipient of the rule"
  requested_recipient_action: "Read the source message"
  content_copied: false
---
`;

describe('parseQOrgMessage', () => {
  it('parses a normal canonical Message and keeps its Markdown body separate', () => {
    const parsed = parseQOrgMessage(normalMessage, { requireStored: true });

    expect(parsed.metadata.message_id).toBe('L4-MSG-20261208-001');
    expect(parsed.body.trim()).toBe('Report body.');
  });

  it('parses a header-only formal reference-forward', () => {
    const parsed = parseQOrgMessage(forwardedMessage, { requireStored: true });

    expect(parsed.metadata.forwarded_message?.content_copied).toBe(false);
    expect(parsed.body).toBe('');
  });

  it('accepts a protocol-compliant reference-forward body containing only routing evidence', () => {
    const routingEvidence = [
      '',
      'Routing evidence (not copied source content):',
      '- path: messages/L4-Executor/outbox/example.md',
      '- commit: ' + sha,
      '- blob: ' + sha,
      '',
    ].join('\n');
    const parsed = parseQOrgMessage(forwardedMessage + routingEvidence, { requireStored: true });

    expect(parsed.metadata.forwarded_message?.content_copied).toBe(false);
    expect(parsed.body).toContain('path: messages/L4-Executor/outbox/example.md');
    expect(parsed.body).toContain('commit: ' + sha);
    expect(parsed.body).toContain('blob: ' + sha);
  });

  it('does not treat an indented Markdown separator inside a YAML block scalar as the front-matter terminator', () => {
    const withBlockScalar = normalMessage.replace(
      'references: []',
      'references: []\nsummary: |\n  First paragraph\n  ---\n  Still part of the summary',
    );
    const parsed = parseQOrgMessage(withBlockScalar, { requireStored: true });

    expect(parsed.rawFrontmatter).toContain('  ---');
    expect(parsed.rawFrontmatter).toContain('Still part of the summary');
    expect(parsed.body.trim()).toBe('Report body.');
  });

  it('recognizes YAML block scalar indentation and chomping indicators in either valid order', () => {
    for (const indicator of ['|-2', '|2-']) {
      const withBlockScalar = normalMessage.replace(
        'references: []',
        `references: []\\nsummary: ${indicator}\\n  First paragraph\\n  ---\\n  Still part of the summary`,
      );
      const parsed = parseQOrgMessage(withBlockScalar, { requireStored: true });

      expect(parsed.rawFrontmatter).toContain('  ---');
      expect(parsed.rawFrontmatter).toContain('Still part of the summary');
      expect(parsed.body.trim()).toBe('Report body.');
    }
  });

  it('preserves Markdown separators in the body after the root-level front-matter terminator', () => {
    const withBodyRule = normalMessage + '\n---\n\nSecond section.\n';
    const parsed = parseQOrgMessage(withBodyRule, { requireStored: true });

    expect(parsed.body).toContain('---');
    expect(parsed.body).toContain('Second section.');
  });

  it('rejects unknown message types', () => {
    const invalid = normalMessage.replace('message_type: "REPORT"', 'message_type: "FORWARD"');

    expect(() => parseQOrgMessage(invalid)).toThrow('message_type');
  });

  it('rejects duplicate YAML keys', () => {
    const invalid = normalMessage.replace('message_status: "STORED"', 'message_status: "STORED"\nmessage_status: "DRAFT"');

    expect(() => parseQOrgMessage(invalid)).toThrow();
  });

  it('can require STORED for published canonical records', () => {
    const draft = normalMessage.replace('message_status: "STORED"', 'message_status: "DRAFT"');

    expect(() => parseQOrgMessage(draft, { requireStored: true })).toThrow('must be STORED');
  });

  it('exposes a typed validation error', () => {
    try {
      parseQOrgMessage('not a message');
    } catch (error) {
      expect(isQOrgMessageValidationError(error)).toBe(true);
    }
  });

  it('rejects empty input and missing front matter', () => {
    expect(() => parseQOrgMessage('')).toThrow('Front Matter');
    expect(() => parseQOrgMessage('plain text')).toThrow('Front Matter');
  });

  it('rejects malformed YAML with a typed validation error', () => {
    const invalid = normalMessage.replace('message_id: "L4-MSG-20261208-001"', 'message_id: [unterminated');
    expect(() => parseQOrgMessage(invalid)).toThrow('Invalid Q-org Message');
  });

  it('enforces the 1 MiB UTF-8 byte limit below, at and above the boundary', () => {
    const prefixBytes = new TextEncoder().encode(normalMessage).byteLength;
    const exact = normalMessage + 'x'.repeat(MAX_CANONICAL_MESSAGE_BYTES - prefixBytes);
    expect(new TextEncoder().encode(exact).byteLength).toBe(MAX_CANONICAL_MESSAGE_BYTES);
    expect(() => parseQOrgMessage(normalMessage)).not.toThrow();
    expect(() => parseQOrgMessage(exact)).not.toThrow();
    expect(() => parseQOrgMessage(exact + 'x')).toThrow('1,048,576-byte limit');
    expect(() => parseQOrgMessage(normalMessage + '界'.repeat(MAX_CANONICAL_MESSAGE_BYTES))).toThrow(
      '1,048,576-byte limit',
    );
  });

});
