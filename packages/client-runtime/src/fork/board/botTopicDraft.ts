// fork: switching between the floating and full-page composers unmounts the old one.
import type { EnvironmentId, ModelSelection } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

export const emptyBotTopicDraft: {
  readonly text: string;
  readonly modelSelection: ModelSelection | null;
} = { text: "", modelSelection: null };

export const botTopicDraftAtom = Atom.family((_environmentId: EnvironmentId | null) =>
  Atom.make(emptyBotTopicDraft).pipe(Atom.keepAlive),
);

// Keep topic lists independent of keystrokes and prevent a second send after switching views.
export const botTopicSendingAtom = Atom.family((_environmentId: EnvironmentId | null) =>
  Atom.make(false).pipe(Atom.keepAlive),
);
