export interface ApprovalRequest {
  title: string;
  message: string;
  paths: string[];
  reason?: string;
}

export type ApprovalFn = (request: ApprovalRequest) => Promise<boolean>;
