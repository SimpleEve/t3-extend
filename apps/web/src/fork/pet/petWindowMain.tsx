// fork: desktop pet. The entry of pet.html, the page the pet window loads. It builds only the
// pet itself; the connection runtime is a separate chunk that loads only when the main window is
// not there to supply the status.
import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "../../index.css";

import { getPetBridge } from "./petBridge";
import { PetWindowApp } from "./PetWindowApp";

async function start() {
  const bridge = getPetBridge();
  if (bridge === undefined) return;
  const init = await bridge.getInit();
  if (init === null) return;
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <PetWindowApp bridge={bridge} init={init} />
    </React.StrictMode>,
  );
}

void start();
