// The page layout-harness.test.ts runs in Electron, checking the harness itself. Never part of the app.

// What the harness runs, by name; assigned rather than declared on Window, which would give every renderer file the property.
Object.assign(window, {
	layoutScenarios: {
		quiet: () => 1,
		echo: (input: unknown) => input,
		window: () => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio }),
		warns: () => {
			console.warn("a warning from the page");
			return 1;
		},
		errs: () => {
			console.error("an error from the page");
			return 1;
		},
	},
});
