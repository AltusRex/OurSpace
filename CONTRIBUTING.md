# Contributing

## The one rule: rebuild the playground before you commit

`playground/index.html` and `playground/playground.js` are **built files that are committed on
purpose**, so anyone can download the repo (even as a ZIP, on a fresh Windows install with
nothing installed) and double-click `playground/index.html` to try SpaceCSS.

That only works if they stay in sync with the code. So:

- **Never edit them by hand.** Edit `playground/template.html`, `playground/*.ts` or `src/`.
- **Rebuild before every commit** that touches `src/`, `playground/`, the build script or
  `package.json`: `npm run playground`, then commit the two built files with your change.

Three things enforce this:

1. **Git hook.** `npm install` sets up `.githooks/pre-commit`, which rebuilds the playground and
   adds it to your commit automatically whenever you commit code changes.
2. **CI.** Every push and pull request rebuilds the playground and fails if the committed copy
   is out of date.
3. **`npm run check`** runs the type check, the tests and the build in one go. Run it before
   pushing.

## Setup

```
npm install
npm run check
```

Requires Node.js 22 or newer. On Windows, use Command Prompt if PowerShell blocks `npm` with an
"execution policy" error.
