import { NextResponse } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { heicToJpeg, officeToPdf } from '@/lib/attachments/derivatives';
import { scanBytes, scannerConfig } from '@/lib/attachments/scan';
import { sniffAllowedType, validateAttachmentFile } from '@/lib/attachments/validate';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const refuse = (status: number, message: string) =>
  NextResponse.json({ message }, { status, headers: { 'Cache-Control': 'private, no-store' } });

/**
 * Converts a file picked in a form, before it is submitted, into something the
 * browser can show: Word / Excel to PDF, HEIC to JPEG. Nothing is stored; the
 * result goes back only to the person who sent the file.
 */
export async function POST(request: Request) {
  const employee = await getCurrentEmployee();
  if (!employee) return refuse(401, '請重新登入後再試');
  const rate = await hitRateLimit(`attachment_preview:${employee.id}`, RATE_LIMITS.attachmentPreviewPerEmployee);
  if (!rate.allowed) return refuse(429, '預覽次數過於頻繁，請稍後再試');

  const file = await request.formData().then(
    (form) => form.get('file'),
    () => null
  );
  if (!(file instanceof File)) return refuse(400, '無法讀取檔案');
  const size = validateAttachmentFile({ sizeBytes: file.size });
  if (!size.ok) return refuse(400, size.error);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffAllowedType(bytes);
  const isHeic = mime === 'image/heic' || mime === 'image/heif';
  const isOffice =
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (!isHeic && !isOffice) return refuse(415, '此格式無法站內預覽');

  try {
    const verdict = await scanBytes(bytes, scannerConfig());
    if (verdict === 'infected') return refuse(422, '檔案未通過安全掃描，無法預覽');
    if (verdict === 'scan_failed') return refuse(503, '安全掃描暫時無法使用，請稍後再試');
  } catch (err) {
    console.error('[attachments] preview refused:', (err as Error).message);
    return refuse(503, '附件掃描服務未設定，暫時無法預覽，請聯絡系統管理員');
  }

  const out = isHeic ? await heicToJpeg(bytes) : await officeToPdf(bytes, file.name);
  if (!out) return refuse(422, '無法轉換此檔案的預覽，請確認檔案沒有損毀或設定密碼');
  return new NextResponse(new Uint8Array(out), {
    headers: {
      'Content-Type': isHeic ? 'image/jpeg' : 'application/pdf',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}
