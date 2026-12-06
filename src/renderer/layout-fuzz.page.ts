// The page the layout fuzzer runs (src/cli/layout-fuzz.ts, through src/main/test-support/layout-harness.ts): the app's own commit view, in the app's own page structure and stylesheet, on a stand-in for the main process, fed a case (test-support/fuzz-case.ts), checking after each of its actions that the page settles, that what is on screen stays put, that navigation lands where it should, and that the panes are level. Never part of the app. See CLAUDE.md "Layout feedback loops".
import "./style.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/ibm-plex-mono/400.css";
import { EditorView } from "@codemirror/view";
import type { SuonetarApi } from "../shared/api.ts";
import indexHtml from "./index.html?raw";
import { type FuzzAction, type FuzzCase, type FuzzLayout, fuzzCaseParse } from "./test-support/fuzz-case.ts";
import { frames } from "./test-support/layout-page.ts";

// Frames the page must hold still to count as settled (a quarter second at the harness's 240 frames a second), and the most it may take.
const STILL = 60;
const BUDGET = 600;
// How long a case may run before it stops where it is and gives what it found, well inside the runner's limit on the process.
const CASE_MS = 200_000;

export type FuzzViolation = { readonly action: number; readonly kind: "unsettled" | "moved" | "wheel" | "estimate" | "landing" | "uneven" | "logged"; readonly detail: string };

// Everything the page logs at warning or error level is a violation, recorded here rather than passed on (which would fail the run outright, losing the rest of the result).
const logged: string[] = [];
for (const level of ["error", "warn"] as const) {
	console[level] = (...args: unknown[]): void => {
		const shown = (a: unknown): string =>
			a instanceof Error ? `${a.stack ?? a.message}${a.cause === undefined ? "" : `\ncaused by: ${shown(a.cause)}`}` : typeof a === "string" ? a : JSON.stringify(a);
		logged.push(`${level}: ${args.map(shown).join(" ")}`);
	};
}
// Taken from the console too, so that the harness doesn't end the run on them.
window.addEventListener("error", (e) => {
	e.preventDefault();
	logged.push(`uncaught: ${String(e.error?.stack ?? e.message)}`);
});
window.addEventListener("unhandledrejection", (e) => {
	e.preventDefault();
	logged.push(`unhandled rejection: ${String(e.reason?.stack ?? e.reason)}`);
});

// The main process, as far as a commit view on its own needs it: every call succeeds with nothing (a save answers no new blob, which the view takes as it is). A Proxy, so typing it takes the cast; not a thenable, so that nothing awaiting it waits forever.
const api = new Proxy({}, { get: (_, key) => (key === "then" ? undefined : async () => ({ ok: true, value: undefined })) }) as SuonetarApi;
Object.defineProperty(window, "suonetar", { value: api });

function byId(id: string): HTMLElement {
	const found = document.getElementById(id);
	if (found === null) {
		throw new Error(`the page has no #${id}`);
	}
	return found;
}

// The app's page, from its own index.html: its body, without the app's script.
function pageBuild(): void {
	const parsed = new DOMParser().parseFromString(indexHtml, "text/html");
	for (const script of parsed.body.querySelectorAll("script")) {
		script.remove();
	}
	document.body.replaceChildren(...[...parsed.body.childNodes].map((n) => document.importNode(n, true)));
}

async function fontUse(font: string): Promise<void> {
	const style = document.createElement("style");
	style.textContent = `body, body * { font-family: "${font}", monospace !important; }`;
	document.head.append(style);
	await document.fonts.load(`13px "${font}"`);
	await document.fonts.ready;
}

const encoder = new TextEncoder();

function bytes(text: string | null): Uint8Array | undefined {
	return text === null ? undefined : encoder.encode(text);
}

// Every editor on the page.
function editors(): EditorView[] {
	return [...document.querySelectorAll<HTMLElement>("#doc .cm-editor")].flatMap((dom) => {
		const view = EditorView.findFromDOM(dom);
		return view === null ? [] : [view];
	});
}

// Lines of text with their top in view, and their tops.
function linesShown(scroller: HTMLElement): { readonly line: HTMLElement; readonly top: number }[] {
	const view = scroller.getBoundingClientRect();
	return [...document.querySelectorAll<HTMLElement>("#doc .cm-line, #doc .cm-deletedLine")].flatMap((line) => {
		const top = line.getBoundingClientRect().top;
		return top >= view.top && top < view.bottom ? [{ line, top }] : [];
	});
}

