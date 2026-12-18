import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { PickerView } from "./picker/PickerView";
import { PracticeStripView } from "./tutorial/PracticeStripView";
import "./styles.css";
// Reads experimental_ui once at startup and applies data-experimental-ui.
import "./experimental";

// Set before first paint so the transparent panel window never shows a body
// background; the Settings window (#settings) keeps its opaque one.
if (window.location.hash !== "#settings") {
  document.documentElement.setAttribute("data-window", "panel");
}

const hash = window.location.hash;
const page = hash === "#picker" ? <PickerView /> : hash === "#quickpaste-practice" ? <PracticeStripView /> : <App />;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<React.StrictMode>{page}</React.StrictMode>);
