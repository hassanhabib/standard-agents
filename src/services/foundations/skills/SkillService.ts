import type { LoggingBroker } from "../../../brokers/loggings/LoggingBroker.js";
import type { SkillBroker } from "../../../brokers/skills/SkillBroker.js";
import type { Skill } from "../../../models/foundations/skills/Skill.js";
import { terms } from "../knowledges/KnowledgeService.Ranking.js";
import { createTryCatch, type TryCatch } from "./SkillService.Exceptions.js";

const SKILL_SEPARATOR = "\n\n";

// The Data nature's skill foundation (SPEC.md 4.2): one broker, the skills as the system prompt's
// instructions, with routing by name and the catalog for the {{skills}} marker.
export class SkillService {
  private readonly skillBroker: SkillBroker;
  private readonly loggingBroker: LoggingBroker;
  private readonly tryCatch: TryCatch;

  public constructor(skillBroker: SkillBroker, loggingBroker: LoggingBroker) {
    this.skillBroker = skillBroker;
    this.loggingBroker = loggingBroker;
    this.tryCatch = createTryCatch(this.loggingBroker);
  }

  // With a task, only the skills that fit it: a described skill is chosen by what it says it is
  // about, and an undescribed one is the agent's standing instructions and always rides (v1.21).
  public retrieveSkills(route = "", task: string | null = null): Promise<string> {
    return this.tryCatch(async () => {
      const skills = await this.skillBroker.selectSkills();
      const routed = routedSkills(orderedByName(skills), route);
      const selectedSkills = task === null ? routed : relevantSkills(routed, task);

      return selectedSkills.map((skill) => skill.content).join(SKILL_SEPARATOR);
    });
  }

  public retrieveSkillCatalog(): Promise<string> {
    return this.tryCatch(async () => {
      const skills = await this.skillBroker.selectSkills();

      const catalogEntries = orderedByName(skills)
        .filter((skill) => skill.description.trim().length > 0)
        .map((skill) => `- ${skill.name}: ${skill.description}`);

      return catalogEntries.join("\n");
    });
  }
}

function orderedByName(skills: readonly Skill[]): readonly Skill[] {
  return [...skills].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

// A described skill fits a task when what it says it is about shares a term with the task, by
// the same lexical terms knowledge is ranked by. Watched live: a C# skill rode along on a request
// for a website, and under pressure the model answered with a C# plan. A task that fits no
// described skill gets none of them, which is the point; the standing instructions remain.
function relevantSkills(skills: readonly Skill[], task: string): readonly Skill[] {
  const taskTerms = new Set(terms(task));

  return skills.filter((skill) => {
    if (skill.description.trim().length === 0) {
      return true;
    }

    return terms(`${skill.name} ${skill.description}`).some((term) => taskTerms.has(term));
  });
}

// A route narrows the skills to the ones whose name carries it; a route nothing matches leaves
// the whole set, so a bad route degrades to the default rather than to silence.
function routedSkills(skills: readonly Skill[], route: string): readonly Skill[] {
  if (route.trim().length === 0) {
    return skills;
  }

  const matching = skills.filter((skill) => skill.name.toLowerCase().includes(route.toLowerCase()));

  return matching.length > 0 ? matching : skills;
}
