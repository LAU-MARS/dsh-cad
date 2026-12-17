import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ModelToolDeps } from './cad-model.js';
export declare function createAnsatzTools(deps: ModelToolDeps, sessionKey: (exec: unknown) => string): ToolDefinition[];
