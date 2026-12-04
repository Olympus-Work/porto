// Local-time YYYY-MM-DD. Don't use `toISOString().slice(0, 10)` for "today" —
// that's the UTC date, which lags a day behind until 07:00 in UTC+7 (Bangkok).
export const localYmd = (d: Date = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
