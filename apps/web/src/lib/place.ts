/** Served by the desktop app rather than the website. The hub writes this into the page itself. */
export const onScoringPc = document.querySelector<HTMLMetaElement>('meta[name="tb-server"]')?.content === "hub";

/** Opened from a phone's home screen, where a homepage about the product would only be in the way. */
export const installed = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
