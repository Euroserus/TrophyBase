import "@fontsource/source-sans-3/latin-400.css";
import "@fontsource/source-sans-3/latin-600.css";
import "@fontsource/source-sans-3/latin-700.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import "./lib/install.ts"; // the browser may offer to install before any page asks about it

// A page that was just opened starts at its top. Going back is left to the browser, which knows where it was.
addEventListener("pushState", () => scrollTo(0, 0));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
