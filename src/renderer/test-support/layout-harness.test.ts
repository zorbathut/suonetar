import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LAYOUT_TEST_TIMEOUT, type LayoutPage, layoutPage, layoutPageRemove, layoutRun } from "../../main/test-support/layout-harness.ts";

// The layout harness (src/main/test-support/layout-harness.ts) against a page of its own.

let page: LayoutPage | undefined;

function built(): LayoutPage {
	if (page === undefined) {
		throw new Error("the page was not built");
	}
	return page;
}

beforeAll(async () => {
	page = await layoutPage(join(import.meta.dirname, "layout-harness.page.ts"));
}, LAYOUT_TEST_TIMEOUT);

afterAll(async () => {
	if (page !== undefined) {
		await layoutPageRemove(page);
	}
});

describe("layout harness", () => {
	it.concurrent("gives what a scenario returns", async () => expect(await layoutRun(built(), "quiet")).toBe(1), LAYOUT_TEST_TIMEOUT);

	it.concurrent.each(["warns", "errs"])(
		"fails a run whose page logs a warning or an error (%s)",
		async (scenario) => {
			await expect(layoutRun(built(), scenario)).rejects.toThrow(/logged/);
		},
		LAYOUT_TEST_TIMEOUT,
	);
});
