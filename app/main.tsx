import { hydrate } from "preact";
import "./globals.css";
import Home from "./page";
import { SettingsProvider } from "@/lib/settings-context";

// The no-flash script has already put the saved font on <html>. The system font needs no files.
if (document.documentElement.dataset.font !== "system") import("@/lib/fonts").catch(() => {});

// Takes over the loading screen already in index.html, and adds the rest around it.
hydrate(
  <SettingsProvider>
    <Home />
  </SettingsProvider>,
  document.getElementById("root")!
);
