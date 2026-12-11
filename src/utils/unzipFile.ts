import { Unzip, UnzipInflate } from 'fflate';

/** ZIP limits keep untrusted archives from exhausting browser memory. */
const MAX_ZIP_FILE_SIZE = 50 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 1_000;
const MAX_EXTRACTED_FILE_SIZE = 100 * 1024 * 1024;
const MAX_EXTRACTED_TOTAL_SIZE = 200 * 1024 * 1024;

const validateEntryPath = (name: string): { normalizedName: string; segments: string[] } => {
  if (
    !name ||
    name.split('').some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  ) {
    throw new Error('Invalid ZIP archive: unsafe entry filename');
  }

  const normalizedName = name.replace(/\\/g, '/');
  const segments = normalizedName.split('/');
  if (
    normalizedName.startsWith('/') ||
    /^[a-z]:/i.test(normalizedName) ||
    segments.includes('..')
  ) {
    throw new Error('ZIP archive contains an unsafe path');
  }

  return { normalizedName, segments };
};

/**
 * Validate central-directory metadata before asking fflate to inflate any
 * entry. This function intentionally rejects ZIP64 and multi-disk archives:
 * archives within our limits do not need either feature.
 */
const validateZipArchive = (bytes: Uint8Array): string[] => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocdOffset = Math.max(0, bytes.length - 22 - 0xffff);
  let eocdOffset = -1;

  for (let offset = bytes.length - 22; offset >= minEocdOffset; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      const commentLength = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLength === bytes.length) {
        eocdOffset = offset;
        break;
      }
    }
  }

  if (eocdOffset < 0) throw new Error('Invalid ZIP archive: end record not found');

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const directoryDisk = view.getUint16(eocdOffset + 6, true);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const directorySize = view.getUint32(eocdOffset + 12, true);
  const directoryOffset = view.getUint32(eocdOffset + 16, true);

  if (diskNumber !== 0 || directoryDisk !== 0 || entriesOnDisk !== entryCount) {
    throw new Error('Unsupported ZIP archive: multi-disk archives are not allowed');
  }
  if (
    entryCount === 0xffff ||
    directorySize === 0xffffffff ||
    directoryOffset === 0xffffffff
  ) {
    throw new Error('Unsupported ZIP archive: ZIP64 archives are not allowed');
  }
  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP archive contains too many entries (maximum ${MAX_ZIP_ENTRIES})`);
  }

  const directoryEnd = directoryOffset + directorySize;
  if (
    !Number.isSafeInteger(directoryEnd) ||
    directoryOffset < 0 ||
    directoryEnd > eocdOffset
  ) {
    throw new Error('Invalid ZIP archive: central directory is out of bounds');
  }

  const names: string[] = [];
  const seenPaths = new Set<string>();
  let totalUncompressedSize = 0;
  let offset = directoryOffset;

  for (let index = 0; index < entryCount; index++) {
    if (offset + 46 > directoryEnd || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: malformed central directory entry');
    }

    const flags = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const diskStart = view.getUint16(offset + 34, true);
    const externalAttributes = view.getUint32(offset + 38, true);
    const entryEnd = offset + 46 + nameLength + extraLength + commentLength;

    if (entryEnd > directoryEnd || diskStart !== 0) {
      throw new Error('Invalid ZIP archive: malformed or split entry');
    }
    if ((flags & 0x0001) !== 0) {
      throw new Error('Unsupported ZIP archive: encrypted entries are not allowed');
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new Error('Unsupported ZIP archive: ZIP64 entries are not allowed');
    }
    if (uncompressedSize > MAX_EXTRACTED_FILE_SIZE) {
      throw new Error('ZIP entry exceeds the maximum extracted file size');
    }

    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
    let name: string;
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    } catch {
      throw new Error('Invalid ZIP archive: entry filename is not valid UTF-8');
    }

    const { normalizedName } = validateEntryPath(name);
    if (seenPaths.has(normalizedName)) {
      throw new Error('ZIP archive contains duplicate entry paths');
    }
    seenPaths.add(normalizedName);

    // Reject Unix symbolic links and special files. Only regular files and
    // directories are meaningful to this browser-side importer.
    const unixFileType = (externalAttributes >>> 16) & 0xf000;
    if (unixFileType !== 0 && unixFileType !== 0x8000 && unixFileType !== 0x4000) {
      throw new Error('ZIP archive contains an unsupported file type');
    }

    totalUncompressedSize += uncompressedSize;
    if (totalUncompressedSize > MAX_EXTRACTED_TOTAL_SIZE) {
      throw new Error('ZIP archive exceeds the maximum total extracted size');
    }

    names.push(name);
    offset = entryEnd;
  }

  if (offset !== directoryEnd) {
    throw new Error('Invalid ZIP archive: central directory size mismatch');
  }

  return names;
};

/**
 * Determines the MIME type based on file extension
 */
const getFileType = (fileName: string): string => {
  const extension = fileName.split('.').pop()?.toLowerCase() || '';

  const mimeTypes: Record<string, string> = {
    bmp: 'image/bmp',
    c: 'text/x-c',
    cpp: 'text/x-c++',
    cs: 'text/x-csharp',
    css: 'text/css',
    csv: 'text/csv',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    gif: 'image/gif',
    go: 'text/x-go',
    html: 'text/html',
    java: 'text/x-java',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    js: 'text/javascript',
    json: 'application/json',
    jsx: 'text/javascript',
    md: 'text/markdown',
    pdf: 'application/pdf',
    php: 'application/x-httpd-php',
    png: 'image/png',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    py: 'text/x-python',
    rb: 'text/x-ruby',
    rs: 'text/x-rust',
    rtf: 'application/rtf',
    sh: 'application/x-sh',
    svg: 'image/svg+xml',
    ts: 'text/typescript',
    tsx: 'text/typescript',
    txt: 'text/plain',
    webp: 'image/webp',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xml: 'application/xml',
  };

  return mimeTypes[extension] || 'application/octet-stream';
};

/**
 * Extracts files from a ZIP archive. Archive metadata is checked before
 * decompression, and extracted files are returned with safe, unique basenames.
 */
export const unzipFile = async (zipFile: File): Promise<File[]> => {
  if (zipFile.size > MAX_ZIP_FILE_SIZE) {
    throw new Error('ZIP archive exceeds the maximum compressed file size');
  }

  const arrayBuffer = await zipFile.arrayBuffer().catch(() => {
    throw new Error('Failed to read ZIP file');
  });
  const uint8Array = new Uint8Array(arrayBuffer);
  const entryNames = validateZipArchive(uint8Array);
  const centralDirectoryNames = new Set(entryNames);

  return new Promise((resolve, reject) => {
    const unzipper = new Unzip();
    unzipper.register(UnzipInflate);

    const extractedFiles: File[] = [];
    const outputNames = new Set<string>();
    let startedEntries = 0;
    let completedEntries = 0;
    let actualTotalSize = 0;
    let failure: Error | undefined;

    const fail = (error: unknown, file?: { terminate: () => void }) => {
      if (failure) return;
      failure = error instanceof Error ? error : new Error('Failed to extract ZIP archive');
      file?.terminate();
    };

    unzipper.onfile = (file) => {
      startedEntries++;
      try {
        // Validate the local-header name too: it is the name fflate actually
        // exposes while streaming and need not match the central directory.
        const { normalizedName, segments } = validateEntryPath(file.name);
        if (!centralDirectoryNames.has(file.name)) {
          throw new Error('Invalid ZIP archive: local and central entry names differ');
        }

        const fileName = segments.at(-1) || '';
        const isDirectory = normalizedName.endsWith('/');
        const isFiltered =
          isDirectory ||
          segments.some((segment) => segment.startsWith('.')) ||
          segments.includes('__MACOSX');

        if (file.originalSize !== undefined && file.originalSize > MAX_EXTRACTED_FILE_SIZE) {
          throw new Error('ZIP entry exceeds the maximum extracted file size');
        }

        let fileSize = 0;
        const chunks: Uint8Array[] = [];

        file.ondata = (error, data, final) => {
          if (failure) return;
          if (error) {
            fail(error, file);
            return;
          }

          fileSize += data.length;
          actualTotalSize += data.length;
          if (fileSize > MAX_EXTRACTED_FILE_SIZE) {
            fail(new Error('ZIP entry exceeds the maximum extracted file size'), file);
            return;
          }
          if (actualTotalSize > MAX_EXTRACTED_TOTAL_SIZE) {
            fail(new Error('ZIP archive exceeds the maximum total extracted size'), file);
            return;
          }

          if (!isFiltered && data.length > 0) chunks.push(data);

          if (final) {
            completedEntries++;
            if (!isFiltered) {
              if (!fileName || fileName === '.' || fileName === '..') {
                fail(new Error('ZIP archive contains an invalid filename'), file);
                return;
              }

              const outputNameKey = fileName.toLocaleLowerCase('en-US');
              if (outputNames.has(outputNameKey)) {
                fail(new Error('ZIP archive contains duplicate output filename: ' + fileName), file);
                return;
              }
              outputNames.add(outputNameKey);
              const mimeType = getFileType(fileName);
              extractedFiles.push(new File([new Blob(chunks, { type: mimeType })], fileName, {
                type: mimeType,
              }));
            }
          }
        };

        file.start();
      } catch (error) {
        fail(error, file);
      }
    };

    try {
      unzipper.push(uint8Array, true);
    } catch (error) {
      fail(error);
    }

    if (failure) {
      reject(failure);
      return;
    }
    if (startedEntries !== entryNames.length || completedEntries !== startedEntries) {
      reject(new Error('Invalid ZIP archive: entry count does not match its directory'));
      return;
    }

    resolve(extractedFiles);
  });
};
