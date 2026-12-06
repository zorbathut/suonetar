import { describe, expect, it } from "vitest";
import { type FuzzCase, fuzzCaseMake } from "../renderer/test-support/fuzz-case.ts";
import { fuzzCaseShrink } from "./layout-fuzz-shrink.ts";

// A case with a known culprit: file 2's commit has a line "CULPRIT", and action 3 reveals file 2.
function culpritCase(): FuzzCase {
	const c = fuzzCaseMake(5);
	const files = [0, 1, 2, 3].map((i) => ({ path: `f${i}.md`, parent: "p1\np2\np3", commit: i === 2 ? "c1\nc2\nCULPRIT\nc4\nc5\nc6" : "c1\nc2", edited: "e1" }));
	return {
		...c,
		files,
		actions: [{ kind: "wheel", by: 97 }, { kind: "bottom" }, { kind: "jump", to: 0.5 }, { kind: "reveal", file: 2 }, { kind: "wheel", by: -97 }, { kind: "bottom" }],
	};
}

// Fails while some file's commit holds the culprit and an action reveals that file.
async function culpritFails(c: FuzzCase): Promise<boolean> {
	const index = c.files.findIndex((f) => f.commit?.includes("CULPRIT"));
	return index !== -1 && c.actions.some((a) => a.kind === "reveal" && a.file === index);
}

describe("fuzzCaseShrink", () => {
	it("keeps only what the failure needs: the one action, the one file, the one line, renumbering what names files", async () => {
		const { small } = await fuzzCaseShrink(culpritCase(), 3, culpritFails, 1000);
		expect(small.actions).toEqual([{ kind: "reveal", file: 0 }]);
		expect(small.files).toHaveLength(1);
		expect(small.files[0]?.commit).toBe("CULPRIT");
		expect(small.files[0]?.parent).toBe("");
	});

	it("stops trying once its budget is spent, keeping what it found so far", async () => {
		let calls = 0;
		const { small, tries } = await fuzzCaseShrink(
			culpritCase(),
			3,
			async (c) => {
				calls++;
				return culpritFails(c);
			},
			3,
		);
		expect(tries).toBe(3);
		expect(calls).toBe(3);
		expect(await culpritFails(small)).toBe(true);
	});

	it("gives the case back as it was when nothing smaller fails", async () => {
		const c = culpritCase();
		expect((await fuzzCaseShrink(c, 3, async (x) => x === c, 1000)).small).toBe(c);
	});
});
