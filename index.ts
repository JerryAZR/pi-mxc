import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerSessionTools } from "./src/session-tools.ts";
import { createStatusController } from "./src/status.ts";
import {
  createRequestWriteAccessTool,
  createRevokeWriteAccessTool,
} from "./src/tool.ts";
import { registerWriteGuard } from "./src/write-guard.ts";

export default function (pi: ExtensionAPI): void {
  const status = createStatusController();
  pi.registerTool(createRequestWriteAccessTool());
  pi.registerTool(createRevokeWriteAccessTool());
  registerWriteGuard(pi, status);
  registerSessionTools(pi, { status });
}
