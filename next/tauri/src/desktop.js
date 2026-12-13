(() => {
    if (window !== window.top) return;
    window.addEventListener('keydown', event => {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
        if (event.key === '[') history.back();
        else if (event.key === ']') history.forward();
        else if (event.key === 'r') location.reload();
        else return;
        event.preventDefault();
    });

    if (new URL(location.href).protocol !== 'tauri:' || new URL(location.href).host !== 'localhost') return;
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.origin === 'https://typeahead.waow.tech' &&
            url.pathname === '/xrpc/app.bsky.actor.searchActorsTypeahead') {
            const headers = new Headers(init?.headers ?? input.headers);
            headers.set('X-Client', 'next.plyr.fm-desktop');
            return fetch(input, { ...init, headers });
        }
        return fetch(input, init);
    };
})();
