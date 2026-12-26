import { SignatureV4 } from '@smithy/signature-v4';
import { createHash, createHmac } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { check, uuid } from './service.js';

class Sha256 {
  constructor(key) {
    this.hash = key ? createHmac('sha256', key) : createHash('sha256');
  }
  update(bytes) {
    this.hash.update(bytes);
  }
  async digest() {
    return this.hash.digest();
  }
}
export function storage(env) {
  if (!env.S3_BUCKET_URL) return null;
  const endpoint = new URL(env.S3_BUCKET_URL);
  check(
    endpoint.protocol === 'https:' &&
      !endpoint.search &&
      !endpoint.username &&
      env.S3_KEY &&
      env.S3_SECRET &&
      env.S3_REGION,
    'Invalid storage configuration',
    500,
  );
  const signer = new SignatureV4({
    service: 's3',
    region: env.S3_REGION,
    credentials: { accessKeyId: env.S3_KEY, secretAccessKey: env.S3_SECRET },
    sha256: Sha256,
    uriEscapePath: false,
  });
  async function sign(method, key, size) {
    const path = endpoint.pathname.replace(/\/$/, '') + '/' + key;
    const headers = {
      host: endpoint.host,
      'x-amz-content-sha256': 'UNSIGNED-PAYLOAD',
    };
    if (method === 'PUT') {
      check(
        Number.isSafeInteger(size) && size > 0 && size <= 20971520,
        'Invalid upload size',
        400,
      );
      headers['content-length'] = String(size);
    }
    const { query } = await signer.presign(
      {
        method,
        protocol: 'https:',
        hostname: endpoint.hostname,
        path,
        headers,
        query: {},
      },
      { expiresIn: method === 'GET' ? 120 : 300 },
    );
    return endpoint.origin + path + '?' + new URLSearchParams(query);
  }
  return {
    upload: (id, size) => sign('PUT', 'incoming/' + uuid.parse(id), size),
    view: (id, preview, kind) =>
      sign(
        'GET',
        'ready/' +
          uuid.parse(id) +
          (preview ? '.jpg' : kind === 'video' ? '.mp4' : '.jpeg'),
      ),
    async download(id) {
      const key = 'incoming/' + uuid.parse(id);
      const response = await fetch(await sign('GET', key), {
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
      const size = Number(response.headers.get('content-length'));
      check(
        response.ok &&
          size > 0 &&
          size <= 20971520 &&
          !response.headers.has('content-encoding'),
        'Invalid stored object',
        400,
      );
      const data = Buffer.from(await response.arrayBuffer());
      check(data.length === size);
      return data;
    },
    async store(id, dir, kind) {
      for (const ext of ['', '.jpg']) {
        const data = await readFile(dir + id + ext);
        const key =
          'ready/' +
          uuid.parse(id) +
          (ext ? '.jpg' : kind === 'video' ? '.mp4' : '.jpeg');
        const r = await fetch(await sign('PUT', key, data.length), {
          method: 'PUT',
          redirect: 'error',
          body: data,
          headers: {
            'Content-Type':
              ext || kind === 'image' ? 'image/jpeg' : 'video/mp4',
          },
          signal: AbortSignal.timeout(30000),
        });
        check(r.ok, 'Storage transfer failed', 503);
      }
      await Promise.all(['', '.jpg'].map((ext) => rm(dir + id + ext)));
      await fetch(await sign('DELETE', 'incoming/' + id), {
        method: 'DELETE',
        signal: AbortSignal.timeout(10000),
      }).catch(() => {});
    },
  };
}
