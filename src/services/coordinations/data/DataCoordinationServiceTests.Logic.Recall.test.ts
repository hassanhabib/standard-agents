import { describe, expect, it } from "vitest";

import { createResolvedInference } from "../../../models/brokers/generators/ResolvedInference.js";
import { createDataCoordinationServiceTests, createRandomContext, createRandomString, verifyNoOtherCalls } from "./DataCoordinationServiceTests.js";

describe("DataCoordinationService recall logic", () => {
  it("ShouldRecallAsync", async () => {
    // given
    const { retrievalOrchestrationServiceMock, recollectionOrchestrationServiceMock, loggingBrokerMock, dataCoordinationService } =
      createDataCoordinationServiceTests();

    const context = createRandomContext();
    const instructions = createRandomString();
    const memories = [createRandomString()];
    const passages = [createRandomString(), createRandomString()];
    const knowledge = passages.map((passage) => ({ text: passage, score: null, source: "" }));
    retrievalOrchestrationServiceMock.retrieveInstructions.mockResolvedValue(instructions);
    recollectionOrchestrationServiceMock.recallMemories.mockResolvedValue(memories);
    retrievalOrchestrationServiceMock.retrieveGrounding.mockResolvedValue(knowledge);

    const expectedContext = {
      ...context,
      systemPrompt: instructions,
      observations: [...context.observations, ...memories, ...passages],
    };

    // when
    const actualContext = await dataCoordinationService.recall(context);

    // then
    expect(actualContext).toEqual(expectedContext);
    expect(retrievalOrchestrationServiceMock.retrieveInstructions).toHaveBeenCalledWith(context.route, context.prompt);
    expect(retrievalOrchestrationServiceMock.retrieveGrounding).toHaveBeenCalledWith(context.prompt);
    expect(loggingBrokerMock.logPayload).toHaveBeenNthCalledWith(1, "Data", "Received prompt", context.prompt, false);
    expect(loggingBrokerMock.logPayload).toHaveBeenNthCalledWith(2, "Data", "System prompt sent to Decision", instructions, true);
    verifyNoOtherCalls(retrievalOrchestrationServiceMock, { retrieveInstructions: 1, retrieveGrounding: 1 });
    verifyNoOtherCalls(recollectionOrchestrationServiceMock, { recallMemories: 1 });
    verifyNoOtherCalls(loggingBrokerMock, { logPayload: 2 });
  });

  it("ShouldRecordEachRecalledSourceOnceInTheOrderFirstRecalledAsync", async () => {
    // given
    const { retrievalOrchestrationServiceMock, recollectionOrchestrationServiceMock, dataCoordinationService } =
      createDataCoordinationServiceTests();

    const earlierSource = createRandomString();
    const firstSource = createRandomString();
    const secondSource = createRandomString();
    const context = { ...createRandomContext(), groundingSources: [earlierSource] };

    const knowledge = [
      { text: createRandomString(), score: 0.9, source: firstSource },
      { text: createRandomString(), score: null, source: "" },
      { text: createRandomString(), score: 0.7, source: earlierSource },
      { text: createRandomString(), score: 0.6, source: firstSource },
      { text: createRandomString(), score: 0.5, source: secondSource },
    ];

    retrievalOrchestrationServiceMock.retrieveInstructions.mockResolvedValue(createRandomString());
    recollectionOrchestrationServiceMock.recallMemories.mockResolvedValue([]);
    retrievalOrchestrationServiceMock.retrieveGrounding.mockResolvedValue(knowledge);

    // when
    const actualContext = await dataCoordinationService.recall(context);

    // then
    expect(actualContext.groundingSources).toEqual([earlierSource, firstSource, secondSource]);
    expect(actualContext.observations).toEqual([...context.observations, ...knowledge.map((result) => result.text)]);
  });

  it("ShouldAppendCallerVocabularyOnRecallIfInferenceCarriesCallerToolsAsync", async () => {
    // given
    const { retrievalOrchestrationServiceMock, recollectionOrchestrationServiceMock, loggingBrokerMock, dataCoordinationService } =
      createDataCoordinationServiceTests();

    const callerTool = { name: createRandomString(), description: createRandomString(), parametersJson: "{}" };
    const context = { ...createRandomContext(), inference: { ...createResolvedInference(), callerTools: [callerTool] } };
    const instructions = createRandomString();
    retrievalOrchestrationServiceMock.retrieveInstructions.mockResolvedValue(instructions);
    recollectionOrchestrationServiceMock.recallMemories.mockResolvedValue([]);
    retrievalOrchestrationServiceMock.retrieveGrounding.mockResolvedValue([]);

    const expectedSystemPrompt =
      `${instructions}\n\nThe caller also accepts these tool calls. Invoke them exactly like tools; ` +
      `the caller executes them, not you:\n- ${callerTool.name}: ${callerTool.description} parameters: {}`;

    // when
    const actualContext = await dataCoordinationService.recall(context);

    // then
    expect(actualContext.systemPrompt).toBe(expectedSystemPrompt);
    expect(loggingBrokerMock.logPayload).toHaveBeenNthCalledWith(2, "Data", "System prompt sent to Decision", expectedSystemPrompt, true);
  });

  it("ShouldRecallInstructionsForTheTaskAndTheConversationSoFarAsync", async () => {
    // given
    // A follow-up ("add a quote at the end") names nothing a skill is about; the conversation it
    // belongs to does, so the earlier asks choose the skills too.
    const { retrievalOrchestrationServiceMock, recollectionOrchestrationServiceMock, dataCoordinationService } =
      createDataCoordinationServiceTests();

    const earlierPrompt = createRandomString();
    const context = { ...createRandomContext(), history: [{ prompt: earlierPrompt, answer: createRandomString(), exchanges: [] }] };
    const expectedTask = `${earlierPrompt}\n${context.prompt}`;
    retrievalOrchestrationServiceMock.retrieveInstructions.mockResolvedValue(createRandomString());
    recollectionOrchestrationServiceMock.recallMemories.mockResolvedValue([]);
    retrievalOrchestrationServiceMock.retrieveGrounding.mockResolvedValue([]);

    // when
    await dataCoordinationService.recall(context);

    // then
    expect(retrievalOrchestrationServiceMock.retrieveInstructions).toHaveBeenCalledWith(context.route, expectedTask);
  });

});
