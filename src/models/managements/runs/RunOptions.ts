import type { AgentBudget } from "../../coordinations/agents/AgentBudget.js";
import type { PrincipalResolver } from "../../coordinations/agents/PrincipalResolver.js";
import type { ToolNarration } from "../../coordinations/agents/ToolNarration.js";
import type { ToolSelector } from "../../coordinations/agents/ToolSelector.js";

// What the deployment established, snapshotted at composition so precedence can be resolved at
// the top of each run. A null knob means the host expressed no opinion, which is exactly what
// lets a request's value take effect (SPEC.md 4.13).
export interface RunOptions {
  readonly maxTurns: number;
  readonly maxHistoryTurns: number;

  // How many times a run may ask for the same act, with the same arguments, before the loop ends
  // it. The run-once perimeter answers the second ask with a replay and a note, and the third
  // with the note alone; a model still asking after that is going in circles, and a turn cap of
  // sixty-four is sixty turns of the same question. Above the default turn cap, so a deployment
  // on the default never meets this and the cap stays the loop's first breaker.
  readonly identicalCallLimit: number;

  // How many looks (Safe acts) a run may take after its last change before the loop tells it to
  // answer or change something, and twice that before it ends the run. Varied looks are never a
  // repeat, so the circles bound cannot see a run re-checking finished work (v1.20).
  readonly idleLookLimit: number;

  // How many times a run may look at the same place (one scope) while nothing changes before it
  // is told what it has, and twice that before the run ends. Applies before the first change as
  // well: forty reads of two files at different offsets is no progress at any point (v1.20).
  readonly repeatLookLimit: number;
  readonly budget: AgentBudget | null;
  readonly screenToolOutput: boolean;
  readonly contractSchema: string | null;
  readonly configuredTemperature: number | null;
  readonly configuredMaxTokens: number | null;
  readonly configuredToolNames: readonly string[];
  readonly describedToolNames: readonly string[];
  readonly toolNarrations: ReadonlyMap<string, ToolNarration>;
  readonly toolSelector: ToolSelector | null;
  readonly principalResolver: PrincipalResolver | null;

  // Citation (SPEC.md 4.2, v1.18): what the deployment configured, null when it expressed no
  // opinion, and what each citation line starts with.
  readonly configuredCiteKnowledge: boolean | null;
  readonly knowledgeCitationPrefix: string;
}

export const DEFAULT_MAX_TURNS = 7;
export const DEFAULT_MAX_HISTORY_TURNS = 20;
export const DEFAULT_IDENTICAL_CALL_LIMIT = 8;
export const DEFAULT_IDLE_LOOK_LIMIT = 8;
export const DEFAULT_REPEAT_LOOK_LIMIT = 4;
export const DEFAULT_KNOWLEDGE_CITATION_PREFIX = "Source: ";

export function createRunOptions(overrides: Partial<RunOptions> = {}): RunOptions {
  return {
    maxTurns: DEFAULT_MAX_TURNS,
    maxHistoryTurns: DEFAULT_MAX_HISTORY_TURNS,
    identicalCallLimit: DEFAULT_IDENTICAL_CALL_LIMIT,
    idleLookLimit: DEFAULT_IDLE_LOOK_LIMIT,
    repeatLookLimit: DEFAULT_REPEAT_LOOK_LIMIT,
    budget: null,
    screenToolOutput: false,
    contractSchema: null,
    configuredTemperature: null,
    configuredMaxTokens: null,
    configuredToolNames: [],
    describedToolNames: [],
    toolNarrations: new Map(),
    toolSelector: null,
    principalResolver: null,
    configuredCiteKnowledge: null,
    knowledgeCitationPrefix: DEFAULT_KNOWLEDGE_CITATION_PREFIX,
    ...overrides,
  };
}
