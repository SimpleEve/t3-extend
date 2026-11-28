// fork: desktop pet. The entry of pet.html, the page every pet window loads. It builds only
// what thread status needs (the connection and its atoms), not the chat app around them.
import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "../../index.css";

import { resolveInitialServerAuthGateState } from "../../environments/primary";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { startHostEnvironmentLookup } from "../../state/primaryEnvironment";
import { getPetBridge } from "./petBridge";
import { PetWindowApp } from "./PetWindowApp";

async function start() {
  const bridge = getPetBridge();
  if (bridge === undefined) return;
  const init = await bridge.getInit();
  if (init === null) return;
  // The desktop app signs this page in the way it signs in the main window.
  startHostEnvironmentLookup();
  await resolveInitialServerAuthGateState().catch(() => undefined);
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <AppAtomRegistryProvider>
        <PetWindowApp bridge={bridge} init={init} />
      </AppAtomRegistryProvider>
    </React.StrictMode>,
  );
}

void start();
