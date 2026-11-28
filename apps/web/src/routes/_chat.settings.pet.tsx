import { createFileRoute } from "@tanstack/react-router";

import { PetSettings } from "../fork/pet/PetSettings";

export const Route = createFileRoute("/_chat/settings/pet")({
  component: PetSettings,
});
