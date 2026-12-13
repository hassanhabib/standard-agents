import type { LoggingBroker } from "../../../brokers/loggings/LoggingBroker.js";
import type { TimeBroker } from "../../../brokers/times/TimeBroker.js";
import { createResolvedInference, type ResolvedInference } from "../../../models/brokers/generators/ResolvedInference.js";
import { sanitizeProviderOptions } from "../../../models/brokers/generators/ProviderOptions.js";
import type { ToolDefinition } from "../../../models/brokers/generators/v1/ToolDefinition.js";
import type { McpTool } from "../../../models/brokers/mcps/McpTool.js";
import type { AgentOutcome } from "../../../models/clients/agents/AgentOutcome.js";
import type { AgentStreamEvent } from "../../../models/clients/agents/AgentStreamEvent.js";
import { createPromptRequest, type PromptRequest } from "../../../models/clients/agents/PromptRequest.js";
import { NO_USAGE, totalTokens, type AgentUsage } from "../../../models/foundations/usages/AgentUsage.js";
import { AgentRun } from "../../../models/loggings/AgentRun.js";
import { createRunOptions, type RunOptions } from "../../../models/managements/runs/RunOptions.js";
import { createAgentContext, type AgentContext } from "../../../models/orchestrations/agents/AgentContext.js";
import type { DataCoordinationService } from "../../coordinations/data/DataCoordinationService.js";
import type { DecisionCoordinationService } from "../../coordinations/decision/DecisionCoordinationService.js";
import type { DirectionCoordinationService } from "../../coordinations/direction/DirectionCoordinationService.js";
import type { AgentFailure, AgentFailureCode } from "../../../models/clients/agents/AgentFailure.js";
import { CANCELLED_MESSAGE, CIRCLES_MESSAGE, exhaustion, goingInCircles, type AgentSpend } from "./RunManagementService.Budgets.js";

// Which kind of stop it was, for the caller that switches on codes rather than reading sentences.
function failureCodeFor(stoppedBecause: string, identicalCallLimit: number): AgentFailureCode {
  if (stoppedBecause === CANCELLED_MESSAGE) {
    return "cancelled";
  }

  if (stoppedBecause === CIRCLES_MESSAGE(identicalCallLimit) || stoppedBecause === circlesMessageFor(identicalCallLimit, ["a change"])) {
    return "going_in_circles";
  }

  if (stoppedBecause.startsWith(NO_PROGRESS_MESSAGE)) {
    return "no_progress";
  }

  return "budget_exhausted";
}

// What a run says when it stops after changing things: what it changed, from the record, each
// performed change once, so "nothing was delivered" is never said of a run that wrote three
// files (SPEC.md 4.10, v1.20, v1.22).
function withWhatWasDone(message: string, changes: readonly string[]): string {
  if (changes.length === 0) {
    return message;
  }

  return `${message} What was done: ${changes.join("; ")}.`;
}

// The circles stop after a change: "nothing was delivered" would be false of it (v1.22).
function circlesMessageFor(identicalCallLimit: number, changes: readonly string[]): string {
  const message = CIRCLES_MESSAGE(identicalCallLimit);

  return changes.length === 0 ? message : message.replace(/; nothing was delivered\.$/, ".");
}

const NO_PROGRESS_MESSAGE = "I stopped: after my last change I kept checking instead of finishing, so the run ended there.";

const REPEAT_LOOK_NOTE = (scope: string, looks: number): string =>
  `[You have looked at ${scope} ${String(looks)} times and nothing has changed. What it contains is in the results ` +
  `above; use them. Make the change the task needs, or answer.]`;

const NO_PROGRESS_NOTE = (looks: number): string =>
  `[You have looked ${String(looks)} times since your last change without changing anything. ` +
  `If the task is done, answer now and say what you did. Otherwise make the next change.]`;
import { isCitingKnowledge, withCitations } from "./RunManagementService.Citations.js";
import { createTryCatch, failureOfFault, mapAndLogRunException, type TryCatch } from "./RunManagementService.Exceptions.js";
import { createLiveNarrator, voiceNarration, voiceObservedNarration } from "./RunManagementService.Narration.js";
import { screened } from "./RunManagementService.Screening.js";
import { beginSession, loadSession, peekSession, resumedRunId, saveSession } from "./RunManagementService.Sessions.js";
import { validatePrompt } from "./RunManagementService.Validations.js";

