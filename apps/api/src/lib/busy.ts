/**
 * When a person last used the app. The background indexer looks at it to slow down while someone is browsing,
 * so a crawl of a big cloud drive never competes with the folder that was just opened.
 */
let last = 0;
export const markInteractive = () => { last = Date.now(); };
export const userIsBusy = (withinMs = 10_000) => Date.now() - last < withinMs;
