import { render } from "preact";
// Self-hosted variable fonts. Only @font-face rules: a browser downloads a font file only when
// text is drawn in it, so a viewer on the system font downloads none of them.
import "@fontsource-variable/source-serif-4";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/fraunces";
import "./globals.css";
import Home from "./page";
import { SettingsProvider } from "@/lib/settings-context";

render(
  <SettingsProvider>
    <Home />
  </SettingsProvider>,
  document.getElementById("root")!
);
