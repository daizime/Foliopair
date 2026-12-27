import tseslint from 'typescript-eslint'
import hooks from 'eslint-plugin-react-hooks'
export default tseslint.config(
  { ignores: [
    'node_modules/**', '.cache/**', 'out/**', 'release/**', 'dist/**', 'src/renderer/public/pdfjs/**',
    'test-results/**', 'playwright-report/**', '项目管理/**',
    // 展示站的产物、PDF.js 分发资源及冻结的旧版副本。站点手写代码仍参与检查。
    'site/dist/**', 'site/public/pdfjs/**', 'site/vendor/v0.2.1/**'
  ] },
  ...tseslint.configs.recommended,
  { files: ['**/*.{ts,tsx}'], rules: { '@typescript-eslint/no-explicit-any': 'error' } },
  { files: ['src/renderer/src/**/*.{ts,tsx}'], plugins: { 'react-hooks': hooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' } }
)