// What moves when the page doesn't settle: where it is scrolled to, how tall it is, every editor's height, and where the lines in view are (which a loop that keeps heights may still move).
function state(scroller: HTMLElement): string {
	let tops = 0;
	for (const { top } of linesShown(scroller)) {
		tops = (tops * 31 + Math.round(top * 4)) | 0;
	}
	return [scroller.scrollTop, scroller.scrollHeight, ...editors().map((v) => v.contentHeight.toFixed(2)), tops].join(" ");
}

// A line of text as its editor knows it, to follow it when CodeMirror draws it anew.
type PlaceLine = { readonly view: EditorView; readonly pos: number };

function placeLine(el: HTMLElement): PlaceLine | undefined {
	const view = el.classList.contains("cm-line") ? EditorView.findFromDOM(el) : null;
	return view === null ? undefined : { view, pos: view.posAtDOM(el) };
}

// The element a place's line is drawn in now, if its editor draws it.
function placeFollow(place: Place): HTMLElement | undefined {
	const line = place.line;
	if (line === undefined || !line.view.dom.isConnected || line.pos > line.view.state.doc.length) {
		return undefined;
	}
	const { node } = line.view.domAtPos(line.pos);
	const el = (node instanceof HTMLElement ? node : node.parentElement)?.closest(".cm-line");
	return el instanceof HTMLElement && line.view.posAtDOM(el) === line.pos ? el : undefined;
}

// What is at the view's top, where its top is, and how far the page was scrolled then.
type Place = { readonly el: HTMLElement; readonly top: number; readonly line: PlaceLine | undefined; readonly scroll: number };

// The reader's place: what the view's top falls in, as the commit view holds it through a layout switch (#placeTake). At the page's top, the page's top: there is nothing above the view to keep what is in it in place, and what appears above a line there (a pane's caption) rightly pushes it down. Else a line of text spanning the top, in the editor that holds the file's text, the inline one or the right pane: the other panes only follow it, and a line partly above the view is the one that grows when text wraps anew, pushing the lines under it down. Else, in a file's section but outside its editor (its header, a pane's caption, a note), the section, whose top is what the commit view holds there. Else, outside the files (the commit's title or message), the element there, which is what the reader sees and what the browser anchors the scroll on: one spanning the top, so not a container whose top is far above it and moves only as the page scrolls, and in the flow. Else, on an editor's other blocks (a spacer, a fold), which move as the panes line up, the first line below the top.
function placeAtTop(scroller: HTMLElement): Place | undefined {
	const view = scroller.getBoundingClientRect();
	const scroll = scroller.scrollTop;
	const at = (el: HTMLElement): Place => ({ el, top: el.getBoundingClientRect().top, line: placeLine(el), scroll });
	const content = scroller.firstElementChild;
	if (scroll === 0 && content instanceof HTMLElement) {
		return at(content);
	}
	let below: Place | undefined;
	for (const line of document.querySelectorAll<HTMLElement>("#doc .cm-line, #doc .cm-deletedLine")) {
		if (line.closest(".pane:not(:last-child)") !== null) {
			continue;
		}
		const rect = line.getBoundingClientRect();
		if (rect.top <= view.top && rect.bottom > view.top) {
			return at(line);
		}
		if (rect.top > view.top && rect.top < view.bottom && (below === undefined || rect.top < below.top)) {
			below = at(line);
		}
	}
	const hit = document
		.elementsFromPoint(view.left + view.width / 4, view.top + 1)
		.find((e): e is HTMLElement => e instanceof HTMLElement && e !== scroller && scroller.contains(e));
	if (hit === undefined || hit.closest(".cm-editor") !== null) {
		return below;
	}
	const section = hit.closest("section.file:not(.message-section)");
	if (section instanceof HTMLElement) {
		return at(section);
	}
	const outside = document.elementsFromPoint(view.left + view.width / 4, view.top + 1).find((e): e is HTMLElement => {
		if (!(e instanceof HTMLElement) || e === scroller || !scroller.contains(e)) {
			return false;
		}
		const rect = e.getBoundingClientRect();
		const position = getComputedStyle(e).position;
		return rect.top <= view.top + 1 && rect.bottom > view.top && rect.height <= view.height && (position === "static" || position === "relative");
	});
	return outside === undefined ? below : at(outside);
}

