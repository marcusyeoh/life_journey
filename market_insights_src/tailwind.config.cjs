/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        mono: ['"Geist Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
      },
      keyframes: {
        drawerSlideIn: {
          from: { transform: 'translate3d(100%, 0, 0)' },
          to: { transform: 'translate3d(0, 0, 0)' },
        },
        drawerSlideOut: {
          from: { transform: 'translate3d(0, 0, 0)' },
          to: { transform: 'translate3d(100%, 0, 0)' },
        },
        drawerSheetIn: {
          from: { transform: 'translate3d(0, 100%, 0)' },
          to: { transform: 'translate3d(0, 0, 0)' },
        },
        drawerSheetOut: {
          from: { transform: 'translate3d(0, 0, 0)' },
          to: { transform: 'translate3d(0, 100%, 0)' },
        },
        fadeIn: {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        fadeOut: {
          from: { opacity: '1' },
          to: { opacity: '0' },
        },
      },
      animation: {
        drawerSlideIn: 'drawerSlideIn 280ms cubic-bezier(0.22, 1, 0.36, 1) forwards',
        drawerSlideOut: 'drawerSlideOut 200ms cubic-bezier(0.4, 0, 1, 1) forwards',
        drawerSheetIn: 'drawerSheetIn 320ms cubic-bezier(0.22, 1, 0.36, 1) forwards',
        drawerSheetOut: 'drawerSheetOut 220ms cubic-bezier(0.4, 0, 1, 1) forwards',
        fadeIn: 'fadeIn 240ms ease-out forwards',
        fadeOut: 'fadeOut 200ms ease-in forwards',
      },
    },
  },
  plugins: [],
};
