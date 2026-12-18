// YYYY-MM-DD of a date built from local calendar parts (new Date(y, m, d)).
// Don't use `toISOString().slice(0, 10)`: that's the UTC date.
export const localYmd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Today's date in Thai time, the same day as the backend's bangkokDateKey().
// Not the browser's zone: privacy modes (Brave, Firefox resistFingerprinting)
// report UTC, which made "today" lag a day until 07:00.
export const todayYmd = (d: Date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(d);
