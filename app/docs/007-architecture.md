# 007 Architecture

This is the developer guide to the implementation. It maps the concepts in [001 Domain model](001-domain.md) through [006 Deployment](006-deployment.md) to classes, interfaces and files. Start with the runtime and Engine, then use the module and test tables as a code index.

## Core classes and glue

Core classes own domain concepts and external boundaries behind small interfaces. Glue translates tool arguments, HTTP requests, Source payloads and DeepSeek Harness events into calls to those classes, then turns results into cards, views and messages.

```mermaid
flowchart TB
  plugins[Source plugins] -->|SourceContext| engine
  tools[Session tools] --> engine
  http[Management routes] --> engine
  engine[Engine] -->|Repositories| store[Store]
  engine -->|Policy| policy[Policy]
  engine -->|SourceScope| registry[SourceRegistry]
  engine -->|Assessor| assessor[MasterAssessor]
  engine -->|Executor| executor[DshExecutor]
  assessor -->|decide| engine
  engine -->|Outbox| outbox[Outbox]
  executor -->|assignmentStarted, inputsDelivered, report| engine
  settings[Settings] -->|policyChanged| engine
  assessor & executor & sessions[Sessions] & outbox -->|enqueue| effects[Effects]
  effects --> store
```

`Runtime` (`src/app/runtime.ts`) constructs the application, supplies dependencies, and owns startup and shutdown. `Engine` constructs its own internal parts. The Executor and Assessor call back into the Engine, so Runtime gives them getters rather than requiring construction in a circular order.

### Runtime

`Runtime` is the composition root; it contains no domain rules. Its constructor locks the state directory, opens the Store and builds each component. If construction fails, it closes the Store and releases the lock.

Startup registers management routes and runs Setup. After setup resolves, it installs Session and Executor hooks, ensures the main Session exists, starts Policy syncs, resumes interrupted Assignments, and starts passes and effects. `ready` marks completion of startup.

Shutdown cancels turns, waits for passes, effects and agents, restores the process environment, closes the Store and releases the lock. Source plugins inject Runtime as the `orchestrator` service through the narrow `SourceHost` interface.

| Part | Module | Does |
| --- | --- | --- |
| Setup | `src/app/setup.ts` | Resolves the repository and the accounts by probing their CLIs the way worker shells run them, writes and applies the workers' environment and command shims, and keeps the setup problems; Settings checks a changed account through it, and restarts through it, which runs setup again |
| Passes | `src/app/passes.ts` | One pass at a time, every two seconds and whenever a command asks: the due effects, then `Engine.evaluateDue`; a Source's Trigger reaches the Engine through it |
| Outbox | `src/app/outbox.ts` | The Engine's `Outbox` port, and the only writer of the receipts: `send` keeps a message's receipt and queues its `reply` effect in one transaction, and the effect's handler sends it through `SourceRegistry.send`; a message waits while its Source is off, and is dropped when the conversation is gone or not listened to |
| Notices | `src/app/notices.ts` | Converts domain events and worker activity into main-Session messages. `eventNotice` handles domain notices; `reportRelay` forwards questions immediately, keeps ordinary progress on its Ticket, and relays other reports; `followupRelay` names the Tickets that own a human follow-up. Relays arriving during a turn are delivered together at its next step through the DeepSeek Harness inbox |

### Engine

`Engine` (`src/core/engine.ts`) is the only writer of Triggers, Threads, Decisions, Tickets and Assignments. It receives these ports from `src/core/ports.ts`: `Repositories`, a current-Policy getter, `SourceScope`, `Assessor`, `Executor` and `Outbox`. Optional dependencies are `prepareTicket`, `now` and `emit`.

All Engine methods are synchronous. Each command changes its aggregates in one transaction. `evaluateDue` uses a separate transaction for each Eval or Ticket it changes. Ports enqueue external work inside the transaction; adapters perform it after commit. Invalid requests throw `UserError`.

The Engine exposes one entry point and delegates to five internal parts. It owns each command's transaction. Commands spanning parts, such as `attach`, `evaluateDue` and `policyChanged`, call the parts in sequence.

Each part extends `EnginePart` (`src/core/part.ts`), which provides options and shared reads. Dependencies between the parts flow in one direction:

| Part | Responsibility | Depends on |
| --- | --- | --- |
| `Intake` | A Source's Trigger: stored once with its disposition, recorded on its Threads and their correlations, fanned out to the subscribed Tickets and, unless it is a person's message that reached one, queued for Eval on its primary Thread | Tickets |
| `Evals` | The Evals of Threads: batching, the gate's strength, actor and basis with the Trigger that gave them (`primary`), the deadline from the candidate's delivery and its shift by a pause, the requeue of an expired Eval, candidates, replays and hand-backs, the requeue on a Policy change, and the Decision each ends with: accept, stop, ignore or unavailable | Tickets |
| `Tickets` | The Ticket lifecycle: creation from an accept with its Mandate, Subscriptions and first Assignment, the Threads it follows and their closes (`followsDone`), attached Threads and Threads followed for context, Inputs and notes, resume and the messages a resume refuses, retry, restart, stop and end, the Subscriptions it drops, and the notice of a Policy change to the Tickets it bears on | Replies |
| `Assignments` | What the Executor and its workers report: an Assignment started, Inputs reached it or failed to, a restart interrupted it, and a worker's Report with its question for a person | Tickets, Replies |
| `Replies` | Channel writes through the `Outbox`: the acknowledgement, the answer, the result and the attention message, each by the rule that allows it | Nothing |

Commands use imperative names such as `stopTicket`; facts reported by adapters use past-tense names such as `assignmentStarted`. The query `candidate` uses a noun.

Callers receive only their role's `Pick` of the Engine: `EngineForSources`, `EngineForMainSession`, `EngineForPeople`, `EngineForSettings` or `EngineForExecutor`.

| Role | Method | Effect |
| --- | --- | --- |
| Sources | `receive(trigger)` | Stores a Trigger once and answers `stored`, `duplicate`, or `filtered` when no Source receives it; fans it out to the Tickets subscribed to its Threads, where a person's message resumes an ended Ticket at once unless processing is paused, and queues it for Eval on its primary Thread, unless it is a person's message that reached a Ticket, which stays that Ticket's |
| Sources | `bindThread(ticketId, thread, own)` | Makes an open Ticket follow one of the Source's Threads, such as a pull request's, `own` when the Ticket opened it; a closed Thread bound again is open again. The Threads' closes, not a `ready` Report, end the Ticket |
| Sources | `threadClosed(thread, outcome, at)` | A Thread closed: each open Ticket that follows it records the close, and ends once it is done with the Threads it follows (`followsDone`): no Thread it opened is open, or, when it opened none, every Thread it follows closed. It ends `merged` or `closed` as the latest of those closes did, unless work resumed after the close has not reported `ready`, or its Executor took up, by acknowledging or answering it, a person's follow-up it decides after its latest Report other than `progress`, or the end of its last turn; a `dropped` Report then ends it as the close did |
| Main Session | `candidate(triggerId)` | The Eval that holds a Trigger, as its assessor sees it |
| Main Session | `candidateDelivered(evalId)` | The Eval's candidate reached the main Session: its deadline counts from now |
| Main Session | `decide(triggerId, outcome)` | Records an Eval Decision, or a direct Decision for an explicit request. Accept creates the Ticket, Mandate, Assignment, Subscriptions and acknowledgement atomically. An inferred candidate ignored from its card records `ignoredFromCard` before the supplied reason. While `followupOwners` still owns a human follow-up, only stop is allowed |
| Main Session | `attach(ticketId, triggerId, note?)` | Routes a Trigger to a Ticket it points at, whose Executor then decides it as a follow-up, and ends the Eval that holds it, whose other Triggers wait for a fresh Eval; an ended Ticket resumes under its Mandate at once unless processing is paused. A follow-up an Executor still decides is refused, as is one routed back to the Ticket that handed it back |
| Main Session | `requestStatus(ticketId)` | Asks a waiting Executor Session for its status, and answers whether it asked |
| Main Session | `note(ticketId, text)` | Gives a Ticket's Executor a fact from other work as a text Input, which grants nothing |
| Main Session, Executor | `reply(request)` | Queues a message for the Channel its purpose names: `acknowledgement`, `answer`, `result` or `attention` |
| People | `stopTicket(ticketId, reason?)` | A person's stop, which withdraws the Mandate |
| People | `retryTicket(ticketId)` | Ends the stalled Assignment of a Ticket that waits for a person after a `failed` or `blocked` Report, or whose Input delivery failed (`canRetry`), and starts a new one |
| People | `reevaluate(triggerId)` | Queues a stored Trigger for a fresh Eval |
| People | `unsubscribe(thread)` | Drops every Subscription on a Thread, and the Tickets that followed it follow it no more; each keeps deciding the follow-ups it received there |
| People | `dismiss(decisionId)` | Dismisses the problem an `unavailable` Decision shows, which the Decision records |
| Executor | `assignmentStarted(ticketId, assignmentId)` | An Assignment runs; its waiting Inputs go out |
| Executor | `inputsDelivered(ticketId, assignmentId, inputIds)` | Inputs reached the Assignment's Executor Session, where each waits for a step to take it |
| Executor | `inputsRead(ticketId, inputIds)` | The Executor Session took the messages that carry these Inputs into its history (a `user/message` Session event), from which its model has them; a step that claimed them and was cancelled or failed before does not count. Each counts as read once a Report or the end of a turn follows, also after a restart, and its Ticket's end does not let go of it; an Input delivered before reads were recorded counts as read once a Report or the end of a turn followed its delivery |
| Executor | `turnEnded(ticketId, assignmentId)` | A turn of the Executor Session ended, also after a Report, once nothing runs for it in the background or as it hands off to a person. What a step took before, it read (`inputsRead`) |
| Executor | `deliveryFailed(ticketId, assignmentId, error)` | Delivering Inputs failed; the Ticket shows it until a delivery succeeds, a new Assignment starts or the Ticket ends |
| Executor | `report(ticketId, report)` | Records a Report and its question for a person; `dropped` ends the Ticket, and `ready` completes one that follows no Thread, and ends one done with the Threads it follows as they ended |
| Executor | `markUnrelated(ticketId, thread, reason)` | Drops only that Ticket's Subscription to an attached Thread it found unrelated, and hands back, with the reason, the follow-ups there that the Ticket decides |
| Executor | `followForContext(ticketId, thread)` | Subscribes an open Ticket to a related Thread for context: its messages reach the Ticket but lend it no follow-up strength and do not resume it |
| Executor | `handback(ticketId, triggerId, reason)` | Records that the Ticket hands back a Trigger that reached it, with the reason its candidate carries, and queues it for a fresh Eval once no other Ticket decides it, if this Ticket did; it answers whether it queued it. A Ticket hands back each Trigger once and keeps its Subscription |
| Executor | `assignmentInterrupted(ticketId, assignmentId)` | An Assignment was running when the host stopped: one interrupted mid-work, or one that received an Input after its latest Report, starts again with a recovery note and the Inputs delivered to it that its Executor Session did not take, as a retry does; one that had reported since keeps its Session. The DshExecutor reports each at start (`resume`), oldest Ticket first, and queues again a launch that waits |
| Passes | `evaluateDue()` | Unless processing is paused: starts the Evals of the Threads whose queued Triggers wait, one per Thread with the Triggers queued meanwhile as one batch; queues the Triggers of an Eval past its deadline again, twice in a row, and records it `unavailable` the third time; and resumes the ended Tickets a person's message reached during a pause, if their Mandates still hold. An Eval whose candidate has not reached the main Session does not expire. While processing is paused, no Eval expires, and once it resumes each deadline moves later by the pause's length |
| Settings | `policyChanged(from, to, effects)` | Tells each live Ticket the change bears on how (`policyEffects` in `src/policy.ts`: a rule it was accepted under changed or no longer applies, its requester may no longer start work, or proactive work is no longer accepted), and restarts the Evals in progress under the new version |

The Engine keeps batching, authorization, fan-out, resume and attention lifecycle rules private. Several shared predicates make these rules consistent:

- `waitsForPerson` (`src/core/model.ts`): the latest Assignment reported `blocked` or `failed`, and no human message has arrived since. Automatic Inputs and failed launches remain held while this is true.
- `followupOwners`: the Tickets still responsible for a human follow-up received on their own Threads. A Ticket can be live or ended without a human stop and waiting to resume. Handing back the message ends that ownership.
- `settled`: a Decision resolved the request; stop, unavailable, routed and refused-stop Decisions do not count.
- `ticketStage` (`src/core/stage.ts`): implements the stage table in [003 Execution](003-execution.md).

When a Ticket ends, unread follow-ups return to Eval unless another Ticket still owns them or another disposition settled them. Acknowledged, answered and handed-back messages are excluded. For older records without acknowledgement dispositions, the outbox receipt supplies that fact. A final Report also covers messages waiting when the Assignment began, including the message that resumed it. The message that stopped a Ticket is not automatically re-evaluated.

After a change, the Engine emits an event from `DomainEvents` in `src/core/ports.ts`:

`trigger.received`, `eval.started`, `decision.recorded`, `ticket.created`, `ticket.resumed`, `ticket.ended`, `assignment.started`, `assignment.ended`, `thread.subscribed`, `thread.unsubscribed`, `trigger.requeued`, or `policy.changed`.

Runtime turns `ticket.ended`, `trigger.requeued` and `thread.unsubscribed` into notices. A human `trigger.received` delivered to Tickets becomes a follow-up relay. `pullEndNotices` sends one chat notice, using a stable id, when a Ticket ends merged or closed. Other events currently have no consumer.

### Model

`src/core/model.ts` holds the domain types, and `src/core/stage.ts` the Ticket stages. A Decision records why as `reason`, a list of `Reason`s (`src/core/reasons.ts`): each a `code` with its `values` and, for one Trigger of a batch, its `triggerId`.

The core's codes, such as `timeout`, `policyChanged`, `routed` and `startedTicket`, are `REASONS`, with the English that agents read through `reasonText`; a gate or a Source scope gives its own, such as `not_a_member`; and `said` carries words an assessor or a person wrote. The panel words each code by `reason.<code>`, and a Trigger a Source filtered records the Source's code the same way.

A Ticket keeps each fact once. It is open while it has no `ended`, which records when, by whom, why and with what outcome it ended; what it last said is its latest Assignment Report (`latestReport`); and its Executor Session is named after it (`workerSessionId` in `src/executor/dsh.ts`).

Its fields are typed: `origin`, the admissible Trigger that gave its Eval's batch its strength and the batch itself (`triggerId`, `triggerIds`); `execution`, what the Executor chose (`name`, `directory` and `assignment`); `delivery`, the last failed Input delivery (`error`, `at`), until a delivery succeeds, a new Assignment starts or the Ticket ends; and `follows`, the Threads a Source made it follow, each `{thread, own, closed?}`: `own` when the Ticket opened it, and `closed` with `at` and `outcome` once it closed. Tickets alone writes `follows`; the GitHub Source reads its pull requests with `pullsOf` and `pullOf` (`src/sources/github-pull.ts`).

An Input that carries a Trigger records whether a person wrote it, which `waitsForPerson` reads. A Thread also lists in `context` the subscribed Tickets that follow it only for context, and counts in `expired` the Evals of its queued Triggers that expired in a row; an Evaluation records its `primary` Trigger and when its candidate was `delivered`.

A Trigger's disposition records the Tickets it reached, by fan-out or attachment, a person's requeue, each Ticket that handed it back, with the reason, and each Ticket whose Executor acknowledged or answered it.

A Mandate's `basis` (`MandateBasis`) records how the gate admitted its Trigger. Revalidation reads the receiving `source`, `scope` and `row`, the listed `sender`, matched `rules`, and `via`:

| `via` | Admission basis |
| --- | --- |
| `addressed` | An allowed sender addressed the agent |
| `followup` | A message arrived on a Thread with Tickets |
| `admission` | An admission-table cell; `observation` marks an inferred candidate |
| `bot` | A listed bot produced an inferred candidate |

Trigger and Thread `meta` belong to the Source. The core does not interpret them.

### Policy

`src/policy.ts` defines settings schemas, authorization and assessment rules. `settingsPolicy(settings, scope)` returns a fresh, stateless `Policy` on each use:

- `version`, `paused` and `evalTimeoutMs` describe its current state.
- `gate(trigger, thread, tickets)` returns admission strength and basis.
- `revalidate(mandate)` checks whether an existing Mandate still holds.
- `admitsInferred(rules)` permits proactive acceptance only in auto mode with enabled matching rules.

`assessmentOutcome(assessment, settings, strength)` converts the model's assessment to an Engine outcome. It requires a judgement for every enabled rule, settled direction, a matching rule and evidence of intent. Outside auto mode, an inferred accept becomes a “would accept” record.

`policyEffects(tickets, old, now, scope)` identifies which open Tickets a change affects and how. `Engine.policyChanged` notifies only those Tickets. `policyVersion` hashes rules, accept mode and the Sources' Policy parts, including bot lists.

### Store

`Store` (`src/app/store.ts`) owns one SQLite database. Runtime acquires the directory lock before opening it, preventing a second process from migrating or writing the same state.

Its interfaces are grouped by purpose:

- **Domain repositories:** `atomic`, plus `triggers`, `threads`, `tickets` and `decisions`, each with `get`, `save` and list queries. Indexed working sets are `threads.active()`, `tickets.open()`, `tickets.active()` and `read.subscribedThreads`.
- **Read queries:** `read` serves views, tools and Source polls through methods such as `threadTriggers`, `triggerStats`, `search` and `droppedReplies`. These methods never write.
- **Source metadata:** `threads.describe` and `threads.patchMeta` update Source-owned Thread metadata.
- **Settings:** `settings`, `saveSettings`, `blockRevision` and `settingsHistory`. Settings and prompts use numbered `Versions` (`src/app/versions.ts`).
- **Outbox receipts:** `replyStatus` and `receipts`, written only by Outbox. Receipt operations are `get`, `waiting`, `behind`, `add`, `settle` and `withdraw`. `behind` checks whether an earlier message for the same Ticket and conversation is waiting with fewer than three failures. A withdrawn message settles with `channelGone` or `channelIgnored`. Read queries expose failed and dropped replies through `failingReplies`, `droppedReplies` and `droppedSince`.
- **Typed key-value records:** `get`, `set`, `delete` and `keys`, using entries from `KV`.

`afterCommit` runs an action only after the transaction commits, never after rollback. Runtime reads records in their stored shape; the schema 11 migration converts older supported records at startup.

