# Thread graph

When agents launch other agents, the thread graph shows the whole family at once: who launched whom, what each one is doing, and who is messaging whom. It is read-only, and it is available on web and desktop.

## Open it

From a thread that has started, do any of these:

- Open the right panel's **+** menu and choose **Thread graph**.
- Choose **Thread graph** in the thread title menu.
- Open the command palette and search for **Thread graph**.

It always shows the whole tree, starting from the top, whichever thread in it you open it from. The current thread is highlighted. Click any thread to open it. A thread on another machine is greyed out when this device cannot reach that machine; hover it to see why.

## Read the tree

Each thread shows its status: working, idle, waiting for you, done, failed, or stopped. Elapsed time updates once a minute. Finished threads stay in the tree, folded under an **ended** row at each level.

A dashed line means the link is a guess. Threads launched before T3 Extend recorded who launched them are placed under whoever sent their first message. A thread with no such clue starts a tree of its own.

Threads on a linked machine appear without the threads under them. Open one to see its side of the tree.

## Role labels

The first label comes from the shape of the tree:

- **Lead**: the top thread, when it has launched or delegated to others.
- **Coordinator**: a thread launched as its own thread, or one that has delegated to others.
- **Worker**: a delegated thread with nothing under it.

A worker can also show a job: **Plan**, **Implement**, **Test**, **Review**, or **Fix**. It comes from an `/eo-change`, `/eo-change-review`, `/eo-implement`, `/eo-test`, `/eo-review`, or `/eo-fix` skill named in its prompt. Without one, T3 Extend looks for those words, in English or Chinese, in the title and the first line of the prompt. When neither says, no job is shown.

## Messages

The **Messages** view draws the threads that have sent each other messages. A wider line means more messages, and the number on it is the count. Select a line or its number to read the messages between the two threads, then click a message to open it where it was received.
