import { useEffect, useRef, useState } from "react";
import { hub } from "./api.ts";
import { inApp } from "./place.ts";

/** Everything the audience may see, ready to draw. The projector works nothing out by itself. */
export interface Slide {
  comp: string;
  accent: string | null;
  title: string;
  sub: string;
  /** Of the section the trophy is for. */
  look: { colour: string; icon: string } | null;
  /** From first to last; only the places that were revealed. */
  places: { place: number; label: string; rows: { id: string; number: string; name: string; points: string | null }[] }[];
  nothing: boolean;
}

type FromControls = { slide: Slide } | { bye: true };
type FromProjector = { here: true; first?: boolean } | { go: number };

const channel = () => new BroadcastChannel("trophybase-projector");
const BEAT = 1500;

/** The app puts it on the other screen by itself. In a browser it is a window to drag there. */
const openWindow = async () => {
  if (inApp) await hub("projector", { open: true });
  else if (!window.open("/projector", "trophybase-projector", "popup,width=1120,height=630")) throw new Error("The browser stopped the second window. Allow pop-ups for this site and try again.");
};

/** For the window with the controls: `shown` while a second window repeats the slide. */
export function useProjector(slide: Slide | null, go: (by: number) => void) {
  const [shown, setShown] = useState(false);
  const port = useRef<BroadcastChannel | null>(null);
  const latest = useRef({ slide, go });
  latest.current = { slide, go };

  useEffect(() => {
    const c = (port.current = channel());
    let heard = 0;
    const send = () => latest.current.slide && c.postMessage({ slide: latest.current.slide } satisfies FromControls);
    c.onmessage = (m: MessageEvent<FromProjector>) => {
      if ("go" in m.data) return latest.current.go(m.data.go);
      heard = Date.now();
      setShown(true);
      if (m.data.first) send();
    };
    // It may have been closed without a word.
    const t = setInterval(() => heard && Date.now() - heard > 3 * BEAT && setShown(false), BEAT);
    send();
    return () => {
      clearInterval(t);
      c.postMessage({ bye: true } satisfies FromControls);
      c.close();
      port.current = null;
    };
  }, []);

  const text = JSON.stringify(slide);
  useEffect(() => {
    if (slide) port.current?.postMessage({ slide } satisfies FromControls);
  }, [text]);

  return { shown, open: openWindow, close: () => port.current?.postMessage({ bye: true } satisfies FromControls) };
}

export const closeProjector = () => (inApp ? void hub("projector", { open: false }).catch(() => {}) : window.close());

/** For the projector: the slide to draw, and a way to pass on key presses. */
export function useSlide(): { slide: Slide | null; go: (by: number) => void } {
  const [slide, setSlide] = useState<Slide | null>(null);
  const port = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const c = (port.current = channel());
    c.onmessage = (m: MessageEvent<FromControls>) => ("slide" in m.data ? setSlide(m.data.slide) : closeProjector());
    c.postMessage({ here: true, first: true } satisfies FromProjector);
    const t = setInterval(() => c.postMessage({ here: true } satisfies FromProjector), BEAT);
    return () => {
      clearInterval(t);
      c.close();
      port.current = null;
    };
  }, []);
  return { slide, go: (by) => port.current?.postMessage({ go: by } satisfies FromProjector) };
}
