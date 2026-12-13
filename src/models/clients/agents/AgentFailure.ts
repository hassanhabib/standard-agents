// Why a run ended Failed, in a shape a caller can act on. Additive over the reference and
// unasserted by the vectors: code is a framework code, and the inner error beneath the outcome
// carries the provider's status and body.
export type AgentFailureCode =
  | "cancelled"
  | "budget_exhausted"
  | "turns_exhausted"
  | "going_in_circles"
  | "no_progress"
  | "content_filter"
  // Something the run depends on (the brain, a tool server, a store) failed after the run had
  // already changed something, and the run ended as a stop saying what it did (SPEC.md 4.10,
  // 4.14.3, v1.22); and the same for any other fault.
  | "dependency_failed"
  | "run_failed";

export type AgentFailureCategory =
  | "Validation"
  | "DependencyValidation"
  | "Dependency"
  | "Service";

export interface AgentFailure {
  readonly category: AgentFailureCategory;
  readonly code: AgentFailureCode;
  readonly message: string;
}
