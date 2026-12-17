// Flat ESLint configuration (ESM) for VLSI Hub (React + Node + Browser).
// Note: eslint is not installed in offline environments; scripts/lint-check.mjs
// provides zero-dependency syntax, JSX, import, and style enforcement.

const browserGlobals = {
  AbortController: "readonly",
  Blob: "readonly",
  CompressionStream: "readonly",
  CustomEvent: "readonly",
  DecompressionStream: "readonly",
  Event: "readonly",
  File: "readonly",
  FileReader: "readonly",
  FormData: "readonly",
  Headers: "readonly",
  IDBKeyRange: "readonly",
  MessageChannel: "readonly",
  Request: "readonly",
  Response: "readonly",
  TextDecoder: "readonly",
  TextEncoder: "readonly",
  URL: "readonly",
  URLSearchParams: "readonly",
  WebSocket: "readonly",
  Worker: "readonly",
  atob: "readonly",
  btoa: "readonly",
  cancelAnimationFrame: "readonly",
  clearInterval: "readonly",
  clearTimeout: "readonly",
  console: "readonly",
  crypto: "readonly",
  document: "readonly",
  fetch: "readonly",
  globalThis: "readonly",
  indexedDB: "readonly",
  localStorage: "readonly",
  navigator: "readonly",
  performance: "readonly",
  queueMicrotask: "readonly",
  requestAnimationFrame: "readonly",
  sessionStorage: "readonly",
  setInterval: "readonly",
  setTimeout: "readonly",
  structuredClone: "readonly",
  window: "readonly",
};

const nodeGlobals = {
  AbortController: "readonly",
  Buffer: "readonly",
  CompressionStream: "readonly",
  DecompressionStream: "readonly",
  Headers: "readonly",
  Request: "readonly",
  Response: "readonly",
  TextDecoder: "readonly",
  TextEncoder: "readonly",
  URL: "readonly",
  URLSearchParams: "readonly",
  clearInterval: "readonly",
  clearTimeout: "readonly",
  console: "readonly",
  crypto: "readonly",
  fetch: "readonly",
  globalThis: "readonly",
  process: "readonly",
  queueMicrotask: "readonly",
  setInterval: "readonly",
  setTimeout: "readonly",
  structuredClone: "readonly",
};

export default [
  {
    ignores: ["dist/**", "node_modules/**", "tests/fixtures/**"],
  },
  {
    files: ["src/**/*.{js,jsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
      globals: browserGlobals,
    },
    rules: {
      "no-debugger": "error",
      "no-undef": "error",
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-constant-condition": "warn",
      eqeqeq: ["warn", "smart"],
    },
  },
  {
    files: ["src/workers/**/*.js"],
    languageOptions: {
      globals: {
        ...browserGlobals,
        self: "readonly",
      },
    },
  },
  {
    files: ["src/analysis/**/*.js", "src/adapters/**/*.js"],
    rules: {
      "no-console": "error",
    },
  },
  {
    files: ["server/**/*.js", "scripts/**/*.mjs", "tests/**/*.js", "vite.config.js", "eslint.config.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: nodeGlobals,
    },
    rules: {
      "no-debugger": "error",
      "no-undef": "error",
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-constant-condition": "warn",
      eqeqeq: ["warn", "smart"],
    },
  },
];
