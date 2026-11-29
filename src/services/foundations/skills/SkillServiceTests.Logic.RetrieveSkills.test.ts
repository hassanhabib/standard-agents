import { describe, expect, it } from "vitest";

import { createRandomSkill, createSkillServiceTests, verifyNoOtherCalls } from "./SkillServiceTests.js";

describe("SkillService retrieveSkills logic", () => {
  it("ShouldRetrieveSkillsAsync", async () => {
    // given
    const { skillBrokerMock, loggingBrokerMock, skillService } = createSkillServiceTests();
    const retrievedSkill = createRandomSkill("00-skill.md");
    const expectedSkills = retrievedSkill.content;
    skillBrokerMock.selectSkills.mockResolvedValue([retrievedSkill]);

    // when
    const actualSkills = await skillService.retrieveSkills();

    // then
    expect(actualSkills).toBe(expectedSkills);
    verifyNoOtherCalls(skillBrokerMock, { selectSkills: 1 });
    verifyNoOtherCalls(loggingBrokerMock);
  });

  it("ShouldComposeSkillsInNameOrderAsync", async () => {
    // given
    const { skillBrokerMock, loggingBrokerMock, skillService } = createSkillServiceTests();
    const firstSkill = createRandomSkill("a-first.md");
    const secondSkill = createRandomSkill("b-second.md");
    const expectedSkills = [firstSkill.content, secondSkill.content].join("\n\n");
    skillBrokerMock.selectSkills.mockResolvedValue([secondSkill, firstSkill]);

    // when
    const actualSkills = await skillService.retrieveSkills();

    // then
    expect(actualSkills).toBe(expectedSkills);
    verifyNoOtherCalls(skillBrokerMock, { selectSkills: 1 });
    verifyNoOtherCalls(loggingBrokerMock);
  });

  it("ShouldRetrieveOnlyRoutedSkillWhenRouteIsGivenAsync", async () => {
    // given
    const { skillBrokerMock, loggingBrokerMock, skillService } = createSkillServiceTests();
    const identitySkill = createRandomSkill("identity-skill.md");
    const calculatorSkill = createRandomSkill("calculator-skill/SKILL.md");
    skillBrokerMock.selectSkills.mockResolvedValue([identitySkill, calculatorSkill]);

    // when
    const actualSkills = await skillService.retrieveSkills("calculator");

    // then
    expect(actualSkills).toBe(calculatorSkill.content);
    verifyNoOtherCalls(skillBrokerMock, { selectSkills: 1 });
    verifyNoOtherCalls(loggingBrokerMock);
  });

  it("ShouldRetrieveSkillCatalogAsync", async () => {
    // given
    const { skillBrokerMock, loggingBrokerMock, skillService } = createSkillServiceTests();
    const describedSkill = { ...createRandomSkill("b-described.md"), description: "Describes itself." };
    const undescribedSkill = createRandomSkill("a-silent.md");
    const expectedCatalog = `- ${describedSkill.name}: ${describedSkill.description}`;
    skillBrokerMock.selectSkills.mockResolvedValue([describedSkill, undescribedSkill]);

    // when
    const actualCatalog = await skillService.retrieveSkillCatalog();

    // then
    expect(actualCatalog).toBe(expectedCatalog);
    verifyNoOtherCalls(skillBrokerMock, { selectSkills: 1 });
    verifyNoOtherCalls(loggingBrokerMock);
  });

  it("ShouldRetrieveOnlySkillsRelevantToTheTaskAsync", async () => {
    // given
    // A described skill is in the catalog, so it is chosen; an undescribed one is the agent's own
    // standing instructions and always rides. Watched live: a C# skill rode along on a request for
    // a website, and the model fell back on it under pressure and answered with a C# plan.
    const { skillBrokerMock, loggingBrokerMock, skillService } = createSkillServiceTests();
    const standingSkill = createRandomSkill("a-standing.md");
    const codeSkill = { ...createRandomSkill("b-code.md"), description: "Build a C# console app with brokers and services." };
    const webSkill = { ...createRandomSkill("c-web.md"), description: "Design a website: pages, styles and scripts." };
    const expectedSkills = [standingSkill.content, webSkill.content].join("\n\n");
    skillBrokerMock.selectSkills.mockResolvedValue([codeSkill, webSkill, standingSkill]);

    // when
    const actualSkills = await skillService.retrieveSkills("", "Design a website about hope in this folder.");

    // then
    expect(actualSkills).toBe(expectedSkills);
    verifyNoOtherCalls(skillBrokerMock, { selectSkills: 1 });
    verifyNoOtherCalls(loggingBrokerMock);
  });

});