### Effects

`Effects` (`src/app/effects.ts`) is the durable side-effect queue. A command calls `enqueue(kind, key, payload)` inside its transaction; execution begins only after commit.

Each kind/key pair has one row. Enqueuing the same waiting key replaces its payload and makes it due immediately without changing queue order. `handle(kind, run, options)` registers one handler per kind. It processes due rows oldest first, up to the concurrency limit.

Failures retry with exponential backoff. Throwing `Later` defers work without counting a failure, for example when no worker slot is available. `start` begins processing after setup, `drain` stops it during shutdown while preserving pending rows, and `pending`/`idle` expose queue state.

| Kind | Handler | Does | At once | Retry |
| --- | --- | --- | --- | --- |
| `assessment` | MasterAssessor | Steers an Eval's candidate card into the main Session's turn, then tells the Engine it was delivered, which starts the Eval's deadline | 4, none while paused | 2 s doubling to 60 s |
| `launch` | DshExecutor | Launches a pending Assignment: prepare command, Executor Session, assignment message | The free worker slots, none while paused | A passing failure of the model provider or the network runs again after 5 s doubling to 300 s, three times; any other failure, and a failed prepare command, fails its Ticket. One held by a pause or by full worker slots tries again after 5 s |
| `delivery` | DshExecutor | Hands a Ticket's waiting Inputs to its running Assignment, in order | 4, none while paused | 2 s doubling to 60 s; one that waits for a worker slot tries again after 2 s |
| `relay` | Sessions | Steers a worker's report or question, or a person's follow-up, into the main Session's turn | 1, in queue order | 2 s doubling to 60 s |
| `notice` | Sessions | Injects a notice into the main Session without waking it | 1, in queue order | 2 s doubling to 60 s |
| `reply` | Outbox | Sends a message for a Channel through its Source, after the earlier messages of its Ticket to its conversation that have not failed three times; withdrawing the message cancels it | 1, none while paused | 5 s doubling to 300 s; one whose Source is off, or behind an earlier message, tries again after 5 s |

Each kind has a health entry under its name. It reports an error once one of its effects failed three times in a row, except `delivery`, whose failures show on their Ticket instead. Relays keep their order, and so do notices; a failed one holds back the later ones of its kind.

### Sources

Sources extend the host through `SourceKind`, defined in `src/sources/kind.ts`. A kind declares its identity, title, description, configuration `schema` and `fields`, derived `facts`, and `health` entries. Optional behavior includes `scope`, a `channel` (`allowed`, `send`, `link`), `threadContext`, `find`, `policy`, `environment` and `refreshLabels`.

`SourceRegistry` (`registry.ts`) owns registered kinds and stored instances, and implements the Engine's `SourceScope`. Registration claims health entries on `HealthBoard`; duplicate claims and reserved `sync:` names are refused. A SourceContext writes only through its registration's claimed entries, so reports after unregistration do nothing.

Registry configuration methods include `kind`, `instances`, `instance`, `validate`, `validatePolicy`, `policyPart`, `channelAllowed`, `declarations`, `environments`, `find` and `scope`. `find` asks each kind that supports search.

Generic code accesses Source behavior through the registry. `send(message, commands)` calls the kind's Channel and returns `sent`, `gone` or `waiting` if the kind is not installed. `link` resolves its Channel link. `threadContext` pairs a kind's reader with its configuration, or returns nothing when the kind has no reader. Invalid stored configuration disables the instance.

Plugins receive `SourceHost`: the registry and `context(kind)`. The kind itself uses a narrower `SourceContext`, built by `sourceContextOf` in `src/app/source-context.ts`.

That context supplies deployment and commands, setup readiness (`ready`, `configured`, `problem`), configuration, `receive`, `atomic`, and typed `state`. It also exposes Thread reads and metadata writes, Ticket reads and binding/closure commands, Trigger reads, `notify` through Outbox, and `report` for declared health entries.

### DshExecutor

`DshExecutor` (`src/executor/dsh.ts`) provides one Session and directory per Ticket. `start` and `deliver` enqueue `launch` and `delivery` effects. `stop` cancels the turn through `Store.afterCommit`, so a rolled-back end does not stop the worker.

`prepare(ticket, outcome)` supplies the Engine's `prepareTicket` hook: short name, directory and `ticketExecution` assignment text. `workerSessionId(ticket.id)` derives the Session id.

`WorkerSlots` reserves capacity before a launch or a delivery that wakes an idle worker. A human message can use one slot beyond `maxWorkers`, and wakes have priority over launches. `activeCount` supplies panel load.

Transient provider and network failures get three retries. Launches use effect backoff; failed turns receive continuation messages after 15, 30 and 60 seconds. `inputMessage` renders each Input from current Ticket state, and `mandateInstructions` adds the matched-rule limits for inferred work.

`install` subscribes to Session events; `dispose` unsubscribes. A turn end normally reports waiting, except after readiness or while human action is required. Errors report failed. At startup, `resume` reports interrupted Assignments through `assignmentInterrupted` and requeues pending launches that do not wait for a person, oldest Ticket first.

### MasterAssessor

`MasterAssessor` (`src/app/assessment.ts`) lets the main Session assess proactive candidates. `request` queues an assessment effect; `release` drops cached state when its Eval ends.

Its `context`, `read` and `decide` methods serve `orchestrator_eval`, `orchestrator_eval_read` and `orchestrator_eval_decide`. They provide bounded Thread context through `SourceRegistry.threadContext`, repository context, and decision submission. A kind without a context reader supplies only the Trigger and batch.

`assessmentOutcome` converts the model's answer for `Engine.decide`. Evals checks inferred acceptance against the current Policy again.

### Settings

`Settings` (`src/app/settings.ts`) reads and writes revisioned settings blocks. `current` and `view` read them; `save(block, value, revision, origin)` validates a save; `pause(paused, origin)` changes the separate `paused` setting.

Every save declares its origin: `panel`, `tool` or `sync`. Only `panel` can change the execution environment or fields listed in `SETUP_FIELDS` (`src/deployment.ts`).

A Policy-version change calculates `policyEffects`, records which Tickets were notified, and calls `Engine.policyChanged`. `syncable` and `sync(id)` refresh a Source's Policy part. `refreshLabels(id)` refreshes display names.

### Prompts

`Prompts` (`src/app/prompts.ts`) stores configurations as `Versions`. `current`, `version` and `history` read them; `validate`, `preview` and `save(value, baseRevision, source)` check and save them. `compose` and `skills` build Session text.

`builtInParts` lists override keys, roles, default text and required template placeholders. Each override stores team `text` and a `base`: the `builtInBase` key of its original default. Saves preserve that default under `KV.prompts.builtIn`. `defaultChanged` then reports changed defaults, their old text when available, and removed parts.

Validation inherits an omitted base from the saved override, drops removed parts already present in saved data, and rejects blank text or other unknown keys. This allows the save tool to round-trip a configuration it read. `environmentSection` and `policySection` substitute template values once, using own keys only. Configurations without overrides use defaults.

### Sessions

`Sessions` (`src/app/sessions.ts`) manages DeepSeek Harness Sessions for both roles. `ensure` creates a Session with its role's model. `install` follows agent events and registers prompts, skills and tools for managed Sessions.

`prompt` delivers once per request id. `relay` and `notify` enqueue main-Session messages handled by the `relay` and `notice` effects. `src/app/notices.ts` defines their content; `delivery` checks whether a message arrived.

Each model request binds the Session to the current prompt revision. The revisions it used are stored durably: `promptVersion` identifies the active one and `mayRead` restricts which versions a worker can inspect. Registrations are tracked in one map per agent.

`status` and `promptVersion` serve prompt pages. Saves go through `Prompts.save` and notify the main Session. `modelRetry` exposes model-budget retry state.

### Glue

| Glue | Translates |
| --- | --- |
| `src/app/runtime.ts` | The composition root: builds the parts with the interfaces they use, registers the routes and the Source host, and starts and stops dsh-superagent |
| `src/app/notices.ts` | Domain events and worker reports into notices and relays for the main Session |
| `src/app/tools/main.ts`, `src/app/tools/executor.ts` | Tool arguments of the main Session and the Executor Sessions into calls of the core classes, and their results into cards |
| `src/app/http.ts`, `src/app/views/`, `src/app/api.ts` | HTTP requests into calls, and Store reads into the panel's views; `api.ts` types every route for the panel |
| `src/app/resources.ts`, `src/app/links.ts`, `src/app/cards.ts` | Resource names into reads, source messages into links, records into compact cards for models |
| `src/sources/github*.ts`, `src/sources/feishu*.ts`, `src/sources/poll.ts` | GitHub and Feishu payloads into Triggers and Thread facts, and messages into CLI calls |
| `src/deployment.ts`, `src/setup.ts`, `src/infra/` | Setup probes and problems, CLI transport, the agent's process environment |

## Dependency rules

- **Explicit, narrow dependencies.** Each class receives an interface that names what it uses, mostly as `Pick` types of other classes: `ExecutorHost`, `AssessorHost`, `SessionsHost`, `SettingsHost`, `SetupHost`, `PassesHost` and `OutboxHost` for the core classes, and `HttpHost`, `MainToolsHost`, `ExecutorToolsHost`, `ResourceHost`, `LinkHost` and `SourceContextDeps` for the glue, with the Engine as the `Pick` of the role that calls it. The Runtime passes itself only behind such an interface. A Source plugin injects the `orchestrator` service, which its type names as a `SourceHost`: the registry and `context(kind)`; its kind's code sees only its `SourceContext`.
- **What may import what.** `src/core` imports nothing outside itself apart from Node's hashing, and does no I/O. `src/sources` imports nothing from `src/app`. The panel imports only types from the host side, and the plain values of `src/admission.ts`, `src/limits.ts`, `src/setup.ts`, `src/navigation.ts`, `src/sources/host.ts`, `src/core/errors.ts`, `src/core/reasons.ts` and the filter lists of `src/app/api.ts`.
- **One writer per state.** Each kind of state has one writer, and the others read it or ask that writer.

  | State | Writer |
  | --- | --- |
  | Triggers, Threads, Decisions, Tickets, Assignments | Engine |
  | A Source's read positions, and the meta it keeps on its Threads (`label`, `url`, `facts` and its own keys) | That Source, through `SourceContext` |
  | Settings and their history | Settings |
  | Prompt versions | Prompts |
  | Effect rows | Effects |
  | Outbox receipts | The Outbox: the Engine's messages and Sources' `notify` go through its `send`, and its `reply` effects mark them |
  | A health entry | The part that claimed it on the `HealthBoard` (`src/infra/health.ts`), which refuses a second claim: `runtime` the Runtime, which Passes report through, `evals` the Runtime after each pass, `models` Sessions, each effect kind Effects, `worker` the DshExecutor, a Source kind's entries the SourceRegistry for that kind's Source, `sync:<id>` Settings |

  A Source changes a Ticket only through `SourceContext.tickets.bindThread` and `threadClosed`, which call the Engine.
- **Requests and facts.** A method that asks for something is named by an imperative verb and its object, such as `stopTicket` or `bindThread`, and may be refused; a method that records what an adapter did is named in the past tense, such as `assignmentStarted` or `deliveryFailed`. Each host receives the Engine as the role type it needs.
- **Typed fields, and Source data under the Source.** The code reads typed fields of Tickets and Mandates. A Source keeps nothing on a Ticket: which of its Threads a Ticket follows is the Ticket's `follows`, and what it keeps about a Trigger or a Thread is in their `meta`.
- **Fixed refusals.** A refusal a person or an agent can cause is a `UserError(code, values)` from `USER_ERRORS` in `src/core/errors.ts`. The management API answers a `missing` code with 404 and the others with 400, and the panel words each code in its language. Setup problems are `SetupError` codes (`src/setup.ts`) and fixed health texts `HealthCode`s (`src/sources/host.ts`), worded the same way.
### Source-specific dependencies

Some generic modules still refer directly to GitHub or Feishu:

- Outbox applies the Feishu chat word limit.
- `src/app/links.ts` resolves Feishu message links and `repliedTo`. It and Runtime read settings with `feishuSettings`.
- `src/app/resources.ts` reads the `feishu/` and `github/` originals; `src/app/cards.ts` uses `pullOf` for Ticket cards.
- Runtime sends `pullEndNotices` for merged or closed Tickets.
- Executor tools bind reported pull requests with `readPull` and `claimPull`, using the GitHub context exposed by Runtime.
- MasterAssessor reads repository files with `readRepositoryPath`.
- Sessions and Prompts register built-in skills only for GitHub and Feishu. Migration converts their schema-10 records.
- Setup probes only GitHub and Feishu account fields (`SETUP_FIELDS`). Only those Sources receive account setup problems through `SourceContext.problem`.


## Modules

