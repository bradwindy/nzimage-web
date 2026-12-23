import js from "@eslint/js";
import tseslint from "typescript-eslint";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";
import globals from "globals";

// Replaces eslint-config-next: the same React, hooks and accessibility rule sets, without Next.
export default tseslint.config(
  {
    ignores: ["node_modules/**", "out/**", ".wrangler/**", "worker/worker-configuration.d.ts"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    ...react.configs.flat.recommended,
    ...react.configs.flat["jsx-runtime"],
    plugins: { react, "react-hooks": reactHooks, "jsx-a11y": jsxA11y },
    languageOptions: {
      ...react.configs.flat.recommended.languageOptions,
      globals: globals.browser,
    },
    settings: { react: { version: "19.0" } },
    rules: {
      ...react.configs.flat.recommended.rules,
      ...react.configs.flat["jsx-runtime"].rules,
      ...reactHooks.configs.recommended.rules,
      // The accessibility rules eslint-config-next turned on.
      "jsx-a11y/alt-text": "warn",
      "jsx-a11y/aria-props": "warn",
      "jsx-a11y/aria-proptypes": "warn",
      "jsx-a11y/aria-unsupported-elements": "warn",
      "jsx-a11y/role-has-required-aria-props": "warn",
      "jsx-a11y/role-supports-aria-props": "warn",
      "react/prop-types": "off", // TypeScript checks props
      // Preact sets SVG attributes under their real names. preact/compat translated React's.
      "react/no-unknown-property": ["error", { ignore: ["stroke-width", "stroke-linecap", "stroke-linejoin"] }],
    },
  },
  {
    // Config files run in Node, and the Worker in workerd (which has no DOM).
    files: ["*.config.{ts,mjs}", "vitest.setup.ts", "worker/**/*.ts"],
    languageOptions: { globals: globals.node },
  },
);
