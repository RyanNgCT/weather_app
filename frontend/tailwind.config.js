/** @type {import('tailwindcss').Config} */
export default {
  content: {
    relative: true,
    files: ['./index.html', './src/**/*.{ts,tsx}'],
  },
  theme: {
    extend: {
      colors: {
        // Preserve Apple's white text; light themes can raise muted text contrast.
        ink: 'rgb(var(--weather-ink, 255 255 255) / calc(<alpha-value> * var(--weather-ink-scale, 1) + var(--weather-ink-offset, 0)))',
        line: 'rgb(var(--weather-line, 255 255 255) / calc(<alpha-value> * var(--weather-line-scale, 1) + var(--weather-line-offset, 0)))',
        sky: {
          50: '#f0f9ff',
          100: '#e0f2fe',
          500: '#0ea5e9',
          700: '#0369a1',
        },
      },
    },
  },
  plugins: [],
};