| Path | Responsibility |
| --- | --- |
| `src/index.ts` | The main plugin entry: reads the machine settings, starts the Runtime, and gives it the restart that a save of a Source's account uses |
| `src/deployment.ts` | The plugin `Config` and `Machine`; `resolveDeployment` and `resolveFeishuBot` read the repository and the accounts from the Source settings, each CLI run as Executor shells run it; `SETUP_FIELDS` lists the Source fields setup reads. The code names no person, account or organization |
| `src/setup.ts` | Setup problems: `SetupError`, with a code, the place that fixes it and the English text the log, the main Session and the panel share |
| `src/policy.ts` | The Policy: the settings schemas by block, the Policy version, the gate and Mandate revalidation |
| `src/admission.ts` | The admission table's values, each cell's options and defaults, shared with the panel |
| `src/limits.ts` | The limits of the values a person sets, which the settings schemas check and the panel's fields offer |
| `src/kv.ts` | `KV`: every family of `kv` records with its key, its value's type and its owner, and the `Key` and `Family` types the Store and `SourceContext.state` take |
| `src/navigation.ts` | Opens a DeepSeek Harness Session from the panel once the host's catalog lists it |
| `src/core/model.ts` | The domain types, among them the typed Ticket and `MandateBasis`, with `threadKey`, `ticketOutcome`, `reached`, `followupOwners`, `settled`, `waitsForPerson`, `liveTicket`, `runningAssignment`, `latestAssignment` and `latestReport` |
| `src/core/ports.ts` | The ports: `Repositories`, `Policy`, `SourceScope`, `Assessor`, `Executor`, `Outbox`, and the domain events |
| `src/core/engine.ts` | The Engine, the core's entry point, and the role interfaces `EngineForSources`, `EngineForMainSession`, `EngineForPeople`, `EngineForSettings` and `EngineForExecutor` |
| `src/core/part.ts` | `EnginePart`, the base of the Engine's parts, and `EngineOptions` |
| `src/core/intake.ts` | `Intake`: Triggers from Sources, to their Tickets and, unless a person's message reached one, to Eval |
| `src/core/evals.ts` | `Evals`: the Evals of Threads and their Decisions |
| `src/core/tickets.ts` | `Tickets`: the Ticket lifecycle, the Threads a Ticket follows, Subscriptions and Inputs |
| `src/core/assignments.ts` | `Assignments`: the Executor's facts and its workers' Reports |
| `src/core/replies.ts` | `Replies`: the Engine's Channel writes |
| `src/core/stage.ts` | `ticketStage` and `canRetry`: the Ticket stages of [003 Execution](003-execution.md) |
| `src/core/errors.ts` | `UserError` and `USER_ERRORS` |
| `src/core/reasons.ts` | `Reason`, `REASONS` and `reasonText`: why the core recorded a Decision or set a Trigger aside, by code |
| `src/core/ids.ts` | `key`: ids derived from their inputs, equal for equal inputs |
| `src/core/memory.ts` | `MemoryRepositories`: the Store's repositories in memory, in the Store's order and with its nested rollback, for domain tests |
| `src/core/index.ts` | The core's exports |
| `src/app/runtime.ts` | The Runtime, the composition root, with its start and stop |
| `src/app/setup.ts` | Setup, and `setupChanged`, whether a save changes a field setup reads |
| `src/app/passes.ts` | Passes, the pass scheduler |
| `src/app/outbox.ts` | The Outbox: the Engine's `Outbox` port, the receipts and the `reply` effects that send them |
| `src/app/notices.ts` | The main Session's notices and relays: `eventNotice`, `reportRelay`, `resultRelay` and `followupRelay` |
| `src/app/store.ts` | The Store, and `Receipt`, a message of the outbox |
| `src/app/store-read.ts` | `storeReads`: the Store's read queries for the views, the tools and the Sources' polls, which never write |
| `src/app/migration.ts` | The schema 11 migration: one step from schema 10 that writes every stored record in its current shape |
| `src/app/effects.ts` | Effects |
| `src/app/versions.ts` | `Versions`: a record kept as numbered snapshots with a pointer to the current one, for the settings and the prompts |
| `src/app/cache.ts` | `TextCache`: texts kept in memory within a size, the least recently used dropped first |
| `src/app/settings.ts` | Settings |
| `src/app/settings-history.ts` | `policyHistory`: each saved settings revision with what it changed from the one before |
| `src/app/prompts.ts` | Prompts, `builtInParts`, the built-in parts a team may override, and `promptParts`, the order of a role's prompt sections |
| `src/app/context.ts` | The built-in prompt text, read from `prompts/`, and the transcript entries Sessions read |
| `src/app/skill-files.ts` | Packaged text: `promptFile`, which joins a file's one-sentence lines into paragraphs, and the bundled skills |
| `src/app/sessions.ts` | Sessions |
| `src/app/delivery.ts` | `AgentDelivery`: delivers a message to a DeepSeek Harness agent once per request id, also across a restored Session |
| `src/app/retry-health.ts` | `RetryHealth`: which Sessions wait on a model budget retry, for the `models` health entry |
| `src/app/role-models.ts` | Resolves the Eval and Executor models, and seeds a new Session with its role's model |
| `src/app/assessment.ts` | The MasterAssessor, the assessment schema and the window `orchestrator_eval` answers |
| `src/app/execution-environment.ts` | The execution environment: its variables, a Ticket's values, the directory root and the lines of the prompt section, which `src/app/prompts.ts` fills into its template |
| `src/app/source-context.ts` | `sourceContextOf`: each Source kind's `SourceContext` |
| `src/app/links.ts` | `sourceLink`, the page of a Trigger's message, and `candidateCard` |
| `src/app/cards.ts` | Compact cards of Triggers, Tickets, Threads and Decisions for models, the closed set of ticket card states `TICKET_STATES`, and `textPage` |
| `src/app/resources.ts` | `RESOURCES` and `readResource`: what `orchestrator_read` reads, for each role |
| `src/app/tools/tool.ts` | The `Tool` type, `readTool`, the `orchestrator_read` of both roles, and `AcknowledgementSchema` |
| `src/app/tools/main.ts` | The main Session's tools |
| `src/app/tools/executor.ts` | An Executor Session's tools |
| `src/app/http.ts` | The `/orchestrator/api` routes: the same-origin check, request limits and one status per kind of failure |
| `src/app/api.ts` | `Api`, every route with its parameters, query, body and response, and the filters of the lists; it imports only types, so the panel bundles it |
| `src/app/views/text.ts` | The two forms of a view's text: `preview`, plain text on one line, and `markdown` without HTML; `plain` and `readable` |
| `src/app/views/records.ts` | The rows the views share: Triggers, Tickets, Threads, Decisions and Channel links, and `ownersOf`, the owners of follow-ups as one request reads them |
| `src/app/views/tickets.ts` | The Ticket lists by stage, a Ticket's page, the Mandate basis facts and the Executor's load |
| `src/app/views/threads.ts` | The Thread lists, a Thread's timeline, the search and the Decision list |
| `src/app/views/sources.ts` | The Source status: each Source instance's state, its last day's counts, and what it filtered and dropped in that day |
| `src/app/views/settings.ts` | The settings page's view: each block with its revision, each Source's settings with its kind's form, and the execution environment |
| `src/app/views/overview.ts` | The overview: Tickets that need a person, problems, the last day's flow and the Executor's load |
| `src/executor/dsh.ts` | The DshExecutor, `WorkerSlots`, `ticketExecution`, `inputMessage` and `mandateInstructions` |
| `src/executor/background.ts` | A worker's background work in DeepSeek Harness, the shell jobs its Session owns (`ctx.jobs`) and its subagents (`ctx.subagents`): `runningJobs`, `untilQuiet`, `killJobs`, `collectJobs`, `stopSubagents`, `stopBackground`, `until`, and `cancelled`, the workers whose turn a stop of their subagents cancelled |
| `src/infra/commands.ts` | `Commands`, the CLI transport: `run`; `api` and `pages`, limited to the configured repository and validated; `lark` as the bot; `git`. `CliError` carries the code a command's output reports, such as a GitHub HTTP status, and a command that prints nothing fails with how it ended, never with its arguments; `validItems` skips and counts the malformed items of a list |
| `src/infra/environment.ts` | The agent's process environment: command shims, the git configuration and credential helper, `runAsWorker`, and the checks of the environment and of a Ticket's directory |
| `src/infra/paths.ts` | The package's root, where packaged files are |
| `src/infra/platform.ts` | The platform's path facts, which no other module repeats: `nativeAbsolute`, whether a configured path is absolute on the running platform (a drive-absolute path on Windows, a POSIX one anywhere, never a drive-relative or UNC one), `repoRelative`, a path relative to the repository with forward slashes for documents, and `insideRoot`, whether a file stays below a directory |
| `src/infra/windows.ts` | The Windows state boundary: `prepareStateDirectory`, which creates the state directory and narrows its DACL to the current account and SYSTEM before anything opens in it, `readAcl`, `protectEntry` and `boundaryProblem`, which read the real ACL back and name the principal or inheritance that leaves the boundary, `inspectEntries`, which reads the identity and ACL of every entry a start judges in one bridge call, `fileIdentity` and `plainFile`, which judge a file by attributes and hard-link count without following a reparse point, `sameDirectoryEntry`, which compares directories by their OS identity, and `runtimeLockPath`, the lock inside the boundary. Its operations are the fixed commands of `lib/windows/superagent-bridge.exe`, of which `inspect` is the one a start uses |
| `src/infra/text.ts` | Word counts and the chat message limit, `fill` and `sameName` |
| `src/infra/health.ts` | The `HealthBoard`, every part's health entry, each claimed by its one writer |
| `src/orchestration/ir.ts` | Type-only orchestration IR: JSON Schema and Match structures, complete pipeline/network declarations, explicit input/processing/output component categories, port classifications, sources, bindings, grants and compile data. Classification is an identifier, not an authorization decision; no runtime or host ownership is implied. |
| `src/orchestration/limits.ts` | `ORCHESTRATION_GUARD_LIMITS`, `ORCHESTRATION_DEFAULT_LIMITS` and `CHECK_ORDER`: frozen structural bounds, the 21 frozen default resource values and the fixed order of the eight static compile checks. This group does not execute a graph or consume a runtime budget. |
| `src/orchestration/schema.ts` | `isSchema`, the structural guard of a Schema document: it reads own data properties only, so an accessor or a throwing proxy trap is refused with no getter run, it refuses cycles by the ancestors of the current path and counts nodes and depth locally, and it keeps every counter inside one call. It also exports `isSubSchema`, the pure restricted Schema containment: it validates both documents, proves that every value the sub schema allows also satisfies the sup schema, enumerates a finite sub so even a finite sup const or enum is checked mechanically, compares ranges, code-point string lengths, array length and items, and object fields, refuses what it cannot prove (including a general number interval into an integer), ignores the `secret` annotation, and never mutates its inputs or reaches a host |
| `src/orchestration/match.ts` | `isMatchExpr`, the structural guard of a Match expression: the same own-property, cycle and bound rules as `isSchema`, over `eq`, `in`, `range` and `and`, with a path of at most sixteen non-empty segments and at most sixty-four terms or values |
| `src/orchestration/compile.ts` | `compile(input, context)`: the pure synchronous eight-check compile (existence, topology, typing, bounds, budget, grant, secret, freshness) over the Group 1-3 IR types and guards. It accumulates every rejection instead of short-circuiting, deduplicates and sorts the reasons, never mutates its arguments, and on success returns a deep, independently cloned and recursively frozen input copy with `grantRevision` and the fixed `checksRun` order. No scheduler, runtime budget consumption or CAS is implied. |
| `src/orchestration/envelope.ts` | Bidirectional message envelope types (`MessageEnvelope`, `Provenance`, `ControlReceipt`, `ParticipantCapabilities`), mechanical guard `validateEnvelope` (cycle, byte cap, secret prohibition, principal, expiry, generation, revision, dedup), `assertSupportedOp` honest `unsupported` contract, and `createReceipt` / `utf8ByteLength`. |
| `src/orchestration/workspace.ts` | `createGlobalWorkspace`: pure deterministic Functional Global Workspace owning versioned `WorkspaceFrame` snapshots, mechanical admission, bounded candidate competition (`maxFocusItems`/`maxFocusBytes`/`maxCandidates`), minimal classification-filtered projection broadcasts with non-reentrant guard, three-state receipt tracking, conflict preservation, generation advancement, and leak-free disposal. |
| `src/orchestration/media-edge.ts` | `createMediaEdge`: explicit bounded component media edge for high-frequency streams (audio/video/viseme) with generation fencing, busy or realtime-drop overflow accounting, immediate barge-in flush with three-state drain receipts, and leak-free subscriber disposal. |
| `src/orchestration/reducer.ts` | `admitRun` and `reduceRun`: pure deterministic bounded DAG reducer implementing the 7-state node FSM, Kahn activation, `waiting-external` execution-slot release, bounded queue backpressure, CAS cancel/drain with `receive`/`control-applied`/`quiescent` receipts, and stale-generation completion guards. |
| `src/orchestration/assembler.ts` | `assemblePipeline`: problem-agnostic deterministic C1-C8 dynamic pipeline synthesizer selecting minimum-node authorized component topologies from a frozen catalog and gating every candidate through the eight-check `compile()`. |
| `src/orchestration/host-service.ts` | `AmadeusOrchestrationService`: thin DeepSeek Harness Cordis `Service` (`ctx.amadeus`) providing component/source registration via `ctx.effect` disposers, Workspace ownership, reference-counted media edges (`acquireEdge`), runtime handle registry, goal assembly/execution with cancellation, and an honest optional `ctx.llm.stream` seam. |
| `src/orchestration/core-plugin.ts` | Zero-external-import Cordis 4 Host plugin (`export function apply`) and unified single core factory `createAmadeusCoreInstance` providing `ctx.amadeus` for standalone DSH bundles and `AmadeusOrchestrationService`. |
| `src/orchestration/control-plane.ts` | Model-agnostic side-channel `ControlPlanePlanner` (K5/K6) separating discrete `mcp-tool-direct` calls from continuous `topology-patch` mutations gated by the eight-check Compiler and CAS drain. |
| `src/orchestration/async-react.ts` | Problem-agnostic multi-step Async ReAct engine and write-before-execute Stored Work state machine with bounded step/iteration caps, 3x transient exponential backoff retry, deterministic Watchdog anti-stall heartbeat, and restart recovery verification guardrail. |
| `src/orchestration/dsh-work-bridge.ts` | DSH cross-session work bridge synchronizing workspaces, live activities, 1B checkpoints, shared facts, and `trustTier`-scoped minimum audience workspace projections. |
| `src/orchestration/route-gate.ts` | Pure R-5 mechanical safety gate (`evaluateMechanicalSafetyGate`), semantic barge-in classifier, and dialectical session reuse/create selector with zero business-domain keyword regexes. |
| `src/orchestration/self-pipeline.ts` | Dual-plane situational self-reconfiguring pipeline (`ParallelFramePipeline` and `SituationalTopologyController`) with priority control frames and honest in-flight drain receipts. |
| `src/orchestration/topology-runtime.ts` | Live mounted-topology lifecycle manager (`mount`/`amend`/`unmount`/`settleDrain`), goal-to-constraints synthesis, saved templates, and real in-flight drain guards. |
| `src/orchestration/amadeus-node.ts` | Minimal unified `AmadeusNode` 4-port contract (`ports`, `inspect`, `salienceGate`, `control`), 6 preset standard channels, and bounded spotlight node registry with automatic R-6 redaction & zero-leak unsubscribe. |
| `src/orchestration/dsh-native-node.ts` | Lean native `amadeus-worker` AgentPreset registration via `ctx.agentPresets` and native `DshSessionNode` wrapping `agent/assistant-stream`, `tools/result`, `agent/turn-stopping`, `agent/pre-step`, and `ctx.sessionProjections`. |
| `src/orchestration/viewport-nodes.ts` | Unified `WorkspaceFileViewportNode` (`viewport-window`) with R-5 root confinement, R-6 secret-file blocklist, and exact sliding-window cursor pause/seek/resume for streaming read-aloud and side-by-side Q&A. |
| `src/orchestration/vocal-proprioception.ts` | M2-G2 real-time vocal proprioception writing played sentence/character cursor and unplayed tail in place to Global Workspace with R-3/R-5 generation monotonicity and lossless interrupt freeze. |
| `src/orchestration/spatiotemporal-salience.ts` | M2-G2 MOSS-VL-style variable-FPS spatiotemporal salience engine with `(absTime, deltaT, duration)`, top-down prompted targets, bottom-up error/stall/change anomalies, and async high-freedom main-brain wakeup (`speak-now`/`absorb-silently`/`act-proactively`). |
| `src/orchestration/heterogeneous-governance.ts` | M2-G3 2-tier lightweight governance for non-session heterogeneous `AmadeusNode`s aligning all 6 DSH governance contracts (compaction, head/tail pruning + spill pointer, image offload retry, write-before-execute idempotency, backoff retry + `[3,5,8]` loop detection) and `waiting-external` lifecycle. |
| `src/orchestration/heterogeneous-nodes.ts` | M2-G3 MCP/daily-feed `AmadeusNode`, persistent K7-tunable interactive strategy `AmadeusNode` with checkpoint zero-replay recovery, and high-freedom DSH model-pool autonomous router. |
| `src/orchestration/unified-speech-control.ts` | M2 Closure Group A (A1) unified high-freedom speech control primitives (`speak_now`/`queue_next`/`omit_and_pivot`/`hold_in_workspace`/`cancel_speech`), live played-cursor facts, mechanical `speechItemId` double-play suppression, and self-trigger burst guard. |
| `src/orchestration/work-sessions.ts` | M2 Closure Group A (A5) first-class `WorkSessionRegistry` projecting independent non-chat work streams into the session rail with DSH-aligned governance while mechanically excluding shared hardware peripherals. |
| `src/orchestration/dual-tier-pipeline.ts` | M2 Closure Group A (A6) `DualTierPipelineBuilder` exposing Fast Tier zero-session 4 primitives (`catalogList`/`topologyMount`/`nodeInspect`/`topologyUnmount`) and Steady Tier ephemeral DSH Session assisted build + auto-archive escalation. |
| `src/orchestration/event-pipeline.ts` | Milestone 1 monotonic-`seq` bounded `EventPipeline` with `cursor-gap` detection (R-4) and optional JSONL persistence & startup recovery. |
| `src/orchestration/watchdog.ts` | Milestone 1 single backend `RuntimeWatchdog` patrolling registered runtime probes with bounded cooldown self-healing, `GlobalWorkspace` `watchdogHealth` projection, and zero-leak disposal. |
| `src/orchestration/native-router-agent.ts` | Milestone 1 DSH `0.2.3` native persistent Router wrapper (`ctx.agents.resume`/`create`, pure `setup()` strong-schema tools + `systemPrompt.section` + `agent/assistant-stream`, 4-primitive `inject`/`followup`/`steer`/`cancel` driver) and disk-persisted `StandingIntentionStore`. |
| `src/orchestration/native-pipe-client.ts` | Milestone 1.3 resilient serialized native stdio pipe client with pre-write liveness verification, `NATIVE_IO` broken-pipe stream/zombie cleanup, bounded auto-rebuild, and zero-leak handle metrics. |
| `src/orchestration/durable-execution-store.ts` | Milestone 1.4 atomic write-ahead `DurableExecutionStore` aligned with `dsh-superagent` (`000`/`001`/`003`): durable work tickets with structured stages and zero tool-locking on hold, pure visual watch & `duplexStreamMode` persistence, FIFO Stored Outbox with exponential backoff & idempotent delivery, and oldest-first boot reconciliation with side-effect-safe recovery notes. |
| `src/orchestration/session-recovery.ts` | Milestone 1.5 three-tier autonomous `SessionRecoveryController` & `RetryHealth` projection aligned with `dsh-superagent` (`TRANSIENT_TRIES`, `PASSING`, `RetryHealth`): Tier 1 same-model transient reconnect & side-effect-safe resume, Tier 2 R-5 authorized-model-pool hot failover, Tier 3 atomic durable persistence without locking tools, and strict R-5 user-cancel bypass. |
| `src/orchestration/traffic-shaper.ts` | Milestone 1.5 transport-layer `ProviderTrafficShaper` (60s sliding-window LLM traffic telemetry, per-provider bounded concurrency & priority queue `interactive-human > recovery > background`, shared `429`/`Retry-After` backoff window) and problem-agnostic `EventCoalescingBatcher` (`dsh-superagent` `Thread -> batch` micro-burst coalescing). |
| `src/orchestration/router-guard.ts` | Milestone 2 Group 1 non-Service 5s foreground blocking guardrail (`applyRouterForegroundGuard` / `createRouterForegroundGuard`) for the Way-A `amadeus-router` preset using `ctx.tools.guard` and `tools/execute` cooperative timeout (zero `leakedServices`). |
| `src/orchestration/session-binding-registry.ts` | M2-G1 Final Closure thin persistent 3-class `SessionBindingRegistry` managing `subject:primary`, `channel:<ch>:<thread>` (idle hibernation & wake), and `topology:<topo>:<node>` (`completed` on finish, never stealth-archived). |
| `src/orchestration/dynamic-component-registry.ts` | M2-G1 Final Closure host-resident dynamic component hot-registration, atomic persistence, R-5 secret/path & 2-tier permission validation, and `cli-json`/`js-module`/`mcp-tool` runners with real child-process drain on stop/unregister. |
| `src/orchestration/display-kernel.ts` | M2-G2/C3 surface-agnostic `DisplayProjectionKernel` (`amadeus-display` / `cap.output.display` output-channel, zero DOM/React): projects topologies, multi-tab parallel Worker CUA viewports with security-monitor auto-carousel & alert preemption, structured completion reports, Plan B′ 4-zone workbench projection with pinned-view attention discipline, and R-1 three-state receipts. |
| `src/orchestration/builtin-components.ts` | M2 Stage C2 modular built-in component registry (`cap.dsh.session-node`, `cap.cognition.llm-step`, `cap.cognition.language`, `cap.cognition.deep-thinker`, `cap.output.display`) and channel language composer extracted out of `core-plugin.ts` so the composition root remains thin. |
| `src/orchestration/language-authority.ts` | M2 Stage C0 GW expression authority and 5 separated control semantics (`mute`, `pause`, `steer`, `stop` / `settleActivityQuiescent`, `resume`) with monotonic `decisionRevision`, `SpeechIntent` validation, and R-1 three-state receipts. |
| `src/orchestration/legacy-migration.ts` | M2 Stage C0 dedicated one-shot migration helpers for legacy continuous topologies missing explicit `workspaceRelations` (marking paused with explicit reason) and stacked `-v2` Router session bindings (canonicalizing onto `subject:router-primary`). |
| `src/orchestration/external-events.ts` | M2 Stage C1 unified `MessageEnvelope<ExternalObservation>` admission (post-admission cursor advancement, out-of-order guard, 4 deadlines), 5-layer mechanical authorization with host-derived principal tiers, 8-state `ExternalDispatch` reconciliation (`unknown` safe without blind replay), and Stage D `GroundedTraceAnchor` persistence. |
| `src/orchestration/connector-channel-adapter.ts` | M2 Stage C1 problem-agnostic official MCP connector bidirectional channel adapter over DSH public `ctx.mcpManager` and `ctx.tools` seams, routing inbound observations and outbound dispatches exclusively through GW and `ExternalEventRuntime`. |
| `src/orchestration/thread-subscriptions.ts` | Spec 026 Group G1 (IR-2A) Thread registry, many-to-many subscriptions (V5), two-level deterministic/semantic event filtering (V4), stable cursor/event/sideEffect identity separation, scoped Watch policy governance, and one-shot legacy watch policy quarantine migration. |
| `src/orchestration/router-batcher.ts` | Spec 026 Group G2 (IR-2B) Router trigger coalescing batcher (V3) with real latency telemetry, honest continuation progress tracker (`injected-unexecuted` vs `started`/`verified`), and 3-way perception arbiter (attention / action / expression) with bounded queue. |
| `src/orchestration/channel-expression-profiles.ts` | Spec 026 Group G3 (IR-3) declarative channel expression profiles (V9: IM low-disturbance <=100 words, structured async, foreground voice), sanitized causal telemetry builder, and physical `internal-control` role typing guard. |
| `src/orchestration/behavioral-context.ts` | Spec 026 Group G5 derived behavioral context view across 4 roles (`gw`/`router`/`language`/`pipeline-llm`), physical 6-typing with strict `internal-control` exclusion, semantic-unit Inline & Spill (`expandSpilledRef`), unique-ID reference graph chained recall (V6), and zero-polling understanding probes. |
| `src/orchestration/persona-authority.ts` | Spec 026 Group G6 single authoritative persona service bridged with Stage D `PHASE-Tree`, uncapped prompt storage (`MAX_SAFE_PERSONA_CHARS`), versioned cache-stable prefix composition (0 extra LLM calls), and mechanically bounded channel/instance style overrides. |
| `src/orchestration/live-projection-and-owner-channel.ts` | Spec 026 Group G7 P-1 structured local→GW fast-path projection with measured latency, P-2 mechanism-verified Trusted Principal Channel with DSH permission gate, P-3 topology-simulated full-duplex coordinator, and Cross-Network snapshot+delta collaboration broker. |
| `src/orchestration/reflex-and-degraded-autonomy.ts` | Spec 026 Group G8 three-timescale runtime (`local-reflex`/`context-sync`/`gw-deliberation`) with real measured p50/p95 latency, slow-deliberation staleness validation, declarative GW-disconnected degraded autonomy, and zero-replay reconnect reconciliation. |
| `src/orchestration/continuous-and-speculative.ts` | Spec 026 Group G9 session-independent 6-decision continuous behavior runtime (0-token idle wait, anti-repeat failure wall, restart recovery, human takeover/handback, non-resurrection) and budgeted V7 speculative execution runtime with mechanical zero-external-side-effect guards. |
| `src/orchestration/open-problems-primitives.ts` | Spec 026 Group G10 minimal runnable implementations for all 8 Section 8 open problems & Section 5 split: Router horizontal sharding, default-OFF Worker-to-Worker controlled channel, monthly SQLite archival + chained recall, sanitized Co-Design JSONL traces, beyond-chat human takeover/handback, isolated A2A context boundaries, untrusted data quarantine + Credential Handle Proxy + Cloud/Edge threat model, and reconcile-first ExecutionTargetAdapter + atomic ExternalDurableStateStore. |
| `src/orchestration/dsh-session-pool-node.ts` | Spec 027 thin Amadeus / DSH adapter wrapping the zero-dependency `packages/swappable-session-pool` state machine and registering built-in `cap.dsh.session-pool` (`category: 'processing'`, `maxInstances: 8`) with monotonic `SessionBindingRegistry` generation, `ProviderTrafficShaper` 429 failover, GW 4-state control receipts, and dual Language/GW circuit breakers. |
| `src/orchestration/index.ts` | The public orchestration declarations and values: complete IR types, frozen structural/default bounds, the structural guards, `compile`, bidirectional envelopes/receipts, the Global Workspace, media edges, deterministic reducer, and dynamic assembler. No host registration or runtime loop is exported. |
| `src/memory/types.ts` | Stage D canonical memory contract types (problem-agnostic `CanonicalMemoryRecord`, `CanonicalAssetRef`, `EvidenceLink`, `EmbeddingSlotDescriptor`, `StageCreditRecord`, `PhaseTreeNode`, `EmuCue`, and read-only `DshSessionHistoryAdapter` seam). |
| `src/memory/sqlite-memory-store.ts` | Stage D Group D0 recoverable SQLite + FTS5 + CJK bigram memory store running inside a dedicated Node Worker Thread (`node:sqlite`, zero external deps, single-chunk bundle safe, `.corrupt.<ts>` preservation, off-DB content-addressed canonical assets, retraction tombstones). |
| `src/memory/dual-track-and-retraction.ts` | Stage D Group D1 Track 1 dual-track memory service enforcing strict provenance isolation (internal-record and pure-inference guards, confirmed-delivery-only user-informed recording), preference supersession, and BFS retraction propagation across `evidence_links`, FTS5, and embedding slots. |
| `src/memory/grounded-trace-credit.ts` | Stage D Group D1 Track 2 grounded trace credit engine computing recomputable stage-level credit scores (penalizing error/wasted-retry steps inside succeeding traces), counting independent `canonicalOriginKey` corroboration, and evidence-gating `skill-note` / `anti-pattern-note` crystallization. |
| `src/memory/curation-guardrails.ts` | Stage D Group D2 6 native curation guardrails working independently of any external MCP server (staged corroboration/confirmation promotion, verified human fact intake, bounded 1200/800 token Identity/Project projections, containment-only merge vs superseded conflict history, mechanical secret filter, and human-approval-gated rule hardening proposals). |
| `src/memory/curated-mcp-bridge.ts` | Stage D Group D2 + Spec 026 Group G4 (IR-4) problem-agnostic curated memory MCP federation bridge (5-stage capability probing, scoped TTL cache with in-flight coalescing, restart tombstone restoration, sanitized zero-path/zero-body status, timeout-safe graceful degradation, `canonicalOriginKey` cross-source dedup, and `local-trusted` trustDomain isolation). |
| `src/memory/wife-readonly-importer.ts` | Spec 026 Group G4 (`CM-2`) authorized read-only one-way curated memory importer preferring MCP `show` with read-only directory fallback, SHA-256 idempotency, mechanical secret filtering, tombstone protection, and zero-body count-only stats/dry-run. |
| `src/memory/host-memory-runtime.ts` | Spec 026 Group G4 host-resident unified Memory & default-enabled Wife MCP controller over DSH public `ctx.tools` / `ctx.mcpManager` seams, storing SQLite strictly in host user data dir (`DSH_HOME/.dsh/amadeus-memory`). |
| `src/memory/multimodal-embedding-adapter.ts` | Stage D Group D3 multimodal embedding adapter targeting `google/embeddinggemma-2` (lazy-spawned Python sidecar JSONL RPC, non-blocking cold-start timeout, foreground media GPU yield, idle unload, clean disposal). |
| `src/memory/hybrid-retriever.ts` | Stage D Group D3 hybrid memory retriever enforcing pre-fusion trustDomain/validity/retracted filtering, multi-slot isolated Reciprocal Rank Fusion (RRF), lexical CJK FTS5 fallback, pausable/resumable background slot migration, and p50/p95 latency telemetry. |
| `src/memory/phase-tree-and-reflector.ts` | Stage D Group D4 PHASE-Tree four-resistance-layer store (`moment`/`session`/`persona`/`identity` + low-weight `EMU` cue + finite-growth decay sweep) and bounded `cap.memory.reflector` (proposal-only, budget + new-evidence gated, never expands permissions or resurrects retracted memory). |
| `src/memory/index.ts` | Stage D memory subsystem public barrel exports. |
| `src/sources/kind.ts` | The `SourceKind` protocol |
| `src/sources/registry.ts` | `SourceRegistry` |
| `src/sources/host.ts` | `SourceHost`, `SourceContext`, `Health`, `health` and the fixed health texts |
| `src/sources/poll.ts` | What GitHub and Feishu polling share: `POLL_HORIZON_MS`, `polled`, `cursorAt`, and `pollThreads`, which keeps a failure on its Thread as `pollError` |
| `src/sources/github.ts` | The GitHub kind and plugin entry, exported as `./github-watch`: a poll round of notifications, the pull requests of open Tickets with their CI, and subscribed Threads |
| `src/sources/github-trigger.ts` | GitHub comments, reviews, Issue bodies and CI changes as Triggers, and GitHub addresses |
| `src/sources/github-pull.ts` | The pull request rules: which pull requests a Ticket follows (`claimPull`, `observePull`), the closes it reports to the Engine, and `pullEndNotices`, the chat notice of a Ticket that ended merged or closed |
| `src/sources/github-channel.ts` | The GitHub Channel: comments and review thread replies, `sent` or `gone` |
| `src/sources/github-read.ts` | CI snapshots, repository reads, the `github/` resources, and `githubThreadContext`: an Issue's or pull request's conversation by page |
| `src/sources/feishu.ts` | The Feishu kind and plugin entry, exported as `./feishu-watch` |
| `src/sources/feishu-trigger.ts` | Feishu messages as Triggers, by one rule for live events, history pages and topic pages |
| `src/sources/feishu-loops.ts` | The Feishu loops: the event consumer, history recovery, chat names and polling of subscribed topics |
| `src/sources/feishu-channel.ts` | The Feishu Channel: topic replies, `sent` or `gone` |
| `src/sources/feishu-read.ts` | The `feishu/` reads of a Trigger's message, its root, parent and topic, and `feishuThreadContext`, which gives them to assessments with their images |
| `src/sources/admission-context.ts` | The bounded window an assessment starts from: the first pages of a Trigger's Thread, read through its kind, and the messages around the Trigger |
| `src/sources/feishu-image.ts` | Reads a Feishu message's image as an attachment for the assessing Session |
| `src/client/index.tsx` | The client plugin entry: the sidebar entry, the main panel and the page in DeepSeek Harness's Plugin Manager |
| `src/client/app.tsx` | The panel: header, search, glossary, tabs and the page of the current route |
| `src/client/provider.tsx` | What every page reads from its host: copy, calls, navigation, notices, the state poll, and `restart`, which reads the state quickly while dsh-superagent restarts |
| `src/client/api.ts` | Calls and polls of the management API, typed by `src/app/api.ts`, and the Decision filters of the Eval status |
| `src/client/route.ts` | The tabs, the settings groups, the typed routes that `parseRoute` reads, and the route memory with the settings group opened last |
| `src/client/overview.tsx` | The overview |
| `src/client/source.tsx`, `trigger.tsx`, `eval.tsx`, `execution.tsx` | One file per stage: its status, and its settings where it has some |
| `src/client/thread.tsx`, `ticket.tsx` | The record pages: a Thread with its timeline, and a Ticket with its authorization, Inputs and Assignments |
| `src/client/settings.tsx` | The Settings tab: the group navigation and the group on screen |
| `src/client/settings-kit.tsx` | The building blocks of settings blocks: the settings the stage groups share, `useBlockDraft`, the fields, among them a Source kind's, and the history of saves |
| `src/client/prompts.tsx` | The Prompts settings: the page owns the view it read and its editor the draft, and the Edit, Full prompt and History tabs render from them; a built-in part's editor shows a changed default and keeps or drops the override |
| `src/client/prompt-config.ts` | The prompt configuration by section, by the team sections, skill names, built-in parts (`part/<key>`, with `withOverride`) and part headings the prompt views give, and the line diff of the full prompt, as pure functions |
| `src/client/deployment.tsx` | The Deployment settings, also shown in DeepSeek Harness's Plugin Manager |
| `src/client/draft.tsx` | Settings drafts: `draftReducer`, their states and their merge with a newer saved revision, `saveBarText`, the save bar's line, and the save bar |
| `src/client/controls.tsx` | Local copies of DeepSeek Harness's controls, which follow its markup, keyboard behaviour and design tokens, since the bundle does not import `@deepseek-ai/dsh-client-ui-primitives`; they read no context |
| `src/client/widgets.tsx` | The small components the pages share, which read the panel's context: sections, page heads, load states, times, links, confirmed actions, the setup check and Markdown |
| `src/client/rows.tsx` | The rows the pages share: a Ticket, a Thread and a Decision, a Thread's chip, and the folding of runs of automated messages |
| `src/client/markdown.ts` | The Markdown subset of reports and questions, and the bare addresses in messages, as blocks and inline parts |
| `src/client/text.ts` | Copy by key and the wording of domain values, reasons, senders and times |
| `src/client/marks.ts` | The marks of the states the views classify: a Ticket's or a Thread's stage, a Source's state and a Decision's outcome, each as a dot, an icon, a tone and a label |
| `src/client/locales.ts` | All copy in both languages, and the glossary of [001 Domain model](001-domain.md) |
| `src/client/client.css`, `css.d.ts` | The panel's stylesheet, loaded as text |

