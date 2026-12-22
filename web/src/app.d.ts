declare global {
	namespace App {
		interface PageState {
			shortcutSearch?: boolean;
			toggledQueue?: boolean;
			editPlaylist?: boolean;
		}
	}
}

export {};
