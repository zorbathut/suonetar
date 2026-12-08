// The page panes-layout.test.ts runs in Electron (src/main/test-support/layout-harness.ts): a file in two panes as the commit view builds it, among other sections in the app's scroller, and scenarios measuring whether the panes' alignment settles wherever the reader scrolls. Never part of the app.
import "./style.css";
import { Panes, type PanesKind, type PanesShape } from "./panes.ts";
import { editorSection, frames, lines, pageDoc, settle } from "./test-support/layout-page.ts";

const WORDS = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua".split(" ");

// Prose `length` characters long; `seed` picks where in the words it starts, so lines of the same length can differ.
function prose(length: number, seed: number): string {
	let text = "";
	for (let i = seed; text.length < length; i++) {
		text += `${WORDS[i % WORDS.length]} `;
	}
	return text.slice(0, length).trimEnd().padEnd(length, "x");
}

// A document of long paragraphs between blank lines, some thousands of characters, as design docs are; its lengths are those of one where the panes never settled.
const PARAGRAPHS = [
	26, 255, 50, 744, 13, 1369, 6, 317, 1643, 537, 1102, 917, 6735, 7687, 1924, 1601, 1105, 1881, 721, 2025, 1592, 9, 2050, 944, 1491, 482, 2164, 612, 2930, 410, 10, 853,
];
const LIST_A = [412, 705, 1109, 1421, 12, 1973, 2403, 1194, 429, 534, 485, 18, 2108, 14, 667, 2079, 16];
const LIST_B = [448, 2563, 2265, 802, 858, 876, 324, 1853, 724, 499, 748, 561, 609];
const TAIL = [
	654, 11, 443, 493, 568, 797, 479, 255, 233, 16, 1295, 1488, 159, 55, 17, 222, 309, 1346, 775, 1906, 1607, 241, 333, 1276, 719, 65, 3063, 337, 197, 1668, 2237, 612, 736, 286, 14,
	56, 72, 38, 315, 867, 117, 226, 359,
];

type Line = { readonly length: number; readonly seed: number };

function blankSeparated(lengths: readonly number[], seed: number): Line[] {
	return lengths.flatMap((length, i) => [
		{ length, seed: seed + i },
		{ length: 0, seed: 0 },
	]);
}

function text(doc: readonly Line[]): string {
	return doc.map((l) => prose(l.length, l.seed)).join("\n");
}

// The parent version, the commit's (one paragraph rewritten and split in two, another rewritten), and the edited one: three lines further down rewritten too, close together near the end.
function versions(): { readonly parent: string; readonly commit: string; readonly edited: string } {
	const parent: Line[] = [
		...blankSeparated(PARAGRAPHS, 0),
		...blankSeparated(LIST_A, 100),
		...LIST_B.map((length, i) => ({ length, seed: 200 + i })),
		...blankSeparated(TAIL, 300),
	];
	const changed = [...parent];
	const replace = (length: number, by: readonly Line[]): void => {
		const at = changed.findIndex((l) => l.length === length);
		if (at === -1) {
			throw new Error(`no line ${length} long`);
		}
		changed.splice(at, 1, ...by);
	};
	replace(917, [
		{ length: 478, seed: 1000 },
		{ length: 0, seed: 0 },
		{ length: 1551, seed: 1001 },
	]);
	replace(1973, [{ length: 1853, seed: 1002 }]);
	const commit = text(changed);
	replace(858, [{ length: 886, seed: 1003 }]);
	replace(748, [{ length: 871, seed: 1004 }]);
	replace(479, [{ length: 490, seed: 1005 }]);
	return { parent: text(parent), commit, edited: text(changed) };
}

type Shown = { readonly scroller: HTMLElement; readonly section: HTMLElement; readonly destroy: () => void };

// A file in panes as the commit view shows it: in two, its parent on the left; in three, the parent and the commit's version.
function panesSection(
	parent: HTMLElement,
	path: string,
	kind: PanesKind,
	texts: { readonly parent: string; readonly commit: string; readonly edited: string },
): { readonly section: HTMLElement; readonly destroy: () => void } {
	const right = editorSection(parent, path, undefined, texts.edited);
	const slot = right.dom.parentElement;
	const section = slot?.closest("section");
	if (slot === null || section === null || section === undefined) {
		throw new Error("the editor is not in a section");
	}
	const indentation = { style: undefined, size: undefined, tabWidth: undefined };
	const shape: PanesShape =
		kind === "two"
			? { kind, leftIs: "parent", left: texts.parent, captions: { left: "parent", right: "edited" } }
			: { kind, parent: texts.parent, commit: texts.commit, captions: { left: "parent", middle: "commit", right: "edited" } };
	const panes = new Panes(right, { path, shape, revertable: true, indentation });
	slot.replaceChildren(panes.root);
	return {
		section,
		destroy: () => {
			panes.destroy();
			right.destroy();
		},
	};
}

