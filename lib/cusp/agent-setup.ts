/**
 * "Let your agent set it up": the one line a provider gives their own coding agent, and how each agent takes it.
 * The agent follows public/provider.md (also public/skills/cusp-provider/SKILL.md), which uses cusp-node's
 * non-interactive flags (quickstart --dry-run --json --provider). Shared by the provider console and the site.
 */
/** The provider section of the agents hub; https://cusp.fi/provider.md serves the same text. */
export const PROVIDER_GUIDE_URL = "https://cusp.fi/cusp-agents/providers.md";
export const PROVIDER_SKILL_URL = "https://cusp.fi/skills/cusp-provider/SKILL.md";
export const AGENT_PROMPT = `Set up a CUSP provider node on this machine: follow ${PROVIDER_GUIDE_URL}`;

export type AgentId = "claude" | "codex" | "cursor" | "gemini" | "other";

export interface AgentWay {
  id: AgentId;
  name: string;
  /** One-colour mark in public/logos/agents (drawn in the text colour), or null for a plain glyph. */
  logo: string | null;
  /** What to do, in order: a sentence, and the exact text to paste or run when there is one. */
  steps: { text: string; code?: string; label?: string }[];
}

const skillInstall = (dir: string) => `mkdir -p ${dir}/skills/cusp-provider && curl -fsSL ${PROVIDER_SKILL_URL} -o ${dir}/skills/cusp-provider/SKILL.md`;

export const AGENT_WAYS: AgentWay[] = [
  {
    id: "claude",
    name: "Claude Code",
    logo: "/logos/agents/claude.svg",
    steps: [
      { text: "Run it in the folder you work in:", code: `claude "${AGENT_PROMPT}"`, label: "shell" },
      { text: "Or install the skill once, then ask Claude Code to set up a CUSP provider node:", code: skillInstall("~/.claude"), label: "shell" },
    ],
  },
  {
    id: "codex",
    name: "Codex",
    logo: null,
    steps: [
      { text: "Run it in the folder you work in:", code: `codex "${AGENT_PROMPT}"`, label: "shell" },
      { text: "Or install the skill once, then ask Codex to set up a CUSP provider node:", code: skillInstall("~/.codex"), label: "shell" },
    ],
  },
  {
    id: "cursor",
    name: "Cursor",
    logo: "/logos/agents/cursor.svg",
    steps: [{ text: "Open the Agent chat, paste the prompt and send it. Approve each command as it asks.", code: AGENT_PROMPT, label: "prompt" }],
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    logo: "/logos/agents/googlegemini.svg",
    steps: [{ text: "Start gemini in a terminal, then paste the prompt:", code: AGENT_PROMPT, label: "prompt" }],
  },
  {
    id: "other",
    name: "Any agent",
    logo: null,
    steps: [{ text: "Windsurf, Cline, Goose or any agent that can run shell commands: paste the prompt.", code: AGENT_PROMPT, label: "prompt" }],
  },
];

/** What the agent does, and what it never does without the owner. */
export const AGENT_WILL = [
  "Install cusp-node after checking its release signature",
  "Find models already on your machine, or a file you point to",
  "Show you the plan, start the node and run the admission checks",
  "Give you your dashboard link",
];

export const AGENT_WONT = [
  "Ask for your private key or seed phrase: your wallet is linked by address",
  "Install, download, rent a GPU or stake without your yes",
];
