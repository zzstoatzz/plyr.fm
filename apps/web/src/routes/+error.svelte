<script lang="ts">
	// only when the app's own shell couldn't load, so there's no sidebar or player to show it in
	import '../app.css';
	import ErrorPage from '$lib/ui/ErrorPage.svelte';
</script>

<main id="main"><ErrorPage /></main>
