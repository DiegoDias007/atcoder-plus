export const DEFAULT_BUCKET_SIZE = 100;
export const DEFAULT_MAX_BUCKET_RATING = 3600;

export const ATCODER_RATING_TIERS = [
  { name: "gray", min: 0, max: 399, fill: "#cccccc", stroke: "#444444" },
  { name: "brown", min: 400, max: 799, fill: "#c69c72", stroke: "#444444" },
  { name: "green", min: 800, max: 1199, fill: "#77ff77", stroke: "#333333" },
  { name: "cyan", min: 1200, max: 1599, fill: "#77ddbb", stroke: "#333333" },
  { name: "blue", min: 1600, max: 1999, fill: "#aaaaff", stroke: "#333333" },
  { name: "yellow", min: 2000, max: 2399, fill: "#f2df74", stroke: "#333333" },
  { name: "orange", min: 2400, max: 2799, fill: "#ffcc88", stroke: "#333333" },
  { name: "red", min: 2800, max: Number.POSITIVE_INFINITY, fill: "#ff7777", stroke: "#333333" },
];

/**
 * Apply AtCoder Problems' standard non-negative difficulty transform.
 * Raw difficulties below 400 are mapped smoothly into (0, 400).
 */
export function clipDifficulty(rawDifficulty) {
  if (typeof rawDifficulty !== "number" || !Number.isFinite(rawDifficulty)) {
    return null;
  }
  if (rawDifficulty >= 400) {
    return Math.round(rawDifficulty);
  }
  return Math.round(400 / Math.exp((400 - rawDifficulty) / 400));
}

/**
 * Floor a clipped difficulty into its bucket (default 100), capping the tail at `maxBucketRating`
 * so every bucket stays strictly inside a single AtCoder color tier and extreme outliers group cleanly.
 */
export function floorToBucket(
  difficulty,
  bucketSize = DEFAULT_BUCKET_SIZE,
  maxBucketRating = DEFAULT_MAX_BUCKET_RATING
) {
  if (typeof difficulty !== "number" || !Number.isFinite(difficulty)) {
    return null;
  }
  const floored = Math.max(0, Math.floor(difficulty / bucketSize) * bucketSize);
  return Math.min(maxBucketRating, floored);
}

/**
 * Return the AtCoder rating tier metadata for a given rating value.
 */
export function getAtCoderRatingTier(rating) {
  const value = typeof rating === "number" && Number.isFinite(rating) ? Math.max(0, rating) : 0;
  for (const tier of ATCODER_RATING_TIERS) {
    if (value >= tier.min && value <= tier.max) {
      return tier;
    }
  }
  return ATCODER_RATING_TIERS[ATCODER_RATING_TIERS.length - 1];
}

/**
 * Compute nice Y-axis tick values from 0 up to at least `maxCount`.
 */
export function computeYAxisTicks(maxCount, targetTickCount = 6) {
  const safeMax = Math.max(1, Math.ceil(maxCount || 0));
  const rawStep = safeMax / Math.max(1, targetTickCount);
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;

  let niceNormalized = 1;
  if (normalized <= 1) niceNormalized = 1;
  else if (normalized <= 2) niceNormalized = 2;
  else if (normalized <= 2.5) niceNormalized = 2.5;
  else if (normalized <= 5) niceNormalized = 5;
  else niceNormalized = 10;

  const step = Math.max(1, Math.round(niceNormalized * magnitude));
  const top = Math.ceil(safeMax / step) * step;
  const ticks = [];
  for (let v = 0; v <= top; v += step) {
    ticks.push(v);
  }
  return { ticks, top, step };
}

/**
 * Aggregate unique solved problem IDs into 100-point difficulty buckets (sorted ascending),
 * omitting problems without a Kenkoooo difficulty estimate and skipping empty buckets.
 */
export function buildProblemRatingsBuckets(
  problemIds,
  difficulties,
  { bucketSize = DEFAULT_BUCKET_SIZE, maxBucketRating = DEFAULT_MAX_BUCKET_RATING } = {}
) {
  if (!Array.isArray(problemIds) || !difficulties || typeof difficulties !== "object") {
    return { buckets: [], totalRatedSolved: 0, maxCount: 0 };
  }

  const seen = new Set();
  const countsByBucket = new Map();
  let totalRatedSolved = 0;

  for (const problemId of problemIds) {
    if (typeof problemId !== "string" || !problemId || seen.has(problemId)) continue;
    seen.add(problemId);

    const rawDifficulty = difficulties[problemId];
    const clipped = clipDifficulty(rawDifficulty);
    if (clipped == null) continue;

    const bucket = floorToBucket(clipped, bucketSize, maxBucketRating);
    if (bucket == null) continue;

    countsByBucket.set(bucket, (countsByBucket.get(bucket) || 0) + 1);
    totalRatedSolved += 1;
  }

  if (totalRatedSolved === 0) {
    return { buckets: [], totalRatedSolved: 0, maxCount: 0 };
  }

  const sortedRatings = Array.from(countsByBucket.keys()).sort((a, b) => a - b);
  const buckets = [];
  let maxCount = 0;
  for (const rating of sortedRatings) {
    const count = countsByBucket.get(rating) || 0;
    if (count > maxCount) maxCount = count;
    const tier = getAtCoderRatingTier(rating);
    const isTail = rating >= maxBucketRating;
    buckets.push({
      rating,
      label: isTail ? `${rating}+` : String(rating),
      rangeLabel: isTail ? `${rating}+` : `${rating}-${rating + bucketSize - 1}`,
      count,
      tier: tier.name,
      fill: tier.fill,
      stroke: tier.stroke,
    });
  }

  return { buckets, totalRatedSolved, maxCount };
}
