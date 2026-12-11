import { getCandidateDriveWriteTokens } from './drive-doc-writer';
import {
  canViewerAccessScope,
  filterDriveItemsForViewer,
  HISTORICAL_YEAR_GROUPS,
  type AccessScopeLevel,
  type DriveItemKind,
  type HistoricalDriveItem,
  type HistoricalProject,
  type ProjectViewerContext,
} from './historical-projects-data';
import { ingestDriveTreeIntoKnowledgeGraph } from './company-knowledge-graph';

const DRIVE_FILES_ENDPOINT = 'https://www.googleapis.com/drive/v3/files';
const TIMEOUT_MS = 12_000;
const MAX_DEPTH = 5;
const SAFE_DRIVE_FOLDER_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * SEC-09: Tracks subfolders dynamically discovered under registered projects so
 * nested folder expansion remains strictly scoped to its parent registered project
 * and inherits its department/role ACLs (never permitting arbitrary Drive folderId enumeration).
 */
const registeredDynamicProjectFolders = new Map<
  string,
  {
    projectId: string;
    accessScope?: AccessScopeLevel;
    allowedDepartments?: string[];
    allowedRoles?: string[];
  }
>();

function rememberDiscoveredProjectFolders(
  projectId: string,
  items: HistoricalDriveItem[],
  inherited?: {
    accessScope?: AccessScopeLevel;
    allowedDepartments?: string[];
    allowedRoles?: string[];
  }
): void {
  for (const item of items) {
    const scope = {
      projectId,
      accessScope: item.accessScope ?? inherited?.accessScope,
      allowedDepartments: item.allowedDepartments ?? inherited?.allowedDepartments,
      allowedRoles: item.allowedRoles ?? inherited?.allowedRoles,
    };
    if (item.kind === 'folder' && SAFE_DRIVE_FOLDER_ID_RE.test(item.id)) {
      registeredDynamicProjectFolders.set(item.id, scope);
    }
    if (item.children && item.children.length > 0) {
      rememberDiscoveredProjectFolders(projectId, item.children, scope);
    }
  }
}

type RawDriveFile = {
  id: string;
  name: string;
  mimeType: string;
  webViewLink?: string;
  modifiedTime?: string;
  size?: string;
};

/**
 * SEC-09: Resolves a live Google Drive API access token strictly from the
 * signed-in viewer's own AES-256-GCM encrypted personal OAuth token.
 * Shared refresh tokens (`GWS_DRIVE_REFRESH_TOKEN`) and service-account / ADC
 * fallbacks are permanently prohibited so no user can ever read files via a
 * higher-privileged shared identity.
 */
async function getDriveAccessToken(userEmail?: string): Promise<string | null> {
  const cleanEmail = userEmail?.trim().toLowerCase();
  if (!cleanEmail) return null;
  try {
    const candidateTokens = await getCandidateDriveWriteTokens(cleanEmail, {
      currentUserOnly: true,
      includeSlowFallbacks: false,
    });
    if (candidateTokens.length > 0 && candidateTokens[0]) {
      return candidateTokens[0];
    }
  } catch {
    // Return null so callers require personal OAuth authorization
  }
  return null;
}

function mapMimeTypeToKind(mimeType: string, fileName: string): DriveItemKind {
  const lower = fileName.toLowerCase();
  if (mimeType === 'application/vnd.google-apps.folder') return 'folder';
  if (
    mimeType === 'application/vnd.google-apps.spreadsheet' ||
    mimeType.includes('spreadsheet') ||
    mimeType.includes('excel') ||
    lower.endsWith('.xlsx') ||
    lower.endsWith('.xls') ||
    lower.endsWith('.csv')
  ) {
    return 'spreadsheet';
  }
  if (
    mimeType === 'application/vnd.google-apps.presentation' ||
    mimeType.includes('presentation') ||
    mimeType.includes('powerpoint') ||
    lower.endsWith('.pptx') ||
    lower.endsWith('.ppt')
  ) {
    return 'presentation';
  }
  if (
    mimeType === 'application/vnd.google-apps.document' ||
    mimeType.includes('wordprocessingml') ||
    mimeType.includes('msword') ||
    lower.endsWith('.docx') ||
    lower.endsWith('.doc')
  ) {
    return 'document';
  }
  if (mimeType === 'application/pdf' || lower.endsWith('.pdf')) {
    return 'pdf';
  }
  if (mimeType.startsWith('image/')) {
    return 'image';
  }
  if (
    mimeType.startsWith('video/') ||
    mimeType.includes('zip') ||
    mimeType.includes('compressed') ||
    lower.endsWith('.mp4') ||
    lower.endsWith('.mov') ||
    lower.endsWith('.zip')
  ) {
    return 'archive';
  }
  return 'document';
}