// The long file in panes between other sections: a tall one above, and below a short file in panes too, as the reader goes on to it. `width` is the scroller's, wider than the window if need be: where wrapping falls decides whether an alignment that can't settle shows. Replaces any page shown before.
function page(width: number, kind: PanesKind): Shown {
	document.body.replaceChildren();
	const { scroller, view } = pageDoc();
	scroller.style.width = `${width}px`;
	scroller.style.flex = "none";
	const above = document.createElement("div");
	above.style.height = "3000px";
	view.append(above);
	const long = panesSection(view, "design.md", kind, versions());
	const short = lines(60, (i) => `${i}`, "line ").join("\n");
	const moved = [...lines(30, (i) => `${i}`, "line "), "moved", ...lines(30, (i) => `${i + 30}`, "line ")].join("\n");
	const after = panesSection(view, "notes.md", kind, { parent: short, commit: short, edited: moved });
	return {
		scroller,
		section: long.section,
		destroy: () => {
			long.destroy();
			after.destroy();
		},
	};
}

// Every pane's drawn height in the long file's section, and the page's: what moves when the alignment doesn't settle.
function heights(scroller: HTMLElement, section: HTMLElement): string {
	return [scroller.scrollHeight, ...[...section.querySelectorAll<HTMLElement>(".cm-editor")].map((e) => e.getBoundingClientRect().height.toFixed(2))].join(" ");
}

const SETTLE_MAX = 120;
const STILL = 8;
const STEP = 97;

type Restless = { readonly top: number; readonly heights: readonly string[] };

// Stops at each place `tops` gives (the scroller's top, the next one asked for), and lists those where the heights didn't stay put for STILL frames within SETTLE_MAX, with the heights over the last STILL frames.
async function rest(scroller: HTMLElement, section: HTMLElement, tops: () => Iterable<number>): Promise<{ readonly stops: number; readonly restless: readonly Restless[] }> {
	const restless: Restless[] = [];
	let stops = 0;
	for (const top of tops()) {
		scroller.scrollTop = top;
		stops++;
		const seen: string[] = [];
		for (let i = 0; i < SETTLE_MAX; i++) {
			await frames(1);
			seen.push(heights(scroller, section));
			const last = seen.slice(-STILL);
			if (last.length === STILL && last.every((h) => h === last[0])) {
				break;
			}
			if (i === SETTLE_MAX - 1) {
				restless.push({ top: scroller.scrollTop, heights: last });
			}
		}
	}
	return { stops, restless };
}

// Down from the top to the bottom, then back up, a wheel notch at a time.
async function sweep(kind: PanesKind): Promise<unknown> {
	const { scroller, section, destroy } = page(1244, kind);
	await settle();
	const result = await rest(scroller, section, function* () {
		for (let top = 0; top < scroller.scrollHeight - scroller.clientHeight; top += STEP) {
			yield top;
		}
		yield scroller.scrollHeight;
		for (let top = scroller.scrollTop - STEP; top > 0; top -= STEP) {
			yield top;
		}
	});
	destroy();
	return result;
}

// Scroller widths to jump at: where wrapping falls decides whether an alignment that can't settle shows, so a spread of them, among which (with this machine's fonts) leveling region starts above the viewport flipped for good at 1150 and 1300.
const JUMP_WIDTHS = Array.from({ length: 11 }, (_, i) => 1100 + i * 25);

// Straight to the bottom, past the long file never drawn, then up a wheel notch at a time through its last part; at each of JUMP_WIDTHS, on a page of its own.
async function jumpUp(kind: PanesKind): Promise<unknown> {
	const results: unknown[] = [];
	for (const width of JUMP_WIDTHS) {
		const { scroller, section, destroy } = page(width, kind);
		await settle();
		const result = await rest(scroller, section, function* () {
			yield scroller.scrollHeight;
			for (let i = 0; i < 40; i++) {
				yield scroller.scrollTop - STEP;
			}
		});
		destroy();
		results.push({ width, ...result });
	}
	return results;
}