`src/sources/github.ts` and `src/sources/feishu.ts` are also the entries of the two Source plugins, built by `tsdown.config.ts` and exported in `package.json` as `./github-watch` and `./feishu-watch`. The bundle's `cordis.patch.yml` inserts the three plugins, with Feishu disabled.

## Tests

| Test | Covers |
| --- | --- |
| `tests/core-engine.spec.ts` | Domain rules on in-memory repositories: receiving, Eval, fan-out, resume and stop, interrupted Assignments, the pause, Policy changes, reports and outcomes, attaching, replies, failed deliveries and dismissed problems |
| `tests/stage.spec.ts` | The Ticket stages, row by row |
| `tests/policy.spec.ts` | Source scope, the gate, the admission table, Mandate revalidation, the Policy version, settings migrations and assessment outcomes |
| `tests/registry.spec.ts` | `SourceRegistry`: instances, validation, Policy parts, Channels and Thread context |
| `tests/sources.spec.ts` | The Feishu and GitHub Sources on a `SourceContext`: translation, polls and read positions, the pull request rules, health |
| `tests/commands.spec.ts` | CLI calls as the deployment's accounts, the Channels' answers, and repository-scoped GitHub calls |
| `tests/feishu-read.spec.ts`, `tests/github-read.spec.ts` | Feishu and GitHub reads |
| `tests/admission-context.spec.ts`, `tests/feishu-image.spec.ts` | The Thread window of assessments, and Feishu image reads |
| `tests/assessment.spec.ts` | What the MasterAssessor keeps per Eval, and when it lets go |
| `tests/background.spec.ts` | Waiting for a worker's shell jobs and subagents: an end that woke it, and a host that stops |
| `tests/bundle-patch.spec.ts` | The bundle's patch, read as DeepSeek Harness reads it, and the agent preset of Executor Sessions it defines |
| `tests/effects.spec.ts` | The effect queue: coalescing, limits, retries with backoff, health and shutdown |
| `tests/passes.spec.ts` | Passes: one at a time, the ones asked for during a pass run as one after it, and the runtime health a failed pass reports |
| `tests/outbox.spec.ts` | The Outbox on a running Runtime: messages wait while processing is paused or their Source is not installed |
| `tests/cache.spec.ts` | `TextCache` |
| `tests/queue.spec.ts` | The Runtime's work through the effect queue, and what earlier versions stored |
| `tests/followups.spec.ts` | A person's follow-up on a Ticket's Thread: its notice to the main Session, the tools that act on it, what a burst costs; a worker's hand-back and context follow, and the main Session's note |
| `tests/health.spec.ts` | One health entry per part, each cleared by its own next success |
| `tests/delivery.spec.ts` | `AgentDelivery` |
| `tests/retry-health.spec.ts`, `tests/role-models.spec.ts` | Model budget retries, and the models of the two roles |
| `tests/runtime.spec.ts` | The whole application on a simulated DeepSeek Harness host, through tools and HTTP |
| `tests/tools.spec.ts` | The Sessions' tools: what `orchestrator_read` reads for each role, and the shapes and checks of the other main Session tools |
| `tests/runtime-concurrency.spec.ts` | Work that overlaps: Triggers during a pass, Tickets that change during deliveries and launches |
| `tests/http.spec.ts` | The same-origin and loopback checks, the status of each kind of failure, the body limit, path parameters and queries |
| `tests/settings.spec.ts` | Settings saves that race a model or account check, a Policy sync that a save outran, and the refusals of the pause, a sync and a block |
| `tests/views.spec.ts` | What the management views derive from the Store, such as the Thread a dropped message belongs to |
| `tests/timeline.spec.ts` | A Thread's pages and a Trigger's neighbours by time and then id, with every received Trigger's time in one form |
| `tests/migration.spec.ts` | The schema 11 migration: every stored record in its current shape, and the refusal of older schemas |
| `tests/store.spec.ts` | Repositories and their working sets, in SQLite as in memory, the kv area, with every key of `KV` spelled only in `src/kv.ts` and the migration, settings history and queries |
| `tests/prompts.spec.ts` | Prompt validation, assembly and versions |
| `tests/cards.spec.ts` | The rules the built-in text must state, file by file |
| `tests/model-surface.spec.ts` | Everything models read: tools, prompts, skills and inputs, checked against the tool schemas, the execution environment and the glossary, within a size budget per role |
| `tests/deployment.spec.ts`, `tests/environment.spec.ts`, `tests/index.spec.ts` | The plugin configuration and setup, the agent's process environment, the plugin entry |
| `tests/service-script.spec.ts` | `scripts/dsh-superagent` against fake `ps`, `tmux` and `dsh`; on Windows the same fifteen targets run `scripts/dsh-superagent-win.mjs` against real processes, one equivalent observation each: two live services, a per-profile stop marker, a plugin-shaped command that is not a service, the pid record and a second-instance refusal, two profiles stopped independently, the log directory and its twenty-file bound, the Feishu and missing-key answers, the component-error exit 2, the setup-wait exit 3, a healthy and a timed-out restart, an exclusive operation lock, an answering URL with no process, one supervisor per profile, a readiness timeout, and a pid whose identity differs from the record, which stop refuses without a signal or marker and leaves the record in place |
| `tests/windows-service.spec.ts` | The Windows operations backend on the real OS, each case in its own temporary state root against `tests/fixtures/windows-process.cjs`: the exclusive operation lock, its release when the owner dies, and the refusal of a lock name that is a hard link or a reparse point; the pid record and its identity, including two instances and a reused pid, and an alive pid whose record has lost or changed its identity, image, entry or generation, which both stop and a repeat start refuse while keeping the record, with a healthy record as the control; the supervisor's private console and Job, a target started suspended and assigned before it runs, no breakaway, survival of the starting CLI, and no service or autostart entry; readiness and the four exit codes; a graceful stop that sends `CTRL_C_EVENT` to the private console, one that times out without a forced kill or a closed Job, a console member outside the Job refused with nothing broadcast, a Job larger than one query buffer drained as a whole Job, and a main target that ends before a Job member with the supervisor still waiting; the twenty-file and ten-mebibyte log bounds, written while the target runs; and the production target refused for an installed host outside `engines`, with no engine, global install or live profile touched |
| `tests/client.spec.tsx`, `tests/navigation.spec.ts`, `tests/controls.spec.tsx` | The client plugin's registration and polling, Session navigation and route memory, the local controls, and the panel's imports, which have no cycle |
| `tests/panel-overview.spec.tsx`, `panel-source.spec.tsx`, `panel-trigger.spec.tsx`, `panel-eval.spec.tsx`, `panel-execution.spec.tsx` | Each page of the panel, against a fake management API answered by route |
| `tests/panel-settings.spec.tsx`, `panel-prompts.spec.tsx`, `panel-deployment.spec.tsx`, `panel-panel.spec.tsx` | The settings groups, drafts and history, the prompts, the Deployment page, and the panel's search, glossary and route memory |
| `tests/draft.spec.ts`, `tests/prompt-config.spec.ts`, `tests/markdown.spec.ts`, `tests/marks.spec.ts` | Draft states, merges and the save bar's line; the prompt configuration by section and the line diff; the Markdown subset and its links; the mark of every state the views classify |
| `tests/locales.spec.ts`, `tests/styles.spec.ts` | The copy in both languages, the stylesheet |
| `tests/class-docs.spec.ts` | Every class in `src` has a JSDoc block before it |
| `tests/docs.spec.ts` | Numbered documents link only to earlier ones, every local link resolves, no document has merge conflict markers, and this document's tables list every module and every test |
| `tests/windows-paths.spec.ts` | The platform path rule the configuration and documents use, and the lifecycle of a failed start: asynchronous initialization releases its route, database and lock while keeping the original error, a setup-pending start stays usable, and a fixture whose test body throws still closes SQLite, ends its own process and leaves a deletable directory |
| `tests/windows-state.spec.ts` | The Windows state boundary on the real OS, each case in its own temporary directory: the built bridge's SID and identity queries, a new state directory and database limited to the current account and SYSTEM with the WAL sidecars checked after SQLite creates them, refusal of a reparse-point state directory, a directory or hard link at the database name, an ACL that cannot be read or written, and a foreign principal; directory identity through a junction, a case spelling and a sibling; plain files against hard links and junctions; shims and the git configuration refusing a hard link or junction without touching its target; and the runtime lock inside the protected directory |
| `tests/windows-state-batch.spec.ts` | The two fixed state batches on the real OS, each case in its own temporary root: a new directory narrowed with two real readbacks and its four absent children `missing-allowed`; an already protected root left untouched; a widened root and lock directory narrowed with an independent read after; a junction refused with the four children `not-applied`; a lock that is a file, a database that is a directory and a sidecar with a second name refused; a missing root refused as `missing` and an unjudgeable entry as `failed`; a refusal kept when a root write would otherwise have cleaned it up; a read-only post batch over one, two and three real files that never writes a DACL; a post name that is missing or carries a second link; an unstartable bridge refused rather than passed; and the caller refusing a wrong count, a renamed, reordered or reindexed entry, a wrong schema version, operation or SID, a verdict that disagrees with its own entries, and a malformed, empty or over-long answer |
| `tests/windows-cli.spec.ts` | The Windows worker commands on the real OS, each case run against a real PE built from `tests/fixtures/windows-argv.cs`: the restricted resolver (a native image by its absolute path; `.cmd`, `.bat`, `.ps1`, extensionless files, directories and non-PE files refused; an explicit `node.exe` plus one `.js`/`.mjs`/`.cjs` script; no relative name, UNC share or shim-directory hit), the shim image and its private manifest, the argv array compared item by item (empty, spaces, Unicode, a quote, a trailing backslash, shell metacharacters, `%PATH%`, `!value!`, a combination, a NUL and an over-limit line), the fixed prefix of a node target, the PATH a shim passes on, atomic manifest replacement with a held file, foreign files and a running image, the checks the launcher repeats at start (a junction alias, a case spelling and a trailing separator dropped from the child `PATH` by directory identity; a widened manifest DACL, an explicit deny and an unreadable DACL refused before the target starts; a hard-link target refused with a one-link control; a foreign image and manifest pair kept and refused; a target that is this shim or another copy of the launcher, an unknown target kind and a node target that is not the explicit `node.exe` plus absolute Node script each refused before any process starts; the eight-member manifest and the generation over digest plus target configuration), the real git helper that starts the worker shim and hands it exactly `auth git-credential` plus the protocol stage for space, quote, dollar-sign and percent paths, the idempotent start of one complete generation against a real change, a held running image whose update fails with the old pair intact, its own interrupted generation recovered from the aside before the old pair is written again, a foreign temporary, another process's live-writer temporary and an unregistered same-pid temporary refused and kept, an active same-process writer's image or manifest temporary left for its owner while the second call fails closed, two successive blocked-command revisions that do not delete each other's work, and a same-pid leftover reclaimed only while it is still the file a failed attempt registered (a replaced file, edited bytes, a second link or a foreign rule refused, and the record retired after use), one dead-owner fixture lock taken over by exactly one of two real waiters with one compiler run, a live owner's re-registration kept when a late waiter's stale check is delayed past it, a real compiler refusal that publishes no artifact and no record, a first creation whose manifest name is taken back to no pair with the foreign name kept and the next attempt completing, a first creation whose own manifest readback or commit fails by the same rule, a replacement whose new image cannot be installed after the old one was moved aside, with the old image's bytes and identity back at the name, the old manifest untouched and the old shim starting its original target, the aside gone and only this attempt's held temporary left, that held temporary then cleared by the same write retried in the live process after the holder is released, the `prepareArgv` schema, and the `subprocess.env` seam the probe uses. Where the Windows fixtures cannot run, one explicit test records that these guarantees are unverified on that host instead of skipping them |
| `tests/orchestration/schema.spec.ts` | The Schema guard: the seven legal kinds and their bounds, const/enum conflicts and duplicates, unsupported keywords and unknown keys, non-finite or fractional bounds and inverted ranges, mandatory length and array bounds, `required` as a unique own-key subset, a nested `secret: true` kept, cycles, over-deep and over-large trees, accessors refused with zero getter calls and a throwing proxy trap, a shared non-cyclic sub-schema accepted, and repeatable calls that never change the input |
| `tests/orchestration/limits.spec.ts` | Exact values of all 21 default resource bounds, their runtime frozen state, and the fixed eight-check order without duplicates; these are data-envelope tests, not runtime scheduling tests |
| `tests/orchestration/match.spec.ts` | The Match guard: legal `eq`, `in`, `range` and `and` forms, empty path, `in` or `and` and illegal ranges, `or`, `not` and `regex` refused, unknown keys and illegal scalars, duplicate `in` values, cycles, and every documented bound just inside and just beyond its limit, with accessors refused without running and repeatable calls that never change the input |
| `tests/orchestration/sub-schema.spec.ts` | The restricted Schema containment: an illegal sub or sup refused, identical schemas contained, number ranges one way and not the other, integer into number but not number into integer, const or enum inclusion, a general string set not proved into a singleton `const`, boolean and null finite sets, string length intervals and code-point length, array length and items, `required` not met by an optional or missing field, an extra optional sub field still out of bounds, a sup optional field omitted, nested failure propagation, `secret` ignored, repeatable calls that never change the input, and cyclic or over-deep schemas refused without throwing |
| `tests/orchestration/compile.spec.ts` | The pure compile contract: all eight checks run in order, each check positive and negative acceptance/rejection cases, budget cap and per-axis limits, grant and freshness rejection, secret edges, reason deduplication and ordering, purity (inputs unchanged) and a deep, frozen, independent success copy without runtime-state fields. |
| `tests/orchestration/compile-hardening.spec.ts` | Adversarial S1-08 compile-guard hardening tests: unreferenced output-channel non-denial, dangling edges and ports, complete node-component port mirror, `maxFanOut`, required input producers, activation/sourceBinding/retry/polling bounds, network binding purpose/maxDepth/dedupKey, baseline matching, duplicate `classificationIds`, root id/version and match bounds, and cyclic input safety. |
| `tests/orchestration/envelope.spec.ts` | Mechanical envelope guard, five-kind provenance separation, unauthorized/expired/stale/duplicate/oversized/secret/cyclic rejections, honest `unsupported` capability checks, and three-state receipt separation. |
| `tests/orchestration/workspace.spec.ts` | Functional Global Workspace end-to-end closed loop: intent submission, deterministic candidate competition, classification-filtered minimal projection broadcast, three-state receipt correlation, result re-integration, conflict preservation, non-upgrading attention counts, busy backpressure, generation invalidation, and clean disposal. |
| `tests/orchestration/media-edge.spec.ts` | Explicit bounded media edge tests covering stale-generation drop, busy and drop-oldest-realtime overflow policies, barge-in flush with three-state drain receipts, and zero-leak disposal. |
| `tests/orchestration/reducer.spec.ts` | Deterministic DAG reducer tests covering Kahn dispatch, `waiting-external` slot release and token verification, CAS cancellation with separated `receive`/`control-applied`/`quiescent` receipts, and stale-generation completion rejection. |
| `tests/orchestration/assembler.spec.ts` | Problem-agnostic dynamic assembler tests covering dual-goal topology selection, frozen snapshot replay determinism, eight-check compile gating, and ungranted/missing capability refusal. |
| `tests/orchestration/host-service.spec.ts` | Real Cordis `Context` integration tests for `AmadeusOrchestrationService`: plugin registration, dual-goal dynamic execution (`red: 2, blue: 1` and `red, blue`), automatic Cordis fiber disposal cleanup, and honest `unsupported` when `ctx.llm` is absent. |
| `tests/orchestration/full-duplex-topology.spec.ts` | End-to-end integration tests mounting modular external DSH bundles from `<AMADEUS_STUDIO_ROOT>` onto a real Cordis `Context`: manifest and `- insert:` patch compliance, unmodified-core dual-domain assembly, concurrent echo-gated barge-in with three-state receipts and late old-generation audio drop, avatar lip-sync reset, privacy-filtered speech prompts, inference-only vision isolation, parallel non-starving background work, Amadeus Live Studio HTTP/SSE bridge + stale-generation TTS 409 guard, and clean disposal. |
| `tests/orchestration/dsh-work-bridge.spec.ts` | Cross-session DSH work bridge tests covering shared facts, live session probing, 1B checkpoint lifecycle, and audience-scoped workspace rendering. |
| `tests/orchestration/live-workspace-topology.spec.ts` | Live workspace dynamic topology tests verifying catalog synthesis, CAS amendment, template save/instantiate, and mechanical safety gating. |
| `tests/orchestration/self-pipeline-and-steering.spec.ts` | Situational self-reconfiguring pipeline tests verifying parallel frame branches, priority control frames, and spoken session steering. |
| `tests/orchestration/m1-g1-control-plane-and-ports.spec.ts` | M1-G1 adversarial tests covering K7 three-port `policyModulation` / `unsupported`, `secret: true` compile guard, side-channel `ControlPlanePlanner` four-way dispatch, real in-flight drain receipts, regex-free safety gate, single core factory, and external audience isolation. |
| `tests/orchestration/m1-g2-k4-duplex-and-deglue.spec.ts` | M1-G2 adversarial tests proving `/api/chat/stream` executes on compiled K4 topology + Reducer, `ControlPlanePlanner` hot-amend alters live paths, `amadeus-speech-composer` strips Markdown and honors `policyModulation`, real ASR/TTS live in modular stage bundles, legacy `amadeus-voice-duplex` is retired, and `AbortSignal` / dispose drains cleanly. |
| `tests/orchestration/m1-g3-turn-duplex-manager.spec.ts` | M1-G3 adversarial tests proving exact played-prefix + `[被打断]` interruption writeback, listener backchannel Soft-Duck restore without cancelling TTS, semantic endpointing, deduplicated spoken fillers, gated multi-source proactive chat, and Studio/client playback reporting. |
| `tests/orchestration/m1-g4-bounded-sensory-streams.spec.ts` | M1-G4 adversarial tests proving bounded video-call and screen-observation streams isolate raw bytes on private `MediaEdge`s, submit `inference` + `confidence` summaries, throttle/dedup, feed M1-G3 proactive gates, emit three-state drain receipts, honestly return `unsupported` without capturers, and wire Studio `/api/sensory/*` endpoints. |
| `tests/orchestration/m1.5-g1-persistence-and-handles.spec.ts` | M1.5-G1 adversarial tests proving versioned JSONL chat history persistence & restart restoration with mechanical secret redaction, `registerRuntimeHandle` monotonic ownership tokens & metrics, safe `acquireEdge` overlap, `amadeus-avatar-vision` core-reload generation recovery, 10x reload zero-leak stress + unified `avatar_action` delivery, serialized `amadeus-live-studio` webServer registration, and `client.js` `lipTimer` teardown cleanup. |
| `tests/orchestration/m1.5-g2-workspace-and-approval.spec.ts` | M1.5-G2 adversarial tests proving reactive Cordis `ctx.inject` service discovery in `dsh-work-bridge`, `/api/chat/stream` `selectedWorkspaceId` + `evaluateControlPlane()` + redacted DSH workspace projection into `amadeus-cognition`, `tools/pre-execute` fail-closed `waiting-approval` interception + host `ctx.approval` bridge + single-use CAS Grant Ledger, stale-approval rejection, and honest `unsupported` fallback. |
| `tests/orchestration/m1.5-g3-settings-and-config.spec.ts` | M1.5-G3 adversarial tests proving complete `amadeus-live-studio` DSH client UI inject declarations, `settings.section` (thunk label) + `plugins.bundle.config` registration without `!form` stall, Standard Schema v1 Host `Config`, `ctx.configEditor.edit()` persistence + honest fallback, runtime propagation via `modulateComponentPolicy()` to cognition/turn-manager/sensory-stream/stage-vad, model-select init race protection, and physical credential isolation. |
| `tests/orchestration/m1.5-g4-streaming-duplex.spec.ts` | M1.5-G4 adversarial tests proving continuous 16kHz PCM streaming over WebSocket (`/amadeus-studio/ws/audio-stream` via `webServer.registerUpgrade`) & chunked HTTP fallback with generation fence, `maxQueue=32` backpressure, sliding-window partial/committed ASR stabilizer (zero `initial_prompt`), K7-modulated 3-state streaming turn arbitration (`continue-overlap` / `stop-yield` / `interrupt-steer`), chunked `/api/tts/stream` with honest `streaming` vs `buffered-prefetch` delivery headers, and dual-mode (`preemptive` vs `fifo-overlap`) client playback queue. |
| `tests/orchestration/m1.5-g5-native-ui-and-integration.spec.ts` | M1.5-G5 adversarial tests proving zero-iframe, zero-placeholder, zero-Emoji native React UI across `main` (`f-studio`), `ctx.sidebarRightTabs` (`f-sidebar`), and `shell.overlay` (`f-ambient` capsule), 24x24/1.5px linear SVG icons, `--dsw-alias-*` theme & `prefers-reduced-motion` tokens, native DSH timeline/permission/settings integration, singleton zero-leak Live2D controller, Plan B 12-bundle Desktop profile alignment, and synced core bundle + Windows bridge verification. |
| `tests/orchestration/m1.5r-r1-tools-sessions-avatar.spec.ts` | M1.5-R1 regression tests proving `@deepseek-ai/dsh-tools` Cordis waterfall `(exec, next) => PreToolDecision` (`kind`) compliance without hijacking unrelated DSH sessions, SuperAgent-aligned `resolveAgent` cold session continuation + foreground `/api/chat/stream` real session create/continue/read execution, and universal Unicode/Chinese `[exp:...][mot:...]` stripping + `红莉栖.model3.json` alias mapping. |
| `tests/orchestration/m1.5r-r2-voice-moss-proactive-vision.spec.ts` | M1.5-R2 regression tests proving MossLand ASR provider & sliding-window stabilizer integration with memory-only credential isolation, full-duplex desktop WS/HTTP fallback + muted mic + ASR commit turn trigger, event-driven proactive vocal speech with concurrent aggregation & DND/user-speaking deferral, and real Windows screen-observe + camera/clipboard vision with private `edge.sensory.screen-raw` isolation and R-1 three-state drain. |
| `tests/orchestration/m1.5r-r3-permissions-approval-timeline.spec.ts` | M1.5-R3 regression tests proving direct DSH `@deepseek-ai/dsh-permission-presets` & `@deepseek-ai/dsh-user-approval` reuse, deterministic cross-session permission intersection & launch-time snapshot, non-blocking above-chat approval bar, persistent workspace settings (`defaultWorkspaceId` / `allowedWorkspaceIds`), and reactive `@deepseek-ai/dsh-timeline` `SnapshotStore` + auto-layout `#ribbon` UI. |
| `tests/orchestration/m1.5r-r4-streaming-pet-vision-singleplugin.spec.ts` | M1.5-R4 regression tests proving first-clause fast-path streaming timestamps, semantic 3-way concurrency arbitration (`continue-and-feed` / `yield-after-clause` / `barge-in-interrupt`), continuous video call with mechanical image budget cap & zero fabricated user turns, zero `[主动汇报:...]` leakage + model-driven semantic proactive decisions, atmospheric glow & Path B Desk-Pet token gate, and unified single `@local/amadeus` DSH plugin consolidation. |
| `tests/orchestration/m1.5r-r4-asr-tags-dualtrack-lang.spec.ts` | M1.5-R4 polish regression tests proving streaming ASR audio cursor advance + overlap/fuzzy deduplication + overwrite-only `interimText`, bare `[smile1][smile1]` / `【think1】` Live2D bracket interception & deduplication, TTS `speechLanguage` + per-language voice ID slot routing, and independent `subtitleLanguage` & `speechLanguage` persistence + single-pass dual-track streaming with zero delimiter leakage. |
| `tests/orchestration/m1.5r-r4-five-real-fixes.spec.ts` | M1.5-R4 live-desktop 5-fix regression tests proving `danger-full-access` propagation to new automated DSH sessions with zero approvals/checkpoints, true transparent resizable Desk-Pet with all-SVG controls + bidirectional `chat_sync` + single-audio arbitration, persistent camera/screen vision across turns/barge-in, isolated screen vs camera buffers + configurable `contextMaxImages`/`contextImagesUnlimited`, and DSH built-in `ctx.speechToText` default ASR adapter. |
| `tests/orchestration/m1.5r6-ahi-async-react-memory-vision.spec.ts` | M1.5-R6 AHI cognitive symbiont & SuperAgent Async ReAct tests proving cross-restart tiered long-context chat ledger + Workspace focus restoration, persistent Global Knowledge Index (User Model provenance, Workspace/Session Atlas pointers, read-only Proactive Explorer, zero secret leakage), multi-step Async ReAct + Stored Work + 3x backoff retry + deterministic Watchdog + restart recovery guardrail, and continuous proactive vision/screen sensing with change detection, semantic proactive decisions, and image budget logs. |
| `tests/orchestration/m1.5r6-refactor-and-r5-fixes.spec.ts` | M1.5-R6 refactor & M1.5-R5 live-UX tests proving Act-Before-Claim receipt-grounded speech, unified event-driven cognitive freedom (`every-step` vs `final-only` contrast), deep multi-dir workspace & session LLM User Model synthesis with Watchdog auto-trigger, Live2D native fidelity (zero injected overrides), 2-3 row task bar + collapsible right timeline drawer, TTS->ASR self-echo guard + 500ms pre-roll resampling, DWM transparent interactive Desk-Pet, top-bar `#bTts` unified speaker toggle, and strict `subtitleText`/`speechText` barge-in isolation. |
| `tests/orchestration/m2-session-control-epistemic-mic.spec.ts` | M2 session control, unified epistemic ladder, full session observation & mic/stream fix tests covering completed task `readAt` dismissal, intra-plan session reuse & `archive_session`, fine-grained model/mode/MCP/compaction/command/skill/file-ref control, single-use stream `flush` + echo dedup, Tier 0/1/2 epistemic metadata & `epistemic_drill_down`, paginated foldable `observeSessionFull`, and mic diagnostics/deadlock recovery. |
| `tests/orchestration/m2-realtime-session-watch-proactive.spec.ts` | 014 Real-time fine-grained DSH session content stream, open persistent SessionWatchPolicy, realtime-watch 45s cooldown bypass & dynamic A/B proactive speech cognitive evaluator. |
| `tests/orchestration/m15-closure-zombies-cancel-sensory-fonts.spec.ts` | 015 M1.5 closure tests covering ReAct single-card aggregation & zombie sweep, direct mechanical cancel_goal_and_sessions with zero new sessions, race-free camera/screen/mic stop-drain quiescence, and DSH general font CSS variable alignment. |
| `tests/orchestration/m2-arch-purify-audio-funasr-fps-zhperm-pet.spec.ts` | 016 Architecture purification (unified single-plugin subpath components & embedded clean core), leased AudioArbitrator & tts-pipeline telemetry, Fun-ASR-Nano-2512 CUDA integration, adjustable cameraFps/screenFps with K7 hot-modulation, pure-Chinese permission bar, and host-level transparent Desk-Pet. |
| `tests/orchestration/m2-6items-pet-speech-turn-ephemeral.spec.ts` | M2 6-item upgrade tests covering Win32 UI-thread Desk-Pet drag/resize & Live2D ticker lip-sync/gaze, unified SpeechOutputPipeline with idempotent dedup lock, physical parallel ASR/TTS + 4-decision TurnArbitrator, and DSH-aligned subagent model pool routing + ephemeral session auto-archive. |
| `tests/orchestration/m2-g0-long-session-approval-deadlock.spec.ts` | 017 M2-G0 long-session approval & chat deadlock eradication tests covering real DSH `permissionPresets.set(session, name)` propagation + zero popups after task pruning/error-streak, real DSH `'allowed-once'` approval outcome + `exec.signal` forwarding + turn/end & cancel drain + stale checkpoint eviction, and post-approval non-blocking chat + upfront `chatLedger` persistence + `res.on('close')` + `client.js` idempotent dismissal. |
| `tests/orchestration/m2-g1-amadeus-node-and-dsh-native.spec.ts` | 018 M2-G1 `AmadeusNode` 4-port contract, 6 preset standard channels, single-source glue decomposition (`speech-sanitizer`, `echo-guard`, `visual-buffer`, `speaker-node`), native `amadeus-worker` AgentPreset + `DshSessionNode`, and unified `viewport-window` long-document read-aloud with mid-read barge-in Q&A & exact cursor resume. |
| `tests/orchestration/m2-g2-proprioception-anti-noise-spatiotemporal.spec.ts` | 019 M2-G2 vocal proprioception played-cursor writeback, 3-layer anti-noise defense (AEC/echo + near-field confidence/SNR + TurnArbitrator `ignore-noise`), and MOSS-VL variable-FPS spatiotemporal salience gating & async main-brain wakeup. |
| `tests/orchestration/m2-g3-heterogeneous-routing-and-focus-ui.spec.ts` | 020 M2-G3 non-session 2-tier DSH-aligned governance, MCP/daily-feed & persistent K7-tunable interactive strategy `AmadeusNode`s, high-freedom model-pool autonomous routing, and DSH native right-sidebar Focus Viewport + timeline UI consolidation. |
| `tests/orchestration/m2-g3-sidebar-and-mossvl-vision.spec.ts` | 020 M2-G3 reinforcement tests verifying official top-level DSH `sidebarRightTabs` + `guide` + aligned Stage 1/2 key registration, `8x6` local block motion diff, adaptive dual-quality (`fast` 512px / `high` 1280px) private frame storage, MOSS-VL `<|silence|>` + rising-edge watch triggering + drop-old-keep-latest single-in-flight, and timestamped Visual Episodic Memory recall. |
| `tests/orchestration/m2-closure-group-a.spec.ts` | 021 M2 Closure Group A adversarial tests verifying unified 5 speech primitives & open visual watch, zero double-play (`playedSpeechItemIds` + `DUPLICATE_SUPPRESSED` + 204 no-fallback), session fault isolation + official DSH `user-questions/request` multiple-choice takeover, independent WorkSession governance & peripheral exclusion, and multi-instance background window vision + Fast/Steady dual-tier self-built pipelines. |
| `tests/orchestration/m2-closure-group-b.spec.ts` | 021 M2 Closure Group B tests verifying `amadeus-architecture` Skill progressive disclosure & `ctx.skills` registration, modality-agnostic R-2 GlobalWorkspace state-diff competition & physical peripheral direct-emit removal, generic `ctx.amadeus` main-brain orchestration & auto-projection, and lightweight native SVG+HTML ComfyUI node topology canvas + DSH right-sidebar integration. |
| `tests/orchestration/asr-anti-hallucination.spec.ts` | Physical ASR anti-hallucination guard tests verifying `fun-asr-nano-worker.py` 20ms frame-level silence/click-spike filtering & leading/trailing silence trim, duration-bounded dynamic `max_new_tokens`, EOS + speech-rate hallucination interception, `asr-engine.js` streaming stabilizer speech-rate backstop, and `studio-bridge.js` HTTP/WS (including `flush`) `anti-noise-pipeline` & self-TTS echo wiring. |
| `tests/orchestration/tts-speaker-resilience.spec.ts` | Phase R-1.5 TTS/Speaker resilience tests verifying `seenSynthKeys` lock release on failed/0-byte `/api/tts/stream` so `/api/tts` fallback succeeds, preserved 204 zero double-play after successful synthesis, pure-Node HTTP CONNECT proxy fallback in `tts-engine.js`, and synced `client.js` per-clause `speechItemId` & `triggerSource` forwarding. |
| `tests/orchestration/m3-m1-native-router-event-pipeline-watchdog.spec.ts` | Milestone 1 tests (`M1-T1`–`M1-T5`) verifying monotonic `seq` `EventPipeline` replay/`cursor-gap` + `studio-bridge` `requestTimeout=0`/heartbeat + thin `client.js` `lastEventSeq`/`visibilitychange` resume, `RuntimeWatchdog` bounded self-heal & `GlobalWorkspace` health projection, `NativeRouterAgent` pure `setup()` + 4-primitive `inject`/`followup`/`steer`/`cancel` + `agent/assistant-stream` zero-double-play clause streaming, and restart persistence + half-open socket recovery. |
| `tests/orchestration/m3-m1.1-duplex-proactive-segmented-speech.spec.ts` | Milestone 1.1 tests (`M11-T1`–`M11-T5`) verifying `triggerBargeInNow` full-duplex recovery & generation sync, default-yield arbitration + simultaneous-overlap `append-stream` + backchannel exemption, race-free `nativeRouter.followup` with legal `MessageSource` & zero double `chatLedger` write, automatic multi-step `\n\n` segmentation & `step_boundary`, and 3-state `decideSpeechDelivery` + Adapt-Before-Deferred-Speak with TTL/user-turn expiry. |
| `tests/orchestration/m3-m1.2-stability-dsh030.spec.ts` | Milestone 1.2 tests (`M12-T1`–`M12-T6`) verifying DSH `0.3.0-rc.1` `amadeus-router-main` `cwd` + `attachSession` & legacy cwd-less header rotation, `allowedWorkspaceIds` mechanical fence, zero dual-channel `activeRouterTurn` serialization + hot visual threshold/patrol params, zero per-frame `inject` spam + `<|silence|>` + `proactiveRestraint`, relaxed short-phrase echo guard + persistent `GlobalWorkspace` `duplexStreamMode` (`simultaneous-overlap` vs normal default-yield), and Japanese language hard-lock + single-track drift auto-correction. |
| `tests/orchestration/m3-m1.3-avatar-nativeio-watch-split-speech.spec.ts` | Milestone 1.3 tests (`M13-T1`–`M13-T5`) verifying Japanese pre-translation non-lexical guard & meta-reply rejection, resilient `NATIVE_IO` broken-pipe rebuild & zero `nativeRouter` timer/listener handle leaks, Live2D `avatar_control` tool + inline tag streaming, persisted `standingIntentions` boot re-hydration + first-person workspace ownership + high-priority watch proactive speech, and multi-step independent `step_commit` / `chatLedger` messages without mechanically skipping intermediate natural voice. |
| `tests/orchestration/m3-m1.4-latency-lang-durable-execution.spec.ts` | Milestone 1.4 tests (`M14-T1`–`M14-T4`) verifying low-latency `nativeRouter` hot path (zero blocking awaits + Extra Human Slot preemption + first-clause fast-path + `[Amadeus][latency]` telemetry), restart first-turn anti-historical-foreign-language-inertia lock & `zh` TTS slot safety, durable work/watch/Outbox persistence & oldest-first boot reconciliation, and `blocked`/`failed` hold preservation without tool locks plus quiet intermediate attention budget. |
| `tests/orchestration/m3-m1.5-session-recovery-and-clean-auto-lang.spec.ts` | Milestone 1.5 tests (`M15-T1`–`M15-T4`) verifying contamination-free `auto` mode (zero artificial language lock or forced translation, high-order persona prompt placement, preserved explicit language lock), Tier 1 transient reconnect/resume with `RetryHealth` clearing & user-cancel immunity, Tier 2 R-5 authorized-model-pool failover, and Tier 3 atomic durable fallback without tool locks. |
| `tests/orchestration/m2-g1-preset-and-self-organizing-topology.spec.ts` | Milestone 2 Group 1 tests (`M2G1-T1`–`M2G1-T9`) verifying Way-A `amadeus-router` preset declaration in `cordis.patch.yml` (zero `leakedServices` + shell-scoped 5s foreground guardrail), cross-domain self-organizing dynamic topology (`topology_list_components`/`topology_submit`/`topology_amend`/`topology_stop`) with Acceptance A zero task names, 2-tier DSH permission gate + R-5 anti-self-approval/risk-floor enforcement in all tiers, non-blocking parallel `waiting`/`blocked` slot release + `WorkspaceFrame` `basedOnFrameRevision` conflict guard, tutorial-style `AMADEUS-PIPELINE-PLAYBOOK.md` single-layer Skill mount, and `existingLive.ctx` idempotent attachment. |
| `tests/orchestration/m2-g1-consolidation-and-multimodal-handles.spec.ts` | Milestone 2 Group 1 consolidation & multimodal handle tests (`G1C-T1`–`G1C-T11`) verifying external/native DSH session real-time speech unification + terminal XML/JSON scrubbing & dedup, live mid-turn `steer()` without 60s deadlock, cross-chunk `<|silence|>`/`[silence]` zero-leak sanitization, 429 fast sticky cross-provider failover & native `agent/error` failover, legacy preset auto-migration + live `selfPipeline.mountedTopology` execution, lightweight GlobalWorkspace `ArtifactHandle` protocol with active frontier `inputModalities` negotiation, vision `targetBinding` window/region controls, restored `proactiveRestraint='active'` conversation, execution continuity fact pulse, organic Live2D without hard expression reset, and strict Cordis Proxy `.get(name)`-first service resolution (`readCtxService`). |
| `tests/orchestration/m2-g1-blockers-and-r1-r4-hardening.spec.ts` | Milestone 2 Group 1 real-device blockers & VS Code Debug deterministic R-1/R-4 hardening tests (`B1`–`B7`) verifying pure handle-only `amadeus-router` context injection + on-demand `workspace_read_artifact` modality/`contextMaxImages` negotiation, R-5 anti-archive router protection + archived/paused/evicted pre-dispatch unarchive/smooth rotation + message replay, router-self `ask_user_question`/`approval/request` UI & Workspace surfacing + 4-source `execution-continuity-pulse` (`durableWorkSummary.openWorks`), topology stop `callback-settled` convergence + real `quiescent`, honest `dsh-work-bridge` cancel rejection/unsupported receipts, honest async `dsh-native-node` `cancelAndDrain` drain convergence, and ascending bounded-batch fallback polling + `cursor-gap` reporting. |
| `tests/orchestration/m2-g1-topology-core-and-blockers.spec.ts` | Core architectural consolidation tests (`TC-1`–`TC-5`) verifying first-class `PlanIR` `topology_submit`/`topology_amend` bypassing regex synthesis through 8-check `compile.ts`, multi-instance heterogeneous `cap.dsh.session-node` & `cap.cognition.llm-step` execution with edge `ArtifactHandle` handoff and K4 foreground `bargeIn` interrupt isolation, default foreground duplex topology (`topo.foreground.duplex`) composition + live CAS hot-amend + full component port exposure in `/api/state`, durable outbox dead-letter circuit-breaker (`attempts>=3`) + 0ms human queue preemption + unified live streaming proactive speech, non-stealth-archiving `worker_dispatch` (`ephemeral:false`) + explicit `session_archive`/`session_unarchive` + full model metadata (`contextWindow`/`reasoningEfforts`) + R-5 authorized model pool enforcement + Act-Before-Claim `worker_observe`, and pause-point subtraction (`onRouterPauseTimeout` removed) + R-5 guarded `resolve_approval`. |
| `tests/orchestration/m2-g1-final-closure-control-plane.spec.ts` | M2-G1 Final Closure tests (`T1`–`T5`) verifying host-resident dynamic `cli-json` component hot-registration/persistence/R-5 secret guard + multi-instance `topology_invoke` + `quiescent` unregister drain, concurrent multi-instance `cap.cognition.language` `trustDomain` privacy cropping & `basedOnFrameRevision` write-back, open real-time cross-session `inject`/`steer`/`followup` hooks + `join:all` + bounded `loopBack` (`maxRounds<=5` mechanical enforcement), 3-class persistent `SessionBindingRegistry` hibernate/wake + full `mountedTopologies[]` projection in `/api/state` + partial CAS `topology_amend` & R-5 foreground protection, and `dsh-doc`-style compilable JSON templates + cross-session root `amadeus-skills-filesystem` mount in `cordis.patch.yml`. |
| `tests/orchestration/m2-g1-p0-handles-slim-router-skill.spec.ts` | M2-G1 P0 real-device regression tests (`P0-1`–`P0-3`) verifying channel-bucketed `ArtifactHandleStore` (40 camera frames never evicting screen/upload, `WorkspaceFrame <= 16KB`, `latest:screen`/`latest:camera` aliases & ring-buffer fallback), slimmed `preset-amadeus-router` (dropping heavy coding/shell/fs/web/workflow-ptc plugins, stripping `computer-use:dsh-cua` via `system-prompt/assemble`, and elevating `amadeus/persona-and-rules` to `order: 9995`), and explicit `agentPresets.mount(agentCtx, 'amadeus-router')` in `native-router-agent.ts` async `setup()` so `dsh-tool-skill` & `amadeus-architecture` are visible across router and worker sessions with zero `leakedServices`. |
| `tests/orchestration/m2-g1-p0-live-effectiveness.spec.ts` | M2-G1 P0 live-effectiveness tests (`LE-1`–`LE-4`) verifying forced clean rotation when `existingLive` carries polluted coding tools (`pwsh`/`write`/`subagent`) or `mountPresetOnAgentCtx` throws (exposing live diagnostics `presetMountError`/`activeToolCount`/`pollutedToolsDetected`/`lastRotationReason`/`strippedCuaPrompt`/`systemSectionNames`), root-level `dsh-system-prompt` `scopeTarget` CUA stripping ONLY for `amadeus-router` while preserving worker CUA, full allowed-workspace `session_list` discovery beyond 30+ ordinary sessions + title-based `worker_steer`/`worker_observe` routing without title clobbering, and archived/router-turn/stale/exhausted continuity pulse auto-cleanup restoring healthy `watchdogHealth`. |
| `tests/orchestration/m2-stage12-unified-topology-concurrency-mirror.spec.ts` | DSH 0.3.0-rc.2 Stage 1 + Stage 2 structural unification tests (`S12-T1`–`S12-T7`) verifying scoped `tools.restrict({ allow })` main-brain slimming (`activeToolCount <= 28`), unified live `topo.foreground.duplex` execution (`runsCount >= 1`, edge `handoffCount >= 1`, R-1 receipts, zero zombie `amadeus-k4-foreground`, canonical 3-category catalog deduplication), multi-instance concurrency & parallel `Language` turn without serial lock or worker cancellation, hot-path voice semantic arbitration (`interrupt-foreground`/`steer`/multi-step), multi-instance `DshSessionNode` dynamic topologies + handle-only media, non-hijacking parallel `ask_user_question`/`approval/request` pause-point mirror, and `client.js` bounded chatbox CSS + runtime XSS-safe Markdown + interactive `#questionBar` + strict `CLIENT_PARITY=True`. |
| `tests/orchestration/m2-g1-micro-closure.spec.ts` | M2-G1 final micro-closure tests (`MC-T1`–`MC-T4`) verifying mechanical `router-guard` hard-blocking of `cua_run_code`/`cua`/`mcp__*`/`guizang_*`/`remotion_*` on `amadeus-router` while leaving `standard`/`amadeus-worker` untouched, non-recoverable `whenIdle` timeout handling without blind `[断点续跑]` loops, `dsh-native-router-tab` `onStepCommit + onEnd` single-write/single-broadcast deduplication & single-mouth ordinary chat, and 3-layer closed-loop self-assembly paradigms in `amadeus-architecture` Skill + strict `CLIENT_PARITY=True`. |
| `tests/orchestration/m2-g2-expiry-and-429-fallback.spec.ts` | M2-G2 pre-hotfix tests (`EXP-T1`, `F429-T1`–`F429-T3`) verifying 7-day `maxNetworkMs` default & auto-renewal across `+2 hours` fake clock (eradicating the 1-hour expiry bomb) and policy-free fallback 429 defense (explicit model/strategy preservation, synchronous parallel worker cross-provider spreading, and exact 1x same-model retry before immediate cross-provider failover). |
| `tests/orchestration/m2-g2-display-sidebar-and-input.spec.ts` | M2-G2 core tests (`G2-T1`–`G2-T4`) verifying `DisplayProjectionKernel` (`amadeus-display` output-channel, multi-tab CUA security-monitor auto-carousel, manual pin & approval/question/error alert preemption/auto-resume, completion report filter/archive, R-1 receipts), Studio HTTP `/api/display/*` & workspace-fenced `/api/dsh/references`, top-level 5-tab `DshSidebarRightAdapter` registration + real React render of all 3 views + real React `AmadeusErrorBoundary` isolation & retry, and DSH `0.3.0-rc.2` native input drag/drop (`application/x-dsh-session`, `application/x-dsh-file`, `dsh-resource:`), `@`/`/` triggers, Quote, and strict `CLIENT_PARITY=true`. |
| `tests/orchestration/m2-g2-playbook-gwt-planb-7bugs.spec.ts` | M2-G2 architectural correction & hardening tests (`PB-T1`, `PB-T2`, `GWT-T1`, `BUG-T1`, `BUG-T2`, `PLANB-T1`) verifying Playbook §1.4 5-item component contract, wiring composition (`secret:true` reject, `join:all`, local CAS partial `topology_amend` `drainedNodeIds`/`untouchedNodeIds` & atomic rollback, R-5 foreground protection), GlobalWorkspace GWT Spotlight Shift hysteresis/preemption + Self-Driven Goal Discovery (`routerDirective` + `languageCandidate` + stale `basedOnFrameRevision` guard) + 4-role router-guard, all 7 DS audit P1/P2 fixes (deferred user-busy outbox, retryable background `whenIdle` timeout, foreground 60s late-stream settlement + `requestId`, Watchdog deferred quota preservation, cross-`trustDomain` denial without ring-buffer bypass, `callId+argsDigest` single-use approval binding, corrupt JSON `.corrupt.<ts>` backup + overwrite lock + Windows `.bak` atomic persistence & auto-recovery), and Plan B native slot mirroring (`SessionProvider` + `sessions.retain` lifecycle, honest degraded fallback labeling, `AmadeusErrorBoundary` crash isolation, and GW Spotlight dynamic session switching). |
| `tests/orchestration/m2-fix-brain-body-core.spec.ts` | M2-Fix brain-body core hard red-line tests (`BB-T1`–`BB-T4`) verifying zero `{kind:'user'}` forged reports & zero `[GW 发言候选 · 持久汇报]` prefix leaks + single-layer non-nested `纠偏续接:` with structured `attemptCount`, mechanical `worker_observe` anti-polling (`unchanged:true`/`pollingBlocked:true`) + host 0-token folded Worker digest push into GW + GW spotlight on-demand drill-down, physical isolation of GW internal spotlight/self-driven/router decisions from external channels (`guardExternalChannelOutbound` / TH `ChannelOut`), and session-less MOSS-VL temporal `MediaEdge`/`sensory-vision` (`observedAt` + `deltaMs`, local static-frame digestion without GW growth, handle drill-down) + replaceable protocol sub-pipeline declaration for full-duplex turn management. |
| `tests/orchestration/m2-g3-brain-body-mvp.spec.ts` | Brain-Body Minimal Runnable Loop MVP tests (`MVP-1`–`MVP-6`) verifying all four tiers of `TemporalFoldedPacket` (intra-component / component↔GW / component↔component / pipeline↔pipeline) with <=16KB GW frame + on-demand drill-down + cross-`trustDomain` privacy stripping, decoupled 0-tool 1-step streaming `Talker` vs background Async `Router` (`worker_dispatch` completion flowing back via GW into the same `Talker`), unified unprompted proactive speech (`trigger: 'gw-spotlight'`) with zero forged `{kind:'user'}` or external leaks, visual Hot Media Slot direct `{type:'image', attachment}` injection (0 `workspace_read_artifact` calls, old turns evicted, authorized vision model auto-selection & honest text degradation) + cold-handle `render()` image block output, M2-G3 minimal continuous & System 2 (`cap.cognition.deep-thinker`) Stage 1→2 self-driven loop with `basedOnFrameRevision` guard, lineage caps, `waiting-external` 0-slot, restart cursor reconciliation, and model/human `topology_stop` `quiescent` receipts, plus `studio-bridge.js` line subtraction & guardrails. |
| `tests/orchestration/m2-g3-live-gw-talker-temporal-channel.spec.ts` | Brain-Body live interactive hardening tests (`FIX-1`–`FIX-4`, `FIX-2B`) verifying isolated `temporalBuckets` (30 vision frames never evict `channel:*`), legacy `publishSharedWorkspaceFact`/`submitSituationItem` auto-bridging into buckets, `GW.queryAndExpandWorkspaceContext` active handle drill-down & `/api/state.workspaceProjection`, Talker live pipeline retrieval without clobbering spotlight, dynamic real-time monotonic clock with auto-computed non-zero `deltaMs` (`+3500ms`/`+12000ms`) & human-readable `距今` age annotations, real external channel closed-loop (`ChannelIn -> processing -> cap.cognition.language(UnifiedTalker) -> ChannelOut`) with `trustDomain` scrubbing & zero foreground TTS hijack, and zero `<|silence|>` / `silence|>` residue in `chatLedger`. |
| `tests/orchestration/m2-stage-a-single-subject-and-expression.spec.ts` | M2 Stage A (M2-Fix · D1–D4) behavioral & circuit-breaker suite (`SA-1`–`SA-7`) proving circuit-breaker GW refusal & Language refusal (zero legacy bypass), three-way `DataPurpose` mechanical isolation (`internal-record` / `RECORD #...` -> 0 sends / 0 bubbles / 0 TTS), physical abolition of in-band `<|silence|>` control primitive & 1-char streaming zero `silence|>`/`ence|>` leakage, `SpeechIntent` `ack-only` zero unverified claims + 40-frame bucket isolation & active drill-down, true monotonic `deltaMs` (`deltaBaseline`) + dynamic readable local clock + R-3 provenance split (`fact` vs `inference`), and honest `deferred` + zero `worker_observe` polling + end-to-end `getCausalChain` evidence chain. |
| `tests/orchestration/m2-stage-b-resident-controlled-network.spec.ts` | M2 Stage B (M2-G3 · Resident, Controlled & Self-Organizing Activity Network) behavioral suite (`SB-1`–`SB-8`) closing Stage A live tails (Router internal monologue GW archival, monotonic session rotation without `-v2-v2` stacking, ledger `correlationId`/`causationId`) and proving five independent lifecycles + `grantExpiresAt` ceiling, compile-time & runtime `GW` bidirectional control reachability guard (D2), partial CAS hot-amend & real emergency stop `quiescent`, three-track concurrent coexistence, bounded System 2 premise re-validation + `Active Drill-Down`, anti-perpetual-motion self-driven discovery + host restart Goal/cursor reconciliation, and single `ProviderTrafficShaper` anti-429 authorized failover. |
| `tests/orchestration/m2-stage-c0-authority-and-retirement.spec.ts` | M2 Stage C Phase C0 behavioral & decommission suite (`C0-1`–`C0-10`) verifying Decide/Generate/Commit separation (Language refuses without pre-adopted GW `SpeechIntent`), 5 separated control semantics (`mute`/`pause`/`steer`/`stop`/`resume`), permanent Router exit from direct user text & `archiveOnlyToGw` retirement, `GW`/`Language` circuit-breakers, removal of silent `workspaceRelations` default backdoor + dedicated one-shot legacy topology & Router session binding migration, `language-composed` vs delivery/playback lifecycle separation, mechanical `DataPurpose` & real monotonic `deltaMs`, same-Run upstream failure propagation + separated topology projection, and multi-channel concurrent causal attribution + honest latency telemetry. |
| `tests/orchestration/m2-stage-c1-external-events-and-authorized-exec.spec.ts` | M2 Stage C Phase C1 behavioral suite (`Scenarios A–F`) verifying `MessageEnvelope<ExternalObservation>` reuse, three-identity separation (`sourceEventId`/`messageId`/`idempotencyKey`), cursor advancement strictly after GW admission, out-of-order protection & four deadlines, 5-layer mechanical authorization with host-derived principal tiers & noise anti-harassment rejection vs in-scope `waiting-approval`, 8-state `ExternalDispatch` & `unknown` reconciliation with zero blind restart replay, official MCP `ConnectorChannelAdapter`, and persisted Stage D `GroundedTraceAnchor` credit-assignment facts. |
| `tests/orchestration/m2-stage-c2-self-assembly-and-decommission.spec.ts` | M2 Stage C Phase C2 suite (`C2-1`–`C2-5`) verifying cross-2-domain continuous self-assembly (`DOMAIN_HITS=0`), 7-section minimal Playbook with byte-identical Skill sync (`PLAYBOOK_SYNC_PARITY=True`), host-resident survival across preview/gateway disconnect, genuine decommission of `selfPipeline`/`asyncReact`/`studio-bridge.js` business logic without bloating `core-plugin.ts`, and preserved GitHub capability. |
| `tests/orchestration/m2-stage-c3-planbprime-workbench.spec.ts` | M2 Stage C Phase C3 suite (`C3-T1`–`C3-T6`) verifying Plan B′ 4-zone minimal subject workbench, `GW attention != User UI attention` pinned-view discipline, on-demand collapsed expert drawers, single-zone `AmadeusErrorBoundary` isolation, real R-1 receipt controls with zero optimistic fake success, honest `openSession` / locator fallback, panel unmount survival of host-resident topologies, and genuine retirement of cross-panel `rightbar.session` mirroring (`CLIENT_PARITY=True`). |
| `tests/orchestration/m2-cf0-build-and-assembly-baseline.spec.ts` | M2 Stage C-Fix Group CF-0 suite (`CF0-1`–`CF0-2`) verifying duplicate chunk detection, Windows PE bridge usability probe (`superagent-bridge.exe sid`), client/Playbook parity drift detection, core index Skill guard, domain-term scan, controlled rollback backup, and live published core bundle manifest match. |
| `tests/orchestration/m2-cf1-provenance-and-no-leak.spec.ts` | M2 Stage C-Fix Group CF-1 suite verifying trusted human input provenance separation, zero fake `user-input` from internal reminders/records, historical contamination quarantine preserving raw audit JSONL, in-flight mute/steer/stop commit blocking, post-unmute stale SpeechIntent rejection, external channel internal-status leak blocking, unconfirmed != informed tracking, and GW/Language circuit breakers. |
| `tests/orchestration/m2-cf2-watchdog-stall-and-recovery.spec.ts` | M2 Stage C-Fix Group CF-2 suite verifying silent-stream/receipt-timeout/worker-crash detection on sole `RuntimeWatchdog`, zero false-alarm on normal `waiting-external`/`waiting-approval`/`paused`, per-probe timeout isolation, real progress-evidence gate before `recovered`, zero blind replay of unknown external side effects, accurate `attempt`/`deferred`/`success`/`failure` counters, and zero-leak `dispose()`. |
| `tests/orchestration/m2-cf3-focus-auto-expand-refold.spec.ts` | M2 Stage C-Fix Group CF-3 suite verifying focus-linked L0 projection + async L1 prefetch (1-3 handles), immunity to 40 unrelated vision frames, slow-handle timeout safety, rapid focus switch A->B discarding late A results + auto-refolding while preserving canonical handles, immediate evidence revocation invalidation, trustDomain isolation, and <=16KB/<=4KB/<=25ms budgets. |
| `tests/orchestration/m2-cf4-multistep-and-cross-pipeline.spec.ts` | M2 Stage C-Fix Group CF-4 suite verifying high-salience focus shift without auto-outbound leak, GW-adopted scoped work-mode modulation with real `control-applied` receipts and newer user-override preservation, structured `StageFeedback` steering to alternative approaches, identical-failure-no-new-evidence deduplication wall, user mid-flight steer/pause/takeover/handback, cross-pipeline versioned artifact handoff, pipeline failure isolation, cancelled/stale non-resurrection, and root lineage budget anti-reset. |
| `tests/orchestration/m2-cf5-real-topology-and-bridge-retirement.spec.ts` | M2 Stage C-Fix Group CF-5 suite verifying zero fake continuous pulse on cumulative `handoffCount`, zero historical replay on first open, transient TTL-decaying real handoff pulses, distinct telemetry states (`active`/`waiting`/`failed`/`stopped`/`disconnected`/`unknown`), hot revision stale-state reset, run-scoped node success, rich `DisplayEdgeKind` categories, high-frequency media redraw throttling, honest transport disconnect degradation, and `client.js` parity/pulse-guard retirement. |
| `tests/orchestration/m2-ir1-elastic-attention-window.spec.ts` | Spec 025 Group IR-1 suite verifying EAW-1 Elastic Attention Window (`softTargetBytes`/`burstMaxBytes`/`hardCeilingBytes`, unified 8-tier transactional lifecycle eviction, oversized `16949B`/`>hardCeilingBytes` recovery without losing commitments, 10,000+ mixed-event bounded stress regression, illegal config rejection, explicit legacy 16KB compatibility, and decoupled Language/Router/Worker audience projections). |
| `tests/orchestration/m2-g1-commitments-threads-filtering.spec.ts` | Spec 026 Group G1 (IR-2A) suite verifying decoupled `AdoptedCommitment` lifecycle & revoked-grant non-resurrection, human-stop restart durability, Thread & many-to-many subscriptions (V5) with context-only isolation, two-level Fast/Slow event filtering (V4), cross-source identity isolation, per-activity lineage budget isolation, legacy `watchPolicies` quarantine, and G1 circuit breakers. |
| `tests/orchestration/m2-g2-brain-hand-batch-async-react.spec.ts` | Spec 026 Group G2 (IR-2B) suite verifying brain/hand physical separation (`strictNoShell` & zero heavy tools on GW/Language), 3-way perception arbitration with queued mid-flight delivery & quiet+action coexistence, Router trigger batching (V3) with real telemetry, honest `injected-unexecuted` vs `started`/`verified` progression, DSH 0.3.0-rc.4 Async ReAct (V8) preset config + real subprocess proof, and Language/Router/GW circuit breakers. |
| `tests/orchestration/m2-g3-proactive-expression-outbox.spec.ts` | Spec 026 Group G3 (IR-3) suite verifying declarative channel expression profiles (V9), `SpeechIntent` enforcement across all 3 paths including `composeForChannel`, exact rejection codes, physical `internal-control` role typing, event-driven Durable Outbox draining after Watchdog 12-cap exhaustion, single-item failure isolation, unknown side-effect boot reconciliation, and expression circuit breakers. |
| `tests/memory/m2-d0-canonical-sqlite-store.spec.ts` | M2 Stage D Group D0 suite verifying cross-restart SQLite + FTS5 persistence on Worker Thread, `eventDedupKey` deduplication, missing-identity write refusal, `.corrupt.<ts>` corruption preservation with alert and graceful degradation, and honest `asset-missing` off-DB canonical asset handling. |
| `tests/memory/m2-g4-wife-memory-integration-privacy.spec.ts` | Spec 026 Group G4 (IR-4 + CM-2) suite verifying `local-trusted` trustDomain isolation, 5-stage capability probing, scoped TTL cache with in-flight coalescing, cross-restart tombstone non-resurrection, read-only `.wife` import (dry-run, SHA-256 idempotency, secret filter, zero-body logs), host `ctx.tools` wiring, and `PRIVATE_DATA_IN_PACKAGE=0`. |
| `tests/orchestration/m2-g5-behavioral-context-chained-recall.spec.ts` | Spec 026 Group G5 suite verifying 4-role derived behavioral context, physical 6-typing & `internal-control` isolation, semantic-unit Inline & Spill with trust-domain guarded expansion, multi-hop reference-graph chained recall surviving exited workers, and zero-polling live understanding probes with deep-retrieval fallback. |
| `tests/orchestration/m2-g6-unified-persona-roleplay-prompt.spec.ts` | Spec 026 Group G6 + RP-1 suite verifying authoritative `PersonaAuthority` synced with `PHASE-Tree`, uncapped 6,500+ char prompt storage, versioned prefix caching, non-overridable invariants, full Amadeus roleplay prompt modules (§§0–12 + Module B/C), 3-path expression consistency, and removal of all legacy truncation caps. |
| `tests/orchestration/m2-g7-live-projection-trusted-duplex.spec.ts` | Spec 026 Group G7 suite verifying P-1 local→GW fast-path projection & measured latency, P-2 mechanism-verified trusted owner channel & DSH approval gate, P-3 topology-simulated full-duplex (all 5 behaviors without native full-duplex model), and 3-topology cross-network collaboration with cursor-gap resync & real event pulses. |
| `tests/orchestration/m2-g8-reflex-and-degraded-autonomy.spec.ts` | Spec 026 Group G8 suite verifying 3-timescale non-blocking local reflex during 12s+ slow deliberation, real measured p50/p95 (`null` before samples), declarative GW-disconnected degraded autonomy suspending commitments/expressions/side-effects, and zero-replay reconnect reconciliation. |
| `tests/orchestration/m2-g9-continuous-speculative-watchdog.spec.ts` | Spec 026 Group G9 suite verifying 6-decision continuous behavior, 0-token idle wait, anti-repeat failure wall, restart recovery, non-resurrection, V7 budgeted speculative execution zero-external-side-effect guards, and V11 Watchdog spinning/goal-drift detection + sanitized diagnostic query. |
| `tests/orchestration/m2-g10-open-problems-implementations.spec.ts` | Spec 026 Group G10 suite verifying all 8 Section 8 open problems & Section 5 compute/state/env split implementations, default-OFF flags, zero secret/context leaks, reconcile-before-dispatch, and external durable JSON recovery. |
| `tests/orchestration/m2-g11-portable-skill-and-domains.spec.ts` | Spec 026 Group G11 suite verifying single-source portable self-contained Skill (`PORTABLE_CONTRACT_PARITY=True`, `PORTABLE_REQUIRED_REFERENCES=0`), drift/local-ref detection, and dual non-Minecraft domain real verification (Video Asset Management & Literature Research). |
| `tests/orchestration/m2-spec026-production-wiring-closure.spec.ts` | Spec 026 production wiring closure (`W-1`–`W-4`, `PW-1`–`PW-8`) verifying default EAW-1 unlock, DSH `0.3.0-rc.4` `ctx.tools` Wife MCP late-mount auto-reprobe & CM-2 boot import, G1/G2/G7/G8/G9 production hot-path wiring, `<80ms` foreground pre-assembly with static prompt-cache hash, and stale `openWorks` boot reconciliation. |
| `tests/orchestration/m2-spec027-swappable-session-pool.spec.ts` | Spec 027 integration suite (`ASP-01`–`ASP-09`) verifying `cap.dsh.session-pool` continuous topology compilation, monotonic generation hot-swap without `-v2-v2`, GW 4-state control receipts, dual Language/GW circuit breakers, 429 provider failover, OSS hygiene (`OSS_HYGIENE_CLEAN=True`), `HF-1` session retention & auto-unarchive, `HF-2` real React unmount/remount draft persistence, and single-source `PORTABLE-SKILL.md` sync. |
| `tests/memory/m2-d1-dual-track-retraction-trace.spec.ts` | M2 Stage D Group D1 suite verifying preference supersession, BFS retraction propagation across derived views/FTS5/vectors with cross-restart & late-async tombstone blocking, unconfirmed-dispatch & internal-record write guards, stage-level grounded trace credit scoring, and independent `canonicalOriginKey` corroboration. |
| `tests/memory/m2-d2-wife-mcp-federation-guardrails.spec.ts` | M2 Stage D Group D2 suite verifying isolated synthetic curated MCP federation (graceful offline/timeout degradation, cross-source `canonicalOriginKey` dedup, trustDomain isolation on read & `remember`, immediate local retraction + persistent pending reconciliation) and all 6 native curation guardrails. |
| `tests/memory/m2-d3-embeddinggemma-hybrid-retrieval.spec.ts` | M2 Stage D Group D3 suite verifying model-absent/cold-start CJK FTS5 fallback, strict pre-fusion trustDomain/validity/retracted filtering, multi-slot RRF fusion without cross-space cosine mixing, pausable/resumable background reindex, post-retraction tombstone vector rejection, and Python `embedding-gemma-worker.py` syntax/protocol verification. |
| `tests/memory/m2-d4-phase-tree-bounded-reflection.spec.ts` | M2 Stage D Group D4 suite verifying transient `moment` day-boundary expiry, human-authorization gate on `identity` against single EMU cue/inference, proposal-only bounded `cap.memory.reflector` with zero-new-evidence & daily-budget gates, non-resurrection of retracted records, and cross-day/cross-restart recall with pinned-vs-retraction precedence. |

