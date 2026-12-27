import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
export default defineConfig({
  main: {},
  preload: { build: { externalizeDeps: false, isolatedEntries: true, rollupOptions: {
    input: { index: resolve('src/preload/index.ts'), validation: resolve('src/preload/validation.ts') },
    output: { format: 'cjs', entryFileNames: '[name].js', codeSplitting: false }
  } } },
  renderer: {
    html: { cspNonce: 'paperflow-dev' },
    build: { rollupOptions: { input: { index: resolve('src/renderer/index.html'), validation: resolve('src/renderer/validation.html') } } },
    resolve: { alias: { '@renderer': resolve('src/renderer/src') } },
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
    plugins: [react(), tailwindcss(), {
      name: 'foliopair-validation-isolation',
      apply: 'build',
      // 校验窗口只有校验桥。对实际产物检查传递依赖，防止分包变化引入工作台副作用。
      generateBundle(_options, bundle) {
        const entries = Object.values(bundle).filter(chunk => chunk.type === 'chunk' && chunk.isEntry)
        const entry = entries.find(chunk => chunk.type === 'chunk' && chunk.name === 'validation')
        if (!entry) this.error('未找到 PDF 校验入口。')
        const pending = [entry.fileName]
        const visited = new Set<string>()
        for (const name of pending) {
          if (visited.has(name)) continue
          visited.add(name)
          const chunk = bundle[name]
          if (chunk?.type !== 'chunk') continue
          if (chunk.moduleIds.some(id => /[\\/]renderer[\\/]src[\\/](?:main|App)\.tsx$/.test(id))) {
            this.error('PDF 校验窗口依赖了主工作台，禁止加载该产物。')
          }
          pending.push(...chunk.imports)
        }
      }
    }]
  }
})
