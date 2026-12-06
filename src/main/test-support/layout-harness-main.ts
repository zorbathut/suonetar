// The Electron main that layout tests run (layout-harness.ts beside it): opens a page in a hidden offscreen window of a given size and zoom, runs one of the scenarios the page puts in `window.layoutScenarios` on the run's input, and writes `{ value }` or `{ error }` to a file, an error too when the page logged a warning or an error. A file rather than stdout, so that nothing depends on output being flushed before the process exits. The page's console goes to stderr, for the harness to show when a run fails. What to run comes in a file too (`LayoutRunConfig`), named last on the command line.
import { readFileSync, writeFileSync } from "node:fs";
import { app, BrowserWindow } from "electron";
import type { LayoutRunConfig } from "./layout-harness.ts";

const configPath = process.argv.at(-1);

// Runs in the page: the scenario's error comes back as data, since Electron reduces a rejection to its message. At a zoom, the page's CSS size is the window's divided by it, to within rounding.
const SCENARIO_RUN = `(name, width, height, input) => {
	if (Math.abs(innerWidth - width) > 1 || Math.abs(innerHeight - height) > 1) {
		return { error: "the page is " + innerWidth + "×" + innerHeight + ", not " + width + "×" + height };
	}
	const scenario = window.layoutScenarios?.[name];
	if (scenario === undefined) {
		return { error: "the page has no scenario " + name };
	}
	return Promise.resolve().then(() => scenario(input)).then((value) => ({ value }), (e) => ({ error: String(e?.stack ?? e) }));
}`;

function configRead(): LayoutRunConfig {
	if (configPath === undefined) {
		throw new Error("usage: layout-harness-main.ts <config file>");
	}
	const c: unknown = JSON.parse(readFileSync(configPath, "utf8"));
	const text = (v: unknown): v is string => typeof v === "string";
	const num = (v: unknown): v is number => typeof v === "number";
	if (
		typeof c !== "object" ||
		c === null ||
		!("page" in c && text(c.page)) ||
		!("scenario" in c && text(c.scenario)) ||
		!("width" in c && num(c.width)) ||
		!("height" in c && num(c.height)) ||
		!("zoom" in c && num(c.zoom)) ||
		!("resultPath" in c && text(c.resultPath))
	) {
		throw new Error(`not a layout run's config: ${JSON.stringify(c)}`);
	}
	const inputPath = "inputPath" in c && text(c.inputPath) ? c.inputPath : undefined;
	return { page: c.page, scenario: c.scenario, width: c.width, height: c.height, zoom: c.zoom, inputPath, resultPath: c.resultPath };
}

let resultPath: string | undefined;

async function main(): Promise<void> {
	const config = configRead();
	resultPath = config.resultPath;
	const window = new BrowserWindow({ show: false, webPreferences: { offscreen: true, backgroundThrottling: false, zoomFactor: config.zoom } });
	// Every warning and error the page logs fails the run (layout-harness.ts), so they're kept as well as shown.
	const logged: string[] = [];
	window.webContents.on("console-message", (e) => {
		process.stderr.write(`page ${e.level}: ${e.message}\n`);
		if (e.level === "warning" || e.level === "error") {
			logged.push(`${e.level}: ${e.message}`);
		}
	});
	window.webContents.on("render-process-gone", (_e, details) => {
		process.stderr.write(`page process gone: ${details.reason}\n`);
	});
	// The size otherwise follows the display: 639×479 under xvfb, 1×1 headless.
	window.setContentSize(config.width, config.height);
	// The offscreen maximum: scroll passes wait on frames, and the results are the same at any rate.
	window.webContents.setFrameRate(240);
	await window.loadFile(config.page);
	// JSON is an expression, so the input goes in as it is.
	const input = config.inputPath === undefined ? "undefined" : readFileSync(config.inputPath, "utf8");
	const cssWidth = config.width / config.zoom;
	const cssHeight = config.height / config.zoom;
	const result: unknown = await window.webContents.executeJavaScript(`(${SCENARIO_RUN})(${JSON.stringify(config.scenario)}, ${cssWidth}, ${cssHeight}, ${input})`);
	writeFileSync(config.resultPath, JSON.stringify(logged.length === 0 ? result : { error: `the page logged:\n${logged.join("\n")}` }));
	app.exit(0);
}

function fail(error: unknown): void {
	if (resultPath !== undefined) {
		writeFileSync(resultPath, JSON.stringify({ error: error instanceof Error ? (error.stack ?? error.message) : String(error) }));
	}
	app.exit(1);
}

// Not a top-level await, which hangs an Electron main.
app.whenReady().then(main).catch(fail);