`tests/fixtures/` holds what several tests share: `host.ts`, a simulated DeepSeek Harness host; `platform-cli.ts`, which compiles `windows-argv.cs` and the bridge with the in-box .NET compiler, publishes one build per fixed source and compiler for the machine under the OS temporary directory, and places the real PE programs a test names; `windows-argv.cs`, that PE program: it reports the argv it received, prints scripted answers from a fixed table, plays the Feishu event consumer, holds a file the way a running image does and stays alive until terminated; `panel-server.ts` and `panel.tsx`, the fake management API and the panel around a page; `deployment.ts`, a resolved deployment; `git.ts`, the environment of every git the tests start, which names no repository; and `async.ts`.

A published fixture image is proved by a completion record, not by its shape: `<name>.published.json` beside it names the cache key, the digest of the fixed source, the compiler's path, the image's exact byte length and its own SHA-256, and a reader accepts the image only when all of them still agree and the file is a complete PE image — the DOS marker, the PE signature at the offset the DOS header names, a plausible section table, and every section's raw range inside the file, which is what catches a truncated image whose header is still valid. A fake header, a copied or truncated image, and a missing or mismatched record are all "not this publication", so the build is repeated instead of the file being handed to a test. The build compiles to a private temporary, verifies it, renames it into place, then writes the record the same way; a compiler that fails leaves neither.