// How far apart the panes put the unchanged lines visible whole in all of them, at most, in screen pixels; undefined where there are none.
function unevenness(scroller: HTMLElement, section: HTMLElement): number | undefined {
	const view = scroller.getBoundingClientRect();
	const shown = (editor: Element): Map<string, number> => {
		const tops = new Map<string, number>();
		for (const line of editor.querySelectorAll<HTMLElement>(".cm-line")) {
			const rect = line.getBoundingClientRect();
			const text = line.textContent;
			if (text.length > 0 && rect.top >= view.top && rect.bottom <= view.bottom && !tops.has(text)) {
				tops.set(text, rect.top);
			}
		}
		return tops;
	};
	const [first, ...others] = [...section.querySelectorAll(".cm-editor")].map(shown);
	if (first === undefined || others.length === 0) {
		throw new Error("expected panes");
	}
	let most: number | undefined;
	for (const [text, top] of first) {
		const tops = others.map((o) => o.get(text));
		if (tops.every((t) => t !== undefined)) {
			most = Math.max(most ?? 0, ...tops.map((t) => Math.abs(t - top)));
		}
	}
	return most;
}

// The section's top in the scroller, and its bottom.
function sectionSpan(scroller: HTMLElement, section: HTMLElement): { readonly top: number; readonly bottom: number } {
	const rect = section.getBoundingClientRect();
	const top = rect.top - scroller.getBoundingClientRect().top + scroller.scrollTop;
	return { top, bottom: top + rect.height };
}

// Down through the long file and back up, then straight to the bottom and up in big steps: wherever the reader stops, how far apart the panes put the lines they share.
async function level(kind: PanesKind): Promise<unknown> {
	const { scroller, section, destroy } = page(1244, kind);
	await settle();
	const uneven: { readonly top: number; readonly by: number }[] = [];
	let compared = 0;
	const at = async (top: number): Promise<void> => {
		scroller.scrollTop = top;
		await settle();
		const by = unevenness(scroller, section);
		if (by !== undefined) {
			compared++;
			if (by > 1) {
				uneven.push({ top: scroller.scrollTop, by });
			}
		}
	};
	const span = sectionSpan(scroller, section);
	for (let top = span.top; top < span.bottom; top += 400) {
		await at(top);
	}
	for (let top = span.bottom; top > span.top; top -= 400) {
		await at(top);
	}
	await at(scroller.scrollHeight);
	for (let top = scroller.scrollTop - 1300; top > span.top; top -= 1300) {
		await at(top);
	}
	destroy();
	return { compared, uneven };
}

// Having been through the long file once, steps down through it a wheel notch at a time: where what was on screen moved by more than the step, as each region leaves the top.
async function steady(kind: PanesKind): Promise<unknown> {
	const { scroller, section, destroy } = page(1244, kind);
	await settle();
	const span = sectionSpan(scroller, section);
	for (let top = span.top; top < span.bottom; top += 400) {
		scroller.scrollTop = top;
		await settle();
	}
	scroller.scrollTop = span.top;
	await settle();
	const right = section.querySelector(".pane:last-child .cm-editor");
	if (right === null) {
		throw new Error("no right pane");
	}
	const jumps: { readonly top: number; readonly moved: number }[] = [];
	let steps = 0;
	while (scroller.scrollTop + scroller.clientHeight < sectionSpan(scroller, section).bottom) {
		const view = scroller.getBoundingClientRect();
		const line = [...right.querySelectorAll<HTMLElement>(".cm-line")].find((l) => l.getBoundingClientRect().top >= view.top + STEP && l.getBoundingClientRect().top < view.bottom);
		const before = { top: scroller.scrollTop, line: line?.getBoundingClientRect().top };
		scroller.scrollTop += STEP;
		await settle();
		steps++;
		if (scroller.scrollTop === before.top) {
			throw new Error(`the scroller stopped at ${before.top}, above the long file's bottom`);
		}
		if (line !== undefined && before.line !== undefined) {
			const moved = before.line - STEP - line.getBoundingClientRect().top;
			if (Math.abs(moved) > 1) {
				jumps.push({ top: before.top, moved });
			}
		}
	}
	destroy();
	return { steps, jumps };
}

// What the harness runs, by name; assigned rather than declared on Window, which would give every renderer file the property.
const KINDS: readonly PanesKind[] = ["two", "three"];
Object.assign(window, {
	layoutScenarios: Object.fromEntries(
		KINDS.flatMap((kind) => [
			[`sweep-${kind}`, () => sweep(kind)],
			[`jumpUp-${kind}`, () => jumpUp(kind)],
			[`level-${kind}`, () => level(kind)],
			[`steady-${kind}`, () => steady(kind)],
		]),
	),
});
