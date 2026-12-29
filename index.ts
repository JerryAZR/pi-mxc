import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerSessionTools } from "./src/session-tools.ts";
import { createEditPermissionsTool } from "./src/tool.ts";
import { registerWriteGuard } from "./src/write-guard.ts";

export default function (pi: ExtensionAPI): void {
  pi.registerTool(createEditPermissionsTool());
  registerWriteGuard(pi);
  registerSessionTools(pi);
}
