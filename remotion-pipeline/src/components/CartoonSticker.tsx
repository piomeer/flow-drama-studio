import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import type { StickerEvent } from '../drama-schema';

export const CartoonSticker: React.FC<{
  sticker: StickerEvent;
  durationInFrames: number;
  compact?: boolean;
}> = ({ sticker, durationInFrames, compact = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const pop = spring({
    frame,
    fps,
    config: { damping: 10, stiffness: 220, mass: 0.6 },
  });

  const fadeOut = interpolate(
    frame,
    [Math.max(0, durationInFrames - 4), durationInFrames],
    [1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  const wiggle = Math.sin((frame / fps) * Math.PI * 5) * 6;
  const floatY = Math.sin((frame / fps) * Math.PI * 3) * 6;
  const size = Math.round((compact ? 74 : 145) * sticker.scale);

  return (
    <div
      style={{
        position: 'absolute',
        left: `${sticker.xPct}%`,
        top: `${sticker.yPct}%`,
        width: size,
        height: size,
        marginLeft: -size / 2,
        marginTop: -size / 2,
        opacity: fadeOut,
        transform: `translateY(${floatY}px) scale(${pop}) rotate(${wiggle}deg)`,
        pointerEvents: 'none',
        filter: 'drop-shadow(0 8px 14px rgba(0,0,0,0.35))',
      }}
    >
      {sticker.type === 'question' ? (
        <svg viewBox="0 0 120 120" width="100%" height="100%">
          <circle
            cx="60"
            cy="60"
            r="50"
            fill="#FFF7D6"
            stroke="#2B1B12"
            strokeWidth="7"
          />
          <text
            x="60"
            y="84"
            textAnchor="middle"
            fontFamily="Arial Rounded MT Bold, Microsoft YaHei, sans-serif"
            fontSize="74"
            fontWeight="900"
            fill="#FF7B00"
            stroke="#2B1B12"
            strokeWidth="4"
          >
            ?
          </text>
        </svg>
      ) : null}

      {sticker.type === 'exclamation' ? (
        <svg viewBox="0 0 120 120" width="100%" height="100%">
          <polygon
            points="60,8 76,34 108,28 94,58 112,86 78,86 60,114 42,86 8,86 26,58 12,28 44,34"
            fill="#FFD83B"
            stroke="#2B1B12"
            strokeWidth="6"
            strokeLinejoin="round"
          />
          <text
            x="60"
            y="82"
            textAnchor="middle"
            fontFamily="Arial Rounded MT Bold, Microsoft YaHei, sans-serif"
            fontSize="68"
            fontWeight="900"
            fill="#FF3B30"
            stroke="#2B1B12"
            strokeWidth="3.5"
          >
            !
          </text>
        </svg>
      ) : null}

      {sticker.type === 'sparkle' ? (
        <svg viewBox="0 0 140 140" width="100%" height="100%">
          <path
            d="M70 10 L82 54 L126 66 L82 78 L70 122 L58 78 L14 66 L58 54 Z"
            fill="#FFE14D"
            stroke="#2B1B12"
            strokeWidth="5"
            strokeLinejoin="round"
          />
          <path
            d="M112 18 L116 32 L130 36 L116 40 L112 54 L108 40 L94 36 L108 32 Z"
            fill="#FFF7C2"
            stroke="#2B1B12"
            strokeWidth="3.5"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </div>
  );
};
