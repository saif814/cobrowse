/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#f5f4f0',
        surface: '#ffffff',
        sunken: '#ebe9e2',
        ink: '#16181b',
        muted: '#67665f',
        line: '#d9d6cc',
        accent: { DEFAULT: '#0b6e4f', strong: '#085640', soft: '#e1efe9' },
        danger: '#b42318',
        night: '#15171a',
        night2: '#1d2024',
        night3: '#262a2f',
      },
      fontFamily: {
        sans: ['"IBM Plex Sans"', 'ui-sans-serif', 'system-ui', '"Segoe UI"', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', '"Cascadia Mono"', 'Consolas', 'monospace'],
      },
      boxShadow: { card: 'none' },
      borderRadius: { sm: '2px', DEFAULT: '3px', md: '4px', lg: '4px' },
    },
  },
  plugins: [],
};