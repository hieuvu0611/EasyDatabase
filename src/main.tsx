if (import.meta.env.DEV) {
  import("@wdio/tauri-plugin").catch(() => {});
}
import React from "react";
import ReactDOM from "react-dom/client";
import "./App.css";
import App from "./App";
import { disableInputAssist } from "./shared/ui/disableInputAssist";

disableInputAssist();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
