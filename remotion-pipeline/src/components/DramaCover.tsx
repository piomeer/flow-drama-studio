import React from 'react';
import { AbsoluteFill, OffthreadVideo, staticFile, useVideoConfig } from 'remotion';
import type { EnglishDramaProps } from '../drama-schema';

const COVER_FONT =
  '"Microsoft YaHei", "PingFang SC", "Arial Rounded MT Bold", sans-serif';

const BIG_TITLE_OUTLINE = [
  '-6px -6px 0 #231409',
  '6px -6px 0 #231409',
  '-6px 6px 0 #231409',
  '6px 6px 0 #231409',
  '0px -7px 0 #231409',
  '0px 7px 0 #231409',
  '-7px 0px 0 #231409',
  '7px 0px 0 #231409',
  '0px 14px 30px rgba(0, 0, 0, 0.65)',
].join(', ');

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

export const DramaCover: React.FC<EnglishDramaProps> = (props) => {
  const { fps } = useVideoConfig();
  const cover = props.cover;
  const fallbackShot = props.shots[0];
  const videoSrc = cover?.videoSrc || fallbackShot.videoSrc;
  const frameAtSec = cover?.frameAtSec ?? fallbackShot.trimStartSec;
  const scale = cover?.scale ?? 1.04;
  const originX = cover?.originX ?? 50;
  const originY = cover?.originY ?? 40;

  const badgeText = cover?.badge || props.lessonBadge || '小学英语启蒙动画';
  const headline = cover?.headline || props.episodeTitle;
  const subheadline = cover?.subheadline || props.vocabFooter[0] || '';

  return (
    <AbsoluteFill
      style={{
        overflow: 'hidden',
        backgroundColor: '#1a1109',
        fontFamily: COVER_FONT,
      }}
    >
      {/* Background Video Frame */}
      <AbsoluteFill
        style={{
          transform: `scale(${scale})`,
          transformOrigin: `${originX}% ${originY}%`,
        }}
      >
        <OffthreadVideo
          src={resolveAsset(videoSrc)}
          startFrom={Math.round(frameAtSec * fps)}
          muted
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
        />
      </AbsoluteFill>

      {/* Soft cinematic vignette top & bottom for effortless text readability */}
      <AbsoluteFill
        style={{
          background:
            'linear-gradient(180deg, rgba(20,12,6,0.42) 0%, rgba(20,12,6,0.0) 26%, rgba(20,12,6,0.05) 58%, rgba(20,12,6,0.82) 100%)',
          pointerEvents: 'none',
        }}
      />

      {/* Top-Left Lesson Badge */}
      <div
        style={{
          position: 'absolute',
          top: 44,
          left: 52,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 14,
          padding: '14px 34px',
          borderRadius: 999,
          background: 'linear-gradient(135deg, #FFD83B 0%, #FFB703 100%)',
          border: '5px solid #231409',
          boxShadow: '0 10px 24px rgba(0, 0, 0, 0.4)',
          color: '#231409',
          fontSize: 38,
          fontWeight: 900,
          letterSpacing: 1.5,
        }}
      >
        <span>📘</span>
        <span>{badgeText}</span>
      </div>

      {/* Bottom Giant Learning Topic Headline */}
      <div
        style={{
          position: 'absolute',
          left: 56,
          right: 56,
          bottom: 46,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          gap: 18,
        }}
      >
        <div
          style={{
            fontSize: 158,
            fontWeight: 900,
            lineHeight: 1.02,
            color: '#FFD83B',
            letterSpacing: 1.5,
            textShadow: BIG_TITLE_OUTLINE,
          }}
        >
          {headline}
        </div>

        {subheadline ? (
          <div
            style={{
              padding: '12px 40px',
              borderRadius: 999,
              background: 'rgba(35, 20, 9, 0.82)',
              border: '3.5px solid #FFD83B',
              boxShadow: '0 8px 22px rgba(0, 0, 0, 0.45)',
              color: '#FFFFFF',
              fontSize: 48,
              fontWeight: 800,
              letterSpacing: 2,
            }}
          >
            {subheadline}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

function getPortraitHeadlineFontSize(text: string): number {
  const trimmed = text.trim();
  const cjkCount = (
    trimmed.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g) || []
  ).length;
  const effectiveLen = trimmed.length + Math.round(cjkCount * 0.6);
  if (effectiveLen <= 11) return 128;
  if (effectiveLen <= 15) return 112;
  if (effectiveLen <= 20) return 94;
  return 78;
}

export const DramaPortraitCover: React.FC<EnglishDramaProps> = (props) => {
  const { fps } = useVideoConfig();
  const cover = props.cover;
  const fallbackShot = props.shots[0];
  const videoSrc = cover?.videoSrc || fallbackShot.videoSrc;
  const frameAtSec = cover?.frameAtSec ?? fallbackShot.trimStartSec;

  const rawBadge = (
    cover?.badge ||
    props.lessonBadge ||
    '小学英语启蒙动画'
  ).trim();
  const badgeText =
    !rawBadge.includes('外研') && props.episodeTitle.includes('外研三上')
      ? `外研三上 · ${rawBadge}`
      : rawBadge;
  const headline = (cover?.headline || props.episodeTitle).trim();
  const subheadline = (cover?.subheadline || props.vocabFooter[0] || '').trim();
  const vocabPreview = (props.vocabFooter[0] || '').trim();

  const headlineFontSize = getPortraitHeadlineFontSize(headline);
  const subheadlineFontSize =
    subheadline.length > 24 ? 36 : subheadline.length > 17 ? 42 : 46;

  return (
    <AbsoluteFill
      style={{
        overflow: 'hidden',
        backgroundColor: '#1a1109',
        fontFamily: COVER_FONT,
      }}
    >
      {/* Full-bleed blurred darkened background */}
      <AbsoluteFill
        style={{
          transform: 'scale(1.08)',
          filter: 'blur(26px) brightness(0.46) saturate(1.18)',
        }}
      >
        <OffthreadVideo
          src={resolveAsset(videoSrc)}
          startFrom={Math.round(frameAtSec * fps)}
          muted
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
        />
      </AbsoluteFill>

      {/* Warm dark vertical gradient vignette */}
      <AbsoluteFill
        style={{
          background:
            'linear-gradient(180deg, rgba(35, 22, 12, 0.72) 0%, rgba(22, 14, 8, 0.34) 36%, rgba(20, 12, 6, 0.56) 68%, rgba(16, 10, 5, 0.88) 100%)',
          pointerEvents: 'none',
        }}
      />

      {/* Main 3:4 Vertical Cover Layout */}
      <AbsoluteFill
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          paddingTop: 76,
          paddingBottom: 88,
          paddingLeft: 44,
          paddingRight: 44,
          boxSizing: 'border-box',
        }}
      >
        {/* Top Series Tag + Textbook Badge */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 22,
            textAlign: 'center',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              fontSize: 32,
              fontWeight: 800,
              color: '#FFF4D2',
              letterSpacing: 3,
              textShadow: '0 4px 14px rgba(0, 0, 0, 0.6)',
            }}
          >
            ✨ 小雨英语剧场 · 同步情景动画 ✨
          </div>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 12,
              padding: '12px 34px',
              borderRadius: 999,
              background: 'linear-gradient(135deg, #FFD83B 0%, #FFB703 100%)',
              border: '5px solid #231409',
              boxShadow: '0 10px 24px rgba(0, 0, 0, 0.45)',
              color: '#231409',
              fontSize: 36,
              fontWeight: 900,
              letterSpacing: 1.2,
            }}
          >
            <span>📘</span>
            <span>{badgeText}</span>
          </div>
        </div>

        {/* Center 16:9 Uncropped Rounded Hero Card */}
        <div
          style={{
            width: 992,
            height: 558,
            marginTop: 42,
            padding: 7,
            boxSizing: 'border-box',
            borderRadius: 36,
            background:
              'linear-gradient(135deg, #FFE678 0%, #FFD83B 50%, #FFB703 100%)',
            boxShadow:
              '0 0 0 5px #231409, 0 22px 48px rgba(0, 0, 0, 0.62)',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              width: '100%',
              height: '100%',
              borderRadius: 29,
              overflow: 'hidden',
              backgroundColor: '#1a1109',
            }}
          >
            <OffthreadVideo
              src={resolveAsset(videoSrc)}
              startFrom={Math.round(frameAtSec * fps)}
              muted
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
              }}
            />
          </div>
        </div>

        {/* Giant Headline + Subheadline Pill */}
        <div
          style={{
            width: '100%',
            marginTop: 52,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
            gap: 26,
            flexShrink: 0,
          }}
        >
          <div
            style={{
              maxWidth: 992,
              fontSize: headlineFontSize,
              fontWeight: 900,
              lineHeight: 1.08,
              color: '#FFD83B',
              letterSpacing: 1.5,
              textShadow: BIG_TITLE_OUTLINE,
              wordBreak: 'break-word',
            }}
          >
            {headline}
          </div>

          {subheadline ? (
            <div
              style={{
                maxWidth: 960,
                padding: '14px 40px',
                borderRadius: 999,
                background: 'rgba(35, 20, 9, 0.90)',
                border: '4px solid #FFD83B',
                boxShadow: '0 10px 26px rgba(0, 0, 0, 0.5)',
                color: '#FFFFFF',
                fontSize: subheadlineFontSize,
                fontWeight: 800,
                letterSpacing: 1.8,
                lineHeight: 1.2,
              }}
            >
              {subheadline}
            </div>
          ) : null}
        </div>

        {/* Bottom Micro Vocab Preview */}
        {vocabPreview ? (
          <div
            style={{
              marginTop: 'auto',
              paddingTop: 24,
              color: '#FFE9A8',
              fontSize: 28,
              fontWeight: 800,
              letterSpacing: 1.2,
              textAlign: 'center',
              textShadow: '0 4px 12px rgba(0, 0, 0, 0.65)',
            }}
          >
            💬 {vocabPreview}
          </div>
        ) : null}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
