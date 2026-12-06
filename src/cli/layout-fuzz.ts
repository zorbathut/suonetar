// The layout fuzzer: runs generated cases (src/renderer/test-support/fuzz-case.ts) on the real commit view in Electron (src/renderer/layout-fuzz.page.ts), each in a fresh process, and saves every case that fails for good, shrunk. A development tool, not a product. See CLAUDE.md "Layout feedback loops".
//
//   npm run fuzz -- --seeds 0-999 [--jobs 4] [--out fuzz-out] [--shrink-tries 60]
//   npm run fuzz -- --case fuzz-out/seed-17.min.json      (reruns one case, printing what it found)
//   npm run fuzz -- --seeds 0-199 --census [--jobs 4] [--out fuzz-out]   (runs every case to its end, counting each kind of violation)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, platform, release } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type LayoutPage, layoutPage, layoutPageRemove, layoutRun } from "../main/test-support/layout-harness.ts";
import { type FuzzCase, fuzzCaseMake, fuzzCaseParse } from "../renderer/test-support/fuzz-case.ts";
import { fuzzCaseShrink } from "./layout-fuzz-shrink.ts";

const PAGE = join(import.meta.dirname, "../renderer/layout-fuzz.page.ts");
// The page stops a case well inside this and gives what it found.
const RUN_TIMEOUT_MS = 300_000;
// A failure is kept only if it fails the same way again this many times of this many more runs: settling under load is timing, and a case that fails once may be noise. Shrinking asks for two of two.
const CONFIRM_OF = 3;
const CONFIRM_FAILS = 2;

type Violation = { readonly action: number; readonly kind: string; readonly detail: string };
type Outcome = { readonly violations: readonly Violation[]; readonly done: number };

class ErrorUsage extends Error {}

// What a run of `c` found, in the page's `scenario` (`fuzz` stops at the first action with violations, `census` doesn't); a run that crashed or timed out is a violation of its own kind.
async function run(page: LayoutPage, c: FuzzCase, scenario: "fuzz" | "census" = "fuzz"): Promise<Outcome> {
	try {
		const result = await layoutRun(page, scenario, { input: c, width: c.window.width, height: c.window.height, zoom: c.zoom, timeoutMs: RUN_TIMEOUT_MS });
		if (typeof result !== "object" || result === null || !("violations" in result) || !Array.isArray(result.violations) || !("done" in result)) {
			throw new Error(`the page gave ${JSON.stringify(result).slice(0, 200)}`);
		}
		const violations = result.violations.map((v: unknown): Violation => {
			if (typeof v !== "object" || v === null || !("action" in v) || !("kind" in v) || !("detail" in v)) {
				throw new Error(`not a violation: ${JSON.stringify(v)}`);
			}
			return { action: Number(v.action), kind: String(v.kind), detail: String(v.detail) };
		});
		return { violations, done: Number(result.done) };
	} catch (err) {
		return { violations: [{ action: -1, kind: "crash", detail: err instanceof Error ? err.message.slice(0, 4000) : String(err) }], done: 0 };
	}
}

// How a run failed, to tell whether another fails the same way: the kind of its first violation, and the kind of action it came at. Both, so that shrinking keeps to the bug it started from rather than drifting to another of the same kind (a move after a jump to one after a change of width).
type Failure = { readonly kind: string; readonly after: string };

function failure(c: FuzzCase, v: Violation): Failure {
	return { kind: v.kind, after: c.actions[v.action]?.kind ?? "building" };
}

// Whether a run of `c` fails as the original did.
async function failsAs(page: LayoutPage, c: FuzzCase, how: Failure): Promise<boolean> {
	const first = (await run(page, c)).violations[0];
	if (first === undefined) {
		return false;
	}
	const now = failure(c, first);
	return now.kind === how.kind && now.after === how.after;
}

// How many of `of` runs fail as the original did, stopping as soon as the answer can't reach `need`.
async function failuresAs(page: LayoutPage, c: FuzzCase, how: Failure, of: number, need: number): Promise<number> {
	let failed = 0;
	for (let i = 0; i < of && failed + (of - i) >= need; i++) {
		if (await failsAs(page, c, how)) {
			failed++;
		}
	}
	return failed;
}

