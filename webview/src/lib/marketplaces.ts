export interface CuratedMarketplace {
  id: string;
  name: string;
  source: string;
  owner: string;
  official: boolean;
  description: string;
  highlights: string[];
  href: string;
}

/**
 * Public, free Claude-style plugin/skill marketplaces whose `marketplace.json`
 * was verified during implementation. They are third-party content; installing
 * does not execute plugin code, but instructions remain untrusted context.
 */
export const CURATED_MARKETPLACES: CuratedMarketplace[] = [
  {
    id: 'claude-code-plugins',
    name: 'claude-code-plugins',
    source: 'anthropics/claude-code',
    owner: 'Anthropic',
    official: true,
    description: "Anthropic's official Claude Code plugins marketplace: code review, feature development, frontend design, security guidance, plugin dev, commit commands and more.",
    highlights: ['code-review', 'feature-dev', 'frontend-design', 'security-guidance', 'plugin-dev'],
    href: 'https://github.com/anthropics/claude-code',
  },
  {
    id: 'anthropic-agent-skills',
    name: 'anthropic-agent-skills',
    source: 'anthropics/skills',
    owner: 'Anthropic',
    official: true,
    description: 'Official example Agent Skills: document processing (xlsx/docx/pptx/pdf), frontend design, webapp testing, MCP building, skill creator, and more.',
    highlights: ['document-skills', 'example-skills', 'claude-api', 'skill-creator', 'webapp-testing'],
    href: 'https://github.com/anthropics/skills',
  },
  {
    id: 'claude-code-skills',
    name: 'claude-code-skills',
    source: 'alirezarezvani/claude-skills',
    owner: 'Alireza Rezvani',
    official: false,
    description: 'Large community marketplace with hundreds of skills/plugins across engineering, marketing, product, leadership, compliance, finance, research and productivity.',
    highlights: ['engineering-skills', 'marketing-skills', 'product-skills', 'c-level-skills', 'finance-skills'],
    href: 'https://github.com/alirezarezvani/claude-skills',
  },
  {
    id: 'mhattingpete-claude-skills',
    name: 'mhattingpete-claude-skills',
    source: 'mhattingpete/claude-skills-marketplace',
    owner: 'mhattingpete',
    official: false,
    description: 'Curated engineering workflow skills: git operations, test fixing, code review, feature planning, visual documentation and code manipulation.',
    highlights: ['engineering-workflow-skills', 'visual-documentation-skills', 'productivity-skills', 'code-operations-skills'],
    href: 'https://github.com/mhattingpete/claude-skills-marketplace',
  },
  {
    id: 'daymade-skills',
    name: 'daymade-skills',
    source: 'daymade/claude-code-skills',
    owner: 'daymade',
    official: false,
    description: 'Large community marketplace covering GitHub ops, docs, audio, financial research, i18n, QA, security, macOS/iOS, visual QA and Claude Code operations.',
    highlights: ['github-ops', 'daymade-docs', 'daymade-audio', 'deep-research', 'frontend-visual-qa'],
    href: 'https://github.com/daymade/claude-code-skills',
  },
];
