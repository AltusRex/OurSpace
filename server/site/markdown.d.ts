// Wrangler bundles .md files as text (the [[rules]] in wrangler.toml); vitest.config.ts does the same for tests.
declare module "*.md" {
  const text: string;
  export default text;
}