function seedsParse(spec: string): number[] {
	const match = /^(\d+)(?:-(\d+))?$/.exec(spec);
	if (match === null) {
		throw new ErrorUsage(`--seeds takes N or A-B, not ${spec}`);
	}
	const from = Number(match[1]);
	const to = match[2] === undefined ? from : Number(match[2]);
	if (to < from) {
		throw new ErrorUsage(`--seeds ${spec} is empty`);
	}
	return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

function countParse(value: string, name: string, min: number): number {
	const n = Number(value);
	if (!Number.isInteger(n) || n < min) {
		throw new ErrorUsage(`--${name} takes a whole number from ${min}, not ${value}`);
	}
	return n;
}

// Where a case was found, for whoever reruns it elsewhere: fonts render the same only on the same platform. The code by its commit's subject as well as its hash, since history here is rewritten, and whether the tree had changes beyond it, with a digest of them.
function machine(): Record<string, string> {
	const git = (...args: string[]): string => execFileSync("git", args, { cwd: import.meta.dirname, encoding: "utf8" }).trim();
	const head = `${git("rev-parse", "HEAD")} ${git("log", "-1", "--format=%s")}`;
	const diff = git("diff", "HEAD");
	const changes = diff === "" ? "none" : createHash("sha256").update(diff).digest("hex").slice(0, 16);
	const electron: unknown = createRequire(import.meta.url)("electron/package.json");
	const version = typeof electron === "object" && electron !== null && "version" in electron ? String(electron.version) : "unknown";
	return { platform: platform(), release: release(), head, changes, electron: version };
}

// The seeds that failed for good, and those whose case ran out of time before its end (judged only so far).
async function campaign(page: LayoutPage, seeds: readonly number[], jobs: number, out: string, tries: number): Promise<{ readonly failed: number[]; readonly slow: number[] }> {
	const where = machine();
	const failed: number[] = [];
	const slow: number[] = [];
	let next = 0;
	const worker = async (): Promise<void> => {
		for (let seed = seeds[next++]; seed !== undefined; seed = seeds[next++]) {
			const c = fuzzCaseMake(seed);
			const { violations, done } = await run(page, c);
			const first = violations[0];
			if (first === undefined) {
				if (done < c.actions.length) {
					slow.push(seed);
				}
				console.log(`seed ${seed}: ok${done < c.actions.length ? ` (slow: stopped after ${done} of ${c.actions.length} actions)` : ""}`);
				continue;
			}
			const how = failure(c, first);
			const again = await failuresAs(page, c, how, CONFIRM_OF, CONFIRM_FAILS);
			console.log(`seed ${seed}: ${how.kind} after ${how.after} at action ${first.action} (again ${again} of ${CONFIRM_OF}): ${first.detail.slice(0, 300)}`);
			writeFileSync(join(out, `seed-${seed}.json`), JSON.stringify({ machine: where, violations, failedAgain: again, of: CONFIRM_OF, case: c }));
			if (again < CONFIRM_FAILS) {
				continue;
			}
			failed.push(seed);
			if (tries === 0) {
				continue;
			}
			const shrunk = await fuzzCaseShrink(c, first.action, async (candidate) => (await failuresAs(page, candidate, how, 2, 2)) === 2, tries);
			const small = shrunk.small;
			console.log(
				`seed ${seed}: shrunk in ${shrunk.tries} tries to ${small.actions.length} actions, ${small.files.length} files of ${small.files.map((f) => (f.edited ?? f.parent ?? "").split("\n").length).join("+")} lines`,
			);
			writeFileSync(join(out, `seed-${seed}.min.json`), JSON.stringify({ machine: where, violations: (await run(page, small)).violations, case: small }));
		}
	};
	await Promise.all(Array.from({ length: jobs }, worker));
	return { failed, slow };
}

// A violation in a census, with what it came after: the action's kind, the layout then, and for a move, how far from its place it ended.
type CensusEntry = {
	readonly seed: number;
	readonly action: number;
	readonly kind: string;
	readonly after: string;
	readonly layout: string;
	readonly ended: number | undefined;
	readonly detail: string;
};

function censusEntry(seed: number, c: FuzzCase, v: Violation): CensusEntry {
	let layout: string = c.layout;
	for (const a of c.actions.slice(0, Math.max(0, v.action))) {
		if (a.kind === "layout") {
			layout = a.layout;
		}
	}
	const ended = /ending (-?[\d.]+)px/.exec(v.detail)?.[1];
	return { seed, action: v.action, kind: v.kind, after: c.actions[v.action]?.kind ?? "building", layout, ended: ended === undefined ? undefined : Number(ended), detail: v.detail };
}

// Runs every case to its end once and counts its violations by kind, the action they came after and the layout then, how many cases each came up in, and for moves how far they ended: how often each mechanism comes up, which finding cases one at a time can't tell, since a case stops at its first. Saves them all as census.json.
async function census(page: LayoutPage, seeds: readonly number[], jobs: number, out: string): Promise<void> {
	const entries: CensusEntry[] = [];
	let next = 0;
	const worker = async (): Promise<void> => {
		for (let seed = seeds[next++]; seed !== undefined; seed = seeds[next++]) {
			const c = fuzzCaseMake(seed);
			const { violations } = await run(page, c, "census");
			entries.push(...violations.map((v) => censusEntry(seed, c, v)));
			console.log(`seed ${seed}: ${violations.length} violations`);
		}
	};
	await Promise.all(Array.from({ length: jobs }, worker));
	writeFileSync(join(out, "census.json"), JSON.stringify({ machine: machine(), seeds: seeds.length, entries }));
	const groups = new Map<string, CensusEntry[]>();
	for (const e of entries) {
		const key = `${e.kind} after ${e.after} in ${e.layout}`;
		groups.set(key, [...(groups.get(key) ?? []), e]);
	}
	const size = (es: readonly CensusEntry[]): string => {
		const ends = es.flatMap((e) => (e.ended === undefined ? [] : [Math.abs(e.ended)]));
		return ends.length === 0
			? ""
			: `; ended ≤25px ${ends.filter((x) => x <= 25).length}, ≤100px ${ends.filter((x) => x > 25 && x <= 100).length}, more ${ends.filter((x) => x > 100).length}`;
	};
	console.log(`${seeds.length} seeds, ${entries.length} violations:`);
	for (const [key, es] of [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
		console.log(`${String(es.length).padStart(5)} in ${String(new Set(es.map((e) => e.seed)).size).padStart(3)} seeds: ${key}${size(es)}`);
	}
}

async function main(): Promise<void> {
	const { values } = parseArgs({
		options: {
			seeds: { type: "string" },
			case: { type: "string" },
			jobs: { type: "string", default: String(Math.max(1, Math.floor(availableParallelism() / 2))) },
			out: { type: "string", default: "fuzz-out" },
			"shrink-tries": { type: "string", default: "60" },
			census: { type: "boolean", default: false },
		},
	});
	if ((values.seeds === undefined) === (values.case === undefined)) {
		throw new ErrorUsage("usage: npm run fuzz -- --seeds A-B [--census] [--jobs N] [--out DIR] [--shrink-tries N] | --case FILE");
	}
	const out = resolve(values.out);
	// Each run's Electron profile and input go here rather than in the system's temporary directory, which may be a small RAM disk shared with much else (TMPDIR on POSIX, TEMP and TMP on Windows).
	const scratch = join(out, "tmp");
	mkdirSync(scratch, { recursive: true });
	process.env.TMPDIR = scratch;
	process.env.TEMP = scratch;
	process.env.TMP = scratch;
	const page = await layoutPage(PAGE);
	try {
		if (values.case !== undefined) {
			const saved: unknown = JSON.parse(readFileSync(values.case, "utf8"));
			const c = fuzzCaseParse(typeof saved === "object" && saved !== null && "case" in saved ? saved.case : saved);
			const { violations, done } = await run(page, c);
			console.log(violations.length === 0 ? `no violations (${done} of ${c.actions.length} actions run)` : JSON.stringify(violations, null, 2));
			process.exitCode = violations.length === 0 ? 0 : 1;
			return;
		}
		const seeds = seedsParse(values.seeds ?? "");
		if (values.census) {
			await census(page, seeds, countParse(values.jobs, "jobs", 1), out);
			return;
		}
		const { failed, slow } = await campaign(page, seeds, countParse(values.jobs, "jobs", 1), out, countParse(values["shrink-tries"], "shrink-tries", 0));
		const list = (seeds: readonly number[]): string => (seeds.length === 0 ? "" : `: ${seeds.join(", ")}`);
		console.log(
			`${seeds.length} seeds, ${failed.length} failing for good${list(failed)}, ${slow.length} judged only in part for running out of time${list(slow)}; cases in ${out}`,
		);
		process.exitCode = failed.length === 0 ? 0 : 1;
	} finally {
		await layoutPageRemove(page);
	}
}

try {
	await main();
} catch (err) {
	if (!(err instanceof ErrorUsage)) {
		throw err;
	}
	console.error(err.message);
	process.exitCode = 2;
}
