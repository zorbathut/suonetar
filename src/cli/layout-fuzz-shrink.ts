// Shrinking a failing layout-fuzz case (layout-fuzz.ts): greedily smaller cases that still fail, within a budget of tries. Kept apart from running cases, so it can be tested with a predicate of its own.
import type { FuzzAction, FuzzCase } from "../renderer/test-support/fuzz-case.ts";

// The case with a run of lines of one of a file's texts dropped; undefined where that drops nothing.
function linesDrop(c: FuzzCase, file: number, which: "parent" | "commit" | "edited", from: number, count: number): FuzzCase | undefined {
	const text = c.files[file]?.[which];
	if (text === null || text === undefined) {
		return undefined;
	}
	const lines = text.split("\n");
	if (from >= lines.length) {
		return undefined;
	}
	lines.splice(from, count);
	const shorter = lines.join("\n");
	// An empty text splits into one empty line, which drops to the same empty text.
	if (shorter === text) {
		return undefined;
	}
	return { ...c, files: c.files.map((f, i) => (i === file ? { ...f, [which]: shorter } : f)) };
}

// The case without file `index`; actions naming files by index follow the removal, and those naming it go.
function fileDrop(c: FuzzCase, index: number): FuzzCase {
	const actions = c.actions.flatMap((a): FuzzAction[] => (a.kind !== "reveal" ? [a] : a.file === index ? [] : [{ ...a, file: a.file > index ? a.file - 1 : a.file }]));
	return { ...c, files: c.files.filter((_, i) => i !== index), actions };
}

// Tries, in turn: the actions up to the first failing one (`lastNeeded`), dropping each action, each file (keeping one), and halving runs of lines in each text; keeps each candidate `fails` says still fails, and stops trying once `budget` tries are spent. The smallest case found, and the tries it took.
export async function fuzzCaseShrink(
	c: FuzzCase,
	lastNeeded: number,
	fails: (candidate: FuzzCase) => Promise<boolean>,
	budget: number,
): Promise<{ readonly small: FuzzCase; readonly tries: number }> {
	let tries = 0;
	let best = c;
	const attempt = async (candidate: FuzzCase | undefined): Promise<boolean> => {
		if (candidate === undefined || tries >= budget) {
			return false;
		}
		tries++;
		if (await fails(candidate)) {
			best = candidate;
			return true;
		}
		return false;
	};
	if (lastNeeded >= 0) {
		await attempt({ ...best, actions: best.actions.slice(0, lastNeeded + 1) });
	}
	for (let i = best.actions.length - 1; i >= 0; i--) {
		await attempt({ ...best, actions: best.actions.filter((_, j) => j !== i) });
	}
	for (let i = best.files.length - 1; i >= 0 && best.files.length > 1; i--) {
		await attempt(fileDrop(best, i));
	}
	for (let f = 0; f < best.files.length; f++) {
		for (const which of ["parent", "commit", "edited"] as const) {
			const length = (): number => best.files[f]?.[which]?.split("\n").length ?? 0;
			for (let size = Math.ceil(length() / 2); size >= 1 && tries < budget; size = size === 1 ? 0 : Math.ceil(size / 2)) {
				for (let from = 0; from < length() && tries < budget; ) {
					if (!(await attempt(linesDrop(best, f, which, from, size)))) {
						from += size;
					}
				}
			}
		}
	}
	return { small: best, tries };
}
