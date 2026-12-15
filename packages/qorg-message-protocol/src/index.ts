import { parseDocument } from 'yaml';
import { z } from 'zod';

export const MAX_CANONICAL_MESSAGE_BYTES = 1_048_576;

const MESSAGE_TYPES = [
  'TASK_REQUEST',
  'REPORT',
  'ACK',
  'REVIEW',
  'DECISION',
  'NOTICE',
  'QUESTION',
  'CORRECTION',
] as const;

const MESSAGE_STATUSES = ['DRAFT', 'STORED'] as const;
const REFERENCE_STATUSES = [
  'READ_AND_VERIFIED',
  'REPORTED_BY_SENDER',
  'NOT_READ',
  'NOT_FOUND',
  'UNRESOLVABLE',
  'EMPTY_CONTENT',
  'VERSION_UNKNOWN',
] as const;

const shaSchema = z.string().regex(/^[a-f0-9]{40}$/i, 'Expected a full 40-character Git SHA');

const sourceSchema = z
  .object({
    repository: z.string().min(1),
    path: z.string().min(1),
    ref: z.string().min(1),
    commit_sha: shaSchema,
    blob_sha: shaSchema,
    canonical_url: z.string().url(),
    reference_status: z.enum(REFERENCE_STATUSES),
  })
  .passthrough();

const forwardedMessageSchema = z
  .object({
    message_id: z.string().min(1),
    from: z.string().min(1),
    to: z.array(z.string().min(1)).min(1),
    authored_at_utc: z.string().datetime(),
    message_type: z.enum(MESSAGE_TYPES),
    subject: z.string().min(1),
    source: sourceSchema,
    forwarding_purpose: z.string().min(1),
    requested_recipient_action: z.string().min(1),
    content_copied: z.literal(false),
  })
  .passthrough();

export const QOrgMessageSchema = z
  .object({
    message_id: z.string().min(1),
    authored_at_utc: z.string().datetime(),
    from: z.string().min(1),
    to: z.array(z.string().min(1)).min(1),
    conversation_id: z.string().min(1),
    task_id: z.string().min(1).nullable(),
    protocol_version: z.string().min(1),
    message_type: z.enum(MESSAGE_TYPES),
    message_status: z.enum(MESSAGE_STATUSES),
    related_messages: z.array(z.string()),
    supersedes: z.string().min(1).nullable(),
    references: z.array(z.record(z.string(), z.unknown())),
    forwarded_message: forwardedMessageSchema.optional(),
  })
  .passthrough();

export type QOrgMessage = z.infer<typeof QOrgMessageSchema>;

export interface ParsedQOrgMessage {
  metadata: QOrgMessage;
  body: string;
  rawFrontmatter: string;
}

export class QOrgMessageValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid Q-org Message: ${issues.join('; ')}`);
    this.name = 'QOrgMessageValidationError';
    this.issues = issues;
  }
}

export interface ParseQOrgMessageOptions {
  /** Require a remotely published canonical record rather than a draft. */
  requireStored?: boolean;
}

/**
 * Find the root-level front-matter terminator without mistaking an indented
 * Markdown separator inside a YAML block scalar for the closing delimiter.
 * YAML block scalar content is indented relative to its header; blank lines
 * remain part of the scalar until a non-blank line exits that indentation.
 */
function findFrontMatterClosingIndex(markdown: string, startIndex: number): number {
  let lineStart = startIndex;
  let scalarParentIndent: number | null = null;
  let scalarContentIndent: number | null = null;

  while (lineStart <= markdown.length) {
    const lineEnd = markdown.indexOf('\n', lineStart);
    if (lineEnd < 0) return -1;
    const line = markdown.slice(lineStart, lineEnd);
    const indent = line.match(/^ */)?.[0].length ?? 0;

    if (scalarParentIndent !== null) {
      if (line.trim().length === 0) {
        lineStart = lineEnd + 1;
        continue;
      }
      if (indent > scalarParentIndent && (scalarContentIndent === null || indent >= scalarContentIndent)) {
        if (scalarContentIndent === null) scalarContentIndent = indent;
        lineStart = lineEnd + 1;
        continue;
      }
      scalarParentIndent = null;
      scalarContentIndent = null;
    }

    if (line === '---') return lineStart - 1;

    const scalarHeader = line.match(/^( *)(?:[^#][^:]*:\s*|-\s*)([>|])([1-9]?)([+-]?)(?:\s+#.*)?\s*$/);
    if (scalarHeader) {
      scalarParentIndent = scalarHeader[1].length;
      scalarContentIndent = scalarHeader[3] ? scalarParentIndent + Number(scalarHeader[3]) : null;
    }

    lineStart = lineEnd + 1;
  }

  return -1;
}

function utf8ByteLengthUpTo(value: string, limit: number): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; index += 1; }
      else bytes += 3;
    } else bytes += 3;
    if (bytes > limit) return bytes;
  }
  return bytes;
}

/**
 * Parse and validate a Q-org canonical Markdown Message.
 *
 * This validates protocol structure only. It does not fetch or verify source
 * commits/blobs, authenticate a sender, deliver notifications, ACK receipt,
 * or grant Task execution authority. See ADR-QORG-001 §§2.3 and 2.6.
 */
export function parseQOrgMessage(
  markdown: string,
  options: ParseQOrgMessageOptions = {},
): ParsedQOrgMessage {
  if (typeof markdown !== 'string') {
    throw new QOrgMessageValidationError(['canonical Message content must be a string']);
  }
  if (utf8ByteLengthUpTo(markdown, MAX_CANONICAL_MESSAGE_BYTES) > MAX_CANONICAL_MESSAGE_BYTES) {
    throw new QOrgMessageValidationError([
      'canonical Message content exceeds the 1,048,576-byte limit',
    ]);
  }
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const opening = normalized.match(/^---\n/);
  if (!opening) {
    throw new QOrgMessageValidationError(['YAML Front Matter must begin at the first line']);
  }

  const closingIndex = findFrontMatterClosingIndex(normalized, opening[0].length);
  if (closingIndex < 0) {
    throw new QOrgMessageValidationError(['YAML Front Matter closing delimiter was not found']);
  }

  const rawFrontmatter = normalized.slice(opening[0].length, closingIndex);
  const body = normalized.slice(closingIndex + '\n---\n'.length);
  const document = parseDocument(rawFrontmatter, { uniqueKeys: true, prettyErrors: false });

  if (document.errors.length > 0) {
    throw new QOrgMessageValidationError(document.errors.map((error) => error.message));
  }

  const validation = QOrgMessageSchema.safeParse(document.toJS());
  if (!validation.success) {
    throw new QOrgMessageValidationError(
      validation.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join('.') : 'frontmatter';
        return `${path}: ${issue.message}`;
      }),
    );
  }

  if (options.requireStored && validation.data.message_status !== 'STORED') {
    throw new QOrgMessageValidationError(['message_status must be STORED for a published canonical Message']);
  }

  if (validation.data.forwarded_message && body.trim().length > 0) {
    throw new QOrgMessageValidationError([
      'A formal reference-forward must be header-only and must not contain a Markdown body',
    ]);
  }

  return {
    metadata: validation.data,
    body,
    rawFrontmatter,
  };
}

export function isQOrgMessageValidationError(error: unknown): error is QOrgMessageValidationError {
  return error instanceof QOrgMessageValidationError;
}

export {
  QOrgSourceResolutionError,
  resolveQOrgSource,
  type GitHubFetch,
  type QOrgSourceLocator,
  type ResolvedQOrgSource,
} from './source-resolver';