const RETRIES_EXHAUSTED_MESSAGE = "I can't help with that at the moment.";
const TURNS_EXHAUSTED_MESSAGE = "I ran out of turns before an answer was ready; nothing was delivered.";
const TURNS_EXHAUSTED_AFTER_CHANGES_MESSAGE = "I ran out of turns before an answer was ready.";

export type EventSink = (event: AgentStreamEvent) => Promise<void>;

const NO_SINK: EventSink = async () => {};

// The loop, deliberately the only copy (SPEC.md 7.6). Two things differ between the doors, and
// both are named here: which events anybody reads (the batched caller discards them), and
// nothing else. A control that exists on one door and not the other is not a control.
export class RunManagementService {
  private readonly dataCoordinationService: DataCoordinationService;
  private readonly decisionCoordinationService: DecisionCoordinationService;
  private readonly directionCoordinationService: DirectionCoordinationService;
  private readonly timeBroker: TimeBroker;
  private readonly loggingBroker: LoggingBroker;
  private readonly options: RunOptions;
  private readonly configuredToolNames: ReadonlySet<string>;
  private readonly tryCatch: TryCatch;

  public constructor(
    dataCoordinationService: DataCoordinationService,
    decisionCoordinationService: DecisionCoordinationService,
    directionCoordinationService: DirectionCoordinationService,
    timeBroker: TimeBroker,
    loggingBroker: LoggingBroker,
    options: RunOptions = createRunOptions(),
  ) {
    this.dataCoordinationService = dataCoordinationService;
    this.decisionCoordinationService = decisionCoordinationService;
    this.directionCoordinationService = directionCoordinationService;
    this.timeBroker = timeBroker;
    this.loggingBroker = loggingBroker;
    this.options = options;
    this.configuredToolNames = new Set(options.configuredToolNames.map((name) => name.toLowerCase()));
    this.tryCatch = createTryCatch(this.loggingBroker);
  }

  // The batched projection: the answer alone, for a caller who should not have to know there was
  // more. A plain prompt is a request that expressed no opinions: one path, not two modes.
  public async processPrompt(prompt: string, sessionId = "", signal?: AbortSignal): Promise<string> {
    return (await this.run(createPromptRequest(prompt, sessionId), signal)).result;
  }

  // The run reported with how it ended, which a caller nesting this agent inside another cannot
  // do without: held and answered read alike as strings.
  public run(request: PromptRequest, signal?: AbortSignal): Promise<AgentOutcome> {
    return this.tryCatch(async () => await this.runTheLoop(request, NO_SINK, false, signal));
  }

  // The same loop with its events delivered as they happen: the seam the streamed door stands on.
  public runWithEvents(request: PromptRequest, emit: EventSink, signal?: AbortSignal): Promise<AgentOutcome> {
    return this.tryCatch(async () => await this.runTheLoop(request, emit, false, signal));
  }

  // The streamed door (SPEC.md 4.14). The same loop, the same guardians and the same events;
  // what differs is that the decision is watched as it is made, so narration reaches the user
  // while the model is still writing rather than after it has stopped.
  public runStreamed(request: PromptRequest, emit: EventSink, signal?: AbortSignal): Promise<AgentOutcome> {
    return this.tryCatch(async () => await this.runTheLoop(request, emit, true, signal));
  }

