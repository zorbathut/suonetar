// What the layout harness's pages (`*-layout.page.ts`) build on: the app's scroller and file sections, and waiting on frames. Never part of the app.
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { editorCreate } from "../editor.ts";

export function lines(count: number, line: (i: number) => string, prefix: string): string[] {
	return Array.from({ length: count }, (_, i) => `${prefix}${line(i)}`);
}

export function frames(n: number): Promise<void> {
	return new Promise((resolve) => {
		const step = (left: number): void => {
			if (left === 0) {
				resolve();
			} else {
				requestAnimationFrame(() => step(left - 1));
			}
		};
		step(n);
	});
}

// Long enough for editors to measure, and for what they dispatch on measuring to be drawn and measured in turn.
export function settle(): Promise<void> {
	return frames(20);
}

// The app's layout: the scroller (#doc) holding the view and a section per file.
export function pageDoc(): { readonly scroller: HTMLElement; readonly view: HTMLElement } {
	const body = document.createElement("div");
	body.id = "body";
	const scroller = document.createElement("main");
	scroller.id = "doc";
	const view = document.createElement("div");
	view.className = "commit-view";
	scroller.append(view);
	body.append(scroller);
	document.body.append(body);
	return { scroller, view };
}

// A file's section in `parent`, as the commit view lays it out: the element its editor or panes go in.
export function sectionBody(parent: HTMLElement): HTMLElement {
	const section = document.createElement("section");
	section.className = "file";
	const body = document.createElement("div");
	body.className = "section-body";
	section.append(body);
	parent.append(section);
	return body;
}

// An editor in its own section, showing `doc` against `original` (or plain, for undefined).
export function editorSection(parent: HTMLElement, path: string, original: string | undefined, doc: string, extensions: Extension = []): EditorView {
	return editorCreate(sectionBody(parent), {
		path,
		doc,
		original,
		editable: true,
		onChange: undefined,
		extensions,
		indentation: { style: undefined, size: undefined, tabWidth: undefined },
	});
}
