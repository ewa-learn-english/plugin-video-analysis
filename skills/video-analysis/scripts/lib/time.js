import {
  MS_PER_SECOND,
  SECONDS_PER_HOUR,
  SECONDS_PER_MINUTE,
  TIME_DECIMAL_PLACES,
} from './constants.js';

const THREE_TIME_PARTS = 3;

const padTimePart = (value, width) => String(value).padStart(width, '0');

const parsePositiveNumber = (value, original) => {
  const parsed = Number(value.trim());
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

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error('Invalid empty video timestamp.');
  }

  const parts = trimmed.split(':');
  if (parts.length === 1) {
    return parsePositiveNumber(parts[0] ?? '', trimmed);
  }

  if (parts.length === 2) {
    return parsePositiveNumber(parts[0] ?? '', trimmed) * SECONDS_PER_MINUTE
      + parsePositiveNumber(parts[1] ?? '', trimmed);
  }

  if (parts.length === THREE_TIME_PARTS) {
    return parsePositiveNumber(parts[0] ?? '', trimmed) * SECONDS_PER_HOUR
      + parsePositiveNumber(parts[1] ?? '', trimmed) * SECONDS_PER_MINUTE
      + parsePositiveNumber(parts[2] ?? '', trimmed);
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
  const fromSeconds = from === undefined ? 0 : parseVideoTime(from);
  const toSeconds = to === undefined ? durationSeconds : parseVideoTime(to);
  if (toSeconds !== undefined && toSeconds <= fromSeconds) {
    throw new Error('Video range end must be after range start.');
  }

  return { fromSeconds, toSeconds };
};
