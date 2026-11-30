export function karivGmcQuotaThreshold(value = process.env.GMC_QUOTA_THRESHOLD): number {
  if (value === undefined) return 10_000;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error("GMC_QUOTA_THRESHOLD must be a positive whole number.");
  }
  return Number(value);
}
