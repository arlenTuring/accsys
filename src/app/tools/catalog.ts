export type ToolDefinition = {
  id: string;
  href: string;
  title: string;
  description: string;
  status: 'ready' | 'soon';
  badge: string;
};

/** 工具區目錄：AI 助手與專案助手皆已提升為左側主導覽，此處集中一般員工操作教學與實用輔助工具 */
export const TOOL_CATALOG: ToolDefinition[] = [
  {
    id: 'staff-guide',
    href: '/tools/guide',
    title: '操作教學',
    description: '依角色顯示圖解流程與 Q&A。',
    status: 'ready',
    badge: '圖解教學',
  },
  {
    id: 'pdf-editor',
    href: '/tools/pdf-editor',
    title: 'PDF 編輯器',
    description: '簽名、文字註解與拆分匯出。',
    status: 'ready',
    badge: '可用',
  },
  {
    id: 'cad-3d-viewer',
    href: '/tools/3d-viewer',
    title: '3D 模型檢視器（3DXML / CAD）',
    description: '本機開啟 3DXML、STEP、IGES、GLB、STL，支援量測、剖面與轉檔。',
    status: 'ready',
    badge: '本機零上傳',
  },
  {
    id: 'coming-soon',
    href: '#',
    title: '更多工具',
    description: '擴充功能即將推出。',
    status: 'soon',
    badge: '即將推出',
  },
];
