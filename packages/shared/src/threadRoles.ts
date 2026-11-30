// fork: thread graph. What part each thread plays in a session tree, read at render time.
import type { ThreadId, ThreadRelationEdge, ThreadRelationGraph } from "@t3tools/contracts";

/** Read from the tree's shape. `lead` is the root that dispatched anything at all. */
export type ThreadMainRole = "lead" | "coordinator" | "worker";

/** Read from a worker's prompt: the skill it names, else a keyword. */
export type ThreadSubRole = "plan" | "implement" | "test" | "review" | "fix";

export interface ThreadRole {
  readonly main: ThreadMainRole | null;
  readonly sub: ThreadSubRole | null;
}

const SKILL_ROLES: Record<string, ThreadSubRole> = {
  change: "plan",
  "change-review": "review",
  implement: "implement",
  test: "test",
  review: "review",
  fix: "fix",
};

// `change-review` is listed before `change`, which is its prefix.
const SKILL_PATTERN = /(?<![\w-])eo-(change-review|change|implement|test|review|fix)(?![\w-])/i;

const KEYWORDS: ReadonlyArray<readonly [ThreadSubRole, RegExp]> = [
  ["plan", /方案|\bplan(?:ning|ner)?\b/i],
  ["implement", /实现|落地|\bimplement(?:s|ing|er|ation)?\b/i],
  ["test", /测试|\btest(?:s|ing|er)?\b/i],
  ["review", /审查|复审|评审|\breview(?:s|ing|er)?\b/i],
  ["fix", /修复|\bfix(?:es|ing)?\b/i],
];

/** The first `eo-*` skill `text` names that stands for a job, spelled as the table has it. */
export function findThreadSkill(text: string): string | null {
  const skill = SKILL_PATTERN.exec(text)?.[1];
  return skill === undefined ? null : `eo-${skill.toLowerCase()}`;
}

/** The role whose keyword comes first, since a title or opening line leads with the job. */
function keywordRole(text: string): ThreadSubRole | null {
  let best: { readonly role: ThreadSubRole; readonly index: number } | null = null;
  for (const [role, pattern] of KEYWORDS) {
    const index = text.search(pattern);
    if (index >= 0 && (best === null || index < best.index)) best = { role, index };
  }
  return best?.role ?? null;
}

/**
 * A named skill wins. Without one, only the title and the prompt's first line are searched:
 * later lines of a brief mention testing and review whatever the job is.
 */
export function inferThreadSubRole(
  title: string | null,
  promptHead: string | null,
  promptSkill?: string,
): ThreadSubRole | null {
  const skill = promptSkill ?? findThreadSkill(`${promptHead ?? ""}\n${title ?? ""}`);
  if (skill !== null) return SKILL_ROLES[skill.slice("eo-".length)] ?? null;
  return keywordRole(title ?? "") ?? keywordRole(promptHead?.split("\n", 1)[0] ?? "");
}

export const isStructuralThreadEdge = (edge: Pick<ThreadRelationEdge, "kind">) =>
  edge.kind !== "message";

export function inferThreadRoles(
  graph: Pick<ThreadRelationGraph, "rootThreadId" | "nodes" | "edges">,
): ReadonlyMap<ThreadId, ThreadRole> {
  const incoming = new Map<ThreadId, ThreadRelationEdge["kind"]>();
  const dispatched = new Set<ThreadId>();
  for (const edge of graph.edges) {
    if (!isStructuralThreadEdge(edge)) continue;
    incoming.set(edge.to, edge.kind);
    // A fork branches a conversation; it is not work handed out.
    if (edge.kind !== "fork") dispatched.add(edge.from);
  }
  return new Map(
    graph.nodes.map((node) => {
      const kind = incoming.get(node.threadId);
      const main: ThreadMainRole | null =
        node.threadId === graph.rootThreadId
          ? dispatched.has(node.threadId)
            ? "lead"
            : null
          : kind === "launch" || dispatched.has(node.threadId)
            ? "coordinator"
            : kind === "spawn"
              ? "worker"
              : null;
      const sub =
        main === "worker"
          ? inferThreadSubRole(node.title, node.promptHead, node.promptSkill)
          : null;
      return [node.threadId, { main, sub }];
    }),
  );
}
