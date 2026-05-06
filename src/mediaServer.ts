import * as http from 'http';
import { randomUUID } from 'crypto';

interface StoredImage {
  buffer: Buffer;
  mimeType: string;
  expiresAt: number;
  timer: NodeJS.Timeout;
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_TTL_MS = 30 * 60 * 1000;

export class LocalMediaServer {
  private server?: http.Server;
  private port?: number;
  private readonly images = new Map<string, StoredImage>();

  async addDataUrl(dataUrl: string, mimeType?: string): Promise<string> {
    const parsed = parseDataUrl(dataUrl);
    if (parsed.buffer.byteLength > MAX_IMAGE_BYTES) {
      throw new Error('Pasted image is larger than the 20 MB local bridge limit');
    }

    await this.ensureStarted();

    const id = randomUUID();
    const ttl = DEFAULT_TTL_MS;
    const timer = setTimeout(() => this.delete(id), ttl);
    timer.unref?.();
    this.images.set(id, {
      buffer: parsed.buffer,
      mimeType: mimeType || parsed.mimeType,
      expiresAt: Date.now() + ttl,
      timer,
    });

    return `http://127.0.0.1:${this.port}/images/${id}`;
  }

  delete(id: string): void {
    const image = this.images.get(id);
    if (!image) return;
    clearTimeout(image.timer);
    this.images.delete(id);
  }

  dispose(): void {
    for (const id of this.images.keys()) {
      this.delete(id);
    }
    this.server?.close();
    this.server = undefined;
    this.port = undefined;
  }

  private async ensureStarted(): Promise<void> {
    if (this.server && this.port) return;

    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      const server = this.server!;
      const onError = (err: Error): void => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        server.off('error', onError);
        const address = server.address();
        if (!address || typeof address === 'string') {
          reject(new Error('Local media server did not return a TCP port'));
          return;
        }
        this.port = address.port;
        resolve();
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, '127.0.0.1');
      server.unref?.();
    });
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const match = /^\/images\/([0-9a-f-]{36})$/i.exec(url.pathname);
    if (!match) {
      res.writeHead(404).end();
      return;
    }

    const image = this.images.get(match[1]);
    if (!image || image.expiresAt < Date.now()) {
      this.delete(match[1]);
      res.writeHead(404).end();
      return;
    }

    res.writeHead(200, {
      'Content-Type': image.mimeType,
      'Content-Length': image.buffer.byteLength,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(image.buffer);
  }
}

function parseDataUrl(dataUrl: string): { buffer: Buffer; mimeType: string } {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) {
    throw new Error('Image payload must be a data URL');
  }

  const mimeType = match[1];
  const isBase64 = Boolean(match[2]);
  const data = match[3];
  const buffer = isBase64
    ? Buffer.from(data, 'base64')
    : Buffer.from(decodeURIComponent(data), 'utf8');
  return { buffer, mimeType };
}
