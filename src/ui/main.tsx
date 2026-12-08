import { createRoot } from "react-dom/client";
import "./theme.css";
import App from "./App";
import { registerServiceWorker } from "./pwa";

createRoot(document.getElementById("root")!).render(<App />);

// Optional offline support (production builds only). Registration is
// fire-and-forget: the app never waits on it, and a failure is harmless.
void registerServiceWorker();