// What a place is, for a violation's detail: a line's classes, or the element's.
function placeName(place: Place | undefined): string {
	return place === undefined ? "nothing" : place.el.className || place.el.tagName.toLowerCase();
}

// How a trace that never settled went: round a cycle, or on and on.
function traceClass(trace: readonly string[]): string {
	const last = trace.at(-1);
	// Two equal states in a row are only part of settling, not a cycle.
	for (let k = 2; k <= STILL; k++) {
		if (trace.length > 2 * k && trace.slice(-2 * k).every((s, i, all) => s === all[i % k])) {
			return `a cycle of ${k} frames`;
		}
	}
	return new Set(trace.slice(-STILL)).size === STILL ? `a drift, ending at ${last}` : "settling slowly or irregularly";
}

type View = { readonly idleBuilding: boolean };

// How CodeMirror's measuring may lag a change of an editor's width: it measures 50ms after it (by design, `onResize` in @codemirror/view), with its text wrapped anew in between; and a margin for that measure to take effect.
const RESIZE_LAG_MS = 100;

// How `settle` watches what is at the view's top: from `before` the action, for one that isn't to move it at all (`widthChanged` for one that changes the document's width); from the first frame where navigation has `landed`, which may take frames (building the section it goes to first), so that it is judged for moving once it has; or else from the action's first frame.
type Watch =
	| { readonly kind: "before"; readonly place: Place | undefined; readonly widthChanged: boolean }
	| { readonly kind: "landed"; readonly landed: () => boolean }
	| { readonly kind: "first" };

const FIRST: Watch = { kind: "first" };

// Waits for the page to settle after an action, watching what is at the view's top as `watch` says; the violations. Two moves are excused. One that is over within CodeMirror's lag after a change of width (`RESIZE_LAG_MS`). And one with the view at the page's end where what was at the top hasn't moved in the page, only the view with it: a page that got shorter there pulls the view up, and nothing below is left to hold it in place.
async function settle(view: View, scroller: HTMLElement, action: number, watch: Watch): Promise<FuzzViolation[]> {
	const violations: FuzzViolation[] = [];
	const start = performance.now();
	await frames(1);
	let anchor = watch.kind === "before" ? watch.place : watch.kind === "first" ? placeAtTop(scroller) : undefined;
	let moved = 0;
	let off = 0;
	let stillFor = 0;
	let scrollLast = scroller.scrollTop;
	// When it was last out of place.
	let offAt = Number.NEGATIVE_INFINITY;
	const trace: string[] = [];
	for (let i = 0; i < BUDGET; i++) {
		await frames(1);
		trace.push(state(scroller));
		// Landed, and the page still for a few frames, since CodeMirror may still be scrolling a change it has put on screen to the middle.
		stillFor = scroller.scrollTop === scrollLast ? stillFor + 1 : 0;
		scrollLast = scroller.scrollTop;
		if (anchor === undefined && watch.kind === "landed" && stillFor >= 3 && watch.landed()) {
			anchor = placeAtTop(scroller);
		}
		// One the page took out: a line CodeMirror drew anew is followed where it is drawn now; anything else by what is at the top in its place, taken as off by as much as the last frame saw, since the frame it went in can't be judged.
		if (anchor !== undefined && !anchor.el.isConnected) {
			const followed = placeFollow(anchor);
			const next = followed === undefined ? placeAtTop(scroller) : undefined;
			anchor = followed !== undefined ? { ...anchor, el: followed } : next === undefined ? undefined : { ...next, top: next.top - off };
		}
		if (anchor !== undefined) {
			off = anchor.el.getBoundingClientRect().top - anchor.top;
			moved = Math.max(moved, Math.abs(off));
			if (Math.abs(off) > 1) {
				offAt = performance.now();
			}
		}
		const last = trace.slice(-STILL);
		if (!view.idleBuilding && last.length === STILL && last.every((s) => s === last[0])) {
			const atEnd = scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1;
			const lagged = watch.kind === "before" && watch.widthChanged && Math.abs(off) <= 1 && offAt - start <= RESIZE_LAG_MS;
			const pageHeld = anchor !== undefined && Math.abs(off - (anchor.scroll - scroller.scrollTop)) <= 1;
			const clamped = atEnd && off > 0 && pageHeld && moved <= off + 1;
			if (moved > 1 && !lagged && !clamped) {
				violations.push({
					action,
					kind: "moved",
					detail: `the ${placeName(anchor)} at the top of the view moved by up to ${moved.toFixed(1)}px while the page settled, ending ${off.toFixed(1)}px from where it was${atEnd ? ", at the page's end" : ""}`,
				});
			}
			return violations;
		}
	}
	violations.push({ action, kind: "unsettled", detail: `not still for ${STILL} frames within ${BUDGET}: ${traceClass(trace)}; last states: ${trace.slice(-8).join(" | ")}` });
	return violations;
}

