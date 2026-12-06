import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LAYOUT_TEST_TIMEOUT, type LayoutPage, layoutPage, layoutPageRemove, layoutRun } from "../main/test-support/layout-harness.ts";
import { type FuzzCase, fuzzCaseParse } from "./test-support/fuzz-case.ts";

// The layout fuzzer's page (layout-fuzz.page.ts) on cases written here: that it runs a case through, and that each of its checks reports what it is there to catch. Then every case in test-support/fuzz-fixtures, each a shrunk case the fuzzer found failing, added with the fix that made it pass.

let page: LayoutPage | undefined;

async function run(c: FuzzCase): Promise<unknown> {
	if (page === undefined) {
		throw new Error("the page was not built");
	}
	return layoutRun(page, "fuzz", { input: c, width: c.window.width, height: c.window.height, zoom: c.zoom });
}

beforeAll(async () => {
	page = await layoutPage(join(import.meta.dirname, "layout-fuzz.page.ts"));
}, LAYOUT_TEST_TIMEOUT);

afterAll(async () => {
	if (page !== undefined) {
		await layoutPageRemove(page);
	}
});

const lines = (n: number, prefix: string): string => Array.from({ length: n }, (_, i) => `${prefix} line ${i}`).join("\n");

// Two plain files with a change each, and a reader going through them every way the fuzzer knows.
const PLAIN: FuzzCase = {
	seed: 0,
	layout: "two",
	window: { width: 1200, height: 800 },
	zoom: 1,
	font: "JetBrains Mono",
	files: [
		{ path: "a.ts", parent: lines(300, "a"), commit: lines(300, "a").replace(/a line (1?0)\b/g, "changed $1"), edited: lines(300, "a").replace(/a line (1?0)\b/g, "changed $1") },
		{ path: "b.md", parent: lines(300, "b"), commit: `${lines(300, "b")}\nadded`, edited: `${lines(300, "b")}\nadded` },
	],
	actions: [
		{ kind: "wheel", by: 97 },
		{ kind: "chunk", dir: 1 },
		{ kind: "reveal", file: 1 },
		{ kind: "layout", layout: "inline" },
		{ kind: "jump", to: 0.3 },
		{ kind: "layout", layout: "three" },
		{ kind: "bottom" },
	],
};

describe("layout fuzz page", () => {
	it.concurrent(
		"runs a case through to its end, finding nothing wrong with plain files",
		async () => {
			expect(await run(PLAIN)).toEqual({ violations: [], done: PLAIN.actions.length });
		},
		LAYOUT_TEST_TIMEOUT,
	);

	it.concurrent(
		"reports each kind of violation when the page is spoiled on purpose to show it",
		async () => {
			if (page === undefined) {
				throw new Error("the page was not built");
			}
			const found = await layoutRun(page, "controls", { input: PLAIN, width: PLAIN.window.width, height: PLAIN.window.height });
			expect(found).toEqual({
				unsettled: ["unsettled"],
				moved: ["moved"],
				movedBack: ["moved"],
				movedBackLagged: [],
				movedBackLate: ["moved"],
				clamped: [],
				clampedAfterJump: ["moved"],
				drifted: ["landing", "moved"],
				wheel: ["wheel"],
				estimate: ["estimate"],
				landing: ["landing"],
				uneven: ["uneven"],
				logged: ["logged"],
			});
		},
		LAYOUT_TEST_TIMEOUT,
	);
});

const FIXTURES = join(import.meta.dirname, "test-support/fuzz-fixtures");

describe("layout fuzz fixtures", () => {
	it.concurrent.each(
		readdirSync(FIXTURES)
			.filter((f) => f.endsWith(".json"))
			.sort(),
	)(
		"%s",
		async (name) => {
			const c = fuzzCaseParse(JSON.parse(readFileSync(join(FIXTURES, name), "utf8")));
			expect(await run(c)).toEqual({ violations: [], done: c.actions.length });
		},
		LAYOUT_TEST_TIMEOUT,
	);
});
