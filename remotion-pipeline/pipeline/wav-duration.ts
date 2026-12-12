import fs from 'node:fs';

const pcmSubtype = Buffer.from('0100000000001000800000aa00389b71', 'hex');

/** Read RIFF chunk headers and the PCM format without loading audio samples. */
export function readPcmWavDuration(file: string): number | undefined {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return undefined;
  }
  try {
    const header = Buffer.alloc(12);
    if (fs.readSync(fd, header, 0, 12, 0) !== 12
      || header.toString('ascii', 0, 4) !== 'RIFF'
      || header.toString('ascii', 8, 12) !== 'WAVE') return undefined;

    const riffEnd = header.readUInt32LE(4) + 8;
    if (riffEnd > fs.fstatSync(fd).size) return undefined;
    let byteRate: number | undefined;
    let dataBytes: number | undefined;
    for (let offset = 12; offset + 8 <= riffEnd;) {
      if (fs.readSync(fd, header, 0, 8, offset) !== 8) return undefined;
      const type = header.toString('ascii', 0, 4);
      const size = header.readUInt32LE(4);
      const start = offset + 8;
      if (start + size > riffEnd) return undefined;

      if (type === 'fmt ') {
        const format = Buffer.alloc(Math.min(size, 40));
        if (size < 16 || fs.readSync(fd, format, 0, format.length, start) !== format.length) return undefined;
        const tag = format.readUInt16LE(0);
        const extensiblePcm = tag === 0xfffe && size >= 40 && format.readUInt16LE(16) >= 22
          && format.subarray(24, 40).equals(pcmSubtype);
        if (tag !== 1 && !extensiblePcm) return undefined;
        byteRate = format.readUInt32LE(8);
      } else if (type === 'data') {
        dataBytes = size;
      }
      if (byteRate && dataBytes !== undefined) return dataBytes / byteRate;
      offset = start + size + (size % 2);
    }
    return undefined;
  } finally {
    fs.closeSync(fd);
  }
}
