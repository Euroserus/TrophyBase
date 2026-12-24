import { useEffect, useState } from "react";

/**
 * Installs the offline copy of the app. Returns a function to switch to a newer version once one has
 * been downloaded. Browsers only allow this over https or on the PC itself.
 */
export function useOfflineApp(): (() => void) | null {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  useEffect(() => {
    if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
    const hadOne = !!navigator.serviceWorker.controller;
    let timer: ReturnType<typeof setInterval>;
    navigator.serviceWorker
      .register("/sw.js")
      .then((r) => {
        const watch = (w: ServiceWorker | null) =>
          w?.addEventListener("statechange", () => {
            if (w.state === "installed" && navigator.serviceWorker.controller) setWaiting(w);
          });
        if (r.waiting && hadOne) setWaiting(r.waiting);
        watch(r.installing);
        r.addEventListener("updatefound", () => watch(r.installing));
        timer = setInterval(() => void r.update().catch(() => {}), 30 * 60_000);
      })
      .catch(() => {});
    return () => clearInterval(timer);
  }, []);
  if (!waiting) return null;
  return () => {
    navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
    waiting.postMessage("update");
  };
}