function formatKindAndByteSize(kind: DriveItemKind, fileName: string, sizeStr?: string): string | undefined {
  if (kind === 'folder') return undefined;
  const lower = fileName.toLowerCase();
  let formatLabel = '文件';
  if (lower.endsWith('.pdf') || kind === 'pdf') formatLabel = 'PDF';
  else if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv') || kind === 'spreadsheet') formatLabel = '試算表';
  else if (lower.endsWith('.pptx') || lower.endsWith('.ppt') || kind === 'presentation') formatLabel = '簡報';
  else if (lower.endsWith('.docx') || lower.endsWith('.doc')) formatLabel = 'Word';
  else if (lower.endsWith('.md')) formatLabel = 'Markdown';
  else if (lower.endsWith('.txt')) formatLabel = 'TXT';
  else if (lower.endsWith('.png')) formatLabel = 'PNG 圖檔';
  else if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) formatLabel = 'JPG 圖檔';
  else if (lower.endsWith('.mp4') || lower.endsWith('.mov')) formatLabel = 'MP4 影片';
  else if (kind === 'image') formatLabel = '圖檔';
  else if (kind === 'archive') formatLabel = '封存檔';

  if (!sizeStr) return formatLabel;
  const bytes = Number(sizeStr);
  if (!Number.isFinite(bytes) || bytes <= 0) return formatLabel;
  let sizePart: string;
  if (bytes < 1024) sizePart = `${bytes} B`;
  else if (bytes < 1024 * 1024) sizePart = `${(bytes / 1024).toFixed(0)} KB`;
  else sizePart = `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${formatLabel} · ${sizePart}`;
}

function buildDefaultDriveUrl(id: string, kind: DriveItemKind, webViewLink?: string): string {
  if (webViewLink) return webViewLink;
  if (kind === 'folder') return `https://drive.google.com/drive/folders/${id}`;
  return `https://drive.google.com/file/d/${id}/view`;
}

function indexExistingItemsById(items: HistoricalDriveItem[]): Map<string, HistoricalDriveItem> {
  const map = new Map<string, HistoricalDriveItem>();
  function walk(list: HistoricalDriveItem[]) {
    for (const item of list) {
      map.set(item.id, item);
      if (item.children) walk(item.children);
    }
  }
  walk(items);
  return map;
}

async function listFolderChildrenFromDrive(
  folderId: string,
  accessToken: string
): Promise<RawDriveFile[] | null> {
  // SEC-09: Strict Drive ID allowlist prevents Drive `q` filter injection
  if (!SAFE_DRIVE_FOLDER_ID_RE.test(folderId)) {
    return null;
  }
  const url = new URL(DRIVE_FILES_ENDPOINT);
  url.searchParams.set('q', `'${folderId}' in parents and trashed = false`);
  url.searchParams.set('supportsAllDrives', 'true');
  url.searchParams.set('includeItemsFromAllDrives', 'true');
  url.searchParams.set('corpora', 'allDrives');
  url.searchParams.set('pageSize', '200');
  url.searchParams.set('orderBy', 'folder,name');
  url.searchParams.set('fields', 'files(id,name,mimeType,webViewLink,modifiedTime,size)');

  const res = await fetch(url.toString(), {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: 'no-store',
  });

  if (!res.ok) return null;
  const data = (await res.json()) as { files?: RawDriveFile[] };
  return Array.isArray(data.files) ? data.files : null;
}

const CONFIDENTIAL_NAME_PATTERN = /報價|預算|invoice|請款|発注|合約|機密|詢價/i;

