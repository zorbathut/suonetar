import { describe, expect, it } from "vitest";
import { FUZZ_ACTION_KINDS, fuzzCaseMake, fuzzCaseParse } from "./fuzz-case.ts";

describe("fuzz cases", () => {
	it("makes the same case from the same seed, and different ones from others", () => {
		expect(fuzzCaseMake(7)).toEqual(fuzzCaseMake(7));
		expect(fuzzCaseMake(7)).not.toEqual(fuzzCaseMake(8));
	});

	it("makes cases that read back as they were written, and that use every action kind between them", () => {
		const kinds = new Set<string>();
		for (let seed = 0; seed < 200; seed++) {
			const c = fuzzCaseMake(seed);
			expect(fuzzCaseParse(JSON.parse(JSON.stringify(c)))).toEqual(c);
			expect(c.files.length).toBeGreaterThan(0);
			for (const f of c.files) {
				// A file exists on at least one side of the commit, and is edited only where the commit has it.
				expect(f.parent !== null || f.commit !== null).toBe(true);
				expect(f.commit === null).toBe(f.edited === null);
			}
			for (const a of c.actions) {
				kinds.add(a.kind);
				if (a.kind === "reveal") {
					expect(a.file).toBeLessThan(c.files.length);
				}
			}
		}
		expect([...kinds].sort()).toEqual([...FUZZ_ACTION_KINDS].sort());
	});

	it("refuses an action kind it doesn't know, and a case missing a field", () => {
		const c = JSON.parse(JSON.stringify(fuzzCaseMake(1)));
		expect(() => fuzzCaseParse({ ...c, actions: [{ kind: "teleport" }] })).toThrow(/teleport/);
		const { zoom: _, ...noZoom } = c;
		expect(() => fuzzCaseParse(noZoom)).toThrow(/zoom/);
	});
});