// Lines that are in every pane's text once, unchanged, and visible whole, must have the same top in every pane.
function unevenness(scroller: HTMLElement, action: number): FuzzViolation[] {
	const view = scroller.getBoundingClientRect();
	const violations: FuzzViolation[] = [];
	for (const panes of document.querySelectorAll<HTMLElement>("#doc .panes")) {
		const shown = [...panes.querySelectorAll<HTMLElement>(".cm-editor")].flatMap((dom) => {
			const editor = EditorView.findFromDOM(dom);
			if (editor === null) {
				return [];
			}
			const counts = new Map<string, number>();
			for (let n = 1; n <= editor.state.doc.lines; n++) {
				const text = editor.state.doc.line(n).text;
				counts.set(text, (counts.get(text) ?? 0) + 1);
			}
			const tops = new Map<string, number>();
			for (const line of dom.querySelectorAll<HTMLElement>(".cm-line:not(.cm-pane-addedLine):not(.cm-pane-removedLine):not(.cm-pane-mineLine)")) {
				const rect = line.getBoundingClientRect();
				const text = line.textContent;
				if (text.length > 0 && counts.get(text) === 1 && rect.top >= view.top && rect.bottom <= view.bottom) {
					tops.set(text, rect.top);
				}
			}
			return [tops];
		});
		const [first, ...others] = shown;
		if (first === undefined || others.length === 0) {
			continue;
		}
		for (const [text, top] of first) {
			const tops = others.map((o) => o.get(text));
			const off = Math.max(...tops.map((t) => (t === undefined ? 0 : Math.abs(t - top))));
			if (tops.every((t) => t !== undefined) && off > 1) {
				violations.push({ action, kind: "uneven", detail: `"${text.slice(0, 40)}" is ${off.toFixed(1)}px apart across the panes` });
				break;
			}
		}
	}
	return violations;
}

// A line of a visible, editable editor, at fraction `at` of its visible lines past the first, so that the line at the view's top stays above what changes.
function editableLineAt(scroller: HTMLElement, at: number): { readonly view: EditorView; readonly from: number } | undefined {
	const bounds = scroller.getBoundingClientRect();
	// Read-only editors keep `contenteditable` (CodeMirror filters the reader's input instead), and a dispatch goes through regardless, so it's the state that says which a reader can edit.
	const lines = [...document.querySelectorAll<HTMLElement>("#doc .cm-content > .cm-line")].filter((l) => {
		const r = l.getBoundingClientRect();
		return r.top >= bounds.top && r.top < bounds.bottom && EditorView.findFromDOM(l)?.state.readOnly === false;
	});
	const line = lines.slice(1)[Math.floor(at * (lines.length - 1))];
	const view = line === undefined ? null : EditorView.findFromDOM(line);
	if (line === undefined || view === null) {
		return undefined;
	}
	return { view, from: view.state.doc.lineAt(view.posAtDOM(line)).from };
}

type CommitViewApi = {
	readonly root: HTMLElement;
	readonly idleBuilding: boolean;
	sectionReveal(path: string): void;
	chunkGo(dir: 1 | -1): void;
	fileGo(dir: 1 | -1): void;
	layoutSet(layout: FuzzLayout): void;
};

// What an action calls for: the checks that only it calls for, to run once the page has settled, and how `settle` watches the view's top meanwhile.
type Acted = { readonly check: () => FuzzViolation[]; readonly watch: Watch };

