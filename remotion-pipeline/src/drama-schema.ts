import { z } from 'zod';

export const SubtitleSegmentSchema = z.object({
  startSec: z.number().nonnegative(),
  endSec: z.number().positive(),
  mode: z.enum(['bilingual', 'whisper', 'banner']).default('bilingual'),
  english: z.string().optional(),
  chinese: z.string().optional(),
});

export const StickerEventSchema = z.object({
  type: z.enum(['question', 'sparkle', 'exclamation']),
  startSec: z.number().nonnegative(),
  endSec: z.number().positive(),
  xPct: z.number().min(0).max(100),
  yPct: z.number().min(0).max(100),
  scale: z.number().positive().default(1),
});

export const CalloutEventSchema = z.object({
  text: z.string().min(1),
  startSec: z.number().nonnegative(),
  endSec: z.number().positive(),
  targetXPct: z.number().min(0).max(100),
  targetYPct: z.number().min(0).max(100),
  labelXPct: z.number().min(0).max(100),
  labelYPct: z.number().min(0).max(100),
  color: z.string().min(1).default('#FF8C1A'),
  textColor: z.string().min(1).default('#FFFFFF'),
  scale: z.number().positive().default(1),
});

export const SfxEventSchema = z.object({
  src: z.string().min(1),
  atSec: z.number().nonnegative().default(0),
  volume: z.number().min(0).max(2).default(0.65),
});

export const VoiceoverEventSchema = z.object({
  src: z.string().min(1),
  atSec: z.number().nonnegative().default(0),
  volume: z.number().min(0).max(2).default(1.0),
  playbackRate: z.number().positive().default(1.0),
});

export const CameraMotionSchema = z.object({
  startScale: z.number().positive().default(1.0),
  endScale: z.number().positive().default(1.0),
  originX: z.number().min(0).max(100).default(50),
  originY: z.number().min(0).max(100).default(50),
  punchIn: z.boolean().default(false),
});

export const TtsClauseSchema = z.object({
  speak: z.string().min(1),
  displayChinese: z.string().optional(),
  displayEnglish: z.string().optional(),
});

export const ShotTtsConfigSchema = z.object({
  voice: z.string().min(1),
  mode: z.enum(['auto', 'zero_shot', 'instruct2']).default('auto'),
  instruct: z.string().optional(),
  seed: z.number().int().default(42),
  gapMs: z.number().int().nonnegative().default(80),
  tempo: z.number().positive().default(1.0),
  volume: z.number().min(0).max(2).default(1.08),
  atSec: z.number().nonnegative().default(0.05),
  outputFile: z.string().min(1),
  autoFitShotRate: z.boolean().default(true),
  subtitleMode: z.enum(['bilingual', 'whisper', 'banner']).default('whisper'),
  clauses: z.array(TtsClauseSchema).min(1),
});

export const DramaShotSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  videoSrc: z.string().min(1),
  trimStartSec: z.number().nonnegative().default(0),
  trimEndSec: z.number().positive(),
  playbackRate: z.number().positive().default(1.0),
  originalVolume: z.number().min(0).max(2).default(1.0),
  cleanVocals: z.boolean().optional(),
  cleanVocalsSrc: z.string().min(1).optional(),
  camera: CameraMotionSchema.optional(),
  tts: ShotTtsConfigSchema.optional(),
  subtitles: z.array(SubtitleSegmentSchema).default([]),
  stickers: z.array(StickerEventSchema).default([]),
  callouts: z.array(CalloutEventSchema).default([]),
  voiceovers: z.array(VoiceoverEventSchema).default([]),
  sfx: z.array(SfxEventSchema).default([]),
});

export const CoverConfigSchema = z.object({
  headline: z.string().min(1),
  subheadline: z.string().optional(),
  badge: z.string().optional(),
  videoSrc: z.string().optional(),
  frameAtSec: z.number().nonnegative().default(1.1),
  scale: z.number().positive().default(1.04),
  originX: z.number().min(0).max(100).default(50),
  originY: z.number().min(0).max(100).default(40),
});