  private async runTheLoop(
    request: PromptRequest,
    emit: EventSink,
    streaming: boolean,
    signal: AbortSignal | undefined,
  ): Promise<AgentOutcome> {
    validatePrompt(request.prompt, request.decision !== null);

    // Read before the run begins: a session that never delivered an answer was interrupted, and
    // the next prompt in it continues that run rather than starting a fresh one.
    const session = await peekSession(this.dataCoordinationService, request.sessionId, this.currentPrincipal());

    // This prompt's run (SPEC.md 4.4): one instance serves prompts concurrently, and each
    // invocation establishes its own identity, so everything recorded below is credited to it.
    return await AgentRun.begin(resumedRunId(session), signal, async () => {
      // When this run began, for the turn it will write. Taken at the top rather than beside the
      // budget's own stamp further down: what somebody means by how long a turn took is everything
      // between asking and being answered, and the work before the first turn is part of that.
      //
      // From the clock the run was given, like every other moment this service records, because a
      // service that read the wall clock is a service no test can place at a particular moment.
      const began = this.timeBroker.getCurrentDateTime();
      const run = AgentRun.current();

      if (run !== null) {
        run.prompt = request.prompt;
        run.decision = request.decision;
      }

      await this.loggingBroker.logReset();
      await this.announceResolution(request);
      await this.offerTools(request.prompt);

      // Resolved once, at the top, like every other request field: two turns of one run never
      // disagree about whether its answer is cited (SPEC.md 4.2).
      const citingKnowledge = isCitingKnowledge(this.options, request);

      // Precedence resolved once, at the top of the run, and never again below it. The caller's
      // transcript seeds the run; a session, when one exists, overwrites the history below.
      let context: AgentContext = {
        ...createAgentContext(request.prompt),
        sessionId: request.sessionId,
        history: request.history,
        toolExchanges: request.toolExchanges,
        inference: this.resolve(request),
      };

      // The start-of-run checkpoint, written before any work is done (SPEC.md 4.11), and the
      // conversation so far, loaded before Decision runs so the Brain sees it.
      await beginSession(this.dataCoordinationService, this.loggingBroker, context.sessionId, this.currentPrincipal());
      context = await loadSession(this.loggingBroker, context, session, this.options.maxHistoryTurns);

      // Budgets and cancellation are both checked at the turn boundary (SPEC.md 4.10): a turn
      // is the smallest unit the loop can stop between without leaving an effect half-recorded.
      const spend: AgentSpend = { tokens: 0 };
      const startedOn = this.timeBroker.getCurrentDateTime();
      let stoppedBecause: string | null = null;

      // A fault after a change (SPEC.md 4.10, v1.22): the run wrote a file, then lost its model.
      // The write happened whatever the fault says, so the run ends as a stop that says what it
      // did, not as a bare error with an empty answer. Watched live: a page of 25,943 characters
      // sat on disk, the provider answered "model not available" three times, and the run ended
      // failed and empty. A fault that found nothing performed surfaces as it always did.
      let faultedFailure: AgentFailure | null = null;

      // The same spend, kept in the two halves a person reads it in and marked estimated once any
      // call in it was counted here rather than reported (SPEC.md 3.4). One estimate in the sum
      // makes the sum an estimate.
      let spent: AgentUsage = NO_USAGE;

      // A stop that arrives in the middle of a turn cuts the request short where it stands, and
      // what comes back is whatever the platform raises for an aborted request. It is still the
      // stop somebody asked for, and it ends the run the way a stop between turns does: as
      // cancelled, not as a failure with an offer to try the same thing somewhere else.
      try {
        for (let turn = 0; turn < this.options.maxTurns; turn++) {
          if (signal?.aborted === true) {
            stoppedBecause = CANCELLED_MESSAGE;
            break;
          }

          const exhausted = exhaustion(this.options.budget, spend, startedOn, this.timeBroker.getCurrentDateTime());

          if (exhausted !== null) {
            stoppedBecause = exhausted;
            break;
          }

          await this.loggingBroker.logTurn(turn);
          await this.loggingBroker.logStep("Data");
          context = await this.dataCoordinationService.recall(context);
          await this.loggingBroker.logStep("Decision");
          // The one difference between the doors, and it is only about when the words arrive: the
          // streamed door watches the decision being made and voices each finished narration line
          // once the Gate has passed it. Everything else in this turn is identical.
          const narrator = createLiveNarrator(this.decisionCoordinationService, this.loggingBroker, emit);

          if (streaming) {
            context = await this.decisionCoordinationService.thinkStream(
              context,
              async (delta) => {
                await narrator.accept(delta.narration);
              },
              sayingWhatIsBeingSpent(spent, emit),
            );

            await narrator.flush();
          } else {
            context = await this.decisionCoordinationService.think(context);
          }
          spend.tokens += context.promptTokens + context.completionTokens;

          spent = {
            promptTokens: spent.promptTokens + context.promptTokens,
            completionTokens: spent.completionTokens + context.completionTokens,
            isEstimated: spent.isEstimated || context.usageIsEstimated,
          };

          // What the run has spent so far, said the moment it is known (SPEC.md 4.14.1): the count
          // the budget above reads, not a second one. Before a revision's continue, because a draft
          // sent back was still written.
          await emit({ type: "Usage", content: String(totalTokens(spent)), usage: spent });

          if (context.status === "Revising") {
            await this.loggingBroker.logOutcome(`turn ${turn}: revising`);
            continue;
          }

          await this.loggingBroker.logStep("Direction");

          // Voiced before the act it announces, screened first (SPEC.md Invariant 5).
          await voiceNarration(this.decisionCoordinationService, this.loggingBroker, this.options.toolNarrations, context, emit, narrator.narrated);

          // Screened before the Tool event below: a caller watching the stream must not receive
          // the text the Brain was protected from (SPEC.md 4.9).
          const observedBefore = context.observations.length;
          context = await this.directionCoordinationService.act(context);
          context = await screened(this.decisionCoordinationService, this.loggingBroker, this.options.screenToolOutput, context, observedBefore);

          // After the Judge, before the Response event and the session write, so every door
          // carries the one cited answer (SPEC.md 4.2); see RunManagementService.Citations.ts.
          if (citingKnowledge) {
            context = withCitations(context, this.options.knowledgeCitationPrefix);
          }
          await this.loggingBroker.logOutcome(`turn ${turn}: ${context.status}`);

          if (context.status === "Working" && context.result.length > 0) {
            await voiceObservedNarration(this.loggingBroker, this.options.toolNarrations, context, emit);
            await emit({ type: "Tool", content: `${context.directionType}: ${context.result}` });
          }

          // The same act, asked for as many times as the deployment allows, ends the run here. The
          // perimeter has already answered it with a replay, a note, and the note alone; a model
          // still asking is going in circles, and every turn it is given from here is the same turn.
          const replaysOfLatestAsk = AgentRun.current()?.replaysOfLatestAsk ?? 0;
          const consecutiveReplays = AgentRun.current()?.consecutiveReplays ?? 0;

          if (
            context.status === "Working" &&
            goingInCircles(context.toolExchanges, replaysOfLatestAsk, this.options.identicalCallLimit, consecutiveReplays)
          ) {
            stoppedBecause = circlesMessageFor(this.options.identicalCallLimit, AgentRun.current()?.changesMade ?? []);
            break;
          }

          // Looks with different arguments after the last change are never a repeat, so the bound
          // above cannot see a run re-checking finished work. At the limit the run is told, once,
          // to answer or change something; at twice the limit it ends, saying what it did (v1.20).
          const looksSinceLastChange = AgentRun.current()?.looksSinceLastChange ?? 0;
          const mostLookedAt = AgentRun.current()?.mostLookedAt ?? null;

          if (
            context.status === "Working" &&
            (looksSinceLastChange >= this.options.idleLookLimit * 2 ||
              (mostLookedAt !== null && mostLookedAt.looks >= this.options.repeatLookLimit * 2))
          ) {
            stoppedBecause = NO_PROGRESS_MESSAGE;
            break;
          }

          // The same place looked at again and again with nothing changed: told once what it is
          // doing, with the place named, because what it needs is already in the results above.
          if (context.status === "Working" && mostLookedAt !== null && mostLookedAt.looks === this.options.repeatLookLimit) {
            await this.loggingBroker.logOutcome(`turn ${turn}: ${mostLookedAt.scope} looked at ${String(mostLookedAt.looks)} times with nothing changed; nudged`);
            context = { ...context, observations: [...context.observations, REPEAT_LOOK_NOTE(mostLookedAt.scope, mostLookedAt.looks)] };
          }

          if (context.status === "Working" && looksSinceLastChange === this.options.idleLookLimit) {
            await this.loggingBroker.logOutcome(`turn ${turn}: ${String(looksSinceLastChange)} looks since the last change; nudged`);
            context = { ...context, observations: [...context.observations, NO_PROGRESS_NOTE(looksSinceLastChange)] };
          }

          // A held act is announced before its message: the Status event says what happened for
          // a consumer that switches on kinds, and the Response carries the same words the
          // batched caller receives.
          if (context.status === "AwaitingApproval") {
            await emit({ type: "Status", content: "an act is waiting for approval; the run is held" });
          }

          if (isDelivered(context) && context.result.length > 0) {
            await emit({ type: "Response", content: context.result });
          }

          if (context.status !== "Working") {
            break;
          }
        }
      } catch (error: unknown) {
        if (signal?.aborted === true) {
          stoppedBecause = CANCELLED_MESSAGE;
        } else if ((AgentRun.current()?.changesMade.length ?? 0) > 0) {
          const mapped = await mapAndLogRunException(this.loggingBroker, error);
          faultedFailure = failureOfFault(mapped);
          stoppedBecause = faultedFailure.message;
        } else {
          throw error;
        }
      }

      // Cancelled, out of budget, going in circles, or faulted after a change: reported as a Status
      // rather than a Response, because it is not an answer, and never remembered or written back
      // as one (SPEC.md 4.10, 4.11). The one Status event carries the whole stop, what was done
      // included, and the failure record, so an exposer can end its stream with the error the stop
      // is (SPEC.md 3.6, 4.14.3, v1.22).
      if (stoppedBecause !== null) {
        const stoppedResult = withWhatWasDone(stoppedBecause, AgentRun.current()?.changesMade ?? []);

        const failure: AgentFailure = {
          category: faultedFailure?.category ?? "Service",
          code: faultedFailure?.code ?? failureCodeFor(stoppedBecause, this.options.identicalCallLimit),
          message: stoppedResult,
        };

        await this.loggingBroker.logOutcome(`stopped: ${stoppedBecause}`);
        await emit({ type: "Status", content: stoppedResult, failure });
        await this.loggingBroker.logOutcome("done: Failed");

        return { result: stoppedResult, status: "Failed", pendingEffect: null, failure };
      }

      // Turns ran out with the loop still Working: no answer was delivered, and the last tool
      // output is not one. Told the same way as a budget stop, and no session write, so the next
      // prompt resumes the interrupted run. Status stays Working: the run stopped mid-work.
      if (context.status === "Working") {
        // Said honestly: a run that changed nothing delivered nothing, and a run that changed
        // things says what it changed, so the person is not told nothing happened (v1.20).
        const changes = AgentRun.current()?.changesMade ?? [];
        const ranOut = changes.length === 0 ? TURNS_EXHAUSTED_MESSAGE : withWhatWasDone(TURNS_EXHAUSTED_AFTER_CHANGES_MESSAGE, changes);

        const failure: AgentFailure = { category: "Service", code: "turns_exhausted", message: ranOut };

        await this.loggingBroker.logOutcome(`stopped: ${ranOut}`);
        await emit({ type: "Status", content: ranOut, failure });
        await this.loggingBroker.logOutcome("done: Working");

        return { result: ranOut, status: "Working", pendingEffect: null, failure };
      }

      if (context.status === "Revising") {
        await emit({ type: "Status", content: "unable to satisfy review after retries; refusing" });
        await emit({ type: "Response", content: RETRIES_EXHAUSTED_MESSAGE });
        context = { ...context, result: RETRIES_EXHAUSTED_MESSAGE, status: "Refused" };
      }

      await this.loggingBroker.logOutcome(`done: ${context.status}`);

      if (context.remember.length > 0) {
        await this.dataCoordinationService.remember(context.remember);
      }

      // Appended before the run ends, so the next prompt sees it (SPEC.md 4.11).
      await saveSession(this.dataCoordinationService, this.loggingBroker, this.timeBroker, context, this.currentPrincipal(), began);

      // The pending effect rides the outcome as well as the session: a stateless deployment has
      // no session, and an exposer that cannot reach the pending call cannot yield it.
      return { result: context.result, status: context.status, pendingEffect: context.pendingEffect, failure: null };
    });
  }

