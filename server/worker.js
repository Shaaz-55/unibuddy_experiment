import { writeFile, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
const run = promisify(execFile);
function check(ok) {
  if (!ok) throw Error('Invalid media');
}
process.once('message', async ({ bytes, path }) => {
  try {
    const video =
      bytes.toString('ascii', 4, 8) === 'ftyp' ||
      bytes.subarray(0, 4).toString('hex') === '1a45dfa3';
    if (video) {
      // Keep untrusted input on stdin. Only the two container demuxers may read it.
      await transcode(bytes, path, 60000);
      check((await stat(path)).size <= 20971520);
      await run(
        'ffmpeg',
        [
          '-nostdin',
          '-loglevel',
          'error',
          '-i',
          path,
          '-frames:v',
          '1',
          '-vf',
          'scale=480:-2',
          path + '.jpg',
        ],
        { timeout: 10000 },
      );
    } else {
      const img = sharp(bytes, {
        limitInputPixels: 24000000,
        failOn: 'warning',
      });
      check(['jpeg', 'png', 'webp'].includes((await img.metadata()).format));
      await writeFile(
        path,
        await img
          .rotate()
          .resize({
            width: 1920,
            height: 1920,
            fit: 'inside',
            withoutEnlargement: true,
          })
          .jpeg()
          .toBuffer(),
        { mode: 0o600 },
      );
      await sharp(path)
        .resize(480)
        .jpeg()
        .toFile(path + '.jpg');
    }
    process.send(video ? 'video' : 'image', () => process.exit(0));
  } catch {
    process.exit(1);
  }
});
function transcode(bytes, path, timeout) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'ffmpeg',
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-protocol_whitelist',
        'pipe',
        '-format_whitelist',
        'mov,matroska,webm',
        '-threads',
        '2',
        '-i',
        'pipe:0',
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-map_metadata',
        '-1',
        '-t',
        '60',
        '-vf',
        "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30",
        '-c:v',
        'libx264',
        '-threads',
        '2',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        path,
      ],
      { timeout, killSignal: 'SIGKILL' },
      (err) => (err ? reject(err) : resolve()),
    );
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}
