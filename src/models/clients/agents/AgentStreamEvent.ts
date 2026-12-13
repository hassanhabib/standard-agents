import type { AgentUsage } from "../../foundations/usages/AgentUsage.js";
import type { AgentFailure } from "./AgentFailure.js";
import type { AgentStreamEventType } from "./AgentStreamEventType.js";

export interface AgentStreamEvent {
  readonly type: AgentStreamEventType;
  readonly content: string;

  // The run's usage so far, on a Usage event, and absent on every other kind (SPEC.md 4.14.1).
  // Carried whole rather than only as the number in content, because a count is either reported
  // or estimated (SPEC.md 3.4) and the text cannot say which.
  readonly usage?: AgentUsage;

  // Why the run stopped, on the one Status event that reports a stop, and absent on every other
  // event (SPEC.md 3.6, 4.14, v1.22): the same record the outcome carries, so an exposer that reads
  // the stream can end it with the error the stop is, and a consumer can switch on the code.
  readonly failure?: AgentFailure;
}