// Does `action`, saying how to judge it.
function act(action: FuzzAction, index: number, c: FuzzCase, cv: CommitViewApi, scroller: HTMLElement): Acted {
	const none = (): FuzzViolation[] => [];
	const plain: Acted = { check: none, watch: FIRST };
	// Navigation, judged by where it lands, and for moving from the first frame it has (by `landed`, if that differs from passing the check).
	const landing = (check: () => FuzzViolation[], landed = (): boolean => check().length === 0): Acted => ({ check, watch: { kind: "landed", landed } });
	const max = (): number => scroller.scrollHeight - scroller.clientHeight;
	switch (action.kind) {
		case "wheel": {
			const before = placeAtTop(scroller);
			const target = scroller.scrollTop + action.by;
			// To what is under the pointer, as a real wheel's goes, so that an editor there sees it (CodeMirror anchors the page itself for a moment after one): over the text, which is to the right in panes.
			const bounds = scroller.getBoundingClientRect();
			const under = document.elementFromPoint(bounds.left + bounds.width * 0.75, bounds.top + bounds.height / 2);
			(under !== null && scroller.contains(under) ? under : scroller).dispatchEvent(new WheelEvent("wheel", { deltaY: action.by, bubbles: true }));
			scroller.scrollTop = target;
			if (before === undefined || target < 0 || target > max() - 1) {
				return plain;
			}
			const check = (): FuzzViolation[] => {
				// One CodeMirror drew anew can't be followed to tell how far the step moved it.
				if (!before.el.isConnected) {
					return [];
				}
				const moved = before.el.getBoundingClientRect().top - before.top;
				const off = Math.abs(moved + action.by);
				const detail = `a wheel step of ${action.by}px moved the text by ${(-moved).toFixed(1)}px`;
				// Down, everything between the line and the view's new top was on screen, measured, so the step is exact. Up, lines coming into view above it were estimates until now, and measuring them moves it by their error: only an error bigger than the step itself, an estimate badly wrong, counts.
				if (action.by > 0) {
					return off > 1 ? [{ action: index, kind: "wheel", detail }] : [];
				}
				return off > Math.max(100, -action.by) ? [{ action: index, kind: "estimate", detail }] : [];
			};
			return { check, watch: FIRST };
		}
		case "jump":
			scroller.scrollTop = action.to * max();
			return plain;
		case "bottom":
			scroller.scrollTop = scroller.scrollHeight;
			return plain;
		case "reveal": {
			const file = c.files[action.file];
			if (file === undefined) {
				return plain;
			}
			cv.sectionReveal(file.path);
			return landing(() => sectionLanded(scroller, file.path, index));
		}
		case "chunk":
			cv.chunkGo(action.dir);
			return landing(() => cursorShown(scroller, index));
		case "file": {
			const from = scroller.scrollTop;
			cv.fileGo(action.dir);
			// Not having moved passes once settled, where there was no file to go to, but isn't landing: the page may not have started moving yet.
			return landing(
				() => (Math.abs(scroller.scrollTop - from) < 1 ? [] : fileLanded(scroller, index)),
				() => fileLanded(scroller, index).length === 0,
			);
		}
		// A layout switch or a change of the document's width isn't to move the reader's place at all, so it is taken before them. The action's first frame is no reference for these: its sample can catch work done between frames (sections switched by an observer, text wrapped anew) before whatever puts the reader back has run, a state that is never painted.
		case "layout": {
			const watch: Watch = { kind: "before", place: placeAtTop(scroller), widthChanged: false };
			cv.layoutSet(action.layout);
			return { check: none, watch };
		}
		case "side": {
			const watch: Watch = { kind: "before", place: placeAtTop(scroller), widthChanged: true };
			// No narrower than leaves the document a width a reader could have: the app's sidebar is fixed, so only a smaller window narrows the document, and never to nothing.
			byId("side").style.width = `${Math.max(0, Math.min(action.width, innerWidth - 500))}px`;
			return { check: none, watch };
		}
		case "type": {
			const at = editableLineAt(scroller, action.at);
			at?.view.dispatch({ changes: { from: at.from, insert: `${action.text}\n` }, userEvent: "input.type" });
			return plain;
		}
		case "delete": {
			const at = editableLineAt(scroller, action.at);
			if (at !== undefined) {
				const doc = at.view.state.doc;
				const last = doc.lineAt(at.from).number + action.lines - 1;
				const to = last >= doc.lines ? doc.length : doc.line(last + 1).from;
				at.view.dispatch({ changes: { from: at.from, to }, userEvent: "delete" });
			}
			return plain;
		}
		case "unfold": {
			// Only folds below the line at the view's top, which unfolding them mustn't move.
			const bounds = scroller.getBoundingClientRect();
			const anchor = placeAtTop(scroller)?.top ?? bounds.bottom;
			const folds = [...document.querySelectorAll<HTMLElement>("#doc .cm-pane-fold, #doc .cm-collapsedLines")].filter((f) => {
				const r = f.getBoundingClientRect();
				return r.top > anchor && r.top < bounds.bottom;
			});
			folds[Math.floor(action.at * folds.length)]?.click();
			return plain;
		}
		default: {
			const never: never = action;
			throw new Error(`unknown action ${String(never)}`);
		}
	}
}

