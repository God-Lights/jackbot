/** KST 기준 시각. 반환값의 UTC 필드를 KST로 읽는다. */
const kst = (ms: number) => new Date(ms + 9 * 3600_000);

/** KST 날짜 YYYYMMDD. */
export const kstDate = (ms = Date.now(), addDays = 0) =>
  kst(ms + addDays * 86400_000).toISOString().slice(0, 10).replaceAll("-", "");
export const kstHour = (ms: number) => kst(ms).getUTCHours();
export const kstMinute = (ms: number) => kst(ms).getUTCMinutes();
export const kstMs = (date: string, hhmm: string) =>
  Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${hhmm}:00+09:00`);

export const pretty = (date: string) => `${Number(date.slice(4, 6))}월 ${Number(date.slice(6, 8))}일`;
export const p = (n: number) => `${n.toLocaleString("ko-KR")}P`;

/** 편향 없는 0..n-1 난수. */
export function rand(n: number): number {
  const limit = Math.floor(2 ** 32 / n) * n;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf);
  while (buf[0]! >= limit);
  return buf[0]! % n;
}
export const pick = <T>(xs: readonly T[]): T => xs[rand(xs.length)]!;
export const nonce = () => crypto.randomUUID().slice(0, 13);
