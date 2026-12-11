import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addAudioTrackToExportJob,
  finishExportJob,
  startExportJob,
  writeExportFrame,
} from '../export/ffmpegExporter.ts';

const ROOT_DIR = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT ?? 4173);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.ts': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (req.method === 'GET' && url.pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      engine: 'webgl2-ts-ffmpeg',
      milestone: 3,
      features: ['media-import', 'node-graph', 'audio-mixing', 'webgl2-fbo', 'ffmpeg-export', 'android-ndk-bundle'],
    });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/export/start') {
    const raw = await readBody(req);
    const { width, height, fps, durationSec } = JSON.parse(raw.toString('utf8')) as {
      width: number;
      height: number;
      fps: number;
      durationSec?: number;
    };
    const job = await startExportJob(width, height, fps, durationSec ?? 5.0);
    sendJson(res, 200, { jobId: job.id, width: job.width, height: job.height, fps: job.fps });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/export/audio') {
    const jobId = url.searchParams.get('jobId') ?? '';
    const ext = url.searchParams.get('ext') ?? 'wav';
    const raw = await readBody(req);
    await addAudioTrackToExportJob(jobId, raw, ext, {
      inTime: Number(url.searchParams.get('inTime') ?? 0),
      outTime: Number(url.searchParams.get('outTime') ?? 5),
      trimStartSec: Number(url.searchParams.get('trimStart') ?? 0),
      gainLinear: Number(url.searchParams.get('gain') ?? 1),
      pan: Number(url.searchParams.get('pan') ?? 0),
      fadeInSec: Number(url.searchParams.get('fadeIn') ?? 0),
      fadeOutSec: Number(url.searchParams.get('fadeOut') ?? 0),
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/export/frame') {
    const jobId = url.searchParams.get('jobId') ?? '';
    const raw = await readBody(req);
    const frameCount = await writeExportFrame(jobId, raw);
    sendJson(res, 200, { ok: true, frameCount });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/export/finish') {
    const jobId = url.searchParams.get('jobId') ?? '';
    const mp4 = await finishExportJob(jobId);
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Disposition': 'attachment; filename="ae-mobile-comp.mp4"',
      'Content-Length': mp4.byteLength,
    });
    res.end(mp4);
    return true;
  }

  return false;
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
    if (url.pathname.startsWith('/api/')) {
      const handled = await handleApi(req, res, url);
      if (!handled) sendJson(res, 404, { error: 'Not found' });
      return;
    }

    const reqPath = url.pathname === '/' ? '/index.html' : url.pathname;
    const safePath = resolve(ROOT_DIR, '.' + reqPath);
    if (safePath !== ROOT_DIR && !safePath.startsWith(ROOT_DIR + sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const ext = extname(safePath);
    const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
    const content = await readFile(safePath);

    if (ext === '.ts') {
      const stripped = stripTypeScriptTypes(content.toString('utf8'), { mode: 'strip' });
      res.writeHead(200, { 'Content-Type': mime });
      res.end(stripped);
      return;
    }

    res.writeHead(200, { 'Content-Type': mime });
    res.end(content);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    if (!res.headersSent) {
      sendJson(res, 500, { error: message });
    } else {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`AE Mobile Compositor dev server running at http://${HOST}:${PORT}`);
});