  // Precedence, per field: configured, then the request, then the framework default (SPEC.md
  // 4.13). What is hard-configured takes precedence always; a caller can never widen the
  // boundary the deployment set. One schema survives, never merged, and it seeds the wire and
  // the guardian alike.
  private resolve(request: PromptRequest): ResolvedInference {
    const defaults = createResolvedInference();
    const configuredSchema = this.options.contractSchema;

    return {
      temperature: this.options.configuredTemperature ?? request.temperature ?? defaults.temperature,
      maxTokens: this.options.configuredMaxTokens ?? request.maxTokens ?? defaults.maxTokens,
      seed: request.seed,
      stop: request.stop,
      responseSchemaJson: configuredSchema !== null && configuredSchema.trim().length > 0 ? configuredSchema : request.responseSchemaJson,
      callerTools: this.withoutConfiguredNames(request.callerTools),
      providerOptionsJson: sanitizeProviderOptions(request.providerOptionsJson).json,
    };
  }

  // Said in the trace: a rejection the trace does not explain is a turn nobody can account for,
  // and a caller whose schema was discarded or whose passthrough key was stripped deserves the
  // same courtesy the guardians extend.
  private async announceResolution(request: PromptRequest): Promise<void> {
    const configuredSchema = this.options.contractSchema;

    if (configuredSchema !== null && configuredSchema.trim().length > 0 && request.responseSchemaJson !== null && request.responseSchemaJson.trim().length > 0) {
      await this.loggingBroker.logProcess("Run", "Contract -> request schema discarded; the configured Contract wins");
    }

    const sanitized = sanitizeProviderOptions(request.providerOptionsJson);

    if (sanitized.malformed) {
      await this.loggingBroker.logProcess("Run", "Provider options -> ignored: not a JSON object");
    }

    if (sanitized.strippedKeys.length > 0) {
      await this.loggingBroker.logProcess("Run", `Provider options -> stripped core-owned key(s): ${sanitized.strippedKeys.join(", ")}`);
    }

    for (const tool of request.callerTools) {
      if (this.configuredToolNames.has(tool.name.toLowerCase())) {
        await this.loggingBroker.logProcess("Run", `Caller tools -> '${tool.name}' dropped; a configured tool owns that name`);
      }
    }
  }