// After going to the next or previous file, a file's section starts at the top of the view, unless the page ends first. (Where the page didn't move, there was no file to go to, which the caller can't tell from a bug that went nowhere.)
function fileLanded(scroller: HTMLElement, action: number): FuzzViolation[] {
	const view = scroller.getBoundingClientRect();
	const atEnd = scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1;
	const tops = [...document.querySelectorAll<HTMLElement>("#doc section.file:not(.message-section)")].map((s) => s.getBoundingClientRect().top - view.top);
	return tops.some((t) => Math.abs(t) <= 1 || (atEnd && t > 0)) ? [] : [{ action, kind: "landing", detail: "going to a file left no file's start at the top of the view" }];
}

// A revealed file's section starts at the top of the view, unless the page ends first.
function sectionLanded(scroller: HTMLElement, path: string, action: number): FuzzViolation[] {
	const section = [...document.querySelectorAll<HTMLElement>("#doc section.file")].find((s) => s.querySelector(".path")?.textContent === path);
	if (section === undefined) {
		return [{ action, kind: "landing", detail: `no section for ${path}` }];
	}
	const off = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
	const atEnd = scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1;
	return Math.abs(off) > 1 && !(atEnd && off > 0) ? [{ action, kind: "landing", detail: `${path} was revealed ${off.toFixed(1)}px from the top of the view` }] : [];
}

// After going to a change, the cursor is on screen.
function cursorShown(scroller: HTMLElement, action: number): FuzzViolation[] {
	const view = editors().find((v) => v.hasFocus);
	if (view === undefined) {
		return [];
	}
	const coords = view.coordsAtPos(view.state.selection.main.head);
	const bounds = scroller.getBoundingClientRect();
	return coords === null || coords.top < bounds.top - 1 || coords.bottom > bounds.bottom + 1
		? [
				{
					action,
					kind: "landing",
					detail: `the cursor went to a change off screen (${coords === null ? "not drawn" : `${coords.top.toFixed(0)}–${coords.bottom.toFixed(0)}`} against ${bounds.top.toFixed(0)}–${bounds.bottom.toFixed(0)})`,
				},
			]
		: [];
}

function loggedTake(action: number): FuzzViolation[] {
	return logged.splice(0).map((detail) => ({ action, kind: "logged", detail }));
}

// The app's page showing the case's commit, as main.ts would show it.
async function caseShow(c: FuzzCase): Promise<{ readonly cv: CommitViewApi; readonly scroller: HTMLElement }> {
	pageBuild();
	await fontUse(c.font);
	// Only now, after the stand-in is in place: the app's modules read it as they load.
	const [{ CommitView }, { Autosave }, { Overview }] = await Promise.all([import("./commit-view.ts"), import("./autosave.ts"), import("./overview.ts")]);
	const report = (what: string, err: unknown): void => console.error(`${what}:`, err);
	const scroller = byId("doc");
	let layout = c.layout;
	const autosave = new Autosave<number>({ set: (fn, ms) => window.setTimeout(fn, ms), clear: (handle) => window.clearTimeout(handle) }, 500, 3000, (key, status, error) => {
		if (status === "failed") {
			console.error(`saving ${key} failed:`, error);
		}
	});
	// As main.ts's host, except that actions run at once rather than queued behind each other (the fuzzer does one at a time anyway), and nothing reloads.
	const host = {
		autosave,
		scroller,
		op: (what: string, fn: () => Promise<void>): Promise<void> => fn().catch((err: unknown) => report(what, err)),
		reload: (): Promise<void> => Promise.reject(new Error("the fuzz page doesn't reload")),
		files: byId("files"),
		collapsed: new Set<string>(),
		layout: () => layout,
		overview: new Overview(byId("overview"), scroller),
		report,
	};
	const oid = (n: number): string => n.toString(16).padStart(40, "0");
	const doc = {
		oid: oid(1),
		parent: oid(2),
		parentTree: oid(3),
		tree: oid(4),
		subject: `fuzz case ${c.seed}`,
		message: encoder.encode(`fuzz case ${c.seed}`),
		draftMessage: undefined,
		hasDraft: false,
		files: c.files.map((f, i) => ({
			...(f.parent === null ? { status: "A" as const } : f.edited === null ? { status: "D" as const } : { status: "M" as const }),
			renamedFrom: undefined,
			path: f.path,
			binary: false,
			refusal: undefined,
			parent: bytes(f.parent),
			commit: bytes(f.commit),
			draft: bytes(f.edited),
			draftOid: f.edited === null ? undefined : oid(100 + i),
			tooLarge: false,
			indentation: { style: undefined, size: undefined, tabWidth: undefined },
			mineUnknown: false,
			provisional: false,
		})),
	};
	const cv = CommitView.build(host, { kind: "commit", oid: doc.oid, readOnly: undefined }, { doc, notes: [] });
	const commitView: CommitViewApi = {
		root: cv.root,
		get idleBuilding() {
			return cv.idleBuilding;
		},
		sectionReveal: (path) => cv.sectionReveal(path),
		chunkGo: (dir) => cv.chunkGo(dir),
		fileGo: (dir) => cv.fileGo(dir),
		layoutSet: (l) => {
			layout = l;
			cv.layoutSet(l);
		},
	};
	scroller.replaceChildren(cv.root);
	scroller.scrollTop = 0;
	return { cv: commitView, scroller };
}