export const BgmDuckingSchema = z.object({
  enabled: z.boolean().default(true),
  duckedRatio: z.number().min(0.05).max(1).default(0.35),
  attackSec: z.number().min(0.02).max(1.5).default(0.22),
  releaseSec: z.number().min(0.02).max(2.0).default(0.32),
});

export const EnglishDramaPropsSchema = z.object({
  episodeTitle: z.string().min(1),
  lessonBadge: z.string().optional(),
  width: z.number().int().positive().default(1920),
  height: z.number().int().positive().default(1080),
  fps: z.number().int().positive().default(24),
  layout: z.enum(['landscape', 'portrait-framed']).default('landscape'),
  vocabFooter: z.array(z.string()).default([]),
  bgmSrc: z.string().optional(),
  bgmVolume: z.number().min(0).max(1).default(0.12),
  bgmDucking: BgmDuckingSchema.optional(),
  cover: CoverConfigSchema.optional(),
  shots: z.array(DramaShotSchema).min(1),
});

export type SubtitleSegment = z.infer<typeof SubtitleSegmentSchema>;
export type StickerEvent = z.infer<typeof StickerEventSchema>;
export type CalloutEvent = z.infer<typeof CalloutEventSchema>;
export type SfxEvent = z.infer<typeof SfxEventSchema>;
export type VoiceoverEvent = z.infer<typeof VoiceoverEventSchema>;
export type CameraMotion = z.infer<typeof CameraMotionSchema>;
export type CoverConfig = z.infer<typeof CoverConfigSchema>;
export type DramaShot = z.infer<typeof DramaShotSchema>;
export type EnglishDramaProps = z.infer<typeof EnglishDramaPropsSchema>;

export interface ComputedDramaSegment {
  shot: DramaShot;
  index: number;
  from: number;
  durationInFrames: number;
  durationSec: number;
}

export function computeDramaTimeline({ fps, shots }: Pick<EnglishDramaProps, 'fps' | 'shots'>) {
  let cursor = 0;

  const segments: ComputedDramaSegment[] = shots.map((shot, index) => {
    const rawSpan = Math.max(0.2, shot.trimEndSec - shot.trimStartSec);
    const effectiveSec = rawSpan / Math.max(0.1, shot.playbackRate);
    const durationInFrames = Math.max(1, Math.round(effectiveSec * fps));
    const seg: ComputedDramaSegment = {
      shot,
      index,
      from: cursor,
      durationInFrames,
      durationSec: durationInFrames / fps,
    };
    cursor += durationInFrames;
    return seg;
  });

  return {
    segments,
    totalDurationInFrames: Math.max(1, cursor),
    totalDurationSec: cursor / fps,
  };
}

