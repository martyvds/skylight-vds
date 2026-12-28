import type { Config } from 'tailwindcss';

// Tailwind CSS v3 on purpose: v4 output relies on @layer, @property and
// color-mix(), none of which work in Chrome/WebView 95.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'Roboto', '"Segoe UI"', 'system-ui', 'sans-serif'],
      },
      colors: {
        ink: {
          950: '#070a14',
          900: '#0b1020',
          800: '#121a30',
        },
        accent: '#7c9cff',
      },
      spacing: {
        touch: '48px',
      },
      minHeight: { touch: '48px' },
      minWidth: { touch: '48px' },
    },
  },
  plugins: [],
} satisfies Config;
