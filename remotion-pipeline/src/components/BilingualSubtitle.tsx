import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import type { SubtitleSegment } from '../drama-schema';

const SUBTITLE_FONT =
  '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Arial Rounded MT Bold", sans-serif';

const CARTOON_OUTLINE_SHADOW = [
  '-3px -3px 0 #1a1008',
  '3px -3px 0 #1a1008',
  '-3px 3px 0 #1a1008',
  '3px 3px 0 #1a1008',
  '0px -4px 0 #1a1008',
  '0px 4px 0 #1a1008',
  '-4px 0px 0 #1a1008',
  '4px 0px 0 #1a1008',
  '0px 8px 18px rgba(0, 0, 0, 0.55)',
].join(', ');

const SUB_OUTLINE_SHADOW = [
  '-2.5px -2.5px 0 #1a1008',
  '2.5px -2.5px 0 #1a1008',
  '-2.5px 2.5px 0 #1a1008',
  '2.5px 2.5px 0 #1a1008',
  '0px 6px 14px rgba(0, 0, 0, 0.5)',
].join(', ');

interface HighlightToken {
  text: string;
  highlighted: boolean;
}

function parseHighlightTokens(text: string): HighlightToken[] {
  const parts = text.split(/(【[^】]+】)/g).filter(Boolean);
  return parts.map((part) => {
    if (part.startsWith('【') && part.endsWith('】')) {
      return { text: part.slice(1, -1), highlighted: true };
    }
    return { text: part, highlighted: false };
  });
}

export const BilingualSubtitle: React.FC<{
  segment: SubtitleSegment;
  durationInFrames: number;
  compact?: boolean;
}> = ({ segment, durationInFrames, compact = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const pop = spring({
    frame,
    fps,
    config: { damping: 13, stiffness: 230, mass: 0.7 },
  });

  const fadeOut = interpolate(
    frame,
    [Math.max(0, durationInFrames - 4), durationInFrames],
    [1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  const scale = interpolate(pop, [0, 1], [0.76, 1]);
  const translateY = interpolate(pop, [0, 1], [18, 0]);
  const baseScale = compact ? 0.50 : 1;

  if (segment.mode === 'banner') {
    const pulse = 1 + 0.025 * Math.sin((frame / fps) * Math.PI * 3);
    return (
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: compact ? 16 : 42,
          display: 'flex',
          justifyContent: 'center',
          pointerEvents: 'none',
          opacity: fadeOut,
          transform: `translateY(${translateY}px) scale(${scale * pulse})`,
          fontFamily: SUBTITLE_FONT,
        }}
      >
        <div
          style={{
            padding: compact ? '8px 20px' : '14px 36px',
            borderRadius: 999,
            background: 'linear-gradient(135deg, #ff9f1c 0%, #ff595e 100%)',
            border: `${compact ? 3 : 4}px solid #fff8dc`,
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
            color: '#ffffff',
            fontSize: Math.round(44 * baseScale),
            fontWeight: 900,
            letterSpacing: 1.5,
            textShadow: '0 3px 6px rgba(0,0,0,0.45)',
          }}
        >
          ✨ {segment.chinese || segment.english}
        </div>
      </div>
    );
  }

  if (segment.mode === 'whisper') {
    const tokens = parseHighlightTokens(segment.chinese || segment.english || '');
    return (
      <div
        style={{
          position: 'absolute',
          left: '4%',
          right: '4%',
          bottom: compact ? 14 : 34,
          display: 'flex',
          justifyContent: 'center',
          textAlign: 'center',
          pointerEvents: 'none',
          opacity: fadeOut,
          transform: `translateY(${translateY}px) scale(${scale})`,
          fontFamily: SUBTITLE_FONT,
        }}
      >
        <div
          style={{
            fontSize: Math.round(64 * baseScale),
            fontWeight: 900,
            lineHeight: 1.25,
            letterSpacing: 1,
            textShadow: CARTOON_OUTLINE_SHADOW,
          }}
        >
          {tokens.map((tok, idx) => (
            <span
              key={idx}
              style={{
                color: tok.highlighted ? '#FFD83B' : '#FFFFFF',
                display: 'inline-block',
                transform: tok.highlighted ? 'scale(1.06)' : 'none',
                margin: tok.highlighted ? '0 4px' : '0',
              }}
            >
              {tok.text}
            </span>
          ))}
        </div>
      </div>
    );
  }

  // Default: bilingual mode (big yellow English + crisp white Chinese)
  return (
    <div
      style={{
        position: 'absolute',
        left: '5%',
        right: '5%',
        bottom: compact ? 12 : 30,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        textAlign: 'center',
        gap: compact ? 2 : 4,
        pointerEvents: 'none',
        opacity: fadeOut,
        transform: `translateY(${translateY}px) scale(${scale})`,
        fontFamily: SUBTITLE_FONT,
      }}
    >
      {segment.english ? (
        <div
          style={{
            fontSize: Math.round(78 * baseScale),
            fontWeight: 900,
            lineHeight: 1.12,
            color: '#FFD83B',
            letterSpacing: 0.5,
            textShadow: CARTOON_OUTLINE_SHADOW,
          }}
        >
          {segment.english}
        </div>
      ) : null}
      {segment.chinese ? (
        <div
          style={{
            fontSize: Math.round(46 * baseScale),
            fontWeight: 800,
            lineHeight: 1.2,
            color: '#FFFFFF',
            letterSpacing: 1.5,
            textShadow: SUB_OUTLINE_SHADOW,
          }}
        >
          {segment.chinese}
        </div>
      ) : null}
    </div>
  );
};