export const DEFAULT_ENGLISH_DRAMA_PROPS = EnglishDramaPropsSchema.parse({
  episodeTitle: "外研三上 P20 · What's this?",
  lessonBadge: 'Unit 2 · Start up',
  width: 1920,
  height: 1080,
  fps: 24,
  layout: 'landscape',
  vocabFooter: [
    "What's this? 这是什么？",
    "It's my schoolbag. 这是我的书包。",
  ],
  bgmSrc: 'sfx/bgm_playful.wav',
  bgmVolume: 0.11,
  cover: {
    headline: "What's this?",
    subheadline: '这是什么？｜外研三上 P20',
    badge: 'Unit 2 · Start up',
    videoSrc: 'episodes/sample/shot5.mp4',
    frameAtSec: 1.1,
    scale: 1.04,
    originX: 50,
    originY: 36,
  },
  shots: [
    {
      id: 'shot-1',
      label: "镜 1 · Leo 兴奋发问 What's this?",
      videoSrc: 'episodes/sample/shot1.mp4',
      trimStartSec: 2.2,
      trimEndSec: 4.2,
      playbackRate: 1.0,
      originalVolume: 1.0,
      camera: {
        startScale: 1.12,
        endScale: 1.19,
        originX: 58,
        originY: 42,
        punchIn: true,
      },
      subtitles: [
        {
          startSec: 0.15,
          endSec: 1.95,
          mode: 'bilingual',
          english: "What's this?",
          chinese: '这是什么？',
        },
      ],
      stickers: [],
      voiceovers: [],
      sfx: [{ src: 'sfx/ding.wav', atSec: 0.0, volume: 0.35 }],
    },
    {
      id: 'shot-2',
      label: '镜 2 · 小雨歪头斜眼呆萌发懵',
      videoSrc: 'episodes/sample/shot2.mp4',
      trimStartSec: 0.2,
      trimEndSec: 1.6,
      playbackRate: 1.0,
      originalVolume: 0,
      camera: {
        startScale: 1.0,
        endScale: 1.05,
        originX: 50,
        originY: 42,
        punchIn: false,
      },
      subtitles: [],
      stickers: [
        {
          type: 'question',
          startSec: 0.25,
          endSec: 1.35,
          xPct: 68,
          yPct: 24,
          scale: 1.05,
        },
      ],
      voiceovers: [],
      sfx: [{ src: 'sfx/question.wav', atSec: 0.2, volume: 0.72 }],
    },
    {
      id: 'shot-3',
      label: '镜 3 · 哥哥急冲救场',
      videoSrc: 'episodes/sample/shot3.mp4',
      trimStartSec: 0.0,
      trimEndSec: 1.6,
      playbackRate: 1.3,
      originalVolume: 0.35,
      camera: {
        startScale: 1.02,
        endScale: 1.07,
        originX: 48,
        originY: 48,
        punchIn: true,
      },
      subtitles: [],
      stickers: [],
      voiceovers: [],
      sfx: [{ src: 'sfx/whoosh.wav', atSec: 0.0, volume: 0.75 }],
    },
    {
      id: 'shot-4',
      label: "镜 4 · 哥哥捂嘴耳语教 What's this?",
      videoSrc: 'episodes/sample/shot4.mp4',
      trimStartSec: 0.0,
      trimEndSec: 4.1,
      playbackRate: 1.0,
      originalVolume: 0,
      camera: {
        startScale: 1.0,
        endScale: 1.04,
        originX: 52,
        originY: 44,
        punchIn: false,
      },
      subtitles: [
        {
          startSec: 0.05,
          endSec: 1.15,
          mode: 'whisper',
          chinese: '他问【这是什么？】',
        },
        {
          startSec: 1.15,
          endSec: 2.85,
          mode: 'whisper',
          chinese: '【what\'s this?】就是【这是什么？】',
        },
        {
          startSec: 2.85,
          endSec: 4.05,
          mode: 'whisper',
          chinese: '【this】就是【这】！',
        },
      ],
      stickers: [],
      voiceovers: [
        {
          src: 'episodes/sample/brother_s4.wav',
          atSec: 0.05,
          volume: 1.0,
          playbackRate: 1.0,
        },
      ],
      sfx: [{ src: 'sfx/ding.wav', atSec: 2.85, volume: 0.42 }],
    },
    {
      id: 'shot-5',
      label: "镜 5 · 小雨自信跟读 What's this?",
      videoSrc: 'episodes/sample/shot5.mp4',
      trimStartSec: 0.0,
      trimEndSec: 2.3,
      playbackRate: 1.0,
      originalVolume: 1.0,
      camera: {
        startScale: 1.0,
        endScale: 1.04,
        originX: 46,
        originY: 45,
        punchIn: false,
      },
      subtitles: [
        {
          startSec: 0.1,
          endSec: 2.1,
          mode: 'bilingual',
          english: "What's this?",
          chinese: '这是什么？',
        },
      ],
      stickers: [],
      voiceovers: [],
      sfx: [{ src: 'sfx/ding.wav', atSec: 1.5, volume: 0.3 }],
    },
    {
      id: 'shot-6',
      label: "镜 6 · 哥哥捂嘴教 schoolbag + Leo 偷掀书包",
      videoSrc: 'episodes/sample/shot6.mp4',
      trimStartSec: 0.0,
      trimEndSec: 3.9,
      playbackRate: 0.74,
      originalVolume: 0,
      camera: {
        startScale: 1.0,
        endScale: 1.03,
        originX: 50,
        originY: 48,
        punchIn: false,
      },
      subtitles: [
        {
          startSec: 0.05,
          endSec: 1.75,
          mode: 'whisper',
          chinese: '你就回【It\'s my schoolbag】',
        },
        {
          startSec: 1.75,
          endSec: 2.8,
          mode: 'whisper',
          chinese: '【it\'s】就是【它是】',
        },
        {
          startSec: 2.8,
          endSec: 3.82,
          mode: 'whisper',
          chinese: '【my】就是【我的】',
        },
        {
          startSec: 3.82,
          endSec: 5.25,
          mode: 'whisper',
          chinese: '【schoolbag】就是【书包】！',
        },
      ],
      stickers: [],
      voiceovers: [
        {
          src: 'episodes/sample/brother_s6.wav',
          atSec: 0.05,
          volume: 1.05,
          playbackRate: 1.0,
        },
      ],
      sfx: [
        { src: 'sfx/peek.wav', atSec: 1.8, volume: 0.45 },
        { src: 'sfx/dong.wav', atSec: 3.82, volume: 0.35 },
      ],
    },
    {
      id: 'shot-7',
      label: "镜 7 · 小雨灵光一闪喊出 It's my schoolbag!",
      videoSrc: 'episodes/sample/shot7.mp4',
      trimStartSec: 0.6,
      trimEndSec: 4.4,
      playbackRate: 1.0,
      originalVolume: 1.0,
      camera: {
        startScale: 1.0,
        endScale: 1.05,
        originX: 44,
        originY: 44,
        punchIn: false,
      },
      subtitles: [
        {
          startSec: 1.0,
          endSec: 3.6,
          mode: 'bilingual',
          english: "It's my schoolbag.",
          chinese: '这是我的书包',
        },
      ],
      stickers: [
        {
          type: 'sparkle',
          startSec: 0.35,
          endSec: 1.4,
          xPct: 54,
          yPct: 24,
          scale: 0.95,
        },
      ],
      voiceovers: [],
      sfx: [{ src: 'sfx/sparkle.wav', atSec: 0.35, volume: 0.55 }],
    },
    {
      id: 'shot-8a',
      label: '镜 8A · Leo 惊呼 Whoa!',
      videoSrc: 'episodes/sample/shot8.mp4',
      trimStartSec: 0.0,
      trimEndSec: 1.8,
      playbackRate: 1.0,
      originalVolume: 1.0,
      camera: {
        startScale: 1.1,
        endScale: 1.18,
        originX: 60,
        originY: 42,
        punchIn: true,
      },
      subtitles: [],
      stickers: [
        {
          type: 'exclamation',
          startSec: 0.1,
          endSec: 1.4,
          xPct: 77,
          yPct: 22,
          scale: 1.0,
        },
      ],
      voiceovers: [],
      sfx: [],
    },
    {
      id: 'shot-8b',
      label: '镜 8B · 书包金光掏宝贝（下集悬念钩子）',
      videoSrc: 'episodes/sample/shot8.mp4',
      trimStartSec: 5.2,
      trimEndSec: 7.2,
      playbackRate: 1.0,
      originalVolume: 1.0,
      camera: {
        startScale: 1.0,
        endScale: 1.06,
        originX: 45,
        originY: 56,
        punchIn: false,
      },
      subtitles: [
        {
          startSec: 0.45,
          endSec: 1.95,
          mode: 'banner',
          chinese: '书包里藏了什么宝贝？下集揭晓！',
        },
      ],
      stickers: [],
      voiceovers: [],
      sfx: [{ src: 'sfx/dong.wav', atSec: 1.65, volume: 0.58 }],
    },
  ],
});
