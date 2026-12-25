import { useSyncExternalStore } from "react";
import { installed, onScoringPc } from "./place.ts";

/** What Chrome and Edge hand over when the app may go on the home screen. Safari has no such thing. */
type Offer = Event & { prompt: () => Promise<unknown> };

let offer: Offer | null = null;
const listeners = new Set<() => void>();
const set = (o: Offer | null) => {
  offer = o;
  for (const l of listeners) l();
};
addEventListener("beforeinstallprompt", (e) => {
  if (!matchMedia("(pointer: coarse)").matches) return; // a computer has its own button for this
  e.preventDefault(); // the start page asks, instead of a banner over somebody's marks
  set(e as Offer);
});
addEventListener("appinstalled", () => set(null));

const apple = /iPhone|iPad/.test(navigator.userAgent);

/** How this device can put the app on its home screen. Null when it has done so, or cannot. */
export function useInstall(): { how: "button"; install: () => Promise<void> } | { how: "share" } | null {
  const now = useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => offer,
  );
  if (installed || onScoringPc) return null;
  if (!now) return apple ? { how: "share" } : null;
  return {
    how: "button",
    install: async () => {
      await now.prompt();
      set(null); // each offer can be used only once
    },
  };
}
