import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const launcher = fileURLToPath(new URL('../scripts/whisper_analyze.ps1', import.meta.url));
const downloadRoot = process.env.WHISPER_DOWNLOAD_ROOT ?? `${process.env.HOME ?? ''}/.cache/whisper`;
const wordSchema = z.object({
  word: z.string(), start: z.number().nonnegative(), end: z.number().nonnegative(), probability: z.number().min(0).max(1),
});
const segmentSchema = z.object({
  start: z.number().nonnegative(), end: z.number().nonnegative(), text: z.string(),
  noSpeechProb: z.number().min(0).max(1), avgLogprob: z.number(),
});
const mediaSchema = z.object({
  durationSec: z.number().positive(), width: z.number().int().positive().nullable(), height: z.number().int().positive().nullable(),
  fps: z.number().positive().nullable(), hasAudio: z.boolean(), transcript: z.string(),
  segments: z.array(segmentSchema), words: z.array(wordSchema),
});
const outputSchema = z.object({
  model: z.string(), device: z.string().nullable(),
  items: z.array(mediaSchema.extend({ captureId: z.string() })),
});

export type MediaAnalysis = z.infer<typeof mediaSchema>;
type WhisperOutput = z.infer<typeof outputSchema>;

function readOutput(file: string): WhisperOutput {
  return outputSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')));
}

export function analyzeWithWhisper(
  generatedDir: string,
  model: string,
  items: { captureId: string; videoPath: string; language?: string }[],
  mockWhisper?: string,
): WhisperOutput {
  if (mockWhisper !== undefined) return readOutput(mockWhisper);
  if (items.length === 0) return { model, device: null, items: [] };
  const workDir = fs.mkdtempSync(path.join(generatedDir, '.whisper-'));
  const manifest = path.join(workDir, 'manifest.json');
  const output = path.join(workDir, 'output.json');
  try {
    fs.writeFileSync(manifest, `${JSON.stringify({ model, download_root: downloadRoot, items }, null, 2)}\n`, 'utf8');
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher, '--manifest', manifest, '--output', output,
    ], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Whisper batch failed (${result.signal ?? `exit code ${result.status}`}).`);
    return readOutput(output);
  } finally {
    fs.rmSync(manifest, { force: true });
    fs.rmSync(output, { force: true });
    fs.rmdirSync(workDir);
  }
}
