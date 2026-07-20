import {
  DEFAULT_BURST_NEIGHBORHOOD,
  DEFAULT_DIFF_THRESHOLDS,
} from './constants.js';

const addRetentionReason = ({ index, reason, selected }) => {
  const reasons = selected.get(index) ?? new Set();
  reasons.add(reason);
  selected.set(index, reasons);
};

const addBurstWindow = ({ centerIndex, selected, size, total }) => {
  const start = Math.max(0, centerIndex - size);
  const end = Math.min(total - 1, centerIndex + size);
  for (let index = start; index <= end; index += 1) {
    addRetentionReason({ index, reason: 'burst', selected });
  }
};

const addMotionReasons = ({ burstNeighborhood, samples, selected, thresholds }) => {
  const neighborhood = burstNeighborhood ?? DEFAULT_BURST_NEIGHBORHOOD;
  for (const sample of samples) {
    if (sample.changedPct >= thresholds.changedThreshold) {
      addRetentionReason({ index: sample.index, reason: 'diff', selected });
      addBurstWindow({
        centerIndex: sample.index,
        selected,
        size: neighborhood,
        total: samples.length,
      });
    }

    if (sample.roiChangedPct >= thresholds.roiChangedThreshold) {
      addRetentionReason({ index: sample.index, reason: 'roi-diff', selected });
      addBurstWindow({
        centerIndex: sample.index,
        selected,
        size: neighborhood,
        total: samples.length,
      });
    }
  }
};

const addHeartbeatReasons = ({ samples, selected, thresholds }) => {
  let lastHeartbeatSeconds = Number.NEGATIVE_INFINITY;
  for (const sample of samples) {
    if (sample.timeSeconds - lastHeartbeatSeconds >= thresholds.heartbeatSeconds) {
      addRetentionReason({ index: sample.index, reason: 'heartbeat', selected });
      lastHeartbeatSeconds = sample.timeSeconds;
    }
  }
};

export const selectRetainedFrameIndexes = ({
  burstNeighborhood,
  samples,
  thresholds = DEFAULT_DIFF_THRESHOLDS,
}) => {
  if (samples.length === 0) {
    return [];
  }

  const selected = new Map();
  addRetentionReason({ index: samples[0]?.index ?? 0, reason: 'uniform', selected });
  addRetentionReason({ index: samples.at(-1)?.index ?? 0, reason: 'uniform', selected });
  addMotionReasons({ burstNeighborhood, samples, selected, thresholds });
  addHeartbeatReasons({ samples, selected, thresholds });

  return [...selected.entries()]
    .toSorted(([left], [right]) => left - right)
    .map(([index, reasons]) => ({
      index,
      reasons: [...reasons].toSorted((left, right) => left.localeCompare(right)),
    }));
};
