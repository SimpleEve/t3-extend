// fork: thread graph. What a node is called, where it lives, and how a click gets there.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  ScopedThreadRef,
  ThreadRelationMessage,
  ThreadRelationNode,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { messageJumpNavigation } from "../../lib/assistantCitationNavigation";
import { openLinkedThreadRead, resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  readEnvironmentSupportsThreadGraph,
  readThreadShell,
  useQuietThreadShell,
} from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { buildThreadRouteParams } from "../../threadRoutes";

export interface ThreadGraphNodeAccess {
  readonly title: string;
  /** The machine the thread runs on. */
  readonly machine: string;
  /** Why this client cannot open the thread, or null when it can. */
  readonly unreachable: string | null;
  readonly open: () => void;
  /** Opens this thread at a message it received. */
  readonly openMessage: (message: ThreadRelationMessage) => void;
}

/** The message's first previewed line, which the timeline highlights where it renders as typed. */
function messageCitation(node: ThreadRelationNode, message: ThreadRelationMessage) {
  const text = message.preview.split("\n", 1)[0]!.trim() || message.messageId;
  return {
    version: 1 as const,
    environmentId: node.environmentId,
    threadId: node.threadId,
    messageId: message.messageId,
    text,
    start: 0,
    end: text.replace(/\s+/g, " ").length,
    prefix: "",
    suffix: "",
  };
}

/**
 * The graph is how the reader moves between threads, so it comes along to the one opened. A side
 * chat shows in its parent's panel; opening its route afterwards puts its own tab in front.
 */
function openGraphBeside(ref: ScopedThreadRef) {
  if (!readEnvironmentSupportsThreadGraph(ref.environmentId)) return;
  const lineage = readThreadShell(ref)?.lineage;
  const parentThreadId = lineage?.sideChat === true ? lineage.parentThreadId : null;
  useRightPanelStore
    .getState()
    .open(
      parentThreadId === null ? ref : scopeThreadRef(ref.environmentId, parentThreadId),
      "thread-graph",
    );
}

interface AccessProps {
  /** The thread whose panel shows the graph; its environment answered it. */
  readonly panelRef: ScopedThreadRef;
  readonly node: ThreadRelationNode;
  readonly children: (access: ThreadGraphNodeAccess) => ReactNode;
}

export function ThreadGraphNodeAccessProvider(props: AccessProps) {
  return props.node.environmentId === props.panelRef.environmentId ? (
    <LocalNodeAccess {...props} />
  ) : (
    <RemoteNodeAccess {...props} />
  );
}

function LocalNodeAccess({ panelRef, node, children }: AccessProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const environment = useEnvironment(panelRef.environmentId);
  const ref = scopeThreadRef(node.environmentId, node.threadId);
  const machine = environment?.label ?? panelRef.environmentId;
  if (node.deleted === true) {
    return children({
      title: gt("Deleted thread"),
      machine,
      unreachable: gt("This thread was deleted."),
      open: () => {},
      openMessage: () => {},
    });
  }
  return children({
    title: node.title?.trim() || gt("Untitled thread"),
    machine,
    unreachable: null,
    open: () => {
      if (node.threadId === panelRef.threadId) return;
      openGraphBeside(ref);
      void navigate({
        to: "/$environmentId/$threadId",
        // A side chat shows as a tab of its parent.
        params: buildThreadRouteParams(resolveThreadOpenRoute(ref, readThreadShell(ref))),
      });
    },
    openMessage: (message) => {
      openGraphBeside(ref);
      void navigate(
        messageJumpNavigation(messageCitation(node, message), readThreadShell(ref)?.source ?? null),
      );
    },
  });
}

/**
 * A thread on another machine opens there when this client is connected to it, else read-only
 * through a link the panel's environment holds. With neither, the row says why it is greyed.
 */
function RemoteNodeAccess({ panelRef, node, children }: AccessProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const ref = scopeThreadRef(node.environmentId, node.threadId);
  const shell = useQuietThreadShell(ref);
  const environment = useEnvironment(node.environmentId);
  const connected = environment?.connection.phase === "connected";
  const links = useLinkedEnvironments(
    connected ? null : panelRef.environmentId,
    node.environmentId,
  );
  const machine =
    environment?.label ?? links.get(node.environmentId) ?? node.environmentLabel ?? null;
  const label = machine ?? gt("another machine");
  const linked = links.has(node.environmentId);
  const title = shell?.title.trim() || node.title?.trim() || gt("Thread on {label}", { label });
  const open = () => {
    if (connected) {
      openGraphBeside(ref);
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(resolveThreadOpenRoute(ref, readThreadShell(ref))),
      });
      return;
    }
    if (!linked) return;
    openLinkedThreadRead({
      panelRef: null,
      target: {
        viaEnvironmentId: panelRef.environmentId,
        environmentId: node.environmentId,
        threadId: node.threadId,
        label,
        title,
      },
      intent: "primary",
      navigate,
    });
  };
  return children({
    title,
    machine: label,
    unreachable:
      connected || linked
        ? null
        : environment === null
          ? gt("This device is not connected to {label}.", { label })
          : gt("{label} is offline.", { label }),
    open,
    openMessage: (message) => {
      if (!connected) {
        // A read through a link shows the thread, without a place to scroll to.
        open();
        return;
      }
      openGraphBeside(ref);
      void navigate(messageJumpNavigation(messageCitation(node, message), shell?.source ?? null));
    },
  });
}
