# Thread graph

When agents launch other agents, the thread graph shows the whole family at once: who launched whom, what each one is doing, and who is messaging whom. It is read-only, and it is available on web and desktop.

## Open it

From a thread that has started, do any of these:

- Open the right panel's **+** menu and choose **Thread graph**.
- Choose **Thread graph** in the thread title menu.
- Open the command palette and search for **Thread graph**.

It always shows the whole tree, starting from the top, whichever thread in it you open it from. The current thread is highlighted. A thread on another machine is greyed out when this device cannot reach that machine; hover it to see why.

## Move between threads

Click any thread to open it. The thread graph opens beside it too, so you can keep going from there. A side chat opens beside its parent with the side chat's tab in front, and the graph's tab next to it. A thread you can only read through a link opens without the graph.

## Read the tree

Each thread shows its status: working, idle, waiting for you, done, failed, or stopped. Under each thread, the ones waiting for you come first, then the working ones, then the idle ones. Finished threads stay in the tree, folded under an **ended** row at each level. Elapsed time updates once a minute.

The steps of a [workflow](./workflows.md) run sit under the thread that started the run. A run started by a trigger or from outside any thread, or started before T3 Extend began recording this, has step threads that each start a tree of their own.

A deleted thread keeps its place as **Deleted thread** while threads still hang under it. It can't be opened, and it isn't counted.

A dashed line means the link is a guess. Threads launched before T3 Extend recorded who launched them are placed under whoever sent their first message. A thread with no such clue starts a tree of its own.

A task delegated to a linked machine appears without the threads under it. Open it to see that machine's side of the tree. A separate thread that an agent launches on a linked machine shows the link only in the graph on that machine.

## Role labels

The first label comes from the shape of the tree:

- **Lead**: the top thread, when it has launched or delegated to others.
- **Coordinator**: a thread launched as its own thread, or one that has delegated to others.
- **Worker**: a delegated thread with nothing under it.

A forked thread without one of these labels shows **Fork**, and a side chat shows **Side chat**.

A worker can also show a job: **Plan**, **Implement**, **Test**, **Review**, or **Fix**. It comes from an `/eo-change`, `/eo-change-review`, `/eo-implement`, `/eo-test`, `/eo-review`, or `/eo-fix` skill named in its prompt. Without one, T3 Extend looks for those words, in English or Chinese, in the title and the first line of the prompt. When neither says, no job is shown.

## Messages

The **Messages** view draws the threads that have sent each other messages. A wider line means more messages, and the number on it is the count. Select a line or its number to read the messages between the two threads, then click a message to open it where it was received. The count includes the message that launched a thread, which the list marks **Launch message**.
