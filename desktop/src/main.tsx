import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

async function loadWindow() {
  switch (window.location.hash) {
    case "#orb":
    case "#hud":
      return (await import("./OrbHudView")).OrbHudView;
    case "#popover":
      return (await import("./PopoverView")).PopoverView;
    case "#taskbar":
      return (await import("./TaskbarWidgetView")).TaskbarWidgetView;
    default:
      return (await import("./App")).default;
  }
}

void loadWindow().then((WindowView) => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <WindowView />
    </StrictMode>,
  );
});
