import { createRoot } from "react-dom/client";
import "./styles/fonts";
import "./styles/theme.css";
import "./styles/brand.css";
import { installKeyboardHandling } from "./lib/softKeyboard";
import { installSquircles } from "./lib/squircle";
import { App } from "./App";

installKeyboardHandling();
installSquircles();

createRoot(document.getElementById("root")!).render(<App />);
