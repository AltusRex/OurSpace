# Contributing

## The one rule: rebuild the playground before you commit

`playground/index.html` and `playground/playground.js` are **built files that are committed on
purpose**, so anyone can download the repo (even as a ZIP, on a fresh Windows install with
nothing installed) and double-click `playground/index.html` to try SpaceCSS. The same goes for
the Profile Builder: `builder/index.html` and `builder/builder.js`, built by the same command.

That only works if they stay in sync with the code. So:

- **Never edit them by hand.** Edit `playground/template.html`, `builder/template.html`,
  `playground/*.ts`, `builder/*.ts` or `src/`.
- **Rebuild before every commit** that touches `src/`, `playground/`, the build script or
  `package.json`: `npm run playground`, then commit the built files with your change.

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

## License and contributions

OurSpace is **source-available, not open source**. The code is public so people can read it,
learn from it, report bugs and send improvements, under the
[PolyForm Shield License 1.0.0](LICENSE.md). In short (the license text is what counts):

- You may read, run, change and share the code, and reuse parts of it in your own projects.
- You may **not** use it to run or build anything that competes with OurSpace, such as your own
  copy of the site or another social network built on it, even for free.
- The OurSpace and SpaceCSS names and logos aren't covered by the license.

Third-party packages bundled into what we ship keep their own licenses, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). That file is generated: after adding or
removing a dependency, run `npm run notices` and commit the result. CI fails if it's stale.

### Signing off your commits

So that OurSpace stays under one owner who can keep maintaining and relicensing it, every
commit in a pull request needs a sign-off line, added with `git commit -s`:

```
Signed-off-by: Your Name <you@example.com>
```

By signing off, you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/)
(you wrote the change or have the right to submit it), and you agree that:

1. You keep the copyright in your contribution.
2. You grant the OurSpace maintainer (AltusRex) and anyone they transfer the project to a
   perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, copy, change,
   distribute, sublicense and relicense your contribution, under any terms, including terms
   other than PolyForm Shield.
3. You grant the same people a patent license for any of your patent claims that your
   contribution would otherwise infringe.
4. You're not required to support your contribution, and it comes as is.

If you can't agree to that (for example, your employer owns what you write), please open an
issue to talk about it first.
