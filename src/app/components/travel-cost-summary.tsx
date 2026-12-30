import { centsToNumber } from '@/lib/money';
import type { TravelCostGroupedSummary } from '@/lib/travel-expenses/grouping';

const cell = 'border border-td-border-strong px-2.5 py-2 text-center whitespace-nowrap';
const amount = (n: number) => n.toLocaleString('zh-TW', { maximumFractionDigits: 2 });

/** 合計 table of the 出差報告暨旅費報支單: one column per category. With `onPick`, a heading adds a row or jumps to the rows. */
export function TravelCostSummary<TRow>({
  grouped,
  total = centsToNumber(grouped.grandTotalCents),
  onPick,
}: {
  grouped: TravelCostGroupedSummary<TRow>;
  total?: number;
  onPick?: (category: string, hasRows: boolean) => void;
}) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-td-blue-dark">合計</h3>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] border-collapse bg-white text-sm print:min-w-0">
          <thead>
            <tr className="bg-[#F3F7FF] text-xs font-semibold text-td-blue-dark">
              <th className={cell}>項目 / 類別</th>
              {grouped.groups.map((g) => (
                <th key={g.category} className={cell}>
                  {onPick ? (
                    <button
                      type="button"
                      onClick={() => onPick(g.category, g.entries.length > 0)}
                      className="hover:text-td-blue hover:underline"
                      title={g.entries.length > 0 ? `跳至明細` : `新增一筆「${g.category}」`}
                    >
                      {g.category}
                    </button>
                  ) : (
                    g.category
                  )}
                </th>
              ))}
              <th className={cell}>總計</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th className={`${cell} bg-[#F3F7FF] text-xs font-semibold text-td-blue-dark`}>原始申請金額</th>
              {grouped.groups.map((g) => (
                <td
                  key={g.category}
                  className={`${cell} font-mono tabular-nums ${
                    g.subtotalCents > 0 ? 'font-semibold text-td-blue-dark' : 'text-td-muted'
                  }`}
                >
                  {amount(g.subtotalNumber)}
                </td>
              ))}
              <td className={`${cell} font-mono font-bold tabular-nums text-td-blue`}>{amount(total)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
