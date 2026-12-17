import type { AnsatzDemo } from './ansatz-catalog.js';
import { foldAssemblyState } from './assembly.js';
import type { BinarySceneStore } from './bin-store.js';
import type { AssemblyInstance } from './client.js';
import type { DocumentRegistry } from './registry.js';
interface Dependencies {
    registry: DocumentRegistry;
    workspaceRoot: string;
    store: BinarySceneStore;
}
export declare function importAnsatzAssembly(deps: Dependencies, id: string, folderId?: string | null): Promise<{
    meta: import("./registry.js").DocMeta;
    demo: AnsatzDemo;
    triangles: number;
}>;
/** The v1 catalog provides the travel limits. The verified native document
 * already contains the solver model and the entity → instance mapping.
 * The integration check compares both with the published reference files. */
export declare function buildAnsatzMotion(demo: AnsatzDemo, state: ReturnType<typeof foldAssemblyState>): {
    tracking: {
        model: {
            entities: Array<{
                id: number;
                geometry: Record<string, unknown>;
            }>;
            constraints: import("./constraints.js").ConstraintEntry[];
            params?: import("ansatz-wasm/types/ansatz.js").SolveParams;
        };
        limits: {
            min: number;
            max: number;
            coordinate?: "rotation" | "slide" | undefined;
            joint_id: number;
        }[];
    };
    parts: {
        id: number;
        instance: string;
        bodyId: string;
    }[];
};
type Pose = Pick<AssemblyInstance, 'instanceId' | 'translate' | 'rotate'>;
export declare function previewAnsatzPose(deps: Dependencies, docId: string, drive: number, target: number, expectedVersion?: number): Promise<{
    applied: number;
    reached: boolean;
    opCount: number;
    basePoses: Pose[];
    poses: Pose[];
}>;
export declare function driveAnsatzAssembly(deps: Dependencies, docId: string, drive: number, target: number, expectedVersion?: number): Promise<{
    meta: import("./registry.js").DocMeta;
    demo: AnsatzDemo;
    triangles: number;
    applied: number;
    reached: boolean;
}>;
export {};
