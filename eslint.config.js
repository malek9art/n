'use strict';
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/**', 'data/**', '.vercel-out/**', '.vercel/**'] },
  js.configs.recommended,
  {
    files: ['server/**/*.js', 'scripts/**/*.js', 'api/**/*.js', 'test/**/*.js', 'eslint.config.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...globals.node } },
    rules: { 'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none' }] },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: {
      ecmaVersion: 2017, sourceType: 'script',
      globals: { ...globals.browser, UI: 'readonly', ICONS: 'readonly', Chart: 'readonly', jsQR: 'readonly', APP_CONFIG: 'readonly', Charts: 'readonly', AccountDef: 'readonly', SurveyLogic: 'readonly', PdfExport: 'readonly', PwaInstall: 'readonly', ImageEditor: 'readonly', EmpAuth: 'readonly' },
    },
    rules: { 'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }] },
  },
  { files: ['public/assets/account-def.js', 'public/assets/survey-logic.js'], languageOptions: { globals: { module: 'writable' } } },
  { files: ['test/ui-check.js', 'test/responsive-check.js', 'test/pdf-check.js', 'test/pwa-check.js'], languageOptions: { globals: { ...globals.browser, Chart: 'readonly' } } },
  {
    files: ['public/employee-sw.js'],
    languageOptions: { globals: { ...globals.serviceworker } },
  },
];