  // A caller tool sharing a configured name is dropped, so a call carrying that name has exactly
  // one meaning: the configured tool, executed locally, under every configured control.
  private withoutConfiguredNames(callerTools: readonly ToolDefinition[]): readonly ToolDefinition[] {
    return callerTools.filter((tool) => !this.configuredToolNames.has(tool.name.toLowerCase()));
  }

  // Selection (SPEC.md 4.15): what this run is offered, resolved once at the top and carried on
  // the run. The remote tools are discovered first, so a selector can see and withhold them, and
  // the record states the truth of the offering, never the selector's claim.
  private async offerTools(prompt: string): Promise<void> {
    const run = AgentRun.current();
    const remoteTools = await this.dataCoordinationService.retrieveRemoteTools();

    if (run !== null) {
      run.remoteTools = remoteTools;
    }

    if (this.options.toolSelector === null || run === null) {
      return;
    }

    const described = this.describedToolNames(remoteTools);
    const chosen = await this.options.toolSelector(prompt, described);
    const offered = described.filter((name) => chosen.some((choice) => choice.toLowerCase() === name.toLowerCase()));
    const withheld = described.filter((name) => !offered.includes(name));
    run.offeredTools = offered;

    await this.loggingBroker.logProcess("Run", `Selection -> offered [${offered.join(", ")}]; withheld [${withheld.join(", ")}]`);
  }

