# Notes for Claude

- Before every commit that changes `src/`, `playground/`, `scripts/build-playground.mjs` or
  `package.json`, run `npm run playground` and commit the regenerated
  `playground/index.html` and `playground/playground.js` in the same commit. Never edit those
  two files by hand; edit `playground/template.html` and the `.ts` sources. CI fails if they are
  stale. See CONTRIBUTING.md.
- Run `npm run check` (type check, tests, playground build) before pushing.
- Security is the point of this repo. Any change to `src/css.ts`, `src/html.ts` or
  `src/containers.ts` needs a test, and new attack cases go in the corpora in `test/`.
