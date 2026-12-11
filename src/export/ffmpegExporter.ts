import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAudioFilterComplex, type AudioTrackExportSpec } from '../engine/audioMixer.ts';

export interface ExportJob {
  id: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  tempDir: string;
  outPath: string;
  audioTracks: AudioTrackExportSpec[];
  proc: ChildProcessWithoutNullStreams | null;
  stderrLogs: string[];
  frameCount: number;
}

const jobs = new Map<string, ExportJob>();

export async function startExportJob(
  width: number,
  height: number,
  fps: number,
  durationSec = 5.0
): Promise<ExportJob> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 64 || height < 64 || width > 3840 || height > 3840) {
    throw new Error(`Invalid export dimensions: ${width}x${height}`);
  }
  if (!Number.isFinite(fps) || fps < 1 || fps > 120) {
    throw new Error(`Invalid fps: ${fps}`);
  }

  const evenW = width % 2 === 0 ? width : width - 1;
  const evenH = height % 2 === 0 ? height : height - 1;

  const tempDir = await mkdtemp(join(tmpdir(), 'ae-comp-export-'));
  const outPath = join(tempDir, 'render.mp4');
  const id = randomUUID();

  const job: ExportJob = {
    id,
    width: evenW,
    height: evenH,
    fps,
    durationSec,
    tempDir,
    outPath,
    audioTracks: [],
    proc: null,
    stderrLogs: [],
    frameCount: 0,
  };
  jobs.set(id, job);
  return job;
}

export async function addAudioTrackToExportJob(
  jobId: string,
  audioBytes: Buffer,
  ext: string,
  spec: Omit<AudioTrackExportSpec, 'filePath'>
): Promise<void> {
  const job = jobs.get(jobId);
  if (!job) throw new Error(`Unknown export job: ${jobId}`);
  if (job.proc) throw new Error('Audio tracks must be uploaded before writing video frames');

  const safeExt = ext.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'wav';
  const filePath = join(job.tempDir, `audio_${job.audioTracks.length}.${safeExt}`);
  await writeFile(filePath, audioBytes);

  job.audioTracks.push({
    filePath,
    ...spec,
  });
}

function ensureFfmpegSpawned(job: ExportJob): ChildProcessWithoutNullStreams {
  if (job.proc) return job.proc;

  const args: string[] = [
    '-y',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    '-s', `${job.width}x${job.height}`,
    '-r', String(job.fps),
    '-i', 'pipe:0',
  ];

  for (const track of job.audioTracks) {
    args.push('-i', track.filePath);
  }

  if (job.audioTracks.length > 0) {
    const filterComplex = buildAudioFilterComplex(job.audioTracks, job.durationSec);
    args.push(
      '-filter_complex', filterComplex,
      '-map', '0:v',
      '-map', '[aout]',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'veryfast',
      '-crf', '18',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-shortest',
      '-movflags', '+faststart',
      job.outPath
    );
  } else {
    args.push(
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'veryfast',
      '-crf', '18',
      '-movflags', '+faststart',
      job.outPath
    );
  }

  const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] });
  proc.stderr.on('data', (chunk: Buffer) => {
    if (job.stderrLogs.length < 60) {
      job.stderrLogs.push(chunk.toString('utf8'));
    }
  });
  job.proc = proc;
  return proc;
}

export async function writeExportFrame(jobId: string, rgbaBytes: Buffer): Promise<number> {
  const job = jobs.get(jobId);
  if (!job) {
    throw new Error(`Unknown export job: ${jobId}`);
  }
  const expectedBytes = job.width * job.height * 4;
  if (rgbaBytes.byteLength !== expectedBytes) {
    throw new Error(`Frame byte mismatch: got ${rgbaBytes.byteLength}, expected ${expectedBytes}`);
  }

  const proc = ensureFfmpegSpawned(job);
  await new Promise<void>((resolve, reject) => {
    const ok = proc.stdin.write(rgbaBytes, (err) => {
      if (err) reject(err);
      else resolve();
    });
    if (!ok) {
      proc.stdin.once('drain', resolve);
    }
  });

  job.frameCount += 1;
  return job.frameCount;
}

export async function finishExportJob(jobId: string): Promise<Buffer> {
  const job = jobs.get(jobId);
  if (!job) {
    throw new Error(`Unknown export job: ${jobId}`);
  }

  const proc = ensureFfmpegSpawned(job);
  try {
    await new Promise<void>((resolve, reject) => {
      proc.once('error', reject);
      proc.once('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}: ${job.stderrLogs.join('')}`));
      });
      proc.stdin.end();
    });

    return await readFile(job.outPath);
  } finally {
    jobs.delete(jobId);
    await rm(job.tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
