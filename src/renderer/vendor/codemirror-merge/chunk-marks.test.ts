import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { Chunk } from "./chunk";
import { chunkMarks } from "./chunk-marks";
import { Change } from "./diff";

function doc(text: string): Text {
	return Text.of(text.split("\n"));
}

// The text of each mark on `side` within [from, to), checking what every caller relies on: marks sorted, non-empty, inside the document and the window, none across a line break.
function marked(chunk: Chunk, text: Text, side: "a" | "b", from = 0, to = text.length): string[] {
	const marks = chunkMarks(chunk, text, side, from, to);
	let end = from;
	for (const mark of marks) {
		expect(mark.from).toBeGreaterThanOrEqual(end);
		expect(mark.to).toBeGreaterThan(mark.from);
		expect(mark.to).toBeLessThanOrEqual(Math.min(to, text.length));
		end = mark.to;
	}
	const texts = marks.map((m) => text.sliceString(m.from, m.to));
	expect(texts.filter((t) => t.includes("\n"))).toEqual([]);
	return texts;
}

describe("chunkMarks", () => {
	// "the old" became "the new" plus a whole new line, as one change running from mid-line through the new one.
	const editedA = doc("keep\nthe old\nkeep");
	const editedB = doc("keep\nthe new\nbrand new line\nkeep");
	const edited = new Chunk([new Change(4, 7, 4, 22)], 5, 13, 5, 28);

	it("marks the edited part of a line but not a line the change covers whole", () => {
		expect(marked(edited, editedB, "b")).toEqual(["new"]);
		expect(marked(edited, editedA, "a")).toEqual(["old"]);
	});

	it("drops a wholly deleted line on the deleted side", () => {
		const deleted = new Chunk([new Change(4, 22, 4, 7)], 5, 28, 5, 13);
		expect(marked(deleted, editedB, "a")).toEqual(["new"]);
		expect(marked(deleted, editedA, "b")).toEqual(["old"]);
	});

	it("drops a line rewritten outright, its indentation kept", () => {
		const a = doc("x\n    let a = 1;\ny");
		const b = doc("x\n    const b = 2;\ny");
		const chunk = new Chunk([new Change(4, 14, 4, 16)], 2, 17, 2, 19);
		expect(marked(chunk, a, "a")).toEqual([]);
		expect(marked(chunk, b, "b")).toEqual([]);
	});

	it("drops a line that changes separated only by whitespace cover together", () => {
		const a = doc("x\nfoo bar\ny");
		const b = doc("x\nbaz qux\ny");
		const chunk = new Chunk([new Change(0, 3, 0, 3), new Change(4, 7, 4, 7)], 2, 10, 2, 10);
		expect(marked(chunk, a, "a")).toEqual([]);
		expect(marked(chunk, b, "b")).toEqual([]);
	});

	it("drops a line of nothing but whitespace, and keeps a re-indent of a line with text", () => {
		const blank = new Chunk([new Change(0, 0, 0, 2)], 2, 5, 2, 7);
		expect(marked(blank, doc("x\n    \ny"), "b")).toEqual([]);
		const reindented = new Chunk([new Change(0, 0, 0, 2)], 2, 6, 2, 8);
		expect(marked(reindented, doc("x\n    y\nz"), "b")).toEqual(["  "]);
	});

	it("splits a change across lines changed in part at the line break", () => {
		const a = doc("x\none two\nthree four\ny");
		const b = doc("x\none 2\n3 four\ny");
		const chunk = new Chunk([new Change(4, 13, 4, 7)], 2, 21, 2, 15);
		expect(marked(chunk, a, "a")).toEqual(["two", "three"]);
		expect(marked(chunk, b, "b")).toEqual(["2", "3"]);
	});

	it("clips a change that starts at the line break before the chunk", () => {
		const chunk = new Chunk([new Change(-1, -1, -1, 1)], 2, 5, 2, 6);
		const b = doc("x\nNab\nz");
		expect(chunkMarks(chunk, b, "b", 0, b.length)).toEqual([{ from: 2, to: 3 }]);
	});

	it("stops at the end of a document without a final line break", () => {
		const chunk = new Chunk([new Change(1, 3, 1, 4)], 2, 5, 2, 6);
		expect(marked(chunk, doc("x\nab"), "a")).toEqual(["b"]);
		expect(marked(chunk, doc("x\nacd"), "b")).toEqual(["cd"]);
	});

	it("judges a line whole before clipping it to the window", () => {
		// "brand new line" is 13..27 and "new" 9..12 in `editedB`.
		expect(marked(edited, editedB, "b", 17, 20)).toEqual([]);
		expect(marked(edited, editedB, "b", 10, 20)).toEqual(["ew"]);
		expect(marked(edited, editedB, "b", 0, 10)).toEqual(["n"]);
	});
});
