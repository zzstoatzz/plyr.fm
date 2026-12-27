// An editor is opened from the page it edits. Leaving it by going forward to that page again would leave the page in the
// history twice, so the next press of back would seem to do nothing. Going back to it keeps the history as it was.

export interface ExitPorts {
	replace(path: string): Promise<void>;
	back(): void;
	/** with a sheet open, back would close the sheet instead */
	sheetOpen(): boolean;
}

const same = (a: string, b: string) => { try { return decodeURIComponent(a) === decodeURIComponent(b); } catch { return a === b; } };

export function createEditorExit(ports: ExitPorts) {
	let openedFrom: string | undefined;
	let landed: (() => void) | undefined;
	const isBehind = (paths: string[]) => !!openedFrom && paths.some(path => same(path, openedFrom!)) && !ports.sheetOpen();

	return {
		/** Every navigation, with the page it came from; undefined when the site itself was just opened. */
		navigated(from: string | undefined) {
			openedFrom = from;
			landed?.();
			landed = undefined;
		},
		/** Done editing: on to `path`, which may also be known as one of `aliases`. Resolves once it's on screen. */
		leave(path: string, aliases: string[] = []): Promise<void> {
			if (!isBehind([path, ...aliases])) return ports.replace(path);
			return new Promise(resolve => { landed = resolve; ports.back(); });
		},
		/** For a link out of an editor (close, cancel): a plain press goes back when the page behind is where it leads. */
		press(event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'preventDefault'>, path: string, aliases: string[] = []) {
			if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !isBehind([path, ...aliases])) return;
			event.preventDefault();
			ports.back();
		}
	};
}
