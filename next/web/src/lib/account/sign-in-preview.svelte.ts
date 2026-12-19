import { signInPreview, type SignInPreview } from '@plyr/next-core/sign-in-preview';

export const typedAccount = (value: string) => value.trim().replace(/^at:\/\//, '').replace(/^@/, '');

// who a typed handle is and where its sign-in goes, looked up once typing pauses; call during component setup
export function previewSignIn(identifier: () => string, enabled: () => boolean = () => true) {
	let preview = $state.raw<SignInPreview>();
	$effect(() => {
		const query = identifier();
		preview = undefined;
		if (!enabled() || !(query.includes('.') || query.startsWith('did:'))) return;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			void signInPreview(query, controller.signal)
				.then(account => { if (account && !controller.signal.aborted) preview = account; })
				.catch(() => {});
		}, 300);
		return () => { clearTimeout(timer); controller.abort(); };
	});
	return { get current() { return preview; } };
}
