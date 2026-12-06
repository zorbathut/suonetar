// Cases for the layout fuzzer (layout-fuzz.page.ts runs one, src/cli/layout-fuzz.ts makes, runs and shrinks them): a commit of files and what a reader does to it, made from a seed. Plain data, saved as JSON for a failure and as a regression fixture, so it must keep loading as it grows: fields are keyed by name, new ones optional, and an unknown action kind is refused rather than skipped. No DOM and no Node, so both sides import it. See CLAUDE.md "Layout feedback loops".

export const FUZZ_LAYOUTS = ["inline", "two", "three"] as const;
export type FuzzLayout = (typeof FUZZ_LAYOUTS)[number];

export const FUZZ_FONTS = ["JetBrains Mono", "IBM Plex Mono"] as const;
export type FuzzFont = (typeof FUZZ_FONTS)[number];

// A file's text before the commit, as the commit makes it, and as the reader has edited it; null where the file doesn't exist (JSON has no undefined).
export type FuzzFile = { readonly path: string; readonly parent: string | null; readonly commit: string | null; readonly edited: string | null };

// What the reader does. `at` and `to` are fractions (of what's visible, of the page), so a case means the same at any size.
export type FuzzAction =
	| { readonly kind: "wheel"; readonly by: number }
	| { readonly kind: "jump"; readonly to: number }
	| { readonly kind: "bottom" }
	| { readonly kind: "reveal"; readonly file: number }
	| { readonly kind: "chunk"; readonly dir: 1 | -1 }
	| { readonly kind: "file"; readonly dir: 1 | -1 }
	| { readonly kind: "layout"; readonly layout: FuzzLayout }
	// The sidebar's width, which narrows or widens the document beside it.
	| { readonly kind: "side"; readonly width: number }
	| { readonly kind: "type"; readonly at: number; readonly text: string }
	| { readonly kind: "delete"; readonly at: number; readonly lines: number }
	| { readonly kind: "unfold"; readonly at: number };

export const FUZZ_ACTION_KINDS = [
	"wheel",
	"jump",
	"bottom",
	"reveal",
	"chunk",
	"file",
	"layout",
	"side",
	"type",
	"delete",
	"unfold",
] as const satisfies readonly FuzzAction["kind"][];

export type FuzzCase = {
	readonly seed: number;
	readonly layout: FuzzLayout;
	// The window's size in device-independent pixels, and the page's zoom (how a case gets a device pixel ratio other than 1).
	readonly window: { readonly width: number; readonly height: number };
	readonly zoom: number;
	readonly font: FuzzFont;
	readonly files: readonly FuzzFile[];
	readonly actions: readonly FuzzAction[];
};

// A wheel notch, in CSS pixels.
export const FUZZ_NOTCH = 97;

