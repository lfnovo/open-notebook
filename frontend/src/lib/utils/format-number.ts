/**
 * Format a count with a K or M suffix and one decimal, e.g. 1.5K or 2.3M.
 * The unit is read from the rounded value, so 999,950 reads "1.0M" and not "1000.0K".
 */
export function formatNumber(num: number): string {
  if (num < 1000) {
    return num.toString()
  }
  const thousands = (num / 1000).toFixed(1)
  if (Number(thousands) < 1000) {
    return `${thousands}K`
  }
  return `${(num / 1000000).toFixed(1)}M`
}