async function fetchDriveSubtreeRecursive(
  folderId: string,
  accessToken: string,
  existingMap: Map<string, HistoricalDriveItem>,
  depth: number,
  inherited?: {
    accessScope?: AccessScopeLevel;
    allowedDepartments?: string[];
    allowedRoles?: string[];
  }
): Promise<HistoricalDriveItem[] | null> {
  const rawFiles = await listFolderChildrenFromDrive(folderId, accessToken);
  if (!rawFiles) return null;

  const items: HistoricalDriveItem[] = await Promise.all(
    rawFiles.map(async (raw) => {
      const existing = existingMap.get(raw.id);
      const kind = mapMimeTypeToKind(raw.mimeType, raw.name);
      const updatedAt = raw.modifiedTime
        ? raw.modifiedTime.slice(0, 10)
        : existing?.updatedAt;
      const sizeLabel = formatKindAndByteSize(kind, raw.name, raw.size);

      const isConfidentialName = CONFIDENTIAL_NAME_PATTERN.test(raw.name);
      const resolvedScope: AccessScopeLevel | undefined =
        existing?.accessScope ??
        inherited?.accessScope ??
        (isConfidentialName ? 'confidential' : undefined);
      const resolvedDepts =
        existing?.allowedDepartments ??
        inherited?.allowedDepartments ??
        (resolvedScope === 'confidential' ? ['營業', 'BD', '財務', '總經理'] : undefined);
      const resolvedRoles =
        existing?.allowedRoles ??
        inherited?.allowedRoles ??
        (resolvedScope === 'confidential' ? ['admin', 'finance'] : undefined);

      let children: HistoricalDriveItem[] | undefined = existing?.children;
      if (kind === 'folder' && depth + 1 < MAX_DEPTH) {
        const liveChildren = await fetchDriveSubtreeRecursive(
          raw.id,
          accessToken,
          existingMap,
          depth + 1,
          {
            accessScope: resolvedScope,
            allowedDepartments: resolvedDepts,
            allowedRoles: resolvedRoles,
          }
        );
        if (liveChildren !== null) {
          children = liveChildren;
        }
      }

      return {
        id: raw.id,
        name: raw.name,
        kind,
        driveUrl: buildDefaultDriveUrl(raw.id, kind, raw.webViewLink),
        updatedAt,
        sizeOrNote: sizeLabel ?? (kind === 'folder' ? undefined : existing?.sizeOrNote),
        accessScope: resolvedScope,
        allowedDepartments: resolvedDepts,
        allowedRoles: resolvedRoles,
        editAllowedDepartments: existing?.editAllowedDepartments,
        editAllowedRoles: existing?.editAllowedRoles,
        keyTakeaways: existing?.keyTakeaways,
        ...(children ? { children } : {}),
      };
    })
  );

  return items;
}

/**
 * Fetches the live, up-to-date file & subfolder tree for a specific project directly
 * from Google Drive API v3 (`files.list`), preserving permission rules while immediately
 * picking up any newly added, renamed, or deleted files in Google Drive, and strictly
 * filtering out any confidential/restricted files that the viewer cannot access.
 */
export async function syncProjectFilesFromDrive(
  projectId: string,
  viewer: ProjectViewerContext
): Promise<{
  synced: boolean;
  requiresDriveAuth?: boolean;
  checkedAt: string;
  files: HistoricalDriveItem[];
}> {
  const allProjects: HistoricalProject[] = HISTORICAL_YEAR_GROUPS.flatMap((g) => g.projects);
  const project = allProjects.find((p) => p.id === projectId);
  if (!project) {
    return { synced: false, checkedAt: new Date().toISOString(), files: [] };
  }

  const projectInherited = {
    accessScope: project.accessScope,
    allowedDepartments: project.allowedDepartments,
    allowedRoles: project.allowedRoles,
  };

  // SEC-09: Verify viewer has department / role access to this project BEFORE querying Google Drive
  const projectAccess = canViewerAccessScope(viewer, projectInherited);
  if (!projectAccess.allowed) {
    return { synced: false, checkedAt: new Date().toISOString(), files: [] };
  }

  const accessToken = await getDriveAccessToken(viewer.email);
  if (!accessToken) {
    return {
      synced: false,
      requiresDriveAuth: true,
      checkedAt: new Date().toISOString(),
      files: filterDriveItemsForViewer(project.files, viewer, projectInherited),
    };
  }

  const existingMap = indexExistingItemsById(project.files);
  const liveRootFiles = await fetchDriveSubtreeRecursive(
    project.driveFolderId,
    accessToken,
    existingMap,
    0,
    projectInherited
  );

  // Also expand any curated top-level folders in `project.files` that live outside `project.driveFolderId`
  const liveRootIds = new Set((liveRootFiles ?? []).map((f) => f.id));
  const extraCuratedItems = await Promise.all(
    project.files
      .filter((item) => !liveRootIds.has(item.id))
      .map(async (item) => {
        if (item.kind !== 'folder') return item;
        const subChildren = await fetchDriveSubtreeRecursive(
          item.id,
          accessToken,
          existingMap,
          1,
          {
            accessScope: item.accessScope ?? projectInherited.accessScope,
            allowedDepartments: item.allowedDepartments ?? projectInherited.allowedDepartments,
            allowedRoles: item.allowedRoles ?? projectInherited.allowedRoles,
          }
        );
        if (subChildren && subChildren.length > 0) {
          return { ...item, children: subChildren };
        }
        return item;
      })
  );

  const liveFiles =
    liveRootFiles && liveRootFiles.length > 0
      ? [...liveRootFiles, ...extraCuratedItems]
      : extraCuratedItems.length > 0
      ? extraCuratedItems
      : null;

  if (!liveFiles) {
    return {
      synced: false,
      checkedAt: new Date().toISOString(),
      files: filterDriveItemsForViewer(project.files, viewer, projectInherited),
    };
  }

  rememberDiscoveredProjectFolders(project.id, liveFiles, projectInherited);

  // Automatically ingest newly discovered or updated Drive files into the Company Knowledge Graph
  // and re-optimize graph centrality & IDF index weights.
  ingestDriveTreeIntoKnowledgeGraph(project.id, project.code, liveFiles);

  return {
    synced: true,
    checkedAt: new Date().toISOString(),
    files: filterDriveItemsForViewer(liveFiles, viewer, projectInherited),
  };
}

