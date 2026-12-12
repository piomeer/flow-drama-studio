import { z } from 'zod';

export const SceneSchema = z.object({
  id: z.string().optional(),
  badge: z.string().optional(),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  bullets: z.array(z.string()).default([]),
  highlight: z.string().optional(),
  imageSrc: z.string().optional(),
  durationSec: z.number().positive().default(3),
  accentColor: z.string().optional(),
});

export const DEFAULT_THEME = {
  background: '#0f172a',
  surface: '#1e293b',
  primary: '#38bdf8',
  secondary: '#a78bfa',
  text: '#f8fafc',
  mutedText: '#94a3b8',
};

export const ThemeSchema = z.object({
  background: z.string().default(DEFAULT_THEME.background),
  surface: z.string().default(DEFAULT_THEME.surface),
  primary: z.string().default(DEFAULT_THEME.primary),
  secondary: z.string().default(DEFAULT_THEME.secondary),
  text: z.string().default(DEFAULT_THEME.text),
  mutedText: z.string().default(DEFAULT_THEME.mutedText),
});

export const StoryboardPropsSchema = z.object({
  title: z.string().min(1),
  subtitle: z.string().optional(),
  footer: z.string().optional(),
  width: z.number().int().positive().default(1280),
  height: z.number().int().positive().default(720),
  fps: z.number().int().positive().default(30),
  introDurationSec: z.number().nonnegative().default(1.6),
  outroDurationSec: z.number().nonnegative().default(1.4),
  audioSrc: z.string().optional(),
  theme: ThemeSchema.default(DEFAULT_THEME),
  scenes: z.array(SceneSchema).min(1),
});

export const PipelineJobSchema = z.object({
  jobId: z.string().min(1),
  compositionId: z.string().default('AutoStoryboard'),
  outputFile: z.string().optional(),
  renderCover: z.boolean().optional(),
  coverFrame: z.number().int().nonnegative().optional(),
  codec: z.enum(['h264', 'h265', 'vp8', 'vp9']).optional(),
  props: StoryboardPropsSchema,
});

export const BatchManifestSchema = z.object({
  jobs: z.array(PipelineJobSchema).min(1),
});

export type SceneItem = z.infer<typeof SceneSchema>;
export type ThemeConfig = z.infer<typeof ThemeSchema>;
export type StoryboardProps = z.infer<typeof StoryboardPropsSchema>;
export type PipelineJob = z.infer<typeof PipelineJobSchema>;

export const DEFAULT_STORYBOARD_PROPS: StoryboardProps = {
  title: 'Remotion 自动化视频流水线',
  subtitle: '数据驱动 · 批量渲染 · 可视化预览',
  footer: 'Powered by Remotion Pipeline',
  width: 1280,
  height: 720,
  fps: 30,
  introDurationSec: 1.5,
  outroDurationSec: 1.2,
  theme: {
    background: '#0f172a',
    surface: '#1e293b',
    primary: '#38bdf8',
    secondary: '#a78bfa',
    text: '#f8fafc',
    mutedText: '#94a3b8',
  },
  scenes: [
    {
      id: 'scene-1',
      badge: 'STEP 01',
      title: 'JSON 驱动分镜配置',
      subtitle: '通过标准 Schema 自动校验素材与时长',
      bullets: ['自动计算总帧数与分辨率', '支持横屏 16:9 与竖屏 9:16 切换'],
      highlight: '零手动剪辑，一条命令生成视频',
      durationSec: 2.5,
    },
    {
      id: 'scene-2',
      badge: 'STEP 02',
      title: '单次打包 · 批量并发渲染',
      subtitle: '复用 Webpack Bundle 提升批量生成效率',
      bullets: ['支持本地图片与音频自动暂存', '自动输出 MP4、封面 PNG 与渲染报告'],
      highlight: '适配 AI 文案 / TTS / 课件自动化工作流',
      durationSec: 2.5,
    },
  ],
};

export function computeTimeline(props: StoryboardProps) {
  const fps = props.fps;
  const introFrames = Math.round(props.introDurationSec * fps);
  const outroFrames = Math.round(props.outroDurationSec * fps);

  let cursor = introFrames;
  const sceneSegments = props.scenes.map((scene, index) => {
    const durationInFrames = Math.max(15, Math.round(scene.durationSec * fps));
    const segment = {
      scene,
      index,
      from: cursor,
      durationInFrames,
    };
    cursor += durationInFrames;
    return segment;
  });

  const outroFrom = cursor;
  const totalDurationInFrames = Math.max(1, cursor + outroFrames);

  return {
    introFrames,
    outroFrames,
    outroFrom,
    sceneSegments,
    totalDurationInFrames,
  };
}
