import {
  MS_PER_SECOND,
  SECONDS_PER_HOUR,
  SECONDS_PER_MINUTE,
  TIME_DECIMAL_PLACES,
} from './constants.js';

const THREE_TIME_PARTS = 3;
const INTEGER_PART_PATTERN = /^\d+$/u;
const DECIMAL_PART_PATTERN = /^(?:\d+(?:\.\d+)?|\.\d+)$/u;

const padTimePart = (value, width) => String(value).padStart(width, '0');

const parseTimeSegment = (value, pattern, original) => {
  if (!pattern.test(value)) {
    throw new Error(`Invalid video timestamp "${original}".`);
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid video timestamp "${original}".`);
  }

  return parsed;
};

export const parseVideoTime = (value) => {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`Invalid video timestamp "${String(value)}".`);
    }

    return value;
  }

  if (typeof value !== 'string') {
    throw new Error(`Invalid video timestamp "${String(value)}".`);
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error('Invalid empty video timestamp.');
  }

  const parts = trimmed.split(':');
  if (parts.length === 1) {
    return parseTimeSegment(parts[0], DECIMAL_PART_PATTERN, trimmed);
  }

  if (parts.length === 2) {
    return parseTimeSegment(parts[0], INTEGER_PART_PATTERN, trimmed) * SECONDS_PER_MINUTE
      + parseTimeSegment(parts[1], DECIMAL_PART_PATTERN, trimmed);
  }

  if (parts.length === THREE_TIME_PARTS) {
    return parseTimeSegment(parts[0], INTEGER_PART_PATTERN, trimmed) * SECONDS_PER_HOUR
      + parseTimeSegment(parts[1], INTEGER_PART_PATTERN, trimmed) * SECONDS_PER_MINUTE
      + parseTimeSegment(parts[2], DECIMAL_PART_PATTERN, trimmed);
  }

  throw new Error(`Invalid video timestamp "${trimmed}".`);
};

export const formatVideoTime = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error(`Invalid video timestamp "${String(seconds)}".`);
  }

  const totalMilliseconds = Math.round(seconds * MS_PER_SECOND);
  const milliseconds = totalMilliseconds % MS_PER_SECOND;
  const totalSeconds = Math.floor(totalMilliseconds / MS_PER_SECOND);
  const secondsPart = totalSeconds % SECONDS_PER_MINUTE;
  const minutesPart = Math.floor(totalSeconds / SECONDS_PER_MINUTE) % SECONDS_PER_MINUTE;
  const hoursPart = Math.floor(totalSeconds / SECONDS_PER_HOUR);

  return [
    padTimePart(hoursPart, 2),
    padTimePart(minutesPart, 2),
    `${padTimePart(secondsPart, 2)}.${padTimePart(milliseconds, TIME_DECIMAL_PLACES)}`,
  ].join(':');
};

export const normalizeVideoTimeRange = ({ durationSeconds, from, to }) => {
  const knownDuration =
    durationSeconds !== undefined && Number.isFinite(durationSeconds) && durationSeconds > 0
      ? durationSeconds
      : undefined;
  const fromSeconds = from === undefined ? 0 : parseVideoTime(from);
  const requestedToSeconds = to === undefined ? knownDuration : parseVideoTime(to);
  if (requestedToSeconds === undefined) {
    throw new Error('Could not determine video duration; pass --to explicitly.');
  }

  if (requestedToSeconds <= fromSeconds) {
    throw new Error('Video range end must be after range start.');
  }

  const toSeconds = knownDuration === undefined
    ? requestedToSeconds
    : Math.min(requestedToSeconds, knownDuration);
  if (toSeconds <= fromSeconds) {
    throw new Error('Video range start must be before video duration.');
  }

  return { fromSeconds, toSeconds };
};
