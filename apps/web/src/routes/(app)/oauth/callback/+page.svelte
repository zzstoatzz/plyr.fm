<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { auth, restoreAuth, takeLoginIntent } from '$lib/auth';
	import Loading from '$lib/ui/Loading.svelte';

	onMount(() => {
		void restoreAuth().then(() => {
			const intent = takeLoginIntent();
			const login = '/login' + (intent ? '?' + new URLSearchParams({ return_to: intent }) : '');
			return goto(auth.getAuth().did ? intent ?? '/portal' : login, { replaceState: true });
		});
	});
</script>

<Loading label="finishing sign-in" page />
