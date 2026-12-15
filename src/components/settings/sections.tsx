// The settings page's table of contents. SettingsPage renders the nav from this and the section a page id selects.
import { Blocks, Bot, Brain, Cable, FileText, FolderCog, FolderInput, Keyboard, KeyRound, Layers, MessageSquareText, Monitor, Palette, Plug, ScrollText, SlidersHorizontal, SquareTerminal, Wrench, type LucideIcon } from "lucide-react";
import { TABS } from "../../settings/curation";
import type { SectionGroup } from "../../settings/types";
import { Accounts } from "./Accounts";
import { General } from "./General";
import { Import } from "./Import";
import { Instructions } from "./Instructions";
import { Mcp } from "./Mcp";
import { OmpSettingsTab } from "./OmpSettingsTab";
import { Skills } from "./Skills";
import { SystemPrompt } from "./SystemPrompt";
import { Theme } from "./Theme";

const icon = (Icon: LucideIcon) => <Icon size={16} strokeWidth={1.75} aria-hidden />;

const TAB_ICONS: Record<string, LucideIcon> = {
  model: Bot,
  interaction: Keyboard,
  context: Layers,
  memory: Brain,
  tools: Wrench,
  tasks: Blocks,
  shell: SquareTerminal,
  files: FolderCog,
  providers: Cable,
  appearance: Monitor,
  internal: SlidersHorizontal,
};

/** Page id of an omp settings tab. */
export const tabSectionId = (tab: string) => `cfg:${tab}`;

export const SECTION_GROUPS: SectionGroup[] = [
  {
    title: "App",
    sections: [
      { id: "general", label: "General", icon: icon(MessageSquareText), render: () => <General /> },
      { id: "accounts", label: "Accounts", icon: icon(KeyRound), render: () => <Accounts /> },
      { id: "theme", label: "Theme", icon: icon(Palette), render: () => <Theme /> },
    ],
  },
  {
    title: "Agent",
    sections: [
      { id: "skills", label: "Skills", icon: icon(ScrollText), render: () => <Skills /> },
      { id: "instructions", label: "Instructions", icon: icon(FileText), render: () => <Instructions /> },
      { id: "mcp", label: "MCP servers", icon: icon(Plug), render: () => <Mcp /> },
      { id: "prompt", label: "System prompt", icon: icon(MessageSquareText), render: () => <SystemPrompt /> },
      { id: "import", label: "Import", icon: icon(FolderInput), render: () => <Import /> },
    ],
  },
  {
    title: "omp settings",
    sections: TABS.map((t) => ({ id: tabSectionId(t.tab), label: t.title, icon: icon(TAB_ICONS[t.tab] ?? SlidersHorizontal), render: () => <OmpSettingsTab tab={t.tab} /> })),
  },
];

export const findSection = (id: string) => SECTION_GROUPS.flatMap((g) => g.sections).find((s) => s.id === id);