/**
 * Resolves the registered project owning `folderId` (either root `driveFolderId`,
 * curated `project.files` folder/item, or dynamically discovered subfolder).
 */
function resolveOwnerProjectForFolder(
  folderId: string,
  allProjects: HistoricalProject[],
  requestedProjectId?: string
): {
  project: HistoricalProject;
  existingFolder?: HistoricalDriveItem;
  dynamicScope?: {
    accessScope?: AccessScopeLevel;
    allowedDepartments?: string[];
    allowedRoles?: string[];
  };
} | null {
  const candidates = requestedProjectId
    ? allProjects.filter((p) => p.id === requestedProjectId)
    : allProjects;

  for (const proj of candidates) {
    if (proj.driveFolderId === folderId) {
      return { project: proj };
    }
    const map = indexExistingItemsById(proj.files);
    const hit = map.get(folderId);
    if (hit) {
      return { project: proj, existingFolder: hit };
    }
  }

  const dyn = registeredDynamicProjectFolders.get(folderId);
  if (dyn && (!requestedProjectId || dyn.projectId === requestedProjectId)) {
    const proj = allProjects.find((p) => p.id === dyn.projectId);
    if (proj) {
      return { project: proj, dynamicScope: dyn };
    }
  }

  return null;
}

/**
 * Fetches immediate + nested children for a specific Drive folder ID on demand
 * when a user clicks a folder whose children haven't been loaded yet.
 */
export async function syncSingleFolderFromDrive(
  folderId: string,
  viewer: ProjectViewerContext,
  projectId?: string
): Promise<{
  synced: boolean;
  requiresDriveAuth?: boolean;
  errorCode?: 'invalid_folder_id' | 'folder_not_registered' | 'forbidden_project_scope';
  children: HistoricalDriveItem[];
}> {
  if (!SAFE_DRIVE_FOLDER_ID_RE.test(folderId)) {
    return { synced: false, errorCode: 'invalid_folder_id', children: [] };
  }

  const allProjects: HistoricalProject[] = HISTORICAL_YEAR_GROUPS.flatMap((g) => g.projects);
  const resolved = resolveOwnerProjectForFolder(folderId, allProjects, projectId);

  // SEC-09: Reject arbitrary unregistered Drive folder IDs
  if (!resolved) {
    return { synced: false, errorCode: 'folder_not_registered', children: [] };
  }

  const { project, existingFolder, dynamicScope } = resolved;
  const projectAccess = canViewerAccessScope(viewer, {
    accessScope: project.accessScope,
    allowedDepartments: project.allowedDepartments,
    allowedRoles: project.allowedRoles,
  });
  if (!projectAccess.allowed) {
    return { synced: false, errorCode: 'forbidden_project_scope', children: [] };
  }

  const inherited = {
    accessScope: existingFolder?.accessScope ?? dynamicScope?.accessScope ?? project.accessScope,
    allowedDepartments:
      existingFolder?.allowedDepartments ??
      dynamicScope?.allowedDepartments ??
      project.allowedDepartments,
    allowedRoles:
      existingFolder?.allowedRoles ?? dynamicScope?.allowedRoles ?? project.allowedRoles,
  };

  const folderAccess = canViewerAccessScope(viewer, inherited);
  if (!folderAccess.allowed) {
    return { synced: false, errorCode: 'forbidden_project_scope', children: [] };
  }

  const accessToken = await getDriveAccessToken(viewer.email);
  if (!accessToken) {
    return {
      synced: false,
      requiresDriveAuth: true,
      children: filterDriveItemsForViewer(existingFolder?.children ?? [], viewer, inherited),
    };
  }

  const existingMap = indexExistingItemsById(project.files);
  const liveChildren = await fetchDriveSubtreeRecursive(
    folderId,
    accessToken,
    existingMap,
    MAX_DEPTH - 2,
    inherited
  );

  if (!liveChildren) {
    return {
      synced: false,
      children: filterDriveItemsForViewer(existingFolder?.children ?? [], viewer, inherited),
    };
  }

  rememberDiscoveredProjectFolders(project.id, liveChildren, inherited);

  const liveIds = new Set(liveChildren.map((c) => c.id));
  const preservedExisting = (existingFolder?.children ?? []).filter(
    (ec) => !liveIds.has(ec.id)
  );
  const mergedChildren = [...liveChildren, ...preservedExisting];

  return {
    synced: true,
    children: filterDriveItemsForViewer(mergedChildren, viewer, inherited),
  };
}

