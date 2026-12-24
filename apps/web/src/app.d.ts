declare global {
	namespace App {
		interface Error {
			message: string;
			/** plyr.fm gave no answer at all, so the page may load once there's a connection */
			offline?: boolean;
		}
		interface PageState {
			shortcutSearch?: boolean;
			toggledQueue?: boolean;
			editPlaylist?: boolean;
		}
	}
}

export {};
