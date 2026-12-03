// Suonetar's own, not upstream's (see VENDOR.md): which text of a chunk shown as a block gets a changed-text mark, for every view that draws them.

import type { Text } from "@codemirror/state";
import type { Chunk } from "./chunk";

// A range in document positions.
export type Mark = { readonly from: number; readonly to: number };

// Whether everything in [at, end) outside the sorted `ranges` is whitespace.
function gapsBlank(text: Text, ranges: readonly Mark[], at: number, end: number): boolean {
	for (const range of ranges) {
		if (/\S/.test(text.sliceString(at, range.from))) {
			return false;
		}
		at = range.to;
	}
	return !/\S/.test(text.sliceString(at, end));
}

// The chunk's changes on `side`, in `text` (that side's document), on the lines that meet [from, to) and clipped to it: split at line breaks, sorted, and with no marks on a line the changes cover whole, since there the line's own mark (a tint, or the panes' stripe for the draft's edits) already says the line changed, and a mark across all of its text is noise. A line is covered whole when everything on it outside the changes is whitespace, so a line rewritten with its indentation kept counts, and so does a line of only whitespace that changed. Whole is judged on the full line, whatever the window cuts.
export function chunkMarks(chunk: Chunk, text: Text, side: "a" | "b", from: number, to: number): Mark[] {
	const isA = side === "a";
	const start = isA ? chunk.fromA : chunk.fromB;
	const end = Math.min(isA ? chunk.toA : chunk.toB, text.length);
	// In document positions, within the chunk: a change can start at the line break before it.
	const changes: Mark[] = [];
	for (const change of chunk.changes) {
		const changeFrom = Math.max(start, start + (isA ? change.fromA : change.fromB));
		const changeTo = Math.min(end, start + (isA ? change.toA : change.toB));
		if (changeFrom < changeTo) {
			changes.push({ from: changeFrom, to: changeTo });
		}
	}
	const first = Math.max(start, from);
	const last = Math.min(end, to);
	const marks: Mark[] = [];
	if (changes.length === 0 || first >= last) {
		return marks;
	}
	let changeI = 0;
	for (let line = text.lineAt(first); ; line = text.line(line.number + 1)) {
		while (changeI < changes.length && changes[changeI].to <= line.from) {
			changeI++;
		}
		const ranges: Mark[] = [];
		for (let i = changeI; i < changes.length && changes[i].from < line.to; i++) {
			const change = changes[i];
			const rangeFrom = Math.max(change.from, line.from);
			const rangeTo = Math.min(change.to, line.to);
			if (rangeFrom < rangeTo) {
				ranges.push({ from: rangeFrom, to: rangeTo });
			}
		}
		if (!gapsBlank(text, ranges, line.from, line.to)) {
			for (const range of ranges) {
				const markFrom = Math.max(range.from, from);
				const markTo = Math.min(range.to, to);
				if (markFrom < markTo) {
					marks.push({ from: markFrom, to: markTo });
				}
			}
		}
		if (line.to + 1 >= last || line.number === text.lines) {
			break;
		}
	}
	return marks;
}
