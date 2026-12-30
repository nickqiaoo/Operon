import parser from '@typescript-eslint/parser'
import reactHooks from 'eslint-plugin-react-hooks'

/**
 * Only React's own rules, for the renderer: hooks called wrong, dependencies left
 * out, and the code React Compiler trips over. Style and types are not its job.
 *
 * What was there before these rules is counted per file in eslint-suppressions.json;
 * anything beyond that count fails. Don't add `eslint-disable` for `react-hooks/*`:
 * React Compiler skips a component that has one.
 */
export default [
  {
    files: ['src/**/*.{ts,tsx}'],
    // The fork keeps shadcn's own code: there the rules mostly miss that a value is a ref.
    ignores: ['**/*.test.{ts,tsx}', '**/*.d.ts', 'src/lib/shadcn-react/**'],
    languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: { 'react-hooks': reactHooks },
    // The preset only warns about some of them; a warning is one nobody reads.
    rules: Object.fromEntries(Object.keys(reactHooks.configs.flat.recommended.rules).map((rule) => [rule, 'error'])),
  },
]
