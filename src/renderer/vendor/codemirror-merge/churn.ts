// A tripwire for code that dispatches decorations from measured geometry (the panes' spacers, the deletions' metrics), which CodeMirror answers by estimating heights anew, which the next measure sees: a loop that can fail to settle, flipping between states for good. Each dispatcher keeps a `churnWatch` and asks it before every dispatch; one that, with nobody touching anything, keeps dispatching while revisiting the inputs it had, the documents unchanged, is stopped and reported through `layoutChurnReport`. See CLAUDE.md "Layout feedback loops".
import { Facet } from "@codemirror/state";

// Dispatches in a row that revisit an earlier input before the watch trips; far more than a real settle takes (two or three), far fewer than a reader would sit through.
export const CHURN_MAX = 20;
// How many earlier inputs a dispatch's input is compared with: a loop of up to this period is caught. A loop needn't be a short cycle: an alignment that looped wandered among hundreds of viewports, returning within 16.
const CHURN_RING = 32;
// A dispatch this long after the one before starts a new count: churn is frame after frame.
const CHURN_GAP_MS = 1000;

// When the reader last did anything (scrolled, typed, clicked, dragged, resized the window): what they do legitimately changes, and revisits, what a dispatcher computes from, so a count starts afresh after it. A stopped dispatcher stays stopped, though, until what it computes from or its documents change: a real loop would otherwise start again on every keystroke anywhere. Per window, since every view in it shares its reader; not `scroll`, which the loops themselves cause.
let inputAt = Number.NEGATIVE_INFINITY;
// Unit tests load this in Node, where there is no window and nothing to listen to.
for (const type of typeof window === "undefined" ? [] : ["wheel", "keydown", "pointerdown", "pointermove", "touchstart", "resize"]) {
	window.addEventListener(
		type,
		(e) => {
			// Moving the pointer counts only while dragging (the scrollbar's thumb, say), which fires nothing else.
			if (!(e instanceof PointerEvent && e.type === "pointermove" && e.buttons === 0)) {
				inputAt = performance.now();
			}
		},
		{ capture: true, passive: true },
	);
}

// Where a dispatcher reports that it stopped: `what` for a reader, `details` for whoever debugs it. Without a reporter, the console.
export const layoutChurnReport = Facet.define<(what: string, details: string) => void, (what: string, details: string) => void>({
	combine: (values) => values[0] ?? ((what, details) => console.error(`suonetar: ${what}`, details)),
});

// What to do with a dispatch the caller wants: make it, or don't (stopped, or tripped just now, in which case the caller reports).
export type ChurnVerdict = "dispatch" | "stopped" | "trip";

export type ChurnWatch = {
	// Before a pass's dispatch: `input` is everything the pass computed from (viewports, widths), as a key; `docs` the documents it read, compared by identity; `wants` whether it has anything to dispatch; `now` in milliseconds; `touched` when the reader last did anything, the window's own record unless given.
	readonly pass: (input: string, docs: readonly unknown[], wants: boolean, now: number, touched?: number) => ChurnVerdict;
	// The last inputs, newest last, for a report.
	readonly recent: () => readonly string[];
};

export function churnWatch(): ChurnWatch {
	let ring: string[] = [];
	// The documents of the last pass that wanted to dispatch.
	let docsLast: readonly unknown[] = [];
	let count = 0;
	let last = Number.NEGATIVE_INFINITY;
	// The input it stopped at; undefined while running.
	let stoppedAt: string | undefined;
	const recount = (): void => {
		ring = [];
		count = 0;
	};
	return {
		pass: (input, docs, wants, now, touched = inputAt) => {
			if (touched > last) {
				recount();
			}
			// A pass with nothing to dispatch doesn't end a loop's count: a loop may dispatch every other pass.
			if (!wants) {
				return stoppedAt === undefined ? "dispatch" : "stopped";
			}
			const docsSame = docs.length === docsLast.length && docs.every((d, i) => d === docsLast[i]);
			docsLast = docs;
			if (stoppedAt !== undefined) {
				if (docsSame && input === stoppedAt) {
					return "stopped";
				}
				stoppedAt = undefined;
				recount();
			}
			count = docsSame && now - last < CHURN_GAP_MS && ring.includes(input) ? count + 1 : 0;
			last = now;
			ring = [...ring, input].slice(-CHURN_RING);
			if (count >= CHURN_MAX) {
				stoppedAt = input;
				return "trip";
			}
			return "dispatch";
		},
		recent: () => ring,
	};
}
