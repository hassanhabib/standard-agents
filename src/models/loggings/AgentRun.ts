import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import type { McpTool } from "../brokers/mcps/McpTool.js";
import type { AgentOutcome } from "../clients/agents/AgentOutcome.js";
import type { ApprovalDecision } from "../clients/agents/ApprovalDecision.js";
import type { PerformedEffect } from "./PerformedEffect.js";

// One prompt's run: its identity and its counters (SPEC.md 4.4). Run state is per invocation,
// never per instance: one agent serves many prompts at once, and a run kept in a shared field
// lets a second prompt corrupt the first's record. The run rides the async continuation of the
// prompt, so every tier beneath the loop reads the same run and a concurrent prompt sees its own.
export class AgentRun {
  private static readonly storage = new AsyncLocalStorage<AgentRun>();

  public readonly id: string;
  public readonly signal: AbortSignal | undefined;
  public prompt = "";
  public offeredTools: readonly string[] | null = null;
  public remoteTools: readonly McpTool[] = [];
  public handoffOutcome: AgentOutcome | null = null;
  public decision: ApprovalDecision | null = null;

  private readonly verdicts = new Map<string, string>();
  private readonly grants = new Set<string>();
  private readonly performed: PerformedEffect[] = [];
  private readonly replays = new Map<string, number>();
  private latestAskReplays = 0;
  private replayStreak = 0;
  private looks = 0;
  private changed = false;
  private readonly looksByScope = new Map<string, number>();
  private sequence = 0;
  private processIndex = 0;

  private constructor(id: string, signal: AbortSignal | undefined) {
    this.id = id;
    this.signal = signal;
  }

  // The run active on this flow, or null outside a run.
  public static current(): AgentRun | null {
    return AgentRun.storage.getStore() ?? null;
  }

  // Starts a run for the duration of the routine. A resumed run keeps the interrupted run's
  // identity so the effects it already performed are recognised as its own (SPEC.md 4.9, 4.11).
  // The enclosing run, if any, is what the flow returns to afterwards: a nested agent gives its
  // caller back its own run.
  public static async begin<T>(
    resumedId: string | null,
    signal: AbortSignal | undefined,
    routine: () => Promise<T>,
  ): Promise<T> {
    const id = resumedId === null || resumedId.length === 0 ? freshId() : resumedId;

    return await AgentRun.storage.run(new AgentRun(id, signal), routine);
  }

  // A run that is not on any flow, for a trace driven outside the loop.
  public static detached(): AgentRun {
    return new AgentRun(freshId(), undefined);
  }

  // A guardian verdict remembered for the life of this run, so an unchanged prompt is screened
  // once rather than once per turn (SPEC.md 4.10). It lives on the run rather than in a service
  // so the run ending evicts it, with nothing to remember to clear.
  public tryGetVerdict(prompt: string): string | undefined {
    return this.verdicts.get(prompt);
  }

  public rememberVerdict(prompt: string, verdict: string): void {
    this.verdicts.set(prompt, verdict);
  }

  // A grant is for what it was granted for: the tool and the scope, matched exactly. Approving a
  // write to one file is not approving writes to every file; a broader grant is a judgement
  // only the authority can make (SPEC.md 4.9).
  public wasGranted(toolName: string, scope: string): boolean {
    return this.grants.has(grantKey(toolName, scope));
  }

  public rememberGrant(toolName: string, scope: string): void {
    this.grants.add(grantKey(toolName, scope));
  }

  // What this run actually performed, in order, so the run can be unwound (SPEC.md 4.9).
  public get performedEffects(): readonly PerformedEffect[] {
    return [...this.performed];
  }

  public recordPerformed(effect: PerformedEffect): void {
    this.performed.push(effect);

    // An act that ran is not a repeat, whatever came before it.
    this.latestAskReplays = 0;
    this.replayStreak = 0;

    // Looks are counted only once something has changed: reading before the first change is how
    // a run learns what to do, reading long after the last one is a run re-checking itself.
    if (isChange(effect)) {
      this.looks = 0;
      this.changed = true;
      this.looksByScope.clear();
    } else {
      if (this.changed) {
        this.looks++;
      }

      // Looks at the same place are counted from the start, because forty reads of two files with
      // nothing changed is no progress before a first change as much as after one. A change
      // anywhere starts the counts again: what was looked at may look different now.
      const scope = effect.scope ?? "";

      if (scope.length > 0) {
        this.looksByScope.set(scope, (this.looksByScope.get(scope) ?? 0) + 1);
      }
    }
  }

