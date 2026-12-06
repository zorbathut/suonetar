# Suonetar

A commit-stack editor for plain git: scrub through a series of commits, open any one in a real editor, edit its files, and have every descendant restack automatically. Named after the Kalevala's Lady of Veins, who spins new veins to mend broken ones. Complements `git absorb`; coexists with Claude Code running git commands in the same repo's main working tree.

`docs/recovery.md` covers recovering from an interrupted apply and undoing by hand; `docs/todo.md` lists what is planned.

## Build and run

- `npm run app -- <repo>` builds and opens the editor on a repository (relative paths resolve against where npm was run). With none, it opens the repository npm was run in, which from this checkout is Suonetar's own working tree: give a scratch repository to try the app, or run `npm --prefix <checkout> run app` from outside any repository to see the welcome screen; `npm run dev -- <repo>` runs it with renderer hot reload.
- `npm run check` type-checks (`tsconfig.json` for engine, main, and preload; `tsconfig.renderer.json`, built with `tsc -b`, for the DOM side, against the declarations of the vendored code, which it builds first as a referenced project under that code's own settings) and lints; `npm test` runs the Vitest suite, which drives real git, and runs the renderer's layout tests (each `*.test.ts` with a `*.page.ts` beside it, the pages built on `src/renderer/test-support/layout-page.ts`) in a hidden Electron window, headless on Linux, through `src/main/test-support/layout-harness.ts`; they need the Electron binary, which `npx install-electron` fetches if it is missing.
- Layout: `src/engine` (git operations, Node only), `src/main` (Electron main process, hosts the engine), `src/preload` (the IPC bridge), `src/shared` (types both sides of IPC use), `src/renderer` (the UI; no Node access), with `src/renderer/vendor` holding third-party source we change (its own TypeScript project; Biome skips upstream's files).

## Layout feedback loops

Code that dispatches decorations from measured geometry (the panes' spacers in `panes.ts`, the deleted lines' metrics in `vendor/codemirror-merge/deletion-layout.ts`) feeds a loop: CodeMirror estimates heights anew in response, and the next measure sees them. That loop has repeatedly failed to settle (flicker), settled moving the page under the reader (jumps), or settled wrong (panes out of level), on particular files, widths, zooms and scroll paths.

- Change decorations only where every editor involved has drawn and measured: never among undrawn lines, above or below the viewport, whose heights are estimates that a change makes CodeMirror redo.
- Every geometry-driven dispatcher asks a `churnWatch` (`vendor/codemirror-merge/churn.ts`) before dispatching, and reports through the `layoutChurnReport` facet when it trips; the commit view routes that to the status bar. The watch counts dispatches that revisit an earlier input with the documents unchanged and nobody touching anything (any reader input starts the count afresh), so a trip is a bug as long as the key a dispatcher gives it covers everything its pass reads: whatever a pass newly reads goes into its key.
- Layout tests fail on anything the page logs at warning or error level, so every one of them is a tripwire too.
- The layout fuzzer brute-forces this: `npm run fuzz -- --seeds A-B [--jobs N] [--out DIR] [--shrink-tries N]` runs generated cases (`renderer/test-support/fuzz-case.ts`) on the real commit view (`renderer/layout-fuzz.page.ts`), each in a fresh Electron, checking after every action that the page settles, that what is on screen stays put, that navigation lands, and that panes are level; each failing case is rerun, shrunk, and saved as JSON (`--case FILE` reruns one). Cases render in bundled fonts, so a case means the same on every machine of the same platform (font rendering differs between Linux, Windows and macOS); a saved case records where it was found and on what code. A bug it finds is fixed with its shrunk case added to `layout-fuzz.test.ts`. `--census` instead runs every case to its end and counts each kind of violation, by the action it followed and the layout: a case stops at its first violation, so finding cases says little about how often each mechanism comes up, which is what deciding what to fix next needs.
- What stays put is what is at the view's top (a line, else the message or a header there), and two moves are excused, each as narrowly as `layout-fuzz.page.ts` can tell it: one that is over within CodeMirror's resize lag after a change of width (it measures a resized editor 50ms later, by design), and one at the page's end that only the page getting shorter there forced. Any other move is a bug, as is widening an excuse without a reason as specific.
- One case per process is load-bearing: `deletion-layout.ts`'s `fontInView` is process-global, so cases sharing a process would depend on order.

## Standards

Language-agnostic standards, always in force:

@CLAUDE-general.md

The implementation stack is TypeScript end to end (Electron, CodeMirror 6).

@CLAUDE-typescript.md
