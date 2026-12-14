import { defineConfig } from 'vite'

export default defineConfig(() => {
  const standalone = process.env.VITE_STANDALONE === '1'
  return {
    // Keep the offline client on its existing entry and API contract.
    plugins: standalone ? [] : [{
      name: 'desktop-entry',
      transformIndexHtml: {
        order: 'pre',
        handler: html => html.replace('/src/main.tsx', '/src/desktop.tsx'),
      },
    }],
    base: standalone ? './' : '/',
    publicDir: standalone ? 'public-standalone' : false,
    build: {
      outDir: standalone ? 'dist-standalone' : 'dist',
    },
  }
})
