/**
 * A tab (or the installed app on a phone) can stay open for days on an old version, and two
 * devices on different versions don't understand each other's newer data. Compare the page's
 * own script with the one the site serves now.
 */
const scriptOf = (html: string) => /assets\/index-[\w-]+\.js/.exec(html)?.[0] ?? null;

/** true only when the site clearly serves another build (offline, errors, dev → false). */
export function isNewerBuild(current: string, servedHtml: string): boolean {
  const mine = scriptOf(current);
  const served = scriptOf(servedHtml);
  return !!mine && !!served && mine !== served;
}

/** Look when the app comes back on screen, and every 15 minutes while it is visible. */
export function watchForUpdate(found: () => void) {
  const current = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? '';
  if (!scriptOf(current)) return; // dev server
  let last = 0;
  let done = false;
  const check = async () => {
    if (done || document.visibilityState !== 'visible' || Date.now() - last < 60_000) return;
    last = Date.now();
    try {
      const r = await fetch(location.pathname, { cache: 'reload' }); // also refreshes the browser's cached page
      if (!r.ok || done || !isNewerBuild(current, await r.text())) return;
      done = true;
      found();
    } catch {
      /* offline: next time */
    }
  };
  document.addEventListener('visibilitychange', () => void check());
  window.setInterval(() => void check(), 15 * 60_000);
  void check();
}
