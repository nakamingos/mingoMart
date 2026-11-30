import parser from '@typescript-eslint/parser';

// No rules yet: this only checks that the files parse.
export default [
  {
    files: ['{src,scripts}/**/*.ts'],
    languageOptions: { parser, sourceType: 'module' },
  },
];
