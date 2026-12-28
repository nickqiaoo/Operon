# OperonSpec

## What is it

OperonSpec turns a request into a design you approve before any code is written. Several models design the change on their own, and the approved design becomes tasks that one model builds and another reviews.

Use it for changes that are expensive to get wrong. For everything else, a normal chat or a [task](tasks) is quicker.

## Starting

Type `/operon-spec` followed by what you want, in a repository chat or a [Project](projects)'s main chat. OperonSpec is a skill, so it runs in the chat you already have open.

It uses Operon's [workflows](workflow) and works best with at least two agents from different model families installed.

## The flow

1. **Align** — the agent interviews you, one round of questions at a time, each with a recommended answer. It looks up facts in the code itself and only asks you for decisions. Then it writes a short brief.
2. **Design** — you choose the agents: two or three designers, a judge, and a lead. Each designer works from the brief alone. The judge scores the designs and the lead makes one out of them.
3. **Approve** — you read the design, along with how it was chosen and what the agents decided for you. Approve it, or say what to change and only the affected steps run again.
4. **Split** — the design goes on the [Board](tasks) as a parent task, with one sub-task per piece of work and the order they have to run in.
5. **Build and review** — you pick who builds each piece. An agent from another model family reviews it and sends it back for fixes, up to three rounds. You mark it **Done**, which merges it and frees the next piece.

When every piece is merged, the whole change gets one more review.

## What stays with you

Agents never approve a design or mark a task Done. If the designers disagree about something you would notice, the question comes to you instead of being averaged away.

## Project conventions

If the repository has decision records in `docs/adr` or a `GLOSSARY.md`, OperonSpec reads them first and tells you when a request conflicts with them.

## Specs from earlier versions

Before 1.7.12, specs ran through their own spec / plan / acceptance panel. Those specs can still be opened from their tasks.
