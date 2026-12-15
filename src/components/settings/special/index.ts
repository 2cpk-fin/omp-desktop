// Settings whose value is too structured for a generic editor. SettingRow looks keys up here first.
import type { ComponentType } from "react";
import type { SpecialEditorProps } from "../../../settings/types";
import { AgentModelsEditor, ModelRolesEditor } from "./ModelRoles";
import { BashPatternsEditor, ToolApprovalEditor } from "./Approvals";

export const SPECIAL: Record<string, ComponentType<SpecialEditorProps>> = {
  modelRoles: ModelRolesEditor,
  "task.agentModelOverrides": AgentModelsEditor,
  "tools.approval": ToolApprovalEditor,
  "bash.patterns": BashPatternsEditor,
};
