// fork: quick Bot topic history & switcher sheet presented over BotTopicScreen.
import type { ThreadId } from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useRef, useState } from "react";
import { Pressable, type TextInputInstance, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SearchField } from "../../components/ui/SearchField";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SheetPane } from "../../components/ui/SheetPane";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/cn";
import { useMobileBotTopics } from "./useBotTopics";

export type BotTopicHistoryRouteParams = {
  readonly currentThreadId?: string;
};

export function BotTopicHistorySheet({ route }: StaticScreenProps<BotTopicHistoryRouteParams>) {
  const t = useT();
  const navigation = useNavigation();
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const searchInputRef = useRef<TextInputInstance>(null);

  const {
    masterEnvironmentId,
    canOperate,
    filteredActiveTopics,
    filteredArchivedTopics,
    archivedTopics,
    searchQuery,
    setSearchQuery,
    isSearching,
    isLoadingArchived,
    busyThreadId,
    selectTopic,
    restoreTopic,
  } = useMobileBotTopics({ loadArchived: archivedExpanded });

  const currentThreadId = route.params?.currentThreadId ?? null;

  const switchToTopic = (threadId: ThreadId) => {
    if (masterEnvironmentId === null) return;
    selectTopic(threadId);
    navigation.dispatch(
      StackActions.popTo("BotTopic", {
        environmentId: String(masterEnvironmentId),
        threadId: String(threadId),
      }),
    );
  };

  return (
    <SheetPane>
      <SheetHeader
        presentation="native"
        title={t("Topic history")}
        onClose={() => navigation.goBack()}
      />
      <ScreenContent>
        <SheetScrollView contentContainerClassName="gap-3 px-4 pt-3 pb-8">
          <View className="flex-row items-center gap-2">
            <SearchField
              inputRef={searchInputRef}
              autoFocus={false}
              accessibilityLabel={t("Search topics…")}
              clearAccessibilityLabel={t("Clear search")}
              placeholder={t("Search topics…")}
              value={searchQuery}
              onChangeText={setSearchQuery}
            />
            {canOperate ? (
              <Button
                size="compact"
                tone="primary"
                label={t("New topic")}
                onPress={() => {
                  navigation.goBack();
                  navigation.dispatch(StackActions.push("BotNewTopic"));
                }}
              />
            ) : null}
          </View>

          {filteredActiveTopics.length === 0 ? (
            <EmptyState
              variant="plain"
              title={isSearching ? t("No matching topics") : t("No topics yet")}
              detail=""
            />
          ) : (
            <ListSection>
              {filteredActiveTopics.map(({ topic, contentMatch }, index) => (
                <ListChoiceRow
                  key={topic.threadId}
                  leading={
                    topic.isWorking ? (
                      <AppActivityIndicator size={13} colorClassName="accent-primary" />
                    ) : topic.needsAttention ? (
                      <View className="size-2.5 rounded-full bg-amber-400" />
                    ) : (
                      <View className="size-2 rounded-full bg-foreground-muted/30" />
                    )
                  }
                  label={topic.title || t("Untitled topic")}
                  description={contentMatch?.snippet}
                  selected={String(topic.threadId) === currentThreadId}
                  separated={index > 0}
                  onPress={() => switchToTopic(topic.threadId)}
                />
              ))}
            </ListSection>
          )}

          <Pressable
            accessibilityRole="button"
            onPress={() => setArchivedExpanded((prev) => !prev)}
            className="flex-row items-center justify-between px-2 pt-2 active:opacity-70"
          >
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              {t("Archived")}
              {archivedExpanded || isSearching ? ` (${filteredArchivedTopics.length})` : ""}
            </Text>
            <SymbolView
              name={archivedExpanded || isSearching ? "chevron.up" : "chevron.down"}
              size={13}
              tintColorClassName="accent-icon-muted"
            />
          </Pressable>

          {archivedExpanded || isSearching ? (
            isLoadingArchived && archivedTopics.length === 0 ? (
              <Text className="px-2 text-xs text-foreground-muted">
                {t("Loading archived topics…")}
              </Text>
            ) : filteredArchivedTopics.length > 0 ? (
              <ListSection>
                {filteredArchivedTopics.map((topic, index) => (
                  <View
                    key={topic.threadId}
                    className={cn(
                      "flex-row items-center justify-between gap-2 bg-grouped-card px-4 py-3",
                      index > 0 && "border-t border-border-subtle",
                    )}
                  >
                    <Text
                      className="min-w-0 flex-1 text-sm text-foreground-muted"
                      numberOfLines={1}
                    >
                      {topic.title || t("Untitled topic")}
                    </Text>
                    {canOperate ? (
                      <Button
                        size="compact"
                        label={t("Restore topic")}
                        disabled={busyThreadId === topic.threadId}
                        onPress={() => {
                          void restoreTopic(topic).then((ok) => {
                            if (ok) switchToTopic(topic.threadId);
                          });
                        }}
                      />
                    ) : null}
                  </View>
                ))}
              </ListSection>
            ) : null
          ) : null}
        </SheetScrollView>
      </ScreenContent>
    </SheetPane>
  );
}
