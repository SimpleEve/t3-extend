import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useT } from "../../hooks/useT";
import { useThreadOutputs } from "../../state/outputs"; // fork: outputs
import { useThreadBookmarks } from "../bookmarks/threadBookmarkState"; // fork: message bookmarks

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  // fork: opens the browser's new tab panel; absent when the host has no server browser.
  readonly onOpenNewBrowserTab?: () => void;
  // fork: outputs. The thread whose files and links the Outputs button lists.
  readonly outputs?: {
    readonly threadRef: ScopedThreadRef;
    readonly cwd: string | null;
    readonly onOpen: () => void;
  };
  // fork: message bookmarks. Shown only while the thread has some.
  readonly bookmarks?: {
    readonly threadRef: ScopedThreadRef;
    readonly onOpen: () => void;
  };
}) {
  const gt = useGT();
  const m = useMessages();
  const t = useT(); // fork: new browser tab, outputs
  const outputs = useThreadOutputs(props.outputs?.threadRef ?? null, props.outputs?.cwd); // fork: outputs
  const outputsCount = outputs.filesTotal + outputs.linksTotal; // fork: outputs
  const bookmarkCount = useThreadBookmarks(props.bookmarks?.threadRef ?? null).length; // fork: message bookmarks
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = props.hasThreadCwd
    ? [
        {
          accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
          icon: "folder",
          selected: filesVisible,
          disabled: !props.gitControls.canOpenFiles,
          separateBackground: false,
          onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
        },
      ]
    : [];
  // fork: opens the browser's new tab panel; absent when the host has no server browser.
  if (props.onOpenNewBrowserTab) {
    actions.push({
      accessibilityLabel: t("New browser tab"),
      icon: "globe",
      onPress: props.onOpenNewBrowserTab,
    });
  }
  // fork: outputs. Hidden until a finished run has produced something.
  if (props.outputs && outputsCount > 0) {
    actions.push({
      accessibilityLabel: t("Outputs, {count}", { count: outputsCount }),
      icon: "doc.text",
      onPress: props.outputs.onOpen,
    });
  }
  // fork: message bookmarks
  if (props.bookmarks && bookmarkCount > 0) {
    actions.push({
      accessibilityLabel: gt("Bookmarks, {count}", { count: bookmarkCount }),
      icon: "bookmark",
      onPress: props.bookmarks.onOpen,
    });
  }
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  const menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      onBackToList={goBack}
      onCompose={props.draft ? undefined : startNewTask}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
}
