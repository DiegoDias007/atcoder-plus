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

export function clipDifficulty(raw) {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return raw >= 400 ? Math.round(raw) : Math.round(400 / Math.exp((400 - raw) / 400));
}

export function floorToBucket(
  difficulty,
  bucketSize = DEFAULT_BUCKET_SIZE,
  maxBucketRating = DEFAULT_MAX_BUCKET_RATING
) {
  if (typeof difficulty !== "number" || !Number.isFinite(difficulty)) return null;
  return Math.min(maxBucketRating, Math.max(0, Math.floor(difficulty / bucketSize) * bucketSize));
}

export function getAtCoderRatingTier(rating) {
  const value = typeof rating === "number" && Number.isFinite(rating) ? Math.max(0, rating) : 0;
  return (
    ATCODER_RATING_TIERS.find((t) => value >= t.min && value <= t.max) || ATCODER_RATING_TIERS[7]
  );
}

export function computeYAxisTicks(maxCount, targetTickCount = 6) {
  const safeMax = Math.max(1, Math.ceil(maxCount || 0));
  const rawStep = safeMax / Math.max(1, targetTickCount);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = Math.max(1, Math.round(nice * mag));
  const top = Math.ceil(safeMax / step) * step;
  const ticks = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  return { ticks, top, step };
}

export function buildProblemRatingsBuckets(
  problemIds,
  difficulties,
  { bucketSize = DEFAULT_BUCKET_SIZE, maxBucketRating = DEFAULT_MAX_BUCKET_RATING } = {}
) {
  if (!Array.isArray(problemIds) || !difficulties || typeof difficulties !== "object") {
    return { buckets: [], totalRatedSolved: 0, maxCount: 0 };
  }

  const seen = new Set();
  const counts = new Map();
  let totalRatedSolved = 0;

  for (const id of problemIds) {
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    const clipped = clipDifficulty(difficulties[id]);
    if (clipped == null) continue;
    const bucket = floorToBucket(clipped, bucketSize, maxBucketRating);
    if (bucket == null) continue;
    counts.set(bucket, (counts.get(bucket) || 0) + 1);
    totalRatedSolved += 1;
  }

  if (totalRatedSolved === 0) return { buckets: [], totalRatedSolved: 0, maxCount: 0 };

  let maxCount = 0;
  const buckets = Array.from(counts.keys())
    .sort((a, b) => a - b)
    .map((rating) => {
      const count = counts.get(rating) || 0;
      if (count > maxCount) maxCount = count;
      const tier = getAtCoderRatingTier(rating);
      const isTail = rating >= maxBucketRating;
      return {
        rating,
        label: isTail ? `${rating}+` : String(rating),
        rangeLabel: isTail ? `${rating}+` : `${rating}-${rating + bucketSize - 1}`,
        count,
        tier: tier.name,
        fill: tier.fill,
        stroke: tier.stroke,
      };
    });

  return { buckets, totalRatedSolved, maxCount };
}