The build is serialized by a lock directory beside the artifact, created exclusively. Two fixed names make one registration: `owner.json` names the building pid, a token and the time it registered, and `generation.<token>.json` names that same generation, written before the record so a directory with a record always also holds the marker it names. A waiter judges only the pid, through the OS, and only a pid the OS says does not exist is grounds for a takeover; a waiter that cannot judge the owner — no record, an unreadable record, a record whose marker is missing, a pid it may not signal (`EPERM`) — waits instead of taking anything, and age is never evidence of exit. The takeover is bound to the generation that was judged rather than to the path: the waiter removes that marker by its own name, which succeeds only while the judged generation is still the one registered there, then removes `owner.json` only when it still carries the same token, then removes the directory with `rmdir`, which refuses a directory holding any other entry. A lock another process re-created under the same path has a different marker name, so a late waiter's removal finds nothing and it goes back to waiting instead of renaming or deleting a live owner's registration. A builder releases only a lock whose record still carries its own token and pid, and a waiter that reaches its bound fails without removing a lock whose owner it could not prove finished. `DSH_TEST_BUILD_WAIT_MS` shortens that bound for tests only; the default does not change.

`windows-argv.cs` also plays the Feishu consumer under a caller-chosen name. Its `deliver` mode prints the events file one line at a time, releasing line N only when the test creates the gate file `go-N` beside the program, then recording `sent-N` and printing that line. The test therefore owns the moment of every delivery instead of racing a fixed delay, and because the consumer handles lines through one serial chain, a later line's effect proves the earlier line's handler had already finished.

