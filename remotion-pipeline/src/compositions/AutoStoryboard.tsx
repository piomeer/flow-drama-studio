import React from 'react';
import {
  AbsoluteFill,
  Audio,
  Img,
  Sequence,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import {
  computeTimeline,
  type SceneItem,
  type StoryboardProps,
  type ThemeConfig,
} from '../schema';

const FONT_FAMILY =
  '"Microsoft YaHei", "PingFang SC", "Segoe UI", "Inter", system-ui, -apple-system, sans-serif';

function resolveMediaSrc(src: string): string {
  if (
    src.startsWith('http://') ||
    src.startsWith('https://') ||
    src.startsWith('data:')
  ) {
    return src;
  }
  return staticFile(src.replace(/^\/+/, ''));
}

const BackgroundCanvas: React.FC<{ theme: ThemeConfig }> = ({ theme }) => {
  const frame = useCurrentFrame();
  const { durationInFrames, width, height } = useVideoConfig();

  const driftX = interpolate(frame, [0, durationInFrames], [-40, 40]);
  const driftY = interpolate(frame, [0, durationInFrames], [30, -30]);
  const orbSize = Math.round(Math.max(width, height) * 0.55);

  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(circle at 20% 20%, ${theme.surface} 0%, ${theme.background} 70%)`,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          position: 'absolute',
          width: orbSize,
          height: orbSize,
          borderRadius: '50%',
          background: theme.primary,
          opacity: 0.14,
          filter: 'blur(90px)',
          top: -orbSize * 0.25 + driftY,
          right: -orbSize * 0.2 + driftX,
        }}
      />
      <div
        style={{
          position: 'absolute',
          width: orbSize * 0.9,
          height: orbSize * 0.9,
          borderRadius: '50%',
          background: theme.secondary,
          opacity: 0.12,
          filter: 'blur(90px)',
          bottom: -orbSize * 0.3 - driftY,
          left: -orbSize * 0.2 - driftX,
        }}
      />
    </AbsoluteFill>
  );
};

const IntroCard: React.FC<{
  title: string;
  subtitle?: string;
  footer?: string;
  theme: ThemeConfig;
  durationInFrames: number;
}> = ({ title, subtitle, footer, theme, durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;

  const enter = spring({
    frame,
    fps,
    config: { damping: 16, stiffness: 120 },
  });

  const fadeOut = interpolate(
    frame,
    [Math.max(0, durationInFrames - 10), durationInFrames],
    [1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  const translateY = interpolate(enter, [0, 1], [36, 0]);
  const scale = interpolate(enter, [0, 1], [0.95, 1]);

  return (
    <AbsoluteFill
      style={{
        justifyContent: 'center',
        alignItems: 'center',
        padding: isPortrait ? '96px 64px' : '72px 110px',
        opacity: fadeOut,
        fontFamily: FONT_FAMILY,
      }}
    >
      <div
        style={{
          transform: `translateY(${translateY}px) scale(${scale})`,
          textAlign: 'center',
          maxWidth: isPortrait ? 920 : 1040,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 24,
        }}
      >
        <div
          style={{
            padding: '10px 24px',
            borderRadius: 999,
            border: `1.5px solid ${theme.primary}66`,
            background: `${theme.primary}1a`,
            color: theme.primary,
            fontSize: isPortrait ? 24 : 20,
            fontWeight: 700,
            letterSpacing: 2,
            textTransform: 'uppercase',
          }}
        >
          REMOTION AUTOMATED PIPELINE
        </div>

        <h1
          style={{
            margin: 0,
            fontSize: isPortrait ? 72 : 68,
            lineHeight: 1.2,
            fontWeight: 800,
            color: theme.text,
            textShadow: '0 8px 32px rgba(0,0,0,0.35)',
          }}
        >
          {title}
        </h1>

        {subtitle ? (
          <p
            style={{
              margin: 0,
              fontSize: isPortrait ? 34 : 30,
              lineHeight: 1.5,
              color: theme.mutedText,
              fontWeight: 500,
            }}
          >
            {subtitle}
          </p>
        ) : null}

        {footer ? (
          <div
            style={{
              marginTop: 18,
              width: 120,
              height: 4,
              borderRadius: 999,
              background: `linear-gradient(90deg, ${theme.primary}, ${theme.secondary})`,
            }}
          />
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

const SceneCard: React.FC<{
  scene: SceneItem;
  index: number;
  totalScenes: number;
  theme: ThemeConfig;
  durationInFrames: number;
}> = ({ scene, index, totalScenes, theme, durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;
  const accent = scene.accentColor || theme.primary;

  const cardEnter = spring({
    frame,
    fps,
    config: { damping: 18, stiffness: 130 },
  });

  const fadeOut = interpolate(
    frame,
    [Math.max(0, durationInFrames - 9), durationInFrames],
    [1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  const cardY = interpolate(cardEnter, [0, 1], [32, 0]);
  const hasImage = Boolean(scene.imageSrc);

  return (
    <AbsoluteFill
      style={{
        padding: isPortrait ? '100px 56px 120px' : '72px 88px 92px',
        justifyContent: 'center',
        alignItems: 'center',
        opacity: fadeOut,
        fontFamily: FONT_FAMILY,
      }}
    >
      <div
        style={{
          width: '100%',
          height: '100%',
          background: `${theme.surface}d9`,
          border: `1.5px solid ${accent}44`,
          borderRadius: 32,
          padding: isPortrait ? '56px 48px' : '52px 60px',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.38)',
          transform: `translateY(${cardY}px)`,
          display: 'flex',
          flexDirection: isPortrait ? 'column' : hasImage ? 'row' : 'column',
          justifyContent: 'space-between',
          gap: isPortrait ? 36 : 44,
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            flex: hasImage && !isPortrait ? 1.15 : 1,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: isPortrait ? 26 : 20,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 16,
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 10,
                padding: '8px 18px',
                borderRadius: 999,
                background: `${accent}22`,
                border: `1px solid ${accent}66`,
                color: accent,
                fontSize: isPortrait ? 24 : 20,
                fontWeight: 700,
              }}
            >
              <span>{scene.badge || `SCENE ${index + 1}`}</span>
            </div>
            <div
              style={{
                color: theme.mutedText,
                fontSize: isPortrait ? 24 : 20,
                fontWeight: 600,
              }}
            >
              {String(index + 1).padStart(2, '0')} /{' '}
              {String(totalScenes).padStart(2, '0')}
            </div>
          </div>

          <h2
            style={{
              margin: 0,
              fontSize: isPortrait ? 62 : 52,
              lineHeight: 1.2,
              fontWeight: 800,
              color: theme.text,
            }}
          >
            {scene.title}
          </h2>

          {scene.subtitle ? (
            <p
              style={{
                margin: 0,
                fontSize: isPortrait ? 32 : 26,
                lineHeight: 1.45,
                color: theme.mutedText,
                fontWeight: 500,
              }}
            >
              {scene.subtitle}
            </p>
          ) : null}

          {scene.bullets.length > 0 ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: isPortrait ? 18 : 14,
                marginTop: 8,
              }}
            >
              {scene.bullets.map((item, bulletIndex) => {
                const bulletSpring = spring({
                  frame: frame - 6 - bulletIndex * 5,
                  fps,
                  config: { damping: 18, stiffness: 150 },
                });
                const bulletX = interpolate(bulletSpring, [0, 1], [24, 0]);
                return (
                  <div
                    key={`${scene.id || index}-b-${bulletIndex}`}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 16,
                      opacity: bulletSpring,
                      transform: `translateX(${bulletX}px)`,
                    }}
                  >
                    <div
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: '50%',
                        background: accent,
                        marginTop: isPortrait ? 16 : 12,
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        fontSize: isPortrait ? 32 : 26,
                        lineHeight: 1.45,
                        color: theme.text,
                        fontWeight: 500,
                      }}
                    >
                      {item}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}

          {scene.highlight ? (
            <div
              style={{
                marginTop: 12,
                padding: isPortrait ? '22px 28px' : '18px 24px',
                borderRadius: 18,
                background: `linear-gradient(135deg, ${accent}26, ${theme.secondary}22)`,
                borderLeft: `5px solid ${accent}`,
                color: theme.text,
                fontSize: isPortrait ? 30 : 24,
                fontWeight: 700,
                lineHeight: 1.4,
              }}
            >
              {scene.highlight}
            </div>
          ) : null}
        </div>

        {hasImage && scene.imageSrc ? (
          <div
            style={{
              flex: isPortrait ? 0.9 : 0.85,
              borderRadius: 24,
              overflow: 'hidden',
              border: `1px solid ${theme.mutedText}33`,
              background: '#020617',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: isPortrait ? 420 : 280,
            }}
          >
            <Img
              src={resolveMediaSrc(scene.imageSrc)}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
              }}
            />
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

const OutroCard: React.FC<{
  title: string;
  footer?: string;
  theme: ThemeConfig;
}> = ({ title, footer, theme }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;

  const enter = spring({
    frame,
    fps,
    config: { damping: 16, stiffness: 120 },
  });
  const scale = interpolate(enter, [0, 1], [0.92, 1]);

  return (
    <AbsoluteFill
      style={{
        justifyContent: 'center',
        alignItems: 'center',
        padding: isPortrait ? '96px 64px' : '72px 110px',
        fontFamily: FONT_FAMILY,
      }}
    >
      <div
        style={{
          transform: `scale(${scale})`,
          opacity: enter,
          textAlign: 'center',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 20,
        }}
      >
        <div
          style={{
            fontSize: isPortrait ? 58 : 54,
            fontWeight: 800,
            color: theme.text,
          }}
        >
          {title}
        </div>
        <div
          style={{
            fontSize: isPortrait ? 30 : 26,
            color: theme.primary,
            fontWeight: 600,
          }}
        >
          {footer || 'Rendered automatically with Remotion'}
        </div>
      </div>
    </AbsoluteFill>
  );
};

export const AutoStoryboard: React.FC<StoryboardProps> = (props) => {
  const frame = useCurrentFrame();
  const { durationInFrames, width, height } = useVideoConfig();
  const isPortrait = height > width;
  const { introFrames, outroFrames, outroFrom, sceneSegments } =
    computeTimeline(props);

  const progressPct = Math.min(
    100,
    Math.max(0, ((frame + 1) / Math.max(1, durationInFrames)) * 100),
  );

  return (
    <AbsoluteFill style={{ backgroundColor: props.theme.background }}>
      <BackgroundCanvas theme={props.theme} />

      {props.audioSrc ? <Audio src={resolveMediaSrc(props.audioSrc)} /> : null}

      {introFrames > 0 ? (
        <Sequence from={0} durationInFrames={introFrames} name="Intro">
          <IntroCard
            title={props.title}
            subtitle={props.subtitle}
            footer={props.footer}
            theme={props.theme}
            durationInFrames={introFrames}
          />
        </Sequence>
      ) : null}

      {sceneSegments.map((seg) => (
        <Sequence
          key={seg.scene.id || `scene-${seg.index}`}
          from={seg.from}
          durationInFrames={seg.durationInFrames}
          name={seg.scene.title}
        >
          <SceneCard
            scene={seg.scene}
            index={seg.index}
            totalScenes={sceneSegments.length}
            theme={props.theme}
            durationInFrames={seg.durationInFrames}
          />
        </Sequence>
      ))}

      {outroFrames > 0 ? (
        <Sequence from={outroFrom} durationInFrames={outroFrames} name="Outro">
          <OutroCard
            title={props.title}
            footer={props.footer}
            theme={props.theme}
          />
        </Sequence>
      ) : null}

      {/* Bottom progress bar & subtle footer */}
      <div
        style={{
          position: 'absolute',
          left: isPortrait ? 56 : 88,
          right: isPortrait ? 56 : 88,
          bottom: isPortrait ? 48 : 34,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          fontFamily: FONT_FAMILY,
        }}
      >
        {props.footer ? (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              color: props.theme.mutedText,
              fontSize: isPortrait ? 20 : 16,
              fontWeight: 500,
            }}
          >
            <span>{props.footer}</span>
            <span>{Math.round(progressPct)}%</span>
          </div>
        ) : null}
        <div
          style={{
            width: '100%',
            height: 6,
            borderRadius: 999,
            background: `${props.theme.mutedText}33`,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${progressPct}%`,
              height: '100%',
              borderRadius: 999,
              background: `linear-gradient(90deg, ${props.theme.primary}, ${props.theme.secondary})`,
            }}
          />
        </div>
      </div>
    </AbsoluteFill>
  );
};
