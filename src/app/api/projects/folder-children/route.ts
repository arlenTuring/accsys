import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getSystemFeatureFlags } from '@/lib/feature-flags/service';
import { syncSingleFolderFromDrive } from '@/lib/projects/live-drive-sync';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const [employee, featureFlags] = await Promise.all([
    getCurrentEmployee(),
    getSystemFeatureFlags(),
  ]);
  if (!employee) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!featureFlags.project_assistant) {
    return NextResponse.json(
      { error: '專案助手功能目前未獲授權或已關閉，禁止存取。' },
      { status: 403 }
    );
  }

  const folderId = request.nextUrl.searchParams.get('folderId')?.trim();
  const projectId = request.nextUrl.searchParams.get('projectId')?.trim() || undefined;
  if (!folderId) {
    return NextResponse.json({ error: 'missing folderId' }, { status: 400 });
  }

  const viewer = {
    name: employee.name,
    email: employee.email,
    role: employee.role,
    departmentCode: employee.departmentCode,
    departmentName: employee.departmentName,
    isGeneralManager: employee.isGeneralManager,
    isChairman: employee.isChairman,
  };

  const result = await syncSingleFolderFromDrive(folderId, viewer, projectId);
  if (result.errorCode === 'invalid_folder_id') {
    return NextResponse.json({ error: 'invalid_folder_id' }, { status: 400 });
  }
  if (result.errorCode === 'folder_not_registered' || result.errorCode === 'forbidden_project_scope') {
    return NextResponse.json(
      {
        error: result.errorCode,
        message: '此資料夾未登錄於授權專案範圍，或您目前無權檢視該專案／部門機密資料夾。',
      },
      { status: 403 }
    );
  }
  // When personal Google Drive OAuth is not yet linked (`requiresDriveAuth: true`),
  // `syncSingleFolderFromDrive` returns `synced: false, requiresDriveAuth: true` together
  // with any viewer-ACL-filtered baseline `children` without touching any shared Drive credentials.
  return NextResponse.json(result, {
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}