// A seeded generator, mulberry32: the same seed gives the same case on every machine.
function random(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type Rng = {
	readonly next: () => number;
	readonly int: (min: number, max: number) => number;
	readonly pick: <T>(items: readonly T[]) => T;
	readonly weighted: <T>(items: readonly (readonly [T, number])[]) => T;
};

function rng(seed: number): Rng {
	const next = random(seed);
	const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
	const pick = <T>(items: readonly T[]): T => {
		const item = items[int(0, items.length - 1)];
		if (item === undefined) {
			throw new Error("picking from nothing");
		}
		return item;
	};
	const weighted = <T>(items: readonly (readonly [T, number])[]): T => {
		let left = next() * items.reduce((sum, [, w]) => sum + w, 0);
		for (const [item, w] of items) {
			left -= w;
			if (left < 0) {
				return item;
			}
		}
		return pick(items.map(([item]) => item));
	};
	return { next, int, pick, weighted };
}

const WORDS =
	"the of and to in is that for it as with was on be by this are from or at an which have not but all can were their has more one will would other some also into its these only than then when may each there such two could between both after over where very most so under through any".split(
		" ",
	);

// A line of words `length` long, words' boundaries falling where they fall.
function prose(r: Rng, length: number): string {
	let text = "";
	while (text.length < length) {
		text += `${r.pick(WORDS)} `;
	}
	return text.slice(0, length).trimEnd();
}

const INDENTS = ["", "", "\t", "\t\t", "  ", "    ", "        ", "\t  "];

// A line of code-like text: an indent, then up to `max` characters.
function code(r: Rng, max: number): string {
	const body = prose(r, r.int(0, max)).replaceAll(" ", r.pick([" ", "_", ".", "(", " = "]));
	return `${r.pick(INDENTS)}${body}`;
}

// Lengths spread over orders of magnitude, as a design doc's paragraphs are.
function paragraphLength(r: Rng): number {
	return Math.round(Math.exp(r.next() * Math.log(8000)));
}

type Style = "code" | "prose" | "mixed";

function lineMake(r: Rng, style: Style): string {
	switch (style) {
		case "code":
			return r.next() < 0.1 ? "" : code(r, r.pick([20, 60, 120, 300]));
		case "prose":
			return prose(r, paragraphLength(r));
		case "mixed":
			return r.next() < 0.2 ? "" : r.next() < 0.5 ? code(r, 120) : prose(r, paragraphLength(r));
		default: {
			const never: never = style;
			throw new Error(`unknown style ${String(never)}`);
		}
	}
}

function linesMake(r: Rng, style: Style, count: number): string[] {
	const lines: string[] = [];
	for (let i = 0; i < count; i++) {
		lines.push(lineMake(r, style));
		// Prose comes as paragraphs between blank lines.
		if (style === "prose") {
			lines.push("");
		}
	}
	return lines;
}

// Changes `lines` in place, as a commit or an edit would: hunks that insert, delete or replace, a big deletion now and then (which the inline view groups lazily), and a block moved.
function hunksApply(r: Rng, style: Style, lines: string[], count: number): void {
	for (let h = 0; h < count; h++) {
		const at = r.int(0, lines.length);
		const size = r.weighted([
			[r.int(1, 3), 6],
			[r.int(4, 30), 3],
			[r.int(100, 600), 1],
		]);
		const op = r.weighted<"insert" | "delete" | "replace" | "move">([
			["insert", 3],
			["delete", 3],
			["replace", 4],
			["move", 1],
		]);
		switch (op) {
			case "insert":
				lines.splice(at, 0, ...linesMake(r, style, Math.min(size, 60)));
				break;
			case "delete":
				lines.splice(at, size);
				break;
			case "replace":
				lines.splice(at, Math.min(size, 30), ...linesMake(r, style, r.int(1, Math.min(size, 30))));
				break;
			case "move": {
				const block = lines.splice(at, Math.min(size, 20));
				lines.splice(r.int(0, lines.length), 0, ...block);
				break;
			}
			default: {
				const never: never = op;
				throw new Error(`unknown hunk ${String(never)}`);
			}
		}
	}
}

function fileMake(r: Rng, index: number): FuzzFile {
	const style = r.weighted<Style>([
		["code", 3],
		["prose", 3],
		["mixed", 2],
	]);
	const count = style === "prose" ? r.int(1, 120) : r.int(1, r.pick([30, 200, 800]));
	const parent = linesMake(r, style, count);
	const commit = [...parent];
	hunksApply(r, style, commit, r.int(1, 8));
	const edited = [...commit];
	if (r.next() < 0.4) {
		hunksApply(r, style, edited, r.int(1, 3));
	}
	const existence = r.weighted<"both" | "added" | "deleted">([
		["both", 12],
		["added", 1],
		["deleted", 1],
	]);
	const ext = style === "code" ? r.pick(["ts", "rs", "cs", "py"]) : "md";
	return {
		path: `dir${index % 3}/file${index}.${ext}`,
		parent: existence === "added" ? null : parent.join("\n"),
		commit: existence === "deleted" ? null : commit.join("\n"),
		edited: existence === "deleted" ? null : edited.join("\n"),
	};
}

function actionMake(r: Rng, files: number): FuzzAction {
	const kind = r.weighted<FuzzAction["kind"]>([
		["wheel", 35],
		["jump", 10],
		["bottom", 4],
		["reveal", 8],
		["chunk", 10],
		["file", 5],
		["layout", 6],
		["side", 5],
		["type", 8],
		["delete", 5],
		["unfold", 4],
	]);
	switch (kind) {
		case "wheel":
			return { kind, by: FUZZ_NOTCH * r.pick([-5, -3, -2, -1, -1, 1, 1, 1, 2, 3, 5]) };
		case "jump":
			return { kind, to: r.next() };
		case "bottom":
			return { kind };
		case "reveal":
			return { kind, file: r.int(0, files - 1) };
		case "chunk":
		case "file":
			return { kind, dir: r.pick([1, -1] as const) };
		case "layout":
			return { kind, layout: r.pick(FUZZ_LAYOUTS) };
		case "side":
			return { kind, width: r.int(0, 900) };
		case "type":
			return { kind, at: r.next(), text: r.next() < 0.5 ? prose(r, paragraphLength(r)) : `${prose(r, r.int(0, 80))}\n${prose(r, r.int(0, 80))}` };
		case "delete":
			return { kind, at: r.next(), lines: r.int(1, 12) };
		case "unfold":
			return { kind, at: r.next() };
		default: {
			const never: never = kind;
			throw new Error(`unknown action ${String(never)}`);
		}
	}
}

// The least a window leaves the document, in CSS pixels, beside the app's 340px sidebar: narrower is a window no reader works in, where CodeMirror itself stops converging.
const DOC_WIDTH_MIN = 500;
const DOC_HEIGHT_MIN = 400;
const SIDEBAR = 340;

export function fuzzCaseMake(seed: number): FuzzCase {
	const r = rng(seed);
	const files = Array.from({ length: r.int(1, 6) }, (_, i) => fileMake(r, i));
	const zoom = r.pick([1, 1, 1, 1, 0.9, 1.1, 1.25, 1.5, 1.75, 2]);
	const width = Math.ceil((DOC_WIDTH_MIN + SIDEBAR) * zoom);
	const height = Math.ceil(DOC_HEIGHT_MIN * zoom);
	return {
		seed,
		layout: r.weighted<FuzzLayout>([
			["inline", 4],
			["two", 4],
			["three", 2],
		]),
		window: { width: r.int(width, Math.max(width, 1900)), height: r.int(height, Math.max(height, 1200)) },
		zoom,
		font: r.pick(FUZZ_FONTS),
		files,
		actions: Array.from({ length: r.int(5, 40) }, () => actionMake(r, files.length)),
	};
}

// Reading a saved case: everything checked, since the file may have been written by an older version, or by hand.
export function fuzzCaseParse(value: unknown): FuzzCase {
	const o = record(value, "a case");
	const window = record(o.window, "window");
	return {
		seed: num(o.seed, "seed"),
		layout: oneOf(o.layout, FUZZ_LAYOUTS, "layout"),
		window: { width: num(window.width, "window.width"), height: num(window.height, "window.height") },
		zoom: num(o.zoom, "zoom"),
		font: oneOf(o.font, FUZZ_FONTS, "font"),
		files: list(o.files, "files").map((f, i) => {
			const file = record(f, `files[${i}]`);
			return { path: str(file.path, "path"), parent: text(file.parent, "parent"), commit: text(file.commit, "commit"), edited: text(file.edited, "edited") };
		}),
		actions: list(o.actions, "actions").map((a, i) => actionParse(record(a, `actions[${i}]`), i)),
	};
}

function actionParse(a: Readonly<Record<string, unknown>>, i: number): FuzzAction {
	const where = `actions[${i}]`;
	const kind = oneOf(a.kind, FUZZ_ACTION_KINDS, `${where}.kind`);
	switch (kind) {
		case "wheel":
			return { kind, by: num(a.by, `${where}.by`) };
		case "jump":
			return { kind, to: num(a.to, `${where}.to`) };
		case "bottom":
			return { kind };
		case "reveal":
			return { kind, file: num(a.file, `${where}.file`) };
		case "chunk":
		case "file":
			return { kind, dir: oneOf(a.dir, [1, -1] as const, `${where}.dir`) };
		case "layout":
			return { kind, layout: oneOf(a.layout, FUZZ_LAYOUTS, `${where}.layout`) };
		case "side":
			return { kind, width: num(a.width, `${where}.width`) };
		case "type":
			return { kind, at: num(a.at, `${where}.at`), text: str(a.text, `${where}.text`) };
		case "delete":
			return { kind, at: num(a.at, `${where}.at`), lines: num(a.lines, `${where}.lines`) };
		case "unfold":
			return { kind, at: num(a.at, `${where}.at`) };
		default: {
			const never: never = kind;
			throw new Error(`unknown action ${String(never)}`);
		}
	}
}

function record(v: unknown, what: string): Readonly<Record<string, unknown>> {
	if (typeof v !== "object" || v === null || Array.isArray(v)) {
		throw new Error(`${what} is not an object`);
	}
	return Object.fromEntries(Object.entries(v));
}

function list(v: unknown, what: string): readonly unknown[] {
	if (!Array.isArray(v)) {
		throw new Error(`${what} is not a list`);
	}
	return v;
}

function num(v: unknown, what: string): number {
	if (typeof v !== "number" || !Number.isFinite(v)) {
		throw new Error(`${what} is not a number`);
	}
	return v;
}

function str(v: unknown, what: string): string {
	if (typeof v !== "string") {
		throw new Error(`${what} is not a string`);
	}
	return v;
}

function text(v: unknown, what: string): string | null {
	return v === null ? null : str(v, what);
}

function oneOf<T extends string | number>(v: unknown, values: readonly T[], what: string): T {
	const found = values.find((x) => x === v);
	if (found === undefined) {
		throw new Error(`${what} is ${JSON.stringify(v)}, not one of ${values.join(", ")}`);
	}
	return found;
}
