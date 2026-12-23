export type ThemeMode = 'light' | 'dark' | 'system';

export const DAINAS_TOKENS = {
  brand: {
    name: '6DAiNAS Cloud',
    tagline: 'Your Data. Your AI. Your Cloud.',
    accentLight: '#006EBB',
    accentDark: '#26B4FF',
    neonGlow: '#00A8FF'
  },
  typography: {
    fontSans: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    fontMono: 'ui-monospace, SFMono-Regular, "Cascadia Code", Consolas, monospace'
  },
  breakpoints: {
    mobileMax: 639,
    tabletMax: 1023,
    laptopMax: 1366
  },
  spacing: {
    xs: '0.25rem',
    sm: '0.5rem',
    md: '0.875rem',
    lg: '1.25rem',
    xl: '1.75rem',
    xxl: '2.5rem'
  },
  radii: {
    sm: '6px',
    md: '10px',
    lg: '14px',
    pill: '9999px'
  }
} as const;