## Persistence

One SQLite file, `<stateDir>/orchestrator.sqlite`, which only the Store opens.

| Table | Holds | Written by |
| --- | --- | --- |
| `trigger` | Each Trigger, its time `at` in the one form `Date#toISOString` gives, set when the Engine receives it, so times compare as text | Engine |
| `disposition` | Where each Trigger went: `filtered` with the Source's reason code, its Eval and Decision, the Tickets it reached, by fan-out or attachment, whether it was requeued, the Tickets that handed it back with their reasons, and those whose Executor acknowledged or answered it | Engine |
| `trigger_thread` | Which Threads each Trigger is on, with its time and whether a person wrote it, so a Thread's Triggers are read without scanning every Trigger, in order of time and then id: a page of a Thread's timeline continues from a `<at>|<id>` cursor, and Triggers that share a time are not skipped | Store, with each Trigger |
| `thread` | Threads: Subscriptions, the Tickets that follow it for context, queued Triggers, the Eval in progress, the count of its expiries and `meta`; the generated columns `active`, set while Triggers are queued or an Eval runs, and `subscribed`, its Source while a Ticket subscribes to it | Engine; Sources write `meta` |
| `ticket` | Tickets with their Mandate, origin, execution, Assignments, Channels, Inputs and the Threads they follow; the generated columns `open`, set while it has not ended, and `active`, set while Inputs are undelivered or the latest Assignment is pending or running | Engine |
| `decision` | Decisions, by Thread | Engine |
| `effect` | The effect queue: per kind and key, the payload, its order, failed attempts with the last error, and when it is due | Effects; the schema 11 migration queues what earlier versions kept for the main Session |
| `outbox` | The receipt of each message for a Channel, by id, with the Ticket it is for and its `status`, `pending`, `sent` or `dropped`, kept so an id is never queued twice; for a dropped message, when and why, as the generated column `dropped`, its time, and a reason code. A message that waits has a `reply` effect, which holds its attempts | The Outbox |
| `kv` | Every other record, by key | The part that names it |

