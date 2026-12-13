import type { LoggingBroker } from "../../../brokers/loggings/LoggingBroker.js";
import type { AgentFailure, AgentFailureCategory, AgentFailureCode } from "../../../models/clients/agents/AgentFailure.js";
import { AgentCoordinationDependencyException } from "../../../models/coordinations/agents/exceptions/AgentCoordinationDependencyException.js";
import { AgentCoordinationDependencyValidationException } from "../../../models/coordinations/agents/exceptions/AgentCoordinationDependencyValidationException.js";
import { AgentCoordinationValidationException } from "../../../models/coordinations/agents/exceptions/AgentCoordinationValidationException.js";
import { InvalidAgentException } from "../../../models/coordinations/agents/exceptions/InvalidAgentException.js";
import { FailedRunManagementServiceException } from "../../../models/managements/runs/exceptions/FailedRunManagementServiceException.js";
import { RunManagementServiceException } from "../../../models/managements/runs/exceptions/RunManagementServiceException.js";
import { AgentOrchestrationDependencyException } from "../../../models/orchestrations/agents/exceptions/AgentOrchestrationDependencyException.js";
import { AgentOrchestrationDependencyValidationException } from "../../../models/orchestrations/agents/exceptions/AgentOrchestrationDependencyValidationException.js";
import { AgentOrchestrationServiceException } from "../../../models/orchestrations/agents/exceptions/AgentOrchestrationServiceException.js";
import { AgentOrchestrationValidationException } from "../../../models/orchestrations/agents/exceptions/AgentOrchestrationValidationException.js";

// The exception partial: what the loop validates is its own; what the natures raise arrives in
// the orchestration family and is unwrapped and rewrapped into the coordination family the
// client sees; anything nobody categorised is this service failing.

export type TryCatch = <T>(routine: () => Promise<T>) => Promise<T>;

export function createTryCatch(loggingBroker: LoggingBroker): TryCatch {
  return async function tryCatch<T>(routine: () => Promise<T>): Promise<T> {
    try {
      return await routine();
    } catch (error: unknown) {
      throw await mapAndLogRunException(loggingBroker, error);
    }
  };
}

// The mapping itself, callable without a surrounding try: the loop needs it when a fault after a
// change becomes a stop rather than a thrown error (SPEC.md 4.10, v1.22), and the fault is still
// logged as the fault it was. One copy, so the two paths cannot grow different families.
export async function mapAndLogRunException(loggingBroker: LoggingBroker, error: unknown): Promise<Error> {
  if (error instanceof InvalidAgentException) {
    return await createAndLogValidationException(loggingBroker, error);
  }

  if (error instanceof AgentOrchestrationValidationException || error instanceof AgentOrchestrationDependencyValidationException) {
    return await createAndLogDependencyValidationException(loggingBroker, error.innerError);
  }

  if (error instanceof AgentOrchestrationDependencyException || error instanceof AgentOrchestrationServiceException) {
    return await createAndLogDependencyException(loggingBroker, error.innerError);
  }

  const failedRunManagementServiceException = new FailedRunManagementServiceException(
    "Failed run management service error occurred, contact support.",
    error instanceof Error ? error : new Error(String(error)),
  );

  return await createAndLogServiceException(loggingBroker, failedRunManagementServiceException);
}

// The failure a fault becomes when it ends a run that changed something (SPEC.md 3.6, 4.10,
// v1.22): the category every layer already chose, read off the mapped exception's name; the code a
// caller switches on; and the most specific sentence of the agent's own, the one at the bottom
// of the inner-error chain ("the model service is not available right now (503)").
export function failureOfFault(mapped: Error): AgentFailure {
  const category = categoryOf(mapped);
  const code: AgentFailureCode = category === "Dependency" || category === "DependencyValidation" ? "dependency_failed" : "run_failed";

  return { category, code, message: deepestOwnMessageOf(mapped) };
}

function categoryOf(mapped: Error): AgentFailureCategory {
  const name = mapped.constructor.name;

  if (name.endsWith("DependencyValidationException")) {
    return "DependencyValidation";
  }

  if (name.endsWith("ValidationException")) {
    return "Validation";
  }

  if (name.endsWith("DependencyException")) {
    return "Dependency";
  }

  return "Service";
}

// The bottom of the inner-error chain is the last word by this codebase's convention: a localized
// fault keeps its native cause as the cause and in its data, not as an inner error, so the walk
// ends on the sentence the framework wrote.
function deepestOwnMessageOf(mapped: Error): string {
  let deepest: Error = mapped;

  for (let inner = innerErrorOf(deepest); inner !== undefined; inner = innerErrorOf(deepest)) {
    deepest = inner;
  }

  return deepest.message;
}

function innerErrorOf(error: Error): Error | undefined {
  const inner: unknown = (error as { innerError?: unknown }).innerError;

  return inner instanceof Error ? inner : undefined;
}

async function createAndLogValidationException(
  loggingBroker: LoggingBroker,
  error: Error,
): Promise<AgentCoordinationValidationException> {
  const agentCoordinationValidationException = new AgentCoordinationValidationException(
    "Agent coordination validation error occurred, fix the error and try again.",
    error,
  );

  await loggingBroker.logError(agentCoordinationValidationException);

  return agentCoordinationValidationException;
}

async function createAndLogDependencyValidationException(
  loggingBroker: LoggingBroker,
  error: Error,
): Promise<AgentCoordinationDependencyValidationException> {
  const agentCoordinationDependencyValidationException = new AgentCoordinationDependencyValidationException(
    "Agent coordination dependency validation error occurred, fix the error and try again.",
    error,
  );

  await loggingBroker.logError(agentCoordinationDependencyValidationException);

  return agentCoordinationDependencyValidationException;
}

async function createAndLogDependencyException(
  loggingBroker: LoggingBroker,
  error: Error,
): Promise<AgentCoordinationDependencyException> {
  const agentCoordinationDependencyException = new AgentCoordinationDependencyException(
    "Agent coordination dependency error occurred, contact support.",
    error,
  );

  await loggingBroker.logError(agentCoordinationDependencyException);

  return agentCoordinationDependencyException;
}

async function createAndLogServiceException(
  loggingBroker: LoggingBroker,
  error: Error,
): Promise<RunManagementServiceException> {
  const runManagementServiceException = new RunManagementServiceException(
    "Run management service error occurred, contact support.",
    error,
  );

  await loggingBroker.logError(runManagementServiceException);

  return runManagementServiceException;
}
