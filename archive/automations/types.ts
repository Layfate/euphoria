}

/* ---------- automations ---------- */

export type TriggerKind = 'manual' | 'interval' | 'daily' | 'weekdays' | 'weekly' | 'folder';

export interface AutomationTrigger {
  kind: TriggerKind;
  minutes?: number; // interval
  time?: string; // HH:MM for daily / weekdays / weekly
  day?: number; // 0=Sun..6=Sat for weekly
  folder?: string; // folder trigger
  pattern?: string; // e.g. "*.pdf, *.png"
}

export interface Automation {
  id: string;
  name: string;
  description?: string;
  accountId: string;
  cwd: string;
  prompt: string;
  trigger: AutomationTrigger;
  access: 'read' | 'edit' | 'full';
  outputDir?: string;
  notify: boolean;
  timeoutMin: number;
  enabled: boolean;
  template?: string;
  createdAt: number;
  lastRunAt?: number;
  /** computed for the UI */
  nextRun?: number | null;
  running?: boolean;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  name: string;
  startedAt: number;
  endedAt?: number;
  status: 'running' | 'ok' | 'fail' | 'cancelled';
  trigger: string;
  exitCode?: number;
  outputFile?: string;
  excerpt?: string;
  error?: string;
}

export interface AutomationTemplate {
  id: string;
  name: string;
  description: string;
  trigger: AutomationTrigger;
  access: Automation['access'];
  prompt: string;
}
