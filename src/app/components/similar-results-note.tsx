/** Shown when no document matches the keyword exactly and near matches are listed instead. */
export function SimilarResultsNote({ query }: { query: string }) {
  return (
    <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      找不到完全符合「{query.trim()}」的單據，以下是相近的結果。
    </p>
  );
}
