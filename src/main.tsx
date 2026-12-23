import "./ui/styles/app.css";
import { render } from "preact";
import { App } from "./ui/App";
import { registerServiceWorker } from "./ui/lib/sw";
import { applyTheme, followOtherTabs } from "./ui/lib/theme";
import { guardUnload } from "./ui/lib/unsaved";
import { startRouter } from "./ui/routes";

const root = document.getElementById("app");
if (!root) throw new Error("Missing #app root element");
applyTheme();
followOtherTabs();
guardUnload();
startRouter();
render(<App />, root);
if ("serviceWorker" in navigator) {
  const sw = navigator.serviceWorker;
  window.addEventListener("load", () => {
    void registerServiceWorker(sw, import.meta.env.BASE_URL);
  });
}
