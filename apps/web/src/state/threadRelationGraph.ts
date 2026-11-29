// fork: thread graph
import { createThreadRelationGraphAtoms } from "@t3tools/client-runtime/state/threadRelationGraph";

import { connectionAtomRuntime } from "../connection/runtime";

export const threadRelationGraphEnvironment = createThreadRelationGraphAtoms(connectionAtomRuntime);
