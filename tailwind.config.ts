import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        td: {
          mark: '#265BA5',
          'mark-dark': '#1D4B8F',
          'mark-bright': '#1964C8',
          blue: '#155EEF',
          'blue-hover': '#0F4BC4',
          'blue-active': '#0B3A9E',
          'blue-dark': '#0F2544',
          'blue-light': '#EFF6FF',
          apex: '#E8A838',
          'apex-dark': '#C8871E',
          'apex-light': '#FEF6E8',
          accent: '#155EEF',
          text: '#0F2544',
          ink: '#1E293B',
          body: '#334155',
          canvas: '#F6F8FA',
          rail: '#F1F4F8',
          surface: '#F6F8FA',
          container: '#FFFFFF',
          subtle: '#F8FAFC',
          line: '#F1F5F9',
          border: '#E2E8F0',
          'border-strong': '#CBD5E1',
          hover: '#94A3B8',
          muted: '#526075',
          faint: '#64748B',
        },
        status: {
          pending: '#1558B0',
          approved: '#047857',
          returned: '#B45309',
          withdrawn: '#475569',
        },
      },
      fontFamily: {
        sans: ['var(--font-inter)', 'var(--font-noto)', 'system-ui', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(15, 37, 68, 0.04)',
        drawer: '-8px 0 28px rgba(15, 37, 68, 0.10)',
        nav: '0 1px 0 rgba(15, 37, 68, 0.07)',
      },
      borderRadius: {
        card: '8px',
      },
      backgroundImage: {
        'login-grid':
          'linear-gradient(to right, rgba(15, 37, 68, 0.035) 1px, transparent 1px), linear-gradient(to bottom, rgba(15, 37, 68, 0.035) 1px, transparent 1px)',
      },
      backgroundSize: {
        grid: '40px 40px',
      },
    },
  },
  plugins: [],
};

export default config;
