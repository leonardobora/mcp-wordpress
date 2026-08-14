import js from "@eslint/js";
import n from "eslint-plugin-n";

export default [
  {
    ignores: ["node_modules/**", "docs/**"],
  },
  js.configs.recommended,
  n.configs["flat/recommended-module"],
  {
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        Buffer: "readonly",
        console: "readonly",
        fetch: "readonly",
        process: "readonly",
        URLSearchParams: "readonly",
        AbortSignal: "readonly",
      },
    },
    rules: {
      "n/hashbang": "off",
      "n/no-missing-import": "off",
      "n/no-process-exit": "off",
      "n/no-unpublished-import": "off",
      "n/no-unsupported-features/node-builtins": "off"
    },
  },
];
