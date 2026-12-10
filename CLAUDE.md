# Notes for Claude

- Before every commit that changes `src/`, `playground/`, `builder/`, `scripts/build-playground.mjs`,
  `scripts/build-runtime.mjs` or `package.json`, run `npm run playground` and commit the regenerated
  `playground/index.html`, `playground/playground.js`, `builder/index.html` and `builder/builder.js`
  in the same commit. Never edit those files by hand; edit the `template.html` files and the `.ts`
  sources. CI fails if they are stale. See CONTRIBUTING.md.
- Run `npm run check` (type check, tests, playground build) before pushing.
- Security is the point of this repo. Any change to `src/css.ts`, `src/html.ts` or
  `src/containers.ts` needs a test, and new attack cases go in the corpora in `test/`.
