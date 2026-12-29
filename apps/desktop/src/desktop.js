// lets the site sign in as the desktop app (apps/web/src/lib/desktop-app.ts)
window.plyrDesktop = true;
// the shortcuts a browser would have
window.addEventListener('keydown', event => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    if (event.key === '[') history.back();
    else if (event.key === ']') history.forward();
    else if (event.key === 'r') location.reload();
    else return;
    event.preventDefault();
});
