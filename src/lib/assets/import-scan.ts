import { scanBytes, scannerConfig, ScannerUnavailable } from '@/lib/attachments/scan';
import { recordAudit } from '@/lib/audit/record';
import { getDb } from '@/lib/db';

/**
 * ISS-092 (含複查加固): Scans uploaded Excel workbook bytes with ClamAV before handing them
 * to `xlsx` / property-register / budget-code / employee-directory parsers.
 */
export async function scanAssetImportBytes(input: {
  actorEmployeeId: string;
  fileName: string;
  bytes: Uint8Array;
  auditAction?: string;
  auditEntityType?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  if (input.bytes.byteLength === 0) {
    return { ok: false, error: '匯入檔案內容為空' };
  }

  let scanner;
  try {
    scanner = scannerConfig();
  } catch (err) {
    if (err instanceof ScannerUnavailable) {
      return {
        ok: false,
        error: '檔案安全掃描服務未設定，暫時無法匯入，請聯絡系統管理員',
      };
    }
    throw err;
  }

  const verdict = await scanBytes(input.bytes, scanner);
  if (verdict === 'infected') {
    try {
      await recordAudit(getDb(), {
        actorEmployeeId: input.actorEmployeeId,
        action: input.auditAction ?? 'asset.import_scan_rejected',
        entityType: input.auditEntityType ?? 'asset_import',
        entityId: input.actorEmployeeId,
        details: {
          fileName: input.fileName.slice(0, 150),
          sizeBytes: input.bytes.byteLength,
          verdict,
        },
      });
    } catch {
      /* keep virus block deterministic even if audit fails */
    }
    return {
      ok: false,
      error: '匯入檔案未通過病毒安全掃描，已拒絕處理',
    };
  }

  if (verdict !== 'clean' && verdict !== 'unscanned') {
    return {
      ok: false,
      error: '匯入檔案安全掃描失敗，請稍後再試或聯絡系統管理員',
    };
  }

  return { ok: true };
}

export const scanWorkbookImportBytes = scanAssetImportBytes;
