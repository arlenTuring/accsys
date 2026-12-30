import { describeCompanyDocuments, type CompanyDocumentRow } from '@/lib/case-tracking/all-documents';
import { normalize } from '@/lib/case-tracking/keyword';
import { loadSubmissionTexts } from '@/lib/case-tracking/submission-texts';

/** Names of suppliers, colleagues and projects inside a document may be corrected later: read them again after this. */
const MAX_AGE_MS = 10 * 60_000;

/**
 * The normalized search text of finished documents. Reading all of it takes megabytes and most of a second,
 * and it no longer changes, so it is kept; `rowVersion` tells when the stored row did change after all.
 * shortcut: held in the memory of one process (about 2 KB per document), move to a database text index beyond 50,000 documents.
 */
const finished = new Map<string, { rowVersion: string; readAt: number; fields: string[] }>();
let reading: Promise<unknown> = Promise.resolve();

const known = (row: CompanyDocumentRow) => {
  const entry = finished.get(row.id);
  return entry && entry.rowVersion === row.rowVersion && Date.now() - entry.readAt < MAX_AGE_MS ? entry.fields : null;
};
const isFinished = (row: CompanyDocumentRow) =>
  Boolean(row.rowVersion) && (row.status === 'approved' || row.status === 'withdrawn');

/** Everything a keyword can match in each document, by document id, already normalized. */
export async function caseSearchFields(rows: CompanyDocumentRow[]): Promise<Map<string, string[]>> {
  const settled = rows.filter(isFinished);
  // One reader at a time: when many people search at once, the first fills the index for the others.
  let filled: Promise<unknown> | undefined;
  if (settled.some((row) => !known(row))) {
    filled = reading.then(async () => {
      const missing = settled.filter((row) => !known(row));
      const fields = await readFields(missing);
      for (const row of missing) {
        finished.set(row.id, { rowVersion: row.rowVersion!, readAt: Date.now(), fields: fields.get(row.id) ?? [] });
      }
    });
    reading = filled.catch(() => undefined);
  }
  const [open] = await Promise.all([readFields(rows.filter((row) => !isFinished(row))), filled]);
  return new Map(rows.map((row) => [row.id, open.get(row.id) ?? finished.get(row.id)?.fields ?? []]));
}

async function readFields(rows: CompanyDocumentRow[]): Promise<Map<string, string[]>> {
  if (rows.length === 0) return new Map();
  const [documents, texts] = await Promise.all([
    describeCompanyDocuments(rows),
    loadSubmissionTexts(rows.filter((d) => d.formType === 'custom').map((d) => d.id)),
  ]);
  return new Map(
    documents.map((doc) => [
      doc.id,
      [
        ...new Set(
          [
            doc.caseNumber,
            doc.procurementCaseNumber ?? '',
            doc.formLabel,
            doc.categoryLabel,
            doc.applicantName,
            doc.departmentName,
            doc.departmentCode,
            doc.summary,
            doc.currentNodeLabel ?? '',
            ...doc.pendingApproverNames,
            ...(doc.progress?.steps.flatMap((s) => [s.label, s.name ?? '']) ?? []),
            ...(texts.get(doc.id) ?? []),
          ].map(normalize)
        ),
      ].filter(Boolean),
    ])
  );
}
