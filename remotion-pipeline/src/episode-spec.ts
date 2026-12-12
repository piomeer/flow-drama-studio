import { z } from 'zod';
import {
  CameraMotionSchema,
  CoverConfigSchema,
  DramaShotSchema,
  EnglishDramaPropsSchema,
} from './drama-schema';

export const text = z.string().trim().min(1);
export const relativeMediaPath = text.refine(
  (value) => value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
    && !/[:\\\x00-\x1f]/.test(value),
  'Use a relative file path with forward slashes and no parent traversal.',
);

export const AssetRegistrySchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  policy: text,
  globalStyle: z.strictObject({
    imageStylePrefix: text,
    imageStyleSuffix: text,
    videoStyleGuard: text,
    forbiddenPromptTerms: z.array(text).min(1),
  }),
  assets: z.record(text, z.strictObject({
    kind: z.enum(['character', 'scene', 'prop', 'style']),
    locked: z.boolean(),
    voiceId: text.optional(),
    referenceImages: z.array(relativeMediaPath).min(1),
    altReferenceImages: z.array(relativeMediaPath).optional(),
    promptAnchor: text,
  })),
});

const mediaStatus = z.enum(['pending', 'generated', 'approved', 'rejected']);
const StoryboardPanelSchema = z.strictObject({
  moment: text,
  framing: text,
  action: text,
  mustAvoid: z.array(text).optional(),
});
const StoryboardSchema = z.strictObject({
  layout: z.enum(['2x1', '3x1', '2x2']),
  panels: z.array(StoryboardPanelSchema).min(2).max(4),
  outputFile: relativeMediaPath.optional(),
});
const StateLedgerEntrySchema = z.strictObject({
  subject: text,
  captureId: text,
  state: text,
  mustAvoid: z.array(text).optional(),
});
const KeyframeSchema = z.strictObject({
  model: z.enum(['nano_banana_3', 'nano_banana_2_1', 'nano_banana_2_lite', 'nano_banana_pro']),
  thinking: z.enum(['low', 'medium', 'high']).optional(),
  resolution: z.enum(['1K', '2K']).optional(),
  prompt: text,
  status: mediaStatus,
  outputFile: relativeMediaPath,
  approvedSha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
});

const CaptureSchema = z.strictObject({
  id: text,
  refAssets: z.array(text).min(1),
  storyboard: StoryboardSchema.optional(),
  keyframe: KeyframeSchema,
  endKeyframe: KeyframeSchema.optional(),
  video: z.strictObject({
    model: z.enum(['veo_3.1', 'veo_3.1_lite', 'omni_1.2_flash']),
    resolution: z.enum(['360p', '720p', '1080p']).optional(),
    durationSec: z.number().int().min(3).max(10).optional(),
    prompt: text,
    status: mediaStatus,
    frameMode: z.enum(['start_only', 'start_end']).default('start_only'),
    spokenLanguage: z.enum(['none', 'en']).default('none'),
    expectedDialogue: text.optional(),
    outputFile: relativeMediaPath,
  }),
});

const timelineFields = DramaShotSchema.omit({ videoSrc: true }).extend({
  cleanVocalsSrc: relativeMediaPath.optional(),
  tts: DramaShotSchema.shape.tts.unwrap().extend({ outputFile: relativeMediaPath }).optional(),
});

const shot = timelineFields.shape;
const camera = CameraMotionSchema.shape;
const PortraitOverrideSchema = z.strictObject({
  trimStartSec: shot.trimStartSec.unwrap().optional(),
  trimEndSec: shot.trimEndSec.optional(),
  playbackRate: shot.playbackRate.unwrap().optional(),
  originalVolume: shot.originalVolume.unwrap().optional(),
  cleanVocals: shot.cleanVocals,
  cleanVocalsSrc: shot.cleanVocalsSrc,
  tts: shot.tts,
  subtitles: shot.subtitles.unwrap().optional(),
  stickers: shot.stickers.unwrap().optional(),
  voiceovers: shot.voiceovers.unwrap().optional(),
  sfx: shot.sfx.unwrap().optional(),
  camera: z.strictObject({
    startScale: camera.startScale.unwrap().optional(),
    endScale: camera.endScale.unwrap().optional(),
    originX: camera.originX.unwrap().optional(),
    originY: camera.originY.unwrap().optional(),
    punchIn: camera.punchIn.unwrap().optional(),
  }).optional(),
});

const TimelineShotSchema = z.strictObject({
  ...timelineFields.shape,
  captureId: text,
  portraitOverride: PortraitOverrideSchema.optional(),
});

const renderSettings = EnglishDramaPropsSchema.pick({ width: true, height: true, layout: true }).extend({
  renderCover: z.boolean().default(true),
  coverFrame: z.number().int().nonnegative().optional(),
  codec: z.enum(['h264', 'h265', 'vp8', 'vp9']).default('h264'),
});

export const EpisodeSpecSchema = z.strictObject({
  ...EnglishDramaPropsSchema.omit({ width: true, height: true, layout: true, cover: true, shots: true }).shape,
  schemaVersion: z.literal('1.0'),
  episodeId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/),
  cover: z.strictObject({ ...CoverConfigSchema.omit({ videoSrc: true }).shape, captureId: text }),
  render: z.strictObject({
    landscape: z.strictObject({ ...renderSettings.shape, layout: z.literal('landscape').default('landscape') }),
    portrait: z.strictObject({ ...renderSettings.shape, layout: z.literal('portrait-framed').default('portrait-framed') }),
  }),
  captures: z.array(CaptureSchema).min(1),
  stateLedger: z.array(StateLedgerEntrySchema).optional(),
  timeline: z.array(TimelineShotSchema).min(1),
});

export type AssetRegistry = z.infer<typeof AssetRegistrySchema>;
export type EpisodeSpec = z.infer<typeof EpisodeSpecSchema>;
export type EpisodeTarget = keyof EpisodeSpec['render'];
