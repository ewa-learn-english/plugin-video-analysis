import { DEFAULT_MAX_FRAMES } from './constants.js';

export const planSparseSampleTimes = ({
  durationSeconds,
  fromSeconds = 0,
  maxFrames = DEFAULT_MAX_FRAMES,
  toSeconds = durationSeconds,
}) => {
  if (maxFrames <= 0 || toSeconds <= fromSeconds) {
    return [];
  }

  if (maxFrames === 1) {
    return [fromSeconds];
  }

  const frameCount = Math.min(maxFrames, Math.max(2, Math.ceil(toSeconds - fromSeconds) + 1));
  const step = (toSeconds - fromSeconds) / (frameCount - 1);
  return Array.from({ length: frameCount }, (_value, index) => fromSeconds + step * index);
};
