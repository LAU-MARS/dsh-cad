export interface WorkerMesh {
    name: string;
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
    vertexCount: number;
    triangleCount: number;
}
/** One placed reference of a body inside the assembly. */
export interface AssemblyInstance {
    instanceId: string;
    bodyId: string;
    name: string;
    translate: [number, number, number];
    rotate: [number, number, number];
}
/** One projected hidden-line drawing view (flat [x,y, x,y, …] polylines, mm). */
export interface DrawingView {
    name: string;
    visible: number[][];
    hidden: number[][];
}
export interface OpResult {
    bodyId?: string;
    name?: string;
    removed?: string[];
    edges?: number;
    mesh?: WorkerMesh;
    meshes?: Array<WorkerMesh & {
        bodyId: string;
    }>;
    bytes?: ArrayBuffer;
    volume?: number;
    /** Center of mass [x,y,z] (occt.ts backend). */
    centroid?: number[];
    deleted?: string;
    cleared?: boolean;
    views?: DrawingView[];
    instanceId?: string;
    instances?: AssemblyInstance[];
    /** Pattern op: the newly created copy bodies with their meshes. */
    created?: Array<{
        bodyId: string;
        name?: string;
        mesh?: WorkerMesh;
    }>;
    /** Mesh-only document export: no kernel shape is available. */
    meshExport?: boolean;
    /** Name of the sketch touched by a sketch op. */
    sketch?: string;
    /** Flat [x,y,z,…] display polyline of the sketch (sketch_set; occt.ts backend). */
    wire?: number[];
    /** Flat [x,y,z,…] TRUE vertex points of the sketch (corners/ends; circles carry none). */
    points?: number[];
    /** Triangulated enclosed region { positions, indices } (the translucent fill). */
    fill?: {
        positions: number[];
        indices: number[];
    };
    /** import_step structure probe: unique parts + placed leaves (no geometry). */
    stepStructure?: {
        parts: Array<{
            name: string;
            key: string;
        }>;
        leaves: Array<{
            part: number;
            name: string;
            translate: [number, number, number];
            rotate: [number, number, number];
        }>;
    };
}
export interface DrawingViewSpec {
    name: string;
    dir: [number, number, number];
    xDir: [number, number, number];
}
/** One loft section: a flat world-space loop, or a curve/profile section. */
export type LoftSection = number[] | {
    /** Flat [x,y,z, …] loop (polygon, or a smooth B-spline when `smooth`). */
    points?: number[];
    /** Flat [x,y,z, …] points interpolated by a closed B-spline. */
    through?: number[];
    /** 2D profile (flat [x,y,…], {start,segments}, or {circle}) in the section plane. */
    profile?: unknown;
    /** Plane origin for `profile` (default world origin). */
    at?: [number, number, number];
    /** Plane normal for `profile` (default +Z). */
    normal?: [number, number, number];
    /** In-plane X axis for `profile` (default world +X projected). */
    xAxis?: [number, number, number];
    /** Override the loft-level `smooth` flag for this section. */
    smooth?: boolean;
};
export type ModelOp = {
    kind: 'create_prim';
    bodyId: string;
    prim: string;
    params?: Record<string, unknown>;
    name?: string;
} | {
    kind: 'extrude_profile';
    bodyId: string;
    points?: number[];
    profile?: unknown;
    sketch?: string;
    height?: number;
    base?: number;
    name?: string;
} | {
    kind: 'loft';
    bodyId: string;
    sections: LoftSection[];
    solid?: boolean;
    ruled?: boolean;
    smooth?: boolean;
    name?: string;
} | {
    kind: 'revolve';
    bodyId: string;
    profile?: unknown;
    sketch?: string;
    angle?: number;
    axis?: [number, number, number];
    at?: [number, number, number];
    name?: string;
} | {
    kind: 'chamfer';
    target: string;
    distance: number;
} | {
    kind: 'shell';
    target: string;
    thickness: number;
    openNormals?: Array<[number, number, number]>;
    faces?: number[];
} | {
    kind: 'draft';
    target: string;
    angle: number;
    direction?: [number, number, number];
    faces?: number[];
} | {
    kind: 'pattern';
    target: string;
    mode: 'linear' | 'circular';
    count: number;
    delta?: [number, number, number];
    axis?: [number, number, number];
    at?: [number, number, number];
    angle?: number;
} | {
    kind: 'sweep';
    bodyId: string;
    profile?: unknown;
    sketch?: string;
    path: number[];
    name?: string;
} | {
    kind: 'boolean';
    op: 'fuse' | 'cut' | 'common';
    target: string;
    tools: string[];
} | {
    kind: 'fillet';
    target: string;
    radius: number;
} | {
    kind: 'transform';
    target: string;
    translate?: [number, number, number];
    rotate?: [number, number, number];
    mirror?: [number, number, number];
} | {
    kind: 'tessellate_all';
} | {
    kind: 'export';
    target: string;
    format: 'step' | 'stl';
} | {
    kind: 'volume';
    target: string;
} | {
    kind: 'delete';
    target: string;
} | {
    kind: 'reset';
} | {
    kind: 'drawing';
    target: string;
    views: DrawingViewSpec[];
    sceneViewId?: string;
    name?: string;
    paper?: 'A4' | 'A3';
} | {
    kind: 'assembly_insert';
    instanceId: string;
    bodyId: string;
    name?: string;
    translate?: [number, number, number];
    rotate?: [number, number, number];
} | {
    kind: 'assembly_transform';
    instanceId: string;
    translate?: [number, number, number];
    rotate?: [number, number, number];
} | {
    kind: 'assembly_remove';
    instanceId: string;
} | {
    kind: 'assembly_list';
} | {
    kind: 'assembly_joint';
    instanceId: string;
    label: string;
    /** Normalized JointSpec (validated on the main thread before posting). */
    joint: unknown;
} | {
    kind: 'assembly_connect';
    /** The child instance being placed. */
    instanceId: string;
    parent: string;
    parentLabel: string;
    childLabel: string;
    /** Merged into the parent joint's value at connect time (optional). */
    value?: unknown;
} | {
    kind: 'assembly_joint_value';
    instanceId: string;
    label: string;
    value: unknown;
} | {
    kind: 'assembly_explode';
    factor: number;
} | {
    kind: 'import_step';
    /** Sidecar asset path (workspace .dsh-cad/docs/assets/<hash>.step). */
    path: string;
    /** Assignments for the materialize phase (absent = structure probe). */
    bodies?: Array<{
        bodyId: string;
        name: string;
    }>;
    instances?: Array<{
        instanceId: string;
        bodyId: string;
        name: string;
        translate: [number, number, number];
        rotate: [number, number, number];
    }>;
} | {
    kind: 'constraints';
    model: {
        entities: unknown[];
        constraints: unknown[];
    };
} | {
    kind: 'export_assembly';
    format: 'step' | 'stl';
} | {
    kind: 'export_document';
    format: 'step' | 'stl';
} | {
    kind: 'import_mesh';
    /** Sidecar asset path (workspace .dsh-cad/docs/assets/<hash>.<ext>). */
    path: string;
    format: 'stl' | 'obj' | 'iges' | 'brep';
    bodyId: string;
    name?: string;
    /** The parsed mesh payload (main-thread conversion, embedded with the op). */
    mesh?: unknown;
} | {
    kind: 'sketch_set';
    name: string;
    profile: unknown;
} | {
    kind: 'sketch_delete';
    name: string;
};
export interface ModelClient {
    /** Run one modeling operation on this client's worker. */
    run(op: ModelOp, timeoutMs?: number, deferMesh?: boolean): Promise<OpResult>;
    /** Terminate the worker and fail any in-flight jobs. */
    dispose(): void;
}
export declare function createModelClient(): ModelClient;
/** Run one modeling operation on the shared session worker. */
export declare function runModelOp(op: ModelOp, timeoutMs?: number): Promise<OpResult>;
/** Skip temporary primitive/profile previews during replay. Keep boolean
 * triangulation: OCCT reuses it for subsequent operations on the same faces. */
export declare function replayModelOp(op: ModelOp): Promise<OpResult>;
export declare function withWorkerLock<T>(fn: () => Promise<T>): Promise<T>;
/** Current reset epoch of the shared worker (see above). */
export declare function workerResetEpoch(): number;
/** Test/Dev helper: hard worker file path (used by the vitest suite). */
export declare function workerEntryPath(): string;
