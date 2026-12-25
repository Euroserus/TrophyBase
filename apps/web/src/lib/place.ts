/** Served by the desktop app rather than the website. The hub writes this into the page itself. */
export const onScoringPc = document.querySelector<HTMLMetaElement>('meta[name="tb-server"]')?.content === "hub";

/** Whether this is a window on the scoring PC itself, as far as the address tells. The server has the last word. */
export const atScoringPc = onScoringPc && ["localhost", "127.0.0.1"].includes(location.hostname);

/** In the desktop app's own window, and not in a browser on the same PC. Its main.rs sets this. */
export const inApp = "trophybaseApp" in window;

/** Opened from a phone's home screen, where a homepage about the product would only be in the way. */
export const installed = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
