import React, { useMemo } from 'react';
import {
  AbsoluteFill,
  Audio,
  OffthreadVideo,
  Sequence,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { BilingualSubtitle } from '../components/BilingualSubtitle';
import { CartoonSticker } from '../components/CartoonSticker';
import { ColorCallout } from '../components/ColorCallout';
import { computeBgmDuckingMultiplier, extractSpeechIntervals } from '../audio-ducking';
import {
  BgmDuckingSchema,
  computeDramaTimeline,
  type DramaShot,
  type EnglishDramaProps,
} from '../drama-schema';

const UI_FONT =
  '"Microsoft YaHei", "PingFang SC", "Segoe UI", system-ui, sans-serif';
const defaultBgmDucking = BgmDuckingSchema.parse({});

function resolveAsset(src: string): string {
  if (
    src.startsWith('http://') ||
    src.startsWith('https://') ||
    src.startsWith('data:')
  ) {
    return src;
  }
  return staticFile(src.replace(/^\/+/, ''));
}

const DramaShotView: React.FC<{
  shot: DramaShot;
  durationInFrames: number;
  compactOverlays: boolean;
}> = ({ shot, durationInFrames, compactOverlays }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const cam = shot.camera;
  const startScale = cam?.startScale ?? 1.0;
  const endScale = cam?.endScale ?? 1.0;
  const originX = cam?.originX ?? 50;
  const originY = cam?.originY ?? 50;

  const linearScale = interpolate(
    frame,
    [0, Math.max(1, durationInFrames - 1)],
    [startScale, endScale],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  const punchDelta = cam?.punchIn
    ? interpolate(
        spring({
          frame,
          fps,
          config: { damping: 14, stiffness: 200, mass: 0.7 },
        }),
        [0, 1],
        [0.06, 0],
      )
    : 0;

  const activeScale = linearScale + punchDelta;
  const startFrom = Math.round(shot.trimStartSec * fps);
  const endAt = Math.round(shot.trimEndSec * fps);
  const useCleanVocals = Boolean(shot.cleanVocals && shot.cleanVocalsSrc && shot.originalVolume > 0);

  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: '#120e0a' }}>
      <AbsoluteFill
        style={{
          transform: `scale(${activeScale})`,
          transformOrigin: `${originX}% ${originY}%`,
        }}
      >
        <OffthreadVideo
          src={resolveAsset(shot.videoSrc)}
          startFrom={startFrom}
          endAt={endAt}
          playbackRate={shot.playbackRate}
          volume={useCleanVocals ? 0 : shot.originalVolume}
          muted={shot.originalVolume <= 0 || useCleanVocals}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
        />
      </AbsoluteFill>

      {useCleanVocals && (
        <Audio
          src={resolveAsset(shot.cleanVocalsSrc!)}
          startFrom={startFrom}
          endAt={endAt}
          playbackRate={shot.playbackRate}
          volume={shot.originalVolume}
        />
      )}

      {/* Subtle bottom vignette so subtitles pop clearly against sunny ground */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: '32%',
          background:
            'linear-gradient(to top, rgba(16, 11, 6, 0.52) 0%, rgba(16, 11, 6, 0.0) 100%)',
          pointerEvents: 'none',
        }}
      />

      {/* Voiceovers (e.g. Brother's Chinese whisper tracks) */}
      {shot.voiceovers.map((vo, idx) => {
        const voFrom = Math.round(vo.atSec * fps);
        return (
          <Sequence
            key={`${shot.id}-vo-${idx}`}
            from={voFrom}
            durationInFrames={Math.max(1, durationInFrames - voFrom)}
            name={`VO ${idx + 1}`}
          >
            <Audio
              src={resolveAsset(vo.src)}
              volume={vo.volume}
              playbackRate={vo.playbackRate}
            />
          </Sequence>
        );
      })}

      {/* Cartoon SFX */}
      {shot.sfx.map((fx, idx) => {
        const fxFrom = Math.round(fx.atSec * fps);
        if (fxFrom >= durationInFrames) return null;
        return (
          <Sequence
            key={`${shot.id}-sfx-${idx}`}
            from={fxFrom}
            durationInFrames={Math.max(1, durationInFrames - fxFrom)}
            name={`SFX ${idx + 1}`}
          >
            <Audio src={resolveAsset(fx.src)} volume={fx.volume} />
          </Sequence>
        );
      })}

      {/* Animated cartoon stickers */}
      {shot.stickers.map((st, idx) => {
        const stFrom = Math.round(st.startSec * fps);
        const stDur = Math.max(1, Math.round((st.endSec - st.startSec) * fps));
        return (
          <Sequence
            key={`${shot.id}-st-${idx}`}
            from={stFrom}
            durationInFrames={stDur}
            name={`Sticker ${st.type}`}
          >
            <CartoonSticker
              sticker={st}
              durationInFrames={stDur}
              compact={compactOverlays}
            />
          </Sequence>
        );
      })}

      {shot.callouts?.map((callout, idx) => (
        <ColorCallout
          key={`${shot.id}-callout-${idx}`}
          callout={callout}
          stageWidth={compactOverlays ? 848 : undefined}
        />
      ))}

      {/* Bilingual & whisper highlight subtitles */}
      {shot.subtitles.map((sub, idx) => {
        const subFrom = Math.round(sub.startSec * fps);
        const subDur = Math.max(
          1,
          Math.round((sub.endSec - sub.startSec) * fps),
        );
        return (
          <Sequence
            key={`${shot.id}-sub-${idx}`}
            from={subFrom}
            durationInFrames={subDur}
            name={`Sub ${idx + 1}`}
          >
            <BilingualSubtitle
              segment={sub}
              durationInFrames={subDur}
              compact={compactOverlays}
            />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};

export const EnglishDrama: React.FC<EnglishDramaProps> = (props) => {
  const { fps } = useVideoConfig();
  const { shots, fps: timelineFps } = props;
  const { segments, totalDurationInFrames } = useMemo(
    () => computeDramaTimeline({ fps: timelineFps, shots }),
    [timelineFps, shots],
  );
  const speechIntervals = useMemo(() => extractSpeechIntervals(segments, fps), [segments, fps]);
  const duckingConfig = props.bgmDucking ?? defaultBgmDucking;
  const isPortraitFramed = props.layout === 'portrait-framed';

  const stageContent = (
    <AbsoluteFill>
      {segments.map((seg) => (
        <Sequence
          key={seg.shot.id}
          from={seg.from}
          durationInFrames={seg.durationInFrames}
          name={seg.shot.label}
        >
          <DramaShotView
            shot={seg.shot}
            durationInFrames={seg.durationInFrames}
            compactOverlays={isPortraitFramed}
          />
        </Sequence>
      ))}
    </AbsoluteFill>
  );

  const bgmLayer = props.bgmSrc ? (
    <Audio
      src={resolveAsset(props.bgmSrc)}
      loop
      loopVolumeCurveBehavior="extend"
      volume={(f) => {
        const fadeIn = interpolate(f, [0, Math.round(fps * 0.4)], [0, 1], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        });
        const fadeOut = interpolate(
          f,
          [
            Math.max(0, totalDurationInFrames - Math.round(fps * 0.6)),
            totalDurationInFrames,
          ],
          [1, 0],
          { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
        );
        const ducking = computeBgmDuckingMultiplier(f, fps, speechIntervals, duckingConfig);
        return props.bgmVolume * fadeIn * fadeOut * ducking;
      }}
    />
  ) : null;

  if (!isPortraitFramed) {
    return (
      <AbsoluteFill style={{ backgroundColor: '#120e0a' }}>
        {stageContent}
        {bgmLayer}
      </AbsoluteFill>
    );
  }

  // 9:16 Portrait framed layout: Douyin safe-zone header + 16:9 anime cinema frame + bottom vocab cards
  const rawBadge = (props.lessonBadge || '').trim();
  const hasTextbookInTitle = props.episodeTitle.includes('外研三上');
  const displayBadge = rawBadge
    ? !rawBadge.includes('外研') && hasTextbookInTitle
      ? `外研三上 · ${rawBadge}`
      : rawBadge
    : hasTextbookInTitle
      ? '外研三上'
      : '';
  const badgeHasGradeOrUnit = /外研|Unit\s*\d+/i.test(displayBadge);
  const strippedTitle = badgeHasGradeOrUnit
    ? props.episodeTitle
        .replace(/^外研三上(?:\s*(?:Unit\s*\d+|P\d+))*\s*[·｜|]\s*/i, '')
        .trim()
    : props.episodeTitle.trim();
  const displayTitle = strippedTitle || props.episodeTitle;
  const titleFontSize = displayTitle.length > 20 ? 40 : 44;

  return (
    <AbsoluteFill
      style={{
        background:
          'radial-gradient(ellipse 85% 34% at 50% 39%, rgba(255, 210, 90, 0.15) 0%, rgba(255, 183, 3, 0.04) 50%, rgba(24, 16, 10, 0) 78%), linear-gradient(180deg, #2b1d12 0%, #18100a 45%, #231810 100%)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-start',
        alignItems: 'center',
        paddingTop: 180,
        paddingBottom: 340,
        boxSizing: 'border-box',
        fontFamily: UI_FONT,
      }}
    >
      {/* Top Header Zone */}
      <div
        style={{
          width: 848,
          marginBottom: 24,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 14,
          textAlign: 'center',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            color: '#FFF4D2',
            fontSize: 24,
            fontWeight: 800,
            letterSpacing: 2,
            textShadow: '0 4px 12px rgba(0, 0, 0, 0.5)',
          }}
        >
          ✨ 小雨英语剧场 · 同步情景动画 ✨
        </div>

        {displayBadge ? (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 26px',
              borderRadius: 999,
              background: 'linear-gradient(135deg, #FFD83B 0%, #FFB703 100%)',
              border: '4px solid #231409',
              boxShadow: '0 8px 20px rgba(0, 0, 0, 0.4)',
              color: '#231409',
              fontSize: 28,
              fontWeight: 900,
              letterSpacing: 1,
            }}
          >
            <span>📘</span>
            <span>{displayBadge}</span>
          </div>
        ) : null}

        <div
          style={{
            color: '#FFFDF5',
            fontSize: titleFontSize,
            fontWeight: 900,
            lineHeight: 1.24,
            textShadow: '0 6px 18px rgba(0, 0, 0, 0.55)',
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
        >
          {displayTitle}
        </div>
      </div>

      {/* Center 16:9 Video Viewport (848x477 leaves 116px left/right bleed > 108px 20:9 crop) */}
      <div
        style={{
          position: 'relative',
          width: 848,
          height: 477,
          flexShrink: 0,
          overflow: 'hidden',
          borderRadius: 20,
          border: '4px solid #FFD83B',
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.65)',
        }}
      >
        {stageContent}
      </div>

      {/* Bottom Key Sentence Card Zone (clears 20:9 side crop, Douyin bottom bar & right-side icon rail) */}
      <div
        style={{
          width: '100%',
          marginTop: 32,
          paddingLeft: 124,
          paddingRight: 230,
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          alignItems: 'stretch',
        }}
      >
        <div
          style={{
            color: '#FFD83B',
            fontSize: 25,
            fontWeight: 900,
            letterSpacing: 2,
            textAlign: 'left',
          }}
        >
          💬 本集核心句型
        </div>
        {props.vocabFooter.slice(0, 2).map((line, idx) => (
          <div
            key={idx}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '13px 20px',
              borderRadius: 16,
              background: 'rgba(255, 248, 224, 0.11)',
              border: '2px solid rgba(255, 216, 59, 0.50)',
              color: '#FFFFFF',
              fontSize: 24,
              fontWeight: 800,
              lineHeight: 1.32,
              textAlign: 'left',
            }}
          >
            {line}
          </div>
        ))}
      </div>

      {bgmLayer}
    </AbsoluteFill>
  );
};
