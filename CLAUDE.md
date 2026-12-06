# Suonetar

A commit-stack editor for plain git: scrub through a series of commits, open any one in a real editor, edit its files, and have every descendant restack automatically. Named after the Kalevala's Lady of Veins, who spins new veins to mend broken ones. Complements `git absorb`; coexists with Claude Code running git commands in the same repo's main working tree.

`docs/recovery.md` covers recovering from an interrupted apply and undoing by hand; `docs/todo.md` lists what is planned.

## Build and run

- `npm run app -- <repo>` builds and opens the editor on a repository (relative paths resolve against where npm was run). With none, it opens the repository npm was run in, which from this checkout is Suonetar's own working tree: give a scratch repository to try the app, or run `npm --prefix <checkout> run app` from outside any repository to see the welcome screen; `npm run dev -- <repo>` runs it with renderer hot reload.
- `npm run check` type-checks (`tsconfig.json` for engine, main, and preload; `tsconfig.renderer.json`, built with `tsc -b`, for the DOM side, against the declarations of the vendored code, which it builds first as a referenced project under that code's own settings) and lints; `npm test` runs the Vitest suite, which drives real git, and runs the renderer's layout tests (`*-layout.test.ts`, their pages built on `src/renderer/test-support/layout-page.ts`) in a hidden Electron window, headless on Linux, through `src/main/test-support/layout-harness.ts`; they need the Electron binary, which `npx install-electron` fetches if it is missing.
- Layout: `src/engine` (git operations, Node only), `src/main` (Electron main process, hosts the engine), `src/preload` (the IPC bridge), `src/shared` (types both sides of IPC use), `src/renderer` (the UI; no Node access), with `src/renderer/vendor` holding third-party source we change (its own TypeScript project; Biome skips upstream's files).

## Standards

Language-agnostic standards, always in force:

@CLAUDE-general.md

The implementation stack is TypeScript end to end (Electron, CodeMirror 6).

@CLAUDE-typescript.md