A generated column is computed from its row's JSON and is empty outside its set, and each has an index over its set, so a pass reads only active work. A database that predates a column gets it when the Store opens it.

`KV` (`src/kv.ts`) defines each key-value record's owner, key and type. All readers and writers use these entries; only migration code names older keys.

| Records | Keys or contents |
| --- | --- |
| Schema | Current schema version |
| Settings versions | `settings-revision`, `settings-version:<n>`, `settings-block-revision:<block>`; snapshots include origin, Policy version and affected Tickets |
| Prompt versions | `prompt-revision`, `prompt-version:<n>` |
| Main Session | `master-id` |
| Session prompt history | `session-prompts:<session id>` |
| Source state | Read positions such as `github-cursor:<number>`, PR CI fingerprints and seen Feishu-topic messages; keys begin with the kind or `thread-` plus a Thread key |
| Display names | `source-labels:<source id>` |

Dismissal is stored on its Decision. Input text is rendered from the Ticket when read, so neither needs a separate key-value record.

Read caches use bounded in-memory `TextCache` instances and are lost on restart. A Session paging through an original Source record or prompt preview must reread offset 0 after a restart. Feishu links resolved after intake are cached the same way; link-based search finds them only after that link has been read during the current process lifetime.

Nothing deletes old records yet, so these grow without bound: the `trigger`, `disposition` and `decision` rows; ended Tickets and their Threads; the outbox's receipts; and in `kv`, every saved settings revision and prompt version, the prompt revisions each Session worked under, and the Sources' records per Thread and per Issue or pull request.

`SCHEMA_VERSION` only increases. A database of a newer version refuses to start; `src/app/migration.ts` upgrades a database of the pre-release schema 10 once, at start, and refuses an older one.

## Model-facing interfaces

### Main Session tools

The main Session has 14 application tools:

| Purpose | Tools |
| --- | --- |
| Read and route | `orchestrator_read`, `orchestrator_route` |
| Manage Tickets | `orchestrator_ticket_retry`, `orchestrator_ticket_request_status`, `orchestrator_ticket_note` |
| Re-evaluate | `orchestrator_trigger_requeue` |
| Assess proactive work | `orchestrator_eval`, `orchestrator_eval_read`, `orchestrator_eval_decide` |
| Communicate and unsubscribe | `orchestrator_reply`, `orchestrator_thread_unsubscribe` |
| Configure | `orchestrator_settings_save`, `orchestrator_policy_sync`, `orchestrator_prompts_save` |

`orchestrator_route` accepts 1–20 decisions in order. Each accept, attach, stop or ignore runs as a separate Engine command. It also permits ignoring an inferred candidate directly from its card. `orchestrator_ticket_note` sends a fact as context, not authority.

Settings saves select `policy`, `eval`, `executor`, `pause`, or `source`; the last also names its Source id. A prompt save with `preview: true` composes text without saving.

The main Session also has DeepSeek Harness's `skill`, `bash`, `read`, `read_image`, `job_output`, `job_list` and `job_kill`. Avoiding code reads is a prompt rule, not a tool restriction.

### Presets and wait limits

New main Sessions use `dsh-superagent-router` (`ROUTER_PRESET`). Shell commands and job waits return after 5 seconds. If the Web UI selects another preset before the first turn, `Sessions` restores this preset, or `WORKER_PRESET` for a worker.

The `noWait` guard in `src/app/sessions.ts` refuses main-Session shell commands that invoke `sleep` at a command position, shell `timeoutMs` above 30 seconds, and `job_output` waits above 5 seconds. Reports and job results arrive automatically, so waiting only delays incoming candidates.

Existing main Sessions on `standard` also need explicit timeouts for foreground commands and job waits; otherwise that preset's defaults hold the step for 60 and 30 seconds respectively. The host determines the current preset through `presetForSession`, falls back to the Session projection or header, and assumes `standard` if it cannot read the value.

### Executor tools

Each Executor has six application tools:

| Tool | Purpose |
| --- | --- |
| `orchestrator_read` | Read resources available to its own Ticket |
| `orchestrator_ack` | Acknowledge a request |
| `orchestrator_report` | Report progress or an outcome, binding a pull request under the pull-request rules |
| `orchestrator_thread_unrelated` | Drop an unrelated attached Thread, hand back its owned follow-ups and tell the main Session why |
| `orchestrator_thread_follow` | Subscribe to a related Thread for context and tell the main Session |
| `orchestrator_trigger_handback` | Hand back a message once, with a reason carried by its candidate |

A hand-back returns `queued: false` if another Ticket still owns the message, or this Ticket never owned it. For example, a bot message went to Eval independently.

The worker preset is defined in `cordis.patch.yml` and selected through `WORKER_PRESET`. `WORK_TOOLS` in `src/app/sessions.ts` retains available file, search, shell, job, web, skill, todo and subagent tools. Workers do not receive tools for asking or presenting to a person, changing the profile, scheduling work outside worker slots, starting or messaging other Sessions, or editing external documents. Tool calls are refused after the Ticket ends.

### Result shapes and assessment context

Routing results use `{decision?, reason, ticket?}`. `orchestrator_route` returns `{results}`, preserving item order and adding each item's `trigger_id` and `kind`. Invalid or refused items return `refused` and a reason without stopping the batch.

Settings and prompt saves return the saved configuration. Policy sync returns the Source, allowed-list size, and `added` and `removed` names.

`orchestrator_eval` returns context rather than instructions. Assessment instructions live in `runtime/admission` (`prompts/admission.md`), and rules in `runtime/policy`. Its context includes:

- The Trigger text, up to 4,000 characters, with image ids and other Triggers in the batch.
- Up to eight `related_tickets`, open ones first, and `tickets_total`.
- The Eval's `policy_version`.
- A Thread window: the first five messages and five on either side of the Trigger. Messages use `{id, from, at, text}`, normally limited to 400 characters, or 1,200 for the two on either side. Truncated messages include `chars`; image references use `images`.
- Other loaded messages as `{id, from, preview}` stubs of 50 characters. `orchestrator_eval_read` expands them by id.

Ticket cards use the closed `TICKET_STATES` set from `src/app/cards.ts`: an open stage such as `person/review` or `working/queued`, or an ended outcome. Acknowledgements are limited to 100 words whether submitted through accept, assessment or `orchestrator_ack`.

### Read resources

`RESOURCES` in `src/app/resources.ts` defines the resources and generates the tool's `resource` description.

| Resources | Content |
| --- | --- |
| `tickets`, `triggers`, `threads`, `decisions` | Paged lists as `{items, next_offset}`; activity lists put newest first |
| `decision/<id>` | One Decision |
| `thread/<key>` | Label, Tickets, recent Decisions and a page of Triggers |
| `trigger/<id>` | Message text, replied-to Trigger and neighboring messages, excluding CI runs |
| `ticket/<id>` | Related ids, source-batch Triggers, Threads, and first pages of Assignments and Inputs |
| Ticket subresources | `/assignments`, `/inputs`, `/assignment`, `/result`, `/report/<assignment id>`, `/transcript`, `/message/<n>`, `/input/<id>` |
| `settings`, `settings/<block>` | Revisions and summaries, or a complete block ready to save |
| `prompts`, `prompts/<revision>`, `prompts/current`, `prompts/defaults`, `prompt-preview/<id>` | Prompt configurations and composed text |
| `models`, `models/<provider>` | Available models |
| `feishu/<trigger id>/…`, `github/…` | Original Source records, described in the Source skills |

Ticket Threads are marked `context` for context-only follows and `bound` for Source bindings. Assignment pages are newest first and include report previews. Continue lists with `next_offset`. `/input/<id>` accepts an Input's name or id. `settings` includes small blocks in full and summarizes Policy and Source blocks.

Source resources include message neighborhoods, `github/pulls/<n>/thread/<comment id>` and `github/commits/<sha>/checks`.

An original's messages read in one compact shape, `{id, from, at, text, reply_to?, path?, line?, url?}`, not as GitHub or Feishu records them.

An Executor Session reads only its own Ticket, its Threads, the Triggers that reached it or that its request held, the prompt versions it worked under and the originals, and its pages leave out the ids of what it cannot read, Decisions and other Tickets.

Every id a page shows reads through one of these, so a Session walks from one object to the next; hashes nothing reads by, such as an Eval's id or a Policy version, stay off the pages.

A text page has 4,000 UTF-16 code units by default and 8,000 at most, a list 20 items by default and 50 at most.

The names `event/`, `task/` and `observation/` of earlier versions still resolve.

### Messages delivered to Sessions

These messages are steered into the main Session's turn:

| Message | Content |
| --- | --- |
| Candidate | Batch Trigger cards, Thread, `related_tickets`, `tickets_total`, `delivered_to`, referenced Tickets from Issue/PR links, `handed_back` reasons and the next action |
| `follow_up` | One message as its Executor sees it, `replies_to`, receiving Tickets, and the reminder that Executors decide it while the main Session may only stop work |
| `worker_report` | Ticket card, originating Trigger, state and summary up to 600 characters; `chars` and a read pointer when truncated |
| `worker_attention` | Ticket card carrying the question |

Other notices are injected without waking the main Session: `ticket_ended`, `settings_saved`, prompt saves, Trigger requeues, dropped Subscriptions and context follows. A settings notice names the block, changed paths and `read: settings/<block>`. The main Session receives no redundant notice for a save, requeue, unsubscribe or attach it performed itself.

Workers receive assignments and Inputs inline. The first message includes the title, up to 1,500 characters of assignment text and the source Trigger card. Inputs carry a Trigger card with up to 600 characters and `replies_to`, or plain Input text. Read pointers appear only for truncated content.

### Panel-only actions

There is no tool for dismissing an unavailable Decision, rerunning setup, refreshing Source display names, or sending an Executor-owned human follow-up to Eval. The last action is deliberately refused by `orchestrator_trigger_requeue`. Other panel actions have equivalent tools.

Most built-in instructions live in `prompts/*.md`, with one sentence per line joined by `promptFile`. Source skills live in `skills/dsh-superagent-*/SKILL.md`. Tool descriptions and fixed notices such as restart recovery notes remain in code. Assessment instructions live only in `prompts/admission.md`.

`tests/model-surface.spec.ts` checks these surfaces for drift. [004 Prompts](004-prompts.md) explains the team's editable parts.

## Configuration reload

Every plugin configuration key except `stateDir` is volatile. The panel's Deployment settings and DeepSeek Harness's Plugin Manager edit them through DeepSeek Harness's configuration form; the host writes `cordis.patch.yml` and updates the values in place, and dsh-superagent reads each limit when it uses it, so a change applies without a restart.

A settings save that changes a Source field setup reads, such as an account's CLI, and any save while setup waits, restarts dsh-superagent. DeepSeek Harness's settings service does not serve the entry during that restart, so after its own restart dsh-superagent asks it to read the entry again, and an open form becomes editable again.

## Reviewing a change against real data

Point `DSH_HOME` at a temporary directory and create a new profile there. Copy the database from a backup, disable every Source, pause processing and remove the main Session id. Give the GitHub and Feishu CLIs read-only stand-ins.

## Open questions

- Trust: which Trigger fields are trusted, such as the Source's actor and Thread membership, and which are not, such as the body and quotes.
- Deployment isolation: the agent's profile on its own pinned DeepSeek Harness installation, so upgrading DeepSeek Harness elsewhere does not break it.
