import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LAYOUT_TEST_TIMEOUT, type LayoutPage, layoutPage, layoutPageRemove, layoutRun } from "../main/test-support/layout-harness.ts";

// The panes' alignment under real layout, in Electron (panes-layout.page.ts): a file of long wrapped paragraphs in two and three panes, in the app's scroller.

let page: LayoutPage | undefined;

type Rest = { readonly stops: number; readonly restless: readonly unknown[] };

function object(value: unknown): object {
	if (typeof value !== "object" || value === null) {
		throw new Error(`expected an object, got ${JSON.stringify(value)}`);
	}
	return value;
}

function rest(value: unknown): Rest {
	const r = object(value);
	const stops = "stops" in r ? r.stops : undefined;
	const restless = "restless" in r ? r.restless : undefined;
	if (typeof stops !== "number" || !Array.isArray(restless)) {
		throw new Error(`expected stops and restless places, got ${JSON.stringify(value)}`);
	}
	return { stops, restless };
}

async function run(scenario: string): Promise<unknown> {
	if (page === undefined) {
		throw new Error("the page was not built");
	}
	return layoutRun(page, scenario);
}

beforeAll(async () => {
	page = await layoutPage(join(import.meta.dirname, "panes-layout.page.ts"));
}, LAYOUT_TEST_TIMEOUT);

afterAll(async () => {
	if (page !== undefined) {
		await layoutPageRemove(page);
	}
});

describe.each(["two", "three"])("panes alignment in %s panes", (kind) => {
	it.concurrent(
		"comes to rest at every place on the way down through a file of long paragraphs and back up",
		async () => {
			const r = rest(await run(`sweep-${kind}`));
			// Enough to have passed through the file both ways.
			expect(r.stops).toBeGreaterThan(100);
			expect(r.restless).toEqual([]);
		},
		LAYOUT_TEST_TIMEOUT,
	);

	it.concurrent(
		"comes to rest at every place on the way up after jumping past the file to the bottom, at widths that wrap it differently",
		async () => {
			const results = await run(`jumpUp-${kind}`);
			if (!Array.isArray(results)) {
				throw new Error(`expected a result per width, got ${JSON.stringify(results)}`);
			}
			expect(results.length).toBeGreaterThan(1);
			for (const result of results) {
				const r = rest(result);
				expect(r.stops).toBe(41);
				expect(r.restless, JSON.stringify(result)).toEqual([]);
			}
		},
		LAYOUT_TEST_TIMEOUT,
	);

	it.concurrent(
		"keeps the lines the panes share level on screen wherever the reader stops",
		async () => {
			const r = object(await run(`level-${kind}`));
			expect(r).toMatchObject({ uneven: [] });
			expect("compared" in r && typeof r.compared === "number" && r.compared).toBeGreaterThan(5);
		},
		LAYOUT_TEST_TIMEOUT,
	);

	it.concurrent(
		"moves what is on screen by just the step, scrolling down through a file seen before",
		async () => {
			const r = object(await run(`steady-${kind}`));
			expect(r).toMatchObject({ jumps: [] });
			expect("steps" in r && typeof r.steps === "number" && r.steps).toBeGreaterThan(50);
		},
		LAYOUT_TEST_TIMEOUT,
	);
});
