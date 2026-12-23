import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { SkillParseError } from './errors';
import { SkillParser } from './parser';

/**
 * Rewrites the declared `originalSize` (uncompressed-size field) of entries in a
 * ZIP's central directory. Lets a ~200-byte fixture claim a huge decompressed
 * size — the shape of a real zip bomb — without materializing the payload in
 * the test, since the parser must reject on the declaration before inflating.
 */
const declareOriginalSizes = (zipped: Uint8Array, sizes: Record<string, number>): Uint8Array => {
  const bytes = Buffer.from(zipped); // writable copy
  for (let i = 0; i + 46 <= bytes.length;) {
    // Central directory record signature "PK\x01\x02"
    if (bytes.readUInt32LE(i) !== 0x02_01_4b_50) {
      i += 1;
      continue;
    }
    const nameLength = bytes.readUInt16LE(i + 28);
    const extraLength = bytes.readUInt16LE(i + 30);
    const commentLength = bytes.readUInt16LE(i + 32);
    const name = bytes.subarray(i + 46, i + 46 + nameLength).toString();
    const size = sizes[name];
    if (size !== undefined) {
      bytes.writeUInt32LE(size, i + 24);
      const localOffset = bytes.readUInt32LE(i + 42);
      if (bytes.readUInt32LE(localOffset) !== 0x04_03_4b_50) {
        throw new Error(`Invalid local ZIP header for ${name}`);
      }
      bytes.writeUInt32LE(size, localOffset + 22);
    }
    i += 46 + nameLength + extraLength + commentLength;
  }
  return bytes;
};


const zipDirectory = (bytes: Buffer) => {
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65_557); offset--) {
    if (
      bytes.readUInt32LE(offset) === 0x06_05_4b50 &&
      offset + 22 + bytes.readUInt16LE(offset + 20) === bytes.length
    ) {
      return { endRecord: offset, directoryOffset: bytes.readUInt32LE(offset + 16) };
    }
  }
  throw new Error('Missing ZIP end record');
};

const firstCentralEntry = (bytes: Buffer) => {
  const { directoryOffset } = zipDirectory(bytes);
  if (bytes.readUInt32LE(directoryOffset) !== 0x02_01_4b50) {
    throw new Error('Missing ZIP central directory entry');
  }
  return directoryOffset;
};

const addZip64ExtraField = (input: Uint8Array): Buffer => {
  const bytes = Buffer.from(input);
  const central = firstCentralEntry(bytes);
  const nameLength = bytes.readUInt16LE(central + 28);
  const extraLength = bytes.readUInt16LE(central + 30);
  const insertAt = central + 46 + nameLength + extraLength;
  const field = Buffer.from([0x01, 0x00, 0x00, 0x00]);
  const result = Buffer.concat([bytes.subarray(0, insertAt), field, bytes.subarray(insertAt)]);
  result.writeUInt16LE(extraLength + field.length, central + 30);
  const { endRecord } = zipDirectory(result);
  result.writeUInt32LE(result.readUInt32LE(endRecord + 12) + field.length, endRecord + 12);
  return result;
};

