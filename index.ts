import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerSessionTools } from "./src/session-tools.ts";
import { createStatusController } from "./src/status.ts";
import { createEditPermissionsTool } from "./src/tool.ts";
import { registerWriteGuard } from "./src/write-guard.ts";

export default function (pi: ExtensionAPI): void {
  const status = createStatusController();
  pi.registerTool(createEditPermissionsTool());
  registerWriteGuard(pi, status);
  registerSessionTools(pi, { status });
}
