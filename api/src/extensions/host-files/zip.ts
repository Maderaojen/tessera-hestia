import { crc32, createDeflateRaw } from 'node:zlib';
import { Transform, type Readable, type Writable } from 'node:stream';

// A .zip written as it goes (APPNOTE 6.3): each file deflated, its sizes
// and CRC in a data descriptor after it, the central directory at the end.
// Plain .zip, no ZIP64: the caller keeps it under 4 GiB and 65 535 entries
// (HOST_FILES_LIMITS.archive*). Names are UTF-8 (flag bit 11), with `/`.

export type ZipEntry = {
  /** Inside the archive, with `/`; a folder ends with `/`. */
  name: string;
  modified: Date;
  /** The file's bytes; none for a folder. */
  open?: () => Promise<Readable>;
};

const FLAGS = 0x0008 | 0x0800;

function dosTime(date: Date): { time: number; day: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

// Counts what passes on its way to the deflater: the CRC and the size are
// of exactly the bytes deflated, whoever else reads the source.
class Measure extends Transform {
  crc = 0;
  size = 0;
  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null, data?: Buffer) => void): void {
    this.crc = crc32(chunk, this.crc);
    this.size += chunk.length;
    done(null, chunk);
  }
}

async function put(out: Writable, chunk: Buffer): Promise<void> {
  if (out.destroyed) throw new Error('closed');
  if (!out.write(chunk)) {
    await new Promise<void>((resolve, reject) => {
      const done = (error?: Error) => {
        out.off('drain', done);
        out.off('close', closed);
        if (error) reject(error); else resolve();
      };
      const closed = () => done(new Error('closed'));
      out.once('drain', done);
      out.once('close', closed);
    });
  }
}

/** Writes `entries` to `out` as one .zip; resolves when the last byte is written (`out` is left open). */
export async function writeZip(out: Writable, entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>): Promise<number> {
  const central: Buffer[] = [];
  let offset = 0;
  let count = 0;
  for await (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const folder = !entry.open;
    const { time, day } = dosTime(entry.modified);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAGS, 6);
    local.writeUInt16LE(folder ? 0 : 8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt16LE(name.length, 26);
    await put(out, Buffer.concat([local, name]));
    let crc = 0;
    let size = 0;
    let compressed = 0;
    if (entry.open) {
      const source = await entry.open();
      const measure = new Measure();
      const deflate = createDeflateRaw({ level: 6 });
      source.on('error', (error) => measure.destroy(error));
      measure.on('error', (error) => deflate.destroy(error));
      source.pipe(measure).pipe(deflate);
      for await (const chunk of deflate) {
        compressed += (chunk as Buffer).length;
        await put(out, chunk as Buffer);
      }
      crc = measure.crc;
      size = measure.size;
    }
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc >>> 0, 4);
    descriptor.writeUInt32LE(compressed, 8);
    descriptor.writeUInt32LE(size, 12);
    await put(out, descriptor);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(0x031e, 4); // made by: Unix, 3.0 (keeps the mode below)
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(FLAGS, 8);
    header.writeUInt16LE(folder ? 0 : 8, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(day, 14);
    header.writeUInt32LE(crc >>> 0, 16);
    header.writeUInt32LE(compressed, 20);
    header.writeUInt32LE(size, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(((folder ? 0o40755 : 0o100644) << 16) >>> 0, 38);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);
    offset += local.length + name.length + compressed + descriptor.length;
    count += 1;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  await put(out, Buffer.concat([directory, end]));
  return count;
}
