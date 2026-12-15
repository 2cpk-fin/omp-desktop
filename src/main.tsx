import { createRoot } from "react-dom/client";
import "@xterm/xterm/css/xterm.css";
import "./styles/index.css";
import { App } from "./App";
import { bootTheme } from "./theme";

bootTheme();
createRoot(document.getElementById("root")!).render(<App />);
