import { inArray } from 'drizzle-orm';
import { isUuid } from '@/lib/authz/forms';
import { parseDefinition } from '@/lib/custom-forms/definition';
import { referenceLabels } from '@/lib/custom-forms/queries';
import { allFields, type FieldDef } from '@/lib/custom-forms/schema';
import { maskSensitive } from '@/lib/custom-forms/sensitive';
import type { TableValue } from '@/lib/custom-forms/validate';
import { getDb } from '@/lib/db';
import { formDefinitions, formDefinitionVersions, formSubmissions } from '@/lib/db/schema';
import { formatFieldValue, formatTableCell } from '@/lib/email/submission-detail-html';

const SKIPPED = new Set(['attachments', 'notice', 'money', 'number']);

/**
 * The readable values of each submission (supplier, budget source, project,
 * purpose, …) for keyword search, by submission id. Names are resolved for all
 * submissions at once; sensitive fields stay masked.
 */
export async function loadSubmissionTexts(ids: string[]): Promise<Map<string, string[]>> {
  if (ids.length === 0) return new Map();
  const db = getDb();
  return textsOf(
    await db
      .select({ id: formSubmissions.id, versionId: formSubmissions.versionId, data: formSubmissions.data })
      .from(formSubmissions)
      .where(inArray(formSubmissions.id, ids))
  );
}

/** The same for unsent drafts, read with the published layout of their form. */
export async function loadDraftTexts(
  drafts: ReadonlyArray<{ id: string; formKey: string; data: unknown }>
): Promise<Map<string, string[]>> {
  if (drafts.length === 0) return new Map();
  const published = await getDb()
    .select({ key: formDefinitions.key, versionId: formDefinitions.publishedVersionId })
    .from(formDefinitions)
    .where(inArray(formDefinitions.key, [...new Set(drafts.map((d) => d.formKey))]));
  const versionOf = new Map(published.map((p) => [p.key, p.versionId]));
  return textsOf(
    drafts.flatMap((d) => {
      const versionId = versionOf.get(d.formKey);
      return versionId ? [{ id: d.id, versionId, data: d.data }] : [];
    })
  );
}

async function textsOf(rows: Array<{ id: string; versionId: string; data: unknown }>): Promise<Map<string, string[]>> {
  if (rows.length === 0) return new Map();
  const db = getDb();
  const versions = await db
    .select({ id: formDefinitionVersions.id, schema: formDefinitionVersions.schema, flow: formDefinitionVersions.flow })
    .from(formDefinitionVersions)
    .where(inArray(formDefinitionVersions.id, [...new Set(rows.map((r) => r.versionId))]));
  const definitions = new Map(versions.map((v) => [v.id, parseDefinition(v.schema, v.flow)]));

  const docs = rows.flatMap((row) => {
    const parsed = definitions.get(row.versionId);
    if (!parsed?.ok) return [];
    const data = maskSensitive(parsed.schema, (row.data ?? {}) as Record<string, unknown>);
    return [{ id: row.id, fields: allFields(parsed.schema), data }];
  });

  // Prefix the field ids with the submission so one lookup covers every form.
  const everyField: FieldDef[] = [];
  const everyValue: Record<string, unknown> = {};
  for (const doc of docs) {
    for (const field of doc.fields) {
      const id = `${doc.id}:${field.id}`;
      everyField.push({ ...field, id });
      everyValue[id] = doc.data[field.id];
    }
  }
  const labels = await referenceLabels(everyField, everyValue);

  return new Map(
    docs.map((doc) => [
      doc.id,
      doc.fields
        .flatMap((field) => {
          const value = doc.data[field.id];
          if (SKIPPED.has(field.type) || value === undefined || value === null || value === '') return [];
          if (field.type !== 'table') return [formatFieldValue(field, value, labels, doc.data)];
          const tableRows = (value as TableValue).rows ?? [];
          return tableRows.flatMap((row) =>
            field.columns.filter((c) => !SKIPPED.has(c.type)).map((c) => formatTableCell(c, row[c.id], row, labels))
          );
        })
        .filter((text) => text !== '—' && !isUuid(text)),
    ])
  );
}
