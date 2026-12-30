// True when the page is running as an installed PWA rather than a browser tab.
// iOS gates Web Push on this (Notification.requestPermission() only resolves
// inside a home-screen PWA, Safari ≥16.4), and Safari reports it via the
// non-standard navigator.standalone rather than the display-mode media query.
// SSR-safe: false when there is no window.
export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia("(display-mode: standalone)").matches) return true;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return Boolean(nav.standalone);
}

// Resolves in a new task, once whatever the page has pending (a render, an
// effect) has run. A message channel rather than a zero timeout because browsers
// slow timers down to once a second or worse in a background tab.
export function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
