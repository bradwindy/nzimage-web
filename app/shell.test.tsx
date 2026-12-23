import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { hydrate, render } from "preact";
import { act } from "@testing-library/preact";
import Home from "./page";
import { SettingsProvider } from "@/lib/settings-context";

vi.mock("@/lib/nz-image", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/nz-image")>()),
  fetchNZImages: () => new Promise(() => {}),
}));

it("takes over index.html's loading screen without replacing or changing it", () => {
  const html = new DOMParser().parseFromString(readFileSync("index.html", "utf8"), "text/html");
  const root = document.importNode(html.getElementById("root")!, true);
  document.body.append(root);
  const frame = root.querySelector(".slideshow-frame")!;
  const before = frame.outerHTML;
  const elements = [root.querySelector("main"), frame, ...frame.querySelectorAll("*")];

  act(() => hydrate(<SettingsProvider><Home /></SettingsProvider>, root));

  const after = root.querySelector(".slideshow-frame")!;
  expect(after.outerHTML).toBe(before);
  expect([root.querySelector("main"), after, ...after.querySelectorAll("*")]).toEqual(elements);
  elements.forEach((element) => expect(root.contains(element)).toBe(true));

  act(() => render(null, root));
  root.remove();
});
