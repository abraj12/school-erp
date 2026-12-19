import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

/** Import paths a part of the repository must not reach into. */
const boundary = (patterns) => ({
  rules: { 'no-restricted-imports': ['error', { patterns }] },
});

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/.next/**', '**/.turbo/**', '**/generated/**', '**/test-results/**', '**/playwright-report/**', '**/next-env.d.ts'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
      '@typescript-eslint/consistent-type-imports': 'off',
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly', Buffer: 'readonly', fetch: 'readonly', setTimeout: 'readonly', URL: 'readonly' },
    },
  },
  // Metro reads its settings as a CommonJS file.
  {
    files: ['apps/mobile/metro.config.js'],
    languageOptions: { sourceType: 'commonjs', globals: { require: 'readonly', module: 'writable', __dirname: 'readonly' } },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['apps/api/jest.config.js', 'apps/api/test/support/*.js'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  // Shared contracts are used by the browser: no server code.
  {
    files: ['packages/contracts/src/**/*.ts'],
    ...boundary([{ group: ['@nestjs/*', '@prisma/*', 'node:*', '**/apps/**'], message: 'Contracts are shared with the browser and may depend only on zod.' }]),
  },
  // The web app talks to the API over HTTP and shares types only through @erp/contracts.
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'no-restricted-imports': ['error', { patterns: [{ group: ['**/api/src/**', '@erp/api', '@erp/api/*', '@prisma/*'], message: 'The web app must not import server code. Share types through @erp/contracts.' }] }],
    },
  },
  // Services hold business logic and must not depend on the HTTP layer.
  {
    files: ['apps/api/src/modules/**/application/**/*.ts', 'apps/api/src/modules/**/*.service.ts'],
    ...boundary([{ group: ['**/http/*.controller.js', '**/*.controller.js'], message: 'Services must not import controllers.' }]),
  },
  // Code shared by every module must not know about any particular module.
  {
    files: ['apps/api/src/common/**/*.ts'],
    ...boundary([{ group: ['**/modules/**'], message: 'common/ must not depend on feature modules.' }]),
  },
);
