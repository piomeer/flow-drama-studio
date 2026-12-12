import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import type { CalloutEvent } from '../drama-schema';

const OUTLINE = '#2B1B12';
const SVG_WIDTH = 1000;
const SVG_HEIGHT = 562.5;

export const ColorCallout: React.FC<{
  callout: CalloutEvent;
  stageWidth?: number;
}> = ({ callout, stageWidth }) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const localSec = frame / fps;
  const { startSec, endSec, labelXPct, labelYPct, targetXPct, targetYPct, color } = callout;

  if (localSec < startSec || localSec > endSec) return null;

  const elapsedFrames = (localSec - startSec) * fps;
  const pop = spring({
    frame: elapsedFrames,
    fps,
    durationInFrames: 10,
    config: { damping: 10, stiffness: 220, mass: 0.6 },
  });
  const opacity = interpolate((endSec - localSec) * fps, [0, 6], [0, 1], {
    extrapolateRight: 'clamp',
  });
  const pulse = 0.5 + 0.5 * Math.sin((localSec - startSec) * Math.PI * 4);

  const labelX = SVG_WIDTH * (labelXPct / 100);
  const labelY = SVG_HEIGHT * (labelYPct / 100);
  const targetX = SVG_WIDTH * (targetXPct / 100);
  const targetY = SVG_HEIGHT * (targetYPct / 100);
  const dx = targetX - labelX;
  const dy = targetY - labelY;
  const distance = Math.hypot(dx, dy);
  const arrowLength = distance - Math.min(SVG_WIDTH * 0.025, distance / 4);
  const headLength = Math.min(17, arrowLength / 2);
  const headHalfWidth = headLength * 0.58;
  const shaftHalfWidth = Math.min(3, headHalfWidth / 2);
  const headBase = arrowLength - headLength;
  const angle = Math.atan2(dy, dx) * (180 / Math.PI);

  // Scale callout badges against the 16:9 stage width (848px in portrait-framed, composition width in landscape).
  const stageScale = (stageWidth ?? width) / 1920;

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', opacity }}>
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
        preserveAspectRatio="none"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
      >
        {arrowLength > 0 ? (
          <path
            d={`M 0 ${-shaftHalfWidth} H ${headBase} V ${-headHalfWidth}
                L ${arrowLength} 0 L ${headBase} ${headHalfWidth}
                V ${shaftHalfWidth} H 0 Z`}
            transform={`translate(${labelX} ${labelY}) rotate(${angle})`}
            stroke={OUTLINE}
            strokeWidth={3.5}
            strokeLinejoin="round"
            fill={color}
          />
        ) : null}
        <g style={{ filter: `drop-shadow(0 0 5px ${color})` }}>
          <circle
            cx={targetX}
            cy={targetY}
            r={9 + 3 * pulse}
            fill="none"
            stroke={color}
            strokeWidth={1.5}
            opacity={0.85 - 0.35 * pulse}
          />
          <circle
            cx={targetX}
            cy={targetY}
            r={5.5 + pulse}
            fill={color}
            stroke={OUTLINE}
            strokeWidth={2}
          />
        </g>
      </svg>

      <div
        style={{
          position: 'absolute',
          left: `${labelXPct}%`,
          top: `${labelYPct}%`,
          transform: `translate(-50%, -50%) scale(${callout.scale * (0.68 + 0.32 * pop)})`,
          padding: `${8 * stageScale}px ${18 * stageScale}px`,
          borderRadius: 999,
          border: `${4 * stageScale}px solid ${OUTLINE}`,
          boxShadow: `inset 0 ${3 * stageScale}px 0 rgba(255, 255, 255, 0.55), 0 ${6 * stageScale}px 0 ${OUTLINE}`,
          backgroundColor: color,
          color: callout.textColor,
          fontFamily: '"Arial Rounded MT Bold", "Microsoft YaHei", sans-serif',
          fontSize: 34 * stageScale,
          fontWeight: 900,
          lineHeight: 1.1,
          whiteSpace: 'nowrap',
        }}
      >
        {callout.text}
      </div>
    </div>
  );
};
