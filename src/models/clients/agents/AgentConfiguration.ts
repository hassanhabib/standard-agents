import type { ApprovalBroker } from "../../../brokers/approvals/ApprovalBroker.js";
import type { ClassifierBroker } from "../../../brokers/classifiers/ClassifierBroker.js";
import type { ContractBroker } from "../../../brokers/contracts/ContractBroker.js";
import type { EffectLedgerBroker } from "../../../brokers/effects/EffectLedgerBroker.js";
import type { GeneratorBroker } from "../../../brokers/generators/GeneratorBroker.js";
import type { GeneratorBrokerV1 } from "../../../brokers/generators/GeneratorBrokerV1.js";
import type { KnowledgeBroker } from "../../../brokers/knowledges/KnowledgeBroker.js";
import type { SourcedKnowledgeBroker } from "../../../brokers/knowledges/SourcedKnowledgeBroker.js";
import type { LoggingBroker } from "../../../brokers/loggings/LoggingBroker.js";
import type { McpBroker } from "../../../brokers/mcps/McpBroker.js";
import type { MemoryBroker } from "../../../brokers/memorys/MemoryBroker.js";
import type { PolicyBroker } from "../../../brokers/policies/PolicyBroker.js";
import type { SessionBroker } from "../../../brokers/sessions/SessionBroker.js";
import type { SkillBroker } from "../../../brokers/skills/SkillBroker.js";
import type { UsageBroker } from "../../../brokers/usages/UsageBroker.js";
import type { VerifierBroker } from "../../../brokers/verifiers/VerifierBroker.js";
import type { Tool } from "../../../tools/Tool.js";
import type { AgentBudget } from "../../coordinations/agents/AgentBudget.js";
import type { PrincipalResolver } from "../../coordinations/agents/PrincipalResolver.js";
import type { ToolSelector } from "../../coordinations/agents/ToolSelector.js";
import type { PermissionMode } from "../../orchestrations/effects/PermissionMode.js";
import type { RiskLevel } from "../../orchestrations/effects/RiskLevel.js";
import { DEFAULT_ELISION_WINDOW } from "../../foundations/brains/NativeAsk.js";
import type { KnowledgeFolder } from "../../foundations/knowledges/KnowledgeFolder.js";
import { DEFAULT_IDENTICAL_CALL_LIMIT, DEFAULT_IDLE_LOOK_LIMIT, DEFAULT_KNOWLEDGE_CITATION_PREFIX, DEFAULT_REPEAT_LOOK_LIMIT, DEFAULT_MAX_HISTORY_TURNS, DEFAULT_MAX_TURNS } from "../../managements/runs/RunOptions.js";

// What the builder verbs recorded, before anything is composed (SPEC.md 4.8). A null broker
// means the host expressed no opinion and the composition supplies the not-configured one; an
// empty list means the same for what is listed. Mutable on purpose: it is the one record the
// verbs write and the composition reads, and nothing else holds it.
export interface AgentConfiguration {
  generatorBroker: GeneratorBroker | null;
  generatorBrokerV1: GeneratorBrokerV1 | null;
  configuredTemperature: number | null;
  configuredMaxTokens: number | null;
  skillSources: SkillBroker[];
  tools: Tool[];
  classifierBroker: ClassifierBroker | null;
  verifierBroker: VerifierBroker | null;
  contractBroker: ContractBroker | null;
  contractSchema: string;
  memoryBroker: MemoryBroker | null;
  knowledgeBroker: KnowledgeBroker | SourcedKnowledgeBroker | null;

  // The Local knowledge mode (SPEC.md 4.2): a folder read only when no knowledge broker was
  // configured, because a broker is the External mode and answers for itself.
  knowledgeFolder: KnowledgeFolder | null;
  sessionBroker: SessionBroker | null;
  maxHistoryTurns: number;
  mcpBroker: McpBroker | null;
  mcpSources: McpBroker[];
  policyBroker: PolicyBroker | null;
  allowedTools: string[] | null;
  approvalBroker: ApprovalBroker | null;
  approvalRequiredTools: string[];
  effectLedgerBroker: EffectLedgerBroker | null;
  effectLeaseMilliseconds: number;
  permissionMode: PermissionMode;
  declaredRisk: Map<string, RiskLevel>;
  principalResolver: PrincipalResolver | null;
  toolSelector: ToolSelector | null;
  enforceSelection: boolean;
  screenToolOutput: boolean;
  maxTurns: number;

  // How many times a run may ask for the same act before the loop ends it.
  identicalCallLimit: number;

  // How many looks a run may take after its last change before it is nudged (v1.20).
  idleLookLimit: number;

  // How many looks at one place with nothing changed before the run is nudged (v1.20).
  repeatLookLimit: number;

  // Whether a described skill reaches the prompt only when it fits the ask (v1.21).
  selectSkillsByRelevance: boolean;

  // Citation (SPEC.md 4.2, v1.18): null when the deployment expressed no opinion, and what each
  // citation line starts with.
  citeKnowledge: boolean | null;
  citationPrefix: string;

  // How many of the most recent calls a native turn sends whole. Older ones keep what they were
  // and lose what they returned.
  elisionWindow: number;
  budget: AgentBudget | null;
  usageBroker: UsageBroker | null;
  loggingBroker: LoggingBroker | null;
}

export const DEFAULT_EFFECT_LEASE_MILLISECONDS = 300_000;

export function createAgentConfiguration(): AgentConfiguration {
  return {
    generatorBroker: null,
    generatorBrokerV1: null,
    configuredTemperature: null,
    configuredMaxTokens: null,
    skillSources: [],
    tools: [],
    classifierBroker: null,
    verifierBroker: null,
    contractBroker: null,
    contractSchema: "",
    memoryBroker: null,
    knowledgeBroker: null,
    knowledgeFolder: null,
    sessionBroker: null,
    maxHistoryTurns: DEFAULT_MAX_HISTORY_TURNS,
    mcpBroker: null,
    mcpSources: [],
    policyBroker: null,
    allowedTools: null,
    approvalBroker: null,
    approvalRequiredTools: [],
    effectLedgerBroker: null,
    effectLeaseMilliseconds: DEFAULT_EFFECT_LEASE_MILLISECONDS,
    permissionMode: "Open",
    declaredRisk: new Map(),
    principalResolver: null,
    toolSelector: null,
    enforceSelection: false,
    screenToolOutput: false,
    maxTurns: DEFAULT_MAX_TURNS,
    identicalCallLimit: DEFAULT_IDENTICAL_CALL_LIMIT,
    idleLookLimit: DEFAULT_IDLE_LOOK_LIMIT,
    repeatLookLimit: DEFAULT_REPEAT_LOOK_LIMIT,
    selectSkillsByRelevance: false,
    citeKnowledge: null,
    citationPrefix: DEFAULT_KNOWLEDGE_CITATION_PREFIX,
    elisionWindow: DEFAULT_ELISION_WINDOW,
    budget: null,
    usageBroker: null,
    loggingBroker: null,
  };
}