function fuzz(input: unknown): Promise<unknown> {
	return caseRun(fuzzCaseParse(input), false);
}

// For a census of how often each kind of violation comes up (the runner's --census).
function census(input: unknown): Promise<unknown> {
	return caseRun(fuzzCaseParse(input), true);
}

// Runs a case: builds the view (action -1), then does each action, checking after each. Stops at the first action with violations, since what follows would be judged on a page already wrong, unless `throughout`: then it runs to the end however much goes wrong, which is for counting violations, not for finding cases.
async function caseRun(c: FuzzCase, throughout: boolean): Promise<{ readonly violations: readonly FuzzViolation[]; readonly done: number }> {
	const { cv: commitView, scroller } = await caseShow(c);
	const violations: FuzzViolation[] = [...(await settle(commitView, scroller, -1, FIRST)), ...unevenness(scroller, -1), ...loggedTake(-1)];
	let done = 0;
	const start = performance.now();
	for (const [i, action] of c.actions.entries()) {
		// What's left of a case that ran too long goes unjudged (`done` says how far it got), rather than lost with the process.
		if ((violations.length > 0 && !throughout) || performance.now() - start > CASE_MS) {
			break;
		}
		const { check, watch } = act(action, i, c, commitView, scroller);
		violations.push(...(await settle(commitView, scroller, i, watch)), ...check(), ...unevenness(scroller, i), ...loggedTake(i));
		done = i + 1;
	}
	return { violations, done };
}

