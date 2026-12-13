import { describe, expect, it } from "vitest";

import { HttpResponseException } from "../../../models/brokers/https/HttpResponseException.js";
import { createPromptRequest } from "../../../models/clients/agents/PromptRequest.js";
import { createAgentBudget } from "../../../models/coordinations/agents/AgentBudget.js";
import { AgentCoordinationDependencyException } from "../../../models/coordinations/agents/exceptions/AgentCoordinationDependencyException.js";
import { BrainDependencyException } from "../../../models/foundations/brains/exceptions/BrainDependencyException.js";
import { UnavailableBrainException } from "../../../models/foundations/brains/exceptions/UnavailableBrainException.js";
import { AgentRun } from "../../../models/loggings/AgentRun.js";
import { AgentOrchestrationDependencyException } from "../../../models/orchestrations/agents/exceptions/AgentOrchestrationDependencyException.js";
import type { AgentContext } from "../../../models/orchestrations/agents/AgentContext.js";
import {
  actedTool,
  collectEvents,
  createRandomString,
  createRunManagementServiceTests,
  expectSameExceptionAs,
  recalled,
  thoughtTool,
  verifyNoOtherCalls,
} from "./RunManagementServiceTests.js";

// SPEC.md 4.10 (v1.22): a run that changed something and then stopped, for any reason, says what it
// did, from the record of performed effects and never from the Brain. Watched live: a page of
// 25,943 characters sat on disk, the provider answered "model not available" three times, and the
// run ended failed and empty.

const UNAVAILABLE = "the model service is not available right now (503). Try again in a moment.";

function brainWentAway(): AgentOrchestrationDependencyException {
  return new AgentOrchestrationDependencyException(
    "Agent orchestration dependency error occurred, contact support.",
    new BrainDependencyException(
      "Brain dependency error occurred, contact support.",
      new UnavailableBrainException(UNAVAILABLE, new HttpResponseException(503, "")),
    ),
  );
}

// Direction performed a write: the record says so, the way the direction coordination writes it.
function wrote(context: AgentContext, scope: string | undefined, output: string): AgentContext {
  AgentRun.current()?.recordPerformed({
    toolName: context.directionType,
    arguments: context.payload,
    outcome: output,
    idempotencyKey: `${context.directionType}:${context.payload}`,
    riskLevel: "Sensitive",
    ...(scope === undefined ? {} : { scope }),
  });

  return actedTool(context, output);
}

