import { parseDocument } from 'yaml';
import { z } from 'zod';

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
    authored_at_utc: z.string().datetime({ offset: true }),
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
    authored_at_utc: z.string().datetime({ offset: true }),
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
  .passthrough()
  .superRefine((message, context) => {
    if (message.forwarded_message && message.message_type !== 'NOTICE') {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['message_type'],
        message: 'A reference-forward must use an existing informational message type, normally NOTICE',
      });
    }
  });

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
 * Parse and validate a Q-org canonical Markdown Message.
 *
 * This validates protocol structure only. It does not fetch or verify source
 * commits/blobs, authenticate a sender, deliver notifications, ACK receipt,
 * or grant Task execution authority.
 */
export function parseQOrgMessage(
  markdown: string,
  options: ParseQOrgMessageOptions = {},
): ParsedQOrgMessage {
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const opening = normalized.match(/^---\n/);
  if (!opening) {
    throw new QOrgMessageValidationError(['YAML Front Matter must begin at the first line']);
  }

  const closingIndex = normalized.indexOf('\n---\n', opening[0].length);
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
