import tseslint from '@typescript-eslint/eslint-plugin'
import tsparser from '@typescript-eslint/parser'
import { readFileSync } from 'node:fs'

const commentRatchet = JSON.parse(readFileSync(new URL('./comment-ratchet.json', import.meta.url), 'utf8'))

const noComments = {
  meta: { type: 'suggestion', schema: [] },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (/^\s*(eslint-|@ts-|global\s)/.test(comment.value) || /^\/\s*<reference/.test(comment.value)) continue
          context.report({
            loc: comment.loc,
            message: 'Comments are banned. Delete it, move the decision to docs/adr/, or file an issue. See /delete-comment.',
          })
        }
      },
    }
  },
}

export default [
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/.omc/**', 'target/**'],
  },
  {
    files: ['**/*.{ts,tsx,js,mjs,cjs}'],
    plugins: { latch: { rules: { 'no-comments': noComments } } },
    rules: { 'latch/no-comments': 'error' },
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
      },
    },
    plugins: { '@typescript-eslint': tseslint },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-console': 'off',
    },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
  },
  ...(commentRatchet.files.length ? [{ files: commentRatchet.files, rules: { 'latch/no-comments': 'off' } }] : []),
]
