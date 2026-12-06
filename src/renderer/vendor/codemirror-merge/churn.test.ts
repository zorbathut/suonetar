import { describe, expect, it } from "vitest";
import { CHURN_MAX, type ChurnVerdict, churnWatch } from "./churn";

const DOC = {};

// Passes, 16ms apart from `start`, each wanting to dispatch, over `inputs` in turn; the verdicts.
function run(watch: ReturnType<typeof churnWatch>, inputs: readonly string[], start = 0, docs: () => readonly unknown[] = () => [DOC]): ChurnVerdict[] {
	return inputs.map((input, i) => watch.pass(input, docs(), true, start + i * 16, Number.NEGATIVE_INFINITY));
}

function cycle(period: number, passes: number): string[] {
	return Array.from({ length: passes }, (_, i) => `state ${i % period}`);
}

describe("churnWatch", () => {
	it.each([2, 3, 32])("trips once a cycle of period %i has revisited its inputs CHURN_MAX times in a row, then stops dispatching", (period) => {
		const watch = churnWatch();
		const verdicts = run(watch, cycle(period, period + CHURN_MAX + 5));
		const trip = verdicts.indexOf("trip");
		expect(trip).toBe(period - 1 + CHURN_MAX);
		expect(verdicts.slice(0, trip).every((v) => v === "dispatch")).toBe(true);
		expect(verdicts.filter((v) => v === "trip")).toHaveLength(1);
	});

	it("keeps stopped while the input and the documents stay, and starts afresh on a new input", () => {
		const watch = churnWatch();
		run(watch, cycle(2, CHURN_MAX + 2));
		const at = watch.recent().at(-1) ?? "";
		expect(watch.pass(at, [DOC], true, 10_000, Number.NEGATIVE_INFINITY)).toBe("stopped");
		expect(watch.pass("elsewhere", [DOC], true, 10_016, Number.NEGATIVE_INFINITY)).toBe("dispatch");
		expect(run(watch, cycle(2, CHURN_MAX), 10_032)).not.toContain("trip");
	});

	it("doesn't count inputs that keep changing, as scrolling's do", () => {
		const watch = churnWatch();
		expect(
			run(
				watch,
				Array.from({ length: 200 }, (_, i) => `scrolled ${i}`),
			),
		).not.toContain("trip");
	});

	it("doesn't count a revisited input after a document change", () => {
		const watch = churnWatch();
		let doc = 0;
		// A new document every pass, as typing gives.
		expect(run(watch, cycle(2, 100), 0, () => [doc++])).not.toContain("trip");
	});

	it("keeps counting across passes with nothing to dispatch, since a loop may dispatch every other pass", () => {
		const watch = churnWatch();
		const verdicts: ChurnVerdict[] = [];
		for (let i = 0; i < 2 * (CHURN_MAX + 4); i++) {
			verdicts.push(watch.pass(`state ${Math.floor(i / 2) % 2}`, [DOC], i % 2 === 0, i * 16, Number.NEGATIVE_INFINITY));
		}
		expect(verdicts).toContain("trip");
	});

	it("starts a new count after a pause, as a reader coming back to a place does", () => {
		const watch = churnWatch();
		const verdicts = cycle(2, 100).map((input, i) => watch.pass(input, [DOC], true, i * 2000, Number.NEGATIVE_INFINITY));
		expect(verdicts).not.toContain("trip");
	});

	it("doesn't count while the reader keeps doing things, as dragging a window edge or scrolling back and forth over a few places revisits the same inputs", () => {
		const watch = churnWatch();
		// Each pass just after an input.
		const verdicts = cycle(2, 200).map((input, i) => watch.pass(input, [DOC], true, i * 16, i * 16 - 1));
		expect(verdicts).not.toContain("trip");
	});

	it("keeps a stopped dispatcher stopped when the reader does something that changes nothing it computes from", () => {
		const watch = churnWatch();
		run(watch, cycle(2, CHURN_MAX + 2));
		const at = watch.recent().at(-1) ?? "";
		expect(watch.pass(at, [DOC], true, 5000, 4990)).toBe("stopped");
		expect(watch.pass("scrolled on", [DOC], true, 5016, 5010)).toBe("dispatch");
	});

	it("starts a new count when the documents changed between two dispatches, with a pass between that dispatched nothing", () => {
		const watch = churnWatch();
		let doc = 0;
		const verdicts: ChurnVerdict[] = [];
		for (let i = 0; i < 100; i++) {
			// Typing between every pair of dispatches, seen only by the quiet pass between them.
			verdicts.push(watch.pass(`state ${i % 2}`, [doc], true, i * 32, Number.NEGATIVE_INFINITY));
			doc++;
			watch.pass(`state ${i % 2}`, [doc], false, i * 32 + 16, Number.NEGATIVE_INFINITY);
		}
		expect(verdicts).not.toContain("trip");
	});
});