// Regression tests for T-29: unzipBuffer used to decompress with no limits, so
// a tiny ZIP could declare huge entries and inflate into gigabytes inside a
// shared serverless process (zip bomb / memory DoS). fflate bounds each
// entry's output buffer by its declared `originalSize`, so the parser must
// reject oversized declarations before inflation starts.
describe('parseZipPackage unzip limits (T-29 regression)', () => {
  const parser = new SkillParser();
  const skillMd = '---\nname: bomb\ndescription: zip bomb\n---\ncontent';

  // Rejection is captured manually instead of `rejects.toThrow`: a resolved
  // ParsedZipSkill holds resource Buffers whose pretty-printed assertion diff
  // would bloat the test worker.
  const captureError = (zipped: Uint8Array) =>
    parser.parseZipPackage(Buffer.from(zipped)).catch((error: unknown) => error);

  it('should reject a single file over the extracted-size limit', async () => {
    const zipped = declareOriginalSizes(
      zipSync({ 'SKILL.md': strToU8(skillMd), 'payload.bin': strToU8('x') }),
      { 'payload.bin': 65 * 1024 * 1024 },
    );

    const error = await captureError(zipped);
    expect(error).toBeInstanceOf(SkillParseError);
    expect((error as Error).message).toMatch(/single-file limit/);
  });

  it('should reject when the cumulative extracted size exceeds the total limit', async () => {
    // Each file is under the single-file limit; together they exceed it.
    const zipped = declareOriginalSizes(
      zipSync({
        'SKILL.md': strToU8(skillMd),
        'a.bin': strToU8('x'),
        'b.bin': strToU8('x'),
        'c.bin': strToU8('x'),
      }),
      {
        'a.bin': 50 * 1024 * 1024,
        'b.bin': 50 * 1024 * 1024,
        'c.bin': 50 * 1024 * 1024,
      },
    );

    const error = await captureError(zipped);
    expect(error).toBeInstanceOf(SkillParseError);
    expect((error as Error).message).toMatch(/total extracted size limit/);
  });

  it(
    'should reject a ZIP with more entries than the file-count limit',
    { timeout: 30_000 },
    async () => {
      // level: 0 stores entries instead of deflating them, keeping this
      // 50k-entry fixture cheap on slow CI workers.
      const files: Record<string, Uint8Array> = { 'SKILL.md': strToU8(skillMd) };
      for (let i = 0; i < 50_000; i += 1) files[`f${i}.txt`] = strToU8('x');
      const zipped = zipSync(files, { level: 0 });

      const error = await captureError(zipped);
      expect(error).toBeInstanceOf(SkillParseError);
      expect((error as Error).message).toMatch(/file-count limit/);
    },
  );

  it('should still accept an entry declared exactly at the single-file limit', async () => {
    const zipped = zipSync(
      { 'SKILL.md': strToU8(skillMd), 'edge.bin': new Uint8Array(64 * 1024 * 1024) },
      { level: 0 },
    );

    const result = await parser.parseZipPackage(Buffer.from(zipped));
    expect(result.manifest.name).toBe('bomb');
    expect(result.resources.has('edge.bin')).toBe(true);
  });

  it('rejects ZIPs that declare a non-zero disk number', async () => {
    const zipped = Buffer.from(zipSync({ 'SKILL.md': strToU8(skillMd) }));
    const { endRecord } = zipDirectory(zipped);
    zipped.writeUInt16LE(1, endRecord + 4);
    const error = await captureError(zipped);
    expect(error).toBeInstanceOf(SkillParseError);
    expect((error as Error).message).toMatch(/multi-disk/);
  });

  it('rejects inconsistent per-disk and total entry counts', async () => {
    const zipped = Buffer.from(zipSync({ 'SKILL.md': strToU8(skillMd) }));
    const { endRecord } = zipDirectory(zipped);
    zipped.writeUInt16LE(0, endRecord + 4);
    zipped.writeUInt16LE(0, endRecord + 6);
    zipped.writeUInt16LE(0, endRecord + 8);
    const error = await captureError(zipped);
    expect(error).toBeInstanceOf(SkillParseError);
    expect((error as Error).message).toMatch(/multi-disk/);
  });

  it('rejects a central-directory entry assigned to another disk', async () => {
    const zipped = Buffer.from(zipSync({ 'SKILL.md': strToU8(skillMd) }));
    zipped.writeUInt16LE(1, firstCentralEntry(zipped) + 34);
    const error = await captureError(zipped);
    expect(error).toBeInstanceOf(SkillParseError);
    expect((error as Error).message).toMatch(/multi-disk/);
  });

  it('rejects ZIP64 compressed-size and local-header-offset sentinels', async () => {
    for (const fieldOffset of [20, 42]) {
      const zipped = Buffer.from(zipSync({ 'SKILL.md': strToU8(skillMd) }));
      zipped.writeUInt32LE(0xffff_ffff, firstCentralEntry(zipped) + fieldOffset);
      const error = await captureError(zipped);
      expect(error).toBeInstanceOf(SkillParseError);
      expect((error as Error).message).toMatch(/ZIP64/);
    }
  });

  it('rejects a ZIP64 extra field even when 32-bit sizes are present', async () => {
    const zipped = addZip64ExtraField(zipSync({ 'SKILL.md': strToU8(skillMd) }));
    const error = await captureError(zipped);
    expect(error).toBeInstanceOf(SkillParseError);
    expect((error as Error).message).toMatch(/ZIP64/);
  });

});
