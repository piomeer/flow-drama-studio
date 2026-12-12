import React from 'react';
import { Composition, Still } from 'remotion';
import { DramaCover, DramaPortraitCover } from './components/DramaCover';
import { AutoStoryboard } from './compositions/AutoStoryboard';
import { EnglishDrama } from './compositions/EnglishDrama';
import {
  DEFAULT_ENGLISH_DRAMA_PROPS,
  EnglishDramaPropsSchema,
  computeDramaTimeline,
} from './drama-schema';
import {
  DEFAULT_STORYBOARD_PROPS,
  StoryboardPropsSchema,
  computeTimeline,
} from './schema';

export const RemotionRoot: React.FC = () => {
  const defaultTimeline = computeTimeline(DEFAULT_STORYBOARD_PROPS);
  const defaultDramaTimeline = computeDramaTimeline(DEFAULT_ENGLISH_DRAMA_PROPS);
  const portraitDramaProps = {
    ...DEFAULT_ENGLISH_DRAMA_PROPS,
    width: 1080,
    height: 1920,
    layout: 'portrait-framed' as const,
  };

  return (
    <>
      <Composition
        id="EnglishDrama"
        component={EnglishDrama}
        schema={EnglishDramaPropsSchema}
        defaultProps={DEFAULT_ENGLISH_DRAMA_PROPS}
        width={DEFAULT_ENGLISH_DRAMA_PROPS.width}
        height={DEFAULT_ENGLISH_DRAMA_PROPS.height}
        fps={DEFAULT_ENGLISH_DRAMA_PROPS.fps}
        durationInFrames={defaultDramaTimeline.totalDurationInFrames}
        calculateMetadata={({ props }) => {
          const parsed = EnglishDramaPropsSchema.parse(props);
          const { totalDurationInFrames } = computeDramaTimeline(parsed);
          return {
            width: parsed.width,
            height: parsed.height,
            fps: parsed.fps,
            durationInFrames: totalDurationInFrames,
            props: parsed,
          };
        }}
      />

      <Composition
        id="EnglishDramaPortrait"
        component={EnglishDrama}
        schema={EnglishDramaPropsSchema}
        defaultProps={portraitDramaProps}
        width={portraitDramaProps.width}
        height={portraitDramaProps.height}
        fps={portraitDramaProps.fps}
        durationInFrames={defaultDramaTimeline.totalDurationInFrames}
        calculateMetadata={({ props }) => {
          const parsed = EnglishDramaPropsSchema.parse(props);
          const { totalDurationInFrames } = computeDramaTimeline(parsed);
          return {
            width: parsed.width,
            height: parsed.height,
            fps: parsed.fps,
            durationInFrames: totalDurationInFrames,
            props: parsed,
          };
        }}
      />

      <Still
        id="EnglishDramaCover"
        component={DramaCover}
        schema={EnglishDramaPropsSchema}
        defaultProps={DEFAULT_ENGLISH_DRAMA_PROPS}
        width={1920}
        height={1080}
        calculateMetadata={({ props }) => {
          const parsed = EnglishDramaPropsSchema.parse(props);
          return {
            width: 1920,
            height: 1080,
            props: parsed,
          };
        }}
      />

      <Still
        id="EnglishDramaPortraitCover"
        component={DramaPortraitCover}
        schema={EnglishDramaPropsSchema}
        defaultProps={portraitDramaProps}
        width={1080}
        height={1440}
        calculateMetadata={({ props }) => {
          const parsed = EnglishDramaPropsSchema.parse(props);
          return {
            width: 1080,
            height: 1440,
            props: parsed,
          };
        }}
      />

      <Composition
        id="AutoStoryboard"
        component={AutoStoryboard}
        schema={StoryboardPropsSchema}
        defaultProps={DEFAULT_STORYBOARD_PROPS}
        width={DEFAULT_STORYBOARD_PROPS.width}
        height={DEFAULT_STORYBOARD_PROPS.height}
        fps={DEFAULT_STORYBOARD_PROPS.fps}
        durationInFrames={defaultTimeline.totalDurationInFrames}
        calculateMetadata={({ props }) => {
          const parsed = StoryboardPropsSchema.parse(props);
          const { totalDurationInFrames } = computeTimeline(parsed);
          return {
            width: parsed.width,
            height: parsed.height,
            fps: parsed.fps,
            durationInFrames: totalDurationInFrames,
            props: parsed,
          };
        }}
      />
    </>
  );
};