  // The described names selection judges over: the agent's own, then its servers', because a
  // description is the opt-in for both, and a remote name the agent already carries is the local
  // tool's: first to claim a name keeps it.
  private describedToolNames(remoteTools: readonly McpTool[]): readonly string[] {
    const local = this.options.describedToolNames;
    const localLower = new Set(local.map((name) => name.toLowerCase()));

    const remote = remoteTools
      .filter((tool) => tool.description.trim().length > 0 && !localLower.has(tool.name.toLowerCase()))
      .map((tool) => tool.name);

    return [...local, ...remote];
  }

  private currentPrincipal(): string {
    return this.options.principalResolver === null ? "" : (this.options.principalResolver()?.id ?? "");
  }
}

// What the run is spending while a call is answered (SPEC.md 4.14.1, spending): the run's settled
// total, plus what this call has put in front of the model and what has come back so far. Always
// estimated, never what the budget reads, and superseded by the call's usage when it ends.
//
// The first is said the moment the call is sent, because the prompt is spent then and it is most of
// what a call costs. After that a piece is said once it has moved the count by SPENDING_STEP or
// more: a file written into a call's arguments arrives a few characters at a time, and a thousand
// events for one file is a thousand redraws for a number nobody can read that fast.
function sayingWhatIsBeingSpent(settled: AgentUsage, emit: EventSink): (soFar: AgentUsage) => Promise<void> {
  let lastSaid: number | null = null;

  return async (soFar) => {
    const spending: AgentUsage = {
      promptTokens: settled.promptTokens + soFar.promptTokens,
      completionTokens: settled.completionTokens + soFar.completionTokens,
      isEstimated: true,
    };

    const total = totalTokens(spending);

    if (lastSaid !== null && total - lastSaid < SPENDING_STEP) {
      return;
    }

    lastSaid = total;
    await emit({ type: "Spending", content: String(total), usage: spending });
  };
}

const SPENDING_STEP = 25;

function isDelivered(context: AgentContext): boolean {
  return (
    context.status === "Responded" ||
    context.status === "Refused" ||
    context.status === "AwaitingInput" ||
    context.status === "AwaitingApproval"
  );
}
