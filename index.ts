import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createEditPermissionsTool } from "./src/tool.ts";

export default function (pi: ExtensionAPI): void {
  pi.registerTool(createEditPermissionsTool());
}
