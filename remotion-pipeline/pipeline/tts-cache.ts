import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { DramaShot } from '../src/drama-schema';
import { isFile, readJsonIfAvailable } from './file-io';

export const defaultVoicesPath = fileURLToPath(new URL('../../CosyVoice/voices/voices.json', import.meta.url));
type TtsConfig = NonNullable<DramaShot['tts']>;

export const rawTimingsSchema = z.array(z.object({
  text: z.string(),
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
}).refine(({ startSec, endSec }) => endSec >= startSec));

const ttsMetadataSchema = z.object({
  schemaVersion: z.literal('1.0'),
  inputHash: z.string().regex(/^[a-f0-9]{64}$/),
  voice: z.string(),
  tempo: z.number().positive(),
  finalDurationSec: z.number().nonnegative(),
  rawTimings: rawTimingsSchema,
});

export type TimingSegment = z.infer<typeof rawTimingsSchema>[number];
export type TtsMetadata = z.infer<typeof ttsMetadataSchema>;

function referenceHash(voice: string, voicesPath: string): string | undefined {
  const voices = readJsonIfAvailable(voicesPath);
  if (!Array.isArray(voices)) return undefined;
  const reference = voices.find((entry) => entry?.id === voice)?.reference_wav;
  if (typeof reference !== 'string' || !reference) return undefined;
  try {
    const file = path.resolve(path.dirname(voicesPath), reference);
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return undefined;
  }
}

export function computeTtsInputHash(tts: TtsConfig, voicesPath = defaultVoicesPath): string {
  const { voice, mode, instruct, seed, gapMs, tempo, clauses } = tts;
  return createHash('sha256').update(JSON.stringify({
    voice, mode, instruct: instruct ?? '', seed, gapMs, tempo,
    clauses: clauses.map((clause) => clause.speak),
    referenceWavSha256: referenceHash(voice, voicesPath),
  })).digest('hex');
}

export function ttsMetadataPath(finalWav: string): string {
  return `${finalWav}.tts-meta.json`;
}

export function readCachedTts(finalWav: string, inputHash: string, clauseCount: number): TtsMetadata | undefined {
  const meta = ttsMetadataSchema.safeParse(readJsonIfAvailable(ttsMetadataPath(finalWav)));
  if (meta.success && meta.data.inputHash === inputHash && meta.data.rawTimings.length === clauseCount && isFile(finalWav)) {
    return meta.data;
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function buildSyncedTts(
  shot: Pick<DramaShot, 'trimEndSec' | 'trimStartSec' | 'playbackRate'>,
  tts: TtsConfig,
  meta: TtsMetadata,
) {
  const { atSec, tempo } = tts;
  const audioEndSec = atSec + meta.finalDurationSec;
  const rawVideoSpan = Math.max(0.2, shot.trimEndSec - shot.trimStartSec);
  const playbackRate = tts.autoFitShotRate
    ? round2(Math.min(1.25, Math.max(0.68, rawVideoSpan / (audioEndSec + 0.12))))
    : shot.playbackRate;
  const scaledTimings = meta.rawTimings.map(({ text, startSec, endSec }) => ({
    text, startSec: round2(atSec + startSec / tempo), endSec: round2(atSec + endSec / tempo),
  }));
  const subtitles = tts.clauses.map(({ displayEnglish, displayChinese }, index) => {
    const { startSec, endSec } = scaledTimings[index];
    const paddedEnd = round2(endSec + 0.08);
    return {
      startSec,
      endSec: Math.max(round2(startSec + 0.15), Math.min(scaledTimings[index + 1]?.startSec ?? paddedEnd, paddedEnd)),
      mode: tts.subtitleMode,
      ...(displayEnglish ? { english: displayEnglish } : {}),
      ...(displayChinese ? { chinese: displayChinese } : {}),
    };
  });
  return {
    fields: {
      originalVolume: 0,
      ...(tts.autoFitShotRate ? { playbackRate } : {}),
      voiceovers: [{
        src: path.isAbsolute(tts.outputFile) ? tts.outputFile : tts.outputFile.replace(/\\/g, '/'),
        atSec,
        volume: tts.volume,
        playbackRate: 1,
      }],
      subtitles,
    },
    scaledTimings,
    playbackRate,
    audioEndSec,
    effectiveShotSec: rawVideoSpan / Math.max(0.1, playbackRate),
  };
}
