import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Fixture, repoFixture } from "./repo.ts";

describe("repoFixture", () => {
	const fixtures: Fixture[] = [];

	beforeEach(() => {
		vi.unstubAllEnvs();
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await Promise.all(fixtures.splice(0).map((fx) => fx.cleanup()));
	});

	// As under `git rebase -x 'npm test'`, which exports GIT_DIR for the command it runs.
	test("works in its own repository whatever git's location variables say", async () => {
		const other = await repoFixture();
		fixtures.push(other);
		const config = join(other.dir, ".git", "config");
		const before = readFileSync(config, "utf8");
		vi.stubEnv("GIT_DIR", join(other.dir, ".git"));
		vi.stubEnv("GIT_WORK_TREE", other.dir);
		const fx = await repoFixture();
		fixtures.push(fx);
		fx.commit("first", { "a.txt": "a\n" });
		expect(fx.git("rev-parse", "--absolute-git-dir")).toBe(join(fx.dir, ".git"));
		expect(fx.git("log", "--format=%s")).toBe("first");
		expect(readFileSync(config, "utf8")).toBe(before);
		expect(other.gitTry("rev-parse", "--verify", "HEAD").code).not.toBe(0);
	});
});
