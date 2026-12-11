import { NextResponse } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { createUploadSession } from '@/lib/attachments/upload-sessions';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const employee = await getCurrentEmployee();
  if (!employee) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'invalid_body' }, { status: 400 });

  const purpose = body.purpose === 'ai_chat' || body.purpose === 'draft' ? body.purpose : 'form';
  const formType = typeof body.formType === 'string' ? body.formType : null;
  const formId = typeof body.formId === 'string' ? body.formId : null;

  // ISS-093 / ISS-104 (複查加固): 分塊上傳建立工作階段前，同步驗證 AI 助手或目標業務模組授權開關
  const { checkAiAssistantFeatureEnabled, checkFeatureEnabledForFormTarget } = await import(
    '@/lib/feature-flags/assert-path'
  );
  if (purpose === 'ai_chat') {
    const aiGate = await checkAiAssistantFeatureEnabled(
      typeof body.source === 'string' ? body.source : null
    );
    if (!aiGate.ok) {
      return NextResponse.json({ error: aiGate.error }, { status: 403 });
    }
  }
  if (formType) {
    const formGate = await checkFeatureEnabledForFormTarget(formType, formId);
    if (!formGate.ok) {
      return NextResponse.json({ error: formGate.error }, { status: 403 });
    }
  }

  // SEC-15: Per-employee upload session creation rate limit
  const rate = await hitRateLimit(
    `upload_session:${employee.id}`,
    RATE_LIMITS.uploadSessionPerEmployee
  );
  if (!rate.allowed) {
    return NextResponse.json(
      { error: '建立上傳工作階段過於頻繁，請稍後再試。', code: 'rate_limited' },
      { status: 429 }
    );
  }

  const result = await createUploadSession({
    actor: { id: employee.id, role: employee.role },
    purpose,
    clientUploadId: String(body.clientUploadId ?? ''),
    fileName: String(body.fileName ?? 'file'),
    declaredSizeBytes: Number(body.declaredSizeBytes),
    declaredMime: typeof body.declaredMime === 'string' ? body.declaredMime : null,
    formType,
    formId,
    conversationId: typeof body.conversationId === 'string' ? body.conversationId : null,
    chunkSizeBytes: typeof body.chunkSizeBytes === 'number' ? body.chunkSizeBytes : undefined,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json(result);
}
