import type { MotionSession } from 'ansatz-wasm';
import type { SolveReport } from 'ansatz-wasm/types/ansatz.js';
export type AnsatzSolveReport = SolveReport;
/**
 * Resolve the wasm solver package directory, or null when none is present.
 * The npm dependency wins, so `npm install ansatz-wasm@latest` takes effect.
 */
export declare function resolveAnsatzWasmDir(explicit?: string): string | null;
/** Whether the solver is available (diagnostics/tests). */
export declare function ansatzAvailable(): boolean;
/** Solve one model with the wasm solver. */
export declare function solveModel(model: unknown, options?: {
    wasmDir?: string;
}): Promise<AnsatzSolveReport>;
/** Start continuous tracking. The caller owns the session and must free it in a finally block. */
export declare function createMotionSession(input: unknown): MotionSession;
/** Solver version string, or null when the solver is unavailable. */
export declare function ansatzVersion(options?: {
    wasmDir?: string;
}): string | null;
