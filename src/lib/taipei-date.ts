/** Today's date in Asia/Taipei as YYYY-MM-DD (business dates follow the Taipei calendar). */
export function taipeiToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

type TaipeiParts = { year: string; month: string; day: string; hour: string; minute: string; second: string };

function taipeiParts(d: Date): TaipeiParts | null {
  if (Number.isNaN(d.getTime())) return null;
  // Use en-US + formatToParts so Node／Browser ICU 不會因 zh-TW 標點／空白差異造成 Hydration mismatch。
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  let hour = get('hour');
  // Some ICU builds emit "24" for midnight under hour12:false.
  if (hour === '24') hour = '00';
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: get('minute'),
    second: get('second'),
  };
}

/**
 * ISS-023／040／055／091: SSR／CSR 共用的台北時區格式化，避免 Hydration mismatch 與午夜 `24:xx` ICU 差異。
 * 輸出為固定 ASCII（`YYYY-MM-DD HH:mm:ss`／`YYYY-MM-DD HH:mm`／`YYYY-MM-DD`／`MM/DD HH:mm`／`HH:mm:ss`），不依賴執行環境預設 locale。
 */
export function formatTaipeiDateTime(
  input: string | Date | number | null | undefined,
  style: 'datetime' | 'minute' | 'date' | 'short' | 'time' = 'datetime'
): string {
  if (input === null || input === undefined || input === '') return '';
  const d = typeof input === 'string' || typeof input === 'number' ? new Date(input) : input;
  const p = taipeiParts(d);
  if (!p) return '';
  if (style === 'time') return `${p.hour}:${p.minute}:${p.second}`;
  if (style === 'short') return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
  if (style === 'minute') return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  if (style === 'date') return `${p.year}-${p.month}-${p.day}`;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
