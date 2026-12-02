import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import obsidianmd from 'eslint-plugin-obsidianmd';

export default [
    {
        ignores: [
            'dist/**',
            'node_modules/**',
            'docs/**',
            'tests/**',
            'main.js',
            'rollup.config.js',
            'vitest.config.ts',
            'eslint.config.mjs',
        ],
    },
    ...tseslint.config({
        files: ['src/**/*.ts'],
        extends: [
            js.configs.recommended,
            ...tseslint.configs.recommendedTypeChecked,
        ],
        languageOptions: {
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname,
            },
        },
        rules: {
            'no-console': 'warn',
            '@typescript-eslint/no-unused-vars': [
                'warn',
                {
                    argsIgnorePattern: '^_',
                    varsIgnorePattern: '^_',
                    caughtErrorsIgnorePattern: '^_',
                },
            ],
        },
    }),
    ...obsidianmd.configs.recommended,
    {
        files: ['src/**/*.ts'],
        rules: {
            'obsidianmd/no-static-styles-assignment': 'warn',
            'obsidianmd/prefer-file-manager-trash-file': 'warn',
            // Map View's settings tab uses dynamic list editors and Svelte modals via display().
            'obsidianmd/settings-tab/prefer-setting-definitions': 'off',
        },
    },
];
