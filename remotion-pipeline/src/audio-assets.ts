import { z } from 'zod';
import { relativeMediaPath, text } from './episode-spec';

const audioAssetIdPattern = /^(?:sfx|bgm)\.[a-z0-9][a-z0-9_-]*$/;

export function isAudioAssetId(src: string): boolean {
  return audioAssetIdPattern.test(src);
}

export const AudioAssetItemSchema = z.strictObject({
  kind: z.enum(['sfx', 'bgm']),
  file: relativeMediaPath,
  label: text,
  tags: z.array(text).default([]),
  license: text,
  sourceName: text,
  sourceUrl: text.optional(),
  attribution: text.optional(),
  durationSec: z.number().positive().optional(),
  lufs: z.number().optional(),
});

export const AudioAssetRegistrySchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  defaults: z.strictObject({
    sfxTargetLufs: z.number().min(-70).max(-5).default(-14),
    bgmTargetLufs: z.number().min(-70).max(-5).default(-20),
    sampleRate: z.number().int().positive().default(44100),
  }).prefault({}),
  assets: z.record(z.string().regex(audioAssetIdPattern), AudioAssetItemSchema),
}).superRefine(({ assets }, ctx) => {
  for (const [id, item] of Object.entries(assets)) {
    if (!id.startsWith(`${item.kind}.`)) {
      ctx.addIssue({ code: 'custom', path: ['assets', id, 'kind'], message: `Asset ${id} must have a kind matching its ID prefix.` });
    }
  }
});

export type AudioAssetRegistry = z.infer<typeof AudioAssetRegistrySchema>;
export type AudioAssetItem = z.infer<typeof AudioAssetItemSchema>;
