/** Today's date (YYYY-MM-DD) in Bangkok; snapshot days roll over at Bangkok midnight. */
export function bangkokDateKey(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(
    d,
  );
}
