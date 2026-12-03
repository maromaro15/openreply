/**
 * Makes the phone's back button (and swipe-back) close the open sheet instead
 * of leaving the page. Each open sheet owns one history entry; the number of
 * entries is reconciled with the number of open sheets after every change, so
 * closing a sheet from the screen takes its entry back and history stays
 * balanced (also under React's double effects in development).
 */
type Entry = { close: () => void };

const stack: Entry[] = [];
let depth = 0; // entries this module has pushed and not yet taken back
let ignore = 0; // popstate events caused by our own history.back()
let bound = false;
let scheduled = false;

function reconcile() {
  scheduled = false;
  while (depth < stack.length) {
    history.pushState({ ciSheet: depth + 1 }, "");
    depth++;
  }
  while (depth > stack.length) {
    depth--;
    ignore++;
    history.back();
  }
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  setTimeout(reconcile, 0);
}

function onPop() {
  if (ignore > 0) {
    ignore--;
    return;
  }
  if (depth > 0) depth--;
  const top = stack[stack.length - 1];
  top?.close();
  schedule(); // a sheet that stayed open (it refused to close) gets its entry back
}

/** Registers an open sheet; returns the function that unregisters it. */
export function registerSheet(entry: Entry): () => void {
  if (!bound) {
    window.addEventListener("popstate", onPop);
    bound = true;
  }
  stack.push(entry);
  schedule();
  return () => {
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
    schedule();
  };
}
