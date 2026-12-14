import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/?app=accsys',
    name: 'ACCSYS 電子採購與簽核系統',
    short_name: 'ACCSYS',
    description: '台灣智慧駕駛（Turing Drive）內部電子採購、表單簽核與 AI 協作平台',
    start_url: '/tools/ai-chat',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#F6F8FA',
    theme_color: '#FFFFFF',
    categories: ['business', 'productivity', 'finance'],
    icons: [
      {
        src: '/pwa-icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/pwa-icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/pwa-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
    shortcuts: [
      {
        name: '我的待辦與簽核',
        short_name: '待簽核',
        url: '/applications',
        icons: [{ src: '/pwa-icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'AI 智慧助手',
        short_name: 'AI 助手',
        url: '/tools/ai-chat',
        icons: [{ src: '/pwa-icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: '填寫申請表單',
        short_name: '申請表單',
        url: '/forms',
        icons: [{ src: '/pwa-icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: '通知與推播設定',
        short_name: '通知中心',
        url: '/notifications',
        icons: [{ src: '/pwa-icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
    ],
  };
}