  // The place this run has looked at most often since its last change, and how often (v1.20).
  // What the repeated-look bound reads between turns; null before any scoped look.
  public get mostLookedAt(): { readonly scope: string; readonly looks: number } | null {
    let most: { scope: string; looks: number } | null = null;

    for (const [scope, looks] of this.looksByScope) {
      if (most === null || looks > most.looks) {
        most = { scope, looks };
      }
    }

    return most;
  }

  // How many looks (Safe acts) this run has taken since its last change, or zero before its first
  // change (v1.20). What the no-progress bound reads between turns.
  public get looksSinceLastChange(): number {
    return this.looks;
  }

  // What this run changed, in order, as "tool scope" lines, the name alone when the tool named no
  // scope: what a stopped run can honestly say it did, read from the record rather than from
  // anything the model wrote, and never the arguments or the output, which may hold what the run
  // was protected from saying (SPEC.md 4.10, 4.9, v1.22).
  public get changesMade(): readonly string[] {
    return this.performed.filter(isChange).map((effect) => `${effect.toolName} ${effect.scope ?? ""}`.trim());
  }

  // How many times the ledger has answered the most recent ask that reached it, or zero when that
  // ask was performed. What a repetition bound reads between turns (SPEC.md 4.10, v1.14).
  public get replaysOfLatestAsk(): number {
    return this.latestAskReplays;
  }

  // How many asks in a row the ledger has answered with no act running in between, whichever asks
  // they were. Watched live: a model rotated three finished writes for eleven turns, and a bound
  // that watched one ask at a time never saw more than four of any of them. A run that keeps being
  // answered from the ledger is going in circles, however it varies the question (v1.19).
  public get consecutiveReplays(): number {
    return this.replayStreak;
  }

  // Records that the run-once ledger answered this act again, and says how many times it has now
  // done so in this run (SPEC.md 4.9, v1.14). Kept by the act's key, so a look after a write,
  // which carries a different key, starts its own count, and it holds on every protocol.
  public recordReplay(idempotencyKey: string): number {
    const replayed = (this.replays.get(idempotencyKey) ?? 0) + 1;
    this.replays.set(idempotencyKey, replayed);
    this.latestAskReplays = replayed;
    this.replayStreak++;

    return replayed;
  }

  // How many acts this run has performed that were not Safe and were some other tool's: what a
  // Sensitive act such as a build or a test run would see has changed that many times. The same
  // tool's own earlier runs do not count, or every command would be new and none a repeat (v1.19).
  public writesByOtherTools(toolName: string): number {
    return this.performed.filter(
      (performed) =>
        performed.riskLevel !== undefined &&
        performed.riskLevel !== "Safe" &&
        performed.toolName.toLowerCase() !== toolName.toLowerCase(),
    ).length;
  }

  // How many acts this run has performed on a scope that were not Safe: what a look at that scope
  // would see has changed that many times since the run began (SPEC.md 4.9, v1.14). Counted from
  // what the run performed, so it holds on every protocol, not only the one that carries exchanges.
  public writesTo(scope: string): number {
    return this.performed.filter(
      (performed) => performed.riskLevel !== undefined && performed.riskLevel !== "Safe" && performed.scope === scope,
    ).length;
  }

  // The next record number for this run, monotonic from zero, and the process number within
  // the current step, restarted when a step begins.
  public nextSequence(): number {
    return this.sequence++;
  }

  public nextProcessIndex(): number {
    return this.processIndex++;
  }

  public resetProcessIndex(): void {
    this.processIndex = 0;
  }
}

// A change is an act whose risk was said and was not Safe: a write, a command, a send.
function isChange(effect: PerformedEffect): boolean {
  return effect.riskLevel !== undefined && effect.riskLevel !== "Safe";
}

function grantKey(toolName: string, scope: string): string {
  return `${toolName.toLowerCase()} ${scope}`;
}

function freshId(): string {
  return randomUUID().replace(/-/g, "");
}