describe("RunManagementService what was done", () => {
  it("ShouldEndAsAStopThatSaysWhatWasDoneWhenTheBrainFaultsAfterAChangeAsync", async () => {
    // given
    const { dataCoordinationServiceMock, decisionCoordinationServiceMock, directionCoordinationServiceMock, loggingBrokerMock, runManagementService } =
      createRunManagementServiceTests({ maxTurns: 5 });

    const expectedResult = `${UNAVAILABLE} What was done: write_file index.html.`;

    const expectedLoggedException = new AgentCoordinationDependencyException(
      "Agent coordination dependency error occurred, contact support.",
      brainWentAway().innerError,
    );

    const { events, emit } = collectEvents();
    let thoughts = 0;
    dataCoordinationServiceMock.retrieveRemoteTools.mockResolvedValue([]);
    dataCoordinationServiceMock.recall.mockImplementation(async (context) => recalled(context));

    decisionCoordinationServiceMock.think.mockImplementation(async (context) =>
      thoughts++ === 0 ? thoughtTool(context, "write_file", "index.html <html>hello</html>") : Promise.reject(brainWentAway()),
    );

    directionCoordinationServiceMock.act.mockImplementation(async (context) => wrote(context, "index.html", "written"));

    // when
    const actualOutcome = await runManagementService.runWithEvents(createPromptRequest(createRandomString()), emit);

    // then — a stop, not a thrown error: Failed, the fault's category and code, and what was done
    expect(actualOutcome).toEqual({
      result: expectedResult,
      status: "Failed",
      pendingEffect: null,
      failure: { category: "Dependency", code: "dependency_failed", message: expectedResult },
    });

    expect(events[events.length - 1]).toEqual({
      type: "Status",
      content: expectedResult,
      failure: { category: "Dependency", code: "dependency_failed", message: expectedResult },
    });

    expectSameExceptionAs(loggingBrokerMock.logError.mock.calls[0]?.[0], expectedLoggedException);
    verifyNoOtherCalls(directionCoordinationServiceMock, { act: 1 });
  });

  it("ShouldStillThrowWhenTheBrainFaultsBeforeAnyChangeAsync", async () => {
    // given
    const { dataCoordinationServiceMock, decisionCoordinationServiceMock, directionCoordinationServiceMock, runManagementService } =
      createRunManagementServiceTests({ maxTurns: 5 });

    dataCoordinationServiceMock.retrieveRemoteTools.mockResolvedValue([]);
    dataCoordinationServiceMock.recall.mockImplementation(async (context) => recalled(context));
    decisionCoordinationServiceMock.think.mockRejectedValue(brainWentAway());

    // when
    const actualException = await runManagementService.run(createPromptRequest(createRandomString())).then(() => undefined, (error: unknown) => error);

    // then — nothing was performed, so there is nothing to report and the door throws as it always did
    expect(actualException).toBeInstanceOf(AgentCoordinationDependencyException);
    verifyNoOtherCalls(directionCoordinationServiceMock);
  });

  it("ShouldSayWhatWasDoneWhenTheBudgetRunsOutAfterAChangeAsync", async () => {
    // given — one token is spent by the first turn, so the second boundary stops the run
    const { dataCoordinationServiceMock, decisionCoordinationServiceMock, directionCoordinationServiceMock, runManagementService } =
      createRunManagementServiceTests({ maxTurns: 5, budget: createAgentBudget({ maxTokens: 1 }) });

    const { events, emit } = collectEvents();
    dataCoordinationServiceMock.retrieveRemoteTools.mockResolvedValue([]);
    dataCoordinationServiceMock.recall.mockImplementation(async (context) => recalled(context));

    decisionCoordinationServiceMock.think.mockImplementation(async (context) => ({
      ...thoughtTool(context, "write_file", "page0.html <html/>"),
      promptTokens: 1,
      completionTokens: 0,
    }));

    directionCoordinationServiceMock.act.mockImplementation(async (context) => wrote(context, "page0.html", "written"));

    // when
    const actualOutcome = await runManagementService.runWithEvents(createPromptRequest(createRandomString()), emit);

    // then
    expect(actualOutcome.status).toBe("Failed");
    expect(actualOutcome.failure?.code).toBe("budget_exhausted");
    expect(actualOutcome.failure?.message).toBe(actualOutcome.result);
    expect(actualOutcome.result).toMatch(/What was done: write_file page0\.html\.$/);
    expect(events[events.length - 1]).toEqual({ type: "Status", content: actualOutcome.result, failure: actualOutcome.failure });
  });

  it("ShouldSayWhatWasDoneWhenTurnsRunOutAfterAChangeWithoutClaimingNothingWasDeliveredAsync", async () => {
    // given
    const { dataCoordinationServiceMock, decisionCoordinationServiceMock, directionCoordinationServiceMock, runManagementService } =
      createRunManagementServiceTests({ maxTurns: 2 });

    const { events, emit } = collectEvents();
    dataCoordinationServiceMock.retrieveRemoteTools.mockResolvedValue([]);
    dataCoordinationServiceMock.recall.mockImplementation(async (context) => recalled(context));
    decisionCoordinationServiceMock.think.mockImplementation(async (context) => thoughtTool(context, "write_file", "index.html <html/>"));
    directionCoordinationServiceMock.act.mockImplementation(async (context) => wrote(context, "index.html", "written"));

    // when
    const actualOutcome = await runManagementService.runWithEvents(createPromptRequest(createRandomString()), emit);

    // then — once per performed change, from the record
    expect(actualOutcome.status).toBe("Working");
    expect(actualOutcome.failure?.code).toBe("turns_exhausted");
    expect(actualOutcome.result).toMatch(/What was done: write_file index\.html; write_file index\.html\.$/);
    expect(actualOutcome.result).not.toContain("nothing was delivered");
    expect(events[events.length - 1]).toEqual({ type: "Status", content: actualOutcome.result, failure: actualOutcome.failure });
  });

  it("ShouldNeverReportAnArgumentOrAnOutputInWhatWasDoneAsync", async () => {
    // given — a tool that names no scope is reported by its name alone (SPEC.md 4.10, 4.9)
    const { dataCoordinationServiceMock, decisionCoordinationServiceMock, directionCoordinationServiceMock, runManagementService } =
      createRunManagementServiceTests({ maxTurns: 1 });

    dataCoordinationServiceMock.retrieveRemoteTools.mockResolvedValue([]);
    dataCoordinationServiceMock.recall.mockImplementation(async (context) => recalled(context));
    decisionCoordinationServiceMock.think.mockImplementation(async (context) => thoughtTool(context, "send_sms", "+15550100 card 4111 1111 1111 1111"));
    directionCoordinationServiceMock.act.mockImplementation(async (context) => wrote(context, undefined, "sent 4111"));

    // when
    const actualOutcome = await runManagementService.run(createPromptRequest(createRandomString()));

    // then
    expect(actualOutcome.result).toMatch(/What was done: send_sms\.$/);
    expect(actualOutcome.result).not.toContain("4111");
    expect(actualOutcome.result).not.toContain("+1555");
  });

  it("ShouldSayNothingMoreWhenTheRunChangedNothingAsync", async () => {
    // given — a Safe look is not a change
    const { dataCoordinationServiceMock, decisionCoordinationServiceMock, directionCoordinationServiceMock, runManagementService } =
      createRunManagementServiceTests({ maxTurns: 1 });

    dataCoordinationServiceMock.retrieveRemoteTools.mockResolvedValue([]);
    dataCoordinationServiceMock.recall.mockImplementation(async (context) => recalled(context));
    decisionCoordinationServiceMock.think.mockImplementation(async (context) => thoughtTool(context, "read_file", "index.html"));

    directionCoordinationServiceMock.act.mockImplementation(async (context) => {
      AgentRun.current()?.recordPerformed({
        toolName: context.directionType,
        arguments: context.payload,
        outcome: "the page",
        idempotencyKey: "read_file:index.html",
        riskLevel: "Safe",
        scope: "index.html",
      });

      return actedTool(context, "the page");
    });

    // when
    const actualOutcome = await runManagementService.run(createPromptRequest(createRandomString()));

    // then
    expect(actualOutcome.failure?.code).toBe("turns_exhausted");
    expect(actualOutcome.result).toBe("I ran out of turns before an answer was ready; nothing was delivered.");
  });
});
