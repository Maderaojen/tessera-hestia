import path from 'node:path';
import { FileGuardError, isSensitivePath, openFileInsideRoot } from '@maderaojen/fs-guard';
import { PROCESS_IMAGE_MAX_BYTES, type ProcessImage } from '../contract/process.js';
import { isDeniedPath } from '../denied-paths/index.js';
import { openOptions, type OpenTestOptions } from '../files/repo-paths.js';
import { readOmittedData, type OmittedData } from '../providers/jsonl.js';

// A process item's images (capability process_images): what the CLI saw,
// shown in the item's detail. A result's own image (Claude: a tool_result's
// base64 image block) or the file a tool looked at (Codex view_image). The
// file is the one the transcript names, never a path a client sends, and
// may be outside the project: a login can already read anything on the
// host through the CLI. What is served is checked by its bytes, not its
// name or the transcript's word: only PNG, JPEG, GIF and WebP — never SVG,
// a document that can carry script — so a secret named like an image
// isn't sent.

// A result's data may have been left out of the cached transcript
// (providers/jsonl.ts): then where to read it back from.
export type RawProcessImage = { source: 'result'; data: string } | { source: 'result'; omitted: OmittedData } | { source: 'file'; path: string };

export class ProcessImageError extends Error {
  constructor(public readonly code: 'missing' | 'blocked' | 'not_file' | 'unsupported_media' | 'too_large', message: string) {
    super(message);
  }
}

/** The images as a detail lists them. */
export function listProcessImages(raw: readonly RawProcessImage[]): ProcessImage[] | undefined {
  if (raw.length === 0) return undefined;
  return raw.map((image, index) => ({ index, source: image.source, name: image.source === 'file' ? path.basename(image.path) : null }));
}

/** The image type its bytes say, or null for anything else (SVG included). */
export function sniffImage(bytes: Uint8Array): string | null {
  const starts = (...signature: number[]) => signature.every((byte, i) => bytes[i] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

function checked(bytes: Buffer): { type: string; bytes: Buffer } {
  if (bytes.length > PROCESS_IMAGE_MAX_BYTES) throw new ProcessImageError('too_large', 'image over 15 MB');
  const type = sniffImage(bytes);
  if (!type) throw new ProcessImageError('unsupported_media', 'not a PNG, JPEG, GIF or WebP image');
  return { type, bytes };
}

function blocked(target: string): boolean {
  return isSensitivePath(target) || isDeniedPath(target);
}

// fs-guard's refusal in this API's words. The root is / (the file may be
// anywhere), so 'outside' is only the path changing while it was opened.
function openRefusal(error: unknown): ProcessImageError {
  if (error instanceof FileGuardError) {
    if (error.code === 'forbidden' || error.code === 'sensitive') return new ProcessImageError('blocked', 'path may hold secrets');
    if (error.code === 'not_a_file') return new ProcessImageError('not_file', 'not a regular file');
    if (error.code === 'outside') return new ProcessImageError('missing', 'the file changed while it was opened');
  }
  return new ProcessImageError('missing', 'the file is gone');
}

/** One image's bytes and type, or why not. `test`: fs-guard's hooks, for tests only. */
export async function loadProcessImage(image: RawProcessImage, test?: OpenTestOptions): Promise<{ type: string; bytes: Buffer }> {
  if (image.source === 'result') {
    const data = 'omitted' in image ? await readOmittedData(image.omitted) : image.data;
    if (data === null) throw new ProcessImageError('missing', 'the transcript no longer holds the image');
    // Base64 is 4/3 of the bytes: refuse a block too large before decoding it.
    if (data.length > Math.ceil(PROCESS_IMAGE_MAX_BYTES / 3) * 4 + 4) throw new ProcessImageError('too_large', 'image over 15 MB');
    return checked(Buffer.from(data, 'base64'));
  }
  const file = image.path;
  if (!path.isAbsolute(file)) throw new ProcessImageError('missing', 'the transcript names no absolute path');
  if (blocked(file)) throw new ProcessImageError('blocked', 'path may hold secrets');
  // Under / with the denied list: its realpath checked (secrets, denied
  // folders, by identity too), then opened and verified to be that file, a
  // regular one (not a device, FIFO or folder).
  let opened;
  try {
    opened = await openFileInsideRoot('/', path.resolve(file).slice(1), openOptions(test));
  } catch (error) {
    throw openRefusal(error);
  }
  const { handle, stats } = opened;
  try {
    if (stats.size > BigInt(PROCESS_IMAGE_MAX_BYTES)) throw new ProcessImageError('too_large', 'image over 15 MB');
    return checked(await handle.readFile());
  } finally {
    await handle.close();
  }
}