// Positive controls: the case shown and settled, each check is made to see what it is there to catch, by spoiling the page on purpose; the kinds of violation each one then reported.
async function controls(input: unknown): Promise<unknown> {
	const c = fuzzCaseParse(input);
	const { cv, scroller } = await caseShow(c);
	await settle(cv, scroller, -1, FIRST);
	const kinds = (violations: readonly FuzzViolation[]): string[] => [...new Set(violations.map((v) => v.kind))].sort();
	const found: Record<string, string[]> = {};
	// A height that keeps flipping.
	const flipper = document.createElement("div");
	cv.root.prepend(flipper);
	let flipping = true;
	const flip = (): void => {
		flipper.style.height = flipper.style.height === "10px" ? "20px" : "10px";
		if (flipping) {
			requestAnimationFrame(flip);
		}
	};
	flip();
	found.unsettled = kinds(await settle(cv, scroller, 0, FIRST));
	flipping = false;
	flipper.remove();
	await settle(cv, scroller, 0, FIRST);
	// The page shifting under the reader a few frames after an action.
	scroller.scrollTop = 100;
	const shift = (left: number): void => {
		if (left === 0) {
			scroller.scrollTop += 50;
		} else {
			requestAnimationFrame(() => shift(left - 1));
		}
	};
	shift(3);
	found.moved = kinds(await settle(cv, scroller, 1, FIRST));
	// A wheel step that moves the text by more than the step.
	const wheelCheck = act({ kind: "wheel", by: 97 }, 2, c, cv, scroller).check;
	scroller.scrollTop += 30;
	await settle(cv, scroller, 2, FIRST);
	found.wheel = kinds(wheelCheck());
	// A wheel step up moving the text by far more than the step.
	scroller.scrollTop = 600;
	await settle(cv, scroller, 2, FIRST);
	const estimateCheck = act({ kind: "wheel", by: -97 }, 2, c, cv, scroller).check;
	scroller.scrollTop -= 300;
	await settle(cv, scroller, 2, FIRST);
	found.estimate = kinds(estimateCheck());
	// A revealed file's section somewhere other than the top of the view.
	scroller.scrollTop = 0;
	await settle(cv, scroller, 3, FIRST);
	const last = c.files.at(-1);
	found.landing = last === undefined ? [] : kinds(sectionLanded(scroller, last.path, 3));
	// One pane drawn lower than it is laid out, which alignment can't see to undo.
	const left = document.querySelector<HTMLElement>("#doc .pane .cm-editor");
	if (left !== null) {
		left.style.transform = "translateY(7px)";
	}
	await frames(2);
	found.uneven = kinds(unevenness(scroller, 4));
	left?.style.removeProperty("transform");
	// Moves that come back, or end at the page's end, which `settle` excuses only in narrow cases: these it mustn't. `at` runs once the frames given have passed.
	const later = (frameCount: number, at: () => void): void => {
		requestAnimationFrame(() => (frameCount === 0 ? at() : later(frameCount - 1, at)));
	};
	await settle(cv, scroller, 1, FIRST);
	// One that comes back, with no change of width.
	later(3, () => {
		scroller.scrollTop += 50;
		later(4, () => {
			scroller.scrollTop -= 50;
		});
	});
	found.movedBack = kinds(await settle(cv, scroller, 1, FIRST));
	// One that comes back after a change of width within CodeMirror's lag (excused), and one long after it (not).
	const placeBack = placeAtTop(scroller);
	scroller.scrollTop += 50;
	later(2, () => {
		scroller.scrollTop -= 50;
	});
	found.movedBackLagged = kinds(await settle(cv, scroller, 1, { kind: "before", place: placeBack, widthChanged: true }));
	const place = placeAtTop(scroller);
	scroller.scrollTop += 50;
	setTimeout(() => {
		scroller.scrollTop -= 50;
	}, 3 * RESIZE_LAG_MS);
	found.movedBackLate = kinds(await settle(cv, scroller, 1, { kind: "before", place, widthChanged: true }));
	// At the page's end: the page getting shorter below the view, which pulls it up (excused), and the same after the view jumped away and back first (not).
	const tail = document.createElement("div");
	tail.style.height = "40px";
	cv.root.append(tail);
	scroller.scrollTop = scroller.scrollHeight;
	await settle(cv, scroller, 1, FIRST);
	later(3, () => {
		tail.style.height = "20px";
	});
	found.clamped = kinds(await settle(cv, scroller, 1, FIRST));
	scroller.scrollTop = scroller.scrollHeight;
	await settle(cv, scroller, 1, FIRST);
	later(3, () => {
		scroller.scrollTop -= 300;
		later(4, () => {
			scroller.scrollTop = scroller.scrollHeight;
			tail.style.height = "0px";
		});
	});
	found.clampedAfterJump = kinds(await settle(cv, scroller, 1, FIRST));
	tail.remove();
	// Navigation that lands, then drifts.
	scroller.scrollTop = 0;
	await settle(cv, scroller, 1, FIRST);
	const revealed = act({ kind: "reveal", file: c.files.length - 1 }, 1, c, cv, scroller);
	const drift = (): void => {
		if (revealed.check().length > 0) {
			requestAnimationFrame(drift);
			return;
		}
		later(10, () => {
			scroller.scrollTop -= 50;
		});
	};
	drift();
	found.drifted = kinds([...(await settle(cv, scroller, 1, revealed.watch)), ...revealed.check()]);
	// Something logged.
	console.error("a control's error");
	found.logged = kinds(loggedTake(5));
	return found;
}

// What the harness runs, by name; assigned rather than declared on Window, which would give every renderer file the property.
Object.assign(window, { layoutScenarios: { fuzz, census, controls } });
